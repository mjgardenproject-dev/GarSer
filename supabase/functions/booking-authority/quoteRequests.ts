/**
 * Servicios por presupuesto: lo que hace el servidor con las solicitudes (docs/servicios-por-presupuesto).
 *
 *   quote_request_providers  a quién se le puede pedir (sin precio: aún no lo hay);
 *   quote_request_create     el cliente la envía a UN profesional, con sus fotos;
 *   quote_request_prepare    el profesional ve con qué tarifas se va a calcular su respuesta;
 *   quote_request_answer     el profesional pone horas (y, si quiere, el precio) y queda congelado.
 *
 * El navegador nunca manda importes que valgan por sí mismos: las tarifas salen de la base de datos y el
 * precio escrito a mano solo lo puede escribir el profesional de esa solicitud. Los permisos, los plazos y
 * los estados los decide SQL (create_quote_request / answer_quote_request).
 */
import type { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import {
  buildAuthoritativeMultiServiceQuote,
  type BookingMultiServiceQuoteResult,
  type BookingQuoteServiceItem,
  type SerializableBookingData,
} from '../../../src/shared/bookingQuoteCore.ts';
import {
  bookingRequiresPhytosanitaryLicense,
  calculateDistanceKm,
  evaluateOperationalEligibility,
  getClientCoordinates,
  getProviderCoordinates,
  isPhytosanitaryLicenseActive,
  mergeWorkerDates,
  type ProviderProfileLike,
} from '../../../src/shared/bookingEligibilityCore.ts';
import {
  buildFrozenQuote,
  buildQuotedItem,
  fixedQuoteFromFrozen,
  isQuoteConfigReady,
  isQuoteHoursValid,
  isQuoteMode,
  QUOTE_NOTE_MAX,
  QUOTE_PHOTOS_MAX,
  QUOTE_PHOTOS_MIN,
  QUOTE_PRICE_MAX,
  readFrozenQuote,
  readQuoteConfig,
  type BookingMode,
  type FrozenQuote,
  type QuoteConfig,
  type QuoteOptions,
} from '../../../src/shared/quoteModeCore.ts';
import { areaLabelFromAddress } from '../../../src/shared/areaLabel.ts';
import { validateManualSerializableInput } from '../../../src/shared/manualEntry/manualEntryValidation.ts';
import { normalizeProviderLinkCode } from '../../../src/shared/commissionRules.ts';

type Admin = ReturnType<typeof createClient>;
type WorkerDates = Map<string, Map<string, number[]>>;
type Profile = ProviderProfileLike & { user_id: string; provider_kind?: string | null };

const BUCKET = 'booking-photos';
const WINDOW_DAYS = 30;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Un «no» con motivo para la persona: su código y su texto llegan tal cual a la web. */
export class QuoteRequestError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
    this.name = 'QuoteRequestError';
  }
}

/** Los errores de las funciones SQL van como «codigo: mensaje». */
function fromSqlError(error: { message?: string }): Error {
  const match = /^([a-z_]+): ([\s\S]+)$/.exec(String(error.message || ''));
  return match ? new QuoteRequestError(409, match[1], match[2]) : new Error(String(error.message || 'sql_error'));
}

/** Ayudas que ya tiene index.ts (agenda, fichas, equipo): se reciben para no duplicarlas. */
export interface QuoteRequestDeps {
  admin: Admin;
  resolveUserId: () => Promise<string | null>;
  fetchProfiles: (ids: string[]) => Promise<Record<string, Profile>>;
  ensureCoordinates: (id: string, profile?: Profile) => Promise<Profile | undefined>;
  fetchWorkerHours: (p: { providerIds: string[]; serviceId: string; extraServiceIds: string[]; startDate: string; endDate: string; requiresLicense: boolean }) => Promise<Map<string, WorkerDates>>;
  fetchPlanning: (ids: string[]) => Promise<{ split: Set<string>; maxCrew: Map<string, number> }>;
  fetchMinNotice: (ids: string[]) => Promise<Record<string, number>>;
  applyMinNotice: (dates: WorkerDates, hours: number, nowMs: number) => WorkerDates;
  extendForMultiDay: (date: string) => string;
}

export interface QuoteRequestPayload {
  action?: string;
  requestId?: string;
  previousRequestId?: string;
  providerId?: string;
  address?: string;
  addressCoordinates?: { lat: number; lng: number };
  note?: string;
  items?: Array<{ serviceId?: string; bookingInput?: SerializableBookingData; wasteRemoval?: boolean; photoPaths?: string[] }>;
  originProviderId?: string;
  originLinkCode?: string;
  /** Respuesta del profesional, por servicio: horas enteras y, si lo cambia, su precio. */
  answers?: Array<{ serviceId?: string; hours?: number; price?: number | null }>;
  /** El total que vio al enviar: si sus tarifas han cambiado entretanto, no se envía otro sin avisar. */
  expectedTotal?: number;
  message?: string;
}

