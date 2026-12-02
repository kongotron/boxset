import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorMessage } from './api';

interface Options {
  /** Refetch every n ms while the tab is visible. */
  pollMs?: number;
}

export interface Query<T> {
  data: T | undefined;
  error: string | null;
  loading: boolean;
  reload: () => Promise<void>;
  setData: (fn: (d: T | undefined) => T | undefined) => void;
}

/** GET a path, keep the last good data on refetch errors, poll while the page is visible. */
export function useQuery<T>(path: string | null, { pollMs }: Options = {}): Query<T> {
  const [data, setDataState] = useState<T>();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(path !== null);
  const seq = useRef(0);

  const reload = useCallback(async () => {
    if (path === null) return;
    const mine = ++seq.current;
    setLoading(true);
    try {
      const d = await api.get<T>(path);
      if (mine !== seq.current) return;
      setDataState(d);
      setError(null);
    } catch (e) {
      if (mine !== seq.current) return;
      setError(errorMessage(e));
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [path]);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    if (!pollMs) return;
    let timer: number | undefined;
    const start = () => {
      stop();
      timer = window.setInterval(() => {
        if (!document.hidden) void reload();
      }, pollMs);
    };
    const stop = () => timer && window.clearInterval(timer);
    const onVis = () => {
      if (!document.hidden) {
        void reload();
        start();
      } else stop();
    };
    start();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [pollMs, reload]);

  const setData = useCallback((fn: (d: T | undefined) => T | undefined) => setDataState((d) => fn(d)), []);

  return { data, error, loading, reload, setData };
}
