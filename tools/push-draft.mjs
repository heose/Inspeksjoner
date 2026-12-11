#!/usr/bin/env node
// Sender kladder tolket fra håndskrevne loggbøker til Argus Hub. Telefonen henter dem under «Kladder fra Hub».
//
// Bruk:
//   node tools/push-draft.mjs forslag.json            sjekk og vis forslaget (sender ingenting)
//   node tools/push-draft.mjs forslag.json --send     send radene som ikke er registrert fra før
//   ... --rows 1,3                                    bare disse radene (1 = første rad i fila)
//   ... --force                                       send også rader som allerede finnes i Hub-loggen
//   node tools/push-draft.mjs --list                  vis kladdene som ligger i Hub
//   node tools/push-draft.mjs --template <id>         vis punkt-ID-ene i en sjekkliste
//
// HUB_URL og HUB_CODE leses fra .env i repoet eller fra miljøet. Koden skrives aldri ut.
// Uten HUB_CODE sendes ingen x-argus-code; da må en proxy legge den på (Claude Code-skyen: nettverkshemmelighet).
// Node bruker bare HTTPS_PROXY med NODE_USE_ENV_PROXY=1 (Node >= 22.21).
//
// Forslagsfila (JSON):
// {
//   "templateId": "sprinkler_op",            // id i innholdsfila
//   "site": "Olsrød Park",                    // valgfritt, ellers sjekklistas site
//   "by": "Henrik Oseberg",                   // navn i loggboka, ellers ditt navn
//   "image": "uploads/loggbok.jpg",           // JPEG, legges ved hver kladd
//   "note": "Tolket fra håndskrevet loggbok, bilde vedlagt.",   // valgfritt, dette er standard
//   "rows": [
//     { "date": "2026-01-29", "by": "OH", "answers": { "runde.trykk_over": "7,2", "runde.alarm": "Ok",
//                                                     "runde.hovedventil": { "value": "Ok", "note": "Anmerkning" } } }
//   ]
// }
// Et punkt som ikke kan leses, utelates. Da varsler appen om ubesvarte punkter ved Fullfør.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NOTE = 'Tolket fra håndskrevet loggbok, bilde vedlagt.';
const TYPES = { ok: ['Ok', 'Ikke OK', 'N/A'], okm: ['Ok', 'Ikke OK', 'Merknad', 'N/A'], yn: ['Ja', 'Nei', 'N/A'] };
const MAX_DRAFT = 8 * 1024 * 1024;

