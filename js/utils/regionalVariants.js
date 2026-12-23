export const DEFAULT_LOCALE = 'en-US';
export const DEFAULT_STATUS = 'active';
export const VALID_CATALOG_STATUSES = Object.freeze(['active', 'planned', 'disabled']);
export const DEFAULT_STAMINA_LABEL = 'Resina';

/**
 * Validates that a value is a strict HTTPS URL without credentials or whitespace.
 * @param {unknown} value
 * @returns {boolean}
 */
export function isStrictHttpsUrl(value) {
    if (typeof value !== 'string' || !value || /\s/.test(value)) {
        return false;
    }
    try {
        const url = new URL(value);
        return url.protocol === 'https:' && Boolean(url.hostname) && !url.username && !url.password;
    } catch {
        return false;
    }
}

/**
 * Normalizes an API locale string, falling back to DEFAULT_LOCALE.
 * @param {unknown} locale
 * @returns {string}
 */
export function normalizeLocale(locale) {
    if (typeof locale !== 'string') {
        return DEFAULT_LOCALE;
    }
    const trimmed = locale.trim();
    return trimmed || DEFAULT_LOCALE;
}

/**
 * Builds the StarRailAssistant activity URL for a given apiKey and locale.
 * @param {unknown} apiKey
 * @param {unknown} [locale]
 * @returns {string | null}
 */
