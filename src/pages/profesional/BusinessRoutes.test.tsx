// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ team: false }));
vi.mock('../../lib/supabase', () => ({ supabase: {} }));
vi.mock('../../hooks/useProviderMode', () => ({ useProviderMode: () => ({ isTeam: h.team, activeEmployees: 2, pendingInvitations: 0 }) }));
vi.mock('../../hooks/useProviderSetupStatus', () => ({ useProviderSetupStatus: () => ({ status: null }) }));
vi.mock('../../components/common/InstallAppPrompt', () => ({ default: () => null }));
vi.mock('../../components/provider/ProfessionalHelpSheet', () => ({ default: () => null }));
vi.mock('../../components/gardener/ProfileSettings', () => ({ default: ({ section }: { section: string }) => <p>perfil:{section}</p> }));
vi.mock('../../components/gardener/GardenerReviews', () => ({ default: () => <p>lista de reseñas</p> }));
vi.mock('../../components/marketing/MarketingHub', () => ({ default: () => <p>materiales</p> }));
vi.mock('../../components/provider/ProviderSetupChecklist', () => ({ default: () => <p>guía</p> }));
vi.mock('./TeamPage', () => ({ default: () => <p>equipo</p> }));
vi.mock('./TeamSettings', () => ({ DispatchSettings: () => <p>ajustes de reparto</p>, CompanyDetails: () => <p>datos de empresa</p> }));

import BusinessRoutes from './BusinessRoutes';

const at = (path: string) => render(<MemoryRouter initialEntries={[path]}><Routes><Route path="/mi-negocio/*" element={<BusinessRoutes />} /></Routes></MemoryRouter>);
const links = () => screen.getAllByRole('link').map((link) => link.textContent);

describe('«Mi negocio»', () => {
  beforeEach(() => { h.team = false; });
  afterEach(cleanup);

  it('una sola lista; «Reparto de trabajos» solo con equipo', () => {
    at('/mi-negocio');
    expect(links()).toEqual(['Servicios y precios', 'Zona de trabajo', 'EquipoSolo tú', 'Reseñas', 'Conseguir clientesEnlace, QR y flyers', 'Perfil y carnet', 'Cuenta y avisosNotificaciones, contraseña y cerrar sesión']);
    expect(screen.getByRole('button', { name: 'Ayuda' })).toBeTruthy();
    cleanup();
    h.team = true;
    at('/mi-negocio');
    expect(screen.getByRole('link', { name: /Reparto de trabajos/ })).toBeTruthy();
    expect(screen.getByRole('link', { name: /2 personas contigo/ })).toBeTruthy();
  });

  it.each([
    ['servicios', 'perfil:services'], ['zona', 'perfil:coverage'], ['perfil', 'perfil:personal'], ['equipo', 'equipo'],
    ['resenas', 'lista de reseñas'], ['clientes', 'materiales'], ['completar', 'guía'],
  ])('/mi-negocio/%s abre su pantalla', async (path, text) => {
    at(`/mi-negocio/${path}`);
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.queryByText('datos de empresa')).toBeNull();
  });

  it('con equipo: reparto, y los datos de la empresa debajo del perfil', async () => {
    h.team = true;
    at('/mi-negocio/reparto');
    expect(await screen.findByText('ajustes de reparto')).toBeTruthy();
    cleanup();
    at('/mi-negocio/perfil');
    expect(await screen.findByText('datos de empresa')).toBeTruthy();
  });

  it('sin equipo, el reparto vuelve a la lista', () => {
    at('/mi-negocio/reparto');
    expect(screen.getByRole('heading', { name: 'Mi negocio' })).toBeTruthy();
  });
});
