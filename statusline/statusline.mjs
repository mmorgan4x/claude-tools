#!/usr/bin/env node
// Claude Code status line: reads session JSON on stdin, prints up to three lines.
// Layout and colours follow Paul Robello's statusline.sh, plus extras at the end of the status line.
// Line 1: ❯ last user prompt
// Line 2: 📁 path | 🌿 branch ✓/● ↑↓ | 🤖 model (effort) | 🧠 CR: context remaining | 📋 todos | 📊 5h / 7d
//         | cache | 💰 cost | PR | 🌳 worktree          /rc (right edge)
//         | ⚙ processes (this session + orphans, from proc-watch)
// Line 3: ⏳ progress (first line of ~/.claude/progress/<session>.txt, if updated in the last 15 min)
// Line 4: Session: name (centred) … claude --resume <session id> (right edge)
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, openSync, readFileSync, readSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { CLAUDE_DIR, duration, readJson } from '../lib/common.mjs';

// Claude Code reruns this every refreshInterval (5 s here) and kills a run still going with `taskkill /T /F`.
// With many sessions open, slow or stuck runs piled up (129 at once on 2026-12-24), so every run
// exits on its own: stdin is read for at most STDIN_MS and the whole script for at most HARD_EXIT_MS.
const HARD_EXIT_MS = 3000;
const STDIN_MS = 1000;
setTimeout(() => process.exit(0), HARD_EXIT_MS).unref();

const GIT_TTL_MS = 5000;
const GIT_BUSY_MS = 3000; // another run is refreshing the git cache: show the old result meanwhile
const CTX_WARN_LEFT = 25; // context remaining: yellow below this
const CTX_CRIT_LEFT = 10; // red below this
const RATE_CRIT_PCT = 80; // plan usage: red above this
const DIR_MAX = 40;
const EDGE_MARGIN = 0; // columns kept free at the right edge
const TAIL_SPANS = [256 * 1024, 8 * 1024 * 1024]; // transcript bytes scanned for the last prompt
const SEP = ' | ';
const PROC_STALE_S = 120; // proc-watch state older than this shows "⚙ off"
const PROGRESS_STALE_MS = 15 * 60 * 1000;

const sgr = (code) => (s) => `\x1b[${code}m${s}\x1b[0m`;

// Colours sampled from Claude Code's own dark UI, so the status line matches the chat above it.
// Claude Code draws in its theme colours whatever the terminal scheme, so these are fixed.
const PALETTE = {
  dim: [153, 153, 153], // secondary text ("Baked for…", hints)
  white: [204, 204, 204], // body text
  red: [220, 90, 90], // diff "-"
  green: [80, 200, 80], // diff "+"
  yellow: [255, 193, 7], // warnings, "auto mode on"
  orange: [215, 119, 87], // Claude orange
  blue: [177, 185, 249], // file paths and inline code
  cyan: [72, 150, 140], // plan mode teal
  magenta: [175, 135, 255], // accept-edits purple
};
const colour = (name) => sgr(`38;2;${PALETTE[name].join(";")}`);
const dim = colour("dim"), white = colour("white"), red = colour("red"), green = colour("green");
const yellow = colour("yellow"), orange = colour("orange"), blue = colour("blue"), cyan = colour("cyan");
const magenta = colour("magenta");

const link = (url, text) => `\x1b]8;;${url}\x07${text}\x1b]8;;\x07`;
// Terminal cells: emoji take two.
const width = (s) =>
  [...s.replace(/\x1b\]8;;.*?\x07/g, '').replace(/\x1b\[[0-9;]*m/g, '')].reduce(
    (n, ch) => n + (ch.codePointAt(0) >= 0x1f300 ? 2 : 1),
    0,
  );

function shortDir(dir) {
  const sep = dir.includes('\\') ? '\\' : '/';
  let p = dir.split(/[\\/]/).join(sep);
  const home = homedir().split(/[\\/]/).join(sep);
  if (p.toLowerCase() === home.toLowerCase()) return '~';
  if (p.toLowerCase().startsWith(home.toLowerCase() + sep)) p = '~' + p.slice(home.length);
  if (p.length <= DIR_MAX) return p;
  const parts = p.split(sep);
  for (let keep = Math.min(3, parts.length - 1); keep >= 1; keep--) {
    const short = '…' + sep + parts.slice(-keep).join(sep);
    if (short.length <= DIR_MAX) return short;
  }
  return '…' + p.slice(-(DIR_MAX - 1));
}

const cachePath = (kind, sessionId) =>
  join(tmpdir(), `claude-statusline-${kind}-${String(sessionId).replace(/[^\w-]/g, '')}.json`);

