import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { releaseOrphanAuthorization } from '../_shared/orphanPaymentRelease.ts';
import { attachBookingPhotos } from '../_shared/bookingPhotoAttach.ts';
import { captureConfirmedQuoteBooking } from '../_shared/quoteBookingCapture.ts';
import { fixedQuoteFromFrozen, readFrozenQuote } from '../../../src/shared/quoteModeCore.ts';
import {
  bookingRequiresPhytosanitaryLicense,
  buildProviderWorkerIndex,
  evaluateOperationalEligibility,
  MAX_JOB_DAYS,
  mergeWorkerDates,
  providerConfigVersionPayload,
  type ProviderFreeHourRow,
  type ProviderProfileLike,
  getProviderCoordinates,
} from '../../../src/shared/bookingEligibilityCore.ts';
import {
  attemptRequiresStripePayment,
  BOOKING_PAYMENT_HOLD_MINUTES,
  buildAuthoritativeBookingStripeLineItems,
  buildBookingNoPaymentEventId,
  buildBookingPaymentGatewaySyncEventId,
  buildBookingStripeLineItemProductCode,
  isInFlightPaymentAttemptStatus,
  validateBookingStripeMetadataIntegrity,
} from '../../../src/shared/bookingPaymentCore.ts';
import type { SerializableBookingData } from '../../../src/shared/bookingQuoteCore.ts';
import {
  applyCommission,
  CommissionUnavailableError,
  commissionMismatch,
  readCommissionFromEconomics,
  type CommissionRpcResult,
} from '../../../src/shared/commissionEngine.ts';
import { geocodeAddressWithGoogleApi } from '../../../src/shared/providerOperationalGeocoding.ts';
import {
  BookingPaymentHttpError,
  classifyBookingPaymentError,
  extractBookingPaymentErrorDiagnostics,
} from './error-classification.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

type PaymentAction =
  | 'prepare_payment'
  | 'get_attempt_status'
  | 'cancel_attempt'
  | 'sync_payment_state'
  | 'finalize_booking_payment'
  | 'finalize_price_change_payment'
  | 'cancel_booking'
  | 'report_no_show'
  | 'resolve_incident';

type PaymentPayload = {
  action?: PaymentAction;
  quoteId?: string;
  attemptId?: string;
  // finalize_booking_payment: captura o libera el pago autorizado tras la respuesta del
  // jardinero. `bookingId` identifica la reserva; `decision` = 'accept' (captura) | 'reject'
  // (libera). El jardinero llama a esta accion despues de respond_booking_request.
  //
  // finalize_price_change_payment: lo mismo, pero cuando quien resuelve es el CLIENTE al
  // aceptar o rechazar un cambio de precio. No acepta `decision`: la deriva de
  // price_change_status en la BD, porque el actor no es quien decide el desenlace.
  //
  // cancel_booking / report_no_show: ciclo de vida (paso 8C). La AUTORIZACION y la politica
  // economica viven en las RPC (cancel_booking / report_booking_no_show), que se invocan con
  // la identidad del usuario; aqui solo se EJECUTA en Stripe la accion que la BD devuelve.
  bookingId?: string;
  decision?: 'accept' | 'reject';
  reason?: string;
  // resolve_incident: solo un ADMINISTRADOR puede llamarla (guarda en SQL, is_admin()). La RPC
  // decide y devuelve `money_action`; aqui solo se ejecuta en Stripe, igual que cancel_booking.
  incidentId?: string;
  outcome?: 'refund' | 'no_action' | 'reject';
  note?: string;
};

type AttemptSummary = {
  attemptId: string;
  quoteId: string;
  status: string;
  currency: string;
  payableNowAmountCents: number;
  serviceTotalAmountCents: number;
  paymentIntentId?: string;
  paymentExpiresAt?: string;
  holdExpiresAt?: string;
  bookingId?: string;
  retryable: boolean;
  terminal: boolean;
  lastErrorCode?: string;
  lastErrorMessage?: string;
};

type AttemptRow = {
  id: string;
  client_id: string;
  gardener_id: string;
  service_id: string;
  quote_id: string;
  quote_signature: string;
  currency: string;
  status: string;
  stripe_idempotency_key: string;
  stripe_payment_intent_id?: string | null;
  payment_expires_at?: string | null;
  service_total_amount_cents: number;
  payable_now_amount_cents: number;
  economic_snapshot: {
    stripeLineItems?: Array<{
      code: string;
      label: string;
      unitAmount: number;
      quantity: number;
    }>;
  } | null;
  gateway_response?: Record<string, unknown> | null;
  last_error_code?: string | null;
  last_error_message?: string | null;
};

type QuoteRow = {
  id: string;
  client_id: string;
  gardener_id: string;
  service_id: string;
  signature: string;
  status: string;
  expires_at?: string | null;
  selected_date?: string | null;
  selected_start_time?: string | null;
  total_price: number;
  estimated_hours: number;
  provider_config_version?: string | null;
  input_payload: SerializableBookingData | null;
  pricing_snapshot?: Record<string, unknown> | null;
  economic_snapshot?: Record<string, unknown> | null;
  /** F8: los servicios del presupuesto (null = uno). */
  items?: Array<{ serviceId: string; serviceName?: string | null; inputPayload?: SerializableBookingData }> | null;
  /** F9: el presupuesto es la propuesta de una visita de un plan de mantenimiento. */
  maintenance_visit_id?: string | null;
  /** Servicios por presupuesto: la solicitud que respondió el profesional. */
  quote_request_id?: string | null;
};

type ActivePriceRow = {
  gardener_id: string;
  additional_config: Record<string, unknown> | null;
  updated_at?: string | null;
  created_at?: string | null;
};

type ActiveHoldRow = {
  id: string;
};

function resolveServiceRoleKey() {
  const modernSecretKeys = Deno.env.get('SUPABASE_SECRET_KEYS');
  if (modernSecretKeys) {
    try {
      const parsed = JSON.parse(modernSecretKeys) as Record<string, string>;
      const preferred = parsed.default || Object.values(parsed)[0];
      if (preferred) return preferred;
    } catch {
      // Fallback to legacy secret below.
    }
  }

  return Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
}

function resolveStripeSecret() {
  return Deno.env.get('STRIPE_SECRET_KEY');
}

function resolveStripePublishableKey() {
  return String(Deno.env.get('STRIPE_PUBLISHABLE_KEY') || '').trim() || null;
}

function resolveAllowedClientApiKeys() {
  const keys = new Set<string>();
  const modernPublishableKeys = Deno.env.get('SUPABASE_PUBLISHABLE_KEYS');

  if (modernPublishableKeys) {
    try {
      const parsed = JSON.parse(modernPublishableKeys) as Record<string, string>;
      Object.values(parsed)
        .map((value) => String(value || '').trim())
        .filter(Boolean)
        .forEach((value) => keys.add(value));
    } catch {
      // Fallback to legacy anon key below.
    }
  }

  const legacyAnonKey = String(Deno.env.get('SUPABASE_ANON_KEY') || '').trim();
  if (legacyAnonKey) {
    keys.add(legacyAnonKey);
  }

  return Array.from(keys);
}

