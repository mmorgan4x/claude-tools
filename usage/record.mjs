// Called by ../statusline/statusline.mjs on every redraw (about every 2 s per open session).
// Appends to limits.jsonl when a plan-usage window (5h, 7d, ...) starts or its percentage rises.
// Idle sessions keep redrawing with stale numbers, so within one window only increases are logged, except from a
// session that just made an API call (its cost rose): then a drop is real (a reset or credit) and is logged too.
import { appendFile, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CLAUDE_DIR, DATA_DIR, JITTER_S, projectName, readJson } from '../lib/common.mjs';

const LOG_DIR = join(DATA_DIR, 'usage');
// Last logged value per window; also read by budget.mjs as the current numbers.
const STATE_DIR = join(CLAUDE_DIR, 'usage');
const STATE = join(STATE_DIR, 'current.json');

export function record(data) {
  const limits = data?.rate_limits;
  if (!limits || typeof limits !== 'object') return;
  const now = Math.floor(Date.now() / 1000);
  const state = readJson(STATE) || {};

  // A session whose cost went up since its last redraw just talked to the API: its numbers are fresh, so a lower
  // percentage from it is real (a reset or credit inside the same window, e.g. a free reset), not a stale idle session.
  // The highest cost seen is kept: one session open in two windows reports two costs, and comparing with the last one
  // made every redraw look fresh (300k junk lines by 2026-12-23).
  const costs = (state._costs ||= {});
  const sid = data.session_id || '';
  const cost = data.cost?.total_cost_usd;
  const fresh = !!sid && typeof cost === 'number' && costs[sid] != null && cost > costs[sid];
  let costChanged = false;
  if (sid && typeof cost === 'number' && !(costs[sid] >= cost)) {
    costs[sid] = cost;
    costChanged = true;
    const ids = Object.keys(costs);
    if (ids.length > 50) for (const k of ids.slice(0, ids.length - 50)) delete costs[k];
  }

  const lines = [];
  for (const [win, v] of Object.entries(limits)) {
    if (v?.used_percentage == null) continue;
    const pct = Math.round(v.used_percentage * 10) / 10;
    const reset = v.resets_at ?? null;
    if (reset != null && reset <= now) continue; // window already over; number is stale
    if (reset != null && reset > now + 8 * 86400) continue; // no real window ends > 8 days out: test input (2026-12-24 a test run's reset 1999999999 froze logging)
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
      project: projectName(data.workspace?.current_dir || data.cwd),
      model: data.model?.id,
      cost: data.cost?.total_cost_usd,
    });
  }
  if (!lines.length && !costChanged) return;
  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(STATE, JSON.stringify(state));
  if (!lines.length) return;
  mkdirSync(LOG_DIR, { recursive: true });
  // Async: the log is in OneDrive, where a write can stall while the file syncs; a sync call would block the
  // status line's exit timer.
  appendFile(join(LOG_DIR, 'limits.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n', () => {});
}
