import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GEMINI_MODEL,
  extractGeminiText,
  resolveGeminiModel,
  resolveThinkingLevel,
} from './geminiModel.ts';

describe('modelo del análisis de jardines', () => {
  it('no obedece al navegador: ni el modelo retirado de pestañas antiguas ni uno más caro', () => {
    for (const requested of ['gemini-2.5-flash', 'gemini-4-carbon', undefined]) {
      expect(resolveGeminiModel({ requested, internalCaller: false })).toBe(DEFAULT_GEMINI_MODEL);
    }
  });

  it('deja comparar modelos solo a un llamante interno, y solo de Gemini', () => {
    expect(resolveGeminiModel({ requested: 'gemini-4-neon', internalCaller: true })).toBe('gemini-4-neon');
    expect(resolveGeminiModel({ requested: 'gpt-4o-mini', internalCaller: true })).toBe(DEFAULT_GEMINI_MODEL);
  });

  it('respeta los ajustes del servidor e ignora un nivel de razonamiento mal escrito', () => {
    expect(resolveGeminiModel({ internalCaller: false, configured: ' gemini-4-neon ' })).toBe('gemini-4-neon');
    expect(resolveThinkingLevel('medium')).toBe('medium');
    expect(resolveThinkingLevel('altísimo')).toBe('high');
    expect(resolveThinkingLevel(undefined)).toBe('high');
  });

  it('junta el texto de la respuesta y descarta el razonamiento', () => {
    const parts = [{ text: 'pensando…', thought: true }, { text: '{"tareas":' }, { text: '[]}' }];
    expect(extractGeminiText({ candidates: [{ content: { parts } }] })).toBe('{"tareas":[]}');
    expect(extractGeminiText({ candidates: [{ finishReason: 'SAFETY' }] })).toBe('');
    expect(extractGeminiText(null)).toBe('');
  });
});
