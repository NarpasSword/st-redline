import test from 'node:test';
import assert from 'node:assert/strict';
import * as c from '../src/core.js';
import { DEFAULT_SETTINGS, EDITOR_DEFAULTS, NEW_PROMPTS, ROLES, builtinPrompt, defaultPresets } from '../src/defaults.js';

const M = 'She holds out the key. "Your call."\n\nYou take it and follow her upstairs. The room is dark.\n\n"Sit," she says, and you sit.';
const QUOTE = 'You take it and follow her upstairs.';
const KEPT = 'She holds out the key. "Your call."';
const cutEdit = (text, quote) => { const { left, ...cut } = c.makeCut(text, quote); return { ...cut, id: 'cut', tag: 'CUT', tier: 'P1', lanes: ['impersonation'] }; };

test('makeCut: removes everything from the quote on, without trailing blank lines', () => {
    const cut = c.makeCut(M, QUOTE);
    assert.equal(c.render(M, [cut]), KEPT);
    assert.equal(Math.round(cut.percent), Math.round(100 * 17 / 24));
    assert.equal(cut.left, true);
    assert.equal(c.makeCut(M, 'She holds out the key.').left, false);
    assert.equal(c.makeCut(M, 'not there').error, 'not_found');
    assert.equal(c.makeCut('You nod. Hm. You nod.', 'You nod.').error, 'ambiguous');
});

test('makeCut: never leaves half a quote or half an action', () => {
    const cut = (text, quote) => c.render(text, [c.makeCut(text, quote)]);
    assert.equal(cut('She waits.\n\n"I will," you say.', 'I will,'), 'She waits.');
    assert.equal(cut('She waits.\n\n“Fine. I will,” you say.', 'I will,'), 'She waits.');
    assert.equal(cut('*She waves.* *She turns and you follow her.*', 'you follow her.'), '*She waves.*');
    assert.equal(cut('"Go," she says. You go.', 'You go.'), '"Go," she says.');
});

test('makeCut: keeps a status block at the end', () => {
    for (const block of ['```\nHP: 5\n```', '<div class="s">HP: <b>5</b></div>']) {
        const text = `${M}\n\n${block}`;
        assert.equal(c.render(text, [c.makeCut(text, QUOTE)]), `${KEPT}\n\n${block}`);
        assert.equal(c.render(text, [c.makeCut(text, QUOTE, { keepBlock: false })]), KEPT);
        assert.equal(c.makeCut(text, QUOTE).percent, c.makeCut(M, QUOTE).percent);
    }
});

test('later edits land on the text that is left, and the cut can be switched off alone', () => {
    const cut = cutEdit(M, QUOTE);
    const r = c.applyItems(M, [cut], [
        { find: 'holds out', replace: 'offers' }, { find: '"Your call."', replace: '"You choose."' }, { find: 'The room is dark.', replace: 'It is dark.' },
    ], { nextId: () => Math.random().toString(36) });
    assert.equal(r.applied, 2);
    assert.equal(r.rejected.length, 1);
    assert.equal(c.render(M, r.edits), 'She offers the key. "You choose."');
    const without = r.edits.filter(e => e.tag !== 'CUT');
    assert.equal(c.render(M, without), M.replace('holds out', 'offers').replace('Your call.', 'You choose.'));
});

test('the word cap ignores the cut and is measured on what is left', () => {
    const cut = cutEdit(M, QUOTE);
    const { edits } = c.applyItems(M, [cut], [{ find: 'holds', replace: 'lifts' }], {});
    assert.equal(Math.round(c.changePercent(M, edits)), Math.round(100 / 7));
    assert.equal(c.applyCap(M, edits, 15).kept.length, 2);
    const tight = c.applyCap(M, edits, 10);
    assert.deepEqual(tight.kept.map(e => e.tag), ['CUT']);
    assert.equal(tight.deferred.length, 1);
    assert.equal(Math.round(c.cutPercent(M, edits)), Math.round(cut.percent));
});

test('judges skip the cut and never see the removed text', () => {
    const text = 'She holds out the key. You take it.\n\nThe end.';
    const { edits } = c.applyItems(text, [cutEdit(text, 'You take it.')], [{ find: 'holds', replace: 'lifts', tag: 'WORDING' }], {});
    const ballot = c.buildBallot(text, edits, 's');
    assert.equal(ballot.items.length, 1);
    assert.deepEqual([...ballot.items[0].options].sort(), ['She holds out the key.', 'She lifts out the key.']);
    assert.deepEqual(c.tallyVotes(edits, [], 66).kept.map(e => e.tag), ['CUT']);
});

