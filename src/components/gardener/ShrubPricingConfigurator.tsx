import React, { useState, useMemo, useCallback, useEffect } from 'react';
import { deepEqual } from '../../utils/deepEqual';
import { ShrubPricingConfig, ShrubSize } from '../../types';
import { UnifiedNumericInput } from './UnifiedNumericInput';
import PricingIntro from './PricingIntro';
import SurchargesSection from './SurchargesSection';
import { useManualSave, ManualSaveResult } from '../../hooks/useManualSave';
import { getPrecioPorHora, getPricingMethod } from '../../utils/hourlyPricing';

const EMPTY_CONFIG: ShrubPricingConfig = {
  prices_per_m2: { pequeñas: '' as any, medianas: '' as any, grandes: '' as any },
  condition_surcharges: { media: '' as any, alta: '' as any },
  waste_removal: { percentage: '' as any },
  minimum_price: '' as any,
  yield_m2_per_hour: { pequeñas: '' as any, medianas: '' as any, grandes: '' as any },
  pricing_method: 'per_quantity',
  precioPorHora: '' as any
};

const getVal = (v: any) => (v === undefined || v === null || v === '') ? ('' as any) : Number(v);
const isInvalid = (v: any) => v === undefined || v === null || v === '';

interface Props {
  value?: ShrubPricingConfig;
  initialConfig?: ShrubPricingConfig;
  onChange: (config: ShrubPricingConfig) => void;
  onSave?: (config: ShrubPricingConfig) => Promise<boolean> | boolean;
  registerSave?: (fn: () => Promise<ManualSaveResult>) => void;
  onDirtyChange?: (dirty: boolean) => void;
}

