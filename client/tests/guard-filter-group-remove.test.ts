/**
 * Сторож видимости крестика удаления ГРУППЫ в редакторе отбора (ошибка
 * a398b169 «В редакторе отбора не убирается крестик с групп условий»).
 *
 * Правило (решение заказчика 2026-10-17): крестик группы виден только при
 * наведении на СВОЮ (глубочайшую) группу — одновременно с кнопками
 * «+ условие»/«+ группа» — и при клавиатурном фокусе внутри неё. Механизм —
 * ПАРА `opacity: 0` + `pointer-events: none` в покое и `opacity: 1` +
 * `pointer-events: auto` в `:hover`/`:focus-within`. `visibility`/`display`-
 * скрытие запрещено: оно убирает кнопку из порядка обхода Tab и ломает
 * доступность (стандарт 1b5f6200 «функция не живёт только на hover»).
 *
 * По стандарту f36a5207 «Правило без теста-сторожа не считается введённым»
 * запрет обязан краснеть на умышленном нарушении — самопроверка мутациями
 * ниже. Сторож входит в обычный прогон `npm -w @etn/client test`.
 *
 * Самопроверка (стандарт `f36a5207`, ревизия 0.17.3). Логика сторожа —
 * извлечённая чистая функция `collectGroupRemoveViolations` (разбор CSS —
 * `stripComments`, `parseRules`, `mergedDeclarations`; мутации фикстур —
 * `mutateBaseBody`); именованные кейсы `SELF_CHECK_CASES` держат «должно
 * краснить» и «должно быть чисто» для КАЖДОЙ ветки детектора (g1–g8, включая
 * границу `opacity: 0.5` в покое, и показ `:focus-within` целиком) на компактной
 * фикстуре `CLEAN_GROUP_REMOVE_CSS`
 * с точным перечнем нарушений (`deepEqual`). Каждый кейс — ровно одна
 * проверка; имена кейсов сверяются с линией `SELF_CHECK_BASELINE`
 * двусторонне (`caseLineViolations`). Пустой `run()` ловит счётчик проверок
 * `assertionCountViolations` и его фикстурные кейсы; сам счётчик, вызовы в
 * цикле самопроверки и якорные `it` — позитивами-мета `GUARD_POSITIVE_CHECKS`
 * по собственному тексту файла. Прямая проверка читает реальный
 * `filter-tree.css` независимо и сверяет чтение с общим (`CSS`).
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
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  selfSourceAnchorHash,
  selfSourceAnchorsViolations,
  selfSourceSkeletonHash,
  selfSourceSkeletonViolations,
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

const CLIENT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STYLESHEET = path.join(CLIENT_ROOT, 'src', 'renderer', 'styles', 'filter-tree.css');

/** Сам файл сторожа: позитивы-мета проверяют его собственный текст. */
const SELF_FILE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'guard-filter-group-remove.test.ts',
);

/** Общее чтение реального стиля: прямая проверка сверяет с ним своё чтение. */
const CSS = fs.readFileSync(STYLESHEET, 'utf8');

/** Класс крестика группы (без совпадения с однотипными `ft-group__remove-*`). */
const REMOVE_CLASS = /\.ft-group__remove(?![\w-])/;

/** Блочные комментарии → пробелы (структура CSS не меняется). */
function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ' '));
}

interface CssRule {
  /** Один селектор из списка (списки развёрнуты). */
  readonly selector: string;
  readonly declarations: ReadonlyMap<string, string>;
}

/** Разобрать CSS в плоский список правил «селектор → объявления». */
function parseRules(css: string): CssRule[] {
  const rules: CssRule[] = [];
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
  let match: RegExpExecArray | null;
  while ((match = ruleRe.exec(stripComments(css))) !== null) {
    const [, selectors = '', body = ''] = match;
    const declarations = new Map<string, string>();
    for (const decl of body.matchAll(/([a-zA-Z-]+)\s*:\s*([^;]+);?/g)) {
      const [, key = '', rawValue = ''] = decl;
      declarations.set(key.trim().toLowerCase(), rawValue.trim());
    }
    for (const selector of selectors.split(',')) {
      rules.push({ selector: selector.trim(), declarations });
    }
  }
  return rules;
}

