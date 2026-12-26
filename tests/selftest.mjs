// Copyright (c) 2026 vuKhang (khangvicky). MIT License.
// Isolated self-test: fake chat stores and fake app programs, never touches real chats.
//   node tests/selftest.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(here, '..', 'scripts', 'nexus.mjs');
const MCP = path.join(here, '..', 'scripts', 'nexus-mcp.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-test-'));
const agyDir = path.join(tmp, 'annotations');
fs.mkdirSync(agyDir);
const agyId = '11111111-2222-3333-4444-555555555555';
fs.writeFileSync(path.join(agyDir, `${agyId}.pbtxt`), 'title: "Phân tích dữ liệu"\n');
fs.writeFileSync(path.join(tmp, 'codex.jsonl'), JSON.stringify({ id: 'aaaaaaaa-0000-0000-0000-000000000001', thread_name: 'Kiểm tra bảo mật', updated_at: new Date().toISOString() }) + '\n');
fs.mkdirSync(path.join(tmp, 'data'));
fs.writeFileSync(path.join(tmp, 'data', 'agentapi'), `require('fs').appendFileSync(${JSON.stringify(path.join(tmp, 'woken.log'))}, JSON.stringify(process.argv.slice(2))+'\\n'); console.log('{}');`);
fs.mkdirSync(path.join(tmp, 'claude', 'claude-code-sessions', 'a'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'claude', 'claude-code-sessions', 'a', 'local_c1.json'), JSON.stringify({ sessionId: 'local_c1', cliSessionId: 'sid-c1', title: 'Phiên Claude thử', lastActivityAt: Date.now() }));
// OpenCode 2.x: sessions in SQLite; its CLI (`service status`, `api session.prompt`) is faked by scripts in data/.
const ocDb = new DatabaseSync(path.join(tmp, 'opencode.db'));
ocDb.exec('CREATE TABLE session_v2 (id TEXT PRIMARY KEY, title TEXT, parent_id TEXT, time_updated INTEGER, time_archived INTEGER)');
ocDb.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?)').run('ses_oc1', 'Trợ lý OpenCode', null, Date.now(), null);
ocDb.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?)').run('ses_oc2', 'Tác tử con ẩn', 'ses_oc1', Date.now(), null);
ocDb.close();
const ocLog = path.join(tmp, 'oc.log');
const ocService = state => fs.writeFileSync(path.join(tmp, 'data', 'service'), `console.log(${JSON.stringify(state)})`);
ocService('http://127.0.0.1:28894'); // what the real CLI prints while the service runs
fs.writeFileSync(path.join(tmp, 'data', 'api'), `require('fs').appendFileSync(${JSON.stringify(ocLog)}, JSON.stringify(process.argv.slice(2))+'\\n'); console.log(JSON.stringify({ data: { id: 'msg_1', text: process.argv.at(-1) } }));`); // like the real one, repeats the message
// Codex: `codex queue` is faked by data/queue.
const cxLog = path.join(tmp, 'codex.log');
fs.writeFileSync(path.join(tmp, 'data', 'queue'), `require('fs').appendFileSync(${JSON.stringify(cxLog)}, JSON.stringify(process.argv.slice(2))+'\\n'); console.log('Queued message 1 for thread x.');`);
const env = { ...process.env, NEXUS_DATA_DIR: path.join(tmp, 'data'), NEXUS_AGY_DIR: agyDir, NEXUS_CODEX_INDEX: path.join(tmp, 'codex.jsonl'),
  NEXUS_CLAUDE_DIRS: path.join(tmp, 'claude'), NEXUS_AGY_EXE: process.execPath, NEXUS_CODEX_EXE: process.execPath,
  NEXUS_OPENCODE_DB: path.join(tmp, 'opencode.db'), NEXUS_OPENCODE_EXE: process.execPath,
  NEXUS_CURSOR_PIPE: '', NEXUS_CURSOR_DB: path.join(tmp, 'none') }; // Cursor has its own test: cursortest.mjs

const run = (args, opts = {}) => new Promise(res => {
  const c = spawn(process.execPath, [CLI, ...args], { env, cwd: tmp, ...opts });
  let o = ''; c.stdout.on('data', d => { o += d; }); c.on('close', code => { try { res(JSON.parse(o)); } catch { res({ raw: o, code }); } });
});
let failed = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); if (!ok) failed++; };

await run(['name', 'Trợ lý A']);
await run(['name', 'Giao diện B']);

