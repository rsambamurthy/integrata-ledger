/** Financial years, April to March in India: 15 Jun 2026 → "2026-27". Dates are YYYY-MM-DD strings. */
export function financialYear(date: string, startMonth = 4): string {
  const [y, m] = date.split('-').map(Number);
  const start = m >= startMonth ? y : y - 1;
  return startMonth === 1 ? String(start) : `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

/** First and last day of a financial year ("2026-27" → 2026-04-01 … 2027-03-31). */
export function yearBounds(fy: string, startMonth = 4): { from: string; to: string } {
  const start = Number(fy.slice(0, 4));
  const from = `${start}-${String(startMonth).padStart(2, '0')}-01`;
  const end = new Date(Date.UTC(start + 1, startMonth - 1, 0));
  return { from, to: end.toISOString().slice(0, 10) };
}

export const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
