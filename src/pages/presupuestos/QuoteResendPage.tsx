import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import QuoteProviderList, { describeQuoteProviders, QuoteProviderSkeleton, type QuoteProviderOption } from '../../components/quotes/QuoteProviderList';
import QuoteStepLayout, { QuotePrimaryButton } from '../reserva/presupuesto/QuoteStepLayout';
import { findOtherQuoteProviders, resendQuoteRequest } from '../../utils/quoteRequestService';

/** Mandar una solicitud cerrada a otro profesional, con las mismas fotos, nota y dirección. */
const QuoteResendPage: React.FC = () => {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const [state, setState] = useState<{ status: 'loading' | 'ready' | 'error'; options: QuoteProviderOption[]; error?: string }>({ status: 'loading', options: [] });
  const [selectedId, setSelectedId] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const requestId = useRef(crypto.randomUUID());

  const load = useCallback(async () => {
    setState({ status: 'loading', options: [] });
    try {
      const options = await describeQuoteProviders((await findOtherQuoteProviders(id)).providers);
      setState({ status: 'ready', options });
      setSelectedId(options.length === 1 ? options[0].providerId : '');
    } catch (failure) {
      setState({ status: 'error', options: [], error: failure instanceof Error ? failure.message : 'No se han podido cargar los profesionales.' });
    }
  }, [id]);
  useEffect(() => { void load(); }, [load]);

  const send = async () => {
    setSending(true);
    setError('');
    try {
      const created = await resendQuoteRequest({ requestId: requestId.current, previousRequestId: id, providerId: selectedId });
      navigate(`/presupuestos/${created.requestId}`, { replace: true, state: { justSent: true } });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'No se ha podido enviar. Vuelve a intentarlo.');
      setSending(false);
    }
  };

  return (
    <QuoteStepLayout
      title="Pedírselo a otro profesional"
      onBack={() => navigate(`/presupuestos/${id}`)}
      backLabel="Volver al presupuesto"
      footer={state.options.length > 0 ? (
        <>
          {error && <p role="alert" className="mb-2 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
          <QuotePrimaryButton onClick={() => void send()} disabled={!selectedId || sending}>
            <span className="inline-flex items-center gap-2">
              {sending && <Loader2 aria-hidden="true" className="h-5 w-5 animate-spin motion-reduce:animate-none" />}
              {sending ? 'Enviando…' : selectedId ? 'Pedir presupuesto' : 'Elige un profesional'}
            </span>
          </QuotePrimaryButton>
        </>
      ) : undefined}
    >
      {state.status === 'loading' && <QuoteProviderSkeleton />}
      {state.status === 'error' && (
        <div role="alert" className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          <p>{state.error}</p>
          <button type="button" onClick={() => void load()} className="mt-3 min-h-[44px] rounded-xl border border-red-300 bg-white px-4 font-medium">Reintentar</button>
        </div>
      )}
      {state.options.length > 0 && (
        <>
          <p className="mb-3 text-sm leading-6 text-gray-700">Le llegan las mismas fotos y la misma nota: no tienes que volver a subir nada. Tendrá 24 horas para contestarte.</p>
          <QuoteProviderList options={state.options} selectedId={selectedId} onSelect={setSelectedId} />
        </>
      )}
      {state.status === 'ready' && state.options.length === 0 && (
        <div className="rounded-2xl border border-gray-200 bg-white p-6 text-center">
          <h2 className="text-lg font-bold text-gray-900">No hay más profesionales en tu zona</h2>
          <p className="mt-2 text-sm leading-6 text-gray-600">Ahora mismo nadie más puede hacer este trabajo cerca de ti. Vuelve a mirar en unos días: guardamos tus fotos 30 días.</p>
        </div>
      )}
    </QuoteStepLayout>
  );
};

export default QuoteResendPage;
