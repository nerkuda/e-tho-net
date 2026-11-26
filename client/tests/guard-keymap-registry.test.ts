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
 *    класс — только у глобального действия, `defaultChords` не пуст.
 * 2. **id объявлен ровно в одной группе.** Повторная регистрация ТОЙ ЖЕ записи
 *    в реестре — законный no-op, поэтому копипаст записи в соседнюю группу
 *    моделью не ловится: он молча «переиспользует» id и размывает владельца.
 * 3. **Названия действий и контекстов есть во всех локалях** (`ru`, `en`,
 *    `zh`): `titleKey`/`scopeTitleKey` — ключи словаря, палитра и редактор
 *    сочетаний показывают команду по ним; ключа нет — команда безымянна.
 * 4. **Литеральное сочетание `chord:` — только в белом списке.** Пока модуль
 *    не переведён на записи реестра (волна fd3d84f4), он живёт в списке с
 *    фактическим числом литералов; список обязан СОКРАЩАТЬСЯ, а новый литерал в
 *    неперечисленном модуле — красный тест.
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
  DIALOG_ACTION_DEFS,
  FIELD_ACTION_DEFS,
  HOVER_PREVIEW_ACTION_DEFS,
  IMAGE_ZOOM_ACTION_DEFS,
  MENU_ACTION_DEFS,
  PUBLICATION_DOCUMENT_ACTION_DEFS,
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

const CLIENT_ROOT = path.resolve(import.meta.dirname, '..');
const RENDERER_ROOT = path.join(CLIENT_ROOT, 'src', 'renderer');
const ACTION_REGISTRY_REL = 'lib/action-registry.ts';

/** Объявления групп записей в модуле реестра: `export const X_ACTION_DEFS`. */
function declaredActionGroups(source: string): string[] {
  return [...source.matchAll(/export const ([A-Z][A-Z0-9_]*_ACTION_DEFS)\b/g)].map(
    (match) => match[1]!,
  );
}

