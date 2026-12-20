/**
 * Поле ввода — единый фасад `lib/ui` (задача f351b894, требование e64083b5
 * «Поля и переключатели — фасады lib/ui над Web Awesome», ADR 03eb2c61,
 * инвентаризация 3fc7c54d — раздел «Field»).
 *
 * **Состав фасада.** Единый набор поля: подпись, подсказка, строка ошибки,
 * кнопка очистки и состояния (hover / focus / disabled / readonly). Режимы
 * контрола: однострочный ({@link fieldInput}), многострочный
 * ({@link fieldTextarea}), числовой (`fieldInput({ type: 'number', min, max,
 * step })`) и выбор из закрытого списка ({@link fieldSelect}). Строка поля
 * собирается {@link fieldRow}; очистка — {@link wrapClearable} (перенесена из
 * `editor/value-editor.ts`).
 *
 * **Реализация — нативная, а не `wa-input`.** Web Awesome Core подключён и
 * красится токенами (задача 95dd50b9), но фасад намеренно строит НАТИВНЫЙ
 * `<input>`/`<textarea>`:
 *  1. **Тестируемость.** Юнит-тесты клиента идут на общем DOM-шиме
 *     (`tests/dom-shim.ts`), custom elements вендора в нём не исполняются —
 *     у `wa-input` не было бы ни `.value`, ни событий, и почти все тесты
 *     полей стали бы непроверяемыми. Тот же довод, что у `./tabs.ts` (свои
 *     вкладки) и `./button.ts` (нативный `<button>`), прецедент этапа 1.
 *  2. **Совместимость потребителей.** Экраны читают `.value`, `valueAsNumber`
 *     и события `input`/`change` — нативный контрол сохраняет их без правок.
 *  3. **Плотность ETN важнее.** Вид задаётся токенами (`./field.css`), обе темы
 *     работают через `[data-theme]`.
 * API фасада стабилен: подмена реализации на `wa-input` позже не тронет
 * потребителей (ADR 03eb2c61, следствие «API фасадов стабилен»).
 *
 * Самодельные поля (`el('input', 'text-input')` и подобные) в рендерере
 * запрещены — сторож `guard-ui-fields.test.ts`. Базовые классы объявлены
 * только здесь: `ui-input`, `ui-textarea`, `ui-field`, `ui-field-label`,
 * `ui-field-hint`, `ui-field-counter`, `ui-clearable`.
 *
 * **Предел со счётчиком** (`FieldRowOptions.limit`) — жёсткий лимит по знакам
 * Unicode (кодовым точкам) с счётчиком `N/макс` в строке поля. Предел НЕ
 * делегируется нативному `maxLength` (тот считает UTF-16-единицы и может
 * разрезать суррогатную пару): ввод и вставка обрезаются до предела в
 * обработчике `input`, обрезанный текст остаётся видимым в поле.
 */

import { div, el, span } from '../dom.js';
import { t } from '../i18n.js';
import { codePointLength } from '../text.js';
import { fieldError } from './messages.js';

/** Класс строки поля (подпись + контрол + подсказка + ошибка). */
export const FIELD_CLASS = 'ui-field';

/** Класс подписи поля. */
export const FIELD_LABEL_CLASS = 'ui-field-label';

/** Класс подсказки поля (серый текст под контролом). */
export const FIELD_HINT_CLASS = 'ui-field-hint';

/**
 * Класс счётчика предела поля (`N/макс`). Объявлен только здесь: самодельный
 * счётчик вне фасада запрещён сторожем `guard-ui-fields.test.ts`.
 */
export const FIELD_COUNTER_CLASS = 'ui-field-counter';

/**
 * Класс строки «длина значения + пометка предела» у полей со счётчиком
 * {@link fieldLengthHint}. Собирается только здесь — у потребителей нет своей
 * разметки счётчика (`guard-ui-fields.test.ts`).
 */
export const FIELD_LENGTH_CLASS = 'ui-field-length';

/** Класс пометки о превышении предела в строке {@link FIELD_LENGTH_CLASS}. */
export const FIELD_LENGTH_MARK_CLASS = 'ui-field-length-mark';

/** Базовый класс однострочного/числового контрола. */
export const FIELD_CONTROL_CLASS = 'ui-input';

/** Класс многострочного контрола (в дополнение к {@link FIELD_CONTROL_CLASS}). */
export const FIELD_MULTILINE_CLASS = 'ui-textarea';

