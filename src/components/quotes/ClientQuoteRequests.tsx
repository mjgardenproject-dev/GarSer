import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import { formatEuro } from '../../shared/bookingAmounts';
import { isOpenQuoteRequest } from '../../shared/quoteModeCore';
import { useRefreshOnReturn } from '../../hooks/useRefreshOnReturn';
import { listQuoteRequests, type QuoteRequest } from '../../utils/quoteRequestService';
import { formatMoment, quoteServiceNames, quoteStatusLabel, QUOTE_TONE_CLASS } from './quoteText';

const RECENT_MS = 14 * 86_400_000;

export const QuoteRequestRow: React.FC<{ request: QuoteRequest }> = ({ request }) => {
  const { text, tone } = quoteStatusLabel(request);
  const provider = request.viewer === 'provider';
  const detail = request.status === 'sent' ? `${provider ? 'Tu plazo acaba' : 'Su plazo acaba'} ${formatMoment(request.respondBy)}`
    : request.status === 'quoted' ? `${request.quote ? `${formatEuro(request.quote.totalPrice)} · ` : ''}vale hasta ${formatMoment(request.validUntil)}`
      : '';
  return (
    <Link
      to={`/presupuestos/${request.id}`}
      className="flex items-center gap-3 rounded-2xl border border-gray-200 bg-white p-4 transition-colors hover:border-gray-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500 focus-visible:ring-offset-2 [touch-action:manipulation]"
    >
      <span className="min-w-0 flex-1">
        <span className={`inline-block rounded-full px-2.5 py-1 text-xs font-semibold ${QUOTE_TONE_CLASS[tone]}`}>{text}</span>
        <span className="mt-1.5 block font-semibold text-gray-900">{quoteServiceNames(request)}</span>
        <span className="mt-0.5 block text-sm text-gray-600">
          {provider ? [request.clientName, request.areaLabel].filter(Boolean).join(' · ') : request.providerName}
        </span>
        {detail && <span className="mt-0.5 block text-sm text-gray-600">{detail}</span>}
      </span>
      <ChevronRight aria-hidden="true" className="h-5 w-5 shrink-0 text-gray-400" />
    </Link>
  );
};

/**
 * Presupuestos del cliente, encima de sus reservas: los abiertos y los cerrados hace poco (para poder
 * mandarlos a otro). Lo ya reservado sale como reserva. Si no hay ninguno, no ocupa sitio.
 */
const ClientQuoteRequests: React.FC<{
  onlyOpen?: boolean;
  /** Cambia para volver a pedirlos (botón «Actualizar» de la pantalla). */
  refreshToken?: number;
}> = ({ onlyOpen = false, refreshToken = 0 }) => {
  const [requests, setRequests] = useState<QuoteRequest[]>([]);
  const [failed, setFailed] = useState(false);
  const [showOlder, setShowOlder] = useState(false);
  const load = useCallback(async () => {
    try {
      setRequests(await listQuoteRequests('client'));
      setFailed(false);
    } catch (error) {
      console.error('No se pudieron cargar los presupuestos', error);
      setFailed(true);
    }
  }, []);
  useEffect(() => { void load(); }, [load, refreshToken]);
  useRefreshOnReturn(load);

  const open = requests.filter((request) => isOpenQuoteRequest(request.status));
  // El que ya se mandó a otro profesional no se repite: manda el nuevo.
  const replaced = new Set(requests.map((request) => request.previousRequestId).filter(Boolean));
  const closed = onlyOpen ? [] : requests.filter((request) => !isOpenQuoteRequest(request.status) && request.status !== 'booked' && !replaced.has(request.id));
  const isRecent = (request: QuoteRequest) => Date.now() - new Date(request.closedAt || request.validUntil || request.respondBy).getTime() < RECENT_MS;
  const recent = closed.filter((request) => ['rejected', 'expired', 'quote_expired'].includes(request.status) && isRecent(request));
  const older = closed.filter((request) => !recent.includes(request));

  if (failed && !onlyOpen) {
    return (
      <p role="alert" className="mb-6 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
        No se han podido cargar tus presupuestos.{' '}
        <button type="button" onClick={() => void load()} className="font-semibold underline">Reintentar</button>
      </p>
    );
  }
  if (open.length + closed.length === 0) return null;
  return (
    <section aria-labelledby="client-quotes-title" className="mb-6">
      <h2 id="client-quotes-title" className="mb-3 text-lg font-bold text-gray-900">Presupuestos</h2>
      <div className="space-y-3">
        {[...open, ...recent, ...(showOlder ? older : [])].map((request) => <QuoteRequestRow key={request.id} request={request} />)}
      </div>
      {older.length > 0 && (
        <button
          type="button"
          onClick={() => setShowOlder((value) => !value)}
          aria-expanded={showOlder}
          className="mt-1 inline-flex min-h-[44px] items-center rounded-lg text-sm font-medium text-gray-700 underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500 [touch-action:manipulation]"
        >
          {showOlder ? 'Ocultar los anteriores' : `Ver los anteriores (${older.length})`}
        </button>
      )}
    </section>
  );
};

export default ClientQuoteRequests;
