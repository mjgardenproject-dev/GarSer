import React from 'react';
import FoldSection from '../common/FoldSection';

interface SurchargesSectionProps {
  /** El valor de cada recargo. Cuentan como activos los mayores que 0. */
  values: unknown[];
  /** Los recargos sin rellenar. Un 0 vale; una casilla vacía no deja guardar. */
  missing?: number;
  children: React.ReactNode;
}

export const surchargesSummary = (values: unknown[]): string => {
  const active = values.filter((value) => Number(value) > 0).length;
  if (active === 0) return 'No cobras ninguno';
  return active === 1 ? '1 activo' : `${active} activos`;
};

/** «Recargos (opcional)»: plegado, con cuántos hay activos. Si falta alguno por rellenar, se abre y lo dice. */
const SurchargesSection: React.FC<SurchargesSectionProps> = ({ values, missing = 0, children }) => (
  <FoldSection
    title="Recargos (opcional)"
    summary={surchargesSummary(values)}
    alert={missing > 0 ? `${missing === 1 ? 'Falta 1 casilla' : `Faltan ${missing} casillas`}. Pon 0 en lo que no cobres.` : null}
  >
    {children}
  </FoldSection>
);

export default SurchargesSection;