function hasAllowedClientApiKey(req: Request, allowedApiKeys: string[]) {
  const apiKey = String(req.headers.get('apikey') || '').trim();
  return apiKey !== '' && allowedApiKeys.includes(apiKey);
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

async function persistServerTelemetry(
  admin: ReturnType<typeof createClient>,
  params: {
    level: 'info' | 'warn' | 'error';
    event: string;
    context?: Record<string, unknown>;
    userId?: string | null;
  },
) {
  const { error } = await admin.from('booking_funnel_events').insert({
    user_id: params.userId || null,
    level: params.level,
    event: params.event,
    source: 'edge-booking-payment',
    path: '/functions/v1/booking-payment',
    context: params.context || {},
    created_at: new Date().toISOString(),
  });

  if (error) {
    console.error('[booking-payment] telemetry persist failed', {
      event: params.event,
      message: error.message,
    });
  }
}

function toLoggableError(error: unknown) {
  if (error instanceof BookingPaymentHttpError) {
    return {
      name: error.name,
      code: error.code,
      status: error.status,
      message: error.message,
      details: error.details,
      stack: error.stack,
    };
  }

  if (error instanceof Error) {
    const candidate = error as Error & { code?: string; status?: number; details?: unknown };
    return {
      name: candidate.name,
      code: candidate.code,
      status: candidate.status,
      message: candidate.message,
      details: candidate.details,
      stack: candidate.stack,
    };
  }

  return { message: String(error || 'unknown') };
}

function logBookingPaymentError(action: string, error: unknown, context: Record<string, unknown> = {}) {
  console.error('[booking-payment]', {
    action,
    context,
    error: toLoggableError(error),
  });
}

function resolveBookingPaymentFailureEvent(action?: PaymentAction, hasOperationContext = false) {
  if (!hasOperationContext) {
    return 'booking.payment_request_rejected';
  }

  switch (action) {
    case 'prepare_payment':
      return 'booking.payment_prepare_failed';
    case 'get_attempt_status':
      return 'booking.payment_status_failed';
    case 'cancel_attempt':
      return 'booking.payment_attempt_cancel_failed';
    case 'sync_payment_state':
      return 'booking.payment_state_sync_failed';
    default:
      return 'booking.payment_request_rejected';
  }
}

async function resolveUser(admin: ReturnType<typeof createClient>, req: Request) {
  const authHeader = req.headers.get('Authorization') || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.replace(/^Bearer\s+/i, '').trim();
  if (!token) return null;

  const { data, error } = await admin.auth.getUser(token);
  if (error || !data?.user) return null;
  return data.user;
}

async function parsePayload(req: Request): Promise<PaymentPayload> {
  try {
    return (await req.json()) as PaymentPayload;
  } catch {
    throw new BookingPaymentHttpError({
      status: 400,
      code: 'invalid_json',
      message: 'El body JSON de booking-payment no es valido.',
    });
  }
}

async function getAttemptSummary(
  admin: ReturnType<typeof createClient>,
  attemptId: string,
): Promise<AttemptSummary> {
  const { data, error } = await admin.rpc('get_booking_payment_attempt_summary', {
    p_attempt_id: attemptId,
  });

  if (error || !data) {
    throw error || new Error('No se pudo recuperar el resumen del intento de pago.');
  }

  return data as AttemptSummary;
}

async function getAttemptRow(
  admin: ReturnType<typeof createClient>,
  attemptId: string,
): Promise<AttemptRow | null> {
  const { data, error } = await admin
    .from('booking_payment_attempts')
    .select(`
      id,
      client_id,
      gardener_id,
      service_id,
      quote_id,
      quote_signature,
      currency,
      status,
      stripe_idempotency_key,
      stripe_payment_intent_id,
      payment_expires_at,
      service_total_amount_cents,
      payable_now_amount_cents,
      economic_snapshot,
      gateway_response,
      last_error_code,
      last_error_message
    `)
    .eq('id', attemptId)
    .maybeSingle();

  if (error) throw error;
  return (data as AttemptRow | null) || null;
}

async function getQuoteRow(
  admin: ReturnType<typeof createClient>,
  quoteId: string,
): Promise<QuoteRow | null> {
  const { data, error } = await admin
    .from('booking_quotes')
    .select(`
      id,
      client_id,
      gardener_id,
      service_id,
      signature,
      status,
      expires_at,
      selected_date,
      selected_start_time,
      total_price,
      estimated_hours,
      provider_config_version,
      input_payload,
      pricing_snapshot,
      economic_snapshot,
      items,
      maintenance_visit_id,
      quote_request_id
    `)
    .eq('id', quoteId)
    .maybeSingle();

  if (error) throw error;
  return (data as QuoteRow | null) || null;
}

async function getActivePriceRow(
  admin: ReturnType<typeof createClient>,
  gardenerId: string,
  serviceId: string,
): Promise<ActivePriceRow | null> {
  const { data, error } = await admin
    .from('gardener_service_prices')
    .select('gardener_id, additional_config, updated_at, created_at')
    .eq('gardener_id', gardenerId)
    .eq('service_id', serviceId)
    .eq('active', true)
    .maybeSingle();

  if (error) throw error;
  return (data as ActivePriceRow | null) || null;
}

async function getProviderProfile(
  admin: ReturnType<typeof createClient>,
  gardenerId: string,
): Promise<(ProviderProfileLike & { address?: string | null; provider_kind?: string | null }) | null> {
  const { data, error } = await admin
    .from('gardener_profiles')
    // T1 (transversal, 2026-09-13): campos de licencia — evaluateOperationalEligibility los
    // exige para volver a validar la elegibilidad justo antes de cobrar (ver
    // bookingEligibilityCore.ts). Sin ellos, esta revalidación trataría a CUALQUIER
    // jardinero como sin licencia y rechazaría el pago de trabajos químicos ya elegibles.
    .select('address, max_distance, operational_latitude, operational_longitude, license_verification_status, license_expires_at, provider_kind')
    .eq('user_id', gardenerId)
    .maybeSingle();

  if (error) throw error;
  return (data as (ProviderProfileLike & { address?: string | null; provider_kind?: string | null }) | null) || null;
}

async function ensureProviderOperationalCoordinates(
  admin: ReturnType<typeof createClient>,
  gardenerId: string,
  profile?: (ProviderProfileLike & { address?: string | null }) | null,
): Promise<(ProviderProfileLike & { address?: string | null }) | null> {
  if (!profile) return null;
  // Pruebas en garser.es (2026-10-11): `Number(null)` es 0 y es finito, así que unas coordenadas
  // vacías pasaban por buenas y nunca se calculaban. La misma regla que booking-authority.
  if (getProviderCoordinates(profile)) {
    return profile;
  }

  const address = String(profile.address || '').trim();
  // Geocoding usa su PROPIO secret de Google Maps (Geocoding API), separado del
  // GOOGLE_API_KEY de Gemini. Ver nota en booking-authority.
  const googleApiKey = String(Deno.env.get('GOOGLE_MAPS_API_KEY') || '').trim();
  if (!address || !googleApiKey) {
    return profile;
  }

  const resolvedCoordinates = await geocodeAddressWithGoogleApi({
    address,
    apiKey: googleApiKey,
  });

  if (!resolvedCoordinates) {
    return profile;
  }

  try {
    const { error } = await admin
      .from('gardener_profiles')
      .update({
        operational_latitude: resolvedCoordinates.lat,
        operational_longitude: resolvedCoordinates.lng,
      })
      .eq('user_id', gardenerId);

    if (error) {
      return profile;
    }
  } catch {
    return profile;
  }

  return {
    ...profile,
    operational_latitude: resolvedCoordinates.lat,
    operational_longitude: resolvedCoordinates.lng,
  };
}

const toIsoDate = (value?: string | null) => {
  const text = String(value || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : '';
};

const extractHour = (value?: string | null) => Number.parseInt(String(value || '0').slice(0, 2), 10);

async function sha256(text: string) {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest)).map((value) => value.toString(16).padStart(2, '0')).join('');
}


// GarSer Empresas (F4): las horas libres de cada persona que puede hacer el trabajo, con la
// MISMA función SQL que usa la web (`provider_free_hours`). Los bloqueos del propio pago que se
// revalida no cuentan como ocupados.
async function fetchWorkerHoursForQuote(
  admin: ReturnType<typeof createClient>,
  params: {
    gardenerId: string;
    serviceId: string;
    date: string;
    requiresLicense: boolean;
    excludeHoldIds?: string[];
    /** F8 (D16): los demás servicios del presupuesto: solo personas que los hagan todos. */
    extraServiceIds?: string[];
  },
) {
  // F7: un trabajo de varios días necesita también los días siguientes.
  const lastDay = new Date(`${params.date}T12:00:00Z`);
  lastDay.setUTCDate(lastDay.getUTCDate() + MAX_JOB_DAYS - 1);
  const endDate = lastDay.toISOString().slice(0, 10);
  try {
    await admin.rpc('cleanup_expired_booking_payment_state', {
      p_gardener_ids: [params.gardenerId],
      p_start_date: params.date,
      p_end_date: endDate,
    });
  } catch {
    // No bloqueamos el pago por fallos de limpieza oportunista.
  }

  // H-32: PostgREST corta en 1000 filas; se piden por páginas (filas ordenadas).
  const rows: ProviderFreeHourRow[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await admin.rpc('provider_free_hours', {
      p_provider_ids: [params.gardenerId],
      p_service_id: params.serviceId,
      p_start: params.date,
      p_end: endDate,
      p_requires_license: params.requiresLicense,
      p_exclude_hold_ids: (params.excludeHoldIds || []).map((value) => String(value || '').trim()).filter(Boolean),
      p_extra_service_ids: params.extraServiceIds || [],
    }).range(from, from + 999);
    if (error || !data) return new Map<string, Map<string, number[]>>();
    rows.push(...(data as ProviderFreeHourRow[]));
    if ((data as unknown[]).length < 1000) break;
  }
  return buildProviderWorkerIndex(rows).get(params.gardenerId)
    || new Map<string, Map<string, number[]>>();
}

async function getActiveHoldIdsForQuote(
  admin: ReturnType<typeof createClient>,
  quoteId: string,
): Promise<string[]> {
  const { data, error } = await admin
    .from('booking_schedule_holds')
    .select('id')
    .eq('quote_id', quoteId)
    .eq('status', 'active')
    .gt('expires_at', new Date().toISOString());

  if (error || !data) return [];
  return (data as ActiveHoldRow[]).map((row) => row.id);
}

function assertQuoteEconomicsStillMatch(params: {
  quote: QuoteRow;
  totalPrice: number;
  estimatedHours: number;
  payableNow: number;
}) {
  const persistedPayableNow = Number(asRecord(params.quote.economic_snapshot).payableNow || 0);
  const persistedTotalPrice = Number(params.quote.total_price || 0);
  const persistedEstimatedHours = Number(params.quote.estimated_hours || 0);

  if (
    Math.round(persistedTotalPrice) !== Math.round(params.totalPrice)
    || Math.round(persistedEstimatedHours * 100) !== Math.round(params.estimatedHours * 100)
    || Math.round(persistedPayableNow * 100) !== Math.round(params.payableNow * 100)
  ) {
    throw new BookingPaymentHttpError({
      status: 422,
      code: 'invalid_quote_state',
      message: 'El presupuesto ya no coincide con la configuración operativa actual. Debes regenerar el presupuesto antes de pagar.',
    });
  }
}

