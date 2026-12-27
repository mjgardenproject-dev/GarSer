import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ChevronRight } from 'lucide-react';
import { format, isTomorrow, parseISO } from 'date-fns';
import { es } from 'date-fns/locale';
import AppHeader from '../../components/common/AppHeader';
import RefreshButton from '../../components/common/RefreshButton';
import SuspendedProviderNotice from '../../components/common/SuspendedProviderNotice';
import ActivationResumeCard from '../../components/activation/ActivationResumeCard';
import MemberSetupNotices from '../../components/empresa/MemberSetupNotices';
import { JobCard, RequestCard } from '../../components/gardener/WorkCards';
import OpenIncidentsNotice from '../../components/provider/OpenIncidentsNotice';
import { QuoteRequestRow } from '../../components/quotes/ClientQuoteRequests';
import { useActivationAutoOpen } from '../../activation/useActivationAutoOpen';
import { useAuth } from '../../contexts/AuthContext';
import { useBookingRequests } from '../../hooks/useBookingRequests';
import { useBookingWorkers } from '../../hooks/useBookingWorkers';
import { useCompanyTeam } from '../../hooks/useCompanyTeam';
import { useGardenerJobs } from '../../hooks/useGardenerJobs';
import { useProviderMode } from '../../hooks/useProviderMode';
import { useProviderSetupStatus } from '../../hooks/useProviderSetupStatus';
import { useRefreshOnReturn } from '../../hooks/useRefreshOnReturn';
import { supabase } from '../../lib/supabase';
import { buildProviderSetupSteps } from '../../shared/providerSetup';
import { jobsOnDay, nextJobs } from '../../utils/jobGroups';
import { PROVIDER_PATHS } from '../../utils/providerPaths';
import { listQuoteRequests, type QuoteRequest } from '../../utils/quoteRequestService';
import { LoadError, PageSpinner } from './PageStates';

// «Hoy»: lo que hay que contestar y los trabajos del día (menú único, 2026-12-27). Es el inicio del autónomo
// (/dashboard) y de quien lleva equipo (/empresa). Enseña UN aviso de configuración como mucho; todo lo que se
// configura vive en «Mi negocio».

const MOVED_NOTICE_KEY = 'garser:menu-unico:visto';
/** Solo a quien ya conocía el panel anterior. */
const MENU_CHANGED_AT = '2026-12-28';

const SetupNotice: React.FC<{ title: string; detail: string }> = ({ title, detail }) => (
  <section aria-label="Tu cuenta" className="rounded-2xl border border-amber-200 bg-amber-50 p-4">
    <p className="flex items-start gap-2 text-base font-bold text-amber-900"><AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" /> {title}</p>
    <p className="mt-1 text-base text-amber-900">{detail}</p>
    <Link to={PROVIDER_PATHS.setup} className="mt-3 flex min-h-12 items-center justify-center rounded-xl bg-emerald-700 px-4 text-base font-bold text-white hover:bg-emerald-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2">
      Ver qué falta
    </Link>
  </section>
);

/** Ya sale a los clientes y solo le falta algún servicio: se dice sin alarma. */
const PartialNotice: React.FC<{ detail: string }> = ({ detail }) => (
  <Link to={PROVIDER_PATHS.setup} className="flex min-h-12 items-center gap-3 rounded-2xl border border-gray-200 bg-white p-4 text-base text-gray-800 hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600">
    <span className="flex-1">{detail}</span>
    <ChevronRight className="h-5 w-5 shrink-0 text-gray-400" aria-hidden="true" />
  </Link>
);

/** Personas del equipo que aceptaron y aún no pueden recibir trabajos. */
const TeamNotice: React.FC = () => {
  const { data } = useCompanyTeam();
  return data ? <MemberSetupNotices members={data.members} servicesPath={PROVIDER_PATHS.team} /> : null;
};

