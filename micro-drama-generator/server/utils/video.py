import asyncio
import logging
import shutil
import subprocess
import tempfile
import textwrap
from pathlib import Path
from typing import List

import httpx


logger = logging.getLogger("microdrama.utils.video")


async def download_video(url: str, dest_path: str) -> str:
    """Download a video from a URL to a local path. Returns the path."""
    async with httpx.AsyncClient(timeout=120, follow_redirects=True) as client:
        resp = await client.get(url)
        resp.raise_for_status()
        with open(dest_path, "wb") as f:
            f.write(resp.content)
    return dest_path


async def concatenate_videos(video_paths: List[str], output_path: str) -> str:
    """
    Concatenate multiple video files into one.
    video_paths: list of local file paths or URLs
    output_path: local path for the output video
    Returns the output_path.
    """
    # Resolve URLs to local paths
    local_paths = []
    temp_files = []

    for i, vp in enumerate(video_paths):
        if vp.startswith("http://") or vp.startswith("https://"):
            tmp = tempfile.NamedTemporaryFile(suffix=".mp4", delete=False)
            tmp.close()
            await download_video(vp, tmp.name)
            local_paths.append(tmp.name)
            temp_files.append(tmp.name)
        else:
            local_paths.append(vp)

    # Run video processing in a thread executor to avoid blocking.
    loop = asyncio.get_event_loop()
    await loop.run_in_executor(None, _concat_sync, local_paths, output_path)

    # Clean up temp files
    for tf in temp_files:
        Path(tf).unlink(missing_ok=True)

    return output_path


async def add_subtitles_to_video(video_path: str, subtitles: List[str], output_path: str) -> str:
    """Burn visible subtitles into a video and return the output path."""
    clean_subtitles = [line.strip() for line in subtitles if line and line.strip()]
    if not clean_subtitles:
        return video_path

    loop = asyncio.get_event_loop()
    await loop.run_in_executor(
        None,
        _burn_subtitles_sync,
        video_path,
        clean_subtitles,
        output_path,
    )
    return output_path


def _concat_sync(video_paths: List[str], output_path: str) -> None:
    """Synchronous moviepy concatenation (runs in thread executor)."""
    if _concat_with_ffmpeg(video_paths, output_path):
        return

    try:
        from moviepy.editor import VideoFileClip, concatenate_videoclips
    except ImportError:
        from moviepy import VideoFileClip, concatenate_videoclips

    clips = []
    try:
        for path in video_paths:
            clip = VideoFileClip(path)
            clips.append(clip)

        if not clips:
            raise ValueError("No video clips to concatenate")

        if len(clips) == 1:
            # Just copy
            clips[0].write_videofile(
                output_path,
                codec="libx264",
                audio_codec="aac",
                logger=None,
            )
        else:
            final = concatenate_videoclips(clips, method="compose")
            final.write_videofile(
                output_path,
                codec="libx264",
                audio_codec="aac",
                logger=None,
            )
            final.close()
    finally:
        for clip in clips:
            clip.close()


def _concat_with_ffmpeg(video_paths: List[str], output_path: str) -> bool:
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        return False

    concat_file = tempfile.NamedTemporaryFile(
        mode="w",
        suffix=".txt",
        delete=False,
        encoding="utf-8",
    )
    try:
        for path in video_paths:
            concat_file.write(f"file '{_escape_concat_path(path)}'\n")
        concat_file.close()

        Path(output_path).parent.mkdir(parents=True, exist_ok=True)
        copy_cmd = [
            ffmpeg,
            "-y",
            "-f",
            "concat",
            "-safe",
            "0",
            "-i",
            concat_file.name,
            "-c",
            "copy",
            "-movflags",
            "+faststart",
            output_path,
        ]
        copy_result = subprocess.run(
            copy_cmd,
            capture_output=True,
            text=True,
            check=False,
        )
        if copy_result.returncode == 0:
            return True

        Path(output_path).unlink(missing_ok=True)
        encode_cmd = [
            ffmpeg,
            "-y",
            "-f",
            "concat",
            "-safe",
            "0",
            "-i",
            concat_file.name,
            "-c:v",
            "libx264",
            "-crf",
            "18",
            "-preset",
            "veryfast",
            "-c:a",
            "aac",
            "-movflags",
            "+faststart",
            output_path,
        ]
        encode_result = subprocess.run(
            encode_cmd,
            capture_output=True,
            text=True,
            check=False,
        )
        if encode_result.returncode == 0:
            return True

        Path(output_path).unlink(missing_ok=True)
        logger.warning(
            "ffmpeg concat failed, falling back to moviepy: %s",
            (encode_result.stderr or copy_result.stderr or "").strip(),
        )
        return False
    finally:
        Path(concat_file.name).unlink(missing_ok=True)


