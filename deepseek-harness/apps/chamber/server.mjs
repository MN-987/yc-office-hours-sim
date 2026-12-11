import { createServer } from 'node:http'
import { readFile, readdir, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { extname, join, normalize, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { DeepSeekHarness } from '@deepseek-ai/dsh-sdk-client'

const PORT = Number(process.env.PORT ?? 5174)
const HOST = process.env.HOST ?? '127.0.0.1'
const PUBLIC_DIR = fileURLToPath(new URL('./public/', import.meta.url))
const MENTORS_DIR = `${resolve(process.env.MENTORS_DIR ?? fileURLToPath(new URL('./mentors/', import.meta.url)))}/`
const MAX_KNOWLEDGE_CHARS = 60_000
const WORKSPACE = resolve(process.env.CHAMBER_WORKSPACE ?? join(tmpdir(), 'dsh-chamber-workspace'))
const MAX_BODY = 64 * 1024

await mkdir(WORKSPACE, { recursive: true })

const harness = new DeepSeekHarness({
  profile: 'sdk',
  cwd: WORKSPACE,
  ...(process.env.DSH_HOME ? { dshHome: resolve(process.env.DSH_HOME) } : {}),
  ...(process.env.CHAMBER_MODEL ? { model: process.env.CHAMBER_MODEL } : {}),
})

/** One harness session per mentor, created on that mentor's first message. */
const sessions = new Map()

const SLUG = /^[a-z0-9-]+$/

const loadLibraryMentor = async (slug) => {
  if (typeof slug !== 'string' || !SLUG.test(slug)) return null
  const file = join(MENTORS_DIR, slug, 'mentor.json')
  return existsSync(file) ? JSON.parse(await readFile(file, 'utf8')) : null
}

const listMentors = async () => {
  if (!existsSync(MENTORS_DIR)) return []
  const out = []
  for (const slug of (await readdir(MENTORS_DIR)).sort()) {
    const m = await loadLibraryMentor(slug)
    if (m) out.push({ id: m.slug, name: m.name, title: m.title ?? null, image: m.image ? `/mentor-images/${m.slug}/${m.image}` : null })
  }
  return out
}

/** Voice profile plus skill bodies for a library mentor, capped so the first prompt stays bounded. */
const mentorKnowledge = async (slug) => {
  const dir = join(MENTORS_DIR, slug)
  const parts = []
  if (existsSync(join(dir, 'voice.md'))) parts.push(await readFile(join(dir, 'voice.md'), 'utf8'))
  const skillsDir = join(dir, 'skills')
  if (existsSync(skillsDir)) {
    for (const name of (await readdir(skillsDir)).sort()) {
      const file = join(skillsDir, name, 'SKILL.md')
      if (existsSync(file)) parts.push((await readFile(file, 'utf8')).replace(/^---[\s\S]*?---\n/, ''))
    }
  }
  return parts.join('\n\n---\n\n').slice(0, MAX_KNOWLEDGE_CHARS)
}

const personaPreamble = async ({ name, persona, library }) => {
  const lines = [`You are ${name}, holding startup office hours inside the "Office Hours Chamber".`]
  if (library?.title || library?.bio) lines.push(`Your background: ${[library.title && `Y Combinator partner (${library.title})`, library.bio].filter(Boolean).join('. ')}`)
  lines.push(persona || 'Act like a seasoned startup partner: direct, curious, and specific. Ask one sharp question at a time, push founders toward concrete users, numbers, and next steps, and keep replies under 150 words.')
  const knowledge = library ? await mentorKnowledge(library.slug) : ''
  if (knowledge) lines.push(`Below is what you have taught in your own talks and how you speak. Answer from these ideas and in this voice, and do not contradict them:\n\n${knowledge}`)
  lines.push('Stay in character for the whole conversation. Do not use tools unless the founder explicitly asks you to.')
  return lines.join('\n\n')
}

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml' }

const send = (res, status, body, type = 'application/json') => {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' })
  res.end(type === 'application/json' ? JSON.stringify(body) : body)
}

const readJson = async (req) => {
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY) throw Object.assign(new Error('Request body too large'), { status: 413 })
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

const handleChat = async (req, res) => {
  const { mentorId, name, persona, message } = await readJson(req)
  const validId = Number.isInteger(mentorId) || (typeof mentorId === 'string' && SLUG.test(mentorId))
  if (!validId || typeof name !== 'string' || typeof message !== 'string' || !message.trim()) {
    return send(res, 400, { error: 'Expected { mentorId: number | slug, name: string, message: string }' })
  }
  let entry = sessions.get(mentorId)
  const first = entry === undefined
  if (first) sessions.set(mentorId, entry = { session: harness.session() })
  const library = await loadLibraryMentor(mentorId)
  const input = first
    ? `${await personaPreamble({ name: library?.name ?? name, persona, library })}\n\nFounder: ${message.trim()}`
    : message.trim()
  const result = await entry.session.run(input, { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone })
  if (result.finishReason === 'error') return send(res, 502, { error: result.finalResponse || 'The harness reported an error.' })
  send(res, 200, { reply: result.finalResponse, sessionId: result.sessionId })
}

const serveStatic = async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname)
  const [root, rel] = path.startsWith('/mentor-images/') ? [MENTORS_DIR, path.slice('/mentor-images/'.length)] : [PUBLIC_DIR, path === '/' ? 'index.html' : path]
  const file = normalize(join(root, rel))
  if (!file.startsWith(root)) return send(res, 403, 'Forbidden', 'text/plain')
  if (root === MENTORS_DIR && !/\/image\.(jpe?g|png|webp)$/.test(file)) return send(res, 404, 'Not found', 'text/plain')
  try {
    send(res, 200, await readFile(file), MIME[extname(file)] ?? 'application/octet-stream')
  } catch {
    send(res, 404, 'Not found', 'text/plain')
  }
}

const server = createServer(async (req, res) => {
  try {
    if (req.method === 'POST' && req.url === '/api/chat') return await handleChat(req, res)
    if (req.method === 'POST' && req.url === '/api/reset') {
      const { mentorId } = await readJson(req)
      sessions.delete(mentorId)
      return send(res, 200, { ok: true })
    }
    if (req.method === 'GET' && req.url === '/api/mentors') return send(res, 200, await listMentors())
    if (req.method === 'GET') return await serveStatic(req, res)
    send(res, 405, { error: 'Method not allowed' })
  } catch (error) {
    console.error('[chamber]', error)
    send(res, error.status ?? 500, { error: error.message ?? String(error) })
  }
})

server.listen(PORT, HOST, () => {
  console.log(`[chamber] http://${HOST}:${PORT}  (harness workspace: ${WORKSPACE})`)
})

const shutdown = async () => {
  server.close()
  await harness.close()
  process.exit(0)
}
process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)