// One `git status` call per folder every GIT_TTL_MS, shared by all sessions in that folder: the script runs
// on every UI event, and git status on a big repo takes a second or more. While one run refreshes the cache,
// the others show the previous result instead of starting their own git.
function gitInfo(dir) {
  const cacheFile = cachePath('git', createHash('md5').update(dir.toLowerCase()).digest('hex'));
  let cached = readJson(cacheFile);
  if (cached?.dir !== dir) cached = null;
  const now = Date.now();
  if (cached && now - cached.t < GIT_TTL_MS) return cached.info;
  if (cached?.busy && now - cached.busy < GIT_BUSY_MS) return cached.info;
  try {
    writeFileSync(cacheFile, JSON.stringify({ dir, t: cached?.t ?? 0, info: cached?.info ?? null, busy: now }));
  } catch {}

  let info = null;
  try {
    const out = execFileSync('git', ['--no-optional-locks', '-C', dir, 'status', '--porcelain=v2', '--branch'], {
      encoding: 'utf8',
      timeout: 1500,
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    info = { branch: '', oid: '', ahead: 0, behind: 0, dirty: 0 };
    for (const line of out.split('\n')) {
      if (line.startsWith('# branch.head ')) info.branch = line.slice(14).trim();
      else if (line.startsWith('# branch.oid ')) info.oid = line.slice(13, 20);
      else if (line.startsWith('# branch.ab ')) {
        const m = line.match(/\+(\d+) -(\d+)/);
        if (m) [info.ahead, info.behind] = [Number(m[1]), Number(m[2])];
      } else if (line && !line.startsWith('#')) info.dirty++;
    }
    if (info.branch === '(detached)') info.branch = info.oid;
  } catch {
    info = cached?.info ?? null; // timed out or failed: keep the last good result
  }

  try {
    writeFileSync(cacheFile, JSON.stringify({ dir, t: Date.now(), info }));
  } catch {}
  return info;
}

// Reduces a transcript user entry to one display line; '' for entries that aren't typed prompts.
function promptText(content) {
  if (Array.isArray(content)) {
    if (content.some((b) => b?.type === 'tool_result')) return '';
    content = content.filter((b) => b?.type === 'text').map((b) => b.text).join('\n');
  }
  if (typeof content !== 'string') return '';
  const command = content.match(/<command-name>([^<]+)<\/command-name>/);
  if (command) {
    const args = content.match(/<command-args>([^<]*)<\/command-args>/);
    return `${command[1]} ${args ? args[1] : ''}`.trim();
  }
  const text = content.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
  if (!text || text.startsWith('<') || text.startsWith('[Request interrupted')) return '';
  return text.split('\n')[0].replace(/\s+/g, ' ').trim();
}

function scanTail(file, size, span) {
  const start = Math.max(0, size - span);
  const buf = Buffer.alloc(size - start);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, buf, 0, buf.length, start);
  } finally {
    closeSync(fd);
  }
  const lines = buf.toString('utf8').split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line.includes('"type":"user"') || line.includes('"toolUseResult"')) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue; // first line of the span is usually cut mid-entry
    }
    if (entry.type !== 'user' || entry.isSidechain || entry.isMeta) continue;
    const text = promptText(entry.message?.content);
    if (text) return { text, at: Date.parse(entry.timestamp) || 0 };
  }
  return null;
}

// Transcripts grow to many MB, so only the tail is read, and only when the file has changed.
function transcriptPrompt(transcript, sessionId) {
  if (!transcript) return null;
  const cacheFile = cachePath('transcript', sessionId);
  const cached = readJson(cacheFile);
  let size;
  try {
    size = statSync(transcript).size;
  } catch {
    return cached?.prompt ?? null;
  }
  if (cached?.size === size) return cached.prompt;

  let prompt = null;
  try {
    for (const span of TAIL_SPANS) {
      prompt = scanTail(transcript, size, span);
      if (prompt || cached?.prompt || span >= size) break;
    }
  } catch {}
  prompt ||= cached?.prompt ?? null;
  try {
    writeFileSync(cacheFile, JSON.stringify({ size, prompt }));
  } catch {}
  return prompt;
}

// The transcript is written a moment after a prompt is submitted, and submitting doesn't trigger a redraw.
// The UserPromptSubmit hook (this script with --record-prompt) saves the text at once, so the next
// timed refresh can show it; whichever source is newer wins.
function lastPrompt(transcript, sessionId) {
  const written = transcriptPrompt(transcript, sessionId);
  const submitted = readJson(cachePath('submitted', sessionId));
  if (submitted?.text && submitted.at >= (written?.at ?? 0)) return submitted.text;
  return written?.text || '';
}

