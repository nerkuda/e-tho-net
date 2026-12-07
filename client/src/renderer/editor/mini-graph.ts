/**
 * Мини-граф редактора (задача 8ab775d9, единая модель связей; переработан по
 * приёмке 0.8.1 на d3-force/d3-drag/d3-zoom — ADR «Локальный граф на d3»).
 *
 * В стиле Obsidian: центральный узел — редактируемая мысль, вокруг — все
 * мысли, до которых из центра доходит одно ребро любого типа (структурное
 * «Родители»/«Потомки» или типизированное свойство-связь, оба направления).
 *
 * Интерактив:
 *  - force-физика (притягивание по рёбрам, отталкивание, столкновения
 *    пилюль) — узлы можно перетаскивать, симуляция «дожимает» соседей;
 *  - колесо — зум, ПАН — левой кнопкой по пустому месту; ЛИНИИ И УЗЛЫ ЖИВУТ В
 *    ОДНОМ пространстве координат (единый трансформ world-группы), поэтому
 *    облачка всегда «приклеяны» к концам связей;
 *  - hover на связи — tooltip «тип: источник -> назначение», линия
 *    подсвечивается, связанные мысли получают оранжевую рамку и всплывают
 *    наверх (важно, когда облачка перекрывают друг друга);
 *  - стрелки на линиях показывают ФАКТИЧЕСКОЕ направление связи (источник →
 *    цель), а не «от центра»: для входящей связи стрелка смотрит в центр;
 *    ровно одна стрелка на связь, а встречные связи одной пары мыслей
 *    разведены по параллельным полосам (иначе они накладываются и выглядят
 *    как одна двунаправленная стрелка);
 *  - линии окрашены/штрихованы/утолщены по эффективному оформлению типа связи
 *    (наследование по цепочке предков, как на карте), для связи без типа —
 *    нейтральное оформление приложения; помеченное на удаление ребро
 *    приглушается, становится пунктирным, помечается в тултипе «(в корзине)» и
 *    получает кликабельную метку корзины (восстановление через диалог связи,
 *    ошибка 355319d4);
 *  - облачка мыс­лей — как везде: значок (свой, иначе унаследованный от типа по
 *    цепочке предков, иначе встроенное дефолтное облачко) и цвета/шрифт мысли,
 *    неактуальная бледная,
 *    помеченная на удаление — с меткой корзины;
 *  - Ctrl+hover — предпросмотр постоянного комментария (как на карте), а на
 *    иконке-картинке — «лупа» с полной картинкой (как везде, `lib/image-zoom`);
 *  - клик — открыть в редакторе, двойной — в фокус (с активацией карты),
 *    правый/Shift+F10 — контекстное меню облачка.
 *
 * Правила рёбер и счётчиков шапки живут в чистой модели
 * `mini-graph-model.ts` (направление/имя типа/тултип, оформление линии,
 * массовые связи, показатели) — здесь только отрисовка. Массовые связи
 * (≥10 рёбер одного типа к одному соседу, считая обе стороны) дают по одной
 * линии на каждую присутствующую сторону пары, остальные видны числом в чипе
 * «+N»; лишние соседи сверх порога — счётчиком «Ещё не поместилось». План
 * рёбер и число на чипе строит одна функция {@link planGraphEdges} — линии и
 * счётчики не могут разойтись.
 */

import type { Link, Thought, ThoughtRef } from '@etn/shared';
import { drag } from 'd3-drag';
import {
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type Simulation,
  type SimulationNodeDatum,
} from 'd3-force';
import { select } from 'd3-selection';
import {
  zoom,
  zoomIdentity,
  zoomTransform,
  type D3ZoomEvent,
  type ZoomBehavior,
} from 'd3-zoom';

import { div, el, setTooltip, span } from '../lib/dom.js';
import { svgIcon } from '../lib/ui/icon.js';
// Пилюли-узлы мини-графа собирает общая фабрика облачка (профиль `graph`):
// значок, цвета, начертание, бледность, метка корзины и обрезка названия
// раскладкой с подсказкой — те же, что во всех списках клиента. HTML-облачко
// кладётся в SVG через <foreignObject> («поверх SVG»).
import { createThoughtCloud } from '../lib/thought-cloud.js';
import { store } from '../state.js';
import { toggleSelection } from '../selection/selection.js';
import {
  PERIPHERY_CAP,
  assignEdgeLanes,
  computeGraphStats,
  edgeTooltip,
  edgeTypeName,
  graphStatEntries,
  isTrashedEdge,
  massChipTooltip,
  neutralEdgeVisual,
  orientLink,
  planGraphEdges,
  resolveEdgeVisual,
  shiftEdgeByLane,
  type EdgeVisual,
} from './mini-graph-model.js';
import { t } from '../lib/i18n.js';
import { notice } from '../lib/notice.js';
import { EDITOR_GRAPH_ZOOM_SCOPE, registerEditorZoomActions } from '../lib/action-registry.js';
import { bindFocusKeyContext } from './field-keys.js';

