import React, { useRef, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { LogOut, User, Calendar, CalendarClock, Briefcase, MessageCircle, Menu, Shield, Settings, Star } from 'lucide-react';
import { useNavigate, useLocation } from 'react-router-dom';
import { isAdminRole } from '../../lib/adminAccess';
import { useAccount } from '../../contexts/AccountContext';
import { useProviderMode } from '../../hooks/useProviderMode';
import { isNavItemActive } from '../../utils/navActive';
import { useUnreadChats } from '../../hooks/useUnreadChats';
import { usePendingAnswers } from '../../hooks/usePendingAnswers';
import { professionalNav } from './professionalNav';
import GarserLogo from '../common/GarserLogo';
import { HEADER_PAD_VAR, NAVBAR_HEIGHT_VAR, usePublishStickyHeight } from '../../hooks/useStickyHeight';

interface NavbarProps {
  applicationStatus?: 'pending' | 'active' | 'denied' | null;
}

const Navbar: React.FC<NavbarProps> = ({ applicationStatus: propStatus }) => {
  const { user, signOut } = useAuth();
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  // Tipo de cuenta compartido (profiles.role); antes el Navbar hacía su propia consulta.
  const { role: userRole } = useAccount();
  // Modo del profesional (D31): en equipo el panel está en /empresa y la etiqueta es la de empresa.
  const { isTeam } = useProviderMode();
  const unreadChats = useUnreadChats();
  
  // Use prop if available, otherwise default to null (or we could keep local state if prop is undefined)
  // Since App always passes it, we can rely on prop.
  const applicationStatus = propStatus;

  const navigate = useNavigate();
  const location = useLocation();

  // La barra de cada pantalla (AppHeader) se pega justo debajo de esta: ver useStickyHeight.ts.
  // El margen del notch ya lo pone esta barra, así que el AppHeader no lo repite.
  const navRef = useRef<HTMLElement>(null);
  usePublishStickyHeight(navRef, NAVBAR_HEIGHT_VAR, { [HEADER_PAD_VAR]: '0px' });

  const handleSignOut = async () => {
    try {
      await signOut();
      // Redirigir explícitamente a /auth para evitar que / redirija a /dashboard
      navigate('/auth');
    } catch (error) {
      console.error('Error signing out:', error);
    }
  };

  const isAdmin = isAdminRole(userRole);
  
  const isEmployee = userRole === 'employee';
  const showRoleBadge = isAdmin || isEmployee || applicationStatus === 'pending' || applicationStatus === 'active' || applicationStatus === 'denied';
  const roleBadgeLabel = isAdmin
    ? 'Admin'
    : isEmployee
      ? 'Empleado'
    : applicationStatus === 'pending'
      ? 'Jardinero (pendiente)'
      : applicationStatus === 'active'
        ? (isTeam ? 'Empresa' : 'Jardinero')
        : applicationStatus === 'denied'
          ? 'Jardinero (no aceptado)'
          : '';
          
  // Alta en curso (jardinero o empresa, F3.2): sin menú, igual que hasta ahora /apply y /status.
  const isApplyPage = location.pathname === '/apply' || location.pathname === '/empresa/solicitud';
  const isStatusPage = location.pathname === '/status' || location.pathname === '/empresa/estado';
  
  // Logic to hide nav:
  // 1. If user is gardener and NOT active -> Hide
  // 2. If on apply page and not admin -> Hide (legacy, but consistent)
  // 3. If on status page -> Hide
  const isGardener = userRole === 'gardener';
  const isGardenerPendingOrDraft = isGardener && applicationStatus !== 'active';
  
  const shouldHideNav = !isAdmin && (
    (isGardener && isGardenerPendingOrDraft) || 
    isApplyPage || 
    isStatusPage
  );

  const handleLogoClick = () => {
    if (shouldHideNav) return;
    navigate(user ? '/dashboard' : '/');
  };

  // Un empleado solo ve lo suyo (QA-030): antes el menú era el del cliente, con «Reservas → Empezar la primera»
  // que abría el embudo de reserva, Chat y Valoraciones. Es el mismo menú que su barra inferior (BottomNav).
  const employeeItems = [
    { path: '/mi-trabajo', label: 'Mi trabajo', icon: Briefcase },
    { path: '/mi-trabajo/horario', label: 'Mi horario', icon: CalendarClock },
    { path: '/account', label: 'Mi Cuenta', icon: Settings },
  ];

  // El profesional aprobado tiene en el móvil el menú de abajo: ni desplegable ni «Salir» arriba (está en «Cuenta
  // y avisos»). Entre 640 y 768 px no hay menú de abajo, así que ahí el desplegable sigue.
  const isActivePro = isGardener && !shouldHideNav;
  const toAnswer = usePendingAnswers(isActivePro);

  const navItems = isActivePro ? professionalNav({ toAnswer, unreadChats }) : user && !shouldHideNav && isEmployee ? employeeItems : user && !shouldHideNav ? [
    { path: '/dashboard', label: 'Dashboard', icon: User },
    { path: '/bookings', label: 'Reservas', icon: Calendar },
    { path: '/chat', label: 'Chat', icon: MessageCircle, badge: unreadChats },
    ...(!isAdmin ? [{ path: '/valoraciones', label: 'Valoraciones', icon: Star }] : []),
    { path: '/account', label: 'Mi Cuenta', icon: Settings },
    ...(isAdmin ? [{ path: '/admin/applications', label: 'Solicitudes', icon: Shield }] as any[] : [])
  ] : [];

  return (
    <nav
      ref={navRef}
      className="sticky top-0 z-40 bg-white shadow-lg border-b border-gray-200"
      style={{ paddingTop: 'env(safe-area-inset-top)' }}
    >
      <div className="max-w-full sm:max-w-7xl mx-auto px-3 sm:px-6 lg:px-8">
        {/* Ancho repartido sin desbordar la página: logo y acciones no encogen; el email cede
            primero (shrink-[100] + truncate) y después la fila de enlaces. El mx-auto de los
            enlaces los centra igual que hacía justify-between. */}
        <div className="flex items-center gap-3 h-16">
          {/* Sin flex-shrink-0 este contenedor se encogía a 0 px y el logo pisaba «Dashboard». */}
          <div className="flex flex-shrink-0 items-center">
            <button
              onClick={handleLogoClick}
              className={`flex-shrink-0 flex items-center focus:outline-none ${shouldHideNav ? 'cursor-default' : ''}`}
              aria-label="Ir al inicio"
            >
              <GarserLogo className="h-8 w-auto" textClassName="ml-2 text-xl font-bold text-gray-900" />
            </button>
          </div>

          {/* Navegación desktop. En tablet (md) los enlaces van sin icono y más juntos para
              caber junto al logo; los iconos vuelven en lg. min-w-0 + overflow-x-auto: si aun
              así no caben, la fila se desplaza dentro de la barra en vez de ensanchar la página. */}
          <div className="hidden md:block min-w-0 mx-auto">
            <div className="flex items-center gap-1 lg:gap-2 overflow-x-auto py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {navItems.map((item) => {
                const Icon = item.icon;
                const isActive = isNavItemActive(item.path, location.pathname);
                return (
                  <button
                    key={item.path}
                    onClick={() => navigate(item.path)}
                    className={`flex flex-shrink-0 items-center whitespace-nowrap px-1.5 lg:px-3 py-2 rounded-md text-sm font-medium transition-colors ${
                      isActive
                        ? 'bg-green-100 text-green-700'
                        : 'text-gray-600 hover:text-green-600 hover:bg-green-50'
                    }`}
                  >
                    <Icon className="hidden lg:block w-4 h-4 mr-2" />
                    {item.label}
                    {!!(item as { badge?: number }).badge && (
                      <span className="ml-1.5 min-w-[18px] h-[18px] px-1 bg-emerald-700 text-white text-[10px] font-bold rounded-full inline-flex items-center justify-center">
                        {(item as { badge?: number }).badge! > 99 ? '99+' : (item as { badge?: number }).badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* El email solo se muestra en pantallas anchas (xl) y se recorta con «…» (completo en
              el title); por debajo se ve en el menú móvil. */}
          <span
            className="hidden xl:block min-w-0 max-w-[14rem] shrink-[100] truncate text-sm font-medium text-gray-600"
            title={user?.email}
          >
            {user?.email}
          </span>

          {/* Acciones derecha */}
          <div className="ml-auto md:ml-0 flex flex-shrink-0 items-center gap-2 lg:gap-3">
            {showRoleBadge && (
              <span className="hidden sm:inline-block whitespace-nowrap px-2 py-1 bg-green-100 text-green-700 rounded-full text-xs">
                {roleBadgeLabel}
              </span>
            )}
            {user ? (
              <button
                onClick={handleSignOut}
                aria-label="Cerrar sesión"
                title="Cerrar sesión"
                className={`${isActivePro ? 'hidden sm:flex' : 'flex'} items-center px-2 lg:px-3 py-2 text-sm font-medium text-gray-600 hover:text-red-600 hover:bg-red-50 rounded-md transition-colors`}
              >
                <LogOut className="w-4 h-4 lg:mr-2" />
                <span className="hidden lg:inline">Salir</span>
              </button>
            ) : (
              <button
                onClick={() => navigate('/auth')}
                className="bg-emerald-700 hover:bg-emerald-800 text-white py-2 px-4 text-sm rounded-xl font-bold shadow-lg shadow-emerald-700/20 transform transition-all duration-200 hover:scale-[1.02] active:scale-[0.98] focus:ring-2 focus:ring-green-500 focus:ring-offset-2"
                aria-label="Iniciar sesión"
              >
                Iniciar sesión
              </button>
            )}
            {/* Botón menú móvil */}
            {user && (
              <button
                className={`${isActivePro ? 'hidden sm:block' : ''} md:hidden p-2 rounded-md text-gray-700 hover:bg-gray-100`}
                aria-label="Abrir menú"
                onClick={() => setIsMobileMenuOpen(v => !v)}
              >
                <Menu className="w-5 h-5" />
              </button>
            )}
          </div>
        </div>

        {/* Menú móvil desplegable */}
        {isMobileMenuOpen && (
          <div className="md:hidden absolute left-0 right-0 top-16 bg-white border-t border-gray-200 shadow-md z-40">
            <div className="px-4 py-3 space-y-2">
              {navItems.map((item) => {
                const Icon = item.icon;
                const isActive = isNavItemActive(item.path, location.pathname);
                return (
                  <button
                    key={item.path}
                    onClick={() => { setIsMobileMenuOpen(false); navigate(item.path); }}
                    className={`w-full flex items-center px-3 py-2 rounded-md text-sm font-medium transition-colors ${
                      isActive ? 'bg-green-100 text-green-700' : 'text-gray-700 hover:text-green-700 hover:bg-green-50'
                    }`}
                  >
                    <Icon className="w-4 h-4 mr-2" />
                    {item.label}
                    {!!(item as { badge?: number }).badge && (
                      <span className="ml-auto min-w-[18px] h-[18px] px-1 bg-emerald-700 text-white text-[10px] font-bold rounded-full inline-flex items-center justify-center">
                        {(item as { badge?: number }).badge! > 99 ? '99+' : (item as { badge?: number }).badge}
                      </span>
                    )}
                  </button>
                );
              })}
              {/* break-words: un email largo sin guiones no cabía y ensanchaba la página. */}
              <div className="mt-2 text-xs text-gray-500 break-words">
                <span className="font-medium">{user?.email}</span>
                {showRoleBadge && (
                  <span className="ml-2 px-2 py-1 bg-green-100 text-green-700 rounded-full">
                    {roleBadgeLabel}
                  </span>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </nav>
  );
};

export default Navbar;
