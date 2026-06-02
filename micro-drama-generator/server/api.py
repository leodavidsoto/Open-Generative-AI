import asyncio
import json
import logging
import os
import re
import traceback
import uuid
from pathlib import Path
from typing import Any, Dict, List

from dotenv import load_dotenv

load_dotenv()

from fastapi import FastAPI, BackgroundTasks, HTTPException, Header, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from pipelines.idea2video import Idea2VideoPipeline
from pipelines.script2video import Script2VideoPipeline
from agents.character_extractor import CharacterExtractor
from interfaces.shot import ShotDescription
from tools.fal_errors import require_fal_key

logging.basicConfig(
    level=os.environ.get("LOG_LEVEL", "INFO").upper(),
    format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
)
logger = logging.getLogger("microdrama")


# ---------------------------------------------------------------------------
# App setup
# ---------------------------------------------------------------------------
app = FastAPI(title="MicroDrama AI API", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,  # '*' + credentials is invalid per CORS spec; auth is header-based
    allow_methods=["*"],
    allow_headers=["*"],
)

# Ensure outputs directory exists on startup
OUTPUTS_DIR = Path("outputs")
OUTPUTS_DIR.mkdir(exist_ok=True)
ARTIFACTS_FILENAME = "artifacts.json"

app.mount("/outputs", StaticFiles(directory="outputs"), name="outputs")


def persist_artifacts(job_id: str, artifacts: dict) -> None:
    output_dir = OUTPUTS_DIR / job_id
    output_dir.mkdir(parents=True, exist_ok=True)
    artifact_path = output_dir / ARTIFACTS_FILENAME
    artifact_path.write_text(
        json.dumps(artifacts, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )


def load_artifacts(job_id: str) -> dict | None:
    artifact_path = OUTPUTS_DIR / job_id / ARTIFACTS_FILENAME
    if not artifact_path.exists():
        return None
    try:
        return json.loads(artifact_path.read_text(encoding="utf-8"))
    except Exception:
        logger.warning("Failed to load persisted artifacts for job %s", job_id, exc_info=True)
        return None


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception):
    logger.exception("Unhandled exception on %s %s", request.method, request.url.path)
    return JSONResponse(
        status_code=500,
        content={
            "detail": str(exc),
            "traceback": "".join(traceback.format_exception(type(exc), exc, exc.__traceback__)),
        },
    )


# ---------------------------------------------------------------------------
# In-memory job store
# ---------------------------------------------------------------------------
# job structure:
# {
#   "status": "running" | "completed" | "failed",
#   "events": [...],           # list of JSON-serialisable dicts
#   "video_url": str | None,
#   "error": str | None,
#   "queue": asyncio.Queue,    # fed by pipeline, consumed by SSE
# }
jobs: Dict[str, Dict[str, Any]] = {}

MAX_JOBS = 200


class Broadcast:
    """Fan-out pub/sub so multiple SSE clients can watch the same job without
    stealing each other's events. Drop-in for the old single asyncio.Queue:
    pipeline code keeps calling ``await job["queue"].put(event)``."""

    def __init__(self) -> None:
        self._subscribers: "set[asyncio.Queue]" = set()

    def subscribe(self) -> asyncio.Queue:
        q: asyncio.Queue = asyncio.Queue()
        self._subscribers.add(q)
        return q

    def unsubscribe(self, q: asyncio.Queue) -> None:
        self._subscribers.discard(q)

    async def put(self, event: Any) -> None:
        for q in list(self._subscribers):
            q.put_nowait(event)


def _prune_jobs() -> None:
    """Bound in-memory job history to avoid unbounded memory growth."""
    if len(jobs) <= MAX_JOBS:
        return
    finished = [jid for jid, j in jobs.items() if j.get("status") in ("completed", "failed")]
    for jid in finished[: max(0, len(jobs) - MAX_JOBS)]:
        jobs.pop(jid, None)


# ---------------------------------------------------------------------------
# Request / Response schemas
# ---------------------------------------------------------------------------
class GenerateRequest(BaseModel):
    idea: str
    user_requirement: str = ""
    style: str = "Cinematic"
    mode: str = "idea2video"  # "idea2video" or "script2video"
    script: str = ""          # used when mode == "script2video"


class GenerateResponse(BaseModel):
    job_id: str