/** Геометрия пилюли-облачка: высота и границы ширины, px (мир графа). */
const CLOUD_H = 24;
const CLOUD_MAX_W = 220;
/** Минимальная ширина пилюли — узкие названия не схлопываются в точку. */
const CLOUD_MIN_W = 48;
/** Размер стрелки направления на ребре, px. */
const ARROW_LEN = 9;
const ARROW_W = 7;
/** Сторона метки корзины на помеченном ребре, px (мир графа). */
const TRASH_BADGE_SIZE = 18;
/**
 * Смещение метки корзины у массового чипа «+N» вверх, px (над текстом чипа):
 * справа и под чипом метка попадала под foreignObject облачка соседа —
 * точку клика перехватывал `cloud-title`, кнопка была недостижима.
 */
const MASS_TRASH_OFFSET_Y = 22;
/**
 * Где на ребре живёт метка корзины (доля от начала): не в середине — там
 * постоянная подпись типа связи и чип «+N» (ошибка 355319d4).
 */
const TRASH_BADGE_T = 0.3;

/**
 * Снимок вида мини-графа, переживающий пересборку панели (ошибка 42a7c0a1,
 * круг 3): обновление состава рёбер инвалидирует вкладку, и без снимка
 * сбрасывались бы зум/панорама и раскладка узлов.
 */
export interface MiniGraphView {
  /** Текущий зум/панорама (d3 transform мира). */
  zoom: { k: number; x: number; y: number };
  /** Позиции узлов в мировых координатах (по id мысли). */
  positions: Record<string, { x: number; y: number }>;
}

export interface MiniGraphOptions {
  /**
   * Центр графа: полная карточка или лёгкий `ThoughtRef`. Рисунку нужны
   * только название и вид (значок/цвета/шрифт/пометки), поэтому панель может
   * передать свежий ref из батч-резолва — иначе realtime-переименование
   * центральной мысли из другого клиента не дошло бы до пилюли (замечание 1
   * круга 4).
   */
  thought: ThoughtRef;
  /** Прямые соседи — полные карточки (значок/цвета/шрифт/пометки). */
  neighbours: ThoughtRef[];
  /** Связи текущей мысли (тип ребра и направление от центра). */
  links: Link[];
  /**
   * Занять всю доступную высоту родителя (вкладка «Граф»). По умолчанию
   * `false` — фиксированные 280 px, как в группе «Локальный граф».
   */
  fillHeight?: boolean;
  /** Восстановить зум/панораму и стартовые позиции узлов после пересборки. */
  view?: MiniGraphView;
}

/** Узел симуляции: пилюля-облачко. */
interface GNode extends SimulationNodeDatum {
  id: string;
  title: string;
  /** Полная карточка для отрисовки в цветах/шрифте мысли. */
  ref: ThoughtRef | Thought;
  /** Ширина пилюли (по тексту), px. */
  w: number;
  center: boolean;
  /** SVG-группа узла (проставляется при отрисовке). */
  g?: SVGGElement;
}

/** Ребро симуляции. */
interface GEdge {
  /** Ключ ребра: id связи, для ребра без записи связи — синтетический. */
  key: string;
  source: GNode;
  target: GNode;
  /** Имя типа связи в направлении источника→цели ('' — связи без типа). */
  label: string;
  /** Исходная связь — для эффективного оформления линии (`null` — без записи). */
  link: Link | null;
  /**
   * Смещение полосы (px мира) вдоль канонической нормали пары — разводит
   * встречные связи одной пары мыслей, чтобы они не накладывались друг на
   * друга (см. {@link assignEdgeLanes}).
   */
  laneOffset: number;
}

/** SVG namespace helper. */
function svgEl<K extends keyof SVGElementTagNameMap>(tag: K): SVGElementTagNameMap[K] {
  return document.createElementNS('http://www.w3.org/2000/svg', tag);
}

/**
 * Ширина пилюли узла: ограничена раскладкой фабричного облачка (текст
 * обрезается многоточием внутри), а не подсчётом символов (ADR «Обрезка
 * текста — раскладкой, а не подсчётом символов»). Облачко собирается заранее
 * и замеряется в скрытом пробнике — симуляция получает реальную ширину.
 */
function measureCloudWidth(probeHost: HTMLElement, input: Parameters<typeof createThoughtCloud>[0]): number {
  const probe = createThoughtCloud(input, { profile: 'graph' });
  probeHost.append(probe);
  const w = probe.offsetWidth;
  probe.remove();
  return Math.min(CLOUD_MAX_W, Math.max(CLOUD_MIN_W, w));
}

/**
 * Рисует мини-граф. Возвращает корневой DOM-узел. Все интерактивы навешиваются
 * внутри; внешний код не должен ими управлять.
 */