const ShrubPricingConfigurator: React.FC<Props> = ({ value, initialConfig, onChange, onSave, registerSave, onDirtyChange }) => {
  const [validationErrors, setValidationErrors] = useState<string[]>([]);

  // Initialize config safely (handling legacy configs)
  //
  // Autoguardado espurio (transversal, cerrando la pregunta que quedaba abierta para
  // arbustos): esta normalización vivía en línea dentro del `useMemo`, cerrada sobre `value`.
  // `useAutoSave` comparaba ese `config` normalizado contra `initialValue: initialConfig ||
  // EMPTY_CONFIG` SIN normalizar — cualquier campo ausente en BD (p. ej. `hourly_rate:
  // undefined` que aquí se inyecta siempre) hacía que `deepEqual` los viera distintos y
  // autoguardaba al segundo de abrir el configurador, sin que el jardinero tocase nada.
  // Reproducido en vivo: `additional_config` cambiaba nada más entrar. Se extrae a función
  // para poder normalizar los dos lados igual (mismo patrón ya usado en
  // `LawnPricingConfigurator.tsx`, el único de los 7 que nunca tuvo este problema).
  const normalizeConfig = (incoming?: ShrubPricingConfig): ShrubPricingConfig => {
    if (!incoming) return EMPTY_CONFIG;

    // Check if it's a legacy config (has species_prices instead of prices_per_m2)
    const isLegacy = !incoming.prices_per_m2 && ('species_prices' in incoming);

    if (isLegacy) {
      return {
        ...EMPTY_CONFIG,
        ...incoming,
        minimum_price: getVal(incoming.minimum_price),
        prices_per_m2: { ...EMPTY_CONFIG.prices_per_m2, ...(incoming.prices_per_m2 || {}) },
        condition_surcharges: {
          media: getVal(incoming.condition_surcharges?.media),
          alta: getVal(incoming.condition_surcharges?.alta)
        },
        waste_removal: { percentage: getVal(incoming.waste_removal?.percentage) }
      };
    }

    return {
      ...EMPTY_CONFIG,
      ...incoming,
      hourly_rate: undefined,
      precioPorHora: getVal(incoming.precioPorHora ?? incoming.hourly_rate),
      minimum_price: getVal(incoming.minimum_price),
      prices_per_m2: {
        pequeñas: getVal(incoming.prices_per_m2?.pequeñas),
        medianas: getVal(incoming.prices_per_m2?.medianas),
        grandes: getVal(incoming.prices_per_m2?.grandes)
      },
      condition_surcharges: {
        media: getVal(incoming.condition_surcharges?.media),
        alta: getVal(incoming.condition_surcharges?.alta)
      },
      waste_removal: { percentage: getVal(incoming.waste_removal?.percentage) },
      yield_m2_per_hour: {
        pequeñas: getVal(incoming.yield_m2_per_hour?.pequeñas),
        medianas: getVal(incoming.yield_m2_per_hour?.medianas),
        grandes: getVal(incoming.yield_m2_per_hour?.grandes)
      }
    };
  };

  const config = React.useMemo(() => normalizeConfig(value), [value]);

  // T12 (transversal): se resuelve con `getPricingMethod`, la misma SSOT que usa el motor, en
  // vez de comparar `config.pricing_method` en crudo — cuando esa clave no está, el motor
  // factura igualmente por cantidad, pero la comparación literal daba `false` y esta pantalla
  // escondía toda la sección de tarifas.
  const pricingMethod = getPricingMethod(config);

  const handleSurchargeChange = (level: 'media' | 'alta', value: number) => {
    onChange({
      ...config,
      condition_surcharges: {
        ...config.condition_surcharges,
        [level]: value
      }
    });
  };

  const handlePriceChange = (size: ShrubSize, newPrice: number) => {
    onChange({
      ...config,
      prices_per_m2: {
        ...config.prices_per_m2,
        [size]: newPrice
      }
    });
  };

  const handleWasteChange = (val: number) => {
    onChange({
      ...config,
      waste_removal: { percentage: val }
    });
  };

  const handleMinimumPriceChange = (val: number) => {
    onChange({
      ...config,
      minimum_price: val
    });
  };

  const validateConfig = useCallback((cfg: ShrubPricingConfig): string[] => {
    const errors: string[] = [];
    const sizes: ShrubSize[] = ['pequeñas', 'medianas', 'grandes'];
    
    if (getPricingMethod(cfg) === 'per_hour') {
      if (isInvalid(cfg.precioPorHora)) errors.push('precioPorHora');
    } else {
      sizes.forEach(s => {
        if (isInvalid(cfg.prices_per_m2[s])) errors.push(s);
      });
    }

    // Yields are always mandatory
    sizes.forEach(s => {
      if (isInvalid(cfg.yield_m2_per_hour[s])) errors.push(`yield_${s}`);
    });

    if (isInvalid(cfg.minimum_price)) errors.push('minimum_price');
    if (isInvalid(cfg.waste_removal?.percentage)) errors.push('waste_removal');
    if (isInvalid(cfg.condition_surcharges?.media)) errors.push('media');
    if (isInvalid(cfg.condition_surcharges?.alta)) errors.push('alta');
    return errors;
  }, []);

  useEffect(() => {
    setValidationErrors(validateConfig(config));
  }, [config, validateConfig]);

  const { isDirty, save } = useManualSave({
    value: config,
    initialValue: normalizeConfig(initialConfig),
    onSave: async (val) => {
      if (onSave) {
        return await onSave(val);
      }
      return true;
    },
    validate: validateConfig
  });

  useEffect(() => {
    registerSave?.(save);
  }, [save, registerSave]);

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  const renderPriceInput = (size: ShrubSize) => {
     const val = config.prices_per_m2[size];
     const hasError = validationErrors.includes(size);

     return (
        <div className="w-full">
             <UnifiedNumericInput
                value={val}
                autoSelect
                onChange={(newVal) => {
                    handlePriceChange(size, newVal);
                    if (hasError) {
                        setValidationErrors(prev => prev.filter(err => err !== size));
                    }
                }}
                hasError={hasError}
              />
         </div>
     );
  };

  return (
    <div className="space-y-8">
      <PricingIntro>
        <li>Los precios son por m² según el tamaño predominante.</li>
        <li>Los precios <strong>no incluyen la retirada de restos</strong> (va en «Recargos»).</li>
        <li>El <strong>IVA está incluido</strong> en todos los precios.</li>
      </PricingIntro>


      <div className="bg-gray-50 p-4 rounded-xl border border-gray-200 mb-8">
        <h4 className="text-lg font-bold text-gray-900 mb-4">¿Cómo quieres cobrar?</h4>
        <div className="grid grid-cols-2 gap-4">
          <button
            type="button"
            onClick={() => onChange({ ...config, pricing_method: 'per_quantity' })}
            className={`p-3 rounded-lg border-2 text-sm font-semibold transition-all ${
              pricingMethod === 'per_quantity'
                ? 'border-emerald-700 bg-emerald-50 text-emerald-800'
                : 'border-gray-200 bg-white text-gray-700 hover:border-gray-300'
            }`}
          >
            Por cantidad (€/m²)
          </button>
          <button
            type="button"
            onClick={() => onChange({ ...config, pricing_method: 'per_hour' })}
            className={`p-3 rounded-lg border-2 text-sm font-semibold transition-all ${
              pricingMethod === 'per_hour'
                ? 'border-emerald-700 bg-emerald-50 text-emerald-800'
                : 'border-gray-200 bg-white text-gray-700 hover:border-gray-300'
            }`}
          >
            Por hora (€/h)
          </button>
        </div>
        <p className="text-sm text-gray-600 mt-3">
          {pricingMethod === 'per_hour' 
            ? 'El precio se calculará multiplicando las horas estimadas por tu tarifa horaria.' 
            : 'El precio se calculará multiplicando los m² analizados por tu tarifa unitaria.'}
        </p>
      </div>

      {pricingMethod === 'per_hour' && (
        <div className="mb-8">
          <div className="flex items-center gap-2 mb-3">
            <h4 className="text-lg font-bold text-gray-900">Precio por hora</h4>
          </div>
          <div className="grid grid-cols-1 gap-6 p-4 bg-white border border-gray-200 rounded-xl shadow-sm">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">Precio por hora (€/h)</label>
              <div className="w-full sm:w-[7.5rem]">
                <UnifiedNumericInput
                  value={config.precioPorHora}
                  autoSelect
                  onChange={(val) => onChange({ ...config, precioPorHora: val })}
                  suffix="€/h"
                  hasError={validationErrors.includes('precioPorHora')}
                />
              </div>
              <p className="text-sm text-gray-600 mt-1">Coste económico aplicado a la duración estimada del servicio.</p>
            </div>
          </div>
        </div>
      )}


      {pricingMethod === 'per_quantity' && (
          <div>
            <h4 className="text-lg font-bold text-gray-900 mb-4">Tarifas por m² según altura</h4>
            {/* Desktop Header */}
            <div className="hidden md:grid md:grid-cols-3 gap-4 pb-2 text-sm font-bold text-gray-900 items-center">
                <div className="text-center">Pequeñas <span className="text-sm font-normal text-gray-600 block mt-1">(0-1m)</span></div>
                <div className="text-center">Medianas <span className="text-sm font-normal text-gray-600 block mt-1">(1-2m)</span></div>
                <div className="text-center">Grandes <span className="text-sm font-normal text-gray-600 block mt-1">(2-3m)</span></div>
            </div>

            {/* Content */}
            <div className="grid grid-cols-3 gap-4">
                <div className="space-y-1 md:space-y-0">
                    <label className="block text-sm leading-[1.15] text-center font-medium text-gray-600 md:hidden mb-2">
                        <span className="block text-gray-900 font-bold">Pequeñas <br/><span className="text-sm text-gray-600 font-normal mt-1">(0-1m)</span></span>
                    </label>
                    {renderPriceInput('pequeñas')}
                </div>
                <div className="space-y-1 md:space-y-0">
                    <label className="block text-sm leading-[1.15] text-center font-medium text-gray-600 md:hidden mb-2">
                        <span className="block text-gray-900 font-bold">Medianas <br/><span className="text-sm text-gray-600 font-normal mt-1">(1-2m)</span></span>
                    </label>
                    {renderPriceInput('medianas')}
                </div>
                <div className="space-y-1 md:space-y-0">
                    <label className="block text-sm leading-[1.15] text-center font-medium text-gray-600 md:hidden mb-2">
                        <span className="block text-gray-900 font-bold">Grandes <br/><span className="text-sm text-gray-600 font-normal mt-1">(2-3m)</span></span>
                    </label>
                    {renderPriceInput('grandes')}
                </div>
            </div>
          </div>
      )}


      <div className="mb-8">
        <div className="flex items-center gap-2 mb-3">
          <h4 className="text-lg font-bold text-gray-900">Velocidad de trabajo</h4>
        </div>
        
        <div className="space-y-6 p-4 bg-white border border-gray-200 rounded-xl shadow-sm">
          <p className="text-sm font-medium text-gray-700 mb-3">Velocidad de trabajo (m²/h):</p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="min-w-0 space-y-1">
              <label className="block text-sm leading-[1.15] text-center font-medium text-gray-600 mb-2">
                Pequeñas <span className="block text-sm text-gray-600 font-normal">(0-1m)</span>
              </label>
              <UnifiedNumericInput
                value={config.yield_m2_per_hour.pequeñas}
                autoSelect
                suffix="m²/h"
                onChange={(val) => onChange({
                  ...config,
                  yield_m2_per_hour: { ...config.yield_m2_per_hour, pequeñas: val }
                })}
                hasError={validationErrors.includes('yield_pequeñas')}
              />
            </div>
            <div className="min-w-0 space-y-1">
              <label className="block text-sm leading-[1.15] text-center font-medium text-gray-600 mb-2">
                Medianas <span className="block text-sm text-gray-600 font-normal">(1-2m)</span>
              </label>
              <UnifiedNumericInput
                value={config.yield_m2_per_hour.medianas}
                autoSelect
                suffix="m²/h"
                onChange={(val) => onChange({
                  ...config,
                  yield_m2_per_hour: { ...config.yield_m2_per_hour, medianas: val }
                })}
                hasError={validationErrors.includes('yield_medianas')}
              />
            </div>
            <div className="min-w-0 space-y-1">
              <label className="block text-sm leading-[1.15] text-center font-medium text-gray-600 mb-2">
                Grandes <span className="block text-sm text-gray-600 font-normal">(2-3m)</span>
              </label>
              <UnifiedNumericInput
                value={config.yield_m2_per_hour.grandes}
                autoSelect
                suffix="m²/h"
                onChange={(val) => onChange({
                  ...config,
                  yield_m2_per_hour: { ...config.yield_m2_per_hour, grandes: val }
                })}
                hasError={validationErrors.includes('yield_grandes')}
              />
            </div>
          </div>
          
          {pricingMethod === 'per_hour' && getPrecioPorHora(config) > 0 && (
            <div className="p-3 bg-blue-50 rounded-lg border border-dashed border-blue-200">
              <p className="text-sm font-semibold text-blue-800 mb-2">Precios unitarios equivalentes (€/m²):</p>
              <div className="grid grid-cols-3 gap-2">
                {(['pequeñas', 'medianas', 'grandes'] as ShrubSize[]).map(size => {
                  const y = config.yield_m2_per_hour?.[size];
                  return (
                    <div key={size} className="text-sm text-blue-700">
                      <span className="font-medium">{size}:</span> {y && y > 0 ? (getPrecioPorHora(config) / y).toFixed(2) : '--'}€
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <p className="text-sm text-gray-600 mt-2 italic">
            Configura cuántos metros cuadrados puedes podar por hora. Este valor se utiliza para calcular la duración estimada del servicio y gestionar tu calendario.
          </p>
        </div>
      </div>

      <div className="mb-8">
        <h4 className="text-lg font-bold text-gray-900 mb-3">Precio mínimo</h4>
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0 pr-2">
            <span className="text-sm font-medium text-gray-900 block">Importe mínimo del servicio</span>
            <p className="text-sm text-gray-600 mt-1">Se aplica al final del cálculo del precio.</p>
          </div>
          <div className="w-full max-w-[7.5rem] shrink-0">
            <UnifiedNumericInput
                value={config.minimum_price}
                autoSelect
                onChange={handleMinimumPriceChange}
                hasError={validationErrors.includes('minimum_price')}
              />
          </div>
        </div>
      </div>

      <SurchargesSection
        values={[config.condition_surcharges?.media, config.condition_surcharges?.alta, config.waste_removal?.percentage]}
        missing={validationErrors.filter((id) => ['media', 'alta', 'waste_removal'].includes(id)).length}
      >
      <div className="space-y-8">
      <div className="mb-8">
        <h4 className="text-lg font-bold text-gray-900 mb-3">Recargo por Estado</h4>
        <p className="text-sm text-gray-600 mt-1 mb-4">Incremento sobre el total según el estado de las plantas.</p>
        <div className="space-y-4 p-4 bg-white border border-gray-200 rounded-xl shadow-sm">
          <div className="flex items-center justify-between gap-3">
            <div className="flex-1 pr-4">
              <span className="block text-sm font-medium text-gray-900">Descuidadas</span>
              <span className="text-sm text-gray-600">Brotes largos e irregulares, bordes invadiendo caminos o césped.</span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <span className="text-gray-400 font-medium">+</span>
              <div className="w-[6.5rem]">
                <UnifiedNumericInput
                  value={config.condition_surcharges?.media}
                  autoSelect
                  onChange={(val) => handleSurchargeChange('media', val)}
                  suffix="%"
                  hasError={validationErrors.includes('media')}
                />
              </div>
            </div>
          </div>
          <div className="flex items-center justify-between gap-3">
            <div className="flex-1 pr-4">
              <span className="block text-sm font-medium text-gray-900">Muy descuidadas</span>
              <span className="text-sm text-gray-600">Formas perdidas, madera seca visible o invasión de malas hierbas.</span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <span className="text-gray-400 font-medium">+</span>
              <div className="w-[6.5rem]">
                <UnifiedNumericInput
                  value={config.condition_surcharges?.alta}
                  autoSelect
                  onChange={(val) => handleSurchargeChange('alta', val)}
                  suffix="%"
                  hasError={validationErrors.includes('alta')}
                />
              </div>
            </div>
          </div>
        </div>
      </div>

      <div>
        <h4 className="text-lg font-bold text-gray-900 mb-3">Gestión de Residuos</h4>
        <div className="space-y-4">
            <div className="flex items-center justify-between gap-3">
                <div className="min-w-0 pr-4">
                    <span className="text-sm font-medium text-gray-900 block">Recargo por retirada</span>
                    <span className="text-sm text-gray-600 mt-1 block">Incremento sobre el total si el cliente lo solicita.</span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="text-gray-600 text-sm font-medium">+</span>
                  <div className="w-[6.5rem] flex-shrink-0">
                      <UnifiedNumericInput
                          value={config.waste_removal.percentage}
                          autoSelect
                          onChange={(val) => handleWasteChange(val)}
                          hasError={validationErrors.includes('waste_removal')}
                          suffix="%"
                      />
                  </div>
                </div>
            </div>
        </div>
      </div>
      </div>
      </SurchargesSection>
    </div>
  );
};

export default ShrubPricingConfigurator;
