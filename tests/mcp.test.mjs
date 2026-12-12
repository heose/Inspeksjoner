// Connector for Claude: /mcp/<MCP_KEY> i Hub (ekte worker.js med KV i minnet). Kjør: node tests/mcp.test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-'));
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
let n = 0;
const rpc = async (method, params, key = KEY, id = ++n) => {
  const r = await worker.fetch(new Request('https://hub.test/mcp/' + key, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }) }), ENV);
  let j = null; try { j = await r.json(); } catch (e) {}
  return { status: r.status, j };
};
const call = (method, p, body) => worker.fetch(new Request('https://hub.test' + p, { method, headers: { 'x-argus-code': ENV.CODE, 'content-type': 'application/json' }, body }), ENV);

const src = fs.readFileSync(path.join(root, 'tests/dummy-innhold.js'), 'utf8');
await call('PUT', '/content', src);
await call('PUT', '/log/x1', JSON.stringify({ id: 'x1', tpl: 'uke_a', date: '2026-12-01', name: 'Ukentlig', flags: 0, nact: 0 }));

check('feil nøkkel gir 404', (await rpc('initialize', {}, 'feil-nokkel-abcdefghijklmnopqrstu')).status === 404);
check('kort nøkkel i miljøet avvises', (await worker.fetch(new Request('https://hub.test/mcp/kort', { method: 'POST', body: '{}' }), { ...ENV, MCP_KEY: 'kort' })).status === 404);
check('x-argus-code gir ikke tilgang til /mcp uten nøkkel', (await call('POST', '/mcp', '{}')).status === 404);
kv.delete('fail:ukjent'); kv.delete('mcpfail:ukjent');
for (const p of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp/' + KEY, '/.well-known/oauth-authorization-server']) {
  const r = await worker.fetch(new Request('https://hub.test' + p), ENV);
  check('oppslag ' + p.split('/')[2] + ' gir 404 uten kode', r.status === 404 && !r.headers.get('www-authenticate'));
}
check('oppslagene teller ikke som feil', !kv.has('fail:ukjent') && !kv.has('mcpfail:ukjent'));
kv.delete('mcpfail:ukjent');
for (let i = 0; i < 10; i++) await rpc('ping', {}, 'feil-nokkel-abcdefghijklmnopqrstu');
check('10 feil nøkler sperrer /mcp', (await rpc('ping', {})).status === 429);
check('men sperrer ikke appen', (await call('GET', '/ping')).status === 200);
kv.delete('mcpfail:ukjent');

const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
check('initialize', init.status === 200 && init.j.result.serverInfo.name === 'argus-hub' && init.j.result.capabilities.tools);
const note = await worker.fetch(new Request('https://hub.test/mcp/' + KEY, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) }), ENV);
check('varsel gir 202', note.status === 202);
check('GET gir 405', (await worker.fetch(new Request('https://hub.test/mcp/' + KEY), ENV)).status === 405);
const tl = await rpc('tools/list');
check('fire verktøy', tl.j.result.tools.map(t => t.name).join() === 'hent_innhold,list_kladder,hent_maned,send_kladd');

const inn = await rpc('tools/call', { name: 'hent_innhold', arguments: {} });
const C = new Function(inn.j.result.structuredContent.src)();
check('hent_innhold gir innholdsfila', C.TEMPLATES.some(t => t.id === 'uke_a'));
const mnd = await rpc('tools/call', { name: 'hent_maned', arguments: { ym: '2026-12' } });
check('hent_maned', mnd.j.result.structuredContent.rows[0].tpl === 'uke_a');

const jpg = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';
const ins = { id: 'cl123abc', templateId: 'uke_a', site: 'Testbygg A', date: '2026-12-10', by: 'Henrik', status: 'draft', answers: { 'runde.lys': { value: 'Ok' }, 'runde.trykk': { value: '7.2' } }, note: 'Tolket fra bilde.', photos: ['p1'] };
const kladd = { app: 'oseberg-inspeksjon', version: 1, group: 'g1', inspections: [ins], photos: [{ id: 'p1', w: 1, h: 1, data: jpg }] };
const s1 = await rpc('tools/call', { name: 'send_kladd', arguments: { id: 'cl123abc', kladd } });
check('send_kladd lagrer', s1.j.result.structuredContent.ok === true && !s1.j.result.isError, JSON.stringify(s1.j));
const png = await rpc('tools/call', { name: 'send_kladd', arguments: { id: 'cl999abc', kladd: { ...kladd, inspections: [{ ...ins, id: 'cl999abc' }], photos: [{ id: 'p1', data: 'iVBORw0KGgo=' }] } } });
check('PNG avvises med isError', png.j.result.isError === true);
const wrong = await rpc('tools/call', { name: 'send_kladd', arguments: { id: 'annen123', kladd } });
check('id må stemme', wrong.j.result.isError === true);

const ls = await rpc('tools/call', { name: 'list_kladder', arguments: {} });
check('list_kladder viser kladden', ls.j.result.structuredContent.items.length === 1 && ls.j.result.structuredContent.items[0].user === 'claude');
const g = await call('GET', '/draft/cl123abc');
check('appen henter samme kladd', (await g.json()).inspections[0].answers['runde.trykk'].value === '7.2');
const dr = await call('GET', '/drafts');
check('GET /drafts uendret', (await dr.json()).items[0].id === 'cl123abc');
check('ukjent verktøy', (await rpc('tools/call', { name: 'slett_alt', arguments: {} })).j.error.code === -32602);

fs.rmSync(tmp, { recursive: true, force: true });
console.log(fails ? `\n${fails} feil` : '\nAlle tester grønne');
process.exit(fails ? 1 : 0);
