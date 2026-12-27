import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { supabase } from '../lib/supabase';
import type { Booking } from '../types';
import { fetchBookingMediaMap } from '../utils/bookingMediaService';
import { fetchBookingServiceDetails, type BookingServiceInput } from '../utils/bookingServiceDetails';
import { fetchProfileNames } from '../utils/profileNames';
import { BOOKING_ITEMS_SELECT } from '../utils/bookingServiceLabel';
import { useRefreshOnReturn } from './useRefreshOnReturn';

// Trabajos aceptados del profesional. Es la carga que vivía en GardenerBookings, sin cambios en lo que se pide:
// ahora la comparten la lista y la pantalla de un trabajo (/trabajos/:id, 2026-12-27).

export interface GardenerBookingIncident {
  id: string;
  kind: string;
  description: string;
  status: string;
  gardener_response: string | null;
}

export interface GardenerJob extends Omit<Booking, 'services' | 'client_profile'> {
  services?: { name: string } | null;
  client_profile?: { id: string; full_name: string | null; phone: string | null } | null;
  media_urls?: string[];
  service_input?: BookingServiceInput | null;
  data_input_mode?: string | null;
  /** Incidencia abierta (o resuelta reciente) sobre esta reserva, si la hay. */
  incident?: GardenerBookingIncident | null;
}

export const INCIDENT_KIND_LABELS: Record<string, string> = {
  gardener_no_show: 'El cliente dice que no acudiste',
  service_not_done: 'El cliente dice que no hiciste el trabajo',
  service_incomplete: 'El cliente dice que el trabajo quedó incompleto',
  billing: 'El cliente ha reportado un problema con el cobro',
  behaviour: 'El cliente ha reportado un problema de trato',
  other: 'El cliente ha reportado un problema',
};

/** Sin `bookingId`, todos (sin fotos ni medidas). Con `bookingId`, solo ese y completo. */
export function useGardenerJobs(bookingId?: string) {
  const { user } = useAuth();
  const [bookings, setBookings] = useState<GardenerJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);

  const refresh = useCallback(async () => {
    if (!user?.id) return;
    try {
      const base = supabase
        .from('bookings')
        .select(`*, services(name), ${BOOKING_ITEMS_SELECT}`)
        .eq('gardener_id', user.id);
      const { data: bookingsData, error: bookingsError } = bookingId
        // Un trabajo concreto se enseña en cualquier estado (también si ya se canceló).
        ? await base.eq('id', bookingId)
        : await base
            // 'disputed' incluido: es donde vive la incidencia que el jardinero tiene que poder
            // ver y responder. Sin esto la reserva desaparecía de esta pantalla en cuanto el
            // cliente abría una incidencia bloqueante.
            .in('status', ['confirmed', 'completed', 'disputed'])
            .order('date', { ascending: true })
            .order('start_time', { ascending: true });

      if (bookingsError) throw bookingsError;

      if (bookingsData && bookingsData.length > 0) {
        const clientIds = [...new Set(bookingsData.map((b: any) => b.client_id))];
        // Ver la nota de fetchProfileNames: la consulta por `id` no resolvia ningun nombre.
        const profilesMap = await fetchProfileNames(clientIds);

        const bookingsWithProfiles = bookingsData.map((b: any) => ({
          ...b,
          client_profile: profilesMap[b.client_id] || null
        }));

        const bookingIds = bookingsWithProfiles.map((b: any) => b.id);
        const { data: incidentRows } = await supabase
          .from('booking_incidents')
          .select('id, booking_id, kind, description, status, gardener_response')
          .in('booking_id', bookingIds)
          .in('status', ['open', 'in_review'])
          .order('created_at', { ascending: false });
        const incidentByBooking = new Map<string, GardenerBookingIncident>();
        (incidentRows || []).forEach((row: any) => {
          if (!incidentByBooking.has(row.booking_id)) incidentByBooking.set(row.booking_id, row);
        });

        const withIncident: GardenerJob[] = bookingsWithProfiles.map((booking: any) => ({
          ...booking,
          incident: incidentByBooking.get(booking.id) || null,
        }));
        // La lista no enseña fotos ni medidas: se piden al abrir el trabajo.
        if (!bookingId) {
          setBookings(withIncident);
          setLoadFailed(false);
          return;
        }

        const mediaMap = await fetchBookingMediaMap(
          bookingsWithProfiles.map((b: any) => b.id),
          Object.fromEntries(bookingsWithProfiles.map((b: any) => [b.id, b.notes])),
          {
            statusByBooking: Object.fromEntries(bookingsWithProfiles.map((b: any) => [b.id, b.status])),
          }
        );

        const enriched: GardenerJob[] = await Promise.all(
          withIncident.map(async (booking) => {
            let service_input: BookingServiceInput | null = null;
            try {
              service_input = await fetchBookingServiceDetails(booking.id);
            } catch {
              service_input = null;
            }
            return {
              ...booking,
              media_urls: mediaMap[booking.id] || [],
              service_input,
            };
          })
        );
        setBookings(enriched);
        setLoadFailed(false);
      } else {
        setBookings([]);
        setLoadFailed(false);
      }
    } catch (error) {
      console.error('Error fetching gardener bookings:', error);
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, [user?.id, bookingId]);

  useEffect(() => { void refresh(); }, [refresh]);
  // R-03: recarga al volver a la app (no enseña el indicador de carga al repetir, así que no parpadea).
  useRefreshOnReturn(refresh, { enabled: !!user });

  return { jobs: bookings, loading, loadFailed, refresh, userId: user?.id };
}