export function buildMiniGraph(opts: MiniGraphOptions): HTMLElement {
  const root = div('mini-graph');
  // В fill-режиме (вкладка «Граф») дублируем CSS-инлайном, чтобы высота
  // растягивалась даже если Vite не доставил обновление styles.css —
  // иначе цепочка `.links-local-graph--fill > .mini-graph` обрывается
  // и viewport получает долю высоты по содержимому, а не всё окно.
  if (opts.fillHeight === true) {
    root.style.display = 'flex';
    root.style.flexDirection = 'column';
    root.style.flex = '1 1 auto';
    root.style.minHeight = '0';
  }
  const center = opts.thought;

  const totalNeighbours = opts.neighbours.length;
  const visibleNeighbours = opts.neighbours.slice(0, PERIPHERY_CAP);

  // --- Модель симуляции -----------------------------------------------------
  // Скрытый пробник для замера реальной ширины фабричных облачков (раскладка
  // ограничивает видимую длину названия, а не подсчёт символов).
  const probeHost = div('mini-graph-probe');
  probeHost.style.cssText = 'position:fixed;left:-10000px;top:0;visibility:hidden;pointer-events:none;';
  document.body.append(probeHost);

  const nodes: GNode[] = [];
  // Позиции из снимка вида (пересборка панели не должна «прыгать» узлами):
  // для новых/незнакомых узлов остаются стартовые координаты по кругу.
  const savedPositions = opts.view?.positions ?? {};
  const centerSaved = savedPositions[center.id];
  nodes.push({
    id: center.id,
    title: center.title,
    ref: center,
    w: measureCloudWidth(probeHost, center),
    center: true,
    x: centerSaved?.x ?? 0,
    y: centerSaved?.y ?? 0,
  });
  // Стартовые позиции по кругу — физике легче расходиться.
  visibleNeighbours.forEach((nb, i) => {
    const angle = (2 * Math.PI * i) / Math.max(visibleNeighbours.length, 1);
    const saved = savedPositions[nb.id];
    nodes.push({
      id: nb.id,
      title: nb.title,
      ref: nb,
      w: measureCloudWidth(probeHost, nb),
      center: false,
      x: saved?.x ?? 120 * Math.cos(angle),
      y: saved?.y ?? 90 * Math.sin(angle),
    });
  });
  const nodeById = new Map(nodes.map((n) => [n.id, n]));

  // План рёбер: одна линия на пару (тип, сосед); в массовой паре — по одной
  // на каждую присутствующую сторону, лишние рёбра — только числом в чипе
  // «+N» и счётчике шапки (ошибка 42a7c0a1). План ограничен НАРИСОВАННЫМИ
  // соседями: у соседа за PERIPHERY_CAP чипа нет, поэтому его рёбра не должны
  // попадать в «скрыто массовых».
  const linkTypes = store.state.linkTypes;
  const plan = planGraphEdges(
    opts.links,
    center.id,
    visibleNeighbours.map((nb) => nb.id),
    linkTypes,
  );

  // Рёбра: для каждого видимого соседа возьмём только те связи, которым план
  // оставил линию. Направление и имя типа берём у САМОЙ связи (фактический
  // источник → цель), а не «от центра»: входящая связь рисуется стрелкой в
  // центр (задача 6811d5e7, п.1).
  const edges: GEdge[] = [];
  for (const nb of visibleNeighbours) {
    const between = opts.links
      .filter((l) => l.target_id === nb.id || l.source_id === nb.id)
      .filter((l) => plan.drawnIds.has(l.id));
    if (between.length === 0) {
      // Сосед без записи связи (структурное ребро вне списка) — нейтральная
      // линия от центра, без типа.
      const c = nodeById.get(center.id);
      const t = nodeById.get(nb.id);
      if (c !== undefined && t !== undefined) {
        edges.push({
          key: `struct:${c.id}>${t.id}`,
          source: c,
          target: t,
          label: '',
          link: null,
          laneOffset: 0,
        });
      }
      continue;
    }
    for (const link of between) {
      const c = nodeById.get(center.id);
      const t = nodeById.get(nb.id);
      if (c === undefined || t === undefined) continue;
      const oriented = orientLink(link, center.id);
      const type =
        link.type_id === null ? undefined : linkTypes.find((lt) => lt.id === link.type_id);
      edges.push({
        key: link.id,
        source: oriented.sourceId === center.id ? c : t,
        target: oriented.targetId === center.id ? c : t,
        label: edgeTypeName(type, oriented.fromCenter),
        link,
        laneOffset: 0,
      });
    }
  }
  // Встречные связи одной пары мыслей (A -> B и B -> A) разводим по
  // параллельным полосам: наложенные линии читаются как «одна связь с двумя
  // стрелками», а подпись стороны видна только одна (верхняя). У каждой связи
  // остаётся ровно одна стрелка её фактического направления и своя подпись.
  const lanes = assignEdgeLanes(
    edges.map((e) => ({ key: e.key, sourceId: e.source.id, targetId: e.target.id })),
  );
  for (const edge of edges) edge.laneOffset = lanes.get(edge.key) ?? 0;

  // --- SVG-холст: единое пространство координат -----------------------------
  const svg = svgEl('svg');
  svg.setAttribute('class', 'mini-graph-canvas');
  // Мировые координаты: центр (0,0); viewBox центрирует стартовый вид.
  svg.setAttribute('viewBox', '-240 -170 480 340');
  const world = svgEl('g');
  world.setAttribute('class', 'mini-graph-world');
  const edgesG = svgEl('g');
  edgesG.setAttribute('class', 'mini-graph-edges');
  const nodesG = svgEl('g');
  nodesG.setAttribute('class', 'mini-graph-nodes');
  world.append(edgesG, nodesG);
  svg.append(world);

  /** Точка на границе эллипса пилюли `n` в направлении к `other`. */
  const edgePoint = (n: GNode, other: GNode): { x: number; y: number } => {
    const dx = other.x! - n.x!;
    const dy = other.y! - n.y!;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    const rx = n.w / 2 + 2;
    const ry = CLOUD_H / 2 + 2;
    const t = 1 / Math.sqrt((ux / rx) ** 2 + (uy / ry) ** 2);
    return { x: n.x! + ux * t, y: n.y! + uy * t };
  };

  // --- Рёбра: линия + стрелка + постоянная подпись типа + зона ховера ------
  interface EdgeDraw {
    edge: GEdge;
    /** Эффективное оформление (цвет/штрих/толщина) — из типа связи. */
    visual: EdgeVisual;
    line: SVGLineElement;
    arrow: SVGPolygonElement;
    label: SVGTextElement | null;
    hit: SVGLineElement;
    /**
     * Метка корзины помеченного ребра (ошибка 355319d4) — кликабельна,
     * позиционируется в `paintEdge`. `null` у живых рёбер и у ребра без
     * записи связи (структурное ребро вне списка связей).
     */
    badge: SVGForeignObjectElement | null;
  }
  const edgeDraws: EdgeDraw[] = [];
  for (const edge of edges) {
    // Оформление линии: собственные переопределения связи → настройки типа по
    // цепочке предков; связь без типа — нейтрально (задача 6811d5e7, п.4).
    // Помеченное на удаление ребро (ошибка 355319d4) остаётся на графе, но
    // приглушается и становится пунктирным (dash даёт модель), как помеченная
    // мысль-пилюля.
    const trashed = isTrashedEdge(edge.link);
    const visual = edge.link === null ? neutralEdgeVisual() : resolveEdgeVisual(linkTypes, edge.link);
    const line = svgEl('line');
    line.setAttribute('class', trashed ? 'mini-graph-edge trashed' : 'mini-graph-edge');
    // Цвет — кастомным свойством, а не inline `stroke`: иначе inline-стиль
    // перебил бы CSS подсветки `.mini-graph-edge.hovered` (акцент при наведении).
    if (visual.color !== null) line.style.setProperty('--edge-color', visual.color);
    line.style.setProperty('--edge-width', `${visual.width}px`);
    line.style.setProperty('--edge-hover-width', `${Math.max(2, visual.width + 1)}px`);
    if (visual.dash !== 'none') line.style.strokeDasharray = visual.dash;
    edgesG.append(line);
    // Стрелка направления: источник → цель (фактическое направление связи).
    const arrow = svgEl('polygon');
    arrow.setAttribute('class', trashed ? 'mini-graph-edge-arrow trashed' : 'mini-graph-edge-arrow');
    if (visual.color !== null) arrow.style.setProperty('--edge-color', visual.color);
    edgesG.append(arrow);
    // Постоянная подпись на середине ребра (приёмка 0.8.1): имя СТОРОНЫ
    // свойства-связи с точки зрения центральной мысли — источник ребра даёт
    // имя источника (name_forward), назначение — имя назначения
    // (name_reverse); у связи без типа подписи нет. Разведённые по полосам
    // подписи встречных рёбер больше не перекрывают друг друга.
    let label: SVGTextElement | null = null;
    if (edge.label !== '') {
      label = svgEl('text');
      label.setAttribute('class', trashed ? 'mini-graph-edge-label trashed' : 'mini-graph-edge-label');
      label.setAttribute('text-anchor', 'middle');
      label.textContent = edge.label;
      edgesG.append(label);
    }
    // Прозрачная толстая линия — зона наведения (pointer-events: stroke).
    const hit = svgEl('line');
    hit.setAttribute('class', 'mini-graph-edge-hit');
    // Тултип: «<имя типа связи>: <источник> -> <назначение>»; без типа —
    // слово «связь». Направление — фактическое (задача 6811d5e7, п.3);
    // у помеченного ребра добавлено «(в корзине)» (ошибка 355319d4).
    const title = svgEl('title');
    title.textContent = edgeTooltip(edge.label, edge.source.title, edge.target.title, trashed);
    hit.append(title);
    edgesG.append(hit);
    // Метка корзины помеченного ребра: кликом открывается диалог связи
    // («Вернуть из корзины» / «Удалить совсем») — та же симметрия с мыслью,
    // что и на карте (ошибка 355319d4). Ставим её только когда есть сама
    // запись связи (у структурного ребра без записи восстанавливать нечего).
    let badge: SVGForeignObjectElement | null = null;
    if (trashed && edge.link !== null) {
      const linkId = edge.link.id;
      badge = svgEl('foreignObject');
      badge.setAttribute('class', 'mini-graph-edge-trash');
      const btn = el('button', 'link-trash-badge');
      btn.type = 'button';
      btn.append(svgIcon('trash', 12));
      setTooltip(btn, t('canvasLinks.linkTrashClickToRestore'));
      // Кнопка — самостоятельный элемент: mousedown не должен стартовать
      // панораму холста (d3-zoom слушает svg), клик — открывать связь.
      btn.addEventListener('mousedown', (event) => event.stopPropagation());
      btn.addEventListener('click', (event) => {
        event.stopPropagation();
        void openTrashedLinkDialog(linkId);
      });
      badge.append(btn);
      edgesG.append(badge);
    }

    const raiseNodes = (): void => {
      // g проставлен при отрисовке узлов ниже; к моменту события он есть.
      nodesG.append(edge.source.g!, edge.target.g!);
    };
    hit.addEventListener('mouseenter', () => {
      line.classList.add('hovered');
      arrow.classList.add('hovered');
      edge.source.g!.classList.add('edge-hi');
      edge.target.g!.classList.add('edge-hi');
      edgesG.append(line, arrow);
      if (label !== null) edgesG.append(label);
      raiseNodes();
    });
    hit.addEventListener('mouseleave', () => {
      line.classList.remove('hovered');
      arrow.classList.remove('hovered');
      edge.source.g!.classList.remove('edge-hi');
      edge.target.g!.classList.remove('edge-hi');
    });
    edgeDraws.push({ edge, visual, line, arrow, label, hit, badge });
  }

  // --- Узлы: пилюли-облачка --------------------------------------------------
  const byId = new Map<string, { node: GNode; g: SVGGElement; cloud: HTMLElement }>();
  for (const node of nodes) {
    const g = svgEl('g');
    g.setAttribute('class', node.center ? 'mini-node mini-node-center' : 'mini-node');
    // id мысли на группе узла — для снятия снимка вида при пересборке панели
    // (`readMiniGraphView`) и адресных DOM-проб.
    g.setAttribute('data-thought-id', node.id);

    // Пилюля — HTML-облачко общей фабрики (профиль `graph`), положенное в SVG
    // через <foreignObject>: значок, цвета, начертание, бледность, метка
    // корзины и обрезка названия раскладкой с подсказкой — как во всех
    // списках клиента. Класс `mini-node-cloud` переносит на контейнер рамки
    // hover/focus/центра/edge-hi из styles.css (SVG stroke).
    const cloud = createThoughtCloud(node.ref, {
      profile: 'graph',
      actions: {
        // Клики как на канвасе (08-ui-spec.md): Ctrl/Cmd+клик — панель
        // выбранных; одиночный клик отложен фабрикой, чтобы двойной клик
        // (в фокус) успевал; после реального перетаскивания клик подавляется.
        onClick: (id) => {
          if (draggedByDrag.has(cloud)) {
            draggedByDrag.delete(cloud);
            return;
          }
          void openLinkRefInEditor(id);
        },
        onCtrlClick: (id) => toggleSelection([id]),
        onContextMenu: (event) => {
          // Правая кнопка больше не панорамирует — меню открывается всегда.
          event.stopPropagation();
          void showCloudContextMenu(node, cloud);
        },
      },
    });
    cloud.classList.add('mini-node-cloud');
    // Клавиатура — доменная часть узла (Enter — открыть, пробел — в фокус,
    // Shift+F10 — общее меню мысли).
    cloud.addEventListener('keydown', (event) => {
      if (event.key === 'F10' && event.shiftKey) {
        event.preventDefault();
        void showCloudContextMenu(node, cloud);
      } else if (event.key === 'Enter') {
        event.preventDefault();
        void openLinkRefInEditor(node.id);
      } else if (event.key === ' ' || event.key === 'Spacebar') {
        event.preventDefault();
        void focusLinkRef(node.id);
      }
    });
    // Ctrl+hover — предпросмотр постоянного комментария (общий механизм
    // hover-preview: читает data-атрибуты делегированно).
    g.addEventListener('mouseover', async (event) => {
      if (!event.ctrlKey) return;
      const networkId = store.state.networkId;
      if (networkId === null) return;
      try {
        const { markThoughtCommentPreview } = await import('../lib/hover-preview.js');
        const { etn } = await import('../lib/etn.js');
        const t = await etn.thoughts.get(networkId, node.id);
        markThoughtCommentPreview(cloud, t.id, t.title);
      } catch {
        // нет превью — игнор
      }
    });

    const fo = svgEl('foreignObject');
    fo.setAttribute('width', String(node.w));
    fo.setAttribute('height', String(CLOUD_H + 6));
    // Пилюля центрирована на узле (как прежний rect): без x/y контейнер
    // рисовался бы от точки узла вправо-вниз, а облачко отклеивалось бы.
    fo.setAttribute('x', String(-node.w / 2));
    fo.setAttribute('y', String(-(CLOUD_H + 6) / 2));
    fo.append(cloud);
    g.append(fo);

    node.g = g;
    byId.set(node.id, { node, g, cloud });
    nodesG.append(g);
  }
  probeHost.remove();
  // Массовые чипы «+N» — рядом с узлом, позиция обновляется в tick. Число на
  // чипе и подсказка строятся из того же плана, что и линии, — сумма линий и
  // чипов сходится с фактическим числом рёбер нарисованных соседей. Если в
  // скрытой части пары есть рёбра в корзине, у чипа появляется общая метка
  // корзины (`.link-trash-badge`): клик открывает корзину — путь к
  // восстановлению скрытых рёбер, иначе с графа до них не добраться.
  const massChips: Array<{
    g: SVGGElement;
    node: GNode;
    trash: SVGForeignObjectElement | null;
  }> = [];
  for (const nb of visibleNeighbours) {
    const mass = plan.massByNeighbour.get(nb.id);
    const entry = byId.get(nb.id);
    if (mass === undefined || entry === undefined) continue;
    const chip = svgEl('g');
    chip.setAttribute('class', 'mini-graph-mass-chip');
    const chipTitle = svgEl('title');
    chipTitle.textContent = massChipTooltip(mass);
    chip.append(chipTitle);
    const chipText = svgEl('text');
    chipText.textContent = `+${mass.hidden}`;
    chip.append(chipText);
    edgesG.append(chip);
    let trash: SVGForeignObjectElement | null = null;
    if (mass.trashed > 0) {
      trash = svgEl('foreignObject');
      trash.setAttribute('class', 'mini-graph-mass-trash');
      trash.setAttribute('width', String(TRASH_BADGE_SIZE));
      trash.setAttribute('height', String(TRASH_BADGE_SIZE));
      const btn = el('button', 'link-trash-badge');
      btn.type = 'button';
      btn.append(svgIcon('trash', 11));
      setTooltip(
        btn,
        t('miniGraph.linkTrashClickToOpenTrash', mass.trashed),
      );
      // Кнопка самостоятельна: mousedown не должен стартовать панораму
      // холста (d3-zoom слушает svg), клик — открывать корзину.
      btn.addEventListener('mousedown', (event) => event.stopPropagation());
      btn.addEventListener('click', (event) => {
        event.stopPropagation();
        void openTrashDialogForNetwork();
      });
      trash.append(btn);
      edgesG.append(trash);
    }
    massChips.push({ g: chip, node: entry.node, trash });
  }

  // --- Раскладка каждого кадра симуляции ------------------------------------
  const paintEdge = (draw: EdgeDraw): void => {
    const { edge, line, arrow, label, hit, badge } = draw;
    const a0 = edgePoint(edge.source, edge.target);
    const b0 = edgePoint(edge.target, edge.source);
    // Полоса ребра: встречные связи пары уходят в РАЗНЫЕ стороны канонической
    // нормали, поэтому перестают накладываться (зум/перетаскивание двигают
    // узлы — смещение считается каждым кадром).
    const { a, b } = shiftEdgeByLane(a0, b0, edge.source.id, edge.target.id, edge.laneOffset);
    line.setAttribute('x1', String(a.x));
    line.setAttribute('y1', String(a.y));
    line.setAttribute('x2', String(b.x));
    line.setAttribute('y2', String(b.y));
    hit.setAttribute('x1', String(a.x));
    hit.setAttribute('y1', String(a.y));
    hit.setAttribute('x2', String(b.x));
    hit.setAttribute('y2', String(b.y));
    // Ровно одна стрелка на ребро — у конца (цель), по вектору ребра.
    const ang = Math.atan2(b.y - a.y, b.x - a.x);
    const bx = b.x - Math.cos(ang) * 2;
    const by = b.y - Math.sin(ang) * 2;
    const pts: Array<[number, number]> = [
      [bx, by],
      [bx - ARROW_LEN * Math.cos(ang) - (ARROW_W / 2) * Math.sin(ang), by - ARROW_LEN * Math.sin(ang) + (ARROW_W / 2) * Math.cos(ang)],
      [bx - ARROW_LEN * Math.cos(ang) + (ARROW_W / 2) * Math.sin(ang), by - ARROW_LEN * Math.sin(ang) - (ARROW_W / 2) * Math.cos(ang)],
    ];
    arrow.setAttribute(
      'points',
      pts.map(([x, y]) => `${x},${y}`).join(' '),
    );
    // Подпись типа — над серединой линии (перпендикуляр вверх).
    if (label !== null) {
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      let px = -Math.sin(ang);
      let py = Math.cos(ang);
      if (py > 0) {
        px = -px;
        py = -py;
      }
      label.setAttribute('x', String(mx + px * 6));
      label.setAttribute('y', String(my + py * 6));
    }
    // Метка корзины — на трети ребра (не в середине: там подпись типа), в
    // мировых координатах; положение пересчитывается каждый кадр, чтобы метка
    // не отклеивалась от линии при перетаскивании узлов (ошибка 355319d4).
    if (badge !== null) {
      const bx = a.x + (b.x - a.x) * TRASH_BADGE_T;
      const by = a.y + (b.y - a.y) * TRASH_BADGE_T;
      badge.setAttribute('x', String(bx - TRASH_BADGE_SIZE / 2));
      badge.setAttribute('y', String(by - TRASH_BADGE_SIZE / 2));
    }
  };

  const ticked = (): void => {
    for (const entry of byId.values()) {
      entry.g.setAttribute('transform', `translate(${entry.node.x ?? 0},${entry.node.y ?? 0})`);
    }
    for (const draw of edgeDraws) paintEdge(draw);
    for (const chip of massChips) {
      const x = (chip.node.x ?? 0) + chip.node.w / 2 + 4;
      const y = (chip.node.y ?? 0) - CLOUD_H / 2 - 4;
      chip.g.setAttribute('transform', `translate(${x},${y})`);
      // Метка корзины — над текстом чипа: под чипом и справа от него она
      // попадала под foreignObject облачка соседа, и клик перехватывало оно.
      chip.trash?.setAttribute(
        'transform',
        `translate(${x},${y - MASS_TRASH_OFFSET_Y})`,
      );
    }
  };

  // --- Симуляция -------------------------------------------------------------
  const simulation: Simulation<GNode, undefined> = forceSimulation<GNode>(nodes)
    .force(
      'link',
      forceLink<GNode, GEdge>(edges)
        .id((d) => d.id)
        .distance(95)
        .strength(0.25),
    )
    .force('charge', forceManyBody<GNode>().strength(-170))
    .force(
      'collide',
      forceCollide<GNode>()
        .radius((d) => d.w / 2 + 6)
        .iterations(2),
    )
    .force('x', forceX<GNode>(0).strength(0.045))
    .force('y', forceY<GNode>(0).strength(0.045))
    .on('tick', ticked);
  ticked();

  // --- Зум (колесо) и пан (ЛЕВАЯ кнопка) единым трансформом world ----------
  // Левая кнопка по пустому месту — панорама; на узле d3-drag перехватывает
  // mousedown и гасит распространение, поэтому узел тащится, а не панорамирует
  // холст. Правая кнопка холст не двигает: контекстные меню работают как есть.
  const zoomBehavior = zoom<SVGSVGElement, unknown>()
    .scaleExtent([0.3, 3])
    .filter((event) => event.type === 'wheel' || (event.type === 'mousedown' && event.button === 0))
    .on('zoom', (event: D3ZoomEvent<SVGSVGElement, unknown>) => {
      world.setAttribute('transform', event.transform.toString());
    });
  svg.addEventListener('contextmenu', (event) => event.preventDefault());
  select(svg).call(zoomBehavior).on('dblclick.zoom', null);
  // Пересборка панели (обновление состава рёбер) возвращает прежний зум и
  // панораму: без этого пересборка «прыгала» бы в стартовый вид (круг 3).
  if (opts.view !== undefined) {
    select(svg).call(
      zoomBehavior.transform,
      zoomIdentity
        .translate(opts.view.zoom.x, opts.view.zoom.y)
        .scale(opts.view.zoom.k),
    );
  }

  // --- Локальный зум с клавиатуры (требование 8866647b, задача 8572ef40) ----
  // Канвас — точка остановки Tab: пока фокус в нём, действует область
  // `editor-graph`; её сочетания Ctrl+Alt+=/Ctrl+Alt+-/Ctrl+Alt+0 (ошибка
  // 029452f3) затеняют глобальный зум холста (требование 552da9eb), а уход
  // каретки возвращает жест холсту.
  svg.setAttribute('tabindex', '0');
  svg.setAttribute('role', 'application');
  svg.setAttribute('aria-label', t('graphTab.zoomCanvasLabel'));
  bindGraphZoomKeys(svg, zoomBehavior);

  // --- Drag узлов ------------------------------------------------------------
  for (const entry of byId.values()) {
    const { node, g, cloud } = entry;
    select(g)
      .datum(node)
      .call(
        drag<SVGGElement, GNode>()
          .on('start', () => {
            node.fx = node.x;
            node.fy = node.y;
            simulation.alphaTarget(0.3).restart();
          })
          .on('drag', (event) => {
            // d3-drag стартует уже на mousedown — помечаем «было
            // перетаскивание» только при реальном движении, иначе любой
            // клик с микросдвигом подавлялся бы как drag (приёмка 0.8.1).
            // Метка на облачке: клик, который браузер отправит сразу после
            // drag, подавляется в onClick фабричных действий.
            draggedByDrag.add(cloud);
            node.fx = event.x;
            node.fy = event.y;
          })
          .on('end', () => {
            // Узел остаётся там, куда его положили (fx/fy закреплены) —
            // как в Obsidian; остальной граф «дожимается» физикой.
            simulation.alphaTarget(0);
          }),
      );
  }

  // --- Контейнер ---------------------------------------------------------------
  const viewport = div('mini-graph-viewport');
  if (opts.fillHeight === true) {
    viewport.classList.add('mini-graph-viewport--fill');
    // Инлайн-страховка от устаревшего CSS-кеша Vite (см. .mini-graph выше).
    viewport.style.flex = '1 1 auto';
    viewport.style.minHeight = '0';
    viewport.style.height = 'auto';
  }
  viewport.append(svg);

  root.append(viewport);

  // Шапка: понятные показатели, каждый со своей подсказкой (задача 6811d5e7,
  // п.6). «Соседей» — все прямые соседи; «скрыто массовых» — сумма чисел на
  // чипах «+N» из того же плана, что и линии; «ещё не поместилось» — соседи
  // сверх порога PERIPHERY_CAP. Механика и тексты — в mini-graph-model.
  const stats = computeGraphStats(totalNeighbours, plan.hidden);
  const header = div('mini-graph-header');
  for (const entry of graphStatEntries(stats)) {
    const stat = span(entry.text, 'mini-graph-header-stat');
    setTooltip(stat, entry.tooltip);
    header.append(stat);
  }
  root.append(header);
  // Подвал с подсказкой.
  const hint = div('mini-graph-hint muted');
  hint.textContent =
    t('miniGraph.kolesoZumLevayaKnopkaPustomuMestu');
  root.append(hint);

  // Останавливаем физику, когда граф скрыт (группа свёрнута/вкладка сменилась),
  // и оживляем при показе — без холостых тиков в фоне.
  if (typeof IntersectionObserver === 'function') {
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (e.isIntersecting) {
          if (simulation.alpha() > 0) simulation.restart();
        } else {
          simulation.stop();
        }
      }
    });
    io.observe(root);
  }

  return root;
}

