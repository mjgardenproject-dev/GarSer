import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, SearchX } from 'lucide-react';
import { useBooking } from '../../../contexts/BookingContext';
import { resetServiceModes, type ServiceMode } from '../../../hooks/useServiceModes';
import { useProviderLinkProfile } from '../../../hooks/useProviderLinkProfile';
import { classifyProviderLinkBlock, describeProviderLinkBlock, type ProviderLinkBlockReason } from '../../../utils/providerLink';
import { isBookingAuthorityError } from '../../../utils/bookingAuthorityService';
import { findQuoteProviders } from '../../../utils/quoteRequestService';
import QuoteProviderList, { describeQuoteProviders, QuoteProviderSkeleton, type QuoteProviderOption } from '../../../components/quotes/QuoteProviderList';
import ProviderLinkBlockedState from '../ProviderLinkBlockedState';
import ProviderLinkBanner from '../ProviderLinkBanner';
import QuoteStepLayout, { QuotePrimaryButton } from './QuoteStepLayout';

const todayIso = () => new Date().toISOString().slice(0, 10);

/** Paso 4 por presupuesto: a quién se lo pides. Uno solo, y sin precio porque aún no lo hay. */
const QuoteProvidersPage: React.FC<{ modes: ServiceMode[] }> = ({ modes }) => {
  const { bookingData, setBookingData, setCurrentStep } = useBooking();
  const linkedId = bookingData.restrictedGardenerId || '';
  const { profile: linkedProfile } = useProviderLinkProfile(linkedId);
  const [state, setState] = useState<{ status: 'loading' | 'ready' | 'error'; options: QuoteProviderOption[]; codes: string[]; error?: string; unavailable?: boolean }>({ status: 'loading', options: [], codes: [] });
  const selectedId = bookingData.providerId;

  const load = useCallback(async () => {
    setState({ status: 'loading', options: [], codes: [] });
    try {
      const found = await findQuoteProviders(bookingData, modes);
      const options = await describeQuoteProviders(found.providers);
      setState({ status: 'ready', options, codes: found.exclusionCodes });
      setBookingData((prev) => ({
        providerId: options.some((option) => option.providerId === prev.providerId) ? prev.providerId : options.length === 1 ? options[0].providerId : '',
      }));
    } catch (error) {
      const code = isBookingAuthorityError(error) ? error.code : '';
      const unavailable = code === 'service_unavailable' || code === 'quote_mode_off';
      if (unavailable) resetServiceModes();
      setState({ status: 'error', options: [], codes: [], unavailable, error: isBookingAuthorityError(error) ? error.message : 'No se han podido cargar los profesionales.' });
    }
    // Se busca al entrar y al soltar el enlace; los datos no cambian mientras se está aquí.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkedId]);
  useEffect(() => { void load(); }, [load]);

  const blockReason: ProviderLinkBlockReason | null = linkedId && state.status === 'ready' && state.options.length === 0
    ? classifyProviderLinkBlock({ offersService: !state.codes.includes('inactive_service'), exclusionCode: state.codes[0], hasClientCoordinates: Boolean(bookingData.addressCoordinates) })
    : null;
  const blockCopy = blockReason ? describeProviderLinkBlock(blockReason, {
    providerName: linkedProfile?.fullName || '',
    serviceName: modes[0]?.name,
    multiService: modes.length > 1,
    maxDistanceKm: linkedProfile?.maxDistanceKm,
    windowStart: todayIso(),
    windowEnd: new Date(Date.now() + 29 * 86_400_000).toISOString().slice(0, 10),
  }) : null;

  const handleBlockPrimary = () => {
    switch (blockCopy?.primaryAction) {
      case 'change_address': setCurrentStep(0); break;
      case 'change_services': setCurrentStep(1); break;
      case 'review_details': setCurrentStep(2); break;
      default: void load();
    }
  };

  const chosen = state.options.find((option) => option.providerId === selectedId);
  const secondary = 'inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500 focus-visible:ring-offset-2 [touch-action:manipulation]';

  return (
    <QuoteStepLayout
      title="Elige a quién pedírselo"
      step={4}
      onBack={() => setCurrentStep(2)}
      backLabel="Volver a los detalles"
      footer={state.options.length > 0 ? (
        <QuotePrimaryButton onClick={() => setCurrentStep(4)} disabled={!chosen}>
          {chosen ? 'Revisar y enviar' : 'Elige un profesional'}
        </QuotePrimaryButton>
      ) : undefined}
    >
      {linkedProfile?.fullName && <ProviderLinkBanner providerName={linkedProfile.fullName} />}
      {state.status === 'loading' && <QuoteProviderSkeleton />}

      {state.status === 'error' && (
        <div role="alert" className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          <p>{state.error}</p>
          <button type="button" className={`mt-3 ${secondary}`} onClick={() => (state.unavailable ? setCurrentStep(1) : void load())}>
            {!state.unavailable && <RefreshCw aria-hidden="true" className="h-4 w-4" />}
            {state.unavailable ? 'Volver a los servicios' : 'Reintentar'}
          </button>
        </div>
      )}

      {state.options.length > 0 && (
        <>
          <p className="mb-3 text-sm leading-6 text-gray-700">Tus fotos solo las verá el profesional que elijas. Tiene 24 horas para contestarte.</p>
          <QuoteProviderList options={state.options} selectedId={selectedId} onSelect={(providerId) => setBookingData({ providerId })} />
        </>
      )}

      {blockReason && blockCopy && (
        <ProviderLinkBlockedState
          reason={blockReason}
          // Aún no hay fecha que buscar más adelante: solo se puede volver a mirar.
          copy={blockCopy.primaryAction === 'search_later'
            ? { ...blockCopy, detail: 'No le queda ningún hueco libre en los próximos 30 días.', primaryAction: 'retry', primaryLabel: 'Volver a mirar' }
            : blockCopy}
          onPrimary={handleBlockPrimary}
          onShowOtherProviders={() => setBookingData({ restrictedGardenerId: undefined, providerLinkCode: undefined })}
        />
      )}

      {!linkedId && state.status === 'ready' && state.options.length === 0 && (
        <div className="mt-6 rounded-2xl border border-gray-200 bg-white p-6 text-center">
          <SearchX aria-hidden="true" className="mx-auto h-10 w-10 text-gray-400" />
          <h2 className="mt-3 text-lg font-bold text-gray-900">Ahora mismo no hay nadie en tu zona</h2>
          <p className="mt-2 text-sm leading-6 text-gray-600">
            {modes.length > 1
              ? 'Ningún profesional cercano hace todos los servicios que has elegido. Prueba a pedirlos por separado.'
              : 'Ningún profesional cercano puede hacer este servicio ahora. Vuelve a mirar en unos días.'}
          </p>
          <div className="mt-4 flex flex-col gap-2">
            <button type="button" className={secondary} onClick={() => setCurrentStep(1)}>Cambiar los servicios</button>
            <button type="button" className={secondary} onClick={() => setCurrentStep(0)}>Cambiar la dirección</button>
          </div>
        </div>
      )}
    </QuoteStepLayout>
  );
};

export default QuoteProvidersPage;
