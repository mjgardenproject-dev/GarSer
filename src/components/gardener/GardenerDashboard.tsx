import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { Calendar, MapPin, Clock, User, MessageCircle, Bell, Star, Megaphone } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Booking } from '../../types';
import { supabase } from '../../lib/supabase';
import { format, parseISO } from 'date-fns';
import { es } from 'date-fns/locale';
import { toast } from 'react-hot-toast';
import AvailabilityManager from './AvailabilityManager';
import ProfileSettings from './ProfileSettings';
import ChatWindow from '../chat/ChatWindow';
import { useConfirmDialog } from '../common/ConfirmDialog';
import OnSitePriceChange from './OnSitePriceChange';
import { onSiteState } from '../../utils/onSitePriceChange';
import InstallAppPrompt from '../common/InstallAppPrompt';
import BookingRequestsManager from './BookingRequestsManager';
import GardenerReviews from './GardenerReviews';
import { fetchBookingMediaMap } from '../../utils/bookingMediaService';
import { markGardenerFinished } from '../../utils/bookingIncidentService';
import { respondBookingRequest } from '../../utils/bookingRequestService';
import { cancelBooking, canMarkGardenerFinished, getBookingServiceStart } from '../../utils/bookingLifecycleService';
import { GardenerBookingAmount } from '../booking/BookingAmounts';
import { getBookingAmounts } from '../../shared/bookingAmounts';
import { fetchProfileNames } from '../../utils/profileNames';
import { getBookingStatusLabel, getBookingStatusTone } from '../../shared/bookingStatus';
import { BOOKING_ITEMS_SELECT, bookingServiceLabel } from '../../utils/bookingServiceLabel';
import SuspendedProviderNotice from '../common/SuspendedProviderNotice';
import ProviderSetupChecklist from '../provider/ProviderSetupChecklist';
import OpenIncidentsNotice from '../provider/OpenIncidentsNotice';
import TeamEntryCard from '../provider/TeamEntryCard';
import MarketingHub from '../marketing/MarketingHub';
import { buildProviderSetupSteps, type SetupTarget } from '../../shared/providerSetup';
import { useProviderSetupStatus } from '../../hooks/useProviderSetupStatus';
import { usePendingQuoteCount } from '../../hooks/usePendingQuoteCount';
import { useActivationAutoOpen } from '../../activation/useActivationAutoOpen';
import ActivationResumeCard from '../activation/ActivationResumeCard';
import ProfessionalHelpSheet, { HelpButton } from '../provider/ProfessionalHelpSheet';
// Eliminado PromotionalFlyer

interface GardenerDashboardProps {
  pending?: boolean;
}

const SETUP_INCOMPLETE_KEY = 'gardener_setup_incomplete';

