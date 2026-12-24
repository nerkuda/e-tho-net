/**
 * Палитра таймлапса (волна 4 ТП aa432b2b, задача ff013396; требование
 * 11338ebf, ADR 7167fbe6).
 *
 * Блёклые (неактуальные) мысли и связи обязаны быть различимы на фоне в
 * любой теме: контраст (WCAG 2.x relative luminance) не ниже 3:1. Прототип
 * бенчмарка использовал одну палитру, которая на светлых темах давала
 * 1,46–2,42 — здесь цвета подбираются под фактический `--bg` темы из
 * списка кандидатов: первый, дающий контраст ≥ 3:1, побеждает.
 *
 * Тёмная тема: `#94a3b8` с альфой 0,55–0,65; светлая: `#475569` при альфе
 * 0,65–0,75 (или `#64748b` при 1,0) — замеры пробы ОВ11 (11338ebf).
 */

/** Цвет в sRGB, каналы 0..255. */
export interface Rgb {
  r: number;
  g: number;
  b: number;
}

/** Цвет с альфой 0..1. */
export interface Rgba extends Rgb {
  a: number;
}

/** Режим оформления (тема светлая или тёмная). */
export type TimelapseThemeMode = 'light' | 'dark';

/** Цвет палитры: sRGB-каналы и альфа. */
export interface TimelapseColor {
  rgb: [number, number, number];
  alpha: number;
}

/** Результат подбора палитры под фон темы. */
export interface TimelapsePalette {
  mode: TimelapseThemeMode;
  activeNode: TimelapseColor;
  inactiveNode: TimelapseColor;
  activeLink: TimelapseColor;
  inactiveLink: TimelapseColor;
  highlightNode: TimelapseColor;
  highlightLink: TimelapseColor;
  /** Контраст блёклой мысли с фоном (должен быть ≥ 3). */
  inactiveNodeContrast: number;
  /** Контраст блёклой связи с фоном (должен быть ≥ 3). */
  inactiveLinkContrast: number;
}

/** Минимальный контраст блёклых элементов с фоном (11338ebf). */
export const TIMELAPSE_MIN_FADED_CONTRAST = 3;

/** Кандидаты цветов блёклой мысли/связи (в порядке предпочтения). */
export const FADED_COLOR_CANDIDATES: Record<TimelapseThemeMode, readonly TimelapseColor[]> = {
  dark: [
    { rgb: [148, 163, 184], alpha: 0.65 },
    { rgb: [148, 163, 184], alpha: 0.62 },
    { rgb: [163, 179, 199], alpha: 0.7 },
    { rgb: [203, 213, 225], alpha: 0.75 },
    { rgb: [226, 232, 240], alpha: 1 },
  ],
  light: [
    { rgb: [71, 85, 105], alpha: 0.75 },
    { rgb: [71, 85, 105], alpha: 0.8 },
    { rgb: [71, 85, 105], alpha: 0.9 },
    { rgb: [51, 65, 85], alpha: 1 },
    { rgb: [15, 23, 42], alpha: 1 },
  ],
};

/** Кандидаты активных цветов мысли. */
export const ACTIVE_NODE_CANDIDATES: Record<TimelapseThemeMode, readonly TimelapseColor[]> = {
  dark: [
    { rgb: [96, 165, 250], alpha: 1 },
    { rgb: [147, 197, 253], alpha: 1 },
    { rgb: [191, 219, 254], alpha: 1 },
  ],
  light: [
    { rgb: [37, 99, 235], alpha: 1 },
    { rgb: [29, 78, 216], alpha: 1 },
    { rgb: [30, 64, 175], alpha: 1 },
  ],
};

/** Кандидаты активных цветов связи. */
export const ACTIVE_LINK_CANDIDATES: Record<TimelapseThemeMode, readonly TimelapseColor[]> = {
  dark: [
    { rgb: [96, 165, 250], alpha: 0.55 },
    { rgb: [147, 197, 253], alpha: 0.65 },
    { rgb: [147, 197, 253], alpha: 0.8 },
  ],
  light: [
    { rgb: [37, 99, 235], alpha: 0.55 },
    { rgb: [37, 99, 235], alpha: 0.7 },
    { rgb: [29, 78, 216], alpha: 0.85 },
  ],
};

