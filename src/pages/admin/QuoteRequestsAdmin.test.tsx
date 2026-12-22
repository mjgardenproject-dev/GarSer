// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const list = vi.hoisted(() => vi.fn());
vi.mock('../../utils/quoteRequestService', () => ({ listAdminQuoteRequests: list }));
import QuoteRequestsAdmin from './QuoteRequestsAdmin';

const base = {
  viewer: 'admin', providerName: 'Miguel', clientName: 'Laura', areaLabel: 'Marbella', respondBy: '2026-12-23T12:00:00Z', validUntil: null,
  quote: null, closeReason: null, closeMessage: null, closedAt: null, createdAt: '2026-12-22T12:00:00Z', items: [{ serviceName: 'Arbustos' }],
};
afterEach(cleanup);

describe('QuoteRequestsAdmin', () => {
  it('enseña primero las que están en marcha, y todas al pedirlo', async () => {
    list.mockResolvedValue([{ ...base, id: 'a', status: 'sent' }, { ...base, id: 'b', status: 'rejected', closeReason: 'too_far' }]);
    render(<QuoteRequestsAdmin />);
    expect(await screen.findByText('Espera al profesional')).toBeTruthy();
    expect(screen.queryByText('Rechazada por el profesional')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Todas (2)' }));
    expect(screen.getByText('Rechazada por el profesional')).toBeTruthy();
    expect(screen.getByText(/le queda lejos/)).toBeTruthy();
  });

  it('si falla lo dice y no parece vacía', async () => {
    list.mockRejectedValue(new Error('x'));
    render(<QuoteRequestsAdmin />);
    expect((await screen.findByRole('alert')).textContent).toContain('No se han podido cargar');
    expect(screen.queryByText(/No hay ninguna/)).toBeNull();
  });
});