/** Tope por servicio con precio al momento dentro de una solicitud combinada. */
const MAX_INSTANT_PHOTOS = 20;

interface ServiceInfo { id: string; name: string; is_active: boolean | null; booking_mode: BookingMode; quote_options: QuoteOptions | null }
interface RequestItem {
  service: ServiceInfo;
  mode: BookingMode;
  bookingInput: SerializableBookingData;
  wasteRemoval: boolean;
  photoPaths: string[];
}
interface PriceRow { gardener_id: string; service_id: string; additional_config: Record<string, unknown> | null; quote_config: unknown }

const addDays = (date: string, days: number) => {
  const base = new Date(`${date}T12:00:00Z`);
  base.setUTCDate(base.getUTCDate() + days);
  return base.toISOString().slice(0, 10);
};

async function loadServices(admin: Admin, ids: string[]): Promise<Map<string, ServiceInfo>> {
  const { data, error } = await admin.from('services').select('id, name, is_active, booking_mode, quote_options').in('id', ids);
  if (error) throw error;
  return new Map(((data || []) as unknown as ServiceInfo[]).map((row) => [String(row.id), row]));
}

/** Los servicios pedidos, con lo que dice de cada uno la base de datos (no el navegador). */
async function readItems(admin: Admin, payload: QuoteRequestPayload): Promise<RequestItem[]> {
  const raw = Array.isArray(payload.items) ? payload.items : [];
  const ids = raw.map((item) => String(item?.serviceId || '').trim());
  if (raw.length === 0 || raw.length > 7 || ids.some((id) => !UUID.test(id)) || new Set(ids).size !== ids.length) {
    throw new QuoteRequestError(400, 'invalid_service_items', 'La lista de servicios no es válida.');
  }
  const services = await loadServices(admin, ids);
  const items = raw.map((item, index): RequestItem => {
    const service = services.get(ids[index]);
    if (!service || service.is_active !== true) {
      throw new QuoteRequestError(409, 'service_unavailable', service ? `«${service.name}» ya no se puede reservar. Elige otro servicio.` : 'Este servicio ya no se puede reservar.');
    }
    const mode: BookingMode = isQuoteMode(service) ? 'quote' : 'instant';
    // Fitosanitarios: queda registrado el aviso que aceptó el cliente, como en la reserva normal (QA-170).
    const claimedAck = mode === 'quote' && service.quote_options?.requires_license ? item.bookingInput?.phytosanitaryAck : undefined;
    const ack = claimedAck && [claimedAck.legalVersion, claimedAck.legalHash, claimedAck.acceptedText, claimedAck.acceptedAt]
      .every((value) => typeof value === 'string' && value.trim()) ? claimedAck : undefined;
    const bookingInput = mode === 'quote'
      ? (ack ? { phytosanitaryAck: { legalVersion: String(ack.legalVersion), legalHash: String(ack.legalHash), acceptedText: String(ack.acceptedText).slice(0, 1000), acceptedAt: String(ack.acceptedAt) } } : {})
      : { ...(item.bookingInput || {}), serviceIds: [service.id], address: payload.address, addressCoordinates: payload.addressCoordinates };
    if (mode === 'instant' && (bookingInput as { dataInputMode?: string }).dataInputMode === 'manual') {
      const check = validateManualSerializableInput({ serviceName: service.name, dataInputMode: 'manual', bookingInput: bookingInput as Record<string, unknown> });
      if (!check.ok) throw new QuoteRequestError(422, 'manual_input_invalid', `Algunos datos de «${service.name}» están fuera de los valores permitidos.`);
    }
    return {
      service,
      mode,
      bookingInput: bookingInput as SerializableBookingData,
      wasteRemoval: mode === 'quote' && Boolean(service.quote_options?.waste_removal) && item.wasteRemoval === true,
      photoPaths: Array.isArray(item.photoPaths) ? item.photoPaths.map((path) => String(path || '')) : [],
    };
  });
  if (!items.some((item) => item.mode === 'quote')) {
    throw new QuoteRequestError(409, 'quote_mode_off', 'Este servicio ya vuelve a tener precio al momento. Actualiza la página para reservarlo.');
  }
  return items;
}

const requestNeedsLicense = (items: RequestItem[]) => items.some((item) =>
  item.mode === 'quote' ? Boolean(item.service.quote_options?.requires_license) : bookingRequiresPhytosanitaryLicense(item.bookingInput));

