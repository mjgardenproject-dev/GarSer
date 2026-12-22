-- Servicios por presupuesto (modo provisional) · fase 1: base de datos y permisos.
-- Plan: docs/servicios-por-presupuesto/01-ANALISIS-Y-PLAN.md
--
-- Un servicio con booking_mode = 'quote' no calcula el precio: el cliente manda fotos a UN profesional,
-- este pone horas y precio, y el cliente reserva con ese presupuesto. Todo sale APAGADO: los siete
-- servicios quedan en 'instant' y nada cambia hasta que el administrador encienda el interruptor.
--
-- Reglas de seguridad:
--   · quote_requests, quote_request_items y quote_request_photos no se leen ni se escriben desde la web:
--     solo por funciones que comprueban quién es, en qué estado está y si sigue en plazo.
--   · el precio y las horas de una reserva por presupuesto salen SIEMPRE de quote_requests.frozen_quote.
--   · una solicitud da lugar, como mucho, a una reserva (lo cierra el trigger de booking_quotes).

-- ── 1) Interruptor por servicio ────────────────────────────────────────────────────────────────
ALTER TABLE public.services
  ADD COLUMN IF NOT EXISTS booking_mode text NOT NULL DEFAULT 'instant',
  ADD COLUMN IF NOT EXISTS quote_options jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.services DROP CONSTRAINT IF EXISTS services_booking_mode_check;
ALTER TABLE public.services ADD CONSTRAINT services_booking_mode_check
  CHECK (booking_mode = 'instant' OR (booking_mode = 'quote' AND quote_options <> '{}'::jsonb));

COMMENT ON COLUMN public.services.booking_mode IS
  'instant = precio automático (lo de siempre). quote = el profesional responde con horas y precio.';
COMMENT ON COLUMN public.services.quote_options IS
  'Qué necesita el servicio en modo presupuesto: requires_license (carnet siempre) y waste_removal (se pregunta por los restos). Vacío = no está preparado para ese modo.';

UPDATE public.services SET quote_options = '{"requires_license": true, "waste_removal": false}'::jsonb
WHERE name = 'Servicios fitosanitarios';
UPDATE public.services SET quote_options = '{"requires_license": false, "waste_removal": true}'::jsonb
WHERE name = 'Poda de plantas y arbustos';