// 1. name lookup across apps, diacritics-insensitive
const f1 = await run(['find', 'phan tich du lieu']);
check(f1.match?.key === `agy:${agyId}`, `find an Antigravity chat by title without accents → ${f1.match?.key}`);
const f2 = await run(['find', 'codex: kiểm tra bảo mật']);
check(f2.match?.key?.startsWith('codex:'), `find a Codex chat by title → ${f2.match?.key}`);
await run(['name', 'Nhắn Phiên Claude thử bên Claude']); // contains every word of "Phiên Claude thử (Claude)"
const f3 = await run(['find', 'Phiên Claude thử (Claude)']), f4 = await run(['find', 'claude: Phiên Claude thử (Claude)']), f5 = await run(['find', 'Trợ lý A (custom name)']);
check([f3, f4].every(f => f.match?.key === 'claude:local_c1') && f5.match?.title === 'Trợ lý A (custom name)', `a name as Nexus prints it, "Title (App)", finds that chat → ${f3.match?.key}`);
await run(['name', 'Ghi chú (Claude)']);
const f6 = await run(['find', 'Ghi chú (Claude)']);
check(f6.match?.key?.startsWith('name:'), 'a title that really ends in "(Claude)" still wins');

// 2. live latency: B waits, A sends
const waiter = run(['inbox', '--me', 'Giao diện B', '--wait', '20']);
await new Promise(r => setTimeout(r, 600));
const t0 = Date.now();
const s = await run(['send', '--me', 'Trợ lý A', '--to', 'giao dien b', '--body', 'xin chào']);
const got = await waiter;
const latency = Date.now() - t0;
check(s.sent?.[0]?.delivery === 'live' && got.messages?.[0]?.body === 'xin chào', `instant while waiting: ${latency} ms (including node startup to send)`);

// 3. burst: 4 senders × 100 messages, nothing lost, nothing duplicated
const bursts = [];
for (let p = 0; p < 4; p++) bursts.push((async () => {
  for (let i = 0; i < 100; i += 25) await Promise.all(Array.from({ length: 25 }, (_, j) => run(['send', '--me', 'Trợ lý A', '--to', 'Giao diện B', '--body', `p${p}-${i + j}`, '--no-wake'])));
})());
const tb = Date.now();
await Promise.all(bursts);
const burstMs = Date.now() - tb;
const box = await run(['inbox', '--me', 'Giao diện B']);
const bodies = new Set(box.messages?.map(m => m.body));
check(box.count === 100 && box.more === 300 && bodies.size === 100, `burst of 400 messages in ${burstMs} ms, first read got ${box.count}`);
let total = box.count;
for (;;) { const b = await run(['inbox', '--me', 'Giao diện B']); if (!b.count) break; total += b.count; }
check(total === 400, `nothing lost: received ${total}/400`);

// 4. waking an idle Antigravity chat: the sidecar deliverer (fake binary + fake env), burst coalesced
const queued = await run(['send', '--me', 'Trợ lý A', '--to', 'Phân tích dữ liệu', '--body', 'việc 0']);
check(queued.sent?.[0]?.delivery === 'inbox' && queued.sent[0].hint, 'Antigravity closed: message waits, with a clear hint');
const deliverer = spawn(process.execPath, [CLI, 'agy-deliver'], { env: { ...env, ANTIGRAVITY_LS_ADDRESS: 'x', ANTIGRAVITY_CSRF_TOKEN: 'x' }, cwd: path.join(tmp, 'data'), stdio: 'ignore' });
await new Promise(r => setTimeout(r, 800));
for (let i = 1; i < 3; i++) await run(['send', '--me', 'Trợ lý A', '--to', 'Phân tích dữ liệu', '--body', `việc ${i}`]);
await new Promise(r => setTimeout(r, 2500));
const woken = fs.existsSync(path.join(tmp, 'woken.log')) ? fs.readFileSync(path.join(tmp, 'woken.log'), 'utf8').trim().split('\n').map(l => JSON.parse(l)) : [];
const allText = woken.map(w => w[2]).join('\n');
check(woken.length >= 1 && woken.length <= 3 && woken.every(w => w[0] === 'send-message' && w[1] === agyId) && [0, 1, 2].every(i => allText.includes(`việc ${i}`)),
  `idle chat woken: ${woken.length} wake(s) for 3 messages`);
