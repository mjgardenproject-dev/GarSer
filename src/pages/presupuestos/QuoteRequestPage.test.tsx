// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock('../../utils/quoteRequestService', () => ({ fetchQuoteRequest: h.fetch, signQuotePhotos: async () => [], closeQuoteRequest: vi.fn(), listQuoteRequests: async () => [] }));
vi.mock('../../lib/supabase', () => ({ supabase: {} }));

import QuoteRequestPage from './QuoteRequestPage';

const request = (extra: Record<string, unknown>) => ({
  id: 'r1', viewer: 'client', status: 'sent', providerId: 'p', providerName: 'Miguel', providerAvatar: null, clientName: 'Ana', areaLabel: 'Marbella',
  address: 'Calle Prueba 7, Marbella', distanceKm: 2, note: null, requiresLicense: false, respondBy: '2099-01-02T12:00:00Z', answeredAt: null, validUntil: null,
  quote: null, providerMessage: null, closeReason: null, closeMessage: null, closedAt: null, previousRequestId: null, bookingId: null, createdAt: '2099-01-01T12:00:00Z',
  photosAvailable: true, items: [{ serviceId: 's', serviceName: 'Arbustos', mode: 'quote', wasteRemoval: true, photoCount: 2 }], photos: [], ...extra,
});
const show = (extra: Record<string, unknown>) => {
  h.fetch.mockResolvedValue(request(extra));
  render(<MemoryRouter initialEntries={['/presupuestos/r1']}><Routes><Route path="/presupuestos/:id" element={<QuoteRequestPage />} /></Routes></MemoryRouter>);
};

describe('QuoteRequestPage (cliente)', () => {
  afterEach(cleanup);

  it('esperando respuesta: dice el plazo y deja retirarla, sin nada que pagar', async () => {
    show({});
    expect(await screen.findByText('Esperando respuesta')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retirar la solicitud' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Elegir día y hora' })).toBeNull();
  });

  it('con presupuesto: enseña precio y desglose y lleva a elegir el día', async () => {
    show({ status: 'quoted', validUntil: '2099-01-09T12:00:00Z', quote: { totalPrice: 97, estimatedHours: 3, breakdown: [{ desc: 'Mano de obra', price: 84 }, { desc: 'Retirada de restos', price: 13 }], items: [] } });
    expect(await screen.findByText('Retirada de restos')).toBeInTheDocument();
    expect(screen.getByText(/97/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Elegir día y hora' })).toHaveAttribute('href', '/presupuestos/r1/reservar');
  });

  it('caducada con fotos: ofrece mandarla a otro; sin fotos, no', async () => {
    show({ status: 'expired' });
    expect(await screen.findByRole('link', { name: 'Pedírselo a otro profesional' })).toHaveAttribute('href', '/presupuestos/r1/otro');
    cleanup();
    show({ status: 'expired', photosAvailable: false });
    expect(await screen.findByText('No contestó a tiempo')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Pedírselo a otro profesional' })).toBeNull();
  });
});
