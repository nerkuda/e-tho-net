/**
 * Сторож единого ядра клавиатурной навигации и общего компонента списка
 * `lib/ui` (ADR «Списки и таблицы: два компонента над общим ядром навигации»
 * fadf99e0, требование 93115633, задача 7893e429).
 *
 * Правила:
 *  1) навигация списков идёт через общий компонент `lib/ui/list.ts` поверх ядра
 *     `lib/ui/nav-core.ts`; у списковых модулей экранов нет собственных
 *     обработчиков стрелок («третий рукописный контроллер» запрещён);
 *  2) таблица `lib/ui/table.ts` считает навигацию тем же ядром, а не своим
 *     расчётом индексов.
 *
 * Область сканирования — `screens/**`. Легитимные исключения — навигации,
 * которые НЕ являются плоским списком (дерево-облако «Структур», форма-грид
 * вкладки отборов); они остаются на собственных обработчиках до профильных
 * задач.
 *
 * Сторож входит в обычный прогон `npm -w @etn/client test`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { listSourceFiles, stripSourceComments, selfSourceAnchorSuite } from './guard-helpers.js';

const RENDERER = path.resolve(import.meta.dirname, '..', 'src', 'renderer');

function read(...parts: string[]): string {
  return fs.readFileSync(path.join(RENDERER, ...parts), 'utf8');
}

/**
 * Навигации вне плоского списка (собственные обработчики стрелок допустимы).
 * Путь — от `renderer/`; охват расширен с `screens/**` на `lib/**` и `editor/**`
 * (ошибка 58981cf5: пикер свойств живёт в `lib/property-list.ts` и прежним
 * охватом не проверялся).
 */
const NON_LIST_NAV_ALLOW = new Map<string, string>([
  [
    'screens/structures/kbd-nav.ts',
    'дерево-облако «Структуры мыслей»: пространственная навигация по облачкам, не плоский список.',
  ],
  [
    'screens/thought-type/views-tab.ts',
    'форма-грид вкладки отборов типа: сетка полей, а не список.',
  ],
  [
    'lib/dialog.ts',
    'каркас модального диалога: capture-Escape стопки, фокус-ловушка Tab, стрелки по кнопкам футера — механизм, не список.',
  ],
  [
    'lib/keymap.ts',
    'сам общеклиентский диспетчер сочетаний — единственная точка перехвата keydown (ADR b420b08c).',
  ],
  [
    'lib/suggest-dropdown.ts',
    'механизм выпадающих подсказок полей (стрелки/Enter по подсказкам) — не списковый экран.',
  ],
  [
    'lib/filter-tree.ts',
    'единый список выбора `openChoiceMenu`: клавиатура обрабатывается контейнером, в который входит и его поле поиска (↑/↓ из поиска работают) — второго разбора стрелок у экранов нет.',
  ],
  [
    'lib/ui/collapsible.ts',
    'клавиатурный контракт заголовка disclosure (Space/Enter, Ctrl+↑/↓ — свернуть/развернуть, стандарт b6b2821d): событие принадлежит самому фокусируемому заголовку, это не навигация списка.',
  ],
]);

/**
 * Файл — рукописный контроллер навигации списка? Признак: слушатель `keydown`
 * И обработка стрелок вверх/вниз, но без опоры на общее ядро/компонент списка.
 */
