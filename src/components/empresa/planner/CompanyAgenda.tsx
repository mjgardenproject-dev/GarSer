import React, { useMemo, useState } from 'react';
import { format, parseISO } from 'date-fns';
import { Loader2 } from 'lucide-react';
import {
  cellDate, hourLabel, rangeLabel, type useCompanySchedule,
  type CompanySchedule, type ScheduleJob, type ScheduleMember,
} from '../../../hooks/useCompanySchedule';
import JobSheet from './JobSheet';

// Las horas del equipo dentro de «Agenda» (GarSer Empresas F6.2; una sola agenda desde 2026-12-27):
// · Día: una fila por persona con sus horas (libre / trabajo / sin horario) y sus trabajos.
// · Semana: persona × día, con las horas de trabajo de cada uno; tocar una casilla abre ese día.
// Tocar un trabajo abre su hoja para repartirlo o cambiar quién va. La lista completa es «Todas» (AllJobs).

const DAY_HOURS = Array.from({ length: 13 }, (_, i) => 7 + i); // 7:00 … 19:00 (hasta las 20:00)
// Como en el horario: con «EEEEE» martes y miércoles salían los dos como «M».
const WEEKDAY_LETTERS = ['L', 'M', 'X', 'J', 'V', 'S', 'D'];

const Legend = () => (
  <div className="flex flex-wrap items-center gap-3 text-sm text-gray-700">
    <span className="inline-flex items-center gap-1"><span className="h-3 w-3 rounded-sm border border-emerald-300 bg-emerald-50" /> Libre</span>
    <span className="inline-flex items-center gap-1"><span className="h-3 w-3 rounded-sm bg-emerald-700" /> Trabajo</span>
    <span className="inline-flex items-center gap-1"><span className="h-3 w-3 rounded-sm bg-amber-400" /> Por aceptar</span>
    <span className="inline-flex items-center gap-1"><span className="h-3 w-3 rounded-sm bg-gray-100" /> Sin horario</span>
  </div>
);

function useIndexes(data: CompanySchedule | null) {
  return useMemo(() => {
    const free = new Map<string, Set<number>>();
    (data?.free || []).forEach((f) => free.set(`${f.user_id}|${f.date}`, new Set(f.hours)));
    const busy = new Map<string, Map<number, ScheduleJob>>();
    // F7: cada hora trae su día (trabajos de varios días).
    (data?.jobs || []).forEach((job) => job.hours.forEach((cell) => {
      const { hour, worker_id } = cell;
      const key = `${worker_id}|${cellDate(job, cell)}`;
      const map = busy.get(key) || new Map<number, ScheduleJob>();
      map.set(hour, job);
      busy.set(key, map);
    }));
    return { free, busy };
  }, [data]);
}

