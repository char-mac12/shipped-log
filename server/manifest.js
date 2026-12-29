import { fileURLToPath } from 'node:url';
import { ShippedStore, readUsageLimitManager } from './store.js';
import { createTranscriptScanner } from './transcripts.js';
import { listPrs, repoOfUrl } from './github.js';
import {
  ADHOC, enrichPrs, shippedDays, projectsIn, standup, standupMarkdown, releaseNotes, usageByDay, dayKey,
} from './model.js';

// The extension manifest (agent-wrangler docs/extensions.md). `dir` is the repo
// root so the board half's files resolve inside `<dir>/public/`.
export const dir = fileURLToPath(new URL('..', import.meta.url));

export const ID = 'shipped-log';
export const VERSION = '0.1.0';
export const STATE_KEY = 'shippedLog';
const REFRESH_MS = 10 * 60_000;
const DAY = 24 * 3_600_000;
const KEEP_SESSIONS_MS = 8 * DAY;
const LOG_DAYS = 30;

// The board's Claude sessions, with their task and folder.
export function boardSessions(graph) {
  const assignments = graph?.tasks?.assignments || {};
  const out = {};
  for (const s of graph?.sessions || []) {
    if (!s?.sessionId || s.agent !== 'claude') continue;
    out[s.sessionId] = {
      label: s.label || s.sessionId.slice(0, 8),
      taskId: assignments[s.sessionId] || ADHOC,
      cwd: s.cwd || null,
      repoSlug: s.repoSlug || null,
    };
  }
  return out;
}

export function boardTasks(graph) {
  const out = {};
  for (const t of graph?.tasks?.tasks || []) if (t?.id) out[t.id] = t.name || t.id;
  return out;
}

export function extraRepos(setting) {
  return String(setting || '').split(/[\s,]+/).map((r) => r.trim()).filter((r) => /^[\w.-]+\/[\w.-]+$/.test(r));
}

// One refresh: read transcripts for what each session opened and when it was
// active, then fetch every PR of every repo involved.
export function createRefresher({ scanner = createTranscriptScanner(), list = listPrs, clock = () => Date.now() } = {}) {
  let graph = null;
  let running = null;
  let last = 0;

  async function refresh(host) {
    if (running) return running;
    running = (async () => {
      const now = clock();
      last = now;
      const state = host.stores.data.state;
      const sessions = boardSessions(graph);
      Object.assign(state.taskNames, boardTasks(graph));

      // A folder shared by several cards can't be split between them.
      const byCwd = new Map();
      for (const s of Object.values(sessions)) if (s.cwd) byCwd.set(s.cwd, (byCwd.get(s.cwd) || 0) + 1);
      for (const [id, s] of Object.entries(sessions)) {
        const known = state.sessions[id] || {};
        state.sessions[id] = { label: s.label, taskId: s.taskId, repoSlug: s.repoSlug, hours: known.hours || [], shared: false };
        if (!s.cwd) continue;
        if (byCwd.get(s.cwd) > 1) { state.sessions[id].shared = true; continue; }
        try {
          const found = await scanner.scan(s.cwd);
          state.sessions[id].hours = found.hours.filter((h) => now - h <= KEEP_SESSIONS_MS);
          for (const [url, at] of Object.entries(found.created)) {
            state.openedBy[url] = { sessionId: id, label: s.label, taskId: s.taskId, at };
          }
        } catch (err) {
          host.log(`transcript scan failed for ${s.label}: ${err.message}`);
        }
      }
      for (const [id, s] of Object.entries(state.sessions)) {
        if (sessions[id]) continue;
        s.hours = (s.hours || []).filter((h) => now - h <= KEEP_SESSIONS_MS);
        if (!s.hours.length) delete state.sessions[id];
      }

      const repos = new Set(extraRepos(host.settings.get('extraRepos')));
      for (const s of Object.values(sessions)) if (s.repoSlug) repos.add(s.repoSlug);
      for (const url of Object.keys(state.openedBy)) { const r = repoOfUrl(url); if (r) repos.add(r); }
      for (const repo of repos) {
        const res = await list(repo);
        const prev = state.repos[repo];
        state.repos[repo] = res.ok
          ? { fetchedAt: now, error: null, prs: res.prs }
          : { fetchedAt: prev?.fetchedAt ?? null, error: res.error, prs: prev?.prs || [] };
        if (!res.ok) host.log(`couldn't list PRs for ${repo}: ${res.error}`);
      }
      state.lastRefresh = now;
      host.stores.data.save();
      await host.rebuild();
    })().finally(() => { running = null; });
    return running;
  }

  return {
    refresh,
    noteGraph(g) { if (g) graph = g; },
    get graph() { return graph; },
    tick(host) {
      if (!graph) return null;
      if (clock() - last < REFRESH_MS) return null;
      return refresh(host);
    },
  };
}

const refresher = createRefresher();

