/**
 * Сторож движка таймлапса (волна 4 ТП aa432b2b, задача ff013396; требования
 * 44c469cc, ADR 7167fbe6, 7a6e7cdd, 09eba8ab, 097be1611/b08948d0,
 * 60dba1e2, 094c58ee, e66de4d9; ревизия 24.12.2026, приёмка заказчика,
 * ошибка 24bd993c, этап 1 — движок force-graph 1.52.1: облачка-силуэты в
 * canvas (мини ↔ обычные по зуму), линии из свойств связи, драг-физика
 * d3-force, плавный зум штатным API, без DOM-слоя эллипсов и без
 * re-dispatch WheelEvent; предупреждений о медленности нет, единственное
 * уведомление — движок не удалось запустить (движок force-graph работает на
 * Canvas 2D, WebGL2 не нужен); ревизия 4, 24.12.2026 — кегль 12 и иконка 18
 * детального облачка фиксированы в экранных px (`cloudFillMetrics`), текст
 * переносится по ширине/высоте облачка (`wrapTitleLines`), отсечка внеэкранных
 * на драге отключена (волна 25, 28.12.2026, ошибка 56637a57 отменила
 * фиксированные метрики: наполнение облачка пропорционально облачку —
 * `cloudFillMetrics` с зоной иконки ¼, иконкой 0.4h и кеглем 12..64 по
 * влезанию; толщина линии ограничена половиной меньшего облачка на концах —
 * `linkScreenWidthPx`); ревизия 5, 24.12.2026 — вес = размер виден по ширине и
 * высоте (`cloudSize` 40 + floor(степень/5)·20, кап 220, высота 0.5), драг —
 * штатная волновая симуляция d3-force без lerp-вмешательства
 * (`applyDragBoost(node)` только пружины связей перетаскиваемой мысли ×2 и
 * `velocityDecay`, плюс разблокировка `d3AlphaMin(0)` на драге; без
 * `d3ReheatSimulation` и усиления заряда; `applyDragFollow`/`cloudDragFollow*`
 * удалены); ревизия 6 — подсветка периода цветом `--frame-selected` (не
 * `--frame-open`), рамка толще на детальном масштабе, подсвеченные мысли и
 * текущая мысль рисуются поверх всех (`afterRender`), текущая мысль — как на
 * карте (`--frame-open` + контрастный кант), живые правки редактора видны
 * сразу (`refreshThoughts`, `liveSnapshot`, пересборка только связей);
 * ревизия 7, 25.12.2026 (вариант A, изолированные мысли): заряд degree 0 → 0,
 * отдельная сила `d3Force('isolated')` — слабый центроид и collide только
 * одиночек, физика связного графа и драг-волна прежние; ревизия 8, 26.12.2026
 * (плавное воспроизведение, ошибка 24bd993c): силы d3-force зарегистрированы
 * через обёртку дозирования alpha (`wrapForceAlpha`, `forceAlphaScale` —
 * на паузе 1, при воспроизведении с неизменными мыслями `PLAYBACK_SOFT_ALPHA`
 * через `playbackReheatScale`, весь новый кадр — полный alpha=1, после
 * остановки — плавный возврат `playbackSettleScale`),
 * камера вписывает сеть при изменении состава кадра и однократным дотом без
 * перезапуска поверх идущего (`fitDotRequest`/`fitDotDue`, `FitDotState` в
 * `camera.ts`, периодический `fitNetwork` и `PLAYBACK_FIT_INTERVAL_MS` удалены;
 *   цель отложенного дота снимается в момент события — `pendingFitView`),
 * новая мысль при воспроизведении наследует скорость видимых соседей
 * (`cloudSpawnVelocity`), без `fitNetwork(playing ? FIT_DOT_MS : 0)`.
 * Ревизия 9 (волна 16, 26.12.2026, задача ff013396, арбитраж 24.12/26.12):
 * имена мини-облачков — по экранной ширине облачка против настроек
 * «Минимальный размер мысли для отображения текста» (8–112 px) и
 * «Максимальная ширина подписи мысли» (48–400 px); раскладка без перекрытий —
 * чистая `layoutCloudNames` (`lib/timelapse/layout.ts`), один расчёт на кадр до
 * обхода узлов (`onRenderFramePre` → `nameLayoutLastFrame`), общая для экрана,
 * экспорта (`buildExportClouds`) и `probe()` (`nameShown`/`namePlacement`/
 * `nameSuppressReason`, `namesDrawn`, настройки); «всегда с именем» —
 * наведение, открытая мысль и активный отбор; пороги 1000/2000/10 удалены.
 *
 * Правила (каждое — извлечённый чистый детектор, реальные источники читаются
 * напрямую):
 *  1. Границы модулей волны 4: `lib/timelapse/engine.ts` — единственный
 *     рантайм-импортёр `force-graph` (лениво, динамическим импортом внутри
 *     `loadForceGraph`) и создатель `ForceGraph`; экран и прочие модули движок
 *     напрямую не импортируют; чистые алгоритмические модули (`projection`,
 *     `clock`, `camera`, `palette`, `layout`, `live`) не обращаются к DOM
 *     (`document`/`window`/`HTMLElement`), движку и `electron`. Типовой импорт
 *     (`import type`) разрешён.
 *  2. Версия движка закреплена точно: `force-graph` = `1.52.1` в
 *     `client/package.json` (ADR 7167fbe6, ревизия 24.12.2026); космос
 *     `@cosmos.gl/graph` из зависимостей убран.
 *  3. Адаптер движка (`ENGINE_WIRING_CHECKS`): canvas-рендер облачков и линий
 *     (`nodeCanvasObject`, `nodeCanvasObjectMode` → `'replace'`,
 *     `nodePointerAreaPaint` как canvas-хит-тест, `linkColor`/`linkWidth`/
 *     `linkLineDash`/`linkCurvature`), вес = размер и детализация по зуму
 *     (`cloudSize`, `cloudDetailFactor`, `cloudCornerRadius`), стили
 *     облачка фабрики (`resolveCloudStyle`, `adaptThoughtColors`,
 *     `contrastText`, `resolveThoughtIcon`) и линий карты
 *     (`resolveLinkTypeVisual`), физика d3-force (`d3Force('link')` →
 *     `cloudLinkDistance`/`cloudSpringStrength`; `d3Force('charge')` →
 *     `cloudChargeStrength`; перегрев `d3ReheatSimulation` смены данных —
 *     мягкий при воспроизведении (`PLAYBACK_SOFT_ALPHA` через `wrapForceAlpha`),
 *     полный на паузе; спавн наследует скорость соседей `cloudSpawnVelocity`),
 *     наполнение детального облачка по метрикам `fillMetricsFor` /
 *     `cloudFillMetrics` (волна 25: зона иконки ¼, иконка 0.4h, кегль 12..64
 *     по влезанию) и экранная толщина связи с капом по меньшему облачку
 *     (`linkScreenWidthPx`), волновая физика драга
 *     (`applyDragBoost(node)` — пружины связей перетаскиваемой мысли ×2 и
 *     `velocityDecay`, разблокировка `d3AlphaMin(0)`, без `d3ReheatSimulation`,
 *     усиления заряда и lerp-вмешательства),
 *     отсечка внеэкранных отключена на драге (`isNodeOnScreen`), встроенный драг
 *     force-graph и жесты только на паузе (`enableNodeDrag`,
 *     `enableZoomInteraction`, `enablePanInteraction`,
 *     `enablePointerInteraction` = `!playing`), камера по bbox видимых
 *     (`visibleBounds`, `fitViewFor`, `centerAt` + `zoom`, однократный плавный
 *     дот `fitDotRequest(fitDot, nowMs(), playing, FIT_DOT_MS)` и отложенный
 *     `fitDotDue(fitDot, now)`), часы воспроизведения
 *     (`createPlaybackClock`/`advancePlaybackClock`), камера
 *     (`cameraActionFor`), доступность (`onWebglUnavailable`), снимок для
 *     экспорта (`graph2ScreenCoords`, `buildExportClouds`, `readCanvasDotColor`)
 *     и освобождение (`graph?._destructor()`), раскладка имён мини-облачков
 *     (`layoutCloudNames` в `onRenderFramePre` и `buildExportClouds`,
 *     `measureCloudName` с кэшем по `maxNameWidthPx`, гейт `detail < 0.99`,
 *     поля `probe()`, настройки в `setData`). Ручной re-dispatch `WheelEvent`
 *     и DOM-слой эллипсов/имён запрещены (ревизия 24.12.2026).
 *  4. Экран (`SCREEN_WIRING_CHECKS`): сборка движка (`createTimelapseEngine`),
 *     проекция и живые события (`buildTimelapseIndex`,
 *     `applyTimelapseLiveEvent`, `onRoutedRealtimeEvent`), клик в дневник
 *     (`diaryActiveInPeriod`, `openRecordInEditor`, `openThoughtInEditor`),
 *     контекстные меню (`showOutOfCanvasThoughtMenu`, `showLinkContextMenu`),
 *     поиск-камера (`engine?.focusThought`), перемотка (`strip.setSkipping`),
 *     драйвер (`setTimelapsePlaybackDriver`), атрибут движка
 *     `data-timelapse-engine='force-graph'`, единственное уведомление
 *     «не удалось запустить движок» (`onWebglUnavailable`, `setWebglUnavailable`,
 *     `timelapse.engine.unavailable`), кнопка «Вписать сеть»
 *     (`svgIcon('maximize')`, `engine?.fitNetwork()`,
 *     `timelapse.action.fitNetwork`), текущая мысль на схеме
 *     (`setCurrentThought(currentThoughtId())`), живое отражение визуала
 *     (`visualThoughtIds` → `refreshThoughts`) и обычное открытие мысли без
 *     записи дня (`else openThoughtInEditor(thoughtId);`).
 *  5. Профиль облачка `timelapse` из фабрики ушёл (ревизия 24.12.2026):
 *     `CloudProfile` — четыре профиля; `reminder-indicators.ts` снова видит
 *     все облачка фабрики (`CLOUD_SELECTOR` без `:not`-исключения).
 *  6. Иконки фасада `lib/ui/icon.ts` (кнопки таймлапса, ревизия 6): импорт
 *     Lucide `Play`, `Square`, `SkipBack`, `SkipForward`, `Video`, `Maximize`,
 *     имена в `IconName`, записи `CHROME_ICONS`.
 *  7. Метрики производительности (`budget.ts`): ориентиры
 *     `TIMELAPSE_OPEN_BUDGET_MS = 2000`, `TIMELAPSE_FPS_WINDOW_MS = 5000`,
 *     `TIMELAPSE_MIN_FPS = 24` (ревизия 24.12.2026), `detectWebGL2`
 *     (совместимая проверка среды; движку Canvas 2D не требуется); функции
 *     решения о предупреждении (`overBudgetReason`) нет — предупреждений
 *     пользователю о медленности нет.
 *  8. Классы волны 4 (`EXPECTED_ENGINE_CLASSES`) используются движком/экраном
 *     и объявлены в `styles/screens/timelapse.css`; CSS-правила слоёв
 *     (канва, полотно canvas, подпись связи, заглушка, уведомление о
 *     недоступности движка) закреплены `CSS_CHECKS`; правил
 *     DOM-эллипсов/имён/слоя облачков в CSS нет (ревизия 24.12.2026).
 *  9. Ключ `timelapse.engine.unavailable` есть во всех трёх словарях (`ru`,
 *     `en`, `zh`), ключей `timelapse.budget.*` нет (ревизия 24.12.2026).
 * 10. Волна 18 (ошибка 37f1b0c7): стрелки направлений связей зависят от
 *     масштаба — чистая `linkArrowAlpha` (`LINK_ARROW_CHECKS` в `layout.ts`:
 *     минимум `cloudDetailFactor` концов, пороги 48/112 px облачка) и её
 *     проводка (`linkArrowWiringViolations`: `arrowAlphaFor` по ширинам
 *     концов, альфа в обычном пути и подсветке `--warn`, гейт нулевой альфы,
 *     `globalAlpha`, счётчик `arrowsDrawnLastFrame`, поле `probe.arrowsDrawn`,
 *     сброс кадра, прежние размеры 10 px, экспорт кладёт канвас движка как
 *     есть и не рисует стрелки отдельно).
 * 11. Волна 25 (ошибка 56637a57): наполнение облачка пропорционально облачку
 *     и толщина связи с капом — чистая `cloudFillMetrics` (`CLOUD_FILL_CHECKS`
 *     в `layout.ts`: зона иконки ¼, иконка 0.4h, паддинги от высоты, кегль
 *     12..64 шаг 2 по влезанию полного текста, `truncated`, старые
 *     фиксированные константы удалены) и `linkScreenWidthPx`
 *     (`LINK_WIDTH_CHECKS`: кап половиной меньшей высоты концов, пол 1 px,
 *     нечисловые/≤0 высоты отключают кап), проводка движка
 *     (`ENGINE_WIRING_CHECKS`: `fillMetricsFor` с кэшем на узле (формула ключа
 *     `title|round(w)|round(h)|weight|italic`) и общим `measureTextCache`
 *     (формула ключа `fontSpec|text`), fallback-контекст замера, сброс
 *     `fillKey/fill` в `applyNodeDetails`/`refreshTheme`, иконка левой зоны,
 *     строки из метрик, `updateHoverIcon`/`buildExportClouds`/`probe` на тех же
 *     метриках, `probe.links[]` с `widthPx`/`baseWidthPx`/`capPx`,
 *     `linkWidthPxAt`/`linkScreenWidthFor`, сброс кэшей в
 *     `refreshTheme`/`handleResize`/`clear`); `wrapTitleLines` из `drawCloudFill`
 *     ушёл.
 * 12. Волна 31 (ошибка 132656d4): стрелки и обрезка линии упираются в контур
 *     пилюли облачка, а не в невидимый прямоугольник — чистая
 *     `linkEndpointClearance` (`LINK_ENDPOINT_CHECKS` в `layout.ts`: точка —
 *     радиус; скруглённый контур `cornerRadius` — прямой участок стороны или
 *     дуга скругления; `cornerRadius = 0` — прямоугольник) и проводка движка
 *     (`ENGINE_WIRING_CHECKS`: `linkEndpointShape` с
 *     `cornerRadius: cloudCornerRadius(node.cloudHeight)`, `arrowHeadGeometry`
 *     и `paintHighlightLine` на `linkEndpointClearance`); мутация «вернуть
 *     прямоугольную отсечку» краснит записи и кейсы волны 31.
 *
 * **Самопроверка (стандарт f36a5207, раздел «Самопроверка сторожа»).** Логика
 * сторожа — извлечённые чистые функции (`moduleBoundaryViolations`,
 * `requirementCheckViolations`, `engineClassViolations`,
 * `localeKeyViolations`, `assertionCountViolations`, `caseLineViolations`,
 * `positiveCheckViolations`, `cloudNameWiringViolations`,
 * `linkArrowWiringViolations`). Таблица `SELF_CHECK_CASES` содержит кейсы
 * «должно краснить» и «должно быть чисто» на каждую ветку каждой функции — по
 * одному ассерту на кейс; кейсы и линия имён `SELF_CHECK_BASELINE` сверяются
 * двусторонне (`caseLineViolations`), три стороны сверки разведены по
 * отдельным кейсам. `assert` обёрнут Proxy-счётчиком `selfCheckAssertions`, и
 * на каждый кейс требуется ровно одна проверка (`assertionCountViolations`,
 * фикстурные якоря «нулевое число — красный» и «две проверки — красный»).
 * У каждой линии включения по данным (`WAVE4_MODULE_FILES`, `PURE_MODULES`,
 * `EXPECTED_ENGINE_CLASSES`, `ENGINE_WIRING_CHECKS`, `SCREEN_WIRING_CHECKS`,
 * `ICON_SOURCE_CHECKS`, `REMINDER_SELECTOR_CHECKS`,
 * `BUDGET_CONSTANT_CHECKS`, `CSS_CHECKS`, `HIDE_INACTIVE_CHECKS`,
 * `CLOUD_NAME_LAYOUT_CHECKS`, `LINK_ARROW_CHECKS`, `CLOUD_FILL_CHECKS`,
 * `LINK_WIDTH_CHECKS`, `BUDGET_LOCALE_FILES`,
 * `BUDGET_LOCALE_KEYS`, `SELF_CHECK_CASES`, `SELF_CHECK_BASELINE`,
 * `GUARD_POSITIVE_CHECKS`, `GUARD_POSITIVE_BASELINE`) есть кейс «линия пуста —
 * красный» или проверка непустоты; `assertNonEmptyLines` проверяет непустоту
 * всех линий отдельно. У записей `HIDE_INACTIVE_CHECKS`,
 * `CLOUD_NAME_LAYOUT_CHECKS`, `LINK_ARROW_CHECKS`, `CLOUD_FILL_CHECKS` и
 * `LINK_WIDTH_CHECKS` — адресные кейсы
 * самопроверки на каждую запись
 * (пропажа конструкции в фикстуре красит кейс записи). Позитивы-мета `GUARD_POSITIVE_CHECKS` (таблица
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
  'timelapse-graph',
  'timelapse-hover-anchor-icon',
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

/**
 * Запись `ENGINE_WIRING_CHECKS` о ведении камеры за демо-пачкой (волна 12):
 * имя и причина — общие для записи и кейса самопроверки, чтобы пропажа записи
 * или ослабление шаблона краснили кейс. Шаблон якорит начало тела
 * `followDemoCamera` (после `{` сразу стражи `graph/ready/frame/playing` и
 * `hasActiveDemo`) и его хвост (`fitNetwork(0, nextView); }`): ранний `return;`
 * в начале функции шаблон не проходит.
 */
const FOLLOW_DEMO_CAMERA_NAME =
  'камера: ведение за демо-пачкой отменяет идущий дот (волна 12, ff013396)';
const FOLLOW_DEMO_CAMERA_REASON =
  'камера на каждом кадре активной демо-пачки примеряет bbox, отменяет идущий дот и сразу применяет целевой вид (отдаление сразу, приближение плавно на показе) (волна 12, ff013396)';
