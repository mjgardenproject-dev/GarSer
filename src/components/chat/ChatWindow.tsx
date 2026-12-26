import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { Send, MessageCircle, X, ImagePlus, Euro, ChevronUp, WifiOff, Loader2, Check, CheckCheck, Clock } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { format, parseISO, isToday, isYesterday, isSameDay } from 'date-fns';
import { es } from 'date-fns/locale';
import toast from 'react-hot-toast';
import { isWithinArrivalWindow } from '../../utils/onSitePriceChange';
import { proposeBookingPriceChange, respondBookingPriceChange, PriceChangeStatus } from '../../utils/bookingPriceChangeService';
import { reportBookingEvent } from '../../utils/bookingTelemetry';
import { formatEuro, getBookingAmounts } from '../../shared/bookingAmounts';
import {
  ChatMessage,
  ChatParticipants,
  ThreadSubscription,
  fetchMessagesPage,
  fetchMessagesSince,
  fetchParticipants,
  fetchPeerReadCursor,
  markThreadRead,
  sendChatMessage,
  subscribeToThread,
} from '../../utils/chatService';

interface ChatWindowProps {
  bookingId: string;
  isOpen: boolean;
  onClose: () => void;
  otherUserName: string;
}

type BookingChatMeta = {
  id: string;
  client_id: string;
  gardener_id: string;
  status: string;
  total_price: number;
  management_fee?: number | null;
  management_fee_source?: string | null;
  price_change_status?: PriceChangeStatus | null;
  proposed_total_price?: number | null;
  proposed_price_reason?: string | null;
  proposed_price_expires_at?: string | null;
  // D5: para poder mostrar/proponer el cambio de duración junto al de precio.
  duration_hours?: number | null;
  date?: string | null;
  start_time?: string | null;
  end_date?: string | null;
  gardener_finished_at?: string | null;
  proposed_duration_hours?: number | null;
  /** F7: trabajo de equipo o de varios días (su duración no se cambia). */
  labour_hours?: number | null;
  pricing_context?: {
    service_type?: string;
    allows_price_change?: boolean;
  } | null;
};

/** D5 — "10:00" + 3h => "13:00". Solo para mostrar la hora de fin propuesta en el chat. */
const addHoursToTime = (startTime?: string | null, hours?: number | null): string | null => {
  if (!startTime || !hours || hours <= 0) return null;
  const [h, m] = startTime.split(':').map(Number);
  if (!Number.isFinite(h)) return null;
  const totalMinutes = h * 60 + (Number.isFinite(m) ? m : 0) + hours * 60;
  const endHour = Math.floor(totalMinutes / 60) % 24;
  const endMinute = totalMinutes % 60;
  return `${String(endHour).padStart(2, '0')}:${String(endMinute).padStart(2, '0')}`;
};

// Separador de día entre mensajes ("Hoy", "Ayer", "12 de julio")
const dayLabel = (iso: string): string => {
  const d = parseISO(iso);
  if (isToday(d)) return 'Hoy';
  if (isYesterday(d)) return 'Ayer';
  return format(d, "d 'de' MMMM", { locale: es });
};

