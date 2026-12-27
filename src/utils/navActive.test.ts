import { describe, expect, it } from 'vitest';
import { isNavItemActive } from './navActive';

const ITEMS = ['/dashboard', '/bookings', '/chat', '/mi-negocio'];
const activeAt = (path: string) => ITEMS.filter((item) => isNavItemActive(item, path));

describe('isNavItemActive', () => {
  it.each([
    ['/dashboard', '/dashboard'], ['/empresa', '/dashboard'], ['/solicitudes', '/dashboard'], ['/solicitudes/abc', '/dashboard'],
    ['/bookings', '/bookings'], ['/trabajos/abc', '/bookings'], ['/mi-horario', '/bookings'],
    ['/chat', '/chat'],
    ['/mi-negocio', '/mi-negocio'], ['/mi-negocio/servicios', '/mi-negocio'], ['/account', '/mi-negocio'], ['/empresa/equipo/abc/horario', '/mi-negocio'],
  ])('en %s se marca solo %s', (path, item) => {
    expect(activeAt(path)).toEqual([item]);
  });

  it('no confunde una ruta que solo empieza igual', () => {
    expect(activeAt('/empresariales')).toEqual([]);
    expect(activeAt('/mi-negocios')).toEqual([]);
  });
});
