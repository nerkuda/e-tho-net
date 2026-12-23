/**
 * Сторож задачи c2abc15f (решения заказчика 2026-12-06):
 * 1. `thought.addChild` = `Insert` (вниз), `thought.addParent` = `Shift+Insert`
 *    (вверх); формы `Ctrl+Insert`/`Ctrl+Shift+Insert` и сиблинг конвенцией не
 *    назначены.
 * 2. `Insert` — стандартная команда добавления в любом списке/таблице/дереве:
 *    ОДНА запись механизма `list.add` (область `ui-list`, без `panels` —
 *    палитра её не показывает), редактор сочетаний её не переназначает.
 * 3. Команды мысли не исполняются при фокусе в поле ввода и при открытом
 *    меню/поповере (условие СОБЫТИЯ привязки, палитра/меню зовут runAction).
 * 4. Фасады `ui-list`/`ui-table`/`ui-tree` привязывают `list.add`: есть хук
 *    добавления — исполняют его, нет — поглощают клавишу, чтобы событие не
 *    проваливалось в команду панели за списком; в поле ввода клавишу отдают
 *    платформе (нативная правка/вставка `Shift+Insert` не ломается).
 *
 * jsdom в проекте нет — общий DOM-шим (`./dom-shim.js`), как в тестах фасадов.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';
import { selfSourceAnchorSuite } from './guard-helpers.js';

/** Минимальный DOM-шим: нужен импортам диспетчера, меню, поповера и фасадов. */
function shimDom(): void {
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    createTextNode: (text: string) => new ShimElement('#text', undefined, text),
    body: new ShimElement('body'),
    documentElement: { style: {}, dataset: {} },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => undefined,
    querySelector: () => null,
    querySelectorAll: () => [],
    activeElement: null,
  };
  const win = ((globalThis as any).window ?? ((globalThis as any).window = {})) as Record<
    string,
    unknown
  >;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
  win.innerWidth = 1000;
  win.innerHeight = 800;
  (globalThis as any).HTMLElement = ShimElement;
}

shimDom();

const keymap = await import('../src/renderer/lib/keymap.js');
const registry = await import('../src/renderer/lib/action-registry.js');
const locales = {
  ru: (await import('../src/renderer/lib/locales/ru.js')).ru,
  en: (await import('../src/renderer/lib/locales/en.js')).en,
  zh: (await import('../src/renderer/lib/locales/zh.js')).zh,
};
const { PANEL_COMMAND_DEFS, initPanelCommands } = await import(
  '../src/renderer/lib/panel-commands.js'
);
const { EDITOR_GROUP_DEFS } = await import('../src/renderer/lib/shortcut-editor.js');
const menu = await import('../src/renderer/lib/menu.js');

beforeEach(() => {
  keymap.keymapInternals.reset();
});

/** Событие нажатия: Insert с необязательными модификаторами и целью. */
function insertEvent(target: unknown, shift = false): any {
  const event = {
    type: 'keydown',
    key: 'Insert',
    code: 'Insert',
    ctrlKey: false,
    altKey: false,
    shiftKey: shift,
    metaKey: false,
    repeat: false,
    target,
    defaultPrevented: false,
    preventDefault(): void {
      event.defaultPrevented = true;
    },
    stopPropagation: () => undefined,
  };
  return event;
}

