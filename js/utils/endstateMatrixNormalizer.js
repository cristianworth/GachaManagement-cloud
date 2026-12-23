const ALLOWED_TIMEZONE_OFFSETS = Object.freeze({
    UTC: 0,
    Z: 0,
    '+00:00': 0,
    'UTC+8': 8 * 60,
    '+08:00': 8 * 60,
    'UTC-5': -5 * 60,
    '-05:00': -5 * 60,
});

const NAIVE_DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/;
const EXPLICIT_OFFSET_DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})$/;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function assertValidCalendarFields(year, month, day, hour, minute, second, fieldName, rawInput) {
    // Four-digit calendar inputs support years 0100–9999; Date.UTC remaps 0000–0099.
    if (year < 100) {
        throw new RangeError(`Unsupported year in ${fieldName}: "${rawInput}" (minimum 0100)`);
    }
    // Validate calendar fields against UTC rollover (e.g. Feb 30 or month 13).
    const probe = new Date(Date.UTC(year, month - 1, day, hour, minute, second, 0));
    if (
        probe.getUTCFullYear() !== year
        || probe.getUTCMonth() !== month - 1
        || probe.getUTCDate() !== day
        || probe.getUTCHours() !== hour
        || probe.getUTCMinutes() !== minute
        || probe.getUTCSeconds() !== second
    ) {
        throw new RangeError(`Impossible calendar date/time in ${fieldName}: "${rawInput}"`);
    }
    return probe;
}

/**
 * Resolves a fixed timezone base to its offset in minutes.
 * Rejects DST-aware zones (such as America/New_York) and machine-local timezones
 * so Endstate Matrix anchors remain deterministic across environments.
 */
export function resolveFixedTimezoneOffsetMinutes(timezoneBase) {
    if (typeof timezoneBase !== 'string') {
        throw new TypeError('timezone_base must be a non-empty string');
    }
    const normalized = timezoneBase.trim();
    if (!Object.prototype.hasOwnProperty.call(ALLOWED_TIMEZONE_OFFSETS, normalized)) {
        throw new RangeError(
            `Unsupported or ambiguous timezone_base "${timezoneBase}". Expected UTC+8, UTC-5, or UTC.`,
        );
    }
    return ALLOWED_TIMEZONE_OFFSETS[normalized];
}

/**
 * Converts a naive datetime string in a verified fixed timezone base (UTC+8 or UTC-5)
 * or an explicit-offset ISO timestamp into a canonical UTC ISO-8601 string.
 */
export function normalizeAnchorToUtc(anchorInput, timezoneBase = null) {
    if (typeof anchorInput !== 'string' || !anchorInput.trim()) {
        throw new TypeError('anchor_at must be a non-empty string');
    }
    const raw = anchorInput.trim();

    const explicitMatch = EXPLICIT_OFFSET_DATETIME_RE.exec(raw);
    if (explicitMatch) {
        assertValidCalendarFields(
            Number(explicitMatch[1]),
            Number(explicitMatch[2]),
            Number(explicitMatch[3]),
            Number(explicitMatch[4]),
            Number(explicitMatch[5]),
            Number(explicitMatch[6] ?? '0'),
            'anchor_at',
            anchorInput,
        );
        const parsed = new Date(raw);
        if (Number.isNaN(parsed.getTime())) {
            throw new RangeError(`Invalid anchor_at timestamp: "${anchorInput}"`);
        }
        return parsed.toISOString();
    }

    const naiveMatch = NAIVE_DATETIME_RE.exec(raw);
    if (!naiveMatch) {
        throw new RangeError(`Invalid anchor_at format: "${anchorInput}"`);
    }
    if (!timezoneBase) {
        throw new RangeError('timezone_base is required when anchor_at has no explicit UTC offset');
    }

    const offsetMinutes = resolveFixedTimezoneOffsetMinutes(timezoneBase);
    const probe = assertValidCalendarFields(
        Number(naiveMatch[1]),
        Number(naiveMatch[2]),
        Number(naiveMatch[3]),
        Number(naiveMatch[4]),
        Number(naiveMatch[5]),
        Number(naiveMatch[6] ?? '0'),
        'anchor_at',
        anchorInput,
    );

    const utcMs = probe.getTime() - offsetMinutes * 60_000;
    return new Date(utcMs).toISOString();
}

/**
 * Validates and normalizes provenance metadata for a confirmed Endstate Matrix phase.
 */
