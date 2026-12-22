import React, { useState } from 'react';
import GoogleSignInButton from '../../../components/auth/GoogleSignInButton';
import { LegalConsentNote, OrWithEmail } from '../../../components/auth/SocialAuthBits';
import { supabase } from '../../../lib/supabase';
import { getGoogleClientId } from '../../../utils/googleIdentity';

/** Entrar o crear cuenta sin salir de la solicitud. Al volver, el borrador (y sus fotos) sigue aquí. */
const QuoteAuthCard: React.FC = () => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const redirectUrl = `${window.location.origin}/reservar`;
  const ready = !busy && Boolean(email.trim()) && Boolean(password);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError('');
    setInfo('');
    try { await action(); } catch { setError('No se ha podido conectar. Vuelve a intentarlo.'); } finally { setBusy(false); }
  };
  const login = () => run(async () => {
    const { error: failure } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
    if (failure) setError(/confirm/i.test(failure.message) ? 'Antes tienes que confirmar tu correo: mira tu bandeja de entrada.' : 'El correo o la contraseña no son correctos.');
  });
  const register = () => run(async () => {
    const { data, error: failure } = await supabase.auth.signUp({ email: email.trim(), password, options: { emailRedirectTo: redirectUrl } });
    if (failure) setError(/already/i.test(failure.message) ? 'Este correo ya tiene cuenta. Inicia sesión para continuar.' : 'No se ha podido crear la cuenta. Revisa el correo y que la contraseña tenga al menos 6 caracteres.');
    else if (!data.session) setInfo('Te hemos enviado un correo para confirmar tu cuenta. Ábrelo en este mismo dispositivo: aquí se quedan tus fotos.');
  });

  const field = 'w-full rounded-xl border border-gray-300 px-4 py-3 text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500';
  return (
    <section aria-labelledby="quote-auth-title" className="mb-4 rounded-2xl border border-gray-200 bg-white p-4">
      <h2 id="quote-auth-title" className="text-base font-semibold text-gray-900">Entra para enviar la solicitud</h2>
      <p className="mt-1 text-sm leading-6 text-gray-600">Así podemos avisarte cuando te contesten.</p>
      <div className="mt-3 space-y-3">
        {getGoogleClientId() && (
          <>
            <GoogleSignInButton context="use" redirectPath="/reservar" shareUrl={redirectUrl} oneTap onSignedIn={() => setError('')} />
            <OrWithEmail />
          </>
        )}
        <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); if (ready) void login(); }}>
          <div>
            <label htmlFor="quote-auth-email" className="mb-1 block text-sm font-medium text-gray-700">Correo electrónico</label>
            <input id="quote-auth-email" type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} className={field} />
          </div>
          <div>
            <label htmlFor="quote-auth-password" className="mb-1 block text-sm font-medium text-gray-700">Contraseña</label>
            <input id="quote-auth-password" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} className={field} />
          </div>
          <div aria-live="polite">
            {error && <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
            {info && <p className="rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{info}</p>}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button type="submit" disabled={!ready} className="min-h-[48px] rounded-xl bg-emerald-700 px-3 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500 focus-visible:ring-offset-2 [touch-action:manipulation]">Iniciar sesión</button>
            <button type="button" onClick={() => void register()} disabled={!ready} className="min-h-[48px] rounded-xl border border-gray-300 bg-white px-3 text-sm font-semibold text-gray-800 hover:bg-gray-50 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500 focus-visible:ring-offset-2 [touch-action:manipulation]">Crear cuenta</button>
          </div>
        </form>
        <LegalConsentNote />
      </div>
    </section>
  );
};

export default QuoteAuthCard;