/** Класс состояния «только чтение» и «выключено» помечаются атрибутом. */
export const FIELD_DISABLED_CLASS = 'ui-field--disabled';

/** Обёртка поля с кнопкой очистки. */
export const FIELD_CLEARABLE_CLASS = 'ui-clearable';

/** Кнопка очистки внутри обёртки. */
export const FIELD_CLEAR_BTN_CLASS = 'ui-clearable-btn';

/** Типы контрола однострочного поля (закрытый словарь фасада). */
export type FieldInputType =
  | 'text'
  | 'url'
  | 'search'
  | 'password'
  | 'number'
  | 'date'
  | 'datetime-local'
  | 'time';

/** Общие опции контрола поля (однострочного и многострочного). */
export interface FieldControlOptions {
  /** id контрола (для `htmlFor` подписи). */
  id?: string;
  /** Начальное значение. */
  value?: string;
  placeholder?: string;
  disabled?: boolean;
  readonly?: boolean;
  required?: boolean;
  /** Доступное имя, когда рядом нет видимой подписи. */
  ariaLabel?: string;
  /** Нативная подсказка (`title`). */
  title?: string;
  spellcheck?: boolean;
  /**
   * Дополнительные классы-МОДИФИКАТОРЫ прикладного слоя (например,
   * `chrono-meta-input`). Роли и состояния задавать здесь нельзя.
   */
  extraClass?: string;
  /**
   * Не добавлять базовый класс {@link FIELD_CONTROL_CLASS}: специализированные
   * виджеты (`st-f-input`, `entity-chip-input`, `search-input`) носят своё
   * оформление и не должны получать базовое.
   */
  bare?: boolean;
  onInput?: (value: string, event: Event) => void;
  onChange?: (value: string, event: Event) => void;
}

/** Опции однострочного/числового контрола. */
export interface FieldInputOptions extends FieldControlOptions {
  /** Тип; по умолчанию `text`. */
  type?: FieldInputType;
  min?: string | number;
  max?: string | number;
  step?: string | number;
  maxLength?: number;
}

/** Опции многострочного контрола. */
export interface FieldTextareaOptions extends FieldControlOptions {
  rows?: number;
}

/** Один вариант закрытого списка {@link fieldSelect}. */
export interface FieldSelectOption {
  value: string;
  label: string;
}

/** Опции выбора из закрытого списка. */
export interface FieldSelectOptions extends FieldControlOptions {
  /** Варианты в порядке показа. */
  options: ReadonlyArray<FieldSelectOption>;
}

/** Контролы, которые собирает фасад поля. */
type FieldControlElement = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

/** Собирает строку классов контрола: базовый (если не `bare`) + модификаторы. */
function controlClass(o: FieldControlOptions, base: string): string {
  const parts: string[] = [];
  if (o.bare !== true) parts.push(base);
  if (o.extraClass !== undefined && o.extraClass.trim() !== '') parts.push(o.extraClass.trim());
  return parts.join(' ');
}

/** Навешивает общие для всех контролов атрибуты и обработчики. */
function applyCommon(node: FieldControlElement, o: FieldControlOptions): void {
  if (o.id !== undefined) node.id = o.id;
  if (o.value !== undefined) node.value = o.value;
  if (o.placeholder !== undefined && 'placeholder' in node) node.placeholder = o.placeholder;
  if (o.disabled === true) node.disabled = true;
  if (o.readonly === true && 'readOnly' in node) node.readOnly = true;
  if (o.required === true) node.required = true;
  if (o.title !== undefined) node.title = o.title;
  if (o.ariaLabel !== undefined) node.setAttribute('aria-label', o.ariaLabel);
  if (o.spellcheck !== undefined) node.spellcheck = o.spellcheck;
  if (o.onInput !== undefined) node.addEventListener('input', (e) => o.onInput!(node.value, e));
  if (o.onChange !== undefined) node.addEventListener('change', (e) => o.onChange!(node.value, e));
}

/**
 * Однострочное/числовое поле. Возвращает сам контрол: потребители читают
 * `.value`/`.valueAsNumber` и вешают события как раньше.
 */
export function fieldInput(o: FieldInputOptions = {}): HTMLInputElement {
  const node = el('input', controlClass(o, FIELD_CONTROL_CLASS));
  node.type = o.type ?? 'text';
  if (o.min !== undefined) node.min = String(o.min);
  if (o.max !== undefined) node.max = String(o.max);
  if (o.step !== undefined) node.step = String(o.step);
  if (o.maxLength !== undefined) node.maxLength = o.maxLength;
  applyCommon(node, o);
  return node;
}