/** Tarifas activas de los profesionales que ofrecen TODOS los servicios. */
async function loadPriceRows(admin: Admin, items: RequestItem[], providerIds?: string[]): Promise<Map<string, Map<string, PriceRow>>> {
  const byProvider = new Map<string, Map<string, PriceRow>>();
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    let query = admin.from('gardener_service_prices')
      .select('gardener_id, service_id, additional_config, quote_config')
      .eq('active', true)
      .in('service_id', items.map((item) => item.service.id));
    if (providerIds) query = query.in('gardener_id', providerIds);
    const { data, error } = await query.order('gardener_id').order('service_id').range(from, from + PAGE - 1);
    if (error) throw error;
    const rows = (data || []) as unknown as PriceRow[];
    rows.forEach((row) => {
      const own = byProvider.get(row.gardener_id) || new Map<string, PriceRow>();
      own.set(row.service_id, row);
      byProvider.set(row.gardener_id, own);
    });
    if (rows.length < PAGE) return byProvider;
  }
}

/** El precio de la parte automática (los servicios normales de una visita combinada). */
function instantQuote(items: RequestItem[], prices: Map<string, PriceRow>): BookingMultiServiceQuoteResult | null {
  const instant = items.filter((item) => item.mode === 'instant');
  if (instant.length === 0) return null;
  return buildAuthoritativeMultiServiceQuote(instant.map((item) => ({
    serviceId: item.service.id,
    serviceName: item.service.name,
    bookingData: item.bookingInput,
    providerConfig: prices.get(item.service.id)?.additional_config || null,
    requiresLicense: bookingRequiresPhytosanitaryLicense(item.bookingInput),
  })));
}

interface Candidate {
  providerId: string;
  distanceKm: number | null;
  earliestDate: string;
}
type Exclusion = { code: string; message: string };

async function findCandidates(deps: QuoteRequestDeps, items: RequestItem[], coordinates: { lat: number; lng: number }, onlyProviderId?: string) {
  const { admin } = deps;
  const exclusions: Record<string, Exclusion> = {};
  const candidates: Candidate[] = [];
  const requiresLicense = requestNeedsLicense(items);
  const priceRows = await loadPriceRows(admin, items, onlyProviderId ? [onlyProviderId] : undefined);
  const exclude = (id: string, code: string, message: string) => { exclusions[id] = { code, message }; };
  if (onlyProviderId && !priceRows.has(onlyProviderId)) exclude(onlyProviderId, 'inactive_service', 'No ofrece este servicio.');

  const ready: string[] = [];
  const instants = new Map<string, BookingMultiServiceQuoteResult | null>();
  priceRows.forEach((prices, id) => {
    if (items.some((item) => !prices.has(item.service.id))) return exclude(id, 'inactive_service', 'No ofrece todos los servicios.');
    if (items.some((item) => item.mode === 'quote' && !isQuoteConfigReady(prices.get(item.service.id)?.quote_config, item.service.quote_options))) {
      return exclude(id, 'inactive_service', 'Todavía no ha puesto su precio por hora.');
    }
    const instant = instantQuote(items, prices);
    if (instant && !instant.eligibility.isEligible) {
      return exclude(id, instant.eligibility.reason || 'missing_pricing_config', instant.warnings[0]?.message || 'No hace este trabajo.');
    }
    instants.set(id, instant);
    ready.push(id);
  });

  const profiles = await deps.fetchProfiles(ready);
  const near: string[] = [];
  const distances = new Map<string, number>();
  for (const id of ready) {
    const profile = await deps.ensureCoordinates(id, profiles[id]);
    const own = getProviderCoordinates(profile);
    if (!profile || !own) { exclude(id, profile ? 'missing_coordinates' : 'missing_provider_profile', 'No está disponible.'); continue; }
    profiles[id] = profile;
    const km = calculateDistanceKm(own, coordinates);
    const max = Number(profile.max_distance || 0);
    if (max > 0 && km > max) { exclude(id, 'outside_coverage', 'La dirección queda fuera de su zona.'); continue; }
    distances.set(id, Math.round(km * 10) / 10);
    near.push(id);
  }

  const today = new Date().toISOString().slice(0, 10);
  const endDate = addDays(today, WINDOW_DAYS - 1);
  const [workers, planning, notice] = await Promise.all([
    deps.fetchWorkerHours({
      providerIds: near, serviceId: items[0].service.id, extraServiceIds: items.slice(1).map((item) => item.service.id),
      startDate: today, endDate: deps.extendForMultiDay(endDate), requiresLicense,
    }),
    deps.fetchPlanning(near),
    deps.fetchMinNotice(near),
  ]);
  const quoteCount = items.filter((item) => item.mode === 'quote').length;
  for (const id of near) {
    const instant = instants.get(id) || null;
    // Aún no se saben las horas: basta con que quepa lo automático más una hora por servicio a presupuestar.
    const probe = fixedQuoteFromFrozen({ totalPrice: 1, estimatedHours: (instant?.estimatedHours || 0) + quoteCount, breakdown: [], items: [] });
    const workerDates = deps.applyMinNotice(workers.get(id) || new Map(), notice[id] ?? 0, Date.now());
    const evaluation = evaluateOperationalEligibility({
      bookingInput: { addressCoordinates: coordinates } as SerializableBookingData,
      providerConfig: null, providerConfigVersion: '', profile: profiles[id],
      providerDates: mergeWorkerDates(workerDates), workerDates,
      licenseCheckedPerWorker: profiles[id]?.provider_kind === 'company',
      allowSplitAcrossWorkers: planning.split.has(id), maxCrew: planning.maxCrew.get(id),
      fixedQuote: probe, requiresLicense, requestedDate: today, windowEndDate: endDate,
    });
    if (!evaluation.eligible) { exclude(id, evaluation.exclusion.code, evaluation.exclusion.message); continue; }
    candidates.push({
      providerId: id,
      distanceKm: distances.get(id) ?? null,
      earliestDate: evaluation.earliestSlot.date,
    });
  }
  candidates.sort((a, b) => (a.distanceKm ?? 1e9) - (b.distanceKm ?? 1e9));
  return { candidates, exclusions, requiresLicense };
}

