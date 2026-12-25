# Troubleshooting Ui_Nexus_Agent

Run every command from the repository root. Quick fix, in this order:

1. `node scripts/install.mjs --check`, with the apps you use open. Each ✗ line prints its `fix:`.
2. If it shows a newer version, or a ✗ stays: `node scripts/install.mjs --update`. It gets the latest version and sets every app up again.
3. Restart the apps and run `--check` again.

No message is lost while something is broken: it waits in the recipient's inbox, and that chat can read it with `nexus_inbox`.

## A message does not arrive

Look at the send result first, then at the last lines of `data/wake.log`, which say why a message is waiting.

| What you see | What to do |
|---|---|
| `"delivery": "inbox"`, app cannot be reached | Open the target app. The message is delivered when it runs. |
| `OpenCode service is not running` / `Cursor is not running` in `wake.log` | Open OpenCode / Cursor. If it is open, see "After an app update". |
| The Claude chat is asleep | Send anything in that chat, or set up a [Nexus Relay](../README.md#waking-a-sleeping-claude-chat) once. A relay chat must itself be running: send something in it after restarting the app. |
| A busy Codex chat gets it only when its turn ends | Codex > Settings > Hooks > **Trust all**. |
| Nothing reaches Antigravity | Restart Antigravity and wait 30 s. `data/agy-deliver.log` must show a new `start` line with `"env_ok":true`. |
| `Cursor did not run your message, not even with Auto` | Cursor refused it: usage limit, sign-in, or a model outside the plan. The text is usually in that chat's input box; send it there once Cursor works again. |
| It went to the wrong chat | Two chats share the title and the most recently used one got it. Rename one, or send to the `key` listed under `same_title`. |
| It arrives when a long command ends | Normal: a running step is never interrupted. |
| The text ends with `(truncated, full text: …)` | Normal for a very long message. The recipient opens that file. |

## A tool returns an error

| Error | What to do |
|---|---|
| `No chat named "…"` | Use `nexus_find` for the exact title. A brand-new chat has no title until something is sent in it. |
| `"…" matches several chats` | Give the full title, or a `key` from `candidates`. |
| `Unknown sender: pass me` | Codex and Antigravity must pass `me` = their own chat title. |
| `Cannot tell which Cursor chat is calling` | Several Cursor chats are working: pass `me` = your own chat title. |
| `Unknown ref` | Use `nexus_send` with the chat title instead. |

## The app asks before each Nexus call, or shows no Nexus tools

- **No tools:** restart the app. In Claude Code, open a new chat. In Cursor, enable `ui_nexus_agent` in Settings > MCP.
- **Cursor asks each time:** run `node scripts/install.mjs` again and restart Cursor. If the installer says `permissions.json` has comments, add the listed entries yourself.
- **Claude Code or Codex asks:** that is the approval mode of that app or chat. Only the user may change it; an agent must not.

## After an app update

App updates can change what delivery relies on. Cursor is the most likely one, because it offers no official interface.

Do the quick fix above. If it is still ✗ with the app open, there may be no fix yet: report it. Until it is fixed, messages wait in the inbox and the other apps keep working.

## Update

```
node scripts/install.mjs --update
```

Restart the apps so they load the new version. Messages and history in `data/` are kept. Codex may ask you to trust the hooks again. If you moved the folder, run `node scripts/install.mjs` from its new place.

- From version 2.0.0, which has no `--update`: `git pull`, then `node scripts/install.mjs`.
- It stops without changing anything if you edited files here, or went back to an older version (`git switch main` first).

## Go back to an older version

Uninstall with the newer version first: the older one does not know every app the newer one set up.

```
node scripts/install.mjs --uninstall
git switch --detach v2.0.0
node scripts/install.mjs
```

Restart the apps. `git switch main`, then `node scripts/install.mjs --update`, brings the newest version back.

## Report a problem

Open an issue at https://github.com/khangvicky/Ui_Nexus_Agent/issues with the full `--check` output, the app and its version, the send result, and the last lines of `data/wake.log`. These can show chat titles and ids: remove what you do not want public. Never attach `data/mail`; it holds your messages.
