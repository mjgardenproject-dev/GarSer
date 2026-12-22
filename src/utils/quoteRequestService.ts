import { supabase } from '../lib/supabase';
import type { BookingData, QuoteServiceInput } from '../contexts/BookingContext';
import type { ServiceMode } from '../hooks/useServiceModes';
import type { BookingMode, FrozenQuote, QuoteConfig, QuoteRejectReason, QuoteRequestStatus } from '../shared/quoteModeCore';
import type { BookingQuoteServiceItem } from '../shared/bookingQuoteCore';
import { QUOTE_PHOTOS_MIN } from '../shared/quoteModeCore';
import { buildBookingOriginPayload, invokeAuthority, snapshotServiceInput } from './bookingAuthorityService';
import { DEFAULT_BOOKING_PHOTOS_BUCKET } from './bookingPhotoPipeline';
import { uploadStashToRequest } from './bookingPhotoStash';
import { readQuotePhoto } from './quotePhotoStore';
import type { BookingServiceInput } from './bookingServiceDetails';

/** Una solicitud de presupuesto tal y como la devuelve la base de datos (cada uno ve lo suyo). */
export interface QuoteRequest {
  id: string;
  viewer: 'client' | 'provider' | 'admin';
  status: QuoteRequestStatus;
  providerId: string;
  providerName: string;
  providerAvatar: string | null;
  clientName: string;
  /** Población; la dirección exacta solo la ve el cliente hasta que hay reserva (D7). */
  areaLabel: string | null;
  address?: string;
  addressCoordinates?: { lat: number; lng: number } | null;
  distanceKm: number | null;
  note: string | null;
  requiresLicense: boolean;
  respondBy: string;
  answeredAt: string | null;
  validUntil: string | null;
  quote: FrozenQuote | null;
  providerMessage: string | null;
  closeReason: string | null;
  closeMessage: string | null;
  closedAt: string | null;
  previousRequestId: string | null;
  bookingId: string | null;
  createdAt: string;
  photosAvailable: boolean;
  /** `details`: solo en los servicios con precio al momento, qué hay que hacer (m², unidades…). */
  items: Array<{ serviceId: string; serviceName: string; mode: BookingMode; wasteRemoval: boolean; photoCount: number; details?: BookingServiceInput | null }>;
  photos?: Array<{ path: string; serviceId: string }>;
}

const unwrap = <T>(result: { data: unknown; error: { message: string } | null }): T => {
  if (result.error) throw new Error(result.error.message.replace(/^[a-z_]+: /, ''));
  return result.data as T;
};

export const fetchQuoteRequest = async (id: string): Promise<QuoteRequest | null> =>
  unwrap(await supabase.rpc('get_quote_request', { p_request_id: id }));

export const listQuoteRequests = async (as: 'client' | 'provider'): Promise<QuoteRequest[]> =>
  unwrap(await supabase.rpc('list_my_quote_requests', { p_as: as }));

/** Las 200 últimas de toda la web (solo administradores). */
export const listAdminQuoteRequests = async (): Promise<QuoteRequest[]> => unwrap(await supabase.rpc('admin_list_quote_requests'));

/** El cliente retira la solicitud sin responder o rechaza el presupuesto recibido. */
export const closeQuoteRequest = async (id: string): Promise<void> => {
  unwrap(await supabase.rpc('close_my_quote_request', { p_request_id: id }));
};

/** Enlaces temporales de las fotos; las que no se puedan abrir se omiten. */
export async function signQuotePhotos(photos: Array<{ path: string; serviceId: string }>): Promise<Array<{ url: string; serviceId: string }>> {
  if (photos.length === 0) return [];
  const { data, error } = await supabase.storage.from(DEFAULT_BOOKING_PHOTOS_BUCKET).createSignedUrls(photos.map((photo) => photo.path), 3600);
  if (error) throw error;
  return photos.flatMap((photo, index) => (data[index]?.signedUrl ? [{ url: data[index].signedUrl, serviceId: photo.serviceId }] : []));
}

export interface QuoteProviderCandidate { providerId: string; distanceKm: number | null; earliestDate: string }
export interface QuoteProvidersResponse { providers: QuoteProviderCandidate[]; exclusionCodes: string[] }

export const readQuoteInput = (data: BookingData, serviceId: string): QuoteServiceInput | undefined => data.quoteInputs?.[serviceId];

/** ¿Ya está todo lo de este servicio? (fotos, restos y, si toca, el aviso del tratamiento). */
export const isQuoteInputReady = (mode: ServiceMode, input: QuoteServiceInput | undefined): boolean => Boolean(
  input
  && input.pictures.length >= QUOTE_PHOTOS_MIN
  && (!mode.options.waste_removal || typeof input.wasteRemoval === 'boolean')
  && (!mode.options.requires_license || input.phytosanitaryAck),
);

/** El primer servicio al que le faltan datos, o -1. */
export const firstIncompleteService = (data: BookingData, modes: ServiceMode[]): number =>
  modes.findIndex((mode) => (mode.quote
    ? !isQuoteInputReady(mode, readQuoteInput(data, mode.id))
    : modes.length > 1 && !data.serviceInputs?.[mode.id]));

