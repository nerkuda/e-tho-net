/**
 * Подложка холста карты из пользовательской картинки (0.16.1, задача 80324150;
 * элемент ef8112b0, требование e6d586d3, сценарий 3fe62610).
 *
 * Слои канвы снизу вверх:
 *   1. картинка пользователя — `cover` от ВИДИМОЙ области плекса (коробка
 *      `.canvas` между строкой поиска и нижней панелью, минус док редактора);
 *      привязана к холсту, а не к вьюпорту, поэтому панорамирование и зум карты
 *      её не двигают, а перенос/скрытие редактора и изменение его размера
 *      пересчитывают cover (ошибка 45d0bbbc);
 *   2. тинт — полупрозрачный слой цвета фона темы (в основе) либо ИСХОДНОГО
 *      цвета пользователя слоя с повышенной прозрачностью (в слое; требование
 *      ef8112b0: из `layers.colors`, до адаптации, см. ошибку 9438dd11);
 *      плотность тинта растёт с расхождением светлоты картинки и ФАКТИЧЕСКОГО
 *      фона (метаданные `avg_luminance`) и НЕ забивает картинку: 0.12–0.30
 *      (этап 2, задача 80324150);
 *   3. контент (облачка, связи, полоса фокуса) — поверх.
 *
 * Сетка: в состоянии «картинка есть» её в фоне НЕТ (radial-gradient входит в
 * базовый `.canvas`, поэтому включается отдельным правилом по атрибуту корня
 * {@link WALLPAPER_ATTR}). Без картинки — действующее поведение: `--layer-bg`
 * (или `--bg`) и точечная сетка.
 *
 * Этап 2 (срез заказчика 2026-11-13): картинка по-прежнему видна ТОЛЬКО на
 * карте (требование e6d586d3), а ЛЁГКИЙ тинт её цвета распространяется на фон
 * прочих экранов — «Дневника», «Событий», «Структур» и «Публикаций»
 * ({@link WALLPAPER_SCREEN_TINT_VAR}). Контентные поверхности (облачка, панели,
 * модалки) остаются непрозрачными тематическими.
 */

import type { CanvasBackgroundSetting } from '@etn/shared';

import type { WallpaperState } from '../../main/ipc/contract.js';
import { canvasBackgroundCss, resolveCanvasBackdrop } from '../lib/canvas-background.js';
import {
  parseCssColor,
  relativeLuminance,
  wallpaperScreenTintAlpha,
  wallpaperTintAlpha,
  wallpaperTintColor,
} from '../lib/wallpaper-image.js';
import { currentLayerColors } from '../lib/layer-colors.js';
import {
  getWallpaperState,
  refreshWallpaper,
  subscribeWallpaper,
  syncWallpaperNetwork,
} from '../lib/wallpaper-state.js';
import { store } from '../state.js';

/** Атрибут корня документа, включающий подложку на холсте карты. */
export const WALLPAPER_ATTR = 'data-canvas-wallpaper';

/** CSS-переменная с `url(...)` картинки. */
export const WALLPAPER_IMAGE_VAR = '--canvas-wallpaper-image';

/** CSS-переменная с `rgba(...)` тинта карты. */
export const WALLPAPER_TINT_VAR = '--canvas-wallpaper-tint';

/**
 * CSS-переменная с `rgba(...)` тинта прочих экранов (этап 2): та же вуаль
 * цвета фона темы/слоя, но слабее карты. Экраны подмешивают её первым слоем
 * своего фона (см. styles/screens/*.css). Без картинки переменная снята.
 */
export const WALLPAPER_SCREEN_TINT_VAR = '--wallpaper-screen-tint';

/**
 * Атрибут корня документа, включающий цветовой фон карты (задача ad682693,
 * 0.17.3): линейный градиент трёх равных секторов или сплошной цвет из
 * `--canvas-color-backdrop`. Взаимоисключающий с {@link WALLPAPER_ATTR}: в
 * цветовом варианте картинка скрыта (файл при этом остаётся у пары), а её
 * тинт экранов не действует.
 */
export const CANVAS_COLOR_ATTR = 'data-canvas-color';

/** CSS-переменная с градиентом/сплошным цветом фона карты. */
export const CANVAS_COLOR_BACKDROP_VAR = '--canvas-color-backdrop';

/**
 * Минимальная поверхность корня, которой пользуется применение подложки. В
 * браузере это `document.documentElement`; в тестах — простая заглушка (в
 * проекте нет jsdom).
 */
