import { EDITOR_DEFAULTS, NEW_PROMPTS, ROLES, builtinPrompt, defaultPresets } from './defaults.js';
import { st, settings, preset, save, notes, saveNotes, applyInjection, toast, h } from './state.js';
import { profiles } from './llm.js';
import { transferEditors } from './transfer.js';
import { editMessage, lastAiMessage } from './actions.js';

let root;
const open = new Set();

const check = (obj, key, label, title, after) => h('label', { class: 'checkbox_label', title },
    h('input', { type: 'checkbox', checked: Boolean(obj[key]), dataset: { key }, onchange: e => { obj[key] = e.target.checked; save(); after?.(); } }), h('span', {}, label));
const number = (obj, key, label, title, min = 0, step = 1, after) => h('label', { class: 'redline_number', title }, h('span', {}, label),
    h('input', { type: 'number', class: 'text_pole', min, step, value: obj[key], dataset: { key }, onchange: e => { obj[key] = Math.max(min, Number(e.target.value) || 0); e.target.value = obj[key]; save(); after?.(); } }));
/** The active preset's own word cap; empty means the general setting applies. */
const presetCap = () => h('label', { class: 'redline_number', title: 'Only for this preset. Leave empty to use the general setting above. 0 turns the cap off' }, h('span', {}, 'Max words changed in this preset (%)'),
    h('input', { type: 'number', class: 'text_pole', min: 0, step: 1, value: preset().cap_percent ?? '', placeholder: `${settings().cap_percent} (general)`, id: 'redline_preset_cap', onchange: e => {
        const v = e.target.value.trim();
        if (v === '') delete preset().cap_percent; else preset().cap_percent = Math.max(0, Number(v) || 0);
        e.target.value = preset().cap_percent ?? '';
        save();
    } }));
const icon = (name, title, onclick) => h('div', { class: `menu_button fa-solid ${name}`, title, onclick });
const drawer = (title, body, isOpen, onToggle) => {
    const content = h('div', { class: 'redline_drawer_body', hidden: !isOpen }, body);
    return h('div', { class: 'redline_drawer' }, h('div', { class: 'redline_drawer_head', onclick: () => { content.hidden = !content.hidden; onToggle?.(!content.hidden); } }, h('b', {}, title), h('i', { class: 'fa-solid fa-chevron-down' })), content);
};

function connectionSelect(obj, key, emptyLabel) {
    const list = profiles();
    const missing = obj[key] && !list.some(p => p.id === obj[key]);
    return h('select', { class: 'text_pole', dataset: { key }, title: 'Connection profile', onchange: e => { obj[key] = e.target.value; save(); } },
        h('option', { value: '' }, emptyLabel),
        missing && h('option', { value: obj[key], selected: true }, '(missing profile: default is used)'),
        list.map(p => h('option', { value: p.id, selected: p.id === obj[key] }, p.name)));
}

/** Dialog to copy or move editors from the active preset to another one. */
async function transferDialog(preselected = []) {
    const { Popup, POPUP_TYPE, POPUP_RESULT } = st();
    const source = preset(), others = settings().presets.filter(p => p !== source);
    if (!others.length) return toast('info', 'Add or duplicate a preset first.');
    const picked = new Set(preselected);
    const target = h('select', { class: 'text_pole', id: 'redline_transfer_target' }, others.map((p, i) => h('option', { value: i }, p.name)));
    const groups = Object.keys(ROLES).map(role => {
        const mine = source.editors.filter(e => e.role === role);
        return mine.length ? h('div', {}, h('b', {}, ROLES[role].title), mine.map(e => h('label', { class: 'checkbox_label' },
            h('input', { type: 'checkbox', checked: picked.has(e.id), dataset: { id: e.id }, onchange: ev => { if (ev.target.checked) picked.add(e.id); else picked.delete(e.id); } }),
            h('span', {}, e.name)))) : '';
    });
    const MOVE = 2;
    const popup = new Popup(h('div', { class: 'redline_transfer' }, h('h3', {}, `Copy or move editors from "${source.name}"`), h('label', {}, 'To preset', target), groups),
        POPUP_TYPE.CONFIRM, '', { okButton: 'Copy', cancelButton: 'Cancel', customButtons: [{ text: 'Move', result: MOVE }], allowVerticalScrolling: true });
    const result = await popup.show();
    if (result !== POPUP_RESULT.AFFIRMATIVE && result !== MOVE) return;
    const to = others[Number(target.value)];
    const added = transferEditors(source, to, picked, { move: result === MOVE, newId: () => st().uuidv4() });
    if (!added.length) return toast('info', 'No editors were selected.');
    save();
    render();
    toast('success', `${added.length} editor${added.length === 1 ? '' : 's'} ${result === MOVE ? 'moved' : 'copied'} to "${to.name}".`);
}

