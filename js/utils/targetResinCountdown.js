// Pure target-resin countdown calculation and formatting helpers.

export const TARGET_RESIN_STATUS = Object.freeze({
    UNSET: 'unset',
    SUSPENDED: 'suspended',
    COUNTING: 'counting',
    REACHED: 'reached',
});

export const TARGET_RESIN_SUSPEND_REASONS = Object.freeze({
    INVALID_CAP: 'invalid_cap',
    INVALID_RATE: 'invalid_rate',
    INVALID_TARGET: 'invalid_target',
    TARGET_EXCEEDS_CAP: 'target_exceeds_cap',
    MISSING_FORECAST: 'missing_forecast',
    INVALID_FORECAST: 'invalid_forecast',
    INVALID_CLOCK: 'invalid_clock',
});

const MS_PER_MINUTE = 60_000;
const MINUTES_PER_HOUR = 60;
const MINUTES_PER_DAY = 1440;

/**
 * Parses and validates a target resin value against the game's cap.
 * Empty values (`null`, `undefined`, `''`) represent an unset target.
 */
export function validateTargetResinValue(target, capStamina) {
    if (target === null || target === undefined || target === '') {
        return { valid: true, target: null, reason: null };
    }
    if (typeof target === 'boolean' || (typeof target === 'object')) {
        return { valid: false, target: null, reason: TARGET_RESIN_SUSPEND_REASONS.INVALID_TARGET };
    }

    const parsed = typeof target === 'string'
        ? (target.trim() === '' ? NaN : Number(target.trim()))
        : Number(target);

    if (!Number.isSafeInteger(parsed) || parsed < 1) {
        return { valid: false, target: null, reason: TARGET_RESIN_SUSPEND_REASONS.INVALID_TARGET };
    }

    const cap = Number(capStamina);
    if (Number.isFinite(cap) && cap > 0 && parsed > cap) {
        return { valid: false, target: null, reason: TARGET_RESIN_SUSPEND_REASONS.TARGET_EXCEEDS_CAP };
    }

    return { valid: true, target: parsed, reason: null };
}

/**
 * Returns the regeneration rate in minutes per unit, or `null` when invalid.
 * Despite its legacy name, `staminaPerMinute` stores minutes per regenerated unit.
 */
export function getGameRegenerationMinutesPerUnit(game) {
    const minutesPerUnit = Number(game?.staminaPerMinute);
    if (!Number.isFinite(minutesPerUnit) || minutesPerUnit <= 0) return null;
    return minutesPerUnit;
}

function buildSuspendedResult(reason, { target = null, cap = null, minutesPerUnit = null } = {}) {
    return {
        status: TARGET_RESIN_STATUS.SUSPENDED,
        target,
        cap,
        minutesPerUnit,
        targetAt: null,
        remainingMs: null,
        remainingMinutes: null,
        isReached: false,
        reason,
    };
}

/**
 * Calculates the predicted instant and remaining time to reach a target resin.
 * Accepts either `(game, now)` or `(game, { target, now })`.
 */
export function calculateTargetResinCountdown(game, targetOrNow = new Date()) {
    const isOptionsObject = targetOrNow !== null
        && typeof targetOrNow === 'object'
        && !(targetOrNow instanceof Date);

    const rawTarget = isOptionsObject && Object.hasOwn(targetOrNow, 'target')
        ? targetOrNow.target
        : (game?.staminaAlertTarget ?? game?.stamina_alert_target ?? null);
    const now = isOptionsObject
        ? (targetOrNow.now ?? new Date())
        : targetOrNow;

    if (rawTarget === null || rawTarget === undefined || rawTarget === '') {
        return {
            status: TARGET_RESIN_STATUS.UNSET,
            target: null,
            cap: Number.isFinite(Number(game?.capStamina)) ? Number(game.capStamina) : null,
            minutesPerUnit: getGameRegenerationMinutesPerUnit(game),
            targetAt: null,
            remainingMs: null,
            remainingMinutes: null,
            isReached: false,
            reason: null,
        };
    }

    const cap = Number(game?.capStamina);
    if (!Number.isFinite(cap) || cap <= 0) {
        return buildSuspendedResult(TARGET_RESIN_SUSPEND_REASONS.INVALID_CAP);
    }

    const minutesPerUnit = getGameRegenerationMinutesPerUnit(game);
    if (minutesPerUnit === null) {
        return buildSuspendedResult(TARGET_RESIN_SUSPEND_REASONS.INVALID_RATE, { cap });
    }

    const targetValidation = validateTargetResinValue(rawTarget, cap);
    if (!targetValidation.valid) {
        return buildSuspendedResult(targetValidation.reason, { cap, minutesPerUnit });
    }
    const target = targetValidation.target;

    // Empty maxStaminaAt identifies a game without a saved forecast even if a placeholder date exists.
    if (!game?.maxStaminaAt || !game?.dateMaxStamina) {
        return buildSuspendedResult(TARGET_RESIN_SUSPEND_REASONS.MISSING_FORECAST, { target, cap, minutesPerUnit });
    }

    const fullMs = new Date(game.dateMaxStamina).getTime();
    if (!Number.isFinite(fullMs)) {
        return buildSuspendedResult(TARGET_RESIN_SUSPEND_REASONS.INVALID_FORECAST, { target, cap, minutesPerUnit });
    }

    const nowMs = new Date(now).getTime();
    if (!Number.isFinite(nowMs)) {
        return buildSuspendedResult(TARGET_RESIN_SUSPEND_REASONS.INVALID_CLOCK, { target, cap, minutesPerUnit });
    }

    const targetMs = fullMs - (cap - target) * minutesPerUnit * MS_PER_MINUTE;
    const targetAt = new Date(targetMs);
    const diffMs = targetMs - nowMs;

    if (diffMs <= 0) {
        return {
            status: TARGET_RESIN_STATUS.REACHED,
            target,
            cap,
            minutesPerUnit,
            targetAt,
            remainingMs: 0,
            remainingMinutes: 0,
            isReached: true,
            reason: null,
        };
    }

    return {
        status: TARGET_RESIN_STATUS.COUNTING,
        target,
        cap,
        minutesPerUnit,
        targetAt,
        remainingMs: diffMs,
        remainingMinutes: Math.ceil(diffMs / MS_PER_MINUTE),
        isReached: false,
        reason: null,
    };
}

