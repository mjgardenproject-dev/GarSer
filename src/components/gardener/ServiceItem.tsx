import React from 'react';
import { ChevronRight } from 'lucide-react';
import { Service } from '../../types';
import ServiceActivateButton from './ServiceActivateButton';
import { serviceActivationState } from '../../utils/serviceActivation';
import { isQuoteMode } from '../../shared/quoteModeCore';

interface ServiceItemProps {
  service: Service;
  isActive: boolean;
  hasError: boolean;
  /** Su configuración es válida: se puede activar. */
  canActivate: boolean;
  /** Su precio en una línea («0,60 €/m²»), o null si no hay uno que enseñar. */
  price?: string | null;
  onToggle: () => void;
  onConfigClick: () => void;
  /** QA-044: cuenta con equipo y nadie que trabaje tiene asignado este servicio (no se puede reservar). */
  noTeamMember?: boolean;
  /** Por presupuesto con carnet obligatorio y sin carnet aprobado (jardinero sin equipo). */
  licenseMissing?: boolean;
}

// Una fila por servicio: nombre, precio y qué le falta. Tocar la fila abre su precio; el botón «Activar» (tres
// estados) va aparte. Hasta el 2026-12-29 el precio se abría con un engranaje sin texto y no se veía en la lista.
const ServiceItem: React.FC<ServiceItemProps> = ({
  service,
  isActive,
  hasError,
  canActivate,
  price = null,
  onToggle,
  onConfigClick,
  noTeamMember = false,
  licenseMissing = false,
}) => {
  const state = serviceActivationState(isActive, canActivate);
  // QA-181: GarSer ha pausado el servicio para todos: aunque esté activado, nadie puede reservarlo.
  const pausedByGarser = service.is_active === false;
  // Por presupuesto, activado pero sin su precio por hora: no le llega nada.
  const quoteMode = isQuoteMode(service);
  const missingRate = quoteMode && !canActivate;
  const missingWorker = state === 'active' && (noTeamMember || pausedByGarser || missingRate || licenseMissing);
  const hint = hasError
    ? 'Configuración incompleta'
    : pausedByGarser
      ? 'GarSer ha pausado este servicio: ahora mismo los clientes no pueden reservarlo. Tu configuración se conserva.'
    : state === 'active' && missingRate
      ? 'Ahora va por presupuesto: pon tu precio por hora para recibir solicitudes'
    : state === 'active' && licenseMissing
      ? 'Activado, pero sin el carnet fitosanitario aprobado no te llegan solicitudes. Súbelo en «Perfil y carnet»'
    : missingWorker
      ? `Activado, pero nadie de tu equipo lo hace y los clientes no pueden reservarlo. Asígnalo en «Equipo»${
          service.name === 'Servicios fitosanitarios' ? ' a alguien con el carnet fitosanitario aprobado' : ''
        }.`
    : state === 'active'
      ? quoteMode ? 'Por presupuesto: los clientes te mandan fotos y tú pones el precio' : null
      : state === 'ready'
        ? 'Precio puesto. Falta activarlo'
        : 'Pon tu precio para poder activarlo';

  return (
    <li className="flex items-start gap-3 py-4">
      <button
        type="button"
        onClick={onConfigClick}
        className="min-w-0 flex-1 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2 [touch-action:manipulation]"
      >
        <span className="block text-lg font-bold leading-snug text-gray-900">{service.name}</span>
        {price && <span className="block text-base text-gray-900">{price}</span>}
        {hint && <span className={`mt-0.5 block text-sm leading-snug ${hasError ? 'text-red-700' : missingWorker ? 'font-medium text-amber-800' : 'text-gray-600'}`}>
          {hint}
        </span>}
        <span className="mt-1 inline-flex min-h-8 items-center gap-0.5 text-base font-semibold text-emerald-800">
          {state === 'locked' && !price ? 'Poner precio' : 'Cambiar precio'}
          <ChevronRight className="h-5 w-5" aria-hidden="true" />
        </span>
      </button>
      <ServiceActivateButton state={state} serviceName={service.name} onClick={onToggle} />
    </li>
  );
};

export default ServiceItem;
