/**
 * Композитор экспорта таймлапса на 2D-canvas (задача de752e56, требования
 * a67559cb, 0f425dca, 1f905f29; ADR 648922f3-c73c-47ce-b526-983e77b33772):
 * скриншот страницы докладывает логотип ETN в левом нижнем углу, кадр ролика
 * собирает фон темы, WebGL-полотно движка, облачка в стиле DOM-облачка
 * (вариант А ОВ10) и тот же логотип. Логотип и SVG-иконки — через растровый
 * кэш (`logo.svg` и сериализованные Lucide-значки грузятся один раз).
 *
 * Чистые расчёты (место логотипа, пропорции кадра, перенос названия, разбор
 * тени) — в `export.ts`; здесь только DOM/canvas.
 */

import {
  CANVAS_GRID_RADIUS_PX,
  CANVAS_GRID_SPACING_PX,
  cloudEllipseRadii,
  cloudTitleOrigin,
  logoOverlayRect,
  parseBoxShadow,
  wrapTitleLines,
} from './export.js';

/** Источник логотипа ETN (приложение, `public/logo.svg`). */
export const LOGO_SRC = './logo.svg';

/** Запасная семья шрифта, если вычисленный стиль не дал своей. */
export const FALLBACK_FONT_FAMILY = 'sans-serif';

/** Снимок иконки облачка для canvas-композитора (координаты — от угла облачка). */
export interface ExportIconSnapshot {
  kind: 'text' | 'image' | 'svg';
  x: number;
  y: number;
  width: number;
  height: number;
  /** Эмодзи/символ для `kind: 'text'`. */
  text: string;
  /** `data:`/`blob:`-адрес картинки для `kind: 'image'`. */
  src: string;
  /** Сериализованная разметка SVG для `kind: 'svg'`. */
  markup: string;
  fontSize: number;
  fontFamily: string;
}

/** Снимок названия облачка для canvas-композитора (от угла облачка). */
export interface ExportTitleSnapshot {
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
  fontFamily: string;
  fontSize: number;
  fontWeight: string;
  fontStyle: string;
  lineHeight: number;
  underline: boolean;
  strike: boolean;
}

/** Облачко в снимке кадра экспорта: статические стили + центр на холсте. */
export interface ExportCloudSnapshot {
  thoughtId: string;
  cx: number;
  cy: number;
  width: number;
  height: number;
  background: string;
  borderColor: string;
  borderWidth: number;
  /**
   * Радиус скругления силуэта облачка (ревизия 24.12.2026: облачко-силуэт
   * движка force-graph); `0` — запасной эллипс по width/height.
   */
  borderRadius: number;
  opacity: number;
  color: string;
  boxShadow: string;
  icon: ExportIconSnapshot | null;
  title: ExportTitleSnapshot;
}

/** Снимок холста таймлапса для композитора кадра ролика. */
export interface ExportFrameSnapshot {
  graphCanvas: HTMLCanvasElement | null;
  cssWidth: number;
  cssHeight: number;
  background: string;
  dotColor: string | null;
  clouds: readonly ExportCloudSnapshot[];
}

/** Вход отрисовки кадра ролика. */
export interface RecordFrameInput {
  frameWidth: number;
  frameHeight: number;
  snapshot: ExportFrameSnapshot;
}

// --- Растровый кэш: логотип, SVG-иконки, безопасные картинки ---------------

interface ImageSlot {
  img: HTMLImageElement | null;
  failed: boolean;
}

const logoSlot: ImageSlot = { img: null, failed: false };
let logoPromise: Promise<HTMLImageElement | null> | null = null;

/** Грузит картинку по адресу; отказ — отклонённый промис. */
function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      resolve(img);
    };
    img.onerror = () => {
      reject(new Error('image load failed'));
    };
    img.src = src;
  });
}

/** Готовый растровый логотип ETN или `null`, пока не загружен. */
export function logoRaster(): HTMLImageElement | null {
  if (logoSlot.img !== null) return logoSlot.img;
  if (!logoSlot.failed && logoPromise === null) void ensureLogoLoaded();
  return null;
}

/**
 * Гарантирует загрузку логотипа ETN (растровый кэш). Повторные вызовы
 * переиспользуют один промис; отказ кэшируется как `null`.
 */
