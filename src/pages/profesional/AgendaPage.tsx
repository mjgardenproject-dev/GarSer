import React from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ChevronRight, Clock, ListChecks } from 'lucide-react';
import AppHeader from '../../components/common/AppHeader';
import CompanyAgenda from '../../components/empresa/planner/CompanyAgenda';
import GardenerBookings from '../../components/gardener/GardenerBookings';
import { useGoBack } from '../../hooks/useGoBack';
import { useProviderMode } from '../../hooks/useProviderMode';
import { PROVIDER_PATHS } from '../../utils/providerPaths';

// «Agenda» (/bookings): los trabajos del autónomo; con equipo, el calendario por persona y, aparte, la lista
// completa con los planes de mantenimiento y los terminados (`?ver=todos`).

const RowLink: React.FC<{ to: string; icon: typeof Clock; label: string }> = ({ to, icon: Icon, label }) => (
  <Link to={to} className="flex min-h-12 items-center gap-3 rounded-xl border border-gray-200 bg-white px-4 text-base font-semibold text-gray-800 hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600">
    <Icon className="h-5 w-5 shrink-0 text-emerald-700" aria-hidden="true" />
    <span className="flex-1">{label}</span>
    <ChevronRight className="h-5 w-5 shrink-0 text-gray-400" aria-hidden="true" />
  </Link>
);

const AgendaPage: React.FC = () => {
  const { isTeam } = useProviderMode();
  const [params] = useSearchParams();
  const goBack = useGoBack(PROVIDER_PATHS.agenda);

  if (!isTeam) {
    return (
      <GardenerBookings>
        <div className="mb-5"><RowLink to={PROVIDER_PATHS.schedule} icon={Clock} label="Mi horario" /></div>
      </GardenerBookings>
    );
  }
  if (params.get('ver') === 'todos') return <GardenerBookings title="Todos los trabajos" onBack={goBack} />;
  return (
    <>
      <AppHeader title="Agenda" />
      <main className="mx-auto w-full max-w-xl space-y-5 px-1 py-4">
        <CompanyAgenda />
        <div className="space-y-2">
          <RowLink to={PROVIDER_PATHS.allJobs} icon={ListChecks} label="Todos los trabajos" />
          <RowLink to={PROVIDER_PATHS.team} icon={Clock} label="Horario de cada persona" />
        </div>
      </main>
    </>
  );
};

export default AgendaPage;
