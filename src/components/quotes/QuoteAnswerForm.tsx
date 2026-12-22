import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Loader2, Minus, Plus } from 'lucide-react';
import BottomSheet from '../common/BottomSheet';
import QuoteBreakdown from './QuoteBreakdown';
import { useProviderMode } from '../../hooks/useProviderMode';
import { formatEuro } from '../../shared/bookingAmounts';
import {
  buildFrozenQuote, buildQuotedItem, isQuoteHoursValid, QUOTE_HOURS_MAX, QUOTE_PRICE_MAX, QUOTE_REJECT_REASONS, QUOTE_REJECT_REASON_OPTION,
  type QuoteRejectReason,
} from '../../shared/quoteModeCore';
import { parseDecimalText, sanitizeDecimalTyping } from '../../utils/decimalText';
import { answerQuoteRequest, prepareQuoteAnswer, rejectQuoteRequest, type QuoteAnswerSetup, type QuoteRequest } from '../../utils/quoteRequestService';

interface Draft { hours: Record<string, string>; prices: Record<string, string>; message: string }
const EMPTY: Draft = { hours: {}, prices: {}, message: '' };
const draftKey = (id: string) => `garser:quote-answer:${id}`;
const readDraft = (id: string): Draft => {
  try { return { ...EMPTY, ...JSON.parse(sessionStorage.getItem(draftKey(id)) || '{}') }; } catch { return EMPTY; }
};
const writeDraft = (id: string, draft: Draft | null) => {
  try { if (draft) sessionStorage.setItem(draftKey(id), JSON.stringify(draft)); else sessionStorage.removeItem(draftKey(id)); } catch { /* sin almacenamiento: solo se pierde el borrador */ }
};

const card = 'mb-4 rounded-2xl border border-gray-200 bg-white p-4';
const field = 'w-full rounded-xl border border-gray-300 bg-white px-3 text-base text-gray-900 focus:border-green-500 focus:outline-none focus:ring-2 focus:ring-green-500';
const stepButton = 'flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-gray-300 bg-white text-gray-700 hover:bg-gray-50 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500 [touch-action:manipulation]';
const errorText = (error: unknown) => (error instanceof Error ? error.message : 'No se ha podido enviar. Vuelve a intentarlo.');