async function revalidateQuoteBeforePayment(
  admin: ReturnType<typeof createClient>,
  params: {
    quoteId: string;
    userId: string;
  },
) {
  const quote = await getQuoteRow(admin, params.quoteId);
  if (!quote) {
    throw new BookingPaymentHttpError({
      status: 404,
      code: 'not_found',
      message: 'El presupuesto seleccionado ya no esta disponible.',
    });
  }

  if (quote.client_id !== params.userId) {
    throw new BookingPaymentHttpError({
      status: 403,
      code: 'quote_forbidden',
      message: 'El presupuesto no pertenece a la sesion autenticada.',
    });
  }

  // F9 (D19): la propuesta de una visita de un plan de mantenimiento tiene el precio del plan y NO
  // se recalcula con la tarifa vigente. Se comprueba que es exactamente la que generó el plan y
  // que plan y visita siguen vigentes; el hueco lo vuelve a comprobar el pago en SQL, como siempre.
  if (quote.maintenance_visit_id) {
    const { data: intact, error: intactError } = await admin.rpc('maintenance_quote_is_intact', { p_quote_id: quote.id });
    if (intactError || intact !== true) {
      throw new BookingPaymentHttpError({
        status: 409,
        code: 'maintenance_visit_unavailable',
        message: 'Esta visita del plan ya no se puede confirmar.',
      });
    }
    return { quote, evaluation: null };
  }

  // Servicios por presupuesto: precio y horas son los que respondió el profesional, no los del motor. La
  // base de datos comprueba que lo firmado es EXACTAMENTE eso, que sigue vigente y que él puede trabajar;
  // aquí se vuelven a mirar el hueco, el carnet y la comisión, como en cualquier otra reserva.
  let answered: { fixedQuote: ReturnType<typeof fixedQuoteFromFrozen>; requiresLicense: boolean } | null = null;
  if (quote.quote_request_id) {
    const [{ data: intact, error: intactError }, { data: request, error: requestError }] = await Promise.all([
      admin.rpc('quote_request_quote_is_intact', { p_quote_id: quote.id }),
      admin.from('quote_requests').select('frozen_quote, requires_license').eq('id', quote.quote_request_id).maybeSingle(),
    ]);
    if (intactError || requestError) throw intactError || requestError;
    const row = request as { frozen_quote: unknown; requires_license: boolean } | null;
    const frozen = readFrozenQuote(row?.frozen_quote);
    if (intact !== true || !row || !frozen) {
      throw new BookingPaymentHttpError({
        status: 409,
        code: 'quote_request_unavailable',
        message: 'Este presupuesto ya no se puede reservar. Ábrelo en «Mis reservas» para ver qué ha pasado.',
      });
    }
    answered = { fixedQuote: fixedQuoteFromFrozen(frozen), requiresLicense: row.requires_license };
  }

  const selectedDate = toIsoDate(quote.selected_date);
  if (!selectedDate || !asString(quote.selected_start_time)) {
    throw new BookingPaymentHttpError({
      status: 422,
      code: 'invalid_quote_state',
      message: 'Debes regenerar el presupuesto antes de iniciar el checkout.',
    });
  }

  const [priceRow, profile, excludedHoldIds] = await Promise.all([
    getActivePriceRow(admin, quote.gardener_id, quote.service_id),
    getProviderProfile(admin, quote.gardener_id),
    getActiveHoldIdsForQuote(admin, quote.id),
  ]);

  // F8: presupuesto de varios servicios → cada uno con sus datos y su tarifa, y la «versión de
  // la configuración» de todos en orden (la misma cuenta que booking-authority).
  const quoteItems = Array.isArray(quote.items) && quote.items.length > 1 ? quote.items : [];
  const extras = await Promise.all(quoteItems.slice(1).map(async (item) => ({
    serviceId: String(item.serviceId),
    serviceName: item.serviceName || undefined,
    bookingInput: (item.inputPayload || {}) as SerializableBookingData,
    priceRow: await getActivePriceRow(admin, quote.gardener_id, String(item.serviceId)),
  })));
  const providerConfigVersion = answered
    ? `quote_request:${quote.quote_request_id}`
    : await sha256(providerConfigVersionPayload([priceRow, ...extras.map((extra) => extra.priceRow)]));

  const bookingInput = (quoteItems[0]?.inputPayload || quote.input_payload || {}) as SerializableBookingData;
  // F6 (D10) y F7 (D11): se revalida con las mismas reglas de venta de la empresa que la web
  // (trabajos partidos y cuántas personas a la vez). Autónomo: sin fila, una persona.
  const { data: companyRow } = await admin
    .from('companies')
    .select('allow_split_jobs, max_crew')
    .eq('provider_user_id', quote.gardener_id)
    .eq('status', 'active')
    .maybeSingle();
  const company = companyRow as { allow_split_jobs: boolean; max_crew: number | null } | null;
  const workerDates = await fetchWorkerHoursForQuote(admin, {
    gardenerId: quote.gardener_id,
    serviceId: quote.service_id,
    date: selectedDate,
    requiresLicense: Boolean(answered?.requiresLicense) || [bookingInput, ...extras.map((extra) => extra.bookingInput)].some(bookingRequiresPhytosanitaryLicense),
    excludeHoldIds: excludedHoldIds,
    extraServiceIds: extras.map((extra) => extra.serviceId),
  });
  const resolvedProfile = await ensureProviderOperationalCoordinates(admin, quote.gardener_id, profile);

  const evaluation = evaluateOperationalEligibility({
    bookingInput,
    providerConfig: priceRow?.additional_config || null,
    providerConfigVersion,
    profile: resolvedProfile,
    providerDates: mergeWorkerDates(workerDates),
    workerDates,
    licenseCheckedPerWorker: resolvedProfile?.provider_kind === 'company',
    allowSplitAcrossWorkers: Boolean(company?.allow_split_jobs),
    maxCrew: Math.max(1, Number(company?.max_crew || 1)),
    ...(answered ? { ...answered, coverageVerified: true } : {}),
    ...(extras.length > 0 ? {
      mainService: { serviceId: quote.service_id, serviceName: quoteItems[0]?.serviceName || undefined },
      extraServices: extras.map((extra) => ({
        serviceId: extra.serviceId,
        serviceName: extra.serviceName,
        bookingInput: extra.bookingInput,
        providerConfig: extra.priceRow?.additional_config || null,
      })),
    } : {}),
    requestedDate: selectedDate,
    windowEndDate: selectedDate,
    restrictToRequestedDate: true,
  });

  if (!evaluation.eligible) {
    const status = evaluation.exclusion.code === 'no_reservable_availability' ? 409 : 422;
    const code = evaluation.exclusion.code === 'no_reservable_availability'
      ? 'slot_unavailable'
      : 'invalid_quote_state';
    const message = evaluation.exclusion.code === 'no_reservable_availability'
      ? 'La franja seleccionada ya no esta disponible para iniciar el pago.'
      : `El presupuesto ya no es elegible (${evaluation.exclusion.code}). Debes regenerar el presupuesto antes de pagar.`;
    throw new BookingPaymentHttpError({ status, code, message });
  }

  const selectedHour = extractHour(quote.selected_start_time);
  if (!evaluation.validHoursForRequestedDate.includes(selectedHour)) {
    throw new BookingPaymentHttpError({
      status: 409,
      code: 'slot_unavailable',
      message: 'La franja seleccionada ya no esta disponible para iniciar el pago.',
    });
  }

  if (asString(quote.provider_config_version) !== evaluation.providerConfigVersion) {
    throw new BookingPaymentHttpError({
      status: 422,
      code: 'invalid_quote_state',
      message: 'La configuración del profesional ha cambiado. Debes regenerar el presupuesto antes de pagar.',
    });
  }

  // Comisiones configurables (2026-11): lo que se espera cobrar ahora se vuelve a decidir en SQL, con
  // información verificada (cliente de la sesión, profesional del presupuesto, origen que se firmó) y
  // con la MISMA versión de la configuración con la que se firmó. Así un cambio de porcentajes en el
  // panel entre la firma y el pago no rompe un pago en curso, y un presupuesto adulterado (otra regla,
  // otro porcentaje, otro importe) no pasa. Un presupuesto firmado por el sistema anterior, sin
  // comisión configurable, hay que regenerarlo.
  const signedCommission = readCommissionFromEconomics(quote.economic_snapshot);
  if (!signedCommission) {
    throw new BookingPaymentHttpError({
      status: 422,
      code: 'invalid_quote_state',
      message: 'El presupuesto se generó con un sistema anterior. Debes regenerar el presupuesto antes de pagar.',
    });
  }
  let expectedEconomics: Awaited<ReturnType<typeof applyCommission>>;
  try {
    expectedEconomics = await applyCommission(
      (fn, args) => admin.rpc(fn, args) as unknown as PromiseLike<CommissionRpcResult>,
      {
        economics: evaluation.quote.economics,
        clientId: quote.client_id,
        providerId: quote.gardener_id,
        claimedOrigin: signedCommission.claimedOrigin,
        // El presupuesto firmado ya anotó si la clave del enlace era la buena: no se vuelve a pedir.
        claimVerified: signedCommission.linkClaim === 'verified',
        configVersion: signedCommission.configVersion,
        // Un presupuesto sin pago ya lo firmó una web que sabe confirmarlo.
        clientCanConfirmWithoutPayment: true,
      },
    );
  } catch (error) {
    if (error instanceof CommissionUnavailableError) {
      console.error('booking-payment: comisión no disponible', error.detail);
      throw new BookingPaymentHttpError({ status: 503, code: error.code, message: error.message });
    }
    throw error;
  }
  const mismatch = commissionMismatch(quote.economic_snapshot, expectedEconomics);
  if (mismatch) {
    console.error('booking-payment: la comisión firmada ya no coincide', { quoteId: quote.id, mismatch });
    throw new BookingPaymentHttpError({
      status: 422,
      code: 'invalid_quote_state',
      message: 'Las condiciones del presupuesto han cambiado. Debes regenerar el presupuesto antes de pagar.',
    });
  }

  assertQuoteEconomicsStillMatch({
    quote,
    totalPrice: evaluation.quote.totalPrice,
    estimatedHours: evaluation.quote.estimatedHours,
    payableNow: Number(expectedEconomics.payableNow || 0),
  });

  return {
    quote,
    evaluation,
  };
}

/** Las fotos del cliente pasan a la reserva recién creada. Nunca hace fallar el pago. */
async function attachPhotos(admin: ReturnType<typeof createClient>, bookingId: string, source: string) {
  await attachBookingPhotos(admin, {
    bookingId,
    source,
    log: (level, event, context) => persistServerTelemetry(admin, { level, event, context }),
  });
}

/**
 * Lanzamiento (2026-10): crea la reserva de un intento de 0 € (sin gastos de gestión) SIN pasar por
 * Stripe. Usa la misma función que el webhook (`confirm_booking_payment_attempt`): mismas
 * comprobaciones de hueco y de importe (0 = 0) y es idempotente, así que un doble clic no duplica
 * la reserva. Después envía el email de confirmación, como hace el webhook tras un pago.
 */
async function confirmAttemptWithoutPayment(
  admin: ReturnType<typeof createClient>,
  attempt: AttemptRow,
  serviceRoleKey: string,
): Promise<AttemptSummary> {
  const { data, error } = await admin.rpc('confirm_booking_payment_attempt', {
    p_attempt_id: attempt.id,
    p_stripe_event_id: buildBookingNoPaymentEventId(attempt.id),
    p_stripe_payment_intent_id: null,
    p_amount_total_cents: 0,
    p_currency: attempt.currency || 'eur',
    p_gateway_payload: {
      mode: 'no_payment',
      reason: 'management_fee_waived',
      confirmedFrom: 'booking-payment:prepare_payment',
    },
  });
  if (error) throw error;
  const summary = data as AttemptSummary;

  if (summary?.status === 'booking_created' && summary.bookingId) {
    await attachPhotos(admin, summary.bookingId, 'booking-payment:no_payment');
    try {
      // Cabecera explícita: ver el comentario T11 en `cancel_booking` más abajo.
      const { error: emailError } = await admin.functions.invoke('booking-confirmation-email', {
        body: { bookingId: summary.bookingId },
        headers: { Authorization: `Bearer ${serviceRoleKey}` },
      });
      if (emailError) throw emailError;
    } catch (emailError) {
      // No bloquea la reserva (igual que en el webhook), pero queda registrado.
      console.error('booking-confirmation-email (reserva sin pago) fallido (no bloqueante):', emailError);
    }
  }
  return summary;
}

async function getOwnedAttemptRow(
  admin: ReturnType<typeof createClient>,
  params: { userId: string; attemptId?: string; quoteId?: string },
): Promise<AttemptRow | null> {
  let query = admin
    .from('booking_payment_attempts')
    .select(`
      id,
      client_id,
      gardener_id,
      service_id,
      quote_id,
      quote_signature,
      currency,
      status,
      stripe_idempotency_key,
      stripe_payment_intent_id,
      payment_expires_at,
      service_total_amount_cents,
      payable_now_amount_cents,
      economic_snapshot,
      gateway_response,
      last_error_code,
      last_error_message
    `)
    .eq('client_id', params.userId);

  if (params.attemptId) {
    const { data, error } = await query.eq('id', params.attemptId).maybeSingle();
    if (error) throw error;
    return (data as AttemptRow | null) || null;
  }

  if (!params.quoteId) return null;

  const { data, error } = await query
    .eq('quote_id', params.quoteId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) throw error;
  return (data as AttemptRow | null) || null;
}

