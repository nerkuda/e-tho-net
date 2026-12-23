/**
 * Ветви цели входа в панель редактора (задача d4286655, требование c3aeba74,
 * блокер верификатора 2): поведенческие проверки на реальных компонентах
 * группы/списка через тестовый шов `editorInternals.setRevealPanelForTest`.
 *
 * Что держим:
 *  • пустая память → поле наименования; у связи без наименования → первый
 *    фокусируемый заголовок группы;
 *  • память по вкладкам: возврат на вкладку отдаёт её последний активный
 *    элемент, а не поле наименования;
 *  • элемент скрыт (тело свёрнутой группы) → заголовок этой группы;
 *  • узел откреплён (вкладка перерисована) → позиция roving того же
 *    контейнера (та же строка по стабильному ключу);
 *  • disabled/aria-disabled узел памятью не отдаётся — вход откатывается к
 *    поле наименования.
 *
 * Реальный путь монтирования и Tab-порядок вкладок проверяет
 * `editor-tab-traversal.test.ts`, живой клиент — сценарий стенда
 * `ui-probe.d4286655-editor-tab-traversal`.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';

/** Минимальный `CustomEvent`: группе нужны `type`/`detail`/`bubbles`. */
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

function shimDom(): void {
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).CustomEvent = ShimCustomEvent;
  (globalThis as any).ResizeObserver = class {
    observe(): void {
      // раскладки в шиме нет
    }
    unobserve(): void {
      // раскладки в шиме нет
    }
    disconnect(): void {
      // раскладки в шиме нет
    }
  };
  (globalThis as any).requestAnimationFrame = (cb: () => void): number => {
    cb();
    return 0;
  };
  const doc = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    createTextNode: (text: string) => new ShimElement('#text', undefined, text),
    documentElement: { style: { setProperty: () => undefined, removeProperty: () => undefined } },
    body: new ShimElement('body'),
    head: new ShimElement('head'),
    activeElement: null as unknown,
    activeElementTracking: true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => undefined,
    querySelector: () => null,
    querySelectorAll: () => [],
    getSelection: () => null,
  };
  (globalThis as any).document = doc;
  (ShimElement.prototype as any).ownerDocument = doc;
  const win = ((globalThis as any).window ??= {}) as Record<string, unknown>;
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
  win.getComputedStyle = () => ({ paddingLeft: '0px', paddingRight: '0px' });
}

/** Значения состояния, которые читает `groupSection`. */
function installStore(): void {
  (globalThis as any).etn = {
    ui: { getState: async () => null, setState: async () => undefined },
  };
  ((globalThis as any).window as Record<string, unknown>)['etn'] = (globalThis as any).etn;
}

interface Fixture {
  scrollBox: ShimElement;
  paneHost: ShimElement;
  pane: ShimElement;
  title: ShimElement;
  showTab(tab: 'main' | 'properties', pane: ShimElement): void;
  focus(node: ShimElement): void;
  destroy(): void;
}

/** Стенд ветвей входа: панель, её активная вкладка и поле наименования. */
async function fixture(options: { owner?: 'thought' | 'link' } = {}): Promise<Fixture> {
  shimDom();
  installStore();
  const { store } = await import('../src/renderer/state.js');
  const { editorInternals } = await import('../src/renderer/editor/editor.js');
  const setRevealPanelForTest = editorInternals.setRevealPanelForTest;
  store.update({ collapsedGroups: {}, networkId: 'n1', linkTypes: [] } as any);

  const scrollBox = new ShimElement('div', 'editor-scroll');
  (globalThis as any).document.body.append(scrollBox);
  const title = new ShimElement('input', 'editor-title-input');
  scrollBox.append(title);
  const paneHost = new ShimElement('div', 'tab-pane-root');
  scrollBox.append(paneHost);
  const pane = new ShimElement('div', 'tab-pane');
  paneHost.append(pane);

  const owner = options.owner ?? 'thought';
  const ctx = {
    ownerType: owner,
    ownerId: owner === 'link' ? 'l1' : 't1',
    thought: owner === 'thought' ? { id: 't1' } : null,
    link: owner === 'link' ? { id: 'l1', source_id: 't1', target_id: 't2' } : null,
  };
  const apply = (tab: 'main' | 'properties'): void => {
    setRevealPanelForTest({
      scrollBox: scrollBox as unknown as HTMLElement,
      renderCtx: ctx as any,
      paneHost: paneHost as unknown as HTMLElement,
      shownTab: tab,
    });
  };
  apply('properties');
  const { editorCommandInternals } = await import('../src/renderer/editor/editor.js');
  editorCommandInternals.bind(scrollBox as unknown as HTMLElement);

  return {
    scrollBox,
    paneHost,
    pane,
    title,
    showTab(tab: 'main' | 'properties', nextPane: ShimElement): void {
      paneHost.replaceChildren(nextPane);
      apply(tab);
    },
    focus(node: ShimElement): void {
      node.dispatchEvent({ type: 'focusin', bubbles: true, target: node });
      node.focus();
    },
    destroy(): void {
      setRevealPanelForTest(null);
      scrollBox.replaceChildren();
    },
  };
}