export function buildActivityUrl(apiKey, locale = DEFAULT_LOCALE) {
    if (typeof apiKey !== 'string') {
        return null;
    }
    const trimmedKey = apiKey.trim();
    if (!trimmedKey || /[\s/?#]/.test(trimmedKey)) {
        return null;
    }
    const normalizedLocale = normalizeLocale(locale);
    if (/[\s/?#]/.test(normalizedLocale)) {
        return null;
    }
    const candidate = `https://starrailassistant.top/api/v1/activity/${trimmedKey}-${normalizedLocale}.json`;
    return isStrictHttpsUrl(candidate) ? candidate : null;
}

/**
 * Converts minutes-per-unit regeneration into stamina-per-minute.
 * @param {number | null | undefined} minutesPerUnit
 * @returns {number | null}
 */
export function minutesPerUnitToStaminaPerMinute(minutesPerUnit) {
    if (minutesPerUnit === null || minutesPerUnit === undefined) {
        return null;
    }
    if (!Number.isFinite(minutesPerUnit) || minutesPerUnit <= 0) {
        throw new RangeError('minutesPerUnit must be a positive finite number');
    }
    return 1 / minutesPerUnit;
}

/**
 * Converts stamina-per-minute regeneration into minutes-per-unit.
 * @param {number | null | undefined} staminaPerMinute
 * @returns {number | null}
 */
export function staminaPerMinuteToMinutesPerUnit(staminaPerMinute) {
    if (staminaPerMinute === null || staminaPerMinute === undefined) {
        return null;
    }
    if (!Number.isFinite(staminaPerMinute) || staminaPerMinute <= 0) {
        throw new RangeError('staminaPerMinute must be a positive finite number');
    }
    return 1 / staminaPerMinute;
}

function normalizePositiveFinite(value, fieldName) {
    if (value === null || value === undefined) {
        return null;
    }
    if (!Number.isFinite(value) || value <= 0) {
        throw new RangeError(`${fieldName} must be a positive finite number`);
    }
    return value;
}

/**
 * Normalizes `capabilities.stamina` with consistent `minutesPerUnit` and `staminaPerMinute`.
 * Preserves backward compatibility when `capabilities.stamina` is omitted.
 * @param {object | undefined} capabilities
 * @param {{ capStamina?: number | null, staminaPerMinute?: number | null }} [legacy]
 * @param {{ requireComplete?: boolean }} [options]
 * @returns {{ enabled: boolean, cap: number | null, minutesPerUnit: number | null, staminaPerMinute: number | null, label: string }}
 */
export function normalizeStaminaCapability(capabilities, legacy = {}, options = {}) {
    const raw = capabilities?.stamina;
    const enabled = raw?.enabled !== false;
    const label = typeof raw?.label === 'string' && raw.label.trim()
        ? raw.label.trim()
        : DEFAULT_STAMINA_LABEL;

    if (!enabled) {
        return {
            enabled: false,
            cap: null,
            minutesPerUnit: null,
            staminaPerMinute: null,
            label,
        };
    }

    const cap = normalizePositiveFinite(raw?.cap ?? legacy.capStamina ?? null, 'cap');
    const rawMinutesPerUnit = raw?.minutesPerUnit ?? null;
    const explicitStaminaPerMinute = raw?.staminaPerMinute ?? null;
    const legacyStaminaPerMinute = legacy.staminaPerMinute ?? null;

    let minutesPerUnit = null;
    let staminaPerMinute = null;

    if (rawMinutesPerUnit !== null && rawMinutesPerUnit !== undefined) {
        minutesPerUnit = normalizePositiveFinite(rawMinutesPerUnit, 'minutesPerUnit');
        staminaPerMinute = minutesPerUnitToStaminaPerMinute(minutesPerUnit);

        if (explicitStaminaPerMinute !== null && explicitStaminaPerMinute !== undefined) {
            const normalizedExplicitRate = normalizePositiveFinite(explicitStaminaPerMinute, 'staminaPerMinute');
            if (Math.abs(minutesPerUnit * normalizedExplicitRate - 1) > 1e-9) {
                throw new RangeError('Conflicting minutesPerUnit and staminaPerMinute values');
            }
        }
    } else {
        const rawStaminaPerMinute = explicitStaminaPerMinute ?? legacyStaminaPerMinute;
        if (rawStaminaPerMinute !== null && rawStaminaPerMinute !== undefined) {
            staminaPerMinute = normalizePositiveFinite(rawStaminaPerMinute, 'staminaPerMinute');
            minutesPerUnit = staminaPerMinuteToMinutesPerUnit(staminaPerMinute);
        }
    }

    const requireComplete = Boolean(options?.requireComplete) || raw != null;
    if (requireComplete && (cap === null || minutesPerUnit === null)) {
        throw new RangeError('Enabled stamina capability requires positive finite cap and regeneration rate');
    }

    return {
        enabled: true,
        cap,
        minutesPerUnit,
        staminaPerMinute,
        label,
    };
}

/**
 * Normalizes a catalog entry's regional variant metadata without mutating the input.
 * @param {object} entry
 * @returns {object}
 */
export function normalizeCatalogVariant(entry) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        throw new TypeError('Catalog entry must be an object');
    }

    const status = entry.status ?? DEFAULT_STATUS;
    if (!VALID_CATALOG_STATUSES.includes(status)) {
        throw new RangeError(`Unsupported catalog status: ${status}`);
    }

    const locale = normalizeLocale(entry.locale);
    let url = null;
    if (entry.url !== undefined && entry.url !== null) {
        if (!isStrictHttpsUrl(entry.url)) {
            throw new RangeError('Catalog entry url must be a strict HTTPS URL');
        }
        url = entry.url;
    } else {
        url = buildActivityUrl(entry.apiKey, locale);
        if (entry.apiKey != null && !url) {
            throw new RangeError('Catalog entry apiKey must produce a valid strict HTTPS URL');
        }
    }

    if (status === 'active' && !isStrictHttpsUrl(url)) {
        throw new RangeError('Active catalog entries require a valid strict HTTPS url or apiKey');
    }

    const referenceUrl = entry.referenceUrl ?? null;
    if (referenceUrl !== null && !isStrictHttpsUrl(referenceUrl)) {
        throw new RangeError('Catalog entry referenceUrl must be a strict HTTPS URL');
    }

    return {
        ...entry,
        status,
        locale,
        url,
        cleanupExpired: entry.cleanupExpired ?? true,
        region: entry.region ?? null,
        serverOffset: entry.serverOffset ?? null,
        dailyReset: entry.dailyReset ?? null,
        timePolicy: entry.timePolicy ?? null,
        referenceUrl,
        capabilities: {
            ...(entry.capabilities ?? {}),
            stamina: normalizeStaminaCapability(entry.capabilities, entry),
        },
    };
}

/**
 * Returns true when a catalog entry is active.
 * @param {object} entry
 * @returns {boolean}
 */
export function isActiveCatalogVariant(entry) {
    return normalizeCatalogVariant(entry).status === 'active';
}
