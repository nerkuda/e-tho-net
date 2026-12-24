/**
 * Сторож движка таймлапса (волна 4 ТП aa432b2b, задача ff013396; требования
 * 44c469cc, ADR 7167fbe6, 7a6e7cdd, 09eba8ab, 097be1611/b08948d0,
 * 60dba1e2, 094c58ee, e66de4d9; ревизия 24.12.2026 по приёмке заказчика,
 * ошибка 24bd993c — эллипсы с именами, камера по bbox, драг/физика, wheel;
 * предупреждений о медленности нет, единственное уведомление — WebGL2).
 *
 * Правила (каждое — извлечённый чистый детектор, реальные источники читаются
 * напрямую):
 *  1. Границы модулей волны 4: `lib/timelapse/engine.ts` — единственный
 *     рантайм-импортёр `@cosmos.gl/graph` и создатель `Graph`; экран и прочие
 *     модули движок напрямую не импортируют; чистые алгоритмические модули
 *     (`projection`, `clock`, `camera`, `palette`, `layout`, `live`) не
 *     обращаются к DOM (`document`/`window`/`HTMLElement`), движку и
 *     `electron`. Типовой импорт (`import type`) разрешён.
 *  2. Версия движка закреплена точно: `@cosmos.gl/graph` = `3.6.2` в
 *     `client/package.json` (ADR 7167fbe6).
 *  3. Адаптер движка (`ENGINE_WIRING_CHECKS`): cosmos-вызовы укладки, физики,
 *     камеры по фактическому bbox видимых (`visibleBounds`, `fitRectFor`,
 *     `fitViewByPointPositions`, `zoomToPointByIndex`), жесты только на паузе
 *     (`enableZoom`/`enableDrag` = `!playing`), часы воспроизведения
 *     (`createPlaybackClock`/`advancePlaybackClock`), камера
 *     (`cameraActionFor`), доступность (`detectWebGL2`, `onWebglUnavailable`),
 *     DOM-слой эллипсов с именами (`ellipseSize`, `resolveCloudStyle`,
 *     `adaptThoughtColors`, `spaceToScreenPosition`,
 *     `getTrackedPointPositionsMap`, `screenToSpacePosition`), драг мысли
 *     (`setPinnedPoint`, `setPointPosition`, `isPointPinned`,
 *     `isSimulationRunning`), проброс колеса (`WheelEvent`) и освобождение
 *     (`graph?.destroy()`).
 *  4. Экран (`SCREEN_WIRING_CHECKS`): сборка движка (`createTimelapseEngine`),
 *     проекция и живые события (`buildTimelapseIndex`,
 *     `applyTimelapseLiveEvent`, `onRoutedRealtimeEvent`), клик в дневник
 *     (`diaryActiveInPeriod`, `openRecordInEditor`, `openThoughtInEditor`),
 *     контекстные меню (`showOutOfCanvasThoughtMenu`, `showLinkContextMenu`),
 *     поиск-камера (`engine?.focusThought`), перемотка (`strip.setSkipping`),
 *     драйвер (`setTimelapsePlaybackDriver`), единственное уведомление
 *     «нужен WebGL2» (`onWebglUnavailable`, `setWebglUnavailable`,
 *     `timelapse.webgl.unavailable`) и иконки «Старт»/«Стоп»
 *     (`svgIcon('play')`, `svgIcon(playing ? 'stop' : 'play')`).
 *  5. Профиль облачка `timelapse` из фабрики ушёл (ревизия 24.12.2026):
 *     `CloudProfile` — четыре профиля; `reminder-indicators.ts` снова видит
 *     все облачка фабрики (`CLOUD_SELECTOR` без `:not`-исключения).
 *  6. Иконки `play`/`stop` фасада `lib/ui/icon.ts`: импорт Lucide `Play` и
 *     `Square`, имена в `IconName`, записи `CHROME_ICONS`.
 *  7. Метрики производительности (`budget.ts`): ориентиры
 *     `TIMELAPSE_OPEN_BUDGET_MS = 2000`, `TIMELAPSE_FPS_WINDOW_MS = 5000`,
 *     `TIMELAPSE_MIN_FPS = 24` (ревизия 24.12.2026), `detectWebGL2`; функции
 *     решения о предупреждении (`overBudgetReason`) нет — предупреждений
 *     пользователю о медленности нет.
 *  8. Классы волны 4 (`EXPECTED_ENGINE_CLASSES`) используются движком/экраном
 *     и объявлены в `styles/screens/timelapse.css`; CSS-правила слоёв
 *     (канва, эллипс, имя над ним, подъём при наведении, подпись связи,
 *     заглушка, уведомление WebGL2) закреплены `CSS_CHECKS`.
 *  9. Ключ `timelapse.webgl.unavailable` есть во всех трёх словарях (`ru`,
 *     `en`, `zh`), ключей `timelapse.budget.*` нет (ревизия 24.12.2026).
 *
 * **Самопроверка (стандарт f36a5207, раздел «Самопроверка сторожа»).** Логика
 * сторожа — извлечённые чистые функции (`moduleBoundaryViolations`,
 * `requirementCheckViolations`, `engineClassViolations`,
 * `localeKeyViolations`, `assertionCountViolations`, `caseLineViolations`,
 * `positiveCheckViolations`). Таблица `SELF_CHECK_CASES` содержит кейсы
 * «должно краснить» и «должно быть чисто» на каждую ветку каждой функции — по
 * одному ассерту на кейс; кейсы и линия имён `SELF_CHECK_BASELINE` сверяются
 * двусторонне (`caseLineViolations`), три стороны сверки разведены по
 * отдельным кейсам. `assert` обёрнут Proxy-счётчиком `selfCheckAssertions`, и
 * на каждый кейс требуется ровно одна проверка (`assertionCountViolations`,
 * фикстурные якоря «нулевое число — красный» и «две проверки — красный»).
 * У каждой линии включения по данным (`WAVE4_MODULE_FILES`, `PURE_MODULES`,
 * `EXPECTED_ENGINE_CLASSES`, `ENGINE_WIRING_CHECKS`, `SCREEN_WIRING_CHECKS`,
 * `ICON_SOURCE_CHECKS`, `REMINDER_SELECTOR_CHECKS`,
 * `BUDGET_CONSTANT_CHECKS`, `CSS_CHECKS`, `BUDGET_LOCALE_FILES`,
 * `BUDGET_LOCALE_KEYS`, `SELF_CHECK_CASES`, `SELF_CHECK_BASELINE`,
 * `GUARD_POSITIVE_CHECKS`, `GUARD_POSITIVE_BASELINE`) есть кейс «линия пуста —
 * красный» или проверка непустоты; `assertNonEmptyLines` проверяет непустоту
 * всех линий отдельно. Позитивы-мета `GUARD_POSITIVE_CHECKS` (таблица
 * `GUARD_POSITIVE_BASELINE`) удерживают счётчик, цикл самопроверки, каждый
 * логический `it` и якорную сверку в первом и последнем `it`; снятие любого
 * из них краснит прогон. Реальные проверки читают файлы рендерера напрямую
 * (`directRead`) и сверяют с общим чтением (`source`) на равенство. Якорный
 * блок `self-source-anchors` (`selfSourceAnchorSuite`) держит полный текст
 * каждого `it(...)` и скелет файла вне `it`; пара взаимных якорных `it` — из
 * помощника `selfSourceAnchorSuite`.
 *
 * Границы самопроверки (записаны точно):
 *  1. Одновременное удаление строки линии и строки данных/кейса одной пары
 *     неотличимо от «так и было» — граница только для пары «кейс + строка
 *     линии» (для остальных линий по данным строка и проверка пустоты
 *     удерживаются ещё и якорем скелета/позитивами).
 *  2. Снятие якорного блока целиком или обоих якорных `it` при целых
 *     константах ловится проверкой свежести якорей
 *     (`npm run guard:anchors:check -- client`, `guard-anchors-fresh.test.ts`),
 *     а не самим сторожем.
 *  3. Правка теста с полным пересчётом обоих хешей штатным генератором
 *     (включая подмену источника/чтения с пересчётом) — открытая граница,
 *     вынесена заказчику (решение по стандарту `f36a5207`).
 *  4. `fs.statSync`-сверка в `selfSourceAnchorSuite` сравнивает длину, а не
 *     содержимое: подмена чтения собственного файла копией-фикстурой той же
 *     длины ею не ловится.
 *  5. Сторож статический: семантику проекции, часов, камеры, палитры,
 *     раскладки, бюджета и живого режима он не проверяет — это делают
 *     `lib-timelapse-*.test.ts`, сценарии стенда и замер бюджета; здесь —
 *     границы модулей, вызовы адаптера/экрана, профиль облачка, иконки,
 *     пороги бюджета, классы, CSS и ключи словарей.
 *
 * Сторож входит в обычный прогон `npm -w @etn/client test`.
 */

