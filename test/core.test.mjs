import test from 'node:test';
import assert from 'node:assert/strict';
import * as c from '../src/core.js';

let n = 0;
const opts = { nextId: () => `e${++n}` };
const T = 'She smiled. “I don’t know—maybe,” she said.\n\nThe door closed. The door opened.\n\nHe sat down slowly and waited for an answer.';

test('locate: exact, typographic, ambiguous, missing', () => {
    assert.deepEqual(c.locate(T, 'She smiled.'), { start: 0, end: 11 });
    const l = c.locate(T, '"I don\'t know-maybe,"');
    assert.equal(T.slice(l.start, l.end), '“I don’t know—maybe,”');
    assert.equal(c.locate(T, 'The door').error, 'ambiguous');
    assert.equal(c.locate(T, 'the window').error, 'not_found');
    assert.equal(c.locate(T, '  ').error, 'empty');
    const d = c.locate('wait -- what', 'wait — what');
    assert.deepEqual([d.start, d.end], [0, 12]);
});

test('only the matched range changes', () => {
    const r = c.applyItems(T, [], [{ find: 'closed. The', replace: 'shut. Then the' }], opts);
    assert.equal(c.render(T, r.edits), T.replace('closed. The', 'shut. Then the'));
    assert.equal(r.edits[0].before, 'closed. The');
});

test('bad edits are refused with reasons', () => {
    const r = c.applyItems(T, [], [
        { find: 'The door', replace: 'A door' },
        { find: 'nope', replace: 'x' },
        { find: 'she said.\n\nThe door closed.', replace: 'she said. The door closed.' },
        { find: 'She smiled. “I', replace: 'She smiled. I' },
        { find: 'She smiled.', replace: 'She smiled.' },
        { find: 'She smiled.', replace: '<b>She</b> smiled.' },
        { find: 5 },
    ], opts);
    assert.equal(r.applied, 0);
    assert.equal(r.rejected.length, 7);
    assert.equal(c.render(T, r.edits), T);
});

test('replacement follows the message quote style', () => {
    const r = c.applyItems(T, [], [{ find: '“I don’t know—maybe,”', replace: '"I can\'t say,"' }], opts);
    assert.equal(r.edits[0].after, '“I can’t say,”');
    assert.equal(c.matchTypography('“a” ‘b’', `x "y" z's`), `"a" 'b'`);
});

test('later edits that touch earlier ones merge into one revertible patch', () => {
    let { edits } = c.applyItems(T, [], [
        { find: 'She smiled.', replace: 'She grinned at him.', tag: 'WORDING', tier: 'P3', lane: 'line' },
        { find: 'grinned at him. “I', replace: 'grinned. “Well, I', tag: 'LOGIC', tier: 'P1', lane: 'logic' },
        { find: 'waited for an answer', replace: 'waited', tier: 'P2' },
    ], opts);
    assert.equal(edits.length, 2);
    assert.equal(edits[0].tag, 'LOGIC'); assert.equal(edits[0].tier, 'P1');
    assert.deepEqual(edits[0].lanes, ['line', 'logic']);
    assert.equal(T.slice(edits[0].start, edits[0].end), edits[0].before);
    assert.equal(c.render(T, edits), T.replace('She smiled. “I', 'She grinned. “Well, I').replace('waited for an answer', 'waited'));
    assert.equal(c.render(T, [edits[1]]), T.replace('waited for an answer', 'waited'));
});

test('combined lanes are split', () => {
    const { edits } = c.applyItems(T, [], [{ find: 'She smiled.', replace: 'She left.', lane: 'Structure/logic, line' }], opts);
    assert.deepEqual(edits[0].lanes, ['structure', 'logic', 'line']);
});

test('undoing an edit removes the patch', () => {
    const { edits } = c.applyItems(T, [], [{ find: 'She smiled.', replace: 'She left.' }, { find: 'She left.', replace: 'She smiled.' }], opts);
    assert.deepEqual(edits, []);
});

test('random edits always equal the sequential string result', () => {
    const r = c.rng('fuzz');
    for (let k = 0; k < 3000; k++) {
        const orig = Array.from({ length: 40 }, (_, i) => String.fromCharCode(97 + (i % 26))).join('');
        let cur = orig, edits = [];
        for (let j = 0; j < 6 && cur.length; j++) {
            const a = Math.floor(r() * cur.length), b = Math.min(cur.length, a + 1 + Math.floor(r() * 8));
            const after = 'XYZW12345'.slice(0, Math.floor(r() * 9)) + (r() < 0.2 ? j : '');
            edits = c.addEdit(orig, edits, a, b, after, { id: `${j}`, tag: 'WORDING', tier: 'P3', lanes: [], reason: '' });
            cur = cur.slice(0, a) + after + cur.slice(b);
            assert.equal(c.render(orig, edits), cur);
            for (let i = 1; i < edits.length; i++) assert.ok(edits[i - 1].end <= edits[i].start);
            for (const e of edits) assert.equal(orig.slice(e.start, e.end), e.before);
        }
    }
});

