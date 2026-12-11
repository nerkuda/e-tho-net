/**
 * Structural checks for the local graph (задача 8ab775d9 + приёмка 0.8.1;
 * веерная раскладка T2 — задача 0a8eef07, ADR «веерная раскладка мини-графа
 * вместо d3-force»; модель шариков и полная загрузка — T1 608c9f2f).
 *
 * Прежний тест гонял buildMiniGraph под DOM-шином; после перехода на
 * d3-selection/zoom/drag модуль требует живого DOM (selection-обвязка,
 * ownerDocument, событийная система d3) — как соседние структурные тесты
 * (editor-tabs-structure, editor-splitter-fixed-height), проверяем якоря
 * исходника: единое пространство координат (мысли приклеены к линиям),
 * детерминированный веер вместо физики (позиции из чистой раскладки, fit и
 * нижняя граница зума — из неё), drag без пересчёта соседей, зум/пан, стрелки
 * направления, hover-подсветка рёбер, облачка с оформлением мысли,
 * Ctrl-hover предпросмотр, а также проводку чистой модели шариков и полную
 * загрузку соседей/связей/свойств.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, type TestContext } from 'node:test';

import {
  GRAPH_RELOAD_COALESCE_MS,
  createGraphReloadCoalescer,
} from '../src/renderer/editor/graph-reload-coalescer.js';
import {
  graphEventAffects,
  type GraphEventLike,
} from '../src/renderer/editor/mini-graph-model.js';
import { MINI_GRAPH_BALL_DIAMETER } from '../src/renderer/editor/mini-graph-layout.js';
import { assembledStylesFile } from './renderer-css.js';

const SRC = {
  graph: resolve(import.meta.dirname, '..', 'src', 'renderer', 'editor', 'mini-graph.ts'),
  graphTab: resolve(import.meta.dirname, '..', 'src', 'renderer', 'editor', 'graph-tab.ts'),
  model: resolve(import.meta.dirname, '..', 'src', 'renderer', 'editor', 'mini-graph-model.ts'),
  editor: resolve(import.meta.dirname, '..', 'src', 'renderer', 'editor', 'editor.ts'),
  properties: resolve(import.meta.dirname, '..', 'src', 'renderer', 'editor', 'properties.ts'),
  trash: resolve(import.meta.dirname, '..', 'src', 'renderer', 'trash.ts'),
  contextMenu: resolve(import.meta.dirname, '..', 'src', 'renderer', 'canvas', 'context-menu.ts'),
  registry: resolve(import.meta.dirname, '..', 'src', 'renderer', 'lib', 'action-registry.ts'),
  routes: resolve(import.meta.dirname, '..', 'src', 'renderer', 'lib', 'locales', 'ru.ts'),
  en: resolve(import.meta.dirname, '..', 'src', 'renderer', 'lib', 'locales', 'en.ts'),
  zh: resolve(import.meta.dirname, '..', 'src', 'renderer', 'lib', 'locales', 'zh.ts'),
  layout: resolve(import.meta.dirname, '..', 'src', 'renderer', 'editor', 'mini-graph-layout.ts'),
  css: assembledStylesFile(),
};

function readText(path: string): string {
  return readFileSync(path, 'utf8');
}

describe('локальный граф: веерная раскладка и d3-zoom/drag (T2, 0a8eef07)', () => {
  it('d3-force выведен, позиции — из чистой веерной раскладки; drag и зум на месте', () => {
    const src = readText(SRC.graph);
    assert.ok(
      !src.includes("from 'd3-force'") && !src.includes('forceSimulation'),
      'физика d3-force удалена ADR «веерная раскладка вместо d3-force»',
    );
    assert.ok(src.includes("from 'd3-zoom'"), 'imports d3-zoom');
    assert.ok(src.includes("from 'd3-drag'"), 'imports d3-drag');
    assert.ok(
      src.includes('computeMiniGraphLayout('),
      'позиции узлов считает чистая раскладка T2',
    );
    assert.ok(
      /drag<SVGGElement, GNode>\(\)/.test(src),
      'node drag behaviour is wired',
    );
    assert.ok(
      !src.includes('alphaTarget'),
      'drag не «дожимает» симуляцию — соседи стоят на месте',
    );
  });

  it('линии и узлы живут в ОДНОМ пространстве координат (zoom двигает их вместе)', () => {
    const src = readText(SRC.graph);
    assert.ok(
      src.includes("'mini-graph-world'"),
      'a single world group carries the zoom transform',
    );
    assert.ok(
      /applyWorldTransform\(event\.transform\.toString\(\)\)/.test(src),
      'zoom applies one transform to the world layers (not per-layer viewBox)',
    );
    assert.ok(
      /const worldLayers = \[world, overlayWorld, ballOverlayWorld\]/.test(src),
      'основной слой, слой узлов и слой шарика двигаются одним трансформом',
    );
    assert.ok(
      !src.includes("setAttribute('viewBox'"),
      'статика viewBox не масштабирует второй раз — единственный масштаб даёт трансформ',
    );
    assert.ok(
      /translate\(\$\{node\.x\},\$\{node\.y\}\)/.test(src),
      'nodes and balls are positioned in world coordinates',
    );
  });

  it('зум — колесо, пан — ЛЕВАЯ кнопка (правая холст не двигает)', () => {
    const src = readText(SRC.graph);
    assert.ok(
      /event\.type === 'wheel' \|\| \(event\.type === 'mousedown' && event\.button === 0\)/.test(
        src,
      ),
      'zoom filter: wheel or left button only (задача 6811d5e7, п.2)',
    );
    assert.ok(
      !/event\.button === 2/.test(src),
      'the right button no longer pans the canvas',
    );
    assert.ok(
      src.includes("t('miniGraph.kolesoZumLevayaKnopkaPustomuMestu')"),
      'the hint documents the left-button pan',
    );
    assert.ok(
      src.includes("addEventListener('contextmenu'"),
      'native context menu is suppressed on the canvas',
    );
  });

  it('рёбра: стрелка направления + hover с tooltip и оранжевой подсветкой мыслей', () => {
    const src = readText(SRC.graph);
    assert.ok(
      src.includes('mini-graph-edge-arrow'),
      'direction arrows are drawn on edges',
    );
    assert.ok(
      src.includes('mini-graph-edge-hit'),
      'a wide transparent hit-line is wired for hover',
    );
    assert.ok(
      /hit\.append\(title\)/.test(src),
      'the hit-line carries an SVG <title> tooltip with the link type name',
    );
    assert.ok(
      src.includes("'edge-hi'"),
      'hovering an edge highlights both endpoint clouds',
    );
    assert.ok(
      /raiseNode\(hoverAnchor\)/.test(src) &&
        /raiseNode\(edge\.member\)/.test(src) &&
        src.includes('node.g?.parentNode?.appendChild(node.g)'),
      'highlighted nodes and balls are raised inside their own layer',
    );
    const css = readText(SRC.css);
    assert.ok(
      css.includes('.mini-node.edge-hi .mini-node-cloud'),
      'CSS paints the orange highlight frame',
    );
  });

  it('облачка мыслей — фабричные HTML-облачка в <foreignObject>: значок, цвета, шрифт, dim, корзина', () => {
    const src = readText(SRC.graph);
    for (const anchor of [
      'createThoughtCloud(', // пилюля собирается общей фабрикой
      "profile: 'graph'", // профиль узла мини-графа
      'foreignObject', // HTML-облачко положено в SVG поверх линий
      'measureCloudWidth', // ширина пилюли замеряется по раскладке, не по символам
    ]) {
      assert.ok(src.includes(anchor), `node rendering includes ${anchor}`);
    }
    assert.ok(
      src.includes('markThoughtCommentPreview'),
      'Ctrl+hover preview is wired on nodes',
    );
  });

  it('пилюлю собирает общая фабрика облачка, а не чтение визуальных полей ref', () => {
    const src = readText(SRC.graph);
    assert.ok(
      src.includes("import { createThoughtCloud } from '../lib/thought-cloud.js'"),
      'node clouds come from the shared factory',
    );
    assert.ok(
      !src.includes('node.ref.icon !== null') &&
        !src.includes('node.ref.icon_kind') &&
        !src.includes('ref.bg_color') &&
        !src.includes('ref.fg_color'),
      'the pill does not read the ref visual fields directly',
    );
    assert.ok(
      !readText(SRC.graphTab).includes('inheritFromType'),
      'graph-tab does not hand-roll type inheritance',
    );
  });

  it('пилюля центрирована на узле (foreignObject x/y) — облачко внутри неё', () => {
    const src = readText(SRC.graph);
    assert.ok(
      src.includes("fo.setAttribute('x', String(-node.width / 2))"),
      'cloud container is centered horizontally',
    );
    assert.ok(
      src.includes("fo.setAttribute('y', String(-node.height / 2))"),
      'cloud container is centered vertically',
    );
  });

  it('клики как на канвасе: Ctrl+клик — выделение, одиночный отложен (dblclick успевает)', () => {
    const src = readText(SRC.graph);
    assert.ok(src.includes('actions: {'), 'node gestures come from the factory actions');
    assert.ok(
      src.includes('toggleSelection([id])'),
      'Ctrl+click toggles the selection panel membership',
    );
    assert.ok(src.includes('onCtrlClick'), 'Ctrl/Cmd+click action is wired through the factory');
    assert.ok(
      !/on\('start', \(\) => \{\s*draggedByDrag\.add/.test(src),
      'the drag-suppression flag is NOT set on drag start (mousedown)',
    );
    assert.ok(
      /on\('drag', \(event\) => \{[\s\S]*?draggedByDrag\.add\(cloud\)/.test(src),
      'the drag-suppression flag is set on actual movement only',
    );
  });

  it('типы связей видны всегда: постоянная подпись на середине ребра', () => {
    const src = readText(SRC.graph);
    assert.ok(src.includes('mini-graph-edge-label'), 'edges carry a persistent type label');
    const css = readText(SRC.css);
    assert.ok(css.includes('.mini-graph-edge-label'), 'CSS styles the persistent edge label');
  });

  it('ровно одна стрелка на ребро; встречные связи разведены по полосам — ошибка 6452c840', () => {
    const src = readText(SRC.graph);
    const arrowCreations = src.match(/svgEl\('polygon'\)/g) ?? [];
    assert.equal(arrowCreations.length, 1, 'one arrow polygon factory call per edge loop');
    assert.equal(
      (src.match(/'mini-graph-edge-arrow'/g) ?? []).length,
      1,
      'the arrow is drawn once per edge',
    );
    assert.ok(
      /for \(const layoutEdge of layout\.edges\)/.test(src),
      'рёбра и полосы берутся у чистой раскладки T2',
    );
    assert.ok(src.includes('laneOffset: layoutEdge.laneOffset'), 'every edge carries its lane offset');
    assert.ok(
      src.includes('buildMiniGraphEdgeGeometry(') &&
        src.includes('laneOffset: edge.laneOffset'),
      'the lane shift and arrow are applied by the shared pure geometry',
    );
    assert.ok(
      /edgeTypeName\(type, oriented\.fromCenter\)/.test(src),
      'the line label is the side name of the central thought',
    );
  });

  it('линии оформляются кастомными свойствами (подсветка не перебивается) — п.4', () => {
    const src = readText(SRC.graph);
    assert.ok(src.includes("setProperty('--edge-color'"), 'edge colour is a CSS custom property');
    assert.ok(src.includes("setProperty('--edge-width'"), 'edge width follows the type');
    const css = readText(SRC.css);
    assert.ok(
      css.includes('stroke: var(--edge-color, var(--border-strong))'),
      'CSS falls back to the neutral colour when the type sets none',
    );
    assert.ok(
      /\.mini-graph-edge-arrow\s*\{[^}]*fill: var\(--edge-color/.test(css),
      'the arrow shares the line colour',
    );
  });

  it('помеченное на удаление ребро отличимо: приглушение, пунктир, тултип, метка корзины — 355319d4', () => {
    const src = readText(SRC.graph);
    assert.ok(src.includes('isTrashedEdge('), 'trash state comes from the pure model');
    assert.ok(
      src.includes("'mini-graph-edge trashed'") && src.includes("'mini-graph-edge-arrow trashed'"),
      'the dimming class is applied to the line and its arrow',
    );
    assert.ok(
      /edgeTooltip\(\s*typeName,/.test(src) && /trashed,\s*\)/.test(src),
      'the edge tooltip carries the «(в корзине)» marker',
    );
    assert.ok(
      src.includes("svgEl('foreignObject')") && src.includes("'mini-graph-edge-trash'"),
      'the trash badge is an SVG foreignObject over the line',
    );
    assert.ok(
      /openTrashedLinkDialog\(linkId\)/.test(src) && src.includes("import('../trash.js')"),
      'the badge opens the link delete/restore dialog (lazy import, no cycle)',
    );
    assert.ok(
      /badgeEl\.setAttribute\('x', String\(bx - TRASH_BADGE_SIZE \/ 2\)\)/.test(src),
      'the badge follows the edge geometry every frame',
    );
    const css = readText(SRC.css);
    assert.ok(css.includes('.mini-graph-edge.trashed'), 'CSS dims the trashed line');
    assert.ok(css.includes('.mini-graph-edge-trash'), 'CSS styles the badge container');
    const model = readText(SRC.model);
    assert.ok(model.includes('TRASHED_EDGE_DASH'), 'the dash rule lives in the model');
    assert.ok(model.includes('isTrashedEdge(link)'), 'the model decides the trashed dash');
  });

  it('T2: fit и нижняя граница зума — из раскладки, drag перерисовывает только свои рёбра', () => {
    const src = readText(SRC.graph);
    assert.ok(
      src.includes('scaleExtent([layout.minScale, MAX_ZOOM_SCALE])'),
      'd3-zoom получает нижнюю границу из раскладки, а не константу 0.3',
    );
    assert.ok(
      /computeMiniGraphLayout\(\{\s*\.\.\.layoutInput,\s*viewport: \{ width, height \}/.test(src) &&
        src.includes('applyScaleExtent(measured.minScale)'),
      'после замера контейнера fitScale/minScale пересчитываются',
    );
    assert.ok(
      /zoomIdentity\s*\.translate\(width \/ 2, height \/ 2\)\s*\.scale\(measured\.fitScale\)\s*\.translate\(-measured\.bbox\.centerX, -measured\.bbox\.centerY\)/.test(
        src,
      ),
      'стартовый вид центрирует bbox веера и вписывает его в контейнер (S2)',
    );
    assert.ok(
      src.includes('new ResizeObserver(') && src.includes('resizeObserver.observe(viewport)'),
      'fit применяется по фактическому размеру вкладки',
    );
    assert.ok(
      src.includes('drawsByNode.get(node)') && src.includes('paintEdge(draw)'),
      'при перетаскивании перерисовываются только рёбра перемещаемой мысли',
    );
    assert.ok(
      src.includes(
        'bindGraphZoomKeys(svg, zoomBehavior, () => resetTransform, resetLayout)',
      ) &&
        src.includes('zoomBehavior.transform(select(svg), resetTransform())') &&
        src.includes('resetTransform = zoomIdentity.translate(width / 2, height / 2)'),
      'сброс зума — 100% с центром мысли в центре вида, раскладка не пересобирается',
    );
  });
});

describe('модель шариков и полная загрузка (T1, 608c9f2f)', () => {
  it('отрисовка строит группы чистой моделью и берёт счётчики из неё', () => {
    const graph = readText(SRC.graph);
    assert.ok(graph.includes('buildMiniGraphModel({'), 'groups come from the pure model');
    for (const anchor of [
      'properties: opts.propertyRows',
      'links: opts.links',
      'linkTypes: store.state.linkTypes',
      'collapsed: opts.collapsedKeys',
      'visibility,',
    ]) {
      assert.ok(graph.includes(anchor), `the model receives ${anchor}`);
    }
    assert.ok(
      graph.includes('graphStatEntries(model.stats)'),
      'header counters come from the same model, not a limit',
    );
    assert.ok(
      /setTooltip\(stat, entry\.tooltip\)/.test(graph),
      'every header stat carries an explanatory tooltip',
    );
    const model = readText(SRC.model);
    for (const key of [
      'miniGraph.neighbours',
      'miniGraph.hiddenThoughts',
      'miniGraph.hiddenThoughtsTooltip',
      'miniGraph.ballTooltip',
    ]) {
      assert.ok(model.includes(`t('${key}'`), `the model names «${key}»`);
    }
    assert.ok(!model.includes('miniGraph.hiddenMassovyh'), 'старый массовый счётчик удалён');
    assert.ok(!model.includes('miniGraph.moreNotPomestilos'), 'старый счётчик предела удалён');
  });

  it('строки свойств карточки центра читаются и передаются в модель', () => {
    const graphTab = readText(SRC.graphTab);
    assert.ok(
      /etn\.properties\.get\(\s*networkId,\s*'thought',\s*ctx\.ownerId\s*\)/.test(graphTab),
      'the ball labels come from the centre card rows',
    );
    assert.ok(
      /isLinkPropertyRow\(value\)/.test(graphTab) && graphTab.includes('propertyRows.push({'),
      'only link-property rows are passed to the grouping model',
    );
    assert.ok(
      /propertyRows,\s*\n\s*visibility,\s*\n\s*collapsedKeys: collapsedKeysFor\(ctx\.ownerId\)/.test(
        graphTab,
      ),
      'the graph receives rows, the network visibility snapshot and the session collapse set',
    );
    const model = readText(SRC.model);
    assert.ok(
      model.includes('export function isLinkPropertyRow('),
      'the row type guard lives in the pure model',
    );
  });

  it('соседи дочитываются страницами до total — скрытого предела 200 нет', () => {
    const graphTab = readText(SRC.graphTab);
    assert.ok(
      graphTab.includes('const NEIGHBOUR_PAGE = 200;'),
      'the page size is an explicit pagination step, not a hidden cap',
    );
    assert.ok(
      graphTab.includes('loadAllNeighbours(') &&
        /etn\.thoughts\.neighborsPage\(\s*networkId,\s*ctx\.ownerId,\s*dir,\s*limit,\s*offset,[\s\S]{0,220}?true,\s*true,\s*\)/.test(
          graphTab,
        ),
      'all neighbour pages are read through neighborsPage(limit, offset, showInactive, showTrash)',
    );
    assert.ok(
      !/etn\.thoughts\.neighbors\(networkId, ctx\.ownerId/.test(graphTab),
      'the old single-page neighbours call is gone',
    );
    assert.ok(
      /etn\.links\.listByThought\(networkId, ctx\.ownerId, true, true\)/.test(graphTab),
      'all links come from listByThought with both visibility flags, without a type filter',
    );
    assert.ok(
      graphTab.includes('flattenThoughtLinks(grouped)'),
      'grouped links are unwrapped by the pure model',
    );
    assert.ok(
      !graphTab.includes('as unknown as Link[]'),
      'no blind cast of the grouped response to Link[] remains',
    );
  });

  it('резолв соседей — порциями ≤100 до полного списка, без нейтральных заполнителей', () => {
    const graphTab = readText(SRC.graphTab);
    assert.ok(graphTab.includes('const RESOLVE_BATCH = 100;'), 'server resolve limit is explicit');
    assert.ok(
      /resolveAllInBatches\(ids, RESOLVE_BATCH, \(batch\) =>\s*\n?\s*etn\.thoughts\.resolve\(networkId, \[\.\.\.batch\]\)/.test(
        graphTab,
      ),
      'resolve goes batch by batch and covers every neighbour',
    );
    assert.ok(
      !/neighbours\.slice\(0,\s*RESOLVE_BATCH\s*-\s*1\)/.test(graphTab),
      'the old 99-neighbour slice is gone',
    );
  });

  it('скрытые настройками связи не рисуются, но остаются в снимке событий', () => {
    // Связь, скрытая сетевой настройкой (неактивная при выключенной настройке
    // неактуальных, помеченная при выключенной корзине, ребро к скрытому
    // концу), не даёт пилюлю без ребра. Её id остаётся в `hiddenLinkIds`:
    // активация/восстановление приходят `link.updated` без смены концов, и по
    // этому набору фильтр событий пересобирает граф (задача 2028c5e8).
    const graphTab = readText(SRC.graphTab);
    assert.ok(
      /for \(const link of links\) \{[\s\S]*?neighbours\.push\(\{ id: otherId, title: '' \}\);/.test(
        graphTab,
      ),
      'снимок соседей строится по полному списку связей — скрытый конец не теряется',
    );
    assert.ok(
      /const visibleLinks = links\.filter\(/.test(graphTab) &&
        /isLinkVisible\(link, visibility\)/.test(graphTab) &&
        /thoughtVisible\(link\.source_id\)/.test(graphTab) &&
        /thoughtVisible\(link\.target_id\)/.test(graphTab) &&
        /links = visibleLinks;/.test(graphTab),
      'в отрисовку попадают только связи, видимые по сетевым настройкам',
    );
    assert.ok(
      /for \(const link of links\) \{\s*\n\s*if \(!visibleLinkIds\.has\(link\.id\)\) state\.hiddenLinkIds\.add\(link\.id\);/.test(
        graphTab,
      ),
      'скрытые id отложены в снимке панели для пересборки при возврате',
    );
    // Активация неактивной связи остаётся отдельной веткой: её id есть и в
    // `inactiveLinkIds`, и (при выключенной настройке) в `hiddenLinkIds`.
    assert.ok(
      /for \(const link of links\) \{\s*\n\s*if \(link\.active !== true\) state\.inactiveLinkIds\.add\(link\.id\);/.test(
        graphTab,
      ),
      'неактивные id по-прежнему отложены для распознавания активации',
    );
  });

  it('свёрнутость живёт в памяти вкладки по ownerId и переживает пересборку', () => {
    const graphTab = readText(SRC.graphTab);
    assert.ok(
      graphTab.includes('const collapsedByOwner = new Map<string, Set<string>>();'),
      'collapse keys are kept in tab memory per owner',
    );
    assert.ok(
      /function collapsedKeysFor\(ownerId: string\): Set<string>/.test(graphTab),
      'one stable set is reused for the owner across rebuilds',
    );
    assert.ok(
      graphTab.includes('collapsedKeys: collapsedKeysFor(ctx.ownerId)'),
      'the rebuild passes the same set to the model',
    );
  });

  it('коалесцер: пара property-value.* + link.* — одна пересборка, посторонние — ноль, вне окна — две', (t: TestContext) => {
    // Поведенческий тест вынесенной коалесценции, а не сверка исходника.
    // События проходят через реальный фильтр `graphEventAffects` и реальный
    // коалесцер; таймеры подменены, поэтому окно проверяется точно.
    // Тик — литералом 50: импортированная константа скрывала бы мутацию окна.
    assert.equal(GRAPH_RELOAD_COALESCE_MS, 50, 'окно коалесценции — 50 мс (T1 DoD)');
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const pane = { ownerId: 'center' };
    const coalescer = createGraphReloadCoalescer<typeof pane>();
    const context = {
      ownerId: 'center',
      linkIds: new Set(['own-link']),
      neighbourIds: new Set(['neighbour']),
      propertyIds: new Set(['property']),
    };
    let reloads = 0;
    const reload = (): void => {
      reloads += 1;
    };
    const onEvent = (event: GraphEventLike): void => {
      if (graphEventAffects(event, context)) coalescer.schedule(pane, reload);
    };

    // Одно изменение свойства-связи: проекция `property-value.set` и её
    // `link.created` в одном окне — ровно одна пересборка.
    onEvent({
      type: 'property-value.set',
      data: { owner_type: 'thought', owner_id: 'center', property_id: 'property' },
    });
    onEvent({
      type: 'link.created',
      data: { link: { id: 'new-link', source_id: 'center', target_id: 'neighbour' } },
    });
    t.mock.timers.tick(50);
    assert.equal(reloads, 1, 'пара property-value.* + link.* — одна пересборка');

    // Посторонние события не доходят до коалесцера: правка чужой мысли и
    // чужой связи — ноль пересборок.
    onEvent({ type: 'thought.updated', data: { id: 'foreign', changes: { title: 'X' } } });
    onEvent({
      type: 'link.updated',
      data: { id: 'foreign-link', changes: { width: 3 } },
    });
    t.mock.timers.tick(50);
    assert.equal(reloads, 1, 'постороннее событие не пересобирает граф');

    // События вне окна — две отдельные пересборки.
    onEvent({
      type: 'property-value.set',
      data: { owner_type: 'thought', owner_id: 'center', property_id: 'property' },
    });
    t.mock.timers.tick(50);
    assert.equal(reloads, 2, 'первое событие вне окна — своя пересборка');
    onEvent({
      type: 'link.created',
      data: { link: { id: 'late-link', source_id: 'center', target_id: 'neighbour' } },
    });
    t.mock.timers.tick(50);
    assert.equal(reloads, 3, 'второе событие вне окна — вторая пересборка');

    // Окно не продлевается событием того же ключа: schedule на t=0, повторное
    // событие на 25 мс, тик ещё 25 мс — ровно одна пересборка. Снятый ранний
    // `if (isKey(key)) return;` переставил бы таймер на t=25 и дал 0.
    const partialPane = { ownerId: 'partial' };
    const partial = createGraphReloadCoalescer<typeof partialPane>();
    let partialReloads = 0;
    const partialReload = (): void => {
      partialReloads += 1;
    };
    partial.schedule(partialPane, partialReload);
    t.mock.timers.tick(25);
    partial.schedule(partialPane, partialReload);
    t.mock.timers.tick(25);
    assert.equal(
      partialReloads,
      1,
      'повторное событие в середине окна не продлевает его',
    );
    t.mock.timers.tick(25);
    assert.equal(partialReloads, 1, 'окно закрылось на 50 мс, лишней пересборки нет');

    // Уничтоженная панель снимает отложенную пересборку: тик окна не зовёт reload.
    coalescer.schedule(pane, reload);
    assert.equal(coalescer.hasPending(pane), true, 'пересборка поставлена в окно');
    coalescer.cancel(pane);
    assert.equal(coalescer.hasPending(pane), false, 'отложенная пересборка снята');
    t.mock.timers.tick(50);
    assert.equal(reloads, 3, 'снятая пересборка не срабатывает');

    // Проводка: вкладка использует вынесенный коалесцер, а не свой таймер.
    const graphTab = readText(SRC.graphTab);
    assert.match(
      graphTab,
      /import \{ createGraphReloadCoalescer \} from '\.\/graph-reload-coalescer\.js';/,
      'graph-tab берёт коалесцер из тестируемого модуля',
    );
    assert.match(
      graphTab,
      /const graphReload = createGraphReloadCoalescer<GraphPaneState>\(\);/,
      'коалесцер создан на состояние панели',
    );
    assert.ok(
      /if \(!graphEventAffects\(evt, state\)\) return;[\s\S]*?scheduleReload\(state\);/.test(
        graphTab,
      ),
      'realtime path goes through the coalescing scheduler',
    );
    const model = readText(SRC.model);
    for (const type of ['property-value.set', 'property-value.deleted']) {
      assert.ok(model.includes(`case '${type}':`), `the model reacts to ${type}`);
    }
    assert.ok(
      model.includes("case 'property-definition.updated':") &&
        model.includes("case 'property-registry.updated':"),
      'property renames rebuild the ball labels',
    );
  });

  it('пределы наглядности сняты: все видимые рёбра модели становятся линиями', () => {
    const graph = readText(SRC.graph);
    const graphTab = readText(SRC.graphTab);
    assert.ok(!/\bmass\s*:/.test(graphTab), 'graph-tab passes no second mass map');
    // Круг 4: рёбра рисует чистая раскладка по видимости модели — прямые
    // линии плюс линии всех раскрытых шариков; скрытые мысли линий не имеют.
    // Отсутствие старых порогов/чипа «+N» держит греп-сторож
    // `guard-mini-graph-limits.test.ts`.
    assert.ok(
      graph.includes('for (const layoutEdge of layout.edges)') &&
        graph.includes('for (const group of model.groups)') &&
        graph.includes('for (const link of group.links) visibleLinks.push(link)'),
      'every visible model edge is drawn — no hidden remainder',
    );
  });

  it('подписи шариков различаются стороной при совпадении имён', () => {
    const model = readText(SRC.model);
    assert.ok(
      model.includes("t('miniGraph.outgoing')") && model.includes("t('miniGraph.incoming')"),
      'colliding labels take the side from i18n',
    );
    assert.ok(
      model.includes('`${draft.labelBase} (${sideWord(draft.direction)})`'),
      'the side suffix is added only when base labels collide',
    );
  });
});

describe('отрисовка шариков, взаимодействие и восстановление (T3, 107e53d1)', () => {
  it('один узел на мысль: пилюли и шарики рисуются по геометрии раскладки T2', () => {
    const graph = readText(SRC.graph);
    for (const anchor of [
      'layout.nodes', // один узел на мысль (круг 4), без дублей экземпляров
      'layout.balls', // шарики на внутреннем кольце
      'nodeByThought.get(layoutEdge.thoughtId)',
      "kind: 'ball'",
      'miniGraphBallNodeId(ball.groupKey)',
      'ballPills',
    ]) {
      assert.ok(graph.includes(anchor), `отрисовка шариков включает ${anchor}`);
    }
    assert.ok(
      !graph.includes('layout.instances') && !graph.includes('instancePositionKey'),
      'модель экземпляров удалена: одна мысль — одна пилюля, встречные связи идут линиями к ней',
    );
    assert.ok(
      graph.includes('buildMiniGraphEdgeGeometry('),
      'геометрия линий остаётся общей с чистой раскладкой',
    );
  });

  it('имя свойства — на шарике; у линии шарика подписи нет, у одиночной — имя свойства', () => {
    const graph = readText(SRC.graph);
    assert.ok(
      graph.includes("group?.kind === 'ball'") &&
        graph.includes('lineLabelById.get(link.id) ?? typeName'),
      'у ветвей шарика подпись пустая, у одиночной линии — имя свойства из модели',
    );
    assert.ok(
      graph.includes('edgeTooltip(') && graph.includes('typeName,'),
      'тултип линии по-прежнему называет тип и фактическое направление',
    );
    const layout = readText(SRC.layout);
    assert.ok(
      layout.includes("hasLabel: group.kind !== 'ball' && link.type_id !== null"),
      'подпись геометрии рисуется только у одиночной типизированной связи',
    );
    assert.ok(
      graph.includes('edgeAnchor = (edge: GEdge): GNode => edge.ball ?? centerNode') &&
        graph.includes('ballAnchorShape(edge.ball)') &&
        graph.includes('width: ball.diameter') &&
        graph.includes('paintNodeEdges(ball)'),
      'линия развёрнутого шарика идёт ОТ ШАРИКА и обрезается по кружку; перетаскивание тянет линию',
    );
  });

  it('шарик — эталонный тумблер и бейдж; число живых связей видно всегда', () => {
    const graph = readText(SRC.graph);
    for (const anchor of [
      "from '../lib/ui/toggle.js'",
      "from '../lib/ui/badge.js'",
      'toggleButton({',
      'pressed: group.collapsed',
      'badge(String(ballBadgeCount(group))',
      "extraClass: 'mini-graph-ball-count'",
      'handle.root.append(count)',
      'ballTooltip(group)',
    ]) {
      assert.ok(graph.includes(anchor), `шарик собран из эталонов: ${anchor}`);
    }
    assert.ok(
      !/if \(group\.collapsed\) \{\s*\/\/ Число живых связей/.test(graph),
      'бейдж не спрятан в ветке свёрнутости — число видно и у развёрнутого шарика',
    );
    assert.ok(
      /group\.collapsed\s*\?\s*'mini-graph-ball mini-graph-ball--collapsed'/.test(graph),
      'свёрнутое состояние отличимо классом (и aria-pressed тумблера)',
    );
    assert.ok(
      !graph.includes('hiddenThoughtIds.length'),
      'бейдж не считает скрытые мысли — число берётся из живых связей свойства',
    );
    assert.ok(
      !graph.includes("'miniGraph.ballCount'") && !/\+\$\{.*length\}/.test(graph),
      'число на шарике — не «+N» и не склеено с подписью вручную',
    );
    assert.ok(
      graph.includes('onChange: (pressed) => onToggle?.(group.key, pressed)'),
      'клик/Enter/Space переключают свёрнутость через фасад',
    );
  });

  it('шарик — кружок фиксированного диаметра: имя снаружи, число внутри при свёртке', () => {
    const graph = readText(SRC.graph);
    for (const anchor of [
      'MINI_GRAPH_BALL_DIAMETER',
      'mini-graph-ball-label',
      'MINI_GRAPH_BALL_LABEL_GAP',
      'MINI_GRAPH_BALL_LABEL_HEIGHT',
      'measureBallLabelWidth(',
      'ball.diameter',
      'labelWidth',
    ]) {
      assert.ok(graph.includes(anchor), `отрисовка кружка: ${anchor}`);
    }
    assert.ok(
      !graph.includes('BALL_MIN_W') && !graph.includes('BALL_MAX_W'),
      'замер эллипса-пилюли удалён — диаметр фиксирован',
    );
    assert.ok(
      /fo\.setAttribute\('width', String\(ball\.diameter\)\)/.test(graph),
      'foreignObject кружка имеет диаметр, а не измеренную ширину текста',
    );
    const layout = readText(SRC.layout);
    for (const anchor of [
      'MINI_GRAPH_BALL_DIAMETER',
      'circleDiameter',
      'labelWidth',
      'miniGraphNodeBounds',
    ]) {
      assert.ok(layout.includes(anchor), `раскладка кружка: ${anchor}`);
    }
    const css = readText(SRC.css);
    assert.ok(
      /--mini-graph-ball-size:\s*\d+px/.test(css),
      'CSS объявляет фиксированный диаметр шарика',
    );
    assert.ok(
      /\.mini-graph-ball\s*\{[\s\S]*?width:\s*var\(--mini-graph-ball-size\)[\s\S]*?height:\s*var\(--mini-graph-ball-size\)[\s\S]*?border-radius:\s*50%/.test(
        css,
      ),
      'шарик — круг фиксированного размера, а не пилюля',
    );
    assert.ok(css.includes('.mini-graph-ball-label'), 'подпись шарика вынесена наружу');
    const declared = /--mini-graph-ball-size:\s*(\d+)px/.exec(css)?.[1];
    assert.equal(
      Number(declared),
      MINI_GRAPH_BALL_DIAMETER,
      'CSS-диаметр совпадает с константой раскладки',
    );
  });

  it('ребро центр↔шарик видно всегда: у свёрнутого и развёрнутого, стрелка по стороне', () => {
    const graph = readText(SRC.graph);
    for (const anchor of [
      'layout.ballEdges',
      'ballCenterEdge(',
      'ballEdges:',
      'mini-graph-ball-edge',
      'paintBallEdge(',
      'fromCenter',
    ]) {
      assert.ok(graph.includes(anchor), `ребро-узел шарика: ${anchor}`);
    }
    assert.ok(
      !graph.includes('collapsedBallEdge('),
      'ребро не спрятано за состоянием свёрнутости — линия центр↔шарик у развёрнутого тоже есть',
    );
    const model = readText(SRC.model);
    assert.ok(
      model.includes('export function ballCenterEdge('),
      'направление ребра шарика решает чистая модель',
    );
    const layout = readText(SRC.layout);
    for (const anchor of [
      'MiniGraphBallEdgeSpec',
      'ballEdges',
      'fromCenter ? center : ballShape',
      'fromCenter ? ballShape : center',
    ]) {
      assert.ok(layout.includes(anchor), `геометрия ребра-узла: ${anchor}`);
    }
    assert.ok(
      !/mini-graph-ball-edge[\s\S]{0,200}?liveLinks/.test(graph),
      'толщина мета-ребра по числу связей не вводится (решения заказчика нет)',
    );
  });

  it('круг 4: один узел на мысль, линии открытых шариков и hover подписи', () => {
    const graph = readText(SRC.graph);
    assert.ok(
      graph.includes('visible: new Set(model.visibleThoughtIds)'),
      'раскладка получает видимый набор модели (правила а/в)',
    );
    assert.ok(
      graph.includes('const nodeByThought = new Map('),
      'линия ищет единственную пилюлю по id мысли — без экземпляров',
    );
    assert.ok(
      graph.includes('for (const group of model.groups)') &&
        graph.includes('group.kind === \'ball\' && group.collapsed'),
      'линии свёрнутого шарика остаются внутри него',
    );
    assert.ok(
      graph.includes("label.classList.add('hovered')") &&
        graph.includes("label.classList.remove('hovered')"),
      'hover прямой линии подсвечивает её подпись',
    );
    const css = readText(SRC.css);
    assert.ok(
      css.includes('.mini-graph-edge-label.hovered'),
      'CSS подсвечивает подпись акцентом',
    );
    assert.ok(
      graph.includes('for (const group of model.balls)') && graph.includes('ballCenterEdge('),
      'ребро центр↔шарик строится для каждого шарика, а не только свёрнутого',
    );
  });

  it('drag шарика двигает только шарик, линии тянутся; клик после drag гасится по 3 px', () => {
    const graph = readText(SRC.graph);
    for (const anchor of [
      'const CLICK_SUPPRESS_PX = 3;',
      // Порог d3-drag обязан совпадать с собственным: по умолчанию 0 d3
      // подавляет клик уже при любом сдвиге (вердикт 92026ff5).
      '.clickDistance(CLICK_SUPPRESS_PX)',
      'client.x - state.startClientX',
      'const ballDrags = new Map<',
      'Math.hypot(dx, dy) > CLICK_SUPPRESS_PX',
      'ball.x = event.x',
      'paintNodeEdges(ball)',
      'state.moved = false;',
      'select(g)',
    ]) {
      assert.ok(graph.includes(anchor), `drag шарика: ${anchor}`);
    }
    assert.ok(
      /g\.addEventListener\(\s*'click',[\s\S]{0,220}?event\.stopPropagation\(\)/.test(graph),
      'клик после реального drag не доходит до кнопки-тумблера',
    );
    assert.ok(
      !/for \(const member of .*\)[^}]*member\.x = ball\.x/s.test(graph),
      'мысли шарика при его перетаскивании остаются на местах',
    );
  });

  it('позиция узла — id мысли, шарик group:<key>; старые составные записи читаются', () => {
    const graph = readText(SRC.graph);
    const layout = readText(SRC.layout);
    assert.ok(
      graph.includes('positionKey: node.id'),
      'одна мысль — один ключ позиции (круг 4: экземпляров больше нет)',
    );
    assert.ok(
      graph.includes("g.setAttribute('data-position-key', node.positionKey)") &&
        graph.includes('g.dataset.positionKey ?? g.dataset.thoughtId'),
      'снимок вида читает ключ позиции и падает на id мысли',
    );
    assert.ok(
      layout.includes('candidates.push(`${groupKey}|${thoughtId}`, thoughtId)') &&
        layout.includes('candidates.push(miniGraphBallNodeId(groupKey), groupKey)'),
      'раскладка применяет старый составной ключ, затем id мысли/ключ шарика',
    );
  });

  it('«Вернуть расположение»: кнопка шапки + действие реестра без сочетания + fit', () => {
    const graph = readText(SRC.graph);
    for (const anchor of [
      "from '../lib/ui/button.js'",
      "label: t('miniGraph.resetLayout')",
      'onClick: () => resetLayout()',
      'manualPositions = {};',
      'layoutInput.manualPositions = manualPositions;',
      'select(svg).call(zoomBehavior.transform, fitTransform)',
      "actionId: 'editorGraph.resetLayout'",
    ]) {
      assert.ok(graph.includes(anchor), `команда восстановления: ${anchor}`);
    }
    assert.ok(
      graph.includes("actionId: 'editorGraph.zoomReset'") &&
        graph.includes('resetTransform = zoomIdentity.translate(width / 2, height / 2)'),
      'Ctrl+Alt+0 остаётся сбросом масштаба к 100% и раскладку не перестраивает',
    );
    const registry = readText(SRC.registry);
    assert.ok(
      /id: 'editorGraph\.resetLayout',[\s\S]{0,240}?scope: EDITOR_GRAPH_ZOOM_SCOPE,[\s\S]{0,160}?defaultChords: Object\.freeze\(\[\]\)/.test(
        registry,
      ),
      'запись реестра объявлена без сочетания (пустой defaultChords)',
    );
    for (const path of [SRC.routes, SRC.en, SRC.zh]) {
      const locale = readText(path);
      for (const key of [
        'action.editorGraph.resetLayout',
        'miniGraph.resetLayout',
        'miniGraph.resetLayoutTooltip',
        'miniGraph.ballTrashHint',
        'miniGraph.ballTrashBadge',
      ]) {
        assert.ok(locale.includes(`'${key}'`), `${path}: перевод ${key}`);
      }
    }
  });

  it('корзина свёрнутого шарика: метка, общий диалог, число в подсказке', () => {
    const graph = readText(SRC.graph);
    assert.ok(
      graph.includes('base.group.trashedLinks > 0') &&
        graph.includes('mini-graph-ball-trash') &&
        graph.includes('link-trash-badge'),
      'метка корзины появляется на свёрнутом шарике со скрытыми рёбрами',
    );
    assert.ok(
      graph.includes('openTrashDialogForNetwork') &&
        graph.includes("const { openTrashDialog } = await import('../trash.js')"),
      'клик по метке открывает общий диалог корзины',
    );
    assert.ok(
      graph.includes("t('miniGraph.ballTrashHint', group.trashedLinks)") &&
        graph.includes("t('miniGraph.ballTrashBadge', base.group.trashedLinks)"),
      'число помеченных связей названо в подсказке и на метке',
    );
    const css = readText(SRC.css);
    assert.ok(
      css.includes('.mini-graph-ball-trash') && css.includes('.mini-ball.edge-hi .mini-graph-ball'),
      'CSS оформляет метку и подсветку шарика',
    );
  });

  it('toggle и live-пересборка не теряют фокус: состояние в памяти вкладки, фокус возвращается', () => {
    const graphTab = readText(SRC.graphTab);
    assert.ok(
      graphTab.includes('onToggleBall: (groupKey, collapsed) =>') &&
        graphTab.includes('if (collapsed) keys.add(groupKey);') &&
        graphTab.includes('else keys.delete(groupKey);'),
      'вкладка хранит свёрнутость по ownerId, а не в данных',
    );
    assert.ok(
      graphTab.includes('focusBallKey = miniGraphBallNodeId(groupKey)') &&
        graphTab.includes("g.dataset.ballKey !== focusBallKey") &&
        graphTab.includes("g.querySelector<HTMLButtonElement>('.ui-toggle')?.focus()"),
      'после пересборки фокус возвращается на тот же шарик',
    );
    assert.ok(
      graphTab.includes('readFocusedGraphItem(host)') &&
        graphTab.includes('state.focusBallKey ?? focused.ballKey') &&
        graphTab.includes('focused.thoughtId !== null') &&
        graphTab.includes('.mini-node-cloud'),
      'live-пересборка возвращает фокус шарику или мысли, а не сбрасывает в body',
    );
    assert.ok(
      graphTab.includes('focusBallKey: null,') && graphTab.includes('state.focusBallKey = null;'),
      'ключ фокуса одноразовый и не копится между пересборками',
    );
  });

  it('неактивные мысли и корзина показываются по сетевым настройкам', () => {
    const graphTab = readText(SRC.graphTab);
    assert.ok(
      /function graphVisibility\(\): GraphVisibility \{[\s\S]*?showInactive: store\.state\.showInactive,[\s\S]*?showTrash: store\.state\.showTrash,/.test(
        graphTab,
      ),
      'граф читает сетевые настройки из общего store, а не своё умолчание',
    );
    assert.ok(
      /const visibility = graphVisibility\(\);/.test(graphTab),
      'снимок настроек берётся один раз на сборку панели',
    );
    assert.ok(
      /const thoughtVisible = \(id: string\): boolean =>/.test(graphTab) &&
        /isThoughtVisible\(ref, visibility\)/.test(graphTab),
      'видимость мысли-соседа решают настройки (isThoughtVisible)',
    );
    assert.ok(
      /isLinkVisible\(link, visibility\)/.test(graphTab),
      'видимость ребра решают настройки (isLinkVisible)',
    );
    assert.ok(
      /for \(const nb of neighbours\) state\.neighbourIds\.add\(nb\.id\);/.test(graphTab) &&
        !graphTab.includes('state.neighbourIds.delete(id)'),
      'снимок realtime-фильтра хранит и скрытых — их возврат в актуальность пересобирает граф',
    );
  });

  it('смена сетевой настройки пересобирает открытый граф без перезапуска', () => {
    const graphTab = readText(SRC.graphTab);
    assert.ok(
      /function visibilitySignature\(\): string \{\s*\n\s*return `\$\{store\.state\.showInactive \? '1' : '0'\}\|\$\{store\.state\.showTrash \? '1' : '0'\}`;/.test(
        graphTab,
      ),
      'подпись сравнивает обе настройки дешёвым способом',
    );
    assert.ok(
      /wireGraphVisibility\(\);/.test(graphTab) &&
        /store\.subscribe\(\(\) => \{[\s\S]*?const next = visibilitySignature\(\);[\s\S]*?if \(next === visibilitySeen\) return;[\s\S]*?scheduleReload\(state\);/.test(
          graphTab,
        ),
      'store.subscribe ловит изменение настроек и пересобирает текущую панель тем же коалесцером',
    );
    assert.ok(
      /let visibilityWired = false;/.test(graphTab) &&
        /if \(visibilityWired\) return;/.test(graphTab),
      'подписка ставится один раз на процесс',
    );
  });

  it('стили шарика и кнопки — на токенах, без литеральных цветов', () => {
    const css = readText(SRC.css);
    for (const anchor of [
      '.mini-graph-ball {',
      ".mini-graph-ball[aria-pressed='true']",
      '.mini-graph-ball:focus-visible',
      '.mini-graph-reset',
      '.mini-graph-ball-count',
    ]) {
      assert.ok(css.includes(anchor), `CSS шарика включает ${anchor}`);
    }
    const ballBlock = css.slice(
      css.indexOf('.mini-graph-ball {'),
      css.indexOf('.mini-graph-ball-trash'),
    );
    assert.ok(
      !/#[0-9a-fA-F]{3,8}\b/.test(ballBlock),
      'в блоке шарика нет литеральных цветов — только токены',
    );
  });
});

/**
 * Панель «Граф» строит снимок соседей/связей/свойств, поэтому любое изменение
 * состава рёбер обязано её инвалидировать — иначе метка корзины, шарики и
 * счётчик шапки остаются прежними (блокер круга 3: восстановление связи из
 * корзины не убирало метку до перезапуска клиента). Проверяем оба входа: свои
 * мутации (общий путь `reflectLinkUpdate` и редакторы) и realtime-события через
 * существующий слой live, без второго механизма.
 */
