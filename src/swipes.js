import { KEY } from './state.js';

/**
 * Swiping past the last swipe rerolls the message, but SillyTavern carries most of `extra` over to the new swipe,
 * including the report of an edit made to the previous one. Drops it while the new swipe has no text yet.
 * The previous swipe keeps its own copy, and SillyTavern restores it if the reroll fails.
 */
export function dropInheritedReport(msg) {
    if (!msg?.extra?.[KEY] || !Array.isArray(msg.swipes) || !(msg.swipe_id >= msg.swipes.length)) return false;
    delete msg.extra[KEY];
    return true;
}
