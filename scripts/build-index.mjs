// Validates every listing and builds catalog/index.json and catalog/packages/*.zip.
//   node scripts/build-index.mjs           build (serial goes up only when something changed)
//   node scripts/build-index.mjs --check   validate and confirm the committed index and packages are current (CI)
//   node scripts/build-index.mjs --validate  validate listings and packages only; the index may be behind (CI on pull
//                                         requests and main: the Publish catalog workflow rebuilds and signs it)
//   add --download to also fetch external release assets and check their size and SHA-256
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {pngSize, sha256, zip} from './lib.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse(fs.readFileSync(path.join(root, 'catalog.config.json'), 'utf8'));
const RAW = config.rawBase;          // https://raw.githubusercontent.com/<owner>/<repo>/main/
const TREE = config.treeBase;        // https://github.com/<owner>/<repo>/tree/main/
const check = process.argv.includes('--check'), validateOnly = process.argv.includes('--validate'), download = process.argv.includes('--download');
const errors = [];
const fail = (where, message) => errors.push(`${where}: ${message}`);
const read = file => fs.readFileSync(path.join(root, file));
const json = file => JSON.parse(read(file).toString('utf8'));
const NAME = /^[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$/;
const RESERVED = /^(sylvana-|mcp-|skill-|composio$|image-generation$|chrome-devtools$)/;
const SCRIPT = /\.(ps1|psm1|bat|cmd|exe|dll|sh|bash|py|js|mjs|cjs|vbs|msi)$/i;
const ALLOWED = ['raw.githubusercontent.com', 'github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com'];
const https = (url, hosts) => { try { const u = new URL(url); return u.protocol === 'https:' && !u.username && !u.port && (!hosts || hosts.includes(u.hostname)); } catch { return false; } };

function listing(where, l) {
  for (const key of ['title', 'summary', 'license', 'reviewed']) if (typeof l[key] !== 'string' || !l[key].trim()) fail(where, `listing.${key} is required`);
  if ((l.summary ?? '').length > 120) fail(where, 'summary must be 120 characters or fewer');
  if ((l.description ?? '').length > 4000) fail(where, 'description must be 4,000 characters or fewer');
  if (!l.publisher?.name) fail(where, 'listing.publisher.name is required');
  if (!Array.isArray(l.categories) || !l.categories.length) fail(where, 'at least one category is required');
  const a = l.access ?? {};
  if (!Array.isArray(a.servers) || !a.servers.length) fail(where, 'access.servers must name every server host');
  for (const s of a.servers ?? []) if (!s.host || !['none', 'oauth', 'api-key'].includes(s.auth)) fail(where, `server ${s.host ?? '?'} needs host and auth (none, oauth or api-key)`);
  if (l.minAppVersion !== undefined && !/^\d+\.\d+\.\d+$/.test(l.minAppVersion)) fail(where, 'minAppVersion must look like 0.46.106');
  if (l.probe !== undefined && (typeof l.probe?.server !== 'string' || typeof l.probe?.tool !== 'string' || typeof l.probe?.expect !== 'string' || !l.probe.expect)) fail(where, 'probe needs server, tool and expect (see scripts/probe.mjs)');
  if (!['eligible', 'not-eligible'].includes(a.zdr?.status)) fail(where, 'access.zdr.status must be eligible or not-eligible');
  if (a.zdr?.status === 'eligible' && !https(a.zdr.evidence ?? '')) fail(where, 'a ZDR-safe listing needs an https evidence link');
}
// Plugins that define their own API tools (Sylvana 0.46.104+): server extensions com.sylvana.api. Sylvana's
// own check (connector_consent/inspection/api_tools.rs) is the authority; this catches mistakes before signing
// and returns what the index discloses: every tool, and which can delete data (DELETE or destructive).
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const AUTH = {none: 'none', apiKey: 'api-key'};
function apiTools(where, id, s, servers) {
  const api = s.extensions?.['com.sylvana']?.api;
  if (!api) return [];
  const auth = s.extensions?.['com.openai']?.auth?.type, listed = servers.find(x => x.host === new URL(s.url).hostname);
  if (!AUTH[auth]) fail(where, `server ${id}: API tools need auth type none or apiKey`);
  else if (listed && listed.auth !== AUTH[auth]) fail(where, `server ${id}: access.servers auth for ${listed.host} must be ${AUTH[auth]}`);
  if (Object.keys(api).some(k => !['check', 'search', 'tools'].includes(k))) fail(where, `server ${id}: com.sylvana.api may only have check, search and tools`);
  const tools = Array.isArray(api.tools) ? api.tools : [];
  // Which tool answers an agent's web_search (0.46.106+), its query argument and the fields of its reply.
  if (api.search !== undefined) {
    const q = api.search, tool = tools.find(t => t?.name === q?.tool), {properties = {}, required = []} = tool?.inputSchema ?? {};
    if (!tool || !['GET', 'POST'].includes(tool.method) || !q.query || properties[q.query]?.type !== 'string' || required.some(r => r !== q.query) || !q.results
      || Object.keys(q).some(k => !['tool', 'query', 'results', 'answer'].includes(k))) fail(where, `server ${id}: search must name a GET or POST tool, its only required argument, and the results field`);
  }
  if (!tools.length || tools.length > 200) fail(where, `server ${id}: com.sylvana.api.tools must list 1 to 200 tools`);
  const names = new Set(), path = p => typeof p === 'string' && p.startsWith('/') && !/:\/\/|\.\.|[?#\s\\]/.test(p);
  if (api.check !== undefined && (!path(api.check) || api.check.includes('{'))) fail(where, `server ${id}: check must be a plain path`);
  return tools.map(t => {
    const name = t?.name;
    if (typeof name !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(name) || names.has(name)) fail(where, `server ${id}: tool names must be unique snake_case`);
    names.add(name);
    if (!METHODS.includes(t?.method)) fail(where, `server ${id}: tool ${name} method must be one of ${METHODS.join(', ')}`);
    if (!path(t?.path)) fail(where, `server ${id}: tool ${name} path must start with / and stay on the server`);
    if (typeof t?.description !== 'string' || !t.description.trim()) fail(where, `server ${id}: tool ${name} needs a description`);
    if (t?.destructive !== undefined && (typeof t.destructive !== 'boolean' || t.method === 'GET')) fail(where, `server ${id}: tool ${name} destructive must be true or false, and not on GET`);
    return {server: id, name, method: t?.method, deletes: t?.method === 'DELETE' || t?.destructive === true, uploads: t?.upload !== undefined};
  });
}
function servers(where, mcp, l) {
  const listed = l.access?.servers ?? [], hosts = listed.map(s => s.host), tools = [];
  for (const [id, s] of Object.entries(mcp?.mcpServers ?? {})) {
    for (const h of s.extensions?.['com.openai']?.auth?.secretPath?.hosts ?? []) if (!hosts.includes(h)) fail(where, `server ${id}: secretPath host ${h} is not in access.servers`);
    if (!https(s.url ?? '')) fail(where, `server ${id} must use https`);
    else if (!hosts.includes(new URL(s.url).hostname)) fail(where, `server ${id} host ${new URL(s.url).hostname} is not in access.servers`);
    else {
      // Sylvana shows a plugin whose servers are all "none" as Active with no Sign in button (0.46.105), so the
      // listing's auth must agree with the sign-in the package declares.
      const host = new URL(s.url).hostname, want = {oauth: 'oauth', apiKey: 'api-key'}[s.extensions?.['com.openai']?.auth?.type];
      const said = listed.find(x => x.host === host)?.auth;
      if (want && said !== want) fail(where, `server ${id}: access.servers auth for ${host} must be ${want}, as the package signs in that way`);
      tools.push(...apiTools(where, id, s, listed));
    }
  }
  if (l.access?.apiTools !== undefined) fail(where, 'access.apiTools is written by the build; leave it out of listing.json');
  return tools;
}
function files(dir, base = dir) {
  return fs.readdirSync(dir, {withFileTypes: true}).flatMap(e => e.isDirectory() ? files(path.join(dir, e.name), base) : [path.relative(base, path.join(dir, e.name)).split(path.sep).join('/')]);
}

const entries = [], packages = {};
const seen = new Set();
for (const name of fs.existsSync(path.join(root, 'plugins')) ? fs.readdirSync(path.join(root, 'plugins')).sort() : []) {
  const where = `plugins/${name}`, dir = path.join(root, where);
  if (!NAME.test(name) || RESERVED.test(name)) { fail(where, 'name is not allowed'); continue; }
  seen.add(name);
  const manifest = json(`${where}/plugin.json`), l = json(`${where}/listing.json`);
  const mcp = fs.existsSync(path.join(dir, 'mcp.json')) ? json(`${where}/mcp.json`) : null;
  if (manifest.name !== name) fail(where, 'plugin.json name must match the folder');
  if (!/^\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$/.test(manifest.version ?? '')) fail(where, 'plugin.json version must be semantic (1.2.3)');
  if (!mcp) fail(where, 'mcp.json is required (skill-only packages belong in Skills)');
  listing(where, l);
  const tools = servers(where, mcp, l);
  const all = files(dir).filter(f => f !== 'listing.json' && f !== 'logo.png' && f !== 'README.md');
  const scripts = all.filter(f => SCRIPT.test(f));
  if (scripts.length && l.access?.scripts !== true) fail(where, `contains scripts (${scripts.join(', ')}); set access.scripts to true and describe them`);
  if (all.some(f => f.split('/')[0].toLowerCase() === 'hooks')) fail(where, 'hooks are not supported');
  let logo;
  if (fs.existsSync(path.join(dir, 'logo.png'))) {
    const bytes = read(`${where}/logo.png`), size = pngSize(bytes);
    if (!size || size.width > 256 || size.height > 256 || bytes.length > 200 * 1024) fail(where, 'logo.png must be a PNG up to 256x256 and 200 KB');
    else logo = {url: `${RAW}${where}/logo.png`, sha256: sha256(bytes)};
  }
  const bytes = zip(Object.fromEntries(all.map(f => [f, read(`${where}/${f}`)])));
  const file = `catalog/packages/${name}-${manifest.version}.zip`;
  packages[file] = bytes;
  const listed = pick(l);
  if (tools.length) listed.access = {...listed.access, apiTools: tools};
  entries.push({name, version: manifest.version, ...listed, logo, source: {kind: 'folder', url: `${TREE}${where}`},
    download: {url: `${RAW}${file}`, size: bytes.length, sha256: sha256(bytes)}});
}
for (const file of fs.existsSync(path.join(root, 'external')) ? fs.readdirSync(path.join(root, 'external')).sort() : []) {
  const where = `external/${file}`, e = json(where), name = path.basename(file, '.json');
  if (!NAME.test(name) || RESERVED.test(name) || seen.has(name)) { fail(where, 'name is not allowed or already used'); continue; }
  listing(where, e);
  if (!/^https:\/\/github\.com\/[^/]+\/[^/]+$/.test(e.repository ?? '')) fail(where, 'repository must be https://github.com/<owner>/<repo>');
  if (!https(e.download?.url ?? '', ALLOWED) || !Number.isInteger(e.download?.size) || !/^[0-9a-f]{64}$/.test(e.download?.sha256 ?? '')) fail(where, 'download needs a GitHub https url, size and sha256 of a pinned release asset');
  if (download && e.download?.url) {
    const bytes = Buffer.from(await (await fetch(e.download.url)).arrayBuffer());
    if (bytes.length !== e.download.size || sha256(bytes) !== e.download.sha256) fail(where, 'release asset does not match its size and sha256');
  }
  entries.push({name, version: e.version, ...pick(e), source: {kind: 'release', url: e.repository}, download: e.download});
}
function pick(l) {
  const {title, summary, description, publisher, categories, tags, access, license, reviewed, minAppVersion} = l;
  return JSON.parse(JSON.stringify({title, summary, description, publisher, categories, tags, access, license, reviewed, minAppVersion}));
}
const revoked = fs.existsSync(path.join(root, 'revoked.json')) ? json('revoked.json') : [];
for (const r of revoked) if (!r.name || !Array.isArray(r.versions) || !r.reason) fail('revoked.json', 'each entry needs name, versions and reason');

if (errors.length) { console.error(errors.join('\n')); process.exit(1); }

const indexFile = path.join(root, 'catalog/index.json');
const previous = fs.existsSync(indexFile) ? JSON.parse(fs.readFileSync(indexFile, 'utf8')) : {serial: 0};
const body = {plugins: entries, revoked};
const changed = JSON.stringify({plugins: previous.plugins, revoked: previous.revoked}) !== JSON.stringify(body);
const index = {schema: 1, serial: changed ? (previous.serial ?? 0) + 1 : previous.serial, issued: changed ? new Date().toISOString() : previous.issued, ...body};
const text = JSON.stringify(index, null, 1) + '\n';

if (validateOnly) {
  console.log(`Listings and packages valid: ${entries.length} plugins${changed ? '; the index will be rebuilt and signed by Publish catalog' : ''}.`);
} else if (check) {
  const stale = [];
  if (changed) stale.push('catalog/index.json');
  for (const [file, bytes] of Object.entries(packages)) if (!fs.existsSync(path.join(root, file)) || !read(file).equals(bytes)) stale.push(file);
  if (stale.length) { console.error('Out of date; run node scripts/build-index.mjs and sign:\n' + stale.join('\n')); process.exit(1); }
  console.log(`Catalog valid: ${entries.length} plugins, serial ${index.serial}.`);
} else {
  for (const [file, bytes] of Object.entries(packages)) fs.writeFileSync(path.join(root, file), bytes);
  for (const file of fs.readdirSync(path.join(root, 'catalog/packages'))) if (!packages[`catalog/packages/${file}`]) fs.rmSync(path.join(root, 'catalog/packages', file));
  if (changed) { fs.writeFileSync(indexFile, text); console.log(`Built serial ${index.serial} with ${entries.length} plugins. Sign it next.`); }
  else console.log(`No changes; serial stays ${index.serial}.`);
}
