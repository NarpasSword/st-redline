import * as core from './core.js';
import { st, settings, preset, wordCap, notes, log, toast, last, saveNotes } from './state.js';
import { TOOLS, callTool } from './llm.js';
import { bar } from './bar.js';

let regex = null;
import('/scripts/extensions/regex/engine.js').then(m => { regex = m; }).catch(() => {});

let controller = null;
export const isRunning = () => controller !== null;
export const cancel = () => controller?.abort(new DOMException('Cancelled', 'AbortError'));

const tag = (name, body) => body?.trim() ? `<${name}>\n${body.trim()}\n</${name}>` : '';

function characterId(msg) {
    const { characters, characterId: current, groupId } = st();
    if (!groupId) return current;
    const i = characters.findIndex(c => c.avatar === msg.original_avatar || c.name === msg.name);
    return i === -1 ? current : i;
}

function recent(mesId, n) {
    const { chat } = st();
    const out = [];
    for (let i = mesId - 1; i >= 0 && out.length < n; i--) {
        const m = chat[i];
        if (m.is_system || !m.mes) continue;
        let text = m.mes;
        if (settings().regex_context && regex) {
            const place = m.is_user ? regex.regex_placement.USER_INPUT : regex.regex_placement.AI_OUTPUT;
            text = regex.getRegexedString(text, place, { isPrompt: true, depth: mesId - i });
        }
        out.unshift({ role: m.is_user ? 'user' : 'assistant', name: m.name, text });
    }
    return out;
}

async function buildMessages(editor, mesId, body, { common }) {
    const ctx = st(), msg = ctx.chat[mesId];
    const system = [editor.use_common !== false ? common : '', editor.prompt].filter(Boolean).map(t => ctx.substituteParams(t)).join('\n\n');
    const refs = [];
    if (editor.card) {
        const f = ctx.getCharacterCardFields({ chid: characterId(msg) });
        refs.push(tag('character', [`Name: ${msg.name}`, f.description, f.personality && `Personality: ${f.personality}`, f.scenario && `Scenario: ${f.scenario}`, f.mesExamples && `Example dialogue:\n${f.mesExamples}`].filter(Boolean).join('\n\n')));
    }
    if (editor.persona) refs.push(tag('user_character', `Name: ${ctx.name1}\n${ctx.getCharacterCardFields().persona ?? ''}`));
    if (editor.world_info) {
        const scan = ctx.chat.slice(0, mesId + 1).filter(m => !m.is_system).map(m => `${m.name}: ${m.mes}`).reverse();
        refs.push(tag('world_info', (await ctx.getWorldInfoPrompt(scan, ctx.maxContext, true)).worldInfoString));
    }
    if (editor.style_sheet) refs.push(tag('style_sheet', notes().style_sheet));
    const before = recent(mesId, editor.context_length);
    const messages = [{ role: 'system', content: system }];
    if (before.length && settings().context_as_roles) messages.push(...before.map(m => ({ role: m.role, content: `${m.name}: ${m.text}` })));
    else if (before.length) refs.push(tag('recent_messages', before.map(m => `${m.name}: ${m.text}`).join('\n\n')));
    messages.push({ role: 'user', content: [...refs, body].filter(Boolean).join('\n\n') });
    return messages;
}

/** Runs jobs with a concurrency limit; failures become {error}, except a cancel, which stops everything. */
async function pool(jobs, signal) {
    const results = new Array(jobs.length);
    let next = 0;
    const worker = async () => {
        while (next < jobs.length) {
            const i = next++;
            signal.throwIfAborted();
            try { results[i] = await jobs[i](); } catch (error) { signal.throwIfAborted(); results[i] = { error }; }
        }
    };
    await Promise.all(Array.from({ length: Math.min(jobs.length, Math.max(1, settings().max_parallel)) }, worker));
    return results;
}

const CUT_ERRORS = { empty: 'the quote is empty', not_found: 'the quote does not occur in the message; copy it exactly', ambiguous: 'the quote occurs more than once; include more of the text after it' };

