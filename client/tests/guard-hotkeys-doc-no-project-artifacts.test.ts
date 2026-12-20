/**
 * Сторож: вывод генератора страницы «Горячие клавиши» не ссылается на
 * проектную документацию и иные артефакты проектирования и программирования
 * (правило заказчика 12.12.2026; ошибка 7b37c14b, карточка сторожа локалей
 * 04372ef3).
 *
 * Правило дословно: «В текстах для пользователей не должно быть никаких
 * указаний на проектную документацию или иные артефакты проектирования
 * и программирования!» Регресс, ради которого заведён сторож, — «(ADR
 * 3748f368)» в ru-преамбуле генератора: коммит 2572c948 убрал её, но ни один
 * тест не краснел при её возврате, а по стандарту f36a5207 «правило без
 * сторожа не считается введённым».
 *
 * Объект контроля — ровно вывод `buildHotkeysDoc(lang)` генератора
 * `client/scripts/gen-hotkeys-doc.mjs` для всех языков страницы (ru, en, zh):
 * преамбула, заголовки, таблицы и снимок покрытия. Классы маркеров — те же,
 * что у сторожа локалей, детекторы — общий модуль `project-artifacts.ts`:
 * `artifact-reference` (маркер проектного артефакта и hex-идентификатор
 * в одной строке, включая склейку «ADR717f04df»), `hex-identifier` (голый
 * hex ≥ 8 цифр), `doc-link` (`ui-spec`, `AGENTS.md`, `docs/`) и `code-path`
 * (путь к исходникам репозитория `client/…`/`server/src/…`, голый каталог
 * workspace `client/`/`server/`/`shared/`/`markdown/`/`tools/`, каталог
 * `installer/` или имя файла кода `.ts`/`.mjs`). Грануляция проверки —
 * строка страницы (единица, аналогичная значению локали): маркер и hex
 * из разных строк не складываются в нарушение.
 *
 * НЕ контролируется и намеренно не освобождается исключением:
 *  - якорь публикации `<a id="pub-...">` — он появляется в экспорте
 *    публикации, а не в выводе генератора, и в объект контроля не входит;
 *  - внутренние комментарии скрипта (шапка файла и ADR-пометки в тексте
 *    исходника) — в вывод не попадают, поэтому сканирование вывода их
 *    не видит по определению;
 *  - команды запуска установленной поставки (`node dist/cli.js`,
 *    `node dist/index.js`, `node server/dist/index.js`) — это не исходники:
 *    сегмент `dist` в `server/dist` и имя файла после `dist/` под
 *    `code-path` не попадают (исключение формы), негативы
 *    «operational-command» держат его явным.
 *
 * **Голые каталоги workspace (2026-12-12, доработка 5cbc26e0).** Детектор
 * ловит и голое имя каталога репозитория (`client/`, `server/`, `shared/`,
 * `markdown/`, `tools/`, `installer/`): на выводе генератора таких строк нет,
 * но форма общая с файлами руководств, где она была утечкой (`install.md:74`).
 * Регистр учитывается — «Markdown/HTML» остаётся форматом.
 *
 * **Пути к коду — решение заказчика 12.12.2026.** «Пути к коду
 * в пользовательских руководствах чистить»: преамбулы ru/en/zh больше
 * не называют `action-registry.ts` и `gen-hotkeys-doc.mjs`, а прежние
 * негативы `code-paths-ru`/`code-paths-en` стали позитивами. Правило
 * с этого дня действует и на сторож локалей — оно живёт в общем детекторе.
 *
 * **Самопроверка.** Логика — чистые функции `documentViolations`,
 * `langRegistryViolations`, `caseLineViolations`; фикстуры «должно краснить»
 * и «должно быть чисто» — таблицами. Каждая проверочная ветка удержана
 * кейсом, который краснеет именно на ней:
 *  - `artifact-reference` — позитив «adr-preamble-ru» (реальная мутация
 *    верификатора: возврат «(ADR 3748f368)» в ru-преамбулу), «adr-glued-hex»
 *    (склейка без разделителя), маркеры ru/en/zh с hex;
 *  - `hex-identifier` — позитивы «bare-hex-8», «bare-hex-40» и
 *    «task-glued-hex» (склейка маркер+hex, где латинский маркер не имеет
 *    границы, но голый hex ловится);
 *  - `doc-link` — позитивы `docs`/`AGENTS.md`/`ui-spec`;
 *  - `code-path` — позитивы «code-path-preamble-ru» (реальная мутация:
 *    возврат прежней преамбулы с путями), «code-path-preamble-en»,
 *    «code-path-bare-file» (голое имя `zh.ts`) и «code-path-server-src»
 *    (`server/src/update`); негативы «operational-command» держат команды
 *    поставки чистыми;
 *  - обычные слова и доменные термины («federation», «Список задач»,
 *    `task-row`) — негативы: маркер без идентификатора нарушением не считается;
 *  - реестр языков — `langRegistryViolations` и таблица фикстур: пустой
 *    реестр, язык генератора без контроля, язык контроля без вывода
 *    генератора и согласованная пара — каждый кейс отдельный;
 *  - вакуумный прогон — гейт `assertScanablePage` и его фикстуры: пустой
 *    вывод и вывод без таблиц («это не страница») бросают, каждый со своим
 *    сообщением, поэтому отключение любой из двух проверок гейта краснит
 *    соответствующий кейс; страница с таблицами проходит.
 * Линии включения (позитивы, негативы) держатся двумя сторонами: каждая
 * строка линии обязана иметь кейс, каждый кейс — строку линии; пустая
 * линия — красный тест. Реестр контролируемых языков — не линия-снимок:
 * `CONTROLLED_LANGS` сверяется с `HOTKEYS_LANGS` генератора в обе стороны
 * (`langRegistryViolations`; пустой реестр — красный). Сами таблицы фикстур
 * удержаны линией `FIXTURE_LINE_BASELINE`. Снятие правила, позитива,
 * негатива, записи реестра, строки любой таблицы фикстур, отключение или
 * ослабление любой проверочной ветки краснит прогон. Одновременное удаление
 * строки линии и строки данных краснит якорь скелета и тексты `it`.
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
import { describe, it } from 'node:test';
import fs from 'node:fs';

import { findProjectArtifactViolations } from './project-artifacts.js';
import {
  selfSourceAnchorHash,
  selfSourceAnchorsViolations,
  selfSourceSkeletonHash,
  selfSourceSkeletonViolations,
} from './guard-helpers.js';

const { HOTKEYS_LANGS, buildHotkeysDoc } = await import('../scripts/gen-hotkeys-doc.mjs');

/** Языки, страницы которых сторожа обязан контролировать: все языки вывода генератора. */
const CONTROLLED_LANGS: readonly string[] = ['ru', 'en', 'zh'];

