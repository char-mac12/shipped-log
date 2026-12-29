import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { projectDir, createTranscriptScanner } from './transcripts.js';
import { findGh, listPrs, normalizePr, repoOfUrl } from './github.js';
import { createRefresher, boardSessions, extraRepos } from './manifest.js';
import { emptyState } from './store.js';

const ts = (iso) => `"timestamp":"${iso}"`;
const use = (id, command, iso) => `{"message":{"content":[{"type":"tool_use","id":"${id}","name":"Bash","input":{"command":${JSON.stringify(command)}}}]},${ts(iso)}}`;
const result = (id, text, iso) => `{"message":{"content":[{"type":"tool_result","tool_use_id":"${id}","content":${JSON.stringify(text)}}]},${ts(iso)}}`;

test('projectDir mirrors Claude Code\'s folder naming', () => {
  assert.equal(projectDir('/Users/me/.aw/s/1', { env: {}, home: '/h' }), '/h/.claude/projects/-Users-me--aw-s-1');
});

test('the scanner finds opened PRs with their time and the hours a session was active', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-'));
  const dir = path.join(home, 'projects', '-work-repo');
  fs.mkdirSync(path.join(dir, 'c1', 'subagents'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'c1.jsonl'), [
    use('a', 'gh pr create --fill', '2026-12-29T09:10:00Z'),
    result('a', 'https://github.com/me/repo/pull/7', '2026-12-29T09:10:05Z'),
    use('b', "grep 'gh pr create' x", '2026-12-29T11:00:00Z'),
    result('b', 'https://github.com/me/repo/pull/99', '2026-12-29T11:00:01Z'),
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 'c1', 'subagents', 'a.jsonl'), [use('c', 'gh pr create', '2026-12-29T13:30:00Z'), result('c', 'https://github.com/me/repo/pull/8', '2026-12-29T13:30:02Z'), ''].join('\n'));
  const prev = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = home;
  try {
    const found = await createTranscriptScanner().scan('/work/repo');
    assert.deepEqual(Object.keys(found.created).sort(), ['https://github.com/me/repo/pull/7', 'https://github.com/me/repo/pull/8']);
    assert.equal(found.created['https://github.com/me/repo/pull/7'], Date.parse('2026-12-29T09:10:05Z'));
    assert.deepEqual(found.hours.map((h) => new Date(h).toISOString().slice(11, 13)), ['09', '11', '13']);
  } finally {
    if (prev == null) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = prev;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('github helpers', async () => {
  assert.equal(findGh({ PATH: '/a:/b' }, (p) => p === '/b/gh'), '/b/gh');
  assert.equal(findGh({ PATH: '' }, (p) => p === '/opt/homebrew/bin/gh'), '/opt/homebrew/bin/gh');
  assert.equal(findGh({ PATH: '' }, () => false), null);
  assert.equal(repoOfUrl('https://github.com/me/repo/pull/3'), 'me/repo');
  const p = normalizePr({ number: 1, title: 't', url: 'u', state: 'MERGED', createdAt: '2026-12-29T10:00:00Z', mergedAt: '2026-12-29T11:00:00Z', isDraft: false, additions: 5, deletions: 1 }, 'me/repo');
  assert.equal(p.state, 'merged');
  assert.equal(p.mergedAt, Date.parse('2026-12-29T11:00:00Z'));
  assert.equal((await listPrs('bad name', { gh: '/x' })).ok, false);
  assert.equal((await listPrs('me/repo', { gh: null })).ok, false);
  const ok = await listPrs('me/repo', { gh: '/x', run: (cmd, args, opts, cb) => { assert.deepEqual(args.slice(0, 4), ['pr', 'list', '--repo', 'me/repo']); cb(null, JSON.stringify([{ number: 2, state: 'OPEN', url: 'u2' }]), ''); } });
  assert.equal(ok.prs[0].state, 'open');
  const bad = await listPrs('me/repo', { gh: '/x', run: (c, a, o, cb) => cb(new Error('boom'), '', 'HTTP 404: Not Found\nmore') });
  assert.deepEqual(bad, { ok: false, error: 'HTTP 404: Not Found' });
});

test('extraRepos and boardSessions', () => {
  assert.deepEqual(extraRepos('a/b, c/d junk'), ['a/b', 'c/d']);
  const s = boardSessions({ sessions: [{ sessionId: 's1', agent: 'claude', label: 'L', cwd: '/x', repoSlug: 'me/r' }, { sessionId: 's2', agent: 'codex' }], tasks: { assignments: { s1: 't1' } } });
  assert.deepEqual(s, { s1: { label: 'L', taskId: 't1', cwd: '/x', repoSlug: 'me/r' } });
});

test('a refresh scans sessions, skips shared folders, and lists every repo involved', async () => {
  const state = emptyState();
  let rebuilt = 0;
  const host = { stores: { data: { state, save() {} } }, settings: { get: (k) => (k === 'extraRepos' ? 'me/extra' : null) }, log() {}, rebuild: async () => { rebuilt += 1; } };
  const scanned = [];
  const listed = [];
  const refresher = createRefresher({
    clock: () => 1000,
    scanner: { scan: async (cwd) => { scanned.push(cwd); return { created: { 'https://github.com/me/made/pull/4': 900 }, hours: [0] }; } },
    list: async (repo) => { listed.push(repo); return repo === 'me/extra' ? { ok: false, error: 'nope' } : { ok: true, prs: [{ repo, number: 1, url: `https://github.com/${repo}/pull/1`, state: 'open' }] }; },
  });
  refresher.noteGraph({
    sessions: [
      { sessionId: 'a', agent: 'claude', label: 'A', cwd: '/solo', repoSlug: 'me/solo' },
      { sessionId: 'b', agent: 'claude', label: 'B', cwd: '/shared' },
      { sessionId: 'c', agent: 'claude', label: 'C', cwd: '/shared' },
    ],
    tasks: { tasks: [{ id: 't1', name: 'One' }], assignments: { a: 't1' } },
  });
  await refresher.refresh(host);
  assert.deepEqual(scanned, ['/solo']);
  assert.equal(state.sessions.b.shared, true);
  assert.deepEqual(state.openedBy['https://github.com/me/made/pull/4'], { sessionId: 'a', label: 'A', taskId: 't1', at: 900 });
  assert.deepEqual(listed.sort(), ['me/extra', 'me/made', 'me/solo']);
  assert.equal(state.repos['me/extra'].error, 'nope');
  assert.equal(state.repos['me/solo'].prs.length, 1);
  assert.deepEqual(state.taskNames, { t1: 'One' });
  assert.equal(rebuilt, 1);
});
