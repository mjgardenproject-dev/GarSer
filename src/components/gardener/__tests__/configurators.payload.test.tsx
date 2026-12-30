// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import React from 'react';
import LawnPricingConfigurator from '../LawnPricingConfigurator';
import HedgePricingConfigurator from '../HedgePricingConfigurator';
import TreePruningConfigurator from '../TreePruningConfigurator';
import PalmPricingConfigurator from '../PalmPricingConfigurator';
import ShrubPricingConfigurator from '../ShrubPricingConfigurator';
import PhytosanitaryPricingConfigurator from '../PhytosanitaryPricingConfigurator';
import WeedingPricingConfigurator from '../WeedingPricingConfigurator';
import fixtures from './fixtures/pricing-configs.json';

// Qué guarda cada configurador de precios. La «foto» se sacó ANTES de reordenar las pantallas (fase 4 del menú
// único, 2026-12-29): si una casilla deja de estar, o escribe en otro sitio, esta prueba falla. No mira el orden.
const CONFIGURATORS: Record<string, React.ComponentType<any>> = {
  'Corte de césped': LawnPricingConfigurator,
  'Poda de setos': HedgePricingConfigurator,
  'Poda de árboles': TreePruningConfigurator,
  'Poda de palmeras': PalmPricingConfigurator,
  'Poda de plantas y arbustos': ShrubPricingConfigurator,
  'Servicios fitosanitarios': PhytosanitaryPricingConfigurator,
  'Desbroce de malas hierbas': WeedingPricingConfigurator,
};
const WITH_METHOD = ['Corte de césped', 'Poda de setos', 'Poda de palmeras', 'Poda de plantas y arbustos', 'Servicios fitosanitarios'];

const clone = (value: any) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
const flat = (value: any, path = ''): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? Object.assign({}, ...Object.entries(value).map(([key, v]) => flat(v, path ? `${path}.${key}` : key)))
    : { [path]: Array.isArray(value) ? value.join(',') : value };
const diff = (before: any, after: any) => {
  const a = flat(before);
  const b = flat(after);
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]).sort()
    .map((k) => `${k}=${b[k] === undefined ? '∅' : String(b[k])}`).join(' · ');
};

const mount = (service: string, config: any) => {
  const Component = CONFIGURATORS[service];
  const calls: any[] = [];
  const saved: any[] = [];
  let save: () => Promise<string> = async () => 'sin registrar';
  let dirty = false;
  const view = render(
    <Component
      value={clone(config)}
      initialConfig={clone(config)}
      onChange={(c: any) => calls.push(clone(c))}
      onSave={(c: any) => { saved.push(clone(c)); return true; }}
      registerSave={(fn: any) => { save = fn; }}
      onDirtyChange={(d: boolean) => { dirty = d; }}
      licenseStatus="approved"
    />,
  );
  // Las tarifas por categoría de fitosanitarios están plegadas y no se pintan hasta abrirlas.
  view.container.querySelectorAll('button').forEach((button) => {
    if (/^(CÉSPED|SETOS Y VALLAS|PALMERAS|ÁRBOLES Y FRUTALES|PLANTAS Y ARBUSTOS)/.test(button.textContent ?? '')) fireEvent.click(button);
  });
  return { calls, saved, save: () => save(), isDirty: () => dirty, inputs: () => [...view.container.querySelectorAll('input')] };
};

describe('configuradores de precios: qué se guarda', () => {
  afterEach(cleanup);

  for (const [key, original] of Object.entries(fixtures as Record<string, any>)) {
    const service = key.split('|')[1];
    const methods = WITH_METHOD.includes(service) ? ['per_quantity', 'per_hour'] : [null];
    for (const method of methods) {
      const config = method ? { ...original, pricing_method: method, precioPorHora: 25 } : original;

      it(`${key} ${method ?? ''}: guardar sin tocar nada`, async () => {
        const m = mount(service, config);
        expect(m.calls).toEqual([]);
        expect(m.isDirty()).toBe(false);
        const result = await m.save();
        expect({ result, cambios: m.saved.map((s) => diff(config, s)) }).toMatchSnapshot();
      });

      it(`${key} ${method ?? ''}: qué escribe cada casilla`, async () => {
        const untouched = mount(service, config);
        const total = untouched.inputs().length;
        await untouched.save();
        cleanup();
        const writes = new Set<string>();
        for (let i = 0; i < total; i += 1) {
          const m = mount(service, config);
          fireEvent.change(m.inputs()[i], { target: { value: '777' } });
          expect(m.calls.length).toBe(1);
          writes.add(diff(untouched.saved[0], m.calls[0]));
          cleanup();
        }
        expect([...writes].sort()).toMatchSnapshot();
      }, 20_000);
    }
  }

  it.each(Object.keys(CONFIGURATORS))('%s sin configurar: no deja guardar', async (service) => {
    const m = mount(service, undefined);
    expect(await m.save()).toBe('invalid');
    expect(m.saved).toEqual([]);
  });
});
