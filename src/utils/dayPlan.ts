// Los huecos de un día del profesional: las horas de su horario que no ocupa ningún trabajo, agrupadas en
// tramos seguidos. `available: false` sin trabajo es una hora que él bloqueó.

export interface HourRow { hour: number; available: boolean }
export interface DayGap { from: number; to: number; hours: number[]; blocked: boolean }

export function dayGaps(rows: HourRow[], busy: ReadonlySet<number>, firstHour = 0): DayGap[] {
  const gaps: DayGap[] = [];
  [...rows].sort((a, b) => a.hour - b.hour).forEach(({ hour, available }) => {
    if (hour < firstHour || busy.has(hour)) return;
    const last = gaps[gaps.length - 1];
    if (last && last.to === hour && last.blocked === !available) {
      last.to = hour + 1;
      last.hours.push(hour);
    } else {
      gaps.push({ from: hour, to: hour + 1, hours: [hour], blocked: !available });
    }
  });
  return gaps;
}

interface TimedRow { date: string; end_date?: string | null; start_time?: string | null; start_hour?: number; duration_hours?: number | null }

/** ¿Ocupa este trabajo ese día? (también si dura varios días). */
export const isOnDay = (row: TimedRow, iso: string) => row.date <= iso && (row.end_date || row.date) >= iso;

/** Hora de inicio: los trabajos traen `start_time` y las solicitudes por contestar, `start_hour`. */
export const startHourOf = (row: Pick<TimedRow, 'start_time' | 'start_hour'>): number | null =>
  row.start_time ? Number(row.start_time.slice(0, 2)) : row.start_hour ?? null;

/** Horas de un trabajo en su día. En los de varios días manda la agenda, que sabe las de cada uno. */
export function hoursOf(row: TimedRow, iso: string): number[] {
  const start = startHourOf(row);
  if (row.end_date || row.date !== iso || start === null) return [];
  return Array.from({ length: Math.max(1, Math.ceil(Number(row.duration_hours) || 1)) }, (_, i) => start + i);
}
