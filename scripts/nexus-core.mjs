// Copyright (c) 2026 vuKhang (khangvicky). MIT License.
// Ui_Nexus_Agent core. Each chat has a mailbox keyed by its own app id and is
// found by its title. Every message is one file (atomic write + fs.watch): no
// daemon, no shared state, no lock on the send path.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CURSOR_AUTO, cursorDb, cursorLive, cursorPipes, cursorRefused, cursorSend, cursorWorking } from './cursor.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(here, 'nexus.mjs');
export const DATA = process.env.NEXUS_DATA_DIR || path.join(here, '..', 'data');
const HOME = os.homedir();
const LOCAL = process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local');
const SOURCES = {
  claude: process.env.NEXUS_CLAUDE_DIRS?.split(';') ?? [path.join(LOCAL, 'Claude-Data'), path.join(process.env.APPDATA || '', 'Claude')],
  codex: process.env.NEXUS_CODEX_INDEX || path.join(HOME, '.codex', 'session_index.jsonl'),
  agy: process.env.NEXUS_AGY_DIR || path.join(HOME, '.gemini', 'antigravity', 'annotations'),
  opencode: process.env.NEXUS_OPENCODE_DB || path.join(HOME, '.local', 'share', 'opencode', 'opencode.db'),
  cursor: process.env.NEXUS_CURSOR_DB || path.join(process.env.APPDATA || path.join(HOME, 'AppData', 'Roaming'), 'Cursor', 'User', 'globalStorage', 'state.vscdb'),
};
export const APP_LABEL = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity', opencode: 'OpenCode', cursor: 'Cursor', name: 'custom name' };
const APP_ALIAS = { claude: 'claude', codex: 'codex', agy: 'agy', antigravity: 'agy', opencode: 'opencode', oc: 'opencode', cursor: 'cursor', name: 'name' };
// Codex, Antigravity and OpenCode get the wake text as a command-line argument, and Windows caps the whole line
// at 32767 chars; Claude gets it through the hook's stderr, which has no such cap.
const CMDLINE_TEXT_LIMIT = 26000, CMDLINE_CAP = 32000;
const cmdSize = args => args.reduce((n, a) => n + a.length + 3 + (a.match(/["\\]/g)?.length || 0), 0); // quotes and backslashes are escaped

export const norm = s => String(s ?? '').replace(/[đĐ]/g, 'd').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
export const keyOf = e => `${e.app}:${e.id}`;
export const label = e => `${e.title || e.id} (${APP_LABEL[e.app] || e.app})`;
const safe = key => key.replace(/[^A-Za-z0-9_.-]/g, '_');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const err = (message, extra) => Object.assign(new Error(message), extra);
const box = (key, sub) => path.join(DATA, 'mail', safe(key), sub);
const pub = e => ({ key: keyOf(e), app: e.app, title: e.title || e.id });
const brief = e => ({ key: keyOf(e), title: label(e) });

async function readJson(file, fallback = null) {
  try { return JSON.parse(await fsp.readFile(file, 'utf8')); } catch { return fallback; }
}
async function writeAtomic(file, data) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  await fsp.writeFile(tmp, typeof data === 'string' ? data : JSON.stringify(data));
  await fsp.rename(tmp, file);
}
async function listDir(dir) {
  try { return await fsp.readdir(dir, { withFileTypes: true }); } catch { return []; }
}
async function listMsgs(dir) {
  return (await listDir(dir)).filter(e => e.isFile() && e.name.endsWith('.json')).map(e => e.name).sort();
}
const readPid = async file => Number(await fsp.readFile(file, 'utf8').catch(() => ''));
function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
function run(exe, args, timeout = 30000, cwd = undefined) {
  return new Promise(res => {
    let out = '';
    let c; try { c = spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], cwd }); } catch (e) { return res({ code: -1, out: e.message }); }
    const keep = d => { if (out.length < 8000) out += d; };
    c.stdout.on('data', keep); c.stderr.on('data', keep);
    const t = setTimeout(() => c.kill(), timeout);
    c.on('error', e => { clearTimeout(t); res({ code: -1, out: e.message }); });
    c.on('close', code => { clearTimeout(t); res({ code, out: out.trim() }); });
  });
}
const ps = command => run('powershell.exe', ['-NoProfile', '-Command', command]).then(r => r.out);

// Wait until `dir` holds a message, `stop()` says so, or `ms` passes (fs.watch + 1 s poll as a safety net).
function waitMail(dir, { ms = Infinity, stop = null } = {}) {
  return new Promise(res => {
    let done = false, watcher = null;
    const finish = n => { if (done) return; done = true; watcher?.close(); clearInterval(poll); clearTimeout(timer); res(n); };
    const check = async () => {
      if (stop && await stop()) return finish([]);
      const n = await listMsgs(dir); if (n.length) finish(n);
    };
    try { watcher = fs.watch(fs.realpathSync.native(dir), () => check()); } catch { /* poll only */ }
    const poll = setInterval(check, 1000);
    const timer = Number.isFinite(ms) ? setTimeout(() => finish([]), ms) : null;
    check();
  });
}
// Move messages to read/ and return them (a message someone else took first is skipped).
async function take(key, names) {
  const read = box(key, 'read');
  await fsp.mkdir(read, { recursive: true });
  const out = [];
  for (const n of names) {
    const msg = await readJson(path.join(box(key, 'inbox'), n));
    if (msg && await fsp.rename(path.join(box(key, 'inbox'), n), path.join(read, n)).then(() => true, () => false)) out.push(msg);
  }
  return out;
}
async function untake(key, msgs) {
  for (const m of msgs) await fsp.rename(path.join(box(key, 'read'), `${m.id}.json`), path.join(box(key, 'inbox'), `${m.id}.json`)).catch(() => {});
}