export function normalizeProvenance(provenance) {
    if (!provenance || typeof provenance !== 'object' || Array.isArray(provenance)) {
        throw new TypeError('provenance must be an object');
    }

    const sourceUrl = typeof provenance.source_url === 'string' ? provenance.source_url.trim() : '';
    if (!sourceUrl) {
        throw new TypeError('provenance.source_url must be a non-empty string');
    }
    let parsedUrl;
    try {
        parsedUrl = new URL(sourceUrl);
    } catch {
        throw new RangeError(`provenance.source_url must be a valid URL: "${sourceUrl}"`);
    }
    if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
        throw new RangeError(`provenance.source_url must use http(s): "${sourceUrl}"`);
    }

    const timezoneBase = typeof provenance.timezone_base === 'string' ? provenance.timezone_base.trim() : '';
    resolveFixedTimezoneOffsetMinutes(timezoneBase);

    const verifiedAt = typeof provenance.verified_at === 'string' ? provenance.verified_at.trim() : '';
    const isoDateMatch = ISO_DATE_RE.exec(verifiedAt);
    const isoDatetimeMatch = EXPLICIT_OFFSET_DATETIME_RE.exec(verifiedAt);
    if (isoDateMatch) {
        assertValidCalendarFields(
            Number(isoDateMatch[1]),
            Number(isoDateMatch[2]),
            Number(isoDateMatch[3]),
            0,
            0,
            0,
            'provenance.verified_at',
            verifiedAt,
        );
    } else if (isoDatetimeMatch) {
        assertValidCalendarFields(
            Number(isoDatetimeMatch[1]),
            Number(isoDatetimeMatch[2]),
            Number(isoDatetimeMatch[3]),
            Number(isoDatetimeMatch[4]),
            Number(isoDatetimeMatch[5]),
            Number(isoDatetimeMatch[6] ?? '0'),
            'provenance.verified_at',
            verifiedAt,
        );
        if (Number.isNaN(new Date(verifiedAt).getTime())) {
            throw new RangeError(`provenance.verified_at must be a valid ISO date or timestamp: "${verifiedAt}"`);
        }
    } else {
        throw new RangeError(`provenance.verified_at must be a valid ISO date or timestamp: "${verifiedAt}"`);
    }

    return {
        source_url: sourceUrl,
        timezone_base: timezoneBase,
        verified_at: verifiedAt,
    };
}

/**
 * Normalizes a single confirmed Endstate Matrix phase entry into the canonical
 * catalogue contract (refresh_type = 0, repeat_days = null, phase-scoped shared_key).
 */
export function normalizeEndstateMatrixEntry(entry) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        throw new TypeError('Endstate Matrix entry must be an object');
    }

    const calendarKey = typeof entry.calendar_key === 'string' ? entry.calendar_key.trim() : '';
    if (!calendarKey) {
        throw new TypeError('calendar_key must be a non-empty string');
    }

    if (entry.refresh_type !== undefined && entry.refresh_type !== 0) {
        throw new RangeError('Endstate Matrix must have refresh_type = 0 (no fixed recurrence)');
    }
    if (entry.repeat_days !== undefined && entry.repeat_days !== null) {
        throw new RangeError('Endstate Matrix must have repeat_days = null (no 42-day extrapolation)');
    }

    const provenance = normalizeProvenance(entry.provenance);
    const anchorAt = normalizeAnchorToUtc(entry.anchor_at, provenance.timezone_base);

    return {
        abbreviation: 'WuWa',
        definition_key: 'endstate-matrix',
        description: 'Endstate Matrix',
        kind: 'endgame',
        refresh_type: 0,
        repeat_days: null,
        month_day: null,
        calendar_key: calendarKey,
        anchor_at: anchorAt,
        shared_key: `endgame:WuWa:endstate-matrix:${calendarKey}`,
        provenance,
    };
}

/**
 * Normalizes and validates a collection of Endstate Matrix phase entries,
 * rejecting duplicate calendar_key values and sorting deterministically.
 */
export function normalizeEndstateMatrixEntries(entries) {
    if (!Array.isArray(entries)) {
        throw new TypeError('entries must be an array');
    }

    const seenKeys = new Set();
    const normalized = entries.map(entry => {
        const item = normalizeEndstateMatrixEntry(entry);
        if (seenKeys.has(item.calendar_key)) {
            throw new RangeError(`Duplicate calendar_key "${item.calendar_key}"`);
        }
        seenKeys.add(item.calendar_key);
        return item;
    });

    normalized.sort((a, b) => {
        if (a.anchor_at !== b.anchor_at) {
            return a.anchor_at < b.anchor_at ? -1 : 1;
        }
        return a.calendar_key.localeCompare(b.calendar_key);
    });

    return normalized;
}

function normalizeNowToUtc(now) {
    if (now === null || now === undefined) {
        throw new TypeError('now must be a valid Date, timestamp, or ISO string');
    }
    if (typeof now === 'string') {
        return normalizeAnchorToUtc(now, 'UTC');
    }
    if (now instanceof Date || typeof now === 'number') {
        if (typeof now === 'number' && !Number.isFinite(now)) {
            throw new RangeError(`Invalid now timestamp: "${now}"`);
        }
        const parsed = new Date(now);
        if (Number.isNaN(parsed.getTime())) {
            throw new RangeError('Invalid now Date');
        }
        return parsed.toISOString();
    }
    throw new TypeError('now must be a valid Date, timestamp, or ISO string');
}

/**
 * Compares the active catalogued phase against an auxiliary discovery payload
 * (such as ww-en-US.json) to flag expired phases or version divergence for human review.
 * Never auto-promotes or invents a new anchor_at.
 */
export function detectEndstateMatrixDivergence({ activeEntry, discoveryPayload, now }) {
    const nowIso = normalizeNowToUtc(now);
    const normalizedActive = activeEntry ? normalizeEndstateMatrixEntry(activeEntry) : null;
    const isExpired = !normalizedActive || normalizedActive.anchor_at <= nowIso;

    const discoveredVersion = typeof discoveryPayload?.version === 'string'
        ? discoveryPayload.version.trim()
        : '';
    const versionMismatch = Boolean(
        discoveredVersion
        && normalizedActive
        && discoveredVersion !== normalizedActive.calendar_key,
    );

    return {
        needs_review: isExpired || versionMismatch,
        is_expired: isExpired,
        version_mismatch: versionMismatch,
        active_calendar_key: normalizedActive?.calendar_key ?? null,
        discovered_version: discoveredVersion || null,
    };
}
