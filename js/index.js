// js/index.js
import Router from './utils/router.js';
import { initializeDatabase } from './database/dbInit.js';
import { isSupabaseConfigured } from './config/supabase.config.js';
import { initializeGameForm, initializeTaskForm } from './ui/formHandler.js';
import { populateGameDropDown, populateRefreshTypeDropDown } from './ui/dropdownHandler.js';
import { initializeNumberInputValidation } from './ui/inputValidation.js';
import { withLoading } from './ui/loadingState.js';
import { initializeProfiles } from './ui/profileUI.js';
import { populateInitialGames } from './database/gameDB.js';
import { initializeAppShell } from './ui/appShell.js';
import { initializeGameNotifications, refreshGameNotifications } from './ui/gameNotifications.js';
import { initializeSyncStatus } from './ui/silentRefresh.js';

let initializationPromise;
export function initializeApplication() {
  // A delayed entry point can start after DOM readiness; initialize the shared UI only once.
  initializationPromise ??= bootApplication();
  return initializationPromise;
}

async function bootApplication() {
  initializeAppShell();
  initializeSyncStatus();
  if (!isSupabaseConfigured()) {
    showConfigWarning();
    return;
  }

  try {
    await withLoading('Carregando...', async () => {
        await withTimeout(populateInitialGames());
        if (!await withTimeout(initializeProfiles())) return;
        initializeGameNotifications();
        // Garante que o banco esteja semeado/atualizado antes da primeira renderização.
        await withTimeout(initializeDatabase());

        // Aguarda a primeira rota e seus dados antes de liberar a tela.
        await withTimeout(Router.init());
        await refreshGameNotifications();

        initializeGameForm();
        initializeTaskForm();
        await populateGameDropDown();
        populateRefreshTypeDropDown();
        initializeNumberInputValidation();
    });
  } catch (error) {
    console.error('Falha ao carregar a aplicação:', error);
    showLoadingError();
  }
}

document.addEventListener('DOMContentLoaded', initializeApplication);

function withTimeout(promise, timeout = 15000) {
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      setTimeout(() => reject(new Error('Tempo limite de carregamento excedido.')), timeout);
    })
  ]);
}

function showLoadingError() {
  const message = document.createElement('div');
  message.className = 'loading-error';
  message.setAttribute('role', 'alert');
  const text = document.createElement('p');
  text.textContent = 'Não foi possível carregar os dados. Verifique sua conexão e tente novamente.';
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.className = 'button-neutral';
  retry.textContent = 'Tentar novamente';
  retry.addEventListener('click', () => window.location.reload());
  message.append(text, retry);
  document.body.prepend(message);
}

function showConfigWarning() {
  const message = document.createElement('div');
  message.style.cssText =
    'margin:20px;padding:16px;border:1px solid #f5c000;background:#fff8e1;border-radius:8px;font-family:Arial,sans-serif;';
  message.innerHTML =
    '<strong>Banco de dados não configurado.</strong><br>' +
    'Preencha <code>SUPABASE_URL</code> e <code>SUPABASE_ANON_KEY</code> em ' +
    '<code>js/config/supabase.config.js</code> e execute <code>db/schema.sql</code> no Supabase. ' +
    'Veja o passo a passo no <code>README.md</code>.';
  document.body.prepend(message);
}
