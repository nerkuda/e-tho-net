/**
 * Сторож обновления редактора на месте (задача 11055e57, ошибка e75e66c8,
 * версия 0.17.3).
 *
 * Редактор мысли и связи обновляет открытую сущность НА МЕСТЕ, не пересоздавая
 * узлы, — по этой границе его держат три правила:
 *
 * 1. Шапка (`editor/editor.ts`): путь той же открытой сущности в `render()`
 *    идёт через `retargetHeader(ctx)`, а `patchHeader(ctx)` — только запасной
 *    путь при иной форме шапки (`if (!retargetHeader(ctx)) patchHeader(ctx);`).
 *    Возврат безусловной замены шапки (`patchHeader` или `replaceHeader`) на
 *    этом пути — красный; `renderRetarget()` обязан начинать с
 *    `retargetHeader(ctx)` с запасным `replaceHeader(ctx)`.
 *
 * 2. Строки свойств (`editor/properties.ts`): при том же определении и
 *    владельце строка типового (`rowSpec.update`) и внетипового
 *    (`outsideRowSpec.update`) свойства не пересобирается — `fillRow`/`fill`
 *    вызываются только при смене формы/владельца, `tr.replaceChildren`,
 *    `fillRow`/`fill` вне этого пути и повторное пересоздание ячеек краснят.
 *    Допустимые пересборки — белый список АДРЕСОВ ФУНКЦИЙ
 *    (`PROPERTIES_REBUILD_WHITELIST`, а не файла целиком, в отличие от
 *    `guard-keyed-lists`): смена формы или владельца, нечитаемое значение,
 *    слоты групп; новая пересборка вне списка и мёртвая запись списка —
 *    красный.
 *
 * 3. Кнопка очистки «✕» (`lib/ui/field.ts`, `editor/value-editor.ts`):
 *    обёртка `wrapClearable` сама перехватывает программную установку
 *    `input.value` (`watchValueAssignment`) и синхронизирует кнопку; ручной
 *    `syncClearable` удалён. Каждый вызов `registerValueUpdater` в
 *    `value-editor.ts` сверяется с реестром `VALUE_UPDATER_SITES` и с корпусом
 *    проверочных кейсов `UPDATER_CASES` (двусторонне): новый апдейтер без
 *    кейса и кейс без апдейтера — красный; корпус реально строит поле,
 *    обновляет значение через `updateValueEditor` и проверяет «✕».
 *
 * Самопроверка. Логика сторожа — извлечённые чистые функции; именованные кейсы
 * `SELF_CHECK_CASES` держат «должно краснить» и «должно быть чисто» для
 * извлечения тел функций, правил шапки, белого списка и update-веток строк,
 * перехвата `value` в обёртке очистки и сверки реестра апдейтеров с кейсами.
 * Каждый кейс — ровно одна проверка; имена кейсов сверяются с линией
 * `SELF_CHECK_BASELINE` двусторонне (`caseLineViolations`). Пустой `run()`
 * ловит счётчик проверок `assertionCountViolations` и его фикстурные кейсы;
 * сам счётчик, вызовы в цикле самопроверки и якорные `it` — позитивами-мета
 * `GUARD_POSITIVE_CHECKS` по собственному тексту файла; линии включения по
 * данным (`VALUE_UPDATER_SITES`, `UPDATER_CASES`,
 * `PROPERTIES_REBUILD_WHITELIST`, `SELF_CHECK_CASES`, `SELF_CHECK_BASELINE`)
 * проверяются на непустоту отдельно (`assertNonEmptyLines`). Прямые проверки
 * читают реальные `editor.ts`, `properties.ts`, `field.ts`, `value-editor.ts`
 * независимо и сверяются на равенство с общим чтением.
 *
 * Базовые линии. `SELF_CHECK_BASELINE` и `GUARD_POSITIVE_BASELINE` — снимки
 * имён кейсов/записей позитивов этого же файла; одновременное удаление строки
 * линии и кейса (записи позитива) краснит якорь скелета и тексты `it`, как и
 * снятие любой одной стороны.
 *
 * Граница. Сторож статический (плюс динамический корпус апдейтеров):
 *  • одновременное удаление кейса и строки `SELF_CHECK_BASELINE` неотличимо от
 *    «так и было» до тех пор, пока якорь не пересчитан; канон-таблица кейсов
 *    дополнительно удержана скелетом и текстами `it` (только для пары
 *    «кейс + строка линии», по стандарту f36a5207);
 *  • `headerPathViolations` проверяет структуру ветки `render()` по её
 *    условию и телам, а не компилятор типов: семантику фокуса и панелей
 *    держат `editor-flicker-inplace.test.ts`;
 *  • `typedUpdateViolations`/`outsideUpdateViolations` разбирают
 *    нормализованный текст ветки `update` (условия и вызовы), а не AST;
 *    переименование локальных переменных в `update` — повод явно поправить
 *    сторож;
 *  • `rebuildSites` распознаёт `.replaceChildren(`, `.replaceChild(` и
 *    `clear(host)`; иные способы пересборки (например, `innerHTML = ...`)
 *    отдельно не перечислены — их ловит `guard-keyed-lists` на уровне файла;
 *  • динамический корпус `UPDATER_CASES` проверяет поведение
 *    `updateValueEditor` в DOM-шиме; вид значения без clearable-обёртки
 *    (`text multiple`, `bool`) обоснован в самом кейсе: одиночной кнопки «✕»
 *    у набора чипов/флажка нет.
 *  • `fs.statSync`-сверка сравнивает длину, а не содержимое: подмена чтения
 *    собственного файла копией-фикстурой той же длины ею не ловится.
 *
 * Сторож входит в обычный прогон `npm -w @etn/client test`.
 * Якорь самопроверки: `SELF_SOURCE_ANCHORS` + `selfSourceAnchorsViolations` держат
 * полный текст каждого `it(...)`, `SELF_SOURCE_SKELETON_HASH` + `selfSourceSkeletonViolations` —
 * весь код, фикстуры и чтения источников вне `it`; подмена чтения/источника, no-op
 * помощника, снятие `it`/ассерта — красный; пара взаимных якорных `it` ловит снятие
 * каждого из них, identity `SELF_FILE` и `fs.statSync`-сверка — подмену
 * собственного файла копией-фикстурой.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import nodeAssert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import { ShimElement } from './dom-shim.js';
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

const RENDERER = path.resolve(import.meta.dirname, '..', 'src', 'renderer');
const EDITOR_TS = path.join(RENDERER, 'editor', 'editor.ts');
const PROPERTIES_TS = path.join(RENDERER, 'editor', 'properties.ts');
const VALUE_EDITOR_TS = path.join(RENDERER, 'editor', 'value-editor.ts');
const FIELD_TS = path.join(RENDERER, 'lib', 'ui', 'field.ts');
/** Сам файл сторожа: позитивы-мета проверяют его собственный текст. */
const SELF_FILE = path.join(import.meta.dirname, 'guard-editor-inplace.test.ts');

/** Общие чтения реальных источников (прямые проверки читают их заново). */
const EDITOR_SOURCE = fs.readFileSync(EDITOR_TS, 'utf8');
const PROPERTIES_SOURCE = fs.readFileSync(PROPERTIES_TS, 'utf8');
const VALUE_EDITOR_SOURCE = fs.readFileSync(VALUE_EDITOR_TS, 'utf8');
const FIELD_SOURCE = fs.readFileSync(FIELD_TS, 'utf8');

/* ------------------------------------------------------------------ *
 * Разбор исходников: комментарии, скобки, тела функций.
 * ------------------------------------------------------------------ */

/** Удалить комментарии, сохранив номера строк (строки/шаблоны не трогаем). */
function stripComments(source: string): string {
  let out = '';
  let i = 0;
  let state: 'code' | 'line' | 'block' | 'sq' | 'dq' | 'tpl' = 'code';
  while (i < source.length) {
    const c = source[i]!;
    const n = source[i + 1];
    if (state === 'code') {
      if (c === '/' && n === '/') {
        state = 'line';
        i += 2;
        continue;
      }
      if (c === '/' && n === '*') {
        state = 'block';
        i += 2;
        continue;
      }
      if (c === "'") state = 'sq';
      else if (c === '"') state = 'dq';
      else if (c === '`') state = 'tpl';
      out += c;
      i++;
      continue;
    }
    if (state === 'line') {
      if (c === '\n') {
        state = 'code';
        out += c;
      }
      i++;
      continue;
    }
    if (state === 'block') {
      if (c === '*' && n === '/') {
        state = 'code';
        i += 2;
        continue;
      }
      if (c === '\n') out += '\n';
      i++;
      continue;
    }
    out += c;
    if (c === '\\') {
      if (i + 1 < source.length) out += source[i + 1];
      i += 2;
      continue;
    }
    if ((state === 'sq' && c === "'") || (state === 'dq' && c === '"') || (state === 'tpl' && c === '`')) {
      state = 'code';
    }
    i++;
  }
  return out;
}

/** Пропустить строковый/шаблонный литерал, начиная с открывающей кавычки. */
function skipStringLiteral(source: string, start: number): number {
  const quote = source[start];
  let i = start + 1;
  while (i < source.length) {
    const c = source[i]!;
    if (c === '\\') {
      i += 2;
      continue;
    }
    if (c === quote) return i + 1;
    i++;
  }
  return source.length;
}

