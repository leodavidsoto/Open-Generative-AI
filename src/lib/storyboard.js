// =============================================================================
// Cinematic Story Engine
// -----------------------------------------------------------------------------
// A small, dependency-free engine that turns a single premise (a logline) into
// a structured storyboard of cinematic scenes. It is intentionally framework
// agnostic so any studio in the suite that needs "cinematic creation" — the
// Reel / Micro-Drama studio, Cinema Studio, marketing spots, trailers, etc. —
// can reuse the same beat decomposition, style language and prompt compiler.
//
// The decomposition is heuristic (no text LLM required): a premise is mapped
// onto a chosen narrative template's beats, then each beat is enriched with a
// visual style and optional camera package into a render-ready prompt.
// =============================================================================

import { buildNanoBananaPrompt } from './promptUtils.js';

/**
 * Narrative templates. Each beat carries a short title and a `directive` that
 * describes, in plain cinematic language, what that beat should depict. The
 * `{premise}` token is replaced with the user's logline at build time.
 */
export const STORY_TEMPLATES = {
    'micro-drama': {
        label: 'Micro-Drama',
        description: 'A punchy 5-beat emotional arc, ideal for vertical reels.',
        beats: [
            { title: 'Hook', directive: 'an arresting opening image that drops us into {premise}, establishing mood and stakes in a single glance' },
            { title: 'Setup', directive: 'the everyday world of {premise}, the protagonist in their element before everything changes' },
            { title: 'Conflict', directive: 'the central tension of {premise} erupting, faces tight with emotion, the situation tipping out of balance' },
            { title: 'Turn', directive: 'a sudden reversal in {premise}, an unexpected revelation that changes the meaning of everything before it' },
            { title: 'Resolution', directive: 'the emotional payoff of {premise}, a final cathartic image that lingers' },
        ],
    },
    'three-act': {
        label: 'Three-Act Short',
        description: 'Classic six-beat dramatic structure for a longer story.',
        beats: [
            { title: 'Ordinary World', directive: 'the calm ordinary world of {premise}, grounded and lived-in' },
            { title: 'Inciting Incident', directive: 'the disruptive event that sets {premise} in motion' },
            { title: 'Rising Action', directive: 'escalating complications within {premise}, momentum building' },
            { title: 'Climax', directive: 'the peak confrontation of {premise}, maximum tension and spectacle' },
            { title: 'Falling Action', directive: 'the aftermath of {premise} settling, consequences landing' },
            { title: 'Resolution', directive: 'the new equilibrium of {premise}, a closing signature shot' },
        ],
    },
    'product-reel': {
        label: 'Product / Ad Reel',
        description: 'A four-beat commercial spot: problem → reveal → benefit → CTA.',
        beats: [
            { title: 'Problem', directive: 'the relatable frustration that {premise} solves, shot with empathy' },
            { title: 'Reveal', directive: 'the hero product of {premise} revealed in a striking beauty shot' },
            { title: 'Benefit', directive: 'a delighted moment showing the benefit of {premise} in real life' },
            { title: 'Call To Action', directive: 'an aspirational closing brand image for {premise}, clean and confident' },
        ],
    },
    'mood-piece': {
        label: 'Mood / Music Piece',
        description: 'Atmospheric, plot-light beats for music videos and vibes.',
        beats: [
            { title: 'Atmosphere', directive: 'an immersive establishing atmosphere of {premise}' },
            { title: 'Motion', directive: 'expressive movement within {premise}, rhythm and energy' },
            { title: 'Intimacy', directive: 'a close, intimate detail of {premise}, texture and feeling' },
            { title: 'Crescendo', directive: 'the visual crescendo of {premise}, light and scale at their peak' },
            { title: 'Fade', directive: 'a quiet fading final image of {premise}' },
        ],
    },
    'custom': {
        label: 'Custom / Even Split',
        description: 'Evenly distributed beats with no imposed dramatic structure.',
        beats: null, // generated dynamically based on requested scene count
    },
};

/**
 * Visual style presets. Each preset contributes descriptive language to every
 * scene prompt, a default palette hint and a shared negative prompt.
 */
export const STYLE_PRESETS = {
    'cinematic': {
        label: 'Cinematic Realism',
        descriptors: 'photorealistic, cinematic color grading, shallow depth of field, natural film grain, anamorphic flare',
        negative: 'cartoon, illustration, low quality, distorted, watermark, text',
    },
    'noir': {
        label: 'Film Noir',
        descriptors: 'high-contrast black and white, hard chiaroscuro lighting, deep shadows, venetian blind light, 1940s noir atmosphere',
        negative: 'colorful, flat lighting, modern, low contrast, watermark, text',
    },
    'cyberpunk': {
        label: 'Neon Cyberpunk',
        descriptors: 'neon-soaked night city, rain-slick reflections, holographic signage, teal and magenta palette, blade-runner atmosphere',
        negative: 'daylight, rural, washed out, low quality, watermark, text',
    },
    'anime': {
        label: 'Anime',
        descriptors: 'expressive anime style, cel shading, dramatic key art composition, vibrant saturated colors, detailed backgrounds',
        negative: 'photorealistic, 3d render, low quality, distorted, watermark, text',
    },
    'vintage': {
        label: 'Vintage Film',
        descriptors: 'warm 16mm film look, faded retro colors, soft halation, dust and scratches, nostalgic 1970s grade',
        negative: 'digital, oversharp, neon, modern, low quality, watermark, text',
    },
    'fantasy': {
        label: 'Epic Fantasy',
        descriptors: 'epic fantasy concept art, volumetric god rays, painterly atmosphere, grand scale, dramatic skies',
        negative: 'mundane, modern technology, low quality, distorted, watermark, text',
    },
    'documentary': {
        label: 'Documentary',
        descriptors: 'natural available light, candid handheld framing, authentic textures, true-to-life color, photojournalistic',
        negative: 'stylized, over-processed, fantasy, cartoon, watermark, text',
    },
    'dreamy': {
        label: 'Dreamy Pastel',
        descriptors: 'soft dreamy haze, pastel color palette, gentle bloom, ethereal diffused light, romantic mood',
        negative: 'harsh, dark, gritty, high contrast, low quality, watermark, text',
    },
};