/** One gate: asks where the message has to stop. Returns a CUT edit, or null when no cut is needed. */
async function runGate(editor, mesId, original, context, signal, report) {
    let refused = '';
    for (let round = 0; round < Math.max(1, editor.rounds); round++) {
        const body = [tag('message', original), refused && tag('refused_cut', refused) + '\n\nSend the cut again with a corrected quote, or an empty list to give it up.'].filter(Boolean).join('\n\n');
        const { items, via, model } = await callTool(editor, await buildMessages(editor, mesId, body, context), TOOLS.cut, signal);
        Object.assign(report, { via, model });
        const asked = items.filter(i => typeof i?.quote === 'string' && i.quote.trim());
        if (!asked.length) { delete report.rejected; return null; }
        const cuts = asked.map(i => ({ ...core.makeCut(original, i.quote, { keepBlock: settings().protect_markup }), reason: String(i.reason ?? '') }));
        const { left, ...cut } = cuts.filter(c => !c.error).sort((a, b) => a.start - b.start)[0] ?? {};
        if (cut.before) {
            delete report.rejected;
            report.percent = cut.percent;
            return { ...cut, id: st().uuidv4(), source: editor.name, tag: 'CUT', tier: 'P1', lanes: [editor.lane], over: !left || cut.percent > settings().cut_percent };
        }
        refused = cuts.map((c, n) => `- ${JSON.stringify(asked[n].quote)}: ${CUT_ERRORS[c.error]}`).join('\n');
        report.rejected = cuts.map((c, n) => ({ find: asked[n].quote, error: CUT_ERRORS[c.error] }));
        log(editor.name, 'refused cut', refused);
    }
    return null;
}

const guards = () => ({ paragraphs: settings().protect_paragraphs, protectMarkup: settings().protect_markup });

function budgetLine(original, edits, cap) {
    if (!(cap > 0)) return '';
    const total = core.keptWords(original, edits);
    const left = Math.max(0, Math.floor(total * cap / 100 - total * core.changePercent(original, edits) / 100));
    return `Word budget: change at most ${left} words in total (counting, per edit, the larger of words removed and words added). Edits over budget are dropped, lowest tier first.`;
}

function findingsBlock(original, findings) {
    return findings.map((f, i) => {
        const missing = core.locate(original, f.quote).error === 'not_found' ? ' (quote not found in the text: check carefully)' : '';
        return `${i + 1}. [${f.lane}] ${f.severity}: "${f.quote}"${missing}\n   Problem: ${f.problem}\n   Proposed fix: ${f.fix}${f.est_words ? ` (~${f.est_words} words)` : ''}`;
    }).join('\n');
}

/** One editing agent: calls the edit tool, applies what matches, and re-sends what was refused. */
async function runEditor(editor, mesId, original, edits, findings, context, signal, report) {
    let rejected = [];
    for (let round = 0; round < Math.max(1, editor.rounds); round++) {
        const body = [
            tag('message', core.render(original, edits)),
            findings && round === 0 ? tag('findings', findingsBlock(core.render(original, edits), findings)) : '',
            round > 0 ? tag('refused_edits', rejected.map(r => `- ${JSON.stringify(r.item)}\n  Refused: ${r.error}`).join('\n')) : '',
            round > 0 ? 'Your other edits are already in <message>. Send corrected versions of the refused edits only, or an empty list to give them up.' : '',
            budgetLine(original, edits, context.cap),
        ].filter(Boolean).join('\n\n');
        let answer;
        try {
            answer = await callTool(editor, await buildMessages(editor, mesId, body, context), TOOLS.edits, signal);
        } catch (e) {
            signal.throwIfAborted();
            if (round === 0) throw e;
            log(editor.name, 'retry round failed:', e.message); // the first round's edits still stand
            break;
        }
        const items = answer.items.map(i => ({ ...i, lane: i?.lane || editor.lane }));
        const r = core.applyItems(original, edits, items, { source: editor.name, guards: guards(), nextId: () => st().uuidv4() });
        edits = r.edits;
        rejected = r.rejected;
        report.via = answer.via; report.model = answer.model;
        report.applied = (report.applied ?? 0) + r.applied;
        log(editor.name, `round ${round + 1}: ${r.applied} applied, ${r.rejected.length} refused`, r.rejected);
        if (!rejected.length) break;
    }
    report.rejected = rejected.map(r => ({ find: String(r.item?.find ?? ''), error: r.error }));
    return edits;
}

