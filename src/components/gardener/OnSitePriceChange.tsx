import React, { useEffect, useId, useRef, useState } from 'react';
import { format, parseISO } from 'date-fns';
import { Loader2, Ruler } from 'lucide-react';
import toast from 'react-hot-toast';
import { supabase } from '../../lib/supabase';
import { formatEuro } from '../../shared/bookingAmounts';
import { useConfirmDialog } from '../common/ConfirmDialog';
import { cancelBooking } from '../../utils/bookingLifecycleService';
import { proposeBookingPriceChange } from '../../utils/bookingPriceChangeService';
import { isWithinArrivalWindow, onSiteState, type OnSiteBooking } from '../../utils/onSitePriceChange';

interface Props {
  booking: OnSiteBooking & {
    id: string;
    total_price?: number | null;
    labour_hours?: number | null;
    proposed_total_price?: number | null;
    proposed_duration_hours?: number | null;
  };
  /** El cliente pagó gastos de gestión: si el profesional se marcha, se le devuelven. */
  clientPaidFee: boolean;
  onChanged: () => void;
  className?: string;
}

/**
 * Al llegar, el trabajo no es como se reservó: el profesional propone otro precio, otras horas o las dos
 * cosas; si el cliente no lo acepta, puede marcharse sin penalización. Fuera de ese momento no pinta nada.
 */
