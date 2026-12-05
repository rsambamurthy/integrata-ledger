/** Financial years as the company keeps them (April–March by default), named 2026-27, and dates as YYYY-MM-DD. */
export const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** The financial year a date falls in: its name, first and last day. */
export function financialYear(on: Date, startMonth = 4) {
  const m = on.getMonth() + 1;
  const first = m >= startMonth ? on.getFullYear() : on.getFullYear() - 1;
  const start = new Date(first, startMonth - 1, 1);
  const end = new Date(first + 1, startMonth - 1, 0);
  const name = startMonth === 1 ? String(first) : `${first}-${String((first + 1) % 100).padStart(2, '0')}`;
  return { name, from: iso(start), to: iso(end) };
}

/** Today, or the year's last day when that is earlier (a report "as on" for a past year). */
export const asOnFor = (fy: { to: string }, today = new Date()) => (iso(today) < fy.to ? iso(today) : fy.to);
