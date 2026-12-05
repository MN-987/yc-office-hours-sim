#!/usr/bin/env python3
"""
Batch-download audio + transcripts for every video behind a YouTube URL
(search results page, playlist, channel, or single video). No video files are kept.

Usage:
    python3 yt_batch.py "https://www.youtube.com/results?search_query=yc+video+application"
    python3 yt_batch.py "<url>" --limit 50 --out "YC Application Videos"

Output:
    <collection>/<video title>/
        - audio.mp3
        - transcript.txt
        - info.json
    <collection>/index.json
"""

import argparse
import json
import re
import subprocess
from pathlib import Path

from yt_transcript import BASE_DIR, sanitize_folder_name

VIDEO_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")
YTDLP_EXTRA: list[str] = []


def list_entries(url: str, limit: int) -> tuple[str | None, list[dict]]:
    result = subprocess.run(
        ["yt-dlp", *YTDLP_EXTRA, "-J", "--flat-playlist", "--playlist-end", str(limit), url],
        capture_output=True, text=True, check=True,
    )
    data = json.loads(result.stdout)
    if data.get("_type") != "playlist":
        return None, [data]
    entries = [e for e in data.get("entries") or [] if e and VIDEO_ID_RE.match(e.get("id", ""))]
    return data.get("title", "videos"), entries


def ytdlp(video_url: str, folder: Path, *args: str, check: bool = True) -> None:
    subprocess.run(
        ["yt-dlp", *YTDLP_EXTRA, "--sleep-requests", "1", "--sleep-subtitles", "3",
         *args, "--no-playlist", "-o", str(folder / "audio.%(ext)s"), video_url],
        check=check,
    )


def download_subs(video_url: str, folder: Path) -> None:
    for lang in ("en-orig", "en"):
        ytdlp(video_url, folder, "--skip-download", "--write-subs", "--write-auto-subs",
              "--sub-langs", lang, "--sub-format", "vtt", check=False)
        if any(folder.glob("audio.*.vtt")):
            return


def vtt_to_text(vtt_path: Path) -> str:
    lines, last, stamp = [], None, "00:00"
    for raw in vtt_path.read_text(encoding="utf-8").splitlines():
        if "-->" in raw:
            h, m, s = raw.split("-->")[0].strip().split(".")[0].split(":")
            stamp = f"{int(h) * 60 + int(m):02d}:{s}"
            continue
        text = re.sub(r"<[^>]+>", "", raw).strip()
        if not text or text == last or text.startswith(("WEBVTT", "Kind:", "Language:")):
            continue
        lines.append(f"[{stamp}] {text}")
        last = text
    return "\n".join(lines)


def transcribe(folder: Path, audio_path: Path) -> str | None:
    subs = sorted(folder.glob("audio.*.vtt"), key=lambda p: "orig" not in p.name)
    if subs:
        transcript = vtt_to_text(subs[0])
        for p in subs:
            p.unlink()
        if transcript:
            return transcript
    try:
        import whisper
    except ImportError:
        print("  No captions and Whisper not installed (pip3 install openai-whisper). Keeping audio only.")
        return None
    print("  Transcribing with Whisper...")
    return whisper.load_model("base").transcribe(str(audio_path))["text"].strip()


def process(entry: dict, collection: Path) -> dict:
    video_id = entry["id"]
    video_url = f"https://www.youtube.com/watch?v={video_id}"
    title = entry.get("title") or video_id
    folder = collection / sanitize_folder_name(title)
    folder.mkdir(parents=True, exist_ok=True)
    info = {
        "id": video_id,
        "title": title,
        "url": video_url,
        "channel": entry.get("channel") or entry.get("uploader"),
        "duration": entry.get("duration"),
        "folder": folder.name,
    }
    (folder / "info.json").write_text(json.dumps(info, indent=2, ensure_ascii=False), encoding="utf-8")

    transcript_path = folder / "transcript.txt"
    if transcript_path.exists():
        print("  Already done, skipping.")
        return {**info, "status": "skipped"}

    audio_path = folder / "audio.mp3"
    if not any(folder.glob("audio.*.vtt")):
        download_subs(video_url, folder)
    if not audio_path.exists():
        ytdlp(video_url, folder, "-f", "bestaudio/best", "-x", "--audio-format", "mp3")

    transcript = transcribe(folder, audio_path)
    if transcript is None:
        return {**info, "status": "no_transcript"}
    transcript_path.write_text(transcript, encoding="utf-8")
    return {**info, "status": "ok"}


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("url")
    parser.add_argument("--limit", type=int, default=20, help="max videos to process (default 20)")
    parser.add_argument("--out", help="collection folder name (default: search query / playlist title)")
    parser.add_argument("--browser", help="use YouTube cookies from this browser (chrome, safari, firefox, brave...)")
    args = parser.parse_args()
    if args.browser:
        YTDLP_EXTRA.extend(["--cookies-from-browser", args.browser])

    print("Listing videos...")
    name, entries = list_entries(args.url, args.limit)
    collection = BASE_DIR / sanitize_folder_name(args.out or name) if (args.out or name) else BASE_DIR
    collection.mkdir(parents=True, exist_ok=True)
    print(f"Found {len(entries)} videos. Saving into: {collection}\n")

    results = []
    for i, entry in enumerate(entries, 1):
        print(f"[{i}/{len(entries)}] {entry.get('title')}")
        try:
            results.append(process(entry, collection))
        except Exception as e:
            print(f"  FAILED: {e}")
            results.append({"id": entry.get("id"), "title": entry.get("title"), "status": "failed", "error": str(e)})

    counts = {s: sum(r["status"] == s for r in results) for s in ("ok", "skipped", "no_transcript", "failed")}
    print(f"\nDone. {counts}")
    if collection != BASE_DIR:
        (collection / "index.json").write_text(json.dumps(results, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"Index: {collection / 'index.json'}")


if __name__ == "__main__":
    main()
