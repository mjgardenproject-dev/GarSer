import React, { useState, useEffect } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useProviderMode } from '../../hooks/useProviderMode';
import { useBookingWorkers } from '../../hooks/useBookingWorkers';
import AssignWorkerControl from '../empresa/AssignWorkerControl';
import { formatDateRange } from '../../utils/jobShape';
import { receivedAgo } from '../../utils/receivedAgo';
import { useRefreshOnReturn } from '../../hooks/useRefreshOnReturn';
import RefreshButton from '../common/RefreshButton';
import ProviderQuoteRequests from '../quotes/ProviderQuoteRequests';
import { readPriceDrafts, writePriceDrafts } from '../../utils/sessionDrafts';

// GarSer Empresas (F7): último día y horas de trabajo de un trabajo de equipo o de varios días.
const teamShape = (row: object) => {
  const r = row as { end_date?: string | null; labour_hours?: number | null };
  return { endDate: r.end_date || null, labour: r.labour_hours ?? null };
};
import { Calendar, Clock, MapPin, User, Check, X, AlertCircle, ArrowLeft, Loader2 } from 'lucide-react';
import { BookingResponse } from '../../types';
import { supabase } from '../../lib/supabase';
import { format, parseISO } from 'date-fns';
import { es } from 'date-fns/locale';
import { toast } from 'react-hot-toast';
import { fetchBookingMediaMap } from '../../utils/bookingMediaService';
import { proposeBookingPriceChange } from '../../utils/bookingPriceChangeService';
import { fetchDeclaredVariables, recordVariableRevision } from '../../utils/bookingVariableRevisionService';
import { MANUAL_ENTRY_STRINGS } from '../../shared/manualEntry/strings';
import { recalculateBookingCorrection, isBookingAuthorityError } from '../../utils/bookingAuthorityService';
import { ManualEntryWizard, type ManualWizardSubmitPayload } from '../../components/booking/manual/ManualEntryWizard';
import { MANUAL_ENTRY_SURVEYS, resolveManualServiceKey } from '../../shared/manualEntry/manualEntrySchema';
import { buildManualBookingPatch } from '../../pages/reserva/manualEntryBuilders';
import { expireStaleBookingRequests, respondBookingRequest } from '../../utils/bookingRequestService';
import { reportBookingEvent } from '../../utils/bookingTelemetry';
import { fetchBookingServiceDetails, type BookingServiceInput } from '../../utils/bookingServiceDetails';
import ServiceDetailCard from './ServiceDetailCard';
import PhotoGallery from '../common/PhotoGallery';
import { GardenerBookingAmount } from '../booking/BookingAmounts';
import { formatEuro } from '../../shared/bookingAmounts';
import { BOOKING_ITEMS_SELECT, bookingServiceLabel, isMultiServiceBooking } from '../../utils/bookingServiceLabel';

interface BookingRequestWithDetails {
  id: string;
  client_id: string;
  service_id: string;
  date: string;
  start_hour: number;
  duration_hours: number;
  client_address: string;
  notes?: string;
  status: 'pending' | 'confirmed' | 'cancelled' | 'expired' | 'accepted' | 'rejected';
  total_price?: number;
  /** Para «Cobrarás»: si la reserva va sin gastos de gestión, la nota no habla de ellos. */
  management_fee?: number | null;
  management_fee_source?: string | null;
  data_input_mode?: 'photos' | 'manual' | null;
  manual_declaration_id?: string | null;
  price_change_status?: 'none' | 'pending_client_acceptance' | 'accepted' | 'rejected' | 'expired';
  /** GarSer Empresas (F4): la persona apartada es una propuesta (modo «yo elijo quién va»). */
  assignment_pending?: boolean | null;
  pricing_context?: {
    service_type?: string;
    allows_price_change?: boolean;
    palm_groups?: Array<{
      is_terminal_open_range?: boolean;
      quantity?: number;
    }>;
  } | null;
  created_at: string;
  expires_at?: string;
  client_profile?: {
    full_name: string;
    phone: string;
  };
  services?: {
    name: string;
    hourly_rate: number;
  };
  booking_blocks?: Array<{
    start_time: string;
    end_time: string;
  }>;
  media_urls?: string[];
  declared_variables?: { serviceKey?: string; wasteRemoval?: boolean; items?: Array<Record<string, unknown>> } | null;
  service_input?: BookingServiceInput | null;
  existing_response?: BookingResponse;
}

