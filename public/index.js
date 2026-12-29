// The board half: a Shipped view in the rail with the daily standup at the
// top and the day-by-day log of merged PRs below, plus a once-a-day "your
// standup is ready" notification. Everything reads this extension's own state
// (api.state()). Every string goes in through textContent.
import { dayLabel, lines, limitsWorth, ago, standupDue } from './format.js';

const STATE_KEY = 'shippedLog';
const VIEW_ID = 'shipped';
const SHOWN_KEY = 'shipped-log:standup-shown';
const MAX_PRS = 6;

const ICON = '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 8l-9-5-9 5 9 5 9-5z"/><path d="M3 8v8l9 5 9-5V8"/><path d="M12 13v8"/></svg>';

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function button(text, cls, onClick) {
  const b = el('button', cls, text);
  b.type = 'button';
  b.addEventListener('click', (e) => { e.stopPropagation(); onClick(b); });
  return b;
}

function link(text, href, cls = 'sl-link') {
  const a = el('a', cls, text);
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  return a;
}

const stateOf = (api) => api?.state?.()?.[STATE_KEY] || null;

async function copy(api, text, what) {
  try {
    await navigator.clipboard.writeText(text);
    api.ui?.toast?.({ severity: 'success', text: `${what} copied` });
  } catch {
    api.ui?.toast?.({ severity: 'error', text: `Couldn't copy the ${what.toLowerCase()}`, detail: 'The browser refused clipboard access.' });
  }
}

function prRow(p, { showProject = false } = {}) {
  const row = el('div', 'sl-pr');
  if (showProject) row.append(el('span', 'sl-project-tag', p.projectName));
  const title = el('span', 'sl-pr-title');
  title.append(link(`#${p.number}`, p.url, 'sl-link sl-num'), document.createTextNode(` ${p.title}`));
  title.title = `${p.repo}#${p.number}`;
  row.append(title);
  row.append(el('span', 'sl-pr-by', p.sessionLabel || ''));
  row.append(el('span', 'sl-pr-lines', lines(p.additions, p.deletions)));
  return row;
}

function prList(prs, ui, key) {
  const wrap = el('div', 'sl-prs');
  const open = ui.expanded.has(key);
  for (const p of open ? prs : prs.slice(0, MAX_PRS)) wrap.append(prRow(p));
  if (prs.length > MAX_PRS) {
    wrap.append(button(open ? 'Show fewer' : `+${prs.length - MAX_PRS} more`, 'ghost sl-small sl-more', () => {
      if (open) ui.expanded.delete(key); else ui.expanded.add(key);
      ui.render();
    }));
  }
  return wrap;
}

// ---- Standup -----------------------------------------------------------------

function standupCard(s, api, ui) {
  const card = el('section', 'sl-card sl-standup');
  const head = el('div', 'sl-card-head');
  head.append(el('h3', null, 'Standup'));
  const tabs = el('div', 'sl-tabs');
  for (const [k, label] of [['yesterday', 'Yesterday'], ['today', 'Today']]) {
    tabs.append(button(label, `ghost sl-small sl-tab${ui.day === k ? ' is-on' : ''}`, () => { ui.day = k; ui.render(); }));
  }
  head.append(tabs, button('Copy standup', 'primary sl-small', () => copy(api, s.standup.markdown, 'Standup')));
  card.append(head);

  const day = s.standup[ui.day];
  if (!day.projects.length) {
    card.append(el('p', 'sl-empty', ui.day === 'today' ? 'Nothing merged or worked on yet today.' : 'Nothing recorded yesterday.'));
    return card;
  }
  for (const p of day.projects) {
    const block = el('div', 'sl-proj');
    const h = el('div', 'sl-proj-head');
    h.append(el('span', 'sl-proj-name', p.name));
    const chips = el('span', 'sl-chips');
    const hours = p.sessions.reduce((a, x) => a + x.hours, 0);
    if (p.merged.length) chips.append(el('span', 'sl-chip is-merged', `${p.merged.length} merged`));
    if (p.opened.length) chips.append(el('span', 'sl-chip is-open', `${p.opened.length} opened`));
    if (hours) chips.append(el('span', 'sl-chip', `${hours}h of sessions`));
    const used = limitsWorth(p.usagePct);
    if (used) chips.append(el('span', 'sl-chip', used));
    h.append(chips);
    block.append(h);
    if (p.merged.length) block.append(prList(p.merged, ui, `${ui.day}:${p.key}:merged`));
    if (p.opened.length) {
      block.append(el('div', 'sl-sub', 'Opened'));
      block.append(prList(p.opened, ui, `${ui.day}:${p.key}:opened`));
    }
    const stillOpen = p.open.filter((x) => !p.opened.some((o) => o.url === x.url));
    if (stillOpen.length) {
      block.append(el('div', 'sl-sub', 'Still open'));
      block.append(prList(stillOpen, ui, `${ui.day}:${p.key}:open`));
    }
    if (p.sessions.length) {
      block.append(el('div', 'sl-sessions', `Sessions: ${p.sessions.map((x) => `${x.label} (${x.hours}h)`).join(', ')}`));
    }
    card.append(block);
  }
  return card;
}

// ---- Shipped log -------------------------------------------------------------

