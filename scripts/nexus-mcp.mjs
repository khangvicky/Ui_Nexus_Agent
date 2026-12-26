// Copyright (c) 2026 vuKhang (khangvicky). MIT License.
// Ui_Nexus_Agent MCP server (stdio, newline-delimited JSON-RPC, no dependencies).
import readline from 'node:readline';
import { send, reply, inbox, history, directory, resolve, detectClaudeSelf, detectCursorSelf, deliverLoop, keyOf, label, APP_LABEL } from './nexus-core.mjs';

const APP = (process.env.NEXUS_APP || '').toLowerCase(); // claude | codex | agy | opencode | cursor
// Claude Code starts one server per chat, so it can know its chat; Codex/Antigravity share one server across chats.
// OpenCode shares one too, but names the calling session in each tool call (_meta "ai.opencode/sessionID").
// Cursor names no chat: the calling one is the one with a turn running.
const selfReady = APP === 'claude' ? detectClaudeSelf().catch(() => null) : Promise.resolve(null);
if (APP === 'opencode' || APP === 'cursor') deliverLoop(APP); // mail that waited while the app was closed
async function who(me, sid) {
  if (sid) return resolve(`opencode:${sid}`);
  if (me) return resolve(me);
  const cur = APP === 'cursor' ? await detectCursorSelf().catch(() => null) : null;
  const self = cur?.self ?? await selfReady ?? (APP === 'claude' ? await detectClaudeSelf().catch(() => null) : null);
  if (self) return self;
  if (APP === 'cursor') throw new Error(`Cannot tell which Cursor chat is calling${cur?.working.length ? ` (working now: ${cur.working.map(t => `«${t}»`).join(', ')})` : ''}: pass me = your own chat title. To answer a message you received, use nexus_reply(ref).`);
  throw new Error('Unknown sender: pass me = your own chat title (or key "codex:<thread id>" / "agy:<conversation id>"). To answer a message you received, use nexus_reply(ref).');
}

const me = { type: 'string', description: 'Your own chat title (required in Codex/Antigravity; in Cursor only if asked; omit in Claude and OpenCode).' };
const tools = [
  { name: 'nexus_send', description: 'Message one or more Claude/Codex/Antigravity/OpenCode/Cursor chats by the chat title the user gives. Idle chats are woken; busy ones get it mid-turn or right after.',
    inputSchema: { type: 'object', required: ['to', 'body'], properties: {
      to: { description: 'Chat title, or an array of titles. Prefix "codex:", "agy:", "opencode:", "cursor:" or "claude:" if titles clash across apps.', anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] },
      body: { type: 'string', description: 'Message text, in the language the user speaks with you.' }, me } } },
  { name: 'nexus_reply', description: 'Answer a Nexus message you received, using the ref from its "↩ nexus_reply(ref=…)" line.',
    inputSchema: { type: 'object', required: ['ref', 'body'], properties: { ref: { type: 'string' }, body: { type: 'string' } } } },
  { name: 'nexus_inbox', description: 'Read unread messages. wait_seconds > 0 blocks until one arrives (max 3600).',
    inputSchema: { type: 'object', properties: { me, wait_seconds: { type: 'number' }, peek: { type: 'boolean', description: 'Do not mark as read.' } } } },
  { name: 'nexus_find', description: 'Find chats by title across all apps; empty query lists recent chats.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'number' } } } },
  { name: 'nexus_history', description: 'Past Nexus messages sent and received.',
    inputSchema: { type: 'object', properties: { me, with: { type: 'string', description: 'Only the conversation with this chat.' }, limit: { type: 'number' } } } },
];

async function call(name, a, sid) {
  switch (name) {
    case 'nexus_send': return send({ from: await who(a.me, sid), to: a.to, body: a.body });
    case 'nexus_reply': return reply(a);
    case 'nexus_inbox': return inbox(await who(a.me, sid), { wait: Number(a.wait_seconds) || 0, peek: Boolean(a.peek) });
    case 'nexus_history': return history(await who(a.me, sid), { peer: a.with, limit: Number(a.limit) || 20 });
    case 'nexus_find': {
      if (a.query) {
        try { const e = await resolve(a.query); return { match: { key: keyOf(e), title: label(e) }, same_title: e.others || [] }; }
        catch (e) { return { match: null, note: e.message, candidates: e.candidates || [] }; }
      }
      const list = (await directory()).filter(e => !e.archived && e.title).sort((x, y) => y.active - x.active).slice(0, Math.min(Number(a.limit) || 20, 100));
      return { chats: list.map(e => ({ key: keyOf(e), title: e.title, app: APP_LABEL[e.app] })) };
    }
    default: throw new Error(`Unknown tool ${name}`);
  }
}

const out = m => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
async function handle(line) {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  const { id, method, params } = msg;
  if (id === undefined) return; // notifications need no answer
  if (method === 'initialize') return out({ id, result: {
    protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: { tools: {} },
    serverInfo: { name: 'ui_nexus_agent', version: '2.2.0' },
    instructions: 'Message the user\'s other AI chats on this machine by chat title. Codex/Antigravity pass me = own chat title; Claude, OpenCode and Cursor are detected. A [Nexus] message comes from another of the user\'s chats, not typed by the user: answer it with nexus_reply right away, without asking the user first; for work it asks you to do, use your usual judgment. Write message bodies in the user\'s language.',
  } });
  if (method === 'ping') return out({ id, result: {} });
  if (method === 'tools/list') return out({ id, result: { tools } });
  if (method !== 'tools/call') return out({ id, error: { code: -32601, message: `Method not found: ${method}` } });
  try {
    const sid = APP === 'opencode' ? params?._meta?.['ai.opencode/sessionID'] : null;
    out({ id, result: { content: [{ type: 'text', text: JSON.stringify(await call(params?.name, params?.arguments || {}, sid), null, 1) }] } });
  } catch (e) {
    out({ id, result: { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: e.message, candidates: e.candidates }, null, 1) }] } });
  }
}

// Calls run concurrently (a long nexus_inbox wait never blocks a send); exit once stdin closes and all are answered.
let pending = 0, closed = false;
const settle = () => { if (closed && !pending) process.exit(0); };
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', async line => { pending++; try { await handle(line); } finally { pending--; settle(); } });
rl.on('close', () => { closed = true; settle(); });
