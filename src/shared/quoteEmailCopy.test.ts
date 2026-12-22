import { describe, expect, it } from 'vitest';
import { QUOTE_EMAIL_TYPES, isQuoteEmailType, quoteEmailCopy, quoteMomentLabel } from '../../supabase/functions/_shared/quoteEmailCopy.ts';

const payload = {
  request_id: 'r1', service_label: 'Poda de plantas y arbustos', client_name: 'Laura', provider_name: 'Miguel Ruiz', area_label: 'Marbella',
  respond_by: '2026-12-23T11:50:00Z', valid_until: '2026-12-29T11:50:00Z', total_price: 1110.5, estimated_hours: 2, hourly_rate: 28,
};

describe('quoteEmailCopy', () => {
  it('todos los avisos tienen asunto, texto y un botón a una página de la web', () => {
    for (const type of QUOTE_EMAIL_TYPES) {
      const copy = quoteEmailCopy(type, payload, { name: 'Ana López' });
      expect(copy.heading).toBe('Hola Ana');
      expect(`${copy.subject} ${copy.intro} ${copy.pairs.flat().join(' ')}`).not.toMatch(/undefined|null|NaN/);
      expect(copy.ctaPath).toMatch(/^\//);
      // Con todo vacío tampoco se rompe.
      expect(`${quoteEmailCopy(type, {}).subject} ${quoteEmailCopy(type, {}).intro}`).not.toMatch(/undefined|null|NaN/);
    }
  });

  it('la hora límite va en hora de España', () => {
    expect(quoteMomentLabel('2026-12-23T11:50:00Z')).toBe('miércoles, 23 de diciembre a las 12:50');
    expect(quoteMomentLabel(null)).toBe('');
  });

  it('al profesional: zona y plazo, nunca la dirección; al cliente: el precio en el asunto', () => {
    const asked = quoteEmailCopy('quote_request_new', { ...payload, address: 'Calle Prueba 7' } as never);
    expect(asked.pairs).toContainEqual(['Zona', 'Marbella']);
    expect(JSON.stringify(asked)).not.toContain('Calle Prueba');
    const answered = quoteEmailCopy('quote_request_answered', payload);
    expect(answered.subject).toMatch(/1\.?110,50 €/);
    expect(answered.ctaPath).toBe('/presupuestos/r1');
  });

  it('el rechazo lleva el motivo y la salida: otro profesional sin repetir fotos', () => {
    const copy = quoteEmailCopy('quote_request_rejected', { ...payload, close_reason: 'photos_unclear', close_message: 'Falta el seto' });
    expect(copy.pairs[1]).toEqual(['Motivo', 'Con estas fotos no puede calcular el trabajo. Falta el seto']);
    expect(copy.ctaLabel).toBe('Pedírselo a otro profesional');
  });

  it('al encender el modo, cada cuenta va a donde pone su precio', () => {
    expect(quoteEmailCopy('quote_mode_needs_rate', payload).ctaPath).toBe('/dashboard?tab=services');
    expect(quoteEmailCopy('quote_mode_needs_rate', payload, { isCompany: true }).ctaPath).toBe('/empresa/configuracion?tab=services');
    expect(isQuoteEmailType('booking_accepted')).toBe(false);
  });
});

describe('cuando se cierra porque el profesional deja GarSer', () => {
  it('no dice que haya visto las fotos', () => {
    const copy = quoteEmailCopy('quote_request_rejected', { ...payload, close_reason: 'provider_unavailable' });
    expect(copy.intro).toContain('ya no acepta reservas');
    expect(copy.intro).not.toContain('ha visto');
  });
});
