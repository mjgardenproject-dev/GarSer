import React, { useEffect, useRef, useState } from 'react';
import { Camera, ImagePlus, Loader2, X } from 'lucide-react';
import { useBooking, type QuoteServiceInput } from '../../../contexts/BookingContext';
import type { ServiceMode } from '../../../hooks/useServiceModes';
import { QUOTE_NOTE_MAX, QUOTE_PHOTOS_MAX, QUOTE_PHOTOS_MIN } from '../../../shared/quoteModeCore';
import { buildPhytosanitaryAckRecord } from '../../../shared/manualEntry/legalCopy';
import { PhytosanitaryNotice } from '../../../components/booking/manual/ui/PhytosanitaryNotice';
import { compressImage } from '../../../utils/imageCompressor';
import { deleteQuotePhoto, readQuotePhoto, saveQuotePhoto } from '../../../utils/quotePhotoStore';
import QuoteStepLayout, { QuotePrimaryButton } from './QuoteStepLayout';

const EMPTY: QuoteServiceInput = { pictures: [], note: '' };

const PHOTO_TIPS = {
  plants: [
    'Una de lejos, donde se vea toda la zona.',
    'Una de cerca de cada planta o arbusto que quieras podar, con algo al lado que dé idea del tamaño.',
    'La entrada al jardín, si hay escaleras o poco sitio para pasar.',
  ],
  treatment: [
    'Las plantas afectadas enteras, de lejos.',
    'Muy de cerca, las hojas con manchas, bichos o zonas secas.',
    'Toda la zona que quieres tratar, para calcular cuánto hay.',
  ],
};

/**
 * Paso 3 de un servicio por presupuesto: fotos, restos y nota. No hay análisis ni medidas: quien pone las
 * horas es el profesional mirando las fotos, así que lo importante es que las fotos sirvan.
 */
