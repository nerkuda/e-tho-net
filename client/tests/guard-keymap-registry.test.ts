/**
 * Сторож реестра действий (требование f806ea75 «привязки только из реестра»,
 * задача 1a12f11f, версия 0.17.1; требования 9fbc6041 — i18n названий,
 * fcdb8447 — жесты вне занятости).
 *
 * Правило: клавиатурная команда клиента — запись реестра `lib/action-registry.ts`:
 * id, класс, сочетания, тип события и фаза. Сторож держит четыре инварианта:
 *
 * 1. **Записи всех групп регистрируются вместе** — набор `*_ACTION_DEFS`
 *    реестра и глобальные записи `app.ts` проходят модель без нарушений:
 *    сочетания канонические (`normalizeChord`), id в форме «пространство.имя»,
 *    класс — только у глобального действия, `defaultChords` не пуст. Объявления
 *    групп и их регистрация ищутся по AST: закомментированный
 *    `// defineActions(...)` регистрацией не считается.
 * 2. **id объявлен ровно в одной группе.** Повторная регистрация ТОЙ ЖЕ записи
 *    в реестре — законный no-op, поэтому копипаст записи в соседнюю группу
 *    моделью не ловится: он молча «переиспользует» id и размывает владельца.
 * 3. **Названия действий и контекстов есть во всех локалях** (`ru`, `en`,
 *    `zh`): `titleKey`/`scopeTitleKey` — ключи словаря, палитра и редактор
 *    сочетаний показывают команду по ним; ключа нет — команда безымянна.
 * 4. **Сочетание мимо реестра — только из белого списка.** Пока модуль не
 *    переведён на записи реестра (волна fd3d84f4), он живёт в списке с
 *    фактическим числом inline-литералов `chord: '<строка>'` и фактическими
 *    порождениями вычисляемых сочетаний (`{ chord }` из генератора,
 *    `chord: <не строка>`). Список обязан СОКРАЩАТЬСЯ, а новое сочетание в
 *    неперечисленном модуле — красный тест: вычисляемое значение не выпадает из
 *    периметра списка молча.
 *
 * Детекторы проверяются на синтетических данных (пробы ниже): сторож обязан
 * уметь краснеть, а не только быть зелёным на текущем коде.
 *
 * Сторож входит в обычный прогон `npm -w @etn/client test`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import ts from 'typescript';

import {
  COMMENT_ACTION_DEFS,
  COMMENT_CLIPBOARD_ACTION_DEFS,
  DIALOG_ACTION_DEFS,
  FIELD_ACTION_DEFS,
  HOVER_PREVIEW_ACTION_DEFS,
  IMAGE_ZOOM_ACTION_DEFS,
  MENU_ACTION_DEFS,
  PUBLICATION_DOCUMENT_ACTION_DEFS,
  STRIP_ACTION_DEFS,
  SUGGEST_ACTION_DEFS,
  GLOBAL_ACTION_SCOPE,
  actionRegistryInternals,
  allActions,
  chordConflicts,
  defineActions,
  type ActionDef,
} from '../src/renderer/lib/action-registry.js';
import { normalizeChord } from '../src/renderer/lib/keymap.js';
import { en } from '../src/renderer/lib/locales/en.js';
import { ru } from '../src/renderer/lib/locales/ru.js';
import { zh } from '../src/renderer/lib/locales/zh.js';
import { appInternals } from '../src/renderer/app.js';
import { PANEL_COMMAND_DEFS } from '../src/renderer/lib/panel-commands.js';

const CLIENT_ROOT = path.resolve(import.meta.dirname, '..');
const RENDERER_ROOT = path.join(CLIENT_ROOT, 'src', 'renderer');
const ACTION_REGISTRY_REL = 'lib/action-registry.ts';

/** Имя набора записей реестра: `COMMENT_ACTION_DEFS` и подобные. */
const ACTION_GROUP_NAME_RE = /^[A-Z][A-Z0-9_]*_ACTION_DEFS$/;

