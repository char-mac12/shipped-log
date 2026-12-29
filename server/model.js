// Pure functions from the raw inputs (every PR in the watched repos, which
// session opened which, the board's sessions and tasks, optional usage) to what
// the Shipped tab draws: the standup, the day-by-day log and release notes.
// Day keys are the machine's local dates, which is the human's own day.

const DAY = 24 * 3_600_000;
export const ADHOC = 'adhoc';

export function dayKey(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function dayStart(ms) {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

const repoName = (repo) => String(repo).split('/').pop();

// Which project a repo belongs to when its PR wasn't opened by a board session:
// the task most of its known PRs and sessions belong to.
function repoTasks(prs, createdBy, sessions) {
  const votes = new Map();
  const vote = (repo, task) => {
    if (!repo || !task || task === ADHOC) return;
    if (!votes.has(repo)) votes.set(repo, new Map());
    const m = votes.get(repo);
    m.set(task, (m.get(task) || 0) + 1);
  };
  for (const s of Object.values(sessions)) vote(s.repoSlug, s.taskId);
  for (const p of prs) {
    const sid = createdBy[p.url]?.sessionId;
    if (sid && sessions[sid]) vote(p.repo, sessions[sid].taskId);
  }
  const out = {};
  for (const [repo, m] of votes) out[repo] = [...m.entries()].sort((a, b) => b[1] - a[1])[0][0];
  return out;
}

// Every PR with the session that opened it (if a board session did) and its project.
export function enrichPrs({ prs, createdBy = {}, sessions = {}, tasks = {} }) {
  const byRepo = repoTasks(prs, createdBy, sessions);
  return prs.map((p) => {
    const by = createdBy[p.url];
    const session = by?.sessionId ? sessions[by.sessionId] : null;
    let taskId = session?.taskId && session.taskId !== ADHOC ? session.taskId : byRepo[p.repo] || null;
    if (taskId && !tasks[taskId]) taskId = null;
    return {
      ...p,
      sessionId: session ? by.sessionId : null,
      sessionLabel: session?.label || null,
      projectKey: taskId ? `task:${taskId}` : `repo:${p.repo}`,
      projectName: taskId ? tasks[taskId] : repoName(p.repo),
    };
  });
}

// Merged PRs per day, newest day first, for the last `days` days.
export function shippedDays(enriched, { now, days = 7, project = null }) {
  const from = dayStart(now) - (days - 1) * DAY;
  const byDay = new Map();
  for (const p of enriched) {
    if (p.state !== 'merged' || !p.mergedAt || p.mergedAt < from) continue;
    if (project && p.projectKey !== project) continue;
    const k = dayKey(p.mergedAt);
    if (!byDay.has(k)) byDay.set(k, []);
    byDay.get(k).push(p);
  }
  return [...byDay.entries()]
    .sort((a, b) => (a[0] < b[0] ? 1 : -1))
    .map(([day, list]) => ({
      day,
      date: list[0].mergedAt,
      merged: list.sort((a, b) => b.mergedAt - a.mergedAt),
      additions: list.reduce((a, p) => a + (p.additions || 0), 0),
      deletions: list.reduce((a, p) => a + (p.deletions || 0), 0),
    }));
}

// Projects with any merged PR in the range, most active first, for the filter.
export function projectsIn(enriched, { now, days = 7 }) {
  const from = dayStart(now) - (days - 1) * DAY;
  const counts = new Map();
  for (const p of enriched) {
    if (p.state !== 'merged' || !p.mergedAt || p.mergedAt < from) continue;
    const c = counts.get(p.projectKey) || { key: p.projectKey, name: p.projectName, merged: 0 };
    c.merged += 1;
    counts.set(p.projectKey, c);
  }
  return [...counts.values()].sort((a, b) => b.merged - a.merged);
}

function hoursOn(hours, day) {
  return (hours || []).filter((h) => dayKey(h) === day).length;
}

// One day of the standup: per project, what merged, what opened, what's still
// open, which sessions worked (and for how many hours), and limit used.
export function standupDay(enriched, { day, sessions = {}, tasks = {}, usage = {} }) {
  const projects = new Map();
  const get = (key, name) => {
    if (!projects.has(key)) projects.set(key, { key, name, merged: [], opened: [], open: [], sessions: [], usagePct: 0 });
    return projects.get(key);
  };
  for (const p of enriched) {
    if (p.state === 'merged' && p.mergedAt && dayKey(p.mergedAt) === day) get(p.projectKey, p.projectName).merged.push(p);
    else if (p.state === 'open' && p.createdAt && dayKey(p.createdAt) === day) get(p.projectKey, p.projectName).opened.push(p);
  }
  for (const [id, s] of Object.entries(sessions)) {
    const h = hoursOn(s.hours, day);
    if (!h) continue;
    const key = s.taskId && s.taskId !== ADHOC && tasks[s.taskId] ? `task:${s.taskId}` : s.repoSlug ? `repo:${s.repoSlug}` : 'unassigned';
    const name = key === 'unassigned' ? 'Unassigned' : key.startsWith('task:') ? tasks[s.taskId] : repoName(s.repoSlug);
    get(key, name).sessions.push({ sessionId: id, label: s.label, hours: h });
  }
  for (const [taskId, pct] of Object.entries(usage[day] || {})) {
    const key = taskId !== ADHOC && tasks[taskId] ? `task:${taskId}` : 'unassigned';
    if (projects.has(key) || pct >= 1) get(key, key === 'unassigned' ? 'Unassigned' : tasks[taskId]).usagePct += pct;
  }
  // Still-open PRs, for projects that appear at all that day.
  for (const p of enriched) {
    if (p.state === 'open' && projects.has(p.projectKey)) projects.get(p.projectKey).open.push(p);
  }
  for (const pr of projects.values()) {
    pr.merged.sort((a, b) => b.mergedAt - a.mergedAt);
    pr.open.sort((a, b) => b.createdAt - a.createdAt);
    pr.sessions.sort((a, b) => b.hours - a.hours);
    pr.usagePct = Math.round(pr.usagePct * 10) / 10;
  }
  const score = (p) => p.merged.length * 10 + p.opened.length * 3 + p.sessions.reduce((a, s) => a + s.hours, 0);
  return [...projects.values()].filter((p) => score(p) > 0 || p.usagePct > 0).sort((a, b) => score(b) - score(a));
}

export function standup(enriched, opts) {
  const { now } = opts;
  const today = dayKey(now);
  const yesterday = dayKey(dayStart(now) - DAY / 2);
  return {
    today: { day: today, date: dayStart(now), projects: standupDay(enriched, { ...opts, day: today }) },
    yesterday: { day: yesterday, date: dayStart(now) - DAY, projects: standupDay(enriched, { ...opts, day: yesterday }) },
  };
}

const prLine = (p) => `#${p.number} ${p.title}`;

function list(items, max) {
  const shown = items.slice(0, max).map(prLine);
  if (items.length > max) shown.push(`…and ${items.length - max} more`);
  return shown;
}

export function limitsWorth(pct) {
  if (!(pct > 0)) return null;
  return pct < 100 ? `${Math.round(pct)}% of a 5-hour limit` : `${(pct / 100).toFixed(1)} five-hour limits`;
}

function dayMarkdown(title, projects, max) {
  const out = [`**${title}**`];
  if (!projects.length) { out.push('- Nothing recorded.'); return out; }
  for (const p of projects) {
    const bits = [];
    if (p.merged.length) bits.push(`${p.merged.length} merged`);
    if (p.opened.length) bits.push(`${p.opened.length} opened`);
    const hrs = p.sessions.reduce((a, s) => a + s.hours, 0);
    if (hrs) bits.push(`${hrs}h of sessions`);
    const used = limitsWorth(p.usagePct);
    if (used) bits.push(used);
    out.push(`- **${p.name}**${bits.length ? ` (${bits.join(', ')})` : ''}`);
    for (const line of list(p.merged, max)) out.push(`  - ✅ ${line}`);
    for (const line of list(p.opened, max)) out.push(`  - 🟡 ${line}`);
  }
  return out;
}

// The standup as Markdown, ready to paste.
export function standupMarkdown(s, { max = 8 } = {}) {
  const fmt = (ms) => new Date(ms).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'short' });
  const lines = [`## Standup: ${fmt(s.today.date)}`, ''];
  lines.push(...dayMarkdown(`Yesterday (${fmt(s.yesterday.date)})`, s.yesterday.projects, max), '');
  lines.push(...dayMarkdown('Today so far', s.today.projects, max));
  const open = new Map();
  for (const p of [...s.yesterday.projects, ...s.today.projects]) for (const pr of p.open) open.set(pr.url, { ...pr, projectName: p.name });
  if (open.size) {
    lines.push('', '**Still open**');
    for (const pr of [...open.values()].slice(0, max * 2)) lines.push(`- ${pr.projectName}: ${prLine(pr)}`);
  }
  return lines.join('\n');
}

