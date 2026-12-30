import { format } from 'date-fns';

interface JobLike { date: string; end_date?: string | null; start_time?: string | null; status?: string | null }

const order = (job: JobLike) => `${job.date}T${job.start_time || '00:00'}`;

/** Por hacer (del más cercano al más lejano) y terminados (del más reciente al más antiguo). */
export function splitJobs<T extends JobLike>(jobs: T[]): { upcoming: T[]; past: T[] } {
  const sorted = [...jobs].sort((a, b) => order(a).localeCompare(order(b)));
  return {
    // En revisión también: queda algo por hacer (contar su versión) y no puede perderse entre los terminados.
    upcoming: sorted.filter((job) => job.status === 'confirmed' || job.status === 'disputed'),
    past: sorted.filter((job) => job.status !== 'confirmed' && job.status !== 'disputed').reverse(),
  };
}

/** Trabajos aceptados que tocan hoy (también si duran varios días y hoy es uno de ellos). */
export function jobsOnDay<T extends JobLike>(jobs: T[], day: Date): T[] {
  const iso = format(day, 'yyyy-MM-dd');
  return splitJobs(jobs).upcoming.filter((job) => job.status === 'confirmed' && job.date <= iso && (job.end_date || job.date) >= iso);
}

/** El primer trabajo aceptado después de `day`, y cuántos hay ese día. */
export function nextJobs<T extends JobLike>(jobs: T[], day: Date): { first: T; count: number } | null {
  const iso = format(day, 'yyyy-MM-dd');
  const later = splitJobs(jobs).upcoming.filter((job) => job.status === 'confirmed' && job.date > iso);
  return later.length ? { first: later[0], count: later.filter((job) => job.date === later[0].date).length } : null;
}
