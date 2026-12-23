import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestDatabase } from './helpers/testDatabase.mjs';
import { createDomHarness, waitFor } from './helpers/domHarness.mjs';
import {
    detectEndstateMatrixDivergence,
    normalizeAnchorToUtc,
    normalizeEndstateMatrixEntries,
    normalizeEndstateMatrixEntry,
    normalizeProvenance,
} from '../js/utils/endstateMatrixNormalizer.js';

const ACTIVE_CLOCK = '2026-11-10T19:59:59.999Z';
const EXPIRED_CLOCK = '2026-11-10T20:00:00Z';
const LATER_CLOCK = '2026-12-20T00:00:00Z';

const rpc = async (db, name, args = []) => (await db.query(
    `select public.${name}(${args.map((_, index) => `$${index + 1}`).join(',')}) as result`,
    args,
)).rows[0].result;

const identity = (abbreviation, definition_key, calendar_key = '') => ({
    abbreviation,
    definition_key,
    calendar_key,
});

for (const migrated of [false, true]) {
    test(`Endstate Matrix SQL contract (${migrated ? 'upgrade' : 'fresh'})`, async t => {
        const db = await createTestDatabase({ migrated });
        t.after(() => db.close());
        await db.exec('set role anon');

        const games = (await db.query('select id, abbreviation from games')).rows;
        await rpc(db, 'set_profile_games', ['cran', games.map(game => game.id), false]);

        const scenario = (name, run) => t.test(name, async () => {
            await db.exec('begin');
            try {
                await run();
            } finally {
                await db.exec('rollback');
            }
        });

        await scenario('Catalogue defines Endstate Matrix without fixed recurrence or 42-day extrapolation', async () => {
            const catalogue = await rpc(db, 'task_batch_catalogue');
            const entry = catalogue.find(item => item.definition_key === 'endstate-matrix');

            assert.ok(entry, 'endstate-matrix must exist in task_batch_catalogue');
            assert.equal(entry.abbreviation, 'WuWa');
            assert.equal(entry.description, 'Endstate Matrix');
            assert.equal(entry.kind, 'endgame');
            assert.equal(entry.refresh_type, 0);
            assert.equal(entry.repeat_days, null);
            assert.equal(entry.month_day, null);
            assert.equal(entry.calendar_key, '3.7');
            assert.equal(new Date(entry.anchor_at).toISOString(), '2026-11-10T20:00:00.000Z');
        });

        await scenario('Active phase materializes once with phase-scoped shared_key and no recurrence', async () => {
            const first = await rpc(db, 'create_profile_task_batch', ['cran', null, ACTIVE_CLOCK]);
            assert.equal(first.created, 16);
            assert.equal(first.deferred ?? 0, 0);

            const tasks = await rpc(db, 'list_profile_tasks', ['cran']);
            const endstate = tasks.find(task => task.description === 'Endstate Matrix');
            assert.ok(endstate);
            assert.equal(endstate.refresh_type, 0);
            assert.equal(endstate.repeat_days, null);
            assert.equal(new Date(endstate.expiration_date).toISOString(), '2026-11-10T20:00:00.000Z');
            assert.equal(endstate.shared_key, 'endgame:WuWa:endstate-matrix:3.7');

            const repeat = await rpc(db, 'create_profile_task_batch', ['cran', null, ACTIVE_CLOCK]);
            assert.equal(repeat.created, 0);
            assert.equal(repeat.deferred ?? 0, 0);
        });

        await scenario('Expired phase reports unavailable, defers without inventing a cycle, and keeps other batch items automatic', async () => {
            for (const now of [EXPIRED_CLOCK, LATER_CLOCK]) {
                const offers = await rpc(db, 'list_profile_task_batch', ['cran', now]);
                const offer = offers.find(item => item.definition_key === 'endstate-matrix');
                assert.equal(offer.state, 'unavailable');
                assert.equal(offer.can_replace, false);
            }

            const batch = await rpc(db, 'create_profile_task_batch', ['cran', null, EXPIRED_CLOCK]);
            assert.equal(batch.created, 15);
            assert.equal(batch.deferred, 1);

            const tasks = await rpc(db, 'list_profile_tasks', ['cran']);
            assert.ok(!tasks.some(task => task.description === 'Endstate Matrix'));

            const markers = await db.query(
                "select count(*)::int as count from profile_task_batch_items where profile_id = 'cran' and definition_key = 'endstate-matrix'",
            );
            assert.equal(markers.rows[0].count, 0);
        });

        await scenario('Explicit selection defers expired phase and rejects unconfirmed future calendar keys', async () => {
            const result = await rpc(db, 'choose_profile_task_batch', [
                'cran',
                JSON.stringify([
                    identity('WuWa', 'endstate-matrix', '3.7'),
                    identity('WuWa', 'tower-of-adversity'),
                ]),
                EXPIRED_CLOCK,
            ]);
            assert.equal(result.created, 1);
            assert.equal(result.deferred, 1);

            const tasks = await rpc(db, 'list_profile_tasks', ['cran']);
            assert.ok(tasks.some(task => task.description === 'Tower of Adversity'));
            assert.ok(!tasks.some(task => task.description === 'Endstate Matrix'));

            await db.exec('savepoint unconfirmed_phase');
            await assert.rejects(
                rpc(db, 'choose_profile_task_batch', [
                    'cran',
                    JSON.stringify([identity('WuWa', 'endstate-matrix', '3.8')]),
                    EXPIRED_CLOCK,
                ]),
                /Seleção/,
            );
            await db.exec('rollback to savepoint unconfirmed_phase');
        });

        await scenario('Previously loaded Endstate Matrix keeps its state and blocks replacement once expired', async () => {
            await rpc(db, 'create_profile_task_batch', ['cran', null, ACTIVE_CLOCK]);
            const before = (await rpc(db, 'list_profile_tasks', ['cran']))
                .find(task => task.description === 'Endstate Matrix');
            await rpc(db, 'complete_profile_task', ['cran', before.id, true]);

            const expiredOffer = (await rpc(db, 'list_profile_task_batch', ['cran', EXPIRED_CLOCK]))
                .find(item => item.definition_key === 'endstate-matrix');
            assert.equal(expiredOffer.can_replace, false);

            await db.exec('savepoint expired_replace');
            await assert.rejects(
                rpc(db, 'choose_profile_task_batch', [
                    'cran',
                    JSON.stringify([{
                        ...identity('WuWa', 'endstate-matrix', '3.7'),
                        expected_task_id: expiredOffer.task_id,
                        expected_version: expiredOffer.task_version,
                    }]),
                    EXPIRED_CLOCK,
                    '00000000-0000-4000-8000-000000000001',
                ]),
                /calendário/,
            );
            await db.exec('rollback to savepoint expired_replace');

            const after = (await rpc(db, 'list_profile_tasks', ['cran']))
                .find(task => task.id === before.id);
            assert.equal(after.is_done, true);
            assert.equal(new Date(after.expiration_date).toISOString(), '2026-11-10T20:00:00.000Z');
        });
    });
}

