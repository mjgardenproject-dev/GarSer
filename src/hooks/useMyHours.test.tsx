// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ calls: [] as unknown[][], updated: [] as unknown[], busyError: null as unknown }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'yo' } }) }));
vi.mock('../lib/supabase', () => {
  const chain = (result: () => unknown) => {
    const q: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'gte', 'lte', 'in']) q[m] = (...args: unknown[]) => { h.calls.push([m, ...args]); return q; };
    q.then = (ok: (v: unknown) => unknown) => Promise.resolve(result()).then(ok);
    return q;
  };
  return { supabase: {
    from: () => ({
      ...chain(() => ({ data: [{ date: '2027-01-05', start_time: '09:00:00', is_available: true }, { date: '2027-01-05', start_time: '10:00:00', is_available: false }], error: null })),
      update: (values: unknown) => { h.calls.push(['update', values]); return chain(() => ({ data: h.updated, error: null })); },
      delete: () => { throw new Error('nunca se borra el día'); },
    }),
    rpc: async () => ({ data: [{ date: '2027-01-05', hour: 10 }], error: h.busyError }),
  } };
});
import { useMyHours } from './useMyHours';

describe('useMyHours', () => {
  beforeEach(() => { h.calls = []; h.updated = []; h.busyError = null; });

  it('bloquear solo cierra horas que siguen libres, sin borrar el día', async () => {
    const { result } = renderHook(() => useMyHours('2027-01-04', '2027-01-10'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.rows['2027-01-05']).toEqual([{ hour: 9, available: true }, { hour: 10, available: false }]);
    expect(result.current.busy['2027-01-05'].has(10)).toBe(true);
    h.calls = [];
    h.updated = [{ is_available: false }];
    let changed = 0;
    await act(async () => { changed = await result.current.setBlocked('2027-01-05', [8, 9], true); });
    expect(changed).toBe(1);
    expect(h.calls.slice(0, 5)).toEqual([
      ['update', { is_available: false }], ['eq', 'gardener_id', 'yo'], ['eq', 'date', '2027-01-05'], ['eq', 'is_available', true], ['in', 'start_time', ['08:00:00', '09:00:00']],
    ]);
  });

  it('al deshacer no cuenta las horas que la base mantiene cerradas por estar vendidas', async () => {
    const { result } = renderHook(() => useMyHours('2027-01-04', '2027-01-10'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    h.updated = [{ is_available: true }, { is_available: false }];
    let changed = 0;
    await act(async () => { changed = await result.current.setBlocked('2027-01-05', [8, 9], false); });
    expect(changed).toBe(1);
  });

  it('sin saber las horas ocupadas, falla en vez de dar huecos', async () => {
    h.busyError = { message: 'x' };
    const { result } = renderHook(() => useMyHours('2027-01-04', '2027-01-10'));
    await waitFor(() => expect(result.current.failed).toBe(true));
  });
});
