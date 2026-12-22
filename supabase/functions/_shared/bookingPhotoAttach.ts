// Pasa a la reserva las fotos que el cliente subió antes de pagar.
//
// Dónde están: en la carpeta de borradores de su presupuesto (src/shared/bookingPhotoDrafts.ts). La
// reserva guarda de qué presupuesto viene (`pricing_context.quote_id`), así que basta con su id.
//
// Lo llaman tres sitios, y el resultado es el mismo se llame las veces que se llame:
//   · booking-payment, al crear la reserva (con pago o de 0 €);
//   · booking-payment-webhook, cuando el aviso de Stripe llega antes;
//   · booking-lifecycle-tick, como respaldo, con list_booking_photo_tasks().
//
// Primero se escribe la fila de `booking_media` y después se mueve el fichero: si se corta a medias,
// la foto sigue en borradores y la siguiente pasada termina el trabajo. Al revés quedaría un fichero
// que nadie sabe de quién es. Nunca lanza: una foto no puede tumbar un pago.

import {
  BOOKING_PHOTOS_BUCKET,
  buildBookingPhotoFolder,
  buildQuotePhotoFolder,
  MAX_BOOKING_PHOTOS,
} from '../../../src/shared/bookingPhotoDrafts.ts';

export interface PhotoAttachResult {
  status: 'attached' | 'nothing' | 'failed';
  found: number;
  attached: number;
  message?: string;
}

export type PhotoAttachLog = (level: 'info' | 'warn' | 'error', event: string, context: Record<string, unknown>) => Promise<void> | void;

// Reservas vivas. En una ya cerrada las fotos no se añaden: el reloj borra los borradores.
const OPEN_BOOKING_STATUSES = new Set(['pending', 'confirmed', 'disputed']);

export async function attachBookingPhotos(
  // deno-lint-ignore no-explicit-any
  admin: any,
  params: { bookingId: string; source: string; log?: PhotoAttachLog },
): Promise<PhotoAttachResult> {
  const { bookingId, source } = params;
  const result: PhotoAttachResult = { status: 'nothing', found: 0, attached: 0 };

  try {
    const { data: booking, error: bookingError } = await admin
      .from('bookings')
      .select('id, client_id, status, pricing_context')
      .eq('id', bookingId)
      .maybeSingle();
    if (bookingError) throw new Error(bookingError.message);

    const clientId = String(booking?.client_id || '');
    const quoteId = String(booking?.pricing_context?.quote_id || '');
    if (!clientId || !quoteId || !OPEN_BOOKING_STATUSES.has(String(booking.status))) return result;

    const bucket = admin.storage.from(BOOKING_PHOTOS_BUCKET);
    const draftFolder = buildQuotePhotoFolder(clientId, quoteId);
    const { data: listed, error: listError } = await bucket.list(draftFolder, {
      limit: MAX_BOOKING_PHOTOS,
      sortBy: { column: 'name', order: 'asc' },
    });
    if (listError) throw new Error(listError.message);

    // deno-lint-ignore no-explicit-any
    const photos = (listed || []).filter((file: any) => file?.id && String(file?.metadata?.mimetype || '').startsWith('image/'));
    if (photos.length === 0) return result;
    result.found = photos.length;

    const bookingFolder = buildBookingPhotoFolder(clientId, bookingId);
    // Un milisegundo entre fotos: las pantallas las ordenan por fecha y así salen como las eligió el cliente.
    const baseTime = Date.now();
    // deno-lint-ignore no-explicit-any
    const rows = photos.map((file: any, index: number) => ({
      booking_id: bookingId,
      uploader_id: clientId,
      media_url: null,
      media_type: 'image',
      storage_bucket: BOOKING_PHOTOS_BUCKET,
      storage_path: `${bookingFolder}/${file.name}`,
      created_at: new Date(baseTime + index).toISOString(),
    }));
    const { error: insertError } = await admin
      .from('booking_media')
      .upsert(rows, { onConflict: 'booking_id,storage_bucket,storage_path', ignoreDuplicates: true });
    if (insertError) throw new Error(insertError.message);

    // deno-lint-ignore no-explicit-any
    const moves = await Promise.all(photos.map(async (file: any) => {
      const { error } = await bucket.move(`${draftFolder}/${file.name}`, `${bookingFolder}/${file.name}`);
      if (!error) return null;
      // El webhook y la web pueden coincidir: si el otro ya la movió, está bien.
      const { data: moved } = await bucket.list(bookingFolder, { limit: 1, search: file.name });
      return (moved || []).length > 0 ? null : String(error.message);
    }));
    const failures = moves.filter(Boolean);
    result.attached = photos.length - failures.length;
    if (failures.length > 0) throw new Error(`${failures.length} de ${photos.length} fotos sin mover: ${failures[0]}`);

    result.status = 'attached';
    await params.log?.('info', 'booking.photos_attached', { bookingId, source, count: result.attached });
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    try {
      console.error('[booking-photos] no se pudieron pasar a la reserva', { bookingId, source, message });
      await params.log?.('error', 'booking.photos_attach_failed', { bookingId, source, message });
    } catch {
      // El registro tampoco puede tumbar el pago.
    }
    return { ...result, status: 'failed', message };
  }
}
