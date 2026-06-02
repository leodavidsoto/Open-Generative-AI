import asyncio
import logging
import os
import re
import unicodedata
from pathlib import Path
from typing import Awaitable, Callable, Dict, List, Optional

from agents.storyboard_artist import StoryboardArtist
from interfaces.character import CharacterInScene
from interfaces.shot import ShotDescription
from tools.fal_image_generator import FalImageGenerator
from tools.fal_video_generator import FalVideoGenerator
from tools.fal_errors import FalAuthError, FalPermissionError
from tools.fal_uploader import upload_image_from_url
from utils.video import add_subtitles_to_video, concatenate_videos, download_video


ProgressCallback = Callable[[str, str, int], Awaitable[None]]
logger = logging.getLogger("microdrama.pipeline.script2video")

# Cap simultaneous fal.ai requests to avoid 429 rate-limit storms.
_FAL_CONCURRENCY = int(os.environ.get("FAL_CONCURRENCY", "4"))
_fal_semaphore = asyncio.Semaphore(_FAL_CONCURRENCY)


async def _with_limit(coro):
    async with _fal_semaphore:
        return await coro


class Script2VideoPipeline:
    def __init__(self, api_key: Optional[str] = None, anthropic_key: Optional[str] = None):
        self.api_key = api_key or os.environ.get("FAL_KEY", "")
        self.anthropic_key = anthropic_key or os.environ.get("ANTHROPIC_API_KEY", "")
        self.storyboard_artist = StoryboardArtist(api_key=self.anthropic_key)
        self.image_gen = FalImageGenerator(api_key=self.api_key)
        self.video_gen = FalVideoGenerator(api_key=self.api_key)

    async def run(
        self,
        script: str,
        characters: List[CharacterInScene],
        user_requirement: str,
        style: str,
        working_dir: str,
        progress_callback: ProgressCallback,
        scene_idx: int = 0,
        base_progress: int = 30,
        progress_range: int = 60,
    ) -> str:
        """
        Run the script-to-video pipeline for a single scene.
        Returns the path to the final scene video.
        """
        Path(working_dir).mkdir(parents=True, exist_ok=True)

        # Step 1: Generate character portraits in parallel
        await progress_callback(
            "portraits",
            f"Generating character portraits for scene {scene_idx + 1}...",
            base_progress + int(progress_range * 0.05),
        )
        character_portrait_urls: dict[str, str] = {}
        if characters:
            portrait_tasks = {
                c.name: _with_limit(self._generate_portrait(c, style))
                for c in characters
                if c.is_visible
            }
            results = await asyncio.gather(*portrait_tasks.values(), return_exceptions=True)
            for name, result in zip(portrait_tasks.keys(), results):
                if isinstance(result, Exception):
                    if isinstance(result, (FalAuthError, FalPermissionError)):
                        raise result
                    # Non-fatal: continue without portrait
                    logger.warning("Portrait generation failed for %s: %s", name, result, exc_info=result)
                else:
                    character_portrait_urls[name] = result

        # Step 2: Design storyboard
        await progress_callback(
            "storyboard",
            f"Designing storyboard for scene {scene_idx + 1}...",
            base_progress + int(progress_range * 0.15),
        )
        shots_brief = await self.storyboard_artist.design_storyboard(
            script, characters, f"{user_requirement}. Style: {style}"
        )

        shots: List[ShotDescription] = [
            ShotDescription(**s.model_dump()) for s in shots_brief
        ]

        # Step 3: Generate first frames sequentially (to maintain visual order)
        frame_progress_step = int(progress_range * 0.35 / max(len(shots), 1))
        for i, shot in enumerate(shots):
            await progress_callback(
                "frames",
                f"Generating frame for shot {i + 1}/{len(shots)} (scene {scene_idx + 1})...",
                base_progress + int(progress_range * 0.20) + i * frame_progress_step,
            )
            frame_url = await self._generate_first_frame(
                shot, characters, character_portrait_urls, style
            )
            shot.first_frame_url = frame_url

        # Step 4: Generate videos in parallel
        await progress_callback(
            "video",
            f"Generating videos for scene {scene_idx + 1}...",
            base_progress + int(progress_range * 0.60),
        )
        captions_by_shot = _dialogue_captions_by_shot(shots, script)
        missing_frame_indices = [
            i + 1 for i, shot in enumerate(shots) if not shot.first_frame_url
        ]
        video_tasks = [
            (i, _with_limit(self._generate_shot_video(shot, i, working_dir)))
            for i, shot in enumerate(shots)
            if shot.first_frame_url
        ]
        video_results = await asyncio.gather(
            *(task for _, task in video_tasks),
            return_exceptions=True,
        )

        shot_video_paths = []
        failed_shots = [
            f"shot {shot_idx}: missing first frame"
            for shot_idx in missing_frame_indices
        ]
        for (shot_idx, _), result in zip(video_tasks, video_results):
            if isinstance(result, Exception):
                if isinstance(result, (FalAuthError, FalPermissionError)):
                    raise result
                logger.warning(
                    "Video generation failed for shot %s: %s",
                    shot_idx + 1,
                    result,
                    exc_info=result,
                )
                failed_shots.append(f"shot {shot_idx + 1}: {result}")
            else:
                result = await self._caption_shot_video(
                    result,
                    captions_by_shot.get(shot_idx, []),
                    shot_idx,
                    working_dir,
                )
                shot_video_paths.append(result)
                shots[shot_idx].video_url = result

        if failed_shots:
            logger.warning(
                "Scene %s: %d shot(s) failed; assembling with %d successful shot(s): %s",
                scene_idx + 1,
                len(failed_shots),
                len(shot_video_paths),
                "; ".join(failed_shots),
            )

        if not shot_video_paths:
            raise RuntimeError(f"All video generation failed for scene {scene_idx + 1}")

        # Step 5: Concatenate shot videos
        await progress_callback(
            "concat",
            f"Combining shots for scene {scene_idx + 1}...",
            base_progress + int(progress_range * 0.90),
        )
        scene_video_path = str(Path(working_dir) / "scene_video.mp4")
        await concatenate_videos(shot_video_paths, scene_video_path)

        return scene_video_path

    async def generate_portraits(
        self,
        characters: List[CharacterInScene],
        style: str,
        progress_callback: ProgressCallback,
        base_progress: int = 30,
    ) -> dict[str, str]:
        await progress_callback("portraits", "Generating character portraits...", base_progress)
        character_portrait_urls: dict[str, str] = {}
        if not characters:
            return character_portrait_urls

        portrait_tasks = {
            c.name: _with_limit(self._generate_portrait(c, style))
            for c in characters
            if c.is_visible
        }
        results = await asyncio.gather(*portrait_tasks.values(), return_exceptions=True)
        for name, result in zip(portrait_tasks.keys(), results):
            if isinstance(result, Exception):
                if isinstance(result, (FalAuthError, FalPermissionError)):
                    raise result
                logger.warning("Portrait generation failed for %s: %s", name, result, exc_info=result)
            else:
                character_portrait_urls[name] = result
        return character_portrait_urls

    async def prepare_storyboard_frames(
        self,
        script: str,
        characters: List[CharacterInScene],
        portrait_urls: dict[str, str],
        user_requirement: str,
        style: str,
        progress_callback: ProgressCallback,
        scene_idx: int = 0,
        base_progress: int = 40,
        progress_range: int = 35,
    ) -> List[ShotDescription]:
        await progress_callback(
            "storyboard",
            f"Designing storyboard for scene {scene_idx + 1}...",
            base_progress,
        )
        shots_brief = await self.storyboard_artist.design_storyboard(
            script, characters, f"{user_requirement}. Style: {style}"
        )
        shots: List[ShotDescription] = [
            ShotDescription(**s.model_dump()) for s in shots_brief
        ]

        frame_progress_step = int(progress_range / max(len(shots), 1))
        for i, shot in enumerate(shots):
            await progress_callback(
                "frames",
                f"Generating review frame for shot {i + 1}/{len(shots)} (scene {scene_idx + 1})...",
                base_progress + min(progress_range, (i + 1) * frame_progress_step),
            )
            shot.first_frame_url = await self._generate_first_frame(
                shot, characters, portrait_urls, style
            )
        return shots

    async def render_prepared_scene(
        self,
        shots: List[ShotDescription],
        working_dir: str,
        progress_callback: ProgressCallback,
        scene_idx: int = 0,
        scene_script: str = "",
        base_progress: int = 70,
        progress_range: int = 25,
    ) -> str:
        Path(working_dir).mkdir(parents=True, exist_ok=True)
        await progress_callback(
            "video",
            f"Generating videos for reviewed scene {scene_idx + 1}...",
            base_progress,
        )
        captions_by_shot = _dialogue_captions_by_shot(shots, scene_script)
        missing_frame_indices = [
            i + 1 for i, shot in enumerate(shots) if not shot.first_frame_url
        ]
        video_tasks = [
            (i, _with_limit(self._generate_shot_video(shot, i, working_dir)))
            for i, shot in enumerate(shots)
            if shot.first_frame_url
        ]
        video_results = await asyncio.gather(
            *(task for _, task in video_tasks),
            return_exceptions=True,
        )

        shot_video_paths = []
        failed_shots = [
            f"shot {shot_idx}: missing first frame"
            for shot_idx in missing_frame_indices
        ]
        for (shot_idx, _), result in zip(video_tasks, video_results):
            if isinstance(result, Exception):
                if isinstance(result, (FalAuthError, FalPermissionError)):
                    raise result
                logger.warning(
                    "Video generation failed for shot %s: %s",
                    shot_idx + 1,
                    result,
                    exc_info=result,
                )
                failed_shots.append(f"shot {shot_idx + 1}: {result}")
            else:
                result = await self._caption_shot_video(
                    result,
                    captions_by_shot.get(shot_idx, []),
                    shot_idx,
                    working_dir,
                )
                shot_video_paths.append(result)
                shots[shot_idx].video_url = result

        if failed_shots:
            logger.warning(
                "Scene %s: %d shot(s) failed; assembling with %d successful shot(s): %s",
                scene_idx + 1,
                len(failed_shots),
                len(shot_video_paths),
                "; ".join(failed_shots),
            )

        if not shot_video_paths:
            raise RuntimeError(f"All video generation failed for scene {scene_idx + 1}")

        await progress_callback(
            "concat",
            f"Combining reviewed scene {scene_idx + 1}...",
            base_progress + progress_range,
        )
        scene_video_path = str(Path(working_dir) / "scene_video.mp4")
        await concatenate_videos(shot_video_paths, scene_video_path)
        return scene_video_path

    async def _caption_shot_video(
        self,
        video_path: str,
        captions: List[str],
        shot_idx: int,
        working_dir: str,
    ) -> str:
        if not captions:
            return video_path

        captioned_path = str(Path(working_dir) / f"shot_{shot_idx:03d}_dialogue.mp4")
        try:
            return await add_subtitles_to_video(video_path, captions, captioned_path)
        except Exception as exc:
            raise RuntimeError(
                f"subtitle burn failed for shot {shot_idx + 1}: {exc}"
            ) from exc

    async def _generate_portrait(self, character: CharacterInScene, style: str) -> str:
        """Generate a character portrait image."""
        prompt = (
            f"Professional portrait photo of {character.name}. "
            f"{character.static_features}. "
            f"Wearing {character.dynamic_features}. "
            f"Style: {style}. "
            "High quality, detailed face, neutral background, studio lighting, "
            "character reference sheet, full face visible."
        )
        return await self.image_gen.generate_image(prompt, aspect_ratio="2:3")

    async def _generate_first_frame(
        self,
        shot: ShotDescription,
        characters: List[CharacterInScene],
        portrait_urls: dict,
        style: str,
    ) -> str:
        """Generate the first frame for a shot, using character references if available."""
        # Find which characters appear in this shot
        mentioned_chars = [
            c for c in characters if c.name.lower() in shot.visual_desc.lower()
        ]

        reference_url = None
        if mentioned_chars and portrait_urls.get(mentioned_chars[0].name):
            reference_url = portrait_urls[mentioned_chars[0].name]

        char_desc = ""
        if mentioned_chars:
            char_desc = " ".join(
                [
                    f"{c.name} ({c.dynamic_features})"
                    for c in mentioned_chars
                ]
            )

        full_prompt = (
            f"{shot.visual_desc}. "
            f"{char_desc}. "
            f"Style: {style}. "
            "Cinematic composition, 16:9 aspect ratio, high quality, detailed."
        )

        if reference_url:
            try:
                return await self.image_gen.generate_image_with_reference(
                    full_prompt, reference_url, aspect_ratio="16:9"
                )
            except Exception as e:
                if isinstance(e, (FalAuthError, FalPermissionError)):
                    raise
                logger.warning("Reference image generation failed, falling back to T2I: %s", e, exc_info=True)

        # Fallback to regular T2I
        return await self.image_gen.generate_image(full_prompt, aspect_ratio="16:9")

    async def _generate_shot_video(
        self, shot: ShotDescription, shot_idx: int, working_dir: str
    ) -> str:
        """Generate a video clip for a shot. Returns local file path."""
        if not shot.first_frame_url:
            raise ValueError(f"Shot {shot_idx} has no first_frame_url")

        # Build video prompt from motion + audio descriptions
        video_prompt = f"{shot.motion_desc}. {shot.audio_desc}"

        # Upload the first frame to get a stable fal.ai CDN URL if needed
        frame_url = shot.first_frame_url
        if "fal.media" not in frame_url:
            try:
                frame_url = await upload_image_from_url(frame_url, self.api_key)
            except Exception as e:
                if isinstance(e, (FalAuthError, FalPermissionError)):
                    raise
                logger.warning("Frame re-upload failed, using original URL: %s", e, exc_info=True)

        local_path = str(Path(working_dir) / f"shot_{shot_idx:03d}.mp4")
        last_error: Exception | None = None
        for attempt in range(1, 3):
            try:
                video_url = await self.video_gen.generate_video_from_image(
                    video_prompt, frame_url, duration=5, aspect_ratio="16:9"
                )
                await download_video(video_url, local_path)
                return local_path
            except Exception as exc:
                if isinstance(exc, (FalAuthError, FalPermissionError)):
                    raise
                last_error = exc
                if attempt == 2:
                    break
                logger.warning(
                    "Video generation failed for shot %s on attempt %s, retrying: %s",
                    shot_idx + 1,
                    attempt,
                    exc,
                    exc_info=exc,
                )
                await asyncio.sleep(2 * attempt)

        raise RuntimeError(
            f"shot {shot_idx + 1} video generation failed after retries: {last_error}"
        )


