import { describe, expect, it } from 'vitest';
import { areaLabelFromAddress } from './areaLabel';

describe('areaLabelFromAddress', () => {
  it.each([
    ['Calle Prueba 7, 29600 Marbella, Málaga, España', 'Marbella, Málaga'],
    ['Calle Prueba, 7, 2ºB, 29600 Marbella, Málaga, España', 'Marbella, Málaga'],
    ['Av. del Mar 3, Estepona, España', 'Estepona'],
    ['Málaga, 29001 Málaga, España', 'Málaga'],
  ])('%s → %s', (address, expected) => expect(areaLabelFromAddress(address)).toBe(expected));

  it('ante la duda no enseña nada de la dirección', () => {
    expect(areaLabelFromAddress('Calle Prueba 7')).toBeNull();
    expect(areaLabelFromAddress('')).toBeNull();
    expect(areaLabelFromAddress('Calle Prueba 7, portal 3, España')).toBeNull();
  });
});
