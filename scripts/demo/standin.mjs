#!/usr/bin/env node
// A stand-in for a Claude Code session on the demo board: it writes the session's registry file and
// transcript, and sends the hook events Claude Code would send, through the project's own hook scripts.
// usage: node standin.mjs <session key>   (DEMO_HOOKS and DEMO_CONFIG_DIR in the environment)
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { assistantLine, hookPayload, registryEntry, SESSIONS, STEPS, toolResultLine, transcriptPath, userLine } from './lib.mjs';

const me = SESSIONS.find(s => s.key === process.argv[2]);
const hooks = process.env.DEMO_HOOKS;
const configDir = process.env.DEMO_CONFIG_DIR;
if (!me || !hooks || !configDir) { console.error('usage: standin.mjs <session key>, with DEMO_HOOKS and DEMO_CONFIG_DIR set'); process.exit(2); }

const sessionId = randomUUID();
// The folder the board shows. The demo names one under an invented home, so that no temporary path is on screen.
const cwd = process.env.DEMO_CWD || process.cwd();
const session = { sessionId, cwd, transcriptPath: transcriptPath(configDir, cwd, sessionId) };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// The start time as the registry holds it: field 22 of /proc/<pid>/stat, counted after the command name.
const stat = readFileSync('/proc/self/stat', 'utf8');
const procStart = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];

mkdirSync(dirname(session.transcriptPath), { recursive: true });
writeFileSync(session.transcriptPath, '');
mkdirSync(join(configDir, 'sessions'), { recursive: true });
// Claude Code keeps its status here: busy during a turn, idle after. The service ends a turn that the
// registry has called idle for a while, so a stand-in that left it at idle would lose its turns.
const registry = status => writeFileSync(join(configDir, 'sessions', `${process.pid}.json`),
  JSON.stringify(registryEntry({ pid: process.pid, procStart, sessionId, cwd, name: me.name, status })));
registry('idle');

const write = line => appendFileSync(session.transcriptPath, line + '\n');
/** Runs a hook script with the payload on stdin, as Claude Code does; resolves when the script exits. */
const run = (script, event, extra) => new Promise(resolve => {
  const child = spawn('sh', [join(hooks, script)], { stdio: ['pipe', 'ignore', 'ignore'] });
  child.on('close', resolve);
  child.stdin.end(JSON.stringify(hookPayload(event, session, extra)));
});
const hook = (event, extra) => run('hook.sh', event, extra);

/** One line typed into this terminal, without the markers of a bracketed paste. */
function typedLine() {
  return new Promise(resolve => {
    let text = '';
    if (process.stdin.isTTY) process.stdin.setRawMode(true);
    process.stdin.resume();
    const onData = chunk => {
      text += chunk.toString('utf8');
      const end = text.search(/[\r\n]/);
      if (end < 0) return;
      process.stdin.off('data', onData);
      resolve(text.slice(0, end).replace(/\x1b\[20[01]~/g, '').trim());
    };
    process.stdin.on('data', onData);
  });
}

let typed = '';
async function play(step) {
  if (step.wait !== undefined) return sleep(step.wait);
  if (step.onPrompt) { typed = await typedLine(); console.log(`> ${typed}`); return; }
  if ('prompt' in step) {
    const text = step.prompt ?? typed;
    write(userLine(text, Date.now()));
    registry('busy');
    return hook('UserPromptSubmit', { prompt: text });
  }
  if (step.say !== undefined) return write(assistantLine({ text: step.say, model: me.model }, Date.now()));
  if (step.tool) {
    const [name, input, result] = step.tool;
    const id = `toolu_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
    write(assistantLine({ tools: [{ id, name, input }], model: me.model }, Date.now()));
    await hook('PreToolUse', { tool_name: name, tool_input: input });
    if (step.ask) {
      await run('ask.sh', 'PermissionRequest', { tool_name: name, tool_input: input });
      await sleep(1200);
    } else await sleep(300);
    write(toolResultLine(id, result, Date.now()));
    return hook('PostToolUse', { tool_name: name, tool_input: input, tool_response: result });
  }
  if (step.stop !== undefined) {
    write(assistantLine({ text: step.stop, model: me.model }, Date.now()));
    registry('idle');
    return hook('Stop', { last_assistant_message: step.stop });
  }
}

console.log(`demo session ${me.name}`);
await hook('SessionStart', { source: 'startup', model: me.model });
for (const step of STEPS[me.key]) await play(step);
setInterval(() => {}, 60_000); // a session stays open after its turn