const buildItems = (data: BookingData, modes: ServiceMode[]) => modes.map((mode) => {
  if (!mode.quote) return { serviceId: mode.id, bookingInput: data.serviceInputs?.[mode.id] || snapshotServiceInput(data, mode.id) };
  const input = readQuoteInput(data, mode.id);
  return {
    serviceId: mode.id,
    wasteRemoval: input?.wasteRemoval === true,
    ...(input?.phytosanitaryAck ? { bookingInput: { phytosanitaryAck: input.phytosanitaryAck } } : {}),
  };
});

/** Una nota por solicitud: con varios servicios, cada una con su nombre delante. */
export const joinQuoteNotes = (data: BookingData, modes: ServiceMode[]): string => {
  const notes = modes.filter((mode) => mode.quote)
    .map((mode) => ({ name: mode.name, note: (readQuoteInput(data, mode.id)?.note || '').trim() }))
    .filter((entry) => entry.note);
  return notes.length > 1 || modes.length > 1 ? notes.map((entry) => `${entry.name}: ${entry.note}`).join('\n') : notes[0]?.note || '';
};

export const findQuoteProviders = (data: BookingData, modes: ServiceMode[]): Promise<QuoteProvidersResponse> =>
  invokeAuthority({
    action: 'quote_request_providers',
    address: data.address,
    addressCoordinates: data.addressCoordinates,
    items: buildItems(data, modes),
    ...(data.restrictedGardenerId ? { providerId: data.restrictedGardenerId } : {}),
  });

/** Los demás profesionales a los que se les puede mandar una solicitud ya cerrada. */
export const findOtherQuoteProviders = (previousRequestId: string): Promise<QuoteProvidersResponse> =>
  invokeAuthority({ action: 'quote_request_providers', previousRequestId });

/** Mandar la misma solicitud a otro profesional: el servidor reutiliza fotos, nota y dirección. */
export const resendQuoteRequest = (params: { requestId: string; previousRequestId: string; providerId: string }): Promise<{ requestId: string }> =>
  invokeAuthority({ action: 'quote_request_create', ...params });

const wait = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });

async function uploadDraftPhoto(userId: string, photoId: string): Promise<string> {
  const photo = await readQuotePhoto(photoId);
  if (!photo) throw new Error('Alguna foto ya no está en este dispositivo. Vuelve a añadirla.');
  const path = `drafts/${userId}/requests/${photoId}.jpg`;
  for (let attempt = 1; ; attempt += 1) {
    const { error } = await supabase.storage.from(DEFAULT_BOOKING_PHOTOS_BUCKET).upload(path, photo, { contentType: 'image/jpeg' });
    // «Ya existe»: se subió en un intento anterior de este mismo envío.
    if (!error || /exist|duplicate/i.test(error.message)) return path;
    if (attempt >= 3) throw new Error('No se han podido subir las fotos. Comprueba la conexión y vuelve a intentarlo.');
    await wait(400 * attempt);
  }
}

/** Sube las fotos y envía la solicitud. Repetirla con el mismo `requestId` no crea otra. */
export async function sendQuoteRequest(params: {
  data: BookingData;
  modes: ServiceMode[];
  providerId: string;
  requestId: string;
  userId: string;
}): Promise<{ requestId: string }> {
  const { data, modes, providerId, requestId, userId } = params;
  const isQuote = new Set(modes.filter((mode) => mode.quote).map((mode) => mode.id));
  const items = await Promise.all(buildItems(data, modes).map(async (item) => ({
    ...item,
    photoPaths: !isQuote.has(item.serviceId) ? await uploadStashToRequest(userId, data.photoStash?.[item.serviceId]) : await Promise.all((readQuoteInput(data, item.serviceId)?.pictures || []).map((id) => uploadDraftPhoto(userId, id))),
  })));
  return invokeAuthority({
    action: 'quote_request_create',
    requestId,
    providerId,
    address: data.address,
    addressCoordinates: data.addressCoordinates,
    note: joinQuoteNotes(data, modes),
    items,
    ...buildBookingOriginPayload(data),
  });
}

// ── Profesional ──────────────────────────────────────────────────────────────────────────────────
export interface QuoteAnswerSetup {
  rates: Array<{ serviceId: string; serviceName: string; wasteRemoval: boolean; config: QuoteConfig | null }>;
  instant: { totalPrice: number; estimatedHours: number; items: Array<BookingQuoteServiceItem & { serviceName?: string }> } | null;
  instantMissing: boolean;
}

/** Las tarifas del profesional y la parte con precio al momento, para preparar la respuesta. */
export const prepareQuoteAnswer = (requestId: string): Promise<QuoteAnswerSetup> =>
  invokeAuthority({ action: 'quote_request_prepare', requestId });

/** Envía horas y precio. El importe lo vuelve a calcular el servidor: si no coincide con `expectedTotal`, no se envía. */
export const answerQuoteRequest = (params: {
  requestId: string;
  answers: Array<{ serviceId: string; hours: number; price?: number }>;
  expectedTotal: number;
  message: string;
}): Promise<unknown> => invokeAuthority({ action: 'quote_request_answer', ...params });

export const rejectQuoteRequest = async (requestId: string, reason: QuoteRejectReason, message: string): Promise<void> => {
  unwrap(await supabase.rpc('reject_quote_request', { p_request_id: requestId, p_reason: reason, p_message: message.trim() || undefined }));
};
