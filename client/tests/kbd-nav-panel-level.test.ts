/**
 * Каретка холста на панельном уровне F6 (требование 7cf92fd8, задача 7a3e8ded):
 * при входе в панельный уровень пунктир `.kbd-cursor` снимается, позиция
 * `cursorId` сохраняется; при входе в панель (Enter/Escape) пунктир
 * возвращается на прежний узел. Повторный F6-цикл позицию не теряет.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { actionRegistryInternals, defineActions } from '../src/renderer/lib/action-registry.js';
import { keymapInternals, runAction } from '../src/renderer/lib/keymap.js';
import { currentElementInternals } from '../src/renderer/lib/ui/current-element.js';
import {
  PANEL_ACTION_DEFS,
  declarePanel,
  isPanelLevelActive,
  nextPanel,
  panelNavInternals,
  type PanelHandle,
} from '../src/renderer/lib/ui/panel-nav.js';
import {
  getCanvasCursor,
  initKbdNav,
  resetCanvasCursor,
  setCursor,
  syncCanvasCursor,
} from '../src/renderer/canvas/kbd-nav.js';
import { ShimElement } from './dom-shim.js';

type El = HTMLElement;

const CURSOR_CLS = 'kbd-cursor';
const LABEL_KEY = 'action.scope.global';

function makeElement(tag: string, className?: string): ShimElement {
  return new ShimElement(tag, className);
}

function shim(element: El): ShimElement {
  return element as unknown as ShimElement;
}

function installDocument(body: El): void {
  (globalThis as any).CSS = { escape: (value: string) => value };
  (globalThis as any).document = {
    activeElement: null as El | null,
    activeElementTracking: true,
    body,
    createElement: (tag: string) => makeElement(tag),
    createElementNS: (_ns: string, tag: string) => makeElement(tag),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    querySelector: () => null,
  };
}

/** Холст с облаками мыслей `a` и `b`. */
function makeCanvas(): { host: ShimElement; cloudOf: (id: string) => ShimElement } {
  const host = makeElement('div', 'canvas-host');
  host.tabIndex = 0;
  const clouds = new Map<string, ShimElement>();
  for (const id of ['a', 'b']) {
    const cloud = makeElement('div', 'cloud');
    cloud.setAttribute('data-id', id);
    host.append(cloud);
    clouds.set(id, cloud);
  }
  return {
    host,
    cloudOf: (id: string) => clouds.get(id)!,
  };
}

/** Один объявленный экранный холст-панель с фокусируемым узлом для входа. */
function makePanel(): PanelHandle {
  const root = makeElement('div');
  const button = makeElement('button');
  root.append(button);
  return declarePanel({
    id: 'probe.canvas-panel',
    labelKey: LABEL_KEY,
    root: root as unknown as HTMLElement,
    firstFocusable: () => button as unknown as HTMLElement,
  });
}

function cursorFrames(host: ShimElement): string[] {
  return [...host.querySelectorAll(`.${CURSOR_CLS}`)].map((el) => el.getAttribute('data-id') ?? '');
}

describe('каретка холста на панельном уровне', () => {
  let host: ShimElement;
  let cloudOf: (id: string) => ShimElement;

  beforeEach(() => {
    (globalThis as any).HTMLElement = ShimElement;
    keymapInternals.reset();
    actionRegistryInternals.reset();
    currentElementInternals.reset();
    panelNavInternals.reset();
    resetCanvasCursor();
    defineActions(PANEL_ACTION_DEFS);
    const body = makeElement('body');
    installDocument(body as unknown as HTMLElement);
    const canvas = makeCanvas();
    host = canvas.host;
    cloudOf = canvas.cloudOf;
    initKbdNav(host as unknown as HTMLElement);
  });

  it('F6 с холста снимает пунктир, сохраняя позицию каретки', () => {
    setCursor('a');
    assert.deepEqual(cursorFrames(host), ['a'], 'пунктир стоит на текущей мысли');

    makePanel();
    nextPanel();
    assert.deepEqual(cursorFrames(host), [], 'панельный уровень — пунктир снят');
    assert.equal(getCanvasCursor(), 'a', 'позиция каретки не потеряна');
  });

  it('Enter возвращает пунктир на прежний узел (resume)', () => {
    setCursor('a');
    makePanel();
    nextPanel();
    assert.deepEqual(cursorFrames(host), []);

    runAction('panel.enter');
    assert.equal(isPanelLevelActive(), false, 'уровень снят входом');
    assert.deepEqual(cursorFrames(host), ['a'], 'вход в панель вернул пунктир');
    assert.equal(getCanvasCursor(), 'a');
  });

  it('Escape возвращает пунктир на прежний узел (resume)', () => {
    setCursor('b');
    makePanel();
    nextPanel();
    assert.deepEqual(cursorFrames(host), []);

    runAction('panel.escape');
    assert.deepEqual(cursorFrames(host), ['b'], 'выход по Escape вернул пунктир');
    assert.equal(getCanvasCursor(), 'b');
  });

  it('повторный F6-цикл не теряет позицию каретки', () => {
    setCursor('a');
    makePanel();
    const second = makePanel();
    nextPanel();
    nextPanel();
    nextPanel();
    assert.deepEqual(cursorFrames(host), [], 'рамка ходит по циклу — пунктир молчит');
    assert.equal(getCanvasCursor(), 'a', 'позиция пережила весь цикл');

    runAction('panel.enter');
    assert.deepEqual(cursorFrames(host), ['a'], 'после цикла пунктир вернулся на прежний узел');

    second.remove();
  });

  it('перерисовка холста в панельном уровне не возвращает пунктир и фокус', () => {
    setCursor('a');
    makePanel();
    nextPanel();
    const body = (globalThis as any).document.body as ShimElement;
    assert.equal(shim(body as unknown as El).focused, true, 'фокус в body');

    syncCanvasCursor();
    assert.deepEqual(cursorFrames(host), [], 'sync в панельном уровне пунктир не рисует');
    assert.equal(getCanvasCursor(), 'a');
    assert.equal(shim(cloudOf('b') as unknown as El).focused, false, 'фокус не отобран у body');
  });
});
