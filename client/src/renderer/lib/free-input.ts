/**
 * Общий помощник свободного ввода в строку поиска (задача 06c04fd7,
 * требование b2ac6837, ADR eb39f13f; волна 22, ошибка 9270fbc6): запись
 * нажатого символа в поле и одноразовая защита от эха стенда `ui-probe`.
 *
 * Один экземпляр защиты на клиент: одновременно активна одна строка поиска
 * (карта или таймлапс), а `armFreeInputEcho` снимает прежнюю защиту. Локальных
 * `keydown`/`keyup` здесь нет — единственная точка перехвата клавиатуры
 * остаётся в диспетчере (`lib/keymap.ts`, сторож `guard-keymap-single-point`).
 */

import { onKeydownActivity } from './keymap.js';

/** Снятие одноразовой защиты от эха свободного ввода (`null` — не взведена). */
let freeInputEcho: (() => void) | null = null;

/** Снимает защиту от эха; повторный вызов — no-op. */
export function clearFreeInputEcho(): void {
  const release = freeInputEcho;
  if (release === null) return;
  freeInputEcho = null;
  release();
}

/**
 * Одноразовая защита от эха при свободном вводе (задача 06c04fd7, требование
 * b2ac6837). Диспетчер гасит нативное событие `keydown` (`preventDefault`), но
 * стенд `ui-probe` вслед за `keyDown` шлёт отдельный `char`, и тот вставляет
 * ВТОРОЙ символ в уже сфокусированное поле. Защита гасит ровно такую вставку:
 * `beforeinput` с тем же символом при неизменном значении поля. Настоящее
 * следующее нажатие приходит с `keydown` — диспетчер уведомляет о нём
 * (`onKeydownActivity`) и снимает защиту ДО вставки, поэтому второй такой же
 * символ, набранный человеком, не теряется.
 */
export function armFreeInputEcho(input: HTMLInputElement, text: string): void {
  clearFreeInputEcho();
  const onBeforeInput = (event: Event): void => {
    const inputEvent = event as InputEvent;
    // Эхо — только вставка того же символа в неизменённое поле; вставка из
    // буфера и замена выделения проходят штатно.
    if (inputEvent.inputType === 'insertText' && inputEvent.data === text && input.value === text) {
      inputEvent.preventDefault();
    }
    clearFreeInputEcho();
  };
  const onBlur = (): void => clearFreeInputEcho();
  const releaseKeydown = onKeydownActivity(() => clearFreeInputEcho());
  input.addEventListener('beforeinput', onBeforeInput, { capture: true, once: true });
  input.addEventListener('blur', onBlur);
  freeInputEcho = () => {
    input.removeEventListener('beforeinput', onBeforeInput, { capture: true });
    input.removeEventListener('blur', onBlur);
    releaseKeydown();
  };
}

/**
 * Запись свободного ввода в поле: одноразовая защита от эха, значение, каретка
 * в конец и событие `input` — существующий путь поиска (debounce, подсказка,
 * панель). Общая форма для строки поиска карты и таймлапса (волна 22).
 */
export function writeFreeInput(input: HTMLInputElement, text: string): void {
  armFreeInputEcho(input, text);
  input.value = text;
  if (typeof input.setSelectionRange === 'function') {
    input.setSelectionRange(text.length, text.length);
  }
  input.dispatchEvent(new Event('input'));
}