describe('сторож: Insert — добавление мысли и элемента списка (c2abc15f)', () => {
  it('умолчания мысли: Insert вниз, Shift+Insert вверх; прежних форм и сиблинга нет', () => {
    registry.defineActions(PANEL_COMMAND_DEFS);
    const addChild = registry.getAction('thought.addChild');
    const addParent = registry.getAction('thought.addParent');
    assert.deepEqual(addChild?.defaultChords, ['Insert'], 'добавить дочернюю — Insert');
    assert.deepEqual(addParent?.defaultChords, ['Shift+Insert'], 'добавить родительскую — Shift+Insert');
    assert.equal(registry.getAction('thought.addSibling'), undefined, 'сиблинг записи не имеет');
    const insertForms = registry
      .allActions()
      .filter((action) => action.id.startsWith('thought.'))
      .flatMap((action) => action.defaultChords)
      .filter((chord) => chord.includes('Insert') && chord !== 'Insert' && chord !== 'Shift+Insert');
    assert.deepEqual(insertForms, [], 'Ctrl+Insert / Ctrl+Shift+Insert конвенцией не назначены');
  });

  it('механизм list.add: одна запись ui-list с Insert, без панелей и без редактора', () => {
    const action = registry.getAction('list.add');
    assert.ok(action !== undefined, 'запись механизма list.add есть в реестре');
    assert.equal(action.scope, 'ui-list');
    assert.deepEqual(action.defaultChords, ['Insert']);
    assert.equal(action.panels, undefined, 'палитра команд механизм не показывает');
    const editorIds = EDITOR_GROUP_DEFS.flatMap((group) => [...group.actions]);
    assert.ok(
      !editorIds.includes('list.add'),
      'механизм не переназначается — строки в редакторе сочетаний нет',
    );
    for (const [lang, catalog] of Object.entries(locales)) {
      const title = (catalog as Record<string, string>)['action.list.add'];
      assert.ok(typeof title === 'string' && title.trim() !== '', `${lang}: название механизма`);
    }
  });

  it('фасады списка/таблицы/дерева привязывают list.add и дают хук добавления', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const root = path.resolve(import.meta.dirname, '..', 'src', 'renderer', 'lib', 'ui');
    for (const file of ['list.ts', 'table.ts', 'tree.ts']) {
      const source = fs.readFileSync(path.join(root, file), 'utf8');
      assert.ok(
        source.includes("binding('list.add'"),
        `${file}: привязка механизма list.add в контексте`,
      );
      assert.ok(source.includes('onAdd'), `${file}: хук добавления элемента`);
      const insertion =
        file === 'list.ts'
          ? /if \(key === 'Insert'\)[\s\S]*?adapter\.onAdd\?\.\(\)[\s\S]*?return true;/
          : file === 'table.ts'
            ? /if \(key\.key === 'Insert'\)[\s\S]*?spec\.onAdd\?\.\(\)[\s\S]*?return true;/
            : /if \(keyEvent\.key === 'Insert'\)[\s\S]*?options\.onAdd\?\.\(\)[\s\S]*?return true;/;
      assert.ok(insertion.test(source), `${file}: без хука клавиша поглощается, а не проваливается в панель`);
    }
  });

  it('команды мысли молчат в поле ввода, при меню и поповере, но живут в палитре', async () => {
    initPanelCommands();
    const thoughtIds = PANEL_COMMAND_DEFS.filter(
      (def) => def.id.startsWith('thought.') && def.panels?.includes('map') === true,
    ).map((def) => def.id);
    const bindings = keymap.keymapInternals.bindingsOf('panel-map');
    for (const id of thoughtIds) {
      const def = bindings.find((item) => item.command === id);
      assert.ok(def !== undefined, `${id}: привязка в контексте панели`);
      assert.ok(def.when !== undefined, `${id}: условие события задано`);
      const root = new ShimElement('div');
      assert.equal(def.when!(insertEvent(root, id === 'thought.addParent')), true, `${id}: обычная цель`);
      const input = new ShimElement('input');
      // Шим по умолчанию хранит тег как передан; keymap.isEditableTarget сравнивает
      // с верхним регистром, как настоящий DOM.
      input.tagName = 'INPUT';
      assert.equal(def.when!(insertEvent(input)), false, `${id}: поле ввода отсекает команду`);
    }
    // Открытое меню — команда не исполняется; меню закрыто — снова исполняется.
    const addChild = bindings.find((item) => item.command === 'thought.addChild');
    const items = [{ label: 'Проба' }];
    menu.showMenuAt(10, 10, items as any);
    assert.equal(addChild!.when!(insertEvent(new ShimElement('div'))), false, 'открытое меню');
    menu.closeMenu();
    // Поповер: проверка через реальный компонент.
    const popover = await import('../src/renderer/lib/ui/popover.js');
    assert.equal(typeof (popover as any).isPopoverOpen, 'function', 'isPopoverOpen экспортирован');
    const handle = popover.openPopover({
      anchor: { x: 10, y: 10 },
      content: { title: 'Проба', body: new ShimElement('div') as unknown as HTMLElement },
    });
    assert.equal(addChild!.when!(insertEvent(new ShimElement('div'))), false, 'открытый поповер');
    handle.close();
    assert.equal(addChild!.when!(insertEvent(new ShimElement('div'))), true, 'слои закрыты');
  });

  it('список: Insert зовёт onAdd, без хука поглощается и не доходит до панели', async () => {
    const { createListNav } = await import('../src/renderer/lib/ui/list.js');
    const calls: string[] = [];

    // Искусственная «панель» ниже списка в стеке: её привязка на Insert не
    // должна исполниться — механизм списка поглощает клавишу.
    registry.defineActions([
      {
        id: 'probe.panelAdd',
        titleKey: 'action.list.add',
        scopeTitleKey: 'action.scope.ui-list',
        scope: 'probe-panel',
        defaultChords: ['Insert'],
      } as any,
    ]);
    keymap.defineKeyContext({
      id: 'probe-panel',
      bindings: [keymap.binding('probe.panelAdd', () => {
        calls.push('panel');
        return true;
      })],
    });
    keymap.pushKeyContext('probe-panel');

    const root = new ShimElement('div');
    const row = new ShimElement('div');
    row.setAttribute('data-token', 'a');
    root.append(row);
    const entries = ['a'];
    const makeAdapter = (onAdd?: () => void): any => ({
      entries: () => entries,
      tokenOf: (entry: string) => entry,
      elementOf: () => row,
      applyHighlight: () => undefined,
      ...(onAdd === undefined ? {} : { onAdd }),
    });

    // С хуком: Insert исполняет добавление и поглощает событие.
    const withAdd = createListNav<string>(root as unknown as HTMLElement, makeAdapter(() => calls.push('add')));
    root.emit('focusin', {});
    const event = insertEvent(root);
    assert.equal(keymap.dispatchKeyEvent(event as KeyboardEvent), true);
    root.emit('focusout', {});
    assert.deepEqual(calls, ['add'], 'хук добавления исполнен, панель не тронута');
    assert.equal(event.defaultPrevented, true, 'событие поглощено');
    withAdd.destroy();

    // Без хука: клавиша поглощается, команда панели не исполняется.
    calls.length = 0;
    const withoutAdd = createListNav<string>(root as unknown as HTMLElement, makeAdapter());
    root.emit('focusin', {});
    const absorbed = insertEvent(root);
    assert.equal(keymap.dispatchKeyEvent(absorbed as KeyboardEvent), true);
    root.emit('focusout', {});
    assert.deepEqual([...calls], [], 'мысль не создаётся, панель за списком не срабатывает');
    withoutAdd.destroy();

    // В поле ввода — событие уходит платформе (список молчит). Стек контекстов
    // чист: искусственной панели за списком нет, перехватывать клавишу некому.
    calls.length = 0;
    keymap.keymapInternals.reset();
    const inField = createListNav<string>(root as unknown as HTMLElement, makeAdapter(() => calls.push('add')));
    root.emit('focusin', {});
    const input = new ShimElement('input');
    input.tagName = 'INPUT';
    const native = insertEvent(input);
    assert.equal(keymap.dispatchKeyEvent(native as KeyboardEvent), false, 'список клавишу не перехватывает');
    root.emit('focusout', {});
    assert.deepEqual([...calls], [], 'в поле добавления нет');
    assert.equal(native.defaultPrevented, false, 'нативная правка поля не подавлена');
    inField.destroy();
  });

  it('дерево и таблица: Insert зовёт onAdd; без хука клавиша поглощается', async () => {
    const { createTree } = await import('../src/renderer/lib/ui/tree.js');
    const calls: string[] = [];
    const items = [{ id: 'root', parentId: null }];
    const tree = createTree({
      items,
      renderContent: () => new ShimElement('#text', undefined, 'root') as unknown as Node,
      onAdd: () => calls.push('tree-add'),
    } as any);
    const treeRoot = tree.root as unknown as ShimElement;
    treeRoot.focus();
    assert.equal(keymap.dispatchKeyEvent(insertEvent(treeRoot) as KeyboardEvent), true);
    assert.deepEqual(calls, ['tree-add'], 'дерево исполняет хук добавления');

    const silentTree = createTree({
      items,
      renderContent: () => new ShimElement('#text', undefined, 'root') as unknown as Node,
    } as any);
    const silentRoot = silentTree.root as unknown as ShimElement;
    silentRoot.focus();
    assert.equal(
      keymap.dispatchKeyEvent(insertEvent(silentRoot) as KeyboardEvent),
      true,
      'дерево без хука поглощает Insert',
    );

    const { createTable } = await import('../src/renderer/lib/ui/table.js');
    const stub: any = {
      element: new ShimElement('div'),
      setColumns: () => undefined,
      setItems: () => undefined,
      setActive: () => undefined,
      setSelected: () => undefined,
      scrollToRow: () => undefined,
      onSortRequest: () => undefined,
      onRowClick: () => undefined,
      onRowDblClick: () => undefined,
      onRowContextMenu: () => undefined,
      destroy: () => undefined,
    };
    const tableCalls: string[] = [];
    const table = createTable<any>({
      columns: [{ key: 'name', header: 'Имя' }],
      rows: [{ id: 'a', name: 'А' }],
      rowKey: (row: any) => row.id,
      adapter: stub,
      onAdd: () => tableCalls.push('table-add'),
    } as any);
    const wrapper = table.element as unknown as ShimElement;
    wrapper.focus();
    assert.equal(keymap.dispatchKeyEvent(insertEvent(wrapper) as KeyboardEvent), true);
    assert.deepEqual(tableCalls, ['table-add'], 'таблица исполняет хук добавления');
  });
});