def _dialogue_captions_by_shot(
    shots: List[ShotDescription],
    scene_script: str = "",
) -> Dict[int, List[str]]:
    exact_dialogue = _parse_scene_dialogue(scene_script)
    audio_fallbacks = {
        idx: _dialogue_lines_from_audio(shot.audio_desc)
        for idx, shot in enumerate(shots)
    }

    if not exact_dialogue:
        return {
            idx: captions
            for idx, captions in audio_fallbacks.items()
            if captions
        }

    assigned_indices: Dict[int, List[int]] = {idx: [] for idx in range(len(shots))}
    used: set[int] = set()

    for idx, shot in enumerate(shots):
        for quote in _quoted_dialogue_from_audio(shot.audio_desc):
            match = _find_dialogue_match(quote, exact_dialogue, used)
            if match is not None:
                assigned_indices[idx].append(match)
                used.add(match)

    dialogue_shots = [
        idx for idx, shot in enumerate(shots)
        if _audio_mentions_dialogue(shot.audio_desc) or assigned_indices[idx]
    ]
    if not dialogue_shots and exact_dialogue:
        dialogue_shots = list(range(len(shots)))

    matched_targets = [
        (line_idx, shot_idx)
        for shot_idx, line_indices in assigned_indices.items()
        for line_idx in line_indices
    ]
    matched_targets.sort()

    for line_idx in range(len(exact_dialogue)):
        if line_idx in used:
            continue
        target_shot = _target_shot_for_dialogue(
            line_idx,
            dialogue_shots,
            matched_targets,
            len(exact_dialogue),
        )
        if target_shot is not None:
            assigned_indices[target_shot].append(line_idx)
            used.add(line_idx)

    captions_by_shot: Dict[int, List[str]] = {}
    for idx, line_indices in assigned_indices.items():
        if line_indices:
            captions_by_shot[idx] = [
                exact_dialogue[line_idx]
                for line_idx in sorted(set(line_indices))
            ]
        elif audio_fallbacks.get(idx):
            captions_by_shot[idx] = audio_fallbacks[idx]

    return captions_by_shot


