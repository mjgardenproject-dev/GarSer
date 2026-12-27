// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ role: null as string | null, toAnswer: 0 }));

vi.mock('../../contexts/AccountContext', () => ({
  useAccount: () => ({ role: mocks.role, loading: false, refresh: vi.fn() }),
}));

vi.mock('../../hooks/useUnreadChats', () => ({
  useUnreadChats: () => 0,
}));

vi.mock('../../hooks/usePendingAnswers', () => ({ usePendingAnswers: (enabled: boolean) => (enabled ? mocks.toAnswer : 0) }));

import BottomNav from './BottomNav';

const renderNav = (path = '/') =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <BottomNav />
    </MemoryRouter>,
  );
const active = () => screen.getAllByRole('button').filter((b) => b.getAttribute('data-active') === 'true').map((b) => b.textContent);

describe('BottomNav', () => {
  beforeEach(() => { mocks.toAnswer = 0; });
  afterEach(() => cleanup());

  it('un cliente ve «Inicio»', () => {
    mocks.role = 'client';
    renderNav();
    expect(screen.getByText('Inicio')).toBeTruthy();
    expect(screen.queryByText('Hoy')).toBeNull();
  });

  it('sin rol legible se trata como cliente', () => {
    mocks.role = null;
    renderNav();
    expect(screen.getByText('Inicio')).toBeTruthy();
  });

  it('un profesional tiene Hoy, Agenda, Chat y Mi negocio, y se marca dónde está', () => {
    mocks.role = 'gardener';
    renderNav('/dashboard');
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Hoy', 'Agenda', 'Chat', 'Mi negocio']);
    expect(active()).toEqual(['Hoy']);
    for (const [path, item] of [['/empresa', 'Hoy'], ['/bookings', 'Agenda'], ['/mi-negocio/servicios', 'Mi negocio'], ['/account', 'Mi negocio']]) {
      cleanup();
      renderNav(path);
      expect(active()).toEqual([item]);
    }
  });

  it('«Hoy» lleva el número de lo que queda por contestar', () => {
    mocks.role = 'gardener';
    mocks.toAnswer = 2;
    renderNav('/chat');
    expect(screen.getByRole('button', { name: 'Hoy (2 por contestar)' })).toBeTruthy();
  });

  it('un empleado tiene su propia barra: Mi trabajo, Horario y Cuenta', () => {
    mocks.role = 'employee';
    renderNav('/mi-trabajo');
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Mi trabajo', 'Horario', 'Cuenta']);
  });
});
