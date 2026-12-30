import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, Clock, X } from 'lucide-react';
import toast from 'react-hot-toast';
import AppHeader from '../../components/common/AppHeader';
import { useConfirmDialog } from '../../components/common/ConfirmDialog';
import InviteMemberCard from '../../components/empresa/InviteMemberCard';
import MemberSetupNotices from '../../components/empresa/MemberSetupNotices';
import TeamMemberCard from '../../components/empresa/TeamMemberCard';
import TeamEntryCard from '../../components/provider/TeamEntryCard';
import { useAuth } from '../../contexts/AuthContext';
import { PHYTO_SERVICE_NAME, useCompanyTeam, type TeamInvitation, type TeamMember } from '../../hooks/useCompanyTeam';
import { useGoBack } from '../../hooks/useGoBack';
import { useProviderMode } from '../../hooks/useProviderMode';
import { useTeamUpcomingJobs } from '../../hooks/useTeamUpcomingJobs';
import { supabase } from '../../lib/supabase';
import { PROVIDER_PATHS } from '../../utils/providerPaths';
import { LoadError, PageSpinner } from './PageStates';

// «Equipo» (/mi-negocio/equipo). Quien trabaja solo ve cómo añadir a alguien; con equipo, invitar, servicios y
// horario de cada persona, y bajas (antes, la pestaña «Equipo» del panel de empresa).

const dateFmt = new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'short' });

const TeamList: React.FC = () => {
  const { data, loading, error, refresh } = useCompanyTeam();
  // El modo (individual/equipo) lo decide el servidor: al dar de baja a alguien puede cambiar (D31, D39).
  const { refresh: refreshMode } = useProviderMode();
  const { openConfirm, confirmDialog } = useConfirmDialog();
  const [showFormer, setShowFormer] = useState(false);
  const { user } = useAuth();
  // QA-070: quién va a qué.
  const upcomingByPerson = useTeamUpcomingJobs(user?.id);

  if (loading && !data) return <PageSpinner />;
  if (!data) return <LoadError text={error || 'No hemos podido cargar tu equipo.'} onRetry={refresh} />;

  const active = data.members.filter((m) => m.status === 'active');
  const former = data.members.filter((m) => m.status !== 'active');
  const offersChemical = data.offers_chemical ?? data.offered_services.some((s) => s.name === PHYTO_SERVICE_NAME);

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

  return (
    <div className="space-y-4">
      <MemberSetupNotices
        members={data.members}
        onConfigureServices={(memberId) => document.getElementById(`member-${memberId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })}
      />
      {data.offered_services.length === 0 && (
        <Link to={PROVIDER_PATHS.services} className="flex items-start gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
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
      {confirmDialog}
    </div>
  );
};

const TeamPage: React.FC = () => {
  const goBack = useGoBack(PROVIDER_PATHS.business);
  const { isTeam } = useProviderMode();
  return (
    <>
      <AppHeader title="Equipo" onBack={goBack} />
      <main className="mx-auto w-full max-w-xl px-1 py-4">{isTeam ? <TeamList /> : <TeamEntryCard />}</main>
    </>
  );
};

export default TeamPage;
