# Commands

All commands run from the `deepseek-harness/` folder unless noted.

## First-time setup

Requires Node `^24.22.3` (or `>=26.13.1`) and pnpm `11.x`.

```sh
cd deepseek-harness
pnpm install          # install dependencies
pnpm run build        # build the harness (needed before running anything)
```

## Office Hours Chamber (the UI)

```sh
pnpm chamber
```

Opens at http://127.0.0.1:5174. Press **Initiate**, the shape lands on a mentor, and a chat opens that talks to DeepSeek through the harness.

Optional settings (put them in front of the command):

```sh
PORT=8080 pnpm chamber                          # use another port
CHAMBER_MODEL=deepseek-v4-flash pnpm chamber    # pick a different model
DSH_HOME=/path/to/dsh-home pnpm chamber         # use a different DeepSeek login folder (default: ~/.dsh)
```

Stop it with `Ctrl+C`.

## DeepSeek Harness web UI

```sh
pnpm dsh web             # starts at http://127.0.0.1:3080 and opens the browser
pnpm dsh web --no-open   # start without opening the browser
```

## Run one task from the terminal

Needs `DEEPSEEK_API_KEY` set (or a saved login in `~/.dsh`).

```sh
pnpm dsh --profile headless "your task here"
```

## Mentor library (videos → skills)

Run from `deepseek-harness/`. Uses your saved DeepSeek login (same as the chamber).

```sh
pnpm mentor add "Michael Seibel" --image ~/Downloads/seibel.jpg   # create a mentor (run again with --image to change the photo)
pnpm mentor video "Michael Seibel" "https://www.youtube.com/watch?v=..."   # add one video
pnpm mentor video "Michael Seibel" "<url1>" "<url2>" "<url3>"              # add several at once
pnpm mentor video "Michael Seibel" "<url>" --force                         # redo a video that was already processed
pnpm mentor list                                                            # show all mentors, videos and skills
pnpm mentor add "Garry Tan" --title "Posterous, S08" --bio "Co-founder of..." --url "https://www.ycombinator.com/people/garry-tan"   # add/update background info
```

Each video is transcribed (YouTube captions, or Whisper if there are none: `pip3 install openai-whisper`), then DeepSeek turns it into skills and updates the mentor's speaking style.

Everything is saved in `deepseek-harness/apps/chamber/mentors/<mentor-name>/`:

- `mentor.json`: name, image, YC title/bio/profile link, and the list of videos with their status
- `image.jpg`: the mentor photo
- `voice.md`: how the mentor speaks (tone, phrases, how he pushes back)
- `skills/<skill-name>/SKILL.md`: one skill per topic, with real quotes and timestamps
- `videos/<video-id>/transcript.txt`: the full timestamped transcript

Optional settings: `MENTOR_MODEL=<model>` to pick the model, `MENTORS_DIR=<path>` to store mentors somewhere else.

Things to know:

- Whisper (for videos with no YouTube captions) is not installed yet. Install it once with `pip3 install openai-whisper`.
- A video that's already done is skipped. Use `--force` to process it again.
- If a video fails (private, removed, no transcript), it's marked `failed` in `pnpm mentor list` with the reason, and the other videos still get processed. Run the same `pnpm mentor video` command again to retry.
- If a new video covers a topic the mentor already has, that skill gets a new section added instead of a duplicate skill.
- Mentors added this way don't show up in the chamber yet. The chamber faces still come from `faces.js` (see below).

## Edit chamber faces

Edit `deepseek-harness/apps/chamber/public/faces.js`. Put photos in `deepseek-harness/apps/chamber/public/faces/` as `01.jpg` … `12.jpg`.

## Save and push to GitHub

Run from the `officehourssim/` folder:

```sh
git add -A
git commit -m "your message"
git push
```
