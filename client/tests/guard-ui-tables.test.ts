/**
 * Сторож единого табличного компонента `lib/ui` (задача dad2b029, требование
 * 93115633 «Единый табличный компонент списков», техпроект 78398ec5,
 * ADR 03eb2c61).
 *
 * Правило: любой список в клиенте — таблица единого фасада `lib/ui/table.ts`
 * (`createTable`). Самодельная сборка таблиц (`<table>`/`thead`/`tbody`/`tr`/
 * `th`/`td` через `el(...)`/`createElement(...)`, сырой HTML `<table>` или
 * собственный хелпер `createTable`) в рендерере вне `lib/ui` запрещена.
 *
 * **Allow-края (инвентарь 3fc7c54d, 12 файлов ручных таблиц).** Это
 * существующие списки на самодельных таблицах. Перевод по задачам этапа 2:
 *   • Z4 (ada14160) — общий список свойств `lib/property-list.ts` переведён
 *     (запись снята) — им пользуются и менеджер свойств, и пикер типа;
 *   • Z5 (ae76b75e) — списочные экраны: `screens/activity/activity.ts` (лента и
 *     снимок события) и `admin/admin.ts` (участники/сети/аудит) переведены,
 *     записи сняты; `trash.ts` и `lib/saved-filter-bar.ts` — на `<div>`-списках,
 *     сторожем не покрывались, тоже переведены на фасад.
 *
 * `screens/chronicle/chronicle.ts` из Z5 была выведена (клавиатура по
 * колонкам/чипам, DnD чипов, управляемая сортировка). Расширение фасада
 * (задача 20ac6917) дало режим ячеек (`nav: 'cell'`), управляемую сортировку и
 * маркер строки ячейки для DnD — хроника переведена, запись снята.
 *
 * Записи `screens/property-manager.ts` и `screens/type-manager.ts` НЕ снимаются
 * в Z4: в этих файлах ручные таблицы принадлежат частям, которые в объём Z4 не
 * входят — таблицам-привязкам внутри редактора свойства/типа. Деревья типов из
 * этих файлов уже переведены на единый компонент `lib/ui/tree.ts` (Z7,
 * d1c15a2d) — `type-manager` (типы мыслей) и `property-manager` (диалог «Типы
 * связей»); остаются только редакторские таблицы-привязки, поэтому записи
 * файлов сохраняются. Их плоские списки (список «Свойства» и пикер «Добавить
 * свойство») идут через общий `lib/property-list.ts` на фасаде.
 *
 * `selection/dialogs.ts` — форма-грид значений свойств выделения (редакторы в
 * ячейках), а не список данных; на табличный фасад не переводится (решение
 * оркестратора). Остальные файлы (`editor/properties.ts`,
 * `editor/chrono-tab.ts`, `screens/settings-logs.ts`,
 * `screens/workspace-menus.ts`, `screens/thought-type/views-tab.ts`) в объём
 * Z4/Z5 не входят — их таблицы остаются как есть до профильных задач.
 *
 * **Редакция задачи 0a1a2414 (C2, требование 0dddd939).** Хвост этапа 2:
 * редакторные ФОРМЫ-ГРИДЫ приводятся к единому виду по токенам, но на
 * табличный фасад НЕ переводятся (это формы ввода, а не списки данных —
 * граница задачи). Записи `LEGACY_TABLE_FILES` поэтому не снимаются: в каждом
 * из этих файлов `<table>` остаётся формой-гридом. Общий вид форм-гридов задан
 * у класса `.table-list` в `styles.css` (шапка, плотность строк, границы,
 * состояния `:hover`/текущей — по токенам, в семействе `.ui-table`); записи
 * ниже помечены «форма-грид, унифицирован по токенам». Снимать запись можно
 * только когда из файла уйдут ВСЕ самодельные `<table>` (перевод списка на
 * `createTable`).
 *
 * **Редакция ошибки 3ebd988f.** Таблица фасада в обёртке `.admin-table-wrap`
 * получает ограниченную высоту: обёртка с `.ui-table` — flex-колонка
 * (`:has(> .ui-table)`), таблица тянется на её высоту, и прокручивает
 * единственная полоса — внутри сетки. Без этого вендорская сетка держит
 * `:host { height: 400px }` поверх потолка `max-height` обёртки: две полосы
 * прокрутки и петля перераскладки по атрибуту `overflow` Vaadin. Правило
 * читается из реального `styles/dialogs.css` независимо; фикстуры
 * «должно краснить» и «должно быть чисто» — в таблице `SELF_CHECK_CASES`.
 *
 * Самопроверка (стандарт f36a5207). Логика сторожа — чистые функции `rules`,
 * `flexWrapperRuleViolations`, `caseLineViolations`,
 * `assertionCountViolations`, `positiveCheckViolations`. Таблица
 * `SELF_CHECK_CASES` держит по кейсу на каждое правило и помощник: каждый
 * кейс — один ассерт, счётчик `selfCheckAssertions` (Proxy над `assert`)
 * требует «число проверок > 0» на кейс, его нулевой якорь — отдельный
 * фикстурный кейс. Линия `SELF_CHECK_BASELINE` — двусторонний снимок имён
 * кейсов (`caseLineViolations`): пустая линия, строка без кейса и кейс вне
 * линии — красный. Позитивы-мета (`GUARD_POSITIVE_CHECKS`,
 * `GUARD_POSITIVE_BASELINE`, `positiveCheckViolations` по тексту `SELF_FILE`
 * ищут объявления счётчика, цикл самопроверки, вызовы непустоты линий и
 * якорные `it`). Якорный блок `self-source-anchors` держит полный текст
 * каждого `it` (`SELF_SOURCE_ANCHORS`) и скелет файла
 * (`SELF_SOURCE_SKELETON_HASH`); пара взаимных якорных `it` ловит снятие
 * любого из них и подмену собственного чтения.
 *
 * Границы самопроверки (точный список; пересчёт —
 * `npm run guard:anchors -- client/tests/guard-ui-tables.test.ts`, проверка
 * без записи — `npm run guard:anchors:check -- ...`; свежесть якорей стережёт
 * `guard-anchors-fresh.test.ts`):
 *  1. Удаление якорного блока целиком (`self-source-anchors:start`…`end`) или
 *     обоих якорных `it` при целых константах — красный: позитивы-мета
 *     `GUARD_POSITIVE_CHECKS` «якорь: прямой it якорей удерживается» и
 *     «якорь: взаимный it якорей удерживается» ищут их в тексте `SELF_FILE`
 *     (`positiveCheckViolations`). Открытая граница одна — пункт 2.
 *  2. Правка теста с полным пересчётом обоих хешей штатным генератором
 *     (включая подмену источника/чтения с пересчётом) — открытая граница,
 *     вынесена заказчику (решение по стандарту `f36a5207`).
 *  3. `fs.statSync`-сверка сравнивает длину, а не содержимое: подмена чтения
 *     собственного файла копией-фикстурой той же длины ею не ловится.
 *  4. Одновременное удаление строки `SELF_CHECK_BASELINE` и кейса таблицы
 *     отличимо только якорным блоком; у пары «кейс + строка линии» иной
 *     защиты нет.
 *
 * Сторож входит в обычный прогон `npm -w @etn/client test`.
 */

