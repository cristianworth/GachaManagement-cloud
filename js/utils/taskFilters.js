import RefreshTypeEnum from '../enums/RefreshTypeEnum.js';
import { createTaskNameMatcher } from './taskNameSearch.js';

export function filterTasks(tasks, filters = {}) {
    if (!Array.isArray(tasks)) return [];
    const { gameId = '', interval = '', hideCompleted = false, query = '' } = filters ?? {};
    const hasGameId = gameId !== '' && gameId !== null && gameId !== undefined;
    const hasInterval = interval !== '' && interval !== null && interval !== undefined;
    const matchesName = createTaskNameMatcher(query);

    return tasks.filter(task =>
        Boolean(task) &&
        (!hasGameId || String(task.gameId) === String(gameId)) &&
        (!hasInterval || String(RefreshTypeEnum.getPresetId(task)) === String(interval)) &&
        (!hideCompleted || !task.isDone) &&
        matchesName(task));
}

export function sortTasks(tasks) {
    if (!Array.isArray(tasks)) return [];
    const deadline = task => {
        const instant = task?.expirationDate ? new Date(task.expirationDate).getTime() : NaN;
        return Number.isFinite(instant) ? instant : Infinity;
    };
    return [...tasks].sort((a, b) => Number(Boolean(b?.isFavorite)) - Number(Boolean(a?.isFavorite))
        || deadline(a) - deadline(b) || Number(a?.id) - Number(b?.id));
}
