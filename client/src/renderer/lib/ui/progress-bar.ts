/**
 * Полоса прогресса — единый фасад `lib/ui` (задача 423a4288, Q17 техпроекта
 * 6d4161de-1751-4a9a-992d-4042c55c07e1).
 *
 * В коллекции эталонных компонентов члена для полосы прогресса нет, а Q17
 * требует показывать ход блокирующего импорта `.etnx`; оркестратор разрешил
 * разработать компоненту в рамках задачи (хроно `b3e1ea65`). Разметка и
 * ARIA-контракт живут здесь, экраны берут `progressBar` (сторож
 * `guard-ui-progress-bar.test.ts`).
 *
 * Контракт ARIA: `role="progressbar"`, всегда `aria-valuemin`/`aria-valuemax`,
 * в определённом состоянии — `aria-valuenow`; доступное имя обязательно —
 * `ariaLabel` или `ariaLabelledBy`. В `indeterminate` значение не выставляется
 * (`aria-valuenow` снят), а `value()` возвращает `null`. Вид — `./progress-bar.css`
 * по токенам темы.
 */

import { div } from '../dom.js';

/** Класс корня полосы прогресса. */
export const PROGRESS_BAR_CLASS = 'ui-progress';

/** Класс заливки полосы. */
export const PROGRESS_BAR_FILL_CLASS = 'ui-progress__fill';

/** Класс-модификатор неопределённого состояния (бегущая заливка). */
export const PROGRESS_BAR_INDETERMINATE_CLASS = 'ui-progress--indeterminate';

/** Опции {@link progressBar}. */
export interface ProgressBarOptions {
  /** Доступное имя (одно из `ariaLabel`/`ariaLabelledBy` обязательно). */
  ariaLabel?: string;
  /** id подписи-владельца доступного имени. */
  ariaLabelledBy?: string;
  /** Неопределённый ход: значение не показывается, заливка движется. */
  indeterminate?: boolean;
  /** Нижняя граница диапазона (по умолчанию 0). */
  min?: number;
  /** Верхняя граница диапазона (по умолчанию 100). */
  max?: number;
  /** Начальное значение (по умолчанию — нижняя граница). */
  value?: number;
}

/** Дескриптор построенной полосы прогресса. */
export interface ProgressBarHandle {
  /** Корневой узел (`role="progressbar"`). */
  root: HTMLDivElement;
  /** Текущее значение; `null` в неопределённом состоянии. */
  value(): number | null;
  /** Задать значение (обрезается по границам, переводит в определённое состояние). */
  setValue(value: number): void;
  /** Переключить неопределённое состояние. */
  setIndeterminate(indeterminate: boolean): void;
}

/** Обрезает значение по границам диапазона. */
function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Строит полосу прогресса и возвращает дескриптор. Без доступного имени
 * (`ariaLabel` или `ariaLabelledBy`) фасад падает: короткая полоса без подписи
 * не читается скринридером.
 */
export function progressBar(options: ProgressBarOptions = {}): ProgressBarHandle {
  const label = options.ariaLabel?.trim() ?? '';
  const labelledBy = options.ariaLabelledBy?.trim() ?? '';
  if (label === '' && labelledBy === '') {
    throw new Error('progressBar: aria-label or aria-labelledby is required');
  }
  const min =
    typeof options.min === 'number' && Number.isFinite(options.min) ? options.min : 0;
  const maxInput =
    typeof options.max === 'number' && Number.isFinite(options.max) ? options.max : 100;
  const max = maxInput > min ? maxInput : min + 100;
  const initialValue =
    typeof options.value === 'number' && Number.isFinite(options.value)
      ? clamp(options.value, min, max)
      : min;

  const root = div(PROGRESS_BAR_CLASS);
  root.setAttribute('role', 'progressbar');
  root.setAttribute('aria-valuemin', String(min));
  root.setAttribute('aria-valuemax', String(max));
  if (label !== '') root.setAttribute('aria-label', label);
  if (labelledBy !== '') root.setAttribute('aria-labelledby', labelledBy);

  const fill = div(PROGRESS_BAR_FILL_CLASS);
  root.append(fill);

  let current = initialValue;
  let indeterminate = options.indeterminate === true;

  const render = (): void => {
    if (indeterminate) {
      root.classList.add(PROGRESS_BAR_INDETERMINATE_CLASS);
      root.removeAttribute('aria-valuenow');
      fill.style.width = '';
      return;
    }
    root.classList.remove(PROGRESS_BAR_INDETERMINATE_CLASS);
    root.setAttribute('aria-valuenow', String(current));
    const span = max - min;
    const percent = span > 0 ? ((current - min) / span) * 100 : 0;
    fill.style.width = `${percent}%`;
  };
  render();

  return {
    root,
    value: () => (indeterminate ? null : current),
    setValue: (value: number) => {
      current =
        typeof value === 'number' && Number.isFinite(value) ? clamp(value, min, max) : min;
      indeterminate = false;
      render();
    },
    setIndeterminate: (flag: boolean) => {
      indeterminate = flag;
      render();
    },
  };
}
