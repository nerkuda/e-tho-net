/**
 * Сторож соответствия групп вкладки «Упоминания» и ключей хранения весов
 * (ошибка e47ed4f3, ревизия 0.17.3 спецификации df62421a).
 *
 * Правило. У вкладки три сворачиваемые группы с каноническими id
 * (`links.backlinks`, `links.text-mentions`, `links.publications`), и веса
 * пропорциональной раскладки хранятся в L4 `ui_state.editor_list_heights`
 * ровно под этими ключами и в том же порядке — иначе высота одной группы
 * применяется к другой (исходная причина ошибки — расхождение ключей
 * `links.mentions`/`links.publications` с ключами применения). Прежний ключ
 * `links.mentions` не читается и не пишется; чтение и запись весов идут через
 * `getListClamp` и `saveGroupWeights`.
 *
 * Проверяется статически по коду `editor/links-tab.ts` и
 * `editor/links-layout.ts`:
 *  1. три `groupSection({ id: … })` дают канонический список id групп;
 *  2. массив `groupKeys` (ключи весов) равен канону и порядку групп, а массив
 *     `groups = [ … ]` собирает группы в порядке ключей (перестановка — мутация
 *     E16, иначе вес одной группы применяется к другой);
 *  3. в коде (без комментариев) обоих файлов нет `links.mentions`;
 *  4. `links-tab.ts` читает веса через `getListClamp(` и пишет через
 *     `saveGroupWeights(`;
 *  5. обвязка самого сторожа: счётчик проверок (`selfCheckAssertions`),
 *     Proxy-`assert`, проверка счётчика в цикле самопроверки и независимое
 *     чтение реальных источников в прямой сверке на месте
 *     (`selfWiringViolations`).
 *
 * Самопроверка (стандарт f36a5207). Логика — извлечённые чистые функции
 * (`extractGroupIds`, `extractGroupKeys`, `collectionViolations`,
 * `legacyKeyViolations`, `storageWiringViolations`, `linksKeysViolations`,
 * `assertionCountViolations`, `caseLineViolations`); фикстурные кейсы
 * `SELF_CHECK_CASES` с точными списками нарушений — по одному ассерту на
 * кейс; имена кейсов сверяются с линией `SELF_CHECK_BASELINE` двусторонне
 * (`caseLineViolations`), изолированные стороны линии («строка без кейса»,
 * «кейс без строки», «пустая линия») — отдельными кейсами; счётчик проверок
 * `selfCheckAssertions` (Proxy вокруг `assert`) с фикстурными якорями
 * «нулевое число проверок — красный» и «положительное — чисто». Прямая
 * проверка реальных источников читает файлы независимо от общего чтения
 * (`sharedSources`) и сверяет равенство; канон id дополнительно сверяется с
 * реальным источником. Якорный блок `self-source-anchors` с двумя взаимными
 * якорными `it` даёт `selfSourceAnchorSuite` (хеши всех `it` и скелета
 * файла); пересчёт — `npm run guard:anchors -- client/tests/guard-links-group-keys.test.ts`.
 *
 * Граница. Сторож статический: чистую раскладку держат `links-layout.test.ts`
 * и `links-tab-layout.test.ts`, поведение в живом GUI — сценарий стенда
 * `ui-probe.e47ed4f3-mentions-panel-heights`. Одновременное удаление кейса и
 * его строки в `SELF_CHECK_BASELINE` неотличимо от «так и было» — это
 * записанная граница только для пары «кейс + строка линии», а не для канона
 * групп: канон дополнительно удержан прямой сверкой с реальным источником.
 * Удаление якорного блока целиком или обоих якорных `it` при целых константах
 * краснит тест свежести якорей (`guard-anchors-fresh`,
 * `guard:anchors:check -- client`); сам сторож без блока якорей на это не
 * краснеет. Правка теста с полным пересчётом якорей штатным генератором —
 * открытая граница, вынесена заказчику (решение по стандарту f36a5207).
 */
import nodeAssert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { selfSourceAnchorSuite, stripSourceComments } from './guard-helpers.js';