/**
 * Formats remaining milliseconds into a compact countdown string.
 */
export function formatTargetResinRemaining(remainingMs) {
    if (remainingMs === null || remainingMs === undefined || !Number.isFinite(Number(remainingMs))) return '';
    const ms = Number(remainingMs);
    if (ms <= 0) return 'Alvo atingido';

    const totalMinutes = Math.ceil(ms / MS_PER_MINUTE);
    const days = Math.floor(totalMinutes / MINUTES_PER_DAY);
    const hours = Math.floor((totalMinutes % MINUTES_PER_DAY) / MINUTES_PER_HOUR);
    const minutes = totalMinutes % MINUTES_PER_HOUR;

    if (days > 0) return `${days}d ${hours}h ${String(minutes).padStart(2, '0')}min`;
    if (hours > 0) return `${hours}h ${String(minutes).padStart(2, '0')}min`;
    return `${minutes}min`;
}

/**
 * Formats the predicted target instant in the local timezone.
 * Uses `HH:mm` for the same local calendar day as `now`, or `DD/MM HH:mm` otherwise.
 */
export function formatTargetResinAt(targetAt, now = new Date()) {
    if (!targetAt) return '';
    const targetDate = new Date(targetAt);
    if (!Number.isFinite(targetDate.getTime())) return '';

    const hours = String(targetDate.getHours()).padStart(2, '0');
    const minutes = String(targetDate.getMinutes()).padStart(2, '0');

    const nowDate = new Date(now);
    const isSameLocalDay = Number.isFinite(nowDate.getTime())
        && targetDate.getFullYear() === nowDate.getFullYear()
        && targetDate.getMonth() === nowDate.getMonth()
        && targetDate.getDate() === nowDate.getDate();

    if (isSameLocalDay) return `${hours}:${minutes}`;

    const day = String(targetDate.getDate()).padStart(2, '0');
    const month = String(targetDate.getMonth() + 1).padStart(2, '0');
    return `${day}/${month} ${hours}:${minutes}`;
}

/**
 * Builds user-facing labels for a countdown result object.
 */
export function formatTargetResinCountdown(countdown, now = new Date()) {
    if (!countdown || countdown.status === TARGET_RESIN_STATUS.UNSET) {
        return {
            statusText: '',
            predictedAtText: '',
            remainingText: '',
            displayText: '',
        };
    }

    if (countdown.status === TARGET_RESIN_STATUS.SUSPENDED) {
        const message = 'Previsão suspensa. Confira a resina e os parâmetros do jogo.';
        return {
            statusText: message,
            predictedAtText: '',
            remainingText: '',
            displayText: message,
        };
    }

    const predictedAtText = formatTargetResinAt(countdown.targetAt, now);

    if (countdown.status === TARGET_RESIN_STATUS.REACHED) {
        return {
            statusText: 'Alvo atingido',
            predictedAtText,
            remainingText: 'Alvo atingido',
            displayText: 'Alvo atingido',
        };
    }

    const remainingText = formatTargetResinRemaining(countdown.remainingMs);
    return {
        statusText: `Faltam ${remainingText}`,
        predictedAtText,
        remainingText,
        displayText: `Faltam ${remainingText} (${predictedAtText})`,
    };
}
