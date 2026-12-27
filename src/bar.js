import { h } from './state.js';

let root, label, fill, total = 1, done = 0;

export const bar = {
    start(steps, onCancel) {
        root?.remove();
        total = Math.max(1, steps); done = 0;
        root = h('div', { id: 'redline_bar' },
            label = h('span', { class: 'redline_bar_label' }, 'Editing…'),
            h('div', { class: 'redline_bar_track' }, fill = h('div', { class: 'redline_bar_fill' })),
            h('div', { class: 'menu_button fa-solid fa-xmark', title: 'Cancel the editors', onclick: onCancel }));
        document.getElementById('send_form')?.before(root);
    },
    phase(text) { if (label) label.textContent = `${text}  ${done}/${total}`; },
    tick(name) {
        done++;
        if (fill) fill.style.width = `${100 * done / total}%`;
        if (label) label.textContent = `${name} done  ${done}/${total}`;
    },
    stop() { root?.remove(); root = label = fill = null; },
};
