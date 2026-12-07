/**
 * Контекст адаптации пользовательских цветов (0.16.1, требование 26d53c26,
 * задача 6e171b39).
 *
 * **Зачем модуль.** `lib/adaptive-color.ts` — чистый алгоритм: он ничего не
 * знает про DOM и тему. Здесь — единственное место, где из живого интерфейса
 * читается КОНТЕКСТ (тема и режим, `--text`, `--surface`, подложка холста с
 * учётом картинки) и где производные цвета раздаются потребителям
 * (`lib/layer-colors.ts` — полоса и фон слоя, `lib/thought-cloud.ts` — цвета
 * типов и мыслей). Так второй экземпляр «чтения темы» в репозитории не
 * появляется, а алгоритм остаётся тестируемым без браузера.
 *
 * **Ключ кэша.** `scope` = `<тема>|<режим>`: один и тот же пользовательский
 * цвет на разных подложках даёт разные производные, поэтому тема и режим входят
 * в ключ (требование 26d53c26), а сами производные не персистятся.
 *
 * **Исходники не меняются.** Модуль нигде не пишет в стор/БД: он возвращает
 * производные значения, а исходные остаются в `layers.colors` и полях мысли.
 */

import type { WallpaperState } from '../../main/ipc/contract.js';
import type { Theme } from '../state.js';
import {
  FRAME_CONTRAST_MIN,
  TEXT_CONTRAST_MIN,
  adaptiveColor,
  cachedAdaptiveBandColor,
  cachedAdaptiveColor,
  canvasBackdrop,
  clearAdaptiveColorCache,
  contrastRatio,
  wallpaperScreenBackdrop,
} from './adaptive-color.js';
import { parseCssColor, relativeLuminance } from './css-color.js';
import { contrastText } from './pure.js';
import {
  wallpaperScreenTintAlpha,
  wallpaperTintAlpha,
  wallpaperTintColor,
} from './wallpaper-image.js';
import { getWallpaperState } from './wallpaper-state.js';

/** Прочитанные из интерфейса опоры адаптации. */
export interface AdaptiveContext {
  /** `<тема>|<режим>` — ключ кэша производных. */
  scope: string;
  /** `--text` темы: текст, который обязан читаться на поверхностях. */
  text: string;
  /** `--surface`: непрозрачная поверхность облачков, панелей и модалок. */
  surface: string;
  /** Итоговая подложка холста (с картинкой — композит с тинтом). */
  backdrop: string | null;
}

/** Цвета слоя в форме `LayerThemeVars` (структурно, без импорта). */
export interface LayerColorInputs {
  /** Полоса фокуса КАРТЫ (`.canvas::before`, полупрозрачная). */
  focusStripe: string | null;
  background: string | null;
  /**
   * Кольцо фокуса ЭКРАНОВ (таблицы, редактор, дневник): непрозрачный контур
   * 1–2 px на поверхности экрана, а не на холсте карты. Поэтому адаптируется
   * к `--surface` и поверхности слоя; у основы источник — `--focus-accent`.
   */
  focusRing: string | null;
}

/** Производные цвета слоя и контекст, в котором они посчитаны. */
export interface AdaptedLayer {
  colors: LayerColorInputs;
  context: AdaptiveContext | null;
}

let current: AdaptiveContext | null = null;

/** Действующий контекст адаптации; `null` — интерфейс ещё не применён. */
export function adaptiveContext(): AdaptiveContext | null {
  return current;
}

/** Сбросить контекст и кэш производных (смена сети, тесты). */
export function resetAdaptiveContext(): void {
  current = null;
  clearAdaptiveColorCache();
}

/**
 * Подпись состояния картинки для ключа пересчёта: производные цвета слоя
 * зависят от композита «тинт × картинка», поэтому смена картинки обязана
 * пересчитать и их.
 */
export function wallpaperSignature(): string {
  const state = getWallpaperState();
  if (state.status !== 'ok') return 'none';
  return `ok|${state.content_hash}`;
}

