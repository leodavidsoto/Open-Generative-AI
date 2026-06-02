import os
from typing import Optional
import httpx

class AnthropicLLM:
    """Calls Anthropic's Messages API directly."""

    def __init__(self, api_key: Optional[str] = None, model: Optional[str] = None):
        self.api_key = api_key or os.environ.get("ANTHROPIC_API_KEY", "")
        self.model = model or os.environ.get("ANTHROPIC_MODEL", "claude-sonnet-4-6")
        self.headers = {
            "x-api-key": self.api_key,
            "anthropic-version": "2023-06-01",
            "content-type": "application/json",
        }

    async def complete(
        self,
        prompt: str,
        system_prompt: Optional[str] = None,
        timeout: int = 120,
        fallback: Optional[str] = None,
    ) -> str:
        """Submit an LLM completion request to Anthropic and return the response text."""
        payload = {
            "model": self.model,
            "max_tokens": 4096,
            "messages": [{"role": "user", "content": prompt}],
        }
        if system_prompt:
            payload["system"] = system_prompt

        async with httpx.AsyncClient(timeout=timeout) as client:
            try:
                resp = await client.post(
                    "https://api.anthropic.com/v1/messages",
                    headers=self.headers,
                    json=payload,
                )
                resp.raise_for_status()
                data = resp.json()

                content = data.get("content", [])
                if content and isinstance(content, list):
                    text = content[0].get("text", "")
                    if text:
                        return text

                raise RuntimeError("Anthropic API returned no text content")

            except httpx.TimeoutException as e:
                if fallback is not None:
                    return fallback
                raise TimeoutError("Anthropic API request timed out") from e
            except httpx.HTTPStatusError as e:
                detail = e.response.text[:500].strip()
                raise RuntimeError(
                    f"Anthropic API failed with HTTP {e.response.status_code}: {detail}"
                ) from e
            except Exception as e:
                raise RuntimeError(f"Anthropic API failed: {str(e)}")
