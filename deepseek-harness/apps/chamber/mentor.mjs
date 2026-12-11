#!/usr/bin/env node
// Mentor library CLI: add mentors, ingest YouTube videos, and turn each transcript into
// harness skills (mentors/<slug>/skills/<name>/SKILL.md) plus a speaking-style profile (voice.md).
import { execFile } from 'node:child_process'
import { chmod, copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { DeepSeekHarness } from '@deepseek-ai/dsh-sdk-client'

const execFileAsync = promisify(execFile)
const run = (cmd, args, opts) => execFileAsync(cmd, args, opts).catch((error) => {
  const lines = String(error.stderr ?? '').split('\n').map((l) => l.trim()).filter(Boolean)
  const reason = lines.filter((l) => l.startsWith('ERROR:')).at(-1) ?? lines.at(-1) ?? error.message
  throw new Error(`${cmd} failed: ${reason.replace(/^ERROR:\s*/, '')}`)
})
const MENTORS_DIR = resolve(process.env.MENTORS_DIR ?? fileURLToPath(new URL('./mentors/', import.meta.url)))
const MAX_TRANSCRIPT_CHARS = 300_000

const USAGE = `Usage:
  pnpm mentor add "<name>" [--image <path>]       create a mentor (or update its details)
         [--title "<company, batch>"] [--bio "<text>"] [--url <profile-url>]
  pnpm mentor video "<name>" <youtube-url>...     transcribe videos and turn them into skills
         [--force]                                 re-process videos that were already done
  pnpm mentor list                                show mentors, videos and skills`

// ---------- helpers ----------
const slugify = (s) => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)
const readJson = async (path) => JSON.parse(await readFile(path, 'utf8'))
const writeJson = (path, value) => writeFile(path, `${JSON.stringify(value, null, 2)}\n`)
const log = (...args) => console.log(...args)

const mentorPaths = (slug) => {
  const dir = join(MENTORS_DIR, slug)
  return { dir, manifest: join(dir, 'mentor.json'), voice: join(dir, 'voice.md'), skills: join(dir, 'skills'), videos: join(dir, 'videos') }
}

const loadMentor = async (name) => {
  const p = mentorPaths(slugify(name))
  if (!existsSync(p.manifest)) throw new Error(`No mentor "${name}". Add it first: pnpm mentor add "${name}"`)
  return { paths: p, mentor: await readJson(p.manifest) }
}

const videoId = (url) => {
  const m = /(?:v=|youtu\.be\/|shorts\/|live\/|embed\/)([A-Za-z0-9_-]{11})/.exec(url)
  if (!m) throw new Error(`Not a YouTube video URL: ${url}`)
  return m[1]
}

// ---------- transcript ----------
const vttToText = (vtt) => {
  const lines = []
  let stamp = '00:00', last = null
  for (const raw of vtt.split(/\r?\n/)) {
    if (raw.includes('-->')) {
      const [h, m, s] = raw.split('-->')[0].trim().split('.')[0].split(':')
      stamp = `${String(Number(h) * 60 + Number(m)).padStart(2, '0')}:${s}`
      continue
    }
    const text = raw.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&gt;/g, '>').replace(/&lt;/g, '<').trim()
    if (!text || text === last || /^(WEBVTT|Kind:|Language:|NOTE)/.test(text)) continue
    lines.push(`[${stamp}] ${text}`)
    last = text
  }
  return lines.join('\n')
}

const fetchInfo = async (url) => {
  const { stdout } = await run('yt-dlp', ['-J', '--no-playlist', '--skip-download', url], { maxBuffer: 64 * 1024 * 1024 })
  const d = JSON.parse(stdout)
  return { id: d.id, title: d.title, channel: d.channel ?? d.uploader, duration: d.duration, uploadDate: d.upload_date, url: `https://www.youtube.com/watch?v=${d.id}` }
}

const captions = async (url, work) => {
  for (const lang of ['en-orig', 'en', 'en.*']) {
    await run('yt-dlp', ['--skip-download', '--write-subs', '--write-auto-subs', '--sub-langs', lang, '--sub-format', 'vtt',
      '--no-playlist', '-o', join(work, 'subs.%(ext)s'), url]).catch(() => {})
    const vtt = (await readdir(work)).find((f) => f.endsWith('.vtt'))
    if (vtt) return vttToText(await readFile(join(work, vtt), 'utf8'))
  }
  return null
}

