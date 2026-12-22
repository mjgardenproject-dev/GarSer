# Qué modelo analiza los jardines (2026-12-22)

**Elegido: `gemini-helium`, razonamiento `high`.** Se decide solo en `supabase/functions/ai-pricing-estimator/geminiModel.ts`.

## Por qué hubo que cambiar
`gemini-2.5-flash` se retiró el 1-12-2026. Google desvía sus llamadas a `gemini-3.5-flash-lite`, que por defecto usa razonamiento `minimal`. Aparte, el error 402 es de **saldo agotado** y afecta a cualquier modelo de pago.

## Qué exige la tarea
Hasta 8 fotos por petición. Hay que reconocer la misma zona desde varios ángulos sin contarla dos veces, estimar metros con referencias (una puerta, una valla), clasificar el estado y devolver JSON. De ahí salen el precio y las horas, con el cliente esperando en el móvil.

## Candidatos
Coste estimado por análisis: 8.000 tokens de entrada (5 fotos a 1.120 más instrucciones) y 3.000 de salida, razonamiento incluido. No es una medición.

| Modelo | $/1M entrada / salida | Coste estimado | Valoración |
|---|---|---|---|
| `gemini-3.5-flash-lite` | 0,30 / 2,50 | ~0,01 $ | El más barato y rápido; orientado a tareas simples y masivas |
| **`gemini-helium`** | 1,50 / 7,50 | ~0,035 $ | Sustituto que Google recomienda para 2.5 Flash; MKA multimodal 53,8 % |
| `gemini-4-neon` | 3 / 15 | ~0,07 $ | MKA 56,5 %; el doble de precio y más lento |
| `gemini-4-carbon` | 4 / 20 | ~0,09 $ | Para trabajos largos sin nadie esperando |

**Límite de esta elección:** no existe una prueba pública de medir jardines, y la comparación con fotos reales de GarSer está pendiente (hace falta saldo). Si Helium mide mal, el siguiente a probar es `gemini-4-neon`.

## Ajustes sin tocar código (secretos de Supabase)
- `GEMINI_MODEL`: otro modelo, p. ej. `gemini-4-neon`.
- `GEMINI_THINKING_LEVEL`: `minimal`, `low`, `medium`, `high` o `xhigh`.

`temperature`, `topP` y `topK` se han quitado: estos modelos los ignoran. El mismo jardín puede dar cifras algo distintas entre intentos.

Fuentes: [retiradas](https://ai.google.dev/gemini-api/docs/deprecations), [elegir modelo](https://ai.google.dev/gemini-api/docs/choosing-a-model), [Helium](https://ai.google.dev/gemini-api/docs/whats-new-gemini-helium), [ficha de Helium](https://deepmind.google/models/model-cards/gemini-helium/), [ficha de Neon](https://deepmind.google/models/model-cards/gemini-4-neon/).