function editorRow(e) {
    const list = preset().editors;
    const body = h('div', { class: 'redline_editor_body', hidden: !open.has(e.id) });
    const fill = () => {
        const prompt = h('textarea', { class: 'text_pole', rows: 10, value: e.prompt, onchange: ev => { e.prompt = ev.target.value; save(); } });
        body.replaceChildren(
            h('label', {}, 'Name', h('input', { type: 'text', class: 'text_pole', value: e.name, onchange: ev => { e.name = ev.target.value; save(); render(); } })),
            ['gate', 'finder', 'direct'].includes(e.role) ? h('label', { title: 'Short id shown on this editor\'s findings and edits' }, 'Lane', h('input', { type: 'text', class: 'text_pole', value: e.lane, onchange: ev => { e.lane = ev.target.value.trim().toLowerCase() || 'custom'; save(); } })) : '',
            h('label', {}, 'Prompt', prompt),
            h('div', { class: 'redline_grid' },
                number(e, 'context_length', 'Recent messages', 'How many earlier messages this editor may read'),
                number(e, 'max_tokens', 'Max response tokens', '0 uses the global setting'),
                ['gate', 'editor', 'direct'].includes(e.role) ? number(e, 'rounds', 'Rounds', 'Extra rounds let the editor correct edits that did not match', 1) : '',
                h('label', { class: 'redline_number', title: 'Auto tries tool calls first and falls back to JSON' }, h('span', {}, 'Answer format'),
                    h('select', { class: 'text_pole', onchange: ev => { e.mode = ev.target.value; save(); } },
                        [['auto', 'Auto'], ['tools', 'Tool calls'], ['json', 'JSON']].map(([v, t]) => h('option', { value: v, selected: e.mode === v }, t))))),
            check(e, 'card', 'Character card'), check(e, 'persona', 'My persona'), check(e, 'world_info', 'World Info'),
            check(e, 'style_sheet', 'Style sheet'), check(e, 'use_common', 'Desk rules'),
            h('div', { class: 'flex-container' },
                e.builtin ? icon('fa-rotate-left', 'Restore the default prompt', () => { e.prompt = builtinPrompt(e.builtin) ?? e.prompt; save(); fill(); }) : '',
                icon('fa-copy', 'Duplicate', () => { list.splice(list.indexOf(e) + 1, 0, { ...structuredClone(e), id: st().uuidv4(), name: `${e.name} copy` }); save(); render(); }),
                icon('fa-right-left', 'Copy or move to another preset', () => transferDialog([e.id])),
                icon('fa-trash', 'Delete', async () => { if (await st().Popup.show.confirm('Delete editor?', '')) { list.splice(list.indexOf(e), 1); save(); render(); } })));
    };
    if (open.has(e.id)) fill();
    const toggle = () => { if (open.delete(e.id)) body.hidden = true; else { open.add(e.id); fill(); body.hidden = false; } };
    return h('div', { class: 'redline_editor', dataset: { id: e.id } },
        h('div', { class: 'redline_editor_head' },
            h('i', { class: 'fa-solid fa-grip-vertical redline_handle', title: 'Drag to reorder' }),
            h('input', { type: 'checkbox', checked: e.enabled, title: 'Use this editor', onchange: ev => { e.enabled = ev.target.checked; save(); } }),
            h('span', { class: 'redline_name', onclick: toggle }, e.name),
            connectionSelect(e, 'connection', 'Default'),
            h('i', { class: 'fa-solid fa-chevron-down', onclick: toggle, title: 'Settings' })),
        body);
}

