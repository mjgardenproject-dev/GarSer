// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const h = vi.hoisted(() => ({ user: null as { id: string; created_at: string } | null, mode: {} as Record<string, unknown> }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: h.user }) }));
vi.mock('../../hooks/useProviderMode', () => ({ useProviderMode: () => h.mode }));

import MenuChangedNotice from './MenuChangedNotice';

const dialog = () => screen.queryByRole('dialog', { name: 'Hemos actualizado el menú' });

describe('MenuChangedNotice', () => {
  beforeEach(() => {
    localStorage.clear();
    h.user = { id: 'u1', created_at: '2026-11-12T22:14:59.381222Z' };
    h.mode = { loading: false, isApprovedProfessional: true };
  });
  afterEach(cleanup);

  it('sale a quien ya estaba registrado, se quita y no vuelve a salir', () => {
    render(<MenuChangedNotice />);
    for (const place of ['Hoy', 'Agenda', 'Chat', 'Mi negocio']) expect(screen.getByText(place)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Entendido' }));
    expect(dialog()).toBeNull();
    cleanup();
    render(<MenuChangedNotice />);
    expect(dialog()).toBeNull();
  });

  it('si no lo cierra, vuelve a salir; y otra cuenta en el mismo móvil también lo ve', () => {
    render(<MenuChangedNotice />);
    cleanup();
    render(<MenuChangedNotice />);
    fireEvent.click(screen.getByRole('button', { name: 'Entendido' }));
    cleanup();
    h.user = { id: 'u2', created_at: '2026-10-01T10:00:00Z' };
    render(<MenuChangedNotice />);
    expect(dialog()).toBeTruthy();
  });

  it('no sale a quien se registra después, ni a clientes, empleados o solicitudes sin aprobar, ni mientras carga', () => {
    h.user = { id: 'u3', created_at: '2026-12-31T09:00:00Z' };
    const { rerender } = render(<MenuChangedNotice />);
    expect(dialog()).toBeNull();
    h.user = { id: 'u4', created_at: '2026-10-01T10:00:00Z' };
    h.mode = { loading: false, isApprovedProfessional: false };
    rerender(<MenuChangedNotice />);
    expect(dialog()).toBeNull();
    h.mode = { loading: true, isApprovedProfessional: true };
    rerender(<MenuChangedNotice />);
    expect(dialog()).toBeNull();
  });
});
