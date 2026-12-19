/**
 * Фон карты мыслей — вариант оформления фона (задача ad682693, 0.17.3):
 * L3-предпочтение `PREF_KEY.CANVAS_BACKGROUND` пары «пользователь × сеть».
 *
 * Единая wire-форма значения — JSON-объект `{ variant, top, middle, bottom,
 * angle }`:
 *
 *   • `variant` — один из трёх вариантов оформления фона холста карты:
 *     `none` — стандартный фон темы/слоя и точечная сетка; `image` — фоновая
 *     картинка пользователя (как раньше); `color` — градиентный фон из трёх
 *     равных цветовых секторов;
 *   • `top`/`middle`/`bottom` — цвета верхнего, среднего и нижнего секторов
 *     (`#rrggbb`); при переключении вариантов сохраняются;
 *   • `angle` — целый угол наклона секторов в градусах, −90…+90 (0 —
 *     горизонтальные полосы, плюс — по часовой стрелке; шаг UI-слайдера 1°).
 *
 * Совместимость: отсутствие настройки (`absent`) — legacy-поведение: если у
 * пары есть фоновая картинка, действует `image`, иначе `none`. Повреждённое
 * значение (`invalid`) безопасно трактуется клиентом как `none`.
 *
 * Сервер валидирует значение этим же модулем (`parseCanvasBackgroundValue`,
 * 422 при нарушении) и хранит нормализованный объект; клиент разбирает
 * сохранённое значение небросающе (`parseStoredCanvasBackground`).
 */

import { EtnError } from './errors.js';

/** Допустимые варианты оформления фона карты. */
export const CANVAS_BACKGROUND_VARIANTS = ['none', 'image', 'color'] as const;
export type CanvasBackgroundVariant = (typeof CANVAS_BACKGROUND_VARIANTS)[number];

/** Границы угла наклона секторов, градусы (0 — горизонтальные полосы). */
export const CANVAS_BACKGROUND_ANGLE_MIN = -90;
export const CANVAS_BACKGROUND_ANGLE_MAX = 90;

/**
 * Фолбэк-цвета секторов по умолчанию (если токены темы не прочитаны):
 * верхний / средний / нижний сектор. Тема задаёт свои значения из `--bg`,
 * `--surface`, `--surface-2` (клиентский `lib/canvas-background.ts`).
 */
export const CANVAS_BACKGROUND_DEFAULT_COLORS = {
  top: '#f4f6fb',
  middle: '#e9eef7',
  bottom: '#dde5f0',
} as const;

/** Значение настройки `canvas_background` в каноническом виде. */
export interface CanvasBackgroundSetting {
  variant: CanvasBackgroundVariant;
  /** Цвет верхнего сектора, `#rrggbb`. */
  top: string;
  /** Цвет среднего сектора, `#rrggbb`. */
  middle: string;
  /** Цвет нижнего сектора, `#rrggbb`. */
  bottom: string;
  /** Целый угол наклона секторов, −90…+90, 0 — горизонтальные полосы. */
  angle: number;
}

/** Значение по умолчанию (до первой настройки — `none`). */
export const CANVAS_BACKGROUND_DEFAULTS: Readonly<CanvasBackgroundSetting> = Object.freeze({
  variant: 'none',
  top: CANVAS_BACKGROUND_DEFAULT_COLORS.top,
  middle: CANVAS_BACKGROUND_DEFAULT_COLORS.middle,
  bottom: CANVAS_BACKGROUND_DEFAULT_COLORS.bottom,
  angle: 0,
});

/** Результат небросающего разбора сохранённого значения предпочтения. */
export type StoredCanvasBackground =
  | { status: 'absent' }
  | { status: 'invalid' }
  | { status: 'ok'; value: CanvasBackgroundSetting };

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

/** Является ли значение допустимым вариантом оформления фона. */
export function isCanvasBackgroundVariant(value: unknown): value is CanvasBackgroundVariant {
  return (
    typeof value === 'string' && (CANVAS_BACKGROUND_VARIANTS as readonly string[]).includes(value)
  );
}

/** Ошибка валидации значения предпочтения (422). */
function invalid(message: string, property: string, requestId?: string): EtnError {
  return new EtnError(
    'VALIDATION_ERROR',
    message,
    { field: 'value', property },
    requestId,
  );
}

/** Проверить и нормализовать один цвет сектора. */
function parseSectorColor(raw: unknown, property: string, requestId?: string): string {
  if (typeof raw !== 'string' || !HEX_COLOR_RE.test(raw)) {
    throw invalid(
      `canvas_background.${property} must be a #rrggbb color.`,
      property,
      requestId,
    );
  }
  return raw.toLowerCase();
}

/**
 * Проверить и нормализовать wire-значение `canvas_background`.
 * Нарушение любого поля — `VALIDATION_ERROR` (HTTP 422).
 */
export function parseCanvasBackgroundValue(
  raw: unknown,
  requestId?: string,
): CanvasBackgroundSetting {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw invalid(
      'canvas_background must be an object { variant, top, middle, bottom, angle }.',
      'canvas_background',
      requestId,
    );
  }
  const rec = raw as Record<string, unknown>;
  if (!isCanvasBackgroundVariant(rec['variant'])) {
    throw invalid(
      `canvas_background.variant must be one of: ${CANVAS_BACKGROUND_VARIANTS.join(', ')}.`,
      'variant',
      requestId,
    );
  }
  const top = parseSectorColor(rec['top'], 'top', requestId);
  const middle = parseSectorColor(rec['middle'], 'middle', requestId);
  const bottom = parseSectorColor(rec['bottom'], 'bottom', requestId);
  const angleRaw = rec['angle'];
  if (
    typeof angleRaw !== 'number' ||
    !Number.isInteger(angleRaw) ||
    angleRaw < CANVAS_BACKGROUND_ANGLE_MIN ||
    angleRaw > CANVAS_BACKGROUND_ANGLE_MAX
  ) {
    throw invalid(
      `canvas_background.angle must be an integer from ${CANVAS_BACKGROUND_ANGLE_MIN} to ${CANVAS_BACKGROUND_ANGLE_MAX}.`,
      'angle',
      requestId,
    );
  }
  return {
    variant: rec['variant'],
    top,
    middle,
    bottom,
    angle: angleRaw === 0 ? 0 : angleRaw,
  };
}

/**
 * Небросающий разбор сохранённого значения `PREF_KEY.CANVAS_BACKGROUND`.
 * `null`/`undefined` — настройки нет (`absent`, действует legacy-совместимость);
 * повреждённое значение — `invalid` (клиент показывает `none`); корректный
 * объект — `ok` с нормализованным значением.
 */
export function parseStoredCanvasBackground(raw: unknown): StoredCanvasBackground {
  if (raw === null || raw === undefined) return { status: 'absent' };
  try {
    return { status: 'ok', value: parseCanvasBackgroundValue(raw) };
  } catch {
    return { status: 'invalid' };
  }
}
