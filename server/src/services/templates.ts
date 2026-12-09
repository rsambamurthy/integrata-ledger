/**
 * Charts of accounts a new company starts from. ASSOCIATION is SmartAppt Gold's seed (same codes, so Gold's books move
 * across unchanged) with its partner types as control accounts; MSME_TRADING is the trading chart with GST ledgers.
 *
 * GST heads sit in their own reserved block (`GST_RESERVED`), never among the codes a product numbers its own accounts
 * with: associations add heads from 1006, 2005… upwards in Gold, and a GST head there was taken over by a migration
 * (Park Avenue's 2005 became Pre-Paid Maintenance Charges). The migration refuses to take one over (`importAccounts`).
 */
type Type = 'ASSET' | 'LIABILITY' | 'INCOME' | 'EXPENSE' | 'EQUITY';
export interface TemplateAccount { code: string; name: string; type: Type; subType?: string; system?: boolean; control?: string; scheduleIii?: string }
/** Account codes GST documents post to: output tax on sales, input tax credit on purchases, reverse charge payable. */
export interface GstCodes {
  output: { cgst: string; sgst: string; igst: string; cess?: string };
  input: { cgst: string; sgst: string; igst: string; cess?: string };
  reverseCharge: { cgst: string; sgst: string; igst: string; cess?: string };
}
export interface Template { key: string; kind: 'ASSOCIATION' | 'MSME'; partyTypes: { name: string; side: 'RECEIVABLE' | 'PAYABLE' | 'BOTH' }[]; accounts: TemplateAccount[]; surplusCode: string; gst: GstCodes }

/** Codes held for Ledger's GST heads in the ASSOCIATION chart: products keep their own heads out of them. */
export const GST_RESERVED = /^(19\d\d|29\d\d)$/;

