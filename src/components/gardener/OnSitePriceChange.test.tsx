// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const propose = vi.fn();
const cancel = vi.fn();
vi.mock('../../lib/supabase', () => {
  const channel = { on: () => channel, subscribe: () => channel };
  return { supabase: { channel: () => channel, removeChannel: vi.fn() } };
});
vi.mock('../../utils/bookingPriceChangeService', () => ({ proposeBookingPriceChange: (p: unknown) => propose(p) }));
vi.mock('../../utils/bookingLifecycleService', async (original) => ({
  ...(await original<typeof import('../../utils/bookingLifecycleService')>()),
  cancelBooking: (id: string) => cancel(id),
}));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

import OnSitePriceChange from './OnSitePriceChange';

const booking = { id: 'b1', status: 'confirmed', date: '2026-12-28', start_time: '10:00:00', duration_hours: 2, total_price: 100 };
const show = (extra = {}, onChanged = vi.fn()) => {
  render(<OnSitePriceChange booking={{ ...booking, ...extra }} clientPaidFee onChanged={onChanged} />);
  return onChanged;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-28T10:05:00') });
  propose.mockReset().mockResolvedValue(null);
  cancel.mockReset().mockResolvedValue({ moneyStatus: 'refunded' });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('OnSitePriceChange', () => {
  it('no pinta nada antes de llegar', () => {
    vi.setSystemTime(new Date('2026-12-27T10:00:00'));
    show();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('exige el motivo y envía precio y horas', async () => {
    const onChanged = show();
    fireEvent.click(screen.getByRole('button', { name: /no es como se reservó/i }));
    fireEvent.change(screen.getByLabelText(/Precio/), { target: { value: '150' } });
    fireEvent.change(screen.getByLabelText(/Horas en total/), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: /Enviar al cliente/ }));
    expect(propose).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/Qué es distinto/), { target: { value: 'Mide el doble' } });
    fireEvent.click(screen.getByRole('button', { name: /Enviar al cliente/ }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(propose).toHaveBeenCalledWith(expect.objectContaining({ bookingId: 'b1', proposedTotalPrice: 150, proposedDurationHours: 3, reason: 'Mide el doble' }));
  });

  it('en un trabajo de equipo no ofrece cambiar las horas', () => {
    show({ labour_hours: 16 });
    fireEvent.click(screen.getByRole('button', { name: /no es como se reservó/i }));
    expect(screen.queryByLabelText(/Horas en total/)).toBeNull();
  });

  it('si el cliente no acepta, se puede ir sin penalización tras confirmarlo', async () => {
    const onChanged = show({ price_change_status: 'rejected', price_change_on_site: true });
    fireEvent.click(screen.getByRole('button', { name: 'No hacer el trabajo' }));
    expect(cancel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /sin penalización/ }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(cancel).toHaveBeenCalledWith('b1');
  });
});
