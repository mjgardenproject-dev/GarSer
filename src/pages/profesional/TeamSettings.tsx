import React from 'react';
import FoldSection from '../../components/common/FoldSection';
import AllowSplitJobsCard from '../../components/empresa/AllowSplitJobsCard';
import AssignmentModeCard from '../../components/empresa/AssignmentModeCard';
import MaxCrewCard from '../../components/empresa/MaxCrewCard';
import MinNoticeCard from '../../components/empresa/MinNoticeCard';
import PhytosanitaryLicenseUpload from '../../components/gardener/PhytosanitaryLicenseUpload';
import { PHYTO_SERVICE_NAME, useCompanyTeam } from '../../hooks/useCompanyTeam';
import { LoadError, PageSpinner } from './PageStates';

// Ajustes que solo existen con equipo (antes, la pestaña «Tu empresa»).

/** Cómo se reparten los trabajos: lo que casi todos cambian, a la vista; el resto, plegado. */
export const DispatchSettings: React.FC = () => {
  const { data, loading, error, refresh } = useCompanyTeam();
  if (loading && !data) return <PageSpinner />;
  if (!data) return <LoadError text={error || 'No hemos podido cargar los ajustes.'} onRetry={refresh} />;
  const c = data.company;
  return (
    <div className="space-y-4">
      <AssignmentModeCard mode={c.assignment_mode} onChanged={() => void refresh()} />
      <FoldSection title="Más ajustes" summary="Personas por trabajo, turnos y antelación">
        <div className="space-y-4">
          <MaxCrewCard value={c.max_crew ?? 1} onChanged={() => void refresh()} />
          <AllowSplitJobsCard value={c.allow_split_jobs} onChanged={() => void refresh()} />
          <MinNoticeCard />
        </div>
      </FoldSection>
    </div>
  );
};

/** El carnet del titular y los datos de la empresa, debajo del perfil. */
export const CompanyDetails: React.FC = () => {
  const { data, loading, error, refresh } = useCompanyTeam();
  if (loading && !data) return <PageSpinner />;
  if (!data) return <LoadError text={error || 'No hemos podido cargar los datos de tu empresa.'} onRetry={refresh} />;
  const c = data.company;
  const owner = data.members.find((m) => m.status === 'active' && m.role === 'owner');
  // El carnet es de cada persona (D4): si el titular trabaja y la empresa hace tratamientos químicos
  // (fitosanitarios o desbroce con herbicida), él también sube el suyo.
  const offersChemical = data.offers_chemical ?? data.offered_services.some((s) => s.name === PHYTO_SERVICE_NAME);
  return (
    <div className="space-y-4">
      {owner?.counts_as_labour && (offersChemical || Boolean(owner.license_status)) && (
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
        <p className="mt-4 text-xs text-gray-500">El nombre comercial y el teléfono se cambian arriba; la dirección, en «Zona de trabajo». Para cambiar la razón social o el CIF, escríbenos.</p>
      </section>
    </div>
  );
};