/** Одно нарушение в выводе генератора: язык, строка страницы, правило и текст строки. */
interface DocumentViolation {
  /** Язык страницы. */
  lang: string;
  /** Номер строки страницы (с 1). */
  line: number;
  /** Имя правила из `findProjectArtifactViolations`. */
  rule: string;
  /** Текст строки с нарушением (обрезан по краям). */
  value: string;
}

/**
 * Нарушения в выводе генератора: строка страницы — единица проверки, как
 * значение локали в стороже `guard-locale-no-project-artifacts.test.ts`.
 */
function documentViolations(lang: string, text: string): DocumentViolation[] {
  const violations: DocumentViolation[] = [];
  text.split('\n').forEach((line, index) => {
    for (const rule of findProjectArtifactViolations(line)) {
      violations.push({ lang, line: index + 1, rule, value: line.trim() });
    }
  });
  return violations;
}

/**
 * Гейт против вакуумного прогона: пустой вывод сканировался бы «чисто», и
 * сторож молча выключался бы вместе с генератором.
 */
function assertScanablePage(lang: string, text: string): void {
  assert.ok(text.trim() !== '', `${lang}: вывод генератора пуст — сканировать нечего`);
  assert.ok(text.includes('|'), `${lang}: в выводе нет таблиц — это не страница «Горячие клавиши»`);
}

/**
 * Реестр контролируемых языков включён по данным: сверяется с `HOTKEYS_LANGS`
 * генератора в обе стороны. Новый язык вывода краснит тест (его страница не
 * контролируется), снятый — тоже (сторож зовёт язык, которого генератор не
 * выводит). Пустой реестр — красный: проверка не сокращается до нуля.
 */
function langRegistryViolations(
  controlled: readonly string[],
  generated: readonly string[],
): string[] {
  if (controlled.length === 0) {
    return ['реестр контролируемых языков пуст — проверка не сокращается до нуля'];
  }
  return [
    ...generated
      .filter((lang) => !controlled.includes(lang))
      .map((lang) => `язык ${lang} есть у генератора, но его страница не контролируется`),
    ...controlled
      .filter((lang) => !generated.includes(lang))
      .map((lang) => `сторож контролирует язык ${lang}, а генератор его страницы не выводит`),
  ];
}