const ChatWindow: React.FC<ChatWindowProps> = ({ bookingId, isOpen, onClose, otherUserName }) => {
  const { user } = useAuth();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [participants, setParticipants] = useState<ChatParticipants | null>(null);
  const [bookingMeta, setBookingMeta] = useState<BookingChatMeta | null>(null);
  const [peerReadAt, setPeerReadAt] = useState<string | null>(null);
  const [connected, setConnected] = useState(true);
  const [peerTyping, setPeerTyping] = useState(false);
  const [peerOnline, setPeerOnline] = useState(false);

  const [newMessage, setNewMessage] = useState('');
  const [sending, setSending] = useState(false);
  const [selectedImage, setSelectedImage] = useState<File | null>(null);
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string | null>(null);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);

  const [showPricePanel, setShowPricePanel] = useState(false);
  const [proposalPrice, setProposalPrice] = useState('');
  const [proposalReason, setProposalReason] = useState('');
  // D5: opcional — vacío significa "no propongo cambio de duración".
  const [proposalDuration, setProposalDuration] = useState('');
  const [priceActionLoading, setPriceActionLoading] = useState(false);

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const messageIdsRef = useRef<Set<string>>(new Set());
  const threadSubRef = useRef<ThreadSubscription | null>(null);
  const lastMessageAtRef = useRef<string | null>(null);
  const hadDisconnectRef = useRef(false);
  const lastTypingSentRef = useRef(0);
  const typingHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onlineIdsRef = useRef<string[]>([]);

  const isGardener = !!(user && bookingMeta && bookingMeta.gardener_id === user.id);
  const isClient = !!(user && bookingMeta && bookingMeta.client_id === user.id);
  const peerId = user && bookingMeta
    ? (isGardener ? bookingMeta.client_id : bookingMeta.gardener_id)
    : null;
  // El callback de Realtime se crea antes de conocer al otro participante: ref para no capturar null
  const peerIdRef = useRef<string | null>(null);
  peerIdRef.current = peerId;

  const hasPendingPriceProposal = bookingMeta?.price_change_status === 'pending_client_acceptance';
  // Con la reserva confirmada solo al llegar (y ahí también en palmeras): utils/onSitePriceChange.
  const onSite = bookingMeta?.status === 'confirmed';
  const canGardenerProposePrice = !!(
    isGardener && !hasPendingPriceProposal && bookingMeta && (
      onSite
        ? isWithinArrivalWindow(bookingMeta)
        : bookingMeta.status === 'pending' &&
          (bookingMeta.pricing_context?.service_type !== 'palm_pruning' || bookingMeta.pricing_context?.allows_price_change === true)
    )
  );

  const scrollToBottom = useCallback((smooth = true) => {
    messagesEndRef.current?.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto' });
  }, []);

  // Añade mensajes deduplicando por id (fetch inicial + Realtime + optimistas pueden solaparse)
  const appendMessage = useCallback((incoming: ChatMessage) => {
    if (!incoming.pending && (!lastMessageAtRef.current || incoming.created_at > lastMessageAtRef.current)) {
      lastMessageAtRef.current = incoming.created_at;
    }
    setMessages((prev) => {
      if (messageIdsRef.current.has(incoming.id)) return prev;
      messageIdsRef.current.add(incoming.id);
      // Si es la confirmación de un optimista nuestro, lo sustituye
      const withoutPending = prev.filter(
        (m) => !(m.pending && m.sender_id === incoming.sender_id && m.message === incoming.message)
      );
      return [...withoutPending, incoming];
    });
  }, []);

  const refreshBookingMeta = useCallback(async () => {
    const { data, error } = await supabase
      .from('bookings')
      .select('id, client_id, gardener_id, status, total_price, management_fee, management_fee_source, price_change_status, proposed_total_price, proposed_price_reason, proposed_price_expires_at, duration_hours, date, start_time, end_date, gardener_finished_at, proposed_duration_hours, labour_hours, pricing_context')
      .eq('id', bookingId)
      .single();
    if (!error && data) setBookingMeta(data as BookingChatMeta);
  }, [bookingId]);

  const refreshPeerCursor = useCallback(async (peer: string | null) => {
    if (!peer) return;
    const cursor = await fetchPeerReadCursor(bookingId, peer);
    setPeerReadAt(cursor);
  }, [bookingId]);

  // Carga inicial + suscripciones
  useEffect(() => {
    if (!isOpen || !bookingId || !user?.id) return;
    let cancelled = false;
    messageIdsRef.current = new Set();
    lastMessageAtRef.current = null;
    hadDisconnectRef.current = false;

    (async () => {
      try {
        const [page, parts] = await Promise.all([
          fetchMessagesPage(bookingId),
          fetchParticipants(bookingId),
        ]);
        if (cancelled) return;
        page.messages.forEach((m) => messageIdsRef.current.add(m.id));
        const newest = page.messages[page.messages.length - 1];
        if (newest && (!lastMessageAtRef.current || newest.created_at > lastMessageAtRef.current)) {
          lastMessageAtRef.current = newest.created_at;
        }
        setMessages(page.messages);
        setHasMore(page.hasMore);
        setParticipants(parts);
        await refreshBookingMeta();
        await markThreadRead(bookingId, user.id);
      } catch (error) {
        console.error('Error inicializando el chat:', error);
        toast.error('No se pudo cargar el chat');
      }
    })();

    const sub = subscribeToThread(bookingId, user.id, {
      onMessage: (msg) => {
        appendMessage(msg);
        if (msg.sender_id !== user.id) {
          // El mensaje del otro sustituye a su "escribiendo…"
          setPeerTyping(false);
          // Estamos con el hilo abierto: lo leído se actualiza al momento
          markThreadRead(bookingId, user.id);
        }
      },
      onReadCursorChange: () => {
        const peer = peerIdRef.current;
        if (peer) refreshPeerCursor(peer);
      },
      onStatusChange: (ok) => {
        setConnected(ok);
        if (ok && hadDisconnectRef.current) {
          // Reconexión: recuperar lo que llegó mientras no había canal
          const since = lastMessageAtRef.current;
          (async () => {
            try {
              if (since) {
                const missed = await fetchMessagesSince(bookingId, since);
                missed.forEach(appendMessage);
              }
              await refreshBookingMeta();
              const peer = peerIdRef.current;
              if (peer) await refreshPeerCursor(peer);
            } catch {
              // Si el catch-up falla, la siguiente apertura recarga el hilo completo
            }
          })();
        }
        if (!ok) hadDisconnectRef.current = true;
      },
      onPeerTyping: () => {
        setPeerTyping(true);
        if (typingHideTimerRef.current) clearTimeout(typingHideTimerRef.current);
        typingHideTimerRef.current = setTimeout(() => setPeerTyping(false), 3500);
      },
      onPresenceChange: (ids) => {
        onlineIdsRef.current = ids;
        const peer = peerIdRef.current;
        setPeerOnline(!!peer && ids.includes(peer));
      },
    });
    threadSubRef.current = sub;

    const bookingChannel = supabase
      .channel(`booking_meta_${bookingId}`)
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'bookings', filter: `id=eq.${bookingId}` },
        (payload: { new?: Partial<BookingChatMeta> }) => {
          if (payload?.new) {
            setBookingMeta((prev) => ({ ...(prev || ({ id: bookingId } as BookingChatMeta)), ...payload.new }));
          }
        }
      )
      .subscribe();

    return () => {
      cancelled = true;
      threadSubRef.current = null;
      if (typingHideTimerRef.current) clearTimeout(typingHideTimerRef.current);
      sub.unsubscribe();
      supabase.removeChannel(bookingChannel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, bookingId, user?.id]);

  // Cursor del otro participante cuando ya conocemos quién es
  useEffect(() => {
    if (isOpen && peerId) {
      refreshPeerCursor(peerId);
      // La presencia pudo llegar antes de saber quién es el otro participante
      setPeerOnline(onlineIdsRef.current.includes(peerId));
    }
  }, [isOpen, peerId, refreshPeerCursor]);

  // Con el chat abierto, la página de fondo no debe poder hacer scroll (móvil)
  useEffect(() => {
    if (!isOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [isOpen]);

  // Botón atrás del móvil: cierra el chat, no la página.
  //
  // La entrada del historial se empuja solo si no la hemos empujado ya. Antes se empujaba
  // siempre y la limpieza del efecto hacía `history.back()`: como React monta los efectos dos
  // veces en desarrollo, ese `back()` disparaba un `popstate` que llegaba cuando el segundo
  // listener ya estaba puesto y cerraba el chat solo, nada más abrirlo. Consultar el estado
  // real del historial hace el efecto idempotente sin depender de cuántas veces se monte.
  useEffect(() => {
    if (!isOpen) return;
    if (window.history.state?.garserChat !== bookingId) {
      window.history.pushState({ garserChat: bookingId }, '');
    }
    const onPopState = () => onCloseRef.current();
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [isOpen, bookingId]);

  // Mantener el final visible al llegar mensajes y cuando el teclado cambia el viewport
  useEffect(() => {
    scrollToBottom(messages.length > 0);
  }, [messages.length, scrollToBottom]);

  useEffect(() => {
    if (!isOpen) return;
    const vv = window.visualViewport;
    if (!vv) return;
    const onResize = () => scrollToBottom(false);
    vv.addEventListener('resize', onResize);
    return () => vv.removeEventListener('resize', onResize);
  }, [isOpen, scrollToBottom]);

  // Previsualización de la imagen seleccionada
  useEffect(() => {
    if (!selectedImage) {
      setImagePreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(selectedImage);
    setImagePreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [selectedImage]);

  const loadOlderMessages = async () => {
    if (loadingOlder || messages.length === 0) return;
    setLoadingOlder(true);
    try {
      const container = scrollContainerRef.current;
      const prevHeight = container?.scrollHeight || 0;
      const oldest = messages.find((m) => !m.pending);
      const page = await fetchMessagesPage(bookingId, oldest?.created_at);
      page.messages.forEach((m) => messageIdsRef.current.add(m.id));
      setMessages((prev) => [...page.messages, ...prev]);
      setHasMore(page.hasMore);
      // Mantener la posición de scroll tras insertar arriba
      requestAnimationFrame(() => {
        if (container) container.scrollTop = container.scrollHeight - prevHeight;
      });
    } catch {
      toast.error('No se pudieron cargar mensajes anteriores');
    } finally {
      setLoadingOlder(false);
    }
  };

  const autosizeTextarea = () => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 112)}px`;
  };

  // "Escribiendo…" al otro lado, como mucho una señal cada 2 s
  const notifyTyping = () => {
    const now = Date.now();
    if (now - lastTypingSentRef.current < 2000) return;
    lastTypingSentRef.current = now;
    threadSubRef.current?.sendTyping();
  };

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const text = newMessage.trim();
    if ((!text && !selectedImage) || !user || sending) return;

    const image = selectedImage;
    const optimistic: ChatMessage = {
      id: `pending-${Date.now()}`,
      booking_id: bookingId,
      sender_id: user.id,
      message: text || (image ? 'Imagen' : ''),
      image_url: imagePreviewUrl,
      created_at: new Date().toISOString(),
      pending: true,
    };

    // Envío optimista: el mensaje aparece al instante y se reconcilia al confirmar
    setMessages((prev) => [...prev, optimistic]);
    setNewMessage('');
    setSelectedImage(null);
    if (textareaRef.current) textareaRef.current.style.height = 'auto';
    setSending(true);

    try {
      const saved = await sendChatMessage({ bookingId, senderId: user.id, text, imageFile: image });
      setMessages((prev) => prev.map((m) => (m.id === optimistic.id ? saved : m)));
      messageIdsRef.current.add(saved.id);
      if (!lastMessageAtRef.current || saved.created_at > lastMessageAtRef.current) {
        lastMessageAtRef.current = saved.created_at;
      }
    } catch (error) {
      console.error('Error sending message:', error);
      setMessages((prev) => prev.filter((m) => m.id !== optimistic.id));
      setNewMessage(text);
      setSelectedImage(image || null);
      toast.error('No se pudo enviar el mensaje');
    } finally {
      setSending(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const submitPriceProposal = async () => {
    if (!user || !bookingMeta) return;
    if (!canGardenerProposePrice) {
      toast.error(onSite ? 'Con la reserva aceptada, el precio solo se corrige al llegar.' : 'Solo puedes proponer ajuste en palmeras del último rango abierto.');
      return;
    }
    // H-40: se puede cambiar solo la duración; el precio se queda como está.
    if (proposalPrice.trim() === '' && proposalDuration.trim() === '') {
      toast.error('Escribe un nuevo precio, una nueva duración o las dos cosas.');
      return;
    }
    const value = proposalPrice.trim() === '' ? Number(bookingMeta.total_price) : Number(proposalPrice);
    if (!(value > 0)) {
      toast.error('Introduce un precio válido');
      return;
    }
    // D5: opcional. Vacío = sin cambio de duración. Si se rellena, tiene que ser un entero
    // 1-12 — la RPC valida lo mismo, esto es solo para no hacer un viaje de red en vano.
    let durationValue: number | undefined;
    if (proposalDuration.trim() !== '') {
      durationValue = Number(proposalDuration);
      if (!Number.isInteger(durationValue) || durationValue < 1 || durationValue > 12) {
        toast.error('La nueva duración debe ser un número entero de horas, entre 1 y 12');
        return;
      }
    }
    if (onSite && !proposalReason.trim()) {
      toast.error('Explica al cliente qué es distinto de lo que reservó.');
      return;
    }
    setPriceActionLoading(true);
    try {
      await proposeBookingPriceChange({
        bookingId,
        proposedTotalPrice: value,
        reason: proposalReason,
        operationId: crypto.randomUUID(),
        proposedDurationHours: durationValue,
      });
      toast.success('Propuesta de precio enviada');
      setProposalPrice('');
      setProposalReason('');
      setProposalDuration('');
      setShowPricePanel(false);
      await refreshBookingMeta();
    } catch (error: any) {
      toast.error(error?.message || 'No se pudo proponer el nuevo precio');
    } finally {
      setPriceActionLoading(false);
    }
  };

  const respondToPriceProposal = async (accept: boolean) => {
    if (!user || !bookingMeta) return;
    setPriceActionLoading(true);
    try {
      await respondBookingPriceChange({
        bookingId,
        accept,
        operationId: crypto.randomUUID(),
      });
      reportBookingEvent('info', {
        event: 'booking.price_discrepancy_resolved',
        context: { bookingId, resolution: accept ? 'accepted' : 'rejected' },
      });
      toast.success(accept ? 'Propuesta aceptada' : 'Propuesta rechazada');
      await refreshBookingMeta();
    } catch (error: any) {
      toast.error(error?.message || 'No se pudo responder a la propuesta');
    } finally {
      setPriceActionLoading(false);
    }
  };

  const headerName = useMemo(() => {
    if (participants && peerId && participants.names[peerId]) return participants.names[peerId];
    return otherUserName;
  }, [participants, peerId, otherUserName]);

  const closeChat = () => {
    if (window.history.state?.garserChat === bookingId) {
      window.history.back();
    }
    onClose();
  };

  if (!isOpen) return null;

  return (
    // z-[60]: por encima del BottomNav (z-50), que tapaba el cuadro de escribir en móvil.
    // h-full en vez de 100dvh: el alto lo fija el overlay (inset-0), sin desajustes de
    // viewport en navegadores móviles que dejaban ver la página de fondo por debajo.
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-[60] p-0 sm:p-4">
      <div className="bg-white rounded-none sm:rounded-2xl shadow-xl w-full max-w-md h-full sm:h-[600px] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between gap-2 px-4 py-3 pt-[calc(0.75rem+env(safe-area-inset-top))] border-b border-gray-200">
          <div className="flex items-center min-w-0">
            <MessageCircle className="w-5 h-5 text-green-600 mr-2 shrink-0" />
            <div className="min-w-0">
              <h3 className="font-semibold text-gray-900 truncate leading-tight">{headerName}</h3>
              {(peerTyping || peerOnline) && (
                <p className={`text-xs leading-tight truncate ${peerTyping ? 'text-green-600' : 'text-gray-500'}`}>
                  {peerTyping ? 'escribiendo…' : 'en línea'}
                </p>
              )}
            </div>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {canGardenerProposePrice && (
              <button
                onClick={() => setShowPricePanel((v) => !v)}
                className={`p-2 rounded-lg transition-colors ${showPricePanel ? 'bg-blue-100 text-blue-700' : 'text-gray-500 hover:bg-gray-100'}`}
                aria-label="Proponer cambio de precio"
              >
                <Euro className="w-5 h-5" />
              </button>
            )}
            <button
              onClick={closeChat}
              className="p-2 rounded-lg text-gray-400 hover:text-gray-600 hover:bg-gray-100 transition-colors"
              aria-label="Cerrar chat"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {!connected && (
          <div className="flex items-center justify-center gap-2 py-1.5 bg-amber-50 border-b border-amber-200 text-amber-800 text-xs">
            <WifiOff className="w-3.5 h-3.5" />
            Reconectando…
          </div>
        )}

        {/* Propuesta de precio pendiente: fija bajo el header, con acciones para el cliente */}
        {hasPendingPriceProposal && bookingMeta && (
          <div className="px-4 py-3 border-b border-amber-200 bg-amber-50">
            <p className="text-sm font-medium text-amber-900">
              Propuesta de nuevo precio del servicio: {formatEuro(bookingMeta.proposed_total_price)}
            </p>
            {/* D5: la propuesta puede traer también un cambio de duración (solo la hora de
                fin se mueve; el inicio nunca cambia). */}
            {bookingMeta.proposed_duration_hours != null
              && bookingMeta.proposed_duration_hours !== bookingMeta.duration_hours && (
              <p className="text-xs text-amber-800 mt-0.5">
                Nueva duración: {bookingMeta.proposed_duration_hours} h
                {addHoursToTime(bookingMeta.start_time, bookingMeta.proposed_duration_hours) && (
                  <> (fin a las {addHoursToTime(bookingMeta.start_time, bookingMeta.proposed_duration_hours)})</>
                )}
                {bookingMeta.duration_hours != null && <> — antes {bookingMeta.duration_hours} h</>}.
              </p>
            )}
            {/* Solo al cliente: es el único para quien el total difiere del precio del servicio. */}
            {isClient && (
              <p className="text-xs text-amber-800 mt-0.5">
                El total de tu reserva pasaría a{' '}
                {formatEuro(
                  getBookingAmounts({ ...bookingMeta, total_price: bookingMeta.proposed_total_price }).clientTotal,
                )}
                .{getBookingAmounts(bookingMeta).feeIsKnown ? ' Los gastos de gestión ya abonados no cambian.' : ''}
              </p>
            )}
            {bookingMeta.proposed_price_reason && (
              <p className="text-xs text-amber-800 mt-0.5">{bookingMeta.proposed_price_reason}</p>
            )}
            {bookingMeta.proposed_price_expires_at && (
              <p className="text-xs text-amber-700 mt-0.5">
                Válida hasta {format(parseISO(bookingMeta.proposed_price_expires_at), 'dd/MM HH:mm', { locale: es })}
              </p>
            )}
            {isClient && onSite && (
              <p className="text-xs text-amber-800 mt-0.5">
                Si no lo aceptas, el precio no cambia, pero el profesional puede decidir no hacer el trabajo.
              </p>
            )}
            {isClient ? (
              <div className="flex gap-2 mt-2">
                <button
                  onClick={() => respondToPriceProposal(true)}
                  disabled={priceActionLoading}
                  className="flex-1 py-2.5 rounded-lg bg-emerald-700 text-white text-sm font-semibold hover:bg-emerald-800 disabled:opacity-60 transition-colors"
                >
                  Aceptar
                </button>
                <button
                  onClick={() => respondToPriceProposal(false)}
                  disabled={priceActionLoading}
                  className="flex-1 py-2.5 rounded-lg bg-white border border-amber-300 text-amber-900 text-sm font-semibold hover:bg-amber-100 disabled:opacity-60 transition-colors"
                >
                  Rechazar
                </button>
              </div>
            ) : (
              <p className="text-xs text-amber-700 mt-1.5">A la espera de la respuesta del cliente.</p>
            )}
          </div>
        )}

        {/* Panel del jardinero para proponer precio (desde el botón € del header) */}
        {showPricePanel && canGardenerProposePrice && (
          <div className="px-4 py-3 border-b border-blue-200 bg-blue-50">
            <p className="text-xs text-blue-800 mb-2 font-medium">Proponer cambio de precio</p>
            <div className="flex gap-2 mb-2">
              <input
                type="number"
                min="0"
                step="0.01"
                inputMode="decimal"
                value={proposalPrice}
                onChange={(e) => setProposalPrice(e.target.value)}
                placeholder="Nuevo precio (€)"
                className="flex-1 min-w-0 px-3 py-2 border border-blue-200 rounded-lg text-base sm:text-sm"
              />
              <button
                type="button"
                onClick={submitPriceProposal}
                disabled={priceActionLoading || (!proposalPrice && !proposalDuration)}
                className="px-4 py-2 text-sm font-semibold bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-60 transition-colors"
              >
                {priceActionLoading ? '…' : 'Enviar'}
              </button>
            </div>
            <input
              type="text"
              value={proposalReason}
              onChange={(e) => setProposalReason(e.target.value)}
              placeholder={onSite ? '¿Qué es distinto? (lo verá el cliente)' : 'Motivo (opcional)'}
              className="w-full px-3 py-2 border border-blue-200 rounded-lg text-base sm:text-sm mb-2"
            />
            {/* D5: opcional, solo mueve la hora de FIN. La de inicio nunca se toca. H-40: no en
                trabajos de equipo o de varios días (el servidor no lo acepta). */}
            {bookingMeta?.labour_hours == null && (<>
            <label className="block text-[11px] font-medium text-blue-700 mb-1">
              Nueva duración total (opcional — solo cambia la hora de fin)
            </label>
            <div className="flex items-center gap-2">
              <input
                type="number"
                min="1"
                max="12"
                step="1"
                inputMode="numeric"
                value={proposalDuration}
                onChange={(e) => setProposalDuration(e.target.value)}
                placeholder={bookingMeta?.duration_hours ? `Actual: ${bookingMeta.duration_hours} h` : 'Horas'}
                className="w-24 px-3 py-2 border border-blue-200 rounded-lg text-base sm:text-sm"
              />
              <span className="text-xs text-blue-700">
                horas
                {addHoursToTime(bookingMeta?.start_time, Number(proposalDuration) || undefined) && (
                  <> — fin a las {addHoursToTime(bookingMeta?.start_time, Number(proposalDuration) || undefined)}</>
                )}
              </span>
            </div>
            </>)}
          </div>
        )}

        {/* Mensajes */}
        <div ref={scrollContainerRef} className="flex-1 overflow-y-auto px-4 py-3 space-y-2">
          {hasMore && (
            <div className="flex justify-center pb-1">
              <button
                onClick={loadOlderMessages}
                disabled={loadingOlder}
                className="inline-flex items-center gap-1 px-3 py-1.5 text-xs text-gray-600 bg-gray-100 hover:bg-gray-200 rounded-full transition-colors"
              >
                {loadingOlder ? <Loader2 className="w-3 h-3 animate-spin" /> : <ChevronUp className="w-3 h-3" />}
                Mensajes anteriores
              </button>
            </div>
          )}

          {messages.length === 0 ? (
            <div className="text-center text-gray-500 py-8">
              <MessageCircle className="w-12 h-12 mx-auto mb-2 text-gray-300" />
              <p>No hay mensajes aún</p>
              <p className="text-sm">Inicia la conversación</p>
            </div>
          ) : (
            messages.map((message, idx) => {
              const prev = messages[idx - 1];
              const showDay = !prev || !isSameDay(parseISO(prev.created_at), parseISO(message.created_at));
              const isOwn = message.sender_id === user?.id;
              const isRead = isOwn && !message.pending && peerReadAt != null && peerReadAt >= message.created_at;

              return (
                <React.Fragment key={message.id}>
                  {showDay && (
                    <div className="flex justify-center py-1">
                      <span className="px-3 py-0.5 rounded-full bg-gray-100 text-[11px] text-gray-500">
                        {dayLabel(message.created_at)}
                      </span>
                    </div>
                  )}
                  {message.message_type === 'system' ? (
                    <div className="flex justify-center">
                      <div className="max-w-[85%] px-3 py-1.5 rounded-2xl bg-gray-100 border border-gray-200 text-center">
                        <p className="text-xs text-gray-600 whitespace-pre-wrap">{message.message}</p>
                        <p className="text-[10px] text-gray-400 mt-0.5">
                          {format(parseISO(message.created_at), 'HH:mm', { locale: es })}
                        </p>
                      </div>
                    </div>
                  ) : (
                    <div className={`flex ${isOwn ? 'justify-end' : 'justify-start'}`}>
                      <div
                        className={`max-w-[80%] px-3.5 py-2 rounded-2xl ${
                          isOwn
                            ? `bg-emerald-700 text-white rounded-br-md ${message.pending ? 'opacity-70' : ''}`
                            : 'bg-gray-100 text-gray-900 rounded-bl-md'
                        }`}
                      >
                        {message.image_url && (
                          <button
                            type="button"
                            onClick={() => setLightboxUrl(message.image_url!)}
                            className="block mb-1.5"
                          >
                            <img
                              src={message.image_url}
                              alt="Adjunto chat"
                              className="max-h-48 rounded-lg object-cover"
                              loading="lazy"
                            />
                          </button>
                        )}
                        {message.message && message.message !== 'Imagen' && (
                          <p className="text-sm whitespace-pre-wrap break-words">{message.message}</p>
                        )}
                        <p className={`text-[10px] mt-0.5 flex items-center gap-1 ${isOwn ? 'text-green-100 justify-end' : 'text-gray-500'}`}>
                          {format(parseISO(message.created_at), 'HH:mm', { locale: es })}
                          {isOwn && (
                            message.pending ? (
                              <Clock className="w-3 h-3" aria-label="Enviando" />
                            ) : isRead ? (
                              <CheckCheck className="w-3.5 h-3.5 text-sky-300" aria-label="Leído" />
                            ) : (
                              <Check className="w-3.5 h-3.5" aria-label="Enviado" />
                            )
                          )}
                        </p>
                      </div>
                    </div>
                  )}
                </React.Fragment>
              );
            })
          )}
          <div ref={messagesEndRef} />
        </div>

        {/* Input */}
        <form onSubmit={handleSend} className="px-3 pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] border-t border-gray-200">
          {imagePreviewUrl && (
            <div className="relative inline-block mb-2">
              <img src={imagePreviewUrl} alt="Previsualización" className="h-20 rounded-lg object-cover border border-gray-200" />
              <button
                type="button"
                onClick={() => setSelectedImage(null)}
                className="absolute -top-2 -right-2 w-6 h-6 rounded-full bg-gray-800 text-white flex items-center justify-center"
                aria-label="Quitar imagen"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
          <div className="flex items-end gap-2">
            <label className="p-2.5 border border-gray-300 rounded-xl cursor-pointer text-gray-600 hover:bg-gray-50 shrink-0">
              <ImagePlus className="w-5 h-5" />
              <input
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => setSelectedImage(e.target.files?.[0] || null)}
              />
            </label>
            <textarea
              ref={textareaRef}
              rows={1}
              value={newMessage}
              onChange={(e) => { setNewMessage(e.target.value); autosizeTextarea(); notifyTyping(); }}
              onKeyDown={handleKeyDown}
              placeholder="Escribe un mensaje…"
              className="flex-1 min-w-0 px-3.5 py-2.5 border border-gray-300 rounded-xl focus:ring-2 focus:ring-green-500 focus:border-transparent text-base sm:text-sm resize-none leading-snug"
              disabled={sending}
            />
            <button
              type="submit"
              disabled={sending || (!newMessage.trim() && !selectedImage)}
              className="p-2.5 bg-emerald-700 text-white rounded-xl hover:bg-emerald-800 transition-colors disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
              aria-label="Enviar mensaje"
            >
              {sending ? <Loader2 className="w-5 h-5 animate-spin" /> : <Send className="w-5 h-5" />}
            </button>
          </div>
        </form>
      </div>

      {/* Lightbox de imágenes */}
      {lightboxUrl && (
        <div
          className="fixed inset-0 z-[70] bg-black/90 flex items-center justify-center p-4"
          onClick={() => setLightboxUrl(null)}
        >
          <button
            className="absolute top-[calc(1rem+env(safe-area-inset-top))] right-4 p-2 text-white/80 hover:text-white"
            aria-label="Cerrar imagen"
          >
            <X className="w-7 h-7" />
          </button>
          <img src={lightboxUrl} alt="Imagen del chat" className="max-w-full max-h-full object-contain rounded-lg" />
        </div>
      )}
    </div>
  );
};

export default ChatWindow;
