-- Las fotos del cliente llegan al profesional (2026-12-22).
--
-- La web no subía las fotos y nadie escribía en `booking_media`: el profesional no las veía nunca.
-- Ahora la web las deja en `drafts/<cliente>/quotes/<presupuesto>/…` antes de pagar y, al crearse la
-- reserva, las funciones de pago las pasan a `bookings/<cliente>/<reserva>/…` (ver
-- supabase/functions/_shared/bookingPhotoAttach.ts). Esta migración añade lo que falta alrededor:
--
--   1. `list_booking_photo_tasks`: lo que tiene que hacer el reloj (booking-lifecycle-tick):
--        attach   reserva creada con fotos aún en borradores (el paso al pagar falló o llegó tarde);
--        discard  borradores que ya no sirven (el presupuesto no acabó en reserva, o esta se cerró);
--        cleanup  reservas completadas que aún guardan fotos. Hasta ahora solo se borraban las que
--                 cerraba el reloj; las que confirma el cliente, no. Se espera a que pase el plazo
--                 para reclamar (14 días desde el servicio, el de `report_booking_incident`).
--   2. El cliente puede borrar sus propios borradores: si cambia las fotos antes de pagar, las que ha
--      quitado no se envían. Las de una reserva (`bookings/…`) no las puede borrar.
--
-- No toca `confirm_booking_payment_attempt`, `can_read_booking_photo` ni la baja de cuenta: las dos
-- rutas ya estaban contempladas ahí.
--
-- Vuelta atrás: DROP FUNCTION public.list_booking_photo_tasks(integer);
--               DROP POLICY booking_photos_delete_own_drafts ON storage.objects;

CREATE OR REPLACE FUNCTION public.list_booking_photo_tasks(p_limit integer DEFAULT 50)
RETURNS TABLE (task text, booking_id uuid, storage_path text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, storage
AS $$
  WITH drafts AS (
    SELECT o.name, o.created_at, q.id AS quote_id, q.expires_at, b.id AS booking_id, b.status AS booking_status
    FROM storage.objects o
    LEFT JOIN public.booking_quotes q
      ON q.id::text = split_part(o.name, '/', 4) AND q.client_id::text = split_part(o.name, '/', 2)
    LEFT JOIN public.bookings b ON b.id = q.booking_id
    WHERE o.bucket_id = 'booking-photos'
      AND split_part(o.name, '/', 1) = 'drafts'
      AND split_part(o.name, '/', 3) = 'quotes'
      -- Lo recién subido lo está tratando el pago: el reloj no se mete.
      AND o.created_at < now() - interval '2 minutes'
  ),
  attach AS (
    SELECT DISTINCT 'attach'::text AS task, d.booking_id, NULL::text AS storage_path
    FROM drafts d
    WHERE d.booking_status IN ('pending', 'confirmed', 'disputed')
    LIMIT GREATEST(COALESCE(p_limit, 50), 1)
  ),
  discard AS (
    SELECT 'discard'::text, NULL::uuid, d.name
    FROM drafts d
    WHERE (d.booking_id IS NOT NULL AND d.booking_status NOT IN ('pending', 'confirmed', 'disputed'))
       OR (d.booking_id IS NULL
           AND GREATEST(d.created_at, COALESCE(d.expires_at, d.created_at)) < now() - interval '1 day')
    ORDER BY d.created_at
    LIMIT GREATEST(COALESCE(p_limit, 50), 1)
  ),
  cleanup AS (
    SELECT 'cleanup'::text, b.id, NULL::text
    FROM public.bookings b
    WHERE b.status = 'completed'
      AND public.booking_service_end(b) < now() - interval '14 days'
      AND EXISTS (SELECT 1 FROM public.booking_media bm WHERE bm.booking_id = b.id AND bm.storage_path IS NOT NULL)
      AND NOT EXISTS (
        SELECT 1 FROM public.booking_incidents i WHERE i.booking_id = b.id AND i.status IN ('open', 'in_review'))
    LIMIT GREATEST(COALESCE(p_limit, 50), 1)
  )
  SELECT * FROM attach UNION ALL SELECT * FROM discard UNION ALL SELECT * FROM cleanup;
$$;
COMMENT ON FUNCTION public.list_booking_photo_tasks(integer) IS
  'Fotos de reservas pendientes de pasar a la reserva o de borrar. Solo la usa booking-lifecycle-tick.';
REVOKE ALL ON FUNCTION public.list_booking_photo_tasks(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_booking_photo_tasks(integer) TO service_role;

DROP POLICY IF EXISTS booking_photos_delete_own_drafts ON storage.objects;
CREATE POLICY booking_photos_delete_own_drafts ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'booking-photos' AND name LIKE 'drafts/' || auth.uid()::text || '/%');
