// Copyright (c) 2026 vuKhang (khangvicky). MIT License.
// Cursor test: a fake of its agent daemon (Connect JSON over a named pipe), never touches the real Cursor.
//   node tests/cursortest.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http2 from 'node:http2';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const CLI = path.join(scripts, 'nexus.mjs'), MCP = path.join(scripts, 'nexus-mcp.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-cursor-test-')), none = path.join(tmp, 'none');
const env = { ...process.env, NEXUS_DATA_DIR: path.join(tmp, 'data'), NEXUS_CLAUDE_DIRS: none, NEXUS_CODEX_INDEX: none, NEXUS_AGY_DIR: none, NEXUS_OPENCODE_DB: none,
  NEXUS_CURSOR_PIPE: `\\\\.\\pipe\\nexus-cursortest-${process.pid}`, NEXUS_CURSOR_DB: none };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const run = args => new Promise(res => {
  const c = spawn(process.execPath, [CLI, ...args], { env, cwd: tmp });
  let o = ''; c.stdout.on('data', d => { o += d; }); c.on('close', code => { try { res(JSON.parse(o)); } catch { res({ raw: o, code }); } });
});
let failed = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); if (!ok) failed++; };

await run(['name', 'Trợ lý A']);
await run(['name', 'Giao diện B']);
const CUR = n => `c0ffee00-0000-4000-8000-00000000000${n}`;
const curSessions = [
  { sessionId: CUR(1), status: 'AGENT_HOST_SESSION_STATUS_IDLE', title: 'Trợ lý Cursor', updatedAt: new Date().toISOString() },
  { sessionId: CUR(2), status: 'AGENT_HOST_SESSION_STATUS_IDLE', title: 'Tác tử con Cursor', parent: { sessionId: CUR(1) } },
  { sessionId: CUR(3), status: 'AGENT_HOST_SESSION_STATUS_IDLE', title: 'Chat phụ Cursor', sideChat: { parentSessionId: CUR(1) } },
  { sessionId: CUR(4), status: 'AGENT_HOST_SESSION_STATUS_IDLE', title: 'Chat Cursor hỏng' },
  { sessionId: CUR(5), status: 'AGENT_HOST_SESSION_STATUS_IDLE', title: 'Cursor thứ hai' },
];
const curSent = [], curSteered = [], curRefuse = new Set([CUR(4)]);
const curPlan = {}; // chat id -> 'fail' (turn rolled back at once) or 'queue' (waits, then fails)
let curServer = null;
const startCursor = () => new Promise(res => {
  curServer = http2.createServer();
  curServer.on('stream', (stream, headers) => {
    let b = ''; stream.setEncoding('utf8'); stream.on('data', d => { b += d; });
    stream.on('end', () => {
      const p = headers[':path'], j = JSON.parse(b || '{}');
      const reply = (code, o) => { stream.respond({ ':status': code, 'content-type': 'application/json' }); stream.end(JSON.stringify(o)); };
      if (p === '/agent.v1.AgentHostService/ListSessions') return j.allWorkspaces ? reply(200, { sessions: curSessions }) : reply(400, { code: 'invalid_argument', message: 'workspace_paths_filter must be non-empty' });
      if (p === '/agent.v1.AgentHostService/SendAction') {
        const a = j.action?.injectContextAction, s = curSessions.find(x => x.sessionId === j.sessionId);
        if (!a || !s || a.expectedRunId !== s.runningTurnId) return reply(400, { code: 'invalid_argument', message: 'no such running turn' });
        curSteered.push(j);
        return reply(200, { turnId: s.runningTurnId, deliveredAs: 'AGENT_HOST_SEND_DELIVERY_STEERED' });
      }
      if (p === '/agent.v1.AgentHostService/SendMessage') {
        if (curRefuse.has(j.sessionId) || !curSessions.some(s => s.sessionId === j.sessionId)) return reply(404, { code: 'not_found', message: `Agent host session not found: ${j.sessionId}` });
        curSent.push(j);
        const turnId = `turn-${curSent.length}`, s = curSessions.find(x => x.sessionId === j.sessionId);
        const fail = () => { s.queuedTurnIds = []; s.lastTurnOutcome = 'AGENT_HOST_TURN_OUTCOME_FAILED'; };
        if (curPlan[j.sessionId] === 'fail' || (curPlan[j.sessionId] === 'fail-own' && j.modelId !== 'default')) fail();
        else s.lastTurnOutcome = 'AGENT_HOST_TURN_OUTCOME_SUCCESS';
        if (curPlan[j.sessionId] === 'queue') { s.queuedTurnIds = [turnId]; setTimeout(fail, 4000); }
        return reply(200, { turnId, deliveredAs: 'AGENT_HOST_SEND_DELIVERY_QUEUE' });
      }
      reply(404, { code: 'unimplemented', message: p });
    });
  });
  curServer.listen(env.NEXUS_CURSOR_PIPE, res);
});
const stopCursor = () => new Promise(res => { curServer.close(() => res()); setTimeout(res, 2000); });
await startCursor();
const fc = await run(['find', 'tro ly cursor']);
check(fc.match?.key === `cursor:${CUR(1)}`, `find a Cursor chat by title (live from its daemon) → ${fc.match?.key}`);
check((await run(['find', 'Tác tử con Cursor'])).match === null && (await run(['find', 'Chat phụ Cursor'])).match === null, 'Cursor sub-agents and side chats are not listed as chats');
const toCur = await run(['send', '--me', 'Trợ lý A', '--to', 'Trợ lý Cursor', '--body', 'chào Cursor']);
await sleep(2500);
check(toCur.sent?.[0]?.delivery === 'wake' && curSent.length === 1 && curSent[0].sessionId === CUR(1) && curSent[0].text.includes('chào Cursor')
  && /nexus_reply\(ref="[0-9a-f]{6}"/.test(curSent[0].text) && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(curSent[0].messageId),
  'Cursor woken: SendMessage to its chat with the text, a reply ref and a stable message id');
check((await run(['inbox', '--me', `cursor:${CUR(1)}`])).count === 0, 'message that woke Cursor is not repeated');
check(/call the nexus_reply tool of ui_nexus_agent directly/.test(curSent[0].text), 'Cursor is told to answer directly, without reading files first');
await run(['send', '--me', 'Trợ lý A', '--to', 'Chat Cursor hỏng', '--body', 'bị từ chối']);
await sleep(2500);
check(curSent.length === 1 && (await run(['inbox', '--me', `cursor:${CUR(4)}`, '--peek'])).count === 1, 'Cursor refuses a chat: the message stays in the inbox');
await run(['inbox', '--me', `cursor:${CUR(4)}`]);
await stopCursor();
const curClosed = await run(['send', '--me', 'Trợ lý A', '--to', 'Trợ lý Cursor', '--body', 'tin chờ Cursor']);
await sleep(1500);
check(curClosed.sent?.[0]?.delivery === 'inbox' && curSent.length === 1 && (await run(['inbox', '--me', `cursor:${CUR(1)}`, '--peek'])).count === 1,
  'Cursor closed: its chat is still found by title and the message waits');
curSessions[0].status = 'AGENT_HOST_SESSION_STATUS_RUNNING';
await startCursor();
const curMcp = spawn(process.execPath, [MCP], { env: { ...env, NEXUS_APP: 'cursor' }, cwd: tmp });
const curReplies = []; let curBuf = '';
curMcp.stdout.on('data', d => { curBuf += d; let i; while ((i = curBuf.indexOf('\n')) >= 0) { curReplies.push(JSON.parse(curBuf.slice(0, i))); curBuf = curBuf.slice(i + 1); } });
const curRpc = m => curMcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
curRpc({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'cursor', version: '3' } } });
curRpc({ id: 2, method: 'tools/call', params: { name: 'nexus_send', arguments: { to: 'Giao diện B', body: 'từ Cursor' } } });
await sleep(4500);
curSessions[4].status = 'AGENT_HOST_SESSION_STATUS_RUNNING'; // now two Cursor chats are working
curRpc({ id: 3, method: 'tools/call', params: { name: 'nexus_send', arguments: { to: 'Giao diện B', body: 'ai gửi?' } } });
curRpc({ id: 4, method: 'tools/call', params: { name: 'nexus_send', arguments: { me: 'Cursor thứ hai', to: 'Giao diện B', body: 'có me' } } });
await sleep(2500);
curMcp.stdin.end();
const curOut = id => JSON.parse(curReplies.find(x => x.id === id)?.result?.content?.[0]?.text || '{}');
check(curOut(2).from === 'Trợ lý Cursor (Cursor)', `Cursor sender detected (the chat with a running turn), no "me" needed → ${curOut(2).from}`);
check(curSent.length === 2 && curSent[1].text.includes('tin chờ Cursor') && (await run(['inbox', '--me', `cursor:${CUR(1)}`])).count === 0,
  'Cursor opens again: its MCP server delivers the waiting message');
