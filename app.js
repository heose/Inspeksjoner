'use strict';
/* Argus – offline inspeksjonsapp. Data lagres i IndexedDB på enheten. */

/* ---------- Innhold (sjekklister, bygg, anlegg) ----------
   Ligger ikke i appen. Lastes fra Hub etter at Hub-koden er lagt inn, og lagres lokalt så alt virker uten nett. */
let TEMPLATES = [], TPL = {}, SITES = [], ANLEGG = [], ANL = {}, TRELLO = { done: '', board: '', lists: {} }, LINKS_DEFAULT = [];
const listKey = (ins, key) => { const t = TPL[ins.templateId]; return ins.tl || findItem(t, key).sec?.tl || t.tl; };
function applyContent(src) {
  const c = new Function(src)();
  if (!c || !Array.isArray(c.TEMPLATES) || !Array.isArray(c.SITES) || !Array.isArray(c.ANLEGG) || !c.TRELLO) throw new Error('Ugyldig innholdsfil');
  TEMPLATES = c.TEMPLATES; TRELLO = c.TRELLO; SITES = c.SITES; ANLEGG = c.ANLEGG; LINKS_DEFAULT = Array.isArray(c.LINKS) ? c.LINKS : [];
  TPL = Object.fromEntries(TEMPLATES.map(t => [t.id, t])); ANL = Object.fromEntries(ANLEGG.map(a => [a.id, a]));
}


const TYPES = {
  ok:  { opts: ['Ok', 'Ikke OK', 'N/A'], flag: ['Ikke OK'] },
  okm: { opts: ['Ok', 'Ikke OK', 'Merknad', 'N/A'], flag: ['Ikke OK'] },
  yn:  { opts: ['Ja', 'Nei', 'N/A'], flag: ['Nei'] },
};
const CHOICE_TYPES = ['yn', 'ok', 'okm', 'choice'];
const COUNTED = ['yn', 'ok', 'okm', 'choice', 'multi', 'number', 'photo'];   // punkter som teller i fremdrift (photo: besvart når det har bilde)

/* ---------- Hjelpere ---------- */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const APP_VERSION = '2026-12-08 kladder fra Hub';
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const iso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const todayISO = () => iso(new Date());
const fmt = s => { if (!s) return ''; const [y, m, d] = s.slice(0, 10).split('-'); return `${d}.${m}.${y}`; };
const parseISO = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = parseISO(s); d.setDate(d.getDate() + n); return iso(d); };
const addMonths = (s, n) => { const d = parseISO(s); const day = d.getDate(); d.setDate(1); d.setMonth(d.getMonth() + n); d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate())); return iso(d); };
const daysBetween = (a, b) => Math.round((parseISO(b) - parseISO(a)) / 864e5);
const clone = o => JSON.parse(JSON.stringify(o));

/* ---------- Lagring (IndexedDB) ---------- */
const DB = {
  db: null,
  open() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('oseberg-inspeksjon', 2);
      r.onupgradeneeded = () => {
        const d = r.result;
        for (const n of ['inspections', 'photos', 'hours']) if (!d.objectStoreNames.contains(n)) d.createObjectStore(n, { keyPath: 'id' });
      };
      r.onsuccess = () => { this.db = r.result; res(); };
      r.onerror = () => rej(r.error);
    });
  },
  req(store, mode, fn) {
    return new Promise((res, rej) => {
      const t = this.db.transaction(store, mode);
      const r = fn(t.objectStore(store));
      let out;
      if (r) r.onsuccess = () => { out = r.result; };
      t.oncomplete = () => res(out);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error);
    });
  },
  all(s) { return this.req(s, 'readonly', st => st.getAll()); },
  get(s, id) { return this.req(s, 'readonly', st => st.get(id)); },
  put(s, v) { return this.req(s, 'readwrite', st => st.put(v)); },
  del(s, id) { return this.req(s, 'readwrite', st => st.delete(id)); },
};

const S = {
  inbox: null, ibEdit: {}, inboxPics: {},
  ins: {}, hours: {}, cur: null, view: 'home', ready: false, error: null,
  settings: { by: 'Henrik Oseberg', company: 'Oseberg Drift og Service' },
  pickKey: null, ready_file: null, confirmFinish: false, showAllHist: false, tab: 'today', moreSec: null, busy: false,
};
try { Object.assign(S.settings, JSON.parse(localStorage.getItem('insp-settings') || '{}')); } catch (e) {}
S.settings.notes = S.settings.notes || {};
S.settings.trello = S.settings.trello || {};
S.settings.hub = S.settings.hub || {};
S.hubMonths = {};
try { const o = JSON.parse(localStorage.getItem('insp-hub') || 'null'); if (o && o.months) S.hubMonths = o.months; else if (o && o.ym) S.hubMonths = { [o.ym]: { rows: o.rows || [], at: o.at || 0 } }; } catch (e) { S.hubMonths = {}; }
try { S.hubRev = localStorage.getItem('insp-rev') || null; } catch (e) { S.hubRev = null; }
S.hubActs = {};
try { const o = JSON.parse(localStorage.getItem('insp-drafts') || 'null'); S.hubDrafts = o && Array.isArray(o.items) ? o.items : null; } catch (e) { S.hubDrafts = null; }
try { const o = JSON.parse(localStorage.getItem('insp-acts') || 'null'); if (o && o.items) S.hubActs = o.items; } catch (e) { S.hubActs = {}; }
const saveSettings = () => { try { localStorage.setItem('insp-settings', JSON.stringify(S.settings)); } catch (e) {} };
try { const c = JSON.parse(localStorage.getItem('insp-content') || 'null'); if (c && c.src) { applyContent(c.src); S.contentAt = c.at; } } catch (e) { console.error('Innhold', e); }
try { const c = JSON.parse(localStorage.getItem('insp-links') || 'null'); if (c && Array.isArray(c.links)) { S.links = c.links; S.linksAt = c.at; } } catch (e) { console.error('Lenker', e); }

const timers = {}; const chains = {};
function touch(ins) { ins.updatedAt = Date.now(); scheduleSave(ins.id); if (S.view === 'ins' && S.cur === ins.id) refreshProg(); }
function scheduleSave(id) {
  setStatus('Lagrer…');
  clearTimeout(timers[id]);
  timers[id] = setTimeout(() => flush(id), 400);
}
function flush(id) {
  clearTimeout(timers[id]); delete timers[id];
  const ins = S.ins[id]; if (!ins) return Promise.resolve();
  chains[id] = (chains[id] || Promise.resolve()).then(() => DB.put('inspections', clone(ins)))
    .then(() => setStatus('Lagret'))
    .catch(e => { setStatus('Ikke lagret'); toast('Kunne ikke lagre: ' + (e && e.message || e)); });
  return chains[id];
}
function flushAll() { return Promise.all(Object.keys(timers).map(flush)); }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushAll(); });
window.addEventListener('pagehide', flushAll);

