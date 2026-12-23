/**
 * Сторож: пользовательские тексты локалей не ссылаются на проектную
 * документацию и иные артефакты проектирования и программирования
 * (правило заказчика 12.12.2026; ошибка 7b37c14b).
 *
 * Правило дословно: «В текстах для пользователей не должно быть никаких
 * указаний на проектную документацию или иные артефакты проектирования
 * и программирования!» Нарушение-образец — «витриной `etn.instructions`
 * (ADR 717f04df)» в описании настройки «Тип инструкций агентам».
 *
 * Сторож обходит ЗНАЧЕНИЯ каталогов всех локалей из `lib/locales/*.ts`
 * (реестр `LOCALES` сверяется с каталогом по данным: новый файл без записи
 * и запись без файла краснят тест). Проверяются обычные ключи и формы
 * плюрализации: имя экспорта форм выводится по соглашению `<код>Plurals`
 * (как в `guard-i18n-parity`), отсутствие экспорта — красный тест, участие
 * форм в сканировании проверяется на данных всех локалей. Имя экспорта не
 * хранится в реестре: поле-переключатель (`null`) молча выключало бы формы
 * из проверки (круг 2 верификации 7b37c14b). Значения читаются из
 * загруженных модулей, поэтому JSDoc-комментарии над ключами (документация
 * исходника, пользователю не показывается) в проверку не попадают по
 * определению.
 *
 * Ловятся четыре формы утечки:
 * 1. `artifact-reference` — маркер артефакта и hex-идентификатор (8 и более
 *    hex-цифр: 8-значный префикс id, 16-hex, 40-hex git sha) в одном
 *    значении: «ADR 717f04df», «задача 968b24e4», «task 968b24e4»,
 *    «任务 968b24e4». Разделитель между маркером и hex не нужен: границы
 *    hex-последовательности — соседние hex-цифры, а не `\b`, поэтому
 *    склейка «ADR717f04df» ловится как маркер с hex, а «task968b24e4» — как
 *    голый hex-идентификатор (латинский `\b`-маркер к склеенной форме не
 *    применяется, но значение всё равно красное; круг 5 верификации
 *    7b37c14b). Маркеры — на языках всех каталогов (кириллица,
 *    латиница с границами слова, иероглифы), чтобы перевод не обходил
 *    правило; на каждую альтернативу маркера есть позитив ниже.
 * 2. `hex-identifier` — голый hex-идентификатор без маркера:
 *    идентификатор проектного артефакта сам по себе — не пользовательский
 *    текст. Легитимных hex ≥8 в значениях каталогов нет (разведка
 *    12.12.2026); появление такого значения — повод осознанно решить, что
 *    это, а не молча ослабить правило.
 * 3. `doc-link` — ссылка на проектную документацию: `ui-spec`, `AGENTS.md`,
 *    `docs/` (прямой и обратный слеш). Голое слово «docs» без слеша —
 *    не ссылка и нарушением не считается.
 * 4. `code-path` — путь к исходникам репозитория (`client/src/...`,
 *    `server/src/...`), имя файла кода (`zh.ts`, `gen-hotkeys-doc.mjs`) или
 *    голый каталог репозитория (`client/`, `server/`, `shared/`, `markdown/`,
 *    `tools/`, `installer/`) — доработка 5cbc26e0 по блокеру верификатора
 *    (`install.md:74`). Решение заказчика 12.12.2026: «Пути к коду
 *    в пользовательских руководствах чистить». Команды запуска установленной
 *    поставки (`node dist/cli.js`, `node server/dist/index.js`) — не
 *    исходники: сегмент `dist` и имя файла после `dist/` под правило не
 *    попадают, негативы «operational-command» и
 *    «operational-command-server-dist» держат исключение явным.
 *
 * Сами детекторы (`ARTIFACT_MARKER`, `HEX_ID`, `DOC_LINK`, `CODE_PATH`,
 * `CODE_FILE`, `findProjectArtifactViolations`) — общий модуль
 * `project-artifacts.ts`: их же использует сторож вывода страницы «Горячие
 * клавиши» (`guard-hotkeys-doc-no-project-artifacts.test.ts`), чтобы правило
 * «маркер+hex» жило в одном месте. Альтернативы маркера удержаны позитивами
 * ниже — по одному на каждую словоформу.
 *
 * Обычные слова «ошибка», «задачи», «task» сами по себе нарушением НЕ
 * считаются: это доменные термины ETN и штатные подписи интерфейса; запрет
 * касается указаний на артефакты проектирования, поэтому работает в связке
 * с идентификатором или ссылкой.
 *
 * **Самопроверка.** Логика — чистые функции `findProjectArtifactViolations`
 * (общий модуль `project-artifacts.ts`),
 * `caseLineViolations`, `registryViolations`, `pluralValues`,
 * `pluralScanViolations`; фикстуры «должно краснить» и «должно быть чисто» —
 * таблицами. Каждая проверочная ветка удержана фикстурой, которая краснеет
 * именно на ней, а не на второй стороне сверки, либо — для формата ключа
 * плюральной формы — data-тестом: пустые линии — «пустая линия без кейсов»
 * и «пустой реестр без файлов»; обе стороны сверки линий и реестра; дубль
 * реестра; предикат плюральной формы — «каталог без формы»; проверки формы
 * данных `pluralValues` — кейсы невалидного входа; ключ формы
 * `ключ[категория]` — data-тест «формы плюрализации каждой локали
 * участвуют в сканировании» (без `[категория]` формы выпадают из условия
 * `PLURAL_KEY` и тест краснеет). Линии включения (позитивы, негативы,
 * реестр локалей) держатся двумя сторонами:
 * каждая строка линии обязана иметь кейс, каждый кейс — строку линии;
 * пустая линия — красный тест. Сами таблицы фикстур удержаны линией
 * `FIXTURE_LINE_BASELINE`. Снятие правила, позитива, негатива, записи
 * реестра, строки любой таблицы фикстур, отключение или ослабление любой
 * проверочной ветки краснит прогон. Одновременное удаление строки линии и
 * строки данных краснит якорь скелета и тексты `it`.
 *
 * Сторож входит в обычный прогон `npm -w @etn/client test`.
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
import { fileURLToPath, pathToFileURL } from 'node:url';

import { findProjectArtifactViolations } from './project-artifacts.js';
import {
  selfSourceAnchorHash,
  selfSourceAnchorsViolations,
  selfSourceSkeletonHash,
  selfSourceSkeletonViolations,
} from './guard-helpers.js';

const CLIENT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOCALES_DIR = path.join(CLIENT_ROOT, 'src', 'renderer', 'lib', 'locales');

/** Одно нарушение в значении локали. */
interface Violation {
  /** Код языка (имя файла каталога без `.ts`). */
  locale: string;
  /** Ключ каталога, для формы плюрализации — `ключ[категория]`. */
  key: string;
  /** Имя правила. */
  rule: string;
  /** Само значение. */
  value: string;
}

