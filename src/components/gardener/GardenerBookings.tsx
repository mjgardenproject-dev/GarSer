import React, { useEffect, useState } from 'react';
import { useRefreshOnReturn } from '../../hooks/useRefreshOnReturn';
import RefreshButton from '../common/RefreshButton';
import { Calendar, Clock, MapPin, MessageCircle, Check, ChevronDown, Phone, Navigation, Loader2, MessageSquareQuote, AlertTriangle } from 'lucide-react';
import AppHeader from '../common/AppHeader';
import { createPortal } from 'react-dom';
import { useAuth } from '../../contexts/AuthContext';
import { supabase } from '../../lib/supabase';
import { format, parseISO } from 'date-fns';
import { es } from 'date-fns/locale';
import toast from 'react-hot-toast';
import { Booking } from '../../types';
import { useNavigate } from 'react-router-dom';
import ChatWindow from '../chat/ChatWindow';
import { fetchBookingMediaMap } from '../../utils/bookingMediaService';
import { markGardenerFinished, respondToIncident } from '../../utils/bookingIncidentService';
import { canMarkGardenerFinished, getBookingServiceStart } from '../../utils/bookingLifecycleService';
import { fetchBookingServiceDetails, type BookingServiceInput } from '../../utils/bookingServiceDetails';
import ServiceDetailCard from './ServiceDetailCard';
import OnSitePriceChange from './OnSitePriceChange';
import { onSiteState } from '../../utils/onSitePriceChange';
import { getBookingAmounts } from '../../shared/bookingAmounts';
import PhotoGallery from '../common/PhotoGallery';
import { GardenerBookingAmount } from '../booking/BookingAmounts';
import { fetchProfileNames } from '../../utils/profileNames';
import { getBookingStatusLabel, getBookingStatusTone } from '../../shared/bookingStatus';
import { useProviderMode } from '../../hooks/useProviderMode';
import { useBookingWorkers } from '../../hooks/useBookingWorkers';
import AssignWorkerControl from '../empresa/AssignWorkerControl';
import BookingWorkerLine from '../empresa/BookingWorkerLine';
import { formatDateRange } from '../../utils/jobShape';
import MaintenancePlansSection from '../maintenance/MaintenancePlansSection';
import { fetchMyMaintenancePlans, FREQUENCY_LABEL, type MaintenancePlan } from '../../utils/maintenancePlans';
import { BOOKING_ITEMS_SELECT, bookingServiceLabel } from '../../utils/bookingServiceLabel';

// GarSer Empresas (F7): último día y horas de trabajo de un trabajo de equipo o de varios días.
const teamShape = (row: object) => {
  const r = row as { end_date?: string | null; labour_hours?: number | null };
  return { endDate: r.end_date || null, labour: r.labour_hours ?? null };
};

interface GardenerBookingIncident {
  id: string;
  kind: string;
  description: string;
  status: string;
  gardener_response: string | null;
}

interface GardenerBookingItem extends Booking {
  services?: { name: string } | null;
  client_profile?: { id: string; full_name: string | null; phone: string | null } | null;
  media_urls?: string[];
  service_input?: BookingServiceInput | null;
  data_input_mode?: string | null;
  /** Incidencia abierta (o resuelta reciente) sobre esta reserva, si la hay. */
  incident?: GardenerBookingIncident | null;
}

const INCIDENT_KIND_LABELS: Record<string, string> = {
  gardener_no_show: 'El cliente dice que no acudiste',
  service_not_done: 'El cliente dice que no hiciste el trabajo',
  service_incomplete: 'El cliente dice que el trabajo quedó incompleto',
  billing: 'El cliente ha reportado un problema con el cobro',
  behaviour: 'El cliente ha reportado un problema de trato',
  other: 'El cliente ha reportado un problema',
};