/* ---------- Logikk ---------- */
const optsOf = it => it.options || (TYPES[it.type] ? TYPES[it.type].opts : []);
const flagsOf = it => it.flag || (TYPES[it.type] ? TYPES[it.type].flag : []);
const isoOk = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const deadlineOf = (it, v) => !isoOk(v) ? null : it.expiry ? v : it.yearly ? addMonths(v, 12) : null;
function isFlag(it, a) {
  if (!a || a.value == null || a.value === '') return false;
  if (it.type === 'date') { const dl = deadlineOf(it, a.value); return !!dl && dl < todayISO(); }
  if (it.type === 'number') return limitBad(it, a.value);
  return flagsOf(it).includes(a.value);
}
/* Tallpunkt med grense (min/max, f.eks. temperatur minst 65 °C) blir avvik utenfor grensen */
function limitBad(it, v) {
  if (it.min == null && it.max == null) return false;
  const n = numOf(v); return n != null && ((it.min != null && n < it.min) || (it.max != null && n > it.max));
}
const limitText = it => { const u = it.unit ? ' ' + it.unit : ''; return it.min != null && it.max != null ? `Krav: ${it.min}–${it.max}${u}` : it.min != null ? `Krav: minst ${it.min}${u}` : it.max != null ? `Krav: høyst ${it.max}${u}` : ''; };
/* Besvart: bildepunkt når det har minst ett bilde, ellers når det har en verdi */
const hasAnswer = (it, a) => it.type === 'photo' ? !!(a?.photos || []).length : !(a?.value == null || a.value === '' || (Array.isArray(a.value) && !a.value.length));
function toneFor(it, v) {
  if (isFlag(it, { value: v })) return 'bad';
  if (v === 'N/A' || v === 'Merknad' || it.neutral) return 'na';
  if (it.type === 'choice' || it.type === 'multi') return 'sel';
  return 'ok';
}
function secVisible(sec, ins) {
  const c = sec.showIf; if (!c) return true;
  if (c.legacy) return Object.keys(ins.answers).some(k => k.startsWith(c.legacy + '#') || k.startsWith(c.legacy + '.'));
  const v = ins.answers[c.item]?.value;
  if (c.includes) return Array.isArray(v) ? v.includes(c.includes) : !!c.orUnset && v == null;   // orUnset: vises også når «Hvilket sted» aldri er besvart (nye VK-inspeksjoner)
  return true;
}
function itemVisible(it, ins, prefix) {
  const c = it.showIf; if (!c) return true;
  if (c.answered) { const w = ins.answers[prefix + '.' + it.id]?.value; return w != null && w !== ''; }   // gammelt punkt: vises bare i eldre inspeksjoner som har svar på det
  if (c.cold || c.months) { const m = +(ins.date || todayISO()).slice(5, 7); return c.months ? c.months.includes(m) : (m >= 9 || m <= 4); }   // kuldeperiode (sept–april) eller egne måneder, etter inspeksjonsdatoen
  const v = ins.answers[prefix + '.' + c.item]?.value;
  if ('eq' in c) return v === c.eq;
  if ('ne' in c) return v !== c.ne;
  return true;
}
const instCount = (sec, ins) => sec.repeat ? (ins.repeats?.[sec.id] ?? sec.defaultCount ?? 1) : 1;
const prefixOf = (sec, i) => sec.repeat ? sec.id + '#' + i : sec.id;
/* Navn på en gjentatt del: verdien i nameItem (f.eks. leietakernavnet), ellers «Leietaker 3» */
const instName = (sec, ins, i) => { const v = sec.nameItem && ins.answers[prefixOf(sec, i) + '.' + sec.nameItem]?.value; return (v && String(v).trim()) || `${sec.unit} ${i + 1}`; };
const secLabel = (sec, ins, i) => sec.title + (sec.repeat ? ' – ' + instName(sec, ins, i) : '');
function* walk(tpl, ins) {
  for (const sec of tpl.sections) {
    if (!secVisible(sec, ins)) continue;
    const n = instCount(sec, ins);
    for (let i = 0; i < n; i++) {
      const p = prefixOf(sec, i);
      for (const it of sec.items) if (itemVisible(it, ins, p)) yield { sec, i, it, key: p + '.' + it.id };
    }
  }
}
function stats(ins) {
  const r = { flags: 0, actions: 0, open: 0, unanswered: 0, total: 0, photos: 0, warn: 0 };
  for (const x of walk(TPL[ins.templateId], ins)) {
    if (x.it.type === 'heading' || x.it.type === 'info') continue;
    const a = ins.answers[x.key];
    if (isFlag(x.it, a)) r.flags++;
    const acts = a?.actions || [];
    r.actions += acts.length; r.open += acts.filter(z => !z.done).length;
    r.photos += (a?.photos || []).length + acts.reduce((n, z) => n + (z.photos || []).length, 0);
    if (COUNTED.includes(x.it.type)) {
      if (!x.it.opt) {
        r.total++;
        if (!hasAnswer(x.it, a)) r.unanswered++;
      }
      if ((x.it.meter || x.it.calc) && ins.status !== 'complete' && meterCheck(ins, x.it, x.key).level) r.warn++;
    }
  }
  return r;
}
function findItem(tpl, key) {
  const [p, id] = key.split('.');
  const secId = p.split('#')[0];
  const sec = tpl.sections.find(s => s.id === secId);
  return { sec, it: sec?.items.find(i => i.id === id), inst: p.includes('#') ? +p.split('#')[1] : 0 };
}
/* ---------- Måleravlesning: forrige verdi (med historikk fra innholdsfilen), forbruk, advarsler og netto VV ---------- */
const numOf = v => { if (v == null || v === '') return null; const n = Number(String(v).replace(/[\s\u00a0]/g, '').replace(',', '.')); return Number.isFinite(n) ? n : null; };
const nbsp = n => { const [i, d] = String(Math.round(n * 100) / 100).split('.'); return i.replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0') + (d ? ',' + d : ''); };
const hasMeters = tpl => (tpl._hm ??= tpl.sections.some(s => s.items.some(i => i.meter || i.calc)));
function meterSeries(ins, key) {
  const tpl = TPL[ins.templateId], m = new Map(), dmax = ins.date || '9';
  for (const h of tpl.history || []) { const v = numOf(h.v && h.v[key]); if (v != null && h.d <= dmax) m.set(h.d, v); }
  for (const i of Object.values(S.ins)) if (i.id !== ins.id && i.templateId === ins.templateId && i.status === 'complete' && (i.date || '') <= dmax) { const v = numOf(i.answers[key]?.value); if (v != null) m.set(i.date, v); }
  return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([d, v]) => ({ d, v }));
}
function meterCheck(ins, it, key) {
  const ser = meterSeries(ins, key), prev = ser[ser.length - 1] || null, v = numOf(ins.answers[key]?.value);
  const r = { prev, v, diff: null, typical: null, level: null };
  if (v == null) return r;
  if (it.calc && v < 0) { r.level = 'neg'; return r; }
  if (!prev) return r;
  r.diff = v - prev.v;
  const d = []; for (let i = 1; i < ser.length; i++) { const x = ser[i].v - ser[i - 1].v; if (x >= 0) d.push(x); }
  const last = d.slice(-6).sort((a, b) => a - b);
  if (last.length >= 3) r.typical = last[Math.floor(last.length / 2)];
  if (r.diff < 0 && !it.calc) r.level = 'low';   // netto VV er differansen mellom to målere og kan synke litt (måletoleranse), så bare rene målere varsles
  else if (r.typical != null && r.diff > r.typical * 2.5 && r.diff - r.typical >= 8) r.level = 'high';
  return r;
}
/* Tall med dev: endring mot forrige som er større enn ±dev er en merknad (ikke avvik). Brukes for sprinklertrykk. */
function devHint(ins, it, key) {
  const p = numOf(prevValue(ins, key)), v = numOf(ins.answers[key]?.value), u = it.unit ? ' ' + it.unit : '';
  if (p == null || v == null) return '';
  const d = Math.round((v - p) * 100) / 100;
  if (Math.abs(d) <= it.dev) return `<span class="muted small">Innenfor ±${String(it.dev).replace('.', ',')}${esc(u)} fra forrige</span>`;
  return `<span class="t-warn small">${d > 0 ? '+' : ''}${String(d).replace('.', ',')}${esc(u)} siden forrige. Mer enn ±${String(it.dev).replace('.', ',')}${esc(u)}: skriv mulig årsak i notat.</span>`;
}
function meterHint(ins, it, key) {
  const c = meterCheck(ins, it, key), u = esc(it.unit || ''); let h = '';
  if (c.prev) h += `<span class="prev">Forrige: ${nbsp(c.prev.v)} ${u} (${fmt(c.prev.d).slice(0, 5)})</span>`;
  if (c.diff != null && c.level !== 'low') h += `<span class="muted small">Forbruk siden forrige: ${c.diff >= 0 ? '+' : ''}${nbsp(c.diff)} ${u}</span>`;
  if (c.level === 'low') h += `<span class="t-bad small">Lavere enn forrige avlesning (${nbsp(c.diff)} ${u}). En måler teller bare oppover, så sjekk tallet.</span>`;
  else if (c.level === 'high') h += `<span class="t-warn small">Uvanlig høyt. Vanlig er ca. ${nbsp(c.typical)} ${u} per måned. Kontroller avlesningen.</span>`;
  else if (c.level === 'neg') h += `<span class="t-bad small">Sirkulasjon er høyere enn varmtvann. Sjekk begge tallene.</span>`;
  return h;
}
/* Netto varmtvann = varmtvann minus sirkulasjon (tom sirkulasjon regnes som 0). Lagres som vanlig svar, så PDF og historikk virker som før. */
function syncCalc(ins) {
  const tpl = TPL[ins.templateId]; let ch = false;
  for (const sec of tpl.sections) if (!sec.repeat) for (const it of sec.items) if (it.calc) {
    const k = sec.id + '.' + it.id, a = numOf(ins.answers[it.calc.a]?.value), m = numOf(ins.answers[it.calc.minus]?.value) ?? 0;
    const v = a == null ? null : String(Math.round((a - m) * 100) / 100), old = ins.answers[k]?.value ?? null;
    if (v !== old && !(v == null && !ins.answers[k])) { A(ins, k).value = v; ch = true; }
  }
  return ch;
}
function refreshMeters(ins) {
  const tpl = TPL[ins.templateId]; if (!tpl || !hasMeters(tpl)) return;
  syncCalc(ins);
  document.querySelectorAll('[data-mh]').forEach(el => { const { it } = findItem(tpl, el.dataset.mh); if (it) el.innerHTML = meterHint(ins, it, el.dataset.mh); });
  document.querySelectorAll('[data-cv]').forEach(el => { const v = numOf(ins.answers[el.dataset.cv]?.value); el.textContent = v == null ? '–' : nbsp(v); });
}
const MONTHS = ['januar', 'februar', 'mars', 'april', 'mai', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'desember'];
function mailRows(ins) {
  const tpl = TPL[ins.templateId], [y, m, d] = (ins.date || '').split('-');
  const rows = [['Dato', `${d}.${m}.${(y || '').slice(2)}`]];
  for (const x of walk(tpl, ins)) if (x.it.mail) { const v = numOf(ins.answers[x.key]?.value); rows.push([typeof x.it.mail === 'string' ? x.it.mail : x.it.label, v == null ? '' : nbsp(v)]); }
  rows.push(['Navn på innsender', ins.by || '']);
  return rows;
}
/* E-post: mailto kan ikke bære tabell (Gmail på iOS slår sammen linjeskift og tabulator). Tabellen kopieres derfor som ekte HTML-tabell, og e-posten åpnes med mottaker, emne og innledning. */
function mailTableHTML(rows) {
  const td = 'border:1px solid #999;padding:3px 10px;font-family:Arial,Helvetica,sans-serif;font-size:14px';
  return `<table style="border-collapse:collapse">${rows.map(r => `<tr><td style="${td}">${esc(r[0])}</td><td style="${td};text-align:right">${esc(r[1])}</td></tr>`).join('')}</table>`;
}
async function mailClip(ins) {
  const rows = mailRows(ins), plain = rows.map(r => r.join('\t')).join('\r\n');
  try {
    if (window.ClipboardItem && navigator.clipboard && navigator.clipboard.write) await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([mailTableHTML(rows)], { type: 'text/html' }), 'text/plain': new Blob([plain], { type: 'text/plain' }) })]);
    else await navigator.clipboard.writeText(plain);
    return true;
  } catch (e) { return false; }
}
async function mailCopy(ins) {
  if (!ins) return;
  if (await mailClip(ins)) toast('Tabellen er kopiert. Lim den inn i e-posten.', 3500);
  else window.prompt('Kopier tabellen', mailRows(ins).map(r => r.join('\t')).join('\n'));
}
async function mailOpen(ins) {
  if (!ins) return;
  const m = TPL[ins.templateId].mail || {}, rows = mailRows(ins), mnd = MONTHS[+(ins.date || '').slice(5, 7) - 1] || '';
  const ok = await mailClip(ins);
  let body = (m.intro || 'Hei.\n\nHer kommer tallene for {mnd}.').replace('{mnd}', mnd).replace(/\r?\n/g, '\r\n') + '\r\n\r\n';
  if (!ok) body += rows.map(r => r.join(': ')).join('\r\n');   // uten utklippstavle: tallene som vanlige linjer i teksten
  else toast('Tabellen er kopiert. Lim den inn i e-posten (trykk i teksten, Lim inn).', 6000);
  const q = [m.cc ? 'cc=' + encodeURIComponent(m.cc) : '', 'subject=' + encodeURIComponent(m.subject || ''), 'body=' + encodeURIComponent(body)].filter(Boolean).join('&');
  location.href = `mailto:${m.to || ''}?${q}`;
}
/* ---------- Målerstand og forbruk: felles modell for PDF og Excel ---------- */
function meterModel(tpl, upto) {
  upto = upto || '9999-12-31';
  const pts = [];
  for (const sec of tpl.sections) if (!sec.repeat) for (const it of sec.items) if (it.meter || it.calc) pts.push({ key: sec.id + '.' + it.id, it, calc: it.calc || null, unit: it.unit || 'm³',
    label: it.label, title: (typeof it.mail === 'string' ? it.mail : it.label.replace(/, avlest$/, '')) + (it.calc ? ' (netto)' : ''), graph: !!it.mail });
  const byDate = new Map(), put = (d, k, v) => { if (v == null || d > upto) return; if (!byDate.has(d)) byDate.set(d, {}); byDate.get(d)[k] = v; };
  for (const h of tpl.history || []) for (const p of pts) if (!p.calc) put(h.d, p.key, numOf(h.v && h.v[p.key]));
  for (const i of Object.values(S.ins)) if (i.templateId === tpl.id && i.date) for (const p of pts) put(i.date, p.key, numOf(i.answers[p.key]?.value));
  for (const p of pts) if (p.calc) for (const [d, v] of byDate) if (v[p.key] == null) { const a = v[p.calc.a]; if (a != null) v[p.key] = Math.round((a - (v[p.calc.minus] ?? 0)) * 100) / 100; }
  const dates = [...byDate.keys()].sort();
  if (!pts.some(p => p.graph)) pts.forEach(p => { p.graph = true; });
  for (const p of pts) {
    p.vals = dates.map(d => byDate.get(d)[p.key] ?? null);
    p.use = dates.map((d, i) => i && p.vals[i] != null && p.vals[i - 1] != null ? Math.round((p.vals[i] - p.vals[i - 1]) * 100) / 100 : null);
    const u = p.use.filter(x => x != null); p.avg = u.length ? u.reduce((a, b) => a + b, 0) / u.length : null;
  }
  return { pts, dates };
}
const mon3 = d => MONTHS[+d.slice(5, 7) - 1].slice(0, 3);
function meterBars(d, x, y, w, h, p, dates) {
  const idx = []; for (let i = 1; i < dates.length; i++) idx.push(i);
  const sel = idx.slice(-18), vals = sel.map(i => p.use[i]);
  d.text(p.title, x, y + 3, { size: 8.5, bold: true, color: RC.ink });
  const px = x + 9, py = y + 7, pw = w - 10, ph = h - 7 - 6, nv = vals.filter(v => v != null);
  if (!nv.length) { d.text('Ingen forbruk å vise ennå', px, py + ph / 2, { size: 8, color: RC.muted }); return; }
  const hi = Math.max(1, ...nv), lo = Math.min(0, ...nv), rng = hi - lo, Y = v => py + ph - (v - lo) / rng * ph, base = Y(0);
  d.line(px, py, px + pw, py, RC.line, 0.15); d.line(px, base, px + pw, base, RC.muted, 0.25);
  d.text(nbsp(Math.round(hi)), px - 1.5, py + 2, { size: 6, color: RC.muted, align: 'right' }); d.text('0', px - 1.5, base + 1.5, { size: 6, color: RC.muted, align: 'right' });
  const slot = pw / sel.length, bw = Math.min(slot * 0.62, 9);
  sel.forEach((di, j) => {
    const v = p.use[di], cx = px + slot * (j + 0.5);
    if (v != null) {
      const col = RC.acc, t = Y(Math.max(v, 0)), b = Y(Math.min(v, 0));
      d.rect(cx - bw / 2, t, bw, Math.max(b - t, 0.3), col);
      if (slot >= 4.6) d.text(nbsp(Math.round(v * 10) / 10), cx, (v >= 0 ? t - 0.8 : base - 0.8), { size: 5.8, color: RC.muted, align: 'center' });
    }
    if (slot >= 5.2 || j % 2 === 0) d.text(mon3(dates[di]), cx, py + ph + 3.6, { size: 6.2, color: RC.muted, align: 'center' });
  });
}
function meterPages(d, model, o) {
  const { pts, dates } = model, { W, M, CW, TOP, BOT } = o;
  if (dates.length < 1) return;
  const unit = (pts[0].unit || 'm³').replace('³', '3');
  let y = o.y;
  if (y + 70 > BOT) { d.addPage(); y = TOP; }
  d.text('Målerstand', M, y + 4, { size: 16, bold: true, color: RC.ink }); d.line(M, y + 8, W - M, y + 8, RC.acc, 0.35); y += 12;
  d.text(`Avlest stand (${unit}), nyeste måned først. Netto varmtvann = varmtvann minus sirkulasjon.`, M, y + 2, { size: 8.5, color: RC.muted }); y += 6;
  const desc = [...dates.keys()].reverse(), PER = 6, LW = 58, cw = (CW - LW) / PER, rh = 4.7;
  for (let b = 0; b < desc.length; b += PER) {
    const blk = desc.slice(b, b + PER), bh = 7 + pts.length * rh + 4;
    if (y + bh > BOT) { d.addPage(); y = TOP; }
    d.rect(M, y, CW, 6.2, RC.acc);
    blk.forEach((di, j) => d.text(dates[di].slice(8, 10) + '.' + dates[di].slice(5, 7) + '.' + dates[di].slice(2, 4), M + LW + cw * (j + 1) - 2, y + 4.4, { size: 8, bold: true, color: RC.white, align: 'right' }));
    d.text('Måler', M + 2, y + 4.4, { size: 8, bold: true, color: RC.white });
    y += 6.2;
    pts.forEach((p, r) => {
      if (p.calc) d.rect(M, y, CW, rh, RC.selBg); else if (r % 2) d.rect(M, y, CW, rh, RC.tint);
      let lab = p.calc ? p.title : p.label; while (d.width(lab, 8, !!p.calc) > LW - 3 && lab.length > 4) lab = lab.slice(0, -2);
      d.text(lab === (p.calc ? p.title : p.label) ? lab : lab + '…', M + 2, y + 3.4, { size: 8, bold: !!p.calc, color: RC.ink });
      blk.forEach((di, j) => { const v = p.vals[di]; d.text(v == null ? '–' : nbsp(v), M + LW + cw * (j + 1) - 2, y + 3.4, { size: 8, bold: di === dates.length - 1 || !!p.calc, color: v == null ? RC.muted : RC.ink, align: 'right' }); });
      y += rh;
    });
    d.line(M, y, W - M, y, RC.line, 0.2); y += 5;
  }
  const gp = pts.filter(p => p.graph);
  if (dates.length > 1 && gp.length) {
    d.addPage(); y = TOP;
    d.text('Forbruk per måned', M, y + 4, { size: 16, bold: true, color: RC.ink }); d.line(M, y + 8, W - M, y + 8, RC.acc, 0.35); y += 12;
    d.text(`Forbruk (${unit}) = avlesning minus forrige avlesning.`, M, y + 2, { size: 8, color: RC.muted }); y += 7;
    const cwid = (CW - 8) / 2, chh = 46;
    gp.forEach((p, i) => {
      if (i % 2 === 0 && y + chh > BOT) { d.addPage(); y = TOP; }
      meterBars(d, M + (i % 2) * (cwid + 8), y, cwid, chh - 4, p, dates);
      if (i % 2 === 1) y += chh;
    });
  }
}
async function makeXlsx(ins) {
  if (!ins) return;
  const tpl = TPL[ins.templateId], { pts, dates } = meterModel(tpl);
  if (!dates.length) { toast('Ingen avlesninger å lage Excel av ennå', 3500); return; }
  const X = XLSX, n = dates.length, k = n - 1, qM = X.q('Målerstand'), qF = X.q('Forbruk');
  const hdr = t => ({ v: t, s: 1 }), nm = p => p.calc ? p.title : p.label, di = j => n - 1 - j;   // kolonne j = nyeste først
  const rowOf = new Map(pts.map((p, i) => [p.key, i + 2]));
  // Målerstand: målernavn nedover, datoer på toppraden (nyeste til venstre). Netto er formler (varmtvann minus sirkulasjon).
  const rowsM = [];
  rowsM[0] = [hdr('Måler'), ...dates.map((_, j) => ({ v: X.serial(dates[di(j)]), s: 9 }))];
  pts.forEach((p, r) => rowsM.push([{ v: nm(p), s: 5 }, ...dates.map((_, j) => {
    const v = p.vals[di(j)]; if (v == null) return null; const L = X.col(j + 1);
    return p.calc ? { f: `${L}${rowOf.get(p.calc.a)}-N(${L}${rowOf.get(p.calc.minus)})`, v, s: 8 } : { v, s: 3 };
  })]));
  const widths = [46, ...dates.map(() => 12)];
  const sheets = [{ name: 'Målerstand', rows: rowsM, cols: widths, freeze: { c: 1, r: 1 } }];
  if (k > 0) {
    // Forbruk: forskjell mot forrige avlesning (kolonnen til høyre), formler mot Målerstand.
    const rowsF = [[hdr('Måler'), ...Array.from({ length: k }, (_, j) => ({ f: `${qM}!${X.col(j + 1)}1`, v: X.serial(dates[di(j)]), s: 9 }))]];
    pts.forEach((p, r) => rowsF.push([{ v: nm(p), s: 5 }, ...Array.from({ length: k }, (_, j) => {
      const v = p.use[di(j)]; if (v == null) return null; const L = X.col(j + 1), P = X.col(j + 2), R = r + 2;
      return { f: `IF(AND(ISNUMBER(${qM}!${L}${R}),ISNUMBER(${qM}!${P}${R})),${qM}!${L}${R}-${qM}!${P}${R},"")`, v, s: 3 };
    })]));
    sheets.push({ name: 'Forbruk', rows: rowsF, cols: [46, ...Array.from({ length: k }, () => 12)], freeze: { c: 1, r: 1 } });
    const gp = pts.map((p, r) => ({ p, r: r + 2 })).filter(x => x.p.graph);
    const catV = Array.from({ length: k }, (_, j) => X.serial(dates[di(j)]));
    const charts = gp.map((x, g) => ({
      title: x.p.title, rev: true, cat: { f: `${qF}!$B$1:$${X.col(k)}$1`, vals: catV },
      series: [{ name: 'Forbruk', f: `${qF}!$B$${x.r}:$${X.col(k)}$${x.r}`, vals: Array.from({ length: k }, (_, j) => x.p.use[di(j)]), color: '058479', type: 'bar' }],
      a: { c0: (g % 2) * 9, r0: 2 + Math.floor(g / 2) * 17, c1: (g % 2) * 9 + 8, r1: 2 + Math.floor(g / 2) * 17 + 16 },
    }));
    sheets.push({ name: 'Grafer', rows: [[{ v: 'Forbruk per måned (diagrammene bruker arket Forbruk)', s: 5 }]], cols: [], noGrid: true, charts });
  }
  const blob = XLSX.build({ sheets });
  const name = `${tpl.name} målerstand og forbruk ${todayISO()}.xlsx`.replace(/[\\/:*?"<>|]/g, '');
  S.ready_file = { file: new File([blob], name, { type: blob.type }), title: 'Excel-filen er klar' };
  render();
}
function prevValue(ins, key) {
  if (TPL[ins.templateId]?.history) { const s = meterSeries(ins, key); return s.length ? s[s.length - 1].v : null; }
  const list = Object.values(S.ins).filter(i => i.id !== ins.id && i.templateId === ins.templateId && i.status === 'complete' && (i.date || '') <= (ins.date || '9'))
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.updatedAt - a.updatedAt);
  for (const i of list) { const v = i.answers[key]?.value; if (v != null && v !== '') return v; }
  return null;
}
const freqLabel = t => t.days === 7 ? 'Ukentlig' : t.months === 1 ? 'Månedlig' : t.months === 3 ? 'Kvartalsvis' : t.months === 6 ? 'Halvårlig' : 'Hver ' + t.months + '. mnd';
/* Kalenderperioder: måned, kvartal og halvår følger kalenderen. Blå ved start, gul fra 20., rød fra 29. (eller siste dag i kort måned) i utløpsmåneden. */
const PERIOD_THIS = { 1: 'denne måneden', 3: 'dette kvartalet', 6: 'dette halvåret' };
const monthIdx = s => { const [y, m] = s.split('-').map(Number); return y * 12 + m - 1; };
const periodOf = (s, m) => Math.floor(monthIdx(s) / m);
const periodStart = (p, m) => { const mi = p * m; return `${String(Math.floor(mi / 12)).padStart(4, '0')}-${String(mi % 12 + 1).padStart(2, '0')}-01`; };
const periodEnd = (p, m) => addDays(periodStart(p + 1, m), -1);
function dueInfo(t, last) {
  if (!last) return { cls: 'na', text: 'Ikke utført i appen ennå' };
  if (t.days || !PERIOD_THIS[t.months]) {
    const next = t.days ? addDays(last.date, t.days) : addMonths(last.date, t.months);
    const d = daysBetween(todayISO(), next);
    if (d < 0) return { cls: 'bad', text: 'Forfalt ' + fmt(next), date: next };
    if (d <= (t.days ? 2 : 7)) return { cls: 'warn', text: 'Forfaller ' + fmt(next), date: next };
    return { cls: 'ok', text: 'Neste ' + fmt(next), date: next };
  }
  const m = t.months, today = todayISO(), pNow = periodOf(today, m), pLast = periodOf(last.date, m);
  if (pLast >= pNow) { const nx = periodStart(pNow + 1, m); return { cls: 'ok', text: 'Neste fra ' + fmt(nx), date: nx }; }
  if (pLast < pNow - 1) { const e = periodEnd(pLast + 1, m); return { cls: 'bad', text: 'Forfalt ' + fmt(e), date: e }; }
  const end = periodEnd(pNow, m);
  if (monthIdx(today) !== (pNow + 1) * m - 1) return { cls: 'blue', text: 'Frist ' + fmt(end), date: end };
  const day = Number(today.slice(8, 10));
  if (day >= 29 || today === end) return { cls: 'bad', text: 'Forfaller ' + fmt(end), date: end };
  if (day >= 20) return { cls: 'warn', text: 'Forfaller ' + fmt(end), date: end };
  return { cls: 'blue', text: 'Frist ' + fmt(end), date: end };
}
const covOf = (c, ins) => c.t === ins.templateId || (c.alt || []).includes(ins.templateId);   // alt: eldre mal-id som fortsatt teller (VK/SVK ble delt i å9)
function covMatch(c, key, ins) {
  const dot = key.indexOf('.'), p = key.slice(0, dot), id = key.slice(dot + 1), sec = p.split('#')[0];
  if (c.x.includes(id)) return false;
  if (!c.k.some(k => k === sec || k === sec + '.' + id)) return false;
  if (c.w && ins.answers[p + '.' + c.w[0]]?.value !== c.w[1]) return false;
  return true;
}
function covItems(c, ins) {
  const t = TPL[c.t], out = [];
  for (const x of walk(t, ins)) if (x.it.type !== 'heading' && x.it.type !== 'info' && covMatch(c, x.key, ins)) out.push(x);
  return out;
}
const answered = a => a && a.value != null && a.value !== '' && !(Array.isArray(a.value) && !a.value.length);
const unresolved = a => !(a.actions || []).length || a.actions.some(z => !z.done);
let anlCache = null, openCache = null, runCache = null;
/* Gjengangere: samme punkt med avvik i de tre siste fullførte rundene av en mal.
   Egne runder leses fra telefonen, andres fra Hub-loggen (feltet fl, som sendes fra og med FL_FROM). Runder uten fl regnes som uten avvik. */
const FL_FROM = '2026-11-10';
function flagKeys(i) {
  const out = [], t = TPL[i.templateId]; if (!t) return out;
  for (const x of walk(t, i)) if (x.it.type !== 'heading' && x.it.type !== 'info' && isFlag(x.it, i.answers[x.key])) out.push(x.key);
  return out;
}
function runsOf(tid) {
  runCache ||= {}; if (runCache[tid]) return runCache[tid];
  const out = [], seen = new Set();
  for (const i of Object.values(S.ins)) if (i.status === 'complete' && i.templateId === tid && i.date) { seen.add(i.id); out.push({ id: i.id, date: i.date, at: i.completedAt || i.updatedAt || 0, fl: flagKeys(i) }); }
  for (const r of hubRows()) if (r.tpl === tid && r.date && !seen.has(r.id)) { seen.add(r.id); out.push({ id: r.id, date: r.date, at: r.at || 0, fl: Array.isArray(r.fl) ? r.fl : [] }); }
  return (runCache[tid] = out.sort((a, b) => b.date.localeCompare(a.date) || b.at - a.at));
}
function repeatKeys(tid) {
  const r = runsOf(tid).slice(0, 3);
  return r.length < 3 ? [] : r[0].fl.filter(k => r[1].fl.includes(k) && r[2].fl.includes(k)).map(key => ({ key, dates: r.map(x => x.date).reverse() }));
}
/* Antall fullførte runder på rad, rett før denne, der punktet hadde avvik. */
function priorStreak(ins, key) {
  let n = 0;
  for (const r of runsOf(ins.templateId)) {
    if (r.id === ins.id || (ins.status === 'complete' && r.date > ins.date)) continue;
    if (r.fl.includes(key)) n++; else break;
  }
  return n;
}
function anlState(a) {
  anlCache ||= {};
  if (anlCache[a.id]) return anlCache[a.id];
  const all = Object.values(S.ins);
  const done = all.filter(i => i.status === 'complete').sort((x, y) => (y.date || '').localeCompare(x.date || '') || y.updatedAt - x.updatedAt);
  const covs = [], hist = [], open = [];
  for (const c of a.cov) {
    const t = TPL[c.t]; let last = null, lastFlags = [];
    for (const i of done) {
      if (!covOf(c, i)) continue;
      const items = covItems(c, i).filter(x => answered(i.answers[x.key]) || (i.answers[x.key]?.actions || []).length);
      if (!items.length) continue;
      const flags = items.filter(x => isFlag(x.it, i.answers[x.key]));
      hist.push({ i, t, n: items.length, flags });
      if (!last) { last = i; lastFlags = flags.filter(x => unresolved(i.answers[x.key])); }
    }
    for (const i of all) if (covOf(c, i)) for (const [key, ans] of Object.entries(i.answers))
      for (const act of ans.actions || []) if (!act.done && covMatch(c, key, i)) open.push(locItem(i, key, act));
    let remote = null; const ck = a.id + '|' + a.cov.indexOf(c);
    for (const r of hubRows()) if (Array.isArray(r.ac) && r.ac.includes(ck) && r.date && (!remote || r.date > remote)) remote = r.date;
    const lastDate = last && (!remote || last.date >= remote) ? last.date : remote;
    const next = lastDate ? (t.days ? addDays(lastDate, t.days) : addMonths(lastDate, t.months)) : null;
    covs.push({ c, t, last, lastDate, flags: lastFlags, rep: repeatKeys(c.t).filter(z => covMatch(c, z.key, last || { answers: {} })), next, du: dueInfo(t, lastDate ? { date: lastDate } : null), d: next ? daysBetween(todayISO(), next) : null, draft: all.find(i => i.templateId === c.t && i.status !== 'complete') });
  }
  for (const i of all) if (i.anl === a.id) {
    const acts = Object.entries(i.answers).flatMap(([key, ans]) => (ans.actions || []).map(act => ({ key, act })));
    for (const { key, act } of acts) if (!act.done) open.push(locItem(i, key, act));
    if (i.status === 'complete') hist.push({ i, t: TPL.avvik, n: 1, flags: acts.map(z => ({ it: { label: (z.act.text || 'Avvik').split('\n')[0] } })) });
  }
  for (const x of openAll()) if (x.rec && x.anl.includes(a.id)) open.push(x);
  hist.sort((x, y) => (y.i.date || '').localeCompare(x.i.date || ''));
  const dated = covs.filter(x => x.lastDate).sort((x, y) => rank[x.du.cls] - rank[y.du.cls] || (x.du.date || '').localeCompare(y.du.date || ''));
  const worst = dated[0], nextDue = worst?.du.date || null;
  const nflag = covs.reduce((n, x) => n + x.flags.length, 0);
  let cls, text;
  if (open.length || nflag) { cls = 'bad'; text = [open.length ? open.length + (open.length === 1 ? ' åpen handling' : ' åpne handlinger') : '', nflag ? nflag + ' avvik' : ''].filter(Boolean).join(' · '); }
  else if (!worst) { cls = 'na'; text = 'Ikke kontrollert i Argus ennå'; }
  else { cls = worst.du.cls; text = worst.du.text; }
  if (cls === 'bad' && worst && worst.du.cls === 'bad' && (open.length || nflag)) text += ' · forfalt';
  const reps = covs.flatMap(x => x.rep.map(z => ({ ...z, t: x.t, label: findItem(x.t, z.key).it?.label || z.key })));
  if (reps.length) text += ' · gjenganger';
  return (anlCache[a.id] = { covs, hist, open, nextDue, cls, text, reps });
}
const A = (ins, key) => (ins.answers[key] ||= {});
const cur = () => S.ins[S.cur];

function newInspection(tid) {
  const t = TPL[tid], date = todayISO();
  const ins = { id: uid(), templateId: tid, site: t.site, date, by: S.settings.by, status: 'draft', answers: {}, repeats: {}, createdAt: Date.now(), updatedAt: Date.now() };
  for (const sec of t.sections) for (const it of sec.items) if (it.auto === 'septApril') {
    const m = new Date().getMonth() + 1;
    ins.answers[prefixOf(sec, 0) + '.' + it.id] = { value: (m >= 9 || m <= 4) ? 'Ja' : 'Nei' };
  }
  const prev = Object.values(S.ins).filter(i => i.templateId === tid && i.status === 'complete').sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.updatedAt - a.updatedAt)[0];
  if (prev) for (const sec of t.sections) for (const it of sec.items) if (it.carry) {
    const k = prefixOf(sec, 0) + '.' + it.id, v = prev.answers[k]?.value;
    if (v) ins.answers[k] = { value: v };
  }
  // Gjentatte deler med navn (leietakere): samme liste som forrige runde, ellers listen i sjekklisten (sec.names)
  for (const sec of t.sections) if (sec.repeat && sec.nameItem) {
    const names = prev ? Array.from({ length: instCount(sec, prev) }, (_, i) => prev.answers[prefixOf(sec, i) + '.' + sec.nameItem]?.value || '') : (sec.names || []);
    if (!names.some(Boolean)) continue;
    ins.repeats[sec.id] = names.length;
    names.forEach((v, i) => { if (v) ins.answers[prefixOf(sec, i) + '.' + sec.nameItem] = { value: v }; });
  }
  S.ins[ins.id] = ins; flush(ins.id);
  openIns(ins.id);
}
function openSite(id) { S.tab = 'sites'; S.site = id; S.anlOpen = false; S.anl = null; S.cur = null; S.showAllHist = false; S.view = 'site'; render(); window.scrollTo(0, 0); }
function openAnl(id) { S.anl = id; S.site = ANL[id].site; S.view = 'anl'; S.cur = null; render(); window.scrollTo(0, 0); }
function avSite(ins) {
  const site = SITES.find(x => x.id === ins.siteId);
  ins.tl = site?.tl;
  ins.site = [site?.name, ins.anl && ANL[ins.anl] ? ANL[ins.anl].name : ins.annet ? 'Annet' : '', (ins.where || '').trim()].filter(Boolean).join(' – ');
}
function newAvvik(o = {}) {
  const siteId = o.anl ? ANL[o.anl].site : (o.site || S.settings.lastSite || null), id = uid();
  const ins = { id: uid(), templateId: 'avvik', siteId, anl: o.anl || null, annet: false, where: '', date: todayISO(), by: S.settings.by, status: 'draft',
    answers: { 'avvik.feil': { actions: [{ id, text: '', due: addDays(todayISO(), 14), who: S.settings.by, prio: 'Middels', done: false }] } }, repeats: {}, createdAt: Date.now(), updatedAt: Date.now() };
  avSite(ins);
  S.ins[ins.id] = ins; flush(ins.id); openIns(ins.id);
  S.pickKey = 'avvik.feil'; S.pickAid = null; $('#filepick').click();
}
function openIns(id) { S.cur = id; S.view = 'ins'; S.confirmFinish = false; render(); window.scrollTo(0, 0); }
function goHome(root) { flushAll(); syncTrello(); if (root) { S.anl = null; S.site = null; S.moreSec = null; } S.cur = null; S.view = S.anl ? 'anl' : S.site ? 'site' : 'home'; render(); window.scrollTo(0, 0); }

/* ---------- Visning ---------- */
const app = $('#app');
function setStatus(t) { const el = $('#save-status'); if (el) el.textContent = t; }
let toastTimer;
function toast(t, ms = 2600) { const el = $('#toast'); el.textContent = t; el.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, ms); }

function render() {
  anlCache = null; openCache = null; runCache = null;
  const bar = $('#topbar');
  if (S.view === 'anl' && ANL[S.anl] && S.ready) {
    bar.innerHTML = `<button class="back" data-act="to-site" aria-label="Tilbake til bygget">‹ ${SITES.find(x => x.id === ANL[S.anl].site).short}</button><div class="bar-title">${esc(ANL[S.anl].name)}</div><div class="bar-status"></div>`;
    app.innerHTML = renderAnl();
  } else if (S.view === 'site' && S.site && S.ready) {
    bar.innerHTML = `<button class="back" data-act="home-root" aria-label="Tilbake til byggene">‹ Bygg</button><div class="bar-title">${esc(SITES.find(x => x.id === S.site).name)}</div><div class="bar-status"></div>`;
    app.innerHTML = renderSite();
  } else if (S.view === 'inbox' && S.ready) {
    bar.innerHTML = `<button class="back" data-act="home-root" aria-label="Tilbake">‹ ${tabName()}</button><div class="bar-title">Innmeldinger</div><div class="bar-status"></div>`;
    app.innerHTML = renderInbox();
  } else if (S.view === 'links' && S.ready) {
    bar.innerHTML = `<button class="back" data-act="home-root" aria-label="Tilbake">‹ ${tabName()}</button><div class="bar-title">Del lenker</div><div class="bar-status"></div>`;
    app.innerHTML = renderLinks();
  } else if (S.view === 'ins' && cur()) {
    const t = TPL[cur().templateId];
    bar.innerHTML = `<button class="back" data-act="home" aria-label="Tilbake">‹ ${S.anl && ANL[S.anl] ? 'Anlegg' : S.site ? SITES.find(x => x.id === S.site).short : tabName()}</button><div class="bar-title">${esc(t.name)}</div><div class="bar-status" id="save-status">Lagret</div>`;
    app.innerHTML = renderIns();
  } else if (S.moreSec && S.ready && TEMPLATES.length) {
    bar.innerHTML = `<button class="back" data-act="more-back" aria-label="Tilbake til Mer">‹ Mer</button><div class="bar-title">${MORE_T[S.moreSec] || 'Innstillinger'}</div><div class="bar-status"></div>`;
    app.innerHTML = renderSettings(S.moreSec);
  } else {
    const tabbed = S.ready && TEMPLATES.length;
    bar.innerHTML = `<div class="brand"><span class="brand-name">${tabbed ? tabName() : 'Argus'}</span><span class="brand-co">${esc(tabbed && S.tab === 'today' ? todayLong() : S.settings.company)}</span></div>`;
    app.innerHTML = S.ready ? renderHome() : (S.error ? `<p class="empty">${esc(S.error)}</p>` : '<p class="empty">Laster…</p>');
  }
  { const tabs = $('#tabs'), bar2 = $('#insbar'), showTabs = !!(S.ready && TEMPLATES.length) && !(S.view === 'ins' && cur()), showBar = insBarOn();
    tabs.hidden = !showTabs; tabs.innerHTML = showTabs ? tabsHTML() : '';
    bar2.hidden = !showBar; bar2.innerHTML = showBar ? insBarHTML(stats(cur())) : '';
    document.body.classList.toggle('has-tabs', showTabs); document.body.classList.toggle('has-insbar', showBar); }
  renderSheet();
  hydratePhotos();
}

function installHint() {
  const standalone = window.navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (standalone || !ios) return '';
  return `<div class="notice"><strong>Installer før du starter.</strong> Trykk på Del-knappen i Safari og velg «Legg til på Hjem-skjerm». Appen på hjemskjermen har egen lagring og virker uten dekning, så inspeksjoner du lager her i Safari blir ikke med dit.</div>`;
}

