-- Servicios por presupuesto: permisos, plazos, presupuesto congelado y una sola reserva por solicitud.
--
-- Migración: 20261222120000_quote_requests.sql
--
--   docker exec -i <contenedor_db> psql -U postgres -d postgres -v ON_ERROR_STOP=1 \
--     < supabase/tests/quote_requests.test.sql
--
-- Todo dentro de una transacción que se revierte. «FALLO <id>» = la regla no se cumple.

BEGIN;
SET client_min_messages = WARNING;

CREATE FUNCTION pg_temp.check_that(p_ok boolean, p_msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'FALLO %', p_msg; END IF;
END $$;
-- ¿La sentencia falla con un error que contiene este texto?
CREATE FUNCTION pg_temp.fails_with(p_sql text, p_text text) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN false;
EXCEPTION WHEN OTHERS THEN
  IF position(p_text IN SQLERRM) = 0 THEN RAISE WARNING 'esperaba «%» y llegó «%»', p_text, SQLERRM; END IF;
  RETURN position(p_text IN SQLERRM) > 0;
END $$;
CREATE FUNCTION pg_temp.act_as(p_user uuid) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true),
         set_config('request.jwt.claim.sub', COALESCE(p_user::text, ''), true);
$$;
CREATE FUNCTION pg_temp.frozen(p_service uuid, p_total numeric, p_hours numeric) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('totalPrice', p_total, 'estimatedHours', p_hours, 'breakdown', '[]'::jsonb,
    'items', jsonb_build_array(jsonb_build_object('serviceId', p_service, 'totalPrice', p_total, 'estimatedHours', p_hours)));
$$;

DO $prueba$
DECLARE
  v_cli uuid := '00000000-1222-4c01-8fff-000000000001';
  v_cli2 uuid := '00000000-1222-4c01-8fff-000000000002';
  v_pro uuid := '00000000-1222-4c01-8fff-000000000003';
  v_pro2 uuid := '00000000-1222-4c01-8fff-000000000004';
  v_shrub uuid; v_phyto uuid; v_lawn uuid;
  v_req uuid; v_req2 uuid; v_quote uuid; v_quote2 uuid; v_booking uuid := gen_random_uuid(); v_booking2 uuid := gen_random_uuid();
  v_path text; v_json jsonb; v_n integer;
