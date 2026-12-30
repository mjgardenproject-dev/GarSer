import React, { useCallback, useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import type { useGardenerJobs } from '../../../hooks/useGardenerJobs';
import { useProviderMode } from '../../../hooks/useProviderMode';
import { useBookingWorkers } from '../../../hooks/useBookingWorkers';
import MaintenancePlansSection from '../../../components/maintenance/MaintenancePlansSection';
import { fetchMyMaintenancePlans, FREQUENCY_LABEL, type MaintenancePlan } from '../../../utils/maintenancePlans';
import ProviderQuoteRequests from '../../../components/quotes/ProviderQuoteRequests';
import { splitJobs } from '../../../utils/jobGroups';
import { JobCard } from '../../../components/gardener/WorkCards';

// «Todas» en la Agenda: presupuestos, planes y trabajos aceptados, primero los que quedan por hacer. Cada uno se abre en /trabajos/:id, donde
// están el contacto, «He terminado», el cambio de precio al llegar y «Cancelar reserva» (2026-12-27).

const AllJobs: React.FC<{
  jobsState: ReturnType<typeof useGardenerJobs>;
  /** Solo los trabajos de esta persona del equipo. */
  personId?: string | null;
  /** Cambia para volver a pedir presupuestos y planes («Actualizar»). */
  refreshToken?: number;
}> = ({ jobsState, personId, refreshToken = 0 }) => {
  const { jobs, loading, loadFailed, refresh, userId } = jobsState;
  const { isTeam } = useProviderMode();
  const workers = useBookingWorkers(jobs, { enabled: isTeam, myId: userId });
  const [showPast, setShowPast] = useState(false);

  // F9: planes de mantenimiento de los que salen visitas para este profesional.
  const [plans, setPlans] = useState<MaintenancePlan[]>([]);
  const loadPlans = useCallback(async () => {
    try {
      setPlans((await fetchMyMaintenancePlans()).filter((plan) => plan.role === 'provider'));
    } catch {
      setPlans([]);
    }
  }, []);
  useEffect(() => { if (userId) void loadPlans(); }, [userId, loadPlans, refreshToken]);

  const planLabel = (job: object) => {
    const planId = (job as { maintenance_plan_id?: string | null }).maintenance_plan_id;
    if (!planId) return undefined;
    const plan = plans.find((p) => p.id === planId);
    return `Plan de mantenimiento${plan ? ` · ${FREQUENCY_LABEL[plan.frequency].toLowerCase()}` : ''}`;
  };
  const { upcoming, past } = splitJobs(personId ? jobs.filter((job) => workers[job.id]?.people.some((p) => p.workerId === personId)) : jobs);

  return (
    <>
        {!personId && <ProviderQuoteRequests refreshToken={refreshToken} />}
        {!personId && plans.some((plan) => plan.status === 'active') && (
          <div className="mb-6"><MaintenancePlansSection plans={plans} onChanged={() => void loadPlans()} /></div>
        )}
        {loading ? (
          <Loader2 className="mx-auto mt-10 h-8 w-8 animate-spin text-emerald-700" aria-label="Cargando" />
        ) : loadFailed && jobs.length === 0 ? (
          <div role="alert" className="rounded-2xl border border-red-200 bg-red-50 p-4 text-base text-red-800">
            <p>No hemos podido cargar tus trabajos. Comprueba tu conexión.</p>
            <button type="button" onClick={() => void refresh()} className="mt-2 min-h-11 font-semibold underline">Reintentar</button>
          </div>
        ) : (
          <>
            {upcoming.length === 0 ? (
              <div className="py-10 text-center">
                <p className="text-lg font-bold text-gray-900">{personId ? 'No tiene trabajos por hacer' : 'No tienes trabajos por hacer'}</p>
                {!personId && <p className="mt-1 text-base text-gray-600">Aquí verás los que aceptes.</p>}
              </div>
            ) : (
              <ul className="space-y-3">
                {upcoming.map((job) => <li key={job.id}><JobCard job={job} worker={workers[job.id]} planLabel={planLabel(job)} /></li>)}
              </ul>
            )}
            {past.length > 0 && (
              <section className="mt-6">
                <button
                  type="button"
                  aria-expanded={showPast}
                  onClick={() => setShowPast((value) => !value)}
                  className="min-h-12 rounded-lg text-base font-semibold text-gray-700 underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
                >
                  {showPast ? 'Ocultar los terminados' : `Ver los terminados (${past.length})`}
                </button>
                {showPast && (
                  <ul className="mt-2 space-y-3">
                    {past.map((job) => <li key={job.id}><JobCard job={job} worker={workers[job.id]} planLabel={planLabel(job)} /></li>)}
                  </ul>
                )}
              </section>
            )}
          </>
        )}
    </>
  );
};

export default AllJobs;
