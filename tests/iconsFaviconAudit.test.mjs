import test from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { getAppBasePath } from '../js/utils/appPaths.js';
import { DEMO_BASE_PATH } from '../scripts/buildDemo.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const readProjectFile = path => readFile(resolve(root, path), 'utf8');

test('index.html uses relative favicon and local asset paths compatible with GitHub Pages base href', async () => {
    const html = await readProjectFile('index.html');
    const doc = new JSDOM(html).window.document;

    const iconLinks = [...doc.querySelectorAll('link[rel="icon"], link[rel="apple-touch-icon"]')];
    assert.ok(iconLinks.length >= 1, 'index.html must declare at least one favicon link');

    const primaryIcon = doc.querySelector('link[rel="icon"]');
    assert.equal(primaryIcon?.getAttribute('type'), 'image/svg+xml');
    assert.equal(primaryIcon?.getAttribute('href'), 'img/brand-lotus.svg');

    const localRefs = [
        ...iconLinks.map(el => el.getAttribute('href')),
        ...[...doc.querySelectorAll('link[rel="stylesheet"]')].map(el => el.getAttribute('href')),
        ...[...doc.querySelectorAll('script[src]')].map(el => el.getAttribute('src')),
    ].filter(ref => ref && !/^https?:\/\//i.test(ref));

    assert.ok(localRefs.length > 0);
    for (const ref of localRefs) {
        assert.ok(!ref.startsWith('/'), `Local asset reference "${ref}" must be relative for GitHub Pages`);
        await access(resolve(root, ref));
    }

    assert.match(html, /window\.location\.hostname\.includes\('github\.io'\)/);
    assert.match(html, /<base href="\/\$\{repo\}\/" \/>/);
});

test('brand-lotus.svg is an accessible SVG asset referenced consistently in index.html and appShell', async () => {
    const svg = await readProjectFile('img/brand-lotus.svg');
    assert.match(svg, /^<svg\b[^>]*viewBox="0 0 64 64"/);
    assert.match(svg, /aria-label="[^"]+"/);

    const appShell = await readProjectFile('js/ui/appShell.js');
    assert.match(appShell, /\$\{Router\.BASE_PATH\}\/img\/brand-lotus\.svg/);
    assert.match(appShell, /class="app-brand"[^>]*aria-label="[^"]+"/);
    assert.match(appShell, /class="app-brand-mark"[^>]*alt=""[^>]*aria-hidden="true"/);

    assert.equal(getAppBasePath({ hostname: 'cristianworth.github.io', pathname: '/GachaManagement-cloud/tasks' }), '/GachaManagement-cloud');
    assert.equal(getAppBasePath({ hostname: 'localhost', pathname: '/tasks' }), '');
});

test('Pages and demo builds preserve relative favicon paths under /GachaManagement-cloud/', async () => {
    assert.equal(DEMO_BASE_PATH, '/GachaManagement-cloud/demo');

    const buildDemoSource = await readProjectFile('scripts/buildDemo.js');
    assert.match(buildDemoSource, /for \(const folder of \['js', 'css', 'img', 'demo'\]\)/);
    assert.match(buildDemoSource, /<base href="\$\{basePath\}\/">/);
    assert.doesNotMatch(buildDemoSource, /href="\/img\//);

    const buildPagesSource = await readProjectFile('scripts/buildPages.js');
    assert.match(buildPagesSource, /for \(const directory of \['js','css','img'\]\)/);
    assert.match(buildPagesSource, /for \(const file of \['index\.html','404\.html'\]\)/);
});

test('navigation and action icon controls preserve accessible names and aria-hidden decorative icons', async () => {
    const html = await readProjectFile('index.html');
    const doc = new JSDOM(html).window.document;

    for (const id of ['agendaPreviousMonth', 'agendaNextMonth', 'taskPreviousMonth', 'taskNextMonth', 'notificationsButton']) {
        const button = doc.getElementById(id);
        assert.ok(button, `Expected button #${id} in index.html`);
        const label = button.getAttribute('aria-label')?.trim();
        assert.ok(label, `Icon button #${id} must define a non-empty aria-label`);
    }

    const notificationsSvg = doc.querySelector('#notificationsButton svg');
    assert.equal(notificationsSvg?.getAttribute('aria-hidden'), 'true');

    const appShell = await readProjectFile('js/ui/appShell.js');
    const navSvgMatches = appShell.match(/<svg class="app-nav-symbol"[^>]*>/g) ?? [];
    assert.equal(navSvgMatches.length, 3);
    for (const tag of navSvgMatches) {
        assert.match(tag, /aria-hidden="true"/);
    }
    assert.match(appShell, /<summary aria-label="Configurações">/);

    for (const file of ['js/ui/gameUI.js', 'js/ui/taskUI.js']) {
        const source = await readProjectFile(file);
        const iconSpans = source.match(/<span class="button-icon"[^>]*>/g) ?? [];
        assert.ok(iconSpans.length >= 2, `${file} must render action button icons`);
        for (const span of iconSpans) {
            assert.match(span, /aria-hidden="true"/);
        }
    }

    const eventReview = await readProjectFile('js/ui/eventReviewUI.js');
    assert.match(eventReview, /ignoreIcon\.className = 'button-icon';\s*ignoreIcon\.setAttribute\('aria-hidden', 'true'\);/);
});
