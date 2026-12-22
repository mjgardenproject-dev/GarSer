-- Servicios por presupuesto (2026-12-22): plazos, recordatorios y borrado de fotos.
--
-- Lo llama el reloj de siempre (booking-lifecycle-tick, cada 15 minutos). Los plazos se cumplen aunque
-- el reloj se retrase: contestar y reservar ya miran la fecha (quote_request_effective_status).
--
--   · Profesional: recordatorio cuando quedan 4 h; a las 24 h la solicitud se cierra y se avisa a los dos.
--   · Cliente: recordatorio 24 h antes de que caduque el presupuesto; a los 7 días se cierra y se avisa a
--     los dos. Con un pago en marcha no se cierra.
--   · Fotos: se borran a los 30 días de cerrarse sin reserva, salvo que otra solicitud viva o una reserva
--     las use (al reenviar a otro profesional se comparten). Y las subidas que nunca se enviaron, a los 2 días.
--
-- Vuelta atrás: DROP FUNCTION public.process_due_quote_requests(integer), public.list_quote_photo_cleanup(integer);

ALTER TABLE public.quote_requests
  ADD COLUMN IF NOT EXISTS provider_reminded_at timestamptz,
  ADD COLUMN IF NOT EXISTS client_reminded_at timestamptz;

CREATE OR REPLACE FUNCTION public.process_due_quote_requests(p_limit integer DEFAULT 200)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_id uuid;
  r public.quote_requests%ROWTYPE;
  v_reminded integer := 0;
  v_expired integer := 0;
  v_client_reminded integer := 0;
  v_quote_expired integer := 0;
BEGIN
  FOR v_id IN
    SELECT id FROM public.quote_requests
    WHERE (status = 'sent' AND (respond_by <= now() OR (provider_reminded_at IS NULL AND respond_by <= now() + interval '4 hours')))
       OR (status = 'quoted' AND (valid_until <= now() OR (client_reminded_at IS NULL AND valid_until <= now() + interval '24 hours')))
    ORDER BY COALESCE(valid_until, respond_by)
    LIMIT GREATEST(COALESCE(p_limit, 200), 1)
  LOOP
    -- Una a una y saltando las que alguien está contestando o pagando ahora mismo.
    SELECT * INTO r FROM public.quote_requests WHERE id = v_id FOR UPDATE SKIP LOCKED;
    CONTINUE WHEN NOT FOUND;
    IF r.status = 'sent' AND r.respond_by <= now() THEN
      UPDATE public.quote_requests SET status = 'expired', closed_at = now(), updated_at = now() WHERE id = r.id;
      PERFORM private.notify_quote_request(r.id, 'quote_request_expired', r.client_id);
      PERFORM private.notify_quote_request(r.id, 'quote_request_missed', r.gardener_id);
      v_expired := v_expired + 1;
    ELSIF r.status = 'sent' AND r.provider_reminded_at IS NULL AND r.respond_by <= now() + interval '4 hours' THEN
      UPDATE public.quote_requests SET provider_reminded_at = now() WHERE id = r.id;
      PERFORM private.notify_quote_request(r.id, 'quote_request_reminder', r.gardener_id);
      v_reminded := v_reminded + 1;
    ELSIF r.status = 'quoted' AND r.valid_until <= now() THEN
      CONTINUE WHEN private.quote_request_has_live_payment(r.id);
      UPDATE public.quote_requests SET status = 'quote_expired', closed_at = now(), updated_at = now() WHERE id = r.id;
      PERFORM private.notify_quote_request(r.id, 'quote_request_quote_expired', r.client_id);
      PERFORM private.notify_quote_request(r.id, 'quote_request_not_booked', r.gardener_id);
      v_quote_expired := v_quote_expired + 1;
    ELSIF r.status = 'quoted' AND r.client_reminded_at IS NULL AND r.valid_until <= now() + interval '24 hours' THEN
      UPDATE public.quote_requests SET client_reminded_at = now() WHERE id = r.id;
      PERFORM private.notify_quote_request(r.id, 'quote_request_expiring', r.client_id);
      v_client_reminded := v_client_reminded + 1;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('providerReminders', v_reminded, 'expired', v_expired, 'clientReminders', v_client_reminded, 'quotesExpired', v_quote_expired);
END;
$$;
REVOKE ALL ON FUNCTION public.process_due_quote_requests(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_due_quote_requests(integer) TO service_role;

-- Una fila por foto que se puede borrar; `storage_path` nulo si la solicitud ya no tiene ninguna que borrar.
CREATE OR REPLACE FUNCTION public.list_quote_photo_cleanup(p_limit integer DEFAULT 200)
RETURNS TABLE (request_id uuid, storage_path text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, storage AS $$
  WITH closed AS (
    SELECT q.id FROM public.quote_requests q
    WHERE q.photos_deleted_at IS NULL AND q.closed_at < now() - interval '30 days'
      AND q.status IN ('rejected', 'expired', 'declined', 'quote_expired', 'withdrawn')
    ORDER BY q.closed_at LIMIT 50
  ),
  unused AS (
    SELECT c.id, p.storage_path FROM closed c JOIN public.quote_request_photos p ON p.request_id = c.id
    WHERE NOT EXISTS (
        SELECT 1 FROM public.quote_request_photos p2 JOIN public.quote_requests q2 ON q2.id = p2.request_id
        WHERE p2.storage_path = p.storage_path AND q2.photos_deleted_at IS NULL AND q2.id NOT IN (SELECT id FROM closed))
      AND NOT EXISTS (SELECT 1 FROM public.booking_media bm WHERE bm.storage_bucket = 'booking-photos' AND bm.storage_path = p.storage_path)
  ),
  never_sent AS (
    SELECT o.name FROM storage.objects o
    WHERE o.bucket_id = 'booking-photos' AND o.name LIKE 'drafts/%/requests/%'
      AND split_part(o.name, '/', 3) = 'requests' AND o.created_at < now() - interval '2 days'
      AND NOT EXISTS (SELECT 1 FROM public.quote_request_photos p WHERE p.storage_path = o.name)
      AND NOT EXISTS (SELECT 1 FROM public.booking_media bm WHERE bm.storage_bucket = 'booking-photos' AND bm.storage_path = o.name)
    ORDER BY o.created_at LIMIT GREATEST(COALESCE(p_limit, 200), 1)
  )
  SELECT c.id, u.storage_path FROM closed c LEFT JOIN unused u ON u.id = c.id
  UNION ALL SELECT NULL, name FROM never_sent;
$$;
REVOKE ALL ON FUNCTION public.list_quote_photo_cleanup(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_quote_photo_cleanup(integer) TO service_role;
