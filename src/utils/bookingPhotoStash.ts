/**
 * Las fotos que el cliente ha elegido para cada servicio, guardadas hasta que se pagan.
 *
 * Hay que apartarlas porque no sobreviven solas: al pasar al siguiente servicio, al abrir el resumen o
 * al iniciar sesión, los datos de la reserva se rehacen desde lo guardado en el navegador, donde no
 * caben ficheros. Aquí quedan en IndexedDB (y en memoria, por si el navegador no lo permite), y la
 * reserva solo lleva la referencia (`photoStash`). Se suben al pulsar pagar: antes puede no haber
 * sesión, y así no se guardan fotos de quien solo estaba mirando precios.
 */
import { supabase } from '../lib/supabase';
import { BOOKING_PHOTOS_BUCKET, buildQuotePhotoFolder, MAX_BOOKING_PHOTOS } from '../shared/bookingPhotoDrafts';
import { uploadBookingPhotoBatch } from './bookingPhotoPipeline';
import { reportBookingEvent } from './bookingTelemetry';

export interface PhotoStashRef {
  id: string;
  count: number;
}
/** Una referencia por servicio (id del servicio → sus fotos). */
export type BookingPhotoStash = Record<string, PhotoStashRef>;

const DB_NAME = 'garser-booking-photo-stash';
const STORE = 'stashes';
/** Lo mismo que dura un borrador de reserva guardado en el navegador. */
const STASH_TTL_MS = 7 * 24 * 60 * 60 * 1000;

type StashRecord = { id: string; files: File[]; savedAt: number };
const memory = new Map<string, File[]>();

function isFile(value: unknown): value is File {
  return typeof File !== 'undefined' && value instanceof File;
}

/** Las fotos de un servicio: la galería principal y las de cada zona o grupo (los setos, por cara). */
export function collectServicePhotoFiles(...sources: unknown[]): File[] {
  const found = new Map<string, File>();
  const visited = new WeakSet<object>();
  const visit = (value: unknown) => {
    if (isFile(value)) {
      const key = `${value.name}:${value.size}:${value.lastModified}`;
      if (!found.has(key)) found.set(key, value);
      return;
    }
    if (!value || typeof value !== 'object' || visited.has(value)) return;
    visited.add(value);
    Object.values(value).forEach(visit);
  };
  sources.forEach(visit);
  return Array.from(found.values());
}

async function withStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  if (typeof indexedDB === 'undefined') return undefined;
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = run(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request ? request.result : undefined);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

/** Aparta las fotos de un servicio. `null` si no hay ninguna (o si las ha escrito a mano). */
export function stashServicePhotos(files: File[]): PhotoStashRef | null {
  if (files.length === 0) return null;
  const id = crypto.randomUUID();
  memory.set(id, files);
  void withStore('readwrite', (store) => {
    store.put({ id, files, savedAt: Date.now() } satisfies StashRecord);
    // De paso, fuera las de reservas que nunca se terminaron.
    const cursor = store.openCursor();
    cursor.onsuccess = () => {
      if (!cursor.result) return;
      if (Date.now() - Number((cursor.result.value as StashRecord).savedAt) > STASH_TTL_MS) cursor.result.delete();
      cursor.result.continue();
    };
  }).catch((error) => {
    // Siguen en memoria: solo se pierden si recarga la página antes de pagar.
    console.warn('No se pudieron guardar las fotos en el navegador:', error);
  });
  return { id, count: files.length };
}

async function readStash(id: string): Promise<File[]> {
  const inMemory = memory.get(id);
  if (inMemory) return inMemory;
  const record = await withStore<StashRecord>('readonly', (store) => store.get(id)).catch(() => undefined);
  return (record?.files || []).filter(isFile);
}

export function clearPhotoStash(stash: BookingPhotoStash | undefined) {
  const ids = Object.values(stash || {}).map((ref) => ref.id);
  if (ids.length === 0) return;
  ids.forEach((id) => memory.delete(id));
  void withStore('readwrite', (store) => { ids.forEach((id) => store.delete(id)); }).catch(() => undefined);
}

/** Cuántas fotos van con la reserva (solo las de los servicios que siguen elegidos). */
export function countStashedPhotos(stash: BookingPhotoStash | undefined, serviceIds: string[]): number {
  return serviceIds.reduce((total, id) => total + Number(stash?.[id]?.count || 0), 0);
}

