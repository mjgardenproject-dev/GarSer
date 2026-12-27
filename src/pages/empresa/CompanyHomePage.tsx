import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { AlertTriangle, ChevronRight, Clock, Loader2, Settings2, Star, X } from 'lucide-react';
import toast from 'react-hot-toast';
import AppHeader from '../../components/common/AppHeader';
import { useConfirmDialog } from '../../components/common/ConfirmDialog';
import AllowSplitJobsCard from '../../components/empresa/AllowSplitJobsCard';
import MaxCrewCard from '../../components/empresa/MaxCrewCard';
import AssignmentModeCard from '../../components/empresa/AssignmentModeCard';
import CompanyAgenda from '../../components/empresa/planner/CompanyAgenda';
import MemberSetupNotices from '../../components/empresa/MemberSetupNotices';
import SuspendedProviderNotice from '../../components/common/SuspendedProviderNotice';
import OpenIncidentsNotice from '../../components/provider/OpenIncidentsNotice';
import { useTeamUpcomingJobs } from '../../hooks/useTeamUpcomingJobs';
import InviteMemberCard from '../../components/empresa/InviteMemberCard';
import MinNoticeCard from '../../components/empresa/MinNoticeCard';
import PhytosanitaryLicenseUpload from '../../components/gardener/PhytosanitaryLicenseUpload';
import TeamMemberCard from '../../components/empresa/TeamMemberCard';
import MarketingHub from '../../components/marketing/MarketingHub';
import ProviderSetupChecklist from '../../components/provider/ProviderSetupChecklist';
import ActivationResumeCard from '../../components/activation/ActivationResumeCard';
import ProfessionalHelpSheet, { HelpButton } from '../../components/provider/ProfessionalHelpSheet';
import { useActivationAutoOpen } from '../../activation/useActivationAutoOpen';
import { useProviderSetupStatus } from '../../hooks/useProviderSetupStatus';
import type { SetupTarget } from '../../shared/providerSetup';
import { useCompanyOnboarding } from '../../hooks/useCompanyOnboarding';
import { useProviderMode } from '../../hooks/useProviderMode';
import { PHYTO_SERVICE_NAME, useCompanyTeam, type TeamInvitation, type TeamMember } from '../../hooks/useCompanyTeam';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../contexts/AuthContext';

// Panel de la empresa (/empresa, GarSer Empresas F3.3). Decide adónde va cada cuenta según su
// alta y, con la empresa activa, muestra su equipo (invitar, servicios por persona, bajas) y
// sus datos. Servicios, precios y zona se editan con la misma pantalla que un autónomo
// (/empresa/configuracion): un solo sistema de precios.

type Tab = 'agenda' | 'team' | 'marketing' | 'company';
const TABS: Tab[] = ['agenda', 'team', 'marketing', 'company'];

const dateFmt = new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'short' });

const Spinner = () => (
  <div className="flex min-h-[60vh] items-center justify-center">
    <Loader2 className="h-8 w-8 animate-spin text-emerald-700" aria-label="Cargando" />
  </div>
);

