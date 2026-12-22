# Servicios por presupuesto (modo provisional) — análisis y plan

Fecha: 2026-12-22 · Rama: `feat/servicios-por-presupuesto` · Estado: **pendiente de aprobación, sin código escrito**

Servicios: **Servicios fitosanitarios** y **Poda de plantas y arbustos**.

Este análisis sale de leer el código y las migraciones. No se ha ejecutado nada todavía (Docker estaba apagado) ni se ha
podido consultar producción (la conexión con Supabase no respondió).

---

## 1. Decisiones que necesito de ti

Cada una lleva mi recomendación. Si respondes «todo como recomiendas», empiezo con eso.

### D1 · ¿Cuándo se cobra el gasto de gestión: antes o después de elegir día y hora?

Tu texto pide dos órdenes distintos: con un solo servicio, cobrar y después elegir día; con varios servicios, elegir día y
después cobrar.

- **Recomendado: elegir día y hora y pagar a continuación, en los dos casos.** El cliente pulsa «Aceptar y elegir día», ve los
  huecos reales, elige uno y paga. Nadie paga sin tener hueco, así que no hay que devolver dinero por falta de horario. Es
  también el orden del resto de reservas y usa el cobro que ya está probado.
- **Alternativa: cobrar al aceptar y elegir día después.** Hay que construir un cobro nuevo sin reserva detrás. Reglas que
  pondría: 14 días para elegir hueco; si no elige, no encuentra o se arrepiente antes de elegir, devolución íntegra
  automática. Stripe no devuelve su propia comisión en los reembolsos, así que cada devolución le costaría dinero a GarSer.

### D2 · Cuando el cliente paga, ¿el profesional tiene que volver a aceptar?

En el resto de reservas sí: el dinero queda retenido y se cobra cuando el profesional acepta.

- **Recomendado: no.** Ya aceptó el trabajo al dar precio y horas, y el cliente solo elige huecos libres de su agenda. La
  reserva queda **confirmada** y el gasto de gestión se **cobra en ese momento**. Si el profesional cancela después, se aplica lo
  de siempre: devolución al cliente y la reseña automática de 1 estrella.
- **Alternativa:** que tenga otras 24 h para aceptar la fecha. El cliente esperaría dos veces.

### D3 · ¿Cuánto tiempo tiene el cliente para aceptar el presupuesto?

- **Recomendado: 7 días**, con un recordatorio 24 h antes. Si no acepta, el presupuesto caduca, no se cobra nada y se avisa a los
  dos. Puede pedir otro sin volver a subir las fotos durante 30 días. Mientras decide **no se le guarda ningún hueco**, y la
  pantalla lo dice.

### D4 · Retirada de restos en arbustos

Propusiste importe fijo, por hora o por volumen. En los demás servicios no es ninguna de las tres: es un **porcentaje** que se
suma si el cliente pide que se lleven los restos.

- **Recomendado: porcentaje, como en el resto.** Los profesionales ya lo conocen y crece con el tamaño del trabajo; un importe fijo
  sería mucho para un jardín pequeño y poco para uno grande. Ejemplo: 4 h × 30 € = 120 €; con un 15 % de restos, 138 €.

### D5 · Carnet fitosanitario

Hoy, un profesional sin carnet puede ofrecer solo tratamientos ecológicos. En este modo no sabemos qué producto hará falta hasta
que ve las fotos.

- **Recomendado: sin carnet aprobado y en vigor no se ofrece el servicio, tampoco para ecológicos.** Es lo que has pedido, pero
  quien hoy solo hace ecológicos **dejará de aparecer** mientras dure este modo.

### D6 · Profesionales que ya tienen activos estos servicios

- **Recomendado:** a quien ya cobraba por hora se le rellena su precio por hora. Quien cobraba por m² o por tratamiento **no aparece en
  estos dos servicios hasta que ponga su precio por hora**. Se le avisa por correo y móvil al activar el modo, y en su panel.