/** Многострочное поле. */
export function fieldTextarea(o: FieldTextareaOptions = {}): HTMLTextAreaElement {
  const node = el('textarea', controlClass(o, FIELD_CONTROL_CLASS));
  if (o.bare !== true) node.classList.add(FIELD_MULTILINE_CLASS);
  if (o.rows !== undefined) node.rows = o.rows;
  applyCommon(node, o);
  return node;
}

/**
 * Выбор одного значения из закрытого списка — `<select>` с базовым видом
 * поля (`ui-input`). Список задаёт потребитель; фасад владеет разметкой,
 * состоянием и событиями, чтобы экраны не собирали свои контролы (правило
 * «один вид на все случаи» `lib/ui`).
 */
export function fieldSelect(o: FieldSelectOptions): HTMLSelectElement {
  const node = el('select', controlClass(o, FIELD_CONTROL_CLASS));
  for (const option of o.options) {
    const item = el('option');
    item.value = option.value;
    item.textContent = option.label;
    node.append(item);
  }
  applyCommon(node, o);
  return node;
}

/**
 * Предел значения поля по знакам Unicode (кодовым точкам) со счётчиком.
 *
 * `max` ограничивает ввод и вставку: значение длиннее предела обрезается до
 * него в обработчике `input` и остаётся видимым в поле. Нативный `maxLength`
 * опция не задаёт — он считает UTF-16-единицы и режет суррогатную пару.
 */
export interface FieldLimitOptions {
  /** Максимум знаков: `[...value].length`, не UTF-16-единиц. */
  max: number;
  /** Показывать счётчик `N/макс` в строке поля; по умолчанию — да. */
  counter?: boolean;
}

/** Опции строки поля. */
export interface FieldRowOptions {
  /** Подпись; пусто — строки подписи нет. */
  label?: string;
  /** Контрол (обычно {@link fieldInput} / {@link fieldTextarea}). */
  control: HTMLElement;
  /** id контрола для связи подписи (`<label for>`). */
  id?: string;
  /** Подсказка под контролом. */
  hint?: string;
  /** Строка ошибки: текст или готовый узел (`fieldError`). */
  error?: string | HTMLElement;
  /**
   * Кнопка очистки: контрол оборачивается {@link wrapClearable} с этим
   * обработчиком (значение → пусто).
   */
  clear?: () => void;
  /** Предел ввода/вставки по кодовым точкам со счётчиком `N/макс`. */
  limit?: FieldLimitOptions;
  /** Дополнительные классы строки. */
  class?: string;
}

/** Связка предела со строкой поля: счётчик и пересчёт после внешней правки. */
interface FieldLimitBinding {
  /** Элемент счётчика; `null` — счётчик не показывается. */
  counter: HTMLElement | null;
  /** Пересчитать счётчик (после программного изменения значения). */
  sync: () => void;
}

/**
 * Подключает к контролу предел по кодовым точкам. Ввод и вставка длиннее
 * предела обрезаются в самом контроле — обрезанный текст виден, нативный
 * `maxLength` не трогается. Возвращает счётчик и пересчёт для программных
 * изменений значения (например, кнопкой очистки).
 */
function bindFieldLimit(control: HTMLElement, limit: FieldLimitOptions): FieldLimitBinding {
  const max = Math.max(0, Math.floor(limit.max));
  const node = control as HTMLInputElement | HTMLTextAreaElement;
  const counter = limit.counter === false ? null : span('', `${FIELD_HINT_CLASS} ${FIELD_COUNTER_CLASS}`);
  const sync = (): void => {
    if (counter !== null) {
      const length = typeof node.value === 'string' ? codePointLength(node.value) : 0;
      counter.textContent = `${length}/${max}`;
    }
  };
  node.addEventListener('input', () => {
    const points = typeof node.value === 'string' ? [...node.value] : [];
    if (points.length > max) node.value = points.slice(0, max).join('');
    sync();
  });
  sync();
  return { counter, sync };
}

/**
 * Пределы длины ЗНАЧЕНИЯ поля для пометки в подписи поля: жёсткий предел —
 * ошибка (значение сверх него не сохранится), рекомендуемый — предупреждение
 * (набор и сохранение не блокируются).
 *
 * Пометка сама НЕ ограничивает ввод: блокировка роста — забота контрола
 * (у markdown-поля — фильтр транзакций CodeMirror), потому что предел
 * сохранённого длинного значения не должен его обрезать.
 */
