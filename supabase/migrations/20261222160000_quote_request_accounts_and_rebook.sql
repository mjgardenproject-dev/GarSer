-- Servicios por presupuesto (2026-12-22): suspensión y baja de cuentas, y «Repetir servicio».
--
--   1) Si se va el profesional, la solicitud NO se borra con su cuenta: el cliente conserva sus fotos y
--      puede mandarla a otro.
--   2) Suspender a un profesional cierra sus solicitudes abiertas y avisa a los clientes.
--   3) Dar de baja una cuenta (las dos bajas apuntan antes en account_storage_cleanup, en la misma
--      transacción) cierra las suyas, avisa a la otra parte y borra la dirección, la nota y las fotos del
--      cliente que se va.
--   4) Repetir una reserva cuyo servicio va ahora por presupuesto pide fotos nuevas (las de entonces se
--      borraron al terminar) y no arrastra medidas antiguas.
--
-- Vuelta atrás: DROP TRIGGER trg_quote_requests_provider_suspended ON gardener_profiles;
--   DROP TRIGGER trg_quote_requests_account_closed ON account_storage_cleanup; y restaurar
--   get_rebook_payload (20260909100000 o la última anterior).

ALTER TABLE public.quote_requests ALTER COLUMN gardener_id DROP NOT NULL;
ALTER TABLE public.quote_requests DROP CONSTRAINT IF EXISTS quote_requests_gardener_id_fkey;
ALTER TABLE public.quote_requests ADD CONSTRAINT quote_requests_gardener_id_fkey
  FOREIGN KEY (gardener_id) REFERENCES auth.users(id) ON DELETE SET NULL;