const FOLLOW_DEMO_CAMERA_PATTERN =
  /function followDemoCamera\(dtMs = 0\): void \{\s*if \(graph === null \|\| !ready \|\| frame === null \|\| !playing\) return;\s*if \(!hasActiveDemo\(\)\) return;[\s\S]*?if \(fitAnim !== null \|\| fitDot\.untilMs > nowMs\(\) \|\| fitDot\.pending\) \{[\s\S]*?fitAnim = null;[\s\S]*?fitDot = IDLE_FIT_DOT;[\s\S]*?pendingFitView = null;[\s\S]*?\}[\s\S]*?const target = computeFitView\(\);[\s\S]*?if \(target === null\) return;[\s\S]*?const nextZoom = fitTrackZoom\(zoom, target\.zoom,[\s\S]*?const nextView: FitView = \{ cx: target\.cx, cy: target\.cy, zoom: nextZoom \};[\s\S]*?if \(!fitTrackNeeded\(current, nextView\)\) return;[\s\S]*?cameraFollowCount \+= 1;[\s\S]*?fitNetwork\(0, nextView\);\s*\}/;

/**
 * Запись `ENGINE_WIRING_CHECKS` о линии подсветки наведения (волна 20, ошибка
 * e696e23f; волна 25 — толщина с капом по меньшему облачку): подсветка связи —
 * только цвет `--warn` и стрелка, толщина линии как у обычной связи
 * (`linkScreenWidthFor(link, scale) / scale`, без добавки). Имя и
 * причина общие для записи и кейсов самопроверки: пропажа записи или возврат
 * утолщения/старого `linkWidthPx` (константой, литералом или в присваивании
 * `ctx.lineWidth`) краснят кейс.
 */
const HIGHLIGHT_LINE_NAME =
  'волна 20: линия подсветки — цвет --warn, толщина как у обычной связи, непрозрачность 1';
const HIGHLIGHT_LINE_REASON =
  'подсветка связи — только цвет --warn и стрелка; толщина линии как у обычной связи с капом по облачкам (linkScreenWidthFor(link, scale) / scale, без утолщения; волна 20, e696e23f; волна 25, 56637a57), непрозрачность 1';
const HIGHLIGHT_LINE_PATTERN =
  /const lineWidth = linkScreenWidthFor\(link, scale\) \/ scale;[\s\S]*?ctx\.strokeStyle = warnCss;[\s\S]*?ctx\.lineWidth = lineWidth;[\s\S]*?ctx\.globalAlpha = 1;/;

/** Волна 21: внешняя подсветка целей полосы дневниковых записей (ошибка d6c99732). */
const EXTERNAL_HOVER_NAME =
  'волна 21: внешняя подсветка целей полосы дневниковых записей — setExternalHover';
const EXTERNAL_HOVER_REASON =
  'метод setExternalHover(targets) объединяет внешние цели полосы дневниковых записей в collectHoverHighlight: на воспроизведении только снимает (playing ? null), нормализует через externalHoverNext и просит перерисовку (волна 21, d6c99732)';
const EXTERNAL_HOVER_PATTERN =
  /setExternalHover\(targets\) \{\s*if \(destroyed\) return;[\s\S]{0,220}?const next = playing \? null : externalHoverNext\(externalHover, targets\);[\s\S]{0,160}?requestRedraw\(\);\s*\}/;
const EXTERNAL_HOVER_UNION_NAME =
  'волна 21: объединение внешней подсветки целей в collectHoverHighlight';
const EXTERNAL_HOVER_UNION_REASON =
  'collectHoverHighlight добавляет к подсветке наведения центры внешних целей (setExternalHover), молча пропуская отсутствующие в индексе (HOME), невидимые и демо-цели, и рисует их вместе с видимыми связями и соседями как при наведении на мысль (волна 21, d6c99732)';
const EXTERNAL_HOVER_UNION_PATTERN =
  /if \(externalHover !== null\) \{\s*for \(const id of externalHover\) \{\s*const center = nodeById\.get\(id\);[\s\S]{0,160}?centers\.add\(center\);\s*\}\s*\}/;
const EXTERNAL_HOVER_RESET_NAME =
  'волна 21: сброс внешней подсветки на playback/setData/clear';
const EXTERNAL_HOVER_RESET_REASON =
  'внешняя подсветка целей полосы снимается на старте воспроизведения (startPlayback), смене данных/отбора (setData) и очистке движка (clear) (волна 21, d6c99732)';
const EXTERNAL_HOVER_RESET_PATTERN =
  /setData\(nextIndex, opts\) \{\s*if \(destroyed\) return;[\s\S]{0,320}?externalHover = null;[\s\S]*?startPlayback\(\) \{[\s\S]{0,900}?externalHover = null;[\s\S]*?clear\(\) \{[\s\S]{0,700}?externalHover = null;/;

/** Вызовы адаптера движка force-graph (`lib/timelapse/engine.ts`). */
const ENGINE_WIRING_CHECKS: readonly RequirementCheck[] = [
  {
    name: 'ленивый импорт force-graph',
    pattern: /import\('force-graph'\)\.then\(\(mod\) => mod\.default\)/,
    reason: 'engine.ts — единственный рантайм-импортёр force-graph; движок грузится динамически (44c469cc)',
  },
  {
    name: 'ленивая загрузка движка',
    pattern: /void loadForceGraph\(\)\.then\(initGraph, failEngine\)/,
    reason: 'движок поднимается после динамической загрузки рантайма, отказ — путь недоступности',
  },
  {
    name: 'new ForceGraphCtor',
    pattern: /new ForceGraphCtor<TimelapseNode, TimelapseGraphLink>\(graphHost\)/,
    reason: 'адаптер создаёт движок force-graph 1.52.1 (ADR 7167fbe6, ревизия 24.12.2026)',
  },
  {
    name: 'nodeCanvasObject',
    pattern: /\.nodeCanvasObject\(/,
    reason: 'облачка мыслей рисуются в canvas движка (ревизия 24.12.2026, 24bd993c)',
  },
  {
    name: 'nodeCanvasObjectMode replace',
    pattern: /\.nodeCanvasObjectMode\(\(\) => 'replace'\)/,
    reason: 'дефолтные круги движка отменены — форма всегда облачко (7a6e7cdd)',
  },
  {
    name: 'nodePointerAreaPaint',
    pattern: /\.nodePointerAreaPaint\(/,
    reason: 'canvas-хит-тест облачка — маска на shadow-canvas для клика/драга (ревизия 24.12.2026)',
  },
  {
    name: 'nodeVisibility',
    pattern: /\.nodeVisibility\(NODE_VISIBILITY\)/,
    reason: 'невидимые в кадре мысли скрыты из рендера и физики',
  },
  {
    name: 'linkVisibility',
    pattern: /\.linkVisibility\(LINK_VISIBILITY\)/,
    reason: 'невидимые в кадре связи скрыты из рендера и физики',
  },
  {
    name: 'linkColor',
    pattern: /\.linkColor\(\(link\) => link\.color\)/,
    reason: 'цвет линии — из свойств связи/типа как на карте (ревизия 24.12.2026)',
  },
  {
    name: 'linkWidth: кап по меньшему облачку (волна 25)',
    pattern: /\.linkWidth\(\(link\) => linkScreenWidthFor\(link, viewScale\)\)/,
    reason:
      'итоговая экранная толщина линии — из свойств связи/типа с капом по половине меньшего облачка на концах, минимум 1 px (волна 25, ошибка 56637a57)',
  },
  {
    name: 'linkLineDash',
    pattern: /\.linkLineDash\(\(link\) => linkLineDash\(link\)\)/,
    reason: 'стиль линии (сплошная/пунктир/точки) — из свойств связи/типа',
  },
  {
    name: 'linkCurvature',
    pattern: /\.linkCurvature\(0\)/,
    reason: 'связи — прямые линии от мысли к мысли',
  },
  {
    name: 'resolveLinkTypeVisual',
    pattern: /resolveLinkTypeVisual\(store\.state\.linkTypes, row\.typeId\)/,
    reason: 'цвет/стиль/толщина связи резолвятся по цепочке типов, как рёбра карты',
  },
  {
    name: 'linkStyleFor',
    pattern: /function linkStyleFor\(row: IndexedLink\)/,
    reason: 'стиль линии собирается чистой функцией движка из полей связи',
  },
  {
    name: 'облачко: paintCloud',
    pattern: /function paintCloud\(/,
    reason: 'силуэт облачка фабрики с иконкой/текстом внутри — в canvas (7a6e7cdd)',
  },
  {
    name: 'подсветка периода: цвет рамки --frame-selected',
    pattern: /highlightFrame: read\('--frame-selected', read\('--selection', fallback\.highlightFrame\)\)/,
    reason: 'цвет подсветки периода — роль выделенной мысли дизайн-системы, отличная от --frame-open текущей мысли (ревизия 6)',
  },
  {
    name: 'подсветка периода: рамка толще на детальном масштабе',
    pattern: /HIGHLIGHT_BORDER_WIDTH \+ HIGHLIGHT_BORDER_DETAIL_EXTRA \* detail/,
    reason: 'рамка подсветки растёт с детализацией: обзорная 2 px, детальная 4 px (ревизия 6)',
  },
  {
    name: 'подсветка периода: подпись над облачком цветом подсветки',
    pattern: /ctx\.fillStyle = node\.highlighted \|\| node\.playbackNew \? highlightFrameCss : tokens\.text;/,
    reason: 'подпись НАД облачком — цветом подсветки, подпись ВНУТРИ — цветом мысли/типа (ревизия 6)',
  },
  {
    name: 'подсветка периода: подсвеченные мысли рисуются поверх всех (afterRender)',
    pattern: /function afterRender\([\s\S]*?if \(!node\.visible \|\| !node\.highlighted\) continue;[\s\S]*?paintNodeObject\(node, ctx, scaleNow, node\.id === hoveredNodeId, false\);[\s\S]*?if \(currentThoughtId !== null\)/,
    reason: 'подсвеченные периодом мысли и текущая мысль перерисовываются поверх остальных в обоих режимах (ревизия 6)',
  },
  {
    name: 'текущая мысль: гало как на карте',
    pattern: /function paintCurrentCloudHalo\(/,
    reason: 'открытая в редакторе мысль помечается кольцом `--frame-open` и контрастным кантом, как `.cloud.halo` карты (ревизия 6)',
  },
  {
    name: 'текущая мысль: setCurrentThought',
    pattern: /setCurrentThought\(thoughtId\) \{[\s\S]*?currentThoughtId = next;[\s\S]*?requestRedraw\(\);/,
    reason: 'экран передаёт текущую мысль в движок без перезагрузки (ревизия 6)',
  },
  {
    name: 'живой визуал: refreshThoughts',
    pattern: /refreshThoughts\(thoughtIds\) \{[\s\S]*?detailsCache\.delete\(id\)[\s\S]*?detailsEpoch\.set\(id/,
    reason: 'правки названия/цветов/типа перечитывают детали мысли и перерисовывают кадр (ревизия 6)',
  },
  {
    name: 'живой срез «сегодня»: liveSnapshot',
    pattern: /liveSnapshot: range !== null && isAtToday\(positionMs, range\) && liveEnd/,
    reason:
      'на «сегодня» актуальность/корзина применяются сразу, исторические позиции — по границе периода (ревизия 6); период с границей «по» в прошлом выключает живой срез (задача 8c67e1ef)',
  },
  {
    name: 'удаление связи не сбрасывает узлы и укладку',
    pattern: /if \(links\.length > lCount\) \{[\s\S]*?links = index\.links\.map\(\(row\) => makeLink\(row\)\);[\s\S]*?changed = true;/,
    reason: 'создание/удаление связи в редакторе отражается без перезагрузки и без сброса укладки (ревизия 6)',
  },
  {
    name: 'смена темы/слоя перекрашивает кадр',
    pattern: /themeSignature\(\) === appliedThemeKey/,
    reason: 'цвета подсветки/рамок следуют за темой и слоем (ревизия 6)',
  },
  {
    name: 'облачко: cloudDetailFactor',
    pattern: /cloudDetailFactor\(/,
    reason: 'плавный переход мини-облачко ↔ обычное облачко по зуму (7a6e7cdd)',
  },
  {
    name: 'облачко: cloudCornerRadius',
    pattern: /cloudCornerRadius\(/,
    reason: 'силуэт облачка — скруглённый прямоугольник фабрики на любом масштабе',
  },
  {
    name: 'облачко: пилюля панели закреплённых (радиус = h/2)',
    pattern: /const radius = cloudCornerRadius\(h\);/,
    reason: 'силуэт — пилюля чипа `.prop-ref-cloud`: скругление половина высоты (ревизия 3, 7a6e7cdd)',
  },
  {
    name: 'облачко: фон чипа --surface-2 и рамка --border-strong',
    pattern: /const bg = node\.bg \?\? tokens\.surface2;[\s\S]*?tokens\.borderStrong/,
    reason: 'цвета по умолчанию — как у чипа панели закреплённых (ревизия 3, 7a6e7cdd)',
  },
  {
    name: 'облачко: имя сверху мини-облачка обрезается многоточием по настройке',
    pattern: /truncateToWidth\(ctx, node\.title, maxNameWidthPx\)/,
    reason:
      'мини-профиль: имя сверху 11 px, обрезка по настройке «Максимальная ширина подписи мысли» (волна 16)',
  },
  {
    name: 'облачко: иконка через drawCloudIcon (дефолтный глиф — растром)',
    pattern: /export function drawCloudIcon\(/,
    reason: 'иконка детального облачка, включая дефолтное облачко формы v1 (З.5)',
  },
  {
    name: 'облачко: отсечка внеэкранных облачков (З.6, ~1000 пилюль)',
    pattern: /isNodeOnScreen\(node, viewScaleNow\)/,
    reason: 'внеэкранные облачка не рисуются — рендер ~1000 облачков держит fps (З.6)',
  },
  {
    name: 'облачко: кэш имени и метрик наполнения (волна 25)',
    pattern: /node\.textCache\.nameKey[\s\S]*?node\.textCache\.fillKey/,
    reason:
      'measureText имени и метрик наполнения не повторяется каждый кадр; ключ имени включает настройку ширины подписи (З.6, волна 16), ключ наполнения — название, округлённые w/h и начертание (волна 25)',
  },
  {
    name: 'кадр: трансляция камеры для отсечки (onRenderFramePre)',
    pattern: /\.onRenderFramePre\(/,
    reason: 'экранный сдвиг камеры снимается раз на кадр для отсечки (З.6)',
  },
  {
    name: 'иконка: дефолтный глиф сериализуется в DOM (var(--text-dim) вычислен)',
    pattern: /root\.append\(host\);[\s\S]*?renderDefaultThoughtIcon\(host\);[\s\S]*?serializeIconForRaster\(svg\)/,
    reason: 'отвязанный SVG не получает stroke из var(--text-dim) — дефолтная иконка становится невидимой (З.5)',
  },
  {
    name: 'облачко: cloudSize',
    pattern: /cloudSize\(degree, highlighted\)/,
    reason: 'размер облачка в графовых единицах растёт с числом связей (вес = размер, 851c65e6)',
  },
  {
    name: 'облачко: resolveCloudStyle',
    pattern: /resolveCloudStyle\(/,
    reason: 'цвета облачка — из настройки облачков, как на карте (7a6e7cdd)',
  },
  {
    name: 'облачко: adaptThoughtColors',
    pattern: /adaptThoughtColors\(/,
    reason: 'цвета облачка адаптируются к теме так же, как на карте',
  },
  {
    name: 'облачко: contrastText',
    pattern: /contrastText\(/,
    reason: 'цвет текста на облачке — контраст к фону (фабрика thought-cloud)',
  },
  {
    name: 'облачко: resolveThoughtIcon',
    pattern: /resolveThoughtIcon\(/,
    reason: 'иконка мысли (emoji/картинка/без) — из настроек мысли',
  },
  {
    name: 'облачко: точечный режим pointRadius',
    pattern: /pointRadius\(/,
    reason: 'выше бюджета облачков — технические точки, тоже с размером от веса',
  },
  {
    name: 'физика: d3Force link',
    pattern: /d3Force\('link'\)/,
    reason: 'пружины связей настраиваются в d3-force движка (ревизия 24.12.2026)',
  },
  {
    name: 'физика: cloudLinkDistance',
    pattern: /cloudLinkDistance\(/,
    reason: 'равновесное расстояние пружины — по размерам облачков',
  },
  {
    name: 'облачко: метрики наполнения из fillMetricsFor (волна 25)',
    pattern: /function drawCloudFill\([\s\S]*?const metrics = fillMetricsFor\(node, w, h, ctx\);\s*const \{ fontPx, iconSize, iconCenterX, textLeft, lineHeight, lines \} = metrics;/,
    reason:
      'наполнение детального облачка считается fillMetricsFor (кэш на узле, та же мера, что в layout.ts): зона иконки ¼, иконка 0.4h, кегль по влезанию; фиксированных кегля 12 и иконки 18 больше нет (волна 25, ошибка 56637a57)',
  },
  {
    name: 'облачко: иконка в левой зоне по метрикам (волна 25)',
    pattern: /drawNodeCloudIcon\(ctx, node, iconCenterX, 0, iconSize, fg\);/,
    reason:
      'иконка детального облачка стоит по центру левой зоны ¼ (iconCenterX) и размером 0.4 высоты облачка (iconSize) (волна 25, ошибка 56637a57)',
  },
  {
    name: 'облачко: строки надписи из метрик (волна 25)',
    pattern: /const \{ fontPx, iconSize, iconCenterX, textLeft, lineHeight, lines \} = metrics;[\s\S]*?for \(const line of lines\) \{/,
    reason:
      'строки надписи берутся из метрик fillMetricsFor (перенос и кегль — в layout.ts), drawCloudFill только рисует их по одной: локального wrapTitleLines/detailKey в движке нет (волна 25)',
  },
  {
    name: 'физика: буст пружин перетаскиваемой мысли (ревизия 5)',
    pattern: /cloudDragLinkStrength\(link\.spring\) : link\.spring;/,
    reason: 'на драге link strength ×2 только у связей таскаемой мысли; заряд не усиливается (ревизия 5, 4140422b)',
  },
  {
    name: 'физика: cloudSpringStrength',
    pattern: /cloudSpringStrength\(/,
    reason: 'сила пружины — из давности и числа связей лёгкого конца (лёгкие следуют быстрее)',
  },
  {
    name: 'физика: d3Force charge',
    pattern: /d3Force\('charge'\)/,
    reason: 'отталкивание мыслей настраивается в d3-force движка',
  },
  {
    name: 'физика: cloudChargeStrength',
    pattern: /cloudChargeStrength\(/,
    reason: 'сила отталкивания растёт с размером облачка',
  },
  {
    name: 'физика: заряд одиночки 0 (ревизия 7, вариант A)',
    pattern: /cloudChargeStrength\(node\.cloudWidth, node\.visible, node\.degree\)/,
    reason:
      'одиночка (degree 0) не источник заряда — не отталкивает ядро; сама отталкивается от заряженных узлов механикой many-body d3-force (ревизия 7)',
  },
  {
    name: 'физика: сила изоляции d3Force isolated (ревизия 7, вариант A)',
    pattern:
      /created\.d3Force\(\s*'isolated',\s*wrapForceAlpha\(\s*createIsolatedForce<TimelapseNode>\(\) as unknown as ScalableForce,\s*forceScale,\s*\) as unknown as IsolatedForce<TimelapseNode>,?\s*\)/,
    reason:
      'слабое притяжение к центроиду и collide только одиночек — отдельная сила d3-force под обёрткой дозирования alpha; связанные мысли не смещаются (ревизия 7)',
  },
  {
    name: 'физика: перегрев симуляции',
    pattern: /graph\.d3ReheatSimulation\(\)/,
    reason: 'смена состояния/размера мыслей перезапускает симуляцию (reheating; на драге не зовётся — ревизия 4)',
  },
  {
    name: 'физика: мягкий подогрев воспроизведения (ревизия 8)',
    pattern:
      /forceAlphaScale = playbackReheatScale\(playing, next\.visibleNodeCount, spawnedCount\);[\s\S]*?graph\.d3ReheatSimulation\(\);[\s\S]*?if \(forceAlphaScale < 1\) reheatSoftCount \+= 1;[\s\S]*?else reheatFullCount \+= 1;/,
    reason:
      'при воспроизведении силы получают долю PLAYBACK_SOFT_ALPHA, если в кадре есть неизменное большинство; полный alpha=1 — на паузе или когда новых мыслей не меньше половины (ревизия 8, ошибка 24bd993c)',
  },
  {
    name: 'физика: плавный возврат сил после остановки (ревизия 8)',
    pattern:
      /if \(forceAlphaSettleAt > 0\) \{[\s\S]*?forceAlphaScale = playbackSettleScale\(forceSettleFrom, now - forceAlphaSettleAt\);[\s\S]*?startForceSettle\(\);/,
    reason:
      'после остановки воспроизведения дозированный коэффициент плавно возвращается к 1 (playbackSettleScale) — остаточная alpha доводит укладку без рывка alpha=1 и без застывания недоселенной сети (ревизия 8)',
  },
  {
    name: 'физика: обёртки дозирования alpha сил (ревизия 8)',
    pattern:
      /created\.d3Force\(\s*'link',\s*wrapForceAlpha\(linkForce as unknown as ScalableForce, forceScale\) as unknown as typeof linkForce,\s*\)[\s\S]*?created\.d3Force\(\s*'charge',\s*wrapForceAlpha\(chargeForce as unknown as ScalableForce, forceScale\) as unknown as typeof chargeForce,\s*\)/,
    reason:
      'link/charge/isolated регистрируются через wrapForceAlpha: alpha симуляции и остывание force-graph штатные, силы получают alpha × forceAlphaScale (ревизия 8)',
  },
  {
    name: 'физика: начальная спираль',
    pattern: /cloudInitialPosition\(/,
    reason: 'начальная раскладка мыслей — спираль Фибоначчи без слипания',
  },
  {
    name: 'физика: спавн новой мысли',
    pattern: /cloudSpawnPosition\(/,
    reason: 'новая мысль появляется у центра с детерминированным джиттером (fd469055)',
  },
  {
    name: 'физика: мягкий вход новой мысли при воспроизведении (ревизия 8)',
    pattern: /cloudSpawnVelocity\(neighbors\)/,
    reason:
      'во время воспроизведения новая мысль наследует средневзвешенную скорость видимых связанных соседей — входит мягко, соседи не обнуляются (ревизия 8)',
  },
  {
    name: 'жесты только на паузе: драг нод',
    pattern: /graph\.enableNodeDrag\(!playing\)/,
    reason: 'встроенный драг force-graph с reheating доступен только на паузе (eaea1293)',
  },
  {
    name: 'жесты только на паузе: зум',
    pattern: /graph\.enableZoomInteraction\(\(\) => !playing\)/,
    reason: 'штатный зум движка доступен только на паузе — без дёрганий и re-dispatch WheelEvent',
  },
  {
    name: 'жесты только на паузе: панорама',
    pattern: /graph\.enablePanInteraction\(\(\) => !playing\)/,
    reason: 'панорама графа доступна только на паузе',
  },
  {
    name: 'жесты только на паузе: указатель',
    pattern: /graph\.enablePointerInteraction\(!playing\)/,
    reason: 'хит-тест/наведение/драг выключены во время воспроизведения',
  },
  {
    name: 'драг: onNodeDrag',
    pattern: /\.onNodeDrag\(\(node\) => \{[\s\S]*?applyDragBoost\(node\)/,
    reason: 'драг ноды прячет подпись связи и включает буст физики как жест движка (ревизия 5)',
  },
  {
    name: 'драг: волновая физика без lerp и глобального разогрева (ревизия 5)',
    pattern: /function applyDragBoost\(node: TimelapseNode\): void \{[\s\S]*?draggedNodeId = node\.id;[\s\S]*?dragBoost = true;[\s\S]*?graph\.d3AlphaMin\(0\);[\s\S]*?graph\.d3VelocityDecay\(DRAG_VELOCITY_DECAY\);[\s\S]*?linkForceRef\?\.strength\(dragSpringStrength\);/,
    reason:
      'старт драга: только пружины ×2 связей перетаскиваемой мысли и затухание 0.15, разблокировка alphaMin, заряд базовый, без d3ReheatSimulation и без вмешательства в позиции/скорости соседей — волна идёт штатной симуляцией d3-force (ревизия 5, 4140422b)',
  },
  {
    name: 'драг: буст только связей перетаскиваемой мысли (ревизия 5)',
    pattern: /function dragSpringStrength\(link: TimelapseGraphLink\): number \{[\s\S]*?link\.sNode\.id === dragged \|\| link\.tNode\.id === dragged[\s\S]*?return dragBoost && incident \? cloudDragLinkStrength\(link\.spring\) : link\.spring;/,
    reason:
      '×2 только у связей таскаемой мысли; остальные пружины базовые — возмущение затухает по уровням волны (ревизия 5)',
  },
  {
    name: 'физика: кэш сил пересчитывается после syncNodes/syncLinks (ревизия 5)',
    pattern: /function refreshPhysicsForces\(\): void \{[\s\S]*?chargeForceRef\?\.strength\(\(node\) =>\s*cloudChargeStrength\(node\.cloudWidth, node\.visible, node\.degree\),?\s*\);[\s\S]*?linkForceRef\?\.distance\(\(link\) => cloudLinkDistance\(link\.sNode\.cloudWidth, link\.tNode\.cloudWidth\)\);[\s\S]*?linkForceRef\?\.strength\(dragSpringStrength\);/,
    reason:
      'd3-force кэширует strength/distance в initialize(); без пересчёта новые узлы остаются с нулевым зарядом и пружинами (слипание после перехода на «сегодня», ревизия 5); заряд учитывает degree — одиночка degree 0 получает 0 (ревизия 7)',
  },
  {
    name: 'драг: отсечка внеэкранных отключена на драге (ревизия 4)',
    pattern: /function isNodeOnScreen\(node: TimelapseNode, scaleNow: number\): boolean \{\s*if \(dragBoost\) return true;/,
    reason:
      'на драге сеть рисуется целиком — счётчик нарисованных узлов постоянен, нет мельтешения (ревизия 4)',
  },
  {
    name: 'драг: конец драга возвращает штатную физику (З.4)',
    pattern: /\.onNodeDragEnd\(\(\) => \{[\s\S]*?restoreDragBoost\(\)/,
    reason: 'после драга силы и затухание возвращаются к штатным (З.4)',
  },
  {
    name: 'драг: restoreDragBoost возвращает силы (ревизия 5)',
    pattern: /function restoreDragBoost\(\): void \{[\s\S]*?dragBoost = false;[\s\S]*?draggedNodeId = null;[\s\S]*?graph\.d3AlphaMin\(TIMELAPSE_ALPHA_MIN\);[\s\S]*?graph\.d3VelocityDecay\(TIMELAPSE_VELOCITY_DECAY\);[\s\S]*?linkForceRef\?\.strength\(\(link\) => link\.spring\)/,
    reason:
      'конец драга/остановка возвращают alphaMin, velocityDecay, link strength к штатным и сбрасывают draggedNodeId (ревизия 5)',
  },
  {
    name: 'хит-область драга: не меньше видимого облачка (З.4)',
    pattern: /cloudHitSize\(node\.cloudWidth, node\.cloudHeight, scaleNow\)/,
    reason: 'хит-область покрывает пилюлю и запас в мини и детальном профиле (З.4)',
  },
  {
    name: 'подпись связи: только для назначенного типа (З.2)',
    pattern: /const label = linkTypeLabel\(link\.typeId, store\.state\.linkTypes\);[\s\S]*?if \(label === null\) \{[\s\S]*?hideLinkLabel\(\);/,
    reason: 'у связи без типа (typeId === null) подписи нет — корневой тип не подставляется (З.2)',
  },
  {
    name: 'клик: onNodeClick',
    pattern: /\.onNodeClick\(\(node\) => \{/,
    reason: 'клик по облачку на паузе — редактор мысли или запись дневника периода (ревизия 6)',
  },
  {
    name: 'клик: onNodeRightClick',
    pattern: /\.onNodeRightClick\(\(node, event\) => \{/,
    reason: 'правый клик по облачку — меню мысли на паузе',
  },
  {
    name: 'клик: onLinkClick',
    pattern: /\.onLinkClick\(\(link, event\) => \{/,
    reason: 'клик по линии — меню связи на паузе',
  },
  {
    name: 'камера: visibleBounds',
    pattern: /visibleBounds\(/,
    reason: 'bbox видимых мыслей — вписывание по фактическому bbox видимых (ревизия 24.12.2026)',
  },
  {
    name: 'камера: fitViewFor',
    pattern: /fitViewFor\(/,
    reason: 'вписывание сети: центр bbox и масштаб с минимальным размахом (camera.ts)',
  },
  {
    name: 'камера: centerAt',
    pattern: /graph\.centerAt\(target\.cx, target\.cy, 0\)/,
    reason: 'центр камеры движка — центр bbox видимых мыслей; дот ведёт собственный цикл кадров (волна 12)',
  },
  {
    name: 'камера: zoom',
    pattern: /graph\.zoom\(target\.zoom, 0\)/,
    reason: 'масштаб вписывания задаётся штатным zoom движка; плавный дот интерполирует собственный цикл кадров (волна 12)',
  },
  {
    name: 'камера: собственный плавный дот отменяем (волна 12, ff013396)',
    pattern: /function stepFitAnimation\(now: number\): void \{[\s\S]*?const eased = 1 - \(1 - p\) \* \(1 - p\);[\s\S]*?fitAnim\.from\.cx \+ \(fitAnim\.to\.cx - fitAnim\.from\.cx\) \* eased[\s\S]*?graph\.zoom\(fitAnim\.from\.zoom \+ \(fitAnim\.to\.zoom - fitAnim\.from\.zoom\) \* eased, 0\);/,
    reason:
      'плавный дот камеры (Quadratic.Out) ведётся в цикле кадров и может быть отменён ведением за демо-пачкой (волна 12, ff013396)',
  },
  {
    name: 'камера: шаг плавного дота в цикле кадров (волна 12, ff013396)',
    pattern: /fitNetwork\(FIT_DOT_MS, view\);[\s\S]*?stepFitAnimation\(now\);[\s\S]*?followDemoCamera\(dt\);/,
    reason: 'цикл кадров двигает собственный дот камеры и затем ведёт камеру за демо-пачкой (волна 12, ff013396)',
  },
  {
    name: 'камера: плавный дот',
    pattern: /fitDotRequest\(fitDot, nowMs\(\), playing, FIT_DOT_MS\)/,
    reason:
      'вписывание при воспроизведении — однократный плавный дот через политику FitDotState без перезапуска поверх идущего (ревизия 8, ошибка 24bd993c)',
  },
  {
    name: 'камера: цель отложенного дота снимается в момент события (ревизия 8)',
    pattern: /pendingFitView = computeFitView\(\) \?\? pendingFitView;/,
    reason:
      'отложенный дот целится в раскладку момента события, а не в сдвинутую физикой (ревизия 8, стабильный масштаб вписывания)',
  },
  {
    name: 'камера: отложенный дот без наложений (ревизия 8)',
    pattern: /const fitDue = fitDotDue\(fitDot, now\);[\s\S]*?if \(fitDue\.decision === 'start'\) \{[\s\S]*?fitNetwork\(FIT_DOT_MS, view\);/,
    reason:
      'запрос вписывания во время идущего дота откладывается и стартует один раз после его окончания (ревизия 8)',
  },
  {
    name: 'камера: bbox вписывания включает демо-мысли по мировым позициям (волна 12, ff013396)',
    pattern: /function computeFitView\(\): FitView \| null \{[\s\S]*?for \(const node of nodes\) \{\s*if \(!node\.visible\) continue;[\s\S]*?centers\.push\(x, y\);[\s\S]*?const centerBounds = visibleBounds\(centers, \(\) => true\);/,
    reason:
      'демо-мысли пачки visible=true и входят в bbox по своим node.x/node.y как обычные видимые (волна 12, ff013396)',
  },
  {
    name: 'камера: вписывание с демо-пачкой не откладывается до приземления (волна 12, ff013396)',
    pattern: /if \(hasActiveDemo\(\)\) \{[\s\S]*?pendingFitView = null;[\s\S]*?followDemoCamera\(\);[\s\S]*?\} else \{[\s\S]*?fitDotRequest\(fitDot, nowMs\(\), playing, FIT_DOT_MS\)/,
    reason:
      'при активной демо-пачке камера вписывает сеть сразу (ведение по кадру), а однократный дот остаётся для событий без демо-пачки (волна 12, ff013396)',
  },
  {
    name: FOLLOW_DEMO_CAMERA_NAME,
    pattern: FOLLOW_DEMO_CAMERA_PATTERN,
    reason: FOLLOW_DEMO_CAMERA_REASON,
  },
  {
    name: 'камера: ведение за демо-пачкой в цикле кадров (волна 12, ff013396)',
    pattern: /const fitDue = fitDotDue\(fitDot, now\);[\s\S]*?if \(fitDue\.decision === 'start'\) \{[\s\S]*?fitNetwork\(FIT_DOT_MS, view\);[\s\S]*?followDemoCamera\(dt\);/,
    reason:
      'ведение камеры за демо-пачкой подключено в цикле кадров после разбора отложенного дота (волна 12, ff013396)',
  },
  {
    name: 'камера: фокус поиска с соседями',
    pattern: /focusViewFor\(/,
    reason:
      'наведение на мысль: мысль в центре, масштаб вмещает мысль и непосредственных соседей (волна 9, 24bd993c)',
  },
  {
    name: 'камера: плавный перелёт к найденной мысли',
    pattern: /graph\.centerAt\(view\.cx, view\.cy, opts\.durationMs\)/,
    reason: 'поиск мысли плавно наводит камеру (волна 9, 24bd993c)',
  },
  {
    name: 'ресайз холста не сбрасывает камеру',
    pattern: /^(?![\s\S]*function handleResize\(\): void \{(?:(?!\n {2}\})[\s\S])*fitNetwork)/,
    reason:
      'изменение размера холста (сплиттер редактора) сохраняет масштаб и позицию камеры (волна 9, 24bd993c)',
  },
  {
    name: 'стрелки направления связей: геометрия у цели',
    pattern: /arrowHeadGeometry\(/,
    reason:
      'стрелки на линиях связей рисуются от источника к цели в обоих режимах, в т. ч. на дальних линиях (волна 10, 24bd993c)',
  },
  {
    name: 'стрелки рисуются в кадре движка',
    pattern: /paintLinkArrows\(ctx, scaleNow\)/,
    reason: 'afterRender рисует стрелки связей до подсветки/верхних узлов (волна 10, 24bd993c)',
  },
  {
    name: 'Ctrl-наведение: якорь на общем движке предпросмотра',
    pattern: /markThoughtCommentPreview\(hoverAnchor,/,
    reason:
      'Ctrl+наведение на облачко открывает предпросмотр мысли общим hover-preview, как на карте (волна 10, 24bd993c)',
  },
  {
    name: 'двойной клик: колбэк движка',
    pattern: /callbacks\.onThoughtDoubleClick\(node\.id\)/,
    reason: 'двойной клик по облачку запускает переход на карту с мыслью в фокусе (волна 10, 24bd993c)',
  },
  {
    name: 'камера: cameraActionFor',
    pattern: /cameraActionFor\(/,
    reason: 'политика камеры (воспроизведение/прыжок/поиск) — модуль camera.ts',
  },
  {
    name: 'часы: createPlaybackClock',
    pattern: /createPlaybackClock\(/,
    reason: 'часы воспроизведения — модуль clock.ts',
  },
  {
    name: 'часы: advancePlaybackClock',
    pattern: /advancePlaybackClock\(/,
    reason: 'продвижение часов и пропуск пустых промежутков — clock.ts',
  },
  {
    name: 'доступность: onWebglUnavailable',
    pattern: /callbacks\.onWebglUnavailable\(\)/,
    reason: 'при недоступности движка экран получает единственное пользовательское уведомление (97be1611)',
  },
  {
    name: 'данные: graphData',
    pattern: /graph\.graphData\(\{ nodes, links \}\)/,
    reason: 'узлы и связи кадра передаются движку через graphData',
  },
  {
    name: 'экспорт: graph2ScreenCoords',
    pattern: /graph\.graph2ScreenCoords\(x, y\)/,
    reason: 'экранные координаты облачков для композитора ролика — из движка',
  },
  {
    name: 'экспорт: buildExportClouds',
    pattern: /function buildExportClouds\(/,
    reason: 'снимок облачков для экспорта собирается из состояния узлов движка',
  },
  {
    name: 'экспорт: readCanvasDotColor',
    pattern: /function readCanvasDotColor\(/,
    reason: 'цвет точечной сетки фона берётся из темы',
  },
  {
    name: 'волна 12: подсветка наведения с задержкой 0.5 с и отменой при уходе',
    pattern: /const pending = hoverHighlight\.pending;[\s\S]*?setTimeout\([\s\S]*?hoverHighlightActivate\(hoverHighlight, pending\)[\s\S]*?HOVER_HIGHLIGHT_DELAY_MS/,
    reason: 'наведение на связь/мысль активирует подсветку через 0.5 с; уход курсора раньше отменяет таймер (волна 12)',
  },
  {
    name: 'волна 12: подсветка наведения только на паузе и без Ctrl над мыслью',
    pattern: /function refreshHoverHighlight\(\): void \{\s*setHoverHighlight\(hoverHighlightHover\(hoverHighlight, currentHoverTarget\(\), playing, ctrlHeld\)\);/,
    reason: 'воспроизведение и Ctrl над мыслью (предпросмотр) отключают подсветку соседей (волна 12)',
  },
  {
    name: HIGHLIGHT_LINE_NAME,
    pattern: HIGHLIGHT_LINE_PATTERN,
    reason: HIGHLIGHT_LINE_REASON,
  },
  {
    name: 'волна 12: цвета подсветки из токенов темы --warn / --warn-glow',
    pattern: /warn: read\('--warn', fallback\.warn\),\s*warnGlow: read\('--warn-glow', fallback\.warnGlow\),/,
    reason: 'цвета подсветки читаются из дизайн-системы, а не заданы жёстко (волна 12)',
  },
  {
    name: 'волна 12: мысли на концах связи — рамка --warn и ореол --warn-glow поверх облачков',
    pattern: /paintCloud\(node, ctx, scaleNow, false, \{\s*borderColor: warnCss,\s*borderWidth: 2,\s*glowColor: warnGlowCss,\s*\}\);/,
    reason: 'мысли на концах подсвеченных связей поднимаются поверх облачков с рамкой и ореолом, как .link-end карты (волна 12)',
  },
  {
    name: 'волна 12: подсвеченные связи и мысли рисуются поверх облачков (afterRender)',
    pattern: /const hover = collectHoverHighlight\(\);[\s\S]*?paintHighlightNodes\(ctx, scaleNow, hover\.nodes, now\);[\s\S]*?paintHighlightLinks\(ctx, scaleNow, hover\.links\);/,
    reason: 'подсвеченные наведением связи и мысли поднимаются на верхний слой поверх облачков (волна 12)',
  },
  {
    name: 'волна 12: интервал до следующего шага считается по событиям истории и скорости',
    pattern: /function nextStepIntervalMs\(\): number \| null \{[\s\S]*?for \(const eventMs of index\.eventPeriods\)[\s\S]*?gapPlaybackSeconds\(gapMs, speedDaysPerSec\) > GAP_SKIP_SECONDS/,
    reason: 'перелёт пачки не длиннее интервала до следующего шага: интервал считается по eventPeriods и скорости (волна 12)',
  },
  {
    name: 'волна 12: демо-слой — одна пачка на кадр, короткий показ 0.4 с и перелёт по скорости и шагу',
    pattern: /if \(playing && spawned\.length > 0\) \{[\s\S]*?demoPackLayout\(spawned\.length[\s\S]*?const stepMs = nextStepIntervalMs\(\);[\s\S]*?const schedule = demoPackSchedule\(stepMs, speedDaysPerSec\);[\s\S]*?const holdMs = schedule\.holdMs;[\s\S]*?const flightMs = schedule\.flightMs;[\s\S]*?const showIcons = demoShowIcons\(flightMs\);/,
    reason: 'все новые мысли одного визуального кадра — одна пачка; показ короткий, перелёт по скорости и не длиннее шага (волна 12)',
  },
  {
    name: 'волна 12: новый шаг мгновенно приземляет предыдущую пачку — на демо-слое одна пачка',
    pattern: /if \(playing && spawned\.length > 0\) \{[\s\S]*?landAllDemo\(\);[\s\S]*?demoPackLayout\(spawned\.length/,
    reason: 'демо-слой показывает только пачку текущего шага: следующий шаг не накладывается на неулетевшую пачку и не копит очередь (волна 12)',
  },
  {
    name: 'волна 12: демо-мысль скрыта из обычной отрисовки и хит-теста до приземления',
    pattern: /if \(!node\.visible\) return;\s*if \(isDemoActive\(node\)\) return;\s*if \(!isNodeOnScreen\(node, viewScaleNow\)\) return;/,
    reason: 'демо-мысль не рисуется на основной схеме до приземления, но остаётся visible в графе и участвует в укладке (волна 12)',
  },
  {
    name: 'волна 12: демо-мысль не участвует в хит-тесте',
    pattern: /if \(!node\.visible\) return;\s*if \(isDemoActive\(node\)\) return;\s*if \(!isNodeOnScreen\(node, scaleNow\)\) return;/,
    reason: 'клик/наведение не попадают в демо-облачко, которого нет на основной схеме (волна 12)',
  },
  {
    name: 'волна 12: связи демо-мыслей скрыты до приземления без изменения физики связи',
    pattern: /const LINK_VISIBILITY = \(link: TimelapseGraphLink\): boolean => \{[\s\S]*?return !isDemoActive\(link\.sNode, at\) && !isDemoActive\(link\.tNode, at\);/,
    reason: 'связи демо-мыслей не рисуются до приземления без изменения link.visible/spring (волна 12)',
  },
  {
    name: 'волна 12: перелёт в мировых координатах через graph2ScreenCoords текущего кадра',
    pattern: /function demoVisualAt\(\s*node: TimelapseNode,\s*at: number,\s*geometry\?: \{ originX: number; originY: number; scale: number \},\s*\): DemoVisual \| null \{[\s\S]*?const t = demoEase\(Math\.min\(1, phase\.progress \/ DEMO_FLIGHT_LAND_FRACTION\)\);[\s\S]*?graph\.screen2GraphCoords\(demo\.slotX, demo\.slotY\)[\s\S]*?const wx = demoLerp\(start\.x, x, t\);[\s\S]*?graph\.graph2ScreenCoords\(wx, wy\)/,
    reason: 'перелёт анимируется в мировых координатах с текущим transform камеры на кадре (для снимка probe — геометрия последнего кадра) и заканчивается ровно в точке узла (волна 12)',
  },
  {
    name: 'волна 12: демо-слой рисуется поверх схемы в экранных px',
    pattern: /for \(const node of nodes\) \{\s*if \(node\.demo === null \|\| !node\.visible\) continue;\s*paintDemoNode\(node, ctx, scaleNow, now\);/,
    reason: 'демо-пачка рисуется поверх основной схемы с фиксированным экранным размером и цветом периода (волна 12)',
  },
  {
    name: 'волна 12: демо-облачко с фиксированным экранным размером и подсветкой периода',
    pattern: /paintCloud\(node, ctx, scaleNow, false, \{\s*center: \{ x: pt\.x, y: pt\.y \},\s*screenWidth: visual\.width,\s*screenHeight: visual\.height,\s*showIcon: node\.demo\.showIcons,\s*lit: true,/,
    reason: 'демо-облачко — тот же силуэт с фиксированным размером пачки и обязательной подсветкой периода (волна 12)',
  },
  {
    name: 'волна 12: новые мысли подсвечены цветом периода после входа в схему до смены периода',
    pattern: /for \(const node of nodes\) \{\s*if \(node\.demo === null\) node\.playbackNew = false;\s*\}/,
    reason: 'подсветка периода у новых мыслей гаснет на смене периода (волна 12)',
  },
  {
    name: 'волна 12: пауза/стоп во время показа мгновенно приземляет пачку',
    pattern: /\/\/ Пауза\/стоп во время показа \(волна 12\): пачка мгновенно приземляется\.\s*landAllDemo\(\);/,
    reason: 'при паузе/стопе демо-объекты не зависают — мгновенно становятся обычными (волна 12)',
  },
  {
    name: 'волна 12: иконки демо-облачка отключаются на быстрой скорости',
    pattern: /drawCloudFill\(ctx, node, w, h, fg, opts\?\.showIcon !== false\);/,
    reason: 'короткий показ демо-облачка — без иконок; медленный — с иконками (волна 12)',
  },
  {
    name: 'волна 12: демо-слой обновляется в цикле кадров',
    pattern: /if \(updateDemoStates\(now\)\) requestRedraw\(\);/,
    reason: 'показ/перетекание получают кадры, после завершения мысль рисуется обычно (волна 12)',
  },
  {
    name: 'волна 12: физика новой мысли не тронута демо-слоем (размер/позиция как раньше)',
    pattern: /const \[x, y\] = cloudSpawnPosition\(i\);\s*node\.x = x;\s*node\.y = y;[\s\S]*?const \[vx, vy\] = cloudSpawnVelocity\(neighbors\);/,
    reason: 'преддемонстрация — только рендер: спавн, скорость и размеры узла в графе прежние, физика не меняется (волна 12)',
  },
  {
    name: 'освобождение: _destructor',
    pattern: /graph\?\._destructor\(\)/,
    reason: 'движок освобождает слушатели/цикл force-graph при уходе с экрана',
  },
  {
    name: EXTERNAL_HOVER_NAME,
    pattern: EXTERNAL_HOVER_PATTERN,
    reason: EXTERNAL_HOVER_REASON,
  },
  {
    name: EXTERNAL_HOVER_UNION_NAME,
    pattern: EXTERNAL_HOVER_UNION_PATTERN,
    reason: EXTERNAL_HOVER_UNION_REASON,
  },
  {
    name: EXTERNAL_HOVER_RESET_NAME,
    pattern: EXTERNAL_HOVER_RESET_PATTERN,
    reason: EXTERNAL_HOVER_RESET_REASON,
  },
  // Волна 24 (требование cff7a443, ошибка a1b2ea26): Ctrl-предпросмотр
  // иконки-вложения детального облачка — узел хранит iconAttachmentId,
  // прозрачная мишень `<img data-zoom-*>` внутри якоря отдаёт точку лупе.
  {
    name: 'волна 24: узел хранит иконку-вложение iconAttachmentId',
    pattern: /iconAttachmentId: string \| null;/,
    reason:
      'узел движка хранит вложение-источник иконки-картинки (волна 24, требование cff7a443)',
  },
  {
    name: 'волна 24: applyNodeDetails переносит icon_attachment_id в узел',
    pattern: /node\.iconAttachmentId = ref\.icon_attachment_id \?\? null;/,
    reason:
      'детали мысли переносят icon_attachment_id в узел для Ctrl-предпросмотра картинки-вложения (волна 24, требование cff7a443)',
  },
  {
    name: 'волна 24: мишень иконки-вложения — только детальное облачко с image-иконкой-вложением',
    pattern:
      /cloudMode === 'clouds' &&\s*node\.iconKind === 'image' &&\s*node\.iconSrc !== '' &&\s*attachmentId !== '' &&\s*cloudDetailFactor\(w\) > 0\.01 &&\s*iconRasterFor\(node\) !== null;/,
    reason:
      'мишень лупы появляется только на детальном облачке с отрисованной иконкой-картинкой, подкреплённой вложением; иначе — комментарий (волна 24, требование cff7a443)',
  },
  {
    name: 'волна 24: мишень иконки несёт data-zoom-thought и data-zoom-attachment',
    pattern:
      /hoverIcon\.dataset\['zoomThought'\] = node\.id;\s*hoverIcon\.dataset\['zoomAttachment'\] = attachmentId;/,
    reason:
      'прозрачная мишень иконки помечена data-zoom-thought/data-zoom-attachment, как иконка на карте (волна 24, требование cff7a443)',
  },
  {
    name: 'волна 24: Ctrl на иконке отдаёт наведение лупе (mouseover мишени)',
    pattern: /if \(target === hoverIcon\) target\.dispatchEvent\(new MouseEvent\('mouseover', init\)\);/,
    reason:
      'при нажатии Ctrl над иконкой синтетический mouseover мишени запускает лупу image-zoom, не меняя ядро hover-preview (волна 24, требование cff7a443)',
  },
  {
    name: 'волна 24: previewNew выключает демо-слой, сохраняя подсветку новой мысли',
    pattern:
      /if \(!previewNew\) \{\s*landAllDemo\(\);\s*for \(const i of spawned\) \{\s*const node = nodes\[i\]!;\s*node\.demo = null;\s*node\.playbackNew = true;\s*\}\s*\} else \{/,
    reason:
      'при выключенном «Предварительном показе новых мыслей» мысль появляется сразу в месте вставки (без демо-слоя), но подсветка playbackNew сохраняется (волна 24, требование d32c34cd)',
  },
  {
    name: 'волна 24: setData применяет опцию previewNew',
    pattern: /previewNew = opts\.previewNew !== false;/,
    reason:
      'опция previewNew входит в setData движка; по умолчанию и без поля включена, только явное false выключает (волна 24, требование d32c34cd)',
  },
  {
    name: 'волна 24: probe отдаёт previewNew',
    pattern: /hoveredNodeId,\s*previewNew,/,
    reason: 'снимок probe движка отдаёт текущий режим предпоказа для стенда (волна 24)',
  },
  // Волна 25 (ошибка 56637a57): наполнение облачка по метрикам fillMetricsFor
  // с кэшами и толщина связи с капом по меньшему облачку.
  {
    name: 'облачко: общий кэш замеров measureFillText (волна 25)',
    pattern:
      /export function measureFillText\([\s\S]*?const key = `\$\{fontSpec\}\|\$\{text\}`;[\s\S]*?const cached = measureTextCache\.get\(key\);[\s\S]*?const ctx = measureContext\(\) \?\? fallback \?\? null;[\s\S]*?measureTextCache\.set\(key, width\);/,
    reason:
      'ширина текста наполнения кэшируется общим Map по формуле ключа `${fontSpec}|${text}` (шрифт + текст): на зуме промежуточные кегли не перемеряются повторно, при недоступном offscreen-канвасе меряет fallback (волна 25)',
  },
  {
    name: 'облачко: кэш метрик на узле fillMetricsFor (волна 25)',
    pattern:
      /export function fillMetricsForNode\([\s\S]*?const weight = node\.bold \? '600' : '400';[\s\S]*?const italic = node\.italic \? 'italic ' : '';[\s\S]*?const key = `\$\{node\.title\}\|\$\{Math\.round\(w\)\}\|\$\{Math\.round\(h\)\}\|\$\{weight\}\|\$\{italic\}`;[\s\S]*?if \(node\.textCache\.fillKey === key && node\.textCache\.fill !== null\) \{\s*return node\.textCache\.fill;[\s\S]*?\(text, f\) =>\s*measureFillText\(text, `\$\{italic\}\$\{weight\} \$\{f\}px \$\{fontFamily\}`, measureTextCache, fallback\),[\s\S]*?node\.textCache\.fillKey = key;\s*node\.textCache\.fill = metrics;/,
    reason:
      'на статичной камере и драге метрики наполнения берутся из кэша узла (формула ключа fillKey — `название|round(w)|round(h)|weight|italic`, weight 600/400, italic `italic `) — ноль measureText на кадр; на зуме пересчитывается только дошедшее до отрисовки облачко (волна 25)',
  },
  {
    name: 'облачко: fillMetricsFor пробрасывает fallback ctx (волна 25)',
    pattern:
      /function fillMetricsFor\(\s*node: TimelapseNode,\s*w: number,\s*h: number,\s*fallback\?: CanvasRenderingContext2D \| null,\s*\): CloudFillMetrics \{\s*return fillMetricsForNode\(node, w, h, tokens\.fontFamily, measureTextCache, fallback\);\s*\}/,
    reason:
      'fillMetricsFor передаёт контекст-запасной (ctx отрисовки / measurer экспорта) в fillMetricsForNode: при недоступном offscreen-канвасе меры не нулевые (волна 25, спека §2.2)',
  },
  {
    name: 'облачко: applyNodeDetails сбрасывает кэш метрик наполнения (волна 25)',
    pattern:
      /function applyNodeDetails\(node: TimelapseNode, ref: ThoughtRef\): void \{\s*node\.title = ref\.title;\s*node\.iconAttachmentId = ref\.icon_attachment_id \?\? null;\s*(?:\/\/[^\n]*\n\s*)*node\.textCache\.fillKey = '';\s*node\.textCache\.fill = null;/,
    reason:
      'смена названия/начертания мысли в applyNodeDetails сбрасывает кэш метрик наполнения узла (fillKey/fill) — наполнение пересчитывается по новым деталям (волна 25)',
  },
  {
    name: 'облачко: мишень Ctrl-наведения по метрикам (волна 25)',
    pattern:
      /function updateHoverIcon\(node: TimelapseNode, anchorWidth: number, anchorHeight: number\): boolean \{[\s\S]*?const metrics = cloudFillMetrics\(w, h\);[\s\S]*?const iconCenterX = metrics\.iconCenterX;\s*const left = anchorWidth \/ 2 \+ iconCenterX - metrics\.iconSize \/ 2;/,
    reason:
      'DOM-мишень иконки-вложения переходит на новые метрики наполнения (iconCenterX, iconSize = 0.4h) — совпадает с иконкой холста (волна 25)',
  },
  {
    name: 'облачко: экспорт — метрики fillMetricsFor (волна 25)',
    pattern:
      /function buildExportClouds\(\)[\s\S]*?const metrics = fillMetricsFor\(node, w, h, measurer\);\s*const fontPx = metrics\.fontPx;\s*const lineHeight = metrics\.lineHeight;\s*const iconSize = metrics\.iconSize;\s*const iconX = metrics\.iconLeft;[\s\S]*?const textLeft = w \/ 2 \+ metrics\.textLeft;/,
    reason:
      'снимок облачков ролика использует те же метрики наполнения: иконка от левого края (iconLeft), текст от центра облачка (w/2 + textLeft), кегль/высота строки/позиция из fillMetricsFor (волна 25)',
  },
  {
    name: 'облачко: экспорт — строки и кегль из метрик (волна 25)',
    pattern:
      /function buildExportClouds\(\)[\s\S]*?const lineCount = Math\.max\(1, metrics\.lines\.length\);\s*const blockHeight = lineCount \* lineHeight;[\s\S]*?fontSize: fontPx,\s*fontWeight: node\.bold \? '600' : '400',/,
    reason:
      'композитор ролика получает динамический fontSize/lineHeight/width из fillMetricsFor и переносит тем же wrapTitleLines (волна 25)',
  },
  {
    name: 'облачко: probe — fontTruncated и fillDrawn (волна 25)',
    pattern:
      /function probe\(\): TimelapseProbeSnapshot \| null \{[\s\S]*?const fill = fillMetricsFor\(node, width, height\);[\s\S]*?fontPx: fill\.fontPx,\s*iconPx: fill\.iconSize,\s*maxTextLines: fill\.maxLines,\s*fontTruncated: fill\.truncated,\s*fillDrawn: cloudMode === 'clouds' && cloudDetailFactor\(width\) > 0\.01,/,
    reason:
      'снимок probe отдаёт подобранный кегль, пропорциональную иконку, признак усечения текста (fontTruncated) и реальность отрисовки наполнения (fillDrawn) (волна 25)',
  },
  {
    name: 'связи: толщина по свойствам linkWidthPxAt (волна 25)',
    pattern:
      /function linkWidthPxAt\(link: TimelapseGraphLink, scale: number\): number \{\s*const base = link\.width > 0 \? link\.width : 1;\s*const factor = Math\.max\(1, Math\.min\(3, scale \/ Math\.max\(lastFitZoom, 1e-6\)\)\);\s*return Math\.max\(1, base \* factor\);\s*\}/,
    reason:
      'толщина «по свойствам» B = max(1, W × clamp(scale / max(lastFitZoom, 1e-6), 1, 3)) с явным масштабом — общая для линии, подсветки и probe (волна 25)',
  },
  {
    name: 'связи: итоговая толщина linkScreenWidthFor с капом (волна 25)',
    pattern:
      /function linkScreenWidthFor\(link: TimelapseGraphLink, scale: number\): number \{\s*const base = linkWidthPxAt\(link, scale\);\s*if \(cloudMode === 'points'\) return base;\s*const s = link\.sNode;\s*const t = link\.tNode;\s*return linkScreenWidthPx\(base, s\.cloudHeight \* scale, t\.cloudHeight \* scale\);\s*\}/,
    reason:
      'итоговая экранная толщина связи — linkScreenWidthPx от толщины по свойствам и экранных высот концов; в режиме точек облачков нет — кап не применяется (волна 25)',
  },
  {
    name: 'связи: probe — widthPx/baseWidthPx/capPx (волна 25)',
    pattern:
      /function probe\(\): TimelapseProbeSnapshot \| null \{[\s\S]*?const probeScale = frameScale > 0 \? frameScale : viewScale;[\s\S]*?const baseWidthPx = linkWidthPxAt\(link, probeScale\);[\s\S]*?capPx: null,[\s\S]*?const capPx = Math\.min\(s\.cloudHeight \* probeScale, t\.cloudHeight \* probeScale\) \/ 2;[\s\S]*?widthPx: linkScreenWidthFor\(link, probeScale\),[\s\S]*?links: probeLinks,/,
    reason:
      'probe отдаёт видимые связи кадра с заданной (baseWidthPx) и итоговой (widthPx) экранной толщиной и капом; в точках capPx = null, widthPx = baseWidthPx (волна 25)',
  },
  {
    name: 'кэш замеров: сброс в refreshTheme (волна 25)',
    pattern:
      /refreshTheme\(\) \{\s*appliedThemeKey = themeSignature\(\);[\s\S]*?measureTextCache\.clear\(\);[\s\S]*?node\.textCache\.fillKey = '';\s*node\.textCache\.fill = null;/,
    reason:
      'смена темы/шрифта сбрасывает общий кэш замеров measureTextCache и кэш метрик наполнения на узлах (волна 25)',
  },
  {
    name: 'кэш замеров: сброс в handleResize (волна 25)',
    pattern: /function handleResize\(\): void \{[^}]*viewHeight = h;[^}]*measureTextCache\.clear\(\);/,
    reason:
      'смена ширины окна/DPR сбрасывает общий кэш замеров наполнения measureTextCache (волна 25, арбитраж)',
  },
  {
    name: 'кэш метрик: clear сбрасывает fillKey/fill (волна 25)',
    pattern:
      /clear\(\) \{\s*if \(destroyed\) return;[\s\S]*?for \(const node of nodes\) \{\s*node\.textCache\.fillKey = '';\s*node\.textCache\.fill = null;\s*\}\s*nodes = \[\];/,
    reason:
      'очистка движка сбрасывает кэш метрик наполнения (fillKey/fill) на узлах перед очисткой списка (волна 25)',
  },
  // Волна 31 (ошибка 132656d4): стрелки и обрезка линии упираются в контур
  // пилюли облачка, а не в невидимый прямоугольник габарита.
  {
    name: 'форма конца связи: облачко-пилюля (волна 31)',
    pattern:
      /function linkEndpointShape\(node: TimelapseNode, scale: number\): ArrowEndpointShape \{[\s\S]*?return \{\s*halfWidth: node\.cloudWidth \/ 2,\s*halfHeight: node\.cloudHeight \/ 2,\s*radius: 0,\s*cornerRadius: cloudCornerRadius\(node\.cloudHeight\),\s*\};/,
    reason:
      'форма конца связи облачка — пилюля: полуширина/полувысота и скругление cloudCornerRadius(node.cloudHeight) = половина высоты, те же w/h/radius, что у рисования облачка; в точках — круг точки (волна 31, ошибка 132656d4)',
  },
  {
    name: 'стрелки: остриё на контуре пилюли (волна 31)',
    pattern:
      /const sourceClear = linkEndpointClearance\(source, ux, uy\);\s*const targetClear = linkEndpointClearance\(target, ux, uy\);/,
    reason:
      'геометрия стрелки (остриё и видимая длина) считается linkEndpointClearance по контуру пилюли/точке, а не прямоугольной отсечкой min(halfWidth/|ux|, halfHeight/|uy|) (волна 31, ошибка 132656d4)',
  },
  {
    name: 'подсветка: линия обрезана по контуру пилюли (волна 31)',
    pattern:
      /const sourceClear = linkEndpointClearance\(linkEndpointShape\(s, scale\), ux, uy\);\s*const targetClear = linkEndpointClearance\(linkEndpointShape\(t, scale\), ux, uy\);/,
    reason:
      'подсветка связи на паузе обрезает линию по тому же linkEndpointClearance (контур пилюли), без локальной прямоугольной отсечки (волна 31, ошибка 132656d4)',
  },
];

/** Связи экрана `screens/timelapse/timelapse.ts` с модулями волны 4. */
/** Волна 13 (решение 20 ТП): проекция скрывает неактуальные на границе периода. */
const HIDE_INACTIVE_CHECKS: readonly RequirementCheck[] = [
  {
    name: 'волна 13: опция hideInactive в индексе проекции',
    pattern: /const hideInactive = options\.hideInactive === true;/,
    reason: 'флаг «Скрывать неактуальные мысли» входит в индекс проекции (волна 13)',
  },
  {
    name: 'волна 13: неактуальная мысль скрывается при snapshotApplies',
    pattern:
      /const active = snapshotApplies \? thought\.active : true;[\s\S]*?if \(hideInactive && !active\) continue;/,
    reason: 'мысль скрывается на границе периода — тем же правилом, что и корзина (волна 13)',
  },
  {
    name: 'волна 13: неактуальная связь скрывается по собственной неактуальности',
    pattern:
      /const active = snapshotApplies \? link\.active : true;[\s\S]*?if \(hideInactive && !active\) continue;/,
    reason: 'связь скрывается по собственной неактуальности (волна 13)',
  },
];

/**
 * Волна 16 (ошибка 24bd993c): раскладка имён над мини-облачками в
 * `lib/timelapse/layout.ts` — чистая функция `layoutCloudNames` и её части
 * (прямоугольник, пересечение, «всегда», порядок, предикат видимости); пороги
 * 1000/2000/10 и старые решения волны 14 удалены. Чистота модуля (без DOM)
 * удерживается `PURE_MODULES`.
 */
const CLOUD_NAME_LAYOUT_CHECKS: readonly RequirementCheck[] = [
  {
    name: 'волна 16: высота прямоугольника имени CLOUD_NAME_HEIGHT_PX',
    pattern: /export const CLOUD_NAME_HEIGHT_PX = Math\.round\(CLOUD_NAME_FONT_PX \* 1\.2\);/,
    reason: 'высота прямоугольника имени — одна константа раскладки, экрана и экспорта (волна 16)',
  },
  {
    name: 'волна 16: раскладка имён layoutCloudNames',
    pattern:
      /export function layoutCloudNames\(input: CloudNameLayoutInput\): Map<string, CloudNameLayoutEntry> \{/,
    reason:
      'раскладка имён без перекрытий — чистая функция, общая для экрана, экспорта и probe (волна 16)',
  },
  {
    name: 'волна 16: дебаунс раскладки CLOUD_NAME_LAYOUT_DEBOUNCE_MS = 150',
    pattern: /export const CLOUD_NAME_LAYOUT_DEBOUNCE_MS = 150;/,
    reason: 'дебаунс 150 мс раскладки имён без жеста (волна 16, ревизия 12)',
  },
  {
    name: 'волна 16: дебаунс 150 мс без жеста возвращает предыдущую раскладку',
    pattern:
      /if \(\s*!immediate &&\s*nowMs >= previous\.updatedAtMs &&\s*nowMs - previous\.updatedAtMs < CLOUD_NAME_LAYOUT_DEBOUNCE_MS\s*\) \{\s*if \(cloudNameLayoutStillValid\(previous\.layout, input\)\) return previous;/,
    reason: 'окно дебаунса без жеста удерживает предыдущую раскладку, пока она действительна (волна 16, ревизия 12)',
  },
  {
    name: 'волна 16: запас стабильности CLOUD_NAME_LAYOUT_MARGIN_PX = 12',
    pattern: /export const CLOUD_NAME_LAYOUT_MARGIN_PX = 12;/,
    reason: 'запас включения подавленного имени 12 px (волна 16, ревизия 12)',
  },
  {
    name: 'волна 16: порог движения CLOUD_NAME_LAYOUT_MOTION_EPS_PX = 0.05',
    pattern: /export const CLOUD_NAME_LAYOUT_MOTION_EPS_PX = 0\.05;/,
    reason: 'порог отличия движения раскладки от покоя (волна 16, ревизия 12)',
  },
  {
    name: 'волна 16: допуск перекрытия удалён (ревизия 12)',
    pattern: /^(?![\s\S]*CLOUD_NAME_LAYOUT_TOLERANCE_PX)(?![\s\S]*cloudNameRectsConflict)(?![\s\S]*tolerancePx)/,
    reason: 'допуск перекрытия запрещён: единственный предикат конфликта — строгое cloudNameRectsOverlap (волна 16, ревизия 12)',
  },
  {
    name: 'волна 16: один проход по весу без удержанных и новых',
    pattern: /colliding\.sort\(cloudNameOrder\);\s*for \(const c of colliding\) \{\s*const prev = previous\.get\(c\.id\);/,
    reason: 'кандидаты обрабатываются одним проходом по весу, при конфликте уступает более лёгкий (волна 16, ревизия 12)',
  },
  {
    name: 'волна 16: удержание стороны только при строгом непересечении',
    pattern: /if \(prevPlacement !== null\) \{\s*const keptRect = cloudNameRect\(c, prevPlacement, nameHeight, gapPx\);\s*if \(!occupied\.some\(\(other\) => cloudNameRectsOverlap\(other, keptRect\)\)\)/,
    reason: 'ранее показанное имя держит прежнюю сторону, только если прямоугольник строго не пересекает размещённые (волна 16, ревизия 12)',
  },
  {
    name: 'волна 16: включение нового имени только с запасом',
    pattern: /const withMargin = cloudNameRectWithMargin\(candidateRect, marginPx\);\s*if \(!occupied\.some\(\(other\) => cloudNameRectsOverlap\(other, withMargin\)\)\)/,
    reason: 'новое или подавленное имя включается только при строгом непересечении с запасом marginPx (волна 16, ревизия 12)',
  },
  {
    name: 'волна 16: гистерезис раскладки stabilizeCloudNameLayout',
    pattern:
      /export function stabilizeCloudNameLayout\(\s*input: CloudNameStabilizeInput,\s*\): Map<string, CloudNameLayoutEntry> \{/,
    reason: 'стабильная раскладка по предыдущему кадру — чистая функция с явным previous (волна 16, ревизия 12)',
  },
  {
    name: 'волна 16: адаптер раскладки advanceCloudNameLayout',
    pattern:
      /export function advanceCloudNameLayout\(\s*previous: CloudNameLayoutAdapterState \| null,\s*input: CloudNameLayoutInput,\s*context: CloudNameLayoutAdapterContext,\s*nowMs: number,\s*\): CloudNameLayoutAdapterState \{/,
    reason: 'адаптер дебаунса и жестов раскладки имён — чистая функция (волна 16, ревизия 12)',
  },
  {
    name: 'волна 16: перекрытие в окне дебаунса пересчитывает раскладку',
    pattern: /cloudNameLayoutStillValid\(previous\.layout, input\)\) return previous;\s*const layout = stabilizeCloudNameLayout\(\{\s*\.\.\.input,\s*previous: previous\.layout,\s*marginPx: CLOUD_NAME_LAYOUT_MARGIN_PX,\s*\}\);/,
    reason: 'если предыдущая раскладка перекрылась от движения узлов, пересчёт идёт немедленно (волна 16, ревизия 12)',
  },
  {
    name: 'волна 16: точная раскладка в покое после дебаунса',
    pattern: /const moving = cloudNameGeometryShift\(previous\.geometry, geometry\) > CLOUD_NAME_LAYOUT_MOTION_EPS_PX;\s*if \(!immediate && !moving\) \{\s*return makeCloudNameLayoutAdapterState\(\s*layoutCloudNames\(input\),\s*geometry,\s*false,/,
    reason: 'в покое после окна дебаунса выдаётся точная layoutCloudNames без гистерезиса (волна 16, ревизия 12)',
  },
  {
    name: 'волна 16: прямоугольник имени cloudNameRect',
    pattern:
      /export function cloudNameRect\(\s*candidate: Pick<[\s\S]*?placement: 'above' \| 'below',\s*nameHeight: number = CLOUD_NAME_HEIGHT_PX,\s*gapPx: number = CLOUD_NAME_GAP_PX,\s*\): CloudNameRect \{/,
    reason:
      'геометрия имени (центр по облачку, зазор 2 px сверху/снизу) — одна функция раскладки, экрана и экспорта (волна 16)',
  },
  {
    name: 'волна 16: пересечение прямоугольников cloudNameRectsOverlap',
    pattern:
      /export function cloudNameRectsOverlap\(a: CloudNameRect, b: CloudNameRect\): boolean \{/,
    reason: 'занятость места имени — пересечение прямоугольников имён (волна 16)',
  },
  {
    name: 'волна 16: группа «всегда с именем» cloudNameAlways',
    pattern:
      /export function cloudNameAlways\(candidate: CloudNameCandidate, selectionActive: boolean\): boolean \{/,
    reason: 'наведение, открытая мысль и активный отбор — всегда с именем (волна 16)',
  },
  {
    name: 'волна 16: порядок раскладки cloudNameOrder',
    pattern: /export function cloudNameOrder\(/,
    reason: 'порядок кандидатов: вес по убыванию, при равенстве — id мысли (волна 16)',
  },
  {
    name: 'волна 16: пороги 1000/2000/10 и старые решения удалены',
    pattern:
      /^(?![\s\S]*CLOUD_NAME_HIDE_FROM_COUNT)(?![\s\S]*CLOUD_NAME_HIDE_ALL_FROM_COUNT)(?![\s\S]*CLOUD_NAME_HUB_MIN_DEGREE)(?![\s\S]*cloudNamesMode)(?![\s\S]*cloudNameSuppressed)(?![\s\S]*cloudNameShown)/,
    reason: 'пороги по числу видимых мыслей и ступень степени хаба отменены (волна 16)',
  },
  {
    name: 'волна 16: детальное облачко и малый размер дают size',
    pattern:
      /if \(!Number\.isFinite\(c\.detail\) \|\| c\.detail >= 0\.99\) \{\s*entry\.reason = 'size';\s*continue;\s*\}[\s\S]*?if \(!isAlways && !\(c\.screenWidth >= minWidth\)\) \{\s*entry\.reason = 'size';\s*continue;\s*\}/,
    reason:
      'порог имени — экранная ширина облачка не меньше настройки, детальное облачко без внешнего имени (волна 16)',
  },
  {
    name: 'волна 16: неактивная — inactive, кроме «всегда»',
    pattern:
      /const isAlways = cloudNameAlways\(c, input\.selectionActive\);\s*if \(!isAlways && c\.inactive\) \{\s*entry\.reason = 'inactive';\s*continue;\s*\}/,
    reason: 'неактивная мысль без имени, кроме наведения, открытой и отбора активных (волна 16)',
  },
  {
    name: 'волна 16: занято сверху — под облачком, занято и там — collision',
    pattern:
      /colliding\.sort\(cloudNameOrder\);[\s\S]*?if \(!occupied\.some\(\(rect\) => cloudNameRectsOverlap\(rect, above\)\)\) \{[\s\S]*?placement = 'above';[\s\S]*?const below = cloudNameRect\(c, 'below', nameHeight, gapPx\);[\s\S]*?placement = 'below';[\s\S]*?entry\.shown = false;\s*entry\.placement = 'none';\s*entry\.reason = 'collision';/,
    reason: 'порядок раскладки: сверху, затем снизу, иначе collision (волна 16)',
  },
  {
    name: 'волна 16: предикат видимости cloudSilhouetteInView',
    pattern:
      /export function cloudSilhouetteInView\(\s*screenX: number,\s*screenY: number,\s*screenWidth: number,\s*screenHeight: number,\s*viewWidth: number,\s*viewHeight: number,\s*\): boolean \{/,
    reason: 'пересечение силуэта с холстом — общий чистый предикат для экрана, экспорта и probe',
  },
];

/**
 * Волна 18 (ошибка 37f1b0c7): стрелки направлений связей зависят от масштаба —
 * чистая `linkArrowAlpha` в `lib/timelapse/layout.ts` (минимум детальности
 * облачков-концов: оба ≥ 112 px — полная, 48–112 px — плавное
 * smoothstep-затухание, любой ≤ 48 px — ноль) и её пороги — те же пороги
 * детальности облачка (48/112 px), своих настроек у стрелок нет.
 */
const LINK_ARROW_CHECKS: readonly RequirementCheck[] = [
  {
    name: 'волна 18: альфа стрелки linkArrowAlpha по экранным ширинам концов',
    pattern:
      /export function linkArrowAlpha\(sourceScreenWidthPx: number, targetScreenWidthPx: number\): number \{/,
    reason:
      'альфа стрелки направления связи — чистая функция двух экранных ширин концов, общая для экрана, подсветки, экспорта и probe (волна 18, ошибка 37f1b0c7)',
  },
  {
    name: 'волна 18: альфа стрелки — минимум cloudDetailFactor источника и цели',
    pattern:
      /return Math\.min\(cloudDetailFactor\(sourceScreenWidthPx\), cloudDetailFactor\(targetScreenWidthPx\)\);/,
    reason:
      'альфа стрелки равна минимуму детальности концов: полная при обоих ≥ 112 px, плавное затухание 48–112 px, ноль при любом ≤ 48 px (волна 18, ошибка 37f1b0c7)',
  },
  {
    name: 'волна 18: пороги детальности облачка 48/112 px — пороги стрелки',
    pattern: /export const CLOUD_MINI_MAX_PX = 48;[\s\S]*?export const CLOUD_FULL_MIN_PX = 112;/,
    reason:
      'пороги стрелки 48 и 112 px наследуются от профиля детальности облачка — отдельных настроек у стрелок нет (волна 18)',
  },
];

/**
 * Волна 25 (ошибка 56637a57): наполнение детального облачка пропорционально
 * облачку — `cloudFillMetrics` в `lib/timelapse/layout.ts`: левая четверть
 * ширины — зона иконки, иконка 0.4 высоты, паддинги от высоты, кегль надписи
 * 12..64 шаг 2 по влезанию полного текста (бинарный поиск), длинное имя — 12 px
 * с переносом и многоточием (`truncated`). Фиксированные метрики ревизии 4
 * (кегль 12, иконка 18, паддинги 8/2/1, зазор 4) отменены.
 */
const CLOUD_FILL_CHECKS: readonly RequirementCheck[] = [
  {
    name: 'волна 25: базовый кегль CLOUD_FONT_PX = CLOUD_CHIP_FONT',
    pattern: /export const CLOUD_FONT_PX = CLOUD_CHIP_FONT;/,
    reason: 'минимальный/базовый кегль надписи облачка — 12 px (волна 25)',
  },
  {
    name: 'волна 25: зона иконки CLOUD_ICON_ZONE_RATIO = 0.25',
    pattern: /export const CLOUD_ICON_ZONE_RATIO = 0\.25;/,
    reason: 'левая четверть ширины облачка — зона иконки (волна 25)',
  },
  {
    name: 'волна 25: высота иконки CLOUD_ICON_HEIGHT_RATIO = 0.4',
    pattern: /export const CLOUD_ICON_HEIGHT_RATIO = 0\.4;/,
    reason: 'иконка облачка пропорциональна высоте: 0.4h, без капа (волна 25)',
  },
  {
    name: 'волна 25: кап кегля CLOUD_FONT_MAX_PX = 64 и шаг сетки CLOUD_FONT_STEP_PX = 2',
    pattern: /export const CLOUD_FONT_MAX_PX = 64;[\s\S]*?export const CLOUD_FONT_STEP_PX = 2;/,
    reason: 'кегль надписи — сетка 12..64 шаг 2, кап 64 (волна 25)',
  },
  {
    name: 'волна 25: паддинги наполнения пропорциональны высоте (1/22 и 2/22)',
    pattern:
      /export const CLOUD_TEXT_PAD_Y_RATIO = 1 \/ 22;[\s\S]*?export const CLOUD_TEXT_PAD_RIGHT_RATIO = 2 \/ 22;/,
    reason: 'padTop = round(h/22), padRight = round(2h/22) — как у чипа при h=22 (волна 25)',
  },
  {
    name: 'волна 25: зона иконки iconZoneWidth = w * CLOUD_ICON_ZONE_RATIO',
    pattern: /const iconZoneWidth = w \* CLOUD_ICON_ZONE_RATIO;/,
    reason: 'iconZoneWidth = 0.25w — левая четверть облачка (волна 25)',
  },
  {
    name: 'волна 25: размер иконки iconSize = h * CLOUD_ICON_HEIGHT_RATIO',
    pattern: /const iconSize = h \* CLOUD_ICON_HEIGHT_RATIO;/,
    reason: 'iconSize = 0.4h — квадрат иконки пропорционален высоте облачка (волна 25)',
  },
  {
    name: 'волна 25: центр иконки iconCenterX = -w / 2 + iconZoneWidth / 2',
    pattern: /const iconCenterX = -w \/ 2 \+ iconZoneWidth \/ 2;/,
    reason: 'iconCenterX = −3w/8 — иконка по центру левой зоны (волна 25)',
  },
  {
    name: 'волна 25: левый край текста textLeft = -w / 2 + iconZoneWidth',
    pattern: /const textLeft = -w \/ 2 \+ iconZoneWidth;/,
    reason: 'textLeft = −w/4 — текст начинается сразу за зоной иконки (волна 25)',
  },
  {
    name: 'волна 25: ширина текста maxTextWidth = Math.max(0, w - iconZoneWidth - padRight)',
    pattern: /const maxTextWidth = Math\.max\(0, w - iconZoneWidth - padRight\);/,
    reason: 'зона надписи — 0.75w за вычетом правого паддинга (волна 25)',
  },
  {
    name: 'волна 25: бинарный поиск кегля по сетке 12..64',
    pattern:
      /let lo = 0;\s*let hi = Math\.floor\(\(CLOUD_FONT_MAX_PX - CLOUD_FONT_PX\) \/ CLOUD_FONT_STEP_PX\);\s*while \(lo < hi\) \{\s*const mid = Math\.ceil\(\(lo \+ hi\) \/ 2\);\s*if \(fits\(CLOUD_FONT_PX \+ mid \* CLOUD_FONT_STEP_PX\)\) lo = mid;\s*else hi = mid - 1;\s*\}/,
    reason:
      'максимальный влезающий кегль сетки 12..64 шаг 2 подбирается бинарным поиском (волна 25)',
  },
  {
    name: 'волна 25: не влезает при 12 — 12 px и truncated',
    pattern: /if \(!fits\(CLOUD_FONT_PX\)\) \{\s*fontPx = CLOUD_FONT_PX;\s*truncated = true;\s*\}/,
    reason: 'длинное имя — 12 px с переносом и многоточием, truncated = true (волна 25)',
  },
  {
    name: 'волна 25: полный текст без многоточия проверяется по maxLines(f) (fits)',
    pattern:
      /const full = wrapTitleLines\(normalized, maxTextWidth, measureAt\(f\), Number\.POSITIVE_INFINITY\);\s*return full\.length > 0 && full\.length <= maxLinesFor\(f\);/,
    reason: 'влезание полного текста при кегле f — перенос без многоточия не длиннее maxLines(f) (волна 25)',
  },
  {
    name: 'волна 25: пустой title/нет меры — 12 px и пустые строки',
    pattern:
      /if \(normalized === '' \|\| measure === null\) \{[\s\S]*?fontPx = CLOUD_FONT_PX;[\s\S]*?lines: \[\],\s*truncated: false,/,
    reason: 'без названия или измерителя — базовый кегль 12 и пустые строки, геометрия считается (волна 25)',
  },
  {
    name: 'волна 25: фиксированные константы ревизии 4 удалены',
    pattern:
      /^(?![\s\S]*CLOUD_ICON_PX)(?![\s\S]*CLOUD_PAD_LEFT_PX)(?![\s\S]*CLOUD_PAD_RIGHT_PX)(?![\s\S]*CLOUD_PAD_Y_PX)(?![\s\S]*CLOUD_GAP_PX)/,
    reason:
      'фиксированные экранные метрики наполнения (кегль 12, иконка 18, паддинги 8/2/1, зазор 4) отменены — ревизия 4 не действует (волна 25)',
  },
];

/**
 * Волна 25 (ошибка 56637a57): экранная толщина связи с капом по меньшему
 * облачку на концах — чистая `linkScreenWidthPx` в `lib/timelapse/layout.ts`:
 * `T = max(1, min(B, min(Hs, Ht) / 2))`, нечисловые/≤0 высоты отключают кап.
 */
const LINK_WIDTH_CHECKS: readonly RequirementCheck[] = [
  {
    name: 'волна 25: чистая linkScreenWidthPx(base, sourceHeight, targetHeight)',
    pattern:
      /export function linkScreenWidthPx\(\s*baseScreenWidthPx: number,\s*sourceScreenHeightPx: number,\s*targetScreenHeightPx: number,\s*\): number \{/,
    reason:
      'экранная толщина линии — чистая функция от толщины по свойствам и экранных высот концов, общая для линии, подсветки, экспорта и probe (волна 25, ошибка 56637a57)',
  },
  {
    name: 'волна 25: кап — половина меньшей высоты концов, пол 1 px',
    pattern:
      /return Math\.max\(1, Math\.min\(base, Math\.min\(sourceScreenHeightPx, targetScreenHeightPx\) \/ 2\)\);/,
    reason: 'T = max(1, min(B, min(Hs, Ht) / 2)): линия не толще половины меньшего облачка и не ниже 1 px (волна 25)',
  },
  {
    name: 'волна 25: нечисловые/≤0 высоты отключают кап, base нормализуется к 1',
    pattern:
      /const base =\s*Number\.isFinite\(baseScreenWidthPx\) && baseScreenWidthPx > 0 \? baseScreenWidthPx : 1;[\s\S]*?if \(\s*!Number\.isFinite\(sourceScreenHeightPx\) \|\|\s*!Number\.isFinite\(targetScreenHeightPx\) \|\|\s*!\(sourceScreenHeightPx > 0\) \|\|\s*!\(targetScreenHeightPx > 0\)\s*\) \{\s*return Math\.max\(1, base\);\s*\}/,
    reason:
      'при нечисловых/≤0 высотах концов кап отключается (T = max(1, base)), нечисло/≤0 base → 1 (волна 25)',
  },
];

/**
 * Волна 31 (ошибка 132656d4): конец связи (стрелка и обрезка линии) упирается
 * в контур пилюли облачка, а не в невидимый прямоугольник — чистая
 * `linkEndpointClearance` в `lib/timelapse/layout.ts`: точка — радиус;
 * скруглённый контур (`cornerRadius`, половина высоты) — прямой участок
 * стороны или дуга скругления; `cornerRadius = 0` — прежняя прямоугольная
 * отсечка. Мутация «вернуть прямоугольную отсечку» краснит эти записи и
 * проводку движка (`ENGINE_WIRING_CHECKS`, волна 31).
 */
const LINK_ENDPOINT_CHECKS: readonly RequirementCheck[] = [
  {
    name: 'волна 31: чистая linkEndpointClearance(shape, ux, uy)',
    pattern:
      /export function linkEndpointClearance\(\s*shape: LinkEndpointShape,\s*ux: number,\s*uy: number,\s*\): number \{/,
    reason:
      'обрезка конца связи — чистая функция от формы конца и направления луча, общая для стрелок и подсветки линии (волна 31, ошибка 132656d4)',
  },
  {
    name: 'волна 31: дуга скругления — луч и окружность торца пилюли',
    pattern:
      /const b = ax \* px \+ ay \* py;\s*const disc = b \* b - \(ax \* ax \+ ay \* ay - r \* r\);\s*if \(!\(disc >= 0\)\) return Number\.isFinite\(tSide\) \? tSide : 0;\s*return b \+ Math\.sqrt\(disc\);/,
    reason:
      'луч упирается в дугу углового скругления (пилюля — полукруглые торцы): t = b + √(b² − (ax² + ay² − r²)), а не в угол прямоугольника; точки входа связей ложатся веером по дуге (волна 31)',
  },
  {
    name: 'волна 31: прямоугольная отсечка остаётся только при cornerRadius = 0',
    pattern:
      /const tSide = Math\.min\(tx, ty\);[\s\S]*?if \(!\(r > 0\)\) \{\s*return Number\.isFinite\(tSide\) \? tSide : 0;\s*\}/,
    reason:
      'прямой участок стороны габарита — сторона пилюли; без скругления (cornerRadius = 0) — прежняя прямоугольная отсечка (волна 31)',
  },
  {
    name: 'волна 31: луч выходит через сторону габарита или дугу скругления',
    pattern:
      /if \(tSide \* px <= ax \+ 1e-9 \|\| tSide \* py <= ay \+ 1e-9\) \{\s*return Number\.isFinite\(tSide\) \? tSide : 0;\s*\}/,
    reason:
      'луч выходит через прямой участок стороны (tSide) или через дугу скругления — разграничение по (ax, ay) = (halfWidth − r, halfHeight − r) (волна 31)',
  },
];

const SCREEN_WIRING_CHECKS: readonly RequirementCheck[] = [
  {
    name: 'createTimelapseEngine',
    pattern: /createTimelapseEngine\(/,
    reason: 'экран собирает адаптер движка force-graph',
  },
  {
    name: 'атрибут data-timelapse-engine force-graph',
    pattern: /engine === null \? 'none' : engine\.available \? 'force-graph' : 'unavailable'/,
    reason: 'атрибут стенда отражает движок force-graph (ревизия 24.12.2026)',
  },
  {
    name: 'buildTimelapseIndex',
    pattern: /buildTimelapseIndex\(/,
    reason: 'кадр строится клиентской проекцией истории (решение 4)',
  },
  {
    name: 'волна 13: экран передаёт hideInactive в индекс',
    pattern:
      /index = buildTimelapseIndex\(filtered, \{[\s\S]*?hideInactive: saved\.hideInactive,/,
    reason: 'экран передаёт опцию «Скрывать неактуальные мысли» в проекцию (волна 13)',
  },
  {
    name: 'волна 13: смена опции пересобирает данные и раскладку',
    pattern:
      /const hideInactiveChanged = saved\.hideInactive !== next\.hideInactive;[\s\S]*?hideInactive: next\.hideInactive,[\s\S]*?applyEngineData\([\s\S]*?hideInactiveChanged \? 'filter' : 'scale'/,
    reason: 'смена опции применяется сразу: пересборка индекса и кадра с новой видимостью (волна 13)',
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
    reason: 'без записи периода клик открывает мысль обычным образом, как на карте (ревизия 6)',
  },
  {
    name: 'клик без записи периода — обычное открытие',
    pattern: /else openThoughtInEditor\(thoughtId\);/,
    reason: 'без записей дня в выбранном периоде вкладка «Дневник» не навязывается (ревизия 6)',
  },
  {
    name: 'текущая мысль: currentThoughtId',
    pattern: /engine\?\.setCurrentThought\(currentThoughtId\(\)\)/,
    reason: 'открытая в редакторе мысль помечается на таймлапсе как текущая (ревизия 6)',
  },
  {
    name: 'живой визуал: visualThoughtIds → refreshThoughts',
    pattern: /const visualIds = update\.visualThoughtIds;[\s\S]*?engine\?\.refreshThoughts\(visualIds\)/,
    reason: 'правки названия/цветов/типа/иконки видны на схеме сразу (ревизия 6)',
  },
  {
    name: 'кнопка «Вписать сеть»: только иконка maximize',
    pattern: /icon:\s*svgIcon\('maximize'\)/,
    reason:
      'кнопка «Вписать сеть» — только иконка maximize фасада lib/ui, подпись во всплывающей подсказке (ревизия 6; волна 8, решение 7 ТП)',
  },
  {
    name: 'кнопка «Вписать сеть»: fitNetwork',
    pattern: /engine\?\.fitNetwork\(\)/,
    reason: 'кнопка «Вписать сеть» вписывает видимую сеть в область холста (ревизия 6)',
  },
  {
    name: 'ключ timelapse.action.fitNetwork',
    pattern: /t\('timelapse\.action\.fitNetwork'\)/,
    reason: 'подпись кнопки «Вписать сеть» — из словаря (ревизия 6)',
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
    name: 'поиск открывает выбранную мысль по правилам клика',
    pattern: /openThoughtByClickRules\(target\.thoughtId\)/,
    reason:
      'выбранная в поиске мысль становится текущей и открывается в редакторе (дневник периода — на вкладке «Дневник») (волна 9, 24bd993c)',
  },
  {
    name: 'двойной клик по облачку — карта мыслей с мыслью в фокусе',
    pattern: /doubleClickFocusOnMap\(thoughtId\)/,
    reason:
      'двойной клик по облачку активирует вид «Карта мыслей» и ставит мысль в фокус общим путём фабрики (волна 10, 24bd993c)',
  },
  {
    name: 'strip.setSkipping',
    pattern: /strip\.setSkipping\(/,
    reason: 'пропуск пустого промежутка показывает плашку «Перемотка…» (d5e7d388)',
  },
  {
    name: 'onWebglUnavailable',
    pattern: /onWebglUnavailable:\s*\(\)\s*=>\s*\{/,
    reason: 'экран показывает единственное уведомление — недоступность запуска движка (ревизия 97be1611, 24bd993c)',
  },
  {
    name: 'setWebglUnavailable',
    pattern: /function setWebglUnavailable\(\): void \{/,
    reason: 'уведомление о недоступности движка показывается и отражается атрибутом',
  },
  {
    name: 'ключ timelapse.engine.unavailable',
    pattern: /t\('timelapse\.engine\.unavailable'\)/,
    reason: 'текст уведомления — единственный ключ таймлапса в словарях (ревизия 24.12.2026)',
  },
  {
    name: 'атрибут data-timelapse-webgl-unavailable',
    pattern: /setAttribute\('data-timelapse-webgl-unavailable', webglUnavailable \? 'true' : 'false'\)/,
    reason: 'состояние недоступности движка отражается атрибутом экрана',
  },
  {
    name: 'время-полоса: кнопки Старт/Стоп и записи у полосы',
    pattern: /onPlayToggle:\s*\(\) => \{[\s\S]*?togglePlay\(\);[\s\S]*?onRecordToggle:\s*\(pressed\) => \{[\s\S]*?handleRecordToggle\(pressed\);/,
    reason: 'кнопки Старт/Стоп и записи вынесены к полосе времени (ревизия 6)',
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
  {
    name: 'волна 16: экран передаёт настройки имён и признак отбора в движок',
    pattern:
      /minNameWidthPx: saved\.minNameWidthPx,\s*maxNameWidthPx: saved\.maxNameWidthPx,\s*selectionActive: appliedFilter !== null,/,
    reason:
      'настройки имён и активный отбор входят в setData движка без перезагрузки данных (волна 16)',
  },
  {
    name: 'волна 16: «Применить» копирует настройки имён в состояние',
    pattern: /minNameWidthPx: next\.minNameWidthPx,\s*maxNameWidthPx: next\.maxNameWidthPx,/,
    reason: '«Применить» сохраняет настройки имён в ui_state (волна 16)',
  },
  {
    name: 'волна 16: смена настроек имён не пересобирает раскладку',
    pattern: /linkFilterChanged \|\| periodChanged \|\| hideInactiveChanged \? 'filter' : 'scale'/,
    reason:
      'настройки имён не меняют причину перезагрузки данных — раскладка облачков сохраняется (волна 16)',
  },
  {
    name: 'волна 24: экран передаёт previewNew в setData движка',
    pattern: /selectionActive: appliedFilter !== null,\s*previewNew: saved\.previewNew,/,
    reason:
      'настройка «Предварительный показ новых мыслей» передаётся движку в setData (волна 24, требование d32c34cd)',
  },
  {
    name: 'волна 24: «Применить» сохраняет previewNew в состоянии экрана',
    pattern: /showDiary: next\.showDiary,\s*previewNew: next\.previewNew !== false,/,
    reason:
      '«Применить» копирует previewNew в состояние экрана и ui_state; только явное false выключает (волна 24, требование d32c34cd)',
  },
  {
    name: 'волна 24: currentSettings передаёт previewNew в диалог',
    pattern: /showDiary: saved\.showDiary,\s*previewNew: saved\.previewNew,/,
    reason:
      'диалог настроек получает текущее значение «Предварительного показа новых мыслей» (волна 24, требование d32c34cd)',
  },
];

/** Иконки таймлапса фасада `lib/ui/icon.ts` (ревизия 6). */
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
    name: 'импорт SkipBack',
    pattern: /import \{[\s\S]*?\bSkipBack\b[\s\S]*?\} from 'lucide';/,
    reason: 'кнопка «в начало» — Lucide SkipBack в фасаде (ревизия 6)',
  },
  {
    name: 'импорт SkipForward',
    pattern: /import \{[\s\S]*?\bSkipForward\b[\s\S]*?\} from 'lucide';/,
    reason: 'кнопка «в конец» — Lucide SkipForward в фасаде (ревизия 6)',
  },
  {
    name: 'импорт Video',
    pattern: /import \{[\s\S]*?\bVideo\b[\s\S]*?\} from 'lucide';/,
    reason: 'переключатель записи — Lucide Video в фасаде (ревизия 6)',
  },
  {
    name: 'импорт Maximize',
    pattern: /import \{[\s\S]*?\bMaximize\b[\s\S]*?\} from 'lucide';/,
    reason: 'кнопка «Вписать сеть» — Lucide Maximize в фасаде (ревизия 6)',
  },
  {
    name: 'импорт Camera',
    pattern: /import \{[\s\S]*?\bCamera\b[\s\S]*?\} from 'lucide';/,
    reason: 'кнопка «Скриншот» — Lucide Camera в фасаде (волна 24, требование 44ab45ce)',
  },
  {
    name: 'имена IconName',
    pattern: /\|\s*'play'\s*\n\s*\|\s*'stop'\s*\n\s*\|\s*'skip-back'\s*\n\s*\|\s*'skip-forward'\s*\n\s*\|\s*'video'\s*\n\s*\|\s*'maximize'\s*\n\s*\|\s*'camera';/,
    reason: 'имена play/stop/skip-back/skip-forward/video/maximize/camera объявлены в IconName фасада',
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
  {
    name: 'CHROME_ICONS skip-back',
    pattern: /'skip-back':\s*SkipBack,/,
    reason: 'CHROME_ICONS отображает skip-back на Lucide SkipBack (ревизия 6)',
  },
  {
    name: 'CHROME_ICONS skip-forward',
    pattern: /'skip-forward':\s*SkipForward,/,
    reason: 'CHROME_ICONS отображает skip-forward на Lucide SkipForward (ревизия 6)',
  },
  {
    name: 'CHROME_ICONS video',
    pattern: /video:\s*Video,/,
    reason: 'CHROME_ICONS отображает video на Lucide Video (ревизия 6)',
  },
  {
    name: 'CHROME_ICONS maximize',
    pattern: /maximize:\s*Maximize,/,
    reason: 'CHROME_ICONS отображает maximize на Lucide Maximize (ревизия 6)',
  },
  {
    name: 'CHROME_ICONS camera',
    pattern: /camera:\s*Camera,/,
    reason: 'CHROME_ICONS отображает camera на Lucide Camera (волна 24, требование 44ab45ce)',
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
    reason: 'совместимая проверка среды detectWebGL2 в budget.ts (движок Canvas 2D её не требует)',
  },
];

/** CSS-правила слоёв canvas-рендера и уведомления `styles/screens/timelapse.css`. */
const CSS_CHECKS: readonly RequirementCheck[] = [
  {
    name: 'корень холста',
    pattern: /\.timelapse-canvas\s*\{[^}]*position:\s*absolute;[^}]*\}/s,
    reason: 'холст движка накрывает область канвы (z-index 1)',
  },
  {
    name: 'полотно canvas движка',
    pattern: /\.timelapse-graph canvas\s*\{[^}]*display:\s*block;[^}]*\}/s,
    reason: 'Canvas 2D движка force-graph — единственный слой облачков и линий (ревизия 24.12.2026)',
  },
  {
    name: 'подпись связи поверх полотна',
    pattern: /\.timelapse-link-label\s*\{[^}]*position:\s*absolute;[^}]*\}/s,
    reason: 'подпись типа связи — DOM-слой поверх полотна (09eba8ab)',
  },
  {
    name: 'якорь Ctrl-наведения прозрачен и не перехватывает жесты без Ctrl',
    pattern:
      /\.timelapse-hover-anchor\s*\{[^}]*pointer-events:\s*none;[^}]*\}[\s\S]*?\.timelapse-hover-anchor--active\s*\{[^}]*pointer-events:\s*auto;[^}]*\}/s,
    reason: 'якорь предпросмотра активен только при зажатом Ctrl над облачком (волна 10, 24bd993c)',
  },
  {
    name: 'заглушка над холстом',
    pattern: /\.timelapse-view \.canvas-empty\s*\{[^}]*z-index:\s*2;[^}]*\}/s,
    reason: 'заглушка/подсказка показывается над холстом, пока нет кадра',
  },
  {
    name: 'скрытое уведомление о недоступности движка',
    pattern: /\.timelapse-webgl-notice\.hidden\s*\{[^}]*display:\s*none;[^}]*\}/s,
    reason: 'единственное уведомление о недоступности движка скрывается классом hidden',
  },
  {
    name: 'волна 24: мишень иконки-вложения прозрачна и ловит курсор',
    pattern:
      /\.timelapse-hover-anchor-icon\s*\{[^}]*position:\s*absolute;[^}]*opacity:\s*0;[^}]*pointer-events:\s*auto;[^}]*\}/s,
    reason:
      'прозрачная картинка-мишень поверх иконки детального облачка ловит Ctrl-наведение для лупы (волна 24, требование cff7a443)',
  },
];

/** Словари, в которых обязан быть ключ уведомления таймлапса. */
const BUDGET_LOCALE_FILES: readonly string[] = ['ru.ts', 'en.ts', 'zh.ts'];

/** Ключи уведомления таймлапса (ревизия 24.12.2026: единственное — недоступность запуска движка). */
const BUDGET_LOCALE_KEYS: readonly string[] = ['timelapse.engine.unavailable'];

/** Ключи удалённых предупреждений о медленности (их не должно быть в словарях). */
const REMOVED_TIMELAPSE_LOCALE_PREFIX = 'timelapse.budget.';

// ---------------------------------------------------------------------------
// Чистые детекторы
// ---------------------------------------------------------------------------

/** Код без комментариев: запреты проверяются по коду, а не по пояснениям. */
function stripCodeComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

/** Рантайм-импорт движка force-graph: статический или динамический (типовой `import type` не считается). */
const RUNTIME_ENGINE_IMPORT =
  /import\s+(?!type\s)[^;]*?from\s+['"]force-graph['"]|import\s*\(\s*['"]force-graph['"]\s*\)/;

/**
 * Нарушения границ модулей волны 4: единственный рантайм-импортёр force-graph
 * и создатель ForceGraph — engine.ts; прочие модули движок напрямую не
 * импортируют; чистые модули не обращаются к DOM, движку и electron. Ветки:
 * пустая карта файлов, пустая линия чистых модулей, engine не прочитан, нет
 * импорта force-graph, нет new ForceGraph, прямой импорт force-graph вне
 * engine, DOM в чистом модуле, движок/electron в чистом модуле, чисто.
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
    if (!RUNTIME_ENGINE_IMPORT.test(engineCode)) {
      problems.push(`${ENGINE_FILE} не импортирует движок force-graph`);
    }
    if (!/new ForceGraph(?:Ctor)?(?:<[^>]*>)?\(/.test(engineCode)) {
      problems.push(`${ENGINE_FILE} не создаёт ForceGraph движка force-graph`);
    }
  }
  for (const [key, text] of files) {
    if (key === ENGINE_FILE) continue;
    if (RUNTIME_ENGINE_IMPORT.test(stripCodeComments(text))) {
      problems.push(
        `${key}: движок force-graph импортируется напрямую — только через engine.ts`,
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
    if (RUNTIME_ENGINE_IMPORT.test(code) || /from\s+['"]electron['"]/.test(code)) {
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

/** Гейт имени: detail < 0.99, место — из раскладки кадра nameLayoutLastFrame. */
const CLOUD_NAME_PAINT_GATE =
  /if \(detail < 0\.99\) \{[\s\S]*?const placement = nameLayoutLastFrame\.get\(node\.id\)\?\.placement \?\? 'none';\s*if \(placement !== 'none'\) \{\s*ctx\.globalAlpha = baseAlpha \* \(1 - detail\);\s*drawCloudName\(ctx, node, w, h, placement\);\s*\}\s*\}/;
/** Раскладка имён после тика симуляции (ensureNameLayoutFrame): адаптер с дебаунсом/гистерезисом (ревизия 12). */
const CLOUD_NAME_POST_LAYOUT =
  /function ensureNameLayoutFrame\(ctx: CanvasRenderingContext2D, scaleNow: number\): void \{[\s\S]*?if \(nameLayoutFrameComputed\) return;\s*nameLayoutFrameComputed = true;[\s\S]*?zoomTy = origin\.y;[\s\S]*?nameLayoutState = advanceCloudNameLayout\(\s*nameLayoutState,\s*\{\s*candidates: buildNameCandidates\([^)]*\),\s*minNameWidthPx,\s*selectionActive,\s*cloudMode,\s*nameHeight: CLOUD_NAME_HEIGHT_PX,\s*gapPx: CLOUD_NAME_GAP_PX,\s*\},\s*\{\s*cameraX: zoomTx,\s*cameraY: zoomTy,\s*scale: scaleNow,\s*hoveredId: hoveredNodeId,\s*openId: currentThoughtId,\s*dragActive: dragBoost,\s*maxNameWidthPx,\s*\},\s*frameNow,\s*\);\s*nameLayoutLastFrame = nameLayoutState\.layout;\s*nodesInViewLastFrame = countCloudsInView\(/;
/** Раскладка считается до отрисовки узлов: из nodeCanvasObject и запасным путём в afterRender. */
const CLOUD_NAME_POST_CALL =
  /\.nodeCanvasObject\(\(node, ctx, scaleNow\) => \{\s*ensureNameLayoutFrame\(ctx, scaleNow\);\s*paintNodeObject\(node, ctx, scaleNow, node\.id === hoveredNodeId\);\s*\}\)/;
const CLOUD_NAME_AFTER_FALLBACK =
  /function afterRender\(ctx: CanvasRenderingContext2D, scaleNow: number\): void \{\s*viewScale = scaleNow;\s*ensureNameLayoutFrame\(ctx, scaleNow\);/;
/** Сброс кадра в onRenderFramePre: счётчик надписей и флаг расчёта раскладки до тика. */
const CLOUD_NAME_PRE_RESET =
  /\.onRenderFramePre\(\(ctx, scaleNow\) => \{[\s\S]*?namesDrawnLastFrame = 0;\s*namesDrawnIds\.clear\(\);[\s\S]*?nameLayoutFrameComputed = false;\s*\}\)/;
/** Финальный кадр покоя: условие гистерезиса и requestRedraw(); внутри одного блока (ревизия 12). */
const CLOUD_NAME_PRE_SETTLE =
  /if \(\s*nameLayoutState !== null &&\s*nameLayoutState\.hysteresisActive &&\s*now >= nameLayoutState\.updatedAtMs &&\s*now - nameLayoutState\.updatedAtMs >= CLOUD_NAME_LAYOUT_DEBOUNCE_MS\s*\) \{\s*requestRedraw\(\);\s*\}/;
/** Тело прохода счёта видимых мыслей (закрывающая скобка функции — 2 пробела). */
const CLOUD_NAME_COUNT_FN = /function countCloudsInView\([\s\S]*?\n {2}\}/;
/** Кэш ширины имени: ключ включает настройку максимальной ширины подписи. */
const CLOUD_NAME_CACHE_KEY = /const key = `\$\{node\.title\}\|\$\{maxNameWidthPx\}`;/;
/** Экспорт: кандидаты имён строятся с hovered=false и признаком открытой мысли. */
const CLOUD_NAME_EXPORT_CANDIDATES =
  /function buildExportClouds\([\s\S]*?hovered: false,\s*open: currentThoughtId === node\.id,/;
/** Экспорт: та же стабилизация stabilizeCloudNameLayout по предыдущему кадру ролика. */
const CLOUD_NAME_EXPORT_LAYOUT =
  /const exportNameLayout = stabilizeCloudNameLayout\(\{\s*candidates: exportCandidates,\s*minNameWidthPx,\s*selectionActive,\s*cloudMode: 'clouds',\s*nameHeight: CLOUD_NAME_HEIGHT_PX,\s*gapPx: CLOUD_NAME_GAP_PX,\s*previous: exportNameLayoutState,\s*marginPx: CLOUD_NAME_LAYOUT_MARGIN_PX,\s*\}\);/;
/** Экспорт: имя над/под мини-облачком по placement раскладки. */
const CLOUD_NAME_EXPORT_PLACEMENT =
  /const entry = exportNameLayout\.get\(node\.id\);\s*const shownName = entry !== undefined && entry\.placement !== 'none';[\s\S]*?entry\?\.placement === 'below'\s*\?\s*h \+ CLOUD_NAME_GAP_PX\s*:\s*-\(lineHeight \+ CLOUD_NAME_GAP_PX\)/;
/** probe(): настройки имён, признак отбора, нарисованные надписи и наведение. */
const CLOUD_NAME_PROBE_FIELDS =
  /minNameWidthPx,\s*maxNameWidthPx,\s*selectionActive,\s*namesDrawn: namesDrawnLastFrame,\s*hoveredNodeId,/;
/** probe(): поузловые inView/state/nameShown/namePlacement/nameSuppressReason. */
const CLOUD_NAME_PROBE_NODE =
  /inView,\s*state: inactive \? 'inactive' : 'active',\s*nameShown,\s*namePlacement,\s*nameSuppressReason,/;
/** probe(): результат имени берётся из раскладки кадра nameLayoutLastFrame. */
const CLOUD_NAME_PROBE_ENTRY =
  /const nameEntry = nameLayoutLastFrame\.get\(node\.id\);\s*const nameShown = nameEntry\?\.shown === true;\s*const namePlacement: CloudNamePlacement = nameEntry\?\.placement \?\? 'none';\s*const nameSuppressReason: CloudNameSuppressReason \| null = nameEntry\?\.reason \?\? null;/;
/** setData: настройки имён и признак отбора применяются без перезагрузки данных. */
const CLOUD_NAME_SETDATA =
  /minNameWidthPx = clampMinNameWidthPx\(opts\.minNameWidthPx \?\? minNameWidthPx\);\s*maxNameWidthPx = clampMaxNameWidthPx\(opts\.maxNameWidthPx \?\? maxNameWidthPx\);\s*selectionActive = opts\.selectionActive === true;/;
/** setData: смена данных сбрасывает стабилизацию имён (первый кадр — точная раскладка, ревизия 12). */
const CLOUD_NAME_SETDATA_RESET =
  /setData\(nextIndex, opts\) \{[\s\S]*?nameLayoutState = null;\s*exportNameLayoutState = null;[\s\S]*?if \(graph === null \|\| !ready\) return;/;
/** setPosition: ручная смена даты сбрасывает стабилизацию экранных имён (ревизия 12). */
const CLOUD_NAME_SETPOSITION_RESET =
  /setPosition\(ms\) \{\s*if \(destroyed \|\| index === null\) return;\s*positionMs = ms;[\s\S]*?nameLayoutState = null;\s*if \(graph === null \|\| !ready\) return;/;
/** clear: очистка сбрасывает стабилизацию экранных и экспортных имён (ревизия 12). */
const CLOUD_NAME_CLEAR_RESET =
  /clear\(\) \{\s*if \(destroyed\) return;[\s\S]*?nameLayoutState = null;\s*exportNameLayoutState = null;\s*nameLayoutLastFrame = new Map\(\);/;
/** beginExportRecording: первый кадр ролика — точная раскладка экспортных имён (ревизия 12). */
const CLOUD_NAME_BEGIN_EXPORT_RESET =
  /beginExportRecording\(\) \{\s*exportNameLayoutState = null;\s*\}/;
/** export-recorder: начало записи вызывает beginExportRecording движка (ревизия 12). */
const CLOUD_NAME_RECORDER_BEGIN =
  /options\.engine\.beginExportRecording\?\.\(\);\s*const first = options\.engine\.exportSnapshot\(\);/;
/** Фикстура export-recorder.ts волны 16: начало записи зовёт beginExportRecording движка. */
const CLOUD_NAME_GOOD_RECORDER = [
  'options.engine.beginExportRecording?.();',
  'const first = options.engine.exportSnapshot();',
].join('\n');
/** Счётчик namesDrawn — уникальные мысли за кадр. */
const CLOUD_NAME_UNIQUE_COUNTER =
  /if \(!namesDrawnIds\.has\(node\.id\)\) \{\s*namesDrawnIds\.add\(node\.id\);\s*namesDrawnLastFrame \+= 1;\s*\}/;

/**
 * Нарушения проводки раскладки имён над мини-облачками (волна 16, ошибка
 * 24bd993c): раскладка считается чистой `layoutCloudNames` раз на кадр до
 * обхода узлов, paintCloud рисует имя только по её placement, экспорт и
 * `probe()` используют ту же функцию, кэш ширины ключуется настройкой,
 * `setData` применяет настройки и признак отбора, старые пороги волны 14 не
 * вернулись. Ветки: нет раскладки; отменённые решения; гейт paintCloud; число
 * вызовов drawCloudName; раскладка в onRenderFramePre; graph2ScreenCoords в
 * проходе счёта; проход без предиката; счёт не найден; ключ кэша; кандидаты
 * экспорта; раскладка экспорта; placement экспорта; probe без полей; probe без
 * записи раскладки; setData без настроек; setData без сброса; setPosition без
 * сброса; clear без сброса; beginExportRecording без сброса; recorder без вызова
 * beginExportRecording; namesDrawn без уникальности; чисто.
 */
function cloudNameWiringViolations(
  engineText: string,
  recorderText: string = CLOUD_NAME_GOOD_RECORDER,
): string[] {
  const code = stripCodeComments(engineText);
  const recorderCode = stripCodeComments(recorderText);
  const problems: string[] = [];
  if (!/stabilizeCloudNameLayout\(/.test(code)) {
    problems.push(
      'engine.ts не обращается к стабилизации раскладки имён stabilizeCloudNameLayout',
    );
  }
  if (/cloudNameSuppressed\(|cloudNamesMode\(|cloudNameShown\(|CLOUD_NAME_HIDE_/.test(code)) {
    problems.push(
      'engine.ts хранит отменённые пороги/решения волны 14 (cloudNameSuppressed/cloudNamesMode/cloudNameShown/CLOUD_NAME_HIDE_*)',
    );
  }
  if (!CLOUD_NAME_PAINT_GATE.test(code)) {
    problems.push('paintCloud: drawCloudName не под гейтом раскладки при detail < 0.99');
  }
  const drawCalls = (code.match(/\bdrawCloudName\(/g) ?? []).length;
  if (drawCalls !== 2) {
    problems.push(`drawCloudName: вызовов ${drawCalls} вместо одного в paintCloud под гейтом`);
  }
  if (
    !CLOUD_NAME_POST_LAYOUT.test(code) ||
    !CLOUD_NAME_POST_CALL.test(code) ||
    !CLOUD_NAME_AFTER_FALLBACK.test(code) ||
    !CLOUD_NAME_PRE_RESET.test(code)
  ) {
    problems.push(
      'раскладка имён не считается после тика симуляции (ensureNameLayoutFrame) до отрисовки узлов; сброс кадра в onRenderFramePre не найден',
    );
  }
  if (!/advanceCloudNameLayout\(/.test(code)) {
    problems.push(
      'раскладка имён в адаптере не проходит дебаунс/стабилизацию advanceCloudNameLayout (ревизия 12)',
    );
  }
  if (!CLOUD_NAME_PRE_SETTLE.test(code)) {
    problems.push(
      'нет финального кадра покоя: условие гистерезиса и requestRedraw(); не связаны одним блоком (ревизия 12)',
    );
  }
  const countBody = CLOUD_NAME_COUNT_FN.exec(code)?.[0] ?? '';
  if (countBody === '') {
    problems.push('countCloudsInView не найдена');
  } else {
    if (/graph2ScreenCoords\(/.test(countBody)) {
      problems.push(
        'countCloudsInView зовёт graph2ScreenCoords на мысль — нужен проход по трансляции камеры',
      );
    }
    if (!/cloudSilhouetteInView\(/.test(countBody)) {
      problems.push('countCloudsInView не использует общий предикат cloudSilhouetteInView');
    }
  }
  if (!CLOUD_NAME_CACHE_KEY.test(code)) {
    problems.push('кэш ширины имени не ключуется настройкой maxNameWidthPx');
  }
  if (!CLOUD_NAME_EXPORT_CANDIDATES.test(code)) {
    problems.push('buildExportClouds не строит кандидатов имён с hovered=false и открытой мыслью');
  }
  if (!CLOUD_NAME_EXPORT_LAYOUT.test(code)) {
    problems.push(
      'buildExportClouds не применяет stabilizeCloudNameLayout по предыдущему кадру ролика с настройками и признаком отбора',
    );
  }
  if (!CLOUD_NAME_EXPORT_PLACEMENT.test(code)) {
    problems.push('buildExportClouds не ставит имя над/под мини-облачком по placement раскладки');
  }
  if (!CLOUD_NAME_PROBE_FIELDS.test(code) || !CLOUD_NAME_PROBE_NODE.test(code)) {
    problems.push(
      'probe() не отдаёт настройки имён/отбор/namesDrawn/hoveredNodeId и поузловые nameShown/namePlacement/nameSuppressReason',
    );
  }
  if (!CLOUD_NAME_PROBE_ENTRY.test(code)) {
    problems.push(
      'probe().nameShown/namePlacement/nameSuppressReason не берутся из раскладки кадра nameLayoutLastFrame',
    );
  }
  if (!CLOUD_NAME_SETDATA.test(code)) {
    problems.push(
      'setData не применяет minNameWidthPx/maxNameWidthPx/selectionActive без перезагрузки данных',
    );
  }
  if (!CLOUD_NAME_SETDATA_RESET.test(code)) {
    problems.push(
      'setData не сбрасывает стабилизацию раскладки имён при смене данных (ревизия 12)',
    );
  }
  if (!CLOUD_NAME_SETPOSITION_RESET.test(code)) {
    problems.push(
      'setPosition не сбрасывает nameLayoutState — ручная смена даты начинает с неточного кадра (ревизия 12)',
    );
  }
  if (!CLOUD_NAME_CLEAR_RESET.test(code)) {
    problems.push('clear не сбрасывает nameLayoutState/exportNameLayoutState (ревизия 12)');
  }
  if (!CLOUD_NAME_BEGIN_EXPORT_RESET.test(code)) {
    problems.push(
      'beginExportRecording не сбрасывает exportNameLayoutState — первый кадр ролика не точный (ревизия 12)',
    );
  }
  if (!CLOUD_NAME_RECORDER_BEGIN.test(recorderCode)) {
    problems.push(
      'export-recorder: startTimelapseRecording не вызывает engine.beginExportRecording — раскладка имён ролика не начинается с чистого листа (ревизия 12)',
    );
  }
  if (!CLOUD_NAME_UNIQUE_COUNTER.test(code)) {
    problems.push('namesDrawn не считает уникальные мысли за кадр');
  }
  const namesFn = code.indexOf('function buildNameCandidates(');
  const demoStart =
    namesFn >= 0 ? code.indexOf('if (node.demo !== null && isDemoActive(node, at)) {', namesFn) : -1;
  const demoWidthPos =
    demoStart >= 0 ? code.indexOf('screenWidth = node.cloudWidth * scaleNow;', demoStart) : -1;
  const demoVisualPos =
    demoStart >= 0 ? code.indexOf('screenWidth = visual.width;', demoStart) : -1;
  const demoInViewPos =
    demoStart >= 0 ? code.indexOf('inView = cloudSilhouetteInView(', demoStart) : -1;
  if (
    namesFn < 0 ||
    demoStart < 0 ||
    demoWidthPos < 0 ||
    demoVisualPos >= 0 ||
    demoInViewPos < 0 ||
    demoInViewPos < demoWidthPos
  ) {
    problems.push('демо-мысль: ширина имени не по cloudWidth × zoom (ревизия 7)');
  }
  return problems;
}

/** Альфа стрелки связи на масштабе — helper движка по экранным ширинам концов (волна 18). */
const LINK_ARROW_ALPHA_FN =
  /function arrowAlphaFor\(link: TimelapseGraphLink, scaleNow: number\): number \{\s*const scale = arrowScale\(scaleNow\);\s*return linkArrowAlpha\(link\.sNode\.cloudWidth \* scale, link\.tNode\.cloudWidth \* scale\);\s*\}/;
/** Обычный путь: стрелка с альфой по детальности концов (волна 18). */
const LINK_ARROW_ORDINARY_CALL =
  /drawLinkArrow\(link, ctx, scaleNow, link\.color, arrowAlphaFor\(link, scaleNow\)\);/;
/** Подсветка --warn: та же альфа по детальности концов (волна 18). */
const LINK_ARROW_HIGHLIGHT_CALL =
  /drawLinkArrow\(link, ctx, scaleNow, warnCss, arrowAlphaFor\(link, scaleNow\)\);/;
/** Нулевая альфа — стрелка не рисуется вовсе (не прозрачный треугольник, волна 18). */
const LINK_ARROW_ZERO_GATE = /if \(!\(alpha > LINK_ARROW_MIN_ALPHA\)\) return;/;
/** Альфа применяется к заполнению стрелки под save/restore (волна 18). */
const LINK_ARROW_PAINT_ALPHA = /ctx\.save\(\);\s*ctx\.globalAlpha = alpha;\s*ctx\.beginPath\(\);/;
/** Счётчик нарисованных стрелок растёт на каждом фактическом fill (волна 18). */
const LINK_ARROW_FILL_COUNT = /ctx\.fill\(\);\s*ctx\.restore\(\);\s*arrowsDrawnLastFrame \+= 1;/;
/** probe(): число нарисованных стрелок за последний кадр (волна 18). */
const LINK_ARROW_PROBE_FIELD = /arrowsDrawn: arrowsDrawnLastFrame,/;
/** Сброс счётчика стрелок в onRenderFramePre (волна 18). */
const LINK_ARROW_FRAME_RESET =
  /onRenderFramePre\(\(ctx, scaleNow\) => \{[\s\S]*?arrowsDrawnLastFrame = 0;[\s\S]*?nameLayoutFrameComputed = false;/;
/** Размеры стрелки — прежние экранные 10 px (волна 10/18). */
const LINK_ARROW_SIZE_CONSTANTS =
  /const LINK_ARROW_LENGTH_PX = 10;\s*const LINK_ARROW_HALF_WIDTH_PX = 4\.5;\s*const LINK_ARROW_MIN_VISIBLE_PX = 4;/;
/** Экспорт: снимок берёт канвас движка, на котором afterRender уже нарисовал стрелки. */
const LINK_ARROW_EXPORT_CANVAS =
  /graphCanvas: canvasEl instanceof HTMLCanvasElement \? canvasEl : null,/;
/** Ролик: композитор кладёт канвас движка в кадр как есть (вместе со стрелками). */
const LINK_ARROW_EXPORT_DRAW = /ctx\.drawImage\(snapshot\.graphCanvas, 0, 0, cssWidth, cssHeight\);/;
/** Экспортные модули не рисуют стрелки отдельно: альфа — общий drawLinkArrow канваса. */
const LINK_ARROW_EXPORT_DUPLICATE = /arrowHeadGeometry\(|drawLinkArrow\(|linkArrowAlpha\(|LINK_ARROW_/;

/**
 * Нарушения проводки стрелок направления связей (волна 18, ошибка 37f1b0c7):
 * альфа — одна `linkArrowAlpha` по экранным ширинам концов в обычном пути,
 * подсветке --warn и экспорте (экспорт кладёт канвас движка со стрелками как
 * есть), нулевая альфа не рисует стрелку, размер прежний 10 px, `probe()`
 * отдаёт число нарисованных стрелок за кадр. Ветки: нет linkArrowAlpha; helper
 * альфы не по ширинам концов; обычный путь без альфы; подсветка без альфы; нет
 * гейта нулевой альфы; альфа не применяется к fill; счётчик не растёт; нет
 * поля probe; нет сброса кадра; размеры стрелки изменены; экспорт не берёт
 * канвас; ролик не кладёт канвас; экспорт рисует стрелки отдельно; чисто.
 */
function linkArrowWiringViolations(engineText: string, exportText: string): string[] {
  const code = stripCodeComments(engineText);
  const exportCode = stripCodeComments(exportText);
  const problems: string[] = [];
  if (!/linkArrowAlpha\(/.test(code)) {
    problems.push(
      'engine.ts не применяет linkArrowAlpha — альфа стрелок не зависит от детальности концов',
    );
  } else if (!LINK_ARROW_ALPHA_FN.test(code)) {
    problems.push('arrowAlphaFor: альфа стрелки не по экранным ширинам концов (cloudWidth × масштаб)');
  }
  if (!LINK_ARROW_ORDINARY_CALL.test(code)) {
    problems.push('обычный путь paintLinkArrows: drawLinkArrow без альфы по детальности концов (волна 18)');
  }
  if (!LINK_ARROW_HIGHLIGHT_CALL.test(code)) {
    problems.push('подсветка --warn: drawLinkArrow без альфы по детальности концов (волна 18)');
  }
  if (!LINK_ARROW_ZERO_GATE.test(code)) {
    problems.push('drawLinkArrow: нет гейта нулевой альфы — стрелка рисуется прозрачным треугольником');
  }
  if (!LINK_ARROW_PAINT_ALPHA.test(code)) {
    problems.push('drawLinkArrow: альфа не применяется к заполнению стрелки (globalAlpha под save/restore)');
  }
  if (!LINK_ARROW_FILL_COUNT.test(code)) {
    problems.push('drawLinkArrow: счётчик arrowsDrawnLastFrame не растёт на фактическом fill');
  }
  if (!LINK_ARROW_PROBE_FIELD.test(code)) {
    problems.push('probe(): нет поля arrowsDrawn — число нарисованных стрелок за кадр');
  }
  if (!LINK_ARROW_FRAME_RESET.test(code)) {
    problems.push('onRenderFramePre: счётчик стрелок arrowsDrawnLastFrame не сбрасывается на кадр');
  }
  if (!LINK_ARROW_SIZE_CONSTANTS.test(code)) {
    problems.push('размеры стрелки изменены: экранные 10 px (полуширина 4.5, минимум видимой линии 4)');
  }
  if (!LINK_ARROW_EXPORT_CANVAS.test(code)) {
    problems.push('exportSnapshot: снимок/ролик не берёт канвас движка со стрелками (graphCanvas)');
  }
  if (!LINK_ARROW_EXPORT_DRAW.test(exportCode)) {
    problems.push('drawRecordingFrame: в кадр ролика не кладётся канвас движка snapshot.graphCanvas');
  }
  if (LINK_ARROW_EXPORT_DUPLICATE.test(exportCode)) {
    problems.push(
      'экспорт рисует стрелки отдельно — альфа обязана идти общим drawLinkArrow канваса движка',
    );
  }
  return problems;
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
  assert.ok(HIDE_INACTIVE_CHECKS.length > 0, 'линия HIDE_INACTIVE_CHECKS пуста');
  assert.ok(CLOUD_NAME_LAYOUT_CHECKS.length > 0, 'линия CLOUD_NAME_LAYOUT_CHECKS пуста');
  assert.ok(LINK_ARROW_CHECKS.length > 0, 'линия LINK_ARROW_CHECKS пуста');
  assert.ok(CLOUD_FILL_CHECKS.length > 0, 'линия CLOUD_FILL_CHECKS пуста');
  assert.ok(LINK_WIDTH_CHECKS.length > 0, 'линия LINK_WIDTH_CHECKS пуста');
  assert.ok(LINK_ENDPOINT_CHECKS.length > 0, 'линия LINK_ENDPOINT_CHECKS пуста');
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

const ENGINE_GOOD =
  "const load = () => import('force-graph').then((m) => m.default);\nconst g = new ForceGraphCtor(el);";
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
const FIXTURE_LOCALE_CLEAN = "'timelapse.engine.unavailable': 'x',";

/** Фикстура проводки волны 16: раскладка, гейт, экспорт, probe и setData в нужной форме. */
const CLOUD_NAME_GOOD_ENGINE = [
  'function paintCloud(node, ctx, viewScaleNow, hovered) {',
  '  if (detail < 0.99) {',
  "    const placement = nameLayoutLastFrame.get(node.id)?.placement ?? 'none';",
  "    if (placement !== 'none') {",
  '      ctx.globalAlpha = baseAlpha * (1 - detail);',
  '      drawCloudName(ctx, node, w, h, placement);',
  '    }',
  '  }',
  '}',
  'function drawCloudName(ctx, node, w, h, placement) {}',
  'const key = `${node.title}|${maxNameWidthPx}`;',
  '  function countCloudsInView(originX, originY, scale, width, height, at) {',
  '    for (const node of nodes) {',
  '      cloudSilhouetteInView(',
  '        x * scale + originX,',
  '        y * scale + originY,',
  '        node.cloudWidth * scale,',
  '        node.cloudHeight * scale,',
  '        width,',
  '        height,',
  '      );',
  '    }',
  '  }',
  'function ensureNameLayoutFrame(ctx: CanvasRenderingContext2D, scaleNow: number): void {',
  '  if (nameLayoutFrameComputed) return;',
  '  nameLayoutFrameComputed = true;',
  '  if (graph === null) return;',
  '  const origin = graph.graph2ScreenCoords(0, 0);',
  '  zoomTx = origin.x;',
  '  zoomTy = origin.y;',
  '  nameLayoutState = advanceCloudNameLayout(',
  '    nameLayoutState,',
  '    {',
  '      candidates: buildNameCandidates(ctx, zoomTx, zoomTy, scaleNow, viewWidth, viewHeight, frameNow, hoveredNodeId),',
  '      minNameWidthPx,',
  '      selectionActive,',
  '      cloudMode,',
  '      nameHeight: CLOUD_NAME_HEIGHT_PX,',
  '      gapPx: CLOUD_NAME_GAP_PX,',
  '    },',
  '    {',
  '      cameraX: zoomTx,',
  '      cameraY: zoomTy,',
  '      scale: scaleNow,',
  '      hoveredId: hoveredNodeId,',
  '      openId: currentThoughtId,',
  '      dragActive: dragBoost,',
  '      maxNameWidthPx,',
  '    },',
  '    frameNow,',
  '  );',
  '  nameLayoutLastFrame = nameLayoutState.layout;',
  '  nodesInViewLastFrame = countCloudsInView(zoomTx, zoomTy, scaleNow, viewWidth, viewHeight, frameNow);',
  '}',
  'function afterRender(ctx: CanvasRenderingContext2D, scaleNow: number): void {',
  '  viewScale = scaleNow;',
  '  ensureNameLayoutFrame(ctx, scaleNow);',
  '}',
  '.nodeCanvasObject((node, ctx, scaleNow) => {',
  '  ensureNameLayoutFrame(ctx, scaleNow);',
  '  paintNodeObject(node, ctx, scaleNow, node.id === hoveredNodeId);',
  '})',
  '.onRenderFramePre((ctx, scaleNow) => {',
  '  namesDrawnLastFrame = 0;',
  '  namesDrawnIds.clear();',
  '  nameLayoutFrameComputed = false;',
  '})',
  'if (nameLayoutState !== null && nameLayoutState.hysteresisActive && now >= nameLayoutState.updatedAtMs && now - nameLayoutState.updatedAtMs >= CLOUD_NAME_LAYOUT_DEBOUNCE_MS) {',
  '  requestRedraw();',
  '}',
  'function buildExportClouds() {',
  '  exportCandidates.push({',
  '    id: node.id,',
  '    hovered: false,',
  '    open: currentThoughtId === node.id,',
  '  });',
  '  const exportNameLayout = stabilizeCloudNameLayout({',
  '    candidates: exportCandidates,',
  '    minNameWidthPx,',
  '    selectionActive,',
  "    cloudMode: 'clouds',",
  '    nameHeight: CLOUD_NAME_HEIGHT_PX,',
  '    gapPx: CLOUD_NAME_GAP_PX,',
  '    previous: exportNameLayoutState,',
  '    marginPx: CLOUD_NAME_LAYOUT_MARGIN_PX,',
  '  });',
  '  const entry = exportNameLayout.get(node.id);',
  "  const shownName = entry !== undefined && entry.placement !== 'none';",
  "  const y = entry?.placement === 'below'",
  '    ? h + CLOUD_NAME_GAP_PX',
  '    : -(lineHeight + CLOUD_NAME_GAP_PX);',
  '}',
  'minNameWidthPx,',
  'maxNameWidthPx,',
  'selectionActive,',
  'namesDrawn: namesDrawnLastFrame,',
  'hoveredNodeId,',
  'const nameEntry = nameLayoutLastFrame.get(node.id);',
  'const nameShown = nameEntry?.shown === true;',
  "const namePlacement: CloudNamePlacement = nameEntry?.placement ?? 'none';",
  'const nameSuppressReason: CloudNameSuppressReason | null = nameEntry?.reason ?? null;',
  'inView,',
  "state: inactive ? 'inactive' : 'active',",
  'nameShown,',
  'namePlacement,',
  'nameSuppressReason,',
  'setData(nextIndex, opts) {',
  'minNameWidthPx = clampMinNameWidthPx(opts.minNameWidthPx ?? minNameWidthPx);',
  'maxNameWidthPx = clampMaxNameWidthPx(opts.maxNameWidthPx ?? maxNameWidthPx);',
  'selectionActive = opts.selectionActive === true;',
  'nameLayoutState = null;',
  'exportNameLayoutState = null;',
  'if (graph === null || !ready) return;',
  'if (!namesDrawnIds.has(node.id)) {',
  '  namesDrawnIds.add(node.id);',
  '  namesDrawnLastFrame += 1;',
  '}',
  'function buildNameCandidates(ctx, originX, originY, scaleNow, width, height, at, hoveredId) {',
  '  if (node.demo !== null && isDemoActive(node, at)) {',
  '    const visual = demoVisualAt(node, at);',
  '    if (visual === null) continue;',
  '    screenWidth = node.cloudWidth * scaleNow;',
  '    inView = cloudSilhouetteInView(',
  '      visual.screenX,',
  '      visual.screenY,',
  '      visual.width,',
  '      visual.height,',
  '      width,',
  '      height,',
  '    );',
  '  }',
  '}',
  'setPosition(ms) {',
  '  if (destroyed || index === null) return;',
  '  positionMs = ms;',
  '  nameLayoutState = null;',
  '  if (graph === null || !ready) return;',
  '}',
  'clear() {',
  '  if (destroyed) return;',
  '  nameLayoutState = null;',
  '  exportNameLayoutState = null;',
  '  nameLayoutLastFrame = new Map();',
  '}',
  'beginExportRecording() {',
  '  exportNameLayoutState = null;',
  '}',
].join('\n');

/** Фикстура проекции волны 13: три записи `HIDE_INACTIVE_CHECKS` в нужной форме. */
const HIDE_INACTIVE_GOOD_PROJECTION = [
  'const hideInactive = options.hideInactive === true;',
  'const active = snapshotApplies ? thought.active : true;',
  'if (hideInactive && !active) continue;',
  'const active = snapshotApplies ? link.active : true;',
  'if (hideInactive && !active) continue;',
].join('\n');

/** Фикстура `layout.ts` волны 16: все записи `CLOUD_NAME_LAYOUT_CHECKS`. */
const CLOUD_NAME_GOOD_LAYOUT = [
  'export const CLOUD_NAME_HEIGHT_PX = Math.round(CLOUD_NAME_FONT_PX * 1.2);',
  'export const CLOUD_NAME_LAYOUT_DEBOUNCE_MS = 150;',
  'export const CLOUD_NAME_LAYOUT_MARGIN_PX = 12;',
  'export const CLOUD_NAME_LAYOUT_MOTION_EPS_PX = 0.05;',
  '  if (',
  '    !immediate &&',
  '    nowMs >= previous.updatedAtMs &&',
  '    nowMs - previous.updatedAtMs < CLOUD_NAME_LAYOUT_DEBOUNCE_MS',
  '  ) {',
  '    if (cloudNameLayoutStillValid(previous.layout, input)) return previous;',
  '    const layout = stabilizeCloudNameLayout({',
  '      ...input,',
  '      previous: previous.layout,',
  '      marginPx: CLOUD_NAME_LAYOUT_MARGIN_PX,',
  '    });',
  '    return makeCloudNameLayoutAdapterState(',
  '      layout,',
  '      geometry,',
  "      input.cloudMode === 'clouds',",
  '      nowMs,',
  '      context,',
  '      input,',
  '    );',
  '  }',
  '  const moving = cloudNameGeometryShift(previous.geometry, geometry) > CLOUD_NAME_LAYOUT_MOTION_EPS_PX;',
  '  if (!immediate && !moving) {',
  '    return makeCloudNameLayoutAdapterState(',
  '      layoutCloudNames(input),',
  '      geometry,',
  '      false,',
  '      nowMs,',
  '      context,',
  '      input,',
  '    );',
  '  }',
  'export function stabilizeCloudNameLayout(',
  '  input: CloudNameStabilizeInput,',
  '): Map<string, CloudNameLayoutEntry> {',
  '  const prev = previous.get(c.id);',
  '  colliding.sort(cloudNameOrder);',
  '  for (const c of colliding) {',
  '    const prev = previous.get(c.id);',
  '    const prevPlacement = prev !== undefined ? prev.placement : null;',
  '    if (prevPlacement !== null) {',
  '      const keptRect = cloudNameRect(c, prevPlacement, nameHeight, gapPx);',
  '      if (!occupied.some((other) => cloudNameRectsOverlap(other, keptRect))) {',
  "        placement = prevPlacement;",
  '      } else {',
  '        const alternative = prevPlacement === above ? below : above;',
  '        const candidateRect = cloudNameRect(c, alternative, nameHeight, gapPx);',
  '        if (!occupied.some((other) => cloudNameRectsOverlap(other, candidateRect))) {',
  '          placement = alternative;',
  '        }',
  '      }',
  '    } else {',
  "      for (const p of ['above', 'below'] as const) {",
  '        const candidateRect = cloudNameRect(c, p, nameHeight, gapPx);',
  '        const withMargin = cloudNameRectWithMargin(candidateRect, marginPx);',
  '        if (!occupied.some((other) => cloudNameRectsOverlap(other, withMargin))) {',
  '          placement = p;',
  '          break;',
  '        }',
  '      }',
  '    }',
  '  }',
  'export function advanceCloudNameLayout(',
  '  previous: CloudNameLayoutAdapterState | null,',
  '  input: CloudNameLayoutInput,',
  '  context: CloudNameLayoutAdapterContext,',
  '  nowMs: number,',
  '): CloudNameLayoutAdapterState {',
  'export function cloudNameRect(',
  '  candidate: Pick<',
  '    CloudNameCandidate,',
  "    'screenX' | 'screenY' | 'screenWidth' | 'screenHeight' | 'nameWidth'",
  '  >,',
  "  placement: 'above' | 'below',",
  '  nameHeight: number = CLOUD_NAME_HEIGHT_PX,',
  '  gapPx: number = CLOUD_NAME_GAP_PX,',
  '): CloudNameRect {',
  'export function cloudNameRectsOverlap(a: CloudNameRect, b: CloudNameRect): boolean {',
  'export function cloudNameAlways(candidate: CloudNameCandidate, selectionActive: boolean): boolean {',
  'export function cloudNameOrder(',
  'export function layoutCloudNames(input: CloudNameLayoutInput): Map<string, CloudNameLayoutEntry> {',
  '  for (const c of input.candidates) {',
  '    if (!c.inView) continue;',
  '    if (!c.hasTitle || !(c.nameWidth > 0)) continue;',
  '    if (!Number.isFinite(c.detail) || c.detail >= 0.99) {',
  "      entry.reason = 'size';",
  '      continue;',
  '    }',
  '    const isAlways = cloudNameAlways(c, input.selectionActive);',
  '    if (!isAlways && c.inactive) {',
  "      entry.reason = 'inactive';",
  '      continue;',
  '    }',
  '    if (!isAlways && !(c.screenWidth >= minWidth)) {',
  "      entry.reason = 'size';",
  '      continue;',
  '    }',
  '  }',
  '  colliding.sort(cloudNameOrder);',
  '  for (const c of colliding) {',
  "    const above = cloudNameRect(c, 'above', nameHeight, gapPx);",
  '    if (!occupied.some((rect) => cloudNameRectsOverlap(rect, above))) {',
  "      entry.placement = 'above';",
  '      occupied.push(above);',
  '      continue;',
  '    }',
  "    const below = cloudNameRect(c, 'below', nameHeight, gapPx);",
  '    if (!occupied.some((rect) => cloudNameRectsOverlap(rect, below))) {',
  "      entry.placement = 'below';",
  '      occupied.push(below);',
  '      continue;',
  '    }',
  '    entry.shown = false;',
  "    entry.placement = 'none';",
  "    entry.reason = 'collision';",
  '  }',
  '}',
  'export function cloudSilhouetteInView(',
  '  screenX: number,',
  '  screenY: number,',
  '  screenWidth: number,',
  '  screenHeight: number,',
  '  viewWidth: number,',
  '  viewHeight: number,',
  '): boolean {',
].join('\n');

/** Фикстура `LINK_ARROW_CHECKS` (волна 18): `linkArrowAlpha` и пороги 48/112 px. */
const LINK_ARROW_GOOD_LAYOUT = [
  'export const CLOUD_MINI_MAX_PX = 48;',
  'export const CLOUD_FULL_MIN_PX = 112;',
  'export function linkArrowAlpha(sourceScreenWidthPx: number, targetScreenWidthPx: number): number {',
  '  return Math.min(cloudDetailFactor(sourceScreenWidthPx), cloudDetailFactor(targetScreenWidthPx));',
  '}',
].join('\n');

/** Фикстура проводки стрелок (волна 18): альфа в обоих путях, гейт, счётчик, probe, экспорт. */
const LINK_ARROW_GOOD_ENGINE = [
  'const LINK_ARROW_LENGTH_PX = 10;',
  'const LINK_ARROW_HALF_WIDTH_PX = 4.5;',
  'const LINK_ARROW_MIN_VISIBLE_PX = 4;',
  'function arrowScale(scaleNow: number): number { return scaleNow; }',
  'function arrowAlphaFor(link: TimelapseGraphLink, scaleNow: number): number {',
  '  const scale = arrowScale(scaleNow);',
  '  return linkArrowAlpha(link.sNode.cloudWidth * scale, link.tNode.cloudWidth * scale);',
  '}',
  'function drawLinkArrow(link, ctx, scaleNow, color, alpha) {',
  '  if (!(alpha > LINK_ARROW_MIN_ALPHA)) return;',
  '  const arrow = arrowHeadGeometry(sx, sy, tx, ty, s, t, scaleNow);',
  '  ctx.save();',
  '  ctx.globalAlpha = alpha;',
  '  ctx.beginPath();',
  '  ctx.fill();',
  '  ctx.restore();',
  '  arrowsDrawnLastFrame += 1;',
  '}',
  'function paintLinkArrows(ctx, scaleNow) {',
  '  drawLinkArrow(link, ctx, scaleNow, link.color, arrowAlphaFor(link, scaleNow));',
  '}',
  'function paintHighlightLinks(ctx, scaleNow, hlLinks) {',
  '  drawLinkArrow(link, ctx, scaleNow, warnCss, arrowAlphaFor(link, scaleNow));',
  '}',
  'onRenderFramePre((ctx, scaleNow) => {',
  '  arrowsDrawnLastFrame = 0;',
  '  nameLayoutFrameComputed = false;',
  '});',
  'const probe = () => ({ arrowsDrawn: arrowsDrawnLastFrame, hoveredNodeId });',
  'const snap = () => ({ graphCanvas: canvasEl instanceof HTMLCanvasElement ? canvasEl : null, });',
].join('\n');

/** Фикстура экспорта (волна 18): композитор кладёт канвас движка в кадр ролика. */
const LINK_ARROW_GOOD_EXPORT = 'ctx.drawImage(snapshot.graphCanvas, 0, 0, cssWidth, cssHeight);';

/** Фикстура линии подсветки (волна 20/25): толщина как у обычной связи с капом, без добавки. */
const HIGHLIGHT_LINE_GOOD_ENGINE = [
  'const lineWidth = linkScreenWidthFor(link, scale) / scale;',
  'ctx.save();',
  'ctx.beginPath();',
  'ctx.strokeStyle = warnCss;',
  'ctx.lineWidth = lineWidth;',
  'ctx.globalAlpha = 1;',
].join('\n');

/**
 * Фикстура внешней подсветки целей полосы дневниковых записей (волна 21,
 * ошибка d6c99732): метод setExternalHover, объединение в collectHoverHighlight
 * и сброс на setData/startPlayback/clear. Каждый из трёх шаблонов
 * ENGINE_WIRING_CHECKS проверяется на ней адресно: снятие любой записи линии
 * или ослабление шаблона краснят свой кейс самопроверки.
 */
const EXTERNAL_HOVER_GOOD_ENGINE = [
  '  const handle = {',
  '    setData(nextIndex, opts) {',
  '      if (destroyed) return;',
  '      externalHover = null;',
  '    },',
  '    startPlayback() {',
  '      externalHover = null;',
  '    },',
  '    clear() {',
  '      externalHover = null;',
  '    },',
  '  };',
  '  function collectHoverHighlight(at) {',
  '    if (externalHover !== null) {',
  '      for (const id of externalHover) {',
  '        const center = nodeById.get(id);',
  '        if (center === undefined || !center.visible || isDemoActive(center, at)) continue;',
  '        centers.add(center);',
  '      }',
  '    }',
  '  }',
  '  const externalHandle = {',
  '    setExternalHover(targets) {',
  '      if (destroyed) return;',
  '      const next = playing ? null : externalHoverNext(externalHover, targets);',
  '      if (next === externalHover) return;',
  '      externalHover = next;',
  '      requestRedraw();',
  '    },',
  '  };',
].join('\n');

/** Фикстура `followDemoCamera` (волна 12) для кейса раннего `return;`. */
const FOLLOW_DEMO_GOOD_ENGINE = [
  '  function followDemoCamera(dtMs = 0): void {',
  '    if (graph === null || !ready || frame === null || !playing) return;',
  '    if (!hasActiveDemo()) return;',
  '    if (fitAnim !== null || fitDot.untilMs > nowMs() || fitDot.pending) {',
  '      fitAnim = null;',
  '      fitDot = IDLE_FIT_DOT;',
  '      pendingFitView = null;',
  '    }',
  '    const target = computeFitView();',
  '    if (target === null) return;',
  '    const center = graph.centerAt();',
  '    const zoom = graph.zoom();',
  '    if (!Number.isFinite(center.x) || !Number.isFinite(center.y) || !(zoom > 0)) return;',
  '    const current: CameraViewState = { cx: center.x, cy: center.y, zoom };',
  '    const nextZoom = fitTrackZoom(zoom, target.zoom, {',
  '      allowZoomIn: demoInHold(nowMs()),',
  '      dtMs,',
  '    });',
  '    const nextView: FitView = { cx: target.cx, cy: target.cy, zoom: nextZoom };',
  '    if (!fitTrackNeeded(current, nextView)) return;',
  '    cameraFollowCount += 1;',
  '    fitNetwork(0, nextView);',
  '  }',
].join('\n');

/**
 * Фикстура волны 24 (требования cff7a443, d32c34cd): Ctrl-мишень
 * иконки-вложения детального облачка и режим «Предварительный показ новых
 * мыслей». Каждый шаблон волны 24 ENGINE_WIRING_CHECKS проверяется на ней
 * адресно: снятие записи линии или ослабление шаблона краснят свой кейс.
 */
const WAVE24_GOOD_ENGINE = [
  'interface TimelapseNode {',
  '  iconAttachmentId: string | null;',
  '}',
  'function applyNodeDetails(node, ref) {',
  '  node.iconAttachmentId = ref.icon_attachment_id ?? null;',
  '}',
  'function updateHoverIcon(node, anchorWidth, anchorHeight) {',
  '  const w = node.cloudWidth * scaleNow;',
  "  const attachmentId = node.iconAttachmentId ?? '';",
  '  const drawable =',
  "    cloudMode === 'clouds' &&",
  "    node.iconKind === 'image' &&",
  "    node.iconSrc !== '' &&",
  "    attachmentId !== '' &&",
  '    cloudDetailFactor(w) > 0.01 &&',
  '    iconRasterFor(node) !== null;',
  "  hoverIcon.dataset['zoomThought'] = node.id;",
  "  hoverIcon.dataset['zoomAttachment'] = attachmentId;",
  '}',
  'function onHoverModifierKey(event) {',
  '  const target = hoverAnchorPointerTarget();',
  "  if (target === hoverIcon) target.dispatchEvent(new MouseEvent('mouseover', init));",
  '}',
  'function syncNodes() {',
  '  if (playing && spawned.length > 0) {',
  '    const at = nowMs();',
  '    if (!previewNew) {',
  '      landAllDemo();',
  '      for (const i of spawned) {',
  '        const node = nodes[i]!;',
  '        node.demo = null;',
  '        node.playbackNew = true;',
  '      }',
  '    } else {',
  '      landAllDemo();',
  '    }',
  '  }',
  '}',
  'function setData(nextIndex, opts) {',
  '  previewNew = opts.previewNew !== false;',
  '}',
  'function probe() {',
  '  return {',
  '    hoveredNodeId,',
  '    previewNew,',
  '  };',
  '}',
].join('\n');

/**
 * Ожидаемое сообщение нарушения записи линии по имени. Запись снята из
 * линии — кейс самопроверки краснеет (ожидание не совпадёт с пустым списком
 * нарушений), снятие записи не проходит зелёным.
 */
function expectedRecordViolation(line: readonly RequirementCheck[], name: string): string[] {
  const check = line.find((item) => item.name === name);
  if (check === undefined) return ['запись линии снята — кейс самопроверки не может пройти'];
  return [`${check.name}: ${check.reason}`];
}

/** Фикстура `CLOUD_FILL_CHECKS` (волна 25): все записи наполнения облачка в нужной форме. */
const CLOUD_FILL_GOOD_LAYOUT = [
  'export const CLOUD_FONT_PX = CLOUD_CHIP_FONT;',
  'export const CLOUD_ICON_ZONE_RATIO = 0.25;',
  'export const CLOUD_ICON_HEIGHT_RATIO = 0.4;',
  'export const CLOUD_FONT_MAX_PX = 64;',
  'export const CLOUD_FONT_STEP_PX = 2;',
  'export const CLOUD_TEXT_PAD_Y_RATIO = 1 / 22;',
  'export const CLOUD_TEXT_PAD_RIGHT_RATIO = 2 / 22;',
  'export function cloudFillMetrics(',
  '  screenWidth: number,',
  '  screenHeight: number,',
  "  title = '',",
  '  measure: CloudTextMeasure | null = null,',
  '  style: CloudFillStyle = {},',
  '): CloudFillMetrics {',
  '  const w = 1;',
  '  const h = 1;',
  '  const iconZoneWidth = w * CLOUD_ICON_ZONE_RATIO;',
  '  const iconSize = h * CLOUD_ICON_HEIGHT_RATIO;',
  '  const iconCenterX = -w / 2 + iconZoneWidth / 2;',
  '  const padRight = 1;',
  '  const textLeft = -w / 2 + iconZoneWidth;',
  '  const maxTextWidth = Math.max(0, w - iconZoneWidth - padRight);',
  '  const maxLinesFor = (f: number): number => 1;',
  "  const normalized = title.replace(/\\s+/g, ' ').trim();",
  "  if (normalized === '' || measure === null) {",
  '    const fontPx = CLOUD_FONT_PX;',
  '    return {',
  '      fontPx,',
  '      lines: [],',
  '      truncated: false,',
  '    };',
  '  }',
  '  const measureAt = (f: number): ((text: string) => number) => (text) => measure(text, f);',
  '  const fits = (f: number): boolean => {',
  '    const full = wrapTitleLines(normalized, maxTextWidth, measureAt(f), Number.POSITIVE_INFINITY);',
  '    return full.length > 0 && full.length <= maxLinesFor(f);',
  '  };',
  '  let fontPx: number;',
  '  let truncated: boolean;',
  '  if (!fits(CLOUD_FONT_PX)) {',
  '    fontPx = CLOUD_FONT_PX;',
  '    truncated = true;',
  '  } else {',
  '    let lo = 0;',
  '    let hi = Math.floor((CLOUD_FONT_MAX_PX - CLOUD_FONT_PX) / CLOUD_FONT_STEP_PX);',
  '    while (lo < hi) {',
  '      const mid = Math.ceil((lo + hi) / 2);',
  '      if (fits(CLOUD_FONT_PX + mid * CLOUD_FONT_STEP_PX)) lo = mid;',
  '      else hi = mid - 1;',
  '    }',
  '    fontPx = CLOUD_FONT_PX + lo * CLOUD_FONT_STEP_PX;',
  '    truncated = false;',
  '  }',
  '}',
].join('\n');

/** Мутации фикстуры `CLOUD_FILL_CHECKS` по одной записи линии: запись, имя кейса, испорченный текст. */
const CLOUD_FILL_MUTATIONS: ReadonlyArray<{ record: string; label: string; text: string }> = [
  {
    record: 'волна 25: базовый кегль CLOUD_FONT_PX = CLOUD_CHIP_FONT',
    label: 'CLOUD_FILL_CHECKS: базовый кегль не CLOUD_CHIP_FONT — красный',
    text: CLOUD_FILL_GOOD_LAYOUT.replace(
      'export const CLOUD_FONT_PX = CLOUD_CHIP_FONT;',
      'export const CLOUD_FONT_PX = 12;',
    ),
  },
  {
    record: 'волна 25: зона иконки CLOUD_ICON_ZONE_RATIO = 0.25',
    label: 'CLOUD_FILL_CHECKS: зона иконки 0.25 изменена — красный',
    text: CLOUD_FILL_GOOD_LAYOUT.replace(
      'export const CLOUD_ICON_ZONE_RATIO = 0.25;',
      'export const CLOUD_ICON_ZONE_RATIO = 0.3;',
    ),
  },
  {
    record: 'волна 25: высота иконки CLOUD_ICON_HEIGHT_RATIO = 0.4',
    label: 'CLOUD_FILL_CHECKS: высота иконки 0.4 изменена — красный',
    text: CLOUD_FILL_GOOD_LAYOUT.replace(
      'export const CLOUD_ICON_HEIGHT_RATIO = 0.4;',
      'export const CLOUD_ICON_HEIGHT_RATIO = 0.5;',
    ),
  },
  {
    record: 'волна 25: кап кегля CLOUD_FONT_MAX_PX = 64 и шаг сетки CLOUD_FONT_STEP_PX = 2',
    label: 'CLOUD_FILL_CHECKS: кап 64/шаг 2 изменены — красный',
    text: CLOUD_FILL_GOOD_LAYOUT.replace(
      'export const CLOUD_FONT_MAX_PX = 64;',
      'export const CLOUD_FONT_MAX_PX = 48;',
    ),
  },
  {
    record: 'волна 25: паддинги наполнения пропорциональны высоте (1/22 и 2/22)',
    label: 'CLOUD_FILL_CHECKS: паддинги 1/22 и 2/22 изменены — красный',
    text: CLOUD_FILL_GOOD_LAYOUT.replace(
      'export const CLOUD_TEXT_PAD_RIGHT_RATIO = 2 / 22;',
      'export const CLOUD_TEXT_PAD_RIGHT_RATIO = 3 / 22;',
    ),
  },
  {
    record: 'волна 25: зона иконки iconZoneWidth = w * CLOUD_ICON_ZONE_RATIO',
    label: 'CLOUD_FILL_CHECKS: iconZoneWidth не от доли ширины — красный',
    text: CLOUD_FILL_GOOD_LAYOUT.replace(
      'const iconZoneWidth = w * CLOUD_ICON_ZONE_RATIO;',
      'const iconZoneWidth = w * 0.25;',
    ),
  },
  {
    record: 'волна 25: размер иконки iconSize = h * CLOUD_ICON_HEIGHT_RATIO',
    label: 'CLOUD_FILL_CHECKS: iconSize не от доли высоты — красный',
    text: CLOUD_FILL_GOOD_LAYOUT.replace(
      'const iconSize = h * CLOUD_ICON_HEIGHT_RATIO;',
      'const iconSize = Math.min(18, h * CLOUD_ICON_HEIGHT_RATIO);',
    ),
  },
  {
    record: 'волна 25: центр иконки iconCenterX = -w / 2 + iconZoneWidth / 2',
    label: 'CLOUD_FILL_CHECKS: iconCenterX не по центру зоны — красный',
    text: CLOUD_FILL_GOOD_LAYOUT.replace(
      'const iconCenterX = -w / 2 + iconZoneWidth / 2;',
      'const iconCenterX = -w / 2 + iconZoneWidth;',
    ),
  },
  {
    record: 'волна 25: левый край текста textLeft = -w / 2 + iconZoneWidth',
    label: 'CLOUD_FILL_CHECKS: textLeft не за зоной иконки — красный',
    text: CLOUD_FILL_GOOD_LAYOUT.replace(
      'const textLeft = -w / 2 + iconZoneWidth;',
      'const textLeft = -w / 2 + iconZoneWidth + 4;',
    ),
  },
  {
    record: 'волна 25: ширина текста maxTextWidth = Math.max(0, w - iconZoneWidth - padRight)',
    label: 'CLOUD_FILL_CHECKS: maxTextWidth без вычета padRight — красный',
    text: CLOUD_FILL_GOOD_LAYOUT.replace(
      'const maxTextWidth = Math.max(0, w - iconZoneWidth - padRight);',
      'const maxTextWidth = Math.max(0, w - iconZoneWidth);',
    ),
  },
  {
    record: 'волна 25: бинарный поиск кегля по сетке 12..64',
    label: 'CLOUD_FILL_CHECKS: бинарный поиск кегля снят — красный',
    text: CLOUD_FILL_GOOD_LAYOUT.replace(
      'let hi = Math.floor((CLOUD_FONT_MAX_PX - CLOUD_FONT_PX) / CLOUD_FONT_STEP_PX);',
      'let hi = 26;',
    ),
  },
  {
    record: 'волна 25: не влезает при 12 — 12 px и truncated',
    label: 'CLOUD_FILL_CHECKS: ветка truncated при 12 снята — красный',
    text: CLOUD_FILL_GOOD_LAYOUT.replace('    truncated = true;', '    truncated = false;'),
  },
  {
    record: 'волна 25: полный текст без многоточия проверяется по maxLines(f) (fits)',
    label: 'CLOUD_FILL_CHECKS: fits без проверки maxLines(f) — красный',
    text: CLOUD_FILL_GOOD_LAYOUT.replace(
      'return full.length > 0 && full.length <= maxLinesFor(f);',
      'return full.length > 0;',
    ),
  },
  {
    record: 'волна 25: пустой title/нет меры — 12 px и пустые строки',
    label: 'CLOUD_FILL_CHECKS: ветка пустого title/нет меры снята — красный',
    text: CLOUD_FILL_GOOD_LAYOUT.replace("if (normalized === '' || measure === null) {", "if (normalized === '') {"),
  },
  {
    record: 'волна 25: фиксированные константы ревизии 4 удалены',
    label: 'CLOUD_FILL_CHECKS: старая константа CLOUD_ICON_PX вернулась — красный',
    text: `${CLOUD_FILL_GOOD_LAYOUT}\nexport const CLOUD_ICON_PX = 18;`,
  },
];

/** Фикстура `LINK_WIDTH_CHECKS` (волна 25): `linkScreenWidthPx` с капом и отключением по высотам. */
const LINK_WIDTH_GOOD_LAYOUT = [
  'export function linkScreenWidthPx(',
  '  baseScreenWidthPx: number,',
  '  sourceScreenHeightPx: number,',
  '  targetScreenHeightPx: number,',
  '): number {',
  '  const base =',
  '    Number.isFinite(baseScreenWidthPx) && baseScreenWidthPx > 0 ? baseScreenWidthPx : 1;',
  '  if (',
  '    !Number.isFinite(sourceScreenHeightPx) ||',
  '    !Number.isFinite(targetScreenHeightPx) ||',
  '    !(sourceScreenHeightPx > 0) ||',
  '    !(targetScreenHeightPx > 0)',
  '  ) {',
  '    return Math.max(1, base);',
  '  }',
  '  return Math.max(1, Math.min(base, Math.min(sourceScreenHeightPx, targetScreenHeightPx) / 2));',
  '}',
].join('\n');

/** Мутации фикстуры `LINK_WIDTH_CHECKS` по одной записи линии. */
const LINK_WIDTH_MUTATIONS: ReadonlyArray<{ record: string; label: string; text: string }> = [
  {
    record: 'волна 25: чистая linkScreenWidthPx(base, sourceHeight, targetHeight)',
    label: 'LINK_WIDTH_CHECKS: функция linkScreenWidthPx переименована — красный',
    text: LINK_WIDTH_GOOD_LAYOUT.replace(
      'export function linkScreenWidthPx(',
      'export function linkWidthCap(',
    ),
  },
  {
    record: 'волна 25: кап — половина меньшей высоты концов, пол 1 px',
    label: 'LINK_WIDTH_CHECKS: пол 1 px снят — красный',
    text: LINK_WIDTH_GOOD_LAYOUT.replace(
      '  return Math.max(1, Math.min(base, Math.min(sourceScreenHeightPx, targetScreenHeightPx) / 2));',
      '  return Math.min(base, Math.min(sourceScreenHeightPx, targetScreenHeightPx) / 2);',
    ),
  },
  {
    record: 'волна 25: нечисловые/≤0 высоты отключают кап, base нормализуется к 1',
    label: 'LINK_WIDTH_CHECKS: нормализация base снята — красный',
    text: LINK_WIDTH_GOOD_LAYOUT.replace(
      '  const base =\n    Number.isFinite(baseScreenWidthPx) && baseScreenWidthPx > 0 ? baseScreenWidthPx : 1;',
      '  const base = baseScreenWidthPx;',
    ),
  },
];

/** Фикстура проводки волны 25 в движке: метрики, кэши, кап, probe, экспорт, сбросы. */
const WAVE25_GOOD_ENGINE = [
  'function applyNodeDetails(node: TimelapseNode, ref: ThoughtRef): void {',
  '  node.title = ref.title;',
  '  node.iconAttachmentId = ref.icon_attachment_id ?? null;',
  "  node.textCache.fillKey = '';",
  '  node.textCache.fill = null;',
  '}',
  'function drawCloudFill(ctx, node, w, h, fg) {',
  '  const metrics = fillMetricsFor(node, w, h, ctx);',
  '  const { fontPx, iconSize, iconCenterX, textLeft, lineHeight, lines } = metrics;',
  '  drawNodeCloudIcon(ctx, node, iconCenterX, 0, iconSize, fg);',
  '  for (const line of lines) {',
  '    ctx.fillText(line, textLeft, 0);',
  '  }',
  '}',
  'export function measureFillText(',
  '  text: string,',
  '  fontSpec: string,',
  '  measureTextCache: Map<string, number>,',
  '  fallback?: CanvasRenderingContext2D | null,',
  '): number {',
  '  const key = `${fontSpec}|${text}`;',
  '  const cached = measureTextCache.get(key);',
  '  if (cached !== undefined) return cached;',
  '  const ctx = measureContext() ?? fallback ?? null;',
  '  if (ctx === null) return 0;',
  '  if (measureTextCache.size >= FILL_MEASURE_CACHE_MAX) measureTextCache.clear();',
  '  measureTextCache.set(key, width);',
  '  return width;',
  '}',
  'export function fillMetricsForNode(',
  '  node: {',
  '    title: string;',
  '    bold: boolean;',
  '    italic: boolean;',
  '    textCache: CloudFillTextCache;',
  '  },',
  '  w: number,',
  '  h: number,',
  '  fontFamily: string,',
  '  measureTextCache: Map<string, number>,',
  '  fallback?: CanvasRenderingContext2D | null,',
  '): CloudFillMetrics {',
  "  const weight = node.bold ? '600' : '400';",
  "  const italic = node.italic ? 'italic ' : '';",
  '  const key = `${node.title}|${Math.round(w)}|${Math.round(h)}|${weight}|${italic}`;',
  '  if (node.textCache.fillKey === key && node.textCache.fill !== null) {',
  '    return node.textCache.fill;',
  '  }',
  '  const metrics = cloudFillMetrics(',
  '    w,',
  '    h,',
  '    node.title,',
  '    (text, f) =>',
  '      measureFillText(text, `${italic}${weight} ${f}px ${fontFamily}`, measureTextCache, fallback),',
  '    { bold: node.bold, italic: node.italic },',
  '  );',
  '  node.textCache.fillKey = key;',
  '  node.textCache.fill = metrics;',
  '  return metrics;',
  '}',
  'function fillMetricsFor(',
  '  node: TimelapseNode,',
  '  w: number,',
  '  h: number,',
  '  fallback?: CanvasRenderingContext2D | null,',
  '): CloudFillMetrics {',
  '  return fillMetricsForNode(node, w, h, tokens.fontFamily, measureTextCache, fallback);',
  '}',
  'function updateHoverIcon(node: TimelapseNode, anchorWidth: number, anchorHeight: number): boolean {',
  '  const metrics = cloudFillMetrics(w, h);',
  '  const iconCenterX = metrics.iconCenterX;',
  '  const left = anchorWidth / 2 + iconCenterX - metrics.iconSize / 2;',
  '  const top = anchorHeight / 2 - metrics.iconSize / 2;',
  '}',
  'function buildExportClouds() {',
  '  if (normal) {',
  '    const metrics = fillMetricsFor(node, w, h, measurer);',
  '    const fontPx = metrics.fontPx;',
  '    const lineHeight = metrics.lineHeight;',
  '    const iconSize = metrics.iconSize;',
  '    const iconX = metrics.iconLeft;',
  '    const iconY = (h - iconSize) / 2;',
  '    const textLeft = w / 2 + metrics.textLeft;',
  '    const lineCount = Math.max(1, metrics.lines.length);',
  '    const blockHeight = lineCount * lineHeight;',
  '    title = {',
  '      fontSize: fontPx,',
  "      fontWeight: node.bold ? '600' : '400',",
  '    };',
  '  }',
  '}',
  'function probe(): TimelapseProbeSnapshot | null {',
  '  for (const node of nodes) {',
  '    const fill = fillMetricsFor(node, width, height);',
  '    visibleNodes.push({',
  '      fontPx: fill.fontPx,',
  '      iconPx: fill.iconSize,',
  '      maxTextLines: fill.maxLines,',
  '      fontTruncated: fill.truncated,',
  "      fillDrawn: cloudMode === 'clouds' && cloudDetailFactor(width) > 0.01,",
  '    });',
  '  }',
  '  const probeScale = frameScale > 0 ? frameScale : viewScale;',
  '  const probeLinks: TimelapseProbeLink[] = [];',
  '  for (const link of links) {',
  '    const baseWidthPx = linkWidthPxAt(link, probeScale);',
  "    if (cloudMode === 'points') {",
  '      probeLinks.push({',
  '        capPx: null,',
  '      });',
  '    } else {',
  '      const capPx = Math.min(s.cloudHeight * probeScale, t.cloudHeight * probeScale) / 2;',
  '      probeLinks.push({',
  '        widthPx: linkScreenWidthFor(link, probeScale),',
  '      });',
  '    }',
  '  }',
  '  return {',
  '    nodes: visibleNodes,',
  '    links: probeLinks,',
  '  };',
  '}',
  'function linkWidthPxAt(link: TimelapseGraphLink, scale: number): number {',
  '  const base = link.width > 0 ? link.width : 1;',
  '  const factor = Math.max(1, Math.min(3, scale / Math.max(lastFitZoom, 1e-6)));',
  '  return Math.max(1, base * factor);',
  '}',
  'function linkScreenWidthFor(link: TimelapseGraphLink, scale: number): number {',
  '  const base = linkWidthPxAt(link, scale);',
  "  if (cloudMode === 'points') return base;",
  '  const s = link.sNode;',
  '  const t = link.tNode;',
  '  return linkScreenWidthPx(base, s.cloudHeight * scale, t.cloudHeight * scale);',
  '}',
  '.linkWidth((link) => linkScreenWidthFor(link, viewScale))',
  'function handleResize(): void {',
  '  if (destroyed) return;',
  '  viewWidth = w;',
  '  viewHeight = h;',
  '  measureTextCache.clear();',
  '}',
  'refreshTheme() {',
  '  appliedThemeKey = themeSignature();',
  '  measureTextCache.clear();',
  '  for (const node of nodes) {',
  "    node.textCache.nameKey = '';",
  "    node.textCache.fillKey = '';",
  '    node.textCache.fill = null;',
  '  }',
  '}',
  'clear() {',
  '  if (destroyed) return;',
  '  for (const node of nodes) {',
  "    node.textCache.fillKey = '';",
  '    node.textCache.fill = null;',
  '  }',
  '  nodes = [];',
  '}',
].join('\n');

/** Записи `ENGINE_WIRING_CHECKS` волны 25 (имя оканчивается на «(волна 25)»). */
const WAVE25_ENGINE_CHECKS = ENGINE_WIRING_CHECKS.filter((check) =>
  check.name.endsWith('(волна 25)'),
);

/** Мутации фикстуры `WAVE25_GOOD_ENGINE` по одной записи линии. */
const WAVE25_ENGINE_MUTATIONS: ReadonlyArray<{ record: string; label: string; text: string }> = [
  {
    record: 'linkWidth: кап по меньшему облачку (волна 25)',
    label: 'волна 25: движок — linkWidth без капа (linkWidthPxAt) — красный',
    text: WAVE25_GOOD_ENGINE.replace(
      '.linkWidth((link) => linkScreenWidthFor(link, viewScale))',
      '.linkWidth((link) => linkWidthPxAt(link, viewScale))',
    ),
  },
  {
    record: 'облачко: кэш имени и метрик наполнения (волна 25)',
    label: 'волна 25: движок — кэш имени без fillKey — красный',
    text: WAVE25_GOOD_ENGINE.replace(
      "    node.textCache.nameKey = '';\n    node.textCache.fillKey = '';",
      "    node.textCache.fillKey = '';",
    ),
  },
  {
    record: 'облачко: метрики наполнения из fillMetricsFor (волна 25)',
    label: 'волна 25: движок — drawCloudFill без fillMetricsFor — красный',
    text: WAVE25_GOOD_ENGINE.replace(
      '  const metrics = fillMetricsFor(node, w, h, ctx);\n  const { fontPx, iconSize, iconCenterX, textLeft, lineHeight, lines } = metrics;',
      '  const metrics = cloudFillMetrics(w, h);\n  const { fontPx, iconSize, iconCenterX, textLeft, lineHeight, lines } = metrics;',
    ),
  },
  {
    record: 'облачко: иконка в левой зоне по метрикам (волна 25)',
    label: 'волна 25: движок — иконка вне левой зоны — красный',
    text: WAVE25_GOOD_ENGINE.replace(
      'drawNodeCloudIcon(ctx, node, iconCenterX, 0, iconSize, fg);',
      'drawNodeCloudIcon(ctx, node, -w / 2 + 8, 0, 18, fg);',
    ),
  },
  {
    record: 'облачко: строки надписи из метрик (волна 25)',
    label: 'волна 25: движок — строки не из метрик — красный',
    text: WAVE25_GOOD_ENGINE.replace('for (const line of lines) {', 'for (const line of []) {'),
  },
  {
    record: 'облачко: общий кэш замеров measureFillText (волна 25)',
    label: 'волна 25: движок — measureFillText без общего кэша — красный',
    text: WAVE25_GOOD_ENGINE.replace(
      'const cached = measureTextCache.get(key);',
      'const cached = undefined;',
    ),
  },
  {
    record: 'облачко: общий кэш замеров measureFillText (волна 25)',
    label: 'волна 25: движок — ключ measureFillText без fontSpec — красный',
    text: WAVE25_GOOD_ENGINE.replace(
      'const key = `${fontSpec}|${text}`;',
      'const key = text;',
    ),
  },
  {
    record: 'облачко: кэш метрик на узле fillMetricsFor (волна 25)',
    label: 'волна 25: движок — fillMetricsFor без кэша узла — красный',
    text: WAVE25_GOOD_ENGINE.replace(
      'if (node.textCache.fillKey === key && node.textCache.fill !== null) {',
      'if (false) {',
    ),
  },
  {
    record: 'облачко: кэш метрик на узле fillMetricsFor (волна 25)',
    label: 'волна 25: движок — ключ fillKey без начертания — красный',
    text: WAVE25_GOOD_ENGINE.replace(
      'const key = `${node.title}|${Math.round(w)}|${Math.round(h)}|${weight}|${italic}`;',
      'const key = `${node.title}|${Math.round(w)}|${Math.round(h)}`;',
    ),
  },
  {
    record: 'облачко: fillMetricsFor пробрасывает fallback ctx (волна 25)',
    label: 'волна 25: движок — fillMetricsFor без fallback ctx — красный',
    text: WAVE25_GOOD_ENGINE.replace(
      '  return fillMetricsForNode(node, w, h, tokens.fontFamily, measureTextCache, fallback);',
      '  return fillMetricsForNode(node, w, h, tokens.fontFamily, measureTextCache);',
    ),
  },
  {
    record: 'облачко: applyNodeDetails сбрасывает кэш метрик наполнения (волна 25)',
    label: 'волна 25: движок — applyNodeDetails без сброса кэша наполнения — красный',
    text: WAVE25_GOOD_ENGINE.replace(
      "  node.iconAttachmentId = ref.icon_attachment_id ?? null;\n  node.textCache.fillKey = '';\n  node.textCache.fill = null;",
      '  node.iconAttachmentId = ref.icon_attachment_id ?? null;',
    ),
  },
  {
    record: 'облачко: мишень Ctrl-наведения по метрикам (волна 25)',
    label: 'волна 25: движок — updateHoverIcon по старым padLeft — красный',
    text: WAVE25_GOOD_ENGINE.replace(
      'const iconCenterX = metrics.iconCenterX;',
      'const iconCenterX = -w / 2 + metrics.padLeft + metrics.iconSize / 2;',
    ),
  },
  {
    record: 'облачко: экспорт — метрики fillMetricsFor (волна 25)',
    label: 'волна 25: движок — экспорт без iconLeft — красный',
    text: WAVE25_GOOD_ENGINE.replace('const iconX = metrics.iconLeft;', 'const iconX = metrics.padLeft;'),
  },
  {
    record: 'облачко: экспорт — строки и кегль из метрик (волна 25)',
    label: 'волна 25: движок — экспорт с фиксированной строкой — красный',
    text: WAVE25_GOOD_ENGINE.replace(
      'const lineCount = Math.max(1, metrics.lines.length);',
      'const lineCount = 1;',
    ),
  },
  {
    record: 'облачко: probe — fontTruncated и fillDrawn (волна 25)',
    label: 'волна 25: движок — probe без fontTruncated — красный',
    text: WAVE25_GOOD_ENGINE.replace('fontTruncated: fill.truncated,', 'fontTruncated: false,'),
  },
  {
    record: 'связи: толщина по свойствам linkWidthPxAt (волна 25)',
    label: 'волна 25: движок — linkWidthPxAt без явного масштаба — красный',
    text: WAVE25_GOOD_ENGINE.replace(
      'const factor = Math.max(1, Math.min(3, scale / Math.max(lastFitZoom, 1e-6)));',
      'const factor = Math.max(1, Math.min(3, viewScale / Math.max(lastFitZoom, 1e-6)));',
    ),
  },
  {
    record: 'связи: итоговая толщина linkScreenWidthFor с капом (волна 25)',
    label: 'волна 25: движок — linkScreenWidthFor без капа — красный',
    text: WAVE25_GOOD_ENGINE.replace(
      'return linkScreenWidthPx(base, s.cloudHeight * scale, t.cloudHeight * scale);',
      'return base;',
    ),
  },
  {
    record: 'связи: probe — widthPx/baseWidthPx/capPx (волна 25)',
    label: 'волна 25: движок — probe без масштаба кадра — красный',
    text: WAVE25_GOOD_ENGINE.replace(
      'const probeScale = frameScale > 0 ? frameScale : viewScale;',
      'const probeScale = viewScale;',
    ),
  },
  {
    record: 'кэш замеров: сброс в refreshTheme (волна 25)',
    label: 'волна 25: движок — refreshTheme без сброса кэша — красный',
    text: WAVE25_GOOD_ENGINE.replace(
      '  appliedThemeKey = themeSignature();\n  measureTextCache.clear();',
      '  appliedThemeKey = themeSignature();',
    ),
  },
  {
    record: 'кэш замеров: сброс в handleResize (волна 25)',
    label: 'волна 25: движок — handleResize без сброса кэша — красный',
    text: WAVE25_GOOD_ENGINE.replace(
      '  viewWidth = w;\n  viewHeight = h;\n  measureTextCache.clear();',
      '  viewWidth = w;\n  viewHeight = h;',
    ),
  },
  {
    record: 'кэш метрик: clear сбрасывает fillKey/fill (волна 25)',
    label: 'волна 25: движок — clear без сброса fillKey/fill — красный',
    text: WAVE25_GOOD_ENGINE.replace(
      "clear() {\n  if (destroyed) return;\n  for (const node of nodes) {\n    node.textCache.fillKey = '';\n    node.textCache.fill = null;\n  }\n  nodes = [];",
      "clear() {\n  if (destroyed) return;\n  for (const node of nodes) {\n    node.textCache.fillKey = '';\n  }\n  nodes = [];",
    ),
  },
];

/** Кейсы самопроверки волны 25: адресные мутации линий и «все записи на месте — чисто». */
const WAVE25_CASES: ReadonlyArray<{ name: string; run: () => void }> = [
  ...CLOUD_FILL_MUTATIONS.map((m) => ({
    name: m.label,
    run: (): void => {
      assert.deepEqual(
        requirementCheckViolations(m.text, CLOUD_FILL_CHECKS, 'CLOUD_FILL_CHECKS'),
        expectedRecordViolation(CLOUD_FILL_CHECKS, m.record),
      );
    },
  })),
  {
    name: 'CLOUD_FILL_CHECKS: все записи на месте — чисто',
    run: (): void => {
      assert.deepEqual(
        requirementCheckViolations(CLOUD_FILL_GOOD_LAYOUT, CLOUD_FILL_CHECKS, 'CLOUD_FILL_CHECKS'),
        [],
      );
    },
  },
  ...LINK_WIDTH_MUTATIONS.map((m) => ({
    name: m.label,
    run: (): void => {
      assert.deepEqual(
        requirementCheckViolations(m.text, LINK_WIDTH_CHECKS, 'LINK_WIDTH_CHECKS'),
        expectedRecordViolation(LINK_WIDTH_CHECKS, m.record),
      );
    },
  })),
  {
    name: 'LINK_WIDTH_CHECKS: все записи на месте — чисто',
    run: (): void => {
      assert.deepEqual(
        requirementCheckViolations(LINK_WIDTH_GOOD_LAYOUT, LINK_WIDTH_CHECKS, 'LINK_WIDTH_CHECKS'),
        [],
      );
    },
  },
  ...WAVE25_ENGINE_MUTATIONS.map((m) => ({
    name: m.label,
    run: (): void => {
      const line = ENGINE_WIRING_CHECKS.filter((check) => check.name === m.record);
      assert.deepEqual(
        requirementCheckViolations(m.text, line, 'WAVE25'),
        expectedRecordViolation(line, m.record),
      );
    },
  })),
  {
    name: 'волна 25: проводка движка (метрики, кэши, кап, probe) — чисто',
    run: (): void => {
      assert.deepEqual(
        requirementCheckViolations(WAVE25_GOOD_ENGINE, WAVE25_ENGINE_CHECKS, 'WAVE25'),
        [],
      );
    },
  },
];

/**
 * Волна 31 (ошибка 132656d4): конец связи (стрелка/обрезка линии) — контур
 * пилюли облачка. Фикстура `LINK_ENDPOINT_GOOD_LAYOUT` — все записи
 * `LINK_ENDPOINT_CHECKS` в нужной форме; мутации возвращают прямоугольную
 * отсечку и краснят свой кейс.
 */
const LINK_ENDPOINT_GOOD_LAYOUT = [
  'export interface LinkEndpointShape {',
  '  halfWidth: number;',
  '  halfHeight: number;',
  '  radius: number;',
  '  cornerRadius: number;',
  '}',
  'export function linkEndpointClearance(',
  '  shape: LinkEndpointShape,',
  '  ux: number,',
  '  uy: number,',
  '): number {',
  '  const tSide = Math.min(tx, ty);',
  '  const maxRadius = Math.min(hw, hh);',
  '  const r = shape.cornerRadius > 0 ? Math.min(shape.cornerRadius, maxRadius) : 0;',
  '  if (!(r > 0)) {',
  '    return Number.isFinite(tSide) ? tSide : 0;',
  '  }',
  '  const ax = hw - r;',
  '  const ay = hh - r;',
  '  if (tSide * px <= ax + 1e-9 || tSide * py <= ay + 1e-9) {',
  '    return Number.isFinite(tSide) ? tSide : 0;',
  '  }',
  '  const b = ax * px + ay * py;',
  '  const disc = b * b - (ax * ax + ay * ay - r * r);',
  '  if (!(disc >= 0)) return Number.isFinite(tSide) ? tSide : 0;',
  '  return b + Math.sqrt(disc);',
  '}',
].join('\n');

const LINK_ENDPOINT_MUTATIONS: ReadonlyArray<{ record: string; label: string; text: string }> = [
  {
    record: 'волна 31: чистая linkEndpointClearance(shape, ux, uy)',
    label: 'LINK_ENDPOINT_CHECKS: функция linkEndpointClearance переименована — красный',
    text: LINK_ENDPOINT_GOOD_LAYOUT.replace(
      'export function linkEndpointClearance(',
      'export function rectClearance(',
    ),
  },
  {
    record: 'волна 31: дуга скругления — луч и окружность торца пилюли',
    label: 'LINK_ENDPOINT_CHECKS: дуга скругления заменена прямоугольной отсечкой — красный',
    text: LINK_ENDPOINT_GOOD_LAYOUT.replace(
      '  return b + Math.sqrt(disc);',
      '  return Number.isFinite(tSide) ? tSide : 0;',
    ),
  },
  {
    record: 'волна 31: прямоугольная отсечка остаётся только при cornerRadius = 0',
    label: 'LINK_ENDPOINT_CHECKS: ветка cornerRadius = 0 снята — красный',
    text: LINK_ENDPOINT_GOOD_LAYOUT.replace(
      '  if (!(r > 0)) {\n    return Number.isFinite(tSide) ? tSide : 0;\n  }',
      '  if (!(r > 0)) {\n    return 0;\n  }',
    ),
  },
  {
    record: 'волна 31: луч выходит через сторону габарита или дугу скругления',
    label: 'LINK_ENDPOINT_CHECKS: разграничение стороны и дуги снято — красный',
    text: LINK_ENDPOINT_GOOD_LAYOUT.replace(
      '  if (tSide * px <= ax + 1e-9 || tSide * py <= ay + 1e-9) {',
      '  if (false) {',
    ),
  },
];

const LINK_ENDPOINT_CASES: ReadonlyArray<{ name: string; run: () => void }> = [
  ...LINK_ENDPOINT_MUTATIONS.map((m) => ({
    name: m.label,
    run: (): void => {
      assert.deepEqual(
        requirementCheckViolations(m.text, LINK_ENDPOINT_CHECKS, 'LINK_ENDPOINT_CHECKS'),
        expectedRecordViolation(LINK_ENDPOINT_CHECKS, m.record),
      );
    },
  })),
  {
    name: 'LINK_ENDPOINT_CHECKS: все записи на месте — чисто',
    run: (): void => {
      assert.deepEqual(
        requirementCheckViolations(
          LINK_ENDPOINT_GOOD_LAYOUT,
          LINK_ENDPOINT_CHECKS,
          'LINK_ENDPOINT_CHECKS',
        ),
        [],
      );
    },
  },
];

/** Фикстура волны 31: форма конца связи — пилюля, стрелки и подсветка по контуру. */
const WAVE31_GOOD_ENGINE = [
  'function linkEndpointShape(node: TimelapseNode, scale: number): ArrowEndpointShape {',
  "  if (cloudMode === 'points') {",
  '    return {',
  '      halfWidth: 0,',
  '      halfHeight: 0,',
  '      radius: pointRadius(node.degree, node.highlighted || node.playbackNew) / scale,',
  '      cornerRadius: 0,',
  '    };',
  '  }',
  '  return {',
  '    halfWidth: node.cloudWidth / 2,',
  '    halfHeight: node.cloudHeight / 2,',
  '    radius: 0,',
  '    cornerRadius: cloudCornerRadius(node.cloudHeight),',
  '  };',
  '}',
  'export function arrowHeadGeometry(sx, sy, tx, ty, source, target, scaleNow) {',
  '  const sourceClear = linkEndpointClearance(source, ux, uy);',
  '  const targetClear = linkEndpointClearance(target, ux, uy);',
  '}',
  'function paintHighlightLine(link, ctx, scaleNow) {',
  '  const sourceClear = linkEndpointClearance(linkEndpointShape(s, scale), ux, uy);',
  '  const targetClear = linkEndpointClearance(linkEndpointShape(t, scale), ux, uy);',
  '}',
].join('\n');

const WAVE31_ENGINE_CHECKS = ENGINE_WIRING_CHECKS.filter((check) =>
  check.name.endsWith('(волна 31)'),
);

const WAVE31_ENGINE_MUTATIONS: ReadonlyArray<{ record: string; label: string; text: string }> = [
  {
    record: 'форма конца связи: облачко-пилюля (волна 31)',
    label: 'волна 31: движок — прямоугольная форма конца (cornerRadius 0) — красный',
    text: WAVE31_GOOD_ENGINE.replace(
      '    cornerRadius: cloudCornerRadius(node.cloudHeight),',
      '    cornerRadius: 0,',
    ),
  },
  {
    record: 'стрелки: остриё на контуре пилюли (волна 31)',
    label: 'волна 31: движок — стрелка по прямоугольной отсечке — красный',
    text: WAVE31_GOOD_ENGINE.replace(
      '  const sourceClear = linkEndpointClearance(source, ux, uy);\n  const targetClear = linkEndpointClearance(target, ux, uy);',
      '  const sourceClear = Math.min(source.halfWidth / Math.abs(ux), source.halfHeight / Math.abs(uy));\n  const targetClear = Math.min(target.halfWidth / Math.abs(ux), target.halfHeight / Math.abs(uy));',
    ),
  },
  {
    record: 'подсветка: линия обрезана по контуру пилюли (волна 31)',
    label: 'волна 31: движок — подсветка по прямоугольной отсечке — красный',
    text: WAVE31_GOOD_ENGINE.replace(
      '  const sourceClear = linkEndpointClearance(linkEndpointShape(s, scale), ux, uy);\n  const targetClear = linkEndpointClearance(linkEndpointShape(t, scale), ux, uy);',
      '  const sourceClear = Math.min(s.cloudWidth / 2 / Math.abs(ux), s.cloudHeight / 2 / Math.abs(uy));\n  const targetClear = Math.min(t.cloudWidth / 2 / Math.abs(ux), t.cloudHeight / 2 / Math.abs(uy));',
    ),
  },
];

const WAVE31_CASES: ReadonlyArray<{ name: string; run: () => void }> = [
  ...LINK_ENDPOINT_CASES,
  ...WAVE31_ENGINE_MUTATIONS.map((m) => ({
    name: m.label,
    run: (): void => {
      const line = ENGINE_WIRING_CHECKS.filter((check) => check.name === m.record);
      assert.deepEqual(
        requirementCheckViolations(m.text, line, 'WAVE31'),
        expectedRecordViolation(line, m.record),
      );
    },
  })),
  {
    name: 'волна 31: проводка движка (пилюля, стрелки, подсветка) — чисто',
    run: (): void => {
      assert.deepEqual(
        requirementCheckViolations(WAVE31_GOOD_ENGINE, WAVE31_ENGINE_CHECKS, 'WAVE31'),
        [],
      );
    },
  },
];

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
    name: 'moduleBoundaryViolations: engine без импорта force-graph — красный',
    run: () =>
      assert.deepEqual(
        moduleBoundaryViolations(boundaryMap({ [ENGINE_FILE]: 'const g = new ForceGraph(el);' }), PURE_MODULES),
        [`${ENGINE_FILE} не импортирует движок force-graph`],
      ),
  },
  {
    name: 'moduleBoundaryViolations: engine без new ForceGraph — красный',
    run: () =>
      assert.deepEqual(
        moduleBoundaryViolations(
          boundaryMap({ [ENGINE_FILE]: "import ForceGraph from 'force-graph';" }),
          PURE_MODULES,
        ),
        [`${ENGINE_FILE} не создаёт ForceGraph движка force-graph`],
      ),
  },
  {
    name: 'moduleBoundaryViolations: прямой импорт force-graph вне engine — красный',
    run: () =>
      assert.deepEqual(
        moduleBoundaryViolations(
          boundaryMap({ [SCREEN_FILE]: "import ForceGraph from 'force-graph';" }),
          PURE_MODULES,
        ),
        [`${SCREEN_FILE}: движок force-graph импортируется напрямую — только через engine.ts`],
      ),
  },
  {
    name: 'moduleBoundaryViolations: динамический импорт force-graph вне engine — красный',
    run: () =>
      assert.deepEqual(
        moduleBoundaryViolations(
          boundaryMap({ [SCREEN_FILE]: "const load = () => import('force-graph');" }),
          PURE_MODULES,
        ),
        [`${SCREEN_FILE}: движок force-graph импортируется напрямую — только через engine.ts`],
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
          boundaryMap({ 'lib/timelapse/layout.ts': "import type ForceGraph from 'force-graph';" }),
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
      assert.deepEqual(localeKeyViolations(new Map(), ['ru.ts'], ['timelapse.engine.unavailable']), [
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
          ['timelapse.engine.unavailable'],
        ),
        ["locales/en.ts: нет ключа 'timelapse.engine.unavailable'"],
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
          ['timelapse.engine.unavailable'],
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
  // --- Позитивы вызовов GE03/GE04 (ревизия 12): найден — чисто, снят — красный ---
  {
    name: 'позитив вызова GE03: вызов раскладки найден — чисто',
    run: () =>
      assert.deepEqual(
        positiveCheckViolations(
          GUARD_POSITIVE_CHECKS.filter((c) => c.name === 'позитив вызова: requirementCheckViolations(layout, CLOUD_NAME_LAYOUT_CHECKS, …)'),
          'requirementCheckViolations(' + "layout, CLOUD_NAME_LAYOUT_CHECKS, 'CLOUD_NAME_LAYOUT_CHECKS')",
        ),
        [],
      ),
  },
  {
    name: 'позитив вызова GE03: вызов раскладки снят — красный',
    run: () =>
      assert.deepEqual(
        positiveCheckViolations(
          GUARD_POSITIVE_CHECKS.filter((c) => c.name === 'позитив вызова: requirementCheckViolations(layout, CLOUD_NAME_LAYOUT_CHECKS, …)'),
          'requirementCheckViolations(other, CHECKS, ' + "'X')",
        ),
        ['позитив вызова: requirementCheckViolations(layout, CLOUD_NAME_LAYOUT_CHECKS, …): реальный вызов проверок раскладки имён снят из it (блокер GE03)'],
      ),
  },
  {
    name: 'позитив вызова GE04: вызов проводки найден — чисто',
    run: () =>
      assert.deepEqual(
        positiveCheckViolations(
          GUARD_POSITIVE_CHECKS.filter((c) => c.name === 'позитив вызова: проводка движка cloudNameWiringViolations'),
          'cloudNameWiringViolations' + '(engine, exportRecorder)',
        ),
        [],
      ),
  },
  {
    name: 'позитив вызова GE04: вызов проводки снят — красный',
    run: () =>
      assert.deepEqual(
        positiveCheckViolations(
          GUARD_POSITIVE_CHECKS.filter((c) => c.name === 'позитив вызова: проводка движка cloudNameWiringViolations'),
          'cloudNameWiringViolations' + '(other)',
        ),
        ['позитив вызова: проводка движка cloudNameWiringViolations: реальный вызов проверок проводки движка снят из it (блокер GE04)'],
      ),
  },
  // --- Позитив финального кадра покоя (ревизия 12): связан — чисто, разделён — красный ---
  {
    name: 'позитив вызова: финальный кадр покоя связан — чисто',
    run: () =>
      assert.deepEqual(
        positiveCheckViolations(
          GUARD_POSITIVE_CHECKS.filter((c) => c.name === 'позитив вызова: финальный кадр покоя связывает условие и requestRedraw();'),
          String.raw`const CLOUD_NAME_PRE_SETTLE =
  /if \(\s*nameLayoutState !== null &&\s*nameLayoutState\.hysteresisActive &&\s*now >= nameLayoutState\.updatedAtMs &&\s*now - nameLayoutState\.updatedAtMs >= CLOUD_NAME_LAYOUT_DEBOUNCE_MS\s*\) \{\s*requestRedraw\(\);\s*\}/;`,
        ),
        [],
      ),
  },
  {
    name: 'позитив вызова: финальный кадр покоя разделён — красный',
    run: () =>
      assert.deepEqual(
        positiveCheckViolations(
          GUARD_POSITIVE_CHECKS.filter((c) => c.name === 'позитив вызова: финальный кадр покоя связывает условие и requestRedraw();'),
          String.raw`const CLOUD_NAME_PRE_SETTLE =
  /if \(\s*nameLayoutState !== null &&\s*nameLayoutState\.hysteresisActive &&\s*now >= nameLayoutState\.updatedAtMs &&\s*now - nameLayoutState\.updatedAtMs >= CLOUD_NAME_LAYOUT_DEBOUNCE_MS\s*\) \{\s*\}/; requestRedraw();`,
        ),
        ['позитив вызова: финальный кадр покоя связывает условие и requestRedraw();: финальный кадр покоя: условие и requestRedraw(); в одном блоке, шаблон разделён (R12-E1)'],
      ),
  },
  // --- Записи HIDE_INACTIVE_CHECKS (волна 13): пропажа каждой конструкции ---
  {
    name: 'HIDE_INACTIVE_CHECKS: флаг hideInactive в индексе пропал — красный',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          HIDE_INACTIVE_GOOD_PROJECTION.replace(
            'const hideInactive = options.hideInactive === true;\n',
            '',
          ),
          HIDE_INACTIVE_CHECKS,
          'HIDE_INACTIVE_CHECKS',
        ),
        expectedRecordViolation(HIDE_INACTIVE_CHECKS, 'волна 13: опция hideInactive в индексе проекции'),
      ),
  },
  {
    name: 'HIDE_INACTIVE_CHECKS: скрытие неактуальной мысли пропало — красный',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          HIDE_INACTIVE_GOOD_PROJECTION.replace(
            'const active = snapshotApplies ? thought.active : true;\nif (hideInactive && !active) continue;\n',
            '',
          ),
          HIDE_INACTIVE_CHECKS,
          'HIDE_INACTIVE_CHECKS',
        ),
        expectedRecordViolation(
          HIDE_INACTIVE_CHECKS,
          'волна 13: неактуальная мысль скрывается при snapshotApplies',
        ),
      ),
  },
  {
    name: 'HIDE_INACTIVE_CHECKS: скрытие неактуальной связи пропало — красный',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          HIDE_INACTIVE_GOOD_PROJECTION.replace(
            '\nconst active = snapshotApplies ? link.active : true;\nif (hideInactive && !active) continue;',
            '',
          ),
          HIDE_INACTIVE_CHECKS,
          'HIDE_INACTIVE_CHECKS',
        ),
        expectedRecordViolation(
          HIDE_INACTIVE_CHECKS,
          'волна 13: неактуальная связь скрывается по собственной неактуальности',
        ),
      ),
  },
  {
    name: 'HIDE_INACTIVE_CHECKS: все записи на месте — чисто',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          HIDE_INACTIVE_GOOD_PROJECTION,
          HIDE_INACTIVE_CHECKS,
          'HIDE_INACTIVE_CHECKS',
        ),
        [],
      ),
  },
  // --- Записи CLOUD_NAME_LAYOUT_CHECKS (волна 16): пропажа каждой конструкции ---
  {
    name: 'CLOUD_NAME_LAYOUT_CHECKS: высота имени CLOUD_NAME_HEIGHT_PX пропала — красный',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          CLOUD_NAME_GOOD_LAYOUT.replace(
            'export const CLOUD_NAME_HEIGHT_PX = Math.round(CLOUD_NAME_FONT_PX * 1.2);\n',
            '',
          ),
          CLOUD_NAME_LAYOUT_CHECKS,
          'CLOUD_NAME_LAYOUT_CHECKS',
        ),
        expectedRecordViolation(
          CLOUD_NAME_LAYOUT_CHECKS,
          'волна 16: высота прямоугольника имени CLOUD_NAME_HEIGHT_PX',
        ),
      ),
  },
  {
    name: 'CLOUD_NAME_LAYOUT_CHECKS: раскладка layoutCloudNames пропала — красный',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          CLOUD_NAME_GOOD_LAYOUT.replace(
            'export function layoutCloudNames(input: CloudNameLayoutInput): Map<string, CloudNameLayoutEntry> {\n',
            '',
          ),
          CLOUD_NAME_LAYOUT_CHECKS,
          'CLOUD_NAME_LAYOUT_CHECKS',
        ),
        expectedRecordViolation(CLOUD_NAME_LAYOUT_CHECKS, 'волна 16: раскладка имён layoutCloudNames'),
      ),
  },
  {
    name: 'CLOUD_NAME_LAYOUT_CHECKS: дебаунс CLOUD_NAME_LAYOUT_DEBOUNCE_MS пропал — красный',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          CLOUD_NAME_GOOD_LAYOUT.replace('export const CLOUD_NAME_LAYOUT_DEBOUNCE_MS = 150;\n', ''),
          CLOUD_NAME_LAYOUT_CHECKS,
          'CLOUD_NAME_LAYOUT_CHECKS',
        ),
        expectedRecordViolation(
          CLOUD_NAME_LAYOUT_CHECKS,
          'волна 16: дебаунс раскладки CLOUD_NAME_LAYOUT_DEBOUNCE_MS = 150',
        ),
      ),
  },
  {
    name: 'CLOUD_NAME_LAYOUT_CHECKS: дебаунс без жеста снят — красный',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          CLOUD_NAME_GOOD_LAYOUT.replace(
            '    nowMs - previous.updatedAtMs < CLOUD_NAME_LAYOUT_DEBOUNCE_MS',
            '    nowMs - previous.updatedAtMs < 0',
          ),
          CLOUD_NAME_LAYOUT_CHECKS,
          'CLOUD_NAME_LAYOUT_CHECKS',
        ),
        expectedRecordViolation(
          CLOUD_NAME_LAYOUT_CHECKS,
          'волна 16: дебаунс 150 мс без жеста возвращает предыдущую раскладку',
        ),
      ),
  },
  {
    name: 'CLOUD_NAME_LAYOUT_CHECKS: запас CLOUD_NAME_LAYOUT_MARGIN_PX пропал — красный',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          CLOUD_NAME_GOOD_LAYOUT.replace('export const CLOUD_NAME_LAYOUT_MARGIN_PX = 12;\n', ''),
          CLOUD_NAME_LAYOUT_CHECKS,
          'CLOUD_NAME_LAYOUT_CHECKS',
        ),
        expectedRecordViolation(
          CLOUD_NAME_LAYOUT_CHECKS,
          'волна 16: запас стабильности CLOUD_NAME_LAYOUT_MARGIN_PX = 12',
        ),
      ),
  },
  {
    name: 'CLOUD_NAME_LAYOUT_CHECKS: допуск перекрытия вернулся — красный',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          `${CLOUD_NAME_GOOD_LAYOUT}\nexport const CLOUD_NAME_LAYOUT_TOLERANCE_PX = 13;`,
          CLOUD_NAME_LAYOUT_CHECKS,
          'CLOUD_NAME_LAYOUT_CHECKS',
        ),
        expectedRecordViolation(
          CLOUD_NAME_LAYOUT_CHECKS,
          'волна 16: допуск перекрытия удалён (ревизия 12)',
        ),
      ),
  },
  {
    name: 'CLOUD_NAME_LAYOUT_CHECKS: порог движения CLOUD_NAME_LAYOUT_MOTION_EPS_PX пропал — красный',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          CLOUD_NAME_GOOD_LAYOUT.replace('export const CLOUD_NAME_LAYOUT_MOTION_EPS_PX = 0.05;\n', ''),
          CLOUD_NAME_LAYOUT_CHECKS,
          'CLOUD_NAME_LAYOUT_CHECKS',
        ),
        expectedRecordViolation(
          CLOUD_NAME_LAYOUT_CHECKS,
          'волна 16: порог движения CLOUD_NAME_LAYOUT_MOTION_EPS_PX = 0.05',
        ),
      ),
  },
  {
    name: 'CLOUD_NAME_LAYOUT_CHECKS: один проход по весу нарушен — красный',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          CLOUD_NAME_GOOD_LAYOUT.replace(
            '  for (const c of colliding) {\n    const prev = previous.get(c.id);\n',
            '  for (const c of colliding) {\n',
          ),
          CLOUD_NAME_LAYOUT_CHECKS,
          'CLOUD_NAME_LAYOUT_CHECKS',
        ),
        expectedRecordViolation(
          CLOUD_NAME_LAYOUT_CHECKS,
          'волна 16: один проход по весу без удержанных и новых',
        ),
      ),
  },
  {
    name: 'CLOUD_NAME_LAYOUT_CHECKS: удержание стороны без строгой проверки — красный',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          CLOUD_NAME_GOOD_LAYOUT.replace(
            '      if (!occupied.some((other) => cloudNameRectsOverlap(other, keptRect))) {',
            '      if (true) {',
          ),
          CLOUD_NAME_LAYOUT_CHECKS,
          'CLOUD_NAME_LAYOUT_CHECKS',
        ),
        expectedRecordViolation(
          CLOUD_NAME_LAYOUT_CHECKS,
          'волна 16: удержание стороны только при строгом непересечении',
        ),
      ),
  },
  {
    name: 'CLOUD_NAME_LAYOUT_CHECKS: включение нового без запаса — красный',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          CLOUD_NAME_GOOD_LAYOUT.replace(
            '        const withMargin = cloudNameRectWithMargin(candidateRect, marginPx);',
            '        const withMargin = candidateRect;',
          ),
          CLOUD_NAME_LAYOUT_CHECKS,
          'CLOUD_NAME_LAYOUT_CHECKS',
        ),
        expectedRecordViolation(
          CLOUD_NAME_LAYOUT_CHECKS,
          'волна 16: включение нового имени только с запасом',
        ),
      ),
  },
  {
    name: 'CLOUD_NAME_LAYOUT_CHECKS: перекрытие в окне дебаунса не пересчитывается — красный',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          CLOUD_NAME_GOOD_LAYOUT.replace(
            '    const layout = stabilizeCloudNameLayout({',
            '    const layout = layoutCloudNames({',
          ),
          CLOUD_NAME_LAYOUT_CHECKS,
          'CLOUD_NAME_LAYOUT_CHECKS',
        ),
        expectedRecordViolation(
          CLOUD_NAME_LAYOUT_CHECKS,
          'волна 16: перекрытие в окне дебаунса пересчитывает раскладку',
        ),
      ),
  },
  {
    name: 'CLOUD_NAME_LAYOUT_CHECKS: точная раскладка в покое не выдаётся — красный',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          CLOUD_NAME_GOOD_LAYOUT.replace(
            '      layoutCloudNames(input),',
            '      previous.layout,',
          ),
          CLOUD_NAME_LAYOUT_CHECKS,
          'CLOUD_NAME_LAYOUT_CHECKS',
        ),
        expectedRecordViolation(
          CLOUD_NAME_LAYOUT_CHECKS,
          'волна 16: точная раскладка в покое после дебаунса',
        ),
      ),
  },
  {
    name: 'CLOUD_NAME_LAYOUT_CHECKS: stabilizeCloudNameLayout пропал — красный',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          CLOUD_NAME_GOOD_LAYOUT.replace(
            'export function stabilizeCloudNameLayout(\n  input: CloudNameStabilizeInput,\n): Map<string, CloudNameLayoutEntry> {\n',
            '',
          ),
          CLOUD_NAME_LAYOUT_CHECKS,
          'CLOUD_NAME_LAYOUT_CHECKS',
        ),
        expectedRecordViolation(
          CLOUD_NAME_LAYOUT_CHECKS,
          'волна 16: гистерезис раскладки stabilizeCloudNameLayout',
        ),
      ),
  },
  {
    name: 'CLOUD_NAME_LAYOUT_CHECKS: advanceCloudNameLayout пропал — красный',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          CLOUD_NAME_GOOD_LAYOUT.replace(
            'export function advanceCloudNameLayout(\n  previous: CloudNameLayoutAdapterState | null,\n  input: CloudNameLayoutInput,\n  context: CloudNameLayoutAdapterContext,\n  nowMs: number,\n): CloudNameLayoutAdapterState {\n',
            '',
          ),
          CLOUD_NAME_LAYOUT_CHECKS,
          'CLOUD_NAME_LAYOUT_CHECKS',
        ),
        expectedRecordViolation(
          CLOUD_NAME_LAYOUT_CHECKS,
          'волна 16: адаптер раскладки advanceCloudNameLayout',
        ),
      ),
  },
  {
    name: 'CLOUD_NAME_LAYOUT_CHECKS: прямоугольник cloudNameRect пропал — красный',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          CLOUD_NAME_GOOD_LAYOUT.replace('export function cloudNameRect(\n', ''),
          CLOUD_NAME_LAYOUT_CHECKS,
          'CLOUD_NAME_LAYOUT_CHECKS',
        ),
        expectedRecordViolation(CLOUD_NAME_LAYOUT_CHECKS, 'волна 16: прямоугольник имени cloudNameRect'),
      ),
  },
  {
    name: 'CLOUD_NAME_LAYOUT_CHECKS: пересечение cloudNameRectsOverlap пропало — красный',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          CLOUD_NAME_GOOD_LAYOUT.replace(
            'export function cloudNameRectsOverlap(a: CloudNameRect, b: CloudNameRect): boolean {\n',
            '',
          ),
          CLOUD_NAME_LAYOUT_CHECKS,
          'CLOUD_NAME_LAYOUT_CHECKS',
        ),
        expectedRecordViolation(
          CLOUD_NAME_LAYOUT_CHECKS,
          'волна 16: пересечение прямоугольников cloudNameRectsOverlap',
        ),
      ),
  },
  {
    name: 'CLOUD_NAME_LAYOUT_CHECKS: группа «всегда» cloudNameAlways пропала — красный',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          CLOUD_NAME_GOOD_LAYOUT.replace(
            'export function cloudNameAlways(candidate: CloudNameCandidate, selectionActive: boolean): boolean {\n',
            '',
          ),
          CLOUD_NAME_LAYOUT_CHECKS,
          'CLOUD_NAME_LAYOUT_CHECKS',
        ),
        expectedRecordViolation(CLOUD_NAME_LAYOUT_CHECKS, 'волна 16: группа «всегда с именем» cloudNameAlways'),
      ),
  },
  {
    name: 'CLOUD_NAME_LAYOUT_CHECKS: порядок cloudNameOrder пропал — красный',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          CLOUD_NAME_GOOD_LAYOUT.replace('export function cloudNameOrder(\n', ''),
          CLOUD_NAME_LAYOUT_CHECKS,
          'CLOUD_NAME_LAYOUT_CHECKS',
        ),
        expectedRecordViolation(CLOUD_NAME_LAYOUT_CHECKS, 'волна 16: порядок раскладки cloudNameOrder'),
      ),
  },
  {
    name: 'CLOUD_NAME_LAYOUT_CHECKS: порог 1000 вернулся — красный',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          `${CLOUD_NAME_GOOD_LAYOUT}\nexport const CLOUD_NAME_HIDE_FROM_COUNT = 1000;`,
          CLOUD_NAME_LAYOUT_CHECKS,
          'CLOUD_NAME_LAYOUT_CHECKS',
        ),
        expectedRecordViolation(
          CLOUD_NAME_LAYOUT_CHECKS,
          'волна 16: пороги 1000/2000/10 и старые решения удалены',
        ),
      ),
  },
  {
    name: 'CLOUD_NAME_LAYOUT_CHECKS: ветка size пропала — красный',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          CLOUD_NAME_GOOD_LAYOUT.replace(
            "    if (!Number.isFinite(c.detail) || c.detail >= 0.99) {\n      entry.reason = 'size';\n      continue;\n    }\n",
            '',
          ),
          CLOUD_NAME_LAYOUT_CHECKS,
          'CLOUD_NAME_LAYOUT_CHECKS',
        ),
        expectedRecordViolation(CLOUD_NAME_LAYOUT_CHECKS, 'волна 16: детальное облачко и малый размер дают size'),
      ),
  },
  {
    name: 'CLOUD_NAME_LAYOUT_CHECKS: ветка inactive пропала — красный',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          CLOUD_NAME_GOOD_LAYOUT.replace(
            "    if (!isAlways && c.inactive) {\n      entry.reason = 'inactive';\n      continue;\n    }\n",
            '',
          ),
          CLOUD_NAME_LAYOUT_CHECKS,
          'CLOUD_NAME_LAYOUT_CHECKS',
        ),
        expectedRecordViolation(CLOUD_NAME_LAYOUT_CHECKS, 'волна 16: неактивная — inactive, кроме «всегда»'),
      ),
  },
  {
    name: 'CLOUD_NAME_LAYOUT_CHECKS: ветка collision пропала — красный',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          CLOUD_NAME_GOOD_LAYOUT.replace("    entry.reason = 'collision';", "    entry.reason = 'other';"),
          CLOUD_NAME_LAYOUT_CHECKS,
          'CLOUD_NAME_LAYOUT_CHECKS',
        ),
        expectedRecordViolation(
          CLOUD_NAME_LAYOUT_CHECKS,
          'волна 16: занято сверху — под облачком, занято и там — collision',
        ),
      ),
  },
  {
    name: 'CLOUD_NAME_LAYOUT_CHECKS: предикат cloudSilhouetteInView пропал — красный',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          CLOUD_NAME_GOOD_LAYOUT.replace('export function cloudSilhouetteInView(\n', ''),
          CLOUD_NAME_LAYOUT_CHECKS,
          'CLOUD_NAME_LAYOUT_CHECKS',
        ),
        expectedRecordViolation(
          CLOUD_NAME_LAYOUT_CHECKS,
          'волна 16: предикат видимости cloudSilhouetteInView',
        ),
      ),
  },
  {
    name: 'CLOUD_NAME_LAYOUT_CHECKS: все записи на месте — чисто',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          CLOUD_NAME_GOOD_LAYOUT,
          CLOUD_NAME_LAYOUT_CHECKS,
          'CLOUD_NAME_LAYOUT_CHECKS',
        ),
        [],
      ),
  },
  // --- Камера: ранний выход followDemoCamera и probe nameShown (волна 12/14) ---
  {
    name: 'камера: ранний return в followDemoCamera — красный (волна 12)',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          FOLLOW_DEMO_GOOD_ENGINE.replace(
            'function followDemoCamera(dtMs = 0): void {',
            'function followDemoCamera(dtMs = 0): void {\n    return;',
          ),
          ENGINE_WIRING_CHECKS.filter((check) => check.name === FOLLOW_DEMO_CAMERA_NAME),
          'FOLLOW_DEMO_CAMERA',
        ),
        [`${FOLLOW_DEMO_CAMERA_NAME}: ${FOLLOW_DEMO_CAMERA_REASON}`],
      ),
  },
  {
    name: 'камера: followDemoCamera без раннего return — чисто (волна 12)',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          FOLLOW_DEMO_GOOD_ENGINE,
          ENGINE_WIRING_CHECKS.filter((check) => check.name === FOLLOW_DEMO_CAMERA_NAME),
          'FOLLOW_DEMO_CAMERA',
        ),
        [],
      ),
  },
  // --- Линия подсветки без утолщения (волна 20, ошибка e696e23f) ---
  {
    name: 'подсветка связи: толщина без капа (linkWidthPx(link)/scale) — красный (волна 25)',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          HIGHLIGHT_LINE_GOOD_ENGINE.replace(
            'const lineWidth = linkScreenWidthFor(link, scale) / scale;',
            'const lineWidth = linkWidthPx(link) / scale;',
          ),
          ENGINE_WIRING_CHECKS.filter((check) => check.name === HIGHLIGHT_LINE_NAME),
          'HIGHLIGHT_LINE',
        ),
        [`${HIGHLIGHT_LINE_NAME}: ${HIGHLIGHT_LINE_REASON}`],
      ),
  },
  {
    name: 'подсветка связи: толщина с добавкой — красный (волна 20)',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          HIGHLIGHT_LINE_GOOD_ENGINE.replace(
            'const lineWidth = linkScreenWidthFor(link, scale) / scale;',
            'const lineWidth = (linkScreenWidthFor(link, scale) + LINK_HIGHLIGHT_EXTRA_WIDTH_PX) / scale;',
          ),
          ENGINE_WIRING_CHECKS.filter((check) => check.name === HIGHLIGHT_LINE_NAME),
          'HIGHLIGHT_LINE',
        ),
        [`${HIGHLIGHT_LINE_NAME}: ${HIGHLIGHT_LINE_REASON}`],
      ),
  },
  {
    name: 'подсветка связи: присваивание ширины с добавкой — красный (волна 20)',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          HIGHLIGHT_LINE_GOOD_ENGINE.replace(
            'ctx.lineWidth = lineWidth;',
            'ctx.lineWidth = lineWidth + 2;',
          ),
          ENGINE_WIRING_CHECKS.filter((check) => check.name === HIGHLIGHT_LINE_NAME),
          'HIGHLIGHT_LINE',
        ),
        [`${HIGHLIGHT_LINE_NAME}: ${HIGHLIGHT_LINE_REASON}`],
      ),
  },
  {
    name: 'подсветка связи: толщина как у обычной линии — чисто (волна 20)',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          HIGHLIGHT_LINE_GOOD_ENGINE,
          ENGINE_WIRING_CHECKS.filter((check) => check.name === HIGHLIGHT_LINE_NAME),
          'HIGHLIGHT_LINE',
        ),
        [],
      ),
  },
  // --- Внешняя подсветка целей полосы дневниковых записей (волна 21, d6c99732) ---
  {
    name: 'внешняя подсветка: setExternalHover без снятия на воспроизведении — красный (волна 21)',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          EXTERNAL_HOVER_GOOD_ENGINE.replace(
            'const next = playing ? null : externalHoverNext(externalHover, targets);',
            'const next = targets;',
          ),
          ENGINE_WIRING_CHECKS.filter((check) => check.name === EXTERNAL_HOVER_NAME),
          'EXTERNAL_HOVER',
        ),
        [`${EXTERNAL_HOVER_NAME}: ${EXTERNAL_HOVER_REASON}`],
      ),
  },
  {
    name: 'внешняя подсветка: setExternalHover в форме волны 21 — чисто (волна 21)',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          EXTERNAL_HOVER_GOOD_ENGINE,
          ENGINE_WIRING_CHECKS.filter((check) => check.name === EXTERNAL_HOVER_NAME),
          'EXTERNAL_HOVER',
        ),
        [],
      ),
  },
  {
    name: 'внешняя подсветка: collectHoverHighlight без объединения целей — красный (волна 21)',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          EXTERNAL_HOVER_GOOD_ENGINE.replace('centers.add(center);', 'centers.delete(center);'),
          ENGINE_WIRING_CHECKS.filter((check) => check.name === EXTERNAL_HOVER_UNION_NAME),
          'EXTERNAL_HOVER_UNION',
        ),
        [`${EXTERNAL_HOVER_UNION_NAME}: ${EXTERNAL_HOVER_UNION_REASON}`],
      ),
  },
  {
    name: 'внешняя подсветка: объединение в collectHoverHighlight — чисто (волна 21)',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          EXTERNAL_HOVER_GOOD_ENGINE,
          ENGINE_WIRING_CHECKS.filter((check) => check.name === EXTERNAL_HOVER_UNION_NAME),
          'EXTERNAL_HOVER_UNION',
        ),
        [],
      ),
  },
  {
    name: 'внешняя подсветка: сброс в clear снят — красный (волна 21)',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          EXTERNAL_HOVER_GOOD_ENGINE.replace(
            '    clear() {\n      externalHover = null;\n    },',
            '    clear() {\n    },',
          ),
          ENGINE_WIRING_CHECKS.filter((check) => check.name === EXTERNAL_HOVER_RESET_NAME),
          'EXTERNAL_HOVER_RESET',
        ),
        [`${EXTERNAL_HOVER_RESET_NAME}: ${EXTERNAL_HOVER_RESET_REASON}`],
      ),
  },
  {
    name: 'внешняя подсветка: сброс на setData/startPlayback/clear — чисто (волна 21)',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          EXTERNAL_HOVER_GOOD_ENGINE,
          ENGINE_WIRING_CHECKS.filter((check) => check.name === EXTERNAL_HOVER_RESET_NAME),
          'EXTERNAL_HOVER_RESET',
        ),
        [],
      ),
  },
  // --- Проводка раскладки имён волны 16: раскладка, гейт, экспорт, probe, setData ---
  {
    name: 'cloudNameWiringViolations: probe без записи раскладки — красный',
    run: () =>
      assert.deepEqual(
        cloudNameWiringViolations(
          CLOUD_NAME_GOOD_ENGINE.replace(
            'const nameShown = nameEntry?.shown === true;',
            'const nameShown = false;',
          ),
        ),
        [
          'probe().nameShown/namePlacement/nameSuppressReason не берутся из раскладки кадра nameLayoutLastFrame',
        ],
      ),
  },
  {
    name: 'cloudNameWiringViolations: без stabilize — красный',
    run: () =>
      assert.deepEqual(
        cloudNameWiringViolations(
          CLOUD_NAME_GOOD_ENGINE.replaceAll('stabilizeCloudNameLayout(', 'otherLayout('),
        ),
        [
          'engine.ts не обращается к стабилизации раскладки имён stabilizeCloudNameLayout',
          'buildExportClouds не применяет stabilizeCloudNameLayout по предыдущему кадру ролика с настройками и признаком отбора',
        ],
      ),
  },
  {
    name: 'cloudNameWiringViolations: отменённые решения волны 14 вернулись — красный',
    run: () =>
      assert.deepEqual(
        cloudNameWiringViolations(
          `${CLOUD_NAME_GOOD_ENGINE}\ncloudNameSuppressed({});`,
        ),
        [
          'engine.ts хранит отменённые пороги/решения волны 14 (cloudNameSuppressed/cloudNamesMode/cloudNameShown/CLOUD_NAME_HIDE_*)',
        ],
      ),
  },
  {
    name: 'cloudNameWiringViolations: гейт paintCloud снят — красный',
    run: () =>
      assert.deepEqual(
        cloudNameWiringViolations(
          CLOUD_NAME_GOOD_ENGINE.replace(
            "if (placement !== 'none') {",
            "if (placement === 'none') {",
          ),
        ),
        ['paintCloud: drawCloudName не под гейтом раскладки при detail < 0.99'],
      ),
  },
  {
    name: 'cloudNameWiringViolations: лишний вызов drawCloudName — красный',
    run: () =>
      assert.deepEqual(
        cloudNameWiringViolations(
          `${CLOUD_NAME_GOOD_ENGINE}\nfunction extra() { drawCloudName(ctx, node, w, h, placement); }`,
        ),
        ['drawCloudName: вызовов 3 вместо одного в paintCloud под гейтом'],
      ),
  },
  {
    name: 'cloudNameWiringViolations: раскладка после тика снята — красный',
    run: () =>
      assert.deepEqual(
        cloudNameWiringViolations(
          CLOUD_NAME_GOOD_ENGINE.replace('      gapPx: CLOUD_NAME_GAP_PX,\n', ''),
        ),
        [
          'раскладка имён не считается после тика симуляции (ensureNameLayoutFrame) до отрисовки узлов; сброс кадра в onRenderFramePre не найден',
        ],
      ),
  },
  {
    name: 'cloudNameWiringViolations: адаптер дебаунса снят — красный',
    run: () =>
      assert.deepEqual(
        cloudNameWiringViolations(
          CLOUD_NAME_GOOD_ENGINE.replaceAll('advanceCloudNameLayout(', 'otherLayout('),
        ),
        [
          'раскладка имён не считается после тика симуляции (ensureNameLayoutFrame) до отрисовки узлов; сброс кадра в onRenderFramePre не найден',
          'раскладка имён в адаптере не проходит дебаунс/стабилизацию advanceCloudNameLayout (ревизия 12)',
        ],
      ),
  },
  {
    name: 'cloudNameWiringViolations: финальный кадр покоя снят — красный',
    run: () =>
      assert.deepEqual(
        cloudNameWiringViolations(
          CLOUD_NAME_GOOD_ENGINE.replace('  requestRedraw();\n', ''),
        ),
        [
          'нет финального кадра покоя: условие гистерезиса и requestRedraw(); не связаны одним блоком (ревизия 12)',
        ],
      ),
  },
  {
    name: 'cloudNameWiringViolations: requestRedraw вне блока покоя — красный',
    run: () =>
      assert.deepEqual(
        cloudNameWiringViolations(
          CLOUD_NAME_GOOD_ENGINE.replace(
            '  requestRedraw();\n',
            '}\nrequestRedraw();\nif (false) {\n',
          ),
        ),
        [
          'нет финального кадра покоя: условие гистерезиса и requestRedraw(); не связаны одним блоком (ревизия 12)',
        ],
      ),
  },
  {
    name: 'cloudNameWiringViolations: graph2ScreenCoords в проходе счёта — красный',
    run: () =>
      assert.deepEqual(
        cloudNameWiringViolations(
          CLOUD_NAME_GOOD_ENGINE.replace(
            '  function countCloudsInView(originX, originY, scale, width, height, at) {',
            '  function countCloudsInView(originX, originY, scale, width, height, at) {\n    graph.graph2ScreenCoords(0, 0);',
          ),
        ),
        ['countCloudsInView зовёт graph2ScreenCoords на мысль — нужен проход по трансляции камеры'],
      ),
  },
  {
    name: 'cloudNameWiringViolations: проход счёта без предиката — красный',
    run: () =>
      assert.deepEqual(
        cloudNameWiringViolations(
          CLOUD_NAME_GOOD_ENGINE.replace('cloudSilhouetteInView(', 'someCheck('),
        ),
        ['countCloudsInView не использует общий предикат cloudSilhouetteInView'],
      ),
  },
  {
    name: 'cloudNameWiringViolations: countCloudsInView не найдена — красный',
    run: () =>
      assert.deepEqual(
        cloudNameWiringViolations(
          CLOUD_NAME_GOOD_ENGINE.replace(
            / {2}function countCloudsInView\([\s\S]*?\n {2}\}\n/,
            '',
          ),
        ),
        ['countCloudsInView не найдена'],
      ),
  },
  {
    name: 'cloudNameWiringViolations: ключ кэша без настройки — красный',
    run: () =>
      assert.deepEqual(
        cloudNameWiringViolations(
          CLOUD_NAME_GOOD_ENGINE.replace(
            'const key = `${node.title}|${maxNameWidthPx}`;',
            'const key = node.title;',
          ),
        ),
        ['кэш ширины имени не ключуется настройкой maxNameWidthPx'],
      ),
  },
  {
    name: 'cloudNameWiringViolations: экспорт без hovered=false — красный',
    run: () =>
      assert.deepEqual(
        cloudNameWiringViolations(
          CLOUD_NAME_GOOD_ENGINE.replace('    hovered: false,\n', '    hovered: true,\n'),
        ),
        ['buildExportClouds не строит кандидатов имён с hovered=false и открытой мыслью'],
      ),
  },
  {
    name: 'cloudNameWiringViolations: экспорт без stabilize — красный',
    run: () =>
      assert.deepEqual(
        cloudNameWiringViolations(
          CLOUD_NAME_GOOD_ENGINE.replace(
            '  const exportNameLayout = stabilizeCloudNameLayout({',
            '  const exportNameLayout = layoutCloudNames({',
          ),
        ),
        [
          'engine.ts не обращается к стабилизации раскладки имён stabilizeCloudNameLayout',
          'buildExportClouds не применяет stabilizeCloudNameLayout по предыдущему кадру ролика с настройками и признаком отбора',
        ],
      ),
  },
  {
    name: 'cloudNameWiringViolations: экспорт без placement — красный',
    run: () =>
      assert.deepEqual(
        cloudNameWiringViolations(
          CLOUD_NAME_GOOD_ENGINE.replace(
            "  const shownName = entry !== undefined && entry.placement !== 'none';",
            '  const shownName = entry !== undefined;',
          ),
        ),
        ['buildExportClouds не ставит имя над/под мини-облачком по placement раскладки'],
      ),
  },
  {
    name: 'cloudNameWiringViolations: probe без полей верхнего уровня — красный',
    run: () =>
      assert.deepEqual(
        cloudNameWiringViolations(
          CLOUD_NAME_GOOD_ENGINE.replace('\nmaxNameWidthPx,\n', '\n'),
        ),
        [
          'probe() не отдаёт настройки имён/отбор/namesDrawn/hoveredNodeId и поузловые nameShown/namePlacement/nameSuppressReason',
        ],
      ),
  },
  {
    name: 'cloudNameWiringViolations: probe без поузловых полей — красный',
    run: () =>
      assert.deepEqual(
        cloudNameWiringViolations(
          CLOUD_NAME_GOOD_ENGINE.replace('namePlacement,\n', ''),
        ),
        [
          'probe() не отдаёт настройки имён/отбор/namesDrawn/hoveredNodeId и поузловые nameShown/namePlacement/nameSuppressReason',
        ],
      ),
  },
  {
    name: 'cloudNameWiringViolations: setData без настроек имён — красный',
    run: () =>
      assert.deepEqual(
        cloudNameWiringViolations(
          CLOUD_NAME_GOOD_ENGINE.replace('selectionActive = opts.selectionActive === true;\n', ''),
        ),
        [
          'setData не применяет minNameWidthPx/maxNameWidthPx/selectionActive без перезагрузки данных',
        ],
      ),
  },
  {
    name: 'cloudNameWiringViolations: setData без сброса стабилизации — красный',
    run: () =>
      assert.deepEqual(
        cloudNameWiringViolations(
          CLOUD_NAME_GOOD_ENGINE.replace(
            'nameLayoutState = null;\nexportNameLayoutState = null;\n',
            '',
          ),
        ),
        [
          'setData не сбрасывает стабилизацию раскладки имён при смене данных (ревизия 12)',
        ],
      ),
  },
  {
    name: 'cloudNameWiringViolations: setPosition без сброса имён — красный',
    run: () =>
      assert.deepEqual(
        cloudNameWiringViolations(
          CLOUD_NAME_GOOD_ENGINE.replace(
            '  positionMs = ms;\n  nameLayoutState = null;\n  if (graph === null || !ready) return;',
            '  positionMs = ms;\n  if (graph === null || !ready) return;',
          ),
        ),
        [
          'setPosition не сбрасывает nameLayoutState — ручная смена даты начинает с неточного кадра (ревизия 12)',
        ],
      ),
  },
  {
    name: 'cloudNameWiringViolations: clear без сброса имён — красный',
    run: () =>
      assert.deepEqual(
        cloudNameWiringViolations(
          CLOUD_NAME_GOOD_ENGINE.replace(
            '  nameLayoutState = null;\n  exportNameLayoutState = null;\n  nameLayoutLastFrame = new Map();',
            '  nameLayoutLastFrame = new Map();',
          ),
        ),
        ['clear не сбрасывает nameLayoutState/exportNameLayoutState (ревизия 12)'],
      ),
  },
  {
    name: 'cloudNameWiringViolations: beginExportRecording без сброса раскладки ролика — красный',
    run: () =>
      assert.deepEqual(
        cloudNameWiringViolations(
          CLOUD_NAME_GOOD_ENGINE.replace(
            'beginExportRecording() {\n  exportNameLayoutState = null;\n}',
            'beginExportRecording() {\n}',
          ),
        ),
        [
          'beginExportRecording не сбрасывает exportNameLayoutState — первый кадр ролика не точный (ревизия 12)',
        ],
      ),
  },
  {
    name: 'cloudNameWiringViolations: recorder без вызова beginExportRecording — красный',
    run: () =>
      assert.deepEqual(
        cloudNameWiringViolations(
          CLOUD_NAME_GOOD_ENGINE,
          CLOUD_NAME_GOOD_RECORDER.replace('options.engine.beginExportRecording?.();\n', ''),
        ),
        [
          'export-recorder: startTimelapseRecording не вызывает engine.beginExportRecording — раскладка имён ролика не начинается с чистого листа (ревизия 12)',
        ],
      ),
  },
  {
    name: 'cloudNameWiringViolations: namesDrawn без уникальности — красный',
    run: () =>
      assert.deepEqual(
        cloudNameWiringViolations(
          CLOUD_NAME_GOOD_ENGINE.replace('!namesDrawnIds.has(node.id)', 'true'),
        ),
        ['namesDrawn не считает уникальные мысли за кадр'],
      ),
  },
  {
    name: 'cloudNameWiringViolations: демо-имя не по ширине облачка — красный',
    run: () =>
      assert.deepEqual(
        cloudNameWiringViolations(
          CLOUD_NAME_GOOD_ENGINE.replace(
            '    screenWidth = node.cloudWidth * scaleNow;',
            '    screenWidth = visual.width;',
          ),
        ),
        ['демо-мысль: ширина имени не по cloudWidth × zoom (ревизия 7)'],
      ),
  },
  {
    name: 'cloudNameWiringViolations: проводка волны 16 цела — чисто',
    run: () =>
      assert.deepEqual(
        cloudNameWiringViolations(CLOUD_NAME_GOOD_ENGINE, CLOUD_NAME_GOOD_RECORDER),
        [],
      ),
  },
  // --- Волна 18: LINK_ARROW_CHECKS (чистая альфа стрелки) ---
  {
    name: 'LINK_ARROW_CHECKS: функция linkArrowAlpha пропала — красный',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          LINK_ARROW_GOOD_LAYOUT.replace('export function linkArrowAlpha', 'export function arrowAlpha'),
          LINK_ARROW_CHECKS,
          'LINK_ARROW_CHECKS',
        ),
        expectedRecordViolation(
          LINK_ARROW_CHECKS,
          'волна 18: альфа стрелки linkArrowAlpha по экранным ширинам концов',
        ),
      ),
  },
  {
    name: 'LINK_ARROW_CHECKS: минимум cloudDetailFactor пропал — красный',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          LINK_ARROW_GOOD_LAYOUT.replace(
            '  return Math.min(cloudDetailFactor(sourceScreenWidthPx), cloudDetailFactor(targetScreenWidthPx));\n',
            '  return 1;\n',
          ),
          LINK_ARROW_CHECKS,
          'LINK_ARROW_CHECKS',
        ),
        expectedRecordViolation(
          LINK_ARROW_CHECKS,
          'волна 18: альфа стрелки — минимум cloudDetailFactor источника и цели',
        ),
      ),
  },
  {
    name: 'LINK_ARROW_CHECKS: пороги 48/112 px изменены — красный',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          LINK_ARROW_GOOD_LAYOUT.replace(
            'export const CLOUD_MINI_MAX_PX = 48;',
            'export const CLOUD_MINI_MAX_PX = 40;',
          ),
          LINK_ARROW_CHECKS,
          'LINK_ARROW_CHECKS',
        ),
        expectedRecordViolation(
          LINK_ARROW_CHECKS,
          'волна 18: пороги детальности облачка 48/112 px — пороги стрелки',
        ),
      ),
  },
  {
    name: 'LINK_ARROW_CHECKS: все записи на месте — чисто',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(LINK_ARROW_GOOD_LAYOUT, LINK_ARROW_CHECKS, 'LINK_ARROW_CHECKS'),
        [],
      ),
  },
  // --- Волна 18: linkArrowWiringViolations (проводка стрелок в движке и экспорте) ---
  {
    name: 'linkArrowWiringViolations: linkArrowAlpha не применяется — красный',
    run: () =>
      assert.deepEqual(
        linkArrowWiringViolations(
          LINK_ARROW_GOOD_ENGINE.replace(
            'return linkArrowAlpha(link.sNode.cloudWidth * scale, link.tNode.cloudWidth * scale);',
            'return 1;',
          ),
          LINK_ARROW_GOOD_EXPORT,
        ),
        ['engine.ts не применяет linkArrowAlpha — альфа стрелок не зависит от детальности концов'],
      ),
  },
  {
    name: 'linkArrowWiringViolations: альфа не по ширинам концов — красный',
    run: () =>
      assert.deepEqual(
        linkArrowWiringViolations(
          LINK_ARROW_GOOD_ENGINE.replace(
            'return linkArrowAlpha(link.sNode.cloudWidth * scale, link.tNode.cloudWidth * scale);',
            'return linkArrowAlpha(1, 1);',
          ),
          LINK_ARROW_GOOD_EXPORT,
        ),
        ['arrowAlphaFor: альфа стрелки не по экранным ширинам концов (cloudWidth × масштаб)'],
      ),
  },
  {
    name: 'linkArrowWiringViolations: обычный путь без альфы — красный',
    run: () =>
      assert.deepEqual(
        linkArrowWiringViolations(
          LINK_ARROW_GOOD_ENGINE.replace(
            'drawLinkArrow(link, ctx, scaleNow, link.color, arrowAlphaFor(link, scaleNow));',
            'drawLinkArrow(link, ctx, scaleNow, link.color, 1);',
          ),
          LINK_ARROW_GOOD_EXPORT,
        ),
        ['обычный путь paintLinkArrows: drawLinkArrow без альфы по детальности концов (волна 18)'],
      ),
  },
  {
    name: 'linkArrowWiringViolations: подсветка без альфы — красный',
    run: () =>
      assert.deepEqual(
        linkArrowWiringViolations(
          LINK_ARROW_GOOD_ENGINE.replace(
            'drawLinkArrow(link, ctx, scaleNow, warnCss, arrowAlphaFor(link, scaleNow));',
            'drawLinkArrow(link, ctx, scaleNow, warnCss, 1);',
          ),
          LINK_ARROW_GOOD_EXPORT,
        ),
        ['подсветка --warn: drawLinkArrow без альфы по детальности концов (волна 18)'],
      ),
  },
  {
    name: 'linkArrowWiringViolations: гейт нулевой альфы снят — красный',
    run: () =>
      assert.deepEqual(
        linkArrowWiringViolations(
          LINK_ARROW_GOOD_ENGINE.replace('  if (!(alpha > LINK_ARROW_MIN_ALPHA)) return;\n', ''),
          LINK_ARROW_GOOD_EXPORT,
        ),
        ['drawLinkArrow: нет гейта нулевой альфы — стрелка рисуется прозрачным треугольником'],
      ),
  },
  {
    name: 'linkArrowWiringViolations: альфа не применяется к fill — красный',
    run: () =>
      assert.deepEqual(
        linkArrowWiringViolations(
          LINK_ARROW_GOOD_ENGINE.replace('  ctx.globalAlpha = alpha;\n', '  ctx.globalAlpha = 1;\n'),
          LINK_ARROW_GOOD_EXPORT,
        ),
        ['drawLinkArrow: альфа не применяется к заполнению стрелки (globalAlpha под save/restore)'],
      ),
  },
  {
    name: 'linkArrowWiringViolations: счётчик стрелок не растёт — красный',
    run: () =>
      assert.deepEqual(
        linkArrowWiringViolations(
          LINK_ARROW_GOOD_ENGINE.replace('  arrowsDrawnLastFrame += 1;\n', ''),
          LINK_ARROW_GOOD_EXPORT,
        ),
        ['drawLinkArrow: счётчик arrowsDrawnLastFrame не растёт на фактическом fill'],
      ),
  },
  {
    name: 'linkArrowWiringViolations: probe без arrowsDrawn — красный',
    run: () =>
      assert.deepEqual(
        linkArrowWiringViolations(
          LINK_ARROW_GOOD_ENGINE.replace('arrowsDrawn: arrowsDrawnLastFrame,', 'arrowsDrawn: 0,'),
          LINK_ARROW_GOOD_EXPORT,
        ),
        ['probe(): нет поля arrowsDrawn — число нарисованных стрелок за кадр'],
      ),
  },
  {
    name: 'linkArrowWiringViolations: сброс кадра снят — красный',
    run: () =>
      assert.deepEqual(
        linkArrowWiringViolations(
          LINK_ARROW_GOOD_ENGINE.replace('  arrowsDrawnLastFrame = 0;\n', ''),
          LINK_ARROW_GOOD_EXPORT,
        ),
        ['onRenderFramePre: счётчик стрелок arrowsDrawnLastFrame не сбрасывается на кадр'],
      ),
  },
  {
    name: 'linkArrowWiringViolations: размеры стрелки изменены — красный',
    run: () =>
      assert.deepEqual(
        linkArrowWiringViolations(
          LINK_ARROW_GOOD_ENGINE.replace(
            'const LINK_ARROW_LENGTH_PX = 10;',
            'const LINK_ARROW_LENGTH_PX = 12;',
          ),
          LINK_ARROW_GOOD_EXPORT,
        ),
        ['размеры стрелки изменены: экранные 10 px (полуширина 4.5, минимум видимой линии 4)'],
      ),
  },
  {
    name: 'linkArrowWiringViolations: экспорт без канваса движка — красный',
    run: () =>
      assert.deepEqual(
        linkArrowWiringViolations(
          LINK_ARROW_GOOD_ENGINE.replace(
            'graphCanvas: canvasEl instanceof HTMLCanvasElement ? canvasEl : null,',
            'graphCanvas: null,',
          ),
          LINK_ARROW_GOOD_EXPORT,
        ),
        ['exportSnapshot: снимок/ролик не берёт канвас движка со стрелками (graphCanvas)'],
      ),
  },
  {
    name: 'linkArrowWiringViolations: ролик без канваса движка — красный',
    run: () =>
      assert.deepEqual(
        linkArrowWiringViolations(LINK_ARROW_GOOD_ENGINE, 'ctx.fillRect(0, 0, 1, 1);'),
        ['drawRecordingFrame: в кадр ролика не кладётся канвас движка snapshot.graphCanvas'],
      ),
  },
  {
    name: 'linkArrowWiringViolations: экспорт рисует стрелки отдельно — красный',
    run: () =>
      assert.deepEqual(
        linkArrowWiringViolations(
          LINK_ARROW_GOOD_ENGINE,
          'arrowHeadGeometry(); ctx.drawImage(snapshot.graphCanvas, 0, 0, cssWidth, cssHeight);',
        ),
        ['экспорт рисует стрелки отдельно — альфа обязана идти общим drawLinkArrow канваса движка'],
      ),
  },
  {
    name: 'linkArrowWiringViolations: проводка стрелок цела — чисто',
    run: () =>
      assert.deepEqual(
        linkArrowWiringViolations(LINK_ARROW_GOOD_ENGINE, LINK_ARROW_GOOD_EXPORT),
        [],
      ),
  },
  // --- Волна 24: Ctrl-предпросмотр вложения и предпоказ новых мыслей ---
  {
    name: 'волна 24: перечень проверок движка, экрана, иконок и CSS не снят',
    run: () =>
      assert.deepEqual(
        [
          ...ENGINE_WIRING_CHECKS.map((check) => check.name).filter((name) =>
            name.startsWith('волна 24:'),
          ),
          ...SCREEN_WIRING_CHECKS.map((check) => check.name).filter((name) =>
            name.startsWith('волна 24:'),
          ),
          ...ICON_SOURCE_CHECKS.map((check) => check.name).filter(
            (name) =>
              name === 'импорт Camera' ||
              name === 'имена IconName' ||
              name === 'CHROME_ICONS camera',
          ),
          ...CSS_CHECKS.map((check) => check.name).filter((name) =>
            name.startsWith('волна 24:'),
          ),
        ],
        [
          'волна 24: узел хранит иконку-вложение iconAttachmentId',
          'волна 24: applyNodeDetails переносит icon_attachment_id в узел',
          'волна 24: мишень иконки-вложения — только детальное облачко с image-иконкой-вложением',
          'волна 24: мишень иконки несёт data-zoom-thought и data-zoom-attachment',
          'волна 24: Ctrl на иконке отдаёт наведение лупе (mouseover мишени)',
          'волна 24: previewNew выключает демо-слой, сохраняя подсветку новой мысли',
          'волна 24: setData применяет опцию previewNew',
          'волна 24: probe отдаёт previewNew',
          'волна 24: экран передаёт previewNew в setData движка',
          'волна 24: «Применить» сохраняет previewNew в состоянии экрана',
          'волна 24: currentSettings передаёт previewNew в диалог',
          'импорт Camera',
          'имена IconName',
          'CHROME_ICONS camera',
          'волна 24: мишень иконки-вложения прозрачна и ловит курсор',
        ],
      ),
  },
  {
    name: 'волна 24: иконка-вложение — проверка краснеет без iconAttachmentId в applyNodeDetails',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          WAVE24_GOOD_ENGINE.replace(
            'node.iconAttachmentId = ref.icon_attachment_id ?? null;',
            'node.iconAttachmentId = null;',
          ),
          ENGINE_WIRING_CHECKS.filter(
            (check) =>
              check.name === 'волна 24: applyNodeDetails переносит icon_attachment_id в узел',
          ),
          'WAVE24',
        ),
        expectedRecordViolation(
          ENGINE_WIRING_CHECKS,
          'волна 24: applyNodeDetails переносит icon_attachment_id в узел',
        ),
      ),
  },
  {
    name: 'волна 24: мишень иконки — проверка краснеет без вложения',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          WAVE24_GOOD_ENGINE.replace("    attachmentId !== '' &&\n", ''),
          ENGINE_WIRING_CHECKS.filter(
            (check) =>
              check.name ===
              'волна 24: мишень иконки-вложения — только детальное облачко с image-иконкой-вложением',
          ),
          'WAVE24',
        ),
        expectedRecordViolation(
          ENGINE_WIRING_CHECKS,
          'волна 24: мишень иконки-вложения — только детальное облачко с image-иконкой-вложением',
        ),
      ),
  },
  {
    name: 'волна 24: Ctrl на иконке — проверка краснеет без mouseover мишени',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          WAVE24_GOOD_ENGINE.replace(
            "  if (target === hoverIcon) target.dispatchEvent(new MouseEvent('mouseover', init));\n",
            '',
          ),
          ENGINE_WIRING_CHECKS.filter(
            (check) =>
              check.name === 'волна 24: Ctrl на иконке отдаёт наведение лупе (mouseover мишени)',
          ),
          'WAVE24',
        ),
        expectedRecordViolation(
          ENGINE_WIRING_CHECKS,
          'волна 24: Ctrl на иконке отдаёт наведение лупе (mouseover мишени)',
        ),
      ),
  },
  {
    name: 'волна 24: предпоказ выкл — проверка краснеет без подсветки новой мысли',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          WAVE24_GOOD_ENGINE.replace('node.playbackNew = true;', 'node.playbackNew = false;'),
          ENGINE_WIRING_CHECKS.filter(
            (check) =>
              check.name ===
              'волна 24: previewNew выключает демо-слой, сохраняя подсветку новой мысли',
          ),
          'WAVE24',
        ),
        expectedRecordViolation(
          ENGINE_WIRING_CHECKS,
          'волна 24: previewNew выключает демо-слой, сохраняя подсветку новой мысли',
        ),
      ),
  },
  {
    name: 'волна 24: setData previewNew — проверка краснеет при default false',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          WAVE24_GOOD_ENGINE.replace(
            'previewNew = opts.previewNew !== false;',
            'previewNew = opts.previewNew === true;',
          ),
          ENGINE_WIRING_CHECKS.filter(
            (check) => check.name === 'волна 24: setData применяет опцию previewNew',
          ),
          'WAVE24',
        ),
        expectedRecordViolation(ENGINE_WIRING_CHECKS, 'волна 24: setData применяет опцию previewNew'),
      ),
  },
  {
    name: 'волна 24: проводка предпоказа и мишени — чисто',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          WAVE24_GOOD_ENGINE,
          ENGINE_WIRING_CHECKS.filter((check) => check.name.startsWith('волна 24:')),
          'WAVE24',
        ),
        [],
      ),
  },
  ...WAVE25_CASES,
  ...WAVE31_CASES,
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
  'moduleBoundaryViolations: engine без импорта force-graph — красный',
  'moduleBoundaryViolations: engine без new ForceGraph — красный',
  'moduleBoundaryViolations: прямой импорт force-graph вне engine — красный',
  'moduleBoundaryViolations: динамический импорт force-graph вне engine — красный',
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
  'позитив вызова GE03: вызов раскладки найден — чисто',
  'позитив вызова GE03: вызов раскладки снят — красный',
  'позитив вызова GE04: вызов проводки найден — чисто',
  'позитив вызова GE04: вызов проводки снят — красный',
  'позитив вызова: финальный кадр покоя связан — чисто',
  'позитив вызова: финальный кадр покоя разделён — красный',
  'HIDE_INACTIVE_CHECKS: флаг hideInactive в индексе пропал — красный',
  'HIDE_INACTIVE_CHECKS: скрытие неактуальной мысли пропало — красный',
  'HIDE_INACTIVE_CHECKS: скрытие неактуальной связи пропало — красный',
  'HIDE_INACTIVE_CHECKS: все записи на месте — чисто',
  'CLOUD_NAME_LAYOUT_CHECKS: высота имени CLOUD_NAME_HEIGHT_PX пропала — красный',
  'CLOUD_NAME_LAYOUT_CHECKS: раскладка layoutCloudNames пропала — красный',
  'CLOUD_NAME_LAYOUT_CHECKS: дебаунс CLOUD_NAME_LAYOUT_DEBOUNCE_MS пропал — красный',
  'CLOUD_NAME_LAYOUT_CHECKS: дебаунс без жеста снят — красный',
  'CLOUD_NAME_LAYOUT_CHECKS: запас CLOUD_NAME_LAYOUT_MARGIN_PX пропал — красный',
  'CLOUD_NAME_LAYOUT_CHECKS: допуск перекрытия вернулся — красный',
  'CLOUD_NAME_LAYOUT_CHECKS: порог движения CLOUD_NAME_LAYOUT_MOTION_EPS_PX пропал — красный',
  'CLOUD_NAME_LAYOUT_CHECKS: один проход по весу нарушен — красный',
  'CLOUD_NAME_LAYOUT_CHECKS: удержание стороны без строгой проверки — красный',
  'CLOUD_NAME_LAYOUT_CHECKS: включение нового без запаса — красный',
  'CLOUD_NAME_LAYOUT_CHECKS: перекрытие в окне дебаунса не пересчитывается — красный',
  'CLOUD_NAME_LAYOUT_CHECKS: точная раскладка в покое не выдаётся — красный',
  'CLOUD_NAME_LAYOUT_CHECKS: stabilizeCloudNameLayout пропал — красный',
  'CLOUD_NAME_LAYOUT_CHECKS: advanceCloudNameLayout пропал — красный',
  'CLOUD_NAME_LAYOUT_CHECKS: прямоугольник cloudNameRect пропал — красный',
  'CLOUD_NAME_LAYOUT_CHECKS: пересечение cloudNameRectsOverlap пропало — красный',
  'CLOUD_NAME_LAYOUT_CHECKS: группа «всегда» cloudNameAlways пропала — красный',
  'CLOUD_NAME_LAYOUT_CHECKS: порядок cloudNameOrder пропал — красный',
  'CLOUD_NAME_LAYOUT_CHECKS: порог 1000 вернулся — красный',
  'CLOUD_NAME_LAYOUT_CHECKS: ветка size пропала — красный',
  'CLOUD_NAME_LAYOUT_CHECKS: ветка inactive пропала — красный',
  'CLOUD_NAME_LAYOUT_CHECKS: ветка collision пропала — красный',
  'CLOUD_NAME_LAYOUT_CHECKS: предикат cloudSilhouetteInView пропал — красный',
  'CLOUD_NAME_LAYOUT_CHECKS: все записи на месте — чисто',
  'камера: ранний return в followDemoCamera — красный (волна 12)',
  'камера: followDemoCamera без раннего return — чисто (волна 12)',
  'подсветка связи: толщина без капа (linkWidthPx(link)/scale) — красный (волна 25)',
  'подсветка связи: толщина с добавкой — красный (волна 20)',
  'подсветка связи: присваивание ширины с добавкой — красный (волна 20)',
  'подсветка связи: толщина как у обычной линии — чисто (волна 20)',
  'внешняя подсветка: setExternalHover без снятия на воспроизведении — красный (волна 21)',
  'внешняя подсветка: setExternalHover в форме волны 21 — чисто (волна 21)',
  'внешняя подсветка: collectHoverHighlight без объединения целей — красный (волна 21)',
  'внешняя подсветка: объединение в collectHoverHighlight — чисто (волна 21)',
  'внешняя подсветка: сброс в clear снят — красный (волна 21)',
  'внешняя подсветка: сброс на setData/startPlayback/clear — чисто (волна 21)',
  'cloudNameWiringViolations: probe без записи раскладки — красный',
  'cloudNameWiringViolations: без stabilize — красный',
  'cloudNameWiringViolations: отменённые решения волны 14 вернулись — красный',
  'cloudNameWiringViolations: гейт paintCloud снят — красный',
  'cloudNameWiringViolations: лишний вызов drawCloudName — красный',
  'cloudNameWiringViolations: раскладка после тика снята — красный',
  'cloudNameWiringViolations: адаптер дебаунса снят — красный',
  'cloudNameWiringViolations: финальный кадр покоя снят — красный',
  'cloudNameWiringViolations: requestRedraw вне блока покоя — красный',
  'cloudNameWiringViolations: graph2ScreenCoords в проходе счёта — красный',
  'cloudNameWiringViolations: проход счёта без предиката — красный',
  'cloudNameWiringViolations: countCloudsInView не найдена — красный',
  'cloudNameWiringViolations: ключ кэша без настройки — красный',
  'cloudNameWiringViolations: экспорт без hovered=false — красный',
  'cloudNameWiringViolations: экспорт без stabilize — красный',
  'cloudNameWiringViolations: экспорт без placement — красный',
  'cloudNameWiringViolations: probe без полей верхнего уровня — красный',
  'cloudNameWiringViolations: probe без поузловых полей — красный',
  'cloudNameWiringViolations: setData без настроек имён — красный',
  'cloudNameWiringViolations: setData без сброса стабилизации — красный',
  'cloudNameWiringViolations: setPosition без сброса имён — красный',
  'cloudNameWiringViolations: clear без сброса имён — красный',
  'cloudNameWiringViolations: beginExportRecording без сброса раскладки ролика — красный',
  'cloudNameWiringViolations: recorder без вызова beginExportRecording — красный',
  'cloudNameWiringViolations: namesDrawn без уникальности — красный',
  'cloudNameWiringViolations: демо-имя не по ширине облачка — красный',
  'cloudNameWiringViolations: проводка волны 16 цела — чисто',
  'LINK_ARROW_CHECKS: функция linkArrowAlpha пропала — красный',
  'LINK_ARROW_CHECKS: минимум cloudDetailFactor пропал — красный',
  'LINK_ARROW_CHECKS: пороги 48/112 px изменены — красный',
  'LINK_ARROW_CHECKS: все записи на месте — чисто',
  'linkArrowWiringViolations: linkArrowAlpha не применяется — красный',
  'linkArrowWiringViolations: альфа не по ширинам концов — красный',
  'linkArrowWiringViolations: обычный путь без альфы — красный',
  'linkArrowWiringViolations: подсветка без альфы — красный',
  'linkArrowWiringViolations: гейт нулевой альфы снят — красный',
  'linkArrowWiringViolations: альфа не применяется к fill — красный',
  'linkArrowWiringViolations: счётчик стрелок не растёт — красный',
  'linkArrowWiringViolations: probe без arrowsDrawn — красный',
  'linkArrowWiringViolations: сброс кадра снят — красный',
  'linkArrowWiringViolations: размеры стрелки изменены — красный',
  'linkArrowWiringViolations: экспорт без канваса движка — красный',
  'linkArrowWiringViolations: ролик без канваса движка — красный',
  'linkArrowWiringViolations: экспорт рисует стрелки отдельно — красный',
  'linkArrowWiringViolations: проводка стрелок цела — чисто',
  'волна 24: перечень проверок движка, экрана, иконок и CSS не снят',
  'волна 24: иконка-вложение — проверка краснеет без iconAttachmentId в applyNodeDetails',
  'волна 24: мишень иконки — проверка краснеет без вложения',
  'волна 24: Ctrl на иконке — проверка краснеет без mouseover мишени',
  'волна 24: предпоказ выкл — проверка краснеет без подсветки новой мысли',
  'волна 24: setData previewNew — проверка краснеет при default false',
  'волна 24: проводка предпоказа и мишени — чисто',
  'CLOUD_FILL_CHECKS: базовый кегль не CLOUD_CHIP_FONT — красный',
  'CLOUD_FILL_CHECKS: зона иконки 0.25 изменена — красный',
  'CLOUD_FILL_CHECKS: высота иконки 0.4 изменена — красный',
  'CLOUD_FILL_CHECKS: кап 64/шаг 2 изменены — красный',
  'CLOUD_FILL_CHECKS: паддинги 1/22 и 2/22 изменены — красный',
  'CLOUD_FILL_CHECKS: iconZoneWidth не от доли ширины — красный',
  'CLOUD_FILL_CHECKS: iconSize не от доли высоты — красный',
  'CLOUD_FILL_CHECKS: iconCenterX не по центру зоны — красный',
  'CLOUD_FILL_CHECKS: textLeft не за зоной иконки — красный',
  'CLOUD_FILL_CHECKS: maxTextWidth без вычета padRight — красный',
  'CLOUD_FILL_CHECKS: бинарный поиск кегля снят — красный',
  'CLOUD_FILL_CHECKS: ветка truncated при 12 снята — красный',
  'CLOUD_FILL_CHECKS: fits без проверки maxLines(f) — красный',
  'CLOUD_FILL_CHECKS: ветка пустого title/нет меры снята — красный',
  'CLOUD_FILL_CHECKS: старая константа CLOUD_ICON_PX вернулась — красный',
  'CLOUD_FILL_CHECKS: все записи на месте — чисто',
  'LINK_WIDTH_CHECKS: функция linkScreenWidthPx переименована — красный',
  'LINK_WIDTH_CHECKS: пол 1 px снят — красный',
  'LINK_WIDTH_CHECKS: нормализация base снята — красный',
  'LINK_WIDTH_CHECKS: все записи на месте — чисто',
  'волна 25: движок — linkWidth без капа (linkWidthPxAt) — красный',
  'волна 25: движок — кэш имени без fillKey — красный',
  'волна 25: движок — drawCloudFill без fillMetricsFor — красный',
  'волна 25: движок — иконка вне левой зоны — красный',
  'волна 25: движок — строки не из метрик — красный',
  'волна 25: движок — measureFillText без общего кэша — красный',
  'волна 25: движок — ключ measureFillText без fontSpec — красный',
  'волна 25: движок — fillMetricsFor без кэша узла — красный',
  'волна 25: движок — ключ fillKey без начертания — красный',
  'волна 25: движок — fillMetricsFor без fallback ctx — красный',
  'волна 25: движок — applyNodeDetails без сброса кэша наполнения — красный',
  'волна 25: движок — updateHoverIcon по старым padLeft — красный',
  'волна 25: движок — экспорт без iconLeft — красный',
  'волна 25: движок — экспорт с фиксированной строкой — красный',
  'волна 25: движок — probe без fontTruncated — красный',
  'волна 25: движок — linkWidthPxAt без явного масштаба — красный',
  'волна 25: движок — linkScreenWidthFor без капа — красный',
  'волна 25: движок — probe без масштаба кадра — красный',
  'волна 25: движок — refreshTheme без сброса кэша — красный',
  'волна 25: движок — handleResize без сброса кэша — красный',
  'волна 25: движок — clear без сброса fillKey/fill — красный',
  'волна 25: проводка движка (метрики, кэши, кап, probe) — чисто',
  'LINK_ENDPOINT_CHECKS: функция linkEndpointClearance переименована — красный',
  'LINK_ENDPOINT_CHECKS: дуга скругления заменена прямоугольной отсечкой — красный',
  'LINK_ENDPOINT_CHECKS: ветка cornerRadius = 0 снята — красный',
  'LINK_ENDPOINT_CHECKS: разграничение стороны и дуги снято — красный',
  'LINK_ENDPOINT_CHECKS: все записи на месте — чисто',
  'волна 31: движок — прямоугольная форма конца (cornerRadius 0) — красный',
  'волна 31: движок — стрелка по прямоугольной отсечке — красный',
  'волна 31: движок — подсветка по прямоугольной отсечке — красный',
  'волна 31: проводка движка (пилюля, стрелки, подсветка) — чисто',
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
      /function assertNonEmptyLines\(\): void \{[\s\S]*?WAVE4_MODULE_FILES\.length > 0[\s\S]*?PURE_MODULES\.length > 0[\s\S]*?EXPECTED_ENGINE_CLASSES\.length > 0[\s\S]*?ENGINE_WIRING_CHECKS\.length > 0[\s\S]*?SCREEN_WIRING_CHECKS\.length > 0[\s\S]*?ICON_SOURCE_CHECKS\.length > 0[\s\S]*?REMINDER_SELECTOR_CHECKS\.length > 0[\s\S]*?BUDGET_CONSTANT_CHECKS\.length > 0[\s\S]*?CSS_CHECKS\.length > 0[\s\S]*?HIDE_INACTIVE_CHECKS\.length > 0[\s\S]*?CLOUD_NAME_LAYOUT_CHECKS\.length > 0[\s\S]*?LINK_ARROW_CHECKS\.length > 0[\s\S]*?CLOUD_FILL_CHECKS\.length > 0[\s\S]*?LINK_WIDTH_CHECKS\.length > 0[\s\S]*?LINK_ENDPOINT_CHECKS\.length > 0[\s\S]*?BUDGET_LOCALE_FILES\.length > 0[\s\S]*?BUDGET_LOCALE_KEYS\.length > 0[\s\S]*?SELF_CHECK_CASES\.length > 0[\s\S]*?SELF_CHECK_BASELINE\.length > 0[\s\S]*?GUARD_POSITIVE_CHECKS\.length > 0[\s\S]*?GUARD_POSITIVE_BASELINE\.length > 0/,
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
      /it\(\s*'движок force-graph и экран связаны с проекцией, часами, камерой, живым режимом и кликами',\s*\(\)\s*=>\s*\{[\s\S]*?ENGINE_WIRING_CHECKS[\s\S]*?SCREEN_WIRING_CHECKS/,
    reason: 'it проверки связей движка и экрана снят или его вызовы изменены',
  },
  {
    name: 'якорь: иконки, уведомление о движке и стили',
    pattern:
      /it\(\s*'иконки, уведомление о недоступности движка, метрики и стили на месте',\s*\(\)\s*=>\s*\{[\s\S]*?ICON_SOURCE_CHECKS[\s\S]*?BUDGET_CONSTANT_CHECKS[\s\S]*?engineClassViolations\(/,
    reason: 'it проверки иконок, уведомления о недоступности движка, метрик и стилей снят или его вызовы изменены',
  },
  {
    name: 'якорь: ключи словарей таймлапса',
    pattern:
      /it\(\s*'ключ уведомления о недоступности движка есть во всех трёх словарях, ключей бюджета нет',\s*\(\)\s*=>\s*\{[\s\S]*?localeKeyViolations\(/,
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
  {
    name: 'позитив вызова: requirementCheckViolations(layout, CLOUD_NAME_LAYOUT_CHECKS, …)',
    pattern: /requirementCheckViolations\(layout, CLOUD_NAME_LAYOUT_CHECKS, 'CLOUD_NAME_LAYOUT_CHECKS'\)/,
    reason: 'реальный вызов проверок раскладки имён снят из it (блокер GE03)',
  },
  {
    name: 'позитив вызова: проводка движка cloudNameWiringViolations',
    pattern: /cloudNameWiringViolations\(engine, exportRecorder\)/,
    reason: 'реальный вызов проверок проводки движка снят из it (блокер GE04)',
  },
  {
    name: 'позитив вызова: шаблоны сбросов имён setPosition/clear/beginExportRecording спрашиваются',
    pattern:
      /CLOUD_NAME_SETPOSITION_RESET\.test\(code\)[\s\S]*?CLOUD_NAME_CLEAR_RESET\.test\(code\)[\s\S]*?CLOUD_NAME_BEGIN_EXPORT_RESET\.test\(code\)[\s\S]*?CLOUD_NAME_RECORDER_BEGIN\.test\(recorderCode\)/,
    reason: 'шаблоны сбросов имён (ревизия 12) перестали спрашиваться в cloudNameWiringViolations',
  },
  {
    name: 'позитив вызова: requirementCheckViolations(layout, LINK_ARROW_CHECKS, …)',
    pattern: /requirementCheckViolations\(layout, LINK_ARROW_CHECKS, 'LINK_ARROW_CHECKS'\)/,
    reason: 'реальный вызов проверок альфы стрелок (волна 18) снят из it',
  },
  {
    name: 'позитив вызова: проводка стрелок linkArrowWiringViolations',
    pattern: /linkArrowWiringViolations\(engine, /,
    reason: 'реальный вызов проверок проводки стрелок (волна 18) снят из it',
  },
  {
    name: 'позитив вызова: requirementCheckViolations(layout, CLOUD_FILL_CHECKS, …)',
    pattern: /requirementCheckViolations\(layout, CLOUD_FILL_CHECKS, 'CLOUD_FILL_CHECKS'\)/,
    reason: 'реальный вызов проверок наполнения облачка (волна 25) снят из it',
  },
  {
    name: 'позитив вызова: requirementCheckViolations(layout, LINK_WIDTH_CHECKS, …)',
    pattern: /requirementCheckViolations\(layout, LINK_WIDTH_CHECKS, 'LINK_WIDTH_CHECKS'\)/,
    reason: 'реальный вызов проверок толщины линии с капом (волна 25) снят из it',
  },
  {
    name: 'позитив вызова: requirementCheckViolations(layout, LINK_ENDPOINT_CHECKS, …)',
    pattern: /requirementCheckViolations\(layout, LINK_ENDPOINT_CHECKS, 'LINK_ENDPOINT_CHECKS'\)/,
    reason: 'реальный вызов проверок обрезки конца связи по контуру пилюли (волна 31) снят из it',
  },
  {
    name: 'позитив вызова: финальный кадр покоя связывает условие и requestRedraw();',
    pattern:
      /const CLOUD_NAME_PRE_SETTLE =\s*\/if \\\(\\s\*nameLayoutState !== null &&\\s\*nameLayoutState\\\.hysteresisActive &&\\s\*now >= nameLayoutState\\\.updatedAtMs &&\\s\*now - nameLayoutState\\\.updatedAtMs >= CLOUD_NAME_LAYOUT_DEBOUNCE_MS\\s\*\\\) \\{\\s\*requestRedraw\\\(\\\);\\s\*\\\}\/;/,
    reason: 'финальный кадр покоя: условие и requestRedraw(); в одном блоке, шаблон разделён (R12-E1)',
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
  'якорь: иконки, уведомление о движке и стили',
  'якорь: ключи словарей таймлапса',
  'якорь: самопроверка логики сторожа исполняется',
  'якорь: линия имён кейсов самопроверки удерживается',
  'позитив вызова: requirementCheckViolations(layout, CLOUD_NAME_LAYOUT_CHECKS, …)',
  'позитив вызова: проводка движка cloudNameWiringViolations',
  'позитив вызова: шаблоны сбросов имён setPosition/clear/beginExportRecording спрашиваются',
  'позитив вызова: requirementCheckViolations(layout, LINK_ARROW_CHECKS, …)',
  'позитив вызова: проводка стрелок linkArrowWiringViolations',
  'позитив вызова: requirementCheckViolations(layout, CLOUD_FILL_CHECKS, …)',
  'позитив вызова: requirementCheckViolations(layout, LINK_WIDTH_CHECKS, …)',
  'позитив вызова: requirementCheckViolations(layout, LINK_ENDPOINT_CHECKS, …)',
  'позитив вызова: финальный кадр покоя связывает условие и requestRedraw();',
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
      pkg.dependencies?.['force-graph'],
      '1.52.1',
      'версия движка force-graph обязана быть закреплена точно 1.52.1 (ADR 7167fbe6)',
    );
    assert.equal(
      pkg.dependencies?.['@cosmos.gl/graph'],
      undefined,
      'cosmos.gl убран из зависимостей: движок — force-graph (ревизия 24.12.2026)',
    );
    const projection = directRead('lib/timelapse/projection.ts');
    assert.equal(
      source('lib/timelapse/projection.ts'),
      projection,
      'общее чтение projection.ts разошлось с прямым',
    );
    assert.deepEqual(
      requirementCheckViolations(projection, HIDE_INACTIVE_CHECKS, 'HIDE_INACTIVE_CHECKS'),
      [],
    );
    const layout = directRead('lib/timelapse/layout.ts');
    assert.equal(
      source('lib/timelapse/layout.ts'),
      layout,
      'общее чтение layout.ts разошлось с прямым',
    );
    assert.deepEqual(
      requirementCheckViolations(layout, CLOUD_NAME_LAYOUT_CHECKS, 'CLOUD_NAME_LAYOUT_CHECKS'),
      [],
    );
    assert.deepEqual(
      requirementCheckViolations(layout, LINK_ARROW_CHECKS, 'LINK_ARROW_CHECKS'),
      [],
      'волна 18: альфа стрелок направлений связей (linkArrowAlpha) нарушена',
    );
    assert.deepEqual(
      requirementCheckViolations(layout, CLOUD_FILL_CHECKS, 'CLOUD_FILL_CHECKS'),
      [],
      'волна 25: наполнение детального облачка пропорционально облачку (cloudFillMetrics) нарушено',
    );
    assert.deepEqual(
      requirementCheckViolations(layout, LINK_WIDTH_CHECKS, 'LINK_WIDTH_CHECKS'),
      [],
      'волна 25: толщина линии с капом по меньшему облачку (linkScreenWidthPx) нарушена',
    );
    assert.deepEqual(
      requirementCheckViolations(layout, LINK_ENDPOINT_CHECKS, 'LINK_ENDPOINT_CHECKS'),
      [],
      'волна 31: обрезка конца связи по контуру пилюли (linkEndpointClearance) нарушена',
    );
  });

  it('движок force-graph и экран связаны с проекцией, часами, камерой, живым режимом и кликами', () => {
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
    const exportCanvas = directRead('lib/timelapse/export-canvas.ts');
    const exportRecorder = directRead('lib/timelapse/export-recorder.ts');
    assert.equal(
      source('lib/timelapse/export-canvas.ts'),
      exportCanvas,
      'общее чтение export-canvas.ts разошлось с прямым',
    );
    assert.equal(
      source('lib/timelapse/export-recorder.ts'),
      exportRecorder,
      'общее чтение export-recorder.ts разошлось с прямым',
    );
    assert.deepEqual(
      cloudNameWiringViolations(engine, exportRecorder),
      [],
      'волна 14: проводка подавления надписей сверху мини-облачков нарушена',
    );
    assert.deepEqual(
      linkArrowWiringViolations(engine, `${exportCanvas}\n${exportRecorder}`),
      [],
      'волна 18: проводка стрелок направлений связей нарушена',
    );
    const engineCode = stripCodeComments(engine);
    const screenCode = stripCodeComments(screen);
    assert.ok(
      !/new WheelEvent|WheelEvent\(/.test(engineCode),
      'зум — штатный API движка force-graph: ручной re-dispatch WheelEvent запрещён (ревизия 24.12.2026)',
    );
    assert.ok(
      !/timelapse-ellipse|timelapse-clouds|timelapse-cloud-name|['"]timelapse-cloud['"]/.test(
        engineCode,
      ) && !/timelapse-ellipse|timelapse-clouds|timelapse-cloud-name/.test(screenCode),
      'DOM-слой эллипсов/имён отменён: облачка рисуются в canvas движка (ревизия 24.12.2026)',
    );
    assert.ok(
      !/function linkTypeName\(/.test(engineCode),
      'подписи связи — только linkTypeLabel(link.typeId): корневой тип для связи без типа не подставляется (З.2)',
    );
    const dragBoostBody = /function applyDragBoost\(node: TimelapseNode\): void \{([\s\S]*?)\n {2}\}/.exec(
      engineCode,
    )?.[1];
    assert.ok(
      dragBoostBody !== undefined,
      'applyDragBoost(node) объявлена — старт драга включает буст штатной симуляции (ревизия 5)',
    );
    assert.ok(
      !/d3ReheatSimulation/.test(dragBoostBody ?? ''),
      'драг без глобального разогрева: d3ReheatSimulation в applyDragBoost запрещён (ревизия 4)',
    );
    assert.ok(
      !/chargeForceRef|cloudDragChargeStrength/.test(dragBoostBody ?? ''),
      'заряд на драге не усиливается (ревизия 4)',
    );
    const dragSpringBody = /function dragSpringStrength\(link: TimelapseGraphLink\): number \{([\s\S]*?)\n {2}\}/.exec(
      engineCode,
    )?.[1];
    assert.ok(
      dragSpringBody !== undefined &&
        /link\.sNode\.id === dragged \|\| link\.tNode\.id === dragged/.test(dragSpringBody) &&
        /cloudDragLinkStrength\(link\.spring\) : link\.spring/.test(dragSpringBody),
      'буст пружин ×2 — только у связей перетаскиваемой мысли, остальные базовые (ревизия 5)',
    );
    assert.ok(
      !/applyDragFollow|cloudDragFollow/.test(engineCode),
      'lerp-вмешательство в драг удалено: волна идёт штатной симуляцией d3-force (ревизия 5)',
    );
    assert.ok(
      !/PLAYBACK_FIT_INTERVAL_MS|lastFitAt/.test(engineCode),
      'периодическое вписывание камеры удалено: дот стартует по событию и не перезапускается поверх идущего (ревизия 8)',
    );
  });

  it('иконки, уведомление о недоступности движка, метрики и стили на месте', () => {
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
    assert.ok(
      !/\.timelapse-ellipse\b|\.timelapse-clouds\b|\.timelapse-cloud-name\b|\.timelapse-cloud\b/.test(
        css,
      ),
      'правила DOM-эллипсов/имён/слоя облачков удалены: облачка рисуются в canvas (ревизия 24.12.2026)',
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

  it('ключ уведомления о недоступности движка есть во всех трёх словарях, ключей бюджета нет', () => {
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
const SELF_SOURCE_SKELETON_HASH = '0e2ed4d3a0d9f1f7';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'линии включения по данным и самопроверка не пусты', hash: 'ac167cd371a99d2b' },
  { name: 'модули волны 4 соблюдают границы движка и чистоту', hash: 'f4a9ccaaf1f869fd' },
  { name: 'движок force-graph и экран связаны с проекцией, часами, камерой, живым режимом и кликами', hash: '630d091c787bb829' },
  { name: 'иконки, уведомление о недоступности движка, метрики и стили на месте', hash: '7715e78441c52b6e' },
  { name: 'ключ уведомления о недоступности движка есть во всех трёх словарях, ключей бюджета нет', hash: '992079c1d89877e8' },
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