/**
 * Плотность тинта карты — та же, что выставит `canvas/wallpaper.ts`
 * (`applyWallpaperState`): те же хелперы `wallpaperTintAlpha` и
 * `wallpaperTintColor`, поэтому формулы здесь не дублируются. Цвет тинта —
 * `color` (в слое исходный цвет пользователя, требование ef8112b0), а светлота
 * для плотности — `base` (фактический, уже адаптированный фон). `null` —
 * картинки нет либо цвет фона не разобран.
 */
function canvasTint(
  state: WallpaperState,
  color: string,
  base: string,
  inLayer: boolean,
): string | null {
  if (state.status !== 'ok') return null;
  const tintRgb = parseCssColor(color);
  const baseRgb = parseCssColor(base);
  if (tintRgb === null || baseRgb === null) return null;
  const baseLuminance = relativeLuminance(baseRgb[0], baseRgb[1], baseRgb[2]);
  return wallpaperTintColor(
    tintRgb,
    wallpaperTintAlpha(state.meta.avg_luminance, baseLuminance, inLayer),
  );
}

/**
 * Вуаль экранов — тот же цвет фона, но плотность слабее карты
 * (`wallpaperScreenTintAlpha`, этап 2 задачи 80324150). Формулы не
 * дублируются: цвет и α берутся теми же хелперами, что и в
 * `canvas/wallpaper.ts`.
 */
function screenTint(
  state: WallpaperState,
  color: string,
  base: string,
  inLayer: boolean,
): string | null {
  if (state.status !== 'ok') return null;
  const tintRgb = parseCssColor(color);
  const baseRgb = parseCssColor(base);
  if (tintRgb === null || baseRgb === null) return null;
  const baseLuminance = relativeLuminance(baseRgb[0], baseRgb[1], baseRgb[2]);
  return wallpaperTintColor(
    tintRgb,
    wallpaperScreenTintAlpha(state.meta.avg_luminance, baseLuminance, inLayer),
  );
}

/**
 * Производные цвета активного слоя под текущую подложку.
 *
 *   • фон — поверхность, на которой читается текст темы (`--text`, 4.5 : 1):
 *     `--layer-bg` используется и на экранах (структуры, дневник), где другого
 *     текста нет;
 *   • полоса — акцент, различимый на итоговой подложке холста (3 : 1 у ВИДИМОЙ
 *     полосы, `lib/adaptive-color.ts`).
 *
 * Порядок важен: подложка холста считается от УЖЕ адаптированного фона — ровно
 * того, что попадёт в `--layer-bg`, поэтому тинт совпадает с тем, который
 * выставит `canvas/wallpaper.ts`.
 */
