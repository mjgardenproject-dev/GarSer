import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { useRefreshOnReturn } from './useRefreshOnReturn';

/** Presupuestos que el profesional tiene por contestar (0 si no se puede saber: es solo un contador). */
export function usePendingQuoteCount(enabled = true) {
  const [count, setCount] = useState(0);
  const refresh = useCallback(async () => {
    if (!enabled) return;
    const { data, error } = await supabase.rpc('count_pending_quote_requests');
    if (!error) setCount(Number(data) || 0);
  }, [enabled]);
  useEffect(() => { void refresh(); }, [refresh]);
  useRefreshOnReturn(refresh, { enabled });
  return { count, refresh };
}
