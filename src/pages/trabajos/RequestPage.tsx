import React, { useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import { Check, ChevronDown, Loader2, X } from 'lucide-react';
import AppHeader from '../../components/common/AppHeader';
import PhotoGallery from '../../components/common/PhotoGallery';
import { useConfirmDialog } from '../../components/common/ConfirmDialog';
import AssignWorkerControl from '../../components/empresa/AssignWorkerControl';
import ServiceDetailCard from '../../components/gardener/ServiceDetailCard';
import WorkFacts from '../../components/gardener/WorkFacts';
import { workTitle, workWhen } from '../../components/gardener/WorkCards';
import { ManualEntryWizard } from '../../components/booking/manual/ManualEntryWizard';
import { useBookingRequests } from '../../hooks/useBookingRequests';
import { useGoBack } from '../../hooks/useGoBack';
import { useProviderMode } from '../../hooks/useProviderMode';
import { formatEuro, gardenerAmountNote, getBookingAmounts } from '../../shared/bookingAmounts';
import { MANUAL_ENTRY_STRINGS } from '../../shared/manualEntry/strings';
import { MANUAL_ENTRY_SURVEYS, resolveManualServiceKey } from '../../shared/manualEntry/manualEntrySchema';
import { isMultiServiceBooking } from '../../utils/bookingServiceLabel';
import { teamShape } from '../../utils/jobShape';
import { requestDeadline } from '../../utils/requestDeadline';
import { clientNotes } from '../../utils/clientNotes';

// Una solicitud de reserva (/solicitudes/:id, 2026-12-27): todo lo que hace falta para decidir, y las tres
// respuestas posibles. No lleva menú inferior: sus botones ocupan ese sitio.

const RequestPageContent: React.FC<{ id: string }> = ({ id }) => {
  const navigate = useNavigate();
  const { isTeam } = useProviderMode();
  const listPath = isTeam ? '/empresa/solicitudes' : '/dashboard?tab=requests';
  const goBack = useGoBack(listPath);
  const { openConfirm, confirmDialog } = useConfirmDialog();
  const {
    requests, loading, loadFailed, responding, priceDrafts, setPriceDrafts, correctionFor, setCorrectionFor,
    correctionLoading, handleCorrectionSubmit, workers, refreshWorkers, refresh, respondToRequest, submitPriceProposal,
  } = useBookingRequests(id);
  const [proposalOpen, setProposalOpen] = useState(false);
  const request = requests.find((row) => row.id === id);

  if (loading && !request) {
    return (
      <>
        <AppHeader title="Solicitud" onBack={goBack} />
        <Loader2 className="mx-auto mt-16 h-8 w-8 animate-spin text-emerald-700" aria-label="Cargando" />
      </>
    );
  }
  if (!request && loadFailed) {
    return (
      <>
        <AppHeader title="Solicitud" onBack={goBack} />
        <div role="alert" className="mt-6 rounded-2xl border border-red-200 bg-red-50 p-4 text-base text-red-800">
          <p>No hemos podido cargar la solicitud. Comprueba tu conexión.</p>
          <button type="button" onClick={() => void refresh()} className="mt-2 min-h-11 font-semibold underline">Reintentar</button>
        </div>
      </>
    );
  }
  // Ya contestada o caducada: su pantalla es la del trabajo, que enseña en qué quedó.
  if (!request) return <Navigate to={`/trabajos/${id}`} replace />;

  const waiting = request.price_change_status === 'pending_client_acceptance';
  const busy = responding === request.id;
  const amounts = getBookingAmounts(request);
  const deadline = requestDeadline(request.created_at);
  const notes = clientNotes(request.notes);
  const draft = priceDrafts[request.id];
  // Con algo escrito y sin enviar, el formulario se enseña abierto: «Aceptar» no deja seguir hasta resolverlo.
  const showProposal = proposalOpen || Boolean(draft?.amount?.trim() || draft?.duration?.trim());

  const accept = async () => {
    if (await respondToRequest(request.id, 'accept')) navigate(`/trabajos/${request.id}`, { replace: true });
  };
  const askReject = () => openConfirm({
    title: '¿Rechazar esta solicitud?',
    message: `Avisaremos a ${request.client_profile?.full_name || 'tu cliente'}. No se puede deshacer.`,
    confirmLabel: 'Sí, rechazar',
    cancelLabel: 'No, dejarla',
    tone: 'danger',
    onConfirm: async () => {
      if (await respondToRequest(request.id, 'reject')) goBack();
    },
  });

  return (
    <div className="flex min-h-[calc(100dvh-var(--app-navbar-h,0px))] flex-col">
      <AppHeader title={workTitle(request)} onBack={goBack} />
      <main className="mx-auto w-full max-w-xl flex-1 space-y-5 px-1 py-4">
        <section>
          <p className="text-3xl font-bold tabular-nums text-gray-900">{formatEuro(amounts.gardenerReceives)}</p>
          <p className="mt-1 text-sm text-gray-600">{gardenerAmountNote(amounts)}</p>
          {waiting ? (
            <p role="status" className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-base text-amber-900">Has propuesto un cambio. Esperando a que el cliente responda.</p>
          ) : deadline && (
            <p className={`mt-2 text-base font-semibold ${deadline.urgent ? 'text-red-700' : 'text-amber-800'}`}>{deadline.text}</p>
          )}
        </section>

        {request.media_urls && request.media_urls.length > 0 && <PhotoGallery urls={request.media_urls} label="Fotos del cliente" />}

        <WorkFacts rows={[
          ['Cuándo', workWhen(request)],
          ['Trabajo', teamShape(request).labour ? `${teamShape(request).labour} h en total` : null],
          ['Cliente', request.client_profile?.full_name],
          ['Dirección', request.client_address],
          ['Plan', request.maintenance_plan_id ? 'Visita de un plan de mantenimiento' : null],
        ]} />

        <AssignWorkerControl bookingId={request.id} worker={workers[request.id]} team={teamShape(request).labour != null} onChanged={refreshWorkers} />

        <ServiceDetailCard
          durationHours={request.duration_hours}
          dataInputMode={request.data_input_mode}
          serviceInput={request.service_input}
          declaredVariables={request.declared_variables}
        />
        {request.data_input_mode === 'manual' && (
          <p className="text-sm text-gray-600"><span className="font-semibold text-gray-800">{MANUAL_ENTRY_STRINGS.gardener.manualBadge}.</span> {MANUAL_ENTRY_STRINGS.gardener.correctionHint}</p>
        )}
        {notes && (
          <p className="whitespace-pre-wrap break-words rounded-xl bg-gray-100 p-3 text-base text-gray-700"><span className="font-semibold text-gray-900">Notas del cliente:</span> {notes}</p>
        )}

        {!waiting && (
          <section className="border-t border-gray-200 pt-1">
            <button
              type="button"
              aria-expanded={showProposal}
              onClick={() => setProposalOpen((open) => !open)}
              className="flex min-h-12 w-full items-center justify-between gap-3 text-left text-base font-semibold text-emerald-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
            >
              Proponer otro precio o duración
              <ChevronDown className={`h-5 w-5 shrink-0 transition-transform ${showProposal ? 'rotate-180' : ''}`} aria-hidden="true" />
            </button>
            {showProposal && (
            <div className="rounded-xl border border-gray-200 bg-white p-3">
              {/* F8: recalcular usa el motor de UN servicio: no en reservas de varios. */}
              {request.data_input_mode === 'manual' && resolveManualServiceKey(request.services?.name) && !isMultiServiceBooking(request as never) && (
                <button
                  type="button"
                  onClick={() => setCorrectionFor(request)}
                  className="mb-2 inline-flex min-h-11 items-center rounded text-left text-base font-semibold text-emerald-800 underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
                >
                  Recalcular con las medidas reales del jardín
                </button>
              )}
              {request.pricing_context?.service_type === 'palm_pruning' && request.pricing_context?.allows_price_change !== true && (
                <p className="text-sm text-amber-800 mb-2">
                  Cambio de precio no permitido: esta reserva de palmeras no está en el último rango abierto de especie.
                </p>
              )}
              {/* H-40: precio y duración juntos y un solo botón. Antes la duración iba debajo
                  de «Proponer», que exigía precio, y «Aceptar» la perdía sin avisar. */}
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <label className="block text-sm font-medium text-gray-800">
                  Nuevo precio del servicio (€)
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    inputMode="decimal"
                    value={priceDrafts[request.id]?.amount || ''}
                    onChange={(e) =>
                      setPriceDrafts((prev) => ({
                        ...prev,
                        [request.id]: { ...(prev[request.id] || { amount: '', reason: '' }), amount: e.target.value }
                      }))
                    }
                    placeholder={`Ahora: ${formatEuro(request.total_price)}`}
                    className="mt-1 w-full min-w-0 px-3 py-2 border border-gray-300 rounded-lg text-base font-normal"
                  />
                </label>
                {/* D5: opcional, solo mueve la hora de FIN — el inicio nunca cambia.
                    F7: no en trabajos de equipo o de varios días (el servidor no lo acepta). */}
                {teamShape(request).labour == null && (
                  <label className="block text-sm font-medium text-gray-800">
                    Nueva duración (horas en total)
                    <input
                      type="number"
                      min="1"
                      max="12"
                      step="1"
                      inputMode="numeric"
                      value={priceDrafts[request.id]?.duration || ''}
                      onChange={(e) =>
                        setPriceDrafts((prev) => ({
                          ...prev,
                          [request.id]: { ...(prev[request.id] || { amount: '', reason: '' }), duration: e.target.value }
                        }))
                      }
                      placeholder={`Ahora: ${request.duration_hours} h`}
                      className="mt-1 w-full min-w-0 px-3 py-2 border border-gray-300 rounded-lg text-base font-normal"
                    />
                  </label>
                )}
              </div>
              <input
                type="text"
                value={priceDrafts[request.id]?.reason || ''}
                onChange={(e) =>
                  setPriceDrafts((prev) => ({
                    ...prev,
                    [request.id]: { ...(prev[request.id] || { amount: '', reason: '' }), reason: e.target.value }
                  }))
                }
                aria-label="Motivo (opcional, lo verá el cliente)"
                placeholder="Motivo (opcional, lo verá el cliente)"
                className="mt-2 w-full min-w-0 px-3 py-2 border border-gray-300 rounded-lg text-base"
              />
              <p className="mt-1 text-sm text-gray-600">
                Puedes cambiar solo el precio, solo la duración o las dos cosas. Si alargas, las horas de más quedan apartadas en la agenda hasta que el cliente responda.
              </p>
              <button
                type="button"
                onClick={() => void submitPriceProposal(request)}
                disabled={priceDrafts[request.id]?.loading || (request.pricing_context?.service_type === 'palm_pruning' && request.pricing_context?.allows_price_change !== true)}
                className="mt-3 min-h-12 w-full rounded-xl bg-emerald-700 px-4 text-base font-bold text-white hover:bg-emerald-800 disabled:opacity-60"
              >
                Enviar propuesta al cliente
              </button>
            </div>
            )}
          </section>
        )}
      </main>

      <footer className="sticky bottom-0 z-20 -mx-3 border-t border-gray-200 bg-white px-4 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-3 sm:mx-0">
        <div className="mx-auto max-w-xl">
          {!waiting && <p className="mb-2 text-sm text-gray-600">Si aceptas y luego cancelas, recibes una valoración de 1 estrella.</p>}
          <div className={`grid gap-2 ${waiting ? 'grid-cols-1' : 'grid-cols-2'}`}>
            <button
              type="button"
              onClick={askReject}
              disabled={busy}
              className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl border border-gray-300 bg-white px-4 text-base font-bold text-gray-800 hover:bg-gray-50 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-500"
            >
              Rechazar
            </button>
            {!waiting && (
              <button
                type="button"
                onClick={() => void accept()}
                disabled={busy}
                className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl bg-emerald-700 px-4 text-base font-bold text-white hover:bg-emerald-800 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2"
              >
                {busy ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" /> : <Check className="h-5 w-5" aria-hidden="true" />}
                {busy ? 'Un momento…' : 'Aceptar'}
              </button>
            )}
          </div>
        </div>
      </footer>

      {correctionFor && (() => {
        const serviceKey = resolveManualServiceKey(correctionFor.services?.name);
        const survey = serviceKey ? MANUAL_ENTRY_SURVEYS[serviceKey] : null;
        if (!survey) return null;
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
            <div className="bg-white rounded-2xl shadow-xl w-full max-w-md max-h-[90vh] overflow-y-auto">
              <div className="flex items-center justify-between p-4 border-b border-gray-100">
                <h3 className="font-semibold text-gray-900">Recalcular medidas reales</h3>
                <button
                  type="button"
                  onClick={() => setCorrectionFor(null)}
                  aria-label="Cerrar"
                  className="p-2 rounded-lg hover:bg-gray-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-400"
                >
                  <X className="w-5 h-5 text-gray-500" />
                </button>
              </div>
              <div className="p-4">
                <p className="text-sm text-gray-500 mb-4">
                  Introduce las medidas reales que has comprobado en el jardín. El precio se recalculará con tu
                  configuración y podrás enviar la propuesta al cliente para que la acepte.
                </p>
                <ManualEntryWizard
                  survey={survey}
                  submitting={correctionLoading}
                  requireConsent={false}
                  showSwitchToPhotos={false}
                  submitLabel="Recalcular precio"
                  // QA-065: arranca con la retirada que declaró el cliente, no con un «sí» que nadie eligió.
                  initialWasteRemoval={correctionFor.declared_variables?.wasteRemoval}
                  onSubmit={(payload) => void handleCorrectionSubmit(correctionFor, payload)}
                />
              </div>
            </div>
          </div>
        );
      })()}
      {confirmDialog}
    </div>
  );
};

/** Una pantalla nueva por reserva: al ir de una a otra no se arrastran los datos de la anterior. */
const RequestPage: React.FC = () => {
  const { id = '' } = useParams();
  return <RequestPageContent key={id} id={id} />;
};

export default RequestPage;