### D7 · ¿Qué ve el profesional del cliente antes de que haya reserva?

- **Recomendado:** nombre de pila, fotos, nota, población y distancia. **La dirección exacta y el teléfono, solo cuando la reserva
  esté confirmada.** Así una solicitud no sirve para recoger datos de clientes ni para cerrar el trabajo fuera de GarSer.

---

## 2. Cómo funciona, paso a paso (con lo recomendado)

### Cliente
1. Dirección → servicios, como ahora. Estos dos servicios llevan la etiqueta «Presupuesto en 24 h».
2. En vez del análisis con IA o el formulario, ve una pantalla con guía de fotos, de **2 a 8 fotos**, una nota opcional y, en
   arbustos, «¿Quieres que se lleven los restos?». En fitosanitarios se mantiene el aviso legal que ya existe.
3. «Profesionales»: los que hacen el servicio, cubren la zona, tienen carnet si hace falta y tienen alguna hora libre en los próximos
   30 días. **Sin precio.** Elige uno.
4. Revisa y pulsa «Pedir presupuesto». Aquí inicia sesión si no lo había hecho; las fotos no se pierden.
5. Ve la solicitud en «Mis reservas», en un bloque nuevo «Presupuestos», con el plazo de respuesta. Puede retirarla.
6. Le llega el aviso: precio, horas, desglose, gasto de gestión y fecha límite. Acepta o rechaza.
7. Acepta → día y hora → pago → reserva confirmada.

### Profesional
1. Le llega correo y aviso al móvil. En su menú aparece el número de presupuestos por responder.
2. Ve fotos, nota, zona, si hay que llevarse restos y cuánto le queda para responder.
3. Escribe las **horas** (enteras, porque la agenda va por horas). El precio sale solo y puede cambiarlo. Ve lo que cobrará.
4. O rechaza con un motivo: no hago este trabajo, no se ve bien en las fotos, está lejos, no tengo hueco u otro (con texto).
5. A falta de 4 h recibe un recordatorio. A las 24 h la solicitud caduca, y el servidor ya no acepta respuestas aunque el reloj
   todavía no haya pasado.

### Si no sale bien

| Qué pasa | Qué ve el cliente | Dinero |
|---|---|---|
| El profesional no responde en 24 h | Aviso y «Mandar a otro profesional», con las mismas fotos | Nada cobrado |
| Rechaza | El motivo y el mismo botón. Si es por las fotos, puede añadir más y volver a pedírselo a él | Nada cobrado |
| El cliente rechaza o deja pasar 7 días | Queda cerrado; el profesional recibe el aviso | Nada cobrado |
| Acepta, pero no hay huecos | El presupuesto sigue vivo hasta su fecha límite; puede volver a mirar o mandarlo a otro | Nada cobrado |
| El hueco se ocupa mientras paga | Elige otro. La retención de la tarjeta se anula sola (ya funciona así) | Nada cobrado |
| Cancela la reserva ya pagada | La regla actual: con 24 h o más se devuelve el gasto; con menos, no | Como siempre |
| Cancela el profesional | La regla actual | Devolución íntegra |

### Reserva con varios servicios
- Un solo profesional para todo, como ahora. El cliente rellena los demás servicios de la forma habitual y ve el precio de esa parte,
  más «pendiente de presupuesto» en la otra.
- La reserva **queda en espera en el servidor**, no en el móvil: puede retomarla desde otro dispositivo.
- Al responder, el profesional ve todo el trabajo. En ese momento **queda fijado el precio de todos los servicios**, para que un
  cambio de tarifas no altere lo que el cliente está decidiendo.
- Se elige un solo día y hora con la suma de horas, y se paga un único gasto de gestión por el total.
- Si se piden fitosanitarios y arbustos a la vez, es una sola solicitud con horas para cada uno.
- Si el profesional rechaza, el cliente puede mandarlo todo a otro o seguir solo con los servicios normales.

