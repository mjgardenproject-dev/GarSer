import React, { lazy, Suspense } from 'react';
import { Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import AppHeader from '../../components/common/AppHeader';
import { useGoBack } from '../../hooks/useGoBack';
import { useProviderMode } from '../../hooks/useProviderMode';
import { PROVIDER_PATHS, setupTargetPath } from '../../utils/providerPaths';
import BusinessPage from './BusinessPage';
import { PageSpinner } from './PageStates';
import type { ProfileSection } from '../../components/gardener/ProfileSettings';

// Las pantallas que se abren desde «Mi negocio» (/mi-negocio/*). Son las de siempre: aquí solo se les pone la
// cabecera común y la vuelta atrás.
const ProfileSettings = lazy(() => import('../../components/gardener/ProfileSettings'));
const GardenerReviews = lazy(() => import('../../components/gardener/GardenerReviews'));
const MarketingHub = lazy(() => import('../../components/marketing/MarketingHub'));
const ProviderSetupChecklist = lazy(() => import('../../components/provider/ProviderSetupChecklist'));
const TeamPage = lazy(() => import('./TeamPage'));
const DispatchSettings = lazy(() => import('./TeamSettings').then((m) => ({ default: m.DispatchSettings })));
const CompanyDetails = lazy(() => import('./TeamSettings').then((m) => ({ default: m.CompanyDetails })));

const Screen: React.FC<{ title: string; wide?: boolean; children: React.ReactNode }> = ({ title, wide = false, children }) => (
  <>
    <AppHeader title={title} onBack={useGoBack(PROVIDER_PATHS.business)} />
    <main className={`mx-auto w-full px-1 py-4 ${wide ? 'max-w-5xl' : 'max-w-xl'}`}>{children}</main>
  </>
);

const Profile: React.FC<{ section: ProfileSection }> = ({ section }) => {
  const goBack = useGoBack(PROVIDER_PATHS.business);
  const { isTeam } = useProviderMode();
  return (
    <>
      <ProfileSettings key={section} section={section} onBack={goBack} />
      {section === 'personal' && isTeam && <div className="mx-auto w-full max-w-3xl pb-4 sm:px-6 md:max-w-4xl"><CompanyDetails /></div>}
    </>
  );
};

const BusinessRoutes: React.FC = () => {
  const navigate = useNavigate();
  const { isTeam } = useProviderMode();
  return (
    <Suspense fallback={<PageSpinner />}>
      <Routes>
        <Route index element={<BusinessPage />} />
        <Route path="servicios" element={<Profile section="services" />} />
        <Route path="zona" element={<Profile section="coverage" />} />
        <Route path="perfil" element={<Profile section="personal" />} />
        <Route path="equipo" element={<TeamPage />} />
        <Route path="reparto" element={isTeam ? <Screen title="Reparto de trabajos"><DispatchSettings /></Screen> : <Navigate to={PROVIDER_PATHS.business} replace />} />
        <Route path="resenas" element={<Screen title="Reseñas"><GardenerReviews /></Screen>} />
        <Route path="clientes" element={<Screen title="Conseguir clientes" wide><MarketingHub onCompleteAccount={() => navigate(PROVIDER_PATHS.setup)} /></Screen>} />
        <Route path="completar" element={<Screen title="Tu cuenta"><ProviderSetupChecklist dismissible={false} onNavigate={(target) => navigate(setupTargetPath(target))} /></Screen>} />
        <Route path="*" element={<Navigate to={PROVIDER_PATHS.business} replace />} />
      </Routes>
    </Suspense>
  );
};

export default BusinessRoutes;
