import { initSettings, settings, st, applyInjection, h, log } from './src/state.js';
import { mount, render } from './src/ui.js';
import { registerCommands } from './src/commands.js';
import { cancel, isRunning } from './src/pipeline.js';
import { editMessage, reviewAgain, markButtons } from './src/actions.js';
import { dropInheritedReport } from './src/swipes.js';

const AUTO_TYPES = new Set([undefined, null, '', 'normal', 'swipe', 'regenerate', 'continue', 'append', 'appendFinal', 'group_chat']);
let mutexHeld = false;
let queue = Promise.resolve();

function addButtons() {
    const buttons = () => [
        h('div', { title: 'Edit with Redline', class: 'mes_button redline_edit fa-solid fa-pen-ruler interactable' }),
        h('div', { title: 'Review Redline edits', class: 'mes_button redline_review_btn fa-solid fa-code-compare interactable' }),
    ];
    for (const el of document.querySelectorAll('#message_template .extraMesButtons, #chat .extraMesButtons')) if (!el.querySelector('.redline_edit')) el.prepend(...buttons());
    document.getElementById('chat').addEventListener('click', e => {
        const id = Number(e.target.closest('.mes')?.getAttribute('mesid'));
        if (e.target.closest('.redline_edit')) editMessage(id);
        else if (e.target.closest('.redline_review_btn')) reviewAgain(id);
    });
}

jQuery(() => {
    initSettings();
    mount();
    addButtons();
    registerCommands();

    const { eventSource, eventTypes: E } = st();
    eventSource.on('GENERATION_MUTEX_CAPTURED', () => { mutexHeld = true; });
    eventSource.on('GENERATION_MUTEX_RELEASED', () => { mutexHeld = false; });

    eventSource.on(E.CHARACTER_MESSAGE_RENDERED, (mesId, type) => {
        markButtons();
        const s = settings();
        if (!s.enabled || !s.autorun || !AUTO_TYPES.has(type) || (s.compatibility && mutexHeld)) return;
        const id = Number(mesId), msg = st().chat[id];
        // Not awaited, so SillyTavern can finish and save its own generation first. Group replies queue up.
        queue = queue.then(() => { if (st().chat[id] === msg) return editMessage(id, { auto: true }); }).catch(e => log(e));
    });
    // A new swipe or regeneration makes a running edit pointless.
    eventSource.on(E.GENERATION_STARTED, (type, _options, dryRun) => { if (!dryRun && isRunning() && ['swipe', 'regenerate', 'continue'].includes(type)) cancel(); });
    eventSource.on(E.CHAT_CHANGED, () => { cancel(); applyInjection(); render(); setTimeout(markButtons, 0); });
    // Fires before a reroll starts generating, so the new swipe is saved without the old edit's report.
    eventSource.on(E.MESSAGE_SWIPED, mesId => { dropInheritedReport(st().chat[Number(mesId)]); });
    for (const ev of [E.MESSAGE_SWIPED, E.MESSAGE_UPDATED, E.MORE_MESSAGES_LOADED]) if (ev) eventSource.on(ev, () => setTimeout(markButtons, 0));
    for (const ev of [E.CONNECTION_PROFILE_CREATED, E.CONNECTION_PROFILE_DELETED, E.CONNECTION_PROFILE_UPDATED]) if (ev) eventSource.on(ev, render);
    applyInjection();
    log('ready');
});
