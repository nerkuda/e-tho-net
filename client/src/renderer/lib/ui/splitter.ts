/**
 * Сплиттер — единый разделитель/ресайзер `lib/ui` (задача 50f57b82, ADR
 * 03eb2c61, инвентаризация 3fc7c54d — раздел «Splitter»).
 *
 * В клиенте было шесть самостоятельных pointer-drag-реализаций разделителя
 * (`editor/splitter.rowSplitter` плюс `lib/filter-panel-frame`, `editor-resizer`,
 * `selection-resizer`, `event-area-resizer`, `canvas/zone-splitters`) с
 * разошедшимися политиками: ось, знак, min/max, персист и вид грипа у каждой
 * свои. Здесь — один компонент, который ведёт **жизненный цикл драга** и
 * **создаёт гриф**, а политику конкретного разделителя задаёт владелец:
 *
 *  - `plan()` вызывается на `pointerdown` и возвращает геометрию драга
 *    (ось, знак, стартовую метрику, границы); `null` отменяет драг — так
 *    молча игнорируются скрытая панель и отсутствующая цель;
 *  - `resolve()` превращает позицию указателя в «запрошенную» метрику (по
 *    умолчанию старт + знак × смещение по оси); разделители, работающие не в
 *    пикселях, а долей (зоны холста), задают свой расчёт;
 *  - `apply()` получает уже зажатую метрику на каждом тике драга;
 *  - `commit()` вызывается на отпускании и знает, был ли сдвиг (`moved`) —
 *    клик без движения драгом не считается.
 *
 * Минимум/максимум вычисляются на каждом тике (число или функция) — владелец
 * может пересчитывать их от текущего размера контейнера. Округление метрики
 * задаётся `plan.round` (по умолчанию — до целых пикселей; зоны холста
 * округляют долю до трёх знаков).
 *
 * **Клавиатурный контракт (задача e45ca252, усиление из находки A2).** Гриф
 * фокусируем (`tabindex=0`) и ведёт тот же драг с клавиатуры: стрелки по оси
 * драга сдвигают разделитель на `step` (по умолчанию {@link KEYBOARD_STEP}),
 * `Home`/`End` — в нижнюю/верхнюю границу, `Enter` — завершение (коммит),
 * `Esc` — отмена (возврат к стартовой метрике). Метрика применяется живьём
 * через `apply`; `commit` получает `moved=true` только при реальном сдвиге.
 * Доступное имя (`aria-label`) даёт владелец строкой локализации.
 *
 * Строк компонент не содержит: подсказку и доступное имя передаёт владелец
 * (из словаря локализации через `t`). Гриф — {@link GRIP_GLYPH} без глифа у
 * тонких шовных разделителей (`grip: null`); его вид — `./splitter.css`.
 *
 * Вид и положение элемента задаёт владелец классом `extraClass` (его
 * раскладка живёт в `styles.css`), как у прочих фасадов `lib/ui`.
 */

import { el } from '../dom.js';
import { binding, defineKeyContext, pushKeyContext } from '../keymap.js';

/** Счётчик экземпляров: у каждого грифа свой контекст сочетаний (замыкание сессии). */
let splitterContextSeq = 0;

/** Класс любого разделителя, созданного компонентом. */
export const SPLITTER_CLASS = 'ui-splitter';

/** Класс грипа — разделителя с видимым глифом (см. `./splitter.css`). */
export const SPLITTER_GRIP_CLASS = 'ui-splitter--grip';

/** Глиф грипа по умолчанию (наклонная решётка). */
export const GRIP_GLYPH = '⣿';

/** Ось, по которой измеряется смещение указателя. */
export type SplitterAxis = 'x' | 'y';

/** Направление роста метрики: `1` — за указателем, `-1` — навстречу. */
export type SplitterSign = 1 | -1;

/** Граница метрики: число или геттер, пересчитываемый на каждом тике. */
export type SplitterLimit = number | (() => number);

/** Геометрия одного драга, возвращаемая `plan()`. */
export interface SplitterPlan {
  /** Ось драга. */
  axis: SplitterAxis;
  /** Знак роста метрики (по умолчанию `1`). */
  sign?: SplitterSign;
  /** Метрика в начале драга (px или доля). */
  start: number;
  /** Нижняя граница (по умолчанию — без ограничения). */
  min?: SplitterLimit;
  /** Верхняя граница (по умолчанию — без ограничения). */
  max?: SplitterLimit;
  /** Округление метрики (по умолчанию — `Math.round`). */
  round?: (value: number) => number;
}

