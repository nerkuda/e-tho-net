/**
 * Сторож паритета: режим «в иерархии по типам связей» во всех местах отбора
 * (задача 7f86f4b0; требование eee4ccad-4870-4b6a-8c15-2123a7fe9f1d;
 * тех.проект 02fb2f17, ADR 421dc47d).
 *
 * ## Что удерживает
 *
 * 1. **Матрица потребителей.** Каждый серверный файл, который вызывает
 *    `parseFilterAst(`/`filterAstClause(` (общий разбор AST отбора), обязан
 *    иметь строку в {@link MATRIX}. Новый потребитель без строки — красный;
 *    строка «да» без живого потребителя в коде — тоже красный (двусторонняя
 *    сверка).
 * 2. **Исполнение режима.** У строки «да» каждый потребитель обязан содержать
 *    якоря своего места; исполнение иерархии — только через общий
 *    `resolveHierarchyEdgeFilter` (`collectHierarchySubtree`/
 *    `hierarchyEdgeFilterClause` мимо него = молчаливый `structural`, класс
 *    дефекта «Владельцы/Цели падали в structural»). У строки «нет» потребитель,
 *    наоборот, не вправе строить фильтр рёбер.
 * 3. **Профили.** Каждый профиль `FILTER_PROFILES` имеет строку в
 *    {@link PROFILE_ROWS}: подключённый профиль обязан нести иерархические
 *    операторы (`in_hierarchy`/`not_in_hierarchy`), а профиль «нет» — не нести;
 *    профиль-заготовка не подключается к точке. Дрейф в обе стороны — красный.
 * 4. **Строки «нет» без серверного потребителя AST.** Матрица привязывает
 *    «Ручные выделения» и «Фильтр типов связей карты» к проверяемым артефактам
 *    («путь + якорь»): артефакт жив, пока жива строка. Остальные строки «нет»
 *    несут только обоснование из требования.
 * 5. **Фикстурные таблицы.** У каждой таблицы кейсов (`CONSUMER_CASES`,
 *    `DIFF_CASES`, `PROFILE_CASES`, `ARTIFACT_CASES`) есть базовая линия имён:
 *    опустошение таблицы, удаление любого кейса (включая негатив) и снятие
 *    строки линии — красный.
 *
 * ## Что НЕ удерживает (границы)
 *
 * - Одновременное удаление строки линии включения и строки данных
 *   (потребителя/профиля) краснит якорь скелета и тексты `it`; строка «нет» без
 *   серверного потребителя AST опирается на пару «строка матрицы + артефакт»
 *   (артефакт — файл вне этого сторожа).
 * - **Паритет состава операндов клиент↔сервер** — отдельная задача
 *   `a4a7f137-4702-42c5-ba72-a0551b4f1e43`; здесь только потребители/профили
 *   `link_types`, состав операндов не сверяется.
 * - Поведение режима в каждом месте (что именно находит отбор) удержано
 *   тестами задач `60021b4f` (сервер) и `98d81a46` (редактор), а не этим файлом.
 * - GUI-сценарий S8 (`fa1e2205`) автоматическим прогоном здесь не проверяется.
 *
 * Правки клиентских файлов задача не делает: клиентские пути ниже — только
 * артефакты-якоря для строк «нет» (чтение, не запись).
 * Якорь самопроверки: `SELF_SOURCE_ANCHORS` + `selfSourceAnchorsViolations` держат
 * полный текст каждого `it(...)`, `SELF_SOURCE_SKELETON_HASH` + `selfSourceSkeletonViolations` —
 * весь код, фикстуры и чтения источников вне `it`; подмена чтения/источника, no-op
 * помощника, снятие `it`/ассерта — красный (скелет помнит и число `it`); пара
 * взаимных якорных `it` ловит снятие каждого из них, identity `SELF_FILE` (где есть) и
 * `fs.statSync`-сверка — подмену собственного файла копией-фикстурой.
 * Границы самопроверки (точный список; пересчёт — `npm run guard:anchors -- <пакет>`,
 * проверка без записи — `npm run guard:anchors:check -- <пакет>`; свежесть якорей
 * стережёт `guard-anchors-fresh.test.ts`):
 *  1. Снятие якорного блока целиком (`self-source-anchors:start`…`end`) или обоих
 *     якорных `it` при целых константах ловится проверкой свежести якорей
 *     (`npm run guard:anchors:check -- <путь>`; для `guard-*.test.ts` — также
 *     `guard-anchors-fresh.test.ts` и `npm run guard:anchors:check -- <пакет>`),
 *     а в сторожах с позитивами-мета «якорь: … удерживается» — ещё и самим
 *     сторожем (красный логический `it`).
 *  2. Правка теста с полным пересчётом обоих хешей штатным генератором (включая
 *     подмену источника/чтения с пересчётом) — открытая граница, вынесена заказчику
 *     (решение по стандарту `f36a5207`).
 *  3. `fs.statSync`-сверка сравнивает длину, а не содержимое: подмена чтения
 *     собственного файла копией-фикстурой той же длины ею не ловится.
 *  4. Только `guard-attachment-path-boundary`: правило проверяет присутствие вызова
 *     `resolveStoredAttachmentPathInside` в теле функции, а не в каждой ветке —
 *     снятие одного из двух вызовов в `resolveBoundedEtnxTargetPath`
 *     (`export-service.ts`) остаётся зелёным.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import type { FilterProfileId } from '@etn/shared';

import { listSourceFiles, stripSourceComments, selfSourceAnchorHash, selfSourceAnchorsViolations, selfSourceSkeletonHash, selfSourceSkeletonViolations } from './guard-helpers.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SERVER_SRC_ROOT = path.join(REPO_ROOT, 'server', 'src');
const SHARED_PROFILES = 'shared/src/filter-profiles.ts';
const SELF_FILE = fileURLToPath(import.meta.url);

/** Потребитель AST: файл и якоря, доказывающие роль места в коде. */
interface ConsumerEvidence {
  /** Путь относительно корня репозитория, слеши `/`. */
  path: string;
  /** Подстроки, обязанные присутствовать в файле (вызовы/исполнители места). */
  anchors: readonly string[];
}

/** Артефакт строки «нет» без серверного потребителя AST. */
interface MatrixArtifact {
  /** Путь относительно корня репозитория, слеши `/`. */
  path: string;
  /** Устойчивый якорь: имя функции/точки, а не номер строки. */
  anchor: string;
}

/** Строка матрицы мест требования `eee4ccad` (15 строк). */
interface MatrixRow {
  /** Стабильный ключ строки — его держит {@link MATRIX_ROW_REGISTRY}. */
  key: string;
  /** Место из матрицы требования. */
  place: string;
  /** Есть ли режим «по выбранным типам связей» в этом месте. */
  mode: 'yes' | 'no';
  /** Строка «да»: файлы-потребители AST с якорями роли. */
  consumers?: readonly ConsumerEvidence[];
  /** Строка «нет»: обоснование из требования. */
  reason?: string;
  /** Строка «нет» без серверного потребителя AST: проверяемые артефакты. */
  artifacts?: readonly MatrixArtifact[];
}

/**
 * Матрица мест требования `eee4ccad-4870-4b6a-8c15-2123a7fe9f1d` (15 строк).
 * Колонка «Режим» требования: «да» — режим исполняется общим движком; «нет» —
 * неприменим по природе с обоснованием.
 */