def _escape_concat_path(path: str) -> str:
    return str(Path(path).resolve()).replace("'", r"'\''")


def _burn_subtitles_sync(video_path: str, subtitles: List[str], output_path: str) -> None:
    """Synchronous ffmpeg subtitle burn (runs in thread executor)."""
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("ffmpeg is required to burn dialogue subtitles into video")

    duration = _probe_duration(video_path) or 5.0
    ass_file = tempfile.NamedTemporaryFile(
        mode="w",
        suffix=".ass",
        delete=False,
        encoding="utf-8",
    )
    try:
        ass_file.write(_build_ass_subtitles(subtitles, duration))
        ass_file.close()

        Path(output_path).parent.mkdir(parents=True, exist_ok=True)
        filter_arg = f"subtitles={_escape_filter_path(ass_file.name)}"
        result = subprocess.run(
            [
                ffmpeg,
                "-y",
                "-i",
                video_path,
                "-vf",
                filter_arg,
                "-c:v",
                "libx264",
                "-crf",
                "18",
                "-preset",
                "veryfast",
                "-c:a",
                "aac",
                "-movflags",
                "+faststart",
                output_path,
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        if result.returncode != 0:
            raise RuntimeError(
                "ffmpeg subtitle burn failed: "
                f"{(result.stderr or result.stdout or '').strip()}"
            )
    finally:
        Path(ass_file.name).unlink(missing_ok=True)


def _probe_duration(video_path: str) -> float | None:
    ffprobe = shutil.which("ffprobe")
    if not ffprobe:
        return None

    result = subprocess.run(
        [
            ffprobe,
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            video_path,
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    if result.returncode != 0:
        return None

    try:
        return max(0.1, float(result.stdout.strip()))
    except ValueError:
        return None


def _build_ass_subtitles(subtitles: List[str], duration: float) -> str:
    usable_duration = max(1.0, duration - 0.5)
    start_offset = 0.25
    event_duration = usable_duration / max(len(subtitles), 1)

    events = []
    for idx, subtitle in enumerate(subtitles):
        start = start_offset + idx * event_duration
        end = start_offset + (idx + 1) * event_duration
        if idx == len(subtitles) - 1:
            end = max(end, duration - 0.2)
        events.append(
            "Dialogue: 0,"
            f"{_ass_timestamp(start)},"
            f"{_ass_timestamp(min(end, duration))},"
            "Dialogue,,0,0,0,,"
            f"{_ass_text(subtitle)}"
        )

    return "\n".join(
        [
            "[Script Info]",
            "ScriptType: v4.00+",
            "PlayResX: 1920",
            "PlayResY: 1080",
            "WrapStyle: 2",
            "",
            "[V4+ Styles]",
            "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
            "Style: Dialogue,Arial,54,&H00FFFFFF,&H000000FF,&H00000000,&H99000000,0,0,0,0,100,100,0,0,3,3,0,2,120,120,76,1",
            "",
            "[Events]",
            "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
            *events,
            "",
        ]
    )


def _ass_timestamp(seconds: float) -> str:
    centiseconds = max(0, int(round(seconds * 100)))
    hours, remainder = divmod(centiseconds, 360000)
    minutes, remainder = divmod(remainder, 6000)
    secs, centis = divmod(remainder, 100)
    return f"{hours}:{minutes:02d}:{secs:02d}.{centis:02d}"


def _ass_text(text: str) -> str:
    wrapped_lines = []
    for line in text.splitlines() or [text]:
        wrapped_lines.extend(textwrap.wrap(line.strip(), width=42) or [""])
    return r"\N".join(
        part.replace("\\", r"\\").replace("{", r"\{").replace("}", r"\}")
        for part in wrapped_lines
    )


def _escape_filter_path(path: str) -> str:
    return "'" + path.replace("\\", "\\\\").replace(":", "\\:").replace("'", r"\'") + "'"
