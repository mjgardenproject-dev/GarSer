// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  user: { id: 'gardener-1' } as { id: string } | null,
  schedulesData: [] as any[],
  settingsData: null as any,
  toastError: vi.fn(),
  upserts: [] as any[],
  inserts: [] as any[],
  deletes: [] as string[],
}));

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ user: mocks.user }),
}));

vi.mock('react-hot-toast', () => ({
  default: { success: vi.fn(), error: (...args: unknown[]) => mocks.toastError(...args) },
}));

vi.mock('../../utils/availabilityService', () => ({
  applyRecurringSchedule: vi.fn().mockResolvedValue({ success: true }),
}));

vi.mock('../../lib/supabase', () => {
  const makeBuilder = (table: string) => {
    const builder: any = {
      select: vi.fn(() => builder),
      eq: vi.fn(() => builder),
      delete: vi.fn(() => { mocks.deletes.push(table); return builder; }),
      insert: vi.fn((rows: unknown) => { mocks.inserts.push(rows); return Promise.resolve({ error: null }); }),
      upsert: vi.fn((row: unknown) => { mocks.upserts.push(row); return Promise.resolve({ error: null }); }),
      maybeSingle: vi.fn(() => Promise.resolve({ data: mocks.settingsData, error: null })),
      single: vi.fn(() =>
        Promise.resolve(
          mocks.settingsData
            ? { data: mocks.settingsData, error: null }
            : { data: null, error: { code: 'PGRST116' } },
        ),
      ),
      // Thenable: `await supabase.from('recurring_schedules').select('*').eq(...)`
      then: (resolve: (value: { data: any[]; error: null }) => unknown) =>
        resolve(
          table === 'recurring_schedules'
            ? { data: mocks.schedulesData, error: null }
            : { data: [], error: null },
        ),
    };
    return builder;
  };
  return {
    supabase: {
      from: vi.fn((table: string) => makeBuilder(table)),
      rpc: vi.fn(() => Promise.resolve({ error: null })),
    },
  };
});

import RecurringScheduleManager from './RecurringScheduleManager';

