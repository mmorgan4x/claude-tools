#!/usr/bin/env node
// Hour tracking from Claude Code activity.
//   Hook:   node hours.mjs --log          (reads hook JSON on stdin)
//   Report: hours [today|week|lastweek|month|all] [--project NAME] [--csv] [--raw = no overlap split]
//   Manual: hours add 1h30m "call about labels" [--project NAME] [--date YYYY-MM-DD]
//   Review: hours list [today|week|...] [--project NAME]
//   Fix:    hours move <session-prefix> --to NAME | hours move <project> --date YYYY-MM-DD --to NAME
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const DIR = 'C:/Users/mmorg/OneDrive/claude/hours'; // data lives in OneDrive (backed up); code in C:/git/claude-tools
const LOG = path.join(DIR, 'log.jsonl');
const MANUAL = path.join(DIR, 'manual.jsonl');
const GAP_MIN = 10;  // gap that ends a work block
const TAIL_MIN = 5;   // credit after the last event of a block

function repoRootOf(cwd) {
  let d = cwd;
  for (;;) {
    if (fs.existsSync(path.join(d, '.git'))) return d;
    const up = path.dirname(d);
    if (up === d) return null;
    d = up;
  }
}

function projectOf(cwd) {
  const root = repoRootOf(cwd);
  return root ? path.basename(root) : path.basename(cwd) || cwd;
}

// Read the branch from .git/HEAD directly; spawning git on every hook is too slow.
function branchOf(root) {
  try {
    let git = path.join(root, '.git');
    if (fs.statSync(git).isFile()) git = path.resolve(root, fs.readFileSync(git, 'utf8').replace(/^gitdir:\s*/, '').trim());
    const head = fs.readFileSync(path.join(git, 'HEAD'), 'utf8').trim();
    return head.startsWith('ref: refs/heads/') ? head.slice(16) : head.slice(0, 12);
  } catch { return null; }
}

// One short summary of what a tool call touched.
function toolDetail(j) {
  const i = j.tool_input || {};
  const target = i.file_path || i.notebook_path || i.path || i.url || i.pattern
    || (i.command ? String(i.command).slice(0, 160) : null)
    || (i.description ? String(i.description).slice(0, 160) : null);
  return { tool: j.tool_name, ...(target ? { target } : {}) };
}

function readJsonl(f) {
  if (!fs.existsSync(f)) return [];
  return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).flatMap(l => {
    try { return [JSON.parse(l)]; } catch { return []; }
  });
}

const calDay = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
// Workdays run DAY_START_HOUR to DAY_START_HOUR local time, so all-night work counts for the evening it started.
const DAY_START_HOUR = 6;
const dayKey = d => calDay(new Date(+d - DAY_START_HOUR * 3600000));

function parseDuration(s) {
  const m = /^(?:(\d+(?:\.\d+)?)h)?(?:(\d+)m)?$/i.exec(s || '');
  if (!m || (!m[1] && !m[2])) return null;
  return Math.round((parseFloat(m[1] || 0) * 60) + parseInt(m[2] || 0, 10));
}

function range(name) {
  const now = new Date(Date.now() - DAY_START_HOUR * 3600000);
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), DAY_START_HOUR);
  const monday = new Date(start); monday.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  switch (name) {
    case 'today': return [start, null];
    case 'lastweek': { const s = new Date(monday); s.setDate(s.getDate() - 7); return [s, monday]; }
    case 'month': return [new Date(now.getFullYear(), now.getMonth(), 1), null];
    case 'all': return [new Date(0), null];
    default: return [monday, null];
  }
}

async function log() {
  let input = '';
  try { for await (const chunk of process.stdin) input += chunk; } catch {}
  let j = {};
  try { j = JSON.parse(input || '{}'); } catch {}
  const cwd = j.cwd || process.cwd();
  const root = repoRootOf(cwd);
  const event = j.hook_event_name || 'unknown';
  fs.mkdirSync(DIR, { recursive: true });
  fs.appendFileSync(LOG, JSON.stringify({
    t: new Date().toISOString(), event,
    project: projectOf(cwd), cwd, session: j.session_id || null,
    ...(root ? { repo: root, branch: branchOf(root) } : {}),
    ...(j.prompt ? { prompt: j.prompt } : {}),
    ...(event.includes('ToolUse') ? toolDetail(j) : {}),
    ...(j.source ? { source: j.source } : {}),          // SessionStart: startup/resume/clear/compact
    ...(j.reason ? { reason: j.reason } : {}),          // SessionEnd
    ...(j.permission_mode ? { mode: j.permission_mode } : {}),
    ...(event === 'SessionStart' || event === 'UserPromptSubmit' ? { transcript: j.transcript_path, host: os.hostname() } : {}),
  }) + '\n');
}

