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
 *    класс — только у глобального действия. `defaultChords` может быть пустым
 *    массивом — это единственная форма объявления действия без клавиатурного
 *    сочетания (ADR `fc1f92c9`, задача `c81342e0`); пустой набор непустого
 *    действия не заменяет, псевдо-сочетания — только закрытый чёрный список
 *    маркеров `*`, `—`, `None`, пустая строка — отвергнуты. Списка клавиш
 *    модель НЕ держит (единственный источник — разборщик диспетчера), поэтому
 *    реальные key- и code-формы законны; эквивалентные формы одной клавиши
 *    (`Add`/`NumpadAdd`, `8`/`Digit8`) в одном наборе — дубль, на одно нажатие
 *    не должно приходиться две привязки. Жест обязан состоять из одних
 *    модификаторов. Объявления групп и их регистрация ищутся по AST:
 *    закомментированный `// defineActions(...)` регистрацией не считается.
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
 * Детекторы проверяются на синтетических данных (таблица `MODEL_CASES` и её
 * базовая линия `MODEL_CASE_LINE`): сторож обязан уметь краснеть, а не только
 * быть зелёным на текущем коде. Линия сверяется двусторонне: снятый кейс,
 * кейс вне линии и пустая линия — красный; удаление строки линии вместе с
 * кейсом краснит якорь скелета и тексты `it`.
 *
 * **Граница.** Сторож видит только записи, объявленные в модулях, и группы из
 * `ACTION_GROUPS`. Детектор модели проверяет форму набора и на синтетической
 * фикстуре не-массива:
 * модель реестра такую запись не пропускает регистрацией, поэтому честная
 * red-фикстура подаётся прямо в `chordModelProblems`.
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

import ts from 'typescript';

import {
  COMMENT_ACTION_DEFS,
  COMMENT_CLIPBOARD_ACTION_DEFS,
  DIALOG_ACTION_DEFS,
  EDITOR_ACTION_DEFS,
  EDITOR_ZOOM_ACTION_DEFS,
  FIELD_ACTION_DEFS,
  HOVER_PREVIEW_ACTION_DEFS,
  IMAGE_ZOOM_ACTION_DEFS,
  MENU_ACTION_DEFS,
  PUBLICATION_DOCUMENT_ACTION_DEFS,
  STRIP_ACTION_DEFS,
  SUGGEST_ACTION_DEFS,
  UI_KEYMAP_ACTION_DEFS,
  GLOBAL_ACTION_SCOPE,
  actionRegistryInternals,
  allActions,
  chordConflicts,
  defineActions,
  type ActionDef,
} from '../src/renderer/lib/action-registry.js';
import { normalizeChord } from '../src/renderer/lib/keymap.js';
import { chordInternals, chordsConflict } from '../src/renderer/lib/keymap-chords.js';
import { en } from '../src/renderer/lib/locales/en.js';
import { ru } from '../src/renderer/lib/locales/ru.js';
import { zh } from '../src/renderer/lib/locales/zh.js';
import { appInternals } from '../src/renderer/app.js';
import { PANEL_COMMAND_DEFS } from '../src/renderer/lib/panel-commands.js';
import {
  selfSourceAnchorHash,
  selfSourceAnchorsViolations,
  selfSourceSkeletonHash,
  selfSourceSkeletonViolations,
} from './guard-helpers.js';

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
  ['EDITOR_ACTION_DEFS', EDITOR_ACTION_DEFS],
  ['EDITOR_ZOOM_ACTION_DEFS', EDITOR_ZOOM_ACTION_DEFS],
  ['UI_KEYMAP_ACTION_DEFS', UI_KEYMAP_ACTION_DEFS],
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

/**
 * Закрытый чёрный список маркеров «сочетания нет» — единственное, что модель
 * реестра отвергает сверх каноничности (ADR `fc1f92c9`). Списка клавиш у
 * модели НЕТ: знание клавиатуры — у разборщика диспетчера, поэтому реальные
 * key- и code-формы (`BrowserBack`, `Semicolon`, `BracketLeft`, `NumpadEnter`,
 * `Equal`, `NumpadAdd`) законны и детектором не отвергаются (блокер 1
 * третьего круга c81342e0). Полная форма проверяется с нормализацией
 * `trim` + нижний регистр (`none`, `NONE`, `'None '`); формы с модификаторами
 * (`Ctrl+None`) — допустимая граница «модель не проверяет существование
 * клавиши» (решение оркестратора, блокер 4-го круга).
 */
