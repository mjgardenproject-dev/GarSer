import React, { useState } from 'react';
import { Briefcase, CalendarDays, MessageCircle, Sun } from 'lucide-react';
import BottomSheet from '../common/BottomSheet';
import { useAuth } from '../../contexts/AuthContext';
import { useProviderMode } from '../../hooks/useProviderMode';

// Aviso del menú nuevo (2026-12-30): una vez por cuenta y navegador, y solo a los profesionales que ya estaban
// registrados cuando cambió. Se apunta al cerrarlo: si se va de la app sin leerlo, vuelve a salir.

/** Cuándo se publicó el menú nuevo: quien se registró después ya no conoce el anterior. */
const MENU_CHANGED_AT = Date.parse('2026-12-30T17:20:00Z');
const keyFor = (userId: string) => `garser:menu-nuevo:visto:${userId}`;

const PLACES = [
  { icon: Sun, name: 'Hoy', text: 'Lo que tienes que contestar y los trabajos del día.' },
  { icon: CalendarDays, name: 'Agenda', text: 'Tus trabajos por días y tu horario.' },
  { icon: MessageCircle, name: 'Chat', text: 'Los mensajes con tus clientes.' },
  { icon: Briefcase, name: 'Mi negocio', text: 'Tus precios, tu zona, tu equipo y el resto de tus ajustes.' },
];

const MenuChangedNotice: React.FC = () => {
  const { user } = useAuth();
  const { loading, isApprovedProfessional } = useProviderMode();
  const [closedFor, setClosedFor] = useState<string | null>(null);

  if (loading || !isApprovedProfessional || !user?.created_at || closedFor === user.id) return null;
  if (!(Date.parse(user.created_at) < MENU_CHANGED_AT)) return null;
  try {
    if (localStorage.getItem(keyFor(user.id))) return null;
  } catch {
    return null; // Sin almacenamiento saldría en cada visita: mejor no enseñarlo.
  }

  const close = () => {
    try { localStorage.setItem(keyFor(user.id), '1'); } catch { /* volverá a salir la próxima vez */ }
    setClosedFor(user.id);
  };

  return (
    <BottomSheet
      open
      title="Hemos actualizado el menú"
      description="Lo hemos ordenado para que sea más fácil de usar. Ahora todo está en cuatro sitios:"
      onClose={close}
    >
      <ul className="space-y-4">
        {PLACES.map(({ icon: Icon, name, text }) => (
          <li key={name} className="flex gap-3">
            <Icon className="mt-0.5 h-6 w-6 shrink-0 text-emerald-700" aria-hidden="true" />
            <p className="text-base text-gray-700"><strong className="block text-gray-900">{name}</strong>{text}</p>
          </li>
        ))}
      </ul>
      <p className="mt-5 text-base text-gray-700">Tus reservas, tus precios y tus clientes siguen igual.</p>
      <button
        type="button"
        onClick={close}
        className="mt-5 inline-flex min-h-12 w-full items-center justify-center rounded-xl bg-emerald-700 px-4 py-3 text-base font-bold text-white hover:bg-emerald-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2 [touch-action:manipulation]"
      >
        Entendido
      </button>
    </BottomSheet>
  );
};

export default MenuChangedNotice;
