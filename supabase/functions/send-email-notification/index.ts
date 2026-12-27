// Supabase Edge Function: punto único de emails transaccionales por tipo.
// Usa la capa de marca compartida (../_shared/emailBrand.ts) → plantilla GarSer única,
// nombre real del usuario, CTA a garser.es y versión text/plain. Envío vía Brevo,
// con modo MOCK si faltan credenciales SMTP.
//
// Tipos soportados:
//   · gardener_approved / gardener_rejected  → estado de la solicitud de jardinero
//   · booking_accepted                       → al cliente: el jardinero aceptó su reserva
//   · booking_rejected                       → al cliente: la solicitud no fue aceptada
//   · booking_cancelled                      → a cualquiera de las partes: reserva cancelada
//   · booking_review_request                 → al cliente: servicio finalizado, pedimos valoracion
//   · company_approved / company_rejected    → estado de la solicitud de empresa (GarSer Empresas)
//   · company_invitation                     → a la persona invitada al equipo de una empresa
//   · job_assigned / job_unassigned          → al empleado: le asignan o le quitan un trabajo
//   · booking_reschedule_proposed / _answered → propuesta de nueva fecha (D9) y su respuesta
//   · phyto_license_update / member_phyto_license_update / phyto_license_requested → carnet
//     fitosanitario: al titular, al dueño de su empresa y «tu empresa te pide el carnet»
//
// Secretos (Supabase Secrets): SMTP_USER (remitente verificado en Brevo), SMTP_PASS (api-key),
// SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { BRAND, renderBrandedEmail, renderPlainText, detailRows, sendViaBrevo, formatBookingDate, formatBookingWhen } from '../_shared/emailBrand.ts';

// GarSer Empresas (F8): «Corte de césped + Poda de setos» si la reserva lleva varios servicios;
// si no, el nombre del servicio de siempre.
// deno-lint-ignore no-explicit-any
function serviceLabelOf(row: any): string {
  const items = Array.isArray(row?.booking_items) ? [...row.booking_items] : [];
  if (items.length > 1) {
    return items.sort((a, b) => Number(a.position || 0) - Number(b.position || 0))
      .map((item) => String(item?.services?.name || '').trim()).filter(Boolean).join(' + ');
  }
  return String(row?.services?.name || '').trim();
}
import { buildBookingEmailDetails } from '../_shared/bookingEmailDetails.ts';
import { cancellationCopy, onSitePriceChangeCopy } from '../_shared/bookingEmailCopy.ts';
import { invitationEmailCopy } from '../_shared/companyEmailCopy.ts';
import { companyLicenseEmailCopy, holderLicenseEmailCopy, licenseRequestEmailCopy, type LicenseEmailCopy, type LicenseEvent, type LicenseHolderKind } from '../_shared/licenseEmailCopy.ts';
import { isInternalServiceCaller, presentedToken } from '../_shared/functionAuth.ts';
import { pushForEmail } from '../_shared/pushDelivery.ts';
import { adminReviewEmailCopy, isAdminReviewKind } from '../_shared/adminReviewEmailCopy.ts';
import { isQuoteEmailType, quoteEmailCopy, QUOTE_EMAIL_REQUIRED_STATUS, type QuoteEmailPayload, type QuoteEmailType } from '../_shared/quoteEmailCopy.ts';
import { loadAdminRecipients, loadAdminReviewItem, loadPendingCounts } from '../_shared/adminReviewNotification.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

type EmailType =
  | 'gardener_approved'
  | 'gardener_rejected'
  | 'booking_accepted'
  | 'booking_rejected'
  | 'booking_cancelled'
  // Al finalizar el servicio: se le pide al cliente su valoracion.
  | 'booking_review_request'
  // Cambio de precio (paso 8B). Hasta ahora este flujo movía dinero sin avisar a nadie: sin
  // notificaciones in-app, el email es el ÚNICO canal, así que el cliente solo se enteraba
  // de que le habían cambiado el precio si entraba por su cuenta al chat o a Mis reservas.
  | 'booking_price_change_proposed'
  | 'booking_price_change_accepted'
  | 'booking_price_change_rejected'
  | 'booking_price_change_expired'
  // Ciclo de cierre: se le pide al cliente que confirme que el trabajo se hizo, y se le avisa
  // de lo que pasa con su incidencia.
  | 'booking_client_confirmation_request'
  | 'booking_incident_received'
  | 'booking_incident_resolved'
  // QA-192: al PROFESIONAL, cuando un cliente abre una incidencia sobre su trabajo.
  | 'booking_incident_opened'
  // GarSer Empresas (F3.4). Todo se resuelve en el servidor: destinatario, nombre y motivo
  // salen de la base de datos, nunca del navegador.
  | 'company_approved'
  | 'company_rejected'
  | 'company_invitation'
  // GarSer Empresas (F5.4): al empleado, cuando un trabajo confirmado pasa a ser suyo o deja de
  // serlo. Solo los pide el dueño de esa reserva; el destinatario sale de la agenda.
  | 'job_assigned'
  | 'job_unassigned'
  // GarSer Empresas (F9): planes de mantenimiento — la propuesta de la próxima visita y el aviso
  // de que esta vez no había hueco. Solo los pide el reloj (servidor).
  | 'maintenance_visit_proposed'
  | 'maintenance_visit_unavailable'
  // GarSer Empresas (F6.3, D9): la empresa propone otra fecha (al cliente) y el cliente responde
  // (a la empresa y, si acepta, a quien va). Cada uno, una sola vez por propuesta.
  | 'booking_reschedule_proposed'
  | 'booking_reschedule_answered'
  // Prueba real (F5): al dueño, cuando alguien acepta unirse a su equipo (R-04); al empleado,
  // cuando el dueño le publica un horario nuevo (R-05). Solo desde la cola del servidor.
  | 'company_member_joined'
  | 'member_schedule_published'
  // Fase E (PR-02): la suspensión de un profesional o una empresa, y su reactivación.
  | 'provider_suspended'
  | 'provider_reactivated'
  // Carnet fitosanitario (2026-10-20): revisión, caducidad y peticiones de la empresa. Solo desde
  // la cola del servidor; el estado se comprueba otra vez al enviar.
  | 'phyto_license_update'
  | 'member_phyto_license_update'
  | 'phyto_license_requested'
  // Avisos al ADMINISTRADOR (2026-11-04): algo espera su revisión (solicitud de alta de jardinero o de
  // empresa, carnet fitosanitario, incidencia). Solo desde la cola del servidor; los destinatarios
  // salen de la base de datos y el estado se comprueba otra vez al enviar.
  | 'admin_review_needed'
  // Servicios por presupuesto (2026-12-22): solicitud, respuesta, recordatorios y cierres. Solo desde
  // la cola del servidor, que trae dentro el contenido.
  | QuoteEmailType;

interface EmailPayload {
  /**
   * NO se acepta un destinatario libre: se ignora si llega. El email se resuelve siempre
   * desde `bookingId` o `user_id` con la clave de servicio. Aceptarlo permitía usar esta
   * función como relay para mandar correos con la marca GarSer a cualquier dirección.
   */
  user_id?: string;
  type: EmailType;
  /**
   * Contrato vigente para los tipos de reserva: solo el id. Los importes, el nombre del
   * servicio, la fecha y los nombres de las partes se resuelven en el servidor.
   * Antes el navegador enviaba `priceText` ya formateado, es decir: un dato de dinero
   * compuesto en un cliente no confiable, con un formato de euro distinto al del resto.
   */
  bookingId?: string;
  /** F9: la visita de un plan de mantenimiento. */
  visitId?: string;
  /** company_approved / company_rejected: la solicitud revisada. */
  companyApplicationId?: string;
  /**
   * company_invitation: la invitación y su token. El token viaja porque en la base de datos solo
   * está su huella: sirve para demostrar que quien pide el correo acaba de crear la invitación.
   */
  invitationId?: string;
  token?: string;
  /** job_unassigned: la persona que deja de ir (se comprueba que es del equipo y ya no va). */
  workerId?: string;
  /** Avisos del equipo y del carnet: la persona del equipo (company_members.id). */
  memberId?: string;
  /** Carnet fitosanitario: el carnet y qué le ha pasado (approved, rejected, expiring, expired…). */
  licenseId?: string;
  /** admin_review_needed: qué es (gardener_application, company_application, phyto_license, incident) y su id. */
  kind?: string;
  itemId?: string;
  event?: string;
  data?: {
    name?: string;
    reason?: string;
    loginUrl?: string;
    applyUrl?: string;
    // Campos del contrato LEGACY (ver nota de compatibilidad en el handler).
    counterpartName?: string;
    serviceName?: string;
    dateText?: string;
    priceText?: string;
  };
}

const BOOKING_EMAIL_TYPES = new Set<EmailType>([
  'booking_accepted', 'booking_rejected', 'booking_cancelled', 'booking_review_request',
  'booking_price_change_proposed', 'booking_price_change_accepted',
  'booking_price_change_rejected', 'booking_price_change_expired',
  'booking_client_confirmation_request', 'booking_incident_received', 'booking_incident_resolved',
  'booking_incident_opened',
]);

// Motivo de la incidencia en lenguaje llano (mismas etiquetas que la cola del admin).
const INCIDENT_KIND_LABELS_FOR_EMAIL: Record<string, string> = {
  gardener_no_show: 'El profesional no fue',
  service_not_done: 'Fue, pero no hizo el trabajo',
  service_incomplete: 'El trabajo quedó incompleto',
  billing: 'Problema con el cobro',
  behaviour: 'Problema de trato',
  other: 'Otro',
};

// Quién recibe cada aviso de cambio de precio: la propuesta la sufre el CLIENTE (es quien
// decide), y el desenlace le importa al JARDINERO (es quien lo pidió).
const PRICE_CHANGE_TO_GARDENER = new Set<EmailType>([
  'booking_price_change_accepted', 'booking_price_change_rejected',
  // R-11: la caducidad la tiene que saber quien propuso: la reserva sigue esperando su respuesta.
  'booking_price_change_expired',
]);

/**
 * Prueba real, F3 (D24): estos avisos los apunta el SERVIDOR en `notification_outbox`, en la
 * misma transacción que la acción, y los envía `notification-dispatch`. Si los pide un navegador
 * (una pestaña con la web anterior en caché), se ignoran para no mandarlos dos veces. Solo cuando
 * la cola existe: desplegar esta función antes que la migración no deja a nadie sin correo.
 */
