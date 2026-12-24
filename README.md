# Sylvana plugin library

The signed catalog behind **Plugins > Browse** in the Sylvana desktop app. Sylvana downloads
`catalog/index.json`, checks its Ed25519 signature against keys built into the app, and only then
shows the plugins. Installing one downloads its pinned package, checks its size and SHA-256 against
the signed index, and opens the normal plugin review.

The library is switched on in Sylvana 0.46.105. Until then, install a plugin from its file with Plugins > Add. A plugin
that was installed from a file is offered this library's version once that is newer, and keeps its sign-in, key and agent
access as long as the server name, address and `auth` stay the same.

**A service's tools go in its plugin, never in Sylvana's code.** That is how a tool can change here, or in the plugin's
own repo, without a new Sylvana. How to write a plugin: https://app.sylvana.dev/developers/plugins.

## Layout
| Path | What it holds |
|---|---|
| `plugins/<name>/` | A simple plugin: `plugin.json`, `mcp.json`, optional `skills/`, `listing.json` (card and access details), optional `logo.png` (PNG, up to 256×256, 200 KB), optional `README.md` |
| `external/<name>.json` | A plugin kept in its own GitHub repo: its listing, `repository`, `version` and the pinned release asset (`download.url`, `size`, `sha256`) |
| `revoked.json` | Withdrawn versions: `[{"name","versions":["1.0.0"] or ["*"],"reason"}]`. Sylvana turns them off on every PC at its next check |
| `catalog/index.json` | Built by `scripts/build-index.mjs`. Never edit by hand |
| `catalog/index.json.sig` | The signature, made by the Publish catalog workflow after the maintainer approves |
| `catalog/packages/` | Built ZIPs of the folder plugins |
| `keys.json` | The public keys the app trusts (`current`, `standby`) |

## Publishing a change (maintainer)
1. Merge the change into `main`.
2. GitHub starts **Publish catalog** and waits. Open the run (Actions tab) and click **Review deployments > Approve**.
3. It builds the packages and index, signs with the `current` key (the `CATALOG_SIGNING_KEY` secret of the
   protected `catalog-publish` environment, usable only from `main`), verifies, and commits `catalog/`.

To publish by hand instead (for example after moving the key off GitHub):
`node scripts/publish.mjs <path to current.pem> "message"`.

The app refuses an index older than one it has already used, so a withdrawn plugin can't come back
through an old copy.

## Rules for listings
- Sylvana-authored plugins only for now (outside submissions are closed).
- Every MCP server uses HTTPS, and every server host appears in `access.servers` with its sign-in type.
- `access.zdr.status` is `not-eligible` unless the operator's terms confirm zero data retention; then
  link them in `access.zdr.evidence`. ZDR workspaces only see `eligible` plugins.
- When each account has its own server address (Zoho Desk), `secretPath.hosts` lists the service's domains (0.46.106+), and
  `access.servers` names every one of them.
- `composio-connect` must stay exactly the package compiled into Sylvana, or it can't be installed.
- Scripts must be declared with `access.scripts: true`. Hooks are not supported.
- Every tool does one job, so an administrator can turn it off or set it to Require Approval by itself (see below).
- A plugin that needs a newer Sylvana says so with `minAppVersion` in `listing.json` (for example `"0.46.106"`).
- Names starting with `sylvana-`, `mcp-` or `skill-`, and built-in plugin names, are reserved.

## Keys
- `current` signs. Its private key is the `CATALOG_SIGNING_KEY` environment secret, with a backup in LastPass.
- `standby` is never on GitHub (LastPass only). The app trusts both, so if GitHub or the current key is ever in
  doubt, sign with standby by hand and remove `current` from the app in its next release.
- Anyone who can act as the maintainer on GitHub can approve a publish, so protect that account with a passkey.
- Never paste a private key into an issue, chat, log or this repository.

## Every tool can be turned off or made to ask (Sylvana 0.46.106+)

On a plugin's page, a workspace administrator can turn off any tool, or keep it on and choose **Allow Full Access** or
**Require Approval**. Deleting tools start on Require Approval, the rest on Allow Full Access. Each skill has a switch too. These settings apply only to the desktop app where they are set. Sylvana does this for every plugin, so nothing goes in the package or
in `listing.json`. Before publishing, check that:

- No tool does several jobs (one that takes an `action`, or an `execute` tool). One switch would cover them all.
- Server and tool names are the same as in the last version. Settings are saved by name, so a renamed tool starts on
  again, with full access. If a rename can't be avoided, say so in the plugin's README.
- Descriptions say in the first sentence what can't be undone.

## Plugins with their own API tools (Sylvana 0.46.104+)

When a service has a web API and no MCP server, or its MCP server lacks some tools, a server in `mcp.json` can list the
tools itself under `extensions["com.sylvana"].api`. The build checks them (auth `none` or `apiKey`, matching the `auth`
you give that host in `access.servers`) and writes `access.apiTools` into the index itself, so leave that field out of
`listing.json`. Tools that use DELETE or are marked `destructive` are shown as able to delete data.

- Name a deleting tool plainly (`delete_...`, `purge_...`): the name is what makes Sylvana ask before it runs.
- Name a sending tool `send_...`, so the agent's Sending setting applies to it.
- A plugin that can answer an agent's web search names the tool in `search`, beside `tools` (0.46.106+):
  `{"tool": "search", "query": "q", "results": "organic", "answer": "answerBox"}`. See `serper-search` and `tavily-search`.
- To change a tool, raise `version` in `plugin.json` and publish. "Always allow" ends for a tool that changed.

## Real tool calls (listing.probe)

A listing can name one harmless tool call: `"probe": {"server", "tool", "arguments", "expect"}`. CI calls it on
servers listed with auth `none`, exactly the way Sylvana does (MCP 2026-07-28 with `Mcp-Method` and `Mcp-Name`
headers, or the older initialize handshake), and fails unless the answer contains `expect`. A listed tool is not
proof that calls work: Microsoft Learn listed its tools while refusing every call from Sylvana before 0.46.106.
`minAppVersion` keeps a listing from being installed on an older Sylvana.
