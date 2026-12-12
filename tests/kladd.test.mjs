// Kladder fra Hub: push-draft → Hub (ekte worker.js med KV i minnet) → «Kladder fra Hub» i appen → Hent → Pågår → Fullfør → PDF.
// Kjør: node tests/kladd.test.mjs   (krever Playwright og Chrome. Innholdet er oppdiktet, Hub kjører lokalt.)
// SHOTS=<mappe> lagrer skjermbilder.
import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = process.env.SHOTS || '';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kladd-'));
let fails = 0;
const check = (name, cond, extra = '') => { console.log((cond ? 'ok   ' : 'FEIL ') + name + (cond ? '' : ' ' + extra)); if (!cond) fails++; };

// ---------- Hub: ekte worker.js med KV i minnet ----------
fs.copyFileSync(path.join(root, 'hub/worker.js'), path.join(tmp, 'worker.mjs'));
const worker = (await import(path.join(tmp, 'worker.mjs'))).default;
const kv = new Map();
const KV = {
  async get(k, t) { const e = kv.get(k); if (!e) return null; return t === 'arrayBuffer' ? (typeof e.v === 'string' ? new TextEncoder().encode(e.v).buffer : e.v) : typeof e.v === 'string' ? e.v : new TextDecoder().decode(e.v); },
  async getWithMetadata(k, t) { const e = kv.get(k); return { value: e ? await this.get(k, t) : null, metadata: e ? e.m || null : null }; },
  async put(k, v, o = {}) { kv.set(k, { v: v instanceof ArrayBuffer ? v : ArrayBuffer.isView(v) ? v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) : String(v), m: o.metadata, ttl: o.expirationTtl }); },
  async delete(k) { kv.delete(k); },
  async list({ prefix = '' } = {}) { return { keys: [...kv.keys()].filter(k => k.startsWith(prefix)).sort().map(name => ({ name, metadata: kv.get(name).m })), list_complete: true }; },
};
const ENV = { ARGUS: KV, CODE: 'testkode-1234567890' };
const call = (method, p, body, code = ENV.CODE) => worker.fetch(new Request('https://hub.test' + p, { method, headers: { 'x-argus-code': code, 'content-type': 'application/json' }, body }), ENV);

// Lokal HTTP-server foran worker, så push-draft kan kalle den som en ekte Hub
const server = http.createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  const body = chunks.length ? Buffer.concat(chunks) : undefined;
  const r = await worker.fetch(new Request('https://hub.test' + req.url, { method: req.method, headers: req.headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : body }), ENV);
  res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(Buffer.from(await r.arrayBuffer()));
}).listen(0);
const hubUrl = `http://127.0.0.1:${server.address().port}`;

// Innhold: testinnholdet pluss en sprinklerliste med samme kolonner som loggboka (Trinn 1 OP)
const SPR = `{ id: 'spr_a', name: 'Sprinkler trinn 1 Testbygg A', site: 'Testbygg A', months: 1, tl: 'a', sections: [{ id: 'spr', title: 'Sprinkler', items: [
    { id: 'over', type: 'number', label: 'Manometertrykk over', unit: 'bar', dev: 0.3 }, { id: 'under', type: 'number', label: 'Manometertrykk under', unit: 'bar', dev: 0.3 },
    ok('klokke', 'Alarm klokke'), ok('overforing', 'Alarm overføring'), ok('ventil', 'Hovedventil låst'), { id: 'anm', type: 'text', label: 'Anmerkninger' } ] }] },
  { id: 'avvik',`;
const src = fs.readFileSync(path.join(root, 'tests/dummy-innhold.js'), 'utf8').replace("  { id: 'avvik',", '  ' + SPR);
check('innhold lastet opp', (await call('PUT', '/content', src)).status === 200);
await call('PUT', '/log/gammel1', JSON.stringify({ id: 'gammel1', tpl: 'spr_a', date: '2026-01-29', name: 'Sprinkler', flags: 0, nact: 0 }));

