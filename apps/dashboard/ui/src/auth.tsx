import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, onUnauthorized } from './lib/api';

interface Auth {
  authed: boolean | null;
  login: (password: string) => Promise<void>;
  logout: () => Promise<void>;
  /** True when the user was bounced here by a 401, so the login page can say why. */
  expired: boolean;
}

const Ctx = createContext<Auth | null>(null);

export function useAuth() {
  const c = useContext(Ctx);
  if (!c) throw new Error('AuthProvider missing');
  return c;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [expired, setExpired] = useState(false);

  useEffect(() => {
    api
      .get<{ authed: boolean }>('/auth/me')
      .then((r) => setAuthed(r.authed))
      .catch(() => setAuthed(false));
    return onUnauthorized(() => {
      setAuthed((was) => {
        if (was) setExpired(true);
        return false;
      });
    });
  }, []);

  const login = useCallback(async (password: string) => {
    await api.post('/auth/login', { password });
    setExpired(false);
    setAuthed(true);
  }, []);

  const logout = useCallback(async () => {
    try {
      await api.post('/auth/logout');
    } finally {
      setAuthed(false);
    }
  }, []);

  return <Ctx.Provider value={{ authed, login, logout, expired }}>{children}</Ctx.Provider>;
}