/** Объединить объявления набора правил (позднее перекрывает раннее). */
function mergedDeclarations(rules: readonly CssRule[]): Map<string, string> {
  const merged = new Map<string, string>();
  for (const rule of rules) {
    for (const [key, value] of rule.declarations) merged.set(key, value);
  }
  return merged;
}

/**
 * Нарушения правила видимости крестика группы. Пустой массив — правило
 * соблюдено.
 */
export function collectGroupRemoveViolations(css: string): string[] {
  const violations: string[] = [];
  const removeRules = parseRules(css).filter((rule) => REMOVE_CLASS.test(rule.selector));

  // 1. Покой: крестик скрыт ПАРОЙ opacity + pointer-events.
  const baseRules = removeRules.filter(
    (rule) => !rule.selector.includes(':hover') && !rule.selector.includes(':focus-within'),
  );
  const base = mergedDeclarations(baseRules);
  if (base.get('opacity') !== '0') {
    violations.push('в покое у .ft-group__remove нет opacity: 0');
  }
  if (base.get('pointer-events') !== 'none') {
    violations.push('в покое у .ft-group__remove нет pointer-events: none');
  }

  // 2. Показ: и по наведению, и по клавиатурному фокусу — та же пара.
  for (const state of [':hover', ':focus-within']) {
    const shown = mergedDeclarations(removeRules.filter((rule) => rule.selector.includes(state)));
    if (shown.get('opacity') !== '1') {
      violations.push(`нет показа .ft-group__remove по ${state} (opacity: 1)`);
    }
    if (shown.get('pointer-events') !== 'auto') {
      violations.push(`нет кликабельности .ft-group__remove по ${state} (pointer-events: auto)`);
    }
  }

  // 3. Показ — только у ГЛУБОЧАЙШЕЙ группы: hover/focus всплывают к предкам,
  //    поэтому каждый показывающий селектор обязан отсекать предка с наведённой
  //    вложенной группой и адресовать крестик в заголовке СВОЕЙ группы.
  //    Без этого крестик родителя появляется при наведении на вложенную группу
  //    (регрессия из замечания verifier'а к a398b169).
  const deepestGuard: Readonly<Record<string, string>> = {
    ':hover': ':not(:has(.ft-group:hover))',
    ':focus-within': ':not(:has(.ft-group:focus-within))',
  };
  const headChain = '> .ft-group__head >';
  for (const [state, guard] of Object.entries(deepestGuard)) {
    for (const rule of removeRules.filter((r) => r.selector.includes(state))) {
      const selector = rule.selector.replace(/\s+/g, ' ');
      if (!selector.includes(guard)) {
        violations.push(`показ по ${state} без отсечения предка ${guard}: ${rule.selector}`);
      }
      if (!selector.includes(headChain)) {
        violations.push(`показ по ${state} без цепочки «${headChain}»: ${rule.selector}`);
      }
    }
  }

  // 4. Запрещённое скрытие: visibility/display ломают Tab-порядок.
  for (const rule of removeRules) {
    if (rule.declarations.get('visibility') === 'hidden') {
      violations.push(`.ft-group__remove скрыт через visibility: hidden (${rule.selector})`);
    }
    if (rule.declarations.get('display') === 'none') {
      violations.push(`.ft-group__remove скрыт через display: none (${rule.selector})`);
    }
  }

  return violations;
}

/** Заменить тело базового правила `.ft-group__remove { … }` (отдельного, не списка). */
function mutateBaseBody(css: string, mutate: (body: string) => string): string {
  // Отдельное правило узнаётся по первой строке объявлений `opacity: 0;`:
  // селектор в списке `.ft-row__remove, .ft-group__remove` тоже начинается
  // с `.ft-group__remove {`, но скрытия в нём нет.
  return css.replace(
    /(^\.ft-group__remove \{\r?\n)(?= {2}opacity: 0;)([\s\S]*?)(^})/m,
    (_all, head, body, tail) => `${head}${mutate(body)}${tail}`,
  );
}

