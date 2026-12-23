/**
 * Экран управления типами: полоса-разделитель `.te-splitter` между
 * сворачиваемыми группами «Унаследованные свойства» и «Собственные свойства»
 * (ошибка a232810c, класс e47ed4f3; образец — properties-splitter-visibility).
 *
 * DOM-тесты на шиме: настоящий редактор типа (`showThoughtTypeEditor`), вкладка
 * «Свойства», `uiSplitter` с классами `ui-splitter te-splitter`. Полоса и
 * пропорция действуют только когда ОБЕ группы развёрнуты:
 *  • обе развёрнуты — полоса видна (`hidden=false`), роль separator,
 *    `tabindex=0`, `aria-disabled=false`, класс `disabled` снят;
 *  • свёрнута любая группа — полоса скрыта (`hidden`), вне Tab-обхода,
 *    `aria-disabled=true`, класс `disabled` надет, бездействует для мыши и
 *    клавиатуры; разворот возвращает полосу;
 *  • обе развёрнуты снова — перетаскивание и клавиатура работают как прежде,
 *    доля сохраняется в L4 `ui_state` (`TYPE_EDITOR_PROPERTY_SPLIT`).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import { UI_STATE_KEY } from '@etn/shared';
import { ShimElement, type ShimRect } from './dom-shim.js';

const NETWORK_ID = 'n1';
const TYPE_ID = 'tt-1';
const PROPERTY_ID = 'prop-1';
const LINK_TYPE_ID = 'lt-1';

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
  const body = new ShimElement('body');
  const doc: any = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    createTextNode: (text: string) => new ShimElement('#text', undefined, text),
    body,
    documentElement: new ShimElement('html'),
    head: new ShimElement('head'),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    querySelector: () => null,
    querySelectorAll: () => [],
    activeElement: null,
    activeElementTracking: true,
    getSelection: () => null,
  };
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).CustomEvent = ShimCustomEvent;
  (globalThis as any).document = doc;
  (globalThis as any).ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
  (globalThis as any).requestAnimationFrame = (callback: () => void): number => {
    callback();
    return 0;
  };
  (globalThis as any).cancelAnimationFrame = (): void => undefined;
  (globalThis as any).getComputedStyle = () => ({
    paddingLeft: '0px',
    paddingRight: '0px',
    borderTopWidth: '0px',
    borderBottomWidth: '0px',
    getPropertyValue: () => '',
  });
  const win: any = ((globalThis as any).window ??= {});
  win.document = doc;
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
  win.matchMedia = () => ({ matches: false, addEventListener: () => undefined });
  win.getComputedStyle = (globalThis as any).getComputedStyle;
  win.requestAnimationFrame = (globalThis as any).requestAnimationFrame;
  win.cancelAnimationFrame = (globalThis as any).cancelAnimationFrame;
  win.localStorage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
  win.innerWidth = 1200;
  win.innerHeight = 800;
  if ((globalThis as any).navigator === undefined) {
    (globalThis as any).navigator = { userAgent: 'node', language: 'ru' };
  }
}

const tick = (ms = 40): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function rect(width: number, height: number): ShimRect {
  return { left: 0, top: 0, right: width, bottom: height, width, height };
}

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

function ownBinding(): Record<string, unknown> {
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
    default_value: null,
    allowed_opposite_type_ids: [],
  };
}

interface SetStateCall {
  networkId: string;
  key: string;
  value: string;
}

function makeApi(calls: SetStateCall[], initialRatio: string | null = null): any {
  return {
    types: {
      listThoughtTypes: async () => [ROOT_TYPE, thoughtType()],
      getThoughtType: async () => thoughtType(),
      updateThoughtType: async () => thoughtType(),
      createThoughtType: async () => thoughtType(),
      listTypeProperties: async () => [ownBinding()],
      listThoughtTypeProperties: async () => [ownBinding()],
    },
    propertyRegistry: { list: async () => [] },
    ui: {
      getState: async (_networkId: string, key: string) =>
        key === UI_STATE_KEY.TYPE_EDITOR_PROPERTY_SPLIT ? initialRatio : null,
      setState: async (networkId: string, key: string, value: string) => {
        calls.push({ networkId, key, value });
      },
    },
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
    thoughts: { resolve: async () => [] },
  };
}

function bodyEl(): ShimElement {
  return (globalThis as any).document.body as ShimElement;
}

interface Harness {
  box: ShimElement;
  groups: ShimElement[];
  splitter: ShimElement;
  setStateCalls: SetStateCall[];
  collapse(index: number): void;
  expand(index: number): void;
  header(index: number): ShimElement;
  dispose(): void;
}

async function mountTypeEditor(
  options: { calls?: SetStateCall[]; initialRatio?: string | null } = {},
): Promise<Harness> {
  shimDom();
  const calls = options.calls ?? [];
  const { closeDialog } = await import('../src/renderer/lib/dialog.js');
  for (let i = 0; i < 20; i += 1) closeDialog();
  const keymap = await import('../src/renderer/lib/keymap.js');
  keymap.keymapInternals.reset();
  const api = makeApi(calls, options.initialRatio ?? null);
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
  const tab = bodyEl().findAll(
    (node) => String(node.tagName).toLowerCase() === 'button' && node.textContent === 'Свойства',
  )[0];
  assert.ok(tab !== undefined, 'вкладка «Свойства» есть');
  tab!.click();
  await tick(160);
  await tick(160);

  const box = bodyEl().querySelector('.te-split');
  assert.ok(box !== null, 'контейнер групп редактора типа смонтирован');
  const groups = box!.children.filter((node) => node.classList.contains('group'));
  assert.equal(groups.length, 2, 'две сворачиваемые группы свойств');
  const splitter = box!.children.find((node) => node.classList.contains('te-splitter'));
  assert.ok(splitter !== undefined, 'между группами есть полоса `.te-splitter`');
  (splitter as any).setPointerCapture = (): void => undefined;
  (splitter as any).releasePointerCapture = (): void => undefined;
  const header = (index: number): ShimElement => {
    const node = groups[index]!.querySelector(':scope > .group-header');
    assert.ok(node !== null, `у группы ${index} есть заголовок`);
    return node!;
  };
  return {
    box: box!,
    groups,
    splitter: splitter!,
    setStateCalls: calls,
    header,
    collapse(index: number): void {
      const current = header(index);
      assert.equal(current.getAttribute('aria-expanded'), 'true', `группа ${index} развёрнута`);
      current.click();
      assert.equal(current.getAttribute('aria-expanded'), 'false', `группа ${index} свёрнута`);
    },
    expand(index: number): void {
      const current = header(index);
      assert.equal(current.getAttribute('aria-expanded'), 'false', `группа ${index} свёрнута`);
      current.click();
      assert.equal(current.getAttribute('aria-expanded'), 'true', `группа ${index} развёрнута`);
    },
    dispose(): void {
      for (let i = 0; i < 20; i += 1) closeDialog();
    },
  };
}

function pointer(target: ShimElement, type: string, y: number): void {
  target.emit(type, {
    bubbles: true,
    cancelable: true,
    pointerId: 1,
    pointerType: 'mouse',
    isPrimary: true,
    button: 0,
    buttons: type === 'pointerup' || type === 'pointercancel' ? 0 : 1,
    clientX: 10,
    clientY: y,
    preventDefault: () => undefined,
  });
}

async function press(target: ShimElement, key: string): Promise<boolean> {
  target.focus();
  const { dispatchKeyEvent } = await import('../src/renderer/lib/keymap.js');
  return dispatchKeyEvent({
    key,
    code: key,
    target,
    altKey: false,
    ctrlKey: false,
    shiftKey: false,
    metaKey: false,
    preventDefault: () => undefined,
  } as unknown as KeyboardEvent);
}

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

describe('менеджер типов: полоса `.te-splitter` только между двумя развёрнутыми группами (a232810c)', () => {
  it('обе группы развёрнуты: полоса видна, доля и aria активны', async () => {
    const h = await mountTypeEditor({ initialRatio: '0.6' });
    await flush();
    assert.equal(h.splitter.hidden, false, 'обе группы развёрнуты — полоса видна');
    assert.equal(h.splitter.getAttribute('role'), 'separator');
    assert.equal(h.splitter.getAttribute('tabindex'), '0');
    assert.equal(h.splitter.getAttribute('aria-disabled'), 'false');
    assert.equal(h.splitter.classList.contains('disabled'), false, 'класс disabled снят');
    assert.equal(h.groups[0]!.style.flex, '0 0 60%', 'сохранённая доля применена к верхней группе');
    assert.equal(h.groups[1]!.style.flex, '1 1 auto', 'нижняя группа добирает остаток');
    h.dispose();
  });

  it('сворачивание и разворачивание каждой группы скрывает и возвращает полосу', async () => {
    const h = await mountTypeEditor();
    await flush();

    h.collapse(0);
    assert.equal(h.splitter.hidden, true, 'свёрнута верхняя группа — полоса скрыта');
    assert.equal(h.splitter.getAttribute('aria-disabled'), 'true');
    assert.equal(h.splitter.classList.contains('disabled'), true);
    assert.equal(h.splitter.hasAttribute('tabindex'), false, 'скрытая полоса вне Tab-обхода');
    h.expand(0);
    assert.equal(h.splitter.hidden, false, 'верхняя развёрнута — полоса вернулась');
    assert.equal(h.splitter.getAttribute('aria-disabled'), 'false');
    assert.equal(h.splitter.classList.contains('disabled'), false);
    assert.equal(h.splitter.getAttribute('tabindex'), '0');

    h.collapse(1);
    assert.equal(h.splitter.hidden, true, 'свёрнута нижняя группа — полоса скрыта');
    assert.equal(h.splitter.getAttribute('aria-disabled'), 'true');
    assert.equal(h.splitter.classList.contains('disabled'), true);
    assert.equal(h.splitter.hasAttribute('tabindex'), false);
    h.expand(1);
    assert.equal(h.splitter.hidden, false, 'нижняя развёрнута — полоса вернулась');
    assert.equal(h.splitter.getAttribute('aria-disabled'), 'false');
    assert.equal(h.splitter.classList.contains('disabled'), false);
    assert.equal(h.splitter.getAttribute('tabindex'), '0');

    // Обе свёрнуты → полосы нет; разворот одной — всё ещё нет.
    h.collapse(0);
    h.collapse(1);
    assert.equal(h.splitter.hidden, true, 'обе свёрнуты — полосы нет');
    h.expand(1);
    assert.equal(h.splitter.hidden, true, 'развёрнута одна — полосы нет');
    h.expand(0);
    assert.equal(h.splitter.hidden, false, 'развёрнуты обе — полоса вернулась');
    h.dispose();
  });

  it('скрытая полоса бездействует для мыши и клавиатуры при свёрнутой любой группе', async () => {
    const h = await mountTypeEditor();
    await flush();
    h.box.clientHeight = 400;
    h.groups[0]!.rect = rect(380, 200);

    for (const collapsed of [0, 1]) {
      h.collapse(collapsed);
      assert.equal(h.splitter.hidden, true, `группа ${collapsed} свёрнута — полоса скрыта`);
      const flexBefore = h.groups[0]!.style.flex;
      const savedCalls = h.setStateCalls.length;

      pointer(h.splitter, 'pointerdown', 100);
      assert.equal(
        h.splitter.classList.contains('dragging'),
        false,
        'драг не начинается при свёрнутой группе',
      );
      pointer(h.splitter, 'pointermove', 150);
      pointer(h.splitter, 'pointerup', 150);

      assert.equal(await press(h.splitter, 'ArrowDown'), false, 'клавиатура полосу не задействует');
      assert.equal(h.groups[0]!.style.flex, flexBefore, 'раскладка не тронута бездействующей полосой');
      assert.equal(h.setStateCalls.length, savedCalls, 'доля в L4 не перезаписывается');
      h.expand(collapsed);
    }
    h.dispose();
  });

  it('CSS: скрытая и неактивная полоса `.te-splitter` не оставляет видимой полоски', () => {
    const css = readFileSync(
      resolve(import.meta.dirname, '..', 'src', 'renderer', 'styles', 'dialogs.css'),
      'utf8',
    );
    const ruleBody = (selector: string): string | null => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const match = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(css);
      return match?.[1] ?? null;
    };
    const hidden = ruleBody('.te-splitter[hidden]');
    assert.ok(hidden !== null, 'dialogs.css задаёт `.te-splitter[hidden]`');
    assert.match(hidden!, /display\s*:\s*none\b/, '[hidden] даёт display: none');
    const disabled = ruleBody('.te-splitter.disabled');
    assert.ok(disabled !== null, 'dialogs.css задаёт `.te-splitter.disabled`');
    assert.match(disabled!, /display\s*:\s*none\b/, '.disabled не оставляет видимую полоску');
  });

  it('обе развёрнуты: перетаскивание и клавиатура меняют долю и пишут L4', async () => {
    const h = await mountTypeEditor();
    await flush();
    h.box.clientHeight = 400;
    h.groups[0]!.rect = rect(380, 200);
    assert.equal(h.splitter.hidden, false);

    pointer(h.splitter, 'pointerdown', 100);
    assert.equal(h.splitter.classList.contains('dragging'), true, 'драг начат');
    pointer(h.splitter, 'pointermove', 135);
    pointer(h.splitter, 'pointerup', 135);
    assert.equal(h.groups[0]!.style.flex, '0 0 235px', 'высота 200 + 35 = 235 применена');
    assert.equal(h.groups[1]!.style.flex, '1 1 auto');
    assert.equal(h.splitter.hidden, false, 'полоса осталась видимой');
    assert.ok(
      h.setStateCalls.some(
        (call) =>
          call.networkId === NETWORK_ID &&
          call.key === UI_STATE_KEY.TYPE_EDITOR_PROPERTY_SPLIT &&
          call.value === String(235 / 400),
      ),
      'новая доля записана в L4',
    );

    // Клавиатура: стрелка вниз сдвигает на шаг 8 px и сохраняет долю.
    const callsBeforeKeyboard = h.setStateCalls.length;
    assert.equal(await press(h.splitter, 'ArrowDown'), true, 'стрелка обработана полосой');
    assert.equal(h.groups[0]!.style.flex, '0 0 208px', 'шаг клавиатуры 8 px от стартовой высоты');
    h.splitter.blur();
    assert.ok(
      h.setStateCalls.length > callsBeforeKeyboard,
      'клавиатурный сдвиг фиксирует долю при завершении',
    );
    h.dispose();
  });
});