### Jardinero y empresa

| | Jardinero | Empresa |
|---|---|---|
| Recibe el aviso y responde | Él | El responsable de la cuenta (igual que las solicitudes de hoy) |
| Carnet fitosanitario | El suyo | El de la persona que hará el trabajo; si nadie lo tiene, no aparece |
| Horas que escribe | Las que tardará | Horas de trabajo **en total**: si van dos personas, 6 h ocupan 3 h de agenda (como ya funciona) |
| Quién va | Él | Automático o «yo elijo quién va», según su ajuste actual |
| Qué ve el empleado | — | Trabajo confirmado y ya asignado, con las horas, la nota y **las fotos**. No ve precios |

---

## 3. Configuración de precios

- Al abrir estos servicios en «Mi perfil → Servicios» y en el cuestionario «Activa tu cuenta» sale el aviso:
  «Este servicio está en desarrollo. De momento recibirás las fotos del jardín del cliente y tú le das el precio y el tiempo
  estimado».
- Debajo, solo **Precio por hora** y, en arbustos, **Retirada de restos (%)**.
- La configuración actual **no se toca ni se borra**. La provisional se guarda aparte, en su propia columna, y así ninguna de las dos
  puede pisar a la otra.
- Interruptor por servicio en Admin → Servicios: «Automático / Por presupuesto». Al volver a automático:
  - reaparecen la pantalla y los datos de antes;
  - las solicitudes en curso terminan por presupuesto;
  - quien solo rellenó la parte provisional no aparece hasta completar la configuración normal.

---

## 4. Impacto en cada parte de la reserva

| Parte | Qué encontré | Qué hago |
|---|---|---|
| **Motor de precios** (`bookingQuoteCore`) | Calcula a partir de medidas; no sabe usar un precio dado por una persona | Pieza nueva y pequeña para horas × precio + restos, compartida por la pantalla y el servidor. El cálculo de los 7 servicios no cambia |
| **`booking-authority`** | Firma el presupuesto junto con día y hora | Acciones nuevas para pedir, responder y ver huecos. El navegador manda solo **qué solicitud es**; precio y horas los lee el servidor. Una web antigua que intente reservar estos servicios de forma automática recibe «actualiza la página» |
| **`booking-payment`** | Antes de cobrar recalcula con la tarifa vigente: un presupuesto aceptado fallaría si el profesional cambia su precio | Para estos comprueba que coincide con el presupuesto respondido, que sigue vigente y que el hueco y el carnet valen. Mismo método que ya usan los planes de mantenimiento |
| **Agenda** | Va por horas enteras. El hueco se aparta durante el pago | La duración sale de las horas del presupuesto. Los huecos se leen al abrir el calendario y otra vez al pagar. Más de 12 h se reparten en varios días, como ahora |
| **Gasto de gestión y comisiones** | La regla y los céntimos los decide la base de datos | Sin cambios. Se calcula al elegir hueco; la pantalla del presupuesto muestra el importe vigente |
| **Clientes propios (0 €)** | Se confirma sin Stripe | Igual. El origen «enlace» se comprueba **al pedir** el presupuesto y se guarda, para que el cliente no lo pierda durante la espera |
| **Tarifa de primera reserva** | Una sola a la vez por cliente y profesional | Pedir presupuesto no la gasta; la gasta la reserva |
| **Catálogo** | Exige un hueco para las horas calculadas | Aquí aún no hay horas: basta con tener alguna hora libre en 30 días |
| **Carnet** | Se exige solo con producto químico | Se exige siempre (D5) y se comprueba al pedir, al responder y al pagar. Si caduca entre medias, no se puede reservar y se explica |
| **Enlace `/reservar/<id>`** | La reserva queda ligada al profesional | Se salta la lista y se le pide a él. Si caduca o rechaza, se ofrece «volver a pedírselo» y «otro profesional» |
| **Caducidades** | Hay un reloj cada 15 minutos | Se añaden: recordatorio y cierre de 24 h, recordatorio y cierre de 7 días, y borrado de fotos sin uso |
| **Cancelar y reembolsar** | Regla de 24 h ya hecha | Sin cambios una vez hay reserva; antes no hay dinero de por medio |
| **Chat** | Existe solo con una reserva | No se abre antes. Las dudas se resuelven con el motivo «no se ve bien en las fotos» |
| **Incidencias y reseñas** | Dependen de la reserva | Sin cambios. Las fotos se conservan hasta que se cierra la reserva |
| **Cambio de precio en el jardín** | El profesional puede proponerlo | Se mantiene «proponer otro precio». Se oculta «recalcular con medidas reales», porque aquí no hay medidas |
| **Planes de mantenimiento** | Copian el precio de la reserva original | Funcionan con el precio del presupuesto aceptado |
| **Repetir servicio** | Copia los datos de la reserva | Vuelve a pedir presupuesto con fotos nuevas: las antiguas se borran al terminar el trabajo |
| **Avisos** | Cola con reintentos, correo y móvil | Unos 10 avisos nuevos por la misma cola: solicitud, recordatorios, respuesta, rechazo, caducidades y retirada |
| **Admin** | — | Interruptor por servicio y lista de solicitudes con estado, plazo y profesional |
| **Suspensión o baja de cuenta** | Bloquea las reservas nuevas | Cierra también las solicitudes abiertas y avisa a la otra parte |
| **Textos públicos** | Prometen ver el precio antes de reservar | Se matizan para estos dos servicios. Privacidad y Condiciones: las fotos se envían al profesional elegido y cuánto se guardan |
| **IA** | Analiza las fotos de estos servicios | No se usa en este modo |

