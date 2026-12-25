// Copyright (c) 2026 vuKhang (khangvicky). MIT License.
// Client for Cursor 3.x, used by nexus-core.mjs. Cursor runs one agent daemon per user; its own window drives it
// over a named pipe that only this Windows user can open (Connect RPC with JSON bodies). No Cursor credential is
// read. This is Cursor's internal interface, not a published one, so an update may break it: every failure is
// returned, never thrown, and the caller keeps the mail in the inbox.
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';

const sleep = ms => new Promise(r => setTimeout(r, ms));

export function cursorPipes() {
  if (process.env.NEXUS_CURSOR_PIPE !== undefined) return process.env.NEXUS_CURSOR_PIPE.split(';').filter(p => p && fs.existsSync(p));
  if (process.platform !== 'win32') return [];
  // <prefix>-<user>-<hash>: the prefix follows Cursor's branding ("grok-build-desktop" in 3.36, "molten-glass" before).
  let user; try { user = os.userInfo().username; } catch { user = process.env.USERNAME || ''; }
  user = (user.replace(/[^A-Za-z0-9._-]/g, '_') || 'user').replace(/\./g, '\\.');
  const re = new RegExp(`^(?:[a-z]+-)*(?:desktop|glass)-${user}-[0-9a-f]{6,}$`, 'i');
  try { return fs.readdirSync('\\\\.\\pipe\\').filter(n => re.test(n)).map(n => `\\\\.\\pipe\\${n}`); } catch { return []; }
}

async function rpc(pipe, method, body, ms = 20000) {
  const [{ default: http2 }, { default: net }] = await Promise.all([import('node:http2'), import('node:net')]);
  return new Promise(res => {
    let done = false, status = 0, buf = '', c = null;
    const finish = r => { if (done) return; done = true; clearTimeout(timer); try { c?.destroy(); } catch { /* gone */ } res(r); };
    const timer = setTimeout(() => finish({ ok: false, status, error: 'timeout' }), ms);
    const parse = () => {
      let j; try { j = JSON.parse(buf); } catch { return; } // more data to come
      finish(status === 200 ? { ok: true, status, data: j } : { ok: false, status, error: j?.code || `http ${status}`, message: j?.message });
    };
    try {
      c = http2.connect('http://localhost', { createConnection: () => net.connect(pipe) });
      c.on('error', e => finish({ ok: false, status, error: e.code || e.message }));
      const req = c.request({ ':method': 'POST', ':path': `/agent.v1.AgentHostService/${method}`, 'content-type': 'application/json',
        'connect-protocol-version': '1', 'x-agent-host-caller-client-type': 'ui-nexus-agent' });
      req.setEncoding('utf8');
      req.on('response', h => { status = Number(h[':status']) || 0; });
      req.on('data', d => { buf += d; parse(); });
      req.on('end', () => { parse(); finish({ ok: false, status, error: buf ? 'unreadable response' : 'empty response' }); });
      req.on('error', e => finish({ ok: false, status, error: e.code || e.message }));
      req.end(JSON.stringify(body));
    } catch (e) { finish({ ok: false, status, error: e.message }); }
  });
}
// Sessions of one daemon, or null if it does not answer (2 s: a hung daemon must not stall the other apps).
async function sessions(pipe, extra = {}, ms = 2000) {
  const r = await rpc(pipe, 'ListSessions', { allWorkspaces: true, limit: 500, ...extra }, ms);
  return r.ok && Array.isArray(r.data?.sessions) ? r.data.sessions.filter(s => s?.sessionId) : null;
}

// Live top-level chats of every daemon that answers (sub-agents and side chats left out); null if none answers.
export async function cursorLive() {
  let out = null;
  for (const pipe of cursorPipes()) {
    const list = await sessions(pipe);
    if (list) (out ||= []).push(...list.filter(s => !s.parent && !s.remoteParent && !s.sideChat).map(s => ({
      id: s.sessionId, title: s.title || '', status: String(s.status || ''), active: Date.parse(s.updatedAt) || 0, model: s.requestedModel || null, running: s.runningTurnId || '', pipe })));
  }
  return out;
}
// Ids of the chats with a turn running; a sub-agent counts for its parent.
export async function cursorWorking() {
  const ids = new Set();
  for (const pipe of cursorPipes()) for (const s of await sessions(pipe, { includeChildren: true }) || []) if (/RUNNING/.test(s.status)) ids.add(s.parent?.sessionId || s.sessionId);
  return [...ids];
}
// Chats kept in Cursor's own state database, for when Cursor is closed (titles may lag there).
export async function cursorDb(file) {
  if (!fs.existsSync(file)) return [];
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      return db.prepare("SELECT composerId id, lastUpdatedAt, createdAt, json_extract(value, '$.name') name FROM composerHeaders WHERE isSubagent = 0 AND isArchived = 0").all()
        .filter(r => r.name && /^[0-9a-f-]{36}$/i.test(r.id)).map(r => ({ id: r.id, title: r.name, active: Number(r.lastUpdatedAt || r.createdAt) || 0 }));
    } finally { db.close(); }
  } catch { return []; } // locked or another schema
}

