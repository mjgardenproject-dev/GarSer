import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  remove: vi.fn(),
  uploadBatch: vi.fn(),
  report: vi.fn(),
}));

vi.mock('../lib/supabase', () => ({
  supabase: { storage: { from: () => ({ list: mocks.list, remove: mocks.remove }) } },
}));
vi.mock('./bookingPhotoPipeline', () => ({ uploadBookingPhotoBatch: mocks.uploadBatch }));
vi.mock('./bookingTelemetry', () => ({ reportBookingEvent: mocks.report }));

import {
  clearPhotoStash,
  collectServicePhotoFiles,
  countStashedPhotos,
  stashServicePhotos,
  uploadQuotePhotos,
  uploadStashToRequest,
} from './bookingPhotoStash';

const photo = (name: string) => new File([name], name, { type: 'image/jpeg', lastModified: 1 });
type Batch = { files: File[]; adapter: { buildPath: (p: { index: number }) => string } };
const uploadedPaths = () => {
  const batch = mocks.uploadBatch.mock.lastCall?.[0] as Batch;
  return batch.files.map((_, index) => batch.adapter.buildPath({ index }));
};
const FOLDER = 'drafts/cliente/quotes/presupuesto';

describe('bookingPhotoStash', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.list.mockResolvedValue({ data: [], error: null });
    mocks.remove.mockResolvedValue({ error: null });
    mocks.uploadBatch.mockImplementation(async ({ files }: Batch) => files.map(() => ({ uploadSucceeded: true })));
  });

  it('reúne las fotos de zonas, grupos y las dos caras de un seto, sin repetir ni contar las direcciones', () => {
    const main = photo('jardin.jpg');
    const files = collectServicePhotoFiles(
      [main],
      [{ files: [main, photo('zona.jpg')], photoUrls: ['blob:1'] }],
      [{ faceA: { files: [photo('a.jpg')] }, faceB: { files: [photo('b.jpg')] } }],
      undefined,
    );
    expect(files.map((f) => f.name)).toEqual(['jardin.jpg', 'zona.jpg', 'a.jpg', 'b.jpg']);
  });

  it('sin fotos no guarda nada, y solo cuenta las de los servicios que siguen elegidos', () => {
    expect(stashServicePhotos([])).toBeNull();
    const stash = { cesped: { id: '1', count: 2 }, setos: { id: '2', count: 3 } };
    expect(countStashedPhotos(stash, ['cesped', 'setos'])).toBe(5);
    expect(countStashedPhotos(stash, ['cesped'])).toBe(2);
    expect(countStashedPhotos(undefined, ['cesped'])).toBe(0);
  });

  it('sube las de todos los servicios a la carpeta del presupuesto, en orden', async () => {
    const cesped = stashServicePhotos([photo('1.jpg'), photo('2.jpg')])!;
    const setos = stashServicePhotos([photo('3.jpg')])!;
    const result = await uploadQuotePhotos({ userId: 'cliente', quoteId: 'presupuesto', serviceIds: ['c', 's'], stash: { c: cesped, s: setos } });
    expect(result).toEqual({ total: 3, failed: 0 });
    expect(uploadedPaths()).toEqual([
      `${FOLDER}/01_01_${cesped.id}.jpg`,
      `${FOLDER}/01_02_${cesped.id}.jpg`,
      `${FOLDER}/02_01_${setos.id}.jpg`,
    ]);
  });

  it('al repetir no sube lo que ya está y borra las fotos que el cliente ha cambiado', async () => {
    const stash = { c: stashServicePhotos([photo('1.jpg'), photo('2.jpg')])! };
    mocks.list.mockResolvedValue({ data: [{ name: `01_01_${stash.c.id}.jpg` }, { name: '01_01_vieja.jpg' }], error: null });
    const result = await uploadQuotePhotos({ userId: 'cliente', quoteId: 'presupuesto', serviceIds: ['c'], stash });
    expect(mocks.remove).toHaveBeenCalledWith([`${FOLDER}/01_01_vieja.jpg`]);
    expect(uploadedPaths()).toEqual([`${FOLDER}/01_02_${stash.c.id}.jpg`]);
    expect(result).toEqual({ total: 2, failed: 0 });
  });

  it('dice cuántas han fallado y nunca lanza', async () => {
    const stash = { c: stashServicePhotos([photo('1.jpg'), photo('2.jpg')])! };
    const params = { userId: 'cliente', quoteId: 'presupuesto', serviceIds: ['c'], stash };
    mocks.uploadBatch.mockResolvedValueOnce([{ uploadSucceeded: true }, { uploadSucceeded: false }]);
    await expect(uploadQuotePhotos(params)).resolves.toEqual({ total: 2, failed: 1 });
    mocks.list.mockRejectedValueOnce(new Error('sin red'));
    await expect(uploadQuotePhotos(params)).resolves.toEqual({ total: 2, failed: 2 });
    expect(mocks.report).toHaveBeenCalledOnce();
  });

  it('si las fotos ya no están en el navegador, las cuenta como no enviadas', async () => {
    const ref = stashServicePhotos([photo('1.jpg')])!;
    clearPhotoStash({ c: ref });
    await expect(uploadQuotePhotos({ userId: 'cliente', quoteId: 'presupuesto', serviceIds: ['c'], stash: { c: ref } }))
      .resolves.toEqual({ total: 1, failed: 1 });
    expect(mocks.uploadBatch).not.toHaveBeenCalled();
  });

  it('solicitud combinada: manda las que suben, no repite las ya subidas y nunca impide enviarla', async () => {
    const ref = stashServicePhotos([photo('1.jpg'), photo('2.jpg'), photo('3.jpg')])!;
    const path = (n: number) => `drafts/cliente/requests/${ref.id}_0${n}.jpg`;
    mocks.list.mockResolvedValue({ data: [{ name: `${ref.id}_01.jpg` }], error: null });
    mocks.uploadBatch.mockResolvedValueOnce([{ uploadSucceeded: true }, { uploadSucceeded: false }]);
    await expect(uploadStashToRequest('cliente', ref)).resolves.toEqual([path(1), path(2)]);
    expect(uploadedPaths()).toEqual([path(2), path(3)]);
    mocks.list.mockRejectedValueOnce(new Error('sin red'));
    await expect(uploadStashToRequest('cliente', ref)).resolves.toEqual([]);
    await expect(uploadStashToRequest('cliente', undefined)).resolves.toEqual([]);
  });
});