export interface FieldLengthHintOptions {
  /** Жёсткий предел: превышение — ошибка (требование 8dae3d86). */
  hard?: number;
  /** Рекомендуемый предел: превышение — предупреждение (275f708e, a3bcc5a1). */
  recommended?: number;
  /**
   * Показывать счётчик `N/предел`; по умолчанию — да, когда задан предел.
   * Отображаемый предел — рекомендуемый, иначе жёсткий.
   */
  counter?: boolean;
  /**
   * Пометка превышения жёсткого предела; по умолчанию — да. `false` нужен
   * техническому пределу, у которого нет серверной проверки: рост блокируется,
   * но «изменения не сохранятся» было бы неправдой (решение предполёта
   * 14.12.2026, технический 20 000).
   */
  markHard?: boolean;
}

/** Строка «счётчик + пометка»: узел для вставки в подпись поля. */
export interface FieldLengthHintHandle {
  /** Готовая строка; `hidden`, пока счётчика и пометки нет. */
  element: HTMLElement;
  /** Пересчитать по длине значения в знаках Unicode (кодовых точках). */
  update(length: number): void;
}

/** Положительный конечный предел из опции; `undefined` — предела нет. */
function normalizeLimit(limit: number | undefined): number | undefined {
  if (limit === undefined || !Number.isFinite(limit) || limit < 0) return undefined;
  return Math.floor(limit);
}

/**
 * Строка «длина значения + пометка предела» для подписи поля
 * ({@link FIELD_LENGTH_CLASS}). Единая реализация счётчика: самодельные
 * счётчики вне фасада запрещены сторожем `guard-ui-fields.test.ts`.
 *
 * Пометки различаются по смыслу и виду: жёсткий предел — ошибка (класс
 * `ui-field-length--error`), рекомендуемый — предупреждение
 * (`ui-field-length--warning`). Текст берётся из словаря (`fieldLength.*`).
 */
export function fieldLengthHint(o: FieldLengthHintOptions): FieldLengthHintHandle {
  const hard = normalizeLimit(o.hard);
  const recommended = normalizeLimit(o.recommended);
  const displayLimit = recommended ?? hard;
  const element = span('', FIELD_LENGTH_CLASS);
  const counter =
    o.counter === false || displayLimit === undefined
      ? null
      : span('', `${FIELD_HINT_CLASS} ${FIELD_COUNTER_CLASS}`);
  const mark = span('', `${FIELD_HINT_CLASS} ${FIELD_LENGTH_MARK_CLASS}`);
  if (counter !== null) element.append(counter);
  element.append(mark);
  const update = (length: number): void => {
    const overHard = hard !== undefined && o.markHard !== false && length > hard;
    const overRecommended = recommended !== undefined && length > recommended;
    if (counter !== null && displayLimit !== undefined) {
      counter.textContent = `${length}/${displayLimit}`;
    }
    if (overHard) {
      mark.textContent = t('fieldLength.overHard', String(hard));
    } else if (overRecommended) {
      mark.textContent = t('fieldLength.overRecommended', String(recommended));
    } else {
      mark.textContent = '';
    }
    mark.hidden = mark.textContent === '';
    element.classList.toggle(`${FIELD_LENGTH_CLASS}--error`, overHard);
    element.classList.toggle(`${FIELD_LENGTH_CLASS}--warning`, !overHard && overRecommended);
    element.hidden = counter === null && mark.hidden;
  };
  update(0);
  return { element, update };
}

/**
 * Строка поля: подпись + контрол (+ кнопка очистки) + подсказка + строка
 * ошибки. Заменяет `field()` из `lib/dialog.ts` и самодельные `div('field')`.
 */
export function fieldRow(o: FieldRowOptions): HTMLDivElement {
  const row = div(FIELD_CLASS);
  if (o.class !== undefined && o.class.trim() !== '') row.classList.add(...o.class.trim().split(/\s+/));
  if (o.label !== undefined && o.label !== '') {
    const label = el('label', FIELD_LABEL_CLASS, o.label);
    if (o.id !== undefined) label.htmlFor = o.id;
    row.append(label);
  }
  const limit = o.limit !== undefined ? bindFieldLimit(o.control, o.limit) : null;
  const clear = o.clear;
  row.append(
    clear !== undefined
      ? wrapClearable(o.control, () => {
          clear();
          limit?.sync();
        })
      : o.control,
  );
  if (o.hint !== undefined && o.hint !== '') {
    row.append(span(o.hint, FIELD_HINT_CLASS));
  }
  if (limit !== null && limit.counter !== null) row.append(limit.counter);
  if (o.error !== undefined) {
    row.append(typeof o.error === 'string' ? fieldError(o.error) : o.error);
  }
  return row;
}