/** Разбор исходника renderer: детекторы работают по дереву, а не по тексту. */
function parseSource(source: string, fileName: string): ts.SourceFile {
  return ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

/**
 * Объявления групп записей в модуле реестра: `export const X_ACTION_DEFS`.
 * По AST: закомментированное объявление настоящим не считается (регулярка по
 * сырому тексту видела и его, замечание верификации к сдаче 045d7795).
 */
function declaredActionGroups(source: string, fileName: string): string[] {
  const sf = parseSource(source, fileName);
  const names: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      ACTION_GROUP_NAME_RE.test(node.name.text)
    ) {
      const statement = node.parent.parent;
      const exported =
        ts.canHaveModifiers(statement) &&
        (ts.getModifiers(statement) ?? []).some(
          (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
        );
      if (exported) names.push(node.name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return names;
}

/**
 * Группы, реально передаваемые в `defineActions(...)`: набор регистрируется
 * продакшн-кодом (`register*Actions()` модуля реестра или место использования).
 * По AST: закомментированный вызов регистрацией не считается — проба
 * `// defineActions(COMMENT_ACTION_DEFS);` держала сторож зелёным (замечание
 * верификации к сдаче 045d7795).
 */
function registeredActionGroups(source: string, fileName: string): string[] {
  const sf = parseSource(source, fileName);
  const names: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'defineActions'
    ) {
      const first = node.arguments[0];
      if (first !== undefined && ts.isIdentifier(first) && ACTION_GROUP_NAME_RE.test(first.text)) {
        names.push(first.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return names;
}

/** Группы записей реестра: имя набора — для сообщений сторожа. */
const ACTION_GROUPS: ReadonlyArray<readonly [string, readonly ActionDef[]]> = [
  ['COMMENT_ACTION_DEFS', COMMENT_ACTION_DEFS],
  ['COMMENT_CLIPBOARD_ACTION_DEFS', COMMENT_CLIPBOARD_ACTION_DEFS],
  ['FIELD_ACTION_DEFS', FIELD_ACTION_DEFS],
  ['DIALOG_ACTION_DEFS', DIALOG_ACTION_DEFS],
  ['MENU_ACTION_DEFS', MENU_ACTION_DEFS],
  ['STRIP_ACTION_DEFS', STRIP_ACTION_DEFS],
  ['SUGGEST_ACTION_DEFS', SUGGEST_ACTION_DEFS],
  ['IMAGE_ZOOM_ACTION_DEFS', IMAGE_ZOOM_ACTION_DEFS],
  ['HOVER_PREVIEW_ACTION_DEFS', HOVER_PREVIEW_ACTION_DEFS],
  ['PUBLICATION_DOCUMENT_ACTION_DEFS', PUBLICATION_DOCUMENT_ACTION_DEFS],
];

/** Каталоги локалей, в которых обязан быть каждый ключ названия. */
const LOCALES: ReadonlyArray<readonly [string, Record<string, string>]> = [
  ['ru', ru as Record<string, string>],
  ['en', en as Record<string, string>],
  ['zh', zh as Record<string, string>],
];

/* ------------------------------------------------------------------ *
 * Детекторы (проверяются пробами ниже).
 * ------------------------------------------------------------------ */

/** Ключи названий, которых нет в какой-то локали; пустая строка — тоже промах. */
function missingLocaleKeys(
  actions: readonly Pick<ActionDef, 'id' | 'titleKey' | 'scopeTitleKey'>[],
  locales: ReadonlyArray<readonly [string, Record<string, string>]>,
): string[] {
  const problems: string[] = [];
  for (const action of actions) {
    for (const field of ['titleKey', 'scopeTitleKey'] as const) {
      const key = action[field];
      for (const [code, catalog] of locales) {
        const text = catalog[key];
        if (typeof text !== 'string' || text.trim() === '') {
          problems.push(`${action.id}: ${field} "${key}" отсутствует в ${code}`);
        }
      }
    }
  }
  return problems;
}

/** Плоский текст выражения: пробельные различия в записях списка не важны. */
function normalizedExpressionText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Генератор, размноживший сочетание: вызов, по результату которого идёт
 * `map`/`flatMap` (образец — `modifierChordVariants('Enter').map((chord) => ...)`
 * в поле года `lib/month-calendar.ts`). `null` — сочетание пришло не от
 * узнаваемого генератора, и тогда в списке называется само выражение.
 */
function supplyingGenerator(prop: ts.ObjectLiteralElementLike, sf: ts.SourceFile): string | null {
  let node: ts.Node | undefined = prop.parent;
  for (; node !== undefined; node = node.parent) {
    if (!ts.isCallExpression(node)) continue;
    const callee = node.expression;
    if (!ts.isPropertyAccessExpression(callee)) continue;
    if (callee.name.text !== 'map' && callee.name.text !== 'flatMap') continue;
    const generator = callee.expression;
    if (ts.isCallExpression(generator)) return normalizedExpressionText(generator.getText(sf));
  }
  return null;
}

/**
 * Чем порождено вычисляемое сочетание. `{ chord }` из генератора называется
 * генератором: подмена генератора краснит сторож, даже если число сайтов не
 * изменилось. Иначе называется само выражение (`PROBE_CHORD`) — правка списка
 * тогда осознанная, а не «подкрути счётчик».
 */
function computedChordOrigin(prop: ts.ObjectLiteralElementLike, sf: ts.SourceFile): string {
  if (ts.isShorthandPropertyAssignment(prop)) {
    // `{ chord }`: значение — одноимённая переменная; её порождение и называем.
    return supplyingGenerator(prop, sf) ?? prop.name.text;
  }
  if (!ts.isPropertyAssignment(prop)) return normalizedExpressionText(prop.getText(sf));
  const value = prop.initializer;
  if (ts.isIdentifier(value) && value.text === 'chord') {
    return supplyingGenerator(prop, sf) ?? value.text;
  }
  return normalizedExpressionText(value.getText(sf));
}

/** Имя свойства объектного литерала (`chord`, `'chord'`, `chord,`); прочее — `null`. */
function objectPropertyName(node: ts.ObjectLiteralElementLike): string | null {
  if (ts.isShorthandPropertyAssignment(node)) return node.name.text;
  if (!ts.isPropertyAssignment(node)) return null;
  const name = node.name;
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;
  return null;
}

/** Сочетания, объявленные привязками модуля. */
interface ChordSites {
  /** `chord: '<строка>'` — inline-литералы. */
  literal: number;
  /** Вычисляемые `chord` (`{ chord }`, `chord: <не строка>`) — по сайту на запись. */
  computed: number;
  /** Чем порождены вычисляемые сочетания — без повторов, по возрастанию. */
  computedOrigins: string[];
}

/**
 * Считает сочетания привязок (AST: комментарии не в счёт). Признак привязки —
 * объектный литерал с полем `chord` и полем `command` (форма `KeyBindingDef`,
 * `lib/keymap.ts`) либо со спредом: команда могла прийти из общей части.
 * Объявления типов и объекты занятости области (`{ chord, actions }` фабрики
 * `chordConflicts`) сочетаниями привязок не являются.
 */
function chordSites(source: string, fileName: string): ChordSites {
  const sf = parseSource(source, fileName);
  let literal = 0;
  const origins: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isObjectLiteralExpression(node)) {
      const names = new Set(node.properties.map(objectPropertyName));
      const bindingShape =
        names.has('chord') &&
        (names.has('command') || node.properties.some((prop) => ts.isSpreadAssignment(prop)));
      if (bindingShape) {
        for (const prop of node.properties) {
          if (objectPropertyName(prop) !== 'chord') continue;
          if (ts.isPropertyAssignment(prop) && ts.isStringLiteralLike(prop.initializer)) {
            literal += 1;
            continue;
          }
          origins.push(computedChordOrigin(prop, sf));
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { literal, computed: origins.length, computedOrigins: [...new Set(origins)].sort() };
}

/**
 * Место сочетаний переходного периода: файл (posix от `renderer/`), фактические
 * числа, обоснования.
 */
interface LegacyChordSite {
  file: string;
  /** Число `chord: '<строка>'`. */
  literal: number;
  /** Число вычисляемых `chord`; 0 — вычисляемых в файле нет. */
  computed: number;
  /** Уникальные порождения вычисляемых `chord` (обязательны при `computed > 0`). */
  computedOrigins: readonly string[];
  /** Почему модуль ещё не на записях реестра. */
  reason: string;
  /** Почему вычисляемое сочетание здесь допустимо (`computed > 0`); иначе поля нет. */
  computedReason?: string;
}

/**
 * Белый список сочетаний мимо реестра переходного периода (требование f806ea75).
 * Каждая запись — модуль, ещё не переведённый на записи реестра: сочетание живёт
 * в контексте диспетчера мимо реестра и не видно палитре/настройке. Числа —
 * фактические, поэтому новое сочетание в уже перечисленном модуле тоже краснит
 * сторож, а вычисляемое значение без явной записи здесь не остаётся. Запись
 * убирается, когда сочетаний в файле не осталось.
 */
const LEGACY_CHORD_SITES: readonly LegacyChordSite[] = [
  {
    file: 'canvas/add-dialog.ts',
    literal: 4,
    computed: 2,
    computedOrigins: ["modifierChordVariants('Enter')"],
    reason:
      'Диалог добавления на холсте: клавиатура поля и списка кандидатов — волна перевода fd3d84f4.',
    computedReason:
      'Enter и его модификаторные варианты (modifierChordVariants) применяют выбранного кандидата — волна перевода fd3d84f4.',
  },
  {
    file: 'canvas/drag-cloud.ts',
    literal: 1,
    computed: 0,
    computedOrigins: [],
    reason: 'Escape перетаскивания облачка на холсте — волна перевода fd3d84f4.',
  },
  {
    file: 'canvas/kbd-nav.ts',
    literal: 13,
    computed: 1,
    computedOrigins: ["modifierChordVariants('Enter')"],
    reason: 'Навигация по холсту (§15.1): жесты экрана ещё не оформлены записями реестра.',
    computedReason:
      'Enter с модификаторами открывает узел или ставит фокус курсора — волна перевода fd3d84f4.',
  },
  {
    file: 'editor/attachment-picker.ts',
    literal: 1,
    computed: 1,
    computedOrigins: ["modifierChordVariants('Enter')"],
    reason: 'Escape списка вложений редактора — волна перевода fd3d84f4.',
    computedReason:
      'Enter с модификаторами завершает переименование вложения — волна перевода fd3d84f4.',
  },
  {
    file: 'editor/attachments.ts',
    literal: 1,
    computed: 1,
    computedOrigins: ["modifierChordVariants('Enter')"],
    reason: 'Escape панели вложений — волна перевода fd3d84f4.',
    computedReason:
      'Enter с модификаторами завершает переименование вложения — волна перевода fd3d84f4.',
  },
  {
    file: 'editor/chrono-tab.ts',
    literal: 1,
    computed: 1,
    computedOrigins: ["modifierChordVariants('Enter')"],
    reason: 'Escape строки хроники — волна перевода fd3d84f4.',
    computedReason:
      'Enter с модификаторами завершает правку заголовка записи — волна перевода fd3d84f4.',
  },
  {
    file: 'editor/comment-search.ts',
    literal: 7,
    computed: 0,
    computedOrigins: [],
    reason: 'Панель поиска комментария: жесты Ctrl+F/Ctrl+H/F3 — волна перевода fd3d84f4.',
  },
  {
    file: 'lib/entity-picker.ts',
    literal: 2,
    computed: 1,
    computedOrigins: ["modifierChordVariants('Enter', ['Ctrl', 'Alt', 'Meta'])"],
    reason: 'Shift+F10/ContextMenu на чипе выбора сущности — волна перевода fd3d84f4.',
    computedReason:
      'Enter с Ctrl/Alt/Meta подтверждает выбор сущности на чипе — волна перевода fd3d84f4.',
  },
  {
    file: 'lib/filter-form.ts',
    literal: 0,
    computed: 1,
    computedOrigins: ["modifierChordVariants('Enter')"],
    reason: 'Строка отбора: Enter с модификаторами подтверждает ввод — волна перевода fd3d84f4.',
    computedReason: 'Enter с модификаторами подтверждает строку отбора — волна перевода fd3d84f4.',
  },
  {
    file: 'lib/filter-tree.ts',
    literal: 4,
    computed: 0,
    computedOrigins: [],
    reason: 'Alt+стрелки списка редактора отбора — element-scoped контракт виджета.',
  },
  {
    file: 'lib/month-calendar.ts',
    literal: 1,
    computed: 1,
    computedOrigins: ["modifierChordVariants('Enter')"],
    reason: 'Escape правки года календаря — волна перевода fd3d84f4.',
    computedReason:
      'Поле года применяло любой Enter независимо от модификаторов — привязка заведена на каждое подмножество; волна перевода fd3d84f4.',
  },
  {
    file: 'lib/record-search.ts',
    literal: 6,
    computed: 1,
    computedOrigins: ["modifierChordVariants('Enter')"],
    reason: 'Поле живого поиска записи (стрелки/Ctrl+стрелки/Escape) — волна перевода fd3d84f4.',
    computedReason: 'Enter с модификаторами выбирает найденную запись — волна перевода fd3d84f4.',
  },
  {
    file: 'lib/ui/drag-list.ts',
    literal: 3,
    computed: 0,
    computedOrigins: [],
    reason: 'Фасад списка с перетаскиванием: Alt+стрелки и Escape — волна перевода fd3d84f4.',
  },
  {
    file: 'lib/ui/drag-tree.ts',
    literal: 1,
    computed: 0,
    computedOrigins: [],
    reason: 'Escape перетаскивания дерева — волна перевода fd3d84f4.',
  },
  {
    file: 'lib/ui/list.ts',
    literal: 17,
    computed: 1,
    computedOrigins: ["modifierChordVariants('Enter', ['Ctrl', 'Shift', 'Meta'])"],
    reason: 'Фасад списка: навигация и действия строк — волна перевода fd3d84f4.',
    computedReason: 'Enter с Ctrl/Shift/Meta активирует строку списка — волна перевода fd3d84f4.',
  },
  {
    file: 'lib/ui/search-nav.ts',
    literal: 9,
    computed: 0,
    computedOrigins: [],
    reason: 'Навигация по результатам живого поиска списка — волна перевода fd3d84f4.',
  },
  {
    file: 'lib/ui/splitter.ts',
    literal: 7,
    computed: 1,
    computedOrigins: ["modifierChordVariants('Enter')"],
    reason: 'Фасад разделителя: стрелки/Home/End/Escape — волна перевода fd3d84f4.',
    computedReason:
      'Enter с модификаторами завершает перетаскивание разделителя — волна перевода fd3d84f4.',
  },
  {
    file: 'lib/ui/table.ts',
    literal: 12,
    computed: 1,
    computedOrigins: ["modifierChordVariants('Enter', ['Shift', 'Alt'])"],
    reason: 'Фасад таблицы: клавиатурная навигация по ячейкам — волна перевода fd3d84f4.',
    computedReason: 'Enter с Shift/Alt активирует ячейку таблицы — волна перевода fd3d84f4.',
  },
  {
    file: 'lib/ui/tabs.ts',
    literal: 4,
    computed: 0,
    computedOrigins: [],
    reason: 'Фасад вкладок: стрелки/Tab — волна перевода fd3d84f4.',
  },
  {
    file: 'lib/ui/tree.ts',
    literal: 13,
    computed: 1,
    computedOrigins: ["modifierChordVariants('Enter')"],
    reason: 'Фасад дерева: раскрытие, стрелки, Home/End — волна перевода fd3d84f4.',
    computedReason: 'Enter с модификаторами активирует узел дерева — волна перевода fd3d84f4.',
  },
  {
    file: 'screens/chronicle/filter-panel.ts',
    literal: 1,
    computed: 0,
    computedOrigins: [],
    reason: 'Ctrl+Enter панели отбора Дневника — волна перевода fd3d84f4.',
  },
  {
    file: 'screens/chronicle/record-title.ts',
    literal: 1,
    computed: 1,
    computedOrigins: ["modifierChordVariants('Enter')"],
    reason: 'Escape правки заголовка записи — волна перевода fd3d84f4.',
    computedReason:
      'Enter с модификаторами завершает правку заголовка записи — волна перевода fd3d84f4.',
  },
  {
    file: 'screens/layers.ts',
    literal: 1,
    computed: 1,
    computedOrigins: ["modifierChordVariants('Enter')"],
    reason: 'Space на строке сравнения слоёв — волна перевода fd3d84f4.',
    computedReason: 'Enter с модификаторами открывает сравнение слоёв — волна перевода fd3d84f4.',
  },
  {
    file: 'screens/publications/publications.ts',
    literal: 1,
    computed: 1,
    computedOrigins: ["modifierChordVariants('Enter')"],
    reason: 'Escape отмены переименования полки публикаций — волна перевода fd3d84f4.',
    computedReason:
      'Enter с модификаторами завершает переименование полки — волна перевода fd3d84f4.',
  },
  {
    file: 'screens/structures/kbd-nav.ts',
    literal: 13,
    computed: 1,
    computedOrigins: ["modifierChordVariants('Enter')"],
    reason: 'Навигация по дереву структур: жесты экрана ещё не оформлены записями реестра.',
    computedReason:
      'Enter с модификаторами открывает узел дерева структур — волна перевода fd3d84f4.',
  },
  {
    file: 'screens/thought-type/views-tab.ts',
    literal: 2,
    computed: 1,
    computedOrigins: ["modifierChordVariants('Enter')"],
    reason: 'Стрелки списка представлений типа мысли — волна перевода fd3d84f4.',
    computedReason:
      'Enter с модификаторами применяет представление типа мысли — волна перевода fd3d84f4.',
  },
  {
    file: 'search/search.ts',
    literal: 8,
    computed: 1,
    computedOrigins: ["modifierChordVariants('Enter')"],
    reason:
      'Строка глобального поиска: стрелки/Ctrl+стрелки/Escape/Shift+F10 — волна перевода fd3d84f4.',
    computedReason: 'Enter с модификаторами открывает найденную мысль — волна перевода fd3d84f4.',
  },
];

/** Рекурсивно собирает `.ts`-файлы под каталогом (posix-пути от `renderer/`). */
function collectTsFiles(dir: string, base = ''): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = base === '' ? entry.name : `${base}/${entry.name}`;
    if (entry.isDirectory()) out.push(...collectTsFiles(path.join(dir, entry.name), rel));
    else if (entry.isFile() && entry.name.endsWith('.ts')) out.push(rel);
  }
  return out;
}

const SOURCES = new Map(
  collectTsFiles(RENDERER_ROOT).map((rel) => [
    rel,
    fs.readFileSync(path.join(RENDERER_ROOT, rel), 'utf8'),
  ]),
);

/* ------------------------------------------------------------------ *
 * 1. Модель записей.
 * ------------------------------------------------------------------ */

describe('guard: записи реестра действий', () => {
  /** Регистрирует все группы вместе: модель обязана принять набор целиком. */
  function registerAll(): void {
    actionRegistryInternals.reset();
    for (const [, defs] of ACTION_GROUPS) defineActions(defs);
    // Команды экранных панелей объявлены вне модуля реестра (предикаты
    // доступности читают состояние рабочего стола), но проходят ту же модель.
    defineActions(PANEL_COMMAND_DEFS);
    appInternals.registerGlobalActions();
  }

  it('каждая объявленная группа записей зарегистрирована продакшн-кодом', () => {
    // Модель проверяет набор, который ей передали; объявленный и НЕ переданный
    // набор она не видит. Сторож сверяет экспорты модуля реестра с вызовами
    // `defineActions(...)` во всём renderer (часть групп регистрируется на
    // месте использования), поэтому новая группа без регистрации краснит его.
    // Оба набора читаются по AST: закомментированный вызов регистрацией не
    // считается (замечание верификации к сдаче 045d7795).
    const source = SOURCES.get(ACTION_REGISTRY_REL);
    assert.ok(source !== undefined, `есть ${ACTION_REGISTRY_REL}`);
    const declared = declaredActionGroups(source, ACTION_REGISTRY_REL);
    assert.ok(declared.length > 0, 'в модуле реестра есть объявления групп записей');
    const registered = new Set<string>();
    for (const [rel, text] of SOURCES) {
      for (const name of registeredActionGroups(text, rel)) registered.add(name);
    }
    const unregistered = declared.filter((name) => !registered.has(name));
    assert.deepEqual(
      unregistered,
      [],
      `группы записей без defineActions: ${unregistered.join(', ')}`,
    );
    assert.deepEqual(
      declared,
      ACTION_GROUPS.map(([name]) => name),
      'список групп сторожа совпадает с объявлениями модуля (новая группа — в сторож)',
    );
  });

  it('все группы записей проходят модель реестра и дают уникальные id', () => {
    assert.doesNotThrow(registerAll, 'наборы записей обязаны регистрироваться вместе');
    const actions = allActions();
    assert.ok(actions.length > 0, 'реестр не пуст');
    const ids = actions.map((action) => action.id);
    assert.deepEqual(
      ids.length,
      new Set(ids).size,
      `дубли id в реестре: ${ids.filter((id, index) => ids.indexOf(id) !== index).join(', ')}`,
    );
  });

  it('каждое сочетание каноническое, жестовое — только из модификаторов', () => {
    registerAll();
    const problems: string[] = [];
    for (const action of allActions()) {
      for (const chord of action.defaultChords) {
        const canonical = normalizeChord(chord);
        if (action.gesture) {
          if (canonical !== null) {
            problems.push(`${action.id}: жест "${chord}" содержит клавишу`);
          }
        } else if (canonical !== chord) {
          problems.push(
            `${action.id}: сочетание "${chord}" не канонично (ждали "${canonical ?? '—'}")`,
          );
        }
      }
    }
    assert.deepEqual(
      problems,
      [],
      'Неканоническое сочетание молча не совпадает с нажатием:\n' + problems.join('\n'),
    );
  });

  it('класс — только у глобального действия, id — в форме «пространство.имя»', () => {
    registerAll();
    const problems: string[] = [];
    for (const action of allActions()) {
      const isGlobal = action.scope === GLOBAL_ACTION_SCOPE;
      if (isGlobal && action.class === undefined) {
        problems.push(`${action.id}: у глобального действия нет класса navigation/text`);
      }
      if (!isGlobal && action.class !== undefined) {
        problems.push(`${action.id}: класс "${action.class}" у локального действия`);
      }
      if (!/^[a-z][A-Za-z0-9-]*\.[A-Za-z0-9.-]+$/.test(action.id)) {
        problems.push(`${action.id}: id вне формы «пространство.имя»`);
      }
    }
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  it('жестовые записи помечены и не занимают сочетания контекста', () => {
    registerAll();
    const actions = allActions();
    const gestures = actions.filter((action) => action.gesture);
    assert.ok(gestures.length > 0, 'в реестре есть жестовые записи (лупа/предпросмотр)');

    const problems: string[] = [];
    for (const action of gestures) {
      for (const conflict of chordConflicts(action.scope)) {
        if (conflict.actions.includes(action.id)) {
          problems.push(`${action.id}: жест участвует в занятости области "${action.scope}"`);
        }
      }
    }
    // Обратная сторона: модификатор-онли сочетание без признака gesture модель
    // реестра отвергает — здесь фиксируем, что таких записей нет.
    for (const action of actions) {
      if (action.gesture) continue;
      for (const chord of action.defaultChords) {
        if (normalizeChord(chord) === null) {
          problems.push(`${action.id}: модификатор-онли "${chord}" без признака gesture`);
        }
      }
    }
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  it('id записи объявлен ровно в одной группе', () => {
    const owners = new Map<string, string[]>();
    for (const [group, defs] of ACTION_GROUPS) {
      for (const def of defs) {
        const list = owners.get(def.id) ?? [];
        list.push(group);
        owners.set(def.id, list);
      }
    }
    const shared = [...owners.entries()]
      .filter(([, groups]) => groups.length > 1)
      .map(([id, groups]) => `${id}: ${groups.join(', ')}`);
    assert.deepEqual(
      shared,
      [],
      'Копипаст записи в соседнюю группу модель не ловит (регистрация идемпотентна):\n' +
        shared.join('\n'),
    );
  });

  it('детектор объявлений видит группы записей и не путает прочие константы', () => {
    const probe = [
      '// export const COPIED_ACTION_DEFS: readonly ActionDef[] = Object.freeze([]);',
      'export const COMMENT_ACTION_DEFS: readonly ActionDef[] = Object.freeze([]);',
      'const LOCAL_DEFS = [];',
      'export const GLOBAL_ACTIONS: readonly ActionDef[] = [];',
    ].join('\n');
    assert.deepEqual(declaredActionGroups(probe, 'probe.ts'), ['COMMENT_ACTION_DEFS']);
  });

  it('детектор регистрации читает вызовы по AST и не считает комментарий', () => {
    // Проба верификации к сдаче 045d7795: закомментированный вызов держал
    // сторож зелёным, хотя группа не регистрировалась.
    const probe = [
      'defineActions(COMMENT_ACTION_DEFS);',
      '// defineActions(FIELD_ACTION_DEFS);',
      '/* defineActions(DIALOG_ACTION_DEFS); */',
      'defineActions(menuActionDefs);',
      'registerActions(SUGGEST_ACTION_DEFS);',
    ].join('\n');
    assert.deepEqual(registeredActionGroups(probe, 'probe.ts'), ['COMMENT_ACTION_DEFS']);
  });
});

/* ------------------------------------------------------------------ *
 * 2. Локали.
 * ------------------------------------------------------------------ */

describe('guard: названия действий во всех локалях', () => {
  it('titleKey и scopeTitleKey каждой записи есть в ru, en, zh', () => {
    actionRegistryInternals.reset();
    for (const [, defs] of ACTION_GROUPS) defineActions(defs);
    defineActions(PANEL_COMMAND_DEFS);
    appInternals.registerGlobalActions();
    const problems = missingLocaleKeys(
      allActions().map((action) => ({
        id: action.id,
        titleKey: action.titleKey,
        scopeTitleKey: action.scopeTitleKey,
      })),
      LOCALES,
    );
    assert.deepEqual(
      problems,
      [],
      'Действие без перевода названия безымянно в палитре и настройке сочетаний:\n' +
        problems.join('\n'),
    );
  });

  it('детектор ключей видит отсутствующий и пустой перевод', () => {
    const probe = [
      { id: 'app.probe', titleKey: 'action.probe.title', scopeTitleKey: 'action.probe.scope' },
    ];
    const problems = missingLocaleKeys(probe, [
      ['ru', { 'action.probe.title': 'Проба' }],
      ['en', { 'action.probe.title': 'Probe', 'action.probe.scope': '  ' }],
      ['zh', { 'action.probe.title': '探针', 'action.probe.scope': '范围' }],
    ]);
    assert.deepEqual(problems, [
      'app.probe: scopeTitleKey "action.probe.scope" отсутствует в ru',
      'app.probe: scopeTitleKey "action.probe.scope" отсутствует в en',
    ]);
  });
});

/* ------------------------------------------------------------------ *
 * 3. Сочетания мимо реестра.
 * ------------------------------------------------------------------ */

describe('guard: сочетания только из белого списка (требование f806ea75)', () => {
  it('вне белого списка нет ни одного сочетания мимо реестра', () => {
    const listed = new Map(LEGACY_CHORD_SITES.map((site) => [site.file, site]));
    const offenders: string[] = [];
    for (const [rel, source] of SOURCES) {
      const sites = chordSites(source, rel);
      const site = listed.get(rel);
      if (site === undefined) {
        if (sites.literal > 0) offenders.push(`${rel}: ${sites.literal} литерал(ов)`);
        for (const origin of sites.computedOrigins) {
          offenders.push(`${rel}: вычисляемое chord из ${origin}`);
        }
        continue;
      }
      if (sites.literal !== site.literal) {
        offenders.push(
          `${rel}: в списке литералов ${site.literal}, в коде ${sites.literal} — обнови список ` +
            '(переведённое сочетание убирают, новое — не прячут)',
        );
      }
      if (sites.computed !== site.computed) {
        offenders.push(`${rel}: в списке вычисляемых ${site.computed}, в коде ${sites.computed}`);
      }
      assert.deepEqual(
        sites.computedOrigins,
        [...site.computedOrigins].sort(),
        `${rel}: порождения вычисляемых chord разошлись со списком`,
      );
    }
    assert.deepEqual(
      offenders,
      [],
      'Сочетание вне реестра не видно палитре и настройке; белый список: ' + offenders.join('; '),
    );
  });

  it('в белом списке нет устаревших записей', () => {
    const stale: string[] = [];
    for (const site of LEGACY_CHORD_SITES) {
      const source = SOURCES.get(site.file);
      if (source === undefined) {
        stale.push(`${site.file}: файла нет`);
        continue;
      }
      const sites = chordSites(source, site.file);
      if (sites.literal === 0 && sites.computed === 0) {
        stale.push(`${site.file}: сочетаний не осталось — убери из списка`);
      }
    }
    assert.deepEqual(stale, [], `устаревшие записи белого списка: ${stale.join('; ')}`);
  });

  it('каждая запись белого списка обоснована', () => {
    for (const site of LEGACY_CHORD_SITES) {
      assert.ok(site.reason.trim().length > 0, `${site.file}: обоснование не пустое`);
      assert.ok(
        site.literal > 0 || site.computed > 0,
        `${site.file}: запись перечисляет хотя бы одно сочетание`,
      );
      assert.equal(
        site.computedOrigins.length > 0,
        site.computed > 0,
        `${site.file}: порождения перечислены тогда и только тогда, когда есть вычисляемые chord`,
      );
      assert.equal(
        new Set(site.computedOrigins).size,
        site.computedOrigins.length,
        `${site.file}: порождения без повторов`,
      );
      if (site.computed > 0) {
        assert.ok(
          (site.computedReason ?? '').trim().length > 0,
          `${site.file}: у вычисляемого chord есть обоснование`,
        );
      } else {
        assert.equal(
          site.computedReason,
          undefined,
          `${site.file}: обоснование вычисляемого chord без вычисляемых — убери поле`,
        );
      }
    }
  });

  it('детектор сочетаний: литерал, вычисляемое и комментарий', () => {
    const probe = [
      "/** Пример: `chord: 'Ctrl'` в комментарии — не литерал. */",
      'const bindings = [',
      "  { command: 'a.b', chord: 'Ctrl+B', run: () => true },",
      '  { command: PROBE_COMMAND, chord: PROBE_CHORD, run: () => true },',
      "  ...modifierChordVariants('Enter').map((chord) => ({ command: 'a.c', chord, run: () => true })),",
      '];',
      // Объект занятости области (`chordConflicts`) привязкой не является.
      "const conflicts = [{ chord: 'Ctrl+B', actions: [] }];",
    ].join('\n');
    const sites = chordSites(probe, 'probe.ts');
    assert.equal(sites.literal, 1);
    assert.equal(sites.computed, 2);
    assert.deepEqual(sites.computedOrigins, ['PROBE_CHORD', "modifierChordVariants('Enter')"]);
  });

  it('детектор сочетаний видит привязку со спредом и не считает объект занятости', () => {
    const probe = [
      'const bindings = [',
      '  { ...base, chord: PROBE_CHORD },',
      "  { chord: 'Ctrl+B', actions: [] },",
      '];',
    ].join('\n');
    const sites = chordSites(probe, 'probe.ts');
    assert.equal(sites.literal, 0);
    assert.equal(sites.computed, 1);
    assert.deepEqual(sites.computedOrigins, ['PROBE_CHORD']);
  });

  it('детектор сочетаний называет подменённый генератор', () => {
    // Число сайтов не изменилось — сменился только генератор: список обязан
    // покраснеть, иначе вычисляемое сочетание уходит из периметра молча.
    const probe = [
      "const bindings = modifierChordVariants('Enter', ['Ctrl']).map((chord) => ({",
      "  command: 'a.b',",
      '  chord,',
      '  run: () => true,',
      '}));',
    ].join('\n');
    assert.deepEqual(chordSites(probe, 'probe.ts').computedOrigins, [
      "modifierChordVariants('Enter', ['Ctrl'])",
    ]);
  });
});
