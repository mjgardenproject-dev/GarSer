import React from 'react';
import { ArrowLeft, ChevronLeft } from 'lucide-react';

/** Marco común de los pasos «por presupuesto»: cabecera, progreso, contenido y botón fijo abajo. */
interface Props {
  title: string;
  /** Sin él no se pinta la barra de progreso (fuera del embudo de reserva). */
  step?: 3 | 4 | 5;
  onBack: () => void;
  backLabel: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
}

const QuoteStepLayout: React.FC<Props> = ({ title, step, onBack, backLabel, children, footer }) => (
  <div className={step ? 'min-h-screen bg-gray-50' : ''}>
    {step ? (
      <div className="border-b border-gray-200 bg-white shadow-sm">
        {/* A la derecha se deja sitio al botón «Salir» que pinta el embudo. */}
        <div className="mx-auto grid w-full grid-cols-[2.75rem_minmax(0,1fr)_4.5rem] items-center gap-2 px-3 py-3 sm:max-w-md">
          <button
            type="button"
            onClick={onBack}
            aria-label={backLabel}
            className="flex h-11 w-11 items-center justify-center rounded-lg transition-colors hover:bg-gray-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500 [touch-action:manipulation]"
          >
            <ChevronLeft aria-hidden="true" className="h-5 w-5 text-gray-600" />
          </button>
          <h1 className="line-clamp-2 min-w-0 text-base font-semibold leading-5 text-gray-900">{title}</h1>
        </div>
      </div>
    ) : (
      // Fuera del embudo ya está la cabecera de la app: aquí solo «volver» y el título.
      <div className="mx-auto w-full pt-4 sm:max-w-md">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-gray-200 bg-white px-3 text-sm font-medium text-gray-700 shadow-sm hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500 [touch-action:manipulation]"
        >
          <ArrowLeft aria-hidden="true" className="h-4 w-4" />
          {backLabel}
        </button>
        <h1 className="mt-4 text-xl font-bold leading-7 text-gray-900">{title}</h1>
      </div>
    )}
    {step && (
      <div className="bg-white">
        <div className="mx-auto flex w-full items-center gap-2 px-4 py-3 text-sm text-gray-600 sm:max-w-md">
          <span>Paso {step} de 5</span>
          <div className="h-1 flex-1 rounded-full bg-gray-200">
            <div className="h-1 rounded-full bg-green-600" style={{ width: `${step * 20}%` }} />
          </div>
        </div>
      </div>
    )}
    <main className={`mx-auto w-full py-4 sm:max-w-md ${step ? 'px-4' : ''} ${footer ? 'pb-36' : 'pb-10'}`}>{children}</main>
    {footer && (
      <div className="fixed inset-x-0 bottom-0 z-50 border-t border-gray-200 bg-white px-4 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-3">
        <div className="mx-auto w-full sm:max-w-md">{footer}</div>
      </div>
    )}
  </div>
);

export const QuotePrimaryButton: React.FC<React.ButtonHTMLAttributes<HTMLButtonElement>> = ({ className = '', ...props }) => (
  <button
    type="button"
    {...props}
    className={`min-h-[52px] w-full rounded-2xl bg-emerald-700 px-6 py-3 text-base font-semibold text-white shadow-lg transition-colors hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500 focus-visible:ring-offset-2 [touch-action:manipulation] ${className}`}
  />
);

export default QuoteStepLayout;
