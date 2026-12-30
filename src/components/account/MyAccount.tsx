import { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import PushNotificationsCard from './PushNotificationsCard';
import BookingLinkCard from './BookingLinkCard';
import { useAuth } from '../../contexts/AuthContext';
import { useAccount } from '../../contexts/AccountContext';
import { normalizeAccountRole } from '../../lib/accountRole';
import { useProviderMode } from '../../hooks/useProviderMode';
import { supabase } from '../../lib/supabase';
import { toast } from 'react-hot-toast';
import { Camera, Lock, Trash2, AlertTriangle, CheckCircle2, UploadCloud, CheckCircle } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import CookieSettingsButton from '../common/CookieSettingsButton';
import AppHeader from '../common/AppHeader';
import InstallAppPrompt from '../common/InstallAppPrompt';
import { useConfirmDialog } from '../common/ConfirmDialog';
import {
  closeOwnAccount, describeClosureBlockers, describeClosureOutcome, fetchSelfClosurePlan, markAccountClosed,
  type SelfClosurePlan,
} from '../../utils/selfAccountClosure';

function MyAccount() {
  const { user, signOut, signOutEverywhere } = useAuth();
  const { role: accountRole } = useAccount();
  const { isTeam, isApprovedProfessional } = useProviderMode();
  const navigate = useNavigate();
  const [myProfile, setMyProfile] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [sendingReset, setSendingReset] = useState(false);
  const [showPasswordResetModal, setShowPasswordResetModal] = useState(false);

  const [avatarPreview, setAvatarPreview] = useState<string | null>(null);
  const [avatarFile, setAvatarFile] = useState<File | null>(null);
  const [savingAvatar, setSavingAvatar] = useState(false);
  const [closing, setClosing] = useState(false);
  const [closurePlan, setClosurePlan] = useState<SelfClosurePlan | null>(null);
  const { openConfirm, confirmDialog } = useConfirmDialog();

  useEffect(() => {
    setAvatarPreview(null);
  }, []);

  useEffect(() => {
    const fetchProfile = async () => {
      if (!user?.id) return;
      const { data } = await supabase
        .from('profiles')
        .select('*')
        // `user_id` y no `id`: son columnas distintas y esta buscaba por la equivocada, asi
        // que "Mi Cuenta" cargaba vacia para todo el mundo.
        .or(`id.eq.${user.id},user_id.eq.${user.id}`)
        .limit(1);
      const p = data?.[0] || null;
      setMyProfile(p);
      setAvatarPreview(p?.avatar_url || null);
    };
    fetchProfile();
  }, [user?.id]);

  const onAvatarChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0] || null;
    setAvatarFile(f);
    if (f) setAvatarPreview(URL.createObjectURL(f));
  };

  const saveAvatar = async () => {
    if (!user?.id || !avatarFile) return;
    setSavingAvatar(true);
    try {
      const ext = (avatarFile.name.split('.').pop() || 'jpg').toLowerCase();
      const path = `${user.id}/avatar/${Date.now()}.${ext}`;
      const { error: uploadError } = await supabase.storage
        .from('applications')
        .upload(path, avatarFile, { upsert: true });
      if (uploadError) throw uploadError;
      const { data } = await supabase.storage.from('applications').getPublicUrl(path);
      const publicUrl = data.publicUrl;
      // PH-01: la clave es `user_id` (con `id` no se tocaba ninguna fila y decía «actualizada»), y
      // se comprueba que de verdad se ha guardado.
      const { data: saved, error: updateError } = await supabase
        .from('profiles')
        .update({ avatar_url: publicUrl })
        .eq('user_id', user.id)
        .select('user_id');
      if (updateError) throw updateError;
      if (!saved?.length) throw new Error('No se ha podido guardar la foto. Vuelve a intentarlo.');
      setAvatarPreview(publicUrl);
      setMyProfile((prev: any) => ({ ...(prev || {}), avatar_url: publicUrl }));
      toast.success('Foto de perfil actualizada');
    } catch (e: any) {
      toast.error(e?.message || 'Error al actualizar la foto');
    } finally {
      setSavingAvatar(false);
    }
  };

  const sendPasswordReset = () => {
    setShowPasswordResetModal(true);
  };

  const confirmPasswordReset = async () => {
    if (!user?.email) {
      toast.error('No hay email asociado a la cuenta');
      return;
    }
    setSendingReset(true);
    try {
      // Usamos el origen (root) para asegurar que la URL está en la whitelist de Supabase
      // AuthContext manejará la redirección a /reset-password al detectar el evento PASSWORD_RECOVERY
      const redirectTo = window.location.origin;
      const { error } = await supabase.auth.resetPasswordForEmail(user.email, { redirectTo });
      if (error) throw error;
      toast.success('Email de recuperación enviado');
      setShowPasswordResetModal(false);
    } catch (e: any) {
      toast.error(e?.message || 'Error enviando recuperación');
    } finally {
      setSendingReset(false);
    }
  };

  // PH-01: baja real (la misma que la del admin, F6). Antes actualizaba una columna equivocada desde
  // el navegador y decía «Cuenta cerrada» sin tocar nada. Primero el análisis del servidor: qué lo
  // impide o qué pasará; después la confirmación, y al final fuera la sesión.
  const reviewClosure = async () => {
    if (!user?.id) return;
    setClosing(true);
    try {
      setClosurePlan(await fetchSelfClosurePlan());
    } catch (e: any) {
      toast.error(e?.message || 'No se ha podido revisar tu cuenta.');
    } finally {
      setClosing(false);
    }
  };

  const confirmClosure = () => {
    const mode = closurePlan?.mode;
    if (mode !== 'delete' && mode !== 'deactivate') return;
    openConfirm({
      title: '¿Cerrar tu cuenta para siempre?',
      message: describeClosureOutcome(closurePlan!).join(' '),
      confirmLabel: 'Cerrar mi cuenta',
      cancelLabel: 'No, mantenerla',
      tone: 'danger',
      onConfirm: async () => {
        setClosing(true);
        try {
          await closeOwnAccount(mode);
          markAccountClosed();
          await signOut();
        } catch (e: any) {
          toast.error(e?.message || 'No se ha podido cerrar tu cuenta.');
          await reviewClosure();
        } finally {
          setClosing(false);
        }
      },
    });
  };

  // Tipo de cuenta desde profiles.role (F0 de GarSer Empresas), no desde user_metadata.
  // Un solo tipo de profesional (D31): autónomo o equipo es un modo, no un tipo de cuenta.
  const ROLE_LABEL: Record<string, string> = { gardener: 'Jardinero', employee: 'Empleado', admin: 'Admin', client: 'Cliente' };
  const effectiveRole = normalizeAccountRole(myProfile?.role) || accountRole || 'client';

  return (
    <div>
      {isApprovedProfessional
        ? <AppHeader title="Cuenta y avisos" onBack={() => navigate('/mi-negocio')} />
        : <AppHeader title="Mi Cuenta" onBack={() => navigate('/dashboard')} backLabel="Salir" />}

      <div className="max-w-full sm:max-w-3xl md:max-w-4xl mx-auto px-4 py-4 sm:p-6">
      <div className="grid grid-cols-1 gap-4 sm:gap-6">
        <InstallAppPrompt />

        <div className="bg-white border border-gray-200 rounded-xl p-4 sm:p-6 shadow-sm hover:shadow-lg transition-shadow">
          <div className="flex items-center gap-4 justify-start sm:justify-between mb-3">
            <div className="min-w-0">
              <div className="text-lg font-semibold text-gray-900">Perfil</div>
              <div className="text-sm text-gray-600 truncate">{(myProfile?.full_name || user?.email) || ''} · {effectiveRole === 'gardener' && isTeam ? 'Empresa' : (ROLE_LABEL[effectiveRole] ?? 'Cliente')}</div>
            </div>
            <div className="shrink-0">
              {avatarPreview ? (
                <img src={avatarPreview} className="w-14 h-14 sm:w-16 sm:h-16 rounded-full object-cover ring-2 ring-white" />
              ) : (
                <div className="w-14 h-14 sm:w-16 sm:h-16 rounded-full bg-gray-200" />
              )}
            </div>
          </div>
          <div className="flex items-center gap-3">
            <label className="px-3 py-3 sm:py-2 bg-gray-100 hover:bg-gray-200 rounded-lg cursor-pointer inline-flex items-center text-sm font-medium">
              <UploadCloud className="w-4 h-4 mr-2" />
              Cambiar foto
              <input type="file" className="hidden" accept="image/*" onChange={onAvatarChange} />
            </label>
            <button
              onClick={saveAvatar}
              disabled={!avatarFile || savingAvatar}
              className="px-3 py-3 sm:py-2 bg-emerald-700 text-white rounded-lg disabled:opacity-50 text-sm font-medium"
            >
              Guardar
            </button>
          </div>
        </div>

        {/* Autónomos y empresas: la empresa también reparte su enlace a sus clientes
            (/reservar/<id de la cuenta de empresa>?c=<clave> abre su perfil y fija la reserva a ella). */}
        {effectiveRole === 'gardener' && <BookingLinkCard />}

        <PushNotificationsCard />

        <div className="bg-white border border-gray-200 rounded-xl p-4 sm:p-6 shadow-sm hover:shadow-lg transition-shadow">
          <div className="flex items-center mb-3">
            <Lock className="w-5 h-5 text-green-600 mr-2" />
            <div className="text-lg font-semibold text-gray-900">Seguridad</div>
          </div>
          <div className="flex items-center justify-between">
            <div className="text-sm text-gray-700">Enviar email para recuperar contraseña</div>
            <button
              onClick={sendPasswordReset}
              disabled={sendingReset}
              className="px-3 py-3 sm:py-2 bg-gray-100 hover:bg-gray-200 rounded-lg text-sm font-medium"
            >
              Enviar
            </button>
          </div>
          {/* El profesional no tiene «Salir» en la cabecera del móvil: está aquí. */}
          {isApprovedProfessional && (
            <div className="mt-3 flex items-center justify-between gap-3 border-t border-gray-100 pt-3">
              <div className="text-sm text-gray-700">Cerrar sesión en este dispositivo</div>
              <button
                onClick={() => { void signOut().then(() => navigate('/auth')); }}
                className="min-h-11 shrink-0 rounded-lg bg-gray-100 px-3 text-sm font-medium hover:bg-gray-200"
              >
                Cerrar sesión
              </button>
            </div>
          )}
          {/* R-06: cerrar sesión es solo en este dispositivo; esto cierra todos (móvil perdido, etc.). */}
          <div className="mt-3 flex items-center justify-between gap-3 border-t border-gray-100 pt-3">
            <div className="text-sm text-gray-700">Cerrar sesión en todos tus dispositivos</div>
            <button
              onClick={() => {
                if (window.confirm('Se cerrará tu sesión en todos los dispositivos donde hayas entrado, también en este. ¿Continuar?')) {
                  void signOutEverywhere();
                }
              }}
              className="shrink-0 px-3 py-3 sm:py-2 bg-gray-100 hover:bg-gray-200 rounded-lg text-sm font-medium"
            >
              Cerrar todas
            </button>
          </div>
        </div>

        {/* QA-007: quien ya tiene la sesión abierta no ve el pie de la web pública: «Configurar cookies» también aquí. */}
        <div className="bg-white border border-gray-200 rounded-xl p-4 sm:p-6 shadow-sm">
          <div className="text-lg font-semibold text-gray-900 mb-3">Cookies y privacidad</div>
          <div className="flex items-center justify-between gap-3">
            <div className="text-sm text-gray-700">Cambia o retira lo que aceptaste sobre las cookies de publicidad.</div>
            <CookieSettingsButton className="shrink-0 min-h-11 px-3 py-3 sm:py-2 bg-gray-100 hover:bg-gray-200 rounded-lg text-sm font-medium" />
          </div>
          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 border-t border-gray-100 pt-3 text-sm">
            <Link to="/privacidad" className="min-h-11 inline-flex items-center font-medium text-green-700 underline">Política de privacidad</Link>
            <Link to="/cookies" className="min-h-11 inline-flex items-center font-medium text-green-700 underline">Política de cookies</Link>
          </div>
        </div>

        <div className="bg-white border border-gray-200 rounded-xl p-4 sm:p-6 shadow-sm hover:shadow-lg transition-shadow">
          <div className="flex items-center mb-3">
            <Trash2 className="w-5 h-5 text-red-600 mr-2" />
            <div className="text-lg font-semibold text-gray-900">Cerrar cuenta</div>
          </div>
          {!closurePlan && (
            <>
              <p className="text-sm text-gray-700 mb-3">
                Antes de cerrarla te diremos si tienes algo pendiente y qué se borra.
              </p>
              <button
                onClick={reviewClosure}
                disabled={closing}
                aria-busy={closing}
                className="min-h-11 px-3 py-3 sm:py-2 bg-red-600 text-white rounded-lg text-sm font-medium disabled:opacity-50"
              >
                {closing ? 'Revisando…' : 'Cerrar cuenta'}
              </button>
            </>
          )}
          {closurePlan?.mode === 'blocked' && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900" aria-live="polite">
              <p className="flex items-center gap-1.5 font-semibold"><AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" /> Aún no puedes cerrar tu cuenta</p>
              <ul className="mt-1 list-disc space-y-1 pl-5 break-words">
                {describeClosureBlockers(closurePlan).map((line) => <li key={line}>{line}</li>)}
              </ul>
              <div className="mt-3 flex flex-wrap gap-2">
                <button onClick={() => navigate('/bookings')} className="min-h-11 rounded-lg bg-white px-3 text-sm font-medium text-gray-800 ring-1 ring-gray-300">
                  Ver mis reservas
                </button>
                <button onClick={() => setClosurePlan(null)} className="min-h-11 rounded-lg px-3 text-sm font-medium text-gray-700">
                  Volver
                </button>
              </div>
            </div>
          )}
          {(closurePlan?.mode === 'delete' || closurePlan?.mode === 'deactivate') && (
            <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-900" aria-live="polite">
              <p className="font-semibold">Esto es lo que pasará</p>
              <ul className="mt-1 list-disc space-y-1 pl-5 break-words">
                {describeClosureOutcome(closurePlan).map((line) => <li key={line}>{line}</li>)}
              </ul>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  onClick={confirmClosure}
                  disabled={closing}
                  aria-busy={closing}
                  className="min-h-11 rounded-lg bg-red-600 px-3 text-sm font-medium text-white disabled:opacity-50"
                >
                  {closing ? 'Cerrando…' : 'Cerrar mi cuenta'}
                </button>
                <button onClick={() => setClosurePlan(null)} disabled={closing} className="min-h-11 rounded-lg bg-white px-3 text-sm font-medium text-gray-800 ring-1 ring-gray-300">
                  Cancelar
                </button>
              </div>
            </div>
          )}
        </div>
      {showPasswordResetModal && createPortal(
        <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
          <div className="bg-white w-full max-w-md rounded-2xl shadow-2xl p-6 animate-in fade-in zoom-in duration-200">
            <div className="flex flex-col items-center text-center">
              <div className="w-16 h-16 bg-yellow-100 rounded-full flex items-center justify-center mb-6 shrink-0">
                <AlertTriangle className="w-8 h-8 text-yellow-600" />
              </div>
              
              <h3 className="text-xl font-bold text-gray-900 mb-4">
                ¿Enviar correo de recuperación?
              </h3>
              
              <div className="bg-yellow-50 rounded-xl p-4 mb-6 w-full text-left">
                <p className="text-sm text-gray-700">
                  Se enviará un enlace a tu correo electrónico <strong>{user?.email}</strong> para restablecer tu contraseña.
                </p>
                <p className="text-sm text-gray-700 mt-2">
                  Si continúas, recibirás un email con las instrucciones.
                </p>
              </div>

              <div className="flex flex-col gap-3 w-full">
                 <button
                   onClick={confirmPasswordReset}
                   disabled={sendingReset}
                   className="w-full py-3 px-4 bg-emerald-700 hover:bg-emerald-800 text-white rounded-xl font-semibold transition-colors shadow-sm disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center"
                 >
                   {sendingReset ? (
                     <>Enviando...</>
                   ) : (
                     <>Confirmar</>
                   )}
                 </button>
                 <button
                   onClick={() => setShowPasswordResetModal(false)}
                   disabled={sendingReset}
                   className="w-full py-3 px-4 bg-white border-2 border-gray-100 hover:bg-gray-50 text-gray-700 rounded-xl font-semibold transition-colors"
                 >
                   Cancelar
                 </button>
              </div>
            </div>
          </div>
        </div>,
        document.body
      )}
      {confirmDialog}
      </div>
      </div>
    </div>
  );
};

export default MyAccount;
