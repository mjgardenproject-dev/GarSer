// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  job: {} as Record<string, unknown>, refresh: vi.fn(async () => undefined), team: false,
  cancel: vi.fn(async () => ({ moneyStatus: 'ok' })), finish: vi.fn(async () => ({ idempotent: false })), arrival: 'closed', canFinish: false,
}));
vi.mock('../../hooks/useGardenerJobs', () => ({
  INCIDENT_KIND_LABELS: { billing: 'Problema con el cobro' },
  useGardenerJobs: () => ({ jobs: h.job.id ? [h.job] : [], loading: false, loadFailed: false, refresh: h.refresh, userId: 'pro' }),
}));
vi.mock('../../hooks/useProviderMode', () => ({ useProviderMode: () => ({ isTeam: h.team }) }));
vi.mock('../../hooks/useBookingWorkers', () => ({ useBookingWorkers: () => ({}) }));
vi.mock('../../lib/supabase', () => ({ supabase: {} }));
vi.mock('../../components/chat/ChatWindow', () => ({ default: () => <p>chat abierto</p> }));
vi.mock('../../components/gardener/OnSitePriceChange', () => ({ default: () => <p>cambio al llegar</p> }));
vi.mock('../../components/empresa/planner/JobSheet', () => ({ default: () => null }));
vi.mock('../../utils/bookingIncidentService', () => ({ markGardenerFinished: h.finish, respondToIncident: vi.fn() }));
vi.mock('../../utils/bookingLifecycleService', () => ({ cancelBooking: h.cancel, canMarkGardenerFinished: () => h.canFinish, getBookingServiceStart: () => null }));
vi.mock('../../utils/onSitePriceChange', () => ({ onSiteState: () => h.arrival }));

import JobPage from './JobPage';

const show = () => render(
  <MemoryRouter initialEntries={['/trabajos/b1']}>
    <Routes>
      <Route path="/trabajos/:id" element={<JobPage />} />
      <Route path="/solicitudes/:id" element={<p>pantalla de solicitud</p>} />
    </Routes>
  </MemoryRouter>,
);

describe('pantalla de un trabajo', () => {
  beforeEach(() => {
    Object.assign(h, { team: false, arrival: 'closed', canFinish: false });
    h.job = { id: 'b1', status: 'confirmed', date: '2026-12-29', start_time: '09:00:00', duration_hours: 3, total_price: 96, management_fee: 12, management_fee_source: 'stripe', client_address: 'Calle Uno 1', services: { name: 'Poda de setos' }, client_profile: { full_name: 'Lucía', phone: '600000000' } };
  });
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('contacto a mano: cómo llegar, llamar y chat', () => {
    show();
    expect(screen.getByRole('link', { name: 'Cómo llegar' }).getAttribute('href')).toContain('Calle%20Uno%201');
    expect(screen.getByRole('link', { name: 'Llamar' }).getAttribute('href')).toBe('tel:600000000');
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    expect(screen.getByText('chat abierto')).toBeTruthy();
  });

  it('«Cancelar reserva» avisa de la valoración de 1 estrella y solo cancela al confirmar', async () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar reserva' }));
    expect(screen.getByRole('dialog').textContent).toContain('valoración de 1 estrella');
    fireEvent.click(screen.getByRole('button', { name: 'No, mantenerla' }));
    expect(h.cancel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar reserva' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sí, cancelar' }));
    await waitFor(() => expect(h.cancel).toHaveBeenCalledWith('b1'));
    expect(h.refresh).toHaveBeenCalled();
  });

  it('sin acuerdo al llegar no ofrece la cancelación con penalización', () => {
    h.arrival = 'no_agreement';
    show();
    expect(screen.queryByRole('button', { name: 'Cancelar reserva' })).toBeNull();
  });

  it('esperando al cliente no deja ni terminar ni cancelar', () => {
    Object.assign(h, { arrival: 'waiting', canFinish: true });
    show();
    expect(screen.queryByRole('button', { name: 'He terminado' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancelar reserva' })).toBeNull();
  });

  it('«He terminado» solo cuando ha empezado, y pide confirmación', async () => {
    h.canFinish = true;
    show();
    fireEvent.click(screen.getByRole('button', { name: 'He terminado' }));
    expect(h.finish).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Sí, he terminado' }));
    await waitFor(() => expect(h.finish).toHaveBeenCalledWith('b1'));
  });

  it('enseña en qué quedó un trabajo cancelado, sin acciones', () => {
    h.job.status = 'cancelled';
    show();
    expect(screen.getByText('Cancelada')).toBeTruthy();
    expect(screen.queryByText('Cobrarás')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancelar reserva' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Llamar' })).toBeNull();
  });

  it('el reparto solo sale con equipo', () => {
    show();
    expect(screen.queryByRole('button', { name: /Repartir horas/ })).toBeNull();
    cleanup();
    h.team = true;
    show();
    expect(screen.getByRole('button', { name: /Repartir horas/ })).toBeTruthy();
  });

  it('una reserva sin aceptar va a su solicitud', () => {
    h.job.status = 'pending';
    show();
    expect(screen.getByText('pantalla de solicitud')).toBeTruthy();
  });
});