export function ensureLogoLoaded(): Promise<HTMLImageElement | null> {
  if (logoSlot.img !== null) return Promise.resolve(logoSlot.img);
  if (logoSlot.failed) return Promise.resolve(null);
  if (logoPromise !== null) return logoPromise;
  logoPromise = loadImageElement(LOGO_SRC)
    .then((img) => {
      logoSlot.img = img;
      logoPromise = null;
      return img;
    })
    .catch(() => {
      logoSlot.failed = true;
      logoPromise = null;
      return null;
    });
  return logoPromise;
}

const svgRasters = new Map<string, ImageSlot>();
const imageRasters = new Map<string, ImageSlot>();

/** Можно ли безопасно рисовать картинку на canvas (не портит его). */
export function isCanvasSafeImageSrc(src: string): boolean {
  return src.startsWith('data:') || src.startsWith('blob:');
}

/**
 * Сериализованная SVG-иконка → растровый кэш (Blob URL → `Image`). Возвращает
 * готовую картинку или `null`, пока она грузится (загрузка стартует здесь же).
 */
export function peekSvgRaster(markup: string): HTMLImageElement | null {
  const known = svgRasters.get(markup);
  if (known !== undefined) return known.img;
  const slot: ImageSlot = { img: null, failed: false };
  svgRasters.set(markup, slot);
  try {
    const blob = new Blob([markup], { type: 'image/svg+xml;charset=utf-8' });
    const img = new Image();
    img.onload = () => {
      slot.img = img;
    };
    img.onerror = () => {
      slot.failed = true;
    };
    img.src = URL.createObjectURL(blob);
  } catch {
    slot.failed = true;
  }
  return null;
}

/**
 * Иконка-картинка `data:`/`blob:` → растровый кэш. Внешние адреса (сервер,
 * файловая система) не рисуются: их загрузка может испортить canvas.
 */
export function peekImageRaster(src: string): HTMLImageElement | null {
  if (!isCanvasSafeImageSrc(src)) return null;
  const known = imageRasters.get(src);
  if (known !== undefined) return known.img;
  const slot: ImageSlot = { img: null, failed: false };
  imageRasters.set(src, slot);
  const img = new Image();
  img.onload = () => {
    slot.img = img;
  };
  img.onerror = () => {
    slot.failed = true;
  };
  img.src = src;
  return null;
}

// --- Отрисовка --------------------------------------------------------------

/** Вписать картинку в прямоугольник с сохранением пропорций. */
function drawContained(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  width: number,
  height: number,
): void {
  const nw = img.naturalWidth || img.width;
  const nh = img.naturalHeight || img.height;
  if (!(nw > 0) || !(nh > 0) || !(width > 0) || !(height > 0)) return;
  const scale = Math.min(width / nw, height / nh);
  const dw = nw * scale;
  const dh = nh * scale;
  ctx.drawImage(img, x + (width - dw) / 2, y + (height - dh) / 2, dw, dh);
}

/** Иконка облачка: эмодзи текстом, Lucide-SVG или безопасная картинка. */
function drawCloudIcon(
  ctx: CanvasRenderingContext2D,
  cloud: ExportCloudSnapshot,
  left: number,
  top: number,
): void {
  const icon = cloud.icon;
  if (icon === null) return;
  const x = left + icon.x;
  const y = top + icon.y;
  if (icon.kind === 'text') {
    if (icon.text === '') return;
    ctx.save();
    const family = icon.fontFamily !== '' ? icon.fontFamily : FALLBACK_FONT_FAMILY;
    ctx.font = `${Math.max(1, icon.fontSize)}px ${family}`;
    ctx.fillStyle = cloud.color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(icon.text, x + icon.width / 2, y + icon.height / 2);
    ctx.restore();
    return;
  }
  let img: HTMLImageElement | null = null;
  if (icon.kind === 'image') img = peekImageRaster(icon.src);
  else if (icon.markup !== '') img = peekSvgRaster(icon.markup);
  if (img !== null) drawContained(ctx, img, x, y, icon.width, icon.height);
}