function renderGate() {
  const h = S.settings.hub;
  return `<section class="panel"><h2 class="h2">Koble til Argus Hub</h2>
    <p class="muted small">Sjekklister og bygg lastes fra Hub etter at du har lagt inn koden. Du får adresse og kode av den som administrerer Argus. Alt du har gjort på denne telefonen ligger trygt og kommer tilbake når du er koblet til.</p>
    <label class="fld"><span>Hub-adresse</span><input data-hub="url" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="https://…workers.dev" value="${esc(h.url || '')}"></label>
    <label class="fld"><span>Hub-kode</span><input type="password" data-hub="code" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(h.code || '')}"></label>
    ${S.gateErr || S.hubErrMsg ? `<p class="t-bad small">${esc(S.gateErr || S.hubErrMsg)}</p>` : ''}
    <div class="row-btns"><button class="btn primary" data-act="gate-connect">${S.hubBusy ? 'Kobler til…' : 'Koble til'}</button></div>
    <p class="muted small">Administrator: <button class="link" data-act="content-upload">last opp innholdsfil</button></p></section>`;
}
/* ---------- Forside: fire faner (I dag, Bygg, Handlinger, Mer) ---------- */
const TABS = [['today', 'I dag'], ['sites', 'Bygg'], ['acts', 'Handlinger'], ['more', 'Mer']];
const tabName = () => (TABS.find(x => x[0] === S.tab) || TABS[0])[1];
const svgIc = d => `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const TAB_ICON = {
  today: svgIc('<path d="M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z"/><path d="M3 10h18M8 3v4M16 3v4M9 15l2 2 4-4"/>'),
  sites: svgIc('<path d="M4 21V5l8-2v18M12 9l8 2v10M2 21h20M7 8h2M7 12h2M7 16h2"/>'),
  acts: svgIc('<path d="M9 11l3 3 8-8"/><path d="M20 12v7a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h11"/>'),
  more: svgIc('<circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/>'),
};
const MORE_T = { me: 'Meg', conn: 'Tilkobling', admin: 'Administrator' };
const todayLong = () => new Date().toLocaleDateString('nb-NO', { weekday: 'long', day: 'numeric', month: 'long' });
const inboxNew = () => (S.inbox || []).filter(x => x.status === 'ny').length;
function tabsHTML() {
  const badge = { acts: allOpen().length, more: inboxNew() };
  return TABS.map(([id, name]) => `<button type="button" class="tab" data-act="tab" data-id="${id}"${S.tab === id ? ' aria-current="page"' : ''}>${TAB_ICON[id]}<span>${name}</span>${badge[id] ? `<span class="badge">${badge[id]}<span class="sr"> ${id === 'acts' ? 'åpne handlinger' : 'nye innmeldinger'}</span></span>` : ''}</button>`).join('');
}

function renderHome() {
  if (!TEMPLATES.length) return renderGate();
  return S.tab === 'sites' ? renderSites() : S.tab === 'acts' ? renderActs() : S.tab === 'more' ? renderMore() : renderToday();
}

/* Runder som bør gjøres nå, på tvers av bygg. Påbegynte vises for seg, ferdige i perioden utelates. */
function dueRows() {
  const done = doneList(), out = [];
  for (const site of SITES) for (const id of site.tpls) {
    const t = TPL[id]; if (!t) continue;
    if (Object.values(S.ins).some(i => i.templateId === id && i.status !== 'complete')) continue;
    const du = dueInfo(t, lastOf(id, done));
    if (du.cls !== 'ok') out.push({ t, site, du });
  }
  return out.sort((x, y) => rank[x.du.cls] - rank[y.du.cls] || (x.du.date || '9').localeCompare(y.du.date || '9'));
}

function renderToday() {
  const all = Object.values(S.ins);
  const drafts = all.filter(i => i.status !== 'complete').sort((a, b) => b.updatedAt - a.updatedAt);
  let h = installHint();
  { const nNy = (S.inbox || []).filter(x => x.status === 'ny').length;
    if (nNy) h += `<button class="btn inbox-card" data-act="inbox-open"><span class="inbox-n">${nNy}</span><span>${nNy === 1 ? 'Ny innmelding' : 'Nye innmeldinger'} fra eksterne venter på godkjenning</span><span class="chev" aria-hidden="true">›</span></button>`; }
  h += hubDraftsHTML();
  if (drafts.length) {
    h += `<section><h2 class="h2">Pågår</h2><div class="list">${drafts.map(i => {
      const st = stats(i); const t = TPL[i.templateId];
      return `<div class="row-card"><button class="row-main" data-act="open" data-id="${i.id}">
        <span class="rc-title">${esc(t.name)}</span><span class="rc-sub">${esc(i.site)} · ${fmt(i.date)}</span>
        <span class="rc-sub">${st.total - st.unanswered} av ${st.total} besvart${st.flags ? ` · <b class="t-bad">${st.flags} avvik</b>` : ''}</span></button>
        <button class="link danger" data-act="del-ins" data-id="${i.id}">Slett</button></div>`;
    }).join('')}</div></section>`;
  }

  {
    const lb = S.settings.lastBackup, ndone = all.filter(i => i.status === 'complete').length;
    if (ndone && (!lb || daysBetween(lb, todayISO()) >= 7)) h += `<div class="notice backup"><strong>${lb ? `Siste sikkerhetskopi er ${daysBetween(lb, todayISO())} dager gammel.` : 'Du har ikke tatt sikkerhetskopi ennå.'}</strong> Alt ligger bare på denne telefonen. Lagre kopien i iCloud Drive eller Google Drive.<div class="row-btns"><button class="btn primary" data-act="export">Lag sikkerhetskopi nå</button></div></div>`;
  }
  { const due = dueRows(), shown = S.showAllDue ? due : due.slice(0, 5);
    h += `<section><h2 class="h2">Forfaller <span class="count">${due.length}</span></h2>`;
    h += due.length ? `<div class="list">${shown.map(x => `<div class="row-card due"><span class="dot ${x.du.cls}" aria-hidden="true"></span>
        <button class="row-main" data-act="site" data-id="${x.site.id}"><span class="rc-title">${esc(x.t.name)}</span><span class="rc-sub ${x.du.cls === 'bad' ? 't-bad' : ''}">${esc(x.site.name)} · ${esc(x.du.text)}</span></button>
        <button class="btn start${x.du.cls === 'bad' || x.du.cls === 'warn' ? ' primary' : ''}" data-act="new" data-tpl="${x.t.id}" aria-label="Start ${esc(x.t.name)}">Start</button></div>`).join('')}</div>${due.length > 5 && !S.showAllDue ? `<button class="link more" data-act="due-all">Vis alle ${due.length}</button>` : ''}`
      : '<p class="empty">Ingen runder forfaller nå.</p>';
    h += '</section>'; }
  { const open = allOpen(), dated = open.filter(x => x.due).sort((a, b) => a.due.localeCompare(b.due) || actSort(a, b)).slice(0, 3);
    if (dated.length) h += `<section><h2 class="h2">Handlinger med frist</h2><div class="list">${dated.map(x => actLine(x, true)).join('')}</div>${open.length > dated.length ? `<button class="link more" data-act="tab" data-id="acts">Alle ${open.length} åpne handlinger</button>` : ''}</section>`; }
  h += `<div class="fab-space" aria-hidden="true"></div><div class="fabbar"><button class="btn avvik-big" data-act="avvik-new">Meld avvik</button></div>`;
  return h;
}

function renderSites() {
  let h = `<section><div class="list">${SITES.map(site => {
    const ss = siteState(site);
    return `<button class="sitebtn" data-act="site" data-id="${site.id}"><span class="dot ${ss.cls}" aria-hidden="true"></span>
      <span class="anl-txt"><span class="site-name">${esc(site.name)} <span class="count">${site.short}</span></span>
      <span class="rc-sub ${ss.cls === 'bad' ? 't-bad' : ''}">${esc(ss.text)}</span><span class="rc-sub">${esc(ss.rounds)}</span></span><span class="chev" aria-hidden="true">›</span></button>`;
  }).join('')}</div></section>`;
  h += recentHtml(null);
  return h;
}

function renderActs() {
  const all = allOpen();
  let h = `<section>${trelloHomeLine()}`;
  h += all.length ? `<div class="list">${all.map(x => actLine(x, true)).join('')}</div>` : '<p class="empty">Ingen åpne handlinger.</p>';
  h += actsStatus();
  return h + '</section>';
}

function renderMore() {
  const nNy = inboxNew(), lb = S.settings.lastBackup, chev = '<span class="chev" aria-hidden="true">›</span>';
  const row = (act, id, t, sub, right = '') => `<button class="gr" data-act="${act}"${id ? ` data-id="${id}"` : ''}><span class="anl-txt"><span class="rc-title">${t}</span><span class="rc-sub">${sub}</span></span>${right}${chev}</button>`;
  return `<section><h2 class="h2">Verktøy</h2><div class="grp">
      ${row('inbox-open', '', 'Innmeldinger', 'Fra leietakere og andre', nNy ? `<span class="pill bad">${nNy} ${nNy === 1 ? 'ny' : 'nye'}</span>` : '')}
      ${row('links-open', '', 'Del lenker og skjema', 'QR, del og kopier')}
    </div></section>
    <section><h2 class="h2">Innstillinger</h2><div class="grp">
      ${row('more-sec', 'me', 'Meg', `Navn, lokale notater og sikkerhetskopi${lb ? ' (sist ' + fmt(lb) + ')' : ''}`)}
      ${row('more-sec', 'conn', 'Tilkobling', 'Argus Hub, Trello og versjon')}
      ${row('more-sec', 'admin', 'Administrator', 'Innholdsfil og lenker')}
    </div></section>
    <p class="muted small ver">Argus, versjon ${APP_VERSION} · ${esc(S.settings.company)}</p>`;
}

function renderSettings(sec) {
  if (sec === 'conn') return `<section class="panel settings">
      <h3 class="h3">Trello</h3>
      ${hubCfg() ? `<p class="muted small">Trello går via Argus Hub, så du trenger ikke nøkkel eller token her. Handlinger fra fullførte inspeksjoner sendes som kort til tavlen Vaktmester, i listen for riktig bygg.</p>
      <div class="row-btns"><button class="btn" data-act="tr-test">Test tilkobling</button></div>
      <p class="muted small">${trelloPending().n} handlinger venter på sending.</p>` : `<p class="muted small">Handlinger fra fullførte inspeksjoner sendes som kort til tavlen Vaktmester, i listen for riktig bygg. Nøkkel og token lagres bare på denne telefonen og tas ikke med i sikkerhetskopien.</p>
      <label class="fld"><span>API-nøkkel</span><input id="tr-key" data-trello="key" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(S.settings.trello.key || '')}"></label>
      <label class="fld"><span>Token</span><input id="tr-token" type="password" data-trello="token" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(S.settings.trello.token || '')}"></label>
      <div class="row-btns"><button class="btn" data-act="tr-token">Hent token</button><button class="btn" data-act="tr-test">Test tilkobling</button></div>
      <p class="muted small">${trelloCfg() ? trelloPending().n + ' handlinger venter på sending.' : 'Ikke koblet til ennå.'}</p>
      <details class="how"><summary>Slik får du nøkkel og token</summary><ol>
        <li>Åpne <a href="https://trello.com/power-ups/admin" target="_blank" rel="noopener">trello.com/power-ups/admin</a> og velg Create new Power-Up. Navn: Argus. Velg arbeidsområdet ditt og fyll inn e-post. Feltet for iframe-adresse kan stå tomt.</li>
        <li>Åpne Power-Up-en, velg API key og trykk Generate a new API key. Kopier nøkkelen hit.</li>
        <li>Under Allowed origins legger du til <b>https://argus.osebergdrift.no</b> og lagrer.</li>
        <li>Trykk Hent token her, trykk Allow i Trello, og kopier token-teksten hit.</li>
      </ol></details>`}
      <h3 class="h3">Argus Hub</h3>
      <p class="muted small">Delt logg over fullførte inspeksjoner og PDF-rapporter. Samme adresse og kode brukes på alle enheter. Lagres bare på denne telefonen og tas ikke med i sikkerhetskopien.</p>
      <label class="fld"><span>Hub-adresse</span><input id="hub-url" data-hub="url" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="https://argus-hub.navn.workers.dev" value="${esc(S.settings.hub.url || '')}"></label>
      <label class="fld"><span>Hub-kode</span><input id="hub-code" type="password" data-hub="code" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(S.settings.hub.code || '')}"></label>
      <div class="row-btns"><button class="btn" data-act="hub-test">Test Hub</button><button class="btn" data-act="hub-sync">Oppdater nå</button></div>
      <p class="muted small">Argus, versjon ${APP_VERSION}</p>
      <div class="row-btns"><button class="btn" data-act="force-update">Hent nyeste versjon</button></div>
    </section>`;
  if (sec === 'admin') return `<section class="panel settings"><h3 class="h3">Innhold</h3>
      <p class="muted small">Innhold (sjekklister og anlegg): ${S.contentAt ? 'hentet fra Hub ' + new Date(S.contentAt).toLocaleDateString('nb-NO') : 'ikke hentet'}. <button class="link" data-act="content-upload">Last opp innholdsfil (administrator)</button></p>
      <h3 class="h3">Lenker og skjema</h3>
      <p class="muted small">Lenkene som deles fra Argus redigeres under Del lenker og skjema.</p>
      <div class="row-btns"><button class="btn" data-act="links-open">Åpne Del lenker og skjema</button></div>
    </section>`;
  return `<section class="panel settings">
      <label class="fld"><span>Ditt navn (utført av, ansvarlig)</span><input id="set-by" data-set="by" value="${esc(S.settings.by)}"></label>
      <label class="fld"><span>Firmanavn i rapporter</span><input id="set-co" data-set="company" value="${esc(S.settings.company)}"></label>
      <h3 class="h3">Koder og lokale notater</h3>
      <p class="muted small">Lagres bare på denne telefonen. Vises øverst i sjekklisten, men kommer ikke med i PDF-en. Er med i sikkerhetskopien, så oppbevar den privat.</p>
      ${TEMPLATES.filter(t => !t.hidden).map(t => `<label class="fld"><span>${esc(t.name)}</span><textarea class="inp" id="ln-${t.id}" rows="2" data-lnote="${t.id}">${esc(S.settings.notes[t.id] || '')}</textarea></label>`).join('')}
      <h3 class="h3">Sikkerhetskopi</h3>
      <p class="muted small">Alt ligger bare på denne telefonen. Ta en kopi jevnlig og legg den i iCloud Drive eller Google Drive.</p>
      <div class="row-btns"><button class="btn" data-act="export">Lag sikkerhetskopi</button><button class="btn" data-act="import">Gjenopprett fra fil</button></div>
    </section>`;
}

const rank = { bad: 0, warn: 1, blue: 2, ok: 3, na: 4 };
const PRIO_RANK = { 'Høy': 0, 'Middels': 1, 'Lav': 2 }, PRIO_CLS = { 'Høy': 'hoy', 'Middels': 'mid', 'Lav': 'lav' };
const actSort = (x, y) => (PRIO_RANK[x.prio] ?? 3) - (PRIO_RANK[y.prio] ?? 3) || (x.due || '9').localeCompare(y.due || '9');
/* En handling er enten lokal (ligger i en inspeksjon på denne telefonen) eller delt (kommer fra en annen telefon via Hub). */
const locItem = (i, key, act) => ({ id: act.id, text: act.text || '', prio: act.prio || 'Lav', due: act.due || '', tplName: TPL[i.templateId]?.name || '', date: i.date, siteId: actSite(i, key) || insSite(i) || '', by: i.by || '', anl: [], local: { i, key, act }, rec: null });
const remItem = r => ({ id: r.id, text: r.text || '', prio: r.prio || 'Lav', due: r.due || '', tplName: r.tpl || '', date: r.date, siteId: r.siteId || '', by: r.by || '', anl: r.anl || [], local: null, rec: r });
function openAll() {
  if (openCache) return openCache;
  const out = [], ids = new Set();
  for (const i of Object.values(S.ins)) if (TPL[i.templateId]) for (const [key, a] of Object.entries(i.answers)) for (const act of a.actions || []) { ids.add(act.id); if (!act.done) out.push(locItem(i, key, act)); }
  for (const r of Object.values(S.hubActs || {})) if (!r.done && !ids.has(r.id) && (r.text || '').trim()) out.push(remItem(r));
  return (openCache = out.sort(actSort));
}
function actLine(x, withSite) {
  const late = x.due && x.due < todayISO(), pr = x.prio, sh = withSite ? SITES.find(z => z.id === x.siteId)?.short : '';
  const chk = x.local ? `data-hdone="${x.local.i.id}|${esc(x.local.key)}|${esc(x.id)}"` : `data-rdone="${esc(x.id)}"`;
  const go = x.local ? `data-act="open" data-id="${x.local.i.id}" data-focus="${esc(x.local.key)}"` : `data-act="recent-pdf" data-id="${esc(x.rec.iid)}"`;
  return `<div class="act-line prio-${PRIO_CLS[pr] || 'lav'}"><input type="checkbox" id="hd-${esc(x.id)}" ${chk} aria-label="Merk som utført">
      <button class="row-main" ${go}>
      <span class="rc-title">${esc(x.text || '(uten beskrivelse)')}</span>
      <span class="rc-sub"><b class="prio-tag">${esc(pr)}</b> · ${sh ? esc(sh) + ' · ' : ''}${esc(x.tplName)} · ${fmt(x.date)}${x.local && x.local.i.status !== 'complete' ? ' · <b class="t-bad">Kladd, deles ikke</b>' : ''}${x.local ? '' : x.by ? ' · ' + esc(x.by) : ''}${x.due ? ` · <span class="${late ? 't-bad' : ''}">Frist ${fmt(x.due)}</span>` : ''}</span></button></div>`;
}
const allOpen = openAll;
function lastOf(tid, done) {
  /* Mal med legacy: [eldre mal-id] teller også for eldre inspeksjoner som dekket anlegg på samme bygg (VK/SVK-malen før å9). */
  const leg = TPL[tid]?.legacy || [], site = leg.length ? SITES.find(s => s.tpls.includes(tid))?.id : null;
  const own = ac => Array.isArray(ac) && ac.some(k => ANL[String(k).split('|')[0]]?.site === site);
  const l = done.find(i => i.templateId === tid || (leg.includes(i.templateId) && own(covKeys(i)))); let d = l ? l.date : null;
  for (const r of hubRows()) if ((r.tpl === tid || (leg.includes(r.tpl) && own(r.ac))) && r.date && (!d || r.date > d)) d = r.date;
  return d ? { date: d } : undefined;
}
const doneList = () => Object.values(S.ins).filter(i => i.status === 'complete').sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.updatedAt - a.updatedAt);
const actSite = (i, key) => { const tl = listKey(i, key); return SITES.find(x => x.tl === tl)?.id; };
const siteOpen = site => openAll().filter(x => x.siteId === site.id);
function siteState(site) {
  const sts = ANLEGG.filter(a => a.site === site.id).map(anlState);
  const nbad = sts.filter(x => x.cls === 'bad').length, nwarn = sts.filter(x => x.cls === 'warn').length, nblue = sts.filter(x => x.cls === 'blue').length, nna = sts.filter(x => x.cls === 'na').length;
  const nopen = siteOpen(site).length;
  const cls = nbad ? 'bad' : nwarn ? 'warn' : nna === sts.length ? 'na' : nblue ? 'blue' : 'ok';
  const text = nna === sts.length && !nopen ? 'Ingen kontroller i Argus ennå'
    : [nbad ? `${nbad} anlegg med avvik eller forfalt` : '', nwarn ? `${nwarn} forfaller snart` : '', nblue ? `${nblue} skal kontrolleres` : '', nopen ? `${nopen} ${nopen === 1 ? 'åpen handling' : 'åpne handlinger'}` : ''].filter(Boolean).join(' · ') || `Alle ${sts.length} anlegg i orden`;
  const done = doneList(); const ds = site.tpls.map(id => ({ t: TPL[id], d: dueInfo(TPL[id], lastOf(id, done)) }));
  const late = ds.filter(x => x.d.cls === 'bad').length, never = ds.filter(x => x.d.cls === 'na').length;
  const rounds = `${site.tpls.length} ${site.tpls.length === 1 ? 'runde' : 'runder'}` + (late ? ` · ${late} forfalt` : '') + (never ? ` · ${never} ikke startet` : '');
  return { cls, text, rounds };
}

function renderSite() {
  const site = SITES.find(x => x.id === S.site), done = doneList();
  const tplBtn = t => {
    const last = lastOf(t.id, done); const due = dueInfo(t, last);
    const draft = Object.values(S.ins).find(i => i.templateId === t.id && i.status !== 'complete');
    return `<div class="tpl-wrap"><button class="tpl" data-act="${draft ? 'open' : 'new'}" data-tpl="${t.id}"${draft ? ` data-id="${draft.id}"` : ''}>
      <span class="tpl-top"><span class="tpl-name">${esc(t.name)}</span><span class="freq">${freqLabel(t)}</span></span>
      <span class="tpl-meta">${draft ? `<span class="pill warn">Påbegynt ${fmt(draft.date)}, trykk for å fortsette</span>` : `<span class="pill ${due.cls}">${due.text}</span>`}${last ? `<span class="muted small">Sist ${fmt(last.date)}</span>` : ''}</span>
    </button>${draft ? `<button class="link danger draft-del" data-act="del-draft" data-id="${draft.id}">Slett kladd</button>` : ''}</div>`;
  };
  const anlBtn = (a, st) => `<button class="anl" data-act="anl" data-id="${a.id}"><span class="dot ${st.cls}" aria-hidden="true"></span>
    <span class="anl-txt"><span class="rc-title">${esc(a.name)}</span><span class="rc-sub ${st.cls === 'bad' ? 't-bad' : ''}">${esc(st.text)}</span></span><span class="chev" aria-hidden="true">›</span></button>`;
  const list = ANLEGG.filter(a => a.site === site.id).map(a => ({ a, st: anlState(a) })).sort((x, y) => rank[x.st.cls] - rank[y.st.cls]);
  let h = `<button class="btn avvik-big" data-act="avvik-new" data-site="${site.id}">Meld avvik i ${esc(site.short)}</button>`;
  h += `<section><h2 class="h2">Inspeksjoner</h2><div class="tpl-list">${site.tpls.map(id => tplBtn(TPL[id])).join('')}</div></section>`;
  { const nb = list.filter(x => x.st.cls === 'bad').length, nw = list.filter(x => x.st.cls === 'warn').length, nbl = list.filter(x => x.st.cls === 'blue').length, open = !!S.anlOpen;
    h += `<section><button class="fold" data-act="anl-toggle" aria-expanded="${open}" aria-controls="anl-list"><span class="fold-t">Anlegg <span class="count">${list.length}</span></span>
      <span class="fold-sum">${!open && nb ? `<span class="dot bad" aria-hidden="true"></span>${nb} <span class="sr">forfalt</span>` : ''}${!open && nw ? `<span class="dot warn" aria-hidden="true"></span>${nw} <span class="sr">snart</span>` : ''}${!open && nbl ? `<span class="dot blue" aria-hidden="true"></span>${nbl} <span class="sr">skal kontrolleres</span>` : ''}</span><span class="chev" aria-hidden="true">›</span></button>
      ${open ? `<div class="list" id="anl-list">${list.map(x => anlBtn(x.a, x.st)).join('')}</div>` : ''}</section>`; }
  h += recentHtml(site.id);
  const open = siteOpen(site);
  h += `<section><h2 class="h2">Åpne handlinger <span class="count">${open.length}</span></h2>${trelloHomeLine()}`;
  h += open.length ? `<div class="list">${open.map(x => actLine(x)).join('')}</div>` : '<p class="empty">Ingen åpne handlinger.</p>';
  h += '</section>';
  const mine = done.filter(i => site.tpls.includes(i.templateId) || (i.templateId === 'avvik' && (i.siteId || ANL[i.anl]?.site) === site.id));
  const hist = S.showAllHist ? mine : mine.slice(0, 8);
  h += `<section><h2 class="h2">Fullførte</h2>`;
  h += mine.length ? `<div class="list">${hist.map(i => {
    const st = stats(i); const t = TPL[i.templateId];
    return `<div class="row-card"><button class="row-main" data-act="open" data-id="${i.id}">
      <span class="rc-title">${esc(t.name)}</span><span class="rc-sub">${fmt(i.date)} · ${esc(i.by || '')}</span>
      <span class="rc-sub">${st.flags ? `<b class="t-bad">${st.flags} avvik</b>` : 'Ingen avvik'} · ${st.actions} handlinger</span></button>
      <button class="link" data-act="pdf" data-id="${i.id}">PDF</button><button class="link danger" data-act="del-ins" data-id="${i.id}">Slett</button></div>`;
  }).join('')}</div>${mine.length > 8 && !S.showAllHist ? `<button class="link more" data-act="hist-all">Vis alle ${mine.length}</button>` : ''}` : '<p class="empty">Fullførte inspeksjoner for dette bygget havner her.</p>';
  h += '</section>';
  return h;
}

function renderAnl() {
  const a = ANL[S.anl], st = anlState(a), site = SITES.find(x => x.id === a.site);
  let h = `<section class="panel meta"><h1 class="ins-title">${esc(a.name)}</h1>
    <p class="muted">${esc(site.name)}${a.note ? ' · ' + esc(a.note) : ''}</p>
    <p><span class="pill ${st.cls}">${esc(st.text)}</span></p>
    <button class="btn primary" data-act="avvik" data-id="${a.id}">Meld avvik</button></section>`;
  if (st.reps.length) h += `<section class="notice rep"><strong>Gjenganger</strong>${st.reps.map(z => `<p>«${esc(z.label)}» har hatt avvik tre runder på rad i ${esc(z.t.name)}: ${z.dates.map(fmt).join(', ')}.</p>`).join('')}</section>`;
  h += `<section><h2 class="h2">Kontroller</h2><div class="list">${st.covs.map(x => {
    const due = x.du;
    return `<div class="panel cov"><div class="tpl-top"><span class="tpl-name">${esc(x.t.name)}</span><span class="freq">${freqLabel(x.t)}</span></div>
      <div class="tpl-meta"><span class="pill ${due.cls}">${due.text}</span>${x.lastDate ? `<span class="muted small">Sist ${fmt(x.lastDate)}</span>` : ''}</div>
      ${x.flags.length ? `<ul class="flags">${x.flags.map(f => `<li><button class="link" data-act="open" data-id="${x.last.id}" data-focus="${esc(f.key)}">${esc(f.it.label)}: <b class="t-bad">${esc(String(x.last.answers[f.key].value))}</b></button></li>`).join('')}</ul>` : ''}
      ${x.draft ? `<button class="btn" data-act="open" data-id="${x.draft.id}">Fortsett påbegynt (${fmt(x.draft.date)})</button>` : `<button class="btn primary" data-act="new" data-tpl="${x.t.id}">Start kontroll</button>`}</div>`;
  }).join('')}</div></section>`;
  h += `<section><h2 class="h2">Åpne handlinger <span class="count">${st.open.length}</span></h2>`;
  h += st.open.length ? `<div class="list">${st.open.slice().sort(actSort).map(x => actLine(x)).join('')}</div>` : '<p class="empty">Ingen åpne handlinger.</p>';
  h += '</section>';
  h += `<section><h2 class="h2">Historikk</h2>`;
  h += st.hist.length ? `<div class="list">${st.hist.slice(0, 30).map(({ i, t, n, flags }) => `<div class="row-card"><button class="row-main" data-act="open" data-id="${i.id}">
      <span class="rc-title">${fmt(i.date)} · ${esc(t.name)}</span>
      <span class="rc-sub">${flags.length ? `<b class="t-bad">${flags.length} avvik</b>: ${esc(flags.map(f => f.it.label).join('; ').slice(0, 140))}` : `${n} ${n === 1 ? "punkt" : "punkter"}, ingen avvik`}</span></button>
      <button class="link" data-act="pdf" data-id="${i.id}">PDF</button></div>`).join('')}</div>` : '<p class="empty">Ingen fullførte kontroller av dette anlegget ennå.</p>';
  h += '</section>';
  return h;
}

function renderIns() {
  const ins = cur(); const tpl = TPL[ins.templateId]; const st = stats(ins);
  let h = insBarOn() ? `<div class="prog" id="prog">${progHTML(st)}</div>` : '';
  h += `<section class="panel meta">
    <h1 class="ins-title">${esc(tpl.name)}</h1>
    ${ins.status === 'complete' ? `<p class="done-note">Fullført. Endringer lagres, og du kan lage ny PDF når som helst.</p>` : ''}
    <div class="fields">
      ${ins.templateId === 'avvik' ? '' : `<label class="fld wide"><span>Sted</span><input id="m-site" data-meta="site" value="${esc(ins.site)}"></label>`}
      <label class="fld"><span>Dato</span><input id="m-date" type="date" data-meta="date" value="${esc(ins.date)}"></label>
      <label class="fld"><span>Utført av</span><input id="m-by" data-meta="by" value="${esc(ins.by)}"></label>
    </div>${ins.status !== 'complete' ? `<div class="meta-act"><button class="link danger" data-act="del-draft" data-id="${ins.id}">Slett kladd</button></div>` : ''}</section>`;
  if (ins.note || (ins.photos || []).length) h += `<section class="panel src-note"><h3 class="h3">Kilde</h3>
    ${ins.note ? `<p>${esc(ins.note)}</p>` : ''}${(ins.photos || []).length ? `<div class="thumbs">${ins.photos.map((pid, ix) => `<button class="thumb" data-act="src-photo" data-id="${esc(pid)}" aria-label="Vis loggbokbilde ${ix + 1}"><img data-pid="${esc(pid)}" alt="Loggbok"></button>`).join('')}</div>` : ''}</section>`;
  if (ins.templateId === 'avvik') {
    const site = SITES.find(x => x.id === ins.siteId);
    h += `<section class="panel avf"><h2 class="h3">Hvor er avviket?</h2>
      <div class="q">Bygg</div><div class="seg" role="group" aria-label="Bygg">${SITES.map(x => `<button type="button" data-act="av-site" data-id="${x.id}" aria-pressed="${x.id === ins.siteId}"${x.id === ins.siteId ? ' data-tone="sel"' : ''}>${x.short}</button>`).join('')}</div>
      ${site ? `<label class="fld"><span>Anlegg</span><select id="av-anl" data-avf="anl"><option value="">Velg anlegg…</option>${ANLEGG.filter(a => a.site === site.id).map(a => `<option value="${a.id}"${ins.anl === a.id ? ' selected' : ''}>${esc(a.name)}</option>`).join('')}<option value="annet"${ins.annet ? ' selected' : ''}>Annet</option></select></label>
      <label class="fld"><span>Hvor?${ins.annet ? ' (må fylles ut for Annet)' : ' (valgfritt)'}</span><input id="av-where" data-avf="where" value="${esc(ins.where || '')}" placeholder="F.eks. trapp B, 2. etg"></label>` : '<p class="muted small">Velg bygg først.</p>'}
    </section>`;
  }
  { const ln = (S.settings.notes[ins.templateId] || '').trim(); if (ln) h += `<section class="panel lnote"><h3 class="h3">Koder og notater (kun på denne telefonen)</h3><p>${esc(ln)}</p></section>`; }
  for (const sec of tpl.sections) {
    if (!secVisible(sec, ins)) continue;
    const n = instCount(sec, ins);
    if (sec.repeat && sec.overview) h += overviewHTML(ins, sec);
    for (let i = 0; i < n; i++) {
      const p = prefixOf(sec, i);
      h += `<section class="sec" id="inst-${esc(p)}"><header class="sec-h"><h2>${esc(sec.title)}${sec.repeat ? ` <span class="inst" data-inst="${esc(p)}">${esc(instName(sec, ins, i))}</span>` : ''}</h2>${sec.repeat && n > 1 && i === n - 1 ? `<button class="link danger" data-act="rep-del" data-sec="${sec.id}">Fjern ${esc(sec.unit.toLowerCase())}</button>` : ''}</header><div class="items">`;
      for (const it of sec.items) if (itemVisible(it, ins, p)) h += itemHTML(ins, it, p + '.' + it.id);
      h += '</div></section>';
    }
    if (sec.repeat) h += `<button class="add-rep" data-act="rep-add" data-sec="${sec.id}">+ Legg til ${esc(sec.unit.toLowerCase())}</button>`;
  }
  h += `<section class="panel finish">
    <div class="sum"><div><b>${st.total - st.unanswered}</b><span>av ${st.total} besvart</span></div><div class="${st.flags ? 't-bad' : ''}"><b>${st.flags}</b><span>avvik</span></div><div><b>${st.actions}</b><span>handlinger</span></div><div><b>${st.photos}</b><span>bilder</span></div></div>`;
  if (S.confirmFinish) {
    const finMsg = [st.unanswered ? `${st.unanswered} ${st.unanswered === 1 ? 'punkt er' : 'punkter er'} ikke besvart` : '', st.warn ? `${st.warn} ${st.warn === 1 ? 'avlesning virker' : 'avlesninger virker'} feil (lavere enn forrige, eller uvanlig høy)` : ''].filter(Boolean).join(' og ');
    h += `<p class="warn-text">${finMsg}. Vil du fullføre likevel?</p>
      <div class="row-btns"><button class="btn" data-act="finish-cancel">Gå tilbake</button><button class="btn primary" data-act="finish-force">Fullfør likevel</button></div>`;
  } else {
    h += `<button class="btn primary big" data-act="${ins.status === 'complete' ? 'pdf' : 'finish'}" data-id="${ins.id}" ${S.busy ? 'disabled' : ''}>${S.busy ? 'Lager PDF…' : ins.status === 'complete' ? 'Lag PDF på nytt' : ins.templateId === 'avvik' ? 'Send avvik' : 'Fullfør og lag PDF'}</button>`;
    if (ins.status === 'complete' && tpl.mail) h += `<div class="row-btns"><button class="btn" data-act="mail-copy" data-id="${ins.id}">Kopier tabell</button><button class="btn" data-act="mail-open" data-id="${ins.id}">Åpne e-post (kopierer tabellen)</button></div>`;
    if (hasMeters(tpl) && tpl.history) h += `<div class="row-btns"><button class="btn" data-act="xlsx" data-id="${ins.id}">Lag Excel (målerstand, forbruk og grafer)</button></div>`;
  }
  h += '</section>';
  return h;
}

/* Oversikt over gjentatte deler (f.eks. leietakere): navn, utvalgte svar og status per rad. Trykk går til raden. */
function instState(ins, sec, i) {
  const p = prefixOf(sec, i); let total = 0, done = 0, flags = 0;
  for (const it of sec.items) {
    if (!itemVisible(it, ins, p) || it.type === 'heading' || it.type === 'info') continue;
    const a = ins.answers[p + '.' + it.id];
    if (isFlag(it, a)) flags++;
    if (COUNTED.includes(it.type) && !it.opt) { total++; if (hasAnswer(it, a)) done++; }
  }
  return { p, total, done, flags, st: flags ? 'bad' : done === total && total ? 'ok' : done ? 'warn' : 'na' };
}
const ovwVal = (it, a) => {
  if (!a) return '';
  if (it.type === 'photo') { const n = (a.photos || []).length; return n ? (n === 1 ? '1 bilde' : n + ' bilder') : ''; }
  if (a.value == null || a.value === '') return '';
  if (Array.isArray(a.value)) return a.value.join(', ');
  return it.type === 'number' ? String(a.value).replace('.', ',') + (it.unit ? ' ' + it.unit : '') : String(a.value);
};
function overviewHTML(ins, sec) {
  const n = instCount(sec, ins), rows = []; let ferdig = 0, avvik = 0;
  const cols = sec.overview.map(id => sec.items.find(it => it.id === id)).filter(Boolean);
  for (let i = 0; i < n; i++) {
    const s = instState(ins, sec, i); if (s.st === 'ok') ferdig++; if (s.flags) avvik++;
    const vals = cols.map(it => { const a = ins.answers[s.p + '.' + it.id], v = ovwVal(it, a); return v ? `<span class="ovw-v${isFlag(it, a) ? ' t-bad' : ''}">${esc(it.short || it.label)}: <b>${esc(v)}</b></span>` : ''; }).filter(Boolean).join('');
    const lab = s.st === 'ok' ? 'Ferdig' : s.st === 'bad' ? (s.flags === 1 ? '1 avvik' : s.flags + ' avvik') : s.done ? `${s.done} av ${s.total}` : 'Ikke startet';
    rows.push(`<button type="button" class="ovw-row" data-act="ovw-go" data-p="${esc(s.p)}"><span class="dot ${s.st === 'ok' ? 'ok' : s.st === 'bad' ? 'bad' : s.st === 'warn' ? 'warn' : 'na'}"></span><span class="ovw-main"><span class="ovw-name" data-ovw="${esc(s.p)}">${esc(instName(sec, ins, i))}</span>${vals ? `<span class="ovw-vals">${vals}</span>` : ''}</span><span class="pill ${s.st === 'ok' ? 'ok' : s.st === 'bad' ? 'bad' : s.st === 'warn' ? 'warn' : 'na'}">${lab}</span></button>`);
  }
  return `<section class="panel ovw"><h2 class="h3">${esc(sec.overviewTitle || sec.unit + 'oversikt')}</h2><p class="muted small">${ferdig} av ${n} ferdig${avvik ? ` · <span class="t-bad">${avvik} med avvik</span>` : ''}. Trykk på en rad for å gå dit.</p><div class="ovw-list">${rows.join('')}</div></section>`;
}

/* Fremdrift øverst og fast linje nederst mens en runde pågår. Ikke for avviksmelding eller fullførte. */
const insBarOn = () => { const i = S.view === 'ins' ? cur() : null; return !!i && i.status !== 'complete' && i.templateId !== 'avvik' && !!TPL[i.templateId]; };
function progHTML(st) {
  const done = st.total - st.unanswered, pct = st.total ? Math.round(done / st.total * 100) : 0;
  const aria = `role="progressbar" aria-label="Fremdrift" aria-valuemin="0" aria-valuemax="${st.total}" aria-valuenow="${done}"`, segs = progSegs(cur());
  const bar = segs.length && segs.length <= 48   // én stolpe per punkt: grønn ok, rød avvik, grå N/A, tom ubesvart
    ? `<div class="prog-segs" ${aria} style="grid-template-columns:repeat(${segs.length},minmax(0,1fr))">${segs.map(c => `<i class="${c}"></i>`).join('')}</div>`
    : `<div class="prog-bar" ${aria}><i style="width:${pct}%"></i></div>`;
  return `<div class="prog-row"><b>${done} av ${st.total} besvart</b><span class="${st.flags ? 't-bad' : 'muted'}">${st.flags} avvik</span></div>${bar}`;
}
function progSegs(ins) {
  if (!ins || !TPL[ins.templateId]) return [];
  const out = [];
  for (const x of walk(TPL[ins.templateId], ins)) {
    if (!COUNTED.includes(x.it.type) || x.it.opt) continue;
    const a = ins.answers[x.key];
    out.push(!hasAnswer(x.it, a) ? '' : isFlag(x.it, a) ? 'bad' : x.it.type !== 'photo' && toneFor(x.it, a.value) === 'na' ? 'na' : 'ok');
  }
  return out;
}
function insBarHTML(st) {
  return st.unanswered ? `<button class="btn primary" data-act="next-open">Neste ubesvarte (${st.unanswered} igjen)</button><button class="btn" data-act="go-finish">Til fullføring</button>`
    : `<button class="btn primary" data-act="go-finish">Alt er besvart. Gå til fullføring</button>`;
}
function refreshProg() {
  const ins = cur(), p = $('#prog'), b = $('#insbar'); if (!ins || !p) return;
  const st = stats(ins); p.innerHTML = progHTML(st); if (b && !b.hidden) b.innerHTML = insBarHTML(st);
}
function unansweredKeys(ins) {
  const out = [];
  for (const x of walk(TPL[ins.templateId], ins)) {
    if (!COUNTED.includes(x.it.type) || x.it.opt) continue;
    if (!hasAnswer(x.it, ins.answers[x.key])) out.push(x.key);
  }
  return out;
}
function nextOpen() {
  const ins = cur(); if (!ins) return;
  const els = unansweredKeys(ins).map(k => document.getElementById('it-' + k)).filter(Boolean); if (!els.length) return;
  const mid = window.innerHeight / 2, el = els.find(e => e.getBoundingClientRect().top > mid + 10) || els[0];
  el.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  el.classList.add('pulse'); setTimeout(() => el.classList.remove('pulse'), 1400);
}

function itemHTML(ins, it, key) {
  if (it.type === 'heading') return `<h3 class="sub">${esc(it.label)}</h3>`;
  if (it.type === 'info') return `<p class="info">${esc(it.label)}</p>`;
  const a = ins.answers[key] || {};
  const flag = isFlag(it, a); const acts = a.actions || []; const photos = a.photos || [];
  const want = flag || (it.suggestOn && (it.suggestOn === 'any' ? !!a.value : it.suggestOn.includes(a.value)));
  const k = esc(key);
  let ctl = '';
  if (CHOICE_TYPES.includes(it.type)) {
    const opts = optsOf(it);
    ctl = `<div class="seg" role="group" aria-label="${esc(it.label)}">${opts.map(o => {
      const on = a.value === o;
      return `<button type="button" data-act="set" data-key="${k}" data-val="${esc(o)}" aria-pressed="${on}"${on ? ` data-tone="${toneFor(it, o)}"` : ''}>${esc(o)}</button>`;
    }).join('')}</div>`;
    if (it.allowOther) {
      const other = a.value && !opts.includes(a.value) ? a.value : '';
      ctl += `<input class="inp other" id="o-${k}" data-bind="${k}" data-field="value" data-rerender="1" placeholder="Annet – skriv inn" value="${esc(other)}">`;
    }
  } else if (it.type === 'multi') {
    const v = Array.isArray(a.value) ? a.value : [];
    ctl = `<div class="seg multi">${it.options.map(o => `<button type="button" data-act="toggle" data-key="${k}" data-val="${esc(o)}" aria-pressed="${v.includes(o)}"${v.includes(o) ? ' data-tone="sel"' : ''}>${esc(o)}</button>`).join('')}</div>`;
  } else if (it.type === 'number' && it.calc) {
    const cv = numOf(a.value);
    ctl = `<div class="numrow"><span class="calcv" data-cv="${k}">${cv == null ? '–' : nbsp(cv)}</span><span class="unit">${esc(it.unit || '')}</span><span class="muted small">regnes ut automatisk</span></div><div class="mh" data-mh="${k}">${meterHint(ins, it, key)}</div>`;
  } else if (it.type === 'number' && it.meter) {
    ctl = `<div class="numrow"><input class="inp num" id="n-${k}" type="text" inputmode="numeric" data-bind="${k}" data-field="value" value="${esc(a.value ?? '')}" placeholder="0" autocomplete="off"><span class="unit">${esc(it.unit || '')}</span>${it.opt ? '<span class="muted small">valgfri, tom = 0</span>' : ''}</div><div class="mh" data-mh="${k}">${meterHint(ins, it, key)}</div>`;
  } else if (it.type === 'number') {
    const prev = prevValue(ins, key);
    const lt = limitText(it);
    ctl = `<div class="numrow"><input class="inp num" id="n-${k}" type="text" inputmode="decimal" data-bind="${k}" data-field="value" value="${esc(a.value ?? '')}" placeholder="0,0" autocomplete="off"><span class="unit">${esc(it.unit || '')}</span>${prev != null && !lt ? `<span class="prev">Forrige: ${esc(String(prev).replace('.', ','))} ${esc(it.unit || '')}</span>` : ''}${lt ? `<span class="small ${flag ? 't-bad' : 'muted'}" data-lim="${k}">${esc(lt)}</span>` : ''}</div>${it.dev ? `<div class="mh" data-dv="${k}">${devHint(ins, it, key)}</div>` : ''}`;
  } else if (it.type === 'photo') {
    ctl = `<button type="button" class="btn${photos.length ? '' : ' primary'} photo-btn" data-act="photo" data-key="${k}">${photos.length ? '+ Ta flere bilder' : 'Ta bilde'}</button>`;
  } else if (it.type === 'text') {
    ctl = `<input class="inp" id="t-${k}" data-bind="${k}" data-field="value" value="${esc(a.value ?? '')}">`;
  } else if (it.type === 'date') {
    const dl = deadlineOf(it, a.value);
    ctl = `<input class="inp date" id="d-${k}" type="date" data-bind="${k}" data-field="value" data-rerender="1" value="${esc(a.value ?? '')}">${flag ? `<span class="t-bad small">${it.yearly ? 'Årlig kontroll forfalt ' + fmt(dl) : 'Utløpt'}</span>` : it.yearly && dl ? `<span class="muted small">Neste kontroll senest ${fmt(dl)}</span>` : ''}`;
  }
  const note = a.note != null ? `<textarea class="inp note" id="nt-${k}" rows="2" data-bind="${k}" data-field="note" placeholder="Notat">${esc(a.note)}</textarea>` : '';
  const thumbs = photos.length ? `<div class="thumbs">${photos.map((pid, ix) => `<button type="button" class="thumb" data-act="thumb" data-key="${k}" data-ix="${ix}" aria-label="Åpne bilde ${ix + 1}"><img data-pid="${pid}" alt=""></button>`).join('')}</div>` : '';
  const actsH = acts.map(act => actHTML(key, act, ins.status === 'complete', photos)).join('');
  const repH = flag && it.type !== 'date' && priorStreak(ins, key) >= 2 ? '<div class="rep-line">Gjenganger: avvik tre runder på rad</div>' : '';
  return `<div class="item${flag ? ' is-flag' : ''}" id="it-${k}">
    <div class="q">${esc(it.label)}</div>${it.help ? `<div class="help">${esc(it.help)}</div>` : ''}
    ${ctl}${repH}${note}${thumbs}${actsH}
    ${it.calc ? '' : `<div class="tools">
      <button type="button" class="tool" data-act="note" data-key="${k}">${a.note != null ? 'Skjul notat' : 'Notat'}</button>
      ${it.type === 'photo' ? '' : `<button type="button" class="tool" data-act="photo" data-key="${k}">Bilde</button>`}
      <button type="button" class="tool${want && !acts.length ? ' prompt' : ''}" data-act="act-add" data-key="${k}">+ Handling</button>
    </div>`}</div>`;
}
function actPhotosH(key, act, ptPhotos) {
  const k = esc(key), own = act.photos || [];
  const ownH = own.length ? `<div class="thumbs">${own.map((pid, ix) => `<button type="button" class="thumb" data-act="thumb" data-key="${k}" data-aid="${act.id}" data-ix="${ix}" aria-label="Åpne handlingsbilde ${ix + 1}"><img data-pid="${pid}" alt=""></button>`).join('')}</div>` : '';
  const mov = ptPhotos.length ? `<div class="move"><span class="muted small">Bilder fra punktet. Trykk på et bilde for å flytte det til denne handlingen:</span><div class="thumbs">${ptPhotos.map(pid => `<button type="button" class="thumb" data-act="act-move" data-key="${k}" data-aid="${act.id}" data-pid="${pid}" aria-label="Flytt bilde til denne handlingen"><img data-pid="${pid}" alt=""></button>`).join('')}</div></div>` : '';
  return `${ownH}${mov}<div class="tools"><button type="button" class="tool" data-act="act-photo" data-key="${k}" data-aid="${act.id}">+ Bilde</button></div>`;
}
function actHTML(key, act, sent, ptPhotos = []) {
  const k = esc(key), base = `${k}|${act.id}`;
  return `<div class="act${act.done ? ' done' : ''}">
    <div class="act-h"><span class="act-tag">Handling</span>${trTag(act, sent)}<label class="chk"><input type="checkbox" id="ad-${act.id}" data-actf="${base}|done"${act.done ? ' checked' : ''}> Utført</label></div>
    <textarea class="inp" id="at-${act.id}" rows="2" data-actf="${base}|text" placeholder="Hva skal gjøres?">${esc(act.text)}</textarea>
    <div class="act-row">
      <label class="fld"><span>Frist</span><input type="date" id="af-${act.id}" data-actf="${base}|due" value="${esc(act.due || '')}"></label>
      <label class="fld"><span>Ansvarlig</span><input id="aw-${act.id}" data-actf="${base}|who" value="${esc(act.who || '')}"></label>
      <label class="fld"><span>Prioritet</span><select id="ap-${act.id}" data-actf="${base}|prio">${['Lav', 'Middels', 'Høy'].map(p => `<option${act.prio === p ? ' selected' : ''}>${p}</option>`).join('')}</select></label>
    </div>
    ${actPhotosH(key, act, ptPhotos)}
    <button type="button" class="link danger" data-act="act-del" data-key="${k}" data-aid="${act.id}">Slett handling</button>
  </div>`;
}

const URLS = {};
async function hydratePhotos() {
  for (const img of document.querySelectorAll('img[data-pid]')) {
    const id = img.dataset.pid;
    if (!URLS[id]) {
      const rec = await DB.get('photos', id).catch(() => null);
      if (!rec) continue;
      URLS[id] = URL.createObjectURL(rec.blob);
    }
    img.src = URLS[id];
  }
}

/* ---------- Ark for deling (må startes av et trykk) ---------- */
function renderSheet() {
  const el = $('#sheet');
  el.dataset.hs = '';
  if (!S.ready_file) { el.hidden = true; el.innerHTML = ''; return; }
  el.hidden = false;
  el.innerHTML = `<div class="sheet-card" role="dialog" aria-label="Fil klar"><p class="sheet-title">${esc(S.ready_file.title)}</p><p class="muted small">${esc(S.ready_file.file.name)}</p>
    ${S.ready_file.canOpen ? '<button class="btn primary big" data-act="open-file">Åpne PDF</button><button class="btn big" data-act="share-file">Del eller lagre</button>' : '<button class="btn primary big" data-act="share-file">Del eller lagre</button>'}
    <button class="btn" data-act="close-sheet">Lukk</button></div>`;
}
function openFile() {
  const url = URL.createObjectURL(S.ready_file.file);
  if (!window.open(url, '_blank')) { toast('Nettleseren blokkerte visningen. Bruk Del eller lagre.', 4500); URL.revokeObjectURL(url); return; }
  setTimeout(() => URL.revokeObjectURL(url), 180000);
}
async function shareFile() {
  const { file } = S.ready_file;
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: file.name }); S.ready_file = null; renderSheet(); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement('a'); a.href = url; a.download = file.name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  S.ready_file = null; renderSheet();
}

/* ---------- Hendelser ---------- */
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const act = b.dataset.act, key = b.dataset.key, ins = cur();
  switch (act) {
    case 'home': goHome(); break;
    case 'home-root': goHome(true); break;
    case 'force-update':
      if (!b.dataset.armed) { arm(b, 'Trykk igjen for å laste på nytt'); break; }
      await flushAll();
      try { for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister(); for (const k of await caches.keys()) await caches.delete(k); } catch (e) {}
      location.reload(); break;
    case 'anl': openAnl(b.dataset.id); break;
    case 'site': openSite(b.dataset.id); break;
    case 'avvik': newAvvik({ anl: b.dataset.id }); break;
    case 'avvik-new': newAvvik({ site: b.dataset.site }); break;
    case 'av-site': if (ins) { ins.siteId = b.dataset.id; ins.anl = null; ins.annet = false; S.settings.lastSite = ins.siteId; saveSettings(); avSite(ins); touch(ins); render(); } break;
    case 'to-site': openSite(S.site); break;
    case 'tab': flushAll(); S.tab = b.dataset.id; S.moreSec = null; S.anl = null; S.site = null; S.cur = null; S.view = 'home'; S.showAllDue = false; S.showAllAct = false; render(); window.scrollTo(0, 0); break;
    case 'more-sec': S.moreSec = b.dataset.id; render(); window.scrollTo(0, 0); break;
    case 'more-back': S.moreSec = null; render(); window.scrollTo(0, 0); break;
    case 'due-all': S.showAllDue = true; render(); break;
    case 'next-open': nextOpen(); break;
    case 'go-finish': document.querySelector('.finish')?.scrollIntoView({ block: 'end' }); break;
    case 'new': newInspection(b.dataset.tpl); break;
    case 'open': openIns(b.dataset.id); if (b.dataset.focus) { const el = document.getElementById('it-' + b.dataset.focus); if (el) el.scrollIntoView({ block: 'center' }); } break;
    case 'hist-all': S.showAllHist = true; render(); break;
    case 'act-all': S.showAllAct = true; render(); break;
    case 'anl-toggle': S.anlOpen = !S.anlOpen; render(); break;
    case 'del-ins':
      if (!b.dataset.armed) { arm(b, 'Bekreft sletting'); break; }
      await deleteIns(b.dataset.id); render(); toast('Inspeksjonen er slettet');
      break;
    case 'del-draft':
      if (!b.dataset.armed) { arm(b, 'Trykk igjen for å slette'); break; }
      { const id = b.dataset.id, inside = S.cur === id;
        await deleteIns(id); toast('Kladden er slettet');
        if (inside) goHome(); else render(); }
      break;
    case 'set': {
      const a = A(ins, key); a.value = a.value === b.dataset.val ? null : b.dataset.val;
      touch(ins); render(); break;
    }
    case 'toggle': {
      const a = A(ins, key); const v = Array.isArray(a.value) ? a.value : [];
      a.value = v.includes(b.dataset.val) ? v.filter(x => x !== b.dataset.val) : [...v, b.dataset.val];
      touch(ins); render(); break;
    }
    case 'note': {
      const a = A(ins, key);
      if (a.note == null) { a.note = ''; render(); document.getElementById('nt-' + key)?.focus(); }
      else { if (!a.note) delete a.note; else { toast('Notatet er beholdt. Tøm teksten for å fjerne det.'); break; } render(); }
      touch(ins); break;
    }
    case 'photo': S.pickKey = key; S.pickAid = null; $('#filepick').click(); break;
    case 'ovw-go': { const el = document.getElementById('inst-' + b.dataset.p); if (el) el.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); break; }
    case 'thumb': openEditor(key, +b.dataset.ix, b.dataset.aid || null); break;
    case 'act-photo': S.pickKey = key; S.pickAid = b.dataset.aid; $('#filepick').click(); break;
    case 'act-move': {
      const a = A(ins, key), act = (a.actions || []).find(z => z.id === b.dataset.aid);
      if (act) { a.photos = (a.photos || []).filter(p => p !== b.dataset.pid); (act.photos ||= []).push(b.dataset.pid); touch(ins); render(); }
      break;
    }
    case 'act-add': {
      const a = A(ins, key); const id = uid();
      (a.actions ||= []).push({ id, text: '', due: addDays(todayISO(), 14), who: S.settings.by, prio: 'Lav', done: false });
      touch(ins); render(); document.getElementById('at-' + id)?.focus(); break;
    }
    case 'act-del':
      if (!b.dataset.armed) { arm(b, 'Trykk igjen for å slette'); break; }
      { const a = A(ins, key); a.actions = (a.actions || []).filter(x => x.id !== b.dataset.aid); touch(ins); render(); }
      break;
    case 'rep-add': ins.repeats[b.dataset.sec] = instCount(TPL[ins.templateId].sections.find(s => s.id === b.dataset.sec), ins) + 1; touch(ins); render(); break;
    case 'rep-del': {
      if (!b.dataset.armed) { arm(b, 'Bekreft fjerning'); break; }
      const sec = TPL[ins.templateId].sections.find(s => s.id === b.dataset.sec); const n = instCount(sec, ins);
      const p = prefixOf(sec, n - 1) + '.';
      for (const k of Object.keys(ins.answers)) if (k.startsWith(p)) delete ins.answers[k];
      ins.repeats[sec.id] = n - 1; touch(ins); render(); break;
    }
    case 'finish': {
      if (ins.templateId === 'avvik') {
        const miss = !ins.siteId ? 'Velg bygg.' : !ins.anl && !ins.annet ? 'Velg anlegg, eller Annet.' : ins.annet && !(ins.where || '').trim() ? 'Skriv hvor avviket er.' : !Object.values(ins.answers).some(z => (z.actions || []).some(q => (q.text || '').trim())) ? 'Skriv hva som må gjøres i handlingen.' : '';
        if (miss) { toast(miss, 4000); break; }
        S.settings.lastSite = ins.siteId; saveSettings();
      }
      const st = stats(ins);
      if ((st.unanswered || st.warn) && !S.confirmFinish) { S.confirmFinish = true; render(); break; }
      await finish(ins); break;
    }
    case 'finish-force': await finish(ins); break;
    case 'finish-cancel': S.confirmFinish = false; render(); break;
    case 'pdf': await openRecentPdf(b.dataset.id); break;
    case 'mail-copy': await mailCopy(S.ins[b.dataset.id]); break;
    case 'mail-open': await mailOpen(S.ins[b.dataset.id]); break;
    case 'xlsx': await makeXlsx(S.ins[b.dataset.id]); break;
    case 'recent-pdf': await openRecentPdf(b.dataset.id); break;
    case 'open-file': openFile(); break;
    case 'share-file': shareFile(); break;
    case 'close-sheet': S.ready_file = null; renderSheet(); break;
    case 'tr-token': {
      const k = S.settings.trello.key; if (!k) { toast('Lim inn API-nøkkelen først.'); break; }
      window.open('https://trello.com/1/authorize?expiration=never&scope=read,write&response_type=token&name=Argus&key=' + encodeURIComponent(k), '_blank'); break;
    }
    case 'tr-test':
      try { const bd = await tfetch('GET', `boards/${TRELLO.board}`, { fields: 'name' }); S.settings.trello.members = null; await trelloMembers(); S.settings.trello.labels = {}; let lab = 'etiketter klare'; try { for (const k of Object.keys(PRIO_LABEL)) await prioLabel(k); } catch (e) { lab = 'etiketter feilet: ' + trelloErr(e); } toast(`Koblet til tavlen «${bd.name}», ${lab}`, 6000); }
      catch (e) { toast(trelloErr(e), 8000); }
      break;
    case 'tr-sync': await syncTrello(true); break;
    case 'hub-test':
      try { await hubFetch('GET', '/ping'); toast('Koblet til Argus Hub', 4000); hubSync(); } catch (e) { toast(hubErr(e), 8000); }
      break;
    case 'hub-sync': await syncTrello(); await hubSync(true); break;
    case 'gate-connect': await gateConnect(); break;
    case 'links-open': S.view = 'links'; S.linkEdit = false; S.linkQr = null; render(); window.scrollTo(0, 0); loadLinks().then(ch => { if (ch && S.view === 'links') render(); }).catch(() => {}); break;
    case 'lk-qr': S.linkQr = b.dataset.id; render(); break;
    case 'lk-qr-close': S.linkQr = null; render(); break;
    case 'lk-copy': await lkCopy(b.dataset.id); break;
    case 'lk-share': await lkShare(b.dataset.id); break;
    case 'lk-edit': S.linkDraft = clone(linksList()); S.linkEdit = true; render(); window.scrollTo(0, 0); break;
    case 'lk-cancel': S.linkEdit = false; S.linkDraft = null; render(); break;
    case 'lk-add': S.linkDraft.push({ id: uid(), title: '', desc: '', url: 'https://', sheet: '', group: 'share' }); render(); break;
    case 'lk-up': case 'lk-down': { const a = S.linkDraft, i = a.findIndex(x => x.id === b.dataset.id), j = act === 'lk-up' ? i - 1 : i + 1; if (i >= 0 && j >= 0 && j < a.length) { [a[i], a[j]] = [a[j], a[i]]; render(); } break; }
    case 'lk-del': if (b.dataset.armed) { S.linkDraft = S.linkDraft.filter(x => x.id !== b.dataset.id); render(); } else arm(b, 'Trykk igjen for å slette'); break;
    case 'lk-save': await lkSave(); break;
    case 'hd-get': await hdGet(b.dataset.id, b); break;
    case 'src-photo': showPhoto(b.dataset.id); break;
    case 'inbox-open': S.view = 'inbox'; render(); window.scrollTo(0, 0); loadInboxPics(); hubSync(); break;
    case 'ib-ok': await ibApprove(b.dataset.id, b); break;
    case 'ib-no':
      if (b.dataset.armed) await ibReject(b.dataset.id); else arm(b, 'Trykk igjen for å avvise');
      break;
    case 'content-upload': $('#contentpick').click(); break;
    case 'export': await exportBackup(); break;
    case 'import': $('#importpick').click(); break;
  }
});
async function deleteIns(id) {
  const victim = S.ins[id]; if (!victim) return;
  hubCloseActs(victim);
  clearTimeout(timers[id]); delete timers[id];
  delete S.ins[id]; if (S.cur === id) S.cur = null;
  try { await chains[id]; } catch (e) {}
  delete chains[id];
  await DB.del('inspections', id);
  for (const a of Object.values(victim.answers || {})) for (const p of [...(a.photos || []), ...(a.actions || []).flatMap(z => z.photos || [])]) DB.del('photos', p);
  for (const p of victim.photos || []) if (!Object.values(S.ins).some(i => (i.photos || []).includes(p))) DB.del('photos', p);   // loggbokbildet kan deles av flere kladder
  anlCache = null; openCache = null; runCache = null;
}
function arm(b, label) {
  const old = b.textContent; b.dataset.armed = '1'; b.textContent = label; b.classList.add('armed');
  setTimeout(() => { if (b.isConnected) { delete b.dataset.armed; b.textContent = old; b.classList.remove('armed'); } }, 3500);
}

/* Uten ny opptegning (beholder fokus): avviksmarkering for tall med grense og navn på leietaker i overskrift og oversikt */
function liveItem(ins, key) {
  const tpl = TPL[ins.templateId]; if (!tpl) return;
  const { sec, it } = findItem(tpl, key); if (!it) return;
  if (it.type === 'number' && (it.min != null || it.max != null)) {
    const bad = isFlag(it, ins.answers[key]);
    document.getElementById('it-' + key)?.classList.toggle('is-flag', bad);
    const l = document.querySelector(`[data-lim="${CSS.escape(key)}"]`); if (l) { l.classList.toggle('t-bad', bad); l.classList.toggle('muted', !bad); }
  }
  if (it.type === 'number' && it.dev) { const d = document.querySelector(`[data-dv="${CSS.escape(key)}"]`); if (d) d.innerHTML = devHint(ins, it, key); }
  if (sec?.repeat && sec.nameItem === it.id) {
    const p = key.split('.')[0], name = instName(sec, ins, +p.split('#')[1]);
    for (const e of document.querySelectorAll(`[data-inst="${CSS.escape(p)}"],[data-ovw="${CSS.escape(p)}"]`)) e.textContent = name;
  }
}
document.addEventListener('input', e => {
  const el = e.target; const ins = cur();
  if (el.dataset.trello) { const t = S.settings.trello; t[el.dataset.trello] = el.value.trim(); t.members = null; saveSettings(); return; }
  if (el.dataset.ib) { (S.ibEdit[el.dataset.id] ||= {})[el.dataset.ib] = el.value; return; }
  if (el.dataset.lk) { const l = (S.linkDraft || []).find(x => x.id === el.dataset.id); if (l) l[el.dataset.lk] = el.value; return; }
  if (el.dataset.hub) { S.settings.hub[el.dataset.hub] = el.value.trim(); saveSettings(); return; }
  if (el.dataset.lnote) { S.settings.notes[el.dataset.lnote] = el.value; saveSettings(); return; }
  if (el.dataset.set) { S.settings[el.dataset.set] = el.value; saveSettings(); return; }
  if (!ins) return;
  if (el.dataset.avf) {
    if (el.dataset.avf === 'anl') { ins.annet = el.value === 'annet'; ins.anl = ins.annet || !el.value ? null : el.value; } else ins.where = el.value;
    avSite(ins); touch(ins); return;
  }
  if (el.dataset.meta) { ins[el.dataset.meta] = el.value; touch(ins); return; }
  if (el.dataset.bind) {
    const a = A(ins, el.dataset.bind);
    if (el.dataset.field === 'value') a.value = el.value === '' ? null : el.value; else a.note = el.value;
    if (el.dataset.field === 'value') { refreshMeters(ins); liveItem(ins, el.dataset.bind); }
    touch(ins); return;
  }
  if (el.dataset.actf && el.type !== 'checkbox') {
    const [key, id, field] = el.dataset.actf.split('|');
    const act = (ins.answers[key]?.actions || []).find(x => x.id === id);
    if (act) { act[field] = el.value; touch(ins); }
  }
});
document.addEventListener('change', e => {
  const el = e.target; const ins = cur();
  if (el.dataset.rdone) { toggleRemoteAct(el.dataset.rdone, el.checked); return; }
  if (el.dataset.hdone) {
    const [iid, key, id] = el.dataset.hdone.split('|'); const i = S.ins[iid];
    const act = (i?.answers[key]?.actions || []).find(x => x.id === id);
    if (act) { act.done = el.checked; act.upd = Date.now(); act.doneBy = el.checked ? (S.settings.by || '') : ''; touch(i); toast('Handlingen er merket som utført'); setTimeout(render, 350); setTimeout(syncTrello, 1200); setTimeout(hubSync, 2000); }
    return;
  }
  if (!ins) return;
  if (el.dataset.actf && el.type === 'checkbox') {
    const [key, id] = el.dataset.actf.split('|');
    const act = (ins.answers[key]?.actions || []).find(x => x.id === id);
    if (act) { act.done = el.checked; act.upd = Date.now(); act.doneBy = el.checked ? (S.settings.by || '') : ''; touch(ins); render(); }
  } else if (el.dataset.rerender || el.dataset.avf === 'anl') render();
});

/* ---------- Bilder ---------- */
function loadImage(src) { return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Kunne ikke lese bildet')); i.src = src; }); }
async function toJpeg(src, max = 1600, q = 0.82) {
  const img = await loadImage(src);
  let w = img.naturalWidth, h = img.naturalHeight; const s = Math.min(1, max / Math.max(w, h));
  w = Math.round(w * s); h = Math.round(h * s);
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); g.drawImage(img, 0, 0, w, h);
  const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', q));
  return { blob, w, h };
}
$('#filepick').addEventListener('change', async e => {
  const files = [...e.target.files]; e.target.value = '';
  const ins = cur(), key = S.pickKey, aid = S.pickAid; S.pickAid = null; if (!files.length || !ins || !key) return;
  for (let n = 0; n < files.length; n++) {
    toast(files.length > 1 ? `Lagrer bilde ${n + 1} av ${files.length}…` : 'Lagrer bilde…', 8000);
    const url = URL.createObjectURL(files[n]);
    try {
      const { blob, w, h } = await toJpeg(url); const id = uid();
      await DB.put('photos', { id, blob, w, h });
      pickList(ins, key, aid).push(id);
    } catch (err) { toast('Bildet kunne ikke lagres: ' + err.message); }
    finally { URL.revokeObjectURL(url); }
  }
  touch(ins); render(); toast('Bilde lagret. Trykk på bildet for å markere.');
});

// Bildelisten for et punkt (aid = null) eller for en handling på punktet
function pickList(ins, key, aid) {
  const a = A(ins, key);
  if (!aid) return (a.photos ||= []);
  const act = (a.actions || []).find(z => z.id === aid);
  return act ? (act.photos ||= []) : (a.photos ||= []);
}
const ED = { key: null, ix: 0, id: null, aid: null, img: null, strokes: [], drawing: null };
const cv = $('#ed-canvas'), cx = cv.getContext('2d');
async function openEditor(key, ix, aid = null) {
  const id = pickList(cur(), key, aid)[ix];
  Object.assign(ED, { key, ix, id, aid, strokes: [], drawing: null });
  ED.img = await loadImage(URLS[id]);
  cv.width = ED.img.naturalWidth; cv.height = ED.img.naturalHeight;
  edDraw(); $('#editor').hidden = false; document.body.classList.add('noscroll');
  $('#ed-del').textContent = 'Slett bilde'; delete $('#ed-del').dataset.armed;
}
function edDraw() {
  cx.drawImage(ED.img, 0, 0);
  cx.strokeStyle = '#e8262f'; cx.lineWidth = Math.max(4, cv.width / 140); cx.lineCap = 'round'; cx.lineJoin = 'round';
  for (const s of ED.strokes) { cx.beginPath(); s.forEach((p, i) => i ? cx.lineTo(p[0], p[1]) : cx.moveTo(p[0], p[1])); if (s.length === 1) cx.lineTo(s[0][0] + 0.1, s[0][1]); cx.stroke(); }
}
const pt = e => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) * cv.width / r.width, (e.clientY - r.top) * cv.height / r.height]; };
cv.addEventListener('pointerdown', e => { cv.setPointerCapture(e.pointerId); ED.drawing = [pt(e)]; ED.strokes.push(ED.drawing); edDraw(); });
cv.addEventListener('pointermove', e => { if (!ED.drawing) return; ED.drawing.push(pt(e)); edDraw(); });
const endStroke = () => { ED.drawing = null; };
cv.addEventListener('pointerup', endStroke); cv.addEventListener('pointercancel', endStroke);
function closeEditor() { $('#editor').hidden = true; document.body.classList.remove('noscroll'); }
$('#ed-cancel').onclick = closeEditor;
$('#ed-undo').onclick = () => { ED.strokes.pop(); edDraw(); };
$('#ed-save').onclick = async () => {
  if (!ED.strokes.length) { closeEditor(); return; }
  const blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.85));
  await DB.put('photos', { id: ED.id, blob, w: cv.width, h: cv.height });
  if (URLS[ED.id]) URL.revokeObjectURL(URLS[ED.id]); delete URLS[ED.id];
  touch(cur()); closeEditor(); render(); toast('Markering lagret');
};
$('#ed-del').onclick = async () => {
  const b = $('#ed-del');
  if (!b.dataset.armed) { b.dataset.armed = '1'; b.textContent = 'Trykk igjen'; return; }
  const L = pickList(cur(), ED.key, ED.aid), k = L.indexOf(ED.id); if (k >= 0) L.splice(k, 1);
  await DB.del('photos', ED.id); touch(cur()); closeEditor(); render(); toast('Bildet er slettet');
};

/* ---------- Fullfør og PDF ---------- */
function ctxLabel(tpl, key) {
  const { sec, it } = findItem(tpl, key); if (!sec) return '';
  let head = null;
  for (const x of sec.items) { if (x === it) break; if (x.type === 'heading') head = x.label; }
  return head || sec.title;
}
function autoActions(ins) {
  const tpl = TPL[ins.templateId], today = todayISO(); let n = 0;
  const horizon = (tpl.days || (tpl.months || 12) * 31) + 30;
  for (const x of walk(tpl, ins)) {
    if (x.it.type !== 'date') continue;
    const a = ins.answers[x.key]; const dl = deadlineOf(x.it, a?.value); if (!dl) continue;
    if (daysBetween(today, dl) > horizon) continue;
    const dup = Object.values(S.ins).some(i => i.templateId === ins.templateId && Object.entries(i.answers).some(([k, z]) => k === x.key && (z.actions || []).some(q => q.auto === x.key && (q.autoFor === dl || !q.done))));
    if (dup) continue;
    const ctx = ctxLabel(tpl, x.key), late = dl < today;
    const text = x.it.yearly ? `${ctx}: årlig kontroll ${late ? 'forfalt' : 'forfaller'} ${fmt(dl)} – bestill kontroll` : `${ctx}: ${x.it.label.toLowerCase()} ${fmt(dl)} – bestill nytt`;
    const due = addDays(dl, -30) > today ? addDays(dl, -30) : addDays(today, 7);
    (a.actions ||= []).push({ id: uid(), text, due, who: ins.by || S.settings.by, prio: late ? 'Høy' : 'Middels', done: false, auto: x.key, autoFor: dl });
    n++;
  }
  return n;
}
async function finish(ins) {
  syncCalc(ins);
  const nAuto = autoActions(ins);
  if (nAuto) toast(`${nAuto} ${nAuto === 1 ? 'påminnelse' : 'påminnelser'} om utløp/kontroll lagt til`, 4000);
  ins.status = 'complete'; ins.completedAt = Date.now(); S.confirmFinish = false;
  touch(ins); await flush(ins.id);
  if (ins.templateId === 'avvik') { goHome(); toast(trelloCfg() && navigator.onLine ? 'Avviket er registrert og sendes til Trello' : 'Avviket er registrert. Det sendes til Trello når du har dekning.', 3500); return; }
  syncTrello(); hubSync();
  await makePdf(ins);
}
const pdfName = ins => `${TPL[ins.templateId].name} ${ins.site.split(/[–,-]/)[0].trim()} ${fmt(ins.date).replace(/\./g, '-')}.pdf`.replace(/[\\/:*?"<>|]/g, '');
async function makePdf(ins) {
  if (!ins || S.busy) return;
  S.busy = true; if (S.view === 'ins') render(); else toast('Lager PDF…');
  try {
    await flushAll();
    const blob = await buildReport(ins);
    const t = TPL[ins.templateId];
    const name = pdfName(ins);
    S.ready_file = { file: new File([blob], name, { type: 'application/pdf' }), title: 'PDF-rapporten er klar' };
    if (hubCfg() && navigator.onLine) hubFetch('PUT', `/pdf/${ins.id}?name=${encodeURIComponent(name)}`, blob, true).then(() => { ins.hubPdf = true; return saveIns(ins); }).catch(e => console.warn('Hub PDF', e));
  } catch (e) { toast('Kunne ikke lage PDF: ' + (e && e.message || e), 5000); console.error(e); }
  S.busy = false; render();
}

const C = { ink: [20, 33, 42], muted: [86, 104, 116], line: [214, 222, 227], band: [233, 238, 241], ok: [26, 122, 76], bad: [192, 23, 47], na: [94, 108, 118], sel: [15, 90, 125], actBg: [255, 245, 209], actLine: [226, 191, 61], actInk: [92, 71, 8], white: [255, 255, 255], accent: [15, 90, 125] };

/* ---------- PDF-rapport (design A «Rolig») ---------- */
const RC = {
  acc: [5, 132, 121], ink: [16, 36, 43], muted: [96, 112, 120], line: [221, 229, 231], tint: [243, 248, 248], white: [255, 255, 255],
  ok: [22, 128, 84], okBg: [224, 243, 233], bad: [196, 30, 58], badBg: [253, 237, 240], badRow: [253, 245, 246],
  na: [112, 124, 132], naBg: [232, 236, 238], sel: [5, 132, 121], selBg: [214, 237, 234],
  actBg: [255, 246, 214], actLine: [226, 191, 61], actInk: [96, 72, 8]
};
// Avvik-farge i PDF følger prioriteten på handlingene: Høy rød, Middels oransje, Lav gul. Avvik uten handling regnes som Lav.
const PRIO_COL = {
  'Høy': { bar: RC.bad, bg: RC.badBg, pill: RC.bad, ink: RC.white, txt: RC.bad },
  'Middels': { bar: [226, 110, 20], bg: [255, 240, 226], pill: [226, 110, 20], ink: RC.white, txt: [178, 84, 8] },
  'Lav': { bar: [222, 176, 20], bg: [255, 248, 218], pill: [240, 200, 60], ink: RC.ink, txt: [128, 92, 0] }
};
function itemPrio(a) {
  const ps = (a?.actions || []).map(z => z.prio || 'Lav');
  return ps.includes('Høy') ? 'Høy' : ps.includes('Middels') ? 'Middels' : 'Lav';
}
// Nedskalerer bildet til rapporten (stort nok for 80 mm bredde), ellers brukes originalen
async function reportPhoto(rec, max = 1000) {
  const orig = async () => ({ data: new Uint8Array(await rec.blob.arrayBuffer()), w: rec.w, h: rec.h });
  if (typeof document === 'undefined' || Math.max(rec.w, rec.h) <= max) return orig();
  const url = URL.createObjectURL(rec.blob);
  try {
    const { blob, w, h } = await toJpeg(url, max, 0.75);
    if (blob && blob.size < rec.blob.size) return { data: new Uint8Array(await blob.arrayBuffer()), w, h };
  } catch (e) { /* bruk originalen */ } finally { URL.revokeObjectURL(url); }
  return orig();
}

async function buildReport(ins) {
  const tpl = TPL[ins.templateId]; const d = new PDFDoc();
  const W = 210, M = 16, CW = W - 2 * M, TOP = 18, BOT = 279;
  let y = TOP;
  const items = [...walk(tpl, ins)];
  const st = stats(ins);
  const secTitle = x => secLabel(x.sec, ins, x.i);

  // Bilder: nummereres i rekkefølge, vises store på slutten
  const pnum = {}, pinfo = {}; let pc = 0;
  const loadPhoto = async (pid, cap) => {
    if (pid in pnum) return;
    const rec = await DB.get('photos', pid).catch(() => null);
    if (!rec) return;
    pnum[pid] = ++pc;
    pinfo[pid] = { ...(await reportPhoto(rec)), cap };
  };
  for (const pid of ins.photos || []) await loadPhoto(pid, 'Loggbok');
  for (const x of items) for (const pid of [...(ins.answers[x.key]?.photos || []), ...((ins.answers[x.key]?.actions || []).flatMap(z => z.photos || []))]) await loadPhoto(pid, secTitle(x) + '  ›  ' + x.it.label);
  // Bilder vises rett under teksten de hører til (punkt, handling, avvik), ikke samlet til slutt
  const thumbsOf = pids => pids.filter(p => pinfo[p]).map(p => { const pi = pinfo[p]; let w = 34, h = w * pi.h / pi.w; if (h > 26) { h = 26; w = h * pi.w / pi.h; } return { p, pi, w, h }; });
  const thumbH = th => th.length ? Math.max(...th.map(o => o.h)) + 7 : 0;
  const drawThumbs = (th, x0, yy) => { let xx = x0; th.forEach(o => { d.image(o.pi.data, o.pi.w, o.pi.h, xx, yy, o.w, o.h); d.text('Bilde ' + pnum[o.p], xx, yy + o.h + 3, { size: 7.5, bold: true, color: RC.ink }); xx += o.w + 5; }); return yy + thumbH(th); };
  const need = h => { if (y + h > BOT) { d.addPage(); y = TOP; } };

  // Hvilke punkter teller: alt som er spørsmål (ikke overskrift/info)
  const isQ = x => x.it.type !== 'heading' && x.it.type !== 'info';
  let nOk = 0;
  for (const x of items) { const a = ins.answers[x.key]; if (isQ(x) && CHOICE_TYPES.includes(x.it.type) && a?.value && toneFor(x.it, a.value) === 'ok') nOk++; }

  const meterRep = hasMeters(tpl) && tpl.history;   // målerskjema: ingen punkt-ruter og ingen egen avlesningsliste, tabellen og grafene dekker det
  // ----- Topp -----
  d.rect(0, 0, W, 3.2, RC.acc);
  d.text((S.settings.company || '').toUpperCase(), M, 13, { size: 8, bold: true, color: RC.acc });
  y = 13;
  const done = ins.status === 'complete', stLab = done ? 'Fullført' : 'Utkast', stw = d.width(stLab, 9, true) + 8;
  d.wrap(tpl.name, 22, true, CW - stw - 6).forEach(l => { y += 9; d.text(l, M, y, { size: 22, bold: true, color: RC.ink }); });
  d.rrect(W - M - stw, y - 5.6, stw, 7, 3.5, done ? RC.okBg : RC.naBg);
  d.text(stLab, W - M - stw / 2, y - 0.8, { size: 9, bold: true, color: done ? RC.ok : RC.na, align: 'center' });
  y += 6.5; d.text([ins.site, fmt(ins.date), ins.by].filter(Boolean).join('   ·   '), M, y, { size: 10, color: RC.muted });
  y += 7;
  // Kilde (kladd tolket fra loggbok): notatet og bildet av loggboka rett under toppen
  if (ins.note) d.wrap(ins.note, 9, false, CW).forEach(l => { d.text(l, M, y - 1, { size: 9, color: RC.muted }); y += 4.4; });
  { const sth = thumbsOf(ins.photos || []); if (sth.length) y = drawThumbs(sth, M, y) + 1; }
  const tiles = [['Punkter', st.total, RC.ink], ['Ok', nOk, RC.ok], ['Avvik', st.flags, st.flags ? RC.bad : RC.ink], ['Handlinger', st.actions, st.actions ? RC.bad : RC.ink], ['Bilder', pc, RC.ink]];
  const tw = (CW - 4 * 3) / 5;
  if (!meterRep) tiles.forEach(([lab, val, col], i) => {
    const x = M + i * (tw + 3), warn = (lab === 'Avvik' || lab === 'Handlinger') && val > 0;
    d.rrect(x, y, tw, 17, 2.5, warn ? RC.badBg : RC.tint);
    d.text(String(val), x + 4, y + 9.2, { size: 17, bold: true, color: col });
    d.text(lab, x + 4, y + 14.2, { size: 8, color: RC.muted });
  });
  y += meterRep ? 2 : 23;

  // ----- Krever oppfølging -----
  const hits = items.filter(x => isQ(x) && (isFlag(x.it, ins.answers[x.key]) || (ins.answers[x.key]?.actions || []).length));
  if (hits.length) {
    d.text('Krever oppfølging', M, y + 3, { size: 11, bold: true, color: RC.ink }); y += 6;
    for (const x of hits) {
      const a = ins.answers[x.key] || {}, ith = thumbsOf(a.photos || []);
      const hl = d.wrap(`${secTitle(x)}  ›  ${x.it.label}`, 10, true, CW - 10);
      const val = a.value != null && a.value !== '' ? (Array.isArray(a.value) ? a.value.join(', ') : String(a.value)) : '';
      const vl = val && x.it.type === 'date' && isFlag(x.it, a) ? d.wrap('Svar: ' + fmt(val), 9, false, CW - 10)
        : val && x.it.type === 'number' && isFlag(x.it, a) ? d.wrap(`Målt: ${val.replace('.', ',')}${x.it.unit ? ' ' + x.it.unit : ''}  (${limitText(x.it).toLowerCase()})`, 9, false, CW - 10) : [];
      const nl = a.note ? d.wrap(a.note, 9, false, CW - 10) : [];
      const al = (a.actions || []).map(z => ({ t: d.wrap(z.text || '(uten beskrivelse)', 9.5, false, CW - 10), meta: ['Ansvarlig ' + (z.who || '-'), 'Prioritet ' + (z.prio || '-'), 'Frist ' + (z.due ? fmt(z.due) : '-')].concat(z.done ? ['Utført'] : []).join('   ·   ') }));
      (a.actions || []).forEach((z, zi) => { al[zi].th = thumbsOf(z.photos || []); al[zi].thH = thumbH(al[zi].th); });
      const h = 4 + hl.length * 4.6 + vl.length * 4.2 + nl.length * 4.2 + thumbH(ith) + al.reduce((n, z) => n + z.t.length * 4.4 + 5.4 + z.thH, 0) + 2.5;
      need(h + 2.5);
      const pcol = PRIO_COL[itemPrio(a)];
      d.rrect(M, y, CW, h, 2, pcol.bg); d.rect(M, y + 1.5, 1.2, h - 3, pcol.bar);
      let yy = y + 5.4;
      hl.forEach(l => { d.text(l, M + 5, yy, { size: 10, bold: true, color: RC.ink }); yy += 4.6; });
      vl.forEach(l => { d.text(l, M + 5, yy, { size: 9, color: RC.muted }); yy += 4.2; });
      nl.forEach(l => { d.text(l, M + 5, yy, { size: 9, color: RC.muted }); yy += 4.2; });
      yy = drawThumbs(ith, M + 5, yy);
      al.forEach(z => { z.t.forEach(l => { d.text(l, M + 5, yy, { size: 9.5, color: RC.ink }); yy += 4.4; }); d.text(z.meta, M + 5, yy, { size: 8, color: RC.muted }); yy += 5.4;
        if (z.th.length) yy = drawThumbs(z.th, M + 5, yy); });
      y += h + 2.5;
    }
    y += 3;
  } else {
    need(14);
    d.rrect(M, y, CW, 11, 2.5, RC.okBg);
    d.circle(M + 6.5, y + 5.5, 3, RC.ok); d.path([[M + 5, y + 5.6], [M + 6.2, y + 6.9], [M + 8.2, y + 4.2]], RC.white, 0.5);
    d.text('Ingen avvik eller handlinger registrert', M + 12, y + 6.6, { size: 10.5, bold: true, color: RC.ok });
    y += 17;
  }

  // ----- Oversikt over gjentatte deler (leietakeroversikt): én linje per leietaker -----
  const fit = (t, size, bold, w) => { t = String(t); if (d.width(t, size, bold) <= w) return t; while (t.length > 1 && d.width(t + '…', size, bold) > w) t = t.slice(0, -1); return t + '…'; };
  for (const sec of tpl.sections) {
    if (!sec.repeat || !sec.overview || !secVisible(sec, ins)) continue;
    const n = instCount(sec, ins); if (!n) continue;
    const cols = sec.overview.map(id => sec.items.find(it => it.id === id)).filter(Boolean);
    const nameW = Math.min(62, CW * 0.36), stW = 22, cw = (CW - nameW - stW) / Math.max(cols.length, 1), RH = 6.6;
    const head = () => {
      d.rect(M, y, CW, RH, RC.tint);
      d.text(sec.unit, M + 2, y + 4.5, { size: 8, bold: true, color: RC.muted });
      cols.forEach((it, ci) => d.text(fit(it.short || it.label, 8, true, cw - 2), M + nameW + ci * cw + 1, y + 4.5, { size: 8, bold: true, color: RC.muted }));
      d.text('Status', W - M - 2, y + 4.5, { size: 8, bold: true, color: RC.muted, align: 'right' });
      y += RH;
    };
    need(14 + RH * Math.min(n, 3));
    d.text(sec.overviewTitle || sec.unit + 'oversikt', M, y + 3, { size: 11, bold: true, color: RC.ink }); y += 6;
    head();
    for (let i = 0; i < n; i++) {
      if (y + RH > BOT) { d.addPage(); y = TOP; head(); }
      const s = instState(ins, sec, i);
      if (s.flags) { d.rect(M, y, CW, RH, RC.badBg); d.rect(M, y, 1.1, RH, RC.bad); }
      d.text(fit(instName(sec, ins, i), 9, true, nameW - 4), M + 2.5, y + 4.6, { size: 9, bold: true, color: RC.ink });
      cols.forEach((it, ci) => { const a = ins.answers[s.p + '.' + it.id], bad = isFlag(it, a); d.text(fit(ovwVal(it, a).replace('³', '3') || '–', 9, bad, cw - 2), M + nameW + ci * cw + 1, y + 4.6, { size: 9, bold: bad, color: bad ? RC.bad : RC.ink }); });
      const lab = s.st === 'ok' ? 'Ferdig' : s.st === 'bad' ? 'Avvik' : s.done ? `${s.done} av ${s.total}` : 'Ikke startet';
      d.text(lab, W - M - 2, y + 4.6, { size: 8.5, bold: true, color: s.st === 'ok' ? RC.ok : s.st === 'bad' ? RC.bad : RC.muted, align: 'right' });
      y += RH; d.line(M, y, W - M, y, RC.line, 0.15);
    }
    y += 6;
  }

  // ----- Avvik meldt siden forrige runde -----
  if (tpl.id !== 'avvik') {
    const sites = SITES.filter(x => x.tpls.includes(tpl.id)).map(x => x.id);
    const covered = new Set(ANLEGG.filter(a => a.cov.some(c => c.t === tpl.id)).map(a => a.id));
    const prev = Object.values(S.ins).filter(i => i.templateId === tpl.id && i.status === 'complete' && i.id !== ins.id && (i.date || '') <= (ins.date || ''))
      .sort((a, b) => (b.completedAt || 0) - (a.completedAt || 0))[0];
    const after = prev ? (prev.completedAt || parseISO(prev.date).getTime()) : 0, until = ins.completedAt || Date.now();
    const av = Object.values(S.ins).filter(i => i.templateId === 'avvik' && i.status === 'complete' && sites.includes(i.siteId || ANL[i.anl]?.site)
      && (i.annet || covered.has(i.anl)) && (i.completedAt || 0) > after && (i.completedAt || 0) <= until).sort((a, b) => (a.completedAt || 0) - (b.completedAt || 0));
    if (av.length) {
      need(24);
      d.text(`Avvik meldt siden forrige runde${prev ? ' (etter ' + fmt(prev.date) + ')' : ''}`, M, y + 3, { size: 11, bold: true, color: RC.ink }); y += 6.5;
      for (const i of av) {
        const head = d.wrap(`${fmt(i.date)} · ${i.anl && ANL[i.anl] ? ANL[i.anl].name : 'Annet'}${(i.where || '').trim() ? ' · ' + i.where.trim() : ''} · meldt av ${i.by || '-'}`, 9, true, CW - 10);
        const ans = Object.values(i.answers || {}), cap = 'Avvik ' + fmt(i.date) + (i.anl && ANL[i.anl] ? '  ›  ' + ANL[i.anl].name : '');
        for (const a of ans) for (const pid of [...(a.photos || []), ...(a.actions || []).flatMap(z => z.photos || [])]) await loadPhoto(pid, cap);
        const ith = ans.flatMap(a => thumbsOf(a.photos || []));
        const bl = ans.flatMap(a => (a.actions || []).map(z => ({ t: d.wrap(z.text || '(uten beskrivelse)', 9.5, false, CW - 10), meta: ['Ansvarlig ' + (z.who || '-'), 'Prioritet ' + (z.prio || '-'), 'Frist ' + (z.due ? fmt(z.due) : '-')].concat(z.done ? ['Utført'] : []).join('   ·   '), th: thumbsOf(z.photos || []) })));
        const h = 4 + head.length * 4.4 + thumbH(ith) + bl.reduce((n, z) => n + z.t.length * 4.4 + 5.4 + thumbH(z.th), 0) + 1.5;
        need(h + 2.5);
        d.rrect(M, y, CW, h, 2, RC.actBg); d.rect(M, y + 1.5, 1.2, h - 3, RC.actLine);
        let yy = y + 5.2;
        head.forEach(l => { d.text(l, M + 5, yy, { size: 9, bold: true, color: RC.actInk }); yy += 4.4; });
        yy = drawThumbs(ith, M + 5, yy);
        bl.forEach(z => { z.t.forEach(l => { d.text(l, M + 5, yy, { size: 9.5, color: RC.ink }); yy += 4.4; }); d.text(z.meta, M + 5, yy, { size: 8, color: RC.actInk }); yy += 5.4; yy = drawThumbs(z.th, M + 5, yy); });
        y += h + 2.5;
      }
      y += 3;
    }
  }

  // ----- Seksjoner (instruksjoner utelates; seksjoner uten spørsmål vises ikke) -----
  const groups = []; let lastId = null;
  for (const x of items) {
    const id = x.sec.id + '#' + x.i;
    if (id !== lastId) { lastId = id; groups.push({ title: secTitle(x), rows: [] }); }
    if (x.it.type === 'info') continue;
    groups[groups.length - 1].rows.push(x);
  }
  let sn = 0;
  for (const g of groups) {
    if (meterRep || !g.rows.some(isQ)) continue;
    sn++; need(26); y += 1;
    d.rrect(M, y, 6.4, 6.4, 1.6, RC.acc); d.text(String(sn), M + 3.2, y + 4.6, { size: 9, bold: true, color: RC.white, align: 'center' });
    d.text(g.title, M + 9.5, y + 5, { size: 12.5, bold: true, color: RC.ink });
    y += 8.8; d.line(M, y, W - M, y, RC.acc, 0.35); y += 1.2;
    for (let ri = 0; ri < g.rows.length; ri++) {
      const x = g.rows[ri], it = x.it, a = ins.answers[x.key] || {};
      if (it.type === 'heading') {
        if (!g.rows.slice(ri + 1).some(r => r.it.type !== 'heading')) continue;
        need(16); y += 3; d.text(it.label.toUpperCase(), M + 1, y + 3.4, { size: 7.8, bold: true, color: RC.acc }); y += 5.4; continue;
      }
      const v = a.value; let ans = null, tone = null; const pcol = PRIO_COL[itemPrio(a)];
      if (CHOICE_TYPES.includes(it.type) && v) { ans = v; tone = toneFor(it, v); }
      else if (it.type === 'multi' && Array.isArray(v) && v.length) { ans = v.join(', '); tone = 'sel'; }
      else if (it.type === 'number' && v != null && v !== '') { ans = (it.meter && numOf(v) != null ? nbsp(numOf(v)) : String(v).replace('.', ',')) + (it.unit ? ' ' + it.unit.replace('³', '3') : ''); if (isFlag(it, a)) tone = 'bad'; }   // m³ skrives m3 i PDF: ³ vises ikke i alle PDF-lesere
      else if (it.type === 'photo' && (a.photos || []).length) ans = ovwVal(it, a);
      else if (it.type === 'date' && v) { ans = fmt(v); if (isFlag(it, a)) tone = 'bad'; }
      else if (it.type === 'text' && v) ans = String(v);
      const label = it.label, pth = thumbsOf(a.photos || []);
      const longAns = ans != null && (it.type === 'text' || d.width(ans, 9, true) + 8 > 62);
      const pillTxt = tone && !longAns ? ans : null;
      const pw = pillTxt ? Math.max(15, d.width(pillTxt, 8.8, true) + 8) : 0;
      const valW = ans != null && !tone && !longAns ? d.width(ans, 10.5, true) : 0;
      const ll = d.wrap(label, 10, tone === 'bad', CW - Math.max(pw, valW, 20) - 10);
      const bl = longAns ? d.wrap(ans, 10, false, CW - 12) : [];
      const nl = a.note ? d.wrap(a.note, 9, false, CW - 12) : [];
      const labH = Math.max(ll.length * 4.7, 6);
      const bodyH = labH + 3.6 + bl.length * 4.6 + nl.length * 4.2 + thumbH(pth);
      need(bodyH + 1);
      if (tone === 'bad') { d.rect(M, y, CW, bodyH, pcol.bg); d.rect(M, y, 1.1, bodyH, pcol.bar); }
      ll.forEach((l, i) => d.text(l, M + 3, y + 5.4 + i * 4.7, { size: 10, bold: tone === 'bad', color: RC.ink }));
      if (pillTxt) {
        const [bg, fg] = tone === 'ok' ? [RC.okBg, RC.ok] : tone === 'bad' ? [pcol.pill, pcol.ink] : tone === 'sel' ? [RC.selBg, RC.sel] : [RC.naBg, RC.na];
        d.rrect(W - M - 2 - pw, y + 1.4, pw, 6.2, 3.1, bg); d.text(pillTxt, W - M - 2 - pw / 2, y + 5.7, { size: 8.8, bold: true, color: fg, align: 'center' });
      } else if (ans != null && !longAns) d.text(ans, W - M - 3, y + 5.4, { size: 10.5, bold: true, color: RC.ink, align: 'right' });
      else if (ans == null && it.type !== 'text') d.text('–', W - M - 3, y + 5.4, { size: 10.5, color: RC.muted, align: 'right' });
      let yy = y + labH + 1.2;
      bl.forEach(l => { d.text(l, M + 3, yy + 3.4, { size: 10, color: tone === 'bad' ? pcol.txt : RC.ink, bold: tone === 'bad' }); yy += 4.6; });
      nl.forEach(l => { d.text(l, M + 3, yy + 3.4, { size: 9, color: RC.muted }); yy += 4.2; });
      drawThumbs(pth, M + 3, yy);
      y += bodyH;
      d.line(M, y, W - M, y, RC.line, 0.15);
    }
    y += 3;
  }

  if (meterRep) meterPages(d, meterModel(tpl, ins.date), { W, M, CW, TOP, BOT, y });

  // ----- Bunntekst -----
  const n = d.pages.length;
  for (let i = 0; i < n; i++) {
    d.usePage(i);
    d.line(M, 284, W - M, 284, RC.line);
    d.text(`${tpl.name}  ·  ${ins.site}  ·  ${fmt(ins.date)}`, M, 289, { size: 8, color: RC.muted });
    d.text(`Side ${i + 1} av ${n}`, W - M, 289, { size: 8, color: RC.muted, align: 'right' });
  }
  return d.output();
}


/* ---------- Kladder fra Hub ----------
   Claude Code tolker håndskrevne loggbøker og sender én kladd per runde til Hub (tools/push-draft.mjs).
   Kladder fra samme loggbokside har samme «group» og hentes samlet. Formatet er det samme som i sikkerhetskopien. */
function setHubDrafts(items) {
  S.hubDrafts = items;
  try { localStorage.setItem('insp-drafts', JSON.stringify({ items, at: Date.now() })); } catch (e) {}
}
function hubDraftGroups() {
  const g = {};
  for (const x of S.hubDrafts || []) if (!S.ins[x.id]) (g[x.group || x.id] ||= []).push(x);
  return Object.entries(g).map(([id, items]) => ({ id, items: items.sort((a, b) => (a.date || '').localeCompare(b.date || '')) }));
}
function hubDraftsHTML() {
  if (!hubCfg()) return '';
  const gs = hubDraftGroups(); if (!gs.length) return '';
  return `<section><h2 class="h2">Kladder fra Hub <span class="count">${gs.reduce((n, g) => n + g.items.length, 0)}</span></h2><div class="list">${gs.map(g => {
    const f = g.items[0], l = g.items[g.items.length - 1], t = TPL[f.templateId], n = g.items.length;
    const site = SITES.find(x => x.id === f.site)?.name || SITES.find(x => x.tpls.includes(f.templateId))?.name || f.site || '';
    const when = n > 1 ? `${n} runder, ${fmt(f.date)}–${fmt(l.date)}` : fmt(f.date);
    return `<div class="row-card hub-draft"><div class="row-main"><span class="rc-title">${esc(t ? t.name : 'Ukjent sjekkliste')}</span>
      <span class="rc-sub">${esc(site)} · ${esc(when)}</span>${f.note ? `<span class="rc-sub muted">${esc(f.note)}</span>` : ''}</div>
      <button class="btn start primary" data-act="hd-get" data-id="${esc(g.id)}"${t ? '' : ' disabled'} aria-label="Hent ${esc(t ? t.name : 'kladd')}">Hent</button></div>`;
  }).join('')}</div></section>`;
}
async function hdGet(gid, b) {
  const g = hubDraftGroups().find(x => x.id === gid); if (!g || S.hdBusy) return;
  const tid = g.items[0].templateId, mine = Object.values(S.ins).find(i => i.templateId === tid && i.status !== 'complete');
  if (mine && !b.dataset.armed) return arm(b, 'Har kladd fra før. Hent likevel?');
  S.hdBusy = true; b.disabled = true; b.textContent = 'Henter…';
  const got = [];
  try {
    for (const x of g.items) {
      const data = await hubFetch('GET', '/draft/' + x.id);
      if (data.app !== 'oseberg-inspeksjon') throw new Error('Ukjent format');
      for (const p of data.photos || []) {
        if (await DB.get('photos', p.id).catch(() => null)) continue;
        const bin = Uint8Array.from(atob(p.data), c => c.charCodeAt(0));
        await DB.put('photos', { id: p.id, w: p.w, h: p.h, blob: new Blob([bin], { type: 'image/jpeg' }) });
      }
      for (const i of data.inspections || []) {
        if (!TPL[i.templateId]) throw new Error('Sjekklista finnes ikke på telefonen. Oppdater innholdet først.');
        const ins = { ...i, status: 'draft', by: i.by || S.settings.by, answers: i.answers || {}, repeats: i.repeats || {}, createdAt: i.createdAt || Date.now(), updatedAt: Date.now() };
        S.ins[ins.id] = ins; await DB.put('inspections', clone(ins)); got.push(ins);
      }
      try { await hubFetch('DELETE', '/draft/' + x.id); } catch (e) { console.warn('Kunne ikke slette kladden i Hub', e); }
      S.hubDrafts = (S.hubDrafts || []).filter(y => y.id !== x.id);
    }
  } catch (e) { toast('Kunne ikke hente kladden: ' + (e.status ? hubErr(e) : e.message), 6000); }
  setHubDrafts(S.hubDrafts || []);
  anlCache = null; openCache = null; runCache = null; S.hdBusy = false;
  if (got.length === 1) openIns(got[0].id);
  else { render(); if (got.length) toast(`${got.length} kladder lagt under «Pågår»`); }
}
function showPhoto(id) {
  const src = URLS[id]; if (!src) return;
  const o = document.createElement('div'); o.className = 'pview'; o.setAttribute('role', 'dialog'); o.setAttribute('aria-label', 'Loggbokbilde');
  o.innerHTML = `<img src="${src}" alt="Loggbok"><button class="btn pview-x" aria-label="Lukk">Lukk</button>`;
  o.querySelector('img').addEventListener('click', e => e.target.classList.toggle('full'));
  o.querySelector('.pview-x').addEventListener('click', () => { o.remove(); document.body.classList.remove('noscroll'); });
  document.body.appendChild(o); document.body.classList.add('noscroll');
}

/* ---------- Sikkerhetskopi ---------- */
const blobToB64 = b => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = () => rej(r.error); r.readAsDataURL(b); });
async function exportBackup() {
  toast('Lager sikkerhetskopi…', 8000);
  await flushAll();
  const photos = [];
  for (const p of await DB.all('photos')) photos.push({ id: p.id, w: p.w, h: p.h, data: await blobToB64(p.blob) });
  const data = { app: 'oseberg-inspeksjon', version: 1, exportedAt: new Date().toISOString(), settings: { ...S.settings, trello: undefined, hub: undefined }, inspections: await DB.all('inspections'), hours: await DB.all('hours'), photos };
  const file = new File([JSON.stringify(data)], `inspeksjoner-sikkerhetskopi-${todayISO()}.json`, { type: 'application/json' });
  S.settings.lastBackup = todayISO(); saveSettings();
  S.ready_file = { file, title: 'Sikkerhetskopien er klar' };
  $('#toast').hidden = true; renderSheet();
}
$('#importpick').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    const data = JSON.parse(await f.text());
    if (data.app !== 'oseberg-inspeksjon') throw new Error('Filen er ikke en sikkerhetskopi fra denne appen.');
    let added = 0;
    if (data.settings && data.settings.notes) { S.settings.notes = { ...data.settings.notes, ...S.settings.notes }; saveSettings(); }
    for (const p of data.photos || []) {
      const bin = Uint8Array.from(atob(p.data), c => c.charCodeAt(0));
      await DB.put('photos', { id: p.id, w: p.w, h: p.h, blob: new Blob([bin], { type: 'image/jpeg' }) });
    }
    for (const i of data.inspections || []) {
      const mine = S.ins[i.id];
      if (!mine || (i.updatedAt || 0) > (mine.updatedAt || 0)) { S.ins[i.id] = i; await DB.put('inspections', i); added++; }
    }
    let addedH = 0;
    for (const h of data.hours || []) {
      const mine = S.hours[h.id];
      if (!mine || (h.updatedAt || 0) > (mine.updatedAt || 0)) { S.hours[h.id] = h; await DB.put('hours', h); addedH++; }
    }
    if (data.settings) {   // mottakerlister og bygge-posisjoner følger sikkerhetskopien, men skriver ikke over det som finnes
      S.settings.recip = { ...(data.settings.recip || {}), ...(S.settings.recip || {}) };
      S.settings.geo = { ...(data.settings.geo || {}), ...(S.settings.geo || {}) }; saveSettings();
    }
    render(); toast(`Gjenopprettet ${added} inspeksjoner` + (addedH ? ` og ${addedH} timeføringer` : ''));
  } catch (err) { toast('Kunne ikke gjenopprette: ' + err.message, 5000); }
});

/* ---------- Trello ---------- */
// Når Hub er satt opp går Trello-kall via Hub (nøkkel og token ligger der). Ellers brukes nøkkel og token fra Innstillinger.
const trelloCfg = () => { if (hubCfg()) return { hub: true }; const t = S.settings.trello || {}; return t.key && t.token ? t : null; };
async function tfetch(method, path, params = {}, body) {
  const cfg = trelloCfg(); if (!cfg) throw new Error('Ikke koblet til Trello');
  let r;
  if (cfg.hub) { const h = hubCfg(); r = await fetch(`${h.url}/trello/${path}?${new URLSearchParams(params)}`, { method, body, headers: { 'x-argus-code': h.code } }); }
  else r = await fetch(`https://api.trello.com/1/${path}?${new URLSearchParams({ ...params, key: cfg.key, token: cfg.token })}`, { method, body });
  if (!r.ok) { const e = new Error('Trello ' + r.status); e.status = r.status; e.body = (await r.text().catch(() => '')).slice(0, 160); throw e; }
  return r.json();
}
function trelloErr(e) {
  if (hubCfg()) {
    if (e.status === 401 && /kode/i.test(e.body || '')) return 'Hub avviste koden. Sjekk Hub-koden under Mer, Tilkobling.';
    if (e.status === 401) return 'Trello avviste token som ligger i Hub. Hent nytt token og oppdater secret TRELLO_TOKEN i Cloudflare.';
    if (e.status === 500 && /Trello er ikke/.test(e.body || '')) return 'Trello er ikke satt opp i Hub. Legg inn secrets TRELLO_KEY og TRELLO_TOKEN i Cloudflare.';
    if (e.status === 403) return 'Hub tillater ikke dette Trello-kallet. Er worker.js oppdatert?';
    if (e.status) return `Trello via Hub ga feil ${e.status}. ${e.body || ''}`;
    return navigator.onLine ? 'Fikk ikke kontakt med Hub. Sjekk adressen.' : 'Ingen nett. Handlingene sendes når du har dekning igjen.';
  }
  if (e.status === 401) return 'Trello avviste nøkkel eller token. Sjekk at begge er limt inn riktig, uten mellomrom.';
  if (e.status === 404) return 'Trello finner ikke tavlen Vaktmester. Har kontoen din tilgang?';
  if (e.status) return `Trello ga feil ${e.status}. ${e.body || ''}`;
  return navigator.onLine ? 'Fikk ikke kontakt med Trello. Sjekk at https://argus.osebergdrift.no er lagt til under Allowed origins for API-nøkkelen.' : 'Ingen nett. Handlingene sendes når du har dekning igjen.';
}
async function trelloMembers() {
  const t = S.settings.trello;
  if (t.members && Date.now() - (t.membersAt || 0) < 7 * 864e5) return t.members;
  t.members = await tfetch('GET', `boards/${TRELLO.board}/members`, { fields: 'fullName,username' });
  t.membersAt = Date.now(); saveSettings(); return t.members;
}
const nrm = s => String(s || '').trim().toLowerCase();
function findMember(list, who) {
  const w = nrm(who); if (!w) return null;
  return list.find(m => nrm(m.fullName) === w || nrm(m.username) === w) || list.find(m => nrm(m.fullName).split(' ')[0] === w) || null;
}
function cardDesc(ins, tpl, key, a, act) {
  const { sec, it, inst } = findItem(tpl, key);
  const val = Array.isArray(a.value) ? a.value.join(', ') : (a.value ?? '');
  const L = [];
  if ((act.text || '').includes('\n')) L.push(act.text.trim(), '');
  L.push(`**Sjekkliste:** ${tpl.name}`, `**Sted:** ${ins.site}`, `**Dato:** ${fmt(ins.date)}`);
  if (ins.anl && ANL[ins.anl]) L.push(`**Anlegg:** ${ANL[ins.anl].name}`); else if (ins.annet) L.push('**Anlegg:** Annet');
  if ((ins.where || '').trim()) L.push(`**Hvor:** ${ins.where.trim()}`);
  L.push(`**Punkt:** ${sec ? secLabel(sec, ins, inst) : ''}${it ? ' › ' + it.label : ''}`);
  if (val !== '') L.push(`**Svar:** ${val}`);
  if (a.note) L.push(`**Notat:** ${a.note}`);
  L.push(`**Prioritet:** ${act.prio || 'Lav'}`, `**Ansvarlig:** ${act.who || '-'}`, `**Utført av:** ${ins.by}`);
  return L.join('\n');
}
const saveIns = ins => { ins.updatedAt = Date.now(); scheduleSave(ins.id); return flush(ins.id); };
const PRIO_LABEL = { 'Høy': ['Prioritet høy', 'red'], 'Middels': ['Prioritet middels', 'orange'], 'Lav': ['Prioritet lav', 'yellow'] };
async function prioLabel(prio) {
  const def = PRIO_LABEL[prio || 'Lav']; if (!def) return null;
  const t = S.settings.trello; t.labels ||= {};
  if (t.labels[def[0]]) return t.labels[def[0]];
  const all = await tfetch('GET', `boards/${TRELLO.board}/labels`, { fields: 'name,color', limit: 100 });
  let l = all.find(x => (x.name || '').toLowerCase() === def[0].toLowerCase());
  if (!l) l = await tfetch('POST', 'labels', { name: def[0], color: def[1], idBoard: TRELLO.board });
  t.labels[def[0]] = l.id; saveSettings(); return l.id;
}
async function sendCard(ins, tpl, key, a, act, listId) {
  const members = await trelloMembers().catch(() => []);
  const lab = await prioLabel(act.prio).catch(e => { toast('Prioritetsetikett feilet: ' + trelloErr(e), 6000); return null; });
  const mem = findMember(members, act.who);
  const params = { idList: listId, name: (act.text || '').trim().split('\n')[0].slice(0, 150), desc: cardDesc(ins, tpl, key, a, act), pos: 'top' };
  if (act.due) params.due = new Date(parseISO(act.due).getTime() + 12 * 36e5).toISOString();
  if (mem) params.idMembers = mem.id;
  if (lab) params.idLabels = lab;
  let c;
  try { c = await tfetch('POST', 'cards', params); }
  catch (e) { if (!lab || e.status !== 400) throw e; S.settings.trello.labels = {}; saveSettings(); delete params.idLabels; c = await tfetch('POST', 'cards', params); }
  act.trello = { id: c.id, url: c.shortUrl || c.url, done: false, pics: 0 };
  await saveIns(ins);
}
// Handlingens egne bilder går til sitt kort. Punktbilder uten handling går til første handling på punktet, én gang.
function trelloPhotoIds(a, act) {
  const own = act.photos || [], acts = a.actions || [];
  return acts[0] && acts[0].id === act.id ? [...own, ...(a.photos || [])] : own;
}
function sentOf(a, act) {
  if (!Array.isArray(act.trello.sent)) act.trello.sent = (a.photos || []).slice(0, act.trello.pics || 0);   // eldre kort: punktbilder ble sendt i rekkefølge
  return act.trello.sent;
}
function photosPending(a, act) { if (!act.trello) return false; const s = sentOf(a, act); return trelloPhotoIds(a, act).some(p => !s.includes(p)); }
async function sendPhotos(ins, a, act) {
  const s = sentOf(a, act);
  for (const pid of trelloPhotoIds(a, act)) {
    if (s.includes(pid)) continue;
    const rec = await DB.get('photos', pid), n = s.length + 1;
    if (rec) { const f = new FormData(); f.append('file', rec.blob, `bilde-${n}.jpg`); f.append('name', `Bilde ${n}`); await tfetch('POST', `cards/${act.trello.id}/attachments`, {}, f); }
    s.push(pid); act.trello.pics = s.length; await saveIns(ins);
  }
}
function trelloPending() {
  let n = 0, empty = 0;
  for (const ins of Object.values(S.ins)) {
    if (ins.status !== 'complete') continue;
    for (const a of Object.values(ins.answers)) for (const act of a.actions || []) {
      if (!act.trello) { if ((act.text || '').trim()) n++; else empty++; }
      else if (!!act.done !== !!act.trello.done || photosPending(a, act)) n++;
    }
  }
  return { n, empty };
}
function trelloHomeLine() {
  const { n, empty } = trelloPending();
  if (!trelloCfg()) return Object.values(S.ins).some(i => i.status === 'complete') ? '<p class="muted small">Koble til Trello under Mer, Tilkobling for å sende handlingene automatisk.</p>' : '';
  if (!n && !empty) return '';
  return `${S.trErr && n ? `<p class="t-bad small">Siste forsøk feilet: ${esc(S.trErr)}</p>` : ''}<div class="tr-line"><span class="muted small">${n ? n + ' venter på sending til Trello' : ''}${empty ? (n ? ' · ' : '') + empty + ' uten tekst (sendes ikke)' : ''}</span>${n ? '<button class="link" data-act="tr-sync">Send nå</button>' : ''}</div>`;
}
const trTag = (act, sent) => act.trello && act.trello.id
  ? `<a class="tr-tag" href="${esc(act.trello.url)}" target="_blank" rel="noopener">${act.closedIn ? 'Lukket i ' + esc(act.closedIn) : 'I Trello'} ↗</a>`
  : (sent ? '<span class="tr-tag wait">Venter på Trello</span>' : '');