/** Группа с одной кнопкой в теле (реальная фабрика `groupSection`). */
async function groupWithButton(id: string): Promise<{
  root: ShimElement;
  header: ShimElement;
  bodyButton: ShimElement;
}> {
  const { groupSection } = await import('../src/renderer/editor/group.js');
  const button = new ShimElement('button', 'group-body-stop');
  const root = groupSection({
    id,
    title: `Группа ${id}`,
    buildBody: () => {
      const body = new ShimElement('div', 'test-body');
      body.append(button);
      return body as unknown as HTMLElement;
    },
  }) as unknown as ShimElement;
  const header = root.querySelector('.group-header') as unknown as ShimElement;
  return { root, header, bodyButton: button };
}

/** Список с roving-строками: реальный `createListNav` и его контейнер. */
async function listWithRows(ids: string[]): Promise<{
  root: ShimElement;
  rows: Map<string, ShimElement>;
  setCurrent(id: string): void;
  rebuild(ids: string[]): void;
}> {
  const { createListNav } = await import('../src/renderer/lib/ui/list.js');
  const root = new ShimElement('div', 'test-list');
  root.tabIndex = 0;
  let entries = ids.map((id) => ({ id }));
  const rowById = new Map<string, ShimElement>();
  const render = (): void => {
    rowById.clear();
    const nodes = entries.map((entry) => {
      const row = new ShimElement('div', 'test-row');
      row.tabIndex = -1;
      rowById.set(entry.id, row);
      return row;
    });
    root.replaceChildren(...nodes);
  };
  render();
  const nav = createListNav<{ id: string }>(root as unknown as HTMLElement, {
    entries: () => entries,
    tokenOf: (entry) => entry.id,
    elementOf: (entry) => (rowById.get(entry.id) ?? null) as unknown as HTMLElement | null,
    targetOf: (entry) => (rowById.get(entry.id) ?? null) as unknown as HTMLElement | null,
    applyHighlight: (entry) => {
      for (const [id, row] of rowById) row.classList.toggle('is-current', id === entry?.id);
    },
  });
  return {
    root,
    rows: rowById,
    setCurrent(id: string): void {
      nav.setCurrent(entries.find((entry) => entry.id === id) ?? null);
      nav.refresh();
    },
    rebuild(nextIds: string[]): void {
      entries = nextIds.map((id) => ({ id }));
      render();
      nav.refresh();
    },
  };
}

