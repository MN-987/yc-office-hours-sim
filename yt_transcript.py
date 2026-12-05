#!/usr/bin/env python3
"""
Download a YouTube video's audio + video and save its transcript.

Usage:
    python3 yt_transcript.py "https://www.youtube.com/watch?v=..."
       python3 yt_transcript.py "https://youtu.be/96jN2OCOfLs"

Output:
    A folder named after the video title (in this same directory) containing:
    - video.mp4
    - audio.mp3
    - transcript.txt
"""

import re
import shutil
import subprocess
import sys
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent

# "best" used to grab 4K. Merging that needs a second full copy on disk,
# and a full disk makes ffmpeg fail with "Conversion failed".
# 1080p H.264 is the highest quality that still leaves room to merge.
VIDEO_FORMAT = (
    "bv*[height<=1080][vcodec^=avc1][ext=mp4]+ba[ext=m4a]"
    "/bv*[height<=1080][ext=mp4]+ba[ext=m4a]"
    "/b[height<=1080][ext=mp4]/b"
)
MIN_FREE_BYTES = 1024**3


def sanitize_folder_name(name: str) -> str:
    name = re.sub(r'[\\/*?:"<>|]', "", name)
    name = name.strip().rstrip(".")
    return name[:150] if name else "video"


def get_video_title(url: str) -> str:
    result = subprocess.run(
        ["yt-dlp", "--get-title", url],
        capture_output=True, text=True, check=True,
    )
    return result.stdout.strip()


def ensure_disk_space(folder: Path) -> None:
    free = shutil.disk_usage(folder).free
    if free >= MIN_FREE_BYTES:
        return
    print(
        "Disk is too full to save this video.\n"
        f"  Free now: {free / 1024**3:.1f} GB\n"
        f"  Need about: {MIN_FREE_BYTES / 1024**3:.1f} GB\n"
        "The file is written twice for a moment (download, then video + audio combined).\n"
        "Delete something large, then run this again."
    )
    sys.exit(1)


def valid_mp4(path: Path) -> bool:
    if not path.exists() or path.stat().st_size < 100_000:
        return False
    result = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration",
         "-of", "csv=p=0", str(path)],
        capture_output=True, text=True,
    )
    return result.returncode == 0 and bool(result.stdout.strip())


def download_video_and_audio(url: str, folder: Path) -> None:
    video_path = folder / "video.mp4"
    audio_path = folder / "audio.mp3"

    if video_path.exists() and not valid_mp4(video_path):
        video_path.unlink()

    if not valid_mp4(video_path):
        ensure_disk_space(folder)
        print("Downloading video (up to 1080p)...")
        subprocess.run(
            ["yt-dlp", "-f", VIDEO_FORMAT, "--merge-output-format", "mp4",
             "-o", str(folder / "video.%(ext)s"), url],
            check=True,
        )

    if not audio_path.exists():
        print("Extracting audio...")
        if valid_mp4(video_path):
            subprocess.run(
                ["ffmpeg", "-y", "-i", str(video_path), "-vn",
                 "-acodec", "libmp3lame", "-q:a", "2", str(audio_path)],
                check=True,
            )
        else:
            subprocess.run(
                ["yt-dlp", "-x", "--audio-format", "mp3",
                 "-o", str(folder / "audio.%(ext)s"), url],
                check=True,
            )


def get_video_id(url: str) -> str:
    match = re.search(r"(?:v=|youtu\.be/|shorts/)([A-Za-z0-9_-]{11})", url)
    if not match:
        raise ValueError("Could not extract video ID from URL")
    return match.group(1)


def try_youtube_transcript(video_id: str) -> str | None:
    try:
        from youtube_transcript_api import YouTubeTranscriptApi
    except ImportError:
        return None

    try:
        api = YouTubeTranscriptApi()
        fetched = api.fetch(video_id)
        lines = []
        for snippet in fetched:
            minutes, seconds = divmod(int(snippet.start), 60)
            lines.append(f"[{minutes:02d}:{seconds:02d}] {snippet.text}")
        return "\n".join(lines)
    except Exception as e:
        print(f"No captions available via YouTube ({e}). Falling back to Whisper...")
        return None


def transcribe_with_whisper(audio_path: Path) -> str:
    try:
        import whisper
    except ImportError:
        print(
            "Whisper is not installed and no YouTube captions were found.\n"
            "Install it to enable audio transcription fallback:\n"
            "    pip3 install openai-whisper\n"
        )
        sys.exit(1)

    print("Transcribing audio with Whisper (this may take a while)...")
    model = whisper.load_model("base")
    result = model.transcribe(str(audio_path))
    return result["text"].strip()


def main():
    if len(sys.argv) != 2:
        print('Usage: python3 yt_transcript.py "<youtube-url>"')
        sys.exit(1)

    url = sys.argv[1]

    print("Fetching video title...")
    title = get_video_title(url)
    folder = BASE_DIR / sanitize_folder_name(title)
    folder.mkdir(parents=True, exist_ok=True)
    print(f"Saving into: {folder}")

    download_video_and_audio(url, folder)

    video_id = get_video_id(url)
    transcript = try_youtube_transcript(video_id)

    if transcript is None:
        audio_path = folder / "audio.mp3"
        transcript = transcribe_with_whisper(audio_path)

    transcript_path = folder / "transcript.txt"
    transcript_path.write_text(transcript, encoding="utf-8")

    print(f"\nDone. Files saved in: {folder}")
    print("  - video.mp4")
    print("  - audio.mp3")
    print("  - transcript.txt")


if __name__ == "__main__":
    main()
