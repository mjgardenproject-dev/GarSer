-- Corregir precio y horas AL LLEGAR (2026-12-26).
--
-- La web promete a las dos partes que, si al llegar el trabajo no es como se reservó, el profesional
-- propondrá otro precio. No era cierto: con la reserva confirmada,
-- prevent_confirm_when_price_change_pending rechazaba cualquier propuesta, y al profesional solo le
-- quedaba trabajar a mal precio o cancelar con 1 estrella.
--
--   · Con la reserva confirmada se puede proponer desde 30 min antes de la hora hasta el fin previsto,
--     con motivo obligatorio y respuesta en 60 min como mucho. También en palmeras.
--   · Aceptar cambia precio y duración; los gastos de gestión siguen congelados.
--   · Rechazar (o no contestar) deja la reserva como estaba. El profesional puede entonces marcharse
--     sin la penalización de 1 estrella, y al cliente se le devuelven los gastos de gestión.
--   · Antes de aceptar la solicitud no cambia nada: rechazar la propuesta sigue cancelándola.
--
-- Se puede ejecutar más de una vez.

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS price_change_on_site boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.bookings.price_change_on_site IS
  'La última propuesta de precio se hizo al llegar, con la reserva ya confirmada. La fija propose_booking_price_change.';

CREATE OR REPLACE FUNCTION public.booking_on_site_window_open(p_booking public.bookings)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  SELECT COALESCE(
    now() >= public.booking_service_start(p_booking) - interval '30 minutes'
    AND now() < public.booking_service_end(p_booking), false);
$function$;

REVOKE ALL ON FUNCTION public.booking_on_site_window_open(public.bookings) FROM PUBLIC, anon;

