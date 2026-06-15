// =============================================================================
// Provider Registry
// -----------------------------------------------------------------------------
// Single source of truth for every generative provider the suite can hold a
// "bring-your-own" API key for. The built-in studios run on Muapi (the suite
// default); the remaining providers let the user plug in their own keys so the
// app can route generation to them as integrations land.
//
// Each provider's key is stored in localStorage under `storageKey`. Muapi keeps
// its historical `muapi_key` storage key for backwards compatibility.
// =============================================================================

/**
 * @typedef {Object} Provider
 * @property {string} id            Stable identifier used by code.
 * @property {string} name          Human-readable name.
 * @property {string} storageKey    localStorage key holding the secret.
 * @property {'multi'|'video'|'image'|'audio'} category  Primary capability.
 * @property {string} blurb         Short description of what it powers.
 * @property {string} models        Notable models, for the UI hint.
 * @property {string} placeholder   Input placeholder.
 * @property {string} keysUrl       Where the user creates/copies the key.
 * @property {string} [keyHint]     Expected key shape, shown as a hint.
 * @property {boolean} [builtIn]    True for the suite default (Muapi).
 */

/** @type {Provider[]} */
export const PROVIDERS = [
    {
        id: 'muapi',
        name: 'Muapi',
        storageKey: 'muapi_key',
        category: 'multi',
        blurb: 'Suite default — powers all built-in Image, Video, Cinema, Lip Sync and Reel studios.',
        models: 'Nano Banana Pro, Kling, Seedance, Wan, Hailuo, Veo, Runway, and more',
        placeholder: 'Paste your Muapi access key…',
        keysUrl: 'https://muapi.ai/access-keys',
        keyHint: 'From muapi.ai → Access Keys',
        builtIn: true,
    },
    {
        id: 'runway',
        name: 'RunwayML',
        storageKey: 'runway_key',
        category: 'video',
        blurb: 'High-fidelity text/image-to-video and video tools.',
        models: 'Gen-4, Gen-3 Alpha, Act-Two',
        placeholder: 'key_…',
        keysUrl: 'https://app.runwayml.com/account',
        keyHint: 'From the Runway API dashboard (Developers → API Keys)',
    },
    {
        id: 'luma',
        name: 'Luma AI',
        storageKey: 'luma_key',
        category: 'video',
        blurb: 'Dream Machine cinematic video and Photon image generation.',
        models: 'Ray 2, Ray Flash, Photon',
        placeholder: 'luma-…',
        keysUrl: 'https://lumalabs.ai/dream-machine/api/keys',
        keyHint: 'From lumalabs.ai → Dream Machine → API → Keys',
    },
    {
        id: 'wan',
        name: 'Wan (Alibaba)',
        storageKey: 'wan_key',
        category: 'video',
        blurb: 'Alibaba Wan text/image-to-video via DashScope.',
        models: 'Wan 2.2, Wan 2.1',
        placeholder: 'sk-…',
        keysUrl: 'https://dashscope.console.aliyun.com/apiKey',
        keyHint: 'DashScope API key (sk-…)',
    },
    {
        id: 'kling',
        name: 'Kling (Kuaishou)',
        storageKey: 'kling_key',
        category: 'video',
        blurb: 'Kling cinematic image/text-to-video.',
        models: 'Kling 2.1 Master / Pro / Standard',
        placeholder: 'Access key…',
        keysUrl: 'https://app.klingai.com',
        keyHint: 'Access Key + Secret from the Kling developer console',
    },
    {
        id: 'minimax',
        name: 'MiniMax (Hailuo)',
        storageKey: 'minimax_key',
        category: 'video',
        blurb: 'Hailuo video and audio generation.',
        models: 'Hailuo 02, T2V/I2V',
        placeholder: 'API key…',
        keysUrl: 'https://www.minimax.io/platform',
        keyHint: 'From the MiniMax platform console',
    },
    {
        id: 'pika',
        name: 'Pika',
        storageKey: 'pika_key',
        category: 'video',
        blurb: 'Pika stylised video generation and effects.',
        models: 'Pika 2.x',
        placeholder: 'API key…',
        keysUrl: 'https://pika.art',
        keyHint: 'From your Pika account API settings',
    },
    {
        id: 'openai',
        name: 'OpenAI',
        storageKey: 'openai_key',
        category: 'multi',
        blurb: 'Sora video and GPT-Image / DALL·E image generation.',
        models: 'Sora, GPT-Image-1, DALL·E 3',
        placeholder: 'sk-…',
        keysUrl: 'https://platform.openai.com/api-keys',
        keyHint: 'Secret key (sk-…) from platform.openai.com',
    },
    {
        id: 'google',
        name: 'Google (Veo / Imagen)',
        storageKey: 'google_genai_key',
        category: 'multi',
        blurb: 'Veo video and Imagen image generation via the Gemini API.',
        models: 'Veo 3, Imagen 4',
        placeholder: 'AIza…',
        keysUrl: 'https://aistudio.google.com/apikey',
        keyHint: 'Gemini API key from Google AI Studio',
    },
    {
        id: 'stability',
        name: 'Stability AI',
        storageKey: 'stability_key',
        category: 'multi',
        blurb: 'Stable Diffusion images and Stable Video Diffusion.',
        models: 'SD 3.5, Stable Video',
        placeholder: 'sk-…',
        keysUrl: 'https://platform.stability.ai/account/keys',
        keyHint: 'From platform.stability.ai → API Keys',
    },
    {
        id: 'replicate',
        name: 'Replicate',
        storageKey: 'replicate_key',
        category: 'multi',
        blurb: 'Run thousands of community image/video models.',
        models: 'Flux, Wan, Kling, LTX, and more',
        placeholder: 'r8_…',
        keysUrl: 'https://replicate.com/account/api-tokens',
        keyHint: 'API token (r8_…) from replicate.com',
    },
    {
        id: 'fal',
        name: 'fal.ai',
        storageKey: 'fal_key',
        category: 'multi',
        blurb: 'Fast hosted image and video model inference.',
        models: 'Flux, Kling, Veo, Wan, LTX',
        placeholder: 'key_id:key_secret',
        keysUrl: 'https://fal.ai/dashboard/keys',
        keyHint: 'From fal.ai → Dashboard → Keys',
    },
];

/** Map for O(1) lookups by id. */
const BY_ID = Object.fromEntries(PROVIDERS.map(p => [p.id, p]));

/**
 * @param {string} id
 * @returns {Provider|undefined}
 */
export function getProvider(id) {
    return BY_ID[id];
}

/** Capability label keys for the UI badge. */
export const CATEGORY_LABEL = {
    multi: 'provider.catMulti',
    video: 'provider.catVideo',
    image: 'provider.catImage',
    audio: 'provider.catAudio',
};
