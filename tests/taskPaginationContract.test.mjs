import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestDatabase } from './helpers/testDatabase.mjs';
import { taskFromRow } from '../js/database/mappers/taskMapper.js';
import { filterTasks, sortTasks } from '../js/utils/taskFilters.js';
import {
    DEFAULT_TASK_PAGE_LIMIT,
    MAX_TASK_PAGE_LIMIT,
    MAX_TASK_PAGE_OFFSET,
    mapTaskPageResponse,
    normalizeTaskPageParams,
    resolveTaskIntervalPreset,
    validateTaskPageParams,
} from '../js/utils/taskPagination.js';

const call = async (db, name, args) =>
    (await db.query(`select public.${name}(${args.map((_, i) => `$${i + 1}`).join(',')}) as result`, args)).rows[0].result;

test('list_profile_tasks ordering and filter/preset semantics match client pagination contract', async t => {
    const db = await createTestDatabase();
    t.after(() => db.close());
    await db.exec('set role anon');

    const games = (await db.query("select id, abbreviation from games where abbreviation in ('GI', 'HSR')")).rows;
    const gi = games.find(g => g.abbreviation === 'GI');
    const hsr = games.find(g => g.abbreviation === 'HSR');
    await call(db, 'set_profile_games', ['cran', [gi.id, hsr.id]]);

    // Clear seeded tasks from cran so only deterministic test rows remain.
    const seeded = await call(db, 'list_profile_tasks', ['cran']);
    for (const row of seeded) await call(db, 'remove_profile_task', ['cran', row.id]);

    const add = (game, description, expirationDate, extra = {}) =>
        call(db, 'save_profile_task', ['cran', JSON.stringify({
            description,
            game_id: game.id,
            expiration_date: expirationDate,
            refresh_type: 2,
            repeat_days: 7,
            ...extra,
        })]);

    const legacyMonthly = await add(gi, 'Legacy 31-day', '2099-03-01T09:00:00Z', { refresh_type: 6, repeat_days: 31 });
    const legacyMonthlyNull = await add(gi, 'Legacy null-day', '2099-03-02T09:00:00Z', { refresh_type: 6, repeat_days: null });
    const modernMonthly = await add(gi, 'Modern 30-day', '2099-03-01T09:00:00Z', { refresh_type: 6, repeat_days: 30 });
    const calendarStart = await add(hsr, 'Calendar day 1', '2099-04-01T09:00:00Z', { refresh_type: 9, repeat_days: null });
    const calendarMiddle = await add(hsr, 'Calendar day 15', '2099-04-15T09:00:00Z', { refresh_type: 10, repeat_days: null });
    const noDeadline = await add(hsr, 'No deadline', null, { refresh_type: 0, repeat_days: null, is_done: true });
    const favLater = await add(hsr, 'Favorite later', '2099-05-01T09:00:00Z', { refresh_type: 1, repeat_days: 1 });
    await call(db, 'set_profile_task_favorite', ['cran', favLater.id, true]);

    const rows = await call(db, 'list_profile_tasks', ['cran']);
    const mapped = rows.map(taskFromRow);

    // SQL order (is_favorite desc, expiration_date nulls last, id asc) matches client sortTasks.
    assert.deepEqual(
        mapped.map(task => task.id),
        sortTasks(mapped).map(task => task.id),
    );
    assert.deepEqual(
        mapped.map(task => task.id),
        [
            favLater.id,
            legacyMonthly.id,
            modernMonthly.id,
            legacyMonthlyNull.id,
            calendarStart.id,
            calendarMiddle.id,
            noDeadline.id,
        ],
    );

    // Legacy 31-day and null-day Monthly map to Custom preset ('8'), while 30-day maps to Monthly ('6').
    assert.deepEqual(filterTasks(mapped, { interval: '8' }).map(task => task.id), [legacyMonthly.id, legacyMonthlyNull.id]);
    assert.deepEqual(filterTasks(mapped, { interval: '6' }).map(task => task.id), [modernMonthly.id]);
    assert.deepEqual(filterTasks(mapped, { interval: '9' }).map(task => task.id), [calendarStart.id]);
    assert.deepEqual(filterTasks(mapped, { interval: '10' }).map(task => task.id), [calendarMiddle.id]);
    assert.deepEqual(filterTasks(mapped, { interval: '0' }).map(task => task.id), [noDeadline.id]);

    // Raw DB rows and mapped tasks resolve identically through resolveTaskIntervalPreset.
    for (let i = 0; i < rows.length; i++) {
        assert.equal(resolveTaskIntervalPreset(rows[i]), resolveTaskIntervalPreset(mapped[i]));
    }

    // Combined filters apply across the full list before page slicing and total count.
    const activeHsr = filterTasks(mapped, { gameId: String(hsr.id), hideCompleted: true });
    assert.deepEqual(activeHsr.map(task => task.id), [favLater.id, calendarStart.id, calendarMiddle.id]);
    assert.equal(activeHsr.length, 3);
});