const QuoteDetailsPage: React.FC<{ service: ServiceMode }> = ({ service }) => {
  const { bookingData, setBookingData, setCurrentStep } = useBooking();
  const input = bookingData.quoteInputs?.[service.id] || EMPTY;
  const total = bookingData.serviceIds.length;
  const index = Math.min(bookingData.activeServiceIndex ?? 0, total - 1);
  const isLast = index >= total - 1;
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [adding, setAdding] = useState(0);
  const [photoError, setPhotoError] = useState('');
  const [showErrors, setShowErrors] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const urlsRef = useRef(urls);
  urlsRef.current = urls;

  const patch = (change: (current: QuoteServiceInput) => Partial<QuoteServiceInput>) => setBookingData((prev) => {
    const current = prev.quoteInputs?.[service.id] || EMPTY;
    return { quoteInputs: { ...(prev.quoteInputs || {}), [service.id]: { ...current, ...change(current) } } };
  });

  // Miniaturas. Una foto que ya no esté en el dispositivo se quita: no se podría enviar.
  const idsKey = input.pictures.join(',');
  useEffect(() => {
    let cancelled = false;
    void Promise.all(input.pictures.filter((id) => !urlsRef.current[id]).map(async (id) => [id, await readQuotePhoto(id)] as const)).then((loaded) => {
      if (cancelled) return;
      const missing = loaded.filter(([, blob]) => !blob).map(([id]) => id);
      if (missing.length > 0) patch((current) => ({ pictures: current.pictures.filter((id) => !missing.includes(id)) }));
      const found = loaded.flatMap(([id, blob]) => (blob ? [[id, URL.createObjectURL(blob)] as const] : []));
      if (found.length > 0) setUrls((prev) => ({ ...prev, ...Object.fromEntries(found) }));
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idsKey]);
  useEffect(() => () => { Object.values(urlsRef.current).forEach((url) => URL.revokeObjectURL(url)); }, []);

  const addPhotos = async (files: File[]) => {
    setPhotoError('');
    const room = QUOTE_PHOTOS_MAX - input.pictures.length;
    const chosen = files.slice(0, Math.max(room, 0));
    setAdding(chosen.length);
    let failed = 0;
    for (const file of chosen) {
      try {
        // Se vuelve a codificar: pesa menos y pierde la ubicación que guarda el móvil en la foto.
        const photo = await compressImage(file);
        const id = crypto.randomUUID();
        await saveQuotePhoto(id, photo);
        patch((current) => ({ pictures: [...current.pictures, id] }));
      } catch {
        failed += 1;
      }
      setAdding((count) => Math.max(count - 1, 0));
    }
    if (failed > 0) setPhotoError(failed === 1 ? 'Una foto no se ha podido abrir. Prueba con otra.' : `${failed} fotos no se han podido abrir. Prueba con otras.`);
    else if (files.length > chosen.length) setPhotoError(`Como mucho ${QUOTE_PHOTOS_MAX} fotos: hemos añadido las primeras.`);
  };

  const removePhoto = (id: string) => {
    patch((current) => ({ pictures: current.pictures.filter((item) => item !== id) }));
    if (urls[id]) URL.revokeObjectURL(urls[id]);
    setUrls(({ [id]: _removed, ...rest }) => rest);
    void deleteQuotePhoto(id);
  };

  const missingPhotos = QUOTE_PHOTOS_MIN - input.pictures.length;
  const needsWaste = Boolean(service.options.waste_removal) && typeof input.wasteRemoval !== 'boolean';
  const needsAck = Boolean(service.options.requires_license) && !input.phytosanitaryAck;

  const handleContinue = () => {
    const firstProblem = missingPhotos > 0 ? 'quote-photos' : needsWaste ? 'quote-waste' : needsAck ? 'quote-notice' : null;
    if (firstProblem) {
      setShowErrors(true);
      const target = document.getElementById(firstProblem);
      target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      target?.focus({ preventScroll: true });
      return;
    }
    if (isLast) {
      setCurrentStep(3);
      return;
    }
    // El modo de entrada (fotos o a mano) es de cada servicio: el siguiente empieza de cero.
    setBookingData({ activeServiceIndex: index + 1, dataInputMode: undefined, manualDeclarationId: undefined, manualConsent: undefined });
    window.scrollTo({ top: 0 });
  };

  const handleBack = () => {
    if (index > 0) {
      setBookingData({ activeServiceIndex: index - 1 });
      window.scrollTo({ top: 0 });
    } else {
      setCurrentStep(1);
    }
  };

  const card = 'mb-4 rounded-2xl border bg-white p-4 outline-none';
  const tips = service.options.requires_license ? PHOTO_TIPS.treatment : PHOTO_TIPS.plants;

  return (
    <QuoteStepLayout
      title={service.name}
      step={3}
      onBack={handleBack}
      backLabel={index > 0 ? 'Volver al servicio anterior' : 'Volver a los servicios'}
      footer={(
        <QuotePrimaryButton onClick={handleContinue} disabled={adding > 0}>
          {isLast ? 'Elegir profesional' : 'Continuar con el siguiente servicio'}
        </QuotePrimaryButton>
      )}
    >
      {total > 1 && <p className="mb-2 text-sm font-medium text-gray-600">Servicio {index + 1} de {total}</p>}
      <p className="mb-4 text-sm leading-6 text-gray-700">
        Este servicio va por presupuesto: mandas las fotos a un profesional y te contesta en <strong>menos de 24 horas</strong> con el precio y las horas. Pedirlo es gratis.
      </p>

      <section id="quote-photos" tabIndex={-1} aria-labelledby="quote-photos-title" className={`${card} ${showErrors && missingPhotos > 0 ? 'border-red-300' : 'border-gray-200'}`}>
        <div className="flex items-baseline justify-between gap-3">
          <h2 id="quote-photos-title" className="text-base font-semibold text-gray-900">Fotos del jardín</h2>
          <span className="shrink-0 text-sm tabular-nums text-gray-600">{input.pictures.length} de {QUOTE_PHOTOS_MAX}</span>
        </div>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm leading-5 text-gray-600">
          {tips.map((tip) => <li key={tip}>{tip}</li>)}
        </ul>
        <div className="mt-3 grid grid-cols-3 gap-2">
          {input.pictures.map((id, position) => (
            <div key={id} className="relative aspect-square overflow-hidden rounded-xl bg-gray-100">
              {urls[id] && <img src={urls[id]} alt={`Foto ${position + 1}`} className="h-full w-full object-cover" />}
              <button
                type="button"
                onClick={() => removePhoto(id)}
                aria-label={`Quitar la foto ${position + 1}`}
                className="absolute right-0 top-0 flex h-11 w-11 items-start justify-end p-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500 [touch-action:manipulation]"
              >
                <span className="flex h-7 w-7 items-center justify-center rounded-full bg-black/65 text-white"><X aria-hidden="true" className="h-4 w-4" /></span>
              </button>
            </div>
          ))}
          {Array.from({ length: adding }).map((_, item) => (
            <div key={`adding-${item}`} className="flex aspect-square items-center justify-center rounded-xl bg-gray-100">
              <Loader2 aria-hidden="true" className="h-5 w-5 animate-spin text-gray-400 motion-reduce:animate-none" />
            </div>
          ))}
          {input.pictures.length + adding < QUOTE_PHOTOS_MAX && (
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              disabled={adding > 0}
              className={`flex flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed border-green-600 bg-green-50 text-sm font-semibold text-green-800 hover:bg-green-100 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500 focus-visible:ring-offset-2 [touch-action:manipulation] ${input.pictures.length + adding === 0 ? 'col-span-3 py-6' : 'aspect-square'}`}
            >
              {input.pictures.length === 0 ? <Camera aria-hidden="true" className="h-6 w-6" /> : <ImagePlus aria-hidden="true" className="h-5 w-5" />}
              {input.pictures.length === 0 ? 'Añadir fotos' : 'Añadir'}
            </button>
          )}
        </div>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          data-testid="quote-photo-input"
          onChange={(event) => {
            const files = Array.from(event.target.files || []);
            event.target.value = '';
            void addPhotos(files);
          }}
        />
        <div aria-live="polite">
          {photoError && <p className="mt-2 text-sm text-red-700">{photoError}</p>}
          {showErrors && missingPhotos > 0 && (
            <p className="mt-2 text-sm text-red-700">
              {input.pictures.length === 0 ? `Añade al menos ${QUOTE_PHOTOS_MIN} fotos para que pueda calcular el trabajo.` : 'Añade al menos una foto más.'}
            </p>
          )}
        </div>
      </section>

      {service.options.waste_removal && (
        <section id="quote-waste" tabIndex={-1} className={`${card} ${showErrors && needsWaste ? 'border-red-300' : 'border-gray-200'}`}>
          <fieldset>
            <legend className="text-base font-semibold text-gray-900">¿Quieres que se lleven los restos?</legend>
            <p className="mt-1 text-sm text-gray-600">Si los tienen que cargar y tirar, puede costar algo más.</p>
            <div className="mt-3 grid grid-cols-2 gap-2">
              {[true, false].map((value) => (
                <label
                  key={String(value)}
                  className={`flex min-h-[48px] cursor-pointer items-center justify-center rounded-xl border px-2 text-center text-sm font-semibold focus-within:ring-2 focus-within:ring-green-500 focus-within:ring-offset-2 [touch-action:manipulation] ${input.wasteRemoval === value ? 'border-green-600 bg-green-50 text-green-800' : 'border-gray-300 bg-white text-gray-800'}`}
                >
                  <input type="radio" name="quote-waste" className="sr-only" checked={input.wasteRemoval === value} onChange={() => patch(() => ({ wasteRemoval: value }))} />
                  {value ? 'Sí, que se los lleven' : 'No, los dejan aquí'}
                </label>
              ))}
            </div>
          </fieldset>
          {showErrors && needsWaste && <p className="mt-2 text-sm text-red-700" aria-live="polite">Elige una de las dos opciones.</p>}
        </section>
      )}

      <section className={`${card} border-gray-200`}>
        <label htmlFor="quote-note" className="text-base font-semibold text-gray-900">Nota para el profesional <span className="font-normal text-gray-500">(opcional)</span></label>
        <textarea
          id="quote-note"
          value={input.note}
          maxLength={QUOTE_NOTE_MAX}
          onChange={(event) => { const { value } = event.target; patch(() => ({ note: value })); }}
          rows={3}
          placeholder={service.options.requires_license ? 'Por ejemplo: desde cuándo lo notas y qué plantas son…' : 'Por ejemplo: cuántos arbustos son y cómo los quieres…'}
          className="mt-2 w-full rounded-xl border border-gray-300 px-3 py-2 text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500"
        />
      </section>

      {service.options.requires_license && (
        <PhytosanitaryNotice
          id="quote-notice"
          checked={Boolean(input.phytosanitaryAck)}
          onChange={(checked) => patch(() => ({ phytosanitaryAck: checked ? buildPhytosanitaryAckRecord() : undefined }))}
          showError={showErrors}
        />
      )}
    </QuoteStepLayout>
  );
};

export default QuoteDetailsPage;
