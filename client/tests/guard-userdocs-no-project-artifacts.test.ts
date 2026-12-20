/**
 * Сторож: файлы пользовательских руководств `docs/userdocs/*.md` не содержат
 * указаний на проектную документацию и иные артефакты проектирования
 * и программирования (правило заказчика 12.12.2026; задача 5cbc26e0).
 *
 * Правило дословно: «В текстах для пользователей не должно быть никаких
 * указаний на проектную документацию или иные артефакты проектирования
 * и программирования!» Блокер верификатора, ради которого заведён сторож:
 * `install.md:74` перечислял каталоги исходников `server/`, `shared/`,
 * `markdown/`, `client/` и внутреннюю команду сборки workspace. Детектор
 * сторожа локалей эту форму не видел (голая строка `client/` давала `[]`),
 * поэтому одного переэкспорта файлов было недостаточно: класс утечек
 * закрывается сторожем (стандарт f36a5207 «правило без сторожа не считается
 * введённым»).
 *
 * Объект контроля — все файлы `docs/userdocs/*.md`, включая ручной
 * `README.md` (он единственный правится руками, остальные генерируются
 * экспортом публикаций). Грануляция проверки — строка файла, как значение
 * локали в стороже `guard-locale-no-project-artifacts.test.ts`: маркер и hex
 * из разных строк в нарушение не складываются.
 *
 * Ловятся четыре формы (общие детекторы `client/tests/project-artifacts.ts`):
 * 1. `artifact-reference` — маркер артефакта и hex-идентификатор в одной
 *    строке: «ADR 717f04df», «задача 968b24e4», «任务 968b24e4».
 * 2. `hex-identifier` — голый hex-идентификатор без маркера (номер задачи,
 *    мысли, git sha).
 * 3. `doc-link` — ссылка на проектную документацию: `ui-spec`, `AGENTS.md`,
 *    `docs/`. `ai-agents.md` — штатная ссылка соседней страницы руководства
 *    (`README.md:35`) и нарушением не считается: `AGENTS.md` с дефисом перед
 *    словом отсылкой к проектной документации не является.
 * 4. `code-path` — путь к исходникам репозитория (`client/src/...`,
 *    `server/src/...`), имя файла кода (`zh.ts`) и голый каталог репозитория
 *    (`client/`, `server/`, `shared/`, `markdown/`, `tools/`, `installer/`).
 *    `server/dist/...` и `node dist/...` — команды запуска установленной
 *    поставки, не исходники: операционные пути остаются чистыми.
 *    `Node.js` — название продукта, а не файл `.js`.
 *
 * **Артефакты экспорта.** Файлы руководств генерируются экспортом публикаций
 * и законно несут его технические артефакты: якоря разделов
 * `<a id="pub-<hex>"></a>`, имена картинок в `assets/<hex>.<ext>` и чисто
 * числовые операционные значения (`86400000` в таблице переменных, метка
 * архива `20261030-120000`). Их снимает `findUserDocArtifactViolations`
 * (нормализация `normalizeUserDocLine`), а номера задач и мыслей в обычной
 * hex-форме ловятся как прежде. Граница нормализации: чисто числовой
 * идентификатор проекта от числа неотличим и остаётся за скобками — в текущих
 * руководствах таких нет. В локалях и выводе «Горячих клавиш» нормализация
 * не применяется: там строгий `HEX_ID`.
 *
 * **Самопроверка.** Логика — чистые функции `docViolations`,
 * `assertScanableDoc`, `fileRegistryViolations`, `caseLineViolations`;
 * фикстуры «должно краснить» и «должно быть чисто» — таблицами. Каждая
 * проверочная ветка удержана кейсом, который краснеет именно на ней:
 *  - `artifact-reference` — позитивы «artifact-adr-hex», «artifact-task-hex»,
 *    «artifact-zh-hex»;
 *  - `hex-identifier` — позитивы «hex-bare-8», «hex-bare-16», «hex-bare-40»,
 *    «task-glued-hex»;
 *  - `doc-link` — позитивы «doc-link-agents», «doc-link-ui-spec»,
 *    «doc-link-docs»; негатив «ai-agents-link» держит штатную ссылку чистой;
 *  - `code-path` — позитивы «code-path-bare-workspace-dirs» (реальный блокер
 *    «install.md:74»), «code-path-bare-tools»,
 *    «code-path-installer-readme», «code-path-installer-service»,
 *    «code-path-bare-file», «code-path-client-src», «code-path-server-src»;
 *    негативы «operational-command», «operational-command-server-dist»,
 *    «bare-dist» и «operational-compose-file» держат пути поставки чистыми;
 *  - исключение `Node.js` — негатив «nodejs-product»; негатив
 *    «nvmrc-version-file» фиксирует решение оставить `.nvmrc` в руководстве
 *    как операционную деталь установки из исходников (это версия Node,
 *    а не путь к коду);
 *  - нормализация экспорта — негативы «export-anchor», «export-asset»,
 *    «operational-number-ms», «operational-number-timestamp»; без снятия
 *    любой из трёх форм соответствующий кейс краснеет;
 *  - регистр каталога — негатив «markdown-format-word» («Markdown/HTML/PDF»
 *    — формат, а не каталог `markdown/`; `CODE_PATH` регистрозависим);
 *  - реестр файлов — `fileRegistryViolations` и таблица фикстур: пустой
 *    реестр, файл без записи, запись без файла, дубль и согласованная пара —
 *    каждый кейс отдельный;
 *  - вакуумный прогон — гейт `assertScanableDoc`: пустой файл и файл без
 *    заголовка бросают, каждый со своим сообщением; страница с заголовком
 *    проходит.
 * Линии включения (позитивы, негативы, реестр файлов) держатся двумя
 * сторонами: каждая строка линии обязана иметь кейс, каждый кейс — строку
 * линии; пустая линия — красный тест. Сами таблицы фикстур удержаны линией
 * `FIXTURE_LINE_BASELINE`. Снятие правила, позитива, негатива, записи
 * реестра, строки любой таблицы фикстур, отключение или ослабление любой
 * проверочной ветки чистых функций краснит прогон: логика гейта
 * `assertScanableDoc` (обе проверки) удержана `GATE_FIXTURES`.
 *
 * **Известные границы.** Проводка чистых функций в основном тесте — вызовы
 * `assertScanableDoc(file, text)` и `docViolations(file, text)` в цикле
 * реального скана — фикстурой не удержана, но снятие вызова краснит якорь
 * скелета (мутация g03 верификатора закрыта якорем; та же мутация у сторожа
 * «Горячих клавиш» также краснит якорь, хроно 94f894ae). Одновременное
 * удаление строки линии и строки данных краснит якорь скелета и тексты `it`.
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
import { fileURLToPath } from 'node:url';

import { findUserDocArtifactViolations } from './project-artifacts.js';
import {
  selfSourceAnchorHash,
  selfSourceAnchorsViolations,
  selfSourceSkeletonHash,
  selfSourceSkeletonViolations,
} from './guard-helpers.js';

const CLIENT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USERDOCS_DIR = path.resolve(CLIENT_ROOT, '..', 'docs', 'userdocs');

/**
 * Реестр контролируемых файлов руководства. Включение по данным: реестр
 * сверяется с фактическим содержимым `docs/userdocs/` в обе стороны — новый
 * файл без записи и запись без файла краснят тест. Ручной здесь только
 * `README.md`; остальные файлы генерируются экспортом публикаций.
 */
