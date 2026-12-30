import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useAuth } from '../../contexts/AuthContext';
import { supabase } from '../../lib/supabase';
import { matrixToRules, planScheduleSave, saveOwnRecurringSchedule, type ScheduleSaveSnapshot } from '../../utils/recurringSchedulePersistence';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import { format, parseISO } from 'date-fns';
import { es } from 'date-fns/locale';
import toast from 'react-hot-toast';
import { notifySetupChanged } from '../../utils/setupEvents';
import FoldSection from '../common/FoldSection';
import WeekHours from './WeekHours';
import { SCHEDULE_TEMPLATES, WEEK_DAYS, emptyWeek, rangesToMatrix, rulesToRanges, weeklyHours, type TimeRange, type WeekRanges } from '../../activation/scheduleModel';

// Tipos
// `null` = todavía sin elegir. Antes arrancaban en «1 mes» y «24 horas» (y el horario en 9-17) sin que
// el profesional hubiera decidido nada, y se guardaban tal cual (fallo 5b del móvil, 2026-11-05).
interface RecurringSettings {
  weeks_to_maintain: number | null;
  min_notice_hours: number | null;
  last_generated_date?: string;
}

const WEEKS_LABEL: Record<number, string> = { 2: '2 semanas', 4: '1 mes', 8: '2 meses', 12: '3 meses' };
const NOTICE_LABEL: Record<number, string> = { 0: 'Sin antelación mínima', 12: '12 horas antes', 24: '24 horas antes', 48: '48 horas antes', 72: '3 días antes', 168: '1 semana antes' };

interface RecurringScheduleManagerProps {
  onChangePending?: (pending: boolean) => void;
  registerSaveHandler?: (fn: () => Promise<boolean>) => void;
  /** Notifica al padre cuando empieza/termina un guardado, para que el botón
   * "Guardar" del header compartido (Fase 5, fallo 14) pueda mostrar "Guardando…". */
  onSavingChange?: (saving: boolean) => void;
  /** Registra la función que abre el modal "¿Confirmar nuevo horario fijo?" — la usa
   * el botón "Guardar" del header compartido cuando el jardinero pulsa guardar de
   * forma explícita (no al salir), para no saltarse el aviso de sobrescritura. */
  registerExplicitSaveTrigger?: (fn: () => void) => void;
  /** GarSer Empresas (F5): en un empleado la antelación mínima la decide su empresa. */
  hideMinNotice?: boolean;
  /** D22: el dueño edita el horario fijo de este empleado (RPC del dueño, no el propio). */
  member?: { memberId: string; userId: string; name: string };
}

// matrixToRules y el guardado del horario propio viven en utils/recurringSchedulePersistence.ts (los usa
// también el cuestionario «Activa tu cuenta»).

