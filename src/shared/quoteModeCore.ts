/**
 * Servicios por presupuesto (modo provisional): la tarifa provisional del profesional, la cuenta de
 * horas × precio + restos y el presupuesto congelado con el que se reserva.
 *
 * Lo comparten la web (para enseñar el precio mientras el profesional escribe las horas) y el servidor
 * (booking-authority y booking-payment), que es el único que decide lo que se guarda y se cobra. Solo
 * importa módulos con extensión .ts: lo cargan también las edge functions de Deno.
 */
import {
  buildDefaultQuoteMetadata,
  buildQuoteEconomics,
  type BookingMultiServiceQuoteResult,
  type BookingQuoteLine,
  type BookingQuoteServiceItem,
} from './bookingQuoteCore.ts';

export type BookingMode = 'instant' | 'quote';

/** `services.quote_options`: qué necesita el servicio en este modo. */
export interface QuoteOptions {
  requires_license?: boolean;
  waste_removal?: boolean;
}

export interface QuoteModeService {
  booking_mode?: BookingMode | string | null;
  quote_options?: QuoteOptions | null;
}

export const isQuoteMode = (service?: QuoteModeService | null): boolean => service?.booking_mode === 'quote';
/** ¿Está preparado para funcionar por presupuesto? (solo entonces el admin ve el interruptor). */
export const supportsQuoteMode = (service?: QuoteModeService | null): boolean =>
  Object.keys(service?.quote_options || {}).length > 0;

/** `gardener_service_prices.quote_config`. */
export interface QuoteConfig {
  hourly_rate: number;
  /** % que se suma si el cliente pide que se lleven los restos (solo servicios con restos). */
  waste_percent?: number;
}

/** Lo que hay en el formulario mientras se escribe. */
export interface QuoteConfigDraft {
  hourly_rate: number | null;
  waste_percent: number | null;
}

// Los mismos límites que public.quote_config_is_valid (migración 20261222120000).
export const QUOTE_RATE_MIN = 1;
export const QUOTE_RATE_MAX = 500;
export const QUOTE_WASTE_MAX = 200;
export const QUOTE_HOURS_MAX = 250;
export const QUOTE_PRICE_MAX = 50_000;
export const QUOTE_PHOTOS_MIN = 2;
export const QUOTE_PHOTOS_MAX = 8;
export const QUOTE_NOTE_MAX = 1000;
export const QUOTE_RESPONSE_HOURS = 24;
export const QUOTE_VALID_DAYS = 7;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const cents = (value: number) => Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;

/** La tarifa provisional guardada, o null si no la hay o no vale. */
export function readQuoteConfig(raw: unknown): QuoteConfig | null {
  if (!isRecord(raw)) return null;
  const rate = raw.hourly_rate;
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate < QUOTE_RATE_MIN || rate > QUOTE_RATE_MAX) return null;
  const waste = raw.waste_percent;
  if (waste === undefined || waste === null) return { hourly_rate: rate };
  if (typeof waste !== 'number' || !Number.isFinite(waste) || waste < 0 || waste > QUOTE_WASTE_MAX) return null;
  return { hourly_rate: rate, waste_percent: waste };
}

/** Del formulario a lo que se guarda; `errors` dice qué casillas faltan. */
export function quoteConfigFromDraft(draft: QuoteConfigDraft, withWaste: boolean): { config: QuoteConfig | null; errors: Array<'hourly_rate' | 'waste_percent'> } {
  const errors: Array<'hourly_rate' | 'waste_percent'> = [];
  if (draft.hourly_rate === null || draft.hourly_rate < QUOTE_RATE_MIN || draft.hourly_rate > QUOTE_RATE_MAX) errors.push('hourly_rate');
  if (withWaste && (draft.waste_percent === null || draft.waste_percent < 0 || draft.waste_percent > QUOTE_WASTE_MAX)) errors.push('waste_percent');
  if (errors.length > 0) return { config: null, errors };
  return {
    config: { hourly_rate: cents(draft.hourly_rate as number), ...(withWaste ? { waste_percent: cents(draft.waste_percent as number) } : {}) },
    errors,
  };
}

/** ¿Puede ofrecer el servicio con esta tarifa? Con restos, el porcentaje también tiene que estar puesto. */
export const isQuoteConfigReady = (raw: unknown, options?: QuoteOptions | null): boolean => {
  const config = readQuoteConfig(raw);
  return Boolean(config) && (!options?.waste_removal || config?.waste_percent !== undefined);
};

/** Horas enteras: la agenda va por horas. */
export const isQuoteHoursValid = (hours: unknown): hours is number =>
  typeof hours === 'number' && Number.isInteger(hours) && hours >= 1 && hours <= QUOTE_HOURS_MAX;

export interface QuotePriceParts {
  labour: number;
  waste: number;
  /** Redondeado al euro hacia arriba, como el resto de servicios. */
  total: number;
}

export function calculateQuotePrice(params: { hours: number; config: QuoteConfig; wasteRemoval: boolean }): QuotePriceParts {
  const labour = cents(params.hours * params.config.hourly_rate);
  const waste = params.wasteRemoval ? cents(labour * ((params.config.waste_percent ?? 0) / 100)) : 0;
  return { labour, waste, total: Math.ceil(cents(labour + waste)) };
}

const hoursLabel = (hours: number) => `${hours} ${hours === 1 ? 'hora' : 'horas'}`;

/**
 * Un servicio presupuestado por una persona. Con el precio calculado se desglosan trabajo y restos; si el
 * profesional escribe otro precio, el cliente ve solo el final (nunca el que salía antes).
 */
