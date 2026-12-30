import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { Toaster } from 'react-hot-toast';
import { useAuth } from './contexts/AuthContext';
import { BookingProvider } from './contexts/BookingContext';
import ProtectedRoute from './components/auth/ProtectedRoute';
import AuthForm from './components/auth/AuthForm';
import ResetPassword from './components/auth/ResetPassword';
import AdminRoute from './components/auth/AdminRoute';
import Navbar from './components/layout/Navbar';
import BottomNav from './components/layout/BottomNav';
import MenuChangedNotice from './components/provider/MenuChangedNotice';
import { isAdminPath, isApplyPath, isAuthPath, isBookingPath, isFocusedTaskPath, isMarketingPath, shouldShowBottomNav } from './utils/bottomNavVisibility';
import SessionEndedNotice from './components/auth/SessionEndedNotice';
import ErrorBoundary from './components/common/ErrorBoundary';
import ScrollToTop from './components/common/ScrollToTop';
import CookieConsentBanner from './components/common/CookieConsentBanner';
import LegacyBookingRedirect from './components/client/LegacyBookingRedirect';
import LegacyCheckoutRedirect from './components/client/LegacyCheckoutRedirect';
import NotFoundPage from './pages/public/NotFoundPage';
import PublicHomePage from './pages/public/PublicHomePage';
import { supabase } from './lib/supabase';
import { useAccount } from './contexts/AccountContext';
import { useProviderMode } from './hooks/useProviderMode';
import ProviderModeNotice from './components/provider/ProviderModeNotice';
import { professionalHome } from './utils/professionalHome';
import { legacyProviderPath } from './utils/providerPaths';
import { hasWizardResume } from './utils/bookingResumeStorage';
import { applicantRedirect } from './utils/applicantRedirect';
import { invitationPath, readPendingInvitation } from './lib/pendingInvitation';

import AdminProtectedRoute from './components/auth/AdminProtectedRoute';

// -----------------------------------------------------------------------------
// Carga diferida por zonas (paso 12)
//
// Todo iba en un único archivo de 1,4 MB: el cliente que entra a reservar desde el móvil
// descargaba también el panel de administración y el de jardinero, que no va a abrir nunca.
// En una conexión móvil eso es tiempo de espera antes de ver nada, y ahí se pierden reservas.
//
// Se separa por ZONA, no por pantalla: quien entra como cliente no paga el panel del
// jardinero, quien entra como jardinero no paga el del admin, y las landings públicas —que
// son la puerta de entrada— quedan lo más ligeras posible.
//
// Lo que sigue siendo carga inmediata: la home pública, el login y los redirectores. Son lo
// primero que ve alguien que llega, y diferirlos solo añadiría un parpadeo.
// -----------------------------------------------------------------------------

// Zona de administración
const AdminLayout = lazy(() => import('./pages/admin/AdminLayout'));
const AdminDashboard = lazy(() => import('./pages/admin/AdminDashboard'));
const ServicesManagement = lazy(() => import('./pages/admin/ServicesManagement'));
const PhytosanitaryManagement = lazy(() => import('./pages/admin/PhytosanitaryManagement'));
const UserManagement = lazy(() => import('./pages/admin/UserManagement'));
const AdminSettings = lazy(() => import('./pages/admin/AdminSettings'));
const CommissionSettings = lazy(() => import('./pages/admin/CommissionSettings'));
const QuoteRequestsAdmin = lazy(() => import('./pages/admin/QuoteRequestsAdmin'));
const ProvidersSetupManagement = lazy(() => import('./pages/admin/ProvidersSetupManagement'));
const RoleMonitor = lazy(() => import('./components/admin/RoleMonitor'));
const IncidentsManagement = lazy(() => import('./pages/admin/IncidentsManagement'));