/* ------------------------------------------------------------------ *
 * Самопроверка: чистая функция и фикстурные кейсы.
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

/**
 * Компактная фикстура правила: покой скрывает крестик парой, показ по
 * глубочайшей группе возвращает пару и адресует крестик в заголовок своей
 * группы. Все веточные кейсы ниже — мутации этой фикстуры.
 */
const CLEAN_GROUP_REMOVE_CSS = [
  '.ft-row__remove,',
  '.ft-group__remove {',
  '  margin-left: auto;',
  '}',
  '',
  '.ft-group__remove {',
  '  opacity: 0;',
  '  pointer-events: none;',
  '  transition: opacity 0.12s ease;',
  '}',
  '',
  '.ft-group:hover:not(:has(.ft-group:hover)) > .ft-group__head > .ft-group__remove,',
  '.ft-group:focus-within:not(:has(.ft-group:focus-within)) > .ft-group__head > .ft-group__remove {',
  '  opacity: 1;',
  '  pointer-events: auto;',
  '}',
  '',
].join('\n');

/** g1: из покоя пропал `opacity: 0`. */
const WITHOUT_OPACITY_CSS = mutateBaseBody(CLEAN_GROUP_REMOVE_CSS, (body) =>
  body.replace(/opacity:\s*0;/, ''),
);

/** g1 (граница): в покое не ноль, а половина (`opacity: 0.5`) — тоже нарушение. */
const OPACITY_HALF_CSS = mutateBaseBody(CLEAN_GROUP_REMOVE_CSS, (body) =>
  body.replace(/opacity:\s*0;/, 'opacity: 0.5;'),
);

/** g2: из покоя пропал `pointer-events: none`. */
const WITHOUT_POINTER_EVENTS_CSS = mutateBaseBody(CLEAN_GROUP_REMOVE_CSS, (body) =>
  body.replace(/pointer-events:\s*none;/, ''),
);

/** g3: из показа пропал `opacity: 1`. */
const WITHOUT_SHOW_OPACITY_CSS = CLEAN_GROUP_REMOVE_CSS.replace(
  '  opacity: 1;\n  pointer-events: auto;',
  '  pointer-events: auto;',
);

/** g4: из показа пропал `pointer-events: auto`. */
const WITHOUT_SHOW_POINTER_EVENTS_CSS = CLEAN_GROUP_REMOVE_CSS.replace(
  '  opacity: 1;\n  pointer-events: auto;',
  '  opacity: 1;',
);

/** g5 (hover): показ без отсечения предка с наведённой вложенной группой. */
const WITHOUT_DEEPEST_HOVER_CSS = CLEAN_GROUP_REMOVE_CSS.replace(
  '.ft-group:hover:not(:has(.ft-group:hover)) > .ft-group__head > .ft-group__remove',
  '.ft-group:hover > .ft-group__head > .ft-group__remove',
);

/** g5 (focus-within): показ без отсечения предка с фокусом во вложенной группе. */
const WITHOUT_DEEPEST_FOCUS_CSS = CLEAN_GROUP_REMOVE_CSS.replace(
  '.ft-group:focus-within:not(:has(.ft-group:focus-within)) > .ft-group__head > .ft-group__remove',
  '.ft-group:focus-within > .ft-group__head > .ft-group__remove',
);

/** g6: показ адресует любой крестик вместо заголовка СВОЕЙ группы. */
const WITHOUT_HEAD_CHAIN_CSS = CLEAN_GROUP_REMOVE_CSS.replaceAll(
  ' > .ft-group__head > .ft-group__remove',
  ' .ft-group__remove',
);

/** g7: запрещённое скрытие `visibility: hidden` (ломает обход Tab). */
const HIDDEN_CSS = mutateBaseBody(CLEAN_GROUP_REMOVE_CSS, (body) => `${body}visibility: hidden;\n`);

/** g8: запрещённое скрытие `display: none` (ломает обход Tab). */
const COLLAPSED_CSS = mutateBaseBody(CLEAN_GROUP_REMOVE_CSS, (body) => `${body}display: none;\n`);