class JobResult(BaseModel):
    job_id: str
    status: str
    video_url: str | None = None
    error: str | None = None
    artifacts: dict | None = None


# ---------------------------------------------------------------------------
# Background pipeline runner
# ---------------------------------------------------------------------------
def split_script_into_scenes(script: str) -> List[Dict[str, str]]:
    matches = list(re.finditer(r"(?m)^\s*(ESC\.\s*\d+\..*)$", script))
    if not matches:
        return [{"scene_number": 1, "title": "Script", "script": script.strip()}]

    scenes = []
    for i, match in enumerate(matches):
        start = match.start()
        end = matches[i + 1].start() if i + 1 < len(matches) else len(script)
        scenes.append({
            "scene_number": i + 1,
            "title": match.group(1).strip(),
            "script": script[start:end].strip(),
        })
    return scenes


def source_title(text: str) -> str:
    for line in text.splitlines():
        clean = line.strip()
        if clean and clean.upper() not in {"FADE IN:", "FIN"}:
            return clean[:120]
    return "Untitled MicroDrama"


async def emit_artifact(job: Dict[str, Any], queue: asyncio.Queue, stage: str, data: Any) -> None:
    event = {"type": "artifact", "stage": stage, "data": data}
    job["events"].append(event)
    await queue.put(event)


async def run_pipeline(job_id: str, req: GenerateRequest, fal_key: str = None, anthropic_key: str = None) -> None:
    job = jobs[job_id]
    queue = job["queue"]
    fal_key = (fal_key or os.environ.get("FAL_KEY", "")).strip()
    anthropic_key = (anthropic_key or os.environ.get("ANTHROPIC_API_KEY", "")).strip()

    async def progress_callback(stage: str, message: str, progress: int) -> None:
        event = {
            "type": "progress",
            "stage": stage,
            "message": message,
            "progress": progress,
        }
        job["events"].append(event)
        await queue.put(event)

    try:
        if req.mode == "script2video":
            # Script2Video: user provides a single scene script
            pipeline = Script2VideoPipeline(api_key=fal_key, anthropic_key=anthropic_key)
            character_extractor = CharacterExtractor(api_key=anthropic_key)

            await progress_callback("characters", "Extracting characters...", 10)
            characters = await character_extractor.extract_characters(req.script or req.idea)

            output_dir = str(OUTPUTS_DIR / job_id / "scene_00")
            video_path = await pipeline.run(
                script=req.script or req.idea,
                characters=characters,
                user_requirement=req.user_requirement,
                style=req.style,
                working_dir=output_dir,
                progress_callback=progress_callback,
                scene_idx=0,
                base_progress=15,
                progress_range=80,
            )
        else:
            # Idea2Video: full agentic pipeline
            pipeline = Idea2VideoPipeline(fal_key=fal_key, anthropic_key=anthropic_key)
            video_path = await pipeline.run(
                idea=req.idea,
                user_requirement=req.user_requirement,
                style=req.style,
                job_id=job_id,
                progress_callback=progress_callback,
            )

        # Convert local path to URL
        rel_path = Path(video_path).relative_to(Path("."))
        video_url = f"/{rel_path}"

        job["status"] = "completed"
        job["video_url"] = video_url

        complete_event = {
            "type": "complete",
            "video_url": video_url,
            "progress": 100,
        }
        job["events"].append(complete_event)
        await queue.put(complete_event)

    except Exception as exc:
        error_msg = str(exc)
        logger.exception("Pipeline job %s failed", job_id)
        job["status"] = "failed"
        job["error"] = error_msg

        error_event = {
            "type": "error",
            "message": error_msg,
            "traceback": "".join(traceback.format_exception(type(exc), exc, exc.__traceback__)),
            "progress": -1,
        }
        job["events"].append(error_event)
        await queue.put(error_event)

    finally:
        # Signal SSE consumers that the stream is done
        await queue.put(None)


