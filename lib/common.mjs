// Shared by the hours, usage and statusline scripts.
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';

export const CLAUDE_DIR = join(homedir(), '.claude');

// Logs live outside the repo: CLAUDE_TOOLS_DATA if set, else OneDrive/claude (backed up), else ~/.claude/tools-data.
const oneDrive = join(homedir(), 'OneDrive');
export const DATA_DIR =
  process.env.CLAUDE_TOOLS_DATA || (existsSync(oneDrive) ? join(oneDrive, 'claude') : join(CLAUDE_DIR, 'tools-data'));

export const JITTER_S = 120; // resets_at values this close belong to the same plan-usage window

export function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

export function duration(secs) {
  secs = Math.max(0, Math.round(secs));
  if (secs < 60) return '<1m';
  const d = Math.floor(secs / 86400), h = Math.floor((secs % 86400) / 3600), m = Math.floor((secs % 3600) / 60);
  if (d) return h ? `${d}d ${h}h` : `${d}d`;
  if (h) return m ? `${h}h ${m}m` : `${h}h`;
  return `${m}m`;
}

// Folder name of a working directory; '~' for the home folder.
export function projectName(cwd) {
  if (!cwd) return '';
  const p = cwd.replace(/\\/g, '/');
  return p.toLowerCase() === homedir().replace(/\\/g, '/').toLowerCase() ? '~' : basename(p);
}
