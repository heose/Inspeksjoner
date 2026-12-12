// Claude-siden «Tolk til Argus» (tools/tolk-side.html) mot ekte worker.js med KV i minnet.
// window.claude byttes ut med en stand-in: mcp går til /mcp i worker, sample gir et fast tolkningssvar.
// Kjør: NODE_PATH=$(npm root -g) node tests/tolk-side.test.mjs   (SHOTS=<mappe> lagrer skjermbilder)
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = process.env.SHOTS || '';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tolk-'));
fs.copyFileSync(path.join(root, 'hub/worker.js'), path.join(tmp, 'worker.mjs'));
const worker = (await import(path.join(tmp, 'worker.mjs'))).default;
let fails = 0;
const check = (name, cond, extra = '') => { console.log((cond ? 'ok   ' : 'FEIL ') + name + (cond ? '' : ' ' + extra)); if (!cond) fails++; };

const kv = new Map();
const KV = {
  async get(k) { const e = kv.get(k); return e ? e.v : null; },
  async getWithMetadata(k) { const e = kv.get(k); return { value: e ? e.v : null, metadata: e ? e.m || null : null }; },
  async put(k, v, o = {}) { kv.set(k, { v: String(v), m: o.metadata }); },
  async delete(k) { kv.delete(k); },
  async list({ prefix = '' } = {}) { return { keys: [...kv.keys()].filter(k => k.startsWith(prefix)).sort().map(name => ({ name, metadata: kv.get(name).m })), list_complete: true }; },
};
const KEY = 'mcpnokkel-abcdefghijklmnopqrstuvwxyz';
const ENV = { ARGUS: KV, CODE: 'testkode-1234567890', MCP_KEY: KEY };
const call = (method, p, body) => worker.fetch(new Request('https://hub.test' + p, { method, headers: { 'x-argus-code': ENV.CODE, 'content-type': 'application/json' }, body }), ENV);
const SPR = `{ id: 'spr_a', name: 'Sprinkler Testbygg A', site: 'Testbygg A', months: 1, tl: 'a', history: [{ d: '2026-11-01', v: { 'spr.over': '7.0' } }], sections: [{ id: 'spr', title: 'Sprinkler', items: [
    { id: 'over', type: 'number', label: 'Trykk over', unit: 'bar', dev: 0.3 }, ok('klokke', 'Alarm klokke'), { id: 'anm', type: 'text', label: 'Anmerkninger' } ] }] },
  { id: 'avvik',`;
await call('PUT', '/content', fs.readFileSync(path.join(root, 'tests/dummy-innhold.js'), 'utf8').replace("  { id: 'avvik',", '  ' + SPR));
await call('PUT', '/log/x1', JSON.stringify({ id: 'x1', tpl: 'spr_a', date: '2026-12-03', name: 'Sprinkler', flags: 0, nact: 0 }));