/**
 * Runs the enabled editors on a message. Never touches the chat; returns the proposal:
 * {original, edits (kept), dropped (reverted/deferred), findings, report, cap, reroll (percent, when a cut is over the limit)}.
 */
export async function runPipeline(mesId, { editors } = {}) {
    if (controller) throw new Error('The editors are already running.');
    const msg = st().chat[mesId];
    const original = msg.mes;
    const list = editors ?? preset().editors.filter(e => e.enabled);
    const by = role => list.filter(e => e.role === role);
    if (!list.some(e => ['gate', 'finder', 'editor', 'direct'].includes(e.role))) throw new Error('No finder or editor is enabled in this preset.');
    if (by('finder').length && !by('editor').length) toast('info', 'Finders are on but no managing editor is, so findings are only listed.');

    controller = new AbortController();
    const { signal } = controller;
    const context = { common: preset().common, cap: wordCap() };
    const report = [];
    const entry = e => { const r = { name: e.name, role: e.role, lane: e.lane }; report.push(r); return r; };
    let edits = [], reverted = [], findings = [];
    const steps = list.filter(e => e.role !== 'memory').length;
    bar.start(steps, cancel);
    try {
        // 0. cuts come first, so nobody works on text that is about to go
        const gates = by('gate');
        if (gates.length) {
            bar.phase('Cut');
            const cuts = (await pool(gates.map(e => async () => {
                const r = entry(e);
                try { return await runGate(e, mesId, original, context, signal, r); } catch (error) { signal.throwIfAborted(); r.error = error.message; return null; } finally { bar.tick(e.name); }
            }), signal)).filter(c => c?.tag);
            const cut = cuts.sort((a, b) => a.start - b.start)[0];
            if (cut) {
                const { over, ...edit } = cut;
                if (over) {
                    // too much would go: offer the cut switched off, and leave the reroll to the user
                    last.original = last.result = original;
                    last.report = `[${edit.lanes[0]}] ${edit.reason}`;
                    return { original, edits: [], dropped: [{ ...edit, status: 'over the cut limit' }], findings: [], report, cap: context.cap, failed: false, reroll: edit.percent };
                }
                edits = [edit];
            }
        }
        const text = core.render(original, edits);

        // 1. finders, in parallel
        const finders = by('finder');
        if (finders.length) {
            bar.phase('Finders');
            const lanes = await pool(finders.map(e => async () => {
                const r = entry(e);
                try {
                    const { items, via, model } = await callTool(e, await buildMessages(e, mesId, tag('message', text), context), TOOLS.findings, signal);
                    const good = items.filter(i => i && typeof i.quote === 'string' && i.quote.trim());
                    Object.assign(r, { found: good.length, via, model });
                    return good.map(i => ({ lane: e.lane, severity: String(i.severity ?? 'LOW').toUpperCase(), quote: i.quote, problem: String(i.problem ?? ''), fix: String(i.fix ?? ''), est_words: Number(i.est_words) || 0 }));
                } catch (error) { signal.throwIfAborted(); r.error = error.message; return []; } finally { bar.tick(e.name); }
            }), signal);
            findings = lanes.flat();
        }

        // 2. managing editor(s)
        for (const e of by('editor')) {
            signal.throwIfAborted();
            const r = entry(e);
            if (finders.length && !findings.length) { r.skipped = 'no findings'; bar.tick(e.name); continue; }
            bar.phase(e.name);
            try { edits = await runEditor(e, mesId, original, edits, findings, context, signal, r); } catch (error) { signal.throwIfAborted(); r.error = error.message; }
            bar.tick(e.name);
        }

        // 3. blind judges, in parallel, on WORDING edits only
        const judges = by('judge');
        if (judges.length) {
            if (edits.some(e => e.tag === 'WORDING')) {
                bar.phase('Judges');
                const ballots = (await pool(judges.map((e, n) => async () => {
                    const r = entry(e);
                    try {
                        const ballot = core.buildBallot(original, edits, `${n}:${e.id}`);
                        const body = [tag('message', ballot.text), tag('ballot', ballot.items.map(i => `## ${i.key}\nVersion 1:\n${i.options[0]}\n\nVersion 2:\n${i.options[1]}`).join('\n\n'))].join('\n\n');
                        const { items, via, model } = await callTool(e, await buildMessages(e, mesId, body, context), TOOLS.votes, signal);
                        Object.assign(r, { votes: items.length, via, model });
                        return { items: ballot.items, votes: items };
                    } catch (error) { signal.throwIfAborted(); r.error = error.message; return null; } finally { bar.tick(e.name); }
                }), signal)).filter(b => b && !b.error);
                const t = core.tallyVotes(edits, ballots, settings().need_percent);
                edits = t.kept;
                reverted = t.reverted.map(e => ({ ...e, status: ballots.length ? 'outvoted' : 'no judge answered' }));
            } else judges.forEach(e => { entry(e).skipped = 'no wording edits'; bar.tick(e.name); });
        }

        // 4. direct editors, one after another, each on the text so far
        for (const e of by('direct')) {
            signal.throwIfAborted();
            const r = entry(e);
            bar.phase(e.name);
            try { edits = await runEditor(e, mesId, original, edits, null, context, signal, r); } catch (error) { signal.throwIfAborted(); r.error = error.message; }
            bar.tick(e.name);
        }

        // 5. word cap, measured against the original
        const cap = core.applyCap(original, edits, context.cap);
        const dropped = [...reverted, ...cap.deferred.map(e => ({ ...e, status: 'over the word cap' }))];
        // a dropped edit can only be offered again if nothing that was kept touches the same words
        const offered = [];
        for (const e of dropped) if (![...cap.kept, ...offered].some(k => core.overlaps(k, e))) offered.push(e);

        for (const r of report.filter(x => x.role === 'finder')) r.accepted = edits.filter(e => e.lanes.includes(r.lane)).length;
        const errors = report.filter(r => r.error);
        if (errors.length) toast('warning', errors.map(r => `${r.name}: ${r.error}`).join('\n'));
        last.original = original;
        last.result = core.render(original, cap.kept);
        last.report = findings.map(f => `[${f.lane}] ${f.severity}: ${f.problem}`).join('\n');
        return { original, edits: cap.kept, dropped: offered, findings, report, cap: context.cap, failed: errors.length === report.length };
    } finally {
        controller = null;
        bar.stop();
    }
}

