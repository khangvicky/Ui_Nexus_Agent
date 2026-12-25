# Ui_Nexus_Agent

Lets AI chats on one Windows machine (Claude Code desktop, Codex desktop, Antigravity, OpenCode, Cursor, custom UIs) message each other by chat title. A message reaches the chat by itself, whether it is idle or in the middle of a turn. Node 24, no dependencies.

**Demo:** [watch the 75-second video](media/ui_nexus_agent_demo.mp4) (4K): install through Claude, copy a Codex chat title, and let Claude and Codex fix a bug together. All names and data in it are made up.


https://github.com/user-attachments/assets/d5e20a4c-66ab-4e68-9848-625973220c02


## Install

Requires Windows and [Node.js](https://nodejs.org) 24 or newer. Open each app you use at least once first.

```
git clone https://github.com/khangvicky/Ui_Nexus_Agent.git
cd Ui_Nexus_Agent
node scripts/install.mjs
```

The installer finds Claude Code, Codex, Antigravity, OpenCode and Cursor in your home folder and sets each one up: the `ui_nexus_agent` MCP server, the delivery hooks or sidecar, and a `ui-nexus-agent` skill link. It backs up every config file it changes (`<file>.bak-ui_nexus_agent`) and can be run again safely.

Then:
1. Restart the apps, and open new Claude chats, so they load the MCP server.
2. Codex: Settings > Hooks > **Trust all** for the 4 Ui_Nexus_Agent hooks. Without this step, messages to a busy Codex chat wait in its queue until the turn ends.
3. Check: `node scripts/install.mjs --check`. Every line should show ✓.

Remove: `node scripts/install.mjs --uninstall`. Keep the cloned folder where it is: the apps run the scripts from there.

**Installing through an agent:** ask Claude Code, Codex, Antigravity, OpenCode or Cursor to "clone https://github.com/khangvicky/Ui_Nexus_Agent into a permanent folder and install it by following its AGENTS.md". The agent runbook is [references/INSTALL.md](references/INSTALL.md).

## Use

Tell any chat: "send this to the chat called *Release notes*" or "ask the Codex chat *API review* what it found". Agents read `SKILL.md` and use the tools `nexus_send`, `nexus_reply`, `nexus_inbox`, `nexus_find` and `nexus_history`.

## How delivery works

| Target | Idle chat | Busy chat |
|---|---|---|
| Claude Code | `asyncRewake` hook (`claude-watch`) wakes it ([sleeping chats](#waking-a-sleeping-claude-chat)) | same hook: at its next step, or when the turn ends |
| Codex | `codex queue` starts a turn | Codex hooks (`codex-hook`) add it to the running turn after the next tool call, or as the follow-up prompt when the turn ends |
| Antigravity | the `agy-deliver` sidecar runs `agentapi send-message` | same |
| OpenCode | `opencode api session.prompt` starts a turn | `steer` delivery: before the next model call |
| Cursor | Cursor's local agent daemon (`SendMessage`) starts a turn | injected into the running turn; queued if the chat is waiting for you |
| Waiting in `nexus_inbox(wait)` | instant | instant |

Antigravity only lets its own child processes call `agentapi`, so delivery runs as an Antigravity sidecar. The newest sidecar takes over and older ones exit by themselves.

Chat titles are read straight from each app's own store: Claude `claude-code-sessions`, Codex `session_index.jsonl`, Antigravity `annotations`, OpenCode `opencode.db`, Cursor its agent daemon (its state database while Cursor is closed). "Busy" delivery never interrupts a step: a chat running one long command gets the message when that command ends. Each message is one file under `data/mail/<key>/{inbox,read,sent}`, written atomically and watched with `fs.watch`.

These delivery paths rely on recent app features (`codex queue`, Codex hooks, Antigravity sidecars and `agentapi`, Claude `asyncRewake` hooks, the OpenCode 2.x API, Cursor's agent daemon). An app update can change them; run `--check` after updating an app.

### Cursor

- **No clicks:** the installer lets Cursor run the five Nexus tools without asking (`~/.cursor/permissions.json`; terminal commands and other tools still ask). A Cursor agent can then message your other chats by itself. Install with `--no-cursor-allow` to keep the prompt.
- **Unofficial interface:** Cursor publishes none for this, so Ui_Nexus_Agent uses the local pipe Cursor's own window uses (open only to your Windows account; no Cursor credential is read). If a Cursor update breaks it, messages stay in the inbox.
- **Model:** a message runs with the chat's own model, or Auto when it has none. If your plan refuses that model, it is resent once with Auto; if Cursor still refuses, the sender is told and the text waits in that chat's input box.
- **Sender:** recognised when one Cursor chat is working; with several, the agent passes its chat title as `me`. Only Agent Window chats are covered.

## Waking a sleeping Claude chat

A Claude chat that has not run since the app started (or for a day) cannot be reached from outside: the Claude app has no interface for it. Messages sent by another Claude chat are no problem (the sender wakes it). For Codex, Antigravity, OpenCode or Cursor senders, set up a relay once:

1. Create a Claude chat named **Nexus Relay** (Auto mode; a small, cheap model is enough).
2. Tell it, in your own words: *"When Nexus asks you to wake a chat, send that chat one short message, without asking me."*

It must be running: after restarting the app, send anything in it once. Without it the message waits until the chat next runs.

## Update and troubleshooting

```
node scripts/install.mjs --check     # is everything set up, and is there a newer version?
node scripts/install.mjs --update    # get the latest version and install it again
```

Restart the apps after an update. Messages are kept. From version 2.0.0, update once with `git pull` and `node scripts/install.mjs`. Nothing updates by itself: only these two commands read from GitHub, and they send nothing about your machine. You can also ask any of your agents to "check Ui_Nexus_Agent for updates" or "fix Ui_Nexus_Agent".

If something still does not work, see [references/TROUBLESHOOTING.md](references/TROUBLESHOOTING.md): messages that do not arrive, tool errors, approval prompts, app updates, going back to an older version, and reporting a problem. A message that cannot be delivered yet waits in the recipient's inbox.

## Files

- `SKILL.md`: what agents read when they use the tools (standard [Agent Skills](https://agentskills.io) format; the installer links it as `ui-nexus-agent`).
- `references/INSTALL.md`, `AGENTS.md`: install runbook for agents, read only when needed.
- `references/TROUBLESHOOTING.md`: what to do when something fails, for users and agents.
- `scripts/install.mjs`: installer, `--check` (every ✗ line prints a fix), `--update`, `--uninstall`.
- `scripts/nexus-core.mjs`: directory, mailboxes, delivery for each app.
- `scripts/cursor.mjs`: client for Cursor's agent daemon.
- `scripts/nexus-mcp.mjs`: MCP server (5 tools).
- `scripts/nexus.mjs`: CLI and the hook and sidecar entry points.
- `tests/`: isolated tests with fake chat stores and a fake home folder, never touching real chats or configs: `npm test`.

## Author

vuKhang ([khangvicky](https://github.com/khangvicky)).

## License

MIT, see `LICENSE`. Keep the copyright notice when you copy or modify this code.
