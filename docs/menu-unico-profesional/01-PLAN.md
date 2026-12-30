# Menú único para profesionales: plan de implementación

Fecha: 2026-12-26 · Estado: **fases 0, 1 y 2 aprobadas (2026-12-27)**; después se para a recoger opiniones · Bocetos: https://claude.ai/artifact/QTFac8pDpYxVvurMDhSJ6e

## 1. Qué queremos conseguir

Un jardinero abre GarSer entre dos trabajos, con una mano y poco tiempo. Tiene que ver qué le toca hoy y qué debe contestar sin buscar.

- Un solo menú abajo, igual para autónomo y para equipo: **Hoy · Agenda · Chat · Mi negocio**.
- Lo diario en las tres primeras. Lo que se configura una vez, en «Mi negocio».
- Cada cosa en un único sitio.

**No cambia:** cálculo de precios y horas, comisiones, pagos, reglas de aceptar o cancelar, correos, área de cliente, administración, cuenta de empleado (`/mi-trabajo`) y cuestionario «Activa tu cuenta».

## 2. Lo que se ha comprobado en el código

| Hallazgo | Consecuencia |
|---|---|
| «Cancelar reserva» del profesional **solo** está en la lista del panel (`GardenerDashboard`), no en «Mis Reservas» | Se mueve a «Trabajo» **antes** de quitar esa lista |
| Correos y avisos del móvil llevan a `/dashboard`, `/empresa`, `/bookings` y sus `?tab=` | Esas direcciones se conservan y abren la pantalla equivalente |
| El plazo de una solicitud son 24 h desde que llega; la pantalla no lo enseña | «Contesta antes de las…» se calcula de `created_at`, sin tocar el servidor |
| Los presupuestos también caducan a las 24 h | Salen en «Por contestar» junto a las reservas |
| El panel guarda la última sección abierta | Se elimina: «Hoy» abre siempre «Hoy» |
| La agenda por persona, el horario, los precios y el chat ya existen | Se reutilizan; no se reescribe su lógica |
| La corrección de precio al llegar (PR 89) está en `main`, pero no en la rama abierta | Se parte de `main` actualizado; el botón debe seguir en «Trabajo» |
| Hay un cambio a medias sin guardar en el panel de equipo (rama `fix/agenda-antes-que-guia`) | Se cierra en la fase 0: toca los mismos archivos |

No se prevé **ninguna migración ni despliegue de funciones**. Si alguna fase lo necesitara, se para y se consulta.

Punto de partida: 3.378 pruebas pasan; el control de tipos ya da 126 errores antiguos, que no deben aumentar.

## 3. Direcciones

| Pantalla | Autónomo | Equipo |
|---|---|---|
| Hoy | `/dashboard` | `/empresa` |
| Agenda | `/bookings` | `/bookings` |
| Chat | `/chat` | `/chat` |
| Mi negocio (nueva) | `/mi-negocio` | `/mi-negocio` |
| Trabajo (nueva) | `/trabajos/:id` | `/trabajos/:id` |
| Solicitud (nueva) | `/solicitudes/:id` | `/solicitudes/:id` |

| Enlace antiguo | Abre |
|---|---|
| `/dashboard?tab=requests`, `/empresa/solicitudes` | Lista de solicitudes y presupuestos |
| `/dashboard?tab=services`, `/empresa/configuracion?tab=services` | Servicios y precios |
| `/dashboard?tab=personal` y `?tab=coverage` | Perfil / Zona de trabajo |
| `/empresa?tab=team` | Equipo |
| `/empresa?tab=company` | Perfil y carnet |

## 4. Fases

Cada fase es un PR. La app queda completa y usable tras cada uno; ninguno deja una función sin sitio.

### Fase 0 · Preparar
- Cerrar el cambio a medias de `fix/agenda-antes-que-guia` y partir de `main`.
- `PRODUCT.md`: quién usa GarSer, para qué y qué no se toca (2 o 3 preguntas cortas al usuario).
- Enseñar los bocetos a 3 o 5 jardineros. Recomendado; no bloquea la fase 1.

### Fase 1 · Pantallas «Solicitud» y «Trabajo»
Va primero porque salva «Cancelar reserva» y no cambia el menú.
- **Solicitud:** sacar de `BookingRequestsManager` cada solicitud a su pantalla: fotos, detalles, plazo, aceptar, rechazar con confirmación, proponer precio o duración, recalcular medidas y, en equipo, quién va.
- **Trabajo:** sacar de `GardenerBookings`: cómo llegar, llamar, chat, «He terminado», corregir precio al llegar, incidencias, plan de mantenimiento y, en equipo, reparto y cambio de fecha. Añadir **Cancelar reserva** con su aviso actual.
- **Hecho cuando:** todo lo que se hacía desde las tarjetas antiguas se hace desde aquí, con las mismas llamadas al servidor.

### Fase 2 · Menú, «Hoy» y «Mi negocio»

> **Hecha (2026-12-27), pendiente de fusionar.** Direcciones nuevas y antiguas en `src/utils/providerPaths.ts` (una prueba por enlace); pantallas en `src/pages/profesional/`. Pruebas en garser.es: sección 63. Sin tocar: algunos correos dicen aún «Mi perfil → Servicios» o «Mis reservas» en su texto (el botón sí abre la pantalla correcta); cambiarlos exige desplegar funciones.
El cambio visible. Va junto: el menú sin sus pantallas dejaría cosas sin sitio.
- **Menú:** 4 pestañas en `BottomNav`; las mismas arriba en ordenador (`Navbar`). Aviso con número en «Hoy» y «Chat». Cliente y empleado conservan el suyo.
- **Hoy:** incidencias → un solo aviso de configuración → por contestar → trabajos de hoy → próximo. Estados: sin trabajos, cuenta sin terminar, en revisión, suspendida, cargando y error.
- **Mi negocio:** lista única que abre las pantallas actuales: servicios y precios, zona, equipo, reparto (solo equipo), reseñas, conseguir clientes, perfil y carnet, cuenta y avisos, ayuda.
- Quitar los 6 botones, la lista de reservas del panel, las pestañas de empresa y el recuerdo de la última sección. Cerrar sesión pasa a «Cuenta y avisos».
- Conectar los enlaces antiguos del punto 3, con una prueba por cada uno.
- **Hecho cuando:** cada función antigua se alcanza en 3 toques o menos y todos los enlaces abren su sitio.

