import React, { useEffect, useRef, useState } from 'react';
import { RotateCcw, Save } from 'lucide-react';
import toast from 'react-hot-toast';
import ServiceItem from '../ServiceItem';
import SlideOver from '../../common/SlideOver';
import PalmPricingConfigurator, { PalmPricingConfig } from '../PalmPricingConfigurator';
import LawnPricingConfigurator, { LawnPricingConfig } from '../LawnPricingConfigurator';
import HedgePricingConfigurator, { HedgePricingConfig } from '../HedgePricingConfigurator';
import TreePruningConfigurator from '../TreePruningConfigurator';
import { TreePruningServiceConfig } from '../../../types/treePruning';
import ShrubPricingConfigurator, { ShrubPricingConfig } from '../ShrubPricingConfigurator';
import PhytosanitaryPricingConfigurator, { PhytosanitaryPricingConfig } from '../PhytosanitaryPricingConfigurator';
import WeedingPricingConfigurator, { WeedingPricingConfig } from '../WeedingPricingConfigurator';
import QuoteModePricingConfigurator from '../QuoteModePricingConfigurator';
import { isQuoteMode, type QuoteConfig } from '../../../shared/quoteModeCore';
import { useConfirmDialog } from '../../common/ConfirmDialog';
import ResetOptionsModal from '../../common/ResetOptionsModal';
import { ensurePhytosanitaryPersistedConfig } from '../../../utils/phytosanitaryConfig';
import { servicePriceSummary } from '../../../utils/servicePriceSummary';
import type { ManualSaveResult } from '../../../hooks/useManualSave';

interface ServicesTabProps {
  sortedServices: any[];
  watchedServices: string[];
  expandedServiceId: string | null;
  handleToggleService: (id: string) => void;
  /** QA-044: servicios activos que nadie del equipo puede hacer (solo cuentas con equipo). */
  uncoveredServiceIds?: string[];
  /** ¿Se puede activar este servicio (su configuración es válida)? Lo decide ProfileSettings. */
  canActivateService: (id: string) => boolean;
  handleExpand: (id: string) => void;
  handleWrapperSave: (name: string, config: any) => Promise<boolean>;
  configs: {
    palmConfig: any;
    lawnConfig: any;
    hedgeConfig: any;
    treePruningConfig: any;
    shrubConfig: any;
    phytosanitaryConfig: any;
    weedingConfig: any;
  };
  setConfigs: {
    setPalmConfig: any;
    setLawnConfig: any;
    setHedgeConfig: any;
    setTreePruningConfig: any;
    setShrubConfig: any;
    setPhytosanitaryConfig: any;
    setWeedingConfig: any;
  };
  savedConfigs: any;
  licenseStatus: 'pending' | 'approved' | 'rejected' | 'expired' | null;
  /** Servicios por presupuesto: la tarifa provisional guardada (por id de servicio) y cómo se guarda. */
  savedQuoteConfigs?: Record<string, unknown>;
  onSaveQuoteConfig?: (serviceId: string, config: QuoteConfig) => Promise<boolean>;
  isTeam?: boolean;
  /** D3: lleva al jardinero a la pestaña donde sube/renueva su carnet, cerrando este panel. */
  onGoToLicense: () => void;
}

/**
 * Cómo "Restablecer" (fallo 9) devuelve cada servicio a un estado concreto: se usa tanto
 * para "cambios no guardados" (pasando `savedConfigs[nombre]`) como para "restablecer
 * completamente" (pasando `undefined`, que cada configurador ya sabe convertir en su
 * propio estado vacío — es el mismo camino que sigue un servicio nunca configurado).
 * Vive aquí — no en ProfileSettings — porque este es el único sitio que abre un configurador
 * concreto; fitosanitarios necesita el mismo envoltorio de normalización que ya usaba
 * `handleModalDiscard` para no dejar el estado en una forma distinta a la que carga al inicio.
 */
const SERVICE_RESET: Record<string, (setConfigs: ServicesTabProps['setConfigs'], saved: any) => void> = {
  'Poda de palmeras': (s, saved) => s.setPalmConfig(saved),
  'Corte de césped': (s, saved) => s.setLawnConfig(saved),
  'Poda de setos': (s, saved) => s.setHedgeConfig(saved),
  'Poda de árboles': (s, saved) => s.setTreePruningConfig(saved),
  'Poda de plantas y arbustos': (s, saved) => s.setShrubConfig(saved),
  'Servicios fitosanitarios': (s, saved) => s.setPhytosanitaryConfig(ensurePhytosanitaryPersistedConfig(saved)),
  'Desbroce de malas hierbas': (s, saved) => s.setWeedingConfig(saved),
};

