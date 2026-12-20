/**
 * Сторож ошибки 5d3afab8: поля выбора МЫСЛЕЙ в диалогах и формах обязаны
 * передавать действие открытия (`onOpen`) в общий пикер сущностей.
 *
 * Проверяется не «наличие слова onOpen в файле», а КАЖДЫЙ вызов пикера в его
 * функции-сборщике:
 *
 *   • `filter-value.ts` → `entityOperandControl`: одиночное комбо и набор;
 *   • `filter-form.ts` → `buildParentThoughtsSection`: секция корней поддерева;
 *   • `filter-form.ts` → `buildEntityChipSection`: проброс опции в чип-поле
 *     (иначе `onOpen` секции до облачка не доходит).
 *
 * У сторожа есть самопроверка: каждая мутация исходника (снятие опции у
 * конкретного вызова) обязана попадать в нарушения — проверка не «вакуумно
 * зелёная». Сторож читает исходники регулярно-сканером со скобочным балансом:
 * строки и комментарии пропускаются, поэтому смена форматирования не меняет
 * результат.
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

const LIB_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'src',
  'renderer',
  'lib',
);

const FILTER_VALUE_SRC = fs.readFileSync(path.join(LIB_ROOT, 'filter-value.ts'), 'utf8');
const FILTER_FORM_SRC = fs.readFileSync(path.join(LIB_ROOT, 'filter-form.ts'), 'utf8');

/** Опция открытия, которую обязаны передавать поля-мысли. */
const OPEN_OPTION = 'onOpen: openThoughtInEditorById';

/**
 * Навигационная семантика двойного клика: поле-мысль вне диалога обязано
 * передавать `thoughtNavigation: true`, иначе двойной клик в панели «Структур»
 * останется простым открытием без фокуса и карты (элемент 1bd47ca3, ошибка
 * 5d3afab8). В диалоге жест всё равно остаётся «только открыть» — это решает
 * общий пикер по `.dialog-backdrop` в момент клика.
 */
const THOUGHT_NAVIGATION = 'thoughtNavigation: true';

// ---------------------------------------------------------------------------
// Сканер исходника: тело функции и тексты вызовов со скобочным балансом
// ---------------------------------------------------------------------------

/** Пропускает строковый литерал/шаблон, начиная с кавычки; индекс после него. */
function skipString(src: string, start: number): number {
  const quote = src[start]!;
  let i = start + 1;
  while (i < src.length) {
    const ch = src[i]!;
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === quote) return i + 1;
    i += 1;
  }
  return i;
}

/** Пропускает комментарий, если он начинается в `i`; иначе `null`. */
function skipComment(src: string, i: number): number | null {
  if (src[i] === '/' && src[i + 1] === '/') {
    const end = src.indexOf('\n', i);
    return end === -1 ? src.length : end + 1;
  }
  if (src[i] === '/' && src[i + 1] === '*') {
    const end = src.indexOf('*/', i + 2);
    return end === -1 ? src.length : end + 2;
  }
  return null;
}

/**
 * Тело функции `function <name>(...) { ... }` вместе с границами в исходнике.
 * Поиск идёт только по объявлению функции — упоминание имени в комментарии не
 * считается.
 */
function functionBody(src: string, name: string): { start: number; end: number; body: string } {
  const declaration = new RegExp(`\\bfunction\\s+${name}\\s*\\(`);
  const match = declaration.exec(src);
  assert.ok(match !== null, `функция ${name} найдена в исходнике`);
  const openParen = src.indexOf('(', match.index);
  let depth = 0;
  let i = openParen;
  for (; i < src.length; i += 1) {
    const commentEnd = skipComment(src, i);
    if (commentEnd !== null) {
      i = commentEnd - 1;
      continue;
    }
    const ch = src[i]!;
    if (ch === '"' || ch === "'" || ch === '`') {
      i = skipString(src, i) - 1;
      continue;
    }
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  const openBrace = src.indexOf('{', i);
  assert.ok(openBrace !== -1, `у функции ${name} есть тело`);
  depth = 0;
  let end = openBrace;
  for (; end < src.length; end += 1) {
    const commentEnd = skipComment(src, end);
    if (commentEnd !== null) {
      end = commentEnd - 1;
      continue;
    }
    const ch = src[end]!;
    if (ch === '"' || ch === "'" || ch === '`') {
      end = skipString(src, end) - 1;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        end += 1;
        break;
      }
    }
  }
  assert.ok(depth === 0, `тело функции ${name} закрыто`);
  return { start: openBrace, end, body: src.slice(openBrace, end) };
}

