# ADR: Padronização de Favicon e Ícones de Ações (Issue #9)

- **Status:** Proposta (auditoria concluída; sem alteração de produção nesta etapa)
- **Referência:** [Issue #9 — Atualizar favicon e padronizar ícones de ações](https://github.com/cristianworth/GachaManagement-cloud/issues/9) · Roadmap C · 1
- **Escopo deste documento:** Auditar favicons, assets de marca, caminhos relativos para GitHub Pages (`/GachaManagement-cloud/`), ícones de ações (`salvar`, `editar`, `excluir`, `atualizar`, `navegar`), nomes acessíveis e legibilidade em desktop e celular, definindo a decisão arquitetural e o plano de padronização.

---

## 1. Auditoria de Favicons e Assets Relacionados

| Item | Localização atual | Estado / Observação | Compatibilidade GitHub Pages (`/GachaManagement-cloud/`) |
| :--- | :--- | :--- | :--- |
| `<link rel="icon" type="image/svg+xml" href="img/brand-lotus.svg">` | `index.html` (linha 25) | Ativo. Aponta para `img/brand-lotus.svg` (939 bytes, `viewBox="0 0 64 64"`, `role="img"`, `aria-label="Lótus da Nilou"`). | **Compatível.** Caminho relativo sem `/` inicial; resolve sobre `<base href="/GachaManagement-cloud/">` (produção) e `<base href="/GachaManagement-cloud/demo/">` (demo). |
| `<base href="...">` dinâmico | `index.html` (linhas 10–22) | Define `/<repo>/` quando `hostname.includes('github.io')` e `/` nos demais ambientes. | **Compatível.** Garante resolução de `img/...`, `css/...` e `js/...` em subdiretórios. |
| `404.html` | `404.html` (linhas 1–20) | Página mínima de redirecionamento SPA; não declara `<link rel="icon">`. | **Compatível.** Redireciona imediatamente para `${routeBase}/#${path}`. |
| Build da demo (`buildDemo.js`) | `scripts/buildDemo.js` (linhas 56–82) | Reaproveita `index.html`, substitui `<base>` por `/GachaManagement-cloud/demo/` e copia `img/`. | **Compatível.** Mantém `href="img/brand-lotus.svg"`. |
| Build do Pages (`buildPages.js`) | `scripts/buildPages.js` (linhas 9–22) | Copia `img/`, `index.html`, `404.html` e o subdiretório `demo/`. | **Compatível.** |
| `img/favicon.ico` | `img/favicon.ico` | **Não referenciado** em nenhum HTML/JS. Tamanho atual: **1.585.274 bytes (~1,51 MiB)**. | Inativo; é copiado em todo build de Pages/Demo porque `buildPages.js` e `buildDemo.js` copiam `img/` integralmente. |
| `<link rel="apple-touch-icon">` | Ausente em `index.html` | Sem ícone PNG 180×180 dedicado para tela inicial iOS/Android. | Pendente para a etapa de implementação. |
| Web App Manifest (`manifest.webmanifest`) | Ausente | Sem manifest declarado em `index.html`. | Opcional; caso adotado, usar `start_url: "./"` e `icons` relativos. |
| Marca na barra lateral | `js/ui/appShell.js` (linha 12) | `<img class="app-brand-mark" src="${Router.BASE_PATH}/img/brand-lotus.svg" width="28" height="28" alt="" aria-hidden="true">` | **Compatível.** `Router.BASE_PATH` vem de `getAppBasePath(window.location)` (`js/utils/appPaths.js`). |

### Achados principais de favicon
1. **Consistência entre páginas:** Como a aplicação é uma SPA servida por `index.html` (e `404.html` apenas redireciona), o `<link rel="icon">` já é único e consistente em produção e na demo.
2. **Peso morto em `img/favicon.ico`:** O arquivo legado de ~1,51 MiB não está referenciado, mas ainda é empacotado nos artefatos estáticos.
3. **Fallback de navegadores / mobile:** Falta um fallback leve (`.ico` compacto multi-resolução e/ou PNG 180×180 para `apple-touch-icon`) para ambientes que não renderizam favicon SVG.

---

## 2. Auditoria de Ícones de Ações e Navegação

Atualmente coexistem **dois padrões visuais** no projeto:
- **SVG inline (`viewBox="0 0 24 24"`, `stroke="currentColor"`):** usado na navegação principal (`js/ui/appShell.js`) e no botão de notificações (`index.html`).
- **Caracteres Unicode / entidades HTML em `.button-icon` (ou texto cru):** usados nos botões de ação de formulários, tabelas e paginação.

| Categoria | Controle / ID | Localização | Ícone atual | Nome acessível atual | Observação |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Salvar** | `#submitGameForm`, `#submitTaskForm` | `index.html:178, 344` | `&#10003;` (`✓`) em `.button-icon` | Texto visível `Save / Update` (`aria-hidden="true"` no ícone) | Consistente entre formulários. |
| **Salvar** | `#save-game-${id}` | `js/ui/gameUI.js:268` | `&#10003;` (`✓`) em `.button-icon` | Texto visível `Save` (`aria-hidden="true"` no ícone) | Consistente com formulários. |
| **Salvar** | `#saveProfileGamesBtn` | `index.html:68` | Sem ícone | Texto visível `Salvar seleção` | Falta ícone de confirmação (`check`). |
| **Salvar** | `approveButton` | `js/ui/eventReviewUI.js:104` | Sem ícone | Texto visível `Aprovar prazo` | Falta ícone de confirmação (`check`). |
| **Editar** | `#edit-game-${id}`, `#edit-task-${id}` | `js/ui/gameUI.js:279`, `js/ui/taskUI.js:246` | `&#9998;` (`✎`) em `.button-icon` | Texto visível `Edit` (`aria-hidden="true"` no ícone) | Glifo `✎` varia entre fontes/SOs. |
| **Excluir** | `#delete-game-${id}`, `#delete-task-${id}` | `js/ui/gameUI.js:280`, `js/ui/taskUI.js:247` | `&#128465;` (`🗑`) em `.button-icon` | Texto visível `Delete` (`aria-hidden="true"` no ícone) | `U+1F5D1` frequentemente renderiza como emoji colorido ou falha de glifo no desktop/mobile. |
| **Excluir / Ignorar** | `#delete-task-${id}` (evento), `ignoreButton` | `js/ui/taskUI.js:247`, `js/ui/eventReviewUI.js:106–112` | `&#8856;` / `\u2298` (`⊘`) em `.button-icon` | Texto visível `Ignorar` (`aria-hidden="true"` no ícone) | Símbolo matemático sujeito a variação de fonte. |
| **Atualizar** | `#agendaRefresh` | `index.html:115` | Sem ícone | Texto visível `Atualizar calendário` | Falta ícone de atualização (`refresh`). |
| **Atualizar** | `#restore-deadline-${id}` | `js/ui/taskUI.js:248` | Sem ícone | Texto visível `Usar prazo da API` | Ação de ressincronização sem ícone. |
| **Atualizar** | `#gameListRetry`, `#taskListRetry` | `index.html:86, 205` | Sem ícone | Texto visível `Tentar novamente` | Opcional alinhar com ícone `refresh`. |
| **Navegar** | `.app-nav a` (Games, Tasks) e `.app-settings > summary` | `js/ui/appShell.js:17–18, 22` | `<svg class="app-nav-symbol" viewBox="0 0 24 24">` | Texto visível (`aria-label="Configurações"` no `<summary>`; texto oculto em `<=720px`) | Padrão visual de referência do projeto. |
| **Navegar** | `#notificationsButton` | `index.html:55–58`, `js/ui/gameNotifications.js:122` | `<svg viewBox="0 0 24 24" width="20" height="20">` | `aria-label="Notificações..."` + texto oculto em `<=720px` | Padrão consistente com a barra lateral. |
| **Navegar** | `#backToGamesBtn`, `#backToTasksBtn` | `index.html:148, 298` | `&#8592;` (`←`) em `.button-icon` | Texto visível `Back to Games` / `Back to Tasks` (`aria-hidden="true"` no ícone) | Seta textual com `aria-hidden`. |
| **Navegar** | `#backToTasksFromEventsBtn`, `#backToEventGamesBtn` | `index.html:279, 288` | `←` literal no texto do botão | `← Back to Tasks` / `← Selecionar outro jogo` | **Problema de acessibilidade:** `←` não está isolado com `aria-hidden="true"`, sendo lido por leitores de tela. |
| **Navegar** | `#cancelProfileGamesBtn` | `index.html:69` | Sem ícone | Texto visível `Voltar` | Sem ícone de retorno (`arrow-left`). |
| **Navegar** | `#agendaPreviousMonth`, `#agendaNextMonth`, `#taskPreviousMonth`, `#taskNextMonth` | `index.html:126, 128, 212, 214` | `‹` / `›` como texto | `aria-label="Mês anterior"` / `"Próximo mês"` | **Alvo de toque reduzido:** `.agenda-month-nav button` tem `min-height: 36px; min-width: 36px` (`css/sangonomiya.css:118`). |
| **Navegar** | `#taskPreviousPage`, `#taskNextPage` | `index.html:254–255` | Sem ícone | Texto visível `Anterior` / `Próxima` | Opcional chevron discreto. |
| **Favoritar** | `#favorite-task-${id}` | `js/ui/taskUI.js:259–263` | `★` / `☆` | `aria-pressed` + `aria-label="Favoritar/Desfavoritar ..."` + `title` | Alvo `42×42px` no mobile (`css/sangonomiya.css:375`). |

---

## 3. Critérios de Acessibilidade e Legibilidade (Desktop e Celular)

1. **Nomes acessíveis obrigatórios:**
   - Todo ícone decorativo acompanhado de texto visível deve possuir `aria-hidden="true"` (corrigindo `#backToTasksFromEventsBtn` e `#backToEventGamesBtn`).
   - Todo botão somente-ícone — ou cujo texto seja ocultado via CSS em `<=720px` (`.app-settings > summary`, `.notifications-trigger`) — deve manter `aria-label` claro em português/inglês coerente com o rótulo do botão.
   - Controles de alternância (`#favorite-task-${id}`, `#agendaMonthView`, `#taskMonthView`) preservam `aria-pressed`.
2. **Legibilidade e contraste:**
   - Ícones em SVG inline devem usar `fill="none"`, `stroke="currentColor"`, `stroke-width="1.8"`, `stroke-linecap="round"`, `stroke-linejoin="round"` (alinhados a `.app-nav-symbol` e `#notificationsButton`), herdando automaticamente as cores de contraste do tema (`#fff` em `.button-add`/`.button-save`, `var(--lagoon-deep)` em `.button-neutral`/`.button-edit`, `#9a4967` em `.button-delete`).
   - Evitar emojis/símbolos Unicode de largura variável (`&#128465;`, `&#9998;`, `&#8856;`) que sofrem fallback de fonte no Android/iOS/Windows.
3. **Alvos de toque e proporção:**
   - Desktop: ícones de ação em `16×16px` (`1em` alinhado ao texto com `inline-flex` e `gap: 6px`), navegação lateral em `22×22px`.
   - Celular (`@media(max-width:720px)`): manter todos os botões de ação e navegação com `min-height: 42px` (e `min-width: 42px` para botões somente-ícone, elevando `.agenda-month-nav button` de `36px` para `42px`).

---

## 4. Decisão Arquitetural (ADR)

1. **Favicon e ícones de plataforma:**
   - Manter `img/brand-lotus.svg` como ícone principal (`<link rel="icon" type="image/svg+xml" href="img/brand-lotus.svg">`).
   - Na etapa de implementação, substituir o `img/favicon.ico` legado (~1,51 MiB) por um `.ico` compacto (16×16 e 32×32) e adicionar `img/apple-touch-icon.png` (180×180), sempre com caminhos relativos sem `/` inicial em `index.html`.
2. **Biblioteca própria mínima de ícones SVG inline (sem dependências externas):**
   - Preservar a stack HTML/CSS/JS pura sem adicionar frameworks ou pacotes de ícones.
   - Centralizar os SVGs das ações principais (`save`/`check`, `edit`/`pencil`, `delete`/`trash`, `ignore`/`ban`, `refresh`, `back`/`arrow-left`, `prev`/`chevron-left`, `next`/`chevron-right`) no helper leve `js/utils/actionIconsMap.js` (ou marcação equivalente nos controles estáticos do `index.html`), todos com `viewBox="0 0 24 24"` e `aria-hidden="true"`.
   - O ícone de favoritar (`★` / `☆` em `#favorite-task-${id}`) permanece intencionalmente fora de `ACTION_ICONS` por possuir estado preenchido e alternância semântica com `aria-pressed`, fora do padrão `fill="none"` das ações de traço único.
3. **Compatibilidade com rotas e builds estáticos:**
   - Qualquer asset referenciado via HTML usa caminho relativo (`img/...`); qualquer asset montado via JS usa `${Router.BASE_PATH}/img/...` ou `new URL('../../img/...', import.meta.url)` (como em `js/ui/eventCover.js`).

---

## 5. Plano de Padronização (Próxima Etapa)

1. **Assets de favicon:** substituir `img/favicon.ico` por versão otimizada (< 20 KB), gerar `img/apple-touch-icon.png` (180×180) a partir de `img/brand-lotus.svg` e declarar ambos em `index.html` com caminhos relativos.
2. **Helper de ícones de ação:** adotar o módulo de ícones SVG em `js/utils/actionIconsMap.js` e aplicar nos botões de `gameUI.js`, `taskUI.js`, `eventReviewUI.js` e `index.html` (cobrindo salvar, editar, excluir, ignorar, atualizar e navegar).
3. **Acessibilidade e CSS responsivo:** envolver as setas de `#backToTasksFromEventsBtn` e `#backToEventGamesBtn` em `<span class="button-icon" aria-hidden="true">`, alinhar `.button-icon svg` com `inline-flex`, e ajustar `.agenda-month-nav button` para `min-height: 42px; min-width: 42px` em `@media(max-width:720px)`.
4. **Validação:** manter e expandir `tests/iconsFaviconAudit.test.mjs` para verificar os novos assets, ausência de glifos Unicode legados nos botões de ação e preservação dos contratos de caminho relativo do GitHub Pages.
