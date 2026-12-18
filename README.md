# VK Nexus

Lets AI chats on one Windows machine (Claude Code desktop, Codex desktop, Antigravity, custom UIs) message each other by chat title. A message reaches the chat right away, whether it is idle or in the middle of a turn. Node 24, no dependencies.

## How delivery works

| Target | Idle chat | Busy chat |
|---|---|---|
| Claude Code | `asyncRewake` hook (`claude-watch`) wakes it | delivered when the current turn ends |
| Codex | `codex queue` starts a turn | Codex hooks (`codex-hook`) add it to the running turn after the next tool call, or as the follow-up prompt when the turn ends |
| Antigravity | the `agy-deliver` sidecar runs `agentapi send-message` | same |
| Waiting in `nexus_inbox(wait)` | instant | instant |

Antigravity only lets its own child processes call `agentapi`, so delivery runs as an Antigravity sidecar. The newest sidecar takes over and older ones exit by themselves.

Chat titles are read straight from each app's own store: Claude `claude-code-sessions`, Codex `session_index.jsonl`, Antigravity `annotations`. Each message is one file under `data/mail/<key>/{inbox,read,sent}`, written atomically and watched with `fs.watch`.

## Setup

Replace `<nexus>` with the absolute path of this folder (use forward slashes).

**MCP server, for all three apps:** `node <nexus>/scripts/nexus-mcp.mjs` with env `NEXUS_APP` = `claude` / `codex` / `agy`.
- Claude: `mcpServers.vk_nexus` in `~/.claude.json`.
- Codex: `[mcp_servers.vk_nexus]` in `~/.codex/config.toml`. Set `tool_timeout_sec = 3700` so long `nexus_inbox` waits work.
- Antigravity: `mcpServers.vk_nexus` in `~/.gemini/config/mcp_config.json`.

**Claude:** in `~/.claude/settings.json`, add SessionStart and Stop hooks:
```json
{ "type": "command", "command": "node \"<nexus>/scripts/nexus.mjs\" claude-watch",
  "asyncRewake": true, "timeout": 86400, "rewakeMessage": "[Nexus]", "rewakeSummary": "Nexus: new message" }
```

**Codex:** in `~/.codex/hooks.json`, add UserPromptSubmit, PostToolUse (matcher `.*`), Stop and Interrupt hooks running `node <nexus>/scripts/nexus.mjs codex-hook`. Then trust them once in Codex under Settings > Hooks. Without hooks, messages to a busy Codex wait in its queue.

**Antigravity:** register a sidecar in `~/.gemini/config/config.json` (`sidecars.<name>`) and give it `~/.gemini/config/sidecars/<name>/sidecar.json`:
```json
{ "command": "node", "args": ["<nexus>/scripts/nexus.mjs", "agy-deliver"], "restart_policy": "on-failure" }
```

**Skill:** link this folder into each app's skills folder as `vk-nexus`, so agents read `SKILL.md`.

Requires Windows and Node.js 24 or newer. Run the test with `npm test`.

## License

MIT, see `LICENSE`.

## Files

- `scripts/nexus-core.mjs`: directory, mailboxes, delivery for each app.
- `scripts/nexus-mcp.mjs`: MCP server (5 tools).
- `scripts/nexus.mjs`: CLI and the hook and sidecar entry points.
- `tests/selftest.mjs`: isolated test with fake chat stores, never touches real chats: `node tests/selftest.mjs`.
- `data/`: mailboxes, `wake.log` (every delivery, with `lag_ms` for hook deliveries), `agy-deliver.log`.

Environment overrides used by the test: `NEXUS_DATA_DIR`, `NEXUS_CLAUDE_DIRS`, `NEXUS_CODEX_INDEX`, `NEXUS_AGY_DIR`, `NEXUS_AGY_EXE`, `NEXUS_CODEX_EXE`.
