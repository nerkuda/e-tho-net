/**
 * Индикатор масштаба полотна — общий помощник `lib/ui` (задача 62ad518e):
 * значок лупы и проценты. Один вид для карты мыслей (строка поиска) и
 * «Структур мыслей» (строка итогов): разметка и класс `.ui-zoom` в одном
 * месте, экраны задают только раскладку своим модификатором.
 *
 * Значение — доля масштаба (`store.state.canvasZoom`, 1 = 100%).
 */

import { span } from '../dom.js';
import { svgIcon } from './icon.js';

/** Класс индикатора масштаба (вид — `./zoom-indicator.css`). */
export const ZOOM_INDICATOR_CLASS = 'ui-zoom';

/** Класс текстовой части — обновляется на месте без пересборки узла. */
const ZOOM_VALUE_CLASS = 'ui-zoom-value';

/** Текст процентов индикатора. */
function zoomText(zoom: number): string {
  return ` ${Math.round(zoom * 100)}%`;
}

/**
 * Создаёт индикатор масштаба с начальным значением.
 * `extraClass` — класс-модификатор раскладки владельца (`search-row-zoom`,
 * `st-summary-zoom`).
 */
export function zoomIndicator(zoom: number, extraClass?: string): HTMLSpanElement {
  const classes = [ZOOM_INDICATOR_CLASS];
  if (extraClass !== undefined && extraClass.trim() !== '') {
    classes.push(...extraClass.trim().split(/\s+/));
  }
  const node = span('', classes.join(' '));
  node.append(svgIcon('search', 12), span(zoomText(zoom), ZOOM_VALUE_CLASS));
  return node;
}

/** Меняет значение индикатора, сохраняя значок и узел текста. */
export function setZoomIndicator(node: HTMLElement, zoom: number): void {
  const value = node.querySelector<HTMLElement>(`.${ZOOM_VALUE_CLASS}`);
  if (value !== null) {
    value.textContent = zoomText(zoom);
    return;
  }
  node.append(span(zoomText(zoom), ZOOM_VALUE_CLASS));
}
