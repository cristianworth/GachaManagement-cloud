import { getSelectedProfileId } from '../services/profileSession.js';
import { isLoading } from './loadingState.js';

const REFRESH_INTERVAL = 6 * 60_000;
const DEFER_INTERVAL = 15_000;
let active = null;
let refreshing = false;
let statusWindow = null;
let lastStatus = null;

function showStatus(state, text) {
    const indicator = statusWindow?.document.getElementById('syncStatusIndicator');
    if (!indicator) return;
    indicator.dataset.state = state;
    indicator.textContent = text;
    indicator.hidden = false;
}

export function initializeSyncStatus() {
    if (statusWindow === window) return;
    statusWindow = window;
    lastStatus = null;
    const updateConnection = () => {
        if (!window.navigator.onLine) {
            lastStatus = { state: 'stale', text: 'Aguardando atualização dos dados' };
            showStatus('offline', 'Sem conexão — exibindo dados salvos');
        }
        else if (lastStatus) showStatus(lastStatus.state, lastStatus.text);
        else showStatus('stale', 'Aguardando atualização dos dados');
    };
    window.addEventListener('offline', updateConnection);
    window.addEventListener('online', updateConnection);
    if (!window.navigator.onLine) updateConnection();
}

function recordStatus(state, text) {
    lastStatus = { state, text };
    if (statusWindow.navigator.onLine) showStatus(state, text);
}

export function stopSilentRefresh() {
    const context = active;
    active = null;
    if (!context) return;
    context.window.clearTimeout(context.timer);
    context.document.removeEventListener('visibilitychange', context.onVisibility);
}

function canApply(context) {
    const focused = context.document.activeElement;
    return active === context && !context.document.hidden
        && context.page.style.display !== 'none'
        && context.profile === getSelectedProfileId()
        && !isLoading() && !context.isBusy()
        && !context.document.querySelector('dialog[open], .swal2-container')
        && !focused?.matches('input, textarea, select, [contenteditable="true"]');
}

function schedule(context, delay = context.dueAt - Date.now()) {
    context.window.clearTimeout(context.timer);
    if (active !== context || context.document.hidden) return;
    context.timer = context.window.setTimeout(() => refresh(context), Math.max(0, delay));
}

async function refresh(context) {
    if (active !== context) return;
    if (context.page.style.display === 'none' || context.profile !== getSelectedProfileId()) {
        stopSilentRefresh();
        return;
    }
    if (context.document.hidden) return;
    if (Date.now() < context.dueAt) { schedule(context); return; }
    if (refreshing || !canApply(context)) { schedule(context, DEFER_INTERVAL); return; }
    refreshing = true;
    let result = false;
    try {
        // Recheck after the read: typing, navigation or a save may have started meanwhile.
        result = await context.read(() => canApply(context));
    } catch (error) {
        console.error('Failed to refresh saved data:', error);
    } finally {
        refreshing = false;
        if (active && active.page === context.page && active.profile === context.profile
            && context.profile === getSelectedProfileId() && context.page.style.display !== 'none') {
            if (result === true) {
                const time = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
                recordStatus('updated', `Atualizado às ${time}`);
            } else if (result === false) {
                recordStatus('stale', 'Falha ao atualizar em segundo plano');
            }
        }
        if (active === context) {
            // A deferred render retries locally; failed reads wait a full interval.
            if (result !== null) context.dueAt = Date.now() + REFRESH_INTERVAL;
            schedule(context, result === null ? DEFER_INTERVAL : undefined);
        }
    }
}

export function startSilentRefresh(pageName, read, isBusy = () => false) {
    initializeSyncStatus();
    const page = document.querySelector(`[data-page="${pageName}"]`);
    if (!page || page.style.display === 'none' || !getSelectedProfileId()) return;
    stopSilentRefresh();
    const context = { page, read, isBusy, window, document, profile: getSelectedProfileId(),
        dueAt: Date.now() + REFRESH_INTERVAL, timer: null, onVisibility: null };
    context.onVisibility = () => schedule(context);
    active = context;
    document.addEventListener('visibilitychange', context.onVisibility);
    schedule(context);
}
