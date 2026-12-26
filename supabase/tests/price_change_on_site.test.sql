-- Corregir precio y horas AL LLEGAR (2026-12-26). Migración: 20261226100000_price_change_on_site.sql
--
--   docker exec -i <contenedor_db> psql -U postgres -d postgres -v ON_ERROR_STOP=1 \
--     < supabase/tests/price_change_on_site.test.sql
--
-- Todo dentro de una transacción que se revierte. «FALLO <id>» = la regla no se cumple.
-- Las reservas empiezan «ahora», así que entre las 21:00 y las 00:00 (hora peninsular) no caben en el día
-- y la prueba se niega a correr en vez de dar un resultado falso.

BEGIN;
SET client_min_messages = WARNING;

CREATE FUNCTION pg_temp.check_that(p_ok boolean, p_msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'FALLO %', p_msg; END IF;
END $$;

CREATE FUNCTION pg_temp.as_user(p_user uuid) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true),
         set_config('request.jwt.claim.sub', p_user::text, true);
$$;

-- Ejecuta y devuelve el mensaje de error, o NULL si no falla.
CREATE FUNCTION pg_temp.error_of(p_sql text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN RETURN SQLERRM;
END $$;

-- Reserva confirmada que empieza a la hora en punto actual + p_offset, con agenda y 100 €.
CREATE FUNCTION pg_temp.book(p_client uuid, p_pro uuid, p_service uuid, p_offset integer DEFAULT 0,
  p_status text DEFAULT 'confirmed', p_context jsonb DEFAULT '{}')
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  v_id uuid := gen_random_uuid();
  v_start timestamp := date_trunc('hour', now() AT TIME ZONE 'Europe/Madrid') + make_interval(hours => p_offset);
BEGIN
  DELETE FROM public.booking_blocks WHERE assignee_id = p_pro;
  DELETE FROM public.availability WHERE gardener_id = p_pro;
  INSERT INTO public.availability (gardener_id, date, start_time, end_time, is_available)
  SELECT p_pro, v_start::date, make_time(h, 0, 0), make_time((h + 1) % 24, 0, 0), true FROM generate_series(0, 23) h;
  INSERT INTO public.bookings (id, client_id, gardener_id, service_id, date, start_time, duration_hours, status,
    total_price, client_address, pricing_context, management_fee, management_fee_source)
  VALUES (v_id, p_client, p_pro, p_service, v_start::date, v_start::time, 2, p_status, 100, 'Calle 1', p_context, 12.5, 'payment_attempt');
  PERFORM public.reserve_booking_schedule(v_id);
  RETURN v_id;
END $$;

DO $prueba$
DECLARE
  v_cli uuid := '00000000-0a11-4e6a-8fff-000000000001';
  v_pro uuid := '00000000-0a11-4e6a-8fff-000000000002';
  v_srv uuid;
  v_palm uuid;
  v_b uuid;
  b public.bookings%ROWTYPE;
  r jsonb;
  e text;
BEGIN
  IF extract(hour FROM now() AT TIME ZONE 'Europe/Madrid') >= 21 THEN
    RAISE EXCEPTION 'Esta prueba necesita correr antes de las 21:00 (hora peninsular).';
  END IF;
  SELECT id INTO v_srv FROM public.services WHERE name = 'Corte de césped';
  SELECT id INTO v_palm FROM public.services WHERE name = 'Poda de palmeras';

  INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
    created_at, updated_at, raw_app_meta_data, raw_user_meta_data,
    confirmation_token, recovery_token, email_change, email_change_token_new,
    email_change_token_current, phone_change, phone_change_token, reauthentication_token)
  SELECT u.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
    u.email, 'x', now(), now(), now(), '{}'::jsonb, '{}'::jsonb, '', '', '', '', '', '', '', ''
  FROM (VALUES (v_cli, 'onsite.cli@test.local'), (v_pro, 'onsite.pro@test.local')) AS u(id, email);
  UPDATE public.profiles SET role = 'gardener', full_name = 'Antonio Pruebas' WHERE user_id = v_pro;

  -- L1: propone al llegar; la reserva sigue confirmada y con su precio, y caduca en 1 h como mucho.
  v_b := pg_temp.book(v_cli, v_pro, v_srv);
  PERFORM pg_temp.as_user(v_pro);
  e := pg_temp.error_of(format('SELECT public.propose_booking_price_change(%L, 150)', v_b));
  PERFORM pg_temp.check_that(e ILIKE '%Explica al cliente%', 'L1: sin motivo se ha aceptado: ' || COALESCE(e, 'sin error'));
  e := pg_temp.error_of(format('SELECT public.propose_booking_price_change(%L, 100, %L)', v_b, 'Igual'));
  PERFORM pg_temp.check_that(e ILIKE '%Cambia el precio%', 'L1: propuesta sin cambios: ' || COALESCE(e, 'sin error'));
  r := public.propose_booking_price_change(v_b, 150, 'Hay el doble de césped', NULL, 1440, 3);
  SELECT * INTO b FROM public.bookings WHERE id = v_b;
  PERFORM pg_temp.check_that(b.status = 'confirmed' AND b.total_price = 100 AND b.price_change_on_site
    AND b.proposed_price_expires_at <= now() + interval '60 minutes', 'L1: ' || r::text);
  PERFORM pg_temp.check_that((SELECT count(*) = 3 FROM public.booking_blocks WHERE booking_id = v_b), 'L1: la hora de más no queda apartada');

  -- L2: con la propuesta sin responder no se puede ir sin más, ni proponer otra.
  e := pg_temp.error_of(format('SELECT public.cancel_booking(%L)', v_b));
  PERFORM pg_temp.check_that(e ILIKE '%Espera a que el cliente%', 'L2: ' || COALESCE(e, 'sin error'));

  -- L3: solo el cliente responde; al aceptar cambian precio y horas, y los gastos de gestión no.
  e := pg_temp.error_of(format('SELECT public.respond_booking_price_change(%L, true)', v_b));
  PERFORM pg_temp.check_that(e ILIKE '%No autorizado%', 'L3: el profesional se acepta a sí mismo: ' || COALESCE(e, 'sin error'));
  PERFORM pg_temp.as_user(v_cli);
  PERFORM public.respond_booking_price_change(v_b, true);
  SELECT * INTO b FROM public.bookings WHERE id = v_b;
  PERFORM pg_temp.check_that(b.status = 'confirmed' AND b.total_price = 150 AND b.duration_hours = 3 AND b.management_fee = 12.5
    AND b.confirmation_deadline_at = public.booking_service_end(b) + interval '24 hours', 'L3: aceptar no deja las condiciones nuevas');

  -- L4: con el precio aceptado, irse vuelve a tener penalización.
  PERFORM pg_temp.as_user(v_pro);
  r := public.cancel_booking(v_b);
  PERFORM pg_temp.check_that((r ->> 'penalty_applied')::boolean, 'L4: cancelar tras el acuerdo no penaliza: ' || r::text);

  -- L5: el cliente rechaza: la reserva sigue igual y el profesional puede irse sin penalización.
  v_b := pg_temp.book(v_cli, v_pro, v_srv);
  PERFORM public.propose_booking_price_change(v_b, 150, 'Hay el doble', NULL, 1440, 3);
  PERFORM pg_temp.as_user(v_cli);
  PERFORM public.respond_booking_price_change(v_b, false);
  SELECT * INTO b FROM public.bookings WHERE id = v_b;
  PERFORM pg_temp.check_that(b.status = 'confirmed' AND b.total_price = 100 AND b.duration_hours = 2 AND b.price_change_status = 'rejected', 'L5: rechazar ha tocado la reserva: ' || b.status);
  PERFORM pg_temp.check_that((SELECT count(*) = 2 FROM public.booking_blocks WHERE booking_id = v_b), 'L5: la hora de más sigue apartada');
  PERFORM pg_temp.as_user(v_pro);
  r := public.cancel_booking(v_b);
  PERFORM pg_temp.check_that(NOT (r ->> 'penalty_applied')::boolean AND r ->> 'money_action' = 'refund'
    AND NOT EXISTS (SELECT 1 FROM public.reviews WHERE booking_id = v_b), 'L5: irse sin acuerdo penaliza o no devuelve: ' || r::text);
  PERFORM pg_temp.check_that((SELECT cancellation_reason ILIKE 'No hubo acuerdo%' FROM public.bookings WHERE id = v_b), 'L5: sin motivo anotado');

  -- L6: el cliente no contesta: al caducar, también puede irse sin penalización.
  v_b := pg_temp.book(v_cli, v_pro, v_srv);
  PERFORM public.propose_booking_price_change(v_b, 150, 'Hay el doble');
  UPDATE public.bookings SET proposed_price_expires_at = now() - interval '1 minute' WHERE id = v_b;
  r := public.cancel_booking(v_b);
  PERFORM pg_temp.check_that(NOT (r ->> 'penalty_applied')::boolean, 'L6: sin respuesta penaliza: ' || r::text);

  -- L7: fuera del momento de llegar no se puede (ni usarlo para librarse de la penalización).
  -- Si dentro de una hora faltan 30 min o menos, el margen ya está abierto: se usa la siguiente.
  v_b := pg_temp.book(v_cli, v_pro, v_srv, 2);
  e := pg_temp.error_of(format('SELECT public.propose_booking_price_change(%L, 150, %L)', v_b, 'x'));
  PERFORM pg_temp.check_that(e ILIKE '%solo se puede corregir al llegar%', 'L7: se ha propuesto antes de llegar: ' || COALESCE(e, 'sin error'));
  r := public.cancel_booking(v_b);
  PERFORM pg_temp.check_that((r ->> 'penalty_applied')::boolean, 'L7: cancelar sin propuesta no penaliza');

  -- L8: rechazada al llegar y movida después a otro día: esa cancelación sí penaliza.
  v_b := pg_temp.book(v_cli, v_pro, v_srv);
  PERFORM public.propose_booking_price_change(v_b, 150, 'Hay el doble');
  PERFORM pg_temp.as_user(v_cli);
  PERFORM public.respond_booking_price_change(v_b, false);
  UPDATE public.bookings SET date = date + 5 WHERE id = v_b;
  PERFORM pg_temp.as_user(v_pro);
  r := public.cancel_booking(v_b);
  PERFORM pg_temp.check_that((r ->> 'penalty_applied')::boolean, 'L8: la salida sin penalización sobrevive al cambio de fecha');

  -- L9: palmeras: al llegar se puede siempre; antes de aceptar, como hasta ahora.
  v_b := pg_temp.book(v_cli, v_pro, v_palm, 0, 'confirmed', '{"service_type":"palm_pruning","palm_groups":[]}');
  PERFORM public.propose_booking_price_change(v_b, 150, 'Son más altas');
  v_b := pg_temp.book(v_cli, v_pro, v_palm, 0, 'pending', '{"service_type":"palm_pruning","palm_groups":[]}');
  e := pg_temp.error_of(format('SELECT public.propose_booking_price_change(%L, 150)', v_b));
  PERFORM pg_temp.check_that(e ILIKE '%palmeras%', 'L9: la regla de palmeras antes de aceptar ha cambiado: ' || COALESCE(e, 'sin error'));

  -- L10: si la reserva se cierra con la propuesta abierta, la propuesta se retira y no la reabre.
  v_b := pg_temp.book(v_cli, v_pro, v_srv);
  PERFORM public.propose_booking_price_change(v_b, 150, 'Hay el doble');
  UPDATE public.bookings SET status = 'completed' WHERE id = v_b;
  PERFORM pg_temp.as_user(v_cli);
  e := pg_temp.error_of(format('SELECT public.respond_booking_price_change(%L, true)', v_b));
  SELECT * INTO b FROM public.bookings WHERE id = v_b;
  PERFORM pg_temp.check_that(e IS NOT NULL AND b.status = 'completed' AND b.total_price = 100 AND b.price_change_status = 'none', 'L10: ' || COALESCE(e, 'sin error'));

  -- L11: terminado = ya no se propone.
  PERFORM pg_temp.as_user(v_pro);
  v_b := pg_temp.book(v_cli, v_pro, v_srv);
  PERFORM public.mark_gardener_finished(v_b);
  e := pg_temp.error_of(format('SELECT public.propose_booking_price_change(%L, 150, %L)', v_b, 'x'));
  PERFORM pg_temp.check_that(e ILIKE '%terminado%', 'L11: ' || COALESCE(e, 'sin error'));

  -- L12: antes de aceptar todo sigue igual: aceptar confirma y rechazar cancela.
  v_b := pg_temp.book(v_cli, v_pro, v_srv, 0, 'pending');
  PERFORM public.propose_booking_price_change(v_b, 150);
  e := pg_temp.error_of(format('UPDATE public.bookings SET status = %L WHERE id = %L', 'confirmed', v_b));
  PERFORM pg_temp.check_that(e ILIKE '%mientras exista un cambio de precio%', 'L12: se confirma con propuesta pendiente');
  PERFORM pg_temp.as_user(v_cli);
  PERFORM public.respond_booking_price_change(v_b, true);
  PERFORM pg_temp.check_that((SELECT status = 'confirmed' AND total_price = 150 AND NOT price_change_on_site FROM public.bookings WHERE id = v_b), 'L12: aceptar no confirma');
  PERFORM pg_temp.as_user(v_pro);
  v_b := pg_temp.book(v_cli, v_pro, v_srv, 0, 'pending');
  PERFORM public.propose_booking_price_change(v_b, 150);
  PERFORM pg_temp.as_user(v_cli);
  PERFORM public.respond_booking_price_change(v_b, false);
  PERFORM pg_temp.check_that((SELECT status = 'cancelled' FROM public.bookings WHERE id = v_b), 'L12: rechazar no cancela');
END $prueba$;

ROLLBACK;
\echo 'price_change_on_site: OK'