const CONTROLLED_FILES: readonly string[] = [
  'README.md',
  'admin.md',
  'ai-agents.md',
  'comparison.md',
  'diary.md',
  'editor.md',
  'events.md',
  'filters.md',
  'glossary.md',
  'hotkeys.md',
  'install.md',
  'layers.md',
  'map.md',
  'overview.md',
  'publications.md',
  'structures.md',
];

/** Одно нарушение в файле руководства. */
interface DocViolation {
  /** Имя файла в `docs/userdocs`. */
  file: string;
  /** Номер строки (с 1). */
  line: number;
  /** Имя правила из `findUserDocArtifactViolations`. */
  rule: string;
  /** Текст строки с нарушением (обрезан по краям). */
  value: string;
}

/** Нарушения в файле руководства: строка — единица проверки. */
function docViolations(file: string, text: string): DocViolation[] {
  const violations: DocViolation[] = [];
  text.split('\n').forEach((line, index) => {
    for (const rule of findUserDocArtifactViolations(line)) {
      violations.push({ file, line: index + 1, rule, value: line.trim() });
    }
  });
  return violations;
}

/**
 * Гейт против вакуумного прогона: пустой файл или файл без заголовка
 * сканировался бы «чисто», и сторож молча выключался бы вместе с каталогом.
 */
