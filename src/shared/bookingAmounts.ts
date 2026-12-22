/**
 * SSOT de los importes de una reserva, de cara a CLIENTE y a JARDINERO.
 *
 * Existe porque el mismo dinero se contaba de tres formas distintas segun la pantalla:
 * el checkout mostraba servicio + comision, el email y las tarjetas mostraban solo el
 * servicio, y ambos lo llamaban "Total". Un cliente que pagaba 19,75 € online y luego leia
 * "Total 158 €" no podia saber si al profesional le debia 158 o 138,25.
 *
 * Reglas del negocio que codifica este modulo:
 *   servicePrice   = bookings.total_price   → lo cobra el jardinero INTEGRO, en mano
 *   managementFee  = bookings.management_fee → lo cobra GarSer online (Stripe)
 *   clientTotal    = servicePrice + managementFee → desembolso total del cliente
 *
 * La comision NO es derivable de servicePrice: `respond_booking_price_change` puede mutar
 * `total_price` despues de que la comision ya se haya cobrado, y en ese caso no se recobra.
 * Por eso `management_fee` es una columna persistida y este modulo nunca calcula la comision
 * de una reserva ya creada. Ver `getQuoteAmounts` para la fase pre-reserva.
 *
 * Tampoco decide cuanto se cobra: el porcentaje ya no es una constante del codigo sino una de las
 * cinco reglas que configura el administrador (`commission_settings`), y quien aplica la regla y
 * hace la cuenta en centimos es SQL (`apply_commission_to_economics`). Aqui solo se LEEN importes.
 *
 * IMPORTANTE: este fichero NO debe importar nada. Lo consumen tanto React como las edge
 * functions de Deno (que lo cargan por ruta relativa); cualquier import arrastraria el
 * motor de precios entero (~60 KB) al bundle de las funciones de email.
 */

/**
 * Estado del cargo de gastos de gestion. El cobro de Stripe es una autorizacion con captura
 * diferida (`capture_method: 'manual'`): se retiene al reservar y solo se captura cuando el
 * profesional acepta. Se deriva del estado de la reserva porque la captura ocurre en la misma
 * transicion que lo pone en `confirmed`.
 */
/**
 * held: retenidos (pendiente de que el profesional acepte) · charged: cobrados · void: cancelada o
 * rechazada · released: la solicitud caducó sin respuesta y la retención se anuló (QA-161) ·
 * refunded: el profesional no se presentó y se devuelven (report_booking_no_show → refund) ·
 * kept: el cliente no estaba; los gastos no se devuelven (report_booking_no_show → none).
 */
export type BookingFeeState = 'held' | 'charged' | 'void' | 'released' | 'refunded' | 'kept';

/**
 * Por qué una reserva va SIN gastos de gestión. Lo decide el servidor al firmar el presupuesto
 * (`apply_commission_to_economics` en SQL, cuando la regla que toca está configurada al 0 %) y queda
 * en la economía firmada (`feeWaiver.reason`) y en la reserva (`management_fee_source = 'waived_<motivo>'`).
 * `zero_commission` es una regla al 0 % que no es de enlace, de cliente que repite ni de plan.
 * La lista es la misma que `public.fee_waiver_reasons()` en SQL.
 */
export const MANAGEMENT_FEE_WAIVER_REASONS = [
  'provider_link',
  'returning_client',
  'maintenance_plan',
  'zero_commission',
] as const;
export type ManagementFeeWaiverReason = (typeof MANAGEMENT_FEE_WAIVER_REASONS)[number];

export const isManagementFeeWaiverReason = (value: unknown): value is ManagementFeeWaiverReason =>
  typeof value === 'string' && (MANAGEMENT_FEE_WAIVER_REASONS as readonly string[]).includes(value);

/** Procedencia del importe de comision, para poder degradar honestamente en filas antiguas. */
export type BookingFeeSource =
  | 'payment_attempt'
  | 'pricing_context_cents'
  | 'quote_snapshot_payable_now'
  | 'quote_snapshot_management_fee'
  | 'unknown'
  | `waived_${ManagementFeeWaiverReason}`;