export function adaptLayerColors(colors: LayerColorInputs, scope: string): AdaptedLayer {
  if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') {
    return { colors, context: null };
  }
  const styles = getComputedStyle(document.documentElement);
  const text = styles.getPropertyValue('--text').trim();
  const surface = styles.getPropertyValue('--surface').trim();
  const surface2 = styles.getPropertyValue('--surface-2').trim();
  const themeBg = styles.getPropertyValue('--bg').trim();
  if (text === '' || themeBg === '') {
    // Тема ещё не применена — производные не считаем, действуют фолбэки CSS.
    return { colors, context: null };
  }

  const background =
    colors.background === null
      ? null
      : cachedAdaptiveColor(colors.background, [text], TEXT_CONTRAST_MIN, scope);
  const base = background ?? themeBg;
  const state = getWallpaperState();
  // Подложка холста — композит «тинт над средней точкой картинки»: и средняя
  // светлота, и плотность вуали берутся фактические (метаданные картинки и
  // CSS-переменная, которую выставит `canvas/wallpaper.ts`), обратного хода из α
  // нет — он ошибался до 0.51 по светлоте (круг 2).
  // Цвет вуали карты — исходный цвет пользователя слоя (ef8112b0): адаптированный
  // фон даёт только светлоту плотности. Иначе вуаль на экранах — тождественный
  // композит цвета над собой (ошибка 9438dd11).
  const tintSource = colors.background ?? base;
  const backdrop = canvasBackdrop(
    base,
    canvasTint(state, tintSource, base, background !== null),
    state.status === 'ok' ? state.meta.avg_luminance : null,
  );
  const focusStripe =
    colors.focusStripe === null || backdrop === null
      ? colors.focusStripe
      : cachedAdaptiveBandColor(colors.focusStripe, backdrop, scope);
  // Кольцо экранов живёт на поверхности, а не на холсте: контур непрозрачен,
  // поэтому порог 3 : 1 считается напрямую — к `--surface` и `--surface-2`
  // темы, и к фактической поверхности слоя (`--layer-bg` на экранах
  // структур/дневника). `--surface-2` обязателен: он закрашивает строки
  // списков (хроника, поиск, публикации), где inset-полоска 2–3 px и стоит.
  // Источник кольца — полоса слоя, а на основе — фокус-акцент темы
  // (`--focus-accent`): у основы своей полосы нет, но экранные кольца у неё
  // есть, и 3 : 1 обязаны держаться и там (nordic light даёт 2.47 : 1 на
  // `--surface` без подгонки).
  const accent = styles.getPropertyValue('--focus-accent').trim();
  const ringSource = colors.focusStripe ?? accent;
  // Подложка кольца на экране с фоновой картинкой — композит «вуаль
  // `--wallpaper-screen-tint` над `--surface`/`--surface-2`», а не чистые
  // токены темы: вуаль сдвигает светлоту строк и панелей, и кольцо, подогнанное
  // только к токенам, на фактической подложке не дотягивает 3 : 1 (замечание
  // заказчика №9, задача 0dbe8af0). Плотность и цвет вуали — те же, что
  // выставит `canvas/wallpaper.ts` (хелперы `wallpaperScreenTintAlpha` и
  // `wallpaperTintColor`), поэтому формулы здесь не дублируются.
  const veil = screenTint(state, tintSource, base, background !== null);
  const screenBackdrops = [surface, surface2]
    .map((value) => (value === '' ? null : wallpaperScreenBackdrop(value, veil)))
    .filter((value): value is string => value !== null);
  const ringSurfaces = [...new Set([surface, surface2, base, ...screenBackdrops])].filter(
    (value) => value !== '',
  );
  const focusRing =
    ringSource === '' || ringSurfaces.length === 0
      ? null
      : cachedAdaptiveColor(ringSource, ringSurfaces, FRAME_CONTRAST_MIN, scope);

  current = { scope, text, surface, backdrop };
  return { colors: { focusStripe, background, focusRing }, context: current };
}

/** Цвета мысли/типа в форме, которую применяет `applyCloudStyle`. */
export interface ThoughtColorInputs {
  fg: string | null;
  bg: string | null;
}

/**
 * Производные цвета мысли (и унаследованного типа) на фактической поверхности:
 *
 *   • своего фона нет — текст рисуется на непрозрачном `--surface` облачка,
 *     поэтому адаптируется к нему;
 *   • свой фон есть, текст задан — текст адаптируется к своему фону (сам фон
 *     остаётся данными пользователя: перекрашивать его незачем, читаемость
 *     обеспечивает текст);
 *   • свой фон есть, текст не задан — цвет текста выбирает `contrastText`; если
 *     выбранный им чёрный/белый не дотягивает до 4.5 : 1, фон сдвигается по
 *     светлоте/насыщенности, пока пара не станет читаемой.
 *
 * Шрифтовые флаги сюда не входят: жирный/наклонный — данные пользователя
 * (сценарий 5797c15c), различимость в светлых темах держат вес и начертание.
 */