export interface WallpaperRootTarget {
  style: {
    setProperty(name: string, value: string): void;
    removeProperty(name: string): void;
  };
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
}

/** Эффективный цвет фона холста: слой («повышенная прозрачность») или тема. */
export interface WallpaperBase {
  /** Фактический фон подложки (`--layer-bg`/`--bg`); от его светлоты — плотность. */
  color: string | null;
  /**
   * Цвет ТИНТА — ИСХОДНЫЙ цвет пользователя (требование ef8112b0: «оригинальный
   * цвет пользователя до адаптации»). `null` — тинт красится фактическим фоном
   * (основа: цвет фона темы). В слое цвет адаптированного фона подгоняется под
   * текст, поэтому тинт именно ИСХОДНЫМ цветом, иначе вуаль над фоном слоя —
   * тождественный композит (ошибка 9438dd11).
   */
  tint?: string | null;
  /** Активен слой с собственными цветами — тинт прозрачнее. */
  in_layer: boolean;
}

/**
 * Применить состояние картинки к корню документа: переменные подложки и
 * атрибут сетки. `none` — снять всё, холст вернётся к цвету и сетке.
 */
export function applyWallpaperState(
  root: WallpaperRootTarget,
  state: WallpaperState,
  base: WallpaperBase,
): void {
  // Состояния взаимоисключающие: картинка (или её отсутствие) всегда снимает
  // цветовой фон карты.
  root.style.removeProperty(CANVAS_COLOR_BACKDROP_VAR);
  root.removeAttribute(CANVAS_COLOR_ATTR);
  if (state.status !== 'ok') {
    root.style.removeProperty(WALLPAPER_IMAGE_VAR);
    root.style.removeProperty(WALLPAPER_TINT_VAR);
    root.style.removeProperty(WALLPAPER_SCREEN_TINT_VAR);
    root.removeAttribute(WALLPAPER_ATTR);
    return;
  }
  root.style.setProperty(WALLPAPER_IMAGE_VAR, `url("${state.data_url}")`);
  const rgb = base.color === null ? null : parseCssColor(base.color);
  // Цвет вуали — исходный цвет пользователя слоя (ef8112b0), а светлота для её
  // плотности — фактического фона: адаптированный фон и тинт не совпадают, и
  // композит перестаёт быть тождественным (ошибка 9438dd11).
  const tintSource = base.tint === null || base.tint === undefined ? null : parseCssColor(base.tint);
  const tintRgb = tintSource ?? rgb;
  if (rgb === null || tintRgb === null) {
    // Цвет токена не распознан — показываем картинку без вуали, но сетку всё
    // равно скрываем: картинка есть.
    root.style.removeProperty(WALLPAPER_TINT_VAR);
    root.style.removeProperty(WALLPAPER_SCREEN_TINT_VAR);
  } else {
    const imageLuminance = state.meta.avg_luminance;
    const baseLuminance = relativeLuminance(rgb[0], rgb[1], rgb[2]);
    root.style.setProperty(
      WALLPAPER_TINT_VAR,
      wallpaperTintColor(
        tintRgb,
        wallpaperTintAlpha(imageLuminance, baseLuminance, base.in_layer),
      ),
    );
    // Тот же цвет, но слабее — фон остальных экранов (этап 2).
    root.style.setProperty(
      WALLPAPER_SCREEN_TINT_VAR,
      wallpaperTintColor(
        tintRgb,
        wallpaperScreenTintAlpha(imageLuminance, baseLuminance, base.in_layer),
      ),
    );
  }
  root.setAttribute(WALLPAPER_ATTR, 'on');
}

/**
 * Применить цветовой фон карты (задача ad682693, 0.17.3): снимает подложку
 * картинки и её тинт (включая лёгкий тинт прочих экранов — в цветовом
 * варианте экраны не тонируются), ставит переменную с градиентом/сплошным
 * цветом и атрибут `data-canvas-color`. `null` — снять цветовой фон.
 */
export function applyCanvasColorState(
  root: WallpaperRootTarget,
  setting: CanvasBackgroundSetting | null,
): void {
  root.style.removeProperty(WALLPAPER_IMAGE_VAR);
  root.style.removeProperty(WALLPAPER_TINT_VAR);
  root.style.removeProperty(WALLPAPER_SCREEN_TINT_VAR);
  root.removeAttribute(WALLPAPER_ATTR);
  if (setting === null) {
    root.style.removeProperty(CANVAS_COLOR_BACKDROP_VAR);
    root.removeAttribute(CANVAS_COLOR_ATTR);
    return;
  }
  root.style.setProperty(CANVAS_COLOR_BACKDROP_VAR, canvasBackgroundCss(setting));
  root.setAttribute(CANVAS_COLOR_ATTR, 'on');
}

