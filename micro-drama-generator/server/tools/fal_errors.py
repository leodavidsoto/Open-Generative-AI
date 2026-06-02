from typing import Optional

import httpx


FAL_AUTH_ERROR_MESSAGE = (
    "Fal API key was rejected (401 Unauthorized). Open Settings and paste a valid "
    "fal.ai API key from https://fal.ai/dashboard/keys, then retry."
)


class FalAuthError(ValueError):
    pass


class FalPermissionError(PermissionError):
    pass


class FalRateLimitError(RuntimeError):
    pass


def require_fal_key(api_key: Optional[str]) -> str:
    key = (api_key or "").strip()
    if key.lower().startswith("authorization:"):
        key = key.split(":", 1)[1].strip()
    if key.lower().startswith("key "):
        key = key[4:].strip()
    if not key:
        raise FalAuthError("Missing fal.ai API key. Open Settings and add your fal.ai API key.")
    return key


def raise_for_fal_status(response: httpx.Response, action: str) -> None:
    try:
        response.raise_for_status()
    except httpx.HTTPStatusError as exc:
        status_code = exc.response.status_code
        if status_code == 401:
            raise FalAuthError(FAL_AUTH_ERROR_MESSAGE) from exc
        if status_code == 403:
            raise FalPermissionError(
                "Fal API key was accepted but does not have permission for this model or account."
            ) from exc
        if status_code == 429:
            raise FalRateLimitError(
                "fal.ai rate limit hit (429). Lower FAL_CONCURRENCY or retry shortly."
            ) from exc

        detail = exc.response.text[:500].strip()
        message = f"fal.ai {action} failed with HTTP {status_code}"
        if detail:
            message = f"{message}: {detail}"
        raise RuntimeError(message) from exc
