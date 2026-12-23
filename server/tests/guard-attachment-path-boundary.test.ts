/**
 * Сторож: функции, читающие, пишущие, хеширующие, отдающие потоком,
 * удаляющие и копирующие файл вложения, обязаны проходить через единый
 * помощник границы серверного хранения (ошибки 079163d8 и 378341fd, решение
 * пользователя 12.12.2026; стандарт «Правило без теста-сторожа не считается
 * введённым»).
 *
 * Правило: сервер трогает файл вложения только по РЕАЛЬНОМУ пути внутри
 * каталога `<dataDir>/networks/<nid>/attachments`; символьная ссылка или
 * junction из каталога наружу раскрывается и отвергается. Внешние пути
 * разрешаются только серверной настройкой и только для чтения/записи
 * содержимого; хеш, raw-поток, удаление серверной копии, межсетевое
 * копирование и экспорт внешние файлы не получают никогда. Код, трогающий
 * файл, обязан вызывать помощник границы:
 *   `getAttachmentContent` / `updateAttachmentContent` →
 *   `assertAttachmentFileServiceable` → `attachmentFileIsServiceable` →
 *   `isServerStoredAttachmentPath` → `resolveServerStoredAttachmentPath` →
 *   `resolveStoredAttachmentPathInside` (единственная реализация сравнения
 *   реальных путей);
 *   `fileContentHash` / `findReusableByHash` → `isServerStoredAttachmentPath`;
 *   `getAttachmentRawByPath` / `removeStoredFile` →
 *   `resolveServerStoredAttachmentPath`;
 *   `AttachmentFileCopier.resolveFilePath` → `resolveStoredAttachmentPathInside`.
 * Файловые точки вне сервиса вложений ведутся отдельным реестром
 *   {@link BOUNDARY_FILE_POINTS}: `joinWithinDir` (экспорт `.etnx`),
 *   `storedAttachmentPath` (экспорт публикации), `readImportSource` (чтение
 *   `etnx_file` в MCP-импорте, ошибка f4895fc1) и `resolveBoundedEtnxTargetPath`
 *   (запись `destination.etnx_file` в MCP-экспорте, ошибка 7fe66e8e) →
 *   `resolveStoredAttachmentPathInside`.
 * Миграционный хеш `etn_file_sha256` (ошибка fb21b6ba) ведётся реестром
 *   {@link BOUNDARY_DB_POINTS}: `registerMigrationHelpers` в `db/network-db.ts` →
 *   `resolveStoredAttachmentPathInside`.
 * Сам каталог границы не должен быть ссылкой наружу (ошибка 75d37f9b): функции,
 *   берущие каталог границы (`exports`, `imports`, `attachments`) за корень
 *   сравнения реальных путей, обязаны сначала убедиться, что реальный каталог
 *   границы лежит внутри реального `dataDir`, — реестр
 *   {@link BOUNDARY_ROOT_POINTS} → `isBoundaryDirInsideDataDir` (иначе
 *   `resolveStoredAttachmentPathInside` берёт `realpath` ссылки за корень и
 *   пропускает внешние файлы).
 * Единственная реализация сравнения реальных путей живёт в листовом модуле
 *   `domain/attachment-path.ts` (без импортов домена/БД); `attachment-service.ts`
 *   импортирует и реэкспортирует её для прежних вызывающих.
 *
 * Проводка: `server/src/index.ts` обязан передать
 * `config.allowExternalAttachmentPaths` в `configureAttachmentPaths` — иначе
 * настройка из конфига не доходит до домена (линия
 * {@link WIRING_SELF_CHECK_BASELINE}).
 *
 * Линии включения: {@link BOUNDARY_CALLERS} и {@link BOUNDARY_HELPER_CHAIN} —
 * реестры «функция → обязательный вызов»; сверка линии с реестром
 * двусторонняя: опустошение линии, снятие записи из реестра и запись реестра
 * без строки линии краснят тест (новая запись вносится вместе со строкой линии).
 * Строгие линии кейсов самопроверки (`SELF_CHECK_BASELINE`,
 * `LEAF_SHAPE_BASELINE`, `LINE_HELPER_BASELINE`, `REGISTRY_LINE_BASELINE`,
 * `POINT_SELF_CHECK_BASELINE`, `POSITIVE_SELF_CHECK_BASELINE`,
 * `WIRING_SELF_CHECK_BASELINE`, `GUARD_POSITIVE_BASELINE`): кейс без строки
 * линии и строка линии без кейса краснят. Таблица `REGISTRY_LINE_CASES` держит
 * позитив и три негатива (пустая линия, строка линии без реестра, запись реестра
 * без строки линии) каждой линии реестра, `LEAF_SHAPE_CASES` — каждое
 * правило формы листового модуля, `POSITIVE_SELF_CHECK_CASES` — позитив и
 * негатив проверки мета-позитивов. Позитивы реальных файлов читаются и
 * проверяются независимо по путям (не только через фикстуру/переменную), а у
 * двусторонних сверок (`caseLineViolations`) каждая сторона и проверка
 * пустоты — изолированные кейсы `LINE_HELPER_CASES`. {@link GUARD_POSITIVE_CHECKS}
 * проверяет по собственному тексту сторожа, что ключевые позитивы и таблицы
 * реально исполняются (снятие `it`, вызова или проверки краснит); `it`
 * «позитивы сторожа…» и первый `it` взаимно привязаны: оба исполняют сверку
 * `GUARD_POSITIVE_BASELINE`/`GUARD_POSITIVE_CHECKS`, а шаблоны проверяют текст
 * каждого из них, поэтому снятие любого из двух краснит прогон.
 *
 * Граница сторожа: он видит только текст `server/src/domain/attachment-service.ts`,
 * `server/src/domain/attachment-path.ts` (реализация границы),
 * `server/src/db/network-db.ts` (миграционный хеш),
 * `server/src/domain/import-service-mcp.ts` (чтение `etnx_file`),
 * `server/src/domain/import-service.ts` (запись вложений при импорте),
 * `server/src/domain/export-service.ts`, `server/src/domain/publication-export-service.ts`
 * и `server/src/index.ts` (проводка) и наличие вызова по имени. Правило проверяет
 * присутствие вызова в теле функции, а не в каждой ветке: в
 * `resolveBoundedEtnxTargetPath` (`export-service.ts`) два вызова
 * `resolveStoredAttachmentPathInside` — существующая запись и ближайший
 * существующий предок; снятие одного из двух вызовов остаётся зелёным
 * (граница 4). Вызов из другого файла, обход вида `void assertAttachmentFileServiceable;` и вызов в
 * теле недостижимой ветки статически неотличимы — поведение держат
 * `server/tests/routes-attachment-content-boundary.test.ts`,
 * `server/tests/attachment-service.test.ts`,
 * `server/tests/publication-export.test.ts` и
 * `server/tests/etnx-direct-export.test.ts` (контракт 404/422, файл и
 * метаданные прежние, junction, потолок хеша, внешний путь без хеша, удаление
 * и копирование через ссылку, экспорт через ссылку, отсутствующий каталог
 * вложений целиком).
 *
 * Экспорт через симлинк НА ФАЙЛ наружу (`etnx-direct-export.test.ts`) на
 * Windows стоит со `skip` по платформе: файловый симлинк требует привилегии
 * `SeCreateSymbolicLinkPrivilege` (EPERM без неё), а junction на файл не
 * разрешается. Кейс доказывается Unix-прогоном, и он ОБЯЗАТЕЛЕН: зелёный
 * Windows-прогон этот путь не проверяет (дефект `22d94408`, найденный
 * тестировщиком именно в WSL/Linux). Junction на КАТАЛОГ наружу проверяется
 * на обеих платформах (raw, удаление, копирование, публикация).
 *
 * Сторож входит в обычный прогон `npm -w @etn/server test`.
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
import {
  selfSourceAnchorHash,
  selfSourceAnchorsViolations,
  selfSourceSkeletonHash,
  selfSourceSkeletonViolations,
} from './guard-helpers.js';

/** Корень `server/src` — для файловых точек вне сервиса вложений. */
const SERVER_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');

/** Сам файл сторожа: позитивы-мета проверяют его собственный текст. */
const SELF_FILE = fileURLToPath(import.meta.url);

const SERVICE_SRC_PATH = path.join(SERVER_SRC, 'domain', 'attachment-service.ts');

/** Листовой модуль единственной реализации правила границы. */
const PATH_SRC_PATH = path.join(SERVER_SRC, 'domain', 'attachment-path.ts');

/** Точка старта сервера: здесь настройка из конфига передаётся в домен. */
const INDEX_SRC_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'src',
  'index.ts',
);

