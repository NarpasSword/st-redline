import * as core from './core.js';
import { st, settings, h } from './state.js';

const diffNodes = (a, b) => core.wordDiff(a, b).map(p => p.op === 'same' ? p.text : h(p.op, {}, p.text));

/** Shows the proposal. Resolves to {action: 'accept'|'discard'|'again', edits, dropped}. */
export async function review(proposal, { reopened = false, stale = false } = {}) {
    const { original, findings = [], report = [] } = proposal;
    const rows = [
        ...proposal.edits.map(e => ({ edit: { ...e }, on: true })),
        ...proposal.dropped.map(e => ({ edit: { ...e }, on: false })),
    ].sort((a, b) => a.edit.start - b.edit.start);
    const chosen = () => rows.filter(r => r.on).map(r => r.edit);

    const meter = h('div', { class: 'redline_meter' });
    const full = h('div', { class: 'redline_full' });
    const refresh = () => {
        const edits = chosen(), pct = core.changePercent(original, edits), cap = settings().cap_percent, cut = core.cutPercent(original, edits);
        meter.textContent = `${edits.length} of ${rows.length} edits on · ${pct.toFixed(1)}% of words changed${cap > 0 ? ` (cap ${cap}%)` : ''}${cut ? ` · last ${Math.round(cut)}% cut` : ''}`;
        meter.classList.toggle('redline_over', cap > 0 && pct > cap);
        const nodes = [];
        let at = 0;
        for (const e of [...edits].sort((a, b) => a.start - b.start)) {
            nodes.push(original.slice(at, e.start), ...diffNodes(e.before, e.after));
            at = e.end;
        }
        full.replaceChildren(...nodes, original.slice(at));
        for (const r of rows) r.update?.(edits);
    };

    const card = row => {
        const e = row.edit;
        const diff = h('div', { class: 'redline_diff' }, diffNodes(e.before, e.after));
        const box = h('textarea', {
            class: 'text_pole redline_after', value: e.after, rows: 2, title: 'Replacement text (editable)',
            oninput: ev => { e.after = ev.target.value; diff.replaceChildren(...diffNodes(e.before, e.after)); refresh(); },
        });
        const status = row.on ? (e.votes ? `kept ${e.votes}` : '') : `${e.status ?? 'off'}${e.votes ? ` ${e.votes}` : ''}`;
        const blocked = h('div', { class: 'redline_reason', hidden: true });
        let toggle;
        const el = h('div', { class: `redline_card${row.on ? '' : ' redline_off'}` },
            h('label', { class: 'checkbox_label' },
                toggle = h('input', { type: 'checkbox', checked: row.on, disabled: stale, onchange: ev => { row.on = ev.target.checked; el.classList.toggle('redline_off', !row.on); refresh(); } }),
                h('span', { class: `redline_chip redline_${e.tag}` }, e.tag), h('span', { class: 'redline_chip' }, e.tier),
                e.lanes.map(l => h('span', { class: 'redline_chip' }, l)),
                status && h('span', { class: 'redline_status' }, status)),
            diff,
            e.reason && h('div', { class: 'redline_reason' }, e.reason),
            blocked,
            !settings().lock_review_text && !stale && box);
        // two edits of the same words can't both be on
        row.update = on => {
            const other = row.on ? null : core.blockedBy(e, on);
            toggle.disabled = stale || Boolean(other);
            blocked.hidden = !other;
            blocked.textContent = other ? `Changes the same words as an edit by ${other.source || 'another editor'}. Switch that one off to use this one.` : '';
        };
        return el;
    };

    const findingsList = findings.map(f => h('div', { class: 'redline_card' },
        h('div', {}, h('span', { class: 'redline_chip' }, f.lane), h('span', { class: 'redline_chip' }, f.severity)),
        h('div', { class: 'redline_quote' }, f.quote), h('div', {}, f.problem), f.fix && h('div', { class: 'redline_reason' }, `Fix: ${f.fix}`)));
    const describe = r => r.error ? `failed: ${r.error}` : r.skipped ? `skipped: ${r.skipped}`
        : r.role === 'gate' ? (r.percent ? `cut at ${Math.round(100 - r.percent)}%, removing ${Math.round(r.percent)}%` : 'no cut')
        : r.role === 'finder' ? `${r.found} found, ${r.accepted} edited` : r.role === 'judge' ? `${r.votes} votes`
            : `${r.applied} edits${r.rejected?.length ? `, ${r.rejected.length} refused` : ''}`;
    const reportTable = h('table', { class: 'redline_report' }, report.map(r => h('tr', {},
        h('td', {}, r.name), h('td', { class: r.error ? 'redline_over' : '' }, describe(r)), h('td', {}, r.model ?? ''), h('td', {}, r.via ?? ''))),
    report.flatMap(r => (r.rejected ?? []).map(x => h('tr', {}, h('td', {}, 'refused'), h('td', { colSpan: 3 }, `"${x.find}": ${x.error}`)))));

    const panes = {
        [`Edits (${rows.length})`]: h('div', {}, rows.length ? rows.map(card) : 'No edits.'),
        'Full text': full,
        [`Findings (${findings.length})`]: h('div', {}, findingsList.length ? findingsList : 'No findings.'),
        Report: reportTable,
    };
    const tabs = h('div', { class: 'redline_tabs' });
    const show = name => {
        for (const [k, el] of Object.entries(panes)) el.style.display = k === name ? '' : 'none';
        for (const b of tabs.children) b.classList.toggle('redline_tab_on', b.textContent === name);
    };
    tabs.append(...Object.keys(panes).map(k => h('div', { class: 'menu_button', onclick: () => show(k) }, k)));
    refresh();
    show(Object.keys(panes)[0]);

    const content = h('div', { class: 'redline_review' }, h('h3', {}, 'Review edits'), meter,
        stale && h('div', { class: 'redline_over' }, 'This message was changed after the edit, so the review is read-only.'), tabs, Object.values(panes));
    const { Popup, POPUP_TYPE, POPUP_RESULT } = st();
    const popup = new Popup(content, POPUP_TYPE.CONFIRM, '', {
        wide: true, large: true, allowVerticalScrolling: true,
        okButton: stale ? 'Close' : reopened ? 'Update message' : 'Accept', cancelButton: reopened ? 'Cancel' : 'Discard',
        customButtons: reopened ? [] : [{ text: 'Run again', result: 2 }],
    });
    const result = await popup.show();
    const strip = r => { const { status, ...e } = r.edit; return r.on ? e : { ...e, status: status ?? 'turned off' }; };
    return {
        action: result === 2 ? 'again' : result === POPUP_RESULT.AFFIRMATIVE ? 'accept' : 'discard',
        edits: rows.filter(r => r.on).map(strip), dropped: rows.filter(r => !r.on).map(strip),
    };
}
