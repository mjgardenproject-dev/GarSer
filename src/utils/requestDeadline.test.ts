import { describe, expect, it } from 'vitest';
import { requestDeadline } from './requestDeadline';

describe('plazo para contestar una solicitud (24 h desde que llega)', () => {
  it('dice el día y la hora', () => {
    const created = new Date(2026, 11, 27, 9, 30).toISOString();
    expect(requestDeadline(created, new Date(2026, 11, 27, 10, 0))).toEqual({ text: 'Contesta mañana antes de las 09:30', urgent: false });
    expect(requestDeadline(created, new Date(2026, 11, 28, 5, 0))).toEqual({ text: 'Contesta hoy antes de las 09:30', urgent: true });
  });
  it('vencida o sin fecha', () => {
    const created = new Date(2026, 11, 27, 9, 30).toISOString();
    expect(requestDeadline(created, new Date(2026, 11, 28, 9, 30))?.text).toBe('El plazo para contestar ha terminado');
    expect(requestDeadline(null)).toBeNull();
    expect(requestDeadline('no es fecha')).toBeNull();
  });
});
