import asyncio
import os
from typing import Optional

import httpx

from tools.fal_errors import require_fal_key, raise_for_fal_status


FAL_QUEUE_BASE = "https://queue.fal.run"
POLL_INTERVAL = 3  # seconds


class FalImageGenerator:
    """Image generation via fal.ai — T2I (FLUX.1 dev) and I2I (Flux Kontext dev)."""

    def __init__(self, api_key: Optional[str] = None):
        self.api_key = api_key or os.environ.get("FAL_KEY", "")
        self.headers = {
            "Authorization": f"Key {self.api_key}",
            "Content-Type": "application/json",
        }

    def _require_api_key(self) -> None:
        self.api_key = require_fal_key(self.api_key)
        self.headers["Authorization"] = f"Key {self.api_key}"

    async def generate_image(self, prompt: str, aspect_ratio: str = "1:1") -> str:
        """Generate a character portrait using FLUX.1 [dev] (text-to-image).

        Returns URL of generated image.
        """
        self._require_api_key()
        # Map aspect_ratio string to image_size dimensions for fal.ai
        size_map = {
            "1:1": {"width": 1024, "height": 1024},
            "2:3": {"width": 768, "height": 1152},
            "3:2": {"width": 1152, "height": 768},
            "4:3": {"width": 1152, "height": 864},
            "3:4": {"width": 864, "height": 1152},
            "16:9": {"width": 1344, "height": 768},
            "9:16": {"width": 768, "height": 1344},
        }
        image_size = size_map.get(aspect_ratio, {"width": 1024, "height": 1024})

        payload = {
            "prompt": prompt,
            "image_size": image_size,
            "num_inference_steps": 28,
            "num_images": 1,
        }

        try:
            async with httpx.AsyncClient(timeout=60) as client:
                resp = await client.post(
                    f"{FAL_QUEUE_BASE}/fal-ai/flux/dev",
                    headers=self.headers,
                    json=payload,
                )
                raise_for_fal_status(resp, "image request")
                data = resp.json()
        except httpx.TimeoutException as exc:
            raise TimeoutError("fal.ai image request timed out") from exc

        status_url = data.get("status_url")
        response_url = data.get("response_url")
        if not status_url or not response_url:
            # Synchronous response
            return self._extract_image_url(data)

        result = await self._poll_until_done(
            status_url, response_url, timeout=300
        )
        return self._extract_image_url(result)

    async def generate_image_with_reference(
        self,
        prompt: str,
        reference_url: str,
        aspect_ratio: str = "16:9",
    ) -> str:
        """Generate a scene frame using a character reference image via Flux Kontext.

        Returns URL of generated image.
        """
        self._require_api_key()
        payload = {
            "prompt": prompt,
            "image_url": reference_url,
        }

        try:
            async with httpx.AsyncClient(timeout=60) as client:
                resp = await client.post(
                    f"{FAL_QUEUE_BASE}/fal-ai/flux-kontext/dev",
                    headers=self.headers,
                    json=payload,
                )
                raise_for_fal_status(resp, "reference image request")
                data = resp.json()
        except httpx.TimeoutException as exc:
            raise TimeoutError("fal.ai reference image request timed out") from exc

        status_url = data.get("status_url")
        response_url = data.get("response_url")
        if not status_url or not response_url:
            return self._extract_image_url(data)

        result = await self._poll_until_done(
            status_url, response_url, timeout=300
        )
        return self._extract_image_url(result)

    def _extract_image_url(self, data: dict) -> str:
        """Extract the image URL from a fal.ai response."""
        # fal.ai returns images in response_body.images[].url or directly in images[].url
        body = data.get("response_body", data)
        images = body.get("images", [])
        if images:
            img = images[0]
            url = img.get("url", "") if isinstance(img, dict) else str(img)
            if url:
                return url

        # Fallback: check outputs
        outputs = body.get("outputs", [])
        if outputs:
            out = outputs[0]
            url = out.get("url", out.get("image_url", "")) if isinstance(out, dict) else str(out)
            if url:
                return url

        raise ValueError(f"No image URL found in fal.ai response: {data}")

    async def _poll_until_done(
        self, status_url: str, response_url: str, timeout: int = 300
    ) -> dict:
        elapsed = 0
        async with httpx.AsyncClient(timeout=30) as client:
            while elapsed < timeout:
                await asyncio.sleep(POLL_INTERVAL)
                elapsed += POLL_INTERVAL

                try:
                    resp = await client.get(status_url, headers=self.headers)
                    raise_for_fal_status(resp, "image status polling")
                    data = resp.json()
                except httpx.TimeoutException as exc:
                    raise TimeoutError("fal.ai image status polling timed out") from exc

                status = data.get("status", "")
                if status == "COMPLETED":
                    try:
                        res_resp = await client.get(response_url, headers=self.headers)
                        raise_for_fal_status(res_resp, "image result fetch")
                        return res_resp.json()
                    except httpx.TimeoutException as exc:
                        raise TimeoutError("fal.ai image result fetch timed out") from exc
                elif status in ("FAILED", "CANCELLED"):
                    error = data.get("error", "unknown")
                    raise RuntimeError(
                        f"fal.ai image job {status}: {error}"
                    )
                # IN_QUEUE or IN_PROGRESS — keep polling

        raise TimeoutError(
            f"fal.ai image job did not complete within {timeout}s"
        )
