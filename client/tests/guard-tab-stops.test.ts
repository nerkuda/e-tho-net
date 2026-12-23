/**
 * Сторож одной остановки Tab на контейнерах со списками (стандарт 6136196f,
 * задача 9ccc567b).
 *
 * Стандарт 6136196f: у списка/таблицы-контейнера — ОДНА остановка Tab; каретка и
 * DOM-фокус согласованы; внутренние фокусируемые выведены из Tab-обхода;
 * механику даёт roving (фасад `lib/ui/list.ts`, опция `targetOf`) либо
 * aria-activedescendant. Таблицы Vaadin Grid исключены только из МЕХАНИК
 * roving/activedescendant (ревизия 2 требования): правило «контейнер — одна
 * остановка Tab» на них действует — обёртка `lib/ui/table.ts` держит
 * единственный стоп как якорь возврата фокуса, внутренние стопы погашены.
 *
 * Держат пять правил:
 * 1. Реестр контейнеров {@link TAB_STOP_SURFACES} («файл → механика + маркер»):
 *    маркер механики обязан жить в файле (`targetOf:` / `aria-activedescendant` /
 *    `vaadinGridAdapter` / `createTable<`); пропал маркер — механика одной
 *    остановки снята.
 * 2. Литеральные Tab-стопы: строка `tabIndex = 0` /
 *    `setAttribute('tabindex', '0')` в файле контейнера допустима только там, где
 *    объявлена механизмом (`allowedStopLines`); у roving/activedescendant-
 *    контейнеров литеральных стопов быть не должно — остановку ставит механика;
 *    объявленный стоп механизма (`requiresStopLine`) обязан остаться.
 * 3. Рост: файл, объявивший roving-строку (`targetOf:`), обязан иметь строку
 *    реестра — новая roving-поверхность входит в линию осознанно.
 * 4. Снятие навигации: у каждого roving-вызова `createListNav` (`targetOf:`)
 *    в файле есть вызов `destroy()` — иначе список переживёт закрытие или
 *    пересборку представления.
 * 5. Контролы строк таблиц вне Tab (ревизия 3 требования 6136196f): в файлах
 *    с флагом `rowControlsOutOfTab` каждая ссылка-кнопка строки
 *    (`button(... 'link-btn')`) объявлена переменной с уникальным именем и
 *    получает `tabIndex = -1` при создании — иначе light-DOM кнопка ячейки
 *    возвращает таблице лишние Tab-стопы.
 *
 * Самопроверка (стандарт f36a5207). Логика сторожа — чистые функции; фикстурные
 * кейсы {@link SELF_CHECK_CASES} держат «должно краснить» и «должно быть чисто».
 * Четыре линии включения — {@link TAB_STOP_BASELINE}, {@link SELF_CHECK_BASELINE},
 * {@link ROVING_LIST_NAV_BASELINE} и {@link ROW_CONTROL_BASELINE}: пустая линия —
 * красный. У линии кейсов сверка строгая (кейс и линия в одном файле), у линии
 * контейнеров — включение (новый контейнер линию не требует, но roving-строка
 * без записи краснит третье правило), у линии roving-вызовов — сверка данных
 * «файл:переменная», у линии контролов строк — сверка данных «файл:переменная».
 * Ветки пустоты подаются отдельными кейсами с пустой линией и пустым фактическим
 * набором: пустая линия контейнеров, пустой набор файлов, пустая линия без кейсов.
 *
 * Граница правила. Статически проверяется наличие механики и инвентарь
 * литеральных стопов, а не поведение: каретка/фокус/Enter доказываются тестами
 * по местам (`filter-tree-roving`, `layers-diff-roving`,
 * `property-manager-usage-roving`, `attachments-list-roving`,
 * `links-tab-roving`, `admin-tab-order`). Механизмы-реализации (`lib/ui/list.ts`,
 * `lib/ui/current-element.ts`) вне реестра — они сами ставят стопы. Литеральный
 * стоп в тернарной форме (`tabIndex = условие ? 0 : -1`) правилом не виден — его
 * ставит механизм, а не разметка контейнера. aria-activedescendant-потребители,
 * которых задача не касалась (палитра команд, дерево `lib/ui`), в реестр не
 * входят — линия растёт по мере перевода поверхностей. Правило контролов строк
 * узнаёт ссылку строки по классу `link-btn`: другой фокусируемый контрол ячейки
 * статически не распознаётся — его поведение держит DOM-тест `admin-tab-order`.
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

const RENDERER_ROOT = path.join(path.resolve(import.meta.dirname, '..'), 'src', 'renderer');

/** Литеральный Tab-стоп разметки: свойство или атрибут. */
const TAB_STOP_LITERAL = /\.tabIndex\s*=\s*0\b|\.setAttribute\(\s*['"]tabindex['"]\s*,\s*['"]0['"]\s*\)/;

/** Объявление roving-строки фасаду списка (опция `targetOf`). */
const ROVING_TARGET = /targetOf:\s*\(/;

/** Механика одной остановки Tab на контейнере. */
type TabStopMechanic = 'roving' | 'activedescendant' | 'table-exception' | 'facade-table';

/** Контейнер с механикой одной остановки: что, где и чем доказано статически. */
interface TabStopSurface {
  /** Файл относительно `client/src/renderer` (прямые слэши). */
  file: string;
  /** Роль контейнера — для сообщений. */
  container: string;
  mechanic: TabStopMechanic;
  /** Маркер механики в тексте файла. */
  marker: RegExp;
  /**
   * Разрешённые строки с литеральным Tab-стопом (не-стоповые фокусируемые вроде
   * ручки-разделителя или стоп механизма). Пусто/нет — литеральных стопов быть
   * не должно.
   */
  allowedStopLines?: readonly RegExp[];
  /** Объявленный стоп механизма обязан остаться в файле. */
  requiresStopLine?: boolean;
  /**
   * Внутренние light-DOM контролы строк таблицы (кнопки строк, создаваемые
   * хелпером `button(...)`) обязаны выводиться из Tab: `tabIndex = -1` при
   * создании (требование 6136196f, ревизия 3).
   */
  rowControlsOutOfTab?: boolean;
}

/**
 * Реестр контейнеров с механикой одной остановки Tab. Строки только растут:
 * новая roving-поверхность (`targetOf:`) обязана появиться здесь, а снятие
 * механики или стопа краснит сверку.
 */
const TAB_STOP_SURFACES: readonly TabStopSurface[] = [
  {
    file: 'admin/admin.ts',
    container: 'таблицы вкладок админ-панели',
    mechanic: 'facade-table',
    marker: /createTable</,
    // Ссылки ячейки «Действия» — единственные light-DOM Tab-стопы строк
    // таблиц фасада (круг 3А задачи 9ccc567b): операции строки доступны из
    // меню строки (Shift+F10) и тулбара над списком по текущей строке.
    rowControlsOutOfTab: true,
  },
  {
    file: 'editor/attachments.ts',
    container: 'список вложений',
    mechanic: 'roving',
    marker: /targetOf:/,
  },
  {
    file: 'editor/links-tab.ts',
    container: 'упоминания и публикации',
    mechanic: 'roving',
    marker: /targetOf:/,
  },
  {
    file: 'editor/properties.ts',
    container: 'списки свойств (образец)',
    mechanic: 'roving',
    marker: /targetOf:/,
  },
  {
    file: 'lib/filter-tree.ts',
    container: 'строки дерева фильтров',
    mechanic: 'roving',
    marker: /targetOf:/,
    // Литерал строки обязателен: roving-синк оставляет `0` ровно одной строке,
    // а сторож `guard-ui-discoverability` требует литерал в файле-потребителе.
    allowedStopLines: [/item\.tabIndex = 0;/, /item\.setAttribute\('tabindex', '0'\);/],
    requiresStopLine: true,
  },
  {
    file: 'lib/shortcut-editor.ts',
    container: 'строки редактора сочетаний',
    mechanic: 'activedescendant',
    marker: /aria-activedescendant/,
  },
  {
    file: 'lib/ui/table.ts',
    container: 'обёртка таблицы (одна остановка Tab, механики roving/activedescendant не применяются)',
    mechanic: 'table-exception',
    marker: /vaadinGridAdapter/,
    // Стоп обёртки — якорь возврата фокуса и владелец keydown-навигации
    // (правило 10 требования 11ddd910, ошибка 28d69bc6); таблицы Vaadin Grid
    // исключены только из механик roving/activedescendant (ревизия 2
    // требования 6136196f) — стоп обёртки и есть единственная остановка.
    allowedStopLines: [/wrapper\.tabIndex = 0;/],
    requiresStopLine: true,
  },
  {
    file: 'screens/layers.ts',
    container: 'строки списка отличий слоя',
    mechanic: 'roving',
    marker: /targetOf:/,
  },
  {
    file: 'screens/property-manager.ts',
    container: 'строки таблицы использования',
    mechanic: 'roving',
    marker: /targetOf:/,
  },
  {
    file: 'screens/type-manager.ts',
    container: 'строки таблицы привязок типа',
    mechanic: 'roving',
    marker: /targetOf:/,
    // `tabindex=0` у ручки-разделителя — не стоп контейнера: это отдельный
    // фокусируемый орган изменения ширины колонок.
    allowedStopLines: [/splitter\.setAttribute\('tabindex', '0'\)/],
  },
  {
    file: 'selection/selection.ts',
    container: 'строки панели выделения (образец)',
    mechanic: 'roving',
    marker: /mechanic: 'roving'/,
  },
];

/**
 * Базовая линия реестра контейнеров — снимок на момент доработки (задача
 * 9ccc567b). Тест роста краснит, если строка линии снята из реестра или линия
 * пуста. Добавление контейнера линию не требует — проверка на включение.
 */
const TAB_STOP_BASELINE = [
  'admin/admin.ts',
  'editor/attachments.ts',
  'editor/links-tab.ts',
  'editor/properties.ts',
  'lib/filter-tree.ts',
  'lib/shortcut-editor.ts',
  'lib/ui/table.ts',
  'screens/layers.ts',
  'screens/property-manager.ts',
  'screens/type-manager.ts',
  'selection/selection.ts',
];

/**
 * Базовая линия roving-вызовов — снимок пар «файл:переменная» (стандарт
 * f36a5207: линия — данные, а не числовой счётчик). Новый roving-вызов или
 * исчезнувший вызов краснят сверку, значит сканер destroy молча не сокращается.
 * `editor/properties.ts:nav` в линии дважды — два независимых списка свойств.
 */
const ROVING_LIST_NAV_BASELINE: readonly string[] = [
  'editor/attachments.ts:listNav',
  'editor/links-tab.ts:boxNav',
  'editor/links-tab.ts:publicationNav',
  'editor/properties.ts:nav',
  'editor/properties.ts:nav',
  'lib/filter-tree.ts:rowList',
  'screens/layers.ts:diffList',
  'screens/property-manager.ts:nav',
  'screens/property-manager.ts:usageNav',
  'screens/type-manager.ts:ownNav',
];

/**
 * Перепись внутренних контролов строк таблиц (правило «вне Tab», ревизия 3
 * требования 6136196f): пары «файл:переменная». Строка линии — данные, а не
 * счётчик: новый контрол входит осознанно, исчезнувший или переименованный
 * краснит сверку, значит сканер молча не сокращается. Имена переменных в файле
 * уникальны — иначе `tabIndex = -1` не привязать к конкретной кнопке (правило
 * сторожа проверяет повторы).
 */
const ROW_CONTROL_BASELINE: readonly string[] = [
  'admin/admin.ts:networkRemoveBtn',
  'admin/admin.ts:userKeyBtn',
  'admin/admin.ts:userRemoveBtn',
  'admin/admin.ts:userToggleBtn',
];

/** Сверка механики: маркер каждой строки реестра обязан жить в файле. */
function mechanismViolations(
  surfaces: readonly TabStopSurface[],
  texts: ReadonlyMap<string, string>,
): string[] {
  if (surfaces.length === 0) {
    return [
      'линия TAB_STOP_SURFACES пуста — перечень контейнеров одной остановки не сокращается до нуля',
    ];
  }
  if (texts.size === 0) {
    return ['фактический набор файлов пуст — механики одной остановки не проверены'];
  }
  const violations: string[] = [];
  for (const surface of surfaces) {
    const text = texts.get(surface.file);
    if (text === undefined) {
      violations.push(`${surface.file}: файл линии не найден (${surface.container})`);
      continue;
    }
    if (!surface.marker.test(text)) {
      violations.push(
        `${surface.file}: механика «${surface.mechanic}» не найдена (${surface.container}) — ` +
          `маркер ${String(surface.marker)} отсутствует`,
      );
    }
  }
  return violations;
}

/**
 * Литеральные Tab-стопы: каждая строка стопа обязана совпасть с разрешённым
 * шаблоном строки реестра, а объявленный стоп механизма — остаться в файле.
 */
function stopLineViolations(
  surfaces: readonly TabStopSurface[],
  texts: ReadonlyMap<string, string>,
): string[] {
  if (surfaces.length === 0) {
    return [
      'линия TAB_STOP_SURFACES пуста — перечень контейнеров одной остановки не сокращается до нуля',
    ];
  }
  if (texts.size === 0) {
    return ['фактический набор файлов пуст — литеральные Tab-стопы не проверены'];
  }
  const violations: string[] = [];
  for (const surface of surfaces) {
    const text = texts.get(surface.file);
    if (text === undefined) continue; // отсутствие файла краснит сверка механики
    const allowed = surface.allowedStopLines ?? [];
    let stopLines = 0;
    for (const [index, line] of text.split('\n').entries()) {
      if (!TAB_STOP_LITERAL.test(line)) continue;
      stopLines += 1;
      if (!allowed.some((pattern) => pattern.test(line))) {
        violations.push(
          `${surface.file}:${index + 1}: литеральный Tab-стоп вне объявленной механики ` +
            `«${surface.mechanic}» — ${line.trim()}`,
        );
      }
    }
    if (surface.requiresStopLine === true && stopLines === 0) {
      violations.push(
        `${surface.file}: объявленный Tab-стоп механизма «${surface.mechanic}» снят ` +
          `(${surface.container})`,
      );
    }
  }
  return violations;
}

/** Рост: roving-строка (`targetOf:`) обязана иметь строку реестра. */
function unregisteredRovingViolations(
  surfaces: readonly TabStopSurface[],
  texts: ReadonlyMap<string, string>,
): string[] {
  if (surfaces.length === 0) {
    return [
      'линия TAB_STOP_SURFACES пуста — перечень контейнеров одной остановки не сокращается до нуля',
    ];
  }
  if (texts.size === 0) {
    return ['фактический набор файлов пуст — roving-строки не проверены'];
  }
  const registered = new Set(surfaces.map((surface) => surface.file));
  return [...texts.entries()]
    .filter(([file, text]) => !registered.has(file) && ROVING_TARGET.test(text))
    .map(
      ([file]) =>
        `${file}: roving-строка (targetOf:) вне реестра — добавьте строку в TAB_STOP_SURFACES`,
    );
}

/** Вызов `createListNav` с roving-строкой: имя переменной и номер строки. */
interface RovingListNavCall {
  variable: string;
  line: number;
}

/**
 * Текст вызова от открывающей скобки до парной закрывающей. Строки и
 * комментарии пропускаются: скобки в подписях/регулярках не должны ломать
 * баланс (иначе `targetOf:` соседнего вызова приписывался бы не тому списку).
 */
function balancedCallText(source: string, openIndex: number): string {
  let depth = 0;
  let quote: string | null = null;
  for (let i = openIndex; i < source.length; i += 1) {
    const char = source[i]!;
    if (quote !== null) {
      if (char === '\\') {
        i += 1;
      } else if (char === quote) {
        quote = null;
      }
      continue;
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char;
      continue;
    }
    if (char === '/' && source[i + 1] === '/') {
      const lineEnd = source.indexOf('\n', i);
      i = lineEnd < 0 ? source.length : lineEnd;
      continue;
    }
    if (char === '/' && source[i + 1] === '*') {
      const blockEnd = source.indexOf('*/', i + 2);
      i = blockEnd < 0 ? source.length : blockEnd + 1;
      continue;
    }
    if (char === '(') depth += 1;
    if (char === ')') {
      depth -= 1;
      if (depth === 0) return source.slice(openIndex, i + 1);
    }
  }
  return source.slice(openIndex);
}

/** Все вызовы `createListNav`, чей адаптер объявляет `targetOf` (roving). */
function rovingListNavCalls(source: string): RovingListNavCall[] {
  const out: RovingListNavCall[] = [];
  const call = /(?<![\w$.])createListNav(?:<[^()]*>)?\s*\(/g;
  for (let match = call.exec(source); match !== null; match = call.exec(source)) {
    const open = source.indexOf('(', match.index + 'createListNav'.length);
    const args = balancedCallText(source, open);
    if (!/targetOf\s*:/.test(args)) continue;
    const lineStart = source.lastIndexOf('\n', match.index) + 1;
    const head = source.slice(lineStart, match.index);
    const declared = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*$/.exec(head);
    const assigned = /(?:this\s*\.\s*)?([A-Za-z_$][\w$]*)\s*=\s*$/.exec(head);
    const variable = declared?.[1] ?? assigned?.[1] ?? '?';
    out.push({ variable, line: source.slice(0, match.index).split('\n').length });
  }
  return out;
}

/**
 * У каждого roving-списка (`createListNav` с `targetOf`) навигация обязана
 * сниматься: в файле есть `<имя>.destroy()` (замечание верификатора круга 2 —
 * `usageNav` менеджера свойств и панель вложений публикации переживали
 * закрытие: документный клик-слушатель и контекст клавиатуры оставались).
 */
function listNavDestroyViolations(texts: ReadonlyMap<string, string>): string[] {
  const out: string[] = [];
  for (const [file, text] of texts) {
    for (const call of rovingListNavCalls(text)) {
      if (call.variable === '?') {
        out.push(
          `${file}:${call.line}: у createListNav с targetOf не найдено имя переменной — ` +
            'форма `const name = createListNav(...)` обязательна для проверки destroy',
        );
        continue;
      }
      const escaped = call.variable.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const destroyed = new RegExp(`(?<![\\w$.])${escaped}\\s*(?:\\?\\.|\\.)\\s*destroy\\s*\\(`);
      if (!destroyed.test(text)) {
        out.push(
          `${file}: ${call.variable}.destroy() не найден — навигация roving-списка ` +
            `(строка ${call.line}) переживёт закрытие/пересборку`,
        );
      }
    }
  }
  return out.sort();
}

/** Внутренний контрол строки таблицы: `const name = button(` с классом `link-btn`. */
interface RowControlCreation {
  /** Имя переменной; `?` — создание без привязки (вывод из Tab не привязать). */
  variable: string;
  line: number;
}

/** Прикладной класс ссылки-кнопки строки (словарь `guard-ui-buttons`). */
const ROW_CONTROL_CLASS = /['"]link-btn['"]/;

/**
 * Кнопки-контролы строк: вызовы `button(...)` с классом `link-btn`. Хелпер
 * `button` из `lib/dom.ts` — единственный способ создать ссылку-контрол
 * строки; переменная обязательна, иначе `tabIndex = -1` не привязать к
 * конкретной кнопке.
 */
function rowControlCreations(source: string): RowControlCreation[] {
  const out: RowControlCreation[] = [];
  const call = /(?<![\w$.])button\s*\(/g;
  for (let match = call.exec(source); match !== null; match = call.exec(source)) {
    const open = source.indexOf('(', match.index + 'button'.length);
    const args = balancedCallText(source, open);
    if (!ROW_CONTROL_CLASS.test(args)) continue;
    const lineStart = source.lastIndexOf('\n', match.index) + 1;
    const head = source.slice(lineStart, match.index);
    const declared = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*$/.exec(head);
    out.push({
      variable: declared?.[1] ?? '?',
      line: source.slice(0, match.index).split('\n').length,
    });
  }
  return out;
}

/**
 * Правило «внутренние фокусируемые контролы строк таблиц — вне Tab»
 * (требование 6136196f, ревизия 3, круг 3А задачи 9ccc567b): каждая
 * ссылка-кнопка ячейки строки объявлена переменной и получает
 * `tabIndex = -1` при создании. Проверяются только файлы-контейнеры с
 * флагом {@link TabStopSurface.rowControlsOutOfTab}. Имена переменных в файле
 * обязаны быть уникальны: привязка `имя.tabIndex = -1` к одной из двух
 * одноимённых кнопок статически неразличима (граница правила).
 */
function rowControlOutOfTabViolations(
  surfaces: readonly TabStopSurface[],
  texts: ReadonlyMap<string, string>,
): string[] {
  if (surfaces.length === 0) {
    return ['линия TAB_STOP_SURFACES пуста — контролы строк таблиц не проверены'];
  }
  if (texts.size === 0) {
    return ['фактический набор файлов пуст — контролы строк таблиц не проверены'];
  }
  const out: string[] = [];
  for (const surface of surfaces) {
    if (surface.rowControlsOutOfTab !== true) continue;
    const text = texts.get(surface.file);
    if (text === undefined) continue; // отсутствие файла краснит сверка механики
    const seen = new Set<string>();
    for (const creation of rowControlCreations(text)) {
      if (creation.variable === '?') {
        out.push(
          `${surface.file}:${creation.line}: контрол строки создан без переменной — ` +
            'форма `const name = button(...)` и `name.tabIndex = -1` обязательны',
        );
        continue;
      }
      if (seen.has(creation.variable)) {
        out.push(
          `${surface.file}: имя переменной контрола строки «${creation.variable}» повторяется — ` +
            'привязка `tabIndex = -1` к конкретной кнопке неразличима',
        );
        continue;
      }
      seen.add(creation.variable);
      const escaped = creation.variable.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const outOfTab = new RegExp(`(?<![\\w$.])${escaped}\\.tabIndex\\s*=\\s*-1\\s*;`);
      if (!outOfTab.test(text)) {
        out.push(
          `${surface.file}: ${creation.variable} не выведен из Tab — нет ` +
            `\`${creation.variable}.tabIndex = -1\` (контрол строки таблицы)`,
        );
      }
    }
  }
  return out;
}

/** Линия роста реестра контейнеров: строка линии обязана остаться в реестре. */
function growthViolations(
  baseline: readonly string[],
  surfaces: readonly TabStopSurface[],
): string[] {
  if (baseline.length === 0) {
    return [
      'базовая линия TAB_STOP_BASELINE пуста — перечень контейнеров не сокращается до нуля',
    ];
  }
  const files = new Set(surfaces.map((surface) => surface.file));
  return baseline
    .filter((file) => !files.has(file))
    .map((file) => `${file}: строка базовой линии снята из реестра контейнеров`);
}

/**
 * Линия кейсов самопроверки: пустая линия, снятый кейс и кейс вне линии —
 * красный. Проверка строгая (кейс и линия в одном файле): линия — снимок
 * таблицы кейсов, новый кейс заводится вместе со строкой линии.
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

/** Все `.ts` файлы рендерера рекурсивно (детерминированный порядок). */
function rendererFiles(dir: string): string[] {
  const files: string[] = [];
  const entries = fs
    .readdirSync(dir, { withFileTypes: true })
    .sort((left, right) => left.name.localeCompare(right.name));
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...rendererFiles(full));
    else if (entry.name.endsWith('.ts')) files.push(full);
  }
  return files;
}

/** Тексты всех файлов рендерера по относительному пути с прямыми слэшами. */
function rendererTexts(): Map<string, string> {
  const texts = new Map<string, string>();
  for (const file of rendererFiles(RENDERER_ROOT)) {
    const relative = path.relative(RENDERER_ROOT, file).split(path.sep).join('/');
    texts.set(relative, fs.readFileSync(file, 'utf8'));
  }
  return texts;
}

/** Фикстурный кейс логики сторожа: ожидается красный или чистота. */
interface TabStopSelfCheckCase {
  name: string;
  expected: 'red' | 'clean';
  violations: string[];
}

/** Фикстура: карта текстов «файл → содержимое». */
function textsOf(entries: Record<string, string>): Map<string, string> {
  return new Map(Object.entries(entries));
}

const FIXTURE_ROVING: TabStopSurface = {
  file: 'fixture-roving.ts',
  container: 'фикстурный roving-список',
  mechanic: 'roving',
  marker: /targetOf:/,
};

const FIXTURE_DECLARED: TabStopSurface = {
  file: 'fixture-declared.ts',
  container: 'фикстурный контейнер с объявленным стопом',
  mechanic: 'roving',
  marker: /targetOf:/,
  allowedStopLines: [/row\.tabIndex = 0;/],
  requiresStopLine: true,
};

const FIXTURE_RESIZER: TabStopSurface = {
  file: 'fixture-resizer.ts',
  container: 'фикстурный список с ручкой-разделителем',
  mechanic: 'roving',
  marker: /targetOf:/,
  allowedStopLines: [/splitter\.setAttribute\('tabindex', '0'\)/],
};

const FIXTURE_ROW_CONTROLS: TabStopSurface = {
  file: 'fixture-admin.ts',
  container: 'фикстурная таблица с контролами строк',
  mechanic: 'facade-table',
  marker: /createTable</,
  rowControlsOutOfTab: true,
};

/**
 * Самопроверка логики: каждый кейс гоняет чистые функции на фикстуре. Кейсы
 * «red» держат маркер механики, отсутствующий файл, литеральные стопы (вне
 * механики, снятый стоп, мимо разрешённых строк), рост реестра и обе ветки
 * пустоты; кейсы «clean» — позитив всех правил.
 */
const SELF_CHECK_CASES: TabStopSelfCheckCase[] = [
  {
    name: 'механика: маркер roving снят',
    expected: 'red',
    violations: mechanismViolations(
      [FIXTURE_ROVING],
      textsOf({ 'fixture-roving.ts': 'const list = createListNav(root, options);' }),
    ),
  },
  {
    name: 'механика: файл линии не найден',
    expected: 'red',
    violations: mechanismViolations(
      [FIXTURE_ROVING],
      textsOf({ 'fixture-other.ts': 'targetOf: (row) => row;' }),
    ),
  },
  {
    name: 'механика: пустая линия контейнеров',
    expected: 'red',
    violations: mechanismViolations([], textsOf({ 'fixture-roving.ts': 'targetOf: (row) => row;' })),
  },
  {
    name: 'механика: пустой фактический набор',
    expected: 'red',
    violations: mechanismViolations([FIXTURE_ROVING], new Map()),
  },
  {
    name: 'стоп: литеральный стоп вне объявленной механики',
    expected: 'red',
    violations: stopLineViolations(
      [FIXTURE_ROVING],
      textsOf({ 'fixture-roving.ts': 'targetOf: (row) => row;\nbox.tabIndex = 0;' }),
    ),
  },
  {
    name: 'стоп: объявленный стоп механизма снят',
    expected: 'red',
    violations: stopLineViolations(
      [FIXTURE_DECLARED],
      textsOf({ 'fixture-declared.ts': 'targetOf: (row) => row;' }),
    ),
  },
  {
    name: 'стоп: стоп мимо разрешённых строк',
    expected: 'red',
    violations: stopLineViolations(
      [FIXTURE_RESIZER],
      textsOf({ 'fixture-resizer.ts': 'targetOf: (row) => row;\nlist.tabIndex = 0;' }),
    ),
  },
  {
    name: 'стоп: пустой фактический набор',
    expected: 'red',
    violations: stopLineViolations([FIXTURE_ROVING], new Map()),
  },
  {
    name: 'вне линии: roving-строка без строки линии',
    expected: 'red',
    violations: unregisteredRovingViolations(
      [FIXTURE_ROVING],
      textsOf({ 'fixture-new.ts': 'targetOf: (row) => row;' }),
    ),
  },
  {
    name: 'вне линии: пустой фактический набор',
    expected: 'red',
    violations: unregisteredRovingViolations([FIXTURE_ROVING], new Map()),
  },
  {
    name: 'destroy: roving-список без снятия навигации',
    expected: 'red',
    violations: listNavDestroyViolations(
      textsOf({
        'fixture-roving.ts': 'const rows = createListNav(root, { targetOf: (row) => row });\n',
      }),
    ),
  },
  {
    name: 'рост: пустая линия',
    expected: 'red',
    violations: growthViolations([], [FIXTURE_ROVING]),
  },
  {
    name: 'рост: строка линии снята из перечня',
    expected: 'red',
    violations: growthViolations(['fixture-ghost.ts'], [FIXTURE_ROVING]),
  },
  {
    name: 'контрол строки: tabIndex = -1 снят',
    expected: 'red',
    violations: rowControlOutOfTabViolations(
      [FIXTURE_ROW_CONTROLS],
      textsOf({
        'fixture-admin.ts': "const removeBtn = button('Удалить', fn, 'link-btn');\n",
      }),
    ),
  },
  {
    name: 'контрол строки: кнопка без переменной',
    expected: 'red',
    violations: rowControlOutOfTabViolations(
      [FIXTURE_ROW_CONTROLS],
      textsOf({
        'fixture-admin.ts': "row.append(button('Удалить', fn, 'link-btn'));\n",
      }),
    ),
  },
  {
    name: 'контрол строки: имя переменной повторяется',
    expected: 'red',
    violations: rowControlOutOfTabViolations(
      [FIXTURE_ROW_CONTROLS],
      textsOf({
        'fixture-admin.ts':
          "const removeBtn = button('Удалить', fn, 'link-btn');\nremoveBtn.tabIndex = -1;\n" +
          "const removeBtn2 = button('Удалить', fn2, 'link-btn');\nremoveBtn2.tabIndex = -1;\n" +
          "function again() { const removeBtn = button('Ещё', fn3, 'link-btn'); removeBtn.tabIndex = -1; }\n",
      }),
    ),
  },
  {
    name: 'контрол строки: пустой фактический набор',
    expected: 'red',
    violations: rowControlOutOfTabViolations([FIXTURE_ROW_CONTROLS], new Map()),
  },
  {
    name: 'контрол строки: пустая линия контейнеров',
    expected: 'red',
    violations: rowControlOutOfTabViolations(
      [],
      textsOf({ 'fixture-admin.ts': "const removeBtn = button('Удалить', fn, 'link-btn');\n" }),
    ),
  },
  {
    name: 'линия: пустая линия',
    expected: 'red',
    violations: caseLineViolations('FIXTURE_LINE', [], [{ name: 'fixture-a' }]),
  },
  {
    name: 'линия: расхождение линии и кейсов',
    expected: 'red',
    violations: caseLineViolations('FIXTURE_LINE', ['fixture-a'], [{ name: 'fixture-b' }]),
  },
  // Пустота и каждая сторона сверки различимы только отдельным кейсом: в паре с
  // непустой таблицей обе стороны отчитываются одновременно и маскируют друг
  // друга, а пустую линию с кейсами закрывает сторона «кейса нет в линии».
  {
    name: 'линия: пустая линия без кейсов',
    expected: 'red',
    violations: caseLineViolations('FIXTURE_LINE', [], []),
  },
  {
    name: 'линия: строка линии без кейса',
    expected: 'red',
    violations: caseLineViolations('FIXTURE_LINE', ['fixture-a', 'fixture-b'], [
      { name: 'fixture-a' },
    ]),
  },
  {
    name: 'линия: кейс без строки линии',
    expected: 'red',
    violations: caseLineViolations('FIXTURE_LINE', ['fixture-a'], [
      { name: 'fixture-a' },
      { name: 'fixture-b' },
    ]),
  },
  {
    name: 'механика: маркер на месте',
    expected: 'clean',
    violations: mechanismViolations(
      [FIXTURE_ROVING],
      textsOf({ 'fixture-roving.ts': 'targetOf: (row) => row;' }),
    ),
  },
  {
    name: 'стоп: литеральных стопов нет',
    expected: 'clean',
    violations: stopLineViolations(
      [FIXTURE_ROVING],
      textsOf({ 'fixture-roving.ts': 'targetOf: (row) => row;' }),
    ),
  },
  {
    name: 'стоп: разрешённый стоп механизма на месте',
    expected: 'clean',
    violations: stopLineViolations(
      [FIXTURE_DECLARED],
      textsOf({ 'fixture-declared.ts': 'targetOf: (row) => row;\nrow.tabIndex = 0;' }),
    ),
  },
  {
    name: 'стоп: ручка-разделитель не нарушает',
    expected: 'clean',
    violations: stopLineViolations(
      [FIXTURE_RESIZER],
      textsOf({
        'fixture-resizer.ts':
          "targetOf: (row) => row;\nif (!splitter.hasAttribute('tabindex')) splitter.setAttribute('tabindex', '0');",
      }),
    ),
  },
  {
    name: 'вне линии: все roving-строки в линии',
    expected: 'clean',
    violations: unregisteredRovingViolations(
      [FIXTURE_ROVING],
      textsOf({ 'fixture-roving.ts': 'targetOf: (row) => row;' }),
    ),
  },
  {
    name: 'рост: линия включена полностью',
    expected: 'clean',
    violations: growthViolations(['fixture-roving.ts'], [FIXTURE_ROVING]),
  },
  {
    name: 'контрол строки: выведен из Tab',
    expected: 'clean',
    violations: rowControlOutOfTabViolations(
      [FIXTURE_ROW_CONTROLS],
      textsOf({
        'fixture-admin.ts':
          "createTable<Row>({});\nconst removeBtn = button('Удалить', fn, 'link-btn');\nremoveBtn.tabIndex = -1;\n",
      }),
    ),
  },
  {
    name: 'контрол строки: обычная кнопка не считается',
    expected: 'clean',
    violations: rowControlOutOfTabViolations(
      [FIXTURE_ROW_CONTROLS],
      textsOf({ 'fixture-admin.ts': "const plain = button('ОК', fn);\n" }),
    ),
  },
  {
    name: 'линия: согласована с кейсами',
    expected: 'clean',
    violations: caseLineViolations('FIXTURE_LINE', ['fixture-a'], [{ name: 'fixture-a' }]),
  },
  {
    name: 'destroy: roving-список снимает навигацию',
    expected: 'clean',
    violations: listNavDestroyViolations(
      textsOf({
        'fixture-roving.ts':
          'const rows = createListNav(root, { targetOf: (row) => row });\nrows?.destroy();\n',
      }),
    ),
  },
  {
    name: 'destroy: не-roving-список без destroy — не нарушение',
    expected: 'clean',
    violations: listNavDestroyViolations(
      textsOf({
        'fixture-plain.ts': 'const plain = createListNav(root, { entries: () => [] });\n',
      }),
    ),
  },
];

/** Снимок кейсов самопроверки: перечень только растёт (удаление строки краснит). */
const SELF_CHECK_BASELINE = [
  'механика: маркер roving снят',
  'механика: файл линии не найден',
  'механика: пустая линия контейнеров',
  'механика: пустой фактический набор',
  'стоп: литеральный стоп вне объявленной механики',
  'стоп: объявленный стоп механизма снят',
  'стоп: стоп мимо разрешённых строк',
  'стоп: пустой фактический набор',
  'вне линии: roving-строка без строки линии',
  'вне линии: пустой фактический набор',
  'destroy: roving-список без снятия навигации',
  'рост: пустая линия',
  'рост: строка линии снята из перечня',
  'контрол строки: tabIndex = -1 снят',
  'контрол строки: кнопка без переменной',
  'контрол строки: имя переменной повторяется',
  'контрол строки: пустой фактический набор',
  'контрол строки: пустая линия контейнеров',
  'линия: пустая линия',
  'линия: расхождение линии и кейсов',
  'линия: пустая линия без кейсов',
  'линия: строка линии без кейса',
  'линия: кейс без строки линии',
  'механика: маркер на месте',
  'стоп: литеральных стопов нет',
  'стоп: разрешённый стоп механизма на месте',
  'стоп: ручка-разделитель не нарушает',
  'вне линии: все roving-строки в линии',
  'рост: линия включена полностью',
  'контрол строки: выведен из Tab',
  'контрол строки: обычная кнопка не считается',
  'линия: согласована с кейсами',
  'destroy: roving-список снимает навигацию',
  'destroy: не-roving-список без destroy — не нарушение',
];

describe('одна остановка Tab на контейнерах: механика и литеральные стопы (6136196f)', () => {
  it('механика одного стопа на месте, литеральных стопов сверх объявленных нет', () => {
    const texts = rendererTexts();
    const found = [
      ...mechanismViolations(TAB_STOP_SURFACES, texts),
      ...stopLineViolations(TAB_STOP_SURFACES, texts),
    ];
    assert.deepEqual(
      found,
      [],
      `реестр контейнеров и код разошлись (стандарт 6136196f, задача 9ccc567b):\n${found.join('\n')}`,
    );
  });

  it('roving-строка вне реестра контейнеров не появляется', () => {
    const found = unregisteredRovingViolations(TAB_STOP_SURFACES, rendererTexts());
    assert.deepEqual(
      found,
      [],
      'Каждый файл с roving-строкой (`targetOf:`) входит в реестр контейнеров одной остановки;\n' +
        'новая поверхность добавляется строкой TAB_STOP_SURFACES вместе с тестом по месту:\n' +
        found.join('\n'),
    );
  });

  it('реестр контейнеров только растёт (9ccc567b)', () => {
    const found = growthViolations(TAB_STOP_BASELINE, TAB_STOP_SURFACES);
    assert.deepEqual(found, [], `базовая линия реестра контейнеров нарушена:\n${found.join('\n')}`);
  });

  it('навигация roving-списков снимается вызовом destroy (замечание круга 2)', () => {
    const texts = rendererTexts();
    const calls = [...texts.entries()]
      .flatMap(([file, text]) =>
        rovingListNavCalls(text).map((call) => `${file}:${call.variable}`),
      )
      .sort();
    assert.ok(
      ROVING_LIST_NAV_BASELINE.length > 0,
      'линия ROVING_LIST_NAV_BASELINE пуста — перепись roving-вызовов не сокращается до нуля',
    );
    assert.deepEqual(
      calls,
      [...ROVING_LIST_NAV_BASELINE].sort(),
      'перепись roving-вызовов разошлась со сканером: новый roving-список ' +
        'добавляется вместе с destroy и строкой линии (сканер не должен молчать)',
    );
    const found = listNavDestroyViolations(texts);
    assert.deepEqual(
      found,
      [],
      'roving-список живёт до закрытия/пересборки представления: без `destroy()` ' +
        'остаются документный клик-слушатель и контекст клавиатуры ' +
        `(замечание верификатора круга 2):\n${found.join('\n')}`,
    );
  });

  it('контролы строк таблиц выведены из Tab (круг 3А, ревизия 3)', () => {
    const texts = rendererTexts();
    // Перепись сканера — только по файлам-контейнерам с правилом контролов
    // строк: `link-btn` в остальных файлах строкой таблицы не является.
    const registered = TAB_STOP_SURFACES.filter(
      (surface) => surface.rowControlsOutOfTab === true,
    );
    const calls = registered
      .flatMap((surface) =>
        rowControlCreations(texts.get(surface.file) ?? '').map(
          (creation) => `${surface.file}:${creation.variable}`,
        ),
      )
      .sort();
    assert.ok(
      ROW_CONTROL_BASELINE.length > 0,
      'линия ROW_CONTROL_BASELINE пуста — перепись контролов строк не сокращается до нуля',
    );
    assert.deepEqual(
      calls,
      [...ROW_CONTROL_BASELINE].sort(),
      'перепись контролов строк разошлась со сканером: новый контрол строки ' +
        'добавляется вместе с `tabIndex = -1` и строкой линии (сканер не должен молчать)',
    );
    const found = rowControlOutOfTabViolations(TAB_STOP_SURFACES, texts);
    assert.deepEqual(
      found,
      [],
      'внутренний контрол строки таблицы остался в Tab-обходе ' +
        `(требование 6136196f, ревизия 3):\n${found.join('\n')}`,
    );
  });

  it('самопроверка: фикстурные кейсы краснят и остаются чистыми (9ccc567b)', () => {
    const failures: string[] = [];
    for (const testCase of SELF_CHECK_CASES) {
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
    assert.deepEqual(
      failures,
      [],
      `самопроверка сторожа разошлась с его логикой:\n${failures.join('\n')}`,
    );
  });

  it('реестр кейсов самопроверки только растёт (9ccc567b)', () => {
    const found = caseLineViolations('SELF_CHECK_BASELINE', SELF_CHECK_BASELINE, SELF_CHECK_CASES);
    assert.deepEqual(found, [], `линия кейсов самопроверки нарушена:\n${found.join('\n')}`);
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
const SELF_SOURCE_SKELETON_HASH = 'd8fc4a085c28d21a';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'механика одного стопа на месте, литеральных стопов сверх объявленных нет', hash: '3a78e8f67c48e223' },
  { name: 'roving-строка вне реестра контейнеров не появляется', hash: 'a1fa4403d0a5e225' },
  { name: 'реестр контейнеров только растёт (9ccc567b)', hash: 'a82e139f53a5bbbf' },
  { name: 'навигация roving-списков снимается вызовом destroy (замечание круга 2)', hash: '9c8aee4b4b2adfe5' },
  { name: 'контролы строк таблиц выведены из Tab (круг 3А, ревизия 3)', hash: '7ba41933084a6997' },
  { name: 'самопроверка: фикстурные кейсы краснят и остаются чистыми (9ccc567b)', hash: '07ed4fe3791145b1' },
  { name: 'реестр кейсов самопроверки только растёт (9ccc567b)', hash: 'a09c49ebb855d85b' },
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