test('an editor cannot label its own edit a cut', () => {
    assert.equal(c.applyItems(M, [], [{ find: 'holds', replace: 'lifts', tag: 'CUT' }], {}).edits[0].tag, 'WORDING');
});

test('the cut is a role with defaults, off in the built-in presets', () => {
    assert.ok(ROLES.gate && NEW_PROMPTS.gate && builtinPrompt('cut_gate'));
    for (const p of defaultPresets()) assert.equal(p.editors.find(e => e.role === 'gate').enabled, false);
});

// ---------- the pipeline, with a fake SillyTavern ----------

const el = () => new Proxy({ style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {} }, children: [] }, {
    get: (t, k) => k in t ? t[k] : k === Symbol.toPrimitive ? () => '' : () => el(), set: (t, k, v) => { t[k] = v; return true; }, has: (t, k) => k in t });
globalThis.document = { createElement: el, getElementById: el, querySelector: el, querySelectorAll: () => [], body: el() };

async function run(answers, { cut_percent = 60, roles = ['gate', 'finder', 'direct'] } = {}) {
    const seen = [];
    const editor = role => ({ ...EDITOR_DEFAULTS, id: role, name: role, role, lane: role, prompt: role, rounds: 2 });
    const ctx = {
        chat: [{ is_user: true, name: 'U', mes: 'Hi' }, { name: 'C', mes: M }], name1: 'U', uuidv4: () => Math.random().toString(36), substituteParams: t => t,
        CONNECT_API_MAP: { custom: { selected: 'openai' } },
        extensionSettings: {
            redline: { ...DEFAULT_SETTINGS, cut_percent, cap_percent: 0, presets: [{ name: 'p', common: '', editors: roles.map(editor) }] },
            connectionManager: { selectedProfile: 'a', profiles: [{ id: 'a', api: 'custom', model: 'm' }] },
        },
        ConnectionManagerRequestService: {
            sendRequest: async (_, messages, _tokens, _opts, body) => {
                const { name, parameters } = body.tools[0].function;
                seen.push({ role: messages[0].content, body: messages.at(-1).content });
                const answer = answers[messages[0].content];
                return { choices: [{ message: { tool_calls: [{ function: { name, arguments: JSON.stringify({ [parameters.required[0]]: Array.isArray(answer?.[0]) ? answer.shift() : answer ?? [] }) } }] } }] };
            },
        },
    };
    globalThis.SillyTavern = { getContext: () => ctx };
    const { runPipeline } = await import('../src/pipeline.js');
    return { result: await runPipeline(1), seen };
}

test('pipeline: the cut comes first and the other editors only see what is left', async () => {
    const { result, seen } = await run({ gate: [{ quote: QUOTE, reason: 'acts for you' }], direct: [{ find: 'holds out', replace: 'offers', tag: 'WORDING', tier: 'P2', reason: 'r' }] }, { cut_percent: 80 });
    assert.equal(c.render(M, result.edits), 'She offers the key. "Your call."');
    assert.equal(result.reroll, undefined);
    assert.deepEqual(seen.map(s => s.role), ['gate', 'finder', 'direct']);
    assert.ok(seen[0].body.includes('follow her') && !seen[1].body.includes('follow her') && !seen[2].body.includes('follow her'));
});

test('pipeline: a cut over the limit is only offered, and nobody else runs', async () => {
    const { result, seen } = await run({ gate: [{ quote: QUOTE, reason: 'acts for you' }] }, { cut_percent: 60 });
    assert.deepEqual(result.edits, []);
    assert.equal(Math.round(result.reroll), 71);
    assert.equal(result.dropped[0].status, 'over the cut limit');
    assert.equal(c.render(M, result.dropped), KEPT);
    assert.equal(seen.length, 1);
});

test('pipeline: a message with nothing left is never cut, even at 100%', async () => {
    const { result } = await run({ gate: [{ quote: 'She holds out the key.', reason: 'r' }] }, { cut_percent: 100 });
    assert.equal(result.reroll, 100);
});

test('pipeline: a wrong quote is sent back once, and no cut changes nothing', async () => {
    const retry = await run({ gate: [[{ quote: 'You grab it', reason: 'r' }], [{ quote: QUOTE, reason: 'r' }]] }, { cut_percent: 80, roles: ['gate'] });
    assert.equal(retry.seen.length, 2);
    assert.ok(retry.seen[1].body.includes('does not occur'));
    assert.equal(c.render(M, retry.result.edits), KEPT);
    const none = await run({}, { roles: ['gate'] });
    assert.deepEqual([none.result.edits, none.result.dropped, none.seen.length], [[], [], 1]);
});
