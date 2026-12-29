/**
 * Сторож полосы времени таймлапса (волна 3 ТП aa432b2b, задача 17938f0d;
 * требования 2c7b1209, a9deae08, d32c34cd, 65e4d452, 03b5f7fc, 0a0e323e,
 * 094c58ee, a1f8ad49).
 *
 * Правила (каждое — извлечённый чистый детектор, реальные источники читаются
 * напрямую):
 *  1. Полоса времени — отдельный модуль `lib/timelapse/time-strip.ts`,
 *     который собирает контролы фасадами `lib/ui`: ползунок — `uiSlider`,
 *     поле точной даты — компонент `dateField` (yyyy-MM-dd, календарь;
 *     волна 24, S4; волна 27 — сегментная маска; волна 28, ошибка 581f5edb —
 *     без кнопки очистки, ручная очистка возвращает прежнюю дату; нативное
 *     `type="date"` в полосе снято);
 *     собственный `<input type="range">` / `createElement('input')` в модуле
 *     запрещён (стандарт a2488f05). Модуль знает о фасадах слайдера и поля
 *     (импорт), а не только упоминает их в комментариях: детектор смотрит
 *     вызовы с `(`.
 *  2. Классы `.timestrip*` из разметки модуля и правила CSS
 *     `styles/screens/timelapse.css` совпадают с линией
 *     `EXPECTED_STRIP_CLASSES`: ни использованный класс без правила, ни
 *     мёртвое правило без разметки, ни пропуск строки линии не проходят.
 *     Классы `.timelapse-settings*` диалога настроек сверяются двусторонне с
 *     линией `EXPECTED_SETTINGS_CLASSES` (`settingsClassViolations`): класс из
 *     разметки обязан быть в линии, класс линии — в разметке.
 *  3. Скрываемые атрибутом `hidden` элементы плашки «Перемотка…» и подсветки
 *     периода имеют правило `.класс[hidden] { display: none }` (грабля
 *     d61b0cb9, сторож `guard-hidden-attribute` — здесь адресно для полосы).
 *  4. Константы требований в модуле: ключ ui_state `timelapse_state`,
 *     скорость 0,1–30 дней/с, качество по умолчанию `1080p` и набор
 *     720p/1080p/4k, порог пустого промежутка 5 с, плашка 1000 мс, не больше
 *     8 тиков оси.
 *  5. Ключи `timelapse.*` полосы, поиска, настроек и состояний есть во всех
 *     трёх словарях (`ru`, `en`, `zh`) — адресно к новым ключам волны 3 и
 *     ревизии 6 (кнопки полосы, месяцы, «Вписать сеть», очистка условий).
 *  6. Экран `screens/timelapse/timelapse.ts` связан с новым модулем
 *     (`createTimeStrip`, колбэки `onPlayToggle`/`onRecordToggle`), историей
 *     (`etn.networks.timelapseHistory`), хранением позиции в `ui_state`
 *     (`etn.ui.setState` + ключ), настройками (`openTimelapseSettingsDialog`),
 *     отбором (серверный id-набор `etn.structures.queryIds` + клиентское
 *     пересечение `filterTimelapseHistory`), поиском (`searchTargetForThought`)
 *     и недоступностью «Старта» на «сегодня» (`isAtToday`). Верхняя кнопка
 *     «Запись» с текстом убрана (ревизия 6, B2).
 *  7. Диалог настроек `screens/timelapse/settings-dialog.ts` собран фасадами:
 *     сегментный переключатель (`segmentedControl`, оба размера `s`), числовое
 *     поле скорости (`fieldInput type=number`, 0,1–30, ревизия 6, B6), общий
 *     пикер типов связей (`pickLinkTypeFilter`), флажок `checkboxRow` и поля
 *     группы «Параметры схемы» (`fieldInput type=number`, 8–112 и 48–400 px с
 *     подписью «px»). Волна 15: три группы с заголовками
 *     `.settings-section-title` («Масштаб и ограничения» — детальность,
 *     отображаемый период из двух строк «Начало»/«Окончание», флажок,
 *     «Показывать типы связей»; «Параметры схемы» — минимальный размер мысли
 *     для отображения текста и максимальная ширина подписи мысли; «Параметры
 *     воспроизведения» — скорость и качество), без переключателя периода и
 *     пояснений; индикатор фильтра — склоняемое «n типов из N» (`tp`), крестик
 *     сброса — `iconButton`, значение и крестик — одной неразрывной группой,
 *     «Выбрать» правее; роль диалога `m`; обе границы «без ограничений» дают
 *     `period: null`. Волна 17: поля дат — нативный `fieldInput type=date` в
 *     обёртке `wrapClearable` (ширина 132 px, крестик очистки переводит
 *     границу в «Без ограничений», у недоступного поля скрыт), ширина диалога
 *     — именованный модификатор `dialog-timelapse-settings` по образцу
 *     `dialog-stats` с токеном `--dialog-w-timelapse-settings` (680 px);
 *     двоеточие на конце — только у подписи «Показывать типы связей:»
 *     (`settingsColonViolations`). Точные формы склонения
 *     `plurals.timelapseLinkFilterCount` по словарям (ru
 *     `one/few/many/other`, en `one/other`, zh `other`) закреплены линией
 *     `TIMELAPSE_PLURAL_FORMS` (`pluralFormViolations`).
 *  8. Полоса времени — единый ряд (ревизия 24.12.2026 по приёмке заказчика,
 *     ошибка 24bd993c): ползунок живёт внутри оси `.timestrip-axis`, отдельного
 *     ряда с ползунком нет; `.timestrip` — строка (`flex-direction: row`).
 *     Волна 30 (ошибка cf5f03ee): видимый бегунок (thumb) нативного range
 *     скрыт стилями (прозрачный фон, opacity 0, без hover/active-подсветок),
 *     range не перехватывает мышь (`pointer-events: none`) и остаётся для
 *     клавиатуры и фокуса; ручка перетаскивания — подсвеченный промежуток
 *     `.timestrip-highlight` (`pointer-events: auto`, `cursor: grab`, при
 *     драге — `cursor: grabbing`) с двумя видимыми засечками границ; драг
 *     mousedown/move/up на подсветке двигает позицию по координате мыши.
 *     Ревизия 6 (B1/B2): слева от оси кнопка «в начало», справа —
 *     «в конец», поле даты (`dateField`), Старт/Стоп и переключатель записи с
 *     иконкой видеокамеры (порядок волны 24, требование 44ab45ce); разметка
 *     оси — динамические подписи (годы →
 *     короткие месяцы → даты `DD.MM`). Шаблоны сверяются по склейке
 *     `time-strip.ts` + `timelapse.css`.
 *  9. Полоса дневниковых записей (волна 19, задача bf964f1d, требование
 *     b7227b2b): классы `.diarystrip*` модуля `screens/timelapse/diary-strip.ts`
 *     и CSS совпадают с линией `EXPECTED_DIARY_CLASSES`
 *     (`diaryStripClassViolations`); настройка «Показывать дневниковые
 *     записи» — штатный `checkboxRow` сразу после «Скрывать неактуальные
 *     мысли», ключи словарей `timelapse.settings.showDiary`/`diary.emptyTitle`;
 *     ряд стоит в `.timelapse-view` между холстом и полосой времени (вариант
 *     A); экран связан с модулем, запросом подписей
 *     `etn.networks.timelapseDiary`, переходом `revealRecordInEditor`, HOME в
 *     отборе и data-атрибутами; модель отбрасывает цели-связи и сортирует
 *     чипы; `showDiary` по умолчанию false, старые записи читаются как false;
 *     на воспроизведении `pointer-events: none` и сброс прокрутки при смене
 *     периода/старте воспроизведения (`DIARY_SCREEN_CHECKS`,
 *     `DIARY_MODULE_CHECKS`, `DIARY_CSS_CHECKS`, `DIARY_MODEL_CHECKS`,
 *     `DIARY_STATE_CHECKS`).
 *
 * **Самопроверка (стандарт f36a5207, раздел «Самопроверка сторожа»).** Логика
 * сторожа — извлечённые чистые функции (`facadeViolations`,
 * `stripClassViolations`, `hiddenToggleClassViolations`,
 * `requirementCheckViolations`, `localeKeyViolations`,
 * `localeKeyAbsentViolations`, `pluralFormViolations`,
 * `settingsClassViolations`, `settingsColonViolations`,
 * `assertionCountViolations`, `caseLineViolations`,
 * `positiveCheckViolations`).
 * Таблица `SELF_CHECK_CASES` содержит кейсы «должно краснить» и «должно быть
 * чисто» на каждую ветку каждой функции — по одному ассерту на кейс; кейсы и
 * линия имён `SELF_CHECK_BASELINE` сверяются двусторонне
 * (`caseLineViolations`), три стороны сверки разведены по отдельным кейсам.
 * `assert` обёрнут Proxy-счётчиком `selfCheckAssertions`, и на каждый кейс
 * требуется ровно одна проверка (`assertionCountViolations`, фикстурные якоря
 * «нулевое число — красный» и «две проверки — красный»). У каждой линии
 * включения по данным (`EXPECTED_STRIP_CLASSES`, `EXPECTED_SETTINGS_CLASSES`,
 * `HIDDEN_TOGGLE_CLASSES`,
 * `TIMELAPSE_REQUIREMENT_CONSTANTS`, `TIMELAPSE_LOCALE_FILES`,
 * `TIMELAPSE_REQUIRED_LOCALE_KEYS`, `TIMELAPSE_ABSENT_LOCALE_KEYS`,
 * `TIMELAPSE_PLURAL_FORMS`, `SCREEN_WIRING_CHECKS`, `SETTINGS_FACADE_CHECKS`,
 * `SETTINGS_CSS_CHECKS`, `FILTER_PANEL_CHECKS`, `SINGLE_ROW_CHECKS`,
 * `SELF_CHECK_BASELINE`) есть кейс «линия пуста — красный»;
 * `assertNonEmptyLines` проверяет непустоту всех линий отдельно. Волна 15:
 * убранные пояснения и переключатель периода запрещены в диалоге и словарях
 * (`TIMELAPSE_ABSENT_LOCALE_KEYS`, `localeKeyAbsentViolations`), раскладка
 * групп и компактные даты — `SETTINGS_CSS_CHECKS`; точные формы склонения
 * индикатора фильтра — `TIMELAPSE_PLURAL_FORMS` (`pluralFormViolations`).
 * Кейс самопроверки «волна 15: проверки диалога настроек не сняты» не даёт
 * снять записи волны из `SETTINGS_FACADE_CHECKS`; кейс «волна 15: проверки CSS
 * диалога настроек не сняты» держит точный упорядоченный список имён
 * `SETTINGS_CSS_CHECKS`, кейс «волна 15: запрещённые ключи словарей не сняты» —
 * точный упорядоченный список `TIMELAPSE_ABSENT_LOCALE_KEYS`; позитив-якоря
 * требуют вызовы `requirementCheckViolations(..., SETTINGS_CSS_CHECKS, ...)` и
 * `localeKeyAbsentViolations(...)` в реальных `it`.
 * Позитивы-мета `GUARD_POSITIVE_CHECKS` (таблица `GUARD_POSITIVE_BASELINE`)
 * удерживают счётчик, цикл самопроверки, каждый логический `it` и якорную
 * сверку в первом и последнем `it`; снятие любого из них краснит прогон.
 * Реальные проверки читают файлы рендерера напрямую (`directRead`) и
 * сверяют с общим чтением (`source`) на равенство. Якорный блок
 * `self-source-anchors` (`selfSourceAnchorSuite`) держит полный текст каждого
 * `it(...)` и скелет файла вне `it`; пара взаимных якорных `it` — из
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
 *  5. Сторож статический: семантику чисел (границы периодов, зум, паузы) он
 *     не проверяет — это делают `lib-timelapse-time-strip.test.ts` и
 *     сценарии стенда; здесь — структура модуля, фасады, классы, константы,
 *     ключи словарей и связи экрана.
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

/** Классы полосы времени: разметка модуля ↔ правила CSS ↔ эта линия. */
const EXPECTED_STRIP_CLASSES: readonly string[] = [
  'timestrip',
  'timestrip-axis',
  'timestrip-controls',
  'timestrip-date',
  'timestrip-highlight',
  'timestrip-jump-end',
  'timestrip-jump-start',
  'timestrip-play',
  'timestrip-record',
  'timestrip-skip',
  'timestrip-slider',
  'timestrip-tick',
  'timestrip-ticks',
];

/**
 * Классы `.timelapse-settings*` диалога настроек (`settings-dialog.ts`):
 * разметка диалога ↔ эта линия (волна 16, замечание приёмки — перечень
 * классов раскладки закрыт двусторонне).
 */
const EXPECTED_SETTINGS_CLASSES: readonly string[] = [
  'timelapse-settings',
  'timelapse-settings-group',
  'timelapse-settings-group-body',
  'timelapse-settings-hide-inactive',
  'timelapse-settings-label',
  'timelapse-settings-link-filter',
  'timelapse-settings-link-filter-reset',
  'timelapse-settings-link-filter-select',
  'timelapse-settings-link-filter-summary',
  'timelapse-settings-link-filter-value',
  'timelapse-settings-max-name-width-input',
  'timelapse-settings-min-name-width-input',
  'timelapse-settings-period-bounds',
  'timelapse-settings-period-date',
  'timelapse-settings-period-date-input',
  'timelapse-settings-period-from',
  'timelapse-settings-period-group',
  'timelapse-settings-period-mode',
  'timelapse-settings-period-to',
  'timelapse-settings-preview-new',
  'timelapse-settings-px-input',
  'timelapse-settings-px-unit',
  'timelapse-settings-quality',
  'timelapse-settings-row',
  'timelapse-settings-row--wrap',
  'timelapse-settings-scale',
  'timelapse-settings-show-diary',
  'timelapse-settings-speed-input',
  'timelapse-settings-speed-unit',
];

/**
 * Классы `.diarystrip*` полосы дневниковых записей таймлапса (волна 19,
 * задача bf964f1d): разметка модуля `screens/timelapse/diary-strip.ts`,
 * правила `styles/screens/timelapse.css` и эта линия совпадают
 * (`diaryStripClassViolations`).
 */
const EXPECTED_DIARY_CLASSES: readonly string[] = [
  'diarystrip',
  'diarystrip--enter',
  'diarystrip--playing',
  'diarystrip-chip',
  'diarystrip-row',
  'diarystrip-rows',
  'diarystrip-tip',
  'diarystrip-tip-name',
  'diarystrip-title',
  'diarystrip-window',
];

/** Классы, скрываемые атрибутом `hidden`: требуют правила `[hidden]`. */
const HIDDEN_TOGGLE_CLASSES: readonly string[] = [
  'diarystrip',
  'timestrip-highlight',
  'timestrip-skip',
];

interface RequirementCheck {
  /** Имя проверяемой конструкции (для сообщения нарушения). */
  name: string;
  /** Обязательный шаблон в исходнике. */
  pattern: RegExp;
  /** Причина нарушения, если шаблон не найден. */
  reason: string;
}

/** Константы требований волны 3 — значения закреплены в модуле полосы. */
const TIMELAPSE_REQUIREMENT_CONSTANTS: readonly RequirementCheck[] = [
  {
    name: 'TIMELAPSE_STATE_KEY',
    pattern: /export const TIMELAPSE_STATE_KEY = 'timelapse_state';/,
    reason: 'ключ ui_state полосы обязан быть timelapse_state (03b5f7fc)',
  },
  {
    name: 'TIMELAPSE_SPEED_MIN',
    pattern: /export const TIMELAPSE_SPEED_MIN = 0\.1;/,
    reason: 'нижняя граница скорости — 0,1 дня/с (d32c34cd)',
  },
  {
    name: 'TIMELAPSE_SPEED_MAX',
    pattern: /export const TIMELAPSE_SPEED_MAX = 30;/,
    reason: 'верхняя граница скорости — 30 дней/с (d32c34cd)',
  },
  {
    name: 'TIMELAPSE_QUALITY_DEFAULT',
    pattern: /export const TIMELAPSE_QUALITY_DEFAULT[^=\n]*=\s*'1080p';/,
    reason: 'качество ролика по умолчанию — Full HD (65e4d452)',
  },
  {
    name: 'TIMELAPSE_QUALITIES',
    pattern: /export const TIMELAPSE_QUALITIES[^=\n]*=\s*\['720p', '1080p', '4k'\];/,
    reason: 'набор качеств ролика — 720p / Full HD / 4K (65e4d452)',
  },
  {
    name: 'GAP_SKIP_SECONDS',
    pattern: /export const GAP_SKIP_SECONDS = 5;/,
    reason: 'пустой промежуток проматывается дольше 5 секунд (d5e7d388)',
  },
  {
    name: 'SKIP_PLATE_MS',
    pattern: /export const SKIP_PLATE_MS = 1000;/,
    reason: 'плашка «Перемотка…» показывается 1 секунду (d5e7d388)',
  },
  {
    name: 'AXIS_MAX_TICKS',
    pattern: /export const AXIS_MAX_TICKS = 8;/,
    reason: 'на оси не больше 8 подписей (2c7b1209)',
  },
];

/** Словари, в которых обязаны быть ключи таймлапса. */
const TIMELAPSE_LOCALE_FILES: readonly string[] = ['ru.ts', 'en.ts', 'zh.ts'];

/** Ключи волны 3 (полоса, поиск, настройки, состояния, плашка). */
const TIMELAPSE_REQUIRED_LOCALE_KEYS: readonly string[] = [
  'timelapse.strip.slider',
  'timelapse.strip.date',
  'timelapse.strip.skipping',
  'timelapse.strip.start',
  'timelapse.strip.end',
  'timelapse.month.1',
  'timelapse.month.2',
  'timelapse.month.3',
  'timelapse.month.4',
  'timelapse.month.5',
  'timelapse.month.6',
  'timelapse.month.7',
  'timelapse.month.8',
  'timelapse.month.9',
  'timelapse.month.10',
  'timelapse.month.11',
  'timelapse.month.12',
  'timelapse.action.fitNetwork',
  'timelapse.record.toggle',
  'timelapse.search.placeholder',
  'timelapse.search.ariaLabel',
  'timelapse.settings.button',
  'timelapse.settings.title',
  'timelapse.settings.groupScale',
  'timelapse.settings.groupPlayback',
  'timelapse.settings.scale',
  'timelapse.settings.speed',
  'timelapse.settings.speedUnit',
  'timelapse.settings.quality',
  'timelapse.settings.linkFilter',
  'timelapse.settings.linkFilterAll',
  'timelapse.settings.linkFilterReset',
  'timelapse.settings.linkFilterDialogTitle',
  'timelapse.settings.period',
  'timelapse.settings.periodFrom',
  'timelapse.settings.periodTo',
  'timelapse.settings.periodBoundUnbounded',
  'timelapse.settings.periodBoundToday',
  'timelapse.settings.periodBoundDate',
  'timelapse.settings.periodDateTitle',
  'timelapse.settings.groupGraph',
  'timelapse.settings.minNameWidth',
  'timelapse.settings.maxNameWidth',
  'timelapse.settings.px',
  'timelapse.settings.hideInactive',
  'timelapse.settings.showDiary',
  'timelapse.settings.previewNew',
  'diary.emptyTitle',
  'plurals.timelapseLinkFilterCount',
  'timelapse.filterPanel.toggle',
  'timelapse.filterPanel.setFilter',
  'timelapse.scale.day',
  'timelapse.scale.week',
  'timelapse.scale.month',
  'timelapse.quality.720p',
  'timelapse.quality.1080p',
  'timelapse.quality.4k',
  'timelapse.action.start',
  'timelapse.action.stop',
  'timelapse.stub.hint',
  'timelapse.empty.title',
  'timelapse.empty.hint',
  'timelapse.retry',
  'timelapse.filter.failed',
];

/** Ключи, которых не должно быть в словарях: пояснения и переключатель периода убраны (волна 15). */
const TIMELAPSE_ABSENT_LOCALE_KEYS: readonly string[] = [
  'timelapse.settings.periodHint',
  'timelapse.settings.linkFilterHint',
  'timelapse.settings.periodAll',
  'timelapse.settings.periodCustom',
];

/**
 * Единственная подпись настроек с двоеточием на конце (волна 17): «Показывать
 * типы связей:». Остальные подписи `timelapse.settings.*` двоеточия не имеют.
 */
const SETTINGS_LABEL_COLON_KEY = 'timelapse.settings.linkFilter';

/** Точные формы ключа `plurals.timelapseLinkFilterCount` в одном словаре. */
interface PluralFormExpectation {
  /** Файл словаря (`lib/locales/<file>`). */
  file: string;
  /** Формы категорий — по фактическому составу категорий этого языка. */
  forms: Readonly<Record<string, string>>;
}

/**
 * Точные формы склоняемого индикатора фильтра типов связей (волна 15):
 * категории — фактические для каждого языка (ru `one/few/many/other`,
 * en `one/other`, zh `other`), значения — литералы словаря.
 */
const TIMELAPSE_PLURAL_FORMS: readonly PluralFormExpectation[] = [
  {
    file: 'ru.ts',
    forms: {
      one: '%1 тип из %2',
      few: '%1 типа из %2',
      many: '%1 типов из %2',
      other: '%1 типа из %2',
    },
  },
  {
    file: 'en.ts',
    forms: {
      one: '%1 type of %2',
      other: '%1 types of %2',
    },
  },
  {
    file: 'zh.ts',
    forms: {
      other: '%2 种类型中的 %1 种',
    },
  },
];