function logSection(s, api, ui) {
  const sec = el('section', 'sl-log');
  const head = el('div', 'sl-card-head');
  head.append(el('h3', null, 'Shipped'));
  const ranges = el('div', 'sl-tabs');
  for (const d of [7, 30]) ranges.append(button(`${d} days`, `ghost sl-small sl-tab${ui.range === d ? ' is-on' : ''}`, () => { ui.range = d; ui.project = null; ui.render(); }));
  head.append(ranges);
  sec.append(head);

  const projects = s.projects[ui.range] || [];
  const filters = el('div', 'sl-filters');
  filters.append(button('All projects', `ghost sl-small sl-filter${ui.project ? '' : ' is-on'}`, () => { ui.project = null; ui.render(); }));
  for (const p of projects) {
    filters.append(button(`${p.name} · ${p.merged}`, `ghost sl-small sl-filter${ui.project === p.key ? ' is-on' : ''}`, () => { ui.project = p.key; ui.render(); }));
  }
  if (ui.project) {
    filters.append(button('Copy release notes', 'primary sl-small sl-notes', async (b) => {
      b.disabled = true;
      const res = await api.act('shipped-log-notes', { project: ui.project, days: ui.range });
      b.disabled = false;
      if (res?.ok && res.data?.markdown) copy(api, res.data.markdown, 'Release notes');
      else api.ui?.toast?.({ severity: 'error', text: 'No release notes for that range' });
    }));
  }
  sec.append(filters);

  const since = Date.now() - ui.range * 24 * 3_600_000;
  const days = s.days.filter((d) => d.date >= since - 24 * 3_600_000);
  let shown = 0;
  for (const d of days) {
    const prs = ui.project ? d.merged.filter((p) => p.projectKey === ui.project) : d.merged;
    if (!prs.length) continue;
    shown += 1;
    const day = el('div', 'sl-day');
    const dh = el('div', 'sl-day-head');
    const add = prs.reduce((a, p) => a + (p.additions || 0), 0);
    const del = prs.reduce((a, p) => a + (p.deletions || 0), 0);
    dh.append(el('span', 'sl-day-name', dayLabel(prs[0].mergedAt, Date.now())), el('span', 'sl-day-meta', `${prs.length} merged · ${lines(add, del)}`));
    day.append(dh);
    for (const p of prs) day.append(prRow(p, { showProject: !ui.project }));
    sec.append(day);
  }
  if (!shown) sec.append(el('p', 'sl-empty', 'Nothing merged in this range.'));
  return sec;
}

// ---- The view ----------------------------------------------------------------

function render(root, api, ui) {
  const s = stateOf(api);
  const now = Date.now();
  const scroll = root.querySelector('.sl-page')?.scrollTop || 0;
  root.replaceChildren();
  const page = el('div', 'sl-page');
  const header = el('div', 'sl-header');
  header.append(el('h2', null, 'Shipped'));
  const status = el('span', 'sl-status');
  if (!s?.lastRefresh) status.textContent = 'Reading your sessions and repos… this takes a moment the first time.';
  else {
    const errs = s.repos.filter((r) => r.error);
    status.textContent = `Updated ${ago(s.lastRefresh, now)} · ${s.repos.length} repo${s.repos.length === 1 ? '' : 's'} watched${errs.length ? ` · ⚠ ${errs.length} couldn't be read` : ''}`;
    if (errs.length) {
      status.classList.add('is-error');
      status.title = errs.map((r) => `${r.repo}: ${r.error}`).join('\n');
    }
  }
  header.append(status, button('Refresh', 'ghost sl-small', async (b) => {
    b.disabled = true;
    b.textContent = 'Refreshing…';
    await api.act('shipped-log-refresh', {});
    b.disabled = false;
    b.textContent = 'Refresh';
  }));
  page.append(header);
  if (s?.lastRefresh) {
    page.append(standupCard(s, api, ui));
    page.append(logSection(s, api, ui));
  }
  root.append(page);
  page.scrollTop = scroll;
}

function createView(api) {
  let root = null;
  let unsub = null;
  const ui = { day: 'yesterday', range: 7, project: null, expanded: new Set(), render: () => {} };
  return {
    id: VIEW_ID,
    label: 'Shipped',
    icon: ICON,
    mount(host, mountApi) {
      root = host;
      const a = mountApi || api;
      // Before mid-morning yesterday is the interesting day; after, today.
      ui.day = new Date().getHours() < 12 ? 'yesterday' : 'today';
      ui.render = () => { if (root) render(root, a, ui); };
      ui.render();
      unsub = a.onState?.(() => ui.render()) || null;
    },
    update() { ui.render(); },
    badge() { return 0; },
    unmount() {
      unsub?.();
      unsub = null;
      root = null;
      ui.render = () => {};
    },
  };
}

// Once a day, at the standup time, a notification with Open and Copy.
function startMorning(api) {
  const check = () => {
    const s = stateOf(api);
    if (!s?.lastRefresh || !api.ui?.notify) return;
    let last = null;
    try { last = localStorage.getItem(SHOWN_KEY); } catch { /* private mode */ }
    const { due, today } = standupDue(Date.now(), s.standupTime, last);
    if (!due) return;
    try { localStorage.setItem(SHOWN_KEY, today); } catch { /* private mode */ }
    const y = s.standup.yesterday.projects;
    const merged = y.reduce((a, p) => a + p.merged.length, 0);
    const body = y.length ? `Yesterday: ${merged} PR${merged === 1 ? '' : 's'} merged across ${y.length} project${y.length === 1 ? '' : 's'}.` : 'Nothing recorded yesterday.';
    api.ui.notify({ id: 'standup', title: 'Your standup is ready', body, actions: [{ id: 'copy', label: 'Copy', primary: true }, { id: 'open', label: 'Open' }] })
      .then((choice) => {
        if (choice === 'copy') copy(api, stateOf(api)?.standup?.markdown || '', 'Standup');
        if (choice === 'open' && globalThis.location) globalThis.location.hash = `#view=ext:shipped-log:${VIEW_ID}`;
      })
      .catch(() => {});
  };
  api.onState?.(check);
  setInterval(check, 60_000);
  check();
}

export default {
  register(slots) {
    const api = slots.api;
    slots.register('view', createView(api));
    startMorning(api);
  },
};
