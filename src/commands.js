import { st, settings, preset, save, last, notes, toast } from './state.js';
import { editMessage, lastAiMessage } from './actions.js';
import { cancel } from './pipeline.js';
import { render, selectPreset } from './ui.js';

const flip = key => (_, v) => {
    const t = String(v ?? '').trim().toLowerCase();
    settings()[key] = t ? ['true', 'on', '1'].includes(t) : !settings()[key];
    save(); render();
    return String(settings()[key]);
};

export function registerCommands() {
    const { SlashCommandParser, SlashCommand, SlashCommandArgument, SlashCommandNamedArgument, ARGUMENT_TYPE: T } = st();
    const arg = (description, type, isRequired = false) => SlashCommandArgument.fromProps({ description, typeList: [type], isRequired });
    const named = (name, description, type, isRequired = false) => SlashCommandNamedArgument.fromProps({ name, description, typeList: [type], isRequired });
    const add = (name, helpString, callback, unnamed = [], namedArgs = []) => SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name, helpString, callback, returns: 'text', unnamedArgumentList: unnamed, namedArgumentList: namedArgs }));
    const id = v => String(v ?? '').trim() === '' ? lastAiMessage() : Number(v);

    add('rl-run', 'Runs the Redline editors on a message (default: the last character message). Returns the edited text.', async (_, v) => await editMessage(id(v)) ?? '', [arg('message id', T.NUMBER)]);
    add('rl-runbulk', 'Edits a range of messages without the review window, e.g. /rl-runbulk 5-10', async (args, v) => {
        const m = /^(\d+)\s*-\s*(\d+)$/.exec(String(v).trim());
        if (!m) { toast('error', 'Give a range such as 5-10.'); return ''; }
        let n = 0;
        for (let i = Number(m[1]); i <= Math.min(Number(m[2]), st().chat.length - 1); i++) {
            const mes = st().chat[i];
            if (mes.is_user || mes.is_system) continue;
            if (await editMessage(i, { skipReview: true }) !== null) n++;
            await new Promise(r => setTimeout(r, 1000 * (Number(args.wait) || 0)));
        }
        return String(n);
    }, [arg('range', T.STRING, true)], [named('wait', 'seconds between messages', T.NUMBER)]);
    add('rl-customrun', 'Runs only some editors of the active preset by number, on or off, e.g. /rl-customrun editors=2,4,9', async (args, v) => {
        const editors = (String(args.editors ?? '').match(/\d+/g) ?? []).map(n => preset().editors[n - 1]).filter(Boolean);
        if (!editors.length) { toast('error', 'Give editor numbers, such as editors=2,4,9.'); return ''; }
        return await editMessage(id(v), { editors }) ?? '';
    }, [arg('message id', T.NUMBER)], [named('editors', 'editor numbers, counted from the top of the preset', T.STRING, true)]);
    add('rl-toggle', 'Turns Redline on or off.', flip('enabled'), [arg('on or off', T.BOOLEAN)]);
    add('rl-autorun', 'Turns auto-run on or off.', flip('autorun'), [arg('on or off', T.BOOLEAN)]);
    add('rl-skipreview', 'Turns skipping the review window on or off.', flip('skip_review'), [arg('on or off', T.BOOLEAN)]);
    add('rl-cancel', 'Cancels a running edit.', () => { cancel(); return ''; });
    add('rl-preset', 'Switches the Redline preset by name, or returns the current one.', (_, v) => {
        const name = String(v ?? '').trim();
        if (name) {
            const i = settings().presets.findIndex(p => p.name.toLowerCase() === name.toLowerCase());
            if (i === -1) toast('error', `No preset named "${name}".`); else selectPreset(i);
        }
        return preset().name;
    }, [arg('preset name', T.STRING)]);

    const macros = {
        redline_latest: ['Result of the last Redline run', () => last.result],
        redline_original: ['Message text before the last Redline run', () => last.original],
        redline_findings: ['Findings of the last Redline run', () => last.report],
        redline_style_sheet: ['Redline style sheet of this chat', () => notes().style_sheet],
        redline_carry_forward: ['Redline carry-forward notes of this chat', () => notes().carry_forward],
    };
    for (const [name, [description, handler]] of Object.entries(macros)) {
        if (st().macros?.register) st().macros.register(name, { description, handler });
        else st().registerMacro(name, handler, description);
    }
}
