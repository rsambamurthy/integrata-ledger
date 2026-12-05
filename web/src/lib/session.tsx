/** Who is signed in (GET /api/app/me), shared by every screen; a 401 anywhere shows the signed-out page. */
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, ApiError } from './api';

export interface Me {
  user: { name: string; email: string | null };
  via: string; product: string | null; returnUrl: string | null;
  company: { id: string; name: string; kind: string; currency: string; fyStartMonth: number };
  permissions: string[]; expiresAt: string;
}

const Ctx = createContext<Me | null>(null);
export const useMe = () => useContext(Ctx)!;

export function SessionProvider({ children, signedOut }: { children: ReactNode; signedOut: ReactNode }) {
  const [me, setMe] = useState<Me | null | 'out'>(null);
  useEffect(() => {
    api<Me>('/me').then(setMe).catch((e) => setMe(e instanceof ApiError && e.status === 401 ? 'out' : 'out'));
  }, []);
  if (me === null) return null;
  if (me === 'out') return <>{signedOut}</>;
  return <Ctx.Provider value={me}>{children}</Ctx.Provider>;
}

/** Load something from the screens' API; reloads when `path` changes. */
export function useData<T>(path: string | null) {
  const [state, setState] = useState<{ data?: T; error?: string; loading: boolean }>({ loading: !!path });
  useEffect(() => {
    if (!path) return;
    let live = true;
    setState((s) => ({ ...s, loading: true, error: undefined }));
    api<T>(path)
      .then((data) => live && setState({ data, loading: false }))
      .catch((e: ApiError) => {
        if (e.status === 401) { window.location.assign('/signed-out'); return; }
        if (live) setState({ error: e.message, loading: false });
      });
    return () => { live = false; };
  }, [path]);
  return state;
}