/** Показ по `:focus-within` пропал целиком: правило списка селекторов разорвано. */
const WITHOUT_FOCUS_CSS = CLEAN_GROUP_REMOVE_CSS.replace(/\.ft-group:focus-within[^\n]*\n/, '');

const SELF_CHECK_CASES: ReadonlyArray<{ name: string; run: () => void }> = [
  // --- ветки детектора ---
  {
    name: 'чисто: пара opacity+pointer-events в покое и показ по hover/focus',
    run: () => assert.deepEqual(collectGroupRemoveViolations(CLEAN_GROUP_REMOVE_CSS), []),
  },
  {
    name: 'g1: пропал opacity: 0 в покое',
    run: () =>
      assert.deepEqual(collectGroupRemoveViolations(WITHOUT_OPACITY_CSS), [
        'в покое у .ft-group__remove нет opacity: 0',
      ]),
  },
  {
    name: 'g1: opacity: 0.5 в покое — не ноль — красный',
    run: () =>
      assert.deepEqual(collectGroupRemoveViolations(OPACITY_HALF_CSS), [
        'в покое у .ft-group__remove нет opacity: 0',
      ]),
  },
  {
    name: 'g2: пропал pointer-events: none в покое',
    run: () =>
      assert.deepEqual(collectGroupRemoveViolations(WITHOUT_POINTER_EVENTS_CSS), [
        'в покое у .ft-group__remove нет pointer-events: none',
      ]),
  },
  {
    name: 'g3: пропал opacity: 1 на показе',
    run: () =>
      assert.deepEqual(collectGroupRemoveViolations(WITHOUT_SHOW_OPACITY_CSS), [
        'нет показа .ft-group__remove по :hover (opacity: 1)',
        'нет показа .ft-group__remove по :focus-within (opacity: 1)',
      ]),
  },
  {
    name: 'g4: пропал pointer-events: auto на показе',
    run: () =>
      assert.deepEqual(collectGroupRemoveViolations(WITHOUT_SHOW_POINTER_EVENTS_CSS), [
        'нет кликабельности .ft-group__remove по :hover (pointer-events: auto)',
        'нет кликабельности .ft-group__remove по :focus-within (pointer-events: auto)',
      ]),
  },
  {
    name: 'g5: показ по :hover без отсечения предка',
    run: () =>
      assert.deepEqual(collectGroupRemoveViolations(WITHOUT_DEEPEST_HOVER_CSS), [
        'показ по :hover без отсечения предка :not(:has(.ft-group:hover)): .ft-group:hover > .ft-group__head > .ft-group__remove',
      ]),
  },
  {
    name: 'g5: показ по :focus-within без отсечения предка',
    run: () =>
      assert.deepEqual(collectGroupRemoveViolations(WITHOUT_DEEPEST_FOCUS_CSS), [
        'показ по :focus-within без отсечения предка :not(:has(.ft-group:focus-within)): .ft-group:focus-within > .ft-group__head > .ft-group__remove',
      ]),
  },
  {
    name: 'g6: показ без цепочки заголовка своей группы',
    run: () =>
      assert.deepEqual(collectGroupRemoveViolations(WITHOUT_HEAD_CHAIN_CSS), [
        'показ по :hover без цепочки «> .ft-group__head >»: .ft-group:hover:not(:has(.ft-group:hover)) .ft-group__remove',
        'показ по :focus-within без цепочки «> .ft-group__head >»: .ft-group:focus-within:not(:has(.ft-group:focus-within)) .ft-group__remove',
      ]),
  },
  {
    name: 'g7: visibility: hidden скрывает крестик из Tab-порядка',
    run: () =>
      assert.deepEqual(collectGroupRemoveViolations(HIDDEN_CSS), [
        '.ft-group__remove скрыт через visibility: hidden (.ft-group__remove)',
      ]),
  },
  {
    name: 'g8: display: none скрывает крестик из Tab-порядка',
    run: () =>
      assert.deepEqual(collectGroupRemoveViolations(COLLAPSED_CSS), [
        '.ft-group__remove скрыт через display: none (.ft-group__remove)',
      ]),
  },
  {
    name: 'показ: пропало правило :focus-within целиком',
    run: () =>
      assert.deepEqual(collectGroupRemoveViolations(WITHOUT_FOCUS_CSS), [
        'нет показа .ft-group__remove по :hover (opacity: 1)',
        'нет кликабельности .ft-group__remove по :hover (pointer-events: auto)',
        'нет показа .ft-group__remove по :focus-within (opacity: 1)',
        'нет кликабельности .ft-group__remove по :focus-within (pointer-events: auto)',
      ]),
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
  'чисто: пара opacity+pointer-events в покое и показ по hover/focus',
  'g1: пропал opacity: 0 в покое',
  'g1: opacity: 0.5 в покое — не ноль — красный',
  'g2: пропал pointer-events: none в покое',
  'g3: пропал opacity: 1 на показе',
  'g4: пропал pointer-events: auto на показе',
  'g5: показ по :hover без отсечения предка',
  'g5: показ по :focus-within без отсечения предка',
  'g6: показ без цепочки заголовка своей группы',
  'g7: visibility: hidden скрывает крестик из Tab-порядка',
  'g8: display: none скрывает крестик из Tab-порядка',
  'показ: пропало правило :focus-within целиком',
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
  assert.ok(SELF_CHECK_CASES.length > 0, 'таблица SELF_CHECK_CASES пуста');
  assert.ok(SELF_CHECK_BASELINE.length > 0, 'линия SELF_CHECK_BASELINE пуста');
  assert.ok(GUARD_POSITIVE_CHECKS.length > 0, 'таблица GUARD_POSITIVE_CHECKS пуста');
  assert.ok(GUARD_POSITIVE_BASELINE.length > 0, 'линия GUARD_POSITIVE_BASELINE пуста');
}

describe('guard: крестик группы отбора — виден только по hover/focus (a398b169)', () => {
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

  it('filter-tree.css соблюдает пару opacity+pointer-events и не скрывает через visibility/display', () => {
    const css = fs.readFileSync(STYLESHEET, 'utf8');
    assert.equal(css, CSS, 'прямое чтение filter-tree.css совпадает с общим чтением');
    const violations = collectGroupRemoveViolations(css);
    assert.deepEqual(violations, [], violations.join('\n'));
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
      /function assertNonEmptyLines\(\): void \{[\s\S]*?SELF_CHECK_CASES\.length > 0[\s\S]*?SELF_CHECK_BASELINE\.length > 0[\s\S]*?GUARD_POSITIVE_CHECKS\.length > 0[\s\S]*?GUARD_POSITIVE_BASELINE\.length > 0[\s\S]*?\n\}/,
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
    name: 'якорь: прямая проверка читает реальный filter-tree.css',
    pattern:
      /it\(\s*'filter-tree\.css соблюдает пару opacity\+pointer-events и не скрывает через visibility\/display',\s*\(\)\s*=>\s*\{\s*const css = fs\.readFileSync\(STYLESHEET, 'utf8'\);\s*assert\.equal\(css, CSS, 'прямое чтение filter-tree\.css совпадает с общим чтением'\);/,
    reason: 'прямая проверка файла стиля снята, переименована или читает не тот источник',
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
  'якорь: прямая проверка читает реальный filter-tree.css',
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
const SELF_SOURCE_SKELETON_HASH = '1fed8dc2b39f2b5d';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'линии включения по данным и самопроверка не пусты', hash: 'ac167cd371a99d2b' },
  { name: 'самопроверка логики сторожа', hash: '194017f23fcd5ebf' },
  { name: 'линия имён кейсов самопроверки совпадает с таблицей (двусторонняя)', hash: 'e2bd1ca42f46e233' },
  { name: 'filter-tree.css соблюдает пару opacity+pointer-events и не скрывает через visibility/display', hash: '26d00962c5515750' },
  { name: 'позитивы сторожа: проверки реально исполняются в файле', hash: '50e1cfe0c5dcb594' },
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
