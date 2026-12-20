/**
 * Сторож фасадов полей и переключателей `lib/ui` (задача f351b894,
 * требование e64083b5 «Поля и переключатели — фасады lib/ui над Web Awesome»,
 * ADR 03eb2c61, инвентаризация 3fc7c54d — разделы 2.1–2.3).
 *
 * Правило: поля, флажки/радиокнопки и их строки, сегменты, тумблеры и бейджи
 * собираются через фасады `lib/ui`. Самодельные конструкции запрещены —
 * каждый запрет ловится обычным прогоном `npm -w @etn/client test`.
 *
 * Запрещено в разметке рендерера (вне `lib/ui`):
 *   1. базовые классы полей `text-input` / `textarea-input`;
 *   2. прямые `<input>`/`<textarea>` (`el('input' …)`) — поля собирает
 *      `fieldInput`/`fieldTextarea`/`filePathField`/`colorField`;
 *   3. старые классы `checkbox-row` / `radio-row` / `radio-group` и голые
 *      `type = 'checkbox'` / `type = 'radio'` — строку строит `choiceRow`,
 *      контрол без подписи — `choiceControl`;
 *   4. контейнер/подпись поля `'field'` / `'field-label'` — их строит `fieldRow`;
 *   5. `font-toggle(s)` — тумблер строит `toggleButton`, ряд — `ui-toggle-group`;
 *   6. `role-badge` / `group-count` / `st-count` — бейдж строит `badge`;
 *   7. `clearable-field` / `clearable-clear` / `color-input` — обёртку очистки
 *      и поле цвета строят `wrapClearable` / `colorField`;
 *   8. `user-multi-*` — самодельный мультивыбор пользователей упразднён: чипы
 *      строит общий generic-чип-лист `lib/ui/chip-list.ts` (требование
 *      d1cd2095);
 *   9. `ui-chip*` — классы generic-чип-листа собирает только фасад
 *      `lib/ui/chip-list.ts`.
 *  10. `ui-field-counter` — счётчик предела поля (`N/макс`) собирают только
 *      фасады `lib/ui/field.ts`: опция `limit` (`FieldRowOptions.limit`,
 *      жёсткий предел с обрезкой) и `fieldLengthHint` (счётчик фактической
 *      длины с пометкой).
 *
 * **Граница правила 10.** Сторож ловит только литерал класса
 * `ui-field-counter`: счётчик, собранный под другим именем класса или инлайном,
 * остаётся незамеченным — правило охраняет метку, а не поведение. Сторож
 * сканирует `.ts`-исходники и (отдельным прогоном) CSS; сам класс объявлен в
 * `lib/ui/field.ts` и там нарушением не считается.
 *
 * **Allow-края (этап 2).** Общие компоненты отбора и сущностей несут
 * собственную лексику контролов (`st-f-*`) и относятся к под-проекту «единый
 * список» (каталог 3fc7c54d: FilterPanelFrame — «оставить»; EntityCombo/
 * ChipField — не трогать): `lib/filter-form.ts`, `lib/entity-picker.ts`,
 * `lib/saved-filter-bar.ts`. Их контролы переводит профильная задача этапа 2.
 *
 * Строки-комментарии правилом не считаются (в пояснениях имена старых классов
 * допустимы).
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
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';

import {
  assertGuardClean,
  collectViolations,
  DEFAULT_GUARD_EXTENSIONS,
  type GuardRule,
  type GuardViolation,
  selfSourceAnchorHash,
  selfSourceAnchorsViolations,
  selfSourceSkeletonHash,
  selfSourceSkeletonViolations,
} from './guard-helpers.js';

const CLIENT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RENDERER_ROOT = path.join(CLIENT_ROOT, 'src', 'renderer');

/** Allow-края этапа 2: свои контролы `st-f-*`/дерева (см. шапку). */
const ALLOW_EDGE_FILES = new Set([
  'lib/filter-form.ts',
  'lib/entity-picker.ts',
  'lib/saved-filter-bar.ts',
]);

/** Строка — комментарий? (в пояснениях имена старых классов допустимы). */
function isComment(line: string): boolean {
  const t = line.trim();
  return t.startsWith('//') || t.startsWith('*') || t.startsWith('/*');
}

/** Общее для всех правил: не `lib/ui`, не allow-край, не комментарий. */
function outsideFacades(rel: string, line: string): boolean {
  return isComment(line) || ALLOW_EDGE_FILES.has(rel);
}