// a newer sidecar (Antigravity restarted) takes over and the old one leaves by itself
let oldExited = false;
deliverer.on('exit', () => { oldExited = true; });
const deliverer2 = spawn(process.execPath, [CLI, 'agy-deliver'], { env: { ...env, ANTIGRAVITY_LS_ADDRESS: 'y', ANTIGRAVITY_CSRF_TOKEN: 'y' }, cwd: path.join(tmp, 'data'), stdio: 'ignore' });
await new Promise(r => setTimeout(r, 4500));
check(oldExited && deliverer2.exitCode === null, 'Antigravity restarted: the new sidecar takes over, the old one exits');
deliverer.kill(); deliverer2.kill();
// more than one Windows command line can hold: nothing may be lost
const wakes = () => fs.readFileSync(path.join(tmp, 'woken.log'), 'utf8').trim().split('\n').map(l => JSON.parse(l)[2]);
const w0 = wakes().length;
fs.writeFileSync(path.join(tmp, 'quotes.txt'), `đầu tin ${'"'.repeat(20000)}`);
await run(['send', '--me', 'Trợ lý A', '--to', `agy:${agyId}`, '--body-file', path.join(tmp, 'quotes.txt'), '--no-wake']);
await run(['wake', `agy:${agyId}`], { cwd: path.join(tmp, 'data') });
const big = wakes().slice(w0);
const full = big[0]?.match(/full text: (.+?)\)/)?.[1];
check(big.length === 1 && big[0].includes('đầu tin') && full && fs.readFileSync(full, 'utf8').length === 20008, 'a message full of quotes is shortened to fit, its full text kept in a file');
for (let i = 0; i < 150; i += 25) await Promise.all(Array.from({ length: 25 }, (_, j) => run(['send', '--me', 'Trợ lý A', '--to', `agy:${agyId}`, '--body', `dồn-${i + j}. ${'x'.repeat(150)}`, '--no-wake'])));
await run(['wake', `agy:${agyId}`], { cwd: path.join(tmp, 'data') });
const many = wakes().slice(w0 + 1);
check(many.length > 1 && Array.from({ length: 150 }, (_, i) => `dồn-${i}.`).every(t => many.filter(x => x.includes(t)).length === 1), `150 messages at once: split over ${many.length} wakes, each delivered once`);
const after = await run(['inbox', '--me', `agy:${agyId}`]);
check(after.count === 0, 'woken delivery is not repeated in the inbox');