/**
 * Позитив самопроверки: значение, которое обязано пойматься, ожидаемые
 * правила и имя строки в линии `POSITIVE_BASELINE`.
 */
type PositiveCase = readonly [value: string, rules: readonly string[], name: string];

/**
 * Позитивы — по одному на каждую альтернативу `ARTIFACT_MARKER`, каждое
 * правило и каждую длину hex: снятие любой альтернативы или правила
 * оставляет соответствующий кейс недойденным, и прогон краснеет.
 */
const POSITIVE_CASES: readonly PositiveCase[] = [
  ['витриной `etn.instructions` (ADR 717f04df)', ['artifact-reference'], 'adr-settings'],
  ['ADR717f04df', ['artifact-reference'], 'adr-glued-hex'],
  ['Создана задача 968b24e4', ['artifact-reference'], 'task-ru'],
  ['ошибка 9bdf8ce3 закрыта', ['artifact-reference'], 'error-ru'],
  ['спека 717f04df', ['artifact-reference'], 'spec-ru'],
  ['требование 0e5ff1c6', ['artifact-reference'], 'requirement-ru'],
  ['тех.проект 3690fc8f', ['artifact-reference'], 'tech-project-ru'],
  ['коммит abcdef12', ['artifact-reference'], 'commit-ru'],
  ['ревизия 1234abcd', ['artifact-reference'], 'revision-ru'],
  ['task 968b24e4', ['artifact-reference'], 'task-en'],
  ['task968b24e4', ['hex-identifier'], 'task-glued-hex'],
  ['See issue 9bdf8ce3', ['artifact-reference'], 'issue-en'],
  ['spec 0e5ff1c6', ['artifact-reference'], 'spec-en'],
  ['specification 0e5ff1c6', ['artifact-reference'], 'specification-en'],
  ['requirement 0e5ff1c6', ['artifact-reference'], 'requirement-en'],
  ['commit abcdef12', ['artifact-reference'], 'commit-en'],
  ['revision 1234abcd', ['artifact-reference'], 'revision-en'],
  ['任务 968b24e4', ['artifact-reference'], 'task-zh'],
  ['错误 9bdf8ce3', ['artifact-reference'], 'error-zh'],
  ['需求 0e5ff1c6', ['artifact-reference'], 'requirement-zh'],
  ['规范 717f04df', ['artifact-reference'], 'spec-zh'],
  ['提交 abcdef12', ['artifact-reference'], 'commit-zh'],
  ['修订 1234abcd', ['artifact-reference'], 'revision-zh'],
  ['код 717f04df', ['hex-identifier'], 'hex-8'],
  ['код abcdef1234567890', ['hex-identifier'], 'hex-16'],
  ['коммит 92a658a14686461a516b1485dae6a2ba3986fb2f', ['artifact-reference'], 'hex-40'],
  ['см. ui-spec', ['doc-link'], 'ui-spec-link'],
  ['правила в AGENTS.md', ['doc-link'], 'agents-link'],
  ['подробнее в docs/localization', ['doc-link'], 'docs-link'],
  ['подробнее в docs\\localization', ['doc-link'], 'docs-link-backslash'],
  ['файл client/src/renderer/app.ts', ['code-path'], 'code-path'],
  ['каталог server/src/update', ['code-path'], 'code-path-server-src'],
  ['см. zh.ts', ['code-path'], 'code-path-bare-file'],
];