// Cursor's window always sends a modelId. Without it the daemon falls back to a default that a Free plan refuses:
// the turn is rolled back and the text lands in the chat's input box (seen live). So send the chat's own model,
// else Cursor's "Auto", which every plan has.
export const CURSOR_AUTO = { modelId: 'default' };
// A stable id per batch of messages, so a retry after a lost answer can be recognised as the same message.
const batchUuid = (ids, salt = '') => {
  const h = crypto.createHash('sha1').update(ids.join('|') + salt).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${'89ab'[parseInt(h[16], 16) & 3]}${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
// Give a chat a text. known: the model remembered for it; force: use this model, as a new turn; lead: put before the
// text when it joins a running turn.
export async function cursorSend(id, text, ids, { known = null, force = null, lead = '' } = {}) {
  const live = await cursorLive().catch(() => null);
  const chat = live?.find(s => s.id === id);
  if (live && !chat) return { ok: false, code: 0, out: 'no such Cursor chat (deleted or archived?)' };
  const requestedModel = force || chat?.model || known || CURSOR_AUTO, { modelId } = requestedModel;
  const sent = (r, pipe) => ({ ok: true, code: 0, out: `${r.data.deliveredAs || 'sent'} turn ${r.data.turnId} (${modelId})`, pipe, turnId: r.data.turnId, modelId, steered: /STEERED/.test(r.data.deliveredAs || '') });
  // A busy chat gets the text inside its running turn (Cursor's context injection: nothing is interrupted, and
  // Cursor queues it by itself if the turn just ended or waits for the user).
  if (chat?.running && /RUNNING/.test(chat.status) && !force) {
    const injectionId = batchUuid(ids, 'steer');
    const r = await rpc(chat.pipe, 'SendAction', { sessionId: id, modelId, requestedModel, action: { injectContextAction: {
      injectionId, expectedRunId: chat.running, userContext: { userMessage: { text: lead + text, messageId: injectionId } } } } });
    if (r.ok && r.data?.turnId) return sent(r, chat.pipe);
    if (!r.status) return { ok: false, code: 0, out: r.error }; // no answer: it may have landed, so no second way now
  }
  let last = { ok: false, code: 0, out: 'Cursor is not running' };
  for (const pipe of chat ? [chat.pipe] : cursorPipes()) { // no list: try each daemon, it rejects unknown chats
    const r = await rpc(pipe, 'SendMessage', { sessionId: id, text, modelId, requestedModel, messageId: batchUuid(ids, force?.modelId) });
    if (r.ok && r.data?.turnId) return sent(r, pipe);
    last = { ok: false, code: r.status, out: [r.error, r.message].filter(Boolean).join(': ') || 'no turn id' };
  }
  return last;
}
// True if Cursor refused to run the turn: it ends at once as FAILED (model not on the plan, sign-in lost, …).
export async function cursorRefused({ pipe, turnId }, id) {
  const end = Date.now() + 30 * 60e3; // a queued turn waits for the one in front of it
  let since = 0, wait = 1000; // a waiting turn is asked about less and less often
  await sleep(2500);
  while (Date.now() < end) {
    const s = (await sessions(pipe, {}, 4000))?.find(x => x.sessionId === id);
    if (!s) return false; // Cursor closed or the chat is gone: nothing to conclude
    if (s.runningTurnId === turnId) { since ||= Date.now(); if (Date.now() - since > 5000) return false; } // really running
    // Left the queue: only an idle chat still shows this turn's outcome. If it moved on to another turn, assume it ran.
    else if (!s.queuedTurnIds?.includes(turnId)) return /IDLE/.test(s.status) && /FAILED/.test(s.lastTurnOutcome || '');
    await sleep(wait);
    wait = s.runningTurnId === turnId ? 1000 : Math.min(10000, wait + 1000);
  }
  return false;
}