describe('граф пересобирается при изменении состава рёбер (ошибка 42a7c0a1, круг 3)', () => {
  it('invalidateGraphTab — единственный путь пересборки, через кэш панелей', () => {
    const editor = readText(SRC.editor);
    assert.ok(
      /export function invalidateGraphTab\(\): void \{\s*invalidatePanes\(\['graph'\]\);/.test(editor),
      'invalidateGraphTab drops the cached «Граф» pane through invalidatePanes',
    );
  });

  it('reflectLinkUpdate инвалидирует граф по фактическому изменению полей связи', () => {
    const editor = readText(SRC.editor);
    assert.ok(
      /export function reflectLinkUpdate\(updated: Link\): void \{\s*const before = getEntity<Link>\('link', updated\.id\);/.test(
        editor,
      ),
      'reflectLinkUpdate reads the previous link state from the entity cache',
    );
    assert.ok(
      /if \(linkChangeAffectsGraph\(before, updated\)\) invalidateGraphTab\(\);/.test(editor),
      'reflectLinkUpdate rebuilds the graph only when the change is visible on it',
    );
  });

  it('saveLink и reflectThoughtUpdate пересобирают граф только по значимым полям', () => {
    const editor = readText(SRC.editor);
    assert.ok(
      /if \(linkPatchAffectsGraph\(link, patch as Readonly<Record<string, unknown>>\)\) \{\s*invalidateGraphTab\(\);/.test(
        editor,
      ),
      'saveLink rebuilds the graph for an actually changed graph field',
    );
    assert.ok(
      /if \(thoughtChangesAffectGraph\(changes\)\) invalidateGraphTab\(\);/.test(editor),
      'reflectThoughtUpdate rebuilds the graph for visible thought fields',
    );
    const model = readText(SRC.model);
    assert.ok(
      model.includes('export function thoughtChangesAffectGraph(') &&
        model.includes('GRAPH_THOUGHT_FIELDS'),
      'the visible-field filter lives in the pure model',
    );
  });

  it('свойства-связи и общие пути (корзина, контекстное меню) идут через ту же инвалидацию', () => {
    const properties = readText(SRC.properties);
    assert.ok(
      /invalidateGraphTab\(\);\s*if \(!inFocusNeighbourhood\(ownerType, ownerId\)\) return;/.test(
        properties,
      ),
      'a link-property write rebuilds the graph even when the editor sits outside the canvas focus',
    );
    const trash = readText(SRC.trash);
    assert.ok(
      /onTrash:[\s\S]*?reflectLinkUpdate\(updated\);/.test(trash),
      'the link trash dialog reflects the update through the common path',
    );
    const contextMenu = readText(SRC.contextMenu);
    assert.equal(
      (contextMenu.match(/reflectLinkUpdate\(updated\);/g) ?? []).length,
      2,
      'toggle-active and invert go through reflectLinkUpdate',
    );
    assert.ok(
      !contextMenu.includes('patchFocusEdge'),
      'the context menu does not patch the canvas edge behind the graph\'s back',
    );
  });

  it('realtime из другой вкладки — существующий слой live, без второго механизма', () => {
    const graphTab = readText(SRC.graphTab);
    assert.ok(
      /import \{ asRealtimeCause, onQueryInvalidated \} from '\.\.\/lib\/live\/index\.js';/.test(
        graphTab,
      ),
      'the graph subscribes through the shared live layer',
    );
    assert.ok(
      /onQueryInvalidated\(\(prefix, _keys, cause\) => \{\s*if \(prefix !== queryKeys\.focusAll\(\) && !prefix\.startsWith\('focus:@'\)\) return;/.test(
        graphTab,
      ),
      'the graph listens to the focus-key invalidation (whole prefix and addressed keys)',
    );
    assert.ok(
      /const evt = asRealtimeCause\(cause\);/.test(graphTab) &&
        /if \(!graphEventAffects\(evt, state\)\) return;/.test(graphTab) &&
        /scheduleReload\(state\);/.test(graphTab),
      'only events that touch the pane snapshot trigger a (coalesced) rebuild',
    );
    const properties = readText(SRC.properties);
    assert.ok(
      properties.includes('asRealtimeCause') && properties.includes('onQueryInvalidated'),
      'properties already use the same invalidation mechanism',
    );
    assert.ok(
      !graphTab.includes("from '../lib/ws.js'") && !graphTab.includes('WebSocket'),
      'no second websocket subscription is invented',
    );
  });

  it('устаревшая сборка не дописывает второй граф (своя мутация + realtime-эхо)', () => {
    const graphTab = readText(SRC.graphTab);
    assert.ok(
      /const token = \(state\.renderToken \+= 1\);/.test(graphTab),
      'every rebuild takes a generation number',
    );
    assert.ok(
      /if \(token !== state\.renderToken\) return;/.test(graphTab),
      'a stale build is dropped instead of appending a second graph',
    );
    assert.ok(
      /host\.replaceChildren\(body\);/.test(graphTab),
      'the DOM is replaced only by the winning build',
    );
    assert.ok(
      /if \(state\.renderToken === token\) \{/.test(graphTab),
      'the realtime snapshot is written by the winning build only',
    );
  });

  it('пересборка сохраняет вид: зум/панорама и позиции узлов', () => {
    const graph = readText(SRC.graph);
    assert.ok(
      graph.includes('export function readMiniGraphView(') &&
        graph.includes('zoomTransform(svg)'),
      'the view snapshot reads the live zoom transform',
    );
    assert.ok(
      /pendingView\s*=\s*opts\.view/.test(graph) &&
        /zoomIdentity\s*\.translate\(saved\.zoom\.x, saved\.zoom\.y\)\s*\.scale\(saved\.zoom\.k\)/.test(
          graph,
        ),
      'the snapshot is re-applied after the rebuild',
    );
    assert.ok(
      graph.includes("g.setAttribute('data-thought-id', node.id)"),
      'nodes are addressable so their positions can be snapshotted',
    );
    assert.ok(
      graph.includes('{ ...(opts.view?.positions ?? {}) }'),
      'saved node positions are applied over the fan by the layout',
    );
    const graphTab = readText(SRC.graphTab);
    assert.ok(
      /const next = readMiniGraphView\(root\) \?\? view;/.test(graphTab) &&
        /if \(next !== undefined\) savedViews\.set\(ctx\.ownerId, next\);/.test(graphTab),
      'the pane snapshots the view before rebuilding (per owner)',
    );
    assert.ok(
      /lifecycle\?\.onDispose\(\(\) => \{[\s\S]*?savedViews\.set\(ctx\.ownerId, snapshot\)/.test(
        graphTab,
      ),
      'closing the pane keeps the last view for the next open',
    );
  });

  it('скрытая вкладка не держит устаревший снимок: событие помечает панель устаревшей', () => {
    const graphTab = readText(SRC.graphTab);
    assert.ok(
      /if \(!root\.isConnected\) \{[\s\S]{0,400}?invalidateGraphTab\(\);[\s\S]{0,120}?return;/.test(
        graphTab,
      ),
      'a detached pane marks itself stale instead of silently skipping the reload',
    );
    assert.ok(
      /lifecycle\?\.onDispose\(\(\) => \{[\s\S]{0,120}?if \(current === state\) current = null;/.test(
        graphTab,
      ),
      'disposing the pane clears the current state (no repeated invalidation)',
    );
    assert.ok(
      /function invalidatePanes\(ids: readonly EditorTabId\[\]\): void \{[\s\S]{0,200}?for \(const id of ids\) \{[\s\S]{0,160}?disposePane\(id\);[\s\S]{0,80}?builtPanes\.delete\(id\);/.test(
        readText(SRC.editor),
      ),
      'invalidation drops the cached pane so displayTab rebuilds it once',
    );
  });

  it('центр пересобираемого графа резолвится свежим, а не берётся из снимка редактора', () => {
    const graphTab = readText(SRC.graphTab);
    assert.ok(
      /const ids = \[ctx\.ownerId, \.\.\.neighbours\.map\(\(nb\) => nb\.id\)\];/.test(graphTab),
      'the center is resolved in the same full set as the neighbours',
    );
    assert.ok(
      /centerRef = byId\.get\(ctx\.ownerId\) \?\? centerRef;/.test(graphTab) &&
        /thought: centerRef,/.test(graphTab),
      'the rebuilt graph draws the fresh center card',
    );
  });
});