/**
 * Линия позитивов: её строки не сокращаются молча — новый позитив заводится
 * вместе со строкой линии, снятый кейс краснит тест.
 */
const POSITIVE_BASELINE: readonly string[] = [
  'adr-settings',
  'adr-glued-hex',
  'task-ru',
  'error-ru',
  'spec-ru',
  'requirement-ru',
  'tech-project-ru',
  'commit-ru',
  'revision-ru',
  'task-en',
  'task-glued-hex',
  'issue-en',
  'spec-en',
  'specification-en',
  'requirement-en',
  'commit-en',
  'revision-en',
  'task-zh',
  'error-zh',
  'requirement-zh',
  'spec-zh',
  'commit-zh',
  'revision-zh',
  'hex-8',
  'hex-16',
  'hex-40',
  'ui-spec-link',
  'agents-link',
  'docs-link',
  'docs-link-backslash',
  'code-path',
  'code-path-server-src',
  'code-path-bare-file',
];

/**
 * Негатив самопроверки: значение, которое обязано остаться чистым, и имя
 * строки в линии `NEGATIVE_BASELINE`.
 */
type NegativeCase = readonly [value: string, name: string];

/** Негативы: штатные подписи, доменные термины и маркеры без идентификатора. */
const NEGATIVE_CASES: readonly NegativeCase[] = [
  ['Ошибка сети', 'network-error'],
  ['Задачи и напоминания', 'tasks-panel-title'],
  ['Строка задачи', 'task-row'],
  ['Есть задачи', 'has-tasks'],
  ['Тип инструкций агентам задаёт, какие мысли отдаются витриной `etn.instructions`.', 'settings-without-artifact'],
  ['ADR', 'adr-alone'],
  ['коммит', 'commit-alone'],
  ['специальный режим', 'special-mode'],
  ['В отборе есть ошибки — исправьте их перед сохранением.', 'filter-errors'],
  ['代理指令类型决定 `etn.instructions` 展示哪些想法。', 'settings-zh-without-artifact'],
  ['spec', 'spec-alone'],
  ['revision', 'revision-alone'],
  ['需求', 'requirement-zh-alone'],
  ['Подробнее в docs', 'docs-bare-word'],
  ['Запуск: node dist/cli.js init', 'operational-command'],
  ['Обычный процесс: node server/dist/index.js', 'operational-command-server-dist'],
  // Обычное латинское слово длиннее 8 букв: границы hex — соседние hex-цифры,
  // а не `\b`, и слово без hex-серии не должно ловиться (круг 5, 7b37c14b).
  ['federation', 'latin-word'],
];

