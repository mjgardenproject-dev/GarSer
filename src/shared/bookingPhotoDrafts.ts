/**
 * Fotos del cliente para una reserva: dónde se dejan antes de que la reserva exista.
 *
 * La web sube las fotos a la carpeta de borradores DEL PRESUPUESTO, antes de pagar. Al crearse la
 * reserva, el servidor sabe de qué presupuesto viene, mira esa carpeta y pasa las fotos a la reserva
 * (`supabase/functions/_shared/bookingPhotoAttach.ts`). El navegador no tiene que avisar de nada: por
 * eso funciona aunque el cliente cierre la web justo después de pagar.
 *
 * Lo cargan la web y las edge functions (Deno): sin dependencias.
 */
export const BOOKING_PHOTOS_BUCKET = 'booking-photos';

/** Tope de fotos por reserva (varias zonas y varios servicios), por los dos lados. */
export const MAX_BOOKING_PHOTOS = 60;

/** `drafts/<cliente>/…` es lo único que un usuario puede escribir en este depósito (RLS de Storage). */
export function buildQuotePhotoFolder(clientId: string, quoteId: string): string {
  return `drafts/${clientId}/quotes/${quoteId}`;
}

/** Definitiva: la borra la baja de cuenta (`account_storage_objects`) y `cleanupBookingMedia`. */
export function buildBookingPhotoFolder(clientId: string, bookingId: string): string {
  return `bookings/${clientId}/${bookingId}`;
}