function env() {
  const o = {};
  const f = path.join(root, '.env');
  if (fs.existsSync(f)) for (const l of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
    const m = l.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/); if (m) o[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  const url = (process.env.HUB_URL || o.HUB_URL || '').replace(/\/+$/, ''), code = process.env.HUB_CODE || o.HUB_CODE || '';
  if (!url) die('HUB_URL mangler (.env eller miljøvariabel).');
  if (!code && !process.env.HTTPS_PROXY) die('HUB_CODE mangler, og ingen proxy kan legge på koden.');
  return { url, code };
}
function die(m) { console.error('Feil: ' + m); process.exit(1); }

let HUB;
async function hub(method, p, body) {
  const r = await fetch(HUB.url + p, { method, headers: { ...(HUB.code ? { 'x-argus-code': HUB.code } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body });
  let j = null; try { j = await r.json(); } catch (e) {}
  if (!r.ok) { const e = new Error(`${method} ${p}: ${r.status} ${(j && j.error) || ''}`.trim()); e.status = r.status; throw e; }
  return j;
}
async function content() {
  const { src } = await hub('GET', '/content');
  const c = new Function(src)();
  if (!c || !Array.isArray(c.TEMPLATES)) die('Innholdsfila i Hub er ugyldig.');
  return c;
}

const numOf = v => { if (v == null || v === '') return null; const n = Number(String(v).replace(/[\s ]/g, '').replace(',', '.')); return Number.isFinite(n) ? n : null; };
const prefixOf = (sec, i) => sec.repeat ? sec.id + '#' + i : sec.id;
function itemOf(tpl, key) {
  const [p, id] = key.split('.'); const [sid, ix] = p.split('#');
  const sec = tpl.sections.find(s => s.id === sid); if (!sec) return {};
  if (!!sec.repeat !== (ix != null)) return { sec };
  return { sec, it: sec.items.find(i => i.id === id), ix: ix == null ? 0 : Number(ix) };
}
function jpegSize(buf) {
  if (buf[0] !== 0xFF || buf[1] !== 0xD8) return null;
  let i = 2;
  while (i < buf.length) {
    if (buf[i] !== 0xFF) return null;
    const m = buf[i + 1], len = buf.readUInt16BE(i + 2);
    if (m >= 0xC0 && m <= 0xCF && ![0xC4, 0xC8, 0xCC].includes(m)) return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
    i += 2 + len;
  }
  return null;
}
const fmt = s => s.split('-').reverse().join('.');

// Sjekker én rad mot sjekklista. Gir { answers, repeats, errs, warns }.
function checkRow(tpl, row) {
  const errs = [], warns = [], answers = {}, repeats = {};
  if (!/^\d{4}-\d{2}-\d{2}$/.test(row.date || '') || isNaN(new Date(row.date))) errs.push(`ugyldig dato «${row.date}»`);
  for (const [key, raw] of Object.entries(row.answers || {})) {
    const a = raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : { value: raw };
    const { sec, it, ix } = itemOf(tpl, key);
    if (!it) { errs.push(`ukjent punkt ${key}`); continue; }
    if (a.value == null || a.value === '' || a.value === '?') { if (a.note) answers[key] = { note: String(a.note) }; continue; }
    const opts = it.options || TYPES[it.type];
    if (['ok', 'okm', 'yn', 'choice'].includes(it.type)) { if (!opts.includes(a.value)) errs.push(`${key}: «${a.value}» er ikke et gyldig valg (${opts.join(', ')})`); }
    else if (it.type === 'multi') { if (!Array.isArray(a.value) || a.value.some(v => !opts.includes(v))) errs.push(`${key}: ugyldig flervalg`); }
    else if (it.type === 'number') {
      const n = numOf(a.value); if (n == null) errs.push(`${key}: «${a.value}» er ikke et tall`); else {
        a.value = String(n);
        if ((it.min != null && n < it.min) || (it.max != null && n > it.max)) warns.push(`${key}: ${n} er utenfor kravet (${it.min ?? ''}–${it.max ?? ''}) og blir avvik`);
      }
    } else if (it.type === 'date') { if (!/^\d{4}-\d{2}-\d{2}$/.test(a.value)) errs.push(`${key}: dato må være ÅÅÅÅ-MM-DD`); }
    else if (it.type === 'photo' || it.type === 'heading' || it.type === 'info' || it.type === 'avvik') { errs.push(`${key}: punkttypen ${it.type} kan ikke fylles fra loggbok`); continue; }
    else a.value = String(a.value);
    if (sec.repeat) repeats[sec.id] = Math.max(repeats[sec.id] || sec.defaultCount || 1, ix + 1);
    answers[key] = { value: a.value, ...(a.note ? { note: String(a.note) } : {}) };
  }
  return { answers, repeats, errs, warns };
}

// Tall: avvik mot forrige verdi (forrige rad i fila, ellers historikk i innholdsfila)
function numberWarns(tpl, rows) {
  const last = {};
  for (const h of (tpl.history || []).slice().sort((a, b) => a.d.localeCompare(b.d))) for (const [k, v] of Object.entries(h.v || {})) if (numOf(v) != null) last[k] = { v: numOf(v), d: h.d };
  for (const r of rows) {
    for (const [k, a] of Object.entries(r.answers)) {
      const { it } = itemOf(tpl, k); if (!it || it.type !== 'number') continue;
      const n = numOf(a.value); if (n == null) continue;
      const p = last[k];
      if (p && p.d < r.row.date) {
        const d = Math.round((n - p.v) * 100) / 100, u = it.unit ? ' ' + it.unit : '';
        if (it.meter && d < 0) r.warns.push(`${k}: ${n}${u} er lavere enn forrige (${p.v} den ${fmt(p.d)})`);
        else if (it.dev != null && Math.abs(d) > it.dev) r.warns.push(`${k}: ${d > 0 ? '+' : ''}${d}${u} siden ${fmt(p.d)} (mer enn ±${it.dev})`);
        else if (!it.meter && it.dev == null && p.v !== 0 && Math.abs(d / p.v) > 0.25) r.warns.push(`${k}: ${n}${u} mot ${p.v} den ${fmt(p.d)} (over 25 % endring)`);
      }
      last[k] = { v: n, d: r.row.date };
    }
  }
}

function showTemplate(tpl) {
  console.log(`${tpl.id}  ${tpl.name}${tpl.site ? '  (' + tpl.site + ')' : ''}`);
  for (const sec of tpl.sections) {
    console.log(`  [${sec.id}] ${sec.title}${sec.repeat ? `  (gjentas: ${sec.id}#0, ${sec.id}#1 …)` : ''}`);
    for (const it of sec.items) if (!['heading', 'info'].includes(it.type)) {
      const o = it.options || TYPES[it.type];
      console.log(`    ${prefixOf(sec, 0)}.${it.id}  ${it.type}${it.unit ? ' ' + it.unit : ''}${o ? ' [' + o.join('|') + ']' : ''}${it.dev != null ? ' ±' + it.dev : ''}${it.meter ? ' måler' : ''}  ${it.label}`);
    }
  }
}

async function main() {
  const args = process.argv.slice(2), flag = n => args.includes(n), val = n => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
  HUB = env();
  if (flag('--list')) {
    const { items } = await hub('GET', '/drafts');
    if (!items.length) return console.log('Ingen kladder i Hub.');
    for (const x of items) console.log(`${x.id}  ${x.templateId}  ${x.date}  ${x.by || ''}  ${x.group ? 'gruppe ' + x.group : ''}`);
    return;
  }
  const C = await content(), TPL = Object.fromEntries(C.TEMPLATES.map(t => [t.id, t]));
  if (flag('--template')) {
    const id = val('--template');
    if (!id || !TPL[id]) { for (const t of C.TEMPLATES) console.log(`${t.id}  ${t.name}`); return; }
    return showTemplate(TPL[id]);
  }
  const file = args.find(a => !a.startsWith('--') && a !== val('--rows'));
  if (!file) die('Oppgi forslagsfila. Se toppen av tools/push-draft.mjs.');
  const P = JSON.parse(fs.readFileSync(file, 'utf8'));
  const tpl = TPL[P.templateId]; if (!tpl) die(`Sjekklista «${P.templateId}» finnes ikke i innholdsfila. Bruk --template for å se lista.`);
  if (!Array.isArray(P.rows) || !P.rows.length) die('Ingen rader i forslaget.');

  let photo = null;
  if (P.image) {
    const ip = path.resolve(path.dirname(file), P.image), buf = fs.readFileSync(ip), sz = jpegSize(buf);
    if (!sz) die('Bildet må være JPEG.');
    if (buf.length > 5 * 1024 * 1024) die('Bildet er over 5 MB. Skaler det ned først (maks ca. 2000 px).');
    photo = { id: 'lb' + crypto.createHash('sha1').update(buf).digest('hex').slice(0, 14), w: sz.w, h: sz.h, data: buf.toString('base64') };
  }

  const rows = P.rows.map((row, i) => ({ n: i + 1, row, ...checkRow(tpl, row) })).sort((a, b) => (a.row.date || '').localeCompare(b.row.date || ''));
  numberWarns(tpl, rows);

  // Rader som allerede er registrert i Argus (Hub-loggen: samme sjekkliste og dato)
  const months = [...new Set(rows.map(r => (r.row.date || '').slice(0, 7)).filter(m => /^\d{4}-\d{2}$/.test(m)))], done = new Set();
  for (const m of months) { try { for (const x of (await hub('GET', '/month/' + m)).rows || []) if (x.tpl === tpl.id) done.add(x.date); } catch (e) { if (e.status === 401) throw e; } }
  const pick = val('--rows') ? new Set(val('--rows').split(',').map(Number)) : null;

  console.log(`${tpl.name}  ·  ${P.site || tpl.site || ''}  ·  ${rows.length} rader${photo ? `  ·  bilde ${photo.w}×${photo.h}` : ''}\n`);
  const total = tpl.sections.reduce((n, s) => n + s.items.filter(i => !['heading', 'info'].includes(i.type)).length, 0);
  for (const r of rows) {
    r.reg = done.has(r.row.date);
    r.send = !r.errs.length && (pick ? pick.has(r.n) : !r.reg || flag('--force'));
    const nAns = Object.values(r.answers).filter(a => a.value != null).length;
    console.log(`Rad ${r.n}  ${r.row.date ? fmt(r.row.date) : '?'}  ${r.row.by || P.by || ''}  ${nAns} av ${total} punkter${r.reg ? '  · ALLEREDE REGISTRERT' : ''}${r.send ? '' : '  · sendes ikke'}`);
    for (const e of r.errs) console.log('   FEIL   ' + e);
    for (const w of r.warns) console.log('   SJEKK  ' + w);
  }
  const bad = rows.filter(r => r.errs.length);
  if (!flag('--send')) { console.log(`\nIkke sendt. ${rows.filter(r => r.send).length} rader er klare. Legg til --send for å sende.`); if (bad.length) process.exitCode = 2; return; }
  if (bad.length && rows.some(r => r.errs.length && (!pick || pick.has(r.n)))) die('Rett feilene først, eller velg rader med --rows.');

  const group = rows.filter(r => r.send).length > 1 ? 'g' + crypto.randomBytes(5).toString('hex') : '';
  let sent = 0;
  for (const r of rows) {
    if (!r.send) continue;
    const id = Date.now().toString(36) + crypto.randomBytes(4).toString('hex');
    const ins = { id, templateId: tpl.id, site: P.site || tpl.site || '', date: r.row.date, by: r.row.by || P.by || '', status: 'draft',
      answers: r.answers, repeats: { ...(r.row.repeats || {}), ...r.repeats }, note: P.note ?? NOTE, photos: photo ? [photo.id] : [], createdAt: Date.now(), updatedAt: Date.now(), source: 'loggbok' };
    const body = JSON.stringify({ app: 'oseberg-inspeksjon', version: 1, group, inspections: [ins], photos: photo ? [photo] : [] });
    if (body.length > MAX_DRAFT) die('Kladden er over 8 MB.');
    await hub('PUT', '/draft/' + id, body);
    console.log(`Sendt rad ${r.n} (${fmt(r.row.date)}) som ${id}`); sent++;
  }
  console.log(`\n${sent} kladd${sent === 1 ? '' : 'er'} ligger i Hub. Åpne Argus på telefonen og trykk Hent under «Kladder fra Hub».`);
}
main().catch(e => die(e.status === 401 ? 'Feil Hub-kode.' : e.message));
