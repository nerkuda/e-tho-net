/**
 * Сторож раскладки строки итогов «Структур мыслей» (задача 62ad518e; круг 2).
 *
 * Раскладка в юнит-тестах идёт на DOM-шиме, без геометрии, поэтому контракт,
 * нарушение которого видно только на экране, закрепляется структурно по
 * `client/src/renderer/styles/filter-panel.css` (комментарии сняты):
 *
 *   1. обёртка результатов `.st-results-wrap` — flex-колонка, а `.st-results`
 *      остаётся прокручиваемым хостом (`flex: 1 1 auto; min-width: 0;
 *      min-height: 0; overflow-y: auto`), чтобы строка итогов не скроллилась
 *      вместе с деревом;
 *   2. строка итогов `.st-summary` — `flex: 0 0 auto`, flex-контейнер с
 *      `flex-wrap: wrap` и `align-items: center`, без `position: sticky` поверх
 *      строк результата (сиблинг, а не наложение);
 *   3. на узком окне строка переносится (`flex-wrap: wrap`), счётчик
 *      `.st-summary-count` усекается многоточием (`min-width: 0`,
 *      `overflow: hidden`, `ellipsis`, `nowrap`), кнопка «Вниз»
 *      `.st-summary-down` не сжимается; индикатор масштаба `.st-summary-zoom`
 *      прижат вправо (`margin-left: auto`), не задаёт числовую ширину и не
 *      дублирует `flex`/`white-space` общего `.ui-zoom`
 *      (`lib/ui/zoom-indicator.css`, вид и его сторож — `guard-search-row-bounds`);
 *      числовых ширин нет — горизонтального переполнения и наложения на дерево
 *      нет;
 *   4. скрытая панель отбора (`fp-hidden`) оставляет слева плавающую кнопку
 *      `.fp-toggle` — строка резервирует отступ `padding-left: 40px`, чтобы не
 *      закрыть счётчик;
 *   5. фон/тинт, позиционирование и padding `.st-results` сохранены (см. также
 *      `guard-wallpaper-tint`, `layer-colors`, `guard-ui-hit-area`).
 *
 * Каскад. Правила селектора собираются ВСЕ (`ruleBodies`), действует последнее
 * объявление свойства (`lastDeclaration`) — дубль правила ниже по файлу
 * перекрывает прежнее значение (как в `guard-search-row-bounds`). Поэтому
 * `.st-summary { position: sticky; }` в конце файла краснит, как и дубли
 * `.st-results-wrap`/`.st-results` и прочих селекторов контракта.
 *
 * Самопроверка (стандарт f36a5207). Логика сторожа — чистые функции
 * `ruleBodies`, `lastDeclaration`, `summaryLayoutViolations`,
 * `caseLineViolations`, `messageCoverageViolations`. Таблица `LAYOUT_CASES`
 * держит «должно краснить» на каждое правило контракта и «должно быть чисто»
 * (чистая фикстура и реальный `filter-panel.css` — позитив). Линии включения по
 * данным: `LAYOUT_BASELINE` — двусторонняя сверка имён кейсов (снятие строки
 * кейса или строки линии краснит); `ALL_RULE_MESSAGES` — каждое сообщение
 * правила обязано быть покрыто кейсом, линия не пуста, сообщение кейса вне
 * линии краснит. Помощники линий удержаны `FIXTURE_SELF_CHECK_CASES` со своей
 * линией `FIXTURE_SELF_CHECK_BASELINE` (пустота и каждая сторона сверки —
 * отдельным кейсом: прямая «правило без кейса», обратная «сообщение кейса вне
 * линии»). Позитив реального файла удержан дважды: в цикле база кейса
 * `base: 'real'` сверяется с `CSS`, плюс независимая прямая проверка
 * `summaryLayoutViolations(readCss('styles/filter-panel.css'))` — подмена базы
 * на фикстуру и реальное нарушение в файле краснят. Одновременное удаление
 * строки линии и строки кейса (или сообщения правила и его кейса) краснит
 * якорь скелета и тексты `it`;
 * `position: sticky` ловится по эффективному последнему объявлению `position`
 * (ранний sticky, перекрытый поздним `static`, — не нарушение каскада).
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
import {
  selfSourceAnchorHash,
  selfSourceAnchorsViolations,
  selfSourceSkeletonHash,
  selfSourceSkeletonViolations,
} from './guard-helpers.js';

const RENDERER = path.resolve(import.meta.dirname, '..', 'src', 'renderer');

/** Читает CSS-файл рендерера и снимает комментарии (путь — не содержимое). */
function readCss(rel: string): string {
  return fs
    .readFileSync(path.join(RENDERER, rel), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, ' ');
}

