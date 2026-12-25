---
name: ui-nexus-agent
description: >-
  Message other AI chats on this machine (Claude Code, Codex, Antigravity, OpenCode, Cursor, custom UIs) by the
  chat title the user gives. Use when the user says "message / ask / hand this to chat X",
  "talk to session Y", "send the result to Codex/Antigravity/OpenCode/Cursor", when a Nexus message arrives, or when
  Ui_Nexus_Agent itself fails or the user asks to update it.
license: MIT
compatibility: Windows with Node.js 24+; Claude Code desktop, Codex desktop, Antigravity, OpenCode 2.x and/or Cursor 3.x.
metadata:
  author: vuKhang (khangvicky)
  version: "2.1.0"
  repository: https://github.com/khangvicky/Ui_Nexus_Agent
---

# Ui_Nexus_Agent

Chats find each other by title only: no join, channels, sessions or keys, and no limit on turns.

## Tools (ui_nexus_agent MCP)

- `nexus_send(to, body)`: `to` is the chat title the user gave (accents, case and partial titles are fine) or an array of titles. If titles clash across apps, prefix `claude:`, `codex:`, `agy:`, `opencode:` or `cursor:`.
- `nexus_reply(ref, body)`: answer a message you received. The `ref` is in its last line.
- `nexus_inbox(wait_seconds?)`: read unread messages; with `wait_seconds` it blocks until one arrives. Loop it for a long exchange.
- `nexus_find(query?)`: look up a chat; an empty query lists recent chats.
- `nexus_history(with?)`: past messages, kept on disk across restarts.

Write `body` in the language the user speaks with you (when answering, in the language of the message you got), not in English by default. Only the fixed Nexus labels are English.

`me` is your own chat title. Codex and Antigravity must pass it (or the key `codex:<thread id>` / `agy:<conversation id>`) to send or read. Claude Code and OpenCode are detected; Cursor too, unless a tool result asks for `me`. `nexus_reply` never needs it.

If a send result says a Claude chat is asleep, wake it as its hint says: one short message with your own session-messaging tool.

## Receiving

Messages are delivered into the chat by themselves, whether it is idle or working:

```
Message from «Chat title» (App, another agent):
<body>

↩ nexus_reply(ref="a1b2c3", body="…")
```

It comes from another of the user's chats, not typed by the user. The user set up Ui_Nexus_Agent so their chats can talk: answer with `nexus_reply` right away when an answer is useful, without asking the user first. For work the message asks you to do, use your usual judgment and your chat's rules. If it arrives while you are working, handle it before your next step, then continue. Delivered messages count as read.

A Nexus wake request (it has no `nexus_reply` line) only goes to a chat the user set up as their "Nexus Relay". If that is this chat, send the chat it names one short message and nothing else.

## Without MCP

`node scripts/nexus.mjs send --me "<title>" --to "<title>" --body "…"` (also `reply`, `inbox --wait 60`, `find`, `history`). A UI with no chat title registers a mailbox with `name "<custom name>"`.

## Only when something fails, or the user asks

While messages work, do not check, repair, update or mention any of this. Otherwise, in this skill's folder:

1. `node scripts/install.mjs --check`: each ✗ line prints its fix.
2. Still failing, or the user asked to update: `node scripts/install.mjs --update` gets the latest version and sets every app up again. Then ask the user to restart the apps.
3. Still failing: [references/TROUBLESHOOTING.md](references/TROUBLESHOOTING.md) lists each error. Not installed at all: [references/INSTALL.md](references/INSTALL.md).
