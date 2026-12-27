import React from 'react';

/** Filas «dato: valor» de la pantalla de una solicitud o de un trabajo. */
const WorkFacts: React.FC<{ rows: Array<[label: string, value: React.ReactNode]> }> = ({ rows }) => (
  <dl className="divide-y divide-gray-200 border-y border-gray-200">
    {rows.filter(([, value]) => value !== null && value !== undefined && value !== '').map(([label, value]) => (
      <div key={label} className="flex items-start justify-between gap-4 py-3 text-base">
        <dt className="shrink-0 text-gray-600">{label}</dt>
        <dd className="min-w-0 break-words text-right font-semibold text-gray-900">{value}</dd>
      </div>
    ))}
  </dl>
);

export default WorkFacts;
