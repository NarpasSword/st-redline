import test from 'node:test';
import assert from 'node:assert/strict';
import { transferEditors } from '../src/transfer.js';

const make = () => [
    { name: 'A', editors: [{ id: 'x', prompt: 'one', opts: { n: 1 } }, { id: 'y', prompt: 'two' }, { id: 'z', prompt: 'three' }] },
    { name: 'B', editors: [{ id: 'x', prompt: 'other' }] },
];
let n = 0;
const newId = () => `new${++n}`;

test('copy keeps the source, the order and the settings', () => {
    const [a, b] = make();
    const added = transferEditors(a, b, new Set(['z', 'y']), { newId });
    assert.deepEqual(added.map(e => e.id), ['y', 'z']);
    assert.deepEqual(b.editors.map(e => e.prompt), ['other', 'two', 'three']);
    assert.equal(a.editors.length, 3);
});

test('an id already used in the target is replaced, and the copy is independent', () => {
    const [a, b] = make();
    const [copy] = transferEditors(a, b, new Set(['x']), { newId });
    assert.match(copy.id, /^new/);
    copy.opts.n = 2;
    assert.equal(a.editors[0].opts.n, 1);
    assert.equal(b.editors[0].prompt, 'other');
});

test('move removes only the picked editors from the source', () => {
    const [a, b] = make();
    transferEditors(a, b, new Set(['x', 'z']), { move: true, newId });
    assert.deepEqual(a.editors.map(e => e.id), ['y']);
    assert.equal(b.editors.length, 3);
    assert.equal(new Set(b.editors.map(e => e.id)).size, 3);
});

test('the same preset or an empty selection changes nothing', () => {
    const [a, b] = make();
    assert.deepEqual(transferEditors(a, a, new Set(['x']), { move: true, newId }), []);
    assert.deepEqual(transferEditors(a, b, new Set(), { move: true, newId }), []);
    assert.deepEqual([a, b], make());
});
