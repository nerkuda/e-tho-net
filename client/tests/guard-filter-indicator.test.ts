/**
 * Сторож индикатора кнопки панели отборов на трёх новых столах (волна 24а,
 * ошибка a1b2ea26, блокер приёмки; требование 7bc5c36d «Кнопка раскрытия
 * панели отборов (единая)»).
 *
 * Правило: кнопка панели отборов на «Структурах мыслей», «Дневнике» и
 * «Событиях» — плавающая кнопка ОБЩЕГО каркаса `lib/filter-panel-frame.ts`;
 * экран не рисует свою копию и не красит класс индикатора руками, а проводит
 * индикатор через каркас (`setIndicator`) по предикату «применённый отбор
 * отличается от дефолта», когда панель скрыта. Для каждого стола проверяется:
 *
 *   1. sync-функция индикатора (`sync*FilterIndicator`) вызывает
 *      `setIndicator(<предикат> && <рукоятка>.isHidden())` — условие
 *      «критерии заданы И панель скрыта»;
 *   2. каркас подписан на смену скрытости (`onHiddenChange` в вызове
 *      `mountFilterPanelFrame`), и колбэк зовёт ту же sync-функцию;
 *   3. sync-функция вызывается не только из `onHiddenChange` (начальная/
 *      применительная проводка — после монтирования и при применении отбора);
 *   4. предикат «отличается от дефолта» присваивается переменной применённого
 *      состояния (`appliedHasCriteria`/`appliedFilterHasCriteria`) и объявлен
 *      функцией в своём модуле: «Структуры» — `treeHasConditions`, «Дневник» —
 *      `chronicleFilterHasCriteria` (дефолт `$today–$today` не в счёт),
 *      «События» — `filterTreeHasAnyCriteria` (пустой фильтр не в счёт);
 *   5. экран не заводит свою копию кнопки-индикатора (класс
 *      `fp-toggle--indicator` — только у общего каркаса).
 *
 * Семантику самих предикатов держат их юнит-тесты
 * (`chronicle-filter-panel-editor`, `structures-filter-terms`,
 * `filter-tree-model`); здесь удержана ПРОВОДКА индикатора на трёх столах —
 * её снимала мутация приёмки (снятие `setIndicator` в `structures.ts` оставляло
 * весь клиентский suite зелёным). Четвёртый стол — «Таймлапс» — держит
 * `guard-timelapse-time-strip.test.ts` (`filterFrame?.setIndicator(...)`).
 *
 * Сторож входит в обычный прогон `npm -w @etn/client test`.
 *
 * **Самопроверка (стандарт f36a5207, раздел «Самопроверка сторожа»).** Логика
 * сторожа — извлечённые чистые функции-детекторы (`filterIndicatorProblems`,
 * `caseLineViolations`, `messageCoverageViolations`, `assertionCountViolations`);
 * таблица `SELF_CHECK_CASES` содержит кейсы «должно краснить» и «должно быть
 * чисто» на КАЖДУЮ ветку каждого детектора — один ассерт на кейс; линия имён
 * `SELF_CHECK_BASELINE` сверяется с таблицей двусторонне; каждое сообщение
 * правил обязано иметь кейс (`ALL_RULE_MESSAGES` — своя линия, обе стороны
 * сверки); `assert` обёрнут Proxy-счётчиком `selfCheckAssertions`, на каждый
 * кейс требуется «число проверок > 0». Реальные проверки читают файлы
 * рендерера напрямую (`fs.readFileSync`) и отдельно — независимым прямым
 * чтением по пути, сверяясь на равенство с общим чтением.
 * Якорный блок `self-source-anchors` (`selfSourceAnchorSuite`) держит полный
 * текст каждого `it(...)` и скелет файла вне `it`; пара взаимных якорных `it`
 * ловит снятие каждого из них.
 * Границы самопроверки (записаны точно):
 *  1. Одновременное удаление строки линии `SELF_CHECK_BASELINE` и кейса
 *     `SELF_CHECK_CASES` одной пары неотличимо от «так и было» — граница
 *     только для пары «кейс + строка линии».
 *  2. Снятие якорного блока целиком или обоих якорных `it` при целых
 *     константах ловится проверкой свежести якорей
 *     (`npm run guard:anchors:check -- <путь>`/`guard-anchors-fresh.test.ts`),
 *     а не самим сторожем: позитивов-мета с шаблоном по собственному файлу
 *     в нём нет.
 *  3. Правка теста с полным пересчётом обоих хешей штатным генератором
 *     (включая подмену источника/чтения с пересчётом) — открытая граница,
 *     вынесена заказчику (решение по стандарту `f36a5207`).
 *  4. `fs.statSync`-сверка `selfSourceAnchorSuite` сравнивает длину, а не
 *     содержимое: подмена чтения собственного файла копией-фикстурой той же
 *     длины ею не ловится.
 *  5. Предикаты проверяются на присутствие функции в модуле и на присваивание
 *     в экране, а не на семантику «дефолт не в счёт» — семантику держат
 *     юнит-тесты предикатов (см. шапку).
 */

