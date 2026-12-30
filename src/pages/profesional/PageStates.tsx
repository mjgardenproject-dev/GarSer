import React from 'react';
import { Loader2 } from 'lucide-react';

export const PageSpinner: React.FC = () => <Loader2 className="mx-auto mt-16 h-8 w-8 animate-spin text-emerald-700" aria-label="Cargando" />;

export const LoadError: React.FC<{ text: string; onRetry: () => unknown }> = ({ text, onRetry }) => (
  <div role="alert" className="rounded-2xl border border-red-200 bg-red-50 p-4 text-base text-red-800">
    <p>{text}</p>
    <button type="button" onClick={() => void onRetry()} className="mt-1 min-h-11 font-semibold underline">Reintentar</button>
  </div>
);