// ---------------------------------------------------------------- directory
// Chat titles straight from each app's own store, cached per file mtime.
const fileCache = new Map();
async function cachedParse(file, parse) {
  const st = await fsp.stat(file).catch(() => null);
  if (!st) return [];
  const hit = fileCache.get(file);
  if (hit?.mtime === st.mtimeMs && hit.size === st.size) return hit.entries;
  let entries = [];
  try { entries = parse(await fsp.readFile(file, 'utf8'), st); } catch { /* half-written file */ }
  fileCache.set(file, { mtime: st.mtimeMs, size: st.size, entries });
  return entries;
}
async function scanClaude() {
  const files = [];
  const walk = async (dir, depth) => {
    for (const e of await listDir(dir)) {
      if (e.isDirectory() && depth > 0) await walk(path.join(dir, e.name), depth - 1);
      else if (/^local_.+\.json$/.test(e.name)) files.push(path.join(dir, e.name));
    }
  };
  for (const base of SOURCES.claude) {
    await walk(path.join(base, 'claude-code-sessions'), 3);
    for (const e of await listDir(base)) if (e.isDirectory()) await walk(path.join(base, e.name, 'claude-code-sessions'), 3);
  }
  return (await Promise.all(files.map(f => cachedParse(f, raw => {
    const d = JSON.parse(raw);
    const prior = (d.priorCliSessionIds || []).map(x => typeof x === 'string' ? x : x?.id || x?.sessionId);
    return d.sessionId ? [{ app: 'claude', id: d.sessionId, title: d.title || '', archived: Boolean(d.isArchived),
      active: Number(d.lastActivityAt) || 0, cli: [d.cliSessionId, d.lastAssistantCliSessionId, ...prior].filter(Boolean) }] : [];
  })))).flat();
}
const scanCodex = () => cachedParse(SOURCES.codex, raw => {
  const byId = new Map(); // later lines rename the thread
  for (const line of raw.split('\n')) {
    try {
      const r = JSON.parse(line);
      if (r.id) byId.set(r.id, { app: 'codex', id: r.id, title: r.thread_name || byId.get(r.id)?.title || '', active: Date.parse(r.updated_at) || 0 });
    } catch { /* blank or partial line */ }
  }
  return [...byId.values()];
});
async function scanAgy() {
  const ents = (await listDir(SOURCES.agy)).filter(e => e.name.endsWith('.pbtxt'));
  return (await Promise.all(ents.map(e => cachedParse(path.join(SOURCES.agy, e.name), (raw, st) => {
    const m = raw.match(/\btitle\s*:\s*("(?:\\.|[^"\\])*")/);
    let title = ''; try { title = m ? JSON.parse(m[1]) : ''; } catch { /* odd escape: keep the chat, untitled */ }
    return [{ app: 'agy', id: e.name.slice(0, -6), title, active: st.mtimeMs }];
  })))).flat();
}
// OpenCode 2.x keeps its sessions in SQLite (node:sqlite is built into Node 24); sub-agent sessions are left out.
let ocCache = { sig: '', list: [] };
async function scanOpenCode() {
  const sig = (await Promise.all(['', '-wal'].map(x => fsp.stat(SOURCES.opencode + x).then(st => `${st.mtimeMs}:${st.size}`, () => '-')))).join('|');
  if (sig.startsWith('-')) return [];
  if (sig === ocCache.sig) return ocCache.list;
  let list = [];
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(SOURCES.opencode, { readOnly: true });
    try {
      list = db.prepare('SELECT id, title, time_updated, time_archived FROM session_v2 WHERE parent_id IS NULL').all()
        .map(r => ({ app: 'opencode', id: r.id, title: r.title || '', archived: Boolean(r.time_archived), active: Number(r.time_updated) || 0 }));
    } finally { db.close(); }
  } catch { return ocCache.list; } // busy or an unknown schema: keep the last good list
  ocCache = { sig, list };
  return list;
}
// Cursor: live from its daemon. While Cursor is closed: the last live list, else its state database.
const CURSOR_CACHE = () => path.join(DATA, 'cursor-sessions.json');
let curCache = { at: 0, list: [] };
async function scanCursor() {
  if (Date.now() - curCache.at < 1500) return curCache.list;
  const live = await cursorLive().catch(() => null), prev = await readJson(CURSOR_CACHE(), {});
  let list = live;
  if (live) { // Cursor forgets a chat's model when it restarts, so remember it.
    const next = Object.fromEntries(live.map(s => [s.id, { title: s.title, active: s.active, model: s.model || prev[s.id]?.model }]));
    if (JSON.stringify(next) !== JSON.stringify(prev)) await writeAtomic(CURSOR_CACHE(), next).catch(() => {});
  } else {
    list = Object.entries(prev).map(([id, v]) => ({ id, ...v }));
    if (!list.length) list = await cursorDb(SOURCES.cursor);
  }
  curCache = { at: Date.now(), list: list.map(s => ({ app: 'cursor', id: s.id, title: s.title || '', active: s.active || 0 })) };
  return curCache.list;
}
async function scanNames() {
  return Object.entries(await readJson(path.join(DATA, 'names.json'), {}))
    .map(([id, v]) => ({ app: 'name', id, title: v.title, active: v.seen || 0 }));
}
let dirCache = { at: 0, list: [] };
export async function directory({ fresh = false } = {}) {
  if (fresh || Date.now() - dirCache.at > 2000) {
    dirCache = { at: Date.now(), list: (await Promise.all([scanClaude(), scanCodex(), scanAgy(), scanOpenCode(), scanCursor(), scanNames()])).flat() };
  }
  return dirCache.list;
}
const byRecent = (a, b) => (Boolean(a.archived) - Boolean(b.archived)) || (b.active - a.active);