/** Позиция закрывающей скобки для открывающей `openIdx` (строки пропускаются). */
function matchingParen(source: string, openIdx: number): number {
  let depth = 0;
  let i = openIdx;
  while (i < source.length) {
    const c = source[i]!;
    if (c === "'" || c === '"' || c === '`') {
      i = skipStringLiteral(source, i);
      continue;
    }
    if (c === '(') depth++;
    else if (c === ')') {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  return -1;
}

/** Позиция закрывающей `}` для открывающей `openIdx` (строки пропускаются). */
function matchingBrace(source: string, openIdx: number): number {
  let depth = 0;
  let i = openIdx;
  while (i < source.length) {
    const c = source[i]!;
    if (c === "'" || c === '"' || c === '`') {
      i = skipStringLiteral(source, i);
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  return -1;
}

/** Внутренность ближайшего блока `{ ... }` после позиции `from`. */
function braceInnerAfter(source: string, from: number): string {
  const open = source.indexOf('{', from);
  if (open < 0) return '';
  const end = matchingBrace(source, open);
  if (end < 0) return '';
  return source.slice(open + 1, end);
}

/** Тело объявления `function <name>(...) { ... }` (без внешних скобок). */
function extractFunctionBody(source: string, name: string): string {
  const s = stripComments(source);
  const re = new RegExp(`(?:^|\\n)\\s*(?:export\\s+)?(?:async\\s+)?function\\s+${name}\\s*\\(`);
  const match = re.exec(s);
  if (match === null) return '';
  const openParen = match.index + match[0].length - 1;
  const closeParen = matchingParen(s, openParen);
  if (closeParen < 0) return '';
  return braceInnerAfter(s, closeParen + 1);
}

/** Схлопнуть пробелы: сверки веток не зависят от переносов. */
function norm(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/** Убрать все пробелы: структурные сверки кода не зависят от форматирования. */
function compact(value: string): string {
  return value.replace(/\s+/g, '');
}

/** Номер строки (1-based) для смещения в исходнике. */
function lineAt(source: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < source.length; i += 1) {
    if (source[i] === '\n') line += 1;
  }
  return line;
}

/* ------------------------------------------------------------------ *
 * 1. Шапка редактора: retargetHeader на пути той же сущности.
 * ------------------------------------------------------------------ */

const SAME_ENTITY_BRANCH = 'if (sameOwner && ctxLoaded(prevCtx) && ctxLoaded(ctx))';

/**
 * Нарушения правила шапки: в ветке той же открытой сущности `render()` сначала
 * `retargetHeader(ctx)`, запасной путь — `patchHeader(ctx)` только при
 * несовпадении формы; в `renderRetarget()` — `retargetHeader(ctx)` с запасным
 * `replaceHeader(ctx)`.
 */
function headerPathViolations(editorSource: string): string[] {
  const violations: string[] = [];
  const renderBody = extractFunctionBody(editorSource, 'render');
  if (renderBody === '') {
    return ['editor.ts: render() не найдена или не разобрана'];
  }
  const branchAt = renderBody.indexOf(SAME_ENTITY_BRANCH);
  if (branchAt < 0) {
    violations.push('render(): ветка обновления той же открытой сущности не найдена');
  } else {
    const branch = braceInnerAfter(renderBody, branchAt + SAME_ENTITY_BRANCH.length);
    if (branch === '') {
      violations.push('render(): ветка обновления той же открытой сущности без тела');
    } else {
      const nb = norm(branch);
      const allowed = 'if (!retargetHeader(ctx)) patchHeader(ctx);';
      if (!nb.includes(allowed)) {
        violations.push(
          'render(): путь той же сущности не идёт через retargetHeader с запасным patchHeader',
        );
      }
      if (nb.includes('replaceHeader(')) {
        violations.push('render(): ветка той же сущности зовёт replaceHeader в обход retargetHeader');
      }
      if (!/\bretargetHeader\s*\(/.test(nb)) {
        violations.push('render(): на пути той же сущности не вызывается retargetHeader');
      }
      const rest = nb.split(allowed).join('');
      if (/\bpatchHeader\s*\(/.test(rest)) {
        violations.push('render(): patchHeader вызван безусловно или вне запасного пути');
      }
    }
  }
  const retargetBody = extractFunctionBody(editorSource, 'renderRetarget');
  if (retargetBody === '') {
    violations.push('editor.ts: renderRetarget() не найдена или не разобрана');
  } else {
    const nr = norm(retargetBody);
    const allowed = 'if (!retargetHeader(ctx)) replaceHeader(ctx);';
    if (!nr.includes(allowed)) {
      violations.push(
        'renderRetarget(): шапка не идёт через retargetHeader с запасным replaceHeader',
      );
    }
    if (/\bpatchHeader\s*\(/.test(nr)) {
      violations.push('renderRetarget(): patchHeader не место на пути перецеливания шапки');
    }
    const rest = nr.split(allowed).join('');
    if (/\breplaceHeader\s*\(/.test(rest)) {
      violations.push('renderRetarget(): replaceHeader вызван безусловно или вне запасного пути');
    }
  }
  return violations;
}

/* ------------------------------------------------------------------ *
 * 2. Строки свойств: адреса пересборок и update-ветки.
 * ------------------------------------------------------------------ */

/** Именованный блок кода: функция, стрелка-константа, объект-константа, метод. */
interface NamedSpan {
  name: string;
  start: number;
  end: number;
}

/**
 * Собрать именованные блоки исходника: объявления функций, стрелки-константы
 * `const name = (...) => {`, объектные литералы `const name = {` и методы
 * объектов `name: (...) => {`.
 */
function collectNamedSpans(source: string): NamedSpan[] {
  const s = stripComments(source);
  const spans: NamedSpan[] = [];
  const add = (name: string, braceOpen: number): void => {
    if (braceOpen < 0 || s[braceOpen] !== '{') return;
    const end = matchingBrace(s, braceOpen);
    if (end < 0) return;
    spans.push({ name, start: braceOpen, end });
  };
  let match: RegExpExecArray | null;
  const fnRe = /(?:^|\n)\s*(?:export\s+)?(?:async\s+)?function\s+(\w+)\s*\(/g;
  while ((match = fnRe.exec(s)) !== null) {
    const openParen = match.index + match[0].length - 1;
    const closeParen = matchingParen(s, openParen);
    if (closeParen < 0) continue;
    const brace = s.indexOf('{', closeParen + 1);
    if (brace < 0) continue;
    add(match[1]!, brace);
  }
  const arrowRe = /^(\s*)const\s+(\w+)\s*(?::[^=\n]+)?=\s*(?:async\s*)?\(/gm;
  while ((match = arrowRe.exec(s)) !== null) {
    const openParen = match.index + match[0].length - 1;
    const closeParen = matchingParen(s, openParen);
    if (closeParen < 0) continue;
    const arrow = s.indexOf('=>', closeParen + 1);
    if (arrow < 0) continue;
    let k = arrow + 2;
    while (k < s.length && /\s/.test(s[k]!)) k += 1;
    if (s[k] !== '{') continue;
    add(match[2]!, k);
  }
  const objRe = /^(\s*)const\s+(\w+)\s*(?::[^=\n]+)?=\s*\{/gm;
  while ((match = objRe.exec(s)) !== null) {
    add(match[2]!, match.index + match[0].length - 1);
  }
  const methodRe = /^\s*(\w+)\s*:\s*\([^)]*\)\s*(?::\s*[^=]+)?=>\s*\{/gm;
  while ((match = methodRe.exec(s)) !== null) {
    add(match[1]!, match.index + match[0].length - 1);
  }
  return spans;
}

/** Адрес функции/метода по смещению: имена вложенных именованных блоков через точку. */
function addressAt(spans: readonly NamedSpan[], offset: number): string {
  const chain = spans
    .filter((span) => offset > span.start && offset < span.end)
    .sort((a, b) => a.start - b.start || b.end - a.end)
    .map((span) => span.name);
  return chain.length === 0 ? '(верхний уровень)' : chain.join('.');
}

/** Точка пересборки содержимого узла: адрес функции и номер строки. */
interface RebuildSite {
  address: string;
  line: number;
}

/** Найти пересборки в исходнике и приписать их адресам функций. */
function rebuildSites(source: string): RebuildSite[] {
  const s = stripComments(source);
  const spans = collectNamedSpans(s);
  const re = /\.replaceChildren\(|\.replaceChild\(|(?<![.\w])clear\([^:)]/g;
  const sites: RebuildSite[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(s)) !== null) {
    sites.push({ address: addressAt(spans, match.index), line: lineAt(s, match.index) });
  }
  return sites;
}

/**
 * Нарушения белого списка пересборок: новая пересборка вне разрешённого адреса
 * функции и мёртвая запись (адрес без единой пересборки) — красный.
 */
function rebuildViolations(
  source: string,
  whitelist: ReadonlyMap<string, string>,
): string[] {
  const sites = rebuildSites(source);
  const used = new Set<string>();
  const violations: string[] = [];
  for (const site of sites) {
    used.add(site.address);
    if (!whitelist.has(site.address)) {
      violations.push(
        `properties.ts:${site.line}: пересборка вне белого списка адресов (${site.address})`,
      );
    }
  }
  for (const address of whitelist.keys()) {
    if (!used.has(address)) {
      violations.push(
        `properties.ts: запись белого списка ${address} не соответствует ни одной пересборке`,
      );
    }
  }
  return violations;
}

/** Внутренность метода `update: (tr, row) => { ... }` типовой таблицы. */
function extractTypedUpdateBody(source: string): string {
  const s = stripComments(source);
  const marker = 'const rowSpec: KeyedRenderSpec<PropertyRow> =';
  const at = s.indexOf(marker);
  if (at < 0) return '';
  const obj = braceInnerAfter(s, at + marker.length);
  if (obj === '') return '';
  const methodMarker = 'update: (tr, row) =>';
  const methodAt = obj.indexOf(methodMarker);
  if (methodAt < 0) return '';
  return braceInnerAfter(obj, methodAt + methodMarker.length);
}

/** Внутренность метода `update: (tr, row) => { ... }` внетиповой таблицы. */
function extractOutsideUpdateBody(source: string): string {
  const body = extractFunctionBody(source, 'outsideRowSpec');
  if (body === '') return '';
  const methodMarker = 'update: (tr, row) =>';
  const methodAt = body.indexOf(methodMarker);
  if (methodAt < 0) return '';
  return braceInnerAfter(body, methodAt + methodMarker.length);
}

/**
 * Нарушения обновления типовой строки: при том же определении и владельце
 * строка не пересобирается (`fillRow` только под `!sameShape`, замена — только
 * ячейки значения или точечный апдейтер).
 */
function typedUpdateViolations(source: string): string[] {
  const body = extractTypedUpdateBody(source);
  if (body === '') return ['properties.ts: rowSpec.update не найден или не разобран'];
  const c = compact(body);
  const violations: string[] = [];
  const sameShape = compact(
    'const sameShape = state !== undefined && state.ownerId === row.ownerId && ' +
      'state.unreadable === row.unreadable && deepEqual(state.definition, row.definition);',
  );
  if (!c.includes(sameShape)) {
    violations.push(
      'rowSpec.update: форма строки не проверяется по владельцу/нечитаемости/определению (sameShape)',
    );
  }
  const fallback = compact(
    'if (!sameShape) { fillRow(tr, row.definition, row.value, row.unreadable); return; }',
  );
  if (!c.includes(fallback)) {
    violations.push('rowSpec.update: пересборка строки не привязана к смене формы (!sameShape)');
  }
  if (!c.includes('if(row.unreadable)return;')) {
    violations.push('rowSpec.update: пометка «не удалось прочитать» не сохраняет строку');
  }
  const updateValue = compact('updateEditorCellValue(valueCell, row.definition, row.value)');
  if (!c.includes(updateValue)) {
    violations.push('rowSpec.update: updateEditorCellValue не вызывается — точечного апдейта нет');
  }
  const replaceCell = compact('tr.replaceChild(replacement, valueCell)');
  if (!c.includes(replaceCell)) {
    violations.push('rowSpec.update: нет точечной замены только ячейки значения');
  }
  const rest = c.split(fallback).join('').split(replaceCell).join('');
  if (/fillRow\(/.test(rest)) {
    violations.push('rowSpec.update: fillRow вызывается вне смены формы — строка пересобирается');
  }
  if (/\.replaceChildren\(/.test(rest)) {
    violations.push('rowSpec.update: replaceChildren в обновлении строки');
  }
  if (/\.replaceChild\(/.test(rest)) {
    violations.push('rowSpec.update: лишняя замена узла в обновлении строки');
  }
  return violations;
}

/**
 * Нарушения обновления внетиповой строки: `fill` только при смене владельца,
 * pending-слоте или определения; иначе — точечный апдейт значения либо замена
 * только ячейки значения.
 */
function outsideUpdateViolations(source: string): string[] {
  const body = extractOutsideUpdateBody(source);
  if (body === '') return ['properties.ts: outsideRowSpec.update не найден или не разобран'];
  const c = compact(body);
  const violations: string[] = [];
  const guardShape = compact(
    'if (state === undefined || state.pending || row.pending !== null || ' +
      'state.ownerId !== row.ownerId || state.definition === null) { ' +
      'fill(tr, row.value, row.pending, row.ownerId); return; }',
  );
  if (!c.includes(guardShape)) {
    violations.push(
      'outsideRowSpec.update: пересборка строки не привязана к владельцу/pending/читаемости',
    );
  }
  const guardDefinition = compact(
    'if (!deepEqual(state.definition, definition)) { ' +
      'fill(tr, row.value, row.pending, row.ownerId); return; }',
  );
  if (!c.includes(guardDefinition)) {
    violations.push(
      'outsideRowSpec.update: пересборка строки не привязана к смене определения (!deepEqual)',
    );
  }
  const updateValue = compact('updateEditorCellValue(valueCell, definition, current)');
  if (!c.includes(updateValue)) {
    violations.push(
      'outsideRowSpec.update: updateEditorCellValue не вызывается — точечного апдейта нет',
    );
  }
  const replaceCell = compact('tr.replaceChild(replacement, valueCell)');
  if (!c.includes(replaceCell)) {
    violations.push('outsideRowSpec.update: нет точечной замены только ячейки значения');
  }
  const rest = c
    .split(guardShape)
    .join('')
    .split(guardDefinition)
    .join('')
    .split(replaceCell)
    .join('');
  if (/\bfill\(/.test(rest)) {
    violations.push(
      'outsideRowSpec.update: fill вызывается вне смены формы/владельца — строка пересобирается',
    );
  }
  if (/\.replaceChildren\(/.test(rest)) {
    violations.push('outsideRowSpec.update: replaceChildren в обновлении строки');
  }
  if (/\.replaceChild\(/.test(rest)) {
    violations.push('outsideRowSpec.update: лишняя замена узла в обновлении строки');
  }
  return violations;
}

/**
 * Белый список легитимных пересборок `properties.ts` по АДРЕСАМ ФУНКЦИЙ.
 * Значение — обоснование: смена формы или владельца, нечитаемое значение,
 * слоты групп. Пополняется вместе с новой точкой; пересборка строки при том же
 * определении в этот список не входит.
 */
const PROPERTIES_REBUILD_WHITELIST: ReadonlyMap<string, string> = new Map([
  [
    'buildOutsidePropertiesBody.reload',
    'слоты группы «Свойства вне типа»: загрузка, ошибка, пусто, разовое монтирование таблицы',
  ],
  [
    'outsideRowSpec.fill',
    'пересборка строки внетипового свойства при смене формы/владельца/pending/нечитаемом значении',
  ],
  [
    'outsideRowSpec.update',
    'точечная замена ТОЛЬКО ячейки значения при отсутствии апдейтера (tr и ячейка имени живы)',
  ],
  [
    'buildOutsideLinkCell',
    'точечная пересборка набора чипов одного поля внетипового значения-связи ' +
      'после догрузки метаданных (узел wrap сохраняется; так же в guard-keyed-lists)',
  ],
  [
    'buildTypePropertiesBody.fillRow',
    'пересборка строки типового свойства при смене формы/владельца/нечитаемом значении',
  ],
  [
    'buildTypePropertiesBody.rowSpec.update',
    'точечная замена ТОЛЬКО ячейки значения при отсутствии апдейтера (tr и ячейка имени живы)',
  ],
  [
    'buildTypePropertiesBody.reload',
    'слоты группы «Свойства типа»: загрузка, ошибка, пусто, разовое монтирование таблицы',
  ],
]);

/* ------------------------------------------------------------------ *
 * 3. Кнопка очистки «✕»: перехват значения в обёртке и реестр апдейтеров.
 * ------------------------------------------------------------------ */

/**
 * Нарушения корневого средства «✕»: `wrapClearable` обязан звать
 * `watchValueAssignment(input, sync)`, помощник — переопределять `value` с
 * вызовом `onSet()` в обеих формах (аксессор прототипа и поле данных);
 * ручной `syncClearable` в `field.ts` и `value-editor.ts` не возвращается.
 */
function clearableHookViolations(fieldSource: string, valueEditorSource: string): string[] {
  const violations: string[] = [];
  const wrapBody = extractFunctionBody(fieldSource, 'wrapClearable');
  if (wrapBody === '') {
    violations.push('field.ts: wrapClearable не найдена или не разобрана');
  } else if (!norm(wrapBody).includes('watchValueAssignment(input, sync);')) {
    violations.push(
      'field.ts: wrapClearable не вызывает watchValueAssignment(input, sync) — программная установка значения не синхронизирует «✕»',
    );
  }
  const watchBody = extractFunctionBody(fieldSource, 'watchValueAssignment');
  if (watchBody === '') {
    violations.push('field.ts: watchValueAssignment не найдена или не разобрана');
  } else {
    const nw = norm(watchBody);
    if (!nw.includes("Object.defineProperty(input, 'value'")) {
      violations.push('field.ts: watchValueAssignment не переопределяет свойство value');
    }
    const calls = nw.split('onSet();').length - 1;
    if (calls < 2) {
      violations.push(
        'field.ts: перехват value не зовёт onSet в обеих формах (аксессор прототипа и поле данных)',
      );
    }
  }
  if (/\bsyncClearable\b/.test(stripComments(fieldSource))) {
    violations.push('field.ts: вернулся ручной синхронизатор syncClearable');
  }
  if (/\bsyncClearable\b/.test(stripComments(valueEditorSource))) {
    violations.push('value-editor.ts: вернулся ручной вызов syncClearable');
  }
  return violations;
}

/**
 * Адреса вызовов `registerValueUpdater`: `function#порядковый_номер` внутри
 * функции верхнего уровня. Объявление и комментарии не считаются.
 */
function extractUpdaterSites(source: string): string[] {
  const s = stripComments(source);
  const lines = s.split('\n');
  let fn = '(верхний уровень)';
  const counts = new Map<string, number>();
  const sites: string[] = [];
  for (const line of lines) {
    const decl = /^(?:export\s+)?(?:async\s+)?function\s+(\w+)\s*\(/.exec(line);
    if (decl !== null) fn = decl[1]!;
    if (/function\s+registerValueUpdater\s*\(/.test(line)) continue;
    const matches = line.split('registerValueUpdater(').length - 1;
    for (let i = 0; i < matches; i += 1) {
      const next = (counts.get(fn) ?? 0) + 1;
      counts.set(fn, next);
      sites.push(`${fn}#${next}`);
    }
  }
  return sites;
}

/**
 * Двусторонняя сверка реестра апдейтеров и проверочных кейсов: апдейтер без
 * кейса, кейс без апдейтера, дубль и пустая сторона — красный.
 */
function updaterCoverageViolations(
  sites: readonly string[],
  cases: readonly { id: string }[],
): string[] {
  if (sites.length === 0) {
    return ['список апдейтеров пуст — сканирование registerValueUpdater не нашло ни одного вызова'];
  }
  if (cases.length === 0) {
    return ['список проверочных кейсов апдейтеров пуст'];
  }
  const violations: string[] = [];
  const caseIds = cases.map((testCase) => testCase.id);
  const duplicateCases = [...new Set(caseIds.filter((id, index) => caseIds.indexOf(id) !== index))];
  for (const id of duplicateCases) {
    violations.push(`кейс апдейтера ${id} объявлен дважды`);
  }
  const duplicateSites = [...new Set(sites.filter((id, index) => sites.indexOf(id) !== index))];
  for (const id of duplicateSites) {
    violations.push(`апдейтер ${id} найден дважды`);
  }
  const siteSet = new Set(sites);
  const caseSet = new Set(caseIds);
  for (const id of siteSet) {
    if (!caseSet.has(id)) violations.push(`${id}: апдейтер без проверочного кейса`);
  }
  for (const id of caseSet) {
    if (!siteSet.has(id)) {
      violations.push(`${id}: проверочный кейс без апдейтера в value-editor.ts`);
    }
  }
  return violations;
}

/**
 * Реестр апдейтеров значения `value-editor.ts` — снимок вызовов
 * `registerValueUpdater`. Линия включения по данным: сверяется с реальным
 * сканированием и с корпусом `UPDATER_CASES`; каждая сторона двусторонняя.
 */
const VALUE_UPDATER_SITES: readonly string[] = [
  'buildPublicationRefEditor#1',
  'buildCrossNetworkRefEditor#1',
  'buildMultiTextChipsEditor#1',
  'buildScalarTextEditor#1',
  'buildScalarTextEditor#2',
  'buildScalarTextEditor#3',
  'buildNumberEditor#1',
  'buildDateEditor#1',
  'buildBoolEditor#1',
  'buildBoolEditor#2',
  'buildLinkValueEditor#1',
];

/* ------------------------------------------------------------------ *
 * Самопроверка: чистые функции и фикстурные кейсы.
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

/** Исходник для кейсов stripComments: `//` в строке, строчный и блочный комментарии. */
const STRIP_COMMENTS_FIXTURE = "const a = 'http://x/y'; // comment\n/* block\n */ const b = 1;\n";

/** Чистая ветка шапки: retargetHeader на месте + запасной patchHeader/replaceHeader. */
const HEADER_CLEAN_FIXTURE = `
function render() {
  if (sameOwner && ctxLoaded(prevCtx) && ctxLoaded(ctx)) {
    if (!retargetHeader(ctx)) patchHeader(ctx);
    return;
  }
}
function renderRetarget(ctx) {
  if (!retargetHeader(ctx)) replaceHeader(ctx);
}
`;

/** Исходник для белого списка пересборок: стрелка-константа и метод объекта. */
const REBUILD_FIXTURE = `
function outer() {
  const fill = (row) => {
    row.replaceChildren();
  };
  return {
    update: (tr, row) => {
      tr.replaceChild(replacement, valueCell);
    },
  };
}
`;

const REBUILD_WHITELIST_FIXTURE: ReadonlyMap<string, string> = new Map([
  ['outer.fill', 'слот строки'],
  ['outer.update', 'точечная замена ячейки'],
]);

/** Чистый `rowSpec.update`: пересборка строки только при смене формы. */
const TYPED_UPDATE_CLEAN = `
function buildTypePropertiesBody() {
  const rowSpec: KeyedRenderSpec<PropertyRow> = {
    update: (tr, row) => {
      const state = rowStates.get(tr);
      const sameShape =
        state !== undefined &&
        state.ownerId === row.ownerId &&
        state.unreadable === row.unreadable &&
        deepEqual(state.definition, row.definition);
      if (!sameShape) {
        fillRow(tr, row.definition, row.value, row.unreadable);
        return;
      }
      if (row.unreadable) return;
      const valueCell = state.valueCell;
      if (valueCell !== null && updateEditorCellValue(valueCell, row.definition, row.value)) {
        return;
      }
      const replacement = buildTypeValueCell(row.ownerId, row.definition, row.value, state.nameText);
      if (valueCell !== null && parentNodeOf(valueCell) === tr) {
        tr.replaceChild(replacement, valueCell);
      } else {
        tr.append(replacement);
      }
      rowStates.set(tr, { ...state, valueCell: replacement });
    },
  };
}
`;

/** Чистый `outsideRowSpec.update`: пересборка строки при смене формы/владельца. */
const OUTSIDE_UPDATE_CLEAN = `
function outsideRowSpec() {
  const fill = (row, value, pending, ownerId) => {
    row.replaceChildren();
  };
  return {
    update: (tr, row) => {
      const state = rowStates.get(tr);
      if (
        state === undefined ||
        state.pending ||
        row.pending !== null ||
        state.ownerId !== row.ownerId ||
        state.definition === null
      ) {
        fill(tr, row.value, row.pending, row.ownerId);
        return;
      }
      const current = row.value!;
      const definition = definitionOf(current);
      if (!deepEqual(state.definition, definition)) {
        fill(tr, row.value, row.pending, row.ownerId);
        return;
      }
      const valueCell = state.valueCell;
      if (valueCell !== null && updateEditorCellValue(valueCell, definition, current)) {
        return;
      }
      const replacement = buildValueCell(current, definition);
      if (valueCell !== null && parentNodeOf(valueCell) === tr) {
        tr.replaceChild(replacement, valueCell);
      } else {
        tr.append(replacement);
      }
      rowStates.set(tr, { ...state, definition, valueCell: replacement });
    },
  };
}
`;

/** Чистая обёртка «✕»: перехват `value` в обеих формах и без syncClearable. */
const CLEARABLE_FIELD_CLEAN = `
export function wrapClearable(input, onClear) {
  const sync = () => {};
  watchValueAssignment(input, sync);
  sync();
  return input;
}
function watchValueAssignment(input, onSet) {
  if (proto) {
    Object.defineProperty(input, 'value', {
      get() { return 1; },
      set(next) { onSet(); },
    });
    return;
  }
  Object.defineProperty(input, 'value', {
    get() { return 1; },
    set(next) { onSet(); },
  });
}
`;

const CLEARABLE_VALUE_EDITOR_CLEAN = "import { wrapClearable } from '../lib/ui/field.js';\ninput.value = next;\n";

const UPDATE_SITES_FIXTURE = `
function registerValueUpdater(root, update) {}
function buildA() {
  registerValueUpdater(root, (value) => {});
}
function buildB() {
  registerValueUpdater(row, (value) => {});
  registerValueUpdater(root, (value) => {});
}
`;

const SELF_CHECK_CASES: ReadonlyArray<{ name: string; run: () => void }> = [
  {
    name: 'stripComments: строка с // внутри кавычек сохранена',
    run: () => assert.match(stripComments(STRIP_COMMENTS_FIXTURE), /'http:\/\/x\/y'/),
  },
  {
    name: 'stripComments: строчный комментарий удалён',
    run: () => assert.doesNotMatch(stripComments(STRIP_COMMENTS_FIXTURE), /comment/),
  },
  {
    name: 'stripComments: блочный комментарий удалён',
    run: () => assert.doesNotMatch(stripComments(STRIP_COMMENTS_FIXTURE), /block/),
  },
  {
    name: 'stripComments: номера строк сохранены',
    run: () =>
      assert.equal(
        stripComments(STRIP_COMMENTS_FIXTURE).split('\n').length,
        STRIP_COMMENTS_FIXTURE.split('\n').length,
      ),
  },
  {
    name: 'extractFunctionBody: тело функции извлечено',
    run: () =>
      assert.equal(extractFunctionBody('function a() { return 1; }', 'a'), ' return 1; '),
  },
  {
    name: 'extractFunctionBody: отсутствующая функция — пусто',
    run: () => assert.equal(extractFunctionBody('function a() { return 1; }', 'b'), ''),
  },
  {
    name: 'headerPathViolations: чистая ветка render и renderRetarget — чисто',
    run: () => assert.deepEqual(headerPathViolations(HEADER_CLEAN_FIXTURE), []),
  },
  {
    name: 'headerPathViolations: render() не найдена — красный',
    run: () =>
      assert.deepEqual(
        headerPathViolations(
          'function renderRetarget(ctx) { if (!retargetHeader(ctx)) replaceHeader(ctx); }',
        ),
        ['editor.ts: render() не найдена или не разобрана'],
      ),
  },
  {
    name: 'headerPathViolations: безусловный patchHeader в render — красный',
    run: () =>
      assert.deepEqual(
        headerPathViolations(
          HEADER_CLEAN_FIXTURE.replace(
            'if (!retargetHeader(ctx)) patchHeader(ctx);',
            'patchHeader(ctx);',
          ),
        ),
        [
          'render(): путь той же сущности не идёт через retargetHeader с запасным patchHeader',
          'render(): на пути той же сущности не вызывается retargetHeader',
          'render(): patchHeader вызван безусловно или вне запасного пути',
        ],
      ),
  },
  {
    name: 'headerPathViolations: replaceHeader в ветке той же сущности — красный',
    run: () =>
      assert.deepEqual(
        headerPathViolations(
          HEADER_CLEAN_FIXTURE.replace(
            'if (!retargetHeader(ctx)) patchHeader(ctx);',
            'replaceHeader(ctx);',
          ),
        ),
        [
          'render(): путь той же сущности не идёт через retargetHeader с запасным patchHeader',
          'render(): ветка той же сущности зовёт replaceHeader в обход retargetHeader',
          'render(): на пути той же сущности не вызывается retargetHeader',
        ],
      ),
  },
  {
    name: 'headerPathViolations: безусловный replaceHeader в renderRetarget — красный',
    run: () =>
      assert.deepEqual(
        headerPathViolations(
          HEADER_CLEAN_FIXTURE.replace(
            'if (!retargetHeader(ctx)) replaceHeader(ctx);',
            'replaceHeader(ctx);',
          ),
        ),
        [
          'renderRetarget(): шапка не идёт через retargetHeader с запасным replaceHeader',
          'renderRetarget(): replaceHeader вызван безусловно или вне запасного пути',
        ],
      ),
  },
  {
    name: 'headerPathViolations: ветка той же сущности не найдена — красный',
    run: () =>
      assert.deepEqual(
        headerPathViolations(
          'function render() { return; }\nfunction renderRetarget(ctx) { if (!retargetHeader(ctx)) replaceHeader(ctx); }',
        ),
        ['render(): ветка обновления той же открытой сущности не найдена'],
      ),
  },
  {
    name: 'headerPathViolations: ветка той же сущности без тела — красный',
    run: () =>
      assert.deepEqual(
        headerPathViolations(
          'function render() { if (sameOwner && ctxLoaded(prevCtx) && ctxLoaded(ctx)) return; }\nfunction renderRetarget(ctx) { if (!retargetHeader(ctx)) replaceHeader(ctx); }',
        ),
        ['render(): ветка обновления той же открытой сущности без тела'],
      ),
  },
  {
    name: 'headerPathViolations: путь без запасного patchHeader — красный',
    run: () =>
      assert.deepEqual(
        headerPathViolations(
          HEADER_CLEAN_FIXTURE.replace(
            'if (!retargetHeader(ctx)) patchHeader(ctx);',
            'if (retargetHeader(ctx)) return;',
          ),
        ),
        ['render(): путь той же сущности не идёт через retargetHeader с запасным patchHeader'],
      ),
  },
  {
    name: 'headerPathViolations: retargetHeader не вызывается в render — красный',
    run: () =>
      assert.deepEqual(
        headerPathViolations(
          HEADER_CLEAN_FIXTURE.replace(
            'if (!retargetHeader(ctx)) patchHeader(ctx);',
            'if (other(ctx)) patchHeader(ctx);',
          ),
        ),
        [
          'render(): путь той же сущности не идёт через retargetHeader с запасным patchHeader',
          'render(): на пути той же сущности не вызывается retargetHeader',
          'render(): patchHeader вызван безусловно или вне запасного пути',
        ],
      ),
  },
  {
    name: 'headerPathViolations: лишний replaceHeader в ветке той же сущности — красный',
    run: () =>
      assert.deepEqual(
        headerPathViolations(
          HEADER_CLEAN_FIXTURE.replace(
            'if (!retargetHeader(ctx)) patchHeader(ctx);',
            'if (!retargetHeader(ctx)) patchHeader(ctx);\n    replaceHeader(ctx);',
          ),
        ),
        ['render(): ветка той же сущности зовёт replaceHeader в обход retargetHeader'],
      ),
  },
  {
    name: 'headerPathViolations: лишний patchHeader в render — красный',
    run: () =>
      assert.deepEqual(
        headerPathViolations(
          HEADER_CLEAN_FIXTURE.replace(
            'if (!retargetHeader(ctx)) patchHeader(ctx);',
            'if (!retargetHeader(ctx)) patchHeader(ctx);\n    patchHeader(ctx);',
          ),
        ),
        ['render(): patchHeader вызван безусловно или вне запасного пути'],
      ),
  },
  {
    name: 'headerPathViolations: renderRetarget() не найдена — красный',
    run: () =>
      assert.deepEqual(
        headerPathViolations(
          'function render() { if (sameOwner && ctxLoaded(prevCtx) && ctxLoaded(ctx)) { if (!retargetHeader(ctx)) patchHeader(ctx); return; } }',
        ),
        ['editor.ts: renderRetarget() не найдена или не разобрана'],
      ),
  },
  {
    name: 'headerPathViolations: renderRetarget без запасного replaceHeader — красный',
    run: () =>
      assert.deepEqual(
        headerPathViolations(
          HEADER_CLEAN_FIXTURE.replace(
            'if (!retargetHeader(ctx)) replaceHeader(ctx);',
            'if (!retargetHeader(ctx)) other(ctx);',
          ),
        ),
        ['renderRetarget(): шапка не идёт через retargetHeader с запасным replaceHeader'],
      ),
  },
  {
    name: 'headerPathViolations: patchHeader в renderRetarget — красный',
    run: () =>
      assert.deepEqual(
        headerPathViolations(
          HEADER_CLEAN_FIXTURE.replace(
            'if (!retargetHeader(ctx)) replaceHeader(ctx);',
            'if (!retargetHeader(ctx)) replaceHeader(ctx);\n  patchHeader(ctx);',
          ),
        ),
        ['renderRetarget(): patchHeader не место на пути перецеливания шапки'],
      ),
  },
  {
    name: 'headerPathViolations: лишний replaceHeader в renderRetarget — красный',
    run: () =>
      assert.deepEqual(
        headerPathViolations(
          HEADER_CLEAN_FIXTURE.replace(
            'if (!retargetHeader(ctx)) replaceHeader(ctx);',
            'if (!retargetHeader(ctx)) replaceHeader(ctx);\n  replaceHeader(ctx);',
          ),
        ),
        ['renderRetarget(): replaceHeader вызван безусловно или вне запасного пути'],
      ),
  },
  {
    name: 'rebuildSites: адреса функций для вложенных пересборок',
    run: () =>
      assert.deepEqual(
        rebuildSites(REBUILD_FIXTURE).map((site) => site.address),
        ['outer.fill', 'outer.update'],
      ),
  },
  {
    name: 'rebuildViolations: чисто по белому списку адресов',
    run: () => assert.deepEqual(rebuildViolations(REBUILD_FIXTURE, REBUILD_WHITELIST_FIXTURE), []),
  },
  {
    name: 'rebuildViolations: пересборка вне белого списка — красный',
    run: () =>
      assert.deepEqual(rebuildViolations(REBUILD_FIXTURE, new Map([['outer.fill', 'слот строки']])), [
        'properties.ts:8: пересборка вне белого списка адресов (outer.update)',
      ]),
  },
  {
    name: 'rebuildViolations: мёртвая запись белого списка — красный',
    run: () => {
      const whitelist = new Map(REBUILD_WHITELIST_FIXTURE);
      whitelist.set('outer.missing', 'лишняя запись');
      assert.deepEqual(rebuildViolations(REBUILD_FIXTURE, whitelist), [
        'properties.ts: запись белого списка outer.missing не соответствует ни одной пересборке',
      ]);
    },
  },
  {
    name: 'rebuildViolations: пустой белый список — красный',
    run: () =>
      assert.deepEqual(rebuildViolations(REBUILD_FIXTURE, new Map()), [
        'properties.ts:4: пересборка вне белого списка адресов (outer.fill)',
        'properties.ts:8: пересборка вне белого списка адресов (outer.update)',
      ]),
  },
  {
    name: 'typedUpdateViolations: чистый update — чисто',
    run: () => assert.deepEqual(typedUpdateViolations(TYPED_UPDATE_CLEAN), []),
  },
  {
    name: 'typedUpdateViolations: update не найден — красный',
    run: () =>
      assert.deepEqual(typedUpdateViolations('function buildTypePropertiesBody() { return {}; }'), [
        'properties.ts: rowSpec.update не найден или не разобран',
      ]),
  },
  {
    name: 'typedUpdateViolations: sameShape без deepEqual определения — красный',
    run: () =>
      assert.deepEqual(
        typedUpdateViolations(
          TYPED_UPDATE_CLEAN.replace(
            'deepEqual(state.definition, row.definition)',
            'true',
          ),
        ),
        [
          'rowSpec.update: форма строки не проверяется по владельцу/нечитаемости/определению (sameShape)',
        ],
      ),
  },
  {
    name: 'typedUpdateViolations: пересборка без смены формы (!sameShape) — красный',
    run: () =>
      assert.deepEqual(
        typedUpdateViolations(
          TYPED_UPDATE_CLEAN.replace(
            '      if (!sameShape) {\n        fillRow(tr, row.definition, row.value, row.unreadable);\n        return;\n      }',
            '      if (!sameShape) {\n        return;\n      }',
          ),
        ),
        ['rowSpec.update: пересборка строки не привязана к смене формы (!sameShape)'],
      ),
  },
  {
    name: 'typedUpdateViolations: без возврата при unreadable — красный',
    run: () =>
      assert.deepEqual(
        typedUpdateViolations(TYPED_UPDATE_CLEAN.replace('      if (row.unreadable) return;\n', '')),
        ['rowSpec.update: пометка «не удалось прочитать» не сохраняет строку'],
      ),
  },
  {
    name: 'typedUpdateViolations: без точечной замены ячейки значения — красный',
    run: () =>
      assert.deepEqual(
        typedUpdateViolations(
          TYPED_UPDATE_CLEAN.replace(
            '        tr.replaceChild(replacement, valueCell);',
            '        tr.append(replacement);',
          ),
        ),
        ['rowSpec.update: нет точечной замены только ячейки значения'],
      ),
  },
  {
    name: 'typedUpdateViolations: fillRow вне смены формы — красный',
    run: () =>
      assert.deepEqual(
        typedUpdateViolations(
          TYPED_UPDATE_CLEAN.replace(
            '      if (row.unreadable) return;',
            '      fillRow(tr, row.definition, row.value, row.unreadable);\n      if (row.unreadable) return;',
          ),
        ),
        ['rowSpec.update: fillRow вызывается вне смены формы — строка пересобирается'],
      ),
  },
  {
    name: 'typedUpdateViolations: replaceChildren в обновлении строки — красный',
    run: () =>
      assert.deepEqual(
        typedUpdateViolations(
          TYPED_UPDATE_CLEAN.replace(
            '      const valueCell = state.valueCell;',
            '      const valueCell = state.valueCell;\n      tr.replaceChildren();',
          ),
        ),
        ['rowSpec.update: replaceChildren в обновлении строки'],
      ),
  },
  {
    name: 'typedUpdateViolations: лишняя замена узла — красный',
    run: () =>
      assert.deepEqual(
        typedUpdateViolations(
          TYPED_UPDATE_CLEAN.replace(
            '      const valueCell = state.valueCell;',
            '      const valueCell = state.valueCell;\n      tr.replaceChild(extra, valueCell);',
          ),
        ),
        ['rowSpec.update: лишняя замена узла в обновлении строки'],
      ),
  },
  {
    name: 'typedUpdateViolations: без updateEditorCellValue — красный',
    run: () =>
      assert.deepEqual(
        typedUpdateViolations(
          TYPED_UPDATE_CLEAN.replace(
            'updateEditorCellValue(valueCell, row.definition, row.value)',
            'false',
          ),
        ),
        ['rowSpec.update: updateEditorCellValue не вызывается — точечного апдейта нет'],
      ),
  },
  {
    name: 'outsideUpdateViolations: чистый update — чисто',
    run: () => assert.deepEqual(outsideUpdateViolations(OUTSIDE_UPDATE_CLEAN), []),
  },
  {
    name: 'outsideUpdateViolations: update не найден — красный',
    run: () =>
      assert.deepEqual(outsideUpdateViolations('function outsideRowSpec() { return {}; }'), [
        'properties.ts: outsideRowSpec.update не найден или не разобран',
      ]),
  },
  {
    name: 'outsideUpdateViolations: пересборка без привязки к владельцу/pending — красный',
    run: () =>
      assert.deepEqual(
        outsideUpdateViolations(OUTSIDE_UPDATE_CLEAN.replace('state.ownerId !== row.ownerId ||', '')),
        [
          'outsideRowSpec.update: пересборка строки не привязана к владельцу/pending/читаемости',
          'outsideRowSpec.update: fill вызывается вне смены формы/владельца — строка пересобирается',
        ],
      ),
  },
  {
    name: 'outsideUpdateViolations: без проверки deepEqual определения — красный',
    run: () =>
      assert.deepEqual(
        outsideUpdateViolations(
          OUTSIDE_UPDATE_CLEAN.replace(
            '!deepEqual(state.definition, definition)',
            'false',
          ),
        ),
        [
          'outsideRowSpec.update: пересборка строки не привязана к смене определения (!deepEqual)',
          'outsideRowSpec.update: fill вызывается вне смены формы/владельца — строка пересобирается',
        ],
      ),
  },
  {
    name: 'outsideUpdateViolations: без updateEditorCellValue — красный',
    run: () =>
      assert.deepEqual(
        outsideUpdateViolations(
          OUTSIDE_UPDATE_CLEAN.replace(
            'updateEditorCellValue(valueCell, definition, current)',
            'false',
          ),
        ),
        ['outsideRowSpec.update: updateEditorCellValue не вызывается — точечного апдейта нет'],
      ),
  },
  {
    name: 'outsideUpdateViolations: без точечной замены ячейки значения — красный',
    run: () =>
      assert.deepEqual(
        outsideUpdateViolations(
          OUTSIDE_UPDATE_CLEAN.replace(
            'tr.replaceChild(replacement, valueCell)',
            'tr.append(replacement)',
          ),
        ),
        ['outsideRowSpec.update: нет точечной замены только ячейки значения'],
      ),
  },
  {
    name: 'outsideUpdateViolations: fill вне смены формы — красный',
    run: () =>
      assert.deepEqual(
        outsideUpdateViolations(
          OUTSIDE_UPDATE_CLEAN.replace(
            '      const valueCell = state.valueCell;',
            '      fill(tr, row.value, row.pending, row.ownerId);\n      const valueCell = state.valueCell;',
          ),
        ),
        [
          'outsideRowSpec.update: fill вызывается вне смены формы/владельца — строка пересобирается',
        ],
      ),
  },
  {
    name: 'outsideUpdateViolations: replaceChildren в обновлении строки — красный',
    run: () =>
      assert.deepEqual(
        outsideUpdateViolations(
          OUTSIDE_UPDATE_CLEAN.replace(
            '      const valueCell = state.valueCell;',
            '      const valueCell = state.valueCell;\n      tr.replaceChildren();',
          ),
        ),
        ['outsideRowSpec.update: replaceChildren в обновлении строки'],
      ),
  },
  {
    name: 'outsideUpdateViolations: лишняя замена узла — красный',
    run: () =>
      assert.deepEqual(
        outsideUpdateViolations(
          OUTSIDE_UPDATE_CLEAN.replace(
            '      const valueCell = state.valueCell;',
            '      const valueCell = state.valueCell;\n      tr.replaceChild(other, valueCell);',
          ),
        ),
        ['outsideRowSpec.update: лишняя замена узла в обновлении строки'],
      ),
  },
  {
    name: 'clearableHookViolations: чистая обёртка с перехватом value — чисто',
    run: () =>
      assert.deepEqual(
        clearableHookViolations(CLEARABLE_FIELD_CLEAN, CLEARABLE_VALUE_EDITOR_CLEAN),
        [],
      ),
  },
  {
    name: 'clearableHookViolations: wrapClearable не найдена — красный',
    run: () =>
      assert.deepEqual(
        clearableHookViolations(
          CLEARABLE_FIELD_CLEAN.replace('export function wrapClearable(', 'export function wrapOther('),
          CLEARABLE_VALUE_EDITOR_CLEAN,
        ),
        ['field.ts: wrapClearable не найдена или не разобрана'],
      ),
  },
  {
    name: 'clearableHookViolations: перехват value снят — красный',
    run: () =>
      assert.deepEqual(
        clearableHookViolations(
          CLEARABLE_FIELD_CLEAN.replace('  watchValueAssignment(input, sync);\n', ''),
          CLEARABLE_VALUE_EDITOR_CLEAN,
        ),
        [
          'field.ts: wrapClearable не вызывает watchValueAssignment(input, sync) — программная установка значения не синхронизирует «✕»',
        ],
      ),
  },
  {
    name: 'clearableHookViolations: watchValueAssignment не найдена — красный',
    run: () =>
      assert.deepEqual(
        clearableHookViolations(
          CLEARABLE_FIELD_CLEAN.replace(
            'function watchValueAssignment(input, onSet) {',
            'function watchOther(input, onSet) {',
          ),
          CLEARABLE_VALUE_EDITOR_CLEAN,
        ),
        ['field.ts: watchValueAssignment не найдена или не разобрана'],
      ),
  },
  {
    name: 'clearableHookViolations: watchValueAssignment не переопределяет value — красный',
    run: () =>
      assert.deepEqual(
        clearableHookViolations(
          CLEARABLE_FIELD_CLEAN.split("Object.defineProperty(input, 'value'").join(
            "Object.assign(input, 'value'",
          ),
          CLEARABLE_VALUE_EDITOR_CLEAN,
        ),
        ['field.ts: watchValueAssignment не переопределяет свойство value'],
      ),
  },
  {
    name: 'clearableHookViolations: onSet не зовётся в обеих формах — красный',
    run: () =>
      assert.deepEqual(
        clearableHookViolations(
          CLEARABLE_FIELD_CLEAN.replace(
            '    set(next) { onSet(); },\n  });\n}\n',
            '    set(next) {},\n  });\n}\n',
          ),
          CLEARABLE_VALUE_EDITOR_CLEAN,
        ),
        [
          'field.ts: перехват value не зовёт onSet в обеих формах (аксессор прототипа и поле данных)',
        ],
      ),
  },
  {
    name: 'clearableHookViolations: syncClearable вернулся в field.ts — красный',
    run: () =>
      assert.deepEqual(
        clearableHookViolations(
          `${CLEARABLE_FIELD_CLEAN}\nexport function syncClearable(wrap) {}\n`,
          CLEARABLE_VALUE_EDITOR_CLEAN,
        ),
        ['field.ts: вернулся ручной синхронизатор syncClearable'],
      ),
  },
  {
    name: 'clearableHookViolations: syncClearable вернулся в value-editor.ts — красный',
    run: () =>
      assert.deepEqual(
        clearableHookViolations(
          CLEARABLE_FIELD_CLEAN,
          "import { syncClearable } from '../lib/ui/field.js';\n",
        ),
        ['value-editor.ts: вернулся ручной вызов syncClearable'],
      ),
  },
  {
    name: 'extractUpdaterSites: адреса функций и порядок вызовов',
    run: () =>
      assert.deepEqual(extractUpdaterSites(UPDATE_SITES_FIXTURE), [
        'buildA#1',
        'buildB#1',
        'buildB#2',
      ]),
  },
  {
    name: 'extractUpdaterSites: комментарий и объявление не считаются',
    run: () =>
      assert.deepEqual(
        extractUpdaterSites(
          'function a() {\n  // registerValueUpdater(root, x);\n}\nfunction registerValueUpdater(root, x) {}\n',
        ),
        [],
      ),
  },
  {
    name: 'updaterCoverageViolations: апдейтер с кейсом — чисто',
    run: () => assert.deepEqual(updaterCoverageViolations(['a#1'], [{ id: 'a#1' }]), []),
  },
  {
    name: 'updaterCoverageViolations: апдейтер без кейса — красный',
    run: () =>
      assert.deepEqual(updaterCoverageViolations(['a#1', 'b#1'], [{ id: 'a#1' }]), [
        'b#1: апдейтер без проверочного кейса',
      ]),
  },
  {
    name: 'updaterCoverageViolations: кейс без апдейтера — красный',
    run: () =>
      assert.deepEqual(
        updaterCoverageViolations(['a#1'], [{ id: 'a#1' }, { id: 'b#1' }]),
        ['b#1: проверочный кейс без апдейтера в value-editor.ts'],
      ),
  },
  {
    name: 'updaterCoverageViolations: пустой список апдейтеров — красный',
    run: () =>
      assert.deepEqual(updaterCoverageViolations([], [{ id: 'a#1' }]), [
        'список апдейтеров пуст — сканирование registerValueUpdater не нашло ни одного вызова',
      ]),
  },
  {
    name: 'updaterCoverageViolations: пустой список кейсов — красный',
    run: () =>
      assert.deepEqual(updaterCoverageViolations(['a#1'], []), [
        'список проверочных кейсов апдейтеров пуст',
      ]),
  },
  {
    name: 'updaterCoverageViolations: дубль кейса — красный',
    run: () =>
      assert.deepEqual(
        updaterCoverageViolations(['a#1'], [{ id: 'a#1' }, { id: 'a#1' }]),
        ['кейс апдейтера a#1 объявлен дважды'],
      ),
  },
  {
    name: 'updaterCoverageViolations: дубль апдейтера — красный',
    run: () =>
      assert.deepEqual(updaterCoverageViolations(['a#1', 'a#1'], [{ id: 'a#1' }]), [
        'апдейтер a#1 найден дважды',
      ]),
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
  'stripComments: строка с // внутри кавычек сохранена',
  'stripComments: строчный комментарий удалён',
  'stripComments: блочный комментарий удалён',
  'stripComments: номера строк сохранены',
  'extractFunctionBody: тело функции извлечено',
  'extractFunctionBody: отсутствующая функция — пусто',
  'headerPathViolations: чистая ветка render и renderRetarget — чисто',
  'headerPathViolations: render() не найдена — красный',
  'headerPathViolations: безусловный patchHeader в render — красный',
  'headerPathViolations: replaceHeader в ветке той же сущности — красный',
  'headerPathViolations: безусловный replaceHeader в renderRetarget — красный',
  'headerPathViolations: ветка той же сущности не найдена — красный',
  'headerPathViolations: ветка той же сущности без тела — красный',
  'headerPathViolations: путь без запасного patchHeader — красный',
  'headerPathViolations: retargetHeader не вызывается в render — красный',
  'headerPathViolations: лишний replaceHeader в ветке той же сущности — красный',
  'headerPathViolations: лишний patchHeader в render — красный',
  'headerPathViolations: renderRetarget() не найдена — красный',
  'headerPathViolations: renderRetarget без запасного replaceHeader — красный',
  'headerPathViolations: patchHeader в renderRetarget — красный',
  'headerPathViolations: лишний replaceHeader в renderRetarget — красный',
  'rebuildSites: адреса функций для вложенных пересборок',
  'rebuildViolations: чисто по белому списку адресов',
  'rebuildViolations: пересборка вне белого списка — красный',
  'rebuildViolations: мёртвая запись белого списка — красный',
  'rebuildViolations: пустой белый список — красный',
  'typedUpdateViolations: чистый update — чисто',
  'typedUpdateViolations: update не найден — красный',
  'typedUpdateViolations: sameShape без deepEqual определения — красный',
  'typedUpdateViolations: пересборка без смены формы (!sameShape) — красный',
  'typedUpdateViolations: без возврата при unreadable — красный',
  'typedUpdateViolations: без точечной замены ячейки значения — красный',
  'typedUpdateViolations: fillRow вне смены формы — красный',
  'typedUpdateViolations: replaceChildren в обновлении строки — красный',
  'typedUpdateViolations: лишняя замена узла — красный',
  'typedUpdateViolations: без updateEditorCellValue — красный',
  'outsideUpdateViolations: чистый update — чисто',
  'outsideUpdateViolations: update не найден — красный',
  'outsideUpdateViolations: пересборка без привязки к владельцу/pending — красный',
  'outsideUpdateViolations: без проверки deepEqual определения — красный',
  'outsideUpdateViolations: без updateEditorCellValue — красный',
  'outsideUpdateViolations: без точечной замены ячейки значения — красный',
  'outsideUpdateViolations: fill вне смены формы — красный',
  'outsideUpdateViolations: replaceChildren в обновлении строки — красный',
  'outsideUpdateViolations: лишняя замена узла — красный',
  'clearableHookViolations: чистая обёртка с перехватом value — чисто',
  'clearableHookViolations: wrapClearable не найдена — красный',
  'clearableHookViolations: перехват value снят — красный',
  'clearableHookViolations: watchValueAssignment не найдена — красный',
  'clearableHookViolations: watchValueAssignment не переопределяет value — красный',
  'clearableHookViolations: onSet не зовётся в обеих формах — красный',
  'clearableHookViolations: syncClearable вернулся в field.ts — красный',
  'clearableHookViolations: syncClearable вернулся в value-editor.ts — красный',
  'extractUpdaterSites: адреса функций и порядок вызовов',
  'extractUpdaterSites: комментарий и объявление не считаются',
  'updaterCoverageViolations: апдейтер с кейсом — чисто',
  'updaterCoverageViolations: апдейтер без кейса — красный',
  'updaterCoverageViolations: кейс без апдейтера — красный',
  'updaterCoverageViolations: пустой список апдейтеров — красный',
  'updaterCoverageViolations: пустой список кейсов — красный',
  'updaterCoverageViolations: дубль кейса — красный',
  'updaterCoverageViolations: дубль апдейтера — красный',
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
 * `caseLineViolations`): линия — снимок таблицы кейсов, поэтому её строка не
 * сокращается молча, а новый кейс заводится вместе со строкой линии.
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
  assert.ok(VALUE_UPDATER_SITES.length > 0, 'линия VALUE_UPDATER_SITES пуста');
  assert.ok(UPDATER_CASES.length > 0, 'таблица UPDATER_CASES пуста');
  assert.ok(PROPERTIES_REBUILD_WHITELIST.size > 0, 'линия PROPERTIES_REBUILD_WHITELIST пуста');
  assert.ok(SELF_CHECK_CASES.length > 0, 'таблица SELF_CHECK_CASES пуста');
  assert.ok(SELF_CHECK_BASELINE.length > 0, 'линия SELF_CHECK_BASELINE пуста');
}

/* ------------------------------------------------------------------ *
 * Корпус апдейтеров значения: динамическая проверка updateValueEditor.
 * ------------------------------------------------------------------ */

const CORPUS_NET = 'n1';

/** Минимальный DOM-шим для сборки поля значения (конвенция editor-flicker-inplace). */
class ShimCustomEvent {
  readonly type: string;
  readonly detail: unknown;
  readonly bubbles: boolean;
  constructor(type: string, init: { detail?: unknown; bubbles?: boolean } = {}) {
    this.type = type;
    this.detail = init.detail;
    this.bubbles = init.bubbles === true;
  }
}

function installCorpusDom(): void {
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).CustomEvent = ShimCustomEvent;
  (globalThis as any).MutationObserver = class {
    observe(): void {}
    disconnect(): void {}
    takeRecords(): unknown[] {
      return [];
    }
  };
  (globalThis as any).ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
  (globalThis as any).requestAnimationFrame = (cb: () => void): number => {
    setImmediate(cb);
    return 0;
  };
  (globalThis as any).getComputedStyle = () => ({ paddingLeft: '0px', paddingRight: '0px' });
  const docElementStyle = { setProperty: () => undefined, removeProperty: () => undefined };
  const body = new ShimElement('body');
  const doc: any = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    createTextNode: (_text: string) => new ShimElement('#text'),
    documentElement: { style: docElementStyle },
    body,
    head: new ShimElement('head'),
    activeElement: null,
    activeElementTracking: true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => undefined,
    querySelector: () => null,
    querySelectorAll: () => [],
    getSelection: () => null,
    hasFocus: () => true,
  };
  (globalThis as any).document = doc;
  const win = ((globalThis as any).window ?? ((globalThis as any).window = {})) as Record<
    string,
    unknown
  >;
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.requestAnimationFrame = (cb: () => void): number => {
    setImmediate(cb);
    return 0;
  };
  win.cancelAnimationFrame = (): void => undefined;
  win.getSelection = () => null;
  win.getComputedStyle = () => ({ paddingLeft: '0px', paddingRight: '0px' });
  win.innerWidth = 1280;
  win.innerHeight = 800;
  win.document = doc;
  (doc as Record<string, unknown>).defaultView = win;
  (ShimElement.prototype as any).ownerDocument = doc;
  (ShimElement.prototype as any).getClientRects = () => [];
  Object.defineProperty(ShimElement.prototype, 'nodeValue', {
    get(this: { textContent: string }): string {
      return this.textContent;
    },
    configurable: true,
  });
  win.dispatchEvent = () => undefined;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
  win.matchMedia = () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  });
  (globalThis as any).localStorage = {
    getItem: () => null,
    setItem: () => undefined,
    removeItem: () => undefined,
  };
  const api: any = {
    ui: {
      getState: async () => null,
      setState: async () => undefined,
      draftSave: async () => ({ id: 'draft-1' }),
      draftList: async () => [],
      draftDelete: async () => undefined,
      draftSetStatus: async () => undefined,
    },
    meta: { get: async () => null, set: async () => undefined },
    comments: { list: async () => [], create: async () => undefined },
    attachments: { list: async () => [] },
    thoughts: {
      resolve: async () => [],
      search: async () => ({ hits: [], total: 0 }),
      create: async () => ({ id: 't' }),
    },
    properties: { crossResolve: async () => ({ values: [] }) },
    publications: { get: async () => null, list: async () => ({ items: [], total: 0 }) },
    system: { openExternal: async () => ({ status: 'ok' }) },
    links: {},
  };
  (globalThis as any).etn = api;
  win.etn = api;
}

let corpusValueEditor: any = null;

async function loadValueEditorModule(): Promise<any> {
  installCorpusDom();
  if (corpusValueEditor === null) {
    corpusValueEditor = await import('../src/renderer/editor/value-editor.js');
  }
  return corpusValueEditor;
}

async function flushCorpus(ms = 20): Promise<void> {
  if (ms > 0) await new Promise((resolve) => setTimeout(resolve, ms));
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

function corpusFind(root: ShimElement, cls: string): ShimElement | null {
  if (root.className.split(/\s+/).includes(cls)) return root;
  for (const child of root.children) {
    const found = corpusFind(child, cls);
    if (found !== null) return found;
  }
  return null;
}

function corpusFindAll(root: ShimElement, cls: string): ShimElement[] {
  const out: ShimElement[] = [];
  const walk = (node: ShimElement): void => {
    if (node.className.split(/\s+/).includes(cls)) out.push(node);
    for (const child of node.children) walk(child);
  };
  walk(root);
  return out;
}

function corpusCornerClear(root: ShimElement): ShimElement | null {
  const corner = corpusFind(root, 'link-value-corner');
  if (corner === null) return null;
  return corner.children.find((child) => child.textContent === '✕') ?? null;
}

function corpusDefinition(valueType: string, config: any = null): any {
  return {
    value_type: valueType,
    config,
    required: false,
    default_value: null,
    key: 'syntheticProp',
    property_id: 'p-synthetic',
    allowed_opposite_type_ids: [],
  };
}

/**
 * Корпус проверочных кейсов апдейтеров `value-editor.ts`: по одному на вызов
 * `registerValueUpdater` (адрес — `VALUE_UPDATER_SITES`). Кейс строит поле,
 * обновляет значение через `updateValueEditor` и проверяет узел значения и
 * синхронность «✕». У `text multiple` (чипы) и `bool` (флажок/select) своей
 * обёртки clearable нет — кнопка «✕» у них не одиночная (чипы удаляются по
 * одному, флажок очищается снятием) — кейс проверяет только значение и
 * identity узла.
 */
const UPDATER_CASES: ReadonlyArray<{ id: string; run: () => Promise<void> }> = [
  {
    id: 'buildPublicationRefEditor#1',
    run: async () => {
      const { buildValueEditor, updateValueEditor } = await loadValueEditorModule();
      const pubId = '44444444-4444-4444-8444-444444444444';
      const root = buildValueEditor({
        networkId: CORPUS_NET,
        definition: corpusDefinition('publication'),
        value: null,
        save: async () => true,
      }) as unknown as ShimElement;
      await flushCorpus();
      const input = corpusFind(root, 'entity-chip-input');
      const clear = corpusCornerClear(root);
      assert.ok(input !== null && clear !== null, 'публикация: поле и «✕» построены');
      assert.equal(clear.hidden, true, 'публикация: пусто — «✕» скрыта');
      assert.equal(updateValueEditor(root, pubId), true, 'публикация: апдейтер зарегистрирован');
      await flushCorpus();
      assert.equal(clear.hidden, false, 'публикация: значение — «✕» видима');
      assert.ok(corpusFind(root, 'entity-chip-input') === input, 'публикация: input тот же');
      assert.equal(updateValueEditor(root, null), true, 'публикация: очистка');
      await flushCorpus();
      assert.equal(clear.hidden, true, 'публикация: пусто — «✕» скрыта');
    },
  },
  {
    id: 'buildCrossNetworkRefEditor#1',
    run: async () => {
      const { buildValueEditor, updateValueEditor } = await loadValueEditorModule();
      const address = 'n:22222222-2222-4222-8222-222222222222#33333333-3333-4333-8333-333333333333';
      const root = buildValueEditor({
        networkId: CORPUS_NET,
        definition: corpusDefinition('cross_network_ref'),
        value: null,
        save: async () => true,
      }) as unknown as ShimElement;
      const input = corpusFind(root, 'cross-network-ref-add');
      const clear = corpusCornerClear(root);
      assert.ok(input !== null && clear !== null, 'кросс-ссылка: поле и «✕» построены');
      assert.equal(clear.hidden, true, 'кросс-ссылка: пусто — «✕» скрыта');
      assert.equal(updateValueEditor(root, address), true, 'кросс-ссылка: апдейтер зарегистрирован');
      assert.equal(clear.hidden, false, 'кросс-ссылка: значение — «✕» видима');
      assert.ok(corpusFind(root, 'cross-network-ref-add') === input, 'кросс-ссылка: input тот же');
      assert.equal(updateValueEditor(root, null), true, 'кросс-ссылка: очистка');
      assert.equal(clear.hidden, true, 'кросс-ссылка: пусто — «✕» скрыта');
    },
  },
  {
    id: 'buildMultiTextChipsEditor#1',
    run: async () => {
      const { buildValueEditor, updateValueEditor } = await loadValueEditorModule();
      const root = buildValueEditor({
        networkId: CORPUS_NET,
        definition: corpusDefinition('text', { multiple: true }),
        value: 'one',
        save: async () => true,
      }) as unknown as ShimElement;
      const input = corpusFind(root, 'value-chips-input');
      assert.ok(input !== null, 'чипы текста: поле добавления построено');
      assert.equal(corpusFindAll(root, 'prop-ref-cloud').length, 1, 'чипы текста: один чип');
      assert.equal(updateValueEditor(root, 'one, two'), true, 'чипы текста: апдейтер зарегистрирован');
      assert.equal(corpusFindAll(root, 'prop-ref-cloud').length, 1, 'чипы текста: легаси-скаляр — один чип');
      assert.equal(updateValueEditor(root, ['one', 'two']), true, 'чипы текста: массив обновлён');
      assert.equal(corpusFindAll(root, 'prop-ref-cloud').length, 2, 'чипы текста: два чипа');
      assert.ok(corpusFind(root, 'value-chips-input') === input, 'чипы текста: input тот же');
      assert.equal(updateValueEditor(root, null), true, 'чипы текста: очистка');
      assert.equal(corpusFindAll(root, 'prop-ref-cloud').length, 0, 'чипы текста: чипы убраны');
    },
  },
  {
    id: 'buildScalarTextEditor#1',
    run: async () => {
      const { buildValueEditor, updateValueEditor } = await loadValueEditorModule();
      const root = buildValueEditor({
        networkId: CORPUS_NET,
        definition: corpusDefinition('text', { options: ['alpha', 'beta'] }),
        value: '',
        save: async () => true,
      }) as unknown as ShimElement;
      const input = corpusFind(root, 'prop-editor');
      const clear = corpusFind(root, 'ui-clearable-btn');
      assert.ok(input !== null && clear !== null, 'text options: поле и «✕» построены');
      assert.equal(clear.hidden, true, 'text options: пусто — «✕» скрыта');
      assert.equal(updateValueEditor(root, 'alpha'), true, 'text options: апдейтер зарегистрирован');
      assert.equal(clear.hidden, false, 'text options: значение — «✕» видима');
      assert.ok(corpusFind(root, 'prop-editor') === input, 'text options: input тот же');
      assert.equal(updateValueEditor(root, ''), true, 'text options: очистка');
      assert.equal(clear.hidden, true, 'text options: пусто — «✕» скрыта');
    },
  },
  {
    id: 'buildScalarTextEditor#2',
    run: async () => {
      const { buildValueEditor, updateValueEditor } = await loadValueEditorModule();
      const root = buildValueEditor({
        networkId: CORPUS_NET,
        definition: corpusDefinition('url'),
        value: '',
        save: async () => true,
      }) as unknown as ShimElement;
      const input = corpusFind(root, 'prop-editor');
      const clear = corpusFind(root, 'ui-clearable-btn');
      assert.ok(input !== null && clear !== null, 'url: поле и «✕» построены');
      assert.equal(clear.hidden, true, 'url: пусто — «✕» скрыта');
      assert.equal(updateValueEditor(root, 'https://example.test'), true, 'url: апдейтер зарегистрирован');
      assert.equal(clear.hidden, false, 'url: значение — «✕» видима');
      assert.ok(corpusFind(root, 'prop-editor') === input, 'url: input тот же');
      assert.equal(updateValueEditor(root, ''), true, 'url: очистка');
      assert.equal(clear.hidden, true, 'url: пусто — «✕» скрыта');
    },
  },
  {
    id: 'buildScalarTextEditor#3',
    run: async () => {
      const { buildValueEditor, updateValueEditor } = await loadValueEditorModule();
      const root = buildValueEditor({
        networkId: CORPUS_NET,
        definition: corpusDefinition('text'),
        value: '',
        save: async () => true,
      }) as unknown as ShimElement;
      const input = corpusFind(root, 'prop-editor');
      const clear = corpusFind(root, 'ui-clearable-btn');
      assert.ok(input !== null && clear !== null, 'text: поле и «✕» построены');
      assert.equal(clear.hidden, true, 'text: пусто — «✕» скрыта');
      assert.equal(updateValueEditor(root, 'new-value'), true, 'text: апдейтер зарегистрирован');
      assert.equal(clear.hidden, false, 'text: значение — «✕» видима');
      assert.ok(corpusFind(root, 'prop-editor') === input, 'text: input тот же');
      assert.equal(updateValueEditor(root, ''), true, 'text: очистка');
      assert.equal(clear.hidden, true, 'text: пусто — «✕» скрыта');
    },
  },
  {
    id: 'buildNumberEditor#1',
    run: async () => {
      const { buildValueEditor, updateValueEditor } = await loadValueEditorModule();
      const root = buildValueEditor({
        networkId: CORPUS_NET,
        definition: corpusDefinition('number'),
        value: null,
        save: async () => true,
      }) as unknown as ShimElement;
      const input = corpusFind(root, 'prop-editor');
      const clear = corpusFind(root, 'ui-clearable-btn');
      assert.ok(input !== null && clear !== null, 'number: поле и «✕» построены');
      assert.equal(clear.hidden, true, 'number: пусто — «✕» скрыта');
      assert.equal(updateValueEditor(root, 42), true, 'number: апдейтер зарегистрирован');
      assert.equal(clear.hidden, false, 'number: значение — «✕» видима');
      assert.ok(corpusFind(root, 'prop-editor') === input, 'number: input тот же');
      assert.equal(updateValueEditor(root, null), true, 'number: очистка');
      assert.equal(clear.hidden, true, 'number: пусто — «✕» скрыта');
    },
  },
  {
    id: 'buildDateEditor#1',
    run: async () => {
      const { buildValueEditor, updateValueEditor } = await loadValueEditorModule();
      const root = buildValueEditor({
        networkId: CORPUS_NET,
        definition: corpusDefinition('date'),
        value: null,
        save: async () => true,
      }) as unknown as ShimElement;
      const input = corpusFind(root, 'prop-editor');
      const clear = corpusFind(root, 'ui-clearable-btn');
      assert.ok(input !== null && clear !== null, 'date: поле и «✕» построены');
      assert.equal(clear.hidden, true, 'date: пусто — «✕» скрыта');
      assert.equal(updateValueEditor(root, '2026-12-19'), true, 'date: апдейтер зарегистрирован');
      assert.equal(clear.hidden, false, 'date: значение — «✕» видима');
      assert.ok(corpusFind(root, 'prop-editor') === input, 'date: input тот же');
      assert.equal(updateValueEditor(root, null), true, 'date: очистка');
      assert.equal(clear.hidden, true, 'date: пусто — «✕» скрыта');
    },
  },
  {
    id: 'buildBoolEditor#1',
    run: async () => {
      const { buildValueEditor, updateValueEditor } = await loadValueEditorModule();
      const select = buildValueEditor({
        networkId: CORPUS_NET,
        definition: corpusDefinition('bool'),
        value: null,
        boolTriState: true,
        save: async () => true,
      }) as unknown as ShimElement;
      const initial = select.value;
      assert.equal(updateValueEditor(select, true), true, 'bool select: апдейтер зарегистрирован');
      assert.notEqual(select.value, initial, 'bool select: значение изменилось');
      assert.equal(updateValueEditor(select, null), true, 'bool select: очистка');
      assert.equal(select.value, initial, 'bool select: значение вернулось');
    },
  },
  {
    id: 'buildBoolEditor#2',
    run: async () => {
      const { buildValueEditor, updateValueEditor } = await loadValueEditorModule();
      const check = buildValueEditor({
        networkId: CORPUS_NET,
        definition: corpusDefinition('bool'),
        value: false,
        save: async () => true,
      }) as unknown as ShimElement;
      assert.equal(updateValueEditor(check, true), true, 'bool checkbox: апдейтер зарегистрирован');
      assert.equal(check.checked, true, 'bool checkbox: включён');
      assert.equal(updateValueEditor(check, false), true, 'bool checkbox: повторный апдейт');
      assert.equal(check.checked, false, 'bool checkbox: выключен');
    },
  },
  {
    id: 'buildLinkValueEditor#1',
    run: async () => {
      const { buildValueEditor, updateValueEditor } = await loadValueEditorModule();
      const root = buildValueEditor({
        networkId: CORPUS_NET,
        definition: corpusDefinition('link'),
        value: [],
        save: async () => true,
      }) as unknown as ShimElement;
      const input = corpusFind(root, 'link-value-add');
      const clear = corpusCornerClear(root);
      assert.ok(input !== null && clear !== null, 'link: поле и «✕» построены');
      assert.equal(clear.hidden, true, 'link: пусто — «✕» скрыта');
      assert.equal(
        updateValueEditor(root, [
          {
            link_id: 'l1',
            target_id: 't2',
            target_title: 'Target',
            target_type_id: null,
            comment: null,
          },
        ]),
        true,
        'link: апдейтер зарегистрирован',
      );
      assert.equal(corpusFindAll(root, 'prop-ref-cloud').length, 1, 'link: чип добавлен');
      assert.equal(clear.hidden, false, 'link: значение — «✕» видима');
      assert.ok(corpusFind(root, 'link-value-add') === input, 'link: input тот же');
      assert.equal(updateValueEditor(root, []), true, 'link: очистка');
      assert.equal(corpusFindAll(root, 'prop-ref-cloud').length, 0, 'link: чипы убраны');
      assert.equal(clear.hidden, true, 'link: пусто — «✕» скрыта');
    },
  },
];

/**
 * Позитивы-мета сторожа: их исполнение в самом файле ловится шаблоном по
 * тексту `SELF_FILE`. Снятие счётчика, проверки в цикле самопроверки или
 * самого `it` (либо его якоря в первом `it`) краснит прогон.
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
    name: 'позитивы сторожа: it удерживается',
    pattern:
      /it\(\s*'позитивы сторожа: проверки реально исполняются в файле',\s*\(\)\s*=>\s*\{\s*assert\.equal\(\s*path\.resolve\(SELF_FILE\),\s*path\.resolve\(fileURLToPath\(import\.meta\.url\)\),\s*'SELF_FILE указывает не на сам файл сторожа',?\s*\);\s*assert\.deepEqual\(\s*caseLineViolations\(\s*'GUARD_POSITIVE_BASELINE',\s*GUARD_POSITIVE_BASELINE,\s*GUARD_POSITIVE_CHECKS,?\s*\),\s*\[\],\s*'линия позитивов сторожа разошлась с таблицей',?\s*\);\s*assert\.deepEqual\(\s*positiveCheckViolations\(\s*GUARD_POSITIVE_CHECKS,\s*fs\.readFileSync\(SELF_FILE, 'utf8'\),?\s*\),\s*\[\],\s*'позитив сторожа не исполняется в его файле',?\s*\);\s*\}\);/,
    reason: 'it проверки позитивов-мета снят или его вызовы изменены',
  },
  {
    name: 'позитивы сторожа: якорь в первом it на месте',
    pattern:
      /it\(\s*'линии включения по данным и самопроверка не пусты',\s*\(\)\s*=>\s*\{\s*assert\.equal\(\s*path\.resolve\(SELF_FILE\),\s*path\.resolve\(fileURLToPath\(import\.meta\.url\)\),\s*'SELF_FILE указывает не на сам файл сторожа',?\s*\);\s*assert\.deepEqual\(\s*caseLineViolations\(\s*'GUARD_POSITIVE_BASELINE',\s*GUARD_POSITIVE_BASELINE,\s*GUARD_POSITIVE_CHECKS,?\s*\),\s*\[\],\s*'якорь: линия позитивов сторожа разошлась с таблицей',?\s*\);\s*assert\.deepEqual\(\s*positiveCheckViolations\(\s*GUARD_POSITIVE_CHECKS,\s*fs\.readFileSync\(SELF_FILE, 'utf8'\),?\s*\),\s*\[\],\s*'якорь: позитив сторожа не исполняется в его файле',?\s*\);\s*assertNonEmptyLines\(\);\s*\}\);/,
    reason: 'первый it с якорной сверкой позитивов-мета снят или изменён',
  },
  {
    name: 'линии включения: assertNonEmptyLines проверяет все линии',
    pattern:
      /function assertNonEmptyLines\(\): void \{\s*assert\.ok\(VALUE_UPDATER_SITES\.length > 0, 'линия VALUE_UPDATER_SITES пуста'\);\s*assert\.ok\(UPDATER_CASES\.length > 0, 'таблица UPDATER_CASES пуста'\);\s*assert\.ok\(PROPERTIES_REBUILD_WHITELIST\.size > 0, 'линия PROPERTIES_REBUILD_WHITELIST пуста'\);\s*assert\.ok\(SELF_CHECK_CASES\.length > 0, 'таблица SELF_CHECK_CASES пуста'\);\s*assert\.ok\(SELF_CHECK_BASELINE\.length > 0, 'линия SELF_CHECK_BASELINE пуста'\);\s*\}/,
    reason: 'проверка непустоты линий включения ослаблена или снята',
  },
  {
    name: 'якорь: линия имён кейсов самопроверки удерживается',
    pattern:
      /it\(\s*'линия имён кейсов самопроверки совпадает с таблицей \(двусторонняя\)',\s*\(\)\s*=>\s*\{\s*assert\.equal\(\s*SELF_CHECK_BASELINE\.length,\s*SELF_CHECK_CASES\.length,\s*'линия SELF_CHECK_BASELINE покрывает таблицу кейсов один к одному',?\s*\);\s*const found = caseLineViolations\('SELF_CHECK_BASELINE', SELF_CHECK_BASELINE, SELF_CHECK_CASES\);\s*assert\.deepEqual\(found, \[\], `линия кейсов самопроверки нарушена:\\n\$\{found\.join\('\\n'\)\}`\);\s*\}\);/,
    reason: 'it двусторонней сверки линии имён кейсов снят или его ассерты изменены',
  },
  {
    name: 'якорь: шапка редактора обновляется на месте',
    pattern:
      /it\(\s*'шапка редактора обновляется на месте: render\(\) идёт через retargetHeader, patchHeader — запасной',\s*\(\)\s*=>\s*\{[\s\S]*?headerPathViolations\(editor\)/,
    reason: 'it правила шапки снят или его проверка изменена',
  },
  {
    name: 'якорь: строки свойств обновляются на месте',
    pattern:
      /it\(\s*'строки свойств обновляются на месте: пересборки только по белому списку функций и при смене формы',\s*\(\)\s*=>\s*\{[\s\S]*?rebuildViolations\(properties, PROPERTIES_REBUILD_WHITELIST\)/,
    reason: 'it правила строк свойств снят или его проверка изменена',
  },
  {
    name: 'якорь: кнопка очистки следит за значением',
    pattern:
      /it\(\s*'кнопка очистки: обёртка сама следит за программной установкой значения, ручного syncClearable нет',\s*\(\)\s*=>\s*\{[\s\S]*?clearableHookViolations\(field, valueEditor\)/,
    reason: 'it корневого средства «✕» снят или его проверка изменена',
  },
  {
    name: 'якорь: реестр апдейтеров и кейсы',
    pattern:
      /it\(\s*'реестр апдейтеров значения: каждый вызов registerValueUpdater имеет проверочный кейс',\s*\(\)\s*=>\s*\{[\s\S]*?updaterCoverageViolations\(\s*extracted,\s*VALUE_UPDATER_SITES/,
    reason: 'it сверки реестра апдейтеров с кейсами снят или его проверка изменена',
  },
  {
    name: 'якорь: корпус апдейтеров исполняется',
    pattern:
      /it\(\s*'корпус апдейтеров значения: updateValueEditor обновляет значение, «✕» синхронна',\s*async\s*\(\)\s*=>\s*\{[\s\S]*?for \(const probe of UPDATER_CASES\) \{\s*const before = selfCheckAssertions;\s*try \{\s*await probe\.run\(\);/,
    reason: 'it динамического корпуса апдейтеров снят или его цикл изменён',
  },
  {
    name: 'якорь: пустота линий проверяется вызовом',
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
];

const GUARD_POSITIVE_BASELINE: readonly string[] = [
  'счётчик проверок: объявлен',
  'счётчик проверок: Proxy считает вызовы',
  'счётчик проверок: инкремент на каждом вызове',
  'проверка счётчика: before до run в цикле',
  'проверка счётчика: вызов и проверка в цикле',
  'самопроверка: ошибка кейса не глотается',
  'позитивы сторожа: it удерживается',
  'позитивы сторожа: якорь в первом it на месте',
  'линии включения: assertNonEmptyLines проверяет все линии',
  'якорь: линия имён кейсов самопроверки удерживается',
  'якорь: шапка редактора обновляется на месте',
  'якорь: строки свойств обновляются на месте',
  'якорь: кнопка очистки следит за значением',
  'якорь: реестр апдейтеров и кейсы',
  'якорь: корпус апдейтеров исполняется',
  'якорь: пустота линий проверяется вызовом',
  'якорь: прямой it якорей удерживается',
  'якорь: взаимный it якорей удерживается',
];

describe('сторож: обновление редактора на месте (11055e57, e75e66c8)', () => {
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

  it('шапка редактора обновляется на месте: render() идёт через retargetHeader, patchHeader — запасной', () => {
    const editor = fs.readFileSync(EDITOR_TS, 'utf8');
    assert.equal(editor, EDITOR_SOURCE, 'прямое чтение editor.ts совпадает с общим');
    const violations = headerPathViolations(editor);
    assert.deepEqual(violations, [], violations.join('\n'));
  });

  it('строки свойств обновляются на месте: пересборки только по белому списку функций и при смене формы', () => {
    const properties = fs.readFileSync(PROPERTIES_TS, 'utf8');
    assert.equal(properties, PROPERTIES_SOURCE, 'прямое чтение properties.ts совпадает с общим');
    const violations = [
      ...rebuildViolations(properties, PROPERTIES_REBUILD_WHITELIST),
      ...typedUpdateViolations(properties),
      ...outsideUpdateViolations(properties),
    ];
    assert.deepEqual(violations, [], violations.join('\n'));
  });

  it('кнопка очистки: обёртка сама следит за программной установкой значения, ручного syncClearable нет', () => {
    const field = fs.readFileSync(FIELD_TS, 'utf8');
    const valueEditor = fs.readFileSync(VALUE_EDITOR_TS, 'utf8');
    assert.equal(field, FIELD_SOURCE, 'прямое чтение field.ts совпадает с общим');
    assert.equal(valueEditor, VALUE_EDITOR_SOURCE, 'прямое чтение value-editor.ts совпадает с общим');
    const violations = clearableHookViolations(field, valueEditor);
    assert.deepEqual(violations, [], violations.join('\n'));
  });

  it('реестр апдейтеров значения: каждый вызов registerValueUpdater имеет проверочный кейс', () => {
    const valueEditor = fs.readFileSync(VALUE_EDITOR_TS, 'utf8');
    const extracted = extractUpdaterSites(valueEditor);
    const registryViolations = updaterCoverageViolations(
      extracted,
      VALUE_UPDATER_SITES.map((id) => ({ id })),
    );
    assert.deepEqual(
      registryViolations,
      [],
      `вызовы registerValueUpdater разошлись с реестром VALUE_UPDATER_SITES:\n${registryViolations.join('\n')}`,
    );
    const coverageViolations = updaterCoverageViolations(VALUE_UPDATER_SITES, UPDATER_CASES);
    assert.deepEqual(coverageViolations, [], coverageViolations.join('\n'));
  });

  it('корпус апдейтеров значения: updateValueEditor обновляет значение, «✕» синхронна', async () => {
    const { buildValueEditor, updateValueEditor } = await loadValueEditorModule();
    assert.equal(typeof buildValueEditor, 'function', 'buildValueEditor экспортирован');
    assert.equal(typeof updateValueEditor, 'function', 'updateValueEditor экспортирован');
    for (const probe of UPDATER_CASES) {
      const before = selfCheckAssertions;
      try {
        await probe.run();
      } catch (error) {
        assert.fail(`кейс апдейтера «${probe.id}»: ${(error as Error).message}`);
      }
      assert.ok(
        selfCheckAssertions > before,
        `кейс апдейтера «${probe.id}» не выполнил ни одной проверки`,
      );
    }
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
 * чтения; границы самопроверки — точный список в шапке файла, пересчёт —
 * `npm run guard:anchors -- client`, проверка без записи —
 * `npm run guard:anchors:check -- client`; свежесть якорей стережёт
 * `guard-anchors-fresh.test.ts`.
 */
const SELF_SOURCE_SKELETON_HASH = '8f3efd8a98b31f52';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'линии включения по данным и самопроверка не пусты', hash: 'ac167cd371a99d2b' },
  { name: 'самопроверка логики сторожа', hash: '194017f23fcd5ebf' },
  { name: 'линия имён кейсов самопроверки совпадает с таблицей (двусторонняя)', hash: 'e2bd1ca42f46e233' },
  { name: 'шапка редактора обновляется на месте: render() идёт через retargetHeader, patchHeader — запасной', hash: '0c5178d8d0a23b83' },
  { name: 'строки свойств обновляются на месте: пересборки только по белому списку функций и при смене формы', hash: 'a73254745b033339' },
  { name: 'кнопка очистки: обёртка сама следит за программной установкой значения, ручного syncClearable нет', hash: '1cce842b469ea758' },
  { name: 'реестр апдейтеров значения: каждый вызов registerValueUpdater имеет проверочный кейс', hash: '5b867eb7647f451e' },
  { name: 'корпус апдейтеров значения: updateValueEditor обновляет значение, «✕» синхронна', hash: '76fda4991eafdad8' },
  { name: 'позитивы сторожа: проверки реально исполняются в файле', hash: '50e1cfe0c5dcb594' },
  { name: 'якорь самопроверки: тексты it не сокращены (прямой)', hash: 'a94dbe54e000a51d' },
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
    const skeletonFound = selfSourceSkeletonViolations(source, SELF_SOURCE_SKELETON_HASH);
    assert.deepEqual(skeletonFound, [], skeletonFound.join('\n'));
    const found = selfSourceAnchorsViolations(source, SELF_SOURCE_ANCHORS);
    assert.deepEqual(found, [], found.join('\n'));
  });
});
/* self-source-anchors:end */
