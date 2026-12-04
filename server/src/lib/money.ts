/**
 * Money in paise (integers), so sums never drift. The database keeps numeric(15,2) strings; the API sends
 * `{ amount: "1234.50", currency }` (the Integrata Standard).
 */
export type Paise = number;

export function toPaise(v: string | number | null | undefined): Paise {
  if (v === null || v === undefined || v === '') return 0;
  const s = typeof v === 'number' ? v.toFixed(2) : v.trim();
  if (!/^-?\d+(\.\d{1,2})?$/.test(s)) throw new Error(`Not an amount: ${v}`);
  const neg = s.startsWith('-');
  const [r, p = ''] = s.replace('-', '').split('.');
  const paise = Number(r) * 100 + Number((p + '00').slice(0, 2));
  return neg ? -paise : paise;
}

export const fromPaise = (p: Paise): string => {
  const neg = p < 0, a = Math.abs(p);
  return `${neg ? '-' : ''}${Math.floor(a / 100)}.${String(a % 100).padStart(2, '0')}`;
};

export const money = (p: Paise, currency = 'INR') => ({ amount: fromPaise(p), currency });