// Zona de jardinero
// Pantalla de una solicitud y de un trabajo (menú único para profesionales, 2026-12-27).
const RequestPage = lazy(() => import('./pages/trabajos/RequestPage'));
const RequestsPage = lazy(() => import('./components/gardener/BookingRequestsManager'));
const TodayPage = lazy(() => import('./pages/profesional/TodayPage'));
const AgendaPage = lazy(() => import('./pages/profesional/AgendaPage'));
const SchedulePage = lazy(() => import('./pages/profesional/SchedulePage'));
const BusinessRoutes = lazy(() => import('./pages/profesional/BusinessRoutes'));
const JobPage = lazy(() => import('./pages/trabajos/JobPage'));
const GardenerApplicationWizard = lazy(() => import('./components/gardener/GardenerApplicationWizard'));
// Cuestionario «Activa tu cuenta» del profesional (2026-11-11).
const ActivationWizardPage = lazy(() => import('./pages/activacion/ActivationWizardPage'));
const GardenerStatusPage = lazy(() => import('./components/gardener/GardenerStatusPage'));
// GarSer Empresas (F3.2): alta y panel de empresa.
const CompanyApplicationPage = lazy(() => import('./pages/empresa/CompanyApplicationPage'));
const CompanyStatusPage = lazy(() => import('./pages/empresa/CompanyStatusPage'));
const CompanyHomePage = lazy(() => import('./pages/empresa/CompanyHomePage'));
// GarSer Empresas (F3.3): configuración de la empresa, invitación y panel del empleado.
// GarSer Empresas (F5.1): horarios del equipo.
const CompanyMemberSchedulePage = lazy(() => import('./pages/empresa/CompanyMemberSchedulePage'));
const EmployeeSchedulePage = lazy(() => import('./pages/empleado/EmployeeSchedulePage'));
const InvitationAcceptPage = lazy(() => import('./pages/empleado/InvitationAcceptPage'));
const EmployeeHomePage = lazy(() => import('./pages/empleado/EmployeeHomePage'));
// Bienvenida del empleado al aceptar la invitación (2026-11-11).
const EmployeeWelcomePage = lazy(() => import('./pages/empleado/EmployeeWelcomePage'));

// Funnel de reserva (el más pesado: análisis con IA, wizards manuales y checkout)
const BookingFlow = lazy(() => import('./pages/reserva/BookingFlow'));
const ConfirmationPage = lazy(() => import('./pages/reserva/ConfirmationPage'));

// Zona de cliente y resto de páginas públicas
const ClientBookingLauncher = lazy(() => import('./components/client/ClientBookingLauncher'));
const ConfirmServicePage = lazy(() => import('./pages/public/ConfirmServicePage'));
const BookingIncidentPage = lazy(() => import('./pages/BookingIncidentPage'));
const QuoteRequestPage = lazy(() => import('./pages/presupuestos/QuoteRequestPage'));
const QuoteSchedulePage = lazy(() => import('./pages/presupuestos/QuoteSchedulePage'));
const QuoteResendPage = lazy(() => import('./pages/presupuestos/QuoteResendPage'));
const BookingsList = lazy(() => import('./components/client/BookingsList'));
const ClientReviews = lazy(() => import('./components/client/ClientReviews'));
const ChatList = lazy(() => import('./components/chat/ChatList'));
const MyAccount = lazy(() => import('./components/account/MyAccount'));
const GardenerPublicProfile = lazy(() => import('./components/public/GardenerPublicProfile'));
const MarbellaLandingPage = lazy(() => import('./pages/public/MarbellaLandingPage'));
const CostaDelSolLandingPage = lazy(() => import('./pages/public/CostaDelSolLandingPage'));
const GardenersLandingPage = lazy(() => import('./pages/public/GardenersLandingPage'));
const PrivacyPage = lazy(() => import('./pages/public/legal/PrivacyPage'));
const TermsPage = lazy(() => import('./pages/public/legal/TermsPage'));
const CookiesPage = lazy(() => import('./pages/public/legal/CookiesPage'));
const AuthCallbackPage = lazy(() => import('./pages/auth/AuthCallbackPage'));

