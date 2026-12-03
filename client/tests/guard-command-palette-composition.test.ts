/**
 * Сторож состава палитры команд — правило «глобальные + команды ТОЛЬКО текущей
 * поверхности» (ревизия 2026-12-03, карточка `b2425b36`; ошибки `908ab828`,
 * `11f31c82`; третий круг замечания о «чужих командах»).
 *
 * **Что охраняет.** Текущую поверхность определяет навигационное ядро
 * (`lib/palette-surface.ts` по `activePanel()`), а не видимость и не факт
 * монтажа DOM. Поэтому сторож ставит смонтированный и даже сфокусированный
 * редактор мысли на «плекс»: на карте команды `editor.*`/`editorGraph.*`/
 * `comment.*` обязаны отсутствовать, на поверхности редактора — быть. Так же
 * проверяются команды раскладки (`panel.move.*`): они помечены
 * `palette: false` и не показываются нигде, а их сочетания сохраняются.
 *
 * **Почему красный на старом составе.** Прежняя реализация выводила
 * поверхность из `store.state.activeView` и DOM (`detectEditorSurfaces`), поэтому
 * смонтированный редактор на карте утаскивал свои команды в палитру, а
 * `panel.move.*`, объявленные глобальными, попадали в список всегда.
 *
 * DOM — шим, как у `command-palette.test.ts`: проверяется модель состава, а не
 * каркас диалога.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';

function installShim(): void {
  const bodyEl = new ShimElement('body');
  const commentField = new ShimElement('div', 'md-field');
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    documentElement: new ShimElement('html'),
    body: bodyEl,
    activeElement: bodyEl,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    querySelectorAll: (selector: string) => {
      if (selector === '.editor') return ((globalThis as any).__editorHosts as ShimElement[]) ?? [];
      if (selector === '.md-field') return [];
      if (selector === '[data-etn-comment-field]') return [commentField];
      return [];
    },
  };
  const win = ((globalThis as any).window ?? ((globalThis as any).window = {})) as Record<
    string,
    unknown
  >;
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.innerWidth = 1200;
  win.innerHeight = 800;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
  (globalThis as any).HTMLElement = ShimElement;
}

installShim();

const {
  COMMENT_ACTION_DEFS,
  actionRegistryInternals,
  defineActions,
  getAction,
  registerMechanismActions,
} = await import('../src/renderer/lib/action-registry.js');
const keymap = await import('../src/renderer/lib/keymap.js');
const { PANEL_ACTION_DEFS } = await import('../src/renderer/lib/ui/panel-nav.js');
const { buildPaletteEntries, capturePaletteState } =
  await import('../src/renderer/lib/command-palette.js');
const { paletteSurfaceFor } = await import('../src/renderer/lib/palette-surface.js');

import type { ActionPanel } from '../src/renderer/lib/action-registry.js';

const SCREEN_PANELS: readonly ActionPanel[] = [
  'map',
  'structures',
  'chronicle',
  'activity',
  'publications',
];

/** Смонтированный редактор мысли и поле комментария: DOM-приманка старого состава. */
function mountThoughtEditor(): ShimElement {
  const host = new ShimElement('div', 'editor');
  host.append(new ShimElement('div', 'editor-header-row'));
  host.dataset['editorOwner'] = 'thought';
  (globalThis as any).document.body.append(host);
  (globalThis as any).__editorHosts = [host];
  return host;
}

function idsOn(surface: ReturnType<typeof paletteSurfaceFor>): readonly string[] {
  return buildPaletteEntries('', capturePaletteState(surface)).map((item) => item.id);
}

function leaks(ids: readonly string[]): string[] {
  return ids.filter(
    (id) =>
      id.startsWith('editor.') ||
      id.startsWith('editorGraph.') ||
      id.startsWith('comment.') ||
      id.startsWith('panel.move.'),
  );
}