/** Линия негативов: снятый негатив краснит тест, линия не сокращается до нуля. */
const NEGATIVE_BASELINE: readonly string[] = [
  'network-error',
  'tasks-panel-title',
  'task-row',
  'has-tasks',
  'settings-without-artifact',
  'adr-alone',
  'commit-alone',
  'special-mode',
  'filter-errors',
  'settings-zh-without-artifact',
  'spec-alone',
  'revision-alone',
  'requirement-zh-alone',
  'docs-bare-word',
  'operational-command',
  'operational-command-server-dist',
  'latin-word',
];

/**
 * Расхождения линии кейсов с таблицей: пустая линия, снятый кейс и кейс вне
 * линии. Проверка двусторонняя: линия — снимок таблицы, поэтому её строка
 * не сокращается молча, а новый кейс заводится вместе со строкой линии.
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

/** Фикстурный кейс самопроверки помощника линий. */
interface LineFixtureCase {
  /** Имя кейса таблицы. */
  name: string;
  /** Ожидаемый вердикт: красный или чистый. */
  expected: 'red' | 'clean';
  /** Базовая линия кейса. */
  baseline: readonly string[];
  /** Таблица кейсов. */
  cases: readonly { name: string }[];
}

/** Фикстуры `caseLineViolations`: каждая сторона сверки и пустота различимы отдельно. */
const LINE_FIXTURES: readonly LineFixtureCase[] = [
  { name: 'empty-line', expected: 'red', baseline: [], cases: [{ name: 'known' }] },
  // Пустая линия БЕЗ кейсов: держит пустую ветку помощника. С непустой
  // таблицей (кейс выше) пустота краснеет и за счёт второй стороны сверки,
  // поэтому отключение пустой ветки оставалось зелёным (круг 2, 7b37c14b).
  { name: 'empty-line-no-cases', expected: 'red', baseline: [], cases: [] },
  { name: 'case-removed', expected: 'red', baseline: ['known'], cases: [] },
  { name: 'case-outside-line', expected: 'red', baseline: ['known'], cases: [{ name: 'known' }, { name: 'extra' }] },
  { name: 'line-matches-cases', expected: 'clean', baseline: ['known'], cases: [{ name: 'known' }] },
];

/** Описание каталога для загрузки: файл и имя экспорта каталога. */
interface LocaleSpec {
  /** Код языка — совпадает с именем файла. */
  code: string;
  /** Имя экспорта каталога (у тестовой фикстуры — `testLocale`). */
  catalogExport: string;
}

/**
 * Имя экспорта форм плюрализации — по соглашению `<код>Plurals` (как в
 * `guard-i18n-parity`). В реестре имя не хранится: поле-переключатель
 * (`null`) молча выключало бы формы локали из проверки.
 */
function pluralExportName(code: string): string {
  return `${code}Plurals`;
}

/** Реестр каталогов: включение по данным, сверяется с файлами `lib/locales/*.ts`. */
const LOCALES: readonly LocaleSpec[] = [
  { code: 'ru', catalogExport: 'ru' },
  { code: 'en', catalogExport: 'en' },
  { code: 'zh', catalogExport: 'zh' },
  { code: 'test', catalogExport: 'testLocale' },
];

/** Запись реестра для фикстур: код языка — он же имя экспорта каталога. */
function localeSpec(code: string): LocaleSpec {
  return { code, catalogExport: code };
}

/** Коды локалей по фактическому составу каталога `lib/locales` (источник включения). */
function localeFileCodes(): string[] {
  return fs
    .readdirSync(LOCALES_DIR)
    .filter((name) => name.endsWith('.ts'))
    .map((name) => name.slice(0, -'.ts'.length))
    .sort();
}

/** Расхождения реестра с файлами: пустой реестр, пропущенная запись, лишняя запись, дубль. */
function registryViolations(registry: readonly LocaleSpec[], files: readonly string[]): string[] {
  if (registry.length === 0) {
    return ['реестр локалей пуст — обход каталогов не сокращается до нуля'];
  }
  const codes = registry.map((spec) => spec.code);
  return [
    ...files
      .filter((code) => !codes.includes(code))
      .map((code) => `локаль ${code} есть в lib/locales, но её нет в реестре сторожа`),
    ...codes
      .filter((code) => !files.includes(code))
      .map((code) => `реестр сторожа называет локаль ${code}, а файла lib/locales/${code}.ts нет`),
    ...codes
      .filter((code, index) => codes.indexOf(code) !== index)
      .map((code) => `локаль ${code} записана в реестре сторожа дважды`),
  ];
}

