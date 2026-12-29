import { isQuoteMode, readQuoteConfig, type QuoteModeService } from '../shared/quoteModeCore';
import { getPrecioPorHora, isPerHourPricing } from './hourlyPricing';

// El precio de un servicio en una línea, para la lista de «Servicios y precios». Solo LEE la configuración
// guardada: el precio de cada reserva lo sigue calculando el motor.

const euros = (value: number) =>
  new Intl.NumberFormat('es-ES', { minimumFractionDigits: Number.isInteger(value) ? 0 : 2, maximumFractionDigits: 2 }).format(value);

/** Todos los números mayores que 0 que haya dentro, a cualquier profundidad. */
const positives = (value: unknown): number[] => {
  if (value && typeof value === 'object') return Object.values(value).flatMap(positives);
  if (value === '' || value === null || value === undefined) return [];
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? [number] : [];
};

const fromLowest = (value: unknown, unit: string): string | null => {
  const prices = positives(value);
  if (prices.length === 0) return null;
  const lowest = Math.min(...prices);
  return `${prices.some((price) => price !== lowest) ? 'Desde ' : ''}${euros(lowest)} €/${unit}`;
};

const pick = (source: Record<string, unknown> | undefined, keys: string[]) => keys.map((key) => source?.[key]);

/** «0,60 €/m²», «Desde 25 €/árbol», «30 €/hora»… o `null` si todavía no hay un precio que enseñar. */
export function servicePriceSummary(
  service: QuoteModeService & { name: string },
  rawConfig: unknown,
  quoteConfig?: unknown,
): string | null {
  if (isQuoteMode(service)) {
    const quote = readQuoteConfig(quoteConfig);
    return quote ? `${euros(quote.hourly_rate)} €/hora` : null;
  }
  if (!rawConfig || typeof rawConfig !== 'object') return null;
  const config = rawConfig as Record<string, any>;
  // Árboles y desbroce solo se cobran por cantidad.
  const palms = service.name === 'Poda de palmeras';
  if (!['Poda de árboles', 'Desbroce de malas hierbas'].includes(service.name)
    && isPerHourPricing(config, { allowLegacyYieldCalculation: palms })) {
    const rate = getPrecioPorHora(config);
    return rate > 0 ? `${euros(rate)} €/hora` : null;
  }
  switch (service.name) {
    case 'Corte de césped': return fromLowest(config.price_per_m2, 'm²');
    case 'Desbroce de malas hierbas': return fromLowest(config.precio_desbroce_m2, 'm²');
    case 'Poda de plantas y arbustos': return fromLowest(config.prices_per_m2, 'm²');
    // La banda alta solo cuenta si el profesional la tiene activada.
    case 'Poda de setos':
      return fromLowest(pick(config.pricing_matrix, config.specialist_enabled === false ? ['0-2m', '2-4m'] : ['0-2m', '2-4m', '4-6m']), 'm');
    case 'Poda de árboles': return fromLowest([config.formacion, config.estructural], 'árbol');
    // Solo las especies que ofrece; sin esa lista (configuraciones antiguas), todas las que tengan precio.
    case 'Poda de palmeras':
      return fromLowest(Array.isArray(config.selected_species) ? pick(config.height_prices, config.selected_species) : config.height_prices, 'palmera');
    // Cada zona se cobra en su unidad (m², metro, árbol…): un «desde» mezclaría cosas distintas.
    case 'Servicios fitosanitarios': {
      const lawn = fromLowest([config.detailed_pricing?.cesped?.preventivo, config.detailed_pricing?.cesped?.curativo], 'm²');
      return lawn ? `Césped: ${lawn.charAt(0).toLowerCase()}${lawn.slice(1)}` : null;
    }
    default: return null;
  }
}