/** Комментарии сняты: упоминания селекторов в пояснениях — не правила. */
const CSS = readCss('styles/filter-panel.css');

/** Схлопывает пробелы и снимает комментарии. */
function norm(value: string): string {
  return value.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\s+/g, ' ').trim();
}

/** Разобранное правило CSS: точный селектор и нормализованное тело. */
interface CssRule {
  selector: string;
  body: string;
}

/**
 * Разбор правил CSS в порядке каскада. Вложенные at-правила (`@container`,
 * `@keyframes`) раскрываются; объявления внутри блока не смешиваются с
 * селекторами. Строк с фигурными скобками в сетке стилей нет.
 */
function parseRules(css: string, start = 0, end = css.length, out: CssRule[] = []): CssRule[] {
  let i = start;
  while (i < end) {
    while (i < end && /\s/.test(css.charAt(i))) i += 1;
    if (i >= end) break;
    if (css.charAt(i) === '}') {
      i += 1;
      continue;
    }
    const headerStart = i;
    while (i < end && css.charAt(i) !== '{' && css.charAt(i) !== '}' && css.charAt(i) !== ';') {
      i += 1;
    }
    if (i >= end) break;
    if (css.charAt(i) === ';' || css.charAt(i) === '}') {
      i += 1;
      continue;
    }
    const prelude = norm(css.slice(headerStart, i));
    let depth = 0;
    let j = i;
    while (j < end) {
      if (css.charAt(j) === '{') depth += 1;
      else if (css.charAt(j) === '}') {
        depth -= 1;
        if (depth === 0) break;
      }
      j += 1;
    }
    const bodyStart = i + 1;
    if (prelude.startsWith('@')) {
      parseRules(css, bodyStart, j, out);
    } else if (prelude !== '') {
      out.push({ selector: prelude, body: norm(css.slice(bodyStart, j)) });
    }
    i = j + 1;
  }
  return out;
}

/** Тела ВСЕХ правил точного селектора — в порядке каскада. */
function ruleBodies(css: string, selector: string): string[] {
  return parseRules(css)
    .filter((rule) => rule.selector === selector)
    .map((rule) => rule.body);
}

/**
 * Последнее объявление свойства в каскаде тел правил: дубль правила ниже по
 * файлу перекрывает прежнее значение, свойства разных вхождений складываются.
 * `null` — свойство не объявлено.
 */