// Conventional-commit prefix first, then a few common verbs.
export function groupOf(title) {
  const t = String(title).trim();
  const cc = /^(\w+)(\([^)]*\))?!?:/.exec(t);
  const kind = cc ? cc[1].toLowerCase() : /^(add|implement|introduce|support|create|new|build|make)\b/i.test(t) ? 'feat' : /^(fix|repair|correct|resolve)\b/i.test(t) ? 'fix' : /^(docs?|readme|document)\b/i.test(t) ? 'docs' : 'other';
  return { feat: 'Features', fix: 'Fixes', docs: 'Docs', perf: 'Performance', refactor: 'Internal', chore: 'Internal', test: 'Internal', ci: 'Internal', build: 'Internal', style: 'Internal' }[kind] || 'Other changes';
}

const GROUP_ORDER = ['Features', 'Fixes', 'Performance', 'Docs', 'Other changes', 'Internal'];

export function releaseNotes(enriched, { project, now, days = 7 }) {
  const from = dayStart(now) - (days - 1) * DAY;
  const prs = enriched.filter((p) => p.projectKey === project && p.state === 'merged' && p.mergedAt >= from).sort((a, b) => a.mergedAt - b.mergedAt);
  if (!prs.length) return '';
  const name = prs[0].projectName;
  const fmt = (ms) => new Date(ms).toLocaleDateString([], { day: 'numeric', month: 'short' });
  const lines = [`## ${name}: ${fmt(from)} – ${fmt(now)}`, '', `${prs.length} pull request${prs.length === 1 ? '' : 's'} merged.`];
  const groups = new Map();
  for (const p of prs) {
    const g = groupOf(p.title);
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(p);
  }
  for (const g of GROUP_ORDER) {
    if (!groups.has(g)) continue;
    lines.push('', `### ${g}`);
    for (const p of groups.get(g)) lines.push(`- ${p.title.replace(/^\w+(\([^)]*\))?!?:\s*/, '')} ([#${p.number}](${p.url}))`);
  }
  return lines.join('\n');
}

// Usage Limit Manager's state, folded into { day: { taskId: pct } }: each
// closed 5-hour window counts on the day it ended, the open one on today.
export function usageByDay(ulm, now) {
  const out = {};
  if (!ulm || typeof ulm !== 'object') return out;
  const add = (day, task, pct) => {
    if (!(pct > 0)) return;
    out[day] = out[day] || {};
    out[day][task] = (out[day][task] || 0) + pct;
  };
  for (const h of ulm.history || []) for (const [task, pct] of Object.entries(h.byTask || {})) add(dayKey(h.resetsAt - 1), task, pct);
  const five = ulm.buckets?.five_hour;
  if (five) for (const [id, pct] of Object.entries(five.byCard || {})) add(dayKey(now), ulm.cards?.[id]?.taskId || ADHOC, pct);
  return out;
}
