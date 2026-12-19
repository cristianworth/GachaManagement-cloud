import test from 'node:test';
import assert from 'node:assert/strict';
import { EVENT_GAME_CATALOG, EVENT_GAMES, getEventGame } from '../js/events/eventGames.js';
import { normalizeStarRailAssistantActivities as normalize } from '../js/events/starRailAssistant.js';
import { assignEditionKeys, candidateFromActivity, discoverEventCandidates } from '../js/events/eventCatalogue.js';
import { resolveWuwaTimes } from '../js/events/wuwa.js';
import { resolveNteTimes } from '../js/events/nte.js';
import { reconcileCandidate, syncGameEvents } from '../scripts/eventSync.js';
import { createTestDatabase } from './helpers/testDatabase.mjs';
import { mockDatabaseFetch } from './helpers/databaseFetch.mjs';

const now = Date.parse('2026-10-03T12:00:00Z');

test('all active event sources target en-US exclusively without implicit zh-CN fallback', async t => {
    assert.equal(EVENT_GAME_CATALOG.length, 5);
    for (const game of EVENT_GAMES) {
        await t.test(game.key, async sub => {
            assert.match(game.url, /-en-US\.json$/);
            assert.doesNotMatch(game.url, /zh-CN|zh_CN/);

            const fetchedUrls = [];
            sub.mock.method(globalThis, 'fetch', async input => {
                fetchedUrls.push(String(input));
                return new Response('Upstream gap', { status: 503 });
            });

            await assert.rejects(syncGameEvents(game, { now }), err => err instanceof Error && err.message.length > 0);
            assert.deepEqual(fetchedUrls, [game.url]);
        });
    }
});

test('reproducible en-US gap (missing, impossible, or reversed endTime) routes to manual review instead of guessing', () => {
    for (const endTime of [undefined, null, '', '2026-02-30T03:59:59']) {
        const { events } = normalize({
            activities: [{ name: 'EN Gap Event', startTime: '2026-10-02T04:00:00', endTime }],
        }, now);
        assert.equal(events.length, 1);
        assert.equal(events[0].proposedEndAt, null);
        assert.equal(typeof events[0].reviewReason, 'string');
        assert.ok(events[0].reviewReason.length > 0);
    }

    const { events: reversed } = normalize({
        activities: [{ name: 'EN Reversed Event', startTime: '2026-10-20T04:00:00', endTime: '2026-10-10T03:59:59' }],
    }, now);
    assert.equal(reversed.length, 1);
    assert.equal(reversed[0].proposedEndAt, reversed[0].sourceEndAt);
    assert.equal(reversed[0].proposedEndAt, '2026-10-09T19:59:59.000Z');
    assert.equal(typeof reversed[0].reviewReason, 'string');
    assert.ok(reversed[0].reviewReason.length > 0);

    for (const [key, resolveTimes] of [['wuwa', resolveWuwaTimes], ['nte', resolveNteTimes]]) {
        const { events: strictReversed } = normalize({
            activities: [{ name: 'Strict Reversed Event', startTime: '2026-10-20T04:00:00', endTime: '2026-10-10T03:59:59' }],
        }, now, { resolveTimes });
        assert.equal(strictReversed[0].proposedStartAt, null, `${key} must not propose start for reversed dates`);
        assert.equal(strictReversed[0].proposedEndAt, null, `${key} must not propose end for reversed dates`);
        assert.equal(typeof strictReversed[0].reviewReason, 'string');
        assert.ok(strictReversed[0].reviewReason.length > 0);
    }
});

test('missing startTime with valid endTime keeps end-based key and raw Asia end for default policy, and routes WuWa/NTE to review', () => {
    const genshin = getEventGame('genshin');
    const { candidates } = discoverEventCandidates({
        activities: [{ name: 'End Only Event', startTime: '', endTime: '2026-10-20T03:59:59' }],
    }, genshin, now);
    assert.equal(candidates[0].external_id, 'end only event::2026-10-19T19:59:59.000Z');
    assert.equal(candidates[0].proposed_end_at, candidates[0].source_end_at);
    assert.equal(candidates[0].proposed_end_at, '2026-10-19T19:59:59.000Z');
    assert.equal(typeof candidates[0].review_reason, 'string');
    assert.ok(candidates[0].review_reason.length > 0);

    for (const [key, resolveTimes] of [['wuwa', resolveWuwaTimes], ['nte', resolveNteTimes]]) {
        const { events } = normalize({
            activities: [{ name: 'End Only Strict', startTime: '', endTime: '2026-10-20T03:59:59' }],
        }, now, { resolveTimes });
        assert.equal(events[0].proposedStartAt, null, `${key} must not propose start without valid range`);
        assert.equal(events[0].proposedEndAt, null, `${key} must route missing start to review`);
        assert.equal(typeof events[0].reviewReason, 'string');
        assert.ok(events[0].reviewReason.length > 0);
    }
});

