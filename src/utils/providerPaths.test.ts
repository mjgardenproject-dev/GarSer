import { describe, expect, it } from 'vitest';
import { licensePathFor } from '../../supabase/functions/_shared/licenseEmailCopy';
import { legacyProviderPath, setupTargetPath } from './providerPaths';

describe('direcciones antiguas del panel (correos y avisos ya enviados)', () => {
  it.each([
    ['/dashboard?tab=requests', '/solicitudes'],
    ['/dashboard?tab=services', '/mi-negocio/servicios'],
    ['/dashboard?tab=coverage', '/mi-negocio/zona'],
    ['/dashboard?tab=personal', '/mi-negocio/perfil'],
    ['/empresa?tab=agenda', '/bookings'],
    ['/empresa?tab=team', '/mi-negocio/equipo'],
    ['/empresa?tab=marketing', '/mi-negocio/clientes'],
    ['/empresa?tab=company', '/mi-negocio/perfil'],
    ['/empresa/solicitudes', '/solicitudes'],
    ['/empresa/configuracion', '/mi-negocio/servicios'],
    ['/empresa/configuracion?tab=services', '/mi-negocio/servicios'],
    ['/empresa/configuracion?tab=coverage', '/mi-negocio/zona'],
    ['/empresa/configuracion?tab=personal', '/mi-negocio/perfil'],
    ['/empresa/resenas', '/mi-negocio/resenas'],
    ['/empresa/horario', '/mi-horario'],
    ['/empresa/horario?tab=recurring', '/mi-horario?tab=recurring'],
  ])('%s abre %s', (from, to) => {
    const [path, query] = from.split('?');
    expect(legacyProviderPath(path, query ? `?${query}` : '')).toBe(to);
  });

  it('las que siguen siendo suyas no se mueven', () => {
    for (const path of ['/dashboard', '/empresa', '/bookings', '/chat', '/empresa/equipo/m1/horario']) expect(legacyProviderPath(path)).toBeNull();
    expect(legacyProviderPath('/dashboard', '?tab=inventada')).toBeNull();
  });

  it('el correo del carnet del titular abre «Perfil y carnet»', () => {
    const [path, query] = licensePathFor('company_owner').split('?');
    expect(legacyProviderPath(path, `?${query}`)).toBe('/mi-negocio/perfil');
  });
});

describe('pasos de «Completa tu cuenta»', () => {
  it('cada paso lleva a su pantalla', () => {
    expect(setupTargetPath({ kind: 'profile', tab: 'services' })).toBe('/mi-negocio/servicios');
    expect(setupTargetPath({ kind: 'schedule', tab: 'recurring' })).toBe('/mi-horario?tab=recurring');
    expect(setupTargetPath({ kind: 'member_schedule', memberId: 'm1' })).toBe('/empresa/equipo/m1/horario');
    expect(setupTargetPath({ kind: 'company_license' })).toBe('/mi-negocio/perfil');
    expect(setupTargetPath({ kind: 'marketing' })).toBe('/mi-negocio/clientes');
  });
});