function isHandWrittenListNav(rel: string, source: string): boolean {
  if (NON_LIST_NAV_ALLOW.has(rel)) return false;
  if (!/addEventListener\(\s*['"]keydown['"]/.test(source)) return false;
  if (!/['"](ArrowUp|ArrowDown)['"]/.test(source)) return false;
  return !/lib\/ui\/(?:list|nav-core)\.js/.test(source);
}

/**
 * Списки и пикеры С ПОЛЕМ ПОИСКА: ↑/↓/Enter из первой строки поиска обязаны
 * исполнять штатную навигацию списка общим мостом `lib/ui/search-nav`
 * (стандарт b6b2821d, ошибка 58981cf5). Перечень фиксирует всех потребителей
 * явно — в т.ч. те, чьё поле поиска не имеет класса `*-search`
 * (`screens/type-manager.ts`).
 */
const SEARCH_LIST_CONSUMERS = [
  'lib/property-list.ts',
  'lib/saved-filter-bar.ts',
  'lib/entity-picker.ts',
  'screens/publications/publications.ts',
  'editor/attachment-picker.ts',
  'editor/attachments.ts',
  'trash.ts',
  'admin/admin.ts',
  'screens/type-manager.ts',
  'screens/property-manager.ts',
  'lib/command-palette.ts',
] as const;

/**
 * Долги класса «список с поиском без моста». Введён под ошибку be095da7
 * (`lib/ui/list.ts` не имел своего входа `handleKey`, мост не подключался к
 * библиотеке «Публикаций» и пикеру вложений). Оба долга закрыты — карта пуста;
 * механизм оставлен для будущих списков, которые нельзя перевести сразу
 * (запись обязывает содержать признак поля поиска; закрытие долга — удаление
 * записи вместе с ошибкой).
 * Самодельный список результатов поиска вложений (`editor/attachments.ts`) этим
 * признаком не ловится — там нет спискового фасада (ошибка 6452ea94).
 */
const SEARCH_LIST_DEBT: ReadonlyMap<string, { error: string; reason: string }> = new Map();

/**
 * Поле поиска, принадлежащее ДРУГОМУ компоненту файла: исключение — не файл, а
 * конкретное объявление поля (замечание верификатора круга 2). Перед проверкой
 * признака `SEARCH_FIELD_MARKER` эти фрагменты вырезаются из исходника, поэтому
 * новое поле поиска в том же файле снова даёт нарушение. `lib/filter-tree.ts`
 * объявляет `createListNav` для roving-строк дерева (у строк поиска нет), а
 * единственное поле поиска — `ft-choice__search` внутри общего меню выбора
 * `openChoiceMenu`: клавиатуру меню (включая ↑/↓ из его поиска) ведёт
 * собственный контейнер меню (исключение `NON_LIST_NAV_ALLOW` выше).
 */
const SEARCH_FIELDS_OUTSIDE_LIST: ReadonlyMap<
  string,
  { snippets: readonly string[]; reason: string }
> = new Map([
  [
    'lib/filter-tree.ts',
    {
      snippets: ["extraClass: 'ft-choice__search'"],
      reason:
        'поле поиска принадлежит меню выбора openChoiceMenu, а не roving-списку строк дерева',
    },
  ],
]);

/**
 * Признаки спискового компонента в исходнике. `attachLibraryNav` — адаптер
 * библиотеки «Публикаций»: список живёт в `library-nav.ts`, экран подключает
 * его дескриптором (ошибка be095da7), поэтому это тоже списковый фасад.
 */
const LIST_MARKERS = [/createTable</, /createTree</, /createListNav</, /attachLibraryNav\(/];

/** Признак поля поиска: класс с `search` (`extraClass: 'x-search'`, `el('input', '…-search')`). */
const SEARCH_FIELD_MARKER =
  /(?:extraClass:\s*'[^']*search[^']*')|(?:el\(\s*'input',\s*'[^']*search[^']*'\))/;

/** Список с полем поиска без моста навигации — нарушение стандарта b6b2821d. */
function isMissingSearchNav(rel: string, source: string): boolean {
  if (SEARCH_LIST_DEBT.has(rel)) return false;
  if (!LIST_MARKERS.some((marker) => marker.test(source))) return false;
  let ownSource = source;
  const outside = SEARCH_FIELDS_OUTSIDE_LIST.get(rel);
  if (outside !== undefined) {
    for (const snippet of outside.snippets) ownSource = ownSource.split(snippet).join('');
  }
  if (!SEARCH_FIELD_MARKER.test(ownSource)) return false;
  return !/bindSearchNav\(/.test(ownSource);
}

/** Найти списки с поиском без моста в каталоге (рекурсивно). */
function findMissingSearchNav(dir: string): string[] {
  const out: string[] = [];
  for (const file of listSourceFiles(dir, { extensions: ['.ts'] })) {
    const rel = path.relative(dir, file).replace(/\\/g, '/');
    if (isMissingSearchNav(rel, fs.readFileSync(file, 'utf8'))) out.push(rel);
  }
  return out.sort();
}

/** Найти рукописные контроллеры списка в каталоге (рекурсивно). */
function findHandWrittenListNav(rootDir: string): string[] {
  const out: string[] = [];
  for (const file of listSourceFiles(rootDir, { extensions: ['.ts'] })) {
    const rel = path.relative(rootDir, file).replace(/\\/g, '/');
    if (isHandWrittenListNav(rel, fs.readFileSync(file, 'utf8'))) out.push(rel);
  }
  return out.sort();
}

describe('guard: общее ядро навигации и компонент списка (7893e429)', () => {
  const FEED_NAV = read('screens', 'chronicle', 'feed-nav.ts');
  const LIBRARY_NAV = read('screens', 'publications', 'library-nav.ts');
  const TABLE = read('lib', 'ui', 'table.ts');

  it('лента «Дневника» и библиотека «Публикаций» — адаптеры общего компонента списка', () => {
    assert.match(
      FEED_NAV,
      /from '\.\.\/\.\.\/lib\/ui\/list\.js'/,
      'лента использует компонент списка',
    );
    assert.match(
      LIBRARY_NAV,
      /from '\.\.\/\.\.\/lib\/ui\/list\.js'/,
      'библиотека использует компонент списка',
    );
  });

  it('у списковых модулей нет собственных обработчиков стрелок (правила — в ядре)', () => {
    assert.doesNotMatch(
      FEED_NAV,
      /['"](?:ArrowUp|ArrowDown)['"]/,
      'лента не содержит своей карты стрелок — ход по списку считает компонент/ядро',
    );
    assert.doesNotMatch(
      LIBRARY_NAV,
      /['"](?:ArrowUp|ArrowDown)['"]/,
      'библиотека не содержит своей карты стрелок — ход по списку считает компонент/ядро',
    );
  });

  it('таблица использует то же ядро навигации', () => {
    assert.match(TABLE, /from '\.\/nav-core\.js'/, 'таблица импортирует общее ядро');
    assert.match(TABLE, /nextNavIndex\(/, 'расчёт индекса строки — из ядра, а не свой');
  });

  it('во всём рендерере нет рукописных контроллеров навигации списка', () => {
    const found = findHandWrittenListNav(RENDERER);
    assert.deepEqual(
      found,
      [],
      `Рукописные контроллеры навигации списка в renderer/** (кроме объявленных ` +
        `исключений): ${found.join(', ')}. ` +
        'Навигация списка — только через общий компонент `lib/ui/list.ts` и ядро ' +
        '`lib/ui/nav-core.ts` (ADR fadf99e0).',
    );
  });

  it('правило краснеет на третьем рукописном контроллере навигации', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-guard-list-nav-'));
    try {
      fs.mkdirSync(path.join(dir, 'fresh'));
      fs.writeFileSync(
        path.join(dir, 'fresh', 'new-list.ts'),
        "host.addEventListener('keydown', (e) => {\n" +
          "  if (e.key === 'ArrowDown') step(1);\n" +
          "  if (e.key === 'ArrowUp') step(-1);\n" +
          '});\n',
        'utf8',
      );
      assert.deepEqual(
        findHandWrittenListNav(dir),
        ['fresh/new-list.ts'],
        'новый рукописный контроллер стрелок обязан попадать в нарушение',
      );
      // Адаптер над общим компонентом нарушением не считается.
      fs.writeFileSync(
        path.join(dir, 'fresh', 'adapter.ts'),
        "import { createListNav } from '../../lib/ui/list.js';\n" +
          "host.addEventListener('keydown', () => undefined);\n" +
          "const k = 'ArrowDown';\n",
        'utf8',
      );
      assert.deepEqual(findHandWrittenListNav(dir), ['fresh/new-list.ts']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('guard: поле поиска списка ведёт навигацию (58981cf5, стандарт b6b2821d)', () => {
  it('каждый список с поиском подключён к общему мосту `lib/ui/search-nav`', () => {
    for (const rel of SEARCH_LIST_CONSUMERS) {
      const source = read(...rel.split('/'));
      assert.ok(
        LIST_MARKERS.some((marker) => marker.test(source)),
        `${rel}: перечень обязан ссылаться на списковый компонент (устаревшая запись?)`,
      );
      assert.match(
        source,
        /bindSearchNav\(/,
        `${rel}: ↑/↓/Enter из поля поиска обязаны исполнять навигацию списка общим ` +
          'мостом `lib/ui/search-nav` (ошибка 58981cf5).',
      );
    }
  });

  it('новый список с полем поиска без моста — нарушение (долг зафиксирован ошибками)', () => {
    const found = findMissingSearchNav(RENDERER);
    assert.deepEqual(
      found,
      [],
      `Списки с полем поиска без моста навигации: ${found.join(', ')}. ` +
        'Подключи `bindSearchNav` (lib/ui/search-nav) или заведи ошибку и внеси ' +
        'файл в SEARCH_LIST_DEBT с её id.',
    );
  });

  it('записи известного долга адресуют реальные файлы с полем поиска', () => {
    for (const [rel, debt] of SEARCH_LIST_DEBT) {
      const source = read(...rel.split('/'));
      assert.match(source, /search/i, `${rel}: долг ${debt.error} — файл без поля поиска?`);
    }
  });

  it('результаты «Найти существующее» — строки общего списка с навигацией (6452ea94)', () => {
    const source = read('editor', 'attachments.ts');
    assert.match(source, /createListNav</, 'результаты поиска — общий компонент списка');
    assert.match(
      source,
      /searchRowEls\.set\(attachment\.id, item\)/,
      'строка отдана навигации списка',
    );
    assert.match(
      source,
      /onActivate: \(attachment\) => void reuseAttachment\(attachment\)/,
      'Enter выбирает текущее вложение',
    );
    assert.doesNotMatch(
      source,
      /item\.addEventListener\('click', \(\) => void reuseAttachment\(attachment\)\)/,
      'самодельная строка без состояния текущей не вернулась',
    );
  });

  it('правило краснеет на новом списке с поиском без моста', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-guard-search-nav-'));
    try {
      fs.mkdirSync(path.join(dir, 'fresh'));
      // Список + поле поиска без моста — нарушение.
      fs.writeFileSync(
        path.join(dir, 'fresh', 'new-dialog.ts'),
        "const input = fieldInput({ extraClass: 'new-search' });\n" +
          'const table = createTable<Row>({ columns: [] });\n',
        'utf8',
      );
      assert.deepEqual(findMissingSearchNav(dir), ['fresh/new-dialog.ts']);
      // Тот же список с мостом — нарушением не считается.
      fs.writeFileSync(
        path.join(dir, 'fresh', 'bridged.ts'),
        "const input = fieldInput({ extraClass: 'new-search' });\n" +
          'const table = createTable<Row>({ columns: [] });\n' +
          'bindSearchNav(input, { handleKey: (key) => table.handleKey(key) });\n',
        'utf8',
      );
      assert.deepEqual(findMissingSearchNav(dir), ['fresh/new-dialog.ts']);
      // Исключение: поле поиска принадлежит меню выбора, а не списку файла.
      const menuField =
        "const input = fieldInput({ extraClass: 'ft-choice__search' });\n" +
        'const rows = createListNav<Row>(root, adapter);\n';
      assert.equal(
        isMissingSearchNav('lib/filter-tree.ts', menuField),
        false,
        'исключение по конкретному полю снимает ложное срабатывание ' +
          'фильтр-дерева (поиск — у меню выбора, не у roving-списка строк)',
      );
      // Исключение не на весь файл: новое поле поиска в нём — нарушение.
      assert.equal(
        isMissingSearchNav(
          'lib/filter-tree.ts',
          menuField + "const own = fieldInput({ extraClass: 'ft-own-search' });\n",
        ),
        true,
        'второе поле поиска в том же файле не прикрыто исключением по openChoiceMenu',
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

/**
 * Перечень списков требования cfcafe9c (класс пробела 3): каждая поверхность
 * обязана стоять на общем ядре, а не на самодельной навигации. Маркер —
 * идентификатор ядра, который строится в файле. Для «переполнения вкладок ▾N»
 * список — это общее меню `lib/menu` (механизм, не список): клавиатура строк
 * живёт там, поэтому маркер — `showMenuAt`, а не `createListNav`.
 */
const LIST_SURFACES: ReadonlyArray<{ rel: string; marker: RegExp; note: string }> = [
  { rel: 'screens/networks.ts', marker: /createListNav</, note: 'список сетей' },
  { rel: 'screens/onboarding.ts', marker: /createListNav</, note: 'профили подключения' },
  { rel: 'screens/tabs/picker.ts', marker: /createListNav</, note: 'пикер сети' },
  { rel: 'editor/attachments.ts', marker: /createListNav</, note: 'вложения редактора' },
  {
    rel: 'editor/links-tab.ts',
    marker: /createListNav</,
    note: 'упоминания и публикации на вкладке',
  },
  { rel: 'selection/selection.ts', marker: /createListNav</, note: 'панель выделения' },
  {
    rel: 'screens/property-manager.ts',
    marker: /createListNav</,
    note: 'привязки менеджера свойств',
  },
  {
    rel: 'screens/tabs/tab-overflow.ts',
    marker: /showMenuAt\(/,
    note: 'переполнение вкладок ▾N (общее меню)',
  },
];

describe('guard: перечень списков требования cfcafe9c (853965bc)', () => {
  it('каждая поверхность перечня стоит на общем ядре навигации', () => {
    for (const surface of LIST_SURFACES) {
      assert.match(
        read(...surface.rel.split('/')),
        surface.marker,
        `${surface.note} (${surface.rel}) обязан строиться на общем ядре: ` +
          'lib/ui/list, lib/ui/table, lib/ui/tree или общем меню, а не своей навигацией.',
      );
    }
  });

  it('ни один список перечня не заводит свой обработчик стрелок', () => {
    for (const surface of LIST_SURFACES) {
      assert.doesNotMatch(
        read(...surface.rel.split('/')),
        /['"](?:ArrowUp|ArrowDown)['"]/,
        `${surface.note} (${surface.rel}): стрелки — только через ядро ` +
          '(lib/ui/nav-core), свой разбор клавиш запрещён.',
      );
    }
  });
});

/**
 * Запреты ADR 53c47ec6 (работа 0d842b67): пробел — только отдельная запись
 * реестра, режим `roving: false` в фасад списка не возвращается.
 *
 * Держатели запрета — этот сторож: мутации «Space в умолчание list.activate» и
 * «вернуть roving: false в list.ts» обязаны краснеть. Соседний тест
 * `type-manager-row-reorder` держит только таблицу привязок — фасадный флаг он
 * не видит (замечание верификатора к сдаче 0d842b67).
 */
const ACTION_REGISTRY_SOURCE = read('lib', 'action-registry.ts');
const LIST_CODE = stripSourceComments(read('lib', 'ui', 'list.ts'));

/** Строка объявления записи реестра по id: `['list.activate', ...]`. */
function actionRecordLine(source: string, id: string): string {
  const pattern = new RegExp(`\\[\\s*'${id.replace(/[.$]/g, '\\$&')}'\\s*,`);
  const line = source.split('\n').find((candidate) => pattern.test(candidate));
  assert.ok(line !== undefined, `в реестре есть запись ${id}`);
  return line;
}

/** Файлы renderer с возвращённым режимом `roving: false` (комментарии не в счёт). */
function findRovingFalse(rootDir: string): string[] {
  const out: string[] = [];
  for (const file of listSourceFiles(rootDir, { extensions: ['.ts'] })) {
    const rel = path.relative(rootDir, file).replace(/\\/g, '/');
    if (/roving\s*:\s*false/.test(stripSourceComments(fs.readFileSync(file, 'utf8')))) {
      out.push(rel);
    }
  }
  return out.sort();
}

describe('guard: запреты ADR 53c47ec6 (работа 0d842b67)', () => {
  it('пробел не входит в умолчание list.activate — только в list.activate.space', () => {
    const activate = actionRecordLine(ACTION_REGISTRY_SOURCE, 'list.activate');
    assert.doesNotMatch(
      activate,
      /'Space'/,
      'Space в умолчании list.activate: пробел получат и не-roving-списки, а ' +
        'перенастроить его отдельно от Enter будет нельзя (ADR 53c47ec6).',
    );
    const space = actionRecordLine(ACTION_REGISTRY_SOURCE, 'list.activate.space');
    assert.match(
      space,
      /'Space'/,
      'запись list.activate.space обязана существовать с умолчанием Space (ADR 53c47ec6).',
    );
  });

  it('режим roving: false в фасад списка не возвращён', () => {
    assert.doesNotMatch(
      LIST_CODE,
      /roving\s*\?\s*:/,
      'адаптер снова объявляет флаг roving — второй Tab-режим запрещён ADR 53c47ec6.',
    );
    assert.doesNotMatch(
      LIST_CODE,
      /adapter\.roving/,
      'roving включается только наличием targetOf (ADR 53c47ec6).',
    );
    const found = findRovingFalse(RENDERER);
    assert.deepEqual(
      found,
      [],
      `Возвращён roving: false в: ${found.join(', ')}. Режим удалён как обход ` +
        'требования 6136196f (ADR 53c47ec6).',
    );
  });

  it('детекторы краснеют на мутациях запретов', () => {
    // Проба записи: Space в умолчании list.activate — нарушение, отдельная запись — нет.
    const mutated =
      "['list.activate', 'ui-list', ['Enter', 'Space']],\n" +
      "['list.activate.space', 'ui-list', ['Space']],";
    assert.match(actionRecordLine(mutated, 'list.activate'), /'Space'/);
    assert.match(actionRecordLine(mutated, 'list.activate.space'), /'Space'/);

    // Проба исходника фасада: возвращённый флаг — нарушение.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-guard-roving-'));
    try {
      fs.mkdirSync(path.join(dir, 'fresh'));
      fs.writeFileSync(
        path.join(dir, 'fresh', 'list.ts'),
        'const adapter = { roving: false };\n',
        'utf8',
      );
      assert.deepEqual(findRovingFalse(dir), ['fresh/list.ts']);
      // Комментарий с упоминанием запрета нарушением не считается.
      fs.writeFileSync(
        path.join(dir, 'fresh', 'comment.ts'),
        '// Возвращать roving: false нельзя.\nconst ok = true;\n',
        'utf8',
      );
      assert.deepEqual(findRovingFalse(dir), ['fresh/list.ts']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

/* self-source-anchors:start */
/**
 * Якорь самопроверки: полный текст каждого верхнеуровневого `it(...)` удержан
 * `SELF_SOURCE_ANCHORS`, остальной код — хешем скелета `SELF_SOURCE_SKELETON_HASH`
 * (пересчёт — `npm run guard:anchors -- <путь файла>`, свежесть —
 * `guard-anchors-fresh.test.ts`, два взаимных якорных `it` — `selfSourceAnchorSuite`).
 */
const SELF_SOURCE_SKELETON_HASH = 'd8dcbd870ea20380';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'лента «Дневника» и библиотека «Публикаций» — адаптеры общего компонента списка', hash: 'ceb8590fe034ba8a' },
  { name: 'у списковых модулей нет собственных обработчиков стрелок (правила — в ядре)', hash: 'd6101a56b821d21f' },
  { name: 'таблица использует то же ядро навигации', hash: 'b9dc346ffbc8c9ab' },
  { name: 'во всём рендерере нет рукописных контроллеров навигации списка', hash: 'f559825b76f9bb77' },
  { name: 'правило краснеет на третьем рукописном контроллере навигации', hash: '0cafec048f984a41' },
  { name: 'каждый список с поиском подключён к общему мосту `lib/ui/search-nav`', hash: '545b5032a9ecd8d1' },
  { name: 'новый список с полем поиска без моста — нарушение (долг зафиксирован ошибками)', hash: 'bfe36da361845446' },
  { name: 'записи известного долга адресуют реальные файлы с полем поиска', hash: '9ef870617c6f2eae' },
  { name: 'результаты «Найти существующее» — строки общего списка с навигацией (6452ea94)', hash: '6123bcb6e4910695' },
  { name: 'правило краснеет на новом списке с поиском без моста', hash: '930bb3d7494e53ae' },
  { name: 'каждая поверхность перечня стоит на общем ядре навигации', hash: '6170620d695cd1dd' },
  { name: 'ни один список перечня не заводит свой обработчик стрелок', hash: '8b4b92bb08cb692c' },
  { name: 'пробел не входит в умолчание list.activate — только в list.activate.space', hash: 'a9eb7731f32eb168' },
  { name: 'режим roving: false в фасад списка не возвращён', hash: '248eff64ec1ac6e8' },
  { name: 'детекторы краснеют на мутациях запретов', hash: 'd33533167436d1bd' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(import.meta.url, 'guard-list-nav.test.ts', SELF_SOURCE_SKELETON_HASH, SELF_SOURCE_ANCHORS);
