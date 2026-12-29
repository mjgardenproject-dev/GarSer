import { useCallback, useEffect, useRef } from 'react';

const MARK = 'garserBack';
const marked = () => Boolean((window.history.state as Record<string, unknown> | null)?.[MARK]);
const push = () => window.history.pushState({ ...window.history.state, [MARK]: true }, '');

/**
 * El botón «atrás» del móvil hace lo mismo que la flecha o la X de la pantalla. Mientras `active`, hay un paso de
 * más en el historial: al darle a «atrás» se gasta ese paso (no se sale) y se llama a `onBack`, que decide —puede
 * preguntar por los cambios sin guardar—.
 *
 * Devuelve `leave(irse)`: para salir de la pantalla desde `onBack`, quita antes ese paso de más.
 */
export function useBackGuard(active: boolean, onBack: () => void) {
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;
  const activeRef = useRef(false);
  const leavingRef = useRef(false);

  useEffect(() => {
    if (!active) return;
    activeRef.current = true;
    leavingRef.current = false;
    if (!marked()) push();
    const onPop = () => {
      if (leavingRef.current || marked()) return;
      onBackRef.current();
      // Si sigue abierto (está preguntando por los cambios), el siguiente «atrás» tampoco puede salirse.
      window.setTimeout(() => {
        if (activeRef.current && !leavingRef.current && !marked()) push();
      }, 0);
    };
    window.addEventListener('popstate', onPop);
    return () => {
      window.removeEventListener('popstate', onPop);
      activeRef.current = false;
      // Tras este pintado: si se ha ido a otra pantalla, la entrada ya no es la nuestra y no se toca.
      window.setTimeout(() => {
        if (!activeRef.current && !leavingRef.current && marked()) window.history.back();
      }, 0);
    };
  }, [active]);

  return useCallback((go: () => void) => {
    if (!marked()) { go(); return; }
    leavingRef.current = true;
    window.addEventListener('popstate', () => go(), { once: true });
    window.history.back();
  }, []);
}