CREATE OR REPLACE FUNCTION private.close_quote_requests_of(p_user_id uuid, p_as text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r record;
  v_status text;
  v_n integer := 0;
BEGIN
  FOR r IN
    SELECT id, status, client_id, gardener_id FROM public.quote_requests
    WHERE status IN ('sent', 'quoted') AND CASE WHEN p_as = 'provider' THEN gardener_id = p_user_id ELSE client_id = p_user_id END
    FOR UPDATE
  LOOP
    v_status := CASE WHEN p_as = 'provider' THEN 'rejected' WHEN r.status = 'sent' THEN 'withdrawn' ELSE 'declined' END;
    UPDATE public.quote_requests
    SET status = v_status, close_reason = CASE WHEN p_as = 'provider' THEN 'provider_unavailable' ELSE 'by_client' END,
        closed_at = now(), updated_at = now()
    WHERE id = r.id;
    PERFORM private.notify_quote_request(r.id, 'quote_request_' || v_status, CASE WHEN p_as = 'provider' THEN r.client_id ELSE r.gardener_id END);
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END;
$$;
REVOKE ALL ON FUNCTION private.close_quote_requests_of(uuid, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.quote_requests_provider_suspended()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM private.close_quote_requests_of(NEW.user_id, 'provider');
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.quote_requests_provider_suspended() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_quote_requests_provider_suspended ON public.gardener_profiles;
CREATE TRIGGER trg_quote_requests_provider_suspended AFTER UPDATE OF suspended_at ON public.gardener_profiles
  FOR EACH ROW WHEN (OLD.suspended_at IS NULL AND NEW.suspended_at IS NOT NULL)
  EXECUTE FUNCTION private.quote_requests_provider_suspended();

CREATE OR REPLACE FUNCTION private.quote_requests_account_closed()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM private.close_quote_requests_of(NEW.user_id, 'provider');
  PERFORM private.close_quote_requests_of(NEW.user_id, 'client');
  -- Lo que dice dónde vive y cómo es su jardín. Los ficheros los borra la limpieza de la baja.
  UPDATE public.quote_request_items SET input_payload = '{}'::jsonb
  WHERE request_id IN (SELECT id FROM public.quote_requests WHERE client_id = NEW.user_id);
  UPDATE public.quote_requests
  SET address = 'Dirección eliminada', area_label = NULL, client_latitude = NULL, client_longitude = NULL, distance_km = NULL,
      note = NULL, photos_deleted_at = COALESCE(photos_deleted_at, now()), updated_at = now()
  WHERE client_id = NEW.user_id;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.quote_requests_account_closed() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_quote_requests_account_closed ON public.account_storage_cleanup;
CREATE TRIGGER trg_quote_requests_account_closed AFTER INSERT OR UPDATE OF requested_at ON public.account_storage_cleanup
  FOR EACH ROW EXECUTE FUNCTION private.quote_requests_account_closed();

-- Igual que la anterior, con el bloque de servicios por presupuesto.
CREATE OR REPLACE FUNCTION public.get_rebook_payload(p_booking_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_caller  uuid := auth.uid();
  v_booking public.bookings;
  v_payload jsonb;
  v_services uuid[];
  v_quote_now boolean;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Se requiere sesion' USING ERRCODE = '28000';
  END IF;

  SELECT * INTO v_booking FROM public.bookings WHERE id = p_booking_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reserva no encontrada' USING ERRCODE = 'P0002';
  END IF;

  -- Solo el cliente de la reserva puede repetirla. Sin esto, conocer un id ajeno bastaria para
  -- leer la direccion y las caracteristicas del jardin de otra persona.
  IF v_booking.client_id IS DISTINCT FROM v_caller THEN
    RAISE EXCEPTION 'Solo puedes repetir tus propias reservas' USING ERRCODE = '42501';
  END IF;

  -- Servicios por presupuesto. Todos los de la reserva, en su orden: si alguno va AHORA por presupuesto, se
  -- pide otra vez con fotos nuevas. Y si la reserva salió de un presupuesto y el servicio ya ha vuelto a la
  -- normalidad, no hay medidas que arrastrar: solo la dirección y los servicios.
  SELECT array_agg(i.service_id ORDER BY i.position) INTO v_services FROM public.booking_items i WHERE i.booking_id = p_booking_id;
  v_services := COALESCE(v_services, ARRAY[v_booking.service_id]);
  v_quote_now := EXISTS (SELECT 1 FROM public.services s WHERE s.id = ANY (v_services) AND s.booking_mode = 'quote');
  IF v_quote_now OR EXISTS (SELECT 1 FROM public.quote_requests r WHERE r.booking_id = p_booking_id) THEN
    RETURN jsonb_build_object('partial', true, 'requiresQuote', v_quote_now, 'payload', jsonb_strip_nulls(jsonb_build_object(
      'address', v_booking.client_address,
      'serviceIds', to_jsonb(v_services),
      'addressCoordinates', CASE
        WHEN v_booking.client_latitude IS NULL OR v_booking.client_longitude IS NULL THEN NULL
        ELSE jsonb_build_object('lat', v_booking.client_latitude, 'lng', v_booking.client_longitude) END)));
  END IF;

  -- El presupuesto se alcanza por el intento de pago. Puede haber varios (reintentos), asi que
  -- se toma el mas reciente que llegara a tener presupuesto.
  SELECT q.input_payload
  INTO v_payload
  FROM public.booking_payment_attempts a
  JOIN public.booking_quotes q ON q.id = a.quote_id
  WHERE a.booking_id = p_booking_id
    AND q.input_payload IS NOT NULL
    AND q.input_payload <> '{}'::jsonb
  ORDER BY a.created_at DESC
  LIMIT 1;

  IF v_payload IS NULL THEN
    -- Reservas antiguas o creadas por otra via pueden no tener presupuesto asociado. Se
    -- devuelve lo minimo reconstruible desde la propia reserva en vez de fallar: el cliente
    -- repite con la direccion y el servicio, y completa el resto.
    v_payload := jsonb_strip_nulls(jsonb_build_object(
      'address', v_booking.client_address,
      'serviceIds', CASE WHEN v_booking.service_id IS NULL THEN NULL
                         ELSE jsonb_build_array(v_booking.service_id) END,
      'addressCoordinates', CASE
        WHEN v_booking.client_latitude IS NULL OR v_booking.client_longitude IS NULL THEN NULL
        ELSE jsonb_build_object('lat', v_booking.client_latitude, 'lng', v_booking.client_longitude)
      END
    ));
    RETURN jsonb_build_object('payload', v_payload, 'partial', true);
  END IF;

  RETURN jsonb_build_object('payload', v_payload, 'partial', false);
END;
$function$;
