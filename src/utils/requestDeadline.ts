import { format, isSameDay, addDays } from 'date-fns';
import { es } from 'date-fns/locale';

/** Una solicitud caduca a las 24 h de llegar (la cierra el servidor: expire_stale_booking_requests). */
export const REQUEST_TTL_HOURS = 24;

/** Por debajo de esto se enseña como urgente. */
const URGENT_HOURS = 6;

export interface RequestDeadline { text: string; urgent: boolean }

/** «Contesta hoy antes de las 20:00». `null` si no se sabe cuándo llegó. */
export function requestDeadline(createdAt: string | null | undefined, now: Date = new Date()): RequestDeadline | null {
  const created = createdAt ? new Date(createdAt) : null;
  if (!created || Number.isNaN(created.getTime())) return null;
  const until = new Date(created.getTime() + REQUEST_TTL_HOURS * 3_600_000);
  const left = until.getTime() - now.getTime();
  if (left <= 0) return { text: 'El plazo para contestar ha terminado', urgent: true };
  const day = isSameDay(until, now) ? 'hoy' : isSameDay(until, addDays(now, 1)) ? 'mañana' : `el ${format(until, 'EEEE', { locale: es })}`;
  return { text: `Contesta ${day} antes de las ${format(until, 'HH:mm')}`, urgent: left <= URGENT_HOURS * 3_600_000 };
}