/** Тексты вызовов `name(...)` внутри фрагмента (со скобочным балансом). */
function callTexts(fragment: string, name: string): string[] {
  const out: string[] = [];
  const needle = `${name}(`;
  let from = 0;
  for (;;) {
    const at = fragment.indexOf(needle, from);
    if (at === -1) break;
    // Граница имени: `xbuildEntityCombo(` — не наш вызов.
    const before = at === 0 ? '' : fragment[at - 1]!;
    if (/[\w$]/.test(before)) {
      from = at + needle.length;
      continue;
    }
    let depth = 0;
    let i = at + needle.length - 1;
    for (; i < fragment.length; i += 1) {
      const commentEnd = skipComment(fragment, i);
      if (commentEnd !== null) {
        i = commentEnd - 1;
        continue;
      }
      const ch = fragment[i]!;
      if (ch === '"' || ch === "'" || ch === '`') {
        i = skipString(fragment, i) - 1;
        continue;
      }
      if (ch === '(') depth += 1;
      else if (ch === ')') {
        depth -= 1;
        if (depth === 0) {
          out.push(fragment.slice(at, i + 1));
          break;
        }
      }
    }
    from = i + 1;
  }
  return out;
}

/** Один вызов `name(...)` в функции; требует ровно один вызов. */
function singleCall(src: string, functionName: string, callName: string): string {
  const body = functionBody(src, functionName).body;
  const calls = callTexts(body, callName);
  assert.equal(calls.length, 1, `${functionName}: ровно один вызов ${callName}()`);
  return calls[0]!;
}

// ---------------------------------------------------------------------------
// Проверка и её самопроверка
// ---------------------------------------------------------------------------

/**
 * Нарушения контракта: пусто — все поля-мысли передают действие открытия и
 * навигационную семантику двойного клика. Возвращает коды мест, а не текст, —
 * мутационная самопроверка сверяет место.
 */
export function missingThoughtOpen(srcValue: string, srcForm: string): string[] {
  const problems: string[] = [];

  const combo = singleCall(srcValue, 'entityOperandControl', 'buildEntityCombo');
  if (!combo.includes(OPEN_OPTION)) problems.push('combo');
  if (!combo.includes(THOUGHT_NAVIGATION)) problems.push('combo-nav');

  const chip = singleCall(srcValue, 'entityOperandControl', 'buildEntityChipField');
  if (!chip.includes(OPEN_OPTION)) problems.push('chip');
  if (!chip.includes(THOUGHT_NAVIGATION)) problems.push('chip-nav');

  const roots = singleCall(srcForm, 'buildParentThoughtsSection', 'buildEntityChipSection');
  if (!roots.includes(OPEN_OPTION)) problems.push('roots');
  if (!roots.includes(THOUGHT_NAVIGATION)) problems.push('roots-nav');

  const forwarded = singleCall(srcForm, 'buildEntityChipSection', 'buildEntityChipField');
  if (!forwarded.includes('onOpen: opts.onOpen')) problems.push('forward');
  if (!forwarded.includes(THOUGHT_NAVIGATION)) problems.push('forward-nav');

  return problems;
}

/**
 * Мутация исходника: вырезать выражение опции у ПЕРВОГО вызова `callName`
 * внутри функции. `pattern` — регулярка ТОГО выражения, что снимаем (у
 * проброса опции это спред целиком, у остальных — строка опции).
 */
function withoutOption(
  src: string,
  functionName: string,
  callName: string,
  pattern: RegExp,
): string {
  const { start, end, body } = functionBody(src, functionName);
  const call = callTexts(body, callName)[0];
  assert.ok(call !== undefined, `мутация: вызов ${callName}() найден в ${functionName}`);
  const mutatedCall = call.replace(pattern, '');
  assert.notEqual(mutatedCall, call, `мутация: выражение опции найдено у ${callName}()`);
  // Замена — функцией: в тексте вызова есть `$` (токены отбора `'$'`), и
  // строковая замена истолковала бы `$'` как спецшаблон и развалила исходник.
  return src.slice(0, start) + body.replace(call, () => mutatedCall) + src.slice(end);
}

// ---------------------------------------------------------------------------
// Реестр навигационных мутаций и его полнота
// ---------------------------------------------------------------------------

/**
 * Коды навигационной самопроверки — ЯВНЫЙ ожидаемый набор. Новое место с
 * `thoughtNavigation` обязано получить запись в {@link NAV_MUTATION_CASES};
 * удаление или подмена записи делает реестр неполным, и тест краснеет
 * (стандарт «Самопроверка сторожа — мутации на саму самопроверку»).
 */
const EXPECTED_NAV_CODES = ['combo-nav', 'chip-nav', 'roots-nav', 'forward-nav'] as const;

interface NavMutationCase {
  code: string;
  src: 'value' | 'form';
  functionName: string;
  callName: string;
  pattern: RegExp;
}