// ---------- Endepunktene ----------
{
  const bad = await call('GET', '/drafts', undefined, 'feil');
  check('kladder krever kode', bad.status === 401);
  const r = await call('OPTIONS', '/draft/x'); check('CORS tillater DELETE', (r.headers.get('access-control-allow-methods') || '').includes('DELETE'));
  const png = await call('PUT', '/draft/abc123', JSON.stringify({ app: 'oseberg-inspeksjon', version: 1, inspections: [{ id: 'abc123', templateId: 'spr_a', date: '2026-01-01', answers: {} }], photos: [{ id: 'p', data: 'iVBORw0KGgo=' }] }));
  check('PNG avvises', png.status === 400);
  const wrong = await call('PUT', '/draft/abc123', JSON.stringify({ app: 'oseberg-inspeksjon', inspections: [{ id: 'annen', templateId: 'spr_a', date: '2026-01-01', answers: {} }] }));
  check('id må stemme med adressen', wrong.status === 400);
  const big = await call('PUT', '/draft/abc123', 'x'.repeat(8 * 1024 * 1024 + 10));
  check('over 8 MB avvises', big.status === 413);
  check('ingen kladder ennå', (await (await call('GET', '/drafts')).json()).items.length === 0);
}

// ---------- Testbilde (JPEG laget i Chrome) og forslag med fire rader ----------
const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome' });
{
  const p = await browser.newPage();
  const b64 = await p.evaluate(() => { const c = document.createElement('canvas'); c.width = 600; c.height = 800; const g = c.getContext('2d'); g.fillStyle = '#f4f1ea'; g.fillRect(0, 0, 600, 800); g.fillStyle = '#1b2f8a'; g.font = '40px serif'; g.fillText('Trinn 1 OP 2026', 60, 80); ['29/1 6,5 6,1 ok ok ok', '26/2 6,7 6,2 ok ok ok', '27/3 6,6 6,2 ok ok ok', '24/4 7,2 6,1 ok ok ok'].forEach((t, i) => g.fillText(t, 40, 170 + i * 60)); return c.toDataURL('image/jpeg', 0.8).split(',')[1]; });
  fs.writeFileSync(path.join(tmp, 'loggbok.jpg'), Buffer.from(b64, 'base64'));
  await p.close();
}
const row = (date, over, under, v = 'Ok', extra = {}) => ({ date, answers: { 'spr.over': over, 'spr.under': under, 'spr.klokke': v, 'spr.overforing': v, 'spr.ventil': v, ...extra } });
fs.writeFileSync(path.join(tmp, 'forslag.json'), JSON.stringify({ templateId: 'spr_a', site: 'Testbygg A', by: 'Ola Loggbok', image: 'loggbok.jpg', rows: [
  row('2026-01-29', '6,5', '6,1'), row('2026-02-26', '6,7', '6,2'), row('2026-03-27', '6,6', '6,2', 'Ok', { 'spr.ventil': '?' }), row('2026-04-24', '7,2', '6,1'),
] }));
// Asynkront: Hub kjører i samme prosess og må kunne svare mens verktøyet venter
const tool = (...a) => new Promise(res => execFile('node', [path.join(root, 'tools/push-draft.mjs'), ...a], { cwd: tmp, env: { ...process.env, HUB_URL: hubUrl, HUB_CODE: ENV.CODE }, encoding: 'utf8' }, (e, out, err) => res({ out: out + err, code: e ? e.code : 0 })));

