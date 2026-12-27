import React from 'react';
import { useSearchParams } from 'react-router-dom';
import AvailabilityManager from '../../components/gardener/AvailabilityManager';
import { useGoBack } from '../../hooks/useGoBack';
import { useProviderMode } from '../../hooks/useProviderMode';
import { PROVIDER_PATHS } from '../../utils/providerPaths';

/** «Mi horario» (/mi-horario). Con equipo, las horas ocupadas son las de su agenda y no las de toda la empresa. */
const SchedulePage: React.FC = () => {
  const goBack = useGoBack(PROVIDER_PATHS.agenda);
  const { isTeam } = useProviderMode();
  // «Completar la cuenta» lo abre en «Horario fijo» (?tab=recurring) para crearlo.
  const [params] = useSearchParams();
  return <AvailabilityManager onBack={goBack} busyFrom={isTeam ? 'me' : 'provider'} initialTab={params.get('tab') === 'recurring' ? 'recurring' : 'weekly'} />;
};

export default SchedulePage;