test('edition identity never matches distinct names by identical dates or list position', () => {
    const game = getEventGame('genshin');
    const enCandidate = candidateFromActivity({
        name: 'English Event Title',
        sourceStartAt: '2026-09-23T03:00:00.000Z',
        proposedStartAt: '2026-09-23T03:00:00.000Z',
        sourceEndAt: '2026-11-03T06:59:59.000Z',
        proposedEndAt: '2026-11-03T06:59:59.000Z',
        reviewReason: null,
    }, game, 1);

    const zhExisting = {
        ...enCandidate,
        id: 10,
        name: '中文活动标题',
        external_id: '中文活动标题::2026-09-23T03:00:00.000Z',
        status: 'approved',
    };

    const assigned = assignEditionKeys([{ ...enCandidate }], [zhExisting]);
    assert.equal(assigned[0].external_id, enCandidate.external_id);
    assert.notEqual(assigned[0].external_id, zhExisting.external_id);
});

test('assignEditionKeys preserves edition continuity only when source is unchanged', () => {
    const game = getEventGame('genshin');
    const existing = {
        ...candidateFromActivity({
            name: 'Continuity Event',
            sourceStartAt: '2026-10-01T09:00:00.000Z',
            proposedStartAt: '2026-10-01T09:00:00.000Z',
            sourceEndAt: '2026-10-15T08:59:59.000Z',
            proposedEndAt: '2026-10-15T08:59:59.000Z',
            reviewReason: null,
        }, game, 1),
        id: 21,
        status: 'approved',
    };

    const sameSourceCandidate = candidateFromActivity({
        name: 'Continuity Event',
        sourceStartAt: '2026-10-02T09:00:00.000Z',
        proposedStartAt: '2026-10-02T09:00:00.000Z',
        sourceEndAt: '2026-10-16T08:59:59.000Z',
        proposedEndAt: '2026-10-16T08:59:59.000Z',
        reviewReason: null,
    }, game, 1);
    const originalNewKey = sameSourceCandidate.external_id;
    assert.notEqual(originalNewKey, existing.external_id);

    assignEditionKeys([sameSourceCandidate], [existing]);
    assert.equal(sameSourceCandidate.external_id, existing.external_id);

    const changedSourceCandidate = candidateFromActivity({
        name: 'Continuity Event',
        sourceStartAt: '2026-10-02T09:00:00.000Z',
        proposedStartAt: '2026-10-02T09:00:00.000Z',
        sourceEndAt: '2026-10-16T08:59:59.000Z',
        proposedEndAt: '2026-10-16T08:59:59.000Z',
        reviewReason: null,
    }, { ...game, source: `${game.source}-zh-cn` }, 1);

    assignEditionKeys([changedSourceCandidate], [existing]);
    assert.equal(changedSourceCandidate.external_id, originalNewKey);
    assert.notEqual(changedSourceCandidate.external_id, existing.external_id);
});