check(curReplies.find(x => x.id === 3)?.result?.isError === true && /pass me/.test(curOut(3).error || '') && curOut(3).error.includes('«Cursor thứ hai»'), 'two Cursor chats working at once: a "pass me" error naming them, never a wrong sender');
check(curOut(4).from === 'Cursor thứ hai (Cursor)', 'Cursor chat can still name itself with me');
await run(['name', 'Trợ lý Cursor']); // what an agent without the MCP server does
const twin = await run(['find', 'Trợ lý Cursor']);
check(twin.match?.key === `cursor:${CUR(1)}`, 'a custom name equal to a Cursor chat title does not steal its mail');
curSessions.splice(3, 1); // the chat is deleted or archived in Cursor
await run(['send', '--me', 'Trợ lý A', '--to', `cursor:${CUR(1)}`, '--body', 'còn sống']);
await sleep(2500);
check(curSent.at(-1).text.includes('còn sống'), 'other Cursor chats keep receiving after one is removed');
check(curSent[0].modelId === 'default' && curSent[0].requestedModel?.modelId === 'default', 'a chat with no model of its own is sent with Cursor\'s Auto');
curSessions[0].requestedModel = { modelId: 'grok-x', parameters: [{ id: 'fast', value: 'false' }] };
await run(['send', '--me', 'Trợ lý A', '--to', `cursor:${CUR(1)}`, '--body', 'đúng model']);
await sleep(2500);
check(curSent.at(-1).modelId === 'grok-x' && curSent.at(-1).requestedModel?.modelId === 'grok-x' && curSent.at(-1).requestedModel.parameters?.[0]?.value === 'false', 'the chat\'s own model is sent with the message');
delete curSessions[0].requestedModel;
await run(['send', '--me', 'Trợ lý A', '--to', `cursor:${CUR(1)}`, '--body', 'sau khi khởi động lại']);
await sleep(2500);
check(curSent.at(-1).requestedModel?.modelId === 'grok-x', 'the model is remembered after Cursor forgets it');
await run(['inbox', '--me', 'Trợ lý A']);
curSessions[0].status = 'AGENT_HOST_SESSION_STATUS_IDLE';
curPlan[CUR(1)] = 'fail-own'; // the plan lacks the chat's model
const n0 = curSent.length;
await run(['send', '--me', 'Trợ lý A', '--to', `cursor:${CUR(1)}`, '--body', 'model ngoài gói']);
await sleep(8000);
check(curSent.length === n0 + 2 && curSent.at(-2).modelId === 'grok-x' && curSent.at(-1).modelId === 'default' && curSent.at(-1).messageId !== curSent.at(-2).messageId
  && (await run(['inbox', '--me', 'Trợ lý A'])).count === 0, 'a refused model is resent once with Auto, without bothering the sender');