function assertScanableDoc(file: string, text: string): void {
  assert.ok(text.trim() !== '', `${file}: файл руководства пуст — сканировать нечего`);
  assert.ok(
    /^#\s+\S/m.test(text),
    `${file}: в файле нет ни одного заголовка — это не страница руководства`,
  );
}

/** Имена файлов руководств по фактическому содержимому каталога (источник включения). */
function docFileNames(): string[] {
  return fs
    .readdirSync(USERDOCS_DIR)
    .filter((name) => name.endsWith('.md'))
    .sort();
}

/**
 * Расхождения реестра с файлами: пустой реестр, файл без записи, запись без
 * файла, дубль. Проверка двусторонняя — реестр не сокращается молча.
 */
function fileRegistryViolations(registry: readonly string[], files: readonly string[]): string[] {
  if (registry.length === 0) {
    return ['реестр файлов руководств пуст — обход каталога не сокращается до нуля'];
  }
  return [
    ...files
      .filter((file) => !registry.includes(file))
      .map((file) => `файл ${file} есть в docs/userdocs, но его нет в реестре сторожа`),
    ...registry
      .filter((file) => !files.includes(file))
      .map((file) => `реестр сторожа называет файл ${file}, а в docs/userdocs его нет`),
    ...registry
      .filter((file, index) => registry.indexOf(file) !== index)
      .map((file) => `файл ${file} записан в реестре сторожа дважды`),
  ];
}

/**
 * Расхождения линии кейсов с таблицей: пустая линия, снятый кейс и кейс вне
 * линии. Образец — `guard-locale-no-project-artifacts.test.ts`.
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

/** Позитив самопроверки: строка, ожидаемые правила и имя кейса в линии. */
type PositiveCase = readonly [text: string, rules: readonly string[], name: string];

/**
 * Позитивы — по одному на каждую форму утечки и на реальный блокер
 * `install.md:74`. Строка с четырьмя каталогами — дословный фрагмент
 * претензии верификатора.
 */
const POSITIVE_CASES: readonly PositiveCase[] = [
  [
    'Для работы сервера после сборки достаточно каталогов `server/`, `shared/` и `markdown/`: без каталога `client/` команда падает.',
    ['code-path'],
    'code-path-bare-workspace-dirs',
  ],
  ['каталог tools/', ['code-path'], 'code-path-bare-tools'],
  [
    'Подробности экранов установщика и раскладки файлов — в `installer/README.md` репозитория.',
    ['code-path'],
    'code-path-installer-readme',
  ],
  [
    'шаблон службы `installer/service/etn-service.xml` задаёт переменную',
    ['code-path'],
    'code-path-installer-service',
  ],
  ['файл zh.ts', ['code-path'], 'code-path-bare-file'],
  ['файл client/src/renderer/app.ts', ['code-path'], 'code-path-client-src'],
  ['каталог server/src/update', ['code-path'], 'code-path-server-src'],
  ['правила в AGENTS.md', ['doc-link'], 'doc-link-agents'],
  ['см. ui-spec', ['doc-link'], 'doc-link-ui-spec'],
  ['подробнее в docs/', ['doc-link'], 'doc-link-docs'],
  ['витрина (ADR 717f04df)', ['artifact-reference'], 'artifact-adr-hex'],
  ['Создана задача 968b24e4', ['artifact-reference'], 'artifact-task-hex'],
  ['任务 968b24e4', ['artifact-reference'], 'artifact-zh-hex'],
  ['реестр 717f04df', ['hex-identifier'], 'hex-bare-8'],
  ['код abcdef1234567890', ['hex-identifier'], 'hex-bare-16'],
  ['92a658a14686461a516b1485dae6a2ba3986fb2f', ['hex-identifier'], 'hex-bare-40'],
  ['task968b24e4', ['hex-identifier'], 'task-glued-hex'],
];