/**
 * Функции, трогающие файл вложения, и обязательный вызов помощника в их теле.
 * Снятие или опустошение линии — красный; новая функция того же класса
 * добавляется строкой вместе с вызовом.
 */
const BOUNDARY_CALLERS: Record<string, string> = {
  getAttachmentContent: 'assertAttachmentFileServiceable',
  updateAttachmentContent: 'assertAttachmentFileServiceable',
  // Хеш — строго по реальному пути файла: настройка внешних путей на него не
  // влияет (ADR e3a35864).
  fileContentHash: 'isServerStoredAttachmentPath',
  // Защита дедупликации (ошибка fb21b6ba, круг 2): строка с content_hash
  // переиспользуется, только если её file_path — серверный файл внутри
  // каталога вложений; внешний путь не даёт reused даже со старым хешем.
  findReusableByHash: 'isServerStoredAttachmentPath',
  // Потоковая выдача — строго по реальному пути внутри каталога: настройка
  // внешних путей поток не расширяет (ошибка 378341fd).
  getAttachmentRawByPath: 'resolveServerStoredAttachmentPath',
  // Выдача по идентификатору вложения (0.17.2, задача 0ba37e4d): только
  // серверная копия внутри каталога; внешний путь — 404 `no_file`, настройка
  // внешних путей поток не расширяет (079163d8).
  getAttachmentRawById: 'resolveServerStoredAttachmentPath',
  // Удаление серверной копии — только реальный путь внутри каталога: ссылка
  // из каталога наружу не удаляет внешний файл (ошибка 378341fd).
  removeStoredFile: 'resolveServerStoredAttachmentPath',
  // Межсетевое копирование — только реальный файл внутри каталога источника:
  // ссылка наружу не выносит внешний файл в сеть-получатель (378341fd).
  'AttachmentFileCopier.resolveFilePath': 'resolveStoredAttachmentPathInside',
};

/** Цепочка внутренних помощников до единственной реализации правила. */
const BOUNDARY_HELPER_CHAIN: Record<string, string> = {
  assertAttachmentFileServiceable: 'attachmentFileIsServiceable',
  attachmentFileIsServiceable: 'isServerStoredAttachmentPath',
  isServerStoredAttachmentPath: 'resolveServerStoredAttachmentPath',
  resolveServerStoredAttachmentPath: 'resolveStoredAttachmentPathInside',
};

/**
 * Файловые точки экспорта вне сервиса вложений: `файл:функция` → обязательный
 * вызов помощника границы (ошибка 378341fd).
 */
const BOUNDARY_FILE_POINTS: Readonly<
  Record<string, { file: string; function: string; required: string }>
> = {
  'export-service.ts:joinWithinDir': {
    file: 'domain/export-service.ts',
    function: 'joinWithinDir',
    required: 'resolveStoredAttachmentPathInside',
  },
  'publication-export-service.ts:storedAttachmentPath': {
    file: 'domain/publication-export-service.ts',
    function: 'storedAttachmentPath',
    required: 'resolveStoredAttachmentPathInside',
  },
  // Чтение `etnx_file` в MCP-импорте (ошибка f4895fc1, 0.17.3): граница
  // каталога импорта через тот же помощник реальных путей.
  'import-service-mcp.ts:readImportSource': {
    file: 'domain/import-service-mcp.ts',
    function: 'readImportSource',
    required: 'resolveStoredAttachmentPathInside',
  },
  // Запись `destination.etnx_file` в MCP-экспорте (ошибка 7fe66e8e, 0.17.3):
  // граница каталога экспорта `<dataDir>/exports` через тот же помощник.
  'export-service.ts:resolveBoundedEtnxTargetPath': {
    file: 'domain/export-service.ts',
    function: 'resolveBoundedEtnxTargetPath',
    required: 'resolveStoredAttachmentPathInside',
  },
};

/** Снимок реестра вызывающих на момент введения сторожа (только растёт). */
const BOUNDARY_CALLERS_LINE = [
  'getAttachmentContent',
  'updateAttachmentContent',
  'fileContentHash',
  'findReusableByHash',
  'getAttachmentRawByPath',
  'getAttachmentRawById',
  'removeStoredFile',
  'AttachmentFileCopier.resolveFilePath',
];

/** Снимок цепочки помощников на момент введения сторожа (только растёт). */
const BOUNDARY_HELPER_CHAIN_LINE = [
  'assertAttachmentFileServiceable',
  'attachmentFileIsServiceable',
  'isServerStoredAttachmentPath',
  'resolveServerStoredAttachmentPath',
];

/** Снимок файловых точек экспорта (только растёт). */
const BOUNDARY_FILE_POINTS_LINE = [
  'export-service.ts:joinWithinDir',
  'publication-export-service.ts:storedAttachmentPath',
  'import-service-mcp.ts:readImportSource',
  'export-service.ts:resolveBoundedEtnxTargetPath',
];

/**
 * Точки вне сервиса вложений, читающие/хеширующие файл вложения: миграционный
 * хеш `etn_file_sha256` (ошибка fb21b6ba) обязан пройти через ту же границу.
 */
const BOUNDARY_DB_POINTS: Readonly<
  Record<string, { file: string; function: string; required: string }>
> = {
  'network-db.ts:registerMigrationHelpers': {
    file: 'db/network-db.ts',
    function: 'registerMigrationHelpers',
    required: 'resolveStoredAttachmentPathInside',
  },
};

/** Снимок точек БД с файловыми помощниками (только растёт). */
const BOUNDARY_DB_POINTS_LINE = ['network-db.ts:registerMigrationHelpers'];

/**
 * Функции, берущие каталог границы за корень сравнения реальных путей: сам
 * каталог границы обязан лежать внутри реального `dataDir` (ошибка 75d37f9b).
 * Иначе junction/симлинк на сам каталог границы наружу проходит границу.
 */
const BOUNDARY_ROOT_POINTS: Readonly<
  Record<string, { file: string; function: string; required: string }>
> = {
  'attachment-service.ts:resolveServerStoredAttachmentPath': {
    file: 'domain/attachment-service.ts',
    function: 'resolveServerStoredAttachmentPath',
    required: 'isBoundaryDirInsideDataDir',
  },
  'attachment-service.ts:isPathParentInsideStoredDir': {
    file: 'domain/attachment-service.ts',
    function: 'isPathParentInsideStoredDir',
    required: 'isBoundaryDirInsideDataDir',
  },
  'attachment-service.ts:createAttachmentFileResult': {
    file: 'domain/attachment-service.ts',
    function: 'createAttachmentFileResult',
    required: 'isBoundaryDirInsideDataDir',
  },
  'attachment-service.ts:AttachmentFileCopier.resolveFilePath': {
    file: 'domain/attachment-service.ts',
    function: 'AttachmentFileCopier.resolveFilePath',
    required: 'isBoundaryDirInsideDataDir',
  },
  'export-service.ts:resolveBoundedEtnxTargetPath': {
    file: 'domain/export-service.ts',
    function: 'resolveBoundedEtnxTargetPath',
    required: 'isBoundaryDirInsideDataDir',
  },
  'export-service.ts:joinWithinDir': {
    file: 'domain/export-service.ts',
    function: 'joinWithinDir',
    required: 'isBoundaryDirInsideDataDir',
  },
  'publication-export-service.ts:storedAttachmentPath': {
    file: 'domain/publication-export-service.ts',
    function: 'storedAttachmentPath',
    required: 'isBoundaryDirInsideDataDir',
  },
  'publication-export-service.ts:unavailableReason': {
    file: 'domain/publication-export-service.ts',
    function: 'unavailableReason',
    required: 'isBoundaryDirInsideDataDir',
  },
  'import-service-mcp.ts:readImportSource': {
    file: 'domain/import-service-mcp.ts',
    function: 'readImportSource',
    required: 'isBoundaryDirInsideDataDir',
  },
  'import-service.ts:applyManifest': {
    file: 'domain/import-service.ts',
    function: 'applyManifest',
    required: 'isBoundaryDirInsideDataDir',
  },
  'network-db.ts:registerMigrationHelpers': {
    file: 'db/network-db.ts',
    function: 'registerMigrationHelpers',
    required: 'isBoundaryDirInsideDataDir',
  },
};

/** Снимок функций с проверкой каталога границы внутри dataDir (только растёт). */
const BOUNDARY_ROOT_POINTS_LINE = [
  'attachment-service.ts:resolveServerStoredAttachmentPath',
  'attachment-service.ts:isPathParentInsideStoredDir',
  'attachment-service.ts:createAttachmentFileResult',
  'attachment-service.ts:AttachmentFileCopier.resolveFilePath',
  'export-service.ts:resolveBoundedEtnxTargetPath',
  'export-service.ts:joinWithinDir',
  'publication-export-service.ts:storedAttachmentPath',
  'publication-export-service.ts:unavailableReason',
  'import-service-mcp.ts:readImportSource',
  'import-service.ts:applyManifest',
  'network-db.ts:registerMigrationHelpers',
];

