// Avisos de los servicios por presupuesto (2026-12-22). Sin dependencias de Deno: lo usa
// send-email-notification y lo prueba vitest (src/shared/quoteEmailCopy.test.ts).
//
// El contenido viaja dentro del aviso (lo apunta la base de datos en la misma transacción). La plantilla
// de marca escapa el texto: aquí va tal cual.

import { quoteCloseReasonForClient } from '../../../src/shared/quoteModeCore.ts';

export const QUOTE_EMAIL_TYPES = [
  // Al profesional
  'quote_request_new', 'quote_request_reminder', 'quote_request_missed', 'quote_request_withdrawn',
  'quote_request_declined', 'quote_request_not_booked', 'quote_mode_enabled', 'quote_mode_needs_rate',
  // Al cliente
  'quote_request_answered', 'quote_request_rejected', 'quote_request_expired', 'quote_request_expiring', 'quote_request_quote_expired',
] as const;
export type QuoteEmailType = (typeof QUOTE_EMAIL_TYPES)[number];
export const isQuoteEmailType = (type: unknown): type is QuoteEmailType => (QUOTE_EMAIL_TYPES as readonly unknown[]).includes(type);

/** El estado en el que tiene que seguir la solicitud para que el aviso aún sea verdad al enviarse. */
export const QUOTE_EMAIL_REQUIRED_STATUS: Partial<Record<QuoteEmailType, string>> = {
  quote_request_new: 'sent', quote_request_reminder: 'sent', quote_request_answered: 'quoted', quote_request_expiring: 'quoted',
};

export interface QuoteEmailPayload {
  request_id?: string;
  service_label?: string | null;
  client_name?: string | null;
  provider_name?: string | null;
  area_label?: string | null;
  respond_by?: string | null;
  valid_until?: string | null;
  total_price?: number | null;
  estimated_hours?: number | null;
  close_reason?: string | null;
  close_message?: string | null;
  hourly_rate?: number | null;
}

export interface QuoteEmailCopy {
  subject: string;
  heading: string;
  intro: string;
  pairs: Array<[string, string]>;
  ctaLabel: string;
  ctaPath: string;
  footerNote: string;
}