test('word counts and cap', () => {
    assert.equal(c.changedWords('a b c d', 'a x c d'), 1);
    assert.equal(c.changedWords('a b c d', 'a d'), 2);
    assert.equal(c.changedWords('a b', 'a b c d e'), 3);
    assert.equal(c.changedWords('one two three', 'four five six'), 3);
    const text = Array.from({ length: 100 }, (_, i) => `w${i}`).join(' ');
    const { edits } = c.applyItems(text, [], [
        { find: 'w1 w2 w3 w4 w5 w6', replace: 'a b c d e f', tier: 'P3' },
        { find: 'w50 w51 w52 w53 w54 w55', replace: 'a b c d e f', tier: 'P1' },
        { find: 'w80 w81', replace: 'z', tier: 'P4' },
    ], opts);
    const cap = c.applyCap(text, edits, 10);
    assert.deepEqual(cap.kept.map(e => e.tier), ['P1', 'P4']);
    assert.deepEqual(cap.deferred.map(e => e.tier), ['P3']);
    assert.ok(c.changePercent(text, cap.kept) <= 10);
    assert.equal(c.applyCap(text, edits, 0).kept.length, 3);
});

test('diff rebuilds both sides', () => {
    const a = 'The quick brown fox jumps', b = 'The slow brown fox  leaps high';
    const d = c.wordDiff(a, b);
    assert.equal(d.filter(x => x.op !== 'ins').map(x => x.text).join(''), a);
    assert.equal(d.filter(x => x.op !== 'del').map(x => x.text).join(''), b);
});

test('a rewritten sentence shows as one removal and one addition', () => {
    assert.deepEqual(c.wordDiff('Yes. You want to go? Fine.', 'Yes. At night? Fine.').map(x => x.op + ':' + x.text), ['same:Yes. ', 'del:You want to go?', 'ins:At night?', 'same: Fine.']);
});

test('gate: blind ballots, 2 of 3, LOGIC skips it', () => {
    const { edits } = c.applyItems(T, [], [
        { find: 'She smiled.', replace: 'She left.', tag: 'LOGIC' },
        { find: 'closed', replace: 'shut', tag: 'WORDING' },
        { find: 'slowly ', replace: '', tag: 'WORDING' },
    ], opts);
    const ballots = ['a', 'b', 'c'].map((s, j) => {
        const b = c.buildBallot(T, edits, s);
        assert.equal(b.items.length, 2);
        assert.ok(b.text.startsWith('She left.') && b.text.includes('closed'));
        assert.equal(b.items[0].options[b.items[0].editOption - 1], 'The door shut. The door opened.');
        // first edit wins 2/3, second gets one vote and one judge skips it
        return { items: b.items, votes: [{ id: 'g1', best: j < 2 ? b.items[0].editOption : 3 - b.items[0].editOption }, ...(j === 0 ? [{ id: 'g2', best: b.items[1].editOption }] : [])] };
    });
    const t = c.tallyVotes(edits, ballots, 66);
    assert.equal(t.need, 2);
    assert.deepEqual(t.kept.map(e => e.after), ['She left.', 'shut']);
    assert.equal(t.reverted[0].votes, '1/3');
    assert.equal(c.tallyVotes(edits, ballots.slice(0, 2), 66).need, 2);
    assert.equal(c.tallyVotes(edits, [], 66).reverted.length, 2);
});

test('provider responses', () => {
    const args = { edits: [{ find: 'a', replace: 'b' }] };
    const shapes = [
        { choices: [{ message: { tool_calls: [{ function: { name: 'apply_edits', arguments: JSON.stringify(args) } }] } }] },
        { content: [{ type: 'thinking' }, { type: 'tool_use', name: 'apply_edits', input: args }] },
        { responseContent: { parts: [{ functionCall: { name: 'apply_edits', args } }] } },
        { message: { tool_calls: [{ function: { name: 'apply_edits', arguments: JSON.stringify(args) } }] } },
        { choices: [{ message: { content: '<think>{"edits":[]}</think>Here:\n```json\n' + JSON.stringify(args) + '\n```' } }] },
        { choices: [{ text: 'Sure! ' + JSON.stringify(args) + ' done' }] },
        { choices: [{ message: { tool_calls: [{ function: { name: 'apply_edits', arguments: JSON.stringify({ edits: JSON.stringify(args.edits) }) } }] } }] },
        { choices: [{ message: { tool_calls: [{ function: { name: 'apply_edits', arguments: JSON.stringify(args.edits[0]) } }] } }] },
    ];
    for (const s of shapes) assert.deepEqual(c.collectItems(c.parseResponse(s), 'apply_edits', 'edits'), args.edits);
    assert.equal(c.collectItems(c.parseResponse({ choices: [{ message: { content: 'Looks good.' } }] }), 'apply_edits', 'edits'), null);
    assert.deepEqual(c.collectItems(c.parseResponse({ choices: [{ message: { content: '{"edits":[]}' } }] }), 'apply_edits', 'edits'), []);
    assert.equal(c.parseResponse({ choices: [{ finish_reason: 'length', message: {} }] }).truncated, true);
});
