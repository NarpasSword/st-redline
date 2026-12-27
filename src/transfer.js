/**
 * Copies or moves editors between presets, keeping their order and settings.
 * An id already used in the target gets a new one, because ids must be unique within a preset.
 * Returns the editors added to the target.
 */
export function transferEditors(source, target, ids, { move = false, newId }) {
    if (source === target) return [];
    const picked = source.editors.filter(e => ids.has(e.id));
    const used = new Set(target.editors.map(e => e.id));
    const added = picked.map(e => {
        const copy = structuredClone(e);
        if (used.has(copy.id)) copy.id = newId();
        used.add(copy.id);
        return copy;
    });
    target.editors.push(...added);
    if (move) source.editors = source.editors.filter(e => !ids.has(e.id));
    return added;
}
