// =============================================================================
// Credentials Store
// -----------------------------------------------------------------------------
// Thin, framework-agnostic accessor over localStorage for per-provider API
// keys defined in providers.js. Keys never leave the browser; this is the one
// place generation code should read/write provider secrets so storage details
// stay in a single spot.
// =============================================================================

import { PROVIDERS, getProvider } from './providers.js';

/**
 * Returns the stored key for a provider, or '' if none is set.
 * @param {string} providerId
 * @returns {string}
 */
export function getKey(providerId) {
    const p = getProvider(providerId);
    if (!p) return '';
    try {
        return localStorage.getItem(p.storageKey) || '';
    } catch (e) {
        return '';
    }
}

/**
 * Stores (or clears, when value is empty) a provider key.
 * @param {string} providerId
 * @param {string} value
 * @returns {boolean} true if a key was saved, false if it was cleared
 */
export function setKey(providerId, value) {
    const p = getProvider(providerId);
    if (!p) throw new Error(`Unknown provider: ${providerId}`);
    const trimmed = (value || '').trim();
    if (trimmed) {
        localStorage.setItem(p.storageKey, trimmed);
        return true;
    }
    localStorage.removeItem(p.storageKey);
    return false;
}

/**
 * Removes a provider key.
 * @param {string} providerId
 */
export function clearKey(providerId) {
    const p = getProvider(providerId);
    if (p) localStorage.removeItem(p.storageKey);
}

/**
 * @param {string} providerId
 * @returns {boolean} whether a non-empty key is stored
 */
export function hasKey(providerId) {
    return getKey(providerId).length > 0;
}

/**
 * Lists the ids of every provider that currently has a key configured.
 * @returns {string[]}
 */
export function getConfiguredProviders() {
    return PROVIDERS.filter(p => hasKey(p.id)).map(p => p.id);
}

/**
 * Masks a secret for display, e.g. "sk-ab…7f9". Empty input → ''.
 * @param {string} key
 * @returns {string}
 */
export function maskKey(key) {
    if (!key) return '';
    if (key.length <= 8) return '•'.repeat(key.length);
    return `${key.slice(0, 4)}…${key.slice(-3)}`;
}
