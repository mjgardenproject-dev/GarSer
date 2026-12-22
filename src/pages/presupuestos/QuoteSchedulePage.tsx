import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Loader2 } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import type { BookingData } from '../../contexts/BookingContext';
import { formatEuro } from '../../shared/bookingAmounts';
import { buildAuthoritativeQuoteSnapshot } from '../../shared/bookingAuthoritativeSnapshot';
import type { BookingQuoteSlotSelection } from '../../shared/bookingQuoteCore';
import { quoteServiceNames } from '../../components/quotes/quoteText';
import { createAuthoritativeQuote, fetchProviderMonthDays, fetchProviderValidHours, type ProviderMonthDay } from '../../utils/bookingAuthorityService';
import { clearBookingResumeStorage, readCanonicalBookingResume, writeBookingResume } from '../../utils/bookingResumeStorage';
import { describeJobShape } from '../../utils/jobShape';
import { fetchQuoteRequest, type QuoteRequest } from '../../utils/quoteRequestService';
import QuoteStepLayout, { QuotePrimaryButton } from '../reserva/presupuesto/QuoteStepLayout';

const iso = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const addMonths = (date: Date, count: number) => new Date(date.getFullYear(), date.getMonth() + count, 1);
const thisMonth = () => addMonths(new Date(), 0);
const MONTHS_AHEAD = 3;
const monthName = new Intl.DateTimeFormat('es-ES', { month: 'long', year: 'numeric' });
const longDay = new Intl.DateTimeFormat('es-ES', { weekday: 'long', day: 'numeric', month: 'long' });
const clock = (hour: number) => `${String(hour).padStart(2, '0')}:00`;
const message = (error: unknown) => (error instanceof Error ? error.message : 'No se ha podido cargar. Vuelve a intentarlo.');
const monthButton = 'flex h-11 w-11 items-center justify-center rounded-xl border border-gray-300 bg-white text-gray-700 hover:bg-gray-50 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500 [touch-action:manipulation]';