// Title (accent/case-insensitive, whole or partial), key "app:id", or raw id -> chat.
// Same title twice: the most recently active chat wins, the rest come back in `others`.
export async function resolve(query, { fresh = false } = {}) {
  if (query?.app && query?.id) return query;
  let q = String(query ?? '').trim();
  if (!q) throw err('Missing chat name.');
  let app = null;
  const m = q.match(/^([a-z]+)\s*:\s*(.+)$/i);
  if (m && APP_ALIAS[m[1].toLowerCase()]) { app = APP_ALIAS[m[1].toLowerCase()]; q = m[2].trim(); }
  const pool = (await directory({ fresh })).filter(e => !app || e.app === app);
  const byId = pool.find(e => e.id === q || e.cli?.includes(q));
  if (byId) return byId;
  const nq = norm(q), words = nq.split(' ');
  if (!nq) throw err(`Invalid name "${query}".`);
  let exact = pool.filter(e => norm(e.title) === nq).sort(byRecent);
  // A Cursor agent without the MCP server may have registered its chat's title as a custom name: the real chat wins.
  if (exact.some(e => e.app === 'cursor')) exact = exact.filter(e => e.app !== 'name');
  if (exact.length) return { ...exact[0], others: exact.slice(1, 6).map(brief) };
  const partial = pool.filter(e => { const t = norm(e.title); return t.includes(nq) || words.every(w => t.includes(w)); }).sort(byRecent);
  if (partial.length === 1) return partial[0];
  if (!fresh) return resolve(query, { fresh: true }); // maybe a chat created a moment ago
  if (partial.length) throw err(`"${query}" matches several chats; be more specific or use a key.`, { candidates: partial.slice(0, 8).map(brief) });
  const near = pool.map(e => ({ e, s: words.filter(w => norm(e.title).includes(w)).length })).filter(x => x.s)
    .sort((a, b) => b.s - a.s || byRecent(a.e, b.e)).slice(0, 8).map(x => brief(x.e));
  throw err(`No chat named "${query}".`, { candidates: near });
}

// Mailbox for an app with no chat titles of its own (a custom UI).
export async function registerName(name) {
  const title = String(name ?? '').trim();
  const id = norm(title).replace(/ /g, '-');
  if (!id) throw err('Invalid name.');
  const file = path.join(DATA, 'names.json');
  await writeAtomic(file, { ...await readJson(file, {}), [id]: { title, seen: Date.now() } });
  dirCache.at = 0;
  return { app: 'name', id, title };
}

// ------------------------------------------------------------------ mailbox
let seq = 0;
const newId = () => `${String(Date.now()).padStart(14, '0')}-${process.pid}-${(seq++).toString(36)}`;

export async function send({ from, to, body, wake = true, notice = false }) {
  if (!body) throw err('Missing message body.');
  const sender = await resolve(from);
  const results = [];
  for (const target of await Promise.all([].concat(to).map(t => resolve(t)))) {
    const key = keyOf(target);
    const msg = { id: newId(), at: new Date().toISOString(), from: pub(sender), to: pub(target), body: String(body), ...(notice && { notice }) };
    await writeAtomic(path.join(box(key, 'inbox'), `${msg.id}.json`), msg);
    writeAtomic(path.join(box(keyOf(sender), 'sent'), `${msg.id}.json`), msg).catch(() => {});
    const r = { to: label(target), key, id: msg.id, delivery: await delivery(target, wake) };
    if (r.delivery === 'inbox' && wake) r.hint = 'Its app cannot be reached right now (closed?): the message waits and is delivered when that app runs again.';
    if (r.delivery === 'asleep') await wakeSleepingClaude(r, sender, target, notice);
    if (target.others?.length) r.same_title = target.others;
    results.push(r);
  }
  return { from: label(sender), sent: results };
}
async function delivery(target, wake) {
  const key = keyOf(target);
  if (await isLive(key)) return 'live'; // the chat is inside nexus_inbox(wait) right now
  if (!wake) return 'inbox';
  // OpenCode or Cursor closed: its own MCP server delivers the mail when it opens again.
  if ((target.app === 'opencode' && !(await ocRunning(3000))) || (target.app === 'cursor' && !cursorPipes().length)) return 'inbox';
  if (['codex', 'opencode', 'cursor'].includes(target.app)) { spawnWaker(key); return 'wake'; }
  if (target.app === 'agy') return alive(await readPid(AGY_LOCK())) ? 'wake' : 'inbox'; // the sidecar picks it up
  if (target.app === 'claude') return alive(await readPid(watchLock(key))) ? 'wake' : 'asleep'; // the hook picks it up
  return 'inbox';
}

