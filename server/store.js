import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// The extension's one file. The wrangler hands a store factory no data dir, so
// this resolves the same one the wrangler uses (AW_DATA_DIR, else
// ~/.agent-wrangler). A dev instance sets AW_DATA_DIR, so its data stays apart.
export function dataDir() {
  return process.env.AW_DATA_DIR || path.join(os.homedir(), '.agent-wrangler');
}

export function emptyState() {
  return {
    version: 1,
    // { "owner/repo": { fetchedAt, error, prs: [...] } }
    repos: {},
    // { prUrl: { sessionId, label, taskId, at } }: which board session opened a
    // PR, kept after the session is archived so the log still says who.
    openedBy: {},
    // { sessionId: { label, taskId, repoSlug, hours: [hourStartMs] } }: kept for
    // 8 days so yesterday's standup still has sessions archived since.
    sessions: {},
    // { taskId: name }: kept so an archived task's PRs keep its name.
    taskNames: {},
    lastRefresh: null,
  };
}

export function normalizeState(raw) {
  const s = emptyState();
  if (!raw || typeof raw !== 'object') return s;
  for (const k of ['repos', 'openedBy', 'sessions', 'taskNames']) if (raw[k] && typeof raw[k] === 'object' && !Array.isArray(raw[k])) s[k] = raw[k];
  if (Number.isFinite(raw.lastRefresh)) s.lastRefresh = raw.lastRefresh;
  return s;
}

export class ShippedStore {
  constructor({ file = path.join(dataDir(), 'shipped-log.json') } = {}) {
    this.file = file;
    let raw = null;
    try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* missing: start empty */ }
    this.state = normalizeState(raw);
    this.version = 0;
  }

  save() {
    this.version += 1;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.state));
      fs.renameSync(tmp, this.file);
      return true;
    } catch {
      return false;
    }
  }
}

// Usage Limit Manager's state file, if it's installed. Read-only.
export function readUsageLimitManager() {
  try {
    return JSON.parse(fs.readFileSync(path.join(dataDir(), 'usage-limit-manager.json'), 'utf8'));
  } catch {
    return null;
  }
}