test('resolveTaskIntervalPreset handles legacy refresh_type=6 and refresh_type=10 consistently', () => {
    assert.equal(resolveTaskIntervalPreset({ refresh_type: 6, repeat_days: 31 }), 8);
    assert.equal(resolveTaskIntervalPreset({ refresh_type: 6, repeat_days: null }), 8);
    assert.equal(resolveTaskIntervalPreset({ refreshType: 6, repeatDays: null }), 8);
    assert.equal(resolveTaskIntervalPreset({ refresh_type: 6, repeat_days: 30 }), 6);
    assert.equal(resolveTaskIntervalPreset({ refresh_type: 10, repeat_days: null }), 10);
    assert.equal(resolveTaskIntervalPreset({ refreshType: 10, repeatDays: 15 }), 10);
    assert.equal(resolveTaskIntervalPreset({ refresh_type: 0, repeat_days: 7 }), 0);
    assert.equal(resolveTaskIntervalPreset(null), null);
});

test('normalizeTaskPageParams and validateTaskPageParams enforce safe p_offset and p_limit bounds', () => {
    assert.deepEqual(
        normalizeTaskPageParams({
            profileId: ' cran ',
            page: 3,
            pageSize: 10,
            gameId: '2',
            interval: '10',
            hideCompleted: 1,
        }),
        {
            p_profile_id: 'cran',
            p_offset: 20,
            p_limit: 10,
            p_game_id: 2,
            p_interval: 10,
            p_hide_completed: true,
        },
    );

    assert.deepEqual(
        normalizeTaskPageParams({
            offset: -15,
            limit: 0,
            gameId: '0',
            interval: '999',
        }),
        {
            p_profile_id: null,
            p_offset: 0,
            p_limit: DEFAULT_TASK_PAGE_LIMIT,
            p_game_id: null,
            p_interval: null,
            p_hide_completed: false,
        },
    );

    assert.deepEqual(
        normalizeTaskPageParams({
            offset: MAX_TASK_PAGE_OFFSET + 500,
            limit: MAX_TASK_PAGE_LIMIT + 500,
        }),
        {
            p_profile_id: null,
            p_offset: MAX_TASK_PAGE_OFFSET,
            p_limit: MAX_TASK_PAGE_LIMIT,
            p_game_id: null,
            p_interval: null,
            p_hide_completed: false,
        },
    );

    assert.equal(validateTaskPageParams({ offset: 0, limit: 20, interval: '6', gameId: '1' }).valid, true);
    const invalid = validateTaskPageParams({ offset: -1, limit: 0, interval: 99, gameId: -5 });
    assert.equal(invalid.valid, false);
    assert.equal(invalid.errors.length, 4);
});

test('mapTaskPageResponse handles empty sets (total=0), count(*) over() empty arrays, and page recede', () => {
    const expectedEmpty = {
        items: [],
        totalCount: 0,
        page: 1,
        pageSize: 20,
        pageCount: 1,
        offset: 0,
        hasPrevious: false,
        hasNext: false,
        needsRefetch: false,
    };

    assert.deepEqual(mapTaskPageResponse(null, { offset: 40, limit: 20 }), expectedEmpty);
    assert.deepEqual(mapTaskPageResponse([], { offset: 20, limit: 20 }), expectedEmpty);
    assert.deepEqual(mapTaskPageResponse({ items: [], total_count: 0 }, { offset: 20, limit: 20 }), expectedEmpty);
    assert.deepEqual(mapTaskPageResponse({ items: null, total_count: 0 }, { offset: 0, limit: 20 }), expectedEmpty);

    const sampleRow = {
        id: 42,
        description: 'Daily commission',
        expiration_date: '2099-03-01T09:00:00Z',
        is_done: false,
        is_favorite: true,
        refresh_type: 1,
        repeat_days: 1,
        game_id: 1,
        game_description: 'Genshin Impact',
    };
    const page1 = mapTaskPageResponse({ items: [sampleRow], total_count: 45 }, { offset: 0, limit: 20 });
    assert.equal(page1.items.length, 1);
    assert.equal(page1.items[0].id, 42);
    assert.equal(page1.items[0].isFavorite, true);
    assert.equal(page1.totalCount, 45);
    assert.equal(page1.page, 1);
    assert.equal(page1.pageCount, 3);
    assert.equal(page1.hasPrevious, false);
    assert.equal(page1.hasNext, true);
    assert.equal(page1.needsRefetch, false);

    // When p_offset >= total_count (> 0), signal recede to the last valid page.
    const receded = mapTaskPageResponse({ items: [], total_count: 40 }, { offset: 40, limit: 20 });
    assert.equal(receded.page, 2);
    assert.equal(receded.pageCount, 2);
    assert.equal(receded.offset, 20);
    assert.equal(receded.hasPrevious, true);
    assert.equal(receded.hasNext, false);
    assert.equal(receded.needsRefetch, true);
});
