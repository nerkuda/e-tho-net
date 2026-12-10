/**
 * Редактор типа мысли — roving таблицы привязок переживает асинхронную
 * перерисовку значения-связи (требование 6136196f, задача 9ccc567b, круг 2b).
 *
 * Класс блокера верификации круга 2: `buildLinkValueEditor.render()` заменяет
 * поле значения целиком (после резолва подписи цели дефолта привязки), новые
 * контролы приходят с `tabIndex=0` и выпадают из roving-строки. Фасад
 * `lib/ui/list.ts` слушает всплывающее `LIST_CONTENT_CHANGED_EVENT` и
 * переприменяет стопы — одна остановка Tab на таблицу сохраняется. Тест
 * монтирует НАСТОЯЩИЙ редактор типа (`showThoughtTypeEditor`) с привязкой,
 * у которой непустой дефолт.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ShimElement as ShimEl } from './dom-shim.js';

const NETWORK_ID = 'n1';
const TYPE_ID = 'tt-1';
const PROPERTY_ID = 'prop-1';
const LINK_TYPE_ID = 'lt-1';

function shimDom(): void {
  const doc: any = {
    createElement: (tag: string) => new ShimEl(tag),
    createElementNS: (_ns: string, tag: string) => new ShimEl(tag),
    body: new ShimEl('body'),
    documentElement: new ShimEl('html'),
    head: new ShimEl('head'),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    querySelector: () => null,
    querySelectorAll: () => [],
    activeElement: null,
    activeElementTracking: true,
  };
  (globalThis as any).HTMLElement = ShimEl;
  (globalThis as any).document = doc;
  const win: any = ((globalThis as any).window ??= {});
  win.document = doc;
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
  win.matchMedia = () => ({ matches: false, addEventListener: () => undefined });
  win.getComputedStyle = () => ({ getPropertyValue: () => '' });
  win.requestAnimationFrame = (cb: any) => setTimeout(cb, 0);
  win.cancelAnimationFrame = (id: any) => clearTimeout(id);
  win.localStorage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
  if ((globalThis as any).navigator === undefined) {
    (globalThis as any).navigator = { userAgent: 'node', language: 'ru' };
  }
  (globalThis as any).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const tick = (ms = 40): Promise<void> => new Promise((r) => setTimeout(r, ms));

function thoughtType(overrides: Record<string, unknown> = {}): any {
  return {
    id: TYPE_ID,
    name: 'Тип',
    parent_id: 'tt-root',
    is_root: false,
    icon: null,
    icon_kind: 'emoji',
    icon_color: null,
    fg_color: null,
    bg_color: null,
    font_bold: null,
    font_italic: null,
    font_underline: null,
    font_strike: null,
    description: null,
    comment_template_md: null,
    version: 1,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    created_by: 'u-1',
    ...overrides,
  };
}

const ROOT_TYPE = thoughtType({ id: 'tt-root', name: 'основной', is_root: true, parent_id: null });

/** Собственная привязка типа: свойство-связь с НЕПУСТЫМ дефолтом. */
function linkBinding(): Record<string, unknown> {
  return {
    id: 'bind-1',
    property_id: PROPERTY_ID,
    key: 'категория софта',
    value_type: 'link',
    config: { direction: 'out', link_type_id: LINK_TYPE_ID },
    description: null,
    required: false,
    side: 'source',
    inherited: false,
    mirrored: false,
    overridden_here: true,
    default_value: ['tt-unknown-target'],
    allowed_opposite_type_ids: [],
  };
}

function makeApi(): any {
  return {
    types: {
      listThoughtTypes: async () => [ROOT_TYPE, thoughtType()],
      getThoughtType: async () => thoughtType(),
      updateThoughtType: async () => thoughtType(),
      createThoughtType: async () => thoughtType(),
      listTypeProperties: async () => [linkBinding()],
      listThoughtTypeProperties: async () => [linkBinding()],
    },
    propertyRegistry: { list: async () => [] },
    ui: { getState: async () => null, setState: async () => undefined },
    viewRegistry: { list: async () => [] },
    thoughtTypeViews: { list: async () => [] },
    locks: {
      acquire: async () => ({
        id: 'lock-1',
        entity_type: 'thought_type',
        entity_id: TYPE_ID,
        user_id: 'me',
        client_id: 'c',
        acquired_at_ms: 0,
      }),
      release: async () => undefined,
    },
    // Резолв подписи цели дефолта — асинхронная перерисовка поля значения.
    thoughts: { resolve: async () => [] },
  };
}

function bodyEl(): ShimEl {
  return (globalThis as any).document.body as ShimEl;
}

/** Монтирует настоящий редактор типа и возвращает строки собственной таблицы. */
async function mountTypeEditor(): Promise<ShimEl[]> {
  shimDom();
  const { closeDialog } = await import('../src/renderer/lib/dialog.js');
  for (let i = 0; i < 20; i += 1) closeDialog();
  const api = makeApi();
  (globalThis as any).etn = api;
  (globalThis as any).window.etn = api;

  const { store } = await import('../src/renderer/state.js');
  (store.state as any).networkId = NETWORK_ID;
  (store.state as any).me = null;
  (store.state as any).network = { id: NETWORK_ID };
  (store.state as any).thoughtTypes = [ROOT_TYPE, thoughtType()];
  (store.state as any).linkTypes = [
    { id: 'lt-root', is_root: true, parent_id: null, name_forward: 'связь', name_reverse: 'связь' },
    {
      id: LINK_TYPE_ID,
      is_root: false,
      parent_id: 'lt-root',
      name_forward: 'категория софта',
      name_reverse: 'софт',
    },
  ];

  const { showThoughtTypeEditor } = await import('../src/renderer/screens/type-manager.js');
  void showThoughtTypeEditor(thoughtType(), () => undefined);
  await tick(120);
  // Панели вкладок монтируются по выбору вкладки — открываем «Свойства».
  const tab = bodyEl().findAll(
    (node) => String(node.tagName).toLowerCase() === 'button' && node.textContent === 'Свойства',
  )[0];
  assert.ok(tab !== undefined, 'вкладка «Свойства» есть');
  tab!.click();
  // Таблица привязок перечитывает сервер и перерисовывается; непустой дефолт
  // запускает ещё и асинхронный резолв подписи значения — ждём оба шага.
  await tick(160);
  await tick(160);

  return bodyEl()
    .findAll(
      (node) =>
        String(node.tagName).toLowerCase() === 'tr' &&
        node.getAttribute('data-row-id') !== null,
    );
}

describe('редактор типа: roving таблицы привязок и асинхронная перерисовка дефолта', () => {
  it('после перерисовки значения строка остаётся одной остановкой Tab', async () => {
    const rows = await mountTypeEditor();
    assert.equal(rows.length, 1, 'одна собственная привязка типа');
    const row = rows[0]!;
    const cells = row.children.filter(
      (child) => String(child.tagName).toLowerCase() === 'td',
    );
    const nameCell = cells[0]!;
    assert.equal(nameCell.tabIndex, 0, 'ячейка имени — остановка Tab строки');
    const controls = row.findAll((node) => {
      const tag = String(node.tagName).toLowerCase();
      return tag === 'input' || tag === 'button' || tag === 'select';
    });
    assert.ok(controls.length > 0, 'в строке есть контролы значения-связи');
    for (const control of controls) {
      assert.equal(
        control.tabIndex,
        -1,
        `контрол ${control.tagName} строки остался вне Tab после перерисовки`,
      );
    }
  });
});
