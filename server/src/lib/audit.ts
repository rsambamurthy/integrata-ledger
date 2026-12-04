import type { Tx } from '../db/index.js';
import { schema } from '../db/index.js';

/** Every change to a voucher, account, party or year is kept with who, when and before / after. Never switched off. */
export async function audit(tx: Tx, e: { companyId: string; entity: string; entityId: string; action: string; actor?: string | null; before?: unknown; after?: unknown }) {
  await tx.insert(schema.auditLog).values({
    companyId: e.companyId, entity: e.entity, entityId: e.entityId, action: e.action, actor: e.actor ?? null,
    before: (e.before ?? null) as object | null, after: (e.after ?? null) as object | null,
  });
}
