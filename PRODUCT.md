# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

La web se usa sobre todo en el móvil, muchas veces instalada en la pantalla de inicio.

## Users

- **Principal (panel de profesionales): el autónomo que trabaja solo.** Mira el móvil entre dos jardines, con una mano, al sol y con poco tiempo. Tiene poca soltura con el móvil: usa WhatsApp y poco más.
- **Profesional con equipo.** Usa el mismo panel con algún añadido: quién va a cada trabajo, horario de cada persona y reparto.
- **Empleado.** Solo ve sus trabajos y su horario (`/mi-trabajo`).
- **Cliente.** Pide un servicio de jardinería, ve el precio y reserva.
- **Administrador.** Aprueba profesionales y resuelve incidencias.

## Purpose

GarSer conecta a clientes con profesionales de jardinería. El cliente describe su jardín con fotos o a mano, ve un precio calculado con las tarifas del profesional y reserva un hueco real de su agenda.

Siete servicios: césped, setos, árboles, palmeras, plantas y arbustos, desbroce y fitosanitarios.

## Success

Objetivo principal del panel, confirmado por el dueño el 2026-12-27: **que un jardinero nuevo sepa usarlo solo, sin que nadie le ayude.** Cuando dos opciones compitan, gana la que se entiende sin explicación.

## Product rules to preserve

- El precio lo calcula el servidor con las tarifas del profesional; la pantalla nunca lo decide.
- Una solicitud caduca a las 24 horas si nadie la contesta.
- Cancelar un trabajo ya aceptado supone una valoración de 1 estrella y la devolución al cliente de los gastos de gestión que haya pagado. Se avisa antes.
- «He terminado» avisa al cliente; no cierra la reserva ni la cobra.
- El modo (solo o con equipo) lo decide el servidor según si hay empleados activos.
- Los enlaces de correos ya enviados siguen funcionando.

## Interface constraints

- Letra grande, botones con texto y pocas opciones a la vez. Un icono nunca va solo si su acción no es evidente.
- Cada cosa en un único sitio, con el mismo nombre en el menú, la pantalla y los correos.
- Español llano: «Hoy», «Agenda», «Mi negocio»; nada de «dashboard» ni «gestión de disponibilidad».
- Zonas de toque de 44 px como mínimo y contraste WCAG AA.
- El sistema visual vigente está en `docs/design-system.md`.
