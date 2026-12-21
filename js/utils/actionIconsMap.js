/**
 * Pure manifest and SVG builder for standardized action icons (Issue #9).
 * Designed for future UI adoption without side effects or external dependencies.
 */

export const ACTION_ICON_ATTRIBUTES = Object.freeze({
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': '1.8',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true'
});

export const ACTION_ICONS = Object.freeze({
    save: '<path d="M20 6 9 17l-5-5"/>',
    edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"/>',
    delete: '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/>',
    ignore: '<circle cx="12" cy="12" r="9"/><path d="m5.6 5.6 12.8 12.8"/>',
    refresh: '<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/>',
    back: '<path d="M19 12H5"/><path d="m12 19-7-7 7-7"/>',
    prev: '<path d="m15 18-6-6 6-6"/>',
    next: '<path d="m9 18 6-6-6-6"/>'
});

export const ACTION_ICON_ALIASES = Object.freeze({
    check: 'save',
    pencil: 'edit',
    trash: 'delete',
    ban: 'ignore',
    'arrow-left': 'back',
    'chevron-left': 'prev',
    'chevron-right': 'next'
});

/**
 * Resolves a canonical icon key or alias to a supported action icon key.
 * @param {string} name
 * @returns {string | null}
 */
export function resolveActionIconKey(name) {
    if (typeof name !== 'string') return null;
    const normalized = name.trim().toLowerCase();
    if (!normalized) return null;
    if (Object.hasOwn(ACTION_ICONS, normalized)) return normalized;
    if (Object.hasOwn(ACTION_ICON_ALIASES, normalized)) return ACTION_ICON_ALIASES[normalized];
    return null;
}

/**
 * Checks whether an action icon name or alias is registered.
 * @param {string} name
 * @returns {boolean}
 */
export function hasActionIcon(name) {
    return resolveActionIconKey(name) !== null;
}

/**
 * Returns an inline SVG string for the requested action icon, or null if unknown.
 * @param {string} name
 * @param {{ className?: string, size?: number }} [options]
 * @returns {string | null}
 */
export function getActionIconSvg(name, options = {}) {
    const key = resolveActionIconKey(name);
    if (!key) return null;

    const opts = options ?? {};
    const attrs = [];
    if (typeof opts.className === 'string' && opts.className.trim()) {
        const escapedClassName = opts.className.trim().replace(/"/g, '&quot;');
        attrs.push(`class="${escapedClassName}"`);
    }
    if (Number.isFinite(opts.size) && opts.size > 0) {
        const size = String(opts.size);
        attrs.push(`width="${size}"`, `height="${size}"`);
    }
    for (const [attr, value] of Object.entries(ACTION_ICON_ATTRIBUTES)) {
        attrs.push(`${attr}="${value}"`);
    }

    return `<svg ${attrs.join(' ')}>${ACTION_ICONS[key]}</svg>`;
}