function readCoordinates(payload: QuoteRequestPayload) {
  const coordinates = getClientCoordinates({ addressCoordinates: payload.addressCoordinates } as SerializableBookingData);
  if (!coordinates) throw new QuoteRequestError(400, 'missing_coordinates', 'No hemos podido situar tu dirección en el mapa. Vuelve al primer paso y elígela de las sugerencias.');
  return coordinates;
}

const EXCLUSION_FOR_CLIENT: Record<string, string> = {
  inactive_service: 'Este profesional ya no ofrece este servicio. Elige otro.',
  outside_coverage: 'Tu dirección queda fuera de la zona de este profesional.',
  missing_phytosanitary_license: 'Este profesional no tiene ahora el carnet que hace falta para este tratamiento. Elige otro.',
  no_reservable_availability: 'Este profesional no tiene huecos en los próximos 30 días. Elige otro.',
};

/**
 * Las fotos pasan de los borradores del cliente a la carpeta de la solicitud. Se COPIAN y los borradores se
 * borran al final: si algo falla a medias, el reintento encuentra las originales. Al mandarla a otro
 * profesional se usan las de su solicitud anterior, sin volver a subirlas.
 */
async function placePhotos(admin: Admin, params: { clientId: string; requestId: string; previousRequestId: string | null; items: RequestItem[] }) {
  const placed: Array<{ service_id: string; storage_path: string }> = [];
  const copies: string[] = [];
  const drafts: string[] = [];
  let reusable = new Set<string>();
  if (params.previousRequestId) {
    const { data } = await admin.from('quote_requests').select('client_id, photos_deleted_at, quote_request_photos(storage_path)').eq('id', params.previousRequestId).maybeSingle();
    const previous = data as { client_id: string; photos_deleted_at: string | null; quote_request_photos: Array<{ storage_path: string }> } | null;
    if (previous && previous.client_id === params.clientId && !previous.photos_deleted_at) {
      reusable = new Set(previous.quote_request_photos.map((photo) => photo.storage_path));
    }
  }
  const draftPattern = new RegExp(`^drafts/${params.clientId}/requests/[A-Za-z0-9._-]+$`);
  const work: Array<Promise<void>> = [];
  for (const item of params.items) {
    // En los servicios con precio al momento las fotos son opcionales: ayudan al profesional, no deciden nada.
    const paths = Array.from(new Set(item.photoPaths)).slice(0, item.mode === 'quote' ? undefined : MAX_INSTANT_PHOTOS);
    if (item.mode === 'quote' && (paths.length < QUOTE_PHOTOS_MIN || paths.length > QUOTE_PHOTOS_MAX)) {
      throw new QuoteRequestError(422, 'photos_required', `Sube entre ${QUOTE_PHOTOS_MIN} y ${QUOTE_PHOTOS_MAX} fotos para «${item.service.name}».`);
    }
    for (const path of paths) {
      if (reusable.has(path)) {
        placed.push({ service_id: item.service.id, storage_path: path });
        continue;
      }
      if (!draftPattern.test(path)) throw new QuoteRequestError(422, 'photos_invalid', 'Alguna foto no se ha subido bien. Vuelve a añadirla.');
      const target = `bookings/${params.clientId}/${params.requestId}/${path.split('/').pop()}`;
      placed.push({ service_id: item.service.id, storage_path: target });
      drafts.push(path);
      work.push((async () => {
        const { error } = await admin.storage.from(BUCKET).copy(path, target);
        // «Ya existe» es un reintento del mismo envío: la copia buena ya está hecha.
        if (error && !/exist|duplicate/i.test(error.message)) {
          throw new QuoteRequestError(422, 'photos_invalid', 'Alguna foto no se ha subido bien. Vuelve a añadirla.');
        }
        copies.push(target);
      })());
    }
  }
  const undo = async () => { if (copies.length > 0) await admin.storage.from(BUCKET).remove(copies); };
  const results = await Promise.allSettled(work);
  const failed = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
  if (failed) { await undo(); throw failed.reason; }
  return { placed, undo, removeDrafts: async () => { if (drafts.length > 0) await admin.storage.from(BUCKET).remove(drafts); } };
}