/** Placeholder mientras llega el trozo de código de la zona. */
const RouteFallback = () => (
  <div className="flex items-center justify-center min-h-[60vh]">
    <div className="text-center">
      <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-green-600 mx-auto"></div>
      <p className="mt-4 text-sm text-gray-500">Cargando…</p>
    </div>
  </div>
);

const toUiStatus = (db: any): 'pending'|'active'|'denied'|null => {
  if (!db) return null;
  if (db === 'approved') return 'active';
  if (db === 'rejected') return 'denied';
  if (db === 'submitted') return 'pending';
  // draft se trata como null (no enviado) para forzar /apply
  return null;
};

  const AppContent = () => {
    const { user, loading: authLoading } = useAuth();
    // Tipo de cuenta: fuente única `profiles.role` (F0 de GarSer Empresas). Sustituye a las
    // deducciones desde user_metadata y localStorage.signup_role, que controla el usuario.
    const { role: accountRole, loading: accountLoading } = useAccount();
    const isGardenerAccount = accountRole === 'gardener';
    // Modo de la cuenta de profesional (D31): individual o equipo. Lo decide el servidor.
    const { isTeam } = useProviderMode();
    const location = useLocation();
    const navigate = useNavigate();
    // Qué tipo de pantalla es: fuente única en utils/bottomNavVisibility (también decide la barra inferior).
    const isAuthPage = isAuthPath(location.pathname);
    const isBookingPage = isBookingPath(location.pathname);
    // Páginas de alta (jardinero o empresa): sin menú inferior, como /apply.
    const isApplyPage = isApplyPath(location.pathname);
    const isAdminPage = isAdminPath(location.pathname);
    const isMarketingPage = isMarketingPath(location.pathname);
  
  const [applicationStatus, setApplicationStatus] = useState<null | 'pending' | 'active' | 'denied'>(null);
  const [denialReason, setDenialReason] = useState<string>('');
  const [statusLoaded, setStatusLoaded] = useState(false);

  // Estado de la solicitud del jardinero: perfil activo → «active»; si no, la última solicitud.
  // `strict` (el botón «Actualizar estado» de /status): un fallo de red se propaga en vez de dejar
  // el estado en null, para poder decir «no se ha podido comprobar» sin tocar lo que ya se sabía.
  const loadApplicationStatus = useCallback(async ({ strict = false } = {}): Promise<'pending' | 'active' | 'denied' | null> => {
    if (!user?.id) return null;

    // Check 1: Gardener Profile (Active). Si existe, es active.
    const { data: gp, error: gpError } = await supabase
      .from('gardener_profiles')
      .select('user_id')
      .eq('user_id', user.id)
      .maybeSingle();
    if (gpError && strict) throw gpError;
    const gardenerProfile = gp as { user_id?: string | null } | null;

    if (gardenerProfile?.user_id) {
      setApplicationStatus('active');
      try { localStorage.setItem('gardenerApplicationStatus', 'active'); } catch {}
      return 'active';
    }

    // Check 2: Application Status (Pending/Draft/Denied). Solo si no es activo buscamos la solicitud.
    const { data: app, error: appError } = await supabase
      .from('gardener_applications')
      .select('status, review_comment')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (appError && strict) throw appError;
    const latestApplication = app as { status?: string | null; review_comment?: string | null } | null;

    if (appError) console.error('Error fetching application:', appError);

    setDenialReason(latestApplication?.review_comment || '');

    // Si no hay solicitud pero la cuenta es de jardinero -> Draft/Null
    if (!latestApplication && isGardenerAccount) {
      // Check LS for optimistic updates just in case
      const lsStatus = (() => { try { return localStorage.getItem('gardenerApplicationStatus') as any; } catch { return null; } })();
      const lsJust = (() => { try { return !!localStorage.getItem('gardenerApplicationJustSubmitted'); } catch { return false; } })();
      const optimistic = lsStatus === 'submitted' && lsJust ? 'pending' : null;
      setApplicationStatus(optimistic);
      return optimistic;
    }

    // Calcular estado UI
    const ui = toUiStatus(latestApplication?.status);

    // Cachear en LS para futuro
    try {
      if (ui) localStorage.setItem('gardenerApplicationStatus', ui === 'pending' ? 'submitted' : ui);
    } catch {}

    setApplicationStatus(ui);
    return ui;
  }, [user?.id, isGardenerAccount]);

  useEffect(() => {
    // Si está cargando auth o el tipo de cuenta, esperamos
    if (authLoading || accountLoading) return;

    // Si no hay usuario, reseteamos y marcamos como cargado
    if (!user?.id) {
        setApplicationStatus(null);
        setStatusLoaded(true);
        return;
    }

    // Si hay usuario, iniciamos carga
    // Marcamos como no cargado para mostrar spinner si es necesario y bloquear redirecciones erróneas
    setStatusLoaded(false);

    const fetchStatus = async () => {
      try {
        await loadApplicationStatus();
      } catch (error) {
        console.error('Error fetching application status:', error);
        setApplicationStatus(null);
      } finally {
        setStatusLoaded(true);
      }
    };

    fetchStatus();
  }, [user?.id, authLoading, accountLoading, isGardenerAccount, loadApplicationStatus]);

  // Strict Redirect Logic
  useEffect(() => {
    if (authLoading || accountLoading || !statusLoaded || !user) return;

    // Los administradores no deben ser forzados a seguir los flujos de jardinero (como /apply o /status)
    if (accountRole === 'admin') return;

    if (!isGardenerAccount) return;

    // Pendiente o rechazada → /status; aprobado → su panel; sin enviar → /apply. «Mi cuenta»
    // siempre abierta (src/utils/applicantRedirect.ts).
    const target = applicantRedirect(applicationStatus, location.pathname);
    if (target) navigate(target, { replace: true });
  }, [authLoading, accountLoading, accountRole, isGardenerAccount, statusLoaded, user, applicationStatus, location.pathname, navigate]);

  if (authLoading || (user && (accountLoading || !statusLoaded))) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-gray-50">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-green-600 mx-auto"></div>
          <p className="mt-4 text-gray-600">Cargando...</p>
        </div>
      </div>
    );
  }

  const movedPath = isGardenerAccount && applicationStatus === 'active' ? legacyProviderPath(location.pathname, location.search) : null;
  const movedPage = movedPath ? <Navigate to={movedPath} replace /> : null;

  // Pantallas del trabajo del profesional: solo con la cuenta aprobada. El resto, a su inicio.
  const professionalOnly = (page: JSX.Element) =>
    isGardenerAccount && applicationStatus === 'active' ? page : <Navigate to="/dashboard" replace />;

  return (
    <div className="min-h-screen bg-gray-50">
      <ScrollToTop />
      {/* Aviso de «tu cuenta ha cambiado de modo» (D39): individual ⇄ equipo, una vez por cambio. */}
      {user && <ProviderModeNotice />}
      {/* En el funnel de reserva la navbar de marketing sobra: duplica cabecera (el funnel
          ya tiene Volver/Salir) y roba ~130px de la primera pantalla en móvil */}
      {!isAuthPage && !isAdminPage && !isMarketingPage && !isBookingPage && <Navbar applicationStatus={applicationStatus} />}
      
      {isAdminPage ? (
        <Suspense fallback={<RouteFallback />}>
          <Routes>
            <Route path="/admin" element={<AdminProtectedRoute><AdminLayout /></AdminProtectedRoute>}>
              <Route index element={<Navigate to="dashboard" replace />} />
              <Route path="dashboard" element={<AdminDashboard />} />
              <Route path="incidents" element={<IncidentsManagement />} />
              <Route path="providers" element={<ProvidersSetupManagement />} />
              <Route path="services" element={<ServicesManagement />} />
              <Route path="quotes" element={<QuoteRequestsAdmin />} />
              <Route path="phytosanitary" element={<PhytosanitaryManagement />} />
              <Route path="users" element={<UserManagement />} />
              <Route path="commissions" element={<CommissionSettings />} />
              <Route path="settings" element={<AdminSettings />} />
              <Route path="applications" element={<Navigate to="/admin/users" replace />} />
              <Route path="licenses" element={<Navigate to="/admin/phytosanitary" replace />} />
            </Route>
          </Routes>
        </Suspense>
      ) : (
        <main
          className={
            // Las páginas públicas no tienen menú inferior: sin el pb-16, que dejaba una franja
            // blanca bajo el pie en el móvil.
            isMarketingPage
              ? 'w-full'
              // Incidencia (QA-187): sin barra inferior, así que tampoco su hueco de 64 px.
              : isFocusedTaskPath(location.pathname)
                ? 'mx-auto max-w-full px-3 sm:max-w-7xl sm:px-6 lg:px-8'
              : isBookingPage || isAuthPage
                ? 'w-full pb-16 sm:pb-0'
                : isApplyPage
                  // Altas y estado de solicitud: no hay menú inferior (arriba, `!isApplyPage`), así que
                  // tampoco su hueco. Con el `pb-16` la página tenía 64 px de scroll de más y, al
                  // bajarlos, la tarjeta se metía bajo la barra fija (fallo 2 del móvil, 2026-11-05).
                  ? 'mx-auto max-w-full px-3 sm:max-w-7xl sm:px-6 lg:px-8'
                  : 'mx-auto max-w-full px-3 pb-16 sm:max-w-7xl sm:px-6 sm:pb-0 lg:px-8'
          }
        >
          <Suspense fallback={<RouteFallback />}>
          <Routes>
        <Route
          path="/"
          element={
            user ? (
              <Navigate to="/dashboard" replace />
            ) : (
              <ErrorBoundary fallbackTitle="Error al cargar la portada" fallbackMessage="Recarga la pagina para volver a intentarlo.">
                <PublicHomePage />
              </ErrorBoundary>
            )
          }
        />
        <Route
          path="/marbella"
          element={
            <ErrorBoundary fallbackTitle="Error al cargar Marbella" fallbackMessage="Recarga la pagina para volver a intentarlo.">
              <MarbellaLandingPage />
            </ErrorBoundary>
          }
        />
        <Route
          path="/costa-del-sol"
          element={
            <ErrorBoundary fallbackTitle="Error al cargar Costa del Sol" fallbackMessage="Recarga la pagina para volver a intentarlo.">
              <CostaDelSolLandingPage />
            </ErrorBoundary>
          }
        />
        <Route path="/privacidad" element={<PrivacyPage />} />
        <Route path="/terminos" element={<TermsPage />} />
        <Route path="/cookies" element={<CookiesPage />} />
        <Route
          path="/para-jardineros"
          element={
            <ErrorBoundary fallbackTitle="Error al cargar la pagina profesional" fallbackMessage="Recarga la pagina para volver a intentarlo.">
              <GardenersLandingPage />
            </ErrorBoundary>
          }
        />
        <Route 
          path="/dashboard" 
          element={
            <ProtectedRoute>
              {(() => {
                if (accountRole === 'admin') {
                  return <Navigate to="/admin/dashboard" replace />;
                }

                // Empleado de una empresa: su panel es /mi-trabajo (F3.3).
                if (accountRole === 'employee') {
                  return <Navigate to="/mi-trabajo" replace />;
                }

                if (movedPage) return movedPage;

                const gardenerIntent = isGardenerAccount || (applicationStatus === 'pending' || applicationStatus === 'active' || applicationStatus === 'denied');

                if (gardenerIntent) {
                  const home = professionalHome({ applicationStatus, statusLoaded, isTeam });
                  if (home === 'loading') {
                    return (
                      <ErrorBoundary fallbackTitle="Cargando panel" fallbackMessage="Cargando información del perfil...">
                        <div className="flex items-center justify-center min-h-[50vh]">
                          <div className="text-center">
                            <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-green-600 mx-auto"></div>
                            <p className="mt-4 text-gray-600">Cargando estado...</p>
                          </div>
                        </div>
                      </ErrorBoundary>
                    );
                  }
                  // Con equipo (al menos un empleado activo) el panel es el de equipo (D31).
                  if (home === 'team') return <Navigate to="/empresa" replace />;
                  if (home === 'individual') {
                    return (
                      <ErrorBoundary fallbackTitle="Algo ha fallado en el panel" fallbackMessage="Estamos trabajando para solucionarlo.">
                        <TodayPage />
                      </ErrorBoundary>
                    );
                  }
                  // Redirección declarativa como respaldo al useEffect de redirección estricta.
                  if (home === 'status') return <Navigate to="/status" replace />;
                  // Sin enviar (draft o nada): a /apply.
                  return <Navigate to="/apply" replace />;
                }

                // Rol de Cliente
                // Invitación de empresa a medias (se registró desde el enlace y acaba de
                // confirmar el correo): se retoma antes que nada.
                const pendingInvitation = accountRole === 'client' ? readPendingInvitation() : null;
                if (pendingInvitation) {
                  return <Navigate to={invitationPath(pendingInvitation)} replace />;
                }
                const skipBookingResumeRedirect =
                  Boolean((location.state as { skipBookingResumeRedirect?: boolean } | null)?.skipBookingResumeRedirect);
                if (!skipBookingResumeRedirect && hasWizardResume({ userId: user?.id, allowAnonFallback: true })) {
                  return <Navigate to="/reservar" replace />;
                }
                return (
                  <ErrorBoundary fallbackTitle="Algo ha fallado en el panel" fallbackMessage="Estamos trabajando para solucionarlo. Puedes reintentar o volver atrás.">
                    <ClientBookingLauncher />
                  </ErrorBoundary>
                );
              })()}
            </ProtectedRoute>
          } 
        />
        <Route 
          path="/status" 
          element={
            <ProtectedRoute>
                <GardenerStatusPage 
                    status={applicationStatus === 'denied' ? 'denied' : 'pending'} 
                    denialReason={denialReason} 
                    onRefresh={() => loadApplicationStatus({ strict: true })}
                />
            </ProtectedRoute>
          } 
        />
        <Route 
          path="/reserva" 
          element={
            <BookingProvider>
              <ErrorBoundary fallbackTitle="Error en la reserva" fallbackMessage="Si el problema persiste, vuelve al paso anterior y reintenta.">
                <BookingFlow />
              </ErrorBoundary>
            </BookingProvider>
          } 
        />
        <Route 
          path="/reserva/confirmacion" 
          element={
            <BookingProvider>
              <ErrorBoundary fallbackTitle="Error en la confirmación" fallbackMessage="Si el problema persiste, vuelve a la reserva y reintenta.">
                <ConfirmationPage />
              </ErrorBoundary>
            </BookingProvider>
          } 
        />
        <Route 
          path="/reservar" 
          element={
            <BookingProvider>
              <ErrorBoundary fallbackTitle="Error en la reserva" fallbackMessage="Si el problema persiste, vuelve al paso anterior y reintenta.">
                <BookingFlow />
              </ErrorBoundary>
            </BookingProvider>
          } 
        />
        <Route 
          path="/reserva/checkout" 
          element={
            <ErrorBoundary fallbackTitle="Error en el checkout" fallbackMessage="Si el problema persiste, vuelve a la reserva y reintenta.">
              <LegacyCheckoutRedirect />
            </ErrorBoundary>
          } 
        />
        <Route 
          path="/reservar/checkout" 
          element={
            <ErrorBoundary fallbackTitle="Error en el checkout" fallbackMessage="Si el problema persiste, vuelve a la reserva y reintenta.">
              <LegacyCheckoutRedirect />
            </ErrorBoundary>
          } 
        />
        {/* Ruta /service/:serviceId retirada (paso 11). Solo se llegaba a ella desde
            ServiceCatalog, que ya estaba huérfano, y la pantalla mostraba un
            "4.8 (127 reseñas)" escrito a mano: prueba social inventada, con las reseñas
            reales viviendo en otro sitio. Un enlace de más y se publicaba. */}
        <Route 
          path="/reservar/:gardenerId" 
          element={
            <ErrorBoundary fallbackTitle="Error al cargar el perfil público" fallbackMessage="Vuelve a intentar desde el QR o el enlace.">
              <GardenerPublicProfile />
            </ErrorBoundary>
          } 
        />
        <Route 
          path="/booking" 
          element={
            <ErrorBoundary fallbackTitle="Error en la reserva" fallbackMessage="Si el problema persiste, vuelve al paso anterior y reintenta.">
              <LegacyBookingRedirect />
            </ErrorBoundary>
          } 
        />
        {/* Las valoraciones del cliente. El profesional tiene las suyas en su panel, así que
            esta ruta es solo para clientes. */}
        <Route
          path="/valoraciones"
          element={
            <ProtectedRoute>
              {accountRole === 'employee' ? <Navigate to="/mi-trabajo" replace /> : <ClientReviews />}
            </ProtectedRoute>
          }
        />
        <Route 
          path="/bookings" 
          element={
            <ProtectedRoute>
              {/* Lista distinta según el tipo de cuenta (profiles.role) */}
              {(() => {
                if (accountRole === 'admin') {
                  return <Navigate to="/admin/dashboard" replace />;
                }
                // QA-030: un empleado no tiene «reservas» de cliente: su trabajo está en /mi-trabajo.
                if (accountRole === 'employee') {
                  return <Navigate to="/mi-trabajo" replace />;
                }
                if (isGardenerAccount) {
                  if (applicationStatus !== 'active') {
                    return (
                      <div className="max-w-2xl mx-auto p-8 text-center">
                        <h2 className="text-xl font-semibold text-gray-900 mb-2">Funcionalidad no disponible</h2>
                        <p className="text-gray-700">Tu solicitud de jardinero aún no ha sido aprobada. Podrás gestionar tus reservas cuando sea aceptada.</p>
                      </div>
                    );
                  }
                  return <AgendaPage />;
                }
                return <BookingsList />;
              })()}
            </ProtectedRoute>
          } 
        />
        <Route path="/solicitudes" element={<ProtectedRoute>{professionalOnly(<RequestsPage />)}</ProtectedRoute>} />
        <Route path="/mi-horario" element={<ProtectedRoute>{professionalOnly(<SchedulePage />)}</ProtectedRoute>} />
        <Route path="/mi-negocio/*" element={<ProtectedRoute>{professionalOnly(<BusinessRoutes />)}</ProtectedRoute>} />
        <Route path="/solicitudes/:id" element={<ProtectedRoute>{professionalOnly(<RequestPage />)}</ProtectedRoute>} />
        <Route path="/trabajos/:id" element={<ProtectedRoute>{professionalOnly(<JobPage />)}</ProtectedRoute>} />
        <Route 
          path="/chat" 
          element={
            <ProtectedRoute>
              <ChatList />
            </ProtectedRoute>
          } 
        />
        {/* Rutas /debug-maps y /debug-roles retiradas (paso 10).
            Estaban gateadas por DEV+localhost, pero con un bypass por variable de entorno
            (VITE_ENABLE_DEBUG_ROUTES): una variable mal puesta en Vercel las reabría en
            producción, y RoleDebug podía CREAR perfiles en la base de datos desde el
            navegador. Además, al importarse de forma estática, su código viajaba en el
            bundle de todos los clientes aunque la ruta nunca fuera accesible. */}
        <Route
          path="/role-monitor" 
          element={
            <AdminRoute allowInDevelopment={true}>
              <RoleMonitor />
            </AdminRoute>
          } 
        />
        <Route path="/empresa" element={<ProtectedRoute>{movedPage ?? <CompanyHomePage />}</ProtectedRoute>} />
        {/* Direcciones de antes del menú único: salen en correos y avisos ya enviados. */}
        {['solicitudes', 'configuracion', 'resenas', 'horario'].map((path) => (
          <Route key={path} path={`/empresa/${path}`} element={<ProtectedRoute>{professionalOnly(movedPage ?? <CompanyHomePage />)}</ProtectedRoute>} />
        ))}
        <Route path="/empresa/solicitud" element={<ProtectedRoute><CompanyApplicationPage /></ProtectedRoute>} />
        <Route path="/empresa/estado" element={<ProtectedRoute><CompanyStatusPage /></ProtectedRoute>} />
        <Route path="/empresa/equipo/:memberId/horario" element={<ProtectedRoute><CompanyMemberSchedulePage /></ProtectedRoute>} />
        <Route path="/mi-trabajo/horario" element={<ProtectedRoute><EmployeeSchedulePage /></ProtectedRoute>} />
        {/* Pública a propósito: quien recibe la invitación puede no tener cuenta todavía. */}
        <Route path="/invitacion" element={<InvitationAcceptPage />} />
        <Route path="/mi-trabajo/bienvenida" element={<ProtectedRoute><EmployeeWelcomePage /></ProtectedRoute>} />
        <Route path="/mi-trabajo" element={<ProtectedRoute><EmployeeHomePage /></ProtectedRoute>} />
        <Route path="/activar" element={<ProtectedRoute><ActivationWizardPage /></ProtectedRoute>} />
        <Route 
          path="/apply" 
          element={
            <ProtectedRoute>
              <GardenerApplicationWizard />
            </ProtectedRoute>
          } 
        />
        <Route 
          path="/account" 
          element={
            <ProtectedRoute>
              <ErrorBoundary fallbackTitle="Error en Mi Cuenta" fallbackMessage="Intenta reintentar más tarde.">
                <MyAccount />
              </ErrorBoundary>
            </ProtectedRoute>
          } 
        />
        {/* Aquí había una segunda <Route path="/">: inalcanzable, porque React Router se queda
            con la primera coincidencia y la raíz ya está declarada arriba (línea ~243).
            Además contradecía a aquella: esta mandaba siempre a /dashboard, mientras que la
            que sí manda distingue entre visitante y usuario con sesión. */}
        <Route path="/auth" element={<AuthForm />} />
        <Route path="/auth/callback" element={<AuthCallbackPage />} />
        <Route path="/reset-password" element={<ResetPassword />} />
        {/* Publica a proposito: es el enlace de un clic del correo de confirmacion, y tiene
            que funcionar aunque el cliente no tenga sesion abierta en el movil. */}
        <Route path="/confirmar-servicio" element={<ConfirmServicePage />} />
        {/* Servicios por presupuesto: lo abre el cliente que lo pidió o el profesional que contesta. */}
        <Route path="/presupuestos/:id" element={<ProtectedRoute><QuoteRequestPage /></ProtectedRoute>} />
        <Route path="/presupuestos/:id/reservar" element={<ProtectedRoute><QuoteSchedulePage /></ProtectedRoute>} />
        <Route path="/presupuestos/:id/otro" element={<ProtectedRoute><QuoteResendPage /></ProtectedRoute>} />
        <Route
          path="/incidencias/:bookingId"
          element={
            <ProtectedRoute>
              <BookingIncidentPage />
            </ProtectedRoute>
          }
        />
        {/* Comodín: cualquier URL que no coincida con nada. Sin esto, una dirección mal
            escrita dejaba la pantalla en blanco, sin explicación ni salida. */}
        <Route path="*" element={<NotFoundPage />} />
        </Routes>
        </Suspense>
        </main>
      )}
      {/* QA-187: tampoco sobre la incidencia (formulario de un solo paso con su propio botón de enviar). */}
      {shouldShowBottomNav(location.pathname, Boolean(user)) && <BottomNav />}
      {/* Una sola vez, a los profesionales que ya conocían el menú anterior. */}
      {shouldShowBottomNav(location.pathname, Boolean(user)) && <MenuChangedNotice />}
    </div>
  );
};

function App() {
  return (
    <>
      <AppContent />
      <SessionEndedNotice />
      <Toaster position="top-right" />
      <CookieConsentBanner />
    </>
  );
}

export default App;
