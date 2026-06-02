import asyncio
import os
import tempfile
from pathlib import Path
from typing import Optional

import httpx

from tools.fal_errors import require_fal_key, raise_for_fal_status


async def upload_image_from_url(url: str, api_key: Optional[str] = None) -> str:
    """Download an image from a URL and re-upload it to fal.ai CDN.

    Returns a fal.ai-hosted URL.
    """
    # Download the image
    async with httpx.AsyncClient(timeout=60, follow_redirects=True) as client:
        resp = await client.get(url)
        resp.raise_for_status()
        content = resp.content
        content_type = resp.headers.get("content-type", "image/jpeg")

    # Determine extension from content type
    ext_map = {
        "image/jpeg": ".jpg",
        "image/jpg": ".jpg",
        "image/png": ".png",
        "image/webp": ".webp",
        "image/gif": ".gif",
    }
    ext = ext_map.get(content_type.split(";")[0].strip(), ".jpg")

    # Write to temp file and upload
    with tempfile.NamedTemporaryFile(suffix=ext, delete=False) as tmp:
        tmp.write(content)
        tmp_path = tmp.name

    try:
        result = await upload_image_from_path(tmp_path, api_key)
        return result
    finally:
        Path(tmp_path).unlink(missing_ok=True)


async def upload_image_from_path(path: str, api_key: Optional[str] = None) -> str:
    """Upload a local image file to fal.ai CDN. Returns fal.ai-hosted URL.

    Uses the fal_client SDK's upload_file function via asyncio.to_thread.
    """
    try:
        import fal_client

        # Set the API key in the environment for fal_client
        key = require_fal_key(api_key or os.environ.get("FAL_KEY", ""))
        os.environ["FAL_KEY"] = key

        # fal_client.upload_file is synchronous, run in thread
        file_url = await asyncio.to_thread(fal_client.upload_file, path)
        return file_url
    except ImportError:
        # Fallback: upload via REST API directly
        return await _upload_via_rest(path, api_key)


async def _upload_via_rest(path: str, api_key: Optional[str] = None) -> str:
    """Fallback upload via fal.ai REST API."""
    key = require_fal_key(api_key or os.environ.get("FAL_KEY", ""))
    headers = {
        "Authorization": f"Key {key}",
    }

    content_type = _guess_content_type(path)

    with open(path, "rb") as f:
        file_content = f.read()

    filename = Path(path).name

    async with httpx.AsyncClient(timeout=120) as client:
        resp = await client.post(
            "https://fal.run/fal-ai/upload",
            headers=headers,
            files={"file": (filename, file_content, content_type)},
        )
        raise_for_fal_status(resp, "upload")
        data = resp.json()

    url = data.get("url") or data.get("file_url") or data.get("data", {}).get("url")
    if not url:
        raise ValueError(f"No URL in fal.ai upload response: {data}")
    return url


def _guess_content_type(filename: str) -> str:
    ext = Path(filename).suffix.lower()
    types = {
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".png": "image/png",
        ".webp": "image/webp",
        ".gif": "image/gif",
    }
    return types.get(ext, "image/jpeg")
