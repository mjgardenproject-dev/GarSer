// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const mocks = vi.hoisted(() => ({ role: 'gardener' as string | null, isTeam: false }));

vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1', email: 'ana@correo.com' }, signOut: vi.fn() }) }));
vi.mock('../../contexts/AccountContext', () => ({ useAccount: () => ({ role: mocks.role }) }));
vi.mock('../../hooks/useProviderMode', () => ({ useProviderMode: () => ({ isTeam: mocks.isTeam }) }));
vi.mock('../../hooks/usePendingAnswers', () => ({ usePendingAnswers: () => 0 }));
vi.mock('../../hooks/useUnreadChats', () => ({ useUnreadChats: () => 0 }));
vi.mock('../../hooks/useStickyHeight', () => ({
  HEADER_PAD_VAR: '--app-header-pad', NAVBAR_HEIGHT_VAR: '--app-navbar-h', usePublishStickyHeight: () => undefined,
}));
vi.mock('../common/GarserLogo', () => ({ default: () => <span>GarSer</span> }));

import Navbar from './Navbar';

const at = (path: string, status: 'pending' | 'active' | 'denied' | null = 'active') =>
  render(<MemoryRouter initialEntries={[path]}><Navbar applicationStatus={status} /></MemoryRouter>);

describe('Navbar · etiqueta y menú según el modo (D31)', () => {
  beforeEach(() => { mocks.role = 'gardener'; mocks.isTeam = false; });
  afterEach(cleanup);

  it('un profesional individual lleva la etiqueta de siempre: «Jardinero»', () => {
    at('/dashboard');
    expect(screen.getAllByText('Jardinero').length).toBeGreaterThan(0);
    expect(screen.queryByText('Empresa')).toBeNull();
  });

  it('con equipo la etiqueta es «Empresa»; sin él, jamás', () => {
    mocks.isTeam = true;
    at('/empresa');
    expect(screen.getAllByText('Empresa').length).toBeGreaterThan(0);
    expect(screen.queryByText('Jardinero')).toBeNull();
  });

  it('solicitud pendiente o rechazada: la etiqueta lo dice y no habla de empresa, aunque el modo sea equipo', () => {
    mocks.isTeam = true;
    at('/status', 'pending');
    expect(screen.getAllByText('Jardinero (pendiente)').length).toBeGreaterThan(0);
    expect(screen.queryByText('Empresa')).toBeNull();
    cleanup();
    at('/status', 'denied');
    expect(screen.getAllByText('Jardinero (no aceptado)').length).toBeGreaterThan(0);
  });

  it('el profesional no ve las «Valoraciones» del cliente (las suyas están en «Mi negocio»); el cliente sí', () => {
    at('/dashboard');
    fireEvent.click(screen.getByRole('button', { name: /menú|Menu/i }));
    expect(screen.queryByText('Valoraciones')).toBeNull();
    cleanup();
    mocks.role = 'client';
    at('/dashboard', null);
    fireEvent.click(screen.getByRole('button', { name: /menú|Menu/i }));
    expect(screen.getAllByText('Valoraciones').length).toBeGreaterThan(0);
  });

  it('QA-030 · un empleado solo ve lo suyo (Mi trabajo, Mi horario, Mi cuenta), nada de cliente', () => {
    mocks.role = 'employee';
    at('/mi-trabajo', null);
    fireEvent.click(screen.getByRole('button', { name: /menú|Menu/i }));
    for (const label of ['Mi trabajo', 'Mi horario', 'Mi Cuenta']) {
      expect(screen.getAllByText(label).length).toBeGreaterThan(0);
    }
    for (const label of ['Dashboard', 'Reservas', 'Chat', 'Valoraciones']) {
      expect(screen.queryByText(label)).toBeNull();
    }
  });

  it('QA-030 · las rutas del empleado llevan a su sitio', () => {
    mocks.role = 'employee';
    at('/mi-trabajo', null);
    fireEvent.click(screen.getByRole('button', { name: /menú|Menu/i }));
    expect(screen.getAllByText('Mi horario').length).toBeGreaterThan(0);
  });

  it('el profesional tiene arriba el mismo menú que abajo, con lo suyo marcado', () => {
    at('/mi-negocio/zona');
    const labels = ['Hoy', 'Agenda', 'Chat', 'Mi negocio'];
    for (const label of labels) expect(screen.getAllByRole('button', { name: label }).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Dashboard' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Mi negocio' })[0].className).toContain('bg-green-100');
    expect(screen.getAllByRole('button', { name: 'Hoy' })[0].className).not.toContain('bg-green-100');
  });

  it('en el móvil, el profesional aprobado no tiene «Salir» arriba; quien espera aprobación, sí', () => {
    at('/dashboard');
    expect(screen.getByRole('button', { name: 'Cerrar sesión' }).className).toContain('hidden sm:flex');
    cleanup();
    at('/status', 'pending');
    expect(screen.getByRole('button', { name: 'Cerrar sesión' }).className).not.toContain('hidden');
  });
});
