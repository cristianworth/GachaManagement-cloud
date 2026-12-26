import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateCurrentStamina } from '../js/utils/dateUtils.js';
import {
    TARGET_RESIN_STATUS,
    TARGET_RESIN_SUSPEND_REASONS,
    calculateTargetResinCountdown,
    formatTargetResinAt,
    formatTargetResinCountdown,
    formatTargetResinRemaining,
    getGameRegenerationMinutesPerUnit,
    validateTargetResinValue,
} from '../js/utils/targetResinCountdown.js';

const baseForecast = (overrides = {}) => ({
    capStamina: 240,
    staminaPerMinute: 6,
    currentStamina: 120,
    maxStaminaAt: 'Saved forecast',
    dateMaxStamina: new Date('2026-10-12T18:00:00Z'),
    staminaAlertTarget: 180,
    ...overrides,
});

test('calculates predicted instant and remaining time across game regeneration rates', () => {
    // 6 min/unit (HSR/WuWa/ZZZ/NTE): cap 240, full at 18:00Z, target 180 -> 60 * 6 = 360 min earlier (12:00Z).
    const sixMinGame = baseForecast();
    const sixMinResult = calculateTargetResinCountdown(sixMinGame, new Date('2026-10-12T10:30:00Z'));
    assert.equal(sixMinResult.status, TARGET_RESIN_STATUS.COUNTING);
    assert.equal(sixMinResult.target, 180);
    assert.equal(sixMinResult.targetAt.toISOString(), '2026-10-12T12:00:00.000Z');
    assert.equal(sixMinResult.remainingMs, 90 * 60_000);
    assert.equal(sixMinResult.remainingMinutes, 90);
    assert.equal(sixMinResult.isReached, false);
    assert.equal(estimateCurrentStamina(sixMinGame, sixMinResult.targetAt), 180);

    // 8 min/unit (Genshin Impact): cap 200, full at 20:00Z, target 160 -> 40 * 8 = 320 min earlier (14:40Z).
    const giGame = baseForecast({
        capStamina: 200,
        staminaPerMinute: 8,
        dateMaxStamina: new Date('2026-10-12T20:00:00Z'),
        staminaAlertTarget: 160,
    });
    const giResult = calculateTargetResinCountdown(giGame, new Date('2026-10-12T13:00:00Z'));
    assert.equal(giResult.status, TARGET_RESIN_STATUS.COUNTING);
    assert.equal(giResult.targetAt.toISOString(), '2026-10-12T14:40:00.000Z');
    assert.equal(giResult.remainingMs, 100 * 60_000);
    assert.equal(estimateCurrentStamina(giGame, giResult.targetAt), 160);

    // 7.2 min/unit (Arknights: Endfield fractional rate) with numeric strings from forms/DB.
    const aeGame = baseForecast({
        capStamina: '360',
        staminaPerMinute: '7.2',
        dateMaxStamina: '2026-10-12T18:00:00.000Z',
        staminaAlertTarget: '350',
    });
    // 10 units * 7.2 min = 72 min before 18:00Z -> 16:48Z.
    const aeResult = calculateTargetResinCountdown(aeGame, new Date('2026-10-12T16:00:00Z'));
    assert.equal(aeResult.status, TARGET_RESIN_STATUS.COUNTING);
    assert.equal(aeResult.target, 350);
    assert.equal(aeResult.targetAt.toISOString(), '2026-10-12T16:48:00.000Z');
    assert.equal(aeResult.remainingMs, 48 * 60_000);
    assert.equal(estimateCurrentStamina(aeGame, aeResult.targetAt), 350);
});

test('marks target as reached at exact instant and after target or cap without negative remaining time', () => {
    const game = baseForecast(); // target 180 at 12:00:00Z

    const exact = calculateTargetResinCountdown(game, new Date('2026-10-12T12:00:00Z'));
    assert.equal(exact.status, TARGET_RESIN_STATUS.REACHED);
    assert.equal(exact.isReached, true);
    assert.equal(exact.remainingMs, 0);
    assert.equal(exact.remainingMinutes, 0);
    assert.equal(exact.targetAt.toISOString(), '2026-10-12T12:00:00.000Z');

    const afterTarget = calculateTargetResinCountdown(game, new Date('2026-10-12T14:15:00Z'));
    assert.equal(afterTarget.status, TARGET_RESIN_STATUS.REACHED);
    assert.equal(afterTarget.remainingMs, 0);

    const afterCap = calculateTargetResinCountdown(game, new Date('2026-10-12T22:00:00Z'));
    assert.equal(afterCap.status, TARGET_RESIN_STATUS.REACHED);
    assert.equal(afterCap.remainingMs, 0);

    // Target equal to cap uses dateMaxStamina directly.
    const atCap = calculateTargetResinCountdown(game, { target: 240, now: new Date('2026-10-12T17:00:00Z') });
    assert.equal(atCap.status, TARGET_RESIN_STATUS.COUNTING);
    assert.equal(atCap.targetAt.toISOString(), '2026-10-12T18:00:00.000Z');
    assert.equal(atCap.remainingMs, 60 * 60_000);
});

