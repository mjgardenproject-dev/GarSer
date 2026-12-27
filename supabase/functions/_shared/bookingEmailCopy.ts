// Textos de los correos de reserva que dependen del estado de la reserva (H-37). Sin
// dependencias de Deno: lo usan send-email-notification y booking-confirmation-email, y lo
// prueba vitest (src/shared/bookingEmailCopy.test.ts).

export type CancellationActor = 'client' | 'gardener' | 'system' | null | undefined;
export type EmailAudience = 'client' | 'gardener';

/**
 * Cancelación: quién la hizo, dicho a quien la recibe. Antes siempre decía «Te confirmamos
 * que la siguiente reserva ha quedado cancelada», como si la hubiera cancelado el propio
 * destinatario, y llevaba el importe («Cobrarás 60 €») de un trabajo que ya no se hace.
 */
export function cancellationCopy(params: {
  actor: CancellationActor;
  audience: EmailAudience;
  counterpartName?: string | null;
  reason?: string | null;
}): { intro: string; footerNote: string } {
  const other = String(params.counterpartName || '').trim();
  const reason = String(params.reason || '').trim();
  let intro: string;
  if (params.audience === 'gardener') {
    intro = params.actor === 'client'
      ? `${other || 'El cliente'} ha cancelado esta reserva:`
      : 'Esta reserva ha quedado cancelada:';
  } else {
    intro = params.actor === 'gardener'
      ? `${other || 'El profesional'} ha cancelado tu reserva:`
      : params.actor === 'client'
        ? 'Te confirmamos que has cancelado esta reserva:'
        : 'Tu reserva ha quedado cancelada:';
  }
  const freed = params.audience === 'gardener'
    ? 'Esas horas vuelven a estar libres en tu agenda.'
    : 'Puedes hacer una nueva reserva cuando quieras.';
  return { intro, footerNote: reason ? `Motivo: ${reason} · ${freed}` : freed };
}

/**
 * Propuesta de cambio de precio con nueva duración: «4 h (fin a las 13:00) — antes 3 h», igual
 * que lo enseña la web. `null` si la propuesta no cambia la duración.
 */
export function proposedDurationText(params: {
  startTime: string | null | undefined;
  durationHours: number | null | undefined;
  proposedDurationHours: number | null | undefined;
}): string | null {
  const proposed = Number(params.proposedDurationHours);
  const current = Number(params.durationHours);
  if (!Number.isFinite(proposed) || proposed <= 0 || proposed === current) return null;
  const [h, m] = String(params.startTime || '').split(':').map(Number);
  const end = Number.isFinite(h)
    ? ` (fin a las ${String(h + proposed).padStart(2, '0')}:${String(Number.isFinite(m) ? m : 0).padStart(2, '0')})`
    : '';
  const before = Number.isFinite(current) && current > 0 ? ` — antes ${current} h` : '';
  return `${proposed} h${end}${before}`;
}

/**
 * Propuesta hecha AL LLEGAR, con la reserva ya confirmada (2026-12-26). Los textos de siempre no
 * valen: dicen que la reserva queda cancelada al rechazarla, o que la solicitud sigue pendiente.
 */
export function onSitePriceChangeCopy(
  outcome: 'proposed' | 'rejected' | 'expired',
  params: { counterpartName?: string | null; feePaid?: boolean },
): { subject: string; intro: string; footerNote: string } {
  const other = String(params.counterpartName || '').trim();
  const options = 'Puedes hacer el trabajo con el precio inicial, enviar otra propuesta o marcharte sin penalización desde «Mis reservas».';
  if (outcome === 'proposed') {
    return {
      subject: 'El profesional está en tu jardín y propone un cambio',
      intro: `${other || 'El profesional'} ha visto el trabajo y no coincide con lo reservado. Revisa su propuesta y respóndele cuanto antes: está esperando para empezar.`,
      footerNote: 'Si no la aceptas, la reserva mantiene el precio inicial y el profesional decide si hace el trabajo.'
        + (params.feePaid ? ' Si se marcha, te devolvemos los gastos de gestión.' : ''),
    };
  }
  if (outcome === 'rejected') {
    return {
      subject: 'El cliente no ha aceptado tu propuesta',
      intro: `${other || 'El cliente'} no ha aceptado el cambio. La reserva sigue confirmada con el precio y la duración iniciales:`,
      footerNote: options,
    };
  }
  return {
    subject: 'El cliente no ha respondido a tu propuesta',
    intro: 'Tu propuesta ha caducado sin respuesta. La reserva sigue confirmada con el precio y la duración iniciales:',
    footerNote: options,
  };
}

/**
 * «Nueva reserva confirmada» al jardinero cuando se cobran los gastos de gestión. Si la reserva
 * se confirmó porque el cliente aceptó el precio que propuso el jardinero, ese ya recibió «El
 * cliente ha aceptado tu propuesta» en el mismo momento: no se le repite el aviso.
 */
export function shouldSendGardenerConfirmation(booking: { price_change_status?: string | null }): boolean {
  return booking.price_change_status !== 'accepted';
}