// 4b. waking an idle Claude chat: asyncRewake hook exits 2 with the mail on stderr
const hookT0 = Date.now();
const hook = new Promise(res => {
  const c = spawn(process.execPath, [CLI, 'claude-watch'], { env, cwd: tmp });
  let err = ''; c.stderr.on('data', d => { err += d; });
  c.on('close', code => res({ code, err, ms: Date.now() - hookT0 }));
  c.stdin.end(JSON.stringify({ session_id: 'sid-c1', hook_event_name: 'Stop' }));
});
await new Promise(r => setTimeout(r, 1200));
const toClaude = await run(['send', '--me', 'Trợ lý A', '--to', 'Phiên Claude thử', '--body', 'dậy đi Claude']);
const woke = await hook;
check(toClaude.sent?.[0]?.delivery === 'wake' && woke.code === 2 && woke.err.includes('dậy đi Claude') && /nexus_reply\(ref="[0-9a-f]{6}"/.test(woke.err),
  `Claude wakes: hook exits 2 with the message (${woke.ms} ms including startup)`);
const again = await run(['inbox', '--me', 'Phiên Claude thử']);
check(again.count === 0, 'message that woke Claude is not repeated');
const ref = (woke.err.match(/ref="([0-9a-f]{6})"/) || [])[1];
const rep = await run(['reply', '--ref', ref, '--body', 'đã dậy']);
const ab = await run(['inbox', '--me', 'Trợ lý A']);
check(rep.sent?.[0]?.key === 'name:tro-ly-a' && ab.messages?.some(m => m.body === 'đã dậy' && m.from.title === 'Phiên Claude thử'), `nexus_reply needs only the ref (${ref}) and reaches the sender`);
console.log('--- message as Claude sees it:\n' + woke.err + '\n---');

// 4c. a busy Codex gets mail inside its turn through hooks, not a queued turn
const cid = 'aaaaaaaa-0000-0000-0000-000000000001';
const hookRun = (ev) => new Promise(res => {
  const c = spawn(process.execPath, [CLI, 'codex-hook'], { env, cwd: tmp });
  let o = ''; c.stdout.on('data', d => { o += d; });
  c.on('close', () => { try { res(JSON.parse(o)); } catch { res(o ? { raw: o } : null); } });
  c.stdin.end(JSON.stringify({ session_id: cid, hook_event_name: ev, turn_id: 't1' }));
});
check(await hookRun('UserPromptSubmit') === null, 'Codex turn starts: hook marks it busy, silent with no mail');
await run(['send', '--me', 'Trợ lý A', '--to', 'Kiểm tra bảo mật', '--body', 'tin gấp giữa lượt']);
await new Promise(r => setTimeout(r, 600));
const mid = await hookRun('PostToolUse');
check(/tin gấp giữa lượt/.test(mid?.hookSpecificOutput?.additionalContext || '') && mid.hookSpecificOutput.hookEventName === 'PostToolUse',
  'busy Codex: message joins the running turn at the next tool call');
await run(['send', '--me', 'Trợ lý A', '--to', 'Kiểm tra bảo mật', '--body', 'tin lúc sắp xong', '--no-wake']);
const end = await hookRun('Stop');
check(end?.decision === 'block' && /tin lúc sắp xong/.test(end.reason), 'Codex turn ends: leftover mail becomes the follow-up prompt, not a queued turn');
check(await hookRun('Stop') === null, 'no mail left: Codex stops normally');
check((await run(['inbox', '--me', `codex:${cid}`])).count === 0, 'hook delivery is not repeated');
const toCx = await run(['send', '--me', 'Trợ lý A', '--to', 'Kiểm tra bảo mật', '--body', 'việc cho Codex rảnh']);
await new Promise(r => setTimeout(r, 2000));
const cx = fs.existsSync(cxLog) ? fs.readFileSync(cxLog, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : [];
check(toCx.sent?.[0]?.delivery === 'wake' && cx.length === 1 && cx[0][0] === '--thread' && cx[0][1] === cid && cx[0][2] === '--message' && cx[0][3].includes('việc cho Codex rảnh')
  && (await run(['inbox', '--me', `codex:${cid}`])).count === 0, 'idle Codex: codex queue starts a turn with the message');

// 4d. OpenCode: titles from its database, delivery through its CLI ("steer" reaches a busy session too)
const fo = await run(['find', 'tro ly opencode']);
check(fo.match?.key === 'opencode:ses_oc1', `find an OpenCode chat by title → ${fo.match?.key}`);
check((await run(['find', 'Tác tử con ẩn'])).match === null, 'OpenCode sub-agent sessions are not listed as chats');
const toOc = await run(['send', '--me', 'Trợ lý A', '--to', 'Trợ lý OpenCode', '--body', 'chào OpenCode']);
await new Promise(r => setTimeout(r, 2500));
const ocCalls = () => (fs.existsSync(ocLog) ? fs.readFileSync(ocLog, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : []);
const c1 = ocCalls();
const d1 = c1[0] ? JSON.parse(c1[0][c1[0].indexOf('--data') + 1]) : {};
check(toOc.sent?.[0]?.delivery === 'wake' && c1.length === 1 && c1[0][0] === 'session.prompt' && c1[0].includes('sessionID=ses_oc1')
  && d1.delivery === 'steer' && d1.text.includes('chào OpenCode') && /nexus_reply\(ref="[0-9a-f]{6}"/.test(d1.text), 'OpenCode woken: session.prompt with steer delivery and a reply ref');
check((await run(['inbox', '--me', 'opencode:ses_oc1'])).count === 0, 'message that woke OpenCode is not repeated');
ocService('stopped');
const ocClosed = await run(['send', '--me', 'Trợ lý A', '--to', 'Trợ lý OpenCode', '--body', 'tin chờ']);
await run(['wake', 'opencode:ses_oc1']);
check(ocClosed.sent?.[0]?.delivery === 'inbox' && ocClosed.sent[0].hint && ocCalls().length === 1 && (await run(['inbox', '--me', 'opencode:ses_oc1', '--peek'])).count === 1, 'OpenCode closed: the sender is told the message waits, and it stays in the inbox');
const wakeLog = fs.readFileSync(path.join(tmp, 'data', 'wake.log'), 'utf8');
check(/OpenCode service is not running/.test(wakeLog) && !/chào OpenCode|việc 0/.test(wakeLog), 'wake.log says why a message waits, and never holds message text');
// an app update may move the CLI to another folder: the newest one is used
const roaming = path.join(tmp, 'Roaming'), oldCli = path.join(roaming, 'ai.opencode.desktop', 'cli', '2.4.4', 'opencode-cli.exe'), newCli = path.join(roaming, 'other-opencode.stable', 'cli', '2.6.6', 'opencode-cli.exe');
for (const p of [newCli, oldCli]) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, ''); }
fs.utimesSync(oldCli, new Date(1e12), new Date(1e12));
const cli = await new Promise(res => {
  const c = spawn(process.execPath, ['--input-type=module', '-e', `import { ocExe } from ${JSON.stringify(pathToFileURL(path.join(here, '..', 'scripts', 'nexus-core.mjs')).href)}; console.log(await ocExe())`], { env: { ...env, NEXUS_OPENCODE_EXE: '', APPDATA: roaming } });
  let o = ''; c.stdout.on('data', d => { o += d; }); c.on('close', () => res(o.trim()));
});
check(cli === newCli, 'OpenCode CLI found after an update moved it, newest first');
ocService('http://127.0.0.1:28894');
const ocMcp = spawn(process.execPath, [MCP], { env: { ...env, NEXUS_APP: 'opencode' }, cwd: tmp });
const ocReplies = []; let ocBuf = '';
ocMcp.stdout.on('data', d => { ocBuf += d; let i; while ((i = ocBuf.indexOf('\n')) >= 0) { ocReplies.push(JSON.parse(ocBuf.slice(0, i))); ocBuf = ocBuf.slice(i + 1); } });
const ocRpc = m => ocMcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
ocRpc({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'opencode', version: '2' } } });
ocRpc({ id: 2, method: 'tools/call', params: { name: 'nexus_send', arguments: { to: 'Giao diện B', body: 'từ OpenCode' }, _meta: { 'ai.opencode/sessionID': 'ses_oc1' } } });
await new Promise(r => setTimeout(r, 4500));
ocMcp.stdin.end();
const ocSent = JSON.parse(ocReplies.find(x => x.id === 2)?.result?.content?.[0]?.text || '{}');
check(ocSent.from === 'Trợ lý OpenCode (OpenCode)', `OpenCode sender detected from the tool call, no "me" needed → ${ocSent.from}`);
check(ocCalls().length === 2 && ocCalls()[1].join(' ').includes('tin chờ') && (await run(['inbox', '--me', 'opencode:ses_oc1'])).count === 0,
  'OpenCode opens again: its MCP server delivers the waiting message');