import nodeAssert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { selfSourceAnchorSuite } from './guard-helpers.js';

/**
 * Счётчик проверок: кейс самопроверки обязан выполнить ровно одну проверку.
 * Пустой `run()` (снятый ассерт при живом имени кейса) — красный.
 */
let selfCheckAssertions = 0;
const assert: typeof nodeAssert = new Proxy(nodeAssert, {
  get(target, prop, receiver) {
    const value = Reflect.get(target, prop, receiver) as unknown;
    if (typeof value !== 'function') return value;
    return (...args: unknown[]): unknown => {
      selfCheckAssertions += 1;
      return Reflect.apply(value, target, args);
    };
  },
});

const CLIENT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RENDERER_ROOT = path.join(CLIENT_ROOT, 'src', 'renderer');
/** Сам файл сторожа: позитивы-мета проверяют его собственный текст. */
const SELF_FILE = fileURLToPath(import.meta.url);

/** Общее чтение исходника рендерера (относительный путь от `src/renderer`). */
function source(rel: string): string {
  return fs.readFileSync(path.join(RENDERER_ROOT, ...rel.split('/')), 'utf8');
}

/**
 * Независимое прямое чтение реального файла — сверяется с {@link source}.
 * Собрано намеренно другим способом (свой путь, без общей константы и
 * хелпера), чтобы подмена {@link source} не меняла обе стороны сверки.
 */