import nodeAssert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';

import {
  assertGuardClean,
  collectViolations,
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

const SELF_FILE = fileURLToPath(import.meta.url);
const CLIENT_ROOT = path.resolve(path.dirname(SELF_FILE), '..');
const RENDERER_ROOT = path.join(CLIENT_ROOT, 'src', 'renderer');
const DIALOGS_CSS_REL = 'styles/dialogs.css';

/** Прямое чтение реального источника: сверяется с общим снимком на равенство. */
function readDialogsCss(): string {
  return fs.readFileSync(path.join(RENDERER_ROOT, DIALOGS_CSS_REL), 'utf8');
}

/** Общий снимок dialogs.css: база фикстурных и реальных проверок. */
const DIALOGS_CSS = readDialogsCss();

/**
 * Легаси-файлы с ручными таблицами-ФОРМАМИ. Все они унифицированы по токенам
 * (задача 0a1a2414): `<table>` остаётся формой-гридом, на фасад не переведён,
 * поэтому запись сохранена и помечена.
 */
const LEGACY_TABLE_FILES = new Set([
  // Форма-грид, унифицирован по токенам: таблицы-привязки редактора свойства
  // (деревья типов уже на `lib/ui/tree.ts`, Z7 d1c15a2d).
  'screens/property-manager.ts',
  // Форма-грид, унифицирован по токенам: привязки свойств редактора типа.
  'screens/type-manager.ts',
  // Форма-грид, унифицирован по токенам: таблицы вкладок свойств редактора.
  'editor/properties.ts',
  // Форма-грид, унифицирован по токенам: таблица вкладки хроники.
  'editor/chrono-tab.ts',
  // Форма-грид/список, унифицирован по токенам: файлы журнала сервера.
  'screens/settings-logs.ts',
  // Форма-грид/список, унифицирован по токенам: участники сети.
  'screens/workspace-menus.ts',
  // Форма-грид/список, унифицирован по токенам: отборы типа мысли.
  'screens/thought-type/views-tab.ts',
  // Форма-грид значений свойств выделения (редакторы в ячейках), а не список
  // данных; унифицирован по токенам, на табличный фасад не переводится.
  'selection/dialogs.ts',
]);

/** Строка — комментарий? (имена тегов в пояснениях допустимы). */
function isComment(line: string): boolean {
  const t = line.trim();
  return t.startsWith('//') || t.startsWith('*') || t.startsWith('/*');
}

function rules(): GuardRule[] {
  const include = (rel: string): boolean => !rel.startsWith('lib/ui/');
  const allow = (rel: string, line: string): boolean => isComment(line) || LEGACY_TABLE_FILES.has(rel);
  return [
    {
      name: 'no-manual-table-elements',
      description:
        'Таблицы (`table`/`thead`/`tbody`/`tr`/`th`/`td`) собирает единый ' +
        'фасад lib/ui/table.ts (`createTable`), а не разметка вручную.',
      pattern: /el\(\s*['"](?:table|thead|tbody|tr|th|td)['"]/,
      include,
      allow,
    },
    {
      name: 'no-raw-create-element-table',
      description:
        'Табличные элементы создаются не через createElement в обход ' +
        'фасада lib/ui/table.ts.',
      pattern: /createElement\(\s*['"](?:table|thead|tbody|tr|th|td)['"]/,
      include,
      allow,
    },
    {
      name: 'no-raw-html-table',
      description: 'Сырой HTML `<table>` запрещён — список собирает lib/ui/table.ts.',
      pattern: /<table[\s>]/,
      include,
      allow,
    },
    {
      name: 'no-competing-create-table',
      description:
        'Собственный хелпер `createTable` запрещён — единый сборщик ' +
        'существует в lib/ui/table.ts.',
      pattern: /(?:export\s+)?function\s+createTable\b/,
      include,
      allow,
    },
  ];
}

/** Прогоняет правила таблиц по фикстурным файлам во временном каталоге. */
function rulesViolationsOf(files: Record<string, string>): GuardViolation[] {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-guard-table-'));
  try {
    for (const [name, content] of Object.entries(files)) {
      fs.writeFileSync(path.join(dir, name), content, 'utf8');
    }
    return collectViolations(dir, rules(), { extensions: ['.ts'] });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Правило ошибки 3ebd988f: `.admin-table-wrap:has(> .ui-table)` — flex-колонка.
 * Комментарии сняты; нужны точный селектор и оба объявления в его блоке.
 */
const FLEX_WRAPPER_RULE =
  /\.admin-table-wrap:has\(\s*>\s*\.ui-table\s*\)\s*\{(?=[^}]*\bdisplay:\s*flex\b)(?=[^}]*\bflex-direction:\s*column\b)/s;

/** Чистая проверка правила: пусто — правило на месте. */
function flexWrapperRuleViolations(css: string): string[] {
  const code = css.replace(/\/\*[\s\S]*?\*\//g, ' ');
  if (FLEX_WRAPPER_RULE.test(code)) return [];
  return [
    'в styles/dialogs.css нет правила .admin-table-wrap:has(> .ui-table) ' +
      '{ display: flex; flex-direction: column; } (ошибка 3ebd988f)',
  ];
}

/**
 * Линия кейсов самопроверки: пустая линия, снятый кейс и кейс вне линии —
 * красный. Проверка двусторонняя: линия — снимок таблицы кейсов, поэтому её
 * строка не сокращается молча, а новый кейс заводится вместе со строкой.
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

interface SelfCheckCase {
  name: string;
  run: () => void;
}

const FLEX_RULE_OK =
  '.admin-table-wrap:has(> .ui-table) {\n  display: flex;\n  flex-direction: column;\n}\n';

const POSITIVE_FIXTURE_CHECK: PositiveCheck = {
  name: 'fixture',
  pattern: /needle/,
  reason: 'шаблон не найден',
};

/**
 * Таблица фикстурных кейсов самопроверки: «должно краснить» и «должно быть
 * чисто» на каждое правило таблиц и flex-правило, на помощников линии и
 * счётчика, на позитив-мета. Каждый кейс — один ассерт.
 */
const SELF_CHECK_CASES: readonly SelfCheckCase[] = [
  {
    name: 'правила таблиц: ручная сборка table/tr — красный',
    run: () =>
      assert.equal(
        rulesViolationsOf({
          'screen.ts': "const t = el('table', 'x');\nconst tr = el('tr');\n",
        }).some((violation) => violation.rule === 'no-manual-table-elements'),
        true,
      ),
  },
  {
    name: 'правила таблиц: createElement табличного элемента — красный',
    run: () =>
      assert.equal(
        rulesViolationsOf({
          'screen.ts': "const td = document.createElement('td');\n",
        }).some((violation) => violation.rule === 'no-raw-create-element-table'),
        true,
      ),
  },
  {
    name: 'правила таблиц: сырой HTML table — красный',
    run: () =>
      assert.equal(
        rulesViolationsOf({
          'screen.ts': "const html = '<table><tr></tr></table>';\n",
        }).some((violation) => violation.rule === 'no-raw-html-table'),
        true,
      ),
  },
  {
    name: 'правила таблиц: свой createTable — красный',
    run: () =>
      assert.equal(
        rulesViolationsOf({
          'screen.ts': 'export function createTable() {}\n',
        }).some((violation) => violation.rule === 'no-competing-create-table'),
        true,
      ),
  },
  {
    name: 'правила таблиц: чистый файл — чисто',
    run: () => assert.deepEqual(rulesViolationsOf({ 'screen.ts': 'export const rows = [];\n' }), []),
  },
  {
    name: 'flex-правило: текущее правило — чисто',
    run: () => assert.deepEqual(flexWrapperRuleViolations(FLEX_RULE_OK), []),
  },
  {
    name: 'flex-правило: нет display: flex — красный',
    run: () =>
      assert.equal(
        flexWrapperRuleViolations(
          '.admin-table-wrap:has(> .ui-table) { flex-direction: column; }\n',
        ).length,
        1,
      ),
  },
  {
    name: 'flex-правило: нет flex-direction: column — красный',
    run: () =>
      assert.equal(
        flexWrapperRuleViolations('.admin-table-wrap:has(> .ui-table) { display: flex; }\n')
          .length,
        1,
      ),
  },
  {
    name: 'flex-правило: не тот селектор — красный',
    run: () =>
      assert.equal(
        flexWrapperRuleViolations(
          '.other-wrap:has(> .ui-table) { display: flex; flex-direction: column; }\n',
        ).length,
        1,
      ),
  },
  {
    name: 'линия кейсов: пустая линия — красный',
    run: () =>
      assert.deepEqual(caseLineViolations('fixtureLine', [], [{ name: 'fixture-a' }]), [
        'линия fixtureLine пуста — перечень кейсов не сокращается до нуля',
      ]),
  },
  {
    name: 'линия кейсов: строка линии без кейса — красный',
    run: () =>
      assert.deepEqual(
        caseLineViolations('fixtureLine', ['fixture-a', 'fixture-b'], [{ name: 'fixture-a' }]),
        ['fixture-b: кейс линии fixtureLine снят'],
      ),
  },
  {
    name: 'линия кейсов: кейс вне линии — красный',
    run: () =>
      assert.deepEqual(
        caseLineViolations('fixtureLine', ['fixture-a'], [
          { name: 'fixture-a' },
          { name: 'fixture-b' },
        ]),
        ['fixture-b: кейса нет в линии fixtureLine'],
      ),
  },
  {
    name: 'линия кейсов: согласована — чисто',
    run: () =>
      assert.deepEqual(caseLineViolations('fixtureLine', ['fixture-a'], [{ name: 'fixture-a' }]), []),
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
    name: 'счётчик проверок: тело кейса no-op — красный',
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
];

/**
 * Базовая линия имён кейсов самопроверки: снимок таблицы `SELF_CHECK_CASES`.
 * Строка сокращается только вместе с кейсом; новый кейс заводится вместе со
 * строкой линии. Снятие строки вместе с кейсом краснит якорный блок и тексты
 * `it` (точный список границ — в шапке файла).
 */
const SELF_CHECK_BASELINE: readonly string[] = [
  'правила таблиц: ручная сборка table/tr — красный',
  'правила таблиц: createElement табличного элемента — красный',
  'правила таблиц: сырой HTML table — красный',
  'правила таблиц: свой createTable — красный',
  'правила таблиц: чистый файл — чисто',
  'flex-правило: текущее правило — чисто',
  'flex-правило: нет display: flex — красный',
  'flex-правило: нет flex-direction: column — красный',
  'flex-правило: не тот селектор — красный',
  'линия кейсов: пустая линия — красный',
  'линия кейсов: строка линии без кейса — красный',
  'линия кейсов: кейс вне линии — красный',
  'линия кейсов: согласована — чисто',
  'счётчик проверок: проверка выполнена — чисто',
  'счётчик проверок: нулевое число проверок — красный',
  'счётчик проверок: тело кейса no-op — красный',
  'позитив-мета: шаблон найден — чисто',
  'позитив-мета: шаблон не найден — красный',
];

/**
 * Позитивы-мета сторожа: их исполнение в самом файле ловится шаблоном по
 * тексту `SELF_FILE`. Снятие счётчика, проверки в цикле самопроверки,
 * непустоты линий или якорного `it` краснит прогон; шаблоны нарочно содержат
 * escape-последовательности, чтобы не находить собственный литерал.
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
    pattern: /const\s+before = selfCheckAssertions;/,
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
    name: 'линии включения: LEGACY_TABLE_FILES не пуста',
    pattern: /assert\.ok\(LEGACY_TABLE_FILES\.size > 0, 'линия LEGACY_TABLE_FILES пуста'\);/,
    reason: 'проверка непустоты линии LEGACY_TABLE_FILES снята',
  },
  {
    name: 'линии включения: SELF_CHECK_CASES не пуста',
    pattern: /assert\.ok\(SELF_CHECK_CASES\.length > 0, 'таблица SELF_CHECK_CASES пуста'\);/,
    reason: 'проверка непустоты таблицы SELF_CHECK_CASES снята',
  },
  {
    name: 'линии включения: SELF_CHECK_BASELINE не пуста',
    pattern: /assert\.ok\(SELF_CHECK_BASELINE\.length > 0, 'линия SELF_CHECK_BASELINE пуста'\);/,
    reason: 'проверка непустоты линии SELF_CHECK_BASELINE снята',
  },
  {
    name: 'линии включения: GUARD_POSITIVE_BASELINE не пуста',
    pattern:
      /assert\.ok\(GUARD_POSITIVE_BASELINE\.length > 0, 'линия GUARD_POSITIVE_BASELINE пуста'\);/,
    reason: 'проверка непустоты линии GUARD_POSITIVE_BASELINE снята',
  },
  {
    name: 'позитивы сторожа: it удерживается',
    pattern: /it\(\s*'позитивы сторожа: проверки реально исполняются в файле',\s*\(\)\s*=>\s*\{/,
    reason: 'it проверки позитивов-мета снят или его вызовы изменены',
  },
  {
    name: 'позитивы сторожа: якорь в первом it на месте',
    pattern: /^\s{4}assertNonEmptyLines\(\);/m,
    reason: 'вызов проверки пустоты линий из первого it снят',
  },
  {
    name: 'якорь: линия имён кейсов самопроверки удерживается',
    pattern: /it\(\s*'линия имён кейсов самопроверки совпадает с таблицей \(двусторонняя\)'/,
    reason: 'it двусторонней сверки линии имён кейсов снят или изменён',
  },
  {
    name: 'якорь: правило flex-колонки удерживается',
    pattern:
      /it\(\s*'CSS-правило \.admin-table-wrap:has\(> \.ui-table\) — flex-колонка \(ошибка 3ebd988f\)'/,
    reason: 'it правила flex-колонки обёртки таблицы фасада снят или переименован',
  },
  {
    name: 'якорь: прямое чтение dialogs.css сверяется с общим',
    pattern: /const direct = readDialogsCss\(\);/,
    reason: 'прямое чтение dialogs.css в проверке правила снято',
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
];

const GUARD_POSITIVE_BASELINE: readonly string[] = [
  'счётчик проверок: объявлен',
  'счётчик проверок: Proxy считает вызовы',
  'счётчик проверок: инкремент на каждом вызове',
  'проверка счётчика: before до run в цикле',
  'проверка счётчика: вызов и проверка в цикле',
  'самопроверка: ошибка кейса не глотается',
  'линии включения: LEGACY_TABLE_FILES не пуста',
  'линии включения: SELF_CHECK_CASES не пуста',
  'линии включения: SELF_CHECK_BASELINE не пуста',
  'линии включения: GUARD_POSITIVE_BASELINE не пуста',
  'позитивы сторожа: it удерживается',
  'позитивы сторожа: якорь в первом it на месте',
  'якорь: линия имён кейсов самопроверки удерживается',
  'якорь: правило flex-колонки удерживается',
  'якорь: прямое чтение dialogs.css сверяется с общим',
  'якорь: прямой it якорей удерживается',
  'якорь: взаимный it якорей удерживается',
];

/** Линии включения по данным и таблица самопроверки не пусты. */
function assertNonEmptyLines(): void {
  assert.ok(LEGACY_TABLE_FILES.size > 0, 'линия LEGACY_TABLE_FILES пуста');
  assert.ok(SELF_CHECK_CASES.length > 0, 'таблица SELF_CHECK_CASES пуста');
  assert.ok(SELF_CHECK_BASELINE.length > 0, 'линия SELF_CHECK_BASELINE пуста');
  assert.ok(GUARD_POSITIVE_BASELINE.length > 0, 'линия GUARD_POSITIVE_BASELINE пуста');
}

describe('guard: единый табличный компонент lib/ui (dad2b029)', () => {
  it('самодельных таблиц вне lib/ui нет', () => {
    assertGuardClean(RENDERER_ROOT, rules());
  });

  it('CSS-правило .admin-table-wrap:has(> .ui-table) — flex-колонка (ошибка 3ebd988f)', () => {
    const direct = readDialogsCss();
    assert.equal(direct, DIALOGS_CSS, 'общее и прямое чтение dialogs.css разошлись');
    const violations = flexWrapperRuleViolations(direct);
    assert.deepEqual(violations, [], violations.join('\n'));
  });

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
 * Якорь самопроверки: полный текст каждого верхнеуровневого `it(...)` этого
 * файла удержан по хешу, а весь остальной код, фикстуры и чтения источников —
 * хешем скелета (файл без блока якорей, комментариев и `it`). Снятие `it`,
 * изменение ассерта, no-op помощника или подмена чтения/источника — красный;
 * пара взаимных якорных `it` ловит снятие каждого из них и подмену собственного
 * чтения; границы самопроверки — точный список 1–4 в шапке файла, пересчёт —
 * `npm run guard:anchors -- client/tests/guard-ui-tables.test.ts`; свежесть
 * якорей стережёт `guard-anchors-fresh.test.ts`.
 */
const SELF_SOURCE_SKELETON_HASH = '2210c969975d18ed';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'самодельных таблиц вне lib/ui нет', hash: '293eb9e932aa14ff' },
  { name: 'CSS-правило .admin-table-wrap:has(> .ui-table) — flex-колонка (ошибка 3ebd988f)', hash: '0a0cd20672d3a253' },
  { name: 'линии включения по данным и самопроверка не пусты', hash: 'ac167cd371a99d2b' },
  { name: 'самопроверка логики сторожа', hash: '194017f23fcd5ebf' },
  { name: 'линия имён кейсов самопроверки совпадает с таблицей (двусторонняя)', hash: 'e2bd1ca42f46e233' },
  { name: 'позитивы сторожа: проверки реально исполняются в файле', hash: '50e1cfe0c5dcb594' },
  { name: 'якорь самопроверки: тексты it не сокращены (прямой)', hash: '29d1a9e2f2e1f67e' },
  { name: 'якорь самопроверки: тексты it не сокращены (взаимный)', hash: 'e2270f0a35741255' },
];

describe('якорь самопроверки: тексты it не сокращены', () => {
  it('якорь самопроверки: тексты it не сокращены (прямой)', () => {
    const source = fs.readFileSync(SELF_FILE, 'utf8');
    assert.equal(
      fs.statSync(SELF_FILE).size,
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
    const source = fs.readFileSync(SELF_FILE, 'utf8');
    assert.equal(
      fs.statSync(SELF_FILE).size,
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
