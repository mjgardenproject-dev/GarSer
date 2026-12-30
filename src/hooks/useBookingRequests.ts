import { useEffect, useState } from 'react';
import { toast } from 'react-hot-toast';
import { useAuth } from '../contexts/AuthContext';
import { useProviderMode } from './useProviderMode';
import { useBookingWorkers } from './useBookingWorkers';
import { useRefreshOnReturn } from './useRefreshOnReturn';
import { readPriceDrafts, writePriceDrafts } from '../utils/sessionDrafts';
import type { BookingResponse } from '../types';
import { supabase } from '../lib/supabase';
import { fetchBookingMediaMap } from '../utils/bookingMediaService';
import { proposeBookingPriceChange } from '../utils/bookingPriceChangeService';
import { fetchDeclaredVariables, recordVariableRevision } from '../utils/bookingVariableRevisionService';
import { recalculateBookingCorrection, isBookingAuthorityError } from '../utils/bookingAuthorityService';
import type { ManualWizardSubmitPayload } from '../components/booking/manual/ManualEntryWizard';
import { resolveManualServiceKey } from '../shared/manualEntry/manualEntrySchema';
import { buildManualBookingPatch } from '../pages/reserva/manualEntryBuilders';
import { expireStaleBookingRequests, respondBookingRequest } from '../utils/bookingRequestService';
import { reportBookingEvent } from '../utils/bookingTelemetry';
import { fetchBookingServiceDetails, type BookingServiceInput } from '../utils/bookingServiceDetails';
import { formatEuro } from '../shared/bookingAmounts';
import { BOOKING_ITEMS_SELECT } from '../utils/bookingServiceLabel';
import { teamShape } from '../utils/jobShape';

// Solicitudes de reserva por contestar del profesional (autónomo o con equipo). Es la lógica que vivía en
// BookingRequestsManager, sin cambios en lo que se pide al servidor: ahora la comparten la lista y la
// pantalla de una solicitud (/solicitudes/:id, 2026-12-27).

export interface BookingRequestWithDetails {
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
  /** GarSer Empresas: último día y horas de trabajo (F7), servicios (F8) y visita de un plan (F9). */
  end_date?: string | null;
  labour_hours?: number | null;
  booking_items?: unknown;
  maintenance_plan_id?: string | null;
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

/** Sin `requestId`, todas (sin fotos ni medidas). Con `requestId`, solo esa y completa. */
export function useBookingRequests(requestId?: string) {
  const { user } = useAuth();
  const [requests, setRequests] = useState<BookingRequestWithDetails[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, requestId]);

  const refreshSilently = () => fetchBookingRequests({ silent: true });
  useRefreshOnReturn(refreshSilently, { enabled: !!user?.id });

  // `silent`: recarga sin sustituir la pantalla por el indicador de carga (R-03). Los borradores
  // de propuesta viven en su propio estado y no se tocan.
  const fetchBookingRequests = async ({ silent = false }: { silent?: boolean } = {}) => {
    if (!user?.id) return;
    try {
      if (!silent) setLoading(true);
      await expireStaleBookingRequests();

      // Obtener reservas pendientes para este jardinero desde la tabla bookings
      let query = supabase
        .from('bookings')
        // F8: con sus servicios, para nombrar las reservas de varios servicios.
        .select(`*, ${BOOKING_ITEMS_SELECT}`)
        .eq('gardener_id', user.id)
        .eq('status', 'pending');
      // Pantalla de UNA solicitud (/solicitudes/:id): solo esa, con sus fotos y sus medidas.
      if (requestId) query = query.eq('id', requestId);
      const { data: bookings, error: bookingsError } = await query.order('created_at', { ascending: true });

      if (bookingsError) throw bookingsError;

      if (!bookings || bookings.length === 0) {
        setRequests([]);
        setLoadFailed(false);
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
      const transformedRequests = bookings.map((booking: any): BookingRequestWithDetails => ({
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
        existing_response: undefined // No hay respuestas separadas en este modelo simplificado
      }));

      // La lista no enseña fotos ni medidas: se piden al abrir la solicitud.
      if (!requestId) {
        setRequests(transformedRequests);
        setLoadFailed(false);
        return;
      }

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
      setLoadFailed(false);
    } catch (error) {
      console.error('Error fetching booking requests:', error);
      reportBookingEvent('error', {
        event: 'booking.requests_fetch_failed',
        context: {
          gardenerId: user?.id,
          message: error instanceof Error ? error.message : 'unknown',
        },
      });
      setLoadFailed(true);
      if (silent) toast.error('No se han podido actualizar las solicitudes.');
    } finally {
      setLoading(false);
    }
  };

  const respondToRequest = async (requestId: string, responseType: 'accept' | 'reject'): Promise<boolean> => {
    // H-40: si hay un precio o una duración escritos sin enviar, «Aceptar» los perdía sin avisar
    // (y la reserva se quedaba con la duración de antes).
    const unsent = priceDrafts[requestId];
    if (responseType === 'accept' && ((unsent?.amount || '').trim() !== '' || (unsent?.duration || '').trim() !== '')) {
      toast.error('Tienes un cambio de precio o de duración sin enviar: pulsa «Enviar propuesta al cliente» o borra esos campos.');
      return false;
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
          return false;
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

      return true;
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
      toast.error((error as { message?: string })?.message || 'No se ha podido responder a la solicitud.');
      return false;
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

  return {
    requests, loading, loadFailed, responding, priceDrafts, setPriceDrafts,
    correctionFor, setCorrectionFor, correctionLoading, handleCorrectionSubmit,
    workers, refreshWorkers: () => setWorkersVersion((v) => v + 1),
    refresh: refreshSilently, respondToRequest, submitPriceProposal,
  };
}