import nodeAssert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { selfSourceAnchorSuite } from './guard-helpers.js';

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

const RENDERER = path.resolve(import.meta.dirname, '..', 'src', 'renderer');

/** Ожидание проводки индикатора одного стола. */
interface FilterIndicatorExpectation {
  /** Модуль экрана. */
  readonly file: string;
  /** Переменная рукоятки общего каркаса (`FilterPanelFrameHandle`). */
  readonly frame: string;
  /** Sync-функция индикатора экрана. */
  readonly syncFn: string;
  /** Переменная «применённые критерии отличаются от дефолта». */
  readonly criteriaVar: string;
  /** Предикат «отличается от дефолта» из своего модуля. */
  readonly predicate: string;
  /** Модуль, где объявлен предикат. */
  readonly predicateFile: string;
}

/** Три новых стола волны 24а (таймлапс держит `guard-timelapse-time-strip`). */
const FILTER_INDICATORS: readonly FilterIndicatorExpectation[] = [
  {
    file: 'screens/structures/structures.ts',
    frame: 'structuresFrame',
    syncFn: 'syncStructuresFilterIndicator',
    criteriaVar: 'appliedHasCriteria',
    predicate: 'treeHasConditions',
    predicateFile: 'screens/structures/filter-panel.ts',
  },
  {
    file: 'screens/chronicle/chronicle.ts',
    frame: 'filterFrame',
    syncFn: 'syncChronicleFilterIndicator',
    criteriaVar: 'appliedFilterHasCriteria',
    predicate: 'chronicleFilterHasCriteria',
    predicateFile: 'screens/chronicle/filter-panel.ts',
  },
  {
    file: 'screens/activity/activity.ts',
    frame: 'activityFrame',
    syncFn: 'syncActivityFilterIndicator',
    criteriaVar: 'appliedHasCriteria',
    predicate: 'filterTreeHasAnyCriteria',
    predicateFile: 'lib/filter-builder.ts',
  },
];

/** Экраны, которые обязаны быть в линии (снятие строки — красный). */
const EXPECTED_SCREEN_FILES = [
  'screens/structures/structures.ts',
  'screens/chronicle/chronicle.ts',
  'screens/activity/activity.ts',
] as const;

/* ------------------------------------------------- сканер исходника (чистые) */

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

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