/**
 * Расхождения линии кейсов с таблицей: пустая линия, снятый кейс и кейс вне
 * линии. Проверка двусторонняя: линия — снимок таблицы, поэтому её строка
 * не сокращается молча, а новый кейс заводится вместе со строкой линии.
 * Образец — `guard-locale-no-project-artifacts.test.ts`.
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

/** Реальная страница ru: база позитивов-мутаций и проверки чистых строк. */
const RU_DOC = buildHotkeysDoc('ru');

/**
 * Позитив самопроверки: текст страницы, ожидаемые правила и имя строки
 * в линии `POSITIVE_BASELINE`. Позитивы собраны на реальной ru-странице:
 * первый кейс возвращает «(ADR 3748f368)» в преамбулу — ровно мутацию
 * верификатора, на которой прежние тесты оставались зелёными.
 */
type PositiveCase = readonly [text: string, rules: readonly string[], name: string];

/** Позитивы — на каждое правило и на мутации верификатора (ADR, склейка, языки). */
const POSITIVE_CASES: readonly PositiveCase[] = [
  [
    RU_DOC.replace('# Горячие клавиши', '# Горячие клавиши\n\n(ADR 3748f368)'),
    ['artifact-reference'],
    'adr-preamble-ru',
  ],
  [`${RU_DOC}\nADR717f04df`, ['artifact-reference'], 'adr-glued-hex'],
  ['Создана задача 968b24e4', ['artifact-reference'], 'task-ru-hex'],
  ['See task 968b24e4', ['artifact-reference'], 'task-en-hex'],
  ['任务 968b24e4', ['artifact-reference'], 'task-zh-hex'],
  ['See issue 9bdf8ce3', ['artifact-reference'], 'issue-en-hex'],
  ['规范 0e5ff1c6', ['artifact-reference'], 'spec-zh-hex'],
  ['реестр 717f04df', ['hex-identifier'], 'bare-hex-8'],
  ['92a658a14686461a516b1485dae6a2ba3986fb2f', ['hex-identifier'], 'bare-hex-40'],
  ['task968b24e4', ['hex-identifier'], 'task-glued-hex'],
  ['см. docs/userdocs/hotkeys.md', ['doc-link'], 'docs-link'],
  ['правила в AGENTS.md', ['doc-link'], 'agents-link'],
  ['см. ui-spec', ['doc-link'], 'ui-spec-link'],
  [
    RU_DOC.replace(
      'Сгенерировано из реестра действий клиента.',
      'Сгенерировано из реестра действий клиента ' +
        '(`client/src/renderer/lib/action-registry.ts`) скриптом `client/scripts/gen-hotkeys-doc.mjs`.',
    ),
    ['code-path'],
    'code-path-preamble-ru',
  ],
  [
    'Generated from the client action registry (`client/src/renderer/lib/action-registry.ts`) ' +
      'by `client/scripts/gen-hotkeys-doc.mjs`.',
    ['code-path'],
    'code-path-preamble-en',
  ],
  ['файл zh.ts', ['code-path'], 'code-path-bare-file'],
  ['модуль server/src/update', ['code-path'], 'code-path-server-src'],
];

/** Линия позитивов: снятый кейс краснит тест, линия не сокращается до нуля. */
const POSITIVE_BASELINE: readonly string[] = [
  'adr-preamble-ru',
  'adr-glued-hex',
  'task-ru-hex',
  'task-en-hex',
  'task-zh-hex',
  'issue-en-hex',
  'spec-zh-hex',
  'bare-hex-8',
  'bare-hex-40',
  'task-glued-hex',
  'docs-link',
  'agents-link',
  'ui-spec-link',
  'code-path-preamble-ru',
  'code-path-preamble-en',
  'code-path-bare-file',
  'code-path-server-src',
];

/** Негатив самопроверки: текст, который обязан остаться чистым, и имя строки в линии. */
type NegativeCase = readonly [text: string, name: string];

/**
 * Негативы — штатные строки страницы: доменные термины, id действий и
 * команды запуска установленной поставки. Маркер без идентификатора и
 * обычные слова нарушением не считаются; пути к файлам кода с 12.12.2026
 * краснят сторож (позитивы `code-path-*`), а команды поставки остаются
 * чистыми.
 */