/**
 * Прочитать эффективный фон холста из CSS-переменных корня: `--layer-bg`
 * (слой с собственными цветами, 0.6.4 §2.2a) либо `--bg` темы. `read` —
 * чтение кастом-свойства (`getComputedStyle(root).getPropertyValue`).
 */
export function readWallpaperBase(read: (name: string) => string): WallpaperBase {
  const layerBg = read('--layer-bg').trim();
  if (layerBg !== '') return { color: layerBg, in_layer: true };
  const themeBg = read('--bg').trim();
  return { color: themeBg === '' ? null : themeBg, in_layer: false };
}

/** Подписки модуля — снимаются только полным сбросом состояния приложения. */
let wired = false;

/** Подпись последнего применённого состояния — пропуск пустых записей CSS. */
let lastAppliedKey = '';

/**
 * Цвет тинта активного слоя — ИСХОДНЫЙ цвет пользователя (требование
 * ef8112b0: «оригинальный цвет пользователя до адаптации»). На экран идёт
 * адаптированный `--layer-bg`, и вуаль над ним исходным цветом меняет пиксели,
 * а не повторяет фон (ошибка 9438dd11). `null` — основа или слоя нет.
 */
function layerTintSource(): string | null {
  const s = store.state;
  const colors = currentLayerColors(s.layers, s.currentLayer);
  return colors === null ? null : colors.background[s.theme];
}

/**
 * Пересчитать подложку по текущему состоянию картинки, теме и слою. Дешёвая
 * проверка подписи: store меняется на каждое действие пользователя, а
 * переменные подложки зависят только от картинки (её хеша), фона темы/слоя и
 * исходного цвета пользователя (цвет тинта).
 */
export function refreshWallpaperBackdrop(): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const styles = typeof getComputedStyle === 'function' ? getComputedStyle(root) : null;
  const read = readWallpaperBase((name) => (styles === null ? '' : styles.getPropertyValue(name)));
  const base: WallpaperBase = { ...read, tint: layerTintSource() };
  const state = getWallpaperState();
  const stored = store.state.canvasBackground;
  // Эффективный вид холста (задача ad682693): цвет, картинка или штатный фон
  // темы. Вариант `image` без файла и повреждённая настройка дают `none`;
  // отсутствие настройки — legacy (картинка, если есть, иначе `none`).
  const mode = resolveCanvasBackdrop(stored, state.status === 'ok');
  const colorSetting = mode === 'color' && stored.status === 'ok' ? stored.value : null;
  const key =
    mode === 'image' && state.status === 'ok'
      ? `image|${state.content_hash}|${base.color ?? ''}|${String(base.in_layer)}|${base.tint ?? ''}`
      : colorSetting !== null
        ? `color|${colorSetting.top.toLowerCase()}|${colorSetting.middle.toLowerCase()}|${colorSetting.bottom.toLowerCase()}|${String(colorSetting.angle)}`
        : 'none';
  if (key === lastAppliedKey) return;
  lastAppliedKey = key;
  if (colorSetting !== null) {
    applyCanvasColorState(root, colorSetting);
  } else if (mode === 'image' && state.status === 'ok') {
    applyWallpaperState(root, state, base);
  } else {
    applyWallpaperState(root, { status: 'none' }, base);
  }
}

/**
 * Подключить подложку к жизни приложения: состояние картинки меняется при
 * загрузке/удалении/перечитывании, тема и слой — через store. Первый вызов
 * сразу читает картинку у главного процесса: офлайн-старт получает кэш
 * (сценарий 0ec86f0b).
 *
 * Смена активной сети — смена картинки (задача 5db41abf): store-подписка
 * сбрасывает состояние прежней сети и читает картинку новой (в том числе
 * после восстановления сессии на старте), затем пересчитывает подложку.
 */
export function initWallpaperBackdrop(): void {
  if (wired) return;
  wired = true;
  subscribeWallpaper(() => refreshWallpaperBackdrop());
  store.subscribe(() => {
    syncWallpaperNetwork();
    refreshWallpaperBackdrop();
  });
  refreshWallpaperBackdrop();
  void refreshWallpaper();
}

/** Сбросить признак подключения (тесты и повторная инициализация). */
export function resetWallpaperBackdrop(): void {
  wired = false;
  lastAppliedKey = '';
}
