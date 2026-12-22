// Las fotos que sube el cliente llegan al profesional (2026-12-22), contra el entorno LOCAL y Stripe en modo TEST.
//
//   F1  paga y cierra el navegador (solo llega el webhook): las fotos quedan en la reserva, en orden
//   F2  webhook repetido y la web a la vez: cada foto una sola vez
//   F3  reserva de 0 € (enlace del profesional, sin Stripe): también llegan
//   F4  permisos: cliente y profesional las ven; un extraño y un visitante sin sesión, no
//   F5  el cliente puede borrar sus borradores, pero no las fotos de una reserva ni las de otro
//   F6  una foto que termina de subir después de pagar la recoge el reloj
//   F7  el reloj borra los borradores de presupuestos abandonados y de reservas cerradas, no los recientes
//   F8  el reloj borra las fotos de una reserva completada hace más de 14 días, salvo con incidencia abierta
//   F9  la baja de cuenta borra las fotos y los borradores del cliente
//   F10 reserva sin fotos: todo sigue igual
//
//   supabase functions serve --env-file <env con STRIPE_WEBHOOK_SECRET>      # otra terminal
//   PHOTOS_FUNCTIONS_ENV=<ese mismo env> node scripts/qa/verify-booking-photos.mjs
//
// Se niega a correr fuera de 127.0.0.1 o con una clave de Stripe que no sea de pruebas. Borra lo que crea.

import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { env, sql, PROVIDER_ID, GARDENER_EMAIL, TEST_PASSWORD } from '../readiness/_harness.mjs';

const { apiUrl, functionsUrl, anonKey, serviceRoleKey } = env();
if (!/^http:\/\/127\.0\.0\.1:/.test(apiUrl)) {
  console.error(`Me niego a correr contra ${apiUrl}: esta verificación crea reservas y las borra.`);
  process.exit(2);
}
const readEnvFile = (file) =>
  Object.fromEntries(
    readFileSync(file, 'utf8').split('\n').filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.split('=')[0], l.slice(l.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '')]),
  );
if (!process.env.PHOTOS_FUNCTIONS_ENV) {
  console.error('Falta PHOTOS_FUNCTIONS_ENV (el env con STRIPE_WEBHOOK_SECRET con el que se sirvieron las funciones).');
  process.exit(2);
}
const functionsEnv = readEnvFile(process.env.PHOTOS_FUNCTIONS_ENV);
const STRIPE_KEY = functionsEnv.STRIPE_SECRET_KEY || '';
const WEBHOOK_SECRET = functionsEnv.STRIPE_WEBHOOK_SECRET || '';
const TICK_SECRET = functionsEnv.LIFECYCLE_TICK_SECRET || '';
if (!STRIPE_KEY.startsWith('sk_test_')) {
  console.error('STRIPE_SECRET_KEY no es una clave de PRUEBAS (sk_test_…). No sigo.');
  process.exit(2);
}