test('Endstate Matrix UI contract reports pending calendar without prompting for dates', async t => {
    const { state, close } = createDomHarness();
    t.after(close);
    t.mock.method(console, 'log', () => {});
    t.mock.method(console, 'error', () => {});
    t.mock.method(globalThis, 'fetch', () => {
        throw new Error('Offline UI tests');
    });

    const ui = await import('../js/ui/taskUI.js');
    const el = id => document.getElementById(id);
    const settled = () => waitFor(() => el('loadingOverlay').hidden);

    state.games = [{ id: 88, abbreviation: 'WuWa', description: 'Wuthering Waves' }];
    state.rpcResults.list_profile_task_batch = [
        {
            abbreviation: 'WuWa',
            game_description: 'Wuthering Waves',
            definition_key: 'endstate-matrix',
            calendar_key: '3.7',
            description: 'Endstate Matrix',
            state: 'unavailable',
            can_replace: false,
        },
        {
            abbreviation: 'WuWa',
            game_description: 'Wuthering Waves',
            definition_key: 'tower-of-adversity',
            calendar_key: '',
            description: 'Tower of Adversity',
            state: 'never',
            can_replace: false,
        },
    ];
    state.rpcResults.create_profile_task_batch = {
        status: 'created',
        created: 15,
        preserved: 0,
        registered: 15,
        deferred: 1,
    };

    await ui.displayAllTasks();

    el('chooseTaskBatchBtn').click();
    await waitFor(() => el('taskBatchDialog').open);

    const checkboxes = [...el('taskBatchGroups').querySelectorAll('input[type="checkbox"]')];
    assert.equal(checkboxes.length, 2);
    assert.equal(checkboxes[0].disabled, true);
    assert.equal(checkboxes[0].checked, false);
    assert.equal(checkboxes[1].disabled, false);
    assert.equal(checkboxes[1].checked, true);
    assert.match(el('taskBatchGroups').textContent, /Calendário da próxima fase pendente/);
    el('taskBatchCancel').click();

    el('loadTaskBatchBtn').click();
    await settled();
    assert.match(
        el('taskListMessage').textContent,
        /Endstate Matrix aguarda o calendário da próxima fase; nenhum prazo foi inventado\./,
    );
    assert.equal(el('taskBatchDeadlineDialog'), null);
});