/** Название мысли над эллипсом: перенос по строкам, обрезка многоточием, начертания. */
function drawCloudTitle(ctx: CanvasRenderingContext2D, cloud: ExportCloudSnapshot): void {
  const t = cloud.title;
  if (t.text === '') return;
  const { x, y } = cloudTitleOrigin(cloud, t);
  const family = t.fontFamily !== '' ? t.fontFamily : FALLBACK_FONT_FAMILY;
  const style = t.fontStyle !== '' && t.fontStyle !== 'normal' ? `${t.fontStyle} ` : '';
  const weight = t.fontWeight !== '' ? t.fontWeight : '400';
  ctx.save();
  ctx.font = `${style}${weight} ${Math.max(1, t.fontSize)}px ${family}`;
  ctx.fillStyle = cloud.color;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.beginPath();
  ctx.rect(x, y, Math.max(1, t.width), Math.max(1, t.height + 1));
  ctx.clip();
  const lineHeight = Math.max(1, t.lineHeight);
  const maxLines = Math.max(1, Math.round(t.height / lineHeight));
  const lines = wrapTitleLines(t.text, t.width, (s) => ctx.measureText(s).width, maxLines);
  const halfLeading = Math.max(0, (lineHeight - t.fontSize) / 2);
  let lineY = y + halfLeading;
  const lineWidth = Math.max(1, Math.round(t.fontSize / 14));
  for (const line of lines) {
    ctx.fillText(line, x, lineY);
    if (t.underline || t.strike) {
      const w = ctx.measureText(line).width;
      ctx.save();
      ctx.strokeStyle = cloud.color;
      ctx.lineWidth = lineWidth;
      if (t.underline) {
        const uy = lineY + t.fontSize * 0.98;
        ctx.beginPath();
        ctx.moveTo(x, uy);
        ctx.lineTo(x + w, uy);
        ctx.stroke();
      }
      if (t.strike) {
        const sy = lineY + t.fontSize * 0.55;
        ctx.beginPath();
        ctx.moveTo(x, sy);
        ctx.lineTo(x + w, sy);
        ctx.stroke();
      }
      ctx.restore();
    }
    lineY += lineHeight;
  }
  ctx.restore();
}

/** Контур скруглённого прямоугольника (силуэт облачка) в текущем пути. */
function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.arcTo(x + width, y, x + width, y + r, r);
  ctx.lineTo(x + width, y + height - r);
  ctx.arcTo(x + width, y + height, x + width - r, y + height, r);
  ctx.lineTo(x + r, y + height);
  ctx.arcTo(x, y + height, x, y + height - r, r);
  ctx.lineTo(x, y + r);
  ctx.arcTo(x, y, x + r, y, r);
  ctx.closePath();
}

/**
 * Мысль-облачко: силуэт с тенью и рамкой (ревизия 24.12.2026: облачко-силуэт
 * движка force-graph, ошибка 24bd993c; запасной эллипс — при borderRadius 0),
 * иконка (если есть) и имя/текст мысли.
 */
function drawCloud(ctx: CanvasRenderingContext2D, cloud: ExportCloudSnapshot): void {
  if (!(cloud.width > 0) || !(cloud.height > 0)) return;
  const { cx, cy } = cloud;
  const { rx, ry } = cloudEllipseRadii(cloud.width, cloud.height);
  if (!(rx > 0) || !(ry > 0)) return;
  const left = cx - cloud.width / 2;
  const top = cy - cloud.height / 2;
  const silhouetteRadius = cloud.borderRadius > 0 ? cloud.borderRadius : 0;
  ctx.save();
  const opacity = Number.isFinite(cloud.opacity) ? cloud.opacity : 1;
  ctx.globalAlpha = Math.max(0, Math.min(1, opacity));
  ctx.beginPath();
  if (silhouetteRadius > 0) {
    roundedRectPath(ctx, left, top, cloud.width, cloud.height, silhouetteRadius);
  } else {
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
  }
  const shadow = parseBoxShadow(cloud.boxShadow);
  if (shadow !== null) {
    ctx.shadowColor = shadow.color;
    ctx.shadowOffsetX = shadow.offsetX;
    ctx.shadowOffsetY = shadow.offsetY;
    ctx.shadowBlur = shadow.blur;
  }
  ctx.fillStyle = cloud.background;
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;
  ctx.shadowBlur = 0;
  if (cloud.borderWidth > 0) {
    // Рамка (box-sizing: border-box) лежит внутри габаритов силуэта:
    // осевая линия рамки — на половину толщины внутрь от края.
    const inset = cloud.borderWidth / 2;
    ctx.beginPath();
    if (silhouetteRadius > 0) {
      roundedRectPath(
        ctx,
        left + inset,
        top + inset,
        Math.max(0.5, cloud.width - cloud.borderWidth),
        Math.max(0.5, cloud.height - cloud.borderWidth),
        Math.max(0, silhouetteRadius - inset),
      );
    } else {
      ctx.ellipse(
        cx,
        cy,
        Math.max(0.5, rx - inset),
        Math.max(0.5, ry - inset),
        0,
        0,
        Math.PI * 2,
      );
    }
    ctx.lineWidth = cloud.borderWidth;
    ctx.strokeStyle = cloud.borderColor;
    ctx.stroke();
  }
  drawCloudIcon(ctx, cloud, left, top);
  drawCloudTitle(ctx, cloud);
  ctx.restore();
}

