# Sistema de diseño — GarSer (mobile-first)

Este documento fija el estándar visual y de interacción de la web para que cualquier
pantalla nueva, o cualquier corrección futura, sea coherente con el resto de la app sin
tener que redescubrir el patrón cada vez. Se basa en componentes que **ya existen y
funcionan** en producción — no inventa un sistema nuevo desde cero, lo formaliza.

Origen: auditoría UX móvil 2026-09-14 (uso real como jardinero en garser.es vía PWA en
iOS Safari). Ver [`docs/audit/2026-09-14-ux-movil-jardinero/PLAN-IMPLEMENTACION.md`](audit/2026-09-14-ux-movil-jardinero/PLAN-IMPLEMENTACION.md).

---

## 1. Principios

- **Mobile-first**: se diseña primero para 320-430px de ancho (iPhone SE → iPhone Pro
  Max) y se expande con `sm:`/`md:`/`lg:` de Tailwind, nunca al revés.
- **Un único patrón por función**: un solo tipo de header, un solo tipo de diálogo de
  confirmación, un solo hook de guardado por patrón (auto o manual). Si hace falta un
  patrón nuevo, se añade aquí antes de usarse en una pantalla.
- **Reutilizar antes que duplicar**: antes de escribir un modal, un botón o un header
  nuevo, comprobar si ya existe en `src/components/common/`.

## 2. Breakpoints

Los de Tailwind 3 por defecto (`tailwind.config.js` no los sobreescribe):

| Prefijo | Ancho mínimo |
|---|---|
| (base, sin prefijo) | 0px — éste es el diseño principal |
| `sm:` | 640px |
| `md:` | 768px |
| `lg:` | 1024px |
| `xl:` | 1280px |

## 3. Color

### 3.1 Paleta funcional (UI, ya en uso en toda la app)

No hay tokens custom en `tailwind.config.js`; se usa la paleta por defecto de Tailwind:

| Uso | Clases |
|---|---|
| Acción primaria / CTA | `bg-emerald-700 hover:bg-emerald-800`, texto blanco |
| Acción secundaria / neutra | `bg-white border border-gray-200 text-gray-700` |
| Acción destructiva | `text-red-600 border-red-200` (outline) o `bg-red-600` (sólido, solo para confirmar un "danger") |
| Aviso / advertencia | `amber-600` (fondo `bg-yellow-100` / icono `text-yellow-600` en el icono circular de los diálogos) |
| Texto principal | `text-gray-900` (títulos), `text-gray-600`/`text-gray-500` (cuerpo) |