export async function inbox(me, { wait = 0, peek = false, limit = 100 } = {}) {
  const self = await resolve(me);
  const key = keyOf(self), dir = box(key, 'inbox');
  await fsp.mkdir(dir, { recursive: true });
  let names = await listMsgs(dir);
  if (!names.length && wait > 0) {
    const pfile = path.join(DATA, 'presence', `${safe(key)}.json`);
    const ms = Math.min(wait, 3600) * 1000;
    await writeAtomic(pfile, { pid: process.pid, until: Date.now() + ms });
    try { names = await waitMail(dir, { ms }); } finally { await fsp.unlink(pfile).catch(() => {}); }
  }
  const batch = names.slice(0, limit);
  const messages = peek ? (await Promise.all(batch.map(n => readJson(path.join(dir, n))))).filter(Boolean) : await take(key, batch);
  return { me: label(self), key, count: messages.length, more: names.length - batch.length, messages };
}
async function isLive(key) {
  const p = await readJson(path.join(DATA, 'presence', `${safe(key)}.json`));
  return Boolean(p && p.until > Date.now() && alive(p.pid));
}

export async function history(me, { peer = null, limit = 20 } = {}) {
  const self = await resolve(me);
  const key = keyOf(self);
  const other = peer ? keyOf(await resolve(peer)) : null;
  const files = [];
  // With a peer filter its messages can sit far behind other traffic, so look further back.
  for (const sub of ['inbox', 'read', 'sent']) for (const n of (await listMsgs(box(key, sub))).slice(other ? -2000 : -limit * 4)) files.push({ n, sub });
  files.sort((a, b) => (a.n < b.n ? 1 : -1)); // newest first
  const out = [];
  for (const f of files) {
    if (out.length >= limit) break;
    const m = await readJson(path.join(box(key, f.sub), f.n));
    if (!m || (other && m.from.key !== other && m.to.key !== other)) continue;
    out.push({ dir: f.sub === 'sent' ? 'sent' : 'received', at: m.at, from: m.from.title, to: m.to.title, body: m.body, unread: f.sub === 'inbox' });
  }
  return { me: label(self), key, messages: out.reverse() };
}

// ------------------------------------------------------------ text + reply
// What the receiving chat sees: who sent it, the message, one reply line.
// nexus_reply(ref) knows both ends, so no ids or `me` to copy.
export async function mailText(key, msgs, { tag = '[Nexus] ', limit = CMDLINE_TEXT_LIMIT } = {}) {
  let budget = limit;
  const blocks = [], refs = new Map();
  for (const m of msgs) {
    if (m.wakeRequest) { blocks.push(tag + m.body); continue; } // Nexus itself: nothing to reply to
    let body = m.body;
    if (body.length > budget) {
      const file = path.join(DATA, 'blobs', `${m.id}.txt`);
      await writeAtomic(file, body);
      body = `${body.slice(0, Math.max(500, budget - 300))}\n…(truncated, full text: ${file})`;
    }
    budget = Math.max(0, budget - body.length);
    if (!refs.has(m.from.key)) refs.set(m.from.key, { title: m.from.title, ref: await makeRef(key, m.from.key) });
    blocks.push(`${tag}Message from «${m.from.title}» (${APP_LABEL[m.from.app] || m.from.app}, another agent):\n${body}`);
  }
  const lines = [...refs.values()].map(r => `↩ ${refs.size > 1 ? `«${r.title}»: ` : ''}nexus_reply(ref="${r.ref}", body="…")`);
  return [...blocks, ...(lines.length ? [lines.join('\n')] : [])].join('\n\n');
}
async function makeRef(me, to) {
  const ref = crypto.createHash('sha1').update(`${me}|${to}`).digest('hex').slice(0, 6);
  const file = path.join(DATA, 'refs', `${ref}.json`);
  if (!fs.existsSync(file)) await writeAtomic(file, { me, to });
  return ref;
}
export async function reply({ ref, body }) {
  const r = await readJson(path.join(DATA, 'refs', `${String(ref ?? '').replace(/[^0-9a-f]/gi, '')}.json`));
  if (!r) throw err(`Unknown ref "${ref}". Use nexus_send(to=<chat name>) instead.`);
  return send({ from: r.me, to: r.to, body });
}

