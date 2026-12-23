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
import { selfSourceAnchorSuite } from './guard-helpers.js';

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

/**
 * Команды-механизмы (решение заказчика 2026-12-05, ошибка `de2d7435`): панельный
 * уровень действует только при выбранной панели, поэтому командами палитры не
 * являются; в реестре и редакторе сочетаний остаются как есть.
 */
const PANEL_MECHANISM_IDS = [
  'panel.enter',
  'panel.enterTab',
  'panel.enterTabPrev',
  'panel.escape',
  'panel.toggle',
  'panel.collapse',
  'panel.expand',
] as const;

/**
 * Механизмы отмены по умолчанию (`Escape`) — второй класс решения 2026-12-05:
 * отмена правки поля/строки/публикации не является командой палитры. Остальные
 * Escape-записи реестра — клавиатурные механизмы без `panels` (диалог, меню,
 * подсказки, лупа, предпросмотр, виджеты) — в палитру не попадали и раньше.
 */
const ESCAPE_CANCEL_IDS = [
  'thought.title.cancel',
  'synonyms.cancel',
  'publication.title.cancel',
  'task-row.cancel',
  'comment.cancel',
] as const;

/**
 * Команды внутренних областей экрана (`SCOPE_PANELS`): без активной каретки в
 * области они в списке не показываются (решение заказчика 2026-12-05, ошибка
 * `a2163636`).
 */
const AREA_COMMAND_IDS = [
  'thought.title.save',
  'synonyms.save',
  'task-row.save',
  'publication.title.save',
  'publicationDocument.moveBlockUp',
  'publicationDocument.moveBlockDown',
  'publicationDocument.back',
] as const;

/** Все поверхности, на которых команда области могла бы протечь в список. */
function areaLeaksOnEverySurface(): string[] {
  const leaksFound: string[] = [];
  const surfaces: Array<ReturnType<typeof paletteSurfaceFor>> = [
    ...SCREEN_PANELS.map((view) => paletteSurfaceFor('workspace.canvas', view, true)),
    paletteSurfaceFor('workspace.editor', 'map', true),
    paletteSurfaceFor('workspace.canvas', 'map', false),
  ];
  for (const surface of surfaces) {
    const ids = idsOn(surface);
    for (const id of AREA_COMMAND_IDS) {
      if (ids.includes(id)) leaksFound.push(`${String(surface)}: ${id}`);
    }
  }
  return leaksFound;
}

