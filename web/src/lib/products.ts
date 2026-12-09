import type { SwitcherProduct } from '@integrata/ui';

/** Product names on Ledger's screens, by the key a product posts with. */
export const PRODUCT_NAMES: Record<string, string> = {
  gold: 'SmartAppt Gold', erp: 'Integrata ERP', vendorgate: 'VendorGate', quayly: 'Quayly',
  ledger: 'Integrata Ledger', manual: 'Integrata Ledger',
};
export const productName = (key: string | null | undefined) => (key ? PRODUCT_NAMES[key] ?? key : 'Integrata');

/** The product switcher: Ledger (here) and the product the person came from, with a link back. */
export function switcherProducts(me: { product: string | null; returnUrl: string | null; company: { name: string } }): SwitcherProduct[] {
  const list: SwitcherProduct[] = [{ key: 'ledger', name: 'Integrata Ledger', note: `Books of ${me.company.name}`, current: true, icon: 'ledger' }];
  if (me.product && me.returnUrl) list.unshift({ key: me.product, name: productName(me.product), note: me.company.name, href: me.returnUrl, icon: 'workspace' });
  return list;
}

/** Associations keep an income and expenditure account; everyone else a profit and loss. */
export const incomeStatementName = (kind: string) => (kind === 'ASSOCIATION' ? 'Income & expenditure' : 'Profit & loss');