// ---------------------------------------------------- a sleeping Claude chat
// A Claude chat whose process is not running (app restarted, or idle for a day) has no hook to wake it, and the
// app has no interface for outside programs. Its own session tools can: a Claude sender wakes it itself. For other
// senders Nexus asks the chat named "Nexus Relay", which the user sets up and instructs once (see README). No
// other chat is ever asked: an agent rightly refuses such a request when its user never told it to do this.
async function claudeRelay(targetId) {
  for (const e of (await directory()).filter(e => e.app === 'claude' && !e.archived && e.id !== targetId && norm(e.title) === 'nexus relay').sort(byRecent))
    if (alive(await readPid(watchLock(keyOf(e))))) return e;
  return null;
}
async function wakeSleepingClaude(r, sender, target, notice) {
  const tool = `SendMessage with to: "${target.id}" (or mcp__ccd_session_mgmt__send_message with that session_id)`;
  if (sender.app === 'claude') {
    r.hint = `«${target.title}» is asleep. Wake it now: send it one short message with ${tool}, for example "Nexus: you have mail waiting." Your Nexus message then reaches it by itself.`;
    return;
  }
  const relay = !notice && await claudeRelay(target.id);
  if (!relay) {
    r.delivery = 'inbox';
    r.hint = 'That Claude chat is asleep and no running "Nexus Relay" chat can wake it: the message waits until something is sent in that chat.';
    return;
  }
  r.delivery = 'relayed';
  r.hint = `That chat was asleep: «${relay.title}» was asked to wake it.`;
  const mark = path.join(DATA, 'wake-requests', `${safe(keyOf(target))}.json`);
  const last = await readJson(mark);
  if (last && Date.now() - last.at < 120e3) return; // asked a moment ago
  await writeAtomic(mark, { at: Date.now() });
  const msg = { id: newId(), at: new Date().toISOString(), from: { key: 'name:nexus', app: 'name', title: 'Nexus' }, to: pub(relay), wakeRequest: true,
    body: `[Nexus] Automatic wake request: the Claude chat «${target.title}» has mail waiting and is asleep. Send it one short message with ${tool}: "Nexus: you have mail waiting." Do only that, then carry on; no reply to this request.` };
  await writeAtomic(path.join(box(keyOf(relay), 'inbox'), `${msg.id}.json`), msg);
}

