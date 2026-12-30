import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { supabase } from '../lib/supabase';
import type { HourRow } from '../utils/dayPlan';

/**
 * Horario propio entre dos fechas y bloqueo rápido de un hueco desde la «Agenda».
 *
 * Bloquear solo CIERRA las horas que siguen libres en ese momento (`is_available`), sin borrar y volver a
 * escribir el día como hace «Mi horario»: si entre tanto un cliente reservó una, su reserva no se toca. Al
 * deshacer, la base no reabre una hora vendida (trigger `protect_sold_availability`).
 */
export function useMyHours(from: string, to: string) {
  const { user } = useAuth();
  const userId = user?.id;
  const [rows, setRows] = useState<Record<string, HourRow[]>>({});
  const [busy, setBusy] = useState<Record<string, Set<number>>>({});
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const seq = useRef(0);

  const refresh = useCallback(async () => {
    if (!userId) return;
    const mine = ++seq.current;
    const [hours, taken] = await Promise.all([
      supabase.from('availability').select('date, start_time, is_available').eq('gardener_id', userId).gte('date', from).lte('date', to),
      supabase.rpc('my_busy_hours', { p_start: from, p_end: to }),
    ]);
    if (mine !== seq.current) return;
    setLoading(false);
    // Sin saber qué horas están ocupadas no se ofrecen huecos.
    if (hours.error || taken.error) { setFailed(true); return; }
    const nextRows: Record<string, HourRow[]> = {};
    (hours.data || []).forEach((row) => (nextRows[row.date] ||= []).push({ hour: Number(row.start_time.slice(0, 2)), available: row.is_available !== false }));
    const nextBusy: Record<string, Set<number>> = {};
    (taken.data || []).forEach((row) => (nextBusy[row.date] ||= new Set()).add(Number(row.hour)));
    setRows(nextRows);
    setBusy(nextBusy);
    setFailed(false);
  }, [userId, from, to]);
  useEffect(() => { setLoading(true); void refresh(); }, [refresh]);

  /** Cierra (o reabre) esas horas. Devuelve cuántas han cambiado de verdad; lanza si no se pudo guardar. */
  const setBlocked = useCallback(async (date: string, hours: number[], blocked: boolean): Promise<number> => {
    if (!userId || hours.length === 0) return 0;
    const { data, error } = await supabase
      .from('availability')
      .update({ is_available: !blocked })
      .eq('gardener_id', userId)
      .eq('date', date)
      .eq('is_available', blocked)
      .in('start_time', hours.map((hour) => `${String(hour).padStart(2, '0')}:00:00`))
      .select('is_available');
    if (error) throw error;
    await refresh();
    return (data || []).filter((row) => row.is_available === !blocked).length;
  }, [userId, refresh]);

  return { rows, busy, loading, failed, refresh, setBlocked };
}