/**
 * Где какую мутацию снимать. Реестр — единственный источник итерации
 * самопроверки; полноту стережёт {@link navRegistryProblems}.
 */
const NAV_MUTATION_CASES: readonly NavMutationCase[] = [
  {
    code: 'combo-nav',
    src: 'value',
    functionName: 'entityOperandControl',
    callName: 'buildEntityCombo',
    pattern: /,\s*thoughtNavigation: true/,
  },
  {
    code: 'chip-nav',
    src: 'value',
    functionName: 'entityOperandControl',
    callName: 'buildEntityChipField',
    pattern: /,\s*thoughtNavigation: true/,
  },
  {
    code: 'roots-nav',
    src: 'form',
    functionName: 'buildParentThoughtsSection',
    callName: 'buildEntityChipSection',
    pattern: /thoughtNavigation: true,\s*/,
  },
  {
    code: 'forward-nav',
    src: 'form',
    functionName: 'buildEntityChipSection',
    callName: 'buildEntityChipField',
    pattern: /thoughtNavigation: true/,
  },
];

/** Нарушения реестра: пропущенный, лишний или повторный код. */
function navRegistryProblems(cases: readonly NavMutationCase[]): string[] {
  const expected: readonly string[] = EXPECTED_NAV_CODES;
  const problems: string[] = [];
  // Ожидаемый набор сам обязан быть без дублей: полнота реестра сверяется по
  // нему как по множеству, и повтор кода в ожиданиях делает контракт двусмысленным.
  for (const code of new Set(expected)) {
    if (expected.filter((entry) => entry === code).length > 1) {
      problems.push(`expected-duplicate:${code}`);
    }
  }
  const seen = new Set<string>();
  for (const entry of cases) {
    if (!expected.includes(entry.code)) problems.push(`extra:${entry.code}`);
    if (seen.has(entry.code)) problems.push(`duplicate:${entry.code}`);
    seen.add(entry.code);
  }
  for (const code of expected) {
    if (!seen.has(code)) problems.push(`missing:${code}`);
  }
  return problems;
}