function recordPrompt(hook) {
  const text = promptText(hook.prompt);
  if (!hook.session_id || !text) return;
  try {
    writeFileSync(cachePath('submitted', hook.session_id), JSON.stringify({ text, at: Date.now() }));
  } catch {}
}

// Session name set with /rename: the newest "custom-title" entry in the transcript.
// Only bytes added since the last run are scanned; offset and title are cached per session.
function sessionName(transcript, sessionId) {
  if (!transcript) return '';
  const cacheFile = cachePath('title', sessionId);
  const cached = readJson(cacheFile);
  let size;
  try {
    size = statSync(transcript).size;
  } catch {
    return cached?.title || '';
  }
  let { offset = 0, title = '' } = cached?.file === transcript ? cached : {};
  if (size < offset) [offset, title] = [0, ''];
  if (size > offset) {
    try {
      const buf = Buffer.alloc(size - offset);
      const fd = openSync(transcript, 'r');
      try {
        readSync(fd, buf, 0, buf.length, offset);
      } finally {
        closeSync(fd);
      }
      const text = buf.toString('utf8');
      const end = text.lastIndexOf('\n') + 1; // leave a partly written last line for next time
      for (const line of text.slice(0, end).split('\n')) {
        if (!line.includes('"custom-title"')) continue;
        try {
          const entry = JSON.parse(line);
          if (entry.type === 'custom-title' && entry.customTitle) title = entry.customTitle;
        } catch {}
      }
      offset += Buffer.byteLength(text.slice(0, end));
      writeFileSync(cacheFile, JSON.stringify({ file: transcript, offset, title }));
    } catch {}
  }
  return title;
}

// Pending + in-progress items from the session's todo list (legacy store) or task list.
// Processes owned by this session plus orphans, from the proc-watch watcher's state.json.
// Hidden when state.json doesn't exist; red "⚙ off" when it is unreadable or stale (it rewrites the file every few seconds).
function procText(sessionId, now) {
  const st = readJson(join(CLAUDE_DIR, 'proc-watch', 'state.json'));
  if (!st) return ''; // watcher never ran on this PC (not installed, or blocked by Smart App Control)
  if (!st.updated || now - st.updated > PROC_STALE_S) return red('⚙  off');
  const own = (st.sessions || []).find((s) => s.sessionId === sessionId)?.count ?? 0;
  const orphans = (st.orphans || []).length;
  return '⚙  ' + white(own) + (orphans ? ' ' + orange(`+${orphans} orphan${orphans === 1 ? '' : 's'}`) : '');
}

// First line of ~/.claude/progress/<session>.txt, written by long tasks; hidden once it goes quiet.
function progressLine(sessionId) {
  try {
    const file = join(CLAUDE_DIR, 'progress', `${sessionId}.txt`);
    if (Date.now() - statSync(file).mtimeMs > PROGRESS_STALE_MS) return '';
    return readFileSync(file, 'utf8').split(/\r?\n/, 1)[0].trim();
  } catch {
    return '';
  }
}

function openTodos(sessionId) {
  const root = CLAUDE_DIR;
  let items = [];
  try {
    const dir = join(root, 'todos');
    const newest = readdirSync(dir)
      .filter((f) => f.startsWith(`${sessionId}-`) && f.endsWith('.json'))
      .map((f) => join(dir, f))
      .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
    if (newest) items = readJson(newest) || [];
  } catch {}
  try {
    const dir = join(root, 'tasks', sessionId);
    for (const f of readdirSync(dir)) if (f.endsWith('.json')) items.push(readJson(join(dir, f)));
  } catch {}
  return items.filter((t) => t?.status === 'pending' || t?.status === 'in_progress').length;
}

// Built-in theme values for the two colours a user message is drawn in (pointer: inactive, body: text).
const BASE_COLOURS = {
  dark: { text: 'rgb(255,255,255)', inactive: 'rgb(153,153,153)' },
  light: { text: 'rgb(0,0,0)', inactive: 'rgb(102,102,102)' },
};

function rgbParams(colour) {
  const rgb = typeof colour === 'string' && colour.match(/rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/);
  return rgb ? `2;${rgb[1]};${rgb[2]};${rgb[3]}` : '';
}