test('Endstate Matrix normalizer converts UTC+8 global and UTC-5 America anchors deterministically without DST', () => {
    assert.equal(
        normalizeAnchorToUtc('2026-11-11 04:00:00', 'UTC+8'),
        '2026-11-10T20:00:00.000Z',
    );
    assert.equal(
        normalizeAnchorToUtc('2026-11-10T15:00:00', 'UTC-5'),
        '2026-11-10T20:00:00.000Z',
    );
    assert.equal(
        normalizeAnchorToUtc('2026-11-10T20:00:00Z'),
        '2026-11-10T20:00:00.000Z',
    );

    assert.throws(() => normalizeAnchorToUtc('2026-11-10 15:00:00', 'America/New_York'), /Unsupported or ambiguous/);
    assert.throws(() => normalizeAnchorToUtc('2026-11-10 15:00:00'), /timezone_base is required/);
    assert.throws(() => normalizeAnchorToUtc('2026-02-30 04:00:00', 'UTC+8'), /Impossible calendar date/);
    assert.throws(() => normalizeAnchorToUtc('2026-02-30T15:00:00Z'), /Impossible calendar date/);
    assert.throws(() => normalizeAnchorToUtc('2026-02-30T15:00:00-05:00'), /Impossible calendar date/);
});

test('Endstate Matrix calendar inputs reject years below 0100 explicitly', () => {
    for (const year of ['0000', '0001', '0099']) {
        for (const anchor of [`${year}-01-01 00:00:00`, `${year}-01-01T00:00:00Z`]) {
            assert.throws(() => normalizeAnchorToUtc(anchor, 'UTC'), /Unsupported year.*minimum 0100/);
            assert.throws(() => detectEndstateMatrixDivergence({ now: anchor }), /Unsupported year.*minimum 0100/);
        }
        for (const verified_at of [`${year}-01-01`, `${year}-01-01T00:00:00Z`]) {
            assert.throws(() => normalizeProvenance({
                source_url: 'https://example.com', timezone_base: 'UTC', verified_at,
            }), /Unsupported year.*minimum 0100/);
        }
    }
    assert.equal(normalizeAnchorToUtc('0100-01-01 00:00:00', 'UTC'), '0100-01-01T00:00:00.000Z');
    assert.equal(normalizeAnchorToUtc('0100-01-01T00:00:00Z'), '0100-01-01T00:00:00.000Z');
    assert.equal(normalizeProvenance({
        source_url: 'https://example.com', timezone_base: 'UTC', verified_at: '0100-01-01',
    }).verified_at, '0100-01-01');
});

test('Endstate Matrix normalizer enforces ADR catalogue invariants, provenance, and deterministic sorting', () => {
    const normalized = normalizeEndstateMatrixEntries([
        {
            calendar_key: ' 3.8 ',
            anchor_at: '2026-12-23 04:00:00',
            provenance: {
                source_url: 'https://wutheringwaves.kurogames.com/en/main/news/detail/9999',
                timezone_base: 'UTC+8',
                verified_at: '2026-11-12',
            },
        },
        {
            calendar_key: '3.7',
            anchor_at: '2026-11-10T20:00:00Z',
            provenance: {
                source_url: 'https://game8.co/games/Wuthering-Waves/archives/572518',
                timezone_base: 'UTC+8',
                verified_at: '2026-10-01',
            },
        },
    ]);

    assert.deepEqual(normalized.map(item => item.calendar_key), ['3.7', '3.8']);
    assert.equal(normalized[0].shared_key, 'endgame:WuWa:endstate-matrix:3.7');
    assert.equal(normalized[0].refresh_type, 0);
    assert.equal(normalized[0].repeat_days, null);
    assert.equal(normalized[1].anchor_at, '2026-12-22T20:00:00.000Z');

    assert.throws(() => normalizeEndstateMatrixEntry({
        calendar_key: '3.8',
        anchor_at: '2026-12-23 04:00:00',
        refresh_type: 1,
        provenance: {
            source_url: 'https://wutheringwaves.kurogames.com/en/main/news/detail/9999',
            timezone_base: 'UTC+8',
            verified_at: '2026-11-12',
        },
    }), /refresh_type = 0/);

    assert.throws(() => normalizeEndstateMatrixEntry({
        calendar_key: '3.8',
        anchor_at: '2026-12-23 04:00:00',
        repeat_days: 42,
        provenance: {
            source_url: 'https://wutheringwaves.kurogames.com/en/main/news/detail/9999',
            timezone_base: 'UTC+8',
            verified_at: '2026-11-12',
        },
    }), /repeat_days = null/);

    assert.throws(() => normalizeEndstateMatrixEntries([
        normalized[0],
        { ...normalized[0] },
    ]), /Duplicate calendar_key/);

    assert.throws(() => normalizeProvenance(null), /provenance must be an object/);
    assert.throws(() => normalizeProvenance([]), /provenance must be an object/);
    assert.throws(() => normalizeProvenance({
        source_url: 'ftp://example.com/endstate',
        timezone_base: 'UTC+8',
        verified_at: '2026-11-12',
    }), /must use http\(s\)/);
    assert.throws(() => normalizeProvenance({
        source_url: 'https://game8.co/games/Wuthering-Waves/archives/572518',
        timezone_base: 'UTC+8',
        verified_at: '2026-02-30',
    }), /Impossible calendar date/);
    assert.throws(() => normalizeProvenance({
        source_url: 'https://game8.co/games/Wuthering-Waves/archives/572518',
        timezone_base: 'UTC+8',
        verified_at: 'Nov 12, 2026',
    }), /valid ISO date or timestamp/);
    assert.equal(
        normalizeProvenance({
            source_url: 'https://game8.co/games/Wuthering-Waves/archives/572518',
            timezone_base: 'UTC+8',
            verified_at: '2026-11-12T10:00:00Z',
        }).verified_at,
        '2026-11-12T10:00:00Z',
    );
});

