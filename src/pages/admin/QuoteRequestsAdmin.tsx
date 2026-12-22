import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { formatEuro } from '../../shared/bookingAmounts';
import { isOpenQuoteRequest, quoteCloseReasonForClient } from '../../shared/quoteModeCore';
import { listAdminQuoteRequests, type QuoteRequest } from '../../utils/quoteRequestService';
import { formatMoment, quoteServiceNames, quoteStatusLabel, QUOTE_TONE_CLASS } from '../../components/quotes/quoteText';

const detailOf = (request: QuoteRequest): string => {
  if (request.status === 'sent') return `Tiene que contestar ${formatMoment(request.respondBy)}`;
  if (request.status === 'quoted') return `El cliente puede reservar hasta ${formatMoment(request.validUntil)}`;
  if (request.status === 'rejected') return `Motivo: ${quoteCloseReasonForClient(request.closeReason, request.closeMessage)}`;
  return request.closedAt ? `Cerrada ${formatMoment(request.closedAt)}` : '';
};

/** Servicios por presupuesto: las 200 últimas solicitudes, con quién están y cuánto les queda. Solo mirar. */
const QuoteRequestsAdmin: React.FC = () => {
  const [requests, setRequests] = useState<QuoteRequest[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [onlyOpen, setOnlyOpen] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setRequests(await listAdminQuoteRequests());
      setFailed(false);
    } catch (error) {
      console.error('No se pudieron cargar las solicitudes de presupuesto', error);
      setFailed(true);
    }
    setLoading(false);
  }, []);
  useEffect(() => { void load(); }, [load]);

  const open = useMemo(() => (requests ?? []).filter((request) => isOpenQuoteRequest(request.status)), [requests]);
  const shown = onlyOpen ? open : requests ?? [];

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Presupuestos</h1>
          <p className="mt-1 text-gray-600">Servicios en los que el profesional pone el precio después de ver las fotos.</p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-gray-200 bg-white px-3 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" /> Actualizar
        </button>
      </header>

      <div className="flex gap-2" role="group" aria-label="Qué solicitudes ver">
        {[{ value: true, label: `En marcha (${open.length})` }, { value: false, label: `Todas (${requests?.length ?? 0})` }].map((option) => (
          <button
            key={option.label}
            type="button"
            aria-pressed={onlyOpen === option.value}
            onClick={() => setOnlyOpen(option.value)}
            className={`min-h-11 rounded-lg border px-4 text-sm font-semibold ${onlyOpen === option.value ? 'border-emerald-700 bg-emerald-700 text-white' : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50'}`}
          >
            {option.label}
          </button>
        ))}
      </div>

      {failed && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">No se han podido cargar. Pulsa «Actualizar».</p>}
      {!failed && requests && shown.length === 0 && (
        <p className="rounded-xl border border-gray-200 bg-white p-4 text-sm text-gray-600">{onlyOpen ? 'No hay ninguna solicitud en marcha.' : 'Todavía no hay solicitudes.'}</p>
      )}

      <ul className="space-y-3">
        {shown.map((request) => {
          const { text, tone } = quoteStatusLabel(request);
          return (
            <li key={request.id} className="rounded-xl border border-gray-200 bg-white p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${QUOTE_TONE_CLASS[tone]}`}>{text}</span>
                <span className="text-xs text-gray-500">Pedida {formatMoment(request.createdAt)}</span>
              </div>
              <p className="mt-2 font-semibold text-gray-900">{quoteServiceNames(request)}</p>
              <p className="mt-0.5 break-words text-sm text-gray-700">{[`${request.clientName} → ${request.providerName}`, request.areaLabel].filter(Boolean).join(' · ')}</p>
              {request.quote && <p className="mt-0.5 text-sm text-gray-700">{formatEuro(request.quote.totalPrice)} · {request.quote.estimatedHours} h</p>}
              {detailOf(request) && <p className="mt-0.5 break-words text-sm text-gray-600">{detailOf(request)}</p>}
            </li>
          );
        })}
      </ul>
    </div>
  );
};

export default QuoteRequestsAdmin;
