import React from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import { JobCard, startLabel, workTitle, type WorkRow } from '../../../components/gardener/WorkCards';
import type { useMyHours } from '../../../hooks/useMyHours';
import { dayGaps, hoursOf, isOnDay, startHourOf } from '../../../utils/dayPlan';
import { PROVIDER_PATHS } from '../../../utils/providerPaths';
import GapRow from './GapRow';
import { isoDay, longDay } from './WeekStrip';

// El día del autónomo, en orden: trabajos, solicitudes por contestar (también ocupan) y huecos.

const PendingRow: React.FC<{ request: WorkRow }> = ({ request }) => (
  <Link to={`/solicitudes/${request.id}`} className="flex items-center gap-3 rounded-2xl border border-amber-300 bg-white p-4 hover:border-amber-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2">
    <span className="w-14 shrink-0">
      <span className="block text-base font-bold tabular-nums text-gray-900">{startLabel(request)}</span>
      {request.duration_hours ? <span className="block text-sm text-gray-600">{request.duration_hours} h</span> : null}
    </span>
    <span className="min-w-0 flex-1">
      <span className="block break-words text-base font-bold text-gray-900">{workTitle(request)}</span>
      <span className="block text-sm text-gray-600">{request.client_profile?.full_name || 'Cliente'}</span>
      <span className="mt-1 block text-sm font-semibold text-amber-800">
        {request.price_change_status === 'pending_client_acceptance' ? 'Esperando a que el cliente acepte tu propuesta' : 'Por contestar'}
      </span>
    </span>
    <ChevronRight className="h-5 w-5 shrink-0 text-gray-400" aria-hidden="true" />
  </Link>
);

const SoloDay: React.FC<{ day: string; jobs: WorkRow[]; requests: WorkRow[]; hours: ReturnType<typeof useMyHours> }> = ({ day, jobs, requests, hours }) => {
  const now = new Date();
  const today = isoDay(now);
  const dayJobs = jobs.filter((job) => isOnDay(job, day));
  const dayRequests = requests.filter((request) => isOnDay(request, day));
  const busy = new Set([...(hours.busy[day] ?? []), ...[...dayJobs, ...dayRequests].flatMap((row) => hoursOf(row, day))]);
  const rows = hours.rows[day] ?? [];
  const gaps = day < today || hours.failed ? [] : dayGaps(rows, busy, day === today ? now.getHours() + 1 : 0);
  const startOf = (row: WorkRow) => (row.date < day ? 0 : startHourOf(row) ?? 0);
  const items = [
    ...dayJobs.map((job) => ({ at: startOf(job), key: job.id, node: <JobCard job={job} hideDate /> })),
    ...dayRequests.map((request) => ({ at: startOf(request), key: request.id, node: <PendingRow request={request} /> })),
    ...gaps.map((gap) => ({ at: gap.from, key: `${gap.from}-${gap.blocked}`, node: <GapRow gap={gap} onSet={(list, blocked) => hours.setBlocked(day, list, blocked)} /> })),
  ].sort((a, b) => a.at - b.at);

  return (
    <section aria-labelledby="agenda-day">
      <h2 id="agenda-day" className="mb-3 text-lg font-bold text-gray-900">{longDay(day)}</h2>
      {items.length > 0 ? (
        <ul className="space-y-3">{items.map((item) => <li key={item.key}>{item.node}</li>)}</ul>
      ) : hours.failed ? null : (
        <div className="py-6 text-center text-base text-gray-600">
          <p>{day < today ? 'Ese día no tuviste trabajos.' : rows.length > 0 ? 'Ya no te quedan horas libres ese día.' : 'No trabajas este día: los clientes no pueden reservarte.'}</p>
          {day >= today && rows.length === 0 && (
            <Link to={PROVIDER_PATHS.schedule} className="inline-flex min-h-11 items-center font-semibold text-emerald-800 underline underline-offset-2">Abrir horas en «Mi horario»</Link>
          )}
        </div>
      )}
    </section>
  );
};

export default SoloDay;