CREATE OR REPLACE FUNCTION public.service_is_quote_mode(p_service_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE((SELECT s.booking_mode = 'quote' FROM public.services s WHERE s.id = p_service_id), false);
$$;
REVOKE ALL ON FUNCTION public.service_is_quote_mode(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.service_is_quote_mode(uuid) TO authenticated, service_role;

-- ── 2) Tarifa provisional del profesional ──────────────────────────────────────────────────────
-- En su propia columna: la configuración de siempre (additional_config) ni se toca ni se borra.
ALTER TABLE public.gardener_service_prices ADD COLUMN IF NOT EXISTS quote_config jsonb;

CREATE OR REPLACE FUNCTION public.quote_config_is_valid(p_config jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT p_config IS NULL OR (
    jsonb_typeof(p_config) = 'object'
    AND jsonb_typeof(p_config -> 'hourly_rate') = 'number'
    AND (p_config ->> 'hourly_rate')::numeric BETWEEN 1 AND 500
    AND (NOT (p_config ? 'waste_percent')
         OR (jsonb_typeof(p_config -> 'waste_percent') = 'number'
             AND (p_config ->> 'waste_percent')::numeric BETWEEN 0 AND 200))
  );
$$;
ALTER TABLE public.gardener_service_prices DROP CONSTRAINT IF EXISTS gardener_service_prices_quote_config_check;
ALTER TABLE public.gardener_service_prices ADD CONSTRAINT gardener_service_prices_quote_config_check
  CHECK (public.quote_config_is_valid(quote_config) IS TRUE);

COMMENT ON COLUMN public.gardener_service_prices.quote_config IS
  'Tarifa del modo presupuesto: {hourly_rate, waste_percent}. NULL = el profesional aún no la ha puesto.';

-- D6: a quien ya cobraba por hora se le rellena su precio; al resto, no. Nunca pisa lo que ya haya.
CREATE OR REPLACE FUNCTION private.seed_quote_config(p_service_id uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_rows integer;
BEGIN
  UPDATE public.gardener_service_prices p
  SET quote_config = jsonb_build_object('hourly_rate', c.rate)
      || CASE WHEN c.with_waste THEN jsonb_build_object('waste_percent', LEAST(GREATEST(COALESCE(c.waste, 0), 0), 200)) ELSE '{}'::jsonb END
  FROM (
    SELECT o.gardener_id, o.service_id, public.safe_numeric(o.additional_config ->> 'precioPorHora') AS rate,
           public.safe_numeric(o.additional_config #>> '{waste_removal,percentage}') AS waste,
           COALESCE((s.quote_options ->> 'waste_removal')::boolean, false) AS with_waste
    FROM public.gardener_service_prices o JOIN public.services s ON s.id = o.service_id
    WHERE o.service_id = p_service_id AND s.quote_options <> '{}'::jsonb
      AND o.quote_config IS NULL AND o.additional_config ->> 'pricing_method' = 'per_hour'
  ) c
  WHERE p.gardener_id = c.gardener_id AND p.service_id = c.service_id AND c.rate BETWEEN 1 AND 500;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows;
END;
$$;
REVOKE ALL ON FUNCTION private.seed_quote_config(uuid) FROM PUBLIC, anon, authenticated;

SELECT private.seed_quote_config(s.id) FROM public.services s WHERE s.quote_options <> '{}'::jsonb;

-- ── 3) Solicitudes ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.quote_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  gardener_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'sent' CHECK (status IN (
    'sent', 'quoted', 'booked', 'rejected', 'expired', 'declined', 'quote_expired', 'withdrawn')),
  address text NOT NULL,
  area_label text,
  client_latitude numeric(9,6),
  client_longitude numeric(9,6),
  distance_km numeric(6,1),
  note text CHECK (char_length(note) <= 1000),
  requires_license boolean NOT NULL DEFAULT false,
  -- El enlace del profesional se contrasta AL PEDIR y se guarda: la espera no se lo hace perder.
  claimed_origin text CHECK (claimed_origin = 'provider_link'),
  link_claim_verified boolean NOT NULL DEFAULT false,
  respond_by timestamptz NOT NULL,
  answered_at timestamptz,
  valid_until timestamptz,
  -- El presupuesto respondido, congelado: {totalPrice, estimatedHours, breakdown, items[]}.
  frozen_quote jsonb,
  provider_message text CHECK (char_length(provider_message) <= 1000),
  close_reason text,
  close_message text CHECK (char_length(close_message) <= 500),
  closed_at timestamptz,
  previous_request_id uuid REFERENCES public.quote_requests(id) ON DELETE SET NULL,
  booking_id uuid REFERENCES public.bookings(id) ON DELETE SET NULL,
  photos_deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT quote_requests_quoted_chk CHECK (
    status NOT IN ('quoted', 'booked') OR (frozen_quote IS NOT NULL AND valid_until IS NOT NULL AND answered_at IS NOT NULL)),
  CONSTRAINT quote_requests_not_self_chk CHECK (client_id <> gardener_id)
);
CREATE INDEX IF NOT EXISTS quote_requests_client_idx ON public.quote_requests (client_id, created_at DESC);
CREATE INDEX IF NOT EXISTS quote_requests_gardener_idx ON public.quote_requests (gardener_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS quote_requests_respond_idx ON public.quote_requests (respond_by) WHERE status = 'sent';
CREATE INDEX IF NOT EXISTS quote_requests_valid_idx ON public.quote_requests (valid_until) WHERE status = 'quoted';
CREATE UNIQUE INDEX IF NOT EXISTS quote_requests_booking_idx ON public.quote_requests (booking_id) WHERE booking_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.quote_request_items (
  request_id uuid NOT NULL REFERENCES public.quote_requests(id) ON DELETE CASCADE,
  position smallint NOT NULL CHECK (position BETWEEN 1 AND 7),
  service_id uuid NOT NULL REFERENCES public.services(id) ON DELETE CASCADE,
  -- quote = lo presupuesta la persona; instant = lo calcula el motor de siempre con input_payload.
  mode text NOT NULL CHECK (mode IN ('quote', 'instant')),
  input_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  waste_removal boolean NOT NULL DEFAULT false,
  PRIMARY KEY (request_id, position),
  UNIQUE (request_id, service_id)
);

CREATE TABLE IF NOT EXISTS public.quote_request_photos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES public.quote_requests(id) ON DELETE CASCADE,
  service_id uuid NOT NULL REFERENCES public.services(id) ON DELETE CASCADE,
  position smallint NOT NULL,
  storage_path text NOT NULL CHECK (storage_path ~ '^bookings/[0-9a-f-]{36}/[0-9a-f-]{36}/[A-Za-z0-9._-]+$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (request_id, storage_path)
);
CREATE INDEX IF NOT EXISTS quote_request_photos_path_idx ON public.quote_request_photos (storage_path);

-- El presupuesto firmado para un hueco concreto recuerda de qué solicitud sale.
ALTER TABLE public.booking_quotes ADD COLUMN IF NOT EXISTS quote_request_id uuid REFERENCES public.quote_requests(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS booking_quotes_quote_request_idx ON public.booking_quotes (quote_request_id) WHERE quote_request_id IS NOT NULL;

ALTER TABLE public.quote_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quote_request_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quote_request_photos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.quote_requests, public.quote_request_items, public.quote_request_photos FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.quote_requests, public.quote_request_items, public.quote_request_photos TO service_role;

-- ── 4) Ayudas internas ─────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION private.quote_request_service_label(p_request_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT string_agg(s.name, ' y ' ORDER BY i.position)
  FROM public.quote_request_items i JOIN public.services s ON s.id = i.service_id WHERE i.request_id = p_request_id;
$$;

-- El cliente visto por el profesional antes de haber reserva: solo el nombre de pila (D7).
CREATE OR REPLACE FUNCTION private.first_name(p_user_id uuid, p_fallback text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(NULLIF(split_part(BTRIM((SELECT full_name FROM public.profiles WHERE user_id = p_user_id)), ' ', 1), ''), p_fallback);
$$;

-- Los avisos llevan dentro todo lo que cuentan: si la solicitud o la cuenta desaparecen, se envían igual.
CREATE OR REPLACE FUNCTION private.notify_quote_request(p_request_id uuid, p_type text, p_recipient uuid, p_extra jsonb DEFAULT '{}'::jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r public.quote_requests%ROWTYPE;
BEGIN
  SELECT * INTO r FROM public.quote_requests WHERE id = p_request_id;
  IF NOT FOUND OR p_recipient IS NULL THEN RETURN; END IF;
  PERFORM private.enqueue_notification(p_type, format('%s:%s', p_type, r.id), NULL, jsonb_build_object(
    'request_id', r.id,
    'user_id', p_recipient,
    'service_label', private.quote_request_service_label(r.id),
    'client_name', private.first_name(r.client_id, 'Un cliente'),
    'provider_name', public.chat_display_name(r.gardener_id, 'El profesional'),
    'area_label', r.area_label,
    'respond_by', r.respond_by,
    'valid_until', r.valid_until,
    'total_price', r.frozen_quote -> 'totalPrice',
    'estimated_hours', r.frozen_quote -> 'estimatedHours',
    'close_reason', r.close_reason,
    'close_message', r.close_message
  ) || COALESCE(p_extra, '{}'::jsonb));
END;
$$;
REVOKE ALL ON FUNCTION private.quote_request_service_label(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.first_name(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.notify_quote_request(uuid, text, uuid, jsonb) FROM PUBLIC, anon, authenticated;

-- ── 5) Crear y responder (solo el servidor: booking-authority valida datos, cobertura y carnet) ───
CREATE OR REPLACE FUNCTION public.create_quote_request(p_client_id uuid, p_gardener_id uuid, p_request jsonb, p_items jsonb, p_photos jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_id uuid := COALESCE((p_request ->> 'id')::uuid, gen_random_uuid());
BEGIN
  -- Dos envíos a la vez del mismo cliente se ordenan: el segundo ve la solicitud del primero.
  PERFORM pg_advisory_xact_lock(hashtextextended('quote_request:' || p_client_id::text, 0));

  -- Reintento del mismo envío (doble toque, red lenta): la misma solicitud, no otra.
  IF EXISTS (SELECT 1 FROM public.quote_requests WHERE id = v_id AND client_id = p_client_id) THEN
    RETURN v_id;
  END IF;
  IF (SELECT count(*) FROM public.quote_requests WHERE client_id = p_client_id AND status = 'sent') >= 3 THEN
    RAISE EXCEPTION 'quote_request_limit: Ya tienes 3 presupuestos esperando respuesta. Retira uno o espera a que contesten.' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.quote_requests r JOIN public.quote_request_items i ON i.request_id = r.id AND i.mode = 'quote'
    WHERE r.client_id = p_client_id AND r.gardener_id = p_gardener_id
      AND (r.status = 'sent' OR (r.status = 'quoted' AND r.valid_until > now()))
      AND i.service_id IN (SELECT (x ->> 'service_id')::uuid FROM jsonb_array_elements(p_items) x WHERE x ->> 'mode' = 'quote')
  ) THEN
    RAISE EXCEPTION 'quote_request_duplicate: Ya tienes un presupuesto abierto con este profesional para este servicio.' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM public.gardener_profiles WHERE user_id = p_gardener_id AND suspended_at IS NOT NULL) THEN
    RAISE EXCEPTION 'provider_unavailable: Este profesional no acepta reservas ahora mismo.' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.quote_requests (id, client_id, gardener_id, address, area_label, client_latitude, client_longitude,
    distance_km, note, requires_license, claimed_origin, link_claim_verified, respond_by, previous_request_id)
  VALUES (v_id, p_client_id, p_gardener_id, p_request ->> 'address', p_request ->> 'area_label',
    (p_request ->> 'client_latitude')::numeric, (p_request ->> 'client_longitude')::numeric,
    (p_request ->> 'distance_km')::numeric, NULLIF(BTRIM(p_request ->> 'note'), ''),
    COALESCE((p_request ->> 'requires_license')::boolean, false),
    p_request ->> 'claimed_origin',
    COALESCE(p_request ->> 'claimed_origin' = 'provider_link' AND public.provider_link_code_matches(p_gardener_id, p_request ->> 'link_code'), false),
    now() + interval '24 hours', (p_request ->> 'previous_request_id')::uuid);

  INSERT INTO public.quote_request_items (request_id, position, service_id, mode, input_payload, waste_removal)
  SELECT v_id, t.o::smallint, (t.x ->> 'service_id')::uuid, t.x ->> 'mode', COALESCE(t.x -> 'input_payload', '{}'::jsonb),
         COALESCE((t.x ->> 'waste_removal')::boolean, false)
  FROM jsonb_array_elements(p_items) WITH ORDINALITY AS t(x, o);
  IF NOT EXISTS (SELECT 1 FROM public.quote_request_items WHERE request_id = v_id AND mode = 'quote') THEN
    RAISE EXCEPTION 'quote_request_invalid: Ningún servicio de la solicitud va por presupuesto.' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.quote_request_photos (request_id, service_id, position, storage_path)
  SELECT v_id, (t.x ->> 'service_id')::uuid, t.o::smallint, t.x ->> 'storage_path'
  FROM jsonb_array_elements(p_photos) WITH ORDINALITY AS t(x, o);
  -- Solo fotos de este cliente: la ruta lleva su identificador.
  IF EXISTS (SELECT 1 FROM public.quote_request_photos WHERE request_id = v_id AND split_part(storage_path, '/', 2) <> p_client_id::text) THEN
    RAISE EXCEPTION 'quote_request_invalid: Hay fotos que no son de este cliente.' USING ERRCODE = 'P0001';
  END IF;

  PERFORM private.notify_quote_request(v_id, 'quote_request_new', p_gardener_id);
  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.answer_quote_request(p_request_id uuid, p_gardener_id uuid, p_frozen_quote jsonb, p_message text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r public.quote_requests%ROWTYPE;
  v_ids uuid[];
BEGIN
  SELECT * INTO r FROM public.quote_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND OR r.gardener_id <> p_gardener_id THEN
    RAISE EXCEPTION 'quote_request_not_found: No encontramos esta solicitud.' USING ERRCODE = 'P0001';
  END IF;
  IF r.status <> 'sent' THEN
    RAISE EXCEPTION 'quote_request_closed: Esta solicitud ya no está pendiente de respuesta.' USING ERRCODE = 'P0001';
  END IF;
  IF r.respond_by <= now() THEN
    RAISE EXCEPTION 'quote_request_late: Han pasado las 24 horas para responder.' USING ERRCODE = 'P0001';
  END IF;

  -- El presupuesto cubre exactamente los servicios pedidos, en su orden, y suma lo que dice.
  SELECT array_agg((x ->> 'serviceId')::uuid ORDER BY o) INTO v_ids
  FROM jsonb_array_elements(p_frozen_quote -> 'items') WITH ORDINALITY AS t(x, o);
  IF v_ids IS DISTINCT FROM (SELECT array_agg(service_id ORDER BY position) FROM public.quote_request_items WHERE request_id = r.id)
     OR COALESCE((p_frozen_quote ->> 'totalPrice')::numeric, 0) <= 0
     OR COALESCE((p_frozen_quote ->> 'estimatedHours')::numeric, 0) NOT BETWEEN 0.01 AND 250
     OR ROUND((SELECT SUM((x ->> 'totalPrice')::numeric) FROM jsonb_array_elements(p_frozen_quote -> 'items') x), 2)
        <> ROUND((p_frozen_quote ->> 'totalPrice')::numeric, 2)
     OR ROUND((SELECT SUM((x ->> 'estimatedHours')::numeric) FROM jsonb_array_elements(p_frozen_quote -> 'items') x), 2)
        <> ROUND((p_frozen_quote ->> 'estimatedHours')::numeric, 2) THEN
    RAISE EXCEPTION 'quote_request_invalid: El presupuesto no cuadra con lo que se pidió.' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.quote_requests
  SET status = 'quoted', answered_at = now(), valid_until = now() + interval '7 days',
      frozen_quote = p_frozen_quote, provider_message = NULLIF(BTRIM(p_message), ''), updated_at = now()
  WHERE id = r.id;
  PERFORM private.notify_quote_request(r.id, 'quote_request_answered', r.client_id);
  RETURN jsonb_build_object('id', r.id, 'status', 'quoted', 'validUntil', now() + interval '7 days');
END;
$$;
REVOKE ALL ON FUNCTION public.create_quote_request(uuid, uuid, jsonb, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.answer_quote_request(uuid, uuid, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_quote_request(uuid, uuid, jsonb, jsonb, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.answer_quote_request(uuid, uuid, jsonb, text) TO service_role;

-- ── 6) Cerrar: rechazar (profesional), retirar o rechazar el presupuesto (cliente) ────────────────
-- ¿Hay un pago en marcha con esta solicitud? Mientras lo haya, ni caduca ni se cierra.
CREATE OR REPLACE FUNCTION private.quote_request_has_live_payment(p_request_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.booking_quotes q JOIN public.booking_payment_attempts a ON a.quote_id = q.id
    WHERE q.quote_request_id = p_request_id AND a.booking_id IS NULL
      AND a.status IN ('created', 'payment_pending', 'processing')
      AND COALESCE(a.payment_expires_at, now()) > now());
$$;
REVOKE ALL ON FUNCTION private.quote_request_has_live_payment(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.reject_quote_request(p_request_id uuid, p_reason text, p_message text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r public.quote_requests%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Debes iniciar sesión.' USING ERRCODE = '42501'; END IF;
  IF p_reason IS NULL OR p_reason NOT IN ('not_my_work', 'photos_unclear', 'too_far', 'no_availability', 'other') THEN
    RAISE EXCEPTION 'Elige un motivo.' USING ERRCODE = '22023';
  END IF;
  IF p_reason = 'other' AND NULLIF(BTRIM(p_message), '') IS NULL THEN
    RAISE EXCEPTION 'Escribe el motivo para que el cliente lo entienda.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO r FROM public.quote_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND OR r.gardener_id <> auth.uid() THEN
    RAISE EXCEPTION 'No encontramos esta solicitud.' USING ERRCODE = 'P0001';
  END IF;
  IF r.status <> 'sent' OR r.respond_by <= now() THEN
    RAISE EXCEPTION 'Esta solicitud ya no está pendiente de respuesta.' USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.quote_requests SET status = 'rejected', close_reason = p_reason,
    close_message = NULLIF(BTRIM(left(p_message, 500)), ''), closed_at = now(), updated_at = now() WHERE id = r.id;
  PERFORM private.notify_quote_request(r.id, 'quote_request_rejected', r.client_id);
  RETURN jsonb_build_object('id', r.id, 'status', 'rejected');
END;
$$;

CREATE OR REPLACE FUNCTION public.close_my_quote_request(p_request_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r public.quote_requests%ROWTYPE;
  v_status text;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Debes iniciar sesión.' USING ERRCODE = '42501'; END IF;
  SELECT * INTO r FROM public.quote_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND OR r.client_id <> auth.uid() THEN
    RAISE EXCEPTION 'No encontramos esta solicitud.' USING ERRCODE = 'P0001';
  END IF;
  IF r.status NOT IN ('sent', 'quoted') THEN
    RETURN jsonb_build_object('id', r.id, 'status', r.status);
  END IF;
  IF private.quote_request_has_live_payment(r.id) THEN
    RAISE EXCEPTION 'Hay un pago en marcha con este presupuesto. Termínalo o cancélalo antes.' USING ERRCODE = 'P0001';
  END IF;
  v_status := CASE r.status WHEN 'sent' THEN 'withdrawn' ELSE 'declined' END;
  UPDATE public.quote_requests SET status = v_status, close_reason = 'by_client', closed_at = now(), updated_at = now() WHERE id = r.id;
  PERFORM private.notify_quote_request(r.id, 'quote_request_' || v_status, r.gardener_id);
  RETURN jsonb_build_object('id', r.id, 'status', v_status);
END;
$$;
REVOKE ALL ON FUNCTION public.reject_quote_request(uuid, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.close_my_quote_request(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reject_quote_request(uuid, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.close_my_quote_request(uuid) TO authenticated;

-- ── 7) Leer: cada uno ve lo suyo, y el profesional sin la dirección exacta (D7) ───────────────────
-- Un plazo vencido se cuenta ya como cerrado aunque el reloj (cada 15 min) no haya pasado.
CREATE OR REPLACE FUNCTION private.quote_request_effective_status(r public.quote_requests)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE
    WHEN r.status = 'sent' AND r.respond_by <= now() THEN 'expired'
    WHEN r.status = 'quoted' AND r.valid_until <= now() AND NOT private.quote_request_has_live_payment(r.id) THEN 'quote_expired'
    ELSE r.status END;
$$;

-- Qué hay que hacer en los servicios con precio al momento (los m² de césped, los árboles…), para que el
-- profesional sepa el trabajo completo. Mismos campos que get_booking_service_details, sin fotos ni análisis.
CREATE OR REPLACE FUNCTION private.quote_request_work_details(p_input jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object('dataInputMode', p_input -> 'dataInputMode', 'wasteRemoval', p_input -> 'wasteRemoval'))
    || COALESCE((
      SELECT jsonb_object_agg(k, (SELECT COALESCE(jsonb_agg(z - ARRAY['photoUrls', 'photoIds', 'files', 'observations', 'analysisV2']), '[]'::jsonb)
                                  FROM jsonb_array_elements(p_input -> k) z WHERE jsonb_typeof(z) = 'object'))
      FROM unnest(ARRAY['lawnZones', 'hedgeZones', 'treeGroups', 'shrubGroups', 'palmGroups', 'phytosanitaryZones', 'weedingZones']) k
      WHERE jsonb_typeof(p_input -> k) = 'array'), '{}'::jsonb);
$$;
REVOKE ALL ON FUNCTION private.quote_request_work_details(jsonb) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.quote_request_json(r public.quote_requests, p_viewer text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object(
    'id', r.id,
    'viewer', p_viewer,
    'status', private.quote_request_effective_status(r),
    'providerId', r.gardener_id,
    'providerName', public.chat_display_name(r.gardener_id, 'El profesional'),
    'providerAvatar', (SELECT gp.avatar_url FROM public.gardener_profiles gp WHERE gp.user_id = r.gardener_id),
    'clientName', private.first_name(r.client_id, 'Cliente'),
    'areaLabel', r.area_label,
    'distanceKm', r.distance_km,
    'note', r.note,
    'requiresLicense', r.requires_license,
    'respondBy', r.respond_by,
    'answeredAt', r.answered_at,
    'validUntil', r.valid_until,
    'quote', r.frozen_quote,
    'providerMessage', r.provider_message,
    'closeReason', r.close_reason,
    'closeMessage', r.close_message,
    'closedAt', r.closed_at,
    'previousRequestId', r.previous_request_id,
    'bookingId', r.booking_id,
    'createdAt', r.created_at,
    -- Se mira en Storage: las fotos de una reserva terminada (o compartidas con ella) se borran por su lado.
    'photosAvailable', r.photos_deleted_at IS NULL AND EXISTS (
      SELECT 1 FROM public.quote_request_photos p JOIN storage.objects o ON o.bucket_id = 'booking-photos' AND o.name = p.storage_path
      WHERE p.request_id = r.id),
    'items', (
      SELECT jsonb_agg(jsonb_build_object('serviceId', i.service_id, 'serviceName', s.name, 'mode', i.mode, 'wasteRemoval', i.waste_removal,
          'details', CASE WHEN i.mode = 'instant' THEN private.quote_request_work_details(i.input_payload) END,
          'photoCount', (SELECT count(*) FROM public.quote_request_photos p WHERE p.request_id = r.id AND p.service_id = i.service_id))
        ORDER BY i.position)
      FROM public.quote_request_items i JOIN public.services s ON s.id = i.service_id WHERE i.request_id = r.id)
  ) || CASE WHEN p_viewer IN ('client', 'admin') THEN jsonb_build_object('address', r.address,
    'addressCoordinates', CASE WHEN r.client_latitude IS NOT NULL AND r.client_longitude IS NOT NULL
      THEN jsonb_build_object('lat', r.client_latitude, 'lng', r.client_longitude) END) ELSE '{}'::jsonb END;
$$;
REVOKE ALL ON FUNCTION private.quote_request_effective_status(public.quote_requests) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.quote_request_json(public.quote_requests, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_quote_request(p_request_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r public.quote_requests%ROWTYPE;
  v_viewer text;
  v_status text;
BEGIN
  SELECT * INTO r FROM public.quote_requests WHERE id = p_request_id;
  v_viewer := CASE WHEN r.client_id = auth.uid() THEN 'client' WHEN r.gardener_id = auth.uid() THEN 'provider'
                   WHEN public.is_admin() THEN 'admin' END;
  -- Inexistente y ajena contestan lo mismo: no se puede averiguar qué solicitudes existen.
  IF r.id IS NULL OR v_viewer IS NULL THEN RETURN NULL; END IF;
  v_status := private.quote_request_effective_status(r);
  RETURN private.quote_request_json(r, v_viewer) || jsonb_build_object('photos', CASE
    WHEN r.photos_deleted_at IS NOT NULL OR (v_viewer = 'provider' AND v_status NOT IN ('sent', 'quoted', 'booked')) THEN '[]'::jsonb
    ELSE COALESCE((SELECT jsonb_agg(jsonb_build_object('path', p.storage_path, 'serviceId', p.service_id) ORDER BY p.position)
                   FROM public.quote_request_photos p WHERE p.request_id = r.id), '[]'::jsonb) END);
END;
$$;

CREATE OR REPLACE FUNCTION public.list_my_quote_requests(p_as text DEFAULT 'client')
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(jsonb_agg(private.quote_request_json(r, CASE WHEN p_as = 'provider' THEN 'provider' ELSE 'client' END) ORDER BY r.created_at DESC), '[]'::jsonb)
  FROM (
    SELECT * FROM public.quote_requests q
    WHERE auth.uid() IS NOT NULL
      AND CASE WHEN p_as = 'provider' THEN q.gardener_id = auth.uid() ELSE q.client_id = auth.uid() END
    ORDER BY q.created_at DESC LIMIT 100
  ) r0 JOIN public.quote_requests r ON r.id = r0.id;
$$;

CREATE OR REPLACE FUNCTION public.count_pending_quote_requests()
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT count(*)::integer FROM public.quote_requests
  WHERE gardener_id = auth.uid() AND status = 'sent' AND respond_by > now();
$$;

CREATE OR REPLACE FUNCTION public.admin_list_quote_requests()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'Solo para administradores.' USING ERRCODE = '42501'; END IF;
  RETURN (SELECT COALESCE(jsonb_agg(private.quote_request_json(r, 'admin') ORDER BY r.created_at DESC), '[]'::jsonb)
          FROM public.quote_requests r WHERE r.id IN (SELECT id FROM public.quote_requests ORDER BY created_at DESC LIMIT 200));
END;
$$;
REVOKE ALL ON FUNCTION public.get_quote_request(uuid), public.list_my_quote_requests(text), public.count_pending_quote_requests(), public.admin_list_quote_requests() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_quote_request(uuid), public.list_my_quote_requests(text), public.count_pending_quote_requests(), public.admin_list_quote_requests() TO authenticated;

-- ── 8) De la solicitud a la reserva ────────────────────────────────────────────────────────────

-- Un presupuesto firmado de una solicitud solo se paga si es EXACTAMENTE el que respondió el profesional.
CREATE OR REPLACE FUNCTION public.quote_request_quote_is_intact(p_quote_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.booking_quotes q
    JOIN public.quote_requests r ON r.id = q.quote_request_id
    LEFT JOIN public.gardener_profiles gp ON gp.user_id = r.gardener_id
    WHERE q.id = p_quote_id
      AND r.status = 'quoted' AND r.valid_until > now()
      AND q.client_id = r.client_id AND q.gardener_id = r.gardener_id
      AND q.service_id = (SELECT i.service_id FROM public.quote_request_items i WHERE i.request_id = r.id ORDER BY i.position LIMIT 1)
      AND q.total_price = (r.frozen_quote ->> 'totalPrice')::numeric
      AND q.estimated_hours = (r.frozen_quote ->> 'estimatedHours')::numeric
      AND COALESCE((q.pricing_snapshot ->> 'requiresPhytosanitaryLicense')::boolean, false) = r.requires_license
      AND gp.suspended_at IS NULL
      -- Autónomo: su carnet. En una empresa lo comprueba el planificador, persona a persona.
      AND (NOT r.requires_license OR gp.provider_kind = 'company' OR public.has_valid_phyto_license(r.gardener_id))
  );
$$;
REVOKE ALL ON FUNCTION public.quote_request_quote_is_intact(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.quote_request_quote_is_intact(uuid) TO service_role;

-- Un servicio por presupuesto no se firma sin su solicitud (web antigua o petición directa).
CREATE OR REPLACE FUNCTION public.booking_quotes_quote_mode_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.quote_request_id IS NULL AND NEW.maintenance_visit_id IS NULL
     AND EXISTS (SELECT 1 FROM unnest(public.quote_service_ids(NEW.service_id, NEW.items)) x WHERE public.service_is_quote_mode(x)) THEN
    RAISE EXCEPTION 'quote_request_required: Este servicio se reserva pidiendo antes un presupuesto.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_booking_quotes_quote_mode ON public.booking_quotes;
CREATE TRIGGER trg_booking_quotes_quote_mode BEFORE INSERT ON public.booking_quotes
  FOR EACH ROW EXECUTE FUNCTION public.booking_quotes_quote_mode_guard();

-- Al crearse la reserva (confirm_booking_payment_attempt): se cierra la solicitud, las fotos pasan a la
-- reserva y esta queda CONFIRMADA, porque el profesional ya aceptó el trabajo al poner precio y horas (D2).
-- Si la solicitud ya dio otra reserva, se lanza un error: no hay segunda reserva ni segundo cobro.
CREATE OR REPLACE FUNCTION public.link_quote_request_booking()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r public.quote_requests%ROWTYPE;
BEGIN
  IF NEW.quote_request_id IS NULL OR NEW.booking_id IS NULL OR NEW.booking_id IS NOT DISTINCT FROM OLD.booking_id THEN
    RETURN NEW;
  END IF;
  SELECT * INTO r FROM public.quote_requests WHERE id = NEW.quote_request_id FOR UPDATE;
  IF r.status IS DISTINCT FROM 'quoted' THEN
    RAISE EXCEPTION 'quote_request_already_used: Este presupuesto ya no se puede reservar.' USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.quote_requests SET status = 'booked', booking_id = NEW.booking_id, closed_at = now(), updated_at = now() WHERE id = r.id;
  INSERT INTO public.booking_media (booking_id, uploader_id, media_type, storage_bucket, storage_path)
  SELECT NEW.booking_id, r.client_id, 'image', 'booking-photos', p.storage_path
  FROM public.quote_request_photos p WHERE p.request_id = r.id ORDER BY p.position;
  UPDATE public.bookings SET status = 'confirmed', updated_at = now() WHERE id = NEW.booking_id AND status = 'pending';
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_link_quote_request_booking ON public.booking_quotes;
CREATE TRIGGER trg_link_quote_request_booking AFTER UPDATE OF booking_id ON public.booking_quotes
  FOR EACH ROW EXECUTE FUNCTION public.link_quote_request_booking();
REVOKE ALL ON FUNCTION public.booking_quotes_quote_mode_guard(), public.link_quote_request_booking() FROM PUBLIC, anon, authenticated;

-- ── 9) Fotos: el profesional al que van dirigidas (mientras la solicitud viva) y quien hace el trabajo ─
CREATE OR REPLACE FUNCTION public.can_read_booking_photo(p_name text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT auth.uid() IS NOT NULL AND (
    -- Su dueño.
    (split_part(p_name, '/', 1) IN ('drafts', 'bookings') AND split_part(p_name, '/', 2) = auth.uid()::text)
    OR (split_part(p_name, '/', 1) = 'chat' AND split_part(p_name, '/', 3) = auth.uid()::text)
    -- Quien comparte la reserva del chat.
    OR (split_part(p_name, '/', 1) = 'chat' AND EXISTS (
      SELECT 1 FROM public.bookings b
      WHERE b.id::text = split_part(p_name, '/', 2) AND (b.client_id = auth.uid() OR b.gardener_id = auth.uid())))
    -- Quien comparte la reserva a la que pertenece la foto (las mismas personas que leen booking_media)
    -- y la persona del equipo que hace el trabajo.
    OR EXISTS (
      SELECT 1 FROM public.booking_media bm JOIN public.bookings b ON b.id = bm.booking_id
      WHERE bm.storage_bucket = 'booking-photos' AND bm.storage_path = p_name
        AND (b.client_id = auth.uid() OR b.gardener_id = auth.uid() OR public.is_booking_assignee(b.id)))
    -- El profesional al que se le ha pedido presupuesto, solo mientras la solicitud es suya.
    OR EXISTS (
      SELECT 1 FROM public.quote_request_photos qp JOIN public.quote_requests r ON r.id = qp.request_id
      WHERE qp.storage_path = p_name AND r.gardener_id = auth.uid()
        AND private.quote_request_effective_status(r) IN ('sent', 'quoted', 'booked'))
    OR public.is_admin()
  );
$$;

-- ── 10) Encender el modo: rellenar tarifas, avisar a los profesionales y dejarlo anotado ───────────
CREATE OR REPLACE FUNCTION private.service_booking_mode_changed()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO public.admin_audit_logs (admin_id, action_type, target_table, target_id, old_data, new_data)
  VALUES (auth.uid(), 'service_booking_mode', 'services', NEW.id,
    jsonb_build_object('booking_mode', OLD.booking_mode), jsonb_build_object('booking_mode', NEW.booking_mode));
  IF NEW.booking_mode = 'quote' THEN
    PERFORM private.seed_quote_config(NEW.id);
    PERFORM private.enqueue_notification(
      CASE WHEN p.quote_config IS NULL THEN 'quote_mode_needs_rate' ELSE 'quote_mode_enabled' END,
      format('quote_mode:%s:%s:%s', NEW.id, p.gardener_id, txid_current()), NULL,
      jsonb_build_object('user_id', p.gardener_id, 'service_id', NEW.id, 'service_label', NEW.name,
        'hourly_rate', p.quote_config -> 'hourly_rate'))
    FROM public.gardener_service_prices p
    JOIN public.gardener_profiles gp ON gp.user_id = p.gardener_id AND gp.suspended_at IS NULL
    WHERE p.service_id = NEW.id AND p.active;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.service_booking_mode_changed() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_services_booking_mode ON public.services;
CREATE TRIGGER trg_services_booking_mode AFTER UPDATE OF booking_mode ON public.services
  FOR EACH ROW WHEN (OLD.booking_mode IS DISTINCT FROM NEW.booking_mode)
  EXECUTE FUNCTION private.service_booking_mode_changed();
