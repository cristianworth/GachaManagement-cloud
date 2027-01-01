import test from 'node:test';
import assert from 'node:assert/strict';

const NEW_EVENT_WINDOW_MS = 72 * 60 * 60 * 1000;

function toTimestampMs(value) {
    if (value == null) return Number.NaN;
    if (value instanceof Date) return value.getTime();
    if (typeof value === 'number') return value;
    return Date.parse(value);
}

/**
 * Pure reference evaluator for the discrete "new event" indicator in Tasks.
 * Mirrors the specification in docs/adr-tasks-new-events-indicator.md.
 */
function isTaskNewEvent(task, now, { windowMs = NEW_EVENT_WINDOW_MS } = {}) {
    if (!task || task.eventCandidateId == null || task.isDone) return false;
    if (task.eventSeenAt != null) return false;

    const importedAtMs = toTimestampMs(task.firstImportedAt);
    const nowMs = toTimestampMs(now);
    if (!Number.isFinite(importedAtMs) || !Number.isFinite(nowMs)) return false;

    const ageMs = nowMs - importedAtMs;
    return ageMs >= 0 && ageMs < windowMs;
}

/**
 * Pure reference state transition for syncing an edition into a task record.
 * Preserves firstImportedAt across deadline/cover updates and repeated syncs.
 */
function syncEditionTask(existingTask, incomingEdition, syncNow) {
    const syncIso = new Date(toTimestampMs(syncNow)).toISOString();
    if (!existingTask || existingTask.externalId !== incomingEdition.externalId) {
        return {
            externalId: incomingEdition.externalId,
            eventCandidateId: incomingEdition.candidateId,
            description: incomingEdition.name,
            expirationDate: existingTask?.externalId === incomingEdition.externalId && existingTask.eventDeadlineManual
                ? existingTask.expirationDate
                : incomingEdition.expirationDate,
            coverUrl: incomingEdition.coverUrl ?? null,
            startAt: incomingEdition.startAt ?? null,
            eventDeadlineManual: false,
            isDone: false,
            firstImportedAt: syncIso,
            lastSeenAt: syncIso,
        };
    }

    return {
        ...existingTask,
        description: incomingEdition.name ?? existingTask.description,
        expirationDate: existingTask.eventDeadlineManual
            ? existingTask.expirationDate
            : (incomingEdition.expirationDate ?? existingTask.expirationDate),
        coverUrl: incomingEdition.coverUrl?.trim() ? incomingEdition.coverUrl : existingTask.coverUrl,
        startAt: incomingEdition.startAt !== undefined ? incomingEdition.startAt : existingTask.startAt,
        // Never overwrite the original first-import timestamp of the edition.
        firstImportedAt: existingTask.firstImportedAt ?? syncIso,
        lastSeenAt: syncIso,
    };
}

function markEventSeenForProfile(seenByProfile, profileId, task, seenAt) {
    const profileMap = seenByProfile.get(profileId) ?? new Map();
    if (!seenByProfile.has(profileId)) seenByProfile.set(profileId, profileMap);
    const seenIso = new Date(toTimestampMs(seenAt)).toISOString();
    if (!profileMap.has(task.externalId)) {
        profileMap.set(task.externalId, seenIso);
    }
    return {
        ...task,
        eventSeenAt: profileMap.get(task.externalId),
    };
}

test('preserves original firstImportedAt across repeated syncs and deadline or cover updates', () => {
    const t0 = Date.parse('2026-10-10T10:30:00Z');
    const editionV1 = {
        externalId: 'moonlit-path::2026-10-10T09:00:00Z',
        candidateId: 42,
        name: 'Moonlit Path',
        expirationDate: '2026-10-20T09:00:00Z',
        coverUrl: 'https://cdn.example/cover-v1.png',
        startAt: '2026-10-10T09:00:00Z',
    };

    const imported = syncEditionTask(null, editionV1, t0);
    assert.equal(imported.firstImportedAt, '2026-10-10T10:30:00.000Z');
    assert.equal(isTaskNewEvent(imported, t0), true);

    // Repeated sync 24h later with updated deadline and cover must keep original firstImportedAt.
    const t1 = t0 + 24 * 60 * 60 * 1000;
    const afterUpdate = syncEditionTask(imported, {
        ...editionV1,
        expirationDate: '2026-10-22T09:00:00Z',
        coverUrl: 'https://cdn.example/cover-v2.png',
    }, t1);

    assert.equal(afterUpdate.firstImportedAt, imported.firstImportedAt);
    assert.equal(afterUpdate.lastSeenAt, '2026-10-11T10:30:00.000Z');
    assert.equal(afterUpdate.expirationDate, '2026-10-22T09:00:00Z');
    assert.equal(afterUpdate.coverUrl, 'https://cdn.example/cover-v2.png');
    assert.equal(isTaskNewEvent(afterUpdate, t1), true);

    // Manual deadline edit preserves firstImportedAt across subsequent API syncs.
    const manuallyEdited = {
        ...afterUpdate,
        expirationDate: '2026-10-25T09:00:00Z',
        eventDeadlineManual: true,
    };
    const t2 = t0 + 48 * 60 * 60 * 1000;
    const afterManualSync = syncEditionTask(manuallyEdited, {
        ...editionV1,
        expirationDate: '2026-10-23T09:00:00Z',
        coverUrl: 'https://cdn.example/cover-v3.png',
    }, t2);

    assert.equal(afterManualSync.firstImportedAt, imported.firstImportedAt);
    assert.equal(afterManualSync.expirationDate, '2026-10-25T09:00:00Z');
    assert.equal(afterManualSync.coverUrl, 'https://cdn.example/cover-v3.png');
});