const MovedNotice: React.FC = () => {
  const { user } = useAuth();
  const [seen, setSeen] = useState(() => {
    try { return localStorage.getItem(MOVED_NOTICE_KEY) === '1'; } catch { return true; }
  });
  if (seen || !user?.created_at || user.created_at >= MENU_CHANGED_AT) return null;
  return (
    <section role="status" className="flex items-center gap-3 rounded-2xl bg-emerald-50 p-4 text-base text-emerald-900">
      <p className="flex-1"><span className="font-bold">Tus ajustes están ahora en «Mi negocio».</span> Tu horario, en «Agenda».</p>
      <button
        type="button"
        onClick={() => {
          try { localStorage.setItem(MOVED_NOTICE_KEY, '1'); } catch { /* navegación privada: volverá a salir */ }
          setSeen(true);
        }}
        className="min-h-11 shrink-0 rounded-lg px-2 font-bold text-emerald-800 underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
      >
        Entendido
      </button>
    </section>
  );
};

const nextLabel = (iso: string, count: number) => {
  const date = parseISO(iso);
  const day = isTomorrow(date) ? 'mañana' : format(date, "EEEE d 'de' MMMM", { locale: es });
  return `Próximo: ${day}${count > 1 ? `, ${count} trabajos` : ''}`;
};

