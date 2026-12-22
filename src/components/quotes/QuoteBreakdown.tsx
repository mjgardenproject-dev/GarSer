import React from 'react';
import { formatEuro } from '../../shared/bookingAmounts';
import type { FrozenQuote } from '../../shared/quoteModeCore';

/** Precio, horas y desglose que puso el profesional. Lo ven igual él y el cliente. */
const QuoteBreakdown: React.FC<{ quote: FrozenQuote; totalLabel?: string }> = ({ quote, totalLabel = 'Precio del trabajo' }) => (
  <div>
    <ul className="space-y-2">
      {quote.breakdown.map((line, index) => (
        <li key={`${line.desc}-${index}`} className="flex items-baseline justify-between gap-3 text-sm text-gray-700">
          <span className="min-w-0 break-words">{line.desc}</span>
          <span className="shrink-0 tabular-nums">{formatEuro(line.price)}</span>
        </li>
      ))}
    </ul>
    <div className="mt-3 flex items-baseline justify-between gap-3 border-t border-gray-200 pt-3">
      <span className="font-semibold text-gray-900">{totalLabel}</span>
      <span className="shrink-0 text-xl font-bold tabular-nums text-gray-900">{formatEuro(quote.totalPrice)}</span>
    </div>
    <p className="mt-1 text-sm text-gray-600">{quote.estimatedHours} {quote.estimatedHours === 1 ? 'hora' : 'horas'} de trabajo, IVA incluido.</p>
  </div>
);

export default QuoteBreakdown;