/** Фикстурный кейс самопроверки реестра локалей. */
interface RegistryFixtureCase {
  /** Имя кейса таблицы. */
  name: string;
  /** Ожидаемый вердикт: красный или чистый. */
  expected: 'red' | 'clean';
  /** Реестр кейса. */
  registry: readonly LocaleSpec[];
  /** Фактические файлы кейса. */
  files: readonly string[];
}

/** Фикстуры `registryViolations`: пустота, обе стороны сверки и дубль. */
const REGISTRY_FIXTURES: readonly RegistryFixtureCase[] = [
  { name: 'empty-registry', expected: 'red', registry: [], files: ['ru'] },
  // Пустой реестр БЕЗ файлов: держит пустую ветку помощника. С непустым
  // `files` (кейс выше) пустота краснеет и за счёт второй стороны сверки,
  // поэтому отключение пустой ветки оставалось зелёным (круг 3, 7b37c14b).
  { name: 'empty-registry-no-files', expected: 'red', registry: [], files: [] },
  {
    name: 'file-without-registry-entry',
    expected: 'red',
    registry: [localeSpec('ru')],
    files: ['ru', 'en'],
  },
  {
    name: 'registry-entry-without-file',
    expected: 'red',
    registry: [localeSpec('ru'), localeSpec('en')],
    files: ['ru'],
  },
  {
    name: 'duplicate-registry-entry',
    expected: 'red',
    registry: [localeSpec('ru'), localeSpec('ru')],
    files: ['ru'],
  },
  {
    name: 'registry-matches-files',
    expected: 'clean',
    registry: [localeSpec('ru')],
    files: ['ru'],
  },
];

/**
 * Фикстурный кейс самопроверки плюральных форм: вход (в том числе заведомо
 * неверный по форме), ожидаемый итог (правила или текст ошибки формы) и имя.
 */
type PluralFixtureCase = readonly [
  plurals: unknown,
  expected: readonly string[],
  name: string,
];

/** Ожидаемый текст ошибки формы данных `pluralValues` для фикстуры. */
function shapeMessage(name: string, text: string): string {
  return `shape: фикстура «${name}»: ${text}`;
}

/**
 * Фикстуры `pluralValues`: форма плюрализации с артефактом обязана ловиться
 * теми же правилами, штатная форма — оставаться чистой. Невалидный вход —
 * тоже красный кейс с ожидаемым текстом проверки формы: снятие assert'а даёт
 * другой текст (падение ниже по коду) или пустой результат, поэтому кейс
 * краснеет (класс «вырожденная фикстура», круг 4 верификации 7b37c14b).
 */
const PLURAL_FIXTURES: readonly PluralFixtureCase[] = [
  [{ 'zzz.probe.plural': { other: '规范 deadbeef' } }, ['artifact-reference'], 'plural-form-artifact-zh'],
  [{ 'zzz.probe.plural': { one: 'одна ошибка', other: 'несколько ошибок' } }, [], 'plural-form-clean-ru'],
  [
    null,
    [shapeMessage('plural-form-not-object', 'ожидался объект форм плюрализации (соглашение <код>Plurals)')],
    'plural-form-not-object',
  ],
  [
    { 'zzz.probe.plural': null },
    [shapeMessage('plural-form-forms-not-object', 'формы ключа «zzz.probe.plural» — не объект')],
    'plural-form-forms-not-object',
  ],
  [
    { 'zzz.probe.plural': { other: 42 } },
    [shapeMessage('plural-form-text-not-string', 'форма «zzz.probe.plural[other]» — не строка')],
    'plural-form-text-not-string',
  ],
];

/**
 * Итог фикстуры `pluralValues`: найденные правила или текст ошибки формы
 * (`shape: ...`). Для `assert.equal` берётся первая строка сообщения — сам
 * текст проверки без хвоста Node («'number' !== 'string'»).
 */