beforeEach(() => {
  actionRegistryInternals.reset();
  keymap.keymapInternals.reset();
  registerMechanismActions();
  defineActions(COMMENT_ACTION_DEFS);
  defineActions(PANEL_ACTION_DEFS);
  // Проба команды карты: доказывает, что «своё» при этом не пропадает.
  defineActions([
    {
      id: 'probe.mapCommand',
      titleKey: 'action.thought.addParent',
      scopeTitleKey: 'action.scope.panelMap',
      scope: 'panel-map',
      panels: ['map'],
      defaultChords: ['Ctrl+Alt+Z'],
    },
  ]);
  (globalThis as any).__editorHosts = [];
});

describe('сторож состава палитры: чужие поверхности скрыты (ошибка 908ab828)', () => {
  it('плекс: смонтированный редактор мысли не даёт ни editor.*, ни comment.*, ни раскладки', () => {
    mountThoughtEditor();
    const ids = idsOn(paletteSurfaceFor('workspace.canvas', 'map', true));
    assert.deepEqual(leaks(ids), [], 'чужих команд на плексе нет');
    assert.ok(ids.includes('probe.mapCommand'), 'своя команда карты остаётся');
  });

  it('поверхность редактора: команды редактора и комментария видны, команда карты — нет', () => {
    mountThoughtEditor();
    const ids = idsOn(paletteSurfaceFor('workspace.editor', 'map', true));
    for (const id of ['editor.toggleActive', 'editorGraph.zoomIn', 'comment.bold']) {
      assert.ok(ids.includes(id), `${id} на своей поверхности видна`);
    }
    assert.ok(!ids.includes('probe.mapCommand'), 'команда карты на поверхности редактора скрыта');
  });

  it('на остальных экранных панелях команд редактора, комментария и раскладки нет', () => {
    mountThoughtEditor();
    for (const view of SCREEN_PANELS) {
      const ids = idsOn(paletteSurfaceFor('workspace.canvas', view, true));
      assert.deepEqual(leaks(ids), [], `${view}: чужих команд нет`);
    }
    // Поиск и служебные панели каркаса принадлежат текущему экрану, но не
    // редактору: команды редактора под ними тоже скрыты.
    for (const panelId of ['workspace.search', 'workspace.selection', 'workspace.toolbar']) {
      const ids = idsOn(paletteSurfaceFor(panelId, 'map', true));
      assert.deepEqual(leaks(ids), [], `${panelId}: чужих команд нет`);
      assert.ok(ids.includes('probe.mapCommand'), `${panelId}: команда карты остаётся своей`);
    }
  });

  it('вне рабочего стола — только глобальные команды', () => {
    mountThoughtEditor();
    assert.equal(paletteSurfaceFor('workspace.editor', 'map', false), null);
    const ids = idsOn(paletteSurfaceFor('workspace.editor', 'map', false));
    assert.deepEqual(leaks(ids), [], 'ни редактора, ни раскладки');
    assert.ok(!ids.includes('probe.mapCommand'), 'и ни одной панельной команды');
  });

  it('раскладка панелей скрыта везде, сочетания сохранены', () => {
    for (const view of SCREEN_PANELS) {
      const ids = idsOn(paletteSurfaceFor('workspace.canvas', view, true));
      assert.ok(
        ids.every((id) => !id.startsWith('panel.move.')),
        `${view}: раскладки в палитре нет`,
      );
    }
    for (const id of ['panel.move.up', 'panel.move.down', 'panel.move.left', 'panel.move.right']) {
      const action = getAction(id);
      assert.ok(action !== undefined, `${id} остаётся в реестре`);
      assert.equal(action?.palette, false, `${id} помечена «не для палитры»`);
      assert.ok((action?.defaultChords.length ?? 0) > 0, `${id} сохраняет сочетание`);
    }
    assert.deepEqual(getAction('panel.move.down')?.defaultChords, ['ArrowDown']);
  });
});
