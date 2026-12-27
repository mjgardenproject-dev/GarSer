import type { SetupTarget } from '../shared/providerSetup';

// Direcciones del panel del profesional (menú único, 2026-12-27). Autónomo y equipo comparten todas menos «Hoy»,
// que con equipo vive en /empresa. Aquí está también a dónde va cada dirección ANTIGUA: salen en correos y avisos
// ya enviados, así que no se pueden retirar.

export const BUSINESS = '/mi-negocio';
export const PROVIDER_PATHS = {
  today: '/dashboard',
  requests: '/solicitudes',
  agenda: '/bookings',
  allJobs: '/bookings?ver=todos',
  schedule: '/mi-horario',
  business: BUSINESS,
  services: `${BUSINESS}/servicios`,
  coverage: `${BUSINESS}/zona`,
  profile: `${BUSINESS}/perfil`,
  team: `${BUSINESS}/equipo`,
  dispatch: `${BUSINESS}/reparto`,
  reviews: `${BUSINESS}/resenas`,
  clients: `${BUSINESS}/clientes`,
  setup: `${BUSINESS}/completar`,
  account: '/account',
} as const;

const PROFILE_TABS: Record<string, string> = {
  services: PROVIDER_PATHS.services,
  coverage: PROVIDER_PATHS.coverage,
  personal: PROVIDER_PATHS.profile,
};

const withTab = (path: string, tab?: string | null) => (tab === 'recurring' ? `${path}?tab=recurring` : path);

/** La pantalla nueva de una dirección antigua, o `null` si esa dirección sigue siendo la suya. */
export function legacyProviderPath(pathname: string, search = ''): string | null {
  const tab = new URLSearchParams(search).get('tab');
  switch (pathname) {
    case '/dashboard':
      if (tab === 'requests') return PROVIDER_PATHS.requests;
      return (tab && PROFILE_TABS[tab]) || null;
    case '/empresa':
      if (tab === 'agenda') return PROVIDER_PATHS.agenda;
      if (tab === 'team') return PROVIDER_PATHS.team;
      if (tab === 'marketing') return PROVIDER_PATHS.clients;
      if (tab === 'company') return PROVIDER_PATHS.profile;
      return null;
    case '/empresa/solicitudes': return PROVIDER_PATHS.requests;
    case '/empresa/configuracion': return (tab && PROFILE_TABS[tab]) || PROVIDER_PATHS.services;
    case '/empresa/resenas': return PROVIDER_PATHS.reviews;
    case '/empresa/horario': return withTab(PROVIDER_PATHS.schedule, tab);
    default: return null;
  }
}

/** Dónde se arregla cada paso de «Completa tu cuenta profesional». */
export function setupTargetPath(target: SetupTarget): string {
  switch (target.kind) {
    case 'profile': return PROFILE_TABS[target.tab];
    case 'schedule': return withTab(PROVIDER_PATHS.schedule, target.tab);
    case 'member_schedule': return withTab(`/empresa/equipo/${target.memberId}/horario`, target.tab);
    case 'team': return PROVIDER_PATHS.team;
    case 'company_license': return PROVIDER_PATHS.profile;
    case 'account': return PROVIDER_PATHS.account;
    case 'marketing': return PROVIDER_PATHS.clients;
  }
}
