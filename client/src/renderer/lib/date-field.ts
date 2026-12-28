/**
 * Компонентное поле даты «дата + календарь + очистка» (0.10.1, итерация
 * приёмки №8, п.4; элемент интерфейса «Поле периода» 2f14de06).
 *
 * Одно переиспользуемое поле: редактируемый ввод «голой даты» `YYYY-MM-DD`
 * (без времени) и две иконочные кнопки справа —
 *  • «календарь» ({@link svgIcon} `calendar-month`) — открывает внешний выбор
 *    даты/периода (диалог `lib/date-period-dialog.ts` передаётся колбэком
 *    {@link DateFieldOptions.onPick}, компонент не знает о модальности);
 *  • «крестик» (`x`) — очищает поле.
 *
 * **Полоса таймлапса (волна 28, ошибка 581f5edb, замечание заказчика
 * 28.12.2026).** Крестик очистки в поле полосы не рисуется (`hideClear: true`),
 * а ручная очистка (Backspace/Delete всех сегментов) не принимается
 * (`revertOnEmpty: true`): поле возвращается к прежнему значению даты. API
 * очистки компоненты для прочих потребителей (диалоги периода, напоминания,
 * фильтры) не меняется.
 *
 * **Сегментная маска (волна 27, ошибка 4341a02a, решение заказчика 28.12.2026).**
 * Ввод показывает три сегмента `yyyy|MM|dd` через разделители «-» — вид как у
 * нативного `<input type="date">` в редакторе мысли, но в фиксированном порядке
 * год-месяц-день (нативный формат диктуется локалью ОС и yyyy-MM-dd не даёт).
 * Фокус один — настоящий `<input>` остаётся фокусируемой единицей компоненты
 * (фасад `lib/ui/field.ts`, своих `<input>` не заводим, стандарт a2488f05);
 * сегменты — визуальный слой поверх него (`aria-hidden`), значение и события
 * `input`/`change` — у ввода, поэтому потребители и сценарии не меняются.
 * Активный сегмент подсвечен; цифры заполняют сегмент и переходят к следующему;
 * ←/→ и Tab/Shift+Tab ходят по сегментам (на краю обхода Tab не гасится —
 * фокус штатно уходит к соседнему контролу, обход панелей/F6 не ломается);
 * Backspace удаляет последнюю цифру сегмента (в пустом — шаг к предыдущему),
 * Delete очищает сегмент. Частичный/невалидный ввод валидируется как раньше:
 * `change`/`blur` откатывает к последнему корректному значению (пустая строка —
 * «не задано», либо прежнее значение при `revertOnEmpty`). Подсказка сегментов —
 * части существующего словарного ключа
 * `dateField.placeholder.ggggMmDd` (слова без новых строк не заводятся).
 *
 * Валидация та же, что у полей диалога `lib/date-period-dialog.ts`:
 * неразобранная строка откатывается к последнему корректному значению
 * (пустая строка — допустимое «не задано»). Валидатор даты общий —
 * `isValidLocalDay` из `lib/dates.ts`.
 *
 * Кросс-граничная проверка «С» ≤ «По» — обязанность потребителя (панель
 * периода `lib/period-editor.ts` использует `setPeriodFrom`/`setPeriodTo` из
 * диалога): поле отвечает только за одну дату.
 */

import { div, span } from './dom.js';
import { isValidLocalDay } from './dates.js';
import { svgIcon } from './ui/icon.js';
import { iconButton } from './ui/button.js';
import { fieldInput } from './ui/field.js';
import { t } from './i18n.js';

