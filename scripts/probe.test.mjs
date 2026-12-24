// node --test scripts/probe.test.mjs
// A stand-in MCP 2026-07-28 server that behaves like learn.microsoft.com: it refuses a tools/call whose Mcp-Name
// header is missing or names another tool (400, -32020), and logs every request so the test can check the headers.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {probe, session} from './probe.mjs';

function standIn({requireName = true} = {}) {
  const log = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const msg = JSON.parse(body || '{}');
    log.push({method: msg.method, headers: {...req.headers}, params: msg.params});
    const send = (status, value) => { res.writeHead(status, {'Content-Type': 'application/json'}); res.end(JSON.stringify(value)); };
    if (req.headers['mcp-protocol-version'] !== '2026-07-28' || req.headers['mcp-method'] !== msg.method)
      return send(400, {jsonrpc: '2.0', id: msg.id ?? null, error: {code: -32020, message: 'Missing required MCP headers.'}});
    if (msg.method === 'server/discover') return send(200, {jsonrpc: '2.0', id: msg.id, result: {supportedVersions: ['2026-07-28'], capabilities: {tools: {}}}});
    if (msg.method === 'tools/list') return send(200, {jsonrpc: '2.0', id: msg.id, result: {resultType: 'complete', ttlMs: 0, cacheScope: 'public', tools: [{name: 'docs_search', inputSchema: {type: 'object'}}]}});
    if (msg.method === 'tools/call') {
      if (requireName && req.headers['mcp-name'] !== msg.params?.name)
        return send(400, {jsonrpc: '2.0', id: msg.id, error: {code: -32020, message: 'Missing required Mcp-Name header.'}});
      return send(200, {jsonrpc: '2.0', id: msg.id, result: {content: [{type: 'text', text: `Results for ${msg.params.arguments.query}: Azure Functions overview`}]}});
    }
    send(400, {jsonrpc: '2.0', id: msg.id, error: {code: -32601, message: 'Unknown method'}});
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({server, log, url: `http://127.0.0.1:${server.address().port}/api/mcp`})));
}

function folder(url, probeSpec) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-'));
  fs.writeFileSync(path.join(dir, 'mcp.json'), JSON.stringify({mcpServers: {docs: {type: 'streamable-http', url}}}));
  fs.writeFileSync(path.join(dir, 'listing.json'), JSON.stringify({access: {servers: [{host: '127.0.0.1', auth: 'none'}]}, probe: probeSpec}));
  return dir;
}

test('a call names its tool in Mcp-Name and the real answer is checked', async () => {
  const {server, log, url} = await standIn();
  try {
    const line = await probe(folder(url, {server: 'docs', tool: 'docs_search', arguments: {query: 'functions'}, expect: 'Azure Functions'}), {allowLocal: true});
    assert.match(line, /docs_search answered \(2026-07-28/);
    const call = log.find(r => r.method === 'tools/call');
    assert.equal(call.headers['mcp-name'], 'docs_search');
    assert.equal(call.headers['mcp-method'], 'tools/call');
    assert.equal(call.headers['mcp-protocol-version'], '2026-07-28');
    assert.equal(call.params._meta['io.modelcontextprotocol/protocolVersion'], '2026-07-28');
  } finally { server.close(); }
});

test('a wrong answer fails the probe', async () => {
  const {server, url} = await standIn();
  try {
    await assert.rejects(probe(folder(url, {server: 'docs', tool: 'docs_search', arguments: {query: 'x'}, expect: 'Kubernetes'}), {allowLocal: true}), /answered without "Kubernetes"/);
  } finally { server.close(); }
});

test('the stand-in refuses a call without Mcp-Name, as Microsoft Learn does', async () => {
  const {server, url} = await standIn();
  try {
    const res = await fetch(url, {method: 'POST', headers: {'Content-Type': 'application/json', 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'tools/call'},
      body: JSON.stringify({jsonrpc: '2.0', id: 5, method: 'tools/call', params: {name: 'docs_search', arguments: {query: 'x'}}})});
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.code, -32020);
    // And the probe's own session sends it, so the same call goes through.
    const s = await session(url);
    assert.match((await s.call('docs_search', {query: 'x'})).content[0].text, /Azure Functions/);
  } finally { server.close(); }
});

test('only no-sign-in servers over https are probed', async () => {
  await assert.rejects(probe(folder('http://127.0.0.1:1/mcp', {server: 'docs', tool: 't', expect: 'x'})), /https/);
});
