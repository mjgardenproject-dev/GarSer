import React, { useState } from 'react';
import { ChevronDown, Plus, Trash2 } from 'lucide-react';
import { FIRST_HOUR, LAST_HOUR, WEEK_DAYS, type TimeRange, type WeekRanges } from '../../activation/scheduleModel';

const hourLabel = (h: number) => `${h}:00`;
const hours = (from: number, to: number) => Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
const same = (a: TimeRange[], b: TimeRange[]) => JSON.stringify(a) === JSON.stringify(b);

/** Parte el tramo más largo: de 14:00 a 16:00 si cabe dentro (la comida) y, si no, una hora en medio. */
export function addBreak(ranges: TimeRange[]): TimeRange[] {
  const longest = ranges.reduce((best, r, i) => (r.end - r.start > ranges[best].end - ranges[best].start ? i : best), 0);
  const { start, end } = ranges[longest];
  if (end - start < 3) return ranges;
  const middle = Math.floor((start + end) / 2);
  const [from, to] = start < 14 && end > 16 ? [14, 16] : [middle, middle + 1];
  return [...ranges.slice(0, longest), { start, end: from }, { start: to, end }, ...ranges.slice(longest + 1)];
}

interface Props {
  week: WeekRanges;
  onDayChange: (day: number, ranges: TimeRange[]) => void;
  onCopyToWorkingDays: (day: number) => void;
  /** El dueño prepara el horario de un empleado: «trabaja» en vez de «trabajo». */
  third?: boolean;
}

const selectClass =
  'min-h-12 w-full rounded-xl border border-gray-300 bg-white px-3 text-base text-gray-900 focus:border-emerald-700 focus:outline-none focus:ring-2 focus:ring-emerald-600';
const actionClass =
  'inline-flex min-h-11 items-center gap-2 rounded text-left text-base font-semibold text-emerald-800 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 [touch-action:manipulation]';

/** El horario de siempre, un día por línea. Tocar un día abre solo ese. */
const WeekHours: React.FC<Props> = ({ week, onDayChange, onCopyToWorkingDays, third = false }) => {
  const [openDay, setOpenDay] = useState<number | null>(null);
  const off = third ? 'No trabaja' : 'No trabajo';

  return (
    <ul className="divide-y divide-gray-200 border-y border-gray-200">
      {WEEK_DAYS.map(({ value: day, label }) => {
        const ranges = week[day] ?? [];
        const working = ranges.length > 0;
        const open = openDay === day;
        const others = WEEK_DAYS.filter((d) => d.value !== day && (week[d.value] ?? []).length > 0);
        // Al volver a trabajar un día se propone el horario de otro que ya trabaja (nunca uno inventado, si lo hay).
        const proposal = others.length > 0 ? week[others[0].value] : [{ start: 8, end: 14 }];
        return (
          <li key={day}>
            <button
              type="button"
              aria-expanded={open}
              aria-controls={`dia-${day}`}
              onClick={() => setOpenDay(open ? null : day)}
              className="flex min-h-14 w-full items-center gap-3 py-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 [touch-action:manipulation]"
            >
              <span className="w-24 shrink-0 text-base font-bold text-gray-900">{label}</span>
              <span className={`min-w-0 flex-1 text-base ${working ? 'text-gray-900' : 'text-gray-600'}`}>
                {working
                  ? ranges.map((r) => <span key={r.start} className="block whitespace-nowrap">{hourLabel(r.start)} a {hourLabel(r.end)}</span>)
                  : off}
              </span>
              <ChevronDown className={`h-6 w-6 shrink-0 text-gray-500 transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
            </button>
            {open && (
              <div id={`dia-${day}`} className="space-y-4 pb-5">
                <div className="grid grid-cols-2 gap-2" role="group" aria-label={`${label}: ¿trabaja${third ? '' : 's'}?`}>
                  {[true, false].map((value) => (
                    <button
                      key={String(value)}
                      type="button"
                      aria-pressed={working === value}
                      onClick={() => { if (working !== value) onDayChange(day, value ? proposal.map((r) => ({ ...r })) : []); }}
                      className={`min-h-12 rounded-xl border-2 px-3 text-base font-bold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 [touch-action:manipulation] ${
                        working === value ? 'border-emerald-700 bg-emerald-50 text-emerald-900' : 'border-gray-200 bg-white text-gray-700'
                      }`}
                    >
                      {value ? (third ? 'Trabaja' : 'Trabajo') : off}
                    </button>
                  ))}
                </div>
                {ranges.map((range, index) => {
                  const low = index > 0 ? ranges[index - 1].end + 1 : FIRST_HOUR;
                  const high = index < ranges.length - 1 ? ranges[index + 1].start - 1 : LAST_HOUR;
                  const set = (next: TimeRange) => onDayChange(day, ranges.map((r, i) => (i === index ? next : r)));
                  return (
                    <div key={index} className="flex items-end gap-2">
                      <label className="min-w-0 flex-1 text-sm font-medium text-gray-700">
                        <span className="mb-1 block">Desde</span>
                        <select
                          aria-label={`${label}, desde${index ? ` (tramo ${index + 1})` : ''}`}
                          value={range.start}
                          onChange={(e) => { const start = Number(e.target.value); set({ start, end: Math.max(range.end, start + 1) }); }}
                          className={selectClass}
                        >
                          {hours(low, high - 1).map((h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
                        </select>
                      </label>
                      <label className="min-w-0 flex-1 text-sm font-medium text-gray-700">
                        <span className="mb-1 block">Hasta</span>
                        <select
                          aria-label={`${label}, hasta${index ? ` (tramo ${index + 1})` : ''}`}
                          value={range.end}
                          onChange={(e) => { const end = Number(e.target.value); set({ start: Math.min(range.start, end - 1), end }); }}
                          className={selectClass}
                        >
                          {hours(low + 1, high).map((h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
                        </select>
                      </label>
                      {ranges.length > 1 && (
                        <button
                          type="button"
                          onClick={() => onDayChange(day, ranges.filter((_, i) => i !== index))}
                          aria-label={`Quitar de ${hourLabel(range.start)} a ${hourLabel(range.end)} del ${label.toLowerCase()}`}
                          className="flex h-12 w-11 shrink-0 items-center justify-center rounded-xl text-gray-600 hover:bg-gray-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
                        >
                          <Trash2 className="h-5 w-5" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  );
                })}
                {working && (
                  <div className="flex flex-col items-start gap-1">
                    {ranges.some((r) => r.end - r.start >= 3) && (
                      <button type="button" onClick={() => onDayChange(day, addBreak(ranges))} className={actionClass}>
                        <Plus className="h-5 w-5 shrink-0" aria-hidden="true" /> Añadir un descanso
                      </button>
                    )}
                    {others.some((d) => !same(week[d.value], ranges)) && (
                      <button type="button" onClick={() => onCopyToWorkingDays(day)} className={actionClass}>
                        Poner este horario en los demás días que {third ? 'trabaja' : 'trabajo'}
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
};

export default WeekHours;