// SGR parameters Claude Code's chat uses for user messages in the active custom theme; null without one.
function userMessageStyle() {
  const root = CLAUDE_DIR;
  const theme = readJson(join(root, 'settings.json'))?.theme;
  if (typeof theme !== 'string' || !theme.startsWith('custom:')) return null;
  const def = readJson(join(root, 'themes', `${theme.slice('custom:'.length)}.json`));
  const bg = rgbParams(def?.overrides?.userMessageBackground);
  if (!bg) return null;
  const base = BASE_COLOURS[def.base] ?? BASE_COLOURS.dark;
  const fg = (key) => rgbParams(def.overrides[key]) || rgbParams(base[key]);
  return { bg: `48;${bg}`, text: `38;${fg('text')}`, pointer: `38;${fg('inactive')}` };
}

// Undocumented: an active /remote-control bridge is recorded in ~/.claude/sessions/<pid>.json.
function remoteControlUrl(sessionId) {
  let latest = null;
  try {
    const dir = join(CLAUDE_DIR, 'sessions');
    for (const f of readdirSync(dir)) {
      if (!f.endsWith('.json')) continue;
      const session = readJson(join(dir, f));
      if (session?.sessionId === sessionId && (session.updatedAt ?? 0) >= (latest?.updatedAt ?? 0)) latest = session;
    }
  } catch {}
  return latest?.bridgeSessionId ? `https://claude.ai/code/${latest.bridgeSessionId}` : '';
}

// Drops the lowest-priority segments until the line fits.
function fit(segments, max) {
  const kept = segments.filter(Boolean);
  const total = () => kept.reduce((n, s) => n + width(s.text), 0) + SEP.length * Math.max(0, kept.length - 1);
  while (kept.length > 1 && total() > max) {
    let lowest = 0;
    for (let i = 1; i < kept.length; i++) if (kept[i].pri <= kept[lowest].pri) lowest = i;
    kept.splice(lowest, 1);
  }
  return kept.map((s) => s.text).join(SEP);
}

function rateText(label, win, now) {
  if (win?.used_percentage == null) return '';
  const pct = Math.round(win.used_percentage);
  const left = (win.resets_at ?? 0) - now;
  if (win.resets_at != null && left <= 0) return ''; // window already reset; percentage is stale
  const colour = pct > RATE_CRIT_PCT ? red : yellow;
  return colour(`${label}: ${pct}%`) + (left > 0 ? dim(` (${duration(left)})`) : '');
}

// Session name as a labelled title: "Session: check-overage-status" (name shown as-is).
const title = (name) =>
  dim('Session: ') + magenta(name);