/** Elegir día y hora de un presupuesto respondido. El pago se hace después, en la pantalla de siempre. */
const QuoteSchedulePage: React.FC = () => {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const [request, setRequest] = useState<QuoteRequest | null>(null);
  const [error, setError] = useState('');
  const [month, setMonth] = useState(thisMonth);
  const [days, setDays] = useState<ProviderMonthDay[] | null>(null);
  const [date, setDate] = useState('');
  const [hours, setHours] = useState<{ list: number[]; plans: Record<number, BookingQuoteSlotSelection> } | null>(null);
  const [hour, setHour] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  // Solo al entrar se salta a donde haya hueco; si el cliente cambia de mes, manda él.
  const autoAdvance = useRef(true);
  const hoursRef = useRef<HTMLDivElement>(null);
  // En un móvil pequeño las horas quedan debajo del calendario: al tocar un día se baja hasta ellas.
  const pickDay = (day: string) => {
    setDate(day);
    const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    window.setTimeout(() => hoursRef.current?.scrollIntoView?.({ block: 'end', behavior: calm ? 'auto' : 'smooth' }), 350);
  };

  useEffect(() => {
    let live = true;
    fetchQuoteRequest(id).then((found) => {
      if (!live) return;
      if (!found || found.viewer !== 'client' || found.status !== 'quoted') navigate(`/presupuestos/${id}`, { replace: true });
      else setRequest(found);
    }).catch((failure) => { if (live) setError(message(failure)); });
    return () => { live = false; };
  }, [id, navigate]);

  // Al volver desde el pago se quita ese borrador (todo está guardado en el presupuesto): si se quedara,
  // «Reservar» traería siempre aquí. Una reserva normal a medias no se toca.
  useEffect(() => {
    if (!user) return;
    const draft = readCanonicalBookingResume<{ bookingData?: Partial<BookingData> }>({ userId: user.id, flow: 'wizard' });
    if (draft?.payload?.bookingData?.quoteRequestId) clearBookingResumeStorage({ userId: user.id, flow: 'wizard' });
  }, [user]);

  // Al servidor solo se le dice qué presupuesto es: profesional, servicios y horas los pone él.
  const call = useMemo(() => (request ? {
    bookingData: { quoteRequestId: id, serviceIds: request.items.map((item) => item.serviceId) } as BookingData,
    serviceId: request.items[0].serviceId,
    providerId: request.providerId,
  } : null), [request, id]);

  const [reload, setReload] = useState(0);
  const retry = useCallback(() => { setError(''); setReload((value) => value + 1); }, []);

  useEffect(() => {
    if (!call) return undefined;
    let live = true;
    setDays(null);
    setDate('');
    fetchProviderMonthDays({ ...call, monthDate: iso(month) }).then((response) => {
      if (!live) return;
      const first = response.days.find((day) => !day.disabled);
      if (!first && autoAdvance.current && month < addMonths(thisMonth(), MONTHS_AHEAD)) {
        setMonth((current) => addMonths(current, 1));
        return;
      }
      autoAdvance.current = false;
      setDays(response.days);
      setDate(first?.date || '');
    }).catch((failure) => { if (live) setError(message(failure)); });
    return () => { live = false; };
  }, [call, month, reload]);

  useEffect(() => {
    if (!call || !date) { setHours(null); return undefined; }
    let live = true;
    setHours(null);
    setHour(null);
    fetchProviderValidHours({ ...call, date }).then((response) => {
      if (live) setHours({ list: response.validHours, plans: response.slotPlans });
    }).catch((failure) => { if (live) setError(message(failure)); });
    return () => { live = false; };
  }, [call, date, reload]);

  const confirm = async () => {
    if (!call || !request || !user || hour === null) return;
    setSaving(true);
    setSaveError('');
    try {
      const signed = await createAuthoritativeQuote({ ...call, selectedDate: date, startTime: clock(hour) });
      const snapshot = buildAuthoritativeQuoteSnapshot(signed);
      const slot = snapshot?.availability.selectedSlot;
      if (!snapshot || !slot || !signed.quoteId) throw new Error('No se ha podido preparar la reserva. Vuelve a intentarlo.');
      const bookingData: Partial<BookingData> = {
        address: request.address || '',
        serviceIds: request.items.map((item) => item.serviceId),
        providerId: request.providerId,
        quoteId: signed.quoteId,
        authoritativeQuoteSnapshot: snapshot,
        preferredDate: slot.date,
        timeSlot: `${slot.startTime.slice(0, 5)} - ${slot.endTime.slice(0, 5)}`,
        quoteRequestId: id,
      };
      clearBookingResumeStorage({ userId: user.id, flow: 'wizard', includeAnonFallback: true });
      writeBookingResume('draft', 'wizard', { bookingData, currentStep: 4 }, { userId: user.id });
      navigate('/reservar');
    } catch (failure) {
      setSaveError(message(failure));
      setSaving(false);
      // El hueco pudo ocuparse mientras elegía: se vuelven a pedir.
      setReload((value) => value + 1);
    }
  };

  const blanks = (new Date(month.getFullYear(), month.getMonth(), 1).getDay() || 7) - 1;
  const cells = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const changeMonth = (count: number) => { autoAdvance.current = false; setMonth((current) => addMonths(current, count)); };
  const plan = hour !== null ? hours?.plans[hour] : undefined;
  const shape = plan ? describeJobShape(plan) : null;

  return (
    <QuoteStepLayout
      title="Elige día y hora"
      onBack={() => navigate(`/presupuestos/${id}`)}
      backLabel="Volver al presupuesto"
      footer={request ? (
        <>
          {saveError && <p role="alert" className="mb-2 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{saveError}</p>}
          <QuotePrimaryButton onClick={() => void confirm()} disabled={hour === null || saving}>
            <span className="inline-flex items-center gap-2">
              {saving && <Loader2 aria-hidden="true" className="h-5 w-5 animate-spin motion-reduce:animate-none" />}
              {hour === null ? 'Elige una hora' : 'Continuar'}
            </span>
          </QuotePrimaryButton>
        </>
      ) : undefined}
    >
      {request?.quote && (
        <div className="mb-4 flex items-center justify-between gap-3 rounded-2xl border border-gray-200 bg-white p-4">
          <div className="min-w-0">
            <p className="font-semibold text-gray-900">{quoteServiceNames(request)}</p>
            <p className="text-sm text-gray-600">Con {request.providerName} · {request.quote.estimatedHours} h de trabajo</p>
          </div>
          <p className="shrink-0 font-bold tabular-nums text-gray-900">{formatEuro(request.quote.totalPrice)}</p>
        </div>
      )}
      {error ? (
        <div role="alert" className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          <p>{error}</p>
          <button type="button" onClick={retry} className="mt-3 min-h-[44px] rounded-xl border border-red-300 bg-white px-4 font-medium">Reintentar</button>
        </div>
      ) : (
        <section aria-labelledby="quote-month" className="rounded-2xl border border-gray-200 bg-white p-4">
          <div className="flex items-center justify-between">
            <h2 id="quote-month" aria-live="polite" className="font-semibold text-gray-900 first-letter:uppercase">{monthName.format(month)}</h2>
            <div className="flex gap-2">
              <button type="button" aria-label="Mes anterior" disabled={month <= thisMonth()} onClick={() => changeMonth(-1)} className={monthButton}><ChevronLeft aria-hidden="true" className="h-5 w-5" /></button>
              <button type="button" aria-label="Mes siguiente" onClick={() => changeMonth(1)} className={monthButton}><ChevronRight aria-hidden="true" className="h-5 w-5" /></button>
            </div>
          </div>
          <div aria-hidden="true" className="mt-3 grid grid-cols-7 text-center text-xs text-gray-600">{['L', 'M', 'X', 'J', 'V', 'S', 'D'].map((name) => <span key={name}>{name}</span>)}</div>
          <div aria-busy={!days} className="mt-1 grid grid-cols-7 justify-items-center gap-y-1">
            {Array.from({ length: blanks }, (_, index) => <span key={`blank-${index}`} />)}
            {!days
              ? Array.from({ length: cells }, (_, index) => <span key={index} className="h-11 w-11 scale-90 animate-pulse rounded-full bg-gray-200" />)
              : days.map((day) => (
                <button
                  key={day.date}
                  type="button"
                  disabled={day.disabled}
                  aria-pressed={day.date === date}
                  aria-label={longDay.format(new Date(`${day.date}T12:00:00`))}
                  onClick={() => pickDay(day.date)}
                  className={`flex h-11 w-11 items-center justify-center rounded-full text-base tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500 [touch-action:manipulation] ${day.disabled ? 'cursor-not-allowed text-gray-300' : day.date === date ? 'bg-emerald-700 font-semibold text-white' : 'font-semibold text-gray-900 hover:bg-green-50'}`}
                >
                  {day.day}
                </button>
              ))}
          </div>
          {days && !date && <p className="mt-3 text-sm leading-6 text-gray-700">Este mes no le quedan huecos para un trabajo así. Prueba con otro mes.</p>}
          {date && (
            <div ref={hoursRef} className="mt-4 scroll-mb-32 border-t border-gray-100 pt-4">
              <h3 className="text-sm font-semibold text-gray-900 first-letter:uppercase">{longDay.format(new Date(`${date}T12:00:00`))}: ¿a qué hora empieza?</h3>
              <div aria-busy={!hours} className="mt-2 grid min-h-[44px] grid-cols-4 gap-2">
                {!hours
                  ? Array.from({ length: 4 }, (_, index) => <span key={index} className="h-11 animate-pulse rounded-xl bg-gray-200" />)
                  : hours.list.map((value) => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={value === hour}
                      onClick={() => setHour(value)}
                      className={`h-11 rounded-xl border text-sm font-semibold tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500 [touch-action:manipulation] ${value === hour ? 'border-emerald-700 bg-emerald-700 text-white' : 'border-gray-300 bg-white text-gray-900 hover:bg-green-50'}`}
                    >
                      {clock(value)}
                    </button>
                  ))}
              </div>
              {hours?.list.length === 0 && <p className="text-sm text-gray-700">Este día ya no tiene huecos. Elige otro.</p>}
              {shape && (
                <p aria-live="polite" className="mt-3 rounded-xl bg-green-50 px-3 py-2 text-sm text-green-900">
                  {shape.when}{[shape.team, shape.labour].filter(Boolean).map((text) => ` · ${text}`).join('')}
                </p>
              )}
            </div>
          )}
        </section>
      )}
    </QuoteStepLayout>
  );
};

export default QuoteSchedulePage;