const NEGATIVE_CASES: readonly NegativeCase[] = [
  ['federation', 'latin-word'],
  ['| `Ctrl+Shift+9` | Список задач |', 'marker-ru-without-hex'],
  ['## Строка задачи `task-row`', 'scope-row-ru'],
  ['| Строка задачи | `task-row` | `action.scope.taskRow` | 2 | 0 |', 'coverage-row-ru'],
  ['## Task row `task-row`', 'scope-row-en'],
  ['任务行 `task-row`', 'scope-row-zh'],
  ['Запуск: node dist/cli.js init', 'operational-command'],
  ['Обычный процесс: node server/dist/index.js', 'operational-command-server-dist'],
  ['ADR', 'adr-alone'],
  ['коммит', 'commit-alone'],
  ['специальный режим', 'special-mode'],
  ['Подробнее в docs', 'docs-bare-word'],
];

/** Линия негативов: снятый негатив краснит тест, линия не сокращается до нуля. */
const NEGATIVE_BASELINE: readonly string[] = [
  'latin-word',
  'marker-ru-without-hex',
  'scope-row-ru',
  'coverage-row-ru',
  'scope-row-en',
  'scope-row-zh',
  'operational-command',
  'operational-command-server-dist',
  'adr-alone',
  'commit-alone',
  'special-mode',
  'docs-bare-word',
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

/** Фикстурный кейс самопроверки реестра языков. */
interface LangFixtureCase {
  /** Имя кейса таблицы. */
  name: string;
  /** Ожидаемый вердикт: красный или чистый. */
  expected: 'red' | 'clean';
  /** Реестр кейса. */
  controlled: readonly string[];
  /** Языки генератора в кейсе. */
  generated: readonly string[];
}

/** Фикстуры `langRegistryViolations`: пустота, обе стороны сверки и согласованная пара. */
const LANG_FIXTURES: readonly LangFixtureCase[] = [
  { name: 'empty-registry', expected: 'red', controlled: [], generated: ['ru'] },
  // Пустой реестр БЕЗ языков генератора: держит пустую ветку помощника.
  // С непустым `generated` (кейс выше) пустота краснеет и за счёт второй
  // стороны сверки, поэтому отключение пустой ветки оставалось бы зелёным.
  { name: 'empty-registry-no-languages', expected: 'red', controlled: [], generated: [] },
  { name: 'language-outside-control', expected: 'red', controlled: ['ru'], generated: ['ru', 'en'] },
  { name: 'controlled-language-not-generated', expected: 'red', controlled: ['ru', 'en'], generated: ['ru'] },
  { name: 'registry-matches-generator', expected: 'clean', controlled: ['ru'], generated: ['ru'] },
];

/** Фикстурный кейс самопроверки гейта страницы: текст, ожидаемое сообщение (`null` — чисто) и имя. */
type GateFixtureCase = readonly [text: string, expected: RegExp | null, name: string];

/**
 * Фикстуры `assertScanablePage`: пустая страница и страница без таблиц
 * обязаны бросить — каждая со своим сообщением, поэтому отключение любой
 * из двух проверок гейта видно отдельным кейсом; страница с таблицей
 * проходит. Без этих кейсов гейт можно было бы заменить на `void text;`,
 * и сторож молча выключился бы вместе с генератором.
 */
const GATE_FIXTURES: readonly GateFixtureCase[] = [
  ['   \n\t\n', /вывод генератора пуст/, 'gate-empty-page'],
  ['# Горячие клавиши\n\nПросто текст без таблиц.', /в выводе нет таблиц/, 'gate-no-table'],
  ['| `Ctrl+A` | Выбрать всё |\n| --- | --- |', null, 'gate-table-present'],
];

/**
 * Линия фикстурных кейсов всех таблиц (`LINE_FIXTURES`, `LANG_FIXTURES`,
 * `GATE_FIXTURES`): снятие любого фикстурного кейса краснит тест. Сверка
 * по образцу `guard-scenario-language-lookup` (`FIXTURE_LINE_BASELINE`).
 */
const FIXTURE_LINE_BASELINE: readonly string[] = [
  'empty-line',
  'empty-line-no-cases',
  'case-removed',
  'case-outside-line',
  'line-matches-cases',
  'empty-registry',
  'empty-registry-no-languages',
  'language-outside-control',
  'controlled-language-not-generated',
  'registry-matches-generator',
  'gate-empty-page',
  'gate-no-table',
  'gate-table-present',
];

/** Человекочитаемый список нарушений для сообщения assert. */
function formatViolations(violations: readonly DocumentViolation[]): string {
  return violations.map((v) => `${v.lang}:${v.line} [${v.rule}] ${v.value}`).join('\n');
}

describe('сторож: страница «Горячие клавиши» без проектных артефактов', () => {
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

  it('фикстуры реестра языков: пустота и обе стороны сверки красны', () => {
    for (const fixture of LANG_FIXTURES) {
      const problems = langRegistryViolations(fixture.controlled, fixture.generated);
      assert.equal(
        problems.length > 0,
        fixture.expected === 'red',
        `кейс «${fixture.name}»: ожидался ${fixture.expected}, получено [${problems.join('; ')}]`,
      );
    }
  });

  it('фикстуры гейта пустой страницы: пусто и без таблиц — throw, таблица — чисто', () => {
    for (const [text, expected, name] of GATE_FIXTURES) {
      const probe = () => assertScanablePage('fixture', text);
      if (expected === null) {
        assert.doesNotThrow(probe, `кейс «${name}»: чистая страница отброшена гейтом`);
      } else {
        assert.throws(probe, expected, `кейс «${name}»: гейт не поймал непригодную страницу`);
      }
    }
  });

  it('самодоказательство: каждый позитив линии реально детектируется', () => {
    for (const [text, expected, name] of POSITIVE_CASES) {
      assert.deepEqual(
        documentViolations('fixture', text).map((violation) => violation.rule),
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
  });

  it('самодоказательство: негативы линии остаются чистыми', () => {
    for (const [text, name] of NEGATIVE_CASES) {
      assert.deepEqual(
        documentViolations('fixture', text).map((violation) => violation.rule),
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
      ...LANG_FIXTURES,
      ...GATE_FIXTURES.map(([, , name]) => ({ name })),
    ].map(({ name }) => ({ name }));
    const problems = caseLineViolations('FIXTURE_LINE_BASELINE', FIXTURE_LINE_BASELINE, fixtureCases);
    assert.deepEqual(problems, [], `линия фикстур разошлась с таблицами:\n${problems.join('\n')}`);
  });

  it('реестр языков включён по данным: контролируются ровно языки генератора', () => {
    // Реестр языков — не линия-снимок: его сверка с `HOTKEYS_LANGS` уже
    // двусторонняя (язык генератора без контроля и контроль без вывода
    // генератора), поэтому производной от него же линии не заводится.
    const problems = langRegistryViolations(CONTROLLED_LANGS, HOTKEYS_LANGS);
    assert.deepEqual(problems, [], `реестр языков разошёлся с генератором:\n${problems.join('\n')}`);
  });

  it('вывод генератора на ru, en и zh не содержит проектных артефактов', () => {
    const violations: DocumentViolation[] = [];
    for (const lang of CONTROLLED_LANGS) {
      const doc = buildHotkeysDoc(lang);
      assertScanablePage(lang, doc);
      violations.push(...documentViolations(lang, doc));
    }
    assert.deepEqual(
      violations,
      [],
      `в странице «Горячие клавиши» найдены проектные артефакты ` +
        `(правило заказчика 12.12.2026, ошибка 7b37c14b):\n${formatViolations(violations)}`,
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
const SELF_SOURCE_SKELETON_HASH = '3376014e01bbd986';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'фикстуры помощника линий: пустая линия, снятый кейс и кейс вне линии красны', hash: '7c7bcd5d3053ed3c' },
  { name: 'фикстуры реестра языков: пустота и обе стороны сверки красны', hash: '2ff044b4d274b3fa' },
  { name: 'фикстуры гейта пустой страницы: пусто и без таблиц — throw, таблица — чисто', hash: 'fcde4f920fc0b941' },
  { name: 'самодоказательство: каждый позитив линии реально детектируется', hash: 'e5133e87c06aed8e' },
  { name: 'самодоказательство: негативы линии остаются чистыми', hash: '7c567d79cfc098ca' },
  { name: 'линия фикстурных кейсов не сокращается: снятие любого кейса — красный', hash: 'ea4a75562d8bbf74' },
  { name: 'реестр языков включён по данным: контролируются ровно языки генератора', hash: 'eb9a23939811d103' },
  { name: 'вывод генератора на ru, en и zh не содержит проектных артефактов', hash: '63f095c6cea7d68c' },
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