curSessions[0].status = 'AGENT_HOST_SESSION_STATUS_IDLE';
curPlan[CUR(1)] = 'fail';
const before = curSent.length;
await run(['send', '--me', 'Trợ lý A', '--to', `cursor:${CUR(1)}`, '--body', 'bị huỷ lượt']);
await sleep(9000);
const told = await run(['inbox', '--me', 'Trợ lý A']);
check(told.count === 1 && /did not run your message/.test(told.messages[0].body) && curSent.length === before + 2 && curSent.at(-1).modelId === 'default'
  && (await run(['inbox', '--me', `cursor:${CUR(1)}`])).count === 0, 'Cursor refuses even Auto: the sender is told once, no resend loop');
curPlan[CUR(1)] = 'queue';
curSessions[0].requestedModel = { modelId: 'default' };
await run(['send', '--me', 'Trợ lý A', '--to', `cursor:${CUR(1)}`, '--body', 'xếp hàng rồi hỏng']);
await sleep(3000);
const early = await run(['inbox', '--me', 'Trợ lý A', '--peek']);
await sleep(4000);
check(early.count === 0 && (await run(['inbox', '--me', 'Trợ lý A'])).count === 1, 'a queued turn is watched until it actually runs');
curPlan[CUR(1)] = undefined;
await run(['inbox', '--me', 'Trợ lý A']);
Object.assign(curSessions[0], { status: 'AGENT_HOST_SESSION_STATUS_RUNNING', runningTurnId: 'run-7', queuedTurnIds: [] });
const sentBefore = curSent.length;
await run(['send', '--me', 'Trợ lý A', '--to', `cursor:${CUR(1)}`, '--body', 'chen giữa chừng']);
await sleep(2500);
const st = curSteered[0]?.action?.injectContextAction;
check(curSteered.length === 1 && curSent.length === sentBefore && st.expectedRunId === 'run-7' && st.injectionId === st.userContext.userMessage.messageId
  && /while you are working[\s\S]*chen giữa chừng/.test(st.userContext.userMessage.text) && (await run(['inbox', '--me', `cursor:${CUR(1)}`])).count === 0,
  'busy Cursor chat: the message joins its running turn, nothing is interrupted');
delete curSessions[0].runningTurnId; curSessions[0].status = 'AGENT_HOST_SESSION_STATUS_IDLE';
await stopCursor();

await sleep(500);
try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); } catch { /* temp cleanup only */ }
console.log(failed ? `\n${failed} failed` : '\nAll passed');
process.exitCode = failed ? 1 : 0;