### Fase 3 · Agenda

> **Hecha (2026-12-27), pendiente de fusionar.** Se hizo antes de recoger opiniones de profesionales: si piden cambios, van en la fase 5. Pruebas en garser.es: sección 64. El bloqueo rápido es solo de las horas propias; el horario de cada empleado se cambia en «Horarios», porque guardarlo le manda un correo.
- **Por día:** semana arriba y trabajos del día. En equipo, filtro por persona sobre la agenda actual; la vista de horas por persona se conserva.
- **Todas:** próximos y pasados, con los presupuestos y planes que hoy están en «Mis Reservas».
- **Bloquear un hueco** con deshacer, usando el guardado actual del horario. «Mi horario» abre la pantalla completa.
- **Hecho cuando:** bloquear quita ese hueco al cliente y nunca toca horas con reserva.

### Fase 4 · Servicios, precios y ajustes de equipo

> **Hecha (2026-12-29), pendiente de fusionar.** Lo que guarda cada configurador, casilla a casilla, se fijó antes de tocar nada en `src/components/gardener/__tests__/configurators.payload.test.tsx`. Un recargo vacío sigue sin poder guardarse (0 explícito): el apartado se abre solo y lo dice. Pruebas en garser.es: sección 65.
- Lista de los 7 servicios con su precio; tocar uno abre solo ese.
- En los 7 configuradores, lo básico a la vista y los recargos plegados en «Recargos (opcional)», con cuántos hay activos. Cambia el orden, no los campos ni el guardado.
- Reparto: elección principal a la vista y el resto en «Más ajustes».
- **Hecho cuando:** guardar sin tocar nada deja exactamente los mismos datos en los 7 servicios.

### Fase 5 · Repaso y limpieza

> **Hecha (2026-12-29), pendiente de fusionar.** El usuario eligió con boceto: horario con un día por línea (`WeekHours.tsx`, sobre el modelo de tramos de `src/activation/scheduleModel.ts`; la cuadrícula queda para «Cambiar solo una semana») y «Conseguir clientes» con el enlace arriba y el resto plegado. «Atrás»: `src/hooks/useBackGuard.ts`. Pruebas en garser.es: sección 66.
>
> Queda: algún correo nombra aún el menú antiguo (`bookingEmailCopy.ts` dice «Mis reservas» al profesional; `quoteRequests.ts` dice «Mi perfil → Servicios», que la web ya traduce). Cambiarlo exige desplegar funciones: hacerlo con el próximo despliegue. No se ha pasado por el simulador de iPhone.
- Horario (103 controles hoy) y «Conseguir clientes» (más de 5 pantallas de alto): simplificar con boceto previo.
- Textos, ayuda, cuestionario y correos que nombren botones que ya no existen («Panel», «Mi Perfil»).
- El botón «atrás» del móvil, con un servicio abierto, sale de la pantalla y pierde lo escrito: que cierre solo el servicio. En palmeras, las explicaciones de cada estado solo salen al pasar el ratón.
- El antiguo acordeón de `ProfileSettings` (`expandedServiceId`, `UnsavedChangesModal`) ya no pinta nada: quitarlo.
- Borrar el código sustituido. Pasar Impeccable (`critique`, `audit`, `polish`) con la app abierta y la sesión iniciada.

## 5. Comprobaciones de cada fase

1. Pruebas automáticas y control de tipos: nada nuevo en rojo, más pruebas de lo añadido.
2. En vivo a 375 px con autónomo y equipo, y en el simulador de iPhone: recorrido completo, estados vacíos y errores.
3. Fase 1: aceptar, rechazar, cambiar precio y cancelar con Stripe **de prueba**, comparando los importes con los actuales.
4. Fase 2: abrir todos los enlaces de correos y avisos con la sesión iniciada y sin ella.
5. Fase 4: baterías de precios de los 7 servicios (`scripts/readiness`).
6. Pruebas para producción añadidas a `docs/audit/2026-07-12/PRUEBAS-PRODUCCION.md` y apartado «Lo que tienes que hacer tú».

## 6. Riesgos y vuelta atrás

| Riesgo | Cómo se evita |
|---|---|
| Perder una función al quitar pantallas | Inventario antiguo → nuevo revisado antes de borrar; el borrado va al final |
| Enlaces de correos ya enviados | Las direcciones antiguas no se retiran |
| Tocar dinero sin querer | Se mueven pantallas, no llamadas al servidor; comparación de importes en la fase 1 |
| Profesionales desorientados por el cambio | Aviso único la primera vez: «Tus ajustes están ahora en Mi negocio» |
| Algo falla en producción | Como no hay cambios de base de datos, basta con volver a la versión web anterior |

## 7. Decisiones ya tomadas por defecto

Se aplican así salvo que el usuario diga otra cosa:

1. El empleado conserva su menú actual.
2. En ordenador, el mismo menú arriba.
3. Todos los profesionales ven el cambio a la vez, sin mantener dos versiones.
4. Las fases 1 y 2 se hacen seguidas; después se para a recoger opiniones antes de la 3.
