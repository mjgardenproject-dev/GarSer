import { describe, expect, it } from 'vitest';
import { canLeaveWithoutPenalty, isWithinArrivalWindow, onSiteState } from './onSitePriceChange';

const base = { status: 'confirmed', date: '2026-12-28', start_time: '10:00:00', duration_hours: 2 };
const at = (time: string) => new Date(`2026-12-28T${time}:00`).getTime();

describe('corregir precio y horas al llegar', () => {
  it('se abre 30 min antes y se cierra al fin previsto', () => {
    expect(isWithinArrivalWindow(base, at('09:29'))).toBe(false);
    expect(isWithinArrivalWindow(base, at('09:30'))).toBe(true);
    expect(isWithinArrivalWindow(base, at('11:59'))).toBe(true);
    expect(isWithinArrivalWindow(base, at('12:00'))).toBe(false);
  });

  it('solo con la reserva confirmada y sin terminar', () => {
    expect(onSiteState({ ...base, status: 'pending' }, at('10:00'))).toBe('closed');
    expect(onSiteState({ ...base, gardener_finished_at: '2026-12-28T10:30:00' }, at('10:40'))).toBe('closed');
    expect(onSiteState(base, at('10:00'))).toBe('can_propose');
  });

  it('en varios días sigue abierto hasta las 20:00 del último', () => {
    const long = { ...base, end_date: '2026-12-30' };
    expect(isWithinArrivalWindow(long, new Date('2026-12-30T19:59:00').getTime())).toBe(true);
    expect(isWithinArrivalWindow(long, new Date('2026-12-30T20:00:00').getTime())).toBe(false);
  });

  it('espera al cliente y, si caduca, deja irse aunque el servidor aún no la haya marcado', () => {
    const sent = { ...base, price_change_on_site: true, price_change_status: 'pending_client_acceptance', proposed_price_expires_at: new Date('2026-12-28T11:00:00').toISOString() };
    expect(onSiteState(sent, at('10:30'))).toBe('waiting');
    expect(canLeaveWithoutPenalty(sent, at('10:30'))).toBe(false);
    expect(onSiteState(sent, at('11:00'))).toBe('no_agreement');
  });

  it('una propuesta rechazada antes de aceptar la reserva no da salida sin penalización', () => {
    expect(canLeaveWithoutPenalty({ ...base, price_change_status: 'expired', price_change_on_site: false }, at('10:30'))).toBe(false);
  });

  it('ni una rechazada al llegar si el trabajo se movió a otro día', () => {
    expect(canLeaveWithoutPenalty({ ...base, date: '2027-01-04', price_change_status: 'rejected', price_change_on_site: true }, at('10:30'))).toBe(false);
  });
});
