# One App Plan

Goal: make Open Generative AI run as one product surface instead of a loose bundle of Next, Electron, MicroDrama, and i2v pieces.

## Current Shape

- `app/` is the Next.js app shell and API proxy layer.
- `packages/studio/` contains the shared React studio UI.
- `components/StandaloneShell.js` already mounts the main studios, including MicroDrama and Reel/i2v.
- `micro-drama-generator/server/` is a FastAPI service used by the MicroDrama tab.
- i2v is expected behind `/api/i2v/*` as a separate service on port `8002`.
- Generated media is served through stable Next-facing paths such as `/outputs/*`.

## Target Shape

```mermaid
flowchart LR
  User["User"]
  Next["Next.js App: /studio"]
  Studio["packages/studio UI"]
  Proxy["Next API Routes"]
  MicroDrama["MicroDrama FastAPI: localhost:8000"]
  I2V["i2v API: localhost:8002 or embedded service"]
  Media["Local outputs + artifact metadata"]

  User --> Next
  Next --> Studio
  Studio --> Proxy
  Proxy --> MicroDrama
  Proxy --> I2V
  MicroDrama --> Media
  I2V --> Media
```

The user should open one URL: `http://localhost:3000/studio`. The app handles routing, keys, review artifacts, job state, and media display from there.

## Integration Path

1. Keep Next.js as the only visible app.
2. Keep Python generation code as internal services during development.
3. Start local services with one command: `npm run dev:one-app`.
4. Flatten `micro-drama-generator` into the root repository, or register it as a real submodule. For a true one-app repo, flattening is preferred.
5. Move shared proxy behavior into one helper so `/api/microdrama/*` and `/api/i2v/*` do not duplicate error handling.
6. Persist all jobs as `outputs/<job_id>/artifacts.json` plus generated media, so reloads and backend restarts do not lose state.
7. Put all keys in one settings modal and pass them through headers to local services.
8. Later, replace separate Python ports with a supervised local process manager for desktop packaging.

## First Working Contract

- MicroDrama UI: `/studio/microdrama`
- i2v/Reel UI: `/studio/i2v`
- MicroDrama proxy: `/api/microdrama/*`
- i2v proxy: `/api/i2v/*`
- MicroDrama service: `MICRODRAMA_API_BASE`, default `http://localhost:8000`
- i2v service: `I2V_API_BASE`, default `http://localhost:8002`
- Unified dev command: `npm run dev:one-app`

To include i2v in the unified dev command, start it through:

```bash
I2V_SERVER_CMD="cd ../i2v && python -m uvicorn api:app --port 8002" npm run dev:one-app
```

Adjust the command to match the actual i2v server entrypoint once that repo is checked out beside or inside this repo.

## MicroDrama Generation Standard

For narrative workflows like a band story, generation is not complete until:

- Story, characters, storyboard, portraits, and frames are reviewable before video render.
- Every frame matches the scene location, character continuity, and requested visual style.
- Dialogue required by the script appears as burned subtitles or generated voice.
- A failed shot fails the job clearly instead of silently producing an incomplete montage.
- `final_video.mp4` and `artifacts.json` survive backend restart.

## Next Refactor

Extract a shared route factory:

```text
app/api/_proxy/createLocalServiceProxy.js
```

Then replace the current MicroDrama and i2v route handlers with tiny declarations:

```text
createLocalServiceProxy({
  baseEnv: "MICRODRAMA_API_BASE",
  defaultBase: "http://localhost:8000",
  serviceName: "MicroDrama",
})
```

That gives the one app a single failure mode, one JSON normalization path, and one place for header/key policy.