const MATRIX: readonly MatrixRow[] = [
  {
    key: 'thoughts-query',
    place: 'Вид «Структуры мыслей», панель отбора (POST /thoughts/query)',
    mode: 'yes',
    consumers: [
      { path: 'server/src/routes/structures.ts', anchors: ['parseFilterAst(', 'queryThoughtsAsync('] },
      {
        path: 'server/src/domain/query-service.ts',
        anchors: ['filterAstClause(', 'resolveHierarchyEdgeFilter('],
      },
    ],
  },
  {
    key: 'search',
    place: 'Панель поиска / строка поиска карты (GET /search)',
    mode: 'yes',
    consumers: [
      { path: 'server/src/routes/search.ts', anchors: ['parseFilterAst('] },
      { path: 'server/src/domain/search-service.ts', anchors: ['filterAstClause('] },
    ],
  },
  {
    key: 'views-run',
    place: 'Полоса отборов под мыслью в фокусе (карта): отбор типа и внетиповой (run)',
    mode: 'yes',
    consumers: [
      {
        path: 'server/src/domain/thought-type-views-service.ts',
        anchors: ['parseFilterAst(', 'queryThoughtsAsync('],
      },
      // Ad-hoc AST-тела (задача cb78315b): оба входа разбирают тело доменным
      // parseFilterAst до исполнения — строгая форма и режим иерархии по типам
      // связей доезжают до единого движка (спека c989a4e2).
      {
        path: 'server/src/mcp/tools/views.ts',
        anchors: ['parseFilterAst(', 'executeViewDefinitionForThought('],
      },
      {
        path: 'server/src/routes/thought-type-views.ts',
        anchors: ['parseFilterAst(', 'executeViewDefinitionForThought('],
      },
    ],
  },
  {
    key: 'type-views-crud',
    place: 'Диалог отбора типа мысли, CRUD отборов типа (/thought-types/{id}/views)',
    mode: 'yes',
    consumers: [
      {
        path: 'server/src/domain/thought-type-views-service.ts',
        anchors: ['parseFilterAst(', 'function createThoughtTypeView('],
      },
    ],
  },
  {
    key: 'custom-views',
    place: 'Внетиповые отборы мысли (CRUD /thoughts/{id}/views)',
    mode: 'yes',
    consumers: [
      { path: 'server/src/domain/thought-view-validation.ts', anchors: ['parseFilterAst('] },
      {
        path: 'server/src/domain/filter-profile-validation.ts',
        anchors: ['parseFilterAst(', 'function assertFilterDefinitionInProfile('],
      },
    ],
  },
  {
    key: 'saved-filters',
    place: 'Сохранённые отборы /saved-filters («Структуры», «Хроника», «События»)',
    mode: 'yes',
    consumers: [{ path: 'server/src/domain/structure-service.ts', anchors: ['parseFilterAst('] }],
  },
  {
    key: 'publication-recipe',
    place: 'Отбор заголовков публикации (рецепт)',
    mode: 'yes',
    consumers: [
      { path: 'server/src/domain/publication-recipe.ts', anchors: ['parseFilterAst('] },
      { path: 'server/src/domain/publication-service.ts', anchors: ['parseFilterAst('] },
    ],
  },
  {
    key: 'chronicle',
    place: 'Хроника (POST /chronicle/query), операнд «Цели»',
    mode: 'yes',
    consumers: [
      {
        path: 'server/src/domain/chronicle-service.ts',
        anchors: ['parseFilterAst(', 'resolveHierarchyEdgeFilter('],
      },
    ],
  },
  {
    key: 'attachments',
    place: 'Вложения (GET /attachments, MCP attachments.search), операнд «Владельцы»',
    mode: 'yes',
    consumers: [
      {
        path: 'server/src/domain/attachment-service.ts',
        anchors: ['parseFilterAst(', 'resolveHierarchyEdgeFilter('],
      },
    ],
  },
  {
    key: 'activity',
    place: 'Журнал событий (GET /activity, MCP activity.list)',
    mode: 'no',
    reason:
      'У операнда entity_id нет иерархических операторов — он принимает id сущности; ' +
      'операндов-мыслей в профиле нет, режим отвергается профилем «events».',
    consumers: [{ path: 'server/src/domain/activity-service.ts', anchors: ['parseFilterAst('] }],
  },
  {
    key: 'canvas-link-filter',
    place: 'Фильтр типов связей на карте',
    mode: 'no',
    reason:
      'Фильтр рёбер отображения, а не выборка мыслей; своя семантика подтипов link-types.',
    artifacts: [
      { path: 'server/src/routes/thoughts.ts', anchor: 'function resolveCanvasLinkFilter' },
      { path: 'shared/src/types/link.ts', anchor: 'export function parseStoredCanvasLinkFilter' },
      { path: 'shared/src/types/link.ts', anchor: 'export function computeDefaultCanvasLinkFilter' },
      {
        path: 'client/src/renderer/canvas/link-filter-dialog.ts',
        anchor: 'export function openCanvasLinkFilterDialog',
      },
    ],
  },
  {
    key: 'manual-selection',
    place: 'Ручные выделения',
    mode: 'no',
    reason: 'Явный набор id, а не отбор.',
    artifacts: [
      { path: 'client/src/renderer/selection/selection.ts', anchor: 'export function toggleSelection' },
    ],
  },
  {
    key: 'etnx-export',
    place: 'Экспорт/импорт .etnx',
    mode: 'no',
    reason:
      'Определения отборов не переносятся: saved_filters/thought_type_views/' +
      'thought_custom_views в формат не входят; publications.section_hierarchy ' +
      'переносится отдельно.',
  },
  {
    key: 'mcp-parity',
    place: 'MCP thoughts.query/search/views.run/chronicle.query/attachments.search',
    mode: 'yes',
    consumers: [
      {
        path: 'server/src/mcp/tools/thoughts-read.ts',
        anchors: ['parseFilterAst(', 'queryThoughtsAsync('],
      },
    ],
  },
  {
    key: 'subgraph-lists',
    place: 'subgraph/neighbors/trash.list/tasks.list/reminders.list',
    mode: 'no',
    reason: 'Не AST-отбор: у обхода свой link_filter, списки — проекции.',
  },
];

/** Профиль контекста и его отношение к режиму (реестр `FILTER_PROFILES`). */
interface ProfileRow {
  id: FilterProfileId;
  /** «да» — режим доступен в профиле; «нет» — профиль его не несёт. */
  mode: 'yes' | 'no';
  /**
   * `operands` — профиль подключён к точке, режим определяется составом
   * операторов; `not-connected` — профиль-заготовка, к точке не подключён.
   */
  kind: 'operands' | 'not-connected';
  /** Обоснование строки. */
  reason: string;
}

/** Профили `FILTER_PROFILES` (6): «да» — есть иерархические операторы. */
const PROFILE_ROWS: readonly ProfileRow[] = [
  {
    id: 'thoughts',
    mode: 'yes',
    kind: 'operands',
    reason: 'Панель отбора, поиск, отборы типа/внетиповые, сохранённые отборы и MCP — профиль мыслей.',
  },
  {
    id: 'map',
    mode: 'no',
    kind: 'not-connected',
    reason:
      'Профиль-заготовка: к точке не подключён; карта в матрице — только фильтр типов связей ' +
      '(строка canvas-link-filter), не выборка мыслей.',
  },
  {
    id: 'publications',
    mode: 'yes',
    kind: 'operands',
    reason: 'Отбор заголовков публикации (рецепт) исполняет профиль publications.',
  },
  {
    id: 'chronicle',
    mode: 'yes',
    kind: 'operands',
    reason: 'Операнд «Цели» хроники наследует иерархию мыслей.',
  },
  {
    id: 'attachments',
    mode: 'yes',
    kind: 'operands',
    reason: 'Операнд «Владельцы» вложений наследует иерархию мыслей.',
  },
  {
    id: 'events',
    mode: 'no',
    kind: 'operands',
    reason: 'Поля событий не несут операндов-мыслей и иерархических операторов.',
  },
];

/**
 * Линия включения по данным: ожидаемые потребители AST (16). Сверяется с
 * `parseConsumers` по реальному дереву; реестр — {@link CONSUMER_REGISTRY}.
 */
const CONSUMER_LINE: readonly string[] = [
  'server/src/domain/activity-service.ts',
  'server/src/domain/attachment-service.ts',
  'server/src/domain/chronicle-service.ts',
  'server/src/domain/filter-profile-validation.ts',
  'server/src/domain/publication-recipe.ts',
  'server/src/domain/publication-service.ts',
  'server/src/domain/query-service.ts',
  'server/src/domain/search-service.ts',
  'server/src/domain/structure-service.ts',
  'server/src/domain/thought-type-views-service.ts',
  'server/src/domain/thought-view-validation.ts',
  'server/src/mcp/tools/thoughts-read.ts',
  'server/src/mcp/tools/views.ts',
  'server/src/routes/search.ts',
  'server/src/routes/structures.ts',
  'server/src/routes/thought-type-views.ts',
];

/** Реестр линии потребителей: линия и реестр правятся вместе. */
const CONSUMER_REGISTRY: readonly string[] = [
  'server/src/domain/activity-service.ts',
  'server/src/domain/attachment-service.ts',
  'server/src/domain/chronicle-service.ts',
  'server/src/domain/filter-profile-validation.ts',
  'server/src/domain/publication-recipe.ts',
  'server/src/domain/publication-service.ts',
  'server/src/domain/query-service.ts',
  'server/src/domain/search-service.ts',
  'server/src/domain/structure-service.ts',
  'server/src/domain/thought-type-views-service.ts',
  'server/src/domain/thought-view-validation.ts',
  'server/src/mcp/tools/thoughts-read.ts',
  'server/src/mcp/tools/views.ts',
  'server/src/routes/search.ts',
  'server/src/routes/structures.ts',
  'server/src/routes/thought-type-views.ts',
];

/** Линия включения по данным: профили `FILTER_PROFILES` (6). */
const PROFILE_LINE: readonly string[] = [
  'thoughts',
  'map',
  'publications',
  'chronicle',
  'attachments',
  'events',
];

/** Реестр линии профилей: линия и реестр правятся вместе. */
const PROFILE_REGISTRY: readonly string[] = [
  'thoughts',
  'map',
  'publications',
  'chronicle',
  'attachments',
  'events',
];

/** Реестр строк матрицы: литерал 15 ключей требования `eee4ccad`. */
const MATRIX_ROW_REGISTRY: readonly string[] = [
  'thoughts-query',
  'search',
  'views-run',
  'type-views-crud',
  'custom-views',
  'saved-filters',
  'publication-recipe',
  'chronicle',
  'attachments',
  'activity',
  'canvas-link-filter',
  'manual-selection',
  'etnx-export',
  'mcp-parity',
  'subgraph-lists',
];

/** Линия артефактов строк «нет»: пары «путь#якорь» в порядке сортировки. */
const ARTIFACT_LINE: readonly string[] = [
  'client/src/renderer/canvas/link-filter-dialog.ts#export function openCanvasLinkFilterDialog',
  'client/src/renderer/selection/selection.ts#export function toggleSelection',
  'server/src/routes/thoughts.ts#function resolveCanvasLinkFilter',
  'shared/src/types/link.ts#export function computeDefaultCanvasLinkFilter',
  'shared/src/types/link.ts#export function parseStoredCanvasLinkFilter',
];

