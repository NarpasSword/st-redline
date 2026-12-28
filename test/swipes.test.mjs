import test from 'node:test';
import assert from 'node:assert/strict';
import { dropInheritedReport } from '../src/swipes.js';

const edited = () => {
    const report = { original: 'a', edits: [{ start: 0, end: 1, before: 'a', after: 'b' }] };
    return {
        mes: 'b', swipe_id: 1, swipes: ['a', 'b'],
        swipe_info: [{ extra: {} }, { extra: { model: 'm+edit', redline: structuredClone(report) } }],
        extra: { model: 'm+edit', redline: structuredClone(report) },
    };
};

test('a reroll does not inherit the edit report, and the edited swipe keeps it', () => {
    const msg = edited();
    msg.swipe_id = msg.swipes.length; // what SillyTavern does before it generates
    assert.equal(dropInheritedReport(msg), true);
    assert.deepEqual(msg.extra, { model: 'm+edit' });
    assert.ok(msg.swipe_info[1].extra.redline);
});

test('moving to an existing swipe, or saving an edit as the last swipe, keeps the report', () => {
    const msg = edited();
    assert.equal(dropInheritedReport(msg), false);
    assert.ok(msg.extra.redline);
});

test('messages without a report or without swipes are left alone', () => {
    assert.equal(dropInheritedReport(undefined), false);
    assert.equal(dropInheritedReport({ mes: 'a' }), false);
    assert.equal(dropInheritedReport({ mes: 'a', swipe_id: 1, swipes: ['a'], extra: {} }), false);
    assert.equal(dropInheritedReport({ mes: 'a', extra: { redline: {} } }), false);
});
