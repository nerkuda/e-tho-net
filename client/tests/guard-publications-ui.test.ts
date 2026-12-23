/**
 * Сторож UI подсистемы «Публикации» (0.11.1, задача a3cfc018; элемент
 * интерфейса 1eecd988, стандарт «Клиентский UI — только из дизайн-системы»).
 *
 * Правило: экран библиотеки (`screens/publications/**`) и карточка публикации
 * (`editor/publication-card.ts`) собираются ИЗ ФАСАДОВ `lib/ui` и `lib/dialog`:
 *
 * 1. **Не заводят собственных классов под роли `lib/ui`.** Словарные роли
 *    (кнопки `ui-btn*`, поля `ui-field*`, таблицы `ui-table*`, вкладки
 *    `ui-tab*`, состояния `ui-empty*`/`ui-state*`, чипы `ui-chip*`, сегменты
 *    `ui-segmented*`, выборы `ui-choice*`, бейджи `ui-badge*`, дерево
 *    `ui-tree*`) берутся только из фасадов; в код модулей их литералы не
 *    проникают — иначе элемент строится мимо фасада и расходится с
 *    дизайн-системой.
 * 2. **Вендор — только внутри `lib/ui`.** Голые `wa-*`/`vaadin-*` и импорты
 *    вендорских пакетов в этих модулях запрещены (дублирует общий сторож
 *    `guard-ui-facades`, но здесь с явным сообщением о подсистеме).
 * 3. **Диалоги — через `lib/dialog.ts`.** Самодельных окон (`dialog-box`) нет.
 *
 * Дополнительно проверяется положительный факт: списки библиотеки обновляются
 * инкрементально (`reconcileKeyed`) — без этого карточки/строки пересобирались
 * бы целиком (стандарт «Списки рендерятся инкрементально»).
 *
 * Сторож входит в обычный прогон `npm -w @etn/client test`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { assertGuardClean, selfSourceAnchorSuite } from './guard-helpers.js';

const CLIENT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RENDERER_ROOT = path.join(CLIENT_ROOT, 'src', 'renderer');

/** Файлы подсистемы «Публикации» (относительно рендерера). */
const PUBLICATIONS_SCOPE = (rel: string): boolean =>
  rel.startsWith('screens/publications/') || rel === 'editor/publication-card.ts';

/** Комментарий (JS/CSS) — упоминание в пояснении не является использованием. */
function isCommentLine(line: string): boolean {
  const trimmed = line.trimStart();
  return (
    trimmed.startsWith('//') ||
    trimmed.startsWith('*') ||
    trimmed.startsWith('/*') ||
    trimmed.startsWith('#')
  );
}

/** Литерал класса словарной роли `lib/ui`. */
const UI_ROLE_CLASS =
  /\bui-(?:btn|button|field|table|tab|empty|state|comment|popover|chip|segmented|choice|badge|tree|toggle|splitter)\b/;