const ServicesTab: React.FC<ServicesTabProps> = ({
  sortedServices,
  watchedServices,
  handleToggleService,
  uncoveredServiceIds: uncoveredServiceIdsProp,
  canActivateService,
  handleExpand,
  handleWrapperSave,
  configs,
  setConfigs,
  savedConfigs,
  licenseStatus,
  savedQuoteConfigs,
  onSaveQuoteConfig,
  isTeam = false,
  onGoToLicense
}) => {
  const uncoveredServiceIds = new Set(uncoveredServiceIdsProp || []);

  const [slideOverService, setSlideOverService] = useState<any>(null);
  // Guardado manual (fallo 10): cada configurador registra aquí su propia función de
  // guardado (con la transformación que le corresponda) y su estado "hay cambios sin
  // guardar" — igual que el patrón ya usado en Gestión de Disponibilidad.
  const [registeredSave, setRegisteredSave] = useState<(() => Promise<ManualSaveResult>) | null>(null);
  const [isDirty, setIsDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [showResetOptions, setShowResetOptions] = useState(false);
  // Por presupuesto: «Restablecer» vuelve a montar el formulario con lo guardado.
  const [quoteFormKey, setQuoteFormKey] = useState(0);
  const quoteModeOpen = isQuoteMode(slideOverService);
  const { openConfirm, confirmDialog } = useConfirmDialog();

  // Lo último que dice ProfileSettings sobre «¿se puede activar?»: tras guardar, esa respuesta cambia en
  // el siguiente pintado, así que se lee de la referencia y no de lo que había al pulsar «Guardar».
  const canActivateRef = useRef(canActivateService);
  canActivateRef.current = canActivateService;
  const toggleRef = useRef(handleToggleService);
  toggleRef.current = handleToggleService;

  // Guardó un precio válido de un servicio que sigue apagado: se ofrece activarlo ahora (si no, el
  // servicio se quedaba «configurado» sin que nada dijera que falta un último toque).
  const offerActivation = (service: { id: string; name: string } | null) => {
    if (!service || watchedServices.includes(service.id)) return;
    window.setTimeout(() => {
      if (!canActivateRef.current(service.id)) return;
      toast.custom(
        (t) => (
          <div className="flex max-w-sm items-center gap-3 rounded-xl border border-gray-200 bg-white p-3 shadow-lg" role="status">
            <p className="min-w-0 flex-1 text-sm text-gray-900">Precio guardado. ¿Activas <strong>{service.name}</strong> ahora?</p>
            <button
              type="button"
              onClick={() => { toast.dismiss(t.id); toggleRef.current(service.id); }}
              className="inline-flex min-h-11 shrink-0 items-center rounded-xl bg-emerald-700 px-4 text-sm font-bold text-white hover:bg-emerald-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2 [touch-action:manipulation]"
            >
              Activar
            </button>
          </div>
        ),
        { id: `offer-activate-${service.id}`, duration: 9000 },
      );
    }, 250);
  };

  // Al abrir un servicio distinto (o cerrar), se descarta el registro del anterior — evita
  // guardar o comprobar cambios de un configurador que ya no está montado.
  useEffect(() => {
    setRegisteredSave(null);
    setIsDirty(false);
    setShowResetOptions(false);
  }, [slideOverService?.id]);

  const closeSlideOver = () => setSlideOverService(null);

  const requestCloseSlideOver = () => {
    if (!isDirty) {
      closeSlideOver();
      return;
    }
    openConfirm({
      title: '¿Deseas guardar los cambios?',
      message: `Tienes cambios sin guardar en la configuración de ${slideOverService?.name}. Si sales sin guardar, se perderán.`,
      confirmLabel: 'Guardar cambios',
      cancelLabel: 'No guardar',
      tone: 'warning',
      onConfirm: async () => {
        setSaving(true);
        const result = await registeredSave?.();
        setSaving(false);
        if (result === 'success') {
          const saved = slideOverService;
          closeSlideOver();
          offerActivation(saved);
        } else if (result === 'invalid') {
          toast.error('Revisa los campos marcados en rojo antes de guardar.');
        }
        // 'error': handleWrapperSave ya mostró su propio aviso; el panel se queda abierto
        // para que el jardinero pueda reintentar sin perder lo escrito.
      },
      onCancel: () => {
        if (slideOverService && !quoteModeOpen && SERVICE_RESET[slideOverService.name]) {
          SERVICE_RESET[slideOverService.name](setConfigs, savedConfigs[slideOverService.name]);
        }
        closeSlideOver();
      },
    });
  };

  const handleSaveClick = async () => {
    if (!registeredSave) return;
    setSaving(true);
    const result = await registeredSave();
    setSaving(false);
    if (result === 'invalid') {
      toast.error('Revisa los campos marcados en rojo antes de guardar.');
    } else if (result === 'success') {
      offerActivation(slideOverService);
    }
  };

  const handleResetToSaved = () => {
    if (slideOverService && SERVICE_RESET[slideOverService.name]) {
      SERVICE_RESET[slideOverService.name](setConfigs, savedConfigs[slideOverService.name]);
    }
    setShowResetOptions(false);
  };

  const handleResetToBlank = () => {
    if (slideOverService && SERVICE_RESET[slideOverService.name]) {
      SERVICE_RESET[slideOverService.name](setConfigs, undefined);
    }
    setShowResetOptions(false);
  };

  return (
    <div className="space-y-4">
      <p className="text-base text-gray-700">Toca un servicio para poner o cambiar su precio. Los clientes solo ven los activados.</p>

      <ul className="divide-y divide-gray-200 border-t border-gray-200">
        {sortedServices.map(service => {
          const isSelected = watchedServices.includes(service.id);

          return (
            <ServiceItem
              key={service.id}
              service={service}
              isActive={isSelected}
              hasError={false}
              canActivate={canActivateService(service.id)}
              price={servicePriceSummary(service, savedConfigs[service.name], savedQuoteConfigs?.[service.id])}
              noTeamMember={uncoveredServiceIds.has(service.id)}
              licenseMissing={!isTeam && isQuoteMode(service) && Boolean(service.quote_options?.requires_license) && licenseStatus !== 'approved'}
              onToggle={() => {
                // Sin precio todavía no se puede activar: en vez de un error, se explica y se abre su
                // configuración (el botón «Activar» claro no es un botón muerto).
                if (!isSelected && !canActivateService(service.id)) {
                  toast(`Primero pon el precio de ${service.name}.`, { icon: 'ℹ️' });
                  setSlideOverService(service);
                  handleExpand(service.id);
                  return;
                }
                handleToggleService(service.id);
              }}
              onConfigClick={() => {
                setSlideOverService(service);
                handleExpand(service.id);
              }}
            />
          );
        })}
      </ul>

      <SlideOver
        isOpen={!!slideOverService}
        onClose={requestCloseSlideOver}
        title={slideOverService?.name || ''}
        headerActions={
          <>
            <button
              type="button"
              onClick={() => (quoteModeOpen ? setQuoteFormKey((key) => key + 1) : setShowResetOptions(true))}
              disabled={!isDirty || saving}
              className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              <RotateCcw className="w-4 h-4" />
              Restablecer
            </button>
            <button
              type="button"
              onClick={() => void handleSaveClick()}
              disabled={!isDirty || saving}
              className={`flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-sm font-bold transition-all ${
                isDirty
                  ? 'bg-emerald-700 text-white shadow-sm hover:bg-emerald-800 active:scale-[0.98]'
                  : 'bg-gray-100 text-gray-400 cursor-not-allowed'
              }`}
            >
              <Save className="w-4 h-4" />
              {saving ? 'Guardando…' : 'Guardar cambios'}
            </button>
          </>
        }
      >
        {slideOverService && quoteModeOpen && (
          <div className="pb-[calc(8rem+env(safe-area-inset-bottom))] sm:pb-12">
            <QuoteModePricingConfigurator
              key={`${slideOverService.id}:${quoteFormKey}`}
              options={slideOverService.quote_options}
              savedConfig={savedQuoteConfigs?.[slideOverService.id]}
              onSave={async (config) => (await onSaveQuoteConfig?.(slideOverService.id, config)) ?? false}
              registerSave={(fn) => setRegisteredSave(() => fn)}
              onDirtyChange={setIsDirty}
              licenseStatus={licenseStatus}
              isTeam={isTeam}
              onGoToLicense={() => { setSlideOverService(null); onGoToLicense(); }}
            />
          </div>
        )}
        {slideOverService && !quoteModeOpen && (
          <div className="pb-[calc(8rem+env(safe-area-inset-bottom))] sm:pb-12">
            {slideOverService.name === 'Poda de palmeras' && (
              <PalmPricingConfigurator
                value={configs.palmConfig}
                initialConfig={savedConfigs['Poda de palmeras']}
                onChange={setConfigs.setPalmConfig}
                onSave={(c) => handleWrapperSave('Poda de palmeras', c)}
                registerSave={(fn) => setRegisteredSave(() => fn)}
                onDirtyChange={setIsDirty}
              />
            )}
            {slideOverService.name === 'Corte de césped' && (
              <LawnPricingConfigurator
                value={configs.lawnConfig}
                initialConfig={savedConfigs['Corte de césped']}
                onChange={setConfigs.setLawnConfig}
                onSave={(c) => handleWrapperSave('Corte de césped', c)}
                registerSave={(fn) => setRegisteredSave(() => fn)}
                onDirtyChange={setIsDirty}
              />
            )}
            {slideOverService.name === 'Poda de setos' && (
              <HedgePricingConfigurator
                value={configs.hedgeConfig}
                initialConfig={savedConfigs['Poda de setos']}
                onChange={setConfigs.setHedgeConfig}
                onSave={(c) => handleWrapperSave('Poda de setos', c)}
                registerSave={(fn) => setRegisteredSave(() => fn)}
                onDirtyChange={setIsDirty}
              />
            )}
            {slideOverService.name === 'Poda de árboles' && (
              <TreePruningConfigurator
                value={configs.treePruningConfig}
                initialConfig={savedConfigs['Poda de árboles']}
                onChange={setConfigs.setTreePruningConfig}
                onSave={(c) => handleWrapperSave('Poda de árboles', c)}
                registerSave={(fn) => setRegisteredSave(() => fn)}
                onDirtyChange={setIsDirty}
              />
            )}
            {slideOverService.name === 'Poda de plantas y arbustos' && (
              <ShrubPricingConfigurator
                value={configs.shrubConfig}
                initialConfig={savedConfigs['Poda de plantas y arbustos']}
                onChange={setConfigs.setShrubConfig}
                onSave={(c) => handleWrapperSave('Poda de plantas y arbustos', c)}
                registerSave={(fn) => setRegisteredSave(() => fn)}
                onDirtyChange={setIsDirty}
              />
            )}
            {slideOverService.name === 'Servicios fitosanitarios' && (
              <PhytosanitaryPricingConfigurator
                value={configs.phytosanitaryConfig}
                initialConfig={savedConfigs['Servicios fitosanitarios']}
                onChange={setConfigs.setPhytosanitaryConfig}
                onSave={(c) => handleWrapperSave('Servicios fitosanitarios', c)}
                registerSave={(fn) => setRegisteredSave(() => fn)}
                onDirtyChange={setIsDirty}
                licenseStatus={licenseStatus}
                onGoToLicense={() => { setSlideOverService(null); onGoToLicense(); }}
              />
            )}
            {slideOverService.name === 'Desbroce de malas hierbas' && (
              <WeedingPricingConfigurator
                value={configs.weedingConfig}
                initialConfig={savedConfigs['Desbroce de malas hierbas']}
                onChange={setConfigs.setWeedingConfig}
                onSave={(c) => handleWrapperSave('Desbroce de malas hierbas', c)}
                registerSave={(fn) => setRegisteredSave(() => fn)}
                onDirtyChange={setIsDirty}
                licenseStatus={licenseStatus}
                onGoToLicense={() => { setSlideOverService(null); onGoToLicense(); }}
              />
            )}
          </div>
        )}
      </SlideOver>

      <ResetOptionsModal
        isOpen={showResetOptions}
        serviceName={slideOverService?.name || ''}
        onResetToSaved={handleResetToSaved}
        onResetToBlank={handleResetToBlank}
        onClose={() => setShowResetOptions(false)}
      />

      {confirmDialog}
    </div>
  );
};

export default ServicesTab;
