import { ensureSwipes, syncMesToSwipe, syncSwipeToMes } from '/script.js';
import * as core from './core.js';
import { KEY, st, settings, toast, last, log } from './state.js';
import { runPipeline, runMemory, isRunning } from './pipeline.js';
import { review } from './review.js';

const generating = () => document.body.dataset.generating !== undefined;
const idle = async () => { while (generating()) await new Promise(r => setTimeout(r, 250)); };

export function lastAiMessage() {
    const { chat } = st();
    for (let i = chat.length - 1; i >= 0; i--) if (!chat[i].is_user && !chat[i].is_system) return i;
    return -1;
}

/** Saves the edited text: a new swipe by default, so the original is one swipe away. */
async function commit(target, text, proposal) {
    await idle();
    const ctx = st(), { msg, mesId, chatId, original, swipeId } = target;
    if (ctx.getCurrentChatId() !== chatId || ctx.chat[mesId] !== msg || msg.mes !== original || (msg.swipe_id ?? 0) !== swipeId) {
        toast('warning', 'The message changed while the editors were working, so nothing was saved.');
        return false;
    }
    const data = { original, edits: proposal.edits, dropped: proposal.dropped, findings: proposal.findings, report: proposal.report, cap: proposal.cap };
    if (settings().replace_in_place) {
        msg.mes = text;
        msg.extra = { ...msg.extra, [KEY]: data };
        delete msg.extra.display_text;
        ensureSwipes(msg);
        syncMesToSwipe(mesId);
    } else {
        ensureSwipes(msg);
        syncMesToSwipe(mesId);
        const extra = structuredClone(msg.extra ?? {});
        for (const k of ['display_text', 'media', 'inline_image', 'files', 'token_count', 'memory']) delete extra[k];
        if (extra.model && !extra.model.endsWith('+edit')) extra.model += '+edit';
        extra[KEY] = data;
        msg.swipes.push(text);
        msg.swipe_info.push({ send_date: msg.send_date, gen_started: msg.gen_started, gen_finished: msg.gen_finished, extra });
        syncSwipeToMes(mesId, msg.swipes.length - 1);
    }
    await redraw(mesId, msg);
    return true;
}

async function redraw(mesId, msg) {
    const ctx = st();
    last.result = msg.mes;
    ctx.updateMessageBlock(mesId, msg);
    block(mesId)?.classList.remove('redline_hidden');
    ctx.swipe.refresh(true);
    markButtons();
    if (!settings().replace_in_place) await ctx.eventSource.emit(ctx.eventTypes.MESSAGE_SWIPED, mesId);
    await ctx.eventSource.emit(ctx.eventTypes.MESSAGE_UPDATED, mesId);
    await ctx.saveChat();
}

const block = mesId => document.querySelector(`#chat .mes[mesid="${mesId}"]`);

function summary(original, edits) {
    const cut = core.cutPercent(original, edits), n = edits.filter(e => e.tag !== 'CUT').length;
    return `${cut ? `Cut the last ${Math.round(cut)}%. ` : ''}${n} edit${n === 1 ? '' : 's'}, ${core.changePercent(original, edits).toFixed(1)}% of words changed.`;
}

/** Runs the editors on a message and saves the result. Returns the final text, or null when nothing was saved. */
export async function editMessage(mesId, { editors, skipReview = settings().skip_review, auto = false } = {}) {
    const ctx = st(), msg = ctx.chat[mesId];
    if (!msg || msg.is_user || msg.is_system) { toast('info', 'Pick a character message to edit.'); return null; }
    if (isRunning()) { toast('info', 'The editors are already running.'); return null; }
    if (auto && msg.mes.trim().length < settings().min_chars) return null;
    const target = { msg, mesId, chatId: ctx.getCurrentChatId(), original: msg.mes, swipeId: msg.swipe_id ?? 0 };
    const hide = auto && settings().hide_until_done;
    if (hide) block(mesId)?.classList.add('redline_hidden');
    try {
        for (;;) {
            const proposal = await runPipeline(mesId, { editors });
            if (proposal.failed) return null; // each failure was already shown
            if (proposal.reroll) toast('warning', `This message takes over your character early on. Stopping it there would cut ${Math.round(proposal.reroll)}% (your limit is ${settings().cut_percent}%), so nothing was cut. A reroll is probably better.`);
            const offers = proposal.edits.length + proposal.dropped.length;
            if (!offers && !(proposal.findings.length && !skipReview)) { if (!auto) toast('success', 'Nothing needed fixing.'); return null; }
            let result = { action: 'accept', edits: proposal.edits, dropped: proposal.dropped };
            if (!skipReview) result = await review(proposal);
            if (result.action === 'again') continue;
            if (result.action !== 'accept') return null;
            const text = core.render(target.original, result.edits);
            if (text === target.original) { if (!proposal.reroll) toast('info', 'No edits were kept.'); return null; }
            if (!await commit(target, text, { ...proposal, ...result })) return null;
            if (skipReview) toast('success', summary(target.original, result.edits));
            await runMemory(mesId, editors);
            return text;
        }
    } catch (e) {
        if (e?.name !== 'AbortError') { console.error('[Redline]', e); toast('error', e.message); }
        else log('cancelled');
        return null;
    } finally {
        block(mesId)?.classList.remove('redline_hidden');
    }
}

/** Reopens the review of an already edited message; toggled edits rewrite that swipe. */
export async function reviewAgain(mesId) {
    const msg = st().chat[mesId], data = msg?.extra?.[KEY];
    if (!data) return;
    const stale = core.render(data.original, data.edits) !== msg.mes;
    const result = await review(data, { reopened: true, stale });
    if (result.action !== 'accept' || stale) return;
    await idle();
    if (st().chat[mesId] !== msg) return;
    msg.mes = core.render(data.original, result.edits);
    msg.extra[KEY] = { ...data, edits: result.edits, dropped: result.dropped };
    delete msg.extra.display_text;
    delete msg.extra.token_count;
    ensureSwipes(msg);
    syncMesToSwipe(mesId);
    await redraw(mesId, msg);
}

/** The diff button only shows on messages whose current swipe was edited. */
export function markButtons() {
    const { chat } = st();
    for (const el of document.querySelectorAll('#chat .mes')) {
        el.classList.toggle('redline_edited', Boolean(chat[Number(el.getAttribute('mesid'))]?.extra?.[KEY]));
    }
}