function rules(): GuardRule[] {
  const include = (rel: string): boolean => !rel.startsWith('lib/ui/');
  return [
    {
      name: 'no-field-base-classes',
      description: 'Базовые классы полей упразднены — поле строит fieldInput/fieldTextarea.',
      pattern: /(?:text-input|textarea-input)/,
      include,
      allow: outsideFacades,
    },
    {
      name: 'no-raw-input',
      description: "Прямые <input>/<textarea> запрещены — поле строит fieldInput/fieldTextarea/colorField/filePathField.",
      pattern: /el\(\s*['"](?:input|textarea)['"]/,
      include,
      allow: outsideFacades,
    },
    {
      name: 'no-legacy-choice-classes',
      description: 'Старые классы строк-переключателей упразднены — строку строит choiceRow.',
      pattern: /(?:checkbox-row|radio-row|radio-group)/,
      include,
      allow: outsideFacades,
    },
    {
      name: 'no-raw-choice-types',
      description: "Голые type='checkbox'/'radio' запрещены — контрол строит choiceRow/choiceControl.",
      pattern: /\.type\s*=\s*['"](?:checkbox|radio)['"]/,
      include,
      allow: outsideFacades,
    },
    {
      name: 'no-legacy-field-container',
      description: 'Контейнер и подпись поля строит fieldRow (классы ui-field/ui-field-label).',
      pattern: /['"]field['"]|['"]field-label['"]/,
      include,
      allow: outsideFacades,
    },
    {
      name: 'no-legacy-font-toggle',
      description: 'Переключатели шрифта строит toggleButton (вид glyph), ряд — ui-toggle-group.',
      pattern: /font-toggle/,
      include,
      allow: outsideFacades,
    },
    {
      name: 'no-legacy-badges',
      description: 'Бейджи (метки и счётчики) строит badge.',
      pattern: /['"](?:role-badge|group-count|st-count)['"]/,
      include,
      allow: outsideFacades,
    },
    {
      name: 'no-legacy-clearable-color',
      description: 'Обёртку очистки и поле цвета строят wrapClearable/colorField.',
      pattern: /(?:clearable-field|clearable-clear|['"]color-input['"])/,
      include,
      allow: outsideFacades,
    },
    {
      name: 'no-own-user-multi',
      description:
        'Самодельный мультивыбор пользователей (классы user-multi-*) упразднён: ' +
        'чипы и поле добавления строит общий generic-чип-лист lib/ui/chip-list.ts ' +
        '(требование d1cd2095).',
      pattern: /\buser-multi-[\w-]+/,
      include,
      allow: outsideFacades,
    },
    {
      name: 'no-own-chip-list',
      description:
        'Generic-чип-лист (классы ui-chip*) собирает только фасад ' +
        'lib/ui/chip-list.ts: потребители ходят через chipList() (требование d1cd2095).',
      pattern: /\bui-chip[\w-]*/,
      include,
      allow: outsideFacades,
    },
    {
      name: 'no-own-field-counter',
      description:
        'Счётчик предела поля (класс ui-field-counter) собирают только фасады ' +
        'lib/ui/field.ts — опция FieldRowOptions.limit (жёсткий предел с ' +
        'обрезкой) и fieldLengthHint (счётчик фактической длины с пометкой).',
      pattern: /\bui-field-counter\b/,
      include,
      allow: outsideFacades,
    },
  ];
}

/**
 * Снимок реестра правил: реестр и линия сверяются в обе стороны. Снятие
 * правила и правило, добавленное без строки, одинаково краснят самопроверку
 * ниже (стандарт f36a5207, «Самопроверка сторожа»).
 */
const GUARD_RULE_BASELINE = [
  'no-field-base-classes',
  'no-raw-input',
  'no-legacy-choice-classes',
  'no-raw-choice-types',
  'no-legacy-field-container',
  'no-legacy-font-toggle',
  'no-legacy-badges',
  'no-legacy-clearable-color',
  'no-own-user-multi',
  'no-own-chip-list',
  'no-own-field-counter',
];

/** Пустые линии реестра и расхождения в обе стороны — красный. */
function ruleLineViolations(expected: readonly string[], actual: readonly string[]): string[] {
  if (expected.length === 0) return ['линия правил пуста — перечень не сокращается до нуля'];
  const names = new Set(actual);
  return [
    ...expected.filter((name) => !names.has(name)).map((name) => `из реестра правил снят «${name}»`),
    ...actual
      .filter((name) => !expected.includes(name))
      .map((name) => `правило «${name}» добавлено без линии самопроверки`),
  ];
}

/** Фикстурный кейс правила счётчика: файлы, ожидание и набор расширений. */
interface CounterFixtureCase {
  name: string;
  files: Record<string, string>;
  expected: 'red' | 'clean';
  /** Сканировать CSS (как второй прогон основного теста). */
  css?: boolean;
}

/**
 * Фикстуры правила 10: «должно краснить» и «должно быть чисто». Самодельный
 * счётчик вне `lib/ui` обязан попасть в нарушения; объявление и комментарий в
 * `lib/ui` — легальны.
 */
const COUNTER_FIXTURE_CASES: CounterFixtureCase[] = [
  {
    name: 'счётчик вне lib/ui',
    files: { 'screens/fake-counter.ts': "span('0/600', 'ui-field-counter');" },
    expected: 'red',
  },
  {
    name: 'счётчик в lib/ui',
    files: { 'lib/ui/fake-field.ts': "export const C = 'ui-field-counter';" },
    expected: 'clean',
  },
  {
    name: 'упоминание в комментарии',
    files: { 'screens/fake-comment.ts': '// ui-field-counter собирает фасад field.ts' },
    expected: 'clean',
  },
  {
    name: 'счётчик в CSS вне lib/ui',
    files: { 'screens/fake.css': '.ui-field-counter { color: red; }' },
    expected: 'red',
    css: true,
  },
];

/** Снимок кейсов самопроверки: снятие любого кейса краснит линию. */
const COUNTER_FIXTURE_BASELINE = [
  'счётчик вне lib/ui',
  'счётчик в lib/ui',
  'упоминание в комментарии',
  'счётчик в CSS вне lib/ui',
];

/** Расхождение линии кейсов с таблицей: пустая линия и обе стороны сверки. */
function fixtureLineViolations(
  baseline: readonly string[],
  cases: readonly CounterFixtureCase[],
): string[] {
  if (baseline.length === 0) return ['линия фикстур пуста — перечень кейсов не сокращается до нуля'];
  const names = new Set(cases.map((testCase) => testCase.name));
  return [
    ...baseline.filter((name) => !names.has(name)).map((name) => `${name}: кейс фикстуры снят`),
    ...[...names].filter((name) => !baseline.includes(name)).map((name) => `${name}: кейса нет в линии`),
  ];
}

/** Фикстурный кейс помощника линий: ожидание и проблемы линии. */
interface LineHelperCase {
  name: string;
  expected: 'red' | 'clean';
  problems: string[];
}

/**
 * Кейсы помощников линий: пустота, снятая запись и согласованная линия — по
 * каждой линии отдельно, чтобы стороны сверки не маскировали друг друга.
 */
const LINE_HELPER_CASES: LineHelperCase[] = [
  { name: 'реестр правил: пустая линия', expected: 'red', problems: ruleLineViolations([], ['x']) },
  { name: 'реестр правил: правило снято', expected: 'red', problems: ruleLineViolations(['x'], []) },
  {
    name: 'реестр правил: правило без линии',
    expected: 'red',
    problems: ruleLineViolations(['x'], ['x', 'y']),
  },
  { name: 'реестр правил: линия согласована', expected: 'clean', problems: ruleLineViolations(['x'], ['x']) },
  { name: 'фикстуры: пустая линия', expected: 'red', problems: fixtureLineViolations([], COUNTER_FIXTURE_CASES) },
  {
    name: 'фикстуры: кейс снят',
    expected: 'red',
    problems: fixtureLineViolations(['нет такого кейса'], COUNTER_FIXTURE_CASES),
  },
  {
    name: 'фикстуры: линия согласована',
    expected: 'clean',
    problems: fixtureLineViolations(COUNTER_FIXTURE_BASELINE, COUNTER_FIXTURE_CASES),
  },
];

/** Снимок кейсов помощника линий: снятие строки краснит самопроверку. */
const LINE_HELPER_BASELINE = [
  'реестр правил: пустая линия',
  'реестр правил: правило снято',
  'реестр правил: правило без линии',
  'реестр правил: линия согласована',
  'фикстуры: пустая линия',
  'фикстуры: кейс снят',
  'фикстуры: линия согласована',
];

/** Прогнать правила по временному дереву из фикстурных файлов. */
function collectInFixture(files: Record<string, string>, css: boolean): GuardViolation[] {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-ui-fields-'));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const abs = path.join(root, ...rel.split('/'));
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content, 'utf8');
    }
    return collectViolations(
      root,
      rules(),
      css ? { extensions: [...DEFAULT_GUARD_EXTENSIONS, '.css'] } : {},
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

describe('guard: фасады полей и переключателей lib/ui', () => {
  it('самодельных полей, переключателей, бейджей и полей цвета нет', () => {
    assertGuardClean(RENDERER_ROOT, rules());
  });

  it('самодельного мультивыбора пользователей и чипов вне фасада нет (в т.ч. в CSS)', () => {
    assertGuardClean(RENDERER_ROOT, rules(), {
      extensions: [...DEFAULT_GUARD_EXTENSIONS, '.css'],
    });
  });

  it('реестр правил не сокращается: правило счётчика предела на месте', () => {
    const problems = ruleLineViolations(
      GUARD_RULE_BASELINE,
      rules().map((rule) => rule.name),
    );
    assert.deepEqual(problems, [], `реестр правил разошёлся:\n${problems.join('\n')}`);
  });

  it('самопроверка: самодельный счётчик предела краснеет, объявление в lib/ui — чисто', () => {
    // Каждый кейс — строка таблицы с именем; снятие любого кейса краснит линию.
    const failures: string[] = [];
    for (const testCase of COUNTER_FIXTURE_CASES) {
      const violations = collectInFixture(testCase.files, testCase.css === true);
      const found = violations.filter((violation) => violation.rule === 'no-own-field-counter');
      if (testCase.expected === 'red' && found.length === 0) {
        failures.push(`кейс «${testCase.name}»: ожидался красный, нарушений нет`);
      }
      if (testCase.expected === 'clean' && found.length > 0) {
        failures.push(`кейс «${testCase.name}»: ожидалась чистота, получено ${JSON.stringify(found)}`);
      }
    }
    assert.deepEqual(failures, [], `самопроверка правила счётчика разошлась:\n${failures.join('\n')}`);
    assert.deepEqual(
      fixtureLineViolations(COUNTER_FIXTURE_BASELINE, COUNTER_FIXTURE_CASES),
      [],
      'линия фикстурных кейсов разошлась с таблицей',
    );
    // Мутация «правило снято»: реестр правил выше краснеет на снятом правиле,
    // а позитив таблицы — на отсутствии нарушения. Вакуумный гейт: таблица
    // кейсов не может опустеть (линия фикстур пуста — красный).
    assert.ok(COUNTER_FIXTURE_CASES.length > 0, 'таблица фикстурных кейсов не пуста');
  });

  it('самопроверка помощников линий: пустота и обе стороны сверки', () => {
    const failures = LINE_HELPER_CASES.filter((testCase) => {
      const red = testCase.problems.length > 0;
      return testCase.expected === 'red' ? !red : red;
    }).map((testCase) => `кейс «${testCase.name}»: ожидалось ${testCase.expected}`);
    assert.deepEqual(failures, [], `самопроверка линий разошлась:\n${failures.join('\n')}`);

    // Линия кейсов помощника только растёт: снятие строки и лишний кейс — красный.
    const names = new Set(LINE_HELPER_CASES.map((testCase) => testCase.name));
    const lineProblems = [
      ...LINE_HELPER_BASELINE.filter((name) => !names.has(name)).map((name) => `${name}: кейс снят`),
      ...[...names].filter((name) => !LINE_HELPER_BASELINE.includes(name)).map((name) => `${name}: кейса нет в линии`),
    ];
    assert.deepEqual(lineProblems, [], `линия кейсов помощника разошлась:\n${lineProblems.join('\n')}`);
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
const SELF_SOURCE_SKELETON_HASH = '8c94c28f31fd1ee6';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'самодельных полей, переключателей, бейджей и полей цвета нет', hash: '27dcda41f91b3d0f' },
  { name: 'самодельного мультивыбора пользователей и чипов вне фасада нет (в т.ч. в CSS)', hash: 'a1bff33ab75c5047' },
  { name: 'реестр правил не сокращается: правило счётчика предела на месте', hash: '510ddbb8f35f3c9a' },
  { name: 'самопроверка: самодельный счётчик предела краснеет, объявление в lib/ui — чисто', hash: 'fff9b9a0824c74e2' },
  { name: 'самопроверка помощников линий: пустота и обе стороны сверки', hash: 'f05e2b6dea951ebd' },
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
