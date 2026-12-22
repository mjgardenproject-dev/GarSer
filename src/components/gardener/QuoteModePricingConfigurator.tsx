import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Camera, ShieldCheck } from 'lucide-react';
import { UnifiedNumericInput } from './UnifiedNumericInput';
import { useManualSave, type ManualSaveResult } from '../../hooks/useManualSave';
import {
  calculateQuotePrice,
  QUOTE_RATE_MAX,
  QUOTE_WASTE_MAX,
  quoteConfigFromDraft,
  readQuoteConfig,
  type QuoteConfig,
  type QuoteConfigDraft,
  type QuoteOptions,
} from '../../shared/quoteModeCore';

// Servicios por presupuesto (modo provisional): lo único que el profesional configura es su precio por
// hora y, si el servicio lo lleva, el % por retirar los restos. La configuración completa del servicio
// sigue guardada aparte y vuelve a salir cuando GarSer lo ponga otra vez en automático.

export const QUOTE_MODE_NOTICE =
  'Este servicio está en desarrollo. De momento recibirás las fotos del jardín del cliente y tú le das el precio y el tiempo estimado.';

interface Props {
  options?: QuoteOptions | null;
  savedConfig: unknown;
  onSave: (config: QuoteConfig) => Promise<boolean>;
  registerSave?: (fn: () => Promise<ManualSaveResult>) => void;
  onDirtyChange?: (dirty: boolean) => void;
  licenseStatus?: 'pending' | 'approved' | 'rejected' | 'expired' | null;
  /** Empresa: el carnet es de cada persona del equipo. */
  isTeam?: boolean;
  onGoToLicense?: () => void;
}

const euros = (value: number) => new Intl.NumberFormat('es-ES', { minimumFractionDigits: Number.isInteger(value) ? 0 : 2, maximumFractionDigits: 2 }).format(value);

const draftFrom = (raw: unknown, withWaste: boolean): QuoteConfigDraft => {
  const saved = readQuoteConfig(raw);
  return { hourly_rate: saved?.hourly_rate ?? null, waste_percent: withWaste ? saved?.waste_percent ?? null : null };
};

const QuoteModePricingConfigurator: React.FC<Props> = ({
  options, savedConfig, onSave, registerSave, onDirtyChange, licenseStatus, isTeam = false, onGoToLicense,
}) => {
  const withWaste = Boolean(options?.waste_removal);
  const initial = useMemo(() => draftFrom(savedConfig, withWaste), [savedConfig, withWaste]);
  const [draft, setDraft] = useState<QuoteConfigDraft>(initial);
  const [showErrors, setShowErrors] = useState(false);
  const { config, errors } = quoteConfigFromDraft(draft, withWaste);

  const validate = useCallback((value: QuoteConfigDraft) => {
    const found = quoteConfigFromDraft(value, withWaste).errors;
    if (found.length > 0) setShowErrors(true);
    return found;
  }, [withWaste]);
  const { isDirty, save } = useManualSave<QuoteConfigDraft>({
    value: draft,
    initialValue: initial,
    validate,
    onSave: (value) => {
      const next = quoteConfigFromDraft(value, withWaste).config;
      return next ? onSave(next) : false;
    },
  });

  useEffect(() => {
    registerSave?.(save);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [save]);
  useEffect(() => {
    onDirtyChange?.(isDirty);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDirty]);

  const example = config ? calculateQuotePrice({ hours: 4, config, wasteRemoval: withWaste }) : null;
  const needsLicense = Boolean(options?.requires_license);

  return (
    <div className="space-y-5">
      <div className="flex items-start gap-3 rounded-2xl border border-amber-300 bg-amber-50 p-4">
        <Camera className="mt-0.5 h-5 w-5 shrink-0 text-amber-800" aria-hidden="true" />
        <p className="text-sm leading-relaxed text-amber-950">{QUOTE_MODE_NOTICE}</p>
      </div>

      {needsLicense && (isTeam || licenseStatus !== 'approved') && (
        <div className="flex items-start gap-3 rounded-2xl border border-gray-200 bg-white p-4">
          <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-gray-700" aria-hidden="true" />
          <div className="min-w-0 text-sm leading-relaxed text-gray-800">
            <p>
              {isTeam
                ? 'Solo te llegarán solicitudes si alguien de tu equipo que haga este servicio tiene el carnet fitosanitario aprobado.'
                : licenseStatus === 'pending'
                  ? 'GarSer está revisando tu carnet fitosanitario. Las solicitudes te llegarán cuando esté aprobado.'
                  : 'Sin el carnet fitosanitario aprobado no te llegarán solicitudes, tampoco para tratamientos ecológicos.'}
            </p>
            {!isTeam && licenseStatus !== 'pending' && onGoToLicense && (
              <button
                type="button"
                onClick={onGoToLicense}
                className="mt-1 inline-flex min-h-11 items-center font-semibold text-emerald-800 underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
              >
                Subir mi carnet
              </button>
            )}
          </div>
        </div>
      )}

      <div className="rounded-2xl border border-gray-200 bg-white p-4">
        <label htmlFor="quote-hourly-rate" className="block text-base font-semibold text-gray-900">Precio por hora</label>
        <p id="quote-hourly-rate-help" className="mt-1 text-sm text-gray-600">Lo que cobras por una hora de trabajo de una persona, IVA incluido.</p>
        <div className="mt-3 w-40">
          <UnifiedNumericInput
            id="quote-hourly-rate"
            value={draft.hourly_rate}
            autoSelect
            suffix="€/h"
            hasError={showErrors && errors.includes('hourly_rate')}
            onChange={(value: number | null) => setDraft((d) => ({ ...d, hourly_rate: value }))}
          />
        </div>
        {(showErrors || draft.hourly_rate !== null) && errors.includes('hourly_rate') && (
          <p role="alert" className="mt-2 text-sm text-red-700">Pon un precio entre 1 y {QUOTE_RATE_MAX} € la hora.</p>
        )}
      </div>

      {withWaste && (
        <div className="rounded-2xl border border-gray-200 bg-white p-4">
          <label htmlFor="quote-waste-percent" className="block text-base font-semibold text-gray-900">Retirada de restos</label>
          <p className="mt-1 text-sm text-gray-600">Se suma al precio si el cliente pide que te lleves los restos. Pon 0 si no cobras nada extra.</p>
          <div className="mt-3 w-40">
            <UnifiedNumericInput
              id="quote-waste-percent"
              value={draft.waste_percent}
              autoSelect
              suffix="%"
              hasError={showErrors && errors.includes('waste_percent')}
              onChange={(value: number | null) => setDraft((d) => ({ ...d, waste_percent: value }))}
            />
          </div>
          {(showErrors || draft.waste_percent !== null) && errors.includes('waste_percent') && (
            <p role="alert" className="mt-2 text-sm text-red-700">Pon un porcentaje entre 0 y {QUOTE_WASTE_MAX}.</p>
          )}
        </div>
      )}

      {config && example && (
        <p className="rounded-2xl bg-gray-50 p-4 text-sm leading-relaxed text-gray-800">
          Ejemplo: si calculas 4 horas, el precio sale en <strong>{euros(example.total)} €</strong>
          {example.waste > 0 ? <> con retirada de restos ({euros(example.labour)} € + {euros(example.waste)} €)</> : null}. Podrás cambiarlo en cada
          presupuesto antes de enviarlo.
        </p>
      )}
    </div>
  );
};

export default QuoteModePricingConfigurator;