export const SERVER_MANAGED_TYPES = new Set<string>([
  'booking_accepted', 'booking_rejected',
  'booking_price_change_proposed', 'booking_price_change_accepted', 'booking_price_change_rejected',
  'booking_reschedule_proposed', 'booking_reschedule_answered',
  'booking_incident_received', 'booking_incident_opened',
  'gardener_approved', 'gardener_rejected', 'company_approved', 'company_rejected',
  // F4 (R-07): quién va a cada trabajo lo compara el servidor al final de cada cambio.
  'job_assigned', 'job_unassigned',
  'company_member_joined', 'member_schedule_published',
  'provider_suspended', 'provider_reactivated',
  'phyto_license_update', 'member_phyto_license_update', 'phyto_license_requested',
]);

const WEEKDAYS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const hhmm = (t: unknown) => String(t || '').slice(0, 5);

/** «lunes de 09:00 a 14:00 y de 16:00 a 19:00» por día, a partir de las reglas del horario fijo. */
export function weeklySummary(rules: Array<{ day_of_week: number; start_time: string; end_time: string }>): Array<[string, string]> {
  const byDay = new Map<number, string[]>();
  [...rules].sort((a, b) => a.day_of_week - b.day_of_week || String(a.start_time).localeCompare(String(b.start_time)))
    .forEach((r) => byDay.set(r.day_of_week, [...(byDay.get(r.day_of_week) || []), `de ${hhmm(r.start_time)} a ${hhmm(r.end_time)}`]));
  // De lunes a domingo, como se lee un horario.
  return [1, 2, 3, 4, 5, 6, 0].filter((d) => byDay.has(d)).map((d) => [WEEKDAYS[d][0].toUpperCase() + WEEKDAYS[d].slice(1), (byDay.get(d) || []).join(' y ')]);
}

/** Horas sueltas de un día → «09:00 a 13:00 y 16:00 a 18:00». */
export function hoursRanges(hours: number[]): string {
  const sorted = [...new Set(hours)].sort((a, b) => a - b);
  if (sorted.length === 0) return 'Sin horas';
  const ranges: Array<[number, number]> = [];
  sorted.forEach((h) => {
    const last = ranges[ranges.length - 1];
    if (last && last[1] === h) last[1] = h + 1;
    else ranges.push([h, h + 1]);
  });
  return ranges.map(([a, b]) => `${String(a).padStart(2, '0')}:00 a ${String(b).padStart(2, '0')}:00`).join(' y ');
}

// deno-lint-ignore no-explicit-any
async function outboxIsLive(admin: any): Promise<boolean> {
  try {
    const { error } = await admin.from('notification_outbox').select('id', { head: true, count: 'exact' }).limit(1);
    return !error;
  } catch {
    return false;
  }
}

/**
 * Enlace de confirmacion de un clic.
 *
 * El token se acuña AQUI, no lo manda el llamante. El contrato de esta funcion prohibe a
 * proposito que nadie inyecte datos libres —era un relay de phishing—, y pasarle una URL
 * desde fuera abriria justo esa puerta. Ademas asi el token en claro no cruza ninguna
 * frontera de red salvo hacia el destinatario, y si Brevo falla no se ha quemado nada.
 *
 * Apunta a la SPA y no a la edge function: los escaneres de enlaces de correo (Outlook Safe
 * Links, antivirus corporativos) hacen GET a todo lo que ven ANTES que el humano, y un GET
 * que muta estado se consumiria solo. La pagina es HTML inerte para el escaner; la redencion
 * real es un POST que dispara React al montar, y los escaneres no ejecutan JavaScript.
 */
