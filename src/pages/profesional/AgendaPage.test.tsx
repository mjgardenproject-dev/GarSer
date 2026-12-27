// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { addDays, format } from 'date-fns';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  team: false, jobs: [] as unknown[], requests: [] as unknown[], loadFailed: false, hoursFailed: false,
  rows: {} as Record<string, Array<{ hour: number; available: boolean }>>, busy: {} as Record<string, Set<number>>,
  setBlocked: vi.fn(async (_d: string, hours: number[]) => hours.length), schedule: null as unknown, toast: vi.fn(), error: vi.fn(),
}));
vi.mock('react-hot-toast', () => ({ default: Object.assign(h.toast, { error: h.error, success: vi.fn() }) }));
vi.mock('../../lib/supabase', () => ({ supabase: {} }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'yo' } }) }));
vi.mock('../../hooks/useProviderMode', () => ({ useProviderMode: () => ({ isTeam: h.team }) }));
vi.mock('../../hooks/useRefreshOnReturn', () => ({ useRefreshOnReturn: () => undefined }));
vi.mock('../../hooks/useGardenerJobs', () => ({ useGardenerJobs: () => ({ jobs: h.jobs, loading: false, loadFailed: h.loadFailed, refresh: vi.fn(), userId: 'yo' }) }));
vi.mock('../../hooks/useBookingRequests', () => ({ useBookingRequests: () => ({ requests: h.requests, loading: false, loadFailed: false, refresh: vi.fn() }) }));
vi.mock('../../hooks/useMyHours', () => ({ useMyHours: () => ({ rows: h.rows, busy: h.busy, loading: false, failed: h.hoursFailed, refresh: vi.fn(), setBlocked: h.setBlocked }) }));
vi.mock('../../hooks/useCompanySchedule', async (orig) => ({ ...(await orig<object>()), useCompanySchedule: () => ({ data: h.schedule, loading: false, error: null, refresh: vi.fn() }) }));
vi.mock('../../hooks/useBookingWorkers', () => ({ useBookingWorkers: () => ({ a: { workerId: 'yo', name: 'Antonio', isMe: true, pending: false, people: [{ workerId: 'yo', name: 'Antonio', isMe: true, hours: [9] }] } }) }));
vi.mock('../../utils/maintenancePlans', () => ({ fetchMyMaintenancePlans: async () => [], FREQUENCY_LABEL: {} }));
vi.mock('../../components/maintenance/MaintenancePlansSection', () => ({ default: () => null }));
vi.mock('../../components/quotes/ProviderQuoteRequests', () => ({ default: () => <p>presupuestos</p> }));
vi.mock('../../components/empresa/planner/JobSheet', () => ({ default: () => <p>hoja de reparto</p> }));

import AgendaPage from './AgendaPage';

const day = format(addDays(new Date(), 10), 'yyyy-MM-dd');
const job = (id: string, extra = {}) => ({ id, date: day, start_time: '10:00:00', duration_hours: 2, status: 'confirmed', services: { name: `Trabajo ${id}` }, ...extra });
const open = (...hours: number[]) => hours.map((hour) => ({ hour, available: true }));
const Where = () => { const l = useLocation(); return <output>{l.pathname + l.search}</output>; };
const show = (query = `?dia=${day}`) => render(<MemoryRouter initialEntries={[`/bookings${query}`]}><AgendaPage /><Where /></MemoryRouter>);