### Un fallo que ya existe: las fotos del cliente no llegan al profesional
La pantalla del profesional lee las fotos de la tabla `booking_media`, pero en el código actual **nadie escribe en ella**: la función
que lo hacía (`persistBookingMedia`) no se llama desde ningún sitio. Todo indica que hoy no le llegan fotos en **ningún** servicio.
Lo confirmaré en la primera prueba local. En este proyecto construyo ese paso para los servicios por presupuesto; arreglarlo en los
demás servicios es un trabajo aparte.

---

## 5. Seguridad

- **Nadie escribe directamente** en las solicitudes: ni el cliente ni el profesional. Todo pasa por el servidor, que comprueba quién es,
  en qué estado está y si está en plazo.
- El cliente ve lo suyo. El profesional ve **solo las solicitudes dirigidas a él**, y sin la dirección exacta (D7).
- Fotos privadas, con enlaces temporales. Las ven el cliente, el profesional actual, el empleado asignado cuando hay reserva y el admin. Si
  la solicitud pasa a otro profesional, **el anterior deja de verlas**.
- Las fotos se recomprimen antes de subirlas; comprobaré que así pierden la ubicación GPS.
- Contra abusos: máximo 3 solicitudes abiertas por cliente y una por profesional y servicio.
- Aceptar dos veces o a la vez desde dos móviles crea una sola reserva y un solo cobro.

---

## 6. Cambios técnicos

**Base de datos** (solo añade, no borra)
- `services.booking_mode`: `instant` (por defecto) o `quote`. Solo lo cambia el admin y queda registrado.
- `gardener_service_prices.quote_config`: precio por hora y porcentaje de restos provisionales.
- `quote_requests`: cliente, profesional, dirección, nota, estado, plazos, origen del enlace, respuesta y presupuesto fijado. Estados:
  `sent` → `quoted` → `booked`, o `rejected`, `expired`, `declined`, `quote_expired`, `withdrawn`.
