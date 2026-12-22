import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { useAuth } from '../../../contexts/AuthContext';
import { useBooking } from '../../../contexts/BookingContext';
import type { ServiceMode } from '../../../hooks/useServiceModes';
import { describeQuoteProviders } from '../../../components/quotes/QuoteProviderList';
import { isBookingAuthorityError } from '../../../utils/bookingAuthorityService';
import { clearPhotoStash } from '../../../utils/bookingPhotoStash';
import { readQuoteInput, sendQuoteRequest } from '../../../utils/quoteRequestService';
import QuoteAuthCard from './QuoteAuthCard';
import QuoteStepLayout, { QuotePrimaryButton } from './QuoteStepLayout';

/** Paso 5 por presupuesto: revisar y enviar. Aquí no se paga nada ni se elige día. */
const QuoteReviewPage: React.FC<{ modes: ServiceMode[] }> = ({ modes }) => {
  const { bookingData, setBookingData, setCurrentStep, resetBooking } = useBooking();
  const { user } = useAuth();
  const navigate = useNavigate();
  const [providerName, setProviderName] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const { providerId } = bookingData;

  useEffect(() => {
    let cancelled = false;
    void describeQuoteProviders([{ providerId, distanceKm: null, earliestDate: '' }]).then(([provider]) => { if (!cancelled) setProviderName(provider?.name || ''); }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [providerId]);

  const send = async () => {
    if (!user?.id || sending) return;
    setSending(true);
    setError('');
    // El mismo identificador en cada intento: si la respuesta se pierde, no se crea otra solicitud.
    const requestId = bookingData.quoteRequestDraftId || crypto.randomUUID();
    if (!bookingData.quoteRequestDraftId) setBookingData({ quoteRequestDraftId: requestId });
    try {
      const created = await sendQuoteRequest({ data: bookingData, modes, providerId, requestId, userId: user.id });
      navigate(`/presupuestos/${created.requestId}`, { replace: true, state: { justSent: true } });
      clearPhotoStash(bookingData.photoStash);
      resetBooking();
    } catch (failure) {
      if (isBookingAuthorityError(failure) && failure.code === 'photos_required') setCurrentStep(2);
      setError(failure instanceof Error ? failure.message : 'No se ha podido enviar. Vuelve a intentarlo.');
      setSending(false);
    }
  };

  const row = 'flex items-start justify-between gap-3 py-3';
  const edit = '-my-2 -mr-2 inline-flex min-h-[44px] shrink-0 items-center rounded-lg px-2 text-sm font-medium text-green-700 underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500 [touch-action:manipulation]';
  const name = providerName || 'el profesional';

  return (
    <QuoteStepLayout
      title="Revisa y envía"
      step={5}
      onBack={() => setCurrentStep(3)}
      backLabel="Volver a los profesionales"
      footer={user ? (
        <>
          {error && <p role="alert" className="mb-2 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
          <QuotePrimaryButton onClick={() => void send()} disabled={sending}>
            <span className="inline-flex items-center justify-center gap-2">
              {sending && <Loader2 aria-hidden="true" className="h-5 w-5 animate-spin motion-reduce:animate-none" />}
              {sending ? 'Enviando las fotos…' : 'Pedir presupuesto'}
            </span>
          </QuotePrimaryButton>
          <p className="mt-2 text-center text-xs text-gray-600">Gratis y sin compromiso. No se te cobra nada ahora.</p>
        </>
      ) : undefined}
    >
      <section className="mb-4 divide-y divide-gray-100 rounded-2xl border border-gray-200 bg-white px-4">
        <div className={row}>
          <div className="min-w-0"><p className="text-sm text-gray-500">Profesional</p><p className="font-semibold text-gray-900">{providerName || '…'}</p></div>
          <button type="button" onClick={() => setCurrentStep(3)} disabled={sending} className={edit}>Cambiar</button>
        </div>
        {modes.map((mode, index) => {
          const input = readQuoteInput(bookingData, mode.id);
          return (
            <div key={mode.id} className={row}>
              <div className="min-w-0">
                <p className="font-semibold text-gray-900">{mode.name}</p>
                {mode.quote ? (
                  <p className="mt-0.5 text-sm text-gray-600">
                    {input?.pictures.length ?? 0} fotos
                    {mode.options.waste_removal && (input?.wasteRemoval ? ' · se llevan los restos' : ' · los restos se quedan')}
                  </p>
                ) : <p className="mt-0.5 text-sm text-gray-600">Con los datos que has dado</p>}
                {input?.note.trim() && <p className="mt-1 whitespace-pre-line break-words text-sm text-gray-600">«{input.note.trim()}»</p>}
              </div>
              <button type="button" disabled={sending} onClick={() => { setBookingData({ activeServiceIndex: index }); setCurrentStep(2); }} aria-label={`Editar ${mode.name}`} className={edit}>Editar</button>
            </div>
          );
        })}
        <div className={row}>
          <div className="min-w-0"><p className="text-sm text-gray-500">Dirección</p><p className="break-words text-gray-900">{bookingData.address}</p><p className="mt-0.5 text-sm text-gray-600">Hasta que reserves, {name} solo verá la población.</p></div>
          <button type="button" onClick={() => setCurrentStep(0)} disabled={sending} aria-label="Cambiar la dirección" className={edit}>Cambiar</button>
        </div>
      </section>

      {!user && <QuoteAuthCard />}

      <section aria-labelledby="quote-next-title" className="rounded-2xl border border-gray-200 bg-white p-4">
        <h2 id="quote-next-title" className="text-base font-semibold text-gray-900">Qué pasa después</h2>
        <ol className="mt-2 list-decimal space-y-2 pl-5 text-sm leading-6 text-gray-700">
          <li>{providerName || 'El profesional'} mira tus fotos y te manda el precio y las horas en menos de 24 horas.</li>
          <li>Si te encaja, eliges día y hora{modes.length > 1 ? ' para todos los servicios juntos' : ''} y pagas los gastos de gestión.</li>
          <li>Si no te encaja, lo rechazas y no pagas nada.</li>
        </ol>
      </section>
    </QuoteStepLayout>
  );
};

export default QuoteReviewPage;
