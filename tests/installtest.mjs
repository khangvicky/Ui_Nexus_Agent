// Copyright (c) 2026 vuKhang (khangvicky). MIT License.
// Installer test in a fake home folder: never touches the real app configs.
//   node tests/installtest.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const INSTALL = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'install.mjs');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-nexus-agent-home-'));
const f = (...p) => path.join(home, ...p);
const put = (p, data) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof data === 'string' ? data : JSON.stringify(data, null, 2)); };
const json = p => JSON.parse(fs.readFileSync(p, 'utf8'));

const latest = version => `data:application/json,${encodeURIComponent(JSON.stringify({ version }))}`;

// An existing setup with other people's entries that must survive install and uninstall.
put(f('.claude.json'), { numStartups: 3, mcpServers: { other: { command: 'x' } } });
put(f('.claude', 'settings.json'), { theme: 'dark', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo other' }] }] } });
put(f('.codex', 'config.toml'), "model = 'gpt'\n\n[mcp_servers.other]\ncommand = 'x'\n");
put(f('.codex', 'hooks.json'), { hooks: { PostToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo other' }] }] } });
put(f('.gemini', 'antigravity', 'annotations', 'x.pbtxt'), 'title: "Test chat"\n');
put(f('.gemini', 'config', 'config.json'), { userSettings: { a: 1 }, sidecars: { other: { enabled: true, projectId: 'p1', schemaVersion: 1 } } });
put(f('.gemini', 'config', 'mcp_config.json'), { mcpServers: { other: { command: 'x' } } });
put(f('.config', 'opencode', 'opencode.json'), { $schema: 'https://opencode.ai/config.json', mcp: { servers: { other: { type: 'local', command: ['x'] } } }, theme: 'oc' });
put(f('.cursor', 'mcp.json'), { mcpServers: { other: { command: 'x' } } });
put(f('.cursor', 'permissions.json'), { terminalAllowlist: ['git status'] });
put(f('AppData', 'Roaming', 'Cursor', 'molten', 'run-modes.json'), { mcpAllowlist: ['other:tool'] });

const env = { ...process.env, USERPROFILE: home, HOME: home, LOCALAPPDATA: f('AppData', 'Local'), APPDATA: f('AppData', 'Roaming'),
  NEXUS_DATA_DIR: f('nexus-data'), NEXUS_CURSOR_PIPE: '', NEXUS_OPENCODE_EXE: f('no-opencode.exe'), NEXUS_LATEST_URL: latest('0.0.1') }; // never touch the real apps, the repo's data or the network
const run = (...args) => spawnSync(process.execPath, [INSTALL, ...args], { env, encoding: 'utf8' });
let failed = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); if (!ok) failed++; };

const first = run();
run(); // twice: must not duplicate anything
check(first.status === 0, 'install succeeds for all five apps');
const s = json(f('.claude', 'settings.json'));
check(s.theme === 'dark' && s.hooks.Stop.length === 2 && s.hooks.SessionStart.length === 1 && s.hooks.Stop[1].hooks[0].asyncRewake, 'Claude hooks added once, other hooks kept');
check(json(f('.claude.json')).mcpServers.ui_nexus_agent && json(f('.claude.json')).numStartups === 3, 'Claude MCP server added, rest of ~/.claude.json kept');
const toml = fs.readFileSync(f('.codex', 'config.toml'), 'utf8');
check(toml.split('# BEGIN UI_NEXUS_AGENT').length === 2 && toml.includes("[mcp_servers.other]") && toml.includes('NEXUS_APP'), 'Codex MCP block written once, other config kept');
const ch = json(f('.codex', 'hooks.json')).hooks;
check(ch.PostToolUse.length === 2 && ch.PostToolUse[1].matcher === '.*' && ['UserPromptSubmit', 'Stop', 'Interrupt'].every(e => ch[e].length === 1), 'Codex hooks added once, other hooks kept');
const cfg = json(f('.gemini', 'config', 'config.json'));
const sc = cfg.sidecars['ui-nexus-agent'];
check(cfg.userSettings.a === 1 && cfg.sidecars.other && sc?.enabled && fs.existsSync(f('.gemini', 'config', 'projects', `${sc.projectId}.json`))
  && json(f('.gemini', 'config', 'sidecars', 'ui-nexus-agent', 'sidecar.json')).args[1] === 'agy-deliver', 'Antigravity sidecar registered with its own project');
const oc = json(f('.config', 'opencode', 'opencode.json'));
check(oc.theme === 'oc' && oc.mcp.servers.other && oc.mcp.servers.ui_nexus_agent?.type === 'local' && oc.mcp.servers.ui_nexus_agent.command[1].endsWith('nexus-mcp.mjs')
  && oc.mcp.servers.ui_nexus_agent.environment.NEXUS_APP === 'opencode', 'OpenCode MCP server added under mcp.servers, rest kept');
const cur = json(f('.cursor', 'mcp.json')).mcpServers;
check(cur.other && cur.ui_nexus_agent?.args[0].endsWith('nexus-mcp.mjs') && cur.ui_nexus_agent.env.NEXUS_APP === 'cursor', 'Cursor MCP server added to ~/.cursor/mcp.json, rest kept');
check(['.claude/skills', '.codex/skills', '.gemini/config/skills', '.config/opencode/skills', '.cursor/skills'].every(d => fs.lstatSync(f(d, 'ui-nexus-agent')).isSymbolicLink()), 'skill linked into all five apps');
const perms = json(f('.cursor', 'permissions.json'));
check(perms.terminalAllowlist[0] === 'git status' && perms.mcpAllowlist.length === 11 && perms.mcpAllowlist.includes('other:tool')
  && ['send', 'reply', 'inbox', 'find', 'history'].every(t => perms.mcpAllowlist.includes(`user-ui_nexus_agent:nexus_${t}`) && perms.mcpAllowlist.includes(`ui_nexus_agent:nexus_${t}`)),
  'Cursor allows exactly the five Nexus tools, once, and keeps what was allowed before');
check(fs.existsSync(f('.claude', 'settings.json.bak-ui_nexus_agent')) && json(f('.claude', 'settings.json.bak-ui_nexus_agent')).hooks.SessionStart === undefined, 'original configs backed up');

// Codex trust: a record left from an older hook at the same position is dropped; a valid one survives a rerun.
const hooksKey = ev => `[hooks.state.'${f('.codex', 'hooks.json')}:${ev}:0:0']`;
const tomlPath = f('.codex', 'config.toml');
fs.appendFileSync(tomlPath, `\n${hooksKey('stop')}\ntrusted_hash = "sha256:valid"\n`);
run();
check(fs.readFileSync(tomlPath, 'utf8').includes(hooksKey('stop')), 'rerun keeps a trust record for an unchanged hook');
const hj = json(f('.codex', 'hooks.json'));
hj.hooks.Stop[0].hooks[0].timeout = 99; // an older version of our hook at that position
fs.writeFileSync(f('.codex', 'hooks.json'), JSON.stringify(hj));
run();
check(!fs.readFileSync(tomlPath, 'utf8').includes(hooksKey('stop')), 'trust record of a replaced hook is dropped');

const chk = run('--check');
check(/✓ Ui_Nexus_Agent \d+\.\d+\.\d+, Node .*MCP server starts/.test(chk.stdout) && /✗ hooks trusted in Codex/.test(chk.stdout) && /1 chat title/.test(chk.stdout)
  && /OpenCode: 0 chat title/.test(chk.stdout) && /✓ MCP server in ~\/\.config\/opencode/.test(chk.stdout) && /✗ OpenCode service answers/.test(chk.stdout)
  && /✓ MCP server in ~\/\.cursor\/mcp\.json/.test(chk.stdout) && /✗ Cursor agent daemon answers/.test(chk.stdout), '--check reports each item, including untrusted Codex hooks, a closed OpenCode and a closed Cursor');
check(!/is available/.test(chk.stdout), '--check says nothing about updates when this is the latest version');

const un = run('--uninstall');
check(un.status === 0, 'uninstall succeeds');
const s2 = json(f('.claude', 'settings.json')), ch2 = json(f('.codex', 'hooks.json')).hooks, cfg2 = json(f('.gemini', 'config', 'config.json'));
check(s2.hooks.Stop.length === 1 && !s2.hooks.SessionStart && !json(f('.claude.json')).mcpServers.ui_nexus_agent && json(f('.claude.json')).mcpServers.other,
  'Claude back to its own entries');
check(!fs.readFileSync(f('.codex', 'config.toml'), 'utf8').includes('UI_NEXUS_AGENT') && ch2.PostToolUse.length === 1 && !ch2.Stop, 'Codex back to its own entries');
check(!cfg2.sidecars['ui-nexus-agent'] && cfg2.sidecars.other && cfg2.userSettings.a === 1, 'Antigravity sidecar unregistered, other sidecars kept');
check(!fs.existsSync(f('.gemini', 'config', 'sidecars', 'ui-nexus-agent')) && fs.readdirSync(f('.gemini', 'config', 'projects')).length === 0, 'Antigravity sidecar folder and project removed');
check(!json(f('.gemini', 'config', 'mcp_config.json')).mcpServers.ui_nexus_agent && json(f('.gemini', 'config', 'mcp_config.json')).mcpServers.other, 'Antigravity MCP server removed, others kept');
const oc2 = json(f('.config', 'opencode', 'opencode.json'));
check(!oc2.mcp.servers.ui_nexus_agent && oc2.mcp.servers.other && oc2.theme === 'oc' && !fs.existsSync(f('.config', 'opencode', 'skills', 'ui-nexus-agent')), 'OpenCode back to its own entries');
const cur2 = json(f('.cursor', 'mcp.json')).mcpServers;
check(!cur2.ui_nexus_agent && cur2.other && !fs.existsSync(f('.cursor', 'skills', 'ui-nexus-agent')), 'Cursor back to its own entries');
const perms2 = json(f('.cursor', 'permissions.json'));
check(JSON.stringify(perms2.mcpAllowlist) === '["other:tool"]' && perms2.terminalAllowlist[0] === 'git status', 'uninstall removes only the Nexus tools from the Cursor allowlist');
run('--no-cursor-allow');
check(!json(f('.cursor', 'permissions.json')).mcpAllowlist.some(e => e.includes('ui_nexus_agent:')), '--no-cursor-allow leaves Cursor asking');
run('--uninstall');
check(!fs.existsSync(f('.claude', 'skills', 'ui-nexus-agent')) && fs.existsSync(path.join(path.dirname(INSTALL), 'nexus.mjs')), 'skill links removed, repo untouched');

// --update, on a clone of a small copy of this repo: never on this repo itself
const root = path.join(path.dirname(INSTALL), '..'), origin = f('origin'), clone = f('clone');
for (const p of ['scripts', 'package.json', 'SKILL.md']) fs.cpSync(path.join(root, p), path.join(origin, p), { recursive: true });
const git = (dir, ...args) => spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' });
git(origin, 'init', '-q', '-b', 'main'); git(origin, 'add', '-A'); git(origin, 'commit', '-q', '-m', 'one'); git(origin, 'tag', 'old');
spawnSync('git', ['clone', '-q', origin, clone]);
const inClone = (args, extra) => spawnSync(process.execPath, [path.join(clone, 'scripts', 'install.mjs'), ...args], { env: { ...env, ...extra }, encoding: 'utf8' });
const version = () => json(path.join(clone, 'package.json')).version;
inClone(['--no-cursor-allow']);
put(path.join(origin, 'package.json'), { ...json(path.join(origin, 'package.json')), version: '99.10.0' });
git(origin, 'commit', '-q', '-a', '-m', 'two');
check(/Version 99\.10\.0 is available.*--update/.test(inClone(['--check'], { NEXUS_LATEST_URL: latest('99.10.0') }).stdout), '--check tells that a newer version exists and how to get it');
check(!/is available|rror/.test(inClone(['--check'], { NEXUS_LATEST_URL: 'http://127.0.0.1:9/' }).stdout.split('\n').slice(0, 3).join('\n')), '--check works offline');
fs.appendFileSync(path.join(clone, 'SKILL.md'), 'my own note\n');
const dirty = inClone(['--update']);
check(dirty.status === 1 && /SKILL\.md/.test(dirty.stdout) && version() !== '99.10.0', '--update never overwrites files the user changed');
git(clone, 'checkout', '-q', 'SKILL.md'); git(clone, 'switch', '-q', '--detach', 'old');
check(inClone(['--update']).status === 1 && version() !== '99.10.0', '--update leaves a deliberately older version alone');
git(clone, 'switch', '-q', 'main');
const up = inClone(['--update']);
check(up.status === 0 && version() === '99.10.0' && /Claude Code: installed/.test(up.stdout), '--update gets the new version and installs it');
check(!(json(f('.cursor', 'permissions.json')).mcpAllowlist || []).some(e => e.includes('ui_nexus_agent:')), '--update keeps the choice to let Cursor ask');
fs.renameSync(path.join(clone, '.git'), path.join(clone, 'no-git'));
check(inClone(['--update']).status === 1, '--update explains what to do in a folder that is not a git clone');
inClone(['--uninstall']);

try { fs.rmSync(home, { recursive: true, force: true }); } catch { /* temp only */ }
console.log(failed ? `\n${failed} failed` : '\nAll passed');
process.exitCode = failed ? 1 : 0;
