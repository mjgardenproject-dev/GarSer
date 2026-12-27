import React, { useState } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import { AlertTriangle, Check, Clock, Loader2, MessageCircle, Navigation, Phone, Users } from 'lucide-react';
import { format } from 'date-fns';
import { es } from 'date-fns/locale';
import toast from 'react-hot-toast';
import AppHeader from '../../components/common/AppHeader';
import PhotoGallery from '../../components/common/PhotoGallery';
import { useConfirmDialog } from '../../components/common/ConfirmDialog';
import ChatWindow from '../../components/chat/ChatWindow';
import AssignWorkerControl from '../../components/empresa/AssignWorkerControl';
import BookingWorkerLine from '../../components/empresa/BookingWorkerLine';
import JobSheet from '../../components/empresa/planner/JobSheet';
import OnSitePriceChange from '../../components/gardener/OnSitePriceChange';
import ServiceDetailCard from '../../components/gardener/ServiceDetailCard';
import WorkFacts from '../../components/gardener/WorkFacts';
import { workTitle, workWhen } from '../../components/gardener/WorkCards';
import { useBookingWorkers } from '../../hooks/useBookingWorkers';
import type { CompanySchedule, ScheduleJob } from '../../hooks/useCompanySchedule';
import { INCIDENT_KIND_LABELS, useGardenerJobs, type GardenerJob } from '../../hooks/useGardenerJobs';
import { useGoBack } from '../../hooks/useGoBack';
import { useProviderMode } from '../../hooks/useProviderMode';
import { supabase } from '../../lib/supabase';
import { formatEuro, gardenerAmountNote, getBookingAmounts } from '../../shared/bookingAmounts';
import { getBookingStatusLabel, getBookingStatusTone, isClosedWithoutService } from '../../shared/bookingStatus';
import { markGardenerFinished, respondToIncident } from '../../utils/bookingIncidentService';
import { cancelBooking, canMarkGardenerFinished, getBookingServiceStart } from '../../utils/bookingLifecycleService';
import { clientNotes } from '../../utils/clientNotes';
import { teamShape } from '../../utils/jobShape';
import { onSiteState } from '../../utils/onSitePriceChange';

// Un trabajo aceptado (/trabajos/:id, 2026-12-27): contacto, lo que hay que hacer y todo lo que se puede hacer con
// él. Reúne lo que estaba repartido entre «Mis Reservas» y la lista del panel (única con «Cancelar reserva»).

const contactClass = 'inline-flex min-h-16 flex-col items-center justify-center gap-1 rounded-xl border border-gray-300 bg-white px-2 text-center text-sm font-semibold text-gray-800 hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600';

/** Lo que reclama el cliente y la versión del profesional, que cuenta antes de que GarSer decida. */
const IncidentSection: React.FC<{ incident: NonNullable<GardenerJob['incident']>; onAnswered: () => Promise<void> }> = ({ incident, onAnswered }) => {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const send = async () => {
    if (text.trim().length < 10) {
      toast.error('Explica un poco más tu versión (al menos 10 caracteres).');
      return;
    }
    setSending(true);
    try {
      await respondToIncident(incident.id, text.trim());
      toast.success('Hemos enviado tu versión. La tendremos en cuenta al revisarla.');
      await onAnswered();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'No se pudo enviar tu versión.');
    } finally {
      setSending(false);
    }
  };
  return (
    <section className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-base text-amber-900">
      <h2 className="flex items-start gap-2 font-bold"><AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" /> {INCIDENT_KIND_LABELS[incident.kind] || 'El cliente ha reportado un problema'}</h2>
      <p className="mt-1 whitespace-pre-line break-words">{incident.description}</p>
      <p className="mt-2 text-sm">Lo revisa el equipo de GarSer. Mientras tanto, esta reserva no se cierra ni se cobra sola; te avisaremos de lo que se decida.</p>
      {incident.gardener_response ? (
        <p className="mt-3 whitespace-pre-line break-words rounded-lg bg-white p-3 text-gray-800"><span className="font-semibold">Tu versión:</span> {incident.gardener_response}</p>
      ) : (
        <div className="mt-3">
          <label htmlFor="incident-response" className="block text-sm font-semibold">Danos tu versión antes de que lo revisemos</label>
          <textarea
            id="incident-response"
            value={text}
            onChange={(event) => setText(event.target.value.slice(0, 2000))}
            rows={3}
            placeholder="Cuéntanos qué pasó, con el detalle que puedas."
            className="mt-1 w-full rounded-lg border border-amber-300 bg-white p-2.5 text-base text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
          />
          <button type="button" onClick={() => void send()} disabled={sending} className="mt-2 min-h-12 w-full rounded-xl bg-amber-800 px-4 text-base font-bold text-white hover:bg-amber-900 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 focus-visible:ring-offset-2">
            {sending ? 'Enviando…' : 'Enviar mi versión'}
          </button>
        </div>
      )}
    </section>
  );
};