/** Литерал имени вендорского custom element (`wa-button`, `vaadin-grid`). */
const VENDOR_ELEMENT = /['"`](?:wa|vaadin)-[a-z][\w-]*['"`]/;

/** Импорт вендорского пакета. */
const VENDOR_IMPORT =
  /(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)['"]@(?:awesome\.me\/webawesome|vaadin\/[\w-]+)/;

describe('guard: UI публикаций (a3cfc018)', () => {
  it('экраны публикаций не заводят собственных классов ролей lib/ui', () => {
    assertGuardClean(
      RENDERER_ROOT,
      [
        {
          name: 'no-ui-role-class-literals',
          description:
            'Модули «Публикаций» не содержат литералов классов ролей `lib/ui` ' +
            '(кнопки/поля/таблицы/вкладки/состояния/чипы/сегменты): ' +
            'соответствующие элементы строятся только фасадами `lib/ui`.',
          pattern: UI_ROLE_CLASS,
          include: PUBLICATIONS_SCOPE,
          allow: (_rel, line) => isCommentLine(line),
        },
      ],
    );
  });

  it('вендорские элементы и пакеты не проникают в модули публикаций', () => {
    assertGuardClean(
      RENDERER_ROOT,
      [
        {
          name: 'no-vendor-elements',
          description: 'Вендорские custom elements (`wa-*`/`vaadin-*`) в модулях «Публикаций» запрещены.',
          pattern: VENDOR_ELEMENT,
          include: PUBLICATIONS_SCOPE,
          allow: (_rel, line) => isCommentLine(line),
        },
        {
          name: 'no-vendor-imports',
          description: 'Вендорские пакеты импортируются только фасадами `lib/ui`.',
          filePattern: VENDOR_IMPORT,
          include: PUBLICATIONS_SCOPE,
        },
      ],
    );
  });

  it('диалоги публикаций идут через lib/dialog.ts, а не своим окном', () => {
    assertGuardClean(
      RENDERER_ROOT,
      [
        {
          name: 'no-own-dialog-box',
          description: 'Самодельное окно диалога (`dialog-box`) в модулях «Публикаций» запрещено.',
          pattern: /dialog-box/,
          include: PUBLICATIONS_SCOPE,
          allow: (_rel, line) => isCommentLine(line),
        },
      ],
    );
  });

  it('списки библиотеки обновляются инкрементально (reconcileKeyed)', () => {
    const source = fs.readFileSync(
      path.join(RENDERER_ROOT, 'screens', 'publications', 'publications.ts'),
      'utf8',
    );
    assert.ok(
      source.includes('reconcileKeyed'),
      'library lists must be reconciled incrementally with reconcileKeyed',
    );
    assert.ok(
      !source.includes('replaceChildren('),
      'library screen must not rebuild collections with replaceChildren',
    );
  });

  it('вид «список» — двухстрочные строки, без таблиц с колонками', () => {
    assertGuardClean(
      RENDERER_ROOT,
      [
        {
          name: 'no-custom-list-row-classes',
          description:
            'Строки «Списка» — двухстрочные записи `.pub-entry` на keyed-сверке ' +
            '(задача 55ee3c85); самодельные классы строк (`pub-row*`) запрещены.',
          pattern: /\bpub-row/,
          include: PUBLICATIONS_SCOPE,
          allow: (_rel, line) => isCommentLine(line),
        },
      ],
    );
    const source = fs.readFileSync(
      path.join(RENDERER_ROOT, 'screens', 'publications', 'publications.ts'),
      'utf8',
    );
    assert.ok(
      !source.includes('createTable'),
      'вид «список» больше не строится таблицей с колонками (прямое требование задачи 55ee3c85)',
    );
    assert.ok(
      source.includes('pub-entry'),
      'строки «Списка» — двухстрочные записи `.pub-entry`',
    );
  });

  it('оба вида — секции-группы и общий контроллер навигации', () => {
    const source = fs.readFileSync(
      path.join(RENDERER_ROOT, 'screens', 'publications', 'publications.ts'),
      'utf8',
    );
    assert.ok(source.includes('LIB_GROUP_CLASS'), 'секции обоих видов несут общий класс группы');
    assert.ok(
      source.includes('attachLibraryNav'),
      'клавиатурная навигация обоих видов — общий контроллер `library-nav.ts`',
    );
    assert.ok(source.includes('collapsedShelves'), 'свёрнутость полок — единое состояние обоих видов');
  });

  it('тулбар: у «Полки» иконка `+` и подсказки у кнопок', () => {
    const source = fs.readFileSync(
      path.join(RENDERER_ROOT, 'screens', 'publications', 'publications.ts'),
      'utf8',
    );
    assert.ok(
      source.includes("newShelfButton.prepend(svgIcon('plus'"),
      'у кнопки «Полка» иконка `+`, как у «+ Публикация»',
    );
    for (const key of ['publications.newShelfHint', 'publications.newHint', 'publications.sort.hint']) {
      assert.ok(source.includes(key), `подсказка ${key} обязана быть на кнопке тулбара`);
    }
  });

  it('карточку публикации импортирует только общая панель редактора (ADR eb687eea)', () => {
    assertGuardClean(
      RENDERER_ROOT,
      [
        {
          name: 'publication-card-only-from-editor',
          description:
            'Карточка публикации — третий EditorTarget общей панели: её модуль ' +
            '`editor/publication-card.ts` импортирует только `editor/editor.ts` ' +
            '(ADR eb687eea запрещает отдельный хост/панель карточки).',
          filePattern: /(?:from\s+|import\s*\(\s*)['"][^'"]*publication-card(?:\.js)?['"]/,
          allow: (rel) =>
            rel === 'editor/editor.ts' || rel.endsWith('editor/publication-card.ts'),
        },
      ],
    );
  });

  /**
   * Требования задачи b02ef1cf: список вложений в диалоге обложки — ТОЛЬКО
   * общий компонент списка (ADR fadf99e0), рецепт строит «Родительские мысли»
   * первым (дополнение C), а стройных «своих» обработчиков стрелок в карточке
   * нет (сторож guard-list-nav).
   *
   * Проверка — не по подстрокам «где-то в файле», а по ФАКТИЧЕСКОМУ
   * использованию в теле `openCoverDialog`: список создаётся фасадом
   * `createListNav` с контрактными аргументами (`entries`/`tokenOf`/`onActivate`)
   * и перерисовывается `reconcileKeyed` по ключу; рукописной обработки стрелок
   * в диалоге нет.
   */
  it('диалог обложки: список — общий компонент, рецепт — родительские мысли первыми', () => {
    const card = fs.readFileSync(
      path.join(RENDERER_ROOT, 'editor', 'publication-card.ts'),
      'utf8',
    );
    const dialog = card.slice(card.indexOf('async function openCoverDialog'));
    assert.ok(dialog.length > 0, 'тело openCoverDialog найдено');
    // Список вложений и его навигация живут в ОБЩЕМ компоненте выбора вложения
    // (задача 0f6c3e39) — второй такой список запрещён.
    const picker = fs.readFileSync(
      path.join(RENDERER_ROOT, 'editor', 'attachment-picker.ts'),
      'utf8',
    );
    // Список создаётся фасадом с контрактными аргументами.
    assert.match(
      picker,
      /createListNav<AttachmentPickerRow>\(listHost,\s*\{[\s\S]*?entries:\s*\(\)\s*=>\s*rows[\s\S]*?tokenOf:\s*\(row\)\s*=>\s*row\.key[\s\S]*?onActivate:/,
      'список вложений строится общим фасадом createListNav с entries/tokenOf/onActivate',
    );
    // Строки рисуются keyed-сверкой по ключу носителя, а не пересборкой.
    assert.match(
      picker,
      /reconcileKeyed\(listHost,\s*rows,\s*\{[\s\S]*?key:\s*\(row\)\s*=>\s*row\.key/,
      'строки списка рисуются keyed-сверкой reconcileKeyed по ключу',
    );
    // Никакой рукописной карты стрелок и клавиатуры в списке.
    for (const gone of ["'ArrowUp'", "'ArrowDown'", "'ArrowLeft'", "'ArrowRight'"]) {
      assert.ok(!picker.includes(gone), `в списке нет рукописной обработки ${gone}`);
    }
    assert.ok(
      !/addEventListener\(\s*['"]keydown['"]/.test(picker),
      'навигацию списка ведёт фасад, а не собственный keydown-обработчик',
    );
    // Диалог — через универсальный каркас выбора ресурса (задача d1a56d76),
    // который сам открывается общим `showDialog`; вкладки задаются его API.
    assert.ok(
      dialog.includes('createResourcePicker('),
      'диалог обложки — общий каркас выбора ресурса (createResourcePicker)',
    );
    assert.ok(
      dialog.includes('attachmentPickerSourceTab('),
      'вкладка «Вложения» обложки — общий компонент выбора вложения',
    );
    assert.ok(
      dialog.includes('tabs:'),
      'вкладки диалога обложки заданы API каркаса выбора ресурса',
    );
    // Облачка владельцев — общие КОМПОНЕНТЫ (замечание Б2 приёмки b02ef1cf):
    // мысль — общий облачок мысли (тип/оформление), публикация — lib/ui.
    assert.ok(
      dialog.includes('createThoughtCloud('),
      'владелец-мысль рисуется общим компонентом облачка мысли',
    );
    assert.ok(
      dialog.includes('createPublicationCloud('),
      'владелец-публикация рисуется компонентом lib/ui/publication-cloud',
    );
    assert.ok(
      dialog.includes('confirmDialog('),
      'удаление последнего владельца подтверждается общим диалогом confirmDialog',
    );
    assert.ok(
      !dialog.includes('pub-cover-cloud-kind'),
      'самодельных подписей вида владельца («мысль»/«публикация») нет',
    );

    // Рецепт заголовков — шестое место единого редактора (задача a0c071f8):
    // «Родительские мысли» стали строкой «Родители» с оператором «в иерархии»,
    // отдельного фасада-секции в модуле больше нет (ADR fc23f9c1).
    const recipe = fs.readFileSync(
      path.join(RENDERER_ROOT, 'screens', 'publications', 'recipe.ts'),
      'utf8',
    );
    assert.match(recipe, /buildFilterEditor\(\{/, 'рецепт собирается единым редактором отбора');
    assert.match(recipe, /profile: 'publications'/, 'профиль места — «публикации»');
    assert.ok(
      !recipe.includes('buildParentThoughtsSection'),
      'отдельного фасада «Родительские мысли» в рецепте нет — это строка дерева',
    );
  });

  /**
   * Облачко публикации — КОМПОНЕНТ `lib/ui` (замечание Б2 приёмки b02ef1cf):
   * прямые углы, всегда значок-книга, экспорт из barrel `lib/ui`. Единственное
   * место показа облачка публикации; самодельная разметка запрещена.
   */
  it('облачко публикации — компонент lib/ui с книгой и прямыми углами', () => {
    const cloud = fs.readFileSync(
      path.join(RENDERER_ROOT, 'lib', 'ui', 'publication-cloud.ts'),
      'utf8',
    );
    assert.ok(
      cloud.includes("svgIcon('value-publication'"),
      'значок облачка публикации — книга (value-publication)',
    );
    assert.ok(
      cloud.includes('createPublicationCloud'),
      'фасад createPublicationCloud объявлен в компоненте',
    );
    const css = fs.readFileSync(
      path.join(RENDERER_ROOT, 'lib', 'ui', 'publication-cloud.css'),
      'utf8',
    );
    assert.match(
      css,
      /\.ui-pub-cloud\s*\{[\s\S]*?border-radius:\s*0;/,
      'прямые углы облачка публикации',
    );
    const index = fs.readFileSync(path.join(RENDERER_ROOT, 'lib', 'ui', 'index.ts'), 'utf8');
    assert.ok(
      index.includes('createPublicationCloud'),
      'компонент экспортируется из barrel lib/ui',
    );
  });

  /**
   * Шестое место единого редактора — вкладка «Рецепты» редактора публикаций
   * (задача a0c071f8, ТП 3e97b648, ADR fc23f9c1). Прежде рецепт собирался
   * плоским легаси-конструктором секций (`lib/filter-form.ts`), и «Родительские
   * мысли» были отдельным фасадом; теперь их строку («Родители» + оператор
   * «в иерархии») строит ОБЩИЙ редактор. Модуль рецепта не держит ни спец-секций,
   * ни второго конструктора/парсера отбора — только профиль и данные места.
   */
  it('вкладка «Рецепты» собрана единым редактором, без спец-секций и своих копий (a0c071f8)', () => {
    const recipe = fs.readFileSync(
      path.join(RENDERER_ROOT, 'screens', 'publications', 'recipe.ts'),
      'utf8',
    );
    assert.match(recipe, /buildFilterEditor\(\{/, 'рецепт — место единого редактора отбора');
    assert.match(recipe, /profile: 'publications'/, 'профиль рецепта — «публикации»');
    // Маркеры прежнего плоского конструктора и его секций (ADR fc23f9c1:
    // отдельного контрола/парсера для бывшей спец-функции быть не должно).
    for (const gone of [
      'buildParentThoughtsSection',
      'buildKeywordsSection',
      'buildConditionsSection',
      'buildExtrasSection',
      'buildEntityChipSection',
      'buildFilterForm',
      'parentThoughtOptions',
      'syncParentChips',
    ]) {
      assert.ok(
        !recipe.includes(gone),
        `в рецепте не должно быть «${gone}» — соответствующая строка строится единым редактором`,
      );
    }
  });
});

/**
 * Поведенческие инварианты экрана, введённые ошибкой 28fbdb59 и задачей
 * 00160da1. Проверяются по исходнику: они связывают несколько модулей
 * (`model.ts` + `publications.ts` + общий фасад диалога) и легко откатываются
 * при рефакторинге, а полноценный DOM-прогон этих мест дорог.
 */
describe('guard: экран «Публикации» — пустое состояние, inline-rename, меню (28fbdb59, 00160da1)', () => {
  const SOURCE = fs.readFileSync(
    path.join(RENDERER_ROOT, 'screens', 'publications', 'publications.ts'),
    'utf8',
  );
  const MODEL = fs.readFileSync(
    path.join(RENDERER_ROOT, 'screens', 'publications', 'model.ts'),
    'utf8',
  );
  const slice = (from: string, to: string): string =>
    SOURCE.slice(SOURCE.indexOf(from), SOURCE.indexOf(to));

  it('глобальное пустое состояние — по предикату, а не по числу публикаций', () => {
    assert.ok(
      !SOURCE.includes('publications.length === 0'),
      'голое `publications.length === 0` больше не решает пустое состояние',
    );
    assert.ok(
      SOURCE.includes('publicationsEmptyKind'),
      'экран решает пустое состояние предикатом publicationsEmptyKind (полки видны при 0 публикаций)',
    );
    assert.ok(MODEL.includes('export function publicationsEmptyKind'));
  });

  it('inline-переименование полки: двойной клик, PATCH, без пункта меню «Переименовать»', () => {
    assert.ok(SOURCE.includes('dblclick'), 'имя полки открывает inline-правку по двойному клику');
    assert.ok(SOURCE.includes('nextShelfTitle'), 'итог rename нормализует nextShelfTitle');
    assert.ok(SOURCE.includes('updateShelf'), 'сохранение имени — PATCH updateShelf');
    const menu = slice('function openShelfMenu', 'function publicationBlockedLines');
    assert.ok(
      !menu.includes('publications.shelf.rename'),
      'из контекстного меню полки пункт «Переименовать полку» убран',
    );
  });

  it('удаление публикации и полки — общий фасад диалога + deletion-check', () => {
    assert.ok(SOURCE.includes('openEntityDeleteDialog'), 'удаление переиспользует общий диалог');
    assert.ok(!SOURCE.includes('confirmDialog'), 'своих confirm-окон удаления у экрана нет');
    assert.ok(
      SOURCE.includes('publications.deletionCheck') && SOURCE.includes('shelfDeletionCheck'),
      '«Удалить совсем» решается серверным deletion-check',
    );
    assert.ok(
      SOURCE.includes('etn.publications.purge') && SOURCE.includes('purgeShelf'),
      'есть физическое удаление публикации и полки',
    );
  });

  it('состав контекстного меню публикации: открыть/удалить/читать/экспортировать (b51dbca4)', () => {
    const menu = slice('function publicationMenuItems', 'function openShelfMenu');
    for (const key of [
      'publications.menu.open',
      'publications.menu.delete',
      'publications.menu.read',
      'publications.menu.export',
    ]) {
      assert.ok(menu.includes(key), `в меню публикации обязан быть пункт ${key}`);
    }
    // Управление полками переехало в настройки публикации, актуальность — в
    // редактор: пунктов «На полки» и «Неактуальна/Актуальна» в меню больше нет.
    for (const gone of [
      'publications.menu.shelves',
      'publications.menu.inactive',
      'publications.menu.active',
      'shelfToggle',
      'toggleActive',
    ]) {
      assert.ok(!menu.includes(gone), `из меню публикации убран пункт ${gone}`);
    }
  });

  it('клики по публикации: одиночный — карточка, двойной/Ctrl+Enter — чтение (b51dbca4)', () => {
    const cards = slice('function wireCardEvents', 'function wireEntryEvents');
    const entries = slice('function wireEntryEvents', 'function authorLine');
    for (const [name, body] of [
      ['карточка', cards],
      ['строка списка', entries],
    ] as const) {
      assert.match(body, /addEventListener\(['"]click['"],\s*\(\)\s*=>\s*void openPublicationCard/, `${name}: одиночный клик открывает карточку`);
      assert.match(body, /addEventListener\(['"]dblclick['"],\s*\(\)\s*=>\s*void openPublicationWorkspace/, `${name}: двойной клик открывает чтение`);
    }
    // Ctrl+Enter в навигации библиотеки ведёт в режим чтения.
    const nav = fs.readFileSync(
      path.join(RENDERER_ROOT, 'screens', 'publications', 'library-nav.ts'),
      'utf8',
    );
    assert.ok(nav.includes('onReadPublication'), 'библиотека умеет открывать публикацию на чтение');
    assert.ok(nav.includes('ctrlKey'), 'Ctrl+Enter обрабатывается в контроллере библиотеки');
  });

  it('сортировка передаётся в группировку в обоих видах', () => {
    const calls = SOURCE.match(/groupByShelves\(publications, shelves, viewState\.sort\)/g) ?? [];
    assert.ok(calls.length >= 2, 'оба вида (полки и список) сортируют публикации внутри полок');
  });
});

/**
 * Поведенческие инварианты рабочей области чтения, введённые задачей b51dbca4
 * (заголовок-кнопка, иконочный тулбар, сворачиваемые разделы, навигация тела
 * через общее ядро, Esc не закрывает). Проверяются по исходнику: это связка
 * нескольких модулей, а полноценный DOM-прогон дорог.
 */
describe('guard: рабочая область публикации — шапка, навигация, возврат (b51dbca4)', () => {
  const WS = fs.readFileSync(
    path.join(RENDERER_ROOT, 'screens', 'publications', 'workspace.ts'),
    'utf8',
  );

  it('шапка: иконочный тулбар и кликабельный заголовок, кнопки «Настройки» нет', () => {
    for (const key of [
      'publications.ws.collapseAll',
      'publications.ws.expandAll',
      'publications.ws.rebuild',
      'publications.ws.export',
      'publications.ws.openCard',
    ]) {
      assert.ok(WS.includes(key), `шапка использует строку ${key}`);
    }
    assert.ok(!WS.includes('publications.ws.settings'), 'кнопка «Настройки» из шапки убрана');
    assert.ok(
      /iconButton\(\{[\s\S]*?publications\.ws\.rebuild/.test(WS),
      '«Пересобрать» — иконочная кнопка с подсказкой',
    );
    assert.ok(
      /class: 'pub-ws-title'[\s\S]*?opts\.onOpenCard/.test(WS),
      'заголовок-кнопка открывает карточку публикации в панели редактора',
    );
  });

  it('разделы тела сворачиваются, набор свёрнутых общий с оглавлением', () => {
    assert.ok(WS.includes('setSectionCollapsed'), 'есть переключение свёрнутости раздела');
    assert.ok(WS.includes('setAllCollapsed'), 'тулбар сворачивает/разворачивает все разделы');
    assert.ok(
      WS.includes('documentBlocks(assembly, publication, collapsed)'),
      'тело документа учитывает свёрнутые разделы',
    );
    assert.ok(WS.includes('pub-doc-caret'), 'в заголовке раздела есть каретка-экспандер');
    assert.ok(WS.includes('pub-doc-collapsed'), 'свёрнутый раздел помечается классом');
  });

  it('навигация тела документа — через общий компонент списка, а не свой обработчик', () => {
    assert.match(
      WS,
      /from '\.\.\/\.\.\/lib\/ui\/list\.js'/,
      'тело документа использует общий компонент списка',
    );
    assert.ok(WS.includes('createListNav'), 'навигация тела строится на createListNav');
    // Своей КАРТЫ навигации стрелками в модуле нет: стрелки появляются только
    // как модификаторный хоткей сдвига блока Ctrl+Shift+↑/↓ (замечание 5
    // приёмки 5de0332d, по аналогии с упорядочиванием карты мыслей). После
    // перевода на диспетчер (задача 103d39f5) сочетание живёт в записи реестра,
    // а модуль объявляет только привязки и обработчик.
    const reorder = WS.slice(WS.indexOf('const onMoveBlock'), WS.lastIndexOf('defineKeyContext'));
    assert.ok(
      reorder.includes('ArrowUp') && reorder.includes('ArrowDown'),
      'хоткей сдвига — на стрелках',
    );
    assert.ok(
      WS.includes("binding('publicationDocument.moveBlockUp'") &&
        WS.includes("binding('publicationDocument.moveBlockDown'"),
      'обе стрелки — привязки записей реестра',
    );
    assert.ok(
      !WS.slice(0, WS.indexOf('const onMoveBlock')).includes("'ArrowUp'"),
      'до хоткея собственной карты стрелок в модуле нет',
    );
  });

  it('Esc просмотр не закрывает; возврат — Ctrl+Backspace (когда поля не правятся)', () => {
    const back = WS.slice(WS.indexOf('const onBack'), WS.lastIndexOf('defineKeyContext'));
    assert.ok(!WS.includes("key === 'Escape'"), 'Esc больше не закрывает просмотр');
    assert.ok(
      WS.includes("binding('publicationDocument.back'"),
      'Ctrl+Backspace объявлен привязкой',
    );
    assert.ok(back.includes('isEditingTarget'), 'Ctrl+Backspace молчит, когда правится поле');
    assert.ok(back.includes('isInsideDialog'), 'в открытом диалоге возврат не срабатывает');
  });
});

/* self-source-anchors:start */
/**
 * Якорь самопроверки: полный текст каждого верхнеуровневого `it(...)` удержан
 * `SELF_SOURCE_ANCHORS`, остальной код — хешем скелета `SELF_SOURCE_SKELETON_HASH`
 * (пересчёт — `npm run guard:anchors -- <путь файла>`, свежесть —
 * `guard-anchors-fresh.test.ts`, два взаимных якорных `it` — `selfSourceAnchorSuite`).
 */
const SELF_SOURCE_SKELETON_HASH = 'af2e110977cb5e2f';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'экраны публикаций не заводят собственных классов ролей lib/ui', hash: '9a74a5b716548f49' },
  { name: 'вендорские элементы и пакеты не проникают в модули публикаций', hash: '315a627d0a45bc2c' },
  { name: 'диалоги публикаций идут через lib/dialog.ts, а не своим окном', hash: '2f2fcec76ea0e8eb' },
  { name: 'списки библиотеки обновляются инкрементально (reconcileKeyed)', hash: 'a82ebe3fd5c078f5' },
  { name: 'вид «список» — двухстрочные строки, без таблиц с колонками', hash: 'bc0efbd62112534c' },
  { name: 'оба вида — секции-группы и общий контроллер навигации', hash: '0828e6e28db51e24' },
  { name: 'тулбар: у «Полки» иконка `+` и подсказки у кнопок', hash: '3e1a804f5d8c4869' },
  { name: 'карточку публикации импортирует только общая панель редактора (ADR eb687eea)', hash: '6da9e62df691013a' },
  { name: 'диалог обложки: список — общий компонент, рецепт — родительские мысли первыми', hash: 'ce18b3926b46b293' },
  { name: 'облачко публикации — компонент lib/ui с книгой и прямыми углами', hash: 'eeb4cb3e10fa8eb3' },
  { name: 'вкладка «Рецепты» собрана единым редактором, без спец-секций и своих копий (a0c071f8)', hash: '2ff92581e1bbe66e' },
  { name: 'глобальное пустое состояние — по предикату, а не по числу публикаций', hash: '860f9c87e3ab05c3' },
  { name: 'inline-переименование полки: двойной клик, PATCH, без пункта меню «Переименовать»', hash: '544fc400b475cbe7' },
  { name: 'удаление публикации и полки — общий фасад диалога + deletion-check', hash: '1245a2956da7ae72' },
  { name: 'состав контекстного меню публикации: открыть/удалить/читать/экспортировать (b51dbca4)', hash: '2485ac50c79511ae' },
  { name: 'клики по публикации: одиночный — карточка, двойной/Ctrl+Enter — чтение (b51dbca4)', hash: 'c06d2e2efb105df4' },
  { name: 'сортировка передаётся в группировку в обоих видах', hash: 'eebb34bdc677258e' },
  { name: 'шапка: иконочный тулбар и кликабельный заголовок, кнопки «Настройки» нет', hash: 'fb94a63806772d51' },
  { name: 'разделы тела сворачиваются, набор свёрнутых общий с оглавлением', hash: '1b55224512bc552c' },
  { name: 'навигация тела документа — через общий компонент списка, а не свой обработчик', hash: '1cf414af75cdce7e' },
  { name: 'Esc просмотр не закрывает; возврат — Ctrl+Backspace (когда поля не правятся)', hash: '63bdb4d50f0926eb' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(import.meta.url, 'guard-publications-ui.test.ts', SELF_SOURCE_SKELETON_HASH, SELF_SOURCE_ANCHORS);