def _parse_scene_dialogue(scene_script: str) -> List[str]:
    dialogue: List[str] = []
    speaker = ""
    buffer: List[str] = []

    def flush() -> None:
        nonlocal speaker, buffer
        if speaker and buffer:
            display_speaker = re.sub(r"\s*\([^)]*\)", "", speaker).strip().title()
            text = " ".join(buffer).strip()
            if text:
                dialogue.append(f"{display_speaker}: {text}")
        buffer = []

    for raw_line in scene_script.splitlines():
        line = raw_line.strip()
        if not line:
            flush()
            speaker = ""
            continue

        if _looks_like_speaker_line(line):
            flush()
            speaker = line
            continue

        if not speaker:
            continue

        if line.startswith("(") and line.endswith(")"):
            continue

        buffer.append(line)

    flush()
    return dialogue


def _looks_like_speaker_line(line: str) -> bool:
    if len(line) > 48:
        return False
    upper = line.upper()
    if upper.startswith(("ESC.", "INT.", "EXT.", "FADE", "FIN")):
        return False

    candidate = re.sub(r"\([^)]*\)", "", line).strip()
    if not candidate or not any(char.isalpha() for char in candidate):
        return False
    if any(char in candidate for char in ".:;!?¿¡,"):
        return False
    return candidate == candidate.upper()