/**
 * Sube las fotos a la carpeta del presupuesto; el servidor las pasa a la reserva al crearla.
 * Se puede repetir (el cliente vuelve a pulsar pagar): lo ya subido no se sube otra vez, y lo que ha
 * quitado desde entonces se borra. Devuelve cuántas NO se han podido subir. Nunca lanza.
 */
export async function uploadQuotePhotos(params: {
  userId: string;
  quoteId: string;
  serviceIds: string[];
  stash: BookingPhotoStash | undefined;
}): Promise<{ total: number; failed: number }> {
  const total = Math.min(countStashedPhotos(params.stash, params.serviceIds), MAX_BOOKING_PHOTOS);
  const context = { quoteId: params.quoteId, scope: 'quote_photos' };
  try {
    const folder = buildQuotePhotoFolder(params.userId, params.quoteId);
    const bucket = supabase.storage.from(BOOKING_PHOTOS_BUCKET);
    const { data: listed } = await bucket.list(folder, { limit: 2 * MAX_BOOKING_PHOTOS });
    const existing = new Set((listed || []).map((file) => file.name));

    const wanted: Array<{ name: string; file: File }> = [];
    for (const [serviceIndex, serviceId] of params.serviceIds.entries()) {
      const ref = params.stash?.[serviceId];
      if (!ref) continue;
      const files = await readStash(ref.id);
      // Servicio y número delante: el servidor las ordena por nombre.
      files.forEach((file, index) => wanted.push({
        name: `${String(serviceIndex + 1).padStart(2, '0')}_${String(index + 1).padStart(2, '0')}_${ref.id}.jpg`,
        file,
      }));
    }
    wanted.splice(MAX_BOOKING_PHOTOS);

    const stale = [...existing].filter((name) => !wanted.some((photo) => photo.name === name));
    if (stale.length > 0) await bucket.remove(stale.map((name) => `${folder}/${name}`));

    const pending = wanted.filter((photo) => !existing.has(photo.name));
    const results = pending.length === 0 ? [] : await uploadBookingPhotoBatch({
      files: pending.map((photo) => photo.file),
      adapter: {
        bucket: BOOKING_PHOTOS_BUCKET,
        createSignedUrl: false,
        upsert: false,
        buildPath: ({ index }) => `${folder}/${pending[index].name}`,
      },
      telemetryContext: context,
    });
    const uploaded = wanted.length - pending.length + results.filter((result) => result.uploadSucceeded).length;
    return { total, failed: Math.max(0, total - uploaded) };
  } catch (error) {
    reportBookingEvent('error', {
      event: 'booking.quote_photos_upload_failed',
      context: { ...context, total, message: error instanceof Error ? error.message : 'unknown' },
    });
    return { total, failed: total };
  }
}

/**
 * Servicios por presupuesto, solicitud combinada: las fotos de los servicios con precio al momento van con
 * la solicitud, porque el profesional las necesita para contestar. Devuelve las rutas subidas; son
 * opcionales, así que si alguna falla se envía sin ella. Repetirlo no vuelve a subir lo ya subido.
 */
export async function uploadStashToRequest(userId: string, ref: PhotoStashRef | undefined): Promise<string[]> {
  if (!ref) return [];
  try {
    const folder = `drafts/${userId}/requests`;
    const names = (await readStash(ref.id)).map((file, index) => ({ file, name: `${ref.id}_${String(index + 1).padStart(2, '0')}.jpg` }));
    const { data: listed } = await supabase.storage.from(BOOKING_PHOTOS_BUCKET).list(folder, { limit: MAX_BOOKING_PHOTOS, search: ref.id });
    const uploaded = new Set((listed || []).map((file) => file.name));
    const pending = names.filter((photo) => !uploaded.has(photo.name));
    if (pending.length > 0) {
      const results = await uploadBookingPhotoBatch({
        files: pending.map((photo) => photo.file),
        adapter: { bucket: BOOKING_PHOTOS_BUCKET, createSignedUrl: false, upsert: false, buildPath: ({ index }) => `${folder}/${pending[index].name}` },
        telemetryContext: { scope: 'quote_request_photos' },
      });
      results.forEach((result, index) => { if (result.uploadSucceeded) uploaded.add(pending[index].name); });
    }
    return names.filter((photo) => uploaded.has(photo.name)).map((photo) => `${folder}/${photo.name}`);
  } catch (error) {
    reportBookingEvent('error', { event: 'booking.quote_request_photos_upload_failed', context: { message: error instanceof Error ? error.message : 'unknown' } });
    return [];
  }
}
