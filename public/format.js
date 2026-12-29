// Pure helpers for the board half, kept apart so they can be tested in node.

export function dayLabel(ms, todayMs) {
  const d = new Date(ms);
  const t = new Date(todayMs);
  const same = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  const y = new Date(todayMs);
  y.setDate(y.getDate() - 1);
  const date = d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
  if (same(d, t)) return `Today · ${date}`;
  if (same(d, y)) return `Yesterday · ${date}`;
  return date;
}

export function lines(add, del) {
  if (add == null && del == null) return '';
  return `+${Number(add || 0).toLocaleString()} −${Number(del || 0).toLocaleString()}`;
}

export function limitsWorth(pct) {
  if (!(pct > 0)) return null;
  return pct < 100 ? `${Math.round(pct)}% of a 5-hour limit` : `${(pct / 100).toFixed(1)} five-hour limits`;
}

export function ago(ms, now) {
  if (ms == null) return 'never';
  const m = Math.round((now - ms) / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
}

// "09:00" → minutes after midnight; anything else → 9:00.
export function parseTime(text) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(text || '').trim());
  if (!m) return 9 * 60;
  const h = Math.min(23, Number(m[1]));
  const min = Math.min(59, Number(m[2]));
  return h * 60 + min;
}

// Should the morning notification show now? Once a day, at or after the time.
export function standupDue(now, timeText, lastShownDay) {
  const d = new Date(now);
  const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const minutes = d.getHours() * 60 + d.getMinutes();
  return { due: lastShownDay !== today && minutes >= parseTime(timeText), today };
}