export default function RecurringScheduleManager({
  onChangePending,
  registerSaveHandler,
  onSavingChange,
  registerExplicitSaveTrigger,
  hideMinNotice = false,
  member,
}: RecurringScheduleManagerProps) {
  const { user } = useAuth();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [showConfirmation, setShowConfirmation] = useState(false);
  const [dirty, setDirty] = useState(false);

  // El horario, día a día en tramos («8:00 a 14:00»). Vacío hasta que la persona elige: no se inventa ninguno.
  const [week, setWeek] = useState<WeekRanges>(emptyWeek);
  const scheduleMatrix = useMemo(() => rangesToMatrix(week), [week]);

  // Estado de Configuración
  const [settings, setSettings] = useState<RecurringSettings>({
    weeks_to_maintain: null,
    min_notice_hours: null,
  });
  // Lo último guardado (horas y semanas): permite saber si un guardado exige regenerar la agenda o solo
  // cambia la antelación (QA-043: regenerar borra las excepciones del calendario).
  const savedRef = useRef<ScheduleSaveSnapshot | undefined>(undefined);
  // Tras intentar guardar con reglas sin elegir, se marcan en rojo.
  const [showRuleErrors, setShowRuleErrors] = useState(false);

  const markDirty = () => {
    if (!dirty) {
      setDirty(true);
      onChangePending?.(true);
    }
  };

  // Cargar datos iniciales
  useEffect(() => {
    if (user) {
      fetchData();
    }
  }, [user]);

  // Bloquear scroll cuando el modal está activo
  useEffect(() => {
    if (showConfirmation) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = 'unset';
    }
    return () => {
      document.body.style.overflow = 'unset';
    };
  }, [showConfirmation]);

  const changeWeek = (next: WeekRanges) => {
    setWeek(next);
    markDirty();
  };
  const changeDay = (day: number, ranges: TimeRange[]) => changeWeek({ ...week, [day]: ranges });
  const copyToWorkingDays = (from: number) => changeWeek(Object.fromEntries(
    WEEK_DAYS.map(({ value }) => [value, (week[value]?.length ? week[from] : []).map((r) => ({ ...r }))]),
  ));

  const fetchData = async () => {
    try {
      setLoading(true);

      // 1-2. Horario fijo y configuración: los propios, o (D22) los del empleado por la RPC del dueño.
      let schedData: Array<{ day_of_week: number; start_time: string; end_time: string }> | null;
      let settData: { weeks_to_maintain?: number; min_notice_hours?: number; last_generated_date?: string } | null;
      if (member) {
        const { data, error } = await supabase.rpc('member_recurring_schedule', { p_member_id: member.memberId });
        if (error) throw error;
        const payload = (data || {}) as { rules?: typeof schedData; weeks_to_maintain?: number | null };
        schedData = payload.rules || [];
        settData = payload.weeks_to_maintain ? { weeks_to_maintain: payload.weeks_to_maintain, min_notice_hours: 0 } : null;
      } else {
        const { data: ownRules, error: schedError } = await supabase
          .from('recurring_schedules')
          .select('*')
          .eq('gardener_id', user?.id);

        if (schedError) throw schedError;
        schedData = ownRules;

        const { data: ownSettings, error: settError } = await supabase
          .from('recurring_availability_settings')
          .select('*')
          .eq('gardener_id', user?.id)
          // `maybeSingle`: un profesional nuevo aún no tiene ajustes y `single()` daba un 406 en la
          // consola (pruebas en garser.es, 2026-10-11).
          .maybeSingle();

        if (settError) throw settError;
        settData = ownSettings;
      }

      // 3. De las reglas guardadas a tramos por día
      const loaded = rulesToRanges(schedData || []);
      const matrix = rangesToMatrix(loaded);
      setWeek(loaded);
      savedRef.current = !member && settData?.weeks_to_maintain
        ? { matrix: Object.fromEntries(Object.entries(matrix).map(([d, set]) => [d, new Set(set)])), weeks: settData.weeks_to_maintain }
        : undefined;

      // 4. Establecer configuración
      if (settData) {
        // `??`, no `||`: «Sin restricción» se guarda como 0 y, con `|| 24`, al volver a entrar salía «24 horas».
        setSettings({
          weeks_to_maintain: settData.weeks_to_maintain ?? null,
          min_notice_hours: settData.min_notice_hours ?? null,
          last_generated_date: settData.last_generated_date
        });
      }

    } catch (error) {
      console.error('Error fetching recurring data:', error);
      toast.error('Error al cargar horario fijo');
    } finally {
      setLoading(false);
    }
  };

  // Lo que falta por elegir en «Más ajustes» para poder guardar. La antelación no aplica a
  // un empleado (la decide su empresa, `hideMinNotice`).
  const missingRules = useMemo(() => {
    const missing: string[] = [];
    if (settings.weeks_to_maintain === null) missing.push('las semanas de agenda');
    if (!hideMinNotice && settings.min_notice_hours === null) missing.push('la antelación mínima');
    return missing;
  }, [settings.weeks_to_maintain, settings.min_notice_hours, hideMinNotice]);

  /** ¿Se puede guardar? Si no, lo dice, marca los campos y lleva a ellos. */
  const ensureRulesChosen = useCallback((): boolean => {
    if (missingRules.length === 0) return true;
    setShowRuleErrors(true);
    toast.error(`Antes de guardar, elige ${missingRules.join(' y ')}.`);
    document.getElementById('reglas-horario')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    return false;
  }, [missingRules]);

  const commitSave = useCallback(async (): Promise<boolean> => {
    // También al «Guardar y salir» del aviso de cambios sin guardar: pasa por aquí.
    if (!ensureRulesChosen()) return false;
    const weeks = settings.weeks_to_maintain as number;
    setSaving(true);

    try {
      if (!user?.id) return false;

      if (member) {
        const { error } = await supabase.rpc('set_member_recurring_schedule', {
          p_member_id: member.memberId,
          p_rules: matrixToRules(scheduleMatrix),
          p_weeks: weeks,
        });
        if (error) throw error;
        toast.success(`Horario fijo de ${member.name} guardado y aplicado. Si ha cambiado, le avisamos por correo.`);
        notifySetupChanged();
        setDirty(false);
        onChangePending?.(false);
        return true;
      }

      // Reglas de agenda + horario semanal + horas reservables (mismo guardado que el cuestionario de activación).
      // En el horario del propio profesional la antelación está elegida (lo exige ensureRulesChosen).
      await saveOwnRecurringSchedule({
        userId: user.id,
        matrix: scheduleMatrix,
        weeks,
        minNoticeHours: settings.min_notice_hours,
        previous: savedRef.current,
      });
      savedRef.current = { matrix: Object.fromEntries(Object.entries(scheduleMatrix).map(([d, set]) => [d, new Set(set)])), weeks };

      toast.success('Horario fijo guardado y aplicado correctamente');
      notifySetupChanged();
      setDirty(false);
      onChangePending?.(false);
      return true;
      
    } catch (error: any) {
      console.error('Error saving:', error);
      toast.error('Error al guardar: ' + error.message);
      return false;
    } finally {
      setSaving(false);
    }
  }, [settings, scheduleMatrix, user?.id, member, ensureRulesChosen]);
  
  useEffect(() => {
    registerSaveHandler?.(commitSave);
  }, [commitSave]);

  useEffect(() => {
    // Sin las reglas elegidas no se abre ni el aviso de confirmación: primero se dice qué falta.
    registerExplicitSaveTrigger?.(() => { if (ensureRulesChosen()) setShowConfirmation(true); });
  }, [registerExplicitSaveTrigger, ensureRulesChosen]);

  useEffect(() => {
    onSavingChange?.(saving);
  }, [saving, onSavingChange]);

  const handleSave = async () => {
    setShowConfirmation(false);
    await commitSave();
  };

  // QA-043: si solo cambia la antelación (o se alargan las semanas) no se regenera la agenda: el aviso debe decirlo.
  const savePlan = !member && settings.weeks_to_maintain
    ? planScheduleSave(savedRef.current, { matrix: scheduleMatrix, weeks: settings.weeks_to_maintain })
    : 'full';
  const keepsAgenda = savePlan !== 'full';

  if (loading) {
    return (
      <div className="flex justify-center items-center h-64">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-green-600"></div>
      </div>
    );
  }

  // Qué le queda por configurar (aviso fijo arriba, se va vaciando según elige).
  const hasAnyHours = weeklyHours(week) > 0;
  const pendingConfig: string[] = [];
  // «trabajas» (el propio profesional) o «trabaja» (el dueño preparando el horario de un empleado).
  const works = member ? 'trabaja' : 'trabajas';
  if (!hasAnyHours) pendingConfig.push(`Los días y las horas en que ${works}`);
  if (settings.weeks_to_maintain === null) pendingConfig.push('Cuántas semanas de agenda quieres abrir');
  if (!hideMinNotice && settings.min_notice_hours === null) pendingConfig.push('Con cuánta antelación pueden reservarte');

  return (
    <div className="space-y-8">

      {pendingConfig.length > 0 && (
        <div role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          <p className="flex items-center gap-2 font-semibold">
            <AlertTriangle className="h-5 w-5 shrink-0 text-amber-600" aria-hidden="true" />
            {member ? 'Quedan cosas por configurar en su horario' : 'Te quedan cosas por configurar en tu horario'}
          </p>
          <ul className="mt-2 list-disc space-y-0.5 pl-9">
            {pendingConfig.map((item) => <li key={item}>{item}</li>)}
          </ul>
        </div>
      )}

      <section>
        <h2 className="text-xl font-bold text-gray-900">{member ? 'Su horario de siempre' : 'Tu horario de siempre'}</h2>
        <p className="mt-1 text-base text-gray-700">
          {member ? `A ${member.name} solo se le asignan trabajos en estas horas.` : 'Los clientes solo pueden reservarte en estas horas.'} Se repite cada semana.
        </p>
        {hasAnyHours ? (
          <div className="mt-4">
            <WeekHours week={week} onDayChange={changeDay} onCopyToWorkingDays={copyToWorkingDays} third={Boolean(member)} />
          </div>
        ) : (
          <div className="mt-4 space-y-2">
            <p className="text-base font-semibold text-gray-900">Empieza con uno de estos. Luego puedes cambiar cada día:</p>
            {SCHEDULE_TEMPLATES.map((template) => (
              <button
                key={template.id}
                type="button"
                onClick={() => changeWeek(template.week())}
                className="flex min-h-14 w-full items-center rounded-xl border-2 border-gray-200 bg-white px-4 py-2.5 text-left text-base font-semibold text-gray-900 hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 [touch-action:manipulation]"
              >
                {template.label}
              </button>
            ))}
          </div>
        )}
      </section>

      <div id="reglas-horario">
      <FoldSection
        title="Más ajustes"
        summary={[
          settings.weeks_to_maintain !== null && `${WEEKS_LABEL[settings.weeks_to_maintain] ?? `${settings.weeks_to_maintain} semanas`} de agenda`,
          !hideMinNotice && settings.min_notice_hours !== null && (NOTICE_LABEL[settings.min_notice_hours] ?? `${settings.min_notice_hours} horas antes`),
        ].filter(Boolean).join(' · ')}
        alert={missingRules.length > 0 ? `Falta elegir ${missingRules.join(' y ')}.` : null}
      >
        <div className="grid gap-8 md:grid-cols-2">
          {/* Horizonte de generación (Weeks to maintain) */}
          <div className="space-y-3">
            <label htmlFor="semanas-agenda" className="block text-base font-semibold text-gray-900">
              ¿Cuántas semanas de agenda quieres abrir?
            </label>
            <p className="text-sm text-gray-600">
              Los clientes solo podrán reservar dentro de este plazo.
            </p>
            <select
              id="semanas-agenda"
              value={settings.weeks_to_maintain ?? ''}
              aria-invalid={showRuleErrors && settings.weeks_to_maintain === null ? true : undefined}
              onChange={(e) => {
                setSettings({ ...settings, weeks_to_maintain: parseInt(e.target.value) });
                markDirty();
              }}
              className={`w-full bg-white border rounded-xl px-4 py-3 text-base focus:ring-green-500 focus:border-green-500 shadow-sm ${
                showRuleErrors && settings.weeks_to_maintain === null ? 'border-red-400 ring-1 ring-red-200' : 'border-gray-300'
              }`}
            >
              <option value="" disabled>Elige una opción</option>
              <option value={2}>2 semanas</option>
              <option value={4}>1 mes (Recomendado)</option>
              <option value={8}>2 meses</option>
              <option value={12}>3 meses</option>
            </select>
          </div>

          {/* Antelación mínima (Min notice hours) */}
          {!hideMinNotice && <div className="space-y-3">
            <label htmlFor="antelacion-minima" className="block text-base font-semibold text-gray-900">
              Antelación mínima para recibir reservas
            </label>
            <p className="text-sm text-gray-600">
              Cuánto tiempo necesitas, como mínimo, entre la reserva y el trabajo.
            </p>
            <select
              id="antelacion-minima"
              value={settings.min_notice_hours ?? ''}
              aria-invalid={showRuleErrors && settings.min_notice_hours === null ? true : undefined}
              onChange={(e) => {
                setSettings({ ...settings, min_notice_hours: parseInt(e.target.value) });
                markDirty();
              }}
              className={`w-full bg-white border rounded-xl px-4 py-3 text-base focus:ring-green-500 focus:border-green-500 shadow-sm ${
                showRuleErrors && settings.min_notice_hours === null ? 'border-red-400 ring-1 ring-red-200' : 'border-gray-300'
              }`}
            >
              <option value="" disabled>Elige una opción</option>
              <option value={0}>Sin antelación mínima</option>
              <option value={12}>12 horas antes</option>
              <option value={24}>24 horas antes</option>
              <option value={48}>48 horas antes</option>
              <option value={72}>3 días antes</option>
              <option value={168}>1 semana antes</option>
            </select>
          </div>}
        </div>

        {settings.last_generated_date && (
          <p className="mt-4 text-sm text-gray-600">Ahora pueden reservarte hasta el {format(parseISO(settings.last_generated_date), "d 'de' MMMM", { locale: es })}.</p>
        )}
      </FoldSection>
      </div>

      {/* El guardado se dispara ahora desde el header compartido (Fase 5, fallo 14):
          este componente solo expone `registerExplicitSaveTrigger` para abrir el
          modal de confirmación de abajo. */}

      {/* Confirmación */}
      {showConfirmation && createPortal(
        <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
          <div className="bg-white w-full max-w-md rounded-2xl shadow-2xl p-6 animate-in fade-in zoom-in duration-200 max-h-[85dvh] overflow-y-auto">
            <div className="flex flex-col items-center">
              <div className="w-16 h-16 bg-yellow-100 rounded-full flex items-center justify-center mb-6 shrink-0">
                <AlertTriangle className="w-8 h-8 text-yellow-600" />
              </div>
              
              <h3 className="text-xl font-bold text-gray-900 mb-4 text-center">
                {keepsAgenda ? '¿Guardar los cambios?' : '¿Cambiar tu horario de siempre?'}
              </h3>

              {keepsAgenda ? (
                <div className="bg-emerald-50 rounded-xl p-4 mb-6 w-full">
                  <ul className="space-y-3 text-sm text-gray-700">
                    <li className="flex items-start gap-3">
                      <CheckCircle2 className="w-5 h-5 text-green-600 shrink-0 mt-0.5" />
                      <span>
                        {savePlan === 'extend'
                          ? 'Se abren las semanas nuevas con tu horario de siempre.'
                          : 'Solo cambian tus reglas de reserva (antelación mínima).'}
                      </span>
                    </li>
                    <li className="flex items-start gap-3">
                      <CheckCircle2 className="w-5 h-5 text-green-600 shrink-0 mt-0.5" />
                      <span>Tu agenda <strong>no se toca</strong>: los días bloqueados y las horas extra que hayas puesto se quedan como están.</span>
                    </li>
                  </ul>
                </div>
              ) : (
              <div className="bg-yellow-50 rounded-xl p-4 mb-6 w-full">
                <ul className="space-y-3 text-sm text-gray-700">
                  <li className="flex items-start gap-3">
                    <CheckCircle2 className="w-5 h-5 text-green-600 shrink-0 mt-0.5" />
                    <span>Este horario se guardará y <strong>se renovará automáticamente</strong> cada día.</span>
                  </li>
                  <li className="flex items-start gap-3">
                    <CheckCircle2 className="w-5 h-5 text-green-600 shrink-0 mt-0.5" />
                    <span>Toda la disponibilidad futura se <strong>sobrescribirá</strong> con este nuevo horario.</span>
                  </li>
                  <li className="flex items-start gap-3">
                    <AlertTriangle className="w-5 h-5 text-yellow-600 shrink-0 mt-0.5" />
                    <span>Los ajustes manuales o excepciones que hayas hecho en semanas concretas <strong>se perderán</strong> y deberás rehacerlos si es necesario.</span>
                  </li>
                </ul>
              </div>
              )}

              <div className="flex flex-col gap-3 w-full">
                <button
                  onClick={handleSave}
                  disabled={saving}
                  className="w-full bg-emerald-700 text-white py-3.5 px-6 rounded-xl font-bold shadow-lg shadow-emerald-700/20 hover:scale-[1.02] active:scale-[0.98] transition-all flex items-center justify-center gap-2"
                >
                  {saving ? (
                    <>
                      <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                      Guardando…
                    </>
                  ) : (
                    'Sí, aplicar cambios'
                  )}
                </button>
                
                <button
                  onClick={() => setShowConfirmation(false)}
                  disabled={saving}
                  className="w-full bg-white border border-gray-200 text-gray-700 py-3.5 px-6 rounded-xl font-bold hover:bg-gray-50 transition-colors"
                >
                  Cancelar
                </button>
              </div>
            </div>
          </div>
        </div>,
        document.body
      )}

    </div>
  );
}
