// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import ServiceItem from './ServiceItem';

const service = { id: 's1', name: 'Poda de setos' } as never;
const base = { service, hasError: false, onToggle: vi.fn(), onConfigClick: vi.fn() };

describe('ServiceItem (fallo 7.1: el círculo mudo pasa a «Activar»)', () => {
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('sin configurar: botón «Activar» claro + pista de que falta el precio', () => {
    render(<ServiceItem {...base} isActive={false} canActivate={false} />);
    expect(screen.getByRole('button', { name: /primero hay que configurar su precio/ }).getAttribute('data-state')).toBe('locked');
    expect(screen.getByText('Pon tu precio para poder activarlo')).toBeTruthy();
  });

  it('configurado y apagado: «Activar» oscuro + «Precio puesto. Falta activarlo»', () => {
    render(<ServiceItem {...base} isActive={false} canActivate />);
    expect(screen.getByRole('button', { name: 'Activar Poda de setos' }).getAttribute('data-state')).toBe('ready');
    expect(screen.getByText('Precio puesto. Falta activarlo')).toBeTruthy();
  });

  it('activo: verde «Activado»', () => {
    render(<ServiceItem {...base} isActive canActivate />);
    expect(screen.getByRole('button', { name: /activado/ }).getAttribute('data-state')).toBe('active');
  });

  it('el botón activa/desactiva y el resto de la fila abre el precio, cada uno lo suyo', () => {
    render(<ServiceItem {...base} isActive={false} canActivate />);
    fireEvent.click(screen.getByRole('button', { name: 'Activar Poda de setos' }));
    expect(base.onToggle).toHaveBeenCalledTimes(1);
    expect(base.onConfigClick).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /^Poda de setos.*Cambiar precio/ }));
    expect(base.onConfigClick).toHaveBeenCalledTimes(1);
    expect(base.onToggle).toHaveBeenCalledTimes(1);
  });

  it('enseña el precio; sin él invita a ponerlo', () => {
    render(<ServiceItem {...base} isActive canActivate price="Desde 3 €/m" />);
    expect(screen.getByText('Desde 3 €/m')).toBeTruthy();
    cleanup();
    render(<ServiceItem {...base} isActive={false} canActivate={false} />);
    expect(screen.getByRole('button', { name: /Poner precio/ })).toBeTruthy();
  });

  // QA-044: en una cuenta con equipo, activo pero sin nadie que lo haga no se puede reservar.
  it('activo en un equipo sin nadie asignado: dice qué falta y no promete reservas', () => {
    render(<ServiceItem {...base} isActive canActivate noTeamMember />);
    expect(screen.getByText(/nadie de tu equipo lo hace/)).toBeTruthy();
    expect(screen.getByText(/Asígnalo en «Equipo»/)).toBeTruthy();
  });

  it('fitosanitarios sin nadie: además dice que hace falta el carnet aprobado', () => {
    render(<ServiceItem {...base} service={{ id: 'p', name: 'Servicios fitosanitarios' } as never} isActive canActivate noTeamMember />);
    expect(screen.getByText(/carnet fitosanitario aprobado/)).toBeTruthy();
  });

  it('QA-181: servicio que GarSer ha pausado: no promete reservas y lo explica', () => {
    render(<ServiceItem {...base} service={{ id: 'x', name: 'Poda de palmeras', is_active: false } as never} isActive canActivate />);
    expect(screen.getByText(/GarSer ha pausado este servicio/)).toBeTruthy();
  });
});

describe('ServiceItem · por presupuesto', () => {
  afterEach(cleanup);
  const quote = { id: 's2', name: 'Servicios fitosanitarios', booking_mode: 'quote', quote_options: { requires_license: true } } as never;

  it('activado y completo: recibe solicitudes, no reservas directas', () => {
    render(<ServiceItem {...base} service={quote} isActive canActivate />);
    expect(screen.getByText(/Por presupuesto: los clientes te mandan fotos/)).toBeTruthy();
  });
  it('activado sin precio por hora: dice qué falta', () => {
    render(<ServiceItem {...base} service={quote} isActive canActivate={false} />);
    expect(screen.getByText(/pon tu precio por hora/)).toBeTruthy();
  });
  it('activado sin carnet: no promete solicitudes', () => {
    render(<ServiceItem {...base} service={quote} isActive canActivate licenseMissing />);
    expect(screen.getByText(/no te llegan solicitudes/)).toBeTruthy();
  });
});
