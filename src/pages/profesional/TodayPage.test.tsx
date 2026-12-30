// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { format, addDays } from 'date-fns';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  requests: [] as unknown[], jobs: [] as unknown[], quotes: [] as unknown[], loadFailed: false, activation: false, team: false,
  required: true, createdAt: '2027-01-01', rpc: vi.fn(async () => ({ error: null })),
}));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'pro', created_at: h.createdAt } }) }));
vi.mock('../../lib/supabase', () => ({ supabase: { rpc: h.rpc } }));
vi.mock('../../hooks/useBookingRequests', () => ({ useBookingRequests: () => ({ requests: h.requests, loading: false, loadFailed: h.loadFailed, workers: {}, refresh: vi.fn() }) }));
vi.mock('../../hooks/useGardenerJobs', () => ({ useGardenerJobs: () => ({ jobs: h.jobs, loading: false, loadFailed: false, refresh: vi.fn() }) }));
vi.mock('../../hooks/useBookingWorkers', () => ({ useBookingWorkers: () => ({}) }));
vi.mock('../../hooks/useProviderMode', () => ({ useProviderMode: () => ({ isTeam: h.team }) }));
vi.mock('../../hooks/useCompanyTeam', () => ({ useCompanyTeam: () => ({ data: { members: [{ member_id: 'm1', role: 'employee', status: 'active', is_configured: false, has_recurring_schedule: true, services: [], full_name: 'Ana Ruiz' }] } }) }));
vi.mock('../../hooks/useProviderSetupStatus', () => ({ useProviderSetupStatus: () => ({ status: { suspended: false } }) }));
vi.mock('../../shared/providerSetup', () => ({ buildProviderSetupSteps: () => ({ allRequiredDone: h.required, headline: { tone: h.required ? 'success' : 'warning', title: 'Aún no apareces', detail: 'Te falta el horario.' } }) }));
vi.mock('../../activation/useActivationAutoOpen', () => ({ useActivationAutoOpen: () => h.activation }));
vi.mock('../../hooks/useRefreshOnReturn', () => ({ useRefreshOnReturn: () => undefined }));
vi.mock('../../utils/quoteRequestService', () => ({ listQuoteRequests: async () => h.quotes }));
vi.mock('../../components/common/SuspendedProviderNotice', () => ({ default: () => null }));
vi.mock('../../components/provider/OpenIncidentsNotice', () => ({ default: () => <p>incidencias</p> }));
vi.mock('../../components/activation/ActivationResumeCard', () => ({ default: () => <p>Continuar activación</p> }));

import TodayPage from './TodayPage';

const day = (n: number) => format(addDays(new Date(), n), 'yyyy-MM-dd');
const row = (id: string, n: number, extra = {}) => ({ id, date: day(n), start_time: '09:00:00', duration_hours: 2, status: 'confirmed', total_price: 50, services: { name: `Trabajo ${id}` }, ...extra });
const show = async () => { render(<MemoryRouter><TodayPage /></MemoryRouter>); await screen.findByText('Todas las solicitudes y presupuestos'); };

describe('«Hoy»', () => {
  beforeEach(() => {
    Object.assign(h, { requests: [], jobs: [], quotes: [], loadFailed: false, activation: false, team: false, required: true, createdAt: '2027-01-01' });
    localStorage.clear();
  });
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('sin nada: «Todo al día» y cómo conseguir clientes', async () => {
    await show();
    expect(screen.getByText('Todo al día')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Conseguir clientes' }).getAttribute('href')).toBe('/mi-negocio/clientes');
  });

  it('lo que hay que contestar va antes que los trabajos de hoy; lo que espera al cliente, aparte', async () => {
    h.requests = [row('nueva', 3, { status: 'pending' }), row('propuesta', 4, { status: 'pending', price_change_status: 'pending_client_acceptance' })];
    h.jobs = [row('hoy', 0), row('manana', 1), row('otra', 1)];
    await show();
    expect(screen.getAllByRole('heading', { level: 2 }).map((e) => e.textContent)).toEqual(['Por contestar', 'Trabajos de hoy', 'Esperando al cliente']);
    expect(screen.getByRole('link', { name: /Trabajo nueva/ }).getAttribute('href')).toBe('/solicitudes/nueva');
    expect(screen.getByRole('link', { name: /Trabajo hoy/ }).getAttribute('href')).toBe('/trabajos/hoy');
    expect(screen.getByText(/Próximo: mañana, 2 trabajos/)).toBeTruthy();
    expect(screen.queryByText('Todo al día')).toBeNull();
  });

  it('enseña un solo aviso de configuración: activación, si no lo que falta, si no el equipo', async () => {
    Object.assign(h, { activation: true, required: false, team: true, createdAt: '2026-01-01' });
    await show();
    expect(screen.getByText('Continuar activación')).toBeTruthy();
    expect(screen.queryByText('Aún no apareces')).toBeNull();
    cleanup();
    h.activation = false;
    await show();
    expect(screen.getByRole('link', { name: 'Ver qué falta' }).getAttribute('href')).toBe('/mi-negocio/completar');
    expect(screen.queryByText(/Ana Ruiz/)).toBeNull();
    cleanup();
    h.required = true;
    await show();
    expect(screen.getByRole('link', { name: 'Configurar a Ana' }).getAttribute('href')).toBe('/mi-negocio/equipo');
  });

  it('«Tus ajustes están ahora en Mi negocio» sale una vez, y solo a quien ya tenía cuenta', async () => {
    await show();
    expect(screen.queryByText(/Tus ajustes están ahora/)).toBeNull();
    cleanup();
    h.createdAt = '2026-01-01';
    await show();
    fireEvent.click(screen.getByRole('button', { name: 'Entendido' }));
    expect(screen.queryByText(/Tus ajustes están ahora/)).toBeNull();
    cleanup();
    await show();
    expect(screen.queryByText(/Tus ajustes están ahora/)).toBeNull();
  });

  it('si algo no carga lo dice, y no afirma que está todo al día', async () => {
    h.loadFailed = true;
    await show();
    expect(screen.getByRole('alert').textContent).toContain('Reintentar');
    expect(screen.queryByText('Todo al día')).toBeNull();
  });

  it('mantiene al día el horario fijo del autónomo, como hacía el panel', async () => {
    await show();
    expect(h.rpc).toHaveBeenCalledWith('generate_recurring_slots', { target_gardener_id: 'pro', force_regenerate: false });
  });
});
