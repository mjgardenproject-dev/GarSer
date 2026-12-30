// @vitest-environment jsdom
import React, { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { BrowserRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { useBackGuard } from './useBackGuard';

const tick = () => act(() => new Promise<void>((r) => setTimeout(r, 40)));

// Pantalla con un panel: «atrás» con cambios pregunta; sin cambios, cierra el panel.
const Screen: React.FC = () => {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [asking, setAsking] = useState(false);
  const leave = useBackGuard(open, () => (dirty ? setAsking(true) : setOpen(false)));
  return (
    <div>
      <p>{open ? 'panel abierto' : 'lista'}{asking ? ' ¿guardar?' : ''}</p>
      <button onClick={() => setOpen(true)}>abrir</button>
      <button onClick={() => setOpen(false)}>cerrar</button>
      <button onClick={() => setDirty(true)}>escribir</button>
      <button onClick={() => leave(() => navigate(-1))}>salir</button>
    </div>
  );
};
const Home: React.FC = () => { const go = useNavigate(); return <button onClick={() => go('/lista')}>entrar</button>; };

const start = async () => {
  window.history.pushState({}, '', '/');
  render(
    <React.StrictMode>
      <BrowserRouter><Routes><Route path="/" element={<Home />} /><Route path="/lista" element={<Screen />} /></Routes></BrowserRouter>
    </React.StrictMode>,
  );
  fireEvent.click(screen.getByText('entrar'));
  await screen.findByText('lista');
};
const click = async (name: string) => { fireEvent.click(screen.getByText(name)); await tick(); };
// Dos esperas: la de «atrás» y la del pintado, que `act` deja para el final.
const back = async () => { window.history.back(); await tick(); await tick(); };

describe('useBackGuard', () => {
  afterEach(cleanup);

  it('«atrás» cierra el panel, no la pantalla; el siguiente «atrás» sí sale', async () => {
    await start();
    await click('abrir');
    await back();
    expect(screen.getByText('lista')).toBeTruthy();
    await back();
    await waitFor(() => expect(screen.getByText('entrar')).toBeTruthy());
  });

  it('con cambios pregunta y no se pierde nada, las veces que haga falta', async () => {
    await start();
    await click('abrir');
    await click('escribir');
    await back();
    expect(screen.getByText('panel abierto ¿guardar?')).toBeTruthy();
    await back();
    expect(screen.getByText('panel abierto ¿guardar?')).toBeTruthy();
  });

  it('cerrar con la X no deja un «atrás» muerto', async () => {
    await start();
    await click('abrir');
    await click('cerrar');
    await click('abrir');
    await click('cerrar');
    await back();
    await waitFor(() => expect(screen.getByText('entrar')).toBeTruthy());
  });

  it('salir de la pantalla con el paso de más puesto vuelve de verdad a la anterior', async () => {
    await start();
    await click('abrir');
    await click('salir');
    await waitFor(() => expect(screen.getByText('entrar')).toBeTruthy());
  });
});