test('recalculates the same target when a new resin reading shifts dateMaxStamina', () => {
    const beforeSave = baseForecast({ dateMaxStamina: new Date('2026-10-12T18:00:00Z'), staminaAlertTarget: 180 });
    const afterSave = baseForecast({ dateMaxStamina: new Date('2026-10-12T19:00:00Z'), staminaAlertTarget: 180 });
    const now = new Date('2026-10-12T11:00:00Z');

    const first = calculateTargetResinCountdown(beforeSave, now);
    const updated = calculateTargetResinCountdown(afterSave, now);

    assert.equal(first.targetAt.toISOString(), '2026-10-12T12:00:00.000Z');
    assert.equal(first.remainingMs, 60 * 60_000);
    assert.equal(updated.targetAt.toISOString(), '2026-10-12T13:00:00.000Z');
    assert.equal(updated.remainingMs, 120 * 60_000);
});

test('returns unset when no target is configured', () => {
    for (const empty of [null, undefined, '']) {
        const result = calculateTargetResinCountdown(baseForecast({ staminaAlertTarget: empty }), new Date('2026-10-12T10:00:00Z'));
        assert.equal(result.status, TARGET_RESIN_STATUS.UNSET);
        assert.equal(result.target, null);
        assert.equal(result.targetAt, null);
        assert.equal(result.remainingMs, null);
        assert.equal(result.isReached, false);
        assert.equal(formatTargetResinCountdown(result).displayText, '');
    }
});

test('suspends countdown on invalid limits, invalid targets, missing forecasts, or invalid clocks', () => {
    const now = new Date('2026-10-12T10:00:00Z');

    const cases = [
        [{ capStamina: 0 }, TARGET_RESIN_SUSPEND_REASONS.INVALID_CAP],
        [{ capStamina: -10 }, TARGET_RESIN_SUSPEND_REASONS.INVALID_CAP],
        [{ capStamina: null }, TARGET_RESIN_SUSPEND_REASONS.INVALID_CAP],
        [{ staminaPerMinute: 0 }, TARGET_RESIN_SUSPEND_REASONS.INVALID_RATE],
        [{ staminaPerMinute: -6 }, TARGET_RESIN_SUSPEND_REASONS.INVALID_RATE],
        [{ staminaPerMinute: Infinity }, TARGET_RESIN_SUSPEND_REASONS.INVALID_RATE],
        [{ staminaAlertTarget: 0 }, TARGET_RESIN_SUSPEND_REASONS.INVALID_TARGET],
        [{ staminaAlertTarget: -5 }, TARGET_RESIN_SUSPEND_REASONS.INVALID_TARGET],
        [{ staminaAlertTarget: 120.5 }, TARGET_RESIN_SUSPEND_REASONS.INVALID_TARGET],
        [{ staminaAlertTarget: 'abc' }, TARGET_RESIN_SUSPEND_REASONS.INVALID_TARGET],
        [{ staminaAlertTarget: true }, TARGET_RESIN_SUSPEND_REASONS.INVALID_TARGET],
        [{ staminaAlertTarget: 241 }, TARGET_RESIN_SUSPEND_REASONS.TARGET_EXCEEDS_CAP],
        [{ capStamina: 160, staminaAlertTarget: 180 }, TARGET_RESIN_SUSPEND_REASONS.TARGET_EXCEEDS_CAP],
        [{ maxStaminaAt: '' }, TARGET_RESIN_SUSPEND_REASONS.MISSING_FORECAST],
        [{ dateMaxStamina: null }, TARGET_RESIN_SUSPEND_REASONS.MISSING_FORECAST],
        [{ dateMaxStamina: new Date('invalid') }, TARGET_RESIN_SUSPEND_REASONS.INVALID_FORECAST],
    ];

    for (const [override, expectedReason] of cases) {
        const result = calculateTargetResinCountdown(baseForecast(override), now);
        assert.equal(result.status, TARGET_RESIN_STATUS.SUSPENDED);
        assert.equal(result.reason, expectedReason);
        assert.equal(result.targetAt, null);
        assert.equal(result.remainingMs, null);
        assert.equal(result.isReached, false);
    }

    const invalidClock = calculateTargetResinCountdown(baseForecast(), new Date('invalid'));
    assert.equal(invalidClock.status, TARGET_RESIN_STATUS.SUSPENDED);
    assert.equal(invalidClock.reason, TARGET_RESIN_SUSPEND_REASONS.INVALID_CLOCK);
});

