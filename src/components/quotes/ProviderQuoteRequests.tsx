import React, { useCallback, useEffect, useState } from 'react';
import { useRefreshOnReturn } from '../../hooks/useRefreshOnReturn';
import { listQuoteRequests, type QuoteRequest } from '../../utils/quoteRequestService';
import { QuoteRequestRow } from './ClientQuoteRequests';

/** «Solicitudes» del profesional: presupuestos por contestar, los ya enviados y los cerrados (plegados). */
const ProviderQuoteRequests: React.FC<{ refreshToken?: number; onPendingCount?: (count: number) => void }> = ({ refreshToken = 0, onPendingCount }) => {
  const [requests, setRequests] = useState<QuoteRequest[]>([]);
  const [failed, setFailed] = useState(false);
  const [showClosed, setShowClosed] = useState(false);
  const load = useCallback(async () => {
    try {
      const list = await listQuoteRequests('provider');
      setRequests(list);
      setFailed(false);
      onPendingCount?.(list.filter((request) => request.status === 'sent').length);
    } catch (error) {
      console.error('No se pudieron cargar los presupuestos', error);
      setFailed(true);
    }
  }, [onPendingCount]);
  useEffect(() => { void load(); }, [load, refreshToken]);
  useRefreshOnReturn(load);

  if (failed) {
    return (
      <p role="alert" className="mb-6 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
        No se han podido cargar los presupuestos.{' '}
        <button type="button" onClick={() => void load()} className="font-semibold underline">Reintentar</button>
      </p>
    );
  }
  if (requests.length === 0) return null;
  const byDeadline = (a: QuoteRequest, b: QuoteRequest) => a.respondBy.localeCompare(b.respondBy);
  const toAnswer = requests.filter((request) => request.status === 'sent').sort(byDeadline);
  const waiting = requests.filter((request) => request.status === 'quoted');
  const closed = requests.filter((request) => request.status !== 'sent' && request.status !== 'quoted');
  return (
    <section aria-labelledby="provider-quotes-title" className="mb-8">
      <h2 id="provider-quotes-title" className="mb-3 text-lg font-bold text-gray-900">Presupuestos</h2>
      <div className="space-y-3">
        {[...toAnswer, ...waiting, ...(showClosed ? closed : [])].map((request) => <QuoteRequestRow key={request.id} request={request} />)}
      </div>
      {closed.length > 0 && (
        <button
          type="button"
          onClick={() => setShowClosed((value) => !value)}
          aria-expanded={showClosed}
          className="mt-1 inline-flex min-h-[44px] items-center rounded-lg text-sm font-medium text-gray-700 underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500 [touch-action:manipulation]"
        >
          {showClosed ? 'Ocultar los cerrados' : `Ver los cerrados (${closed.length})`}
        </button>
      )}
    </section>
  );
};

export default ProviderQuoteRequests;
