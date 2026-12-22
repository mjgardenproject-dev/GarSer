/**
 * La zona de una dirección («Marbella, Málaga») sin la calle ni el número: es lo que ve el profesional
 * antes de que haya reserva. Ante la duda se enseña de menos: si no se reconoce una población, null.
 */
const COUNTRY = /^(españa|spain|es)$/i;

export function areaLabelFromAddress(address: string): string | null {
  const parts = String(address || '').split(',').map((part) => part.trim()).filter((part) => part && !COUNTRY.test(part));
  if (parts.length < 2) return null;
  const coded = parts.findIndex((part, index) => index > 0 && /^\d{5}\s+\S/.test(part));
  const rest = (coded >= 0 ? parts.slice(coded) : parts.slice(1).filter((part) => !/^\d{5}$/.test(part)))
    .map((part) => part.replace(/^\d{5}\s+/, '').trim());
  // Lo que lleve cifras (portal, piso, parcela) no es una población.
  const places = rest.filter((part) => part && !/\d/.test(part));
  const label = Array.from(new Set(places)).slice(-2).join(', ');
  return label || null;
}
