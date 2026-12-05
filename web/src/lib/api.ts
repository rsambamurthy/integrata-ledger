/** The screens' API (/api/app): the session cookie goes with every call; writes carry X-Requested-With (CSRF guard). */
export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string) { super(message); }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`/api/app${path}`, {
    ...init,
    credentials: 'same-origin',
    headers: { 'X-Requested-With': 'fetch', ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...init.headers },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, body.error ?? body.message ?? 'Something went wrong', body.code);
  return body as T;
}

/** `{ a: 1, b: undefined }` → `?a=1` */
export const qs = (p: Record<string, string | number | undefined | null>) => {
  const s = new URLSearchParams(Object.entries(p).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)])).toString();
  return s ? `?${s}` : '';
};

export interface Money { amount: string; currency: string }