export function buildQuotedItem(params: {
  serviceId: string;
  serviceName: string;
  hours: number;
  config: QuoteConfig;
  wasteRemoval: boolean;
  requiresLicense: boolean;
  /** El precio escrito a mano; null = el calculado. */
  customPrice?: number | null;
}): BookingQuoteServiceItem {
  const parts = calculateQuotePrice(params);
  const custom = params.customPrice ?? null;
  const total = custom === null ? parts.total : cents(custom);
  let breakdown: BookingQuoteLine[];
  if (total === parts.total && parts.waste > 0) {
    // Las líneas suman el total: el redondeo al euro va en la del trabajo.
    breakdown = [
      { desc: `${params.serviceName} (${hoursLabel(params.hours)})`, price: cents(total - parts.waste) },
      { desc: 'Retirada de restos', price: parts.waste },
    ];
  } else {
    breakdown = [{
      desc: `${params.serviceName} (${hoursLabel(params.hours)}${params.wasteRemoval ? ', con retirada de restos' : ''})`,
      price: total,
    }];
  }
  return {
    serviceId: params.serviceId,
    totalPrice: total,
    estimatedHours: params.hours,
    breakdown,
    requiresLicense: params.requiresLicense,
  };
}

/** `quote_requests.frozen_quote`. */
export interface FrozenQuote {
  totalPrice: number;
  estimatedHours: number;
  breakdown: BookingQuoteLine[];
  items: Array<BookingQuoteServiceItem & { serviceName?: string }>;
}

/** Une los servicios (los de la persona y los del motor) en el presupuesto que se congela. */
export function buildFrozenQuote(items: Array<BookingQuoteServiceItem & { serviceName: string; mode: BookingMode }>): FrozenQuote {
  const several = items.length > 1;
  return {
    totalPrice: cents(items.reduce((sum, item) => sum + cents(item.totalPrice), 0)),
    estimatedHours: cents(items.reduce((sum, item) => sum + item.estimatedHours, 0)),
    breakdown: items.flatMap((item) => {
      // El motor puede dar un precio sin líneas (o que no lo suman, con un mínimo): entonces va en una sola,
      // para que el desglose siempre cuadre con el total.
      const sum = cents(item.breakdown.reduce((total, line) => total + Number(line.price || 0), 0));
      if (sum !== cents(item.totalPrice)) return [{ desc: item.serviceName, price: cents(item.totalPrice) }];
      return item.breakdown.map((line) => ({
        ...line,
        desc: several && item.mode === 'instant' ? `${item.serviceName}: ${line.desc}` : line.desc,
      }));
    }),
    items: items.map(({ mode: _mode, ...item }) => item),
  };
}

export function readFrozenQuote(raw: unknown): FrozenQuote | null {
  if (!isRecord(raw) || !Array.isArray(raw.items) || raw.items.length === 0 || !Array.isArray(raw.breakdown)) return null;
  const totalPrice = Number(raw.totalPrice);
  const estimatedHours = Number(raw.estimatedHours);
  if (!(totalPrice > 0) || !(estimatedHours > 0)) return null;
  return { totalPrice, estimatedHours, breakdown: raw.breakdown as BookingQuoteLine[], items: raw.items as FrozenQuote['items'] };
}

/** El presupuesto congelado con la forma que esperan el calendario, la firma y el pago (sin comisión). */
export function fixedQuoteFromFrozen(frozen: FrozenQuote): BookingMultiServiceQuoteResult {
  return {
    totalPrice: frozen.totalPrice,
    estimatedHours: frozen.estimatedHours,
    breakdown: frozen.breakdown,
    warnings: [],
    metadata: buildDefaultQuoteMetadata(),
    economics: buildQuoteEconomics(frozen.totalPrice, frozen.breakdown),
    eligibility: { isEligible: true },
    items: frozen.items,
  };
}

// ── Estados y textos ─────────────────────────────────────────────────────────────────────────────
export type QuoteRequestStatus =
  | 'sent' | 'quoted' | 'booked' | 'rejected' | 'expired' | 'declined' | 'quote_expired' | 'withdrawn';

export const isOpenQuoteRequest = (status: QuoteRequestStatus) => status === 'sent' || status === 'quoted';

export const QUOTE_REJECT_REASONS = ['not_my_work', 'photos_unclear', 'too_far', 'no_availability', 'other'] as const;
export type QuoteRejectReason = (typeof QUOTE_REJECT_REASONS)[number];

/** Cómo lo elige el profesional. */
export const QUOTE_REJECT_REASON_OPTION: Record<QuoteRejectReason, string> = {
  not_my_work: 'No hago este tipo de trabajo',
  photos_unclear: 'No se ve bien en las fotos',
  too_far: 'Me queda lejos',
  no_availability: 'No tengo hueco',
  other: 'Otro motivo',
};

/** Cómo lo lee el cliente (también en los avisos). */
export const quoteCloseReasonForClient = (reason?: string | null, message?: string | null): string => {
  const text = String(message || '').trim();
  const base: Record<string, string> = {
    not_my_work: 'No hace este tipo de trabajo.',
    photos_unclear: 'Con estas fotos no puede calcular el trabajo.',
    too_far: 'Tu jardín le queda lejos.',
    no_availability: 'Ahora mismo no tiene hueco.',
    provider_unavailable: 'Este profesional ya no acepta reservas.',
  };
  const lead = reason ? base[reason] : undefined;
  return [lead, text].filter(Boolean).join(' ') || 'No puede hacer este trabajo.';
};