/** El motivo de la exención a partir de `management_fee_source`, o null si la reserva no va exenta. */
export function feeWaiverReasonFromSource(source?: string | null): ManagementFeeWaiverReason | null {
  const value = String(source || '');
  if (!value.startsWith('waived_')) return null;
  const reason = value.slice('waived_'.length);
  return isManagementFeeWaiverReason(reason) ? reason : null;
}

export interface BookingAmounts {
  /** Precio del servicio. Lo cobra el jardinero integro. */
  servicePrice: number;
  /** Gastos de gestion cobrados por GarSer al cliente. */
  managementFee: number;
  /** Desembolso total del cliente: servicio + gastos de gestion. */
  clientTotal: number;
  /** Lo que el cliente todavia debe al profesional (siempre el precio del servicio). */
  pendingToGardener: number;
  /** Lo que el jardinero recibe. GarSer no le descuenta nada. */
  gardenerReceives: number;
  /**
   * `false` cuando no consta una comision fiable (reservas anteriores a la columna).
   * La UI debe ocultar el total del cliente y la linea de comision en ese caso, en vez de
   * inventar un importe que el cliente nunca pago.
   */
  feeIsKnown: boolean;
  feeState: BookingFeeState;
  /**
   * Lanzamiento: la reserva va SIN gastos de gestión (cliente del enlace, cliente que repite o
   * visita de un plan). En ese caso `feeIsKnown` es false y `managementFee` 0, igual que si no
   * constara comisión, para que ninguna pantalla pinte «0,00 € de gastos de gestión»; las que
   * quieran decirlo usan este campo y `feeWaiverReason`.
   */
  feeWaived: boolean;
  feeWaiverReason: ManagementFeeWaiverReason | null;
}

/** Fila de `bookings` tal y como la devuelve PostgREST (numeric puede llegar como string). */
export interface BookingAmountsRow {
  total_price?: number | string | null;
  management_fee?: number | string | null;
  management_fee_source?: string | null;
  status?: string | null;
}

const roundCurrency = (value: number): number =>
  Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;

/** Parseo tolerante: PostgREST puede devolver `numeric` como number o como string. */
const toAmount = (value: unknown): number => {
  if (value === null || value === undefined || value === '') return 0;
  const parsed = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return roundCurrency(parsed);
};

const resolveFeeState = (status?: string | null): BookingFeeState => {
  const normalized = String(status || '').toLowerCase();
  if (normalized === 'cancelled' || normalized === 'canceled' || normalized === 'rejected') {
    return 'void';
  }
  if (normalized === 'pending') return 'held';
  // Caducada sin respuesta del profesional: el reloj anula la retención (nunca se capturó).
  if (normalized === 'expired') return 'released';
  if (normalized === 'no_show_gardener') return 'refunded';
  if (normalized === 'no_show_client') return 'kept';
  return 'charged';
};

/**
 * Importes de una RESERVA YA CREADA. La comision se lee de la columna, nunca se recalcula.
 */
export function getBookingAmounts(row: BookingAmountsRow | null | undefined): BookingAmounts {
  const servicePrice = toAmount(row?.total_price);
  const managementFee = toAmount(row?.management_fee);
  const sourceIsReliable = String(row?.management_fee_source || 'unknown') !== 'unknown';
  const feeWaiverReason = feeWaiverReasonFromSource(row?.management_fee_source);
  const feeIsKnown = sourceIsReliable && !feeWaiverReason && managementFee > 0;

  return {
    servicePrice,
    managementFee: feeIsKnown ? managementFee : 0,
    clientTotal: feeIsKnown ? roundCurrency(servicePrice + managementFee) : servicePrice,
    pendingToGardener: servicePrice,
    gardenerReceives: servicePrice,
    feeIsKnown,
    feeState: resolveFeeState(row?.status),
    feeWaived: feeWaiverReason !== null,
    feeWaiverReason,
  };
}

/**
 * Importes de una COTIZACION todavia sin reserva (checkout). Misma forma de salida que
 * `getBookingAmounts` para que el checkout, la tarjeta y el email no puedan divergir.
 */