// Show prompts so time logged under the wrong project can be spotted.
function list(args) {
  const [from, to] = range(args.find(a => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--project'));
  const only = opt(args, '--project');
  for (const e of readJsonl(LOG)) {
    const t = new Date(e.t);
    if (t < from || (to && t >= to) || (only && e.project !== only) || !e.prompt) continue;
    const time = `${calDay(t)} ${t.toTimeString().slice(0, 5)}`;
    console.log(`${time}  ${(e.session || '').slice(0, 8)}  ${e.project}  ${e.prompt.replace(/\s+/g, ' ').slice(0, 80)}`);
  }
}

// Reassign every event of a session (or of one project on a date) to another project.
function move(args) {
  const to = opt(args, '--to');
  const target = args[0];
  const date = opt(args, '--date');
  if (!to || !target) {
    console.error('usage: hours move <session-prefix> --to PROJECT\n       hours move <from-project> --date YYYY-MM-DD --to PROJECT');
    process.exit(1);
  }
  let n = 0;
  const events = readJsonl(LOG).map(e => {
    const hit = date ? e.project === target && dayKey(new Date(e.t)) === date
                     : (e.session || '').startsWith(target);
    if (!hit) return e;
    n++;
    return { ...e, movedFrom: e.movedFrom || e.project, project: to };
  });
  if (!n) { console.log('No matching events.'); return; }
  fs.copyFileSync(LOG, LOG + '.bak');
  fs.writeFileSync(LOG, events.map(e => JSON.stringify(e)).join('\n') + '\n');
  console.log(`Moved ${n} events to ${to} (backup: log.jsonl.bak)`);
}

function add(args) {
  const minutes = parseDuration(args[0]);
  if (minutes == null) { console.error('usage: hours add 1h30m "note" [--project NAME] [--date YYYY-MM-DD]'); process.exit(1); }
  const project = opt(args, '--project') || projectOf(process.cwd());
  const date = opt(args, '--date') || dayKey(new Date());
  const note = args.slice(1).filter((a, i, all) => !a.startsWith('--') && !(all[i - 1] || '').startsWith('--')).join(' ');
  fs.mkdirSync(DIR, { recursive: true });
  fs.appendFileSync(MANUAL, JSON.stringify({ date, minutes, project, note }) + '\n');
  console.log(`Added ${fmt(minutes)} to ${project} on ${date}${note ? ` (${note})` : ''}`);
}

function opt(args, name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

const fmt = m => { const r = Math.round(m); return `${Math.floor(r / 60)}h${String(r % 60).padStart(2, "0")}m`; };

function report(args) {
  const [from, to] = range(args.find(a => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--project'));
  const only = opt(args, '--project');
  const inRange = d => d >= from && (!to || d < to);

  // project -> day -> { auto, manual, notes[] }
  const totals = {};
  const bucket = (p, day) => ((totals[p] ??= {})[day] ??= { auto: 0, manual: 0, notes: [] });

  // Work blocks per project. All projects are loaded (even with --project) so overlap is split correctly.
  const byProject = {};
  for (const e of readJsonl(LOG)) {
    const t = new Date(e.t);
    if (!inRange(t)) continue;
    (byProject[e.project] ??= []).push(+t);
  }
  const blocks = []; // [start, end, project]
  for (const [p, times] of Object.entries(byProject)) {
    times.sort((a, b) => a - b);
    let blockStart = times[0], last = times[0];
    const close = () => blocks.push([blockStart, last + TAIL_MIN * 60000, p]);
    for (const t of times.slice(1)) {
      if ((t - last) / 60000 > GAP_MIN) { close(); blockStart = t; }
      last = t;
    }
    close();
  }
  // Wall-clock time: where projects overlap, each active project gets an equal share (--raw: full time each).
  const raw = args.includes('--raw');
  const cuts = [...new Set(blocks.flatMap(([s, e]) => [s, e]))].sort((a, b) => a - b);
  // Also cut at each workday boundary so time after it goes to the new day, not the day the block started.
  if (cuts.length) {
    const m = new Date(cuts[0]); m.setHours(DAY_START_HOUR, 0, 0, 0);
    if (+m <= cuts[0]) m.setDate(m.getDate() + 1);
    const end = cuts[cuts.length - 1];
    for (; +m < end; m.setDate(m.getDate() + 1)) cuts.push(+m);
    cuts.sort((a, b) => a - b);
  }
  for (let i = 0; i + 1 < cuts.length; i++) {
    const [a, b] = [cuts[i], cuts[i + 1]];
    const active = new Set(blocks.filter(([s, e]) => s <= a && e >= b).map(x => x[2]));
    for (const p of active) {
      if (only && p !== only) continue;
      bucket(p, dayKey(new Date(a))).auto += (b - a) / 60000 / (raw ? 1 : active.size);
    }
  }
  for (const m of readJsonl(MANUAL)) {
    const [y, mo, d] = m.date.split('-').map(Number);
    if (!inRange(new Date(y, mo - 1, d, DAY_START_HOUR)) || (only && m.project !== only)) continue;
    const b = bucket(m.project, m.date);
    b.manual += m.minutes;
    if (m.note) b.notes.push(m.note);
  }

  if (args.includes('--csv')) {
    console.log('project,date,auto_hours,manual_hours,total_hours,notes');
    for (const [p, days] of Object.entries(totals)) for (const [d, b] of Object.entries(days).sort())
      console.log([p, d, (b.auto / 60).toFixed(2), (b.manual / 60).toFixed(2), ((b.auto + b.manual) / 60).toFixed(2),
        `"${b.notes.join('; ').replace(/"/g, '""')}"`].join(','));
    return;
  }
  if (!Object.keys(totals).length) { console.log('No activity in range.'); return; }
  let grand = 0;
  for (const [p, days] of Object.entries(totals).sort()) {
    const sum = Object.values(days).reduce((s, b) => s + b.auto + b.manual, 0);
    grand += sum;
    console.log(`${p}  ${fmt(sum)}`);
    for (const [d, b] of Object.entries(days).sort())
      console.log(`  ${d}  ${fmt(b.auto + b.manual)}${b.manual ? `  (manual ${fmt(b.manual)}${b.notes.length ? ': ' + b.notes.join('; ') : ''})` : ''}`);
  }
  if (Object.keys(totals).length > 1) console.log(`TOTAL  ${fmt(grand)}`);
}

const args = process.argv.slice(2);
if (args[0] === '--log') { try { await log(); } catch {} }
else if (args[0] === 'add') add(args.slice(1));
else if (args[0] === 'list') list(args.slice(1));
else if (args[0] === 'move') move(args.slice(1));
else report(args);