/** Линия позитивов: снятый кейс краснит тест, линия не сокращается до нуля. */
const POSITIVE_BASELINE: readonly string[] = [
  'code-path-bare-workspace-dirs',
  'code-path-bare-tools',
  'code-path-installer-readme',
  'code-path-installer-service',
  'code-path-bare-file',
  'code-path-client-src',
  'code-path-server-src',
  'doc-link-agents',
  'doc-link-ui-spec',
  'doc-link-docs',
  'artifact-adr-hex',
  'artifact-task-hex',
  'artifact-zh-hex',
  'hex-bare-8',
  'hex-bare-16',
  'hex-bare-40',
  'task-glued-hex',
];

/** Негатив самопроверки: строка, которая обязана остаться чистой, и имя кейса. */
type NegativeCase = readonly [text: string, name: string];

/**
 * Негативы — штатные строки руководств и операционные артефакты: название
 * продукта `Node.js`, команды запуска поставки, пути `dist/`, артефакты
 * экспорта, ссылка на соседнюю страницу `ai-agents.md`, формат
 * «Markdown/HTML/PDF». Каждое исключение детектора удержано явно.
 */
const NEGATIVE_CASES: readonly NegativeCase[] = [
  ['Сервер ETN — один процесс Node.js; данные в SQLite.', 'nodejs-product'],
  ['Нужен Node.js 22 LTS — он зафиксирован в `.nvmrc`.', 'nvmrc-version-file'],
  ['Запуск: node dist/cli.js init', 'operational-command'],
  ['Обычный процесс: node server/dist/index.js', 'operational-command-server-dist'],
  ['Первый запуск — из распакованного каталога (в нём лежит `dist/`)', 'bare-dist'],
  ['пример self-hosting — `docker-compose.yml` в репозитории', 'operational-compose-file'],
  ['<a id="pub-f0ce366b"></a>', 'export-anchor'],
  ['![ETN — обзор и основы](assets/97ddfa63.png)', 'export-asset'],
  ['| `ETN_MCP_SESSION_IDLE_TTL_MS` | Сколько живёт сессия, мс | `86400000` (24 ч) |', 'operational-number-ms'],
  ["$backup = 'C:\\ProgramData\\ETN\\backups\\20261030-120000'", 'operational-number-timestamp'],
  [
    '- [Подключение AI-агентов (MCP)](ai-agents.md) — как подключить внешнего агента.',
    'ai-agents-link',
  ],
  ['| Выпуск документов | Публикации; экспорт в Markdown/HTML/PDF |', 'markdown-format-word'],
  ['Подробнее в docs', 'docs-bare-word'],
  ['ADR', 'adr-alone'],
  ['Список задач', 'marker-ru-without-hex'],
  ['federation', 'latin-word'],
];

/** Линия негативов: снятый негатив краснит тест, линия не сокращается до нуля. */
const NEGATIVE_BASELINE: readonly string[] = [
  'nodejs-product',
  'nvmrc-version-file',
  'operational-command',
  'operational-command-server-dist',
  'bare-dist',
  'operational-compose-file',
  'export-anchor',
  'export-asset',
  'operational-number-ms',
  'operational-number-timestamp',
  'ai-agents-link',
  'markdown-format-word',
  'docs-bare-word',
  'adr-alone',
  'marker-ru-without-hex',
  'latin-word',
];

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
  // таблицей (кейс выше) пустота краснеет и за счёт второй стороны сверки.
  { name: 'empty-line-no-cases', expected: 'red', baseline: [], cases: [] },
  { name: 'case-removed', expected: 'red', baseline: ['known'], cases: [] },
  {
    name: 'case-outside-line',
    expected: 'red',
    baseline: ['known'],
    cases: [{ name: 'known' }, { name: 'extra' }],
  },
  { name: 'line-matches-cases', expected: 'clean', baseline: ['known'], cases: [{ name: 'known' }] },
];