export function getQuoteAmounts(
  economics:
    | { serviceGrossTotal: number; managementFee: number; feeWaiver?: { reason?: unknown } | null }
    | null
    | undefined,
): BookingAmounts | null {
  if (!economics) return null;
  const servicePrice = toAmount(economics.serviceGrossTotal);
  const waiverReason = economics.feeWaiver?.reason;
  const feeWaiverReason = isManagementFeeWaiverReason(waiverReason) ? waiverReason : null;
  const managementFee = feeWaiverReason ? 0 : toAmount(economics.managementFee);

  return {
    servicePrice,
    managementFee,
    clientTotal: roundCurrency(servicePrice + managementFee),
    pendingToGardener: servicePrice,
    gardenerReceives: servicePrice,
    feeIsKnown: managementFee > 0,
    // Antes de reservar el cargo todavia no existe: se retendra al confirmar el pago.
    feeState: 'held',
    feeWaived: feeWaiverReason !== null,
    feeWaiverReason,
  };
}

/**
 * Unico formateador de euros del proyecto: `1234,50 €`, `12.345,60 €`.
 *
 * Deliberadamente NO usa `Intl.NumberFormat`. El mismo importe se imprime en el navegador,
 * en las edge functions de Deno y en PL/pgSQL (mensajes de chat), y la salida de `Intl`
 * depende de la build de ICU del entorno: un runtime con small-icu cae a en-US y escribiria
 * `€1,234.50`. Aqui la salida es identica en los tres sitios, por construccion.
 *
 * Sigue la norma española: el separador de millares solo aparece a partir de cinco cifras
 * enteras (1234 va sin punto; 12.345 lo lleva). Usa espacio normal, no NBSP, para que el
 * importe sobreviva al text/plain de los emails y al copiar y pegar.
 */
export function formatEuro(value: number | string | null | undefined): string {
  const [integerPart, decimalPart] = toAmount(value).toFixed(2).split('.');
  const grouped =
    integerPart.length > 4
      ? integerPart.replace(/\B(?=(\d{3})+(?!\d))/g, '.')
      : integerPart;
  return `${grouped},${decimalPart} €`;
}

/* ------------------------------------------------------------------------------------- *
 * Vocabulario canonico. Todas las superficies (web, emails, chat) usan estas etiquetas:
 * si una pantalla inventa un sinonimo, vuelve la ambiguedad que este modulo elimina.
 * ------------------------------------------------------------------------------------- */

export const BOOKING_AMOUNT_LABELS = {
  clientTotal: 'Total de la reserva',
  pendingToGardener: 'Pendiente de pagar al profesional',
  // QA-067 / QA-118: el pago al profesional es fuera de GarSer y no consta: no se afirma «pagado».
  serviceToGardener: 'Precio del servicio (al profesional)',
  managementFee: 'Gastos de gestión',
  servicePrice: 'Precio del servicio',
  gardenerReceives: 'Cobrarás',
  managementFeeWaived: 'Sin gastos de gestión',
} as const;

/**
 * Por qué no hay gastos de gestión, dicho al CLIENTE. `providerName` es opcional: sin él la frase
 * sigue siendo correcta.
 */
export function feeWaiverReasonText(
  reason: ManagementFeeWaiverReason | null | undefined,
  providerName?: string | null,
  options: { firstRateInUse?: boolean } = {},
): string {
  const who = String(providerName || '').trim();
  // QA-100 (R3-1.4, OBS-05): la tarifa de «siguientes» puede tocar porque hay OTRA reserva en curso
  // con ese profesional, no porque ya haya trabajado con él. Entonces no se dice que ya trabajó.
  if (reason === 'returning_client' && options.firstRateInUse) {
    return who ? `Esta reserva con ${who} no lleva gastos de gestión.` : 'Esta reserva no lleva gastos de gestión.';
  }
  switch (reason) {
    case 'provider_link':
      return who
        ? `Reservas con ${who} desde su enlace: sin gastos de gestión.`
        : 'Reservas desde el enlace de tu profesional: sin gastos de gestión.';
    case 'returning_client':
      return who
        ? `Ya has trabajado con ${who}: sin gastos de gestión.`
        : 'Ya has trabajado con este profesional: sin gastos de gestión.';
    case 'maintenance_plan':
      return 'Visita de tu plan de mantenimiento: sin gastos de gestión.';
    case 'zero_commission':
      return 'Esta reserva va sin gastos de gestión.';
    default:
      return '';
  }
}

