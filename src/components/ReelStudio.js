import { muapi } from '../lib/muapi.js';
import { AuthModal } from './AuthModal.js';
import { t } from '../lib/i18n.js';
import {
    STORY_TEMPLATES,
    STYLE_PRESETS,
    DEFAULT_STYLE,
    DEFAULT_TEMPLATE,
    buildStoryboard,
    buildScenePrompt,
    buildClipPrompt,
    getStyleNegative,
} from '../lib/storyboard.js';

// Image model used for keyframe generation, and a small pool of image-to-video
// models the user can pick from for animating each keyframe.
const FRAME_MODEL = 'nano-banana-pro';
const CLIP_MODELS = [
    { id: 'kling-v2.1-standard-i2v', label: 'Kling 2.1 Standard' },
    { id: 'seedance-lite-i2v', label: 'Seedance Lite' },
    { id: 'wan2.2-image-to-video', label: 'Wan 2.2' },
    { id: 'minimax-hailuo-02-standard-i2v', label: 'Hailuo 02' },
];

const PERSIST_KEY = 'reel_project';

export function ReelStudio() {
    const container = document.createElement('div');
    container.className = 'w-full h-full flex flex-col bg-black relative overflow-hidden';

    // --- State ---
    const state = {
        premise: '',
        template: DEFAULT_TEMPLATE,
        style: DEFAULT_STYLE,
        aspect_ratio: '9:16',
        sceneCount: 5,
        clipModel: CLIP_MODELS[0].id,
        scenes: [],
    };

    // ==========================================================================
    // SETUP VIEW (empty state) — premise + story controls
    // ==========================================================================
    const setupView = document.createElement('div');
    setupView.className = 'flex-1 flex flex-col items-center justify-center px-4 py-8 overflow-y-auto animate-fade-in-up';

    const setupCard = document.createElement('div');
    setupCard.className = 'w-full max-w-2xl bg-[#101010] border border-white/10 rounded-3xl p-6 md:p-8 shadow-2xl';

    setupCard.innerHTML = `
        <div class="mb-1 text-[11px] font-bold text-primary tracking-[0.25em] uppercase">${t('reel.tagline')}</div>
        <h1 class="text-3xl md:text-4xl font-black text-transparent bg-clip-text bg-gradient-to-b from-white to-white/50 tracking-tight mb-2">${t('reel.headline')}</h1>
        <p class="text-sm text-white/40 mb-6">${t('reel.subtitle')}</p>
    `;

    // Premise textarea
    const premiseWrap = document.createElement('div');
    premiseWrap.className = 'mb-5';
    premiseWrap.innerHTML = `<label class="block text-[10px] font-bold text-white/50 uppercase tracking-widest mb-2">${t('reel.premiseLabel')}</label>`;
    const premiseInput = document.createElement('textarea');
    premiseInput.className = 'w-full bg-white/5 border border-white/10 rounded-xl px-4 py-3 text-white text-base placeholder:text-white/20 focus:outline-none focus:border-primary/50 resize-none leading-relaxed';
    premiseInput.rows = 3;
    premiseInput.placeholder = t('reel.premisePlaceholder');
    premiseInput.oninput = () => { state.premise = premiseInput.value; };
    premiseWrap.appendChild(premiseInput);
    setupCard.appendChild(premiseWrap);

    // Controls grid
    const controlsGrid = document.createElement('div');
    controlsGrid.className = 'grid grid-cols-2 md:grid-cols-4 gap-3 mb-6';

    const makeSelect = (labelKey, options, value, onChange) => {
        const wrap = document.createElement('div');
        wrap.className = 'flex flex-col gap-1.5';
        const label = document.createElement('label');
        label.className = 'text-[10px] font-bold text-white/50 uppercase tracking-widest';
        label.textContent = t(labelKey);
        const select = document.createElement('select');
        select.className = 'w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-primary/50';
        options.forEach(o => {
            const opt = document.createElement('option');
            opt.value = o.value;
            opt.textContent = o.label;
            if (o.value === value) opt.selected = true;
            select.appendChild(opt);
        });
        select.onchange = () => onChange(select.value);
        wrap.appendChild(label);
        wrap.appendChild(select);
        return wrap;
    };

    controlsGrid.appendChild(makeSelect('reel.template',
        Object.entries(STORY_TEMPLATES).map(([value, tpl]) => ({ value, label: tpl.label })),
        state.template, v => { state.template = v; }));

    controlsGrid.appendChild(makeSelect('reel.style',
        Object.entries(STYLE_PRESETS).map(([value, s]) => ({ value, label: s.label })),
        state.style, v => { state.style = v; }));

    controlsGrid.appendChild(makeSelect('reel.aspect',
        ['9:16', '16:9', '1:1', '4:5', '21:9'].map(v => ({ value: v, label: v })),
        state.aspect_ratio, v => { state.aspect_ratio = v; }));

    controlsGrid.appendChild(makeSelect('reel.scenes',
        [3, 4, 5, 6, 7, 8].map(v => ({ value: String(v), label: `${v}` })),
        String(state.sceneCount), v => { state.sceneCount = parseInt(v, 10); }));

    setupCard.appendChild(controlsGrid);

    // Generate storyboard button
    const buildBtn = document.createElement('button');
    buildBtn.className = 'w-full h-12 bg-primary text-black rounded-xl font-black text-sm uppercase tracking-wide hover:bg-white transition-colors shadow-lg disabled:opacity-50 disabled:cursor-not-allowed';
    buildBtn.textContent = t('reel.buildStoryboard');
    buildBtn.onclick = () => {
        const premise = premiseInput.value.trim();
        if (!premise) {
            premiseInput.focus();
            premiseInput.classList.add('border-red-500/60');
            setTimeout(() => premiseInput.classList.remove('border-red-500/60'), 1200);
            return;
        }
        state.premise = premise;
        state.scenes = buildStoryboard({
            premise,
            sceneCount: state.sceneCount,
            template: state.template,
            style: state.style,
        });
        persist();
        showWorkspace();
    };
    setupCard.appendChild(buildBtn);

    setupView.appendChild(setupCard);
    container.appendChild(setupView);

    // ==========================================================================
    // WORKSPACE VIEW — storyboard grid
    // ==========================================================================
    const workspace = document.createElement('div');
    workspace.className = 'flex-1 flex flex-col overflow-hidden hidden';

    // Toolbar
    const toolbar = document.createElement('div');
    toolbar.className = 'flex items-center justify-between gap-3 px-4 md:px-6 py-3 border-b border-white/10 bg-black/60 backdrop-blur-md flex-wrap';

    const toolbarLeft = document.createElement('div');
    toolbarLeft.className = 'flex flex-col min-w-0';
    const projectTitle = document.createElement('div');
    projectTitle.className = 'text-sm font-bold text-white truncate max-w-[50vw]';
    const projectMeta = document.createElement('div');
    projectMeta.className = 'text-[10px] text-white/40 uppercase tracking-widest';
    toolbarLeft.appendChild(projectTitle);
    toolbarLeft.appendChild(projectMeta);

    const toolbarRight = document.createElement('div');
    toolbarRight.className = 'flex items-center gap-2 flex-wrap';

    const makeToolBtn = (label, primary = false) => {
        const btn = document.createElement('button');
        btn.className = primary
            ? 'px-4 py-2 bg-primary text-black rounded-lg text-[11px] font-black uppercase tracking-wide hover:bg-white transition-colors disabled:opacity-40 disabled:cursor-not-allowed'
            : 'px-4 py-2 bg-white/5 border border-white/10 text-white rounded-lg text-[11px] font-bold uppercase tracking-wide hover:bg-white/10 transition-colors disabled:opacity-40 disabled:cursor-not-allowed';
        btn.textContent = label;
        return btn;
    };

    // Clip model picker
    const clipModelSelect = document.createElement('select');
    clipModelSelect.className = 'bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-[11px] text-white focus:outline-none focus:border-primary/50';
    clipModelSelect.title = t('reel.clipModelTooltip');
    CLIP_MODELS.forEach(m => {
        const opt = document.createElement('option');
        opt.value = m.id;
        opt.textContent = m.label;
        clipModelSelect.appendChild(opt);
    });
    clipModelSelect.onchange = () => { state.clipModel = clipModelSelect.value; persist(); };

    const framesAllBtn = makeToolBtn(t('reel.generateFrames'), true);
    const animateAllBtn = makeToolBtn(t('reel.animateAll'));
    const playReelBtn = makeToolBtn(t('reel.playReel'));
    const newBtn = makeToolBtn(t('reel.newReel'));

    toolbarRight.append(clipModelSelect, framesAllBtn, animateAllBtn, playReelBtn, newBtn);
    toolbar.appendChild(toolbarLeft);
    toolbar.appendChild(toolbarRight);
    workspace.appendChild(toolbar);

    // Scene grid (scrollable)
    const gridScroll = document.createElement('div');
    gridScroll.className = 'flex-1 overflow-y-auto p-4 md:p-6';
    const grid = document.createElement('div');
    grid.className = 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 max-w-7xl mx-auto';
    gridScroll.appendChild(grid);
    workspace.appendChild(gridScroll);

    container.appendChild(workspace);

    // ==========================================================================
    // REEL PLAYER OVERLAY — sequential playback of generated clips
    // ==========================================================================
    const playerOverlay = document.createElement('div');
    playerOverlay.className = 'fixed inset-0 bg-black/90 backdrop-blur-xl z-[60] hidden flex-col items-center justify-center p-4';

    const playerInner = document.createElement('div');
    playerInner.className = 'w-full max-w-md flex flex-col items-center gap-4';

    const reelVideo = document.createElement('video');
    reelVideo.className = 'w-full rounded-2xl border border-white/10 shadow-2xl bg-black max-h-[70vh]';
    reelVideo.controls = true;
    reelVideo.autoplay = true;
    reelVideo.playsInline = true;

    const reelProgress = document.createElement('div');
    reelProgress.className = 'text-[11px] font-bold text-white/60 uppercase tracking-widest';

    const playerControls = document.createElement('div');
    playerControls.className = 'flex items-center gap-3';
    const closePlayerBtn = makeToolBtn(t('reel.close'));
    const downloadAllBtn = makeToolBtn(t('reel.downloadAll'), true);
    playerControls.append(closePlayerBtn, downloadAllBtn);

    playerInner.append(reelVideo, reelProgress, playerControls);
    playerOverlay.appendChild(playerInner);
    container.appendChild(playerOverlay);

    let reelQueue = [];
    let reelIndex = 0;

    const playReel = () => {
        reelQueue = state.scenes.filter(s => s.clip).map(s => s.clip);
        if (reelQueue.length === 0) {
            alert(t('reel.noClips'));
            return;
        }
        reelIndex = 0;
        playerOverlay.classList.remove('hidden');
        playerOverlay.classList.add('flex');
        playCurrent();
    };

    const playCurrent = () => {
        reelProgress.textContent = `${t('reel.scene')} ${reelIndex + 1} / ${reelQueue.length}`;
        reelVideo.src = reelQueue[reelIndex];
        reelVideo.play().catch(() => {});
    };

    reelVideo.onended = () => {
        if (reelIndex < reelQueue.length - 1) {
            reelIndex++;
            playCurrent();
        }
    };

    closePlayerBtn.onclick = () => {
        reelVideo.pause();
        playerOverlay.classList.add('hidden');
        playerOverlay.classList.remove('flex');
    };

    downloadAllBtn.onclick = async () => {
        for (let i = 0; i < reelQueue.length; i++) {
            await downloadUrl(reelQueue[i], `reel-scene-${i + 1}.mp4`);
        }
    };

    // ==========================================================================
    // Helpers
    // ==========================================================================
    function persist() {
        try {
            localStorage.setItem(PERSIST_KEY, JSON.stringify({
                premise: state.premise,
                template: state.template,
                style: state.style,
                aspect_ratio: state.aspect_ratio,
                sceneCount: state.sceneCount,
                clipModel: state.clipModel,
                scenes: state.scenes,
            }));
        } catch (e) { /* storage full — ignore */ }
    }

    function ensureApiKey(retry) {
        const apiKey = localStorage.getItem('muapi_key');
        if (!apiKey) {
            AuthModal(retry);
            return false;
        }
        return true;
    }

    async function downloadUrl(url, filename) {
        try {
            const res = await fetch(url);
            const blob = await res.blob();
            const blobUrl = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = blobUrl;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(blobUrl);
        } catch (e) {
            window.open(url, '_blank');
        }
    }

    function showWorkspace() {
        setupView.classList.add('hidden');
        workspace.classList.remove('hidden');
        workspace.classList.add('flex');
        clipModelSelect.value = state.clipModel;
        projectTitle.textContent = state.premise;
        projectMeta.textContent = `${STORY_TEMPLATES[state.template]?.label || ''} · ${STYLE_PRESETS[state.style]?.label || ''} · ${state.aspect_ratio} · ${state.scenes.length} ${t('reel.scenesWord')}`;
        renderGrid();
    }

    function showSetup() {
        workspace.classList.add('hidden');
        workspace.classList.remove('flex');
        setupView.classList.remove('hidden');
    }

    // --- Scene card rendering ---
    function renderGrid() {
        grid.innerHTML = '';
        state.scenes.forEach((scene, idx) => grid.appendChild(renderSceneCard(scene, idx)));
    }

    function renderSceneCard(scene, idx) {
        const card = document.createElement('div');
        card.className = 'bg-[#101010] border border-white/10 rounded-2xl overflow-hidden flex flex-col';

        // Media area
        const media = document.createElement('div');
        media.className = 'relative w-full aspect-[9/16] bg-white/5 flex items-center justify-center overflow-hidden';
        if (state.aspect_ratio === '16:9' || state.aspect_ratio === '21:9') media.className = media.className.replace('aspect-[9/16]', 'aspect-video');
        else if (state.aspect_ratio === '1:1') media.className = media.className.replace('aspect-[9/16]', 'aspect-square');

        const renderMedia = () => {
            media.innerHTML = '';
            if (scene.clip) {
                const v = document.createElement('video');
                v.src = scene.clip;
                v.className = 'w-full h-full object-cover';
                v.controls = true;
                v.loop = true;
                v.muted = true;
                v.playsInline = true;
                media.appendChild(v);
            } else if (scene.image) {
                const img = document.createElement('img');
                img.src = scene.image;
                img.className = 'w-full h-full object-cover';
                media.appendChild(img);
            } else {
                const ph = document.createElement('div');
                ph.className = 'text-white/20 text-xs font-bold uppercase tracking-widest';
                ph.textContent = t('reel.noFrame');
                media.appendChild(ph);
            }

            // Status badge
            if (scene.status === 'framing' || scene.status === 'animating') {
                const overlay = document.createElement('div');
                overlay.className = 'absolute inset-0 bg-black/70 flex flex-col items-center justify-center gap-2';
                overlay.innerHTML = `
                    <div class="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin"></div>
                    <span class="text-[10px] font-bold text-white/70 uppercase tracking-widest">${scene.status === 'framing' ? t('reel.framing') : t('reel.animating')}</span>
                `;
                media.appendChild(overlay);
            } else if (scene.status === 'error') {
                const overlay = document.createElement('div');
                overlay.className = 'absolute inset-0 bg-red-950/50 flex items-center justify-center';
                overlay.innerHTML = `<span class="text-[10px] font-bold text-red-300 uppercase tracking-widest">${t('reel.failed')}</span>`;
                media.appendChild(overlay);
            }

            // Beat badge
            const badge = document.createElement('div');
            badge.className = 'absolute top-2 left-2 px-2 py-1 bg-black/70 rounded-md text-[9px] font-bold text-primary uppercase tracking-widest';
            badge.textContent = `${idx + 1}. ${scene.title}`;
            media.appendChild(badge);
        };
        renderMedia();
        card.appendChild(media);

        // Body
        const body = document.createElement('div');
        body.className = 'p-3 flex flex-col gap-2';

        // Editable prompt
        const promptArea = document.createElement('textarea');
        promptArea.className = 'w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-[11px] text-white/80 placeholder:text-white/20 focus:outline-none focus:border-primary/50 resize-none leading-relaxed';
        promptArea.rows = 3;
        promptArea.value = scene.prompt;
        promptArea.oninput = () => { scene.prompt = promptArea.value; persist(); };
        body.appendChild(promptArea);

        // Buttons
        const btnRow = document.createElement('div');
        btnRow.className = 'flex items-center gap-2';

        const frameBtn = document.createElement('button');
        frameBtn.className = 'flex-1 px-3 py-2 bg-white/10 hover:bg-white/20 text-white rounded-lg text-[10px] font-bold uppercase tracking-wide transition-colors disabled:opacity-40 disabled:cursor-not-allowed';
        frameBtn.textContent = scene.image ? t('reel.reframe') : t('reel.frame');
        frameBtn.onclick = () => generateFrame(scene);

        const animateBtn = document.createElement('button');
        animateBtn.className = 'flex-1 px-3 py-2 bg-primary/90 hover:bg-primary text-black rounded-lg text-[10px] font-black uppercase tracking-wide transition-colors disabled:opacity-40 disabled:cursor-not-allowed';
        animateBtn.textContent = t('reel.animate');
        animateBtn.disabled = !scene.image;
        animateBtn.title = scene.image ? '' : t('reel.frameFirst');
        animateBtn.onclick = () => generateClip(scene);

        btnRow.append(frameBtn, animateBtn);
        body.appendChild(btnRow);

        // Download row (when media exists)
        if (scene.image || scene.clip) {
            const dlRow = document.createElement('div');
            dlRow.className = 'flex items-center gap-2';
            if (scene.image) {
                const dlImg = document.createElement('button');
                dlImg.className = 'flex-1 px-2 py-1.5 text-[9px] font-bold text-white/50 hover:text-white uppercase tracking-widest transition-colors';
                dlImg.textContent = t('reel.dlFrame');
                dlImg.onclick = () => downloadUrl(scene.image, `reel-scene-${idx + 1}.jpg`);
                dlRow.appendChild(dlImg);
            }
            if (scene.clip) {
                const dlClip = document.createElement('button');
                dlClip.className = 'flex-1 px-2 py-1.5 text-[9px] font-bold text-white/50 hover:text-white uppercase tracking-widest transition-colors';
                dlClip.textContent = t('reel.dlClip');
                dlClip.onclick = () => downloadUrl(scene.clip, `reel-scene-${idx + 1}.mp4`);
                dlRow.appendChild(dlClip);
            }
            body.appendChild(dlRow);
        }

        card.appendChild(body);

        // Attach a re-render hook so generation updates this card in place.
        scene._rerender = () => {
            const fresh = renderSceneCard(scene, idx);
            card.replaceWith(fresh);
        };

        return card;
    }

    // --- Generation ---
    async function generateFrame(scene) {
        if (!ensureApiKey(() => generateFrame(scene))) return;
        scene.status = 'framing';
        scene._rerender?.();
        try {
            const res = await muapi.generateImage({
                model: FRAME_MODEL,
                prompt: scene.prompt,
                aspect_ratio: state.aspect_ratio,
                resolution: '2k',
                negative_prompt: getStyleNegative(state.style),
            });
            if (res && res.url) {
                scene.image = res.url;
                scene.clip = null; // keyframe changed — invalidate stale clip
                scene.status = 'framed';
            } else {
                throw new Error('No image returned');
            }
        } catch (e) {
            console.error('[Reel] Frame error:', e);
            scene.status = 'error';
        } finally {
            persist();
            scene._rerender?.();
        }
    }

    async function generateClip(scene) {
        if (!scene.image) return;
        if (!ensureApiKey(() => generateClip(scene))) return;
        scene.status = 'animating';
        scene._rerender?.();
        try {
            const res = await muapi.generateI2V({
                model: state.clipModel,
                image_url: scene.image,
                prompt: buildClipPrompt(scene, state.style),
                aspect_ratio: state.aspect_ratio,
            });
            if (res && res.url) {
                scene.clip = res.url;
                scene.status = 'done';
            } else {
                throw new Error('No clip returned');
            }
        } catch (e) {
            console.error('[Reel] Clip error:', e);
            scene.status = 'error';
        } finally {
            persist();
            scene._rerender?.();
        }
    }

    // Batch operations run sequentially to respect API rate limits.
    async function runBatch(btn, labelKey, fn, filter) {
        if (!ensureApiKey(() => runBatch(btn, labelKey, fn, filter))) return;
        const targets = state.scenes.filter(filter);
        if (targets.length === 0) return;
        btn.disabled = true;
        const original = btn.textContent;
        for (let i = 0; i < targets.length; i++) {
            btn.textContent = `${t(labelKey)} ${i + 1}/${targets.length}`;
            await fn(targets[i]);
        }
        btn.disabled = false;
        btn.textContent = original;
    }

    framesAllBtn.onclick = () => runBatch(framesAllBtn, 'reel.framing', generateFrame, s => !s.image || s.status === 'error');
    animateAllBtn.onclick = () => runBatch(animateAllBtn, 'reel.animating', generateClip, s => s.image && !s.clip);
    playReelBtn.onclick = playReel;
    newBtn.onclick = () => {
        if (state.scenes.some(s => s.image || s.clip) && !confirm(t('reel.newConfirm'))) return;
        showSetup();
    };

    // ==========================================================================
    // Restore a previous project if one exists.
    // ==========================================================================
    try {
        const saved = JSON.parse(localStorage.getItem(PERSIST_KEY) || 'null');
        if (saved && saved.premise && Array.isArray(saved.scenes) && saved.scenes.length) {
            Object.assign(state, saved);
            // Reset any in-flight statuses left over from a previous session.
            state.scenes.forEach(s => {
                if (s.status === 'framing' || s.status === 'animating') s.status = s.image ? 'framed' : 'idle';
            });
            premiseInput.value = state.premise;
            showWorkspace();
        }
    } catch (e) { /* corrupt storage — start fresh */ }

    return container;
}