/** Кандидаты цвета подсвеченной дневником мысли/связи. */
export const HIGHLIGHT_CANDIDATES: Record<TimelapseThemeMode, readonly TimelapseColor[]> = {
  dark: [
    { rgb: [251, 191, 36], alpha: 1 },
    { rgb: [252, 211, 77], alpha: 1 },
    { rgb: [253, 230, 138], alpha: 1 },
  ],
  light: [
    { rgb: [180, 83, 9], alpha: 1 },
    { rgb: [146, 64, 14], alpha: 1 },
    { rgb: [120, 53, 15], alpha: 1 },
  ],
};

/** Разбор `#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb()/rgba()` и `hsl()/hsla()`. */
export function parseCssColor(value: string): Rgba | null {
  const text = value.trim().toLowerCase();
  if (text === '') return null;
  if (text.startsWith('#')) {
    const hex = text.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0]! + hex[0]!, 16);
      const g = parseInt(hex[1]! + hex[1]!, 16);
      const b = parseInt(hex[2]! + hex[2]!, 16);
      const a = hex.length === 4 ? parseInt(hex[3]! + hex[3]!, 16) / 255 : 1;
      return Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b) ? null : { r, g, b, a };
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
      return Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b) ? null : { r, g, b, a };
    }
    return null;
  }
  const rgbMatch = /^rgba?\(([^)]+)\)$/.exec(text);
  if (rgbMatch !== null) {
    const parts = rgbMatch[1]!.split(/[\s,/]+/).filter(Boolean);
    if (parts.length < 3) return null;
    const parseChannel = (part: string): number =>
      part.endsWith('%') ? (parseFloat(part) / 100) * 255 : parseFloat(part);
    const r = parseChannel(parts[0]!);
    const g = parseChannel(parts[1]!);
    const b = parseChannel(parts[2]!);
    let a = parts.length >= 4 ? parseFloat(parts[3]!) : 1;
    if (parts.length >= 4 && parts[3]!.endsWith('%')) a /= 100;
    if ([r, g, b].some((c) => Number.isNaN(c))) return null;
    return { r, g, b, a: Number.isNaN(a) ? 1 : a };
  }
  const hslMatch = /^hsla?\(([^)]+)\)$/.exec(text);
  if (hslMatch !== null) {
    const parts = hslMatch[1]!.split(/[\s,/]+/).filter(Boolean);
    if (parts.length < 3) return null;
    const h = (parseFloat(parts[0]!) % 360 + 360) % 360;
    const s = parseFloat(parts[1]!) / 100;
    const l = parseFloat(parts[2]!) / 100;
    let a = parts.length >= 4 ? parseFloat(parts[3]!) : 1;
    if (parts.length >= 4 && parts[3]!.endsWith('%')) a /= 100;
    if ([h, s, l].some((c) => Number.isNaN(c))) return null;
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = l - c / 2;
    let rp = 0;
    let gp = 0;
    let bp = 0;
    if (h < 60) [rp, gp, bp] = [c, x, 0];
    else if (h < 120) [rp, gp, bp] = [x, c, 0];
    else if (h < 180) [rp, gp, bp] = [0, c, x];
    else if (h < 240) [rp, gp, bp] = [0, x, c];
    else if (h < 300) [rp, gp, bp] = [x, 0, c];
    else [rp, gp, bp] = [c, 0, x];
    return {
      r: Math.round((rp + m) * 255),
      g: Math.round((gp + m) * 255),
      b: Math.round((bp + m) * 255),
      a: Number.isNaN(a) ? 1 : a,
    };
  }
  return null;
}

/** Наложение полупрозрачного цвета `fg` на непрозрачный `bg` (альфа-блендинг). */
export function compositeOver(fg: Rgba, bg: Rgba): Rgba {
  const a = Math.min(1, Math.max(0, fg.a));
  return {
    r: Math.round(fg.r * a + bg.r * (1 - a)),
    g: Math.round(fg.g * a + bg.g * (1 - a)),
    b: Math.round(fg.b * a + bg.b * (1 - a)),
    a: 1,
  };
}

