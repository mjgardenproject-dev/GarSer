/** Notas del cliente sin la lista de direcciones de fotos que se guardaba dentro del texto. */
export const clientNotes = (notes: string | null | undefined): string =>
  (notes || '').replace(/Fotos:\n(https?:\/\/[^\s]+[\n]?)+/g, '').trim();
