// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

// /empresa según el modo de la cuenta (D31): con equipo, su «Hoy»; sin él (o sin ser profesional), el inicio de
// siempre; mientras se lee, espera.
const mocks = vi.hoisted(() => ({ onboarding: { loading: false, stage: 'not_company' as string } }));
vi.mock('../../hooks/useCompanyOnboarding', () => ({ useCompanyOnboarding: () => mocks.onboarding }));
vi.mock('../profesional/TodayPage', () => ({ default: () => <p>Hoy del equipo</p> }));

import CompanyHomePage from './CompanyHomePage';

const show = () => render(
  <MemoryRouter initialEntries={['/empresa']}>
    <Routes>
      <Route path="/empresa" element={<CompanyHomePage />} />
      <Route path="/dashboard" element={<p>Inicio de siempre</p>} />
    </Routes>
  </MemoryRouter>,
);

describe('/empresa según el modo', () => {
  beforeEach(() => { mocks.onboarding = { loading: false, stage: 'not_company' }; });
  afterEach(cleanup);

  it('sin equipo vuelve al inicio de siempre', () => {
    show();
    expect(screen.getByText('Inicio de siempre')).toBeTruthy();
  });
  it('mientras se lee el modo espera, sin saltar a ningún sitio', () => {
    mocks.onboarding = { loading: true, stage: 'not_company' };
    show();
    expect(screen.queryByText('Inicio de siempre')).toBeNull();
    expect(screen.getByLabelText('Cargando')).toBeTruthy();
  });
  it('con equipo enseña «Hoy»', () => {
    mocks.onboarding = { loading: false, stage: 'approved' };
    show();
    expect(screen.getByText('Hoy del equipo')).toBeTruthy();
  });
});
