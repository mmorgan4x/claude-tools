// Called by ~/.claude/statusline.mjs on every redraw (about every 2 s per open session).
// Appends to limits.jsonl when a plan-usage window (5h, 7d, ...) starts or its percentage rises.
// Idle sessions keep redrawing with stale numbers, so within one window only increases are logged, except from a
// session that just made an API call (its cost rose): then a drop is real (a reset or credit) and is logged too.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const LOG = 'C:/Users/mmorg/OneDrive/claude/usage/limits.jsonl'; // data in OneDrive (backed up)
// Last logged value per window; also read by budget.mjs as the current numbers.
const STATE = join(homedir(), '.claude', 'usage', 'current.json');
const JITTER_S = 120; // resets_at values this close belong to the same window

function project(cwd) {
  if (!cwd) return '';
  const p = cwd.replace(/\\/g, '/');
  return p.toLowerCase() === homedir().replace(/\\/g, '/').toLowerCase() ? '~' : basename(p);
}

export function record(data) {
  const limits = data?.rate_limits;
  if (!limits || typeof limits !== 'object') return;
  const now = Math.floor(Date.now() / 1000);
  let state = {};
  try {
    state = JSON.parse(readFileSync(STATE, 'utf8'));
  } catch {}

  // A session whose cost went up since its last redraw just talked to the API: its numbers are fresh, so a lower
  // percentage from it is real (a reset or credit inside the same window, e.g. a free reset), not a stale idle session.
  const costs = (state._costs ||= {});
  const sid = data.session_id || '';
  const cost = data.cost?.total_cost_usd;
  const fresh = !!sid && typeof cost === 'number' && costs[sid] != null && cost > costs[sid];
  let costChanged = false;
  if (sid && typeof cost === 'number' && costs[sid] !== cost) {
    costs[sid] = cost; costChanged = true;
    const ids = Object.keys(costs);
    if (ids.length > 50) for (const k of ids.slice(0, ids.length - 50)) delete costs[k];
  }

  const lines = [];
  for (const [win, v] of Object.entries(limits)) {
    if (v?.used_percentage == null) continue;
    const pct = Math.round(v.used_percentage * 10) / 10;
    const reset = v.resets_at ?? null;
    if (reset != null && reset <= now) continue; // window already over; number is stale
    const last = state[win];
    if (last && reset != null && last.reset != null) {
      if (reset < last.reset - JITTER_S) continue; // older window, from an idle session
      if (reset <= last.reset + JITTER_S && (fresh ? pct === last.pct : pct <= last.pct)) continue; // same window, no rise (or no change, from a fresh session)
    } else if (last && (fresh ? pct === last.pct : pct <= last.pct)) continue;
    state[win] = { pct, reset };
    lines.push({
      t: new Date().toISOString(),
      win,
      pct,
      resets_at: reset,
      session: data.session_id,
      project: project(data.workspace?.current_dir || data.cwd),
      model: data.model?.id,
      cost: data.cost?.total_cost_usd,
    });
  }
  if (!lines.length) { if (costChanged) writeFileSync(STATE, JSON.stringify(state)); return; }
  writeFileSync(STATE, JSON.stringify(state));
  appendFileSync(LOG, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
}
