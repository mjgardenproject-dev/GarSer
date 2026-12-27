import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bell, CheckCircle2, ChevronRight, HelpCircle, MapPin, Megaphone, Scissors, Shuffle, Star, Users, AlertTriangle, User, type LucideIcon } from 'lucide-react';
import AppHeader from '../../components/common/AppHeader';
import InstallAppPrompt from '../../components/common/InstallAppPrompt';
import ProfessionalHelpSheet from '../../components/provider/ProfessionalHelpSheet';
import { useProviderMode } from '../../hooks/useProviderMode';
import { useProviderSetupStatus } from '../../hooks/useProviderSetupStatus';
import { buildProviderSetupSteps } from '../../shared/providerSetup';
import { PROVIDER_PATHS } from '../../utils/providerPaths';

// «Mi negocio» (/mi-negocio): todo lo que se configura una vez, en una sola lista (menú único, 2026-12-27).

const rowClass = 'flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-emerald-600';

const RowContent: React.FC<{ icon: LucideIcon; label: string; detail?: string }> = ({ icon: Icon, label, detail }) => (
  <>
    <Icon className="h-6 w-6 shrink-0 text-emerald-700" aria-hidden="true" />
    <span className="min-w-0 flex-1">
      <span className="block text-base font-semibold text-gray-900">{label}</span>
      {detail && <span className="block truncate text-sm text-gray-600">{detail}</span>}
    </span>
    <ChevronRight className="h-5 w-5 shrink-0 text-gray-400" aria-hidden="true" />
  </>
);

const Group: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <section>
    <h2 className="mb-2 px-1 text-base font-bold text-gray-700">{title}</h2>
    <div className="divide-y divide-gray-100 overflow-hidden rounded-2xl border border-gray-200 bg-white">{children}</div>
  </section>
);

const Row: React.FC<{ to: string; icon: LucideIcon; label: string; detail?: string }> = ({ to, ...content }) => (
  <Link to={to} className={rowClass}><RowContent {...content} /></Link>
);

const BusinessPage: React.FC = () => {
  const { isTeam, activeEmployees, pendingInvitations } = useProviderMode();
  const { status } = useProviderSetupStatus();
  const summary = useMemo(() => (status ? buildProviderSetupSteps(status) : null), [status]);
  const [helpOpen, setHelpOpen] = useState(false);

  const activeServices = status?.services.filter((service) => service.service_active).length;
  // Los km delante: la dirección es larga y se corta por el final.
  const zone = [status?.profile.max_distance ? `${status.profile.max_distance} km` : null, status?.profile.address].filter(Boolean).join(' desde ');
  const team = isTeam
    ? `${activeEmployees} ${activeEmployees === 1 ? 'persona' : 'personas'} contigo`
    : pendingInvitations > 0 ? `${pendingInvitations} ${pendingInvitations === 1 ? 'invitación pendiente' : 'invitaciones pendientes'}` : 'Solo tú';
  // Sale en unos servicios y en otros no: el titular completo los nombra todos y no cabe.
  const partial = summary?.headline.tone === 'info';
  const visible = partial || summary?.allRequiredDone;
  const StateIcon = visible ? CheckCircle2 : AlertTriangle;

  return (
    <>
      <AppHeader title="Mi negocio" />
      <main className="mx-auto w-full max-w-xl space-y-6 px-1 py-4">
        {summary && (
          <Link to={PROVIDER_PATHS.setup} className="flex min-h-14 items-center gap-3 rounded-2xl px-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600">
            <StateIcon className={`h-7 w-7 shrink-0 ${visible ? 'text-emerald-600' : 'text-amber-600'}`} aria-hidden="true" />
            <span className="min-w-0 flex-1">
              {status?.profile.full_name && <span className="block break-words text-lg font-bold text-gray-900">{status.profile.full_name}</span>}
              <span className="block text-base text-gray-700">{partial ? 'Ya apareces a los clientes' : summary.headline.title}</span>
              {partial && <span className="block text-sm text-gray-600">{summary.headline.detail}</span>}
            </span>
            <ChevronRight className="h-5 w-5 shrink-0 text-gray-400" aria-hidden="true" />
          </Link>
        )}

        <Group title="Lo que ofreces">
          <Row to={PROVIDER_PATHS.services} icon={Scissors} label="Servicios y precios" detail={activeServices == null ? undefined : activeServices === 1 ? '1 activo' : `${activeServices} activos`} />
          <Row to={PROVIDER_PATHS.coverage} icon={MapPin} label="Zona de trabajo" detail={zone || undefined} />
          <Row to={PROVIDER_PATHS.team} icon={Users} label="Equipo" detail={team} />
          {isTeam && <Row to={PROVIDER_PATHS.dispatch} icon={Shuffle} label="Reparto de trabajos" detail="Quién va a cada trabajo" />}
        </Group>

        <Group title="Tus clientes">
          <Row to={PROVIDER_PATHS.reviews} icon={Star} label="Reseñas" />
          <Row to={PROVIDER_PATHS.clients} icon={Megaphone} label="Conseguir clientes" detail="Enlace, QR y flyers" />
        </Group>

        <Group title="Tú">
          <Row to={PROVIDER_PATHS.profile} icon={User} label="Perfil y carnet" />
          <Row to={PROVIDER_PATHS.account} icon={Bell} label="Cuenta y avisos" detail="Notificaciones, contraseña y cerrar sesión" />
          <button type="button" onClick={() => setHelpOpen(true)} className={rowClass}><RowContent icon={HelpCircle} label="Ayuda" /></button>
        </Group>

        <div className="md:hidden"><InstallAppPrompt className="rounded-2xl border border-gray-200 bg-white p-4" /></div>
      </main>
      <ProfessionalHelpSheet open={helpOpen} onClose={() => setHelpOpen(false)} />
    </>
  );
};

export default BusinessPage;