/**
 * Nota que acompaña a las cifras del cliente. Explica donde fueron los gastos de gestion,
 * que es exactamente la duda que genera el desglose sin contexto.
 */
export function clientAmountsNote(amounts: BookingAmounts, options: { completed?: boolean } = {}): string {
  if (amounts.feeState === 'released') {
    return amounts.feeIsKnown
      ? `La solicitud caducó sin respuesta del profesional. Los ${formatEuro(amounts.managementFee)} de gastos de gestión no se llegaron a cobrar: la retención de tu tarjeta se anuló.`
      : 'La solicitud caducó sin respuesta del profesional.';
  }
  if (amounts.feeState === 'refunded') {
    return amounts.feeIsKnown
      ? `El profesional no se presentó. Los ${formatEuro(amounts.managementFee)} de gastos de gestión se te devuelven.`
      : 'El profesional no se presentó.';
  }
  if (amounts.feeState === 'kept') {
    return amounts.feeIsKnown
      ? `No estabas cuando llegó el profesional. Los ${formatEuro(amounts.managementFee)} de gastos de gestión no se devuelven.`
      : 'No estabas cuando llegó el profesional.';
  }
  if (options.completed) {
    return amounts.feeIsKnown
      ? `Los ${formatEuro(amounts.managementFee)} de gastos de gestión se cobraron online. El precio del servicio se paga directamente al profesional, fuera de GarSer.`
      : 'El precio del servicio se paga directamente al profesional, fuera de GarSer.';
  }
  if (amounts.feeWaived) {
    // La fila «Gastos de gestión: Sin gastos de gestión» ya lo dice; la nota no lo repite.
    return 'El servicio se lo pagas directamente al profesional.';
  }
  if (!amounts.feeIsKnown) return '';
  const fee = formatEuro(amounts.managementFee);
  switch (amounts.feeState) {
    case 'held':
      return `Los ${fee} de gastos de gestión están retenidos: se cobran cuando el profesional acepte la reserva y, si no la acepta, se liberan sin cobrarte nada.`;
    case 'void':
      // Qué pasó con el dinero depende de quién canceló y de la antelación (cancel_booking): la fila no
      // lo guarda, así que se explica la regla, que es cierta en todos los casos, en vez de afirmar un resultado.
      return `Reserva cancelada. Si el profesional no la aceptó o la canceló, o si cancelaste con 24 h o más de antelación, los ${fee} de gastos de gestión se devuelven o no llegan a cobrarse. Si cancelaste con menos de 24 h, no se devuelven.`;
    default:
      return `Los ${fee} de gastos de gestión ya están pagados online. El resto se lo abonas directamente al profesional.`;
  }
}

/**
 * Qué son los gastos de gestión de ESTA cotización, dicho ANTES de pagar (QA-055 / QA-084 / QA-129):
 * de quién son, qué porcentaje del servicio y que se retienen y solo se cobran si el profesional
 * acepta. El porcentaje sale de la comisión firmada por el servidor (lo configura el administrador),
 * nunca de una constante. null si no hay gastos que explicar.
 */
export function managementFeeExplanation(
  economics:
    | {
        managementFee?: number | null;
        feeWaiver?: unknown;
        commission?: { ratePercent?: number | null; adjustment?: string | null } | null;
      }
    | null
    | undefined,
  providerName?: string | null,
  /** Servicios por presupuesto: el profesional ya aceptó el trabajo, así que se cobran al reservar. */
  alreadyAccepted = false,
): string | null {
  const fee = toAmount(economics?.managementFee);
  if (!economics || economics.feeWaiver || fee <= 0) return null;
  const who = String(providerName || '').trim() || 'el profesional';
  const pct = Number(economics.commission?.ratePercent);
  const pctText = Number.isFinite(pct) && pct > 0
    ? `${String(Math.round(pct * 100) / 100).replace('.', ',')} % del precio del servicio`
    : null;
  const minimum = economics.commission?.adjustment === 'minimum_charge'
    ? ` (el mínimo es ${formatEuro(fee)})`
    : '';
  const what = pctText ? `son el ${pctText}${minimum}` : `son ${formatEuro(fee)}`;
  if (alreadyAccepted) return `Los gastos de gestión de GarSer ${what}. Se cobran ahora, porque ${who} ya ha aceptado el trabajo.`;
  return `Los gastos de gestión de GarSer ${what}. Al enviar la solicitud se retienen en tu tarjeta y solo se cobran si ${who} la acepta; si no la acepta, se liberan sin cobrarte nada.`;
}

