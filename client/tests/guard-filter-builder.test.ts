/**
 * Сторож стандарта «Клиент: условия отбора — только через общий конструктор»
 * (S4, задача 48b59d00 вехи 5 версии 0.8.2; ADR «условия отбора строит один
 * конструктор с одной моделью состояния»; расширен на единый редактор
 * 0.13.1 — задача c8c384e2, требование 73a84029 «Сторож общего редактора
 * расширен; вторая модель состояния запрещена»).
 *
 * Правила:
 * 1. Словарь операторов по виду значения объявляется ТОЛЬКО в
 *    `lib/filter-builder.ts` (`const OPS_BY_TYPE … = {`): второй словарь
 *    операторов вне конструктора запрещён.
 * 2. Словарь операторов авторства объявляется ТОЛЬКО там же
 *    (`const AUTHOR_OP_LABELS … = {`): прежде было 4 копии.
 * 3. Набор сортировок отбора объявляется ТОЛЬКО там же: константа
 *    `*SORT*`-массив с литералом `'alpha'`, либо сборка списка `<option>`/
 *    `for (const opt of […)` из литералов сортировок — признак второго
 *    набора, который разойдётся с исполнителем (ошибка 33a3e285).
 * 4. Вторая МОДЕЛЬ состояния отбора в экранах запрещена
 *    (`ChronicleFilterState`, `ActivityFilterState`, `SearchOptions`,
 *    `DialogCriteriaState`): критерии выражаются общей моделью
 *    `FilterCriteriaState`; экранное расширение допустимо только как
 *    `interface X extends FilterCriteriaState`, а собственный объектный тип
 *    (`type FakeFilterState = { … }`) — вторая модель.
 * 5. Второй конвертер/парсер отбора в экранах запрещён (`toDefinition`,
 *    `fromDefinition`, `buildChronicleWire`, `parseChronicleCriteria`,
 *    `buildActivityQueryPlan`, `compileActivityCriteriaToAst`,
 *    `parseActivityCriteriaTree`, …, а также `buildFilterAst`/`filterAstToTree`
 *    как СВОИ объявления): и чтение сохранённого, и запись в wire живут в
 *    `lib/filter-builder.ts`. Общие функции экран лишь ВЫЗЫВАЕТ.
 * 6. Исполнитель отбора (`canvas/focus-filter-strip.ts`) не ведёт своего мнения
 *    о сортировках: гейт `isFilterSort`/`STRUCTURE_SORTS`/`readSavedSort` и
 *    собственный разбор `sort`/`order` в нём запрещены — сохранённую
 *    сортировку читает сервер из определения отбора (ADR 23fab347, задача
 *    46eba874; ошибки 33a3e285/119b314f).
 * 7. Дублирующие словари состава отбора запрещены: матрицы операторов
 *    (`*OPERATOR_SETS`, `OPS_BY_*`), наборы операндов/токенов вне
 *    `lib/filter-builder.ts` — состав операндов/операторов/токенов задаёт
 *    общий реестр `@etn/shared` (требование 0095daad, ADR 23fab347).
 * 8. Место применения не держит отдельной спец-секции для бывшей функции
 *    отбора: её строки-условия строит единый редактор (ADR fc23f9c1 «судьба
 *    спец-секций»). Каркас диагност/дерево/футер и правило «лист вне профиля»
 *    проверяются и положительно — иначе они пропадут молча.
 * 9. Подписи операндов — из словаря единого конструктора: служебная формулировка
 *    «Ссылка на мысль по id» в UI запрещена (операнд id подписан «Мысль»;
 *    решение заказчика 2026-10-14, задача a577875b).
 *
 * Сторож вводится зелёным — в том же изменении, которое сводит все места
 * применения к одному модулю (мета-стандарт «Правило без теста-сторожа
 * не считается введённым»).
 *
 * Смежные сторожа (не дублируют эти правила, а дополняют): `guard-dataset-names`
 * (имена `dataset` рендерера), `guard-filter-issue-fix` (классы строки
 * диагностики и переход «исправить»), `guard-filter-panel-frame` (каркас панели
 * и строка сохранённых отборов).
 *
 * Самопроверка (стандарт `f36a5207`, ревизия 0.17.3). Логика сторожа —
 * извлечённые чистые функции `liveCatalogueViolations`, `phraseComposerCallersAt`
 * и правила `GuardRule`; именованные кейсы `SELF_CHECK_CASES` держат «должно
 * краснить» и «должно быть чисто» для КАЖДОЙ ветки: изолированные кейсы живого
 * справочника (включая границу распознавания `propertyCatalogueRows`/`WithSides`
 * и непустой `new Map(rows)` в месте без операндов), правила (включая inline- и
 * allow-ветки), оба точных перечня большой фикстуры (`REGISTRY_VIOLATIONS` — 5,
 * `ALL_FIXTURE_VIOLATIONS` — 13) и потребители композера фразы. Каждый кейс — ровно
 * одна проверка; имена кейсов
 * сверяются с линией `SELF_CHECK_BASELINE` двусторонне (`caseLineViolations`).
 * Пустой `run()` ловит счётчик проверок `assertionCountViolations` и его
 * фикстурные кейсы; сам счётчик, вызовы в цикле самопроверки и якорные `it` —
 * позитивами-мета `GUARD_POSITIVE_CHECKS` по собственному тексту файла.
 * Прямые проверки читают реальное дерево рендерера (`collectViolations`,
 * `liveCatalogueViolations` читают файлы заново), а фикстурные кейсы — временные
 * каталоги.
 *
 * Якорь самопроверки: `SELF_SOURCE_ANCHORS` + `selfSourceAnchorsViolations` держат
 * полный текст каждого `it(...)`, `SELF_SOURCE_SKELETON_HASH` + `selfSourceSkeletonViolations` —
 * весь код, фикстуры и чтения источников вне `it`; подмена чтения/источника, no-op
 * помощника, снятие `it`/ассерта — красный (скелет помнит и число `it`); пара
 * взаимных якорных `it` ловит снятие каждого из них, identity `SELF_FILE` и
 * `fs.statSync`-сверка — подмену собственного файла копией-фикстурой.
 * Границы самопроверки (точный список; пересчёт — `npm run guard:anchors -- <пакет>`,
 * проверка без записи — `npm run guard:anchors:check -- <пакет>`; свежесть якорей
 * стережёт `guard-anchors-fresh.test.ts`):
 *  1. Снятие якорного блока целиком (`self-source-anchors:start`…`end`) или обоих
 *     якорных `it` при целых константах — красный: срабатывают логические `it` «линии
 *     включения по данным и самопроверка не пусты» и «позитивы сторожа: проверки
 *     реально исполняются в файле» (их держат позитивы-мета «якорь: прямой it якорей
 *     удерживается» и «якорь: взаимный it якорей удерживается» по тексту файла).
 *  2. Правка теста с полным пересчётом обоих хешей штатным генератором (включая
 *     подмену источника/чтения с пересчётом) — открытая граница, вынесена заказчику
 *     (решение по стандарту `f36a5207`).
 *  3. `fs.statSync`-сверка сравнивает длину, а не содержимое: подмена чтения
 *     собственного файла копией-фикстурой той же длины ею не ловится.
 */

import nodeAssert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  assertGuardClean,
  collectViolations,
  listSourceFiles,
  selfSourceAnchorHash,
  selfSourceAnchorsViolations,
  selfSourceSkeletonHash,
  selfSourceSkeletonViolations,
  type GuardRule,
  type GuardViolation,
} from './guard-helpers.js';

/**
 * Счётчик проверок: кейс самопроверки обязан выполнить хотя бы одну проверку.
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

const RENDERER_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'src',
  'renderer',
);

/** Сам файл сторожа: позитивы-мета проверяют его собственный текст. */
const SELF_FILE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'guard-filter-builder.test.ts',
);

/** Файл единого конструктора — единственное разрешённое место словарей. */
const BUILDER = 'lib/filter-builder.ts';

/** Исполнитель отбора — полоса отборов под мыслью в фокусе. */
const STRIP = 'canvas/focus-filter-strip.ts';

/** Экраны и строка поиска — места применения конструктора, а не его копии. */
const APPLY_SITES = (rel: string): boolean => rel.startsWith('screens/') || rel.startsWith('search/');

/**
 * Известные места единого редактора (версия 0.13.1): диалог отбора типа мысли,
 * панели «Структур»/«Дневника», лента «Событий», строка поиска карты (пятое
 * место; задача 8f3b2cf2 — снято прежнее исключение строки поиска из правил
 * спец-секций), вкладка «Рецепты» редактора публикаций (шестое место; задача
 * a0c071f8 — пересборка рецепта заголовков на дерево) и панель условий
 * отбора таймлапса (седьмое место; задачи 17938f0d, 9a50e758 — отбор мыслей
 * таймлапса переехал из настроек в отдельную панель, профиль «мысли»).
 */
const EDITOR_PLACE_FILES: ReadonlySet<string> = new Set([
  'screens/thought-type/filter-dialog.ts',
  'screens/structures/filter-panel.ts',
  'screens/chronicle/filter-panel.ts',
  'screens/activity/activity.ts',
  'search/search.ts',
  'screens/publications/recipe.ts',
  'screens/timelapse/filter-panel.ts',
]);

/**
 * Авто-обнаружение мест: любой файл рендерера, монтирующий единый редактор
 * (`buildFilterEditor(`), становится местом применения и попадает под правила
 * автоматически — новое место не нужно вписывать руками (требование 73a84029).
 */
