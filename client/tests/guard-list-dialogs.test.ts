/**
 * Сторож единых правил диалогов-списков (требование 11ddd910 «Единые правила
 * диалогов-списков», задача 1362e632 «Диалоги-списки по единым правилам»,
 * партия 1: «Типы мыслей», «Типы связей», «Свойства»).
 *
 * Проверяет СТРУКТУРУ диалогов-списков партии 1 по правилам требования:
 *  1. поиск — первая строка диалога, плейсхолдер из словаря (`actions.search`);
 *  2. строка управления под поиском, над списком; «Изменить»/«Удалить»/
 *     «Копировать» действуют на текущую строку и гаснут без неё;
 *  3. футер — только кнопки решения (Отмена/Выбрать/Применить и закрыть/Закрыть);
 *  4. sticky-заголовок колонок дерева (таблица — Vaadin Grid, сторож
 *     `guard-ui-tables`);
 *  6. семантика клика: у СПИСКА (не пикера) редактор строки подключён через
 *     `onDblActivate`, а у ПИКЕРА одиночного значения (есть «Выбрать»)
 *     `onDblActivate` НЕ задаётся — двойной клик подтверждает выбор, как Enter
 *     (ошибка 03f63297; юнит-тесты DOM-шимы — `ui-tree-click-semantics.test.ts`);
 *  7. после записи список позиционируется на новой строке (`revealRow`/
 *     `selectRow`).
 *
 * Партия 2 (тот же сторож): «Корзина» (trash.ts), «Сохранённые отборы»
 * (lib/saved-filter-bar.ts), admin-таблицы (admin/admin.ts). Слои — не
 * диалог-список, а меню (`screens/layers.ts`): правила к нему не применимы,
 * это зафиксировано отдельной проверкой-allow-краем.
 *
 * Кликовую семантику и позиционирование на shim проверяют юнит-тесты; здесь —
 * исходная структура, которую иначе не поймать. Сторож входит в обычный
 * прогон `npm -w @etn/client test`.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { collectViolations, listSourceFiles, type GuardRule, selfSourceAnchorSuite } from './guard-helpers.js';

const CLIENT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RENDERER_ROOT = path.join(CLIENT_ROOT, 'src', 'renderer');

/** Исходник файла рендерера. */
function source(rel: string): string {
  return fs.readFileSync(path.join(RENDERER_ROOT, ...rel.split('/')), 'utf8');
}

/** Тело функции/секции: от маркера начала до маркера конца (конец не входит). */
function section(src: string, startMarker: string, endMarker: string): string {
  const start = src.indexOf(startMarker);
  assert.ok(start >= 0, `маркер начала не найден: ${startMarker}`);
  const end = src.indexOf(endMarker, start + startMarker.length);
  return end < 0 ? src.slice(start) : src.slice(start, end);
}

/**
 * Секция панели «Типы мыслей» (type-manager.ts). До 0.10.2 список был
 * отдельным диалогом `showThoughtTypesDialog`; задача 979761cd вынесла тело в
 * панель объединённого диалога каталога — правила 1–7 требования 11ddd910
 * предъявляются к самой панели, а не к оболочке диалога.
 */
function thoughtTypesDialog(): string {
  return section(
    source('screens/type-manager.ts'),
    'export function buildThoughtTypesPanel(): CataloguePanel {',
    '// Parent picker',
  );
}

/** Секция панели «Типы связей» (property-manager.ts) — правило то же. */
function linkTypesDialog(): string {
  return section(
    source('screens/property-manager.ts'),
    'export function buildLinkTypesPanel(): CataloguePanel {',
    '\0', // панель замыкает файл
  );
}

/** Секция общего списка свойств (property-list.ts). */
function propertyList(): string {
  return section(
    source('lib/property-list.ts'),
    'export function buildPropertyList(opts: {',
    '\0', // до конца файла
  );
}

/** Панель «Свойства» — потребитель списка (property-manager.ts), до 0.10.2
 *  отдельный диалог `showPropertyManagerDialog`. */
function propertyManagerDialog(): string {
  return section(
    source('screens/property-manager.ts'),
    'export function buildPropertiesPanel(opts: { errorLine: FooterErrorLine }): CataloguePanel {',
    '\n  // Realtime:',
  );
}

/** Диалог «Корзина» (trash.ts) — партия 2. */
function trashDialog(): string {
  return section(source('trash.ts'), 'export async function openTrashDialog(', '\0');
}

/** Диалог сохранённых отборов (lib/saved-filter-bar.ts) — партия 2. */
function savedFilterDialog(): string {
  return section(source('lib/saved-filter-bar.ts'), 'export function openSavedFilterDialog(', '\0');
}

/** Вкладка «Участники» admin-панели (admin/admin.ts) — партия 2. */
function adminUsersTab(): string {
  return section(
    source('admin/admin.ts'),
    'async function renderUsers(',
    '/** The add-user form under the table. */',
  );
}

/** Вкладка «Сети» admin-панели (admin/admin.ts) — партия 2. */
function adminNetworksTab(): string {
  return section(
    source('admin/admin.ts'),
    'async function renderNetworks(',
    '/** Удаляет сеть после подтверждения',
  );
}

/** Вкладка «Аудит» admin-панели (admin/admin.ts) — партия 2. */
function adminAuditTab(): string {
  return section(source('admin/admin.ts'), 'function renderAudit(', '\0');
}

/** Кнопки решения футера — белый список требования (правило 3). */
const DECISION_LABELS = [
  "t('actions.cancel')",
  "t('actions.select')",
  "t('actions.apply')",
  "t('actions.applyClose')",
  "t('actions.close')",
  "t('actions.confirm')",
];