async def run_preview(job_id: str, req: GenerateRequest, fal_key: str = None, anthropic_key: str = None) -> None:
    job = jobs[job_id]
    queue = job["queue"]
    fal_key = (fal_key or os.environ.get("FAL_KEY", "")).strip()
    anthropic_key = (anthropic_key or os.environ.get("ANTHROPIC_API_KEY", "")).strip()

    async def progress_callback(stage: str, message: str, progress: int) -> None:
        event = {
            "type": "progress",
            "stage": stage,
            "message": message,
            "progress": progress,
        }
        job["events"].append(event)
        await queue.put(event)

    try:
        pipeline = Script2VideoPipeline(api_key=fal_key, anthropic_key=anthropic_key)
        artifacts: Dict[str, Any] = {
            "mode": req.mode,
            "style": req.style,
            "user_requirement": req.user_requirement,
            "story": {},
            "characters": [],
            "portraits": [],
            "storyboard": [],
            "frames": [],
            "analysis": [],
        }

        if req.mode == "script2video":
            source_script = req.script or req.idea
            scenes = split_script_into_scenes(source_script)
            artifacts["story"] = {
                "title": source_title(source_script),
                "source": source_script,
                "scene_count": len(scenes),
            }
        else:
            idea_pipeline = Idea2VideoPipeline(fal_key=fal_key, anthropic_key=anthropic_key)
            await progress_callback("screenwriter", "Developing story for review...", 8)
            story = await idea_pipeline.screenwriter.develop_story(req.idea, req.user_requirement)
            await progress_callback("screenwriter", "Writing review scene scripts...", 16)
            scene_scripts = await idea_pipeline.screenwriter.write_script_based_on_story(
                story, req.user_requirement
            )
            scenes = [
                {
                    "scene_number": index + 1,
                    "title": f"Generated Scene {index + 1}",
                    "script": scene_script,
                }
                for index, scene_script in enumerate(scene_scripts)
            ]
            artifacts["story"] = {
                "title": source_title(req.idea),
                "source": story,
                "scene_count": len(scenes),
            }

        await emit_artifact(job, queue, "story", artifacts["story"])

        character_extractor = CharacterExtractor(api_key=anthropic_key)
        await progress_callback("characters", "Extracting characters for review...", 22)
        source_for_characters = "\n\n".join(scene["script"] for scene in scenes)
        characters = await character_extractor.extract_characters(source_for_characters)
        artifacts["characters"] = [c.model_dump() for c in characters]
        await emit_artifact(job, queue, "characters", artifacts["characters"])

        portrait_urls = await pipeline.generate_portraits(
            characters,
            req.style,
            progress_callback,
            base_progress=32,
        )
        artifacts["portraits"] = [
            {"character_name": name, "url": url}
            for name, url in portrait_urls.items()
        ]
        await emit_artifact(job, queue, "portraits", artifacts["portraits"])

        scene_count = max(len(scenes), 1)
        for scene_index, scene in enumerate(scenes):
            base_progress = 42 + int((scene_index / scene_count) * 28)
            shots = await pipeline.prepare_storyboard_frames(
                scene["script"],
                characters,
                portrait_urls,
                req.user_requirement,
                req.style,
                progress_callback,
                scene_idx=scene_index,
                base_progress=base_progress,
                progress_range=max(8, int(28 / scene_count)),
            )
            scene_artifact = {
                "scene_number": scene["scene_number"],
                "title": scene["title"],
                "script": scene["script"],
                "shots": [shot.model_dump() for shot in shots],
            }
            artifacts["storyboard"].append(scene_artifact)
            for shot in shots:
                artifacts["frames"].append({
                    "scene_number": scene["scene_number"],
                    "shot_idx": shot.idx,
                    "url": shot.first_frame_url,
                    "visual_desc": shot.visual_desc,
                    "motion_desc": shot.motion_desc,
                    "audio_desc": shot.audio_desc,
                })
            await emit_artifact(job, queue, "storyboard", artifacts["storyboard"])
            await emit_artifact(job, queue, "frames", artifacts["frames"])

        artifacts["analysis"] = [
            f"{len(scenes)} scene(s) prepared for review.",
            f"{len(artifacts['characters'])} visible character(s) extracted.",
            f"{len(artifacts['frames'])} first frame(s) generated before video rendering.",
            "Review the story, character continuity, shot descriptions, portraits, and frames before generating video.",
        ]

        job["status"] = "review_ready"
        job["artifacts"] = artifacts
        persist_artifacts(job_id, artifacts)
        ready_event = {
            "type": "review_ready",
            "progress": 70,
            "message": "Review is ready. Inspect Story, Characters, Storyboard, Portraits, and Frames before generating video.",
            "artifacts": artifacts,
        }
        job["events"].append(ready_event)
        await queue.put(ready_event)

    except Exception as exc:
        error_msg = str(exc)
        logger.exception("Preview job %s failed", job_id)
        job["status"] = "failed"
        job["error"] = error_msg
        error_event = {
            "type": "error",
            "message": error_msg,
            "traceback": "".join(traceback.format_exception(type(exc), exc, exc.__traceback__)),
            "progress": -1,
        }
        job["events"].append(error_event)
        await queue.put(error_event)

    finally:
        await queue.put(None)