/**
 * Mandar a otro profesional: servicios, dirección, nota y fotos salen de la solicitud anterior del mismo
 * cliente, ya cerrada. Del navegador solo cuenta a quién. `asked` son los profesionales ya consultados.
 */
async function expandResend(deps: QuoteRequestDeps, payload: QuoteRequestPayload): Promise<{ payload: QuoteRequestPayload; asked: Set<string> }> {
  const asked = new Set<string>();
  if (!payload.previousRequestId) return { payload, asked };
  const userId = await deps.resolveUserId();
  const previous = userId ? await loadRequest(deps.admin, String(payload.previousRequestId)) : null;
  if (!userId) throw new QuoteRequestError(401, 'auth_required', 'Inicia sesión para continuar.');
  if (!previous || previous.row.client_id !== userId) throw new QuoteRequestError(404, 'quote_request_not_found', 'No encontramos esta solicitud.');
  const { row, items } = previous;
  const alive = (row.status === 'sent' && new Date(row.respond_by).getTime() > Date.now())
    || (row.status === 'quoted' && new Date(row.valid_until || 0).getTime() > Date.now());
  if (alive || row.status === 'booked') throw new QuoteRequestError(409, 'quote_request_open', 'Esta solicitud sigue abierta. Retírala antes de mandarla a otro profesional.');
  if (row.photos_deleted_at) throw new QuoteRequestError(409, 'photos_gone', 'Las fotos de esta solicitud ya se han borrado. Pide un presupuesto nuevo.');
  asked.add(row.gardener_id);
  for (let id = row.previous_request_id, steps = 0; id && steps < 10; steps += 1) {
    const { data } = await deps.admin.from('quote_requests').select('gardener_id, previous_request_id').eq('id', id).maybeSingle();
    const older = data as { gardener_id: string; previous_request_id: string | null } | null;
    if (older) asked.add(older.gardener_id);
    id = older?.previous_request_id ?? null;
  }
  return {
    asked,
    payload: {
      action: payload.action,
      requestId: payload.requestId,
      previousRequestId: row.id,
      providerId: payload.providerId,
      address: row.address,
      addressCoordinates: { lat: Number(row.client_latitude), lng: Number(row.client_longitude) },
      note: row.note || '',
      items: items.map((item) => ({ serviceId: item.service.id, bookingInput: item.bookingInput, wasteRemoval: item.wasteRemoval, photoPaths: item.photoPaths })),
    },
  };
}

