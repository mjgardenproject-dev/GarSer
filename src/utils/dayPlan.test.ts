import { describe, expect, it } from 'vitest';
import { dayGaps, hoursOf, isOnDay } from './dayPlan';

const free = (...hours: number[]) => hours.map((hour) => ({ hour, available: true }));
const blocked = (...hours: number[]) => hours.map((hour) => ({ hour, available: false }));

describe('huecos del día', () => {
  it('junta las horas seguidas y las parte donde hay un trabajo', () => {
    expect(dayGaps(free(8, 9, 10, 11, 12), new Set([10])).map((g) => [g.from, g.to])).toEqual([[8, 10], [11, 13]]);
  });
  it('una hora con trabajo nunca sale como hueco, ni libre ni bloqueado', () => {
    expect(dayGaps([...free(9), ...blocked(10)], new Set([9, 10]))).toEqual([]);
  });
  it('separa lo bloqueado de lo libre', () => {
    expect(dayGaps([...blocked(11, 12), ...free(9, 10)], new Set())).toEqual([
      { from: 9, to: 11, hours: [9, 10], blocked: false },
      { from: 11, to: 13, hours: [11, 12], blocked: true },
    ]);
  });
  it('hoy no ofrece bloquear horas que ya han pasado', () => {
    expect(dayGaps(free(8, 9, 10), new Set(), 10).map((g) => g.hours)).toEqual([[10]]);
  });
});

describe('trabajos en un día', () => {
  it('cuenta los días intermedios de un trabajo de varios días', () => {
    const job = { date: '2026-12-28', end_date: '2026-12-30' };
    expect(['2026-12-27', '2026-12-28', '2026-12-29', '2026-12-31'].map((d) => isOnDay(job, d))).toEqual([false, true, true, false]);
  });
  it('horas que ocupa, redondeando hacia arriba', () => {
    expect(hoursOf({ date: '2026-12-28', start_time: '09:00:00', duration_hours: 2.5 }, '2026-12-28')).toEqual([9, 10, 11]);
    expect(hoursOf({ date: '2026-12-28', start_hour: 14, duration_hours: 2 }, '2026-12-28')).toEqual([14, 15]);
    expect(hoursOf({ date: '2026-12-28', start_time: '09:00:00', duration_hours: 2 }, '2026-12-29')).toEqual([]);
  });
});
