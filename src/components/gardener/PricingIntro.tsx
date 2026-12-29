import React, { useState } from 'react';
import { ChevronDown } from 'lucide-react';

/** Cabecera común de los configuradores: qué incluye el precio y, si se pide, cómo se calcula. */
const PricingIntro: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <p className="text-base text-gray-700">Pon tus precios con el IVA incluido.</p>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-emerald-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
      >
        Cómo se calcula
        <ChevronDown className={`h-4 w-4 transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>
      {open && <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-gray-700">{children}</ul>}
    </div>
  );
};

export default PricingIntro;