async function syncTrello(manual) {
  if (S.syncing) return;
  if (!trelloCfg()) { if (manual === true) toast('Legg inn API-nøkkel og token under Mer, Tilkobling først.'); return; }
  if (!navigator.onLine) { if (manual === true) toast('Ingen nett. Handlingene sendes når du har dekning igjen.'); return; }
  S.syncing = true; let sent = 0, upd = 0, err = null, closed = 0;
  try {
    const tracked = [];
    for (const ins of Object.values(S.ins)) for (const a of Object.values(ins.answers)) for (const act of a.actions || []) if (act.trello?.id && !act.done) tracked.push({ ins, act });
    if (tracked.length) {
      const cards = await tfetch('GET', `boards/${TRELLO.board}/cards/all`, { fields: 'closed,dueComplete,idList' });
      if (Array.isArray(cards)) {
        const byId = Object.fromEntries(cards.map(c => [c.id, c]));
        for (const { ins, act } of tracked) {
          let c = byId[act.trello.id];
          if (!c) { try { c = await tfetch('GET', `cards/${act.trello.id}`, { fields: 'closed,dueComplete,idList' }); } catch (e) { if (e.status !== 404) continue; c = null; } }
          if (!c || c.closed || c.dueComplete || c.idList === TRELLO.done) { act.done = true; act.upd = Date.now(); act.doneBy = 'Trello'; act.doneAt = todayISO(); act.closedIn = !c ? 'Trello (kortet er slettet)' : c.closed ? 'Trello (arkivert)' : c.idList === TRELLO.done ? 'Trello (Ferdig)' : 'Trello'; act.trello.done = true; closed++; await saveIns(ins); }
        }
      }
    }
    for (const ins of Object.values(S.ins)) {
      if (ins.status !== 'complete') continue;
      const tpl = TPL[ins.templateId]; if (!tpl) continue;
      for (const [key, a] of Object.entries(ins.answers)) for (const act of a.actions || []) {
        const listId = TRELLO.lists[listKey(ins, key)];
        if (!act.trello) { if (!listId || !(act.text || '').trim()) continue; await sendCard(ins, tpl, key, a, act, listId); sent++; }
        if (!act.trello) continue;
        if (photosPending(a, act)) await sendPhotos(ins, a, act);
        if (!!act.done !== !!act.trello.done) {
          if (act.due) await tfetch('PUT', `cards/${act.trello.id}`, { dueComplete: act.done ? 'true' : 'false' });
          act.trello.done = !!act.done; upd++; await saveIns(ins);
        }
      }
    }
  } catch (e) { err = e; }
  S.syncing = false;
  await flushAll();
  S.trErr = err ? (err.status || /fetch|load failed|network/i.test(err.message || '') ? trelloErr(err) : 'Feil i appen: ' + (err.message || err)) : null;
  if (err) { console.error(err); if (err.status || manual === true) toast(S.trErr, 8000); }
  else if (sent || closed) toast([sent ? `${sent} ${sent === 1 ? 'handling' : 'handlinger'} sendt til Trello` : '', closed ? `${closed} lukket i Trello` : ''].filter(Boolean).join(' · '));
  else if (manual === true) toast(upd ? 'Trello er oppdatert' : 'Ingen handlinger venter');
  if (S.view !== 'ins' && !S.moreSec) render();
}