interface BookingRequestsManagerProps {
  onBack?: () => void;
}

const BookingRequestsManager: React.FC<BookingRequestsManagerProps> = ({ onBack }) => {
  const { user } = useAuth();
  const [requests, setRequests] = useState<BookingRequestWithDetails[]>([]);
  const [loading, setLoading] = useState(true);
  // Servicios por presupuesto: van en la misma pantalla, encima de las reservas por aceptar.
  const [quotesToAnswer, setQuotesToAnswer] = useState(0);
  const [quotesToken, setQuotesToken] = useState(0);
  const [responding, setResponding] = useState<string | null>(null);
  const [priceDrafts, setPriceDrafts] = useState<Record<string, { amount: string; reason: string; duration?: string; loading?: boolean }>>({});
  // R-06: el borrador sobrevive si la sesión se cierra desde fuera mientras se escribe.
  const draftsUserId = user?.id ?? null;
  useEffect(() => {
    if (draftsUserId) setPriceDrafts((prev) => ({ ...readPriceDrafts(draftsUserId), ...prev }));
  }, [draftsUserId]);
  useEffect(() => {
    writePriceDrafts(draftsUserId, priceDrafts);
  }, [draftsUserId, priceDrafts]);
  // On-site variable correction (manual bookings): recompute price with the engine.
  const [correctionFor, setCorrectionFor] = useState<BookingRequestWithDetails | null>(null);
  const [correctionLoading, setCorrectionLoading] = useState(false);
  const [correctionVars, setCorrectionVars] = useState<Record<string, Record<string, unknown>>>({});
  // GarSer Empresas (F4): una cuenta de empresa ve también quién de su equipo va a cada trabajo.
  const { isTeam } = useProviderMode();
  const [workersVersion, setWorkersVersion] = useState(0);
  const workers = useBookingWorkers(requests, { enabled: isTeam, myId: user?.id, version: workersVersion });

  const handleCorrectionSubmit = async (request: BookingRequestWithDetails, payload: ManualWizardSubmitPayload) => {
    const serviceKey = resolveManualServiceKey(request.services?.name);
    if (!serviceKey || !user?.id) return;
    setCorrectionLoading(true);
    try {
      const { patch, declaredVariables } = buildManualBookingPatch({
        serviceKey,
        items: payload.items,
        wasteRemoval: payload.wasteRemoval,
      });
      const result = await recalculateBookingCorrection({
        serviceId: request.service_id,
        providerId: user.id,
        correctedBookingInput: patch as Record<string, unknown>,
      });
      // Drop the authoritative recomputed total into the existing proposal input.
      // H-40: también las horas que salen de las medidas reales (antes se perdían y la reserva
      // seguía con la duración de antes, sin apartar las horas de más).
      const recalculatedHours = Math.max(1, Math.ceil(Number(result.estimatedHours) || 0));
      const durationChanged = teamShape(request).labour == null && recalculatedHours !== Number(request.duration_hours);
      setPriceDrafts((prev) => ({
        ...prev,
        [request.id]: {
          amount: String(result.totalPrice),
          reason: prev[request.id]?.reason || 'Medidas reales verificadas en el jardín',
          ...(durationChanged ? { duration: String(recalculatedHours) } : {}),
        },
      }));
      setCorrectionVars((prev) => ({ ...prev, [request.id]: declaredVariables }));
      setCorrectionFor(null);
      toast.success(`Precio del servicio recalculado: ${formatEuro(result.totalPrice)}. Revisa el motivo y envía la propuesta.`);
    } catch (error: any) {
      const message = isBookingAuthorityError(error)
        ? error.backendMessage || error.message
        : (error?.message || 'No se pudo recalcular el precio.');
      toast.error(message);
    } finally {
      setCorrectionLoading(false);
    }
  };

  useEffect(() => {
    if (!user?.id) return;
    fetchBookingRequests();
  }, [user?.id]);

  const refreshSilently = () => fetchBookingRequests({ silent: true });
  useRefreshOnReturn(refreshSilently, { enabled: !!user?.id });

  // `silent`: recarga sin sustituir la pantalla por el indicador de carga (R-03). Los borradores
  // de propuesta viven en su propio estado y no se tocan.
  const fetchBookingRequests = async ({ silent = false }: { silent?: boolean } = {}) => {
    try {
      if (!silent) setLoading(true);
      await expireStaleBookingRequests();

      // Obtener reservas pendientes para este jardinero desde la tabla bookings
      const { data: bookings, error: bookingsError } = await supabase
        .from('bookings')
        // F8: con sus servicios, para nombrar las reservas de varios servicios.
        .select(`*, ${BOOKING_ITEMS_SELECT}`)
        .eq('gardener_id', user?.id)
        .eq('status', 'pending');

      if (bookingsError) throw bookingsError;

      if (!bookings || bookings.length === 0) {
        setRequests([]);
        // Importante: cerrar el estado de carga para evitar spinner infinito
        setLoading(false);
        return;
      }

      // Obtener datos de clientes y servicios por separado
      const clientIds = [...new Set(bookings.map((b: any) => b.client_id))];
      const serviceIds = [...new Set(bookings.map((b: any) => b.service_id))];

      const clientIdsFiltered = clientIds.filter(Boolean);
      const serviceIdsFiltered = serviceIds.filter(Boolean);

      // Fetch clients data
      // T9 (transversal): `bookings.client_id` guarda `profiles.user_id`, no `profiles.id`
      // (son columnas distintas) — filtrar por `id` nunca encontraba fila y el nombre caía
      // siempre al fallback "Cliente desconocido".
      let clientsResult: { data: any[] | null; error: any } = { data: [], error: null };
      if (clientIdsFiltered.length === 1) {
        const singleId = clientIdsFiltered[0] as string;
        const { data, error } = await supabase
          .from('profiles')
          .select('user_id, full_name, phone')
          .eq('user_id', singleId);
        clientsResult = { data, error } as any;
      } else if (clientIdsFiltered.length > 1) {
        const { data, error } = await supabase
          .from('profiles')
          .select('user_id, full_name, phone')
          .in('user_id', clientIdsFiltered as string[]);
        clientsResult = { data, error } as any;
      }

      // Fetch services data
      let servicesResult: { data: any[] | null; error: any } = { data: [], error: null };
      if (serviceIdsFiltered.length === 1) {
        const singleServiceId = serviceIdsFiltered[0] as string;
        const { data, error } = await supabase
          .from('services')
          .select('id, name')
          .eq('id', singleServiceId);
        servicesResult = { data, error } as any;
      } else if (serviceIdsFiltered.length > 1) {
        const { data, error } = await supabase
          .from('services')
          .select('id, name')
          .in('id', serviceIdsFiltered as string[]);
        servicesResult = { data, error } as any;
      }

      if (servicesResult.data) {
        servicesResult.data = servicesResult.data.map(s => {
          if (s.name.toLowerCase().includes('fumigación') || s.name.toLowerCase().includes('fumigacion') || s.name.toLowerCase().includes('tratamientos fitosanitarios')) {
            return { ...s, name: 'Servicios fitosanitarios' };
          }
          return s;
        });
      }

      if (clientsResult.error) {
        console.warn('Error fetching client profiles for requests:', clientsResult.error);
      }
      if (servicesResult.error) {
        console.warn('Error fetching services for requests:', servicesResult.error);
      }

      const clientsMap = new Map(clientsResult.data?.map(c => [c.user_id, c]) || []);
      const servicesMap = new Map((servicesResult.data || []).map(s => [s.id, { ...s, hourly_rate: 0 }]) || []);

      // Transformar los datos para que coincidan con la interfaz esperada
      const transformedRequests = bookings.map((booking: any) => ({
        id: booking.id,
        client_id: booking.client_id,
        service_id: booking.service_id,
        date: booking.date,
        start_hour: booking.start_time ? parseInt(booking.start_time.split(':')[0]) : 9,
        duration_hours: booking.duration_hours || 1,
        client_address: booking.client_address || 'Dirección no especificada',
        notes: booking.notes,
        status: booking.status,
        total_price: booking.total_price,
        // Lanzamiento: sin estos dos, la tarjeta no sabe si la reserva va sin gastos de gestión.
        management_fee: booking.management_fee ?? null,
        management_fee_source: booking.management_fee_source ?? null,
        data_input_mode: booking.data_input_mode,
        manual_declaration_id: booking.manual_declaration_id,
        price_change_status: booking.price_change_status,
        assignment_pending: booking.assignment_pending,
        pricing_context: booking.pricing_context,
        // GarSer Empresas: F7 (último día y horas de trabajo), F8 (servicios de la reserva) y F9
        // (visita de un plan). Sin copiarlos aquí, las marcas de esas fases no llegaban a la tarjeta.
        end_date: booking.end_date ?? null,
        labour_hours: booking.labour_hours ?? null,
        booking_items: booking.booking_items ?? null,
        maintenance_plan_id: booking.maintenance_plan_id ?? null,
        created_at: booking.created_at,
        expires_at: booking.created_at, // Usar created_at como referencia
        client_profile: clientsMap.get(booking.client_id) || { full_name: 'Cliente desconocido', phone: '' },
        services: servicesMap.get(booking.service_id) || { name: 'Servicio desconocido', hourly_rate: 0 },
        booking_blocks: [{
          start_time: booking.start_time || '09:00',
          end_time: (() => {
            if (booking.end_time) return booking.end_time;
            const startH = booking.start_time ? parseInt(booking.start_time.split(':')[0]) : 9;
            const dur = booking.duration_hours || 1;
            const endH = startH + dur;
            return `${String(endH).padStart(2,'0')}:00`;
          })()
        }],
        existing_response: null // No hay respuestas separadas en este modelo simplificado
      }));

      const mediaMap = await fetchBookingMediaMap(
        transformedRequests.map((r: BookingRequestWithDetails) => r.id),
        Object.fromEntries(transformedRequests.map((r: BookingRequestWithDetails) => [r.id, r.notes])),
        {
          statusByBooking: Object.fromEntries(transformedRequests.map((r: BookingRequestWithDetails) => [r.id, r.status])),
        }
      );

      const enrichedRequests = await Promise.all(
        transformedRequests.map(async (request: BookingRequestWithDetails) => {
          // Variables del trabajo: el RPC cubre fotos (IA) y manual; para reservas
          // manuales antiguas sin quote enlazado, caemos a la declaración auditada.
          let service_input: BookingServiceInput | null = null;
          let declared_variables: BookingRequestWithDetails['declared_variables'] = null;
          try {
            service_input = await fetchBookingServiceDetails(request.id);
          } catch {
            service_input = null;
          }
          if (!service_input && request.data_input_mode === 'manual' && request.manual_declaration_id) {
            try {
              declared_variables = (await fetchDeclaredVariables(request.id)) as BookingRequestWithDetails['declared_variables'];
            } catch {
              declared_variables = null;
            }
          }
          return {
            ...request,
            media_urls: mediaMap[request.id] || [],
            declared_variables,
            service_input,
          };
        }),
      );

      setRequests(enrichedRequests);
    } catch (error) {
      console.error('Error fetching booking requests:', error);
      reportBookingEvent('error', {
        event: 'booking.requests_fetch_failed',
        context: {
          gardenerId: user?.id,
          message: error instanceof Error ? error.message : 'unknown',
        },
      });
      toast.error('Error al cargar las solicitudes de reserva');
    } finally {
      setLoading(false);
    }
  };

  const respondToRequest = async (requestId: string, responseType: 'accept' | 'reject') => {
    // H-40: si hay un precio o una duración escritos sin enviar, «Aceptar» los perdía sin avisar
    // (y la reserva se quedaba con la duración de antes).
    const unsent = priceDrafts[requestId];
    if (responseType === 'accept' && ((unsent?.amount || '').trim() !== '' || (unsent?.duration || '').trim() !== '')) {
      toast.error('Tienes un cambio de precio o de duración sin enviar: pulsa «Enviar propuesta al cliente» o borra esos campos.');
      return;
    }
    try {
      setResponding(requestId);

      if (responseType === 'accept') {
        const { data: booking, error: bookingError } = await supabase
          .from('bookings')
          .select('*')
          .eq('id', requestId)
          .single();
        if (bookingError || !booking) throw bookingError || new Error('Reserva no encontrada');
        if (booking.price_change_status === 'pending_client_acceptance') {
          toast.error('No puedes confirmar la reserva: el cliente aún no ha aceptado el nuevo precio en el chat.');
          return;
        }
        await respondBookingRequest({
          bookingId: requestId,
          response: 'accept',
        });

        // Quien va se entera por correo en cuanto el trabajo es suyo: lo apunta el servidor al
        // confirmarse (F4, R-07), también si se confirma porque el cliente acepta una propuesta.

        toast.success('¡Solicitud aceptada! La reserva ha sido confirmada y tu agenda actualizada.');
      } else {
        await respondBookingRequest({
          bookingId: requestId,
          response: 'reject',
        });

        toast.success('Solicitud rechazada.');
      }

      // Recargar solicitudes
      fetchBookingRequests();
    } catch (error) {
      console.error('Error responding to request:', error);
      reportBookingEvent('error', {
        event: 'booking.request_response_failed',
        context: {
          bookingId: requestId,
          responseType,
          gardenerId: user?.id,
          message: error instanceof Error ? error.message : 'unknown',
        },
      });
      toast.error('Error al responder a la solicitud');
    } finally {
      setResponding(null);
    }
  };

  const submitPriceProposal = async (request: BookingRequestWithDetails) => {
    const isPalmBooking = request.pricing_context?.service_type === 'palm_pruning';
    const allowsPriceChange = !isPalmBooking || request.pricing_context?.allows_price_change === true;
    if (!allowsPriceChange) {
      toast.error('Solo se permite proponer cambio de precio en palmeras del último rango abierto.');
      return;
    }
    const draft = priceDrafts[request.id] || { amount: '', reason: '' };
    const priceTyped = (draft.amount || '').trim() !== '';
    const durationTyped = (draft.duration || '').trim() !== '';
    if (!priceTyped && !durationTyped) {
      toast.error('Escribe un nuevo precio, una nueva duración o las dos cosas.');
      return;
    }
    // H-40: se puede cambiar solo la duración; el precio se queda como está.
    const value = priceTyped ? Number(draft.amount) : Number(request.total_price);
    if (!(value > 0)) {
      toast.error('Introduce un precio válido para proponer el cambio.');
      return;
    }
    // D5: opcional. Vacío = sin cambio de duración. La RPC vuelve a validar 1-12h; esto es
    // solo para no hacer un viaje de red en vano.
    let durationValue: number | undefined;
    if ((draft.duration || '').trim() !== '') {
      durationValue = Number(draft.duration);
      if (!Number.isInteger(durationValue) || durationValue < 1 || durationValue > 12) {
        toast.error('La nueva duración debe ser un número entero de horas, entre 1 y 12.');
        return;
      }
    }
    setPriceDrafts((prev) => ({ ...prev, [request.id]: { ...draft, loading: true } }));
    try {
      await proposeBookingPriceChange({
        bookingId: request.id,
        proposedTotalPrice: value,
        reason: draft.reason,
        operationId: crypto.randomUUID(),
        proposedDurationHours: durationValue,
      });

      // Audit trail for discrepancy analysis (manual bookings carry declared variables).
      if (request.data_input_mode === 'manual') {
        const originalVariables = request.manual_declaration_id ? await fetchDeclaredVariables(request.id) : null;
        await recordVariableRevision({
          bookingId: request.id,
          authorRole: 'gardener',
          reason: draft.reason,
          originalTotalPrice: request.total_price ?? null,
          proposedTotalPrice: value,
          originalVariables,
          correctedVariables: correctionVars[request.id] ?? null,
        });
        reportBookingEvent('info', {
          event: 'booking.price_discrepancy_proposed',
          context: { bookingId: request.id, proposedTotalPrice: value },
        });
      }

      toast.success(durationValue && durationValue > Number(request.duration_hours || 0)
        ? 'Propuesta enviada al cliente. Las horas de más ya quedan apartadas en la agenda.'
        : 'Propuesta enviada al cliente.');
      setPriceDrafts((prev) => ({ ...prev, [request.id]: { amount: '', reason: '' } }));
      await fetchBookingRequests();
    } catch (error: any) {
      console.error('Error proposing new booking price:', error);
      reportBookingEvent('error', {
        event: 'booking.price_proposal_failed',
        context: {
          bookingId: request.id,
          gardenerId: user?.id,
          message: error?.message || 'unknown',
        },
      });
      toast.error(error?.message || 'No se pudo proponer el nuevo precio.');
    } finally {
      setPriceDrafts((prev) => ({ ...prev, [request.id]: { ...(prev[request.id] || draft), loading: false } }));
    }
  };

  const formatTimeBlocks = (blocks: { start_time: string; end_time: string }[]) => {
    if (!blocks || blocks.length === 0) return '';
    
    const sortedBlocks = blocks.sort((a, b) => a.start_time.localeCompare(b.start_time));
    const startTime = sortedBlocks[0].start_time;
    const endTime = sortedBlocks[sortedBlocks.length - 1].end_time;
    
    return `${startTime} - ${endTime}`;
  };


  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-64">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-green-600"></div>
      </div>
    );
  }

  return (
    <div className="max-w-full sm:max-w-3xl md:max-w-4xl mx-auto px-2.5 py-4 sm:p-6 lg:px-6">
      {onBack && (
        <button
          onClick={onBack}
          className="mb-6 inline-flex items-center gap-2 px-3 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-200 hover:bg-gray-50 rounded-lg shadow-sm transition-colors"
          aria-label="Volver al Panel"
        >
          <ArrowLeft className="w-4 h-4" />
          Volver al Panel
        </button>
      )}

      <div className="mb-6 sm:mb-8 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold text-gray-900">Solicitudes de Reserva</h1>
          <p className="text-gray-600 mt-2">Gestiona las solicitudes de tus clientes</p>
        </div>
        <div className="flex items-center gap-2 self-start sm:self-auto">
          <div className="bg-green-100 px-4 py-2 rounded-lg">
            <span className="text-green-800 font-semibold">{requests.length + quotesToAnswer === 1 ? '1 solicitud pendiente' : `${requests.length + quotesToAnswer} solicitudes pendientes`}</span>
          </div>
          <RefreshButton onRefresh={() => { setQuotesToken((value) => value + 1); return refreshSilently(); }} />
        </div>
      </div>

      <ProviderQuoteRequests refreshToken={quotesToken} onPendingCount={setQuotesToAnswer} />

      {requests.length === 0 && quotesToAnswer > 0 ? null : requests.length === 0 ? (
        <div className="bg-white rounded-2xl shadow-xl p-8 text-center">
          <Calendar className="w-16 h-16 text-gray-400 mx-auto mb-4" />
          <p className="text-gray-600 text-lg">No tienes solicitudes pendientes</p>
          <p className="text-gray-500">Las nuevas solicitudes aparecerán aquí</p>
        </div>
      ) : (
        <div className="space-y-4 sm:space-y-6">
          {requests.map((request) => (
            <div key={request.id} className="bg-white border border-gray-200 rounded-xl p-4 sm:p-6 shadow-sm hover:shadow-lg transition-shadow">
              <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 mb-4">
                  <div className="flex items-center space-x-4 min-w-0">
                    <div className="w-12 h-12 bg-blue-100 rounded-lg flex items-center justify-center">
                      <Calendar className="w-6 h-6 text-blue-600" />
                    </div>
                    <div>
                      <h3 className="text-lg sm:text-xl font-semibold text-gray-900">
                        {bookingServiceLabel(request as never) || request.services?.name}
                      </h3>
                      {/* F9: la solicitud es una visita de un plan de mantenimiento del cliente. */}
                      {(request as { maintenance_plan_id?: string | null }).maintenance_plan_id && (
                        <span className="inline-block rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-800">Visita de un plan de mantenimiento</span>
                      )}
                      <p className="text-gray-600 flex items-center">
                        <User className="w-4 h-4 mr-1" />
                        {request.client_profile?.full_name}
                      </p>
                      {request.data_input_mode === 'manual' && (
                        <div className="mt-2">
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-800 bg-amber-100 border border-amber-200 px-2 py-1 rounded-full">
                            <AlertCircle className="w-3 h-3" />
                            {MANUAL_ENTRY_STRINGS.gardener.manualBadge}
                          </span>
                          <p className="text-xs text-gray-500 mt-1">{MANUAL_ENTRY_STRINGS.gardener.correctionHint}</p>
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="sm:text-right sm:shrink-0">
                    <GardenerBookingAmount booking={request} variant="hero" />
                    {request.price_change_status === 'pending_client_acceptance' && (
                      <div className="text-xs text-amber-700 mt-1">Tu solicitud de cambio de precio se ha enviado al cliente. Esperando su respuesta.</div>
                    )}
                    <div className="text-sm text-orange-600 flex items-center">
                      <AlertCircle className="w-4 h-4 mr-1" />
                      {receivedAgo(request.created_at)}
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-4">
                  <div className="flex items-center text-gray-600">
                    <Calendar className="w-4 h-4 mr-2" />
                    {teamShape(request).endDate
                      ? formatDateRange(request.date, String(teamShape(request).endDate))
                      : format(parseISO(request.date), 'EEEE, d MMMM yyyy', { locale: es })}
                  </div>
                  <div className="flex items-center text-gray-600">
                    <Clock className="w-4 h-4 mr-2" />
                    {/* T6 (transversal): `request.booking_blocks` es un array sintético de un único
                        elemento creado solo para formatear el rango de texto — no son filas reales de
                        `booking_blocks`, así que su `.length` siempre daba "(1h)" aunque el servicio
                        durase más. La duración real ya vive en `request.duration_hours`. */}
                    {formatTimeBlocks(request.booking_blocks || [])} ({request.duration_hours}h{teamShape(request).labour ? ` · ${teamShape(request).labour} h de trabajo` : ''})
                  </div>
                  <div className="flex items-center text-gray-600">
                    <MapPin className="w-4 h-4 mr-2" />
                    {request.client_address}
                  </div>
                </div>
                <AssignWorkerControl bookingId={request.id} worker={workers[request.id]} team={teamShape(request).labour != null} onChanged={() => setWorkersVersion((v) => v + 1)} />

                {/* Detalle del servicio: qué trabajo es exactamente (para decidir si aceptar) */}
                <ServiceDetailCard
                  className="mb-4"
                  durationHours={request.duration_hours}
                  dataInputMode={request.data_input_mode}
                  serviceInput={request.service_input}
                  declaredVariables={request.declared_variables}
                />

                {request.notes && (
                  <div className="mb-4 p-3 bg-gray-50 rounded-lg">
                    <p className="text-sm text-gray-600 whitespace-pre-wrap">
                      <strong>Notas del cliente:</strong> {request.notes.replace(/Fotos:\n(https?:\/\/[^\s]+[\n]?)+/g, '').trim()}
                    </p>
                  </div>
                )}

                {request.media_urls && request.media_urls.length > 0 && (
                  <div className="mb-4">
                    <PhotoGallery urls={request.media_urls} label="Fotos de la reserva" />
                  </div>
                )}

                {request.status === 'pending' && request.price_change_status !== 'pending_client_acceptance' && (
                  <div className="mb-4 p-3 rounded-lg border border-blue-200 bg-blue-50">
                    <p className="text-sm font-medium text-blue-900 mb-2">Cambiar precio o duración (se lo proponemos al cliente)</p>
                    {/* F8: recalcular usa el motor de UN servicio: no en reservas de varios. */}
                    {request.data_input_mode === 'manual' && resolveManualServiceKey(request.services?.name) && !isMultiServiceBooking(request as never) && (
                      <button
                        type="button"
                        onClick={() => setCorrectionFor(request)}
                        className="mb-2 inline-flex items-center gap-1 text-xs font-medium text-blue-700 underline underline-offset-2 hover:text-blue-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 rounded px-1"
                      >
                        Recalcular con las medidas reales del jardín
                      </button>
                    )}
                    {request.pricing_context?.service_type === 'palm_pruning' && request.pricing_context?.allows_price_change !== true && (
                      <p className="text-xs text-amber-700 mb-2">
                        Cambio de precio no permitido: esta reserva de palmeras no está en el último rango abierto de especie.
                      </p>
                    )}
                    {/* H-40: precio y duración juntos y un solo botón. Antes la duración iba debajo
                        de «Proponer», que exigía precio, y «Aceptar» la perdía sin avisar. */}
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <label className="block text-xs font-medium text-blue-900">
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
                          className="mt-1 w-full min-w-0 px-3 py-2 border border-blue-200 rounded-md text-base font-normal"
                        />
                      </label>
                      {/* D5: opcional, solo mueve la hora de FIN — el inicio nunca cambia.
                          F7: no en trabajos de equipo o de varios días (el servidor no lo acepta). */}
                      {teamShape(request).labour == null && (
                        <label className="block text-xs font-medium text-blue-900">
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
                            className="mt-1 w-full min-w-0 px-3 py-2 border border-blue-200 rounded-md text-base font-normal"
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
                      placeholder="Motivo (opcional, lo verá el cliente)"
                      className="mt-2 w-full min-w-0 px-3 py-2 border border-blue-200 rounded-md text-base"
                    />
                    <p className="mt-1 text-xs text-blue-800">
                      Puedes cambiar solo el precio, solo la duración o las dos cosas. Si alargas, las horas de más quedan apartadas en la agenda hasta que el cliente responda.
                    </p>
                    <button
                      type="button"
                      onClick={() => submitPriceProposal(request)}
                      disabled={priceDrafts[request.id]?.loading || (request.pricing_context?.service_type === 'palm_pruning' && request.pricing_context?.allows_price_change !== true)}
                      className="mt-2 w-full px-3 py-2.5 bg-blue-600 text-white rounded-md text-sm font-semibold hover:bg-blue-700 disabled:opacity-60"
                    >
                      Enviar propuesta al cliente
                    </button>
                  </div>
                )}

                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div className="text-xs sm:text-sm text-gray-500 min-w-0 whitespace-normal break-words">
                    Solicitud recibida: {format(parseISO(request.created_at), 'dd/MM/yyyy HH:mm', { locale: es })}
                  </div>
                  
                  {request.status === 'confirmed' ? (
                    <div className="flex items-center space-x-2">
                      <span className="px-3 py-1 bg-green-100 text-green-800 rounded-full text-sm font-medium">
                        ✓ Aceptada
                      </span>
                    </div>
                  ) : (request.status === 'rejected' || request.status === 'cancelled') ? (
                    <div className="flex items-center space-x-2">
                      <span className="px-3 py-1 bg-red-100 text-red-800 rounded-full text-sm font-medium">
                        ✗ Rechazada
                      </span>
                    </div>
                  ) : (
                    <div className="flex w-full sm:w-auto items-center gap-2 sm:justify-end">
                      <button
                        onClick={() => respondToRequest(request.id, 'reject')}
                        disabled={responding === request.id}
                        className="px-3 py-2 text-sm bg-red-600 text-white rounded-lg hover:bg-red-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center flex-1 sm:flex-none h-10"
                      >
                        {responding === request.id ? (
                          <>
                            <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                            Rechazando…
                          </>
                        ) : (
                          <>
                            <X className="w-4 h-4 mr-2" />
                            Rechazar
                          </>
                        )}
                      </button>
                      {request.price_change_status !== 'pending_client_acceptance' && (
                        <button
                          onClick={() => respondToRequest(request.id, 'accept')}
                          disabled={responding === request.id}
                          className="px-3 py-2 text-sm bg-emerald-700 text-white rounded-lg hover:bg-emerald-800 transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center flex-1 sm:flex-none h-10"
                        >
                          {responding === request.id ? (
                            <>
                              <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                              Aceptando…
                            </>
                          ) : (
                            <>
                              <Check className="w-4 h-4 mr-2" />
                              Aceptar
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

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
                  onSubmit={(payload) => handleCorrectionSubmit(correctionFor, payload)}
                />
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};

export default BookingRequestsManager;
