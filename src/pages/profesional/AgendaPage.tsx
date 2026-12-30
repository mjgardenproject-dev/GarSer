import React, { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Clock } from 'lucide-react';
import AppHeader from '../../components/common/AppHeader';
import RefreshButton from '../../components/common/RefreshButton';
import CompanyAgenda from '../../components/empresa/planner/CompanyAgenda';
import { useAuth } from '../../contexts/AuthContext';
import { useBookingRequests } from '../../hooks/useBookingRequests';
import { cellDate, useCompanySchedule } from '../../hooks/useCompanySchedule';
import { useGardenerJobs } from '../../hooks/useGardenerJobs';
import { useMyHours } from '../../hooks/useMyHours';
import { useProviderMode } from '../../hooks/useProviderMode';
import { useRefreshOnReturn } from '../../hooks/useRefreshOnReturn';
import { dayGaps, isOnDay } from '../../utils/dayPlan';
import { PROVIDER_PATHS } from '../../utils/providerPaths';
import AllJobs from './agenda/AllJobs';
import GapRow from './agenda/GapRow';
import SoloDay from './agenda/SoloDay';
import WeekStrip, { isoDay, longDay, weekDays } from './agenda/WeekStrip';
import { LoadError, PageSpinner } from './PageStates';

// «Agenda» (/bookings): por día, con la semana arriba y los huecos que se pueden bloquear, o «Todas», con
// presupuestos, planes y trabajos. Con equipo, además, las horas de cada persona (menú único, fase 3).
// El día y la vista van en la dirección: al volver de un trabajo se sigue donde se estaba.

type View = 'dia' | 'semana' | 'todos';
const LABEL: Record<View, string> = { dia: 'Por día', semana: 'Por semana', todos: 'Todas' };

function useAgendaState(views: View[]) {
  const [params, setParams] = useSearchParams();
  const view = views.find((v) => v === params.get('ver')) ?? 'dia';
  const asked = params.get('dia') ?? '';
  const day = /^\d{4}-\d{2}-\d{2}$/.test(asked) && !Number.isNaN(Date.parse(asked)) ? asked : isoDay(new Date());
  const go = (next: { view?: View; day?: string }) => {
    const query = new URLSearchParams();
    const nextView = next.view ?? view;
    const nextDay = next.day ?? day;
    if (nextView !== 'dia') query.set('ver', nextView);
    if (nextDay !== isoDay(new Date())) query.set('dia', nextDay);
    setParams(query, { replace: true, preventScrollReset: true });
  };
  return { view, day, days: weekDays(day), go };
}

const Shell: React.FC<{ views: View[]; view: View; onView: (view: View) => void; schedulePath: string; scheduleLabel: string; onRefresh: () => unknown; children: React.ReactNode }> = ({ views, view, onView, schedulePath, scheduleLabel, onRefresh, children }) => (
  <>
    <AppHeader
      title="Agenda"
      rightSlot={(
        <div className="flex items-center gap-2">
          <Link to={schedulePath} className="inline-flex h-11 items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 text-base font-semibold text-gray-800 shadow-sm hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600">
            <Clock className="h-4 w-4 text-emerald-700" aria-hidden="true" /> {scheduleLabel}
          </Link>
          <RefreshButton onRefresh={onRefresh} />
        </div>
      )}
    />
    <main className="mx-auto w-full max-w-xl space-y-4 px-1 py-4">
      <div role="group" aria-label="Cómo ver la agenda" className="flex gap-1 rounded-xl bg-gray-200/70 p-1">
        {views.map((v) => (
          <button key={v} type="button" aria-pressed={view === v} onClick={() => onView(v)}
            className={`min-h-11 flex-1 rounded-lg text-base font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 ${view === v ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-700'}`}>
            {LABEL[v]}
          </button>
        ))}
      </div>
      {children}
    </main>
  </>
);

const SOLO_VIEWS: View[] = ['dia', 'todos'];
const TEAM_VIEWS: View[] = ['dia', 'semana', 'todos'];