/** Реестр артефактов: строка «нет» без потребителя AST привязана к коду. */
const ARTIFACT_REGISTRY: readonly string[] = [
  'client/src/renderer/canvas/link-filter-dialog.ts#export function openCanvasLinkFilterDialog',
  'client/src/renderer/selection/selection.ts#export function toggleSelection',
  'server/src/routes/thoughts.ts#function resolveCanvasLinkFilter',
  'shared/src/types/link.ts#export function computeDefaultCanvasLinkFilter',
  'shared/src/types/link.ts#export function parseStoredCanvasLinkFilter',
];

/** Sentinel-имена потребителей: держат линию при снятии записи с двух сторон. */
const CONSUMER_SENTINELS: readonly string[] = [
  'server/src/domain/chronicle-service.ts',
  'server/src/routes/structures.ts',
];

/** Sentinel-ключи строк матрицы. */
const MATRIX_ROW_SENTINELS: readonly string[] = ['chronicle', 'publication-recipe', 'mcp-parity'];

/** Sentinel-профили (подключённый и отвергающий). */
const PROFILE_SENTINELS: readonly string[] = ['events', 'attachments'];

/** Sentinel-артефакт строки «нет». */
const ARTIFACT_SENTINELS: readonly string[] = [
  'server/src/routes/thoughts.ts#function resolveCanvasLinkFilter',
];

// ---------------------------------------------------------------------------
// Чистые функции сторожа (без I/O и без разбора исходников в ассертах)
// ---------------------------------------------------------------------------

