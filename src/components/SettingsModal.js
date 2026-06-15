import { LocalModelManager } from './LocalModelManager.js';
import { isLocalAIAvailable } from '../lib/localInferenceClient.js';
import { t } from '../lib/i18n.js';
import { PROVIDERS, CATEGORY_LABEL } from '../lib/providers.js';
import { getKey, setKey, hasKey } from '../lib/credentials.js';

export function SettingsModal(onClose) {
    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.8);display:flex;align-items:center;justify-content:center;z-index:100;';

    const modal = document.createElement('div');
    modal.style.cssText = 'background:var(--bg-card,#111);border-radius:1rem;border:1px solid rgba(255,255,255,0.08);width:min(90vw,36rem);max-height:85vh;display:flex;flex-direction:column;overflow:hidden;';

    // ── Header ────────────────────────────────────────────────────────────────
    const header = document.createElement('div');
    header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;padding:1.25rem 1.5rem;border-bottom:1px solid rgba(255,255,255,0.06);flex-shrink:0;';
    header.innerHTML = `
        <h2 style="font-size:1rem;font-weight:800;color:#fff;margin:0;">${t('settings.title')}</h2>
        <button id="settings-close-btn" style="color:rgba(255,255,255,0.4);background:none;border:none;cursor:pointer;padding:4px;">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M18 6L6 18M6 6l12 12"/></svg>
        </button>
    `;
    modal.appendChild(header);

    // ── Tabs ──────────────────────────────────────────────────────────────────
    const TABS = [
        { id: 'api', label: t('settings.apiKey') },
        ...(isLocalAIAvailable() ? [{ id: 'local', label: t('settings.localModels') }] : []),
    ];

    let activeTab = 'api';

    const tabBar = document.createElement('div');
    tabBar.style.cssText = 'display:flex;gap:0.25rem;padding:0.75rem 1.5rem 0;border-bottom:1px solid rgba(255,255,255,0.06);flex-shrink:0;';

    const tabBtns = {};
    TABS.forEach(({ id, label }) => {
        const btn = document.createElement('button');
        btn.textContent = label;
        btn.style.cssText = 'padding:0.4rem 0.75rem;border-radius:0.5rem 0.5rem 0 0;font-size:0.75rem;font-weight:700;border:none;cursor:pointer;transition:all 0.15s;';
        btn.onclick = () => switchTab(id);
        tabBtns[id] = btn;
        tabBar.appendChild(btn);
    });
    modal.appendChild(tabBar);

    // ── Body ──────────────────────────────────────────────────────────────────
    const body = document.createElement('div');
    body.style.cssText = 'flex:1;overflow-y:auto;padding:1.5rem;';
    modal.appendChild(body);

    // ── Tab: API Keys (multi-provider) ─────────────────────────────────────────
    const apiPanel = document.createElement('div');
    apiPanel.style.cssText = 'display:flex;flex-direction:column;gap:0.75rem;';

    const intro = document.createElement('p');
    intro.style.cssText = 'font-size:0.72rem;color:rgba(255,255,255,0.4);margin:0 0 0.25rem;line-height:1.5;';
    intro.textContent = t('providers.intro');
    apiPanel.appendChild(intro);

    // Build one card per provider.
    PROVIDERS.forEach((p) => {
        const card = document.createElement('div');
        card.style.cssText = 'background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.08);border-radius:0.85rem;padding:0.85rem 0.95rem;';

        const dotColor = () => (hasKey(p.id) ? 'var(--color-primary,#22d3ee)' : 'rgba(255,255,255,0.2)');

        const head = document.createElement('div');
        head.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:0.5rem;margin-bottom:0.55rem;';
        head.innerHTML = `
            <div style="display:flex;align-items:center;gap:0.5rem;min-width:0;">
                <span class="prov-dot" style="width:8px;height:8px;border-radius:99px;background:${dotColor()};flex-shrink:0;"></span>
                <span style="font-size:0.85rem;font-weight:800;color:#fff;">${p.name}</span>
                ${p.builtIn ? `<span style="font-size:0.58rem;font-weight:800;text-transform:uppercase;letter-spacing:0.08em;color:#000;background:var(--color-primary,#22d3ee);padding:1px 6px;border-radius:99px;">${t('providers.default')}</span>` : ''}
                <span style="font-size:0.58rem;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:rgba(255,255,255,0.45);border:1px solid rgba(255,255,255,0.12);padding:1px 6px;border-radius:99px;">${t(CATEGORY_LABEL[p.category] || 'provider.catMulti')}</span>
            </div>
            <a href="${p.keysUrl}" target="_blank" rel="noreferrer" style="font-size:0.65rem;font-weight:700;color:rgba(255,255,255,0.45);text-decoration:none;white-space:nowrap;">${t('providers.getKey')} →</a>
        `;
        card.appendChild(head);

        const blurb = document.createElement('p');
        blurb.style.cssText = 'font-size:0.66rem;color:rgba(255,255,255,0.35);margin:0 0 0.55rem;line-height:1.45;';
        blurb.textContent = `${p.blurb} · ${p.models}`;
        card.appendChild(blurb);

        const row = document.createElement('div');
        row.style.cssText = 'display:flex;align-items:center;gap:0.4rem;';

        const input = document.createElement('input');
        input.type = 'password';
        input.value = getKey(p.id);
        input.placeholder = p.placeholder;
        input.title = p.keyHint || '';
        input.style.cssText = 'flex:1;min-width:0;box-sizing:border-box;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.1);border-radius:0.6rem;padding:0.5rem 0.7rem;color:#fff;font-size:0.8rem;outline:none;';

        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.textContent = t('providers.show');
        toggleBtn.style.cssText = 'padding:0.5rem 0.6rem;border-radius:0.6rem;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.1);color:rgba(255,255,255,0.6);font-size:0.62rem;font-weight:700;cursor:pointer;white-space:nowrap;';
        toggleBtn.onclick = () => {
            const showing = input.type === 'text';
            input.type = showing ? 'password' : 'text';
            toggleBtn.textContent = showing ? t('providers.show') : t('providers.hide');
        };

        const saveBtn = document.createElement('button');
        saveBtn.type = 'button';
        saveBtn.textContent = t('common.save');
        saveBtn.style.cssText = 'padding:0.5rem 0.8rem;border-radius:0.6rem;background:var(--color-primary,#22d3ee);color:#000;font-size:0.66rem;font-weight:800;cursor:pointer;border:none;white-space:nowrap;';
        saveBtn.onclick = () => {
            const saved = setKey(p.id, input.value);
            head.querySelector('.prov-dot').style.background = dotColor();
            const original = saveBtn.textContent;
            saveBtn.textContent = saved ? t('providers.saved') : t('providers.cleared');
            setTimeout(() => { saveBtn.textContent = original; }, 1400);
        };

        row.append(input, toggleBtn, saveBtn);
        card.appendChild(row);
        apiPanel.appendChild(card);
    });

    const note = document.createElement('p');
    note.style.cssText = 'font-size:0.66rem;color:rgba(255,255,255,0.3);margin:0.25rem 0 0;line-height:1.5;';
    note.textContent = t('providers.note');
    apiPanel.appendChild(note);

    const footer = document.createElement('div');
    footer.style.cssText = 'display:flex;justify-content:flex-end;gap:0.5rem;margin-top:0.5rem;';
    const doneBtn = document.createElement('button');
    doneBtn.id = 'settings-done-btn';
    doneBtn.textContent = t('providers.done');
    doneBtn.style.cssText = 'padding:0.5rem 1rem;border-radius:0.5rem;background:rgba(255,255,255,0.08);border:1px solid rgba(255,255,255,0.12);color:#fff;font-size:0.75rem;font-weight:700;cursor:pointer;';
    footer.appendChild(doneBtn);
    apiPanel.appendChild(footer);

    // ── Tab: Local Models ─────────────────────────────────────────────────────
    const localPanel = LocalModelManager();

    // ── Tab switching ─────────────────────────────────────────────────────────
    const switchTab = (id) => {
        activeTab = id;
        body.innerHTML = '';

        TABS.forEach(({ id: tid }) => {
            const btn = tabBtns[tid];
            if (tid === id) {
                btn.style.background = 'rgba(255,255,255,0.08)';
                btn.style.color = '#fff';
            } else {
                btn.style.background = 'transparent';
                btn.style.color = 'rgba(255,255,255,0.4)';
            }
        });

        if (id === 'api') body.appendChild(apiPanel);
        if (id === 'local') body.appendChild(localPanel);
    };

    switchTab('api');

    // ── API key save/cancel handlers ──────────────────────────────────────────
    const close = () => {
        if (document.body.contains(overlay)) document.body.removeChild(overlay);
        if (onClose) onClose();
    };

    doneBtn.onclick = close;

    header.querySelector('#settings-close-btn').onclick = close;
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });

    overlay.appendChild(modal);
    return overlay;
}