test('new edition of the same event gets a fresh firstImportedAt', () => {
    const t0 = Date.parse('2026-10-10T10:30:00Z');
    const firstEdition = syncEditionTask(null, {
        externalId: 'chord-cleansing::2026-10-10T09:00:00Z',
        candidateId: 10,
        name: 'Chord Cleansing',
        expirationDate: '2026-10-17T09:00:00Z',
        coverUrl: 'https://cdn.example/chord-1.png',
    }, t0);

    const tNextEdition = Date.parse('2026-11-05T10:30:00Z');
    const secondEdition = syncEditionTask(firstEdition, {
        externalId: 'chord-cleansing::2026-11-05T09:00:00Z',
        candidateId: 25,
        name: 'Chord Cleansing',
        expirationDate: '2026-11-12T09:00:00Z',
        coverUrl: 'https://cdn.example/chord-2.png',
    }, tNextEdition);

    assert.notEqual(secondEdition.firstImportedAt, firstEdition.firstImportedAt);
    assert.equal(secondEdition.firstImportedAt, '2026-11-05T10:30:00.000Z');
    assert.equal(isTaskNewEvent(secondEdition, tNextEdition), true);
});

test('expires indicator at the exact 72h visibility boundary and rejects non-event or completed tasks', () => {
    const importedAt = Date.parse('2026-10-10T10:30:00Z');
    const baseTask = {
        eventCandidateId: 99,
        firstImportedAt: new Date(importedAt).toISOString(),
        eventSeenAt: null,
        isDone: false,
    };

    assert.equal(isTaskNewEvent(baseTask, importedAt), true);
    assert.equal(isTaskNewEvent(baseTask, importedAt + NEW_EVENT_WINDOW_MS - 1), true);
    assert.equal(isTaskNewEvent(baseTask, importedAt + NEW_EVENT_WINDOW_MS), false);
    assert.equal(isTaskNewEvent(baseTask, importedAt + NEW_EVENT_WINDOW_MS + 60_000), false);

    // Clock skew before import instant must not show the indicator.
    assert.equal(isTaskNewEvent(baseTask, importedAt - 1), false);

    // Manual/weekly/endgame tasks without eventCandidateId or without firstImportedAt are excluded.
    assert.equal(isTaskNewEvent({ ...baseTask, eventCandidateId: null }, importedAt), false);
    assert.equal(isTaskNewEvent({ ...baseTask, firstImportedAt: null }, importedAt), false);

    // Completed tasks hide the indicator.
    assert.equal(isTaskNewEvent({ ...baseTask, isDone: true }, importedAt), false);
});

test('persists seen state per profile and keeps it hidden across deadline or cover updates', () => {
    const importedAt = Date.parse('2026-10-10T10:30:00Z');
    const task = syncEditionTask(null, {
        externalId: 'echo-erase::2026-10-10T09:00:00Z',
        candidateId: 7,
        name: 'Echo Erase',
        expirationDate: '2026-10-18T09:00:00Z',
        coverUrl: 'https://cdn.example/echo-1.png',
    }, importedAt);

    const seenByProfile = new Map();
    const cranSeenTask = markEventSeenForProfile(seenByProfile, 'cran', task, importedAt + 3600_000);
    const demoTask = { ...task, eventSeenAt: seenByProfile.get('demo')?.get(task.externalId) ?? null };

    assert.equal(isTaskNewEvent(cranSeenTask, importedAt + 7200_000), false);
    assert.equal(isTaskNewEvent(demoTask, importedAt + 7200_000), true);

    // Updating deadline and cover on the same edition must not clear seen state for cran.
    const updatedTask = syncEditionTask(cranSeenTask, {
        externalId: 'echo-erase::2026-10-10T09:00:00Z',
        candidateId: 7,
        name: 'Echo Erase',
        expirationDate: '2026-10-20T09:00:00Z',
        coverUrl: 'https://cdn.example/echo-2.png',
    }, importedAt + 10_800_000);

    assert.equal(updatedTask.eventSeenAt, cranSeenTask.eventSeenAt);
    assert.equal(isTaskNewEvent(updatedTask, importedAt + 10_800_000), false);
});

test('demo mode anchors firstImportedAt to visitor import instant rather than stale catalogue capturedAt', () => {
    const catalogueCapturedAt = Date.parse('2026-10-01T10:30:00Z');
    const visitorFirstVisit = Date.parse('2026-10-10T15:00:00Z');

    // In demo mode, catalogue.json may have been captured days earlier; first import in browser DB uses visitorFirstVisit.
    const demoImportedEvent = syncEditionTask(null, {
        externalId: 'demo-event::2026-10-01T09:00:00Z',
        candidateId: 101,
        name: 'Demo Event',
        expirationDate: '2026-10-25T09:00:00Z',
        coverUrl: 'img/demo-events/abc123.png',
        capturedAt: new Date(catalogueCapturedAt).toISOString(),
    }, visitorFirstVisit);

    assert.equal(demoImportedEvent.firstImportedAt, '2026-10-10T15:00:00.000Z');
    assert.equal(isTaskNewEvent(demoImportedEvent, visitorFirstVisit + 1000), true);
    assert.equal(isTaskNewEvent(demoImportedEvent, visitorFirstVisit + NEW_EVENT_WINDOW_MS), false);

    // Seeded non-event demo tasks have no eventCandidateId and never trigger the new-event badge.
    const seededManualTask = {
        eventCandidateId: null,
        firstImportedAt: new Date(visitorFirstVisit).toISOString(),
        eventSeenAt: null,
        isDone: false,
    };
    assert.equal(isTaskNewEvent(seededManualTask, visitorFirstVisit), false);
});