await run(['inbox', '--me', 'Giao diện B']); // keep B's box as the later checks expect

// 4e. a sleeping Claude chat: a Claude sender wakes it with the app's own session tools, mail from others waits
const claudeChat = (id, title) => fs.writeFileSync(path.join(tmp, 'claude', 'claude-code-sessions', 'a', `${id}.json`), JSON.stringify({ sessionId: id, cliSessionId: `sid-${id}`, title, lastActivityAt: Date.now() }));
claudeChat('local_c2', 'Chat Claude đang ngủ');
claudeChat('local_c3', 'Chat Claude gửi');
const watch = id => new Promise(res => { const c = spawn(process.execPath, [CLI, 'claude-watch'], { env, cwd: tmp }); let e = ''; c.stderr.on('data', d => { e += d; }); const t = setTimeout(() => c.kill(), 30000); c.on('close', code => { clearTimeout(t); res({ code, e }); }); c.stdin.end(JSON.stringify({ session_id: `sid-${id}` })); });
const asleep = await run(['send', '--me', 'Trợ lý A', '--to', 'Chat Claude đang ngủ', '--body', 'dậy nhận việc']);
check(asleep.sent?.[0]?.delivery === 'inbox' && /asleep: the message waits/.test(asleep.sent[0].hint), 'sleeping Claude chat: the message waits, and says so');
const woken2 = await watch('local_c2'); // what the app does when something is sent in that chat
check(woken2.code === 2 && woken2.e.includes('dậy nhận việc') && /nexus_reply/.test(woken2.e), 'once started, the sleeping chat gets the waiting message by itself');
const own = await run(['send', '--me', 'claude:local_c3', '--to', 'Chat Claude đang ngủ', '--body', 'việc 2']);
check(own.sent?.[0]?.delivery === 'asleep' && /SendMessage with to: "local_c2"/.test(own.sent[0].hint), 'a Claude sender is told to wake it itself');
await run(['inbox', '--me', 'claude:local_c2']);

