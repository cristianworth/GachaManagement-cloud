import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { buildHoyolabAmericaPreview } from '../js/events/hoyolabAmericaPreview.js';

const fixtures = new URL('../tests/fixtures/', import.meta.url);
const reports = new URL('../reports/', import.meta.url);
const read = async file => JSON.parse(await readFile(new URL(file, fixtures), 'utf8'));
const [manifest, posts, quote] = await Promise.all([
    read('manifest.json'), read('hoyolab-posts.json'), read('hoyolab-zzz-quote-control.json'),
]);
const { file, referenceTime } = manifest.zzz;
const snapshot = { game: 'zzz', label: file, referenceTime, calendar: await read(file) };
const report = {
    fixture: { path: 'tests/fixtures/hoyolab-posts.json', captured_at: posts.capturedAt },
    ...buildHoyolabAmericaPreview({ snapshots: [snapshot], postResults: Object.values(posts.posts).map(payload => ({ payload })) }),
    quote_control: {
        fixture: 'tests/fixtures/hoyolab-zzz-quote-control.json', capture: quote.capture,
        ...buildHoyolabAmericaPreview({ snapshots: [quote.snapshot], postResults: quote.postResults }),
    },
};
const escape = value => String(value ?? '—').replaceAll('|', '\\|').replace(/\s*\r?\n\s*/g, ' ');
function comparison(snapshot) {
    const rows = snapshot.rows.map(({ current, proposed, diff }) =>
        `| ${[current.name, diff.start.current, diff.start.proposed, diff.end.current, diff.end.proposed, proposed.status, proposed.provenance?.post_id].map(escape).join(' | ')} |`);
    return [`### ${snapshot.label}`, '', `Relógio fixo: \`${snapshot.referenceTime}\`. Atividades omitidas: ${snapshot.skipped}.`, '',
        '| Atividade | Início atual UTC | Início prévia UTC | Fim atual UTC | Fim prévia UTC | Resultado | Post |',
        '| --- | --- | --- | --- | --- | --- | --- |', ...rows, ''].join('\n');
}
const markdown = [
    '# Prévia offline ZZZ América', '',
    'Reproduza com `node scripts/previewHoyolabAmerica.mjs` na raiz do repositório.', '',
    'A comparação preserva a descoberta atual e propõe horários somente quando jogo, título e edição coincidem e as bases horárias são conhecidas. Server Time usa UTC−5 fixo. Sem evidência suficiente, o resultado permanece `unknown`.', '',
    '## Snapshot congelado', '', ...report.snapshots.map(comparison),
    '## Controle de aspas do post 47893013', '',
    'Aspas tipográficas e retas são normalizadas sem dispensar a correspondência de jogo e edição. Correspondências ambíguas permanecem em revisão.', '',
    ...report.quote_control.snapshots.map(comparison),
].join('\n');
await mkdir(reports, { recursive: true });
await Promise.all([
    writeFile(new URL('hoyolab_america_preview.json', reports), JSON.stringify(report, null, 2) + '\n'),
    writeFile(new URL('hoyolab_america_preview.md', reports), markdown),
]);