function lastDeclaration(bodies: readonly string[], property: string): string | null {
  const re = new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`, 'g');
  let value: string | null = null;
  for (const body of bodies) {
    re.lastIndex = 0;
    for (const match of body.matchAll(re)) value = match[1]!.trim();
  }
  return value;
}

/** Нарушения раскладки строки итогов и обёртки результатов. */
function summaryLayoutViolations(css: string): string[] {
  const out: string[] = [];
  const wrap = ruleBodies(css, '.st-results-wrap');
  if (wrap.length === 0) out.push('нет правила .st-results-wrap');
  else {
    if (lastDeclaration(wrap, 'display') !== 'flex') out.push('обёртка результатов не flex');
    if (lastDeclaration(wrap, 'flex-direction') !== 'column') out.push('обёртка результатов не колонка');
    if (lastDeclaration(wrap, 'flex') !== '1 1 auto') out.push('обёртка результатов не растягивается');
    if (lastDeclaration(wrap, 'min-width') !== '0') out.push('у обёртки результатов нет min-width: 0');
    if (lastDeclaration(wrap, 'min-height') !== '0') out.push('у обёртки результатов нет min-height: 0');
  }

  const summary = ruleBodies(css, '.st-summary');
  if (summary.length === 0) out.push('нет правила .st-summary');
  else {
    if (lastDeclaration(summary, 'flex') !== '0 0 auto') out.push('строка итогов не flex: 0 0 auto');
    if (lastDeclaration(summary, 'display') !== 'flex') out.push('строка итогов не flex-контейнер');
    if (lastDeclaration(summary, 'flex-wrap') !== 'wrap') out.push('строка итогов не переносит содержимое');
    if (lastDeclaration(summary, 'align-items') !== 'center') out.push('элементы строки итогов не выровнены');
    const position = lastDeclaration(summary, 'position');
    if (position !== null && /^sticky(?:\s*!important)?$/.test(position)) {
      out.push('строка итогов — position: sticky (должна быть сиблингом вне прокрутки)');
    }
  }

  const count = ruleBodies(css, '.st-summary-count');
  if (count.length === 0) out.push('нет правила .st-summary-count');
  else {
    if (lastDeclaration(count, 'min-width') !== '0') out.push('счётчик не усекается (нет min-width: 0)');
    if (lastDeclaration(count, 'overflow') !== 'hidden') out.push('счётчик не усекается (нет overflow: hidden)');
    if (lastDeclaration(count, 'text-overflow') !== 'ellipsis') out.push('счётчик без многоточия');
    if (lastDeclaration(count, 'white-space') !== 'nowrap') out.push('счётчик переносится');
    if (lastDeclaration(count, 'width') !== null) out.push('счётчику задана числовая ширина');
  }

  const down = ruleBodies(css, '.st-summary-down');
  if (down.length === 0) out.push('нет правила .st-summary-down');
  else if (lastDeclaration(down, 'flex') !== '0 0 auto') out.push('кнопка «Вниз» сжимается');

  const zoom = ruleBodies(css, '.st-summary-zoom');
  if (zoom.length === 0) out.push('нет правила .st-summary-zoom');
  else {
    if (lastDeclaration(zoom, 'margin-left') !== 'auto') out.push('индикатор масштаба не прижат вправо');
    if (lastDeclaration(zoom, 'width') !== null) out.push('индикатору масштаба задана числовая ширина');
    if (lastDeclaration(zoom, 'flex') !== null) out.push('индикатор масштаба дублирует flex общего .ui-zoom');
    if (lastDeclaration(zoom, 'white-space') !== null) {
      out.push('индикатор масштаба дублирует white-space общего .ui-zoom');
    }
  }

  const hidden = ruleBodies(css, '.fp-host.fp-hidden > .st-results-wrap > .st-summary');
  if (hidden.length === 0) out.push('нет отступа под кнопку скрытой панели отбора');
  else if (lastDeclaration(hidden, 'padding-left') !== '40px') {
    out.push('отступ строки итогов при fp-hidden не 40px');
  }

  const results = ruleBodies(css, '.st-results');
  if (results.length === 0) out.push('нет правила .st-results');
  else {
    if (lastDeclaration(results, 'flex') !== '1 1 auto') out.push('.st-results не flex: 1 1 auto');
    if (lastDeclaration(results, 'min-height') !== '0') out.push('у .st-results нет min-height: 0');
    if (lastDeclaration(results, 'min-width') !== '0') out.push('у .st-results нет min-width: 0');
    if (lastDeclaration(results, 'overflow-y') !== 'auto') out.push('.st-results не прокручивается');
    if (lastDeclaration(results, 'position') !== 'relative') out.push('.st-results потерял position: relative');
    if (lastDeclaration(results, 'padding') !== '16px 18px 60px') out.push('padding .st-results изменён');
    if (!(lastDeclaration(results, 'background') ?? '').includes('var(--layer-bg, var(--bg))')) {
      out.push('фон .st-results потерял слой --layer-bg');
    }
  }
  return out;
}

/**
 * Полный перечень сообщений правил сторожа: каждое обязано иметь фикстурный
 * кейс, а кейс не может ожидать сообщение вне перечня.
 */
const ALL_RULE_MESSAGES = [
  'нет правила .st-results-wrap',
  'обёртка результатов не flex',
  'обёртка результатов не колонка',
  'обёртка результатов не растягивается',
  'у обёртки результатов нет min-width: 0',
  'у обёртки результатов нет min-height: 0',
  'нет правила .st-summary',
  'строка итогов не flex: 0 0 auto',
  'строка итогов не flex-контейнер',
  'строка итогов не переносит содержимое',
  'элементы строки итогов не выровнены',
  'строка итогов — position: sticky (должна быть сиблингом вне прокрутки)',
  'нет правила .st-summary-count',
  'счётчик не усекается (нет min-width: 0)',
  'счётчик не усекается (нет overflow: hidden)',
  'счётчик без многоточия',
  'счётчик переносится',
  'счётчику задана числовая ширина',
  'нет правила .st-summary-down',
  'кнопка «Вниз» сжимается',
  'нет правила .st-summary-zoom',
  'индикатор масштаба не прижат вправо',
  'индикатору масштаба задана числовая ширина',
  'индикатор масштаба дублирует flex общего .ui-zoom',
  'индикатор масштаба дублирует white-space общего .ui-zoom',
  'нет отступа под кнопку скрытой панели отбора',
  'отступ строки итогов при fp-hidden не 40px',
  'нет правила .st-results',
  '.st-results не flex: 1 1 auto',
  'у .st-results нет min-height: 0',
  'у .st-results нет min-width: 0',
  '.st-results не прокручивается',
  '.st-results потерял position: relative',
  'padding .st-results изменён',
  'фон .st-results потерял слой --layer-bg',
];

/** Линия кейсов: пустая линия, снятый кейс и кейс вне линии — красный. */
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
    ...[...names].filter((name) => !baseline.includes(name)).map((name) => `${name}: кейса нет в линии ${lineName}`),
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
    ...messages
      .filter((message) => !covered.has(message))
      .map((message) => `правило без фикстурного кейса: ${message}`),
    ...[...covered]
      .filter((message) => !known.has(message))
      .map((message) => `сообщение кейса вне списка правил: ${message}`),
  ];
}

/** Чистая фикстура раскладки: все правила контракта без нарушений. */
const CLEAN_FIXTURE_CSS = [
  '.st-results-wrap { flex: 1 1 auto; min-width: 0; min-height: 0; display: flex; flex-direction: column; }',
  '.st-summary { flex: 0 0 auto; display: flex; flex-wrap: wrap; align-items: center; }',
  '.st-summary-count { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
  '.st-summary-down { flex: 0 0 auto; }',
  '.st-summary-zoom { margin-left: auto; }',
  '.fp-host.fp-hidden > .st-results-wrap > .st-summary { padding-left: 40px; }',
  '.st-results { position: relative; flex: 1 1 auto; min-width: 0; min-height: 0; overflow-y: auto; ' +
    'padding: 16px 18px 60px; background: var(--layer-bg, var(--bg)); }',
].join('\n');

/** Заменяет фрагмент внутри правила точного селектора (фикстура — однострочная). */
function replaceInRule(css: string, selector: string, from: string, to: string): string {
  const marker = `${selector} {`;
  const start = css.indexOf(marker);
  if (start === -1) return css;
  const end = css.indexOf('}', start);
  if (end === -1) return css;
  const block = css.slice(start, end + 1);
  if (!block.includes(from)) return css;
  return css.slice(0, start) + block.replace(from, to) + css.slice(end + 1);
}

/** Удаляет правило точного селектора из однострочной фикстуры. */
function dropRule(css: string, selector: string): string {
  const marker = `${selector} {`;
  const start = css.indexOf(marker);
  if (start === -1) return css;
  const end = css.indexOf('}', start);
  if (end === -1) return css;
  return css.slice(0, start) + css.slice(end + 1);
}

/** Кейс самопроверки раскладки: база, мутация и точный список нарушений. */
interface LayoutCase {
  name: string;
  base: 'fixture' | 'real';
  mutate?: (css: string) => string;
  expected: string[];
}

const LAYOUT_CASES: LayoutCase[] = [
  { name: 'чистый контроль: фикстура раскладки', base: 'fixture', expected: [] },
  { name: 'реальный filter-panel.css', base: 'real', expected: [] },
  {
    name: 'wrap: правило удалено',
    base: 'fixture',
    mutate: (css) => dropRule(css, '.st-results-wrap'),
    expected: ['нет правила .st-results-wrap'],
  },
  {
    name: 'wrap: не flex',
    base: 'fixture',
    mutate: (css) => replaceInRule(css, '.st-results-wrap', 'display: flex;', 'display: block;'),
    expected: ['обёртка результатов не flex'],
  },
  {
    name: 'wrap: не колонка',
    base: 'fixture',
    mutate: (css) => replaceInRule(css, '.st-results-wrap', 'flex-direction: column;', 'flex-direction: row;'),
    expected: ['обёртка результатов не колонка'],
  },
  {
    name: 'wrap: не растягивается',
    base: 'fixture',
    mutate: (css) => replaceInRule(css, '.st-results-wrap', 'flex: 1 1 auto;', 'flex: 0 0 auto;'),
    expected: ['обёртка результатов не растягивается'],
  },
  {
    name: 'wrap: нет min-width: 0',
    base: 'fixture',
    mutate: (css) => replaceInRule(css, '.st-results-wrap', 'min-width: 0;', ''),
    expected: ['у обёртки результатов нет min-width: 0'],
  },
  {
    name: 'wrap: нет min-height: 0',
    base: 'fixture',
    mutate: (css) => replaceInRule(css, '.st-results-wrap', 'min-height: 0;', ''),
    expected: ['у обёртки результатов нет min-height: 0'],
  },
  {
    name: 'wrap: каскадный дубль flex-direction',
    base: 'fixture',
    mutate: (css) => `${css}\n.st-results-wrap { flex-direction: row; }`,
    expected: ['обёртка результатов не колонка'],
  },
  {
    name: 'summary: правило удалено',
    base: 'fixture',
    mutate: (css) => dropRule(css, '.st-summary'),
    expected: ['нет правила .st-summary'],
  },
  {
    name: 'summary: не flex: 0 0 auto',
    base: 'fixture',
    mutate: (css) => replaceInRule(css, '.st-summary', 'flex: 0 0 auto;', 'flex: 1 1 auto;'),
    expected: ['строка итогов не flex: 0 0 auto'],
  },
  {
    name: 'summary: не flex-контейнер',
    base: 'fixture',
    mutate: (css) => replaceInRule(css, '.st-summary', 'display: flex;', 'display: block;'),
    expected: ['строка итогов не flex-контейнер'],
  },
  {
    name: 'summary: не переносит содержимое',
    base: 'fixture',
    mutate: (css) => replaceInRule(css, '.st-summary', 'flex-wrap: wrap;', ''),
    expected: ['строка итогов не переносит содержимое'],
  },
  {
    name: 'summary: не выровнены',
    base: 'fixture',
    mutate: (css) => replaceInRule(css, '.st-summary', 'align-items: center;', 'align-items: flex-start;'),
    expected: ['элементы строки итогов не выровнены'],
  },
  {
    name: 'summary: стала sticky каскадным дублем',
    base: 'fixture',
    mutate: (css) => `${css}\n.st-summary { position: sticky; }`,
    expected: ['строка итогов — position: sticky (должна быть сиблингом вне прокрутки)'],
  },
  {
    name: 'count: правило удалено',
    base: 'fixture',
    mutate: (css) => dropRule(css, '.st-summary-count'),
    expected: ['нет правила .st-summary-count'],
  },
  {
    name: 'count: нет min-width: 0',
    base: 'fixture',
    mutate: (css) => replaceInRule(css, '.st-summary-count', 'min-width: 0;', ''),
    expected: ['счётчик не усекается (нет min-width: 0)'],
  },
  {
    name: 'count: нет overflow: hidden',
    base: 'fixture',
    mutate: (css) => replaceInRule(css, '.st-summary-count', 'overflow: hidden;', ''),
    expected: ['счётчик не усекается (нет overflow: hidden)'],
  },
  {
    name: 'count: без многоточия',
    base: 'fixture',
    mutate: (css) => replaceInRule(css, '.st-summary-count', 'text-overflow: ellipsis;', ''),
    expected: ['счётчик без многоточия'],
  },
  {
    name: 'count: переносится',
    base: 'fixture',
    mutate: (css) => replaceInRule(css, '.st-summary-count', 'white-space: nowrap;', 'white-space: normal;'),
    expected: ['счётчик переносится'],
  },
  {
    name: 'count: задана ширина',
    base: 'fixture',
    mutate: (css) => replaceInRule(css, '.st-summary-count', 'flex: 0 1 auto;', 'flex: 0 1 auto; width: 120px;'),
    expected: ['счётчику задана числовая ширина'],
  },
  {
    name: 'count: каскадный дубль overflow',
    base: 'fixture',
    mutate: (css) => `${css}\n.st-summary-count { overflow: visible; }`,
    expected: ['счётчик не усекается (нет overflow: hidden)'],
  },
  {
    name: 'down: правило удалено',
    base: 'fixture',
    mutate: (css) => dropRule(css, '.st-summary-down'),
    expected: ['нет правила .st-summary-down'],
  },
  {
    name: 'down: сжимается',
    base: 'fixture',
    mutate: (css) => replaceInRule(css, '.st-summary-down', 'flex: 0 0 auto;', 'flex: 1 1 auto;'),
    expected: ['кнопка «Вниз» сжимается'],
  },
  {
    name: 'down: каскадный дубль flex',
    base: 'fixture',
    mutate: (css) => `${css}\n.st-summary-down { flex: 1; }`,
    expected: ['кнопка «Вниз» сжимается'],
  },
  {
    name: 'zoom: правило удалено',
    base: 'fixture',
    mutate: (css) => dropRule(css, '.st-summary-zoom'),
    expected: ['нет правила .st-summary-zoom'],
  },
  {
    name: 'zoom: не прижат вправо',
    base: 'fixture',
    mutate: (css) => replaceInRule(css, '.st-summary-zoom', 'margin-left: auto;', 'margin-left: 0;'),
    expected: ['индикатор масштаба не прижат вправо'],
  },
  {
    name: 'zoom: задана ширина',
    base: 'fixture',
    mutate: (css) => replaceInRule(css, '.st-summary-zoom', 'margin-left: auto;', 'margin-left: auto; width: 80px;'),
    expected: ['индикатору масштаба задана числовая ширина'],
  },
  {
    name: 'zoom: дублирует flex',
    base: 'fixture',
    mutate: (css) => replaceInRule(css, '.st-summary-zoom', 'margin-left: auto;', 'flex: 0 0 auto; margin-left: auto;'),
    expected: ['индикатор масштаба дублирует flex общего .ui-zoom'],
  },
  {
    name: 'zoom: дублирует white-space',
    base: 'fixture',
    mutate: (css) =>
      replaceInRule(css, '.st-summary-zoom', 'margin-left: auto;', 'white-space: nowrap; margin-left: auto;'),
    expected: ['индикатор масштаба дублирует white-space общего .ui-zoom'],
  },
  {
    name: 'zoom: каскадный дубль margin-left',
    base: 'fixture',
    mutate: (css) => `${css}\n.st-summary-zoom { margin-left: 0; }`,
    expected: ['индикатор масштаба не прижат вправо'],
  },
  {
    name: 'fp-hidden: правило удалено',
    base: 'fixture',
    mutate: (css) => dropRule(css, '.fp-host.fp-hidden > .st-results-wrap > .st-summary'),
    expected: ['нет отступа под кнопку скрытой панели отбора'],
  },
  {
    name: 'fp-hidden: отступ не 40px',
    base: 'fixture',
    mutate: (css) =>
      replaceInRule(
        css,
        '.fp-host.fp-hidden > .st-results-wrap > .st-summary',
        'padding-left: 40px;',
        'padding-left: 8px;',
      ),
    expected: ['отступ строки итогов при fp-hidden не 40px'],
  },
  {
    name: 'fp-hidden: каскадный дубль отступа',
    base: 'fixture',
    mutate: (css) => `${css}\n.fp-host.fp-hidden > .st-results-wrap > .st-summary { padding-left: 8px; }`,
    expected: ['отступ строки итогов при fp-hidden не 40px'],
  },
  {
    name: 'results: правило удалено',
    base: 'fixture',
    mutate: (css) => dropRule(css, '.st-results'),
    expected: ['нет правила .st-results'],
  },
  {
    name: 'results: не flex: 1 1 auto',
    base: 'fixture',
    mutate: (css) => replaceInRule(css, '.st-results', 'flex: 1 1 auto;', 'flex: 0 0 auto;'),
    expected: ['.st-results не flex: 1 1 auto'],
  },
  {
    name: 'results: нет min-height: 0',
    base: 'fixture',
    mutate: (css) => replaceInRule(css, '.st-results', 'min-height: 0;', ''),
    expected: ['у .st-results нет min-height: 0'],
  },
  {
    name: 'results: нет min-width: 0',
    base: 'fixture',
    mutate: (css) => replaceInRule(css, '.st-results', 'min-width: 0;', ''),
    expected: ['у .st-results нет min-width: 0'],
  },
  {
    name: 'results: не прокручивается',
    base: 'fixture',
    mutate: (css) => replaceInRule(css, '.st-results', 'overflow-y: auto;', 'overflow-y: hidden;'),
    expected: ['.st-results не прокручивается'],
  },
  {
    name: 'results: потерял position: relative',
    base: 'fixture',
    mutate: (css) => replaceInRule(css, '.st-results', 'position: relative;', 'position: static;'),
    expected: ['.st-results потерял position: relative'],
  },
  {
    name: 'results: padding изменён',
    base: 'fixture',
    mutate: (css) => replaceInRule(css, '.st-results', 'padding: 16px 18px 60px;', 'padding: 8px;'),
    expected: ['padding .st-results изменён'],
  },
  {
    name: 'results: фон потерял --layer-bg',
    base: 'fixture',
    mutate: (css) => replaceInRule(css, '.st-results', 'var(--layer-bg, var(--bg))', 'var(--bg)'),
    expected: ['фон .st-results потерял слой --layer-bg'],
  },
  {
    name: 'results: каскадный дубль overflow-y',
    base: 'fixture',
    mutate: (css) => `${css}\n.st-results { overflow-y: hidden; }`,
    expected: ['.st-results не прокручивается'],
  },
];

/** Линия кейсов раскладки: перечень только растёт, снятие строки краснит. */
const LAYOUT_BASELINE = [
  'чистый контроль: фикстура раскладки',
  'реальный filter-panel.css',
  'wrap: правило удалено',
  'wrap: не flex',
  'wrap: не колонка',
  'wrap: не растягивается',
  'wrap: нет min-width: 0',
  'wrap: нет min-height: 0',
  'wrap: каскадный дубль flex-direction',
  'summary: правило удалено',
  'summary: не flex: 0 0 auto',
  'summary: не flex-контейнер',
  'summary: не переносит содержимое',
  'summary: не выровнены',
  'summary: стала sticky каскадным дублем',
  'count: правило удалено',
  'count: нет min-width: 0',
  'count: нет overflow: hidden',
  'count: без многоточия',
  'count: переносится',
  'count: задана ширина',
  'count: каскадный дубль overflow',
  'down: правило удалено',
  'down: сжимается',
  'down: каскадный дубль flex',
  'zoom: правило удалено',
  'zoom: не прижат вправо',
  'zoom: задана ширина',
  'zoom: дублирует flex',
  'zoom: дублирует white-space',
  'zoom: каскадный дубль margin-left',
  'fp-hidden: правило удалено',
  'fp-hidden: отступ не 40px',
  'fp-hidden: каскадный дубль отступа',
  'results: правило удалено',
  'results: не flex: 1 1 auto',
  'results: нет min-height: 0',
  'results: нет min-width: 0',
  'results: не прокручивается',
  'results: потерял position: relative',
  'results: padding изменён',
  'results: фон потерял --layer-bg',
  'results: каскадный дубль overflow-y',
];

/** Фикстурный кейс самопроверки помощников линий и покрытия сообщений. */
interface FixtureLineCase {
  name: string;
  expected: 'red' | 'clean';
  violations: string[];
}

const FIXTURE_SELF_CHECK_CASES: FixtureLineCase[] = [
  {
    name: 'линия кейсов: пустая линия с кейсами',
    expected: 'red',
    violations: caseLineViolations('fixtureLine', [], [{ name: 'a' }]),
  },
  {
    name: 'линия кейсов: линия разошлась с кейсами',
    expected: 'red',
    violations: caseLineViolations('fixtureLine', ['missing'], [{ name: 'a' }]),
  },
  {
    name: 'линия кейсов: пустая линия без кейсов',
    expected: 'red',
    violations: caseLineViolations('fixtureLine', [], []),
  },
  {
    name: 'линия кейсов: строка линии без кейса',
    expected: 'red',
    violations: caseLineViolations('fixtureLine', ['a', 'b'], [{ name: 'a' }]),
  },
  {
    name: 'линия кейсов: кейс без строки линии',
    expected: 'red',
    violations: caseLineViolations('fixtureLine', ['a'], [{ name: 'a' }, { name: 'b' }]),
  },
  {
    name: 'линия кейсов: согласована с кейсами',
    expected: 'clean',
    violations: caseLineViolations('fixtureLine', ['a'], [{ name: 'a' }]),
  },
  {
    name: 'сообщения правил: пустая линия',
    expected: 'red',
    violations: messageCoverageViolations([], [{ name: 'a', expected: [] }]),
  },
  {
    name: 'сообщения правил: правило без кейса',
    expected: 'red',
    violations: messageCoverageViolations(['rule'], [{ name: 'a', expected: [] }]),
  },
  {
    // Только обратная сторона: все сообщения правил покрыты кейсами, лишнее
    // сообщение кейса — вне списка правил (прямая сверка чиста).
    name: 'сообщения правил: сообщение кейса вне линии',
    expected: 'red',
    violations: messageCoverageViolations(
      ['rule', 'second'],
      [{ name: 'a', expected: ['rule', 'second', 'other'] }],
    ),
  },
  {
    name: 'сообщения правил: покрытие согласовано',
    expected: 'clean',
    violations: messageCoverageViolations(['rule'], [{ name: 'a', expected: ['rule'] }]),
  },
];

/** Линия фикстурных кейсов самопроверки: перечень только растёт. */
const FIXTURE_SELF_CHECK_BASELINE = [
  'линия кейсов: пустая линия с кейсами',
  'линия кейсов: линия разошлась с кейсами',
  'линия кейсов: пустая линия без кейсов',
  'линия кейсов: строка линии без кейса',
  'линия кейсов: кейс без строки линии',
  'линия кейсов: согласована с кейсами',
  'сообщения правил: пустая линия',
  'сообщения правил: правило без кейса',
  'сообщения правил: сообщение кейса вне линии',
  'сообщения правил: покрытие согласовано',
];

describe('guard: раскладка строки итогов «Структур» (62ad518e)', () => {
  it('фикстура и filter-panel.css держат все правила контракта; мутации краснеют', () => {
    const failures: string[] = [];
    for (const item of LAYOUT_CASES) {
      const baseCss = item.base === 'real' ? CSS : CLEAN_FIXTURE_CSS;
      // Ветвь, которая держит именно реальный CSS: подмена базы на фикстуру
      // (``const baseCss = CLEAN_FIXTURE_CSS``) краснит этим сравнением.
      if (item.base === 'real') {
        assert.equal(baseCss, CSS, `кейс «${item.name}»: позитив обязан проверяться на реальном CSS`);
      }
      let css = baseCss;
      if (item.mutate !== undefined) {
        css = item.mutate(baseCss);
        if (css === baseCss) {
          failures.push(`кейс «${item.name}»: мутация не применилась`);
          continue;
        }
      }
      const actual = summaryLayoutViolations(css);
      if (JSON.stringify(actual) !== JSON.stringify(item.expected)) {
        failures.push(
          `кейс «${item.name}»: ожидалось ${JSON.stringify(item.expected)}, получено ${JSON.stringify(actual)}`,
        );
      }
    }
    assert.deepEqual(failures, [], `самопроверка раскладки разошлась с логикой:\n${failures.join('\n')}`);
    // Независимая прямая проверка реального файла по пути (не содержимое
    // фикстуры): реальное нарушение в filter-panel.css краснит и без цикла.
    assert.deepEqual(
      summaryLayoutViolations(readCss('styles/filter-panel.css')),
      [],
      'реальный filter-panel.css нарушает контракт раскладки',
    );
    assert.deepEqual(
      messageCoverageViolations(ALL_RULE_MESSAGES, LAYOUT_CASES),
      [],
      'перечень правил и фикстурные кейсы разошлись',
    );
    assert.deepEqual(
      caseLineViolations('LAYOUT_BASELINE', LAYOUT_BASELINE, LAYOUT_CASES),
      [],
      'линия кейсов раскладки разошлась с таблицей',
    );
    // Позитив реального файла — ровно один и без мутации: подмена его базы на
    // чистую фикстуру (эквивалент «позитив стал assert.ok(true)») краснит.
    const realCases = LAYOUT_CASES.filter((item) => item.base === 'real');
    assert.equal(realCases.length, 1, 'реальный filter-panel.css обязан быть ровно одним позитивом');
    assert.equal(realCases[0]?.mutate, undefined, 'позитив реального CSS не мутируется');
    assert.deepEqual(realCases[0]?.expected, [], 'позитив реального CSS ожидает чистоту');
  });

  it('самопроверка: помощники линий держат пустоту и обе стороны сверки', () => {
    const failures: string[] = [];
    for (const testCase of FIXTURE_SELF_CHECK_CASES) {
      const red = testCase.violations.length > 0;
      if (testCase.expected === 'red' && !red) {
        failures.push(`кейс «${testCase.name}»: ожидался красный, нарушений нет`);
      }
      if (testCase.expected === 'clean' && red) {
        failures.push(
          `кейс «${testCase.name}»: ожидалась чистота, получено ${JSON.stringify(testCase.violations)}`,
        );
      }
    }
    assert.deepEqual(failures, [], `самопроверка помощников разошлась с логикой:\n${failures.join('\n')}`);
    assert.deepEqual(
      caseLineViolations(
        'FIXTURE_SELF_CHECK_BASELINE',
        FIXTURE_SELF_CHECK_BASELINE,
        FIXTURE_SELF_CHECK_CASES,
      ),
      [],
      'линия фикстурных кейсов разошлась с таблицей',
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
const SELF_SOURCE_SKELETON_HASH = '0acf68a451712e77';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'фикстура и filter-panel.css держат все правила контракта; мутации краснеют', hash: 'b3286b3e97137be0' },
  { name: 'самопроверка: помощники линий держат пустоту и обе стороны сверки', hash: 'f13da63f08a7a3a8' },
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