/**
 * Снимок таблицы самопроверки. Линия строгая: снятый кейс и кейс вне линии —
 * красный (логика сторожа и её доказательства живут в одном файле).
 */
const SELF_CHECK_BASELINE = [
  'чисто: каждый вызов на месте',
  'красный: в теле нет обязательного вызова',
  'красный: вызов упомянут только в комментарии',
  'красный: вызов упомянут только в блочном комментарии',
  'красный: функции нет в исходнике',
  'красный: цепочка помощников оборвана',
  'чисто: метод класса вызывает помощник',
  'красный: метод класса без обязательного вызова',
];

/**
 * Тело функции верхнего уровня по её имени (`Owner.method` — тела метода
 * класса) либо `null`, если объявления нет.
 */
function extractFunctionBody(source: string, name: string): string | null {
  const dot = name.indexOf('.');
  if (dot !== -1) {
    return extractMethodBody(source, name.slice(0, dot), name.slice(dot + 1));
  }
  const marker = `function ${name}(`;
  const start = source.indexOf(marker);
  if (start === -1) return null;
  const lineStart = source.lastIndexOf('\n', start) + 1;
  // Объявление верхнего уровня: `function`, `export function` или `export async function`.
  if (!/^(?:export\s+)?(?:async\s+)?$/.test(source.slice(lineStart, start))) return null;
  const end = source.indexOf('\n}', start);
  if (end === -1) return null;
  return source.slice(start, end + 2);
}

/**
 * Тело метода класса по `Owner` и имени метода либо `null`. Объявление
 * ищется после `class Owner`; перед именем метода допускаются только
 * модификаторы — вызов `this.method(` этой ветке не удовлетворяет. Конец
 * тела — первая строка ровно с двумя пробелами и `}` (Prettier: тело метода
 * на отступе 4, вложенные блоки закрываются глубже).
 */
function extractMethodBody(source: string, owner: string, method: string): string | null {
  const classStart = source.indexOf(`class ${owner}`);
  if (classStart === -1) return null;
  const marker = `${method}(`;
  const at = source.indexOf(marker, classStart);
  if (at === -1) return null;
  const lineStart = source.lastIndexOf('\n', at) + 1;
  const prefix = source.slice(lineStart, at);
  if (!/^[ \t]*(?:(?:public|private|protected|static|readonly|async|get|set)\s+)*$/.test(prefix)) {
    return null;
  }
  const end = source.indexOf('\n  }', at);
  if (end === -1) return null;
  return source.slice(at, end + 4);
}

/** Убрать комментарии (строчные и блочные): упоминание в комментарии вызовом не считается. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

/** Функции реестра, в чьём теле нет обязательного вызова (или которых нет). */
function missingBoundaryCalls(
  source: string,
  registry: Readonly<Record<string, string>>,
): string[] {
  const violations: string[] = [];
  for (const [fn, required] of Object.entries(registry)) {
    const body = extractFunctionBody(source, fn);
    if (body === null) {
      violations.push(`${fn}: функция не найдена в исходнике`);
      continue;
    }
    const call = new RegExp(`\\b${required}\\s*\\(`);
    if (!call.test(stripComments(body))) {
      violations.push(`${fn}: нет обязательного вызова ${required}(`);
    }
  }
  return violations;
}

/** Файловая точка вне сервиса вложений: файл, функция и обязательный вызов. */
interface BoundaryPoint {
  file: string;
  function: string;
  required: string;
}

/** Пары «точка → обязательный вызов» для линии реестра. */
function pointRegistry(points: Readonly<Record<string, BoundaryPoint>>): Record<string, string> {
  return Object.fromEntries(Object.entries(points).map(([key, point]) => [key, point.required]));
}

/**
 * Нарушения файловых точек: каждая обязана вызывать свой помощник границы.
 * Чистая функция; источник текста передаётся снаружи — фикстуры проверяют её
 * напрямую, сторож читает реальные файлы.
 */
function pointBoundaryViolations(
  points: Readonly<Record<string, BoundaryPoint>>,
  readSource: (rel: string) => string,
): string[] {
  const violations: string[] = [];
  for (const [key, point] of Object.entries(points)) {
    let src: string;
    try {
      src = readSource(point.file);
    } catch {
      violations.push(`${key}: файл ${point.file} не читается`);
      continue;
    }
    for (const found of missingBoundaryCalls(src, { [point.function]: point.required })) {
      violations.push(`${key}: ${found}`);
    }
  }
  return violations;
}

/**
 * Форма листового помощника границы и его импорта/реэкспорта в сервисе:
 * единственная реализация живёт в `domain/attachment-path.ts`, сервис
 * импортирует и реэкспортирует её для прежних вызывающих.
 */