- `quote_request_items` (un servicio por fila, con sus datos) y `quote_request_photos`.
- `booking_quotes.quote_request_id`, que une la solicitud con la reserva y su pago.
- Funciones para responder, caducar, contar pendientes y leer cada lista. Se amplían los permisos de fotos, el estado de la cuenta
  profesional, la baja de cuenta y la confirmación del pago (D2).

**Funciones del servidor**: `booking-authority`, `booking-payment`, `booking-payment-webhook`, `booking-lifecycle-tick`,
`send-email-notification`, `booking-confirmation-email`.

**Pantallas**
- Cliente: fotos y nota, profesionales sin precio, revisar y pedir, detalle del presupuesto (`/presupuestos/:id`) con calendario y pago, bloque
  en «Mis reservas».
- Profesional y empresa: configuración provisional, cuestionario, lista y respuesta de presupuestos, contador en el menú.
- Empleado: fotos y nota en su trabajo.
- Admin: interruptor y lista.

Todas se diseñan primero para el iPhone SE, con las skills de diseño y de UX móvil del proyecto.

---

## 7. Fases (un commit por fase)

1. **Base de datos y permisos**: tablas, interruptor apagado, fotos y pruebas de acceso.
2. **Configuración del profesional**: aviso, precio por hora, restos, cuestionario, carnet e interruptor del admin.
3. **Pedir presupuesto**: pantallas del cliente, envío, reenvío a otro profesional y retirada.
4. **Responder**: lista, fotos, horas, precio, rechazo y contador, para jardinero y empresa.
5. **Aceptar, elegir hueco y pagar**: calendario, firma, cobro, confirmación y clientes propios sin gasto.
6. **Varios servicios** en la misma reserva.
7. **Plazos y avisos**: caducidades, recordatorios, correos, móvil y limpieza de fotos.
8. **Resto**: empleado, repetir, planes, baja y suspensión, lista del admin, textos públicos y legales.
9. **Prueba completa, pruebas de producción y PR.**

### Qué probaré en local, de punta a punta
- Jardinero, empresa con empleado y cliente con las cuentas sembradas, en tamaño iPhone SE.
- Un servicio, los dos por presupuesto, y uno por presupuesto combinado con césped.
- Precio calculado y precio modificado, con y sin restos.
- Caducidad de 24 h y de 7 días adelantando las fechas, y reenvío sin volver a subir fotos.
- Stripe de prueba: cobro, tarjeta rechazada, hueco ocupado durante el pago, cancelación antes y después de 24 h, y reserva a 0 €.
- Intentos de trampa: cambiar el precio desde el navegador, ver solicitudes o fotos ajenas, responder fuera de plazo, carnet caducado.
- Que los otros 5 servicios siguen dando el mismo precio, con las baterías que ya existen.

### Salida a producción
Todo se despliega con el modo **apagado**, así que no cambia nada para nadie. El orden será: migraciones → funciones → web → avisar a los
profesionales → encender el interruptor de cada servicio. Antes de encenderlo contaré contigo **cuántos profesionales reales los tienen
activos y cuántos necesitan poner su precio por hora**; si son pocos, puede quedar alguna zona sin nadie. Si algo falla, se apaga el
interruptor y las solicitudes en curso pueden terminar.

---

## 8. Lo que decido yo salvo que digas otra cosa
- Horas enteras, de 1 a 250.
- De 2 a 8 fotos por servicio.
- El precio calculado se redondea al euro hacia arriba, como en el resto; el que escriba el profesional se respeta.
- Si el profesional cambia el precio calculado, el cliente ve solo el precio final, no el que salía antes.
- Las fotos de solicitudes sin reserva se borran a los 30 días de cerrarse.

## 9. Fuera de este proyecto
- Terminar el análisis con IA y el motor de estos dos servicios.
- Hacer llegar las fotos al profesional en los demás servicios.
- Chat antes de la reserva y pedir presupuesto a varios profesionales a la vez.