/** Класс корня поля. */
export const DATE_FIELD_CLASS = 'date-field';
/** Класс ввода даты. */
export const DATE_FIELD_INPUT_CLASS = 'date-field-input';
/** Класс кнопки-календаря. */
export const DATE_FIELD_PICK_CLASS = 'date-field-pick';
/** Класс кнопки очистки. */
export const DATE_FIELD_CLEAR_CLASS = 'date-field-clear';
/** Класс обёртки ввода и сегментной маски. */
export const DATE_FIELD_MASK_CLASS = 'date-field-mask';
/** Класс визуального слоя сегментов. */
export const DATE_FIELD_SEGMENTS_CLASS = 'date-field-segments';
/** Класс сегмента даты (год/месяц/день). */
export const DATE_FIELD_SEGMENT_CLASS = 'date-field-segment';
/** Класс активного сегмента. */
export const DATE_FIELD_SEGMENT_ACTIVE_CLASS = 'date-field-segment--active';
/** Класс пустого сегмента (показана подсказка). */
export const DATE_FIELD_SEGMENT_EMPTY_CLASS = 'date-field-segment--empty';
/** Класс разделителя «-» между сегментами. */
export const DATE_FIELD_SEPARATOR_CLASS = 'date-field-sep';
/** Класс выключенного поля (для приглушения маски). */
export const DATE_FIELD_DISABLED_CLASS = 'date-field--disabled';

/** Имена сегментов в порядке маски `yyyy-MM-dd`. */
export const DATE_FIELD_SEGMENT_NAMES = ['year', 'month', 'day'] as const;

/** Максимум цифр в сегментах: год 4, месяц 2, день 2. */
const SEGMENT_MAX = [4, 2, 2] as const;

/** Индекс сегмента маски. */
type SegmentIndex = 0 | 1 | 2;

/** Цифры трёх сегментов маски. */
type SegmentDigits = [string, string, string];

/** Опции {@link dateField}. */
export interface DateFieldOptions {
  /** Начальное значение `YYYY-MM-DD` (`''` — пусто). */
  value?: string;
  /** Доступное имя ввода (когда рядом нет видимой подписи). */
  ariaLabel?: string;
  disabled?: boolean;
  /**
   * Открыть внешний выбор даты/периода и вернуть дату для ЭТОГО поля
   * (`null` — отказ). Побочные эффекты на другие границы — на стороне
   * потребителя. Не задан — кнопка-календарь не показывается.
   */
  onPick?: () => Promise<string | null>;
  /** Новое значение поля: валидная дата `YYYY-MM-DD` либо `''` (очистка). */
  onChange?: (value: string) => void;
  /**
   * Не рисовать собственный крестик очистки. Нужно, когда поле встроено в
   * контейнер со своей единой кнопкой очистки/сброса (датовый виджет дерева
   * отбора, ошибка заказчика 2026-10-14, п.11д) — второй крестик не нужен.
   */
  hideClear?: boolean;
  /**
   * Пустой ввод при ручной очистке не принимается: поле возвращается к
   * прежнему значению (волна 28, ошибка 581f5edb). Нужно полю полосы
   * таймлапса, где дата всегда задана; явный крестик очистки и `setValue('')`
   * для прочих потребителей не меняются.
   */
  revertOnEmpty?: boolean;
}

/** Рукоятка поля даты. */
export interface DateFieldHandle {
  root: HTMLElement;
  input: HTMLInputElement;
  /** Текущее значение (`YYYY-MM-DD` или `''`). */
  value(): string;
  /** Задать значение без вызова `onChange`. */
  setValue(value: string): void;
  /**
   * Включить/выключить всё поле (ввод, календарь и очистку) — например,
   * граница периода активна только в режиме «указанная дата».
   */
  setDisabled(disabled: boolean): void;
}

/** Допустимое «голое» значение поля. */
function normalize(value: string | undefined): string {
  const text = (value ?? '').trim();
  return isValidLocalDay(text) ? text : '';
}

/** Пустые сегменты маски. */
function emptySegments(): SegmentDigits {
  return ['', '', ''];
}