function discoverEditorPlaces(): Set<string> {
  const out = new Set<string>();
  for (const abs of listSourceFiles(RENDERER_ROOT)) {
    const rel = path.relative(RENDERER_ROOT, abs).replace(/\\/g, '/');
    if (rel.startsWith('lib/') || rel.startsWith('tests/')) continue;
    if (/buildFilterEditor\s*\(/.test(fs.readFileSync(abs, 'utf8'))) out.add(rel);
  }
  return out;
}

/** Места применения редактора, обнаруженные в дереве на момент прогона. */
const DISCOVERED_PLACES: ReadonlySet<string> = discoverEditorPlaces();

/** Является ли файл местом применения единого редактора. */
const isEditorPlace = (rel: string): boolean =>
  EDITOR_PLACE_FILES.has(rel) || DISCOVERED_PLACES.has(rel);

/** Тонкие обёртки-делегаты диалога отбора типа мысли (логики в них нет). */
const DELEGATING_WRAPPERS = new Set(['screens/thought-type/filter-dialog-pure.ts']);

/**
 * Места монтажа редактора, профиль которых НЕ отбирает по свойствам: живой
 * справочник свойств им не нужен, допустима пустая карта.
 */
const EMPTY_REGISTRY_PLACES: ReadonlyMap<string, string> = new Map([
  ['screens/activity/activity.ts', 'профиль «события» не отбирает по свойствам'],
  ['search/search.ts', 'строка поиска не отбирает по свойствам'],
]);

/**
 * Место получает справочник параметром (`opts.registry`) — живой источник
 * проверяется у его владельца, карточки публикации.
 */
const REGISTRY_FROM_OPTIONS = 'screens/publications/recipe.ts';

/**
 * Нарушения требования «места монтажа читают живой справочник свойств»
 * (ошибка 6d25c224): источник `data.registry`, отсутствие собственного чтения
 * реестра, живой источник у рецепта публикации (карточка) и подписка конструктора
 * на изменение живой карты.
 *
 * `readLibFile` — чтение модуля `lib/` (в фикстуре самопроверки его может не
 * быть: `null` — проверки модуля пропускаются).
 */
function liveCatalogueViolations(
  root: string,
  places: ReadonlySet<string>,
  readLibFile: (file: string) => string | null,
): string[] {
  const violations: string[] = [];
  for (const rel of [...places].sort()) {
    const src = fs.readFileSync(path.join(root, rel), 'utf8');
    if (EMPTY_REGISTRY_PLACES.has(rel)) {
      if (!/registry:\s*new Map\(\)/.test(src)) {
        violations.push(`${rel}: ожидался явный пустой реестр (место без операндов-свойств)`);
      }
      continue;
    }
    if (rel === REGISTRY_FROM_OPTIONS) {
      if (!/registry:\s*opts\.registry/.test(src)) {
        violations.push(`${rel}: справочник обязан приходить параметром opts.registry`);
      }
      continue;
    }
    if (!/propertyCatalogue(?:Rows|WithSides)\s*\(/.test(src)) {
      violations.push(`${rel}: data.registry не из общего живого справочника lib/property-catalogue.ts`);
    }
    if (/etn\.propertyRegistry\.list\s*\(/.test(src)) {
      violations.push(`${rel}: собственное чтение реестра свойств — снимок вместо живого справочника`);
    }
  }
  // Живой источник справочника для рецепта публикации — карточка публикации:
  // она же передаёт прочитанные строки общему справочнику, снимая РЕВИЗИЮ
  // СТАРТА своего чтения (без неё поздний ответ затрёт свежие данные, а при
  // наполненном справочнике приём будет отклонён — оговорка верификатора).
  const cardPath = path.join(root, 'editor/publication-card.ts');
  if (!fs.existsSync(cardPath)) {
    violations.push('editor/publication-card.ts: карточка публикации не найдена');
  } else {
    const card = fs.readFileSync(cardPath, 'utf8');
    if (!/propertyCatalogueWithSides\s*\(/.test(card)) {
      violations.push('editor/publication-card.ts: рецепт не получает живой справочник');
    }
    if (!/propertyCatalogueRevision\s*\(\s*networkId\s*\)/.test(card)) {
      violations.push(
        'editor/publication-card.ts: ревизия справочника на старте чтения не снимается ' +
          '(`propertyCatalogueRevision(networkId)`) — поздний ответ затрёт свежие данные',
      );
    }
    if (!/putPropertyCatalogueRows\(\s*networkId\s*,\s*rows\s*,\s*sinceRevision\s*\)/.test(card)) {
      violations.push(
        'editor/publication-card.ts: putPropertyCatalogueRows обязан получать sinceRevision ' +
          '(ревизию старта чтения)',
      );
    }
  }
  // Конструктор обязан подписываться на изменение живой карты — иначе
  // обновления справочника невидимы в уже смонтированных условиях.
  const editor = readLibFile('filter-editor.ts');
  if (editor !== null) {
    if (!/isLivePropertyCatalogue\(data\.registry\)/.test(editor)) {
      violations.push('lib/filter-editor.ts: нет проверки живого справочника у data.registry');
    }
    if (!/subscribePropertyCatalogue\(opts\.networkId/.test(editor)) {
      violations.push('lib/filter-editor.ts: нет подписки на изменения общего справочника');
    }
  }
  return violations;
}

/** Признак собственной модели критериев отбора. */
const OWN_MODEL_NAMES =
  /^(?:export\s+)?interface\s+(?:ChronicleFilterState|ActivityFilterState|SearchOptions|DialogCriteriaState|FilterCriteriaState|FilterState)\s*(?:extends\b|\{)/;

/** Признак собственной модели-объекта (`type X = { … }`) в экране. */
const OWN_MODEL_TYPE_LITERAL =
  /^(?:export\s+)?type\s+(?:Chronicle|Activity|Search|Dialog|Filter)[A-Za-z_]*\s*=\s*\{/;

/** Признак собственного конвертера/парсера отбора. */
const OWN_CONVERTER =
  /^(?:export\s+)?(?:function|const)\s+(?:toDefinition|fromDefinition|buildWireFilter|buildChronicleWire|parseChronicleCriteria|parseFilterDefinition|buildActivityQueryPlan|parseActivityCriteria|parseSearchCriteria|buildWireDefinition|parseViewDefinition|compileActivityCriteriaToAst|parseActivityCriteriaTree|parseActivityCriteriaTreeDetailed|parseFilterDefinitionTree|parseFilterAstState|compileFlatCriteriaToAst|buildFilterAst|filterAstToTree|compileActivityCriteria)\b/;

/** Признак своей сборки флажка-пилюли словаря или её CSS-класса в экране. */
const OWN_PILL_ELEMENT = /(?:function\s+build\w*Pill\w*\s*\(|['"][a-z][a-z-]*-pills?['"])/;

/** Бывшие спец-секции отбора: их строки-условия строит единый редактор. */
const DISSOLVED_SECTION_BUILDER =
  /buildParentThoughtsSection|buildConditionsSection|buildExtrasSection|buildAuthorshipSection|buildAuthorConditionSection|buildDatesSection|buildSortSection|buildEntityChipSection|buildPillGroupSection|buildTriRow|buildTrashedRow|buildDateRangeRow/;

/** Строка — комментарий (правило к исполняемому коду, не к пояснениям). */
function isComment(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*');
}

/** Правило «своя сборка флажков-пилюль в экране запрещена» (ошибка 83f6028e). */
const NO_LOCAL_PILLS = {
  name: 'no-local-pill-element',
  description:
    'Флажок-пилюля словаря панели отбора строится общим каркасом ' +
    '`buildPillGroupSection` в lib/filter-form.ts, а не в экране: своя сборка ' +
    'не восстанавливала применённый отбор из модели — флажки показывались ' +
    'снятыми при непустом отборе, и непустая лента «Событий» выглядела как ' +
    '«события не сохраняются» (ошибка 83f6028e, задача 3742dd59).',
  filePattern: new RegExp(OWN_PILL_ELEMENT.source, 'g'),
  include: APPLY_SITES,
};

/** Правило «исполнитель не ведёт своего мнения о сортировках» (ADR 23fab347). */
const NO_STRIP_SORT_GATE = {
  name: 'no-strip-sort-gate',
  description:
    'Полоса отборов (canvas/focus-filter-strip.ts) не сверяет и не ' +
    'подменяет сортировку: словарь/гейт/чтение сортировок (' +
    '`isFilterSort`/`STRUCTURE_SORTS`/`unsupportedSort`/`ViewSortOrder`/' +
    '`readSavedSort`) в исполнителе запрещены — сохранённую сортировку читает ' +
    'сервер из определения (ADR 23fab347, задача 46eba874).',
  pattern: /isFilterSort|STRUCTURE_SORTS|unsupportedSort|ViewSortOrder|readSavedSort/,
  include: (rel: string) => rel === STRIP,
  // Упоминания в комментариях (карта модуля) — не код: имя сортировочной
  // функции в пояснении «читает сервер» оставляем, запрет — на вызов/объявление.
  allow: (_rel: string, line: string) => isComment(line),
};

/** Правило «вторая модель состояния отбора в экране» (задача 3742dd59). */
const NO_SECOND_MODEL = {
  name: 'no-second-criteria-model',
  description:
    'Своя модель критериев отбора в экране (`ChronicleFilterState`, ' +
    '`ActivityFilterState`, `SearchOptions`, …) запрещена: критерии ' +
    'выражаются общей `FilterCriteriaState`; экранное расширение — только ' +
    '`interface X extends FilterCriteriaState` (задача 3742dd59).',
  pattern: OWN_MODEL_NAMES,
  include: APPLY_SITES,
  allow: (rel: string, line: string) =>
    DELEGATING_WRAPPERS.has(rel) || line.includes('extends FilterCriteriaState'),
};

/** Правило «вторая модель-объект в экране» (`type X = { … }`). */
const NO_SECOND_MODEL_LITERAL = {
  name: 'no-second-criteria-model-literal',
  description:
    'Объектный тип критериев отбора в экране (`type X = { … }`) — вторая ' +
    'модель состояния: критерии выражаются общей `FilterCriteriaState` ' +
    '(требование 73a84029; интерфейсная форма ловится правилом выше).',
  pattern: OWN_MODEL_TYPE_LITERAL,
  include: APPLY_SITES,
};

/** Правило «второй конвертер/парсер отбора в экране» (задача 3742dd59). */
const NO_SECOND_CONVERTER = {
  name: 'no-second-wire-converter',
  description:
    'Свой конвертер состояния отбора в wire или свой парсер сохранённого ' +
    'определения в экране запрещён (`toDefinition`/`fromDefinition`/' +
    '`buildChronicleWire`/`parseChronicleCriteria`/`buildActivityQueryPlan`/' +
    '`compileActivityCriteriaToAst`/`parseActivityCriteriaTree`/…): и запись, ' +
    'и чтение живут в lib/filter-builder.ts. Общие функции экран лишь вызывает.',
  pattern: OWN_CONVERTER,
  include: APPLY_SITES,
  allow: (rel: string) => DELEGATING_WRAPPERS.has(rel),
};

/** Правило «слово-место не строит бывшую спец-секцию» (ADR fc23f9c1). */
const NO_LOCAL_SPECIAL_SECTION = {
  name: 'no-local-special-section',
  description:
    'Место применения не держит отдельной спец-секции для бывшей функции ' +
    'отбора (`buildParentThoughtsSection`/`buildAuthorshipSection`/' +
    '`buildConditionsSection`/`buildDatesSection`/`buildSortSection`/…): её ' +
    'строки-условия строит единый редактор (ADR fc23f9c1 «судьба спец-секций»). ' +
    'Живая строка поиска «Дневника» (общий `buildKeywordsSection`) — отдельное ' +
    'решение оркестратора 2026-10-12, не бывшая спец-секция.',
  pattern: DISSOLVED_SECTION_BUILDER,
  include: isEditorPlace,
};

/** Правила «состав отбора — из реестра @etn/shared, а не из дублей». */
const NO_SECOND_OPERATOR_MATRIX = {
  name: 'no-second-operator-matrix',
  description:
    'Матрица операторов по операнду/виду значения (`*OPERATOR_SETS`, ' +
    '`OPS_BY_*`) объявляется только в реестре @etn/shared и его клиентских ' +
    'обёртках: вторая матрица разойдётся с исполнителем (требование 0095daad, ' +
    'ADR 23fab347).',
  pattern: /^(?:export\s+)?const\s+(?:[A-Z_]*OPERATOR_SETS[A-Z_]*|OPS_BY_[A-Z_]+)\s*[:=]/,
  include: (rel: string) => !rel.startsWith('lib/'),
};

/** Набор операндов/токенов, объявленный вне единого конструктора. */
const NO_SECOND_OPERAND_SET = {
  name: 'no-second-operand-set',
  description:
    'Свой набор операндов/токенов отбора вне lib/filter-builder.ts запрещён: ' +
    'состав даёт общий реестр @etn/shared (`filterProfileOperands`/' +
    '`filterProfileOperators`; требование 0095daad).',
  pattern:
    /^(?:export\s+)?const\s+[A-Z_]*TOKENS?\s*(?::[^=]+)?=\s*(?:new\s+Set\s*\(\s*)?\[|^(?:export\s+)?const\s+[A-Z_]*OPERANDS?\s*(?::[^=]+)?=\s*(?:new\s+Set\s*\(\s*)?\[/,
  include: (rel: string) => !rel.startsWith('lib/'),
};

/** Правило «словарь операторов по виду значения — только в конструкторе». */
const NO_SECOND_OPS: GuardRule = {
  name: 'no-second-ops',
  description:
    'Словарь операторов по виду значения объявляется только в ' +
    'lib/filter-builder.ts (стандарт S4, ADR «условия отбора строит один ' +
    'конструктор…»); вторая копия разойдётся с сервером и второй панелью.',
  pattern: /^(?:export\s+)?const\s+OPS_BY_TYPE\s*[:=]/,
  allow: (rel) => rel === BUILDER,
};

/** Правило «словарь подписей операторов авторства — только в конструкторе». */
const NO_SECOND_AUTHOR_LABELS: GuardRule = {
  name: 'no-second-author-labels',
  description:
    'Словарь подписей операторов авторства объявляется только в ' +
    'lib/filter-builder.ts (стандарт S4); прежде копий было четыре.',
  pattern: /^(?:export\s+)?const\s+AUTHOR_OP_LABELS\s*[:=]/,
  allow: (rel) => rel === BUILDER,
};

/** Правило «второй набор сортировок отбора запрещён». */
const NO_SECOND_SORT_SET: GuardRule = {
  name: 'no-second-sort-set',
  description:
    'Набор сортировок отбора объявляется только в lib/filter-builder.ts: ' +
    'константа-массив с *SORT* в имени, содержащая литерал сортировки, ' +
    'или сборка списка опций `for (const opt of […)` из литералов ' +
    'сортировок — второй набор разойдётся с исполнителем (ошибка 33a3e285).',
  filePattern: /const\s+[A-Za-z_]*SORT[A-Za-z_]*\s*(?::[^=]+)?=\s*\[[\s\S]{0,400}?['"]alpha['"]/g,
  allow: (rel) => rel === BUILDER,
};

/** Правило «вторая сборка списка опций сортировки запрещена». */
const NO_SECOND_SORT_OPTIONS: GuardRule = {
  name: 'no-second-sort-options',
  description:
    'Сборка списка опций сортировки из литералов (`for (const opt of [` с ' +
    '`\'alpha\'`/`\'created\'`/…) разрешена только в lib/filter-builder.ts — ' +
    'списки `<option>` обоих отборов собираются из единого FILTER_SORTS.',
  filePattern: /for\s*\(\s*const\s+opt\s+of\s+\[[\s\S]{0,400}?['"]alpha['"]/g,
  allow: (rel) => rel === BUILDER,
};

/** Правило «подпись операнда id — „Мысль“» (решение заказчика 2026-10-14, a577875b). */
const NO_LEGACY_ID_OPERAND_LABEL = {
  name: 'no-legacy-id-operand-label',
  description:
    'Подпись операнда id — «Мысль» (словарь OPERAND_KIND_LABELS единого ' +
    'конструктора): служебная формулировка «Ссылка на мысль по id» ' +
    'просачивалась в UI, хотя значение задаётся чип-полем мыслей и ID ' +
    'пользователь не видит (решение заказчика 2026-10-14, задача a577875b).',
  // Присвоение подписи в словаре конструктора (упоминания в пояснениях —
  // не нарушение): ср. законные «Ссылка на мысль по id» в doc-комментариях про
  // wiki-ссылки (`[[#<id>]]`).
  pattern: /^\s*id:\s*['"]Ссылка на мысль по id['"]/,
  include: (rel: string) => rel === BUILDER,
};

/** Файл-композер фразы — единственное место её словарей. */
const PHRASE_MODULE = 'lib/filter-phrase.ts';

/**
 * Правило «фразу отбора собирает ОДИН композер» (ошибка d17a8bfd).
 *
 * Строку-представление отбора (фраза-превью футера, тултипы мест) собирает
 * только `lib/filter-phrase.ts`. Второй словарь коннекторов/операторов
 * под-выборки, литерал хвоста сортировки или собственные плейсхолдеры вне него
 * — признак ВТОРОЙ сборки фразы, которая разойдётся с композером (ID/имена,
 * коннекции, формат). Упоминания в пояснениях — не нарушение.
 */
const NO_SECOND_PHRASE_BUILDER = {
  name: 'no-second-phrase-builder',
  description:
    'Фразу-представление отбора собирает единственный композер ' +
    '`lib/filter-phrase.ts` (ошибка d17a8bfd): второй словарь коннекторов ' +
    'И/ИЛИ/НЕ (`GROUP_SEPARATOR`), операторов под-выборки («в выборке»/…) или ' +
    'литерал «сортировка:» вне него запрещены — новое место обязано звать ' +
    '`composeFilterPhrase`.',
  pattern:
    /['"`]сортировка:|['"`](?:все условия|любое условие|в выборке|не в выборке|все в выборке)['"`]|^(?:export\s+)?const\s+GROUP_SEPARATOR\b/,
  // Словарь (`lib/locales/*`) хранит сами тексты — это не вторая сборка
  // фразы, поэтому из правила исключён (задача 3c9f23dc).
  include: (rel: string) => rel !== PHRASE_MODULE && !rel.startsWith('lib/locales/'),
  allow: (_rel: string, line: string) => isComment(line),
};

/** Файл общего трёхрежимного контрола «в иерархии» (задача 98d81a46). */
const HIERARCHY_CONTROL_MODULE = 'lib/filter-value.ts';

/**
 * Правило «трёхрежимный контрол „в иерархии“ — один, фабрика в filter-value»
 * (задача 98d81a46, ADR 421dc47d п.13).
 *
 * Подписи трёх режимов (`filterValue.label.byStrukture`/`byVsemLinks`/
 * `byVydelennymTipamSvyazey`) и объявление своей фабрики контрола вне
 * `lib/filter-value.ts` — признак ВТОРОГО переключателя: редактор условий и
 * карточка публикации (`dea01588`) обязаны звать общий
 * `buildFilterHierarchyControl`, иначе режимы/подписи разойдутся. Словарь
 * локали хранит сами тексты и правилом не считается.
 */
const NO_SECOND_HIERARCHY_CONTROL = {
  name: 'no-second-hierarchy-mode-control',
  description:
    'Трёхрежимный переключатель «в иерархии» (по структуре / по всем связям / ' +
    'по выбранным типам связей) и его подписи живут только в ' +
    'lib/filter-value.ts (`buildFilterHierarchyControl`): место зовёт фабрику, а ' +
    'не собирает свой переключатель/словарь (задача 98d81a46, ADR 421dc47d п.13).',
  pattern:
    /filterValue\.label\.(?:byStrukture|byVsemLinks|byVydelennymTipamSvyazey)|(?:function|const)\s+build\w*Hierarchy\w*Control\b/,
  include: (rel: string) => rel !== HIERARCHY_CONTROL_MODULE && !rel.startsWith('lib/locales/'),
  allow: (_rel: string, line: string) => isComment(line),
};

/**
 * Признак точки СБОРКИ фразы — вызов любого экспорта композера, собирающего
 * фразу (строка, токены раскраски, определение отбора) либо её узел/лист:
 *   • `composeFilterPhrase` / `composeFilterPhraseFromDefinition` — текстовая фраза;
 *   • `filterPhraseTokens` / `filterPhraseTokensFromDefinition` — токены (задача 58f77990);
 *   • `filterPhraseNodeTokens` — токены узла дерева;
 *   • `filterPhraseNode` / `filterPhraseLeaf` — текст узла/листа (экспортированные
 *     фрагменты; ошибка cca54310: вызов `filterPhraseNode()` с постороннего
 *     модуля оставлял сторож зелёным, хотя `filterPhraseNodeTokens()` в том же
 *     месте краснил — «вторая сборка фразы» проходила через фрагмент).
 * Вспомогательные экспорты сюда НЕ входят — это не сборка фразы:
 * `filterPhraseToken`/`filterPhraseValue` (подписи значений, их зовут виджеты
 * `lib/filter-value.ts`), `filterPhraseThoughtIds` (сбор id для догрузки имён),
 * `filterPhraseLeafCount` (счётчик условий в под-выборке),
 * `filterPhraseKeywordScopes`/`filterKeywordScopeLabel` (подписи областей),
 * `truncateFilterPhrase`/`truncateFilterName` (обрезка текста).
 */
const PHRASE_BUILDER_CALL =
  /(?:composeFilterPhrase|filterPhraseTokens|filterPhraseNodeTokens|filterPhraseNode(?![A-Za-z])|filterPhraseLeaf(?![A-Za-z]))\w*\s*\(/;

/**
 * Потребители композера в заданном корне — файлы, собирающие фразу вызовом
 * композера ({@link PHRASE_BUILDER_CALL}); сам модуль-композер исключён (его
 * внутренние вызовы фрагментов нарушением не считаются). В рабочем дереве их
 * ровно два: фабрика редактора и футер. Новое место обязано звать композер, а
 * не строить фразу само (ошибка d17a8bfd). Корень — параметр для
 * самопроверки на фикстурах.
 */
function phraseComposerCallersAt(root: string): string[] {
  const out: string[] = [];
  for (const abs of listSourceFiles(root)) {
    const rel = path.relative(root, abs).replace(/\\/g, '/');
    if (rel === PHRASE_MODULE) continue;
    if (PHRASE_BUILDER_CALL.test(fs.readFileSync(abs, 'utf8'))) out.push(rel);
  }
  return out.sort();
}

/** Потребители композера в рабочем дереве рендерера. */
function phraseComposerCallers(): string[] {
  return phraseComposerCallersAt(RENDERER_ROOT);
}

/** Читает модуль общего каркаса редактора. */
function readLib(file: string): string {
  return fs.readFileSync(path.join(RENDERER_ROOT, 'lib', file), 'utf8');
}

/* ------------------------------------------------------------------ *
 * Самопроверка: чистые функции и фикстурные кейсы.
 * ------------------------------------------------------------------ */

/** Позитив-мета: шаблон обязан присутствовать в тексте файла сторожа. */
interface PositiveCheck {
  name: string;
  pattern: RegExp;
  reason: string;
}

const POSITIVE_FIXTURE_CHECK: PositiveCheck = {
  name: 'fixture',
  pattern: /needle/,
  reason: 'шаблон не найден',
};

/** Фикстура во временном каталоге (удаляется после прогона кейса). */
function withFixture<T>(files: Readonly<Record<string, string>>, fn: (dir: string) => T): T {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-guard-builder-'));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const abs = path.join(dir, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content, 'utf8');
    }
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Одно нарушение правила в фикстуре. */
function violation(rule: string, file: string, line: number, text: string): GuardViolation {
  return { rule, file, line, text };
}

/** Правила большой фикстуры — порядок задаёт порядок нарушений в перечне. */
const allPlaces = (): boolean => true;

const BIG_FIXTURE_RULES: readonly GuardRule[] = [
  { ...NO_SECOND_MODEL, include: allPlaces },
  { ...NO_SECOND_MODEL_LITERAL, include: allPlaces },
  { ...NO_SECOND_CONVERTER, include: allPlaces },
  { ...NO_SECOND_OPERATOR_MATRIX, include: allPlaces },
  { ...NO_SECOND_OPERAND_SET, include: allPlaces },
  { ...NO_LOCAL_SPECIAL_SECTION, include: allPlaces },
  { ...NO_LOCAL_PILLS, include: allPlaces },
  { ...NO_STRIP_SORT_GATE },
  { ...NO_LEGACY_ID_OPERAND_LABEL, include: allPlaces },
  { ...NO_SECOND_PHRASE_BUILDER },
  { ...NO_SECOND_HIERARCHY_CONTROL, include: allPlaces },
];

const BIG_FIXTURE_FILES: Readonly<Record<string, string>> = {
  'lib/filter-builder.ts': [
    'const OPERAND_KIND_LABELS = {',
    "  id: 'Ссылка на мысль по id',",
    '};',
  ].join('\n'),
  'screens/fake/panel.ts': [
    'export interface ChronicleFilterState {',
    '  keywords: string;',
    '}',
    'export type FilterFakeState = {',
    '  keywords: string;',
    '};',
    'export function toDefinition(state: ChronicleFilterState): unknown {',
    '  return state;',
    '}',
    'const EVENT_OPERATOR_SETS = { occurred_at: ["gte"] };',
    'const ACTIVITY_OPERANDS = ["occurred_at", "action"];',
    'buildAuthorshipSection(ctx, {});',
    'function buildPill(value: string): HTMLElement {',
    "  const label = el('label', 'activity-pill');",
    '  return label;',
    '}',
    "const phraseTail = 'сортировка: ' + key;",
    'function buildOwnHierarchyControl() { return null; }',
  ].join('\n'),
  'canvas/focus-filter-strip.ts': [
    'if (!isFilterSort(sort)) return null; // свой гейт сортировок у исполнителя',
    'return readSavedSort(value); // чтение сортировки у исполнителя',
  ].join('\n'),
  'screens/fake/snapshot-panel.ts': [
    'const registry = await etn.propertyRegistry.list(networkId);',
    'buildFilterEditor({ data: { registry } });',
  ].join('\n'),
  'editor/publication-card.ts': [
    'const rows = await loadPropertyRows(networkId);',
    'putPropertyCatalogueRows(networkId, rows);',
  ].join('\n'),
};

/** Точный перечень нарушений живого справочника большой фикстуры (5). */
const REGISTRY_VIOLATIONS = [
  'screens/fake/snapshot-panel.ts: data.registry не из общего живого справочника lib/property-catalogue.ts',
  'screens/fake/snapshot-panel.ts: собственное чтение реестра свойств — снимок вместо живого справочника',
  'editor/publication-card.ts: рецепт не получает живой справочник',
  'editor/publication-card.ts: ревизия справочника на старте чтения не снимается (`propertyCatalogueRevision(networkId)`) — поздний ответ затрёт свежие данные',
  'editor/publication-card.ts: putPropertyCatalogueRows обязан получать sinceRevision (ревизию старта чтения)',
];

/** Точный перечень нарушений правил большой фикстуры (13). */
const ALL_FIXTURE_VIOLATIONS: readonly GuardViolation[] = [
  violation(
    'no-strip-sort-gate',
    'canvas/focus-filter-strip.ts',
    1,
    'if (!isFilterSort(sort)) return null; // свой гейт сортировок у исполнителя',
  ),
  violation(
    'no-strip-sort-gate',
    'canvas/focus-filter-strip.ts',
    2,
    'return readSavedSort(value); // чтение сортировки у исполнителя',
  ),
  violation(
    'no-legacy-id-operand-label',
    'lib/filter-builder.ts',
    2,
    "id: 'Ссылка на мысль по id',",
  ),
  violation(
    'no-second-criteria-model',
    'screens/fake/panel.ts',
    1,
    'export interface ChronicleFilterState {',
  ),
  violation(
    'no-second-criteria-model-literal',
    'screens/fake/panel.ts',
    4,
    'export type FilterFakeState = {',
  ),
  violation(
    'no-second-wire-converter',
    'screens/fake/panel.ts',
    7,
    'export function toDefinition(state: ChronicleFilterState): unknown {',
  ),
  violation(
    'no-second-operator-matrix',
    'screens/fake/panel.ts',
    10,
    'const EVENT_OPERATOR_SETS = { occurred_at: ["gte"] };',
  ),
  violation(
    'no-second-operand-set',
    'screens/fake/panel.ts',
    11,
    'const ACTIVITY_OPERANDS = ["occurred_at", "action"];',
  ),
  violation(
    'no-local-special-section',
    'screens/fake/panel.ts',
    12,
    'buildAuthorshipSection(ctx, {});',
  ),
  violation(
    'no-local-pill-element',
    'screens/fake/panel.ts',
    13,
    'function buildPill(value: string): HTMLElement {',
  ),
  violation(
    'no-local-pill-element',
    'screens/fake/panel.ts',
    14,
    "const label = el('label', 'activity-pill');",
  ),
  violation(
    'no-second-phrase-builder',
    'screens/fake/panel.ts',
    17,
    "const phraseTail = 'сортировка: ' + key;",
  ),
  violation(
    'no-second-hierarchy-mode-control',
    'screens/fake/panel.ts',
    18,
    'function buildOwnHierarchyControl() { return null; }',
  ),
];

/** Карточка публикации с живым справочником и ревизией старта чтения. */
const VALID_PUBLICATION_CARD = [
  'const sinceRevision = propertyCatalogueRevision(networkId);',
  'const rows = await propertyCatalogueWithSides(networkId);',
  'putPropertyCatalogueRows(networkId, rows, sinceRevision);',
].join('\n');

/** Модуль редактора, проверяющий и слушающий живой справочник. */
const VALID_FILTER_EDITOR_LIB = [
  'if (!isLivePropertyCatalogue(data.registry)) return;',
  'subscribePropertyCatalogue(opts.networkId, render);',
].join('\n');

/** Нарушения живого справочника на временной фикстуре. */
function catalogueViolations(
  places: readonly string[],
  files: Readonly<Record<string, string>>,
  readLibFile: (file: string) => string | null = () => null,
): string[] {
  return withFixture(files, (dir) => liveCatalogueViolations(dir, new Set(places), readLibFile));
}

/** Нарушения правил на временной фикстуре. */
function fixtureRuleViolations(
  files: Readonly<Record<string, string>>,
  rules: readonly GuardRule[],
): GuardViolation[] {
  return withFixture(files, (dir) => collectViolations(dir, [...rules]));
}

const SELF_CHECK_CASES: ReadonlyArray<{ name: string; run: () => void }> = [
  // --- живой справочник: большая фикстура и изолированные ветки ---
  {
    name: 'живой справочник: большая фикстура — точный перечень 5',
    run: () =>
      assert.deepEqual(
        catalogueViolations(['screens/fake/snapshot-panel.ts'], BIG_FIXTURE_FILES),
        REGISTRY_VIOLATIONS,
      ),
  },
  {
    name: 'живой справочник: чистые места, карточка и редактор — чисто',
    run: () =>
      assert.deepEqual(
        catalogueViolations(
          [
            'screens/activity/activity.ts',
            'screens/publications/recipe.ts',
            'screens/fake/panel.ts',
          ],
          {
            'screens/activity/activity.ts': 'buildFilterEditor({ data: { registry: new Map() } });\n',
            'screens/publications/recipe.ts': 'buildFilterEditor({ data: { registry: opts.registry } });\n',
            'screens/fake/panel.ts':
              'const rows = propertyCatalogueRows(networkId);\nbuildFilterEditor({ data: { registry: rows } });\n',
            'editor/publication-card.ts': VALID_PUBLICATION_CARD,
          },
          () => VALID_FILTER_EDITOR_LIB,
        ),
        [],
      ),
  },
  {
    name: 'живой справочник: место без операндов без пустого реестра — красный',
    run: () =>
      assert.deepEqual(
        catalogueViolations(
          ['screens/activity/activity.ts'],
          {
            'screens/activity/activity.ts': 'buildFilterEditor({ data: { registry } });\n',
            'editor/publication-card.ts': VALID_PUBLICATION_CARD,
          },
          () => VALID_FILTER_EDITOR_LIB,
        ),
        ['screens/activity/activity.ts: ожидался явный пустой реестр (место без операндов-свойств)'],
      ),
  },
  {
    name: 'живой справочник: место без операндов с непустым new Map(rows) — красный',
    run: () =>
      assert.deepEqual(
        catalogueViolations(
          ['screens/activity/activity.ts'],
          {
            'screens/activity/activity.ts': [
              '// пустая карта кэша не делает data.registry пустым',
              'const cache = new Map();',
              'buildFilterEditor({ data: { registry: new Map(rows) } });',
              '',
            ].join('\n'),
            'editor/publication-card.ts': VALID_PUBLICATION_CARD,
          },
          () => VALID_FILTER_EDITOR_LIB,
        ),
        ['screens/activity/activity.ts: ожидался явный пустой реестр (место без операндов-свойств)'],
      ),
  },
  {
    name: 'живой справочник: рецепт публикации без opts.registry — красный',
    run: () =>
      assert.deepEqual(
        catalogueViolations(
          ['screens/publications/recipe.ts'],
          {
            'screens/publications/recipe.ts':
              'buildFilterEditor({ data: { registry: propertyCatalogueRows(networkId) } });\n',
            'editor/publication-card.ts': VALID_PUBLICATION_CARD,
          },
          () => VALID_FILTER_EDITOR_LIB,
        ),
        ['screens/publications/recipe.ts: справочник обязан приходить параметром opts.registry'],
      ),
  },
  {
    name: 'живой справочник: снимок реестра вместо живого — красный',
    run: () =>
      assert.deepEqual(
        catalogueViolations(
          ['screens/fake/snapshot-panel.ts'],
          {
            'screens/fake/snapshot-panel.ts': BIG_FIXTURE_FILES['screens/fake/snapshot-panel.ts']!,
            'editor/publication-card.ts': VALID_PUBLICATION_CARD,
          },
          () => VALID_FILTER_EDITOR_LIB,
        ),
        [
          'screens/fake/snapshot-panel.ts: data.registry не из общего живого справочника lib/property-catalogue.ts',
          'screens/fake/snapshot-panel.ts: собственное чтение реестра свойств — снимок вместо живого справочника',
        ],
      ),
  },
  {
    name: 'живой справочник: место без чтения живого справочника — красный',
    run: () =>
      assert.deepEqual(
        catalogueViolations(
          ['screens/fake/panel.ts'],
          {
            'screens/fake/panel.ts': 'buildFilterEditor({ data: { registry } });\n',
            'editor/publication-card.ts': VALID_PUBLICATION_CARD,
          },
          () => VALID_FILTER_EDITOR_LIB,
        ),
        ['screens/fake/panel.ts: data.registry не из общего живого справочника lib/property-catalogue.ts'],
      ),
  },
  {
    name: 'живой справочник: ревизия без чтения справочника — красный',
    run: () =>
      assert.deepEqual(
        catalogueViolations(
          ['screens/fake/panel.ts'],
          {
            'screens/fake/panel.ts':
              'const sinceRevision = propertyCatalogueRevision(networkId);\n' +
              'buildFilterEditor({ data: { registry } });\n',
            'editor/publication-card.ts': VALID_PUBLICATION_CARD,
          },
          () => VALID_FILTER_EDITOR_LIB,
        ),
        ['screens/fake/panel.ts: data.registry не из общего живого справочника lib/property-catalogue.ts'],
      ),
  },
  {
    name: 'живой справочник: собственное чтение реестра — красный',
    run: () =>
      assert.deepEqual(
        catalogueViolations(
          ['screens/fake/snapshot-panel.ts'],
          {
            'screens/fake/snapshot-panel.ts':
              'const rows = propertyCatalogueRows(networkId);\n' +
              'const registry = await etn.propertyRegistry.list(networkId);\n',
            'editor/publication-card.ts': VALID_PUBLICATION_CARD,
          },
          () => VALID_FILTER_EDITOR_LIB,
        ),
        ['screens/fake/snapshot-panel.ts: собственное чтение реестра свойств — снимок вместо живого справочника'],
      ),
  },
  {
    name: 'живой справочник: карточка публикации не найдена — красный',
    run: () =>
      assert.deepEqual(catalogueViolations([], {}), [
        'editor/publication-card.ts: карточка публикации не найдена',
      ]),
  },
  {
    name: 'живой справочник: карточка без живого справочника — красный',
    run: () =>
      assert.deepEqual(
        catalogueViolations(
          [],
          {
            'editor/publication-card.ts': [
              'const sinceRevision = propertyCatalogueRevision(networkId);',
              'const rows = await loadPropertyRows(networkId);',
              'putPropertyCatalogueRows(networkId, rows, sinceRevision);',
            ].join('\n'),
          },
          () => VALID_FILTER_EDITOR_LIB,
        ),
        ['editor/publication-card.ts: рецепт не получает живой справочник'],
      ),
  },
  {
    name: 'живой справочник: карточка без ревизии старта чтения — красный',
    run: () =>
      assert.deepEqual(
        catalogueViolations(
          [],
          {
            'editor/publication-card.ts': [
              'const rows = await propertyCatalogueWithSides(networkId);',
              'putPropertyCatalogueRows(networkId, rows, sinceRevision);',
            ].join('\n'),
          },
          () => VALID_FILTER_EDITOR_LIB,
        ),
        [
          'editor/publication-card.ts: ревизия справочника на старте чтения не снимается ' +
            '(`propertyCatalogueRevision(networkId)`) — поздний ответ затрёт свежие данные',
        ],
      ),
  },
  {
    name: 'живой справочник: карточка без sinceRevision — красный',
    run: () =>
      assert.deepEqual(
        catalogueViolations(
          [],
          {
            'editor/publication-card.ts': [
              'const sinceRevision = propertyCatalogueRevision(networkId);',
              'const rows = await propertyCatalogueWithSides(networkId);',
              'putPropertyCatalogueRows(networkId, rows);',
            ].join('\n'),
          },
          () => VALID_FILTER_EDITOR_LIB,
        ),
        [
          'editor/publication-card.ts: putPropertyCatalogueRows обязан получать sinceRevision ' +
            '(ревизию старта чтения)',
        ],
      ),
  },
  {
    name: 'живой справочник: редактор без проверки живого справочника — красный',
    run: () =>
      assert.deepEqual(
        catalogueViolations(
          [],
          { 'editor/publication-card.ts': VALID_PUBLICATION_CARD },
          () => 'subscribePropertyCatalogue(opts.networkId, render);\n',
        ),
        ['lib/filter-editor.ts: нет проверки живого справочника у data.registry'],
      ),
  },
  {
    name: 'живой справочник: редактор без подписки на справочник — красный',
    run: () =>
      assert.deepEqual(
        catalogueViolations(
          [],
          { 'editor/publication-card.ts': VALID_PUBLICATION_CARD },
          () => 'if (!isLivePropertyCatalogue(data.registry)) return;\n',
        ),
        ['lib/filter-editor.ts: нет подписки на изменения общего справочника'],
      ),
  },
  // --- inline-правила словарей и сортировок ---
  {
    name: 'правило no-second-ops: копия словаря операторов — красный',
    run: () =>
      assert.deepEqual(
        fixtureRuleViolations({ 'screens/fake/panel.ts': 'const OPS_BY_TYPE = {};\n' }, [
          NO_SECOND_OPS,
        ]),
        [violation('no-second-ops', 'screens/fake/panel.ts', 1, 'const OPS_BY_TYPE = {};')],
      ),
  },
  {
    name: 'правило no-second-ops: словарь в конструкторе разрешён — чисто',
    run: () =>
      assert.deepEqual(
        fixtureRuleViolations({ 'lib/filter-builder.ts': 'const OPS_BY_TYPE = {};\n' }, [
          NO_SECOND_OPS,
        ]),
        [],
      ),
  },
  {
    name: 'правило no-second-author-labels: копия словаря авторства — красный',
    run: () =>
      assert.deepEqual(
        fixtureRuleViolations({ 'screens/fake/panel.ts': 'const AUTHOR_OP_LABELS = {};\n' }, [
          NO_SECOND_AUTHOR_LABELS,
        ]),
        [
          violation(
            'no-second-author-labels',
            'screens/fake/panel.ts',
            1,
            'const AUTHOR_OP_LABELS = {};',
          ),
        ],
      ),
  },
  {
    name: 'правило no-second-author-labels: словарь в конструкторе разрешён — чисто',
    run: () =>
      assert.deepEqual(
        fixtureRuleViolations({ 'lib/filter-builder.ts': 'const AUTHOR_OP_LABELS = {};\n' }, [
          NO_SECOND_AUTHOR_LABELS,
        ]),
        [],
      ),
  },
  {
    name: 'правило no-second-sort-set: второй набор сортировок — красный',
    run: () =>
      assert.deepEqual(
        fixtureRuleViolations(
          { 'screens/fake/panel.ts': "const FILTER_SORTS = ['alpha', 'created'];\n" },
          [NO_SECOND_SORT_SET],
        ),
        [
          violation(
            'no-second-sort-set',
            'screens/fake/panel.ts',
            1,
            "const FILTER_SORTS = ['alpha', 'created'];",
          ),
        ],
      ),
  },
  {
    name: 'правило no-second-sort-set: набор в конструкторе разрешён — чисто',
    run: () =>
      assert.deepEqual(
        fixtureRuleViolations(
          { 'lib/filter-builder.ts': "const FILTER_SORTS = ['alpha', 'created'];\n" },
          [NO_SECOND_SORT_SET],
        ),
        [],
      ),
  },
  {
    name: 'правило no-second-sort-options: сборка опций сортировки — красный',
    run: () =>
      assert.deepEqual(
        fixtureRuleViolations(
          { 'screens/fake/panel.ts': "for (const opt of ['alpha', 'created']) { void opt; }\n" },
          [NO_SECOND_SORT_OPTIONS],
        ),
        [
          violation(
            'no-second-sort-options',
            'screens/fake/panel.ts',
            1,
            "for (const opt of ['alpha', 'created']) { void opt; }",
          ),
        ],
      ),
  },
  {
    name: 'правило no-second-sort-options: сборка в конструкторе разрешена — чисто',
    run: () =>
      assert.deepEqual(
        fixtureRuleViolations(
          { 'lib/filter-builder.ts': "for (const opt of ['alpha', 'created']) { void opt; }\n" },
          [NO_SECOND_SORT_OPTIONS],
        ),
        [],
      ),
  },
  // --- правила состава отбора ---
  {
    name: 'правило no-second-operator-matrix: матрица операторов в экране — красный',
    run: () =>
      assert.deepEqual(
        fixtureRuleViolations(
          { 'screens/fake/panel.ts': 'const EVENT_OPERATOR_SETS = { occurred_at: ["gte"] };\n' },
          [NO_SECOND_OPERATOR_MATRIX],
        ),
        [
          violation(
            'no-second-operator-matrix',
            'screens/fake/panel.ts',
            1,
            'const EVENT_OPERATOR_SETS = { occurred_at: ["gte"] };',
          ),
        ],
      ),
  },
  {
    name: 'правило no-second-operator-matrix: в lib/ не проверяется — чисто',
    run: () =>
      assert.deepEqual(
        fixtureRuleViolations(
          { 'lib/fake.ts': 'const EVENT_OPERATOR_SETS = { occurred_at: ["gte"] };\n' },
          [NO_SECOND_OPERATOR_MATRIX],
        ),
        [],
      ),
  },
  {
    name: 'правило no-second-operand-set: набор операндов в экране — красный',
    run: () =>
      assert.deepEqual(
        fixtureRuleViolations(
          { 'screens/fake/panel.ts': 'const ACTIVITY_OPERANDS = ["occurred_at", "action"];\n' },
          [NO_SECOND_OPERAND_SET],
        ),
        [
          violation(
            'no-second-operand-set',
            'screens/fake/panel.ts',
            1,
            'const ACTIVITY_OPERANDS = ["occurred_at", "action"];',
          ),
        ],
      ),
  },
  {
    name: 'правило no-second-operand-set: в lib/ не проверяется — чисто',
    run: () =>
      assert.deepEqual(
        fixtureRuleViolations(
          { 'lib/fake.ts': 'const ACTIVITY_OPERANDS = ["occurred_at", "action"];\n' },
          [NO_SECOND_OPERAND_SET],
        ),
        [],
      ),
  },
  {
    name: 'правило no-second-criteria-model: своя модель состояния — красный',
    run: () =>
      assert.deepEqual(
        fixtureRuleViolations(
          {
            'screens/fake/panel.ts':
              'export interface ChronicleFilterState {\n  keywords: string;\n}\n',
          },
          [NO_SECOND_MODEL],
        ),
        [
          violation(
            'no-second-criteria-model',
            'screens/fake/panel.ts',
            1,
            'export interface ChronicleFilterState {',
          ),
        ],
      ),
  },
  {
    name: 'правило no-second-criteria-model: extends FilterCriteriaState разрешён — чисто',
    run: () =>
      assert.deepEqual(
        fixtureRuleViolations(
          {
            'screens/fake/panel.ts':
              'export interface ActivityFilterState extends FilterCriteriaState {\n  keywords: string;\n}\n',
          },
          [NO_SECOND_MODEL],
        ),
        [],
      ),
  },
  {
    name: 'правило no-second-criteria-model: обёртка-делегат разрешена — чисто',
    run: () =>
      assert.deepEqual(
        fixtureRuleViolations(
          {
            'screens/thought-type/filter-dialog-pure.ts':
              'export interface SearchOptions {\n  keywords: string;\n}\n',
          },
          [NO_SECOND_MODEL],
        ),
        [],
      ),
  },
  {
    name: 'правило no-second-criteria-model: вне мест применения не проверяется — чисто',
    run: () =>
      assert.deepEqual(
        fixtureRuleViolations(
          {
            'lib/fake.ts': 'export interface ChronicleFilterState {\n  keywords: string;\n}\n',
          },
          [NO_SECOND_MODEL],
        ),
        [],
      ),
  },
  {
    name: 'правило no-second-criteria-model-literal: модельный type — красный',
    run: () =>
      assert.deepEqual(
        fixtureRuleViolations(
          {
            'screens/fake/panel.ts':
              'export type FilterFakeState = {\n  keywords: string;\n};\n',
          },
          [NO_SECOND_MODEL_LITERAL],
        ),
        [
          violation(
            'no-second-criteria-model-literal',
            'screens/fake/panel.ts',
            1,
            'export type FilterFakeState = {',
          ),
        ],
      ),
  },
  {
    name: 'правило no-second-criteria-model-literal: в lib/ не проверяется — чисто',
    run: () =>
      assert.deepEqual(
        fixtureRuleViolations(
          {
            'lib/fake.ts': 'export type FilterFakeState = {\n  keywords: string;\n};\n',
          },
          [NO_SECOND_MODEL_LITERAL],
        ),
        [],
      ),
  },
  {
    name: 'правило no-second-wire-converter: свой конвертер в экране — красный',
    run: () =>
      assert.deepEqual(
        fixtureRuleViolations(
          {
            'screens/fake/panel.ts':
              'export function toDefinition(state: ChronicleFilterState): unknown {\n  return state;\n}\n',
          },
          [NO_SECOND_CONVERTER],
        ),
        [
          violation(
            'no-second-wire-converter',
            'screens/fake/panel.ts',
            1,
            'export function toDefinition(state: ChronicleFilterState): unknown {',
          ),
        ],
      ),
  },
  {
    name: 'правило no-second-wire-converter: обёртка-делегат разрешена — чисто',
    run: () =>
      assert.deepEqual(
        fixtureRuleViolations(
          {
            'screens/thought-type/filter-dialog-pure.ts':
              'export function parseChronicleCriteria(text: string) {\n  return text;\n}\n',
          },
          [NO_SECOND_CONVERTER],
        ),
        [],
      ),
  },
  {
    name: 'правило no-second-wire-converter: вне мест применения не проверяется — чисто',
    run: () =>
      assert.deepEqual(
        fixtureRuleViolations(
          {
            'lib/fake.ts':
              'export function toDefinition(state: unknown) {\n  return state;\n}\n',
          },
          [NO_SECOND_CONVERTER],
        ),
        [],
      ),
  },
  // --- исполнитель отбора, спец-секции, пилюли, подпись id ---
  {
    name: 'правило no-strip-sort-gate: гейт сортировок у исполнителя — красный',
    run: () =>
      assert.deepEqual(
        fixtureRuleViolations(
          { 'canvas/focus-filter-strip.ts': 'if (!isFilterSort(sort)) return null;\n' },
          [NO_STRIP_SORT_GATE],
        ),
        [
          violation(
            'no-strip-sort-gate',
            'canvas/focus-filter-strip.ts',
            1,
            'if (!isFilterSort(sort)) return null;',
          ),
        ],
      ),
  },
  {
    name: 'правило no-strip-sort-gate: упоминание в комментарии разрешено — чисто',
    run: () =>
      assert.deepEqual(
        fixtureRuleViolations(
          {
            'canvas/focus-filter-strip.ts':
              '// пояснение: isFilterSort читает сервер из определения отбора\n',
          },
          [NO_STRIP_SORT_GATE],
        ),
        [],
      ),
  },
  {
    name: 'правило no-strip-sort-gate: другой файл не проверяется — чисто',
    run: () =>
      assert.deepEqual(
        fixtureRuleViolations(
          { 'screens/fake/panel.ts': 'if (!isFilterSort(sort)) return null;\n' },
          [NO_STRIP_SORT_GATE],
        ),
        [],
      ),
  },
  {
    name: 'правило no-local-special-section: бывшая спец-секция в месте — красный',
    run: () =>
      assert.deepEqual(
        fixtureRuleViolations(
          { 'screens/activity/activity.ts': 'buildAuthorshipSection(ctx, {});\n' },
          [NO_LOCAL_SPECIAL_SECTION],
        ),
        [
          violation(
            'no-local-special-section',
            'screens/activity/activity.ts',
            1,
            'buildAuthorshipSection(ctx, {});',
          ),
        ],
      ),
  },
  {
    name: 'правило no-local-special-section: вне мест редактора — чисто',
    run: () =>
      assert.deepEqual(
        fixtureRuleViolations(
          { 'screens/fake/panel.ts': 'buildAuthorshipSection(ctx, {});\n' },
          [NO_LOCAL_SPECIAL_SECTION],
        ),
        [],
      ),
  },
  {
    name: 'правило no-local-pill-element: своя сборка пилюль в экране — красный',
    run: () =>
      assert.deepEqual(
        fixtureRuleViolations(
          { 'screens/fake/panel.ts': 'function buildPill(value: string): HTMLElement {\n' },
          [NO_LOCAL_PILLS],
        ),
        [
          violation(
            'no-local-pill-element',
            'screens/fake/panel.ts',
            1,
            'function buildPill(value: string): HTMLElement {',
          ),
        ],
      ),
  },
  {
    name: 'правило no-local-pill-element: вне экранов не проверяется — чисто',
    run: () =>
      assert.deepEqual(
        fixtureRuleViolations(
          { 'lib/fake.ts': 'function buildPill(value: string): HTMLElement {\n' },
          [NO_LOCAL_PILLS],
        ),
        [],
      ),
  },
  {
    name: 'правило no-legacy-id-operand-label: старая подпись в конструкторе — красный',
    run: () =>
      assert.deepEqual(
        fixtureRuleViolations(
          {
            'lib/filter-builder.ts': [
              'const OPERAND_KIND_LABELS = {',
              "  id: 'Ссылка на мысль по id',",
              '};',
            ].join('\n'),
          },
          [NO_LEGACY_ID_OPERAND_LABEL],
        ),
        [
          violation(
            'no-legacy-id-operand-label',
            'lib/filter-builder.ts',
            2,
            "id: 'Ссылка на мысль по id',",
          ),
        ],
      ),
  },
  {
    name: 'правило no-legacy-id-operand-label: вне конструктора — чисто',
    run: () =>
      assert.deepEqual(
        fixtureRuleViolations(
          {
            'screens/fake/panel.ts': [
              'const OPERAND_KIND_LABELS = {',
              "  id: 'Ссылка на мысль по id',",
              '};',
            ].join('\n'),
          },
          [NO_LEGACY_ID_OPERAND_LABEL],
        ),
        [],
      ),
  },
  // --- композер фразы и контрол «в иерархии» ---
  {
    name: 'правило no-second-phrase-builder: второй литерал фразы — красный',
    run: () =>
      assert.deepEqual(
        fixtureRuleViolations(
          { 'screens/fake/panel.ts': "const phraseTail = 'сортировка: ' + key;\n" },
          [NO_SECOND_PHRASE_BUILDER],
        ),
        [
          violation(
            'no-second-phrase-builder',
            'screens/fake/panel.ts',
            1,
            "const phraseTail = 'сортировка: ' + key;",
          ),
        ],
      ),
  },
  {
    name: 'правило no-second-phrase-builder: упоминание в комментарии разрешено — чисто',
    run: () =>
      assert.deepEqual(
        fixtureRuleViolations(
          {
            'screens/fake/panel.ts':
              "// пояснение: литерал 'сортировка:' в комментарии безопасен\n",
          },
          [NO_SECOND_PHRASE_BUILDER],
        ),
        [],
      ),
  },
  {
    name: 'правило no-second-phrase-builder: композер и локали не проверяются — чисто',
    run: () =>
      assert.deepEqual(
        fixtureRuleViolations(
          {
            'lib/filter-phrase.ts': "const phraseTail = 'сортировка: ' + key;\n",
            'lib/locales/ru.ts': "export const tail = 'сортировка:';\n",
          },
          [NO_SECOND_PHRASE_BUILDER],
        ),
        [],
      ),
  },
  {
    name: 'правило no-second-hierarchy-mode-control: своя фабрика — красный',
    run: () =>
      assert.deepEqual(
        fixtureRuleViolations(
          { 'screens/fake/panel.ts': 'function buildOwnHierarchyControl() { return null; }\n' },
          [NO_SECOND_HIERARCHY_CONTROL],
        ),
        [
          violation(
            'no-second-hierarchy-mode-control',
            'screens/fake/panel.ts',
            1,
            'function buildOwnHierarchyControl() { return null; }',
          ),
        ],
      ),
  },
  {
    name: 'правило no-second-hierarchy-mode-control: комментарий разрешён — чисто',
    run: () =>
      assert.deepEqual(
        fixtureRuleViolations(
          {
            'screens/fake/panel.ts': '// пояснение: filterValue.label.byStrukture в комментарии\n',
          },
          [NO_SECOND_HIERARCHY_CONTROL],
        ),
        [],
      ),
  },
  {
    name: 'правило no-second-hierarchy-mode-control: filter-value и локали — чисто',
    run: () =>
      assert.deepEqual(
        fixtureRuleViolations(
          {
            'lib/filter-value.ts': 'filterValue.label.byStrukture();\n',
            'lib/locales/ru.ts': "export const label = 'filterValue.label.byStrukture';\n",
          },
          [NO_SECOND_HIERARCHY_CONTROL],
        ),
        [],
      ),
  },
  // --- большая фикстура правил: точный перечень 13 ---
  {
    name: 'правила: большая фикстура — точный перечень 13',
    run: () =>
      assert.deepEqual(
        withFixture(BIG_FIXTURE_FILES, (dir) => collectViolations(dir, [...BIG_FIXTURE_RULES])),
        ALL_FIXTURE_VIOLATIONS,
      ),
  },
  // --- потребители композера фразы ---
  {
    name: 'phraseComposerCallersAt: потребители и вызовы фрагментов — в списке',
    run: () =>
      assert.deepEqual(
        withFixture(
          {
            'lib/filter-phrase.ts': [
              'export function filterPhraseLeaf(node) { return String(node); }',
              'export function filterPhraseNode(node) { return filterPhraseLeaf(node); }',
            ].join('\n'),
            'screens/fake/footer.ts': 'composeFilterPhrase(state, ctx);\n',
            'screens/fake/own-phrase.ts': 'filterPhraseNode(node, ctx);\n',
            'screens/fake/own-leaf.ts': 'filterPhraseLeaf(leaf, ctx);\n',
            'screens/fake/value-widget.ts': [
              'filterPhraseValue(leaf, ctx);',
              'filterPhraseLeafCount(tree);',
            ].join('\n'),
          },
          (dir) => phraseComposerCallersAt(dir),
        ),
        ['screens/fake/footer.ts', 'screens/fake/own-leaf.ts', 'screens/fake/own-phrase.ts'],
      ),
  },
  {
    name: 'phraseComposerCallersAt: только композер и вспомогательные — чисто',
    run: () =>
      assert.deepEqual(
        withFixture(
          {
            'lib/filter-phrase.ts': [
              'export function filterPhraseLeaf(node) { return String(node); }',
              'export function filterPhraseNode(node) { return filterPhraseLeaf(node); }',
            ].join('\n'),
            'screens/fake/value-widget.ts': [
              'filterPhraseValue(leaf, ctx);',
              'filterPhraseLeafCount(tree);',
            ].join('\n'),
          },
          (dir) => phraseComposerCallersAt(dir),
        ),
        [],
      ),
  },
  // --- помощники самопроверки ---
  {
    name: 'позитив-мета: шаблон найден — чисто',
    run: () => assert.deepEqual(positiveCheckViolations([POSITIVE_FIXTURE_CHECK], 'needle'), []),
  },
  {
    name: 'позитив-мета: шаблон не найден — красный',
    run: () =>
      assert.deepEqual(positiveCheckViolations([POSITIVE_FIXTURE_CHECK], 'other'), [
        'fixture: шаблон не найден',
      ]),
  },
  {
    name: 'счётчик проверок: проверка выполнена — чисто',
    run: () => assert.deepEqual(assertionCountViolations('fixture', 0, 1), []),
  },
  {
    name: 'счётчик проверок: нулевое число проверок — красный',
    run: () =>
      assert.deepEqual(assertionCountViolations('fixture', 0, 0), [
        'кейс самопроверки «fixture» не выполнил ни одной проверки',
      ]),
  },
  {
    name: 'счётчик проверок: тело кейса — no-op — красный',
    run: () => {
      const noopCase = { name: 'fixture-noop', run: (): void => {} };
      const before = selfCheckAssertions;
      noopCase.run();
      assert.deepEqual(assertionCountViolations(noopCase.name, before, selfCheckAssertions), [
        'кейс самопроверки «fixture-noop» не выполнил ни одной проверки',
      ]);
    },
  },
  {
    name: 'линия кейсов: пустая линия',
    run: () =>
      assert.deepEqual(caseLineViolations('fixtureLine', [], [{ name: 'fixture-a' }]), [
        'линия fixtureLine пуста — перечень кейсов не сокращается до нуля',
      ]),
  },
  {
    name: 'линия кейсов: пустая линия без кейсов',
    run: () =>
      assert.deepEqual(caseLineViolations('fixtureLine', [], []), [
        'линия fixtureLine пуста — перечень кейсов не сокращается до нуля',
      ]),
  },
  {
    name: 'линия кейсов: строка линии без кейса',
    run: () =>
      assert.deepEqual(
        caseLineViolations('fixtureLine', ['fixture-a', 'fixture-b'], [{ name: 'fixture-a' }]),
        ['fixture-b: кейс линии fixtureLine снят'],
      ),
  },
  {
    name: 'линия кейсов: кейс вне линии',
    run: () =>
      assert.deepEqual(
        caseLineViolations(
          'fixtureLine',
          ['fixture-a'],
          [{ name: 'fixture-a' }, { name: 'fixture-b' }],
        ),
        ['fixture-b: кейса нет в линии fixtureLine'],
      ),
  },
  {
    name: 'линия кейсов: согласована',
    run: () =>
      assert.deepEqual(caseLineViolations('fixtureLine', ['fixture-a'], [{ name: 'fixture-a' }]), []),
  },
];

/**
 * Базовая линия имён кейсов самопроверки: снимок таблицы `SELF_CHECK_CASES`.
 * Строка сокращается только вместе с кейсом; новый кейс заводится вместе со
 * строкой линии. Снятие строки линии вместе с кейсом краснит якорь скелета и
 * тексты `it` (точный список границ — в шапке файла).
 */
const SELF_CHECK_BASELINE: readonly string[] = [
  'живой справочник: большая фикстура — точный перечень 5',
  'живой справочник: чистые места, карточка и редактор — чисто',
  'живой справочник: место без операндов без пустого реестра — красный',
  'живой справочник: место без операндов с непустым new Map(rows) — красный',
  'живой справочник: рецепт публикации без opts.registry — красный',
  'живой справочник: снимок реестра вместо живого — красный',
  'живой справочник: место без чтения живого справочника — красный',
  'живой справочник: ревизия без чтения справочника — красный',
  'живой справочник: собственное чтение реестра — красный',
  'живой справочник: карточка публикации не найдена — красный',
  'живой справочник: карточка без живого справочника — красный',
  'живой справочник: карточка без ревизии старта чтения — красный',
  'живой справочник: карточка без sinceRevision — красный',
  'живой справочник: редактор без проверки живого справочника — красный',
  'живой справочник: редактор без подписки на справочник — красный',
  'правило no-second-ops: копия словаря операторов — красный',
  'правило no-second-ops: словарь в конструкторе разрешён — чисто',
  'правило no-second-author-labels: копия словаря авторства — красный',
  'правило no-second-author-labels: словарь в конструкторе разрешён — чисто',
  'правило no-second-sort-set: второй набор сортировок — красный',
  'правило no-second-sort-set: набор в конструкторе разрешён — чисто',
  'правило no-second-sort-options: сборка опций сортировки — красный',
  'правило no-second-sort-options: сборка в конструкторе разрешена — чисто',
  'правило no-second-operator-matrix: матрица операторов в экране — красный',
  'правило no-second-operator-matrix: в lib/ не проверяется — чисто',
  'правило no-second-operand-set: набор операндов в экране — красный',
  'правило no-second-operand-set: в lib/ не проверяется — чисто',
  'правило no-second-criteria-model: своя модель состояния — красный',
  'правило no-second-criteria-model: extends FilterCriteriaState разрешён — чисто',
  'правило no-second-criteria-model: обёртка-делегат разрешена — чисто',
  'правило no-second-criteria-model: вне мест применения не проверяется — чисто',
  'правило no-second-criteria-model-literal: модельный type — красный',
  'правило no-second-criteria-model-literal: в lib/ не проверяется — чисто',
  'правило no-second-wire-converter: свой конвертер в экране — красный',
  'правило no-second-wire-converter: обёртка-делегат разрешена — чисто',
  'правило no-second-wire-converter: вне мест применения не проверяется — чисто',
  'правило no-strip-sort-gate: гейт сортировок у исполнителя — красный',
  'правило no-strip-sort-gate: упоминание в комментарии разрешено — чисто',
  'правило no-strip-sort-gate: другой файл не проверяется — чисто',
  'правило no-local-special-section: бывшая спец-секция в месте — красный',
  'правило no-local-special-section: вне мест редактора — чисто',
  'правило no-local-pill-element: своя сборка пилюль в экране — красный',
  'правило no-local-pill-element: вне экранов не проверяется — чисто',
  'правило no-legacy-id-operand-label: старая подпись в конструкторе — красный',
  'правило no-legacy-id-operand-label: вне конструктора — чисто',
  'правило no-second-phrase-builder: второй литерал фразы — красный',
  'правило no-second-phrase-builder: упоминание в комментарии разрешено — чисто',
  'правило no-second-phrase-builder: композер и локали не проверяются — чисто',
  'правило no-second-hierarchy-mode-control: своя фабрика — красный',
  'правило no-second-hierarchy-mode-control: комментарий разрешён — чисто',
  'правило no-second-hierarchy-mode-control: filter-value и локали — чисто',
  'правила: большая фикстура — точный перечень 13',
  'phraseComposerCallersAt: потребители и вызовы фрагментов — в списке',
  'phraseComposerCallersAt: только композер и вспомогательные — чисто',
  'позитив-мета: шаблон найден — чисто',
  'позитив-мета: шаблон не найден — красный',
  'счётчик проверок: проверка выполнена — чисто',
  'счётчик проверок: нулевое число проверок — красный',
  'счётчик проверок: тело кейса — no-op — красный',
  'линия кейсов: пустая линия',
  'линия кейсов: пустая линия без кейсов',
  'линия кейсов: строка линии без кейса',
  'линия кейсов: кейс вне линии',
  'линия кейсов: согласована',
];

/**
 * Линия кейсов самопроверки: пустая линия, снятый кейс и кейс вне линии —
 * красный. Проверка двусторонняя (образец — `guard-keymap-registry`,
 * `caseLineViolations`): линия — снимок таблицы кейсов.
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

/**
 * Счётчик проверок: кейс самопроверки обязан выполнить хотя бы одну проверку.
 * Пустой `run()` (снятый ассерт при живом имени кейса) — красный.
 */
function assertionCountViolations(caseName: string, before: number, after: number): string[] {
  if (after > before) return [];
  return [`кейс самопроверки «${caseName}» не выполнил ни одной проверки`];
}

/** Нарушения позитивов-мета по переданному тексту файла сторожа. */
function positiveCheckViolations(checks: readonly PositiveCheck[], source: string): string[] {
  return checks
    .filter((check) => !check.pattern.test(source))
    .map((check) => `${check.name}: ${check.reason}`);
}

/** Линии включения по данным и таблица самопроверки не пусты. */
function assertNonEmptyLines(): void {
  assert.ok(EDITOR_PLACE_FILES.size > 0, 'линия EDITOR_PLACE_FILES пуста');
  assert.ok(DISCOVERED_PLACES.size > 0, 'линия DISCOVERED_PLACES пуста');
  assert.ok(SELF_CHECK_CASES.length > 0, 'таблица SELF_CHECK_CASES пуста');
  assert.ok(SELF_CHECK_BASELINE.length > 0, 'линия SELF_CHECK_BASELINE пуста');
  assert.ok(GUARD_POSITIVE_CHECKS.length > 0, 'таблица GUARD_POSITIVE_CHECKS пуста');
  assert.ok(GUARD_POSITIVE_BASELINE.length > 0, 'линия GUARD_POSITIVE_BASELINE пуста');
}

describe('guard: условия отбора строятся только общим конструктором', () => {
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

  it('самопроверка логики сторожа', () => {
    for (const probe of SELF_CHECK_CASES) {
      const before = selfCheckAssertions;
      try {
        probe.run();
      } catch (error) {
        assert.fail(`кейс самопроверки «${probe.name}»: ${(error as Error).message}`);
      }
      const assertionViolations = assertionCountViolations(probe.name, before, selfCheckAssertions);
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

  it('второй словарь операторов (OPS_BY_TYPE) вне lib/filter-builder.ts запрещён', () => {
    assertGuardClean(RENDERER_ROOT, [NO_SECOND_OPS]);
  });

  it('второй словарь операторов авторства (AUTHOR_OP_LABELS) вне lib/filter-builder.ts запрещён', () => {
    assertGuardClean(RENDERER_ROOT, [NO_SECOND_AUTHOR_LABELS]);
  });

  it('второй набор сортировок отбора вне lib/filter-builder.ts запрещён', () => {
    assertGuardClean(RENDERER_ROOT, [NO_SECOND_SORT_SET, NO_SECOND_SORT_OPTIONS]);
  });

  it('второй словарь состава отбора из реестра (@etn/shared) запрещён', () => {
    assertGuardClean(RENDERER_ROOT, [NO_SECOND_OPERATOR_MATRIX, NO_SECOND_OPERAND_SET]);
  });

  it('вторая модель состояния отбора в экранах запрещена', () => {
    assertGuardClean(RENDERER_ROOT, [NO_SECOND_MODEL, NO_SECOND_MODEL_LITERAL]);
  });

  it('второй конвертер/парсер отбора в экранах запрещён', () => {
    assertGuardClean(RENDERER_ROOT, [NO_SECOND_CONVERTER]);
  });

  it('исполнитель отбора не ведёт своего мнения о сортировках (ADR 23fab347)', () => {
    // Полоса отборов — ИСПОЛНИТЕЛЬ, а не второй конструктор: она не фильтрует
    // состав сортировок и не подменяет сохранённую (ADR «условия отбора строит
    // один конструктор…», запрет «фильтровать состав сортировок на стороне
    // исполнителя»). Сохранённую сортировку (плоскую пару или `ast.sort`, в т.ч.
    // по свойству реестра) читает сервер из определения отбора — полоса не
    // разбирает её и не передаёт в тело `run`. Прежний свой гейт `isFilterSort`
    // с деградацией к `alpha` и сообщением «неподдерживаемое значение» молча
    // терял сортировки (ошибки 33a3e285/119b314f, задача 46eba874).
    //
    // ВНИМАНИЕ: правило ловит и `readSavedSort` (замечание независимой проверки
    // коммита c888c4c2: `return readSavedSort(value)` в полосе оставлял сторож
    // зелёным). Упоминания в комментариях допущены осознанно.
    assertGuardClean(RENDERER_ROOT, [NO_STRIP_SORT_GATE]);
  });

  it('место применения не строит бывших спец-секций отбора (ADR fc23f9c1)', () => {
    assertGuardClean(RENDERER_ROOT, [NO_LOCAL_SPECIAL_SECTION]);
  });

  it('своя сборка флажков-пилюль словаря в экране запрещена', () => {
    assertGuardClean(RENDERER_ROOT, [NO_LOCAL_PILLS]);
  });

  it('флажок-пилюля словаря строится с применённым отбором (ошибка 83f6028e)', () => {
    // Обратная сторона правила выше: сам каркас обязан строить флажок из
    // модели. Экранов «Событий» теперь много на один каркас, а поведение у
    // них одно — начальное состояние флажка читается из состояния отбора.
    const src = readLib('filter-form.ts');
    const builder =
      /export function buildPillGroupSection[\s\S]*?\n\}/.exec(src)?.[0] ?? '';
    assert.notEqual(builder, '', 'buildPillGroupSection обязан жить в lib/filter-form.ts');
    assert.match(
      builder,
      /\.checked\s*=\s*opts\.get\(\)/,
      'флажок обязан создаваться со значением из модели (`input.checked = opts.get()…`): ' +
        'иначе применённый отбор скрыт от пользователя и пустая лента выглядит как ' +
        'потеря событий (ошибка 83f6028e)',
    );
  });

  it('места применения монтируют единый редактор (авто-обнаружение новых мест)', () => {
    // Новое место не вписывается руками: любой файл с `buildFilterEditor(`
    // становится местом и попадает под правила. Проверяем, что механизм
    // обнаружения находит все известные места и не «протух» (требование 73a84029).
    const discovered = [...DISCOVERED_PLACES].sort();
    const expected = [...EDITOR_PLACE_FILES].sort();
    // Независимое чтение реального дерева (свой обход и своя регулярка) сверяется
    // с общим чтением: подмена общего чтения фикстурой краснит равенством.
    const independent = new Set<string>();
    for (const abs of listSourceFiles(RENDERER_ROOT)) {
      const rel = path.relative(RENDERER_ROOT, abs).replace(/\\/g, '/');
      if (rel.startsWith('lib/') || rel.startsWith('tests/')) continue;
      if (/buildFilterEditor\s*\(/.test(fs.readFileSync(abs, 'utf8'))) independent.add(rel);
    }
    assert.deepEqual(
      [...independent].sort(),
      discovered,
      'независимое чтение мест монтирования совпадает с общим чтением',
    );
    assert.deepEqual(
      discovered,
      expected,
      `авто-обнаружение мест разошлось с известным набором: ` +
        `найдено [${discovered.join(', ')}], ожидалось [${expected.join(', ')}]`,
    );
  });

  it('места монтажа редактора читают живой справочник свойств (6d25c224)', () => {
    // Источник `data.registry` у каждого места обязан быть ЖИВЫМ справочником
    // (`lib/property-catalogue.ts`), а не собственным снимком реестра: иначе
    // создание/переименование/удаление свойства сети не видно в уже открытой
    // панели до перезапуска клиента (ошибка 6d25c224). Пустая карта допустима
    // только там, где профиль места не отбирает по свойствам; новое место
    // обязано либо читать общий справочник, либо быть вписано с обоснованием.
    const violations = liveCatalogueViolations(
      RENDERER_ROOT,
      DISCOVERED_PLACES,
      (file) => fs.readFileSync(path.join(RENDERER_ROOT, 'lib', file), 'utf8'),
    );
    assert.deepEqual(violations, [], violations.join('\n'));
  });

  it('каркас редактора собирает дерево, сортировку, футер и диагностику из общих модулей', () => {
    // Положительная сторона: общий каркас обязан нести все части редактора —
    // иначе место соберёт свою разметку или потеряет переход «исправить» молча
    // (требования ca905fbc «Футер», 0fd1dc5d «Диагностика строк»).
    const editor = readLib('filter-editor.ts');
    assert.match(editor, /buildFilterTree\(\{/, 'редактор собирает дерево условий каркасом');
    assert.match(editor, /buildFilterFooter\(\{/, 'редактор собирает футер каркасом');
    assert.match(
      editor,
      /mergeFilterIssues\(|constructorFilterIssues\(/,
      'редактор сводит общий список диагностики (ядро + проверки конструктора)',
    );
  });

  it('состав операндов/операторов берётся из реестра @etn/shared, а не из места', () => {
    // Положительная сторона правила «дублирующие словари запрещены»: состав
    // редактора читается из реестра профилей, а не объявляется в местах.
    const tree = readLib('filter-tree.ts');
    assert.match(tree, /filterProfileOperands\(/, 'операнды — из реестра профилей');
    assert.match(tree, /filterProfileOperators\(/, 'операторы — из реестра профилей');
    const builder = readLib('filter-builder.ts');
    assert.match(builder, /getFilterProfile\(/, 'реестр профилей — общий источник состава');
  });

  it('лист вне профиля отсекается общим правилом splitLeavesByProfile (16899243)', () => {
    // Правило «лист вне профиля» (коммит 30e42f35): миграция плоского пресета
    // пропускает лишь листья, чей операнд И оператор допустимы профилем точки
    // применения (реестр @etn/shared). Пропажа правила вернёт `VALIDATION_ERROR`
    // на ленте «Событий» (например, `user is_empty`).
    const builder = readLib('filter-builder.ts');
    assert.match(builder, /function splitLeavesByProfile\(/, 'правило обязано жить в конструкторе');
    assert.match(
      builder,
      /splitLeavesByProfile\(candidates, 'events'\)/,
      'компилятор «Событий» обязан отсекать листья вне профиля «события»',
    );
    const body = /function splitLeavesByProfile[\s\S]*?\n\}/.exec(builder)?.[0] ?? '';
    assert.notEqual(body, '', 'тело splitLeavesByProfile не найдено');
    assert.match(body, /filterProfileOperands\(/, 'профиль определяет допустимые операнды');
    assert.match(body, /filterProfileOperators\(/, 'профиль определяет допустимые операторы');
  });

  it('операнд id подписан «Мысль» и допускает «в иерархии»/«не в иерархии» (a577875b)', async () => {
    // Положительная сторона решения заказчика 2026-10-14: служебная подпись
    // «Ссылка на мысль по id» заменена на «Мысль» (ID пользователь не видит), а
    // операнд несёт иерархические операторы — их состав даёт реестр @etn/shared.
    const builder = await import('../src/renderer/lib/filter-builder.js');
    assert.equal(
      builder.OPERAND_KIND_LABELS['id'],
      'Мысль',
      'операнд id обязан подписываться «Мысль» — служебная подпись вида условия в UI недопустима',
    );
    assert.equal(builder.astOperatorLabel('in_hierarchy'), 'в иерархии');
    assert.equal(builder.astOperatorLabel('not_in_hierarchy'), 'не в иерархии');
    const idOps = builder.filterProfileOperators('thoughts', 'id');
    for (const op of ['eq', 'ne', 'in', 'not_in', 'in_hierarchy', 'not_in_hierarchy'] as const) {
      assert.ok(idOps.includes(op), `операнд «Мысль» обязан нести оператор ${op} (реестр @etn/shared)`);
    }
  });

  it('описания операторов и датовые пары — из общего словаря (ошибка 4258e694, п.7в/8)', async () => {
    // Словарь описаний назначения операторов живёт в реестре @etn/shared рядом с
    // профилями (тултипы списка операторов — п.7в); второй копии нет. Датовые
    // пары границ — «больше|меньше», «больше или равно|меньше или равно»,
    // «между|не между» (п.8).
    const shared = await import('@etn/shared');
    const builder = await import('../src/renderer/lib/filter-builder.js');
    const tree = await import('../src/renderer/lib/filter-tree.js');
    const described = shared.AST_OPERATOR_DESCRIPTIONS as Record<string, string>;
    const ops = [...shared.FILTER_AST_OPERATORS] as string[];
    for (const op of ops) {
      assert.ok(
        typeof described[op] === 'string' && described[op]!.trim() !== '',
        `у оператора ${op} обязано быть краткое описание назначения`,
      );
    }
    assert.deepEqual(
      Object.keys(described).sort(),
      [...ops].sort(),
      'словарь описаний покрывает РОВНО словарь операторов ядра',
    );
    assert.equal(described['eq'], 'проверяет точное соответствие заданному значению');
    // Формулировки заказчика 2026-10-14 (п.7б).
    assert.equal(builder.astOperatorLabel('any_of'), 'любой из');
    assert.equal(builder.astOperatorLabel('none_of'), 'ни одного из');

    const date = tree.filterTreeOperatorMenu('thoughts', 'created_at', 'date');
    assert.deepEqual(
      date[0]!.rows.map((row: { cells: Array<{ op: string }> }) => row.cells.map((cell) => cell.op)),
      [
        ['eq', 'ne'],
        ['gt', 'lt'],
        ['gte', 'lte'],
        ['between', 'not_between'],
      ],
      'датовые пары читаются «мин|макс» (п.8), равенство добавлено ошибкой e219112e',
    );
    for (const cell of date[0]!.rows.flatMap((row) => row.cells)) {
      assert.equal(cell.description, described[cell.op], `ячейка ${cell.op} несёт описание-тултип`);
    }
  });

  it('старая подпись «Ссылка на мысль по id» в словаре подписей запрещена', () => {
    assertGuardClean(RENDERER_ROOT, [NO_LEGACY_ID_OPERAND_LABEL]);
  });

  it('фразу отбора собирает один композер (lib/filter-phrase.ts)', () => {
    // Негативная часть: второго словаря коннекторов/операторов под-выборки и
    // литерала «сортировка:» вне композера быть не должно.
    assertGuardClean(RENDERER_ROOT, [NO_SECOND_PHRASE_BUILDER]);
    // Позитивная часть: фразу собирают РОВНО два потребителя — фабрика редактора
    // (футер места) и сам футер. Новое место обязано звать композер
    // (`filterPhraseTokens`/`composeFilterPhrase`), а не строить фразу само
    // (ошибка d17a8bfd, задача 58f77990).
    assert.deepEqual(phraseComposerCallers(), ['lib/filter-editor.ts', 'lib/filter-footer.ts']);
  });

  it('трёхрежимный контрол «в иерархии» — только фабрика lib/filter-value.ts (98d81a46)', () => {
    // Негативная часть: второго переключателя/словаря режимов в местах нет.
    assertGuardClean(RENDERER_ROOT, [NO_SECOND_HIERARCHY_CONTROL]);
    // Позитивная часть: фабрика экспортирована (её переиспользует карточка
    // публикации dea01588), собрана из фасадов и подписей одного словаря.
    const valueSrc = readLib('filter-value.ts');
    assert.match(
      valueSrc,
      /export function buildFilterHierarchyControl\s*\(/,
      'фабрика контрола экспортирована — место не строит свой переключатель',
    );
    const body = /export function buildFilterHierarchyControl[\s\S]*?\n\}/.exec(valueSrc)?.[0] ?? '';
    assert.notEqual(body, '', 'тело фабрики найдено');
    for (const key of ['byStrukture', 'byVsemLinks', 'byVydelennymTipamSvyazey'] as const) {
      assert.ok(
        body.includes(`filterValue.label.${key}`),
        `подпись режима ${key} — из словаря локали (второго словаря нет)`,
      );
    }
    assert.match(body, /segmentedControl\(\{/, 'сегменты — фасад lib/ui');
    assert.match(valueSrc, /buildEntityChipField\(\{/, 'набор типов — общий чип-поле entity-picker');
    // Каждое место редактора передаёт каталог типов связей: без него третий
    // режим показал бы пустой набор при непустой сети.
    for (const rel of [...DISCOVERED_PLACES].sort()) {
      const src = fs.readFileSync(path.join(RENDERER_ROOT, rel), 'utf8');
      assert.match(
        src,
        /linkTypes:\s*/,
        `${rel}: каталог типов связей обязан передаваться общему редактору (98d81a46)`,
      );
    }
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
/**
 * Сторож новых операндов наличия рёбер (требование 60db9614): у КАЖДОГО
 * операнда профиля мыслей обязан быть непустой набор операторов и подпись в
 * словаре редактора, а словарь состояний ребра — один на клиент, сервер и
 * справку (`@etn/shared`).
 */
describe('guard: операнды профиля мыслей — операторы и подписи (60db9614)', () => {
  it('каждый операнд профиля мыслей имеет непустые операторы и подпись', async () => {
    const shared = await import('@etn/shared');
    const builder = await import('../src/renderer/lib/filter-builder.js');
    const profile = shared.FILTER_PROFILES.thoughts;
    for (const kind of profile.operands) {
      const ops = profile.operand_operators?.[kind] ?? [];
      assert.ok(ops.length > 0, `операнд «${kind}» обязан иметь непустой набор операторов`);
      // «Свойство» подписывается именем из реестра сети/снапшота — служебной
      // подписи у него нет по устройству профиля. Проверяем тот же путь
      // подписи, которым пользуется редактор: реестр пуст, значит обязан
      // сработать снапшот `labels.entity`, а не пустая строка/id.
      const snapshotLabel = 'Подпись свойства из снапшота';
      const label =
        kind === 'property'
          ? builder.filterOperandLabel(
              {
                kind: 'leaf',
                entity: { kind: 'property', property_id: 'guard-property' },
                operator: 'eq',
                value: '',
                labels: { entity: snapshotLabel },
              } as unknown as Parameters<typeof builder.filterOperandLabel>[0],
              { registry: new Map() },
            )
          : builder.OPERAND_KIND_LABELS[kind];
      assert.ok(
        typeof label === 'string' && label.trim() !== '',
        `операнд «${kind}» обязан иметь непустую подпись`,
      );
      if (kind === 'property') {
        assert.equal(label, snapshotLabel, 'property: подпись берётся из снапшота, а не из id');
      }
    }
    for (const kind of ['incoming_links', 'outgoing_links'] as const) {
      assert.ok(profile.operands.includes(kind), `${kind}: доступен в профиле мыслей`);
      assert.deepEqual(
        [...(profile.operand_operators?.[kind] ?? [])],
        ['is_empty', 'not_empty'],
        `${kind}: только наличие/отсутствие`,
      );
    }
  });

  it('словарь состояний ребра общий; UI-дефолт — явный массив без корзины', async () => {
    const shared = await import('@etn/shared');
    assert.deepEqual(
      [...shared.FILTER_LINK_EDGE_STATES],
      ['active', 'inactive', 'trashed', 'not_trashed'],
      'порядок и состав состояний — общий словарь',
    );
    for (const state of shared.FILTER_LINK_EDGE_STATES) {
      const label = shared.FILTER_LINK_EDGE_STATE_LABELS[state];
      assert.ok(typeof label === 'string' && label.trim() !== '', `подпись состояния ${state}`);
    }
    assert.deepEqual(
      [...shared.FILTER_LINK_EDGE_STATE_UI_DEFAULT],
      ['active', 'inactive', 'not_trashed'],
      'UI-дефолт: корзина не учитывается',
    );
  });
});

/**
 * Позитивы-мета сторожа: их исполнение в самом файле ловится шаблоном по
 * тексту `SELF_FILE`. Снятие счётчика, проверки в цикле самопроверки, `it`
 * самопроверки, линии имён, главного ассерта или положительных проверок
 * краснит прогон (взаимный якорь в первом и последнем `it`).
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
    name: 'самопроверка логики: it удерживается',
    pattern:
      /it\(\s*'самопроверка логики сторожа',\s*\(\)\s*=>\s*\{[\s\S]*?for \(const probe of SELF_CHECK_CASES\)/,
    reason: 'it самопроверки логики сторожа снят или его цикл изменён',
  },
  {
    name: 'линия имён кейсов: it удерживается',
    pattern:
      /it\(\s*'линия имён кейсов самопроверки совпадает с таблицей \(двусторонняя\)',\s*\(\)\s*=>\s*\{[\s\S]*?caseLineViolations\('SELF_CHECK_BASELINE', SELF_CHECK_BASELINE, SELF_CHECK_CASES\)/,
    reason: 'it двусторонней сверки линии имён кейсов снят или его ассерт изменён',
  },
  {
    name: 'позитивы сторожа: it удерживается',
    pattern:
      /it\(\s*'позитивы сторожа: проверки реально исполняются в файле',\s*\(\)\s*=>\s*\{[\s\S]*?positiveCheckViolations\(GUARD_POSITIVE_CHECKS, fs\.readFileSync\(SELF_FILE, 'utf8'\)\)/,
    reason: 'it проверки позитивов-мета снят или его вызовы изменены',
  },
  {
    name: 'якорь: первый it самопроверки удерживается',
    pattern:
      /it\(\s*'линии включения по данным и самопроверка не пусты',\s*\(\)\s*=>\s*\{[\s\S]*?positiveCheckViolations\(GUARD_POSITIVE_CHECKS, fs\.readFileSync\(SELF_FILE, 'utf8'\)\)[\s\S]*?assertNonEmptyLines\(\);/,
    reason: 'первый it с якорной сверкой позитивов-мета снят или изменён',
  },
  {
    name: 'линии включения: assertNonEmptyLines проверяет все линии',
    pattern:
      /function assertNonEmptyLines\(\): void \{[\s\S]*?EDITOR_PLACE_FILES\.size > 0[\s\S]*?DISCOVERED_PLACES\.size > 0[\s\S]*?SELF_CHECK_CASES\.length > 0[\s\S]*?SELF_CHECK_BASELINE\.length > 0[\s\S]*?GUARD_POSITIVE_CHECKS\.length > 0[\s\S]*?GUARD_POSITIVE_BASELINE\.length > 0[\s\S]*?\n\}/,
    reason: 'проверка непустоты линий включения ослаблена или снята',
  },
  {
    name: 'якорь: вызов assertNonEmptyLines из первого it',
    pattern: /^\s{4}assertNonEmptyLines\(\);/m,
    reason: 'вызов проверки пустоты линий из первого it снят',
  },
  {
    name: 'якорь: прямой it якорей удерживается',
    pattern: /it\(\s*'якорь самопроверки: тексты it не сокращены \(прямой\)'/,
    reason: 'прямой якорный it снят',
  },
  {
    name: 'якорь: взаимный it якорей удерживается',
    pattern: /it\(\s*'якорь самопроверки: тексты it не сокращены \(взаимный\)'/,
    reason: 'взаимный якорный it снят',
  },
  {
    name: 'якорь: второй словарь операторов',
    pattern: /it\(\s*'второй словарь операторов \(OPS_BY_TYPE\) вне lib\/filter-builder\.ts запрещён'/,
    reason: 'it правила OPS_BY_TYPE снят или переименован',
  },
  {
    name: 'якорь: второй словарь операторов авторства',
    pattern:
      /it\(\s*'второй словарь операторов авторства \(AUTHOR_OP_LABELS\) вне lib\/filter-builder\.ts запрещён'/,
    reason: 'it правила AUTHOR_OP_LABELS снят или переименован',
  },
  {
    name: 'якорь: второй набор сортировок',
    pattern: /it\(\s*'второй набор сортировок отбора вне lib\/filter-builder\.ts запрещён'/,
    reason: 'it правила наборов сортировок снят или переименован',
  },
  {
    name: 'якорь: второй словарь состава отбора',
    pattern: /it\(\s*'второй словарь состава отбора из реестра \(@etn\/shared\) запрещён'/,
    reason: 'it правил состава отбора снят или переименован',
  },
  {
    name: 'якорь: вторая модель состояния отбора',
    pattern: /it\(\s*'вторая модель состояния отбора в экранах запрещена'/,
    reason: 'it правил второй модели снят или переименован',
  },
  {
    name: 'якорь: второй конвертер/парсер',
    pattern: /it\(\s*'второй конвертер\/парсер отбора в экранах запрещён'/,
    reason: 'it правила второго конвертера снят или переименован',
  },
  {
    name: 'якорь: исполнитель не ведёт своего мнения о сортировках',
    pattern:
      /it\(\s*'исполнитель отбора не ведёт своего мнения о сортировках \(ADR 23fab347\)'/,
    reason: 'it правила исполнителя снят или переименован',
  },
  {
    name: 'якорь: место не строит бывших спец-секций',
    pattern: /it\(\s*'место применения не строит бывших спец-секций отбора \(ADR fc23f9c1\)'/,
    reason: 'it правила спец-секций снят или переименован',
  },
  {
    name: 'якорь: своя сборка пилюль',
    pattern: /it\(\s*'своя сборка флажков-пилюль словаря в экране запрещена'/,
    reason: 'it правила пилюль снят или переименован',
  },
  {
    name: 'якорь: флажок-пилюля строится с применённым отбором',
    pattern:
      /it\(\s*'флажок-пилюля словаря строится с применённым отбором \(ошибка 83f6028e\)'/,
    reason: 'it правила флажка-пилюли снят или переименован',
  },
  {
    name: 'якорь: места применения монтируют единый редактор',
    pattern:
      /it\(\s*'места применения монтируют единый редактор \(авто-обнаружение новых мест\)'/,
    reason: 'it авто-обнаружения мест снят или переименован',
  },
  {
    name: 'якорь: места монтажа читают живой справочник',
    pattern:
      /it\(\s*'места монтажа редактора читают живой справочник свойств \(6d25c224\)'/,
    reason: 'it правила живого справочника снят или переименован',
  },
  {
    name: 'якорь: каркас редактора из общих модулей',
    pattern:
      /it\(\s*'каркас редактора собирает дерево, сортировку, футер и диагностику из общих модулей'/,
    reason: 'it положительной проверки каркаса снят или переименован',
  },
  {
    name: 'якорь: состав операндов из реестра',
    pattern:
      /it\(\s*'состав операндов\/операторов берётся из реестра @etn\/shared, а не из места'/,
    reason: 'it положительной проверки реестра снят или переименован',
  },
  {
    name: 'якорь: лист вне профиля отсекается',
    pattern:
      /it\(\s*'лист вне профиля отсекается общим правилом splitLeavesByProfile \(16899243\)'/,
    reason: 'it правила листа вне профиля снят или переименован',
  },
  {
    name: 'якорь: операнд id подписан «Мысль»',
    pattern:
      /it\(\s*'операнд id подписан «Мысль» и допускает «в иерархии»\/«не в иерархии» \(a577875b\)'/,
    reason: 'it правила подписи операнда id снят или переименован',
  },
  {
    name: 'якорь: описания операторов и датовые пары',
    pattern:
      /it\(\s*'описания операторов и датовые пары — из общего словаря \(ошибка 4258e694, п\.7в\/8\)'/,
    reason: 'it правила описаний операторов снят или переименован',
  },
  {
    name: 'якорь: старая подпись id запрещена',
    pattern: /it\(\s*'старая подпись «Ссылка на мысль по id» в словаре подписей запрещена'/,
    reason: 'it правила старой подписи id снят или переименован',
  },
  {
    name: 'якорь: фразу собирает один композер',
    pattern: /it\(\s*'фразу отбора собирает один композер \(lib\/filter-phrase\.ts\)'/,
    reason: 'it правила композера фразы снят или переименован',
  },
  {
    name: 'якорь: трёхрежимный контрол',
    pattern:
      /it\(\s*'трёхрежимный контрол «в иерархии» — только фабрика lib\/filter-value\.ts \(98d81a46\)'/,
    reason: 'it правила контрола «в иерархии» снят или переименован',
  },
  {
    name: 'якорь: каждый операнд профиля мыслей',
    pattern: /it\(\s*'каждый операнд профиля мыслей имеет непустые операторы и подпись'/,
    reason: 'it проверки операндов профиля снят или переименован',
  },
  {
    name: 'якорь: словарь состояний ребра',
    pattern: /it\(\s*'словарь состояний ребра общий; UI-дефолт — явный массив без корзины'/,
    reason: 'it проверки словаря состояний ребра снят или переименован',
  },
];

const GUARD_POSITIVE_BASELINE: readonly string[] = [
  'счётчик проверок: объявлен',
  'счётчик проверок: Proxy считает вызовы',
  'счётчик проверок: инкремент на каждом вызове',
  'проверка счётчика: before до run в цикле',
  'проверка счётчика: вызов и проверка в цикле',
  'самопроверка: ошибка кейса не глотается',
  'самопроверка логики: it удерживается',
  'линия имён кейсов: it удерживается',
  'позитивы сторожа: it удерживается',
  'якорь: первый it самопроверки удерживается',
  'линии включения: assertNonEmptyLines проверяет все линии',
  'якорь: вызов assertNonEmptyLines из первого it',
  'якорь: прямой it якорей удерживается',
  'якорь: взаимный it якорей удерживается',
  'якорь: второй словарь операторов',
  'якорь: второй словарь операторов авторства',
  'якорь: второй набор сортировок',
  'якорь: второй словарь состава отбора',
  'якорь: вторая модель состояния отбора',
  'якорь: второй конвертер/парсер',
  'якорь: исполнитель не ведёт своего мнения о сортировках',
  'якорь: место не строит бывших спец-секций',
  'якорь: своя сборка пилюль',
  'якорь: флажок-пилюля строится с применённым отбором',
  'якорь: места применения монтируют единый редактор',
  'якорь: места монтажа читают живой справочник',
  'якорь: каркас редактора из общих модулей',
  'якорь: состав операндов из реестра',
  'якорь: лист вне профиля отсекается',
  'якорь: операнд id подписан «Мысль»',
  'якорь: описания операторов и датовые пары',
  'якорь: старая подпись id запрещена',
  'якорь: фразу собирает один композер',
  'якорь: трёхрежимный контрол',
  'якорь: каждый операнд профиля мыслей',
  'якорь: словарь состояний ребра',
];

/* self-source-anchors:start */
/**
 * Якорь самопроверки: полный текст каждого верхнеуровневого `it(...)` этого
 * файла удержан по хешу, а весь остальной код, фикстуры и чтения источников —
 * хешем скелета (файл без блока якорей, комментариев и `it`). Снятие `it`,
 * изменение ассерта, no-op помощника или подмена чтения/источника — красный;
 * пара взаимных якорных `it` ловит снятие каждого из них и подмену собственного
 * чтения; границы самопроверки — точный список 1–3 в шапке файла, пересчёт —
 * `npm run guard:anchors -- <пакет>`; свежесть якорей стережёт
 * `guard-anchors-fresh.test.ts`.
 */
const SELF_SOURCE_SKELETON_HASH = '23618623f88f3a4b';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'линии включения по данным и самопроверка не пусты', hash: 'ac167cd371a99d2b' },
  { name: 'самопроверка логики сторожа', hash: '194017f23fcd5ebf' },
  { name: 'линия имён кейсов самопроверки совпадает с таблицей (двусторонняя)', hash: 'e2bd1ca42f46e233' },
  { name: 'второй словарь операторов (OPS_BY_TYPE) вне lib/filter-builder.ts запрещён', hash: '59c4d6197b46057d' },
  { name: 'второй словарь операторов авторства (AUTHOR_OP_LABELS) вне lib/filter-builder.ts запрещён', hash: 'b7efc903dce4ebbc' },
  { name: 'второй набор сортировок отбора вне lib/filter-builder.ts запрещён', hash: '5f154d2a619deb7d' },
  { name: 'второй словарь состава отбора из реестра (@etn/shared) запрещён', hash: 'eb8d71718201e7ad' },
  { name: 'вторая модель состояния отбора в экранах запрещена', hash: '306bed5fbe641c91' },
  { name: 'второй конвертер/парсер отбора в экранах запрещён', hash: '7c3f006acd5f3e54' },
  { name: 'исполнитель отбора не ведёт своего мнения о сортировках (ADR 23fab347)', hash: '1a225cea584aac64' },
  { name: 'место применения не строит бывших спец-секций отбора (ADR fc23f9c1)', hash: 'bc999ddf0c6f9af0' },
  { name: 'своя сборка флажков-пилюль словаря в экране запрещена', hash: '186abd3a8fd3b8e9' },
  { name: 'флажок-пилюля словаря строится с применённым отбором (ошибка 83f6028e)', hash: '4ade697a9494a6b6' },
  { name: 'места применения монтируют единый редактор (авто-обнаружение новых мест)', hash: '100be8dc933490ad' },
  { name: 'места монтажа редактора читают живой справочник свойств (6d25c224)', hash: '59f7f80589ae23ac' },
  { name: 'каркас редактора собирает дерево, сортировку, футер и диагностику из общих модулей', hash: '2dad66b7814dd2c4' },
  { name: 'состав операндов/операторов берётся из реестра @etn/shared, а не из места', hash: '2d93197c3eb39797' },
  { name: 'лист вне профиля отсекается общим правилом splitLeavesByProfile (16899243)', hash: '9a63b5bb14898a49' },
  { name: 'операнд id подписан «Мысль» и допускает «в иерархии»/«не в иерархии» (a577875b)', hash: '0a57ca8ebe38e0ff' },
  { name: 'описания операторов и датовые пары — из общего словаря (ошибка 4258e694, п.7в/8)', hash: '8107d018b49107c4' },
  { name: 'старая подпись «Ссылка на мысль по id» в словаре подписей запрещена', hash: '82534a7dca79c9f3' },
  { name: 'фразу отбора собирает один композер (lib/filter-phrase.ts)', hash: 'a9f183f0f48d700d' },
  { name: 'трёхрежимный контрол «в иерархии» — только фабрика lib/filter-value.ts (98d81a46)', hash: '9949812a4409db45' },
  { name: 'позитивы сторожа: проверки реально исполняются в файле', hash: '50e1cfe0c5dcb594' },
  { name: 'каждый операнд профиля мыслей имеет непустые операторы и подпись', hash: '9248feb0aa6b43ca' },
  { name: 'словарь состояний ребра общий; UI-дефолт — явный массив без корзины', hash: '4df3a47395a44022' },
  { name: 'якорь самопроверки: тексты it не сокращены (прямой)', hash: 'a94dbe54e000a51d' },
  { name: 'якорь самопроверки: тексты it не сокращены (взаимный)', hash: 'd894d6d162e42688' },
];

describe('якорь самопроверки: тексты it не сокращены', () => {
  it('якорь самопроверки: тексты it не сокращены (прямой)', () => {
    const source = fs.readFileSync(new URL(import.meta.url), 'utf8');
    assert.equal(
      fs.statSync(new URL(import.meta.url)).size,
      Buffer.byteLength(source, 'utf8'),
      'чтение сторожа не совпадает с реальным размером файла',
    );
    assert.equal(
      path.resolve(SELF_FILE),
      path.resolve(fileURLToPath(import.meta.url)),
      'SELF_FILE указывает не на сам файл сторожа',
    );
    const skeletonFound = selfSourceSkeletonViolations(source, SELF_SOURCE_SKELETON_HASH);
    assert.deepEqual(skeletonFound, [], skeletonFound.join('\n'));
    assert.equal(
      selfSourceSkeletonViolations('const x = 1;', 'broken').length,
      1,
      'фикстура скелета: несовпавший якорь — красный',
    );
    assert.equal(
      selfSourceSkeletonViolations('const x = 1;', selfSourceSkeletonHash('const x = 1;')).length,
      0,
      'фикстура скелета: совпавший якорь — чисто',
    );
    const found = selfSourceAnchorsViolations(source, SELF_SOURCE_ANCHORS);
    assert.deepEqual(found, [], found.join('\n'));
    const probe = 'it("x", () => { assert.ok(true); })';
    assert.equal(
      selfSourceAnchorsViolations(probe, [{ name: 'x', hash: selfSourceAnchorHash(probe) }]).length,
      0,
      'фикстура якоря: совпадающий текст — чисто',
    );
    assert.equal(
      selfSourceAnchorsViolations(probe, [{ name: 'x', hash: 'broken' }]).length,
      1,
      'фикстура якоря: изменённый текст — красный',
    );
  });

  it('якорь самопроверки: тексты it не сокращены (взаимный)', () => {
    const source = fs.readFileSync(new URL(import.meta.url), 'utf8');
    assert.equal(
      fs.statSync(new URL(import.meta.url)).size,
      Buffer.byteLength(source, 'utf8'),
      'чтение сторожа не совпадает с реальным размером файла',
    );
    assert.equal(
      path.resolve(SELF_FILE),
      path.resolve(fileURLToPath(import.meta.url)),
      'SELF_FILE указывает не на сам файл сторожа',
    );
    const skeletonFound = selfSourceSkeletonViolations(source, SELF_SOURCE_SKELETON_HASH);
    assert.deepEqual(skeletonFound, [], skeletonFound.join('\n'));
    const found = selfSourceAnchorsViolations(source, SELF_SOURCE_ANCHORS);
    assert.deepEqual(found, [], found.join('\n'));
  });
});
/* self-source-anchors:end */
