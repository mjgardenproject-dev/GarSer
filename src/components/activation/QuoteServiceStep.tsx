import React from 'react';
import PhytosanitaryLicenseUpload from '../gardener/PhytosanitaryLicenseUpload';
import QuoteModePricingConfigurator from '../gardener/QuoteModePricingConfigurator';
import type { ManualSaveResult } from '../../hooks/useManualSave';
import type { QuoteConfig, QuoteOptions } from '../../shared/quoteModeCore';
import { serviceInfo, type ActivationServiceName } from '../../activation/serviceCatalog';
import { notifySetupChanged } from '../../utils/setupEvents';

// Un servicio por presupuesto dentro de «Activa tu cuenta»: el mismo formulario corto de «Mi perfil →
// Servicios» (aviso, precio por hora y restos) y, si hace falta carnet, dónde subirlo.

interface Props {
  serviceName: ActivationServiceName;
  options: QuoteOptions;
  savedConfig: unknown;
  licenseStatus: 'pending' | 'approved' | 'rejected' | 'expired' | null;
  isTeam: boolean;
  onSave: (config: QuoteConfig) => Promise<boolean>;
  registerSave: (save: () => Promise<ManualSaveResult>) => void;
}

const QuoteServiceStep: React.FC<Props> = ({ serviceName, options, savedConfig, licenseStatus, isTeam, onSave, registerSave }) => (
  <div>
    <p className="text-sm font-semibold text-emerald-800">{serviceInfo(serviceName).short}</p>
    <h1 className="mt-1 text-2xl font-bold leading-tight text-gray-900">{serviceName}</h1>
    <div className="mt-5">
      <QuoteModePricingConfigurator
        options={options}
        savedConfig={savedConfig}
        onSave={onSave}
        registerSave={registerSave}
        licenseStatus={licenseStatus}
        isTeam={isTeam}
        onGoToLicense={() => document.getElementById('activation-license')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
      />
    </div>
    {options.requires_license && (
      <div className="mt-5" id="activation-license">
        <PhytosanitaryLicenseUpload
          onSubmitted={notifySetupChanged}
          intro="Sin el carnet aprobado puedes guardar tu precio, pero no te llegarán solicitudes. GarSer lo revisa y te avisa."
        />
      </div>
    )}
  </div>
);

export default QuoteServiceStep;
