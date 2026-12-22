/**
 * Reservas de un presupuesto respondido: el profesional ya aceptó el trabajo al poner precio y horas, así
 * que la reserva nace CONFIRMADA y los gastos de gestión se cobran en el momento (D2), no «al aceptar».
 *
 * Solo actúa si la reserva viene de una solicitud de presupuesto y está confirmada, y solo si Stripe
 * tiene el importe retenido. Se puede repetir sin cobrar dos veces. Nunca lanza: si Stripe no responde,
 * booking-lifecycle-tick (list_bookings_pending_payment_reconciliation) lo cobra después.
 */
// deno-lint-ignore no-explicit-any
type Admin = { from: (table: string) => any };

export type QuoteCaptureResult = 'not_quote_booking' | 'captured' | 'already_captured' | 'not_capturable' | 'failed';

export async function captureConfirmedQuoteBooking(admin: Admin, params: {
  bookingId: string | null | undefined;
  paymentIntentId: string | null | undefined;
  stripeSecret: string;
  log?: (level: 'info' | 'error', event: string, context: Record<string, unknown>) => Promise<unknown>;
}): Promise<QuoteCaptureResult> {
  const { bookingId, paymentIntentId, stripeSecret } = params;
  if (!bookingId || !paymentIntentId || !stripeSecret) return 'not_quote_booking';
  try {
    const { data } = await admin.from('quote_requests').select('id, bookings!inner(status)').eq('booking_id', bookingId).eq('bookings.status', 'confirmed').maybeSingle();
    if (!data) return 'not_quote_booking';
    const url = `https://api.stripe.com/v1/payment_intents/${encodeURIComponent(paymentIntentId)}`;
    const headers = { Authorization: `Bearer ${stripeSecret}`, 'Content-Type': 'application/x-www-form-urlencoded' };
    const current = await (await fetch(url, { headers })).json();
    if (current?.status === 'succeeded') return 'already_captured';
    if (current?.status !== 'requires_capture') return 'not_capturable';
    const response = await fetch(`${url}/capture`, { method: 'POST', headers: { ...headers, 'Idempotency-Key': `garser_capture_${bookingId}` }, body: '' });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      // El webhook y la web pueden llegar a la vez: si el otro ya lo cobró, está bien.
      if (body?.error?.code === 'payment_intent_unexpected_state') return 'already_captured';
      throw new Error(body?.error?.message || `Stripe ${response.status}`);
    }
    await params.log?.('info', 'booking.quote_payment_captured', { bookingId, paymentIntentId });
    return 'captured';
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('captureConfirmedQuoteBooking', { bookingId, message });
    await params.log?.('error', 'booking.quote_payment_capture_failed', { bookingId, paymentIntentId, message })?.catch?.(() => undefined);
    return 'failed';
  }
}