const rule = (day: number, from: string, to: string) => ({ day_of_week: day, start_time: `${from}:00`, end_time: `${to}:00` });
const loaded = () => screen.findByText(/horario de siempre/, { selector: 'h2' });
const weeks = () => screen.getByLabelText(/semanas de agenda/) as HTMLSelectElement;
const notice = () => screen.getByLabelText(/Antelación mínima/) as HTMLSelectElement;
const day = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}`) });

// Un día por línea (2026-12-29). Nada viene preconfigurado: ni horas, ni «1 mes», ni «24 horas» (fallo 5b, 2026-11-05).
describe('RecurringScheduleManager', () => {
  beforeEach(() => {
    mocks.user = { id: 'gardener-1' };
    mocks.schedulesData = [];
    mocks.settingsData = null;
    mocks.upserts = [];
    mocks.inserts = [];
    mocks.deletes = [];
  });
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('sin horario: no inventa ninguno, ofrece tres para empezar y dice qué falta', async () => {
    render(<RecurringScheduleManager />);
    await loaded();
    expect(screen.queryByRole('button', { name: /^Lunes \d/ })).toBeNull();
    expect(weeks().value).toBe('');
    expect(notice().value).toBe('');
    expect(screen.getByText('Los días y las horas en que trabajas')).toBeTruthy();
    expect(screen.getByText('Cuántas semanas de agenda quieres abrir')).toBeTruthy();
    expect(screen.getByText('Con cuánta antelación pueden reservarte')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Lunes a viernes, 8:00-17:00' }));
    expect(day('Lunes').textContent).toContain('8:00 a 17:00');
    expect(day('Sábado').textContent).toContain('No trabajo');
    expect(screen.queryByText('Los días y las horas en que trabajas')).toBeNull();
    fireEvent.change(weeks(), { target: { value: '4' } });
    fireEvent.change(notice(), { target: { value: '24' } });
    expect(screen.queryByText('Te quedan cosas por configurar en tu horario')).toBeNull();
  });

  it('los selectores son de 16 px en el móvil (si no, iOS hace zoom al tocarlos)', async () => {
    mocks.schedulesData = [rule(1, '08:00', '12:00')];
    render(<RecurringScheduleManager />);
    await loaded();
    fireEvent.click(day('Lunes'));
    for (const select of screen.getAllByRole('combobox')) expect(select.className).toContain('text-base');
  });

  it('un horario guardado se lee tal cual, con su descanso, y «Sin antelación» (0 h) no se convierte en «24 horas»', async () => {
    mocks.schedulesData = [rule(1, '08:00', '14:00'), rule(1, '16:00', '19:00'), rule(2, '07:00', '20:00')];
    mocks.settingsData = { weeks_to_maintain: 8, min_notice_hours: 0 };
    render(<RecurringScheduleManager />);
    await loaded();
    expect(day('Lunes').textContent).toBe('Lunes8:00 a 14:0016:00 a 19:00');
    expect(day('Martes').textContent).toBe('Martes7:00 a 20:00');
    expect(day('Domingo').textContent).toBe('DomingoNo trabajo');
    fireEvent.click(screen.getByRole('button', { name: /Más ajustes/ }));
    expect(weeks().value).toBe('8');
    expect(notice().value).toBe('0');
  });

  it('cambiar un día guarda solo ese día distinto; los demás siguen igual', async () => {
    mocks.schedulesData = [rule(1, '08:00', '18:00'), rule(2, '08:00', '18:00')];
    mocks.settingsData = { weeks_to_maintain: 4, min_notice_hours: 24 };
    let save: () => Promise<boolean> = async () => false;
    render(<RecurringScheduleManager registerSaveHandler={(fn) => { save = fn; }} />);
    await loaded();
    fireEvent.click(day('Lunes'));
    fireEvent.click(screen.getByRole('button', { name: 'Añadir un descanso' }));
    expect(day('Lunes').textContent).toBe('Lunes8:00 a 14:0016:00 a 18:00');
    fireEvent.change(screen.getByLabelText('Lunes, desde'), { target: { value: '9' } });
    expect(await save()).toBe(true);
    expect(mocks.inserts.flat().map((r) => `${r.day_of_week} ${r.start_time}-${r.end_time}`)).toEqual([
      '1 09:00:00-14:00:00', '1 16:00:00-18:00:00', '2 08:00:00-18:00:00',
    ]);
  });

  it('copiar a los demás días que trabaja no abre los que tiene libres', async () => {
    mocks.schedulesData = [rule(1, '09:00', '13:00'), rule(2, '08:00', '18:00'), rule(3, '08:00', '18:00')];
    render(<RecurringScheduleManager />);
    await loaded();
    fireEvent.click(day('Lunes'));
    fireEvent.click(screen.getByRole('button', { name: /demás días que trabajo/ }));
    for (const name of ['Lunes', 'Martes', 'Miércoles']) expect(day(name).textContent).toContain('9:00 a 13:00');
    expect(day('Jueves').textContent).toContain('No trabajo');
  });

  it('un día se puede dejar libre y volver a trabajar con el horario de los otros', async () => {
    mocks.schedulesData = [rule(1, '09:00', '13:00'), rule(2, '08:00', '18:00')];
    render(<RecurringScheduleManager />);
    await loaded();
    fireEvent.click(day('Martes'));
    fireEvent.click(screen.getByRole('button', { name: 'No trabajo' }));
    expect(day('Martes').textContent).toBe('MartesNo trabajo');
    fireEvent.click(screen.getByRole('button', { name: 'Trabajo' }));
    expect(day('Martes').textContent).toContain('9:00 a 13:00');
  });

  it('sin las reglas elegidas no se puede guardar: lo dice, marca los campos y no guarda ni abre la confirmación', async () => {
    let trigger: () => void = () => {};
    render(<RecurringScheduleManager registerExplicitSaveTrigger={(fn) => { trigger = fn; }} />);
    await loaded();
    act(() => trigger());
    expect(mocks.toastError).toHaveBeenCalledWith('Antes de guardar, elige las semanas de agenda y la antelación mínima.');
    expect(screen.queryByText('¿Cambiar tu horario de siempre?')).toBeNull();
    expect(mocks.upserts).toHaveLength(0);
    const [semanas, antelacion] = [weeks(), notice()];
    expect(semanas.getAttribute('aria-invalid')).toBe('true');
    expect(antelacion.getAttribute('aria-invalid')).toBe('true');
  });

  it('«Guardar y salir» (guardado directo) también se detiene sin las reglas', async () => {
    let save: () => Promise<boolean> = async () => true;
    render(<RecurringScheduleManager registerSaveHandler={(fn) => { save = fn; }} />);
    await loaded();
    expect(await save()).toBe(false);
    expect(mocks.upserts).toHaveLength(0);
  });

  it('QA-043 · con un horario ya guardado, cambiar SOLO la antelación no borra la agenda y el aviso lo dice', async () => {
    mocks.schedulesData = [{ day_of_week: 1, start_time: '08:00:00', end_time: '12:00:00' }];
    mocks.settingsData = { weeks_to_maintain: 8, min_notice_hours: 24 };
    let trigger: () => void = () => {};
    let save: () => Promise<boolean> = async () => true;
    render(<RecurringScheduleManager registerExplicitSaveTrigger={(fn) => { trigger = fn; }} registerSaveHandler={(fn) => { save = fn; }} />);
    await loaded();
    fireEvent.change(notice(), { target: { value: '48' } });
    act(() => trigger());
    expect(await screen.findByText('¿Guardar los cambios?')).toBeTruthy();
    expect(screen.getByText(/no se toca/)).toBeTruthy();
    expect(screen.queryByText(/se perderán/)).toBeNull();
    expect(await save()).toBe(true);
    expect(mocks.upserts[0]).toMatchObject({ weeks_to_maintain: 8, min_notice_hours: 48 });
    expect(mocks.deletes).not.toContain('recurring_schedules');
  });

  it('QA-043 · si cambian las horas, el aviso sigue advirtiendo de que se pierden las excepciones y se regenera', async () => {
    mocks.schedulesData = [{ day_of_week: 1, start_time: '08:00:00', end_time: '12:00:00' }];
    mocks.settingsData = { weeks_to_maintain: 8, min_notice_hours: 24 };
    let trigger: () => void = () => {};
    let save: () => Promise<boolean> = async () => true;
    render(<RecurringScheduleManager registerExplicitSaveTrigger={(fn) => { trigger = fn; }} registerSaveHandler={(fn) => { save = fn; }} />);
    await loaded();
    fireEvent.click(day('Lunes'));
    fireEvent.change(screen.getByLabelText('Lunes, hasta'), { target: { value: '14' } });
    act(() => trigger());
    expect(await screen.findByText('¿Cambiar tu horario de siempre?')).toBeTruthy();
    expect(screen.getByText(/se perderán/)).toBeTruthy();
    expect(await save()).toBe(true);
    expect(mocks.deletes).toContain('recurring_schedules');
  });

  it('con las reglas elegidas, guardar abre la confirmación y guarda lo ELEGIDO, no un valor por defecto', async () => {
    let trigger: () => void = () => {};
    let save: () => Promise<boolean> = async () => true;
    render(<RecurringScheduleManager registerExplicitSaveTrigger={(fn) => { trigger = fn; }} registerSaveHandler={(fn) => { save = fn; }} />);
    await loaded();
    fireEvent.change(weeks(), { target: { value: '12' } });
    fireEvent.change(notice(), { target: { value: '48' } });
    trigger();
    expect(await screen.findByText('¿Cambiar tu horario de siempre?')).toBeTruthy();
    expect(await save()).toBe(true);
    expect(mocks.upserts[0]).toMatchObject({ gardener_id: 'gardener-1', weeks_to_maintain: 12, min_notice_hours: 48 });
  });

  it('un empleado (hideMinNotice) que guarda SU horario: no se envía la antelación (no es suya)', async () => {
    let save: () => Promise<boolean> = async () => false;
    render(<RecurringScheduleManager hideMinNotice registerSaveHandler={(fn) => { save = fn; }} />);
    await loaded();
    fireEvent.change(weeks(), { target: { value: '4' } }); // solo las semanas
    expect(await save()).toBe(true);
    expect(mocks.upserts[0]).toMatchObject({ gardener_id: 'gardener-1', weeks_to_maintain: 4 });
    expect(mocks.upserts[0]).not.toHaveProperty('min_notice_hours');
  });

  it('el dueño que prepara el horario de un empleado lee «trabaja», no «trabajas»', async () => {
    render(<RecurringScheduleManager hideMinNotice member={{ memberId: 'm1', userId: 'u2', name: 'Luis' }} />);
    await loaded();
    expect(screen.getByText('Quedan cosas por configurar en su horario')).toBeTruthy();
    expect(screen.getByText('Los días y las horas en que trabaja')).toBeTruthy();
    expect(screen.getByText('Su horario de siempre')).toBeTruthy();
  });

  it('en el horario de un empleado la antelación no cuenta (la decide su empresa): solo piden las semanas', async () => {
    let trigger: () => void = () => {};
    render(
      <RecurringScheduleManager
        hideMinNotice
        member={{ memberId: 'm1', userId: 'u2', name: 'Luis' }}
        registerExplicitSaveTrigger={(fn) => { trigger = fn; }}
      />,
    );
    await loaded();
    expect(screen.queryByText('Con cuánta antelación pueden reservarle')).toBeNull();
    expect(screen.queryByText('Con cuánta antelación pueden reservarte')).toBeNull();
    trigger();
    expect(mocks.toastError).toHaveBeenCalledWith('Antes de guardar, elige las semanas de agenda.');
  });
});
