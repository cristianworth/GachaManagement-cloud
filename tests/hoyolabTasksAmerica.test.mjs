import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildHoyolabAmericaPreview } from '../js/events/hoyolabAmericaPreview.js';
import { discoverEventCandidates } from '../js/events/eventCatalogue.js';
import { getEventGame } from '../js/events/eventGames.js';

const read = file => JSON.parse(readFileSync(new URL(`./fixtures/${file}`, import.meta.url), 'utf8'));
const hoyolabFixture = read('hoyolab-posts.json');
const zzzCalendar = read('zzz-en-US.json');
const quoteControl = read('hoyolab-zzz-quote-control.json');
function preview(snapshots, postResults = Object.values(hoyolabFixture.posts).map(payload => ({ payload }))) {
    return buildHoyolabAmericaPreview({ snapshots, postResults });
}

test('preview reuses current discovery and shows all three ZZZ start corrections with the original identity and cover', t => {
    t.mock.method(globalThis, 'fetch', () => { throw new Error('Preview must be offline'); });
    const snapshot = { game: 'zzz', calendar: zzzCalendar, referenceTime: '2026-10-02T12:00:00Z' };
    const posts = Object.values(hoyolabFixture.posts).map(payload => ({ payload }));
    const { rows, skipped } = preview([snapshot], posts).snapshots[0];
    const current = discoverEventCandidates(zzzCalendar, getEventGame('zzz'), Date.parse(snapshot.referenceTime));
    assert.deepEqual(rows.map(row => row.current), current.candidates);
    assert.equal(skipped, current.skipped);

    const paired = rows.filter(row => row.proposed.actionable);
    assert.deepEqual(paired.map(row => row.proposed.provenance.post_id), ['46771693', '46864094', '46913357']);
    for (const { proposed, diff } of paired) {
        assert.equal(proposed.start_tz, 'Server Time');
        assert.equal(proposed.end_tz, 'Server Time');
        assert.equal(diff.start.delta_ms, 46800000);
        assert.equal(diff.end.delta_ms, 0);
    }
    assert.deepEqual(paired.at(-1).diff.start, {
        current: '2026-10-03T02:00:00.000Z', proposed: '2026-10-03T15:00:00.000Z', delta_ms: 46800000,
    });
    assert.deepEqual(preview([snapshot], posts.toReversed()).snapshots[0].rows, rows);
});

function quoteRows(activities = quoteControl.snapshot.calendar.activities, postResults = quoteControl.postResults) {
    const snapshot = { ...quoteControl.snapshot, calendar: { activities } };
    return preview([snapshot], postResults).snapshots[0].rows;
}

function quotePostWithSubject(subject) {
    const { payload } = quoteControl.postResults[0];
    return { payload: { ...payload.data.post.post, subject } };
}

test('preview pairs the frozen ZZZ 47893013 post and curly quote variants against the same edition', () => {
    const [activity] = quoteControl.snapshot.calendar.activities;
    const variants = [
        quoteRows(),
        quoteRows([{ ...activity, name: '“En-Nah” Into Your Lap' }], [
            quotePostWithSubject('“‘En-Nah’ Into Your Lap” Event Details'),
        ]),
        quoteRows([activity], [quotePostWithSubject('‘“En-Nah” Into Your Lap’ Event Details')]),
    ];
    for (const [row] of variants) {
        assert.equal(row.proposed.status, 'paired');
        assert.equal(row.proposed.provenance.post_id, '47893013');
        assert.equal(row.proposed.provenance.text_field, 'structured_content');
        assert.deepEqual(row.diff.start, {
            current: '2026-12-23T02:00:00.000Z', proposed: '2026-12-23T15:00:00.000Z', delta_ms: 46800000,
        });
        assert.deepEqual(row.diff.end, {
            current: '2027-01-12T08:59:59.000Z', proposed: '2027-01-12T08:59:59.000Z', delta_ms: 0,
        });
    }
});

test('preview abstains when multiple activities match one post after quote normalization', () => {
    const [activity] = quoteControl.snapshot.calendar.activities;
    const alternate = { ...activity, name: '‘En-Nah’ Into Your Lap' };
    for (const activities of [[activity, alternate], [alternate, activity]]) {
        const rows = quoteRows(activities);
        assert.equal(rows.length, 2);
        for (const row of rows) {
            assert.equal(row.proposed.status, 'ambiguous');
            assert.equal(row.proposed.actionable, false);
            assert.equal(row.proposed.start_at, 'unknown');
            assert.equal(row.proposed.end_at, 'unknown');
            assert.equal(row.diff.start.current, '2026-12-23T02:00:00.000Z');
            assert.deepEqual(row.evidence.map(post => post.provenance.post_id), ['47893013']);
        }
    }
});

test('preview abstains when different posts match one activity after quote normalization', () => {
    const other = quotePostWithSubject('““En-Nah” Into Your Lap” Event Details');
    other.payload.post_id = '999';
    const [row] = quoteRows(undefined, [...quoteControl.postResults, other]);
    assert.equal(row.proposed.status, 'ambiguous');
    assert.equal(row.proposed.start_at, 'unknown');
    assert.equal(row.proposed.end_at, 'unknown');
    assert.deepEqual(row.evidence.map(post => post.provenance.post_id), ['47893013', '999']);
});

test('preview abstains when exact and overlapping quote-variant editions share one post', () => {
    const [activity] = quoteControl.snapshot.calendar.activities;
    const overlapping = {
        ...activity,
        name: '‘En-Nah’ Into Your Lap',
        startTime: '2026-12-24T10:00:00',
        endTime: '2027-01-13T03:59:59',
    };
    for (const activities of [[activity, overlapping], [overlapping, activity]]) {
        const rows = quoteRows(activities);
        assert.equal(rows.length, 2);
        assert.deepEqual(rows.map(row => row.current.name), activities.map(item => item.name));
        for (const row of rows) {
            assert.equal(row.proposed.status, 'ambiguous');
            assert.equal(row.proposed.actionable, false);
            assert.equal(row.proposed.start_at, 'unknown');
            assert.equal(row.proposed.end_at, 'unknown');
            assert.equal(row.proposed.provenance, null);
            assert.deepEqual(row.evidence.map(post => post.provenance.post_id), ['47893013']);
        }
    }
});

test('preview quote matching preserves differences in game, edition, spelling and punctuation', () => {
    const [activity] = quoteControl.snapshot.calendar.activities;
    const laterEdition = {
        ...activity, name: '‘En-Nah’ Into Your Lap',
        startTime: '2027-01-23T10:00:00', endTime: '2027-02-12T03:59:59',
    };
    const otherSpelling = { ...activity, name: '"En Nah" Into Your Lap' };
    const noQuotes = { ...activity, name: 'En-Nah Into Your Lap' };
    const snapshot = { ...quoteControl.snapshot, calendar: { activities: [activity, laterEdition, otherSpelling, noQuotes] } };
    const otherGame = { ...snapshot, game: 'hsr', calendar: { activities: [activity] } };
    const { snapshots: [zzz, hsr] } = preview([snapshot, otherGame], quoteControl.postResults);
    assert.deepEqual(zzz.rows.map(row => row.proposed.status), ['paired', 'different-edition', 'no-post', 'no-post']);
    assert.equal(hsr.rows[0].proposed.status, 'no-post');
    for (const row of [...zzz.rows.slice(1), ...hsr.rows]) {
        assert.equal(row.proposed.start_at, 'unknown');
        assert.equal(row.proposed.end_at, 'unknown');
    }
});