describe('сторож: поля-мысли отбора передают действие открытия (ошибка 5d3afab8)', () => {
  it('одиночное комбо, набор, корни и проброс опции — на месте', () => {
    assert.deepEqual(missingThoughtOpen(FILTER_VALUE_SRC, FILTER_FORM_SRC), []);
  });

  it('снятие опции у одиночного комбо ловится (мутационная самопроверка)', () => {
    const mutated = withoutOption(
      FILTER_VALUE_SRC,
      'entityOperandControl',
      'buildEntityCombo',
      /onOpen: openThoughtInEditorById,\s*/,
    );
    const problems = missingThoughtOpen(mutated, FILTER_FORM_SRC);
    assert.ok(problems.includes('combo'), 'пропуск в комбо — нарушение');
    assert.ok(!problems.includes('chip'), 'набор не задет мутацией комбо');
  });

  it('снятие опции у набора ловится (мутационная самопроверка)', () => {
    const mutated = withoutOption(
      FILTER_VALUE_SRC,
      'entityOperandControl',
      'buildEntityChipField',
      /onOpen: openThoughtInEditorById,\s*/,
    );
    const problems = missingThoughtOpen(mutated, FILTER_FORM_SRC);
    assert.ok(problems.includes('chip'), 'пропуск в наборе — нарушение');
    assert.ok(!problems.includes('combo'), 'комбо не задето мутацией набора');
  });

  it('снятие опции у секции корней ловится (мутационная самопроверка)', () => {
    const mutated = withoutOption(
      FILTER_FORM_SRC,
      'buildParentThoughtsSection',
      'buildEntityChipSection',
      /onOpen: openThoughtInEditorById,\s*/,
    );
    const problems = missingThoughtOpen(FILTER_VALUE_SRC, mutated);
    assert.ok(problems.includes('roots'), 'пропуск в корнях поддерева — нарушение');
  });

  it('снятие проброса opts.onOpen в чип-поле секции ловится (мутационная самопроверка)', () => {
    const mutated = withoutOption(
      FILTER_FORM_SRC,
      'buildEntityChipSection',
      'buildEntityChipField',
      /\s*\.\.\.\(opts\.onOpen !== undefined \? \{ onOpen: opts\.onOpen \} : \{\}\),/,
    );
    const problems = missingThoughtOpen(FILTER_VALUE_SRC, mutated);
    assert.ok(problems.includes('forward'), 'опция секции не доходит до чип-поля — нарушение');
  });

  it('снятие thoughtNavigation у комбо, набора, корней и проброса ловится (мутационная самопроверка)', () => {
    // Мутации по одной: каждая обязана попасть в свой код нарушения. Иначе
    // проверка навигационной семантики «вакуумно зелёная».
    for (const testCase of NAV_MUTATION_CASES) {
      const source = testCase.src === 'value' ? FILTER_VALUE_SRC : FILTER_FORM_SRC;
      const mutated = withoutOption(
        source,
        testCase.functionName,
        testCase.callName,
        testCase.pattern,
      );
      const problems =
        testCase.src === 'value'
          ? missingThoughtOpen(mutated, FILTER_FORM_SRC)
          : missingThoughtOpen(FILTER_VALUE_SRC, mutated);
      assert.ok(
        problems.includes(testCase.code),
        `${testCase.code}: снятие навигации обязано ловиться`,
      );
    }
  });

  it('реестр навигационных мутаций полон, без дублей и лишних записей', () => {
    assert.deepEqual(navRegistryProblems(NAV_MUTATION_CASES), []);
  });

  it('неполный/подменённый/задвоенный реестр ловится (самопроверка самопроверки)', () => {
    // Удаление любой записи должно краснеть: каждая запись реестра — рабочая
    // мутация, а не «мёртвый» элемент.
    for (const code of EXPECTED_NAV_CODES) {
      const removed = NAV_MUTATION_CASES.filter((entry) => entry.code !== code);
      assert.ok(
        navRegistryProblems(removed).includes(`missing:${code}`),
        `удаление записи ${code} обязано попадать в нарушения`,
      );
    }
    const renamed = NAV_MUTATION_CASES.map((entry) =>
      entry.code === 'combo-nav' ? { ...entry, code: 'combo-nav-renamed' } : entry,
    );
    const renameProblems = navRegistryProblems(renamed);
    assert.ok(renameProblems.includes('missing:combo-nav'), 'подмена кода теряет ожидаемое место');
    assert.ok(renameProblems.includes('extra:combo-nav-renamed'), 'подмена кода даёт лишнюю запись');
    const duplicated = [...NAV_MUTATION_CASES, NAV_MUTATION_CASES[0]!];
    assert.ok(
      navRegistryProblems(duplicated).includes('duplicate:combo-nav'),
      'повторная запись — нарушение полноты',
    );
  });

  it('чипы полей не включают фабричную навигацию двойным кликом (решение задачи ef085714)', () => {
    // Требование карточки ошибки: двойной клик в диалоге НЕ активирует «Карту
    // мыслей». ИНТЕРАКТИВНЫЕ чипы полей (у них есть действия) собираются с
    // `navigation: false`; вместе с собственным `onDoubleClick` из
    // `valueChipOpenActions` это даёт открытие редактора без переключения
    // вида, а вне диалога — общий жест «фокус + карта». Облачко-подпись строки
    // дерева модального пикера действий не имеет (жесты не подключаются
    // вовсе) — правило к нему не относится.
    const src = fs.readFileSync(path.join(LIB_ROOT, 'entity-picker.ts'), 'utf8');
    const interactiveChips = callTexts(src, 'createThoughtCloud').filter(
      (call) => call.includes("profile: 'chip'") && call.includes('actions:'),
    );
    assert.ok(interactiveChips.length >= 3, 'найдены все интерактивные чипы полей');
    for (const call of interactiveChips) {
      assert.ok(
        call.includes('navigation: false'),
        `чип диалога обязан сохранять navigation: false: ${call.slice(0, 120)}`,
      );
    }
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
const SELF_SOURCE_SKELETON_HASH = 'f8c2dbfb1e91ae51';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'одиночное комбо, набор, корни и проброс опции — на месте', hash: 'ad9c8a0a7f7dd30f' },
  { name: 'снятие опции у одиночного комбо ловится (мутационная самопроверка)', hash: 'f93338f8b9794124' },
  { name: 'снятие опции у набора ловится (мутационная самопроверка)', hash: '8ddc85a3ae4a89d8' },
  { name: 'снятие опции у секции корней ловится (мутационная самопроверка)', hash: '326267bf4e5a629a' },
  { name: 'снятие проброса opts.onOpen в чип-поле секции ловится (мутационная самопроверка)', hash: 'ca9b510d397091a6' },
  { name: 'снятие thoughtNavigation у комбо, набора, корней и проброса ловится (мутационная самопроверка)', hash: '223f3f63dab33b7a' },
  { name: 'реестр навигационных мутаций полон, без дублей и лишних записей', hash: 'c8303f31521b598c' },
  { name: 'неполный/подменённый/задвоенный реестр ловится (самопроверка самопроверки)', hash: '9dd04b045d95a783' },
  { name: 'чипы полей не включают фабричную навигацию двойным кликом (решение задачи ef085714)', hash: '84de5cf358e18311' },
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
