import { useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

/** Flecha de volver: a la pantalla anterior de GarSer o, si se entró por un enlace, a `fallback`. */
export function useGoBack(fallback: string) {
  const navigate = useNavigate();
  const { key } = useLocation();
  // React Router llama «default» a la primera pantalla de la visita: detrás no hay nada nuestro.
  return useCallback(() => {
    if (key === 'default') navigate(fallback, { replace: true });
    else navigate(-1);
  }, [key, navigate, fallback]);
}
