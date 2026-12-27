import React, { useState } from 'react';
import toast from 'react-hot-toast';
import type { DayGap } from '../../../utils/dayPlan';

const time = (hour: number) => `${String(hour).padStart(2, '0')}:00`;

/** Un hueco del día: se bloquea de un toque y se deshace igual. */
const GapRow: React.FC<{ gap: DayGap; onSet: (hours: number[], blocked: boolean) => Promise<number> }> = ({ gap, onSet }) => {
  const [saving, setSaving] = useState(false);
  const click = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const changed = await onSet(gap.hours, !gap.blocked);
      if (changed < gap.hours.length) {
        toast(gap.blocked ? 'Alguna de esas horas ya no se puede abrir: tiene una reserva.' : 'Alguna de esas horas acaba de reservarse. El resto está bloqueado.');
      }
    } catch {
      toast.error('No se ha podido guardar. Comprueba tu conexión y vuelve a intentarlo.');
    } finally {
      setSaving(false);
    }
  };
  const range = `de ${time(gap.from)} a ${time(gap.to)}`;
  return (
    <div className={`flex items-center gap-3 rounded-2xl border border-dashed py-2 pl-4 pr-2 ${gap.blocked ? 'border-gray-300 bg-gray-100' : 'border-emerald-300 bg-emerald-50'}`}>
      <p className="min-w-0 flex-1 text-base text-gray-900">
        <span className="block font-bold tabular-nums">{time(gap.from)}–{time(gap.to)}</span>
        <span className={`block text-sm ${gap.blocked ? 'text-gray-700' : 'text-emerald-900'}`}>{gap.blocked ? 'Bloqueado' : `Libre, ${gap.hours.length} h`}</span>
      </p>
      <button
        type="button"
        disabled={saving}
        aria-label={`${gap.blocked ? 'Deshacer el bloqueo' : 'Bloquear'} ${range}`}
        onClick={() => { void click(); }}
        className="min-h-12 shrink-0 rounded-xl border border-gray-300 bg-white px-4 text-base font-bold text-gray-800 hover:bg-gray-50 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
      >
        {saving ? 'Guardando…' : gap.blocked ? 'Deshacer' : 'Bloquear'}
      </button>
    </div>
  );
};

export default GapRow;
