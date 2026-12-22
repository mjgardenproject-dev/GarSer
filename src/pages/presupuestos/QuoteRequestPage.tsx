import React, { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, CheckCircle2 } from 'lucide-react';
import { toast } from 'react-hot-toast';
import ServiceDetailCard from '../../components/booking/ServiceDetailCard';
import PhotoGallery from '../../components/common/PhotoGallery';
import RefreshButton from '../../components/common/RefreshButton';
import { useConfirmDialog } from '../../components/common/ConfirmDialog';
import QuoteAnswerForm from '../../components/quotes/QuoteAnswerForm';
import QuoteBreakdown from '../../components/quotes/QuoteBreakdown';
import { formatMoment, quoteServiceNames, quoteStatusLabel, QUOTE_TONE_CLASS } from '../../components/quotes/quoteText';
import { useAuth } from '../../contexts/AuthContext';
import { useProviderMode } from '../../hooks/useProviderMode';
import { useRefreshOnReturn } from '../../hooks/useRefreshOnReturn';
import { quoteCloseReasonForClient } from '../../shared/quoteModeCore';
import { clearBookingResumeStorage, writeBookingResume } from '../../utils/bookingResumeStorage';
import { closeQuoteRequest, fetchQuoteRequest, signQuotePhotos, type QuoteRequest } from '../../utils/quoteRequestService';

const primary = 'inline-flex min-h-[52px] w-full items-center justify-center rounded-2xl bg-emerald-700 px-5 text-base font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500 focus-visible:ring-offset-2 [touch-action:manipulation]';
const secondary = 'inline-flex min-h-[48px] w-full items-center justify-center rounded-2xl border border-gray-300 bg-white px-5 text-sm font-semibold text-gray-800 hover:bg-gray-50 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500 focus-visible:ring-offset-2 [touch-action:manipulation]';
const card = 'mb-4 rounded-2xl border border-gray-200 bg-white p-4';

const clientStatusText = (request: QuoteRequest): string => {
  const name = request.providerName;
  switch (request.status) {
    case 'sent': return `${name} tiene hasta ${formatMoment(request.respondBy)} para contestarte. Te avisaremos en cuanto lo haga.`;
    case 'quoted': return `Puedes reservarlo hasta ${formatMoment(request.validUntil)}. No te guardamos ningún hueco hasta que elijas el día.`;
    case 'booked': return 'Ya es una reserva: la tienes en «Mis reservas».';
    case 'rejected': return quoteCloseReasonForClient(request.closeReason, request.closeMessage);
    case 'expired': return `${name} no ha contestado en 24 horas. No se te ha cobrado nada.`;
    case 'quote_expired': return 'Han pasado los 7 días que valía este presupuesto. No se te ha cobrado nada.';
    case 'declined': return 'Rechazaste este presupuesto. No se te ha cobrado nada.';
    default: return 'Retiraste esta solicitud. No se te ha cobrado nada.';
  }
};

const providerStatusText = (request: QuoteRequest): string => {
  const name = request.clientName;
  switch (request.status) {
    case 'sent': return `Tienes hasta ${formatMoment(request.respondBy)} para contestar. Después, ${name} podrá pedírselo a otro.`;
    case 'quoted': return `${name} tiene hasta ${formatMoment(request.validUntil)} para reservarlo. Te avisaremos si lo hace.`;
    case 'booked': return `${name} lo ha reservado. La dirección y el teléfono están en la reserva.`;
    case 'rejected': return 'Le dijimos al cliente que no podías hacerlo.';
    case 'expired': return 'No contestaste en 24 horas y la solicitud se cerró.';
    case 'quote_expired': return `${name} no lo reservó en 7 días.`;
    case 'declined': return `${name} ha preferido no seguir adelante.`;
    default: return `${name} retiró la solicitud antes de que contestaras.`;
  }
};

