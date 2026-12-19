// js/utils/taskPagination.js
//
// Pure parameter normalization/validation and response mapping for Supabase task pagination.

import RefreshTypeEnum from '../enums/RefreshTypeEnum.js';
import { taskFromRow } from '../database/mappers/taskMapper.js';

export const DEFAULT_TASK_PAGE_LIMIT = 20;
export const MIN_TASK_PAGE_LIMIT = 1;
export const MAX_TASK_PAGE_LIMIT = 100;
export const MAX_TASK_PAGE_OFFSET = 10000;

const VALID_INTERVAL_PRESET_IDS = new Set(RefreshTypeEnum.presets.map(preset => preset.id));

function parseOptionalInt(value) {
    if (value === undefined || value === null || value === '') return null;
    const numeric = Number(value);
    return Number.isInteger(numeric) ? numeric : NaN;
}

function normalizeLimit(rawLimit) {
    if (rawLimit === undefined || rawLimit === null || rawLimit === '') return DEFAULT_TASK_PAGE_LIMIT;
    const numeric = Number(rawLimit);
    if (!Number.isFinite(numeric)) return DEFAULT_TASK_PAGE_LIMIT;
    const truncated = Math.trunc(numeric);
    if (truncated < MIN_TASK_PAGE_LIMIT) return DEFAULT_TASK_PAGE_LIMIT;
    return Math.min(MAX_TASK_PAGE_LIMIT, truncated);
}

function normalizeOffset(rawOffset, rawPage, limit) {
    if (rawOffset !== undefined && rawOffset !== null && rawOffset !== '') {
        const numeric = Number(rawOffset);
        if (!Number.isFinite(numeric)) return 0;
        return Math.min(MAX_TASK_PAGE_OFFSET, Math.max(0, Math.trunc(numeric)));
    }
    const pageNumeric = Number(rawPage);
    const safePage = Number.isFinite(pageNumeric) && pageNumeric >= 1 ? Math.trunc(pageNumeric) : 1;
    return Math.min(MAX_TASK_PAGE_OFFSET, (safePage - 1) * limit);
}

/**
 * Resolves the effective filter preset ID for either a domain task or a raw DB row.
 * Preserves legacy `refresh_type = 6` with `repeat_days = 31 | null` -> preset `8` (Custom),
 * while `refresh_type = 10` resolves to preset `10` (CalendarMonthMiddle).
 */
export function resolveTaskIntervalPreset(taskOrRow) {
    if (!taskOrRow || typeof taskOrRow !== 'object') return null;
    const refreshType = taskOrRow.refreshType ?? taskOrRow.refresh_type;
    if (!Number.isInteger(refreshType)) return null;
    const repeatDays = taskOrRow.repeatDays !== undefined
        ? taskOrRow.repeatDays
        : taskOrRow.repeat_days ?? null;
    return RefreshTypeEnum.getPresetId({ refreshType, repeatDays });
}

/**
 * Validates explicit pagination and filter parameters against safe bounds.
 */