/** El profesional pone horas (y, si quiere, otro precio) o dice que no puede. */
const QuoteAnswerForm: React.FC<{ request: QuoteRequest; onDone: () => void | Promise<void> }> = ({ request, onDone }) => {
  const { isTeam } = useProviderMode();
  const [setup, setSetup] = useState<QuoteAnswerSetup | null>(null);
  const [loadError, setLoadError] = useState('');
  const [draft, setDraft] = useState<Draft>(() => readDraft(request.id));
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState<QuoteRejectReason | ''>('');
  const [reasonText, setReasonText] = useState('');

  const load = useCallback(async () => {
    setLoadError('');
    try { setSetup(await prepareQuoteAnswer(request.id)); } catch (failure) { setLoadError(errorText(failure)); }
  }, [request.id]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { writeDraft(request.id, draft); }, [request.id, draft]);

  const patch = (key: 'hours' | 'prices', serviceId: string, value: string | null) => setDraft((current) => {
    const next = { ...current[key] };
    if (value === null) delete next[serviceId]; else next[serviceId] = value;
    return { ...current, [key]: next };
  });

  // El mismo cálculo que hace el servidor, que es quien manda.
  const { frozen, answers, computed } = useMemo(() => {
    const parts: Parameters<typeof buildFrozenQuote>[0] = [];
    const list: Array<{ serviceId: string; hours: number; price?: number }> = [];
    const auto: Record<string, number> = {};
    let complete = Boolean(setup) && !setup?.instantMissing;
    request.items.forEach((item) => {
      if (item.mode === 'instant') {
        const part = setup?.instant?.items.find((candidate) => candidate.serviceId === item.serviceId);
        if (part) parts.push({ ...part, serviceName: item.serviceName, mode: 'instant' }); else complete = false;
        return;
      }
      const config = setup?.rates.find((rate) => rate.serviceId === item.serviceId)?.config;
      const hours = Number(draft.hours[item.serviceId]);
      if (!config || !isQuoteHoursValid(hours)) { complete = false; return; }
      const build = (customPrice: number | null) => buildQuotedItem({
        serviceId: item.serviceId, serviceName: item.serviceName, hours, config, wasteRemoval: item.wasteRemoval, requiresLicense: request.requiresLicense, customPrice,
      });
      auto[item.serviceId] = build(null).totalPrice;
      const typed = draft.prices[item.serviceId];
      const price = typed === undefined ? null : parseDecimalText(typed);
      if (typed !== undefined && !(price !== null && price >= 1 && price <= QUOTE_PRICE_MAX)) { complete = false; return; }
      parts.push({ ...build(price), serviceName: item.serviceName, mode: 'quote' });
      list.push({ serviceId: item.serviceId, hours, ...(price === null ? {} : { price }) });
    });
    return { frozen: complete && parts.length > 0 ? buildFrozenQuote(parts) : null, answers: list, computed: auto };
  }, [setup, request, draft]);

  const send = async () => {
    if (!frozen) return;
    setSending(true);
    setError('');
    try {
      await answerQuoteRequest({ requestId: request.id, answers, expectedTotal: frozen.totalPrice, message: draft.message.trim() });
      writeDraft(request.id, null);
      await onDone();
    } catch (failure) {
      setError(errorText(failure));
      // Si han cambiado las tarifas, se vuelve a calcular con las de ahora.
      void load();
    } finally {
      setSending(false);
    }
  };
  const reject = async () => {
    if (!reason) return;
    setSending(true);
    setError('');
    try {
      await rejectQuoteRequest(request.id, reason, reasonText);
      writeDraft(request.id, null);
      setRejecting(false);
      await onDone();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setSending(false);
    }
  };

  const ratesLink = isTeam ? '/empresa/configuracion?tab=services' : '/dashboard?tab=services';
  const quoteItems = request.items.filter((item) => item.mode === 'quote');
  const missingRate = setup?.rates.find((rate) => !rate.config);

  return (
    <>
      {loadError && (
        <div role="alert" className={card}>
          <p className="text-sm text-gray-800">{loadError}</p>
          <button type="button" onClick={() => void load()} className="mt-2 min-h-[44px] font-semibold text-green-800 underline">Reintentar</button>
        </div>
      )}
      {!setup && !loadError && <div aria-busy="true" aria-label="Cargando tus tarifas" className="mb-4 h-48 animate-pulse rounded-2xl bg-gray-200" />}
      {setup && (missingRate || setup.instantMissing) && (
        <div className="mb-4 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm leading-6 text-amber-900">
          <p>{missingRate ? `Para contestar te falta poner tu precio por hora de «${missingRate.serviceName}».` : 'Con tus tarifas de ahora no sale el precio de los otros servicios que pide el cliente. Revísalas.'}</p>
          <Link to={ratesLink} className="mt-1 inline-flex min-h-[44px] items-center font-semibold underline">Ir a mis servicios</Link>
        </div>
      )}
      {setup && !missingRate && !setup.instantMissing && (
        <section aria-labelledby="answer-title" className={card}>
          <h2 id="answer-title" className="text-base font-semibold text-gray-900">Tu presupuesto</h2>
          {quoteItems.map((item) => {
            const config = setup.rates.find((rate) => rate.serviceId === item.serviceId)!.config!;
            const raw = draft.hours[item.serviceId] ?? '';
            const hours = Number(raw) || 0;
            const typed = draft.prices[item.serviceId];
            const inputId = `hours-${item.serviceId}`;
            return (
              <div key={item.serviceId} className="mt-3 border-t border-gray-100 pt-3 first-of-type:border-0 first-of-type:pt-0">
                <label htmlFor={inputId} className="block text-sm font-medium text-gray-800">
                  {request.items.length > 1 ? `${item.serviceName}: horas de trabajo` : 'Horas de trabajo'}
                </label>
                <p id={`${inputId}-help`} className="text-sm text-gray-600">
                  {isTeam ? 'Las horas de todos juntos: si van dos personas 3 horas, pon 6.' : 'Es el tiempo que se reserva en tu agenda.'}
                </p>
                <div className="mt-2 flex items-center gap-2">
                  <button type="button" aria-label="Una hora menos" disabled={hours <= 1} onClick={() => patch('hours', item.serviceId, String(hours - 1))} className={stepButton}><Minus aria-hidden="true" className="h-5 w-5" /></button>
                  <input
                    id={inputId}
                    inputMode="numeric"
                    autoComplete="off"
                    aria-describedby={`${inputId}-help`}
                    value={raw}
                    onChange={(event) => patch('hours', item.serviceId, event.target.value.replace(/\D/g, '').replace(/^0+/, '').slice(0, 3))}
                    className={`${field} h-12 text-center text-lg font-semibold`}
                  />
                  <button type="button" aria-label="Una hora más" disabled={hours >= QUOTE_HOURS_MAX} onClick={() => patch('hours', item.serviceId, String(hours + 1))} className={stepButton}><Plus aria-hidden="true" className="h-5 w-5" /></button>
                </div>
                {hours > QUOTE_HOURS_MAX && <p role="alert" className="mt-1 text-sm text-red-700">Como mucho, {QUOTE_HOURS_MAX} horas.</p>}
                <p className="mt-2 text-sm text-gray-600">
                  Tu tarifa: {formatEuro(config.hourly_rate)} la hora{item.wasteRemoval ? ` y ${config.waste_percent ?? 0} % por llevarte los restos` : ''}.
                </p>
                {typed === undefined ? (
                  computed[item.serviceId] !== undefined && (
                    <button type="button" onClick={() => patch('prices', item.serviceId, String(computed[item.serviceId]).replace('.', ','))} className="inline-flex min-h-[44px] items-center text-sm font-semibold text-green-800 underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500 [touch-action:manipulation]">
                      Poner otro precio
                    </button>
                  )
                ) : (
                  <div className="mt-3">
                    <label htmlFor={`price-${item.serviceId}`} className="block text-sm font-medium text-gray-800">Precio total (€, IVA incluido)</label>
                    <input id={`price-${item.serviceId}`} inputMode="decimal" autoComplete="off" value={typed} onChange={(event) => patch('prices', item.serviceId, sanitizeDecimalTyping(event.target.value))} className={`${field} mt-1 h-12`} />
                    <button type="button" onClick={() => patch('prices', item.serviceId, null)} className="inline-flex min-h-[44px] items-center text-sm font-semibold text-green-800 underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500 [touch-action:manipulation]">
                      Usar mi tarifa{computed[item.serviceId] !== undefined ? ` (${formatEuro(computed[item.serviceId])})` : ''}
                    </button>
                  </div>
                )}
              </div>
            );
          })}
          <label htmlFor="answer-message" className="mt-3 block text-sm font-medium text-gray-800">Mensaje para el cliente <span className="font-normal text-gray-500">(opcional)</span></label>
          <textarea id="answer-message" rows={3} maxLength={1000} value={draft.message} onChange={(event) => setDraft((current) => ({ ...current, message: event.target.value }))} placeholder="Por ejemplo: qué incluye el precio" className={`${field} mt-1 py-2.5`} />
          {frozen && <div className="mt-4 rounded-xl bg-gray-50 p-3"><QuoteBreakdown quote={frozen} totalLabel="Cobrarás" /></div>}
        </section>
      )}

      {error && !rejecting && <p role="alert" className="mb-3 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      <div className="mb-4 space-y-3">
        {setup && !missingRate && !setup.instantMissing && (
          <>
            <button
              type="button"
              disabled={!frozen || sending}
              onClick={() => void send()}
              className="inline-flex min-h-[52px] w-full items-center justify-center gap-2 rounded-2xl bg-emerald-700 px-5 text-base font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500 focus-visible:ring-offset-2 [touch-action:manipulation]"
            >
              {sending && !rejecting && <Loader2 aria-hidden="true" className="h-5 w-5 animate-spin motion-reduce:animate-none" />}
              {frozen ? `Enviar presupuesto de ${formatEuro(frozen.totalPrice)}` : 'Pon las horas para enviarlo'}
            </button>
            <p className="text-center text-sm leading-6 text-gray-600">El cliente tendrá 7 días para reservarlo. Si reserva, el trabajo queda confirmado en un hueco libre de tu agenda.</p>
          </>
        )}
        <button
          type="button"
          disabled={sending}
          onClick={() => { setError(''); setRejecting(true); }}
          className="inline-flex min-h-[48px] w-full items-center justify-center rounded-2xl border border-gray-300 bg-white px-5 text-sm font-semibold text-gray-800 hover:bg-gray-50 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500 focus-visible:ring-offset-2 [touch-action:manipulation]"
        >
          No puedo hacerlo
        </button>
      </div>

      <BottomSheet open={rejecting} onClose={() => setRejecting(false)} title="¿Por qué no puedes?" description="Se lo diremos al cliente para que se lo pida a otro profesional.">
        <fieldset>
          <legend className="sr-only">Motivo</legend>
          {QUOTE_REJECT_REASONS.map((value) => (
            <label key={value} className="flex min-h-[48px] cursor-pointer items-center gap-3 text-base text-gray-800">
              <input type="radio" name="reject-reason" checked={reason === value} onChange={() => setReason(value)} className="h-5 w-5 accent-green-700" />
              {QUOTE_REJECT_REASON_OPTION[value]}
            </label>
          ))}
        </fieldset>
        <label htmlFor="reject-text" className="mt-2 block text-sm font-medium text-gray-800">Explícaselo {reason === 'other' ? '' : <span className="font-normal text-gray-500">(opcional)</span>}</label>
        <textarea id="reject-text" rows={2} maxLength={500} value={reasonText} onChange={(event) => setReasonText(event.target.value)} className={`${field} mt-1 py-2.5`} />
        {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
        <button
          type="button"
          disabled={!reason || sending || (reason === 'other' && !reasonText.trim())}
          onClick={() => void reject()}
          className="mt-4 min-h-[52px] w-full rounded-2xl bg-red-700 px-5 text-base font-semibold text-white hover:bg-red-800 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 focus-visible:ring-offset-2 [touch-action:manipulation]"
        >
          {sending ? 'Enviando…' : 'Rechazar la solicitud'}
        </button>
      </BottomSheet>
    </>
  );
};

export default QuoteAnswerForm;