// 4f. a Claude chat working on a delivered message (its watcher is back when the turn ends) is not called asleep
const busyId = 'bbbbbbbb-1111-2222-3333-444444444444', claudeExe = path.join(tmp, 'claude.exe'), busyLock = path.join(tmp, 'data', 'claude-watch', 'claude_local_c4.pid');
fs.writeFileSync(path.join(tmp, 'claude', 'claude-code-sessions', 'a', 'local_c4.json'), JSON.stringify({ sessionId: 'local_c4', cliSessionId: busyId, title: 'Chat Claude đang bận', lastActivityAt: Date.now() }));
fs.mkdirSync(path.join(tmp, 'claude', 'claude-code-sessions', '0-old-account')); // an outdated copy of the same chat, found first
fs.writeFileSync(path.join(tmp, 'claude', 'claude-code-sessions', '0-old-account', 'local_c4.json'), JSON.stringify({ sessionId: 'local_c4', cliSessionId: 'sid-old', title: 'Chat Claude đang bận', lastActivityAt: 1000 }));
const once = await run(['find', 'Chat Claude đang bận']), part = await run(['find', 'claude đang bậ']);
check(once.match?.key === 'claude:local_c4' && once.same_title?.length === 0 && part.match?.key === 'claude:local_c4', 'a chat stored under two accounts is one chat, also by part of its title');
try { fs.linkSync(process.execPath, claudeExe); } catch { fs.copyFileSync(process.execPath, claudeExe); }
const busyProc = spawn(claudeExe, ['-e', 'setInterval(() => {}, 1000)', '--', `--resume=${busyId}`], { stdio: 'ignore', windowsHide: true });
const toBusy = async (to = 'claude:local_c4') => (await run(['send', '--me', 'claude:local_c3', '--to', to, '--body', 'x'])).sent?.[0] || {};
const busy = [await toBusy(), await toBusy('Chat Claude đang bận (Claude)')];
check(busy.every(b => b.key === 'claude:local_c4' && b.delivery === 'wake' && !b.hint), 'busy Claude chat: delivered at the end of its turn, not called asleep');
fs.writeFileSync(busyLock, '999999'); // its watcher was cut off (a day without use)
const cut = await toBusy();
fs.unlinkSync(busyLock);
busyProc.kill(); await new Promise(r => busyProc.exitCode !== null || busyProc.signalCode ? r() : busyProc.on('exit', r));
const closed = await toBusy();
check(cut.delivery === 'asleep' && closed.delivery === 'asleep', 'no watcher coming back, or the chat closed: asleep');

// 5. history survives (files on disk)
const h = await run(['history', '--me', 'Trợ lý A', '--with', 'Giao diện B', '--limit', '3']);
check(h.messages?.length === 3 && h.messages.every(m => m.dir === 'sent'), 'history survives on disk');

// 6. MCP handshake + tool call
const mcp = spawn(process.execPath, [MCP], { env: { ...env, NEXUS_APP: 'codex' }, cwd: tmp });
const replies = [];
let buf = '';
mcp.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { replies.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
const rpc = m => mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
rpc({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
rpc({ method: 'notifications/initialized' });
rpc({ id: 2, method: 'tools/list' });
rpc({ id: 3, method: 'tools/call', params: { name: 'nexus_send', arguments: { me: 'Trợ lý A', to: 'Giao diện B', body: 'qua MCP' } } });
rpc({ id: 4, method: 'tools/call', params: { name: 'nexus_send', arguments: { to: 'Giao diện B', body: 'thiếu me' } } });
await new Promise(r => setTimeout(r, 1500));
mcp.stdin.end();
const r = Object.fromEntries(replies.map(x => [x.id, x]));
const versions = [r[1]?.result?.serverInfo?.version, JSON.parse(fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8')).version, fs.readFileSync(path.join(here, '..', 'SKILL.md'), 'utf8').match(/version: "(.+?)"/)?.[1]];
check(new Set(versions).size === 1, `one version everywhere: ${versions.join(', ')}`);
check(r[2]?.result?.tools?.length === 5, `MCP lists ${r[2]?.result?.tools?.length} tools`);
check(JSON.parse(r[3]?.result?.content?.[0]?.text || '{}').sent?.[0]?.key === 'name:giao-dien-b', 'MCP sends a message');
check(r[4]?.result?.isError === true, 'MCP gives a clear error when Codex/Antigravity omit me');

await new Promise(r => setTimeout(r, 500));
try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); } catch { /* temp cleanup only */ }
console.log(failed ? `\n${failed} failed` : '\nAll passed');
process.exitCode = failed ? 1 : 0;