function pluralFixtureProblems(plurals: unknown, name: string): string[] {
  try {
    return pluralValues(plurals, `фикстура «${name}»`).flatMap(([, value]) =>
      findProjectArtifactViolations(value),
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return [`shape: ${message.split('\n')[0]}`];
  }
}

/** Фикстурный кейс сверки плюральных форм: значения, ожидаемый вердикт и имя. */
type ScanFixtureCase = readonly [
  values: ReadonlyArray<readonly [string, string]>,
  expected: 'red' | 'clean',
  name: string,
];

/**
 * Фикстуры `pluralScanViolations`: локаль без плюральных ключей — красный,
 * с плюральными — чисто. Держат саму сверку: без них проверка участия форм
 * глушится одной правкой `if (false)`.
 */
const SCAN_FIXTURES: readonly ScanFixtureCase[] = [
  [[], 'red', 'plural-scan-missing'],
  // Каталог без единой плюральной формы: держит предикат `PLURAL_KEY.test`.
  // С пустым списком (кейс выше) «форм нет» неотличимо от «значений нет»,
  // поэтому ослабление предиката до `values.length > 0` оставалось зелёным
  // (круг 3, 7b37c14b).
  [[['k', 'текст']], 'red', 'plural-scan-catalog-only'],
  [[['k', 'текст'], ['k[other]', 'тексты']], 'clean', 'plural-scan-present'],
];

/**
 * Линия фикстурных кейсов всех таблиц (`LINE_FIXTURES`, `REGISTRY_FIXTURES`,
 * `PLURAL_FIXTURES`, `SCAN_FIXTURES`): снятие любого фикстурного кейса краснит
 * тест. Сверка по образцу `guard-scenario-language-lookup`
 * (`FIXTURE_LINE_BASELINE`).
 */
const FIXTURE_LINE_BASELINE: readonly string[] = [
  'empty-line',
  'empty-line-no-cases',
  'case-removed',
  'case-outside-line',
  'line-matches-cases',
  'empty-registry',
  'empty-registry-no-files',
  'file-without-registry-entry',
  'registry-entry-without-file',
  'duplicate-registry-entry',
  'registry-matches-files',
  'plural-form-artifact-zh',
  'plural-form-clean-ru',
  'plural-form-not-object',
  'plural-form-forms-not-object',
  'plural-form-text-not-string',
  'plural-scan-missing',
  'plural-scan-catalog-only',
  'plural-scan-present',
];

/** Значения одного каталога: ключ → текст, плюральные формы — `ключ[категория]`. */
function catalogValues(catalog: unknown, label: string): Array<[string, string]> {
  assert.ok(catalog !== null && typeof catalog === 'object', `${label}: ожидался объект каталога`);
  const values: Array<[string, string]> = [];
  for (const [key, text] of Object.entries(catalog as Record<string, unknown>)) {
    assert.equal(typeof text, 'string', `${label}: значение ключа «${key}» — не строка`);
    values.push([key, text as string]);
  }
  return values;
}

/** Ключ формы плюрализации в собранных значениях: `ключ[категория]`. */
const PLURAL_KEY = /\[[^\]]+\]$/;

/** Значения форм плюрализации: `ключ[категория]` → текст, с проверкой формы данных. */
function pluralValues(plurals: unknown, label: string): Array<[string, string]> {
  assert.ok(
    plurals !== null && typeof plurals === 'object',
    `${label}: ожидался объект форм плюрализации (соглашение <код>Plurals)`,
  );
  const values: Array<[string, string]> = [];
  for (const [key, forms] of Object.entries(plurals as Record<string, unknown>)) {
    assert.ok(
      forms !== null && typeof forms === 'object',
      `${label}: формы ключа «${key}» — не объект`,
    );
    for (const [category, text] of Object.entries(forms as Record<string, unknown>)) {
      assert.equal(
        typeof text,
        'string',
        `${label}: форма «${key}[${category}]» — не строка`,
      );
      values.push([`${key}[${category}]`, text as string]);
    }
  }
  return values;
}

/** Расхождения сверки плюральных форм: локаль отдала значения без единой формы — красный. */
function pluralScanViolations(
  code: string,
  values: ReadonlyArray<readonly [string, string]>,
): string[] {
  return values.some(([key]) => PLURAL_KEY.test(key))
    ? []
    : [`${code}: формы ${pluralExportName(code)} не попали в сканирование`];
}

