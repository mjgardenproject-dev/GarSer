// Qué entrada del menú está marcada como la actual. Las pantallas de dentro marcan la entrada desde la que se
// abren: sin esto, dentro de «Servicios y precios» el menú no diría dónde estás.
const SECTIONS: Record<string, string[]> = {
  // «Hoy»: con equipo vive en /empresa (D31), y el menú apunta a /dashboard, que redirige allí.
  '/dashboard': ['/empresa', '/solicitudes'],
  '/bookings': ['/trabajos', '/mi-horario'],
  '/mi-negocio': ['/account', '/empresa/equipo'],
};

export function isNavItemActive(itemPath: string, pathname: string): boolean {
  if (pathname === itemPath) return true;
  if (itemPath === '/mi-negocio' && pathname.startsWith('/mi-negocio/')) return true;
  return (SECTIONS[itemPath] ?? []).some((path) => pathname === path || (path !== '/empresa' && pathname.startsWith(`${path}/`)));
}