const DayView: React.FC<{ date: string; data: CompanySchedule; members: ScheduleMember[]; onOpen: (job: ScheduleJob) => void; renderExtra?: (member: ScheduleMember) => React.ReactNode }> = ({ date, data, members, onOpen, renderExtra }) => {
  const { free, busy } = useIndexes(data);
  return (
    <ul className="space-y-3">
      {members.map((m) => {
        const freeHours = free.get(`${m.user_id}|${date}`) || new Set<number>();
        const jobs = busy.get(`${m.user_id}|${date}`) || new Map<number, ScheduleJob>();
        const myJobs = [...new Set(jobs.values())].sort((a, b) => a.start_hour - b.start_hour);
        return (
          <li key={m.user_id} className="rounded-2xl border border-gray-200 bg-white p-3">
            <div className="flex items-baseline justify-between gap-2">
              <p className="min-w-0 break-words font-semibold text-gray-900">{m.name}{m.role === 'owner' ? ' (tú)' : ''}</p>
              <p className="shrink-0 text-sm text-gray-600">{jobs.size ? `${jobs.size} h de trabajo` : freeHours.size ? `${freeHours.size} h libres` : 'Sin horario'}</p>
            </div>
            <div className="mt-2 grid gap-0.5" style={{ gridTemplateColumns: `repeat(${DAY_HOURS.length}, minmax(0, 1fr))` }} aria-label={`Horas de ${m.name}`}>
              {DAY_HOURS.map((h) => {
                const job = jobs.get(h);
                const cls = job
                  ? job.status === 'pending' || job.assignment_pending ? 'bg-amber-400' : 'bg-emerald-700'
                  : freeHours.has(h) ? 'border border-emerald-300 bg-emerald-50' : 'bg-gray-100';
                return job ? (
                  <button key={h} type="button" onClick={() => onOpen(job)} className={`h-7 rounded-sm ${cls}`} aria-label={`${hourLabel(h)}: ${job.service}`} />
                ) : (
                  <span key={h} className={`h-7 rounded-sm ${cls}`} title={hourLabel(h)} />
                );
              })}
            </div>
            <div className="mt-0.5 flex justify-between text-xs text-gray-600"><span>7</span><span>10</span><span>13</span><span>16</span><span>20</span></div>
            {myJobs.length > 0 && (
              <ul className="mt-2 space-y-1">
                {myJobs.map((job) => {
                  const mine = job.hours.filter((x) => x.worker_id === m.user_id && cellDate(job, x) === date).map((x) => x.hour);
                  return (
                    <li key={job.booking_id}>
                      <button type="button" onClick={() => onOpen(job)} className="flex w-full items-center justify-between gap-2 rounded-lg min-h-11 bg-gray-50 px-2.5 py-2 text-left text-base hover:bg-gray-100">
                        <span className="min-w-0"><span className="font-semibold text-gray-900">{rangeLabel(mine)}</span> · {job.service}{job.client_name ? ` · ${job.client_name}` : ''}</span>
                        {(job.status === 'pending' || job.assignment_pending) && <span className="shrink-0 text-xs font-semibold text-amber-700">{job.status === 'pending' ? 'Por aceptar' : 'Propuesta'}</span>}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            {renderExtra?.(m)}
          </li>
        );
      })}
    </ul>
  );
};

const WeekView: React.FC<{ days: string[]; data: CompanySchedule; members: ScheduleMember[]; onPickDay: (date: string) => void }> = ({ days, data, members, onPickDay }) => {
  const { free, busy } = useIndexes(data);
  return (
    <div className="rounded-2xl border border-gray-200 bg-white p-2">
      <div className="grid gap-1" style={{ gridTemplateColumns: 'minmax(0, 4.5rem) repeat(7, minmax(0, 1fr))' }}>
        <span />
        {days.map((d, i) => (
          <button key={d} type="button" onClick={() => onPickDay(d)} className="min-h-11 text-center text-xs font-semibold text-gray-700">
            {WEEKDAY_LETTERS[i]}<br />{format(parseISO(d), 'd')}
          </button>
        ))}
        {members.map((m) => (
          <React.Fragment key={m.user_id}>
            <span className="truncate self-center text-xs font-medium text-gray-800">{m.name.split(' ')[0]}</span>
            {days.map((d) => {
              const worked = busy.get(`${m.user_id}|${d}`)?.size || 0;
              const pending = [...(busy.get(`${m.user_id}|${d}`)?.values() || [])].some((j) => j.status === 'pending' || j.assignment_pending);
              const freeCount = free.get(`${m.user_id}|${d}`)?.size || 0;
              const cls = worked ? (pending ? 'bg-amber-400 text-amber-950' : 'bg-emerald-700 text-white') : freeCount ? 'border border-emerald-300 bg-emerald-50 text-emerald-800' : 'bg-gray-100 text-gray-400';
              return (
                <button key={d} type="button" onClick={() => onPickDay(d)} className={`flex h-11 items-center justify-center rounded-md text-xs font-semibold ${cls}`}
                  aria-label={`${m.name}, ${d}: ${worked} horas de trabajo, ${freeCount} libres`}>
                  {worked ? `${worked}h` : freeCount ? '·' : ''}
                </button>
              );
            })}
          </React.Fragment>
        ))}
      </div>
    </div>
  );
};

const CompanyAgenda: React.FC<{
  view: 'day' | 'week';
  day: string;
  days: string[];
  schedule: ReturnType<typeof useCompanySchedule>;
  personId?: string | null;
  onPickDay: (date: string) => void;
  /** Debajo de las horas de una persona (los huecos del titular, para bloquearlos). */
  renderExtra?: (member: ScheduleMember) => React.ReactNode;
}> = ({ view, day, days, schedule, personId, onPickDay, renderExtra }) => {
  const [openJob, setOpenJob] = useState<ScheduleJob | null>(null);
  const { data, loading, error, refresh } = schedule;
  const members = (data?.members || []).filter((m) => m.works && (!personId || m.user_id === personId));

  if (loading && !data) return <Loader2 className="mx-auto h-8 w-8 animate-spin text-emerald-700" aria-label="Cargando" />;
  return (
    <div className="space-y-3">
      {error && (
        <div role="alert" className="rounded-2xl border border-red-200 bg-red-50 p-4 text-base text-red-800">
          <p>{error}</p>
          <button type="button" onClick={() => void refresh()} className="min-h-11 font-semibold underline">Reintentar</button>
        </div>
      )}
      {data && <Legend />}
      {data && (members.length === 0
        ? <p className="py-6 text-center text-base text-gray-600">Aún no hay nadie en tu equipo que trabaje. Invita a alguien o activa «Yo también trabajo».</p>
        : view === 'day' ? <DayView date={day} data={data} members={members} onOpen={setOpenJob} renderExtra={renderExtra} />
          : <WeekView days={days} data={data} members={members} onPickDay={onPickDay} />)}
      {openJob && data && (
        <JobSheet linkToJob job={openJob} members={data.members} onClose={() => setOpenJob(null)} onSaved={() => { setOpenJob(null); void refresh(); }} />
      )}
    </div>
  );
};

export default CompanyAgenda;
