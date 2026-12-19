/**
 * Свободная область плекса под раскладку облачков (ошибка a6cb4910, ревизия
 * спеки «Панель выделения» 2fc9d85c от 2026-12-12).
 *
 * Панель выделения — плавающий слой поверх канвы: её открытие/закрытие НЕ
 * меняет коробку `.canvas`, поэтому подложка (cover от прямоугольника холста)
 * не пересчитывается (решение ошибки 265c3214). Но раскладка облачков обязана
 * вести себя так, как будто плекс стал уже/ниже на полосу панели — «как при
 * изменении ширины плекса». Модуль отдаёт эти отступы: рабочее пространство
 * пишет их в `--canvas-free-left`/`--canvas-free-top`, а `.canvas` изымает их
 * из своего content-box через padding. Дальше работает существующая механика
 * ресайза: `ResizeObserver` зон пересчитывает число колонок (`zone.clientWidth`)
 * и раскладку, `ResizeObserver` хоста — полосу фокуса и счётчики зон.
 *
 * Форма панели: при боковом доке редактора (и при скрытом) панель — полоса
 * слева на всю высоту плекса, отступ — слева; при доке редактора сверху/снизу
 * панель — горизонтальная полоса, прижатая к верхнему краю плекса, отступ —
 * сверху. Скрытая панель (пустое выделение) не изымает ничего.
 *
 * Модуль чистый (без DOM) — удерживается сторожем
 * `client/tests/guard-selection-free-area.test.ts`.
 */

import type { EditorPosition } from '../state.js';

/** Отступы контента `.canvas` под видимую панель выделения (px). */
export interface CanvasFreeArea {
  left: number;
  top: number;
}

/**
 * Вычислить свободную область плекса для раскладки облачков.
 *
 * @param editorPosition док редактора: `top`/`bottom` — горизонтальная форма
 *   панели (полоса сверху), остальные — боковая (полоса слева).
 * @param selectionVisible список выделенных не пуст — панель видна.
 * @param selectionWidth ширина (при горизонтальной форме — высота) панели.
 */
export function canvasFreeArea(
  editorPosition: EditorPosition,
  selectionVisible: boolean,
  selectionWidth: number,
): CanvasFreeArea {
  if (!selectionVisible || !Number.isFinite(selectionWidth) || selectionWidth <= 0) {
    return { left: 0, top: 0 };
  }
  const size = Math.round(selectionWidth);
  if (editorPosition === 'top' || editorPosition === 'bottom') {
    return { left: 0, top: size };
  }
  return { left: size, top: 0 };
}