**Historial (hallazgo H-01, corregido 2026-09-23)**: hasta esta fecha el CTA primario
usaba dos patrones distintos —`bg-gradient-to-r from-green-600 to-emerald-600` aquí, y
`bg-green-600` plano en §6— y ninguno de los dos cumplía el contraste mínimo WCAG AA
para texto blanco (`green-600` = 3,30:1, `emerald-600` = 3,77:1; el mínimo exigido es
4,5:1). Se unificó a `emerald-700` (contraste 5,5:1) en los ~90 botones afectados de
toda la app — auditoría completa en
[`docs/audit/2026-09-19-web-publica-movil/HALLAZGOS-NUEVOS.md`](audit/2026-09-19-web-publica-movil/HALLAZGOS-NUEVOS.md#h-01).
Las barras de progreso, interruptores (*toggles*) e insignias que también usaban
`green-600` **no se tocaron**: el contraste de texto no les aplica (son elementos sin
texto), y cambiarlos habría sido una limpieza no pedida.

### 3.2 Colores de marca (icono / PWA)

Muestreados del logo oficial, usados en el icono de instalación y en `theme_color` del
manifest (ver Fase 2 del plan):

- Navy `#161C2A`
- Verde `#23A54B`
- Verde claro `#3EC758`

Nota: son ligeramente distintos del `green-600`/`emerald-600` de Tailwind que usa el
resto de la interfaz. Es una discrepancia menor conocida, no cubierta por esta ronda de
correcciones — no homogeneizar sin que se pida explícitamente, para no tocar cientos de
botones ya en producción.

## 4. Iconografía

- Librería: `lucide-react`. Tamaño estándar `w-5 h-5` en botones, `w-4 h-4` en badges o
  texto inline, `w-6 h-6`/`w-8 h-8` en iconos destacados dentro de círculos de aviso.
- Icono de marca (instalación / favicon / apple-touch-icon): kit generado en
  `garser-iconos/` (fuera del repo, en Descargas), variante `C-claro`. Ver Fase 2 del
  plan para el detalle de integración.

## 5. Header estándar (`AppHeader`)

**Componente**: `src/components/common/AppHeader.tsx` (se crea en la Fase 1 del plan).

Todas las pantallas internas con navegación propia (Mis Reservas, Mis Chats, Mi Cuenta,
Mi horario, y cualquier pantalla futura similar) usan este mismo header,
para que la web se sienta unida:

```
┌─────────────────────────────────────────────┐
│ [←/✕ Volver]      Título de la página   [⋮] │  ← sticky top-0 z-40
├─────────────────────────────────────────────┤
│ (opcional) selector de subpágina / filtro     │
├─────────────────────────────────────────────┤
│ (opcional) botón Guardar cambios, ancho total │
└─────────────────────────────────────────────┘
```

Reglas:

- `sticky z-30 bg-white/95 backdrop-blur border-b border-gray-200`, pegado **debajo de la barra
  general** (`Navbar`) con `top: var(--app-navbar-h, 0px)` — ver «Barras fijas apiladas» abajo.
  Sin `Navbar` encima, `--app-navbar-h` vale 0 y es el propio `AppHeader` quien pone
  `padding-top: env(safe-area-inset-top)` (notch/isla dinámica en PWA standalone). El patrón de
  partida es el de `src/components/public/PublicHeader.tsx`, que no tiene `Navbar` debajo.
- **Nunca dos barras con el mismo `top`.** Hasta el 2026-11-05 `Navbar` y `AppHeader` eran los dos
  `sticky top-0 z-40` y, al hacer scroll, se tapaban entre sí (fallos 3 y 5 de la ronda del móvil).
- **Botón volver/salir**: icono `ArrowLeft` o `X` (lucide) + texto opcional en `sm:`.
  Si hay cambios sin guardar pendientes en la pantalla, el botón vuelve a través de
  `useConfirmDialog` (ver §7) en vez de navegar directo.
- **Título**: `text-lg font-bold text-gray-900`, centrado o a la izquierda del botón,
  una sola línea con `truncate` si hace falta.
- **Slot derecho opcional**: selector de subpágina (segmented control, ver §6) o botón
  de guardado (ver §6), nunca los dos apilados sin jerarquía clara — el selector va
  primero, el guardado debajo si ambos coexisten (caso Disponibilidad).
- El header **nunca** se sustituye por un botón flotante pegado al pie de página — ese
  patrón (visto hoy en `AvailabilityManager.tsx:655-668`) se retira porque se solapa con
  el menú rápido inferior de la web en móvil.

### Barras fijas apiladas (Navbar + AppHeader / progreso del alta)

Cada barra fija publica su **alto real** en una variable CSS del `<html>`
(`src/hooks/useStickyHeight.ts`); la de debajo se pega justo después. Nada de alturas puestas a mano.

| Variable | La publica | Para qué |
|---|---|---|
| `--app-navbar-h` | `Navbar` | `top` del `AppHeader` y del progreso del alta |
| `--app-header-pad` | `Navbar` (vale `0px`) | el `AppHeader` no repite el margen del notch que ya pone el `Navbar` |
| `--app-sticky-sub-h` | `AppHeader` o `StickyStepProgress` | `scroll-padding-top` global (anclas, foco y `scrollIntoView` no caen debajo de las barras) |

Reglas:

- Una pantalla tiene **una** barra de pantalla bajo el `Navbar`: `AppHeader` **o** `StickyStepProgress`, nunca las dos (comparten `--app-sticky-sub-h`).
- Altas por pasos (`/apply`, `/empresa/solicitud`): el progreso va en `StickyStepProgress` (`src/components/common/StickyStepProgress.tsx`), **fijo** bajo el `Navbar`. Dentro de la página lo tapaba el `Navbar` si no se estaba arriba del todo (fallo 1).
- Las páginas sin menú inferior (altas y estado de solicitud) **no llevan `pb-16`** en el `<main>` de `App.tsx`: ese hueco es del menú inferior y, sin él, daba 64 px de scroll de más que metían la tarjeta bajo la barra fija (fallo 2).
- Páginas de estado a pantalla completa: alto `min-h-[calc(100dvh-var(--app-navbar-h,4rem))]`, no `min-h-screen` (que sumaba el `Navbar` y hacía scroll).

## 6. Botones

Patrón ya consistente en `ConfirmDialog.tsx` y
`AvailabilityManager.tsx` — se formaliza para reutilizar tal cual:

| Tipo | Clases base |
|---|---|
| Primario (guardar, confirmar) | `w-full bg-emerald-700 text-white py-3 px-4 rounded-xl font-bold shadow-lg shadow-emerald-700/20 hover:bg-emerald-800 active:scale-[0.98] transition-all` |
| Primario deshabilitado (sin cambios que guardar) | añadir `disabled:opacity-50 disabled:cursor-not-allowed` — el botón de guardar de un formulario **siempre** nace deshabilitado y se activa solo cuando hay cambios reales, igual que ya hace `AvailabilityManager.tsx:454` |
| Secundario / cancelar | `w-full bg-white text-gray-700 border border-gray-200 py-3 px-4 rounded-xl font-bold hover:bg-gray-50` |
| Destructivo (descartar, eliminar) | `w-full bg-white text-red-600 border border-red-200 py-3 px-4 rounded-xl font-bold hover:bg-red-50` |
| Selector de subpágina (segmented control) | pestañas con fondo `bg-gray-100 rounded-xl p-1` y la activa en `bg-white shadow-sm` |

## 7. Avisos y diálogos de confirmación

**Componente canónico**: `src/components/common/ConfirmDialog.tsx`, hook
`useConfirmDialog()`. Es el único diálogo de confirmación que debe usarse en pantallas
nuevas o corregidas — **no crear modales de confirmación inline con `createPortal`
copiados a mano** (ese es exactamente el problema que tiene hoy
`AvailabilityManager.tsx:611-646`, que duplica el markup de `ConfirmDialog` en vez de
usarlo, y que la Fase 5 del plan corrige).

Tonos disponibles (`ConfirmTone`): `danger`, `warning`, `phytosanitary_warning`. Reglas:

- El icono siempre es `AlertTriangle` dentro de un círculo (`bg-red-100`/`bg-yellow-100`
  según tono).
- **La opción seguraa recibe el foco automático** al abrir el diálogo (nunca la
  destructiva), y `Escape` cierra el diálogo salvo que haya una acción en curso.
- Para "salir sin guardar" con 3 opciones (guardar y salir / descartar / seguir editando)
  se usa el patrón ya existente en `src/components/common/ConfirmDialog.tsx`
  (mismo estilo visual, pero con 3 botones en vez de 2) — se mantiene como componente
  aparte porque su forma (3 acciones) no encaja en `useConfirmDialog` (2 acciones), no
  se fuerza a converger los dos componentes en esta ronda.

## 8. Formularios e inputs

**Regla de oro, sin excepciones**: ningún `<input>`, `<select>` ni `<textarea>` puede
tener una clase de tamaño de fuente inferior a `text-base` (16px). Por debajo de eso,
iOS Safari hace auto-zoom al enfocar el campo — es un problema de accesibilidad/UX, no
estético. Si se necesita un input visualmente compacto, se reduce el `padding`, nunca el
`font-size` por debajo de 16px.

- Punto único de control para los 7 configuradores de precios:
  `src/components/gardener/UnifiedNumericInput.tsx`.
- Ejemplo ya correcto a imitar: `PhytosanitaryPricingConfigurator.tsx:698`, que usa
  `text-base sm:text-sm` (16px en móvil, compacto en escritorio).

## 9. Contenedores y anchura

- Padding lateral mínimo en móvil: `px-4`. No usar paddings menores (`px-2.5`, visto hoy
  en `ProfileSettings.tsx:741`) salvo justificación explícita de espacio.
- `max-w-*` se aplica solo a partir de `sm:`/`md:` — en el breakpoint base el contenido
  ocupa el 100% del ancho disponible.
- Grids de formulario: `grid-cols-1` en móvil siempre, `md:grid-cols-2` o superior a
  partir de tablet — nunca dos columnas por debajo de `md:`.
- Ningún elemento hijo puede fijar un ancho absoluto (`w-[Nrem]`) mayor que el que su
  contenedor padre puede garantizarle en una pantalla de 320px; si necesita un mínimo,
  usar `max-w-` sobre `w-full`, no `w-` fijo (ver Fase 4 del plan, caso desbroce).

## 10. Guardado de formularios: dos patrones válidos, no mezclar

1. **Autosave** (`src/hooks/useAutoSave.ts` + `src/components/common/SaveStatusIndicator.tsx`):
   guarda solo tras una pausa de escritura, muestra "Guardando…/Guardado" de forma
   discreta. Válido para campos sueltos de edición rápida (perfil personal, cobertura).
2. **Guardado manual con header** (nuevo, Fase 5-6 del plan / cambios lógicos
   pendientes para los configuradores de precio): header con nombre de la sección, botón
   salir y botón "Guardar cambios" que solo se activa si hay cambios, más diálogo de
   "salir sin guardar" (§7) si se intenta salir con cambios pendientes. Válido para
   configuraciones largas donde un mensaje de "Guardado" en cada tecleo es ruidoso.

No mezclar los dos patrones dentro de la misma pantalla.

## 11. Activar servicios y guía de primeros pasos (2026-11-05)

- **Botón «Activar»** (`src/components/gardener/ServiceActivateButton.tsx`) — la **única** forma de activar/desactivar un servicio (Mi perfil → Servicios y la ayuda «Completa tu cuenta»). Tres estados: *locked* (gris muy claro, falta el precio; **sigue siendo tocable**: abre la configuración y explica), *ready* (gris más oscuro, se puede activar) y *active* (verde, «Activado»). Un círculo sin texto no explica nada; no se vuelve a usar para esto.
- **Apartado plegado** (`src/components/common/FoldSection.tsx`) — para lo que se toca poco («Recargos», «Más ajustes»). Cerrado resume lo que hay dentro; con algo sin rellenar se abre y lo dice: un error nunca queda escondido.
- **«Atrás» del móvil** (`src/hooks/useBackGuard.ts`) — todo panel a pantalla completa, segundo paso o formulario con cambios sin guardar lo usa: «atrás» hace lo mismo que la X o la flecha y nunca pierde lo escrito.
- **Guía de primeros pasos**: `ProviderSetupChecklist` en modo `guided` (un paso a la vez: el de ahora abierto con «Qué tienes que hacer», los demás en una línea, los hechos compactos). Los textos de cada paso viven en `src/shared/providerSetup.ts` (`detail` = por qué; `howTo` = cómo), **no** en los componentes.
- **Franja «Paso X de N»** (`SetupGuideBanner`) en las pantallas donde se hace un paso (Servicios, Zona, Horario). Al guardar algo que cuenta para la ayuda, llamar a `notifySetupChanged()` (`src/utils/setupEvents.ts`): la ayuda y la franja se releen solas.
- Un valor que el profesional **no ha decidido** no se preselecciona (horario, semanas de agenda, antelación): selector vacío («Elige…») y no se guarda hasta elegirlo.
- Estados «pendiente de confirmar» (p. ej. la zona de trabajo): botón primario explícito («Confirmar esta dirección»), no un guardado que solo ocurre si se toca algo.