function roleSection(role) {
    const mine = preset().editors.filter(e => e.role === role);
    const list = h('div', { class: 'redline_list', dataset: { role } }, mine.map(editorRow));
    const add = () => {
        const e = { ...EDITOR_DEFAULTS, id: st().uuidv4(), role, name: 'New editor', prompt: NEW_PROMPTS[role], rounds: ['gate', 'editor', 'direct'].includes(role) ? 2 : 1, ...(role === 'gate' ? { name: 'Impersonation cut', lane: 'impersonation', persona: true, context_length: 2 } : {}), use_common: role !== 'judge' };
        preset().editors.push(e); open.add(e.id); save(); render();
    };
    const setAll = on => { mine.forEach(e => { e.enabled = on; }); save(); render(); };
    return h('div', { class: 'redline_section' },
        h('div', { class: 'redline_section_head', title: ROLES[role].hint }, h('b', {}, ROLES[role].title),
            mine.length > 1 ? icon('fa-check-double', 'Turn all on or off', () => setAll(!mine.every(e => e.enabled))) : '', icon('fa-plus', 'Add', add)),
        h('small', {}, ROLES[role].hint), list);
}

function download(name, data) {
    const a = h('a', { href: URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })), download: name });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function selectPreset(i) { settings().active_preset = i; save(); render(); }

async function importPreset(file) {
    try {
        const p = JSON.parse(await file.text());
        if (typeof p?.name !== 'string' || !Array.isArray(p.editors) || !p.editors.every(e => ROLES[e?.role] && typeof e.prompt === 'string')) throw new Error('not a Redline preset');
        const editors = p.editors.map(e => ({ ...EDITOR_DEFAULTS, ...e, name: String(e.name ?? 'Editor'), id: String(e.id ?? st().uuidv4()) }));
        const cap = p.cap_percent == null ? NaN : Number(p.cap_percent);
        settings().presets.push({ name: p.name, common: String(p.common ?? ''), editors, ...(cap >= 0 ? { cap_percent: cap } : {}) });
        selectPreset(settings().presets.length - 1);
    } catch (e) { toast('error', `Import failed: ${e.message}`); }
}

function presetBar() {
    const s = settings(), { Popup } = st();
    const file = h('input', { type: 'file', accept: '.json', hidden: true, onchange: e => { if (e.target.files[0]) importPreset(e.target.files[0]); } });
    return h('div', { class: 'flex-container alignitemscenter' },
        h('select', { id: 'redline_preset', class: 'text_pole flex1', onchange: e => selectPreset(Number(e.target.value)) }, s.presets.map((p, i) => h('option', { value: i, selected: i === s.active_preset }, p.name))),
        icon('fa-pencil', 'Rename', async () => { const n = await Popup.show.input('Rename preset', '', preset().name); if (n) { preset().name = n; save(); render(); } }),
        icon('fa-copy', 'Duplicate preset', () => { s.presets.push({ ...structuredClone(preset()), name: `${preset().name} copy` }); selectPreset(s.presets.length - 1); }),
        icon('fa-right-left', 'Copy or move editors to another preset', () => transferDialog()),
        icon('fa-file-import', 'Import preset', () => file.click()),
        icon('fa-file-export', 'Export preset', () => download(`redline-${preset().name}.json`, { ...preset(), editors: preset().editors.map(({ connection, ...e }) => e) })),
        icon('fa-rotate-left', 'Add fresh copies of the built-in presets', () => { s.presets.push(...defaultPresets()); selectPreset(s.presets.length - defaultPresets().length); }),
        icon('fa-trash', 'Delete preset', async () => {
            if (s.presets.length < 2) return toast('info', 'Keep at least one preset.');
            if (await Popup.show.confirm('Delete preset?', '')) { s.presets.splice(s.active_preset, 1); selectPreset(0); }
        }), file);
}

function notesPanel() {
    const n = notes(), chat = st().getCurrentChatId();
    const area = (key, label) => h('label', {}, label, h('textarea', { class: 'text_pole', rows: 5, disabled: !chat, value: n[key], dataset: { note: key }, onchange: e => saveNotes({ [key]: e.target.value }) }));
    return h('div', {}, area('style_sheet', 'Style sheet: established facts for this chat'), area('carry_forward', 'Carry-forward: notes for the next message'),
        check(settings(), 'inject_carry_forward', 'Send carry-forward notes to the main model', 'Adds the notes to your normal roleplay prompt', applyInjection));
}

