/**
 * Platform operators (Integratatech): create a company and the API key a product posts with. Guarded by
 * PLATFORM_TOKEN until companies are created through Sign in with Integrata (a later release).
 */
import crypto from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { newApiKey } from '@integrata/api-kit';
import { ah, HttpError, validate, z } from '@integrata/server-kit';
import { and, eq, isNull } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { env } from '../env.js';
import { audit } from '../lib/audit.js';
import { productNameProblem } from '../lib/products.js';
import { permissions, PRODUCT_KEY_PERMISSIONS } from '../lib/permissions.js';
import { createCompany, getCompany } from '../services/companies.js';
import { TEMPLATES } from '../services/templates.js';

const CompanyBody = z.object({
  name: z.string().trim().min(2).max(200), legalName: z.string().max(200).nullish(), template: z.enum(Object.keys(TEMPLATES) as [string, ...string[]]),
  pan: z.string().toUpperCase().regex(/^[A-Z]{5}\d{4}[A-Z]$/).nullish(), stateCode: z.string().regex(/^\d{2}$/).nullish(),
  fyStartMonth: z.number().int().min(1).max(12).optional(), integrataOrgId: z.string().max(100).nullish(),
});
const CompanySettings = z.object({ seriesPerProduct: z.boolean() });
const KeyBody = z.object({
  name: z.string().trim().min(2).max(100), product: z.string().trim().toLowerCase(),
  /** The product's own workspace this key posts for (Gold's association id); one per company and product. */
  productTenant: z.string().trim().min(1).max(100).nullish(),
  permissions: z.array(z.string()).optional(),
});

function platformOnly(req: Request, _res: Response, next: NextFunction) {
  const token = env.PLATFORM_TOKEN;
  const got = /^Bearer\s+(.+)$/.exec(req.get('authorization') ?? '')?.[1] ?? '';
  const ok = !!token && got.length === token.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(token));
  next(ok ? undefined : new HttpError(401, 'Platform token missing or wrong', undefined, 'UNAUTHENTICATED'));
}

export function platformRouter() {
  const r = Router();
  r.use(platformOnly);
  r.post('/companies', ah(async (req, res) => res.status(201).json(await createCompany(validate(CompanyBody, req.body) as Parameters<typeof createCompany>[0], 'platform'))));
  /** Company settings the platform sets for now (Administration screens later). */
  r.patch('/companies/:id', ah(async (req, res) => {
    const c = await getCompany(validate(z.uuid(), req.params.id));
    const b = validate(CompanySettings, req.body);
    const [row] = await db.update(schema.companies).set({ ...b, updatedAt: new Date() }).where(eq(schema.companies.id, c.id)).returning();
    await audit(db, { companyId: c.id, entity: 'company', entityId: c.id, action: 'UPDATE', actor: 'platform', before: { seriesPerProduct: c.seriesPerProduct }, after: b });
    res.json(row);
  }));
  r.post('/companies/:id/api-keys', ah(async (req, res) => {
    const c = await getCompany(validate(z.uuid(), req.params.id));
    const b = validate(KeyBody, req.body);
    const wrong = productNameProblem(b.product);
    if (wrong) throw new HttpError(400, wrong, undefined, 'INVALID_PRODUCT');
    const live = await db.select().from(schema.apiKeys).where(and(eq(schema.apiKeys.companyId, c.id), eq(schema.apiKeys.product, b.product), isNull(schema.apiKeys.revokedAt)));
    const other = live.find((k) => (k.productTenant ?? null) !== (b.productTenant ?? null));
    if (other) throw new HttpError(409, `${c.name} already takes ${b.product} entries from ${other.productTenant ?? 'a key with no tenant'}; revoke that key first`, undefined, 'OTHER_TENANT');
    const perms = permissions.normalise(b.permissions ?? PRODUCT_KEY_PERMISSIONS);
    const k = newApiKey('lg');
    const [row] = await db.insert(schema.apiKeys).values({ companyId: c.id, name: b.name, shown: k.shown, hash: k.hash, product: b.product, productTenant: b.productTenant ?? null, permissions: perms }).returning();
    await audit(db, { companyId: c.id, entity: 'api_key', entityId: row.id, action: 'CREATE', actor: 'platform', after: { name: b.name, product: b.product, productTenant: b.productTenant ?? null, permissions: perms } });
    res.status(201).json({ id: row.id, key: k.key, shown: k.shown, product: b.product, productTenant: row.productTenant, permissions: perms, note: 'The key is shown once.' });
  }));
  r.post('/companies/:id/api-keys/:keyId/revoke', ah(async (req, res) => {
    const [row] = await db.update(schema.apiKeys).set({ revokedAt: new Date() })
      .where(and(eq(schema.apiKeys.id, validate(z.uuid(), req.params.keyId)), eq(schema.apiKeys.companyId, validate(z.uuid(), req.params.id)))).returning();
    if (!row) throw new HttpError(404, 'API key not found', undefined, 'NOT_FOUND');
    res.json({ id: row.id, revokedAt: row.revokedAt });
  }));
  return r;
}
