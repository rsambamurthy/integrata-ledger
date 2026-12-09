import { describe, expect, it } from 'vitest';
import { incomeStatementName, switcherProducts } from './products';

describe('product switcher', () => {
  it('Ledger here, and a link back to the product the person came from', () => {
    const p = switcherProducts({ product: 'gold', returnUrl: 'https://smartapptgold.integratatech.ai/accounting', company: { name: 'Park Avenue' } });
    expect(p.map((x) => [x.name, x.href ?? null, !!x.current])).toEqual([
      ['SmartAppt Gold', 'https://smartapptgold.integratatech.ai/accounting', false],
      ['Integrata Ledger', null, true],
    ]);
  });
  it('only Ledger when there is nowhere to go back to', () => {
    expect(switcherProducts({ product: 'gold', returnUrl: null, company: { name: 'X' } })).toHaveLength(1);
  });
  it('associations read an income and expenditure account', () => {
    expect(incomeStatementName('ASSOCIATION')).toBe('Income & expenditure');
    expect(incomeStatementName('MSME')).toBe('Profit & loss');
  });
});
