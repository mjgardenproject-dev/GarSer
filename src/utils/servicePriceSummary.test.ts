import { describe, expect, it } from 'vitest';
import { servicePriceSummary } from './servicePriceSummary';

const of = (name: string, config: unknown) => servicePriceSummary({ name } as never, config);

describe('servicePriceSummary', () => {
  it('césped y desbroce: el precio por m²', () => {
    expect(of('Corte de césped', { price_per_m2: 0.6 })).toBe('0,60 €/m²');
    expect(of('Desbroce de malas hierbas', { precio_desbroce_m2: 1 })).toBe('1 €/m²');
  });
  it('con varios precios, «Desde» el más bajo; si son iguales, sin «Desde»', () => {
    expect(of('Poda de plantas y arbustos', { prices_per_m2: { pequeñas: 3, medianas: 5, grandes: 8 } })).toBe('Desde 3 €/m²');
    expect(of('Poda de plantas y arbustos', { prices_per_m2: { pequeñas: 3, medianas: 3, grandes: 3 } })).toBe('3 €/m²');
    expect(of('Poda de árboles', { formacion: { small: 25, medium: 40 }, estructural: { small: 45, medium: 70 } })).toBe('Desde 25 €/árbol');
  });
  it('setos: la banda alta apagada no cuenta', () => {
    const pricing_matrix = { '0-2m': 4, '2-4m': 6, '4-6m': 1 };
    expect(of('Poda de setos', { specialist_enabled: false, pricing_matrix })).toBe('Desde 4 €/m');
    expect(of('Poda de setos', { specialist_enabled: true, pricing_matrix })).toBe('Desde 1 €/m');
  });
  it('palmeras: solo las especies que ofrece', () => {
    const height_prices = { 'Phoenix canariensis': { '0-4': 50, '4-10': 90 }, 'Roystonea regia': { '0-6': 10 } };
    expect(of('Poda de palmeras', { selected_species: ['Phoenix canariensis'], height_prices })).toBe('Desde 50 €/palmera');
  });
  it('por hora: la tarifa por hora, no la de cantidad que siga guardada', () => {
    expect(of('Corte de césped', { pricing_method: 'per_hour', precioPorHora: 28.5, price_per_m2: 1 })).toBe('28,50 €/hora');
    expect(of('Corte de césped', { pricing_method: 'per_hour', price_per_m2: 1 })).toBeNull();
  });
  it('fitosanitarios: cada zona va en su unidad, así que se enseña la del césped', () => {
    expect(of('Servicios fitosanitarios', { detailed_pricing: { cesped: { preventivo: 0.3, curativo: 0.5 } } })).toBe('Césped: desde 0,30 €/m²');
  });
  it('por presupuesto: su tarifa por hora, aunque haya precios de antes', () => {
    const service = { name: 'Servicios fitosanitarios', booking_mode: 'quote' } as never;
    expect(servicePriceSummary(service, { detailed_pricing: { cesped: { preventivo: 1 } } }, { hourly_rate: 35 })).toBe('35 €/hora');
    expect(servicePriceSummary(service, {}, null)).toBeNull();
  });
  it('sin precio o con casillas vacías: nada (no inventa un 0)', () => {
    expect(of('Corte de césped', undefined)).toBeNull();
    expect(of('Corte de césped', { price_per_m2: '' })).toBeNull();
    expect(of('Corte de césped', { price_per_m2: 0 })).toBeNull();
  });
});