-- El candado es para CONFIRMAR con una propuesta sin responder. Antes saltaba en cualquier cambio de
-- una reserva que ya estaba confirmada.
CREATE OR REPLACE FUNCTION public.prevent_confirm_when_price_change_pending()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF COALESCE(NEW.price_change_status, 'none') <> 'pending_client_acceptance' THEN
    RETURN NEW;
  END IF;

  IF NEW.status = 'confirmed' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'confirmed') THEN
    IF NEW.proposed_price_expires_at IS NOT NULL AND NEW.proposed_price_expires_at <= now() THEN
      NEW.price_change_status := 'expired';
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'No se puede confirmar la reserva mientras exista un cambio de precio pendiente de aceptación del cliente.';
  END IF;

  -- La reserva se cierra (completada, cancelada, incidencia…) con una propuesta al llegar sin
  -- responder: la propuesta se retira con ella y ya no se puede aceptar.
  IF TG_OP = 'UPDATE' AND OLD.status = 'confirmed' AND NEW.status <> 'confirmed' THEN
    NEW.price_change_status := 'none';
    NEW.proposed_price_expires_at := NULL;
    NEW.proposed_duration_hours := NULL;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.propose_booking_price_change(p_booking_id uuid, p_proposed_total_price numeric, p_reason text DEFAULT NULL::text, p_operation_id uuid DEFAULT NULL::uuid, p_expires_in_minutes integer DEFAULT 1440, p_proposed_duration_hours integer DEFAULT NULL::integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_booking public.bookings%ROWTYPE;
  v_reason text;
  v_payload_signature text;
  v_should_execute boolean;
  v_response jsonb;
  v_expires_at timestamptz;
  v_ttl_minutes integer;
  v_service_name text;
  v_is_palm_service boolean := false;
  v_has_terminal_open_range boolean := false;
  v_on_site boolean := false;
BEGIN
  IF p_proposed_total_price IS NULL OR p_proposed_total_price <= 0 THEN
    RAISE EXCEPTION 'El nuevo precio debe ser mayor que 0.';
  END IF;

  -- D5: solo se mueve la hora de FIN. 1-12h es el mismo tope que ya usa el resto del
  -- ciclo de vida (create_broadcast_booking_requests) para duration_hours.
  IF p_proposed_duration_hours IS NOT NULL
     AND (p_proposed_duration_hours < 1 OR p_proposed_duration_hours > 12) THEN
    RAISE EXCEPTION 'La duración propuesta debe estar entre 1 y 12 horas.';
  END IF;

  v_ttl_minutes := GREATEST(1, LEAST(COALESCE(p_expires_in_minutes, 1440), 10080));
  v_reason := NULLIF(BTRIM(COALESCE(p_reason, '')), '');
  v_payload_signature := format('%s|%s|%s|%s', p_proposed_total_price, COALESCE(v_reason, ''), v_ttl_minutes, COALESCE(p_proposed_duration_hours::text, ''));
  v_should_execute := public.register_booking_operation_once(
    'propose_booking_price_change',
    p_booking_id,
    p_operation_id,
    v_payload_signature
  );

  IF NOT v_should_execute THEN
    SELECT response_payload INTO v_response
    FROM public.booking_rpc_idempotency
    WHERE actor_id = auth.uid()
      AND action = 'propose_booking_price_change'
      AND operation_id = p_operation_id;
    RETURN COALESCE(v_response, jsonb_build_object('status', 'idempotent_replayed'));
  END IF;

  PERFORM public.expire_pending_price_change(p_booking_id);

  SELECT * INTO v_booking
  FROM public.bookings
  WHERE id = p_booking_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reserva no encontrada.';
  END IF;

  -- F7: en un trabajo de equipo o de varios días solo se cambia el precio, no la duración.
  IF v_booking.labour_hours IS NOT NULL AND p_proposed_duration_hours IS NOT NULL
     AND p_proposed_duration_hours IS DISTINCT FROM v_booking.duration_hours THEN
    RAISE EXCEPTION 'Este trabajo es de varias personas o de varios días: puedes cambiar el precio, pero no la duración.';
  END IF;

  IF v_booking.gardener_id <> auth.uid() THEN
    RAISE EXCEPTION 'No autorizado para proponer cambio de precio.';
  END IF;

  -- Corrección AL LLEGAR: con la reserva ya aceptada solo se puede el día del trabajo, desde 30
  -- minutos antes de la hora hasta el fin previsto, y siempre con un motivo que lee el cliente.
  IF v_booking.status = 'confirmed' THEN
    v_on_site := true;
    IF v_booking.gardener_finished_at IS NOT NULL THEN
      RAISE EXCEPTION 'Ya has marcado este trabajo como terminado: el precio no se puede cambiar.' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT public.booking_on_site_window_open(v_booking) THEN
      RAISE EXCEPTION 'Con la reserva aceptada, el precio solo se puede corregir al llegar: desde 30 minutos antes de la hora hasta el fin previsto del trabajo.' USING ERRCODE = 'check_violation';
    END IF;
    IF v_reason IS NULL THEN
      RAISE EXCEPTION 'Explica al cliente qué es distinto de lo que reservó.' USING ERRCODE = 'check_violation';
    END IF;
    -- El cliente está esperando y el trabajo es ahora: la respuesta no puede tardar un día.
    v_ttl_minutes := LEAST(v_ttl_minutes, 60);
  ELSIF v_booking.status <> 'pending' THEN
    RAISE EXCEPTION 'Esta reserva ya no admite cambios de precio.' USING ERRCODE = 'check_violation';
  END IF;

  IF p_proposed_total_price = v_booking.total_price
     AND COALESCE(p_proposed_duration_hours, v_booking.duration_hours) = v_booking.duration_hours
     AND v_on_site THEN
    RAISE EXCEPTION 'Cambia el precio, la duración o las dos cosas.' USING ERRCODE = 'check_violation';
  END IF;

  IF COALESCE(v_booking.price_change_status, 'none') = 'pending_client_acceptance' THEN
    RAISE EXCEPTION 'Ya existe una propuesta de precio pendiente. Debe resolverse antes de crear otra.';
  END IF;

  SELECT s.name
  INTO v_service_name
  FROM public.services s
  WHERE s.id = v_booking.service_id;

  v_is_palm_service :=
    COALESCE(v_booking.pricing_context->>'service_type', '') = 'palm_pruning'
    OR COALESCE(v_service_name, '') ILIKE '%palmera%';

  -- En palmeras, antes de aceptar solo se corrige el último rango abierto. Al llegar, el profesional
  -- ya las ha visto: se puede en todas.
  IF v_is_palm_service AND NOT v_on_site THEN
    SELECT EXISTS (
      SELECT 1
      FROM jsonb_array_elements(COALESCE(v_booking.pricing_context->'palm_groups', '[]'::jsonb)) elem
      WHERE COALESCE((elem->>'is_terminal_open_range')::boolean, false) = true
        AND (elem->>'quantity') ~ '^[0-9]+(\.[0-9]+)?$'
        AND (elem->>'quantity')::numeric > 0
    ) INTO v_has_terminal_open_range;

    IF NOT v_has_terminal_open_range THEN
      RAISE EXCEPTION 'No se permite proponer cambio de precio en palmeras fuera del último rango abierto de la especie.';
    END IF;
  END IF;

  v_expires_at := now() + make_interval(mins => v_ttl_minutes);

  UPDATE public.bookings
  SET price_change_status = 'pending_client_acceptance',
      proposed_total_price = p_proposed_total_price,
      proposed_duration_hours = p_proposed_duration_hours,
      proposed_price_reason = v_reason,
      proposed_price_by = auth.uid(),
      proposed_price_at = now(),
      proposed_price_expires_at = v_expires_at,
      price_change_on_site = v_on_site,
      updated_at = now()
  WHERE id = p_booking_id;

  INSERT INTO public.chat_messages (booking_id, sender_id, message)
  VALUES (
    p_booking_id,
    auth.uid(),
    format(
      'Propuesta de nuevo precio del servicio: %s.%s%s%s',
      public.format_eur(p_proposed_total_price),
      CASE WHEN p_proposed_duration_hours IS NULL OR p_proposed_duration_hours = v_booking.duration_hours THEN ''
           ELSE format(' Nueva duración estimada: %s h (antes %s h).', p_proposed_duration_hours, v_booking.duration_hours)
      END,
      CASE WHEN v_reason IS NULL THEN '' ELSE ' Motivo: ' || v_reason || '.' END,
      -- Sin gastos de gestión (exención del lanzamiento) no hay nada «ya abonado» que mencionar.
      CASE WHEN COALESCE(v_booking.management_fee, 0) > 0 THEN ' Los gastos de gestión ya abonados no cambian.' ELSE '' END
    )
  );

  v_response := jsonb_build_object(
    'status', 'pending_client_acceptance',
    'booking_id', p_booking_id,
    'proposed_total_price', p_proposed_total_price,
    'proposed_duration_hours', p_proposed_duration_hours,
    'expires_at', v_expires_at,
    'on_site', v_on_site
  );
  PERFORM public.complete_booking_operation('propose_booking_price_change', p_operation_id, v_response);
  RETURN v_response;
END;
$function$;

CREATE OR REPLACE FUNCTION public.respond_booking_price_change(p_booking_id uuid, p_accept boolean, p_operation_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_booking public.bookings%ROWTYPE;
  v_proposed numeric;
  v_final_duration integer;
  v_payload_signature text;
  v_should_execute boolean;
  v_response jsonb;
  v_sibling_id uuid;
  v_duration_note text;
  v_on_site boolean;
BEGIN
  v_payload_signature := format('%s', p_accept);
  v_should_execute := public.register_booking_operation_once(
    'respond_booking_price_change',
    p_booking_id,
    p_operation_id,
    v_payload_signature
  );

  IF NOT v_should_execute THEN
    SELECT response_payload INTO v_response
    FROM public.booking_rpc_idempotency
    WHERE actor_id = auth.uid()
      AND action = 'respond_booking_price_change'
      AND operation_id = p_operation_id;
    RETURN COALESCE(v_response, jsonb_build_object('status', 'idempotent_replayed'));
  END IF;

  PERFORM public.expire_pending_price_change(p_booking_id);

  SELECT * INTO v_booking
  FROM public.bookings
  WHERE id = p_booking_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reserva no encontrada.';
  END IF;

  IF v_booking.client_id <> auth.uid() THEN
    RAISE EXCEPTION 'No autorizado para responder cambio de precio.';
  END IF;

  IF COALESCE(v_booking.price_change_status, 'none') <> 'pending_client_acceptance' THEN
    RAISE EXCEPTION 'No hay propuesta de precio pendiente.';
  END IF;

  IF v_booking.status NOT IN ('pending', 'confirmed') THEN
    RAISE EXCEPTION 'Esta reserva ya no admite cambios de precio.' USING ERRCODE = 'check_violation';
  END IF;
  -- Al llegar: la reserva ya estaba confirmada, así que aceptar solo cambia sus condiciones y
  -- rechazar NO la cancela.
  v_on_site := v_booking.status = 'confirmed';

  v_proposed := COALESCE(v_booking.proposed_total_price, 0);
  IF p_accept AND v_proposed <= 0 THEN
    RAISE EXCEPTION 'La propuesta no contiene un precio válido.';
  END IF;

  IF p_accept THEN
    v_final_duration := COALESCE(v_booking.proposed_duration_hours, v_booking.duration_hours);

    -- Redimensiona la agenda al rango [inicio, inicio + duración final) ANTES de tocar la
    -- fila: si alargar no cabe, esto lanza y toda la transacción se deshace (la propuesta
    -- sigue pendiente, no queda nada a medias). Cuando no se propuso cambio de duración,
    -- v_final_duration = la que ya tenía → no-op de agenda, y de paso deja
    -- booking_blocks/availability_blocks coherentes con availability en TODAS las
    -- aceptaciones (antes solo se tocaba `availability`).
    PERFORM public.resize_booking_schedule(p_booking_id, v_final_duration);

    -- Solo cambia el precio del servicio (y, si se propuso, la duración). management_fee es
    -- inmutable (trigger trg_bookings_management_fee_guard): la comision ya cobrada no se
    -- recalcula ni se recobra.
    UPDATE public.bookings
    SET total_price = v_proposed,
        duration_hours = v_final_duration,
        price_change_status = 'accepted',
        status = 'confirmed',
        proposed_price_expires_at = NULL,
        proposed_duration_hours = NULL,
        updated_at = now()
    WHERE id = p_booking_id;

    -- Cancela las reservas hermanas pendientes (mismo hueco) y LIBERA su agenda, igual que
    -- hace `respond_booking_request` accept.
    FOR v_sibling_id IN
      SELECT id FROM public.bookings
      WHERE client_id = v_booking.client_id
        AND service_id = v_booking.service_id
        AND date = v_booking.date
        AND start_time = v_booking.start_time
        AND id <> p_booking_id
        AND status = 'pending'
        AND NOT v_on_site
    LOOP
      PERFORM public.release_booking_schedule(v_sibling_id);
      UPDATE public.bookings SET status = 'cancelled', updated_at = now() WHERE id = v_sibling_id;
    END LOOP;

    v_duration_note := CASE
      WHEN v_final_duration IS DISTINCT FROM v_booking.duration_hours
      THEN format(' La duración del servicio pasa a %s h.', v_final_duration)
      ELSE ''
    END;

    INSERT INTO public.chat_messages (booking_id, sender_id, message)
    VALUES (
      p_booking_id,
      auth.uid(),
      format(
        'Nuevo precio del servicio aceptado: %s.%s' || CASE WHEN v_on_site THEN '' ELSE ' Reserva confirmada.' END || '%s',
        public.format_eur(v_proposed),
        v_duration_note,
        -- Sin gastos de gestión (exención del lanzamiento) no hay nada «ya abonado» que mencionar.
        CASE WHEN COALESCE(v_booking.management_fee, 0) > 0 THEN ' Los gastos de gestión ya abonados no cambian.' ELSE '' END
      )
    );

    v_response := jsonb_build_object(
      'status', 'accepted',
      'booking_id', p_booking_id,
      'final_total_price', v_proposed,
      'final_duration_hours', v_final_duration
    );
  ELSIF v_on_site THEN
    -- La reserva sigue en pie con sus condiciones. El profesional decide si hace el trabajo así o si
    -- se marcha (cancel_booking, sin penalización y con devolución al cliente). La agenda vuelve a su
    -- duración sola: trg_booking_price_change_schedule.
    UPDATE public.bookings
    SET price_change_status = 'rejected',
        proposed_price_expires_at = NULL,
        proposed_duration_hours = NULL,
        updated_at = now()
    WHERE id = p_booking_id;

    INSERT INTO public.chat_messages (booking_id, sender_id, message)
    VALUES (
      p_booking_id,
      auth.uid(),
      format('No acepto el cambio. La reserva sigue con el precio inicial: %s.', public.format_eur(v_booking.total_price))
    );

    v_response := jsonb_build_object(
      'status', 'rejected',
      'booking_id', p_booking_id,
      'on_site', true
    );
  ELSE
    UPDATE public.bookings
    SET price_change_status = 'rejected',
        status = 'cancelled',
        proposed_price_expires_at = NULL,
        proposed_duration_hours = NULL,
        updated_at = now()
    WHERE id = p_booking_id;

    -- Rechazar cancela la reserva → hay que liberar el hueco (antes se quedaba ocupado para
    -- siempre). Mismo gesto que `cancel_booking` y `respond_booking_request` reject.
    PERFORM public.release_booking_schedule(p_booking_id);

    INSERT INTO public.chat_messages (booking_id, sender_id, message)
    VALUES (
      p_booking_id,
      auth.uid(),
      'Propuesta de nuevo precio rechazada. La reserva queda cancelada y no se cobran los gastos de gestión.'
    );

    v_response := jsonb_build_object(
      'status', 'rejected',
      'booking_id', p_booking_id
    );
  END IF;

  PERFORM public.complete_booking_operation('respond_booking_price_change', p_operation_id, v_response);
  RETURN v_response;
END;
$function$;

CREATE OR REPLACE FUNCTION public.cancel_booking(p_booking_id uuid, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_booking public.bookings%ROWTYPE;
  v_actor text;
  v_money_action text;
  v_penalty boolean := false;
  v_refundable boolean := false;
  v_no_agreement boolean := false;
BEGIN
  PERFORM public.expire_pending_price_change(p_booking_id);

  SELECT * INTO v_booking FROM public.bookings WHERE id = p_booking_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reserva no encontrada' USING ERRCODE = 'no_data_found';
  END IF;

  IF auth.uid() = v_booking.client_id THEN
    v_actor := 'client';
  ELSIF auth.uid() = v_booking.gardener_id THEN
    v_actor := 'gardener';
  ELSE
    RAISE EXCEPTION 'No participas en esta reserva' USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Idempotencia: si ya está cancelada, se devuelve el mismo resultado sin volver a mover dinero.
  IF v_booking.status = 'cancelled' THEN
    RETURN jsonb_build_object(
      'bookingId', v_booking.id,
      'status', 'cancelled',
      'actor', v_booking.cancellation_actor,
      'money_action', 'none',
      'idempotent', true
    );
  END IF;

  IF v_booking.status NOT IN ('pending', 'confirmed') THEN
    RAISE EXCEPTION 'Esta reserva ya no se puede cancelar (estado: %)', v_booking.status
      USING ERRCODE = 'check_violation';
  END IF;

  -- POLÍTICA ECONÓMICA (§8C-D3): manda de quién es la causa, no el estado.
  IF v_actor = 'gardener' THEN
    IF v_booking.status = 'confirmed' THEN
      -- Ya había aceptado (y por tanto el cobro ya se capturó): se devuelve al cliente
      -- y el jardinero se lleva la penalización.
      -- Excepción: al llegar propuso corregir el precio y el cliente no lo aceptó (o no contestó).
      -- Se marcha sin penalización; al cliente se le devuelve igual.
      v_no_agreement := v_booking.price_change_on_site
        AND COALESCE(v_booking.price_change_status, 'none') IN ('rejected', 'expired')
        AND now() >= public.booking_service_start(v_booking) - interval '30 minutes';
      IF NOT v_no_agreement AND v_booking.price_change_on_site
         AND v_booking.price_change_status = 'pending_client_acceptance' THEN
        RAISE EXCEPTION 'Espera a que el cliente responda a tu propuesta o a que caduque: si no la acepta, podrás irte sin penalización.'
          USING ERRCODE = 'check_violation';
      END IF;
      v_money_action := 'refund';
      v_penalty := NOT v_no_agreement;
    ELSE
      -- Aún no había aceptado: es un rechazo, se libera sin cobrar y sin sanción.
      v_money_action := 'release';
    END IF;
  ELSE
    -- Desiste el cliente. La tarifa de gestión se devuelve ÍNTEGRA si cancela con 24 h o más
    -- de antelación respecto al inicio del servicio; con menos de 24 h la pierde.
    -- `booking_service_start` devuelve el instante real de inicio (hora peninsular).
    v_refundable := public.booking_service_start(v_booking) IS NOT NULL
                    AND public.booking_service_start(v_booking) - now() >= interval '24 hours';

    IF v_refundable THEN
      -- Devolución íntegra: si sólo estaba autorizado (reserva 'pending') se libera la
      -- autorización; si ya se había capturado ('confirmed') se reembolsa.
      v_money_action := CASE WHEN v_booking.status = 'pending' THEN 'release' ELSE 'refund' END;
    ELSE
      -- Menos de 24 h: pierde la tarifa (comportamiento histórico).
      v_money_action := CASE WHEN v_booking.status = 'pending' THEN 'capture' ELSE 'none' END;
    END IF;
  END IF;

  UPDATE public.bookings
  SET status = 'cancelled',
      cancelled_at = now(),
      cancellation_actor = v_actor,
      cancelled_by = auth.uid(),
      cancellation_reason = COALESCE(NULLIF(TRIM(COALESCE(p_reason, '')), ''),
        CASE WHEN v_no_agreement THEN 'No hubo acuerdo en el precio al ver el trabajo' END),
      updated_at = now()
  WHERE id = p_booking_id;

  -- Libera el hueco de agenda para que otro cliente pueda reservarlo.
  PERFORM public.release_booking_schedule(p_booking_id);

  -- Penalización automática de 1★ (§8C-D4). Marcada como del sistema: nadie recibió el
  -- servicio, así que no puede presentarse como la opinión de un cliente.
  IF v_penalty THEN
    INSERT INTO public.reviews (booking_id, client_id, gardener_id, rating, comment, is_system_penalty, system_reason)
    VALUES (
      p_booking_id, NULL, v_booking.gardener_id, 1,
      'Servicio no completado',
      true,
      'gardener_cancelled_after_accepting'
    )
    ON CONFLICT DO NOTHING;
  END IF;

  RETURN jsonb_build_object(
    'bookingId', v_booking.id,
    'status', 'cancelled',
    'actor', v_actor,
    'money_action', v_money_action,
    'penalty_applied', v_penalty,
    'no_agreement', v_no_agreement,
    'refundable_window', v_refundable,
    'idempotent', false
  );
END;
$function$;