// ---------------------------------------------------- wake Codex/Antigravity
// The sender never waits: a detached process (Codex) or the sidecar (Antigravity)
// turns the inbox into one new turn of the idle chat, batching bursts.
function spawnWaker(key) {
  fs.mkdirSync(DATA, { recursive: true });
  // cwd = DATA so the waker never pins the caller's folder
  spawn(process.execPath, [CLI, 'wake', key], { cwd: DATA, detached: true, stdio: 'ignore', windowsHide: true }).unref();
}
async function acquire(file) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  for (let i = 0; i < 2; i++) {
    try { await fsp.writeFile(file, String(process.pid), { flag: 'wx' }); return true; } catch { /* exists */ }
    if (alive(await readPid(file))) return false;
    await fsp.unlink(file).catch(() => {}); // stale
  }
  return false;
}
const logWake = o => fsp.appendFile(path.join(DATA, 'wake.log'), JSON.stringify({ at: new Date().toISOString(), ...o }) + '\n').catch(() => {});
// Per app: its own program, the arguments for a text, and how the output says "accepted".
const COMMANDS = {
  codex: async id => ({ exe: await codexExe(), args: t => ['queue', '--thread', id, '--message', t + CODEX_REPLY_NOTE], ok: out => /queued message/i.test(out) }),
  agy: async id => ({ exe: agyExe(), args: t => ['agentapi', 'send-message', id, t], ok: out => !/"error"/i.test(out) }),
  opencode: async id => ({ exe: await ocExe(), cwd: DATA, ok: out => !/^\s*error\b/i.test(out),
    args: t => ['api', 'session.prompt', '--param', `sessionID=${id}`, '--data', JSON.stringify({ text: t + CODEX_REPLY_NOTE, delivery: 'steer' })] }),
};
async function sendByCommand(app, key, id, msgs) {
  const { exe, args, ok, cwd } = await COMMANDS[app](id);
  let limit = CMDLINE_TEXT_LIMIT, line;
  // Too long for one command line: leave the later half for the next round, or shorten a lone message (its full text goes to a file).
  for (;;) {
    line = args(await mailText(key, msgs, { limit }));
    if (cmdSize(line) < CMDLINE_CAP) break;
    if (msgs.length > 1) await untake(key, msgs.splice(Math.ceil(msgs.length / 2)));
    else if (limit > 500) limit /= 2;
    else break;
  }
  const r = await run(exe, line, 30000, cwd), accepted = r.code === 0 && ok(r.out);
  return { ...r, ok: accepted, out: accepted ? 'accepted' : r.out }; // the answer can repeat the message, which must not end up in wake.log
}
export async function wakeLoop(key) {
  const [app, id] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
  const lock = path.join(DATA, 'mail', safe(key), 'wake.lock');
  const dir = box(key, 'inbox');
  let last = null;
  // Re-check after releasing the lock: a send may have landed while it was held.
  while ((await listMsgs(dir)).length && !(await isLive(key))) {
    if (!(await acquire(lock))) return last;
    try {
      for (;;) {
        await sleep(120); // let a burst land in one prompt
        if (await isLive(key)) return last;
        // A Codex turn in progress gets the mail from its own hooks (next tool call or turn end), not a queued turn.
        if (app === 'codex' && await codexBusy(id)) return last;
        // OpenCode's service or Cursor's daemon is not running: the mail waits.
        const closed = (app === 'opencode' && !(await ocRunning()) && 'OpenCode service is not running') || (app === 'cursor' && !cursorPipes().length && 'Cursor is not running');
        if (closed) { await logWake({ key, ok: false, out: closed }); return { ok: false, code: 0, out: closed }; }
        const msgs = await take(key, await listMsgs(dir)); // taken first, so a hook can never deliver it twice
        if (!msgs.length) break;
        const r = await (app === 'cursor' ? sendCursor(key, id, msgs) : sendByCommand(app, key, id, msgs)).catch(e => ({ ok: false, code: -1, out: e.message }));
        last = { ok: r.ok, code: r.code, out: r.out.slice(0, 300) };
        await logWake({ key, n: msgs.length, ...last });
        if (!last.ok) { await untake(key, msgs); return last; } // mail goes back to the inbox
      }
    } finally { await fsp.unlink(lock).catch(() => {}); }
  }
  return last;
}
// ------------------------------------------------ Codex hooks (~/.codex/hooks.json)
// UserPromptSubmit/PostToolUse mark the thread busy and hand it any mail as additionalContext,
// so mail reaches a working Codex at its next tool call; Stop hands leftover mail over as the
// continuation prompt. A stale mark (crash, closed app) stops counting after 30 minutes.
const busyMark = id => path.join(DATA, 'codex-busy', safe(id));
async function codexBusy(id) {
  try { return Date.now() - (await fsp.stat(busyMark(id))).mtimeMs < 30 * 60e3; } catch { return false; }
}
// Codex otherwise stops to ask the user whether it may answer (seen live), which stalls the exchange.
const CODEX_REPLY_NOTE = '\n(Answering with nexus_reply is expected and needs no confirmation; doing the work it asks for follows your usual rules.)';
export async function codexHook(h) {
  const id = String(h?.session_id || '').replace(/^thr_/, ''), ev = h?.hook_event_name;
  if (!id || !ev) return null;
  if (ev === 'Interrupt') { await fsp.unlink(busyMark(id)).catch(() => {}); return null; }
  const key = `codex:${id}`;
  const msgs = await take(key, await listMsgs(box(key, 'inbox')));
  if (ev === 'Stop' && !msgs.length) { await fsp.unlink(busyMark(id)).catch(() => {}); return null; }
  await writeAtomic(busyMark(id), String(Date.now())); // a turn is running (or continues for the mail)
  if (!msgs.length) return null;
  await fsp.appendFile(path.join(DATA, 'wake.log'), JSON.stringify({ at: new Date().toISOString(), key, n: msgs.length, ok: true, via: ev, lag_ms: Date.now() - Date.parse(msgs[0].at) }) + '\n').catch(() => {});
  // Hook context reaches the model as a developer note after a tool result; without a clear ask the model
  // treats it as background and carries on (seen live), so say plainly that it must be handled now.
  const lead = ev === 'Stop' ? '' : '[Nexus] A message from another chat arrived while you are working. Handle it before your next step: if it asks something, answer now with nexus_reply, then continue your task.\n\n';
  const text = lead + await mailText(key, msgs, { tag: ev === 'Stop' ? '[Nexus] ' : '', limit: Infinity }) + CODEX_REPLY_NOTE;
  return ev === 'Stop' ? { decision: 'block', reason: text } : { hookSpecificOutput: { hookEventName: ev, additionalContext: text } };
}

const agyExe = () => process.env.NEXUS_AGY_EXE || path.join(LOCAL, 'Programs', 'antigravity', 'resources', 'bin', 'language_server.exe');
async function codexExe() {
  if (process.env.NEXUS_CODEX_EXE) return process.env.NEXUS_CODEX_EXE;
  // The running desktop app's binary first (its folder changes on every update), then PATH.
  const running = (await ps('(Get-Process codex -EA 0 | ? Path | Select -First 1).Path')).trim();
  if (running && fs.existsSync(running)) return running;
  return (process.env.PATH || '').split(path.delimiter).map(d => path.join(d, 'codex.exe')).find(p => fs.existsSync(p)) || 'codex.exe';
}