/** Загружает каталог и его формы плюрализации (`<код>Plurals`) из модуля локали. */
async function loadLocale(spec: LocaleSpec): Promise<Array<[string, string]>> {
  const module = (await import(
    pathToFileURL(path.join(LOCALES_DIR, `${spec.code}.ts`)).href
  )) as Record<string, unknown>;
  const label = `lib/locales/${spec.code}.ts`;
  const pluralsExport = pluralExportName(spec.code);
  const values = catalogValues(module[spec.catalogExport], `${label}: ${spec.catalogExport}`);
  values.push(...pluralValues(module[pluralsExport], `${label}: ${pluralsExport}`));
  return values;
}

/** Обходит все каталоги и собирает нарушения с локацией. */
async function collectViolations(): Promise<Violation[]> {
  const violations: Violation[] = [];
  for (const spec of LOCALES) {
    for (const [key, value] of await loadLocale(spec)) {
      for (const rule of findProjectArtifactViolations(value)) {
        violations.push({ locale: spec.code, key, rule, value });
      }
    }
  }
  return violations;
}

/** Человекочитаемый список нарушений для сообщения assert. */
function formatViolations(violations: readonly Violation[]): string {
  return violations.map((v) => `${v.locale}:${v.key} [${v.rule}] ${v.value}`).join('\n');
}