/**
 * Узлы, чей последний жест был перетаскиванием: клик, который браузер
 * отправит сразу после drag, подавляется (не открывает редактор).
 */
const draggedByDrag = new WeakSet<Element>();

async function openLinkRefInEditor(id: string): Promise<void> {
  const { openThoughtInEditor } = await import('./editor.js');
  openThoughtInEditor(id);
}

/**
 * Клик по метке корзины помеченного ребра (ошибка 355319d4): диалог связи —
 * «Вернуть из корзины» / «Удалить совсем» / «Отмена», тот же, что у команды
 * «Удалить» контекстного меню связи. Ленивый импорт: статический замкнул бы
 * цикл editor/mini-graph → trash → editor/editor.
 */
/** Множитель зума на одно нажатие клавиши. */
const KEY_ZOOM_STEP = 1.2;

/**
 * Клавиатурный зум канваса мини-графа (требование 8866647b, задача 8572ef40):
 * контекст `editor-graph` живёт, пока фокус внутри свг. Значение объявляется в
 * строке сообщений; сам масштаб переживает пересборку панели снимком вида
 * (`readMiniGraphView`).
 */
function bindGraphZoomKeys(
  svg: SVGSVGElement,
  zoomBehavior: ZoomBehavior<SVGSVGElement, unknown>,
): void {
  const zoomTo = (factor: number | 'reset'): boolean => {
    // Панель могли пересобрать, пока контекст держал фокус: мёртвый канвас
    // ничего не масштабирует, нажатие остаётся слоям ниже.
    if (svg.isConnected !== true) return false;
    if (factor === 'reset') zoomBehavior.transform(select(svg), zoomIdentity);
    else zoomBehavior.scaleBy(select(svg), factor);
    notice(t('editor.command.zoomValue', [String(Math.round(zoomTransform(svg).k * 100))]));
    return true;
  };
  registerEditorZoomActions();
  bindFocusKeyContext(EDITOR_GRAPH_ZOOM_SCOPE, svg, [
    { actionId: 'editorGraph.zoomIn', run: () => zoomTo(KEY_ZOOM_STEP) },
    { actionId: 'editorGraph.zoomOut', run: () => zoomTo(1 / KEY_ZOOM_STEP) },
    { actionId: 'editorGraph.zoomReset', run: () => zoomTo('reset') },
  ]);
}