/**
 * Полный кадр ролика: фон темы, точечная сетка, WebGL-полотно движка,
 * облачка DOM-слоя (в стиле экрана) и логотип ETN в левом нижнем углу.
 */
export function drawRecordingFrame(
  ctx: CanvasRenderingContext2D,
  input: RecordFrameInput,
): void {
  const { frameWidth, frameHeight, snapshot } = input;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, frameWidth, frameHeight);
  ctx.fillStyle = snapshot.background;
  ctx.fillRect(0, 0, frameWidth, frameHeight);
  const cssWidth = snapshot.cssWidth;
  const cssHeight = snapshot.cssHeight;
  const kx = cssWidth > 0 ? frameWidth / cssWidth : 1;
  const ky = cssHeight > 0 ? frameHeight / cssHeight : 1;
  ctx.setTransform(kx, 0, 0, ky, 0, 0);
  if (snapshot.dotColor !== null && cssWidth > 0 && cssHeight > 0) {
    ctx.fillStyle = snapshot.dotColor;
    const r = CANVAS_GRID_RADIUS_PX;
    for (let gy = 0; gy <= cssHeight; gy += CANVAS_GRID_SPACING_PX) {
      for (let gx = 0; gx <= cssWidth; gx += CANVAS_GRID_SPACING_PX) {
        ctx.fillRect(gx - r, gy - r, r * 2, r * 2);
      }
    }
  }
  if (snapshot.graphCanvas !== null && cssWidth > 0 && cssHeight > 0) {
    try {
      ctx.drawImage(snapshot.graphCanvas, 0, 0, cssWidth, cssHeight);
    } catch {
      // Полотно движка ещё не готово/потеряло контекст — кадр без графа.
    }
  }
  for (const cloud of snapshot.clouds) drawCloud(ctx, cloud);
  ctx.restore();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const logo = logoRaster();
  if (logo !== null) {
    const rect = logoOverlayRect(frameWidth, frameHeight);
    ctx.drawImage(logo, rect.x, rect.y, rect.width, rect.height);
  }
}

/**
 * Скриншот: снимок страницы (PNG `data:`-URL из `system.capturePage`) в
 * естественном размере + логотип ETN в левом нижнем углу. Результат — PNG
 * `data:`-URL того же размера; снимок не прочитался — `null`.
 */
export async function composeScreenshotWithLogo(pageDataUrl: string): Promise<string | null> {
  const [page, logo] = await Promise.all([
    loadImageElement(pageDataUrl).catch(() => null),
    ensureLogoLoaded(),
  ]);
  if (page === null) return null;
  const width = page.naturalWidth || page.width;
  const height = page.naturalHeight || page.height;
  if (!(width > 0) || !(height > 0)) return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (ctx === null) return null;
  ctx.drawImage(page, 0, 0, width, height);
  if (logo !== null) {
    const rect = logoOverlayRect(width, height);
    ctx.drawImage(logo, rect.x, rect.y, rect.width, rect.height);
  }
  return canvas.toDataURL('image/png');
}
