import test from 'node:test';
import assert from 'node:assert/strict';
import * as c from '../src/core.js';
import { DEFAULT_SETTINGS, EDITOR_DEFAULTS } from '../src/defaults.js';

const M = 'The hem sits high on her thighs. She waits by the door.';

test('blockedBy: only an edit of the same words blocks, and never the edit itself', () => {
    const a = { id: 'a', start: 0, end: 10 }, b = { id: 'b', start: 5, end: 20 }, d = { id: 'd', start: 20, end: 30 };
    assert.equal(c.blockedBy(a, [b, d]), b);
    assert.equal(c.blockedBy(b, [d]), undefined);
    assert.equal(c.blockedBy(a, [a]), undefined);
});

// the pipeline, with a fake SillyTavern
const el = () => new Proxy({ style: {}, dataset: {}, classList: {}, children: [] }, { get: (t, k) => k in t ? t[k] : k === Symbol.toPrimitive ? () => '' : () => el(), set: (t, k, v) => { t[k] = v; return true; }, has: (t, k) => k in t });

test('an outvoted edit stays in the proposal when a later editor changes the same words', async () => {
    globalThis.document = { createElement: el, getElementById: el, body: el() };
    const answers = {
        finder: [{ quote: 'high on her thighs', severity: 'LOW', problem: 'p', fix: 'f' }],
        editor: [{ find: 'high on her thighs', replace: 'above her waist', tag: 'WORDING', tier: 'P3', reason: 'r' }],
        judge: [], // no votes: the original wins
        direct: [{ find: 'sits high on her thighs', replace: 'rides up', tag: 'ECHO', tier: 'P2', reason: 'r' }],
    };
    const ctx = {
        chat: [{ name: 'C', mes: M }], name1: 'U', uuidv4: () => Math.random().toString(36), substituteParams: t => t, CONNECT_API_MAP: { custom: { selected: 'openai' } },
        extensionSettings: {
            redline: { ...DEFAULT_SETTINGS, cap_percent: 0, presets: [{ name: 'p', common: '', editors: Object.keys(answers).map(role => ({ ...EDITOR_DEFAULTS, id: role, name: role, role, lane: role, prompt: role })) }] },
            connectionManager: { selectedProfile: 'a', profiles: [{ id: 'a', api: 'custom' }] },
        },
        ConnectionManagerRequestService: { sendRequest: async (_, messages, _t, _o, body) => {
            const { name, parameters } = body.tools[0].function;
            return { choices: [{ message: { tool_calls: [{ function: { name, arguments: JSON.stringify({ [parameters.required[0]]: answers[messages[0].content] }) } }] } }] };
        } },
    };
    globalThis.SillyTavern = { getContext: () => ctx };
    const { runPipeline } = await import('../src/pipeline.js');
    const { edits, dropped } = await runPipeline(0);
    assert.deepEqual(edits.map(e => e.after), ['rides up']);
    assert.deepEqual(dropped.map(e => [e.after, e.status, e.votes]), [['above her waist', 'outvoted', '0/1']]);
    assert.equal(c.blockedBy(dropped[0], edits), edits[0]);
});
