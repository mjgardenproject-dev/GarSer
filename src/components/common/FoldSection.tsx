import React, { useEffect, useId, useState } from 'react';
import { ChevronDown } from 'lucide-react';

interface FoldSectionProps {
  title: string;
  /** Lo que se ve con el apartado cerrado: qué hay dentro, sin tener que abrirlo. */
  summary?: string;
  /** Algo pendiente dentro: el apartado se abre y no se puede cerrar hasta resolverlo (no se esconde un error). */
  alert?: string | null;
  children: React.ReactNode;
}

/** Un apartado plegado. El contenido sigue montado al cerrarlo: no se pierde lo que se estaba escribiendo. */
const FoldSection: React.FC<FoldSectionProps> = ({ title, summary, alert, children }) => {
  const id = useId();
  const pending = Boolean(alert);
  const [open, setOpen] = useState(pending);
  // Al resolverlo se queda abierto: cerrarlo solo quitaría de debajo del dedo la casilla que se está rellenando.
  useEffect(() => { if (pending) setOpen(true); }, [pending]);
  const expanded = open || pending;

  return (
    <section>
      {pending ? (
        <div className="border-t border-gray-200 pt-4">
          <h4 className="text-lg font-bold text-gray-900">{title}</h4>
          <p className="mt-1 text-base font-medium text-amber-800" role="status">{alert}</p>
        </div>
      ) : (
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => setOpen((value) => !value)}
          className="flex min-h-14 w-full items-center gap-3 border-t border-gray-200 pt-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 [touch-action:manipulation]"
        >
          <span className="min-w-0 flex-1">
            <span className="block text-lg font-bold text-gray-900">{title}</span>
            {summary && <span className="block text-base text-gray-600">{summary}</span>}
          </span>
          <ChevronDown className={`h-6 w-6 shrink-0 text-gray-500 transition-transform motion-reduce:transition-none ${expanded ? 'rotate-180' : ''}`} aria-hidden="true" />
        </button>
      )}
      <div id={id} hidden={!expanded} className="pt-5">{children}</div>
    </section>
  );
};

export default FoldSection;
