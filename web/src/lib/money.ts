import { money } from '@integrata/ui';
import type { Money } from './api';

/** ₹1,234.50 — blank for nothing. */
export const amt = (m: Money | string | number | null | undefined, blankZero = false) => {
  const v = typeof m === 'object' && m ? m.amount : m;
  if (v === null || v === undefined || (blankZero && Number(v) === 0)) return '';
  return money(v, typeof m === 'object' && m ? m.currency : 'INR');
};
/** A balance with its side: ₹1,200.00 Dr */
export const bal = (b: (Money & { side: 'DR' | 'CR' }) | undefined) => (b ? `${amt(b)} ${b.side === 'DR' ? 'Dr' : 'Cr'}` : '');