export function render() {
    if (!root) return;
    const s = settings();
    root.replaceChildren(
        h('div', { class: 'menu_button redline_run', onclick: () => editMessage(lastAiMessage()) }, 'Edit last message'),
        check(s, 'enabled', 'Enable Redline', '', applyInjection),
        check(s, 'autorun', 'Auto-run on new messages'),
        check(s, 'skip_review', 'Skip the review window', 'Save the result right away'),
        check(s, 'hide_until_done', 'Hide new messages until edited', 'Only for auto-run'),
        check(s, 'replace_in_place', 'Replace the message instead of adding a swipe'),
        h('label', {}, 'Default connection', connectionSelect(s, 'default_connection', 'Same as current')),
        number(s, 'cap_percent', 'Max words changed (%)', 'Measured against the original message. 0 turns the cap off. A preset can have its own value', 0, 1, render),
        number(s, 'cut_percent', 'Largest cut (%)', 'The most a cut may remove from the end of a message. A bigger cut is not made and a reroll is suggested. 100 = no limit, 0 = never cut'),
        drawer('Advanced', [
            number(s, 'max_parallel', 'Parallel requests', 'Finders and judges running at once', 1),
            number(s, 'max_tokens', 'Max response tokens', 'Reasoning models need room to think', 256),
            number(s, 'timeout', 'Timeout (seconds)', 'Per request', 10),
            number(s, 'need_percent', 'Votes needed (%)', '66 means 2 of 3 judges', 1),
            number(s, 'min_chars', 'Auto-run: min. characters', '0 = off'),
            check(s, 'protect_paragraphs', 'Protect paragraph breaks'), check(s, 'protect_markup', 'Protect markup, cues and macros'),
            check(s, 'lock_review_text', 'Lock text in the review window'), check(s, 'regex_context', 'Apply regex scripts to recent messages'),
            check(s, 'context_as_roles', 'Send recent messages as chat roles'), check(s, 'compatibility', 'Compatibility mode', 'Do not auto-run while an extension such as Stepped Thinking is generating'),
            check(s, 'debug', 'Debug log', 'Prints full requests to the browser console'),
        ], open.has('advanced'), v => v ? open.add('advanced') : open.delete('advanced')),
        drawer('Story notes for this chat', notesPanel(), open.has('notes'), v => v ? open.add('notes') : open.delete('notes')),
        h('hr'), presetBar(), presetCap(),
        drawer('Desk rules (sent to every editor except the judges)', h('textarea', { class: 'text_pole', rows: 6, value: preset().common, onchange: e => { preset().common = e.target.value; save(); } }), open.has('rules'), v => v ? open.add('rules') : open.delete('rules')),
        ...Object.keys(ROLES).map(roleSection));

    if (globalThis.jQuery?.fn?.sortable) {
        jQuery(root).find('.redline_list').sortable({
            handle: '.redline_handle', delay: st().isMobile() ? 750 : 50,
            stop: (_, ui) => {
                const list = ui.item[0].parentElement, all = preset().editors;
                const order = [...list.children].map(el => all.find(e => e.id === el.dataset.id));
                const queue = [...order];
                preset().editors = all.map(e => e.role === list.dataset.role ? queue.shift() : e);
                save();
            },
        });
    }
}

export function mount() {
    root = h('div', { class: 'inline-drawer-content', id: 'redline_panel' });
    document.getElementById('extensions_settings2').append(h('div', { id: 'redline_settings' }, h('div', { class: 'inline-drawer' },
        h('div', { class: 'inline-drawer-toggle inline-drawer-header' }, h('b', {}, 'Redline: message editors'), h('div', { class: 'inline-drawer-icon fa-solid fa-circle-chevron-down down' })), root)));
    render();
    document.addEventListener('redline-notes', render);
    document.getElementById('extensionsMenu')?.append(h('div', { class: 'list-group-item flex-container flexGap5 interactable', id: 'redline_wand', onclick: () => editMessage(lastAiMessage()) },
        h('div', { class: 'fa-solid fa-pen-ruler extensionsMenuExtensionButton' }), 'Edit last message (Redline)'));
}
