import test from 'node:test';
import assert from 'node:assert/strict';
import {
    createTaskNameMatcher,
    filterTasksByName,
    matchesTaskName,
    normalizeTaskSearchText,
} from '../js/utils/taskNameSearch.js';
import { filterTasks, sortTasks } from '../js/utils/taskFilters.js';

test('normalizeTaskSearchText removes diacritics, folds case and collapses whitespace', () => {
    assert.equal(normalizeTaskSearchText('  Missão   Diária — Natlan  '), 'missao diaria — natlan');
    assert.equal(normalizeTaskSearchText('Coração   de  Fogo\t\nÉpico'), 'coracao de fogo epico');
    assert.equal(normalizeTaskSearchText('   '), '');
    assert.equal(normalizeTaskSearchText(null), '');
    assert.equal(normalizeTaskSearchText(undefined), '');
});

test('matchesTaskName matches substrings ignoring accents, case and extra spaces', () => {
    const task = { id: 1, description: 'Exploração: Ilha Tsurumi — Baú Luxuoso' };

    assert.equal(matchesTaskName(task, ''), true);
    assert.equal(matchesTaskName(task, '   '), true);
    assert.equal(matchesTaskName(task, 'exploracao'), true);
    assert.equal(matchesTaskName(task, 'BAU   LUXUOSO'), true);
    assert.equal(matchesTaskName(task, 'tsurumi'), true);
    assert.equal(matchesTaskName(task, 'Inazuma'), false);
    assert.equal(matchesTaskName({}, 'boss'), false);
});

test('filterTasksByName preserves order, avoids mutation and handles accented queries', () => {
    const tasks = [
        { id: 10, description: 'Echo of War', gameId: 2 },
        { id: 20, description: 'Missão Semanal: Domínio', gameId: 1 },
        { id: 30, description: 'Fantasies of the Thousand Gateways', gameId: 4 },
        { id: 40, description: 'Caça Notória', gameId: 3 },
    ];

    assert.deepEqual(filterTasksByName(tasks, '  missao   semanal ').map(t => t.id), [20]);
    assert.deepEqual(filterTasksByName(tasks, 'caca').map(t => t.id), [40]);
    assert.deepEqual(filterTasksByName(tasks, '').map(t => t.id), [10, 20, 30, 40]);
    assert.deepEqual(filterTasksByName(tasks, 'inexistente'), []);
    assert.equal(tasks.length, 4);
});

test('defensive null and undefined boundaries in task name search', () => {
    assert.deepEqual(filterTasksByName(null, 'a'), []);
    assert.deepEqual(filterTasksByName(undefined, 'a'), []);
    assert.equal(matchesTaskName({ description: null }, 'a'), false);
    assert.equal(matchesTaskName({ description: undefined }, 'a'), false);
    assert.equal(matchesTaskName(null, ''), true);
    assert.equal(matchesTaskName(undefined, '   '), true);
    assert.equal(matchesTaskName(null, 'a'), false);
});

test('punctuation separators and CJK/Kana combining marks follow documented normalization boundaries', () => {
    const natlanTask = { id: 1, description: 'Missão Diária — Natlan' };
    assert.equal(matchesTaskName(natlanTask, 'diaria - natlan'), false);
    assert.equal(matchesTaskName(natlanTask, 'diaria — natlan'), true);

    const kanaTask = { id: 2, description: 'ガチャ・デイリー任務' };
    assert.equal(matchesTaskName(kanaTask, 'ガチャ'), true);
    assert.equal(matchesTaskName(kanaTask, 'カ\u3099チャ'), true);
    assert.equal(matchesTaskName(kanaTask, 'カチャ'), false);
    assert.equal(matchesTaskName(kanaTask, '任務'), true);

    const handakutenTask = { id: 3, description: 'パーティー編成' };
    assert.equal(matchesTaskName(handakutenTask, 'ハ\u309Aーティ'), true);
});

test('createTaskNameMatcher pre-normalizes the query once for repeated task checks', () => {
    let toStringCalls = 0;
    const queryBox = {
        toString() {
            toStringCalls += 1;
            return '  Domínio  ';
        },
    };

    const matches = createTaskNameMatcher(queryBox);
    assert.equal(toStringCalls, 1);

    const candidates = [
        { id: 1, description: 'Echo of War' },
        { id: 2, description: 'Missão Semanal: Domínio' },
        { id: 3, description: 'Domínio da Bênção' },
    ];
    assert.deepEqual(candidates.filter(matches).map(t => t.id), [2, 3]);
    assert.equal(toStringCalls, 1);
});

test('filterTasks combines name search with game, interval and completion filters before sorting and pagination', () => {
    let toStringCalls = 0;
    const queryBox = {
        toString() {
            toStringCalls += 1;
            return '  bau  ';
        },
    };

    const tasks = [
        null,
        { id: 1, gameId: 1, refreshType: 0, isDone: false, isFavorite: false, expirationDate: '2026-10-10T00:00:00Z', description: 'Baú Comum' },
        { id: 2, gameId: 1, refreshType: 2, isDone: false, isFavorite: false, expirationDate: '2026-10-05T00:00:00Z', description: 'Baú Luxuoso' },
        { id: 3, gameId: 1, refreshType: 2, isDone: true, isFavorite: true, expirationDate: '2026-10-02T00:00:00Z', description: 'Baú Precioso' },
        { id: 4, gameId: 2, refreshType: 2, isDone: false, isFavorite: true, expirationDate: '2026-10-01T00:00:00Z', description: 'Baú Estelar' },
        { id: 5, gameId: 1, refreshType: 2, isDone: false, isFavorite: true, expirationDate: '2026-10-08T00:00:00Z', description: 'Baú Sofisticado' },
    ];

    const filtered = filterTasks(tasks, {
        gameId: '1',
        interval: '2',
        hideCompleted: true,
        query: queryBox,
    });
    assert.equal(toStringCalls, 1);
    assert.deepEqual(sortTasks(filtered).map(t => t.id), [5, 2]);

    assert.deepEqual(filterTasks(null, { query: 'bau' }), []);
    assert.deepEqual(filterTasks(tasks, null).map(t => t.id), [1, 2, 3, 4, 5]);
    assert.deepEqual(filterTasks(tasks, { gameId: null, interval: null, query: null }).map(t => t.id), [1, 2, 3, 4, 5]);
    assert.deepEqual(sortTasks(null), []);
});