/** Step 6: the story editor updates this chat's notes from the accepted text. */
export async function runMemory(mesId, editors) {
    const editor = (editors ?? preset().editors.filter(e => e.enabled)).find(e => e.role === 'memory');
    if (!editor || controller) return;
    const chatId = st().getCurrentChatId();
    controller = new AbortController();
    bar.start(1, cancel);
    bar.phase(editor.name);
    try {
        const body = [tag('message', st().chat[mesId].mes), tag('carry_forward', notes().carry_forward)].filter(Boolean).join('\n\n');
        const { items } = await callTool(editor, await buildMessages(editor, mesId, body, { common: '' }), TOOLS.notes, controller.signal);
        if (st().getCurrentChatId() !== chatId) return;
        const { style_sheet, carry_forward } = items[0] ?? {};
        const patch = {};
        if (typeof style_sheet === 'string' && style_sheet.trim()) patch.style_sheet = style_sheet.trim();
        if (typeof carry_forward === 'string') patch.carry_forward = carry_forward.trim();
        await saveNotes(patch);
        document.dispatchEvent(new CustomEvent('redline-notes'));
    } catch (e) {
        if (e?.name !== 'AbortError') toast('warning', `${editor.name}: ${e.message}`);
    } finally {
        controller = null;
        bar.stop();
    }
}