/* ---------- Argus Hub (delt logg) ---------- */
const hubCfg = () => { const h = S.settings.hub || {}; return h.url && h.code ? { url: h.url.replace(/\/+$/, ''), code: h.code } : null; };
const hubErr = e => e && e.status === 401 ? 'Feil Hub-kode.' : e && e.status ? `Hub svarte med feil (${e.status}): ${e.message}` : 'Fikk ikke kontakt med Hub. Sjekk adressen og dekningen.';
async function hubFetch(method, path, body, raw) {
  const c = hubCfg(); if (!c) throw new Error('Hub er ikke satt opp');
  const r = await fetch(c.url + path, { method, headers: { 'x-argus-code': c.code, ...(body && !raw ? { 'content-type': 'application/json' } : {}) }, body: raw ? body : body ? JSON.stringify(body) : undefined });
  if (!r.ok) { let m = ''; try { m = (await r.json()).error; } catch (e) {} const e = new Error(m || String(r.status)); e.status = r.status; throw e; }
  return r.json();
}
const insSite = i => i.siteId || ANL[i.anl]?.site || SITES.find(s => s.tpls.includes(i.templateId))?.id || null;
const hubRec = i => ({ id: i.id, tpl: i.templateId, name: TPL[i.templateId]?.name || '', siteId: insSite(i), date: i.date, by: i.by || '', at: i.completedAt || i.updatedAt, flags: stats(i).flags || 0, nact: stats(i).actions || 0 });
/* ---------- Delte handlinger via Hub ----------
   Bare handlinger fra fullførte inspeksjoner deles. Kladder er lokale. «Utført» avgjøres av siste endring (upd). */
