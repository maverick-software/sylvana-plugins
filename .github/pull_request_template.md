## Plugin
- Name and version:
- What it does (one sentence):

## Servers
For each MCP server: host, who runs it, and how users sign in (none, OAuth, API key).

## Data
- What can it read?
- What can it change or send? (Name every tool that sends or deletes.)
- ZDR: is the operator's service zero data retention? Link the operator's terms if you mark it `eligible`.

## Checklist
- [ ] `node scripts/build-index.mjs --check` passes
- [ ] Tools for this service are in the package, not in Sylvana's code; deleting tools are named `delete_...` and sending tools `send_...`
- [ ] Each tool does one job, so it can be turned off or set to Require Approval by itself, and server and tool names match the last version
- [ ] Servers are HTTPS and listed in `access.servers`
- [ ] Any scripts are declared with `access.scripts: true`
- [ ] License is stated