export const DEFAULT_STYLE = 'cinematic';
export const DEFAULT_TEMPLATE = 'micro-drama';

/** Clamp helper. */
const clamp = (n, min, max) => Math.max(min, Math.min(max, n));

/**
 * Returns the ordered list of beats for a template, padded or trimmed to the
 * requested scene count. The `custom` template (and any over-long request) is
 * filled with generic evenly-spaced beats.
 * @param {string} templateKey
 * @param {number} sceneCount
 * @returns {{title:string, directive:string}[]}
 */
export function getBeats(templateKey, sceneCount) {
    const count = clamp(parseInt(sceneCount, 10) || 5, 1, 12);
    const tpl = STORY_TEMPLATES[templateKey] || STORY_TEMPLATES[DEFAULT_TEMPLATE];

    const generic = (i, total) => ({
        title: `Scene ${i + 1}`,
        directive: `scene ${i + 1} of ${total} depicting {premise}, advancing the story with fresh visual interest`,
    });

    if (!tpl.beats) {
        return Array.from({ length: count }, (_, i) => generic(i, count));
    }

    if (count <= tpl.beats.length) {
        return tpl.beats.slice(0, count).map(b => ({ ...b }));
    }

    // Requested more scenes than the template defines: keep all defined beats
    // and pad with generic continuation beats.
    const beats = tpl.beats.map(b => ({ ...b }));
    for (let i = tpl.beats.length; i < count; i++) {
        beats.push(generic(i, count));
    }
    return beats;
}

/**
 * Compiles a single render-ready image prompt for a scene.
 * @param {string} action - The plain-language description of the scene.
 * @param {Object} [opts]
 * @param {string} [opts.style] - STYLE_PRESETS key.
 * @param {string} [opts.camera] - Camera label (see promptUtils CAMERA_MAP).
 * @param {string} [opts.lens] - Lens label.
 * @param {number} [opts.focal] - Focal length.
 * @param {string} [opts.aperture] - Aperture.
 * @returns {string}
 */
export function buildScenePrompt(action, opts = {}) {
    const style = STYLE_PRESETS[opts.style] || STYLE_PRESETS[DEFAULT_STYLE];
    const parts = [action.trim(), style.descriptors];

    // Layer the cinematic camera package on top when one is supplied.
    if (opts.camera || opts.lens || opts.focal || opts.aperture) {
        const cam = buildNanoBananaPrompt('', opts.camera, opts.lens, opts.focal, opts.aperture);
        if (cam) parts.push(cam);
    }
    return parts.filter(p => p && p.trim()).join(', ');
}

/**
 * Builds a motion prompt for animating a scene keyframe (image-to-video).
 * @param {Object} scene - A scene object (uses scene.action).
 * @param {string} [styleKey]
 * @returns {string}
 */
export function buildClipPrompt(scene, styleKey) {
    const style = STYLE_PRESETS[styleKey] || STYLE_PRESETS[DEFAULT_STYLE];
    return [
        scene.action.trim(),
        'subtle natural motion, gentle camera movement, cinematic parallax',
        style.descriptors,
    ].filter(Boolean).join(', ');
}

/**
 * Builds a full storyboard from a premise.
 * @param {Object} params
 * @param {string} params.premise - The logline / story idea.
 * @param {number} [params.sceneCount=5]
 * @param {string} [params.template='micro-drama']
 * @param {string} [params.style='cinematic']
 * @param {Object} [params.camera] - Optional shared camera package
 *   ({camera, lens, focal, aperture}) applied to every scene prompt.
 * @returns {{id, title, beat, action, prompt, image:null, clip:null, status}[]}
 */
export function buildStoryboard({ premise, sceneCount = 5, template = DEFAULT_TEMPLATE, style = DEFAULT_STYLE, camera = {} } = {}) {
    const logline = (premise || '').trim();
    if (!logline) return [];

    const beats = getBeats(template, sceneCount);

    return beats.map((beat, idx) => {
        const action = beat.directive.replace(/\{premise\}/g, logline);
        return {
            id: `scene-${idx + 1}-${Date.now()}`,
            index: idx,
            title: beat.title,
            beat: beat.title,
            action,
            prompt: buildScenePrompt(action, { style, ...camera }),
            image: null,   // keyframe URL once generated
            clip: null,    // animated clip URL once generated
            status: 'idle', // idle | framing | framed | animating | done | error
        };
    });
}

/**
 * Returns the negative prompt associated with a style preset.
 * @param {string} styleKey
 * @returns {string}
 */
export function getStyleNegative(styleKey) {
    return (STYLE_PRESETS[styleKey] || STYLE_PRESETS[DEFAULT_STYLE]).negative;
}
