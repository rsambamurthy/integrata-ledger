/** Ledger's permission catalogue (the server kit's definePermissions, as in VendorGate and Gold). */
import { definePermissions } from '@integrata/server-kit';

export const permissions = definePermissions({
  groups: [
    { name: 'Vouchers', items: [
      { code: 'vouchers.view', label: 'See vouchers' },
      { code: 'vouchers.post', label: 'Enter and post vouchers', requires: ['vouchers.view'] },
      { code: 'vouchers.cancel', label: 'Cancel posted vouchers', requires: ['vouchers.view'] },
    ] },
    { name: 'Masters', items: [
      { code: 'accounts.manage', label: 'Chart of accounts', requires: ['reports.view'] },
      { code: 'parties.manage', label: 'Customers, suppliers, banks and units', requires: ['reports.view'] },
    ] },
    { name: 'GST', items: [
      { code: 'gst.documents', label: 'Raise and cancel GST invoices and notes', requires: ['vouchers.view'] },
      { code: 'gst.returns', label: 'GSTR-1, GSTR-3B and the association position', requires: ['reports.view'] },
      { code: 'gst.manage', label: 'GST registrations and limits', requires: ['gst.returns'] },
    ] },
    { name: 'Reports', items: [
      { code: 'reports.view', label: 'Ledgers, trial balance and financial statements' },
    ] },
    { name: 'Year end', items: [
      { code: 'periods.close', label: 'Close and reopen financial years', requires: ['reports.view'] },
    ] },
    { name: 'Administration', items: [
      { code: 'integrations.manage', label: 'Products that post here, API keys' },
      { code: 'migration.run', label: "Bring in another product's books (accounts, parties, vouchers, years)", requires: ['reports.view'] },
      { code: 'users.manage', label: 'Users and roles' },
      { code: 'audit.view', label: 'Audit trail' },
    ] },
  ],
  roles: [
    { key: 'ADMIN', name: 'Administrator', permissions: 'all', locked: true },
    { key: 'ACCOUNTANT', name: 'Accountant', description: 'Enters and posts vouchers', permissions: ['vouchers.post', 'vouchers.cancel', 'accounts.manage', 'parties.manage', 'reports.view', 'gst.documents', 'gst.returns'] },
    { key: 'APPROVER', name: 'Approver', description: "Posts others' drafts", permissions: ['vouchers.post', 'reports.view'] },
    { key: 'AUDITOR', name: 'Auditor', description: 'Read-only, with the audit trail', permissions: ['vouchers.view', 'reports.view', 'audit.view', 'gst.returns'] },
  ],
});
export type Permission = (typeof permissions.codes)[number];
/** What a product posting with an API key gets by default. */
export const PRODUCT_KEY_PERMISSIONS: Permission[] = ['vouchers.post', 'vouchers.cancel', 'parties.manage', 'reports.view', 'gst.documents', 'gst.returns'];