const JobPageContent: React.FC<{ id: string }> = ({ id }) => {
  const goBack = useGoBack('/bookings');
  const { jobs, loading, loadFailed, refresh, userId } = useGardenerJobs(id);
  const { isTeam } = useProviderMode();
  const [workersVersion, setWorkersVersion] = useState(0);
  const workers = useBookingWorkers(jobs, { enabled: isTeam, myId: userId, version: workersVersion });
  const { openConfirm, confirmDialog } = useConfirmDialog();
  const [chatOpen, setChatOpen] = useState(false);
  const [sheet, setSheet] = useState<{ job: ScheduleJob; members: CompanySchedule['members'] } | null>(null);
  const [sheetLoading, setSheetLoading] = useState(false);
  const job = jobs.find((row) => row.id === id);

  if (!job) {
    return (
      <>
        <AppHeader title="Trabajo" onBack={goBack} />
        {loading ? (
          <Loader2 className="mx-auto mt-16 h-8 w-8 animate-spin text-emerald-700" aria-label="Cargando" />
        ) : (
          <div role="alert" className="mt-6 rounded-2xl border border-gray-200 bg-white p-4 text-base text-gray-800">
            <p>{loadFailed ? 'No hemos podido cargar el trabajo. Comprueba tu conexión.' : 'No encontramos este trabajo en tu cuenta.'}</p>
            {loadFailed && <button type="button" onClick={() => void refresh()} className="mt-2 min-h-11 font-semibold underline">Reintentar</button>}
          </div>
        )}
      </>
    );
  }
  if (job.status === 'pending') return <Navigate to={`/solicitudes/${id}`} replace />;

  const amounts = getBookingAmounts(job);
  const confirmed = job.status === 'confirmed';
  const closed = isClosedWithoutService(job.status);
  const shape = teamShape(job);
  const notes = clientNotes(job.notes) || job.service_input?.clientNote || '';
  const arrival = onSiteState(job);
  const phone = job.client_profile?.phone;
  const start = getBookingServiceStart(job);

  const askFinish = () => openConfirm({
    title: '¿Has terminado el trabajo?',
    message: 'Avisamos al cliente para que lo confirme. La reserva se cerrará cuando lo confirme o pasadas 24 h.',
    confirmLabel: 'Sí, he terminado',
    cancelLabel: 'Todavía no',
    onConfirm: async () => {
      try {
        const result = await markGardenerFinished(job.id);
        toast.success(result.idempotent ? 'Ya habías avisado de que terminaste.' : 'Avisado. El cliente tiene que confirmar para cerrar la reserva.');
        await refresh();
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'No se pudo avisar. Inténtalo de nuevo.');
      }
    },
  });

  // Cancelar una reserva YA ACEPTADA tiene consecuencias (se devuelve el dinero al cliente y se registra una
  // valoración de 1★). Se avisa ANTES: una sanción que aparece por sorpresa es injusta.
  const askCancel = () => openConfirm({
    title: 'Vas a cancelar una reserva aceptada',
    message:
      // Sin gastos de gestión (lanzamiento) no hay nada que devolver al cliente.
      (amounts.feeIsKnown ? '· Se devolverán al cliente los gastos de gestión.\n' : '')
      + '· Se registrará una valoración de 1 estrella a nombre de GarSer con la observación "Servicio no completado".',
    confirmLabel: 'Sí, cancelar',
    cancelLabel: 'No, mantenerla',
    tone: 'danger',
    onConfirm: async () => {
      try {
        const result = await cancelBooking(job.id);
        // La reserva queda cancelada, pero si el dinero no se movió no se oculta.
        if (result.moneyStatus === 'failed') toast.error('Reserva cancelada, pero la devolución no se ha completado. Lo estamos revisando.');
        else toast.success('Reserva cancelada. Se ha avisado al cliente.');
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'No se pudo cancelar la reserva.');
      }
      await refresh();
    },
  });

  // Equipo: la misma hoja de la agenda (repartir horas, cambiar a alguien o proponer otra fecha).
  const openSheet = async () => {
    setSheetLoading(true);
    const { data, error } = await supabase.rpc('company_schedule', { p_from: job.date, p_to: job.date });
    setSheetLoading(false);
    const schedule = data as unknown as CompanySchedule | null;
    const found = schedule?.jobs.find((row) => row.booking_id === job.id);
    if (error || !schedule || !found) {
      toast.error('No hemos podido cargar el reparto. Inténtalo de nuevo.');
      return;
    }
    setSheet({ job: found, members: schedule.members });
  };

  return (
    <div className="flex min-h-[calc(100dvh-var(--app-navbar-h,0px))] flex-col">
      <AppHeader title={workTitle(job)} onBack={goBack} />
      <main className="mx-auto w-full max-w-xl flex-1 space-y-5 px-1 py-4">
        <section>
          <p className="text-xl font-bold leading-snug text-gray-900">{workWhen(job)}</p>
          <p className="mt-0.5 break-words text-base text-gray-700">{[job.client_profile?.full_name, job.client_address].filter(Boolean).join(' · ')}</p>
          {!confirmed && (
            <span className={`mt-2 inline-block rounded-full px-3 py-1 text-sm font-semibold ${getBookingStatusTone(job.status)}`}>{getBookingStatusLabel(job.status, 'gardener')}</span>
          )}
        </section>

        {/* También en revisión: el chat sigue siendo el sitio para aclarar lo que ha pasado. */}
        {(confirmed || job.status === 'disputed') && (
          <div className={`grid gap-2 ${phone ? 'grid-cols-3' : 'grid-cols-2'}`}>
            <a href={`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(job.client_address || '')}`} target="_blank" rel="noreferrer" className={contactClass}>
              <Navigation className="h-5 w-5 text-emerald-700" aria-hidden="true" /> Cómo llegar
            </a>
            {phone && <a href={`tel:${phone}`} className={contactClass}><Phone className="h-5 w-5 text-emerald-700" aria-hidden="true" /> Llamar</a>}
            <button type="button" onClick={() => setChatOpen(true)} className={contactClass}><MessageCircle className="h-5 w-5 text-emerald-700" aria-hidden="true" /> Chat</button>
          </div>
        )}

        {job.incident && <IncidentSection incident={job.incident} onAnswered={refresh} />}

        {confirmed && <OnSitePriceChange booking={job} clientPaidFee={amounts.feeIsKnown} onChanged={() => void refresh()} />}

        <WorkFacts rows={[
          [closed ? 'Precio' : 'Cobrarás', formatEuro(amounts.gardenerReceives)],
          ['Trabajo', shape.labour ? `${shape.labour} h en total` : null],
          ['Plan', (job as { maintenance_plan_id?: string | null }).maintenance_plan_id ? 'Visita de un plan de mantenimiento' : null],
        ]} />
        {!closed && <p className="!mt-2 text-sm text-gray-600">{gardenerAmountNote(amounts)}</p>}

        {isTeam && (
          <section>
            {confirmed && shape.labour == null
              ? <AssignWorkerControl bookingId={job.id} worker={workers[job.id]} onChanged={() => setWorkersVersion((v) => v + 1)} />
              : <BookingWorkerLine worker={workers[job.id]} />}
            {confirmed && (
              <button type="button" onClick={() => void openSheet()} disabled={sheetLoading} className="mt-3 inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl border border-gray-300 bg-white px-4 text-base font-semibold text-gray-800 hover:bg-gray-50 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600">
                {sheetLoading ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" /> : <Users className="h-5 w-5" aria-hidden="true" />} Repartir horas o cambiar la fecha
              </button>
            )}
          </section>
        )}

        <ServiceDetailCard durationHours={job.duration_hours} dataInputMode={job.data_input_mode} serviceInput={job.service_input} />
        {notes && <p className="whitespace-pre-wrap break-words rounded-xl bg-gray-100 p-3 text-base text-gray-700"><span className="font-semibold text-gray-900">Notas del cliente:</span> {notes}</p>}
        {job.media_urls && job.media_urls.length > 0 && <PhotoGallery urls={job.media_urls} label="Fotos del cliente" />}

        {/* Sin acuerdo al llegar, la salida es la de OnSitePriceChange, sin penalización. */}
        {confirmed && arrival !== 'waiting' && arrival !== 'no_agreement' && (
          <button type="button" onClick={askCancel} className="min-h-12 w-full rounded-xl text-base font-semibold text-red-700 hover:bg-red-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500">
            Cancelar reserva
          </button>
        )}
      </main>

      {/* Con una propuesta sin responder no toca dar el trabajo por hecho. */}
      {confirmed && arrival !== 'waiting' && (
        <footer className="sticky bottom-0 z-20 -mx-3 border-t border-gray-200 bg-white px-4 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-3 sm:mx-0">
          <div className="mx-auto max-w-xl">
            {job.gardener_finished_at ? (
              <p className="flex min-h-12 items-center justify-center gap-2 text-base font-semibold text-amber-800"><Clock className="h-5 w-5 shrink-0" aria-hidden="true" /> Terminado: falta que el cliente lo confirme</p>
            ) : canMarkGardenerFinished(job) ? (
              <button type="button" onClick={askFinish} className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-emerald-700 px-4 text-base font-bold text-white hover:bg-emerald-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2">
                <Check className="h-5 w-5" aria-hidden="true" /> He terminado
              </button>
            ) : (
              <p className="text-center text-sm text-gray-600">
                «He terminado» aparecerá aquí cuando empiece el trabajo{start ? `: ${format(start, "d 'de' MMMM 'a las' HH:mm", { locale: es })}` : ''}.
              </p>
            )}
          </div>
        </footer>
      )}

      {sheet && (
        <JobSheet job={sheet.job} members={sheet.members} onClose={() => setSheet(null)} onSaved={() => { setSheet(null); setWorkersVersion((v) => v + 1); void refresh(); }} />
      )}
      {chatOpen && (
        <ChatWindow bookingId={job.id} isOpen onClose={() => setChatOpen(false)} otherUserName={job.client_profile?.full_name || 'Cliente'} />
      )}
      {confirmDialog}
    </div>
  );
};

/** Una pantalla nueva por reserva: al ir de una a otra no se arrastran los datos de la anterior. */
const JobPage: React.FC = () => {
  const { id = '' } = useParams();
  return <JobPageContent key={id} id={id} />;
};

export default JobPage;
