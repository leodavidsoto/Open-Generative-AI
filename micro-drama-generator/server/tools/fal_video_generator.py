import asyncio
import os
from typing import Optional

import httpx

from tools.fal_errors import require_fal_key, raise_for_fal_status


FAL_QUEUE_BASE = "https://queue.fal.run"
POLL_INTERVAL = 3  # seconds


class FalVideoGenerator:
    """Video generation via fal.ai — Kling v2.1 Standard image-to-video."""

    def __init__(self, api_key: Optional[str] = None):
        self.api_key = api_key or os.environ.get("FAL_KEY", "")
        self.headers = {
            "Authorization": f"Key {self.api_key}",
            "Content-Type": "application/json",
        }

    def _require_api_key(self) -> None:
        self.api_key = require_fal_key(self.api_key)
        self.headers["Authorization"] = f"Key {self.api_key}"

    async def generate_video_from_image(
        self,
        prompt: str,
        image_url: str,
        duration: int = 5,
        aspect_ratio: str = "16:9",
    ) -> str:
        """Generate a cinematic video clip from an image + motion prompt.

        Uses Kling v2.1 Standard I2V on fal.ai.
        Supports 5 or 10 second durations.
        Returns URL of generated video.
        """
        self._require_api_key()
        # Kling supports "5" or "10" as string durations
        kling_duration = "5" if duration <= 7 else "10"

        payload = {
            "prompt": prompt,
            "image_url": image_url,
            "duration": kling_duration,
            "negative_prompt": "blur, distort, and low quality",
        }

        try:
            async with httpx.AsyncClient(timeout=60) as client:
                resp = await client.post(
                    f"{FAL_QUEUE_BASE}/fal-ai/kling-video/v2.1/standard/image-to-video",
                    headers=self.headers,
                    json=payload,
                )
                raise_for_fal_status(resp, "video request")
                data = resp.json()
        except httpx.TimeoutException as exc:
            raise TimeoutError("fal.ai video request timed out") from exc

        status_url = data.get("status_url")
        response_url = data.get("response_url")
        if not status_url or not response_url:
            # Synchronous response
            return self._extract_video_url(data)

        result = await self._poll_until_done(status_url, response_url, timeout=600)
        return self._extract_video_url(result)

    def _extract_video_url(self, data: dict) -> str:
        """Extract the video URL from a fal.ai response."""
        body = data.get("response_body", data)

        # fal.ai Kling returns video in body.video.url
        video = body.get("video", {})
        if isinstance(video, dict) and video.get("url"):
            return video["url"]
        if isinstance(video, str) and video:
            return video

        # Try alternate shapes
        outputs = body.get("outputs", [])
        if outputs:
            out = outputs[0]
            url = out.get("url", out.get("video_url", "")) if isinstance(out, dict) else str(out)
            if url:
                return url

        raise ValueError(f"No video URL found in fal.ai response: {data}")

    async def _poll_until_done(self, status_url: str, response_url: str, timeout: int = 600) -> dict:
        elapsed = 0
        async with httpx.AsyncClient(timeout=30) as client:
            while elapsed < timeout:
                await asyncio.sleep(POLL_INTERVAL)
                elapsed += POLL_INTERVAL

                try:
                    resp = await client.get(status_url, headers=self.headers)
                    raise_for_fal_status(resp, "video status polling")
                    data = resp.json()
                except httpx.TimeoutException as exc:
                    raise TimeoutError("fal.ai video status polling timed out") from exc

                status = data.get("status", "")
                if status == "COMPLETED":
                    try:
                        res_resp = await client.get(response_url, headers=self.headers)
                        raise_for_fal_status(res_resp, "video result fetch")
                        return res_resp.json()
                    except httpx.TimeoutException as exc:
                        raise TimeoutError("fal.ai video result fetch timed out") from exc
                elif status in ("FAILED", "CANCELLED"):
                    error = data.get("error", "unknown")
                    raise RuntimeError(
                        f"fal.ai video job {status}: {error}"
                    )
                # IN_QUEUE or IN_PROGRESS — keep polling

        raise TimeoutError(
            f"fal.ai video job did not complete within {timeout}s"
        )
