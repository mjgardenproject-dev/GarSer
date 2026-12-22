import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ upload: vi.fn(), invoke: vi.fn(), read: vi.fn() }));
vi.mock('../lib/supabase', () => ({ supabase: { rpc: vi.fn(), storage: { from: () => ({ upload: h.upload }) } } }));
vi.mock('./bookingAuthorityService', () => ({ invokeAuthority: h.invoke, buildBookingOriginPayload: () => ({}), snapshotServiceInput: () => ({ foto: 1 }) }));
vi.mock('./quotePhotoStore', () => ({ readQuotePhoto: h.read }));

import type { BookingData } from '../contexts/BookingContext';
import type { ServiceMode } from '../hooks/useServiceModes';
import { firstIncompleteService, isQuoteInputReady, joinQuoteNotes, sendQuoteRequest } from './quoteRequestService';

const shrub: ServiceMode = { id: 's', name: 'Arbustos', quote: true, options: { waste_removal: true } };
const phyto: ServiceMode = { id: 'p', name: 'Fitosanitarios', quote: true, options: { requires_license: true } };
const lawn: ServiceMode = { id: 'c', name: 'Césped', quote: false, options: {} };
const data = (value: Partial<BookingData>) => ({ address: 'Calle 1', addressCoordinates: { lat: 1, lng: 2 }, serviceIds: [], ...value }) as BookingData;

describe('quoteRequestService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.read.mockResolvedValue(new Blob(['x']));
    h.invoke.mockResolvedValue({ requestId: 'r' });
    h.upload.mockResolvedValue({ error: null });
  });

  it('pide dos fotos, decir si se llevan los restos y aceptar el aviso del tratamiento', () => {
    expect(isQuoteInputReady(shrub, { pictures: ['a'], note: '', wasteRemoval: true })).toBe(false);
    expect(isQuoteInputReady(shrub, { pictures: ['a', 'b'], note: '' })).toBe(false);
    expect(isQuoteInputReady(shrub, { pictures: ['a', 'b'], note: '', wasteRemoval: false })).toBe(true);
    expect(isQuoteInputReady(phyto, { pictures: ['a', 'b'], note: '' })).toBe(false);
  });

  it('en un pedido combinado encuentra el servicio al que le faltan datos', () => {
    const ready = { s: { pictures: ['a', 'b'], note: '', wasteRemoval: false } };
    expect(firstIncompleteService(data({ quoteInputs: ready }), [shrub, lawn])).toBe(1);
    expect(firstIncompleteService(data({ quoteInputs: ready, serviceInputs: { c: {} } as BookingData['serviceInputs'] }), [shrub, lawn])).toBe(-1);
  });

  it('pone el nombre del servicio en la nota solo si hay varios', () => {
    const value = data({ quoteInputs: { s: { pictures: [], note: ' Solo el fondo ' } } });
    expect(joinQuoteNotes(value, [shrub])).toBe('Solo el fondo');
    expect(joinQuoteNotes(value, [shrub, lawn])).toBe('Arbustos: Solo el fondo');
  });

  it('sube las fotos una vez y no manda ningún precio; una foto ya subida no es un error', async () => {
    h.upload.mockResolvedValueOnce({ error: { message: 'The resource already exists' } });
    await sendQuoteRequest({ data: data({ totalPrice: 99, quoteInputs: { s: { pictures: ['a', 'b'], note: '', wasteRemoval: true } } }), modes: [shrub], providerId: 'pro', requestId: 'r', userId: 'u' });
    expect(h.upload).toHaveBeenCalledTimes(2);
    const body = h.invoke.mock.calls[0][0];
    expect(body.items).toEqual([{ serviceId: 's', wasteRemoval: true, photoPaths: ['drafts/u/requests/a.jpg', 'drafts/u/requests/b.jpg'] }]);
    expect(JSON.stringify(body)).not.toContain('99');
  });

  it('si la foto ya no está en el móvil lo dice y no envía nada', async () => {
    h.read.mockResolvedValue(null);
    await expect(sendQuoteRequest({ data: data({ quoteInputs: { s: { pictures: ['a'], note: '' } } }), modes: [shrub], providerId: 'pro', requestId: 'r', userId: 'u' })).rejects.toThrow('Vuelve a añadirla');
    expect(h.invoke).not.toHaveBeenCalled();
  });
});