/** Счётчик проверок: кейс самопроверки обязан выполнить хотя бы одну проверку. */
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

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const EDITOR_DIR = path.join(REPO_ROOT, 'client', 'src', 'renderer', 'editor');
const LINKS_TAB_FILE = path.join(EDITOR_DIR, 'links-tab.ts');
const LINKS_LAYOUT_FILE = path.join(EDITOR_DIR, 'links-layout.ts');
const SELF_FILE = path.join(REPO_ROOT, 'client', 'tests', 'guard-links-group-keys.test.ts');

/** Канонические id групп вкладки «Упоминания» и ключи их весов (0.17.3). */
export const EXPECTED_GROUP_IDS: readonly string[] = [
  'links.backlinks',
  'links.text-mentions',
  'links.publications',
];

/** Вид коллекции в сообщениях нарушений. */
export type GroupCollectionKind = 'group-id' | 'group-key';

/**
 * Извлекает id групп из вызовов `groupSection({ id: '…' })` (комментарии
 * вырезаны).
 */
export function extractGroupIds(source: string): string[] {
  const code = stripSourceComments(source);
  const ids: string[] = [];
  const re = /groupSection\(\s*\{\s*id:\s*['"]([^'"]+)['"]/g;
  for (const match of code.matchAll(re)) {
    if (match[1] !== undefined) ids.push(match[1]);
  }
  return ids;
}

/** Извлекает строковые элементы массива `groupKeys = [ … ]` (комментарии вырезаны). */
export function extractGroupKeys(source: string): string[] {
  const code = stripSourceComments(source);
  const match = /\bgroupKeys\s*=\s*\[([^\]]*)\]/.exec(code);
  if (match === null) return [];
  const keys: string[] = [];
  for (const item of (match[1] ?? '').matchAll(/['"]([^'"]+)['"]/g)) {
    if (item[1] !== undefined) keys.push(item[1]);
  }
  return keys;
}

/**
 * Извлекает id групп в порядке массива `groups = [ … ]`: имена переменных
 * сопоставляются с объявлениями `const имя = groupSection({ id: '…' })`
 * (комментарии вырезаны).
 */
export function extractGroupOrder(source: string): string[] {
  const code = stripSourceComments(source);
  const names = new Map<string, string>();
  const decl = /const\s+([A-Za-z_$][\w$]*)\s*=\s*groupSection\(\s*\{\s*id:\s*['"]([^'"]+)['"]/g;
  for (const match of code.matchAll(decl)) {
    if (match[1] !== undefined && match[2] !== undefined) names.set(match[1], match[2]);
  }
  const groups = /\bconst\s+groups\s*=\s*\[([^\]]*)\]/.exec(code);
  if (groups === null) return [];
  const order: string[] = [];
  for (const item of (groups[1] ?? '').matchAll(/[A-Za-z_$][\w$]*/g)) {
    const name = item[0];
    if (name !== undefined) order.push(names.get(name) ?? name);
  }
  return order;
}

/**
 * Сверка коллекции id/ключей с каноном: пустая линия, дубли, пропущенные,
 * чужие и перестановка — отдельные коды нарушений; совпадение — пусто.
 */
export function collectionViolations(
  kind: GroupCollectionKind,
  actual: readonly string[],
  expected: readonly string[],
): string[] {
  if (actual.length === 0) return [`${kind}:empty`];
  const violations: string[] = [];
  const seen = new Set<string>();
  const duplicates: string[] = [];
  for (const value of actual) {
    if (seen.has(value)) {
      if (!duplicates.includes(value)) duplicates.push(value);
    } else {
      seen.add(value);
    }
  }
  for (const value of duplicates) violations.push(`${kind}:duplicate:${value}`);
  for (const value of expected) {
    if (!seen.has(value)) violations.push(`${kind}:missing:${value}`);
  }
  for (const value of [...seen]) {
    if (!expected.includes(value)) violations.push(`${kind}:unknown:${value}`);
  }
  if (
    violations.length === 0 &&
    (actual.length !== expected.length || actual.some((value, index) => value !== expected[index]))
  ) {
    violations.push(`${kind}:order`);
  }
  return violations;
}

/** Нарушения запрета прежнего ключа `links.mentions` в коде (без комментариев). */
export function legacyKeyViolations(
  sources: readonly { id: string; source: string }[],
): string[] {
  const violations: string[] = [];
  for (const entry of sources) {
    const code = stripSourceComments(entry.source);
    if (/\blinks\.mentions\b/.test(code)) violations.push(`legacy-key:${entry.id}`);
  }
  return violations;
}

/** Проверяет, что чтение и запись весов подключены к групповым клампам. */
export function storageWiringViolations(source: string): string[] {
  const code = stripSourceComments(source);
  const violations: string[] = [];
  if (!/\bgetListClamp\s*\(/.test(code)) violations.push('storage:no-reader');
  if (!/\bsaveGroupWeights\s*\(/.test(code)) violations.push('storage:no-writer');
  return violations;
}

/** Полный набор нарушений сторожа по двум реальным исходникам. */
export function linksKeysViolations(input: { linksTab: string; layout: string }): string[] {
  const groupIds = extractGroupIds(input.linksTab);
  const groupKeys = extractGroupKeys(input.linksTab);
  const groupOrder = extractGroupOrder(input.linksTab);
  const orderViolations =
    groupOrder.length > 0 &&
    groupOrder.length === groupKeys.length &&
    groupOrder.every((id, index) => id === groupKeys[index])
      ? []
      : ['group-order:order'];
  return [
    ...collectionViolations('group-id', groupIds, EXPECTED_GROUP_IDS),
    ...collectionViolations('group-key', groupKeys, EXPECTED_GROUP_IDS),
    ...orderViolations,
    ...legacyKeyViolations([
      { id: 'links-tab.ts', source: input.linksTab },
      { id: 'links-layout.ts', source: input.layout },
    ]),
    ...storageWiringViolations(input.linksTab),
  ];
}

/** Нарушение «кейс самопроверки не выполнил ни одной проверки». */
export function assertionCountViolations(
  name: string,
  before: number,
  after: number,
): string[] {
  return after > before ? [] : [`кейс самопроверки «${name}» не выполнил ни одной проверки`];
}

/** Маркеры собственной обвязки сторожа: счётчик проверок и цикл самопроверки. */
const SELF_WIRING_PATTERNS: readonly { code: string; pattern: RegExp }[] = [
  { code: 'self-wiring:counter-declared', pattern: /let selfCheckAssertions\s*=\s*0;/ },
  {
    code: 'self-wiring:assert-proxy',
    pattern: /const assert: typeof nodeAssert = new Proxy\(nodeAssert,\s*\{/,
  },
  { code: 'self-wiring:counter-increment', pattern: /selfCheckAssertions \+= 1;/ },
  {
    code: 'self-wiring:snapshot-before-run',
    pattern:
      /for \(const probe of SELF_CHECK_CASES\) \{\s*const before = selfCheckAssertions;\s*try \{\s*probe\.run\(\);/,
  },
  {
    code: 'self-wiring:counter-check-in-loop',
    pattern:
      /const violations = assertionCountViolations\(probe\.name, before, selfCheckAssertions\);\s*assert\.deepEqual\(violations, \[\], violations\.join\('\\n'\)\);/,
  },
  {
    code: 'self-wiring:case-error-visible',
    pattern: /catch \(error\) \{\s*assert\.fail\(/,
  },
  {
    code: 'self-wiring:direct-read-tab',
    pattern: /^ {4}const directLinksTab = fs\.readFileSync\(LINKS_TAB_FILE, 'utf8'\);$/m,
  },
  {
    code: 'self-wiring:direct-read-layout',
    pattern: /^ {4}const directLayout = fs\.readFileSync\(LINKS_LAYOUT_FILE, 'utf8'\);$/m,
  },
];

/**
 * Проверяет, что счётчик проверок и его проверка в цикле самопроверки не
 * сняты: иначе пустое тело кейса остаётся зелёным при живом имени.
 */
export function selfWiringViolations(source: string): string[] {
  const violations: string[] = [];
  for (const entry of SELF_WIRING_PATTERNS) {
    if (!entry.pattern.test(source)) violations.push(entry.code);
  }
  return violations;
}

/** Минимальная фикстура обвязки сторожа для негативных кейсов самопроверки. */
function wiringFixture(): string {
  return [
    'let selfCheckAssertions = 0;',
    'const assert: typeof nodeAssert = new Proxy(nodeAssert, {',
    '  get() { selfCheckAssertions += 1; }',
    '});',
    'for (const probe of SELF_CHECK_CASES) {',
    '  const before = selfCheckAssertions;',
    '  try {',
    '    probe.run();',
    '  } catch (error) {',
    '    assert.fail("ошибка");',
    '  }',
    '  const violations = assertionCountViolations(probe.name, before, selfCheckAssertions);',
    "  assert.deepEqual(violations, [], violations.join('\\n'));",
    '}',
    `    const directLinksTab = fs.readFileSync(LINKS_TAB_FILE, 'utf8');`,
    `    const directLayout = fs.readFileSync(LINKS_LAYOUT_FILE, 'utf8');`,
  ].join('\n');
}

/** Двусторонняя сверка «таблица кейсов ↔ линия имён». */
export function caseLineViolations(
  lineName: string,
  baseline: readonly string[],
  cases: readonly { name: string }[],
): string[] {
  if (baseline.length === 0) return [`линия имён ${lineName} пуста`];
  const violations: string[] = [];
  const caseNames = cases.map((entry) => entry.name);
  for (const name of baseline) {
    if (!caseNames.includes(name)) violations.push(`строка линии без кейса: ${name}`);
  }
  for (const name of caseNames) {
    if (!baseline.includes(name)) violations.push(`кейс без строки линии: ${name}`);
  }
  return violations;
}

/** Общее чтение исходников (кешируется); прямая проверка читает файлы заново. */
let sharedCache: { linksTab: string; layout: string } | null = null;
function sharedSources(): { linksTab: string; layout: string } {
  sharedCache ??= {
    linksTab: fs.readFileSync(LINKS_TAB_FILE, 'utf8'),
    layout: fs.readFileSync(LINKS_LAYOUT_FILE, 'utf8'),
  };
  return sharedCache;
}

/** Фикстурный исходник links-tab.ts с управляемыми id, ключами и вызовами. */
function fixtureSource(options: {
  ids?: readonly string[];
  keys?: readonly string[] | null;
  groups?: readonly string[] | null;
  legacy?: boolean;
  reader?: boolean;
  writer?: boolean;
} = {}): string {
  const ids = options.ids ?? EXPECTED_GROUP_IDS;
  const chunks: string[] = [];
  const names = new Map<string, string>();
  ids.forEach((id, index) => {
    const name = `group${index}`;
    names.set(id, name);
    chunks.push(`const ${name} = groupSection({\n  id: '${id}',\n  title: 'x',\n});`);
  });
  if (options.groups !== null) {
    const order = options.groups ?? ids;
    chunks.push(`const groups = [${order.map((id) => names.get(id) ?? id).join(', ')}];`);
  }
  if (options.keys !== null) {
    const keys = options.keys ?? ids;
    chunks.push(`const groupKeys = [${keys.map((key) => `'${key}'`).join(', ')}];`);
  }
  if (options.reader !== false) chunks.push("const current = getListClamp('links.backlinks');");
  if (options.writer !== false) chunks.push('saveGroupWeights({ current: current ?? 100 });');
  if (options.legacy === true) chunks.push("const legacy = 'links.mentions';");
  return chunks.join('\n');
}

interface SelfCheckCase {
  name: string;
  run: () => void;
}

/** Имена кейсов самопроверки — сверяются с таблицей двусторонне. */
const SELF_CHECK_BASELINE: readonly string[] = [
  'extract: id групп из groupSection',
  'extract: без groupSection id пусто',
  'extract: ключи из groupKeys',
  'extract: без groupKeys пусто',
  'extract: порядок groups из имён groupSection',
  'extract: без groups порядок пуст',
  'collection: пустая линия группы красная',
  'collection: пустая линия ключей красная',
  'collection: дубль группы красный',
  'collection: дубль ключа красный',
  'collection: пропущенная группа красная',
  'collection: пропущенный ключ красный',
  'collection: чужая группа красная',
  'collection: чужой ключ красный',
  'collection: перестановка групп красная',
  'collection: перестановка ключей красная',
  'collection: канон группы и ключей чист',
  'legacy: прежний ключ в links-tab красный',
  'legacy: прежний ключ в links-layout красный',
  'legacy: упоминание в комментарии чисто',
  'storage: нет чтения getListClamp красный',
  'storage: нет записи saveGroupWeights красный',
  'storage: оба вызова есть чисто',
  'guard: полный набор нарушений собирается вместе',
  'guard: перестановка groups относительно groupKeys красная',
  'guard: канонический файл чист',
  'счётчик: нулевое число проверок красное',
  'счётчик: положительное число проверок чисто',
  'обвязка: собственный файл сторожа чист',
  'обвязка: снятый инкремент счётчика красный',
  'обвязка: снятая проверка счётчика в цикле красная',
  'обвязка: снятое объявление счётчика красное',
  'обвязка: снятый Proxy-assert красный',
  'обвязка: снятый снимок счётчика до кейса красный',
  'обвязка: скрытая ошибка кейса красная',
  'обвязка: снятое прямое чтение links-tab красное',
  'обвязка: снятое прямое чтение links-layout красное',
  'линия: строка линии без кейса красная',
  'линия: кейс без строки линии красный',
  'линия: пустая линия красная',
  'линия: совпадение линии и кейсов чисто',
];

const SELF_CHECK_CASES: readonly SelfCheckCase[] = [
  {
    name: 'extract: id групп из groupSection',
    run: () => {
      assert.deepEqual(extractGroupIds(fixtureSource()), [...EXPECTED_GROUP_IDS]);
    },
  },
  {
    name: 'extract: без groupSection id пусто',
    run: () => {
      assert.deepEqual(extractGroupIds('const x = 1;'), []);
    },
  },
  {
    name: 'extract: ключи из groupKeys',
    run: () => {
      assert.deepEqual(extractGroupKeys(fixtureSource()), [...EXPECTED_GROUP_IDS]);
    },
  },
  {
    name: 'extract: без groupKeys пусто',
    run: () => {
      assert.deepEqual(extractGroupKeys('const x = 1;'), []);
    },
  },
  {
    name: 'extract: порядок groups из имён groupSection',
    run: () => {
      assert.deepEqual(extractGroupOrder(fixtureSource()), [...EXPECTED_GROUP_IDS]);
    },
  },
  {
    name: 'extract: без groups порядок пуст',
    run: () => {
      assert.deepEqual(extractGroupOrder(fixtureSource({ groups: null })), []);
    },
  },
  {
    name: 'collection: пустая линия группы красная',
    run: () => {
      assert.deepEqual(collectionViolations('group-id', [], EXPECTED_GROUP_IDS), [
        'group-id:empty',
      ]);
    },
  },
  {
    name: 'collection: пустая линия ключей красная',
    run: () => {
      assert.deepEqual(collectionViolations('group-key', [], EXPECTED_GROUP_IDS), [
        'group-key:empty',
      ]);
    },
  },
  {
    name: 'collection: дубль группы красный',
    run: () => {
      assert.deepEqual(
        collectionViolations(
          'group-id',
          ['links.backlinks', 'links.backlinks', 'links.text-mentions', 'links.publications'],
          EXPECTED_GROUP_IDS,
        ),
        ['group-id:duplicate:links.backlinks'],
      );
    },
  },
  {
    name: 'collection: дубль ключа красный',
    run: () => {
      assert.deepEqual(
        collectionViolations(
          'group-key',
          ['links.backlinks', 'links.text-mentions', 'links.publications', 'links.publications'],
          EXPECTED_GROUP_IDS,
        ),
        ['group-key:duplicate:links.publications'],
      );
    },
  },
  {
    name: 'collection: пропущенная группа красная',
    run: () => {
      assert.deepEqual(
        collectionViolations('group-id', ['links.backlinks', 'links.text-mentions'], EXPECTED_GROUP_IDS),
        ['group-id:missing:links.publications'],
      );
    },
  },
  {
    name: 'collection: пропущенный ключ красный',
    run: () => {
      assert.deepEqual(
        collectionViolations('group-key', ['links.backlinks', 'links.text-mentions'], EXPECTED_GROUP_IDS),
        ['group-key:missing:links.publications'],
      );
    },
  },
  {
    name: 'collection: чужая группа красная',
    run: () => {
      assert.deepEqual(
        collectionViolations(
          'group-id',
          ['links.backlinks', 'links.text-mentions', 'links.other'],
          EXPECTED_GROUP_IDS,
        ),
        ['group-id:missing:links.publications', 'group-id:unknown:links.other'],
      );
    },
  },
  {
    name: 'collection: чужой ключ красный',
    run: () => {
      assert.deepEqual(
        collectionViolations(
          'group-key',
          ['links.backlinks', 'links.text-mentions', 'links.other'],
          EXPECTED_GROUP_IDS,
        ),
        ['group-key:missing:links.publications', 'group-key:unknown:links.other'],
      );
    },
  },
  {
    name: 'collection: перестановка групп красная',
    run: () => {
      assert.deepEqual(
        collectionViolations(
          'group-id',
          ['links.backlinks', 'links.publications', 'links.text-mentions'],
          EXPECTED_GROUP_IDS,
        ),
        ['group-id:order'],
      );
    },
  },
  {
    name: 'collection: перестановка ключей красная',
    run: () => {
      assert.deepEqual(
        collectionViolations(
          'group-key',
          ['links.backlinks', 'links.publications', 'links.text-mentions'],
          EXPECTED_GROUP_IDS,
        ),
        ['group-key:order'],
      );
    },
  },
  {
    name: 'collection: канон группы и ключей чист',
    run: () => {
      assert.deepEqual(
        {
          ids: collectionViolations('group-id', EXPECTED_GROUP_IDS, EXPECTED_GROUP_IDS),
          keys: collectionViolations('group-key', EXPECTED_GROUP_IDS, EXPECTED_GROUP_IDS),
        },
        { ids: [], keys: [] },
      );
    },
  },
  {
    name: 'legacy: прежний ключ в links-tab красный',
    run: () => {
      assert.deepEqual(
        legacyKeyViolations([{ id: 'links-tab.ts', source: "const legacy = 'links.mentions';" }]),
        ['legacy-key:links-tab.ts'],
      );
    },
  },
  {
    name: 'legacy: прежний ключ в links-layout красный',
    run: () => {
      assert.deepEqual(
        legacyKeyViolations([
          { id: 'links-tab.ts', source: "const x = 'links.backlinks';" },
          { id: 'links-layout.ts', source: "const legacy = 'links.mentions';" },
        ]),
        ['legacy-key:links-layout.ts'],
      );
    },
  },
  {
    name: 'legacy: упоминание в комментарии чисто',
    run: () => {
      assert.deepEqual(
        legacyKeyViolations([
          { id: 'links-tab.ts', source: "// links.mentions\nconst x = 'links.backlinks';" },
        ]),
        [],
      );
    },
  },
  {
    name: 'storage: нет чтения getListClamp красный',
    run: () => {
      assert.deepEqual(storageWiringViolations(fixtureSource({ reader: false })), [
        'storage:no-reader',
      ]);
    },
  },
  {
    name: 'storage: нет записи saveGroupWeights красный',
    run: () => {
      assert.deepEqual(storageWiringViolations(fixtureSource({ writer: false })), [
        'storage:no-writer',
      ]);
    },
  },
  {
    name: 'storage: оба вызова есть чисто',
    run: () => {
      assert.deepEqual(storageWiringViolations(fixtureSource()), []);
    },
  },
  {
    name: 'guard: полный набор нарушений собирается вместе',
    run: () => {
      assert.deepEqual(
        linksKeysViolations({
          linksTab: fixtureSource({
            ids: ['links.backlinks', 'links.text-mentions'],
            keys: ['links.backlinks', 'links.text-mentions', 'links.other'],
            legacy: true,
            writer: false,
          }),
          layout: 'const x = 1;',
        }),
        [
          'group-id:missing:links.publications',
          'group-key:missing:links.publications',
          'group-key:unknown:links.other',
          'group-order:order',
          'legacy-key:links-tab.ts',
          'storage:no-writer',
        ],
      );
    },
  },
  {
    name: 'guard: перестановка groups относительно groupKeys красная',
    run: () => {
      assert.deepEqual(
        linksKeysViolations({
          linksTab: fixtureSource({
            groups: ['links.backlinks', 'links.publications', 'links.text-mentions'],
          }),
          layout: 'const x = 1;',
        }),
        ['group-order:order'],
      );
    },
  },
  {
    name: 'guard: канонический файл чист',
    run: () => {
      assert.deepEqual(
        linksKeysViolations({ linksTab: fixtureSource(), layout: 'const x = 1;' }),
        [],
      );
    },
  },
  {
    name: 'счётчик: нулевое число проверок красное',
    run: () => {
      assert.deepEqual(assertionCountViolations('probe', 3, 3), [
        'кейс самопроверки «probe» не выполнил ни одной проверки',
      ]);
    },
  },
  {
    name: 'счётчик: положительное число проверок чисто',
    run: () => {
      assert.deepEqual(assertionCountViolations('probe', 3, 4), []);
    },
  },
  {
    name: 'обвязка: собственный файл сторожа чист',
    run: () => {
      assert.deepEqual(selfWiringViolations(fs.readFileSync(SELF_FILE, 'utf8')), []);
    },
  },
  {
    name: 'обвязка: снятый инкремент счётчика красный',
    run: () => {
      const source = wiringFixture().replace(
        'selfCheckAssertions += 1;',
        '/* removed */',
      );
      assert.deepEqual(selfWiringViolations(source), ['self-wiring:counter-increment']);
    },
  },
  {
    name: 'обвязка: снятая проверка счётчика в цикле красная',
    run: () => {
      const source = wiringFixture().replace(
        '  const violations = assertionCountViolations(probe.name, before, selfCheckAssertions);\n  assert.deepEqual(violations, [], violations.join(\'\\n\'));',
        '  /* removed */',
      );
      assert.deepEqual(selfWiringViolations(source), ['self-wiring:counter-check-in-loop']);
    },
  },
  {
    name: 'обвязка: снятое объявление счётчика красное',
    run: () => {
      const source = wiringFixture().replace('let selfCheckAssertions = 0;\n', '');
      assert.deepEqual(selfWiringViolations(source), ['self-wiring:counter-declared']);
    },
  },
  {
    name: 'обвязка: снятый Proxy-assert красный',
    run: () => {
      const source = wiringFixture().replace(
        'const assert: typeof nodeAssert = new Proxy(nodeAssert, {',
        'const assert = nodeAssert;',
      );
      assert.deepEqual(selfWiringViolations(source), ['self-wiring:assert-proxy']);
    },
  },
  {
    name: 'обвязка: снятый снимок счётчика до кейса красный',
    run: () => {
      const source = wiringFixture().replace('  const before = selfCheckAssertions;\n', '');
      assert.deepEqual(selfWiringViolations(source), ['self-wiring:snapshot-before-run']);
    },
  },
  {
    name: 'обвязка: скрытая ошибка кейса красная',
    run: () => {
      const source = wiringFixture().replace('    assert.fail("ошибка");\n', '');
      assert.deepEqual(selfWiringViolations(source), ['self-wiring:case-error-visible']);
    },
  },
  {
    name: 'обвязка: снятое прямое чтение links-tab красное',
    run: () => {
      const source = wiringFixture().replace(
        "    const directLinksTab = fs.readFileSync(LINKS_TAB_FILE, 'utf8');\n",
        '',
      );
      assert.deepEqual(selfWiringViolations(source), ['self-wiring:direct-read-tab']);
    },
  },
  {
    name: 'обвязка: снятое прямое чтение links-layout красное',
    run: () => {
      const source = wiringFixture().replace(
        "    const directLayout = fs.readFileSync(LINKS_LAYOUT_FILE, 'utf8');",
        '',
      );
      assert.deepEqual(selfWiringViolations(source), ['self-wiring:direct-read-layout']);
    },
  },
  {
    name: 'линия: строка линии без кейса красная',
    run: () => {
      assert.deepEqual(caseLineViolations('LINE', ['a', 'ghost'], [{ name: 'a' }]), [
        'строка линии без кейса: ghost',
      ]);
    },
  },
  {
    name: 'линия: кейс без строки линии красный',
    run: () => {
      assert.deepEqual(
        caseLineViolations('LINE', ['a'], [{ name: 'a' }, { name: 'ghost' }]),
        ['кейс без строки линии: ghost'],
      );
    },
  },
  {
    name: 'линия: пустая линия красная',
    run: () => {
      assert.deepEqual(caseLineViolations('LINE', [], []), ['линия имён LINE пуста']);
    },
  },
  {
    name: 'линия: совпадение линии и кейсов чисто',
    run: () => {
      assert.deepEqual(
        caseLineViolations('LINE', ['a', 'b'], [{ name: 'a' }, { name: 'b' }]),
        [],
      );
    },
  },
];

describe('guard: группы вкладки «Упоминания» и ключи весов (e47ed4f3)', () => {
  it('группы вкладки и ключи весов совпадают с каноном, прежнего ключа нет', () => {
    const shared = sharedSources();
    // Независимое чтение реальных файлов: подмена общего чтения фикстурой
    // ломает равенство и красит тест.
    const directLinksTab = fs.readFileSync(LINKS_TAB_FILE, 'utf8');
    const directLayout = fs.readFileSync(LINKS_LAYOUT_FILE, 'utf8');
    assert.equal(directLinksTab, shared.linksTab, 'общее чтение links-tab совпадает с прямым');
    assert.equal(directLayout, shared.layout, 'общее чтение links-layout совпадает с прямым');
    const violations = linksKeysViolations({ linksTab: directLinksTab, layout: directLayout });
    assert.deepEqual(violations, [], `нарушения сторожа:\n${violations.join('\n')}`);
    assert.deepEqual(
      extractGroupIds(directLinksTab),
      [...EXPECTED_GROUP_IDS],
      'реальные группы вкладки совпадают с каноном',
    );
    assert.deepEqual(
      extractGroupKeys(directLinksTab),
      [...EXPECTED_GROUP_IDS],
      'реальные ключи весов совпадают с каноном',
    );
  });

  it('самопроверка логики сторожа: фикстурные кейсы исполняются', () => {
    for (const probe of SELF_CHECK_CASES) {
      const before = selfCheckAssertions;
      try {
        probe.run();
      } catch (error) {
        assert.fail(`кейс самопроверки «${probe.name}»: ${(error as Error).message}`);
      }
      const violations = assertionCountViolations(probe.name, before, selfCheckAssertions);
      assert.deepEqual(violations, [], violations.join('\n'));
    }
  });

  it('мета: счётчик проверок подключён в цикле самопроверки', () => {
    const violations = selfWiringViolations(fs.readFileSync(SELF_FILE, 'utf8'));
    assert.deepEqual(violations, [], `обвязка сторожа нарушена:\n${violations.join('\n')}`);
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
});

/* self-source-anchors:start */
/**
 * Якорь самопроверки: полный текст каждого верхнеуровневого `it(...)` удержан
 * `SELF_SOURCE_ANCHORS`, остальной код — хешем скелета `SELF_SOURCE_SKELETON_HASH`
 * (пересчёт — `npm run guard:anchors -- <путь файла>`, свежесть —
 * `guard-anchors-fresh.test.ts`, два взаимных якорных `it` — `selfSourceAnchorSuite`).
 */
const SELF_SOURCE_SKELETON_HASH = '7c4cd7be51f5aacf';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'группы вкладки и ключи весов совпадают с каноном, прежнего ключа нет', hash: '44e0548e0144ff25' },
  { name: 'самопроверка логики сторожа: фикстурные кейсы исполняются', hash: '95f0a120ab356e7f' },
  { name: 'мета: счётчик проверок подключён в цикле самопроверки', hash: '793f186c319b2096' },
  { name: 'линия имён кейсов самопроверки совпадает с таблицей (двусторонняя)', hash: 'e2bd1ca42f46e233' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(
  import.meta.url,
  'guard-links-group-keys.test.ts',
  SELF_SOURCE_SKELETON_HASH,
  SELF_SOURCE_ANCHORS,
);
