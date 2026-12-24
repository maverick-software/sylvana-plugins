// Calls a real tool on every no-sign-in server whose listing has a `probe`, the way Sylvana does, and checks the
// answer. Tool names alone prove nothing: Microsoft Learn listed its tools fine while refusing every call from
// Sylvana before 0.46.106, which did not send the `Mcp-Name` header that MCP 2026-07-28 requires (2026-12-23).
//   node scripts/probe.mjs            probe every listed plugin that has listing.probe
//   node scripts/probe.mjs <name>     probe one
// listing.json: "probe": {"server": "<mcp.json server id>", "tool": "<name>", "arguments": {...}, "expect": "<text in the result>"}
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const MODERN = '2026-07-28';
const LEGACY = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const envelope = () => ({'io.modelcontextprotocol/protocolVersion': MODERN, 'io.modelcontextprotocol/clientInfo': {name: 'Sylvana', version: '0.8.0'}, 'io.modelcontextprotocol/clientCapabilities': {}});

async function answer(res, id) {
  const type = (res.headers.get('content-type') ?? '').split(';')[0].trim();
  const text = await res.text();
  const messages = type === 'text/event-stream'
    ? text.split(/\r?\n\r?\n/).map(e => e.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).trimStart()).join('\n')).filter(Boolean).map(d => JSON.parse(d))
    : text ? [JSON.parse(text)] : [];
  const msg = messages.find(m => m.id === id);
  if (!msg) throw Error(`HTTP ${res.status}: no answer to request ${id}${text ? ': ' + text.slice(0, 300) : ''}`);
  if (msg.error) throw Error(`HTTP ${res.status}: error ${msg.error.code} ${msg.error.message}`);
  return msg.result;
}

/** One MCP session against `url`, as Sylvana's transport.rs opens it: 2026-07-28 first, then initialize. */
export async function session(url) {
  let version = MODERN, sessionId;
  const post = async body => {
    const headers = {'Content-Type': 'application/json', Accept: 'application/json, text/event-stream'};
    if (sessionId) headers['Mcp-Session-Id'] = sessionId;
    if (version) headers['MCP-Protocol-Version'] = version;
    if (version === MODERN) {
      headers['Mcp-Method'] = body.method;
      if (body.method === 'tools/call') headers['Mcp-Name'] = body.params.name;
    }
    return fetch(url, {method: 'POST', headers, body: JSON.stringify(body), redirect: 'error'});
  };
  const first = await post({jsonrpc: '2.0', id: 0, method: 'server/discover', params: {_meta: envelope()}});
  let modern = false;
  if (first.ok) modern = await answer(first, 0).then(m => (m.supportedVersions ?? []).includes(MODERN)).catch(() => false);
  else if (![400, 404, 405, 406, 415].includes(first.status)) throw Error(`server/discover: HTTP ${first.status}`);
  if (!modern) {
    version = undefined;
    const r = await post({jsonrpc: '2.0', id: 1, method: 'initialize', params: {protocolVersion: LEGACY[0], capabilities: {}, clientInfo: {name: 'Sylvana', version: '0.8.0'}}});
    sessionId = r.headers.get('mcp-session-id') ?? undefined;
    const init = await answer(r, 1);
    if (!LEGACY.includes(init.protocolVersion)) throw Error(`unsupported protocol version ${init.protocolVersion}`);
    version = init.protocolVersion;
    const done = await post({jsonrpc: '2.0', method: 'notifications/initialized'});
    if (!done.ok) throw Error(`notifications/initialized: HTTP ${done.status}`);
  }
  let id = 2;
  const request = async (method, params = {}) => {
    const n = id++;
    if (version === MODERN) params = {...params, _meta: envelope()};
    return answer(await post({jsonrpc: '2.0', id: n, method, params}), n);
  };
  return {
    version: () => version,
    tools: async () => (await request('tools/list')).tools ?? [],
    call: (name, args) => request('tools/call', {name, arguments: args}),
  };
}

const text = result => (result?.content ?? []).filter(c => c.type === 'text').map(c => c.text).join('\n');

/** Probes one plugin folder. Returns a line for the log; throws when the call fails or the answer is wrong. */
export async function probe(dir, {allowLocal = false} = {}) {
  const read = f => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
  const listing = read('listing.json'), mcp = read('mcp.json'), p = listing.probe;
  if (!p) return null;
  const server = mcp.mcpServers?.[p.server];
  if (!server?.url) throw Error(`probe.server ${p.server} is not in mcp.json`);
  const u = new URL(server.url), local = ['127.0.0.1', 'localhost'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(allowLocal && local)) throw Error('probe servers must use https');
  const host = listing.access.servers.find(s => s.host === u.hostname);
  if (host?.auth !== 'none') throw Error('only servers listed with auth "none" can be probed without an account');
  const s = await session(server.url);
  const tools = await s.tools();
  if (!tools.some(t => t.name === p.tool)) throw Error(`tool ${p.tool} is not listed by the server`);
  const result = await s.call(p.tool, p.arguments ?? {});
  if (result?.isError) throw Error(`tool ${p.tool} returned an error: ${text(result).slice(0, 300)}`);
  const out = text(result) || JSON.stringify(result?.structuredContent ?? '');
  if (!out.includes(p.expect)) throw Error(`tool ${p.tool} answered without "${p.expect}": ${out.slice(0, 300)}`);
  return `${path.basename(dir)}: ${p.tool} answered (${s.version()}, ${out.length} characters, contains "${p.expect}")`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const only = process.argv[2];
  let failed = 0;
  for (const name of fs.readdirSync(path.join(root, 'plugins')).sort().filter(n => !only || n === only)) {
    try {
      const line = await probe(path.join(root, 'plugins', name));
      if (line) console.log(line);
    } catch (e) { failed++; console.error(`${name}: ${e.message}`); }
  }
  process.exit(failed ? 1 : 0);
}