function render(data) {
  const now = Math.floor(Date.now() / 1000);
  const cols = Number(process.env.COLUMNS) || 120;
  const max = Math.max(20, cols - EDGE_MARGIN);

  // Status line
  const dir = data.workspace?.current_dir || data.cwd || process.cwd();
  const git = gitInfo(dir);
  let gitText = '';
  if (git?.branch) {
    gitText = cyan(`🌿 ${git.branch} ${git.dirty ? '●' : '✓'}`);
    if (git.ahead) gitText += ' ' + green(`↑${git.ahead}`);
    if (git.behind) gitText += ' ' + red(`↓${git.behind}`);
  }

  let model = '🤖 ' + white(data.model?.display_name || data.model?.id || 'Claude');
  if (data.effort?.level) model += dim(` (${data.effort.level})`);
  if (data.fast_mode) model += dim(' · ') + yellow('fast');
  if (data.agent?.name) model += dim(' · ') + data.agent.name;

  const used = data.context_window?.used_percentage;
  const left = data.context_window?.remaining_percentage ?? (used == null ? null : 100 - used);
  let context = '🧠 ' + white('CR: --%');
  if (left != null) {
    const pct = Math.max(0, Math.min(100, Math.round(left)));
    const colour = pct < CTX_CRIT_LEFT ? red : pct < CTX_WARN_LEFT ? orange : white;
    context = '🧠 ' + colour(`CR: ${pct}%`);
  }

  const name = data.session_name || (data.session_id ? sessionName(data.transcript_path, data.session_id) : '');
  const todos = data.session_id ? openTodos(data.session_id) : 0;
  const remote = data.session_id ? remoteControlUrl(data.session_id) : '';
  const rates = [
    rateText('5h', data.rate_limits?.five_hour, now),
    rateText('7d', data.rate_limits?.seven_day, now),
  ].filter(Boolean);

  const cache = data.prompt_cache;
  let cacheText = '';
  if (cache?.caching_observed) {
    const ttl = (cache.expires_at ?? 0) - now;
    cacheText = cache.warm && ttl > 0 ? `cache ${green('●')} ${duration(ttl)}` : `cache ${dim('○ cold')}`;
  }
  const cost = data.cost?.total_cost_usd;
  const pr = data.pr?.number
    ? `PR ${data.pr.url ? link(data.pr.url, `#${data.pr.number}`) : `#${data.pr.number}`}` +
      (data.pr.review_state ? dim(` ${data.pr.review_state}`) : '')
    : '';

  // Remote control badge sits at the right edge; the other segments get the room that's left.
  const badge = remote ? link(remote, green('/rc')) : '';
  const room = badge ? max - width(badge) - 2 : max;

  let proc;
  // Narrow terminals drop the lowest priorities first.
  let line1 = fit(
    [
      { pri: 9, text: '📁 ' + blue(shortDir(dir)) },
      gitText && { pri: 8, text: gitText },
      { pri: 11, text: model },
      { pri: 10, text: context },
      todos > 0 && { pri: 6, text: '📋 ' + yellow(todos) },
      rates.length && { pri: 7, text: '📊 ' + rates.join(' ') },
      cacheText && { pri: 4, text: cacheText },
      cost > 0 && { pri: 3, text: '💰 ' + white(`$${cost.toFixed(2)}`) },
      pr && { pri: 5, text: pr },
      data.worktree?.name && { pri: 1, text: '🌳 ' + green(data.worktree.name) },
      (proc = data.session_id && procText(data.session_id, now)) && { pri: 2, text: proc },
    ],
    room,
  );
  if (badge) line1 += ' '.repeat(Math.max(2, max - width(line1) - width(badge))) + badge;

  // Last prompt goes above the status line.
  const lines = [line1];
  const prompt = [...lastPrompt(data.transcript_path, data.session_id || 'default')];
  if (prompt.length) {
    const limit = max - 3;
    const shown = prompt.length > limit ? prompt.slice(0, limit - 1).join('') + '…' : prompt.join('');
    const style = userMessageStyle();
    // Drawn like a user message in the chat, with the background carried to the right edge.
    // One SGR run, since the colour helpers reset the background.
    const fill = ' '.repeat(Math.max(1, max - 2 - width(shown)));
    lines.unshift(
      style
        ? `\x1b[${style.bg};${style.pointer}m❯ \x1b[${style.text}m${shown}${fill}\x1b[0m`
        : `${magenta('❯')} ${dim(shown)}`,
    );
  }
  const progress = data.session_id ? progressLine(data.session_id) : '';
  if (progress) {
    const p = [...progress];
    lines.push('⏳ ' + white(p.length > max - 3 ? p.slice(0, max - 4).join('') + '…' : progress));
  }
  // Resume command goes below the status line.
  // Session name centred, resume command at the right edge; the name moves left if they would touch.
  if (data.session_id) {
    const label = name ? title(name) : '';
    const resume = dim(`claude --resume ${data.session_id}`);
    const room = max - width(resume) - 2 - width(label);
    const pad = Math.max(0, Math.min(Math.floor((max - width(label)) / 2), room));
    // Leading whitespace (no-break spaces too) is trimmed when the line is drawn, so the padding
    // starts with a blank Braille cell (U+2800), which isn't whitespace.
    lines.push((pad ? '⠀' + ' '.repeat(pad - 1) : '') + label + ' '.repeat(Math.max(2, max - pad - width(label) - width(resume))) + resume);
  }
  return lines.join('\n');
}

// Session JSON on stdin. Stops at end of input, at the first complete JSON, or after STDIN_MS,
// so a pipe that never closes can't keep the process alive.
function readStdin() {
  return new Promise((resolve) => {
    let raw = '';
    let finished = false;
    const done = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      process.stdin.removeAllListeners('data');
      process.stdin.pause();
      process.stdin.unref?.();
      let data = {};
      try {
        data = JSON.parse(raw);
      } catch {}
      resolve(data);
    };
    const timer = setTimeout(done, STDIN_MS);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      raw += chunk;
      if (raw.trimEnd().endsWith('}')) {
        try {
          JSON.parse(raw);
          done();
        } catch {}
      }
    });
    process.stdin.on('end', done);
    process.stdin.on('error', done);
  });
}

const data = await readStdin();
if (process.argv.includes('--record-prompt')) {
  recordPrompt(data); // hook mode: stdout would be added to the prompt, so print nothing
} else {
  try {
    console.log(render(data));
  } catch (err) {
    console.log(`statusline error: ${err.message}`);
  }
  // Plan-usage history (5h / 7d %), logged for usage.mjs and budget.mjs; see ../usage/README.md.
  try {
    (await import('../usage/record.mjs')).record(data);
  } catch {}
}