/** Вызовы общего разбора/исполнения AST — без объявлений самих функций. */
function stripDefinitions(source: string): string {
  return stripSourceComments(source).replace(/export function (?:parseFilterAst|filterAstClause)\s*\(/g, '');
}

/**
 * Вызовы построения фильтра рёбер без фильтра из
 * `resolveHierarchyEdgeFilter` — молчаливый `structural`. Фильтр обязан быть
 * аргументом вызова либо переменной, присвоенной из обходчика: жёсткий
 * `{ type_ids: [], include_untyped: true }` или строка `'structural'` сюда не
 * проходят.
 */
function hierarchyCallsWithoutResolver(source: string): string[] {
  const clean = stripSourceComments(source);
  const resolvers = new Set(['resolveHierarchyEdgeFilter']);
  for (const match of clean.matchAll(
    /(?:const|let|var)\s+(\w+)\s*=\s*resolveHierarchyEdgeFilter\s*\(/g,
  )) {
    resolvers.add(match[1]!);
  }
  const violations: string[] = [];
  for (const callee of ['collectHierarchySubtree', 'hierarchyEdgeFilterClause']) {
    const calls = new RegExp(`\\b${callee}\\s*\\(`, 'g');
    for (const call of clean.matchAll(calls)) {
      const open = clean.indexOf('(', call.index!);
      let depth = 0;
      let close = -1;
      for (let index = open; index < clean.length; index += 1) {
        const char = clean[index];
        if (char === '(') depth += 1;
        else if (char === ')') {
          depth -= 1;
          if (depth === 0) {
            close = index;
            break;
          }
        }
      }
      if (close === -1) continue;
      const args = clean.slice(open + 1, close);
      if (![...resolvers].some((name) => new RegExp(`\\b${name}\\b`).test(args))) {
        violations.push(callee);
      }
    }
  }
  return violations;
}

/**
 * Потребители AST: файлы `server/src`, вызывающие `parseFilterAst(` или
 * `filterAstClause(` (объявления функций и комментарии не считаются).
 * Результат отсортирован — сверка с линией устойчива к порядку обхода.
 */
export function parseConsumers(code: ReadonlyMap<string, string>): string[] {
  const consumers: string[] = [];
  for (const [file, source] of code) {
    if (/\b(?:parseFilterAst|filterAstClause)\s*\(/.test(stripDefinitions(source))) {
      consumers.push(file);
    }
  }
  return consumers.sort();
}

/** Строки матрицы: ключи, обязательные поля режима, отсутствие пустых якорей. */
function matrixShapeViolations(matrix: readonly MatrixRow[]): string[] {
  const violations: string[] = [];
  const keys = new Set<string>();
  for (const row of matrix) {
    if (keys.has(row.key)) violations.push(`ключ строки матрицы повторяется: ${row.key}`);
    keys.add(row.key);
    if (row.mode === 'yes' && (row.consumers === undefined || row.consumers.length === 0)) {
      violations.push(`строка матрицы «${row.key}»: режим «да» требует потребителя AST`);
    }
    if (row.mode === 'no' && (row.reason === undefined || row.reason.trim() === '')) {
      violations.push(`строка матрицы «${row.key}»: режим «нет» требует обоснование`);
    }
    for (const consumer of row.consumers ?? []) {
      if (consumer.anchors.length === 0) {
        violations.push(
          `строка матрицы «${row.key}»: у потребителя ${consumer.path} пустой список якорей`,
        );
      }
    }
  }
  return violations;
}

/**
 * Сверка кода и матрицы потребителей (двусторонняя): потребитель без строки,
 * строка без живого потребителя, потерянный якорь, жёсткий `structural` у
 * строки «да» и исполнение иерархии у строки «нет».
 */
export function diffConsumers(
  code: ReadonlyMap<string, string>,
  matrix: readonly MatrixRow[],
): string[] {
  const violations = matrixShapeViolations(matrix);
  const known = new Set<string>();
  for (const row of matrix) {
    for (const consumer of row.consumers ?? []) known.add(consumer.path);
  }
  const parsed = new Set(parseConsumers(code));
  for (const file of parsed) {
    if (!known.has(file)) violations.push(`потребитель AST вне матрицы: ${file}`);
  }
  for (const row of matrix) {
    for (const consumer of row.consumers ?? []) {
      const source = code.get(consumer.path);
      if (source === undefined) {
        violations.push(`строка матрицы «${row.key}»: файл ${consumer.path} отсутствует в коде`);
        continue;
      }
      if (!parsed.has(consumer.path)) {
        violations.push(
          `строка матрицы «${row.key}»: файл ${consumer.path} не вызывает parseFilterAst/filterAstClause`,
        );
      }
      const clean = stripSourceComments(source);
      for (const anchor of consumer.anchors) {
        if (!clean.includes(anchor)) {
          violations.push(
            `строка матрицы «${row.key}»: якорь «${anchor}» не найден в ${consumer.path}`,
          );
        }
      }
      const buildsEdgeFilter =
        /\bcollectHierarchySubtree\s*\(/.test(clean) || /\bhierarchyEdgeFilterClause\s*\(/.test(clean);
      if (row.mode === 'yes') {
        for (const callee of hierarchyCallsWithoutResolver(source)) {
          violations.push(
            `строка матрицы «${row.key}»: ${consumer.path} — вызов ${callee} без фильтра из ` +
              'resolveHierarchyEdgeFilter — молчаливый structural',
          );
        }
        if (/\bmode\s*[:=]\s*['"]structural['"]/.test(clean)) {
          violations.push(
            `строка матрицы «${row.key}»: ${consumer.path} жёстко выбирает mode: "structural"`,
          );
        }
      } else if (buildsEdgeFilter || clean.includes('resolveHierarchyEdgeFilter')) {
        violations.push(
          `строка матрицы «${row.key}»: режим «нет», а ${consumer.path} исполняет иерархию`,
        );
      }
    }
  }
  return violations.sort();
}

/** Идентификаторы профилей из блока `FILTER_PROFILE_IDS` в общем реестре. */
function parseProfileIds(source: string): string[] {
  const block = /FILTER_PROFILE_IDS\s*=\s*\[([\s\S]*?)\]\s*as const/.exec(source);
  if (block === null) return [];
  return [...block[1]!.matchAll(/'([^']+)'/g)].map((match) => match[1]!);
}

/** Имя константы составов операторов профиля (`*_OPERATOR_SETS`). */
function operatorSetName(source: string, id: string): string | null {
  const block = new RegExp(`\\n  ${id}: \\{([\\s\\S]*?)\\n  \\},`).exec(source);
  if (block === null) return null;
  const name = /operand_operators:\s*(\w+)/.exec(block[1]!);
  return name === null ? null : name[1]!;
}

/** Блок объявления константы составов операторов. */
function operatorSetsBlock(source: string, name: string): string | null {
  const block = new RegExp(`const ${name}\\b[^=]*= \\{([\\s\\S]*?)\\n\\};`).exec(source);
  return block === null ? null : block[1]!;
}

/**
 * Сверка профилей `FILTER_PROFILES` с реестром: профиль без строки, строка без
 * профиля, «да» без иерархических операторов, «нет» с ними, подключение
 * профиля-заготовки и пустое обоснование.
 */
export function checkProfiles(
  code: ReadonlyMap<string, string>,
  rows: readonly ProfileRow[],
): string[] {
  const source = code.get(SHARED_PROFILES);
  if (source === undefined) {
    return [`файл ${SHARED_PROFILES} отсутствует в обходе — профили не проверены`];
  }
  const violations: string[] = [];
  // Комментарии не участвуют ни в составе операторов, ни в подключении профиля:
  // иначе `// 'in_hierarchy'` краснит неизменный профиль, а комментарий может
  // замаскировать удаление реального оператора.
  const scan = stripSourceComments(source);
  const codeIds = new Set(parseProfileIds(scan));
  if (codeIds.size === 0) violations.push('FILTER_PROFILE_IDS: не найдено ни одного профиля');
  const rowIds = new Set(rows.map((row) => row.id));
  for (const id of codeIds) {
    if (!rowIds.has(id as FilterProfileId)) {
      violations.push(`профиль FILTER_PROFILES вне матрицы: ${id}`);
    }
  }
  for (const row of rows) {
    if (!codeIds.has(row.id)) {
      violations.push(`строка профиля без профиля в коде: ${row.id}`);
    }
    if (row.reason.trim() === '') {
      violations.push(`строка профиля «${row.id}»: обоснование пусто`);
    }
    if (!codeIds.has(row.id)) {
      // Профиля нет в реестре — состав операторов и подключение проверять нечему.
      continue;
    }
    if (row.kind === 'not-connected') {
      const connected = [...code.entries()].some(([file, text]) => {
        if (!file.startsWith('server/src/')) return false;
        const clean = stripSourceComments(text);
        // Две формы подключения: `profile: '<id>'` в объекте запроса и
        // `assertFilterAstInProfile(ast, '<id>')` / `assertFilterDefinitionInProfile`.
        return (
          new RegExp(`profile\\s*:\\s*['"]${row.id}['"]`).test(clean) ||
          new RegExp(
            `assertFilter(?:Ast|Definition)InProfile\\s*\\([\\s\\S]{0,300}?['"]${row.id}['"]`,
          ).test(clean)
        );
      });
      if (connected) {
        violations.push(
          `профиль «${row.id}»: строка «нет» (заготовка), а серверная точка уже подключает профиль`,
        );
      }
      continue;
    }
    const setsName = operatorSetName(scan, row.id);
    const sets = setsName === null ? null : operatorSetsBlock(scan, setsName);
    if (sets === null) {
      violations.push(`профиль «${row.id}»: не найден блок составов операторов`);
      continue;
    }
    const hasHierarchy = /['"]in_hierarchy['"]|['"]not_in_hierarchy['"]/.test(sets);
    if (row.mode === 'yes' && !hasHierarchy) {
      violations.push(
        `профиль «${row.id}»: режим «да», а набор операторов не содержит in_hierarchy/not_in_hierarchy`,
      );
    }
    if (row.mode === 'no' && hasHierarchy) {
      violations.push(
        `профиль «${row.id}»: режим «нет», а набор операторов содержит in_hierarchy/not_in_hierarchy`,
      );
    }
  }
  return violations.sort();
}

/** Артефакты строк «нет»: файл существует, якорь найден. */
export function artifactViolations(
  matrix: readonly MatrixRow[],
  read: (rel: string) => string | null,
): string[] {
  const violations: string[] = [];
  for (const row of matrix) {
    for (const artifact of row.artifacts ?? []) {
      const source = read(artifact.path);
      if (source === null) {
        violations.push(`строка «${row.key}»: артефакт ${artifact.path} не найден`);
      } else if (!stripSourceComments(source).includes(artifact.anchor)) {
        violations.push(
          `строка «${row.key}»: якорь «${artifact.anchor}» не найден в ${artifact.path}`,
        );
      }
    }
  }
  return violations.sort();
}

/**
 * Нарушения линии включения по данным: пустая линия, снятая запись реестра,
 * при `exact` — и запись линии вне реестра. Чистая функция — кейсы
 * `LINE_CHECK_CASES` проверяют её напрямую (образец — `guard-internal-error-text`).
 */
function lineViolations(
  lineName: string,
  line: readonly string[],
  registry: readonly string[],
  options: { exact?: boolean } = {},
): string[] {
  const violations: string[] = [];
  if (line.length === 0) {
    violations.push(`${lineName}: линия пуста — обход не сокращается до нуля`);
  }
  const present = new Set(line);
  for (const entry of registry) {
    if (!present.has(entry)) violations.push(`${lineName}: ${entry} — запись реестра снята из линии`);
  }
  if (options.exact === true) {
    const required = new Set(registry);
    for (const entry of line) {
      if (!required.has(entry)) violations.push(`${lineName}: ${entry} — запись линии отсутствует в реестре`);
    }
  }
  return violations;
}

/**
 * Линия имён фикстурного кейса: пустая линия, снятый кейс и кейс вне линии —
 * красный. Сверка двусторонняя (`exact`): линия — снимок таблицы, поэтому
 * удаление негатива из таблицы или строки из линии не проходит молча.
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

/** Позитивная проверка: `file === null` — сам файл сторожа. */
interface PositiveCheck {
  name: string;
  file: string | null;
  pattern: RegExp;
  reason: string;
}

/** Позитивы: реальные сверки, исполнение фикстур, линии с реестрами. */
const POSITIVE_CHECKS: readonly PositiveCheck[] = [
  {
    name: 'реальные потребители сверены с матрицей',
    file: null,
    pattern: /assert\.deepEqual\(diffConsumers\(code, MATRIX\), \[\]/,
    reason: 'двусторонняя сверка код↔матрица не исполняется',
  },
  {
    name: 'профили сверены с матрицей',
    file: null,
    pattern: /assert\.deepEqual\(checkProfiles\(code, PROFILE_ROWS\), \[\]/,
    reason: 'сверка профилей не исполняется',
  },
  {
    name: 'фикстуры diffConsumers исполняются',
    file: null,
    pattern: /for \(const testCase of DIFF_CASES\)/,
    reason: 'таблица фикстур diffConsumers не исполняется',
  },
  {
    name: 'фикстурные таблицы сверены с базовыми линиями',
    file: null,
    pattern: /caseLineViolations\(fixture\.line, fixture\.baseline, fixture\.cases\)/,
    reason: 'сверка фикстурных таблиц с базовыми линиями не исполняется',
  },
  {
    name: 'линии сверяются с реестрами',
    file: null,
    pattern: /lineViolations\('CONSUMER_LINE'/,
    reason: 'сверка линий включения с реестрами снята',
  },
];

/** Реестр позитивов: линия и реестр правятся вместе. */
const POSITIVE_CHECK_REGISTRY: readonly string[] = [
  'реальные потребители сверены с матрицей',
  'профили сверены с матрицей',
  'фикстуры diffConsumers исполняются',
  'фикстурные таблицы сверены с базовыми линиями',
  'линии сверяются с реестрами',
];

/** Sentinel-позитивы: связка «выведено из линии и реестра» краснит кейс. */
const POSITIVE_CHECK_SENTINELS: readonly string[] = [
  'реальные потребители сверены с матрицей',
  'профили сверены с матрицей',
];

/** Нарушения позитивов: шаблон не найден в файле. */
function positiveCheckViolations(
  checks: readonly PositiveCheck[],
  read: (rel: string | null) => string,
): string[] {
  const violations: string[] = [];
  for (const check of checks) {
    if (!check.pattern.test(read(check.file))) {
      violations.push(`  • ${check.name}: ${check.reason}`);
    }
  }
  return violations;
}

// ---------------------------------------------------------------------------
// Фикстуры чистых функций
// ---------------------------------------------------------------------------

/** Фикстура `parseConsumers`: код одного файла и ожидаемые потребители. */
interface ConsumerCase {
  name: string;
  source: string;
  expected: readonly string[];
}

const CONSUMER_CASES: readonly ConsumerCase[] = [
  {
    name: 'вызов parseFilterAst — потребитель',
    source: 'const ast = parseFilterAst(raw);\n',
    expected: ['server/src/domain/x.ts'],
  },
  {
    name: 'вызов filterAstClause — потребитель',
    source: 'const clause = filterAstClause(ndb, ast);\n',
    expected: ['server/src/domain/x.ts'],
  },
  {
    name: 'только объявление функции — не потребитель',
    source: 'export function parseFilterAst(input: unknown): unknown {\n  return input;\n}\n',
    expected: [],
  },
  {
    name: 'упоминание в комментарии — не потребитель',
    source: '// parseFilterAst(raw) — пояснение\nconst ok = 1;\n',
    expected: [],
  },
  {
    name: 'импорт без вызова — не потребитель',
    source: "import { parseFilterAst } from './filter-ast.js';\n",
    expected: [],
  },
];

/** Базовая линия имён кейсов `parseConsumers`: перечень не сокращается молча. */
const CONSUMER_CASES_BASELINE: readonly string[] = [
  'вызов parseFilterAst — потребитель',
  'вызов filterAstClause — потребитель',
  'только объявление функции — не потребитель',
  'упоминание в комментарии — не потребитель',
  'импорт без вызова — не потребитель',
];

/** Фикстура сверки: код, матрица и ожидаемые нарушения (пусто — чисто). */
interface DiffCase {
  name: string;
  code: ReadonlyMap<string, string>;
  matrix: readonly MatrixRow[];
  expected: readonly string[];
}

/** Потребитель для фикстур: путь и набор якорей по умолчанию. */
function fixtureConsumer(file: string, anchors: readonly string[] = ['parseFilterAst(']): ConsumerEvidence {
  return { path: file, anchors };
}

/** Строка «да» для фикстур. */
function yesRow(key: string, consumers: readonly ConsumerEvidence[]): MatrixRow {
  return { key, place: `fixture ${key}`, mode: 'yes', consumers };
}

const DIFF_CASES: readonly DiffCase[] = [
  {
    name: 'чисто: потребитель есть в матрице, якоря и общий обходчик на месте',
    code: new Map([
      ['server/src/a.ts', 'const ast = parseFilterAst(raw);\nqueryThoughtsAsync(ndb, ast);\n'],
      [
        'server/src/b.ts',
        'const ast = parseFilterAst(raw);\n' +
          'collectHierarchySubtree(ndb, roots, resolveHierarchyEdgeFilter(ndb, leaf), bounds);\n',
      ],
    ]),
    matrix: [
      yesRow('a', [fixtureConsumer('server/src/a.ts', ['parseFilterAst(', 'queryThoughtsAsync('])]),
      yesRow('b', [fixtureConsumer('server/src/b.ts', ['resolveHierarchyEdgeFilter('])]),
    ],
    expected: [],
  },
  {
    name: 'чисто: фильтр иерархии сохранён в переменную из обходчика',
    code: new Map([
      [
        'server/src/b.ts',
        'const ast = parseFilterAst(raw);\nconst edge = resolveHierarchyEdgeFilter(ndb, leaf);\ncollectHierarchySubtree(ndb, roots, edge, bounds);\n',
      ],
    ]),
    matrix: [yesRow('b', [fixtureConsumer('server/src/b.ts', ['const edge = resolveHierarchyEdgeFilter('])])],
    expected: [],
  },
  {
    name: 'красное: потребитель в коде без строки матрицы',
    code: new Map([
      ['server/src/a.ts', 'const ast = parseFilterAst(raw);\n'],
      ['server/src/c.ts', 'const ast = filterAstClause(ndb, raw);\n'],
    ]),
    matrix: [yesRow('a', [fixtureConsumer('server/src/a.ts')])],
    expected: ['потребитель AST вне матрицы: server/src/c.ts'],
  },
  {
    name: 'красное: строка матрицы без файла в коде',
    code: new Map([['server/src/a.ts', 'const ast = parseFilterAst(raw);\n']]),
    matrix: [
      yesRow('a', [fixtureConsumer('server/src/a.ts')]),
      yesRow('b', [fixtureConsumer('server/src/b.ts')]),
    ],
    expected: ['строка матрицы «b»: файл server/src/b.ts отсутствует в коде'],
  },
  {
    name: 'красное: строка матрицы без вызова парсера',
    code: new Map([['server/src/b.ts', 'const ok = 1;\n']]),
    matrix: [yesRow('b', [fixtureConsumer('server/src/b.ts', ['const ok = 1;'])])],
    expected: ['строка матрицы «b»: файл server/src/b.ts не вызывает parseFilterAst/filterAstClause'],
  },
  {
    name: 'красное: якорь строки не найден',
    code: new Map([['server/src/a.ts', 'const ast = parseFilterAst(raw);\n']]),
    matrix: [yesRow('a', [fixtureConsumer('server/src/a.ts', ['parseFilterAst(', 'queryThoughtsAsync('])])],
    expected: ['строка матрицы «a»: якорь «queryThoughtsAsync(» не найден в server/src/a.ts'],
  },
  {
    name: 'красное: обход иерархии мимо общего обходчика',
    code: new Map([
      [
        'server/src/b.ts',
        'const ast = parseFilterAst(raw);\ncollectHierarchySubtree(ndb, roots, { type_ids: [], include_untyped: true }, bounds);\n',
      ],
    ]),
    matrix: [yesRow('b', [fixtureConsumer('server/src/b.ts', ['collectHierarchySubtree('])])],
    expected: [
      'строка матрицы «b»: server/src/b.ts — вызов collectHierarchySubtree без фильтра из ' +
        'resolveHierarchyEdgeFilter — молчаливый structural',
    ],
  },
  {
    name: 'красное: жёсткий mode: "structural" у строки «да»',
    code: new Map([
      ['server/src/a.ts', "const ast = parseFilterAst(raw);\nconst mode = { mode: 'structural' };\n"],
    ]),
    matrix: [yesRow('a', [fixtureConsumer('server/src/a.ts')])],
    expected: ['строка матрицы «a»: server/src/a.ts жёстко выбирает mode: "structural"'],
  },
  {
    name: 'красное: строка «нет», а потребитель исполняет иерархию',
    code: new Map([
      [
        'server/src/n.ts',
        'const ast = parseFilterAst(raw);\nconst ids = collectHierarchySubtree(ndb, roots, resolveHierarchyEdgeFilter(ndb, leaf), bounds);\n',
      ],
    ]),
    matrix: [{ key: 'n', place: 'fixture n', mode: 'no', reason: 'не выборка', consumers: [fixtureConsumer('server/src/n.ts')] }],
    expected: ['строка матрицы «n»: режим «нет», а server/src/n.ts исполняет иерархию'],
  },
  {
    name: 'красное: строка «да» без потребителей',
    code: new Map(),
    matrix: [{ key: 'empty', place: 'fixture empty', mode: 'yes' }],
    expected: ['строка матрицы «empty»: режим «да» требует потребителя AST'],
  },
  {
    name: 'красное: строка «нет» без обоснования',
    code: new Map(),
    matrix: [{ key: 'neg', place: 'fixture neg', mode: 'no' }],
    expected: ['строка матрицы «neg»: режим «нет» требует обоснование'],
  },
  {
    name: 'красное: повтор ключа строки',
    code: new Map(),
    matrix: [yesRow('dup', [fixtureConsumer('server/src/a.ts')]), yesRow('dup', [fixtureConsumer('server/src/b.ts')])],
    expected: [
      'ключ строки матрицы повторяется: dup',
      'строка матрицы «dup»: файл server/src/a.ts отсутствует в коде',
      'строка матрицы «dup»: файл server/src/b.ts отсутствует в коде',
    ],
  },
  {
    name: 'красное: пустой список якорей у потребителя',
    code: new Map([['server/src/a.ts', 'const ast = parseFilterAst(raw);\n']]),
    matrix: [yesRow('a', [fixtureConsumer('server/src/a.ts', [])])],
    expected: ['строка матрицы «a»: у потребителя server/src/a.ts пустой список якорей'],
  },
  {
    name: 'красное: якорь есть только в комментарии',
    code: new Map([
      ['server/src/a.ts', 'const ast = parseFilterAst(raw);\n// queryThoughtsAsync(ndb, ast);\n'],
    ]),
    matrix: [yesRow('a', [fixtureConsumer('server/src/a.ts', ['parseFilterAst(', 'queryThoughtsAsync('])])],
    expected: ['строка матрицы «a»: якорь «queryThoughtsAsync(» не найден в server/src/a.ts'],
  },
  {
    name: 'чисто: запрещённые конструкции в комментарии не краснят',
    code: new Map([
      [
        'server/src/a.ts',
        "const ast = parseFilterAst(raw);\n// collectHierarchySubtree(ndb, roots, 'structural'); mode: 'structural'\n",
      ],
    ]),
    matrix: [yesRow('a', [fixtureConsumer('server/src/a.ts')])],
    expected: [],
  },
];

/** Базовая линия имён кейсов `diffConsumers`: каждый негатив держится строкой. */
const DIFF_CASES_BASELINE: readonly string[] = [
  'чисто: потребитель есть в матрице, якоря и общий обходчик на месте',
  'чисто: фильтр иерархии сохранён в переменную из обходчика',
  'красное: потребитель в коде без строки матрицы',
  'красное: строка матрицы без файла в коде',
  'красное: строка матрицы без вызова парсера',
  'красное: якорь строки не найден',
  'красное: обход иерархии мимо общего обходчика',
  'красное: жёсткий mode: "structural" у строки «да»',
  'красное: строка «нет», а потребитель исполняет иерархию',
  'красное: строка «да» без потребителей',
  'красное: строка «нет» без обоснования',
  'красное: повтор ключа строки',
  'красное: пустой список якорей у потребителя',
  'красное: якорь есть только в комментарии',
  'чисто: запрещённые конструкции в комментарии не краснят',
];

/** Общий каркас реестра профилей для фикстур. */
function profileFixture(overrides: {
  ids?: readonly string[];
  thoughtSets?: string;
  eventSets?: string;
  extraProfiles?: string;
} = {}): string {
  const ids = overrides.ids ?? ['thoughts', 'events'];
  const thoughtSets = overrides.thoughtSets ?? "  parents: ['in_hierarchy', 'not_in_hierarchy'],";
  const eventSets = overrides.eventSets ?? "  occurred_at: ['gt'],";
  const extra = overrides.extraProfiles ?? '';
  return [
    'export const FILTER_PROFILE_IDS = [',
    ...ids.map((id) => `  '${id}',`),
    '] as const;',
    '',
    'const THOUGHT_OPERATOR_SETS: Record<string, readonly string[]> = {',
    thoughtSets,
    '};',
    'const EVENT_OPERATOR_SETS: Record<string, readonly string[]> = {',
    eventSets,
    '};',
    '',
    'export const FILTER_PROFILES = {',
    '  thoughts: {',
    "    id: 'thoughts',",
    '    operand_operators: THOUGHT_OPERATOR_SETS,',
    '  },',
    '  events: {',
    "    id: 'events',",
    '    operand_operators: EVENT_OPERATOR_SETS,',
    '  },',
    extra,
    '};',
    '',
  ].join('\n');
}

/** Фикстура профилей: код, реестр профилей и ожидаемые нарушения. */
interface ProfileCase {
  name: string;
  code: ReadonlyMap<string, string>;
  rows: readonly ProfileRow[];
  expected: readonly string[];
}

const PROFILE_ROWS_FIXTURE: readonly ProfileRow[] = [
  { id: 'thoughts', mode: 'yes', kind: 'operands', reason: 'профиль мыслей' },
  { id: 'events', mode: 'no', kind: 'operands', reason: 'поля событий' },
];

const PROFILE_CASES: readonly ProfileCase[] = [
  {
    name: 'чисто: thoughts несёт иерархию, events — нет',
    code: new Map([[SHARED_PROFILES, profileFixture()]]),
    rows: PROFILE_ROWS_FIXTURE,
    expected: [],
  },
  {
    name: 'красное: профиль events получил иерархические операторы (link_types)',
    code: new Map([
      [SHARED_PROFILES, profileFixture({ eventSets: "  occurred_at: ['gt', 'in_hierarchy']," })],
    ]),
    rows: PROFILE_ROWS_FIXTURE,
    expected: [
      'профиль «events»: режим «нет», а набор операторов содержит in_hierarchy/not_in_hierarchy',
    ],
  },
  {
    name: 'красное: профиль «да» без иерархических операторов',
    code: new Map([
      [SHARED_PROFILES, profileFixture({ thoughtSets: "  parents: ['eq']," })],
    ]),
    rows: PROFILE_ROWS_FIXTURE,
    expected: [
      'профиль «thoughts»: режим «да», а набор операторов не содержит in_hierarchy/not_in_hierarchy',
    ],
  },
  {
    name: 'красное: профиль в коде без строки матрицы',
    code: new Map([
      [
        SHARED_PROFILES,
        profileFixture({
          ids: ['thoughts', 'events', 'map'],
          extraProfiles: "  map: {\n    id: 'map',\n    operand_operators: THOUGHT_OPERATOR_SETS,\n  },",
        }),
      ],
    ]),
    rows: PROFILE_ROWS_FIXTURE,
    expected: ['профиль FILTER_PROFILES вне матрицы: map'],
  },
  {
    name: 'красное: строка профиля без профиля в коде',
    code: new Map([[SHARED_PROFILES, profileFixture()]]),
    rows: [
      ...PROFILE_ROWS_FIXTURE,
      { id: 'attachments', mode: 'yes', kind: 'operands', reason: 'вложения' },
    ],
    expected: ['строка профиля без профиля в коде: attachments'],
  },
  {
    name: 'красное: профиль-заготовка уже подключён точкой',
    code: new Map([
      [
        SHARED_PROFILES,
        profileFixture({
          ids: ['thoughts', 'events', 'map'],
          extraProfiles: "  map: {\n    id: 'map',\n    operand_operators: THOUGHT_OPERATOR_SETS,\n  },",
        }),
      ],
      ['server/src/routes/map.ts', "const view = { profile: 'map' };\n"],
    ]),
    rows: [
      { id: 'thoughts', mode: 'yes', kind: 'operands', reason: 'профиль мыслей' },
      { id: 'events', mode: 'no', kind: 'operands', reason: 'поля событий' },
      { id: 'map', mode: 'no', kind: 'not-connected', reason: 'заготовка' },
    ],
    expected: [
      'профиль «map»: строка «нет» (заготовка), а серверная точка уже подключает профиль',
    ],
  },
  {
    name: 'красное: профиль-заготовка подключён assertFilterAstInProfile',
    code: new Map([
      [
        SHARED_PROFILES,
        profileFixture({
          ids: ['thoughts', 'events', 'map'],
          extraProfiles: "  map: {\n    id: 'map',\n    operand_operators: THOUGHT_OPERATOR_SETS,\n  },",
        }),
      ],
      [
        'server/src/domain/map-service.ts',
        "const ast = assertFilterAstInProfile(input, 'map', requestId);\n",
      ],
    ]),
    rows: [
      { id: 'thoughts', mode: 'yes', kind: 'operands', reason: 'профиль мыслей' },
      { id: 'events', mode: 'no', kind: 'operands', reason: 'поля событий' },
      { id: 'map', mode: 'no', kind: 'not-connected', reason: 'заготовка' },
    ],
    expected: [
      'профиль «map»: строка «нет» (заготовка), а серверная точка уже подключает профиль',
    ],
  },
  {
    name: 'чисто: комментарий profile: «map» не подключает профиль',
    code: new Map([
      [
        SHARED_PROFILES,
        profileFixture({
          ids: ['thoughts', 'events', 'map'],
          extraProfiles: "  map: {\n    id: 'map',\n    operand_operators: THOUGHT_OPERATOR_SETS,\n  },",
        }),
      ],
      ['server/src/domain/map-service.ts', "// profile: 'map' пока не подключён\nconst ok = 1;\n"],
    ]),
    rows: [
      { id: 'thoughts', mode: 'yes', kind: 'operands', reason: 'профиль мыслей' },
      { id: 'events', mode: 'no', kind: 'operands', reason: 'поля событий' },
      { id: 'map', mode: 'no', kind: 'not-connected', reason: 'заготовка' },
    ],
    expected: [],
  },
  {
    name: 'чисто: комментарий in_hierarchy в наборе не делает профиль иерархическим',
    code: new Map([
      [
        SHARED_PROFILES,
        profileFixture({ eventSets: "  occurred_at: ['gt'], // 'in_hierarchy'" }),
      ],
    ]),
    rows: PROFILE_ROWS_FIXTURE,
    expected: [],
  },
  {
    name: 'красное: комментарий in_hierarchy не маскирует удаление оператора',
    code: new Map([
      [
        SHARED_PROFILES,
        profileFixture({ thoughtSets: "  parents: ['eq'], // 'in_hierarchy'" }),
      ],
    ]),
    rows: PROFILE_ROWS_FIXTURE,
    expected: [
      'профиль «thoughts»: режим «да», а набор операторов не содержит in_hierarchy/not_in_hierarchy',
    ],
  },
];

/** Базовая линия имён кейсов `checkProfiles`: каждый негатив держится строкой. */
const PROFILE_CASES_BASELINE: readonly string[] = [
  'чисто: thoughts несёт иерархию, events — нет',
  'красное: профиль events получил иерархические операторы (link_types)',
  'красное: профиль «да» без иерархических операторов',
  'красное: профиль в коде без строки матрицы',
  'красное: строка профиля без профиля в коде',
  'красное: профиль-заготовка уже подключён точкой',
  'красное: профиль-заготовка подключён assertFilterAstInProfile',
  'чисто: комментарий profile: «map» не подключает профиль',
  'чисто: комментарий in_hierarchy в наборе не делает профиль иерархическим',
  'красное: комментарий in_hierarchy не маскирует удаление оператора',
];

/** Фикстура артефактов: чтение по пути из карты, отсутствие — `null`. */
interface ArtifactCase {
  name: string;
  matrix: readonly MatrixRow[];
  files: ReadonlyMap<string, string>;
  expected: readonly string[];
}

const ARTIFACT_CASES: readonly ArtifactCase[] = [
  {
    name: 'чисто: файл и якорь на месте',
    matrix: [
      {
        key: 'no-row',
        place: 'fixture',
        mode: 'no',
        reason: 'не выборка',
        artifacts: [{ path: 'a.ts', anchor: 'function anchor' }],
      },
    ],
    files: new Map([['a.ts', 'export function anchor(): void {}\n']]),
    expected: [],
  },
  {
    name: 'красное: артефакт удалён',
    matrix: [
      {
        key: 'no-row',
        place: 'fixture',
        mode: 'no',
        reason: 'не выборка',
        artifacts: [{ path: 'a.ts', anchor: 'function anchor' }],
      },
    ],
    files: new Map(),
    expected: ['строка «no-row»: артефакт a.ts не найден'],
  },
  {
    name: 'красное: якорь артефакта переименован',
    matrix: [
      {
        key: 'no-row',
        place: 'fixture',
        mode: 'no',
        reason: 'не выборка',
        artifacts: [{ path: 'a.ts', anchor: 'function anchor' }],
      },
    ],
    files: new Map([['a.ts', 'export function renamed(): void {}\n']]),
    expected: ['строка «no-row»: якорь «function anchor» не найден в a.ts'],
  },
  {
    name: 'красное: якорь артефакта есть только в комментарии',
    matrix: [
      {
        key: 'no-row',
        place: 'fixture',
        mode: 'no',
        reason: 'не выборка',
        artifacts: [{ path: 'a.ts', anchor: 'function anchor' }],
      },
    ],
    files: new Map([['a.ts', '// export function anchor(): void {}\nconst ok = 1;\n']]),
    expected: ['строка «no-row»: якорь «function anchor» не найден в a.ts'],
  },
];

/** Базовая линия имён кейсов `artifactViolations`. */
const ARTIFACT_CASES_BASELINE: readonly string[] = [
  'чисто: файл и якорь на месте',
  'красное: артефакт удалён',
  'красное: якорь артефакта переименован',
  'красное: якорь артефакта есть только в комментарии',
];

/** Таблицы фикстур с базовой линией имён — сверяются одним проходом. */
const FIXTURE_TABLES: readonly {
  line: string;
  baseline: readonly string[];
  cases: readonly { name: string }[];
}[] = [
  { line: 'CONSUMER_CASES', baseline: CONSUMER_CASES_BASELINE, cases: CONSUMER_CASES },
  { line: 'DIFF_CASES', baseline: DIFF_CASES_BASELINE, cases: DIFF_CASES },
  { line: 'PROFILE_CASES', baseline: PROFILE_CASES_BASELINE, cases: PROFILE_CASES },
  { line: 'ARTIFACT_CASES', baseline: ARTIFACT_CASES_BASELINE, cases: ARTIFACT_CASES },
];

/** Sentinel-негативы: снятие любого из них из линии обязано краснить. */
const FIXTURE_SENTINELS: readonly {
  line: string;
  baseline: readonly string[];
  cases: readonly { name: string }[];
  name: string;
}[] = [
  {
    line: 'CONSUMER_CASES',
    baseline: CONSUMER_CASES_BASELINE,
    cases: CONSUMER_CASES,
    name: 'упоминание в комментарии — не потребитель',
  },
  {
    line: 'DIFF_CASES',
    baseline: DIFF_CASES_BASELINE,
    cases: DIFF_CASES,
    name: 'красное: обход иерархии мимо общего обходчика',
  },
  {
    line: 'PROFILE_CASES',
    baseline: PROFILE_CASES_BASELINE,
    cases: PROFILE_CASES,
    name: 'красное: профиль events получил иерархические операторы (link_types)',
  },
  {
    line: 'ARTIFACT_CASES',
    baseline: ARTIFACT_CASES_BASELINE,
    cases: ARTIFACT_CASES,
    name: 'красное: артефакт удалён',
  },
];

/** Кейс самопроверки функций линий. */
interface LineCheckCase {
  name: string;
  expected: 'red' | 'clean';
  violations: string[];
}

/** Фикстуры помощника линий имён фикстурных таблиц (B1). */
const CASE_LINE_FIXTURES: readonly LineCheckCase[] = [
  {
    name: 'линия кейсов: пустая — красная',
    expected: 'red',
    violations: caseLineViolations('fixtureLine', [], [{ name: 'a' }]),
  },
  {
    name: 'линия кейсов: кейс линии снят — красная',
    expected: 'red',
    violations: caseLineViolations('fixtureLine', ['a', 'b'], [{ name: 'a' }]),
  },
  {
    name: 'линия кейсов: кейс вне линии — красная',
    expected: 'red',
    violations: caseLineViolations('fixtureLine', ['a'], [{ name: 'a' }, { name: 'b' }]),
  },
  {
    name: 'линия кейсов: согласована — чисто',
    expected: 'clean',
    violations: caseLineViolations('fixtureLine', ['a'], [{ name: 'a' }]),
  },
];

/** Кейсы функций линий и sentinel-кейсы настоящих линий (образец d25cdc0b). */
const LINE_CHECK_CASES: readonly LineCheckCase[] = [
  ...CASE_LINE_FIXTURES,
  {
    name: 'линия: пустая — красная',
    expected: 'red',
    violations: lineViolations('fixtureLine', [], []),
  },
  {
    name: 'линия: запись реестра снята — красная',
    expected: 'red',
    violations: lineViolations('fixtureLine', ['fixture-a'], ['fixture-a', 'fixture-b'], {
      exact: true,
    }),
  },
  {
    name: 'линия: надмножество при exact — красное',
    expected: 'red',
    violations: lineViolations('fixtureLine', ['fixture-a', 'fixture-b'], ['fixture-a'], {
      exact: true,
    }),
  },
  ...CONSUMER_SENTINELS.map(
    (sentinel): LineCheckCase => ({
      name: `CONSUMER_LINE: снята запись «${sentinel}»`,
      expected: 'red',
      violations: lineViolations(
        'CONSUMER_LINE',
        CONSUMER_LINE.filter((entry) => entry !== sentinel),
        CONSUMER_REGISTRY,
        { exact: true },
      ),
    }),
  ),
  {
    name: 'CONSUMER_LINE: линия согласована с реестром',
    expected: 'clean',
    violations: lineViolations('CONSUMER_LINE', CONSUMER_LINE, CONSUMER_REGISTRY, { exact: true }),
  },
  ...MATRIX_ROW_SENTINELS.map(
    (sentinel): LineCheckCase => ({
      name: `MATRIX_ROW_REGISTRY: снята запись «${sentinel}»`,
      expected: 'red',
      violations: lineViolations(
        'MATRIX_ROW_REGISTRY',
        MATRIX_ROW_REGISTRY.filter((entry) => entry !== sentinel),
        MATRIX_ROW_REGISTRY,
        { exact: true },
      ),
    }),
  ),
  {
    name: 'MATRIX_ROW_REGISTRY: линия согласована с реестром',
    expected: 'clean',
    violations: lineViolations('MATRIX_ROW_REGISTRY', MATRIX_ROW_REGISTRY, MATRIX_ROW_REGISTRY, {
      exact: true,
    }),
  },
  ...PROFILE_SENTINELS.map(
    (sentinel): LineCheckCase => ({
      name: `PROFILE_LINE: снята запись «${sentinel}»`,
      expected: 'red',
      violations: lineViolations('PROFILE_LINE', PROFILE_LINE.filter((entry) => entry !== sentinel), PROFILE_REGISTRY, {
        exact: true,
      }),
    }),
  ),
  {
    name: 'PROFILE_LINE: линия согласована с реестром',
    expected: 'clean',
    violations: lineViolations('PROFILE_LINE', PROFILE_LINE, PROFILE_REGISTRY, { exact: true }),
  },
  ...ARTIFACT_SENTINELS.map(
    (sentinel): LineCheckCase => ({
      name: `ARTIFACT_LINE: снята запись «${sentinel}»`,
      expected: 'red',
      violations: lineViolations(
        'ARTIFACT_LINE',
        ARTIFACT_LINE.filter((entry) => entry !== sentinel),
        ARTIFACT_REGISTRY,
        { exact: true },
      ),
    }),
  ),
  {
    name: 'ARTIFACT_LINE: линия согласована с реестром',
    expected: 'clean',
    violations: lineViolations('ARTIFACT_LINE', ARTIFACT_LINE, ARTIFACT_REGISTRY, { exact: true }),
  },
  ...FIXTURE_SENTINELS.map(
    (sentinel): LineCheckCase => ({
      name: `линия кейсов ${sentinel.line}: снят кейс «${sentinel.name}»`,
      expected: 'red',
      violations: caseLineViolations(
        sentinel.line,
        sentinel.baseline.filter((name) => name !== sentinel.name),
        sentinel.cases,
      ),
    }),
  ),
  {
    name: 'positiveCheckViolations: шаблон не найден — красный',
    expected: 'red',
    violations: positiveCheckViolations(
      [{ name: 'fixture', file: null, pattern: /x/, reason: 'r' }],
      () => 'y',
    ),
  },
  {
    name: 'positiveCheckViolations: всё на месте — чисто',
    expected: 'clean',
    violations: positiveCheckViolations(
      [{ name: 'fixture', file: null, pattern: /x/, reason: 'r' }],
      () => 'x',
    ),
  },
  ...POSITIVE_CHECK_SENTINELS.map(
    (sentinel): LineCheckCase => ({
      name: `POSITIVE_CHECKS: снят позитив «${sentinel}»`,
      expected: 'red',
      violations: lineViolations(
        'POSITIVE_CHECKS',
        POSITIVE_CHECKS.filter((check) => check.name !== sentinel).map((check) => check.name),
        POSITIVE_CHECK_REGISTRY,
        { exact: true },
      ),
    }),
  ),
  {
    name: 'POSITIVE_CHECKS: реестр согласован с данными',
    expected: 'clean',
    violations: lineViolations(
      'POSITIVE_CHECKS',
      POSITIVE_CHECKS.map((check) => check.name),
      POSITIVE_CHECK_REGISTRY,
      { exact: true },
    ),
  },
];

/** Реестр кейсов самопроверки: литерал, снятие записи любой стороны краснит. */
const LINE_CHECK_REGISTRY: readonly string[] = [
  'линия: пустая — красная',
  'линия: запись реестра снята — красная',
  'линия: надмножество при exact — красное',
  'линия кейсов: пустая — красная',
  'линия кейсов: кейс линии снят — красная',
  'линия кейсов: кейс вне линии — красная',
  'линия кейсов: согласована — чисто',
  'линия кейсов CONSUMER_CASES: снят кейс «упоминание в комментарии — не потребитель»',
  'линия кейсов DIFF_CASES: снят кейс «красное: обход иерархии мимо общего обходчика»',
  'линия кейсов PROFILE_CASES: снят кейс «красное: профиль events получил иерархические операторы (link_types)»',
  'линия кейсов ARTIFACT_CASES: снят кейс «красное: артефакт удалён»',
  'CONSUMER_LINE: снята запись «server/src/domain/chronicle-service.ts»',
  'CONSUMER_LINE: снята запись «server/src/routes/structures.ts»',
  'CONSUMER_LINE: линия согласована с реестром',
  'MATRIX_ROW_REGISTRY: снята запись «chronicle»',
  'MATRIX_ROW_REGISTRY: снята запись «publication-recipe»',
  'MATRIX_ROW_REGISTRY: снята запись «mcp-parity»',
  'MATRIX_ROW_REGISTRY: линия согласована с реестром',
  'PROFILE_LINE: снята запись «events»',
  'PROFILE_LINE: снята запись «attachments»',
  'PROFILE_LINE: линия согласована с реестром',
  'ARTIFACT_LINE: снята запись «server/src/routes/thoughts.ts#function resolveCanvasLinkFilter»',
  'ARTIFACT_LINE: линия согласована с реестром',
  'positiveCheckViolations: шаблон не найден — красный',
  'positiveCheckViolations: всё на месте — чисто',
  'POSITIVE_CHECKS: снят позитив «реальные потребители сверены с матрицей»',
  'POSITIVE_CHECKS: снят позитив «профили сверены с матрицей»',
  'POSITIVE_CHECKS: реестр согласован с данными',
];

/** Прочитать файл репозитория; `null` — файла нет (артефакт удалён). */
function readRepo(rel: string): string | null {
  const abs = path.join(REPO_ROOT, rel);
  return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null;
}

/** Все серверные исходники + общий реестр профилей — вход чистых функций. */
function loadServerCode(): Map<string, string> {
  const code = new Map<string, string>();
  for (const abs of listSourceFiles(SERVER_SRC_ROOT)) {
    const rel = path.relative(SERVER_SRC_ROOT, abs).split(path.sep).join('/');
    code.set(`server/src/${rel}`, fs.readFileSync(abs, 'utf8'));
  }
  const shared = readRepo(SHARED_PROFILES);
  assert.ok(shared !== null, `${SHARED_PROFILES} обязан существовать`);
  code.set(SHARED_PROFILES, shared);
  return code;
}

/** Сериализованные артефакты матрицы: «путь#якорь» — для сверки с линией. */
function artifactEntries(matrix: readonly MatrixRow[]): string[] {
  return matrix
    .flatMap((row) => (row.artifacts ?? []).map((artifact) => `${artifact.path}#${artifact.anchor}`))
    .sort();
}

describe(
  'сторож паритета: link_types в иерархии — потребители и профили (7f86f4b0)',
  () => {
    it('логика сторожа — чистые функции, ассерты не разбирают исходники', () => {
      // Контракт стандарта f36a5207: разбор кода живёт в parseConsumers/
      // diffConsumers/checkProfiles; тест ниже их только вызывает.
      assert.equal(typeof parseConsumers, 'function');
      assert.equal(typeof diffConsumers, 'function');
      assert.equal(typeof checkProfiles, 'function');
      for (const name of ['parseConsumers', 'diffConsumers', 'checkProfiles']) {
        const source = fs.readFileSync(SELF_FILE, 'utf8');
        assert.ok(source.includes(`export function ${name}(`), `${name} обязан быть экспортирован`);
      }
    });

    it('фикстурные таблицы удержаны базовыми линиями имён', () => {
      const found = FIXTURE_TABLES.flatMap((fixture) =>
        caseLineViolations(fixture.line, fixture.baseline, fixture.cases),
      );
      assert.deepEqual(
        found,
        [],
        `фикстурные таблицы разошлись с базовыми линиями (негатив без строки или строка без кейса):\n${found.join('\n')}`,
      );
    });

    it('линии включения не пусты и согласованы с реестрами', () => {
      const found = [
        ...lineViolations('CONSUMER_LINE', CONSUMER_LINE, CONSUMER_REGISTRY, { exact: true }),
        ...lineViolations('PROFILE_LINE', PROFILE_LINE, PROFILE_REGISTRY, { exact: true }),
        ...lineViolations('ARTIFACT_LINE', ARTIFACT_LINE, ARTIFACT_REGISTRY, { exact: true }),
        ...lineViolations('LINE_CHECK_CASES', LINE_CHECK_CASES.map((testCase) => testCase.name), LINE_CHECK_REGISTRY, {
          exact: true,
        }),
        ...lineViolations(
          'POSITIVE_CHECKS',
          POSITIVE_CHECKS.map((check) => check.name),
          POSITIVE_CHECK_REGISTRY,
          { exact: true },
        ),
        ...positiveCheckViolations(POSITIVE_CHECKS, (rel) =>
          rel === null ? fs.readFileSync(SELF_FILE, 'utf8') : readRepo(rel) ?? '',
        ),
      ];
      assert.deepEqual(found, [], `самопроверка сторожа не удержана:\n${found.join('\n')}`);
    });

    it('самопроверка: функции линий краснят пустоту и снятые записи', () => {
      const failures: string[] = [];
      for (const testCase of LINE_CHECK_CASES) {
        const red = testCase.violations.length !== 0;
        if (red !== (testCase.expected === 'red')) {
          failures.push(
            `${testCase.name}: ожидалось «${testCase.expected}», нарушений ${testCase.violations.length}`,
          );
        }
      }
      assert.deepEqual(failures, [], `кейсы самопроверки не держат поведение:\n${failures.join('\n')}`);
    });

    it('parseConsumers: вызовы считаются, объявления/комментарии — нет', () => {
      const failures: string[] = [];
      for (const testCase of CONSUMER_CASES) {
        const actual = parseConsumers(new Map([['server/src/domain/x.ts', testCase.source]]));
        try {
          assert.deepEqual(actual, testCase.expected);
        } catch (error) {
          failures.push(`${testCase.name}: ${String(error)}`);
        }
      }
      assert.deepEqual(failures, [], failures.join('\n'));
    });

    it('diffConsumers: фикстуры краснят нарушения и пропускают чистый набор', () => {
      const failures: string[] = [];
      for (const testCase of DIFF_CASES) {
        const actual = diffConsumers(testCase.code, testCase.matrix);
        try {
          assert.deepEqual(actual, testCase.expected);
        } catch (error) {
          failures.push(`${testCase.name}: ${String(error)}`);
        }
      }
      assert.deepEqual(failures, [], failures.join('\n'));
    });

    it('checkProfiles: фикстуры краснят дрейф профилей в обе стороны', () => {
      const failures: string[] = [];
      for (const testCase of PROFILE_CASES) {
        const actual = checkProfiles(testCase.code, testCase.rows);
        try {
          assert.deepEqual(actual, testCase.expected);
        } catch (error) {
          failures.push(`${testCase.name}: ${String(error)}`);
        }
      }
      assert.deepEqual(failures, [], failures.join('\n'));
    });

    it('артефакты строк «нет»: фикстуры краснят удаление и переименование', () => {
      const failures: string[] = [];
      for (const testCase of ARTIFACT_CASES) {
        const actual = artifactViolations(testCase.matrix, (rel) => testCase.files.get(rel) ?? null);
        try {
          assert.deepEqual(actual, testCase.expected);
        } catch (error) {
          failures.push(`${testCase.name}: ${String(error)}`);
        }
      }
      assert.deepEqual(failures, [], failures.join('\n'));
    });

    it('реальные потребители: два списка и матрица сходятся', () => {
      const code = loadServerCode();
      assert.deepEqual(parseConsumers(code), CONSUMER_LINE, 'состав потребителей разошёлся с линией');
      assert.deepEqual(diffConsumers(code, MATRIX), []);
      assert.deepEqual(
        MATRIX.map((row) => row.key),
        MATRIX_ROW_REGISTRY.slice(),
        'строки матрицы разошлись с реестром',
      );
    });

    it('реальные профили: реестр FILTER_PROFILES сходится с матрицей', () => {
      const code = loadServerCode();
      assert.deepEqual(checkProfiles(code, PROFILE_ROWS), []);
      assert.deepEqual(
        [...new Set(PROFILE_ROWS.map((row) => row.id))].sort(),
        PROFILE_REGISTRY.slice().sort(),
        'профили разошлись с линией',
      );
    });

    it('реальные артефакты строк «нет»: файлы и якоря живы', () => {
      assert.deepEqual(artifactViolations(MATRIX, readRepo), []);
      assert.deepEqual(artifactEntries(MATRIX), ARTIFACT_LINE.slice());
      for (const row of MATRIX) {
        if (row.mode === 'no' && row.artifacts !== undefined) {
          assert.ok(
            ARTIFACT_LINE.some((entry) => entry.startsWith(`${row.artifacts![0]!.path}#`)),
            `строка «${row.key}» не отражена в линии артефактов`,
          );
        }
      }
    });
  },
);

/* self-source-anchors:start */
/**
 * Якорь самопроверки: полный текст каждого верхнеуровневого `it(...)` этого
 * файла удержан по хешу, а весь остальной код, фикстуры и чтения источников —
 * хешем скелета (файл без блока якорей, комментариев и `it`). Снятие `it`,
 * изменение ассерта, no-op помощника или подмена чтения/источника — красный;
 * пара взаимных якорных `it` ловит снятие каждого из них и подмену собственного
 * чтения; границы самопроверки — точный список 1–4 в шапке файла, пересчёт —
 * `npm run guard:anchors -- <пакет>`; свежесть якорей стережёт
 * `guard-anchors-fresh.test.ts`.
 */
const SELF_SOURCE_SKELETON_HASH = '6b765fcbb3545416';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'логика сторожа — чистые функции, ассерты не разбирают исходники', hash: '6ec03411fa4b68a3' },
  { name: 'фикстурные таблицы удержаны базовыми линиями имён', hash: '7375eeadf9e486c6' },
  { name: 'линии включения не пусты и согласованы с реестрами', hash: 'ae8ba1dc2e9b5220' },
  { name: 'самопроверка: функции линий краснят пустоту и снятые записи', hash: '09e9e4d5615c3623' },
  { name: 'parseConsumers: вызовы считаются, объявления/комментарии — нет', hash: 'fa78ccf7751e2276' },
  { name: 'diffConsumers: фикстуры краснят нарушения и пропускают чистый набор', hash: '356392b0b6e02a5a' },
  { name: 'checkProfiles: фикстуры краснят дрейф профилей в обе стороны', hash: 'b49878d42efa96b8' },
  { name: 'артефакты строк «нет»: фикстуры краснят удаление и переименование', hash: 'daffe60fa88104a6' },
  { name: 'реальные потребители: два списка и матрица сходятся', hash: '3b9115707eb5fbcd' },
  { name: 'реальные профили: реестр FILTER_PROFILES сходится с матрицей', hash: 'c91926346eb554aa' },
  { name: 'реальные артефакты строк «нет»: файлы и якоря живы', hash: '815671713920052c' },
  { name: 'якорь самопроверки: тексты it не сокращены (прямой)', hash: 'a94dbe54e000a51d' },
  { name: 'якорь самопроверки: тексты it не сокращены (взаимный)', hash: '9af619796dab2b86' },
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
    const skeletonFound = selfSourceSkeletonViolations(source, SELF_SOURCE_SKELETON_HASH);
    assert.deepEqual(skeletonFound, [], skeletonFound.join('\n'));
    const found = selfSourceAnchorsViolations(source, SELF_SOURCE_ANCHORS);
    assert.deepEqual(found, [], found.join('\n'));
  });
});
/* self-source-anchors:end */