def _dialogue_lines_from_audio(audio_desc: str) -> List[str]:
    if not audio_desc or _audio_is_no_dialogue(audio_desc):
        return []

    normalized = audio_desc.replace("\u2014", "-").replace("\u2013", "-")
    lines: List[str] = []
    pattern = re.compile(
        r"([A-Z][^:'\"\n]{0,70}?)(?:'s [^:'\"\n]{0,70})?"
        r"\s*[:\-]\s*['\"]([^'\"]{2,})['\"]"
    )
    for match in pattern.finditer(normalized):
        speaker = _clean_audio_speaker(match.group(1))
        text = match.group(2).strip()
        lines.append(f"{speaker}: {text}" if speaker else text)

    if lines:
        return _dedupe_preserving_order(lines)

    return _dedupe_preserving_order(_quoted_dialogue_from_audio(audio_desc))


def _quoted_dialogue_from_audio(audio_desc: str) -> List[str]:
    if not audio_desc or _audio_is_no_dialogue(audio_desc):
        return []
    return [
        match.strip()
        for match in re.findall(r"(?<!\w)['\"]([^'\"]{2,})['\"](?!\w)", audio_desc)
        if match.strip()
    ]


def _audio_mentions_dialogue(audio_desc: str) -> bool:
    if not audio_desc or _audio_is_no_dialogue(audio_desc):
        return False
    lower = audio_desc.lower()
    return bool(_quoted_dialogue_from_audio(audio_desc)) or any(
        token in lower
        for token in (
            "dialogue",
            " voice",
            "asks",
            "asking",
            "responds",
            "speaks",
            "explanation",
        )
    )