describe('цель входа в панель редактора: ветви (требование c3aeba74)', () => {
  it('пустая память → поле наименования', async () => {
    const f = await fixture();
    try {
      const { editorPanelEntryTarget } = await import('../src/renderer/editor/editor.js');
      assert.ok(
        editorPanelEntryTarget() === f.title as unknown as HTMLElement,
        'первый вход — в наименование',
      );
    } finally {
      f.destroy();
    }
  });

  it('связь без наименования → первый фокусируемый заголовок группы', async () => {
    const f = await fixture({ owner: 'link' });
    try {
      f.title.remove();
      const group = await groupWithButton('link.group');
      f.pane.append(group.root);
      const { editorPanelEntryTarget } = await import('../src/renderer/editor/editor.js');
      assert.ok(
        editorPanelEntryTarget() === group.header as unknown as HTMLElement,
        'заголовок первой группы',
      );
    } finally {
      f.destroy();
    }
  });

  it('память по вкладкам: возврат на вкладку отдаёт её последний элемент', async () => {
    const f = await fixture();
    try {
      const properties = new ShimElement('div', 'tab-pane');
      const group = await groupWithButton('properties.type');
      properties.append(group.root);
      f.showTab('properties', properties);
      f.focus(group.header);

      const main = new ShimElement('div', 'tab-pane');
      const mainGroup = await groupWithButton('main.tasks');
      main.append(mainGroup.root);
      f.showTab('main', main);
      f.focus(mainGroup.header);

      // Возврат: панель «Свойства» снова смонтирована, память вкладки жива.
      f.showTab('properties', properties);
      const { editorPanelEntryTarget } = await import('../src/renderer/editor/editor.js');
      assert.ok(
        editorPanelEntryTarget() === group.header as unknown as HTMLElement,
        'вход вернулся на последний элемент вкладки «Свойства»',
      );
    } finally {
      f.destroy();
    }
  });

  it('элемент скрыт в свёрнутой группе → заголовок этой группы', async () => {
    const f = await fixture();
    try {
      const group = await groupWithButton('properties.type');
      // Шим хранит `dataset` отдельно от атрибутов: `getAttribute` продукта
      // читает атрибут, поэтому фиксируем его явно (в браузере его ставит
      // `dataset.groupId`).
      group.root.setAttribute('data-group-id', 'properties.type');
      f.pane.append(group.root);
      f.focus(group.bodyButton);
      const { setGroupExpanded } = await import('../src/renderer/editor/group.js');
      assert.equal(setGroupExpanded(group.root as unknown as HTMLElement, false), true);
      assert.ok(
        group.root.querySelector(':scope > .group-body') === null,
        'тело свёрнутой группы снято',
      );
      // Шим не моделирует отключение узла при снятии с документа: помечаем
      // снятую кнопку откреплённой, как это увидел бы реальный DOM.
      (group.bodyButton as any).parent = null;
      (group.bodyButton as any).isConnected = false;

      f.showTab('main', new ShimElement('div', 'tab-pane'));
      f.showTab('properties', f.pane);
      const { editorPanelEntryTarget } = await import('../src/renderer/editor/editor.js');
      const target = editorPanelEntryTarget() as unknown as ShimElement | null;
      assert.ok(
        target === (group.header as unknown as ShimElement),
        `каретка входа — на заголовке свёрнутой группы (получено: ${target?.tagName}.${target?.className})`,
      );
    } finally {
      f.destroy();
    }
  });

  it('узел откреплён (вкладка перерисована) → позиция roving той же строки', async () => {
    const f = await fixture();
    try {
      const list = await listWithRows(['r1', 'r2']);
      f.pane.append(list.root);
      list.setCurrent('r2');
      const oldRow = list.rows.get('r2')!;
      f.focus(oldRow);

      list.rebuild(['r1', 'r2', 'r3']);
      const newRow = list.rows.get('r2')!;
      assert.ok(newRow !== oldRow, 'строка перерисована (узел откреплён)');

      f.showTab('main', new ShimElement('div', 'tab-pane'));
      f.showTab('properties', f.pane);
      const { editorPanelEntryTarget } = await import('../src/renderer/editor/editor.js');
      assert.ok(
        editorPanelEntryTarget() === newRow as unknown as HTMLElement,
        'вход восстановил ту же строку по ключу roving',
      );
    } finally {
      f.destroy();
    }
  });

  it('disabled-элемент памятью не отдаётся → откат к наименованию', async () => {
    const f = await fixture();
    try {
      const group = await groupWithButton('properties.type');
      f.pane.append(group.root);
      f.focus(group.header);
      group.header.setAttribute('aria-disabled', 'true');

      f.showTab('main', new ShimElement('div', 'tab-pane'));
      f.showTab('properties', f.pane);
      const { editorPanelEntryTarget } = await import('../src/renderer/editor/editor.js');
      assert.ok(
        editorPanelEntryTarget() === f.title as unknown as HTMLElement,
        'отключённый заголовок пропущен, вход — в наименование',
      );
    } finally {
      f.destroy();
    }
  });
});
