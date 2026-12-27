import React from 'react';
import { addDays, format, isSameWeek, parseISO, startOfWeek } from 'date-fns';
import { es } from 'date-fns/locale';
import { ChevronLeft, ChevronRight } from 'lucide-react';

export const isoDay = (date: Date) => format(date, 'yyyy-MM-dd');
/** Los siete días (de lunes a domingo) de la semana de `iso`. */
export const weekDays = (iso: string) => {
  const monday = startOfWeek(parseISO(iso), { weekStartsOn: 1 });
  return Array.from({ length: 7 }, (_, i) => isoDay(addDays(monday, i)));
};
export const longDay = (iso: string) => {
  const text = format(parseISO(iso), "EEEE d 'de' MMMM", { locale: es });
  return text.charAt(0).toUpperCase() + text.slice(1);
};

const LETTERS = ['L', 'M', 'X', 'J', 'V', 'S', 'D'];
const arrowClass = 'inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-gray-700 hover:bg-gray-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600';

/** La semana, con un punto en los días que tienen trabajo. */
const WeekStrip: React.FC<{
  day: string;
  onChange: (day: string) => void;
  withWork?: ReadonlySet<string>;
  /** En «Por semana» los días se eligen en la tabla: aquí solo se cambia de semana. */
  hideDays?: boolean;
}> = ({ day, onChange, withWork, hideDays = false }) => {
  const days = weekDays(day);
  const today = isoDay(new Date());
  const short = (iso: string) => format(parseISO(iso), 'd MMM', { locale: es });
  return (
    <div>
      <div className="flex items-center justify-between">
        <button type="button" aria-label="Semana anterior" className={arrowClass} onClick={() => onChange(isoDay(addDays(parseISO(day), -7)))}><ChevronLeft className="h-5 w-5" aria-hidden="true" /></button>
        <p className="flex items-center gap-3 text-base font-semibold text-gray-900">
          {short(days[0])} – {short(days[6])}
          {!isSameWeek(parseISO(day), new Date(), { weekStartsOn: 1 }) && (
            <button type="button" onClick={() => onChange(today)} className="min-h-11 px-1 font-bold text-emerald-800 underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600">Hoy</button>
          )}
        </p>
        <button type="button" aria-label="Semana siguiente" className={arrowClass} onClick={() => onChange(isoDay(addDays(parseISO(day), 7)))}><ChevronRight className="h-5 w-5" aria-hidden="true" /></button>
      </div>
      {!hideDays && (
        <div className="mt-1 grid grid-cols-7 gap-1">
          {days.map((iso, i) => {
            const selected = iso === day;
            const work = withWork?.has(iso);
            return (
              <button
                key={iso}
                type="button"
                aria-pressed={selected}
                aria-current={iso === today ? 'date' : undefined}
                aria-label={`${longDay(iso)}${work ? ', con trabajo' : ''}`}
                onClick={() => onChange(iso)}
                className={`flex min-h-16 flex-col items-center justify-center rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-1 ${selected ? 'bg-emerald-700 text-white' : iso === today ? 'bg-emerald-50 text-emerald-900' : 'text-gray-900 hover:bg-gray-100'}`}
              >
                <span className="text-sm">{LETTERS[i]}</span>
                <span className="text-lg font-bold leading-tight tabular-nums">{Number(iso.slice(8))}</span>
                <span aria-hidden="true" className={`mt-0.5 h-1.5 w-1.5 rounded-full ${work ? (selected ? 'bg-white' : 'bg-emerald-700') : 'bg-transparent'}`} />
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default WeekStrip;
