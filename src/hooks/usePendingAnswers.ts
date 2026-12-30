import { useCallback, useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { supabase } from '../lib/supabase';
import { useRefreshOnReturn } from './useRefreshOnReturn';

// El menú de arriba y el de abajo piden el número a la vez: comparten la misma consulta.
let inFlight: Promise<number | null> | null = null;

async function countPending(userId: string): Promise<number | null> {
  const [bookings, quotes] = await Promise.all([
    supabase.from('bookings').select('id', { count: 'exact', head: true }).eq('gardener_id', userId).eq('status', 'pending')
      // Con un cambio enviado, quien tiene que contestar es el cliente.
      .or('price_change_status.is.null,price_change_status.neq.pending_client_acceptance'),
    supabase.rpc('count_pending_quote_requests'),
  ]);
  if (bookings.error && quotes.error) return null;
  return (bookings.count ?? 0) + (Number(quotes.data) || 0);
}

/** Reservas y presupuestos que el profesional tiene por contestar (el número de «Hoy»). Se repasa al cambiar de pantalla. */
export function usePendingAnswers(enabled: boolean): number {
  const { user } = useAuth();
  const { pathname } = useLocation();
  const [count, setCount] = useState(0);
  const userId = enabled ? user?.id : undefined;
  const refresh = useCallback(async () => {
    if (!userId) { setCount(0); return; }
    inFlight = inFlight ?? countPending(userId).catch(() => null).finally(() => { inFlight = null; });
    const next = await inFlight;
    if (next !== null) setCount(next);
  }, [userId]);
  useEffect(() => { void refresh(); }, [refresh, pathname]);
  useRefreshOnReturn(refresh, { enabled: Boolean(userId) });
  return count;
}
