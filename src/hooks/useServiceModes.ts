import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { normalizeServiceDisplayName } from '../utils/serviceNameCatalog';
import { isQuoteMode, type QuoteOptions } from '../shared/quoteModeCore';

/** Cómo se reserva cada servicio: con precio al momento o pidiendo antes un presupuesto. */
export interface ServiceMode {
  id: string;
  name: string;
  quote: boolean;
  options: QuoteOptions;
}

const known = new Map<string, ServiceMode>();

type Row = { id?: unknown; name?: unknown; booking_mode?: unknown; quote_options?: unknown };

/** «Servicios» ya carga el catálogo: lo deja aquí y los pasos siguientes lo leen sin esperar. */
export function rememberServiceModes(rows: readonly Row[]): void {
  rows.forEach((row) => {
    if (typeof row.id !== 'string' || !row.id) return;
    known.set(row.id, {
      id: row.id,
      name: normalizeServiceDisplayName(String(row.name || '')),
      quote: isQuoteMode(row as { booking_mode?: string }),
      options: (row.quote_options || {}) as QuoteOptions,
    });
  });
}

export const resetServiceModes = () => known.clear();

const readKnown = (ids: string[]) => {
  const modes = ids.map((id) => known.get(id));
  return modes.every(Boolean) ? (modes as ServiceMode[]) : null;
};

/** Los servicios elegidos, en su orden. `loading` hasta saber cómo se reserva cada uno. */
export function useServiceModes(serviceIds: string[]) {
  const key = serviceIds.join(',');
  const [, setVersion] = useState(0);
  const [failedKey, setFailedKey] = useState('');
  const [attempt, setAttempt] = useState(0);
  const modes = readKnown(serviceIds);
  const ready = Boolean(modes);

  useEffect(() => {
    if (ready) return undefined;
    let cancelled = false;
    void (async () => {
      const { data, error } = await supabase.from('services').select('id, name, booking_mode, quote_options').in('id', key.split(','));
      if (cancelled) return;
      // Web nueva con la base de datos aún sin migrar (columna desconocida): todo se reserva como siempre.
      if (error && error.code !== '42703') {
        setFailedKey(key);
        return;
      }
      rememberServiceModes((data || []) as Row[]);
      // Uno que ya no está en el catálogo sigue el camino de siempre, que sabe explicarlo.
      key.split(',').filter((id) => !known.has(id)).forEach((id) => rememberServiceModes([{ id }]));
      setVersion((value) => value + 1);
    })();
    return () => { cancelled = true; };
  }, [key, ready, attempt]);

  const retry = useCallback(() => { setFailedKey(''); setAttempt((value) => value + 1); }, []);
  return {
    status: ready ? 'ready' as const : failedKey === key ? 'error' as const : 'loading' as const,
    modes: modes || [],
    retry,
  };
}