const LAWN = sql("select id from public.services where name = 'Corte de césped' limit 1;").trim();
const INPUT = {
  serviceIds: [LAWN],
  lawnZones: [{ quantity: 300, state: 'normal' }],
  wasteRemoval: false,
  address: 'Marbella centro',
  addressCoordinates: { lat: 36.51, lng: -4.882 },
};
const created = { bookings: new Set(), attempts: new Set(), quotes: new Set(), users: new Set(), intents: new Set() };
const results = [];
const record = (id, description, ok, detail) => {
  results.push({ id, ok });
  console.log(`${ok ? '✅' : '❌'} ${id}  ${description}${detail ? `  — ${String(detail).slice(0, 300)}` : ''}`);
};
const ids = (set) => [...set].map((id) => `'${id}'`).join(',');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function http(url, { method = 'GET', headers = {}, body } = {}) {
  const res = await fetch(url, { method, headers, body });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { ok: res.ok, status: res.status, body: data };
}
const callFunction = (name, body, token) =>
  http(`${functionsUrl}/${name}`, {
    method: 'POST',
    headers: { apikey: anonKey, Authorization: `Bearer ${token || anonKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
const authority = (body, token) => callFunction('booking-authority', body, token);
const payment = (body, token) => callFunction('booking-payment', body, token);
const rpc = (fn, args, token) =>
  http(`${apiUrl}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: { apikey: anonKey, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
const tick = () =>
  http(`${functionsUrl}/booking-lifecycle-tick`, {
    method: 'POST',
    headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}`, 'x-lifecycle-secret': TICK_SECRET, 'Content-Type': 'application/json' },
    body: '{}',
  });

async function stripe(path, { method = 'GET', form } = {}) {
  const res = await fetch(`https://api.stripe.com${path}`, {
    method,
    headers: { Authorization: `Bearer ${STRIPE_KEY}`, ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
    body: form ? new URLSearchParams(form).toString() : undefined,
  });
  return { ok: res.ok, status: res.status, body: await res.json().catch(() => ({})) };
}
const getIntent = async (id) => (await stripe(`/v1/payment_intents/${id}`)).body;
const confirmIntent = (id, method = 'pm_card_visa') =>
  stripe(`/v1/payment_intents/${id}/confirm`, { method: 'POST', form: { payment_method: method, return_url: 'https://garser.es/pago-ok' } });

function signedWebhook(event) {
  const timestamp = Math.floor(Date.now() / 1000);
  const payload = JSON.stringify(event);
  const signature = createHmac('sha256', WEBHOOK_SECRET).update(`${timestamp}.${payload}`).digest('hex');
  return http(`${functionsUrl}/booking-payment-webhook`, {
    method: 'POST',
    headers: { apikey: anonKey, 'Content-Type': 'application/json', 'Stripe-Signature': `t=${timestamp},v1=${signature}` },
    body: payload,
  });
}
const eventFor = (intent, type) => ({
  id: `evt_local_${randomUUID().replace(/-/g, '')}`, object: 'event', api_version: '2024-06-20',
  created: Math.floor(Date.now() / 1000), livemode: false, type,
  data: { object: intent }, pending_webhooks: 1, request: { id: null, idempotency_key: null },
});

async function signUpTempClient(label) {
  const email = `cliente-${label}-${Date.now()}-${Math.floor(Math.random() * 1e4)}@fotos.local`;
  const res = await http(`${apiUrl}/auth/v1/signup`, {
    method: 'POST', headers: { apikey: anonKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'Test123456!', data: { role: 'client', full_name: `Cliente ${label}` } }),
  });
  const id = res.body?.user?.id ?? res.body?.id;
  if (!id || !res.body.access_token) throw new Error(`No se pudo crear el cliente de prueba: ${JSON.stringify(res.body).slice(0, 160)}`);
  created.users.add(id);
  return { id, token: res.body.access_token };
}

let DATE; const HOURS = [];
function pickDate() {
  const dates = sql(`select date::text from public.availability
    where gardener_id='${PROVIDER_ID}' and date >= current_date + 3
    group by date having count(*) filter (where is_available) >= 10
    order by date limit 1`).split('\n').filter(Boolean);
  if (!dates.length) throw new Error('No hay un día con 10+ horas libres para el profesional de prueba.');
  return dates[0];
}

async function preparePayment(client, hour, { photos = [], extra = {} } = {}) {
  const q = await authority({
    action: 'create_quote', serviceId: LAWN, providerId: PROVIDER_ID, date: DATE,
    startTime: `${String(hour).padStart(2, '0')}:00`, bookingInput: INPUT, clientCapabilities: { feeWaiver: 1 }, ...extra,
  }, client.token);
  if (!q.body?.quoteId) throw new Error(`No se pudo presupuestar a las ${hour}:00: ${JSON.stringify(q.body).slice(0, 200)}`);
  created.quotes.add(q.body.quoteId);
  for (const name of photos) await upload(client.token, `drafts/${client.id}/quotes/${q.body.quoteId}/${name}`);
  const res = await payment({ action: 'prepare_payment', quoteId: q.body.quoteId }, client.token);
  const attempt = res.body?.attempt;
  if (attempt?.bookingId) created.bookings.add(attempt.bookingId);
  if (attempt?.attemptId) created.attempts.add(attempt.attemptId);
  if (!attempt?.paymentIntentId && !attempt?.bookingId) throw new Error(`No se preparó un pago con PaymentIntent: ${JSON.stringify(res.body).slice(0, 200)}`);
  if (attempt.paymentIntentId) created.intents.add(attempt.paymentIntentId);
  return { ...attempt, quoteId: q.body.quoteId };
}

// ─── Fotos ─────────────────────────────────────────────────────────────────────────────────────────
const JPEG = new Uint8Array([255, 216, 255, 217]);
const storage = (path, token, options = {}) => fetch(`${apiUrl}/storage/v1/object/${path}`, {
  ...options, headers: { apikey: anonKey, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(options.headers || {}) },
});
async function upload(token, path) {
  const res = await storage(`booking-photos/${path}`, token, { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: JPEG });
  if (!res.ok) throw new Error(`No se pudo subir ${path}: ${res.status} ${await res.text()}`);
}
const canSign = (token, path) => storage(`sign/booking-photos/${path}`, token, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expiresIn: 60 }),
}).then((r) => r.ok);
const remove = (token, path) => storage('booking-photos', token, {
  method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prefixes: [path] }),
});
const filesIn = (prefix) => sql(`select name from storage.objects where bucket_id='booking-photos' and name like '${prefix}/%' order by name`).split('\n').filter(Boolean);
const mediaOf = (bookingId) => sql(`select storage_path from public.booking_media where booking_id='${bookingId}' order by created_at`).split('\n').filter(Boolean);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const ageFiles = (prefix, interval) => sql(`update storage.objects set created_at = now() - interval '${interval}' where bucket_id='booking-photos' and name like '${prefix}/%'`);
/** El cliente paga y no vuelve: solo se entera el servidor, por el aviso de Stripe. */
async function payAndLeave(attempt) {
  const paid = await confirmIntent(attempt.paymentIntentId);
  if (!paid.ok) throw new Error(`Stripe no autorizó: ${JSON.stringify(paid.body).slice(0, 200)}`);
  const hook = await signedWebhook(eventFor(paid.body, 'payment_intent.amount_capturable_updated'));
  const bookingId = sql(`select coalesce(booking_id::text,'') from public.booking_payment_attempts where id='${attempt.attemptId}'`);
  if (!bookingId) throw new Error(`El webhook (${hook.status}) no creó la reserva`);
  created.bookings.add(bookingId);
  return { bookingId, intent: paid.body };
}
async function signIn(email, password) {
  const res = await http(`${apiUrl}/auth/v1/token?grant_type=password`, {
    method: 'POST', headers: { apikey: anonKey, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
  });
  return res.body.access_token;
}

async function main() {
  DATE = pickDate();
  const vh = await authority({ action: 'valid_hours', serviceId: LAWN, providerId: PROVIDER_ID, date: DATE, bookingInput: INPUT, clientCapabilities: { feeWaiver: 1 } });
  HOURS.push(...(vh.body?.validHours ?? []));
  if (HOURS.length < 6) throw new Error(`El ${DATE} no tiene horas suficientes: ${JSON.stringify(vh.body).slice(0, 200)}`);
  const [client, linkClient, stranger] = await Promise.all([signUpTempClient('paga'), signUpTempClient('enlace'), signUpTempClient('extrano')]);
  const provider = await signIn(GARDENER_EMAIL, TEST_PASSWORD);
  const names = ['01_01_a.jpg', '01_02_a.jpg', '02_01_b.jpg'];

  // F1
  const a1 = await preparePayment(client, HOURS[0], { photos: names });
  const draft1 = `drafts/${client.id}/quotes/${a1.quoteId}`;
  const beforePaying = filesIn(draft1).length;
  const { bookingId: b1, intent } = await payAndLeave(a1);
  const final1 = names.map((n) => `bookings/${client.id}/${b1}/${n}`);
  record('F1', 'Paga y cierra el navegador: las fotos de los dos servicios quedan en la reserva, en orden',
    beforePaying === 3 && same(mediaOf(b1), final1) && same(filesIn(`bookings/${client.id}/${b1}`), final1) && filesIn(draft1).length === 0,
    `antes ${beforePaying} · reserva ${mediaOf(b1).length} · borradores ${filesIn(draft1).length}`);

  // F2
  const again = await Promise.all([
    signedWebhook(eventFor(intent, 'payment_intent.amount_capturable_updated')),
    signedWebhook(eventFor(intent, 'payment_intent.amount_capturable_updated')),
    payment({ action: 'sync_payment_state', attemptId: a1.attemptId }, client.token),
  ]);
  const a2 = await preparePayment(client, HOURS.at(-1), { photos: names });
  const paid2 = await confirmIntent(a2.paymentIntentId);
  const race = await Promise.all([
    signedWebhook(eventFor(paid2.body, 'payment_intent.amount_capturable_updated')),
    signedWebhook(eventFor(paid2.body, 'payment_intent.amount_capturable_updated')),
    payment({ action: 'sync_payment_state', attemptId: a2.attemptId }, client.token),
  ]);
  const b2 = sql(`select coalesce(booking_id::text,'') from public.booking_payment_attempts where id='${a2.attemptId}'`);
  if (b2) created.bookings.add(b2);
  const errors2 = Number(sql(`select count(*) from public.booking_funnel_events where event='booking.photos_attach_failed' and context->>'bookingId' in ('${b1}','${b2}')`));
  record('F2', 'Avisos repetidos y la web a la vez: cada foto una sola vez y ningún error',
    [...again, ...race].every((r) => r.ok) && same(mediaOf(b1), final1) && mediaOf(b2).length === 3
    && filesIn(`bookings/${client.id}/${b2}`).length === 3 && errors2 === 0,
    `respuestas ${[...again, ...race].map((r) => r.status)} · ${mediaOf(b1).length}/${mediaOf(b2).length} fotos · errores ${errors2}`);

  // F3
  const link = await rpc('my_booking_link', {}, provider);
  const a3 = await preparePayment(linkClient, HOURS[2], { photos: names.slice(0, 2), extra: { bookingOrigin: 'provider_link', originProviderId: PROVIDER_ID, originLinkCode: link.body?.code } });
  record('F3', 'Reserva de 0 €, sin Stripe: las fotos también llegan',
    !a3.paymentIntentId && Boolean(a3.bookingId) && mediaOf(a3.bookingId).length === 2 && filesIn(`drafts/${linkClient.id}/quotes/${a3.quoteId}`).length === 0,
    `pago ${a3.paymentIntentId || 'ninguno'} · ${a3.bookingId ? mediaOf(a3.bookingId).length : 0} fotos`);

  // F4
  const see = { cliente: await canSign(client.token, final1[0]), profesional: await canSign(provider, final1[0]), extrano: await canSign(stranger.token, final1[0]), sinSesion: await canSign(anonKey, final1[0]) };
  const strangerRows = await http(`${apiUrl}/rest/v1/booking_media?booking_id=eq.${b1}`, { headers: { apikey: anonKey, Authorization: `Bearer ${stranger.token}` } });
  const listed = await rpc('list_booking_photo_tasks', { p_limit: 5 }, stranger.token);
  record('F4', 'Las ven el cliente y el profesional; un extraño y quien no ha entrado, no',
    see.cliente && see.profesional && !see.extrano && !see.sinSesion && same(strangerRows.body, []) && !listed.ok, `${JSON.stringify(see)} · lista interna ${listed.status}`);

  // F5
  const own = `drafts/${client.id}/quotes/${randomUUID()}/x.jpg`;
  await upload(client.token, own);
  await remove(stranger.token, own);
  const survivesStranger = filesIn(own.slice(0, -6)).length === 1;
  await remove(client.token, own);
  await remove(client.token, final1[0]);
  record('F5', 'Borra sus borradores, pero no los de otro ni las fotos de una reserva',
    survivesStranger && filesIn(own.slice(0, -6)).length === 0 && filesIn(`bookings/${client.id}/${b1}`).length === 3);

  // F6 · F7 (los tres casos en la misma pasada)
  await upload(client.token, `${draft1}/02_02_b.jpg`);
  await upload(client.token, `drafts/${client.id}/quotes/${a2.quoteId}/99_01_z.jpg`);
  const abandoned = `drafts/${stranger.id}/quotes/${randomUUID()}`;
  const recent = `drafts/${stranger.id}/quotes/${randomUUID()}`;
  await upload(stranger.token, `${abandoned}/x.jpg`);
  await upload(stranger.token, `${recent}/x.jpg`);
  sql(`set session_replication_role = replica; update public.bookings set status='cancelled' where id='${b2}'`);
  ageFiles(draft1, '3 minutes'); ageFiles(`drafts/${client.id}/quotes/${a2.quoteId}`, '3 minutes'); ageFiles(abandoned, '2 days'); ageFiles(recent, '1 hour');
  const t1 = await tick();
  record('F6', 'Una foto que terminó de subir después de pagar la recoge el reloj',
    t1.ok && mediaOf(b1).length === 4 && filesIn(draft1).length === 0, JSON.stringify(t1.body?.bookingPhotos ?? t1.body));
  record('F7', 'El reloj borra los borradores abandonados y los de una reserva cerrada; los recientes, no',
    filesIn(abandoned).length === 0 && filesIn(`drafts/${client.id}/quotes/${a2.quoteId}`).length === 0 && filesIn(recent).length === 1 && mediaOf(b2).length === 3);

  // F8
  const complete = (days) => sql(`set session_replication_role = replica; update public.bookings set status='completed', date = current_date - ${days}, end_date = null where id='${b1}'`);
  complete(10); await tick();
  const kept10 = mediaOf(b1).length;
  complete(16);
  sql(`set session_replication_role = replica; insert into public.booking_incidents (booking_id, reported_by, reporter_role, kind, description, status) values ('${b1}', '${client.id}', 'client', 'other', 'prueba de fotos', 'open')`);
  await tick();
  const keptIncident = mediaOf(b1).length;
  sql(`set session_replication_role = replica; delete from public.booking_incidents where booking_id='${b1}'`);
  const t3 = await tick();
  record('F8', 'Completada: se guardan 14 días y mientras haya incidencia; después se borran',
    kept10 === 4 && keptIncident === 4 && mediaOf(b1).length === 0 && filesIn(`bookings/${client.id}/${b1}`).length === 0,
    `a los 10 días ${kept10} · con incidencia ${keptIncident} · después ${mediaOf(b1).length} · ${JSON.stringify(t3.body?.bookingPhotos)}`);

  // F10 (antes de la baja: usa el mismo cliente)
  const a10 = await preparePayment(client, HOURS[2 + 2]);
  const { bookingId: b10 } = await payAndLeave(a10);
  record('F10', 'Reserva sin fotos: se crea igual y no aparece ninguna', mediaOf(b10).length === 0);

  // F9
  sql(`set session_replication_role = replica; update public.bookings set status='completed', date = current_date - 1 where id='${a3.bookingId}'`);
  await upload(linkClient.token, `drafts/${linkClient.id}/quotes/${randomUUID()}/x.jpg`);
  const preview = (await rpc('my_account_closure_preview', {}, linkClient.token)).body || {};
  const closed = await callFunction('account-closure', { expectedMode: preview.mode }, linkClient.token);
  record('F9', 'La baja de cuenta borra las fotos y los borradores del cliente',
    closed.ok && filesIn(`bookings/${linkClient.id}`).length === 0 && filesIn(`drafts/${linkClient.id}`).length === 0,
    `baja ${closed.status} ${JSON.stringify(closed.body).slice(0, 160)}`);
}

async function cleanup() {
  try {
    for (const id of created.users) {
      const left = [...filesIn(`drafts/${id}`), ...filesIn(`bookings/${id}`)];
      if (left.length) await storage('booking-photos', serviceRoleKey, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prefixes: left }) });
    }
    if (created.bookings.size) sql(`delete from public.booking_media where booking_id in (${ids(created.bookings)})`);
    for (const intentId of created.intents) {
      const intent = await getIntent(intentId);
      if (['requires_capture', 'requires_payment_method', 'requires_confirmation', 'requires_action'].includes(intent.status)) {
        await stripe(`/v1/payment_intents/${intentId}/cancel`, { method: 'POST', form: {} });
      }
    }
    if (created.bookings.size) {
      for (const id of created.bookings) sql(`select public.release_booking_schedule('${id}')`);
      sql(`set session_replication_role = replica; delete from public.booking_items where booking_id in (${ids(created.bookings)}); delete from public.bookings where id in (${ids(created.bookings)})`);
    }
    if (created.attempts.size) {
      sql(`delete from public.booking_schedule_hold_blocks where hold_id in (select id from public.booking_schedule_holds where payment_attempt_id in (${ids(created.attempts)}))`);
      sql(`delete from public.booking_schedule_holds where payment_attempt_id in (${ids(created.attempts)})`);
      sql(`delete from public.booking_payment_attempts where id in (${ids(created.attempts)})`);
    }
    if (created.quotes.size) sql(`delete from public.booking_quotes where id in (${ids(created.quotes)})`);
    if (created.users.size) sql(`delete from auth.users where id in (${ids(created.users)})`);
    console.log(`\nLimpieza hecha: ${created.intents.size} PaymentIntents de prueba cerrados, ${created.users.size} clientes de prueba borrados.`);
  } catch (error) {
    console.error('Limpieza incompleta:', error.message);
  }
}

main()
  .catch((error) => {
    console.error(error);
    results.push({ id: 'run', ok: false });
  })
  .finally(async () => {
    await cleanup();
    const failed = results.filter((r) => !r.ok);
    console.log(`\n${results.length - failed.length}/${results.length} comprobaciones OK`);
    process.exit(failed.length ? 1 : 0);
  });