BEGIN
  SELECT id INTO v_shrub FROM public.services WHERE name = 'Poda de plantas y arbustos';
  SELECT id INTO v_phyto FROM public.services WHERE name = 'Servicios fitosanitarios';
  SELECT id INTO v_lawn FROM public.services WHERE name = 'Corte de césped';
  UPDATE public.services SET booking_mode = 'instant';

  INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
    created_at, updated_at, raw_app_meta_data, raw_user_meta_data,
    confirmation_token, recovery_token, email_change, email_change_token_new,
    email_change_token_current, phone_change, phone_change_token, reauthentication_token)
  SELECT u.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
    u.email, 'x', now(), now(), now(), '{}'::jsonb, '{}'::jsonb, '', '', '', '', '', '', '', ''
  FROM (VALUES (v_cli, 'qr.cli@test.local'), (v_cli2, 'qr.cli2@test.local'), (v_pro, 'qr.pro@test.local'), (v_pro2, 'qr.pro2@test.local')) AS u(id, email);
  UPDATE public.profiles SET role = 'gardener' WHERE user_id IN (v_pro, v_pro2);
  UPDATE public.profiles SET full_name = 'Lucía Pérez Gómez' WHERE user_id = v_cli;
  INSERT INTO public.gardener_profiles (user_id, full_name, phone, address, services, max_distance)
  VALUES (v_pro, 'Pro Uno', '', '', '{}', 20), (v_pro2, 'Pro Dos', '', '', '{}', 20)
  ON CONFLICT (user_id) DO NOTHING;

  -- C: interruptor y tarifa provisional.
  PERFORM pg_temp.check_that(pg_temp.fails_with(format('UPDATE public.services SET booking_mode = ''quote'' WHERE id = %L', v_lawn), 'services_booking_mode_check'),
    'C1: un servicio sin preparar se puede poner por presupuesto');
  INSERT INTO public.gardener_service_prices (gardener_id, service_id, unit_type, price_per_unit, active, additional_config) VALUES
    (v_pro, v_shrub, 'area', 1, true, '{"pricing_method":"per_hour","precioPorHora":32,"waste_removal":{"percentage":12}}'),
    (v_pro2, v_shrub, 'area', 1, true, '{"pricing_method":"per_quantity","precioPorHora":30}');
  UPDATE public.services SET booking_mode = 'quote' WHERE id IN (v_shrub, v_phyto);
  PERFORM pg_temp.check_that((SELECT quote_config = '{"hourly_rate":32,"waste_percent":12}'::jsonb FROM public.gardener_service_prices WHERE gardener_id = v_pro AND service_id = v_shrub),
    'C2: a quien cobraba por hora no se le rellena su precio');
  PERFORM pg_temp.check_that((SELECT quote_config IS NULL FROM public.gardener_service_prices WHERE gardener_id = v_pro2 AND service_id = v_shrub),
    'C3: a quien no cobraba por hora se le inventa un precio');
  PERFORM pg_temp.check_that((SELECT additional_config = '{"pricing_method":"per_hour","precioPorHora":32,"waste_removal":{"percentage":12}}'::jsonb FROM public.gardener_service_prices WHERE gardener_id = v_pro AND service_id = v_shrub),
    'C4: se ha tocado la configuración de siempre');
  PERFORM pg_temp.check_that(
    EXISTS (SELECT 1 FROM public.notification_outbox WHERE type = 'quote_mode_enabled' AND payload ->> 'user_id' = v_pro::text)
    AND EXISTS (SELECT 1 FROM public.notification_outbox WHERE type = 'quote_mode_needs_rate' AND payload ->> 'user_id' = v_pro2::text),
    'C5: no se avisa a los profesionales al encender el modo');
  PERFORM pg_temp.check_that(pg_temp.fails_with(format('UPDATE public.gardener_service_prices SET quote_config = ''{"hourly_rate":0}'' WHERE gardener_id = %L', v_pro2), 'quote_config_check')
    AND pg_temp.fails_with(format('UPDATE public.gardener_service_prices SET quote_config = ''{"waste_percent":5}'' WHERE gardener_id = %L', v_pro2), 'quote_config_check'),
    'C6: se admite una tarifa provisional sin precio por hora');

  -- S: solicitud.
  v_req := gen_random_uuid();
  v_path := format('bookings/%s/%s/a.jpg', v_cli, v_req);
  PERFORM public.create_quote_request(v_cli, v_pro,
    jsonb_build_object('id', v_req, 'address', 'Calle Falsa 123, Madrid', 'area_label', 'Madrid', 'note', 'Hay un perro'),
    jsonb_build_array(jsonb_build_object('service_id', v_shrub, 'mode', 'quote', 'waste_removal', true)),
    jsonb_build_array(jsonb_build_object('service_id', v_shrub, 'storage_path', v_path)));
  PERFORM public.create_quote_request(v_cli, v_pro, jsonb_build_object('id', v_req, 'address', 'x'), '[]', '[]');
  PERFORM pg_temp.check_that((SELECT count(*) = 1 FROM public.quote_requests WHERE client_id = v_cli), 'S1: repetir el envío crea otra solicitud');
  PERFORM pg_temp.check_that(pg_temp.fails_with(format(
    'SELECT public.create_quote_request(%L, %L, ''{"address":"x"}'', %L, ''[]'')', v_cli, v_pro, jsonb_build_array(jsonb_build_object('service_id', v_shrub, 'mode', 'quote'))),
    'quote_request_duplicate'), 'S2: dos solicitudes abiertas al mismo profesional por el mismo servicio');
  PERFORM pg_temp.check_that(pg_temp.fails_with(format(
    'SELECT public.create_quote_request(%L, %L, ''{"address":"x"}'', %L, %L)', v_cli2, v_pro, jsonb_build_array(jsonb_build_object('service_id', v_shrub, 'mode', 'quote')),
    jsonb_build_array(jsonb_build_object('service_id', v_shrub, 'storage_path', v_path))), 'no son de este cliente'), 'S3: se cuelan fotos de otro cliente');
  PERFORM pg_temp.check_that((SELECT payload ->> 'client_name' = 'Lucía' AND payload ->> 'user_id' = v_pro::text FROM public.notification_outbox WHERE dedupe_key = 'quote_request_new:' || v_req),
    'S4: el aviso al profesional falta o lleva el nombre completo');
  FOR v_n IN 1..2 LOOP
    PERFORM public.create_quote_request(v_cli, CASE v_n WHEN 1 THEN v_pro2 ELSE v_pro END, '{"address":"x"}',
      jsonb_build_array(jsonb_build_object('service_id', CASE v_n WHEN 1 THEN v_shrub ELSE v_phyto END, 'mode', 'quote')), '[]');
  END LOOP;
  PERFORM pg_temp.check_that(pg_temp.fails_with(format(
    'SELECT public.create_quote_request(%L, %L, ''{"address":"x"}'', %L, ''[]'')', v_cli, v_pro2, jsonb_build_array(jsonb_build_object('service_id', v_phyto, 'mode', 'quote'))),
    'quote_request_limit'), 'S5: más de 3 solicitudes esperando');

  -- P: quién ve qué.
  PERFORM pg_temp.act_as(v_pro);
  v_json := public.get_quote_request(v_req);
  PERFORM pg_temp.check_that(v_json ->> 'clientName' = 'Lucía' AND NOT (v_json ? 'address') AND v_json::text NOT LIKE '%Falsa%' AND v_json::text NOT LIKE '%Pérez%',
    'P1: el profesional ve la dirección exacta o el nombre completo');
  PERFORM pg_temp.check_that(jsonb_array_length(v_json -> 'photos') = 1 AND public.can_read_booking_photo(v_path), 'P2: el profesional no ve las fotos');
  PERFORM pg_temp.check_that(public.count_pending_quote_requests() = 2 AND public.list_my_quote_requests('provider')::text NOT LIKE '%Falsa%', 'P3: contador o lista del profesional');
  PERFORM pg_temp.act_as(v_pro2);
  PERFORM pg_temp.check_that(public.get_quote_request(v_req) IS NULL AND NOT public.can_read_booking_photo(v_path), 'P4: otro profesional ve la solicitud o las fotos');
  PERFORM pg_temp.check_that(pg_temp.fails_with(format('SELECT public.reject_quote_request(%L, ''too_far'')', v_req), 'No encontramos'), 'P5: otro profesional puede rechazarla');
  PERFORM pg_temp.act_as(v_cli2);
  PERFORM pg_temp.check_that(public.get_quote_request(v_req) IS NULL AND NOT public.can_read_booking_photo(v_path)
    AND pg_temp.fails_with(format('SELECT public.close_my_quote_request(%L)', v_req), 'No encontramos'), 'P6: otro cliente la ve o la cierra');
  PERFORM pg_temp.act_as(v_cli);
  PERFORM pg_temp.check_that(public.get_quote_request(v_req) ->> 'address' = 'Calle Falsa 123, Madrid', 'P7: el cliente no ve la suya');
  PERFORM pg_temp.check_that(
    NOT has_table_privilege('authenticated', 'public.quote_requests', 'SELECT') AND NOT has_table_privilege('authenticated', 'public.quote_requests', 'UPDATE')
    AND NOT has_table_privilege('anon', 'public.quote_request_photos', 'SELECT') AND NOT has_table_privilege('authenticated', 'public.quote_request_items', 'INSERT')
    AND NOT has_function_privilege('authenticated', 'public.create_quote_request(uuid,uuid,jsonb,jsonb,jsonb)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.answer_quote_request(uuid,uuid,jsonb,text)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.get_quote_request(uuid)', 'EXECUTE'), 'P8: las tablas o las funciones internas están abiertas a la web');

  -- R: responder.
  PERFORM pg_temp.check_that(pg_temp.fails_with(format('SELECT public.answer_quote_request(%L, %L, %L)', v_req, v_pro2, pg_temp.frozen(v_shrub, 100, 3)), 'quote_request_not_found'), 'R1: responde otro profesional');
  PERFORM pg_temp.check_that(pg_temp.fails_with(format('SELECT public.answer_quote_request(%L, %L, %L)', v_req, v_pro, pg_temp.frozen(v_lawn, 100, 3)), 'quote_request_invalid')
    AND pg_temp.fails_with(format('SELECT public.answer_quote_request(%L, %L, %L)', v_req, v_pro, pg_temp.frozen(v_shrub, 100, 3) || '{"totalPrice": 90}'), 'quote_request_invalid')
    AND pg_temp.fails_with(format('SELECT public.answer_quote_request(%L, %L, %L)', v_req, v_pro, pg_temp.frozen(v_shrub, 100, 251)), 'quote_request_invalid'), 'R2: acepta un presupuesto que no cuadra');
  UPDATE public.quote_requests SET respond_by = now() - interval '1 second' WHERE id = v_req;
  PERFORM pg_temp.check_that(pg_temp.fails_with(format('SELECT public.answer_quote_request(%L, %L, %L)', v_req, v_pro, pg_temp.frozen(v_shrub, 100, 3)), 'quote_request_late'), 'R3: se responde fuera de plazo');
  PERFORM pg_temp.act_as(v_pro);
  PERFORM pg_temp.check_that(public.get_quote_request(v_req) ->> 'status' = 'expired' AND NOT public.can_read_booking_photo(v_path), 'R4: caducada, el profesional sigue viendo las fotos');
  UPDATE public.quote_requests SET respond_by = now() + interval '1 hour' WHERE id = v_req;
  PERFORM public.answer_quote_request(v_req, v_pro, pg_temp.frozen(v_shrub, 100, 3));
  PERFORM pg_temp.check_that(pg_temp.fails_with(format('SELECT public.answer_quote_request(%L, %L, %L)', v_req, v_pro, pg_temp.frozen(v_shrub, 50, 3)), 'quote_request_closed'), 'R5: se puede cambiar un presupuesto ya enviado');

  -- B: de la solicitud a la reserva.
  PERFORM pg_temp.check_that(pg_temp.fails_with(format($q$
    INSERT INTO public.booking_quotes (client_id, gardener_id, service_id, signature, pricing_version, provider_config_version, total_price, estimated_hours, expires_at)
    VALUES (%L, %L, %L, 'qr-x', 'v', 'c', 1, 1, now() + interval '1 hour')$q$, v_cli, v_pro, v_shrub), 'quote_request_required'), 'B1: se firma sin solicitud un servicio por presupuesto');
  INSERT INTO public.booking_quotes (client_id, gardener_id, service_id, signature, pricing_version, provider_config_version, total_price, estimated_hours, expires_at, quote_request_id)
  VALUES (v_cli, v_pro, v_shrub, 'qr-1', 'v', 'c', 100, 3, now() + interval '1 hour', v_req) RETURNING id INTO v_quote;
  INSERT INTO public.booking_quotes (client_id, gardener_id, service_id, signature, pricing_version, provider_config_version, total_price, estimated_hours, expires_at, quote_request_id)
  VALUES (v_cli, v_pro, v_shrub, 'qr-2', 'v', 'c', 40, 3, now() + interval '1 hour', v_req) RETURNING id INTO v_quote2;
  PERFORM pg_temp.check_that(public.quote_request_quote_is_intact(v_quote) AND NOT public.quote_request_quote_is_intact(v_quote2), 'B2: pasa un presupuesto con otro precio');
  UPDATE public.quote_requests SET valid_until = now() - interval '1 second' WHERE id = v_req;
  PERFORM pg_temp.check_that(NOT public.quote_request_quote_is_intact(v_quote), 'B3: se puede pagar un presupuesto caducado');
  UPDATE public.quote_requests SET valid_until = now() + interval '7 days' WHERE id = v_req;
  UPDATE public.quote_requests SET requires_license = true WHERE id = v_req;
  UPDATE public.booking_quotes SET pricing_snapshot = '{"requiresPhytosanitaryLicense": true}' WHERE id = v_quote;
  PERFORM pg_temp.check_that(NOT public.quote_request_quote_is_intact(v_quote), 'B4: se puede pagar sin carnet en vigor');
  UPDATE public.quote_requests SET requires_license = false WHERE id = v_req;

  INSERT INTO public.bookings (id, client_id, gardener_id, service_id, date, start_time, duration_hours, status, total_price, client_address)
  SELECT b, v_cli, v_pro, v_shrub, current_date + 30 + n, '09:00', 3, 'pending', 100, 'Calle Falsa 123, Madrid'
  FROM (VALUES (v_booking, 0), (v_booking2, 1)) AS t(b, n);
  UPDATE public.booking_quotes SET booking_id = v_booking WHERE id = v_quote;
  PERFORM pg_temp.check_that((SELECT status = 'confirmed' FROM public.bookings WHERE id = v_booking)
    AND (SELECT status = 'booked' AND booking_id = v_booking FROM public.quote_requests WHERE id = v_req)
    AND EXISTS (SELECT 1 FROM public.booking_media WHERE booking_id = v_booking AND storage_path = v_path), 'B5: la reserva no queda confirmada con sus fotos');
  PERFORM pg_temp.check_that(pg_temp.fails_with(format('UPDATE public.booking_quotes SET booking_id = %L WHERE id = %L', v_booking2, v_quote2), 'quote_request_already_used'), 'B6: una solicitud da dos reservas');

  -- D: lo que ve en la reserva quien hace el trabajo (varios servicios, nota y procedencia).
  UPDATE public.bookings SET pricing_context = jsonb_build_object('quote_id', v_quote) WHERE id = v_booking;
  UPDATE public.booking_quotes SET input_payload = '{"wasteRemoval": true}',
    items = '[{"inputPayload": {"wasteRemoval": true}}, {"inputPayload": {"lawnZones": [{"quantity": 120}]}}]' WHERE id = v_quote;
  PERFORM pg_temp.act_as(v_pro);
  PERFORM pg_temp.check_that((public.get_booking_service_details(v_booking) ->> 'fromQuote')::boolean
    AND public.get_booking_service_details(v_booking) #>> '{lawnZones,0,quantity}' = '120', 'D1: faltan los datos del segundo servicio');
  PERFORM pg_temp.act_as(v_pro2);
  PERFORM pg_temp.check_that(pg_temp.fails_with(format('SELECT public.get_booking_service_details(%L)', v_booking), 'No autorizado'), 'D2: lo ve otro profesional');
  PERFORM pg_temp.check_that(private.quote_request_work_details('{"address": "Calle X", "lawnZones": [{"quantity": 5, "photoUrls": ["a"]}]}') = '{"lawnZones": [{"quantity": 5}]}'::jsonb,
    'D3: antes de reservar se cuelan la dirección o las fotos');
  PERFORM pg_temp.check_that(public.is_quote_request_photo(v_path) AND NOT public.is_quote_request_photo('drafts/x/y.jpg'), 'D4: foto de una solicitud sin proteger');
  PERFORM pg_temp.act_as(v_pro);

  -- X: rechazar y retirar.
  SELECT id INTO v_req2 FROM public.quote_requests WHERE client_id = v_cli AND gardener_id = v_pro AND status = 'sent';
  PERFORM pg_temp.check_that(pg_temp.fails_with(format('SELECT public.reject_quote_request(%L, ''other'', '' '')', v_req2), 'Escribe el motivo'), 'X1: «otro» sin explicar');
  PERFORM public.reject_quote_request(v_req2, 'photos_unclear', 'Falta una foto del seto');
  PERFORM pg_temp.act_as(v_cli);
  PERFORM pg_temp.check_that(public.get_quote_request(v_req2) ->> 'closeReason' = 'photos_unclear', 'X2: el cliente no ve el motivo');
  SELECT id INTO v_req2 FROM public.quote_requests WHERE client_id = v_cli AND gardener_id = v_pro2 AND status = 'sent';
  PERFORM pg_temp.check_that(public.close_my_quote_request(v_req2) ->> 'status' = 'withdrawn' AND public.close_my_quote_request(v_req2) ->> 'status' = 'withdrawn', 'X3: retirar dos veces');

  -- T: plazos, recordatorios (una vez cada uno) y fotos.
  UPDATE public.quote_requests SET status = 'withdrawn', closed_at = now() WHERE status IN ('sent', 'quoted');
  DELETE FROM public.notification_outbox;
  v_req := gen_random_uuid(); v_req2 := gen_random_uuid();
  v_path := format('bookings/%s/%s/plazos.jpg', v_cli, v_req);
  INSERT INTO storage.objects (bucket_id, name) VALUES ('booking-photos', v_path);
  INSERT INTO public.quote_requests (id, client_id, gardener_id, status, address, respond_by)
  VALUES (v_req, v_cli, v_pro, 'sent', 'Calle Falsa 123', now() + interval '3 hours');
  INSERT INTO public.quote_request_items (request_id, position, service_id, mode) VALUES (v_req, 1, v_shrub, 'quote');
  INSERT INTO public.quote_request_photos (request_id, service_id, position, storage_path) VALUES (v_req, v_shrub, 1, v_path);
  PERFORM public.process_due_quote_requests();
  PERFORM public.process_due_quote_requests();
  PERFORM pg_temp.check_that((SELECT array_agg(type || ':' || (payload ->> 'user_id')) = ARRAY['quote_request_reminder:' || v_pro] FROM public.notification_outbox), 'T1: el recordatorio de 4 h no sale una vez y al profesional');
  UPDATE public.quote_requests SET respond_by = now() - interval '1 minute' WHERE id = v_req;
  PERFORM public.process_due_quote_requests();
  PERFORM pg_temp.check_that((SELECT status = 'expired' AND closed_at IS NOT NULL FROM public.quote_requests WHERE id = v_req)
    AND (SELECT count(*) = 2 FROM public.notification_outbox WHERE type IN ('quote_request_expired', 'quote_request_missed')), 'T2: a las 24 h no se cierra o no avisa a los dos');

  INSERT INTO public.quote_requests (id, client_id, gardener_id, status, address, respond_by, answered_at, valid_until, frozen_quote, previous_request_id)
  VALUES (v_req2, v_cli, v_pro2, 'quoted', 'Calle Falsa 123', now(), now(), now() + interval '20 hours', pg_temp.frozen(v_shrub, 100, 3), v_req);
  INSERT INTO public.quote_request_items (request_id, position, service_id, mode) VALUES (v_req2, 1, v_shrub, 'quote');
  INSERT INTO public.quote_request_photos (request_id, service_id, position, storage_path) VALUES (v_req2, v_shrub, 1, v_path);
  PERFORM public.process_due_quote_requests();
  PERFORM pg_temp.check_that((SELECT count(*) = 1 FROM public.notification_outbox WHERE type = 'quote_request_expiring' AND payload ->> 'user_id' = v_cli::text), 'T3: no se recuerda al cliente 24 h antes');

  UPDATE public.quote_requests SET closed_at = now() - interval '31 days' WHERE id = v_req;
  PERFORM pg_temp.check_that((SELECT array_agg(storage_path) = ARRAY[NULL::text] FROM public.list_quote_photo_cleanup() WHERE request_id = v_req), 'T4: se borra una foto que usa otra solicitud viva');

  UPDATE public.quote_requests SET valid_until = now() - interval '1 minute' WHERE id = v_req2;
  INSERT INTO public.booking_quotes (client_id, gardener_id, service_id, signature, pricing_version, provider_config_version, total_price, estimated_hours, expires_at, quote_request_id)
  VALUES (v_cli, v_pro2, v_shrub, 'plazos', 'v', 'v', 100, 3, now() + interval '1 hour', v_req2) RETURNING id INTO v_quote2;
  INSERT INTO public.booking_payment_attempts (quote_id, client_id, gardener_id, service_id, status, quote_signature, selected_date,
    selected_start_time, duration_hours, service_total_amount_cents, payable_now_amount_cents, stripe_idempotency_key, payment_expires_at)
  VALUES (v_quote2, v_cli, v_pro2, v_shrub, 'payment_pending', 'plazos', current_date + 3, '10:00', 3, 10000, 1250, 'plazos-' || v_quote2, now() + interval '5 minutes');
  PERFORM public.process_due_quote_requests();
  PERFORM pg_temp.check_that((SELECT status = 'quoted' FROM public.quote_requests WHERE id = v_req2), 'T5a: caduca con el cliente pagando');
  UPDATE public.booking_payment_attempts SET payment_expires_at = now() - interval '1 second' WHERE quote_id = v_quote2;
  PERFORM public.process_due_quote_requests();
  PERFORM pg_temp.check_that((SELECT status = 'quote_expired' FROM public.quote_requests WHERE id = v_req2)
    AND (SELECT count(*) = 2 FROM public.notification_outbox WHERE type IN ('quote_request_quote_expired', 'quote_request_not_booked')), 'T5: a los 7 días no se cierra o no avisa a los dos');
  UPDATE public.quote_requests SET closed_at = now() - interval '31 days' WHERE id = v_req2;
  PERFORM pg_temp.check_that((SELECT count(DISTINCT storage_path) = 1 FROM public.list_quote_photo_cleanup() WHERE storage_path = v_path), 'T6: no se borran las fotos a los 30 días');
  -- Fotos subidas que nunca se enviaron: a los 2 días, y solo esas.
  INSERT INTO storage.objects (bucket_id, name, created_at) VALUES
    ('booking-photos', 'drafts/' || v_cli || '/requests/vieja.jpg', now() - interval '3 days'),
    ('booking-photos', 'drafts/' || v_cli || '/requests/nueva.jpg', now()),
    ('booking-photos', 'drafts/' || v_cli || '/quotes/x/otra.jpg', now() - interval '3 days');
  PERFORM pg_temp.check_that((SELECT array_agg(storage_path) = ARRAY['drafts/' || v_cli || '/requests/vieja.jpg'] FROM public.list_quote_photo_cleanup() WHERE request_id IS NULL AND storage_path LIKE 'drafts/' || v_cli || '%'),
    'T7: las fotos sin enviar no se limpian bien');

  -- E: las fotos de la reserva, para quien hace el trabajo y para nadie más (la regla entera está en is_booking_assignee).
  PERFORM pg_temp.check_that((SELECT qual LIKE '%is_booking_assignee(booking_id)%' AND roles = '{authenticated}' FROM pg_policies
    WHERE tablename = 'booking_media' AND policyname = 'Booking assignee can read booking media'), 'E1: el empleado asignado no ve las fotos del trabajo');

  -- L: el enlace del profesional se comprueba al pedir, con su clave; una falsa no da la ventaja.
  INSERT INTO public.provider_booking_links (provider_id, code) VALUES (v_pro, repeat('ab', 16)) ON CONFLICT (provider_id) DO UPDATE SET code = EXCLUDED.code;
  FOR v_n IN 1..2 LOOP
    v_json := jsonb_build_object('id', gen_random_uuid(), 'address', 'Calle Falsa 123', 'claimed_origin', 'provider_link', 'link_code', repeat(CASE v_n WHEN 1 THEN 'ab' ELSE 'cd' END, 16));
    v_quote2 := public.create_quote_request(v_cli2, v_pro, v_json, jsonb_build_array(jsonb_build_object('service_id', CASE v_n WHEN 1 THEN v_shrub ELSE v_phyto END, 'mode', 'quote')), '[]'::jsonb);
    PERFORM pg_temp.check_that((SELECT link_claim_verified = (v_n = 1) FROM public.quote_requests WHERE id = v_quote2), 'L' || v_n || ': la clave del enlace no se comprueba bien');
  END LOOP;

  -- B: suspensión y baja.
  UPDATE public.quote_requests SET status = 'quoted', closed_at = NULL, valid_until = now() + interval '5 days' WHERE id = v_req2;
  DELETE FROM public.notification_outbox;
  UPDATE public.gardener_profiles SET suspended_at = now() WHERE user_id = v_pro2;
  PERFORM pg_temp.check_that((SELECT status = 'rejected' AND close_reason = 'provider_unavailable' FROM public.quote_requests WHERE id = v_req2)
    AND (SELECT count(*) = 1 FROM public.notification_outbox WHERE type = 'quote_request_rejected' AND payload ->> 'user_id' = v_cli::text), 'B1: suspender no cierra sus solicitudes o no avisa al cliente');
  UPDATE public.quote_requests SET status = 'sent', frozen_quote = NULL, closed_at = NULL, respond_by = now() + interval '5 hours' WHERE id = v_req2;
  INSERT INTO public.account_storage_cleanup (user_id) VALUES (v_pro2);
  DELETE FROM public.notification_outbox WHERE type <> 'quote_request_rejected';
  DELETE FROM public.booking_quotes WHERE gardener_id = v_pro2;
  DELETE FROM auth.users WHERE id = v_pro2;
  PERFORM pg_temp.check_that((SELECT status = 'rejected' AND gardener_id IS NULL AND note IS NOT DISTINCT FROM NULL AND address <> 'Dirección eliminada' FROM public.quote_requests WHERE id = v_req2), 'B2: la baja del profesional se lleva la solicitud del cliente');
  PERFORM pg_temp.act_as(v_cli);
  PERFORM pg_temp.check_that((public.get_quote_request(v_req2) ->> 'providerName') IS NOT NULL AND jsonb_array_length(public.get_quote_request(v_req2) -> 'photos') = 1, 'B3: el cliente no puede mandarla a otro tras la baja');
  UPDATE public.quote_requests SET status = 'sent', closed_at = NULL, respond_by = now() + interval '5 hours', gardener_id = v_pro WHERE id = v_req;
  DELETE FROM public.notification_outbox;
  INSERT INTO public.account_storage_cleanup (user_id) VALUES (v_cli);
  PERFORM pg_temp.check_that((SELECT bool_and(address = 'Dirección eliminada' AND note IS NULL AND photos_deleted_at IS NOT NULL) FROM public.quote_requests WHERE client_id = v_cli)
    AND (SELECT status = 'withdrawn' FROM public.quote_requests WHERE id = v_req)
    AND (SELECT count(*) = 1 FROM public.notification_outbox WHERE type = 'quote_request_withdrawn' AND payload ->> 'user_id' = v_pro::text), 'B4: la baja del cliente deja sus datos o no avisa al profesional');
  RAISE NOTICE 'ok';
END $prueba$;

ROLLBACK;
\echo 'OK: quote_requests'