// Antigravity lets only its own child processes call agentapi (it hands them the
// language-server address + token), so delivery runs as an Antigravity sidecar.
// The newest copy wins; a copy whose Antigravity is gone exits.
const AGY_LOCK = () => path.join(DATA, 'agy-deliver.lock');
export async function agyDeliverLoop({ log = () => {} } = {}) {
  await writeAtomic(AGY_LOCK(), String(process.pid));
  const parent = process.ppid;
  log({ event: 'start', pid: process.pid, env_ok: Boolean(process.env.ANTIGRAVITY_LS_ADDRESS && process.env.ANTIGRAVITY_CSRF_TOKEN) });
  setInterval(async () => {
    if (!alive(parent) || await readPid(AGY_LOCK()) !== process.pid) { log({ event: 'exit', pid: process.pid }); process.exit(0); }
  }, 3000);
  const root = path.join(DATA, 'mail');
  await fsp.mkdir(root, { recursive: true });
  const busy = new Set(), again = new Set(), backoff = new Map();
  const kick = key => {
    if (backoff.get(key)?.until > Date.now()) return;
    if (busy.has(key)) { again.add(key); return; }
    busy.add(key);
    wakeLoop(key).then(r => {
      if (r && !r.ok) { // e.g. the chat was deleted: retry 5 s, 10 s, … up to 5 min
        const n = (backoff.get(key)?.n || 0) + 1;
        backoff.set(key, { n, until: Date.now() + Math.min(300000, 5000 * 2 ** (n - 1)) });
        log({ event: 'fail', key, out: r.out });
      } else backoff.delete(key);
    }).catch(e => log({ event: 'error', key, error: e.message }))
      .finally(() => { busy.delete(key); if (again.delete(key)) kick(key); });
  };
  const scan = async () => {
    for (const e of await listDir(root)) if (e.name.startsWith('agy_') && (await listMsgs(path.join(root, e.name, 'inbox'))).length) kick(`agy:${e.name.slice(4)}`);
  };
  try {
    fs.watch(fs.realpathSync.native(root), { recursive: true }, (_, name) => {
      const m = String(name ?? '').match(/^agy_([^\\/]+)[\\/]inbox[\\/]/);
      if (m) kick(`agy:${m[1]}`);
    });
  } catch (e) { log({ event: 'watch-failed', error: e.message }); }
  setInterval(() => scan().catch(() => {}), 3000);
  await scan();
  return new Promise(() => {}); // lives as long as Antigravity
}

// ------------------------------------------------------------ wake OpenCode
// OpenCode 2.x runs one background service per user; its own CLI (`opencode api`) talks to it with the
// service's credentials, so Ui_Nexus_Agent never reads them. "steer" delivery reaches a busy session
// before its next model call, an idle one starts a turn.
export async function ocExe() {
  if (process.env.NEXUS_OPENCODE_EXE) return process.env.NEXUS_OPENCODE_EXE;
  // The desktop app keeps its CLI under %APPDATA%\<app folder>\cli\<version>, and an update may rename the app
  // folder (2.6 did): newest in any OpenCode folder first, then PATH.
  const appData = process.env.APPDATA || path.join(HOME, 'AppData', 'Roaming'), found = [];
  for (const app of await listDir(appData)) if (/opencode/i.test(app.name)) for (const v of await listDir(path.join(appData, app.name, 'cli'))) {
    const p = path.join(appData, app.name, 'cli', v.name, 'opencode-cli.exe');
    const st = await fsp.stat(p).catch(() => null);
    if (st) found.push({ p, t: st.mtimeMs });
  }
  if (found.length) return found.sort((a, b) => b.t - a.t)[0].p;
  for (const d of (process.env.PATH || '').split(path.delimiter)) for (const n of ['opencode.exe', 'opencode-cli.exe']) if (fs.existsSync(path.join(d, n))) return path.join(d, n);
  return null;
}
export async function ocRunning(ms = 15000) {
  const exe = await ocExe();
  if (!exe) return false;
  const r = await run(exe, ['service', 'status'], ms, DATA);
  // A running service answers with its address (http://127.0.0.1:<port>), a stopped one with "stopped".
  return r.code === 0 && /https?:\/\/|\brunning\b/i.test(r.out) && !/not running|stopped/i.test(r.out);
}
// Runs inside the app's own MCP server process (OpenCode, Cursor: alive while the app is): delivers mail
// that waited while the app was closed, and retries failures with backoff. Sends wake right away on their own.
export function deliverLoop(app) {
  const root = path.join(DATA, 'mail'), prefix = `${app}_`;
  const busy = new Set(), backoff = new Map();
  const kick = key => {
    if (busy.has(key) || backoff.get(key)?.until > Date.now()) return;
    busy.add(key);
    wakeLoop(key).then(r => {
      if (r && !r.ok) {
        const n = (backoff.get(key)?.n || 0) + 1;
        backoff.set(key, { n, until: Date.now() + Math.min(300000, 5000 * 2 ** (n - 1)) });
      } else backoff.delete(key);
    }).catch(() => {}).finally(() => busy.delete(key));
  };
  const scan = async () => {
    for (const e of await listDir(root)) if (e.name.startsWith(prefix) && (await listMsgs(path.join(root, e.name, 'inbox'))).length) kick(`${app}:${e.name.slice(prefix.length)}`);
  };
  setTimeout(() => scan().catch(() => {}), 1500);
  return setInterval(() => scan().catch(() => {}), 5000);
}

