import { DEFAULT_SETTINGS, EDITOR_DEFAULTS, defaultPresets } from './defaults.js';

export const KEY = 'redline';
export const st = () => SillyTavern.getContext();

export function settings() {
    const all = st().extensionSettings;
    return all[KEY] ??= {};
}

export function initSettings() {
    const s = settings();
    for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) s[k] ??= v;
    if (!Array.isArray(s.presets) || !s.presets.length) s.presets = defaultPresets();
    for (const p of s.presets) p.editors = p.editors.map(e => ({ ...EDITOR_DEFAULTS, ...e }));
    if (!s.presets[s.active_preset]) s.active_preset = 0;
}

export const save = () => st().saveSettingsDebounced();
export const preset = () => settings().presets[settings().active_preset];
/** The active preset's own word cap, or the general one when the preset has none. */
export const wordCap = () => preset().cap_percent ?? settings().cap_percent;
export const log = (...a) => { if (settings().debug) console.log('[Redline]', ...a); };
export const toast = (kind, text) => globalThis.toastr?.[kind](text, 'Redline');

/** Per-chat notes kept by the story editor. */
export const notes = () => ({ style_sheet: '', carry_forward: '', ...(st().chatMetadata?.[KEY] ?? {}) });
export async function saveNotes(patch) {
    st().chatMetadata[KEY] = { ...notes(), ...patch };
    await st().saveMetadata();
    applyInjection();
}
export function applyInjection() {
    const text = settings().enabled && settings().inject_carry_forward ? notes().carry_forward.trim() : '';
    // position 1 = in chat, at depth 1, as system
    st().setExtensionPrompt('redline_carry_forward', text ? `[Editor's notes for the next message]\n${text}` : '', 1, 1, false, 0);
}

export const last = { original: '', result: '', report: '' };

/** Small DOM builder. Strings always become text nodes, so story text can never inject HTML. */
export function h(tag, props = {}, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
        if (v == null) continue;
        if (k === 'class') el.className = v;
        else if (k === 'dataset') Object.assign(el.dataset, v);
        else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
        else if (k in el) el[k] = v;
        else el.setAttribute(k, v);
    }
    el.append(...children.flat().filter(c => c != null && c !== false));
    return el;
}