/* self-source-anchors:start */
/**
 * Якорь самопроверки: полный текст каждого верхнеуровневого `it(...)` удержан
 * `SELF_SOURCE_ANCHORS`, остальной код — хешем скелета `SELF_SOURCE_SKELETON_HASH`
 * (пересчёт — `npm run guard:anchors -- <путь файла>`, свежесть —
 * `guard-anchors-fresh.test.ts`, два взаимных якорных `it` — `selfSourceAnchorSuite`).
 */
const SELF_SOURCE_SKELETON_HASH = 'ccadb7e84c49915b';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'умолчания мысли: Insert вниз, Shift+Insert вверх; прежних форм и сиблинга нет', hash: '937e22558960f239' },
  { name: 'механизм list.add: одна запись ui-list с Insert, без панелей и без редактора', hash: 'd30aa04a05b76790' },
  { name: 'фасады списка/таблицы/дерева привязывают list.add и дают хук добавления', hash: 'ded3e823fc310764' },
  { name: 'команды мысли молчат в поле ввода, при меню и поповере, но живут в палитре', hash: 'bac5db7ce228b78d' },
  { name: 'список: Insert зовёт onAdd, без хука поглощается и не доходит до панели', hash: 'abd5618045a7db11' },
  { name: 'дерево и таблица: Insert зовёт onAdd; без хука клавиша поглощается', hash: 'e5440719cf01452b' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(import.meta.url, 'guard-insert-add.test.ts', SELF_SOURCE_SKELETON_HASH, SELF_SOURCE_ANCHORS);