/** Вытягивает `label: …` из массива `buttons: [ … ]` секции. */
function footerLabels(sectionSrc: string): string[] {
  const labels: string[] = [];
  for (const match of sectionSrc.matchAll(/buttons:\s*\[([\s\S]*?)\]\s*,/g)) {
    const body = match[1] ?? '';
    for (const label of body.matchAll(/label:\s*([^,}]+)/g)) {
      const text = label[1];
      if (text !== undefined) labels.push(text.trim());
    }
  }
  return labels;
}

describe('guard: единые правила диалогов-списков (11ddd910, партия 1)', () => {
  it('R1: поиск — первая строка диалога, плейсхолдер из словаря', () => {
    for (const [name, src, layout] of [
      ['Типы мыслей', thoughtTypesDialog(), 'body.append(searchRow, toolbar, tableWrap)'],
      ['Типы связей', linkTypesDialog(), 'body.append(searchRow, toolbar, tableWrap)'],
      ['Свойства', propertyList(), 'root.append(searchRow'],
    ] as const) {
      assert.ok(
        src.includes("t('actions.search')"),
        `${name}: плейсхолдер поиска обязан приходить из словаря (actions.search)`,
      );
      assert.ok(
        src.includes(layout),
        `${name}: поиск обязан идти первой строкой перед строкой управления и списком`,
      );
      assert.ok(
        !/searchInput\.placeholder\s*=\s*['"]/.test(src),
        `${name}: плейсхолдер поиска не задаётся литералом`,
      );
    }
  });

  it('R2: строка управления под поиском; кнопки текущей строки гаснут без неё', () => {
    for (const [name, src] of [
      ['Типы мыслей', thoughtTypesDialog()],
      ['Типы связей', linkTypesDialog()],
      ['Свойства', propertyList()],
    ] as const) {
      assert.ok(src.includes("t('listActions.edit')"), `${name}: нет кнопки «Изменить»`);
      assert.ok(src.includes("t('listActions.copy')"), `${name}: нет кнопки «Копировать»`);
      assert.ok(
        src.includes('function updateButtons()'),
        `${name}: состояние кнопок управления не привязано к текущей строке`,
      );
      assert.ok(
        src.includes('editBtn.disabled ='),
        `${name}: кнопка «Изменить» не гаснет без текущей строки`,
      );
    }
    // «Удалить» — только там, где удаление допустимо (в «Типах связей» его нет
    // по требованию 09f692ff: путь удаления лежит через список «Свойства»).
    assert.ok(
      thoughtTypesDialog().includes("t('actions.delete')"),
      'Типы мыслей: нет кнопки «Удалить»',
    );
    assert.ok(propertyList().includes("t('actions.delete')"), 'Свойства: нет кнопки «Удалить»');
    assert.ok(
      !linkTypesDialog().includes("t('listActions.deleteHint')"),
      'Типы связей: кнопки «Удалить» быть не должно (требование 09f692ff)',
    );
  });

  it('R3: футер объединённого диалога-списка — только кнопки решения', () => {
    // С 0.10.2 (задача 979761cd) у трёх списков один общий футер — он живёт в
    // оболочке объединённого диалога (`screens/type-catalogue.ts`), панели
    // футер не несут.
    const labels = footerLabels(source('screens/type-catalogue.ts'));
    assert.ok(labels.length > 0, 'объединённый диалог: в футере нет кнопок');
    for (const label of labels) {
      assert.ok(
        DECISION_LABELS.includes(label),
        `объединённый диалог: в футере недопустимая кнопка «${label}» — правило 3 требования 11ddd910`,
      );
    }
    assert.match(
      source('screens/type-catalogue.ts'),
      /buttons:\s*\[\{\s*label:\s*t\('actions\.close'\),\s*primary:\s*true\s*\}\]/,
      'объединённый диалог: футер — только «Закрыть»',
    );
  });

  it('R4: заголовок колонок дерева закреплён (sticky), таблица — фасад Vaadin Grid', () => {
    const css = source('lib/ui/tree.css');
    const start = css.indexOf('.ui-tree-head {');
    assert.ok(start >= 0, 'в tree.css нет правила .ui-tree-head');
    const body = css.slice(css.indexOf('{', start), css.indexOf('}', start));
    assert.match(body, /position:\s*sticky/, 'заголовок дерева не закреплён (правило 4)');
    assert.match(
      body,
      /background:\s*var\(--table-header-bg\)/,
      'под закреплённым заголовком просвечивают строки / фон шапки не из токена',
    );
    // Список «Свойства» рисует табличный фасад (сторож guard-ui-tables
    // запрещает самодельные таблицы) — заголовок грида закрепляет вендор.
    assert.ok(
      propertyList().includes('createTable<'),
      'Свойства: список обязан рисоваться фасадом lib/ui/table',
    );
  });

  it('R6: редактор строки подключён двойным кликом, а не одиночным', () => {
    assert.match(
      thoughtTypesDialog(),
      /onDblActivate:\s*\(item\) => showThoughtTypeEditor/,
      'Типы мыслей: редактор строки не подключён на двойной клик',
    );
    assert.match(
      linkTypesDialog(),
      /onDblActivate:[\s\S]{0,120}openPropertyManagerEditor/,
      'Типы связей: редактор строки не подключён на двойной клик',
    );
  });

  it('R7: после записи список позиционируется на новой строке', () => {
    assert.ok(
      thoughtTypesDialog().includes('tree.revealRow(currentRowId)'),
      'Типы мыслей: нет позиционирования на записанной строке (revealRow)',
    );
    assert.ok(
      linkTypesDialog().includes('pendingCurrentPropertyId') &&
        linkTypesDialog().includes('tree.revealRow('),
      'Типы связей: созданное свойство не становится текущей строкой',
    );
    const manager = source('screens/property-manager.ts');
    assert.ok(
      manager.includes('pendingSelectId') && propertyManagerDialog().includes('list.selectRow'),
      'Свойства: созданное свойство не становится текущей строкой',
    );
  });

  it('R8: команды над строкой — в контекстном меню строки, без построчных крестиков', () => {
    // Каркас дерева умеет контекстное меню строки (правило 8 требования).
    const treeSrc = source('lib/ui/tree.ts');
    assert.ok(treeSrc.includes('rowMenu'), 'lib/ui/tree: нет пунктов меню строки (rowMenu)');
    assert.ok(
      treeSrc.includes("addEventListener('contextmenu'"),
      'lib/ui/tree: строки без контекстного меню',
    );

    // «Типы мыслей»: построчная колонка действий с крестиком удалена, меню есть.
    const tt = thoughtTypesDialog();
    assert.ok(!tt.includes('type-row-actions'), 'Типы мыслей: в строке остался крестик удаления');
    assert.ok(!/label:\s*'✕'/.test(tt), 'Типы мыслей: построчная кнопка удаления в строке');
    assert.ok(tt.includes('rowMenu:'), 'Типы мыслей: строки без контекстного меню');
    assert.ok(tt.includes("t('listActions.copy')"), 'Типы мыслей: в меню строки нет «Копировать»');

    // «Типы связей»: меню строки есть; удаления в диалоге нет (требование 09f692ff).
    const lt = linkTypesDialog();
    assert.ok(lt.includes('rowMenu:'), 'Типы связей: строки без контекстного меню');

    // Корзина: колонка действий удалена, меню строки есть.
    const trash = trashDialog();
    assert.ok(!trash.includes('trash-actions'), 'Корзина: в строке остались построчные кнопки');
    assert.ok(!trash.includes('buildActions'), 'Корзина: построчная колонка действий не удалена');
    assert.ok(trash.includes('rowMenu:'), 'Корзина: строки без контекстного меню');

    // Список «Свойства»: меню строки с «Копировать».
    const pl = propertyList();
    assert.ok(pl.includes('rowMenu:'), 'Свойства: строки без контекстного меню');
    assert.ok(pl.includes("t('listActions.copy')"), 'Свойства: в меню строки нет «Копировать»');
  });

  it('R6b: пикер подтверждает выбор двойным кликом и Enter через общий фасад', () => {
    // Фасад дерева: без `onDblActivate` список — пикер, и двойной клик
    // подтверждает выбор (`onActivate`), как Enter (ошибка d1a009fa).
    assert.ok(
      source('lib/ui/tree.ts').includes('(options.onDblActivate ?? options.onActivate)'),
      'lib/ui/tree: двойной клик пикера не подтверждает выбор (нет фолбэка на onActivate)',
    );
    // Фасад таблицы: без `onDblActivate` двойной клик равен Enter (`activate`).
    assert.ok(
      source('lib/ui/table.ts').includes('spec.onDblActivate !== undefined'),
      'lib/ui/table: потерян фолбэк двойного клика на onActivate',
    );
    // Одиночный пикер сущностей: подтверждение кнопкой «Выбрать».
    const picker = source('lib/entity-picker.ts');
    assert.ok(
      picker.includes("t('actions.select')") && picker.includes('tree.getCurrentId()'),
      'entity-picker: у одиночного пикера нет кнопки «Выбрать» (правило 6)',
    );
  });

  it('R9: размер диалога-списка задан ролью и стабилен (fixedHeight)', () => {
    for (const [name, src] of [
      ['Типы мыслей', thoughtTypesDialog()],
      ['Типы связей', linkTypesDialog()],
      ['Свойства', propertyList()],
      ['Корзина', trashDialog()],
      ['Сохранённые отборы', savedFilterDialog()],
    ] as const) {
      assert.ok(
        src.includes('list-dialog-body'),
        `${name}: тело диалога-списка без раскладки .list-dialog-body`,
      );
    }
    const css = source('styles/dialogs.css');
    assert.match(
      css,
      /\.list-dialog-body\s*\{[^}]*display:\s*flex/s,
      'нет раскладки .list-dialog-body',
    );
    assert.match(
      css,
      /\.list-dialog-body\s*\{[^}]*gap:\s*var\(--space-\d\)/s,
      'нет отступов между шапкой и списком (правило 8)',
    );
    assert.match(
      css,
      /\.list-dialog-body\s+\.admin-table-wrap[^{]*\{[^}]*flex:\s*1 1 auto/s,
      'область списка не тянется на высоту тела (правило 9)',
    );
  });

  it('R9b: ТЕЛО диалога-списка само несёт .list-dialog-body (пустоты под списком нет)', () => {
    // Дыра 1902a115: класс `.list-dialog-body` стоял на ВЛОЖЕННОЙ обёртке, её
    // `height:100%` не разрешался от авто-высоты родителя — обёртка списка не
    // тянулась, под таблицей оставалась пустота. Элемент, отданный в
    // `showDialog({ body })`, обязан нести раскладку сам (прямой ребёнок
    // `.dialog-body` с определённой высотой роли). Проверка «класс где-то в
    // файле есть» (R9) эту дыру не ловит — тело может быть вложено.
    const cases: Array<[string, string]> = [
      ['Типы мыслей', thoughtTypesDialog()],
      ['Типы связей', linkTypesDialog()],
      ['Свойства', propertyManagerDialog()],
      ['Корзина', trashDialog()],
      ['Сохранённые отборы', savedFilterDialog()],
      ['Пикер сущностей', source('lib/entity-picker.ts')],
    ];
    for (const [name, src] of cases) {
      assert.match(
        src,
        /const body = div\('[^']*list-dialog-body[^']*'\)/,
        `${name}: тело диалога-списка не несёт раскладку .list-dialog-body — ` +
          'список не растянется, под ним останется пустота (правило 9, ошибка 1902a115)',
      );
    }
    assert.match(
      source('admin/admin.ts'),
      /const host = div\('[^']*list-dialog-body[^']*'\)/,
      'admin: панель-список без раскладки .list-dialog-body на своём хосте (правило 9)',
    );
  });

  it('R13: смена текущей строки не сдвигает прокрутку списка (85dea121)', () => {
    // Подсветка текущей строки перекрашивается лёгкой перегенерацией частей
    // видимых ячеек, БЕЗ clearCache: тот сбрасывал данные и прокрутку и
    // «подбрасывал» кликнутую строку вверх (ошибка 85dea121). clearCache у
    // сетки остаётся только у смены НАБОРА строк (`setItems`).
    const grid = source('lib/ui/table-grid.ts');
    const setActive = section(
      grid,
      'setActive(row: unknown | null): void {',
      '},\n    setSelected',
    );
    assert.ok(
      setActive.includes('generateCellPartNames'),
      'lib/ui/table-grid: смена текущей строки обязана перегенерировать ' +
        'part-имена видимых ячеек (generateCellPartNames), иначе подсветка не обновится',
    );
    assert.ok(
      !setActive.includes('grid.clearCache'),
      'lib/ui/table-grid: setActive не вызывает clearCache — тот сбрасывал данные ' +
        'и прокрутку (ошибка 85dea121)',
    );

    const table = source('lib/ui/table.ts');
    // Указатель (клик/меню/двойной клик) НЕ позиционирует список: строка уже
    // под курсором, видимая часть не должна двигаться.
    const pointer = section(table, 'adapter.onRowClick((index)', 'adapter.onSortRequest');
    assert.ok(
      !pointer.includes('scrollToRow'),
      'lib/ui/table: клик/меню строки не должны прокручивать список (правило 13)',
    );
    // Клавиатура — явное действие: строку подводим к видимой (минимально).
    assert.match(
      table,
      /applyCurrent\(target, true, true\)/,
      'lib/ui/table: клавиатурная навигация обязана подводить текущую строку к видимой',
    );
  });

  it('правило о плейсхолдере краснеет на умышленной копии', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-guard-list-dialogs-'));
    try {
      fs.writeFileSync(
        path.join(dir, 'screen.ts'),
        "searchInput.placeholder = 'Поиск по имени…';\n",
        'utf8',
      );
      const rules: GuardRule[] = [
        {
          name: 'no-literal-search-placeholder',
          description:
            'Плейсхолдер горячего поиска диалога-списка задаётся словарём ' +
            "(t('actions.search')), литералы запрещены (требование 11ddd910, правило 1).",
          pattern: /searchInput\.placeholder\s*=\s*['"]/,
        },
      ];
      const violations = collectViolations(dir, rules, { extensions: ['.ts'] });
      assert.ok(
        violations.some((v) => v.rule === 'no-literal-search-placeholder'),
        'литеральный плейсхолдер обязан попадать в нарушение',
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('guard: единые правила диалогов-списков (11ddd910, партия 2)', () => {
  it('R1: поиск — первая строка над списком, плейсхолдер из словаря', () => {
    for (const [name, src, layout] of [
      ['Корзина', trashDialog(), 'trashContent.append(searchRow, toolbar, listHost)'],
      ['Сохранённые отборы', savedFilterDialog(), 'body.append(search, toolbar, listHost)'],
    ] as const) {
      assert.ok(
        src.includes("t('actions.search')"),
        `${name}: плейсхолдер поиска обязан приходить из словаря (actions.search)`,
      );
      assert.ok(
        src.includes(layout),
        `${name}: поиск обязан идти первой строкой перед управлением и списком`,
      );
    }
    // Корзина с 0.13.3 — док-раскладка (задача d23279f6): тело-список несёт
    // `.trash-main` (flex-row), а поиск/тулбар/список живут в правой колонке
    // `.trash-content`; при закрытой док-панели она занимает всю ширину.
    const trash = trashDialog();
    assert.ok(
      trash.includes('body.append(trashMain)'),
      'Корзина: тело диалога-списка не собирает док-раскладку .trash-main',
    );
    assert.ok(
      trash.includes('trashContent.append(searchRow, toolbar, listHost)'),
      'Корзина: поиск/тулбар/список не собраны в правой колонке дока',
    );
    assert.match(
      source('styles/dialogs.css'),
      /\.trash-main\s*\{[^}]*display:\s*flex/s,
      'Корзина: нет flex-раскладки док-панели (.trash-main)',
    );
    assert.match(
      source('styles/dialogs.css'),
      /\.trash-content\s*\{[^}]*min-width:\s*0/s,
      'Корзина: правая колонка дока без min-width: 0 (грабли f2a047ee)',
    );
    // admin: общий хелпер строки поиска и подключение его в первой строке
    // каждой вкладки (правило 1).
    const admin = source('admin/admin.ts');
    assert.ok(
      admin.includes('function adminSearchRow()') &&
        admin.includes("input.placeholder = t('actions.search')"),
      'admin: нет общей строки поиска с плейсхолдером из словаря',
    );
    for (const [name, tab] of [
      ['Участники', adminUsersTab()],
      ['Сети', adminNetworksTab()],
      ['Аудит', adminAuditTab()],
    ] as const) {
      assert.ok(
        tab.includes('adminSearchRow()'),
        `admin/${name}: таблица без строки поиска (правило 1)`,
      );
      assert.ok(
        tab.includes("searchInput.addEventListener('input'"),
        `admin/${name}: поиск не фильтрует список`,
      );
    }
  });

  it('R2: строка управления над списком; кнопки действуют на текущую строку', () => {
    const trash = trashDialog();
    assert.ok(trash.includes('type-list-toolbar trash-toolbar'), 'Корзина: нет строки управления');
    assert.ok(trash.includes("t('trash.action.restore')"), 'Корзина: нет «Вернуть из корзины»');
    assert.ok(trash.includes("t('actions.deleteForever')"), 'Корзина: нет «Удалить совсем»');
    assert.ok(
      trash.includes('function updateButtons()'),
      'Корзина: состояние кнопок не привязано к текущей строке',
    );
    assert.ok(
      trash.includes('deleteBtn.disabled = row === null || row.blocked'),
      'Корзина: «Удалить совсем» не гаснет без строки / у заблокированной',
    );

    const sfd = savedFilterDialog();
    assert.ok(sfd.includes('type-list-toolbar sfd-toolbar'), 'Отборы: нет строки управления');
    for (const key of ['listActions.edit', 'listActions.copy']) {
      assert.ok(sfd.includes(`t('${key}')`), `Отборы: нет кнопки «${key}»`);
    }
    assert.ok(sfd.includes("t('actions.delete')"), 'Отборы: нет кнопки «Удалить»');
    assert.ok(
      sfd.includes('editBtn.disabled = !has'),
      'Отборы: кнопки управления не гаснут без текущей строки',
    );

    const admin = source('admin/admin.ts');
    assert.ok(admin.includes('function adminToolbar()'), 'admin: нет строки управления');
    assert.ok(
      admin.includes("t('admin.user.key')") && admin.includes("t('admin.network.delete')"),
      'admin: нет кнопок управления текущей строкой',
    );
    assert.ok(
      adminUsersTab().includes('table.getCurrent()?.row'),
      'admin/Участники: действия не по текущей строке',
    );
    assert.ok(
      adminNetworksTab().includes('table.getCurrent()?.row'),
      'admin/Сети: действия не по текущей строке',
    );
    // Журнал аудита — только чтение: над текущей строкой производить нечего,
    // поэтому строки управления у него нет (allow-край правила 2).
    assert.ok(
      !adminAuditTab().includes('adminToolbar()'),
      'admin/Аудит: журнал только для чтения — строки управления быть не должно',
    );
  });

  it('R3: футер диалогов-списков — только кнопки решения', () => {
    assert.match(
      trashDialog(),
      /buttons: \[\{ label: t\('actions\.close'\), primary: true \}\]/,
      'Корзина: футер — только «Закрыть» (массовая очистка ушла в управление)',
    );
    const sfd = savedFilterDialog();
    const labels = footerLabels(sfd);
    assert.ok(labels.length > 0, 'Отборы: в футере нет кнопок');
    for (const label of labels) {
      assert.ok(
        DECISION_LABELS.includes(label),
        `Отборы: в футере недопустимая кнопка «${label}» — правило 3 требования 11ddd910`,
      );
    }
    assert.ok(sfd.includes("t('actions.select')"), 'Отборы: нет решения «Выбрать»');
    assert.match(
      source('admin/admin.ts'),
      /buttons: \[\{ label: t\('actions\.close'\), primary: true \}\]/,
      'admin: футер панели — только «Закрыть»',
    );
  });

  it('R6: двойной клик/Enter — действие активации списка; у корзины это панель использования', () => {
    // Правило 6 по умолчанию — редактор строки. У корзины элемент-спецификация
    // (35e580d4, дополнение 0.13.3 к 11ddd910) задаёт своё действие: двойной
    // клик и Enter открывают панель использования, не закрывая корзину.
    // Фасад таблицы разводит события — обязаны быть заданы ОБА обработчика.
    assert.match(
      trashDialog(),
      /onDblActivate: \(row\) => openDockUsage\(row\)/,
      'Корзина: двойной клик не открывает панель использования',
    );
    assert.match(
      trashDialog(),
      /onActivate: \(row\) => openDockUsage\(row\)/,
      'Корзина: Enter не открывает панель использования',
    );
    assert.ok(
      !trashDialog().includes('openThoughtInEditor') && !trashDialog().includes('openLinkInEditor'),
      'Корзина: двойной клик не должен открывать редактор (исключение из правила 6)',
    );
    // Отборы — ПИКЕР одиночного значения (есть кнопка «Выбрать»): по правилу 6
    // требования 11ddd910 редактор на двойной клик НЕ вешается, иначе двойной
    // клик не подтверждает выбор (ошибка 03f63297). Переименование — кнопкой
    // «Изменить» и командой меню строки.
    assert.ok(
      !/onDblActivate\s*:/.test(savedFilterDialog()),
      'Отборы: пикер не должен задавать onDblActivate — двойной клик подтверждает выбор',
    );
    assert.ok(
      savedFilterDialog().includes("menuAction(t('savedFilters.menu.rename')"),
      'Отборы: переименование доступно командой меню строки',
    );
  });

  it('R7: после создания копии отбора список позиционируется на новой записи', () => {
    const sfd = savedFilterDialog();
    assert.ok(
      sfd.includes('pendingCurrentId = id'),
      'Отборы: созданная копия не становится целью позиционирования (правило 7)',
    );
    assert.ok(
      sfd.includes('table.setCurrent('),
      'Отборы: текущая строка/позиционирование не выставляются фасадом',
    );
  });

  it('Слои: списка-диалога нет — выбор слоя это меню (allow-край)', () => {
    // Диалога-СПИСКА слоёв в клиенте нет: слои выбираются меню «Основа»
    // (`showMenuAt`), а не диалогом-списком. Правила 1–7 к меню не применимы;
    // если однажды диалог-список слоёв появится — его обязан поймать этот ассерт.
    const layers = source('screens/layers.ts');
    assert.ok(layers.includes('showMenuAt('), 'Слои: выбор слоя обязан оставаться меню');
    assert.ok(
      !layers.includes('createTable<') && !layers.includes('createTree<'),
      'Слои: диалога-списка быть не должно (иначе он обязан идти по правилам 1–7)',
    );
  });

  it('правило о подписи кнопки управления краснеет на литерале', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-guard-list-dialogs-p2-'));
    try {
      fs.writeFileSync(
        path.join(dir, 'screen.ts'),
        "const b = uiButton({ label: 'Удалить', role: 'secondary', onClick: () => undefined });\n",
        'utf8',
      );
      const rules: GuardRule[] = [
        {
          name: 'list-action-label-from-dictionary',
          description:
            'Подписи кнопок строки управления диалога-списка берутся из словаря ' +
            "(t('…')), литералы запрещены (требование 11ddd910, правило 2).",
          pattern: /uiButton\(\{[^}]*label:\s*['"][^'"]*['"]/,
        },
      ];
      const violations = collectViolations(dir, rules, { extensions: ['.ts'] });
      assert.ok(
        violations.some((v) => v.rule === 'list-action-label-from-dictionary'),
        'литеральная подпись кнопки управления обязана попадать в нарушение',
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// Ревизия всех диалогов и панелей (задача 76cd9cf3, 0.9.1): полный перечень
// мест вместо выборочных проверок — новый экран не может «молча выпасть».
// ---------------------------------------------------------------------------

/**
 * Полный перечень модулей рендерера, открывающих модальный диалог вызовом
 * `showDialog(` (сам каркас `lib/dialog.ts` не в счёт — он объявляет функцию).
 * Новый диалог обязан быть добавлен сюда вместе с классификацией: диалог-список
 * — в {@link LIST_DIALOG_FILES}, иначе достаточно записи в этом перечне. Так
 * ревизия фиксирует ВСЕ места, а сторож краснеет на неучтённом новом диалоге.
 */
const DIALOG_FILES = new Set([
  'admin/admin.ts',
  'canvas/add-dialog.ts',
  'editor/attachments.ts',
  // Пикер «(+) Добавить свойство» вкладки «Свойства» (0.14.1, задача
  // 626b29bd): общий список property-list в режиме picker + «Создать новое…».
  'editor/properties.ts',
  'editor/publication-card.ts',
  // Универсальный диалог выбора ресурса (задача d1a56d76): единый каркас
  // вкладок-источников, на котором собраны пикер иконки (icon-dialog, теперь
  // адаптер без своего showDialog) и диалог обложки публикации.
  'editor/resource-picker.ts',
  // `editor/wiki-link.ts` в перечне больше нет: ссылка на «Структурах» всегда
  // открывает мысль в редакторе, диалог «переключиться на карту мыслей?»
  // удалён (ошибка 4c2fe9b0).
  'editor/style-dialog.ts',
  'import-export/export-dialog.ts',
  'import-export/import-dialog.ts',
  // Блокирующий диалог прогресса импорта `.etnx` (задача 423a4288, Q17
  // техпроекта 6d4161de-1751-4a9a-992d-4042c55c07e1): полоса прогресса,
  // состояние и список предупреждений; не список.
  'import-export/import-progress-dialog.ts',
  'lib/date-period-dialog.ts',
  // Блокирующий диалог несовместимости версий (элемент 8623b9ff, задача
  // 0afec967): оболочка `showDialog` с `dismissible: false`; не список.
  'lib/compatibility-dialog.ts',
  // Диалог обновления сервера (элемент c9c96e5c, задача ca26c59d): оболочка
  // `showDialog` с версиями, прогрессом и футером действий; не список.
  'lib/server-update-dialog.ts',
  // Общий диалог удаления сущности «Удалить совсем / В корзину» (задача
  // 00160da1): фасад для мыслей, связей, публикаций и полок.
  'lib/delete-dialog.ts',
  'lib/entity-picker.ts',
  // Редактор напоминания (0.16.1, задача 173f1540; элемент 58cca4f7): форма
  // вида/повтора/даты с preview первых вхождений; ошибка сохранения — в панели
  // кнопок (`footerError`), поэтому не диалог-список.
  'lib/reminder-editor.ts',
  // Модальный слой под-выборки редактора отбора (задача 3644342c, ADR 4396ca00):
  // в общей оболочке `showDialog` живёт то же дерево условий (`buildFilterTree`)
  // с кнопками «Готово»/«Отмена»; не список-диалог.
  'lib/filter-subquery.ts',
  'lib/saved-filter-bar.ts',
  // Редактор сочетаний клавиш (ТП 3, задача 5d756190; элемент 2b84929e):
  // диалог-список действий реестра с горячим поиском и раскладкой
  // `.list-dialog-body` — входит и в {@link LIST_DIALOG_FILES}.
  'lib/shortcut-editor.ts',
  // Палитра команд (ТП 4, задача b2425b36; элемент 659a4261): диалог-список
  // действий реестра с полем поиска и раскладкой `.list-dialog-body` — входит
  // и в {@link LIST_DIALOG_FILES}.
  'lib/command-palette.ts',
  // Диалог выбора свойства-связи при дропе мысли на облачко (задача d144ef71):
  // общая оболочка `showDialog` + готовое комбо link-properties; не список.
  'lib/thought-drop.ts',
  'pinned/pins.ts',
  'screens/about-dialog.ts',
  'screens/activity/activity.ts',
  'screens/layer-thought-merge.ts',
  'screens/layers.ts',
  'screens/network-stats.ts',
  'screens/networks.ts',
  'screens/publications/wizard.ts',
  // Диалог «Переместить в раздел…» рабочей области публикации (ea1b5f14,
  // пункт 3): дерево разделов внутри общей оболочки `showDialog`; не
  // список-диалог — раскладку держит `createTree`.
  'screens/publications/workspace.ts',
  'screens/property-manager.ts',
  'screens/settings.ts',
  'screens/tabs/picker.ts',
  'screens/thought-type/filter-dialog.ts',
  // Настройки таймлапса (0.18.1, задача 17938f0d, волна 3 ТП aa432b2b): форма
  // масштаба/скорости/качества и редактор отбора в общей оболочке
  // `showDialog` с футером действий; не список-диалог.
  'screens/timelapse/settings-dialog.ts',
  // Объединённый диалог каталога типов и свойств (задача 979761cd): оболочка
  // вкладочного диалога; списки-панели живут в type-manager/property-manager,
  // поэтому в LIST_DIALOG_FILES не входит — `.list-dialog-body` несут панели.
  'screens/type-catalogue.ts',
  'screens/type-manager.ts',
  'screens/workspace-menus.ts',
  'selection/dialogs.ts',
  'trash.ts',
]);

/**
 * Диалоги-СПИСКИ (основное содержимое — список): их тело обязано нести
 * раскладку `.list-dialog-body` (правило 9 требования 11ddd910). Полный
 * перечень, а не исключения: добавил новый список-диалог — добавь файл и сюда,
 * и в {@link DIALOG_FILES}.
 */
const LIST_DIALOG_FILES = new Set([
  'admin/admin.ts',
  // Пикер вкладки «Свойства» (0.14.1, задача 626b29bd) — общий
  // property-list с раскладкой `.list-dialog-body`.
  'editor/properties.ts',
  'lib/entity-picker.ts',
  'lib/saved-filter-bar.ts',
  // Редактор сочетаний клавиш (задача 5d756190): список действий реестра.
  'lib/shortcut-editor.ts',
  // Палитра команд (задача b2425b36, ТП 1f6dd64f): список действий реестра с
  // полем поиска и мостом `search-nav`; несущий `.list-dialog-body`.
  'lib/command-palette.ts',
  'screens/property-manager.ts',
  'screens/type-manager.ts',
  'trash.ts',
]);

/** Классы рядов управления, которые обязаны быть компактными (правило 12). */
const MANAGEMENT_ROWS = ['.type-list-toolbar', '.chrono-toolbar', '.views-tab-header'];

describe('guard: ревизия всех диалогов и панелей (76cd9cf3, 0.9.1)', () => {
  it('полный перечень диалогов: неучтённого модуля с showDialog нет', () => {
    const found = listSourceFiles(RENDERER_ROOT, { extensions: ['.ts'] })
      .map((abs) => path.relative(RENDERER_ROOT, abs).replace(/\\/g, '/'))
      .filter((rel) => rel !== 'lib/dialog.ts')
      .filter((rel) =>
        fs.readFileSync(path.join(RENDERER_ROOT, rel), 'utf8').includes('showDialog('),
      );
    const unknown = found.filter((rel) => !DIALOG_FILES.has(rel));
    assert.deepEqual(
      unknown,
      [],
      'Новый диалог обязан быть в перечне DIALOG_FILES (сторож «ревизия всех ' +
        'диалогов»): классифицируй его — диалог-список идёт в LIST_DIALOG_FILES ' +
        `и получает \`.list-dialog-body\`. Неучтённые: ${unknown.join(', ')}`,
    );
    const stale = [...DIALOG_FILES].filter((rel) => !found.includes(rel));
    assert.deepEqual(stale, [], `В DIALOG_FILES устаревшие записи: ${stale.join(', ')}`);
  });

  it('каждый диалог-список несёт раскладку .list-dialog-body (правило 9)', () => {
    for (const rel of LIST_DIALOG_FILES) {
      assert.ok(
        source(rel).includes('list-dialog-body'),
        `${rel}: диалог-список без раскладки .list-dialog-body — область списка ` +
          'не тянется на роль и схлопывается (правило 9)',
      );
    }
    const css = source('styles/dialogs.css');
    assert.match(
      css,
      /\.list-dialog-body\s*\{[^}]*height:\s*100%/s,
      'нет раскладки .list-dialog-body на всю высоту тела диалога',
    );
  });

  it('правило 10: ОБА фасада списков несут общий якорь фокуса', () => {
    // Общий атрибут объявлен один раз; фасады и каркас диалога берут его оттуда.
    const anchor = source('lib/ui/focus-anchor.ts');
    assert.match(
      anchor,
      /FOCUS_ANCHOR_ATTR\s*=\s*'data-focus-anchor'/,
      'атрибут якоря фокуса объявляется в lib/ui/focus-anchor.ts',
    );
    for (const [name, file, rootVar] of [
      ['дерево', 'lib/ui/tree.ts', 'root'],
      ['таблица', 'lib/ui/table.ts', 'wrapper'],
    ] as const) {
      const src = source(file);
      assert.ok(
        src.includes("from './focus-anchor.js'"),
        `${name} (${file}): якорь обязан браться из общего модуля focus-anchor`,
      );
      assert.ok(
        src.includes(`${rootVar}.setAttribute(FOCUS_ANCHOR_ATTR`),
        `${name} (${file}): корень списка не помечен якорем фокуса — после закрытия ` +
          'редактора стрелочная навигация не оживает без повторного клика (правило 10)',
      );
    }
    const dialog = source('lib/dialog.ts');
    assert.ok(
      dialog.includes("from './ui/focus-anchor.js'"),
      'каркас диалога обязан читать общий атрибут якоря, а не свой литерал',
    );
  });

  it('правило 12: компактная высота покрывает ВСЕ ряды управления', () => {
    const css = source('styles/dialogs.css');
    for (const cls of MANAGEMENT_ROWS) {
      const re = new RegExp(
        `${cls.replace('.', '\\.')}[^{]*\\{[^}]*height:\\s*var\\(--list-btn-h\\)`,
      );
      assert.match(css, re, `ряд управления ${cls} не покрыт компактной высотой --list-btn-h`);
    }
  });

  it('правило 8: табличные списки админки дают команды в меню строки', () => {
    // Полный перечень табличных списков админки (перенесено из «ячеек действий»
    // в контекстное меню строки — правило 8 требования 11ddd910).
    assert.ok(
      adminUsersTab().includes('rowMenu:'),
      'admin/Участники: у таблицы нет контекстного меню строки (правило 8)',
    );
    assert.ok(
      adminNetworksTab().includes('rowMenu:'),
      'admin/Сети: у таблицы нет контекстного меню строки (правило 8)',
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
const SELF_SOURCE_SKELETON_HASH = 'a01b40d02bf109a5';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'R1: поиск — первая строка диалога, плейсхолдер из словаря', hash: '48535628affe9b02' },
  { name: 'R2: строка управления под поиском; кнопки текущей строки гаснут без неё', hash: 'c3831a3608e249d4' },
  { name: 'R3: футер объединённого диалога-списка — только кнопки решения', hash: '767a5ed354a14746' },
  { name: 'R4: заголовок колонок дерева закреплён (sticky), таблица — фасад Vaadin Grid', hash: '8598f212b1c32973' },
  { name: 'R6: редактор строки подключён двойным кликом, а не одиночным', hash: 'e21644e41fa19369' },
  { name: 'R7: после записи список позиционируется на новой строке', hash: '0dca11e5937c9495' },
  { name: 'R8: команды над строкой — в контекстном меню строки, без построчных крестиков', hash: '2a545c2cc6e87a2c' },
  { name: 'R6b: пикер подтверждает выбор двойным кликом и Enter через общий фасад', hash: 'ec65c3679f6e277a' },
  { name: 'R9: размер диалога-списка задан ролью и стабилен (fixedHeight)', hash: '0a69b337cf56ab46' },
  { name: 'R9b: ТЕЛО диалога-списка само несёт .list-dialog-body (пустоты под списком нет)', hash: '23e213783576e6d0' },
  { name: 'R13: смена текущей строки не сдвигает прокрутку списка (85dea121)', hash: '5e1e9bca457a2565' },
  { name: 'правило о плейсхолдере краснеет на умышленной копии', hash: '86c9a32fa793683a' },
  { name: 'R1: поиск — первая строка над списком, плейсхолдер из словаря', hash: '4807a95ea1ca061a' },
  { name: 'R2: строка управления над списком; кнопки действуют на текущую строку', hash: 'd075a829bd4991ed' },
  { name: 'R3: футер диалогов-списков — только кнопки решения', hash: 'b4e307d3cab23644' },
  { name: 'R6: двойной клик/Enter — действие активации списка; у корзины это панель использования', hash: '8ee280e7418e2e22' },
  { name: 'R7: после создания копии отбора список позиционируется на новой записи', hash: '8388a3328df34b50' },
  { name: 'Слои: списка-диалога нет — выбор слоя это меню (allow-край)', hash: 'a0ceca0ab4ebfd14' },
  { name: 'правило о подписи кнопки управления краснеет на литерале', hash: '7945b11b3d0f47e0' },
  { name: 'полный перечень диалогов: неучтённого модуля с showDialog нет', hash: 'e4f4d35853cbd8e2' },
  { name: 'каждый диалог-список несёт раскладку .list-dialog-body (правило 9)', hash: 'deb5ca16c1570462' },
  { name: 'правило 10: ОБА фасада списков несут общий якорь фокуса', hash: '932f2a6bbbf23899' },
  { name: 'правило 12: компактная высота покрывает ВСЕ ряды управления', hash: 'b73402bf67a8a8ef' },
  { name: 'правило 8: табличные списки админки дают команды в меню строки', hash: '7e6c96ad3ac2344f' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(import.meta.url, 'guard-list-dialogs.test.ts', SELF_SOURCE_SKELETON_HASH, SELF_SOURCE_ANCHORS);
