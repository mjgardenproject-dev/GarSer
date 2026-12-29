import React, { useEffect } from 'react';
import { X } from 'lucide-react';
import { useBackGuard } from '../../hooks/useBackGuard';

interface SlideOverProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  /** Fila opcional bajo el título (p. ej. botones Restablecer/Guardar cambios del fallo 10). */
  headerActions?: React.ReactNode;
  children: React.ReactNode;
}

const SlideOver: React.FC<SlideOverProps> = ({ isOpen, onClose, title, headerActions, children }) => {
  // El «atrás» del móvil cierra el panel (y pregunta si hay cambios), en vez de salir de la pantalla.
  useBackGuard(isOpen, onClose);

  useEffect(() => {
    if (isOpen) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = 'unset';
    }
    return () => {
      document.body.style.overflow = 'unset';
    };
  }, [isOpen]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 overflow-hidden">
      <div className="absolute inset-0 bg-gray-500 bg-opacity-75 transition-opacity" onClick={onClose} />
      <div className="fixed inset-y-0 right-0 max-w-full flex">
        <div className="w-screen max-w-2xl transform transition ease-in-out duration-300">
          <div className="h-full min-h-0 flex flex-col bg-white shadow-xl">
            <div className="px-4 py-3 sm:px-6 border-b border-gray-200 flex items-center justify-between">
              <h2 className="min-w-0 text-xl font-bold text-gray-900">{title}</h2>
              <button
                type="button"
                className="-mr-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-gray-600 hover:bg-gray-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
                onClick={onClose}
              >
                <span className="sr-only">Cerrar panel</span>
                <X className="h-6 w-6" aria-hidden="true" />
              </button>
            </div>
            {headerActions && (
              <div className="px-4 py-3 sm:px-6 border-b border-gray-200 flex items-center gap-2">
                {headerActions}
              </div>
            )}
            <div className="flex-1 min-h-0 relative overflow-y-auto overscroll-contain px-4 py-6 pb-[calc(7rem+env(safe-area-inset-bottom))] sm:px-6 sm:pb-10">
              {children}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default SlideOver;