def _audio_is_no_dialogue(audio_desc: str) -> bool:
    return bool(re.search(r"\bno dialogue\b", audio_desc, flags=re.IGNORECASE))


def _clean_audio_speaker(raw_speaker: str) -> str:
    speaker = raw_speaker.strip()
    speaker = re.sub(r"(?i)^dialogue\s*[-:]\s*", "", speaker)
    speaker = re.sub(r"(?i)^dialogue\s+", "", speaker)
    speaker = re.sub(r"(?i)'s.*$", "", speaker)
    speaker = re.sub(
        r"(?i)\b(?:warm|quiet|calm|soft|off-screen|voice).*$",
        "",
        speaker,
    )
    speaker = speaker.strip(" -:.")
    if not speaker or speaker.lower() == "dialogue":
        return ""
    return speaker.title()


def _find_dialogue_match(
    quote: str,
    exact_dialogue: List[str],
    used: set[int],
) -> int | None:
    normalized_quote = _normalize_dialogue_text(quote)
    if not normalized_quote:
        return None

    best_match: int | None = None
    best_score = 0.0
    for idx, line in enumerate(exact_dialogue):
        if idx in used:
            continue

        line_text = line.split(":", 1)[-1]
        normalized_line = _normalize_dialogue_text(line_text)
        if not normalized_line:
            continue

        if normalized_quote in normalized_line or normalized_line in normalized_quote:
            return idx

        quote_tokens = set(normalized_quote.split())
        line_tokens = set(normalized_line.split())
        if not quote_tokens or not line_tokens:
            continue

        score = len(quote_tokens & line_tokens) / max(len(quote_tokens), 1)
        if score > best_score:
            best_score = score
            best_match = idx

    return best_match if best_score >= 0.5 else None


