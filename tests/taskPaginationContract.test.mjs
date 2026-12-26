import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestDatabase } from './helpers/testDatabase.mjs';
import { taskFromRow } from '../js/database/mappers/taskMapper.js';
import { filterTasks, sortTasks } from '../js/utils/taskFilters.js';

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
    const modernMonthly = await add(gi, 'Modern 30-day', '2099-03-01T09:00:00Z', { refresh_type: 6, repeat_days: 30 });
    const calendarStart = await add(hsr, 'Calendar day 1', '2099-04-01T09:00:00Z', { refresh_type: 9, repeat_days: null });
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
        [favLater.id, legacyMonthly.id, modernMonthly.id, calendarStart.id, noDeadline.id],
    );

    // Legacy 31-day Monthly maps to Custom preset ('8'), while 30-day maps to Monthly ('6').
    assert.deepEqual(filterTasks(mapped, { interval: '8' }).map(task => task.id), [legacyMonthly.id]);
    assert.deepEqual(filterTasks(mapped, { interval: '6' }).map(task => task.id), [modernMonthly.id]);
    assert.deepEqual(filterTasks(mapped, { interval: '9' }).map(task => task.id), [calendarStart.id]);
    assert.deepEqual(filterTasks(mapped, { interval: '0' }).map(task => task.id), [noDeadline.id]);

    // Combined filters apply across the full list before page slicing and total count.
    const activeHsr = filterTasks(mapped, { gameId: String(hsr.id), hideCompleted: true });
    assert.deepEqual(activeHsr.map(task => task.id), [favLater.id, calendarStart.id]);
    assert.equal(activeHsr.length, 2);
});
