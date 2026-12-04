#!/usr/bin/env node
// Claude usage report.
//   Plan limits: limits.jsonl, written by record.mjs from the status line.
//   Tokens: Claude Code transcripts, ~/.claude/projects/**/*.jsonl.
// Usage: node usage.mjs [days]      default 14
//        node usage.mjs [days] --json
import { readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const LIMITS = 'C:/Users/mmorg/OneDrive/claude/usage/limits.jsonl'; // data in OneDrive (backed up)
const PROJECTS = join(homedir(), '.claude', 'projects');
const args = process.argv.slice(2);
const DAYS = Number(args.find((a) => /^\d+$/.test(a))) || 14;
const AS_JSON = args.includes('--json');
const JITTER_S = 120;

// "Weighted" = input-token equivalents at API price ratios: a rough proxy for what plan limits count.
const W = { in: 1, cw5m: 1.25, cw1h: 2, read: 0.1, out: 5 };
const weight = (r) => r.in * W.in + (r.cw - r.cw1h) * W.cw5m + r.cw1h * W.cw1h + r.read * W.read + r.out * W.out;

const DAY_MS = 86400000;
const fmt = (n) =>
  n >= 1e9 ? (n / 1e9).toFixed(1) + 'B' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(Math.round(n));
const bar = (v, max, w = 20) => {
  const n = max > 0 ? (v / max) * w : 0;
  return '█'.repeat(Math.floor(n)) + (n % 1 >= 0.5 ? '▌' : '');
};
const meter = (pct, w = 20) => {
  const n = Math.max(0, Math.min(w, Math.round((pct / 100) * w)));
  return '█'.repeat(n) + '░'.repeat(w - n);
};
const localDay = (ms) => new Date(ms).toLocaleDateString('en-CA'); // YYYY-MM-DD, local time
const dayLabel = (d) => new Date(d + 'T12:00').toLocaleDateString('en-US', { weekday: 'short', month: '2-digit', day: '2-digit' });
const when = (s) =>
  new Date(s * 1000).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const r = (s, n) => String(s).padStart(n);
const l = (s, n) => String(s).padEnd(n);

function duration(secs) {
  if (secs < 60) return '<1m';
  const d = Math.floor(secs / 86400), h = Math.floor((secs % 86400) / 3600), m = Math.floor((secs % 3600) / 60);
  if (d) return h ? `${d}d ${h}h` : `${d}d`;
  if (h) return m ? `${h}h ${m}m` : `${h}h`;
  return `${m}m`;
}

function projectName(cwd) {
  if (!cwd) return '?';
  const p = cwd.replace(/\\/g, '/');
  return p.toLowerCase() === homedir().replace(/\\/g, '/').toLowerCase() ? '~' : basename(p);
}

// One record per API response. Transcripts repeat a message once per content block (and resumed
// sessions copy old ones), so records are keyed by message id, keeping the most complete copy.
function loadMessages(sinceMs) {
  const byId = new Map();
  let files = [];
  try {
    files = readdirSync(PROJECTS, { recursive: true }).filter((f) => String(f).endsWith('.jsonl'));
  } catch {}
  for (const f of files) {
    let text;
    try {
      text = readFileSync(join(PROJECTS, f), 'utf8');
    } catch {
      continue;
    }
    for (const line of text.split('\n')) {
      if (!line.includes('"usage"') || !line.includes('"assistant"')) continue;
      let e;
      try {
        e = JSON.parse(line);
      } catch {
        continue;
      }
      const m = e.message, u = m?.usage;
      if (e.type !== 'assistant' || !u || !m.model || m.model.startsWith('<')) continue;
      const ts = Date.parse(e.timestamp);
      if (!(ts >= sinceMs)) continue;
      const cw = u.cache_creation_input_tokens || 0;
      const rec = {
        ts,
        model: m.model.replace(/^claude-/, ''),
        project: projectName(e.cwd),
        session: e.sessionId,
        in: u.input_tokens || 0,
        cw,
        cw1h: Math.min(cw, u.cache_creation?.ephemeral_1h_input_tokens || 0),
        read: u.cache_read_input_tokens || 0,
        out: u.output_tokens || 0,
      };
      const key = m.id || e.uuid;
      const prev = byId.get(key);
      if (!prev || rec.out >= prev.out) byId.set(key, rec);
    }
  }
  return [...byId.values()];
}

function aggregate(recs, keyOf) {
  const map = new Map();
  for (const rec of recs) {
    const k = keyOf(rec);
    const a = map.get(k) ?? { key: k, msgs: 0, in: 0, cw: 0, read: 0, out: 0, w: 0, sessions: new Set() };
    a.msgs++;
    a.in += rec.in;
    a.cw += rec.cw;
    a.read += rec.read;
    a.out += rec.out;
    a.w += weight(rec);
    a.sessions.add(rec.session);
    map.set(k, a);
  }
  return map;
}

// Windows from limits.jsonl: one per (name, resets_at), with the peak percentage seen.
function loadWindows() {
  let text = '';
  try {
    text = readFileSync(LIMITS, 'utf8');
  } catch {
    return [];
  }
  const rows = text
    .split('\n')
    .filter(Boolean)
    .map((s) => {
      try {
        return JSON.parse(s);
      } catch {
        return null;
      }
    })
    .filter((x) => x?.win && x.pct != null)
    .sort((a, b) => (a.resets_at ?? 0) - (b.resets_at ?? 0));
  const windows = [];
  for (const row of rows) {
    const w = windows.findLast((x) => x.win === row.win);
    if (w && Math.abs((row.resets_at ?? 0) - (w.resets_at ?? 0)) <= JITTER_S) {
      w.peak = Math.max(w.peak, row.pct);
      w.last = row.t > w.last ? row.t : w.last;
    } else windows.push({ win: row.win, resets_at: row.resets_at, peak: row.pct, last: row.t });
  }
  return windows;
}

const LABEL = { five_hour: '5h', seven_day: '7d' };
const SPAN_S = { five_hour: 5 * 3600, seven_day: 7 * 86400 };

const now = Date.now(), nowS = Math.floor(now / 1000);
const startDay = localDay(now - (DAYS - 1) * DAY_MS);
const sinceMs = new Date(startDay + 'T00:00').getTime();
const recs = loadMessages(sinceMs);
const windows = loadWindows();

const days = [];
for (let i = DAYS - 1; i >= 0; i--) days.push(localDay(now - i * DAY_MS));
const byDay = aggregate(recs, (x) => localDay(x.ts));
const byProject = [...aggregate(recs, (x) => x.project).values()].sort((a, b) => b.w - a.w);
const byModel = [...aggregate(recs, (x) => x.model).values()].sort((a, b) => b.w - a.w);
const total = aggregate(recs, () => 'all').get('all');

if (AS_JSON) {
  const plain = (a) => ({ ...a, sessions: a.sessions.size });
  console.log(
    JSON.stringify(
      {
        days: days.map((d) => ({ day: d, ...(byDay.has(d) ? plain(byDay.get(d)) : {}) })),
        projects: byProject.map(plain),
        models: byModel.map(plain),
        windows,
      },
      null,
      1,
    ),
  );
  process.exit(0);
}

const out = [];
out.push(`Claude usage · ${new Date(now).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`);
out.push('');

// Plan limits
out.push('Plan limits');
if (!windows.length) {
  out.push('  No history yet. The status line logs it from now on (claude.ai plan sessions only).');
} else {
  for (const win of [...new Set(windows.map((w) => w.win))]) {
    const cur = windows.findLast((w) => w.win === win);
    const label = l(LABEL[win] ?? win, 4);
    if (cur.resets_at && cur.resets_at > nowS)
      out.push(`  ${label}${r(Math.round(cur.peak) + '%', 4)}  ${meter(cur.peak)}  resets in ${duration(cur.resets_at - nowS)}`);
    else out.push(`  ${label}  0%  ${meter(0)}  (last window ended ${cur.resets_at ? when(cur.resets_at) : '?'})`);
  }
  const recent = (win, n, title) => {
    const list = windows.filter((w) => w.win === win && w.resets_at).slice(-n);
    if (list.length < 2 && !(list[0]?.resets_at <= nowS)) return;
    out.push('', `  ${title}`);
    for (const w of list.reverse()) {
      const start = w.resets_at - SPAN_S[win];
      const live = w.resets_at > nowS ? '  ← now' : '';
      out.push(`  ${l(when(start), 24)}${r(Math.round(w.peak) + '%', 5)}  ${meter(w.peak)}${live}`);
    }
  };
  recent('five_hour', 10, 'Recent 5-hour windows (start, peak)');
  recent('seven_day', 6, 'Weekly windows (start, peak)');
}

// Tokens per day
out.push('', `Tokens, last ${DAYS} days`);
out.push(`  ${l('Day', 10)}${r('Sess', 5)}${r('Msgs', 6)}${r('Output', 8)}${r('Input', 8)}${r('CacheRd', 9)}${r('Wtd', 8)}`);
const maxW = Math.max(0, ...days.map((d) => byDay.get(d)?.w ?? 0));
for (const d of days) {
  const a = byDay.get(d);
  if (!a) {
    out.push(`  ${l(dayLabel(d), 10)}${r('-', 5)}`);
    continue;
  }
  out.push(
    `  ${l(dayLabel(d), 10)}${r(a.sessions.size, 5)}${r(a.msgs, 6)}${r(fmt(a.out), 8)}${r(fmt(a.in + a.cw), 8)}${r(fmt(a.read), 9)}${r(fmt(a.w), 8)}  ${bar(a.w, maxW)}`,
  );
}
if (total)
  out.push(
    `  ${l('Total', 10)}${r(total.sessions.size, 5)}${r(total.msgs, 6)}${r(fmt(total.out), 8)}${r(fmt(total.in + total.cw), 8)}${r(fmt(total.read), 9)}${r(fmt(total.w), 8)}`,
  );

const share = (title, list) => {
  if (!list.length) return;
  out.push('', title);
  const width = Math.min(22, Math.max(...list.map((a) => a.key.length)) + 2);
  for (const a of list.slice(0, 10))
    out.push(`  ${l(a.key.slice(0, 20), width)}${r(Math.round((a.w / total.w) * 100) + '%', 5)}${r(a.sessions.size + ' sess', 9)}${r(fmt(a.out) + ' out', 11)}  ${bar(a.w, list[0].w, 16)}`);
};
share(`By project (${DAYS} days, share of Wtd)`, byProject);
share(`By model (${DAYS} days, share of Wtd)`, byModel);

out.push('', 'Input = new input + cache writes. Wtd = input-token equivalents (output ×5, cache write ×1.25-2, cache read ×0.1).');
console.log(out.join('\n'));
