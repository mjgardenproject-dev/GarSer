// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ request: vi.fn(), days: vi.fn(), hours: vi.fn(), sign: vi.fn(), write: vi.fn(), clear: vi.fn(), read: vi.fn(), user: { id: 'u1' } }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: h.user }) }));
vi.mock('../../utils/quoteRequestService', () => ({ fetchQuoteRequest: h.request }));
vi.mock('../../utils/bookingAuthorityService', () => ({ fetchProviderMonthDays: h.days, fetchProviderValidHours: h.hours, createAuthoritativeQuote: h.sign }));
vi.mock('../../utils/bookingResumeStorage', () => ({ writeBookingResume: h.write, clearBookingResumeStorage: h.clear, readCanonicalBookingResume: h.read }));
vi.mock('../../shared/bookingAuthoritativeSnapshot', () => ({ buildAuthoritativeQuoteSnapshot: (quote: unknown) => quote }));
vi.mock('../../lib/supabase', () => ({ supabase: {} }));

import QuoteSchedulePage from './QuoteSchedulePage';

const quoted = {
  id: 'r1', viewer: 'client', status: 'quoted', providerId: 'p1', providerName: 'Miguel', address: 'Calle Prueba 7',
  quote: { totalPrice: 97, estimatedHours: 3, breakdown: [], items: [] }, items: [{ serviceId: 's1', serviceName: 'Arbustos', mode: 'quote', wasteRemoval: true, photoCount: 2 }], photos: [],
};
const month = (free: boolean) => ({ quote: null, days: [{ date: '2099-01-05', day: 5, disabled: !free, count: free ? 2 : 0 }, { date: '2099-01-06', day: 6, disabled: true, count: 0 }] });
const show = () => render(
  <MemoryRouter initialEntries={['/presupuestos/r1/reservar']}>
    <Routes>
      <Route path="/presupuestos/:id/reservar" element={<QuoteSchedulePage />} />
      <Route path="/presupuestos/:id" element={<p>Detalle</p>} />
      <Route path="/reservar" element={<p>Pago</p>} />
    </Routes>
  </MemoryRouter>,
);

describe('QuoteSchedulePage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.request.mockResolvedValue(quoted);
    h.days.mockResolvedValue(month(true));
    h.hours.mockResolvedValue({ quote: null, validHours: [9, 10], slotPlans: {} });
    h.read.mockReturnValue(null);
  });
  afterEach(cleanup);

  it('elige el primer día con hueco, firma la hora y pasa al pago con la reserva ligada al presupuesto', async () => {
    h.sign.mockResolvedValue({ quoteId: 'q1', availability: { selectedSlot: { date: '2099-01-05', startTime: '09:00:00', endTime: '12:00:00' } } });
    show();
    fireEvent.click(await screen.findByRole('button', { name: '09:00' }));
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    expect(await screen.findByText('Pago')).toBeInTheDocument();
    expect(h.sign.mock.calls[0][0]).toMatchObject({ selectedDate: '2099-01-05', startTime: '09:00', bookingData: { quoteRequestId: 'r1' } });
    expect(h.write.mock.calls[0][2]).toMatchObject({ currentStep: 4, bookingData: { quoteRequestId: 'r1', quoteId: 'q1', timeSlot: '09:00 - 12:00' } });
  });

  it('si el hueco se ocupa mientras elige, lo dice y vuelve a pedir los huecos', async () => {
    h.sign.mockRejectedValue(new Error('Ese hueco ya no está libre.'));
    show();
    fireEvent.click(await screen.findByRole('button', { name: '09:00' }));
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Ese hueco ya no está libre.');
    await waitFor(() => expect(h.days).toHaveBeenCalledTimes(2));
    expect(h.write).not.toHaveBeenCalled();
  });

  it('si el presupuesto ya no está vigente, vuelve a su página', async () => {
    h.request.mockResolvedValue({ ...quoted, status: 'quote_expired' });
    show();
    expect(await screen.findByText('Detalle')).toBeInTheDocument();
    expect(h.days).not.toHaveBeenCalled();
  });

  it('al volver del pago borra ese borrador, pero no el de una reserva normal a medias', async () => {
    h.read.mockReturnValue({ payload: { bookingData: { serviceIds: ['x'] } } });
    show();
    await screen.findByRole('button', { name: '09:00' });
    expect(h.clear).not.toHaveBeenCalled();
    cleanup();
    h.read.mockReturnValue({ payload: { bookingData: { quoteRequestId: 'r1' } } });
    show();
    await screen.findByRole('button', { name: '09:00' });
    expect(h.clear).toHaveBeenCalledTimes(1);
  });
});
