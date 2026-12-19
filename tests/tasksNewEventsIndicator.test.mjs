import test from 'node:test';
import assert from 'node:assert/strict';
import {
    NEW_EVENT_WINDOW_MS,
    toTimestampMs,
    toIsoTimestamp,
    isTaskNewEvent,
    syncEditionTask,
    markEventSeenForProfile,
    serializeSeenEventsState,
    deserializeSeenEventsState,
} from '../js/utils/tasksNewEventsIndicator.js';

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

    // Re-marking the same edition for the same profile preserves the original seenAt timestamp.
    const cranSeenAgain = markEventSeenForProfile(seenByProfile, 'cran', cranSeenTask, importedAt + 7200_000);
    assert.equal(cranSeenAgain.eventSeenAt, cranSeenTask.eventSeenAt);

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

test('handles timestamp parsing, window edge cases, and invalid inputs safely', () => {
    const importedAt = Date.parse('2026-10-10T10:30:00Z');
    assert.equal(Number.isNaN(toTimestampMs(null)), true);
    assert.equal(Number.isNaN(toTimestampMs('   ')), true);
    assert.equal(Number.isNaN(toTimestampMs(Number.POSITIVE_INFINITY)), true);
    assert.equal(Number.isNaN(toTimestampMs({})), true);
    assert.equal(toIsoTimestamp('not-a-date'), null);
    assert.equal(toIsoTimestamp(new Date(importedAt)), '2026-10-10T10:30:00.000Z');

    const task = {
        eventCandidateId: 12,
        firstImportedAt: new Date(importedAt),
        eventSeenAt: '   ',
        isDone: false,
    };
    assert.equal(isTaskNewEvent(task, new Date(importedAt + 1000)), true);
    assert.equal(isTaskNewEvent(task, importedAt + 1000, { windowMs: 0 }), false);
    assert.equal(isTaskNewEvent(task, importedAt + 1000, { windowMs: -500 }), false);
    assert.equal(isTaskNewEvent(task, importedAt + 1000, { windowMs: Number.NaN }), false);
    assert.equal(isTaskNewEvent(null, importedAt), false);
    assert.equal(isTaskNewEvent(task, 'invalid-now'), false);

    assert.throws(() => syncEditionTask(null, { externalId: 'x' }, 'bad-date'), /Invalid sync timestamp/);
    assert.throws(() => syncEditionTask(null, null, importedAt), /Invalid incoming edition/);

    // Blank incoming coverUrl keeps existing coverUrl.
    const existing = syncEditionTask(null, {
        externalId: 'cover-keep::2026-10-10T09:00:00Z',
        candidateId: 5,
        name: 'Cover Keep',
        coverUrl: 'https://cdn.example/keep.png',
    }, importedAt);
    const updated = syncEditionTask(existing, {
        externalId: 'cover-keep::2026-10-10T09:00:00Z',
        candidateId: 5,
        name: 'Cover Keep',
        coverUrl: '   ',
    }, importedAt + 1000);
    assert.equal(updated.coverUrl, 'https://cdn.example/keep.png');
});

test('serializes and deserializes seen state safely while rejecting malformed or unsafe entries', () => {
    const t1 = '2026-10-10T12:00:00.000Z';
    const t2 = '2026-10-11T08:30:00.000Z';
    const seenByProfile = new Map();
    markEventSeenForProfile(seenByProfile, 'cran', { externalId: 'ev-a::1' }, t1);
    markEventSeenForProfile(seenByProfile, 'demo', { id: 88 }, t2);

    // Invalid profile/task inputs are ignored without mutating valid entries.
    const ignored = markEventSeenForProfile(seenByProfile, '  ', { externalId: 'ev-a::1' }, t1);
    assert.equal(ignored.eventSeenAt, undefined);
    assert.equal(markEventSeenForProfile(seenByProfile, 'cran', null, t1), null);

    const serialized = serializeSeenEventsState(seenByProfile);
    const restored = deserializeSeenEventsState(serialized);
    assert.equal(restored.get('cran')?.get('ev-a::1'), t1);
    assert.equal(restored.get('demo')?.get('88'), t2);

    // Malformed JSON and non-object roots return an empty Map without throwing.
    assert.equal(deserializeSeenEventsState('').size, 0);
    assert.equal(deserializeSeenEventsState('{corrupt').size, 0);
    assert.equal(deserializeSeenEventsState('null').size, 0);
    assert.equal(deserializeSeenEventsState('[]').size, 0);

    // Prototype-pollution keys and invalid timestamps are stripped during deserialization.
    const hostileJson = JSON.stringify({
        __proto__: { evil: t1 },
        constructor: { evil: t1 },
        cran: {
            __proto__: t1,
            prototype: t1,
            valid: '2026-10-12T00:00:00Z',
            badDate: 'not-a-timestamp',
            '': t1,
        },
        badProfileShape: ['not-an-object'],
    });
    const sanitized = deserializeSeenEventsState(hostileJson);
    assert.equal(sanitized.size, 1);
    assert.equal(sanitized.get('cran')?.size, 1);
    assert.equal(sanitized.get('cran')?.get('valid'), '2026-10-12T00:00:00.000Z');
});
