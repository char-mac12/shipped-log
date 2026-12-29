import { test } from 'node:test';
import assert from 'node:assert/strict';
import { enrichPrs, shippedDays, projectsIn, standup, standupMarkdown, releaseNotes, groupOf, usageByDay, dayKey, dayStart } from './model.js';

const H = 3_600_000;
const NOW = new Date(2026, 11, 29, 16, 0).getTime(); // local 29 Dec 16:00
const TODAY = dayStart(NOW);
const YDAY = TODAY - 24 * H;

const pr = (repo, number, extra) => ({ repo, number, title: `PR ${number}`, url: `https://github.com/${repo}/pull/${number}`, state: 'merged', createdAt: YDAY + 9 * H, mergedAt: YDAY + 10 * H, additions: 10, deletions: 2, ...extra });

const tasks = { t1: 'Cryptography', t2: 'Recipes' };
const sessions = {
  s1: { label: 'crypto work', taskId: 't1', repoSlug: null, hours: [YDAY + 9 * H, YDAY + 10 * H, TODAY + 9 * H] },
  s2: { label: 'recipes', taskId: 't2', repoSlug: 'me/recipes', hours: [TODAY + 14 * H] },
};

function sample() {
  const prs = [
    pr('me/crypto', 1),
    pr('me/crypto', 2, { mergedAt: TODAY + 11 * H, title: 'fix: broken cipher' }),
    pr('me/crypto', 3, { state: 'open', mergedAt: null, createdAt: TODAY + 12 * H, title: 'feat: new puzzle' }),
    pr('me/recipes', 9, { title: 'Add search' }),
    pr('me/other', 5, { mergedAt: TODAY - 20 * 24 * H }),
  ];
  const createdBy = { [prs[0].url]: { sessionId: 's1' }, [prs[1].url]: { sessionId: 's1' } };
  return enrichPrs({ prs, createdBy, sessions, tasks });
}

test('enrichPrs attributes sessions and projects, falling back to the repo\'s task, then the repo', () => {
  const e = sample();
  assert.equal(e[0].projectName, 'Cryptography');
  assert.equal(e[0].sessionLabel, 'crypto work');
  // #3 wasn't opened by a session but its repo belongs to Cryptography
  assert.equal(e[2].projectKey, 'task:t1');
  assert.equal(e[2].sessionLabel, null);
  // recipes via the session's repoSlug
  assert.equal(e[3].projectName, 'Recipes');
  // an unknown repo is its own project
  assert.equal(e[4].projectName, 'other');
});

test('shippedDays groups merged PRs by day, newest first, within range', () => {
  const days = shippedDays(sample(), { now: NOW, days: 7 });
  assert.deepEqual(days.map((d) => [d.day, d.merged.map((p) => p.number)]), [[dayKey(TODAY), [2]], [dayKey(YDAY), [1, 9]].map((x, i) => (i === 1 ? x.sort() : x))]);
  assert.equal(days[1].additions, 20);
  assert.equal(shippedDays(sample(), { now: NOW, days: 30 }).length, 3);
  assert.deepEqual(shippedDays(sample(), { now: NOW, days: 7, project: 'task:t2' }).map((d) => d.merged.length), [1]);
});

test('projectsIn counts merged PRs per project', () => {
  assert.deepEqual(projectsIn(sample(), { now: NOW, days: 7 }).map((p) => [p.name, p.merged]), [['Cryptography', 2], ['Recipes', 1]]);
});

test('standup covers yesterday and today with merged, opened, open, sessions and usage', () => {
  const usage = { [dayKey(YDAY)]: { t1: 40, t2: 5 } };
  const s = standup(sample(), { now: NOW, sessions, tasks, usage });
  const y = s.yesterday.projects;
  assert.deepEqual(y.map((p) => p.name), ['Cryptography', 'Recipes']);
  assert.deepEqual(y[0].merged.map((p) => p.number), [1]);
  assert.equal(y[0].sessions[0].hours, 2);
  assert.equal(y[0].usagePct, 40);
  assert.deepEqual(y[0].open.map((p) => p.number), [3]);
  const t = s.today.projects;
  assert.equal(t[0].name, 'Cryptography');
  assert.deepEqual(t[0].merged.map((p) => p.number), [2]);
  assert.deepEqual(t[0].opened.map((p) => p.number), [3]);
  const md = standupMarkdown(s);
  assert.match(md, /^## Standup: /);
  assert.match(md, /\*\*Cryptography\*\* \(1 merged, 2h of sessions, 40% of a 5-hour limit\)/);
  assert.match(md, /✅ #2 fix: broken cipher/);
  assert.match(md, /🟡 #3 feat: new puzzle/);
  assert.match(md, /\*\*Still open\*\*\n- Cryptography: #3/);
});

test('groupOf reads conventional prefixes and common verbs', () => {
  assert.equal(groupOf('feat(ui): thing'), 'Features');
  assert.equal(groupOf('Fix the bug'), 'Fixes');
  assert.equal(groupOf('Add an MIT licence'), 'Features');
  assert.equal(groupOf('chore: deps'), 'Internal');
  assert.equal(groupOf('Build the MVP: game'), 'Features');
  assert.equal(groupOf('build: bump node'), 'Internal');
  assert.equal(groupOf('Turning grille and Jefferson wheel'), 'Other changes');
});

test('releaseNotes groups a project\'s merged PRs and strips prefixes', () => {
  const md = releaseNotes(sample(), { project: 'task:t1', now: NOW, days: 7 });
  assert.match(md, /^## Cryptography: /);
  assert.match(md, /2 pull requests merged\./);
  assert.match(md, /### Fixes\n- broken cipher \(\[#2\]/);
  assert.equal(releaseNotes(sample(), { project: 'task:none', now: NOW }), '');
});

test('usageByDay folds Usage Limit Manager history and the open window', () => {
  const ulm = {
    history: [{ resetsAt: YDAY + 15 * H, byTask: { t1: 30, adhoc: 2 } }],
    buckets: { five_hour: { byCard: { c1: 5 } } },
    cards: { c1: { taskId: 't2' } },
  };
  const u = usageByDay(ulm, NOW);
  assert.deepEqual(u[dayKey(YDAY)], { t1: 30, adhoc: 2 });
  assert.deepEqual(u[dayKey(NOW)], { t2: 5 });
  assert.deepEqual(usageByDay(null, NOW), {});
});