/** Фикстурный кейс самопроверки реестра файлов. */
interface RegistryFixtureCase {
  /** Имя кейса таблицы. */
  name: string;
  /** Ожидаемый вердикт: красный или чистый. */
  expected: 'red' | 'clean';
  /** Реестр кейса. */
  registry: readonly string[];
  /** Фактические файлы кейса. */
  files: readonly string[];
}

/** Фикстуры `fileRegistryViolations`: пустота, обе стороны сверки и дубль. */
const REGISTRY_FIXTURES: readonly RegistryFixtureCase[] = [
  { name: 'empty-registry', expected: 'red', registry: [], files: ['install.md'] },
  // Пустой реестр БЕЗ файлов: держит пустую ветку помощника. С непустым
  // `files` (кейс выше) пустота краснеет и за счёт второй стороны сверки.
  { name: 'empty-registry-no-files', expected: 'red', registry: [], files: [] },
  {
    name: 'file-without-registry-entry',
    expected: 'red',
    registry: ['install.md'],
    files: ['install.md', 'map.md'],
  },
  {
    name: 'registry-entry-without-file',
    expected: 'red',
    registry: ['install.md', 'map.md'],
    files: ['install.md'],
  },
  {
    name: 'duplicate-registry-entry',
    expected: 'red',
    registry: ['install.md', 'install.md'],
    files: ['install.md'],
  },
  {
    name: 'registry-matches-files',
    expected: 'clean',
    registry: ['install.md'],
    files: ['install.md'],
  },
];

/** Фикстурный кейс самопроверки гейта страницы: текст, ожидаемое сообщение (`null` — чисто) и имя. */
type GateFixtureCase = readonly [text: string, expected: RegExp | null, name: string];

/**
 * Фикстуры `assertScanableDoc`: пустой файл и файл без заголовка обязаны
 * бросить — каждая со своим сообщением, поэтому отключение любой из двух
 * проверок гейта видно отдельным кейсом; страница с заголовком проходит.
 */
const GATE_FIXTURES: readonly GateFixtureCase[] = [
  ['   \n\t\n', /файл руководства пуст/, 'gate-empty-file'],
  ['Просто текст без заголовка.', /нет ни одного заголовка/, 'gate-no-heading'],
  ['# ETN — установка\n\nТекст.', null, 'gate-heading-present'],
];

/**
 * Линия фикстурных кейсов всех таблиц (`LINE_FIXTURES`, `REGISTRY_FIXTURES`,
 * `GATE_FIXTURES`): снятие любого фикстурного кейса краснит тест. Сверка
 * по образцу `guard-locale-no-project-artifacts.test.ts`.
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
  'gate-empty-file',
  'gate-no-heading',
  'gate-heading-present',
];

/** Человекочитаемый список нарушений для сообщения assert. */
function formatViolations(violations: readonly DocViolation[]): string {
  return violations.map((v) => `${v.file}:${v.line} [${v.rule}] ${v.value}`).join('\n');
}

