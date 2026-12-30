import React, { useState } from 'react';
import { Loader2 } from 'lucide-react';
import AppHeader from '../common/AppHeader';
import RefreshButton from '../common/RefreshButton';
import ProviderQuoteRequests from '../quotes/ProviderQuoteRequests';
import { useBookingRequests } from '../../hooks/useBookingRequests';
import { RequestCard } from './WorkCards';

// Solicitudes por contestar: presupuestos y reservas. Cada reserva se abre en /solicitudes/:id, donde se
// acepta, se rechaza o se propone un cambio (2026-12-27).

const BookingRequestsManager: React.FC<{ onBack?: () => void }> = ({ onBack }) => {
  const { requests, loading, loadFailed, workers, refresh } = useBookingRequests();
  // Servicios por presupuesto: van en la misma pantalla, encima de las reservas por aceptar.
  const [quotesToAnswer, setQuotesToAnswer] = useState(0);
  const [quotesToken, setQuotesToken] = useState(0);

  return (
    <>
      <AppHeader
        title="Solicitudes"
        onBack={onBack}
        rightSlot={<RefreshButton onRefresh={() => { setQuotesToken((value) => value + 1); return refresh(); }} />}
      />
      <main className="mx-auto w-full max-w-xl px-1 py-4">
        <ProviderQuoteRequests refreshToken={quotesToken} onPendingCount={setQuotesToAnswer} />
        {loading ? (
          <Loader2 className="mx-auto mt-10 h-8 w-8 animate-spin text-emerald-700" aria-label="Cargando" />
        ) : loadFailed && requests.length === 0 ? (
          <div role="alert" className="rounded-2xl border border-red-200 bg-red-50 p-4 text-base text-red-800">
            <p>No hemos podido cargar tus solicitudes. Comprueba tu conexión.</p>
            <button type="button" onClick={() => void refresh()} className="mt-2 min-h-11 font-semibold underline">Reintentar</button>
          </div>
        ) : requests.length === 0 ? (
          quotesToAnswer > 0 ? null : (
            <div className="py-10 text-center">
              <p className="text-lg font-bold text-gray-900">No tienes nada por contestar</p>
              <p className="mt-1 text-base text-gray-600">Te avisaremos cuando entre una solicitud.</p>
            </div>
          )
        ) : (
          <ul className="space-y-3">
            {requests.map((request) => <li key={request.id}><RequestCard request={request} worker={workers[request.id]} /></li>)}
          </ul>
        )}
      </main>
    </>
  );
};

export default BookingRequestsManager;