/** Относительная яркость sRGB (WCAG 2.x). */
export function relativeLuminance(color: Rgb): number {
  const lin = (channel: number): number => {
    const c = Math.min(255, Math.max(0, channel)) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(color.r) + 0.7152 * lin(color.g) + 0.0722 * lin(color.b);
}

/** Контраст двух цветов (WCAG): (L1 + 0.05) / (L2 + 0.05). */
export function contrastRatio(a: Rgb, b: Rgb): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const light = Math.max(la, lb);
  const dark = Math.min(la, lb);
  return (light + 0.05) / (dark + 0.05);
}

/** Контраст цвета с альфой на фоне `bg`. */
export function contrastOnBackground(color: TimelapseColor, bg: Rgb): number {
  const composite = compositeOver(
    { r: color.rgb[0], g: color.rgb[1], b: color.rgb[2], a: color.alpha },
    { ...bg, a: 1 },
  );
  return contrastRatio(composite, bg);
}

/** Подобрать первый кандидат с контрастом ≥ `minContrast`; иначе — последний. */
export function pickContrasting(
  candidates: readonly TimelapseColor[],
  bg: Rgb,
  minContrast: number,
): { color: TimelapseColor; contrast: number } {
  let best = candidates[candidates.length - 1]!;
  let bestContrast = contrastOnBackground(best, bg);
  for (const candidate of candidates) {
    const contrast = contrastOnBackground(candidate, bg);
    if (contrast >= minContrast) return { color: candidate, contrast };
    if (contrast > bestContrast) {
      best = candidate;
      bestContrast = contrast;
    }
  }
  return { color: best, contrast: bestContrast };
}

/** Подобрать палитру под фактический фон темы (`--bg`). */
export function resolveTimelapsePalette(
  background: string | Rgb,
  mode: TimelapseThemeMode,
): TimelapsePalette {
  const parsed = typeof background === 'string' ? parseCssColor(background) : null;
  const bg: Rgb =
    typeof background === 'string'
      ? (parsed ?? { r: mode === 'dark' ? 15 : 238, g: mode === 'dark' ? 17 : 240, b: mode === 'dark' ? 21 : 244 })
      : background;

  const inactiveNode = pickContrasting(
    FADED_COLOR_CANDIDATES[mode],
    bg,
    TIMELAPSE_MIN_FADED_CONTRAST,
  );
  // Связь блёклая — тот же критерий 3:1, чуть прозрачнее (линии тоньше).
  const linkCandidates: readonly TimelapseColor[] = FADED_COLOR_CANDIDATES[mode].map((c) => ({
    rgb: c.rgb,
    alpha: Math.max(0.55, c.alpha - 0.05),
  }));
  const inactiveLink = pickContrasting(linkCandidates, bg, TIMELAPSE_MIN_FADED_CONTRAST);
  const activeNode = pickContrasting(ACTIVE_NODE_CANDIDATES[mode], bg, 3);
  const activeLink = pickContrasting(ACTIVE_LINK_CANDIDATES[mode], bg, 1.6);
  const highlightNode = pickContrasting(HIGHLIGHT_CANDIDATES[mode], bg, TIMELAPSE_MIN_FADED_CONTRAST);
  const highlightLink = pickContrasting(HIGHLIGHT_CANDIDATES[mode], bg, TIMELAPSE_MIN_FADED_CONTRAST);

  return {
    mode,
    activeNode: activeNode.color,
    inactiveNode: inactiveNode.color,
    activeLink: activeLink.color,
    inactiveLink: inactiveLink.color,
    highlightNode: highlightNode.color,
    highlightLink: highlightLink.color,
    inactiveNodeContrast: inactiveNode.contrast,
    inactiveLinkContrast: inactiveLink.contrast,
  };
}

/** Преобразовать цвет палитры в плоский RGBA-массив 0..1 для движка. */
export function colorToUnitRgba(color: TimelapseColor): [number, number, number, number] {
  return [color.rgb[0] / 255, color.rgb[1] / 255, color.rgb[2] / 255, color.alpha];
}
