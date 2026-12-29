import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

// What a session did, read from its own Claude Code transcripts (sub-agents
// included): the pull requests it opened with `gh pr create`, and the hours it
// was active. Agent Wrangler only records a PR on a session when its PR hook
// catches one, so its links alone miss most of them.
//
// Transcripts can run to hundreds of megabytes, so each file is read once and
// then only from where the last read stopped, and a line is JSON-parsed only
// when it could hold a PR command or its result.

const PR_URL = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/g;
const TIMESTAMP = /"timestamp":"([0-9T:.+-]+Z?)"/;
// A real invocation, not the phrase quoted inside another command.
const CREATE = /(?:^|[\s;&|()])gh\s+pr\s+create(?=\s|$)/m;
// `gh pr create` prints the new PR's URL and little else.
const MAX_RESULT_CHARS = 4000;
const MAX_PENDING = 500;
const HOUR = 3_600_000;

// Claude Code's project folder for a working directory: every character that
// isn't a letter or digit becomes '-'.
export function projectDir(cwd, { env = process.env, home = os.homedir() } = {}) {
  const base = env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
  return path.join(base, 'projects', String(cwd).replace(/[^a-zA-Z0-9]/g, '-'));
}

// The folder's transcripts: top-level *.jsonl, plus every *.jsonl under each
// conversation's subagents/ folder.
export function transcriptFiles(dir) {
  const out = [];
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.isFile() && e.name.endsWith('.jsonl')) out.push(path.join(dir, e.name));
    else if (e.isDirectory()) walk(path.join(dir, e.name, 'subagents'), out, 0);
  }
  return out;
}

function walk(dir, out, depth) {
  if (depth > 3) return;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isFile() && e.name.endsWith('.jsonl')) out.push(p);
    else if (e.isDirectory()) walk(p, out, depth + 1);
  }
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((c) => (typeof c === 'string' ? c : c?.text || '')).join('\n');
  return '';
}

// Fold one transcript line into a file's running result.
export function scanLine(line, acc) {
  const ts = TIMESTAMP.exec(line);
  const at = ts ? Date.parse(ts[1]) : NaN;
  if (Number.isFinite(at)) {
    const hour = Math.floor(at / HOUR) * HOUR;
    acc.hours.add(hour);
  }
  const maybeUse = line.includes('gh pr create');
  const maybeResult = acc.pending.size > 0 && line.includes('tool_result');
  if (!maybeUse && !maybeResult) return;
  let o;
  try { o = JSON.parse(line); } catch { return; }
  const content = o?.message?.content;
  if (!Array.isArray(content)) return;
  for (const b of content) {
    if (b?.type === 'tool_use' && b.name === 'Bash') {
      if (CREATE.test(String(b.input?.command || ''))) acc.pending.set(b.id, true);
      if (acc.pending.size > MAX_PENDING) acc.pending.delete(acc.pending.keys().next().value);
    } else if (b?.type === 'tool_result' && acc.pending.has(b.tool_use_id)) {
      acc.pending.delete(b.tool_use_id);
      if (b.is_error) continue;
      const text = textOf(b.content);
      if (text.length > MAX_RESULT_CHARS) continue;
      for (const url of text.match(PR_URL) || []) if (!acc.created.has(url)) acc.created.set(url, Number.isFinite(at) ? at : null);
    }
  }
}

export function emptyAcc() {
  return { offset: 0, rest: '', pending: new Map(), created: new Map(), hours: new Set() };
}

// Read whatever was appended to a file since last time.
async function advance(file, acc) {
  let stat;
  try { stat = await fs.promises.stat(file); } catch { return acc; }
  if (stat.size < acc.offset) Object.assign(acc, emptyAcc()); // rewritten: start again
  if (stat.size === acc.offset) return acc;
  const fh = await fs.promises.open(file, 'r');
  try {
    const CHUNK = 4 * 1024 * 1024;
    const buf = Buffer.alloc(CHUNK);
    while (acc.offset < stat.size) {
      const { bytesRead } = await fh.read(buf, 0, Math.min(CHUNK, stat.size - acc.offset), acc.offset);
      if (!bytesRead) break;
      acc.offset += bytesRead;
      const text = acc.rest + buf.toString('utf8', 0, bytesRead);
      const lines = text.split('\n');
      acc.rest = lines.pop();
      for (const line of lines) scanLine(line, acc);
      // Let the server breathe between chunks of a big first read.
      await new Promise((r) => setImmediate(r));
    }
  } finally {
    await fh.close();
  }
  return acc;
}

export function createTranscriptScanner() {
  const files = new Map();
  return {
    // { created: { url: openedAtMs }, hours: [hourStartMs] } for one working directory.
    async scan(cwd) {
      const created = {};
      const hours = new Set();
      for (const file of transcriptFiles(projectDir(cwd))) {
        if (!files.has(file)) files.set(file, emptyAcc());
        const acc = await advance(file, files.get(file));
        for (const [u, at] of acc.created) if (!(u in created)) created[u] = at;
        for (const h of acc.hours) hours.add(h);
      }
      return { created, hours: [...hours].sort((a, b) => a - b) };
    },
  };
}
