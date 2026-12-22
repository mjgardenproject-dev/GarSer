import { afterEach, describe, expect, it, vi } from 'vitest';
import { captureConfirmedQuoteBooking } from './quoteBookingCapture';

const admin = (row: unknown) => {
  const chain: Record<string, unknown> = {};
  chain.select = chain.eq = () => chain;
  chain.maybeSingle = async () => ({ data: row });
  return { from: () => chain } as never;
};
const params = { bookingId: 'b1', paymentIntentId: 'pi_1', stripeSecret: 'x' };
const reply = (body: unknown, ok = true) => ({ ok, status: ok ? 200 : 400, json: async () => body });
const stripe = (...replies: unknown[]) => {
  const mock = vi.fn();
  replies.forEach((item) => mock.mockResolvedValueOnce(item));
  vi.stubGlobal('fetch', mock);
  return mock;
};

describe('captureConfirmedQuoteBooking', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('una reserva normal no se toca: se cobra cuando el profesional acepta', async () => {
    const call = stripe();
    expect(await captureConfirmedQuoteBooking(admin(null), params)).toBe('not_quote_booking');
    expect(call).not.toHaveBeenCalled();
  });

  it('la de un presupuesto confirmado se cobra una vez, con clave de repetición', async () => {
    const call = stripe(reply({ status: 'requires_capture' }), reply({ status: 'succeeded' }));
    expect(await captureConfirmedQuoteBooking(admin({ id: 'r1' }), params)).toBe('captured');
    expect(call.mock.calls[1][0]).toMatch(/pi_1\/capture$/);
    expect(call.mock.calls[1][1].headers['Idempotency-Key']).toBe('garser_capture_b1');
  });

  it('si ya está cobrada, no la cobra otra vez', async () => {
    const call = stripe(reply({ status: 'succeeded' }));
    expect(await captureConfirmedQuoteBooking(admin({ id: 'r1' }), params)).toBe('already_captured');
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('si Stripe falla no rompe la reserva: lo cobrará el reloj', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    stripe(reply({ status: 'requires_capture' }), reply({ error: { message: 'caído' } }, false));
    expect(await captureConfirmedQuoteBooking(admin({ id: 'r1' }), params)).toBe('failed');
  });
});