const NO_CHORD_MARKERS: readonly string[] = Object.freeze(['*', '—', 'None', '']);

/** Полная форма — маркер «сочетания нет» (регистр и пробелы нормализуются). */
function isNoChordMarker(chord: string): boolean {
  const normalized = chord.trim().toLowerCase();
  return NO_CHORD_MARKERS.some((marker) => marker.trim().toLowerCase() === normalized);
}

/**
 * Нарушения модели сочетаний у набора записей. Пустой `defaultChords` у
 * не-жестового действия — законное объявление «сочетания нет», поэтому
 * нарушением не является; непустой обязан быть каноническим; маркеры
 * «сочетания нет» (`*`, `—`, `None`, пустая строка; с нормализацией регистра)
 * отвергаются; жест обязан состоять только из модификаторов; эквивалентные
 * формы одной клавиши в одном наборе — дубль. `undefined`/не-массив модель
 * реестра отвергает регистрацией — сторож видит только принятые записи, но
 * проверяет и форму, чтобы фикстуры «должно краснить» были честными.
 */
function chordModelProblems(
  actions: ReadonlyArray<{
    id: string;
    defaultChords: readonly string[];
    gesture?: boolean;
  }>,
): string[] {
  const problems: string[] = [];
  for (const action of actions) {
    const chords: unknown = action.defaultChords;
    if (!Array.isArray(chords)) {
      problems.push(`${action.id}: defaultChords обязан быть массивом`);
      continue;
    }
    if (action.gesture === true) {
      if (chords.length === 0) {
        problems.push(`${action.id}: жест без набора модификаторов`);
        continue;
      }
      for (const chord of chords as readonly string[]) {
        if (normalizeChord(chord) !== null) {
          problems.push(`${action.id}: жест "${chord}" содержит клавишу`);
        }
      }
      continue;
    }
    const accepted: string[] = [];
    for (const chord of chords as readonly string[]) {
      if (isNoChordMarker(chord)) {
        problems.push(`${action.id}: псевдо-сочетание "${chord}" — маркер «сочетания нет»`);
        continue;
      }
      const canonical = normalizeChord(chord);
      if (canonical === null) {
        problems.push(`${action.id}: псевдо-сочетание "${chord}"`);
        continue;
      }
      if (canonical !== chord) {
        problems.push(`${action.id}: сочетание "${chord}" не канонично (ждали "${canonical}")`);
      }
      // Дубль — пара форм, которую может дать ОДНО нажатие (общее событие):
      // `Ctrl+Period` и `Ctrl+NumpadDecimal` делят токен «.», но не событие.
      const duplicate = accepted.find((other) => chordsConflict(other, canonical));
      if (duplicate !== undefined) {
        problems.push(`${action.id}: сочетание "${chord}" повторяется (эквивалент "${duplicate}")`);
        continue;
      }
      accepted.push(canonical);
    }
  }
  return problems;
}


/**
 * Кейс самопроверки детектора модели: законная форма (ожиданий нет) или
 * нарушение (ожидаемые фрагменты сообщений).
 */
interface ModelCase {
  name: string;
  action: { id: string; defaultChords: readonly string[]; gesture?: boolean };
  expected: readonly RegExp[];
}

/**
 * Таблица кейсов детектора модели. Правило «пустой набор допустим»,
 * каноничность, жесты и псевдо-сочетания держатся каждым кейсом отдельно.
 * Таблица — данные самопроверки, поэтому её строки-кейсы сверяются с базовой
 * линией {@link MODEL_CASE_LINE}: снятый кейс и кейс вне линии — красный
 * (образец — guard-scenario-language-lookup.test.ts, `caseLineViolations`).
 */
