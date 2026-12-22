// Qué modelo analiza los jardines y con cuánto razonamiento. ÚNICO sitio donde se decide.
//
// `gemini-helium` (dic. 2026) sustituye a `gemini-2.5-flash`: Google lo retiró el 1-12-2026 y desvía
// sus llamadas a `gemini-3.5-flash-lite`, que por defecto casi no razona. Medir un jardín y no contar
// dos veces lo que sale en varias fotos necesita razonamiento. Ver docs/analisis-ia-modelo.md.

export const DEFAULT_GEMINI_MODEL = 'gemini-helium';

/** Los modelos Gemini 3.5 y posteriores ignoran temperature/topP/topK: se regula con esto. */
export const THINKING_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh'] as const;
export type ThinkingLevel = typeof THINKING_LEVELS[number];
export const DEFAULT_THINKING_LEVEL: ThinkingLevel = 'high';

/**
 * El modelo lo decide el servidor (secreto `GEMINI_MODEL` o el de serie). Solo un llamante interno
 * puede pedir otro, para comparar: si se obedeciera al navegador, cualquiera elegiría el más caro.
 */
export function resolveGeminiModel(params: {
  requested?: unknown;
  internalCaller: boolean;
  configured?: string | null;
}): string {
  if (params.internalCaller && typeof params.requested === 'string' && params.requested.startsWith('gemini-')) {
    return params.requested;
  }
  return (params.configured || '').trim() || DEFAULT_GEMINI_MODEL;
}

export function resolveThinkingLevel(configured?: string | null): ThinkingLevel {
  const level = (configured || '').trim().toLowerCase();
  return THINKING_LEVELS.find((item) => item === level) ?? DEFAULT_THINKING_LEVEL;
}

/** El texto de la respuesta: puede venir en varias partes y mezclado con las de razonamiento. */
export function extractGeminiText(data: unknown): string {
  const parts = (data as { candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }> })
    ?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return '';
  return parts.filter((part) => !part.thought).map((part) => part.text || '').join('').trim();
}