const GardenerDashboard: React.FC<GardenerDashboardProps> = ({ pending = false }) => {
  const { user, loading: authLoading } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [bookings, setBookings] = useState<Booking[]>([]);
  // Evitar bloquear toda la UI: estado de carga sólo para reservas
  const [bookingsLoading, setBookingsLoading] = useState(false);
  const isFetchingRef = useRef(false);
  const [activeTab, setActiveTab] = useState<'dashboard' | 'requests' | 'availability' | 'profile' | 'reviews' | 'marketing'>(() => {
    // Se reabre donde se quedó... salvo mientras le falte algo por configurar: entonces, el panel, donde
    // está la guía de primeros pasos. Sin esto, quien dejó «Disponibilidad» abierta volvía a entrar DENTRO
    // de ella, sin ver qué le faltaba (2026-11-05).
    // Salvo que se pida expresamente (`?tab=requests`, p. ej. el aviso de solicitudes del cuestionario «Activa tu cuenta»).
    const asked = new URLSearchParams(window.location.search).get('tab');
    if (asked === 'requests') return 'requests';
    if (asked === 'services') return 'profile';
    if (localStorage.getItem(SETUP_INCOMPLETE_KEY) === '1') return 'dashboard';
    const savedTab = localStorage.getItem('gardener_active_tab');
    return (savedTab as 'dashboard' | 'requests' | 'availability' | 'profile' | 'reviews' | 'marketing') || 'dashboard';
  });

  useEffect(() => {
    localStorage.setItem('gardener_active_tab', activeTab);
  }, [activeTab]);

  // Tocar «Panel» (o «Dashboard» del menú) estando dentro de Solicitudes, Horario…: la URL no cambia
  // (/dashboard), pero cada toque trae una `location.key` nueva. Sin esto no pasaba nada y no había forma
  // evidente de salir (OBS-ACT-03, QA-062). Un enlace con `?tab=` (Mi perfil, Solicitudes) no vuelve al panel.
  const firstLocationKey = useRef(location.key);
  useEffect(() => {
    if (location.key === firstLocationKey.current) return;
    firstLocationKey.current = location.key;
    if (location.pathname === '/dashboard' && !new URLSearchParams(location.search).get('tab')) setActiveTab('dashboard');
  }, [location.key, location.pathname, location.search]);

  // «Completa tu cuenta»: un único estado, compartido con la ayuda. Si falta algo obligatorio, la guía va
  // ARRIBA del panel (antes quedaba debajo de seis atajos, casi fuera de la pantalla).
  const setup = useProviderSetupStatus({ enabled: !pending });
  const setupSummary = useMemo(() => (setup.status ? buildProviderSetupSteps(setup.status) : null), [setup.status]);
  const guideFirst = Boolean(setupSummary && !setupSummary.allRequiredDone);
  // «Activa tu cuenta» (2026-11-11): mientras le falte algo por hacer, el panel abre el cuestionario (o, si lo
  // pausó, enseña la tarjeta para retomarlo).
  const activationPending = useActivationAutoOpen(setup.status, !pending);
  const [helpOpen, setHelpOpen] = useState(false);
  // Presupuestos por contestar: se ven sin entrar en «Solicitudes», porque tienen 24 horas de plazo.
  const { count: quotesToAnswer, refresh: refreshQuotes } = usePendingQuoteCount(!pending);
  useEffect(() => { if (activeTab === 'dashboard') void refreshQuotes(); }, [activeTab, refreshQuotes]);
  useEffect(() => {
    if (setupSummary) localStorage.setItem(SETUP_INCOMPLETE_KEY, setupSummary.allRequiredDone ? '0' : '1');
  }, [setupSummary]);
  // «Completar la cuenta» abre el horario en «Horario fijo» para crearlo; el botón de siempre, no.
  const [availabilityTab, setAvailabilityTab] = useState<'weekly' | 'recurring'>('weekly');

  const { openConfirm, confirmDialog } = useConfirmDialog();
  const [selectedChat, setSelectedChat] = useState<{
    bookingId: string;
    clientName: string;
  } | null>(null);

  useEffect(() => {
    if (authLoading) return;
    if (!user?.id) return;
    fetchBookings();

    // Trigger recurring availability maintenance (silent update)
    const maintainAvailability = async () => {
      try {
        const { error } = await supabase.rpc('generate_recurring_slots', { 
          target_gardener_id: user.id,
          force_regenerate: false 
        });
        if (error) console.log('Availability maintenance skipped:', error.message);
      } catch (e) {
        // Ignore errors if function doesn't exist
      }
    };
    maintainAvailability();
  }, [user?.id, authLoading]);

  // El perfil de jardinero se gestiona dentro de ProfileSettings de forma perezosa.

  const fetchBookings = async () => {
    if (isFetchingRef.current) {
      console.log('⏳ fetchBookings: ya en curso, evitando paralelo');
      return;
    }
    isFetchingRef.current = true;
    setBookingsLoading(true);
    console.log('🔎 fetchBookings: start');
    try {
      // Verificar sesión antes de consultar
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
      if (sessionError) {
        console.error('❌ fetchBookings: error obteniendo sesión', sessionError);
      }
      // En ocasiones tras F5 el token tarda unos milisegundos en estar disponible.
      // Esperar brevemente y reintentar obtenerlo, pero NO abortar la carga.
      let accessToken = sessionData?.session?.access_token;
      if (!accessToken) {
        console.warn('⚠️ fetchBookings: token de sesión no listo aún, esperando...');
        for (let i = 0; i < 5; i++) {
          await new Promise(resolve => setTimeout(resolve, 200));
          const { data: retry } = await supabase.auth.getSession();
          accessToken = retry?.session?.access_token;
          if (accessToken) {
            console.log('✅ fetchBookings: token disponible tras espera breve');
            break;
          }
        }
        if (!accessToken) {
          console.warn('⚠️ fetchBookings: token aún no disponible, continuando igualmente');
        }
      }

      // Helper para timeout de seguridad
      const withTimeout = async <T,>(promise: Promise<T>, ms: number): Promise<T> => {
        return Promise.race([
          promise,
          new Promise<T>((_, reject) => setTimeout(() => reject(new Error('Timeout en petición de reservas')), ms))
        ]) as Promise<T>;
      };

      // Primero obtenemos las reservas básicas
      const { data: bookingsData, error: bookingsError } = await withTimeout(
        supabase
        .from('bookings')
        .select(`
          *,
          services(name),
          ${BOOKING_ITEMS_SELECT}
        `)
        .eq('gardener_id', user?.id)
        .order('date', { ascending: true })
        , 10000) as { data: any[] | null, error: any };

      if (bookingsError) {
        console.error('❌ fetchBookings error:', bookingsError);
        throw bookingsError;
      }

      // Luego obtenemos los perfiles de los clientes
      if (bookingsData && bookingsData.length > 0) {
        const clientIds = [...new Set(bookingsData.map((booking: any) => booking.client_id))];
        
        // Ver la nota de fetchProfileNames: la consulta por `id` no resolvia ningun nombre.
        const profilesMap = await withTimeout(fetchProfileNames(clientIds), 10000);

        const bookingsWithProfiles = bookingsData.map((booking: any) => ({
          ...booking,
          client_profile: profilesMap[booking.client_id] || null
        }));

        const mediaMap = await fetchBookingMediaMap(
          bookingsWithProfiles.map((b: any) => b.id),
          Object.fromEntries(bookingsWithProfiles.map((b: any) => [b.id, b.notes])),
          {
            statusByBooking: Object.fromEntries(bookingsWithProfiles.map((b: any) => [b.id, b.status])),
          }
        );
        const withMedia = bookingsWithProfiles.map((booking: any) => ({
          ...booking,
          media_urls: mediaMap[booking.id] || [],
        }));

        console.log('✅ fetchBookings: bookings count', bookingsWithProfiles.length);
        setBookings(withMedia);
      } else {
        console.log('ℹ️ fetchBookings: no bookings');
        setBookings([]);
      }
    } catch (error) {
      console.error('Error fetching bookings:', error);
    } finally {
      console.log('🔚 fetchBookings: end');
      setBookingsLoading(false);
      isFetchingRef.current = false;
    }
  };

  const updateBookingStatus = async (bookingId: string, status: string) => {
    try {
      // Obtener información de la reserva antes de actualizarla
      const booking = bookings.find(b => b.id === bookingId);
      if (!booking) return;
      if (status === 'confirmed' && booking.price_change_status === 'pending_client_acceptance') {
        toast.error('No puedes confirmar: el cliente debe aceptar el nuevo precio en el chat.');
        return;
      }

      if (booking.status === 'pending' && (status === 'confirmed' || status === 'cancelled')) {
        await respondBookingRequest({
          bookingId,
          response: status === 'confirmed' ? 'accept' : 'reject',
        });
      } else {
        if (status === 'finished') {
          // "He terminado" NO cierra la reserva: solo avisa al cliente, que es quien confirma
          // (o el reloj a las 24h si no dice nada). Antes este mismo botón completaba y cobraba
          // la reserva sin que el cliente confirmara nada.
          const result = await markGardenerFinished(bookingId);
          toast.success(
            result.idempotent
              ? 'Ya habías avisado de que terminaste este servicio.'
              : 'Avisado. El cliente tiene que confirmar para cerrar la reserva.',
          );
        }
        // R-16: no hay más cambios de estado desde aquí. El navegador ya no puede escribir
        // `bookings.status` (cancelar una reserva confirmada va por booking-payment, que avisa a
        // la otra parte desde el servidor).
      }

      // Enviar mensaje automático según el estado
      let message = '';
      if (status === 'confirmed') {
        message = `¡Excelente! He confirmado tu reserva para el ${format(parseISO(booking.date), 'dd/MM/yyyy', { locale: es })} a las ${booking.start_time}. Estaré allí puntualmente. ¡Nos vemos pronto!`;
      } else if (status === 'cancelled') {
        message = `Lamento informarte que no podré realizar el servicio solicitado para el ${format(parseISO(booking.date), 'dd/MM/yyyy', { locale: es })}. Disculpa las molestias.`;
      }

      if (message) {
        await supabase
          .from('chat_messages')
          .insert([
            {
              booking_id: bookingId,
              sender_id: user?.id,
              message: message
            }
          ]);
      }
      
      // Refresh bookings
      fetchBookings();
    } catch (error) {
      console.error('Error updating booking status:', error);
    }
  };

  // Cancelar una reserva YA ACEPTADA tiene consecuencias para el jardinero (se devuelve el
  // dinero al cliente y se registra una penalización de 1★). Se avisa ANTES de ejecutarla:
  // una sanción que aparece por sorpresa es una sanción injusta.
  const handleCancelConfirmedBooking = (bookingId: string, clientPaidFee: boolean) => {
    // Con el diálogo de la app y no con `window.confirm`: en móvil el nativo recorta el texto y
    // parece un aviso del navegador, justo donde hay que explicar una penalización.
    openConfirm({
      title: 'Vas a cancelar una reserva aceptada',
      message:
        // Sin gastos de gestión (lanzamiento) no hay nada que devolver al cliente.
        (clientPaidFee ? '· Se devolverán al cliente los gastos de gestión.\n' : '') +
        '· Se registrará una valoración de 1 estrella a nombre de GarSer con la observación ' +
        '"Servicio no completado".',
      confirmLabel: 'Sí, cancelar',
      cancelLabel: 'No, mantenerla',
      tone: 'danger',
      onConfirm: async () => {
        try {
          const result = await cancelBooking(bookingId);
          if (result.moneyStatus === 'failed') {
            // La reserva queda cancelada, pero el dinero no se movió: no se oculta.
            toast.error('Reserva cancelada, pero la devolución no se ha completado. Lo estamos revisando.');
          } else {
            toast.success('Reserva cancelada. Se ha avisado al cliente.');
          }
          fetchBookings();
        } catch (error) {
          console.error('Error cancelando la reserva:', error);
          toast.error(error instanceof Error ? error.message : 'No se pudo cancelar la reserva.');
        }
      },
    });
  };



  const openChat = (bookingId: string, clientName: string) => {
    setSelectedChat({ bookingId, clientName });
  };

  // Completar la cuenta profesional: cada paso lleva a la pantalla donde se arregla. «Mi Perfil»
  // abre en la pestaña que diga `?tab=` (ProfileSettings la lee de la URL).
  const handleSetupNavigate = (target: SetupTarget) => {
    window.scrollTo({ top: 0 });
    if (target.kind === 'profile') {
      navigate(`/dashboard?tab=${target.tab}`);
      setActiveTab('profile');
    } else if (target.kind === 'schedule') {
      setAvailabilityTab(target.tab ?? 'weekly');
      setActiveTab('availability');
    } else if (target.kind === 'account') {
      navigate('/account');
    } else if (target.kind === 'marketing') {
      setActiveTab('marketing');
    }
  };

  // Barra de pestañas eliminada: mantenemos la lógica de activeTab y los botones del panel

  if (!pending && activeTab === 'requests') {
    return <BookingRequestsManager onBack={() => setActiveTab('dashboard')} />;
  }
  if (!pending && activeTab === 'availability') {
    return (
      <AvailabilityManager
        initialTab={availabilityTab}
        onBack={() => {
          setAvailabilityTab('weekly');
          setActiveTab('dashboard');
        }}
      />
    );
  }
  if (!pending && activeTab === 'profile') {
    return <ProfileSettings onBack={() => setActiveTab('dashboard')} />;
  }
  if (!pending && activeTab === 'marketing') {
    return (
      <div className="max-w-full mx-auto px-2.5 py-4 sm:p-6">
        <MarketingHub
          onBack={() => setActiveTab('dashboard')}
          onCompleteAccount={() => {
            setActiveTab('dashboard');
            window.scrollTo({ top: 0 });
          }}
        />
      </div>
    );
  }
  if (!pending && activeTab === 'reviews') {
    return (
      <div className="max-w-full sm:max-w-3xl mx-auto px-2.5 py-4 sm:p-6">
        <button
          type="button"
          onClick={() => setActiveTab('dashboard')}
          className="mb-4 text-sm text-gray-600 hover:text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500 rounded"
        >
          ← Volver al panel
        </button>
        <GardenerReviews />
      </div>
    );
  }

  return (
    <div className="max-w-full sm:max-w-3xl md:max-w-4xl mx-auto px-2.5 py-4 sm:p-6 lg:px-6">
      {/* Barra de pestañas superior eliminada. La navegación se realiza con los botones del panel. */}

      {/* Tab Content */}
      {activeTab === 'dashboard' && (
        <>
          {/* QA-192: lo primero que ve si un cliente ha abierto una incidencia sobre su trabajo. */}
          <OpenIncidentsNotice userId={user?.id} />
          {!pending && activationPending && <ActivationResumeCard className="mb-6" />}
          {/* Mientras falte activarse, manda el cuestionario (la guía de pasos ya no es la forma de empezar, D4). */}
          {!pending && guideFirst && !activationPending && <ProviderSetupChecklist className="mb-6" onNavigate={handleSetupNavigate} setup={setup} />}

          {/* Header */}
          <div className="bg-white rounded-2xl shadow-lg p-5 sm:p-8 mb-8">
            <div className="flex items-center justify-between">
              <div>
                <h1 className="text-2xl sm:text-3xl font-bold text-gray-900 mb-2">
                  Panel de Jardinero
                </h1>
                <p className="text-gray-600">Gestiona tus servicios y reservas</p>
              </div>
              {!pending && <HelpButton onClick={() => setHelpOpen(true)} className="shrink-0 self-start" />}
            </div>

            {!pending && <SuspendedProviderNotice className="mt-4" />}

            {pending && (
              <div className="mt-4 p-4 border border-yellow-200 bg-yellow-50 rounded-xl text-yellow-800">
                <div className="flex items-center gap-3">
                  <Clock className="w-6 h-6" />
                  <div>
                    <div className="font-semibold">Tu solicitud de jardinero está en revisión</div>
                    <div className="text-sm">Has solicitado ser jardinero. Revisaremos tus datos y activaremos tu cuenta profesional en breve. Mientras tanto, este panel está bloqueado.</div>
                  </div>
                </div>
              </div>
            )}

            <div className="mt-6 grid grid-cols-2 gap-4">
              <button
                onClick={pending ? undefined : () => setActiveTab('requests')}
                className={`relative flex items-center justify-center gap-2 p-4 sm:p-5 rounded-xl border-2 border-gray-200 bg-white ${pending ? 'opacity-50 cursor-not-allowed' : 'hover:bg-gray-50 hover:shadow'} transition-colors`}
                aria-label={quotesToAnswer > 0 ? `Ir a Solicitudes: ${quotesToAnswer === 1 ? '1 presupuesto' : `${quotesToAnswer} presupuestos`} por contestar` : 'Ir a Solicitudes'}
                disabled={pending}
              >
                <Bell className="w-7 h-7 text-green-600 shrink-0" strokeWidth={2.25} />
                <span className="text-sm sm:text-base font-semibold text-gray-800 whitespace-nowrap">Solicitudes</span>
                {quotesToAnswer > 0 && (
                  <span className="absolute -right-2 -top-2 inline-flex h-6 min-w-[1.5rem] items-center justify-center rounded-full bg-red-600 px-1.5 text-xs font-bold text-white" aria-hidden="true">{quotesToAnswer}</span>
                )}
              </button>
              <button
                onClick={pending ? undefined : () => setActiveTab('availability')}
                className={`flex items-center justify-center gap-2 p-4 sm:p-5 rounded-xl border-2 border-gray-200 bg-white ${pending ? 'opacity-50 cursor-not-allowed' : 'hover:bg-gray-50 hover:shadow'} transition-colors`}
                aria-label="Ir a Horario"
                disabled={pending}
              >
                <Clock className="w-7 h-7 text-green-600 shrink-0" strokeWidth={2.25} />
                <span className="text-sm sm:text-base font-semibold text-gray-800 whitespace-nowrap">Horario</span>
              </button>
              <button
                onClick={pending ? undefined : () => setActiveTab('profile')}
                className={`flex items-center justify-center gap-2 p-4 sm:p-5 rounded-xl border-2 border-gray-200 bg-white ${pending ? 'opacity-50 cursor-not-allowed' : 'hover:bg-gray-50 hover:shadow'} transition-colors`}
                aria-label="Ir a Mi Perfil"
                disabled={pending}
              >
                <User className="w-7 h-7 text-green-600 shrink-0" strokeWidth={2.25} />
                <span className="text-sm sm:text-base font-semibold text-gray-800 whitespace-nowrap">Mi Perfil</span>
              </button>
              <button
                onClick={pending ? undefined : () => navigate('/bookings')}
                className={`flex items-center justify-center gap-2 p-4 sm:p-5 rounded-xl border-2 border-gray-200 bg-white ${pending ? 'opacity-50 cursor-not-allowed' : 'hover:bg-gray-50 hover:shadow'} transition-colors`}
                aria-label="Ir a Reservas"
                disabled={pending}
              >
                <Calendar className="w-7 h-7 text-green-600 shrink-0" strokeWidth={2.25} />
                <span className="text-sm sm:text-base font-semibold text-gray-800 whitespace-nowrap">Reservas</span>
              </button>
              <button
                onClick={pending ? undefined : () => setActiveTab('reviews')}
                className={`flex items-center justify-center gap-2 p-4 sm:p-5 rounded-xl border-2 border-gray-200 bg-white ${pending ? 'opacity-50 cursor-not-allowed' : 'hover:bg-gray-50 hover:shadow'} transition-colors`}
                aria-label="Ir a Reseñas"
                disabled={pending}
              >
                <Star className="w-7 h-7 text-green-600 shrink-0" strokeWidth={2.25} />
                <span className="text-sm sm:text-base font-semibold text-gray-800 whitespace-nowrap">Reseñas</span>
              </button>
              {/* Marketing (2026-10-20): flyer para redes, tarjetas, vinilo, carteles… con su QR. */}
              <button
                onClick={pending ? undefined : () => setActiveTab('marketing')}
                className={`flex items-center justify-center gap-2 p-4 sm:p-5 rounded-xl border-2 border-gray-200 bg-white ${pending ? 'opacity-50 cursor-not-allowed' : 'hover:bg-gray-50 hover:shadow'} transition-colors`}
                aria-label="Ir a Marketing"
                disabled={pending}
              >
                <Megaphone className="w-7 h-7 text-green-600 shrink-0" strokeWidth={2.25} />
                <span className="text-sm sm:text-base font-semibold text-gray-800 whitespace-nowrap">Marketing</span>
              </button>
              </div>
          </div>

          {/* Lo que le falta para aparecer a los clientes (dinámico: lo calcula el servidor). */}
          {!pending && !guideFirst && !activationPending && <ProviderSetupChecklist className="mb-8" onNavigate={handleSetupNavigate} setup={setup} />}

          {/* «¿Trabajas con más gente?» (D31): la única pista de equipo del modo individual. Va debajo de los
              accesos del panel y de la guía (que, si falta algo obligatorio, ya sale arriba del todo). */}
          {!pending && <TeamEntryCard className="mb-8" />}

          {/* Aviso de instalación (fallo 1, 2026-09-15): solo en móvil, entre el panel y
              las reservas — en Mi Cuenta pasaba desapercibido. Se oculta sola en cuanto
              el jardinero ya la tiene instalada. */}
          <div className="md:hidden mb-8">
            <InstallAppPrompt className="bg-white rounded-2xl shadow-lg p-5 sm:p-8" />
          </div>

          {/* Reservas */}
          <div className="bg-white rounded-2xl shadow-lg p-5 sm:p-8">
            <h2 className="text-xl sm:text-2xl font-bold text-gray-900 mb-6">Mis Reservas</h2>
            {bookingsLoading && (
              <div className="flex items-center justify-center py-8">
                <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-green-600" aria-label="Cargando reservas"></div>
              </div>
            )}
            
            {!bookingsLoading && bookings.length === 0 ? (
              <div className="text-center py-12">
                <Calendar className="w-16 h-16 text-gray-400 mx-auto mb-4" />
                <p className="text-gray-600">No tienes reservas aún</p>
              </div>
            ) : (
              <div className="space-y-3 sm:space-y-4">
                {bookings.map((booking) => (
                  <div key={booking.id} className="border border-gray-200 rounded-lg p-4 sm:p-6 hover:shadow-md transition-shadow">
                    <div className="flex items-center justify-between mb-4">
                      <div className="flex items-center space-x-4">
                        <div>
                          <h3 className="text-lg font-semibold text-gray-900">
                            {bookingServiceLabel(booking as never) || 'Servicio'}
                          </h3>
                          <p className="text-gray-600">
                            Cliente: {booking.client_profile?.full_name}
                          </p>
                        </div>
                      </div>
                      <span className={`px-3 py-1 rounded-full text-sm font-medium ${getBookingStatusTone(booking.status)}`}>
                        {getBookingStatusLabel(booking.status, 'gardener')}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-4">
                      <div className="flex items-center text-gray-600">
                        <Calendar className="w-4 h-4 mr-2" />
                        {format(parseISO(booking.date), 'EEEE, d MMMM yyyy', { locale: es })}
                      </div>
                      <div className="flex items-center text-gray-600">
                        <Clock className="w-4 h-4 mr-2" />
                        {booking.start_time} ({booking.duration_hours}h)
                      </div>
                      <div className="flex items-center text-gray-600">
                        <MapPin className="w-4 h-4 mr-2" />
                        {booking.client_address}
                      </div>
                      <div className="flex items-center justify-end md:justify-start text-gray-600">
                        <GardenerBookingAmount booking={booking} />
                      </div>
                    </div>

                    {booking.status === 'pending' && booking.price_change_status === 'pending_client_acceptance' && (
                      <div className="mb-4 p-3 rounded-lg border border-amber-200 bg-amber-50 text-amber-900 text-sm">
                        Tu solicitud de cambio de precio se ha enviado al cliente. Esperando su respuesta.
                      </div>
                    )}
                    {booking.status === 'confirmed' && (
                      <OnSitePriceChange
                        booking={booking}
                        clientPaidFee={getBookingAmounts(booking).feeIsKnown}
                        onChanged={() => void fetchBookings()}
                        className="mb-4"
                      />
                    )}

                    <div className="flex items-center justify-end gap-2 flex-wrap">
                      {booking.status === 'pending' && (
                        <div className="space-x-2">
                          <button
                            onClick={() => updateBookingStatus(booking.id, 'confirmed')}
                            className="px-4 py-3 sm:py-2 bg-emerald-700 text-white rounded-lg hover:bg-emerald-800 transition-colors text-sm font-medium"
                          >
                            Confirmar
                          </button>
                          <button
                            onClick={() => updateBookingStatus(booking.id, 'cancelled')}
                            className="px-4 py-3 sm:py-2 bg-red-600 text-white rounded-lg hover:bg-red-700 transition-colors text-sm font-medium"
                          >
                            Rechazar
                          </button>
                        </div>
                      )}
                      
                      {/* "He terminado" (antes "Servicio Completado"): ya NO cierra la
                          reserva, solo avisa al cliente. Pulsable desde que EMPIEZA el
                          servicio -acabar antes de lo estimado es normal- y no desde que
                          termina, que era la ventana de la version anterior. */}
                      {booking.status === 'confirmed' && onSiteState(booking) !== 'waiting' && (
                        booking.gardener_finished_at ? (
                          <span className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-amber-700 bg-amber-50 border border-amber-200 rounded-lg">
                            <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                            Terminado · esperando confirmación del cliente
                          </span>
                        ) : canMarkGardenerFinished(booking) ? (
                          <button
                            onClick={() => updateBookingStatus(booking.id, 'finished')}
                            className="px-4 py-3 sm:py-2 bg-emerald-700 text-white rounded-lg hover:bg-emerald-800 transition-colors text-sm font-medium"
                          >
                            He terminado
                          </button>
                        ) : (
                          <span className="text-xs text-gray-500 self-center">
                            Podrás avisar en cuanto empiece el servicio
                            {getBookingServiceStart(booking)
                              ? ` (${format(getBookingServiceStart(booking) as Date, "d MMM 'a las' HH:mm", { locale: es })})`
                              : ''}
                          </span>
                        )
                      )}

                      {/* Cancelar una reserva YA CONFIRMADA. Hasta el paso 8C esto no existía:
                          el jardinero solo podía rechazar solicitudes pendientes. */}
                      {/* Sin acuerdo al llegar, la salida es la de OnSitePriceChange, sin penalización. */}
                      {booking.status === 'confirmed' && !['waiting', 'no_agreement'].includes(onSiteState(booking)) && (
                        <button
                          onClick={() => handleCancelConfirmedBooking(booking.id, getBookingAmounts(booking).feeIsKnown)}
                          className="px-4 py-3 sm:py-2 bg-white text-red-600 border border-red-200 rounded-lg hover:bg-red-50 transition-colors text-sm font-medium"
                        >
                          Cancelar reserva
                        </button>
                      )}
                      
                      {booking.status === 'confirmed' && (
                        <button
                          onClick={() => openChat(booking.id, booking.client_profile?.full_name || 'Cliente')}
                          className="px-4 py-3 sm:py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors ml-2 text-sm font-medium"
                        >
                          <MessageCircle className="w-4 h-4 mr-2 inline" />
                          Chat
                        </button>
                      )}
                    </div>

                    {booking.notes && (
                      <div className="mt-4 p-3 bg-gray-50 rounded-lg">
                        <p className="text-sm text-gray-600">
                          <strong>Notas:</strong> {booking.notes}
                        </p>
                      </div>
                    )}

                    {(booking as any).media_urls?.length > 0 && (
                      <div className="mt-4">
                        <p className="text-sm font-medium text-gray-700 mb-2">Fotos de la reserva</p>
                        <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                          {(booking as any).media_urls.slice(0, 8).map((url: string) => (
                            <a key={url} href={url} target="_blank" rel="noreferrer" className="block rounded-lg overflow-hidden border border-gray-200 bg-gray-50">
                              <img src={url} alt="Foto reserva" className="w-full h-20 object-cover" loading="lazy" />
                            </a>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}


      {/* Tab de flyer eliminado */}
      
      {/* Chat Window */}
      {selectedChat && (
        <ChatWindow
          bookingId={selectedChat.bookingId}
          isOpen={!!selectedChat}
          onClose={() => setSelectedChat(null)}
          otherUserName={selectedChat.clientName}
        />
      )}

      {confirmDialog}
      <ProfessionalHelpSheet open={helpOpen} onClose={() => setHelpOpen(false)} />
    </div>
  );
};

export default GardenerDashboard;
