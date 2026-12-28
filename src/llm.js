import { parseResponse, collectItems } from './core.js';
import { st, settings, log } from './state.js';

const str = description => ({ type: 'string', description });
const list = (key, description, properties, required) => ({
    type: 'object', required: [key],
    properties: { [key]: { type: 'array', description, items: { type: 'object', properties, required } } },
});

export const TOOLS = {
    findings: {
        name: 'report_issues', key: 'issues', description: 'Report every issue found in your lane. Call once with the full list; use an empty list if there are none.',
        parameters: list('issues', 'All issues found.', {
            quote: str('Shortest passage that shows the issue, copied exactly from the message.'),
            severity: { type: 'string', enum: ['HIGH', 'MEDIUM', 'LOW'] },
            problem: str('What is wrong, in one sentence.'),
            fix: str('The minimal fix you propose.'),
            est_words: { type: 'integer', description: 'Estimated words changed.' },
        }, ['quote', 'severity', 'problem', 'fix']),
    },
    edits: {
        name: 'apply_edits', key: 'edits', description: 'Edit the message by exact find-and-replace. Call once with all edits; use an empty list if nothing should change.',
        parameters: list('edits', 'The edits, applied in order.', {
            find: str('Exact text to replace. Must occur exactly once in the message.'),
            replace: str('The replacement text.'),
            tag: { type: 'string', enum: ['LOGIC', 'ECHO', 'WORDING'] },
            tier: { type: 'string', enum: ['P1', 'P2', 'P3', 'P4'] },
            lane: str('Lane of the finding this fixes.'),
            reason: str('Why, in one short sentence.'),
        }, ['find', 'replace', 'tag', 'tier', 'reason']),
    },
    cut: {
        name: 'cut_message', key: 'cuts', description: 'Cut the message from one point to its end. Call once with one entry, or with an empty list if the message should not be cut.',
        parameters: list('cuts', 'At most one cut.', {
            quote: str('The first sentence that has to go, copied exactly from the message. Everything from here to the end is removed.'),
            reason: str('Why, in one short sentence.'),
        }, ['quote', 'reason']),
    },
    votes: {
        name: 'cast_votes', key: 'votes', description: 'Cast one vote for every passage on the ballot.',
        parameters: list('votes', 'One vote per passage.', {
            id: str('Passage id, such as g1.'),
            best: { type: 'integer', enum: [1, 2], description: 'The better version.' },
        }, ['id', 'best']),
    },
    notes: {
        name: 'save_notes', key: 'notes', description: 'Save the updated notes for this chat. Call once with one entry.',
        parameters: list('notes', 'Exactly one entry.', { style_sheet: str('The full updated style sheet.'), carry_forward: str('Notes for the next message.') }, ['style_sheet', 'carry_forward']),
    },
};

export function resolveProfile(id) {
    const cm = st().extensionSettings.connectionManager;
    const profiles = cm?.profiles ?? [];
    for (const want of [id, settings().default_connection, cm?.selectedProfile]) {
        const p = want && profiles.find(x => x.id === want);
        if (p) return p;
    }
    throw new Error('No connection profile. Create one under API Connections, then pick it in Redline.');
}

export function profiles() {
    try { return st().ConnectionManagerRequestService.getSupportedProfiles(); } catch { return []; }
}

const isChat = profile => st().CONNECT_API_MAP[profile.api]?.selected === 'openai';

async function send(profile, editor, messages, tool, useTools, signal) {
    const body = useTools ? {
        tools: [{ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.parameters } }],
        tool_choice: 'auto', // the only value every provider route in SillyTavern accepts
    } : {};
    const how = useTools
        ? `\n\nAnswer by calling the ${tool.name} tool once. Do not answer in prose.`
        : `\n\nAnswer with one JSON object and nothing else, matching this schema:\n${JSON.stringify(tool.parameters)}`;
    const out = messages.map((m, i) => i === messages.length - 1 ? { ...m, content: m.content + how } : m);
    const raw = await st().ConnectionManagerRequestService.sendRequest(
        profile.id, out, editor.max_tokens || settings().max_tokens, { stream: false, signal, extractData: false, includePreset: true }, body);
    log(editor.name, useTools ? 'tools' : 'json', { request: out, raw });
    const response = parseResponse(raw);
    return { items: collectItems(response, tool.name, tool.key), response };
}

/** Runs one editor call. Returns {items, via}. Tool calls first; JSON when the model or profile can't use tools. */
export async function callTool(editor, messages, tool, signal) {
    const profile = resolveProfile(editor.connection);
    const modes = !isChat(profile) || editor.mode === 'json' ? ['json'] : editor.mode === 'tools' ? ['tools'] : ['tools', 'json'];
    let failure;
    for (const mode of modes) {
        signal.throwIfAborted();
        const limit = AbortSignal.timeout(settings().timeout * 1000);
        try {
            const { items, response } = await send(profile, editor, messages, tool, mode === 'tools', AbortSignal.any([signal, limit]));
            if (items) return { items, via: response.calls.length ? 'tools' : 'json', model: profile.model };
            failure = new Error(response.truncated ? 'the answer hit the response token limit' : 'the model gave no usable tool call or JSON');
            if (response.truncated) break;
        } catch (e) {
            signal.throwIfAborted();
            if (limit.aborted) throw new Error(`no answer within ${settings().timeout} s`);
            failure = new Error(e?.cause?.message || e?.message || String(e));
        }
        log(editor.name, mode, 'failed:', failure.message);
    }
    throw failure;
}