const ANSWER = { rows: [
  { date: '2026-12-02', by: 'OH', answers: { 'spr.over': '7,1', 'spr.klokke': 'Ok', 'spr.anm': 'Alt fint' }, usikker: ['spr.over'] },
  { date: '2026-12-03', by: 'OH', answers: { 'spr.over': '7.2', 'spr.klokke': 'ok' } },
  { date: '2026-12-04', by: '', answers: { 'spr.over': '8.0', 'spr.klokke': { value: 'Ikke OK', note: 'Ringer ikke' }, 'ukjent.punkt': 'x' } },
], kommentar: 'Tre rader, tydelig skrift.' };

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 900, height: 1400 } });
// pdf.js fra cdnjs serveres fra den lokale npm-pakken (samme versjon)
const PDFDIR = process.env.PDFJS_DIR || '/tmp/pdfjs/x/package/build';
await page.route('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/*', r => r.fulfill({ path: path.join(PDFDIR, path.basename(new URL(r.request().url()).pathname)), contentType: 'application/javascript' }));
const errs = []; page.on('pageerror', e => errs.push(String(e))); page.on('console', m => m.type() === 'error' && errs.push(m.text()));
await page.exposeFunction('__mcp', async (body) => {
  const r = await worker.fetch(new Request('https://hub.test/mcp/' + KEY, { method: 'POST', headers: { 'content-type': 'application/json' }, body }), ENV);
  return await r.text();
});
await page.addInitScript(answer => {
  let n = 0; const sent = [];
  const mcp = { async callTool(server, tool, input) {
    if (server !== 'Argus Hub') throw { code: 'server_not_connected' };
    const j = JSON.parse(await window.__mcp(JSON.stringify({ jsonrpc: '2.0', id: ++n, method: 'tools/call', params: { name: tool, arguments: input } })));
    if (j.result.isError) throw { code: 'tool_error', result: j.result, message: j.result.content[0].text };
    if (tool === 'send_kladd') sent.push(JSON.stringify(input).length);
    return { content: j.result.content, structuredContent: j.result.structuredContent, payload: j.result.structuredContent };
  } };
  window.__sent = sent;
  const sample = async () => ({ text: JSON.stringify(answer) });
  sample.json = async (p, o) => { window.__prompt = p; window.__images = (o.images || []).length; window.__calls = (window.__calls || 0) + 1; return window.__ans || answer; };
  sample.limits = async () => ({ maxPromptBytes: 262144, images: { maxCount: window.__max || 5, maxInputBytes: 2e7, mediaTypes: ['image/jpeg'] } });
  window.claude = { use: async name => name === 'mcp' ? mcp : name === 'sample' ? sample : null };
}, ANSWER);
await page.goto('file://' + path.join(root, 'tools/tolk-side.html'));
await page.getByRole('button', { name: 'Koble til Hub' }).click();
await page.waitForFunction(() => !document.getElementById('tpl').disabled);
check('sjekklister lastet', (await page.locator('#tpl option').count()) >= 4);
check('avvik-malen er skjult', !(await page.locator('#tpl option[value=avvik]').count()));
await page.selectOption('#tpl', 'spr_a');
// et ekte JPEG-bilde laget i nettleseren
const png = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 800; c.height = 600; const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 800, 600); g.fillStyle = '#000'; g.font = '40px serif'; g.fillText('02.12 7,1 ok', 40, 100); return c.toDataURL('image/png').split(',')[1]; });
await page.setInputFiles('#file', { name: 'loggbok.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
await page.waitForSelector('.thumb img');
await page.click('#go');
await page.waitForSelector('#res:not([hidden]) .card');
const prompt = await page.evaluate(() => window.__prompt);
check('prompten har punktnøklene og valgene', prompt.includes('spr.over | number') && prompt.includes('valg: Ok / Ikke OK / N/A'));
check('bildet sendes til tolkning', (await page.evaluate(() => window.__images)) === 1);
check('tre kort', (await page.locator('.card').count()) === 3);
const t = await page.locator('#rows').innerText();
check('allerede registrert dato er merket og ikke valgt', t.includes('Finnes fra før') && !(await page.locator('#send1').isChecked()));
check('usikkert felt er merket', (await page.locator('.card').first().locator('.unc').count()) === 1);
check('hopp fra historikk vises', t.includes('siden 02.12.2026') || t.includes('siden 01.11.2026'), t);
if (shots) await page.screenshot({ path: path.join(shots, 'tolk-resultat.png'), fullPage: true });
// rett: ugyldig «ok» på rad 2 er ikke med; rad 3 trykket rettes til 7.4
await page.locator('.card').nth(2).locator('input[aria-label="Trykk over"]').fill('7.4');
await page.locator('.card').nth(2).locator('input[aria-label="Trykk over"]').dispatchEvent('change');
check('sendeknappen teller to', /Send 2 kladder/.test(await page.locator('#send').innerText()));
await page.click('#send');
await page.waitForFunction(() => /sendt/.test(document.getElementById('sendst').textContent));
check('to kladder sendt', (await page.locator('#sendst').innerText()).startsWith('2 kladder sendt'), await page.locator('#sendst').innerText());
const items = (await (await call('GET', '/drafts')).json()).items;
check('Hub har to kladder fra claude', items.length === 2 && items.every(x => x.user === 'claude' && x.templateId === 'spr_a'));
const d = await (await call('GET', '/draft/' + items.find(x => x.date === '2026-12-04').id)).json();
const ins = d.inspections[0];
check('rettet verdi og merknad følger med', ins.answers['spr.over'].value === '7.4' && ins.answers['spr.klokke'].note === 'Ringer ikke' && !ins.answers['ukjent.punkt']);
check('bildet er JPEG og lagt ved', d.photos.length === 1 && d.photos[0].data.startsWith('/9j/') && ins.photos[0] === d.photos[0].id);
const d1 = await (await call('GET', '/draft/' + items.find(x => x.date === '2026-12-02').id)).json();
check('komma blir punktum, navn fra raden', d1.inspections[0].answers['spr.over'].value === '7.1' && d1.inspections[0].by === 'OH');
check('samme gruppe', d.group === d1.group);
check('hvert kall under 1 MiB', (await page.evaluate(() => window.__sent)).every(n => n < 1024 * 1024));
await page.click('#drafts summary');
await page.waitForFunction(() => document.querySelectorAll('#dlist li').length === 2);
check('ventende kladder listes', true);
if (shots) await page.screenshot({ path: path.join(shots, 'tolk-sendt.png'), fullPage: true });
// Seks store bilder med støy (komprimeres dårlig): alle skal legges ved, og kallet skal være under 1 MiB
await page.evaluate(() => { while (document.querySelector('.thumb button')) document.querySelector('.thumb button').click(); });
const noisy = await page.evaluate(() => Array.from({ length: 6 }, (_, k) => { const c = document.createElement('canvas'); c.width = 2400; c.height = 1800; const g = c.getContext('2d'); const d = g.createImageData(2400, 1800); for (let i = 0; i < d.data.length; i++) d.data[i] = (Math.random() * 255) | 0; g.putImageData(d, 0, 0); g.fillStyle = '#000'; g.font = '80px serif'; g.fillText('Side ' + (k + 1), 100, 200); return c.toDataURL('image/jpeg', 0.95).split(',')[1]; }));
await page.setInputFiles('#file', noisy.map((b, i) => ({ name: `side${i}.jpg`, mimeType: 'image/jpeg', buffer: Buffer.from(b, 'base64') })));
await page.waitForFunction(() => document.querySelectorAll('.thumb').length === 6, null, { timeout: 60000 });
await page.click('#go');
await page.waitForFunction(() => /rader funnet/.test(document.getElementById('gost').textContent));
await page.locator('#send0').check();
await page.click('#send');
await page.waitForFunction(() => /1 kladd sendt|feilet/.test(document.getElementById('sendst').textContent), null, { timeout: 60000 });
const all = (await (await call('GET', '/drafts')).json()).items;
const big = await (await call('GET', '/draft/' + all.sort((a, b) => b.at - a.at)[0].id)).json();
const sizes = await page.evaluate(() => window.__sent);
check('alle seks bildene lagt ved', big.photos.length === 6 && big.inspections[0].photos.length === 6, big.photos.length);
check('kallet med seks bilder under 1 MiB', sizes[sizes.length - 1] < 1024 * 1024, sizes[sizes.length - 1]);
check('bildene er minst 600 px', big.photos.every(p => Math.max(p.w, p.h) >= 600), big.photos.map(p => p.w).join());
check('notatet sier 6 bilder', /6 bilder vedlagt/.test(big.inspections[0].note), big.inspections[0].note);
// PDF med tre sider, Claude tar to bilder per kall: to omganger, radene slås sammen
{
  const pp = await browser.newPage();
  await pp.setContent('<style>@page{size:A4}div{page-break-after:always;font:40px serif;padding:80px}</style><div>Side 1: 05.12 7,0 ok</div><div>Side 2: 06.12 7,1 ok</div><div>Side 3: 07.12 7,2 ok</div>');
  const pdf = await pp.pdf({ format: 'A4' }); await pp.close();
  await page.evaluate(() => { while (document.querySelector('.thumb button')) document.querySelector('.thumb button').click(); window.__max = 2; window.__calls = 0;
    window.__ans = { rows: [{ date: '2026-12-05', by: 'OH', answers: { 'spr.over': '7.0' } }], kommentar: 'Del.' }; });
  await page.setInputFiles('#file', { name: 'loggbok.pdf', mimeType: 'application/pdf', buffer: pdf });
  await page.waitForFunction(() => document.querySelectorAll('.thumb').length === 3, null, { timeout: 60000 }).catch(() => {});
  const dark = await page.evaluate(async () => { const im = document.querySelector('.thumb img'); await im.decode(); const c = document.createElement('canvas'); c.width = im.naturalWidth; c.height = im.naturalHeight; const g = c.getContext('2d'); g.drawImage(im, 0, 0); const d = g.getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] < 100) n++; return { n, w: c.width, h: c.height }; });
  check('PDF-siden er tegnet med tekst', dark.n > 500 && Math.max(dark.w, dark.h) === 1400, JSON.stringify(dark));
  check('PDF blir tre sidebilder', (await page.locator('.thumb').count()) === 3, await page.locator('#gost').innerText());
  await page.click('#go');
  await page.waitForFunction(() => /rader funnet|feilet/.test(document.getElementById('gost').textContent), null, { timeout: 60000 });
  check('tolket i to omganger', (await page.evaluate(() => window.__calls)) === 2);
  check('radene fra begge omgangene vises', (await page.locator('.card').count()) === 2);
  if (shots) await page.screenshot({ path: path.join(shots, 'tolk-pdf.png') });
}
check('ingen JS-feil', !errs.filter(e => !/fonts\.googleapis|ERR_|Failed to load/.test(e)).length, errs.join('\n'));
await browser.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(fails ? `\n${fails} feil` : '\nAlle tester grønne');
process.exit(fails ? 1 : 0);
