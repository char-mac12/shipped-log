import { execFile } from 'node:child_process';
import fs from 'node:fs';

// Every pull request in a repository, from the GitHub CLI the machine is
// already signed in to. Agent Wrangler itself needs `gh` for its PR chips, so
// it's usually there; launched from a LaunchAgent, PATH may not include
// Homebrew's folder, so the usual places are tried too.

const CANDIDATES = ['/opt/homebrew/bin/gh', '/usr/local/bin/gh', '/usr/bin/gh'];
const FIELDS = 'number,title,url,state,createdAt,mergedAt,closedAt,isDraft,additions,deletions,headRefName';

export function findGh(env = process.env, exists = (p) => fs.existsSync(p)) {
  for (const dir of String(env.PATH || '').split(':')) if (dir && exists(`${dir}/gh`)) return `${dir}/gh`;
  return CANDIDATES.find((p) => exists(p)) || null;
}

const REPO = /^[\w.-]+\/[\w.-]+$/;

// Resolves { ok: true, prs } or { ok: false, error }; never throws.
export function listPrs(repo, { gh = findGh(), limit = 300, run = execFile } = {}) {
  return new Promise((resolve) => {
    if (!REPO.test(repo)) { resolve({ ok: false, error: `not a repository name: ${repo}` }); return; }
    if (!gh) { resolve({ ok: false, error: 'The GitHub CLI (gh) was not found. Install it and run `gh auth login`.' }); return; }
    run(gh, ['pr', 'list', '--repo', repo, '--state', 'all', '--limit', String(limit), '--json', FIELDS], { timeout: 30_000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) { resolve({ ok: false, error: String(stderr || err.message).trim().split('\n')[0] }); return; }
      try {
        resolve({ ok: true, prs: JSON.parse(stdout).map((p) => normalizePr(p, repo)) });
      } catch (e) {
        resolve({ ok: false, error: `Unreadable gh output: ${e.message}` });
      }
    });
  });
}

const ms = (s) => { const t = Date.parse(s); return Number.isFinite(t) ? t : null; };

export function normalizePr(p, repo) {
  return {
    repo,
    number: p.number,
    title: p.title || '',
    url: p.url,
    state: String(p.state || '').toLowerCase(), // open | merged | closed
    draft: Boolean(p.isDraft),
    createdAt: ms(p.createdAt),
    mergedAt: ms(p.mergedAt),
    closedAt: ms(p.closedAt),
    additions: p.additions ?? null,
    deletions: p.deletions ?? null,
    branch: p.headRefName || null,
  };
}

// "owner/repo" from a GitHub PR URL.
export function repoOfUrl(url) {
  const m = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/\d+/.exec(String(url));
  return m ? m[1] : null;
}