// deno-lint-ignore no-explicit-any
async function mintConfirmationUrl(admin: any, bookingId: string, deadlineAt: string | null): Promise<string | null> {
  try {
    const raw = crypto.getRandomValues(new Uint8Array(32));
    const token = btoa(String.fromCharCode(...raw)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
    const hashHex = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');

    const expires = deadlineAt || new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const { error } = await admin.rpc('issue_booking_confirmation_token', {
      p_booking_id: bookingId,
      p_token_hash: `\\x${hashHex}`,
      p_expires_at: expires,
    });
    if (error) {
      console.error('[send-email-notification] no se pudo acuñar el token:', error.message);
      return null;
    }
    return `${BRAND.site}/confirmar-servicio?t=${token}`;
  } catch (error) {
    console.error('[send-email-notification] fallo acuñando el token:', error);
    return null;
  }
}

/**
 * Los avisos de alta/rechazo de jardinero solo los puede disparar un administrador.
 * `profiles` se consulta por `id` y por `user_id`: el histórico de migraciones usa ambas
 * como clave contra auth.uid(), y aquí no podemos asumir cuál rige.
 */
// deno-lint-ignore no-explicit-any
async function isAdminCaller(req: Request, admin: any): Promise<boolean> {
  const token = presentedToken(req);
  if (!token) return false;
  const { data: caller } = await admin.auth.getUser(token);
  const callerId = caller?.user?.id;
  if (!callerId) return false;
  const { data: rows } = await admin
    .from('profiles')
    .select('role')
    .or(`id.eq.${callerId},user_id.eq.${callerId}`)
    .limit(5);
  // deno-lint-ignore no-explicit-any
  return Array.isArray(rows) && rows.some((row: any) => String(row?.role || '') === 'admin');
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const payload = (await req.json()) as EmailPayload;
    let to: string | undefined;
    const { user_id, type, data } = payload;
    const bookingId = String(payload.bookingId || '').trim();

    const SMTP_USER = Deno.env.get('SMTP_USER');
    const SMTP_PASS = Deno.env.get('SMTP_PASS');
    const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    const admin =
      SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY ? createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY) : null;

    if (SERVER_MANAGED_TYPES.has(type) && !isInternalServiceCaller(req) && admin && (await outboxIsLive(admin))) {
      return new Response(JSON.stringify({ success: true, skipped: 'server_managed' }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    let name = data?.name || 'cliente';
    let counterpartName = data?.counterpartName || '';
    let bookingPairs: Array<[string, string]> = [];
    let bookingFeeNote = '';
    // Lanzamiento (2026-10): reserva sin gastos de gestión. Las frases sobre gastos «abonados»,
    // «cobrados» o «devueltos» no aplican y se omiten.
    let bookingFeeWaived = false;
    let cancellation: { intro: string; footerNote: string } | null = null;
    // H-40: propuesta que solo cambia la duración (mismo precio).
    let durationOnly = false;
    // Propuesta hecha al llegar, con la reserva ya confirmada: tiene sus propios textos.
    let onSitePriceChange = false;
    let confirmUrl: string | null = null;
    let deadlineAt: string | null = null;
    let companyReason = '';
    let invitation: { company_name: string | null; token: string; expires_at: string } | null = null;

    if (BOOKING_EMAIL_TYPES.has(type) && bookingId) {
      // ---- Contrato vigente: todo se resuelve aquí, con la clave de servicio ----
      if (!admin) {
        throw new Error('Faltan secretos de Supabase para resolver la reserva.');
      }

      const details = await buildBookingEmailDetails(admin, bookingId);
      bookingFeeWaived = Boolean(details?.feeWaived);
      if (!details) {
        return new Response(JSON.stringify({ error: 'booking_not_found' }), {
          status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      // Autorización: o llama un servicio interno, o llama un usuario que es parte de ESTA
      // reserva. Sin esta comprobación cualquier usuario autenticado podía disparar correos
      // con la marca GarSer a cualquier dirección: un relay de phishing.
      if (!isInternalServiceCaller(req)) {
        const token = presentedToken(req);
        const { data: caller } = token ? await admin.auth.getUser(token) : { data: null };
        const callerId = caller?.user?.id || '';
        const isParticipant =
          callerId &&
          (callerId === details.booking.client_id || callerId === details.booking.gardener_id);
        if (!isParticipant) {
          return new Response(JSON.stringify({ error: 'Unauthorized' }), {
            status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
      }

      const isPriceChange = type.startsWith('booking_price_change');
      // Una cancelacion la sufre la OTRA parte: si cancela el cliente hay que avisar al
      // jardinero (tiene el hueco reservado), y viceversa. Antes este aviso iba siempre al
      // cliente, de modo que un jardinero podia perder el trabajo sin enterarse.
      const cancelledByClient =
        type === 'booking_cancelled' && details.booking.cancellation_actor === 'client';
      // QA-192: la incidencia que abre el cliente se la contamos al profesional (es quien responde).
      if (PRICE_CHANGE_TO_GARDENER.has(type) || cancelledByClient || type === 'booking_incident_opened') {
        // El jardinero propuso el cambio: es a él a quien le importa el desenlace, y ve su
        // propio importe (íntegro), no el total del cliente.
        to = details.gardener.email ?? undefined;
        name = details.gardener.name || 'jardinero';
        counterpartName = details.client.name || '';
        bookingPairs = isPriceChange ? details.priceChangeGardenerPairs : details.gardenerPairs;
        bookingFeeNote = details.gardenerFeeNote;
      } else {
        // El resto informan al cliente de lo que hace el profesional.
        to = details.client.email ?? undefined;
        name = details.client.name || 'cliente';
        counterpartName = details.gardener.name || '';
        bookingPairs = isPriceChange ? details.priceChangeClientPairs : details.clientPairs;
        bookingFeeNote = details.clientFeeNote;
      }

      if (type.startsWith('booking_price_change')) {
        const b = details.booking;
        onSitePriceChange = b.price_change_on_site === true;
        // No aceptada al llegar: la reserva conserva su precio, así que se enseña ese y no el propuesto.
        if (onSitePriceChange && (type === 'booking_price_change_rejected' || type === 'booking_price_change_expired')) {
          bookingPairs = details.gardenerPairs;
        }
        durationOnly = Number(b.proposed_total_price) === Number(b.total_price)
          && b.proposed_duration_hours != null && Number(b.proposed_duration_hours) !== Number(b.duration_hours);
      }

      if (type === 'booking_cancelled') {
        // H-37: una reserva cancelada no lleva importes («Cobrarás 60 €» a quien ya no va a
        // cobrar) y dice quién la canceló.
        bookingPairs = details.basePairs;
        cancellation = cancellationCopy({
          actor: details.booking.cancellation_actor as 'client' | 'gardener' | 'system' | null,
          audience: cancelledByClient ? 'gardener' : 'client',
          counterpartName,
          reason: data?.reason,
        });
      }

      if (type === 'booking_client_confirmation_request') {
        // Solo un servicio interno puede pedir este correo: lleva dentro un token que confirma
        // el servicio sin sesion, asi que no puede acuñarlo cualquiera que sea parte de la
        // reserva. Es el unico tipo con una restriccion mas estrecha que el resto.
        if (!isInternalServiceCaller(req)) {
          return new Response(JSON.stringify({ error: 'Unauthorized' }), {
            status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        const { data: row } = await admin
          .from('bookings')
          .select('confirmation_deadline_at')
          .eq('id', bookingId)
          .maybeSingle();
        deadlineAt = row?.confirmation_deadline_at ?? null;
        // Si el acuñado falla, el correo sale igual con el enlace a la app: peor que un clic,
        // pero infinitamente mejor que no avisar de que el plazo corre.
        confirmUrl = await mintConfirmationUrl(admin, bookingId, deadlineAt);
      }
    } else if (type === 'gardener_approved' || type === 'gardener_rejected') {
      // Avisos de alta/rechazo de jardinero: solo administradores (o un servicio interno).
      if (!admin) {
        throw new Error('Faltan secretos de Supabase para autorizar la llamada.');
      }
      if (!isInternalServiceCaller(req) && !(await isAdminCaller(req, admin))) {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), {
          status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      if (user_id) {
        const { data: userData, error: userError } = await admin.auth.admin.getUserById(user_id);
        if (!userError && userData?.user?.email) {
          to = userData.user.email;
        } else {
          console.error('Error fetching user email:', userError);
        }
      }
    } else if (type === 'provider_suspended' || type === 'provider_reactivated') {
      // Fase E (PR-02): solo desde la cola (lo apunta admin_set_provider_suspended), y solo si la
      // cuenta sigue en ese estado al enviarlo (suspender y reactivar seguidos no manda un aviso falso).
      if (!admin || !isInternalServiceCaller(req)) {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), {
          status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      const { data: card } = await admin.from('gardener_profiles').select('full_name, suspended_at').eq('user_id', user_id || '').maybeSingle();
      const suspendedNow = Boolean(card?.suspended_at);
      if (!card || suspendedNow !== (type === 'provider_suspended')) {
        return new Response(JSON.stringify({ success: true, skipped: 'state_changed' }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      const { data: userData } = await admin.auth.admin.getUserById(user_id || '');
      const email = userData?.user?.email || '';
      // Una cuenta dada de baja tiene un correo anónimo: no se le escribe.
      if (!email || email.endsWith('@garser.invalid')) {
        return new Response(JSON.stringify({ success: true, skipped: 'no_email' }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      to = email;
      name = String(card.full_name || '').trim() || 'hola';
      // El panel es el de equipo solo si la cuenta está en modo equipo (provider_kind, que sigue a los
      // empleados activos). Una empresa LATENTE —hubo equipo y ya trabaja sola— no cuenta (D31/D32).
      const { data: providerCard } = await admin.from('gardener_profiles').select('provider_kind').eq('user_id', user_id || '').maybeSingle();
      confirmUrl = `${BRAND.site}${providerCard?.provider_kind === 'company' ? '/empresa' : '/dashboard'}`;
    } else if (type === 'company_approved' || type === 'company_rejected') {
      // Estado de la solicitud de empresa: solo administradores (o un servicio interno). El
      // correo tiene que decir lo mismo que la base de datos: si la solicitud no está en ese
      // estado, no se envía.
      if (!admin) {
        throw new Error('Faltan secretos de Supabase para autorizar la llamada.');
      }
      if (!isInternalServiceCaller(req) && !(await isAdminCaller(req, admin))) {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), {
          status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      const { data: app } = await admin
        .from('company_applications')
        .select('user_id, status, commercial_name, contact_name, review_comment')
        .eq('id', String(payload.companyApplicationId || ''))
        .maybeSingle();
      const expected = type === 'company_approved' ? 'approved' : 'rejected';
      if (!app || app.status !== expected) {
        return new Response(JSON.stringify({ error: 'application_state_mismatch' }), {
          status: 409, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      const { data: userData } = await admin.auth.admin.getUserById(app.user_id);
      to = userData?.user?.email ?? undefined;
      name = app.contact_name || app.commercial_name || 'empresa';
      companyReason = app.review_comment || '';
    } else if (type === 'company_invitation') {
      // Invitación al equipo: solo el dueño que acaba de crearla, con su token, una vez. El
      // destinatario es el correo guardado en la invitación. Todo lo comprueba y lo marca de una
      // vez mark_company_invitation_emailed; si algo no cuadra devuelve null y no sale nada.
      if (!admin) {
        throw new Error('Faltan secretos de Supabase para autorizar la llamada.');
      }
      const callerToken = presentedToken(req);
      const { data: caller } = callerToken ? await admin.auth.getUser(callerToken) : { data: null };
      const callerId = caller?.user?.id || '';
      const token = String(payload.token || '');
      const { data: marked, error: markError } = callerId
        ? await admin.rpc('mark_company_invitation_emailed', {
            p_invitation_id: String(payload.invitationId || ''),
            p_token: token,
            p_caller: callerId,
          })
        : { data: null, error: null };
      if (markError) console.error('[send-email-notification] invitación:', markError.message);
      if (!marked) {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), {
          status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      to = marked.email;
      invitation = { company_name: marked.company_name ?? null, token, expires_at: marked.expires_at };
    } else if (type === 'maintenance_visit_proposed' || type === 'maintenance_visit_unavailable') {
      // F9 (D17): el cliente confirma y paga cada visita de su plan. Este aviso lo pide el reloj
      // (booking-lifecycle-tick) con la clave de servicio; nadie más.
      if (!admin) {
        throw new Error('Faltan secretos de Supabase para autorizar la llamada.');
      }
      if (!isInternalServiceCaller(req)) {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), {
          status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      const { data: v } = await admin
        .from('maintenance_visits')
        .select('id, status, date, start_hour, planned_date, quote_id, maintenance_plans(client_id, provider_id, frequency, total_price, economic_snapshot, items, service_id, estimated_hours)')
        .eq('id', String(payload.visitId || ''))
        .maybeSingle();
      if (!v) {
        return new Response(JSON.stringify({ error: 'visit_not_found' }), {
          status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      const expected = type === 'maintenance_visit_proposed' ? 'proposed' : 'no_availability';
      if (v.status !== expected) {
        return new Response(JSON.stringify({ error: 'visit_state_changed', status: v.status }), {
          status: 409, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      // deno-lint-ignore no-explicit-any
      const plan = (v as any).maintenance_plans as {
        client_id: string; provider_id: string; frequency: string; total_price: number;
        economic_snapshot: { payableNow?: number } | null; items: Array<{ serviceId: string }> | null; service_id: string; estimated_hours?: number | null;
      };
      const serviceIds = Array.isArray(plan.items) && plan.items.length > 1 ? plan.items.map((i) => String(i.serviceId)) : [plan.service_id];
      const { data: serviceRows } = await admin.from('services').select('id, name').in('id', serviceIds);
      const serviceName = serviceIds
        .map((id) => ((serviceRows || []) as { id: string; name: string }[]).find((r) => String(r.id) === id)?.name || '')
        .filter(Boolean).join(' + ') || 'Mantenimiento del jardín';
      const { data: providerRow } = await admin.from('gardener_profiles').select('full_name').eq('user_id', plan.provider_id).maybeSingle();
      const providerName = String(providerRow?.full_name || 'Tu profesional');
      const { data: clientUser } = await admin.auth.admin.getUserById(plan.client_id);
      const clientEmail = clientUser?.user?.email;
      if (!clientEmail) {
        return new Response(JSON.stringify({ success: true, skipped: true }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      const { data: clientProfile } = await admin.from('profiles').select('full_name').eq('user_id', plan.client_id).maybeSingle();
      const first = String(clientProfile?.full_name || '').split(' ')[0] || 'hola';
      const euros = (value: number) => new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR' }).format(Number(value || 0));

      let subject: string;
      let opts: Parameters<typeof renderBrandedEmail>[0];
      let pairs: Array<[string, string]>;
      if (type === 'maintenance_visit_proposed') {
        const when = formatBookingDate(v.date, `${String(v.start_hour).padStart(2, '0')}:00:00`, Math.ceil(Number(plan.estimated_hours || 0)) || null);
        const { data: quoteRow } = await admin.from('booking_quotes').select('expires_at, economic_snapshot').eq('id', v.quote_id).maybeSingle();
        const until = quoteRow?.expires_at
          ? new Date(quoteRow.expires_at).toLocaleString('es-ES', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Madrid' })
          : 'un día antes';
        // Lo que se cobra es lo del presupuesto de ESTA visita (con el interruptor del lanzamiento,
        // sin gastos de gestión), no lo del plan.
        const visitEconomics = (quoteRow?.economic_snapshot || plan.economic_snapshot || {}) as { payableNow?: number; feeWaiver?: unknown };
        const visitFeeWaived = Boolean(visitEconomics.feeWaiver);
        const fee = Number(visitEconomics.payableNow || 0);
        subject = `Tu próxima visita: ${serviceName}, ${when}`;
        pairs = [
          ['Servicio', serviceName], ['Cuándo', when], ['Con', providerName], ['Precio', euros(plan.total_price)],
          visitFeeWaived ? ['Gastos de gestión', 'Sin gastos de gestión'] : ['Pagas ahora (gestión)', euros(fee)],
        ];
        opts = {
          title: subject,
          heading: `Hola ${first}`,
          intro: `Toca la siguiente visita de tu plan de mantenimiento. Confírmala antes del ${until}: si no, esta visita se salta y el plan sigue.`,
          bodyHtml: detailRows(pairs),
          cta: { label: 'Confirmar la visita', url: `${BRAND.site}/dashboard` },
          footerNote: 'El resto del precio se lo pagas al profesional al terminar, como siempre.',
        };
      } else {
        const planned = formatBookingDate(v.planned_date, null);
        subject = 'Esta vez no hay hueco para tu visita de mantenimiento';
        pairs = [['Servicio', serviceName], ['Tocaba', planned], ['Con', providerName]];
        opts = {
          title: subject,
          heading: `Hola ${first}`,
          intro: `${providerName} no tiene hueco cerca de esa fecha, así que esta visita se salta. Tu plan sigue activo: lo intentaremos de nuevo para la siguiente.`,
          bodyHtml: detailRows(pairs),
          cta: { label: 'Ver mi plan', url: `${BRAND.site}/dashboard` },
          footerNote: 'Si lo necesitas antes, puedes reservar una visita suelta cuando quieras.',
        };
      }
      const html = renderBrandedEmail(opts);
      const text = renderPlainText({ ...opts, detailPairs: pairs });
      if (!SMTP_USER || !SMTP_PASS) {
        console.log('MOCK EMAIL SEND (faltan SMTP_USER/SMTP_PASS):', { to: clientEmail, type, subject });
      } else {
        const sent = await sendViaBrevo({ to: clientEmail, subject, html, text, smtpUser: SMTP_USER, smtpPass: SMTP_PASS });
        if (!sent.ok) throw new Error(sent.error || 'Error sending email via Brevo');
      }
      await pushForEmail(admin, clientEmail, subject, opts.intro || '', opts.cta?.url);
      return new Response(JSON.stringify({ success: true, sent: 1, mock: !SMTP_USER || !SMTP_PASS }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    } else if (type === 'phyto_license_update' || type === 'member_phyto_license_update' || type === 'phyto_license_requested') {
      // Carnet fitosanitario: solo desde la cola del servidor, y solo si el estado sigue siendo el
      // del aviso (un carnet aprobado y renovado enseguida no recibe un «caduca pronto» tardío).
      if (!admin || !isInternalServiceCaller(req)) {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), {
          status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      const skip = (why: string) => new Response(JSON.stringify({ success: true, skipped: why }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
      const dayLabel = (iso: unknown) => (iso
        ? new Date(String(iso)).toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Madrid' })
        : '');
      const personName = async (userId: string) => {
        const { data: p } = await admin.from('profiles').select('full_name').eq('user_id', userId).maybeSingle();
        return String(p?.full_name || '').trim();
      };
      const companyNameOf = async (providerId: string) => {
        const { data: gp } = await admin.from('gardener_profiles').select('full_name').eq('user_id', providerId).maybeSingle();
        return String(gp?.full_name || '').trim();
      };
      // El equipo activo de una persona (empleado) y su empresa.
      const employeeMembership = async (userId: string) => {
        const { data: m } = await admin
          .from('company_members')
          .select('id, user_id, role, status, phyto_license_requested_at, companies!inner(provider_user_id)')
          .eq('user_id', userId).eq('role', 'employee').eq('status', 'active')
          .maybeSingle();
        // deno-lint-ignore no-explicit-any
        return m ? { ...m, providerId: String((m as any).companies?.provider_user_id || '') } : null;
      };
      const validLicenseUntil = async (userId: string, exceptId?: string) => {
        let query = admin.from('gardener_licenses').select('id, expires_at').eq('gardener_id', userId).eq('status', 'approved')
          .gt('expires_at', new Date().toISOString()).order('expires_at', { ascending: false }).limit(1);
        if (exceptId) query = query.neq('id', exceptId);
        const { data: rows } = await query;
        return rows && rows[0] ? String(rows[0].expires_at) : null;
      };

      let recipientId = '';
      let copy: LicenseEmailCopy;
      if (type === 'phyto_license_requested') {
        const { data: member } = await admin
          .from('company_members')
          .select('id, user_id, role, status, phyto_license_requested_at, companies!inner(provider_user_id)')
          .eq('id', String(payload.memberId || ''))
          .maybeSingle();
        if (!member || member.role !== 'employee' || member.status !== 'active' || !member.phyto_license_requested_at) return skip('state_changed');
        // Lo mismo que comprueba request_member_phyto_license: nada en revisión y sin un carnet que
        // valga más de 60 días (si caduca antes, se le pide el renovado).
        const { data: pending } = await admin.from('gardener_licenses').select('id').eq('gardener_id', member.user_id).eq('status', 'pending').limit(1);
        if (pending && pending.length > 0) return skip('already_sent');
        const validUntil = await validLicenseUntil(member.user_id);
        if (validUntil && new Date(validUntil).getTime() > Date.now() + 60 * 86_400_000) return skip('already_valid');
        recipientId = member.user_id;
        copy = licenseRequestEmailCopy({
          name: await personName(member.user_id),
          // deno-lint-ignore no-explicit-any
          companyName: await companyNameOf(String((member as any).companies?.provider_user_id || '')),
          renewalOf: dayLabel(validUntil),
        });
      } else {
        const event = String(payload.event || '') as LicenseEvent;
        const { data: license } = await admin
          .from('gardener_licenses')
          .select('id, gardener_id, status, expires_at, rejection_reason')
          .eq('id', String(payload.licenseId || ''))
          .maybeSingle();
        if (!license) return skip('license_not_found');
        const expiresMs = license.expires_at ? new Date(license.expires_at).getTime() : 0;
        const otherValid = await validLicenseUntil(license.gardener_id, license.id);
        const stillTrue =
          (event === 'approved' && license.status === 'approved')
          || (event === 'rejected' && license.status === 'rejected')
          || (event === 'submitted_for_you' && license.status === 'pending')
          || (event === 'expiring' && license.status === 'approved' && expiresMs > Date.now() && expiresMs <= Date.now() + 31 * 86_400_000)
          || (event === 'expired' && license.status === 'expired' && !otherValid);
        if (!stillTrue) return skip('state_changed');

        const membership = await employeeMembership(license.gardener_id);
        const holderName = await personName(license.gardener_id);
        if (type === 'member_phyto_license_update') {
          if (!membership || membership.id !== String(payload.memberId || '') || event === 'submitted_for_you') return skip('not_in_team');
          recipientId = membership.providerId;
          copy = companyLicenseEmailCopy({
            event,
            personName: holderName || (await admin.auth.admin.getUserById(license.gardener_id)).data?.user?.email || '',
            expiresLabel: dayLabel(license.expires_at),
            reason: license.rejection_reason,
          });
        } else {
          // «Titular de empresa» solo en modo equipo: una empresa latente es un profesional individual (D31/D32).
          const { data: holderCard } = await admin.from('gardener_profiles').select('provider_kind').eq('user_id', license.gardener_id).maybeSingle();
          const kind: LicenseHolderKind = membership ? 'employee' : holderCard?.provider_kind === 'company' ? 'company_owner' : 'solo';
          recipientId = license.gardener_id;
          copy = holderLicenseEmailCopy({
            event,
            kind,
            name: holderName,
            companyName: membership ? await companyNameOf(membership.providerId) : '',
            expiresLabel: dayLabel(license.expires_at),
            reason: license.rejection_reason,
            stillValidLabel: event === 'rejected' ? dayLabel(otherValid) : '',
          });
        }
      }

      const { data: recipientUser } = await admin.auth.admin.getUserById(recipientId);
      const recipientEmail = recipientUser?.user?.email || '';
      // Una cuenta dada de baja tiene un correo anónimo: no se le escribe.
      if (!recipientEmail || recipientEmail.endsWith('@garser.invalid')) return skip('no_email');
      const licenseOpts: Parameters<typeof renderBrandedEmail>[0] = {
        title: copy.subject,
        heading: copy.heading,
        intro: copy.intro,
        bodyHtml: copy.pairs.length ? detailRows(copy.pairs) : undefined,
        cta: { label: copy.ctaLabel, url: `${BRAND.site}${copy.ctaPath}` },
        footerNote: copy.footerNote,
      };
      if (!SMTP_USER || !SMTP_PASS) {
        console.log('MOCK EMAIL SEND (faltan SMTP_USER/SMTP_PASS):', { to: recipientEmail, type, subject: copy.subject, intro: copy.intro, pairs: copy.pairs, cta: licenseOpts.cta?.url });
      } else {
        const sent = await sendViaBrevo({
          to: recipientEmail,
          subject: copy.subject,
          html: renderBrandedEmail(licenseOpts),
          text: renderPlainText({ ...licenseOpts, detailPairs: copy.pairs }),
          smtpUser: SMTP_USER,
          smtpPass: SMTP_PASS,
        });
        if (!sent.ok) throw new Error(sent.error || 'Error sending email via Brevo');
      }
      await pushForEmail(admin, recipientEmail, copy.subject, copy.intro, licenseOpts.cta?.url);
      return new Response(JSON.stringify({ success: true, sent: 1, mock: !SMTP_USER || !SMTP_PASS }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    } else if (isQuoteEmailType(type)) {
      if (!admin || !isInternalServiceCaller(req)) {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), {
          status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      const skip = (why: string) => new Response(JSON.stringify({ success: true, skipped: why }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
      const content = payload as unknown as QuoteEmailPayload & { user_id?: string };
      // Un aviso que ya no es verdad (contestó mientras salía el recordatorio, ya reservó…) no se manda.
      const required = QUOTE_EMAIL_REQUIRED_STATUS[type];
      if (required) {
        const { data: row, error: rowError } = await admin.from('quote_requests').select('status').eq('id', String(content.request_id || '')).maybeSingle();
        if (rowError) throw rowError;
        if (row?.status !== required) return skip('stale');
      }
      const recipientId = String(user_id || '');
      const [{ data: recipientUser }, { data: person }, { data: provider }] = await Promise.all([
        admin.auth.admin.getUserById(recipientId),
        admin.from('profiles').select('full_name').eq('user_id', recipientId).maybeSingle(),
        admin.from('gardener_profiles').select('provider_kind').eq('user_id', recipientId).maybeSingle(),
      ]);
      const recipientEmail = recipientUser?.user?.email || '';
      // Una cuenta dada de baja tiene un correo anónimo: no se le escribe.
      if (!recipientEmail || recipientEmail.endsWith('@garser.invalid')) return skip('no_email');
      const copy = quoteEmailCopy(type, content, { name: person?.full_name, isCompany: provider?.provider_kind === 'company' });
      const quoteOpts: Parameters<typeof renderBrandedEmail>[0] = {
        title: copy.subject,
        heading: copy.heading,
        intro: copy.intro,
        bodyHtml: copy.pairs.length ? detailRows(copy.pairs) : undefined,
        cta: { label: copy.ctaLabel, url: `${BRAND.site}${copy.ctaPath}` },
        footerNote: copy.footerNote || undefined,
      };
      if (!SMTP_USER || !SMTP_PASS) {
        console.log('MOCK EMAIL SEND (faltan SMTP_USER/SMTP_PASS):', { to: recipientEmail, type, subject: copy.subject, intro: copy.intro, pairs: copy.pairs, cta: quoteOpts.cta?.url });
      } else {
        const sent = await sendViaBrevo({
          to: recipientEmail,
          subject: copy.subject,
          html: renderBrandedEmail(quoteOpts),
          text: renderPlainText({ ...quoteOpts, detailPairs: copy.pairs }),
          smtpUser: SMTP_USER,
          smtpPass: SMTP_PASS,
        });
        if (!sent.ok) throw new Error(sent.error || 'Error sending email via Brevo');
      }
      await pushForEmail(admin, recipientEmail, copy.subject, copy.intro, quoteOpts.cta?.url);
      return new Response(JSON.stringify({ success: true, sent: 1, mock: !SMTP_USER || !SMTP_PASS }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    } else if (type === 'admin_review_needed') {
      // Algo espera la revisión del administrador. Solo desde la cola del servidor (notification-dispatch):
      // quien lo pida no elige destinatario ni contenido, solo «qué novedad» (tipo + id), y todo se vuelve
      // a leer de la base de datos.
      if (!admin) {
        throw new Error('Faltan secretos de Supabase para autorizar la llamada.');
      }
      if (!isInternalServiceCaller(req)) {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), {
          status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      const reviewKind = String(payload.kind || '');
      if (!isAdminReviewKind(reviewKind)) {
        // Un tipo que no existe no se arregla reintentando: 4xx y la cola lo da por perdido.
        return new Response(JSON.stringify({ error: 'invalid_review_kind' }), {
          status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      const reviewItem = await loadAdminReviewItem(admin, reviewKind, String(payload.itemId || ''));
      if (!reviewItem) {
        // Ya está resuelto (o no existe): no se avisa de algo que no espera a nadie.
        return new Response(JSON.stringify({ success: true, skipped: 'no_longer_pending' }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      const reviewRecipients = await loadAdminRecipients(admin);
      if (reviewRecipients.length === 0) {
        return new Response(JSON.stringify({ success: true, skipped: 'no_admin_recipients' }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      const reviewCopy = adminReviewEmailCopy({ item: reviewItem, counts: await loadPendingCounts(admin) });
      const reviewOpts: Parameters<typeof renderBrandedEmail>[0] = {
        title: reviewCopy.subject,
        heading: reviewCopy.heading,
        intro: reviewCopy.intro,
        bodyHtml: detailRows(reviewCopy.pairs),
        cta: { label: reviewCopy.ctaLabel, url: `${BRAND.site}${reviewCopy.ctaPath}` },
        footerNote: reviewCopy.footerNote,
      };
      const reviewHtml = renderBrandedEmail(reviewOpts);
      const reviewText = renderPlainText({ ...reviewOpts, detailPairs: reviewCopy.pairs });
      let reviewSent = 0;
      let reviewFirstError = '';
      for (const recipient of reviewRecipients) {
        try {
          if (!SMTP_USER || !SMTP_PASS) {
            console.log('MOCK EMAIL SEND (faltan SMTP_USER/SMTP_PASS):', { to: recipient.email, type, subject: reviewCopy.subject });
          } else {
            const sent = await sendViaBrevo({ to: recipient.email, subject: reviewCopy.subject, html: reviewHtml, text: reviewText, smtpUser: SMTP_USER, smtpPass: SMTP_PASS });
            if (!sent.ok) throw new Error(sent.error || 'Error sending email via Brevo');
          }
          reviewSent += 1;
        } catch (error) {
          reviewFirstError = reviewFirstError || (error instanceof Error ? error.message : String(error));
          console.error('admin_review_needed: no se pudo mandar el correo a un administrador:', reviewFirstError);
        }
        // La notificación al móvil es independiente del correo: si el correo falla, igualmente se intenta.
        await pushForEmail(admin, recipient.email, reviewCopy.subject, reviewCopy.intro, reviewOpts.cta?.url);
      }
      // Si no salió NINGÚN correo, es un fallo (la cola reintenta). Si salió a alguno, la novedad ya está avisada.
      if (reviewSent === 0) {
        throw new Error(reviewFirstError || 'No se pudo avisar a ningún administrador.');
      }
      return new Response(JSON.stringify({ success: true, sent: reviewSent, mock: !SMTP_USER || !SMTP_PASS }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    } else if (type === 'company_member_joined' || type === 'member_schedule_published') {
      // Prueba real, F5: solo desde la cola del servidor (notification-dispatch).
      if (!admin) {
        throw new Error('Faltan secretos de Supabase para autorizar la llamada.');
      }
      if (!isInternalServiceCaller(req)) {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), {
          status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      const { data: member } = await admin
        .from('company_members')
        .select('id, user_id, role, status, companies!inner(provider_user_id)')
        .eq('id', String(payload.memberId || ''))
        .maybeSingle();
      // deno-lint-ignore no-explicit-any
      const providerId = String((member as any)?.companies?.provider_user_id || '');
      if (!member || member.role !== 'employee' || member.status !== 'active' || !providerId) {
        return new Response(JSON.stringify({ success: true, skipped: true }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      const { data: companyProfile } = await admin.from('gardener_profiles').select('full_name').eq('user_id', providerId).maybeSingle();
      const companyName = String(companyProfile?.full_name || 'Tu empresa');
      const { data: person } = await admin.from('profiles').select('full_name').eq('user_id', member.user_id).maybeSingle();
      const personName = String(person?.full_name || '').trim();
      const recipientId = type === 'company_member_joined' ? providerId : member.user_id;
      const { data: recipientUser } = await admin.auth.admin.getUserById(recipientId);
      const recipientEmail = recipientUser?.user?.email;
      if (!recipientEmail) {
        return new Response(JSON.stringify({ error: 'recipient_not_found' }), {
          status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      let teamSubject: string;
      let teamOpts: Parameters<typeof renderBrandedEmail>[0];
      let teamPairs: Array<[string, string]> = [];
      if (type === 'company_member_joined') {
        // Sin nombre en su perfil todavía (acaba de crear la cuenta), su correo.
        const memberEmail = personName ? '' : String((await admin.auth.admin.getUserById(member.user_id)).data?.user?.email || '');
        const who = personName || memberEmail || 'Un jardinero';
        teamSubject = `${who} se ha unido a tu equipo`;
        teamOpts = {
          title: teamSubject,
          heading: 'Tienes a alguien nuevo en tu equipo',
          intro: `${who} ha aceptado tu solicitud de unirse a tu equipo. Configura su perfil para que pueda realizar servicios dentro de tu empresa: ponle su horario fijo y los servicios que hace.`,
          cta: { label: `Configurar a ${who}`, url: `${BRAND.site}/empresa` },
          footerNote: 'Hasta que tenga horario fijo y al menos un servicio, GarSer no le asignará trabajos.',
        };
      } else {
        const first = personName.split(' ')[0] || 'hola';
        if (payload.kind === 'days') {
          const dates = (Array.isArray(payload.dates) ? payload.dates : []).map(String).sort();
          const { data: slots } = dates.length
            ? await admin.from('availability').select('date, start_time').eq('gardener_id', member.user_id).eq('is_available', true).in('date', dates)
            : { data: [] };
          const byDate = new Map<string, number[]>();
          ((slots || []) as Array<{ date: string; start_time: string }>).forEach((row) => {
            const d = String(row.date).slice(0, 10);
            byDate.set(d, [...(byDate.get(d) || []), Number(String(row.start_time).slice(0, 2))]);
          });
          teamPairs = dates.map((d) => [
            new Date(`${d}T12:00:00Z`).toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }),
            hoursRanges(byDate.get(d) || []),
          ]);
        } else {
          const { data: rules } = await admin.from('recurring_schedules').select('day_of_week, start_time, end_time').eq('gardener_id', member.user_id);
          teamPairs = weeklySummary((rules || []) as Array<{ day_of_week: number; start_time: string; end_time: string }>);
          if (teamPairs.length === 0) teamPairs = [['Horario fijo', 'Sin días asignados']];
        }
        teamSubject = 'Tienes un nuevo horario publicado';
        teamOpts = {
          title: teamSubject,
          heading: `Hola ${first}`,
          intro: payload.kind === 'days'
            ? `${companyName} ha cambiado tu horario de estos días:`
            : `${companyName} ha publicado tu nuevo horario fijo:`,
          bodyHtml: detailRows(teamPairs),
          cta: { label: 'Ver mi horario', url: `${BRAND.site}/mi-trabajo/horario` },
          footerNote: 'Si algo no te cuadra, habla con tu empresa.',
        };
      }
      const teamHtml = renderBrandedEmail(teamOpts);
      const teamText = renderPlainText({ ...teamOpts, detailPairs: teamPairs });
      if (!SMTP_USER || !SMTP_PASS) {
        console.log('MOCK EMAIL SEND (faltan SMTP_USER/SMTP_PASS):', { to: recipientEmail, type, subject: teamSubject });
      } else {
        const sent = await sendViaBrevo({ to: recipientEmail, subject: teamSubject, html: teamHtml, text: teamText, smtpUser: SMTP_USER, smtpPass: SMTP_PASS });
        if (!sent.ok) throw new Error(sent.error || 'Error sending email via Brevo');
      }
      await pushForEmail(admin, recipientEmail, teamSubject, teamOpts.intro || '', teamOpts.cta?.url);
      return new Response(JSON.stringify({ success: true, sent: 1, mock: !SMTP_USER || !SMTP_PASS }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    } else if (type === 'job_assigned' || type === 'job_unassigned') {
      if (!admin) {
        throw new Error('Faltan secretos de Supabase para autorizar la llamada.');
      }
      const { data: b } = await admin
        .from('bookings')
        .select('id, gardener_id, status, date, start_time, end_date, duration_hours, client_address, services(name), booking_items(position, services(name))')
        .eq('id', bookingId)
        .maybeSingle();
      if (!b) {
        return new Response(JSON.stringify({ error: 'booking_not_found' }), {
          status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      if (!isInternalServiceCaller(req)) {
        const callerToken = presentedToken(req);
        const { data: caller } = callerToken ? await admin.auth.getUser(callerToken) : { data: null };
        if ((caller?.user?.id || '') !== b.gardener_id) {
          return new Response(JSON.stringify({ error: 'Unauthorized' }), {
            status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
      }
      // F4: si el trabajo se cancela, a quien iba se le avisa de que ya no tiene que ir.
      const cancelledJob = type === 'job_unassigned' && ['cancelled', 'expired', 'rejected'].includes(String(b.status));
      if (!['confirmed', 'in_progress'].includes(String(b.status)) && !cancelledJob) {
        return new Response(JSON.stringify({ error: 'booking_not_confirmed' }), {
          status: 409, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      // F6 (D10): un trabajo puede estar repartido por horas entre varias personas.
      // F7: y durar varios días, con varias personas a la vez: las horas van por día.
      const { data: blockRows } = await admin.from('booking_blocks').select('assignee_id, date, hour_block').eq('booking_id', bookingId);
      const hoursByWorker = new Map<string, Map<string, number[]>>();
      ((blockRows || []) as { assignee_id: string; date: string; hour_block: number }[]).forEach((row) => {
        const days = hoursByWorker.get(row.assignee_id) || new Map<string, number[]>();
        const day = String(row.date).slice(0, 10);
        days.set(day, [...(days.get(day) || []), Number(row.hour_block)]);
        hoursByWorker.set(row.assignee_id, days);
      });
      const hoursOn = (workerId: string) => [...(hoursByWorker.get(workerId)?.values() || [])].flat();
      const firstDayHours = new Set(((blockRows || []) as { date: string; hour_block: number }[])
        .filter((row) => String(row.date).slice(0, 10) === String(b.date).slice(0, 10)).map((row) => Number(row.hour_block))).size;
      const multiDay = Boolean(b.end_date && String(b.end_date).slice(0, 10) > String(b.date).slice(0, 10));
      let recipients: string[] = [];
      if (type === 'job_assigned') {
        const only = String(payload.workerId || '');
        recipients = [...hoursByWorker.keys()].filter((id) => !only || id === only);
      } else {
        const candidate = String(payload.workerId || '');
        const { data: member } = await admin
          .from('company_members')
          .select('user_id, companies!inner(provider_user_id)')
          .eq('user_id', candidate)
          .eq('status', 'active')
          .eq('companies.provider_user_id', b.gardener_id)
          .maybeSingle();
        recipients = member && !hoursByWorker.has(candidate) ? [candidate] : [];
      }
      // A uno mismo no se le avisa (el dueño que trabaja y se asigna el trabajo).
      recipients = recipients.filter((id) => id !== b.gardener_id);
      if (recipients.length === 0) {
        return new Response(JSON.stringify({ success: true, skipped: true }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      const { data: company } = await admin.from('gardener_profiles').select('full_name').eq('user_id', b.gardener_id).maybeSingle();
      // deno-lint-ignore no-explicit-any
      const serviceName = serviceLabelOf(b) || 'Trabajo';
      const when = formatBookingWhen(b.date, b.start_time, b.end_date, b.duration_hours);
      const companyName = String(company?.full_name || 'Tu empresa');
      const range = (hours: number[]) => {
        const sorted = [...hours].sort((x, y) => x - y);
        return `${String(sorted[0]).padStart(2, '0')}:00 a ${String(sorted[sorted.length - 1] + 1).padStart(2, '0')}:00`;
      };
      let sentCount = 0;
      for (const workerId of recipients) {
        const { data: userData } = await admin.auth.admin.getUserById(workerId);
        const workerEmail = userData?.user?.email;
        if (!workerEmail) continue;
        const { data: person } = await admin.from('profiles').select('full_name').eq('user_id', workerId).maybeSingle();
        const first = String(person?.full_name || '').split(' ')[0] || 'hola';
        const mine = hoursOn(workerId);
        // «Tu parte»: en varios días, sus días y horas; en un día, si no hace todas las horas.
        const myDays = [...(hoursByWorker.get(workerId)?.entries() || [])].sort(([x], [y]) => x.localeCompare(y));
        const part = multiDay
          ? myDays.map(([day, hours]) => `${new Date(`${day}T12:00:00Z`).toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', timeZone: 'UTC' })} de ${range(hours)}`).join('; ')
          : mine.length && mine.length < firstDayHours ? `de ${range(mine)}` : '';
        const pairs: Array<[string, string]> = type === 'job_assigned'
          ? [['Servicio', serviceName], ['Cuándo', when], ...(part ? [['Tu parte', part] as [string, string]] : []), ['Dónde', String(b.client_address || '')]]
          : [['Servicio', serviceName], ['Cuándo', when]];
        const jobSubject = type === 'job_assigned'
          ? `Nuevo trabajo: ${serviceName}, ${when}`
          : cancelledJob
            ? `Trabajo cancelado: ${serviceName}, ${when}`
            : `Ya no vas a este trabajo: ${serviceName}, ${when}`;
        const jobOpts: Parameters<typeof renderBrandedEmail>[0] = {
          title: jobSubject,
          heading: `Hola ${first}`,
          intro: type === 'job_assigned'
            ? `${companyName} te ha asignado un trabajo.`
            : cancelledJob
              ? `Este trabajo de ${companyName} se ha cancelado. No tienes que ir.`
              : `${companyName} ha pasado este trabajo a otra persona del equipo. No tienes que ir.`,
          bodyHtml: detailRows(pairs),
          cta: { label: 'Ver mis trabajos', url: `${BRAND.site}/mi-trabajo?tab=week` },
          footerNote: type === 'job_assigned' ? 'Si no puedes ir, avisa a tu empresa cuanto antes.' : 'Tus horas de ese día vuelven a estar libres.',
        };
        const jobHtml = renderBrandedEmail(jobOpts);
        const jobText = renderPlainText({ ...jobOpts, detailPairs: pairs });
        if (!SMTP_USER || !SMTP_PASS) {
          console.log('MOCK EMAIL SEND (faltan SMTP_USER/SMTP_PASS):', { to: workerEmail, type, subject: jobSubject });
        } else {
          const sent = await sendViaBrevo({ to: workerEmail, subject: jobSubject, html: jobHtml, text: jobText, smtpUser: SMTP_USER, smtpPass: SMTP_PASS });
          if (!sent.ok) throw new Error(sent.error || 'Error sending email via Brevo');
        }
        await pushForEmail(admin, workerEmail, jobSubject, jobOpts.intro || '', jobOpts.cta?.url);
        sentCount += 1;
      }
      return new Response(JSON.stringify({ success: true, sent: sentCount, mock: !SMTP_USER || !SMTP_PASS }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    } else if (type === 'booking_reschedule_proposed' || type === 'booking_reschedule_answered') {
      if (!admin) {
        throw new Error('Faltan secretos de Supabase para autorizar la llamada.');
      }
      const { data: b } = await admin
        .from('bookings')
        .select('id, client_id, gardener_id, date, start_time, end_date, duration_hours, labour_hours, reschedule_status, proposed_date, proposed_start_time, reschedule_reason, reschedule_proposal_notified_at, reschedule_answer_notified_at, services(name), booking_items(position, services(name))')
        .eq('id', bookingId)
        .maybeSingle();
      if (!b) {
        return new Response(JSON.stringify({ error: 'booking_not_found' }), {
          status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      const callerToken = presentedToken(req);
      const { data: caller } = callerToken ? await admin.auth.getUser(callerToken) : { data: null };
      const callerId = caller?.user?.id || '';
      const proposing = type === 'booking_reschedule_proposed';
      const allowedCaller = isInternalServiceCaller(req) || callerId === (proposing ? b.gardener_id : b.client_id);
      const rightState = proposing
        ? b.reschedule_status === 'pending_client' && !b.reschedule_proposal_notified_at
        : ['accepted', 'rejected'].includes(b.reschedule_status) && !b.reschedule_answer_notified_at;
      if (!allowedCaller) {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), {
          status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      if (!rightState) {
        return new Response(JSON.stringify({ success: true, skipped: true }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      await admin.from('bookings')
        .update(proposing ? { reschedule_proposal_notified_at: new Date().toISOString() } : { reschedule_answer_notified_at: new Date().toISOString() })
        .eq('id', bookingId);

      const { data: company } = await admin.from('gardener_profiles').select('full_name').eq('user_id', b.gardener_id).maybeSingle();
      const companyName = String(company?.full_name || 'Tu empresa');
      // deno-lint-ignore no-explicit-any
      const serviceName = serviceLabelOf(b) || 'Servicio';
      // H-44: con la hora de fin. En equipo o varios días el fin se recalcula al aceptar: solo el inicio.
      const simpleShape = !b.labour_hours && !(b.end_date && String(b.end_date) > String(b.date));
      const proposedWhen = formatBookingDate(b.proposed_date, b.proposed_start_time, simpleShape ? b.duration_hours : null);
      const outbox: Array<{ userId: string; subject: string; intro: string; pairs: Array<[string, string]>; cta: { label: string; url: string } }> = [];
      if (proposing) {
        outbox.push({
          userId: b.client_id,
          subject: `${companyName} te propone otra fecha para tu ${serviceName.toLowerCase()}`,
          intro: `${companyName} te propone cambiar la fecha de tu servicio. Puedes aceptarla o mantener la que tenías.`,
          pairs: [
            ['Servicio', serviceName],
            ['Ahora', formatBookingWhen(b.date, b.start_time, b.end_date, b.duration_hours)],
            ['Propuesta', proposedWhen],
            ...(b.reschedule_reason ? [['Motivo', String(b.reschedule_reason)] as [string, string]] : []),
          ],
          cta: { label: 'Ver la propuesta', url: `${BRAND.site}/bookings` },
        });
      } else {
        const accepted = b.reschedule_status === 'accepted';
        outbox.push({
          userId: b.gardener_id,
          subject: accepted ? `El cliente acepta la nueva fecha: ${proposedWhen}` : 'El cliente mantiene la fecha de su servicio',
          intro: accepted
            ? 'El cliente ha aceptado el cambio de fecha. Ya está movido en tu agenda.'
            : 'El cliente prefiere mantener la fecha que tenía. No ha cambiado nada.',
          pairs: [['Servicio', serviceName], ['Fecha', formatBookingWhen(b.date, b.start_time, b.end_date, b.duration_hours)]],
          cta: { label: 'Ver la agenda', url: `${BRAND.site}/empresa` },
        });
        if (accepted) {
          const { data: blockRows } = await admin.from('booking_blocks').select('assignee_id').eq('booking_id', bookingId);
          // PH-08: quien ENTRA con el cambio (otra persona pasa a hacerlo) ya recibe «Nuevo trabajo»
          // con la fecha nueva; este aviso es para quien ya iba y sigue yendo. Los dos se apuntan
          // en la misma transacción que la aceptación, así que tienen la misma hora en la cola.
          const { data: answeredRow } = await admin.from('notification_outbox')
            .select('created_at').eq('booking_id', bookingId).eq('type', 'booking_reschedule_answered')
            .order('created_at', { ascending: false }).limit(1).maybeSingle();
          const newcomers = new Set<string>();
          if (answeredRow?.created_at) {
            const { data: assignedRows } = await admin.from('notification_outbox')
              .select('payload').eq('booking_id', bookingId).eq('type', 'job_assigned').gte('created_at', answeredRow.created_at);
            for (const row of (assignedRows || []) as { payload?: { workerId?: string } }[]) {
              if (row.payload?.workerId) newcomers.add(String(row.payload.workerId));
            }
          }
          const workers = [...new Set(((blockRows || []) as { assignee_id: string }[]).map((r) => r.assignee_id))]
            .filter((id) => id !== b.gardener_id && !newcomers.has(id));
          workers.forEach((workerId) => outbox.push({
            userId: workerId,
            subject: `Tu trabajo cambia de fecha: ${serviceName}, ${proposedWhen}`,
            intro: `${companyName}: el cliente ha aceptado mover este trabajo. Ahora es en esta fecha.`,
            pairs: [['Servicio', serviceName], ['Cuándo', proposedWhen]],
            cta: { label: 'Ver mis trabajos', url: `${BRAND.site}/mi-trabajo?tab=week` },
          }));
        }
      }

      let sentCount = 0;
      for (const item of outbox) {
        const { data: userData } = await admin.auth.admin.getUserById(item.userId);
        const email = userData?.user?.email;
        if (!email) continue;
        const { data: person } = await admin.from('profiles').select('full_name').eq('user_id', item.userId).maybeSingle();
        const first = String(person?.full_name || '').split(' ')[0] || 'hola';
        const itemOpts: Parameters<typeof renderBrandedEmail>[0] = {
          title: item.subject,
          heading: `Hola ${first}`,
          intro: item.intro,
          bodyHtml: detailRows(item.pairs),
          cta: item.cta,
        };
        if (!SMTP_USER || !SMTP_PASS) {
          console.log('MOCK EMAIL SEND (faltan SMTP_USER/SMTP_PASS):', { to: email, type, subject: item.subject });
        } else {
          const sent = await sendViaBrevo({
            to: email, subject: item.subject, html: renderBrandedEmail(itemOpts), text: renderPlainText({ ...itemOpts, detailPairs: item.pairs }),
            smtpUser: SMTP_USER, smtpPass: SMTP_PASS,
          });
          if (!sent.ok) throw new Error(sent.error || 'Error sending email via Brevo');
        }
        await pushForEmail(admin, email, item.subject, item.intro, item.cta?.url);
        sentCount += 1;
      }
      return new Response(JSON.stringify({ success: true, sent: sentCount, mock: !SMTP_USER || !SMTP_PASS }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    } else {
      // ---- Contrato LEGACY: RETIRADO (paso 9) ----
      // Aceptaba `user_id` + textos libres (`serviceName`, `dateText`, `priceText`) de
      // cualquier usuario autenticado. Como registrarse es gratis y abierto, eso era un relay
      // de phishing: cualquiera podía mandar a cualquier otro usuario un correo con la
      // plantilla y el remitente de GarSer, y con el contenido que quisiera dentro.
      //
      // Existía solo como red durante la ventana de despliegue, para navegadores con la SPA
      // anterior en caché. Ese contrato ya no lo usa nadie del front, y el coste de mantenerlo
      // era dejar la puerta abierta. Ahora falla de forma segura: sin email, en vez de un email
      // que no deberíamos mandar.
      return new Response(JSON.stringify({
        error: 'unsupported_email_type',
        message: 'Tipo de email no soportado. Los avisos de reserva requieren bookingId.',
      }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    if (!to) {
      throw new Error('Recipient email (to) is required or could not be found via user_id');
    }

    let subject = '';
    let opts: Parameters<typeof renderBrandedEmail>[0];
    let detailPairs: Array<[string, string]> = [];

    if (type === 'gardener_approved') {
      subject = '¡Bienvenido a GarSer! Tu solicitud ha sido aceptada';
      opts = {
        title: subject,
        heading: `¡Enhorabuena, ${name}!`,
        intro: 'Tu solicitud para unirte a GarSer como jardinero ha sido aceptada. Ya puedes acceder a tu panel para configurar tus precios y tu disponibilidad y empezar a recibir reservas.',
        cta: { label: 'Acceder a mi panel', url: data?.loginUrl || `${BRAND.site}/dashboard` },
        footerNote: 'Si tienes cualquier duda, responde a este correo y te ayudamos.',
      };
    } else if (type === 'gardener_rejected') {
      subject = 'Actualización sobre tu solicitud en GarSer';
      detailPairs = data?.reason ? [['Motivo', data.reason]] : [];
      opts = {
        title: subject,
        heading: `Hola ${name}`,
        intro: 'Gracias por tu interés en unirte a GarSer. Hemos revisado tu solicitud y por ahora no podemos aceptarla por el siguiente motivo:',
        bodyHtml: detailPairs.length ? detailRows(detailPairs) : '',
        cta: { label: 'Volver a solicitar', url: data?.applyUrl || `${BRAND.site}/apply` },
        footerNote: 'Este rechazo no es definitivo: puedes corregir la información y volver a enviar tu solicitud.',
      };
    } else if (type === 'provider_suspended') {
      subject = 'Tu cuenta de GarSer está suspendida';
      opts = {
        title: subject,
        heading: `Hola ${name}`,
        intro: 'Hemos suspendido tu cuenta: mientras tanto no recibirás reservas nuevas. Las reservas que ya tienes citadas siguen su curso: hazlas, cóbralas y valóralas como siempre.',
        cta: { label: 'Ver mi panel', url: confirmUrl || `${BRAND.site}/dashboard` },
        footerNote: 'Si crees que es un error, responde a este correo y lo revisamos.',
      };
    } else if (type === 'provider_reactivated') {
      subject = 'Tu cuenta de GarSer vuelve a estar activa';
      opts = {
        title: subject,
        heading: `Hola ${name}`,
        intro: 'Tu cuenta vuelve a estar activa: ya puedes recibir reservas nuevas. Revisa tu disponibilidad y tus precios para que los clientes te encuentren.',
        cta: { label: 'Ver mi panel', url: confirmUrl || `${BRAND.site}/dashboard` },
        footerNote: 'Gracias por tu paciencia.',
      };
    } else if (type === 'company_approved') {
      subject = 'Tu empresa ya está dada de alta en GarSer';
      opts = {
        title: subject,
        heading: `¡Enhorabuena, ${name}!`,
        intro: 'Hemos revisado tu solicitud y tu empresa ya forma parte de GarSer. Entra en tu panel para configurar tus servicios y precios e invitar a tu equipo.',
        cta: { label: 'Ir a mi empresa', url: `${BRAND.site}/empresa` },
        footerNote: 'Si tienes cualquier duda, responde a este correo y te ayudamos.',
      };
    } else if (type === 'company_rejected') {
      subject = 'Actualización sobre la solicitud de tu empresa en GarSer';
      detailPairs = companyReason ? [['Motivo', companyReason]] : [];
      opts = {
        title: subject,
        heading: `Hola ${name}`,
        intro: 'Gracias por tu interés en GarSer. Hemos revisado la solicitud de tu empresa y por ahora no podemos aceptarla por el siguiente motivo:',
        bodyHtml: detailPairs.length ? detailRows(detailPairs) : '',
        cta: { label: 'Corregir y enviar de nuevo', url: `${BRAND.site}/empresa/estado` },
        footerNote: 'No es definitivo: puedes corregir la información y volver a enviar tu solicitud.',
      };
    } else if (type === 'company_invitation' && invitation) {
      const expires = new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'long', timeZone: 'Europe/Madrid' })
        .format(new Date(invitation.expires_at));
      // H-39: dirigido al EMPLEADO, con los pasos de la página (D21: contraseña en la invitación).
      const copy = invitationEmailCopy({ companyName: invitation.company_name, email: to, expiresLabel: expires });
      subject = copy.subject;
      detailPairs = copy.steps;
      opts = {
        title: subject,
        heading: copy.heading,
        intro: copy.intro,
        bodyHtml: detailRows(copy.steps),
        // La página es inerte para los escáneres de enlaces: unirse exige escribir una contraseña
        // (o entrar) y pulsar un botón.
        cta: { label: copy.ctaLabel, url: `${BRAND.site}/invitacion?token=${encodeURIComponent(invitation.token)}` },
        footerNote: copy.footerNote,
      };
    } else if (type === 'booking_accepted') {
      subject = '¡Tu reserva en GarSer ha sido aceptada!';
      detailPairs = bookingPairs;
      opts = {
        title: subject,
        heading: `¡Buenas noticias, ${name}!`,
        intro: `${counterpartName || 'El profesional'} ha aceptado tu reserva. Todo listo:`,
        bodyHtml: detailPairs.length ? detailRows(detailPairs) : '',
        cta: { label: 'Ver mi reserva', url: `${BRAND.site}/bookings` },
        footerNote: bookingFeeNote || 'Puedes hablar con el profesional desde el chat de la reserva.',
      };
    } else if (type === 'booking_rejected') {
      subject = 'Tu solicitud de reserva no ha podido ser aceptada';
      detailPairs = bookingPairs;
      opts = {
        title: subject,
        heading: `Hola ${name}`,
        intro: `${counterpartName || 'El profesional'} no ha podido aceptar tu solicitud de reserva. No se te cobrará nada.`,
        bodyHtml: detailPairs.length ? detailRows(detailPairs) : '',
        cta: { label: 'Buscar otro profesional', url: `${BRAND.site}/reserva` },
        footerNote: 'Puedes repetir la reserva y elegir otro profesional que esté disponible en la fecha que prefieras.',
      };
    } else if (type === 'booking_cancelled') {
      subject = 'Reserva cancelada en GarSer';
      detailPairs = bookingPairs;
      opts = {
        title: subject,
        heading: `Hola ${name}`,
        intro: cancellation?.intro || 'Esta reserva ha quedado cancelada:',
        bodyHtml: detailPairs.length ? detailRows(detailPairs) : '',
        cta: { label: 'Ver mis reservas', url: `${BRAND.site}/bookings` },
        footerNote: cancellation?.footerNote || (data?.reason ? `Motivo: ${data.reason}` : ''),
      };
    } else if (type === 'booking_review_request') {
      subject = '¿Qué tal ha ido el servicio?';
      detailPairs = bookingPairs;
      opts = {
        title: subject,
        heading: `Hola ${name}`,
        intro: `${counterpartName || 'El profesional'} ha dado por finalizado el servicio. Tu valoración ayuda a otros clientes a elegir bien, y al profesional a que le encuentren.`,
        bodyHtml: detailPairs.length ? detailRows(detailPairs) : '',
        // Enlace profundo: abre el formulario sobre ESTA reserva en vez de dejar al cliente
        // en la lista buscandola.
        cta: { label: 'Dejar mi valoración', url: `${BRAND.site}/bookings?review=${bookingId}` },
        footerNote: 'Solo te llevará un minuto. Puedes editarla durante las 48 horas siguientes.',
      };
    } else if (onSitePriceChange && type !== 'booking_price_change_accepted') {
      const copy = onSitePriceChangeCopy(
        type === 'booking_price_change_proposed' ? 'proposed' : type === 'booking_price_change_rejected' ? 'rejected' : 'expired',
        { counterpartName, feePaid: !bookingFeeWaived },
      );
      subject = copy.subject;
      detailPairs = bookingPairs;
      opts = {
        title: subject,
        heading: `Hola ${name}`,
        intro: copy.intro,
        bodyHtml: detailPairs.length ? detailRows(detailPairs) : '',
        cta: { label: type === 'booking_price_change_proposed' ? 'Responder ahora' : 'Ver la reserva', url: `${BRAND.site}/bookings` },
        footerNote: copy.footerNote,
      };
    } else if (type === 'booking_price_change_proposed') {
      subject = durationOnly ? 'El profesional propone cambiar la duración de tu reserva' : 'El profesional propone un nuevo precio para tu reserva';
      detailPairs = bookingPairs;
      opts = {
        title: subject,
        heading: `Hola ${name}`,
        intro: durationOnly
          ? `${counterpartName || 'El profesional'} ha propuesto cambiar la duración de tu servicio; el precio no cambia. Revísalo y decide si lo aceptas; hasta entonces la reserva sigue como está.`
          : `${counterpartName || 'El profesional'} ha propuesto un nuevo precio para tu reserva. Revísalo y decide si lo aceptas; hasta entonces la reserva mantiene el precio actual.`,
        bodyHtml: detailPairs.length ? detailRows(detailPairs) : '',
        cta: { label: 'Revisar la propuesta', url: `${BRAND.site}/bookings` },
        footerNote: bookingFeeWaived
          ? 'Si no respondes, la propuesta caduca y la reserva sigue con el precio original.'
          : 'Los gastos de gestión que ya abonaste no cambian. Si no respondes, la propuesta caduca y la reserva sigue con el precio original.',
      };
    } else if (type === 'booking_price_change_accepted') {
      // H-40: vale para precio, duración o las dos (tras aceptar ya no consta qué cambió).
      subject = 'El cliente ha aceptado tu propuesta';
      detailPairs = bookingPairs;
      opts = {
        title: subject,
        heading: `Buenas noticias, ${name}`,
        intro: `${counterpartName || 'El cliente'} ha aceptado tu propuesta. La reserva queda confirmada así:`,
        bodyHtml: detailPairs.length ? detailRows(detailPairs) : '',
        cta: { label: 'Ver la reserva', url: `${BRAND.site}/bookings` },
        footerNote: bookingFeeNote,
      };
    } else if (type === 'booking_price_change_rejected') {
      // R-17: rechazar la propuesta CANCELA la solicitud (respond_booking_price_change). Antes el
      // correo decía «La reserva continúa con el precio original», y el jardinero la esperaba.
      subject = 'El cliente no ha aceptado tu propuesta';
      detailPairs = bookingPairs;
      opts = {
        title: subject,
        heading: `Hola ${name}`,
        intro: `${counterpartName || 'El cliente'} no ha aceptado tu propuesta de cambio, así que esta solicitud queda cancelada y sus horas vuelven a estar libres en tu agenda:`,
        bodyHtml: detailPairs.length ? detailRows(detailPairs) : '',
        cta: { label: 'Ver mis reservas', url: `${BRAND.site}/bookings` },
        footerNote: 'Al cliente no se le cobra nada. Si quiere, puede volver a reservar con las condiciones que acordéis.',
      };
    } else if (type === 'booking_price_change_expired') {
      subject = 'La propuesta de cambio de precio ha caducado';
      detailPairs = bookingPairs;
      opts = {
        title: subject,
        heading: `Hola ${name}`,
        intro: 'Tu propuesta de cambio de precio o duración ha caducado sin respuesta del cliente. La solicitud sigue pendiente con su precio y su duración originales:',
        bodyHtml: detailPairs.length ? detailRows(detailPairs) : '',
        cta: { label: 'Ver la solicitud', url: `${BRAND.site}/bookings` },
        footerNote: 'Puedes aceptarla tal cual, rechazarla o enviar otra propuesta. Si hace falta, acordadlo por el chat.',
      };
    } else if (type === 'booking_client_confirmation_request') {
      // El unico correo del que depende que NO se cobre un servicio no prestado: si el cliente
      // no responde, la reserva se da por completada. Por eso la fecha limite se imprime
      // explicita y sale tal cual de la columna que aplica el reloj, sin recalcularla aqui.
      const deadline = formatBookingDate(
        deadlineAt ? deadlineAt.slice(0, 10) : null,
        deadlineAt ? deadlineAt.slice(11, 19) : null,
      );
      subject = '¿Se hizo el trabajo? Confírmalo, por favor';
      detailPairs = [...bookingPairs, ['Puedes responder hasta', deadline]];
      opts = {
        title: subject,
        heading: `Hola ${name}`,
        intro: `¿${counterpartName || 'El profesional'} hizo el trabajo? Confírmalo y cerramos la reserva.`,
        bodyHtml: detailRows(detailPairs),
        cta: confirmUrl
          ? { label: 'Sí, el trabajo se hizo', url: confirmUrl }
          : { label: 'Confirmar en la app', url: `${BRAND.site}/bookings` },
        secondaryCta: { label: 'Ver la reserva en la app', url: `${BRAND.site}/bookings` },
        footerNote: `Si no nos dices nada antes del ${deadline}, daremos el servicio por completado${bookingFeeWaived ? '' : ' y los gastos de gestión quedarán cobrados'}. ¿Algo no fue bien? Abre una incidencia desde la app y lo revisamos.`,
      };
    } else if (type === 'booking_incident_received') {
      subject = 'Hemos recibido tu incidencia';
      detailPairs = bookingPairs;
      opts = {
        title: subject,
        heading: `Hola ${name}`,
        intro: 'Hemos recibido lo que nos cuentas y lo estamos revisando. Te escribiremos en cuanto tengamos una respuesta.',
        bodyHtml: detailPairs.length ? detailRows(detailPairs) : '',
        cta: { label: 'Ver mi incidencia', url: `${BRAND.site}/bookings` },
        footerNote: bookingFeeWaived
          ? 'Mientras la revisamos, esta reserva no se cerrará de forma automática.'
          : 'Mientras la revisamos, esta reserva no se cerrará ni se cobrará de forma automática.',
      };
    } else if (type === 'booking_incident_opened') {
      // Qué ha contado el cliente: sale de la incidencia (la última abierta de esta reserva), nunca
      // del navegador. Sin el motivo el profesional no puede preparar su versión.
      const { data: incident } = admin
        ? await admin
          .from('booking_incidents')
          .select('kind, description')
          .eq('booking_id', bookingId)
          .eq('reporter_role', 'client')
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle()
        : { data: null };
      const kindLabel = INCIDENT_KIND_LABELS_FOR_EMAIL[String(incident?.kind || '')] || 'Problema con el servicio';
      const description = String(incident?.description || '').trim();
      subject = 'Un cliente ha abierto una incidencia sobre tu trabajo';
      detailPairs = [...bookingPairs, ['Motivo', kindLabel], ...(description ? [['Lo que cuenta', description.length > 400 ? `${description.slice(0, 400)}…` : description] as [string, string]] : [])];
      opts = {
        title: subject,
        heading: `Hola ${name}`,
        intro: `${counterpartName || 'El cliente'} ha abierto una incidencia sobre esta reserva. La revisa el equipo de GarSer y tu versión es importante para decidir: cuéntanosla desde la app.`,
        bodyHtml: detailRows(detailPairs),
        cta: { label: 'Contar mi versión', url: `${BRAND.site}/bookings` },
        footerNote: 'Mientras la revisamos, esta reserva no se cierra ni se cobra de forma automática. Te avisaremos de lo que decidamos.',
      };
    } else if (type === 'booking_incident_resolved') {
      subject = 'Ya hemos revisado tu incidencia';
      detailPairs = bookingPairs;
      opts = {
        title: subject,
        heading: `Hola ${name}`,
        intro: 'Hemos terminado de revisar tu incidencia. Puedes ver el detalle y lo que hemos decidido en la app.',
        bodyHtml: detailPairs.length ? detailRows(detailPairs) : '',
        cta: { label: 'Ver el detalle', url: `${BRAND.site}/bookings` },
        footerNote: bookingFeeWaived
          ? 'Si necesitas algo más, escríbenos desde la app.'
          : 'Si hemos devuelto los gastos de gestión, tu banco puede tardar entre 5 y 10 días hábiles en reflejarlo.',
      };
    } else {
      throw new Error('Invalid email type');
    }

    const html = renderBrandedEmail(opts);
    const text = renderPlainText({ ...opts, detailPairs });

    if (!SMTP_USER || !SMTP_PASS) {
      // Solo en local (sin credenciales): con el encabezado y la primera línea, para que las
      // baterías comprueben el texto (PH-15: el nombre).
      console.log('MOCK EMAIL SEND (faltan SMTP_USER/SMTP_PASS):', { to, type, subject, heading: opts.heading, intro: opts.intro });
      await pushForEmail(admin, to, subject, opts.intro || '', opts.cta?.url);
      return new Response(JSON.stringify({ success: true, mock: true }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const sent = await sendViaBrevo({ to, subject, html, text, smtpUser: SMTP_USER, smtpPass: SMTP_PASS });
    if (!sent.ok) {
      throw new Error(sent.error || 'Error sending email via Brevo');
    }
    await pushForEmail(admin, to, subject, opts.intro || '', opts.cta?.url);

    return new Response(JSON.stringify({ success: true }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('Error sending email:', error);
    return new Response(JSON.stringify({ error: error instanceof Error ? error.message : 'unknown' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