async function createRequest(deps: QuoteRequestDeps, input: QuoteRequestPayload) {
  const { payload, asked } = await expandResend(deps, input);
  const { admin } = deps;
  const clientId = await deps.resolveUserId();
  if (!clientId) throw new QuoteRequestError(401, 'auth_required', 'Inicia sesión para pedir el presupuesto.');
  const requestId = String(payload.requestId || '').toLowerCase();
  const providerId = String(payload.providerId || '').trim();
  const previousRequestId = UUID.test(String(payload.previousRequestId || '')) ? String(payload.previousRequestId) : null;
  const address = String(payload.address || '').trim();
  if (!UUID.test(requestId) || !UUID.test(providerId) || !address) throw new QuoteRequestError(400, 'invalid_request', 'Faltan datos de la solicitud.');
  if (providerId === clientId) throw new QuoteRequestError(409, 'own_request', 'No puedes pedirte un presupuesto a ti mismo.');

  // Reintento del mismo envío (red lenta, doble toque): ya está creada, no se repite nada.
  const { data: existing } = await admin.from('quote_requests').select('id, client_id').eq('id', requestId).maybeSingle();
  if (existing) {
    if ((existing as { client_id: string }).client_id !== clientId) throw new QuoteRequestError(409, 'invalid_request', 'Vuelve a enviar la solicitud.');
    return { requestId };
  }

  if (asked.has(providerId)) throw new QuoteRequestError(409, 'already_asked', 'Ya se la mandaste a este profesional. Elige otro.');

  const items = await readItems(admin, payload);
  for (const item of items) {
    if (item.mode === 'quote' && item.service.quote_options?.requires_license && !item.bookingInput.phytosanitaryAck) {
      throw new QuoteRequestError(422, 'notice_required', 'Marca la casilla del aviso del tratamiento para continuar.');
    }
  }
  const coordinates = readCoordinates(payload);
  const { candidates, exclusions, requiresLicense } = await findCandidates(deps, items, coordinates, providerId);
  const candidate = candidates.find((item) => item.providerId === providerId);
  if (!candidate) {
    const reason = exclusions[providerId];
    throw new QuoteRequestError(409, reason?.code || 'provider_unavailable', EXCLUSION_FOR_CLIENT[reason?.code || ''] || 'Este profesional no puede recibir tu solicitud ahora mismo. Elige otro.');
  }

  // El enlace del profesional se contrasta ahora (lo hace create_quote_request) y se guarda: la espera no
  // le quita la ventaja al cliente.
  const claimsLink = String(payload.originProviderId || '') === providerId;

  const photos = await placePhotos(admin, { clientId, requestId, previousRequestId, items });
  const { error } = await admin.rpc('create_quote_request', {
    p_client_id: clientId,
    p_gardener_id: providerId,
    p_request: {
      id: requestId,
      address,
      area_label: areaLabelFromAddress(address),
      client_latitude: coordinates.lat,
      client_longitude: coordinates.lng,
      distance_km: candidate.distanceKm,
      note: String(payload.note || '').trim().slice(0, QUOTE_NOTE_MAX),
      requires_license: requiresLicense,
      claimed_origin: claimsLink ? 'provider_link' : null,
      link_code: claimsLink ? normalizeProviderLinkCode(payload.originLinkCode) : null,
      previous_request_id: previousRequestId,
    },
    p_items: items.map((item) => ({ service_id: item.service.id, mode: item.mode, input_payload: item.bookingInput, waste_removal: item.wasteRemoval })),
    p_photos: photos.placed,
  });
  if (error) {
    await photos.undo();
    throw fromSqlError(error);
  }
  await photos.removeDrafts().catch(() => undefined);
  return { requestId };
}

// ── Solicitud guardada ───────────────────────────────────────────────────────────────────────────
interface RequestRow {
  id: string; client_id: string; gardener_id: string; status: string; address: string; note: string | null;
  client_latitude: number | null; client_longitude: number | null; requires_license: boolean;
  claimed_origin: 'provider_link' | null; link_claim_verified: boolean; respond_by: string; valid_until: string | null; frozen_quote: unknown;
  previous_request_id: string | null; photos_deleted_at: string | null;
}

async function loadRequest(admin: Admin, requestId: string): Promise<{ row: RequestRow; items: RequestItem[] } | null> {
  if (!UUID.test(requestId)) return null;
  const { data, error } = await admin.from('quote_requests')
    .select('*, quote_request_items(position, service_id, mode, input_payload, waste_removal, services(id, name, is_active, booking_mode, quote_options)), quote_request_photos(service_id, position, storage_path)')
    .eq('id', requestId).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const row = data as unknown as RequestRow & { quote_request_items: Array<{ position: number; mode: BookingMode; input_payload: SerializableBookingData; waste_removal: boolean; services: ServiceInfo }>; quote_request_photos: Array<{ service_id: string; position: number; storage_path: string }> };
  const photos = [...row.quote_request_photos].sort((a, b) => a.position - b.position);
  const items = [...row.quote_request_items].sort((a, b) => a.position - b.position).map((item): RequestItem => ({
    service: item.services, mode: item.mode, bookingInput: item.input_payload, wasteRemoval: item.waste_removal,
    photoPaths: photos.filter((photo) => photo.service_id === item.services.id).map((photo) => photo.storage_path),
  }));
  return { row, items };
}

async function loadForProvider(deps: QuoteRequestDeps, requestId: string) {
  const userId = await deps.resolveUserId();
  if (!userId) throw new QuoteRequestError(401, 'auth_required', 'Inicia sesión para responder.');
  const request = await loadRequest(deps.admin, requestId);
  if (!request || request.row.gardener_id !== userId) throw new QuoteRequestError(404, 'quote_request_not_found', 'No encontramos esta solicitud.');
  const [prices, profiles] = await Promise.all([
    loadPriceRows(deps.admin, request.items, [userId]).then((all) => all.get(userId) || new Map<string, PriceRow>()),
    deps.fetchProfiles([userId]),
  ]);
  return { ...request, userId, prices, profile: profiles[userId] };
}