const MODEL_CASES: readonly ModelCase[] = [
  {
    name: 'действие без сочетания',
    action: { id: 'probe.none', defaultChords: [] },
    expected: [],
  },
  {
    name: 'непустой канонический набор',
    action: { id: 'probe.chords', defaultChords: ['Ctrl+B', 'Meta+B'] },
    expected: [],
  },
  {
    name: 'code-формы клавиш диспетчера',
    // Позитив строится на РАЗНЫХ событиях: Equal и NumpadDivide не пересекаются.
    action: { id: 'probe.code', defaultChords: ['Ctrl+Equal', 'Ctrl+NumpadDivide'] },
    expected: [],
  },
  {
    name: 'Period и NumpadDecimal — разные нажатия',
    // Контрпример 5-го круга: общий токен «.» событие не образует, набор законен.
    action: { id: 'probe.periodDecimal', defaultChords: ['Ctrl+Period', 'Ctrl+NumpadDecimal'] },
    expected: [],
  },
  {
    name: 'точка и Period — общее нажатие',
    // А «.» принадлежит событию Period — дубль с формой Period.
    action: { id: 'probe.dotPeriodDup', defaultChords: ['Ctrl+.', 'Ctrl+Period'] },
    expected: [/повторяется/],
  },
  {
    name: 'реальные key- и code-формы клавиш',
    action: {
      id: 'probe.realKeys',
      defaultChords: [
        'Ctrl+BrowserBack',
        'Ctrl+Semicolon',
        'Ctrl+BracketLeft',
        'Ctrl+NumpadEnter',
      ],
    },
    expected: [],
  },
  {
    name: 'жест из модификаторов',
    action: { id: 'probe.gesture', defaultChords: ['Ctrl+Shift'], gesture: true },
    expected: [],
  },
  {
    name: 'псевдо-сочетание «*»',
    action: { id: 'probe.star', defaultChords: ['*'] },
    expected: [/псевдо-сочетание/],
  },
  {
    name: 'псевдо-сочетание «—»',
    action: { id: 'probe.dash', defaultChords: ['—'] },
    expected: [/псевдо-сочетание/],
  },
  {
    name: 'псевдо-сочетание «None»',
    action: { id: 'probe.noneWord', defaultChords: ['None'] },
    expected: [/псевдо-сочетание/],
  },
  {
    name: 'маркер в нижнем регистре',
    action: { id: 'probe.noneLower', defaultChords: ['none'] },
    expected: [/псевдо-сочетание/],
  },
  {
    name: 'маркер с пробелом и регистром',
    action: { id: 'probe.noneTrim', defaultChords: [' NONE '] },
    expected: [/псевдо-сочетание/],
  },
  {
    name: 'форма с модификатором — не маркер',
    action: { id: 'probe.noneWordMod', defaultChords: ['Ctrl+None'] },
    expected: [],
  },
  {
    name: 'символьные формы одной клавиши',
    action: { id: 'probe.symbolDup', defaultChords: ['Ctrl+Semicolon', 'Ctrl+;'] },
    expected: [/повторяется/],
  },
  {
    name: 'NumpadEnter и Enter в одном наборе',
    action: { id: 'probe.numpadEnterDup', defaultChords: ['Ctrl+NumpadEnter', 'Ctrl+Enter'] },
    expected: [/повторяется/],
  },
  {
    name: 'NumpadDecimal и точка в одном наборе',
    action: { id: 'probe.numpadDecimalDup', defaultChords: ['Ctrl+NumpadDecimal', 'Ctrl+.'] },
    expected: [/повторяется/],
  },
  {
    name: 'пустая строка вместо сочетания',
    action: { id: 'probe.empty', defaultChords: [''] },
    expected: [/псевдо-сочетание/],
  },
  {
    name: 'эквивалентные ключи Numpad в одном наборе',
    action: { id: 'probe.dupNumpad', defaultChords: ['Ctrl+Add', 'Ctrl+NumpadAdd'] },
    expected: [/повторяется/],
  },
  {
    name: 'неканоническое сочетание',
    action: { id: 'probe.lower', defaultChords: ['ctrl+b'] },
    expected: [/не канонично/],
  },
  {
    name: 'не-массив вместо набора',
    action: { id: 'probe.notArray', defaultChords: 'Ctrl+B' as never },
    expected: [/обязан быть массивом/],
  },
  {
    name: 'жест с клавишей',
    action: { id: 'probe.gestureKey', defaultChords: ['Ctrl+B'], gesture: true },
    expected: [/содержит клавишу/],
  },
  {
    name: 'жест без набора',
    action: { id: 'probe.gestureEmpty', defaultChords: [], gesture: true },
    expected: [/жест без набора/],
  },
];