{
  const dry = await tool('forslag.json');
  check('tørrkjøring sender ikke', dry.code === 0 && (await (await call('GET', '/drafts')).json()).items.length === 0, dry.out);
  check('rad allerede registrert i Hub flagges', /Rad 1 .*ALLEREDE REGISTRERT/.test(dry.out), dry.out);
  check('stort trykkavvik flagges', /SJEKK +spr\.over: \+0\.6 bar/.test(dry.out), dry.out);
  check('uleselig punkt står tomt', /Rad 3 .*4 av 6 punkter/.test(dry.out), dry.out);
  check('koden skrives ikke ut', !dry.out.includes(ENV.CODE));
  const badF = path.join(tmp, 'feil.json'); fs.writeFileSync(badF, JSON.stringify({ templateId: 'spr_a', rows: [row('2026-05-26', 'seks', '6,1', 'OK', { 'spr.finnesikke': 'Ok' })] }));
  const bad = await tool('feil.json', '--send');
  check('ugyldige svar stoppes', bad.code !== 0 && /ikke et tall/.test(bad.out) && /ikke et gyldig valg/.test(bad.out) && /ukjent punkt spr\.finnesikke/.test(bad.out), bad.out);
  const sent = await tool('forslag.json', '--send');
  check('tre rader sendt', sent.code === 0 && (sent.out.match(/^Sendt rad/gm) || []).length === 3, sent.out);
  const items = (await (await call('GET', '/drafts')).json()).items;
  check('Hub lister tre kladder i én gruppe', items.length === 3 && new Set(items.map(x => x.group)).size === 1 && !!items[0].group);
  check('lista har ikke bilder', !JSON.stringify(items).includes('/9j/'));
  check('kladd har TTL 30 dager', kv.get('draft:' + items[0].id).ttl === 30 * 86400);
  const full = await (await call('GET', '/draft/' + items[0].id)).json();
  const ins = full.inspections[0];
  check('kladden har loggbokdato, navn, notat og bilde', ins.date === '2026-02-26' && ins.by === 'Ola Loggbok' && /Tolket fra håndskrevet loggbok/.test(ins.note) && ins.photos.length === 1 && full.photos[0].data.startsWith('/9j/'));
  check('tall lagres med punktum', ins.answers['spr.over'].value === '6.7');
}