export function validateTaskPageParams({ offset, limit, page, pageSize, interval, gameId } = {}) {
    const errors = [];

    const parsedOffset = parseOptionalInt(offset);
    if (parsedOffset !== null && (!Number.isInteger(parsedOffset) || parsedOffset < 0 || parsedOffset > MAX_TASK_PAGE_OFFSET)) {
        errors.push(`p_offset must be an integer between 0 and ${MAX_TASK_PAGE_OFFSET}`);
    }

    const parsedLimit = parseOptionalInt(limit);
    if (parsedLimit !== null && (!Number.isInteger(parsedLimit) || parsedLimit < MIN_TASK_PAGE_LIMIT || parsedLimit > MAX_TASK_PAGE_LIMIT)) {
        errors.push(`p_limit must be an integer between ${MIN_TASK_PAGE_LIMIT} and ${MAX_TASK_PAGE_LIMIT}`);
    }

    const parsedPage = parseOptionalInt(page);
    if (parsedPage !== null && (!Number.isInteger(parsedPage) || parsedPage < 1)) {
        errors.push('page must be an integer >= 1');
    }

    const parsedPageSize = parseOptionalInt(pageSize);
    if (parsedPageSize !== null && (!Number.isInteger(parsedPageSize) || parsedPageSize < MIN_TASK_PAGE_LIMIT || parsedPageSize > MAX_TASK_PAGE_LIMIT)) {
        errors.push(`pageSize must be an integer between ${MIN_TASK_PAGE_LIMIT} and ${MAX_TASK_PAGE_LIMIT}`);
    }

    const parsedInterval = parseOptionalInt(interval);
    if (parsedInterval !== null && !VALID_INTERVAL_PRESET_IDS.has(parsedInterval)) {
        errors.push('p_interval must be a valid RefreshTypeEnum preset id');
    }

    const parsedGameId = parseOptionalInt(gameId);
    if (parsedGameId !== null && (!Number.isInteger(parsedGameId) || parsedGameId <= 0)) {
        errors.push('p_game_id must be a positive integer');
    }

    return { valid: errors.length === 0, errors };
}

/**
 * Normalizes UI pagination/filter inputs into safe RPC parameters.
 */
export function normalizeTaskPageParams({
    profileId = null,
    page = 1,
    pageSize,
    offset,
    limit,
    gameId = null,
    interval = null,
    hideCompleted = false,
} = {}) {
    const p_limit = normalizeLimit(limit ?? pageSize);
    const p_offset = normalizeOffset(offset, page, p_limit);

    const parsedGameId = parseOptionalInt(gameId);
    const p_game_id = Number.isInteger(parsedGameId) && parsedGameId > 0 ? parsedGameId : null;

    const parsedInterval = parseOptionalInt(interval);
    const p_interval = VALID_INTERVAL_PRESET_IDS.has(parsedInterval) ? parsedInterval : null;

    const p_profile_id = typeof profileId === 'string' && profileId.trim() ? profileId.trim() : null;

    return {
        p_profile_id,
        p_offset,
        p_limit,
        p_game_id,
        p_interval,
        p_hide_completed: Boolean(hideCompleted),
    };
}

/**
 * Maps a paginated RPC response (or empty result set) into a consistent UI page state.
 */
export function mapTaskPageResponse(response, { offset = 0, limit = DEFAULT_TASK_PAGE_LIMIT } = {}) {
    const pageSize = normalizeLimit(limit);
    const requestedOffset = normalizeOffset(offset, 1, pageSize);

    let rawItems = [];
    let rawTotal = 0;

    if (Array.isArray(response)) {
        rawItems = response;
        rawTotal = response.length > 0
            ? (response[0]?.total_count ?? response[0]?.totalCount ?? response.length)
            : 0;
    } else if (response && typeof response === 'object') {
        rawItems = Array.isArray(response.items) ? response.items : [];
        rawTotal = response.total_count ?? response.totalCount ?? 0;
    }

    const items = rawItems.map(taskFromRow).filter(Boolean);
    const parsedTotal = Number(rawTotal);
    const totalCount = Number.isFinite(parsedTotal) && parsedTotal > 0 ? Math.trunc(parsedTotal) : 0;
    const pageCount = Math.max(1, Math.ceil(totalCount / pageSize));
    const requestedPage = Math.floor(requestedOffset / pageSize) + 1;
    const page = totalCount === 0 ? 1 : Math.min(requestedPage, pageCount);
    const resolvedOffset = totalCount === 0 ? 0 : (page - 1) * pageSize;

    return {
        items,
        totalCount,
        page,
        pageSize,
        pageCount,
        offset: resolvedOffset,
        hasPrevious: page > 1,
        hasNext: page < pageCount,
        needsRefetch: totalCount > 0 && requestedOffset >= totalCount,
    };
}
