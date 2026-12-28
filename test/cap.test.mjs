import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS, EDITOR_DEFAULTS } from '../src/defaults.js';

const M = 'one two three four five six seven eight nine ten';
const el = () => new Proxy({ style: {}, dataset: {}, classList: {}, children: [] }, { get: (t, k) => k in t ? t[k] : k === Symbol.toPrimitive ? () => '' : () => el(), set: (t, k, v) => { t[k] = v; return true; }, has: (t, k) => k in t });
globalThis.document = { createElement: el, getElementById: el, body: el() };

async function run(general, own) {
    let asked = '';
    const ctx = {
        chat: [{ name: 'C', mes: M }], name1: 'U', uuidv4: () => Math.random().toString(36), substituteParams: t => t, CONNECT_API_MAP: { custom: { selected: 'openai' } },
        extensionSettings: {
            redline: { ...DEFAULT_SETTINGS, cap_percent: general, presets: [{ name: 'p', common: '', ...(own === undefined ? {} : { cap_percent: own }), editors: [{ ...EDITOR_DEFAULTS, id: 'd', name: 'd', role: 'direct', lane: 'd', prompt: 'd' }] }] },
            connectionManager: { selectedProfile: 'a', profiles: [{ id: 'a', api: 'custom' }] },
        },
        ConnectionManagerRequestService: { sendRequest: async (_, messages) => {
            asked = messages.at(-1).content;
            const edits = [['one', 'P1'], ['three', 'P2'], ['five', 'P3']].map(([find, tier]) => ({ find, replace: find.toUpperCase(), tag: 'WORDING', tier, reason: 'r' }));
            return { choices: [{ message: { tool_calls: [{ function: { name: 'apply_edits', arguments: JSON.stringify({ edits }) } }] } }] };
        } },
    };
    globalThis.SillyTavern = { getContext: () => ctx };
    const { runPipeline } = await import('../src/pipeline.js');
    const r = await runPipeline(0);
    return { kept: r.edits.length, dropped: r.dropped.length, cap: r.cap, budget: /at most (\d+) words/.exec(asked)?.[1] };
}

test('a preset without its own cap uses the general one', async () => {
    assert.deepEqual(await run(10), { kept: 1, dropped: 2, cap: 10, budget: '1' });
});

test("the preset's cap wins, in the budget the editor is told and in what is kept", async () => {
    assert.deepEqual(await run(10, 20), { kept: 2, dropped: 1, cap: 20, budget: '2' });
    assert.deepEqual(await run(50, 10), { kept: 1, dropped: 2, cap: 10, budget: '1' });
});

test('0 turns the cap off for that preset only', async () => {
    assert.deepEqual(await run(10, 0), { kept: 3, dropped: 0, cap: 0, budget: undefined });
});
