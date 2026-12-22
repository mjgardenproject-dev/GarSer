import React, { useEffect, useState } from 'react';
import { MapPin, Star } from 'lucide-react';
import BottomSheet from '../common/BottomSheet';
import ReviewList from '../reviews/ReviewList';
import { supabase } from '../../lib/supabase';
import { formatShortDate } from '../../utils/providerLink';
import type { QuoteProviderCandidate } from '../../utils/quoteRequestService';

export interface QuoteProviderOption extends QuoteProviderCandidate {
  name: string;
  avatarUrl: string | null;
  isCompany: boolean;
  rating: number | null;
  ratingCount: number;
}

/** Añade nombre, foto y valoraciones (públicas) a los profesionales que ha dado el servidor. */
export async function describeQuoteProviders(candidates: QuoteProviderCandidate[]): Promise<QuoteProviderOption[]> {
  if (candidates.length === 0) return [];
  const { data, error } = await supabase
    .from('public_gardener_directory')
    .select('user_id, full_name, avatar_url, rating_average, rating_count, provider_kind')
    .in('user_id', candidates.map((candidate) => candidate.providerId));
  if (error) throw error;
  const rows = new Map(((data || []) as Array<Record<string, unknown>>).map((row) => [String(row.user_id), row]));
  return candidates.flatMap((candidate) => {
    const row = rows.get(candidate.providerId);
    return row ? [{
      ...candidate,
      name: String(row.full_name || 'Profesional'),
      avatarUrl: (row.avatar_url as string | null) || null,
      isCompany: row.provider_kind === 'company',
      rating: row.rating_average ? Number(row.rating_average) : null,
      ratingCount: Number(row.rating_count || 0),
    }] : [];
  });
}

const Avatar: React.FC<{ option: QuoteProviderOption }> = ({ option }) => {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [option.avatarUrl]);
  return option.avatarUrl && !broken
    ? <img src={option.avatarUrl} alt="" onError={() => setBroken(true)} width={48} height={48} className="h-12 w-12 shrink-0 rounded-full object-cover" />
    : <span aria-hidden="true" className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-green-100 font-bold text-green-700">{option.name.charAt(0)}</span>;
};

interface Props {
  options: QuoteProviderOption[];
  selectedId: string;
  onSelect: (id: string) => void;
}

/** Elegir a UN profesional para pedirle presupuesto: sin precio, porque todavía no lo hay. */
const QuoteProviderList: React.FC<Props> = ({ options, selectedId, onSelect }) => {
  const [reviewsFor, setReviewsFor] = useState<QuoteProviderOption | null>(null);
  return (
    <>
      <div role="radiogroup" aria-label="Profesionales" className="space-y-3">
        {options.map((option) => {
          const selected = option.providerId === selectedId;
          return (
            <div key={option.providerId} className={`rounded-2xl border-2 bg-white transition-colors ${selected ? 'border-green-600 bg-green-50' : 'border-gray-200'}`}>
              <button
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => onSelect(option.providerId)}
                className="flex w-full items-center gap-3 rounded-2xl p-4 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500 focus-visible:ring-offset-2 [touch-action:manipulation]"
              >
                <Avatar option={option} />
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="truncate font-semibold text-gray-900">{option.name}</span>
                    {option.isCompany && <span className="shrink-0 rounded-full bg-gray-100 px-2 py-0.5 text-xs font-semibold text-gray-600">Empresa</span>}
                  </span>
                  <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-gray-600">
                    <span className="inline-flex items-center gap-1">
                      <Star aria-hidden="true" className="h-3.5 w-3.5 fill-current text-yellow-400" />
                      {option.rating ? `${option.rating.toFixed(1).replace('.', ',')} (${option.ratingCount})` : 'Nuevo'}
                    </span>
                    {option.distanceKm !== null && (
                      <span className="inline-flex items-center gap-1">
                        <MapPin aria-hidden="true" className="h-3.5 w-3.5 text-gray-400" />
                        {option.distanceKm < 1 ? 'A menos de 1 km' : `A ${Math.round(option.distanceKm)} km`}
                      </span>
                    )}
                  </span>
                  <span className="mt-1 block text-sm text-gray-600">Con huecos desde el {formatShortDate(option.earliestDate)}</span>
                </span>
                <span aria-hidden="true" className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 ${selected ? 'border-green-600' : 'border-gray-300'}`}>
                  {selected && <span className="h-3 w-3 rounded-full bg-green-600" />}
                </span>
              </button>
              {option.ratingCount > 0 && (
                <button
                  type="button"
                  onClick={() => setReviewsFor(option)}
                  className="-mt-2 mb-1 ml-[4.25rem] inline-flex min-h-[44px] items-center rounded-lg px-2 text-sm font-medium text-green-700 underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500 [touch-action:manipulation]"
                >
                  Ver reseñas
                </button>
              )}
            </div>
          );
        })}
      </div>
      <BottomSheet open={Boolean(reviewsFor)} onClose={() => setReviewsFor(null)} title={`Reseñas de ${reviewsFor?.name || ''}`}>
        {reviewsFor && <ReviewList gardenerId={reviewsFor.providerId} gardenerName={reviewsFor.name} />}
      </BottomSheet>
    </>
  );
};

export const QuoteProviderSkeleton: React.FC = () => (
  <div className="space-y-3" aria-busy="true" aria-label="Buscando profesionales">
    {[0, 1, 2].map((item) => <div key={item} className="h-[104px] animate-pulse rounded-2xl border-2 border-gray-200 bg-white" />)}
  </div>
);

export default QuoteProviderList;
