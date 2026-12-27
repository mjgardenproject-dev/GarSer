import React from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ChevronRight, Clock } from 'lucide-react';
import { format, parseISO } from 'date-fns';
import { es } from 'date-fns/locale';
import { formatEuro, getBookingAmounts, type BookingAmountsRow } from '../../shared/bookingAmounts';
import { getBookingStatusLabel, getBookingStatusTone } from '../../shared/bookingStatus';
import { bookingServiceLabel } from '../../utils/bookingServiceLabel';
import { formatDateRange, teamShape } from '../../utils/jobShape';
import { requestDeadline } from '../../utils/requestDeadline';
import type { BookingWorker } from '../../hooks/useBookingWorkers';
import BookingWorkerLine from '../empresa/BookingWorkerLine';

// Tarjetas cortas de una solicitud y de un trabajo: lo justo para reconocerlo. Tocarla abre su pantalla, donde
// está todo lo que se puede hacer (2026-12-27, menú único para profesionales).

export interface WorkRow extends BookingAmountsRow {
  id: string;
  date: string;
  start_time?: string | null;
  start_hour?: number;
  duration_hours?: number | null;
  client_address?: string | null;
  status?: string | null;
  created_at?: string;
  services?: { name?: string } | null;
  client_profile?: { full_name?: string | null } | null;
  price_change_status?: string | null;
  gardener_finished_at?: string | null;
  maintenance_plan_id?: string | null;
  incident?: { gardener_response: string | null } | null;
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export const startLabel = (row: WorkRow) =>
  row.start_time ? row.start_time.slice(0, 5) : row.start_hour != null ? `${String(row.start_hour).padStart(2, '0')}:00` : '';

/** «Martes 29 de diciembre, 09:00 (3 h)» · «Del 5 al 9 de mayo». */
export function workWhen(row: WorkRow): string {
  const { endDate } = teamShape(row);
  if (endDate) return capitalize(formatDateRange(row.date, endDate));
  const day = capitalize(format(parseISO(row.date), "EEEE d 'de' MMMM", { locale: es }));
  return `${day}, ${startLabel(row)}${row.duration_hours ? ` (${row.duration_hours}\u00a0h)` : ''}`;
}

export const workTitle = (row: WorkRow) => bookingServiceLabel(row as never) || row.services?.name || 'Servicio';

const cardClass = 'block rounded-2xl border bg-white p-4 transition-colors hover:border-gray-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2 [touch-action:manipulation]';

export const RequestCard: React.FC<{ request: WorkRow; worker?: BookingWorker }> = ({ request, worker }) => {
  const waiting = request.price_change_status === 'pending_client_acceptance';
  const deadline = requestDeadline(request.created_at);
  return (
    <Link to={`/solicitudes/${request.id}`} className={`${cardClass} border-emerald-700`}>
      <span className="flex items-start justify-between gap-3">
        <span className="min-w-0 break-words text-lg font-bold leading-tight text-gray-900">{workTitle(request)}</span>
        <span className="shrink-0 text-lg font-bold tabular-nums leading-tight text-gray-900">{formatEuro(getBookingAmounts(request).gardenerReceives)}</span>
      </span>
      <span className="mt-1 block text-base text-gray-700">{workWhen(request)}</span>
      <span className="block text-base text-gray-600">{request.client_profile?.full_name || 'Cliente'}</span>
      <BookingWorkerLine worker={worker} />
      {waiting ? (
        <span className="mt-1 block text-sm font-semibold text-amber-800">Esperando a que el cliente acepte tu propuesta</span>
      ) : deadline && (
        <span className={`mt-1 block text-sm font-semibold ${deadline.urgent ? 'text-red-700' : 'text-amber-800'}`}>{deadline.text}</span>
      )}
      <span className="mt-3 flex min-h-12 items-center justify-center rounded-xl bg-emerald-700 px-4 text-base font-bold text-white">
        {waiting ? 'Ver la solicitud' : 'Ver y contestar'}
      </span>
    </Link>
  );
};

export const JobCard: React.FC<{ job: WorkRow; worker?: BookingWorker; planLabel?: string; hideDate?: boolean }> = ({ job, worker, planLabel, hideDate = false }) => {
  const note = job.incident && !job.incident.gardener_response
    ? { icon: AlertTriangle, text: 'El cliente ha abierto una incidencia: cuenta tu versión' }
    : job.price_change_status === 'pending_client_acceptance' && job.status === 'confirmed'
      ? { icon: Clock, text: 'Esperando a que el cliente acepte el cambio' }
      : job.status === 'confirmed' && job.gardener_finished_at
        ? { icon: Clock, text: 'Terminado: falta que el cliente lo confirme' }
        : null;
  return (
    <Link to={`/trabajos/${job.id}`} className={`${cardClass} border-gray-200`}>
      <span className="flex items-center gap-3">
        {hideDate && (
          <span className="w-14 shrink-0">
            <span className="block text-base font-bold tabular-nums text-gray-900">{startLabel(job)}</span>
            {job.duration_hours ? <span className="block text-sm text-gray-600">{job.duration_hours} h</span> : null}
          </span>
        )}
        <span className="min-w-0 flex-1">
          <span className="block break-words text-base font-bold text-gray-900">{workTitle(job)}</span>
          {(!hideDate || teamShape(job).endDate) && <span className="block text-base text-gray-700">{workWhen(job)}</span>}
          <span className="block break-words text-sm text-gray-600">{[job.client_profile?.full_name, job.client_address].filter(Boolean).join(' · ')}</span>
          <BookingWorkerLine worker={worker} />
          {planLabel && <span className="mt-1 inline-block rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-800">{planLabel}</span>}
          {job.status && job.status !== 'confirmed' && (
            <span className={`mt-1 inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold ${getBookingStatusTone(job.status)}`}>{getBookingStatusLabel(job.status, 'gardener')}</span>
          )}
          {note && (
            <span className="mt-1 flex items-start gap-1.5 text-sm font-medium text-amber-800">
              <note.icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> {note.text}
            </span>
          )}
        </span>
        <ChevronRight className="h-5 w-5 shrink-0 text-gray-400" aria-hidden="true" />
      </span>
    </Link>
  );
};