const whisper = async (url, work) => {
  try {
    await run('python3', ['-c', 'import whisper'])
  } catch {
    throw new Error('No YouTube captions for this video and Whisper is not installed. Install it with: pip3 install openai-whisper')
  }
  log('  No captions found, transcribing audio with Whisper (this can take a while)...')
  await run('yt-dlp', ['-f', 'bestaudio/best', '-x', '--audio-format', 'mp3', '--no-playlist', '-o', join(work, 'audio.%(ext)s'), url])
  const script = [
    'import sys, whisper',
    'r = whisper.load_model("base").transcribe(sys.argv[1])',
    'for s in r["segments"]:',
    '    m, sec = divmod(int(s["start"]), 60)',
    '    print(f"[{m:02d}:{sec:02d}] {s[\'text\'].strip()}")',
  ].join('\n')
  const { stdout } = await run('python3', ['-c', script, join(work, 'audio.mp3')], { maxBuffer: 64 * 1024 * 1024 })
  return stdout.trim()
}

const transcribe = async (url) => {
  const work = await mkdtemp(join(tmpdir(), 'mentor-video-'))
  try {
    return (await captions(url, work)) || (await whisper(url, work))
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

// ---------- skill extraction (DeepSeek through the harness) ----------
const existingSkills = async (skillsDir) => {
  if (!existsSync(skillsDir)) return []
  const out = []
  for (const name of await readdir(skillsDir)) {
    const file = join(skillsDir, name, 'SKILL.md')
    if (!existsSync(file)) continue
    const desc = /^description:\s*(.*)$/m.exec(await readFile(file, 'utf8'))?.[1] ?? ''
    out.push({ name, description: desc.replace(/^"|"$/g, '') })
  }
  return out
}

const extractionPrompt = ({ mentor, info, transcript, skills, voice }) => `You are building a knowledge library for an AI that will role-play the startup mentor "${mentor.name}" in live office hours.
Below is the transcript of one video featuring ${mentor.name}. If other people speak too, only extract what ${mentor.name} says or clearly endorses.

Return ONLY a JSON object (no prose, no code fence) with this shape:
{
  "skills": [
    {
      "name": "kebab-case topic, e.g. fundraising-seed-round",
      "description": "one sentence: what ${mentor.name} teaches here, written so an AI knows when to load it",
      "whenToUse": "the founder situations or questions where this applies",
      "body": "markdown"
    }
  ],
  "voice": "markdown"
}

Rules for "skills":
- 1 to 5 skills, one per distinct topic ${mentor.name} actually teaches in this video. Skip small talk.
- "body" sections: "## Core idea", "## How ${mentor.name} thinks about it" (frameworks, steps, heuristics, opinions), "## In his own words" (3-8 verbatim quotes, each with its [mm:ss] timestamp), "## How to use this in office hours" (questions he would ask, pushback he would give).
- Be faithful to the transcript. Do not invent opinions he did not express.
- Existing skills for this mentor are listed below. If a topic is the same as an existing skill, reuse its exact name and write a body that contains ONLY the new insights from this video.
Existing skills:
${skills.length ? skills.map((s) => `- ${s.name}: ${s.description}`).join('\n') : '(none yet)'}

Rules for "voice":
- Return the COMPLETE updated speaking-style profile of ${mentor.name}, merging the current profile below with what this video shows.
- Sections: "## Tone", "## Sentence style", "## Signature phrases" (verbatim), "## How he asks questions", "## How he pushes back", "## Things he would never say".
- Keep it concrete and under 500 words.
Current profile:
${voice || '(empty, this is the first video)'}

Video: "${info.title}" (${info.channel ?? 'unknown channel'}, ${info.url})
Transcript:
${transcript}`

const parseJson = (text) => {
  const start = text.indexOf('{'), end = text.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('No JSON object in model reply')
  const data = JSON.parse(text.slice(start, end + 1))
  if (!Array.isArray(data.skills) || typeof data.voice !== 'string') throw new Error('Model reply is missing "skills" or "voice"')
  return data
}

let harness
const getHarness = async () => {
  if (harness) return harness
  const cwd = join(tmpdir(), 'dsh-mentor-workspace')
  await mkdir(cwd, { recursive: true })
  harness = new DeepSeekHarness({
    profile: 'sdk',
    cwd,
    ...(process.env.DSH_HOME ? { dshHome: resolve(process.env.DSH_HOME) } : {}),
    ...(process.env.MENTOR_MODEL ? { model: process.env.MENTOR_MODEL } : {}),
  })
  return harness
}

const extract = async (ctx) => {
  const h = await getHarness()
  const session = h.session()
  let reply = (await session.run(`${extractionPrompt(ctx)}\n\nDo not use any tools. Reply with the JSON object only.`)).finalResponse
  try {
    return parseJson(reply)
  } catch (error) {
    log(`  Reply was not valid JSON (${error.message}), asking again...`)
    reply = (await session.run('That was not valid JSON. Reply again with ONLY the JSON object, nothing else.')).finalResponse
    return parseJson(reply)
  }
}

const yamlString = (s) => JSON.stringify(String(s).replace(/\s+/g, ' ').trim())

const writeSkill = async ({ paths, mentor, info, skill }) => {
  let name = slugify(skill.name)
  if (!name) return null
  if (!name.startsWith(`${mentor.slug}-`)) name = `${mentor.slug}-${name}`
  const dir = join(paths.skills, name)
  const file = join(dir, 'SKILL.md')
  const section = `## From "${info.title}"\nSource: ${info.url}\n\n${skill.body.trim()}\n`
  if (existsSync(file)) {
    await writeFile(file, `${(await readFile(file, 'utf8')).trimEnd()}\n\n${section}`)
    return { name, action: 'updated' }
  }
  await mkdir(dir, { recursive: true })
  const front = [
    '---',
    `name: ${name}`,
    `description: ${yamlString(skill.description.startsWith(mentor.name) ? skill.description : `${mentor.name}: ${skill.description}`)}`,
    ...(skill.whenToUse ? [`whenToUse: ${yamlString(skill.whenToUse)}`] : []),
    'metadata:',
    `  mentor: ${yamlString(mentor.name)}`,
    `  mentorSlug: ${mentor.slug}`,
    '---',
  ].join('\n')
  await writeFile(file, `${front}\n\n# ${mentor.name}: ${skill.name.replace(/-/g, ' ')}\n\n${section}`)
  return { name, action: 'created' }
}

// ---------- commands ----------
const addMentor = async (name, image, profile = {}) => {
  if (!name?.trim()) throw new Error('Missing mentor name')
  const slug = slugify(name)
  if (!slug) throw new Error(`Cannot make a folder name from "${name}"`)
  const p = mentorPaths(slug)
  await mkdir(p.skills, { recursive: true })
  await mkdir(p.videos, { recursive: true })
  const mentor = existsSync(p.manifest) ? await readJson(p.manifest) : { name: name.trim(), slug, image: null, createdAt: new Date().toISOString(), videos: [] }
  for (const [key, value] of Object.entries(profile)) if (value) mentor[key] = value
  if (image) {
    const src = resolve(process.env.INIT_CWD ?? process.cwd(), image)
    if (!existsSync(src)) throw new Error(`Image not found: ${src}`)
    mentor.image = `image${extname(src).toLowerCase() || '.jpg'}`
    await copyFile(src, join(p.dir, mentor.image))
    await chmod(join(p.dir, mentor.image), 0o644)
  }
  await writeJson(p.manifest, mentor)
  log(`Mentor "${mentor.name}" ready at ${p.dir}${mentor.image ? ` (image: ${mentor.image})` : ''}`)
}

const addVideos = async (name, urls, force) => {
  if (!urls.length) throw new Error('Give at least one YouTube URL')
  const { paths, mentor } = await loadMentor(name)
  let failures = 0
  for (const [i, url] of urls.entries()) {
    log(`\n[${i + 1}/${urls.length}] ${url}`)
    try {
      const id = videoId(url)
      const known = mentor.videos.find((v) => v.id === id)
      if (known?.status === 'done' && !force) { log('  Already processed (use --force to redo).'); continue }

      log('  Reading video info...')
      const info = await fetchInfo(url)
      const videoDir = join(paths.videos, id)
      await mkdir(videoDir, { recursive: true })
      await writeJson(join(videoDir, 'info.json'), info)

      const transcriptFile = join(videoDir, 'transcript.txt')
      let transcript = existsSync(transcriptFile) ? await readFile(transcriptFile, 'utf8') : ''
      if (!transcript) {
        log('  Getting transcript...')
        transcript = await transcribe(url)
        if (!transcript) throw new Error('Transcript came back empty')
        await writeFile(transcriptFile, transcript)
      }
      log(`  Transcript: ${transcript.split('\n').length} lines`)

      log('  Turning it into skills with DeepSeek...')
      const voice = existsSync(paths.voice) ? await readFile(paths.voice, 'utf8') : ''
      const skills = await existingSkills(paths.skills)
      const result = await extract({ mentor, info, transcript: transcript.slice(0, MAX_TRANSCRIPT_CHARS), skills, voice })

      const written = []
      for (const skill of result.skills) {
        if (typeof skill?.name !== 'string' || typeof skill?.body !== 'string') continue
        const w = await writeSkill({ paths, mentor, info, skill })
        if (w) { written.push(w.name); log(`  Skill ${w.action}: ${w.name}`) }
      }
      if (result.voice.trim()) {
        await writeFile(paths.voice, `# How ${mentor.name} speaks\n\n${result.voice.replace(/^#\s.*\n/, '').trim()}\n`)
        log('  Speaking style updated: voice.md')
      }

      const entry = { ...info, addedAt: new Date().toISOString(), status: 'done', skills: written }
      mentor.videos = [...mentor.videos.filter((v) => v.id !== id), entry]
    } catch (error) {
      failures++
      log(`  FAILED: ${error.message}`)
      const id = /([A-Za-z0-9_-]{11})/.exec(url)?.[1] ?? url
      if (!mentor.videos.some((v) => v.id === id && v.status === 'done')) {
        mentor.videos = [...mentor.videos.filter((v) => v.id !== id), { id, url, status: 'failed', error: error.message, addedAt: new Date().toISOString() }]
      }
    }
    await writeJson(paths.manifest, mentor)
  }
  log(`\nDone: ${urls.length - failures} ok, ${failures} failed. Mentor folder: ${paths.dir}`)
  if (failures) process.exitCode = 1
}

const list = async () => {
  if (!existsSync(MENTORS_DIR)) return log('No mentors yet. Add one: pnpm mentor add "<name>" --image <path>')
  const slugs = (await readdir(MENTORS_DIR)).filter((s) => existsSync(join(MENTORS_DIR, s, 'mentor.json')))
  if (!slugs.length) return log('No mentors yet. Add one: pnpm mentor add "<name>" --image <path>')
  for (const slug of slugs) {
    const p = mentorPaths(slug)
    const m = await readJson(p.manifest)
    const skills = await existingSkills(p.skills)
    log(`\n${m.name}  (${slug}${m.image ? `, ${m.image}` : ', no image'}${existsSync(p.voice) ? ', voice.md' : ''})`)
    for (const v of m.videos) log(`  video [${v.status}] ${v.title ?? v.url}${v.error ? ` - ${v.error}` : ''}`)
    for (const s of skills) log(`  skill ${s.name}`)
  }
}

// ---------- entry ----------
const main = async () => {
  const [command, ...rest] = process.argv.slice(2)
  const flag = (f) => { const i = rest.indexOf(f); if (i < 0) return undefined; const [, v] = rest.splice(i, 2); return v }
  const bool = (f) => { const i = rest.indexOf(f); if (i < 0) return false; rest.splice(i, 1); return true }
  try {
    if (command === 'add') {
      const image = flag('--image')
      const profile = { title: flag('--title'), bio: flag('--bio'), profileUrl: flag('--url') }
      await addMentor(rest[0], image, profile)
    } else if (command === 'video') {
      const force = bool('--force')
      await addVideos(rest[0], rest.slice(1), force)
    } else if (command === 'list') {
      await list()
    } else {
      log(USAGE)
      if (command && command !== 'help') process.exitCode = 1
    }
  } catch (error) {
    console.error(`Error: ${error.message}`)
    process.exitCode = 1
  } finally {
    await harness?.close()
  }
}

await main()