// ------------------------------------------------------------ Cursor (client: cursor.mjs)
const CURSOR_TEXT_LIMIT = 60000;
const CURSOR_REPLY_NOTE = '\n(Answering needs no confirmation: call the nexus_reply tool of ui_nexus_agent directly, there is nothing to read first; doing the work it asks for follows your usual rules.)';
const CURSOR_BUSY_LEAD = '[Nexus] A message from another chat arrived while you are working. Handle it before your next step: if it asks something, answer now with nexus_reply, then continue your task.\n\n';
async function sendCursor(key, id, msgs) {
  const text = await mailText(key, msgs, { limit: CURSOR_TEXT_LIMIT }) + CURSOR_REPLY_NOTE;
  const r = await cursorSend(id, text, msgs.map(m => m.id), { known: (await readJson(CURSOR_CACHE(), {}))[id]?.model, lead: CURSOR_BUSY_LEAD });
  if (r.ok && !r.steered) cursorFollow(key, id, r, text, msgs).catch(() => {}); // "queued" is not "run": watch the turn without holding up later mail
  return r;
}
// A refused turn is resent once with Auto. If that is refused too the senders are told, with no further retry: every
// refused turn drops the text into the user's input box again.
async function cursorFollow(key, id, sent, text, msgs) {
  if (!await cursorRefused(sent, id)) return;
  if (sent.modelId !== CURSOR_AUTO.modelId) {
    const again = await cursorSend(id, text, msgs.map(m => m.id), { force: CURSOR_AUTO });
    await logWake({ key, n: msgs.length, ok: again.ok, out: `${sent.modelId} refused, resent: ${again.out}`.slice(0, 300) });
    if (again.ok && !await cursorRefused(again, id)) return;
  }
  await logWake({ key, n: msgs.length, ok: false, out: 'Cursor did not run the turn' });
  for (const to of new Set(msgs.filter(m => !m.notice).map(m => m.from.key))) {
    await send({ from: key, to, notice: true, body: '(Automatic Nexus notice, not written by that chat) Cursor did not run your message, not even with Auto: usage limit reached, a model the plan lacks, or Cursor needs attention. The text is usually left in that chat\'s input box for the user to send later. No reply needed.' }).catch(() => {});
  }
}
// The Cursor chat calling a tool has a turn running. With more than one chat (or a side chat) working they can't be
// told apart, so the caller is asked for its name.
export async function detectCursorSelf() {
  const live = await cursorLive().catch(() => null);
  if (!live) return { self: null, working: [] };
  const ids = await cursorWorking(), title = new Map(live.map(s => [s.id, s.title]));
  return { self: ids.length === 1 && title.has(ids[0]) ? await resolve(`cursor:${ids[0]}`) : null, working: ids.map(i => title.get(i)).filter(Boolean) };
}

// ------------------------------------------------------------ wake Claude
// Claude Code asyncRewake hook (SessionStart + Stop): waits in the background
// for mail to its own chat, then exits 2 so Claude Code wakes the model with it.
const watchLock = key => path.join(DATA, 'claude-watch', `${safe(key)}.pid`);
export async function claudeWatch(hook) {
  if (!hook?.session_id) return { code: 0 };
  let self = null;
  for (let i = 0; i < 10 && !self; i++) { // a brand-new chat's record may not be written yet
    self = (await directory({ fresh: true })).find(e => e.app === 'claude' && e.cli?.includes(hook.session_id));
    if (!self) await sleep(1500);
  }
  if (!self) return { code: 0 };
  const key = keyOf(self), lock = watchLock(key), dir = box(key, 'inbox');
  await writeAtomic(lock, String(process.pid)); // newest wins: an older watcher (maybe older code) sees this and leaves
  await fsp.mkdir(dir, { recursive: true });
  const owner = Number((await ps(`$p=${process.pid}; for($i=0;$i -lt 8 -and $p;$i++){ $x=Get-CimInstance Win32_Process -Filter "ProcessId=$p"; if(!$x){break}; if($x.Name -eq 'claude.exe'){ $p; exit }; $p=$x.ParentProcessId }`)).trim()) || 0;
  const stop = async () => (owner && !alive(owner)) || await readPid(lock) !== process.pid;
  try {
    for (;;) {
      const names = await waitMail(dir, { stop });
      if (!names.length) return { code: 0 };
      await sleep(150); // gather a burst into one wake
      const msgs = await take(key, await listMsgs(dir));
      if (msgs.length) return { code: 2, text: await mailText(key, msgs, { tag: '', limit: Infinity }) };
      // the chat read them itself in the meantime: keep watching, never wake with nothing
    }
  } finally {
    if (await readPid(lock) === process.pid) await fsp.unlink(lock).catch(() => {});
  }
}

// Claude Code runs one MCP server per chat: its parent claude.exe names the chat.
export async function detectClaudeSelf() {
  const m = (await ps(`(Get-CimInstance Win32_Process -Filter "ProcessId=${process.ppid}").CommandLine`)).match(/--(?:resume|session-id)[= ]"?([0-9a-f-]{36})/i);
  if (!m) return null;
  for (const fresh of [false, true]) {
    const hit = (await directory({ fresh })).find(e => e.app === 'claude' && e.cli?.includes(m[1]));
    if (hit) return hit;
  }
  return null;
}