const OnSitePriceChange: React.FC<Props> = ({ booking, clientPaidFee, onChanged, className = '' }) => {
  const fieldId = useId();
  const [now, setNow] = useState(() => Date.now());
  const [open, setOpen] = useState(false);
  const [price, setPrice] = useState('');
  const [duration, setDuration] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const { openConfirm, confirmDialog } = useConfirmDialog();
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;

  const state = onSiteState(booking, now);
  const confirmed = booking.status === 'confirmed';

  // El momento de llegar y la caducidad pasan con la pantalla abierta.
  useEffect(() => {
    if (!confirmed) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [confirmed]);

  // Está en la puerta esperando: la respuesta del cliente tiene que aparecer sola.
  useEffect(() => {
    if (state !== 'waiting') return undefined;
    const channel = supabase
      .channel(`on_site_price_${booking.id}`)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'bookings', filter: `id=eq.${booking.id}` },
        () => onChangedRef.current())
      .subscribe();
    return () => { void supabase.removeChannel(channel); };
  }, [state, booking.id]);

  if (state === 'closed') return null;

  const canChangeDuration = booking.labour_hours == null;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const priceTyped = price.trim() !== '';
    const durationTyped = canChangeDuration && duration.trim() !== '';
    if (!priceTyped && !durationTyped) {
      toast.error('Escribe un nuevo precio, una nueva duración o las dos cosas.');
      return;
    }
    const value = priceTyped ? Number(price) : Number(booking.total_price);
    if (!(value > 0)) {
      toast.error('Escribe un precio válido.');
      return;
    }
    const hours = durationTyped ? Number(duration) : undefined;
    if (hours !== undefined && (!Number.isInteger(hours) || hours < 1 || hours > 12)) {
      toast.error('La duración debe ser un número entero de horas, entre 1 y 12.');
      return;
    }
    if (!reason.trim()) {
      toast.error('Explica al cliente qué es distinto de lo que reservó.');
      return;
    }
    setBusy(true);
    try {
      await proposeBookingPriceChange({
        bookingId: booking.id,
        proposedTotalPrice: value,
        proposedDurationHours: hours,
        reason: reason.trim(),
        operationId: crypto.randomUUID(),
      });
      toast.success('Propuesta enviada. Avisa al cliente para que la mire en su móvil.');
      setOpen(false);
      setPrice('');
      setDuration('');
      setReason('');
      onChanged();
    } catch (error) {
      toast.error((error as { message?: string })?.message || 'No se ha podido enviar la propuesta.');
    } finally {
      setBusy(false);
    }
  };

  const leave = () => openConfirm({
    title: '¿No vas a hacer este trabajo?',
    message:
      '· La reserva se cancela y no recibes ninguna penalización.\n'
      + (clientPaidFee ? '· Al cliente se le devuelven los gastos de gestión.\n' : '')
      + '· Avisamos al cliente.',
    confirmLabel: 'Sí, cancelar sin penalización',
    cancelLabel: 'Volver',
    tone: 'danger',
    onConfirm: async () => {
      try {
        const result = await cancelBooking(booking.id);
        if (result.moneyStatus === 'failed') {
          toast.error('Reserva cancelada, pero la devolución no se ha completado. Lo estamos revisando.');
        } else {
          toast.success('Reserva cancelada sin penalización.');
        }
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'No se pudo cancelar la reserva.');
      }
      onChanged();
    },
  });

  const inputClass = 'mt-1 w-full min-w-0 rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-base font-normal text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600';

  if (state === 'waiting') {
    return (
      <div role="status" className={`rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 ${className}`}>
        <p className="font-semibold">Esperando a que el cliente responda</p>
        <p className="mt-1">
          Le has propuesto {formatEuro(booking.proposed_total_price)}
          {booking.proposed_duration_hours != null && booking.proposed_duration_hours !== booking.duration_hours
            ? ` y ${booking.proposed_duration_hours} h de trabajo` : ''}.
          {booking.proposed_price_expires_at
            ? ` Tiene hasta las ${format(parseISO(booking.proposed_price_expires_at), 'HH:mm')}.` : ''}
        </p>
        <p className="mt-1">Lo ve en «Mis reservas» y en el chat. No empieces hasta que lo acepte.</p>
      </div>
    );
  }

  const showForm = open && isWithinArrivalWindow(booking, now);

  return (
    <div className={className}>
      {state === 'no_agreement' && (
        <div className="mb-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          <p className="font-semibold">
            {booking.price_change_status === 'rejected' ? 'El cliente no ha aceptado el cambio' : 'El cliente no ha respondido a tiempo'}
          </p>
          <p className="mt-1">
            Puedes hacer el trabajo por el precio inicial ({formatEuro(booking.total_price)}), proponer otro cambio o marcharte sin penalización.
          </p>
          <button
            type="button"
            onClick={leave}
            className="mt-3 min-h-[44px] w-full rounded-lg border border-red-200 bg-white px-4 py-2.5 text-sm font-semibold text-red-700 hover:bg-red-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
          >
            No hacer el trabajo
          </button>
        </div>
      )}

      {!showForm && isWithinArrivalWindow(booking, now) && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border border-gray-300 bg-white px-4 py-2.5 text-sm font-semibold text-gray-800 hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
        >
          <Ruler className="h-4 w-4 shrink-0" aria-hidden="true" />
          {state === 'no_agreement' ? 'Proponer otro cambio' : 'El trabajo no es como se reservó'}
        </button>
      )}

      {showForm && (
        <form onSubmit={(event) => void submit(event)} noValidate className="rounded-lg border border-gray-200 bg-gray-50 p-3">
          <p className="text-sm font-semibold text-gray-900">Cambiar precio o duración</p>
          <p className="mt-1 text-sm text-gray-600">Se lo proponemos al cliente. Si no lo acepta, puedes marcharte sin penalización.</p>
          <div className={`mt-3 grid gap-3 ${canChangeDuration ? 'grid-cols-2' : 'grid-cols-1'}`}>
            <label htmlFor={`${fieldId}-price`} className="block text-sm font-medium text-gray-800">
              Precio (€)
              <input id={`${fieldId}-price`} type="number" min="0" step="0.01" inputMode="decimal" value={price}
                onChange={(e) => setPrice(e.target.value)} className={inputClass} />
              <span className="mt-1 block text-xs font-normal text-gray-600">Ahora: {formatEuro(booking.total_price)}</span>
            </label>
            {canChangeDuration && (
              <label htmlFor={`${fieldId}-hours`} className="block text-sm font-medium text-gray-800">
                Horas en total
                <input id={`${fieldId}-hours`} type="number" min="1" max="12" step="1" inputMode="numeric" value={duration}
                  onChange={(e) => setDuration(e.target.value)} className={inputClass} />
                <span className="mt-1 block text-xs font-normal text-gray-600">Ahora: {booking.duration_hours} h</span>
              </label>
            )}
          </div>
          <label htmlFor={`${fieldId}-reason`} className="mt-3 block text-sm font-medium text-gray-800">
            ¿Qué es distinto? <span className="font-normal text-gray-600">(lo verá el cliente)</span>
            <textarea id={`${fieldId}-reason`} rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)}
              placeholder="Por ejemplo: el seto mide 30 m, no 15" className={inputClass} />
          </label>
          <div className="mt-3 flex flex-col gap-2 sm:flex-row-reverse">
            <button type="submit" disabled={busy}
              className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600">
              {busy && <Loader2 className="h-4 w-4 animate-spin" />} Enviar al cliente
            </button>
            <button type="button" disabled={busy} onClick={() => setOpen(false)}
              className="min-h-[44px] flex-1 rounded-lg border border-gray-300 bg-white px-4 py-2.5 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-60">
              Cerrar
            </button>
          </div>
        </form>
      )}
      {confirmDialog}
    </div>
  );
};

export default OnSitePriceChange;