/**
 * Базовая линия таблицы кейсов: снимок имён кейсов самопроверки. Строка
 * сокращается только вместе с кейсом; новый кейс заводится вместе со строкой.
 */
const MODEL_CASE_LINE: readonly string[] = [
  'действие без сочетания',
  'непустой канонический набор',
  'code-формы клавиш диспетчера',
  'Period и NumpadDecimal — разные нажатия',
  'точка и Period — общее нажатие',
  'реальные key- и code-формы клавиш',
  'жест из модификаторов',
  'псевдо-сочетание «*»',
  'псевдо-сочетание «—»',
  'псевдо-сочетание «None»',
  'маркер в нижнем регистре',
  'маркер с пробелом и регистром',
  'форма с модификатором — не маркер',
  'символьные формы одной клавиши',
  'NumpadEnter и Enter в одном наборе',
  'NumpadDecimal и точка в одном наборе',
  'пустая строка вместо сочетания',
  'эквивалентные ключи Numpad в одном наборе',
  'неканоническое сочетание',
  'не-массив вместо набора',
  'жест с клавишей',
  'жест без набора',
];

/**
 * Линия кейсов самопроверки: пустая линия, снятый кейс и кейс вне линии —
 * красный. Проверка двусторонняя: линия — снимок таблицы кейсов, поэтому её
 * строка не сокращается молча, а новый кейс заводится вместе со строкой линии.
 * Снятие строки линии вместе с кейсом краснит якорь скелета и тексты `it`.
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

/** Подпись строки таблицы code↔key для линии включения. */
function keyFormSignature(form: {
  readonly code: string;
  readonly key: string;
  readonly shift: string;
}): string {
  return `${form.code}|${form.key}|${form.shift}`;
}

/**
 * Базовая линия таблицы code↔key: снимок фактических строк. Удаление ЛЮБОЙ
 * строки таблицы (и добавление новой без строки линии) — красный, поэтому
 * таблица не может сократиться молча (блокер 2 пятого круга: строка Digit4/$
 * удалялась при зелёном полном прогоне). Снятие строки линии вместе со строкой
 * таблицы краснит якорь скелета и тексты `it` (как и у {@link caseLineViolations}).
 */
const CODE_KEY_FORM_LINE: readonly string[] = [
  'Space| |any',
  'Equal|=|off',
  'Equal|+|any',
  'Minus|-|off',
  'Minus|_|on',
  'Semicolon|;|off',
  'Semicolon|:|on',
  'BracketLeft|[|off',
  'BracketLeft|{|on',
  'BracketRight|]|off',
  'BracketRight|}|on',
  'Backslash|\\|off',
  'Backslash|||on',
  "Quote|'|off",
  'Quote|"|on',
  'Comma|,|off',
  'Comma|<|on',
  'Period|.|off',
  'Period|>|on',
  'Slash|/|off',
  'Slash|?|on',
  'Backquote|`|off',
  'Backquote|~|on',
  'Digit1|!|on',
  'Digit2|@|on',
  'Digit3|#|on',
  'Digit4|$|on',
  'Digit5|%|on',
  'Digit6|^|on',
  'Digit7|&|on',
  'Digit8|*|on',
  'Digit9|(|on',
  'Digit0|)|on',
  'Numpad0|0|any',
  'Numpad1|1|any',
  'Numpad2|2|any',
  'Numpad3|3|any',
  'Numpad4|4|any',
  'Numpad5|5|any',
  'Numpad6|6|any',
  'Numpad7|7|any',
  'Numpad8|8|any',
  'Numpad9|9|any',
  'NumpadAdd|+|any',
  'NumpadSubtract|-|any',
  'NumpadMultiply|*|any',
  'NumpadDivide|/|any',
  'NumpadEnter|Enter|any',
  'NumpadDecimal|.|any',
];

