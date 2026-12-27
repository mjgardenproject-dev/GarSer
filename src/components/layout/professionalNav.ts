import { Briefcase, CalendarDays, MessageCircle, Sun } from 'lucide-react';
import { PROVIDER_PATHS } from '../../utils/providerPaths';

/** El menú del profesional, el mismo para autónomo y equipo, abajo en el móvil y arriba en el ordenador. */
export const professionalNav = (counts: { toAnswer: number; unreadChats: number }) => [
  { path: PROVIDER_PATHS.today, label: 'Hoy', icon: Sun, badge: counts.toAnswer, badgeText: 'por contestar' },
  { path: PROVIDER_PATHS.agenda, label: 'Agenda', icon: CalendarDays },
  { path: '/chat', label: 'Chat', icon: MessageCircle, badge: counts.unreadChats, badgeText: 'sin leer' },
  { path: PROVIDER_PATHS.business, label: 'Mi negocio', icon: Briefcase },
];
