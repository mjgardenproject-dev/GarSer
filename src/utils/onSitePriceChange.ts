import { getBookingServiceEnd, getBookingServiceStart } from './bookingLifecycleService';

// Corregir precio y horas AL LLEGAR, con la reserva ya confirmada (2026-12-26). Quien decide es el
// servidor (propose_booking_price_change / cancel_booking); esto solo elige qué se enseña.

/** Margen de llegada: el mismo que aplica el servidor (booking_on_site_window_open). */
const EARLY_MINUTES = 30;

export interface OnSiteBooking {
  status?: string | null;
  date?: string | null;
  start_time?: string | null;
  end_date?: string | null;
  duration_hours?: number | null;
  gardener_finished_at?: string | null;
  price_change_status?: string | null;
  price_change_on_site?: boolean | null;
  proposed_price_expires_at?: string | null;
}

export type OnSiteState =
  | 'closed'      // no es el momento de llegar: no se enseña nada
  | 'can_propose' // puede corregir precio u horas
  | 'waiting'     // propuesta enviada, el cliente no ha respondido
  | 'no_agreement'; // rechazada o sin respuesta: puede trabajar, volver a proponer o irse sin penalización

const arrivalOpensAt = (booking: OnSiteBooking): number | null => {
  const start = getBookingServiceStart(booking);
  return start ? start.getTime() - EARLY_MINUTES * 60_000 : null;
};

const serviceEndsAt = (booking: OnSiteBooking): number | null => {
  // Varios días: el servidor cuenta hasta las 20:00 del último.
  if (booking.end_date) return new Date(`${booking.end_date}T20:00:00`).getTime();
  return getBookingServiceEnd(booking)?.getTime() ?? null;
};

const isPending = (booking: OnSiteBooking) => booking.price_change_status === 'pending_client_acceptance';

/** El servidor marca la caducidad cada 15 min; en pantalla cuenta desde la hora exacta. */
const isOverdue = (booking: OnSiteBooking, now: number) =>
  isPending(booking) && Boolean(booking.proposed_price_expires_at)
  && new Date(String(booking.proposed_price_expires_at)).getTime() <= now;

export function isWithinArrivalWindow(booking: OnSiteBooking, now = Date.now()): boolean {
  if (booking.status !== 'confirmed' || booking.gardener_finished_at) return false;
  const opens = arrivalOpensAt(booking);
  const ends = serviceEndsAt(booking);
  return opens !== null && ends !== null && now >= opens && now < ends;
}

/** Propuso el cambio al llegar y no hubo acuerdo: cancelar no lleva la valoración de 1 estrella. */
export function canLeaveWithoutPenalty(booking: OnSiteBooking, now = Date.now()): boolean {
  if (booking.status !== 'confirmed' || !booking.price_change_on_site) return false;
  const opens = arrivalOpensAt(booking);
  if (opens === null || now < opens) return false;
  return booking.price_change_status === 'rejected' || booking.price_change_status === 'expired' || isOverdue(booking, now);
}

export function onSiteState(booking: OnSiteBooking, now = Date.now()): OnSiteState {
  if (booking.status !== 'confirmed') return 'closed';
  if (isPending(booking) && !isOverdue(booking, now)) return 'waiting';
  if (booking.gardener_finished_at) return 'closed';
  if (canLeaveWithoutPenalty(booking, now)) return 'no_agreement';
  return isWithinArrivalWindow(booking, now) ? 'can_propose' : 'closed';
}