/** Нарушения линии таблицы code↔key: пустая линия, снятая и лишняя строка. */
function keyFormLineViolations(
  baseline: readonly string[],
  actual: readonly string[],
): string[] {
  if (baseline.length === 0) {
    return ['линия строк code↔key пуста — таблица не сокращается до нуля'];
  }
  const actualSet = new Set(actual);
  return [
    ...baseline.filter((signature) => !actualSet.has(signature)).map(
      (signature) => `${signature}: строка таблицы code↔key снята`,
    ),
    ...actual.filter((signature) => !baseline.includes(signature)).map(
      (signature) => `${signature}: строки нет в линии code↔key`,
    ),
  ];
}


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
  // Волна перевода fd3d84f4 закрыта задачей 7a262f49: все контексты объявляют
  // привязки через `binding(...)`, сочетания живут только в реестре действий.
  // Новое литеральное сочетание в контексте краснит тест — в список его не
  // возвращать.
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

  it('пустой набор — только явное «без сочетания», непустой канонический, жест — модификаторы', () => {
    registerAll();
    const problems = chordModelProblems(allActions());
    assert.deepEqual(
      problems,
      [],
      'Пустой набор допустим только как явное объявление действия без сочетания; ' +
        'непустой обязан быть каноническим; жест — только модификаторы; ' +
        'псевдо-сочетания запрещены:\n' +
        problems.join('\n'),
    );
  });

  it('детектор модели краснеет на каждом классе нарушения и чист на законных формах', () => {
    // Линия включения: снятый кейс, кейс вне линии и пустая линия — красный.
    assert.deepEqual(caseLineViolations('кейсов модели', MODEL_CASE_LINE, MODEL_CASES), []);
    for (const testCase of MODEL_CASES) {
      const problems = chordModelProblems([testCase.action]);
      if (testCase.expected.length === 0) {
        assert.deepEqual(problems, [], `${testCase.name}: чисто`);
        continue;
      }
      assert.equal(problems.length, 1, `${testCase.name}: ровно одно нарушение`);
      for (const pattern of testCase.expected) {
        assert.match(problems[0]!, pattern, `${testCase.name}: ${pattern}`);
      }
    }
  });

  it('линия таблицы code↔key держит каждую строку: удаление любой — красный', () => {
    const actual = chordInternals.codeKeyForms.map(keyFormSignature);
    assert.deepEqual(
      keyFormLineViolations(CODE_KEY_FORM_LINE, actual),
      [],
      'таблица code↔key совпадает с линией один к одному',
    );
    // Самопроверка детектора: пустая линия, снятая строка и лишняя строка краснят.
    assert.notDeepEqual(keyFormLineViolations([], actual), [], 'пустая линия — красный');
    // Строка линии, которой нет в таблице: лишних строк таблицы здесь нет,
    // поэтому только ветка «снята» может дать нарушение — детектор обязан
    // назвать именно её (иначе ветка маскируется веткой «лишняя»).
    const removedLine = keyFormLineViolations([...CODE_KEY_FORM_LINE, 'Probe|Y|on'], actual);
    assert.equal(removedLine.length, 1, 'снятая строка линии — ровно одно нарушение');
    assert.match(removedLine[0]!, /Probe\|Y\|on: строка таблицы code↔key снята/);
    // Лишняя строка таблицы при всех строках линии на месте: только ветка
    // «лишняя» может дать нарушение.
    assert.notDeepEqual(
      keyFormLineViolations(CODE_KEY_FORM_LINE.slice(1), actual),
      [],
      'строка таблицы не из линии — красный',
    );
    assert.notDeepEqual(
      keyFormLineViolations(CODE_KEY_FORM_LINE, [...actual, 'Probe|X|off']),
      [],
      'строка таблицы вне линии — красный',
    );
  });

  it('детектор модели и модель реестра согласны: реальные клавиши законны, маркеры отвергнуты', () => {
    // Модель НЕ держит списка клавиш (ADR fc1f92c9): любая каноническая строка,
    // которую разбирает normalizeChord, принимается — включая code-формы
    // BrowserBack/Semicolon/BracketLeft/NumpadEnter, которые раньше ошибочно
    // считались псевдо-сочетаниями (блокер 1 третьего круга c81342e0).
    const realKeys = [
      'Ctrl+B',
      'Ctrl+F24',
      'Ctrl+ArrowUp',
      'Ctrl+Space',
      'Ctrl+Equal',
      'Ctrl+Minus',
      'Ctrl+NumpadAdd',
      'Ctrl+NumpadSubtract',
      'Ctrl+NumpadMultiply',
      'Ctrl+NumpadDivide',
      'Ctrl+NumpadEnter',
      'Ctrl+BrowserBack',
      'Ctrl+Semicolon',
      'Ctrl+BracketLeft',
      'Ctrl+KeyB',
      'Ctrl+Digit8',
    ];
    actionRegistryInternals.reset();
    let index = 0;
    for (const chord of realKeys) {
      assert.deepEqual(
        chordModelProblems([{ id: 'probe.real', defaultChords: [chord] }]),
        [],
        `${chord}: детектор видит законное сочетание`,
      );
      index += 1;
      assert.doesNotThrow(
        () =>
          defineActions([
            {
              id: `probe.real.${index}`,
              titleKey: 'action.scope.global',
              scopeTitleKey: 'action.scope.global',
              scope: GLOBAL_ACTION_SCOPE,
              class: 'navigation',
              defaultChords: [chord],
            },
          ]),
        `${chord}: модель принимает запись`,
      );
    }
    // Маркеры «нет сочетания» — единственное, что отвергают оба.
    actionRegistryInternals.reset();
    let markerIndex = 0;
    for (const marker of NO_CHORD_MARKERS) {
      markerIndex += 1;
      assert.equal(
        chordModelProblems([{ id: 'probe.marker', defaultChords: [marker] }]).length,
        1,
        `${JSON.stringify(marker)}: детектор красный`,
      );
      assert.throws(
        () =>
          defineActions([
            {
              id: `probe.marker.${markerIndex}`,
              titleKey: 'action.scope.global',
              scopeTitleKey: 'action.scope.global',
              scope: GLOBAL_ACTION_SCOPE,
              class: 'navigation',
              defaultChords: [marker],
            },
          ]),
        /псевдо-сочетание/,
        `${JSON.stringify(marker)}: модель отвергает маркер`,
      );
    }
    // Эквивалентные key- и code-формы одной клавиши — дубль для обоих:
    // сломанный `chordsConflict` модели или помощника обязан покраснить
    // этот тест (блокеры 1-2 третьего и четвёртого кругов c81342e0).
    actionRegistryInternals.reset();
    for (const [keyForm, codeForm] of [
      ['Add', 'NumpadAdd'],
      ['Subtract', 'NumpadSubtract'],
      ['Multiply', 'NumpadMultiply'],
      ['Divide', 'NumpadDivide'],
      [';', 'Semicolon'],
      ['[', 'BracketLeft'],
      [']', 'BracketRight'],
      ["'", 'Quote'],
      [',', 'Comma'],
      ['.', 'Period'],
      ['/', 'Slash'],
      ['\\', 'Backslash'],
      ['`', 'Backquote'],
      ['Enter', 'NumpadEnter'],
      ['.', 'NumpadDecimal'],
      ['+', 'NumpadAdd'],
      ['0', 'Numpad0'],
    ]) {
      const pairIndex = `${keyForm}/${codeForm}`.replace(/[^A-Za-z0-9]/g, 'x');
      const problems = chordModelProblems([
        { id: 'probe.dup', defaultChords: [`Ctrl+${keyForm}`, `Ctrl+${codeForm}`] },
      ]);
      assert.equal(problems.length, 1, `${pairIndex}: детектор видит дубль`);
      assert.match(problems[0]!, /повторяется/, `${pairIndex}: ${problems[0]}`);
      assert.throws(
        () =>
          defineActions([
            {
              id: `probe.dup.${pairIndex}`,
              titleKey: 'action.scope.global',
              scopeTitleKey: 'action.scope.global',
              scope: GLOBAL_ACTION_SCOPE,
              class: 'navigation',
              defaultChords: [`Ctrl+${keyForm}`, `Ctrl+${codeForm}`],
            },
          ]),
        /повторяется/,
        `${pairIndex}: модель отвергает эквивалентный дубль`,
      );
    }
    // Контрпример 5-го круга: Period и NumpadDecimal делят токен «.», но не
    // событие — оба обязаны принять законный набор.
    actionRegistryInternals.reset();
    assert.deepEqual(
      chordModelProblems([
        { id: 'probe.periodDecimal', defaultChords: ['Ctrl+Period', 'Ctrl+NumpadDecimal'] },
      ]),
      [],
      'детектор не склеивает разные нажатия через общий токен',
    );
    assert.doesNotThrow(
      () =>
        defineActions([
          {
            id: 'probe.periodDecimal.model',
            titleKey: 'action.scope.global',
            scopeTitleKey: 'action.scope.global',
            scope: GLOBAL_ACTION_SCOPE,
            class: 'navigation',
            defaultChords: ['Ctrl+Period', 'Ctrl+NumpadDecimal'],
          },
        ]),
      'модель принимает Period + NumpadDecimal',
    );
  });

  it('линии включения не пусты: каждая группа записей и таблица кейсов содержат данные', () => {
    // «Линия пуста — красный»: удаление всех записей группы или опорожнение
    // таблицы кейсов не должно выглядеть как «так и было».
    assert.ok(ACTION_GROUPS.length > 0, 'список групп записей не пуст');
    for (const [name, defs] of ACTION_GROUPS) {
      assert.ok(defs.length > 0, `группа ${name} не пуста`);
    }
    assert.ok(NO_CHORD_MARKERS.length > 0, 'чёрный список маркеров не пуст');
    assert.deepEqual(
      [...NO_CHORD_MARKERS],
      ['*', '—', 'None', ''],
      'состав чёрного списка закрыт: новый маркер — только вместе с ADR',
    );
    assert.ok(MODEL_CASE_LINE.length > 0, 'линия кейсов модели не пуста');
    assert.equal(
      MODEL_CASE_LINE.length,
      MODEL_CASES.length,
      'линия кейсов покрывает таблицу один к одному',
    );
    assert.ok(CODE_KEY_FORM_LINE.length > 0, 'линия строк code↔key не пуста');
    assert.equal(
      CODE_KEY_FORM_LINE.length,
      chordInternals.codeKeyForms.length,
      'линия строк code↔key покрывает таблицу один к одному',
    );
    assert.ok(
      MODEL_CASES.some((testCase) => testCase.expected.length === 0),
      'в таблице есть позитив: законная форма должна оставаться чистой',
    );
    assert.ok(
      MODEL_CASES.some((testCase) => testCase.expected.length > 0),
      'в таблице есть негатив: нарушение должно краснить',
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
const SELF_SOURCE_SKELETON_HASH = '32d4b5b9313d0a4b';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'каждая объявленная группа записей зарегистрирована продакшн-кодом', hash: '12a224c7d3346640' },
  { name: 'все группы записей проходят модель реестра и дают уникальные id', hash: 'd64313b5c615f67f' },
  { name: 'пустой набор — только явное «без сочетания», непустой канонический, жест — модификаторы', hash: 'ecc5df390c9654ca' },
  { name: 'детектор модели краснеет на каждом классе нарушения и чист на законных формах', hash: '35a4c7e214e6c89d' },
  { name: 'линия таблицы code↔key держит каждую строку: удаление любой — красный', hash: '95364f496f88e2b2' },
  { name: 'детектор модели и модель реестра согласны: реальные клавиши законны, маркеры отвергнуты', hash: '7903ec3a31de1bfb' },
  { name: 'линии включения не пусты: каждая группа записей и таблица кейсов содержат данные', hash: 'e16da2173ef24aa1' },
  { name: 'класс — только у глобального действия, id — в форме «пространство.имя»', hash: 'fcdbfc7f3accba8a' },
  { name: 'жестовые записи помечены и не занимают сочетания контекста', hash: '435a9ccb23a1976d' },
  { name: 'id записи объявлен ровно в одной группе', hash: '442f90c523284430' },
  { name: 'детектор объявлений видит группы записей и не путает прочие константы', hash: '6694d01f605a4fcc' },
  { name: 'детектор регистрации читает вызовы по AST и не считает комментарий', hash: 'dc4f097dc8d49fb4' },
  { name: 'titleKey и scopeTitleKey каждой записи есть в ru, en, zh', hash: '7a8d6989423fafd9' },
  { name: 'детектор ключей видит отсутствующий и пустой перевод', hash: 'f0fdf21d98533e3b' },
  { name: 'вне белого списка нет ни одного сочетания мимо реестра', hash: '195e99218064df32' },
  { name: 'в белом списке нет устаревших записей', hash: 'ad28a152e25c8281' },
  { name: 'каждая запись белого списка обоснована', hash: '0791074e6eb44099' },
  { name: 'детектор сочетаний: литерал, вычисляемое и комментарий', hash: 'fda9358b350aa0f6' },
  { name: 'детектор сочетаний видит привязку со спредом и не считает объект занятости', hash: 'cb28c49bed5336a9' },
  { name: 'детектор сочетаний называет подменённый генератор', hash: 'bbc4247bcdc0f963' },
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