async function openTrashedLinkDialog(linkId: string): Promise<void> {
  const networkId = store.state.networkId;
  if (networkId === null) return;
  const { openLinkDeleteDialog } = await import('../trash.js');
  await openLinkDeleteDialog(networkId, linkId);
}

/**
 * Клик по метке корзины у массового чипа: скрытых рёбер в корзине может быть
 * несколько, поэтому открываем общий диалог корзины (там каждая связь —
 * отдельной строкой с восстановлением), а не диалог одного ребра.
 */
async function openTrashDialogForNetwork(): Promise<void> {
  const networkId = store.state.networkId;
  if (networkId === null) return;
  const { openTrashDialog } = await import('../trash.js');
  await openTrashDialog(networkId);
}

async function focusLinkRef(id: string): Promise<void> {
  // Фокус + активация экрана «Карта мыслей» — общий помощник (ошибка 562356a9):
  // с другого экрана (структуры, хроника, события) смена фокуса без
  // переключения вида незаметна. Отказ фокуса помощник показывает тостом; здесь
  // гасим только отказ ленивого импорта, чтобы `void focusLinkRef(...)` не давал
  // unhandled rejection (ошибка 1656ef58).
  try {
    const { focusThoughtOnMap } = await import('../screens/active-view.js');
    await focusThoughtOnMap(id);
  } catch (error) {
    console.error('[mini-graph] не удалось открыть карту мыслей', error); // i18n: technical — диагностика для разработчика
  }
}