def _target_shot_for_dialogue(
    line_idx: int,
    dialogue_shots: List[int],
    matched_targets: List[tuple[int, int]],
    total_lines: int,
) -> int | None:
    if not dialogue_shots:
        return None

    for matched_line, matched_shot in matched_targets:
        if matched_line >= line_idx:
            return matched_shot

    if matched_targets:
        last_line, last_shot = matched_targets[-1]
        later_shots = [shot_idx for shot_idx in dialogue_shots if shot_idx > last_shot]
        if later_shots:
            remaining_lines = max(total_lines - last_line - 1, 1)
            line_offset = max(line_idx - last_line - 1, 0)
            position = int(line_offset * len(later_shots) / remaining_lines)
            return later_shots[min(position, len(later_shots) - 1)]
        return last_shot

    position = int(line_idx * len(dialogue_shots) / max(total_lines, 1))
    return dialogue_shots[min(position, len(dialogue_shots) - 1)]


def _normalize_dialogue_text(text: str) -> str:
    decomposed = unicodedata.normalize("NFKD", text)
    ascii_text = decomposed.encode("ascii", "ignore").decode("ascii")
    return re.sub(r"[^a-z0-9]+", " ", ascii_text.lower()).strip()


def _dedupe_preserving_order(lines: List[str]) -> List[str]:
    seen = set()
    deduped = []
    for line in lines:
        key = _normalize_dialogue_text(line)
        if key and key not in seen:
            seen.add(key)
            deduped.append(line)
    return deduped