function leafBoundaryShapeViolations(serviceSrc: string, pathSrc: string): string[] {
  const violations: string[] = [];
  if (!/export function resolveStoredAttachmentPathInside\(/.test(pathSrc)) {
    violations.push('листовой модуль: resolveStoredAttachmentPathInside не экспортирована');
  }
  if (!/export function isPathParentInsideDir\(/.test(pathSrc)) {
    violations.push('листовой модуль: isPathParentInsideDir не экспортирована');
  }
  if (
    !/import\s*\{[^}]*\bresolveStoredAttachmentPathInside\b[^}]*\}\s*from\s*'\.\/attachment-path\.js'/.test(
      serviceSrc,
    )
  ) {
    violations.push('сервис: нет импорта resolveStoredAttachmentPathInside из ./attachment-path.js');
  }
  if (!/export\s*\{[^}]*\bresolveStoredAttachmentPathInside\b[^}]*\}/.test(serviceSrc)) {
    violations.push('сервис: нет реэкспорта resolveStoredAttachmentPathInside');
  }
  if (!/export function resolveServerStoredAttachmentPath\(/.test(serviceSrc)) {
    violations.push('сервис: resolveServerStoredAttachmentPath не экспортирована');
  }
  if (!/export function isServerStoredAttachmentPath\(/.test(serviceSrc)) {
    violations.push('сервис: isServerStoredAttachmentPath не экспортирована');
  }
  if (!/export function configureAttachmentPaths\(/.test(serviceSrc)) {
    violations.push('сервис: configureAttachmentPaths не экспортирована');
  }
  const impl = extractFunctionBody(pathSrc, 'resolveStoredAttachmentPathInside');
  if (impl === null) {
    violations.push('листовой модуль: тело resolveStoredAttachmentPathInside не найдено');
  } else {
    if (!/realpathSync\.native\s*\(/.test(impl)) {
      violations.push('resolveStoredAttachmentPathInside: не раскрывает реальные пути');
    }
    if (!/path\.isAbsolute\s*\(/.test(impl)) {
      violations.push('resolveStoredAttachmentPathInside: относительный путь не отсечён');
    }
    if (!/realPathWithinDir\s*\(/.test(impl)) {
      violations.push('resolveStoredAttachmentPathInside: сравнение реальных путей не через помощник');
    }
  }
  const compare = extractFunctionBody(pathSrc, 'realPathWithinDir');
  if (compare === null) {
    violations.push('листовой модуль: тело realPathWithinDir не найдено');
  } else if (!/process\.platform\s*===\s*'win32'/.test(compare)) {
    violations.push('realPathWithinDir: на Windows регистр не учитывается');
  }
  return violations;
}

/** Позитив-мета: шаблон обязан присутствовать в тексте файла сторожа. */
interface PositiveCheck {
  name: string;
  pattern: RegExp;
  reason: string;
}

/** Нарушения позитивов-мета по переданному тексту файла сторожа. */
function positiveCheckViolations(checks: readonly PositiveCheck[], source: string): string[] {
  return checks
    .filter((check) => !check.pattern.test(source))
    .map((check) => `${check.name}: ${check.reason}`);
}

/**
 * Линия реестра: двусторонняя строгая сверка с реестром — пустая линия,
 * запись линии, снятая из реестра, и запись реестра без строки линии —
 * красный.
 */
function registryGrowthViolations(
  lineName: string,
  line: readonly string[],
  registry: Readonly<Record<string, string>>,
): string[] {
  if (line.length === 0) {
    return [`линия ${lineName} пуста — реестр не сокращается до нуля`];
  }
  const lineSet = new Set(line);
  return [
    ...line
      .filter((fn) => !(fn in registry))
      .map((fn) => `${fn}: строка линии ${lineName} снята из реестра`),
    ...Object.keys(registry)
      .filter((fn) => !lineSet.has(fn))
      .map((fn) => `${fn}: запись реестра ${lineName} без строки линии`),
  ];
}

/** Линия кейсов самопроверки: строгая сверка таблицы кейсов со снимком. */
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

/** Один фикстурный кейс: исходник, реестр и ожидаемый вердикт. */
interface SelfCheckCase {
  name: string;
  source: string;
  registry: Record<string, string>;
  violations: number;
}

const CLEAN_FIXTURE = [
  'function helperA(x: string): void {',
  '  boundary(x);',
  '}',
  'export function helperB(x: string): void {',
  '  helperA(x);',
  '}',
].join('\n');

const NO_CALL_FIXTURE = [
  'export function helperB(x: string): void {',
  '  return;',
  '}',
].join('\n');

const COMMENT_ONLY_FIXTURE = [
  'export function helperB(x: string): void {',
  '  // helperA(x);',
  '  return;',
  '}',
].join('\n');

const BLOCK_COMMENT_ONLY_FIXTURE = [
  'export function helperB(x: string): void {',
  '  /* helperA(x); */',
  '  return;',
  '}',
].join('\n');

const BROKEN_CHAIN_FIXTURE = [
  'function helperA(x: string): void {',
  '  return;',
  '}',
  'export function helperB(x: string): void {',
  '  helperA(x);',
  '}',
].join('\n');

const METHOD_CLEAN_FIXTURE = [
  'export class Copier {',
  '  copy(file: string): string {',
  '    boundary(file);',
  '    return file;',
  '  }',
  '}',
].join('\n');

const METHOD_NO_CALL_FIXTURE = [
  'export class Copier {',
  '  copy(file: string): string {',
  '    return file;',
  '  }',
  '}',
].join('\n');

const SELF_CHECK_CASES: readonly SelfCheckCase[] = [
  {
    name: 'чисто: каждый вызов на месте',
    source: CLEAN_FIXTURE,
    registry: { helperB: 'helperA', helperA: 'boundary' },
    violations: 0,
  },
  {
    name: 'красный: в теле нет обязательного вызова',
    source: NO_CALL_FIXTURE,
    registry: { helperB: 'helperA' },
    violations: 1,
  },
  {
    name: 'красный: вызов упомянут только в комментарии',
    source: COMMENT_ONLY_FIXTURE,
    registry: { helperB: 'helperA' },
    violations: 1,
  },
  {
    name: 'красный: вызов упомянут только в блочном комментарии',
    source: BLOCK_COMMENT_ONLY_FIXTURE,
    registry: { helperB: 'helperA' },
    violations: 1,
  },
  {
    name: 'красный: функции нет в исходнике',
    source: CLEAN_FIXTURE,
    registry: { ghost: 'boundary' },
    violations: 1,
  },
  {
    name: 'красный: цепочка помощников оборвана',
    source: BROKEN_CHAIN_FIXTURE,
    registry: { helperA: 'boundary' },
    violations: 1,
  },
  {
    name: 'чисто: метод класса вызывает помощник',
    source: METHOD_CLEAN_FIXTURE,
    registry: { 'Copier.copy': 'boundary' },
    violations: 0,
  },
  {
    name: 'красный: метод класса без обязательного вызова',
    source: METHOD_NO_CALL_FIXTURE,
    registry: { 'Copier.copy': 'boundary' },
    violations: 1,
  },
];

/** Чистая фикстура листового модуля границы. */
const LEAF_PATH_CLEAN_FIXTURE = [
  'export function resolveStoredAttachmentPathInside(dir: string, filePath: string): string | null {',
  '  if (!path.isAbsolute(filePath)) return null;',
  '  const realDir = realpathSync.native(dir);',
  '  const realFile = realpathSync.native(filePath);',
  '  return realPathWithinDir(realDir, realFile) ? realFile : null;',
  '}',
  'export function isPathParentInsideDir(dir: string, filePath: string): boolean {',
  '  return dir === filePath;',
  '}',
  'function realPathWithinDir(realDir: string, realTarget: string): boolean {',
  "  return process.platform === 'win32' ? realDir === realTarget : realDir === realTarget;",
  '}',
].join('\n');

/** Чистая фикстура сервиса: импорт и реэкспорт листового помощника. */
const LEAF_SERVICE_CLEAN_FIXTURE = [
  "import { isPathParentInsideDir, resolveStoredAttachmentPathInside } from './attachment-path.js';",
  'export { isPathParentInsideDir, resolveStoredAttachmentPathInside };',
  'export function resolveServerStoredAttachmentPath(ndb: string, filePath: string): string | null {',
  '  return resolveStoredAttachmentPathInside(ndb, filePath);',
  '}',
  'export function isServerStoredAttachmentPath(ndb: string, filePath: string): boolean {',
  '  return resolveServerStoredAttachmentPath(ndb, filePath) !== null;',
  '}',
  'export function configureAttachmentPaths(options: unknown = {}): void {',
  '  void options;',
  '}',
].join('\n');

/** Однократная замена в фикстуре; отсутствие фрагмента оставляет фикстуру чистой. */
function swap(source: string, from: string, to: string): string {
  return source.replace(from, to);
}

/** Кейс самопроверки формы листового помощника границы. */
interface LeafShapeCase {
  name: string;
  service: string;
  path: string;
  expected: 'red' | 'clean';
}

const LEAF_SHAPE_CASES: readonly LeafShapeCase[] = [
  {
    name: 'чисто: форма листового помощника и реэкспорта согласована',
    service: LEAF_SERVICE_CLEAN_FIXTURE,
    path: LEAF_PATH_CLEAN_FIXTURE,
    expected: 'clean',
  },
  {
    name: 'красный: листовой модуль не экспортирует resolveStoredAttachmentPathInside',
    service: LEAF_SERVICE_CLEAN_FIXTURE,
    path: swap(
      LEAF_PATH_CLEAN_FIXTURE,
      'export function resolveStoredAttachmentPathInside(',
      'function resolveStoredAttachmentPathInside(',
    ),
    expected: 'red',
  },
  {
    name: 'красный: листовой модуль не экспортирует isPathParentInsideDir',
    service: LEAF_SERVICE_CLEAN_FIXTURE,
    path: swap(
      LEAF_PATH_CLEAN_FIXTURE,
      'export function isPathParentInsideDir(',
      'function isPathParentInsideDir(',
    ),
    expected: 'red',
  },
  {
    name: 'красный: сервис не импортирует границу из листового модуля',
    service: swap(
      LEAF_SERVICE_CLEAN_FIXTURE,
      "import { isPathParentInsideDir, resolveStoredAttachmentPathInside } from './attachment-path.js';",
      "import { isPathParentInsideDir } from './attachment-path.js';",
    ),
    path: LEAF_PATH_CLEAN_FIXTURE,
    expected: 'red',
  },
  {
    name: 'красный: сервис не реэкспортирует границу',
    service: swap(
      LEAF_SERVICE_CLEAN_FIXTURE,
      'export { isPathParentInsideDir, resolveStoredAttachmentPathInside };',
      'export { isPathParentInsideDir };',
    ),
    path: LEAF_PATH_CLEAN_FIXTURE,
    expected: 'red',
  },
  {
    name: 'красный: сервис не экспортирует resolveServerStoredAttachmentPath',
    service: swap(
      LEAF_SERVICE_CLEAN_FIXTURE,
      'export function resolveServerStoredAttachmentPath(',
      'function resolveServerStoredAttachmentPath(',
    ),
    path: LEAF_PATH_CLEAN_FIXTURE,
    expected: 'red',
  },
  {
    name: 'красный: сервис не экспортирует isServerStoredAttachmentPath',
    service: swap(
      LEAF_SERVICE_CLEAN_FIXTURE,
      'export function isServerStoredAttachmentPath(',
      'function isServerStoredAttachmentPath(',
    ),
    path: LEAF_PATH_CLEAN_FIXTURE,
    expected: 'red',
  },
  {
    name: 'красный: сервис не экспортирует configureAttachmentPaths',
    service: swap(
      LEAF_SERVICE_CLEAN_FIXTURE,
      'export function configureAttachmentPaths(',
      'function configureAttachmentPaths(',
    ),
    path: LEAF_PATH_CLEAN_FIXTURE,
    expected: 'red',
  },
  {
    name: 'красный: тело resolveStoredAttachmentPathInside не найдено',
    service: LEAF_SERVICE_CLEAN_FIXTURE,
    path: swap(
      LEAF_PATH_CLEAN_FIXTURE,
      'export function resolveStoredAttachmentPathInside(',
      'export function otherName(',
    ),
    expected: 'red',
  },
  {
    name: 'красный: помощник не раскрывает реальные пути',
    service: LEAF_SERVICE_CLEAN_FIXTURE,
    path: LEAF_PATH_CLEAN_FIXTURE.replace(/realpathSync\.native/g, 'realpathSync'),
    expected: 'red',
  },
  {
    name: 'красный: относительный путь не отсечён',
    service: LEAF_SERVICE_CLEAN_FIXTURE,
    path: swap(LEAF_PATH_CLEAN_FIXTURE, 'path.isAbsolute(filePath)', 'true'),
    expected: 'red',
  },
  {
    name: 'красный: сравнение реальных путей не через realPathWithinDir',
    service: LEAF_SERVICE_CLEAN_FIXTURE,
    path: swap(
      LEAF_PATH_CLEAN_FIXTURE,
      'return realPathWithinDir(realDir, realFile) ? realFile : null;',
      'return realFile;',
    ),
    expected: 'red',
  },
  {
    name: 'красный: тело realPathWithinDir не найдено',
    service: LEAF_SERVICE_CLEAN_FIXTURE,
    path: swap(LEAF_PATH_CLEAN_FIXTURE, 'function realPathWithinDir(', 'function otherWithinDir('),
    expected: 'red',
  },
  {
    name: 'красный: на Windows регистр не учитывается',
    service: LEAF_SERVICE_CLEAN_FIXTURE,
    path: swap(
      LEAF_PATH_CLEAN_FIXTURE,
      "process.platform === 'win32'",
      'false',
    ),
    expected: 'red',
  },
];

const LEAF_SHAPE_BASELINE = [
  'чисто: форма листового помощника и реэкспорта согласована',
  'красный: листовой модуль не экспортирует resolveStoredAttachmentPathInside',
  'красный: листовой модуль не экспортирует isPathParentInsideDir',
  'красный: сервис не импортирует границу из листового модуля',
  'красный: сервис не реэкспортирует границу',
  'красный: сервис не экспортирует resolveServerStoredAttachmentPath',
  'красный: сервис не экспортирует isServerStoredAttachmentPath',
  'красный: сервис не экспортирует configureAttachmentPaths',
  'красный: тело resolveStoredAttachmentPathInside не найдено',
  'красный: помощник не раскрывает реальные пути',
  'красный: относительный путь не отсечён',
  'красный: сравнение реальных путей не через realPathWithinDir',
  'красный: тело realPathWithinDir не найдено',
  'красный: на Windows регистр не учитывается',
];

/** Кейс самопроверки файловых точек (pointBoundaryViolations). */
interface PointSelfCheckCase {
  name: string;
  points: Readonly<Record<string, BoundaryPoint>>;
  sources: Readonly<Record<string, string>>;
  expected: 'red' | 'clean';
}

const POINT_CLEAN_SOURCES = {
  'a.ts': ['export function f(x: string): void {', '  boundary(x);', '}'].join('\n'),
};

const POINT_SELF_CHECK_CASES: readonly PointSelfCheckCase[] = [
  {
    name: 'чисто: файловая точка вызывает помощника',
    points: { 'a.ts:f': { file: 'a.ts', function: 'f', required: 'boundary' } },
    sources: POINT_CLEAN_SOURCES,
    expected: 'clean',
  },
  {
    name: 'красный: в функции файловой точки нет вызова помощника',
    points: { 'a.ts:f': { file: 'a.ts', function: 'f', required: 'boundary' } },
    sources: { 'a.ts': 'export function f(x: string): void {\n  return;\n}' },
    expected: 'red',
  },
  {
    name: 'красный: файл файловой точки не читается',
    points: { 'a.ts:f': { file: 'a.ts', function: 'f', required: 'boundary' } },
    sources: {},
    expected: 'red',
  },
];

const POINT_SELF_CHECK_BASELINE = [
  'чисто: файловая точка вызывает помощника',
  'красный: в функции файловой точки нет вызова помощника',
  'красный: файл файловой точки не читается',
];

/** Кейс самопроверки помощников линий registryGrowthViolations/caseLineViolations. */
interface LineHelperCase {
  name: string;
  expected: 'red' | 'clean';
  evaluate: () => string[];
}

const LINE_HELPER_CASES: readonly LineHelperCase[] = [
  {
    name: 'линия реестра: пустая линия — красная',
    expected: 'red',
    evaluate: () => registryGrowthViolations('fixture', [], { a: 'b' }),
  },
  {
    name: 'линия реестра: строка линии снята из реестра — красная',
    expected: 'red',
    evaluate: () => registryGrowthViolations('fixture', ['ghost'], {}),
  },
  {
    name: 'линия реестра: запись реестра без строки линии — красная',
    expected: 'red',
    evaluate: () => registryGrowthViolations('fixture', ['a'], { a: 'a', b: 'b' }),
  },
  {
    name: 'линия реестра: согласована — чисто',
    expected: 'clean',
    evaluate: () => registryGrowthViolations('fixture', ['a'], { a: 'a' }),
  },
  {
    name: 'линия кейсов: пустая линия — красная',
    expected: 'red',
    evaluate: () => caseLineViolations('fixture', [], []),
  },
  {
    name: 'линия кейсов: строка линии без кейса — красная',
    expected: 'red',
    evaluate: () => caseLineViolations('fixture', ['a', 'missing'], [{ name: 'a' }]),
  },
  {
    name: 'линия кейсов: кейс без строки линии — красный',
    expected: 'red',
    evaluate: () => caseLineViolations('fixture', ['a'], [{ name: 'a' }, { name: 'b' }]),
  },
  {
    name: 'линия кейсов: согласована — чисто',
    expected: 'clean',
    evaluate: () => caseLineViolations('fixture', ['a'], [{ name: 'a' }]),
  },
];

const LINE_HELPER_BASELINE = [
  'линия реестра: пустая линия — красная',
  'линия реестра: строка линии снята из реестра — красная',
  'линия реестра: запись реестра без строки линии — красная',
  'линия реестра: согласована — чисто',
  'линия кейсов: пустая линия — красная',
  'линия кейсов: строка линии без кейса — красная',
  'линия кейсов: кейс без строки линии — красный',
  'линия кейсов: согласована — чисто',
];

/**
 * Проверки реальных линий включения: позитив каждой линии и оба негатива
 * (пустая линия и строка линии, снятая из реестра). Таблица — линия строгая.
 */
interface RegistryLineCase {
  name: string;
  lineName: string;
  line: readonly string[];
  registry: Readonly<Record<string, string>>;
  expected: 'red' | 'clean';
}

const REGISTRY_LINES: readonly {
  lineName: string;
  line: readonly string[];
  registry: Readonly<Record<string, string>>;
}[] = [
  { lineName: 'BOUNDARY_CALLERS', line: BOUNDARY_CALLERS_LINE, registry: BOUNDARY_CALLERS },
  {
    lineName: 'BOUNDARY_HELPER_CHAIN',
    line: BOUNDARY_HELPER_CHAIN_LINE,
    registry: BOUNDARY_HELPER_CHAIN,
  },
  {
    lineName: 'BOUNDARY_FILE_POINTS',
    line: BOUNDARY_FILE_POINTS_LINE,
    registry: pointRegistry(BOUNDARY_FILE_POINTS),
  },
  {
    lineName: 'BOUNDARY_DB_POINTS',
    line: BOUNDARY_DB_POINTS_LINE,
    registry: pointRegistry(BOUNDARY_DB_POINTS),
  },
  {
    lineName: 'BOUNDARY_ROOT_POINTS',
    line: BOUNDARY_ROOT_POINTS_LINE,
    registry: pointRegistry(BOUNDARY_ROOT_POINTS),
  },
];

const REGISTRY_LINE_CASES: readonly RegistryLineCase[] = [
  ...REGISTRY_LINES.map(
    (entry): RegistryLineCase => ({
      name: `позитив: линия ${entry.lineName} согласована с реестром`,
      lineName: entry.lineName,
      line: entry.line,
      registry: entry.registry,
      expected: 'clean',
    }),
  ),
  ...REGISTRY_LINES.map(
    (entry): RegistryLineCase => ({
      name: `негатив: линия ${entry.lineName} пуста`,
      lineName: entry.lineName,
      line: [],
      registry: entry.registry,
      expected: 'red',
    }),
  ),
  ...REGISTRY_LINES.map(
    (entry): RegistryLineCase => ({
      name: `негатив: строка ghost снята из реестра ${entry.lineName}`,
      lineName: entry.lineName,
      line: ['ghost'],
      registry: {},
      expected: 'red',
    }),
  ),
  ...REGISTRY_LINES.map(
    (entry): RegistryLineCase => ({
      name: `негатив: запись ghost без строки линии ${entry.lineName}`,
      lineName: entry.lineName,
      line: entry.line,
      registry: { ...entry.registry, ghost: 'ghost' },
      expected: 'red',
    }),
  ),
];

const REGISTRY_LINE_BASELINE = [
  'позитив: линия BOUNDARY_CALLERS согласована с реестром',
  'позитив: линия BOUNDARY_HELPER_CHAIN согласована с реестром',
  'позитив: линия BOUNDARY_FILE_POINTS согласована с реестром',
  'позитив: линия BOUNDARY_DB_POINTS согласована с реестром',
  'позитив: линия BOUNDARY_ROOT_POINTS согласована с реестром',
  'негатив: линия BOUNDARY_CALLERS пуста',
  'негатив: линия BOUNDARY_HELPER_CHAIN пуста',
  'негатив: линия BOUNDARY_FILE_POINTS пуста',
  'негатив: линия BOUNDARY_DB_POINTS пуста',
  'негатив: линия BOUNDARY_ROOT_POINTS пуста',
  'негатив: строка ghost снята из реестра BOUNDARY_CALLERS',
  'негатив: строка ghost снята из реестра BOUNDARY_HELPER_CHAIN',
  'негатив: строка ghost снята из реестра BOUNDARY_FILE_POINTS',
  'негатив: строка ghost снята из реестра BOUNDARY_DB_POINTS',
  'негатив: строка ghost снята из реестра BOUNDARY_ROOT_POINTS',
  'негатив: запись ghost без строки линии BOUNDARY_CALLERS',
  'негатив: запись ghost без строки линии BOUNDARY_HELPER_CHAIN',
  'негатив: запись ghost без строки линии BOUNDARY_FILE_POINTS',
  'негатив: запись ghost без строки линии BOUNDARY_DB_POINTS',
  'негатив: запись ghost без строки линии BOUNDARY_ROOT_POINTS',
];

/** Кейс самопроверки позитивов-мета. */
interface PositiveSelfCheckCase {
  name: string;
  source: string;
  expected: 'red' | 'clean';
}

const POSITIVE_FIXTURE_CHECK: PositiveCheck = {
  name: 'fixture',
  pattern: /needle/,
  reason: 'шаблон не найден',
};

const POSITIVE_SELF_CHECK_CASES: readonly PositiveSelfCheckCase[] = [
  { name: 'позитив-мета: шаблон найден — чисто', source: 'needle', expected: 'clean' },
  { name: 'позитив-мета: шаблон не найден — красный', source: 'other', expected: 'red' },
];

const POSITIVE_SELF_CHECK_BASELINE = [
  'позитив-мета: шаблон найден — чисто',
  'позитив-мета: шаблон не найден — красный',
];

/**
 * Позитивы-мета сторожа: их исполнение в самом файле ловится шаблоном по
 * тексту `SELF_FILE`. Снятие нового `it`/вызова/проверки краснит прогон.
 */
const GUARD_POSITIVE_CHECKS: readonly PositiveCheck[] = [
  {
    name: 'файловые функции: позитив исполняется',
    pattern: /missingBoundaryCalls\(\s*serviceSource\(\),\s*BOUNDARY_CALLERS\s*\)/,
    reason: 'позитив BOUNDARY_CALLERS не исполняется',
  },
  {
    name: 'цепочка помощников: позитив исполняется',
    pattern: /missingBoundaryCalls\(\s*serviceSource\(\),\s*BOUNDARY_HELPER_CHAIN\s*\)/,
    reason: 'позитив BOUNDARY_HELPER_CHAIN не исполняется',
  },
  {
    name: 'файловые точки экспорта: позитив исполняется',
    pattern: /pointBoundaryViolations\(\s*BOUNDARY_FILE_POINTS,\s*readServerSource\s*\)/,
    reason: 'позитив BOUNDARY_FILE_POINTS не исполняется',
  },
  {
    name: 'миграционный хеш: it на месте',
    pattern: /it\('миграционный хеш файла вложения вызывает помощник границы'/,
    reason: 'it миграционного хеша снят',
  },
  {
    name: 'миграционный хеш: позитив исполняется',
    pattern: /pointBoundaryViolations\(\s*BOUNDARY_DB_POINTS,\s*readServerSource\s*\)/,
    reason: 'позитив BOUNDARY_DB_POINTS не исполняется',
  },
  {
    name: 'каталог границы внутри dataDir: it на месте',
    pattern: /it\('каталоги границ лежат внутри реального dataDir'/,
    reason: 'it проверки каталога границы внутри dataDir снят',
  },
  {
    name: 'каталог границы внутри dataDir: позитив исполняется',
    pattern: /pointBoundaryViolations\(\s*BOUNDARY_ROOT_POINTS,\s*readServerSource\s*\)/,
    reason: 'позитив BOUNDARY_ROOT_POINTS не исполняется',
  },
  {
    name: 'форма листового модуля: позитив исполняется',
    pattern: /leafBoundaryShapeViolations\(\s*realService,\s*realPath\s*\)/,
    reason: 'позитив реальных файлов листового модуля не исполняется',
  },
  {
    name: 'линии реестров: таблица исполняется',
    pattern: /for \(const testCase of REGISTRY_LINE_CASES\)/,
    reason: 'таблица REGISTRY_LINE_CASES не исполняется',
  },
  {
    name: 'помощники линий: таблица исполняется',
    pattern: /for \(const testCase of LINE_HELPER_CASES\)/,
    reason: 'таблица LINE_HELPER_CASES не исполняется',
  },
  {
    name: 'фикстуры missingBoundaryCalls исполняются',
    pattern: /for \(const testCase of SELF_CHECK_CASES\)/,
    reason: 'таблица SELF_CHECK_CASES не исполняется',
  },
  {
    name: 'фикстуры pointBoundaryViolations исполняются',
    pattern: /for \(const testCase of POINT_SELF_CHECK_CASES\)/,
    reason: 'таблица POINT_SELF_CHECK_CASES не исполняется',
  },
  {
    name: 'фикстуры листового модуля исполняются',
    pattern: /for \(const testCase of LEAF_SHAPE_CASES\)/,
    reason: 'таблица LEAF_SHAPE_CASES не исполняется',
  },
  {
    name: 'фикстуры позитивов исполняются',
    pattern: /for \(const testCase of POSITIVE_SELF_CHECK_CASES\)/,
    reason: 'таблица POSITIVE_SELF_CHECK_CASES не исполняется',
  },
  {
    name: 'проводка настройки: позитив исполняется',
    pattern: /attachmentPathWiringViolations\(\s*fs\.readFileSync\(INDEX_SRC_PATH,\s*'utf8'\)\s*\)/,
    reason: 'позитив реального index.ts не исполняется',
  },
  {
    name: 'самопроверка проводки исполняется',
    pattern: /for \(const testCase of WIRING_SELF_CHECK_CASES\)/,
    reason: 'таблица WIRING_SELF_CHECK_CASES не исполняется',
  },
  {
    name: 'позитивы сторожа: исполняются',
    pattern: /positiveCheckViolations\(\s*GUARD_POSITIVE_CHECKS,\s*fs\.readFileSync\(SELF_FILE,\s*'utf8'\)\s*\)/,
    reason: 'позитивы-мета не проверяются по собственному файлу',
  },
  {
    name: 'позитивы сторожа: it удерживается',
    pattern:
      /it\('позитивы сторожа: проверки реально исполняются в файле',\s*\(\)\s*=>\s*\{\s*assert\.deepEqual\(\s*caseLineViolations\(\s*'GUARD_POSITIVE_BASELINE',\s*GUARD_POSITIVE_BASELINE,\s*GUARD_POSITIVE_CHECKS,\s*\),\s*\[\],\s*'линия позитивов сторожа разошлась с таблицей',\s*\);\s*assert\.deepEqual\(\s*positiveCheckViolations\(\s*GUARD_POSITIVE_CHECKS,\s*fs\.readFileSync\(SELF_FILE,\s*'utf8'\)\s*\),\s*\[\],\s*'позитив сторожа не исполняется в его файле',\s*\);\s*\}\);/,
    reason: 'it проверки позитивов-мета снят или его вызовы изменены',
  },
  {
    name: 'позитивы сторожа: якорь в первом it на месте',
    pattern:
      /assert\.deepEqual\(\s*caseLineViolations\(\s*'GUARD_POSITIVE_BASELINE',\s*GUARD_POSITIVE_BASELINE,\s*GUARD_POSITIVE_CHECKS,\s*\),\s*\[\],\s*'якорь: линия позитивов сторожа разошлась с таблицей',\s*\);\s*assert\.deepEqual\(\s*positiveCheckViolations\(\s*GUARD_POSITIVE_CHECKS,\s*fs\.readFileSync\(SELF_FILE,\s*'utf8'\)\s*\),\s*\[\],\s*'якорь: позитив сторожа не исполняется в его файле',\s*\);/,
    reason: 'якорная сверка позитивов-мета в первом it снята или изменена',
  },
];

const GUARD_POSITIVE_BASELINE = [
  'файловые функции: позитив исполняется',
  'цепочка помощников: позитив исполняется',
  'файловые точки экспорта: позитив исполняется',
  'миграционный хеш: it на месте',
  'миграционный хеш: позитив исполняется',
  'каталог границы внутри dataDir: it на месте',
  'каталог границы внутри dataDir: позитив исполняется',
  'форма листового модуля: позитив исполняется',
  'линии реестров: таблица исполняется',
  'помощники линий: таблица исполняется',
  'фикстуры missingBoundaryCalls исполняются',
  'фикстуры pointBoundaryViolations исполняются',
  'фикстуры листового модуля исполняются',
  'фикстуры позитивов исполняются',
  'проводка настройки: позитив исполняется',
  'самопроверка проводки исполняется',
  'позитивы сторожа: исполняются',
  'позитивы сторожа: it удерживается',
  'позитивы сторожа: якорь в первом it на месте',
];

function serviceSource(): string {
  return fs.readFileSync(SERVICE_SRC_PATH, 'utf8');
}

function pathSource(): string {
  return fs.readFileSync(PATH_SRC_PATH, 'utf8');
}

function readServerSource(rel: string): string {
  return fs.readFileSync(path.join(SERVER_SRC, rel), 'utf8');
}

/**
 * Снимок таблицы самопроверки проводки настройки. Строгая, как и
 * {@link SELF_CHECK_BASELINE}.
 */
const WIRING_SELF_CHECK_BASELINE = [
  'чисто: значение конфига передано в домен',
  'красный: вызова configureAttachmentPaths нет',
  'красный: в домен передано не значение конфига',
];

/** Фикстурный кейс проводки настройки: исходник и ожидаемое число нарушений. */
interface WiringSelfCheckCase {
  name: string;
  source: string;
  violations: number;
}

const WIRING_CLEAN_FIXTURE = [
  'export async function startServer(env) {',
  '  const config = loadConfig(env);',
  '  configureAttachmentPaths({ allowExternalPaths: config.allowExternalAttachmentPaths });',
  '}',
].join('\n');

const WIRING_NO_CALL_FIXTURE = [
  'export async function startServer(env) {',
  '  const config = loadConfig(env);',
  '}',
].join('\n');

const WIRING_LITERAL_FIXTURE = [
  'export async function startServer(env) {',
  '  configureAttachmentPaths({ allowExternalPaths: true });',
  '}',
].join('\n');

const WIRING_SELF_CHECK_CASES: readonly WiringSelfCheckCase[] = [
  {
    name: 'чисто: значение конфига передано в домен',
    source: WIRING_CLEAN_FIXTURE,
    violations: 0,
  },
  {
    name: 'красный: вызова configureAttachmentPaths нет',
    source: WIRING_NO_CALL_FIXTURE,
    violations: 1,
  },
  {
    name: 'красный: в домен передано не значение конфига',
    source: WIRING_LITERAL_FIXTURE,
    violations: 1,
  },
];

/**
 * Проводка настройки: `index.ts` обязан вызвать `configureAttachmentPaths` со
 * значением `config.allowExternalAttachmentPaths`. Хардкод (в том числе
 * `false`) — красный: значение из конфига до домена не доходит.
 */
function attachmentPathWiringViolations(source: string): string[] {
  const code = stripComments(source);
  const marker = 'configureAttachmentPaths(';
  const at = code.indexOf(marker);
  if (at === -1) {
    return ['configureAttachmentPaths: вызов настройки не найден в index.ts'];
  }
  const args = code.slice(at + marker.length, at + marker.length + 240);
  if (!/allowExternalPaths\s*:\s*config\.allowExternalAttachmentPaths/.test(args)) {
    return [
      'configureAttachmentPaths: значение config.allowExternalAttachmentPaths не передано в домен',
    ];
  }
  return [];
}

function indexSource(): string {
  return fs.readFileSync(INDEX_SRC_PATH, 'utf8');
}

describe('guard: граница серверного хранения файлов вложений (079163d8)', () => {
  it('файловые функции, хеш, поток, удаление и копирование вызывают помощник границы', () => {
    assert.deepEqual(
      caseLineViolations(
        'GUARD_POSITIVE_BASELINE',
        GUARD_POSITIVE_BASELINE,
        GUARD_POSITIVE_CHECKS,
      ),
      [],
      'якорь: линия позитивов сторожа разошлась с таблицей',
    );
    assert.deepEqual(
      positiveCheckViolations(GUARD_POSITIVE_CHECKS, fs.readFileSync(SELF_FILE, 'utf8')),
      [],
      'якорь: позитив сторожа не исполняется в его файле',
    );
    const direct = fs.readFileSync(SERVICE_SRC_PATH, 'utf8');
    assert.equal(serviceSource(), direct, 'serviceSource обязан читать реальный сервис');
    assert.deepEqual(
      missingBoundaryCalls(serviceSource(), BOUNDARY_CALLERS),
      [],
      'функция трогает файл вложения в обход помощника границы',
    );
    assert.deepEqual(
      missingBoundaryCalls(direct, BOUNDARY_CALLERS),
      [],
      'реальный attachment-service.ts трогает файл в обход помощника границы',
    );
  });

  it('помощники ведут к единственной реализации правила', () => {
    assert.deepEqual(missingBoundaryCalls(serviceSource(), BOUNDARY_HELPER_CHAIN), []);
    assert.deepEqual(
      missingBoundaryCalls(fs.readFileSync(SERVICE_SRC_PATH, 'utf8'), BOUNDARY_HELPER_CHAIN),
      [],
      'цепочка помощников в реальном attachment-service.ts оборвана',
    );
  });

  it('файловые точки экспорта вызывают помощник границы', () => {
    assert.deepEqual(pointBoundaryViolations(BOUNDARY_FILE_POINTS, readServerSource), []);
    const direct = (rel: string): string =>
      fs.readFileSync(path.join(SERVER_SRC, rel), 'utf8');
    assert.equal(
      readServerSource('domain/export-service.ts'),
      direct('domain/export-service.ts'),
      'readServerSource обязан читать реальный файл',
    );
    assert.deepEqual(
      pointBoundaryViolations(BOUNDARY_FILE_POINTS, direct),
      [],
      'реальные файлы экспорта читают файл в обход границы каталога',
    );
  });

  it('миграционный хеш файла вложения вызывает помощник границы', () => {
    assert.deepEqual(
      pointBoundaryViolations(BOUNDARY_DB_POINTS, readServerSource),
      [],
      'миграционный хеш читает файл в обход границы каталога',
    );
    assert.equal(
      readServerSource('db/network-db.ts'),
      fs.readFileSync(path.join(SERVER_SRC, 'db', 'network-db.ts'), 'utf8'),
      'readServerSource обязан читать реальный network-db.ts',
    );
  });

  it('каталоги границ лежат внутри реального dataDir', () => {
    assert.deepEqual(
      pointBoundaryViolations(BOUNDARY_ROOT_POINTS, readServerSource),
      [],
      'функция берёт каталог границы за корень без проверки внутри dataDir',
    );
    const direct = (rel: string): string =>
      fs.readFileSync(path.join(SERVER_SRC, rel), 'utf8');
    assert.deepEqual(
      pointBoundaryViolations(BOUNDARY_ROOT_POINTS, direct),
      [],
      'реальные файлы берут каталог границы за корень без проверки внутри dataDir',
    );
  });

  it('помощник границы экспортируется и сравнивает реальные пути (форма листового модуля)', () => {
    const failures: string[] = [];
    for (const testCase of LEAF_SHAPE_CASES) {
      const found = leafBoundaryShapeViolations(testCase.service, testCase.path);
      const red = found.length > 0;
      if (red !== (testCase.expected === 'red')) {
        failures.push(
          `${testCase.name}: ожидалось «${testCase.expected}», получено ${JSON.stringify(found)}`,
        );
      }
    }
    assert.deepEqual(
      failures,
      [],
      `самопроверка формы листового помощника разошлась с логикой:\n${failures.join('\n')}`,
    );
    assert.deepEqual(
      caseLineViolations('LEAF_SHAPE_BASELINE', LEAF_SHAPE_BASELINE, LEAF_SHAPE_CASES),
      [],
      'линия кейсов формы листового помощника разошлась с таблицей',
    );
    const direct = (rel: string): string =>
      fs.readFileSync(path.join(SERVER_SRC, rel), 'utf8');
    const realService = direct('domain/attachment-service.ts');
    const realPath = direct('domain/attachment-path.ts');
    assert.equal(serviceSource(), realService, 'serviceSource обязан читать реальный сервис');
    assert.equal(pathSource(), realPath, 'pathSource обязан читать реальный листовой модуль');
    assert.deepEqual(
      leafBoundaryShapeViolations(realService, realPath),
      [],
      'реальные файлы нарушают форму листового помощника границы',
    );
  });

  it('линии реестров: позитивы и негативы (таблица)', () => {
    const failures: string[] = [];
    for (const testCase of REGISTRY_LINE_CASES) {
      const found = registryGrowthViolations(
        testCase.lineName,
        testCase.line,
        testCase.registry,
      );
      const red = found.length > 0;
      if (red !== (testCase.expected === 'red')) {
        failures.push(
          `${testCase.name}: ожидалось «${testCase.expected}», получено ${JSON.stringify(found)}`,
        );
      }
    }
    assert.deepEqual(
      failures,
      [],
      `таблица линий реестров разошлась с логикой:\n${failures.join('\n')}`,
    );
    assert.deepEqual(
      caseLineViolations('REGISTRY_LINE_BASELINE', REGISTRY_LINE_BASELINE, REGISTRY_LINE_CASES),
      [],
      'линия таблицы линий реестров разошлась с таблицей',
    );
  });

  it('настройка из конфига доходит до домена (index.ts)', () => {
    assert.equal(
      indexSource(),
      fs.readFileSync(INDEX_SRC_PATH, 'utf8'),
      'indexSource обязан читать реальный index.ts',
    );
    assert.deepEqual(
      attachmentPathWiringViolations(fs.readFileSync(INDEX_SRC_PATH, 'utf8')),
      [],
      'index.ts не передаёт ETN_ALLOW_EXTERNAL_ATTACHMENT_PATHS в домен',
    );
  });

  it('самопроверка: проводка настройки краснит и чистит', () => {
    for (const testCase of WIRING_SELF_CHECK_CASES) {
      const found = attachmentPathWiringViolations(testCase.source);
      assert.equal(
        found.length,
        testCase.violations,
        `${testCase.name}: ожидалось нарушений ${testCase.violations}, получено ${JSON.stringify(found)}`,
      );
    }
    assert.deepEqual(
      caseLineViolations(
        'WIRING_SELF_CHECK_BASELINE',
        WIRING_SELF_CHECK_BASELINE,
        WIRING_SELF_CHECK_CASES,
      ),
      [],
    );
    assert.deepEqual(
      caseLineViolations('WIRING_SELF_CHECK_BASELINE', [], WIRING_SELF_CHECK_CASES).length > 0,
      true,
    );
    assert.deepEqual(
      caseLineViolations('WIRING_SELF_CHECK_BASELINE', WIRING_SELF_CHECK_BASELINE, [
        ...WIRING_SELF_CHECK_CASES,
        { name: 'лишний кейс' },
      ]),
      ['лишний кейс: кейса нет в линии WIRING_SELF_CHECK_BASELINE'],
    );
    assert.deepEqual(
      caseLineViolations('WIRING_SELF_CHECK_BASELINE', ['лишний кейс'], WIRING_SELF_CHECK_CASES).length >
        0,
      true,
      'строка линии без кейса обязана краснить',
    );
  });

  it('самопроверка: фикстурные кейсы краснят и чистят', () => {
    for (const testCase of SELF_CHECK_CASES) {
      const found = missingBoundaryCalls(testCase.source, testCase.registry);
      assert.equal(
        found.length,
        testCase.violations,
        `${testCase.name}: ожидалось нарушений ${testCase.violations}, получено ${JSON.stringify(found)}`,
      );
    }
    assert.deepEqual(
      caseLineViolations('SELF_CHECK_BASELINE', SELF_CHECK_BASELINE, SELF_CHECK_CASES),
      [],
    );
  });

  it('самопроверка: помощники линий держат пустоту и обе стороны сверки', () => {
    const failures: string[] = [];
    for (const testCase of LINE_HELPER_CASES) {
      const found = testCase.evaluate();
      const red = found.length > 0;
      if (red !== (testCase.expected === 'red')) {
        failures.push(
          `${testCase.name}: ожидалось «${testCase.expected}», получено ${JSON.stringify(found)}`,
        );
      }
    }
    assert.deepEqual(
      failures,
      [],
      `самопроверка помощников линий разошлась с логикой:\n${failures.join('\n')}`,
    );
    assert.deepEqual(
      caseLineViolations('LINE_HELPER_BASELINE', LINE_HELPER_BASELINE, LINE_HELPER_CASES),
      [],
      'линия кейсов помощников линий разошлась с таблицей',
    );
  });

  it('самопроверка: точки и позитивы-мета держат красный и чистый', () => {
    const failures: string[] = [];
    for (const testCase of POINT_SELF_CHECK_CASES) {
      const found = pointBoundaryViolations(testCase.points, (rel) => {
        const source = testCase.sources[rel];
        if (source === undefined) throw new Error(`нет фикстуры для ${rel}`);
        return source;
      });
      const red = found.length > 0;
      if (red !== (testCase.expected === 'red')) {
        failures.push(
          `${testCase.name}: ожидалось «${testCase.expected}», получено ${JSON.stringify(found)}`,
        );
      }
    }
    assert.deepEqual(
      caseLineViolations(
        'POINT_SELF_CHECK_BASELINE',
        POINT_SELF_CHECK_BASELINE,
        POINT_SELF_CHECK_CASES,
      ),
      [],
      'линия кейсов файловых точек разошлась с таблицей',
    );
    for (const testCase of POSITIVE_SELF_CHECK_CASES) {
      const found = positiveCheckViolations([POSITIVE_FIXTURE_CHECK], testCase.source);
      const red = found.length > 0;
      if (red !== (testCase.expected === 'red')) {
        failures.push(
          `${testCase.name}: ожидалось «${testCase.expected}», получено ${JSON.stringify(found)}`,
        );
      }
    }
    assert.deepEqual(
      caseLineViolations(
        'POSITIVE_SELF_CHECK_BASELINE',
        POSITIVE_SELF_CHECK_BASELINE,
        POSITIVE_SELF_CHECK_CASES,
      ),
      [],
      'линия кейсов позитивов-мета разошлась с таблицей',
    );
    assert.deepEqual(
      failures,
      [],
      `самопроверка точек и позитивов-мета разошлась с логикой:\n${failures.join('\n')}`,
    );
  });

  it('позитивы сторожа: проверки реально исполняются в файле', () => {
    assert.deepEqual(
      caseLineViolations(
        'GUARD_POSITIVE_BASELINE',
        GUARD_POSITIVE_BASELINE,
        GUARD_POSITIVE_CHECKS,
      ),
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
 * Якорь самопроверки: полный текст каждого верхнеуровневого `it(...)` этого
 * файла удержан по хешу, а весь остальной код, фикстуры и чтения источников —
 * хешем скелета (файл без блока якорей, комментариев и `it`). Снятие `it`,
 * изменение ассерта, no-op помощника или подмена чтения/источника — красный;
 * пара взаимных якорных `it` ловит снятие каждого из них и подмену собственного
 * чтения; границы самопроверки — точный список 1–4 в шапке файла, пересчёт —
 * `npm run guard:anchors -- <пакет>`; свежесть якорей стережёт
 * `guard-anchors-fresh.test.ts`.
 */
const SELF_SOURCE_SKELETON_HASH = '69dae4146ff1926f';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'файловые функции, хеш, поток, удаление и копирование вызывают помощник границы', hash: 'd794ac5ef695af06' },
  { name: 'помощники ведут к единственной реализации правила', hash: 'c02476db49234e22' },
  { name: 'файловые точки экспорта вызывают помощник границы', hash: '42276a0558e6743e' },
  { name: 'миграционный хеш файла вложения вызывает помощник границы', hash: 'afb5c310560398f3' },
  { name: 'каталоги границ лежат внутри реального dataDir', hash: 'ba99967155cc6476' },
  { name: 'помощник границы экспортируется и сравнивает реальные пути (форма листового модуля)', hash: 'bf8895061ed6c0cb' },
  { name: 'линии реестров: позитивы и негативы (таблица)', hash: '7e00bd98230272fa' },
  { name: 'настройка из конфига доходит до домена (index.ts)', hash: 'da130d172b0bbf07' },
  { name: 'самопроверка: проводка настройки краснит и чистит', hash: 'a7980f950558820d' },
  { name: 'самопроверка: фикстурные кейсы краснят и чистят', hash: 'bbd34996c3a096cc' },
  { name: 'самопроверка: помощники линий держат пустоту и обе стороны сверки', hash: '1b413f78019a549b' },
  { name: 'самопроверка: точки и позитивы-мета держат красный и чистый', hash: 'b5a839504e69a3ec' },
  { name: 'позитивы сторожа: проверки реально исполняются в файле', hash: 'b607b41265c8fc51' },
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
