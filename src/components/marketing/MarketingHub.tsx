import React, { useEffect, useMemo, useState } from 'react';
import { ArrowRight, ChevronRight, Copy, Download, Lightbulb, Loader2, Lock, MessageCircle, Share2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuth } from '../../contexts/AuthContext';
import { useProviderSetupStatus } from '../../hooks/useProviderSetupStatus';
import { useMarketingProfile } from '../../hooks/useMarketingProfile';
import { usePublicBillingTerms } from '../../hooks/usePublicBillingTerms';
import { ownClientsLine } from '../../config/billingCopy';
import FoldSection from '../common/FoldSection';
import { useBackGuard } from '../../hooks/useBackGuard';
import MaterialEditor from './MaterialEditor';
import MaterialPreview from './MaterialPreview';
import { getMaterial, PRINT_MATERIAL_IDS, thumbnailSize, type MaterialId } from '../../utils/marketing/materials';
import {
  bookingUrl,
  buildMarketingContent,
  clientMessages,
  defaultOptions,
  materialFileName,
  whatsappUrl,
  type MarketingOptions,
} from '../../utils/marketing/content';
import { loadImage, renderToBlob } from '../../utils/marketing/renderMaterial';
import { downloadFiles, logMarketingDownload } from '../../utils/marketing/exportMaterial';

// Marketing del profesional (jardinero y empresa): sus materiales para darse a conocer, con su QR
// y la marca de GarSer. Lo que se descarga trae clientes que reservan con él… y da a conocer GarSer.

interface Props {
  /** Lleva al apartado «Completa tu cuenta» (para poder descargar). */
  onCompleteAccount: () => void;
}

const OPTIONS_KEY = 'garser:marketing:options:';

function readSavedOptions(providerId: string): Partial<MarketingOptions> | null {
  try {
    const raw = localStorage.getItem(OPTIONS_KEY + providerId);
    return raw ? (JSON.parse(raw) as Partial<MarketingOptions>) : null;
  } catch {
    return null;
  }
}

const TIPS = [
  { title: 'Una tarjeta en cada trabajo', text: 'Al terminar, deja la tarjeta «Próxima visita»: es como más te vuelven a llamar.' },
  { title: 'Buzonea donde ya trabajas', text: '100 flyers en las calles de tus clientes: los vecinos ya ven cómo dejas los jardines.' },
  { title: 'El QR en tus facturas', text: 'Pega una pegatina en cada factura o presupuesto en papel.' },
  { title: 'Una historia a la semana', text: 'Sube tu flyer o una foto de un jardín terminado cada semana: las historias duran 24 horas.' },
  { title: 'Tu furgoneta, tu anuncio', text: 'Con el vinilo, cada trayecto es publicidad. Ponlo a la altura de los ojos.' },
  { title: 'Pide reseñas', text: 'Pide a tus clientes contentos que valoren el servicio: las reseñas salen en tus materiales.' },
];

