import test from 'node:test';
import assert from 'node:assert/strict';
import { filterTasksByName, matchesTaskName, normalizeTaskSearchText } from '../js/utils/taskNameSearch.js';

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