// Inputs for the model from the store and the live board.
function inputs(host, graph) {
  const state = host.stores.data.state;
  const tasks = { ...state.taskNames, ...boardTasks(graph) };
  const prs = Object.values(state.repos).flatMap((r) => r.prs || []);
  const live = boardSessions(graph);
  const sessions = {};
  for (const [id, s] of Object.entries(state.sessions)) {
    sessions[id] = { ...s, ...(live[id] ? { label: live[id].label, taskId: live[id].taskId, repoSlug: live[id].repoSlug } : {}) };
  }
  const createdBy = {};
  for (const [url, o] of Object.entries(state.openedBy)) {
    createdBy[url] = o;
    // An archived session's PRs keep its label and task.
    if (!sessions[o.sessionId]) sessions[o.sessionId] = { label: o.label, taskId: o.taskId, repoSlug: repoOfUrl(url), hours: [] };
  }
  return { prs, createdBy, sessions, tasks };
}

// The graph contributor runs every ~4s: only rebuild the model when the data
// changed or the minute ticked over.
let memo = { key: null, value: null };
function stateFor(host, graph) {
  const now = Date.now();
  const store = host.stores.data;
  const key = `${store.version}:${Math.floor(now / 60_000)}:${host.settings.get('standupTime') || ''}`;
  if (memo.key === key && memo.value) return memo.value;
  const inp = inputs(host, graph);
  const enriched = enrichPrs(inp);
  const usage = usageByDay(readUsageLimitManager(), now);
  const su = standup(enriched, { now, sessions: inp.sessions, tasks: inp.tasks, usage });
  const slim = (p) => ({ url: p.url, number: p.number, title: p.title, repo: p.repo, state: p.state, mergedAt: p.mergedAt, createdAt: p.createdAt, additions: p.additions, deletions: p.deletions, sessionLabel: p.sessionLabel, projectKey: p.projectKey, projectName: p.projectName, draft: p.draft });
  const slimDay = (d) => ({ ...d, merged: d.merged.map(slim) });
  const slimProject = (p) => ({ ...p, merged: p.merged.map(slim), opened: p.opened.map(slim), open: p.open.map(slim) });
  const value = {
    lastRefresh: store.state.lastRefresh,
    repos: Object.entries(store.state.repos).map(([repo, r]) => ({ repo, fetchedAt: r.fetchedAt, error: r.error, count: (r.prs || []).length })),
    standup: {
      today: { ...su.today, projects: su.today.projects.map(slimProject) },
      yesterday: { ...su.yesterday, projects: su.yesterday.projects.map(slimProject) },
      markdown: standupMarkdown(su),
    },
    days: shippedDays(enriched, { now, days: LOG_DAYS }).map(slimDay),
    projects: { 7: projectsIn(enriched, { now, days: 7 }), 30: projectsIn(enriched, { now, days: LOG_DAYS }) },
    today: dayKey(now),
    standupTime: host.settings.get('standupTime') || '09:00',
  };
  memo = { key, value };
  return value;
}

export default {
  id: ID,
  label: 'Shipped Log',
  version: VERSION,
  description: 'A Shipped tab: a daily standup per project, and every PR your repos merged, day by day, with release notes.',
  help: 'Reads each Claude session\'s transcript to see which PRs it opened and when it was working, and lists every PR in those repos with the GitHub CLI (gh). The standup is built from that data: what merged, what opened, what\'s still open, which sessions worked, and (with Usage Limit Manager installed) how much of your limit each project used.',
  author: 'char-mac12',
  defaultEnabled: true,
  dir,
  requires: ['board:rebuild'],
  engines: { wranglerApi: '^2.0.0' },
  boardApi: '^2.0.0',

  settings: [
    {
      key: 'standupTime',
      type: 'text',
      label: 'Standup notification time',
      help: 'When the "Your standup is ready" notification appears each day, as HH:MM in your local time. Empty uses 09:00.',
      placeholder: '09:00',
    },
    {
      key: 'extraRepos',
      type: 'text',
      label: 'Also watch these repos',
      help: 'owner/repo names, separated by commas, for repos no board session works in. Repos your sessions use are picked up on their own.',
      placeholder: 'owner/repo, owner/other',
    },
  ],

  stores: { data: () => new ShippedStore() },

  handlers: [
    {
      type: 'shipped-log-refresh',
      async handler(msg, host, reply) {
        await refresher.refresh(host);
        reply?.({ ok: true });
      },
    },
    {
      type: 'shipped-log-notes',
      async handler(msg, host, reply) {
        const days = Number(msg.days) === 30 ? 30 : 7;
        const markdown = releaseNotes(enrichPrs(inputs(host, refresher.graph)), { project: String(msg.project || ''), now: Date.now(), days });
        reply?.({ markdown });
      },
    },
  ],

  graph: ({ host, graph }) => {
    refresher.noteGraph(graph);
    return { [STATE_KEY]: stateFor(host, graph) };
  },

  sweeps: [{ id: 'refresh', everyMs: 15_000, run: ({ host }) => refresher.tick(host) }],

  board: { client: 'public/index.js', styles: 'public/styles.css' },
};
