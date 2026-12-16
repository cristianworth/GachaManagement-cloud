import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

export const PAGES_ORIGIN = 'https://cristianworth.github.io';

export const PAGES_ROUTES = [
    { path: '/GachaManagement-cloud/', assets: ['href="css/styles.css"', 'src="js/index.js"'] },
    { path: '/GachaManagement-cloud/demo/', assets: ['href="demo/demo.css"', 'src="demo/bootstrap.js"'] }
];

const routeUrl = (origin, path) => new URL(path, origin).href;
const contentType = response => response.headers?.get('content-type') ?? '';

export async function verifyPagesLive({ fetcher = globalThis.fetch, origin = PAGES_ORIGIN, routes = PAGES_ROUTES } = {}) {
    if (typeof fetcher !== 'function') throw new TypeError('A fetch function is required.');
    const checks = await Promise.all(routes.map(async route => {
        const url = routeUrl(origin, route.path);
        const errors = [];
        let status = null;
        try {
            const response = await fetcher(url);
            status = response.status;
            if (status !== 200) errors.push(`HTTP ${status}`);
            const type = contentType(response);
            if (!/^text\/html(?:;|$)/i.test(type)) errors.push(`Content-Type ${type || '(missing)'}`);
            if (!errors.length) {
                const html = await response.text();
                for (const asset of route.assets) if (!html.includes(asset)) errors.push(`missing critical asset reference ${asset}`);
            }
        } catch (error) {
            errors.push(`request failed: ${error instanceof Error ? error.message : String(error)}`);
        }
        return { url, status, errors };
    }));
    const failures = checks.filter(check => check.errors.length);
    if (failures.length) {
        const evidence = failures.map(({ url, status, errors }) => `- ${url} (HTTP ${status ?? 'no response'}): ${errors.join('; ')}`).join('\n');
        throw new Error(`GitHub Pages verification failed:\n${evidence}`);
    }
    return checks;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        const checks = await verifyPagesLive();
        for (const check of checks) console.log(`OK ${check.url} (HTTP ${check.status})`);
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