const persistActs = () => { try { localStorage.setItem('insp-acts', JSON.stringify({ items: S.hubActs })); } catch (e) {} };
const actAnl = (ins, key) => [...new Set(ANLEGG.filter(a => a.cov.some(c => covOf(c, ins) && covMatch(c, key, ins))).map(a => a.id).concat(ins.anl ? [ins.anl] : []))];
const actRec = (ins, key, act) => ({ id: act.id, iid: ins.id, key, text: act.text || '', due: act.due || '', who: act.who || '', prio: act.prio || 'Lav', done: !!act.done, doneAt: act.doneAt || '', doneBy: act.doneBy || '', closedIn: act.closedIn || '',
  tr: act.trello?.id ? { id: act.trello.id, url: act.trello.url || '' } : null, tpl: TPL[ins.templateId]?.name || '', tplId: ins.templateId, siteId: actSite(ins, key) || insSite(ins) || '', date: ins.date || '', by: ins.by || '', anl: actAnl(ins, key), upd: act.upd || 0 });
async function pushRemoteEdits() {
  for (const r of Object.values(S.hubActs)) if (r.dirty) { const { dirty, ...rec } = r; await hubFetch('PUT', '/act/' + r.id, rec); delete r.dirty; persistActs(); }
}
async function pullActs() {
  const r = await hubFetch('GET', '/actions'), next = {};
  for (const rec of r.items || []) { const mine = S.hubActs[rec.id]; next[rec.id] = mine && mine.dirty ? mine : rec; }
  S.hubActs = next; persistActs(); openCache = null;
  for (const rec of Object.values(next)) {
    const ins = S.ins[rec.iid], act = ins && ins.status === 'complete' ? ins.answers[rec.key]?.actions?.find(z => z.id === rec.id) : null;
    if (!act || !((rec.upd || 0) > (act.upd || 0)) || !!rec.done === !!act.done) continue;
    act.done = !!rec.done; act.doneAt = rec.doneAt || ''; act.doneBy = rec.doneBy || ''; act.upd = rec.upd;
    if (rec.closedIn) act.closedIn = rec.closedIn; else delete act.closedIn;
    act.hubSig = JSON.stringify(actRec(ins, rec.key, act)); await saveIns(ins);
  }
}
async function pushActs() {
  for (const ins of Object.values(S.ins)) {
    if (ins.status !== 'complete' || !TPL[ins.templateId]) continue; let dirty = false;
    for (const [key, a] of Object.entries(ins.answers)) for (const act of a.actions || []) {
      if (!(act.text || '').trim()) continue;
      const rec = actRec(ins, key, act), sig = JSON.stringify(rec);
      if (act.hubSig === sig) continue;
      await hubFetch('PUT', '/act/' + act.id, rec); act.hubSig = sig; dirty = true; S.hubActs[act.id] = rec;
    }
    if (dirty) await saveIns(ins);
  }
  persistActs(); openCache = null;
}
async function reapActs() {
  for (const r of Object.values(S.hubActs)) {
    const ins = S.ins[r.iid]; if (r.done || !ins || ins.status !== 'complete') continue;
    if ((ins.answers[r.key]?.actions || []).some(z => z.id === r.id)) continue;
    const rec = { ...r, done: true, closedIn: 'Fjernet', doneBy: S.settings.by || '', upd: Date.now() }; delete rec.dirty;
    await hubFetch('PUT', '/act/' + r.id, rec); S.hubActs[r.id] = rec;
  }
  persistActs(); openCache = null;
}
function hubCloseActs(ins) {
  if (!ins || ins.status !== 'complete' || !hubCfg() || !navigator.onLine) return;
  for (const [key, a] of Object.entries(ins.answers || {})) for (const act of a.actions || [])
    if (act.hubSig && !act.done) hubFetch('PUT', '/act/' + act.id, { ...actRec(ins, key, act), done: true, closedIn: 'Inspeksjonen er slettet', doneBy: S.settings.by || '', upd: Date.now() }).catch(() => {});
}
async function toggleRemoteAct(id, checked) {
  const r = S.hubActs[id]; if (!r) return;
  r.done = checked; r.doneBy = checked ? (S.settings.by || '') : ''; r.doneAt = checked ? todayISO() : ''; r.upd = Date.now(); r.dirty = true; openCache = null; persistActs();
  toast(checked ? 'Handlingen er merket som utført' : 'Handlingen er åpnet igjen'); setTimeout(render, 350);
  try { if (r.tr?.id && r.due && trelloCfg() && navigator.onLine) await tfetch('PUT', `cards/${r.tr.id}`, { dueComplete: checked ? 'true' : 'false' }); } catch (e) {}
  setTimeout(hubSync, 800);
}
/* Hvilke anlegg/kontroller en inspeksjon dekker. Sendes til Hub, slik at alle telefoner ser hva som er utført. */
function covKeys(i) {
  const out = [];
  for (const a of ANLEGG) a.cov.forEach((c, ci) => {
    if (!covOf(c, i)) return;
    if (covItems(c, i).some(x => answered(i.answers[x.key]) || (i.answers[x.key]?.actions || []).length)) out.push(a.id + '|' + ci);
  });
  return out;
}
const hubRecSync = i => { const fl = (i.date || '') >= FL_FROM ? flagKeys(i).slice(0, 60) : []; return { ...hubRec(i), ac: covKeys(i), ...(fl.length ? { fl } : {}) }; };
const hubRows = () => Object.values(S.hubMonths || {}).flatMap(m => m.rows || []);
async function hubSync(manual) {
  const c = hubCfg();
  if (!c) { if (manual === true) toast('Legg inn adresse og kode til Hub under Mer, Tilkobling først.'); return; }
  if (S.hubBusy && Date.now() - (S.hubBusyAt || 0) < 60000) return;
  if (!navigator.onLine) { if (manual === true) toast('Ingen nett. Oppdateres når du har dekning.'); return; }
  S.hubBusy = true; S.hubBusyAt = Date.now(); S.hubErrMsg = null;
  try {
    try { await loadContent(); } catch (e) { if (e.status === 404) S.hubErrMsg = 'Hub har ikke innhold ennå. En administrator må laste opp innholdsfilen.'; else throw e; }
    if (!TEMPLATES.length) { S.hubBusy = false; if (S.view !== 'ins') render(); return; }
    for (const i of Object.values(S.ins)) {
      if (i.status !== 'complete' || !TPL[i.templateId] || !i.date) continue;
      const rec = hubRecSync(i), sig = JSON.stringify(rec);
      if (i.hubSig === sig) continue;
      await hubFetch('PUT', '/log/' + i.id, rec);
      i.hubSig = sig; await saveIns(i);
    }
    const yms = recentMonths(13), cur = yms[0], now = Date.now();
    /* Sparer KV-kall i Hub (gratisgrense per døgn): nyeste måned høyst hvert 90. sekund, forrige måned hver 6. time,
       eldre måneder hver 24. time. «Oppdater nå» henter bare de to nyeste. Manglende måneder hentes én gang. */
    let rev = null; try { rev = (await hubFetch('GET', '/rev')).rev || null; } catch (e) { if (e.status === 401) throw e; }
    const idle = !!rev && rev === S.hubRev && manual !== true && !!S.hubMonths[cur] && S.view !== 'inbox';   // ingenting nytt i Hub siden sist
    if (idle) S.hubMonths[cur].at = now;
    const need = yms.filter((y, k) => !S.hubMonths[y] || (k === 0 && (rev ? !idle : (manual === true || now - S.hubMonths[y].at > 90e3))) || (k === 1 && (manual === true || now - S.hubMonths[y].at > 6 * 3600e3)) || (k > 1 && now - S.hubMonths[y].at > 24 * 3600e3));
    const got = await Promise.all(need.map(async y => { try { return [y, await hubFetch('GET', '/month/' + y)]; } catch (e) { if (y === cur || e.status === 401) throw e; return null; } }));
    try { await loadLinks(); } catch (e) { if (e.status === 401) throw e; }
    if (manual === true || S.view === 'inbox' || !S.inbox || (rev ? !idle : now - (S.inboxAt || 0) > 300e3)) {
      try { S.inbox = (await hubFetch('GET', '/inbox')).items || []; S.inboxAt = now; } catch (e) { if (e.status === 401) throw e; S.inbox = S.inbox || null; }
      try { setHubDrafts((await hubFetch('GET', '/drafts')).items || []); } catch (e) { if (e.status === 401) throw e; }   // 404: Hub uten kladd-støtte ennå
    }
    S.actsErr = null;
    const pullNow = manual === true || (rev ? !idle : now - (S.actsAt || 0) > 120e3) || Object.values(S.hubActs).some(r => r.dirty);
    try { await pushRemoteEdits(); if (pullNow) { await pullActs(); S.actsAt = now; } await pushActs(); await reapActs(); }
    catch (e) { if (e.status === 401) throw e; S.actsErr = e.status === 404 ? 'Hub mangler oppdatering. Handlinger deles ikke ennå.' : hubErr(e); console.warn('Delte handlinger', e); }
    for (const g of got) if (g) S.hubMonths[g[0]] = { rows: g[1].rows || [], at: Date.now() };
    for (const y of Object.keys(S.hubMonths)) if (!yms.includes(y)) delete S.hubMonths[y];
    try { localStorage.setItem('insp-hub', JSON.stringify({ months: S.hubMonths })); } catch (e) {}
    if (rev && !S.actsErr) { S.hubRev = rev; try { localStorage.setItem('insp-rev', rev); } catch (e) {} }
    if (manual === true) toast('Oppdatert fra Hub');
  } catch (e) { S.hubErrMsg = hubErr(e); console.error(e); if (manual === true) toast(S.hubErrMsg, 8000); }
  S.hubBusy = false;
  await flushAll();
  if (S.view !== 'ins') render();
  if (S.view === 'inbox') loadInboxPics();
}
async function loadContent() {
  if (!hubCfg() || !navigator.onLine || S.view === 'ins') return false;
  const r = await hubFetch('GET', '/content');
  if (!r.src) { const e = new Error('Tomt innhold'); e.status = 404; throw e; }
  if (r.at === S.contentAt && TEMPLATES.length) return false;
  applyContent(r.src); S.contentAt = r.at;
  try { localStorage.setItem('insp-content', JSON.stringify({ at: r.at, src: r.src })); } catch (e) {}
  return true;
}
async function gateConnect() {
  S.gateErr = null;
  if (!hubCfg()) { S.gateErr = 'Legg inn både adresse og kode.'; render(); return; }
  S.hubBusy = true; render();
  try { await hubFetch('GET', '/ping'); await loadContent(); if (!TEMPLATES.length) S.gateErr = 'Hub har ikke innhold ennå.'; }
  catch (e) { S.gateErr = e.status === 404 ? 'Hub har ikke innhold ennå. En administrator må laste opp innholdsfilen.' : hubErr(e); }
  S.hubBusy = false; render();
  if (TEMPLATES.length) { toast('Koblet til. Sjekklister og bygg er lastet.', 3500); hubSync(); syncTrello(); }
}
$('#contentpick').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    const src = await f.text();
    const c = new Function(src)();
    if (!c || !Array.isArray(c.TEMPLATES) || !Array.isArray(c.SITES) || !Array.isArray(c.ANLEGG) || !c.TRELLO) throw new Error('Ugyldig innholdsfil');
    if (!hubCfg()) throw new Error('Legg inn Hub-adresse og kode først.');
    await hubFetch('PUT', '/content', src, true);
    S.contentAt = null; S.gateErr = null; await loadContent(); render(); toast('Innholdet er lastet opp til Hub', 4000); hubSync();
  } catch (err) { toast(err.status === 403 ? 'Bare administrator kan laste opp innhold.' : err.status ? hubErr(err) : 'Kunne ikke laste opp: ' + (err.message || err), 7000); }
});
async function hubBlob(path) {
  const c = hubCfg(); const r = await fetch(c.url + path, { headers: { 'x-argus-code': c.code } });
  if (!r.ok) { const e = new Error(String(r.status)); e.status = r.status; throw e; }
  return r.blob();
}
const fmtWhen = t => new Date(t).toLocaleString('nb-NO', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const guessSite = it => {
  if (it.site && SITES.some(x => x.id === it.site)) return it.site;
  const norm = x => ' ' + String(x || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim() + ' ';
  const w = norm(it.where);
  const sc = SITES.map(x => ({ id: x.id, n: w.includes(norm(x.name)) ? 100 + x.name.length : (w.includes(norm(x.short)) || w.includes(norm(x.id))) ? 10 : 0 })).filter(x => x.n).sort((p, q) => q.n - p.n);
  return sc.length && (sc.length === 1 || sc[0].n > sc[1].n) ? sc[0].id : '';
};
const CAT_SHORT = { lokale: 'Eget lokale', fellesareal: 'Fellesareal', skade: 'Skade/hærverk', brikke: 'Adgangsbrikke' };
const ibHigh = it => it.cat === 'skade' || !!it.urgent;
const ibTitle = it => { const t = (it.text || '').replace(/\s+/g, ' ').trim(), p = CAT_SHORT[it.cat] ? CAT_SHORT[it.cat] + ': ' : ''; return p + (t.length > 70 ? t.slice(0, 67) + '…' : t); };
async function loadInboxPics() {
  let any = false;
  for (const it of S.inbox || []) {
    if (it.status !== 'ny') continue;
    for (let i = 0; i < (it.pics || 0); i++) {
      const k = it.id + ':' + i; if (S.inboxPics[k]) continue;
      try { S.inboxPics[k] = URL.createObjectURL(await hubBlob(`/inbox/${it.id}/pic/${i}`)); any = true; } catch (e) { S.inboxPics[k] = ''; }
    }
  }
  if (any && S.view === 'inbox') { const y = window.scrollY; render(); window.scrollTo(0, y); }
}
/* ---------- Del lenker og skjema ---------- */
/* sheet = lenke til regnearket bak et internt skjema. Mangler feltet helt (lagret før å10 / gammel worker), hentes det fra LINKS i innholdsfilen. */
const linksList = () => (S.links || LINKS_DEFAULT).map(l => l.sheet !== undefined ? l : { ...l, sheet: (LINKS_DEFAULT.find(x => x.id === l.id) || {}).sheet || '' });
async function loadLinks() {
  if (!hubCfg() || !navigator.onLine || S.linkEdit) return false;
  try {
    const r = await hubFetch('GET', '/links');
    if (r.at === S.linksAt && S.links) return false;
    S.links = r.links; S.linksAt = r.at;
    try { localStorage.setItem('insp-links', JSON.stringify({ at: r.at, links: r.links })); } catch (e) {}
    return true;
  } catch (e) { if (e.status === 404) return false; throw e; }
}
const lkFind = id => linksList().find(x => x.id === id);
async function lkCopy(id) {
  const l = lkFind(id); if (!l) return;
  try { await navigator.clipboard.writeText(l.url); toast('Lenken er kopiert'); }
  catch (e) { window.prompt('Kopier lenken', l.url); }
}
async function lkShare(id) {
  const l = lkFind(id); if (!l) return;
  if (navigator.share) { try { await navigator.share({ title: l.title, text: l.title, url: l.url }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  await lkCopy(id);
}
async function lkSave() {
  const d = (S.linkDraft || []).map(l => ({ ...l, title: (l.title || '').trim(), desc: (l.desc || '').trim(), url: (l.url || '').trim(), sheet: (l.sheet || '').trim() }));
  const bad = d.find(l => !/^https:\/\/\S+\.\S+/i.test(l.url) || (l.sheet && !/^https:\/\/\S+\.\S+/i.test(l.sheet)));
  if (bad) { toast('Lenken «' + (bad.title || 'uten navn') + '» må starte med https://', 5000); return; }
  if (d.some(l => !l.title)) { toast('Alle lenker må ha et navn.', 4000); return; }
  if (!hubCfg() || !navigator.onLine) { toast('Du må ha nett og Hub for å lagre lenkene.', 5000); return; }
  try {
    await hubFetch('PUT', '/links', { links: d });
    S.links = d; S.linksAt = Date.now(); try { localStorage.setItem('insp-links', JSON.stringify({ at: S.linksAt, links: d })); } catch (e) {}
    S.linkEdit = false; S.linkDraft = null; render(); toast('Lenkene er lagret', 3000);
  } catch (e) { toast(e.status === 403 ? 'Bare administrator kan endre lenker.' : e.status ? hubErr(e) : 'Kunne ikke lagre: ' + (e.message || e), 6000); }
}
function renderLinks() {
  if (S.linkEdit) return renderLinksEdit();
  const ls = linksList(), share = ls.filter(l => l.group !== 'intern'), intern = ls.filter(l => l.group === 'intern');
  let h = '';
  if (!ls.length) h += `<p class="empty">Ingen lenker er lagt inn ennå. Trykk «Rediger lenker» nederst.</p>`;
  if (share.length) h += `<section><h2 class="h2">Til deling</h2><p class="muted small">Vis QR-koden til leietakeren, eller del lenken rett fra telefonen.</p><div class="list">${share.map(l => `<div class="linkcard"><div class="lk-t">${esc(l.title)}</div>${l.desc ? `<div class="rc-sub">${esc(l.desc)}</div>` : ''}<div class="row-btns"><a class="btn primary" href="${esc(l.url)}" target="_blank" rel="noopener">Åpne</a><button class="btn" data-act="lk-qr" data-id="${esc(l.id)}">Vis QR</button><button class="btn" data-act="lk-share" data-id="${esc(l.id)}">Del</button></div></div>`).join('')}</div></section>`;
  if (intern.length) h += `<section><h2 class="h2">Interne skjema</h2><p class="muted small">Brukes bare internt.</p><div class="list">${intern.map(l => `<div class="linkcard"><div class="lk-t">${esc(l.title)}</div>${l.desc ? `<div class="rc-sub">${esc(l.desc)}</div>` : ''}<div class="row-btns"><a class="btn primary" href="${esc(l.url)}" target="_blank" rel="noopener">Åpne skjema</a>${l.sheet ? `<a class="btn" href="${esc(l.sheet)}" target="_blank" rel="noopener">Åpne regneark</a>` : `<button class="btn" data-act="lk-copy" data-id="${esc(l.id)}">Kopier lenke</button>`}</div></div>`).join('')}</div></section>`;
  h += `<button class="btn" data-act="lk-edit">Rediger lenker</button>`;
  const q = S.linkQr && lkFind(S.linkQr);
  if (q) { let svg; try { svg = QR.svg(q.url); } catch (e) { svg = '<p class="empty">Kunne ikke lage QR-kode.</p>'; }
    h += `<div class="qr-ov" role="dialog" aria-modal="true" aria-label="QR-kode"><div class="qr-card"><div class="lk-t">${esc(q.title)}</div><div class="qr-img">${svg}</div><div class="muted small qr-url">${esc(q.url.length > 70 ? q.url.slice(0, 67) + '…' : q.url)}</div><div class="row-btns"><button class="btn" data-act="lk-share" data-id="${esc(q.id)}">Del</button><button class="btn primary" data-act="lk-qr-close">Lukk</button></div></div></div>`; }
  return h;
}
function renderLinksEdit() {
  const d = S.linkDraft || [];
  let h = `<p class="muted small">Bare administrator kan lagre. Lenker må starte med https://.</p><div class="list">`;
  h += d.map((l, i) => `<div class="linkcard"><label class="fld"><span>Navn</span><input data-lk="title" data-id="${esc(l.id)}" value="${esc(l.title)}"></label>
    <label class="fld"><span>Beskrivelse (valgfri)</span><input data-lk="desc" data-id="${esc(l.id)}" value="${esc(l.desc)}"></label>
    <label class="fld"><span>Lenke</span><input data-lk="url" data-id="${esc(l.id)}" inputmode="url" autocapitalize="off" autocomplete="off" spellcheck="false" value="${esc(l.url)}"></label>
    <label class="fld"><span>Regneark bak skjemaet (valgfri, for interne)</span><input data-lk="sheet" data-id="${esc(l.id)}" inputmode="url" autocapitalize="off" autocomplete="off" spellcheck="false" value="${esc(l.sheet || '')}"></label>
    <label class="fld"><span>Hvor vises den</span><select data-lk="group" data-id="${esc(l.id)}"><option value="share"${l.group !== 'intern' ? ' selected' : ''}>Til deling (Åpne, QR, Del)</option><option value="intern"${l.group === 'intern' ? ' selected' : ''}>Intern (Åpne skjema)</option></select></label>
    <div class="row-btns"><button class="btn" data-act="lk-up" data-id="${esc(l.id)}"${i === 0 ? ' disabled' : ''} aria-label="Flytt opp">↑</button><button class="btn" data-act="lk-down" data-id="${esc(l.id)}"${i === d.length - 1 ? ' disabled' : ''} aria-label="Flytt ned">↓</button><button class="btn" data-act="lk-del" data-id="${esc(l.id)}">Slett</button></div></div>`).join('');
  h += `</div><button class="btn" data-act="lk-add">+ Legg til lenke</button><div class="row-btns"><button class="btn" data-act="lk-cancel">Avbryt</button><button class="btn primary" data-act="lk-save">Lagre</button></div>`;
  return h;
}

function renderInbox() {
  const all = S.inbox || [], ny = all.filter(x => x.status === 'ny'), done = all.filter(x => x.status !== 'ny').slice(0, 10);
  let h = '';
  if (!ny.length) h += '<p class="empty">Ingen nye innmeldinger.</p>';
  h += ny.map(it => {
    const ed = S.ibEdit[it.id] || {}, site = ed.site ?? guessSite(it);
    return `<section class="panel ib"><div class="ib-top"><strong>${esc(it.name)}</strong> <a href="tel:${esc(it.phone.replace(/[^\d+]/g, ''))}">${esc(it.phone)}</a><span class="muted small">${esc(fmtWhen(it.at))}</span></div>
      ${it.cat ? `<p class="ib-tags"><span class="ib-cat${it.cat === 'skade' ? ' hi' : ''}">${esc(CAT_SHORT[it.cat] || it.cat)}</span>${it.urgent ? '<span class="ib-cat hi">Haster</span>' : ''}</p>` : ''}
      ${it.where ? `<p class="muted small ib-where">${it.cat ? 'Hvor/lokale' : 'Oppgitt bygg/leietaker'}: <strong>${esc(it.where)}</strong></p>` : ''}
      <p class="ib-text">${esc(it.text)}</p>
      ${it.pics ? `<div class="ib-pics">${Array.from({ length: it.pics }, (_, i) => S.inboxPics[it.id + ':' + i] ? `<img src="${S.inboxPics[it.id + ':' + i]}" alt="Bilde ${i + 1} fra innmeldingen">` : '<span class="muted small">Laster bilde …</span>').join('')}</div>` : ''}
      <label class="fld"><span>Bygg</span><select class="inp" data-ib="site" data-id="${it.id}"><option value="">Velg bygg</option>${SITES.map(x => `<option value="${x.id}"${x.id === site ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>
      <label class="fld"><span>Tittel på kortet i Trello</span><input class="inp" data-ib="title" data-id="${it.id}" value="${esc(ed.title ?? ibTitle(it))}"></label>
      <div class="row-btns"><button class="btn primary" data-act="ib-ok" data-id="${it.id}">Godkjenn til Trello</button><button class="btn" data-act="ib-no" data-id="${it.id}">Avvis</button></div></section>`;
  }).join('');
  if (done.length) h += `<section><h2 class="h2">Behandlet</h2><div class="list">${done.map(x => `<div class="mrow"><span class="rc-title">${esc(ibTitle(x))}</span><span class="rc-sub">${esc(fmtWhen(x.handledAt || x.at))} · ${x.status === 'godkjent' ? 'Godkjent' + (x.by ? ' av ' + esc(x.by) : '') : 'Avvist'}${x.card ? ` · <a href="${esc(x.card)}" target="_blank" rel="noopener">Åpne kort ↗</a>` : ''}</span></div>`).join('')}</div></section>`;
  return h;
}
async function extLabel() {
  const t = S.settings.trello; t.labels ||= {};
  if (t.labels['Ekstern melding']) return t.labels['Ekstern melding'];
  const all = await tfetch('GET', `boards/${TRELLO.board}/labels`, { fields: 'name,color', limit: 100 });
  let l = all.find(x => (x.name || '').toLowerCase() === 'ekstern melding');
  if (!l) l = await tfetch('POST', 'labels', { name: 'Ekstern melding', color: 'blue', idBoard: TRELLO.board });
  t.labels['Ekstern melding'] = l.id; saveSettings(); return l.id;
}
async function ibApprove(id, btn) {
  const it = (S.inbox || []).find(x => x.id === id); if (!it || S.ibBusy) return;
  const ed = S.ibEdit[id] ||= {}, siteId = ed.site ?? guessSite(it), site = SITES.find(x => x.id === siteId);
  if (!site) { toast('Velg bygg først.'); return; }
  const listId = TRELLO.lists[site.tl]; if (!listId) { toast('Fant ikke Trello-listen for bygget.'); return; }
  if (!navigator.onLine) { toast('Du må ha nett for å godkjenne.'); return; }
  S.ibBusy = true; if (btn) { btn.disabled = true; btn.textContent = 'Sender …'; }
  try {
    if (!ed.cardId) {
      const lab = await extLabel().catch(() => null);
      const desc = `**Ekstern melding** (${fmtWhen(it.at)})\n**Fra:** ${it.name}, ${it.phone}\n**Bygg:** ${site.name}${it.cat ? '\n**Kategori:** ' + (CAT_SHORT[it.cat] || it.cat) + (it.urgent ? ' (haster)' : '') : ''}${it.where ? '\n**Oppgitt av avsender:** ' + it.where : ''}\n\n${it.text}`;
      const hi = ibHigh(it) ? await prioLabel('Høy').catch(() => null) : null;
      const params = { idList: listId, name: (ed.title ?? ibTitle(it)).trim() || ibTitle(it), desc, pos: 'top' }; const labs = [lab, hi].filter(Boolean); if (labs.length) params.idLabels = labs.join(',');
      const c = await tfetch('POST', 'cards', params); ed.cardId = c.id; ed.cardUrl = c.shortUrl || c.url || ''; ed.pics = 0;
    }
    for (let i = ed.pics || 0; i < (it.pics || 0); i++) {
      const blob = await hubBlob(`/inbox/${id}/pic/${i}`); const f = new FormData(); f.append('file', blob, `bilde-${i + 1}.jpg`); f.append('name', `Bilde ${i + 1}`);
      await tfetch('POST', `cards/${ed.cardId}/attachments`, {}, f); ed.pics = i + 1;
    }
    await hubFetch('PUT', `/inbox/${id}/status`, { status: 'godkjent', card: ed.cardUrl });
    it.status = 'godkjent'; it.card = ed.cardUrl; it.by = S.settings.by; it.handledAt = Date.now(); delete S.ibEdit[id];
    toast('Sendt til Trello', 3000);
  } catch (e) { toast(e.status ? trelloErr(e) : 'Kunne ikke godkjenne: ' + (e.message || e), 7000); }
  S.ibBusy = false; render();
}
async function ibReject(id) {
  const it = (S.inbox || []).find(x => x.id === id); if (!it) return;
  try { await hubFetch('PUT', `/inbox/${id}/status`, { status: 'avvist' }); it.status = 'avvist'; it.by = S.settings.by; it.handledAt = Date.now(); toast('Avvist', 2500); }
  catch (e) { toast(hubErr(e), 6000); }
  render();
}
function recentMonths(n) {
  let [y, m] = todayISO().slice(0, 7).split('-').map(Number); const out = [];
  for (let k = 0; k < n; k++) { out.push(`${y}-${String(m).padStart(2, '0')}`); if (--m < 1) { m = 12; y--; } }
  return out;
}
const RECENT_N = 10;
function recentRows(siteId) {
  const byId = {};
  for (const mo of Object.values(S.hubMonths || {})) for (const r of mo.rows || []) byId[r.id] = r;
  for (const i of Object.values(S.ins)) if (i.status === 'complete' && TPL[i.templateId] && i.date) byId[i.id] = hubRec(i);
  return Object.values(byId).filter(r => r.tpl !== 'avvik' && (!siteId || r.siteId === siteId)).sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.at || 0) - (a.at || 0)).slice(0, RECENT_N);
}
function actsStatus() {
  const c = hubCfg(); if (!c) return '';
  let drafts = 0, unsent = 0, shared = 0;
  for (const i of Object.values(S.ins)) if (TPL[i.templateId]) for (const a of Object.values(i.answers)) for (const act of a.actions || []) {
    if (act.done || !(act.text || '').trim()) continue;
    if (i.status !== 'complete') drafts++; else if (!act.hubSig) unsent++; else shared++;
  }
  const remote = Object.values(S.hubActs || {}).filter(r => !r.done).length;
  if (S.actsErr) return `<p class="t-bad small">Delte handlinger: ${esc(S.actsErr)}</p>`;
  const parts = [`${remote} åpne i Hub`, drafts ? `${drafts} i kladder (deles ikke)` : '', unsent ? `${unsent} venter på sending` : ''].filter(Boolean);
  return `<p class="muted small">Delte handlinger: ${parts.join(' · ')}</p>`;
}
function recentHtml(siteId) {
  const rows = recentRows(siteId), c = hubCfg(), mo = S.hubMonths && S.hubMonths[recentMonths(1)[0]];
  const fresh = mo ? new Date(mo.at).toLocaleTimeString('nb-NO', { hour: '2-digit', minute: '2-digit' }) : null;
  let h = `<section><h2 class="h2">Siste inspeksjoner</h2>`;
  h += rows.length ? `<div class="list">${rows.map(r => `<button class="mrow" data-act="recent-pdf" data-id="${esc(r.id)}"><span class="rc-title">${esc(r.name)}</span><span class="rc-sub">${siteId ? '' : esc(SITES.find(s => s.id === r.siteId)?.short || '') + ' · '}${fmt(r.date)}${r.by ? ' · ' + esc(r.by) : ''}${r.flags ? ` · <b class="t-bad">${r.flags} avvik</b>` : ''}</span><span class="pdf-tag" aria-hidden="true">PDF</span><span class="sr">Åpne PDF-rapport</span></button>`).join('')}</div>` : '<p class="empty">Ingen fullførte inspeksjoner ennå.</p>';
  h += actsStatus();
  h += c ? `<div class="tr-line"><span class="${S.hubErrMsg ? 't-bad ' : 'muted '}small">${S.hubErrMsg ? esc(S.hubErrMsg) : fresh ? 'Oppdatert kl. ' + fresh : 'Ikke hentet ennå'}</span><button class="link" data-act="hub-sync">${S.hubBusy ? 'Oppdaterer…' : 'Oppdater nå'}</button></div>`
    : '<p class="muted small">Koble til Argus Hub under Mer, Tilkobling for å se det alle har gjort.</p>';
  return h + '</section>';
}

async function hubBlob(path) {
  const c = hubCfg(); if (!c) throw new Error('Hub er ikke satt opp');
  const r = await fetch(c.url + path, { headers: { 'x-argus-code': c.code } });
  if (!r.ok) { const e = new Error(String(r.status)); e.status = r.status; throw e; }
  return r.blob();
}
async function openRecentPdf(id) {
  if (S.busy) return;
  const ins = S.ins[id];
  let rec = null; for (const mo of Object.values(S.hubMonths || {})) for (const r of mo.rows || []) if (r.id === id) rec = r;
  S.busy = true; toast('Henter PDF…', 8000);
  try {
    let blob, name;
    if (ins && ins.status === 'complete' && TPL[ins.templateId]) {
      // Samme PDF uansett hvor man trykker («Siste inspeksjoner» og «Fullførte»): bygges på nytt fra lokale data og lastes opp til Hub
      await flushAll();
      blob = await buildReport(ins); name = pdfName(ins);
      if (hubCfg() && navigator.onLine) hubFetch('PUT', `/pdf/${ins.id}?name=${encodeURIComponent(name)}`, blob, true).then(() => { ins.hubPdf = true; return saveIns(ins); }).catch(e => console.warn('Hub PDF', e));
    }
    else {
      if (!hubCfg()) throw new Error('Koble til Hub under Mer, Tilkobling for å åpne PDF fra andre.');
      if (!navigator.onLine) throw new Error('Du må ha nett for å hente denne PDF-en.');
      blob = await hubBlob('/pdf/' + encodeURIComponent(id));
      name = `${rec ? rec.name + ' ' + fmt(rec.date) : 'Rapport'}.pdf`.replace(/[\\/:*?"<>|]/g, '');
    }
    S.ready_file = { file: new File([blob], name, { type: 'application/pdf' }), title: 'PDF-rapporten er klar', canOpen: true };
    $('#toast').hidden = true;
  } catch (e) {
    toast(e && e.status === 404 ? 'Fant ingen PDF i Hub for denne inspeksjonen. Den ble kanskje fullført uten nett.' : e && e.status ? hubErr(e) : (e && e.message || 'Kunne ikke hente PDF') , 6000);
  }
  S.busy = false; render();
}

/* ---------- Oppstart ---------- */
(async () => {
  render();
  try {
    await DB.open();
    for (const i of await DB.all('inspections')) S.ins[i.id] = i;
    for (const h of await DB.all('hours')) S.hours[h.id] = h;
    S.ready = true;
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  } catch (e) {
    S.error = 'Lagringen på enheten er ikke tilgjengelig. Privat nettlesing blokkerer den; åpne appen fra hjemskjermen.';
  }
  render();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    const had = !!navigator.serviceWorker.controller; let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (had && !reloaded && S.view !== 'ins') { reloaded = true; location.reload(); } });
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(r => r.update()).catch(() => {});
  }
  syncTrello(); hubSync();
  window.addEventListener('online', () => { syncTrello(); hubSync(); });
  let hubLast = Date.now();
  document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - hubLast > 60000) { hubLast = Date.now(); syncTrello(); hubSync(); } });
})();