/**
 * Разбирает черновик `input.value` в цифры сегментов маски. Понимает полный
 * `yyyy-MM-dd`, частичный `yyyy-MM` / `yyyy` и слитную запись из цифр
 * (`20260913`): всё, что вне сегмента, при серверной/программной установке
 * просто отбрасывается, а валидацию решения делает `commit`.
 */
function parseSegmentDraft(raw: string): SegmentDigits {
  const text = raw.trim();
  if (text === '') return emptySegments();
  if (text.includes('-')) {
    const parts = text.split('-');
    return [
      (parts[0] ?? '').replace(/\D/g, '').slice(0, SEGMENT_MAX[0]),
      (parts[1] ?? '').replace(/\D/g, '').slice(0, SEGMENT_MAX[1]),
      (parts[2] ?? '').replace(/\D/g, '').slice(0, SEGMENT_MAX[2]),
    ];
  }
  const digits = text.replace(/\D/g, '');
  return [
    digits.slice(0, SEGMENT_MAX[0]),
    digits.slice(SEGMENT_MAX[0], SEGMENT_MAX[0] + SEGMENT_MAX[1]),
    digits.slice(SEGMENT_MAX[0] + SEGMENT_MAX[1], SEGMENT_MAX[0] + SEGMENT_MAX[1] + SEGMENT_MAX[2]),
  ];
}

/** Собирает цифры сегментов в строку черновика (`input.value`). */
function composeSegmentDraft(segments: SegmentDigits): string {
  if (segments[0] === '' && segments[1] === '' && segments[2] === '') return '';
  return segments.join('-').replace(/-+$/, '');
}

/** Части подсказки маски из существующего словарного ключа (`ГГГГ-ММ-ДД`). */
function segmentPlaceholders(): [string, string, string] {
  const parts = t('dateField.placeholder.ggggMmDd').split('-');
  return [parts[0] || 'YYYY', parts[1] || 'MM', parts[2] || 'DD'];
}

/**
 * Собирает поле даты. `onChange` зовётся только на реальное изменение
 * (валидный ввод или очистка), не на откат невалидного ввода.
 */