/** Опции драга — то, что нужно {@link wireSplitter} на готовом элементе. */
export interface SplitterDragOptions {
  /** Нативная подсказка (строка словаря у владельца). */
  title?: string;
  /** Доступное имя (`aria-label`, строка словаря у владельца). */
  ariaLabel?: string;
  /** Шаг клавиатурного сдвига, px (по умолчанию {@link KEYBOARD_STEP}). */
  step?: number;
  /** Делать ли гриф фокусируемым (`tabindex=0`); по умолчанию — да. */
  focusable?: boolean;
  /** Геометрия драга; `null` — драг не начинается. */
  plan: () => SplitterPlan | null;
  /** Запрошенная метрика по позиции указателя (по умолчанию старт + знак × смещение). */
  resolve?: (event: PointerEvent, plan: SplitterPlan) => number;
  /**
   * Живое применение метрики (указателем или клавиатурой). `null` — отмена
   * клавиатурной сессии извне ({@link SplitterHandle.cancelKeyboard}): событие
   * синтетическое, обработчику оно не нужно.
   */
  apply: (value: number, plan: SplitterPlan, event: PointerEvent | KeyboardEvent | null) => void;
  /** Отпускание указателя; `moved` — был ли сдвиг. */
  commit?: (value: number, plan: SplitterPlan, moved: boolean) => void;
  /** Дополнительный класс на время драга (например, курсор на всё тело). */
  stateClass?: string;
  /** Элемент, получающий `stateClass` на время драга. */
  stateHost?: HTMLElement | (() => HTMLElement | null);
}

/**
 * Дескриптор живого разделителя. Нужен владельцу, у которого Esc обрабатывает
 * ВНЕШНИЙ слой (каркас диалога, задача d23279f6): capture-обработчик каркаса
 * видит Escape раньше диспетчера сочетаний и обязан уметь отменить активную
 * клавиатурную сессию, не закрывая при этом контейнер.
 */
export interface SplitterHandle {
  /** Идёт ли сейчас клавиатурная сессия (стрелка/Home/End без Enter/Esc). */
  isKeyboardSessionActive(): boolean;
  /**
   * Отменяет клавиатурную сессию: метрика возвращается к стартовой, `commit`
   * получает `moved=false` (владелец не сохраняет отменённый размер).
   * Возвращает `true`, если сессия была; `false` — отменять нечего.
   */
  cancelKeyboard(): boolean;
}

/** Опции {@link uiSplitter}: драг плюс вид создаваемого элемента. */
export interface SplitterOptions extends SplitterDragOptions {
  /** Дополнительные классы-модификаторы владельца (раскладка, положение). */
  extraClass?: string;
  /** Глиф грипа: строка или `null` — тонкий шов без глифа (по умолчанию глиф). */
  grip?: string | null;
}

/** Класс, отмечающий разделитель в момент драга. */
const DRAGGING_CLASS = 'dragging';

/** Шаг клавиатурного сдвига по умолчанию, px (стрелки разделителя). */
export const KEYBOARD_STEP = 8;

/** Прижимает метрику к границам плана и округляет (общее для мыши и клавиатуры). */
function clampToPlan(raw: number, plan: SplitterPlan): number {
  const round = plan.round ?? Math.round;
  const min = limitOf(plan.min, Number.NEGATIVE_INFINITY);
  const max = limitOf(plan.max, Number.POSITIVE_INFINITY);
  // Нечисловая метрика (битый замер) прижимается к нижней границе — как
  // `clampFilterPanelSize`; без нижней границы считается нулём.
  if (!Number.isFinite(raw)) return round(Number.isFinite(min) ? min : 0);
  return round(Math.min(max, Math.max(min, raw)));
}

/** Активная клавиатурная сессия разделителя (между первым нажатием и Enter/Esc). */
interface KeyboardSession {
  plan: SplitterPlan;
  sign: SplitterSign;
  min: number;
  max: number;
  value: number;
  moved: boolean;
}

/** Элемент-аргумент: сам узел, геттер или `fallback`. */
function hostOf(
  host: HTMLElement | (() => HTMLElement | null) | undefined,
  fallback: HTMLElement | null,
): HTMLElement | null {
  if (host === undefined) return fallback;
  return typeof host === 'function' ? host() : host;
}

/** Значение границы: число как есть, функция — вызванная. */
function limitOf(limit: SplitterLimit | undefined, fallback: number): number {
  if (limit === undefined) return fallback;
  return typeof limit === 'function' ? limit() : limit;
}

/** Создаёт элемент разделителя (без драга) — для мест с раздельным монтажом. */
export function splitterElement(extraClass?: string): HTMLElement {
  const classes = [SPLITTER_CLASS];
  if (extraClass !== undefined && extraClass.trim() !== '') {
    classes.push(...extraClass.trim().split(/\s+/));
  }
  return el('div', classes.join(' '));
}

/**
 * Вешает драг на готовый элемент: захват указателя, класс `dragging`, вызовы
 * `apply` на каждом тике и `commit` на отпускании. Повторный вызов на том же
 * элементе не защищён — каждый монтаж даёт один обработчик.
 */