function ratesFor(request: { items: RequestItem[]; prices: Map<string, PriceRow> }) {
  return request.items.filter((item) => item.mode === 'quote').map((item) => ({
    item,
    config: isQuoteConfigReady(request.prices.get(item.service.id)?.quote_config, item.service.quote_options)
      ? readQuoteConfig(request.prices.get(item.service.id)?.quote_config) as QuoteConfig
      : null,
  }));
}

/** Con qué se calcula la respuesta: su precio por hora de hoy y lo que dan los servicios automáticos. */
async function prepareAnswer(deps: QuoteRequestDeps, payload: QuoteRequestPayload) {
  const request = await loadForProvider(deps, String(payload.requestId || ''));
  const instant = instantQuote(request.items, request.prices);
  return {
    rates: ratesFor(request).map(({ item, config }) => ({ serviceId: item.service.id, serviceName: item.service.name, wasteRemoval: item.wasteRemoval, config })),
    instant: instant?.eligibility.isEligible
      ? { totalPrice: instant.totalPrice, estimatedHours: instant.estimatedHours, items: instant.items.map((part) => ({ ...part, serviceName: request.items.find((item) => item.service.id === part.serviceId)?.service.name })) }
      : null,
    instantMissing: Boolean(instant && !instant.eligibility.isEligible),
  };
}

async function assertCanDoTheWork(deps: QuoteRequestDeps, request: Awaited<ReturnType<typeof loadForProvider>>) {
  if (!request.profile) throw new QuoteRequestError(403, 'provider_unavailable', 'Tu cuenta no puede aceptar trabajos ahora mismo.');
  if (!request.row.requires_license) return;
  if (request.profile.provider_kind !== 'company') {
    if (!isPhytosanitaryLicenseActive(request.profile)) throw new QuoteRequestError(409, 'missing_phytosanitary_license', 'Necesitas el carnet fitosanitario aprobado y en vigor para responder a esta solicitud.');
    return;
  }
  const { data, error } = await deps.admin.rpc('provider_workers_all', { p_provider: request.userId, p_services: request.items.map((item) => item.service.id), p_requires_license: true });
  if (error) throw error;
  if (!data || (data as unknown[]).length === 0) throw new QuoteRequestError(409, 'missing_phytosanitary_license', 'Nadie de tu equipo que haga este servicio tiene el carnet fitosanitario en vigor.');
}

async function answerRequest(deps: QuoteRequestDeps, payload: QuoteRequestPayload) {
  const request = await loadForProvider(deps, String(payload.requestId || ''));
  await assertCanDoTheWork(deps, request);
  const answers = new Map((Array.isArray(payload.answers) ? payload.answers : []).map((answer) => [String(answer?.serviceId || ''), answer]));
  const instant = instantQuote(request.items, request.prices);
  if (instant && !instant.eligibility.isEligible) {
    throw new QuoteRequestError(409, 'instant_part_unavailable', 'Con tus tarifas de ahora no sale el precio de los otros servicios que pide el cliente. Revísalas en «Mi perfil → Servicios».');
  }
  const rates = new Map(ratesFor(request).map(({ item, config }) => [item.service.id, config]));
  const parts = request.items.map((item): BookingQuoteServiceItem & { serviceName: string; mode: BookingMode } => {
    if (item.mode === 'instant') {
      const part = instant?.items.find((candidate) => candidate.serviceId === item.service.id);
      if (!part) throw new Error('instant_part_missing');
      return { ...part, serviceName: item.service.name, mode: 'instant' };
    }
    const answer = answers.get(item.service.id);
    if (!isQuoteHoursValid(answer?.hours)) throw new QuoteRequestError(422, 'invalid_hours', `Pon las horas de «${item.service.name}» (entre 1 y 250, sin decimales).`);
    const price = answer?.price ?? null;
    if (price !== null && !(typeof price === 'number' && Number.isFinite(price) && price >= 1 && price <= QUOTE_PRICE_MAX)) {
      throw new QuoteRequestError(422, 'invalid_price', `El precio de «${item.service.name}» no es válido.`);
    }
    const config = rates.get(item.service.id);
    if (!config) throw new QuoteRequestError(409, 'missing_rate', `Pon antes tu precio por hora de «${item.service.name}» en «Mi perfil → Servicios».`);
    return {
      ...buildQuotedItem({
        serviceId: item.service.id, serviceName: item.service.name, hours: answer?.hours as number, config,
        wasteRemoval: item.wasteRemoval, requiresLicense: Boolean(item.service.quote_options?.requires_license), customPrice: price,
      }),
      serviceName: item.service.name,
      mode: 'quote',
    };
  });
  const frozen = buildFrozenQuote(parts);
  if (typeof payload.expectedTotal !== 'number' || Math.abs(payload.expectedTotal - frozen.totalPrice) > 0.004) {
    throw new QuoteRequestError(409, 'rates_changed', 'Tus tarifas han cambiado mientras respondías. Revisa el precio y vuelve a enviarlo.');
  }
  const { data, error } = await deps.admin.rpc('answer_quote_request', {
    p_request_id: request.row.id, p_gardener_id: request.userId, p_frozen_quote: frozen, p_message: String(payload.message || '').slice(0, 1000),
  });
  if (error) throw fromSqlError(error);
  return data;
}

