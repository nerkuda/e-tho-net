/**
 * Масштаб markdown-полей (M9): Ctrl+колесо масштабирует ВСЕ редакторы и
 * просмотрщики markdown через глобальную CSS-переменную `--md-font-size`,
 * независимо от масштаба холста и структур. Значение хранится в L4
 * `md_zoom` на сеть (11-settings-and-state.md §2.1).
 */

import { UI_STATE_KEY } from '@etn/shared';

/** Базовый размер шрифта полей (px). */
export const MD_BASE_FONT_PX = 13;
export const MD_ZOOM_MIN = 0.5;
export const MD_ZOOM_MAX = 2.5;
/** Шаг изменения на одно «щёлк-значение» колеса (≈10%). */
export const MD_ZOOM_STEP = 1.1;

/**
 * Событие документа «кегль markdown-полей изменился» (ошибка bd8c04c7).
 * `--md-font-size` меняет геометрию сразу всех полей, но позиции маркеров
 * сворачивания (полоса просмотра, гаттер CodeMirror) вычисляются от layout и
 * сами не обновляются: без уведомления они остаются на старых координатах, и
 * ошибка растёт от якоря к якорю вниз по документу. Слушатели — просмотр
 * (`comment-collapse.decorateCommentView`) и расширение редактора
 * (`commentCollapseExtension`).
 */
export const MD_FONT_SIZE_CHANGED_EVENT = 'etn:md-font-size-changed';

/** Уведомляет слушателей о смене кегля (вне DOM — no-op, юнит-тесты). */
function notifyFontSizeChanged(): void {
  if (typeof document === 'undefined' || typeof document.dispatchEvent !== 'function') return;
  if (typeof CustomEvent !== 'function') return;
  document.dispatchEvent(new CustomEvent(MD_FONT_SIZE_CHANGED_EVENT));
}

/** Парсит сохранённое значение масштаба; невалидное → 1. */
export function parseMdZoom(raw: string | null | undefined): number {
  if (raw === null || raw === undefined || raw === '') return 1;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return 1;
  return clampMdZoom(value);
}

/** Ограничивает масштаб диапазоном {@link MD_ZOOM_MIN}…{@link MD_ZOOM_MAX}. */
export function clampMdZoom(zoom: number): number {
  return Math.min(MD_ZOOM_MAX, Math.max(MD_ZOOM_MIN, zoom));
}

/** Новый масштаб по направлению колеса (deltaY < 0 — увеличение). */
export function zoomByWheel(zoom: number, deltaY: number): number {
  return clampMdZoom(deltaY < 0 ? zoom * MD_ZOOM_STEP : zoom / MD_ZOOM_STEP);
}

/**
 * Один шаг КЛАВИАТУРНОГО масштаба (требование 8866647b, задача 8572ef40):
 * `in`/`out` — шаг {@link MD_ZOOM_STEP}, `reset` — 100 %. Применяет значение и
 * возвращает его — вызывающий объявляет и сохраняет результат.
 */
export function applyMdZoomAction(action: 'in' | 'out' | 'reset'): number {
  const next =
    action === 'reset'
      ? 1
      : clampMdZoom(
          action === 'in' ? currentMdZoom() * MD_ZOOM_STEP : currentMdZoom() / MD_ZOOM_STEP,
        );
  applyMdZoom(next);
  return next;
}

/** Применяет масштаб к глобальной переменной (все поля сразу). */
export function applyMdZoom(zoom: number): void {
  const clamped = clampMdZoom(zoom);
  document.documentElement.style.setProperty(
    '--md-font-size',
    `${Math.round(MD_BASE_FONT_PX * clamped)}px`,
  );
  // Позиции, вычисленные от старого layout (маркеры сворачивания), сами не
  // обновятся: уведомляем сразу после установки переменной, пока раскладка
  // ещё читается синхронно по новому кеглю (ошибка bd8c04c7).
  notifyFontSizeChanged();
}

/** Таймер debounce-сохранения. */
let persistTimer: number | null = null;

/**
 * Отложенное сохранение масштаба в L4-состояние сети. Импорт `etn` ленивый,
 * чтобы чистые функции модуля работали в node-тестах без DOM-шима.
 */
export function persistMdZoom(networkId: string, zoom: number): void {
  if (persistTimer !== null) window.clearTimeout(persistTimer);
  persistTimer = window.setTimeout(() => {
    persistTimer = null;
    void import('../lib/etn.js')
      .then(({ etn }) =>
        etn.ui.setState(networkId, UI_STATE_KEY.MD_ZOOM, String(clampMdZoom(zoom))),
      )
      .catch(() => undefined);
  }, 400);
}

/** Флаг однократной загрузки сохранённого масштаба при старте. */
let loaded = false;

/** Загружает сохранённый масштаб сети и применяет его (один раз за сессию). */
export async function loadMdZoom(networkId: string): Promise<void> {
  if (loaded) return;
  loaded = true;
  try {
    const { etn } = await import('../lib/etn.js');
    const raw = await etn.ui.getState(networkId, UI_STATE_KEY.MD_ZOOM);
    applyMdZoom(parseMdZoom(raw));
  } catch {
    applyMdZoom(1);
  }
}

/** Текущий масштаб (переменная живёт на documentElement; парсим обратно). */
export function currentMdZoom(): number {
  const raw = document.documentElement.style.getPropertyValue('--md-font-size');
  const m = /^(\d+(?:\.\d+)?)px$/.exec(raw.trim());
  if (m === null) return 1;
  return clampMdZoom(Number(m[1]) / MD_BASE_FONT_PX);
}

/**
 * Подключить жест Ctrl+колесо к контейнеру: масштаб markdown-текста
 * (`--md-font-size`) — тот же жест, что у полей markdown. Единая точка для
 * полей (`markdown-field.ts`) и статичных просмотров комментария (тело записи
 * ленты «Дневник», ошибка 157b7c14) — без дублирования обработчика.
 * `networkId` нужен только для сохранения значения (best-effort).
 */
export function wireMdZoomWheel(element: HTMLElement, networkId: string | null): void {
  if (networkId !== null) void loadMdZoom(networkId);
  element.addEventListener(
    'wheel',
    (event) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      const next = zoomByWheel(currentMdZoom(), event.deltaY);
      applyMdZoom(next);
      if (networkId !== null) persistMdZoom(networkId, next);
    },
    { passive: false },
  );
}
