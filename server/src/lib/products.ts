/**
 * Who posts into Ledger. Integrata's own products have reserved names, issued only by the platform (later: through the
 * Integrata organisation link). Anything else is a third-party app and is named `app:<name>`, so no outside key can
 * make its entries look like Gold's. `ledger` and `manual` are Ledger's own and never issued.
 */
export const INTEGRATA_PRODUCTS = ['gold', 'erp', 'vendorgate', 'quayly', 'complydesk', 'creditum'] as const;
export const NEVER_ISSUED = ['ledger', 'manual', 'api', 'platform'] as const;

export function productNameProblem(name: string): string | null {
  if (!/^(app:)?[a-z][a-z0-9-]{1,30}$/.test(name)) return 'A product name is lower case letters, digits and hyphens, e.g. gold or app:razorpay-pos';
  if ((NEVER_ISSUED as readonly string[]).includes(name)) return `${name} is Ledger's own name and can't be given to a key`;
  if (!name.startsWith('app:') && !(INTEGRATA_PRODUCTS as readonly string[]).includes(name)) return `${name} is not an Integrata product; name a third-party app app:${name}`;
  return null;
}

export const isThirdParty = (product: string) => product.startsWith('app:');
