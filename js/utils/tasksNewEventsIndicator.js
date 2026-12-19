export const NEW_EVENT_WINDOW_MS = 72 * 60 * 60 * 1000;

const BLOCKED_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Converts a Date, finite epoch ms number, or ISO/date string into epoch ms.
 * Returns NaN for nullish, empty, non-finite, or unparseable values.
 */
export function toTimestampMs(value) {
    if (value == null) return Number.NaN;
    if (value instanceof Date) return value.getTime();
    if (typeof value === 'number') return Number.isFinite(value) ? value : Number.NaN;
    if (typeof value === 'string') {
        const trimmed = value.trim();
        if (!trimmed) return Number.NaN;
        return Date.parse(trimmed);
    }
    return Number.NaN;
}

/**
 * Normalizes a timestamp input into an ISO-8601 string, or null when invalid.
 */
export function toIsoTimestamp(value) {
    const ms = toTimestampMs(value);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/**
 * Evaluates whether a task should display the discrete "new event" indicator.
 * Mirrors the contract in docs/adr-tasks-new-events-indicator.md.
 */
export function isTaskNewEvent(task, now = Date.now(), { windowMs = NEW_EVENT_WINDOW_MS } = {}) {
    if (!task || typeof task !== 'object') return false;
    if (task.eventCandidateId == null || Boolean(task.isDone)) return false;
    if (task.eventSeenAt != null && !(typeof task.eventSeenAt === 'string' && task.eventSeenAt.trim() === '')) {
        return false;
    }

    const importedAtMs = toTimestampMs(task.firstImportedAt);
    const nowMs = toTimestampMs(now);
    if (!Number.isFinite(importedAtMs) || !Number.isFinite(nowMs)) return false;
    if (!Number.isFinite(windowMs) || windowMs <= 0) return false;

    const ageMs = nowMs - importedAtMs;
    return ageMs >= 0 && ageMs < windowMs;
}

/**
 * Pure state transition for syncing an event edition into a task record.
 * Preserves firstImportedAt and eventSeenAt across repeated syncs and updates.
 */
export function syncEditionTask(existingTask, incomingEdition, syncNow = Date.now()) {
    const syncIso = toIsoTimestamp(syncNow);
    if (!syncIso) {
        throw new Error('Invalid sync timestamp.');
    }
    if (!incomingEdition || typeof incomingEdition !== 'object' || !incomingEdition.externalId) {
        throw new Error('Invalid incoming edition.');
    }

    if (!existingTask || existingTask.externalId !== incomingEdition.externalId) {
        return {
            externalId: incomingEdition.externalId,
            eventCandidateId: incomingEdition.candidateId ?? null,
            description: incomingEdition.name ?? '',
            expirationDate: incomingEdition.expirationDate ?? null,
            coverUrl: incomingEdition.coverUrl ?? null,
            startAt: incomingEdition.startAt ?? null,
            eventDeadlineManual: false,
            isDone: false,
            firstImportedAt: syncIso,
            lastSeenAt: syncIso,
        };
    }

    const preservedFirstImport = toIsoTimestamp(existingTask.firstImportedAt) ?? syncIso;
    const incomingCover = typeof incomingEdition.coverUrl === 'string' && incomingEdition.coverUrl.trim()
        ? incomingEdition.coverUrl
        : existingTask.coverUrl;

    return {
        ...existingTask,
        description: incomingEdition.name ?? existingTask.description,
        expirationDate: existingTask.eventDeadlineManual
            ? existingTask.expirationDate
            : (incomingEdition.expirationDate ?? existingTask.expirationDate),
        coverUrl: incomingCover,
        startAt: incomingEdition.startAt !== undefined ? incomingEdition.startAt : existingTask.startAt,
        // Never overwrite the original first-import timestamp of the edition.
        firstImportedAt: preservedFirstImport,
        lastSeenAt: syncIso,
    };
}

function resolveTaskEventKey(task) {
    if (!task || typeof task !== 'object') return '';
    if (typeof task.externalId === 'string' && task.externalId.trim()) return task.externalId.trim();
    if (task.id != null && String(task.id).trim()) return String(task.id).trim();
    return '';
}

/**
 * Records an edition as seen for a specific profile without altering other profiles.
 * Preserves the original seen timestamp when already marked.
 */
export function markEventSeenForProfile(seenByProfile, profileId, task, seenAt = Date.now()) {
    if (!task || typeof task !== 'object') return null;
    if (!(seenByProfile instanceof Map)) {
        throw new Error('seenByProfile must be a Map.');
    }

    const normalizedProfile = typeof profileId === 'string' ? profileId.trim() : '';
    const eventKey = resolveTaskEventKey(task);
    const seenIso = toIsoTimestamp(seenAt);
    if (!normalizedProfile || BLOCKED_OBJECT_KEYS.has(normalizedProfile) || !eventKey || BLOCKED_OBJECT_KEYS.has(eventKey) || !seenIso) {
        return { ...task };
    }

    let profileMap = seenByProfile.get(normalizedProfile);
    if (!(profileMap instanceof Map)) {
        profileMap = new Map();
        seenByProfile.set(normalizedProfile, profileMap);
    }

    if (!profileMap.has(eventKey)) {
        profileMap.set(eventKey, seenIso);
    }

    return {
        ...task,
        eventSeenAt: profileMap.get(eventKey),
    };
}

/**
 * Safely serializes per-profile seen-event receipts to a JSON string.
 * Filters out invalid keys, prototype-pollution names, and invalid timestamps.
 */
export function serializeSeenEventsState(seenByProfile) {
    const out = {};
    if (!(seenByProfile instanceof Map)) {
        return JSON.stringify(out);
    }

    const profileIds = [...seenByProfile.keys()]
        .filter(key => typeof key === 'string' && key.trim() && !BLOCKED_OBJECT_KEYS.has(key.trim()))
        .sort();

    for (const rawProfileId of profileIds) {
        const profileId = rawProfileId.trim();
        const profileMap = seenByProfile.get(rawProfileId);
        if (!(profileMap instanceof Map)) continue;

        const entries = {};
        const eventKeys = [...profileMap.keys()]
            .filter(key => typeof key === 'string' && key.trim() && !BLOCKED_OBJECT_KEYS.has(key.trim()))
            .sort();

        for (const rawEventKey of eventKeys) {
            const eventKey = rawEventKey.trim();
            const iso = toIsoTimestamp(profileMap.get(rawEventKey));
            if (iso) {
                entries[eventKey] = iso;
            }
        }

        if (Object.keys(entries).length > 0) {
            out[profileId] = entries;
        }
    }

    return JSON.stringify(out);
}

/**
 * Safely deserializes a JSON string of per-profile seen-event receipts into a Map.
 * Never throws on malformed JSON or unexpected shapes.
 */
export function deserializeSeenEventsState(raw) {
    const state = new Map();
    if (typeof raw !== 'string' || !raw.trim()) return state;

    let parsed;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return state;
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return state;
    }

    for (const [rawProfileId, rawEvents] of Object.entries(parsed)) {
        const profileId = rawProfileId.trim();
        if (!profileId || BLOCKED_OBJECT_KEYS.has(profileId)) continue;
        if (!rawEvents || typeof rawEvents !== 'object' || Array.isArray(rawEvents)) continue;

        const profileMap = new Map();
        for (const [rawEventKey, rawSeenAt] of Object.entries(rawEvents)) {
            const eventKey = rawEventKey.trim();
            if (!eventKey || BLOCKED_OBJECT_KEYS.has(eventKey)) continue;
            const iso = toIsoTimestamp(rawSeenAt);
            if (iso) {
                profileMap.set(eventKey, iso);
            }
        }

        if (profileMap.size > 0) {
            state.set(profileId, profileMap);
        }
    }

    return state;
}
