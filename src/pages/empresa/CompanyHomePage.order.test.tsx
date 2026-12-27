// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// Orden de la «Agenda» del panel de equipo (2026-12-22): solicitudes y calendario primero; lo que queda
// por configurar (personas del equipo y «Completa tu cuenta»), debajo.

const mocks = vi.hoisted(() => ({ ready: undefined as undefined | (() => void) }));

vi.mock('../../hooks/useCompanyOnboarding', () => ({ useCompanyOnboarding: () => ({ loading: false, stage: 'approved' }) }));
vi.mock('../../hooks/useProviderMode', () => ({ useProviderMode: () => ({ refresh: vi.fn() }) }));
vi.mock('../../hooks/useProviderSetupStatus', () => ({ useProviderSetupStatus: () => ({ status: null, loading: false, error: null, refresh: vi.fn() }) }));
vi.mock('../../hooks/useTeamUpcomingJobs', () => ({ useTeamUpcomingJobs: () => ({}) }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('../../lib/supabase', () => ({ supabase: { rpc: vi.fn(), from: vi.fn(), functions: { invoke: vi.fn() }, auth: {} } }));
vi.mock('../../hooks/useCompanyTeam', () => ({
  PHYTO_SERVICE_NAME: 'Servicios fitosanitarios',
  useCompanyTeam: () => ({
    data: { company: { commercial_name: 'Jardines' }, members: [], invitations: [], offered_services: [], offers_chemical: false },
    loading: false, error: null, refresh: vi.fn(),
  }),
}));
vi.mock('../../components/common/AppHeader', () => ({ default: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock('../../components/common/SuspendedProviderNotice', () => ({ default: () => null }));
vi.mock('../../components/provider/OpenIncidentsNotice', () => ({ default: () => null }));
vi.mock('../../components/provider/ProfessionalHelpSheet', () => ({ default: () => null, HelpButton: () => null }));
vi.mock('../../components/empresa/InviteMemberCard', () => ({ default: () => <p>Invitar</p> }));
vi.mock('../../components/empresa/MemberSetupNotices', () => ({ default: () => <p>Configurar a Ana</p> }));
vi.mock('../../components/provider/ProviderSetupChecklist', () => ({ default: () => <p>Guía</p> }));
vi.mock('../../components/empresa/planner/CompanyAgenda', () => ({
  default: ({ onReady }: { onReady?: () => void }) => { mocks.ready = onReady; return <p>Calendario</p>; },
}));
vi.mock('../../components/marketing/MarketingHub', () => ({
  default: ({ onCompleteAccount }: { onCompleteAccount: () => void }) => <button onClick={onCompleteAccount}>Completar cuenta</button>,
}));

import CompanyHomePage from './CompanyHomePage';

const before = (a: string, b: string) =>
  Boolean(screen.getByText(a).compareDocumentPosition(screen.getByText(b)) & Node.DOCUMENT_POSITION_FOLLOWING);

describe('orden del panel de equipo', () => {
  const scrollIntoView = vi.fn();
  beforeEach(() => {
    scrollIntoView.mockClear();
    Element.prototype.scrollIntoView = scrollIntoView;
    window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
    render(<MemoryRouter><CompanyHomePage /></MemoryRouter>);
  });
  afterEach(cleanup);

  it('en «Agenda», el calendario va antes que lo que queda por configurar', () => {
    expect(before('Calendario', 'Configurar a Ana')).toBe(true);
    expect(before('Configurar a Ana', 'Guía')).toBe(true);
    mocks.ready?.();
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it('en «Equipo», el aviso de configurar a una persona sigue arriba', () => {
    fireEvent.click(screen.getByRole('tab', { name: 'Equipo' }));
    expect(before('Configurar a Ana', 'Invitar')).toBe(true);
  });

  it('«Completar cuenta» desde Marketing baja hasta la guía cuando la agenda ha cargado, una sola vez', () => {
    fireEvent.click(screen.getByRole('tab', { name: 'Marketing' }));
    fireEvent.click(screen.getByText('Completar cuenta'));
    expect(scrollIntoView).not.toHaveBeenCalled();
    mocks.ready?.();
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect((scrollIntoView.mock.contexts[0] as HTMLElement).textContent).toBe('Guía');
    mocks.ready?.();
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });
});