async def run_video_from_preview(job_id: str, fal_key: str = None, anthropic_key: str = None) -> None:
    job = jobs[job_id]
    queue = job["queue"]
    fal_key = (fal_key or os.environ.get("FAL_KEY", "")).strip()
    anthropic_key = (anthropic_key or os.environ.get("ANTHROPIC_API_KEY", "")).strip()
    artifacts = job.get("artifacts")
    if not artifacts:
        raise RuntimeError("No review artifacts found for this job")

    async def progress_callback(stage: str, message: str, progress: int) -> None:
        event = {
            "type": "progress",
            "stage": stage,
            "message": message,
            "progress": progress,
        }
        job["events"].append(event)
        await queue.put(event)

    try:
        pipeline = Script2VideoPipeline(api_key=fal_key, anthropic_key=anthropic_key)
        output_dir = OUTPUTS_DIR / job_id
        output_dir.mkdir(parents=True, exist_ok=True)
        scene_video_paths = []
        scenes = artifacts.get("storyboard", [])
        scene_count = max(len(scenes), 1)

        for scene_index, scene in enumerate(scenes):
            shots = [ShotDescription(**shot) for shot in scene.get("shots", [])]
            scene_dir = str(output_dir / f"scene_{scene_index:02d}")
            base_progress = 72 + int((scene_index / scene_count) * 20)
            scene_video_path = await pipeline.render_prepared_scene(
                shots,
                scene_dir,
                progress_callback,
                scene_idx=scene_index,
                scene_script=scene.get("script", ""),
                base_progress=base_progress,
                progress_range=max(5, int(18 / scene_count)),
            )
            scene_video_paths.append(scene_video_path)
            scene["shots"] = [shot.model_dump() for shot in shots]

        if not scene_video_paths:
            raise RuntimeError("No reviewed scenes were available to render")

        await progress_callback("concat", "Combining reviewed scenes into final video...", 96)
        final_video_path = str(output_dir / "final_video.mp4")
        if len(scene_video_paths) == 1:
            Path(final_video_path).write_bytes(Path(scene_video_paths[0]).read_bytes())
        else:
            from utils.video import concatenate_videos

            await concatenate_videos(scene_video_paths, final_video_path)

        rel_path = Path(final_video_path).relative_to(Path("."))
        video_url = f"/{rel_path}"
        job["status"] = "completed"
        job["video_url"] = video_url
        job["artifacts"] = artifacts
        persist_artifacts(job_id, artifacts)
        complete_event = {
            "type": "complete",
            "video_url": video_url,
            "progress": 100,
            "message": "Reviewed video generation complete!",
            "artifacts": artifacts,
        }
        job["events"].append(complete_event)
        await queue.put(complete_event)

    except Exception as exc:
        error_msg = str(exc)
        logger.exception("Reviewed video job %s failed", job_id)
        job["status"] = "failed"
        job["error"] = error_msg
        error_event = {
            "type": "error",
            "message": error_msg,
            "traceback": "".join(traceback.format_exception(type(exc), exc, exc.__traceback__)),
            "progress": -1,
        }
        job["events"].append(error_event)
        await queue.put(error_event)

    finally:
        await queue.put(None)


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------
@app.get("/api/health")
async def health():
    return {"status": "ok", "service": "microdrama-api"}


