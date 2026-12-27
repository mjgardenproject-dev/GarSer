import { describe, expect, it } from 'vitest';
import { jobsOnDay, nextJobs, splitJobs } from './jobGroups';

const job = (id: string, date: string, status = 'confirmed', extra = {}) => ({ id, date, status, start_time: '09:00', ...extra });
const today = new Date(2026, 11, 27, 12);
const ids = (rows: Array<{ id: string }>) => rows.map((r) => r.id);

describe('trabajos del profesional por grupos', () => {
  it('por hacer del más cercano al más lejano; terminados del más reciente al más antiguo', () => {
    const { upcoming, past } = splitJobs([job('c', '2026-12-30'), job('p1', '2026-12-01', 'completed'), job('a', '2026-12-27'), job('p2', '2026-12-20', 'completed'), job('d', '2026-12-10', 'disputed')]);
    expect(ids(upcoming)).toEqual(['d', 'a', 'c']);
    expect(ids(past)).toEqual(['p2', 'p1']);
  });
  it('hoy: por hora, con los de varios días y sin los que están en revisión', () => {
    const rows = [job('tarde', '2026-12-27', 'confirmed', { start_time: '16:00' }), job('hoy', '2026-12-27'), job('varios', '2026-12-26', 'confirmed', { end_date: '2026-12-28' }), job('ayer', '2026-12-26'), job('rev', '2026-12-27', 'disputed')];
    expect(ids(jobsOnDay(rows, today))).toEqual(['varios', 'hoy', 'tarde']);
  });
  it('próximo día con trabajo y cuántos hay', () => {
    const next = nextJobs([job('hoy', '2026-12-27'), job('x', '2026-12-29'), job('y', '2026-12-29', 'confirmed', { start_time: '12:00' }), job('z', '2026-12-31')], today);
    expect(next?.first.id).toBe('x');
    expect(next?.count).toBe(2);
    expect(nextJobs([job('hoy', '2026-12-27')], today)).toBeNull();
  });
});