describe('сторож: тексты локалей без проектных артефактов', () => {
  it('фикстуры помощника линий: пустая линия, снятый кейс и кейс вне линии красны', () => {
    for (const fixture of LINE_FIXTURES) {
      const problems = caseLineViolations(fixture.name, fixture.baseline, fixture.cases);
      assert.equal(
        problems.length > 0,
        fixture.expected === 'red',
        `кейс «${fixture.name}»: ожидался ${fixture.expected}, получено [${problems.join('; ')}]`,
      );
    }
  });

  it('самодоказательство: каждый позитив линии реально детектируется', () => {
    for (const [value, expected, name] of POSITIVE_CASES) {
      assert.deepEqual(
        findProjectArtifactViolations(value),
        [...expected],
        `позитив «${name}» не поймался: ${value}`,
      );
    }
    const problems = caseLineViolations(
      'POSITIVE_BASELINE',
      POSITIVE_BASELINE,
      POSITIVE_CASES.map(([, , name]) => ({ name })),
    );
    assert.deepEqual(problems, [], `линия позитивов разошлась с кейсами:\n${problems.join('\n')}`);
    // Каждый элемент линии обязан детектироваться на деле; каждая
    // детектируемая строка обязана быть в линии.
    const undetectedBaseline = POSITIVE_BASELINE.filter((name) => {
      const testCase = POSITIVE_CASES.find(([, , caseName]) => caseName === name);
      return testCase === undefined || findProjectArtifactViolations(testCase[0]).length === 0;
    });
    assert.deepEqual(undetectedBaseline, [], `строки линии не детектируются: ${undetectedBaseline.join(', ')}`);
    const detectedNotInBaseline = POSITIVE_CASES.filter(([value]) => findProjectArtifactViolations(value).length > 0)
      .map(([, , name]) => name)
      .filter((name) => !POSITIVE_BASELINE.includes(name));
    assert.deepEqual(
      detectedNotInBaseline,
      [],
      `детектируемые позитивы вне линии: ${detectedNotInBaseline.join(', ')}`,
    );
  });

  it('самодоказательство: каждый негатив линии остаётся чистым', () => {
    for (const [value, name] of NEGATIVE_CASES) {
      assert.deepEqual(findProjectArtifactViolations(value), [], `негатив «${name}» дал ложное срабатывание: ${value}`);
    }
    const problems = caseLineViolations(
      'NEGATIVE_BASELINE',
      NEGATIVE_BASELINE,
      NEGATIVE_CASES.map(([, name]) => ({ name })),
    );
    assert.deepEqual(problems, [], `линия негативов разошлась с кейсами:\n${problems.join('\n')}`);
  });

  it('фикстуры реестра локалей: пустота, обе стороны сверки и дубль красны', () => {
    for (const fixture of REGISTRY_FIXTURES) {
      const problems = registryViolations(fixture.registry, fixture.files);
      assert.equal(
        problems.length > 0,
        fixture.expected === 'red',
        `кейс «${fixture.name}»: ожидался ${fixture.expected}, получено [${problems.join('; ')}]`,
      );
    }
  });

  it('фикстуры плюральных форм: артефакт красный, штатная форма чиста, невалидная — ошибка формы', () => {
    for (const [plurals, expected, name] of PLURAL_FIXTURES) {
      const caught = pluralFixtureProblems(plurals, name);
      assert.deepEqual(
        caught,
        [...expected],
        `кейс «${name}»: ожидались [${expected.join(', ')}], получено [${caught.join(', ')}]`,
      );
    }
  });

  it('фикстуры сверки плюральных форм: локаль без форм — красный', () => {
    for (const [values, expected, name] of SCAN_FIXTURES) {
      const problems = pluralScanViolations('zz', values);
      assert.equal(
        problems.length > 0,
        expected === 'red',
        `кейс «${name}»: ожидался ${expected}, получено [${problems.join('; ')}]`,
      );
    }
  });

  it('формы плюрализации каждой локали участвуют в сканировании', async () => {
    // Имя экспорта форм — по данным (`<код>Plurals`), его отсутствие краснит
    // loadLocale; здесь — что формы реально дошли до правил: выпадение форм
    // из обхода иначе осталось бы зелёным (круг 2 верификации 7b37c14b).
    const problems: string[] = [];
    for (const spec of LOCALES) {
      problems.push(...pluralScanViolations(spec.code, await loadLocale(spec)));
    }
    assert.deepEqual(problems, [], `формы плюрализации выпали из проверки:\n${problems.join('\n')}`);
  });

  it('линия фикстурных кейсов не сокращается: снятие любого кейса — красный', () => {
    const fixtureCases = [
      ...LINE_FIXTURES,
      ...REGISTRY_FIXTURES,
      ...PLURAL_FIXTURES.map(([, , name]) => ({ name })),
      ...SCAN_FIXTURES.map(([, , name]) => ({ name })),
    ];
    const problems = caseLineViolations('FIXTURE_LINE_BASELINE', FIXTURE_LINE_BASELINE, fixtureCases);
    assert.deepEqual(problems, [], `линия фикстур разошлась с таблицами:\n${problems.join('\n')}`);
  });

  it('реестр локалей включён по данным: сверен с файлами lib/locales', () => {
    const problems = registryViolations(LOCALES, localeFileCodes());
    assert.deepEqual(problems, [], `реестр локалей разошёлся с каталогом:\n${problems.join('\n')}`);
  });

  it('значения каталогов не содержат проектных артефактов', async () => {
    const violations = await collectViolations();
    assert.deepEqual(
      violations,
      [],
      `в пользовательских текстах локалей найдены проектные артефакты:\n${formatViolations(violations)}`,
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
const SELF_SOURCE_SKELETON_HASH = 'db2633aa15a71b64';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'фикстуры помощника линий: пустая линия, снятый кейс и кейс вне линии красны', hash: '7c7bcd5d3053ed3c' },
  { name: 'самодоказательство: каждый позитив линии реально детектируется', hash: 'dae1bfa0a6b975ca' },
  { name: 'самодоказательство: каждый негатив линии остаётся чистым', hash: '71b312ea63b0f063' },
  { name: 'фикстуры реестра локалей: пустота, обе стороны сверки и дубль красны', hash: '0f585a58b18414c1' },
  { name: 'фикстуры плюральных форм: артефакт красный, штатная форма чиста, невалидная — ошибка формы', hash: 'c03a632fe2e94a81' },
  { name: 'фикстуры сверки плюральных форм: локаль без форм — красный', hash: '585592a3a18a3fc1' },
  { name: 'формы плюрализации каждой локали участвуют в сканировании', hash: 'a072bbd2dcd96aa0' },
  { name: 'линия фикстурных кейсов не сокращается: снятие любого кейса — красный', hash: '0dcd7d6d8485e53d' },
  { name: 'реестр локалей включён по данным: сверен с файлами lib/locales', hash: 'ad750d91799f4cca' },
  { name: 'значения каталогов не содержат проектных артефактов', hash: 'dab718d386f79e9b' },
  { name: 'якорь самопроверки: тексты it не сокращены (прямой)', hash: '20a7fb8741d0850c' },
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