/** Все поверхности, на которых механизмы могли бы протечь в список. */
function mechanismLeaksOnEverySurface(): string[] {
  const leaksFound: string[] = [];
  const surfaces: Array<ReturnType<typeof paletteSurfaceFor>> = [
    ...SCREEN_PANELS.map((view) => paletteSurfaceFor('workspace.canvas', view, true)),
    paletteSurfaceFor('workspace.editor', 'map', true),
    paletteSurfaceFor('workspace.canvas', 'map', false),
  ];
  for (const surface of surfaces) {
    const ids = idsOn(surface);
    for (const id of [...PANEL_MECHANISM_IDS, ...ESCAPE_CANCEL_IDS]) {
      if (ids.includes(id)) leaksFound.push(`${String(surface)}: ${id}`);
    }
  }
  // Область комментария в правке — единственное состояние, где `comment.cancel`
  // был бы виден, если бы не признак «не для палитры».
  const commentState = {
    ...capturePaletteState('editor'),
    editor: true,
    commentArea: true,
    commentEditing: true,
    // Поле комментария с владельцем вложений — реальное состояние правки
    // (ошибка eb49417c): команда вставки картинки здесь доступна.
    commentAttachments: true,
  };
  const commentIds = buildPaletteEntries('', commentState).map((item) => item.id);
  for (const id of [...PANEL_MECHANISM_IDS, ...ESCAPE_CANCEL_IDS]) {
    if (commentIds.includes(id)) leaksFound.push(`comment-area: ${id}`);
  }
  return leaksFound;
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
  // Пробы глобальных переходов с ограничением по экранам (ошибка a2163636).
  defineActions([
    {
      id: 'probe.mapCommand',
      titleKey: 'action.thought.addParent',
      scopeTitleKey: 'action.scope.panelMap',
      scope: 'panel-map',
      panels: ['map'],
      defaultChords: ['Ctrl+Alt+Z'],
    },
    {
      id: 'probe.jumpFeed',
      titleKey: 'action.panel.jump.feed',
      scopeTitleKey: 'action.scope.global',
      scope: 'global',
      class: 'navigation',
      defaultChords: ['Ctrl+Alt+F'],
      paletteScreens: ['chronicle'],
    },
    {
      id: 'probe.jumpSearch',
      titleKey: 'action.panel.jump.search',
      scopeTitleKey: 'action.scope.global',
      scope: 'global',
      class: 'navigation',
      defaultChords: ['Ctrl+Alt+H'],
      paletteScreens: ['map'],
    },
    {
      id: 'probe.jumpFilters',
      titleKey: 'action.panel.jump.filters',
      scopeTitleKey: 'action.scope.global',
      scope: 'global',
      class: 'navigation',
      defaultChords: ['Ctrl+Alt+G'],
      paletteScreens: ['structures', 'chronicle', 'activity'],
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

describe('сторож состава палитры: команды-механизмы скрыты (ошибка de2d7435)', () => {
  it('панельный уровень и Escape-отмены не попадают в список ни на одной поверхности', () => {
    mountThoughtEditor();
    assert.deepEqual(mechanismLeaksOnEverySurface(), [], 'механизмов в палитре нет');
  });

  it('панельные команды остаются в реестре с сочетаниями и признаком «не для палитры»', () => {
    for (const id of PANEL_MECHANISM_IDS) {
      const action = getAction(id);
      assert.ok(action !== undefined, `${id} остаётся в реестре`);
      assert.equal(action?.palette, false, `${id} помечена «не для палитры»`);
      assert.ok((action?.defaultChords.length ?? 0) > 0, `${id} сохраняет сочетание`);
    }
    assert.deepEqual(getAction('panel.enter')?.defaultChords, ['Enter']);
    assert.deepEqual(getAction('panel.escape')?.defaultChords, ['Escape']);
  });

  it('Escape-отмены остаются в реестре с Escape и признаком «не для палитры»', () => {
    for (const id of ESCAPE_CANCEL_IDS) {
      const action = getAction(id);
      assert.ok(action !== undefined, `${id} остаётся в реестре`);
      assert.equal(action?.palette, false, `${id} помечена «не для палитры»`);
      assert.ok(
        action?.defaultChords.includes('Escape') === true,
        `${id} сохраняет Escape по умолчанию`,
      );
    }
  });
});

describe('сторож состава палитры: внутренние области и переходы (ошибка a2163636)', () => {
  it('команды внутренних областей без каретки в области скрыты на всех поверхностях', () => {
    mountThoughtEditor();
    assert.deepEqual(areaLeaksOnEverySurface(), [], 'команд областей без каретки нет');
  });

  it('каретка в области показывает её команду, чужие области остаются скрыты', () => {
    mountThoughtEditor();
    const state = {
      ...capturePaletteState(paletteSurfaceFor('workspace.canvas', 'map', true)),
      stack: ['global', 'thought-title'],
    };
    const ids = buildPaletteEntries('', state).map((item) => item.id);
    assert.ok(ids.includes('thought.title.save'), 'заголовок мысли активен — команда видна');
    assert.ok(!ids.includes('synonyms.save'), 'синонимы не активны — команда скрыта');
  });

  it('глобальный переход виден только на экранах со своей панелью', () => {
    const on = (view: ActionPanel): readonly string[] =>
      idsOn(paletteSurfaceFor('workspace.canvas', view, true));
    assert.ok(!on('map').includes('probe.jumpFeed'), 'на карте ленты записей нет');
    assert.ok(on('chronicle').includes('probe.jumpFeed'), 'на «Дневнике» лента есть');
    assert.ok(!on('map').includes('probe.jumpFilters'), 'на карте панели отборов нет');
    assert.ok(on('structures').includes('probe.jumpFilters'), 'на «Структурах» отборы есть');
    assert.ok(on('chronicle').includes('probe.jumpFilters'), 'на «Дневнике» отборы есть');
    assert.ok(on('activity').includes('probe.jumpFilters'), 'на «Событиях» отборы есть');
    assert.ok(!on('publications').includes('probe.jumpFilters'), 'на «Публикациях» отборов нет');
    // Строка поиска живёт только на «Карте» (§15.1): переход к ней — там же
    // (решение оркестратора 2026-12-05, ошибка a2163636).
    assert.ok(on('map').includes('probe.jumpSearch'), 'на карте переход к поиску есть');
    for (const view of ['structures', 'chronicle', 'activity', 'publications'] as const) {
      assert.ok(!on(view).includes('probe.jumpSearch'), `${view}: перехода к поиску нет`);
    }
    const editorIds = idsOn(paletteSurfaceFor('workspace.editor', 'map', true));
    assert.ok(
      !editorIds.includes('probe.jumpFeed') &&
        !editorIds.includes('probe.jumpFilters') &&
        !editorIds.includes('probe.jumpSearch'),
      'в редакторе мысли переходов по экранам нет',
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
const SELF_SOURCE_SKELETON_HASH = '61538b81362ca9de';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'плекс: смонтированный редактор мысли не даёт ни editor.*, ни comment.*, ни раскладки', hash: 'dfb02f146ec60e40' },
  { name: 'поверхность редактора: команды редактора и комментария видны, команда карты — нет', hash: 'f9c3b39c1b9978bf' },
  { name: 'на остальных экранных панелях команд редактора, комментария и раскладки нет', hash: 'd78cf9bea5215075' },
  { name: 'вне рабочего стола — только глобальные команды', hash: '2f8210247a9f0734' },
  { name: 'раскладка панелей скрыта везде, сочетания сохранены', hash: '678ae53e00baa554' },
  { name: 'панельный уровень и Escape-отмены не попадают в список ни на одной поверхности', hash: '45c88dd32edbd8d0' },
  { name: 'панельные команды остаются в реестре с сочетаниями и признаком «не для палитры»', hash: '860fc8934b627026' },
  { name: 'Escape-отмены остаются в реестре с Escape и признаком «не для палитры»', hash: 'c45028feac9a7fa0' },
  { name: 'команды внутренних областей без каретки в области скрыты на всех поверхностях', hash: 'bb31a8cb43201671' },
  { name: 'каретка в области показывает её команду, чужие области остаются скрыты', hash: 'eb7bcdb62fc517f2' },
  { name: 'глобальный переход виден только на экранах со своей панелью', hash: '46782d19fd229fc3' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(import.meta.url, 'guard-command-palette-composition.test.ts', SELF_SOURCE_SKELETON_HASH, SELF_SOURCE_ANCHORS);