async function getAttemptByBookingId(
  admin: ReturnType<typeof createClient>,
  bookingId: string,
): Promise<AttemptRow | null> {
  const { data } = await admin
    .from('booking_payment_attempts')
    .select('*')
    .eq('booking_id', bookingId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  return (data as AttemptRow | null) || null;
}

async function stripePost(params: {
  path: string;
  body: URLSearchParams;
  stripeSecret: string;
  idempotencyKey?: string;
}) {
  const response = await fetch(`https://api.stripe.com${params.path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.stripeSecret}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      ...(params.idempotencyKey ? { 'Idempotency-Key': params.idempotencyKey } : {}),
    },
    body: params.body.toString(),
  });

  const payload = await response.json();
  if (!response.ok) {
    throw new BookingPaymentHttpError({
      status: 502,
      code: 'stripe_request_failed',
      message: payload?.error?.message || 'Stripe devolvio un error al procesar el pago.',
      details: {
        stripeType: typeof payload?.error?.type === 'string' ? payload.error.type : undefined,
        stripeCode: typeof payload?.error?.code === 'string' ? payload.error.code : undefined,
      },
    });
  }

  return payload as Record<string, unknown>;
}

async function stripeGet(params: { path: string; stripeSecret: string }) {
  const response = await fetch(`https://api.stripe.com${params.path}`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${params.stripeSecret}` },
  });

  const payload = await response.json();
  if (!response.ok) {
    throw new BookingPaymentHttpError({
      status: 502,
      code: 'stripe_request_failed',
      message: payload?.error?.message || 'Stripe devolvio un error al consultar el pago.',
      details: {
        stripeType: typeof payload?.error?.type === 'string' ? payload.error.type : undefined,
        stripeCode: typeof payload?.error?.code === 'string' ? payload.error.code : undefined,
      },
    });
  }

  return payload as Record<string, unknown>;
}