export function adaptThoughtColors(colors: ThoughtColorInputs): ThoughtColorInputs {
  const context = current;
  if (context === null) return colors;
  if (colors.bg === null) {
    const surface = context.surface !== '' ? context.surface : context.backdrop;
    if (colors.fg === null || surface === null) return colors;
    return {
      fg: cachedAdaptiveColor(colors.fg, [surface], TEXT_CONTRAST_MIN, context.scope),
      bg: null,
    };
  }
  if (colors.fg !== null) {
    return {
      fg: cachedAdaptiveColor(colors.fg, [colors.bg], TEXT_CONTRAST_MIN, context.scope),
      bg: colors.bg,
    };
  }
  let bg = colors.bg;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const auto = contrastText(bg);
    const autoRgb = parseCssColor(auto);
    const bgRgb = parseCssColor(bg);
    if (autoRgb === null || bgRgb === null) break;
    if (contrastRatio(autoRgb, bgRgb) >= TEXT_CONTRAST_MIN) break;
    bg = cachedAdaptiveColor(bg, [auto], TEXT_CONTRAST_MIN, context.scope);
  }
  return { fg: null, bg };
}

/**
 * Производная акцента, который рисуется НА ХОЛСТЕ (идентификационный цвет
 * линии связи, L14): порог — 3 : 1 к итоговой подложке, как у полосы фокуса,
 * но без плотности слоя полосы — линия непрозрачна. Исходный цвет мысли/типа
 * остаётся в данных, адаптируется только отрисовка.
 */
export function adaptCanvasAccent(color: string): string {
  const context = current;
  if (context === null || context.backdrop === null) return color;
  return cachedAdaptiveColor(color, [context.backdrop], FRAME_CONTRAST_MIN, context.scope);
}

/** Токены режима темы, прочитанные из действующей таблицы стилей. */
interface ModeTokens {
  bg: string;
  text: string;
}

const modeTokens = new Map<string, ModeTokens | null>();

/**
 * Токены `--bg`/`--text` ПРОТИВОПОЛОЖНОГО режима — для слота пары, который
 * диалог «Свойства слоя» вычисляет при сохранении. Блоки тем адресуются
 * атрибутами (`[data-theme='<тема>'][data-mode='<режим>']`), поэтому нужное
 * значение читается временной подстановкой атрибута: пересчёт стиля происходит
 * сразу, отрисовки (и мигания) между подстановкой и возвратом нет.
 */
export function readModeTokens(mode: Theme): ModeTokens | null {
  if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return null;
  const root = document.documentElement;
  const key = `${root.getAttribute('data-theme') ?? ''}|${mode}`;
  const cached = modeTokens.get(key);
  if (cached !== undefined) return cached;

  const previous = root.getAttribute('data-mode');
  root.setAttribute('data-mode', mode);
  const styles = getComputedStyle(root);
  const bg = styles.getPropertyValue('--bg').trim();
  const text = styles.getPropertyValue('--text').trim();
  if (previous === null) root.removeAttribute('data-mode');
  else root.setAttribute('data-mode', previous);

  const tokens = bg === '' || text === '' ? null : { bg, text };
  modeTokens.set(key, tokens);
  return tokens;
}

/**
 * Слот пары `layers.colors` для ПРОТИВОПОЛОЖНОГО режима (замена прямой инверсии
 * светлоты в диалоге «Свойства слоя»): тот же модуль подгонки, но под подложку
 * второго режима. Фон подгоняется под текст темы (это поверхность), полоса — под
 * фон холста (это акцент). Неразборчивый режим — значение остаётся как задано:
 * при отрисовке его всё равно адаптирует {@link adaptLayerColors}.
 */
export function deriveOppositeSlot(
  value: string,
  kind: 'focus_stripe' | 'background',
  mode: Theme,
): string {
  const other: Theme = mode === 'dark' ? 'light' : 'dark';
  const tokens = readModeTokens(other);
  if (tokens === null) return value;
  return kind === 'background'
    ? adaptiveColor(value, [tokens.text], TEXT_CONTRAST_MIN)
    : adaptiveColor(value, [tokens.bg], FRAME_CONTRAST_MIN);
}