/** Un presupuesto: lo abre el cliente que lo pidió o el profesional al que se lo ha pedido. */
const QuoteRequestPage: React.FC = () => {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const justSent = Boolean((location.state as { justSent?: boolean } | null)?.justSent);
  const { isTeam, isApprovedProfessional } = useProviderMode();
  const { user } = useAuth();
  const { openConfirm, confirmDialog } = useConfirmDialog();
  const [request, setRequest] = useState<QuoteRequest | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'missing' | 'error'>('loading');
  const [photos, setPhotos] = useState<Array<{ url: string; serviceId: string }>>([]);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const found = await fetchQuoteRequest(id);
      setRequest(found);
      setStatus(found ? 'ready' : 'missing');
      if (found) setPhotos(await signQuotePhotos(found.photos || []).catch(() => []));
    } catch {
      setStatus((current) => (current === 'ready' ? current : 'error'));
    }
  }, [id]);
  useEffect(() => { setStatus('loading'); void load(); }, [load]);
  useRefreshOnReturn(load);

  const close = (config: { title: string; message: string; confirmLabel: string; done: string }) => openConfirm({
    title: config.title,
    message: config.message,
    confirmLabel: config.confirmLabel,
    cancelLabel: 'Volver',
    tone: 'danger',
    onConfirm: async () => {
      setBusy(true);
      try {
        await closeQuoteRequest(id);
        toast.success(config.done);
        await load();
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'No se ha podido hacer. Vuelve a intentarlo.');
      } finally {
        setBusy(false);
      }
    },
  });

  const isProvider = request ? request.viewer === 'provider' : isApprovedProfessional;
  const providerRequests = isTeam ? '/empresa/solicitudes' : '/dashboard?tab=requests';
  const shell = (children: React.ReactNode, refresh = false) => (
    <div className="mx-auto max-w-full py-4 sm:max-w-xl">
      <div className="mb-4 flex items-center justify-between gap-3">
        <button type="button" onClick={() => navigate(isProvider ? providerRequests : '/bookings')} className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-gray-200 bg-white px-3 text-sm font-medium text-gray-700 shadow-sm hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500">
          <ArrowLeft aria-hidden="true" className="h-4 w-4" />
          {isProvider ? 'Solicitudes' : 'Mis reservas'}
        </button>
        {refresh && <RefreshButton onRefresh={load} />}
      </div>
      {children}
      {confirmDialog}
    </div>
  );

  if (status === 'loading') return shell(<div aria-busy="true" aria-label="Cargando presupuesto" className="space-y-4">{[140, 180, 120].map((height) => <div key={height} style={{ height }} className="animate-pulse rounded-2xl bg-gray-200" />)}</div>);
  if (status === 'missing') return shell(<p className={card}>No encontramos este presupuesto. Puede que sea de otra cuenta: comprueba que has entrado con la tuya.</p>);
  if (status === 'error' || !request) {
    return shell(
      <div role="alert" className={card}>
        <p className="text-gray-800">No se ha podido cargar el presupuesto.</p>
        <button type="button" className={`${secondary} mt-3`} onClick={() => { setStatus('loading'); void load(); }}>Reintentar</button>
      </div>,
    );
  }

  const label = quoteStatusLabel(request);
  const canResend = ['rejected', 'expired', 'declined', 'quote_expired', 'withdrawn'].includes(request.status) && request.photosAvailable;
  // Si el problema eran las fotos (o ya se han borrado), se pide otra vez con fotos nuevas, también al mismo.
  const canStartAgain = !['sent', 'quoted', 'booked'].includes(request.status) && (request.closeReason === 'photos_unclear' || !request.photosAvailable);
  const startAgain = () => {
    if (!user?.id) return;
    clearBookingResumeStorage({ userId: user.id, flow: 'wizard', includeAnonFallback: true });
    writeBookingResume('draft', 'wizard', {
      bookingData: { address: request.address, addressCoordinates: request.addressCoordinates ?? undefined, serviceIds: request.items.map((item) => item.serviceId) },
      currentStep: request.address && request.addressCoordinates ? 2 : 0,
    }, { userId: user.id });
    navigate('/reservar');
  };
  const several = request.items.length > 1;
  const asked = (
    <section aria-labelledby="quote-request-title" className={card}>
      <h2 id="quote-request-title" className="text-base font-semibold text-gray-900">{request.viewer === 'client' ? 'Lo que has pedido' : `Lo que pide ${request.clientName}`}</h2>
      <ul className="mt-2 space-y-3">
        {request.items.map((item) => (
          <li key={item.serviceId}>
            {item.mode === 'instant' && item.details && (
              <ServiceDetailCard title={item.serviceName} sourceLabel={null} serviceInput={item.details} dataInputMode={item.details.dataInputMode} />
            )}
            {several && !(item.mode === 'instant' && item.details) && <p className="text-sm font-semibold text-gray-800">{item.serviceName}</p>}
            {item.mode === 'quote' && item.wasteRemoval && <p className="text-sm text-gray-600">Con retirada de restos</p>}
            {item.mode === 'quote' && <div className="mt-1"><PhotoGallery urls={photos.filter((photo) => photo.serviceId === item.serviceId).map((photo) => photo.url)} /></div>}
          </li>
        ))}
      </ul>
      {!request.photosAvailable && <p className="mt-2 text-sm text-gray-600">Las fotos ya se han borrado.</p>}
      {request.note && <p className="mt-3 whitespace-pre-line break-words text-sm leading-6 text-gray-700">«{request.note}»</p>}
      {request.address && <p className="mt-3 break-words text-sm text-gray-600">{request.address}</p>}
    </section>
  );

  if (request.viewer !== 'client') {
    const place = [request.areaLabel, request.distanceKm === null ? '' : `a ${request.distanceKm < 1 ? 'menos de 1' : Math.round(request.distanceKm)} km de ti`].filter(Boolean).join(', ');
    return shell(
      <>
        <section className={card}>
          <span className={`inline-block rounded-full px-2.5 py-1 text-xs font-semibold ${QUOTE_TONE_CLASS[label.tone]}`}>{label.text}</span>
          <h1 className="mt-2 text-xl font-bold leading-7 text-gray-900">{quoteServiceNames(request)}</h1>
          <p className="mt-0.5 text-sm text-gray-600">{[request.clientName, place].filter(Boolean).join(' · ')}</p>
          {request.viewer === 'provider' && <p className="mt-3 text-sm leading-6 text-gray-800">{providerStatusText(request)}</p>}
          {request.viewer === 'provider' && request.status === 'booked' && <Link to={isTeam ? '/empresa' : '/bookings'} className={`${primary} mt-4`}>Ver la reserva</Link>}
        </section>
        {asked}
        {request.viewer === 'provider' && request.status === 'sent' && (
          <QuoteAnswerForm request={request} onDone={async () => { await load(); window.scrollTo({ top: 0 }); }} />
        )}
        {request.quote && (
          <section aria-labelledby="quote-price-title" className={card}>
            <h2 id="quote-price-title" className="mb-3 text-base font-semibold text-gray-900">{request.viewer === 'provider' ? 'Tu presupuesto' : `Presupuesto de ${request.providerName}`}</h2>
            <QuoteBreakdown quote={request.quote} totalLabel={request.viewer === 'provider' ? 'Cobrarás' : undefined} />
            {request.providerMessage && <p className="mt-3 whitespace-pre-line break-words rounded-xl bg-gray-50 p-3 text-sm leading-6 text-gray-800">«{request.providerMessage}»</p>}
          </section>
        )}
      </>,
      true,
    );
  }

  return shell(
    <>
      {justSent && request.status === 'sent' && (
        <div role="status" className="mb-4 flex items-start gap-3 rounded-2xl border border-green-200 bg-green-50 p-4 text-green-900">
          <CheckCircle2 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-green-700" />
          <p className="text-sm leading-6"><strong>Solicitud enviada.</strong> No se te ha cobrado nada.</p>
        </div>
      )}
      <section className={card}>
        <span className={`inline-block rounded-full px-2.5 py-1 text-xs font-semibold ${QUOTE_TONE_CLASS[label.tone]}`}>{label.text}</span>
        <h1 className="mt-2 text-xl font-bold leading-7 text-gray-900">{quoteServiceNames(request)}</h1>
        <p className="mt-0.5 text-sm text-gray-600">Con {request.providerName}</p>
        <p className="mt-3 text-sm leading-6 text-gray-800">{clientStatusText(request)}</p>
        {canResend && <Link to={`/presupuestos/${request.id}/otro`} className={`${primary} mt-4`}>Pedírselo a otro profesional</Link>}
        {canStartAgain && <button type="button" onClick={startAgain} className={`${canResend ? secondary : primary} mt-3`}>Pedirlo con fotos nuevas</button>}
        {request.status === 'booked' && <Link to="/bookings" className={`${primary} mt-4`}>Ver mis reservas</Link>}
      </section>

      {request.quote && ['quoted', 'booked', 'quote_expired', 'declined'].includes(request.status) && (
        <section aria-labelledby="quote-price-title" className={card}>
          <h2 id="quote-price-title" className="mb-3 text-base font-semibold text-gray-900">Presupuesto de {request.providerName}</h2>
          <QuoteBreakdown quote={request.quote} />
          {request.providerMessage && <p className="mt-3 whitespace-pre-line break-words rounded-xl bg-gray-50 p-3 text-sm leading-6 text-gray-800">«{request.providerMessage}»</p>}
          {request.status === 'quoted' && (
            <p className="mt-3 text-sm leading-6 text-gray-600">El trabajo se lo pagas a {request.providerName}. Los gastos de gestión de GarSer van aparte: los verás antes de pagar.</p>
          )}
        </section>
      )}

      {request.status === 'quoted' && (
        <div className="mb-4 space-y-3">
          <Link to={`/presupuestos/${request.id}/reservar`} className={primary}>Elegir día y hora</Link>
          <button
            type="button"
            disabled={busy}
            className={secondary}
            onClick={() => close({ title: '¿Rechazar este presupuesto?', message: `Se lo diremos a ${request.providerName}. No se te cobra nada y después podrás pedírselo a otro profesional.`, confirmLabel: 'Sí, rechazar', done: 'Presupuesto rechazado.' })}
          >
            No me encaja
          </button>
        </div>
      )}

      {asked}

      {request.status === 'sent' && (
        <button
          type="button"
          disabled={busy}
          className={secondary}
          onClick={() => close({ title: '¿Retirar la solicitud?', message: `${request.providerName} ya no podrá contestarla. Después podrás mandársela a otro profesional sin volver a subir las fotos.`, confirmLabel: 'Sí, retirarla', done: 'Solicitud retirada.' })}
        >
          Retirar la solicitud
        </button>
      )}
    </>,
    true,
  );
};

export default QuoteRequestPage;