const MarketingHub: React.FC<Props> = ({ onCompleteAccount }) => {
  const { user } = useAuth();
  const { status, loading: statusLoading } = useProviderSetupStatus();
  const { profile, error: profileError } = useMarketingProfile(user?.id);
  const [avatar, setAvatar] = useState<HTMLImageElement | null>(null);
  const [options, setOptions] = useState<MarketingOptions | null>(null);
  const [openMaterial, setOpenMaterial] = useState<MaterialId | null>(null);
  const [qrBusy, setQrBusy] = useState(false);

  const closeMaterial = () => {
    setOpenMaterial(null);
    window.scrollTo({ top: 0 });
  };
  // El «atrás» del móvil, con un material abierto, vuelve a la lista.
  useBackGuard(openMaterial !== null, closeMaterial);

  const visibleServices = useMemo(() => (status?.services ?? []).filter((s) => s.visible).map((s) => s.name), [status]);
  const canDownload = Boolean(status && !status.suspended && visibleServices.length > 0);
  // Lo que se dice de los gastos de gestión sale de los ajustes vigentes (y solo en pantalla: lo que se
  // descarga o se copia no lleva nada que pueda dejar de ser cierto).
  const billingTerms = usePublicBillingTerms();

  useEffect(() => {
    let alive = true;
    void loadImage(profile?.avatarUrl ?? null).then((img) => alive && setAvatar(img));
    return () => {
      alive = false;
    };
  }, [profile?.avatarUrl]);

  // Lo que eligió (estilo, titular, servicios…) vale para todos los materiales y se recuerda.
  useEffect(() => {
    if (!profile || !status || options) return;
    const base = defaultOptions(profile, visibleServices, new Date());
    const saved = readSavedOptions(profile.providerId);
    setOptions({ ...base, ...saved, services: (saved?.services ?? base.services).filter((s) => visibleServices.includes(s)) });
  }, [profile, status, options, visibleServices]);

  const changeOptions = (next: MarketingOptions) => {
    setOptions(next);
    if (!profile) return;
    try {
      localStorage.setItem(OPTIONS_KEY + profile.providerId, JSON.stringify(next));
    } catch {
      // Sin almacenamiento: no se recuerda, sin más.
    }
  };

  const link = profile ? bookingUrl(profile.providerId, 'enlace', profile.linkCode) : '';

  // Un contenido por material, que solo cambia si cambian los datos: si no, las vistas previas se
  // repintarían con cualquier cambio de la pantalla.
  const contents = useMemo(() => {
    if (!profile || !options) return null;
    const ids: MaterialId[] = ['social', 'qr_code', ...PRINT_MATERIAL_IDS];
    return Object.fromEntries(
      ids.map((id) => [id, buildMarketingContent({ profile, visibleServices, options, source: id })]),
    ) as Record<MaterialId, ReturnType<typeof buildMarketingContent>>;
  }, [profile, options, visibleServices]);
  const contentFor = (material: MaterialId) => contents?.[material] ?? null;

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(link);
      toast.success('Enlace copiado');
    } catch {
      toast.error('No se ha podido copiar el enlace');
    }
  };

  const shareLink = async () => {
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: profile?.name ?? 'GarSer', url: link });
        return;
      } catch (error) {
        if ((error as { name?: string })?.name === 'AbortError') return;
      }
    }
    await copyLink();
  };

  const downloadQr = async () => {
    const content = contentFor('qr_code');
    if (!content || !profile) return;
    setQrBusy(true);
    try {
      const size = getMaterial('qr_code').sizes[0];
      const blob = await renderToBlob({ material: 'qr_code', size, content, avatar });
      await downloadFiles([new File([blob], materialFileName(profile.name, 'qr_code', size.id), { type: 'image/png' })]);
      void logMarketingDownload('qr_code', [size.id]);
      toast.success('QR descargado');
    } catch {
      toast.error('No se ha podido preparar el QR');
    } finally {
      setQrBusy(false);
    }
  };

  if (profileError) {
    return <p className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">{profileError}</p>;
  }
  if (!profile || !options || (statusLoading && !status)) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-emerald-700" aria-label="Cargando" />
      </div>
    );
  }

  if (openMaterial) {
    return (
      <MaterialEditor
        material={getMaterial(openMaterial)}
        profile={profile}
        visibleServices={visibleServices}
        canDownload={canDownload}
        avatar={avatar}
        options={options}
        onOptionsChange={changeOptions}
        onBack={closeMaterial}
        onCompleteAccount={onCompleteAccount}
      />
    );
  }

  const qrContent = contentFor('qr_code');
  const messages = clientMessages({ kind: profile.kind, link: bookingUrl(profile.providerId, 'whatsapp', profile.linkCode), date: new Date() });
  const withYou = profile.kind === 'company' ? 'con vosotros' : 'contigo';
  const linkButton = 'inline-flex min-h-12 flex-auto items-center whitespace-nowrap justify-center gap-2 rounded-xl border border-gray-300 bg-white px-3 text-base font-semibold text-gray-800 hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600';

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6">
      {!canDownload && (
        <div className="flex flex-col gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 sm:flex-row sm:items-center sm:justify-between" role="status">
          <p className="flex items-start gap-2">
            <Lock className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
            <span>
              {status?.suspended
                ? 'Tu cuenta está suspendida: mientras siga así no puedes descargar materiales.'
                : 'Todavía no apareces a los clientes. Puedes ver tus materiales, pero para descargarlos completa tu cuenta: si alguien escanea tu QR ahora, no podrá reservarte.'}
            </span>
          </p>
          {!status?.suspended && (
            <button type="button" onClick={onCompleteAccount} className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-xl bg-emerald-700 px-4 py-2 font-bold text-white hover:bg-emerald-800">
              Completar mi cuenta
            </button>
          )}
        </div>
      )}

      <section aria-labelledby="qr-title" className="rounded-2xl border border-gray-200 bg-white p-4 sm:p-6">
        <h2 id="qr-title" className="text-xl font-bold text-gray-900">Tu enlace y tu QR</h2>
        <p className="mt-1 text-base text-gray-700">Quien lo abra o lo escanee ve tu perfil y reserva {withYou} online.</p>
        <p className="mt-2 text-base font-semibold text-emerald-800">{ownClientsLine(billingTerms)}</p>
        {qrContent && (
          <MaterialPreview
            material="qr_code"
            size={getMaterial('qr_code').sizes[0]}
            content={qrContent}
            avatar={avatar}
            maxSide={480}
            delayMs={0}
            label="Tu código QR"
            className="mx-auto mt-4 w-44"
          />
        )}
        <p className="mt-4 truncate text-center text-sm text-gray-600" title={link}>{link}</p>
        <button
          type="button"
          onClick={() => void shareLink()}
          className="mt-3 inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-emerald-700 px-4 text-base font-bold text-white hover:bg-emerald-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2"
        >
          <Share2 className="h-5 w-5" aria-hidden="true" /> Compartir mi enlace
        </button>
        <div className="mt-2 flex flex-wrap gap-2">
          <button type="button" onClick={() => void copyLink()} className={linkButton}>
            <Copy className="h-5 w-5 shrink-0" aria-hidden="true" /> Copiar
          </button>
          <button type="button" onClick={() => void downloadQr()} disabled={!canDownload || qrBusy} className={`${linkButton} disabled:cursor-not-allowed disabled:opacity-50`}>
            {qrBusy ? <Loader2 className="h-5 w-5 shrink-0 animate-spin" aria-hidden="true" /> : <Download className="h-5 w-5 shrink-0" aria-hidden="true" />} Descargar QR
          </button>
        </div>
      </section>

      <FoldSection title="Mensajes para WhatsApp" summary={`${messages.length} mensajes listos para tus clientes de siempre`}>
        <ul className="grid gap-3 md:grid-cols-3">
          {messages.map((message) => (
            <li key={message.id} className="flex min-w-0 flex-col rounded-2xl border border-gray-200 bg-white p-4">
              <p className="font-bold text-gray-900">{message.title}</p>
              <p className="mt-2 flex-1 text-sm text-gray-700 [overflow-wrap:anywhere]">{message.text}</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <a
                  href={whatsappUrl(message.text)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-11 flex-auto items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-emerald-700 px-3 text-base font-bold text-white hover:bg-emerald-800"
                >
                  <MessageCircle className="h-4 w-4" aria-hidden="true" /> WhatsApp
                </a>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(message.text).then(
                      () => toast.success('Mensaje copiado'),
                      () => toast.error('No se ha podido copiar'),
                    );
                  }}
                  className="inline-flex min-h-11 flex-auto items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-gray-200 px-3 text-sm font-bold text-gray-800 hover:bg-gray-50"
                >
                  <Copy className="h-4 w-4" aria-hidden="true" /> Copiar
                </button>
              </div>
            </li>
          ))}
        </ul>
      </FoldSection>

      <button
        type="button"
        onClick={() => setOpenMaterial('social')}
        className="flex min-h-14 w-full items-center gap-3 border-t border-gray-200 pt-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 [touch-action:manipulation]"
      >
        <span className="min-w-0 flex-1">
          <span className="block text-lg font-bold text-gray-900">{getMaterial('social').title}</span>
          <span className="block text-base text-gray-600">Para Instagram, Facebook y los estados de WhatsApp</span>
        </span>
        <ChevronRight className="h-6 w-6 shrink-0 text-gray-500" aria-hidden="true" />
      </button>

      <FoldSection title="Para imprimir" summary="Tarjetas, flyers, vinilo, carteles y pegatinas">
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {PRINT_MATERIAL_IDS.map((id) => {
            const material = getMaterial(id);
            const content = contentFor(id);
            return (
              <li key={id}>
                <button
                  type="button"
                  onClick={() => setOpenMaterial(id)}
                  className="flex h-full w-full gap-4 rounded-2xl border border-gray-200 bg-white p-4 text-left hover:border-emerald-300 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500"
                >
                  {content && (
                    <MaterialPreview
                      material={id}
                      size={thumbnailSize(material)}
                      content={content}
                      avatar={avatar}
                      maxSide={360}
                      label={`Vista previa: ${material.title}`}
                      className="flex h-28 w-24 shrink-0 items-center justify-center"
                    />
                  )}
                  <span className="min-w-0">
                    <span className="block font-bold text-gray-900">{material.title}</span>
                    <span className="mt-1 block text-sm text-gray-600">{material.use}</span>
                    <span className="mt-2 inline-flex items-center gap-1 text-sm font-bold text-emerald-700">
                      Personalizar y descargar <ArrowRight className="h-4 w-4" aria-hidden="true" />
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </FoldSection>

      <FoldSection title="Ideas para promocionarte" summary={`${TIPS.length} ideas que funcionan`}>
        <ul className="grid gap-4 sm:grid-cols-2">
          {TIPS.map((tip) => (
            <li key={tip.title} className="flex gap-3">
              <Lightbulb className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" aria-hidden="true" />
              <span>
                <span className="block font-semibold text-gray-900">{tip.title}</span>
                <span className="block text-sm text-gray-600">{tip.text}</span>
              </span>
            </li>
          ))}
        </ul>
      </FoldSection>
    </div>
  );
};

export default MarketingHub;
