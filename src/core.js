// Pure text logic: matching, patches, diffs, the word cap, the blind gate and response parsing.
// No SillyTavern imports, so test/core.test.mjs can run it in plain Node.

export const TAGS = ['LOGIC', 'ECHO', 'WORDING'];
export const TIERS = ['P1', 'P2', 'P3', 'P4'];

// ---------- matching ----------

const SAME = { '\u2018': "'", '\u2019': "'", '\u201A': "'", '\u201B': "'", '\u201C': '"', '\u201D': '"', '\u201E': '"', '\u2013': '-', '\u2014': '-', '\u2015': '-', '\u2212': '-' };

/** Normalises quotes, dashes, ellipses and whitespace; map[i] = index in the source of normalised char i. */
export function normalize(source) {
    let text = '';
    const map = [];
    const push = (ch, i) => { text += ch; map.push(i); };
    for (let i = 0; i < source.length; i++) {
        const ch = source[i];
        if (/\s/.test(ch)) {
            if (!text.endsWith(' ')) push(' ', i);
        } else if (ch === '\u2026') {
            for (let k = 0; k < 3; k++) push('.', i);
        } else {
            const n = SAME[ch] ?? ch;
            if (n === '-' && source[i - 1] === '-' && ch === '-') continue; // "--" equals one dash
            push(n, i);
        }
    }
    map.push(source.length);
    return { text, map };
}

function occurrences(text, find) {
    const at = [];
    for (let i = text.indexOf(find); i !== -1 && at.length < 3; i = text.indexOf(find, i + 1)) at.push(i);
    return at;
}

/** Locates `find` in `text`. Returns {start, end} or {error: 'empty'|'not_found'|'ambiguous'}. */
export function locate(text, find) {
    if (typeof find !== 'string' || !find.trim()) return { error: 'empty' };
    const exact = occurrences(text, find);
    if (exact.length === 1) return { start: exact[0], end: exact[0] + find.length };
    if (exact.length > 1) return { error: 'ambiguous' };

    const t = normalize(text);
    const f = normalize(find).text.trim();
    const loose = occurrences(t.text, f);
    if (loose.length > 1) return { error: 'ambiguous' };
    if (!loose.length) return { error: 'not_found' };
    const start = t.map[loose[0]];
    // End just after the last matched character, never swallowing whitespace that follows it.
    let end = t.map[loose[0] + f.length - 1] + 1;
    while (text[end] === '-' && text[end - 1] === '-') end++;
    return { start, end, loose: true };
}

// ---------- typography and guards ----------