function directRead(rel: string): string {
  return fs.readFileSync(`${CLIENT_ROOT}/src/renderer/${rel}`, 'utf8');
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ---------------------------------------------------------------------------
// Линии включения по данным
// ---------------------------------------------------------------------------

const ENGINE_FILE = 'lib/timelapse/engine.ts';
const SCREEN_FILE = 'screens/timelapse/timelapse.ts';

/** Файлы волны 4, для которых проверяются границы модулей. */
const WAVE4_MODULE_FILES: readonly string[] = [
  ENGINE_FILE,
  'lib/timelapse/projection.ts',
  'lib/timelapse/clock.ts',
  'lib/timelapse/camera.ts',
  'lib/timelapse/palette.ts',
  'lib/timelapse/layout.ts',
  'lib/timelapse/budget.ts',
  'lib/timelapse/live.ts',
  SCREEN_FILE,
];

/** Чистые алгоритмические модули: без DOM, движка и electron. */
const PURE_MODULES: readonly string[] = [
  'lib/timelapse/projection.ts',
  'lib/timelapse/clock.ts',
  'lib/timelapse/camera.ts',
  'lib/timelapse/palette.ts',
  'lib/timelapse/layout.ts',
  'lib/timelapse/live.ts',
];

/** Классы волны 4: разметка движка/экрана ↔ правила CSS ↔ эта линия. */
const EXPECTED_ENGINE_CLASSES: readonly string[] = [
  'timelapse-canvas',
  'timelapse-cloud',
  'timelapse-cloud-name',
  'timelapse-clouds',
  'timelapse-ellipse',
  'timelapse-graph',
  'timelapse-link-label',
  'timelapse-webgl-notice',
  'timelapse-webgl-notice-text',
];

interface RequirementCheck {
  /** Имя проверяемой конструкции (для сообщения нарушения). */
  name: string;
  /** Обязательный шаблон в исходнике. */
  pattern: RegExp;
  /** Причина нарушения, если шаблон не найден. */
  reason: string;
}

/** Вызовы адаптера движка cosmos.gl (`lib/timelapse/engine.ts`). */
const ENGINE_WIRING_CHECKS: readonly RequirementCheck[] = [
  {
    name: 'импорт Graph',
    pattern: /import \{[^}]*\bGraph\b[^}]*\} from '@cosmos\.gl\/graph';/,
    reason: 'engine.ts — единственный рантайм-импортёр @cosmos.gl/graph (44c469cc)',
  },
  {
    name: 'new Graph',
    pattern: /new Graph\(/,
    reason: 'адаптер обязан создавать экземпляр Graph движка cosmos (ADR 7167fbe6)',
  },
  {
    name: 'setPointPositions',
    pattern: /graph\.setPointPositions\(/,
    reason: 'позиции мыслей кадра передаются в движок через setPointPositions',
  },
  {
    name: 'setPointColors',
    pattern: /graph\.setPointColors\(/,
    reason: 'цвета мыслей (палитра темы, блёклость) передаются в движок',
  },
  {
    name: 'setPointSizes',
    pattern: /graph\.setPointSizes\(/,
    reason: 'размеры мыслей зависят от связей и подсветки (+25 %, 851c65e6)',
  },
  {
    name: 'setLinks',
    pattern: /graph\.setLinks\(/,
    reason: 'связи кадра передаются в движок',
  },
  {
    name: 'setLinkColors',
    pattern: /graph\.setLinkColors\(/,
    reason: 'цвета связей (блёклость неактуальных) передаются в движок',
  },
  {
    name: 'setLinkStrength',
    pattern: /graph\.setLinkStrength\(/,
    reason: 'сила притяжения связи зависит от давности (fd469055)',
  },
  {
    name: 'fitViewByPointPositions',
    pattern: /graph\.fitViewByPointPositions\(/,
    reason: 'вписывание по bbox видимых мыслей при воспроизведении (ревизия 24.12.2026, 24bd993c)',
  },
  {
    name: 'visibleBounds',
    pattern: /visibleBounds\(/,
    reason: 'bbox видимых мыслей — камера подстраивается под количество объектов (ревизия 24.12.2026, 24bd993c)',
  },
  {
    name: 'fitRectFor',
    pattern: /fitRectFor\(/,
    reason: 'рамка вписывания по bbox с минимальным размахом для одиночной мысли',
  },
  {
    name: 'плавный дот камеры',
    pattern: /fitNetwork\(playing \? FIT_DOT_MS : 0\)/,
    reason: 'вписывание при воспроизведении — с плавным дотом (ревизия 24.12.2026)',
  },
  {
    name: 'zoomToPointByIndex',
    pattern: /graph\.zoomToPointByIndex\(/,
    reason: 'поиск мысли наводит камеру на точку (094c58ee)',
  },
  {
    name: 'renderOneFrame',
    pattern: /graph\.renderOneFrame\(/,
    reason: 'кадр рисуется по требованию при enableRenderLoop: false',
  },
  {
    name: 'getZoomLevel',
    pattern: /graph\.getZoomLevel\(/,
    reason: 'масштаб последнего вписывания читается из движка; переход точек↔облачков по зуму убран (ревизия 24.12.2026)',
  },
  {
    name: 'жесты только на паузе',
    pattern: /setConfigPartial\(\{\s*enableZoom:\s*!playing,\s*enableDrag:\s*!playing\s*\}\)/,
    reason: 'жесты масштаба/перетаскивания доступны только на паузе (eaea1293)',
  },
  {
    name: 'cameraActionFor',
    pattern: /cameraActionFor\(/,
    reason: 'политика камеры (воспроизведение/прыжок/поиск) — модуль camera.ts',
  },
  {
    name: 'createPlaybackClock',
    pattern: /createPlaybackClock\(/,
    reason: 'часы воспроизведения — модуль clock.ts',
  },
  {
    name: 'advancePlaybackClock',
    pattern: /advancePlaybackClock\(/,
    reason: 'продвижение часов и пропуск пустых промежутков — clock.ts',
  },
  {
    name: 'detectWebGL2',
    pattern: /detectWebGL2\(/,
    reason: 'проверка WebGL2 до старта движка (97be1611)',
  },
  {
    name: 'onWebglUnavailable',
    pattern: /callbacks\.onWebglUnavailable\(\)/,
    reason: 'без WebGL2 экран получает единственное пользовательское уведомление (ревизия 97be1611, 24bd993c)',
  },
  {
    name: 'ellipseSize',
    pattern: /ellipseSize\(/,
    reason: 'размер эллипса-облачка от числа связей на любом масштабе (ревизия 851c65e6, 24bd993c)',
  },
  {
    name: 'resolveCloudStyle',
    pattern: /resolveCloudStyle\(/,
    reason: 'цвет фона облачка — из настройки облачков, как на карте (ревизия 7a6e7cdd)',
  },
  {
    name: 'adaptThoughtColors',
    pattern: /adaptThoughtColors\(/,
    reason: 'цвет облачка адаптируется к теме так же, как на карте',
  },
  {
    name: 'setPinnedPoint',
    pattern: /graph\.setPinnedPoint\(/,
    reason: 'драг DOM-эллипса фиксирует и отпускает ноду cosmos (ревизия 24.12.2026, 24bd993c)',
  },
  {
    name: 'setPointPosition',
    pattern: /graph\.setPointPosition\(/,
    reason: 'драг двигает ноду в cosmos — связи тянутся, соседи расталкиваются (ревизия 24bd993c)',
  },
  {
    name: 'isPointPinned',
    pattern: /graph\.isPointPinned\(/,
    reason: 'перед драгом запоминается исходная фиксация ноды',
  },
  {
    name: 'isSimulationRunning',
    pattern: /graph\.isSimulationRunning\b/,
    reason: 'после драга симуляция продолжает работать — физика всегда на паузе',
  },
  {
    name: 'screenToSpacePosition',
    pattern: /graph\.screenToSpacePosition\(/,
    reason: 'координаты курсора переводятся в пространство cosmos при драге',
  },
  {
    name: 'wheel с DOM-слоя облачков',
    pattern: /cloudsHost\.addEventListener\('wheel', forwardWheelToGraph, \{ passive: false \}\)/,
    reason: 'wheel над облачком пробрасывается движку — зум по всей карте (ревизия 24bd993c)',
  },
  {
    name: 'forwardWheelToGraph WheelEvent',
    pattern: /new WheelEvent\('wheel', \{/,
    reason: 'wheel-событие пересылается на полотно космоса',
  },
  {
    name: 'spaceToScreenPosition',
    pattern: /spaceToScreenPosition\(/,
    reason: 'DOM-слой облачков позиционируется по координатам движка',
  },
  {
    name: 'getTrackedPointPositionsMap',
    pattern: /getTrackedPointPositionsMap\(/,
    reason: 'позиции видимых мыслей для DOM-слоя облачков читаются из движка',
  },
  {
    name: 'graph.destroy',
    pattern: /graph\?\.destroy\(\)/,
    reason: 'движок освобождает WebGL-ресурсы при уходе с экрана',
  },
];

/** Связи экрана `screens/timelapse/timelapse.ts` с модулями волны 4. */
const SCREEN_WIRING_CHECKS: readonly RequirementCheck[] = [
  {
    name: 'createTimelapseEngine',
    pattern: /createTimelapseEngine\(/,
    reason: 'экран собирает адаптер движка cosmos.gl',
  },
  {
    name: 'buildTimelapseIndex',
    pattern: /buildTimelapseIndex\(/,
    reason: 'кадр строится клиентской проекцией истории (решение 4)',
  },
  {
    name: 'applyTimelapseLiveEvent',
    pattern: /applyTimelapseLiveEvent\(/,
    reason: 'живой режим обновляет снимок по событиям WS (60dba1e2)',
  },
  {
    name: 'onRoutedRealtimeEvent',
    pattern: /onRoutedRealtimeEvent\(/,
    reason: 'живой режим слушает существующие WS-события без новых каналов (60dba1e2)',
  },
  {
    name: 'diaryActiveInPeriod',
    pattern: /diaryActiveInPeriod\(/,
    reason: 'клик открывает первую запись дневника, действующую в периоде (e66de4d9)',
  },
  {
    name: 'openRecordInEditor',
    pattern: /openRecordInEditor\(/,
    reason: 'клик по мысли на паузе открывает запись дневника в редакторе (e66de4d9)',
  },
  {
    name: 'openThoughtInEditor',
    pattern: /openThoughtInEditor\(/,
    reason: 'без записи периода клик открывает мысль на вкладке «Дневник» (e66de4d9)',
  },
  {
    name: 'showOutOfCanvasThoughtMenu',
    pattern: /showOutOfCanvasThoughtMenu\(/,
    reason: 'контекстное меню мысли на паузе — штатное меню вне холста',
  },
  {
    name: 'showLinkContextMenu',
    pattern: /showLinkContextMenu\(/,
    reason: 'контекстное меню связи на паузе — штатное меню связи',
  },
  {
    name: 'setTimelapsePlaybackDriver',
    pattern: /setTimelapsePlaybackDriver\(/,
    reason: 'движок становится драйвером часов воспроизведения полосы',
  },
  {
    name: 'engine.focusThought',
    pattern: /engine\?\.focusThought\(/,
    reason: 'поиск существующей мысли наводит камеру движка (094c58ee)',
  },
  {
    name: 'strip.setSkipping',
    pattern: /strip\.setSkipping\(/,
    reason: 'пропуск пустого промежутка показывает плашку «Перемотка…» (d5e7d388)',
  },
  {
    name: 'onWebglUnavailable',
    pattern: /onWebglUnavailable:\s*\(\)\s*=>\s*\{/,
    reason: 'экран показывает единственное уведомление — отсутствие WebGL2 (ревизия 97be1611, 24bd993c)',
  },
  {
    name: 'setWebglUnavailable',
    pattern: /function setWebglUnavailable\(\): void \{/,
    reason: 'уведомление об отсутствии WebGL2 показывается и отражается атрибутом',
  },
  {
    name: 'ключ timelapse.webgl.unavailable',
    pattern: /t\('timelapse\.webgl\.unavailable'\)/,
    reason: 'текст уведомления — единственный ключ таймлапса в словарях (ревизия 24.12.2026)',
  },
  {
    name: 'атрибут data-timelapse-webgl-unavailable',
    pattern: /setAttribute\('data-timelapse-webgl-unavailable', webglUnavailable \? 'true' : 'false'\)/,
    reason: 'состояние WebGL2 отражается атрибутом экрана',
  },
  {
    name: 'иконка play',
    pattern: /prefix:\s*svgIcon\('play'\)/,
    reason: 'кнопка «Старт» — иконка play фасада lib/ui (ADR 7167fbe6)',
  },
  {
    name: 'иконка stop',
    pattern: /svgIcon\(playing \? 'stop' : 'play'\)/,
    reason: 'во время воспроизведения кнопка показывает иконку stop',
  },
  {
    name: 'engine.setData',
    pattern: /engine\.setData\(/,
    reason: 'экран передаёт индекс истории в движок',
  },
  {
    name: 'engine.clear',
    pattern: /engine\?\.clear\(\)/,
    reason: 'при загрузке/ошибке холст движка очищается',
  },
];

/** Иконки play/stop фасада `lib/ui/icon.ts`. */
const ICON_SOURCE_CHECKS: readonly RequirementCheck[] = [
  {
    name: 'импорт Play',
    pattern: /import \{[\s\S]*?\bPlay\b[\s\S]*?\} from 'lucide';/,
    reason: 'иконка play импортируется из Lucide в фасаде (ADR 7167fbe6)',
  },
  {
    name: 'импорт Square',
    pattern: /import \{[\s\S]*?\bSquare\b[\s\S]*?\} from 'lucide';/,
    reason: 'иконка stop — Lucide Square в фасаде (ADR 7167fbe6)',
  },
  {
    name: 'имена IconName',
    pattern: /\|\s*'play'\s*\n\s*\|\s*'stop';/,
    reason: 'имена play/stop объявлены в IconName фасада',
  },
  {
    name: 'CHROME_ICONS play',
    pattern: /play:\s*Play,/,
    reason: 'CHROME_ICONS отображает play на Lucide Play',
  },
  {
    name: 'CHROME_ICONS stop',
    pattern: /stop:\s*Square,/,
    reason: 'CHROME_ICONS отображает stop на Lucide Square',
  },
];

/** Селектор индикаторов активности `reminder-indicators.ts`. */
const REMINDER_SELECTOR_CHECKS: readonly RequirementCheck[] = [
  {
    name: 'селектор без исключения облачков таймлапса',
    pattern: /const CLOUD_SELECTOR = '\.cloud\[data-id\], \.prop-ref-cloud\[data-id\]';/,
    reason: 'профиль timelapse удалён: исключение cloud-profile-timelapse снято (ревизия 24.12.2026, 24bd993c)',
  },
];

/** Внутренние метрики производительности таймлапса `budget.ts` (без UI-предупреждений). */
const BUDGET_CONSTANT_CHECKS: readonly RequirementCheck[] = [
  {
    name: 'TIMELAPSE_OPEN_BUDGET_MS',
    pattern: /export const TIMELAPSE_OPEN_BUDGET_MS = 2000;/,
    reason: 'внутренний ориентир открытия пересмотрен по замеру — 2000 мс (ревизия b08948d0)',
  },
  {
    name: 'TIMELAPSE_FPS_WINDOW_MS',
    pattern: /export const TIMELAPSE_FPS_WINDOW_MS = 5000;/,
    reason: 'окно avg fps — первые 5000 мс воспроизведения (b08948d0)',
  },
  {
    name: 'TIMELAPSE_MIN_FPS',
    pattern: /export const TIMELAPSE_MIN_FPS = 24;/,
    reason: 'внутренний ориентир avg fps пересмотрен по замеру — 24 кадра/с (ревизия b08948d0)',
  },
  {
    name: 'averageFps',
    pattern: /export function averageFps\(frameCount: number, elapsedMs: number\): number \| null/,
    reason: 'метрика средней частоты кадров остаётся внутренней',
  },
  {
    name: 'FpsWindow',
    pattern: /export function startFpsWindow\(nowMs: number\): FpsWindow/,
    reason: 'окно замера fps — внутренняя метрика',
  },
  {
    name: 'detectWebGL2',
    pattern: /export function detectWebGL2\(\): boolean \{/,
    reason: 'проверка WebGL2 — функция budget.ts: единственное пользовательское уведомление',
  },
];

/** CSS-правила слоёв, эллипсов-облачков и уведомления `styles/screens/timelapse.css`. */
const CSS_CHECKS: readonly RequirementCheck[] = [
  {
    name: 'корень холста',
    pattern: /\.timelapse-canvas\s*\{[^}]*position:\s*absolute;[^}]*\}/s,
    reason: 'холст движка накрывает область канвы (z-index 1)',
  },
  {
    name: 'слой облачков не ловит мышь',
    pattern: /\.timelapse-clouds\s*\{[^}]*pointer-events:\s*none;[^}]*\}/s,
    reason: 'пустой слой облачков пропускает жесты к холсту',
  },
  {
    name: 'облачко ловит клик',
    pattern: /\.timelapse-cloud\s*\{[^}]*pointer-events:\s*auto;[^}]*\}/s,
    reason: 'DOM-эллипс обязан принимать клики и драг на паузе (ревизия 24.12.2026)',
  },
  {
    name: 'эллипс-облачко',
    pattern: /\.timelapse-ellipse\s*\{[^}]*border-radius:\s*50%;[^}]*\}/s,
    reason: 'форма облачка — эллипс на любом масштабе (ревизия 7a6e7cdd)',
  },
  {
    name: 'имя над эллипсом',
    pattern: /\.timelapse-cloud-name\s*\{[^}]*bottom:\s*calc\(100% \+ 2px\);[^}]*\}/s,
    reason: 'имя мысли выводится НАД облачком (ревизия 7a6e7cdd)',
  },
  {
    name: 'подъём при наведении',
    pattern: /\.timelapse-cloud:hover\s*\{[^}]*z-index:\s*6;[^}]*\}/s,
    reason: 'при наведении облачко и его надпись всплывают наверх (ревизия 24bd993c)',
  },
  {
    name: 'подпись связи поверх полотна',
    pattern: /\.timelapse-link-label\s*\{[^}]*position:\s*absolute;[^}]*\}/s,
    reason: 'подпись типа связи — DOM-слой поверх полотна (09eba8ab)',
  },
  {
    name: 'заглушка над холстом',
    pattern: /\.timelapse-view \.canvas-empty\s*\{[^}]*z-index:\s*2;[^}]*\}/s,
    reason: 'заглушка/подсказка показывается над холстом, пока нет кадра',
  },
  {
    name: 'скрытое уведомление WebGL',
    pattern: /\.timelapse-webgl-notice\.hidden\s*\{[^}]*display:\s*none;[^}]*\}/s,
    reason: 'единственное уведомление об отсутствии WebGL2 скрывается классом hidden',
  },
];

/** Словари, в которых обязан быть ключ уведомления таймлапса. */
const BUDGET_LOCALE_FILES: readonly string[] = ['ru.ts', 'en.ts', 'zh.ts'];

/** Ключи уведомления таймлапса (ревизия 24.12.2026: единственное — WebGL2). */
const BUDGET_LOCALE_KEYS: readonly string[] = ['timelapse.webgl.unavailable'];

/** Ключи удалённых предупреждений о медленности (их не должно быть в словарях). */
const REMOVED_TIMELAPSE_LOCALE_PREFIX = 'timelapse.budget.';

// ---------------------------------------------------------------------------
// Чистые детекторы
// ---------------------------------------------------------------------------

/** Код без комментариев: запреты проверяются по коду, а не по пояснениям. */
function stripCodeComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

/** Рантайм-импорт движка cosmos (типовой `import type` не считается). */
const RUNTIME_COSMOS_IMPORT =
  /import\s+(?!type\s)[^;]*?from\s+['"]@cosmos\.gl\/graph['"]/;

/**
 * Нарушения границ модулей волны 4: единственный рантайм-импортёр cosmos и
 * создатель Graph — engine.ts; прочие модули движок напрямую не импортируют;
 * чистые модули не обращаются к DOM, движку и electron. Ветки: пустая карта
 * файлов, пустая линия чистых модулей, engine не прочитан, нет импорта cosmos,
 * нет new Graph, прямой импорт cosmos вне engine, DOM в чистом модуле,
 * движок/electron в чистом модуле, чисто.
 */
function moduleBoundaryViolations(
  files: ReadonlyMap<string, string>,
  pureModules: readonly string[],
): string[] {
  if (files.size === 0) {
    return ['линия WAVE4_MODULE_FILES пуста — границы движка не проверяются'];
  }
  if (pureModules.length === 0) {
    return ['линия PURE_MODULES пуста — чистые модули не проверяются'];
  }
  const problems: string[] = [];
  const engineRaw = files.get(ENGINE_FILE) ?? '';
  if (engineRaw === '') {
    problems.push(`${ENGINE_FILE} не прочитан`);
  } else {
    const engineCode = stripCodeComments(engineRaw);
    if (!RUNTIME_COSMOS_IMPORT.test(engineCode)) {
      problems.push(`${ENGINE_FILE} не импортирует движок @cosmos.gl/graph`);
    }
    if (!/new Graph\(/.test(engineCode)) {
      problems.push(`${ENGINE_FILE} не создаёт Graph движка cosmos`);
    }
  }
  for (const [key, text] of files) {
    if (key === ENGINE_FILE) continue;
    if (RUNTIME_COSMOS_IMPORT.test(stripCodeComments(text))) {
      problems.push(
        `${key}: движок @cosmos.gl/graph импортируется напрямую — только через engine.ts`,
      );
    }
  }
  for (const name of pureModules) {
    const raw = files.get(name) ?? '';
    if (raw === '') {
      problems.push(`${name}: модуль не прочитан`);
      continue;
    }
    const code = stripCodeComments(raw);
    if (/\b(document|window|HTMLElement)\b/.test(code)) {
      problems.push(`${name}: чистый модуль обращается к DOM (document/window/HTMLElement)`);
    }
    if (RUNTIME_COSMOS_IMPORT.test(code) || /from\s+['"]electron['"]/.test(code)) {
      problems.push(`${name}: чистый модуль ссылается на движок/electron`);
    }
  }
  return problems;
}

/**
 * Нарушения обязательных шаблонов исходника по линии `checks`: пустая линия,
 * отсутствие каждого шаблона. Сообщение — имя и причина из линии.
 */
function requirementCheckViolations(
  sourceText: string,
  checks: readonly RequirementCheck[],
  lineName: string,
): string[] {
  if (checks.length === 0) {
    return [`линия ${lineName} пуста — проверки не сокращаются до нуля`];
  }
  return checks
    .filter((check) => !check.pattern.test(sourceText))
    .map((check) => `${check.name}: ${check.reason}`);
}

/** Класс `cls` встречается строковым литералом разметки (в т.ч. в списке классов). */
function classUsedInText(text: string, cls: string): boolean {
  return new RegExp(
    `['"](?:[^'"\\n]*\\s)?${escapeRegExp(cls)}(?:\\s[^'"\\n]*)?['"]`,
  ).test(text);
}

/** Классы `.timelapse-*`, объявленные правилами CSS. */
function declaredEngineClasses(cssText: string): Set<string> {
  const declared = new Set<string>();
  for (const match of cssText.matchAll(/\.(timelapse-[a-z-]+)\b/g)) {
    const value = match[1];
    if (value !== undefined) declared.add(value);
  }
  return declared;
}

/**
 * Нарушения классов движка волны 4: каждый класс линии используется в
 * разметке движка/экрана и объявлен в CSS. Ветки: пустая линия, класс не
 * используется, класс не объявлен, чисто.
 */
function engineClassViolations(
  engineText: string,
  screenText: string,
  cssText: string,
  expected: readonly string[],
): string[] {
  if (expected.length === 0) {
    return ['линия EXPECTED_ENGINE_CLASSES пуста — классы движка не проверяются'];
  }
  const used = (cls: string): boolean =>
    classUsedInText(engineText, cls) || classUsedInText(screenText, cls);
  const declared = declaredEngineClasses(cssText);
  const problems: string[] = [];
  for (const cls of expected) {
    if (!used(cls)) problems.push(`движок/экран не использует класс ${cls}`);
    if (!declared.has(cls)) problems.push(`styles/screens/timelapse.css не объявляет класс ${cls}`);
  }
  return problems;
}

/**
 * Нарушения ключей таймлапса в словарях: пустые линии файлов/ключей,
 * нечитаемый словарь, отсутствие ключа. Ветки разведены по порядку.
 */
function localeKeyViolations(
  catalogs: ReadonlyMap<string, string>,
  files: readonly string[],
  keys: readonly string[],
): string[] {
  if (files.length === 0) {
    return ['линия BUDGET_LOCALE_FILES пуста — словари не проверяются'];
  }
  if (keys.length === 0) {
    return ['линия BUDGET_LOCALE_KEYS пуста — ключи не проверяются'];
  }
  const problems: string[] = [];
  for (const file of files) {
    const text = catalogs.get(file) ?? '';
    if (text === '') {
      problems.push(`словарь ${file} не прочитан`);
      continue;
    }
    for (const key of keys) {
      if (!text.includes(`'${key}':`)) problems.push(`locales/${file}: нет ключа '${key}'`);
    }
  }
  return problems;
}

/** Нарушения счётчика: кейс самопроверки обязан выполнить ровно одну проверку. */
function assertionCountViolations(caseName: string, before: number, after: number): string[] {
  const count = after - before;
  if (count === 1) return [];
  if (count === 0) return [`кейс самопроверки «${caseName}» не выполнил ни одной проверки`];
  return [`кейс самопроверки «${caseName}» выполнил ${count} проверок вместо одной`];
}

/**
 * Двусторонняя сверка линии имён с таблицей: пустая линия, строка линии без
 * кейса, кейс вне линии. Стороны разведены фикстурными кейсами.
 */
function caseLineViolations(
  lineName: string,
  baseline: readonly string[],
  cases: readonly { name: string }[],
): string[] {
  if (baseline.length === 0) {
    return [`линия ${lineName} пуста — перечень кейсов не сокращается до нуля`];
  }
  const names = new Set(cases.map((testCase) => testCase.name));
  return [
    ...baseline
      .filter((name) => !names.has(name))
      .map((name) => `${name}: кейс линии ${lineName} снят`),
    ...[...names]
      .filter((name) => !baseline.includes(name))
      .map((name) => `${name}: кейса нет в линии ${lineName}`),
  ];
}

interface PositiveCheck {
  name: string;
  pattern: RegExp;
  reason: string;
}

/** Нарушения позитивов-мета по переданному тексту файла сторожа. */
function positiveCheckViolations(checks: readonly PositiveCheck[], sourceText: string): string[] {
  return checks
    .filter((check) => !check.pattern.test(sourceText))
    .map((check) => `${check.name}: ${check.reason}`);
}

/** Линии включения по данным и таблица самопроверки не пусты. */
function assertNonEmptyLines(): void {
  assert.ok(WAVE4_MODULE_FILES.length > 0, 'линия WAVE4_MODULE_FILES пуста');
  assert.ok(PURE_MODULES.length > 0, 'линия PURE_MODULES пуста');
  assert.ok(EXPECTED_ENGINE_CLASSES.length > 0, 'линия EXPECTED_ENGINE_CLASSES пуста');
  assert.ok(ENGINE_WIRING_CHECKS.length > 0, 'линия ENGINE_WIRING_CHECKS пуста');
  assert.ok(SCREEN_WIRING_CHECKS.length > 0, 'линия SCREEN_WIRING_CHECKS пуста');
  assert.ok(ICON_SOURCE_CHECKS.length > 0, 'линия ICON_SOURCE_CHECKS пуста');
  assert.ok(REMINDER_SELECTOR_CHECKS.length > 0, 'линия REMINDER_SELECTOR_CHECKS пуста');
  assert.ok(BUDGET_CONSTANT_CHECKS.length > 0, 'линия BUDGET_CONSTANT_CHECKS пуста');
  assert.ok(CSS_CHECKS.length > 0, 'линия CSS_CHECKS пуста');
  assert.ok(BUDGET_LOCALE_FILES.length > 0, 'линия BUDGET_LOCALE_FILES пуста');
  assert.ok(BUDGET_LOCALE_KEYS.length > 0, 'линия BUDGET_LOCALE_KEYS пуста');
  assert.ok(SELF_CHECK_CASES.length > 0, 'таблица SELF_CHECK_CASES пуста');
  assert.ok(SELF_CHECK_BASELINE.length > 0, 'линия SELF_CHECK_BASELINE пуста');
  assert.ok(GUARD_POSITIVE_CHECKS.length > 0, 'таблица GUARD_POSITIVE_CHECKS пуста');
  assert.ok(GUARD_POSITIVE_BASELINE.length > 0, 'линия GUARD_POSITIVE_BASELINE пуста');
}

// ---------------------------------------------------------------------------
// Фикстуры и таблица самопроверки
// ---------------------------------------------------------------------------

const ENGINE_GOOD = "import { Graph } from '@cosmos.gl/graph';\nconst g = new Graph(el, {});";
const PURE_GOOD = 'export const pure = 1;';

/** Карта файлов для кейсов границ: всё чисто, если не переопределено. */
function boundaryMap(overrides: Readonly<Record<string, string>> = {}): Map<string, string> {
  const map = new Map<string, string>([
    [ENGINE_FILE, ENGINE_GOOD],
    [SCREEN_FILE, 'const screen = 1;'],
  ]);
  for (const name of PURE_MODULES) map.set(name, PURE_GOOD);
  for (const [key, value] of Object.entries(overrides)) map.set(key, value);
  return map;
}

const FIXTURE_CHECKS: readonly RequirementCheck[] = [
  { name: 'ключ', pattern: /const KEY = 'ok';/, reason: 'ключ пропал' },
];
const FIXTURE_LOCALE_CLEAN = "'timelapse.webgl.unavailable': 'x',";

/**
 * Таблица самопроверки: кейсы «должно краснить» и «должно быть чисто» на
 * каждую ветку каждого детектора, счётчик и линию имён. Один ассерт на кейс;
 * имя кейса — в линии `SELF_CHECK_BASELINE`.
 */
const SELF_CHECK_CASES: ReadonlyArray<{ name: string; run: () => void }> = [
  {
    name: 'moduleBoundaryViolations: пустая карта файлов — красный',
    run: () =>
      assert.deepEqual(moduleBoundaryViolations(new Map(), PURE_MODULES), [
        'линия WAVE4_MODULE_FILES пуста — границы движка не проверяются',
      ]),
  },
  {
    name: 'moduleBoundaryViolations: пустая линия чистых модулей — красный',
    run: () =>
      assert.deepEqual(moduleBoundaryViolations(boundaryMap(), []), [
        'линия PURE_MODULES пуста — чистые модули не проверяются',
      ]),
  },
  {
    name: 'moduleBoundaryViolations: engine не прочитан — красный',
    run: () => {
      const map = boundaryMap();
      map.delete(ENGINE_FILE);
      assert.deepEqual(moduleBoundaryViolations(map, PURE_MODULES), [
        `${ENGINE_FILE} не прочитан`,
      ]);
    },
  },
  {
    name: 'moduleBoundaryViolations: engine без импорта cosmos — красный',
    run: () =>
      assert.deepEqual(
        moduleBoundaryViolations(boundaryMap({ [ENGINE_FILE]: 'const g = new Graph(el, {});' }), PURE_MODULES),
        [`${ENGINE_FILE} не импортирует движок @cosmos.gl/graph`],
      ),
  },
  {
    name: 'moduleBoundaryViolations: engine без new Graph — красный',
    run: () =>
      assert.deepEqual(
        moduleBoundaryViolations(
          boundaryMap({ [ENGINE_FILE]: "import { Graph } from '@cosmos.gl/graph';" }),
          PURE_MODULES,
        ),
        [`${ENGINE_FILE} не создаёт Graph движка cosmos`],
      ),
  },
  {
    name: 'moduleBoundaryViolations: прямой импорт cosmos вне engine — красный',
    run: () =>
      assert.deepEqual(
        moduleBoundaryViolations(
          boundaryMap({ [SCREEN_FILE]: "import { Graph } from '@cosmos.gl/graph';" }),
          PURE_MODULES,
        ),
        [`${SCREEN_FILE}: движок @cosmos.gl/graph импортируется напрямую — только через engine.ts`],
      ),
  },
  {
    name: 'moduleBoundaryViolations: DOM в чистом модуле — красный',
    run: () =>
      assert.deepEqual(
        moduleBoundaryViolations(
          boundaryMap({ 'lib/timelapse/projection.ts': 'const d = document.body;' }),
          PURE_MODULES,
        ),
        ['lib/timelapse/projection.ts: чистый модуль обращается к DOM (document/window/HTMLElement)'],
      ),
  },
  {
    name: 'moduleBoundaryViolations: движок или electron в чистом модуле — красный',
    run: () =>
      assert.deepEqual(
        moduleBoundaryViolations(
          boundaryMap({ 'lib/timelapse/clock.ts': "import { app } from 'electron';" }),
          PURE_MODULES,
        ),
        ['lib/timelapse/clock.ts: чистый модуль ссылается на движок/electron'],
      ),
  },
  {
    name: 'moduleBoundaryViolations: чистый модуль не прочитан — красный',
    run: () => {
      const map = boundaryMap();
      map.delete('lib/timelapse/camera.ts');
      assert.deepEqual(moduleBoundaryViolations(map, PURE_MODULES), [
        'lib/timelapse/camera.ts: модуль не прочитан',
      ]);
    },
  },
  {
    name: 'moduleBoundaryViolations: границы соблюдены — чисто',
    run: () =>
      assert.deepEqual(
        moduleBoundaryViolations(
          boundaryMap({ 'lib/timelapse/layout.ts': "import type { GraphConfig } from '@cosmos.gl/graph';" }),
          PURE_MODULES,
        ),
        [],
      ),
  },
  {
    name: 'requirementCheckViolations: пустая линия — красный',
    run: () =>
      assert.deepEqual(requirementCheckViolations('const x = 1;', [], 'LINE'), [
        'линия LINE пуста — проверки не сокращаются до нуля',
      ]),
  },
  {
    name: 'requirementCheckViolations: шаблон не найден — красный',
    run: () =>
      assert.deepEqual(requirementCheckViolations('const x = 1;', FIXTURE_CHECKS, 'LINE'), [
        'ключ: ключ пропал',
      ]),
  },
  {
    name: 'requirementCheckViolations: шаблон найден — чисто',
    run: () =>
      assert.deepEqual(requirementCheckViolations("const KEY = 'ok';", FIXTURE_CHECKS, 'LINE'), []),
  },
  {
    name: 'engineClassViolations: пустая линия — красный',
    run: () =>
      assert.deepEqual(engineClassViolations("div('timelapse-canvas');", '', '.timelapse-canvas {}', []), [
        'линия EXPECTED_ENGINE_CLASSES пуста — классы движка не проверяются',
      ]),
  },
  {
    name: 'engineClassViolations: класс не используется — красный',
    run: () =>
      assert.deepEqual(
        engineClassViolations(
          "div('timelapse-canvas');",
          '',
          '.timelapse-canvas {}\n.timelapse-cloud {}',
          ['timelapse-canvas', 'timelapse-cloud'],
        ),
        ['движок/экран не использует класс timelapse-cloud'],
      ),
  },
  {
    name: 'engineClassViolations: класс не объявлен в CSS — красный',
    run: () =>
      assert.deepEqual(
        engineClassViolations("div('timelapse-canvas');", '', '', ['timelapse-canvas']),
        ['styles/screens/timelapse.css не объявляет класс timelapse-canvas'],
      ),
  },
  {
    name: 'engineClassViolations: классы согласованы — чисто',
    run: () =>
      assert.deepEqual(
        engineClassViolations(
          "div('timelapse-cloud');",
          "div('timelapse-webgl-notice hidden');",
          '.timelapse-cloud {}\n.timelapse-webgl-notice { color: red; }',
          ['timelapse-cloud', 'timelapse-webgl-notice'],
        ),
        [],
      ),
  },
  {
    name: 'localeKeyViolations: пустая линия файлов — красный',
    run: () =>
      assert.deepEqual(localeKeyViolations(new Map(), [], ['k']), [
        'линия BUDGET_LOCALE_FILES пуста — словари не проверяются',
      ]),
  },
  {
    name: 'localeKeyViolations: пустая линия ключей — красный',
    run: () =>
      assert.deepEqual(
        localeKeyViolations(new Map([['ru.ts', FIXTURE_LOCALE_CLEAN]]), ['ru.ts'], []),
        ['линия BUDGET_LOCALE_KEYS пуста — ключи не проверяются'],
      ),
  },
  {
    name: 'localeKeyViolations: словарь не прочитан — красный',
    run: () =>
      assert.deepEqual(localeKeyViolations(new Map(), ['ru.ts'], ['timelapse.webgl.unavailable']), [
        'словарь ru.ts не прочитан',
      ]),
  },
  {
    name: 'localeKeyViolations: ключа нет в словаре — красный',
    run: () =>
      assert.deepEqual(
        localeKeyViolations(
          new Map([
            ['ru.ts', FIXTURE_LOCALE_CLEAN],
            ['en.ts', "'other': 'x',"],
          ]),
          ['ru.ts', 'en.ts'],
          ['timelapse.webgl.unavailable'],
        ),
        ["locales/en.ts: нет ключа 'timelapse.webgl.unavailable'"],
      ),
  },
  {
    name: 'localeKeyViolations: ключи на месте — чисто',
    run: () =>
      assert.deepEqual(
        localeKeyViolations(
          new Map([
            ['ru.ts', FIXTURE_LOCALE_CLEAN],
            ['en.ts', FIXTURE_LOCALE_CLEAN],
          ]),
          ['ru.ts', 'en.ts'],
          ['timelapse.webgl.unavailable'],
        ),
        [],
      ),
  },
  {
    name: 'assertionCountViolations: одна проверка — чисто',
    run: () => assert.deepEqual(assertionCountViolations('проба', 0, 1), []),
  },
  {
    name: 'assertionCountViolations: нулевое число — красный',
    run: () =>
      assert.deepEqual(assertionCountViolations('проба', 0, 0), [
        'кейс самопроверки «проба» не выполнил ни одной проверки',
      ]),
  },
  {
    name: 'assertionCountViolations: две проверки — красный',
    run: () =>
      assert.deepEqual(assertionCountViolations('проба', 0, 2), [
        'кейс самопроверки «проба» выполнил 2 проверок вместо одной',
      ]),
  },
  {
    name: 'caseLineViolations: пустая линия — красный',
    run: () =>
      assert.deepEqual(caseLineViolations('проба', [], [{ name: 'кейс' }]), [
        'линия проба пуста — перечень кейсов не сокращается до нуля',
      ]),
  },
  {
    name: 'caseLineViolations: строка линии без кейса — красный',
    run: () =>
      assert.deepEqual(caseLineViolations('проба', ['снятый', 'живой'], [{ name: 'живой' }]), [
        'снятый: кейс линии проба снят',
      ]),
  },
  {
    name: 'caseLineViolations: кейс вне линии — красный',
    run: () =>
      assert.deepEqual(
        caseLineViolations('проба', ['известный'], [{ name: 'известный' }, { name: 'лишний' }]),
        ['лишний: кейса нет в линии проба'],
      ),
  },
  {
    name: 'caseLineViolations: линия согласована — чисто',
    run: () =>
      assert.deepEqual(caseLineViolations('проба', ['кейс'], [{ name: 'кейс' }]), []),
  },
  {
    name: 'positiveCheckViolations: шаблон найден — чисто',
    run: () =>
      assert.deepEqual(
        positiveCheckViolations(
          [{ name: 'позитив', pattern: /it\('x'/, reason: 'it снят' }],
          "it('x', () => {});",
        ),
        [],
      ),
  },
  {
    name: 'positiveCheckViolations: шаблон не найден — красный',
    run: () =>
      assert.deepEqual(
        positiveCheckViolations(
          [{ name: 'позитив', pattern: /it\('x'/, reason: 'it снят' }],
          '// пусто',
        ),
        ['позитив: it снят'],
      ),
  },
];

/**
 * Базовая линия имён кейсов самопроверки: снимок таблицы `SELF_CHECK_CASES`.
 * Строка сокращается только вместе с кейсом; новый кейс заводится вместе со
 * строкой линии (граница пары записана в шапке файла).
 */
const SELF_CHECK_BASELINE: readonly string[] = [
  'moduleBoundaryViolations: пустая карта файлов — красный',
  'moduleBoundaryViolations: пустая линия чистых модулей — красный',
  'moduleBoundaryViolations: engine не прочитан — красный',
  'moduleBoundaryViolations: engine без импорта cosmos — красный',
  'moduleBoundaryViolations: engine без new Graph — красный',
  'moduleBoundaryViolations: прямой импорт cosmos вне engine — красный',
  'moduleBoundaryViolations: DOM в чистом модуле — красный',
  'moduleBoundaryViolations: движок или electron в чистом модуле — красный',
  'moduleBoundaryViolations: чистый модуль не прочитан — красный',
  'moduleBoundaryViolations: границы соблюдены — чисто',
  'requirementCheckViolations: пустая линия — красный',
  'requirementCheckViolations: шаблон не найден — красный',
  'requirementCheckViolations: шаблон найден — чисто',
  'engineClassViolations: пустая линия — красный',
  'engineClassViolations: класс не используется — красный',
  'engineClassViolations: класс не объявлен в CSS — красный',
  'engineClassViolations: классы согласованы — чисто',
  'localeKeyViolations: пустая линия файлов — красный',
  'localeKeyViolations: пустая линия ключей — красный',
  'localeKeyViolations: словарь не прочитан — красный',
  'localeKeyViolations: ключа нет в словаре — красный',
  'localeKeyViolations: ключи на месте — чисто',
  'assertionCountViolations: одна проверка — чисто',
  'assertionCountViolations: нулевое число — красный',
  'assertionCountViolations: две проверки — красный',
  'caseLineViolations: пустая линия — красный',
  'caseLineViolations: строка линии без кейса — красный',
  'caseLineViolations: кейс вне линии — красный',
  'caseLineViolations: линия согласована — чисто',
  'positiveCheckViolations: шаблон найден — чисто',
  'positiveCheckViolations: шаблон не найден — красный',
];

/**
 * Позитивы-мета сторожа: их исполнение в самом файле ловится шаблоном по
 * тексту `SELF_FILE`. Снятие счётчика, проверок в цикле самопроверки,
 * любого логического `it` или якорной сверки краснит прогон.
 */
const GUARD_POSITIVE_CHECKS: readonly PositiveCheck[] = [
  {
    name: 'счётчик проверок: объявлен',
    pattern: /let selfCheckAssertions\s*=\s*0;/,
    reason: 'счётчик проверок снят',
  },
  {
    name: 'счётчик проверок: Proxy считает вызовы',
    pattern: /const assert: typeof nodeAssert = new Proxy\(nodeAssert,\s*\{/,
    reason: 'Proxy-счётчик проверок заменён обычным assert',
  },
  {
    name: 'счётчик проверок: инкремент на каждом вызове',
    pattern: /selfCheckAssertions \+= 1;/,
    reason: 'счётчик проверок не увеличивается',
  },
  {
    name: 'проверка счётчика: before до run в цикле',
    pattern:
      /for \(const probe of SELF_CHECK_CASES\) \{\s*const before = selfCheckAssertions;\s*try \{\s*probe\.run\(\);/,
    reason: 'снимок счётчика до run() в цикле самопроверки снят',
  },
  {
    name: 'проверка счётчика: вызов и проверка в цикле',
    pattern:
      /const assertionViolations = assertionCountViolations\(\s*probe\.name,\s*before,\s*selfCheckAssertions,?\s*\);\s*assert\.deepEqual\(assertionViolations, \[\], assertionViolations\.join\('\\n'\)\);/,
    reason: 'проверка числа проверок в цикле самопроверки снята или изменена',
  },
  {
    name: 'самопроверка: ошибка кейса не глотается',
    pattern: /catch \(error\) \{\s*assert\.fail\(/,
    reason: 'ошибка кейса самопроверки не превращается в красный через assert.fail',
  },
  {
    name: 'линии включения: assertNonEmptyLines проверяет все линии',
    pattern:
      /function assertNonEmptyLines\(\): void \{[\s\S]*?WAVE4_MODULE_FILES\.length > 0[\s\S]*?PURE_MODULES\.length > 0[\s\S]*?EXPECTED_ENGINE_CLASSES\.length > 0[\s\S]*?ENGINE_WIRING_CHECKS\.length > 0[\s\S]*?SCREEN_WIRING_CHECKS\.length > 0[\s\S]*?ICON_SOURCE_CHECKS\.length > 0[\s\S]*?REMINDER_SELECTOR_CHECKS\.length > 0[\s\S]*?BUDGET_CONSTANT_CHECKS\.length > 0[\s\S]*?CSS_CHECKS\.length > 0[\s\S]*?BUDGET_LOCALE_FILES\.length > 0[\s\S]*?BUDGET_LOCALE_KEYS\.length > 0[\s\S]*?SELF_CHECK_CASES\.length > 0[\s\S]*?SELF_CHECK_BASELINE\.length > 0[\s\S]*?GUARD_POSITIVE_CHECKS\.length > 0[\s\S]*?GUARD_POSITIVE_BASELINE\.length > 0/,
    reason: 'проверка непустоты линий включения ослаблена или снята',
  },
  {
    name: 'позитивы сторожа: it удерживается',
    pattern:
      /it\(\s*'позитивы сторожа: проверки реально исполняются в файле',\s*\(\)\s*=>\s*\{[\s\S]*?positiveCheckViolations\(GUARD_POSITIVE_CHECKS, fs\.readFileSync\(SELF_FILE, 'utf8'\)\)/,
    reason: 'it проверки позитивов-мета снят или его вызовы изменены',
  },
  {
    name: 'позитивы сторожа: якорь в первом it на месте',
    pattern:
      /it\(\s*'линии включения по данным и самопроверка не пусты',\s*\(\)\s*=>\s*\{[\s\S]*?positiveCheckViolations\(GUARD_POSITIVE_CHECKS, fs\.readFileSync\(SELF_FILE, 'utf8'\)\)[\s\S]*?assertNonEmptyLines\(\);/,
    reason: 'первый it с якорной сверкой позитивов-мета снят или изменён',
  },
  {
    name: 'якорь: границы модулей волны 4',
    pattern:
      /it\(\s*'модули волны 4 соблюдают границы движка и чистоту',\s*\(\)\s*=>\s*\{[\s\S]*?moduleBoundaryViolations\(/,
    reason: 'it проверки границ модулей снят или его вызовы изменены',
  },
  {
    name: 'якорь: связи движка и экрана',
    pattern:
      /it\(\s*'движок cosmos\.gl и экран связаны с проекцией, часами, камерой, живым режимом и кликами',\s*\(\)\s*=>\s*\{[\s\S]*?ENGINE_WIRING_CHECKS[\s\S]*?SCREEN_WIRING_CHECKS/,
    reason: 'it проверки связей движка и экрана снят или его вызовы изменены',
  },
  {
    name: 'якорь: иконки, уведомление WebGL и стили',
    pattern:
      /it\(\s*'иконки play\/stop, уведомление WebGL2, метрики и стили на месте',\s*\(\)\s*=>\s*\{[\s\S]*?ICON_SOURCE_CHECKS[\s\S]*?BUDGET_CONSTANT_CHECKS[\s\S]*?engineClassViolations\(/,
    reason: 'it проверки иконок, уведомления WebGL2, метрик и стилей снят или его вызовы изменены',
  },
  {
    name: 'якорь: ключи словарей таймлапса',
    pattern:
      /it\(\s*'ключ уведомления WebGL2 есть во всех трёх словарях, ключей бюджета нет',\s*\(\)\s*=>\s*\{[\s\S]*?localeKeyViolations\(/,
    reason: 'it проверки ключей словарей таймлапса снят или его вызовы изменены',
  },
  {
    name: 'якорь: самопроверка логики сторожа исполняется',
    pattern:
      /it\(\s*'самопроверка логики сторожа',\s*\(\)\s*=>\s*\{[\s\S]*?for \(const probe of SELF_CHECK_CASES\)[\s\S]*?assertionCountViolations\([\s\S]*?assert\.deepEqual\(assertionViolations, \[\], assertionViolations\.join\('\\n'\)\);/,
    reason: 'it самопроверки логики сторожа снят или его цикл/ассерты изменены',
  },
  {
    name: 'якорь: линия имён кейсов самопроверки удерживается',
    pattern:
      /it\(\s*'линия имён кейсов самопроверки совпадает с таблицей \(двусторонняя\)',\s*\(\)\s*=>\s*\{[\s\S]*?caseLineViolations\('SELF_CHECK_BASELINE', SELF_CHECK_BASELINE, SELF_CHECK_CASES\)/,
    reason: 'it двусторонней сверки линии имён кейсов снят или его ассерты изменены',
  },
];

const GUARD_POSITIVE_BASELINE: readonly string[] = [
  'счётчик проверок: объявлен',
  'счётчик проверок: Proxy считает вызовы',
  'счётчик проверок: инкремент на каждом вызове',
  'проверка счётчика: before до run в цикле',
  'проверка счётчика: вызов и проверка в цикле',
  'самопроверка: ошибка кейса не глотается',
  'линии включения: assertNonEmptyLines проверяет все линии',
  'позитивы сторожа: it удерживается',
  'позитивы сторожа: якорь в первом it на месте',
  'якорь: границы модулей волны 4',
  'якорь: связи движка и экрана',
  'якорь: иконки, уведомление WebGL и стили',
  'якорь: ключи словарей таймлапса',
  'якорь: самопроверка логики сторожа исполняется',
  'якорь: линия имён кейсов самопроверки удерживается',
];

describe('guard: движок таймлапса (ff013396, волна 4 ТП aa432b2b)', () => {
  it('линии включения по данным и самопроверка не пусты', () => {
    assert.equal(
      path.resolve(SELF_FILE),
      path.resolve(fileURLToPath(import.meta.url)),
      'SELF_FILE указывает не на сам файл сторожа',
    );
    assert.deepEqual(
      caseLineViolations('GUARD_POSITIVE_BASELINE', GUARD_POSITIVE_BASELINE, GUARD_POSITIVE_CHECKS),
      [],
      'якорь: линия позитивов сторожа разошлась с таблицей',
    );
    assert.deepEqual(
      positiveCheckViolations(GUARD_POSITIVE_CHECKS, fs.readFileSync(SELF_FILE, 'utf8')),
      [],
      'якорь: позитив сторожа не исполняется в его файле',
    );
    assertNonEmptyLines();
  });

  it('модули волны 4 соблюдают границы движка и чистоту', () => {
    const files = new Map<string, string>();
    for (const rel of WAVE4_MODULE_FILES) {
      const direct = directRead(rel);
      assert.equal(source(rel), direct, `общее чтение ${rel} разошлось с прямым`);
      files.set(rel, direct);
    }
    assert.deepEqual(moduleBoundaryViolations(files, PURE_MODULES), []);
    const pkg = JSON.parse(fs.readFileSync(path.join(CLIENT_ROOT, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
    };
    assert.equal(
      pkg.dependencies?.['@cosmos.gl/graph'],
      '3.6.2',
      'версия движка @cosmos.gl/graph обязана быть закреплена точно 3.6.2 (ADR 7167fbe6)',
    );
  });

  it('движок cosmos.gl и экран связаны с проекцией, часами, камерой, живым режимом и кликами', () => {
    const engine = directRead('lib/timelapse/engine.ts');
    const screen = directRead('screens/timelapse/timelapse.ts');
    assert.equal(source('lib/timelapse/engine.ts'), engine, 'общее чтение engine.ts разошлось с прямым');
    assert.equal(source('screens/timelapse/timelapse.ts'), screen, 'общее чтение timelapse.ts разошлось с прямым');
    assert.deepEqual(
      requirementCheckViolations(engine, ENGINE_WIRING_CHECKS, 'ENGINE_WIRING_CHECKS'),
      [],
    );
    assert.deepEqual(
      requirementCheckViolations(screen, SCREEN_WIRING_CHECKS, 'SCREEN_WIRING_CHECKS'),
      [],
    );
  });

  it('иконки play/stop, уведомление WebGL2, метрики и стили на месте', () => {
    const reminder = directRead('lib/reminder-indicators.ts');
    const icon = directRead('lib/ui/icon.ts');
    const budget = directRead('lib/timelapse/budget.ts');
    const css = directRead('styles/screens/timelapse.css');
    const engine = directRead('lib/timelapse/engine.ts');
    const screen = directRead('screens/timelapse/timelapse.ts');
    assert.equal(source('lib/reminder-indicators.ts'), reminder, 'общее чтение reminder-indicators.ts разошлось с прямым');
    assert.equal(source('lib/ui/icon.ts'), icon, 'общее чтение icon.ts разошлось с прямым');
    assert.equal(source('lib/timelapse/budget.ts'), budget, 'общее чтение budget.ts разошлось с прямым');
    assert.equal(source('styles/screens/timelapse.css'), css, 'общее чтение timelapse.css разошлось с прямым');
    assert.deepEqual(
      requirementCheckViolations(reminder, REMINDER_SELECTOR_CHECKS, 'REMINDER_SELECTOR_CHECKS'),
      [],
    );
    assert.deepEqual(requirementCheckViolations(icon, ICON_SOURCE_CHECKS, 'ICON_SOURCE_CHECKS'), []);
    assert.deepEqual(
      requirementCheckViolations(budget, BUDGET_CONSTANT_CHECKS, 'BUDGET_CONSTANT_CHECKS'),
      [],
    );
    assert.deepEqual(requirementCheckViolations(css, CSS_CHECKS, 'CSS_CHECKS'), []);
    assert.deepEqual(
      engineClassViolations(engine, screen, css, EXPECTED_ENGINE_CLASSES),
      [],
    );
    // Предупреждений о медленности в UI нет (ревизия 97be1611, b08948d0 — ошибка 24bd993c).
    assert.ok(
      !engine.includes("'timelapse'") && !engine.includes('timelapse.budget.'),
      'в движке не должно остаться профиля timelapse и ключей бюджета',
    );
    assert.ok(
      !screen.includes('timelapse.budget.') && !screen.includes('data-timelapse-budget-warning'),
      'экран не должен показывать предупреждение о медленности',
    );
  });

  it('ключ уведомления WebGL2 есть во всех трёх словарях, ключей бюджета нет', () => {
    const catalogs = new Map<string, string>();
    for (const file of BUDGET_LOCALE_FILES) {
      catalogs.set(file, directRead(`lib/locales/${file}`));
    }
    assert.deepEqual(
      localeKeyViolations(catalogs, BUDGET_LOCALE_FILES, BUDGET_LOCALE_KEYS),
      [],
    );
    for (const file of BUDGET_LOCALE_FILES) {
      assert.ok(
        !(catalogs.get(file) ?? '').includes(REMOVED_TIMELAPSE_LOCALE_PREFIX),
        `locales/${file}: ключи предупреждений о медленности удалены (ревизия 24.12.2026)`,
      );
    }
  });

  it('самопроверка логики сторожа', () => {
    for (const probe of SELF_CHECK_CASES) {
      const before = selfCheckAssertions;
      try {
        probe.run();
      } catch (error) {
        assert.fail(`кейс самопроверки «${probe.name}»: ${(error as Error).message}`);
      }
      const assertionViolations = assertionCountViolations(
        probe.name,
        before,
        selfCheckAssertions,
      );
      assert.deepEqual(assertionViolations, [], assertionViolations.join('\n'));
    }
  });

  it('линия имён кейсов самопроверки совпадает с таблицей (двусторонняя)', () => {
    assert.equal(
      SELF_CHECK_BASELINE.length,
      SELF_CHECK_CASES.length,
      'линия SELF_CHECK_BASELINE покрывает таблицу кейсов один к одному',
    );
    const found = caseLineViolations('SELF_CHECK_BASELINE', SELF_CHECK_BASELINE, SELF_CHECK_CASES);
    assert.deepEqual(found, [], `линия кейсов самопроверки нарушена:\n${found.join('\n')}`);
  });

  it('позитивы сторожа: проверки реально исполняются в файле', () => {
    assert.equal(
      path.resolve(SELF_FILE),
      path.resolve(fileURLToPath(import.meta.url)),
      'SELF_FILE указывает не на сам файл сторожа',
    );
    assert.deepEqual(
      caseLineViolations('GUARD_POSITIVE_BASELINE', GUARD_POSITIVE_BASELINE, GUARD_POSITIVE_CHECKS),
      [],
      'линия позитивов сторожа разошлась с таблицей',
    );
    assert.deepEqual(
      positiveCheckViolations(GUARD_POSITIVE_CHECKS, fs.readFileSync(SELF_FILE, 'utf8')),
      [],
      'позитив сторожа не исполняется в его файле',
    );
  });
});

/* self-source-anchors:start */
/**
 * Якорь самопроверки: полный текст каждого верхнеуровневого `it(...)` удержан
 * `SELF_SOURCE_ANCHORS`, остальной код — хешем скелета `SELF_SOURCE_SKELETON_HASH`
 * (пересчёт — `npm run guard:anchors -- <путь файла>`, свежесть —
 * `guard-anchors-fresh.test.ts`, два взаимных якорных `it` — `selfSourceAnchorSuite`).
 */
const SELF_SOURCE_SKELETON_HASH = 'e8f49afe3f76e922';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'линии включения по данным и самопроверка не пусты', hash: 'ac167cd371a99d2b' },
  { name: 'модули волны 4 соблюдают границы движка и чистоту', hash: '9fd112053784505d' },
  { name: 'движок cosmos.gl и экран связаны с проекцией, часами, камерой, живым режимом и кликами', hash: '8075ea781e06755c' },
  { name: 'иконки play/stop, уведомление WebGL2, метрики и стили на месте', hash: 'd9508f6c3c3192e4' },
  { name: 'ключ уведомления WebGL2 есть во всех трёх словарях, ключей бюджета нет', hash: 'dab5cd87a42173b5' },
  { name: 'самопроверка логики сторожа', hash: '291cbbfa1b97f813' },
  { name: 'линия имён кейсов самопроверки совпадает с таблицей (двусторонняя)', hash: 'e2bd1ca42f46e233' },
  { name: 'позитивы сторожа: проверки реально исполняются в файле', hash: '50e1cfe0c5dcb594' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(
  import.meta.url,
  'guard-timelapse-engine.test.ts',
  SELF_SOURCE_SKELETON_HASH,
  SELF_SOURCE_ANCHORS,
);
