// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ prepare: vi.fn(), answer: vi.fn(), reject: vi.fn(), isTeam: false }));
vi.mock('../../utils/quoteRequestService', () => ({ prepareQuoteAnswer: h.prepare, answerQuoteRequest: h.answer, rejectQuoteRequest: h.reject }));
vi.mock('../../hooks/useProviderMode', () => ({ useProviderMode: () => ({ isTeam: h.isTeam }) }));

import type { QuoteRequest } from '../../utils/quoteRequestService';
import QuoteAnswerForm from './QuoteAnswerForm';

const request = {
  id: 'r1', requiresLicense: false,
  items: [{ serviceId: 's', serviceName: 'Arbustos', mode: 'quote', wasteRemoval: true, photoCount: 2 }],
} as unknown as QuoteRequest;
const rates = (config: unknown) => ({ rates: [{ serviceId: 's', serviceName: 'Arbustos', wasteRemoval: true, config }], instant: null, instantMissing: false });
const show = (onDone = vi.fn()) => { render(<MemoryRouter><QuoteAnswerForm request={request} onDone={onDone} /></MemoryRouter>); return onDone; };
const hours = async (value: string) => fireEvent.change(await screen.findByLabelText('Horas de trabajo'), { target: { value } });

describe('QuoteAnswerForm', () => {
  beforeEach(() => { vi.clearAllMocks(); sessionStorage.clear(); h.isTeam = false; h.prepare.mockResolvedValue(rates({ hourly_rate: 28, waste_percent: 15 })); h.answer.mockResolvedValue({}); h.reject.mockResolvedValue(undefined); });
  afterEach(cleanup);

  it('calcula el precio con las horas y la tarifa, y lo envía para que el servidor lo compruebe', async () => {
    const onDone = show();
    await hours('3');
    fireEvent.click(await screen.findByRole('button', { name: /Enviar presupuesto de 97/ }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(h.answer).toHaveBeenCalledWith({ requestId: 'r1', answers: [{ serviceId: 's', hours: 3 }], expectedTotal: 97, message: '' });
  });

  it('puede poner otro precio y volver al calculado', async () => {
    show();
    await hours('3');
    fireEvent.click(screen.getByRole('button', { name: 'Poner otro precio' }));
    fireEvent.change(screen.getByLabelText(/Precio total/), { target: { value: '110,50' } });
    expect(screen.getByRole('button', { name: /Enviar presupuesto de 110,50/ })).toBeEnabled();
    fireEvent.change(screen.getByLabelText(/Precio total/), { target: { value: '' } });
    expect(screen.getByRole('button', { name: 'Pon las horas para enviarlo' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /Usar mi tarifa/ }));
    expect(screen.getByRole('button', { name: /Enviar presupuesto de 97/ })).toBeEnabled();
  });

  it('sin precio por hora no deja contestar y lleva a ponerlo; rechazar sí se puede', async () => {
    h.isTeam = true;
    h.prepare.mockResolvedValue(rates(null));
    show();
    expect(await screen.findByRole('link', { name: 'Ir a mis servicios' })).toHaveAttribute('href', '/empresa/configuracion?tab=services');
    expect(screen.queryByRole('button', { name: /Enviar presupuesto|Pon las horas/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'No puedo hacerlo' })).toBeEnabled();
  });

  it('«Otro motivo» obliga a explicarlo', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'No puedo hacerlo' }));
    fireEvent.click(await screen.findByLabelText('Otro motivo'));
    const send = screen.getByRole('button', { name: 'Rechazar la solicitud' });
    expect(send).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Explícaselo/), { target: { value: 'Estoy de baja' } });
    fireEvent.click(send);
    await waitFor(() => expect(h.reject).toHaveBeenCalledWith('r1', 'other', 'Estoy de baja'));
  });

  it('si han cambiado las tarifas lo dice y no pierde lo escrito', async () => {
    h.answer.mockRejectedValue(new Error('Tus tarifas han cambiado mientras respondías.'));
    show();
    await hours('3');
    fireEvent.click(await screen.findByRole('button', { name: /Enviar presupuesto/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Tus tarifas han cambiado');
    expect(screen.getByLabelText('Horas de trabajo')).toHaveValue('3');
    expect(h.prepare).toHaveBeenCalledTimes(2);
  });
});