export function wireSplitter(element: HTMLElement, options: SplitterDragOptions): SplitterHandle {
  element.classList.add(SPLITTER_CLASS);
  if (options.title !== undefined) element.title = options.title;
  if (options.ariaLabel !== undefined) element.setAttribute('aria-label', options.ariaLabel);
  // Роль «оконного» разделителя: элемент фокусируем и управляется стрелками.
  element.setAttribute('role', 'separator');

  // Гриф достигается клавиатурой: без фокуса стрелочный контракт недоступен.
  if (options.focusable !== false && !element.hasAttribute('tabindex')) {
    element.setAttribute('tabindex', '0');
  }

  const step = options.step ?? KEYBOARD_STEP;
  let keyboard: KeyboardSession | null = null;

  /** Начинает клавиатурную сессию: геометрия — как у pointerdown. */
  const startKeyboard = (): KeyboardSession | null => {
    const plan = options.plan();
    if (plan === null) return null;
    return {
      plan,
      sign: plan.sign ?? 1,
      min: limitOf(plan.min, Number.NEGATIVE_INFINITY),
      max: limitOf(plan.max, Number.POSITIVE_INFINITY),
      value: plan.start,
      moved: false,
    };
  };

  /** Завершает сессию: `commit` вызывается с признаком реального сдвига. */
  const finishKeyboard = (session: KeyboardSession): void => {
    options.commit?.(session.value, session.plan, session.moved);
  };

  /**
   * Клавиатурная команда грифа. Возвращает `true`, если событие обработано
   * (диспетчер вызовет `preventDefault`); `false` — сочетание не наше (стрелка
   * поперёк оси, `Enter`/`Esc` без сессии) — событие идёт по стеку ниже.
   */
  const handleKey = (event: KeyboardEvent): boolean => {
    const key = event.key;
    if (key === 'Enter' || key === 'Escape') {
      if (keyboard === null) return false;
      const session = keyboard;
      keyboard = null;
      if (key === 'Enter') {
        finishKeyboard(session);
      } else {
        // Отмена: метрика возвращается к стартовой, сдвига не было — владелец
        // не сохраняет «отменённый» размер.
        options.apply(session.plan.start, session.plan, event);
        options.commit?.(session.plan.start, session.plan, false);
      }
      return true;
    }
    const isArrow =
      key === 'ArrowLeft' || key === 'ArrowRight' || key === 'ArrowUp' || key === 'ArrowDown';
    if (!isArrow && key !== 'Home' && key !== 'End') return false;
    if (keyboard === null) {
      const started = startKeyboard();
      if (started === null) return false;
      keyboard = started;
    }
    const session = keyboard;
    const alongAxis =
      session.plan.axis === 'x'
        ? key === 'ArrowLeft'
          ? -1
          : key === 'ArrowRight'
            ? 1
            : 0
        : key === 'ArrowUp'
          ? -1
          : key === 'ArrowDown'
            ? 1
            : 0;

    let target: number;
    if (key === 'Home') target = session.min;
    else if (key === 'End') target = session.max;
    else if (alongAxis !== 0) target = session.value + alongAxis * step * session.sign;
    else return false; // стрелка поперёк оси драга — не наша

    if (!Number.isFinite(target)) return false; // край без границы не достижим
    session.value = clampToPlan(target, session.plan);
    session.moved = true;
    options.apply(session.value, session.plan, event);
    return true;
  };

  // Клавиатура грифа — через общеклиентский диспетчер: пока гриф в фокусе,
  // его контекст на вершине стека; события обрабатывает один слушатель
  // `lib/keymap.ts` (ADR b420b08c, задача fd3d84f4).
  const contextId = `splitter-${(splitterContextSeq += 1)}`;
  defineKeyContext({
    id: contextId,
    bindings: [
      // Прежний обработчик коммитил размер на Enter НЕЗАВИСИМО от модификаторов
      // — набор выражен привязками (`lib/keymap-chords.ts`).
      binding('splitter.commit', handleKey),
      binding('splitter.cancel', handleKey),
      binding('splitter.left', handleKey),
      binding('splitter.right', handleKey),
      binding('splitter.up', handleKey),
      binding('splitter.down', handleKey),
      binding('splitter.home', handleKey),
      binding('splitter.end', handleKey),
    ],
  });
  let releaseContext: (() => void) | null = null;
  element.addEventListener('focus', () => {
    releaseContext ??= pushKeyContext(contextId);
  });

  // Потеря фокуса снимает контекст и завершает сессию: размер, выставленный
  // клавиатурой, коммитится.
  element.addEventListener('blur', () => {
    releaseContext?.();
    releaseContext = null;
    if (keyboard === null) return;
    const session = keyboard;
    keyboard = null;
    finishKeyboard(session);
  });

  element.addEventListener('pointerdown', (event: PointerEvent) => {
    if (event.button !== 0) return;
    const plan = options.plan();
    if (plan === null) return;
    const activePlan: SplitterPlan = plan;
    const sign: SplitterSign = activePlan.sign ?? 1;
    event.preventDefault();

    const stateHost = hostOf(options.stateHost, null);
    element.setPointerCapture(event.pointerId);
    element.classList.add(DRAGGING_CLASS);
    if (stateHost !== null && options.stateClass !== undefined) {
      stateHost.classList.add(options.stateClass);
    }

    const startX = event.clientX;
    const startY = event.clientY;
    let value = activePlan.start;
    let moved = false;
    let finished = false;
    // Живое применение объединяется по кадрам: длинный список на каждое
    // движение указателя не пересчитывается, а отпускание/потеря захвата
    // сбрасывают отложенное значение до коммита — скачка при отпускании нет.
    let pendingValue: number | null = null;
    let pendingEvent: PointerEvent | null = null;
    let rafId: number | null = null;

    const flushPending = (): void => {
      if (rafId !== null) {
        if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (pendingValue === null) return;
      const nextValue = pendingValue;
      const nextEvent = pendingEvent;
      pendingValue = null;
      pendingEvent = null;
      options.apply(nextValue, activePlan, nextEvent);
    };

    const scheduleApply = (ev: PointerEvent, nextValue: number): void => {
      pendingValue = nextValue;
      pendingEvent = ev;
      if (rafId !== null) return;
      if (typeof requestAnimationFrame !== 'function') {
        flushPending();
        return;
      }
      let ranSync = false;
      const id = requestAnimationFrame(() => {
        ranSync = true;
        rafId = null;
        flushPending();
      });
      // Синхронная заглушка requestAnimationFrame (тесты) уже выполнила
      // колбэк: не оставляем «висящий» id, иначе следующий кадр не запланируется.
      if (!ranSync) rafId = id;
    };

    const requested = (ev: PointerEvent): number => {
      if (options.resolve !== undefined) return options.resolve(ev, activePlan);
      const delta = activePlan.axis === 'x' ? ev.clientX - startX : ev.clientY - startY;
      return activePlan.start + sign * delta;
    };

    function removeListeners(): void {
      element.removeEventListener('pointermove', onMove);
      element.removeEventListener('pointerup', onUp);
      element.removeEventListener('pointercancel', onUp);
      element.removeEventListener('lostpointercapture', onLostCapture);
    }

    function onMove(ev: PointerEvent): void {
      moved = true;
      value = clampToPlan(requested(ev), activePlan);
      scheduleApply(ev, value);
    }

    function onUp(ev: PointerEvent): void {
      if (finished) return;
      finished = true;
      removeListeners();
      flushPending();
      try {
        element.releasePointerCapture(ev.pointerId);
      } catch {
        /* already released — ignore */
      }
      element.classList.remove(DRAGGING_CLASS);
      if (stateHost !== null && options.stateClass !== undefined) {
        stateHost.classList.remove(options.stateClass);
      }
      options.commit?.(value, activePlan, moved);
    }

    // Потеря захвата указателя (окно потеряло фокус, система забрала
    // указатель) завершает драг ровно один раз: иначе слушатели и класс
    // `dragging` оставались бы на элементе, а коммит не происходил.
    function onLostCapture(_ev: Event): void {
      if (finished) return;
      finished = true;
      removeListeners();
      flushPending();
      element.classList.remove(DRAGGING_CLASS);
      if (stateHost !== null && options.stateClass !== undefined) {
        stateHost.classList.remove(options.stateClass);
      }
      options.commit?.(value, activePlan, moved);
    }

    element.addEventListener('pointermove', onMove);
    element.addEventListener('pointerup', onUp);
    element.addEventListener('pointercancel', onUp);
    element.addEventListener('lostpointercapture', onLostCapture);
  });

  return {
    isKeyboardSessionActive: () => keyboard !== null,
    cancelKeyboard: (): boolean => {
      if (keyboard === null) return false;
      const session = keyboard;
      keyboard = null;
      options.apply(session.plan.start, session.plan, null);
      options.commit?.(session.plan.start, session.plan, false);
      return true;
    },
  };
}

/**
 * Создаёт разделитель и сразу вешает драг; возвращает элемент для разметки
 * владельца. Гриф добавляется, если `grip` не `null`.
 */
export function uiSplitter(options: SplitterOptions): HTMLElement {
  const element = splitterElement(options.extraClass);
  if (options.grip !== null) {
    element.classList.add(SPLITTER_GRIP_CLASS);
    element.textContent = options.grip ?? GRIP_GLYPH;
  }
  wireSplitter(element, options);
  return element;
}