/**
 * Оборачивает поле ввода кнопкой «✕» очистки значения (приёмка 0.8.1):
 * у любого поля ввода должен быть однозначный способ убрать значение
 * целиком. У пустого поля кнопка скрыта — очищать нечего (ошибка a8e9eef1);
 * видимость следит за событиями `input`/`change`, за самой очисткой и за
 * ПРОГРАММНОЙ установкой значения (ошибка e75e66c8, задача 11055e57): обёртка
 * перехватывает присваивание `input.value = ...` и пересчитывает кнопку сама,
 * поэтому звать отдельный синхронизатор из апдейтеров значения не нужно.
 *
 * Перенесена из `editor/value-editor.ts` в фасад поля (требование e64083b5:
 * «clearable поглощается Field»); поля дат панели фильтра «Структур»
 * используют её напрямую.
 */
export function wrapClearable(input: HTMLElement, onClear: () => void): HTMLElement {
  const wrap = div(FIELD_CLEARABLE_CLASS);
  wrap.append(input);
  const btn = el('button', FIELD_CLEAR_BTN_CLASS, '✕');
  btn.type = 'button';
  btn.title = t('actions.reset');
  // Доступное имя — тот же локализованный текст: собственный «✕» ничего не
  // сообщает скринридеру, а подсказка `title` служит лишь fallback (задача
  // `5e4b3ddb`: aria-label кнопки очистки локализован ru/en/zh).
  btn.setAttribute('aria-label', btn.title);
  const sync = (): void => {
    const node = input as HTMLInputElement;
    btn.hidden = typeof node.value === 'string' && node.value === '';
  };
  btn.addEventListener('click', (event) => {
    event.stopPropagation();
    onClear();
    sync();
  });
  input.addEventListener('input', sync);
  input.addEventListener('change', sync);
  // Программная установка значения (`input.value = ...`) не порождает
  // `input`/`change` — без перехвата «✕» расходилась со значением (ошибка
  // e75e66c8: апдейтер значения забывал синхронизировать кнопку).
  watchValueAssignment(input, sync);
  sync();
  wrap.append(btn);
  return wrap;
}

/**
 * Следит за ПРОГРАММНОЙ установкой значения контрола: подменяет свойство
 * `value` элемента так, чтобы после записи вызывался `onSet`. В DOM `value` —
 * аксессор прототипа (`HTMLInputElement`/`HTMLTextAreaElement`/
 * `HTMLSelectElement`), в DOM-шиме тестов — собственное поле данных; поддержаны
 * обе формы. Диспатч `input`/`change` не годится: в режиме `commitOn: 'change'`
 * он запустил бы сохранение.
 */
function watchValueAssignment(input: HTMLElement, onSet: () => void): void {
  let descriptor: PropertyDescriptor | undefined;
  let proto: object | null = Object.getPrototypeOf(input) as object | null;
  while (proto !== null && descriptor === undefined) {
    descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
    proto = Object.getPrototypeOf(proto) as object | null;
  }
  const read = descriptor?.get;
  const write = descriptor?.set;
  if (typeof read === 'function' && typeof write === 'function') {
    Object.defineProperty(input, 'value', {
      configurable: true,
      enumerable: true,
      get(this: HTMLElement): unknown {
        return read.call(this);
      },
      set(this: HTMLElement, next: unknown): void {
        write.call(this, next);
        onSet();
      },
    });
    return;
  }
  const own = Object.getOwnPropertyDescriptor(input, 'value');
  if (own === undefined || !('value' in own)) return;
  let current: unknown = own.value;
  Object.defineProperty(input, 'value', {
    configurable: true,
    enumerable: own.enumerable === true,
    get(): unknown {
      return current;
    },
    set(next: unknown): void {
      current = next;
      onSet();
    },
  });
}

/**
 * Переключает вид «выключено» на строке поля (`.ui-field--disabled`): нужен
 * там, где контрол не получает атрибут `disabled` (например, поле зависит от
 * чужого чекбокса), а приглушить строку надо.
 */
export function setFieldDisabled(row: HTMLElement, disabled: boolean): void {
  row.classList.toggle(FIELD_DISABLED_CLASS, disabled);
}