test('Endstate Matrix divergence detector flags expired phases and version mismatches for review', () => {
    const activeEntry = {
        calendar_key: '3.7',
        anchor_at: '2026-11-10T20:00:00Z',
        provenance: {
            source_url: 'https://game8.co/games/Wuthering-Waves/archives/572518',
            timezone_base: 'UTC+8',
            verified_at: '2026-10-01',
        },
    };

    assert.deepEqual(
        detectEndstateMatrixDivergence({
            activeEntry,
            discoveryPayload: { version: '3.7' },
            now: ACTIVE_CLOCK,
        }),
        {
            needs_review: false,
            is_expired: false,
            version_mismatch: false,
            active_calendar_key: '3.7',
            discovered_version: '3.7',
        },
    );

    assert.deepEqual(
        detectEndstateMatrixDivergence({
            activeEntry,
            discoveryPayload: { version: '3.8' },
            now: EXPIRED_CLOCK,
        }),
        {
            needs_review: true,
            is_expired: true,
            version_mismatch: true,
            active_calendar_key: '3.7',
            discovered_version: '3.8',
        },
    );

    assert.deepEqual(
        detectEndstateMatrixDivergence({
            activeEntry: null,
            discoveryPayload: {},
            now: ACTIVE_CLOCK,
        }),
        {
            needs_review: true,
            is_expired: true,
            version_mismatch: false,
            active_calendar_key: null,
            discovered_version: null,
        },
    );

    assert.deepEqual(
        detectEndstateMatrixDivergence({
            activeEntry,
            discoveryPayload: null,
            now: ACTIVE_CLOCK,
        }),
        {
            needs_review: false,
            is_expired: false,
            version_mismatch: false,
            active_calendar_key: '3.7',
            discovered_version: null,
        },
    );

    assert.throws(
        () => detectEndstateMatrixDivergence({ activeEntry, discoveryPayload: { version: '3.7' }, now: undefined }),
        TypeError,
    );
    assert.throws(
        () => detectEndstateMatrixDivergence({ activeEntry, discoveryPayload: { version: '3.7' }, now: null }),
        TypeError,
    );
    assert.throws(
        () => detectEndstateMatrixDivergence({ activeEntry, discoveryPayload: { version: '3.7' }, now: 'not-a-date' }),
        RangeError,
    );

    for (const now of [new Date(ACTIVE_CLOCK), Date.parse(ACTIVE_CLOCK)]) {
        assert.equal(detectEndstateMatrixDivergence({ activeEntry, now }).is_expired, false);
    }
    for (const now of [new Date(EXPIRED_CLOCK), Date.parse(EXPIRED_CLOCK)]) {
        assert.equal(detectEndstateMatrixDivergence({ activeEntry, now }).is_expired, true);
    }
    for (const now of [new Date(NaN), NaN, Infinity, -Infinity]) {
        assert.throws(() => detectEndstateMatrixDivergence({ activeEntry, now }), RangeError);
    }
});