const TodayPage: React.FC = () => {
  const { user } = useAuth();
  const { isTeam } = useProviderMode();
  const requests = useBookingRequests();
  const jobs = useGardenerJobs();
  const jobWorkers = useBookingWorkers(jobs.jobs, { enabled: isTeam, myId: user?.id });
  const setup = useProviderSetupStatus();
  const summary = useMemo(() => (setup.status ? buildProviderSetupSteps(setup.status) : null), [setup.status]);
  // «Activa tu cuenta»: mientras le falte algo por hacer, abre el cuestionario (o, si lo pausó, la tarjeta).
  const activationPending = useActivationAutoOpen(setup.status);

  const [quotes, setQuotes] = useState<QuoteRequest[]>([]);
  const [quotesFailed, setQuotesFailed] = useState(false);
  const loadQuotes = useCallback(async () => {
    try {
      setQuotes((await listQuoteRequests('provider')).filter((quote) => quote.status === 'sent').sort((a, b) => a.respondBy.localeCompare(b.respondBy)));
      setQuotesFailed(false);
    } catch {
      setQuotesFailed(true);
    }
  }, []);
  useEffect(() => { void loadQuotes(); }, [loadQuotes]);
  useRefreshOnReturn(loadQuotes);

  // Mantiene al día las semanas del horario fijo (silencioso; en equipo lo hace cada persona).
  useEffect(() => {
    if (!user?.id || isTeam) return;
    void supabase.rpc('generate_recurring_slots', { target_gardener_id: user.id, force_regenerate: false });
  }, [user?.id, isTeam]);

  const now = new Date();
  const today = jobsOnDay(jobs.jobs, now);
  const next = nextJobs(jobs.jobs, now);
  const waitingClient = (request: { price_change_status?: string | null }) => request.price_change_status === 'pending_client_acceptance';
  const toAnswer = requests.requests.filter((request) => !waitingClient(request));
  const waiting = requests.requests.filter(waitingClient);
  const loading = requests.loading || jobs.loading;
  const failed = requests.loadFailed || jobs.loadFailed || quotesFailed;
  const refreshAll = () => Promise.all([requests.refresh(), jobs.refresh(), loadQuotes()]);
  const nothingToAnswer = toAnswer.length === 0 && quotes.length === 0;
  const ready = summary?.allRequiredDone === true;
  const headingClass = 'mb-2 text-lg font-bold text-gray-900';

  return (
    <>
      <AppHeader title="Hoy" rightSlot={<RefreshButton onRefresh={refreshAll} />} />
      <main className="mx-auto w-full max-w-xl space-y-5 px-1 py-4">
        <p className="text-base text-gray-600 first-letter:uppercase">{format(now, "EEEE d 'de' MMMM", { locale: es })}</p>
        <SuspendedProviderNotice />
        <OpenIncidentsNotice userId={user?.id} />
        {activationPending ? <ActivationResumeCard />
          : summary?.headline.tone === 'warning' ? <SetupNotice title={summary.headline.title} detail={summary.headline.detail} />
            : summary?.headline.tone === 'info' ? <PartialNotice detail={summary.headline.detail} />
              : <>{isTeam && <TeamNotice />}<MovedNotice /></>}

        {failed && <LoadError text="No hemos podido cargarlo todo. Comprueba tu conexión." onRetry={refreshAll} />}
        {loading ? <PageSpinner /> : (
          <>
            {!nothingToAnswer && (
              <section aria-labelledby="today-answer">
                <h2 id="today-answer" className={headingClass}>Por contestar</h2>
                <ul className="space-y-3">
                  {toAnswer.map((request) => <li key={request.id}><RequestCard request={request} worker={requests.workers[request.id]} /></li>)}
                  {quotes.map((quote) => <li key={quote.id}><QuoteRequestRow request={quote} /></li>)}
                </ul>
              </section>
            )}

            {today.length > 0 && (
              <section aria-labelledby="today-jobs">
                <h2 id="today-jobs" className={headingClass}>Trabajos de hoy</h2>
                <ul className="space-y-3">{today.map((job) => <li key={job.id}><JobCard job={job} worker={jobWorkers[job.id]} hideDate /></li>)}</ul>
              </section>
            )}

            {waiting.length > 0 && (
              <section aria-labelledby="today-waiting">
                <h2 id="today-waiting" className={headingClass}>Esperando al cliente</h2>
                <ul className="space-y-3">{waiting.map((request) => <li key={request.id}><RequestCard request={request} worker={requests.workers[request.id]} /></li>)}</ul>
              </section>
            )}

            {today.length === 0 && !failed && (
              <section className="py-2 text-center">
                <p className="text-xl font-bold text-gray-900">{nothingToAnswer ? 'Todo al día' : 'Hoy no tienes trabajos'}</p>
                {nothingToAnswer && <p className="mt-1 text-base text-gray-600">Hoy no tienes trabajos ni solicitudes. Te avisaremos cuando entre una.</p>}
              </section>
            )}

            {next && (today.length > 0 || !nothingToAnswer ? (
              <Link to={PROVIDER_PATHS.agenda} className="flex min-h-12 items-center justify-between gap-3 border-t border-gray-200 pt-3 text-base font-semibold text-gray-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600">
                {nextLabel(next.first.date, next.count)} <ChevronRight className="h-5 w-5 shrink-0 text-gray-400" aria-hidden="true" />
              </Link>
            ) : (
              <section aria-labelledby="today-next">
                <h2 id="today-next" className={headingClass}>Tu próximo trabajo</h2>
                <JobCard job={next.first} worker={jobWorkers[next.first.id]} />
              </section>
            ))}

            {today.length === 0 && nothingToAnswer && !failed && ready && (
              <section className="border-t border-gray-200 pt-4">
                <h2 className={headingClass}>¿Te quedan huecos?</h2>
                <p className="text-base text-gray-600">Manda tu enlace a tus clientes y que reserven solos.</p>
                <Link to={PROVIDER_PATHS.clients} className="mt-3 flex min-h-12 items-center justify-center rounded-xl border border-gray-300 bg-white px-4 text-base font-bold text-gray-800 hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600">
                  Conseguir clientes
                </Link>
              </section>
            )}

            <Link to={PROVIDER_PATHS.requests} className="inline-flex min-h-11 items-center text-base font-semibold text-emerald-800 underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600">
              Todas las solicitudes y presupuestos
            </Link>
          </>
        )}
      </main>
    </>
  );
};

export default TodayPage;
