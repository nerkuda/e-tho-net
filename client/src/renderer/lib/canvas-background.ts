/**
 * Фон карты мыслей — чистые помощники рендерера (задача ad682693, 0.17.3):
 * выбор эффективного варианта по настройке и наличию картинки, дефолтные
 * цвета из токенов темы и CSS-градиент трёх равных секторов.
 *
 * Геометрия (решение оркестратора): центр градиента — центр border-box
 * `.canvas` (плекс минус док редактора); θ = 0 — горизонтальные полосы
 * (верхний цвет сверху), плюс — по часовой стрелке; CSS-направление
 * `calc(180deg + θ)`. Три равные зоны по трети линии градиента, опорные точки
 * цветов — в центрах зон: 16.67 %, 50 %, 83.33 %, переходы линейные. Если все
 * три цвета равны — сплошной цвет (градиент не нужен).
 */

import {
  CANVAS_BACKGROUND_DEFAULT_COLORS,
  type CanvasBackgroundSetting,
  type CanvasBackgroundVariant,
  type StoredCanvasBackground,
} from '@etn/shared';

import { cssColorToHex } from './css-color.js';

/** Цвета трёх секторов фона. */
export interface CanvasSectorColors {
  top: string;
  middle: string;
  bottom: string;
}

/** Опорные точки цветов на линии градиента, % (центры трёх равных зон). */
export const CANVAS_BACKGROUND_STOPS = {
  top: 16.67,
  middle: 50,
  bottom: 83.33,
} as const;

/** Те же опорные точки строкой для CSS-градиента. */
export const CANVAS_BACKGROUND_STOP_TEXT = {
  top: '16.67%',
  middle: '50%',
  bottom: '83.33%',
} as const;

/** Фолбэк-цвета секторов, если токены темы не прочитаны. */
export const CANVAS_BACKGROUND_FALLBACK_COLORS: CanvasSectorColors = {
  top: CANVAS_BACKGROUND_DEFAULT_COLORS.top,
  middle: CANVAS_BACKGROUND_DEFAULT_COLORS.middle,
  bottom: CANVAS_BACKGROUND_DEFAULT_COLORS.bottom,
};

/**
 * Дефолтные цвета первого включения из токенов темы: `--bg` → верхний сектор,
 * `--surface` → средний, `--surface-2` → нижний. Токен не распознан —
 * подставляется фолбэк соответствующего сектора.
 */
export function canvasSectorDefaultsFromTheme(read: (name: string) => string): CanvasSectorColors {
  const sector = (token: string, fallback: string): string => {
    const hex = cssColorToHex(read(token));
    return hex ?? fallback;
  };
  return {
    top: sector('--bg', CANVAS_BACKGROUND_FALLBACK_COLORS.top),
    middle: sector('--surface', CANVAS_BACKGROUND_FALLBACK_COLORS.middle),
    bottom: sector('--surface-2', CANVAS_BACKGROUND_FALLBACK_COLORS.bottom),
  };
}

/** Прочитать дефолтные цвета из живого `getComputedStyle` корня документа. */
export function readThemeCanvasSectorDefaults(): CanvasSectorColors {
  if (typeof document === 'undefined') return { ...CANVAS_BACKGROUND_FALLBACK_COLORS };
  const styles = typeof getComputedStyle === 'function' ? getComputedStyle(document.documentElement) : null;
  return canvasSectorDefaultsFromTheme((name) => (styles === null ? '' : styles.getPropertyValue(name)));
}

/**
 * CSS-направление градиента по углу наклона секторов: θ=0 — сверху вниз
 * (180deg), плюс — по часовой стрелке. Значение вне диапазона зажимается.
 */
export function canvasBackgroundDirection(angle: number): string {
  const clamped = Math.min(90, Math.max(-90, Number.isFinite(angle) ? angle : 0));
  return clamped < 0
    ? `calc(180deg - ${Math.abs(clamped)}deg)`
    : `calc(180deg + ${clamped}deg)`;
}

/** Все три цвета совпадают — фон сплошной, без градиента. */
export function isSolidCanvasBackground(colors: CanvasSectorColors): boolean {
  const top = colors.top.toLowerCase();
  return top === colors.middle.toLowerCase() && top === colors.bottom.toLowerCase();
}

/**
 * CSS-значение фона для `--canvas-color-backdrop`: сплошной цвет, если все
 * три цвета равны, иначе линейный градиент из трёх равных секторов.
 */
export function canvasBackgroundCss(
  setting: Pick<CanvasBackgroundSetting, 'top' | 'middle' | 'bottom' | 'angle'>,
): string {
  const top = setting.top.toLowerCase();
  const middle = setting.middle.toLowerCase();
  const bottom = setting.bottom.toLowerCase();
  if (isSolidCanvasBackground({ top, middle, bottom })) return top;
  return (
    `linear-gradient(${canvasBackgroundDirection(setting.angle)}, ` +
    `${top} ${CANVAS_BACKGROUND_STOP_TEXT.top}, ` +
    `${middle} ${CANVAS_BACKGROUND_STOP_TEXT.middle}, ` +
    `${bottom} ${CANVAS_BACKGROUND_STOP_TEXT.bottom})`
  );
}

/**
 * Эффективный вариант для интерфейса (какой сегмент показать активным):
 * нет настройки — legacy `image`, если у пары есть картинка, иначе `none`;
 * повреждённая настройка — `none`; корректная — сохранённый вариант (явный
 * `image` без файла остаётся выбранным — пользователь может загрузить файл).
 */
export function effectiveCanvasVariant(
  stored: StoredCanvasBackground,
  hasWallpaper: boolean,
): CanvasBackgroundVariant {
  if (stored.status === 'ok') return stored.value.variant;
  if (stored.status === 'invalid') return 'none';
  return hasWallpaper ? 'image' : 'none';
}

/**
 * Что реально рисуется на холсте: `color` — градиент/сплошной цвет;
 * `image` — картинка (вариант `image` и файл есть, либо настройки нет и
 * картинка есть — legacy); `none` — стандартный фон и сетка (в том числе
 * `image` без файла и повреждённая настройка).
 */
export function resolveCanvasBackdrop(
  stored: StoredCanvasBackground,
  hasWallpaper: boolean,
): 'none' | 'image' | 'color' {
  const variant = effectiveCanvasVariant(stored, hasWallpaper);
  if (variant === 'color') return 'color';
  if (variant === 'image') return hasWallpaper ? 'image' : 'none';
  return 'none';
}

/**
 * Настройка для отображения в диалоге: сохранённая, либо эквивалентная
 * нормализация отсутствия/повреждения (вариант + дефолтные цвета темы + 0°).
 */
export function canvasBackgroundSettingView(
  stored: StoredCanvasBackground,
  hasWallpaper: boolean,
  defaults: CanvasSectorColors,
): CanvasBackgroundSetting {
  if (stored.status === 'ok') return stored.value;
  return {
    variant: effectiveCanvasVariant(stored, hasWallpaper),
    top: defaults.top,
    middle: defaults.middle,
    bottom: defaults.bottom,
    angle: 0,
  };
}

/** Строковая подпись настройки для сравнения «изменено ли». */
export function canvasBackgroundSignature(setting: CanvasBackgroundSetting): string {
  return [
    setting.variant,
    setting.top.toLowerCase(),
    setting.middle.toLowerCase(),
    setting.bottom.toLowerCase(),
    String(setting.angle),
  ].join('|');
}