describe('сторож: файлы пользовательских руководств без проектных артефактов', () => {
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

  it('фикстуры реестра файлов: пустота, обе стороны сверки и дубль красны', () => {
    for (const fixture of REGISTRY_FIXTURES) {
      const problems = fileRegistryViolations(fixture.registry, fixture.files);
      assert.equal(
        problems.length > 0,
        fixture.expected === 'red',
        `кейс «${fixture.name}»: ожидался ${fixture.expected}, получено [${problems.join('; ')}]`,
      );
    }
  });

  it('фикстуры гейта страницы: пусто и без заголовка — throw, заголовок — чисто', () => {
    for (const [text, expected, name] of GATE_FIXTURES) {
      const probe = () => assertScanableDoc('fixture', text);
      if (expected === null) {
        assert.doesNotThrow(probe, `кейс «${name}»: чистая страница отброшена гейтом`);
      } else {
        assert.throws(probe, expected, `кейс «${name}»: гейт не поймал непригодный файл`);
      }
    }
  });

  it('самодоказательство: каждый позитив линии реально детектируется', () => {
    for (const [text, expected, name] of POSITIVE_CASES) {
      assert.deepEqual(
        docViolations('fixture', text).map((violation) => violation.rule),
        [...expected],
        `позитив «${name}» не поймался: ${text.slice(0, 120)}`,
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
      return testCase === undefined || findUserDocArtifactViolations(testCase[0]).length === 0;
    });
    assert.deepEqual(undetectedBaseline, [], `строки линии не детектируются: ${undetectedBaseline.join(', ')}`);
    const detectedNotInBaseline = POSITIVE_CASES.filter(
      ([text]) => findUserDocArtifactViolations(text).length > 0,
    )
      .map(([, , name]) => name)
      .filter((name) => !POSITIVE_BASELINE.includes(name));
    assert.deepEqual(
      detectedNotInBaseline,
      [],
      `детектируемые позитивы вне линии: ${detectedNotInBaseline.join(', ')}`,
    );
  });

  it('самодоказательство: каждый негатив линии остаётся чистым', () => {
    for (const [text, name] of NEGATIVE_CASES) {
      assert.deepEqual(
        findUserDocArtifactViolations(text),
        [],
        `негатив «${name}» дал ложное срабатывание: ${text}`,
      );
    }
    const problems = caseLineViolations(
      'NEGATIVE_BASELINE',
      NEGATIVE_BASELINE,
      NEGATIVE_CASES.map(([, name]) => ({ name })),
    );
    assert.deepEqual(problems, [], `линия негативов разошлась с кейсами:\n${problems.join('\n')}`);
  });

  it('линия фикстурных кейсов не сокращается: снятие любого кейса — красный', () => {
    const fixtureCases = [
      ...LINE_FIXTURES,
      ...REGISTRY_FIXTURES,
      ...GATE_FIXTURES.map(([, , name]) => ({ name })),
    ];
    const problems = caseLineViolations('FIXTURE_LINE_BASELINE', FIXTURE_LINE_BASELINE, fixtureCases);
    assert.deepEqual(problems, [], `линия фикстур разошлась с таблицами:\n${problems.join('\n')}`);
  });

  it('реестр файлов включён по данным: сверен с содержимым docs/userdocs', () => {
    const problems = fileRegistryViolations(CONTROLLED_FILES, docFileNames());
    assert.deepEqual(problems, [], `реестр файлов разошёлся с каталогом:\n${problems.join('\n')}`);
  });

  it('файлы руководств не содержат проектных артефактов', () => {
    const violations: DocViolation[] = [];
    for (const file of docFileNames()) {
      const text = fs.readFileSync(path.join(USERDOCS_DIR, file), 'utf8');
      assertScanableDoc(file, text);
      violations.push(...docViolations(file, text));
    }
    assert.deepEqual(
      violations,
      [],
      `в файлах руководств найдены проектные артефакты ` +
        `(правило заказчика 12.12.2026, задача 5cbc26e0):\n${formatViolations(violations)}`,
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
const SELF_SOURCE_SKELETON_HASH = 'd4a5c0edf6ddbfb6';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'фикстуры помощника линий: пустая линия, снятый кейс и кейс вне линии красны', hash: '7c7bcd5d3053ed3c' },
  { name: 'фикстуры реестра файлов: пустота, обе стороны сверки и дубль красны', hash: 'a0f287731b2d6810' },
  { name: 'фикстуры гейта страницы: пусто и без заголовка — throw, заголовок — чисто', hash: '5b218e229c332156' },
  { name: 'самодоказательство: каждый позитив линии реально детектируется', hash: 'cf3d43bf37000cb5' },
  { name: 'самодоказательство: каждый негатив линии остаётся чистым', hash: '7ab09ec0e9b60f11' },
  { name: 'линия фикстурных кейсов не сокращается: снятие любого кейса — красный', hash: '4a6327e00c3397a9' },
  { name: 'реестр файлов включён по данным: сверен с содержимым docs/userdocs', hash: '4940fe9a905eea60' },
  { name: 'файлы руководств не содержат проектных артефактов', hash: '0e555c04fe5845be' },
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