/** Makes the replacement use the same quote style as the message. */
export function matchTypography(replacement, message) {
    const curlyD = /[\u201C\u201D]/.test(message), straightD = message.includes('"');
    const curlyS = /[\u2018\u2019]/.test(message), straightS = message.includes("'");
    let out = replacement;
    if (straightD && !curlyD) out = out.replace(/[\u201C\u201D]/g, '"');
    if (curlyD && !straightD) out = out.replace(/(^|[\s([{\u2014\u2013*_-])"/g, '$1\u201C').replace(/"/g, '\u201D');
    if (straightS && !curlyS) out = out.replace(/[\u2018\u2019]/g, "'");
    if (curlyS && !straightS) out = out.replace(/(^|[\s([{\u201C])'/g, '$1\u2018').replace(/'/g, '\u2019');
    return out;
}

const count = (s, re) => (s.match(re) || []).length;
const markup = s => (s.match(/<\/?[a-z][^>]*>|```|\[\/?[a-z_]+(?::[^\]]*)?\]|\{\{[^}]*\}\}/gi) || []).sort().join('\u0000');

/** Returns a reason to refuse the edit, or null. */
export function guard(before, after, { paragraphs = true, protectMarkup = true } = {}) {
    if (before === after) return 'the replacement is identical to the original';
    if (paragraphs && count(before, /\n\s*\n/g) !== count(after, /\n\s*\n/g)) return 'it changes the paragraph breaks';
    if (protectMarkup && markup(before) !== markup(after)) return 'it adds, removes or changes markup, a [cue] or a macro';
    const quotes = s => count(s, /["\u201C\u201D]/g) % 2;
    if (quotes(before) !== quotes(after)) return 'it leaves an unbalanced quotation mark';
    const stars = s => count(s, /\*/g) % 2;
    if (stars(before) !== stars(after)) return 'it leaves an unbalanced asterisk';
    return null;
}

// ---------- patches: a flat, sorted, non-overlapping list of edits against the ORIGINAL text ----------

const sorted = edits => [...edits].sort((a, b) => a.start - b.start);

export function render(original, edits, from = 0, to = original.length) {
    let out = '', at = from;
    for (const e of sorted(edits)) {
        if (e.start < from || e.end > to) continue;
        out += original.slice(at, e.start) + e.after;
        at = e.end;
    }
    return out + original.slice(at, to);
}

export const overlaps = (a, b) => a.start < b.end && b.start < a.end;

/** The edit among `on` that keeps `edit` from being switched on, because both change the same words. */
export const blockedBy = (edit, on) => on.find(e => e.id !== edit.id && overlaps(e, edit));

const isCut = e => e.tag === 'CUT'; // made by Redline from a gate's verdict; editors can't use this tag
const strongestTag = tags => ['CUT', ...TAGS].find(t => tags.includes(t)) ?? 'WORDING';

/**
 * Adds an edit given in coordinates of the CURRENT text (original + edits). If it touches earlier edits they are
 * merged into one patch, so the list always stays revertible one by one.
 */
export function addEdit(original, edits, curStart, curEnd, after, meta) {
    const current = render(original, edits);
    const hit = [], keep = [];
    let shift = 0, startShift = 0, endShift = 0;
    let from = curStart, to = curEnd, origFrom = null, origTo = null;
    for (const e of sorted(edits)) {
        const cs = e.start + shift, ce = cs + e.after.length;
        const delta = e.after.length - (e.end - e.start);
        const touches = cs === ce ? (cs > curStart && cs < curEnd) : (cs < curEnd && ce > curStart);
        if (touches) {
            hit.push(e);
            if (cs <= from) { from = cs; origFrom = e.start; }
            if (ce >= to) { to = ce; origTo = e.end; }
        } else {
            keep.push(e);
        }
        shift += delta;
        const isBefore = ce <= curStart && !touches;
        if (isBefore) startShift = shift;
        if (isBefore || touches) endShift = shift; // a deletion sitting exactly at curEnd is after us
    }
    const start = origFrom ?? curStart - startShift;
    const end = origTo ?? curEnd - endShift;
    const merged = {
        ...meta,
        start, end,
        before: original.slice(start, end),
        after: current.slice(from, curStart) + after + current.slice(curEnd, to),
        lanes: [...new Set([...hit.flatMap(e => e.lanes ?? []), ...(meta.lanes ?? [])])],
        tag: strongestTag([...hit.map(e => e.tag), meta.tag]),
        tier: [...hit.map(e => e.tier), meta.tier].sort()[0],
        reason: [...hit.map(e => e.reason), meta.reason].filter(Boolean).join(' + '),
    };
    if (merged.before === merged.after) return sorted(keep);
    return sorted([...keep, merged]);
}

/** Applies raw {find, replace, ...} items like an Edit tool, one by one. */
export function applyItems(original, edits, items, { source = '', guards = {}, nextId = () => Math.random().toString(36).slice(2, 8) } = {}) {
    let list = edits;
    const rejected = [];
    let applied = 0;
    for (const item of items) {
        const refuse = error => rejected.push({ item, error });
        if (!item || typeof item.find !== 'string' || typeof item.replace !== 'string') { refuse('find and replace must both be strings'); continue; }
        const current = render(original, list);
        const at = locate(current, item.find);
        if (at.error) {
            refuse({
                empty: '"find" is empty',
                not_found: '"find" does not occur in the message; copy it exactly',
                ambiguous: '"find" occurs more than once; include more surrounding words',
            }[at.error]);
            continue;
        }
        const before = current.slice(at.start, at.end);
        const after = matchTypography(at.loose ? item.replace.trim() : item.replace, original);
        const problem = guard(before, after, guards);
        if (problem) { refuse(problem); continue; }
        const tag = String(item.tag ?? '').toUpperCase(), tier = String(item.tier ?? '').toUpperCase();
        list = addEdit(original, list, at.start, at.end, after, {
            id: nextId(),
            source,
            tag: TAGS.includes(tag) ? tag : 'WORDING',
            tier: TIERS.includes(tier) ? tier : 'P3',
            lanes: [...new Set([item.lane].flat().filter(x => typeof x === 'string').flatMap(x => x.toLowerCase().split(/[\s,/+&|]+/)).filter(Boolean))],
            reason: String(item.reason ?? ''),
        });
        applied++;
    }
    return { edits: list, rejected, applied };
}

// ---------- cuts ----------

// A status block at the very end of the message (code fence or HTML element) is not part of the story.
const TRAILING_BLOCK = /\n\s*(?:```(?:(?!```)[\s\S])*```|<([a-z][\w-]*)\b[^>]*>(?:(?!<\1\b)[\s\S])*<\/\1>)\s*$/i;

/** Where the quotation mark or asterisk still open at the end of `text` starts, or -1. */
function openMark(text) {
    const open = {};
    for (let i = text.lastIndexOf('\n') + 1; i < text.length; i++) {
        const c = text[i];
        if (c === '\u201C') open.curly = i;
        else if (c === '\u201D') delete open.curly;
        else if (c === '"' || c === '*') { if (c in open) delete open[c]; else open[c] = i; }
    }
    return Math.min(...Object.values(open), Infinity);
}

/**
 * Cuts everything from `quote` to the end of the message, keeping a trailing status block.
 * Returns {start, end, before, after, percent, left} (left: is any story text left?) or {error}.
 */
export function makeCut(original, quote, { keepBlock = true } = {}) {
    const at = locate(original, quote);
    if (at.error) return at;
    const block = keepBlock ? TRAILING_BLOCK.exec(original) : null;
    const end = block ? block.index : original.length;
    if (at.start >= end) return { error: 'not_found' };
    // never leave half a quote or half an *action* behind
    const head = original.slice(0, Math.min(at.start, openMark(original.slice(0, at.start)))).trimEnd();
    const before = original.slice(head.length, end);
    const percent = 100 * words(before).length / Math.max(1, words(original.slice(0, end)).length);
    return { start: head.length, end, before, after: '', percent, left: Boolean(head) };
}

/** Share of the story text that the cuts among `edits` remove. */
export const cutPercent = (original, edits) => Math.min(100, edits.filter(isCut).reduce((n, e) => n + (e.percent ?? 100 * words(e.before).length / Math.max(1, words(original).length)), 0));

// ---------- diff and cap (same measure as st-pipeline's edit_ratio.py) ----------

export const words = s => s.match(/\S+/g) ?? [];

/** Word diff. Returns [{op: 'same'|'del'|'ins', text}], whitespace included. */
export function wordDiff(a, b) {
    const A = a.match(/\s+|\S+/g) ?? [], B = b.match(/\s+|\S+/g) ?? [];
    const out = [];
    const push = (op, text) => { const l = out.at(-1); if (l?.op === op) l.text += text; else out.push({ op, text }); };
    let s = 0, ea = A.length, eb = B.length;
    while (s < ea && s < eb && A[s] === B[s]) push('same', A[s++]);
    while (ea > s && eb > s && A[ea - 1] === B[eb - 1]) { ea--; eb--; }
    const n = ea - s, m = eb - s;
    if (n * m > 4e6) {
        push('del', A.slice(s, ea).join('')); push('ins', B.slice(s, eb).join(''));
    } else {
        const w = m + 1, L = new Uint32Array((n + 1) * w);
        for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
            L[i * w + j] = A[s + i] === B[s + j] ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1]);
        }
        let i = 0, j = 0;
        while (i < n || j < m) {
            if (i < n && j < m && A[s + i] === B[s + j]) { push('same', A[s + i]); i++; j++; }
            else if (i < n && (j === m || L[(i + 1) * w + j] >= L[i * w + j + 1])) push('del', A[s + i++]);
            else push('ins', B[s + j++]);
        }
    }
    if (ea < A.length) push('same', A.slice(ea).join(''));
    return joinRuns(out);
}

/** Joins changes separated only by a space into one removed run and one added run, which reads far better. */
function joinRuns(parts) {
    const out = [];
    let del = '', ins = '';
    const flush = () => { if (del) out.push({ op: 'del', text: del }); if (ins) out.push({ op: 'ins', text: ins }); del = ins = ''; };
    parts.forEach((p, i) => {
        const inside = p.op === 'same' && (del || ins) && !p.text.trim() && parts[i + 1];
        if (p.op === 'del') del += p.text;
        else if (p.op === 'ins') ins += p.text;
        else if (inside) { del += p.text; ins += p.text; }
        else { flush(); out.push(p); }
    });
    flush();
    return out;
}

/** Words changed: per changed run, the larger of words removed and words added. */
export function changedWords(before, after) {
    let total = 0, del = 0, ins = 0;
    for (const p of wordDiff(before, after)) {
        if (p.op === 'same') {
            total += Math.max(del, ins); del = ins = 0;
        } else if (p.op === 'del') del += words(p.text).length;
        else ins += words(p.text).length;
    }
    return total + Math.max(del, ins);
}

/** Words left after the cuts; the word cap is measured against these. */
export const keptWords = (original, edits) => words(render(original, edits.filter(isCut))).length;

/** Share of the words changed by edits. Cuts have their own limit and don't count. */
export function changePercent(original, edits) {
    return 100 * edits.filter(e => !isCut(e)).reduce((n, e) => n + changedWords(e.before, e.after), 0) / Math.max(1, keptWords(original, edits));
}

/** Keeps edits in priority order (tier, then LOGIC/ECHO before WORDING, then position) while they fit the cap. */
export function applyCap(original, edits, capPercent) {
    if (!(capPercent > 0)) return { kept: sorted(edits), deferred: [] };
    const budget = keptWords(original, edits) * capPercent / 100;
    const rank = e => TIERS.indexOf(e.tier) * 10 + (e.tag === 'WORDING' ? 1 : 0);
    const kept = edits.filter(isCut), deferred = [];
    let used = 0;
    for (const e of edits.filter(x => !isCut(x)).sort((a, b) => rank(a) - rank(b) || a.start - b.start)) {
        const cost = changedWords(e.before, e.after);
        if (used + cost <= budget) { used += cost; kept.push(e); } else deferred.push(e);
    }
    return { kept: sorted(kept), deferred: sorted(deferred) };
}

// ---------- blind gate ----------

export function rng(seedText) {
    let h = 2166136261;
    for (const c of seedText) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
    return () => {
        h = (h + 0x6D2B79F5) | 0;
        let t = Math.imul(h ^ (h >>> 15), 1 | h);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** Builds one judge's ballot: for each WORDING edit, its paragraph with and without the edit in random order. */
export function buildBallot(original, edits, seed) {
    const random = rng(seed + original);
    const fixed = edits.filter(e => e.tag !== 'WORDING');
    const items = edits.filter(e => e.tag === 'WORDING').map((e, i) => {
        const from = original.lastIndexOf('\n', e.start - 1) + 1;
        const nl = original.indexOf('\n', e.end);
        const cut = fixed.find(x => isCut(x) && x.start >= e.end);
        const to = Math.min(nl === -1 ? original.length : nl, cut?.start ?? Infinity);
        const plain = render(original, fixed, from, to), edited = render(original, [...fixed, e], from, to);
        const editFirst = random() < 0.5;
        return { key: `g${i + 1}`, editId: e.id, editOption: editFirst ? 1 : 2, options: editFirst ? [edited, plain] : [plain, edited] };
    });
    return { text: render(original, fixed), items };
}

/** ballots: [{items, votes: [{id, best}]}], one per judge that answered. A missing vote counts for the original. */
export function tallyVotes(edits, ballots, needPercent) {
    const need = Math.max(1, Math.ceil(ballots.length * needPercent / 100));
    const kept = [], reverted = [];
    for (const e of edits) {
        if (e.tag !== 'WORDING') { kept.push(e); continue; }
        let votes = 0;
        for (const b of ballots) {
            const item = b.items.find(x => x.editId === e.id);
            const vote = b.votes.find(v => String(v?.id) === item?.key);
            if (item && Number(vote?.best) === item.editOption) votes++;
        }
        const judged = { ...e, votes: `${votes}/${ballots.length}` };
        (ballots.length && votes >= need ? kept : reverted).push(judged);
    }
    return { kept, reverted, need };
}

// ---------- model responses ----------

export function parseJson(text) {
    if (typeof text !== 'string') return null;
    const clean = text.replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '').trim();
    const tries = [clean, ...[...clean.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)].map(m => m[1])];
    for (const t of tries) { try { const v = JSON.parse(t); if (v && typeof v === 'object') return v; } catch { /* next */ } }
    for (let i = 0; i < clean.length; i++) {
        if (clean[i] !== '{' && clean[i] !== '[') continue;
        let depth = 0, inString = false;
        for (let j = i; j < clean.length; j++) {
            const c = clean[j];
            if (inString) { if (c === '\\') j++; else if (c === '"') inString = false; continue; }
            if (c === '"') inString = true;
            else if (c === '{' || c === '[') depth++;
            else if ((c === '}' || c === ']') && --depth === 0) {
                try { const v = JSON.parse(clean.slice(i, j + 1)); if (v && typeof v === 'object') return v; } catch { /* keep looking */ }
                break;
            }
        }
    }
    return null;
}

/** Raw provider response -> {calls: [{name, args}], text, truncated}. OpenAI-like, Claude, Google, Cohere, text completion. */
export function parseResponse(data) {
    const calls = [];
    const add = (name, args) => calls.push({ name, args: typeof args === 'string' ? parseJson(args) : args });
    const choice = Array.isArray(data?.choices) ? data.choices[0] : null;
    let text = '';
    if (choice) {
        for (const c of choice.message?.tool_calls ?? []) add(c?.function?.name, c?.function?.arguments);
        const content = choice.message?.content ?? choice.text ?? '';
        text = Array.isArray(content) ? content.map(p => p?.text ?? '').join('') : String(content);
    } else if (Array.isArray(data?.responseContent?.parts)) {
        for (const p of data.responseContent.parts) {
            if (p.functionCall) add(p.functionCall.name, p.functionCall.args);
            else if (p.text && !p.thought) text += p.text;
        }
    } else if (Array.isArray(data?.content)) {
        for (const p of data.content) {
            if (p.type === 'tool_use') add(p.name, p.input);
            else if (p.type === 'text') text += p.text;
        }
    } else if (data?.message) {
        for (const c of [data.message.tool_calls ?? []].flat()) add(c?.function?.name, c?.function?.arguments);
        text = [data.message.content ?? []].flat().map(p => p?.text ?? '').join('');
    } else if (typeof data?.content === 'string') {
        text = data.content;
    }
    const stop = String(choice?.finish_reason ?? data?.stop_reason ?? data?.finish_reason ?? '').toLowerCase();
    return { calls, text, truncated: ['length', 'max_tokens'].includes(stop) };
}

/** Collects the items a tool was called with; also accepts the same JSON written as plain text. */
export function collectItems(response, toolName, key) {
    const unpack = args => {
        if (!args || typeof args !== 'object') return null;
        if (Array.isArray(args)) return args;
        let v = args[key];
        if (typeof v === 'string') v = parseJson(v);
        if (Array.isArray(v)) return v;
        if (v && typeof v === 'object') return [v];
        return key in args ? null : Object.keys(args).length ? [args] : [];
    };
    const own = response.calls.filter(c => c.name === toolName);
    if (own.length) {
        const parts = own.map(c => unpack(c.args));
        const good = parts.filter(Boolean);
        return good.length ? good.flat() : null;
    }
    const json = parseJson(response.text);
    if (json && (Array.isArray(json) || key in json)) return unpack(json);
    return null;
}