test('validates target values and regeneration rates cleanly', () => {
    assert.deepEqual(validateTargetResinValue(null, 240), { valid: true, target: null, reason: null });
    assert.deepEqual(validateTargetResinValue(' 180 ', 240), { valid: true, target: 180, reason: null });
    assert.deepEqual(validateTargetResinValue(240, 240), { valid: true, target: 240, reason: null });
    assert.deepEqual(validateTargetResinValue(0, 240), {
        valid: false,
        target: null,
        reason: TARGET_RESIN_SUSPEND_REASONS.INVALID_TARGET,
    });
    assert.deepEqual(validateTargetResinValue(241, 240), {
        valid: false,
        target: null,
        reason: TARGET_RESIN_SUSPEND_REASONS.TARGET_EXCEEDS_CAP,
    });
    assert.deepEqual(validateTargetResinValue({}, 240), {
        valid: false,
        target: null,
        reason: TARGET_RESIN_SUSPEND_REASONS.INVALID_TARGET,
    });

    assert.equal(getGameRegenerationMinutesPerUnit({ staminaPerMinute: '7.2' }), 7.2);
    assert.equal(getGameRegenerationMinutesPerUnit({ staminaPerMinute: 0 }), null);
    assert.equal(getGameRegenerationMinutesPerUnit(null), null);
});

test('formats remaining time, predicted instant and countdown summary', () => {
    assert.equal(formatTargetResinRemaining(0), 'Alvo atingido');
    assert.equal(formatTargetResinRemaining(-5000), 'Alvo atingido');
    assert.equal(formatTargetResinRemaining(15_000), '1min');
    assert.equal(formatTargetResinRemaining(45 * 60_000), '45min');
    assert.equal(formatTargetResinRemaining(125 * 60_000), '2h 05min');
    assert.equal(formatTargetResinRemaining((24 * 60 + 65) * 60_000), '1d 1h 05min');
    assert.equal(formatTargetResinRemaining(NaN), '');

    const sameDayNow = new Date(2026, 9, 12, 10, 30, 0);
    const sameDayTarget = new Date(2026, 9, 12, 14, 5, 0);
    const nextDayTarget = new Date(2026, 9, 13, 8, 15, 0);
    assert.equal(formatTargetResinAt(sameDayTarget, sameDayNow), '14:05');
    assert.equal(formatTargetResinAt(nextDayTarget, sameDayNow), '13/10 08:15');
    assert.equal(formatTargetResinAt(null, sameDayNow), '');

    const counting = {
        status: TARGET_RESIN_STATUS.COUNTING,
        targetAt: sameDayTarget,
        remainingMs: (3 * 60 + 35) * 60_000,
    };
    assert.deepEqual(formatTargetResinCountdown(counting, sameDayNow), {
        statusText: 'Faltam 3h 35min',
        predictedAtText: '14:05',
        remainingText: '3h 35min',
        displayText: 'Faltam 3h 35min (14:05)',
    });

    const reached = {
        status: TARGET_RESIN_STATUS.REACHED,
        targetAt: sameDayTarget,
        remainingMs: 0,
    };
    assert.deepEqual(formatTargetResinCountdown(reached, sameDayNow), {
        statusText: 'Alvo atingido',
        predictedAtText: '14:05',
        remainingText: 'Alvo atingido',
        displayText: 'Alvo atingido',
    });

    const suspended = { status: TARGET_RESIN_STATUS.SUSPENDED, reason: TARGET_RESIN_SUSPEND_REASONS.MISSING_FORECAST };
    assert.equal(
        formatTargetResinCountdown(suspended, sameDayNow).displayText,
        'Previsão suspensa. Confira a resina e os parâmetros do jogo.'
    );
});
