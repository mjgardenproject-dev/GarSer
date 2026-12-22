-- Servicios por presupuesto · fase 2: qué cuenta como «listo» para el profesional en este modo.
--
--   · quote_config_is_ready(tarifa, opciones): la única definición de «ya tiene su precio por hora»
--     (y su % de restos, si el servicio los pregunta). La usan el estado de la cuenta y el catálogo.
--   · provider_setup_status: copia de la vigente (20261020120000 y posteriores) con el modo presupuesto:
--     sin precio por hora, o sin carnet cuando siempre hace falta (D5), el servicio no se ofrece.
--   · public_gardener_directory: copia de 20261118120000; no lista un servicio por presupuesto a quien
--     aún no ha puesto su precio por hora (D6).

CREATE OR REPLACE FUNCTION public.quote_config_is_ready(p_config jsonb, p_options jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT p_config IS NOT NULL AND public.quote_config_is_valid(p_config) IS TRUE
     AND (NOT COALESCE((p_options ->> 'waste_removal')::boolean, false) OR p_config ? 'waste_percent');
$$;

CREATE OR REPLACE FUNCTION public.provider_setup_status(p_provider uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_gp public.gardener_profiles%ROWTYPE;
  v_company public.companies%ROWTYPE;
  v_is_company boolean;
  -- La misma ventana que «Profesionales»: hoy y los 13 días siguientes, en hora de Madrid.
  v_today date := (now() AT TIME ZONE 'Europe/Madrid')::date;
  v_end date := (now() AT TIME ZONE 'Europe/Madrid')::date + 13;
  v_notice integer;
  v_not_before timestamptz;
  v_has_coordinates boolean;
  v_suspended boolean;
  v_license_active boolean;
  v_services jsonb;
  v_team jsonb;
BEGIN
  SELECT * INTO v_gp FROM public.gardener_profiles WHERE user_id = p_provider;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  v_is_company := v_gp.provider_kind = 'company';
  IF v_is_company THEN
    SELECT * INTO v_company FROM public.companies WHERE provider_user_id = p_provider;
  END IF;

  -- La antelación mínima es del proveedor y vale para todo su equipo (como en booking-authority).
  SELECT GREATEST(COALESCE(s.min_notice_hours, 0), 0) INTO v_notice
  FROM public.recurring_availability_settings s WHERE s.gardener_id = p_provider;
  v_not_before := now() + make_interval(hours => COALESCE(v_notice, 0));

  v_has_coordinates := v_gp.operational_latitude IS NOT NULL
    AND v_gp.operational_longitude IS NOT NULL
    AND NOT (v_gp.operational_latitude = 0 AND v_gp.operational_longitude = 0);
  v_suspended := v_gp.suspended_at IS NOT NULL
    OR (v_is_company AND v_company.id IS NOT NULL AND v_company.status <> 'active');
  -- Autónomo: la misma regla que isPhytosanitaryLicenseActive (src/shared/bookingEligibilityCore.ts).
  v_license_active := COALESCE(v_gp.license_verification_status = 'approved' AND v_gp.license_expires_at > now(), false);

  SELECT COALESCE(jsonb_agg(row_data ORDER BY row_data ->> 'name'), '[]'::jsonb) INTO v_services
  FROM (
    SELECT jsonb_build_object(
      'id', s.id,
      'name', s.name,
      'service_active', COALESCE(s.is_active, true),
      'needs_license', c.needs_license,
      -- Servicios por presupuesto: qué le falta para que le lleguen solicitudes.
      'quote_mode', m.quote_mode,
      'quote_rate_missing', m.rate_missing,
      'license_always', m.quote_mode AND m.needs_license_always,
      'workers', c.workers,
      'workers_with_hours', c.workers_with_hours,
      'licensed_workers_with_hours', c.licensed_workers_with_hours,
      'visible', NOT v_suspended AND v_has_coordinates AND COALESCE(s.is_active, true) AND NOT m.rate_missing
        AND CASE WHEN m.quote_mode AND m.needs_license_always THEN c.licensed_workers_with_hours > 0 ELSE c.workers_with_hours > 0 END,
      'visible_chemical', NOT v_suspended AND v_has_coordinates AND COALESCE(s.is_active, true) AND NOT m.rate_missing AND c.licensed_workers_with_hours > 0
    ) AS row_data
    FROM public.gardener_service_prices p
    JOIN public.services s ON s.id = p.service_id
    CROSS JOIN LATERAL (
      SELECT s.booking_mode = 'quote' AS quote_mode,
             s.booking_mode = 'quote' AND NOT public.quote_config_is_ready(p.quote_config, s.quote_options) AS rate_missing,
             COALESCE((s.quote_options ->> 'requires_license')::boolean, false) AS needs_license_always
    ) m
    CROSS JOIN LATERAL (
      SELECT
        (SELECT count(*)::integer FROM public.provider_workers_all(p_provider, ARRAY[s.id], false)) AS workers,
        (SELECT count(DISTINCT fh.worker_id)::integer
           FROM public.provider_free_hours(ARRAY[p_provider], s.id, v_today, v_end, false) fh
          WHERE ((fh.date + make_time(fh.hour, 0, 0)) AT TIME ZONE 'Europe/Madrid') >= v_not_before) AS with_hours,
        -- Empresa: el carnet es de cada persona (provider_workers_all ya filtra con él).
        CASE WHEN v_is_company THEN
          (SELECT count(DISTINCT fh.worker_id)::integer
             FROM public.provider_free_hours(ARRAY[p_provider], s.id, v_today, v_end, true) fh
            WHERE ((fh.date + make_time(fh.hour, 0, 0)) AT TIME ZONE 'Europe/Madrid') >= v_not_before)
        END AS company_licensed
    ) w
    CROSS JOIN LATERAL (
      SELECT
        (s.name = 'Servicios fitosanitarios'
          OR (NOT m.quote_mode AND s.name = 'Desbroce de malas hierbas'
              AND COALESCE(public.safe_numeric(p.additional_config ->> 'precio_herbicida_m2'), 0) > 0)) AS needs_license,
        w.workers,
        w.with_hours AS workers_with_hours,
        CASE
          WHEN v_is_company THEN COALESCE(w.company_licensed, 0)
          WHEN v_license_active THEN w.with_hours
          ELSE 0
        END AS licensed_workers_with_hours
    ) c
    WHERE p.gardener_id = p_provider AND p.active = true
  ) services_rows;

  IF v_is_company AND v_company.id IS NOT NULL THEN
    SELECT jsonb_build_object(
      'company_status', v_company.status,
      'owner_works', COALESCE((
        SELECT m.counts_as_labour FROM public.company_members m
        WHERE m.company_id = v_company.id AND m.role = 'owner' AND m.status = 'active'
        LIMIT 1
      ), false),
      'employees', (
        SELECT count(*)::integer FROM public.company_members m
        WHERE m.company_id = v_company.id AND m.role <> 'owner' AND m.status = 'active'
      ),
      'pending_invitations', (
        SELECT count(*)::integer FROM public.company_invitations i
        WHERE i.company_id = v_company.id AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
      ),
      -- Solo quien cuenta como mano de obra (el dueño si «también trabaja» y los empleados activos).
      'members', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'member_id', m.id,
          'user_id', m.user_id,
          'role', m.role,
          'name', COALESCE(NULLIF(BTRIM(pr.full_name), ''), u.email),
          'service_ids', COALESCE((
            SELECT jsonb_agg(cms.service_id) FROM public.company_member_services cms WHERE cms.member_id = m.id
          ), '[]'::jsonb),
          'has_recurring_schedule', EXISTS (SELECT 1 FROM public.recurring_schedules rs WHERE rs.gardener_id = m.user_id),
          'free_hours_14d', public.worker_free_hours_count(m.user_id, v_today, v_end, v_not_before),
          'license_status', public.latest_phyto_license_status(m.user_id),
          'has_valid_license', public.has_valid_phyto_license(m.user_id)
        ) ORDER BY (m.role = 'owner') DESC, m.joined_at)
        FROM public.company_members m
        JOIN auth.users u ON u.id = m.user_id
        LEFT JOIN public.profiles pr ON pr.user_id = m.user_id
        WHERE m.company_id = v_company.id AND m.status = 'active' AND m.counts_as_labour
      ), '[]'::jsonb)
    ) INTO v_team;
  END IF;

  RETURN jsonb_build_object(
    'provider_id', p_provider,
    'provider_kind', v_gp.provider_kind,
    'suspended', v_suspended,
    'window_days', 14,
    'profile', jsonb_build_object(
      'full_name', v_gp.full_name,
      'address', NULLIF(BTRIM(COALESCE(v_gp.address, '')), ''),
      'max_distance', v_gp.max_distance,
      'has_coordinates', v_has_coordinates,
      'has_description', length(BTRIM(COALESCE(v_gp.description, ''))) > 0,
      'has_photo', length(BTRIM(COALESCE(v_gp.avatar_url, ''))) > 0
    ),
    'services', v_services,
    -- El horario del propio proveedor (autónomo; en empresa, el del dueño si trabaja).
    'schedule', jsonb_build_object(
      'has_recurring', EXISTS (SELECT 1 FROM public.recurring_schedules r WHERE r.gardener_id = p_provider),
      'free_hours_14d', public.worker_free_hours_count(p_provider, v_today, v_end, v_not_before)
    ),
    'license', jsonb_build_object(
      'status', public.latest_phyto_license_status(p_provider),
      'active', v_license_active
    ),
    'team', v_team,
    'push_enabled', EXISTS (SELECT 1 FROM public.push_subscriptions ps WHERE ps.user_id = p_provider),
    'fee_waiver_enabled', public.own_clients_fee_waiver_enabled()
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.provider_setup_status(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.provider_setup_status(uuid) TO service_role;

CREATE OR REPLACE VIEW public.public_gardener_directory AS
 SELECT user_id,
    full_name,
    avatar_url,
    rating,
    rating_average,
    rating_count,
    total_reviews,
    ARRAY( SELECT x.service_id
           FROM unnest(
                CASE
                    WHEN gp.provider_kind = 'company'::text THEN ARRAY( SELECT s.service_id
                       FROM unnest(gp.services) s(service_id)
                      WHERE (EXISTS ( SELECT 1
                               FROM companies c
                                 JOIN company_members m ON m.company_id = c.id AND m.status = 'active'::text AND m.counts_as_labour
                                 JOIN company_member_services cms ON cms.member_id = m.id
                              WHERE c.provider_user_id = gp.user_id AND cms.service_id::text = s.service_id)))
                    ELSE gp.services
                END) x(service_id)
          WHERE x.service_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'::text OR (EXISTS ( SELECT 1
                   FROM services sv
                  WHERE sv.id::text = x.service_id AND sv.is_active IS TRUE
                 AND (sv.booking_mode <> 'quote' OR EXISTS (
                   SELECT 1 FROM public.gardener_service_prices gsp
                   WHERE gsp.gardener_id = gp.user_id AND gsp.service_id = sv.id AND gsp.active
                     AND public.quote_config_is_ready(gsp.quote_config, sv.quote_options)))))) AS services,
    max_distance,
    description,
    is_available,
    has_phytosanitary_license,
    provider_kind
   FROM gardener_profiles gp;
