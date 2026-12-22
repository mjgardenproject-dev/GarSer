import { describe, expect, it } from 'vitest';
import {
  buildFrozenQuote, buildQuotedItem, calculateQuotePrice, fixedQuoteFromFrozen, isQuoteConfigReady, isQuoteHoursValid,
  quoteCloseReasonForClient, quoteConfigFromDraft, readFrozenQuote, readQuoteConfig, supportsQuoteMode,
} from './quoteModeCore';

const sum = (lines: Array<{ price: number }>) => Math.round(lines.reduce((s, l) => s + l.price, 0) * 100) / 100;
const base = { serviceId: 's', serviceName: 'Poda de plantas y arbustos', config: { hourly_rate: 22.5, waste_percent: 15 }, requiresLicense: false };

describe('tarifa provisional', () => {
  it('lee solo lo que la base de datos admitiría', () => {
    expect(readQuoteConfig({ hourly_rate: 25 })).toEqual({ hourly_rate: 25 });
    for (const bad of [null, [], {}, { hourly_rate: '25' }, { hourly_rate: 0 }, { hourly_rate: 501 }, { hourly_rate: 25, waste_percent: -1 }, { hourly_rate: 25, waste_percent: 201 }, { hourly_rate: NaN }]) {
      expect(readQuoteConfig(bad)).toBeNull();
    }
  });
  it('0 % de restos es un valor puesto; vacío no', () => {
    expect(quoteConfigFromDraft({ hourly_rate: 25, waste_percent: 0 }, true).config).toEqual({ hourly_rate: 25, waste_percent: 0 });
    expect(quoteConfigFromDraft({ hourly_rate: 25, waste_percent: null }, true).errors).toEqual(['waste_percent']);
    expect(quoteConfigFromDraft({ hourly_rate: null, waste_percent: null }, false).errors).toEqual(['hourly_rate']);
    expect(isQuoteConfigReady({ hourly_rate: 25 }, { waste_removal: true })).toBe(false);
    expect(isQuoteConfigReady({ hourly_rate: 25 }, { requires_license: true })).toBe(true);
  });
  it('solo los servicios preparados pueden ir por presupuesto', () => {
    expect(supportsQuoteMode({ quote_options: {} })).toBe(false);
    expect(supportsQuoteMode({ quote_options: { waste_removal: false, requires_license: true } })).toBe(true);
  });
});

describe('precio', () => {
  it('horas × precio + restos, al euro hacia arriba', () => {
    expect(calculateQuotePrice({ hours: 3, config: base.config, wasteRemoval: true })).toEqual({ labour: 67.5, waste: 10.13, total: 78 });
    expect(calculateQuotePrice({ hours: 4, config: base.config, wasteRemoval: false })).toEqual({ labour: 90, waste: 0, total: 90 });
  });
  it('las líneas suman siempre el total', () => {
    for (const hours of [1, 2, 3, 7, 11]) for (const wasteRemoval of [true, false]) for (const customPrice of [null, 99.5]) {
      const item = buildQuotedItem({ ...base, hours, wasteRemoval, customPrice });
      expect(sum(item.breakdown)).toBe(item.totalPrice);
    }
  });
  it('un precio puesto a mano no enseña el calculado', () => {
    const item = buildQuotedItem({ ...base, hours: 3, wasteRemoval: true, customPrice: 60 });
    expect(item.breakdown).toHaveLength(1);
    expect(item.totalPrice).toBe(60);
  });
  it('horas enteras', () => {
    expect([1, 250].every(isQuoteHoursValid)).toBe(true);
    expect([0, 1.5, 251, NaN, '3', null].some(isQuoteHoursValid)).toBe(false);
  });
});

describe('presupuesto congelado', () => {
  it('une servicios y cuadra total, horas y líneas', () => {
    const frozen = buildFrozenQuote([
      { ...buildQuotedItem({ ...base, hours: 3, wasteRemoval: true }), serviceName: base.serviceName, mode: 'quote' },
      { serviceId: 'c', totalPrice: 40.5, estimatedHours: 1, breakdown: [{ desc: '100 m²', price: 40.5 }], requiresLicense: false, serviceName: 'Corte de césped', mode: 'instant' },
    ]);
    expect(frozen.totalPrice).toBe(118.5);
    expect(frozen.estimatedHours).toBe(4);
    expect(sum(frozen.breakdown)).toBe(118.5);
    expect(frozen.breakdown[2].desc).toBe('Corte de césped: 100 m²');
    const fixed = fixedQuoteFromFrozen(readFrozenQuote(JSON.parse(JSON.stringify(frozen)))!);
    expect(fixed.totalPrice).toBe(118.5);
    expect(fixed.items).toHaveLength(2);
    expect(fixed.eligibility.isEligible).toBe(true);
  });
  it('un servicio del motor sin líneas, o que no suman su precio, sale en una: el desglose cuadra con el total', () => {
    const lawn = { serviceId: 'c', totalPrice: 45, estimatedHours: 1, requiresLicense: false, serviceName: 'Corte de césped', mode: 'instant' as const };
    for (const breakdown of [[], [{ desc: '120 m²', price: 30 }]]) {
      const frozen = buildFrozenQuote([{ ...lawn, breakdown }, { ...buildQuotedItem({ ...base, hours: 2, wasteRemoval: true }), serviceName: base.serviceName, mode: 'quote' }]);
      expect(frozen.breakdown[0]).toEqual({ desc: 'Corte de césped', price: 45 });
      expect(sum(frozen.breakdown)).toBe(frozen.totalPrice);
    }
  });
  it('uno roto no vale', () => {
    expect(readFrozenQuote(null)).toBeNull();
    expect(readFrozenQuote({ totalPrice: 0, estimatedHours: 1, breakdown: [], items: [{}] })).toBeNull();
  });
});

it('el motivo que lee el cliente', () => {
  expect(quoteCloseReasonForClient('too_far', '')).toBe('Tu jardín le queda lejos.');
  expect(quoteCloseReasonForClient('other', 'Vuelvo en enero.')).toBe('Vuelvo en enero.');
  expect(quoteCloseReasonForClient('other', null)).toBe('No puede hacer este trabajo.');
});
