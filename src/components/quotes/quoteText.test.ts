import { describe, expect, it } from 'vitest';
import { formatMoment, quoteServiceNames, quoteStatusLabel } from './quoteText';

describe('textos de los presupuestos', () => {
  const now = new Date(2026, 11, 22, 23, 30);
  it('dice el plazo como lo diría una persona, por día natural y no por 24 h', () => {
    expect(formatMoment(new Date(2026, 11, 22, 23, 50).toISOString(), now)).toBe('hoy a las 23:50');
    expect(formatMoment(new Date(2026, 11, 23, 0, 10).toISOString(), now)).toBe('mañana a las 0:10');
    expect(formatMoment(new Date(2026, 11, 29, 9, 0).toISOString(), now)).toBe('el martes 29 de diciembre a las 9:00');
    expect(formatMoment(null, now)).toBe('');
  });
  it('cada parte ve el estado desde su lado', () => {
    expect(quoteStatusLabel({ status: 'sent', viewer: 'client' }).text).toBe('Esperando respuesta');
    expect(quoteStatusLabel({ status: 'sent', viewer: 'provider' })).toEqual({ text: 'Por contestar', tone: 'action' });
  });
  it('junta los nombres de varios servicios', () => {
    const item = (serviceName: string) => ({ serviceId: serviceName, serviceName, mode: 'quote' as const, wasteRemoval: false, photoCount: 0 });
    expect(quoteServiceNames({ items: [item('Césped'), item('Arbustos')] })).toBe('Césped y Arbustos');
  });
});