const SoloAgenda: React.FC = () => {
  const { view, day, days, go } = useAgendaState(SOLO_VIEWS);
  const jobs = useGardenerJobs();
  const requests = useBookingRequests();
  const hours = useMyHours(days[0], days[6]);
  const [token, setToken] = useState(0);
  useRefreshOnReturn(hours.refresh);
  const refreshAll = () => { setToken((n) => n + 1); return Promise.all([jobs.refresh(), requests.refresh(), hours.refresh()]); };
  const rows = [...jobs.jobs, ...requests.requests];
  const failed = jobs.loadFailed || requests.loadFailed || hours.failed;

  return (
    <Shell views={SOLO_VIEWS} view={view} onView={(v) => go({ view: v })} schedulePath={PROVIDER_PATHS.schedule} scheduleLabel="Mi horario" onRefresh={refreshAll}>
      {view === 'todos' ? <AllJobs jobsState={jobs} refreshToken={token} /> : (
        <>
          <WeekStrip day={day} onChange={(d) => go({ day: d })} withWork={new Set(days.filter((d) => rows.some((row) => isOnDay(row, d))))} />
          {failed && <LoadError text="No hemos podido cargarlo todo. Comprueba tu conexión." onRetry={refreshAll} />}
          {jobs.loading || requests.loading || hours.loading ? <PageSpinner />
            // Sin trabajos o solicitudes no se sabe qué está ocupado: no se enseñan huecos a medias.
            : !(jobs.loadFailed || requests.loadFailed) && <SoloDay day={day} jobs={jobs.jobs} requests={requests.requests} hours={hours} />}
        </>
      )}
    </Shell>
  );
};

const TeamAgenda: React.FC = () => {
  const { user } = useAuth();
  const { view, day, days, go } = useAgendaState(TEAM_VIEWS);
  const [personId, setPersonId] = useState<string | null>(null);
  const [token, setToken] = useState(0);
  const jobs = useGardenerJobs();
  const schedule = useCompanySchedule(days[0], days[6]);
  const hours = useMyHours(days[0], days[6]);
  const refreshPlan = () => Promise.all([schedule.refresh(), hours.refresh()]);
  useRefreshOnReturn(refreshPlan);
  const refreshAll = () => { setToken((n) => n + 1); return Promise.all([jobs.refresh(), refreshPlan()]); };

  const people = (schedule.data?.members ?? []).filter((m) => m.works);
  const person = people.some((m) => m.user_id === personId) ? personId : null;
  const withWork = new Set((schedule.data?.jobs ?? []).flatMap((job) => job.hours.filter((cell) => !person || cell.worker_id === person).map((cell) => cellDate(job, cell))));
  const now = new Date();
  const today = isoDay(now);
  const myGaps = day < today || hours.failed || hours.loading ? [] : dayGaps(hours.rows[day] ?? [], hours.busy[day] ?? new Set(), day === today ? now.getHours() + 1 : 0);

  return (
    <Shell views={TEAM_VIEWS} view={view} onView={(v) => go({ view: v })} schedulePath={PROVIDER_PATHS.team} scheduleLabel="Horarios" onRefresh={refreshAll}>
      {people.length > 1 && (
        <div role="group" aria-label="Persona" className="-mx-1 flex gap-2 overflow-x-auto px-1 py-0.5">
          {[{ id: null as string | null, name: 'Todos' }, ...people.map((m) => ({ id: m.user_id as string | null, name: m.user_id === user?.id ? 'Tú' : m.name.split(' ')[0] }))].map((p) => (
            <button key={p.id ?? 'todos'} type="button" aria-pressed={person === p.id} onClick={() => setPersonId(p.id)}
              className={`min-h-11 shrink-0 rounded-full border px-4 text-base font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 ${person === p.id ? 'border-emerald-700 bg-emerald-50 text-emerald-900' : 'border-gray-300 bg-white text-gray-800'}`}>
              {p.name}
            </button>
          ))}
        </div>
      )}
      {view === 'todos' ? <AllJobs jobsState={jobs} personId={person} refreshToken={token} /> : (
        <>
          <WeekStrip day={day} onChange={(d) => go({ day: d })} withWork={withWork} hideDays={view === 'semana'} />
          {view === 'dia' && <h2 className="text-lg font-bold text-gray-900">{longDay(day)}</h2>}
          <CompanyAgenda
            view={view === 'semana' ? 'week' : 'day'}
            day={day}
            days={days}
            schedule={schedule}
            personId={person}
            onPickDay={(d) => go({ view: 'dia', day: d })}
            renderExtra={(member) => member.user_id === user?.id && myGaps.length > 0 && (
              <ul aria-label="Tus huecos" className="mt-3 space-y-2">
                {myGaps.map((gap) => (
                  <li key={`${gap.from}-${gap.blocked}`}>
                    <GapRow gap={gap} onSet={async (list, blocked) => {
                      const changed = await hours.setBlocked(day, list, blocked);
                      void schedule.refresh();
                      return changed;
                    }} />
                  </li>
                ))}
              </ul>
            )}
          />
        </>
      )}
    </Shell>
  );
};

const AgendaPage: React.FC = () => {
  const { isTeam } = useProviderMode();
  return isTeam ? <TeamAgenda /> : <SoloAgenda />;
};

export default AgendaPage;
