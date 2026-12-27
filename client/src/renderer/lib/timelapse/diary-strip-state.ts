/**
 * Чистые переходы состояния полосы дневниковых записей таймлапса (0.18.1,
 * волна 21, ошибка d6c99732, требование b7227b2b — ревизия 27.12.2026).
 *
 * Модуль без DOM и сети:
 *
 *  * **машина наведения** (одно состояние на всплывашку и подсветку целей):
 *    чип → ожидание 0,5 с (`pending`) → всплывашка + подсветка (`active`);
 *    соседний чип — прежнее снимается сразу, новое встаёт в ожидание; уход с
 *    полосы/вход на холст (`hoveredId = null`) — всё снимается сразу; Ctrl на
 *    чипе — всё скрыто (идёт Ctrl-предпросмотр, свои 500 мс); на
 *    воспроизведении всё выключено; отпущенный Ctrl возвращает обычное
 *    наведение;
 *  * **решение об анимации влёта** при смене периода на воспроизведении:
 *    ~200 мс ease-out; период держался < 250 мс — без анимации;
 *    prefers-reduced-motion — без анимации; на паузе — без анимации; первый
 *    состав (нет прежнего ключа) — без анимации.
 *
 * Модуль проверяется юнит-таблицей `tests/lib-timelapse-diary-strip-state.test.ts`.
 */

/** Состояние наведения на чип: ожидание задержки и активная всплывашка. */
export interface DiaryStripHoverState {
  /** Чип, ожидающий истечения задержки 0,5 с. */
  pending: string | null;
  /** Чип, для которого показаны всплывашка и подсветка целей. */
  active: string | null;
}

/** Исходное состояние наведения: ничего не показано. */
export const IDLE_DIARY_STRIP_HOVER: DiaryStripHoverState = { pending: null, active: null };

/**
 * Пересчитать состояние наведения по чипу под курсором и модификатору Ctrl
 * (пауза/воспроизведение). Повторное наведение на тот же чип состояние не
 * сбрасывает — таймер задержки не перезапускается. Чистая функция.
 */
export function diaryStripHoverSync(
  state: DiaryStripHoverState,
  hoveredId: string | null,
  playing: boolean,
  ctrlHeld: boolean,
): DiaryStripHoverState {
  if (hoveredId === null || playing || ctrlHeld) return IDLE_DIARY_STRIP_HOVER;
  if (state.pending === hoveredId || state.active === hoveredId) return state;
  // Прежняя активная всплывашка/подсветка снимается сразу (active: null),
  // новый чип ждёт задержку 0,5 с.
  return { pending: hoveredId, active: null };
}

/**
 * Срабатывание задержки 0,5 с для чипа: если он всё ещё в ожидании —
 * становится активным (всплывашка + подсветка). Чужая цель не активируется.
 */
export function diaryStripHoverActivate(
  state: DiaryStripHoverState,
  chipId: string,
): DiaryStripHoverState {
  if (state.pending !== chipId) return state;
  return { pending: null, active: chipId };
}

/** Длительность анимации влёта чипов при смене периода, мс. */
export const DIARY_STRIP_ENTER_ANIMATION_MS = 200;

/** Минимальная длительность периода, при которой влёт анимируется, мс. */
export const DIARY_STRIP_ENTER_MIN_PERIOD_MS = 250;

/** Вход решения об анимации влёта при смене периода. */
export interface DiaryStripEnterInput {
  /** Ключ периода до обновления (null — состава ещё не было). */
  prevPeriodKey: string | null;
  /** Ключ периода после обновления (null — полоса скрывается). */
  nextPeriodKey: string | null;
  /** Идёт воспроизведение. */
  playing: boolean;
  /** Сколько миллисекунд держался прежний период. */
  periodHeldMs: number;
  /** Включён prefers-reduced-motion. */
  reducedMotion: boolean;
}

/**
 * Анимировать ли влёт чипов при смене периода: только на воспроизведении,
 * при реальной смене непустых ключей, если период держался не меньше 250 мс
 * и не включён prefers-reduced-motion. Чистая функция.
 */
export function diaryStripEnterAnimation(input: DiaryStripEnterInput): boolean {
  if (!input.playing || input.reducedMotion) return false;
  if (input.prevPeriodKey === null || input.nextPeriodKey === null) return false;
  if (input.prevPeriodKey === input.nextPeriodKey) return false;
  return input.periodHeldMs >= DIARY_STRIP_ENTER_MIN_PERIOD_MS;
}