@app.post("/api/generate", response_model=GenerateResponse)
async def generate(
    req: GenerateRequest,
    background_tasks: BackgroundTasks,
    x_fal_key: str = Header(None),
    x_anthropic_key: str = Header(None)
):
    try:
        fal_key = require_fal_key(x_fal_key or os.environ.get("FAL_KEY", ""))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    job_id = str(uuid.uuid4())
    _prune_jobs()
    jobs[job_id] = {
        "status": "running",
        "events": [],
        "video_url": None,
        "error": None,
        "queue": Broadcast(),
    }
    background_tasks.add_task(run_pipeline, job_id, req, fal_key, x_anthropic_key)
    return GenerateResponse(job_id=job_id)


@app.post("/api/preview", response_model=GenerateResponse)
async def preview(
    req: GenerateRequest,
    background_tasks: BackgroundTasks,
    x_fal_key: str = Header(None),
    x_anthropic_key: str = Header(None)
):
    try:
        fal_key = require_fal_key(x_fal_key or os.environ.get("FAL_KEY", ""))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    job_id = str(uuid.uuid4())
    _prune_jobs()
    jobs[job_id] = {
        "status": "running",
        "events": [],
        "video_url": None,
        "error": None,
        "artifacts": None,
        "request": req.model_dump(),
        "queue": Broadcast(),
    }
    background_tasks.add_task(run_preview, job_id, req, fal_key, x_anthropic_key)
    return GenerateResponse(job_id=job_id)


@app.post("/api/preview/{job_id}/generate", response_model=GenerateResponse)
async def generate_reviewed_video(
    job_id: str,
    background_tasks: BackgroundTasks,
    x_fal_key: str = Header(None),
    x_anthropic_key: str = Header(None)
):
    if job_id not in jobs:
        raise HTTPException(status_code=404, detail="Job not found")

    job = jobs[job_id]
    if not job.get("artifacts"):
        raise HTTPException(status_code=400, detail="Review artifacts are not ready for this job")

    try:
        fal_key = require_fal_key(x_fal_key or os.environ.get("FAL_KEY", ""))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    job["status"] = "running"
    job["error"] = None
    job["video_url"] = None
    job["events"] = []
    job["queue"] = Broadcast()
    background_tasks.add_task(run_video_from_preview, job_id, fal_key, x_anthropic_key)
    return GenerateResponse(job_id=job_id)


@app.get("/api/status/{job_id}")
async def status_stream(job_id: str):
    """SSE endpoint — streams progress events until job completes or fails."""
    if job_id not in jobs:
        raise HTTPException(status_code=404, detail="Job not found")

    job = jobs[job_id]

    async def event_generator():
        # Subscribe BEFORE snapshotting history so no live event is missed.
        broadcast = job["queue"]
        sub = broadcast.subscribe()
        try:
            # Replay already-emitted events first (in case client reconnects)
            for event in list(job["events"]):
                yield f"data: {json.dumps(event)}\n\n"

            # If job is already done, we've replayed everything — finish
            if job["status"] in ("completed", "failed", "review_ready"):
                return

            # Otherwise stream live events from this subscriber's own queue
            while True:
                event = await sub.get()
                if event is None:
                    break
                yield f"data: {json.dumps(event)}\n\n"
                if event.get("type") in ("complete", "error"):
                    break
        finally:
            broadcast.unsubscribe(sub)

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@app.get("/api/result/{job_id}", response_model=JobResult)
async def get_result(job_id: str):
    if job_id not in jobs:
        artifacts = load_artifacts(job_id)
        final_video_path = OUTPUTS_DIR / job_id / "final_video.mp4"
        if final_video_path.exists():
            return JobResult(
                job_id=job_id,
                status="completed",
                video_url=f"/outputs/{job_id}/final_video.mp4",
                artifacts=artifacts,
            )
        if artifacts:
            return JobResult(
                job_id=job_id,
                status="review_ready",
                artifacts=artifacts,
            )
        raise HTTPException(status_code=404, detail="Job not found")

    job = jobs[job_id]
    return JobResult(
        job_id=job_id,
        status=job["status"],
        video_url=job.get("video_url"),
        error=job.get("error"),
        artifacts=job.get("artifacts"),
    )


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------
if __name__ == "__main__":
    import uvicorn
    host = os.environ.get("HOST", "127.0.0.1")  # localhost by default; set HOST=0.0.0.0 to expose
    port = int(os.environ.get("PORT", "8000"))
    reload_flag = os.environ.get("RELOAD", "true").lower() == "true"
    uvicorn.run("api:app", host=host, port=port, reload=reload_flag)