export const TEMPLATES: Record<string, Template> = {
  ASSOCIATION: {
    key: 'ASSOCIATION',
    kind: 'ASSOCIATION',
    partyTypes: [{ name: 'Banks', side: 'BOTH' }, { name: 'Vendors', side: 'PAYABLE' }, { name: 'Units', side: 'BOTH' }],
    surplusCode: '5004',
    gst: {
      output: { cgst: '2901', sgst: '2902', igst: '2903' },
      input: { cgst: '1901', sgst: '1902', igst: '1903' },
      reverseCharge: { cgst: '2911', sgst: '2912', igst: '2913' },
    },
    accounts: [
      { code: '1001', name: 'Cash in Hand', type: 'ASSET', subType: 'Current Asset', system: true },
      { code: '1002', name: 'Bank Account', type: 'ASSET', subType: 'Current Asset', system: true, control: 'Banks' },
      { code: '1003', name: 'Fixed Deposit', type: 'ASSET', subType: 'Current Asset' },
      { code: '1004', name: 'Dues Receivable', type: 'ASSET', subType: 'Current Asset', system: true, control: 'Units' },
      { code: '1005', name: 'Other Receivable', type: 'ASSET', subType: 'Current Asset' },
      { code: '2001', name: 'Advance Deposits', type: 'LIABILITY', subType: 'Current Liability' },
      { code: '2002', name: 'Loans Payable', type: 'LIABILITY', subType: 'Current Liability' },
      { code: '2003', name: 'Other Payables', type: 'LIABILITY', subType: 'Current Liability' },
      { code: '2004', name: 'Accounts Payable', type: 'LIABILITY', subType: 'Current Liability', system: true, control: 'Vendors' },
      { code: '3001', name: 'Maintenance Income', type: 'INCOME', subType: 'Operating Income', system: true },
      { code: '3002', name: 'Other Receipts', type: 'INCOME', subType: 'Other Income', system: true },
      { code: '3003', name: 'Interest Income', type: 'INCOME', subType: 'Other Income' },
      { code: '3004', name: 'Penalty Income', type: 'INCOME', subType: 'Other Income' },
      { code: '4001', name: 'Electricity', type: 'EXPENSE', subType: 'Utility' },
      { code: '4002', name: 'Water Charges', type: 'EXPENSE', subType: 'Utility' },
      { code: '4003', name: 'Security Salaries', type: 'EXPENSE', subType: 'Salaries' },
      { code: '4004', name: 'Housekeeping Salaries', type: 'EXPENSE', subType: 'Salaries' },
      { code: '4005', name: 'Repairs & Maintenance', type: 'EXPENSE', subType: 'Maintenance' },
      { code: '4006', name: 'Lift Maintenance', type: 'EXPENSE', subType: 'Maintenance' },
      { code: '4007', name: 'Generator Expense', type: 'EXPENSE', subType: 'Utility' },
      { code: '4008', name: 'Administrative', type: 'EXPENSE', subType: 'Administrative' },
      { code: '4009', name: 'Audit Fees', type: 'EXPENSE', subType: 'Administrative' },
      { code: '4010', name: 'Insurance', type: 'EXPENSE', subType: 'Administrative' },
      { code: '5001', name: 'Reserve Fund', type: 'EQUITY', subType: 'Reserve' },
      { code: '5002', name: 'Corpus Fund', type: 'EQUITY', subType: 'Reserve' },
      { code: '5003', name: 'Opening Balance Equity', type: 'EQUITY', subType: 'Opening Balance', system: true },
      { code: '5004', name: 'General Fund (Surplus)', type: 'EQUITY', subType: 'Surplus', system: true },
      // GST, in the reserved block (GST_RESERVED).
      { code: '1901', name: 'Input CGST', type: 'ASSET', subType: 'GST', system: true },
      { code: '1902', name: 'Input SGST', type: 'ASSET', subType: 'GST', system: true },
      { code: '1903', name: 'Input IGST', type: 'ASSET', subType: 'GST', system: true },
      { code: '2901', name: 'Output CGST', type: 'LIABILITY', subType: 'GST', system: true },
      { code: '2902', name: 'Output SGST', type: 'LIABILITY', subType: 'GST', system: true },
      { code: '2903', name: 'Output IGST', type: 'LIABILITY', subType: 'GST', system: true },
      { code: '2911', name: 'CGST Payable (Reverse Charge)', type: 'LIABILITY', subType: 'GST', system: true },
      { code: '2912', name: 'SGST Payable (Reverse Charge)', type: 'LIABILITY', subType: 'GST', system: true },
      { code: '2913', name: 'IGST Payable (Reverse Charge)', type: 'LIABILITY', subType: 'GST', system: true },
    ],
  },
  MSME_TRADING: {
    key: 'MSME_TRADING',
    kind: 'MSME',
    partyTypes: [{ name: 'Banks', side: 'BOTH' }, { name: 'Customers', side: 'RECEIVABLE' }, { name: 'Suppliers', side: 'PAYABLE' }],
    surplusCode: '3002',
    gst: {
      output: { cgst: '2301', sgst: '2302', igst: '2303', cess: '2304' },
      input: { cgst: '1301', sgst: '1302', igst: '1303', cess: '1304' },
      reverseCharge: { cgst: '2311', sgst: '2312', igst: '2313', cess: '2314' },
    },
    accounts: [
      { code: '1001', name: 'Cash in Hand', type: 'ASSET', subType: 'Current Asset', system: true, scheduleIii: 'CASH_AND_EQUIVALENTS' },
      { code: '1002', name: 'Bank Accounts', type: 'ASSET', subType: 'Current Asset', system: true, control: 'Banks', scheduleIii: 'CASH_AND_EQUIVALENTS' },
      { code: '1100', name: 'Trade Receivables', type: 'ASSET', subType: 'Current Asset', system: true, control: 'Customers', scheduleIii: 'TRADE_RECEIVABLES' },
      { code: '1200', name: 'Inventory', type: 'ASSET', subType: 'Current Asset', scheduleIii: 'INVENTORIES' },
      { code: '1301', name: 'Input CGST', type: 'ASSET', subType: 'GST', system: true, scheduleIii: 'OTHER_CURRENT_ASSETS' },
      { code: '1302', name: 'Input SGST', type: 'ASSET', subType: 'GST', system: true, scheduleIii: 'OTHER_CURRENT_ASSETS' },
      { code: '1303', name: 'Input IGST', type: 'ASSET', subType: 'GST', system: true, scheduleIii: 'OTHER_CURRENT_ASSETS' },
      { code: '1304', name: 'Input Cess', type: 'ASSET', subType: 'GST', system: true, scheduleIii: 'OTHER_CURRENT_ASSETS' },
      { code: '1500', name: 'Property, Plant and Equipment', type: 'ASSET', subType: 'Non-current Asset', scheduleIii: 'PPE' },
      { code: '2100', name: 'Trade Payables', type: 'LIABILITY', subType: 'Current Liability', system: true, control: 'Suppliers', scheduleIii: 'TRADE_PAYABLES' },
      { code: '2301', name: 'Output CGST', type: 'LIABILITY', subType: 'GST', system: true, scheduleIii: 'OTHER_CURRENT_LIABILITIES' },
      { code: '2302', name: 'Output SGST', type: 'LIABILITY', subType: 'GST', system: true, scheduleIii: 'OTHER_CURRENT_LIABILITIES' },
      { code: '2303', name: 'Output IGST', type: 'LIABILITY', subType: 'GST', system: true, scheduleIii: 'OTHER_CURRENT_LIABILITIES' },
      { code: '2304', name: 'Output Cess', type: 'LIABILITY', subType: 'GST', system: true, scheduleIii: 'OTHER_CURRENT_LIABILITIES' },
      { code: '2311', name: 'CGST Payable (Reverse Charge)', type: 'LIABILITY', subType: 'GST', system: true, scheduleIii: 'OTHER_CURRENT_LIABILITIES' },
      { code: '2312', name: 'SGST Payable (Reverse Charge)', type: 'LIABILITY', subType: 'GST', system: true, scheduleIii: 'OTHER_CURRENT_LIABILITIES' },
      { code: '2313', name: 'IGST Payable (Reverse Charge)', type: 'LIABILITY', subType: 'GST', system: true, scheduleIii: 'OTHER_CURRENT_LIABILITIES' },
      { code: '2314', name: 'Cess Payable (Reverse Charge)', type: 'LIABILITY', subType: 'GST', system: true, scheduleIii: 'OTHER_CURRENT_LIABILITIES' },
      { code: '2400', name: 'TDS Payable', type: 'LIABILITY', subType: 'Current Liability', scheduleIii: 'OTHER_CURRENT_LIABILITIES' },
      { code: '3001', name: 'Capital', type: 'EQUITY', subType: 'Capital', system: true, scheduleIii: 'EQUITY_SHARE_CAPITAL' },
      { code: '3002', name: 'Retained Earnings', type: 'EQUITY', subType: 'Reserves', system: true, scheduleIii: 'OTHER_EQUITY' },
      { code: '3003', name: 'Opening Balance Equity', type: 'EQUITY', subType: 'Opening Balance', system: true, scheduleIii: 'OTHER_EQUITY' },
      { code: '4001', name: 'Sales', type: 'INCOME', subType: 'Revenue from Operations', system: true },
      { code: '4002', name: 'Other Income', type: 'INCOME', subType: 'Other Income' },
      { code: '5001', name: 'Purchases', type: 'EXPENSE', subType: 'Cost of Materials', system: true },
      { code: '5002', name: 'Salaries and Wages', type: 'EXPENSE', subType: 'Employee Benefits' },
      { code: '5003', name: 'Rent', type: 'EXPENSE', subType: 'Other Expenses' },
      { code: '5004', name: 'Bank Charges', type: 'EXPENSE', subType: 'Finance Costs' },
      { code: '5005', name: 'Depreciation', type: 'EXPENSE', subType: 'Depreciation' },
      { code: '5006', name: 'General Expenses', type: 'EXPENSE', subType: 'Other Expenses' },
    ],
  },
};