export function dateField(opts: DateFieldOptions = {}): DateFieldHandle {
  let current = normalize(opts.value);

  const root = div(DATE_FIELD_CLASS);
  if (opts.disabled === true) root.classList.add(DATE_FIELD_DISABLED_CLASS);
  const mask = div(DATE_FIELD_MASK_CLASS);
  const input = fieldInput({
    type: 'text',
    extraClass: DATE_FIELD_INPUT_CLASS,
    value: current,
    placeholder: t('dateField.placeholder.ggggMmDd'),
    maxLength: 10,
    title: t('dateField.title.dateFormateGgggMmDd'),
    ariaLabel: opts.ariaLabel,
    disabled: opts.disabled === true,
  });
  input.inputMode = 'numeric';
  input.setAttribute('pattern', '\\d{4}-\\d{2}-\\d{2}');

  // Визуальная сегментная маска: три сегмента через «-», поверх прозрачного
  // текста ввода (сам ввод остаётся единственным фокусом и носителем значения).
  const placeholders = segmentPlaceholders();
  const segmentsOverlay = div(DATE_FIELD_SEGMENTS_CLASS);
  segmentsOverlay.setAttribute('aria-hidden', 'true');
  const segmentEls: HTMLSpanElement[] = DATE_FIELD_SEGMENT_NAMES.map((name) => {
    const segment = span('', DATE_FIELD_SEGMENT_CLASS);
    segment.setAttribute('data-segment', name);
    return segment;
  });
  segmentsOverlay.append(
    segmentEls[0]!,
    span('-', DATE_FIELD_SEPARATOR_CLASS),
    segmentEls[1]!,
    span('-', DATE_FIELD_SEPARATOR_CLASS),
    segmentEls[2]!,
  );
  mask.append(input, segmentsOverlay);
  root.append(mask);

  let segments: SegmentDigits = parseSegmentDraft(current);
  let active: SegmentIndex = 0;
  /**
   * Следующая цифра начинает сегмент заново (как выделенный сегмент нативного
   * поля): после фокуса, перехода стрелкой/Tab, клика или автоперехода.
   */
  let fresh = true;

  /** Перерисовать сегменты маски по цифрам и активному сегменту. */
  const render = (): void => {
    for (let i = 0; i < 3; i += 1) {
      const index = i as SegmentIndex;
      const digits = segments[index];
      const segment = segmentEls[index]!;
      segment.textContent = digits === '' ? placeholders[index]! : digits;
      segment.classList.toggle(DATE_FIELD_SEGMENT_EMPTY_CLASS, digits === '');
      segment.classList.toggle(DATE_FIELD_SEGMENT_ACTIVE_CLASS, index === active);
    }
  };

  /** Записать черновик сегментов в значение ввода (без события `input`). */
  const writeDraft = (): void => {
    input.value = composeSegmentDraft(segments);
  };

  /** Синхронизировать сегменты с внешним значением ввода. */
  const syncSegments = (raw: string): void => {
    segments = parseSegmentDraft(raw);
    fresh = true;
    render();
  };

  /** Сделать сегмент активным. */
  const setActive = (index: SegmentIndex): void => {
    active = index;
    fresh = true;
    render();
  };

  /** Шаг по сегментам; `false` — край маски (событие не перехватываем). */
  const moveActive = (delta: -1 | 1): boolean => {
    const next = active + delta;
    if (next < 0 || next > 2) return false;
    setActive(next as SegmentIndex);
    return true;
  };

  /** Ввод цифры в активный сегмент с автопереходом к следующему. */
  const typeDigit = (digit: string): void => {
    let index = active;
    if (fresh) {
      segments[index] = '';
      fresh = false;
    }
    if (segments[index].length >= SEGMENT_MAX[index]) {
      segments[index] = '';
      fresh = false;
    }
    segments[index] += digit;
    if (segments[index].length >= SEGMENT_MAX[index]) {
      if (index < 2) {
        index = (index + 1) as SegmentIndex;
        active = index;
        fresh = true;
      } else {
        fresh = false;
      }
    }
    writeDraft();
    render();
  };

  /** Backspace: последняя цифра активного сегмента; пустой — шаг назад. */
  const backspace = (): void => {
    const index = active;
    if (segments[index] !== '') {
      segments[index] = segments[index].slice(0, -1);
      fresh = false;
    } else if (index > 0) {
      active = (index - 1) as SegmentIndex;
      fresh = false;
    }
    writeDraft();
    render();
  };

  /** Delete: очистить активный сегмент целиком. */
  const deleteSegment = (): void => {
    segments[active] = '';
    fresh = true;
    writeDraft();
    render();
  };

  input.addEventListener('keydown', (event: KeyboardEvent) => {
    if (input.disabled) return;
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const key = event.key;
    if (key.length === 1 && key >= '0' && key <= '9') {
      event.preventDefault();
      typeDigit(key);
      return;
    }
    // Прочие печатные символы в маску не вставляем (как нативное поле даты).
    if (key.length === 1) {
      event.preventDefault();
      return;
    }
    if (key === 'ArrowLeft') {
      event.preventDefault();
      moveActive(-1);
      return;
    }
    if (key === 'ArrowRight') {
      event.preventDefault();
      moveActive(1);
      return;
    }
    if (key === 'Tab') {
      // На краю маски Tab не гасится: фокус штатно уходит к следующему
      // контролу (кнопка календаря и дальше), обход панелей/F6 не меняется.
      if (event.shiftKey) {
        if (moveActive(-1)) event.preventDefault();
      } else if (moveActive(1)) {
        event.preventDefault();
      }
      return;
    }
    if (key === 'Backspace') {
      event.preventDefault();
      backspace();
      return;
    }
    if (key === 'Delete') {
      event.preventDefault();
      deleteSegment();
    }
  });

  input.addEventListener('focus', () => {
    active = 0;
    fresh = true;
    render();
  });

  input.addEventListener('click', (event: MouseEvent) => {
    const x = typeof event.clientX === 'number' ? event.clientX : null;
    if (x === null) return;
    let best: SegmentIndex = active;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (let i = 0; i < segmentEls.length; i += 1) {
      const rect = segmentEls[i]!.getBoundingClientRect();
      if (x >= rect.left && x <= rect.right) {
        setActive(i as SegmentIndex);
        return;
      }
      const distance = x < rect.left ? rect.left - x : x - rect.right;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = i as SegmentIndex;
      }
    }
    setActive(best);
  });

  // Внешняя правка значения (вставка/автозаполнение/сценарий): только
  // обновляем сегменты, значение ввода не трогаем — валидацию решает commit.
  input.addEventListener('input', () => {
    segments = parseSegmentDraft(input.value);
    fresh = false;
    render();
  });

  /** Показать/скрыть крестик: чистить нечего у пустого поля. */
  const syncClear = (): void => {
    clearBtn.hidden = current === '';
  };

  /**
   * Зафиксировать ввод: валидная дата — принять, пустая — очистить (или
   * вернуть прежнее значение при `revertOnEmpty`), иначе откат.
   */
  const commit = (): void => {
    const raw = input.value.trim();
    if (raw === '') {
      if (opts.revertOnEmpty === true && current !== '') {
        input.value = current;
        syncSegments(current);
        return;
      }
      segments = emptySegments();
      fresh = true;
      render();
      if (current === '') return;
      current = '';
      syncClear();
      opts.onChange?.('');
      return;
    }
    if (!isValidLocalDay(raw)) {
      input.value = current;
      syncSegments(current);
      return;
    }
    if (raw === current) {
      syncSegments(current);
      return;
    }
    current = raw;
    input.value = raw;
    syncSegments(raw);
    syncClear();
    opts.onChange?.(raw);
  };
  input.addEventListener('change', commit);
  input.addEventListener('blur', commit);

  let picking = false;
  const pickBtn = iconButton({
    icon: svgIcon('calendar-month', 16),
    title: t('dateField.title.selectDateKalendare'),
    role: 'ghost',
    size: 's',
    class: DATE_FIELD_PICK_CLASS,
    disabled: opts.disabled === true,
    onClick: () => {
      if (opts.onPick === undefined || picking) return;
      picking = true;
      void opts
        .onPick()
        .then((value) => {
          if (value === null) return;
          const next = normalize(value);
          const changed = next !== current;
          input.value = next;
          current = next;
          syncSegments(next);
          syncClear();
          if (changed) opts.onChange?.(next);
        })
        .finally(() => {
          picking = false;
        });
    },
  });

  const clearBtn = iconButton({
    icon: svgIcon('x', 16),
    title: t('dateField.title.clearDate'),
    role: 'ghost',
    size: 's',
    class: DATE_FIELD_CLEAR_CLASS,
    disabled: opts.disabled === true,
    onClick: () => {
      input.value = '';
      segments = emptySegments();
      fresh = true;
      render();
      if (current === '') return;
      current = '';
      syncClear();
      opts.onChange?.('');
    },
  });

  if (opts.onPick !== undefined) root.append(pickBtn);
  // Свой крестик не рисуется, когда очисткой заведует контейнер (hideClear).
  if (opts.hideClear !== true) root.append(clearBtn);
  render();
  syncClear();

  return {
    root,
    input,
    value: () => current,
    setValue: (value: string) => {
      current = normalize(value);
      input.value = current;
      syncSegments(current);
      syncClear();
    },
    setDisabled: (disabled: boolean) => {
      root.classList.toggle(DATE_FIELD_DISABLED_CLASS, disabled);
      input.disabled = disabled;
      pickBtn.disabled = disabled;
      clearBtn.disabled = disabled;
    },
  };
}