const CompanyPanel: React.FC = () => {
  const { data, loading, error, refresh } = useCompanyTeam();
  // El modo (individual/equipo) lo decide el servidor: al dar de baja a alguien puede cambiar (D31, D39).
  const { refresh: refreshMode } = useProviderMode();
  const { openConfirm, confirmDialog } = useConfirmDialog();
  // El panel abre en la agenda (lo aprendido en el hito: «quién hace qué y cuándo» es lo diario),
  // salvo que el enlace pida otra pestaña (los avisos del carnet llevan a «Equipo» o «Tu empresa»).
  const [params] = useSearchParams();
  const [tab, setTab] = useState<Tab>(() => (TABS.includes(params.get('tab') as Tab) ? (params.get('tab') as Tab) : 'agenda'));
  const [showFormer, setShowFormer] = useState(false);
  const { user } = useAuth();
  // QA-070: quién va a qué, también en la pestaña «Equipo» (antes solo en la agenda).
  const upcomingByPerson = useTeamUpcomingJobs(user?.id);
  const navigate = useNavigate();
  // «Activa tu cuenta» (2026-11-11): el mismo estado que la guía; si falta algo por hacer, abre el cuestionario.
  const setup = useProviderSetupStatus();
  const activationPending = useActivationAutoOpen(setup.status);
  const [helpOpen, setHelpOpen] = useState(false);
  const [pendingRequests, setPendingRequests] = useState<number | null>(null);

  // «Completar la cuenta» desde Marketing: la guía va debajo del calendario, así que se baja hasta ella
  // cuando la agenda ya ha cargado (antes, al crecer, la empujaría fuera de la pantalla).
  const guideRef = useRef<HTMLDivElement>(null);
  const guideAsked = useRef(false);
  const showGuideIfAsked = useCallback(() => {
    if (!guideAsked.current) return;
    guideAsked.current = false;
    guideRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);

  // Solicitudes de reserva por responder (F4): la empresa es el proveedor de sus reservas.
  const loadPendingRequests = useCallback(async () => {
    if (!user?.id) return;
    const [{ count }, quotes] = await Promise.all([
      supabase.from('bookings').select('id', { count: 'exact', head: true }).eq('gardener_id', user.id).eq('status', 'pending'),
      // También los presupuestos por contestar, que tienen 24 horas de plazo.
      supabase.rpc('count_pending_quote_requests'),
    ]);
    setPendingRequests((count ?? 0) + (Number(quotes.data) || 0));
  }, [user?.id]);
  useEffect(() => { void loadPendingRequests(); }, [loadPendingRequests]);

  if (loading && !data) return <Spinner />;
  if (!data) {
    return (
      <div className="mx-auto w-full px-4 py-8 sm:max-w-xl">
        <div className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          <p>{error || 'No hemos podido cargar tu empresa.'}</p>
          <button type="button" onClick={() => void refresh()} className="mt-2 font-semibold underline">Reintentar</button>
        </div>
      </div>
    );
  }

  const active = data.members.filter((m) => m.status === 'active');
  const former = data.members.filter((m) => m.status !== 'active');
  // El carnet es de cada persona (D4): si el titular trabaja y la empresa hace tratamientos
  // químicos (fitosanitarios o desbroce con herbicida), él también sube el suyo.
  const ownerWorks = active.some((m) => m.role === 'owner' && m.counts_as_labour);
  const offersChemical = data.offers_chemical ?? data.offered_services.some((s) => s.name === PHYTO_SERVICE_NAME);
  const owner = active.find((m) => m.role === 'owner');

  const askDeactivate = (member: TeamMember) => {
    const name = member.full_name || member.email || 'esta persona';
    openConfirm({
      title: `¿Dar de baja a ${name}?`,
      message: 'Dejará de formar parte de tu equipo y no podrás asignarle trabajos. Su cuenta seguirá existiendo y podrás volver a invitarla.',
      confirmLabel: 'Dar de baja',
      tone: 'danger',
      onConfirm: async () => {
        const { error: rpcError } = await supabase.rpc('deactivate_company_member', { p_member_id: member.member_id });
        if (rpcError) {
          toast.error(rpcError.message || 'No se ha podido dar de baja.');
          return;
        }
        toast.success(`${name} ya no forma parte de tu equipo`);
        await refresh();
        // Si era el último, la cuenta vuelve al modo individual: se relee para que la app lo refleje al
        // momento (esta pantalla salta sola al panel de siempre y sale el aviso de la transición).
        await refreshMode();
      },
    });
  };

  const askRevoke = (invitation: TeamInvitation) => {
    openConfirm({
      title: '¿Anular la invitación?',
      message: `El enlace enviado a ${invitation.email} dejará de funcionar.`,
      confirmLabel: 'Anular',
      tone: 'danger',
      onConfirm: async () => {
        const { error: rpcError } = await supabase.rpc('revoke_company_invitation', { p_invitation_id: invitation.id });
        if (rpcError) {
          toast.error(rpcError.message || 'No se ha podido anular.');
          return;
        }
        toast.success('Invitación anulada');
        await refresh();
      },
    });
  };

  // Completar la cuenta profesional: cada paso lleva a la pantalla donde se arregla.
  const handleSetupNavigate = (target: SetupTarget) => {
    window.scrollTo({ top: 0 });
    switch (target.kind) {
      case 'profile':
        navigate(`/empresa/configuracion?tab=${target.tab}`);
        break;
      case 'schedule':
        navigate(`/empresa/horario${target.tab ? `?tab=${target.tab}` : ''}`);
        break;
      case 'member_schedule':
        navigate(`/empresa/equipo/${target.memberId}/horario${target.tab ? `?tab=${target.tab}` : ''}`);
        break;
      case 'team':
        setTab('team');
        void refresh();
        break;
      case 'company_license':
        setTab('company');
        break;
      case 'account':
        navigate('/account');
        break;
      case 'marketing':
        setTab('marketing');
        break;
    }
  };

  const c = data.company;

  const memberNotices = (
    <MemberSetupNotices
      members={data.members}
      onConfigureServices={(memberId) => {
        setTab('team');
        // Lleva a su tarjeta, donde se le asignan los servicios.
        setTimeout(() => document.getElementById(`member-${memberId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50);
      }}
    />
  );

  return (
    <div className="min-h-screen bg-gray-50">
      <AppHeader title={c.commercial_name || 'Tu empresa'} rightSlot={<HelpButton onClick={() => setHelpOpen(true)} />}>
        <div role="tablist" aria-label="Secciones del panel" className="flex gap-1 rounded-xl bg-gray-100 p-1">
          {([['agenda', 'Agenda'], ['team', 'Equipo'], ['marketing', 'Marketing'], ['company', 'Tu empresa']] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              onClick={() => {
                setTab(key);
                if (key === 'team') void refresh();
              }}
              className={`flex-auto rounded-lg px-1.5 py-2 text-sm font-semibold leading-tight transition-colors ${tab === key ? 'bg-white text-emerald-800 shadow-sm' : 'text-gray-600'}`}
            >
              {label}
            </button>
          ))}
        </div>
      </AppHeader>

      {/* Marketing usa todo el ancho en escritorio (materiales y mensajes en columnas). */}
      <main className={`mx-auto w-full space-y-4 px-4 py-4 ${tab === 'marketing' ? 'sm:max-w-5xl' : 'sm:max-w-xl'}`}>
        <SuspendedProviderNotice />
        {/* QA-192: también en el panel de empresa (el dueño responde por su equipo). */}
        {tab === 'agenda' && <OpenIncidentsNotice userId={user?.id} />}
        {tab === 'agenda' && activationPending && <ActivationResumeCard />}
        {tab === 'team' && memberNotices}
        {tab === 'agenda' ? (
          // Lo diario primero (2026-12-22): solicitudes y calendario; debajo, lo que queda por configurar.
          <>
            <CompanyAgenda pendingRequests={pendingRequests} onRefreshExtra={loadPendingRequests} onReady={showGuideIfAsked} />
            {memberNotices}
            {!activationPending && (
              <div ref={guideRef}>
                <ProviderSetupChecklist onNavigate={handleSetupNavigate} setup={setup} />
              </div>
            )}
          </>
        ) : tab === 'marketing' ? (
          <MarketingHub
            onCompleteAccount={() => {
              guideAsked.current = true;
              setTab('agenda');
              window.scrollTo({ top: 0 });
            }}
          />
        ) : tab === 'team' ? (
          <>
            {data.offered_services.length === 0 && (
              <Link to="/empresa/configuracion" className="flex items-start gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
                <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" />
                <span>
                  <span className="font-semibold">Aún no ofreces ningún servicio.</span> Actívalos con sus precios para poder repartirlos entre tu equipo.
                </span>
              </Link>
            )}

            <InviteMemberCard onInvited={() => void refresh()} />

            {data.invitations.length > 0 && (
              <section>
                <h2 className="mb-2 px-1 text-sm font-bold uppercase tracking-wide text-gray-500">Invitaciones pendientes</h2>
                <ul className="space-y-2">
                  {data.invitations.map((inv) => (
                    <li key={inv.id} className="flex items-center justify-between gap-3 rounded-2xl border border-gray-200 bg-white px-4 py-3">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-gray-900">{inv.email}</p>
                        <p className="flex items-center gap-1 text-xs text-gray-500">
                          <Clock className="h-3.5 w-3.5" /> Caduca el {dateFmt.format(new Date(inv.expires_at))}
                        </p>
                      </div>
                      <button type="button" onClick={() => askRevoke(inv)} className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-2 text-sm font-semibold text-red-600 hover:bg-red-50">
                        <X className="h-4 w-4" /> Anular
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <section>
              <h2 className="mb-2 px-1 text-sm font-bold uppercase tracking-wide text-gray-500">Tu equipo ({active.length})</h2>
              <ul className="space-y-3">
                {active.map((m) => (
                  <TeamMemberCard
                    key={`${m.member_id}:${m.services.map((s) => s.id).join(',')}`}
                    member={m}
                    offeredServices={data.offered_services}
                    offersChemical={offersChemical}
                    onChanged={() => void refresh()}
                    onAskDeactivate={askDeactivate}
                    upcoming={upcomingByPerson[m.user_id] ?? null}
                  />
                ))}
              </ul>
            </section>

            {former.length > 0 && (
              <section>
                <button type="button" onClick={() => setShowFormer((v) => !v)} className="px-1 text-sm font-semibold text-gray-600 underline">
                  {showFormer ? 'Ocultar' : 'Ver'} personas dadas de baja ({former.length})
                </button>
                {showFormer && (
                  <ul className="mt-2 space-y-2">
                    {former.map((m) => (
                      <li key={m.member_id} className="rounded-2xl border border-gray-200 bg-white px-4 py-3 text-sm text-gray-500">
                        {m.full_name || m.email}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}
          </>
        ) : (
          <>
            <Link to="/empresa/configuracion" className="flex items-center gap-3 rounded-2xl border border-gray-200 bg-white p-4 hover:bg-gray-50">
              <Settings2 className="h-6 w-6 shrink-0 text-emerald-700" />
              <span className="flex-1">
                <span className="block font-semibold text-gray-900">Servicios, precios y zona</span>
                <span className="block text-sm text-gray-600">Lo que ofreces a los clientes y hasta dónde vas.</span>
              </span>
              <ChevronRight className="h-5 w-5 text-gray-400" />
            </Link>

            {/* Las reseñas son las mismas de siempre (misma cuenta antes y después de tener equipo). */}
            <Link to="/empresa/resenas" className="flex items-center gap-3 rounded-2xl border border-gray-200 bg-white p-4 hover:bg-gray-50">
              <Star className="h-6 w-6 shrink-0 text-emerald-700" />
              <span className="flex-1">
                <span className="block font-semibold text-gray-900">Reseñas</span>
                <span className="block text-sm text-gray-600">Lo que dicen tus clientes. Puedes responderles.</span>
              </span>
              <ChevronRight className="h-5 w-5 text-gray-400" />
            </Link>

            <AssignmentModeCard mode={c.assignment_mode} onChanged={() => void refresh()} />

            <MaxCrewCard value={c.max_crew ?? 1} onChanged={() => void refresh()} />

            <AllowSplitJobsCard value={c.allow_split_jobs} onChanged={() => void refresh()} />

            <MinNoticeCard />

            {ownerWorks && (offersChemical || Boolean(owner?.license_status)) && (
              <PhytosanitaryLicenseUpload
                id="tu-carnet"
                intro="El tuyo, solo si tú vas a hacer tratamientos. Cada persona de tu equipo tiene el suyo: pídeselo o envíalo tú desde «Equipo»."
                onSubmitted={() => void refresh()}
              />
            )}

            <section className="rounded-2xl border border-gray-200 bg-white p-4">
              <h2 className="text-base font-bold text-gray-900">Datos de la empresa</h2>
              <dl className="mt-3 space-y-3 text-sm">
                {[
                  ['Nombre comercial', c.commercial_name],
                  ['Razón social', c.legal_name],
                  ['CIF', c.tax_id],
                  ['Teléfono', c.phone],
                  ['Dirección', c.address],
                ].map(([label, value]) => (
                  <div key={label}>
                    <dt className="text-gray-500">{label}</dt>
                    <dd className="font-medium text-gray-900">{value || '—'}</dd>
                  </div>
                ))}
              </dl>
              <p className="mt-4 text-xs text-gray-500">El nombre comercial, el teléfono y la dirección se cambian en «Servicios, precios y zona». Para cambiar la razón social o el CIF, escríbenos.</p>
            </section>
          </>
        )}
      </main>
      {confirmDialog}
      <ProfessionalHelpSheet open={helpOpen} onClose={() => setHelpOpen(false)} />
    </div>
  );
};

const CompanyHomePage: React.FC = () => {
  const { loading, stage } = useCompanyOnboarding();

  if (loading) return <Spinner />;
  if (stage === 'not_company') return <Navigate to="/dashboard" replace />;
  if (stage === 'none' || stage === 'draft') return <Navigate to="/empresa/solicitud" replace />;
  if (stage === 'submitted' || stage === 'rejected') return <Navigate to="/empresa/estado" replace />;

  return <CompanyPanel />;
};

export default CompanyHomePage;
