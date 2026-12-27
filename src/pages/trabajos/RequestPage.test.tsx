// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ request: null as Record<string, unknown> | null, drafts: {} as Record<string, unknown>, respond: vi.fn(async () => true), propose: vi.fn() }));
vi.mock('../../hooks/useBookingRequests', () => ({
  useBookingRequests: () => ({
    requests: h.request ? [h.request] : [], loading: false, loadFailed: false, responding: null, priceDrafts: h.drafts, setPriceDrafts: vi.fn(),
    correctionFor: null, setCorrectionFor: vi.fn(), correctionLoading: false, handleCorrectionSubmit: vi.fn(), workers: {}, refreshWorkers: vi.fn(),
    refresh: vi.fn(), respondToRequest: h.respond, submitPriceProposal: h.propose,
  }),
}));
vi.mock('../../hooks/useProviderMode', () => ({ useProviderMode: () => ({ isTeam: false }) }));
vi.mock('../../components/empresa/AssignWorkerControl', () => ({ default: () => null }));
vi.mock('../../components/booking/manual/ManualEntryWizard', () => ({ ManualEntryWizard: () => null }));

import RequestPage from './RequestPage';

const show = () => render(
  <MemoryRouter initialEntries={['/solicitudes/b1']}>
    <Routes>
      <Route path="/solicitudes/:id" element={<RequestPage />} />
      <Route path="/trabajos/:id" element={<p>pantalla del trabajo</p>} />
      <Route path="/dashboard" element={<p>lista de solicitudes</p>} />
    </Routes>
  </MemoryRouter>,
);

describe('pantalla de una solicitud', () => {
  beforeEach(() => {
    h.drafts = {};
    h.request = { id: 'b1', status: 'pending', date: '2026-12-29', start_hour: 9, duration_hours: 3, total_price: 96, client_address: 'Calle Uno 1', created_at: new Date().toISOString(), services: { name: 'Poda de setos' }, client_profile: { full_name: 'Lucía' }, price_change_status: 'none', notes: 'Hay un perro' };
  });
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('enseña lo que hace falta para decidir y avisa de la penalización', () => {
    show();
    for (const text of ['Poda de setos', '96,00 €', 'Lucía', 'Calle Uno 1', 'Hay un perro']) expect(document.body.textContent?.replace(/\u00a0/g, ' ')).toContain(text);
    expect(screen.getByText(/^Contesta mañana antes de las/)).toBeTruthy();
    expect(screen.getByText(/valoración de 1 estrella/)).toBeTruthy();
  });

  it('al aceptar, abre el trabajo', async () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Aceptar' }));
    expect(await screen.findByText('pantalla del trabajo')).toBeTruthy();
    expect(h.respond).toHaveBeenCalledWith('b1', 'accept');
  });

  it('si no se ha podido aceptar, se queda donde está', async () => {
    h.respond.mockResolvedValueOnce(false);
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Aceptar' }));
    await waitFor(() => expect(h.respond).toHaveBeenCalled());
    expect(screen.queryByText('pantalla del trabajo')).toBeNull();
  });

  it('rechazar pide confirmación', async () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Rechazar' }));
    fireEvent.click(screen.getByRole('button', { name: 'No, dejarla' }));
    expect(h.respond).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Rechazar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sí, rechazar' }));
    expect(await screen.findByText('lista de solicitudes')).toBeTruthy();
    expect(h.respond).toHaveBeenCalledWith('b1', 'reject');
  });

  it('con una propuesta enviada no se puede aceptar ni proponer otra', () => {
    h.request!.price_change_status = 'pending_client_acceptance';
    show();
    expect(screen.queryByRole('button', { name: 'Aceptar' })).toBeNull();
    expect(screen.queryByText('Proponer otro precio o duración')).toBeNull();
    expect(screen.getByRole('button', { name: 'Rechazar' })).toBeTruthy();
  });

  it('un borrador sin enviar se enseña abierto', () => {
    h.drafts = { b1: { amount: '110', reason: '' } };
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Enviar propuesta al cliente' }));
    expect(h.propose).toHaveBeenCalled();
  });

  it('ya contestada o caducada, lleva al trabajo', () => {
    h.request = null;
    show();
    expect(screen.getByText('pantalla del trabajo')).toBeTruthy();
  });
});