/** Группы записей реестра: имя набора — для сообщений сторожа. */
const ACTION_GROUPS: ReadonlyArray<readonly [string, readonly ActionDef[]]> = [
  ['COMMENT_ACTION_DEFS', COMMENT_ACTION_DEFS],
  ['FIELD_ACTION_DEFS', FIELD_ACTION_DEFS],
  ['DIALOG_ACTION_DEFS', DIALOG_ACTION_DEFS],
  ['MENU_ACTION_DEFS', MENU_ACTION_DEFS],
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

/** Число литеральных `chord: '<строка>'` в исходнике (AST: комментарии не в счёт). */
function countLiteralChords(source: string, fileName: string): number {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  let count = 0;
  const visit = (node: ts.Node): void => {
    if (
      ts.isPropertyAssignment(node) &&
      (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) &&
      node.name.text === 'chord' &&
      ts.isStringLiteralLike(node.initializer)
    ) {
      count += 1;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return count;
}

/** Легаси-место литеральных сочетаний: файл (posix от `renderer/`), число, причина. */
interface LiteralChordSite {
  file: string;
  count: number;
  reason: string;
}

/**
 * Белый список литеральных сочетаний переходного периода (требование f806ea75).
 * Каждая запись — модуль, ещё не переведённый на записи реестра: сочетание живёт
 * в контексте диспетчера литерально и не видно палитре/настройке. Число —
 * фактическое, поэтому новый литерал в уже перечисленном модуле тоже краснит
 * сторож. Запись убирается, когда литералов в файле не осталось.
 */
const LEGACY_LITERAL_CHORD_SITES: readonly LiteralChordSite[] = [
  {
    file: 'canvas/add-dialog.ts',
    count: 4,
    reason:
      'Диалог добавления на холсте: клавиатура поля и списка кандидатов — волна перевода fd3d84f4.',
  },
  {
    file: 'canvas/drag-cloud.ts',
    count: 1,
    reason: 'Escape перетаскивания облачка на холсте — волна перевода fd3d84f4.',
  },
  {
    file: 'canvas/kbd-nav.ts',
    count: 13,
    reason: 'Навигация по холсту (§15.1): жесты экрана ещё не оформлены записями реестра.',
  },
  {
    file: 'editor/attachment-picker.ts',
    count: 1,
    reason: 'Escape списка вложений редактора — волна перевода fd3d84f4.',
  },
  {
    file: 'editor/attachments.ts',
    count: 1,
    reason: 'Escape панели вложений — волна перевода fd3d84f4.',
  },
  {
    file: 'editor/chrono-tab.ts',
    count: 1,
    reason: 'Escape строки хроники — волна перевода fd3d84f4.',
  },
  {
    file: 'editor/comment-search.ts',
    count: 7,
    reason: 'Панель поиска комментария: жесты Ctrl+F/Ctrl+H/F3 — волна перевода fd3d84f4.',
  },
  {
    file: 'lib/entity-picker.ts',
    count: 2,
    reason: 'Shift+F10/ContextMenu на чипе выбора сущности — волна перевода fd3d84f4.',
  },
  {
    file: 'lib/filter-tree.ts',
    count: 4,
    reason: 'Alt+стрелки списка редактора отбора — element-scoped контракт виджета.',
  },
  {
    file: 'lib/month-calendar.ts',
    count: 1,
    reason: 'Escape правки года календаря — волна перевода fd3d84f4.',
  },
  {
    file: 'lib/record-search.ts',
    count: 6,
    reason: 'Поле живого поиска записи (стрелки/Ctrl+стрелки/Escape) — волна перевода fd3d84f4.',
  },
  {
    file: 'lib/ui/drag-list.ts',
    count: 3,
    reason: 'Фасад списка с перетаскиванием: Alt+стрелки и Escape — волна перевода fd3d84f4.',
  },
  {
    file: 'lib/ui/drag-tree.ts',
    count: 1,
    reason: 'Escape перетаскивания дерева — волна перевода fd3d84f4.',
  },
  {
    file: 'lib/ui/list.ts',
    count: 15,
    reason: 'Фасад списка: навигация и действия строк — волна перевода fd3d84f4.',
  },
  {
    file: 'lib/ui/search-nav.ts',
    count: 5,
    reason: 'Навигация по результатам живого поиска списка — волна перевода fd3d84f4.',
  },
  {
    file: 'lib/ui/splitter.ts',
    count: 7,
    reason: 'Фасад разделителя: стрелки/Home/End/Escape — волна перевода fd3d84f4.',
  },
  {
    file: 'lib/ui/table.ts',
    count: 12,
    reason: 'Фасад таблицы: клавиатурная навигация по ячейкам — волна перевода fd3d84f4.',
  },
  {
    file: 'lib/ui/tabs.ts',
    count: 4,
    reason: 'Фасад вкладок: стрелки/Tab — волна перевода fd3d84f4.',
  },
  {
    file: 'lib/ui/tree.ts',
    count: 11,
    reason: 'Фасад дерева: раскрытие, стрелки, Home/End — волна перевода fd3d84f4.',
  },
  {
    file: 'screens/chronicle/filter-panel.ts',
    count: 1,
    reason: 'Ctrl+Enter панели отбора Дневника — волна перевода fd3d84f4.',
  },
  {
    file: 'screens/chronicle/record-title.ts',
    count: 1,
    reason: 'Escape правки заголовка записи — волна перевода fd3d84f4.',
  },
  {
    file: 'screens/layers.ts',
    count: 1,
    reason: 'Space на строке сравнения слоёв — волна перевода fd3d84f4.',
  },
  {
    file: 'screens/publications/publications.ts',
    count: 1,
    reason: 'Escape отмены переименования полки публикаций — волна перевода fd3d84f4.',
  },
  {
    file: 'screens/structures/kbd-nav.ts',
    count: 13,
    reason: 'Навигация по дереву структур: жесты экрана ещё не оформлены записями реестра.',
  },
  {
    file: 'screens/thought-type/views-tab.ts',
    count: 2,
    reason: 'Стрелки списка представлений типа мысли — волна перевода fd3d84f4.',
  },
  {
    file: 'search/search.ts',
    count: 8,
    reason:
      'Строка глобального поиска: стрелки/Ctrl+стрелки/Escape/Shift+F10 — волна перевода fd3d84f4.',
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
    appInternals.registerGlobalActions();
  }

  it('каждая объявленная группа записей зарегистрирована продакшн-кодом', () => {
    // Модель проверяет набор, который ей передали; объявленный и НЕ переданный
    // набор она не видит. Сторож сверяет экспорты модуля реестра с вызовами
    // `defineActions(...)` во всём renderer (часть групп регистрируется на
    // месте использования), поэтому новая группа без регистрации краснит его.
    const source = SOURCES.get(ACTION_REGISTRY_REL);
    assert.ok(source !== undefined, `есть ${ACTION_REGISTRY_REL}`);
    const declared = declaredActionGroups(source);
    assert.ok(declared.length > 0, 'в модуле реестра есть объявления групп записей');
    const registered = new Set<string>();
    for (const [, text] of SOURCES) {
      for (const match of text.matchAll(
        /defineActions\(\s*([A-Z][A-Z0-9_]*_ACTION_DEFS)\s*[,)]/g,
      )) {
        registered.add(match[1]!);
      }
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
      'export const COMMENT_ACTION_DEFS: readonly ActionDef[] = Object.freeze([]);',
      'const LOCAL_DEFS = [];',
      'export const GLOBAL_ACTIONS: readonly ActionDef[] = [];',
    ].join('\n');
    assert.deepEqual(declaredActionGroups(probe), ['COMMENT_ACTION_DEFS']);
  });
});

/* ------------------------------------------------------------------ *
 * 2. Локали.
 * ------------------------------------------------------------------ */

describe('guard: названия действий во всех локалях', () => {
  it('titleKey и scopeTitleKey каждой записи есть в ru, en, zh', () => {
    actionRegistryInternals.reset();
    for (const [, defs] of ACTION_GROUPS) defineActions(defs);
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
 * 3. Литеральные сочетания.
 * ------------------------------------------------------------------ */

describe('guard: литеральные сочетания только из белого списка (требование f806ea75)', () => {
  it('вне белого списка нет ни одного литерального chord', () => {
    const listed = new Map(LEGACY_LITERAL_CHORD_SITES.map((site) => [site.file, site]));
    const offenders: string[] = [];
    for (const [rel, source] of SOURCES) {
      const count = countLiteralChords(source, rel);
      const site = listed.get(rel);
      if (site === undefined) {
        if (count > 0) offenders.push(`${rel} (${count} шт.)`);
        continue;
      }
      if (count !== site.count) {
        offenders.push(
          `${rel}: в списке ${site.count}, в коде ${count} — обнови список ` +
            '(переведённый литерал убирают, новый — не прячут)',
        );
      }
    }
    assert.deepEqual(
      offenders,
      [],
      'Сочетание вне реестра не видно палитре и настройке; белый список: ' + offenders.join('; '),
    );
  });

  it('в белом списке нет устаревших записей', () => {
    const stale: string[] = [];
    for (const site of LEGACY_LITERAL_CHORD_SITES) {
      const source = SOURCES.get(site.file);
      if (source === undefined) {
        stale.push(`${site.file}: файла нет`);
        continue;
      }
      if (countLiteralChords(source, site.file) === 0) {
        stale.push(`${site.file}: литералов не осталось — убери из списка`);
      }
    }
    assert.deepEqual(stale, [], `устаревшие записи белого списка: ${stale.join('; ')}`);
  });

  it('каждая запись белого списка обоснована', () => {
    for (const site of LEGACY_LITERAL_CHORD_SITES) {
      assert.ok(site.reason.trim().length > 0, `${site.file}: обоснование не пустое`);
      assert.ok(site.count > 0, `${site.file}: число литералов положительное`);
    }
  });

  it('детектор литералов видит chord в коде и не считает комментарий', () => {
    const probe = [
      "/** Пример: `chord: 'Ctrl'` в комментарии — не литерал. */",
      'const bindings = [',
      "  { command: 'a.b', chord: 'Ctrl+B', run: () => true },",
      "  { command: 'a.c', chord: 'Escape', run: () => true },",
      '];',
    ].join('\n');
    assert.equal(countLiteralChords(probe, 'probe.ts'), 2);
  });
});