const GardenerBookings: React.FC = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [bookings, setBookings] = useState<GardenerBookingItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedChat, setSelectedChat] = useState<{ bookingId: string; clientName: string } | null>(null);
  const [statusFilter, setStatusFilter] = useState<'all' | 'confirmed' | 'completed'>('all');
  // Confirmación antes de completar: en móvil un toque accidental era irreversible
  const [confirmCompleteId, setConfirmCompleteId] = useState<string | null>(null);
  const [completing, setCompleting] = useState(false);
  // Alegación del jardinero sobre una incidencia: ve de qué se le acusa y puede dar su
  // versión antes de que el administrador decida. Sin esto, un profesional se lleva una
  // penalización y un reembolso en su contra sin saber por qué.
  const [incidentDrafts, setIncidentDrafts] = useState<Record<string, string>>({});
  const [respondingId, setRespondingId] = useState<string | null>(null);
  // GarSer Empresas (F4): una cuenta de empresa ve también quién de su equipo va a cada trabajo.
  // Con equipo (modo equipo) cada trabajo puede tener varias personas: se pide quién trabaja en cada uno.
  const { isTeam } = useProviderMode();
  const [workersVersion, setWorkersVersion] = useState(0);
  const workers = useBookingWorkers(bookings, { enabled: isTeam, myId: user?.id, version: workersVersion });

  // F9: planes de mantenimiento de los que salen visitas para este profesional.
  const [plans, setPlans] = useState<MaintenancePlan[]>([]);
  const loadPlans = () => {
    void fetchMyMaintenancePlans()
      .then((rows) => setPlans(rows.filter((plan) => plan.role === 'provider')))
      .catch(() => setPlans([]));
  };

  useEffect(() => {
    if (user) {
      fetchBookings();
      loadPlans();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  const fetchBookings = async () => {
    try {
      const { data: bookingsData, error: bookingsError } = await supabase
        .from('bookings')
        .select(`*, services(name), ${BOOKING_ITEMS_SELECT}`)
        .eq('gardener_id', user?.id)
        // 'disputed' incluido: es donde vive la incidencia que el jardinero tiene que poder
        // ver y responder. Sin esto la reserva desaparecía de esta pantalla en cuanto el
        // cliente abría una incidencia bloqueante.
        .in('status', ['confirmed', 'completed', 'disputed'])
        .order('date', { ascending: true });

      if (bookingsError) throw bookingsError;

      if (bookingsData && bookingsData.length > 0) {
        const clientIds = [...new Set(bookingsData.map((b: any) => b.client_id))];
        // Ver la nota de fetchProfileNames: la consulta por `id` no resolvia ningun nombre.
        const profilesMap = await fetchProfileNames(clientIds);

        const bookingsWithProfiles = bookingsData.map((b: any) => ({
          ...b,
          client_profile: profilesMap[b.client_id] || null
        }));

        const mediaMap = await fetchBookingMediaMap(
          bookingsWithProfiles.map((b: any) => b.id),
          Object.fromEntries(bookingsWithProfiles.map((b: any) => [b.id, b.notes])),
          {
            statusByBooking: Object.fromEntries(bookingsWithProfiles.map((b: any) => [b.id, b.status])),
          }
        );

        const bookingIds = bookingsWithProfiles.map((b: any) => b.id);
        const { data: incidentRows } = await supabase
          .from('booking_incidents')
          .select('id, booking_id, kind, description, status, gardener_response')
          .in('booking_id', bookingIds)
          .in('status', ['open', 'in_review'])
          .order('created_at', { ascending: false });
        const incidentByBooking = new Map<string, GardenerBookingIncident>();
        (incidentRows || []).forEach((row: any) => {
          if (!incidentByBooking.has(row.booking_id)) incidentByBooking.set(row.booking_id, row);
        });

        const enriched: GardenerBookingItem[] = await Promise.all(
          bookingsWithProfiles.map(async (booking: any) => {
            let service_input: BookingServiceInput | null = null;
            try {
              service_input = await fetchBookingServiceDetails(booking.id);
            } catch {
              service_input = null;
            }
            return {
              ...booking,
              media_urls: mediaMap[booking.id] || [],
              service_input,
              incident: incidentByBooking.get(booking.id) || null,
            };
          })
        );
        setBookings(enriched);
      } else {
        setBookings([]);
      }
    } catch (error) {
      console.error('Error fetching gardener bookings:', error);
      toast.error('No se pudieron cargar tus reservas');
    } finally {
      setLoading(false);
    }
  };

  /**
   * "He terminado" (antes "completar"): ya NO cierra la reserva ni la cobra. Solo avisa al
   * cliente, que es quien confirma -o el reloj a las 24h si no dice nada-.
   */
  const finishBooking = async (bookingId: string) => {
    setCompleting(true);
    try {
      const result = await markGardenerFinished(bookingId);
      toast.success(
        result.idempotent
          ? 'Ya habías avisado de que terminaste este servicio.'
          : 'Avisado. El cliente tiene que confirmar para cerrar la reserva.',
      );
      setConfirmCompleteId(null);
      await fetchBookings();
    } catch (e) {
      console.error('Error avisando de que el servicio terminó:', e);
      toast.error(e instanceof Error ? e.message : 'No se pudo avisar. Inténtalo de nuevo.');
    } finally {
      setCompleting(false);
    }
  };

  const submitIncidentResponse = async (incidentId: string) => {
    const text = (incidentDrafts[incidentId] || '').trim();
    if (text.length < 10) {
      toast.error('Explica un poco más tu versión (al menos 10 caracteres).');
      return;
    }
    setRespondingId(incidentId);
    try {
      await respondToIncident(incidentId, text);
      toast.success('Hemos enviado tu versión. La tendremos en cuenta al revisarla.');
      await fetchBookings();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'No se pudo enviar tu versión.');
    } finally {
      setRespondingId(null);
    }
  };

  const openChat = (bookingId: string, clientName: string) => {
    setSelectedChat({ bookingId, clientName });
  };

  // R-03: botón «Actualizar» y recarga al volver a la app (fetchBookings no enseña el
  // indicador de carga al repetir, así que la lista no parpadea).
  const refreshAll = async () => {
    loadPlans();
    await fetchBookings();
  };
  useRefreshOnReturn(refreshAll, { enabled: !!user });

  const mapsUrl = (address: string) =>
    `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(address)}`;



  return (
    <>
      <AppHeader
        title="Mis Reservas"
        onBack={() => navigate('/dashboard')}
        rightSlot={
          <div className="flex items-center gap-2">
          <RefreshButton onRefresh={refreshAll} />
          <div className="relative">
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as any)}
              aria-label="Filtrar por estado"
              className="appearance-none border border-gray-300 rounded-md pl-3 pr-8 py-2 text-base sm:text-sm bg-white focus:outline-none focus:ring-2 focus:ring-green-500 focus:border-transparent cursor-pointer"
            >
              <option value="all">Todos</option>
              <option value="confirmed">Confirmada</option>
              <option value="completed">Completada</option>
            </select>
            <div className="pointer-events-none absolute inset-y-0 right-0 flex items-center px-2 text-gray-500">
              <ChevronDown className="h-4 w-4" />
            </div>
          </div>
          </div>
        }
      />

      <div className="max-w-full sm:max-w-3xl md:max-w-4xl mx-auto px-4 py-4 sm:p-6">
        {plans.some((plan) => plan.status === 'active') && (
          <div className="mb-6">
            <MaintenancePlansSection plans={plans} onChanged={loadPlans} />
          </div>
        )}
        {loading ? (
          <div className="flex items-center justify-center py-12">
            <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-green-600"></div>
            <span className="ml-3 text-gray-600">Cargando reservas...</span>
          </div>
        ) : bookings.length === 0 ? (
          <div className="bg-white rounded-2xl shadow-xl p-8 text-center">
            <Calendar className="w-16 h-16 text-gray-400 mx-auto mb-4" />
            <p className="text-gray-600 text-lg">No tienes reservas aceptadas aún</p>
            <p className="text-gray-500">Las reservas confirmadas aparecerán aquí</p>
          </div>
        ) : (
          <div className="space-y-4 sm:space-y-6">
            {(statusFilter === 'all' ? bookings : bookings.filter(b => b.status === statusFilter)).map((booking) => (
              <div key={booking.id} className="bg-white border border-gray-200 rounded-xl p-4 sm:p-6 shadow-sm hover:shadow-lg transition-shadow">
                <div className="flex items-center justify-between gap-2 mb-4">
                  <div className="min-w-0">
                    <h3 className="text-lg font-semibold text-gray-900 line-clamp-2 break-words">{bookingServiceLabel(booking as never) || booking.services?.name}</h3>
                    {/* F9: visita de un plan de mantenimiento. */}
                    {(booking as { maintenance_plan_id?: string | null }).maintenance_plan_id && (() => {
                      const plan = plans.find((p) => p.id === (booking as { maintenance_plan_id?: string | null }).maintenance_plan_id);
                      return (
                        <span className="mt-0.5 inline-block rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-800">
                          Plan de mantenimiento{plan ? ` · ${FREQUENCY_LABEL[plan.frequency].toLowerCase()}` : ''}
                        </span>
                      );
                    })()}
                    <p className="text-gray-600 truncate">Cliente: {booking.client_profile?.full_name}</p>
                  </div>
                  <span className={`shrink-0 px-3 py-1 rounded-full text-sm font-medium ${getBookingStatusTone(booking.status)}`}>
                    {getBookingStatusLabel(booking.status, 'gardener')}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2 mb-4 text-sm">
                  <div className="flex items-center text-gray-600">
                    <Calendar className="w-4 h-4 mr-2 shrink-0" />
                    {teamShape(booking).endDate
                      ? formatDateRange(booking.date, String(teamShape(booking).endDate))
                      : format(parseISO(booking.date), 'EEEE, d MMMM yyyy', { locale: es })}
                  </div>
                  <div className="flex items-center text-gray-600">
                    <Clock className="w-4 h-4 mr-2 shrink-0" />
                    {booking.start_time} ({booking.duration_hours}h{teamShape(booking).labour ? ` · ${teamShape(booking).labour} h de trabajo` : ''})
                    <GardenerBookingAmount booking={booking} className="ml-auto" />
                  </div>
                  <div className="flex items-start text-gray-600 sm:col-span-2">
                    <MapPin className="w-4 h-4 mr-2 mt-0.5 shrink-0" />
                    <span className="break-words">{booking.client_address}</span>
                  </div>
                </div>
                {booking.status === 'confirmed' ? (
                  <AssignWorkerControl bookingId={booking.id} worker={workers[booking.id]} team={teamShape(booking).labour != null} onChanged={() => setWorkersVersion((v) => v + 1)} />
                ) : (
                  <BookingWorkerLine worker={workers[booking.id]} />
                )}

                {/* Acciones de contacto y navegación: lo primero que necesita el jardinero en el móvil.
                    También en disputa: el chat sigue siendo el sitio para aclarar lo que ha pasado. */}
                {(booking.status === 'confirmed' || booking.status === 'disputed') && (
                  <div className="flex flex-wrap gap-2 mb-4">
                    {booking.client_profile?.phone && (
                      <a
                        href={`tel:${booking.client_profile.phone}`}
                        className="flex-1 min-w-[130px] inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-lg border border-gray-300 text-gray-700 text-sm font-medium hover:bg-gray-50 transition-colors"
                      >
                        <Phone className="w-4 h-4" />
                        Llamar
                      </a>
                    )}
                    <a
                      href={mapsUrl(booking.client_address)}
                      target="_blank"
                      rel="noreferrer"
                      className="flex-1 min-w-[130px] inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-lg border border-gray-300 text-gray-700 text-sm font-medium hover:bg-gray-50 transition-colors"
                    >
                      <Navigation className="w-4 h-4" />
                      Cómo llegar
                    </a>
                    <button
                      onClick={() => openChat(booking.id, booking.client_profile?.full_name || 'Cliente')}
                      className="flex-1 min-w-[130px] inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-lg bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 transition-colors"
                    >
                      <MessageCircle className="w-4 h-4" />
                      Chat
                    </button>
                  </div>
                )}

                {booking.incident && (
                  <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-4">
                    <p className="flex items-center gap-1.5 text-sm font-semibold text-amber-900">
                      <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                      {INCIDENT_KIND_LABELS[booking.incident.kind] || 'El cliente ha reportado un problema'}
                    </p>
                    <p className="mt-1 text-sm text-amber-800 break-words whitespace-pre-line">
                      {booking.incident.description}
                    </p>
                    {/* QA-192: qué supone para él mientras se revisa. */}
                    <p className="mt-2 text-xs text-amber-900">
                      Lo revisa el equipo de GarSer. Mientras tanto, esta reserva no se cierra ni se cobra sola; te avisaremos de lo que se decida.
                    </p>

                    {booking.incident.gardener_response ? (
                      <div className="mt-3 rounded-lg bg-white/70 p-3">
                        <p className="flex items-center gap-1.5 text-xs font-semibold text-gray-600">
                          <MessageSquareQuote className="w-3.5 h-3.5" aria-hidden="true" />
                          Tu versión
                        </p>
                        <p className="mt-1 text-sm text-gray-700 whitespace-pre-line break-words">
                          {booking.incident.gardener_response}
                        </p>
                      </div>
                    ) : (
                      <div className="mt-3">
                        <label htmlFor={`incident-response-${booking.incident.id}`} className="block text-xs font-medium text-amber-900 mb-1.5">
                          Danos tu versión antes de que lo revisemos
                        </label>
                        <textarea
                          id={`incident-response-${booking.incident.id}`}
                          value={incidentDrafts[booking.incident.id] || ''}
                          onChange={(event) =>
                            setIncidentDrafts((prev) => ({ ...prev, [booking.incident!.id]: event.target.value.slice(0, 2000) }))
                          }
                          rows={3}
                          placeholder="Cuéntanos qué pasó de verdad, con el detalle que puedas."
                          className="w-full p-2.5 border border-amber-300 rounded-lg text-base sm:text-sm bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
                        />
                        <button
                          type="button"
                          onClick={() => void submitIncidentResponse(booking.incident!.id)}
                          disabled={respondingId === booking.incident.id}
                          className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-2 text-sm font-semibold text-white hover:bg-amber-700 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
                        >
                          {respondingId === booking.incident.id ? 'Enviando…' : 'Enviar mi versión'}
                        </button>
                      </div>
                    )}
                  </div>
                )}

                <ServiceDetailCard
                  className="mb-4"
                  durationHours={booking.duration_hours}
                  dataInputMode={booking.data_input_mode}
                  serviceInput={booking.service_input}
                />

                {booking.service_input?.clientNote && (
                  <p className="mb-4 whitespace-pre-line break-words rounded-lg bg-gray-50 px-3 py-2 text-sm leading-6 text-gray-700">«{booking.service_input.clientNote}»</p>
                )}

                {booking.status === 'confirmed' && (
                  <OnSitePriceChange
                    booking={booking}
                    clientPaidFee={getBookingAmounts(booking).feeIsKnown}
                    onChanged={() => void fetchBookings()}
                    className="mb-4"
                  />
                )}

                {booking.media_urls && booking.media_urls.length > 0 && (
                  <div className="mb-4">
                    <PhotoGallery urls={booking.media_urls} label="Fotos de la reserva" />
                  </div>
                )}

                {/* Con una propuesta sin responder no toca dar el trabajo por hecho. */}
                {booking.status === 'confirmed' && onSiteState(booking) !== 'waiting' && (
                  <div className="flex justify-end">
                    {booking.gardener_finished_at ? (
                      <span className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-amber-700 bg-amber-50 border border-amber-200 rounded-lg">
                        <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                        Terminado · esperando confirmación del cliente
                      </span>
                    ) : canMarkGardenerFinished(booking) ? (
                      <button
                        onClick={() => setConfirmCompleteId(booking.id)}
                        className="flex items-center px-4 py-2.5 bg-emerald-700 text-white rounded-lg hover:bg-emerald-800 transition-colors text-sm font-medium"
                      >
                        <Check className="w-4 h-4 mr-2" />
                        He terminado
                      </button>
                    ) : (
                      <span className="text-xs text-gray-500 self-center">
                        Podrás avisar en cuanto empiece el servicio
                        {getBookingServiceStart(booking)
                          ? ` (${format(getBookingServiceStart(booking) as Date, "d MMM 'a las' HH:mm", { locale: es })})`
                          : ''}
                      </span>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Confirmación antes de avisar de que el trabajo terminó. Ya no dispara limpieza de
          fotos ni cierra la reserva: eso lo decide el cliente, o el reloj a las 24h. */}
      {confirmCompleteId && createPortal(
        <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
          <div className="bg-white w-full max-w-sm rounded-2xl shadow-2xl p-6 text-center">
            <div className="w-12 h-12 bg-green-100 rounded-full flex items-center justify-center mx-auto mb-4">
              <Check className="w-6 h-6 text-green-600" />
            </div>
            <h3 className="text-lg font-bold text-gray-900 mb-2">¿Has terminado el trabajo?</h3>
            <p className="text-sm text-gray-600 mb-6">
              Avisamos al cliente para que lo confirme. La reserva se cerrará cuando él confirme
              o pasadas 24 h.
            </p>
            <div className="flex flex-col gap-3">
              <button
                onClick={() => finishBooking(confirmCompleteId)}
                disabled={completing}
                className="w-full bg-emerald-700 text-white py-3 px-4 rounded-xl font-bold hover:bg-emerald-800 transition-colors disabled:opacity-70 flex items-center justify-center gap-2"
              >
                {completing && <Loader2 className="w-4 h-4 animate-spin" />}
                {completing ? 'Avisando…' : 'Sí, he terminado'}
              </button>
              <button
                onClick={() => setConfirmCompleteId(null)}
                disabled={completing}
                className="w-full bg-gray-100 text-gray-700 py-3 px-4 rounded-xl font-bold hover:bg-gray-200 transition-colors"
              >
                Cancelar
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {selectedChat && (
        <ChatWindow
          bookingId={selectedChat.bookingId}
          isOpen={!!selectedChat}
          onClose={() => setSelectedChat(null)}
          otherUserName={selectedChat.clientName}
        />
      )}
    </>
  );
};

export default GardenerBookings;