/** Связи экрана с модулем полосы, историей, отбором, поиском и «Старт». */
const SCREEN_WIRING_CHECKS: readonly RequirementCheck[] = [
  {
    name: 'createTimeStrip',
    pattern: /createTimeStrip\s*\(/,
    reason: 'экран обязан строить полосу модулем lib/timelapse/time-strip.ts',
  },
  {
    name: 'etn.networks.timelapseHistory',
    pattern: /etn\.networks\.timelapseHistory\(/,
    reason: 'история сети читается из выдачи GET /networks/{id}/timelapse-history',
  },
  {
    name: 'ui_state (TIMELAPSE_STATE_KEY)',
    pattern: /etn\.ui\.setState\([^)]*TIMELAPSE_STATE_KEY/,
    reason: 'позиция и настройки сохраняются в ui_state под ключом полосы (03b5f7fc)',
  },
  {
    name: 'openTimelapseSettingsDialog',
    pattern: /openTimelapseSettingsDialog\s*\(/,
    reason: 'настройки открываются диалогом волны 3 (d32c34cd)',
  },
  {
    name: 'etn.structures.queryIds',
    pattern: /etn\.structures\.queryIds\(/,
    reason: 'id-набор отбора запрашивается на сервере по AST (d32c34cd)',
  },
  {
    name: 'filterTimelapseHistory',
    pattern: /filterTimelapseHistory\s*\(/,
    reason: 'отбор пересекается с историей на клиенте (0a0e323e)',
  },
  {
    name: 'searchTargetForThought',
    pattern: /searchTargetForThought\s*\(/,
    reason: 'поиск мысли решает «камера или ползунок» (094c58ee)',
  },
  {
    name: 'isAtToday',
    pattern: /isAtToday\s*\(/,
    reason: '«Старт» недоступен на позиции «сегодня» (a1f8ad49)',
  },
  {
    name: 'onPlayToggle полосы',
    pattern: /onPlayToggle:\s*\(\) => \{[\s\S]*?togglePlay\(\);/,
    reason: 'Старт/Стоп у полосы запускает воспроизведение (ревизия 6, B2)',
  },
  {
    name: 'onRecordToggle полосы',
    pattern: /onRecordToggle:\s*\(pressed\) => \{[\s\S]*?handleRecordToggle\(pressed\);/,
    reason: 'переключатель записи у полосы включает/снимает запись ролика (ревизия 6, B2)',
  },
  {
    name: 'верхняя кнопка «Запись» убрана',
    pattern: /^(?![\s\S]*timelapse-record-toggle)(?![\s\S]*timelapse\.record\.label)/,
    reason: 'верхняя кнопка «Запись» с текстом убрана из панели (ревизия 6, B2)',
  },
  {
    name: 'панель условий отбора',
    pattern: /buildTimelapseFilterPanel\s*\(/,
    reason: 'условия отбора таймлапса — отдельной панелью на фабрике filter-editor (волна 7, 9a50e758)',
  },
  {
    name: 'каркас панели отбора — как у структур',
    pattern:
      /mountFilterPanelFrame\(\{[\s\S]*?initialHidden: true[\s\S]*?persistHidden: false[\s\S]*?fixedPlacement: 'side'/,
    reason:
      'панель отбора таймлапса — на общем каркасе «Структур»: слева, по умолчанию скрыта, с плавающей кнопкой каркаса в левом углу (волна 9, ошибка 24bd993c)',
  },
  {
    name: 'волна 24: каркас панели отбора — overlay на stage',
    pattern:
      /mountFilterPanelFrame\(\{[\s\S]*?container: stage,[\s\S]*?fixedPlacement: 'side',[\s\S]*?overlay: true,/,
    reason:
      'панель отбора overlay поверх холста, ленты дневниковых записей и хоста полосы до нижнего края вида; единый fp-host — stage (требования b7227b2b, 7bc5c36d)',
  },
  {
    name: 'волна 24: единый fp-host оборачивает холст, ленту и хост полосы',
    pattern:
      /const stage = div\('timelapse-stage'\);\s*stage\.append\(canvasArea, diaryStrip\.root, stripHost\);\s*view\.append\(toolbar, stage\);/,
    reason:
      'единый fp-host (stage) охватывает область холста, ленту дневниковых записей и хост полосы времени (требование b7227b2b)',
  },
  {
    name: 'волна 24: панель отбора — дочерний узел stage',
    pattern: /stage\.append\(filterPanel\.root, filterSplitter\);/,
    reason: 'панель и её шов монтируются в stage — тот же fp-host (требование b7227b2b)',
  },
  {
    name: 'волна 24: скрытость панели отбора — по fp-hidden у stage',
    pattern: /isHidden: \(\) => stage\.classList\.contains\('fp-hidden'\)/,
    reason: 'панель отбора скрывается классом fp-hidden единого fp-host stage (требование b7227b2b)',
  },
  {
    name: 'кнопка панели отбора — плавающая каркаса в левом углу',
    pattern: /filterFrame\?\.setIndicator\(isFilterIndicatorActive\(\)\)/,
    reason:
      'кнопка раскрытия панели отбора — плавающая `.fp-toggle` каркаса в левом верхнем углу, как на «Структурах мыслей»; индикатор активного отбора включает каркас (волна 9, ошибка 24bd993c)',
  },
  {
    name: 'своей кнопки фильтра на верхней панели нет',
    pattern: /^(?![\s\S]*timelapse-filter-toggle)/,
    reason: 'верхняя панель не дублирует кнопку панели отбора — она в левом углу полотна (волна 9)',
  },
  {
    name: 'фильтр типов связей в срезе',
    pattern: /filterTimelapseHistoryByLinkTypes\s*\(/,
    reason: 'скрытые типы связей срезаются на клиенте перед проекцией (волна 7, 9a50e758)',
  },
  {
    name: '«Установить отбор» — первым пунктом меню',
    pattern: /leadingItems:\s*\[[\s\S]*?timelapse\.filterPanel\.setFilter[\s\S]*?setFilterFromThought\(thoughtId,\s*title\)/,
    reason: 'команда облачка «Установить отбор» — первый пункт меню, применяет иерархию мысли (волна 7)',
  },
  {
    name: '«сегодня» — общий источник lib/today.ts',
    pattern: /dayClock\.subscribe\(/,
    reason:
      'смена локальных суток отслеживается общим источником «сегодня» lib/today.ts, а не своими таймерами (задача 8c67e1ef)',
  },
  {
    name: 'пересчёт диапазона при смене суток',
    pattern:
      /function handleDayChange\(\): void \{[\s\S]*?computeTimeRange\(history, scale, fdw\(\), dayClock\.nowMs\(\), saved\.period\)/,
    reason:
      'при смене календарного дня диапазон полосы, поле даты и живой режим двигаются за новым днём (задача 8c67e1ef)',
  },
  {
    name: 'период передан в движок (живой конец)',
    pattern: /liveEnd: periodIncludesNow\(saved\.period, dayClock\.nowMs\(\)\)/,
    reason:
      'движок получает признак «конец диапазона — сегодня»: граница «по» в прошлом выключает живой срез (задача 8c67e1ef)',
  },
  {
    name: 'волна 22: Ctrl+Shift+F — фокус и переоткрытие подсказок',
    pattern:
      /function focusSearch\(\): boolean \{[\s\S]*?searchInput\.focus\(\);[\s\S]*?if \(searchInput\.value\.trim\(\) !== ''\) suggest\.open\(\);/,
    reason:
      'Ctrl+Shift+F на таймлапсе ставит фокус в строку поиска и при непустом запросе переоткрывает подсказки (волна 22, ошибка 9270fbc6)',
  },
  {
    name: 'волна 22: свободный ввод — общий helper и замена текста',
    pattern:
      /function typeIntoSearch\(text: string\): boolean \{[\s\S]*?writeFreeInput\(searchInput, text\);[\s\S]*?searchInput\.focus\(\);/,
    reason:
      'свободный ввод на таймлапсе пишет символ общим помощником writeFreeInput (эхо стенда) и фокусирует поле (волна 22)',
  },
  {
    name: 'волна 22: выбор мысли не подменяет текст запроса',
    pattern: /^(?![\s\S]*searchInput\.value = entry\.label)/,
    reason:
      'выбор строки подсказки не заменяет набранный запрос названием мысли — текст сохраняется (волна 22, ошибка 9270fbc6)',
  },
  {
    name: 'волна 22: выбор мысли снимает фокус и подсвечивает последнее выбранное',
    pattern:
      /selectedValue: \(\) => lastPickedValue,[\s\S]*?onPick: \(entry\) => \{[\s\S]*?lastPickedValue = entry\.value;\s*searchInput\.blur\(\);[\s\S]*?handleSearchPick\(entry\.value\);/,
    reason:
      'после выбора список закрыт и фокус снят; возврат подсвечивает последнее выбранное через selectedValue (волна 22)',
  },
  {
    name: 'волна 22: Esc при закрытых подсказках снимает фокус, текст сохраняется',
    pattern: /binding\('search\.escape', \(\) => \{\s*searchInput\.blur\(\);\s*return true;\s*\}\)/,
    reason:
      'Esc в строке поиска таймлапса снимает фокус через диспетчер (preventDefault блокирует нативное очищение type=search) (волна 22)',
  },
  {
    name: 'волна 22: запрос сохраняется в timelapse_state',
    pattern: /saved\.searchQuery = searchInput\.value;\s*persistState\('debounced'\);/,
    reason: 'текст строки поиска пишется в timelapse_state (ui_state per-network) (волна 22)',
  },
  {
    name: 'волна 22: запрос восстанавливается из timelapse_state',
    pattern: /searchInput\.value = saved\.searchQuery;/,
    reason:
      'при загрузке/смене сети текст строки поиска восстанавливается из сохранённого состояния (волна 22)',
  },
  {
    name: 'волна 24: previewNew входит в setData движка',
    pattern: /selectionActive: appliedFilter !== null,\s*previewNew: saved\.previewNew,/,
    reason:
      'настройка «Предварительный показ новых мыслей» передаётся движку в setData без перезагрузки данных (волна 24, требование d32c34cd)',
  },
  {
    name: 'волна 24: previewNew применяется и сохраняется экраном',
    pattern: /showDiary: next\.showDiary,\s*previewNew: next\.previewNew !== false,/,
    reason:
      '«Применить» копирует previewNew в состояние экрана и ui_state; явное false выключает предпоказ (волна 24, требование d32c34cd)',
  },
  // Волна 23 (ошибка 909ebbf3, требование a78dabe1): клавиатурные команды
  // вида — тогглы настроек инвертируют настройку путём диалога настроек,
  // перемотки идут через выведенную в рукоятку полосы jumpToEdge.
  {
    name: 'волна 23: тоггл «Скрывать неактуальные» — инверсия путём applySettings',
    pattern:
      /function toggleHideInactive\(\): boolean \{[\s\S]*?applySettings\(\{ \.\.\.currentSettings\(\), hideInactive: !saved\.hideInactive \}\);/,
    reason:
      'тело команды timelapse.toggleHideInactive — инверсия saved.hideInactive тем же путём, что диалог настроек (applySettings: пересчёт/движок/persistState/ensureDiaryLabels) (волна 23)',
  },
  {
    name: 'волна 23: тоггл «Показывать дневниковые записи» — инверсия путём applySettings',
    pattern:
      /function toggleShowDiary\(\): boolean \{[\s\S]*?applySettings\(\{ \.\.\.currentSettings\(\), showDiary: !saved\.showDiary \}\);/,
    reason:
      'тело команды timelapse.toggleShowDiary — инверсия saved.showDiary тем же путём, что диалог настроек (включая ensureDiaryLabels) (волна 23)',
  },
  {
    name: 'волна 23: перемотка к границе — рукоятка полосы jumpToEdge',
    pattern: /function jumpEdge\(edge: 'start' \| 'end'\): boolean \{[\s\S]*?strip\.jumpToEdge\(edge\);/,
    reason:
      'перемотки timelapse.jumpStart/jumpEnd идут через выведенную в рукоятку полосы jumpToEdge (волна 23)',
  },
];

/** Фасады диалога настроек: сегменты, числовое поле скорости, фильтр связей. */
const SETTINGS_FACADE_CHECKS: readonly RequirementCheck[] = [
  {
    name: 'segmentedControl',
    pattern: /segmentedControl\s*\(/,
    reason: 'масштаб и качество ролика — сегментным переключателем lib/ui',
  },
  {
    name: 'fieldInput: скорость',
    pattern:
      /fieldInput\(\{[\s\S]*?type: 'number'[\s\S]*?min: TIMELAPSE_SPEED_MIN[\s\S]*?max: TIMELAPSE_SPEED_MAX/,
    reason: 'скорость 0,1–30 дней/с — числовым полем ввода фасада lib/ui/field (ревизия 6, B6)',
  },
  {
    name: 'pickLinkTypeFilter',
    pattern: /pickLinkTypeFilter\s*\(/,
    reason: 'фильтр типов связей — общим пикером карты (волна 7, решение 17 ТП)',
  },
  {
    name: 'normalizeTimelapseLinkFilter',
    pattern: /normalizeTimelapseLinkFilter\s*\(/,
    reason: '«выбраны все типы» нормализуется в дефолт `null` (волна 7)',
  },
  {
    name: 'волна 17: поля дат — fieldInput type=date в wrapClearable',
    pattern:
      /fieldInput\(\{\s*type: 'date',\s*extraClass: 'timelapse-settings-period-date-input',[\s\S]*?wrapClearable\(dateInput, \(\) => \{/,
    reason:
      'точная дата границы периода — как в редакторе мысли: нативный fieldInput type=date в обёртке wrapClearable (волна 17)',
  },
  {
    name: 'период нормализуется перед применением',
    pattern: /normalizeTimelapsePeriod\(/,
    reason: 'битые/пустые границы периода нормализуются перед сохранением (задача 8c67e1ef)',
  },
  {
    name: 'режим границы периода — штатный select',
    pattern:
      /fieldSelect\(\{[\s\S]*?timelapse\.settings\.periodBoundUnbounded[\s\S]*?timelapse\.settings\.periodBoundToday[\s\S]*?timelapse\.settings\.periodBoundDate/,
    reason:
      'вместо трёх кнопок границы — штатный fieldSelect дизайн-системы; «Указанная дата» (волна 9, ошибка 24bd993c)',
  },
  {
    name: 'поля дат всегда на месте, disabled по режиму',
    pattern:
      /disabled: initial\.kind !== 'date',[\s\S]*?dateInput\.disabled = true;[\s\S]*?dateInput\.disabled = false;/,
    reason:
      'поля ввода указанных дат не скрываются, а включаются/выключаются по режиму списка (волна 9, волна 17)',
  },
  {
    name: 'волна 17: очистка поля даты сбрасывает границу в «Без ограничений»',
    pattern:
      /wrapClearable\(dateInput, \(\) => \{\s*dateInput\.value = '';\s*periodBounds\[which\] = unboundedPeriodBound\(\);\s*modeSelect\.value = 'unbounded';\s*dateInput\.disabled = true;\s*\}\)/,
    reason: 'крестик очистки поля даты переводит границу периода в «Без ограничений» (волна 17)',
  },
  {
    name: 'волна 17: «Указанная дата» по умолчанию — сегодня, поле доступно',
    pattern:
      /if \(value === 'date'\) \{[\s\S]*?dayClock\.today\(\);[\s\S]*?dateInput\.value = fallback;\s*dateInput\.disabled = false;/,
    reason: 'режим «Указанная дата» включает поле с сегодняшней датой по умолчанию (волна 17)',
  },
  {
    name: 'волна 15: индикатор фильтра — склоняемое «n типов из N»',
    pattern:
      /tp\(\s*'plurals\.timelapseLinkFilterCount',\s*timelapseLinkFilterSelectionCount\(filter\),\s*String\(total\),?\s*\)/,
    reason: 'индикатор фильтра — штатный плюрал tp: «n типов из <всего>» (волна 15)',
  },
  {
    name: 'волна 15: крестик сброса фильтра — штатная кнопка-иконка',
    pattern:
      /iconButton\(\{[\s\S]*?svgIcon\('x', 16\)[\s\S]*?disabled: !isTimelapseLinkFilterActive\(linkFilter\)[\s\S]*?if \(!isTimelapseLinkFilterActive\(linkFilter\)\) return;[\s\S]*?linkFilter = null;[\s\S]*?updateLinkFilterState\(\);/,
    reason:
      'крестик фильтра — iconButton, недоступен при «всех типах», при частичном выборе сбрасывает фильтр к «все типы» (волна 15)',
  },
  {
    name: 'волна 15: кнопка «Выбрать» открывает общий пикер',
    pattern: /label: t\('actions\.select'\)[\s\S]*?void chooseLinkFilter\(\);/,
    reason: 'кнопка выбора типов связей подписана штатно «Выбрать» и открывает pickLinkTypeFilter (волна 15)',
  },
  {
    name: 'волна 13: опция «Скрывать неактуальные мысли» — штатный checkboxRow',
    pattern:
      /checkboxRow\(\{[\s\S]*?label: t\('timelapse\.settings\.hideInactive'\)[\s\S]*?checked: hideInactive[\s\S]*?hideInactive = checked/,
    reason:
      'флажок «Скрывать неактуальные мысли» — фасад lib/ui/choice-row, а не своя разметка (волна 13, решение 20 ТП)',
  },
  {
    name: 'волна 17: три группы — «Масштаб и ограничения», «Параметры схемы», «Параметры воспроизведения»',
    pattern:
      /el\('h3', 'settings-section-title', t\('timelapse\.settings\.groupScale'\)\)[\s\S]*?el\('h3', 'settings-section-title', t\('timelapse\.settings\.groupGraph'\)\)[\s\S]*?el\('h3', 'settings-section-title', t\('timelapse\.settings\.groupPlayback'\)\)/,
    reason:
      'три группы схемы заказчика с заголовками штатного класса .settings-section-title: «Масштаб и ограничения», «Параметры схемы», «Параметры воспроизведения» (волна 15, волна 17)',
  },
  {
    name: 'волна 17: состав группы «Параметры схемы» — min/max ширины имени',
    pattern: /groupGraphBody\.append\(minNameRow, maxNameRow\);/,
    reason:
      'группа «Параметры схемы» — два числовых поля: минимальный размер мысли для текста и максимальная ширина подписи (волна 16, волна 17)',
  },
  {
    name: 'волна 17: поля px — границы 8–112 и 48–400',
    pattern:
      /min: TIMELAPSE_MIN_NAME_WIDTH_MIN,\s*max: TIMELAPSE_MIN_NAME_WIDTH_MAX,[\s\S]*?min: TIMELAPSE_MAX_NAME_WIDTH_MIN,\s*max: TIMELAPSE_MAX_NAME_WIDTH_MAX,/,
    reason: 'числовые поля группы «Параметры схемы» — границы констант 8–112 px и 48–400 px (волна 16, волна 17)',
  },
  {
    name: 'волна 17: единица px — штатная подпись после поля',
    pattern: /const unit = span\(t\('timelapse\.settings\.px'\), 'timelapse-settings-px-unit'\);\s*row\.append\(labelEl, input, unit\);/,
    reason: 'после каждого поля группы «Параметры схемы» — подпись «px» (волна 17)',
  },
  {
    name: 'волна 17: «Применить» передаёт min/max ширины имени',
    pattern:
      /minNameWidthPx: clampMinNameWidthPx\(minNameWidth\),\s*maxNameWidthPx: clampMaxNameWidthPx\(maxNameWidth\),/,
    reason: '«Применить» передаёт настройки имён в движок и экспорт без перезагрузки (волна 16)',
  },
  {
    name: 'волна 17: оба segmentedControl размера s',
    pattern: /segmentedControl\(\{[\s\S]*?size: 's',[\s\S]*?segmentedControl\(\{[\s\S]*?size: 's',/,
    reason: 'оба сегментных переключателя (масштаб и качество) — компактного размера s (волна 17)',
  },
  {
    name: 'волна 17: значение фильтра и крестик — одна группа, «Выбрать» правее',
    pattern:
      /linkFilterValueGroup\.append\(linkFilterSummaryEl, linkFilterResetBtn\);\s*linkFilterControl\.append\(linkFilterValueGroup, linkFilterSelectBtn\);/,
    reason:
      'значение фильтра и крестик — одной неразрывной группой в колонке значений, кнопка «Выбрать» правее (волна 17)',
  },
  {
    name: 'волна 17: ширина диалога — именованный модификатор dialog-timelapse-settings',
    pattern: /onMount: \(_close, box\) => box\.classList\.add\('dialog-timelapse-settings'\),/,
    reason: 'ширина диалога настроек задаётся именованным модификатором бокса по образцу dialog-stats (волна 17)',
  },
  {
    name: 'волна 15: состав и порядок группы «Масштаб и ограничения»',
    pattern: /groupScaleBody\.append\(scaleRow, periodRow, hideInactiveRow, showDiaryRow, linkFilterRow\);/,
    reason:
      'порядок полей группы: детальность полосы хронологии, отображаемый период, скрывать неактуальные мысли, показывать дневниковые записи (волна 19), показывать типы связей (волна 15)',
  },
  {
    name: 'волна 19: опция «Показывать дневниковые записи» — штатный checkboxRow после «Скрывать неактуальные мысли»',
    pattern:
      /checkboxRow\(\{[\s\S]*?label: t\('timelapse\.settings\.showDiary'\)[\s\S]*?checked: showDiary[\s\S]*?extraClass: 'timelapse-settings-show-diary'[\s\S]*?showDiary = checked/,
    reason:
      'флажок «Показывать дневниковые записи» — штатный checkboxRow сразу после «Скрывать неактуальные мысли» (волна 19, требование b7227b2b)',
  },
  {
    name: 'волна 19: «Применить» передаёт showDiary',
    pattern: /maxNameWidthPx: clampMaxNameWidthPx\(maxNameWidth\),\s*showDiary,\s*previewNew,\s*\}\);/,
    reason: '«Применить» передаёт настройку «Показывать дневниковые записи» в экран (волна 19)',
  },
  {
    name: 'волна 24: опция «Предварительный показ новых мыслей» — штатный checkboxRow',
    pattern:
      /checkboxRow\(\{[\s\S]*?label: t\('timelapse\.settings\.previewNew'\)[\s\S]*?checked: previewNew[\s\S]*?extraClass: 'timelapse-settings-preview-new'[\s\S]*?previewNew = checked/,
    reason:
      'флажок «Предварительный показ новых мыслей» — штатный checkboxRow в группе «Параметры воспроизведения» (волна 24, требование d32c34cd)',
  },
  {
    name: 'волна 24: «Применить» передаёт previewNew',
    pattern: /showDiary,\s*previewNew,\s*\}\);/,
    reason: '«Применить» передаёт настройку «Предварительный показ новых мыслей» в экран (волна 24, требование d32c34cd)',
  },
  {
    name: 'волна 15: состав и порядок группы «Параметры воспроизведения»',
    pattern: /groupPlaybackBody\.append\(speedRow, qualityRow, previewNewRow\);/,
    reason:
      'порядок полей группы: скорость, качество ролика, предварительный показ новых мыслей (волна 15; волна 24, требование d32c34cd)',
  },
  {
    name: 'волна 15: порядок групп в диалоге',
    pattern: /body\.append\(groupScale, groupGraph, groupPlayback\);/,
    reason:
      'группы идут в порядке: «Масштаб и ограничения», «Параметры схемы», «Параметры воспроизведения» (волна 15, волна 17)',
  },
  {
    name: 'волна 15: роль размера диалога m',
    pattern: /showDialog\(\{[\s\S]*?size: 'm'/,
    reason: 'диалог настроек по схеме — роль размера m (волна 15)',
  },
  {
    name: 'волна 15: пояснений нет',
    pattern:
      /^(?![\s\S]*timelapse\.settings\.periodHint)(?![\s\S]*timelapse\.settings\.linkFilterHint)/,
    reason: 'подсказки periodHint и linkFilterHint убраны из диалога (волна 15)',
  },
  {
    name: 'волна 15: переключателя «вся история / ограничить периодом» нет',
    pattern:
      /^(?![\s\S]*timelapse\.settings\.periodAll)(?![\s\S]*timelapse\.settings\.periodCustom)/,
    reason: 'переключатель периода убран: период — две строки границ (волна 15)',
  },
  {
    name: 'волна 15: обе границы «без ограничений» дают period: null',
    pattern:
      /periodBounds\.from\.kind === 'unbounded' && periodBounds\.to\.kind === 'unbounded'[\s\S]*?return null;/,
    reason:
      'сохранённая форма состояния не меняется: обе границы «без ограничений» — вся история сети, period: null (волна 15)',
  },
];

/** Раскладка диалога настроек в `styles/screens/timelapse.css` (волна 15). */
const SETTINGS_CSS_CHECKS: readonly RequirementCheck[] = [
  {
    name: 'класс пояснений убран',
    pattern: /^(?![\s\S]*\.timelapse-settings-hint\b)/,
    reason:
      'класс .timelapse-settings-hint убран вместе с пояснениями periodHint/linkFilterHint (волна 15)',
  },
  {
    name: 'содержимое группы с отступом от края заголовка',
    pattern:
      /\.timelapse-settings-group-body\s*\{[^}]*padding-left:\s*var\(--space-\d+\)/,
    reason: 'содержимое группы схемы — с отступом от края заголовка токеном (волна 15)',
  },
  {
    name: 'между группами вертикальный отступ',
    pattern: /\.timelapse-settings\s*\{[^}]*gap:\s*var\(--space-\d+\)/,
    reason: 'между группами настроек — вертикальный отступ токеном (волна 15)',
  },
  {
    name: 'волна 17: поле даты — ширина 132 px как у поля даты полосы',
    pattern: /\.timelapse-settings-period-date \.ui-clearable\s*\{[^}]*width:\s*132px;/,
    reason: 'поле даты границы периода — как в редакторе мысли, шириной 132 px (волна 17)',
  },
  {
    name: 'волна 17: крестик очистки скрыт у недоступного поля даты',
    pattern: /\.timelapse-settings-period-date \.ui-input:disabled \+ \.ui-clearable-btn\s*\{\s*display:\s*none;/,
    reason: 'у недоступного поля даты (режимы «Без ограничений»/«Текущая дата») крестик очистки скрыт (волна 17)',
  },
  {
    name: 'волна 17: строки «Начало»/«Окончание» — отступ вложенности на шаг',
    pattern: /\.timelapse-settings-period-bounds\s*\{[^}]*padding-left:\s*var\(--space-6\);/,
    reason: 'строки границ периода сдвинуты на шаг вложенности (--space-6) от «Отображаемый период» (волна 17)',
  },
  {
    name: 'волна 17: поле скорости под 5 символов (60–64 px)',
    pattern: /\.timelapse-settings \.timelapse-settings-speed-input,\s*\.timelapse-settings \.timelapse-settings-px-input\s*\{[^}]*width:\s*(?:60|61|62|63|64)px;/,
    reason: 'поле скорости и поля px — шириной 60–64 px, а не на всю строку (волна 17)',
  },
  {
    name: 'волна 17: значение фильтра и крестик — одной неразрывной группой',
    pattern: /\.timelapse-settings-link-filter-value\s*\{[^}]*display:\s*inline-flex[^}]*white-space:\s*nowrap;/,
    reason: 'значение фильтра и крестик сброса — inline-flex без переноса, одной группой (волна 17)',
  },
  {
    name: 'волна 17: блок фильтра не переносится, «Выбрать» правее значения',
    pattern: /\.timelapse-settings-link-filter\s*\{[^}]*flex-wrap:\s*nowrap;[\s\S]*?\.timelapse-settings-link-filter-select\s*\{[^}]*margin-left:\s*auto;/,
    reason: 'кнопка «Выбрать» стоит правее значения в неразрывной строке фильтра (волна 17)',
  },
  {
    name: 'волна 17: ширина диалога — модификатор по образцу dialog-stats',
    pattern: /\.dialog-box\[data-dialog-size\]\.dialog-timelapse-settings\s*\{[^}]*--dialog-w:\s*var\(--dialog-w-timelapse-settings\);/,
    reason: 'ширина диалога настроек — именованный модификатор бокса через --dialog-w (волна 17)',
  },
  {
    name: 'волна 17: ширина диалога — токен 680 px (подобрано стендом)',
    pattern: /--dialog-w-timelapse-settings:\s*680px;/,
    reason: 'ширина диалога настроек задана токеном --dialog-w-timelapse-settings = 680px (волна 17)',
  },
];

/** Панель условий отбора таймлапса: фабрика, сохранённые наборы, установка отбора. */
const FILTER_PANEL_CHECKS: readonly RequirementCheck[] = [
  {
    name: 'buildFilterEditor',
    pattern: /buildFilterEditor\s*\(/,
    reason: 'панель отбора — на едином редакторе условий профиля «мысли» (волна 7, 9a50e758)',
  },
  {
    name: 'st-filter',
    pattern: /div\('st-filter timelapse-filter-panel'\)/,
    reason: 'панель отбора использует класс вида панели «Структур мыслей» (`st-filter`)',
  },
  {
    name: 'profile: thoughts',
    pattern: /buildFilterEditor\(\{[\s\S]*?profile: 'thoughts'/,
    reason: 'редактор панели таймлапса — профиль «мысли»',
  },
  {
    name: 'etn.timelapseFilters',
    pattern: /etn\.timelapseFilters\.(list|create|update|remove)\(/,
    reason: 'сохранённые отборы таймлапса — личные наборы вида timelapse (волна 7)',
  },
  {
    name: 'createSavedFilterController',
    pattern: /createSavedFilterController\s*\(/,
    reason: 'сохранение/выбор/переименование наборов — общим контроллером отборов',
  },
  {
    name: 'setFilterFromThought',
    pattern:
      /setFilterFromThought:\s*\(thoughtId,\s*title\)\s*=>\s*\{[\s\S]*?timelapseHierarchyFilter\(thoughtId,\s*title\)/,
    reason: '«Установить отбор» ставит иерархию выбранной мысли по всем типам связей',
  },
  {
    name: '«Очистить» снимает отбор сразу',
    pattern: /function clearAll\(\): void \{[\s\S]*?callbacks\.onApply\(null\)/,
    reason: 'очистка условий и имени очищает отбор и применяется сразу (как у структур)',
  },
  {
    name: '«Применить» применяет условия',
    pattern: /function applyCurrent\(\): void \{[\s\S]*?callbacks\.onApply\(filter\)/,
    reason: 'кнопка «Применить» передаёт текущие условия в граф',
  },
  // Волна 23 (ошибка 909ebbf3, требование a78dabe1): панель отбора таймлапса
  // — панель фильтр-команд Ctrl+F1; тела — прежние функции подвала.
  {
    name: 'волна 23: команды панели отбора — набор «timelapse»',
    pattern:
      /registerFilterPanelCommands\('timelapse', \{\s*apply: \(\) => applyCurrent\(\),\s*clear: \(\) => clearAll\(\),\s*save: \(\) => saveCurrent\(\),\s*openSaved: \(\) => openSavedPicker\(\),\s*\}\);/,
    reason:
      'панель отбора таймлапса регистрирует набор filter.apply/clear/save/saved телами прежних кнопок подвала (волна 23)',
  },
  {
    name: 'волна 23: набор команд снимается при destroy панели',
    pattern: /destroy: \(\) => \{[\s\S]*?unregisterFilterPanelCommands\('timelapse'\);/,
    reason: 'снятие панели отбора таймлапса снимает её набор команд (волна 23)',
  },
];

/**
 * Единый ряд полосы (ревизия 24.12.2026 по приёмке заказчика, ошибка
 * 24bd993c): ползунок — в оси, отдельного ряда с ползунком нет; `.timestrip`
 * — строка; у ползунка на оси вид захвата (grab/grabbing) и подсветка бегунка
 * при hover и drag. Шаблоны проверяются по склейке `time-strip.ts` + CSS.
 */
const SINGLE_ROW_CHECKS: readonly RequirementCheck[] = [
  {
    name: 'ползунок внутри оси',
    pattern: /axis\.append\([^)]*\bsliderEl\b/,
    reason: 'ползунок обязан жить внутри оси .timestrip-axis — единый ряд (ошибка 24bd993c)',
  },
  {
    name: 'нет второго ряда с ползунком',
    pattern: /^(?![\s\S]*controls\.append\([^)]*slider)/,
    reason: 'отдельный ряд с ползунком запрещён — дублирующая полоса убрана (ошибка 24bd993c)',
  },
  {
    name: 'полоса — строка, не колонка',
    pattern: /\.timestrip\s*\{[^}]*display\s*:\s*flex[^}]*flex-direction\s*:\s*row/,
    reason: '.timestrip обязан быть одним рядом (flex-direction: row), а не колонкой',
  },
  {
    name: 'ползунок растянут по оси',
    pattern: /\.timestrip-axis\s+\.timestrip-slider\s*\{[^}]*position\s*:\s*absolute/,
    reason: 'ползунок обязан лежать на оси (.timestrip-axis .timestrip-slider — absolute)',
  },
  {
    name: 'волна 30: ползунок не перехватывает мышь',
    pattern: /\.timestrip-axis\s+\.timestrip-slider\s*\{[^}]*pointer-events\s*:\s*none\s*;/,
    reason:
      'нативный range не перехватывает мышь — клик и драг ведут ось и подсветка (волна 30, ошибка cf5f03ee)',
  },
  {
    name: 'волна 30: подсветка промежутка — ручка перетаскивания',
    pattern:
      /\.timestrip-highlight\s*\{[^}]*pointer-events\s*:\s*auto\s*;[^}]*cursor\s*:\s*grab\s*;/,
    reason:
      'подсвеченный промежуток — ручка перетаскивания: pointer-events auto и cursor grab (волна 30, ошибка cf5f03ee)',
  },
  {
    name: 'волна 30: cursor grabbing при перетаскивании',
    pattern: /data-timelapse-dragging\s*=\s*['"]true['"][^{]*\{[^}]*cursor\s*:\s*grabbing/,
    reason: 'при перетаскивании за подсветку курсор обязан становиться grabbing (волна 30, ошибка cf5f03ee)',
  },
  {
    name: 'волна 30: границы промежутка — две видимые засечки',
    pattern:
      /\.timestrip-highlight\s*\{[^}]*border-left:\s*2px\s+solid\s+var\(--accent\)\s*;[^}]*border-right:\s*2px\s+solid\s+var\(--accent\)\s*;/,
    reason:
      'границы промежутка остаются видимыми двумя засечками (волна 30, ошибка cf5f03ee)',
  },
  {
    name: 'волна 30: thumb скрыт — прозрачный и невидимый (webkit)',
    pattern:
      /\.timestrip-axis\s+\.timestrip-slider::-webkit-slider-thumb\s*\{[^}]*background:\s*transparent\s*;[^}]*opacity:\s*0\s*;/,
    reason:
      'бегунок ползунка скрыт: прозрачный фон и opacity 0 (волна 30, ошибка cf5f03ee)',
  },
  {
    name: 'волна 30: thumb скрыт — прозрачный и невидимый (firefox)',
    pattern:
      /\.timestrip-axis\s+\.timestrip-slider::-moz-range-thumb\s*\{[^}]*background:\s*transparent\s*;[^}]*opacity:\s*0\s*;/,
    reason:
      'бегунок ползунка скрыт и в Firefox: прозрачный фон и opacity 0 (волна 30, ошибка cf5f03ee)',
  },
  {
    name: 'волна 30: у бегунка нет видимых состояний наведения/захвата',
    pattern:
      /^(?![\s\S]*\.timestrip-slider:(?:hover|active)[^{]*::-webkit-slider-thumb)(?![\s\S]*\.timestrip-slider:(?:hover|active)[^{]*::-moz-range-thumb)(?![\s\S]*data-timelapse-dragging[^{]*::-webkit-slider-thumb)(?![\s\S]*data-timelapse-dragging[^{]*::-moz-range-thumb)[\s\S]*$/,
    reason:
      'hover/active/drag не возвращают бегунку видимую заливку — шарик не появляется (волна 30, ошибка cf5f03ee)',
  },
  {
    name: 'волна 30: подсветка слушает mousedown для перетаскивания',
    pattern: /highlight\.addEventListener\('mousedown', onHighlightMouseDown\)/,
    reason:
      'драг начинается mousedown на подсвеченном промежутке (волна 30, ошибка cf5f03ee)',
  },
  {
    name: 'волна 30: драг ведёт позицию за координатой мыши',
    pattern:
      /const onHighlightMouseDown = \(event: MouseEvent\): void => \{[\s\S]*?commitPositionFromClientX\(event\.clientX\);[\s\S]*?document\.addEventListener\('mousemove', onHighlightMouseMove\);[\s\S]*?document\.addEventListener\('mouseup', onDragMouseUp\);/,
    reason:
      'mousedown/move/up на подсветке двигают позицию по координате мыши (волна 30, ошибка cf5f03ee)',
  },
  {
    name: 'волна 30: движение драга пересчитывает позицию',
    pattern:
      /const onHighlightMouseMove = \(event: MouseEvent\): void => \{[\s\S]*?commitPositionFromClientX\(event\.clientX\);/,
    reason:
      'mousemove при драге пересчитывает позицию по координате мыши (волна 30, ошибка cf5f03ee)',
  },
  {
    name: 'кнопка «в начало» слева от оси',
    pattern: /root\.append\(jumpStartBtn, axis, controls\)/,
    reason: 'слева от шкалы — «в начало», справа — контролы (ревизия 6, B2)',
  },
  {
    name: 'порядок контролов справа от оси',
    pattern: /controls\.append\(jumpEndBtn, dateRoot, playBtn, recordToggle\.root\)/,
    reason:
      'справа от шкалы: «в конец» → поле даты → «Старт/Стоп» → камера записи (волна 24, требование 44ab45ce)',
  },
  {
    name: 'кнопки полосы — иконки фасада',
    pattern: /svgIcon\(viewPlaying \? 'stop' : 'play'\)/,
    reason: 'Старт/Стоп — иконки play/stop фасада lib/ui (ревизия 6, B2)',
  },
  {
    name: 'переключатель записи — иконка видеокамеры',
    pattern: /toggleButton\(\{[\s\S]*?icon: svgIcon\('video'\)[\s\S]*?variant: 'glyph'/,
    reason: 'переключатель записи — иконка видеокамеры (нажатое состояние aria-pressed, ревизия 6, B2)',
  },
  {
    name: 'поле даты — dateField (yyyy-MM-dd, календарь)',
    pattern:
      /dateField\(\{[\s\S]*?onPick: \(\) => pickDateFromDialog\(\)[\s\S]*?onChange: \(value\) => \{[\s\S]*?onDateTyped\(value\)/,
    reason:
      'поле точной даты — компонент dateField: ввод yyyy-MM-dd и календарь (волна 24, S4; волна 27 — сегментная маска)',
  },
  {
    name: 'волна 28: кнопки очистки даты в полосе нет',
    pattern: /const dateControl = dateField\(\{[\s\S]*?hideClear: true/,
    reason:
      'в поле даты полосы нет кнопки очистки (hideClear: true; волна 28, ошибка 581f5edb)',
  },
  {
    name: 'волна 28: ручная очистка возвращает прежнюю дату',
    pattern: /const dateControl = dateField\(\{[\s\S]*?revertOnEmpty: true/,
    reason:
      'ручная очистка даты полосы возвращает прежнее значение (revertOnEmpty: true; волна 28, ошибка 581f5edb)',
  },
  {
    name: 'нативного type=date в полосе нет',
    pattern: /^(?![\s\S]*type\s*:\s*['"]date['"])/,
    reason: 'нативное поле type="date" в полосе снято — поле даты собирает dateField (волна 24, S4)',
  },
  {
    name: 'динамическая разметка оси: крупнейшие периоды',
    pattern: /for \(const candidate of order\)[\s\S]*?generated\.length >= 2/,
    reason: 'ось подписывает крупнейшие периоды, влезающие между делениями: годы → месяцы → даты (ревизия 6, B1)',
  },
  {
    name: 'волна 27: поле даты — минимальная ширина под полный формат',
    // Базовый блок вне @container: display/align-items отличают его от
    // компактного, поэтому занижение базовой min-width не засчитается по
    // компактному блоку (замечание верификатора волны 27).
    pattern:
      /\.timestrip-date\s*\{[^}]*display:\s*flex[^}]*align-items:\s*center[^}]*min-width:\s*176px\s*;/,
    reason:
      'базовый блок .timestrip-date вне @container держит точную минимальную ширину 176px под полный формат yyyy-MM-dd — не обрезается «2026-1» (волна 27, ошибка 4341a02a, замечание заказчика 28.12.2026)',
  },
  {
    name: 'раскладка полосы: компактный режим',
    pattern: /@container timelapse-strip \(max-width:\s*560px\)[\s\S]*?\.timestrip-controls\s*\{[^}]*gap:/,
    reason:
      'при нехватке ширины холста включается компактный режим: плотнее иконки, ось уступает место полю даты (решение 18 ТП, волна 8)',
  },
  {
    name: 'волна 27: компактный режим не сжимает поле даты ниже формата',
    pattern:
      /@container timelapse-strip \(max-width:\s*560px\)[\s\S]*?\.timestrip-date\s*\{[^}]*min-width:\s*176px\s*;/,
    reason:
      'в компактном режиме поле даты сохраняет точный минимум 176px под полный формат yyyy-MM-dd (волна 27, ошибка 4341a02a)',
  },
];

/**
 * Полоса дневниковых записей (волна 19, задача bf964f1d, требование
 * b7227b2b): связи экрана `screens/timelapse/timelapse.ts` — модуль
 * `diary-strip.ts` между холстом и полосой времени (вариант A), запрос
 * подписей `etn.networks.timelapseDiary`, переход `revealRecordInEditor`,
 * HOME в отборе (дневниковые строки HOME сохраняются, мысль и связи HOME в кадр
 * не добавляются), порог обновления на воспроизведении и data-атрибуты стенда.
 */
const DIARY_SCREEN_CHECKS: readonly RequirementCheck[] = [
  {
    name: 'волна 19: модуль полосы дневниковых записей создаётся экраном',
    pattern: /createDiaryStrip\s*\(/,
    reason: 'полоса дневниковых записей — композитный экранный модуль diary-strip.ts (волна 19)',
  },
  {
    name: 'волна 19: компоновка A — ряд между холстом и полосой времени',
    pattern:
      /const stage = div\('timelapse-stage'\);\s*stage\.append\(canvasArea, diaryStrip\.root, stripHost\);\s*view\.append\(toolbar, stage\);/,
    reason:
      'ряд полосы дневниковых записей стоит в общем потоке .timelapse-view между областью холста и хостом полосы времени (вариант A, волна 19; с волны 24 — внутри единого fp-host stage)',
  },
  {
    name: 'волна 19: подписи записей — отдельный запрос ETag-кэша',
    pattern: /etn\.networks\.timelapseDiary\(/,
    reason:
      'подписи записей дневника читаются из GET /networks/{id}/timelapse-diary одним запросом на сессию при включённой опции (волна 19)',
  },
  {
    name: 'волна 19: клик по чипу — переход к записи в редакторе',
    pattern: /revealRecordInEditor\(/,
    reason:
      'клик по чипу наводит камеру и открывает запись на вкладке «Дневник», раскрывая скрытый редактор (волна 19)',
  },
  {
    name: 'волна 19: HOME сохраняется отбором истории',
    pattern: /filterTimelapseHistory\(history, filterIds, homeId\)/,
    reason:
      'HOME передаётся в filterTimelapseHistory — его дневниковые строки сохраняются при любом отборе, цель HOME всегда проходит в полосу (волна 19)',
  },
  {
    name: 'волна 19: порог обновления полосы на воспроизведении — 100 мс',
    pattern: /const DIARY_PLAYBACK_THROTTLE_MS = 100;/,
    reason: 'во время воспроизведения полоса обновляется не чаще раза в 100 мс (волна 19)',
  },
  {
    name: 'волна 19: data-атрибуты стенда полосы дневниковых записей',
    pattern:
      /'data-timelapse-diary-visible'[\s\S]*?'data-timelapse-diary-count'[\s\S]*?'data-timelapse-diary-overflow'[\s\S]*?'data-timelapse-diary-scroll'/,
    reason:
      'атрибуты стенда data-timelapse-diary-visible/count/overflow/scroll отражают состояние полосы (волна 19, Д5)',
  },
  {
    name: 'волна 19: showDiary сохраняется в состоянии экрана',
    pattern: /showDiary: next\.showDiary,/,
    reason: 'настройка «Показывать дневниковые записи» применяется и сохраняется в ui_state (волна 19)',
  },
  {
    name: 'волна 21: подсветка целей чипа — внешняя подсветка движка',
    pattern: /onHighlightChange: \(targets\) => \{\s*engine\?\.setExternalHover\(targets\);\s*\},/,
    reason:
      'наведение чипа передаёт цели записи во внешнюю подсветку движка setExternalHover (цель + видимые связи и соседи, волна 21)',
  },
  {
    name: 'волна 21: data-атрибуты панорамы, наведения и анимации',
    pattern:
      /'data-timelapse-diary-dense'[\s\S]*?'data-timelapse-diary-content-width'[\s\S]*?'data-timelapse-diary-rendered'[\s\S]*?'data-timelapse-diary-hover'[\s\S]*?'data-timelapse-diary-animating'/,
    reason:
      'атрибуты стенда data-timelapse-diary-dense/content-width/rendered/hover/animating отражают раскладку, окно порций, наведение и влёт (волна 21)',
  },
  {
    name: 'волна 21: fullTitle в сравнении состава полосы',
    pattern: /x\.fullTitle !== y\.fullTitle/,
    reason:
      'пересборка полосы замечает смену полного имени записи (строка 2 всплывашки, волна 21)',
  },
  // Волна 26 (задача 9ad1ea8d): проверка «скриншот гасит hover-слои полосы и
  // предпросмотр» снята вместе с кнопкой и панельной командой скриншота:
  // снимок окна стал глобальной командой `app.screenshot`, сценарий которого
  // живёт в `lib/screenshot.ts`, а решение заказчика (c968a91b) — снимать
  // немодальные слои «как есть», ничего не скрывая.
];

/**
 * Модуль полосы дневниковых записей `screens/timelapse/diary-strip.ts`
 * (волна 19, ревизия волны 21): чип из фасадов и стиля `.chron-chip` без
 * периода и нативного title, маркер Ctrl-предпросмотра, меню целей, колесо —
 * плавная панорама, сброс панорамы (смена периода и старт воспроизведения),
 * запрет обработчиков на воспроизведении, всплывашка `openPopover` с общей
 * задержкой 0,5 с, одно состояние наведения, окно порций и анимация влёта.
 */
const DIARY_MODULE_CHECKS: readonly RequirementCheck[] = [
  {
    name: 'волна 19: чип — иконка календаря фасада svgIcon',
    pattern: /svgIcon\('calendar-month', 12\)/,
    reason: 'иконка чипа записи — svgIcon("calendar-month") фасада lib/ui/icon (волна 19)',
  },
  {
    name: 'волна 19: чип — нейтральный стиль .chron-chip',
    pattern: /uiButton\(\{ role: 'ghost', size: 's', class: 'chron-chip diarystrip-chip' \}\)/,
    reason:
      'чип записи — кнопка словаря uiButton (роль ghost, плотность s: фокусируемая, Enter/Space открывают запись, guard-ui-buttons) с классами .chron-chip.diarystrip-chip без стиля облачка мысли (волна 19; волна 23)',
  },
  {
    name: 'волна 21: в чипе нет периода и нативного title',
    pattern: /^(?![\s\S]*diarystrip-period)(?![\s\S]*\.title\s*=)[\s\S]*$/,
    reason:
      'чип показывает только иконку и имя: периода в чипе нет (отменено положение волны 19), нативного title нет — подсказка всплывашкой (волна 21)',
  },
  {
    name: 'волна 21: чип помечен маркером Ctrl-предпросмотра',
    pattern: /markDiaryRecordPreview\(chip, view\.item\.id, view\.fullTitle, view\.item\.periodText\);/,
    reason:
      'чип несёт data-hp-* маркер записи (kind diary-record, id, полное имя, период) — Ctrl-наведение открывает предпросмотр (волна 21)',
  },
  {
    name: 'волна 19: меню целей — showMenuAt у чипа без HOME',
    pattern: /showMenuAt\(menuX, menuY, menuItems\);/,
    reason:
      'чип с двумя и более целями открывает меню целей (без HOME) у курсора — общий showMenuAt (волна 19, якорь волны 21 — курсор)',
  },
  {
    name: 'волна 19: пункт меню цели — menuAction с именем мысли',
    pattern: /menuAction\(labels\[index\] \?\? target\.id, \(\) => \{/,
    reason: 'пункты меню целей — menuAction с именем мысли (резолв на сервере, откат — id) (волна 19)',
  },
  {
    name: 'волна 21: всплывашка наведения — openPopover по курсору',
    pattern:
      /openPopover\(\{\s*anchor: \{ x: Math\.round\(cursorX\), y: Math\.round\(cursorY\) \},\s*content: \{ title: item\.periodText, body: nameEl \},\s*extraClass: 'diarystrip-tip',/,
    reason:
      'всплывашка наведения — фасад openPopover: строка 1 — период, строка 2 — полное имя, якорь — курсор, класс diarystrip-tip (волна 21)',
  },
  {
    name: 'волна 21: задержка всплывашки 0,5 с — общий createDelayedOpen',
    pattern: /createDelayedOpen<string>\(\(chipId\) => \{/,
    reason:
      'всплывашка и подсветка целей появляются через общую задержку 0,5 с планировщика createDelayedOpen (волна 21)',
  },
  {
    name: 'волна 21: одно состояние на всплывашку и подсветку целей',
    pattern:
      /function applyHover\(next: DiaryStripHoverState\): void \{[\s\S]*?options\.onHighlightChange\?\.\(/,
    reason:
      'всплывашка и внешняя подсветка целей переключаются из одной функции состояния наведения (волна 21)',
  },
  {
    name: 'волна 21: уход с полосы снимает наведение сразу',
    pattern: /applyHover\(diaryStripHoverSync\(hoverState, null, playing, ctrlHeld\)\)/,
    reason: 'уход курсора с чипа/полосы на холст сразу гасит всплывашку и подсветку целей (волна 21)',
  },
  {
    name: 'волна 21: Ctrl на чипе скрывает наведение',
    pattern:
      /event\.key !== 'Control'[\s\S]*?applyHover\(diaryStripHoverSync\(hoverState, hoveredId, playing, true\)\)/,
    reason:
      'удержанный Ctrl на чипе скрывает всплывашку и подсветку (идёт Ctrl-предпросмотр записи), отпущенный — возвращает обычное наведение (волна 21)',
  },
  {
    name: 'волна 21: колесо — плавная панорама с накоплением дельты',
    pattern:
      /diaryStripWheelDeltaPx\(\s*event\.deltaX,\s*event\.deltaY,\s*event\.deltaMode,\s*layout\.viewportWidth,?\s*\);[\s\S]*?diaryStripWheelPan\(pan, maxPan, delta\)/,
    reason:
      'колесо плавно панорамирует ленту по горизонтали с накоплением дельты (как на карте), а не листает ряды (волна 21)',
  },
  {
    name: 'волна 21: колесо гасится только при переполнении',
    pattern: /if \(maxPan <= 0\) return;\s*event\.preventDefault\(\);/,
    reason: 'колесо панорамирует только при переполнении; без переполнения — ничего (волна 19/21)',
  },
  {
    name: 'волна 21: сброс панорамы при смене периода показа',
    pattern: /if \(next\.periodKey !== prevPeriodKey\) \{[\s\S]*?pan = 0;/,
    reason: 'смена периода показа сбрасывает панораму полосы к началу (волна 21)',
  },
  {
    name: 'волна 21: сброс панорамы при старте воспроизведения',
    pattern: /if \(playing && !wasPlaying\) \{\s*\/\/ Старт воспроизведения[\s\S]*?pan = 0;/,
    reason: 'старт воспроизведения сбрасывает панораму полосы к началу (волна 21)',
  },
  {
    name: 'волна 19: на воспроизведении обработчики клика и колеса не действуют',
    pattern: /if \(destroyed \|\| playing \|\| !visible\) return;/,
    reason: 'во время воспроизведения клик и колесо полосы не обрабатываются (волна 19)',
  },
  {
    name: 'волна 19: класс --playing переключается на корне',
    pattern: /root\.classList\.toggle\('diarystrip--playing', playing\);/,
    reason: 'корень полосы получает класс .diarystrip--playing во время воспроизведения (волна 19)',
  },
  {
    name: 'волна 19: две видимые строки полосы',
    pattern: /export \{ DIARY_STRIP_ROWS \};/,
    reason: 'полоса показывает 2 строки чипов (решение заказчика, волна 19; константа раскладки)',
  },
  {
    name: 'волна 21: раскладка полосы — layoutDiaryStrip по ширине окна',
    pattern: /layout = layoutDiaryStrip\(natural, rowsWidth\(\)\);/,
    reason:
      'раскладка полосы считается чистой функцией layoutDiaryStrip по естественным ширинам и ширине окна (волна 21)',
  },
  {
    name: 'волна 21: окно рендера — видимые + запас ~1 экран',
    pattern:
      /const range = diaryStripRenderRange\(layout, pan\);[\s\S]*?renderIndexes = renderedDiaryIndexes\(layout, range\);/,
    reason:
      'в DOM рендерятся только чипы окна панорамы (видимые + запас ~1 экран), порции — renderedDiaryIndexes (волна 21)',
  },
  {
    name: 'волна 21: ResizeObserver пересчитывает раскладку при смене ширины',
    pattern: /new ResizeObserver\(\(\) => \{[\s\S]*?relayout\(\);\s*renderWindow\(\);/,
    reason:
      'смена ширины окна полосы пересчитывает раскладку с нуля и перерисовывает окно (волна 21)',
  },
  {
    name: 'волна 21: анимация влёта — порог и reduced-motion',
    pattern:
      /animateEnter = diaryStripEnterAnimation\(\{[\s\S]*?reducedMotion: prefersReducedMotion\(\),/,
    reason:
      'решение об анимации влёта — чистая функция diaryStripEnterAnimation (порог 250 мс, prefers-reduced-motion, волна 21)',
  },
  {
    name: 'волна 21: класс анимации влёта на корне',
    pattern: /root\.classList\.add\('diarystrip--enter'\);/,
    reason: 'влёт чипов включает класс .diarystrip--enter на корне полосы (волна 21)',
  },
  {
    name: 'волна 21: clearHover гасит всплывашку и подсветку',
    pattern: /function clearHover\(\): void \{/,
    reason: 'clearHover — единая точка снятия наведения (уход, панорама, скриншот, волна 21)',
  },
];

/**
 * CSS полосы дневниковых записей в `styles/screens/timelapse.css`: прозрачный
 * ряд, высота 52 px, окно 52 px `overflow: hidden`, лента с абсолютными
 * рядами и чипами (динамическая ширина, без постоянного max-width 220 px),
 * усечение имени, pointer-events на воспроизведении, влёт чипов (`@keyframes
 * diary-chip-enter`, 200 мс ease-out, prefers-reduced-motion), всплывашка
 * наведения (`pointer-events: none`, перенос имени).
 */
const DIARY_CSS_CHECKS: readonly RequirementCheck[] = [
  {
    name: 'волна 19: ряд полосы прозрачный, без рамок, высота 52 px',
    pattern:
      /\.diarystrip\s*\{(?:(?!border\s*:)[^}])*height:\s*52px;(?:(?!border\s*:)[^}])*background:\s*transparent;(?:(?!border\s*:)[^}])*\}/,
    reason: 'корень .diarystrip — прозрачный ряд без рамок, высота зарезервирована 52 px (волна 19)',
  },
  {
    name: 'волна 19: окно полосы 52 px без горизонтальной прокрутки',
    pattern: /\.diarystrip-window\s*\{[^}]*height:\s*52px;[^}]*overflow:\s*hidden;/,
    reason: 'окно полосы — 52 px и overflow: hidden, горизонтальной прокрутки нет (волна 19)',
  },
  {
    name: 'волна 21: лента рядов — слой с абсолютными рядами',
    pattern:
      /\.diarystrip-rows\s*\{[^}]*position:\s*relative;[^}]*width:\s*100%;[^}]*height:\s*52px;/,
    reason:
      'лента рядов — относительный слой 52 px, сдвигаемый transform панорамы (волна 21)',
  },
  {
    name: 'волна 21: ряд — абсолютный слой высотой 24 px',
    pattern: /\.diarystrip-row\s*\{[^}]*position:\s*absolute;[^}]*height:\s*24px;/,
    reason: 'ряды полосы позиционируются абсолютно (2 ряда, координаты от layout, волна 21)',
  },
  {
    name: 'волна 19: чип — высота 24 px и абсолютная позиция',
    pattern: /\.diarystrip-chip\s*\{[^}]*position:\s*absolute;[^}]*height:\s*24px;/,
    reason: 'чип полосы — 24 px высотой, координаты left/width задаёт раскладка (волна 21)',
  },
  {
    name: 'волна 21: у чипа нет постоянного max-width 220px',
    pattern: /^(?![\s\S]*max-width:\s*220px)[\s\S]*$/,
    reason:
      'постоянного max-width 220 px у чипа нет: плотный кап 220 применяется только в плотном режиме для длинных имён (волна 21)',
  },
  {
    name: 'волна 19: имя чипа усекается многоточием',
    pattern:
      /\.diarystrip-title\s*\{[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap;/,
    reason: 'имя записи в чипе усекается многоточием (полное — во всплывашке) (волна 19/21)',
  },
  {
    name: 'волна 19: pointer-events: none на воспроизведении',
    pattern: /\.diarystrip--playing\s*\{[^}]*pointer-events:\s*none;/,
    reason: 'на воспроизведении корень .diarystrip--playing не принимает указатель (волна 19)',
  },
  {
    name: 'волна 21: влёт чипов — keyframes diary-chip-enter 200ms ease-out',
    pattern:
      /\.diarystrip--enter \.diarystrip-chip\s*\{[^}]*animation:\s*diary-chip-enter 200ms ease-out both;/,
    reason:
      'влёт чипов при смене периода на воспроизведении — анимация 200 мс ease-out (волна 21)',
  },
  {
    name: 'волна 21: keyframes влёта справа-налево',
    pattern:
      /@keyframes diary-chip-enter\s*\{\s*from\s*\{[^}]*opacity:\s*0;[^}]*transform:\s*translateX\(160px\);\s*\}\s*to\s*\{[^}]*opacity:\s*1;[^}]*transform:\s*translateX\(0\);/,
    reason: 'чипы влетают справа-налево (сдвиг 160 px → 0, прозрачность 0 → 1, волна 21)',
  },
  {
    name: 'волна 21: prefers-reduced-motion отключает анимацию влёта',
    pattern:
      /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.diarystrip--enter \.diarystrip-chip\s*\{\s*animation:\s*none;/,
    reason: 'при prefers-reduced-motion влёт чипов отключается (волна 21)',
  },
  {
    name: 'волна 21: всплывашка наведения не ловит курсор',
    pattern: /\.ui-popover\.diarystrip-tip\s*\{[^}]*pointer-events:\s*none;/,
    reason: 'всплывашка .diarystrip-tip не перехватывает курсор (pointer-events: none, волна 21)',
  },
  {
    name: 'волна 21: имя во всплывашке переносится',
    pattern:
      /\.diarystrip-tip-name\s*\{[^}]*white-space:\s*normal;[^}]*overflow-wrap:\s*anywhere;/,
    reason:
      'длинное полное имя во всплывашке переносится по строкам в пределах max-width 420 px (волна 21)',
  },
];

/**
 * Чистая модель полосы дневниковых записей `lib/timelapse/diary-strip-model.ts`:
 * активность записи в периоде, отбрасывание целей-связей, видимость цели,
 * одна запись — один чип, порядок valid_from ↑ / valid_to ↑ / id ↑, план
 * клика без HOME.
 */
const DIARY_MODEL_CHECKS: readonly RequirementCheck[] = [
  {
    name: 'волна 19: запись действует в периоде по diaryActiveInPeriod',
    pattern: /!diaryActiveInPeriodRange\(record, positionMs, nextPeriodMs\)/,
    reason:
      'чип записи появляется по правилу подсветки diaryActiveInPeriod (его диапазонная форма diaryActiveInPeriodRange с одним расчётом границы периода на пересборку, волна 19)',
  },
  {
    name: 'волна 19: цель-связь (legacy) отбрасывается индексом мыслей',
    pattern:
      /const isHome = homeId !== null && targetId === homeId;[\s\S]*?if \(!inIndex && !isHome\) continue;/,
    reason:
      'цели-связи в полосе, меню и переходе не участвуют; HOME — всегда проходящая цель, даже если её нет в индексе отобранного кадра (волна 19)',
  },
  {
    name: 'волна 19: цель участвует только видимая на схеме',
    pattern:
      /const visibleIds = visibleThoughtIdsAt\(index, positionMs, \{ liveSnapshot \}\);[\s\S]*?if \(inIndex && !visibleIds\.has\(targetId\)\) continue;/,
    reason:
      'цель записи участвует, если видима на схеме на момент позиции (множество видимых строится общим правилом thoughtRowVisibleAt — visibleThoughtIdsAt); для отсутствующей в индексе отбора HOME проверка не применяется (волна 19)',
  },
  {
    name: 'волна 19: одна запись — один чип',
    pattern: /const groups = new Map<string, DiaryGroup>\(\);/,
    reason: 'строки-цели одной записи схлопываются в один чип (волна 19)',
  },
  {
    name: 'волна 19: порядок чипов — valid_from ↑, valid_to ↑, id ↑',
    pattern:
      /a\.validFromMs - b\.validFromMs \|\|\s*a\.validToMs - b\.validToMs \|\|\s*compareIds\(a\.id, b\.id\),?/,
    reason: 'порядок чипов — по началу периода по возрастанию, затем конец и id (волна 19)',
  },
  {
    name: 'волна 19: меню целей исключает HOME',
    pattern: /const nonHome = menuRecordTargets\(item\.targets\);/,
    reason:
      'меню целей чипа строится без HOME через общий предикат menuRecordTargets (lib/record-targets.ts); одна цель (включая единственную HOME) — сразу (волна 19)',
  },
];

/**
 * Настройка и отбор в `lib/timelapse/time-strip.ts`: showDiary по умолчанию
 * выключена, старые записи читаются как false, сериализуется boolean;
 * `filterTimelapseHistory` сохраняет дневниковые строки HOME, не добавляя мысль и
 * связи HOME в кадр отбора.
 */
const DIARY_STATE_CHECKS: readonly RequirementCheck[] = [
  {
    name: 'волна 19: showDiary по умолчанию выключена',
    pattern:
      /hideInactive: false,\s*minNameWidthPx: TIMELAPSE_MIN_NAME_WIDTH_DEFAULT,\s*maxNameWidthPx: TIMELAPSE_MAX_NAME_WIDTH_DEFAULT,\s*showDiary: false,/,
    reason: 'по умолчанию «Показывать дневниковые записи» выключена (волна 19)',
  },
  {
    name: 'волна 19: старые записи без showDiary читаются как false',
    pattern: /showDiary: record\.showDiary === true,/,
    reason: 'сохранения без поля showDiary читаются как false — только явное true включает полосу (волна 19)',
  },
  {
    name: 'волна 19: сериализация showDiary — boolean',
    pattern: /showDiary: state\.showDiary === true,/,
    reason: 'showDiary сохраняется в ui_state булевым значением (волна 19)',
  },
  {
    name: 'волна 19: filterTimelapseHistory сохраняет HOME',
    pattern:
      /export function filterTimelapseHistory\(\s*history: TimelapseHistory,\s*selectedIds: ReadonlySet<string> \| null,\s*homeId: string \| null = null,?\s*\): TimelapseHistory \{[\s\S]*?const thoughts = history\.thoughts\.filter\(\(row\) => selectedIds\.has\(row\[0\]\)\);[\s\S]*?const diary = history\.diary\.filter\(\s*\(row\) =>\s*thoughtIds\.has\(row\[1\]\) \|\|\s*linkIds\.has\(row\[1\]\) \|\|\s*\(homeId !== null && row\[1\] === homeId\),?\s*\);/,
    reason:
      'HOME всегда проходит отбор: filterTimelapseHistory сохраняет дневниковые строки HOME, не добавляя мысль и связи HOME в кадр (подсветка облачков HOME не меняется) (волна 19)',
  },
  {
    name: 'волна 24: previewNew по умолчанию включён',
    pattern: /showDiary: false,\s*previewNew: true,/,
    reason: 'по умолчанию «Предварительный показ новых мыслей» включён (волна 24, требование d32c34cd)',
  },
  {
    name: 'волна 24: старые записи без previewNew читаются как включённый показ',
    pattern: /previewNew: record\.previewNew !== false,/,
    reason: 'сохранения без поля previewNew читаются как «включено»; только явное false выключает предпоказ (волна 24, требование d32c34cd)',
  },
  {
    name: 'волна 24: сериализация previewNew — boolean',
    pattern: /previewNew: state\.previewNew !== false,/,
    reason: 'previewNew сохраняется в ui_state булевым значением (волна 24, требование d32c34cd)',
  },
  {
    name: 'волна 22: searchQuery по умолчанию — пустая строка',
    pattern:
      /maxNameWidthPx: TIMELAPSE_MAX_NAME_WIDTH_DEFAULT,\s*showDiary: false,\s*previewNew: true,\s*searchQuery: '',/,
    reason: 'по умолчанию строка поиска таймлапса пустая (волна 22)',
  },
  {
    name: 'волна 22: старые записи без searchQuery читаются как пустая строка',
    pattern: /searchQuery: typeof record\.searchQuery === 'string' \? record\.searchQuery : '',/,
    reason: 'сохранения без поля searchQuery читаются как пустая строка (волна 22)',
  },
  {
    name: 'волна 22: сериализация searchQuery — строка',
    pattern: /searchQuery: state\.searchQuery,/,
    reason: 'searchQuery сохраняется в ui_state строкой (волна 22)',
  },
];

// ---------------------------------------------------------------------------
// Чистые детекторы
// ---------------------------------------------------------------------------

/** Код без комментариев: запреты проверяются по коду, а не по пояснениям. */
function stripCodeComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

/** Нарушения фасадов полосы: ползунок — `uiSlider`, поле даты — `dateField`. */
function facadeViolations(sourceText: string): string[] {
  const code = stripCodeComments(sourceText);
  const violations: string[] = [];
  if (!code.includes('uiSlider(')) {
    violations.push('нет uiSlider — ползунок собирается только фасадом lib/ui/slider');
  }
  if (!code.includes('dateField(')) {
    violations.push('нет dateField — поле точной даты собирается компонентом lib/date-field');
  }
  if (/type\s*:\s*['"]date['"]/.test(code) || /type\s*=\s*['"]date['"]/.test(code)) {
    violations.push(
      'нативное поле type=date в полосе запрещено — поле даты собирается dateField (волна 24, S4)',
    );
  }
  if (
    /type\s*=\s*['"]range['"]/.test(code) ||
    /createElement\(\s*['"]input['"]/.test(code)
  ) {
    violations.push('собственный input/range в модуле полосы запрещён');
  }
  return violations;
}

/** Классы `.timestrip*`, строковые литералы разметки модуля. */
function usedStripClasses(sourceText: string): string[] {
  const set = new Set<string>();
  for (const match of sourceText.matchAll(/['"](timestrip(?:-[a-z]+)*)['"]/g)) {
    const value = match[1];
    if (value !== undefined) set.add(value);
  }
  return [...set].sort();
}

/** Классы `.timestrip*`, объявленные правилами CSS. */
function declaredStripClasses(cssText: string): string[] {
  const set = new Set<string>();
  for (const match of cssText.matchAll(/\.(timestrip(?:-[a-z]+)*)\b/g)) {
    const value = match[1];
    if (value !== undefined) set.add(value);
  }
  return [...set].sort();
}

/**
 * Нарушения состава классов полосы: разметка модуля, CSS и линия
 * `EXPECTED_STRIP_CLASSES` обязаны совпадать. Ветки: пустая линия, класс линии
 * не используется в модуле, класс линии не объявлен в CSS, лишний класс в
 * модуле, лишний класс в CSS.
 */
function stripClassViolations(
  tsText: string,
  cssText: string,
  expected: readonly string[],
): string[] {
  if (expected.length === 0) {
    return ['линия EXPECTED_STRIP_CLASSES пуста — состав классов полосы не проверяется'];
  }
  const used = new Set(usedStripClasses(tsText));
  const declared = new Set(declaredStripClasses(cssText));
  const problems: string[] = [];
  for (const cls of expected) {
    if (!used.has(cls)) problems.push(`time-strip.ts не использует класс ${cls}`);
    if (!declared.has(cls)) problems.push(`styles/screens/timelapse.css не объявляет класс ${cls}`);
  }
  for (const cls of [...used].sort()) {
    if (!expected.includes(cls)) problems.push(`time-strip.ts использует незаявленный класс ${cls}`);
  }
  for (const cls of [...declared].sort()) {
    if (!expected.includes(cls)) problems.push(`styles/screens/timelapse.css объявляет лишний класс ${cls}`);
  }
  return problems;
}

/** Классы `.diarystrip*`, использованные кодом модуля полосы дневниковых записей. */
function usedDiaryClasses(sourceText: string): string[] {
  const code = stripCodeComments(sourceText);
  const set = new Set<string>();
  for (const match of code.matchAll(
    /(?<![a-zA-Z0-9_-])(diarystrip(?:-[a-z0-9]+)*(?:--[a-z0-9]+)?)(?![a-zA-Z0-9_-])/g,
  )) {
    const value = match[1];
    if (value !== undefined) set.add(value);
  }
  return [...set].sort();
}

/** Классы `.diarystrip*`, объявленные правилами CSS (комментарии отброшены). */
function declaredDiaryClasses(cssText: string): string[] {
  const code = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  const set = new Set<string>();
  for (const match of code.matchAll(
    /(?<![a-zA-Z0-9_-])(diarystrip(?:-[a-z0-9]+)*(?:--[a-z0-9]+)?)(?![a-zA-Z0-9_-])/g,
  )) {
    const value = match[1];
    if (value !== undefined) set.add(value);
  }
  return [...set].sort();
}

/**
 * Нарушения состава классов полосы дневниковых записей: разметка модуля,
 * CSS и линия `EXPECTED_DIARY_CLASSES` обязаны совпадать. Ветки: пустая линия,
 * класс линии не используется в модуле, класс линии не объявлен в CSS, лишний
 * класс в модуле, лишний класс в CSS.
 */
function diaryStripClassViolations(
  tsText: string,
  cssText: string,
  expected: readonly string[],
): string[] {
  if (expected.length === 0) {
    return [
      'линия EXPECTED_DIARY_CLASSES пуста — состав классов полосы дневниковых записей не проверяется',
    ];
  }
  const used = new Set(usedDiaryClasses(tsText));
  const declared = new Set(declaredDiaryClasses(cssText));
  const problems: string[] = [];
  for (const cls of expected) {
    if (!used.has(cls)) problems.push(`diary-strip.ts не использует класс ${cls}`);
    if (!declared.has(cls)) {
      problems.push(`styles/screens/timelapse.css не объявляет класс ${cls}`);
    }
  }
  for (const cls of [...used].sort()) {
    if (!expected.includes(cls)) problems.push(`diary-strip.ts использует незаявленный класс ${cls}`);
  }
  for (const cls of [...declared].sort()) {
    if (!expected.includes(cls)) {
      problems.push(`styles/screens/timelapse.css объявляет лишний класс ${cls}`);
    }
  }
  return problems;
}

/** Классы `.timelapse-settings*`, использованные разметкой диалога настроек. */
function usedSettingsClasses(sourceText: string): string[] {
  const code = stripCodeComments(sourceText);
  const set = new Set<string>();
  for (const match of code.matchAll(
    /(?<![a-zA-Z0-9_-])timelapse-settings(?:-[a-z0-9-]+)?(?![a-zA-Z0-9_-])/g,
  )) {
    set.add(match[0]);
  }
  return [...set].sort();
}

/**
 * Нарушения состава классов диалога настроек: разметка `settings-dialog.ts`
 * и линия `EXPECTED_SETTINGS_CLASSES` обязаны совпадать. Ветки: пустая линия,
 * класс линии не используется в диалоге, лишний класс в диалоге.
 */
function settingsClassViolations(sourceText: string, expected: readonly string[]): string[] {
  if (expected.length === 0) {
    return [
      'линия EXPECTED_SETTINGS_CLASSES пуста — состав классов диалога настроек не проверяется',
    ];
  }
  const used = new Set(usedSettingsClasses(sourceText));
  const problems: string[] = [];
  for (const cls of expected) {
    if (!used.has(cls)) problems.push(`settings-dialog.ts не использует класс ${cls}`);
  }
  for (const cls of [...used].sort()) {
    if (!expected.includes(cls)) {
      problems.push(`settings-dialog.ts использует незаявленный класс ${cls}`);
    }
  }
  return problems;
}

/**
 * Нарушения скрытия атрибутом `hidden`: у каждого класса линии
 * `HIDDEN_TOGGLE_CLASSES` есть правило `[hidden]` с `display: none`. Ветки:
 * пустая линия, правила нет, правило без `display: none`.
 */
function hiddenToggleClassViolations(cssText: string, classes: readonly string[]): string[] {
  if (classes.length === 0) {
    return ['линия HIDDEN_TOGGLE_CLASSES пуста — скрываемые атрибутом классы не проверяются'];
  }
  const problems: string[] = [];
  for (const cls of classes) {
    const match = new RegExp(`\\.${escapeRegExp(cls)}\\[hidden\\]\\s*\\{([^}]*)\\}`, 's').exec(
      cssText,
    );
    if (match === null) {
      problems.push(`styles/screens/timelapse.css: нет правила .${cls}[hidden]`);
      continue;
    }
    if (!/display\s*:\s*none/.test(match[1] ?? '')) {
      problems.push(`styles/screens/timelapse.css: .${cls}[hidden] без display: none`);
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
    return ['линия TIMELAPSE_LOCALE_FILES пуста — словари не проверяются'];
  }
  if (keys.length === 0) {
    return ['линия TIMELAPSE_REQUIRED_LOCALE_KEYS пуста — ключи не проверяются'];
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

/**
 * Нарушения отсутствия ключей в словарях: пустые линии файлов/ключей,
 * нечитаемый словарь, лишний (удалённый волной 15) ключ. Ветки разведены по
 * порядку, как у {@link localeKeyViolations}.
 */
function localeKeyAbsentViolations(
  catalogs: ReadonlyMap<string, string>,
  files: readonly string[],
  keys: readonly string[],
): string[] {
  if (files.length === 0) {
    return ['линия TIMELAPSE_LOCALE_FILES пуста — словари не проверяются'];
  }
  if (keys.length === 0) {
    return ['линия TIMELAPSE_ABSENT_LOCALE_KEYS пуста — отсутствие ключей не проверяется'];
  }
  const problems: string[] = [];
  for (const file of files) {
    const text = catalogs.get(file) ?? '';
    if (text === '') {
      problems.push(`словарь ${file} не прочитан`);
      continue;
    }
    for (const key of keys) {
      if (text.includes(`'${key}':`)) problems.push(`locales/${file}: лишний ключ '${key}'`);
    }
  }
  return problems;
}

/**
 * Нарушения точных форм склоняемого индикатора фильтра типов связей
 * (`plurals.timelapseLinkFilterCount`) по словарям: пустая линия ожиданий,
 * нет ожиданий для словаря, словарь не прочитан, нет блока ключа, нет формы
 * категории, форма категории неверна, лишняя форма категории. Ветки разведены
 * фикстурными кейсами самопроверки.
 */
function pluralFormViolations(
  catalogs: ReadonlyMap<string, string>,
  files: readonly string[],
  expectations: readonly PluralFormExpectation[],
): string[] {
  if (expectations.length === 0) {
    return ['линия TIMELAPSE_PLURAL_FORMS пуста — точные формы склонения не проверяются'];
  }
  const expectedByFile = new Map(expectations.map((item) => [item.file, item.forms]));
  const problems: string[] = [];
  for (const file of files) {
    const expected = expectedByFile.get(file);
    if (expected === undefined) {
      problems.push(`в линии TIMELAPSE_PLURAL_FORMS нет ожидаемых форм для словаря ${file}`);
      continue;
    }
    const text = catalogs.get(file) ?? '';
    if (text === '') {
      problems.push(`словарь ${file} не прочитан`);
      continue;
    }
    const block = /'plurals\.timelapseLinkFilterCount'\s*:\s*\{([\s\S]*?)\}/.exec(text);
    if (block === null) {
      problems.push(`locales/${file}: нет блока 'plurals.timelapseLinkFilterCount'`);
      continue;
    }
    const actual = new Map<string, string>();
    for (const form of (block[1] ?? '').matchAll(/(\w+)\s*:\s*'([^']*)'/g)) {
      actual.set(form[1] ?? '', form[2] ?? '');
    }
    for (const [category, expectedForm] of Object.entries(expected)) {
      if (!actual.has(category)) {
        problems.push(
          `locales/${file}: нет формы ${category} для 'plurals.timelapseLinkFilterCount'`,
        );
        continue;
      }
      if (actual.get(category) !== expectedForm) {
        problems.push(
          `locales/${file}: форма ${category} — ожидается «${expectedForm}», в словаре «${actual.get(category) ?? ''}»`,
        );
      }
    }
    for (const category of actual.keys()) {
      if (!(category in expected)) {
        problems.push(
          `locales/${file}: лишняя форма ${category} для 'plurals.timelapseLinkFilterCount'`,
        );
      }
    }
  }
  return problems;
}

/**
 * Нарушения двоеточия подписей настроек (волна 17): пустая линия файлов,
 * нечитаемый словарь, нет ожидаемой подписи, подпись без двоеточия на конце,
 * лишнее двоеточие у другой подписи `timelapse.settings.*`. Ветки разведены
 * фикстурными кейсами самопроверки.
 */
function settingsColonViolations(
  catalogs: ReadonlyMap<string, string>,
  files: readonly string[],
  expectedKey: string,
): string[] {
  if (files.length === 0) {
    return ['линия TIMELAPSE_LOCALE_FILES пуста — двоеточия подписей настроек не проверяются'];
  }
  const problems: string[] = [];
  for (const file of files) {
    const text = catalogs.get(file) ?? '';
    if (text === '') {
      problems.push(`словарь ${file} не прочитан`);
      continue;
    }
    const entries = new Map<string, string>();
    for (const match of text.matchAll(/'((?:timelapse\.settings\.[A-Za-z0-9.]+))'\s*:\s*'([^']*)'/g)) {
      entries.set(match[1] ?? '', match[2] ?? '');
    }
    const expectedValue = entries.get(expectedKey);
    if (expectedValue === undefined) {
      problems.push(`locales/${file}: нет ключа '${expectedKey}'`);
    } else if (!expectedValue.endsWith(':') && !expectedValue.endsWith('：')) {
      problems.push(`locales/${file}: подпись '${expectedKey}' без двоеточия на конце`);
    }
    for (const [key, value] of entries) {
      if (key === expectedKey) continue;
      if (value.endsWith(':') || value.endsWith('：')) {
        problems.push(`locales/${file}: лишнее двоеточие в подписи '${key}'`);
      }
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
  assert.ok(EXPECTED_STRIP_CLASSES.length > 0, 'линия EXPECTED_STRIP_CLASSES пуста');
  assert.ok(EXPECTED_SETTINGS_CLASSES.length > 0, 'линия EXPECTED_SETTINGS_CLASSES пуста');
  assert.ok(HIDDEN_TOGGLE_CLASSES.length > 0, 'линия HIDDEN_TOGGLE_CLASSES пуста');
  assert.ok(
    TIMELAPSE_REQUIREMENT_CONSTANTS.length > 0,
    'линия TIMELAPSE_REQUIREMENT_CONSTANTS пуста',
  );
  assert.ok(TIMELAPSE_LOCALE_FILES.length > 0, 'линия TIMELAPSE_LOCALE_FILES пуста');
  assert.ok(
    TIMELAPSE_REQUIRED_LOCALE_KEYS.length > 0,
    'линия TIMELAPSE_REQUIRED_LOCALE_KEYS пуста',
  );
  assert.ok(
    TIMELAPSE_ABSENT_LOCALE_KEYS.length > 0,
    'линия TIMELAPSE_ABSENT_LOCALE_KEYS пуста',
  );
  assert.ok(TIMELAPSE_PLURAL_FORMS.length > 0, 'линия TIMELAPSE_PLURAL_FORMS пуста');
  assert.ok(SCREEN_WIRING_CHECKS.length > 0, 'линия SCREEN_WIRING_CHECKS пуста');
  assert.ok(SETTINGS_FACADE_CHECKS.length > 0, 'линия SETTINGS_FACADE_CHECKS пуста');
  assert.ok(SETTINGS_CSS_CHECKS.length > 0, 'линия SETTINGS_CSS_CHECKS пуста');
  assert.ok(FILTER_PANEL_CHECKS.length > 0, 'линия FILTER_PANEL_CHECKS пуста');
  assert.ok(SINGLE_ROW_CHECKS.length > 0, 'линия SINGLE_ROW_CHECKS пуста');
  assert.ok(EXPECTED_DIARY_CLASSES.length > 0, 'линия EXPECTED_DIARY_CLASSES пуста');
  assert.ok(DIARY_SCREEN_CHECKS.length > 0, 'линия DIARY_SCREEN_CHECKS пуста');
  assert.ok(DIARY_MODULE_CHECKS.length > 0, 'линия DIARY_MODULE_CHECKS пуста');
  assert.ok(DIARY_CSS_CHECKS.length > 0, 'линия DIARY_CSS_CHECKS пуста');
  assert.ok(DIARY_MODEL_CHECKS.length > 0, 'линия DIARY_MODEL_CHECKS пуста');
  assert.ok(DIARY_STATE_CHECKS.length > 0, 'линия DIARY_STATE_CHECKS пуста');
  assert.ok(SELF_CHECK_CASES.length > 0, 'таблица SELF_CHECK_CASES пуста');
  assert.ok(SELF_CHECK_BASELINE.length > 0, 'линия SELF_CHECK_BASELINE пуста');
  assert.ok(GUARD_POSITIVE_CHECKS.length > 0, 'таблица GUARD_POSITIVE_CHECKS пуста');
  assert.ok(GUARD_POSITIVE_BASELINE.length > 0, 'линия GUARD_POSITIVE_BASELINE пуста');
}

// ---------------------------------------------------------------------------
// Фикстуры и таблица самопроверки
// ---------------------------------------------------------------------------

/** Чистые фикстуры для кейсов детекторов. */
const FIXTURE_TS_CLEAN =
  "const s = uiSlider({}); const d = dateField({});\nconst a = div('timestrip');";
const FIXTURE_CSS_CLEAN = '.timestrip { color: red; }\n.timestrip-slider[hidden] { display: none; }';
const FIXTURE_CHECKS: readonly RequirementCheck[] = [
  { name: 'ключ', pattern: /const KEY = 'ok';/, reason: 'ключ пропал' },
];
const FIXTURE_LOCALE_CLEAN = "'timelapse.strip.slider': 'x',";
const FIXTURE_PLURAL_CLEAN =
  "'plurals.timelapseLinkFilterCount': { one: '%1 тип из %2', other: '%1 типа из %2' },";
const PLURAL_FIXTURE_EXPECTATIONS: readonly PluralFormExpectation[] = [
  { file: 'ru.ts', forms: { one: '%1 тип из %2', other: '%1 типа из %2' } },
];
const FIXTURE_COLON_CLEAN =
  "'timelapse.settings.scale': 'Масштаб',\n'timelapse.settings.linkFilter': 'Показывать типы связей:',";

/**
 * Таблица самопроверки: кейсы «должно краснить» и «должно быть чисто» на
 * каждую ветку каждого детектора, счётчик и линию имён. Один ассерт на кейс;
 * имя кейса — в линии `SELF_CHECK_BASELINE`.
 */
const SELF_CHECK_CASES: ReadonlyArray<{ name: string; run: () => void }> = [
  {
    name: 'facadeViolations: нет uiSlider — красный',
    run: () =>
      assert.deepEqual(facadeViolations('const d = dateField({});'), [
        'нет uiSlider — ползунок собирается только фасадом lib/ui/slider',
      ]),
  },
  {
    name: 'facadeViolations: нет dateField — красный',
    run: () =>
      assert.deepEqual(facadeViolations('const s = uiSlider({});'), [
        'нет dateField — поле точной даты собирается компонентом lib/date-field',
      ]),
  },
  {
    name: 'facadeViolations: нативное type=date в полосе — красный',
    run: () =>
      assert.deepEqual(
        facadeViolations("const s = uiSlider({}); const d = dateField({ type: 'date' });"),
        ['нативное поле type=date в полосе запрещено — поле даты собирается dateField (волна 24, S4)'],
      ),
  },
  {
    name: 'facadeViolations: type=date атрибутом в полосе — красный',
    run: () =>
      assert.deepEqual(
        facadeViolations('const s = uiSlider({}); const d = dateField({}); input.type = "date";'),
        ['нативное поле type=date в полосе запрещено — поле даты собирается dateField (волна 24, S4)'],
      ),
  },
  {
    name: 'facadeViolations: собственный range — красный',
    run: () =>
      assert.deepEqual(
        facadeViolations(
          "const s = uiSlider({}); const d = dateField({}); input.type = 'range';",
        ),
        ['собственный input/range в модуле полосы запрещён'],
      ),
  },
  {
    name: 'facadeViolations: фасады на месте — чисто',
    run: () => assert.deepEqual(facadeViolations(FIXTURE_TS_CLEAN), []),
  },
  {
    name: 'stripClassViolations: пустая линия — красный',
    run: () =>
      assert.deepEqual(stripClassViolations(FIXTURE_TS_CLEAN, FIXTURE_CSS_CLEAN, []), [
        'линия EXPECTED_STRIP_CLASSES пуста — состав классов полосы не проверяется',
      ]),
  },
  {
    name: 'stripClassViolations: класс линии не используется в модуле — красный',
    run: () =>
      assert.deepEqual(
        stripClassViolations("div('timestrip');", '.timestrip {}\n.timestrip-x {}', [
          'timestrip',
          'timestrip-x',
        ]),
        ['time-strip.ts не использует класс timestrip-x'],
      ),
  },
  {
    name: 'stripClassViolations: класс линии не объявлен в CSS — красный',
    run: () =>
      assert.deepEqual(
        stripClassViolations("div('timestrip'); div('timestrip-x');", '.timestrip {}', [
          'timestrip',
          'timestrip-x',
        ]),
        ['styles/screens/timelapse.css не объявляет класс timestrip-x'],
      ),
  },
  {
    name: 'stripClassViolations: лишний класс в модуле — красный',
    run: () =>
      assert.deepEqual(
        stripClassViolations("div('timestrip'); div('timestrip-y');", '.timestrip {}', ['timestrip']),
        ['time-strip.ts использует незаявленный класс timestrip-y'],
      ),
  },
  {
    name: 'stripClassViolations: лишний класс в CSS — красный',
    run: () =>
      assert.deepEqual(
        stripClassViolations("div('timestrip');", '.timestrip {}\n.timestrip-z {}', ['timestrip']),
        ['styles/screens/timelapse.css объявляет лишний класс timestrip-z'],
      ),
  },
  {
    name: 'stripClassViolations: классы согласованы — чисто',
    run: () =>
      assert.deepEqual(
        stripClassViolations("div('timestrip');", '.timestrip { color: red; }', ['timestrip']),
        [],
      ),
  },
  {
    name: 'hiddenToggleClassViolations: пустая линия — красный',
    run: () =>
      assert.deepEqual(hiddenToggleClassViolations(FIXTURE_CSS_CLEAN, []), [
        'линия HIDDEN_TOGGLE_CLASSES пуста — скрываемые атрибутом классы не проверяются',
      ]),
  },
  {
    name: 'hiddenToggleClassViolations: правила нет — красный',
    run: () =>
      assert.deepEqual(hiddenToggleClassViolations('.timestrip {}', ['timestrip-skip']), [
        'styles/screens/timelapse.css: нет правила .timestrip-skip[hidden]',
      ]),
  },
  {
    name: 'hiddenToggleClassViolations: правило без display none — красный',
    run: () =>
      assert.deepEqual(
        hiddenToggleClassViolations('.timestrip-skip[hidden] { visibility: hidden; }', [
          'timestrip-skip',
        ]),
        ['styles/screens/timelapse.css: .timestrip-skip[hidden] без display: none'],
      ),
  },
  {
    name: 'hiddenToggleClassViolations: правила согласованы — чисто',
    run: () =>
      assert.deepEqual(
        hiddenToggleClassViolations('.timestrip-skip[hidden] { display: none; }', [
          'timestrip-skip',
        ]),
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
      assert.deepEqual(
        requirementCheckViolations("const KEY = 'ok';", FIXTURE_CHECKS, 'LINE'),
        [],
      ),
  },
  {
    name: 'localeKeyViolations: пустая линия файлов — красный',
    run: () =>
      assert.deepEqual(localeKeyViolations(new Map(), [], ['k']), [
        'линия TIMELAPSE_LOCALE_FILES пуста — словари не проверяются',
      ]),
  },
  {
    name: 'localeKeyViolations: пустая линия ключей — красный',
    run: () =>
      assert.deepEqual(
        localeKeyViolations(new Map([['ru.ts', FIXTURE_LOCALE_CLEAN]]), ['ru.ts'], []),
        ['линия TIMELAPSE_REQUIRED_LOCALE_KEYS пуста — ключи не проверяются'],
      ),
  },
  {
    name: 'localeKeyViolations: словарь не прочитан — красный',
    run: () =>
      assert.deepEqual(localeKeyViolations(new Map(), ['ru.ts'], ['timelapse.strip.slider']), [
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
          ['timelapse.strip.slider'],
        ),
        ["locales/en.ts: нет ключа 'timelapse.strip.slider'"],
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
          ['timelapse.strip.slider'],
        ),
        [],
      ),
  },
  {
    name: 'localeKeyAbsentViolations: пустая линия файлов — красный',
    run: () =>
      assert.deepEqual(localeKeyAbsentViolations(new Map(), [], ['k']), [
        'линия TIMELAPSE_LOCALE_FILES пуста — словари не проверяются',
      ]),
  },
  {
    name: 'localeKeyAbsentViolations: пустая линия ключей — красный',
    run: () =>
      assert.deepEqual(
        localeKeyAbsentViolations(new Map([['ru.ts', FIXTURE_LOCALE_CLEAN]]), ['ru.ts'], []),
        ['линия TIMELAPSE_ABSENT_LOCALE_KEYS пуста — отсутствие ключей не проверяется'],
      ),
  },
  {
    name: 'localeKeyAbsentViolations: словарь не прочитан — красный',
    run: () =>
      assert.deepEqual(
        localeKeyAbsentViolations(new Map(), ['ru.ts'], ['timelapse.settings.periodHint']),
        ['словарь ru.ts не прочитан'],
      ),
  },
  {
    name: 'localeKeyAbsentViolations: лишний ключ есть — красный',
    run: () =>
      assert.deepEqual(
        localeKeyAbsentViolations(
          new Map([['ru.ts', "'timelapse.settings.periodHint': 'x',"]]),
          ['ru.ts'],
          ['timelapse.settings.periodHint'],
        ),
        ["locales/ru.ts: лишний ключ 'timelapse.settings.periodHint'"],
      ),
  },
  {
    name: 'localeKeyAbsentViolations: ключей нет — чисто',
    run: () =>
      assert.deepEqual(
        localeKeyAbsentViolations(
          new Map([
            ['ru.ts', FIXTURE_LOCALE_CLEAN],
            ['en.ts', FIXTURE_LOCALE_CLEAN],
          ]),
          ['ru.ts', 'en.ts'],
          ['timelapse.settings.periodHint'],
        ),
        [],
      ),
  },
  {
    name: 'pluralFormViolations: пустая линия ожиданий — красный',
    run: () =>
      assert.deepEqual(
        pluralFormViolations(
          new Map([['ru.ts', FIXTURE_PLURAL_CLEAN]]),
          ['ru.ts'],
          [],
        ),
        ['линия TIMELAPSE_PLURAL_FORMS пуста — точные формы склонения не проверяются'],
      ),
  },
  {
    name: 'pluralFormViolations: нет ожиданий для словаря — красный',
    run: () =>
      assert.deepEqual(
        pluralFormViolations(
          new Map([
            ['ru.ts', FIXTURE_PLURAL_CLEAN],
            ['en.ts', FIXTURE_PLURAL_CLEAN],
          ]),
          ['ru.ts', 'en.ts'],
          PLURAL_FIXTURE_EXPECTATIONS,
        ),
        ['в линии TIMELAPSE_PLURAL_FORMS нет ожидаемых форм для словаря en.ts'],
      ),
  },
  {
    name: 'pluralFormViolations: словарь не прочитан — красный',
    run: () =>
      assert.deepEqual(
        pluralFormViolations(new Map(), ['ru.ts'], PLURAL_FIXTURE_EXPECTATIONS),
        ['словарь ru.ts не прочитан'],
      ),
  },
  {
    name: 'pluralFormViolations: нет блока ключа — красный',
    run: () =>
      assert.deepEqual(
        pluralFormViolations(
          new Map([['ru.ts', FIXTURE_LOCALE_CLEAN]]),
          ['ru.ts'],
          PLURAL_FIXTURE_EXPECTATIONS,
        ),
        ["locales/ru.ts: нет блока 'plurals.timelapseLinkFilterCount'"],
      ),
  },
  {
    name: 'pluralFormViolations: нет формы категории — красный',
    run: () =>
      assert.deepEqual(
        pluralFormViolations(
          new Map([
            [
              'ru.ts',
              "'plurals.timelapseLinkFilterCount': { one: '%1 тип из %2' },",
            ],
          ]),
          ['ru.ts'],
          PLURAL_FIXTURE_EXPECTATIONS,
        ),
        ["locales/ru.ts: нет формы other для 'plurals.timelapseLinkFilterCount'"],
      ),
  },
  {
    name: 'pluralFormViolations: форма категории неверна — красный',
    run: () =>
      assert.deepEqual(
        pluralFormViolations(
          new Map([
            [
              'ru.ts',
              "'plurals.timelapseLinkFilterCount': { one: 'неверно', other: '%1 типа из %2' },",
            ],
          ]),
          ['ru.ts'],
          PLURAL_FIXTURE_EXPECTATIONS,
        ),
        ['locales/ru.ts: форма one — ожидается «%1 тип из %2», в словаре «неверно»'],
      ),
  },
  {
    name: 'pluralFormViolations: лишняя форма категории — красный',
    run: () =>
      assert.deepEqual(
        pluralFormViolations(
          new Map([
            [
              'ru.ts',
              "'plurals.timelapseLinkFilterCount': { one: '%1 тип из %2', other: '%1 типа из %2', many: 'лишняя' },",
            ],
          ]),
          ['ru.ts'],
          PLURAL_FIXTURE_EXPECTATIONS,
        ),
        ["locales/ru.ts: лишняя форма many для 'plurals.timelapseLinkFilterCount'"],
      ),
  },
  {
    name: 'pluralFormViolations: формы совпадают — чисто',
    run: () =>
      assert.deepEqual(
        pluralFormViolations(
          new Map([['ru.ts', FIXTURE_PLURAL_CLEAN]]),
          ['ru.ts'],
          PLURAL_FIXTURE_EXPECTATIONS,
        ),
        [],
      ),
  },
  {
    name: 'settingsColonViolations: пустая линия файлов — красный',
    run: () =>
      assert.deepEqual(
        settingsColonViolations(new Map(), [], SETTINGS_LABEL_COLON_KEY),
        ['линия TIMELAPSE_LOCALE_FILES пуста — двоеточия подписей настроек не проверяются'],
      ),
  },
  {
    name: 'settingsColonViolations: словарь не прочитан — красный',
    run: () =>
      assert.deepEqual(settingsColonViolations(new Map(), ['ru.ts'], SETTINGS_LABEL_COLON_KEY), [
        'словарь ru.ts не прочитан',
      ]),
  },
  {
    name: 'settingsColonViolations: нет подписи фильтра — красный',
    run: () =>
      assert.deepEqual(
        settingsColonViolations(
          new Map([['ru.ts', FIXTURE_LOCALE_CLEAN]]),
          ['ru.ts'],
          SETTINGS_LABEL_COLON_KEY,
        ),
        ["locales/ru.ts: нет ключа 'timelapse.settings.linkFilter'"],
      ),
  },
  {
    name: 'settingsColonViolations: подпись фильтра без двоеточия — красный',
    run: () =>
      assert.deepEqual(
        settingsColonViolations(
          new Map([
            ['ru.ts', "'timelapse.settings.scale': 'Масштаб',\n'timelapse.settings.linkFilter': 'Показывать типы связей',"],
          ]),
          ['ru.ts'],
          SETTINGS_LABEL_COLON_KEY,
        ),
        ["locales/ru.ts: подпись 'timelapse.settings.linkFilter' без двоеточия на конце"],
      ),
  },
  {
    name: 'settingsColonViolations: лишнее двоеточие у другой подписи — красный',
    run: () =>
      assert.deepEqual(
        settingsColonViolations(
          new Map([
            ['ru.ts', `${FIXTURE_COLON_CLEAN}\n'timelapse.settings.quality': 'Качество:',`],
          ]),
          ['ru.ts'],
          SETTINGS_LABEL_COLON_KEY,
        ),
        ["locales/ru.ts: лишнее двоеточие в подписи 'timelapse.settings.quality'"],
      ),
  },
  {
    name: 'settingsColonViolations: двоеточие только у фильтра — чисто',
    run: () =>
      assert.deepEqual(
        settingsColonViolations(
          new Map([['ru.ts', FIXTURE_COLON_CLEAN]]),
          ['ru.ts'],
          SETTINGS_LABEL_COLON_KEY,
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
  {
    name: 'волна 15: проверки диалога настроек не сняты',
    run: () =>
      assert.deepEqual(
        SETTINGS_FACADE_CHECKS.map((check) => check.name).filter((name) =>
          name.startsWith('волна 15:'),
        ),
        [
          'волна 15: индикатор фильтра — склоняемое «n типов из N»',
          'волна 15: крестик сброса фильтра — штатная кнопка-иконка',
          'волна 15: кнопка «Выбрать» открывает общий пикер',
          'волна 15: состав и порядок группы «Масштаб и ограничения»',
          'волна 15: состав и порядок группы «Параметры воспроизведения»',
          'волна 15: порядок групп в диалоге',
          'волна 15: роль размера диалога m',
          'волна 15: пояснений нет',
          'волна 15: переключателя «вся история / ограничить периодом» нет',
          'волна 15: обе границы «без ограничений» дают period: null',
        ],
      ),
  },
  {
    name: 'волна 17: проверки диалога настроек не сняты',
    run: () =>
      assert.deepEqual(
        SETTINGS_FACADE_CHECKS.map((check) => check.name).filter((name) =>
          name.startsWith('волна 17:'),
        ),
        [
          'волна 17: поля дат — fieldInput type=date в wrapClearable',
          'волна 17: очистка поля даты сбрасывает границу в «Без ограничений»',
          'волна 17: «Указанная дата» по умолчанию — сегодня, поле доступно',
          'волна 17: три группы — «Масштаб и ограничения», «Параметры схемы», «Параметры воспроизведения»',
          'волна 17: состав группы «Параметры схемы» — min/max ширины имени',
          'волна 17: поля px — границы 8–112 и 48–400',
          'волна 17: единица px — штатная подпись после поля',
          'волна 17: «Применить» передаёт min/max ширины имени',
          'волна 17: оба segmentedControl размера s',
          'волна 17: значение фильтра и крестик — одна группа, «Выбрать» правее',
          'волна 17: ширина диалога — именованный модификатор dialog-timelapse-settings',
        ],
      ),
  },
  {
    name: 'волна 15: проверки CSS диалога настроек не сняты',
    run: () =>
      assert.deepEqual(
        SETTINGS_CSS_CHECKS.map((check) => check.name),
        [
          'класс пояснений убран',
          'содержимое группы с отступом от края заголовка',
          'между группами вертикальный отступ',
          'волна 17: поле даты — ширина 132 px как у поля даты полосы',
          'волна 17: крестик очистки скрыт у недоступного поля даты',
          'волна 17: строки «Начало»/«Окончание» — отступ вложенности на шаг',
          'волна 17: поле скорости под 5 символов (60–64 px)',
          'волна 17: значение фильтра и крестик — одной неразрывной группой',
          'волна 17: блок фильтра не переносится, «Выбрать» правее значения',
          'волна 17: ширина диалога — модификатор по образцу dialog-stats',
          'волна 17: ширина диалога — токен 680 px (подобрано стендом)',
        ],
      ),
  },
  {
    name: 'волна 15: запрещённые ключи словарей не сняты',
    run: () =>
      assert.deepEqual(TIMELAPSE_ABSENT_LOCALE_KEYS, [
        'timelapse.settings.periodHint',
        'timelapse.settings.linkFilterHint',
        'timelapse.settings.periodAll',
        'timelapse.settings.periodCustom',
      ]),
  },
  {
    name: 'settingsClassViolations: пустая линия — красный',
    run: () =>
      assert.deepEqual(settingsClassViolations("div('timelapse-settings');", []), [
        'линия EXPECTED_SETTINGS_CLASSES пуста — состав классов диалога настроек не проверяется',
      ]),
  },
  {
    name: 'settingsClassViolations: класс линии не используется в диалоге — красный',
    run: () =>
      assert.deepEqual(
        settingsClassViolations("div('timelapse-settings');", [
          'timelapse-settings',
          'timelapse-settings-x',
        ]),
        ['settings-dialog.ts не использует класс timelapse-settings-x'],
      ),
  },
  {
    name: 'settingsClassViolations: лишний класс в диалоге — красный',
    run: () =>
      assert.deepEqual(
        settingsClassViolations(
          "div('timelapse-settings'); div('timelapse-settings-y');",
          ['timelapse-settings'],
        ),
        ['settings-dialog.ts использует незаявленный класс timelapse-settings-y'],
      ),
  },
  {
    name: 'settingsClassViolations: классы согласованы — чисто',
    run: () =>
      assert.deepEqual(
        settingsClassViolations(
          "div('timelapse-settings-row timelapse-settings-row--wrap');",
          ['timelapse-settings-row', 'timelapse-settings-row--wrap'],
        ),
        [],
      ),
  },
  {
    name: 'волна 16: перечень классов диалога настроек не снят',
    run: () =>
      assert.deepEqual(EXPECTED_SETTINGS_CLASSES, [
        'timelapse-settings',
        'timelapse-settings-group',
        'timelapse-settings-group-body',
        'timelapse-settings-hide-inactive',
        'timelapse-settings-label',
        'timelapse-settings-link-filter',
        'timelapse-settings-link-filter-reset',
        'timelapse-settings-link-filter-select',
        'timelapse-settings-link-filter-summary',
        'timelapse-settings-link-filter-value',
        'timelapse-settings-max-name-width-input',
        'timelapse-settings-min-name-width-input',
        'timelapse-settings-period-bounds',
        'timelapse-settings-period-date',
        'timelapse-settings-period-date-input',
        'timelapse-settings-period-from',
        'timelapse-settings-period-group',
        'timelapse-settings-period-mode',
        'timelapse-settings-period-to',
        'timelapse-settings-preview-new',
        'timelapse-settings-px-input',
        'timelapse-settings-px-unit',
        'timelapse-settings-quality',
        'timelapse-settings-row',
        'timelapse-settings-row--wrap',
        'timelapse-settings-scale',
        'timelapse-settings-show-diary',
        'timelapse-settings-speed-input',
        'timelapse-settings-speed-unit',
      ]),
  },
  {
    name: 'diaryStripClassViolations: пустая линия — красный',
    run: () =>
      assert.deepEqual(diaryStripClassViolations("div('diarystrip');", '.diarystrip {}', []), [
        'линия EXPECTED_DIARY_CLASSES пуста — состав классов полосы дневниковых записей не проверяется',
      ]),
  },
  {
    name: 'diaryStripClassViolations: класс линии не используется в модуле — красный',
    run: () =>
      assert.deepEqual(
        diaryStripClassViolations("div('diarystrip');", '.diarystrip {}\n.diarystrip-x {}', [
          'diarystrip',
          'diarystrip-x',
        ]),
        ['diary-strip.ts не использует класс diarystrip-x'],
      ),
  },
  {
    name: 'diaryStripClassViolations: класс линии не объявлен в CSS — красный',
    run: () =>
      assert.deepEqual(
        diaryStripClassViolations("div('diarystrip'); div('diarystrip-x');", '.diarystrip {}', [
          'diarystrip',
          'diarystrip-x',
        ]),
        ['styles/screens/timelapse.css не объявляет класс diarystrip-x'],
      ),
  },
  {
    name: 'diaryStripClassViolations: лишний класс в модуле — красный',
    run: () =>
      assert.deepEqual(
        diaryStripClassViolations("div('diarystrip'); div('diarystrip-y');", '.diarystrip {}', [
          'diarystrip',
        ]),
        ['diary-strip.ts использует незаявленный класс diarystrip-y'],
      ),
  },
  {
    name: 'diaryStripClassViolations: лишний класс в CSS — красный',
    run: () =>
      assert.deepEqual(
        diaryStripClassViolations("div('diarystrip');", '.diarystrip {}\n.diarystrip-z {}', [
          'diarystrip',
        ]),
        ['styles/screens/timelapse.css объявляет лишний класс diarystrip-z'],
      ),
  },
  {
    name: 'diaryStripClassViolations: классы согласованы — чисто',
    run: () =>
      assert.deepEqual(
        diaryStripClassViolations(
          "div('diarystrip'); root.classList.toggle('diarystrip--playing', playing);",
          '.diarystrip { color: red; }\n.diarystrip--playing { pointer-events: none; }',
          ['diarystrip', 'diarystrip--playing'],
        ),
        [],
      ),
  },
  {
    name: 'волна 21: чип без периода — проверка краснеет при возврате периода',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          "const badge = span('', 'diarystrip-period');",
          DIARY_MODULE_CHECKS.filter(
            (check) => check.name === 'волна 21: в чипе нет периода и нативного title',
          ),
          'DIARY_MODULE_CHECKS',
        ).length,
        1,
      ),
  },
  {
    name: 'волна 21: кап 220 — проверка краснеет при возврате max-width 220px',
    run: () =>
      assert.deepEqual(
        requirementCheckViolations(
          '.diarystrip-chip { max-width: 220px; }',
          DIARY_CSS_CHECKS.filter(
            (check) => check.name === 'волна 21: у чипа нет постоянного max-width 220px',
          ),
          'DIARY_CSS_CHECKS',
        ).length,
        1,
      ),
  },
  {
    name: 'волна 19: перечень классов полосы дневниковых записей не снят',
    run: () =>
      assert.deepEqual(EXPECTED_DIARY_CLASSES, [
        'diarystrip',
        'diarystrip--enter',
        'diarystrip--playing',
        'diarystrip-chip',
        'diarystrip-row',
        'diarystrip-rows',
        'diarystrip-tip',
        'diarystrip-tip-name',
        'diarystrip-title',
        'diarystrip-window',
      ]),
  },
  {
    name: 'волна 19: проверки экрана полосы дневниковых записей не сняты',
    run: () =>
      assert.deepEqual(
        DIARY_SCREEN_CHECKS.map((check) => check.name),
        [
          'волна 19: модуль полосы дневниковых записей создаётся экраном',
          'волна 19: компоновка A — ряд между холстом и полосой времени',
          'волна 19: подписи записей — отдельный запрос ETag-кэша',
          'волна 19: клик по чипу — переход к записи в редакторе',
          'волна 19: HOME сохраняется отбором истории',
          'волна 19: порог обновления полосы на воспроизведении — 100 мс',
          'волна 19: data-атрибуты стенда полосы дневниковых записей',
          'волна 19: showDiary сохраняется в состоянии экрана',
          'волна 21: подсветка целей чипа — внешняя подсветка движка',
          'волна 21: data-атрибуты панорамы, наведения и анимации',
          'волна 21: fullTitle в сравнении состава полосы',
        ],
      ),
  },
  {
    name: 'волна 19: проверки модуля полосы дневниковых записей не сняты',
    run: () =>
      assert.deepEqual(
        DIARY_MODULE_CHECKS.map((check) => check.name),
        [
          'волна 19: чип — иконка календаря фасада svgIcon',
          'волна 19: чип — нейтральный стиль .chron-chip',
          'волна 21: в чипе нет периода и нативного title',
          'волна 21: чип помечен маркером Ctrl-предпросмотра',
          'волна 19: меню целей — showMenuAt у чипа без HOME',
          'волна 19: пункт меню цели — menuAction с именем мысли',
          'волна 21: всплывашка наведения — openPopover по курсору',
          'волна 21: задержка всплывашки 0,5 с — общий createDelayedOpen',
          'волна 21: одно состояние на всплывашку и подсветку целей',
          'волна 21: уход с полосы снимает наведение сразу',
          'волна 21: Ctrl на чипе скрывает наведение',
          'волна 21: колесо — плавная панорама с накоплением дельты',
          'волна 21: колесо гасится только при переполнении',
          'волна 21: сброс панорамы при смене периода показа',
          'волна 21: сброс панорамы при старте воспроизведения',
          'волна 19: на воспроизведении обработчики клика и колеса не действуют',
          'волна 19: класс --playing переключается на корне',
          'волна 19: две видимые строки полосы',
          'волна 21: раскладка полосы — layoutDiaryStrip по ширине окна',
          'волна 21: окно рендера — видимые + запас ~1 экран',
          'волна 21: ResizeObserver пересчитывает раскладку при смене ширины',
          'волна 21: анимация влёта — порог и reduced-motion',
          'волна 21: класс анимации влёта на корне',
          'волна 21: clearHover гасит всплывашку и подсветку',
        ],
      ),
  },
  {
    name: 'волна 19: проверки CSS полосы дневниковых записей не сняты',
    run: () =>
      assert.deepEqual(
        DIARY_CSS_CHECKS.map((check) => check.name),
        [
          'волна 19: ряд полосы прозрачный, без рамок, высота 52 px',
          'волна 19: окно полосы 52 px без горизонтальной прокрутки',
          'волна 21: лента рядов — слой с абсолютными рядами',
          'волна 21: ряд — абсолютный слой высотой 24 px',
          'волна 19: чип — высота 24 px и абсолютная позиция',
          'волна 21: у чипа нет постоянного max-width 220px',
          'волна 19: имя чипа усекается многоточием',
          'волна 19: pointer-events: none на воспроизведении',
          'волна 21: влёт чипов — keyframes diary-chip-enter 200ms ease-out',
          'волна 21: keyframes влёта справа-налево',
          'волна 21: prefers-reduced-motion отключает анимацию влёта',
          'волна 21: всплывашка наведения не ловит курсор',
          'волна 21: имя во всплывашке переносится',
        ],
      ),
  },
  {
    name: 'волна 19: проверки модели полосы дневниковых записей не сняты',
    run: () =>
      assert.deepEqual(
        DIARY_MODEL_CHECKS.map((check) => check.name),
        [
          'волна 19: запись действует в периоде по diaryActiveInPeriod',
          'волна 19: цель-связь (legacy) отбрасывается индексом мыслей',
          'волна 19: цель участвует только видимая на схеме',
          'волна 19: одна запись — один чип',
          'волна 19: порядок чипов — valid_from ↑, valid_to ↑, id ↑',
          'волна 19: меню целей исключает HOME',
        ],
      ),
  },
  {
    name: 'волна 19: проверки состояния showDiary не сняты',
    run: () =>
      assert.deepEqual(
        DIARY_STATE_CHECKS.map((check) => check.name),
        [
          'волна 19: showDiary по умолчанию выключена',
          'волна 19: старые записи без showDiary читаются как false',
          'волна 19: сериализация showDiary — boolean',
          'волна 19: filterTimelapseHistory сохраняет HOME',
          'волна 24: previewNew по умолчанию включён',
          'волна 24: старые записи без previewNew читаются как включённый показ',
          'волна 24: сериализация previewNew — boolean',
          'волна 22: searchQuery по умолчанию — пустая строка',
          'волна 22: старые записи без searchQuery читаются как пустая строка',
          'волна 22: сериализация searchQuery — строка',
        ],
      ),
  },
  {
    name: 'волна 19: проверки диалога настроек не сняты',
    run: () =>
      assert.deepEqual(
        SETTINGS_FACADE_CHECKS.map((check) => check.name).filter((name) =>
          name.startsWith('волна 19:'),
        ),
        [
          'волна 19: опция «Показывать дневниковые записи» — штатный checkboxRow после «Скрывать неактуальные мысли»',
          'волна 19: «Применить» передаёт showDiary',
        ],
      ),
  },
  {
    name: 'волна 22: перечень проверок строки поиска не снят',
    run: () =>
      assert.deepEqual(
        SCREEN_WIRING_CHECKS.map((check) => check.name).filter((name) =>
          name.startsWith('волна 22:'),
        ),
        [
          'волна 22: Ctrl+Shift+F — фокус и переоткрытие подсказок',
          'волна 22: свободный ввод — общий helper и замена текста',
          'волна 22: выбор мысли не подменяет текст запроса',
          'волна 22: выбор мысли снимает фокус и подсвечивает последнее выбранное',
          'волна 22: Esc при закрытых подсказках снимает фокус, текст сохраняется',
          'волна 22: запрос сохраняется в timelapse_state',
          'волна 22: запрос восстанавливается из timelapse_state',
        ],
      ),
  },
  {
    name: 'волна 22: Ctrl+Shift+F — проверка краснеет без фокуса и подсказок',
    run: () =>
      assert.equal(
        requirementCheckViolations(
          'function focusSearch(): boolean { return true; }',
          SCREEN_WIRING_CHECKS.filter(
            (check) => check.name === 'волна 22: Ctrl+Shift+F — фокус и переоткрытие подсказок',
          ),
          'SCREEN_WIRING_CHECKS',
        ).length,
        1,
      ),
  },
  {
    name: 'волна 22: свободный ввод — проверка краснеет без writeFreeInput',
    run: () =>
      assert.equal(
        requirementCheckViolations(
          'function typeIntoSearch(text: string): boolean { searchInput.value = text; searchInput.focus(); return true; }',
          SCREEN_WIRING_CHECKS.filter(
            (check) => check.name === 'волна 22: свободный ввод — общий helper и замена текста',
          ),
          'SCREEN_WIRING_CHECKS',
        ).length,
        1,
      ),
  },
  {
    name: 'волна 22: выбор мысли — проверка краснеет при возврате подмены текста',
    run: () =>
      assert.equal(
        requirementCheckViolations(
          'const row = { onPick: (entry) => { searchInput.value = entry.label; } };',
          SCREEN_WIRING_CHECKS.filter(
            (check) => check.name === 'волна 22: выбор мысли не подменяет текст запроса',
          ),
          'SCREEN_WIRING_CHECKS',
        ).length,
        1,
      ),
  },
  {
    name: 'волна 22: выбор мысли — проверка краснеет без снятия фокуса и подсветки',
    run: () =>
      assert.equal(
        requirementCheckViolations(
          'const suggest = wireSuggest(searchInput, { onPick: (entry) => { handleSearchPick(entry.value); } });',
          SCREEN_WIRING_CHECKS.filter(
            (check) =>
              check.name ===
              'волна 22: выбор мысли снимает фокус и подсвечивает последнее выбранное',
          ),
          'SCREEN_WIRING_CHECKS',
        ).length,
        1,
      ),
  },
  {
    name: 'волна 22: Esc — проверка краснеет без снятия фокуса',
    run: () =>
      assert.equal(
        requirementCheckViolations(
          "defineKeyContext({ id: 'x', bindings: [binding('search.escape', () => true)] });",
          SCREEN_WIRING_CHECKS.filter(
            (check) =>
              check.name ===
              'волна 22: Esc при закрытых подсказках снимает фокус, текст сохраняется',
          ),
          'SCREEN_WIRING_CHECKS',
        ).length,
        1,
      ),
  },
  {
    name: 'волна 22: сохранение — проверка краснеет без записи searchQuery',
    run: () =>
      assert.equal(
        requirementCheckViolations(
          'saved.searchQuery = searchInput.value;',
          SCREEN_WIRING_CHECKS.filter(
            (check) => check.name === 'волна 22: запрос сохраняется в timelapse_state',
          ),
          'SCREEN_WIRING_CHECKS',
        ).length,
        1,
      ),
  },
  {
    name: 'волна 22: восстановление — проверка краснеет без searchQuery из состояния',
    run: () =>
      assert.equal(
        requirementCheckViolations(
          'searchInput.value = "";',
          SCREEN_WIRING_CHECKS.filter(
            (check) => check.name === 'волна 22: запрос восстанавливается из timelapse_state',
          ),
          'SCREEN_WIRING_CHECKS',
        ).length,
        1,
      ),
  },
  {
    name: 'волна 23: перечень проверок команд вида не снят',
    run: () =>
      assert.deepEqual(
        SCREEN_WIRING_CHECKS.map((check) => check.name).filter((name) =>
          name.startsWith('волна 23:'),
        ),
        [
          'волна 23: тоггл «Скрывать неактуальные» — инверсия путём applySettings',
          'волна 23: тоггл «Показывать дневниковые записи» — инверсия путём applySettings',
          'волна 23: перемотка к границе — рукоятка полосы jumpToEdge',
        ],
      ),
  },
  {
    name: 'волна 24: перечень проверок экрана не снят',
    run: () =>
      assert.deepEqual(
        SCREEN_WIRING_CHECKS.map((check) => check.name).filter((name) =>
          name.startsWith('волна 24:'),
        ),
        [
          'волна 24: каркас панели отбора — overlay на stage',
          'волна 24: единый fp-host оборачивает холст, ленту и хост полосы',
          'волна 24: панель отбора — дочерний узел stage',
          'волна 24: скрытость панели отбора — по fp-hidden у stage',
          'волна 24: previewNew входит в setData движка',
          'волна 24: previewNew применяется и сохраняется экраном',
        ],
      ),
  },
  {
    name: 'волна 23: тоггл «Скрывать неактуальные» — проверка краснеет без инверсии hideInactive',
    run: () =>
      assert.equal(
        requirementCheckViolations(
          'function toggleHideInactive(): boolean {\n  saved.hideInactive = !saved.hideInactive;\n  persistState();\n  return true;\n}',
          SCREEN_WIRING_CHECKS.filter(
            (check) =>
              check.name ===
              'волна 23: тоггл «Скрывать неактуальные» — инверсия путём applySettings',
          ),
          'SCREEN_WIRING_CHECKS',
        ).length,
        1,
      ),
  },
  {
    name: 'волна 23: тоггл «Показывать дневниковые записи» — проверка краснеет без инверсии showDiary',
    run: () =>
      assert.equal(
        requirementCheckViolations(
          'function toggleShowDiary(): boolean {\n  saved.showDiary = !saved.showDiary;\n  persistState();\n  return true;\n}',
          SCREEN_WIRING_CHECKS.filter(
            (check) =>
              check.name ===
              'волна 23: тоггл «Показывать дневниковые записи» — инверсия путём applySettings',
          ),
          'SCREEN_WIRING_CHECKS',
        ).length,
        1,
      ),
  },
  {
    name: 'волна 23: перемотка к границе — проверка краснеет без jumpToEdge',
    run: () =>
      assert.equal(
        requirementCheckViolations(
          "function jumpEdge(edge: 'start' | 'end'): boolean {\n  strip.setPosition(edge);\n  return true;\n}",
          SCREEN_WIRING_CHECKS.filter(
            (check) => check.name === 'волна 23: перемотка к границе — рукоятка полосы jumpToEdge',
          ),
          'SCREEN_WIRING_CHECKS',
        ).length,
        1,
      ),
  },
  {
    name: 'волна 23: перечень проверок панели отбора не снят',
    run: () =>
      assert.deepEqual(
        FILTER_PANEL_CHECKS.map((check) => check.name).filter((name) =>
          name.startsWith('волна 23:'),
        ),
        [
          'волна 23: команды панели отбора — набор «timelapse»',
          'волна 23: набор команд снимается при destroy панели',
        ],
      ),
  },
  {
    name: 'волна 24: перечень проверок диалога настроек не снят',
    run: () =>
      assert.deepEqual(
        SETTINGS_FACADE_CHECKS.map((check) => check.name).filter((name) =>
          name.startsWith('волна 24:'),
        ),
        [
          'волна 24: опция «Предварительный показ новых мыслей» — штатный checkboxRow',
          'волна 24: «Применить» передаёт previewNew',
        ],
      ),
  },
  {
    name: 'волна 23: команды панели отбора — проверка краснеет без набора «timelapse»',
    run: () =>
      assert.equal(
        requirementCheckViolations(
          "registerFilterPanelCommands('timelapse', { apply: () => applyCurrent() });",
          FILTER_PANEL_CHECKS.filter(
            (check) => check.name === 'волна 23: команды панели отбора — набор «timelapse»',
          ),
          'FILTER_PANEL_CHECKS',
        ).length,
        1,
      ),
  },
  {
    name: 'волна 24: перечень проверок состояния previewNew не снят',
    run: () =>
      assert.deepEqual(
        DIARY_STATE_CHECKS.map((check) => check.name).filter((name) =>
          name.startsWith('волна 24:'),
        ),
        [
          'волна 24: previewNew по умолчанию включён',
          'волна 24: старые записи без previewNew читаются как включённый показ',
          'волна 24: сериализация previewNew — boolean',
        ],
      ),
  },
  {
    name: 'волна 24: перечень проверок поля даты и порядка не снят',
    run: () =>
      assert.deepEqual(
        SINGLE_ROW_CHECKS.map((check) => check.name).filter(
          (name) =>
            name === 'порядок контролов справа от оси' ||
            name === 'поле даты — dateField (yyyy-MM-dd, календарь)' ||
            name === 'нативного type=date в полосе нет',
        ),
        [
          'порядок контролов справа от оси',
          'поле даты — dateField (yyyy-MM-dd, календарь)',
          'нативного type=date в полосе нет',
        ],
      ),
  },
  {
    name: 'волна 28: перечень проверок даты полосы не снят',
    run: () =>
      assert.deepEqual(
        SINGLE_ROW_CHECKS.map((check) => check.name).filter((name) =>
          name.startsWith('волна 28:'),
        ),
        [
          'волна 28: кнопки очистки даты в полосе нет',
          'волна 28: ручная очистка возвращает прежнюю дату',
        ],
      ),
  },
  {
    name: 'волна 28: hideClear — проверка краснеет без скрытия крестика',
    run: () =>
      assert.equal(
        requirementCheckViolations(
          'const dateControl = dateField({ revertOnEmpty: true, onPick: () => pickDateFromDialog(), onChange: (value) => { onDateTyped(value); } });',
          SINGLE_ROW_CHECKS.filter(
            (check) => check.name === 'волна 28: кнопки очистки даты в полосе нет',
          ),
          'SINGLE_ROW_CHECKS',
        ).length,
        1,
      ),
  },
  {
    name: 'волна 28: revertOnEmpty — проверка краснеет без возврата прежней даты',
    run: () =>
      assert.equal(
        requirementCheckViolations(
          'const dateControl = dateField({ hideClear: true, onPick: () => pickDateFromDialog(), onChange: (value) => { onDateTyped(value); } });',
          SINGLE_ROW_CHECKS.filter(
            (check) => check.name === 'волна 28: ручная очистка возвращает прежнюю дату',
          ),
          'SINGLE_ROW_CHECKS',
        ).length,
        1,
      ),
  },
  {
    name: 'волна 24: overlay панели — проверка краснеет без overlay',
    run: () =>
      assert.equal(
        requirementCheckViolations(
          "mountFilterPanelFrame({ container: stage, fixedPlacement: 'side' });",
          SCREEN_WIRING_CHECKS.filter(
            (check) => check.name === 'волна 24: каркас панели отбора — overlay на stage',
          ),
          'SCREEN_WIRING_CHECKS',
        ).length,
        1,
      ),
  },
  {
    name: 'волна 23: снятие набора команд — проверка краснеет без unregisterFilterPanelCommands',
    run: () =>
      assert.equal(
        requirementCheckViolations(
          'destroy: () => {\n  teardown();\n},',
          FILTER_PANEL_CHECKS.filter(
            (check) => check.name === 'волна 23: набор команд снимается при destroy панели',
          ),
          'FILTER_PANEL_CHECKS',
        ).length,
        1,
      ),
  },
  {
    name: 'волна 24: порядок контролов — проверка краснеет при старом порядке',
    run: () =>
      assert.equal(
        requirementCheckViolations(
          'controls.append(jumpEndBtn, playBtn, recordToggle.root, dateRoot);',
          SINGLE_ROW_CHECKS.filter(
            (check) => check.name === 'порядок контролов справа от оси',
          ),
          'SINGLE_ROW_CHECKS',
        ).length,
        1,
      ),
  },
  {
    name: 'волна 24: dateField — проверка краснеет при возврате fieldInput type=date',
    run: () =>
      assert.equal(
        requirementCheckViolations(
          "const d = fieldInput({ type: 'date' });",
          SINGLE_ROW_CHECKS.filter(
            (check) => check.name === 'поле даты — dateField (yyyy-MM-dd, календарь)',
          ),
          'SINGLE_ROW_CHECKS',
        ).length,
        1,
      ),
  },
  {
    name: 'волна 24: previewNew по умолчанию — проверка краснеет при false',
    run: () =>
      assert.equal(
        requirementCheckViolations(
          'showDiary: false, previewNew: false,',
          DIARY_STATE_CHECKS.filter(
            (check) => check.name === 'волна 24: previewNew по умолчанию включён',
          ),
          'DIARY_STATE_CHECKS',
        ).length,
        1,
      ),
  },
  {
    name: 'волна 24: previewNew в setData — проверка краснеет без опции',
    run: () =>
      assert.equal(
        requirementCheckViolations(
          'selectionActive: appliedFilter !== null,',
          SCREEN_WIRING_CHECKS.filter(
            (check) => check.name === 'волна 24: previewNew входит в setData движка',
          ),
          'SCREEN_WIRING_CHECKS',
        ).length,
        1,
      ),
  },
  {
    name: 'волна 24: опция previewNew — проверка краснеет без checkboxRow',
    run: () =>
      assert.equal(
        requirementCheckViolations(
          "checkboxRow({ label: t('timelapse.settings.previewNew'), checked: previewNew });",
          SETTINGS_FACADE_CHECKS.filter(
            (check) =>
              check.name ===
              'волна 24: опция «Предварительный показ новых мыслей» — штатный checkboxRow',
          ),
          'SETTINGS_FACADE_CHECKS',
        ).length,
        1,
      ),
  },
  {
    name: 'волна 30: перечень проверок полосы не снят',
    run: () =>
      assert.deepEqual(
        SINGLE_ROW_CHECKS.map((check) => check.name).filter((name) =>
          name.startsWith('волна 30:'),
        ),
        [
          'волна 30: ползунок не перехватывает мышь',
          'волна 30: подсветка промежутка — ручка перетаскивания',
          'волна 30: cursor grabbing при перетаскивании',
          'волна 30: границы промежутка — две видимые засечки',
          'волна 30: thumb скрыт — прозрачный и невидимый (webkit)',
          'волна 30: thumb скрыт — прозрачный и невидимый (firefox)',
          'волна 30: у бегунка нет видимых состояний наведения/захвата',
          'волна 30: подсветка слушает mousedown для перетаскивания',
          'волна 30: драг ведёт позицию за координатой мыши',
          'волна 30: движение драга пересчитывает позицию',
        ],
      ),
  },
  {
    name: 'волна 30: thumb — проверка краснеет при видимом бегунке',
    run: () =>
      assert.equal(
        requirementCheckViolations(
          '.timestrip-axis .timestrip-slider::-webkit-slider-thumb { -webkit-appearance: none; width: 16px; height: 16px; border-radius: 50%; background: var(--accent); }',
          SINGLE_ROW_CHECKS.filter(
            (check) =>
              check.name === 'волна 30: thumb скрыт — прозрачный и невидимый (webkit)',
          ),
          'SINGLE_ROW_CHECKS',
        ).length,
        1,
      ),
  },
  {
    name: 'волна 30: ручка — проверка краснеет без pointer-events auto',
    run: () =>
      assert.equal(
        requirementCheckViolations(
          '.timestrip-highlight { border-left: 2px solid var(--accent); border-right: 2px solid var(--accent); pointer-events: none; cursor: grab; }',
          SINGLE_ROW_CHECKS.filter(
            (check) => check.name === 'волна 30: подсветка промежутка — ручка перетаскивания',
          ),
          'SINGLE_ROW_CHECKS',
        ).length,
        1,
      ),
  },
  {
    name: 'волна 30: драг — проверка краснеет без обработки подсветки',
    run: () =>
      assert.equal(
        requirementCheckViolations(
          "sliderEl.addEventListener('mousedown', onSliderMouseDown);",
          SINGLE_ROW_CHECKS.filter(
            (check) => check.name === 'волна 30: подсветка слушает mousedown для перетаскивания',
          ),
          'SINGLE_ROW_CHECKS',
        ).length,
        1,
      ),
  },
];

/**
 * Базовая линия имён кейсов самопроверки: снимок таблицы `SELF_CHECK_CASES`.
 * Строка сокращается только вместе с кейсом; новый кейс заводится вместе со
 * строкой линии (граница пары записана в шапке файла).
 */
const SELF_CHECK_BASELINE: readonly string[] = [
  'facadeViolations: нет uiSlider — красный',
  'facadeViolations: нет dateField — красный',
  'facadeViolations: нативное type=date в полосе — красный',
  'facadeViolations: type=date атрибутом в полосе — красный',
  'facadeViolations: собственный range — красный',
  'facadeViolations: фасады на месте — чисто',
  'stripClassViolations: пустая линия — красный',
  'stripClassViolations: класс линии не используется в модуле — красный',
  'stripClassViolations: класс линии не объявлен в CSS — красный',
  'stripClassViolations: лишний класс в модуле — красный',
  'stripClassViolations: лишний класс в CSS — красный',
  'stripClassViolations: классы согласованы — чисто',
  'hiddenToggleClassViolations: пустая линия — красный',
  'hiddenToggleClassViolations: правила нет — красный',
  'hiddenToggleClassViolations: правило без display none — красный',
  'hiddenToggleClassViolations: правила согласованы — чисто',
  'requirementCheckViolations: пустая линия — красный',
  'requirementCheckViolations: шаблон не найден — красный',
  'requirementCheckViolations: шаблон найден — чисто',
  'localeKeyViolations: пустая линия файлов — красный',
  'localeKeyViolations: пустая линия ключей — красный',
  'localeKeyViolations: словарь не прочитан — красный',
  'localeKeyViolations: ключа нет в словаре — красный',
  'localeKeyViolations: ключи на месте — чисто',
  'localeKeyAbsentViolations: пустая линия файлов — красный',
  'localeKeyAbsentViolations: пустая линия ключей — красный',
  'localeKeyAbsentViolations: словарь не прочитан — красный',
  'localeKeyAbsentViolations: лишний ключ есть — красный',
  'localeKeyAbsentViolations: ключей нет — чисто',
  'pluralFormViolations: пустая линия ожиданий — красный',
  'pluralFormViolations: нет ожиданий для словаря — красный',
  'pluralFormViolations: словарь не прочитан — красный',
  'pluralFormViolations: нет блока ключа — красный',
  'pluralFormViolations: нет формы категории — красный',
  'pluralFormViolations: форма категории неверна — красный',
  'pluralFormViolations: лишняя форма категории — красный',
  'pluralFormViolations: формы совпадают — чисто',
  'settingsColonViolations: пустая линия файлов — красный',
  'settingsColonViolations: словарь не прочитан — красный',
  'settingsColonViolations: нет подписи фильтра — красный',
  'settingsColonViolations: подпись фильтра без двоеточия — красный',
  'settingsColonViolations: лишнее двоеточие у другой подписи — красный',
  'settingsColonViolations: двоеточие только у фильтра — чисто',
  'assertionCountViolations: одна проверка — чисто',
  'assertionCountViolations: нулевое число — красный',
  'assertionCountViolations: две проверки — красный',
  'caseLineViolations: пустая линия — красный',
  'caseLineViolations: строка линии без кейса — красный',
  'caseLineViolations: кейс вне линии — красный',
  'caseLineViolations: линия согласована — чисто',
  'positiveCheckViolations: шаблон найден — чисто',
  'positiveCheckViolations: шаблон не найден — красный',
  'волна 15: проверки диалога настроек не сняты',
  'волна 17: проверки диалога настроек не сняты',
  'волна 15: проверки CSS диалога настроек не сняты',
  'волна 15: запрещённые ключи словарей не сняты',
  'settingsClassViolations: пустая линия — красный',
  'settingsClassViolations: класс линии не используется в диалоге — красный',
  'settingsClassViolations: лишний класс в диалоге — красный',
  'settingsClassViolations: классы согласованы — чисто',
  'волна 16: перечень классов диалога настроек не снят',
  'diaryStripClassViolations: пустая линия — красный',
  'diaryStripClassViolations: класс линии не используется в модуле — красный',
  'diaryStripClassViolations: класс линии не объявлен в CSS — красный',
  'diaryStripClassViolations: лишний класс в модуле — красный',
  'diaryStripClassViolations: лишний класс в CSS — красный',
  'diaryStripClassViolations: классы согласованы — чисто',
  'волна 21: чип без периода — проверка краснеет при возврате периода',
  'волна 21: кап 220 — проверка краснеет при возврате max-width 220px',
  'волна 19: перечень классов полосы дневниковых записей не снят',
  'волна 19: проверки экрана полосы дневниковых записей не сняты',
  'волна 19: проверки модуля полосы дневниковых записей не сняты',
  'волна 19: проверки CSS полосы дневниковых записей не сняты',
  'волна 19: проверки модели полосы дневниковых записей не сняты',
  'волна 19: проверки состояния showDiary не сняты',
  'волна 19: проверки диалога настроек не сняты',
  'волна 22: перечень проверок строки поиска не снят',
  'волна 22: Ctrl+Shift+F — проверка краснеет без фокуса и подсказок',
  'волна 22: свободный ввод — проверка краснеет без writeFreeInput',
  'волна 22: выбор мысли — проверка краснеет при возврате подмены текста',
  'волна 22: выбор мысли — проверка краснеет без снятия фокуса и подсветки',
  'волна 22: Esc — проверка краснеет без снятия фокуса',
  'волна 22: сохранение — проверка краснеет без записи searchQuery',
  'волна 22: восстановление — проверка краснеет без searchQuery из состояния',
  'волна 23: перечень проверок команд вида не снят',
  'волна 23: тоггл «Скрывать неактуальные» — проверка краснеет без инверсии hideInactive',
  'волна 23: тоггл «Показывать дневниковые записи» — проверка краснеет без инверсии showDiary',
  'волна 23: перемотка к границе — проверка краснеет без jumpToEdge',
  'волна 23: перечень проверок панели отбора не снят',
  'волна 23: команды панели отбора — проверка краснеет без набора «timelapse»',
  'волна 23: снятие набора команд — проверка краснеет без unregisterFilterPanelCommands',
  'волна 24: перечень проверок экрана не снят',
  'волна 24: перечень проверок диалога настроек не снят',
  'волна 24: перечень проверок состояния previewNew не снят',
  'волна 24: перечень проверок поля даты и порядка не снят',
  'волна 24: overlay панели — проверка краснеет без overlay',
  'волна 24: порядок контролов — проверка краснеет при старом порядке',
  'волна 24: dateField — проверка краснеет при возврате fieldInput type=date',
  'волна 24: previewNew по умолчанию — проверка краснеет при false',
  'волна 24: previewNew в setData — проверка краснеет без опции',
  'волна 24: опция previewNew — проверка краснеет без checkboxRow',
  'волна 28: перечень проверок даты полосы не снят',
  'волна 28: hideClear — проверка краснеет без скрытия крестика',
  'волна 28: revertOnEmpty — проверка краснеет без возврата прежней даты',
  'волна 30: перечень проверок полосы не снят',
  'волна 30: thumb — проверка краснеет при видимом бегунке',
  'волна 30: ручка — проверка краснеет без pointer-events auto',
  'волна 30: драг — проверка краснеет без обработки подсветки',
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
      /function assertNonEmptyLines\(\): void \{[\s\S]*?EXPECTED_STRIP_CLASSES\.length > 0[\s\S]*?EXPECTED_SETTINGS_CLASSES\.length > 0[\s\S]*?HIDDEN_TOGGLE_CLASSES\.length > 0[\s\S]*?TIMELAPSE_REQUIREMENT_CONSTANTS\.length > 0[\s\S]*?TIMELAPSE_LOCALE_FILES\.length > 0[\s\S]*?TIMELAPSE_REQUIRED_LOCALE_KEYS\.length > 0[\s\S]*?TIMELAPSE_ABSENT_LOCALE_KEYS\.length > 0[\s\S]*?TIMELAPSE_PLURAL_FORMS\.length > 0[\s\S]*?SCREEN_WIRING_CHECKS\.length > 0[\s\S]*?SETTINGS_FACADE_CHECKS\.length > 0[\s\S]*?SETTINGS_CSS_CHECKS\.length > 0[\s\S]*?FILTER_PANEL_CHECKS\.length > 0[\s\S]*?SINGLE_ROW_CHECKS\.length > 0[\s\S]*?EXPECTED_DIARY_CLASSES\.length > 0[\s\S]*?DIARY_SCREEN_CHECKS\.length > 0[\s\S]*?DIARY_MODULE_CHECKS\.length > 0[\s\S]*?DIARY_CSS_CHECKS\.length > 0[\s\S]*?DIARY_MODEL_CHECKS\.length > 0[\s\S]*?DIARY_STATE_CHECKS\.length > 0[\s\S]*?SELF_CHECK_CASES\.length > 0[\s\S]*?SELF_CHECK_BASELINE\.length > 0[\s\S]*?GUARD_POSITIVE_CHECKS\.length > 0[\s\S]*?GUARD_POSITIVE_BASELINE\.length > 0/,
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
    name: 'якорь: полоса собирается фасадами и классами',
    pattern:
      /it\(\s*'полоса собирается фасадами lib\/ui, классы объявлены в CSS',\s*\(\)\s*=>\s*\{[\s\S]*?facadeViolations\([\s\S]*?stripClassViolations\([\s\S]*?hiddenToggleClassViolations\(/,
    reason: 'it проверки фасадов и классов полосы снят или его вызовы изменены',
  },
  {
    name: 'якорь: константы требований',
    pattern:
      /it\(\s*'константы требований полосы и настроек на месте',\s*\(\)\s*=>\s*\{[\s\S]*?TIMELAPSE_REQUIREMENT_CONSTANTS[\s\S]*?requirementCheckViolations\(/,
    reason: 'it проверки констант требований снят или его вызовы изменены',
  },
  {
    name: 'якорь: ключи словарей',
    pattern:
      /it\(\s*'ключи таймлапса есть во всех трёх словарях',\s*\(\)\s*=>\s*\{[\s\S]*?localeKeyViolations\(/,
    reason: 'it проверки ключей словарей снят или его вызовы изменены',
  },
  {
    name: 'якорь: экран и настройки связаны',
    pattern:
      /it\(\s*'экран и настройки связаны с модулем полосы, историей, отбором и поиском',\s*\(\)\s*=>\s*\{[\s\S]*?SCREEN_WIRING_CHECKS[\s\S]*?SETTINGS_FACADE_CHECKS[\s\S]*?\}\);/,
    reason: 'it проверки связей экрана и настроек снят или его вызовы изменены',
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
    name: 'якорь: полоса — единый ряд (ползунок на оси)',
    pattern:
      /it\(\s*'полоса — единый ряд: ползунок на оси и вид захвата \(ревизия 24bd993c\)',\s*\(\)\s*=>\s*\{[\s\S]*?requirementCheckViolations\([\s\S]*?SINGLE_ROW_CHECKS[\s\S]*?\}\);/,
    reason: 'it проверки единого ряда полосы снят или его вызовы изменены',
  },
  {
    name: 'якорь: CSS диалога настроек проверяются',
    pattern:
      /it\(\s*'полоса собирается фасадами lib\/ui, классы объявлены в CSS',\s*\(\)\s*=>\s*\{[\s\S]*?requirementCheckViolations\(settingsCss,\s*SETTINGS_CSS_CHECKS,\s*'SETTINGS_CSS_CHECKS',?\s*\)/,
    reason: 'it проверки CSS диалога настроек снят или вызов requirementCheckViolations(..., SETTINGS_CSS_CHECKS, ...) убран',
  },
  {
    name: 'якорь: запрещённые ключи словарей проверяются',
    pattern:
      /it\(\s*'ключи таймлапса есть во всех трёх словарях',\s*\(\)\s*=>\s*\{[\s\S]*?localeKeyAbsentViolations\(catalogs,\s*TIMELAPSE_LOCALE_FILES,\s*TIMELAPSE_ABSENT_LOCALE_KEYS\)/,
    reason: 'it проверки отсутствия ключей снят или вызов localeKeyAbsentViolations убран',
  },
  {
    name: 'якорь: точные формы склонения проверяются',
    pattern:
      /it\(\s*'ключи таймлапса есть во всех трёх словарях',\s*\(\)\s*=>\s*\{[\s\S]*?pluralFormViolations\(catalogs,\s*TIMELAPSE_LOCALE_FILES,\s*TIMELAPSE_PLURAL_FORMS\)/,
    reason: 'it проверки точных форм склонения снят или вызов pluralFormViolations убран',
  },
  {
    name: 'якорь: двоеточие подписи фильтра проверяется',
    pattern:
      /it\(\s*'ключи таймлапса есть во всех трёх словарях',\s*\(\)\s*=>\s*\{[\s\S]*?settingsColonViolations\(catalogs,\s*TIMELAPSE_LOCALE_FILES,\s*SETTINGS_LABEL_COLON_KEY\)/,
    reason: 'it проверки двоеточия подписи фильтра снят или вызов settingsColonViolations убран',
  },
  {
    name: 'позитив вызова: сверка классов диалога настроек',
    pattern:
      /settingsClassViolations\(\s*directRead\('screens\/timelapse\/settings-dialog\.ts'\),\s*EXPECTED_SETTINGS_CLASSES,?\s*\)/,
    reason: 'вызов settingsClassViolations(settings-dialog.ts, EXPECTED_SETTINGS_CLASSES) в реальном it снят',
  },
  {
    name: 'якорь: полоса дневниковых записей проверяется',
    pattern:
      /it\(\s*'полоса дневниковых записей: классы, компоновка A, настройка и поведение \(волна 19\)',\s*\(\)\s*=>\s*\{[\s\S]*?diaryStripClassViolations\(diaryModule, css, EXPECTED_DIARY_CLASSES\)[\s\S]*?requirementCheckViolations\(screen, DIARY_SCREEN_CHECKS, 'DIARY_SCREEN_CHECKS'\)[\s\S]*?requirementCheckViolations\(diaryModule, DIARY_MODULE_CHECKS, 'DIARY_MODULE_CHECKS'\)[\s\S]*?requirementCheckViolations\(css, DIARY_CSS_CHECKS, 'DIARY_CSS_CHECKS'\)[\s\S]*?requirementCheckViolations\(diaryModel, DIARY_MODEL_CHECKS, 'DIARY_MODEL_CHECKS'\)[\s\S]*?requirementCheckViolations\(timeStrip, DIARY_STATE_CHECKS, 'DIARY_STATE_CHECKS'\)[\s\S]*?\}\);/,
    reason: 'it проверки полосы дневниковых записей снят или его вызовы изменены',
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
  'якорь: полоса собирается фасадами и классами',
  'якорь: константы требований',
  'якорь: ключи словарей',
  'якорь: экран и настройки связаны',
  'якорь: самопроверка логики сторожа исполняется',
  'якорь: линия имён кейсов самопроверки удерживается',
  'якорь: полоса — единый ряд (ползунок на оси)',
  'якорь: CSS диалога настроек проверяются',
  'якорь: запрещённые ключи словарей проверяются',
  'якорь: точные формы склонения проверяются',
  'якорь: двоеточие подписи фильтра проверяется',
  'позитив вызова: сверка классов диалога настроек',
  'якорь: полоса дневниковых записей проверяется',
];

describe('guard: полоса времени таймлапса (17938f0d, волна 3 ТП aa432b2b)', () => {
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

  it('полоса собирается фасадами lib/ui, классы объявлены в CSS', () => {
    const timeStrip = source('lib/timelapse/time-strip.ts');
    const css = source('styles/screens/timelapse.css');
    const dialogsCss = source('styles/dialogs.css');
    const tokensCss = source('styles/tokens.css');
    assert.equal(
      timeStrip,
      directRead('lib/timelapse/time-strip.ts'),
      'общее чтение time-strip.ts разошлось с прямым',
    );
    assert.equal(
      css,
      directRead('styles/screens/timelapse.css'),
      'общее чтение timelapse.css разошлось с прямым',
    );
    assert.equal(
      dialogsCss,
      directRead('styles/dialogs.css'),
      'общее чтение dialogs.css разошлось с прямым',
    );
    assert.equal(
      tokensCss,
      directRead('styles/tokens.css'),
      'общее чтение tokens.css разошлось с прямым',
    );
    assert.deepEqual(facadeViolations(directRead('lib/timelapse/time-strip.ts')), []);
    assert.deepEqual(
      stripClassViolations(
        directRead('lib/timelapse/time-strip.ts'),
        directRead('styles/screens/timelapse.css'),
        EXPECTED_STRIP_CLASSES,
      ),
      [],
    );
    assert.deepEqual(
      hiddenToggleClassViolations(
        directRead('styles/screens/timelapse.css'),
        HIDDEN_TOGGLE_CLASSES,
      ),
      [],
    );
    const settingsCss = [
      directRead('styles/screens/timelapse.css'),
      directRead('styles/dialogs.css'),
      directRead('styles/tokens.css'),
    ].join('\n');
    assert.deepEqual(
      requirementCheckViolations(settingsCss, SETTINGS_CSS_CHECKS, 'SETTINGS_CSS_CHECKS'),
      [],
    );
  });

  it('константы требований полосы и настроек на месте', () => {
    const timeStrip = directRead('lib/timelapse/time-strip.ts');
    assert.equal(
      source('lib/timelapse/time-strip.ts'),
      timeStrip,
      'общее чтение time-strip.ts разошлось с прямым',
    );
    assert.deepEqual(
      requirementCheckViolations(
        timeStrip,
        TIMELAPSE_REQUIREMENT_CONSTANTS,
        'TIMELAPSE_REQUIREMENT_CONSTANTS',
      ),
      [],
    );
  });

  it('ключи таймлапса есть во всех трёх словарях', () => {
    const catalogs = new Map<string, string>();
    for (const file of TIMELAPSE_LOCALE_FILES) {
      catalogs.set(file, directRead(`lib/locales/${file}`));
    }
    assert.deepEqual(
      localeKeyViolations(catalogs, TIMELAPSE_LOCALE_FILES, TIMELAPSE_REQUIRED_LOCALE_KEYS),
      [],
    );
    assert.deepEqual(
      localeKeyAbsentViolations(catalogs, TIMELAPSE_LOCALE_FILES, TIMELAPSE_ABSENT_LOCALE_KEYS),
      [],
    );
    assert.deepEqual(
      pluralFormViolations(catalogs, TIMELAPSE_LOCALE_FILES, TIMELAPSE_PLURAL_FORMS),
      [],
    );
    assert.deepEqual(
      settingsColonViolations(catalogs, TIMELAPSE_LOCALE_FILES, SETTINGS_LABEL_COLON_KEY),
      [],
    );
  });

  it('экран и настройки связаны с модулем полосы, историей, отбором и поиском', () => {
    const screen = source('screens/timelapse/timelapse.ts');
    const settings = source('screens/timelapse/settings-dialog.ts');
    assert.equal(
      screen,
      directRead('screens/timelapse/timelapse.ts'),
      'общее чтение timelapse.ts разошлось с прямым',
    );
    assert.equal(
      settings,
      directRead('screens/timelapse/settings-dialog.ts'),
      'общее чтение settings-dialog.ts разошлось с прямым',
    );
    assert.deepEqual(
      requirementCheckViolations(
        directRead('screens/timelapse/timelapse.ts'),
        SCREEN_WIRING_CHECKS,
        'SCREEN_WIRING_CHECKS',
      ),
      [],
    );
    assert.deepEqual(
      requirementCheckViolations(
        directRead('screens/timelapse/settings-dialog.ts'),
        SETTINGS_FACADE_CHECKS,
        'SETTINGS_FACADE_CHECKS',
      ),
      [],
    );
    assert.deepEqual(
      settingsClassViolations(
        directRead('screens/timelapse/settings-dialog.ts'),
        EXPECTED_SETTINGS_CLASSES,
      ),
      [],
    );
  });

  it('панель условий отбора таймлапса — на общей фабрике и сохраняет наборы', () => {
    const filterPanel = directRead('screens/timelapse/filter-panel.ts');
    assert.equal(
      source('screens/timelapse/filter-panel.ts'),
      filterPanel,
      'общее чтение filter-panel.ts разошлось с прямым',
    );
    assert.deepEqual(
      requirementCheckViolations(filterPanel, FILTER_PANEL_CHECKS, 'FILTER_PANEL_CHECKS'),
      [],
    );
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

  it('полоса — единый ряд: ползунок на оси и вид захвата (ревизия 24bd993c)', () => {
    const timeStrip = directRead('lib/timelapse/time-strip.ts');
    const css = directRead('styles/screens/timelapse.css');
    assert.equal(
      source('lib/timelapse/time-strip.ts'),
      timeStrip,
      'общее чтение time-strip.ts разошлось с прямым',
    );
    assert.equal(
      source('styles/screens/timelapse.css'),
      css,
      'общее чтение timelapse.css разошлось с прямым',
    );
    assert.deepEqual(
      requirementCheckViolations(`${timeStrip}\n${css}`, SINGLE_ROW_CHECKS, 'SINGLE_ROW_CHECKS'),
      [],
    );
  });

  it('полоса дневниковых записей: классы, компоновка A, настройка и поведение (волна 19)', () => {
    const diaryModule = directRead('screens/timelapse/diary-strip.ts');
    const diaryModel = directRead('lib/timelapse/diary-strip-model.ts');
    const timeStrip = directRead('lib/timelapse/time-strip.ts');
    const screen = directRead('screens/timelapse/timelapse.ts');
    const settings = directRead('screens/timelapse/settings-dialog.ts');
    const css = directRead('styles/screens/timelapse.css');
    assert.equal(
      source('screens/timelapse/diary-strip.ts'),
      diaryModule,
      'общее чтение diary-strip.ts разошлось с прямым',
    );
    assert.equal(
      source('lib/timelapse/diary-strip-model.ts'),
      diaryModel,
      'общее чтение diary-strip-model.ts разошлось с прямым',
    );
    assert.equal(
      source('lib/timelapse/time-strip.ts'),
      timeStrip,
      'общее чтение time-strip.ts разошлось с прямым',
    );
    assert.equal(
      source('screens/timelapse/timelapse.ts'),
      screen,
      'общее чтение timelapse.ts разошлось с прямым',
    );
    assert.equal(
      source('screens/timelapse/settings-dialog.ts'),
      settings,
      'общее чтение settings-dialog.ts разошлось с прямым',
    );
    assert.equal(
      source('styles/screens/timelapse.css'),
      css,
      'общее чтение timelapse.css разошлось с прямым',
    );
    assert.deepEqual(
      diaryStripClassViolations(diaryModule, css, EXPECTED_DIARY_CLASSES),
      [],
    );
    assert.deepEqual(
      requirementCheckViolations(screen, DIARY_SCREEN_CHECKS, 'DIARY_SCREEN_CHECKS'),
      [],
    );
    assert.deepEqual(
      requirementCheckViolations(diaryModule, DIARY_MODULE_CHECKS, 'DIARY_MODULE_CHECKS'),
      [],
    );
    assert.deepEqual(
      requirementCheckViolations(css, DIARY_CSS_CHECKS, 'DIARY_CSS_CHECKS'),
      [],
    );
    assert.deepEqual(
      requirementCheckViolations(diaryModel, DIARY_MODEL_CHECKS, 'DIARY_MODEL_CHECKS'),
      [],
    );
    assert.deepEqual(
      requirementCheckViolations(timeStrip, DIARY_STATE_CHECKS, 'DIARY_STATE_CHECKS'),
      [],
    );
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
const SELF_SOURCE_SKELETON_HASH = 'ad28d953f6d59065';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'линии включения по данным и самопроверка не пусты', hash: 'ac167cd371a99d2b' },
  { name: 'полоса собирается фасадами lib/ui, классы объявлены в CSS', hash: '6337efa6f0ff1076' },
  { name: 'константы требований полосы и настроек на месте', hash: 'cac4355f0df3c7c8' },
  { name: 'ключи таймлапса есть во всех трёх словарях', hash: 'e3f52ba80b31a891' },
  { name: 'экран и настройки связаны с модулем полосы, историей, отбором и поиском', hash: 'a905aef3a60ba617' },
  { name: 'панель условий отбора таймлапса — на общей фабрике и сохраняет наборы', hash: '7e3ebe006ddb912d' },
  { name: 'самопроверка логики сторожа', hash: '291cbbfa1b97f813' },
  { name: 'полоса — единый ряд: ползунок на оси и вид захвата (ревизия 24bd993c)', hash: '4eb2315334f8ae16' },
  { name: 'полоса дневниковых записей: классы, компоновка A, настройка и поведение (волна 19)', hash: '0871cf9170902aff' },
  { name: 'линия имён кейсов самопроверки совпадает с таблицей (двусторонняя)', hash: 'e2bd1ca42f46e233' },
  { name: 'позитивы сторожа: проверки реально исполняются в файле', hash: '50e1cfe0c5dcb594' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(
  import.meta.url,
  'guard-timelapse-time-strip.test.ts',
  SELF_SOURCE_SKELETON_HASH,
  SELF_SOURCE_ANCHORS,
);