function asRecord(value: unknown) {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function asString(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}

function asInteger(value: unknown) {
  const normalized = Number(value);
  return Number.isFinite(normalized) ? Math.round(normalized) : 0;
}

function appendMetadata(body: URLSearchParams, prefix: string, metadata: Record<string, string>) {
  Object.entries(metadata).forEach(([key, value]) => {
    body.append(`${prefix}[${key}]`, value);
  });
}

function getLineItems(attempt: AttemptRow) {
  return buildAuthoritativeBookingStripeLineItems({
    stripeLineItems: Array.isArray(attempt.economic_snapshot?.stripeLineItems)
      ? attempt.economic_snapshot?.stripeLineItems || []
      : [],
    payableNowAmountCents: Number(attempt.payable_now_amount_cents || 0),
    fallbackLabel: 'Gastos de gestion',
  });
}

function buildAttemptMetadata(attempt: AttemptRow) {
  return {
    attempt_id: attempt.id,
    quote_id: attempt.quote_id,
    quote_signature: attempt.quote_signature,
    client_id: attempt.client_id,
    gardener_id: attempt.gardener_id,
    service_id: attempt.service_id,
    payable_now_amount_cents: String(attempt.payable_now_amount_cents),
  };
}

function mergeGatewayResponse(existing: AttemptRow['gateway_response'], payload: Record<string, unknown>) {
  return {
    ...asRecord(existing),
    ...payload,
  };
}

function resolveAttemptExpiryIso(attempt: AttemptRow) {
  return attempt.payment_expires_at || new Date(Date.now() + (BOOKING_PAYMENT_HOLD_MINUTES * 60_000)).toISOString();
}

function isExpired(value?: string | null) {
  const normalized = asString(value);
  if (!normalized) return false;
  const timestamp = new Date(normalized).getTime();
  return Number.isFinite(timestamp) && timestamp <= Date.now();
}

async function markAttemptPending(
  admin: ReturnType<typeof createClient>,
  attempt: AttemptRow,
  params: {
    paymentIntentId: string;
    paymentExpiresAt?: string | null;
    lastErrorCode?: string | null;
    lastErrorMessage?: string | null;
    gatewayPayload?: Record<string, unknown>;
  },
) {
  const { error } = await admin
    .from('booking_payment_attempts')
    .update({
      status: 'payment_pending',
      stripe_payment_intent_id: params.paymentIntentId,
      payment_expires_at: params.paymentExpiresAt || resolveAttemptExpiryIso(attempt),
      last_error_code: params.lastErrorCode || null,
      last_error_message: params.lastErrorMessage || null,
      gateway_response: mergeGatewayResponse(attempt.gateway_response, params.gatewayPayload || {}),
    })
    .eq('id', attempt.id);

  if (error) throw classifyBookingPaymentError(error);
}

async function markAttemptProcessing(
  admin: ReturnType<typeof createClient>,
  attempt: AttemptRow,
  params: {
    paymentIntentId?: string | null;
    gatewayPayload?: Record<string, unknown>;
  },
) {
  const { error } = await admin
    .from('booking_payment_attempts')
    .update({
      status: 'processing',
      stripe_payment_intent_id: params.paymentIntentId || attempt.stripe_payment_intent_id || null,
      gateway_response: mergeGatewayResponse(attempt.gateway_response, params.gatewayPayload || {}),
    })
    .eq('id', attempt.id);

  if (error) throw classifyBookingPaymentError(error);
}

async function releaseAttempt(
  admin: ReturnType<typeof createClient>,
  params: {
    attemptId: string;
    nextStatus: 'cancelled' | 'failed' | 'expired' | 'reconciliation_required';
    reason: string;
    paymentIntentId?: string | null;
    gatewayPayload?: Record<string, unknown>;
    // Con la clave de Stripe, además de cerrar el intento se anula en el acto la retención de la
    // tarjeta si no hay reserva (QA-139). Sin ella (p. ej. un PaymentIntent que no cuadra con el
    // intento) solo se cierra y la retención la revisa una persona.
    stripeSecret?: string | null;
    source?: string;
  },
) {
  const { data, error } = await admin.rpc('release_booking_payment_attempt', {
    p_attempt_id: params.attemptId,
    p_next_status: params.nextStatus,
    p_reason: params.reason,
    p_stripe_payment_intent_id: params.paymentIntentId || null,
    p_gateway_payload: params.gatewayPayload || {},
  });

  if (error) throw error;
  if (params.stripeSecret) {
    await settleOrphanAuthorization(admin, params.attemptId, params.stripeSecret, params.source || 'booking-payment');
  }
  return data as AttemptSummary;
}

// Anula la retención de la tarjeta de un intento que ha quedado cerrado SIN reserva. Nunca hace
// fallar la petición: si Stripe no responde, el reloj del servidor lo reintenta.
async function settleOrphanAuthorization(
  admin: ReturnType<typeof createClient>,
  attemptId: string,
  stripeSecret: string,
  source: string,
) {
  await releaseOrphanAuthorization(admin, {
    attemptId,
    stripeSecret,
    source,
    log: (level, event, context) => persistServerTelemetry(admin, { level, event, context }),
  });
}

async function syncAttemptWithStripePaymentIntent(
  admin: ReturnType<typeof createClient>,
  attempt: AttemptRow,
  stripeSecret: string,
  source: string,
  stripePublishableKey?: string | null,
): Promise<{ attempt: AttemptSummary; clientSecret?: string; publishableKey?: string }> {
  const paymentIntentId = asString(attempt.stripe_payment_intent_id);
  if (!paymentIntentId) {
    return {
      attempt: await getAttemptSummary(admin, attempt.id),
      publishableKey: stripePublishableKey || undefined,
    };
  }

  const paymentIntent = await stripeGet({
    path: `/v1/payment_intents/${encodeURIComponent(paymentIntentId)}`,
    stripeSecret,
  });
  const metadata = asRecord(paymentIntent.metadata);
  const resolvedPaymentIntentId = asString(paymentIntent.id) || paymentIntentId;
  const integrity = validateBookingStripeMetadataIntegrity({
    expected: {
      attemptId: attempt.id,
      quoteId: attempt.quote_id,
      quoteSignature: attempt.quote_signature,
      clientId: attempt.client_id,
      gardenerId: attempt.gardener_id,
      serviceId: attempt.service_id,
      payableNowAmountCents: attempt.payable_now_amount_cents,
      paymentIntentId: resolvedPaymentIntentId,
    },
    metadata,
    paymentIntentId: resolvedPaymentIntentId,
  });

  if (!integrity.ok) {
    return {
      attempt: await releaseAttempt(admin, {
        attemptId: attempt.id,
        nextStatus: 'reconciliation_required',
        reason: integrity.reason || 'stripe_metadata_mismatch',
        paymentIntentId: resolvedPaymentIntentId,
        gatewayPayload: {
          syncedFrom: source,
          metadata,
          expected: integrity.expected,
          received: integrity.received,
        },
      }),
      publishableKey: stripePublishableKey || undefined,
    };
  }

  const paymentIntentStatus = asString(paymentIntent.status);
  const clientSecret = asString(paymentIntent.client_secret) || undefined;
  const lastPaymentError = asRecord(paymentIntent.last_payment_error);
  const lastPaymentErrorCode = asString(lastPaymentError.code) || asString(lastPaymentError.decline_code) || null;
  const lastPaymentErrorMessage = asString(lastPaymentError.message) || null;

  // Captura diferida: el pago del cliente NO deja el PaymentIntent en `succeeded`, sino en
  // `requires_capture` (importe AUTORIZADO, pendiente de capturar cuando el jardinero acepte).
  // Ese es el momento de crear la reserva, exactamente igual que hace el webhook con
  // `payment_intent.amount_capturable_updated`. Tratar `requires_capture` aquí permite que el
  // front cierre la reserva sin depender de que el webhook llegue. Si el webhook llega
  // después, `confirm_booking_payment_attempt` es idempotente (si el intento ya tiene
  // `booking_id` devuelve el resumen sin volver a insertar), así que no se duplica.
  // `succeeded` sigue entrando aquí para el caso en que la captura ya haya ocurrido (webhook
  // de captura, o pago con captura automática en flujos legacy).
  if (paymentIntentStatus === 'succeeded' || paymentIntentStatus === 'requires_capture') {
    const { data, error } = await admin.rpc('confirm_booking_payment_attempt', {
      p_attempt_id: attempt.id,
      p_stripe_event_id: buildBookingPaymentGatewaySyncEventId({
        attemptId: attempt.id,
        paymentIntentId: resolvedPaymentIntentId,
      }),
      p_stripe_payment_intent_id: resolvedPaymentIntentId,
      // En `requires_capture` aún no hay `amount_received` (>0 sólo tras la captura); el
      // importe autorizado vive en `amount_capturable` / `amount`. Mismo orden que el webhook.
      p_amount_total_cents: asInteger(
        paymentIntent.amount_received || paymentIntent.amount_capturable || paymentIntent.amount,
      ),
      p_currency: asString(paymentIntent.currency) || attempt.currency || 'eur',
      p_gateway_payload: {
        syncedFrom: source,
        paymentIntentId: resolvedPaymentIntentId,
        paymentIntentStatus,
      },
    });

    if (error) throw error;
    const confirmed = data as AttemptSummary;
    if (confirmed?.status !== 'booking_created' && !confirmed?.bookingId) {
      // Pagado pero sin reserva (hueco caducado u ocupado mientras pagaba): se anula ya la
      // retención y el cliente ve el resumen actualizado.
      await settleOrphanAuthorization(admin, attempt.id, stripeSecret, source);
      return {
        attempt: await getAttemptSummary(admin, attempt.id),
        publishableKey: stripePublishableKey || undefined,
      };
    }
    // Presupuesto ya respondido por el profesional: la reserva nace confirmada y se cobra ahora (D2).
    if (paymentIntentStatus === 'requires_capture') {
      await captureConfirmedQuoteBooking(admin, {
        bookingId: confirmed.bookingId,
        paymentIntentId: resolvedPaymentIntentId,
        stripeSecret,
        log: (level, event, context) => persistServerTelemetry(admin, { level, event, userId: attempt.client_id, context }),
      });
    }
    // Después del cobro: el dinero primero.
    if (confirmed.bookingId) await attachPhotos(admin, confirmed.bookingId, source);
    return {
      attempt: confirmed,
      publishableKey: stripePublishableKey || undefined,
    };
  }

  if (paymentIntentStatus === 'processing') {
    if (attempt.status !== 'processing') {
      await markAttemptProcessing(admin, attempt, {
        paymentIntentId: resolvedPaymentIntentId,
        gatewayPayload: {
          syncedFrom: source,
          paymentIntentId: resolvedPaymentIntentId,
          paymentIntentStatus,
        },
      });
    }
    return {
      attempt: await getAttemptSummary(admin, attempt.id),
      publishableKey: stripePublishableKey || undefined,
    };
  }

  if (paymentIntentStatus === 'canceled') {
    return {
      attempt: await releaseAttempt(admin, {
        attemptId: attempt.id,
        nextStatus: 'cancelled',
        reason: asString(paymentIntent.cancellation_reason) || 'stripe_payment_intent_canceled',
        paymentIntentId: resolvedPaymentIntentId,
        stripeSecret,
        source,
        gatewayPayload: {
          syncedFrom: source,
          paymentIntentId: resolvedPaymentIntentId,
          paymentIntentStatus,
        },
      }),
      publishableKey: stripePublishableKey || undefined,
    };
  }

  await markAttemptPending(admin, attempt, {
    paymentIntentId: resolvedPaymentIntentId,
    paymentExpiresAt: resolveAttemptExpiryIso(attempt),
    lastErrorCode: lastPaymentErrorCode,
    lastErrorMessage: lastPaymentErrorMessage,
    gatewayPayload: {
      syncedFrom: source,
      paymentIntentId: resolvedPaymentIntentId,
      paymentIntentStatus,
      lastPaymentError: Object.keys(lastPaymentError).length > 0 ? lastPaymentError : undefined,
    },
  });

  return {
    attempt: await getAttemptSummary(admin, attempt.id),
    clientSecret,
    publishableKey: stripePublishableKey || undefined,
  };
}

async function createPaymentIntentForAttempt(
  admin: ReturnType<typeof createClient>,
  attempt: AttemptRow,
  stripeSecret: string,
  userEmail?: string | null,
  stripePublishableKey?: string | null,
) {
  const body = new URLSearchParams();
  body.append('amount', String(attempt.payable_now_amount_cents));
  body.append('currency', attempt.currency || 'eur');
  body.append('description', 'Gastos de gestion de reserva GarSer');
  body.append('automatic_payment_methods[enabled]', 'true');
  // Captura diferida: al reservar solo AUTORIZAMOS el importe (requires_capture). El webhook
  // crea la reserva en 'payment_intent.amount_capturable_updated'. Se CAPTURA cuando el
  // jardinero acepta (booking-respond) y se LIBERA (cancel) si rechaza o caduca a 24h. Así el
  // cliente nunca paga por un servicio no confirmado. La autorizacion caduca sola a los 7 dias.
  body.append('capture_method', 'manual');

  const receiptEmail = asString(userEmail);
  if (receiptEmail) {
    body.append('receipt_email', receiptEmail);
  }

  appendMetadata(body, 'metadata', buildAttemptMetadata(attempt));
  getLineItems(attempt).forEach((item, index) => {
    body.append(`amount_details[line_items][${index}][product_code]`, buildBookingStripeLineItemProductCode(index));
    body.append(`amount_details[line_items][${index}][unit_cost]`, String(item.unitAmountCents));
    body.append(`amount_details[line_items][${index}][quantity]`, String(item.quantity));
    body.append(`amount_details[line_items][${index}][product_name]`, item.label);
  });

  const paymentIntent = await stripePost({
    path: '/v1/payment_intents',
    body,
    stripeSecret,
    idempotencyKey: attempt.stripe_idempotency_key,
  });

  const paymentIntentId = asString(paymentIntent.id);
  const clientSecret = asString(paymentIntent.client_secret);
  if (!paymentIntentId || !clientSecret) {
    throw new BookingPaymentHttpError({
      status: 502,
      code: 'stripe_payment_intent_invalid',
      message: 'Stripe no devolvio un PaymentIntent valido para el intento de pago.',
    });
  }

  await markAttemptPending(admin, attempt, {
    paymentIntentId,
    paymentExpiresAt: resolveAttemptExpiryIso(attempt),
    gatewayPayload: {
      paymentIntentPreparedAt: new Date().toISOString(),
      stripePaymentIntentId: paymentIntentId,
    },
  });

  return {
    attempt: await getAttemptSummary(admin, attempt.id),
    clientSecret,
    publishableKey: stripePublishableKey || undefined,
  };
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  let payload: PaymentPayload | null = null;
  let dbAdmin: ReturnType<typeof createClient> | null = null;
  let userId: string | null = null;
  let contextQuoteId = '';
  let contextAttemptId = '';
  let contextProviderId = '';
  let contextServiceId = '';

  try {
    payload = await parsePayload(req);
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const serviceRoleKey = resolveServiceRoleKey();
    const stripeSecret = resolveStripeSecret();
    const allowedApiKeys = resolveAllowedClientApiKeys();

    if (!supabaseUrl || !serviceRoleKey || allowedApiKeys.length === 0) {
      throw new Error('Faltan secretos de Supabase para booking-payment.');
    }

    const authAdmin = createClient(supabaseUrl, serviceRoleKey);
    dbAdmin = createClient(supabaseUrl, serviceRoleKey);

    if (!hasAllowedClientApiKey(req, allowedApiKeys)) {
      throw new BookingPaymentHttpError({
        status: 401,
        code: 'client_api_key_invalid',
        message: 'apikey no autorizada.',
      });
    }

    const user = await resolveUser(authAdmin, req);
    if (!user) {
      throw new BookingPaymentHttpError({
        status: 401,
        code: 'auth_required',
        message: 'Debes iniciar sesion.',
      });
    }
    userId = user.id;

    if (payload.action === 'get_attempt_status') {
      contextAttemptId = asString(payload.attemptId);
      contextQuoteId = asString(payload.quoteId);
      const attempt = await getOwnedAttemptRow(dbAdmin, {
        userId: user.id,
        attemptId: contextAttemptId || undefined,
        quoteId: contextQuoteId || undefined,
      });

      if (!attempt) {
        return jsonResponse({ attempt: null });
      }

      contextAttemptId = attempt.id;
      contextQuoteId = attempt.quote_id;
      contextProviderId = attempt.gardener_id;
      contextServiceId = attempt.service_id;

      if (isExpired(attempt.payment_expires_at) && isInFlightPaymentAttemptStatus(attempt.status)) {
        await releaseAttempt(dbAdmin, {
          attemptId: attempt.id,
          nextStatus: 'expired',
          reason: 'payment_expired_client_poll',
          paymentIntentId: attempt.stripe_payment_intent_id || null,
          gatewayPayload: { expiredFrom: 'booking-payment:get_attempt_status' },
          stripeSecret,
          source: 'booking-payment:get_attempt_status',
        });
      }

      const summary = await getAttemptSummary(dbAdmin, attempt.id);
      await persistServerTelemetry(dbAdmin, {
        level: 'info',
        event: 'booking.payment_status_loaded',
        userId,
        context: {
          action: payload.action,
          attemptId: summary.attemptId,
          quoteId: summary.quoteId,
          paymentStatus: summary.status,
          retryable: summary.retryable,
          terminal: summary.terminal,
        },
      });
      return jsonResponse({ attempt: summary });
    }

    if (payload.action === 'cancel_attempt') {
      if (!stripeSecret) {
        throw new Error('Falta STRIPE_SECRET_KEY para cancelar el pago.');
      }

      const attemptId = asString(payload.attemptId);
      if (!attemptId) {
        throw new BookingPaymentHttpError({
          status: 400,
          code: 'missing_attempt_id',
          message: 'Falta attemptId.',
        });
      }

      const attempt = await getOwnedAttemptRow(dbAdmin, { userId: user.id, attemptId });
      if (!attempt) {
        throw new BookingPaymentHttpError({
          status: 404,
          code: 'attempt_not_found',
          message: 'Intento de pago no encontrado.',
        });
      }

      contextAttemptId = attempt.id;
      contextQuoteId = attempt.quote_id;
      contextProviderId = attempt.gardener_id;
      contextServiceId = attempt.service_id;

      if (attempt.stripe_payment_intent_id && isInFlightPaymentAttemptStatus(attempt.status)) {
        try {
          await stripePost({
            path: `/v1/payment_intents/${encodeURIComponent(attempt.stripe_payment_intent_id)}/cancel`,
            body: new URLSearchParams(),
            stripeSecret,
          });
        } catch {
          // Si Stripe ya lo ha cancelado o finalizado, seguimos con la liberacion local.
        }
      }

      const summary = await releaseAttempt(dbAdmin, {
        attemptId: attempt.id,
        nextStatus: 'cancelled',
        reason: 'cancelled_by_client',
        paymentIntentId: attempt.stripe_payment_intent_id || null,
        gatewayPayload: { cancelledFrom: 'booking-payment:cancel_attempt' },
        stripeSecret,
        source: 'booking-payment:cancel_attempt',
      });
      await persistServerTelemetry(dbAdmin, {
        level: 'info',
        event: 'booking.payment_attempt_cancelled',
        userId,
        context: {
          action: payload.action,
          attemptId: summary.attemptId,
          quoteId: summary.quoteId,
          paymentStatus: summary.status,
        },
      });
      return jsonResponse({ attempt: summary });
    }

    if (payload.action === 'finalize_booking_payment') {
      if (!stripeSecret) {
        throw new Error('Falta STRIPE_SECRET_KEY para finalizar el pago.');
      }
      const bookingId = asString(payload.bookingId);
      const decision = payload.decision;
      if (!bookingId || (decision !== 'accept' && decision !== 'reject')) {
        throw new BookingPaymentHttpError({
          status: 400,
          code: 'invalid_finalize_request',
          message: 'Falta bookingId o decision (accept|reject).',
        });
      }

      // El llamante debe ser el JARDINERO de la reserva.
      const { data: bookingData } = await dbAdmin
        .from('bookings')
        .select('id, gardener_id, status')
        .eq('id', bookingId)
        .maybeSingle();
      const bookingRow = bookingData as { id: string; gardener_id: string | null; status: string } | null;
      if (!bookingRow) {
        throw new BookingPaymentHttpError({ status: 404, code: 'booking_not_found', message: 'Reserva no encontrada.' });
      }
      if (String(bookingRow.gardener_id || '') !== user.id) {
        throw new BookingPaymentHttpError({ status: 403, code: 'not_booking_gardener', message: 'No eres el profesional de esta reserva.' });
      }

      const finalizeAttempt = await getAttemptByBookingId(dbAdmin, bookingId);
      const paymentIntentId = finalizeAttempt?.stripe_payment_intent_id || null;
      contextAttemptId = finalizeAttempt?.id || '';
      contextProviderId = user.id;
      if (!paymentIntentId) {
        // Reserva sin pago asociado (p. ej. vía broadcast): nada que capturar/liberar.
        return jsonResponse({ status: 'no_payment', bookingId });
      }

      // Consultamos el estado real del PaymentIntent para ser idempotentes ante reintentos.
      const pi = await stripeGet({ path: `/v1/payment_intents/${encodeURIComponent(paymentIntentId)}`, stripeSecret });
      const piStatus = asString((pi as Record<string, unknown>).status);

      let resultStatus = 'noop';
      if (decision === 'accept') {
        // Capturamos SOLO si el jardinero confirmó (respond_booking_request dejó la reserva
        // en 'confirmed') y el pago sigue autorizado pendiente de captura.
        if (bookingRow.status === 'confirmed' && piStatus === 'requires_capture') {
          await stripePost({
            path: `/v1/payment_intents/${encodeURIComponent(paymentIntentId)}/capture`,
            body: new URLSearchParams(),
            stripeSecret,
          });
          resultStatus = 'captured';
        } else if (piStatus === 'succeeded') {
          resultStatus = 'already_captured';
        } else {
          resultStatus = 'not_capturable';
        }
      } else {
        // reject: liberamos la autorización (el cliente no paga nada).
        if (piStatus === 'requires_capture' || piStatus === 'requires_payment_method' || piStatus === 'requires_confirmation') {
          try {
            await stripePost({
              path: `/v1/payment_intents/${encodeURIComponent(paymentIntentId)}/cancel`,
              body: new URLSearchParams(),
              stripeSecret,
            });
          } catch {
            // Si Stripe ya lo finalizó, seguimos: la autorización caduca sola a los 7 días.
          }
          resultStatus = 'released';
        } else if (piStatus === 'canceled') {
          resultStatus = 'already_released';
        } else {
          resultStatus = 'not_releasable';
        }
      }

      await persistServerTelemetry(dbAdmin, {
        level: 'info',
        event: 'booking.payment_finalized',
        userId,
        context: { action: payload.action, bookingId, decision, piStatus, resultStatus },
      });
      return jsonResponse({ status: resultStatus, bookingId, decision });
    }

    // ===== Ciclo de vida (paso 8C): cancelación por ambas partes y reporte de no-show =====
    // Reparto de responsabilidades a propósito:
    //   · La RPC decide QUÉ pasa (valida participante con auth.uid(), cambia el estado, libera
    //     la agenda, aplica la penalización) y devuelve `money_action`.
    //   · Aquí solo se EJECUTA esa acción en Stripe. La política económica no se duplica.
    // Por eso la RPC se invoca con la identidad del USUARIO: con la clave de servicio
    // auth.uid() sería null y la RPC rechazaría siempre.
    if (payload.action === 'cancel_booking' || payload.action === 'report_no_show') {
      if (!stripeSecret) {
        throw new Error('Falta STRIPE_SECRET_KEY para resolver el dinero de la reserva.');
      }
      const bookingId = asString(payload.bookingId);
      if (!bookingId) {
        throw new BookingPaymentHttpError({
          status: 400,
          code: 'invalid_lifecycle_request',
          message: 'Falta bookingId.',
        });
      }

      const publicKey = String(
        Deno.env.get('SUPABASE_ANON_KEY') || Deno.env.get('SUPABASE_PUBLISHABLE_KEYS') || '',
      ).trim();
      if (!publicKey) {
        throw new Error('Falta SUPABASE_ANON_KEY para invocar la RPC con la identidad del usuario.');
      }
      const userClient = createClient(supabaseUrl, publicKey, {
        global: { headers: { Authorization: req.headers.get('Authorization') || '' } },
      });

      const rpcName = payload.action === 'cancel_booking' ? 'cancel_booking' : 'report_booking_no_show';
      const { data: rpcData, error: rpcError } = await userClient.rpc(rpcName, {
        p_booking_id: bookingId,
        p_reason: asString(payload.reason) || null,
      });
      if (rpcError) {
        // La RPC ya distingue "no participas" de "estado no cancelable"; se propaga tal cual
        // para que el front pueda mostrar el motivo real.
        throw new BookingPaymentHttpError({
          status: 400,
          code: 'lifecycle_rpc_rejected',
          message: rpcError.message || 'No se pudo resolver la reserva.',
        });
      }

      const rpcResult = asRecord(rpcData);
      const moneyAction = asString(rpcResult.money_action) || 'none';
      const newStatus = asString(rpcResult.status);

      const lifecycleAttempt = await getAttemptByBookingId(dbAdmin, bookingId);
      const lifecyclePaymentIntentId = lifecycleAttempt?.stripe_payment_intent_id || null;
      contextAttemptId = lifecycleAttempt?.id || '';

      let moneyStatus = 'none';
      if (moneyAction !== 'none' && lifecyclePaymentIntentId) {
        try {
          // Se consulta el estado REAL en Stripe antes de actuar: así reintentar es seguro
          // (el estado de la reserva ya cambió y esta parte puede repetirse).
          const pi = await stripeGet({
            path: `/v1/payment_intents/${encodeURIComponent(lifecyclePaymentIntentId)}`,
            stripeSecret,
          });
          const piStatus = asString((pi as Record<string, unknown>).status);

          if (moneyAction === 'refund') {
            if (piStatus === 'succeeded') {
              const refundBody = new URLSearchParams();
              refundBody.append('payment_intent', lifecyclePaymentIntentId);
              await stripePost({
                path: '/v1/refunds',
                body: refundBody,
                stripeSecret,
                // Clave estable por reserva: si esto se reintenta, Stripe no devuelve dos veces.
                idempotencyKey: `garser_refund_${bookingId}`,
              });
              moneyStatus = 'refunded';
            } else if (piStatus === 'requires_capture') {
              // Aún no se había capturado: basta con liberar la autorización.
              await stripePost({
                path: `/v1/payment_intents/${encodeURIComponent(lifecyclePaymentIntentId)}/cancel`,
                body: new URLSearchParams(),
                stripeSecret,
              });
              moneyStatus = 'released';
            } else {
              moneyStatus = `no_refund_needed_${piStatus}`;
            }
          } else if (moneyAction === 'capture') {
            // Desiste el cliente: los gastos de gestión se cobran. Si el jardinero aún no
            // había aceptado, el pago solo estaba autorizado y hay que capturarlo ahora.
            if (piStatus === 'requires_capture') {
              await stripePost({
                path: `/v1/payment_intents/${encodeURIComponent(lifecyclePaymentIntentId)}/capture`,
                body: new URLSearchParams(),
                stripeSecret,
                idempotencyKey: `garser_capture_${bookingId}`,
              });
              moneyStatus = 'captured';
            } else if (piStatus === 'succeeded') {
              moneyStatus = 'already_captured';
            } else {
              moneyStatus = `not_capturable_${piStatus}`;
            }
          } else if (moneyAction === 'release') {
            if (piStatus === 'requires_capture' || piStatus === 'requires_confirmation' || piStatus === 'requires_payment_method') {
              await stripePost({
                path: `/v1/payment_intents/${encodeURIComponent(lifecyclePaymentIntentId)}/cancel`,
                body: new URLSearchParams(),
                stripeSecret,
              });
              moneyStatus = 'released';
            } else if (piStatus === 'canceled') {
              moneyStatus = 'already_released';
            } else {
              moneyStatus = `not_releasable_${piStatus}`;
            }
          }
        } catch (moneyError) {
          // La reserva YA está cancelada: no se revierte por un fallo de pasarela. Pero esto
          // NO puede quedar en silencio (es dinero real), así que se marca y se registra para
          // conciliación, y el llamante recibe el aviso en la respuesta.
          moneyStatus = 'failed';
          logBookingPaymentError('lifecycle_money_action', moneyError, { bookingId, moneyAction });
          await persistServerTelemetry(dbAdmin, {
            level: 'error',
            event: 'booking.lifecycle_money_action_failed',
            userId,
            context: {
              bookingId,
              moneyAction,
              paymentIntentId: lifecyclePaymentIntentId,
              message: moneyError instanceof Error ? moneyError.message : 'unknown',
            },
          });
        }
      } else if (!lifecyclePaymentIntentId) {
        moneyStatus = 'no_payment';
      }

      // Aviso a la otra parte. Se dispara desde el SERVIDOR (no desde el navegador de quien
      // cancela): si se cerrara la pestaña justo después, el aviso se perdería y la
      // contraparte se quedaría esperando un servicio que ya no existe.
      if (payload.action === 'cancel_booking' && !rpcResult.idempotent) {
        try {
          // T11 (transversal) — `createClient(url, serviceRoleKey)` sin `global: { headers }`
          // deja el cliente de `functions` sin Authorization: `functions.invoke()`, a
          // diferencia de `.rpc()`/`.from()`, no reutiliza la clave de servicio por su cuenta.
          // Sin esta cabecera explícita, la llamada fallaba con 401 en silencio (mismo
          // mecanismo que T11 en booking-payment-webhook).
          const { error: cancelEmailError } = await dbAdmin.functions.invoke('send-email-notification', {
            body: {
              type: 'booking_cancelled',
              bookingId,
              ...(rpcResult.no_agreement === true ? { data: { reason: 'No hubo acuerdo en el precio al ver el trabajo' } } : {}),
            },
            headers: { Authorization: `Bearer ${serviceRoleKey}` },
          });
          if (cancelEmailError) throw cancelEmailError;
        } catch (emailError) {
          // No bloquea la cancelación, pero queda registrado (la lección de los emails que
          // fallaban en silencio).
          await persistServerTelemetry(dbAdmin, {
            level: 'warn',
            event: 'booking.cancellation_email_failed',
            userId,
            context: { bookingId, message: emailError instanceof Error ? emailError.message : 'unknown' },
          });
        }
      }

      await persistServerTelemetry(dbAdmin, {
        level: moneyStatus === 'failed' ? 'error' : 'info',
        event: 'booking.lifecycle_resolved',
        userId,
        context: { action: payload.action, bookingId, newStatus, moneyAction, moneyStatus },
      });

      return jsonResponse({
        status: newStatus,
        bookingId,
        moneyAction,
        moneyStatus,
        penaltyApplied: rpcResult.penalty_applied === true,
      });
    }

    // ===== Resolucion de incidencias por el ADMINISTRADOR =====
    // Mismo reparto que cancel_booking / report_no_show, calcado a proposito: la RPC decide
    // (y ahi vive la guarda de admin, en SQL) y devuelve `money_action`; aqui solo se ejecuta
    // en Stripe. La RPC se invoca con la identidad del USUARIO para que `is_admin()` pueda
    // comprobar quien llama de verdad -con la clave de servicio auth.uid() seria null.
    if (payload.action === 'resolve_incident') {
      const incidentId = asString(payload.incidentId);
      const outcome = asString(payload.outcome);
      if (!incidentId || !['refund', 'no_action', 'reject'].includes(outcome)) {
        throw new BookingPaymentHttpError({
          status: 400,
          code: 'invalid_lifecycle_request',
          message: 'Falta incidentId o el desenlace no es valido.',
        });
      }

      const publicKey = String(
        Deno.env.get('SUPABASE_ANON_KEY') || Deno.env.get('SUPABASE_PUBLISHABLE_KEYS') || '',
      ).trim();
      if (!publicKey) {
        throw new Error('Falta SUPABASE_ANON_KEY para invocar la RPC con la identidad del usuario.');
      }
      const userClient = createClient(supabaseUrl, publicKey, {
        global: { headers: { Authorization: req.headers.get('Authorization') || '' } },
      });

      const { data: rpcData, error: rpcError } = await userClient.rpc('resolve_booking_incident', {
        p_incident_id: incidentId,
        p_outcome: outcome,
        p_note: asString(payload.note) || null,
      });
      if (rpcError) {
        // La RPC ya distingue "no eres admin" de "resolucion no valida"; se propaga tal cual
        // para que el panel muestre el motivo real.
        throw new BookingPaymentHttpError({
          status: 400,
          code: 'lifecycle_rpc_rejected',
          message: rpcError.message || 'No se pudo resolver la incidencia.',
        });
      }

      const rpcResult = asRecord(rpcData);
      const moneyAction = asString(rpcResult.money_action) || 'none';
      const bookingId = asString(rpcResult.bookingId);

      let moneyStatus = 'none';
      let paymentIntentId: string | null = null;
      if (moneyAction === 'refund') {
        if (!stripeSecret) {
          throw new Error('Falta STRIPE_SECRET_KEY para devolver los gastos de gestion.');
        }
        const attempt = bookingId ? await getAttemptByBookingId(dbAdmin, bookingId) : null;
        paymentIntentId = attempt?.stripe_payment_intent_id || null;

        if (!paymentIntentId) {
          moneyStatus = 'no_payment';
        } else {
          try {
            // Se consulta el estado REAL en Stripe antes de actuar: asi reintentar es seguro,
            // que es justo lo que hace posible el boton "Reintentar reembolso" del panel.
            const pi = await stripeGet({
              path: `/v1/payment_intents/${encodeURIComponent(paymentIntentId)}`,
              stripeSecret,
            });
            const piStatus = asString((pi as Record<string, unknown>).status);

            if (piStatus === 'succeeded') {
              const refundBody = new URLSearchParams();
              refundBody.append('payment_intent', paymentIntentId);
              await stripePost({
                path: '/v1/refunds',
                body: refundBody,
                stripeSecret,
                // Misma clave que cancel_booking A PROPOSITO: si esta reserva ya se reembolso
                // por una cancelacion, Stripe no paga dos veces, solo devuelve el existente.
                idempotencyKey: `garser_refund_${bookingId}`,
              });
              moneyStatus = 'refunded';
            } else if (piStatus === 'requires_capture') {
              await stripePost({
                path: `/v1/payment_intents/${encodeURIComponent(paymentIntentId)}/cancel`,
                body: new URLSearchParams(),
                stripeSecret,
              });
              moneyStatus = 'released';
            } else {
              moneyStatus = `no_refund_needed_${piStatus}`;
            }
          } catch (moneyError) {
            // La incidencia YA quedo resuelta en la BD: no se revierte por un fallo de
            // pasarela. Pero es dinero real, asi que se marca y se registra para conciliacion.
            moneyStatus = 'failed';
            logBookingPaymentError('incident_money_action', moneyError, { incidentId, bookingId });
            await persistServerTelemetry(dbAdmin, {
              level: 'error',
              event: 'booking.incident_money_action_failed',
              userId,
              context: {
                incidentId, bookingId, paymentIntentId,
                message: moneyError instanceof Error ? moneyError.message : 'unknown',
              },
            });
          }
        }
      }

      // Solo hay algo que registrar cuando hay dinero de por medio: `no_action`/`reject`
      // dejan `money_status` en NULL desde la propia RPC.
      if (moneyAction === 'refund') {
        await dbAdmin.rpc('record_incident_money_result', {
          p_incident_id: incidentId,
          p_money_status: moneyStatus,
          p_payment_intent_id: paymentIntentId,
        });
      }

      // Aviso al cliente. Se dispara desde el SERVIDOR: si el admin cierra la pestaña justo
      // despues de resolver, el aviso no puede perderse.
      if (bookingId) {
        try {
          // T11 (transversal) — mismo hueco de Authorization que las otras llamadas a
          // `functions.invoke()` de este fichero: ver el comentario en `cancel_booking` arriba.
          const { error: resolvedEmailError } = await dbAdmin.functions.invoke('send-email-notification', {
            body: { type: 'booking_incident_resolved', bookingId },
            headers: { Authorization: `Bearer ${serviceRoleKey}` },
          });
          if (resolvedEmailError) throw resolvedEmailError;
        } catch (emailError) {
          await persistServerTelemetry(dbAdmin, {
            level: 'warn',
            event: 'booking.incident_resolved_email_failed',
            userId,
            context: { incidentId, bookingId, message: emailError instanceof Error ? emailError.message : 'unknown' },
          });
        }
      }

      await persistServerTelemetry(dbAdmin, {
        level: moneyStatus === 'failed' ? 'error' : 'info',
        event: 'booking.incident_resolved',
        userId,
        context: { incidentId, bookingId, outcome, moneyAction, moneyStatus },
      });

      return jsonResponse({
        incidentId,
        bookingId,
        status: asString(rpcResult.status),
        moneyAction,
        moneyStatus,
      });
    }

    if (payload.action === 'finalize_price_change_payment') {
      if (!stripeSecret) {
        throw new Error('Falta STRIPE_SECRET_KEY para finalizar el pago.');
      }
      const bookingId = asString(payload.bookingId);
      if (!bookingId) {
        throw new BookingPaymentHttpError({
          status: 400,
          code: 'invalid_finalize_request',
          message: 'Falta bookingId.',
        });
      }

      // Aquí el actor es el CLIENTE: es quien acepta o rechaza la propuesta de precio.
      const { data: priceChangeBookingData } = await dbAdmin
        .from('bookings')
        .select('id, client_id, status, price_change_status')
        .eq('id', bookingId)
        .maybeSingle();
      const priceChangeBooking = priceChangeBookingData as
        | { id: string; client_id: string | null; status: string; price_change_status: string | null }
        | null;
      if (!priceChangeBooking) {
        throw new BookingPaymentHttpError({ status: 404, code: 'booking_not_found', message: 'Reserva no encontrada.' });
      }
      if (String(priceChangeBooking.client_id || '') !== user.id) {
        throw new BookingPaymentHttpError({ status: 403, code: 'not_booking_client', message: 'No eres el cliente de esta reserva.' });
      }

      // La decisión se DERIVA del estado ya persistido, no de un parámetro del cliente: la
      // transición la hizo respond_booking_price_change y es la única prueba válida.
      const changeStatus = String(priceChangeBooking.price_change_status || '');
      if (changeStatus !== 'accepted' && changeStatus !== 'rejected') {
        throw new BookingPaymentHttpError({
          status: 409,
          code: 'price_change_unresolved',
          message: 'El cambio de precio todavía no está resuelto.',
        });
      }

      const priceChangeAttempt = await getAttemptByBookingId(dbAdmin, bookingId);
      const priceChangeIntentId = priceChangeAttempt?.stripe_payment_intent_id || null;
      contextAttemptId = priceChangeAttempt?.id || '';
      if (!priceChangeIntentId) {
        return jsonResponse({ status: 'no_payment', bookingId });
      }

      const priceChangeIntent = await stripeGet({
        path: `/v1/payment_intents/${encodeURIComponent(priceChangeIntentId)}`,
        stripeSecret,
      });
      const priceChangeIntentStatus = asString((priceChangeIntent as Record<string, unknown>).status);

      let priceChangeResult = 'noop';
      // Al llegar (reserva ya confirmada) rechazar NO cancela la reserva: los gastos siguen debiéndose y
      // liberar aquí una autorización aún sin capturar los perdería.
      if (changeStatus === 'accepted' || priceChangeBooking.status === 'confirmed') {
        // Aceptar un cambio de precio confirma la reserva (status='confirmed'), así que es
        // el momento de capturar los gastos de gestión. Sin esto la autorización caducaba a
        // los 7 días y GarSer no cobraba nunca esa reserva.
        if (priceChangeBooking.status === 'confirmed' && priceChangeIntentStatus === 'requires_capture') {
          await stripePost({
            path: `/v1/payment_intents/${encodeURIComponent(priceChangeIntentId)}/capture`,
            body: new URLSearchParams(),
            stripeSecret,
          });
          priceChangeResult = 'captured';
        } else if (priceChangeIntentStatus === 'succeeded') {
          priceChangeResult = 'already_captured';
        } else {
          priceChangeResult = 'not_capturable';
        }
      } else {
        // Rechazar cancela la reserva: hay que liberar la autorización retenida al cliente.
        if (
          priceChangeIntentStatus === 'requires_capture' ||
          priceChangeIntentStatus === 'requires_payment_method' ||
          priceChangeIntentStatus === 'requires_confirmation'
        ) {
          try {
            await stripePost({
              path: `/v1/payment_intents/${encodeURIComponent(priceChangeIntentId)}/cancel`,
              body: new URLSearchParams(),
              stripeSecret,
            });
          } catch {
            // Si Stripe ya lo finalizó, seguimos: la autorización caduca sola a los 7 días.
          }
          priceChangeResult = 'released';
        } else if (priceChangeIntentStatus === 'canceled') {
          priceChangeResult = 'already_released';
        } else {
          priceChangeResult = 'not_releasable';
        }
      }

      await persistServerTelemetry(dbAdmin, {
        level: 'info',
        event: 'booking.price_change_payment_finalized',
        userId,
        context: {
          action: payload.action,
          bookingId,
          priceChangeStatus: changeStatus,
          piStatus: priceChangeIntentStatus,
          resultStatus: priceChangeResult,
        },
      });
      return jsonResponse({ status: priceChangeResult, bookingId, decision: changeStatus });
    }

    const stripePublishableKey = resolveStripePublishableKey();

    if (payload.action === 'sync_payment_state') {
      if (!stripeSecret) {
        throw new Error('Falta STRIPE_SECRET_KEY para sincronizar el pago.');
      }

      const attemptId = asString(payload.attemptId);
      if (!attemptId) {
        throw new BookingPaymentHttpError({
          status: 400,
          code: 'missing_attempt_id',
          message: 'Falta attemptId.',
        });
      }

      const attempt = await getOwnedAttemptRow(dbAdmin, { userId: user.id, attemptId });
      if (!attempt) {
        throw new BookingPaymentHttpError({
          status: 404,
          code: 'attempt_not_found',
          message: 'Intento de pago no encontrado.',
        });
      }

      contextAttemptId = attempt.id;
      contextQuoteId = attempt.quote_id;
      contextProviderId = attempt.gardener_id;
      contextServiceId = attempt.service_id;

      if (!isInFlightPaymentAttemptStatus(attempt.status)) {
        // El intento ya se cerró (p. ej. caducó) pero el cliente pudo pagar después en la hoja que
        // tenía abierta: si Stripe tiene una autorización sin reserva, se anula ahora.
        // (releaseOrphanAuthorization vuelve a leer el intento y no toca nada si tiene reserva.)
        if (attempt.status !== 'booking_created') {
          await settleOrphanAuthorization(dbAdmin, attempt.id, stripeSecret, 'booking-payment:sync_payment_state');
        }
        return jsonResponse({ attempt: await getAttemptSummary(dbAdmin, attempt.id) });
      }

      const result = await syncAttemptWithStripePaymentIntent(
        dbAdmin,
        attempt,
        stripeSecret,
        'booking-payment:sync_payment_state',
        stripePublishableKey,
      );
      await persistServerTelemetry(dbAdmin, {
        level: 'info',
        event: 'booking.payment_state_synced',
        userId,
        context: {
          action: payload.action,
          attemptId: result.attempt.attemptId,
          quoteId: result.attempt.quoteId,
          paymentStatus: result.attempt.status,
          bookingId: result.attempt.bookingId ?? null,
        },
      });
      return jsonResponse({ attempt: result.attempt });
    }

    if (payload.action !== 'prepare_payment') {
      throw new BookingPaymentHttpError({
        status: 400,
        code: 'unsupported_action',
        message: 'Accion no soportada.',
      });
    }

    if (!stripeSecret) {
      throw new Error('Falta STRIPE_SECRET_KEY para preparar el pago.');
    }

    const requestedAttemptId = asString(payload.attemptId);
    const quoteId = asString(payload.quoteId);
    let attempt: AttemptRow | null = null;
    let revalidatedQuoteId = quoteId;

    if (requestedAttemptId) {
      attempt = await getOwnedAttemptRow(dbAdmin, { userId: user.id, attemptId: requestedAttemptId });
      if (!attempt) {
        throw new BookingPaymentHttpError({
          status: 404,
          code: 'attempt_not_found',
          message: 'Intento de pago no encontrado.',
        });
      }
      revalidatedQuoteId = attempt.quote_id;
    } else {
      if (!quoteId) {
        throw new BookingPaymentHttpError({
          status: 400,
          code: 'missing_quote_id',
          message: 'Falta quoteId.',
        });
      }
      contextQuoteId = quoteId;

      // Si este presupuesto ya acabó en una reserva (pago confirmado, o confirmada al momento por
      // ir sin gastos de gestión), se devuelve esa reserva. Revalidar el hueco aquí lo daría por
      // ocupado… por la propia reserva, y un segundo envío respondería «la franja ya no está
      // disponible». Solo se miran los intentos de este mismo cliente.
      const alreadyBooked = await getOwnedAttemptRow(dbAdmin, { userId: user.id, quoteId });
      if (alreadyBooked?.status === 'booking_created') {
        return jsonResponse({ attempt: await getAttemptSummary(dbAdmin, alreadyBooked.id) });
      }

      await revalidateQuoteBeforePayment(dbAdmin, {
        quoteId,
        userId: user.id,
      });

      const prepareResult = await dbAdmin.rpc('prepare_booking_payment_attempt_for_client', {
        p_quote_id: quoteId,
        p_client_id: user.id,
        p_hold_ttl_minutes: BOOKING_PAYMENT_HOLD_MINUTES,
      });

      if (prepareResult.error || !prepareResult.data?.attemptId) {
        throw classifyBookingPaymentError(
          prepareResult.error || new Error('No se pudo preparar el intento de pago.'),
          422,
        );
      }

      attempt = await getAttemptRow(dbAdmin, String(prepareResult.data.attemptId));
      if (!attempt) {
        throw new BookingPaymentHttpError({
          status: 404,
          code: 'attempt_not_found',
          message: 'No se pudo recuperar el intento de pago preparado.',
        });
      }
    }

    contextAttemptId = attempt.id;
    contextQuoteId = attempt.quote_id;
    contextProviderId = attempt.gardener_id;
    contextServiceId = attempt.service_id;

    try {
      await revalidateQuoteBeforePayment(dbAdmin, {
        quoteId: revalidatedQuoteId || attempt.quote_id,
        userId: user.id,
      });
    } catch (error) {
      const classified = classifyBookingPaymentError(error, 422);
      if (isInFlightPaymentAttemptStatus(attempt.status)) {
        await releaseAttempt(dbAdmin, {
          attemptId: attempt.id,
          nextStatus: 'reconciliation_required',
          reason: classified.code,
          paymentIntentId: attempt.stripe_payment_intent_id || null,
          gatewayPayload: {
            revalidatedFrom: 'booking-payment:prepare_payment',
            revalidationCode: classified.code,
            revalidationMessage: classified.message,
          },
          stripeSecret,
          source: 'booking-payment:prepare_payment',
        });
      }
      throw classified;
    }

    if (isExpired(attempt.payment_expires_at) && isInFlightPaymentAttemptStatus(attempt.status)) {
      const summary = await releaseAttempt(dbAdmin, {
        attemptId: attempt.id,
        nextStatus: 'expired',
        reason: 'payment_expired_before_prepare',
        paymentIntentId: attempt.stripe_payment_intent_id || null,
        gatewayPayload: { expiredFrom: 'booking-payment:prepare_payment' },
        stripeSecret,
        source: 'booking-payment:prepare_payment',
      });
      return jsonResponse({ attempt: summary });
    }

    if (attempt.status === 'booking_created' || attempt.status === 'reconciliation_required') {
      return jsonResponse({ attempt: await getAttemptSummary(dbAdmin, attempt.id) });
    }

    // Lanzamiento (2026-10): sin gastos de gestión no hay nada que cobrar. La reserva se crea ya,
    // sin PaymentIntent; la web recibe `booking_created` sin clientSecret (como cuando el webhook se
    // adelanta). La base de datos solo deja preparar un intento de 0 € si el presupuesto firmado
    // lleva una exención válida.
    if (!attemptRequiresStripePayment(attempt.payable_now_amount_cents)) {
      const summary = await confirmAttemptWithoutPayment(dbAdmin, attempt, serviceRoleKey);
      await persistServerTelemetry(dbAdmin, {
        level: 'info',
        event: 'booking.confirmed_without_payment',
        userId,
        context: {
          attemptId: attempt.id,
          quoteId: attempt.quote_id,
          providerId: attempt.gardener_id,
          serviceId: attempt.service_id,
          status: summary?.status || null,
          bookingId: summary?.bookingId || null,
        },
      });
      return jsonResponse({ attempt: summary });
    }

    const result = attempt.stripe_payment_intent_id
      ? await syncAttemptWithStripePaymentIntent(
          dbAdmin,
          attempt,
          stripeSecret,
          'booking-payment:prepare_payment',
          stripePublishableKey,
        )
      : await createPaymentIntentForAttempt(dbAdmin, attempt, stripeSecret, user.email, stripePublishableKey);

    await persistServerTelemetry(dbAdmin, {
      level: 'info',
      event: 'booking.payment_prepared',
      userId,
      context: {
        action: payload.action,
        attemptId: result.attempt.attemptId,
        quoteId: result.attempt.quoteId,
        providerId: attempt.gardener_id,
        serviceId: attempt.service_id,
        paymentStatus: result.attempt.status,
        paymentIntentId: result.attempt.paymentIntentId || null,
      },
    });

    return jsonResponse({
      attempt: result.attempt,
      clientSecret: result.clientSecret,
      publishableKey: result.publishableKey,
    });
  } catch (error) {
    const httpError = classifyBookingPaymentError(error);
    const errorDiagnostics = extractBookingPaymentErrorDiagnostics(error);
    const telemetryEvent = resolveBookingPaymentFailureEvent(
      payload?.action,
      Boolean(contextQuoteId || contextAttemptId),
    );
    if (dbAdmin) {
      await persistServerTelemetry(dbAdmin, {
        level: httpError.status >= 500 ? 'error' : 'warn',
        event: telemetryEvent,
        userId,
        context: {
          action: payload?.action || 'unknown',
          attemptId: contextAttemptId || asString(payload?.attemptId) || null,
          quoteId: contextQuoteId || asString(payload?.quoteId) || null,
          providerId: contextProviderId || null,
          serviceId: contextServiceId || null,
          reason: httpError.code,
          errorCode: httpError.code,
          httpStatus: httpError.status,
          message: httpError.message,
          upstreamCode: errorDiagnostics.upstreamCode || null,
          upstreamStatus: errorDiagnostics.upstreamStatus || null,
          upstreamMessage: errorDiagnostics.upstreamMessage || null,
          upstreamDetails: errorDiagnostics.upstreamDetailsSummary || null,
          upstreamHint: errorDiagnostics.upstreamHint || null,
        },
      });
    }
    logBookingPaymentError('request_failed', error, {
      method: req.method,
      action: payload?.action || 'unknown',
      attemptId: contextAttemptId || asString(payload?.attemptId) || null,
      quoteId: contextQuoteId || asString(payload?.quoteId) || null,
      code: httpError.code,
      status: httpError.status,
    });
    return jsonResponse({ error: httpError.message, code: httpError.code }, httpError.status);
  }
});