/** Nota fija para el jardinero: su importe es integro. */
export const GARDENER_AMOUNT_NOTE =
  'Íntegro para ti. GarSer cobra sus gastos de gestión aparte, al cliente.';

/** Nota del jardinero según la reserva: si va sin gastos de gestión, no se le habla de ellos. */
export function gardenerAmountNote(amounts: Pick<BookingAmounts, 'feeWaived'>): string {
  return amounts.feeWaived ? 'Íntegro para ti. Tu cliente no paga gastos de gestión.' : GARDENER_AMOUNT_NOTE;
}

/* ------------------------------------------------------------------------------------- *
 * Política de reembolso al cancelar (lado CLIENTE).
 *
 * El mismo umbral que codifica la RPC `cancel_booking` (migración
 * 20260909120000): con 24 h o más hasta el inicio del servicio, el cliente recupera
 * íntegra la tarifa de gestión; con menos, la pierde. Se expone aquí para que el diálogo
 * de confirmación pueda decir el importe exacto ANTES de confirmar, con el caso concreto
 * del cliente, en vez de un texto fijo. La decisión autoritativa sigue siendo la del
 * servidor: esto es sólo el aviso previo.
 * ------------------------------------------------------------------------------------- */

export const BOOKING_FREE_CANCELLATION_HOURS = 24;

export interface CancellationRefundPreview {
  /** true si, con la antelación actual, se devuelve la tarifa de gestión. */
  refundable: boolean;
  /** Importe que se le devolvería al cliente ahora mismo (0 si <24 h o comisión desconocida). */
  refundAmount: number;
  /** Importe que perdería si cancela ahora (0 si es reembolsable o comisión desconocida). */
  forfeitAmount: number;
  /** Horas hasta el inicio del servicio; null si no se pudo calcular. */
  hoursUntilStart: number | null;
  feeIsKnown: boolean;
}

/**
 * Previsualización del reembolso por cancelar una reserva, para el diálogo de confirmación.
 *
 * @param row          fila de `bookings` (para leer `management_fee` vía `getBookingAmounts`)
 * @param serviceStart instante de inicio del servicio (Date o ISO); si falta, no es reembolsable
 * @param now          momento de referencia (inyectable para tests)
 */
export function getCancellationRefundPreview(
  row: BookingAmountsRow | null | undefined,
  serviceStart: Date | string | null | undefined,
  now: Date = new Date(),
): CancellationRefundPreview {
  const amounts = getBookingAmounts(row);
  const start =
    serviceStart instanceof Date
      ? serviceStart
      : serviceStart
        ? new Date(serviceStart)
        : null;
  const hoursUntilStart =
    start && !Number.isNaN(start.getTime())
      ? (start.getTime() - now.getTime()) / 3_600_000
      : null;
  const refundable =
    hoursUntilStart !== null && hoursUntilStart >= BOOKING_FREE_CANCELLATION_HOURS;

  return {
    refundable,
    refundAmount: refundable && amounts.feeIsKnown ? amounts.managementFee : 0,
    forfeitAmount: !refundable && amounts.feeIsKnown ? amounts.managementFee : 0,
    hoursUntilStart,
    feeIsKnown: amounts.feeIsKnown,
  };
}

/** Mensaje para el diálogo de confirmación de cancelación, con el importe concreto. */
export function cancellationConfirmMessage(preview: CancellationRefundPreview): string {
  if (!preview.feeIsKnown) {
    return 'Se cancelará la reserva y se liberará el hueco del profesional.';
  }
  if (preview.refundable) {
    return `Faltan 24 h o más para el servicio: se te devolverán íntegros los ${formatEuro(
      preview.refundAmount,
    )} de gastos de gestión. Se liberará el hueco del profesional.`;
  }
  return `Faltan menos de 24 h para el servicio: los ${formatEuro(
    preview.forfeitAmount,
  )} de gastos de gestión no se devuelven. Se liberará el hueco del profesional.`;
}
