/**
 * Normalizes text for accent-insensitive, case-insensitive task name search.
 * Decomposes Unicode characters (NFD), strips combining diacritical marks,
 * lowercases, trims edges, and collapses internal whitespace runs.
 */
export function normalizeTaskSearchText(value) {
    if (value === null || value === undefined) return '';
    return String(value)
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim()
        .replace(/\s+/g, ' ');
}

/**
 * Builds a reusable predicate that pre-normalizes the search query once
 * for safe composition with other task filters without re-normalizing per task.
 */
export function createTaskNameMatcher(query) {
    const normalizedQuery = normalizeTaskSearchText(query);
    if (!normalizedQuery) return () => true;
    return task => normalizeTaskSearchText(task?.description).includes(normalizedQuery);
}

/**
 * Returns true when a task's description contains the normalized search query.
 * An empty or whitespace-only query matches every task.
 */
export function matchesTaskName(task, query) {
    return createTaskNameMatcher(query)(task);
}

/**
 * Filters a task list by task name without mutating the input array.
 */
export function filterTasksByName(tasks, query) {
    if (!Array.isArray(tasks)) return [];
    const matchesName = createTaskNameMatcher(query);
    return tasks.filter(matchesName);
}