// ── Reservar un presupuesto respondido ─────────────────────────────────────────────────────────────
export interface AnsweredQuoteContext {
  requestId: string;
  clientId: string;
  providerId: string;
  serviceId: string;
  bookingInput: SerializableBookingData;
  extraItems: Array<{ serviceId: string; bookingInput: SerializableBookingData }>;
  requiresLicense: boolean;
  claimedOrigin: 'provider_link' | null;
  claimVerified: boolean;
  frozen: FrozenQuote;
  fixedQuote: BookingMultiServiceQuoteResult;
  configVersion: string;
}

/** Los datos para mirar huecos y firmar: todo sale de la solicitud; del navegador, solo cuál es. */
export async function loadAnsweredQuote(admin: Admin, requestId: string, userId: string | null): Promise<AnsweredQuoteContext> {
  const request = userId ? await loadRequest(admin, requestId) : null;
  if (!request || request.row.client_id !== userId) throw new QuoteRequestError(userId ? 404 : 401, userId ? 'quote_request_not_found' : 'auth_required', userId ? 'No encontramos este presupuesto.' : 'Inicia sesión para ver tu presupuesto.');
  const { row, items } = request;
  const frozen = readFrozenQuote(row.frozen_quote);
  if (row.status === 'booked') throw new QuoteRequestError(409, 'quote_request_already_used', 'Este presupuesto ya está reservado.');
  if (row.status !== 'quoted' || !frozen || !row.valid_until || new Date(row.valid_until).getTime() <= Date.now()) {
    throw new QuoteRequestError(409, 'quote_request_closed', 'Este presupuesto ya no está disponible.');
  }
  const shared = {
    address: row.address,
    ...(row.client_latitude !== null && row.client_longitude !== null ? { addressCoordinates: { lat: Number(row.client_latitude), lng: Number(row.client_longitude) } } : {}),
  };
  const inputFor = (item: RequestItem, index: number) => ({
    ...item.bookingInput,
    serviceIds: [item.service.id],
    ...shared,
    ...(item.mode === 'quote' ? { wasteRemoval: item.wasteRemoval } : {}),
    // La nota de la solicitud es la de la reserva; va una vez, con el primer servicio.
    ...(index === 0 && row.note ? { description: row.note } : {}),
  }) as SerializableBookingData;
  return {
    requestId: row.id,
    clientId: row.client_id,
    providerId: row.gardener_id,
    serviceId: items[0].service.id,
    bookingInput: inputFor(items[0], 0),
    extraItems: items.slice(1).map((item, index) => ({ serviceId: item.service.id, bookingInput: inputFor(item, index + 1) })),
    requiresLicense: row.requires_license,
    claimedOrigin: row.claimed_origin,
    claimVerified: row.link_claim_verified,
    frozen,
    fixedQuote: fixedQuoteFromFrozen(frozen),
    configVersion: `quote_request:${row.id}`,
  };
}

/** Atiende las acciones de solicitudes; null si no es una de ellas. */
export async function handleQuoteRequestAction(deps: QuoteRequestDeps, payload: QuoteRequestPayload): Promise<unknown | null> {
  switch (payload.action) {
    case 'quote_request_providers': {
      const { payload: input, asked } = await expandResend(deps, payload);
      const items = await readItems(deps.admin, input);
      const linked = String(input.providerId || '').trim();
      const { candidates, exclusions } = await findCandidates(deps, items, readCoordinates(input), linked || undefined);
      const own = await deps.resolveUserId();
      const codes = Array.from(new Set(Object.values(exclusions).map((exclusion) => exclusion.code)));
      return { providers: candidates.filter((candidate) => !asked.has(candidate.providerId) && candidate.providerId !== own), exclusionCodes: codes };
    }
    case 'quote_request_create':
      return await createRequest(deps, payload);
    case 'quote_request_prepare':
      return await prepareAnswer(deps, payload);
    case 'quote_request_answer':
      return await answerRequest(deps, payload);
    default:
      return null;
  }
}
