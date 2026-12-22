-- Servicios por presupuesto (2026-12-22): qué ve en la reserva quien va a hacer el trabajo.
--
--   1. `get_booking_service_details`: igual que antes para una reserva de un servicio. Además:
--        · con varios servicios junta los datos de todos (solo salían los del primero);
--        · si viene de un presupuesto lo dice (`fromQuote`) y trae la nota del cliente (`clientNote`),
--          porque ahí no hay medidas: el trabajo está en las fotos y en esa nota.
--   2. Las fotos de una solicitud no las puede borrar el cliente desde la web: son lo que vio el
--      profesional al poner el precio. Las borra el reloj cuando toca.
--
-- Vuelta atrás: volver a aplicar la función de 20260925140000 y
--               DROP POLICY booking_photos_keep_quote_request_photos ON storage.objects;

CREATE OR REPLACE FUNCTION public.get_booking_service_details(p_booking_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_booking record;
  v_quote_id uuid;
  v_quote record;
  v_result jsonb;
  v_note text;
BEGIN
  SELECT id, client_id, gardener_id, pricing_context
    INTO v_booking
    FROM public.bookings
   WHERE id = p_booking_id;

  IF v_booking.id IS NULL THEN
    RETURN NULL;
  END IF;

  -- F5 (GarSer Empresas): también quien va a hacer el trabajo, para saber qué hay que hacer.
  IF auth.uid() IS DISTINCT FROM v_booking.client_id
     AND auth.uid() IS DISTINCT FROM v_booking.gardener_id
     AND NOT public.is_booking_assignee(p_booking_id) THEN
    RAISE EXCEPTION 'No autorizado para ver el detalle de esta reserva';
  END IF;

  BEGIN
    v_quote_id := NULLIF(v_booking.pricing_context ->> 'quote_id', '')::uuid;
  EXCEPTION WHEN OTHERS THEN
    v_quote_id := NULL;
  END;

  IF v_quote_id IS NULL THEN
    RETURN NULL;
  END IF;

  -- La visita de un plan nacido de un presupuesto es el mismo trabajo: lleva la nota de aquella solicitud.
  SELECT q.input_payload, q.items, q.maintenance_visit_id, COALESCE(q.quote_request_id, (
      SELECT src.quote_request_id FROM public.maintenance_visits v
      JOIN public.maintenance_plans p ON p.id = v.plan_id JOIN public.booking_quotes src ON src.id = p.source_quote_id
      WHERE v.id = q.maintenance_visit_id)) AS quote_request_id
    INTO v_quote
    FROM public.booking_quotes q
   WHERE q.id = v_quote_id;

  IF v_quote.input_payload IS NULL THEN
    RETURN NULL;
  END IF;

  -- Subconjunto blanqueado: solo las variables que describen el trabajo
  SELECT jsonb_strip_nulls(jsonb_build_object(
      'dataInputMode', v_quote.input_payload -> 'dataInputMode',
      'wasteRemoval', v_quote.input_payload -> 'wasteRemoval'))
    || COALESCE(jsonb_object_agg(z.k, z.v) FILTER (WHERE z.v IS NOT NULL), '{}'::jsonb)
    INTO v_result
    FROM (
      SELECT k, COALESCE(
        NULLIF(NULLIF(v_quote.input_payload -> k, 'null'::jsonb), '[]'::jsonb),
        (SELECT i -> 'inputPayload' -> k
           FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_quote.items) = 'array' THEN v_quote.items ELSE '[]'::jsonb END) WITH ORDINALITY AS t(i, o)
          WHERE jsonb_typeof(i -> 'inputPayload' -> k) = 'array' AND i -> 'inputPayload' -> k <> '[]'::jsonb
          ORDER BY o LIMIT 1),
        NULLIF(v_quote.input_payload -> k, 'null'::jsonb)) AS v
      FROM unnest(ARRAY['lawnZones', 'hedgeZones', 'treeGroups', 'shrubGroups', 'palmGroups', 'phytosanitaryZones', 'weedingZones']) k
    ) z;

  IF v_quote.quote_request_id IS NOT NULL THEN
    SELECT note INTO v_note FROM public.quote_requests WHERE id = v_quote.quote_request_id;
    v_result := v_result || jsonb_strip_nulls(jsonb_build_object('fromQuote', true, 'clientNote', v_note,
      'repeatVisit', CASE WHEN v_quote.maintenance_visit_id IS NOT NULL THEN true END));
  END IF;
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.is_quote_request_photo(p_name text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.quote_request_photos WHERE storage_path = p_name);
$$;
REVOKE ALL ON FUNCTION public.is_quote_request_photo(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_quote_request_photo(text) TO authenticated, service_role;

DROP POLICY IF EXISTS booking_photos_keep_quote_request_photos ON storage.objects;
CREATE POLICY booking_photos_keep_quote_request_photos ON storage.objects
  AS RESTRICTIVE FOR DELETE TO authenticated
  USING (bucket_id <> 'booking-photos' OR NOT public.is_quote_request_photo(name));

-- La persona del equipo que hace el trabajo ve sus fotos (el fichero ya lo permitía can_read_booking_photo;
-- faltaba la lista). Solo mientras el trabajo es suyo: is_booking_assignee.
DROP POLICY IF EXISTS "Booking assignee can read booking media" ON public.booking_media;
CREATE POLICY "Booking assignee can read booking media" ON public.booking_media
  FOR SELECT TO authenticated USING (public.is_booking_assignee(booking_id));
