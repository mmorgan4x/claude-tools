#!/usr/bin/env node
// Per-session usage budgets: thresholds on the plan's 5h / 7d percentages that Claude gets told about,
// plus a hard stop. Nothing happens in a session unless it set a budget. See README.md.
//   budget.mjs now              current 5h / 7d (from the status line)
//   budget.mjs set '<json>'     set this session's budget (session from CLAUDE_CODE_SESSION_ID)
//   budget.mjs show | clear
//   budget.mjs wait             sleep until the 5h window resets (run in the background)
//   budget.mjs hook             PostToolUse hook; reads hook JSON on stdin
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const HOME = join(homedir(), '.claude', 'usage');
const STATE = join(HOME, 'current.json'); // written by record.mjs
const DIR = join(HOME, 'budgets');
const JITTER_S = 120;
const DEFAULTS = { stop7d: null, pause5h: 95, steps: [] };

const fileFor = (sid) => join(DIR, `${String(sid).replace(/[^\w-]/g, '')}.json`);
const readJson = (f) => {
  try {
    return JSON.parse(readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
};
const nowS = () => Date.now() / 1000;

function duration(secs) {
  secs = Math.max(0, Math.round(secs));
  if (secs < 60) return '<1m';
  const d = Math.floor(secs / 86400), h = Math.floor((secs % 86400) / 3600), m = Math.floor((secs % 3600) / 60);
  if (d) return h ? `${d}d ${h}h` : `${d}d`;
  if (h) return m ? `${h}h ${m}m` : `${h}h`;
  return `${m}m`;
}

// Latest values per window. A window whose reset time has passed counts as 0%.
function current() {
  const s = readJson(STATE) || {};
  const get = (w) => {
    const v = s[w];
    if (!v) return null;
    const over = v.reset != null && v.reset <= nowS();
    return { pct: over ? 0 : v.pct, reset: v.reset, over };
  };
  return { five: get('five_hour'), seven: get('seven_day') };
}

function summary(c) {
  const part = (label, v) =>
    v ? `${label} ${Math.round(v.pct)}%` + (v.reset && !v.over ? ` (resets in ${duration(v.reset - nowS())})` : '') : `${label} ?`;
  return `${part('5h', c.five)} · ${part('7d', c.seven)}`;
}

function sessionId() {
  const sid = process.env.CLAUDE_CODE_SESSION_ID;
  if (!sid) {
    console.error('CLAUDE_CODE_SESSION_ID not set: run this from a Claude Code tool call.');
    process.exit(1);
  }
  return sid;
}

function hook(input) {
  const file = fileFor(input.session_id);
  if (!existsSync(file)) return; // no budget in this session: the usual case
  const b = readJson(file);
  if (!b) return;
  if (b.handler === 'mod') return; // the budget mod (claude-tools/mods/budget) handles this session
  const c = current();
  const before = JSON.stringify(b);

  // Count 5h windows since the budget was set; cycle 1 is the window it started in.
  b.cycles ??= [];
  b.fired ??= [];
  if (c.five?.reset && !c.five.over && !(b.cycles.at(-1) >= c.five.reset - JITTER_S)) b.cycles.push(c.five.reset);
  const cycle = c.five?.over ? b.cycles.length + 1 : Math.max(1, b.cycles.length);
  const five = c.five?.pct ?? 0, seven = c.seven?.pct ?? 0;

  if (b.stop7d != null && seven >= b.stop7d) {
    writeFileSync(file, JSON.stringify(b, null, 1));
    console.log(
      JSON.stringify({
        continue: false,
        stopReason: `Usage budget: 7-day usage at ${Math.round(seven)}% (stop at ${b.stop7d}%). Say "clear budget" to remove it.`,
      }),
    );
    return;
  }

  const notes = [];
  b.steps.forEach((s, i) => {
    if (b.fired.includes(i)) return;
    if (s.win === '7d') {
      if (seven >= s.at) b.fired.push(i), notes.push(s.say);
      return;
    }
    const sc = s.cycle ?? 1;
    if (sc < cycle) b.fired.push(i); // window passed without reaching it
    else if (sc === cycle && five >= s.at) b.fired.push(i), notes.push(s.say);
  });
  if (b.pause5h != null && c.five && !c.five.over && five >= b.pause5h && b.pausedCycle !== cycle) {
    b.pausedCycle = cycle;
    notes.push(
      `5h limit nearly used: finish the current small step, note progress, then run ` +
        `\`node C:/Users/mmorg/.claude/usage/budget.mjs wait\` with run_in_background and end your turn; ` +
        `you are resumed when the window resets (in ${duration(c.five.reset - nowS())}).`,
    );
  }

  if (JSON.stringify(b) !== before) writeFileSync(file, JSON.stringify(b, null, 1));
  if (notes.length)
    console.log(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PostToolUse',
          additionalContext: `[usage budget] ${summary(c)} (5h window ${cycle} of this budget). ${notes.join(' ')}`,
        },
      }),
    );
}

const [cmd, arg] = process.argv.slice(2);
if (cmd === 'hook') {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  try {
    hook(JSON.parse(raw));
  } catch {}
} else if (cmd === 'now') {
  console.log(summary(current()));
} else if (cmd === 'set') {
  let b;
  try {
    b = { ...DEFAULTS, ...JSON.parse(existsSync(arg ?? '') ? readFileSync(arg, 'utf8') : arg) };
  } catch (e) {
    console.error(`Bad budget JSON: ${e.message}`);
    process.exit(1);
  }
  if (!Array.isArray(b.steps) || b.steps.some((s) => typeof s?.at !== 'number' || !s.say)) {
    console.error('Each step needs a numeric "at" and a "say".');
    process.exit(1);
  }
  Object.assign(b, { created: new Date().toISOString(), cycles: [], fired: [], pausedCycle: null });
  // keep who handles this session: re-setting must not hand a mod-run session back to the old hook (2026-11-27 bug)
  const old = readJson(fileFor(sessionId()));
  if (old?.handler) b.handler = old.handler;
  mkdirSync(DIR, { recursive: true });
  writeFileSync(fileFor(sessionId()), JSON.stringify(b, null, 1));
  console.log(`Budget set. Now: ${summary(current())}`);
} else if (cmd === 'show') {
  const b = readJson(fileFor(sessionId()));
  console.log(b ? JSON.stringify(b, null, 1) : 'No budget in this session.');
  console.log(`Now: ${summary(current())}`);
} else if (cmd === 'clear') {
  rmSync(fileFor(sessionId()), { force: true });
  console.log('Budget cleared.');
} else if (cmd === 'wait') {
  const c = current();
  const left = c.five?.reset && !c.five.over ? c.five.reset - nowS() : 0;
  if (left > 0) await new Promise((res) => setTimeout(res, (left + 60) * 1000));
  console.log(`5h window has reset. ${summary(current())}. Continue the usage budget.`);
} else {
  console.log('Usage: budget.mjs now | set <json|file> | show | clear | wait | hook');
}
