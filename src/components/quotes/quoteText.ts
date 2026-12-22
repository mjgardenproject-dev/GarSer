import type { QuoteRequest } from '../../utils/quoteRequestService';
import type { QuoteRequestStatus } from '../../shared/quoteModeCore';

/** «hoy a las 13:20», «mañana a las 9:00», «el martes 29 de diciembre a las 13:20». */
export function formatMoment(iso: string | null | undefined, now: Date = new Date()): string {
  const date = new Date(iso || '');
  if (Number.isNaN(date.getTime())) return '';
  const day = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const days = Math.round((day(date) - day(now)) / 86_400_000);
  const time = new Intl.DateTimeFormat('es-ES', { hour: 'numeric', minute: '2-digit' }).format(date);
  if (days === 0) return `hoy a las ${time}`;
  if (days === 1) return `mañana a las ${time}`;
  if (days === -1) return `ayer a las ${time}`;
  return `el ${new Intl.DateTimeFormat('es-ES', { weekday: 'long', day: 'numeric', month: 'long' }).format(date).replace(',', '')} a las ${time}`;
}

export type QuoteTone = 'waiting' | 'action' | 'done' | 'closed';

export const QUOTE_TONE_CLASS: Record<QuoteTone, string> = {
  waiting: 'bg-amber-100 text-amber-900',
  action: 'bg-green-100 text-green-900',
  done: 'bg-green-100 text-green-900',
  closed: 'bg-gray-100 text-gray-700',
};

const CLIENT_LABEL: Record<QuoteRequestStatus, [string, QuoteTone]> = {
  sent: ['Esperando respuesta', 'waiting'],
  quoted: ['Presupuesto recibido', 'action'],
  booked: ['Reservado', 'done'],
  rejected: ['No puede hacerlo', 'closed'],
  expired: ['No contestó a tiempo', 'closed'],
  declined: ['Rechazado por ti', 'closed'],
  quote_expired: ['Presupuesto caducado', 'closed'],
  withdrawn: ['Retirado', 'closed'],
};
const PROVIDER_LABEL: Record<QuoteRequestStatus, [string, QuoteTone]> = {
  sent: ['Por contestar', 'action'],
  quoted: ['Enviado, espera al cliente', 'waiting'],
  booked: ['Reservado', 'done'],
  rejected: ['Lo rechazaste', 'closed'],
  expired: ['Se pasó el plazo', 'closed'],
  declined: ['El cliente no lo aceptó', 'closed'],
  quote_expired: ['El cliente no contestó', 'closed'],
  withdrawn: ['El cliente lo retiró', 'closed'],
};

const ADMIN_LABEL: Record<QuoteRequestStatus, [string, QuoteTone]> = {
  sent: ['Espera al profesional', 'waiting'],
  quoted: ['Espera al cliente', 'waiting'],
  booked: ['Reservado', 'done'],
  rejected: ['Rechazada por el profesional', 'closed'],
  expired: ['El profesional no contestó', 'closed'],
  declined: ['El cliente no lo aceptó', 'closed'],
  quote_expired: ['El cliente no contestó', 'closed'],
  withdrawn: ['Retirada por el cliente', 'closed'],
};

export function quoteStatusLabel(request: Pick<QuoteRequest, 'status' | 'viewer'>): { text: string; tone: QuoteTone } {
  const labels = { provider: PROVIDER_LABEL, admin: ADMIN_LABEL, client: CLIENT_LABEL }[request.viewer] ?? CLIENT_LABEL;
  const [text, tone] = labels[request.status];
  return { text, tone };
}

export const quoteServiceNames = (request: Pick<QuoteRequest, 'items'>): string => {
  const names = request.items.map((item) => item.serviceName);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}` : names[0] || 'Servicio';
};