/** Комментарии заменяются пробелами (длина сохраняется), строки не трогаются. */
function blankComments(src: string): string {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (ch === '"' || ch === "'" || ch === '`') {
      const end = skipString(src, i);
      out += src.slice(i, end);
      i = end;
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') {
      const end = src.indexOf('\n', i);
      const stop = end === -1 ? src.length : end;
      out += ' '.repeat(stop - i);
      i = stop;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end === -1 ? src.length : end + 2;
      out += src.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/** Индекс парной закрывающей скобки от `openIndex` (строки/комментарии пропускаются). */
function balancedEnd(
  src: string,
  openIndex: number,
  open: string,
  close: string,
): number {
  let depth = 0;
  for (let i = openIndex; i < src.length; i += 1) {
    const ch = src[i]!;
    if (ch === '"' || ch === "'" || ch === '`') {
      i = skipString(src, i) - 1;
      continue;
    }
    if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Объявление `function <name>(...)... { ... }`: начало ключевого слова и тело. */
function functionDecl(
  code: string,
  name: string,
): { start: number; end: number; body: string } | null {
  const match = new RegExp(`\\bfunction\\s+${escapeRegExp(name)}\\s*\\(`).exec(code);
  if (match === null) return null;
  const openParen = code.indexOf('(', match.index);
  const closeParen = balancedEnd(code, openParen, '(', ')');
  if (closeParen < 0) return null;
  const openBrace = code.indexOf('{', closeParen);
  if (openBrace < 0) return null;
  const closeBrace = balancedEnd(code, openBrace, '{', '}');
  if (closeBrace < 0) return null;
  return {
    start: match.index,
    end: closeBrace + 1,
    body: code.slice(openBrace, closeBrace + 1),
  };
}

/** Тексты вызовов `name(...)` (со скобочным балансом, строки/комментарии пропускаются). */
function callTexts(fragment: string, name: string): string[] {
  const code = blankComments(fragment);
  const out: string[] = [];
  const needle = `${name}(`;
  let from = 0;
  for (;;) {
    const at = code.indexOf(needle, from);
    if (at === -1) break;
    const before = at === 0 ? '' : code[at - 1]!;
    if (/[\w$]/.test(before)) {
      from = at + needle.length;
      continue;
    }
    const openParen = at + name.length;
    const close = balancedEnd(code, openParen, '(', ')');
    if (close < 0) {
      from = at + needle.length;
      continue;
    }
    out.push(code.slice(at, close + 1));
    from = close + 1;
  }
  return out;
}

/** Тело колбэка свойства `prop` (`... => { ... }`) внутри текста вызова. */
function propertyCallbackBody(callText: string, prop: string): string | null {
  const code = blankComments(callText);
  const match = new RegExp(`\\b${escapeRegExp(prop)}\\s*:`).exec(code);
  if (match === null) return null;
  const after = match.index + match[0].length;
  const openBrace = code.indexOf('{', after);
  if (openBrace < 0) return null;
  const closeBrace = balancedEnd(code, openBrace, '{', '}');
  if (closeBrace < 0) return null;
  return code.slice(openBrace, closeBrace + 1);
}

/* ------------------------------------------------ детектор и самопроверка */

interface FilterIndicatorSubject extends FilterIndicatorExpectation {
  readonly text: string;
  readonly predicateText: string;
}

/**
 * Нарушения проводки индикатора на столах. Пусто — все три стола проводят
 * индикатор через общий каркас по предикату «отличается от дефолта».
 */
function filterIndicatorProblems(subjects: ReadonlyArray<FilterIndicatorSubject>): string[] {
  if (subjects.length === 0) {
    return ['линия FILTER_INDICATORS пуста — перечень столов не сокращается до нуля'];
  }
  const problems: string[] = [];
  for (const subject of subjects) {
    const { file, frame, syncFn, criteriaVar, predicate, predicateFile } = subject;
    if (subject.text === '') {
      problems.push(`${file}: файл не найден`);
      continue;
    }
    const code = blankComments(subject.text);
    const syncDecl = functionDecl(code, syncFn);
    if (syncDecl === null) {
      problems.push(`${file}: нет sync-функции ${syncFn}`);
      continue;
    }
    const receiver = /([A-Za-z_$][\w$]*)\s*\.\s*setIndicator\s*\(/.exec(syncDecl.body);
    if (receiver === null) {
      problems.push(`${file}: ${syncFn} не вызывает setIndicator(...)`);
    } else {
      const correct = new RegExp(
        `([A-Za-z_$][\\w$]*)\\s*\\.\\s*setIndicator\\s*\\(\\s*${escapeRegExp(criteriaVar)}` +
          `\\s*&&\\s*\\1\\.isHidden\\(\\)\\s*\\)`,
      );
      if (!correct.test(syncDecl.body) || !new RegExp(`\\b${escapeRegExp(frame)}\\b`).test(syncDecl.body)) {
        problems.push(`${file}: ${syncFn}: setIndicator не по правилу «критерии && скрытость»`);
      }
    }

    const mountCalls = callTexts(code, 'mountFilterPanelFrame');
    if (mountCalls.length === 0) {
      problems.push(`${file}: нет вызова mountFilterPanelFrame({...})`);
    } else {
      const mountCall = mountCalls[mountCalls.length - 1]!;
      if (!/\bonHiddenChange\s*:/.test(mountCall)) {
        problems.push(`${file}: каркас не подписывает onHiddenChange`);
      } else {
        const callbackBody = propertyCallbackBody(mountCall, 'onHiddenChange');
        if (callbackBody === null || callTexts(callbackBody, syncFn).length === 0) {
          problems.push(`${file}: onHiddenChange не вызывает ${syncFn}()`);
        }
      }
    }

    const rest = code.slice(0, syncDecl.start) + code.slice(syncDecl.end);
    if (callTexts(rest, syncFn).length < 2) {
      problems.push(`${file}: ${syncFn}() не вызывается вне onHiddenChange`);
    }

    if (!new RegExp(`\\b${escapeRegExp(criteriaVar)}\\s*=\\s*${escapeRegExp(predicate)}\\s*\\(`).test(code)) {
      problems.push(`${file}: ${criteriaVar} не присваивается предикатом ${predicate}(...)`);
    }
    if (
      !new RegExp(`\\bfunction\\s+${escapeRegExp(predicate)}\\s*\\(`).test(
        blankComments(subject.predicateText),
      )
    ) {
      problems.push(`${predicateFile}: нет функции ${predicate}`);
    }
    if (code.includes('fp-toggle--indicator')) {
      problems.push(
        `${file}: своя копия кнопки-индикатора (fp-toggle--indicator) — только общий каркас`,
      );
    }
  }
  return problems;
}

/** Нарушения счётчика проверок: кейс обязан выполнить хотя бы одну проверку. */
function assertionCountViolations(caseName: string, before: number, after: number): string[] {
  if (after > before) return [];
  return [`кейс самопроверки «${caseName}» не выполнил ни одной проверки`];
}

/**
 * Двусторонняя сверка линии имён кейсов с таблицей кейсов: пустая линия,
 * строка линии без кейса и кейс вне линии — красный.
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
    ...baseline.filter((name) => !names.has(name)).map((name) => `${name}: кейс линии ${lineName} снят`),
    ...[...names]
      .filter((name) => !baseline.includes(name))
      .map((name) => `${name}: кейса нет в линии ${lineName}`),
  ];
}

/** Сверка перечня сообщений правил с покрытием фикстурных кейсов. */
function messageCoverageViolations(
  messages: readonly string[],
  cases: readonly { name: string; expected: readonly string[] }[],
): string[] {
  if (messages.length === 0) {
    return ['линия сообщений правил пуста — перечень правил не сокращается до нуля'];
  }
  const covered = new Set(cases.flatMap((testCase) => testCase.expected));
  const known = new Set(messages);
  return [
    ...messages.filter((message) => !covered.has(message)).map((message) => `правило без фикстурного кейса: ${message}`),
    ...[...covered]
      .filter((message) => !known.has(message))
      .map((message) => `сообщение кейса вне списка правил: ${message}`),
  ];
}

/* ------------------------------------------------------------------ фикстуры */

const FIXTURE_EXPECT: FilterIndicatorExpectation = {
  file: 'screens/x.ts',
  frame: 'screenFrame',
  syncFn: 'syncScreenFilterIndicator',
  criteriaVar: 'appliedHasCriteria',
  predicate: 'screenHasCriteria',
  predicateFile: 'screens/x-filter-panel.ts',
};

const GOOD_PREDICATE_TEXT = 'export function screenHasCriteria(): boolean {\n  return true;\n}\n';

const GOOD_SCREEN_TEXT = [
  'let appliedHasCriteria = false;',
  'let screenFrame: FilterPanelFrameHandle | null = null;',
  'function syncScreenFilterIndicator(): void {',
  '  const frame = screenFrame;',
  '  if (frame === null) return;',
  '  frame.setIndicator(appliedHasCriteria && frame.isHidden());',
  '}',
  'function mount(): void {',
  '  screenFrame = mountFilterPanelFrame({',
  '    container: host,',
  '    panel,',
  '    splitter,',
  '    onHiddenChange: () => {',
  '      syncScreenFilterIndicator();',
  '    },',
  '  });',
  '  syncScreenFilterIndicator();',
  '}',
  'async function reload(): Promise<void> {',
  '  appliedHasCriteria = screenHasCriteria();',
  '  syncScreenFilterIndicator();',
  '}',
  '',
].join('\n');

interface DetectorFixture {
  name: string;
  expected: readonly string[];
  run: () => string[];
}

function fixtureProblems(text: string, predicateText: string = GOOD_PREDICATE_TEXT): string[] {
  return filterIndicatorProblems([{ ...FIXTURE_EXPECT, text, predicateText }]);
}

const DETECTOR_FIXTURES: ReadonlyArray<DetectorFixture> = [
  {
    name: 'filterIndicatorProblems: пустая линия FILTER_INDICATORS — красный',
    expected: ['линия FILTER_INDICATORS пуста — перечень столов не сокращается до нуля'],
    run: () => filterIndicatorProblems([]),
  },
  {
    name: 'filterIndicatorProblems: файл не найден — красный',
    expected: ['screens/x.ts: файл не найден'],
    run: () => fixtureProblems(''),
  },
  {
    name: 'filterIndicatorProblems: нет sync-функции — красный',
    expected: ['screens/x.ts: нет sync-функции syncScreenFilterIndicator'],
    run: () =>
      fixtureProblems(GOOD_SCREEN_TEXT.replace('function syncScreenFilterIndicator', 'function otherSync')),
  },
  {
    name: 'filterIndicatorProblems: setIndicator не вызывается — красный',
    expected: ['screens/x.ts: syncScreenFilterIndicator не вызывает setIndicator(...)'],
    run: () =>
      fixtureProblems(
        GOOD_SCREEN_TEXT.replace('  frame.setIndicator(appliedHasCriteria && frame.isHidden());\n', ''),
      ),
  },
  {
    name: 'filterIndicatorProblems: setIndicator без скрытости — красный',
    expected: ['screens/x.ts: syncScreenFilterIndicator: setIndicator не по правилу «критерии && скрытость»'],
    run: () =>
      fixtureProblems(
        GOOD_SCREEN_TEXT.replace(
          'frame.setIndicator(appliedHasCriteria && frame.isHidden())',
          'frame.setIndicator(appliedHasCriteria)',
        ),
      ),
  },
  {
    name: 'filterIndicatorProblems: нет mountFilterPanelFrame — красный',
    expected: ['screens/x.ts: нет вызова mountFilterPanelFrame({...})'],
    run: () => fixtureProblems(GOOD_SCREEN_TEXT.replace('mountFilterPanelFrame({', 'otherMount({')),
  },
  {
    name: 'filterIndicatorProblems: нет onHiddenChange — красный',
    expected: ['screens/x.ts: каркас не подписывает onHiddenChange'],
    run: () =>
      fixtureProblems(
        GOOD_SCREEN_TEXT.replace(
          '    onHiddenChange: () => {\n      syncScreenFilterIndicator();\n    },\n',
          '',
        ),
      ),
  },
  {
    name: 'filterIndicatorProblems: onHiddenChange не зовёт sync — красный',
    expected: ['screens/x.ts: onHiddenChange не вызывает syncScreenFilterIndicator()'],
    run: () =>
      fixtureProblems(GOOD_SCREEN_TEXT.replace('      syncScreenFilterIndicator();', '      void 0;')),
  },
  {
    name: 'filterIndicatorProblems: sync не вызывается вне onHiddenChange — красный',
    expected: ['screens/x.ts: syncScreenFilterIndicator() не вызывается вне onHiddenChange'],
    run: () => fixtureProblems(GOOD_SCREEN_TEXT.replace(/^ {2}syncScreenFilterIndicator\(\);\n/gm, '')),
  },
  {
    name: 'filterIndicatorProblems: предикат не присваивается — красный',
    expected: ['screens/x.ts: appliedHasCriteria не присваивается предикатом screenHasCriteria(...)'],
    run: () =>
      fixtureProblems(
        GOOD_SCREEN_TEXT.replace('appliedHasCriteria = screenHasCriteria();', 'appliedHasCriteria = true;'),
      ),
  },
  {
    name: 'filterIndicatorProblems: предикат не объявлен функцией — красный',
    expected: ['screens/x-filter-panel.ts: нет функции screenHasCriteria'],
    run: () =>
      fixtureProblems(GOOD_SCREEN_TEXT, 'export function otherCriteria(): boolean { return true; }'),
  },
  {
    name: 'filterIndicatorProblems: своя копия кнопки-индикатора — красный',
    expected: ['screens/x.ts: своя копия кнопки-индикатора (fp-toggle--indicator) — только общий каркас'],
    run: () =>
      fixtureProblems(
        `${GOOD_SCREEN_TEXT}function copy(el: HTMLElement): void { el.classList.add('fp-toggle--indicator'); }\n`,
      ),
  },
  {
    name: 'filterIndicatorProblems: согласованный экран — чисто',
    expected: [],
    run: () => fixtureProblems(GOOD_SCREEN_TEXT),
  },
];

interface SelfCheckCase {
  name: string;
  run: () => void;
}

const HELPER_CASES: ReadonlyArray<SelfCheckCase> = [
  {
    name: 'счётчик проверок: проверка выполнена — чисто',
    run: () => assert.deepEqual(assertionCountViolations('проба', 0, 1), []),
  },
  {
    name: 'счётчик проверок: нулевое число проверок — красный',
    run: () =>
      assert.deepEqual(assertionCountViolations('проба', 0, 0), [
        'кейс самопроверки «проба» не выполнил ни одной проверки',
      ]),
  },
  {
    name: 'линия кейсов: пустая линия',
    run: () =>
      assert.deepEqual(caseLineViolations('проба', [], [{ name: 'кейс' }]), [
        'линия проба пуста — перечень кейсов не сокращается до нуля',
      ]),
  },
  {
    name: 'линия кейсов: строка линии без кейса',
    run: () =>
      assert.deepEqual(caseLineViolations('проба', ['снятый', 'живой'], [{ name: 'живой' }]), [
        'снятый: кейс линии проба снят',
      ]),
  },
  {
    name: 'линия кейсов: кейс вне линии',
    run: () =>
      assert.deepEqual(
        caseLineViolations('проба', ['известный'], [{ name: 'известный' }, { name: 'лишний' }]),
        ['лишний: кейса нет в линии проба'],
      ),
  },
  {
    name: 'линия кейсов: согласована',
    run: () => assert.deepEqual(caseLineViolations('проба', ['кейс'], [{ name: 'кейс' }]), []),
  },
  {
    name: 'сообщения правил: пустая линия',
    run: () =>
      assert.deepEqual(messageCoverageViolations([], [{ name: 'кейс', expected: [] }]), [
        'линия сообщений правил пуста — перечень правил не сокращается до нуля',
      ]),
  },
  {
    name: 'сообщения правил: правило без кейса',
    run: () =>
      assert.deepEqual(messageCoverageViolations(['rule'], [{ name: 'кейс', expected: [] }]), [
        'правило без фикстурного кейса: rule',
      ]),
  },
  {
    name: 'сообщения правил: сообщение кейса вне линии',
    run: () =>
      assert.deepEqual(
        messageCoverageViolations(['rule'], [{ name: 'кейс', expected: ['rule', 'other'] }]),
        ['сообщение кейса вне списка правил: other'],
      ),
  },
  {
    name: 'сообщения правил: покрытие согласовано',
    run: () =>
      assert.deepEqual(messageCoverageViolations(['rule'], [{ name: 'кейс', expected: ['rule'] }]), []),
  },
];

const SELF_CHECK_CASES: ReadonlyArray<SelfCheckCase> = [
  ...DETECTOR_FIXTURES.map((fixture) => ({
    name: fixture.name,
    run: () => assert.deepEqual(fixture.run(), [...fixture.expected]),
  })),
  ...HELPER_CASES,
];

/** Базовая линия имён кейсов самопроверки: снимок таблицы `SELF_CHECK_CASES`. */
const SELF_CHECK_BASELINE: readonly string[] = [
  'filterIndicatorProblems: пустая линия FILTER_INDICATORS — красный',
  'filterIndicatorProblems: файл не найден — красный',
  'filterIndicatorProblems: нет sync-функции — красный',
  'filterIndicatorProblems: setIndicator не вызывается — красный',
  'filterIndicatorProblems: setIndicator без скрытости — красный',
  'filterIndicatorProblems: нет mountFilterPanelFrame — красный',
  'filterIndicatorProblems: нет onHiddenChange — красный',
  'filterIndicatorProblems: onHiddenChange не зовёт sync — красный',
  'filterIndicatorProblems: sync не вызывается вне onHiddenChange — красный',
  'filterIndicatorProblems: предикат не присваивается — красный',
  'filterIndicatorProblems: предикат не объявлен функцией — красный',
  'filterIndicatorProblems: своя копия кнопки-индикатора — красный',
  'filterIndicatorProblems: согласованный экран — чисто',
  'счётчик проверок: проверка выполнена — чисто',
  'счётчик проверок: нулевое число проверок — красный',
  'линия кейсов: пустая линия',
  'линия кейсов: строка линии без кейса',
  'линия кейсов: кейс вне линии',
  'линия кейсов: согласована',
  'сообщения правил: пустая линия',
  'сообщения правил: правило без кейса',
  'сообщения правил: сообщение кейса вне линии',
  'сообщения правил: покрытие согласовано',
];

/** Все сообщения правил сторожа: каждое обязано быть покрыто фикстурным кейсом. */
const ALL_RULE_MESSAGES: readonly string[] = [
  'линия FILTER_INDICATORS пуста — перечень столов не сокращается до нуля',
  'screens/x.ts: файл не найден',
  'screens/x.ts: нет sync-функции syncScreenFilterIndicator',
  'screens/x.ts: syncScreenFilterIndicator не вызывает setIndicator(...)',
  'screens/x.ts: syncScreenFilterIndicator: setIndicator не по правилу «критерии && скрытость»',
  'screens/x.ts: нет вызова mountFilterPanelFrame({...})',
  'screens/x.ts: каркас не подписывает onHiddenChange',
  'screens/x.ts: onHiddenChange не вызывает syncScreenFilterIndicator()',
  'screens/x.ts: syncScreenFilterIndicator() не вызывается вне onHiddenChange',
  'screens/x.ts: appliedHasCriteria не присваивается предикатом screenHasCriteria(...)',
  'screens/x-filter-panel.ts: нет функции screenHasCriteria',
  'screens/x.ts: своя копия кнопки-индикатора (fp-toggle--indicator) — только общий каркас',
];

function readSubjects(): FilterIndicatorSubject[] {
  return FILTER_INDICATORS.map((expectation) => ({
    ...expectation,
    text: fs.readFileSync(path.join(RENDERER, expectation.file), 'utf8'),
    predicateText: fs.readFileSync(path.join(RENDERER, expectation.predicateFile), 'utf8'),
  }));
}

describe('guard-filter-indicator: индикатор кнопки панели отборов на трёх столах (7bc5c36d)', () => {
  it('линии включения по данным и таблица самопроверки не пусты', () => {
    assert.ok(FILTER_INDICATORS.length > 0, 'линия FILTER_INDICATORS пуста');
    assert.ok(EXPECTED_SCREEN_FILES.length > 0, 'линия EXPECTED_SCREEN_FILES пуста');
    assert.ok(SELF_CHECK_CASES.length > 0, 'таблица SELF_CHECK_CASES пуста');
    assert.ok(SELF_CHECK_BASELINE.length > 0, 'линия SELF_CHECK_BASELINE пуста');
    assert.ok(ALL_RULE_MESSAGES.length > 0, 'линия ALL_RULE_MESSAGES пуста');
  });

  it('три новых стола проводят индикатор через общий каркас по предикату отбора', () => {
    assert.deepEqual(
      FILTER_INDICATORS.map((screen) => screen.file),
      [...EXPECTED_SCREEN_FILES],
      'линия FILTER_INDICATORS обязана содержать ровно три новых стола волны 24а',
    );
    const problems = filterIndicatorProblems(readSubjects());
    assert.deepEqual(problems, [], problems.join('\n'));
    // Независимое чтение реальных файлов по пути: подмена общего чтения
    // фикстурой и реальное нарушение в экране краснят прямой проверкой.
    for (const expectation of FILTER_INDICATORS) {
      const directText = fs.readFileSync(path.join(RENDERER, expectation.file), 'utf8');
      const directPredicate = fs.readFileSync(path.join(RENDERER, expectation.predicateFile), 'utf8');
      const shared = readSubjects().find((subject) => subject.file === expectation.file);
      assert.equal(
        shared?.text,
        directText,
        `${expectation.file}: общее чтение сторожа совпадает с прямым чтением файла`,
      );
      assert.equal(
        shared?.predicateText,
        directPredicate,
        `${expectation.predicateFile}: общее чтение предиката совпадает с прямым чтением файла`,
      );
      assert.deepEqual(
        filterIndicatorProblems([{ ...expectation, text: directText, predicateText: directPredicate }]),
        [],
        `${expectation.file}: прямой прогон детектора по реальному файлу чист`,
      );
    }
  });

  it('самопроверка логики сторожа', () => {
    for (const testCase of SELF_CHECK_CASES) {
      const before = selfCheckAssertions;
      testCase.run();
      const after = selfCheckAssertions;
      assert.deepEqual(
        assertionCountViolations(testCase.name, before, after),
        [],
        `кейс самопроверки «${testCase.name}» обязан выполнить проверку`,
      );
    }
  });

  it('линия имён кейсов самопроверки совпадает с таблицей (двусторонняя)', () => {
    assert.deepEqual(
      caseLineViolations('SELF_CHECK_BASELINE', SELF_CHECK_BASELINE, SELF_CHECK_CASES),
      [],
    );
  });

  it('каждое сообщение правил покрыто фикстурным кейсом (двусторонняя)', () => {
    assert.deepEqual(
      messageCoverageViolations(
        ALL_RULE_MESSAGES,
        DETECTOR_FIXTURES.map((fixture) => ({ name: fixture.name, expected: fixture.expected })),
      ),
      [],
    );
  });
});

/* self-source-anchors:start */
/**
 * Якорь самопроверки: полный текст каждого верхнеуровневого `it(...)` удержан
 * `SELF_SOURCE_ANCHORS`, остальной код — хешем скелета `SELF_SOURCE_SKELETON_HASH`
 * (пересчёт — `npm run guard:anchors -- <путь файла>`, свежесть —
 * `guard-anchors-fresh.test.ts`, два взаимных якорных `it` — `selfSourceAnchorSuite`).
 */
const SELF_SOURCE_SKELETON_HASH = '049762f6de601d08';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'линии включения по данным и таблица самопроверки не пусты', hash: 'bfffe858e005b56f' },
  { name: 'три новых стола проводят индикатор через общий каркас по предикату отбора', hash: '6406829e9dbabceb' },
  { name: 'самопроверка логики сторожа', hash: 'dc51b468d551ea3e' },
  { name: 'линия имён кейсов самопроверки совпадает с таблицей (двусторонняя)', hash: '6763dca1bcdb5e30' },
  { name: 'каждое сообщение правил покрыто фикстурным кейсом (двусторонняя)', hash: 'adf39ebf1b73252c' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(
  import.meta.url,
  'guard-filter-indicator.test.ts',
  SELF_SOURCE_SKELETON_HASH,
  SELF_SOURCE_ANCHORS,
);