describe('«Agenda»', () => {
  beforeEach(() => { Object.assign(h, { team: false, jobs: [], requests: [], loadFailed: false, hoursFailed: false, rows: {}, busy: {}, schedule: null }); });
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('el día en orden: huecos, trabajos y solicitudes por contestar, sin ofrecer sus horas', () => {
    h.rows = { [day]: open(8, 9, 10, 11, 12, 13, 14) };
    h.jobs = [job('a')];
    h.requests = [job('s', { start_time: undefined, start_hour: 13, duration_hours: 1, status: 'pending' })];
    show();
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      expect.stringContaining('08:00–10:00'), expect.stringContaining('Trabajo a'), expect.stringContaining('12:00–13:00'),
      expect.stringMatching(/^13:00.*Por contestar/), expect.stringContaining('14:00–15:00'),
    ]);
    expect(screen.getByRole('link', { name: /Trabajo s/ }).getAttribute('href')).toBe('/solicitudes/s');
  });

  it('bloquear manda solo las horas de ese hueco; lo bloqueado se deshace', async () => {
    h.rows = { [day]: [...open(8, 9), { hour: 12, available: false }] };
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Bloquear de 08:00 a 10:00' }));
    await waitFor(() => expect(h.setBlocked).toHaveBeenCalledWith(day, [8, 9], true));
    fireEvent.click(screen.getByRole('button', { name: 'Deshacer el bloqueo de 12:00 a 13:00' }));
    await waitFor(() => expect(h.setBlocked).toHaveBeenCalledWith(day, [12], false));
    expect(h.toast).not.toHaveBeenCalled();
  });

  it('si una hora se reservó entre tanto, o no se guarda, lo dice', async () => {
    h.rows = { [day]: open(8, 9) };
    h.setBlocked.mockResolvedValueOnce(1);
    show();
    fireEvent.click(screen.getByRole('button', { name: /Bloquear/ }));
    await waitFor(() => expect(h.toast).toHaveBeenCalledWith(expect.stringContaining('acaba de reservarse')));
    h.setBlocked.mockRejectedValueOnce(new Error('x'));
    fireEvent.click(await screen.findByRole('button', { name: /Bloquear/ }));
    await waitFor(() => expect(h.error).toHaveBeenCalled());
  });

  it('si no se sabe qué está ocupado, no ofrece huecos', () => {
    h.rows = { [day]: open(8, 9) };
    h.loadFailed = true;
    show();
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Bloquear/ })).toBeNull();
    cleanup();
    Object.assign(h, { loadFailed: false, hoursFailed: true });
    show();
    expect(screen.queryByRole('button', { name: /Bloquear/ })).toBeNull();
  });

  it('un día pasado no tiene huecos; un día sin horario lo explica', () => {
    const past = format(addDays(new Date(), -10), 'yyyy-MM-dd');
    h.rows = { [past]: open(8, 9) };
    show(`?dia=${past}`);
    expect(screen.getByText('Ese día no tuviste trabajos.')).toBeTruthy();
    cleanup();
    show();
    expect(screen.getByRole('link', { name: 'Abrir horas en «Mi horario»' }).getAttribute('href')).toBe('/mi-horario');
  });

  it('«Todas» trae presupuestos y trabajos, y conserva el día al volver', () => {
    h.jobs = [job('a')];
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Todas' }));
    expect(screen.getByText('presupuestos')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Trabajo a/ })).toBeTruthy();
    expect(screen.getByText(`/bookings?ver=todos&dia=${day}`)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Por día' }));
    expect(screen.getByText(`/bookings?dia=${day}`)).toBeTruthy();
  });

  it('una fecha inventada en la dirección abre hoy', () => {
    show('?dia=2026-99-99');
    expect(document.querySelector('[aria-current="date"]')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('equipo: horas por persona, filtro, y solo sus propios huecos se bloquean', () => {
    h.team = true;
    h.rows = { [day]: open(8, 9) };
    h.jobs = [job('a'), job('b')];
    h.schedule = {
      members: [{ user_id: 'yo', name: 'Antonio Ruiz', role: 'owner', works: true }, { user_id: 'm', name: 'Marta Gil', role: 'employee', works: true }],
      free: [{ user_id: 'm', date: day, hours: [9, 10] }],
      jobs: [{ booking_id: 'b', date: day, start_hour: 11, duration: 1, status: 'confirmed', service: 'Setos', client_name: 'Laura', address: null, assignment_pending: false, hours: [{ date: day, hour: 11, worker_id: 'm' }] }],
    };
    show();
    expect(screen.getAllByRole('button', { name: /^Bloquear/ })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Marta' }));
    expect(screen.queryByText(/Antonio Ruiz/)).toBeNull();
    expect(screen.queryByRole('button', { name: /^Bloquear/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '11:00: Setos' }));
    expect(screen.getByText('hoja de reparto')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Por semana' }));
    expect(screen.getByRole('button', { name: `Marta Gil, ${day}: 1 horas de trabajo, 2 libres` })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Tú' }));
    fireEvent.click(screen.getByRole('button', { name: 'Todas' }));
    expect(screen.getByRole('link', { name: /Trabajo a/ })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Trabajo b/ })).toBeNull();
  });
});