test('ambiguous timestamps and unverified WuWa/NTE editions carry review reasons or block auto-import', () => {
    const { events: giEvents } = normalize({
        activities: [{ name: 'Non-reset Deadline', startTime: '2026-10-01T10:00:00', endTime: '2026-10-20T14:59:59' }],
    }, now);
    assert.equal(giEvents[0].proposedEndAt, giEvents[0].sourceEndAt);
    assert.equal(giEvents[0].proposedEndAt, '2026-10-20T06:59:59.000Z');
    assert.equal(typeof giEvents[0].reviewReason, 'string');
    assert.ok(giEvents[0].reviewReason.length > 0);

    const { events: wuwaUnknown } = normalize({
        activities: [{ name: 'Unconfirmed WuWa Edition', startTime: '2026-10-01T11:00:00', endTime: '2026-10-20T03:59:59' }],
    }, now, { resolveTimes: resolveWuwaTimes });
    assert.equal(wuwaUnknown[0].proposedStartAt, null);
    assert.equal(wuwaUnknown[0].proposedEndAt, null);
    assert.equal(typeof wuwaUnknown[0].reviewReason, 'string');
    assert.ok(wuwaUnknown[0].reviewReason.length > 0);

    const { events: nteUnknown } = normalize({
        activities: [{ name: 'Unconfirmed NTE Edition', startTime: '2026-10-01T11:00:00', endTime: '2026-10-20T05:59:59' }],
    }, now, { resolveTimes: resolveNteTimes });
    assert.equal(nteUnknown[0].proposedStartAt, null);
    assert.equal(nteUnknown[0].proposedEndAt, null);
    assert.equal(typeof nteUnknown[0].reviewReason, 'string');
    assert.ok(nteUnknown[0].reviewReason.length > 0);
});

test('reconcileCandidate preserves existing approval and ignore decisions', () => {
    const base = {
        source: 'starrailassistant-hsr',
        external_id: 'test-event::2026-10-01T09:00:00.000Z',
        game_id: 2,
        name: 'Test Event',
        type_name: null,
        source_start_at: '2026-10-01T09:00:00.000Z',
        proposed_start_at: '2026-10-01T09:00:00.000Z',
        source_end_at: '2026-10-20T08:59:59.000Z',
        proposed_end_at: '2026-10-20T08:59:59.000Z',
        cover_url: null,
        review_reason: null,
    };

    const ignored = reconcileCandidate({ ...base, status: 'ignored', is_active: true }, base, '2026-10-03T12:00:00Z');
    assert.equal(ignored.status, 'ignored');

    const approved = reconcileCandidate(
        { ...base, status: 'approved', is_active: true },
        { ...base, proposed_end_at: null, review_reason: 'Data final ausente/inválida na fonte; informe o prazo manualmente.' },
        '2026-10-03T12:00:00Z',
    );
    assert.equal(approved.status, 'approved');
    assert.equal(approved.proposed_end_at, null);
});

test('PostgreSQL sync preserves manual deadlines when en-US later has a gap and routes new gaps to review', async t => {
    t.mock.timers.enable({ apis: ['Date'], now });
    const db = await createTestDatabase();
    t.after(() => db.close());
    t.mock.method(console, 'log', () => {});

    const game = getEventGame('genshin');
    let feed = {
        activities: [
            { name: 'Manual Protected Event', startTime: '2026-10-01T04:00:00', endTime: '2026-10-20T03:59:59' },
            { name: 'Gap In Source', startTime: '2026-10-01T04:00:00', endTime: '' },
        ],
    };
    mockDatabaseFetch(t, db, game, () => feed);

    const first = await syncGameEvents(game, { now });
    assert.equal(first.tasks.imported, 1);
    assert.equal(first.tasks.review, 1);

    const manualCandidate = (await db.query("select * from public.event_candidates where name = 'Manual Protected Event'")).rows[0];
    await db.query("update public.tasks set expiration_date = '2026-10-25T12:00:00Z' where id = $1", [manualCandidate.task_id]);

    feed = {
        activities: [
            { name: 'Manual Protected Event', startTime: '2026-10-01T04:00:00', endTime: '' },
            { name: 'Gap In Source', startTime: '2026-10-01T04:00:00', endTime: '' },
        ],
    };

    const second = await syncGameEvents(game, { now });
    assert.equal(second.tasks.manual, 1);
    assert.equal(second.tasks.review, 1);

    const taskRow = (await db.query('select expiration_date, event_deadline_manual from public.tasks where id = $1', [manualCandidate.task_id])).rows[0];
    assert.equal(taskRow.event_deadline_manual, true);
    assert.equal(taskRow.expiration_date.toISOString(), '2026-10-25T12:00:00.000Z');

    const gapCandidate = (await db.query("select status, task_id, review_reason from public.event_candidates where name = 'Gap In Source'")).rows[0];
    assert.equal(gapCandidate.status, 'pending');
    assert.equal(gapCandidate.task_id, null);
    assert.ok(gapCandidate.review_reason);
});