const text = (value: unknown, fallback: string) => String(value ?? '').trim() || fallback;
const euro = (value: unknown) => `${Number(value || 0).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;

/** «miércoles, 23 de diciembre a las 12:50», hora de España. */
export function quoteMomentLabel(iso: string | null | undefined): string {
  const date = iso ? new Date(iso) : null;
  if (!date || Number.isNaN(date.getTime())) return '';
  const day = date.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Europe/Madrid' });
  const time = date.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Europe/Madrid' });
  return `${day} a las ${time}`;
}

export function quoteEmailCopy(type: QuoteEmailType, payload: QuoteEmailPayload, options: { name?: string | null; isCompany?: boolean } = {}): QuoteEmailCopy {
  const firstName = text(options.name, '').split(/\s+/)[0];
  const heading = firstName ? `Hola ${firstName}` : 'Hola';
  const service = text(payload.service_label, 'tu jardín');
  const client = text(payload.client_name, 'Un cliente');
  const provider = text(payload.provider_name, 'El profesional');
  const respondBy = quoteMomentLabel(payload.respond_by);
  const validUntil = quoteMomentLabel(payload.valid_until);
  const page = `/presupuestos/${encodeURIComponent(text(payload.request_id, ''))}`;
  const asked: Array<[string, string]> = [['Servicio', service], ...(payload.area_label ? [['Zona', payload.area_label] as [string, string]] : [])];
  const quoted: Array<[string, string]> = [['Servicio', service], ['Precio del trabajo', euro(payload.total_price)], ['Tiempo de trabajo', `${Number(payload.estimated_hours || 0)} h`]];
  const again = { ctaLabel: 'Pedírselo a otro profesional', ctaPath: page, footerNote: 'No tienes que volver a subir las fotos: las guardamos 30 días.' };
  const setup = options.isCompany ? '/empresa/configuracion?tab=services' : '/dashboard?tab=services';

  switch (type) {
    case 'quote_request_new':
      return {
        subject: `${client} te pide un presupuesto`, heading,
        intro: `${client} te ha mandado las fotos de su jardín. Míralas y pon las horas: el precio sale solo con tu tarifa. Tienes 24 horas.`,
        pairs: [...asked, ['Contesta antes del', respondBy]],
        ctaLabel: 'Ver las fotos y contestar', ctaPath: page,
        footerNote: 'Si no puedes hacerlo, dilo en la misma página: así podrá pedírselo a otro cuanto antes.',
      };
    case 'quote_request_reminder':
      return {
        subject: `Te quedan menos de 4 horas para contestar a ${client}`, heading,
        intro: `${client} sigue esperando tu presupuesto. Si no contestas a tiempo, la solicitud se cierra y podrá pedírselo a otro.`,
        pairs: [...asked, ['Contesta antes del', respondBy]],
        ctaLabel: 'Contestar ahora', ctaPath: page,
        footerNote: 'Si no puedes hacerlo, recházala en la misma página.',
      };
    case 'quote_request_missed':
      return {
        subject: `Se ha cerrado la solicitud de ${client}`, heading,
        intro: `Han pasado las 24 horas sin respuesta y la solicitud de ${client} se ha cerrado.`,
        pairs: asked, ctaLabel: 'Ver mis solicitudes', ctaPath: options.isCompany ? '/empresa/solicitudes' : '/dashboard?tab=requests',
        footerNote: 'Activa las notificaciones en el móvil para no perderte la próxima.',
      };
    case 'quote_request_withdrawn':
      return {
        subject: `${client} ha retirado su solicitud`, heading,
        intro: `${client} ha retirado la solicitud de presupuesto. No tienes que hacer nada.`,
        pairs: asked, ctaLabel: 'Ver la solicitud', ctaPath: page, footerNote: '',
      };
    case 'quote_request_declined':
      return {
        subject: `${client} no sigue adelante con tu presupuesto`, heading,
        intro: `${client} ha visto tu presupuesto y ha preferido no reservarlo. No tienes que hacer nada.`,
        pairs: quoted, ctaLabel: 'Ver el presupuesto', ctaPath: page, footerNote: '',
      };
    case 'quote_request_not_booked':
      return {
        subject: `Ha caducado tu presupuesto para ${client}`, heading,
        intro: `Han pasado los 7 días que valía y ${client} no lo ha reservado. No tienes que hacer nada.`,
        pairs: quoted, ctaLabel: 'Ver el presupuesto', ctaPath: page, footerNote: '',
      };
    case 'quote_mode_enabled':
      return {
        subject: `Ahora tú pones el precio en «${service}»`, heading,
        intro: `Estamos mejorando «${service}». De momento recibirás las fotos del jardín del cliente y tú le das el precio y el tiempo estimado. Hemos copiado tu precio por hora: comprueba que es correcto.`,
        pairs: payload.hourly_rate ? [['Tu precio por hora', euro(payload.hourly_rate)]] : [],
        ctaLabel: 'Revisar mi precio', ctaPath: setup,
        footerNote: 'No hemos borrado tus precios anteriores: siguen guardados para cuando el servicio vuelva a la normalidad.',
      };
    case 'quote_mode_needs_rate':
      return {
        subject: `Pon tu precio por hora en «${service}»`, heading,
        intro: `Estamos mejorando «${service}». De momento recibirás las fotos del jardín del cliente y tú le das el precio y el tiempo estimado. Hasta que pongas tu precio por hora, los clientes no te verán en este servicio.`,
        pairs: [], ctaLabel: 'Poner mi precio por hora', ctaPath: setup,
        footerNote: 'No hemos borrado tus precios anteriores: siguen guardados para cuando el servicio vuelva a la normalidad.',
      };
    case 'quote_request_answered':
      return {
        subject: `${provider} te ha enviado el presupuesto: ${euro(payload.total_price)}`, heading,
        intro: `${provider} ha visto tus fotos y ya tienes el precio. Si te encaja, elige día y hora entre sus huecos libres.`,
        pairs: [...quoted, ['Resérvalo antes del', validUntil]],
        ctaLabel: 'Ver el presupuesto', ctaPath: page,
        footerNote: 'Los gastos de gestión de GarSer van aparte y los verás antes de pagar. Hasta que reserves no te guardamos ningún hueco.',
      };
    case 'quote_request_rejected':
      return {
        subject: `${provider} no puede hacer este trabajo`, heading,
        intro: payload.close_reason === 'provider_unavailable'
          ? `${provider} ya no acepta reservas en GarSer, así que hemos cerrado tu solicitud. No se te ha cobrado nada.`
          : `${provider} ha visto tu solicitud y no puede hacerlo. No se te ha cobrado nada.`,
        pairs: [['Servicio', service], ['Motivo', quoteCloseReasonForClient(payload.close_reason, payload.close_message)]],
        ...again,
      };
    case 'quote_request_expired':
      return {
        subject: `${provider} no ha contestado a tiempo`, heading,
        intro: `Han pasado 24 horas y ${provider} no ha contestado a tu solicitud. No se te ha cobrado nada. Puedes mandársela a otro profesional.`,
        pairs: [['Servicio', service]], ...again,
      };
    case 'quote_request_expiring':
      return {
        subject: 'Tu presupuesto caduca mañana', heading,
        intro: `El presupuesto de ${provider} deja de valer en menos de 24 horas. Si te encaja, elige día y hora.`,
        pairs: [...quoted, ['Vale hasta el', validUntil]],
        ctaLabel: 'Elegir día y hora', ctaPath: page, footerNote: 'Si no lo reservas no pasa nada: no se te cobra.',
      };
    case 'quote_request_quote_expired':
    default:
      return {
        subject: `Ha caducado el presupuesto de ${provider}`, heading,
        intro: `Han pasado los 7 días que valía el presupuesto de ${provider}. No se te ha cobrado nada. Si todavía lo necesitas, puedes pedírselo a otro profesional.`,
        pairs: [['Servicio', service]], ...again,
      };
  }
}