// ---------- Appen ----------
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
const serve = dir => http.createServer((req, res) => {
  const f = path.join(dir, decodeURIComponent(req.url.split('?')[0]).replace(/^\/$/, '/index.html'));
  if (!f.startsWith(dir) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(fs.readFileSync(f));
}).listen(0);
const app = serve(root);
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block', locale: 'nb-NO', deviceScaleFactor: shots ? 2 : 1 });
const page = await ctx.newPage();
const errors = []; page.on('pageerror', e => errors.push(String(e)));
await page.route('https://hub.test/**', async route => {
  const q = route.request();
  if (q.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
  const r = await worker.fetch(new Request(q.url(), { method: q.method(), headers: q.headers(), body: ['GET', 'HEAD'].includes(q.method()) ? undefined : q.postDataBuffer() }), ENV);
  return route.fulfill({ status: r.status, headers: { ...Object.fromEntries(r.headers), 'access-control-allow-origin': '*' }, body: Buffer.from(await r.arrayBuffer()) });
});
await page.addInitScript(([s, code]) => {
  if (localStorage.getItem('insp-settings')) return;
  localStorage.setItem('insp-settings', JSON.stringify({ by: 'Test Testesen', company: 'Testfirma', hub: { url: 'https://hub.test', code } }));
  localStorage.setItem('insp-content', JSON.stringify({ at: 1, src: s }));
}, [src, ENV.CODE]);
const shot = async n => { if (shots) await page.screenshot({ path: path.join(shots, n + '.png'), fullPage: true }); };

await page.goto(`http://127.0.0.1:${app.address().port}/`);
await page.waitForSelector('.hub-draft');
const card = await page.locator('.hub-draft').innerText();
check('ett kort for loggboka', await page.locator('.hub-draft').count() === 1);
check('kortet viser sjekkliste, bygg og datoer', card.includes('Sprinkler trinn 1 Testbygg A') && card.includes('Testbygg A') && card.includes('3 runder, 26.02.2026–24.04.2026'), card);
await shot('k1-forside-kladder');

// Påbegynt kladd for samme sjekkliste: Hent spør først
await page.evaluate(() => { newInspection('spr_a'); goHome(true); });
await page.waitForSelector('.hub-draft');
await page.locator('[data-act="hd-get"]').click();
check('spør når det finnes en påbegynt kladd', (await page.locator('[data-act="hd-get"]').innerText()).includes('Hent likevel'));
await shot('k2-spor-for-henting');
await page.locator('[data-act="hd-get"]').click();
await page.waitForFunction(() => !document.querySelector('.hub-draft') && document.querySelectorAll('[data-act="del-ins"]').length === 4);
check('tre kladder lagt under Pågår', await page.locator('[data-act="del-ins"]').count() === 4);
check('kladdene er slettet i Hub', (await (await call('GET', '/drafts')).json()).items.length === 0);
await shot('k3-pagar');

// Åpne kladden fra 27.03 (uleselig hovedventil)
const ids = await page.evaluate(() => Object.values(S.ins).filter(i => i.date === '2026-03-27').map(i => i.id));
check('kladden fra 27.03 finnes', ids.length === 1);
await page.locator(`[data-act="open"][data-id="${ids[0]}"]`).click();
await page.waitForSelector('.src-note img[src^="blob:"]');
check('Kilde-panel med notat og loggbokbilde', (await page.locator('.src-note').innerText()).includes('Tolket fra håndskrevet loggbok'));
check('dato fra loggboka', (await page.inputValue('#m-date')) === '2026-03-27');
check('navn fra loggboka', (await page.inputValue('#m-by')) === 'Ola Loggbok');
await shot('k4-kladd');
await page.locator('.src-note .thumb').click();
check('loggbokbildet kan åpnes stort', await page.locator('.pview img').isVisible());
await page.locator('.pview-x').click();

await page.locator('.finish [data-act="finish"]').click();
check('appen varsler om ubesvart punkt', (await page.locator('.warn-text').innerText()).includes('1 punkt er ikke besvart'));
await page.locator('[data-act="finish-force"]').click();
await page.waitForSelector('[data-act="close-sheet"]', { timeout: 15000 });
check('PDF laget', (await page.locator('.sheet-card').innerText()).includes('PDF-rapporten er klar'));
for (let i = 0; i < 50 && !kv.has('pdf:' + ids[0]); i++) await new Promise(r => setTimeout(r, 200));
check('PDF og logg ligger i Hub', kv.has('pdf:' + ids[0]) && [...kv.keys()].some(k => k.startsWith('log:2026-03:')));
if (shots && kv.has('pdf:' + ids[0])) fs.writeFileSync(path.join(shots, 'k5-rapport.pdf'), Buffer.from(kv.get('pdf:' + ids[0]).v));
await page.locator('[data-act="close-sheet"]').click();

// Sletting: bildet deles av to kladder igjen fra samme loggbok, så det skal ikke slettes før den siste er borte
const pid = await page.evaluate(id => S.ins[id].photos[0], ids[0]);
const left = await page.evaluate(() => Object.values(S.ins).filter(i => i.note && i.status !== 'complete').map(i => i.id));
await page.evaluate(async id => { await deleteIns(id); }, left[0]);
check('bildet beholdes mens andre bruker det', await page.evaluate(async p => !!(await DB.get('photos', p)), pid));

// Gammel import virker fortsatt
const backup = { app: 'oseberg-inspeksjon', version: 1, inspections: [{ id: 'imp1', templateId: 'uke_a', site: 'Testbygg A', date: '2026-11-02', by: 'X', status: 'complete', answers: {}, repeats: {}, createdAt: 1, updatedAt: 1 }], photos: [] };
await page.evaluate(() => goHome(true));
await page.setInputFiles('#importpick', { name: 'kopi.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup)) });
await page.waitForFunction(() => !!S.ins.imp1);
check('import av sikkerhetskopi virker', true);

check('ingen JS-feil', errors.length === 0, errors.join(' | '));
await browser.close(); server.close(); app.close();
console.log(fails ? `\n${fails} feil` : '\nAlle tester ok');
process.exit(fails ? 1 : 0);