/**
 * Контекстное меню пилюли локального графа. Набор команд — общий с холстом
 * (спецификация «Контекстное меню мысли»): меню строит тот же конструктор, что
 * у облачка на карте и у чипов свойств; здесь заданы только отличия контекста
 * редактора — «Открыть в редакторе» без смены фокуса холста и «В фокус».
 */
async function showCloudContextMenu(node: GNode, anchor: Element): Promise<void> {
  // Ленивый импорт: статический замкнул бы цикл
  // canvas/context-menu → editor/editor → editor/mini-graph.
  const { showOutOfCanvasThoughtMenu } = await import('../canvas/context-menu.js');
  // Пилюля не в зоне холста — родителя «налево (родственник)» и сверку сети
  // держит фасад меню вне холста (ошибки 2baa78fb/89964a9b).
  await showOutOfCanvasThoughtMenu(
    { anchor },
    {
      id: node.id,
      title: node.title,
      dir: 'siblings',
      trashed: node.ref.marked_for_deletion === true,
    },
    {
      openLabel: t('miniGraph.openLabel.openEditor'),
      openHandler: (id) => void openLinkRefInEditor(id),
      focusHandler: () => void focusLinkRef(node.id),
    },
  );
}

/**
 * Снимок текущего вида мини-графа: зум/панорама (d3 transform на SVG) и
 * позиции узлов (мировые координаты из `transform` групп). Снимается перед
 * пересборкой панели, чтобы обновление состава рёбер не сбрасывало вид
 * (ошибка 42a7c0a1, круг 3). `null` — граф ещё не отрисован.
 */
export function readMiniGraphView(host: HTMLElement): MiniGraphView | null {
  const svg = host.querySelector<SVGSVGElement>('.mini-graph-canvas');
  if (svg === null) return null;
  const transform = zoomTransform(svg);
  const positions: Record<string, { x: number; y: number }> = {};
  for (const g of host.querySelectorAll<SVGGElement>('.mini-node[data-thought-id]')) {
    const id = g.dataset.thoughtId;
    const match = /translate\(\s*([^,\s]+)\s*,\s*([^)\s]+)\s*\)/.exec(
      g.getAttribute('transform') ?? '',
    );
    if (id === undefined || match === null) continue;
    positions[id] = { x: Number(match[1]), y: Number(match[2]) };
  }
  return { zoom: { k: transform.k, x: transform.x, y: transform.y }, positions };
}
