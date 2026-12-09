/**
 * Мини-граф редактора (задача 8ab775d9, единая модель связей; веерная
 * раскладка — T2 тех.проекта 32e63179, задача 0a8eef07).
 *
 * В стиле Obsidian: центральный узел — редактируемая мысль, вокруг — все
 * мысли, до которых из центра доходит одно ребро любого типа (структурное
 * «Родители»/«Потомки» или типизированное свойство-связь, оба направления).
 *
 * Интерактив:
 *  - детерминированный веер без физики (ADR «веерная раскладка мини-графа
 *    вместо d3-force»): сектора групп считает чистая раскладка
 *    `editor/mini-graph-layout.ts`, DOM не пересчитывается каждый кадр; узлы
 *    можно перетаскивать, после drag рисуются только рёбра перемещаемой ветви;
 *  - колесо — зум, ПАН — левой кнопкой по пустому месту; ЛИНИИ И УЗЛЫ ЖИВУТ В
 *    ОДНОМ пространстве координат (единый трансформ world-группы), поэтому
 *    облачка всегда «приклеяны» к концам связей;
 *  - стартовый вид — fit по границам веера с отступами; нижняя граница зума
 *    берётся из раскладки (`min(0.3, fitScale)`), поэтому большой граф всегда
 *    помещается целиком;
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
 * Правила рёбер, группировки и счётчиков шапки живут в чистой модели
 * `mini-graph-model.ts` (направление/имя типа/тултип, оформление линии,
 * шарики по строкам свойств карточки, показатели), геометрия веера и рёбер —
 * в `mini-graph-layout.ts`; здесь только отрисовка и интерактив.
 * Пределов наглядности нет: показываются все соседи и все живые связи, а
 * роль ограничителя отдана шарикам (T1 тех.проекта 32e63179): модель строит
 * группы по строкам свойств, T2 раскладывает веером, отрисовка шариков,
 * сворачивание и «Вернуть расположение» — T3.
 */

import type { Link, Thought, ThoughtRef } from '@etn/shared';
import { drag } from 'd3-drag';
import { select } from 'd3-selection';
import {
  zoom,
  zoomIdentity,
  zoomTransform,
  type D3ZoomEvent,
  type ZoomBehavior,
  type ZoomTransform,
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
  buildMiniGraphEdgeGeometry,
  computeMiniGraphLayout,
  MINI_GRAPH_LAYOUT_DEFAULTS,
  type MiniGraphPill,
} from './mini-graph-layout.js';
import {
  buildMiniGraphModel,
  edgeTooltip,
  edgeTypeName,
  graphStatEntries,
  isTrashedEdge,
  orientLink,
  resolveEdgeVisual,
  type EdgeVisual,
  type GraphPropertyRow,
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
/** Высота foreignObject облачка: видимая рамка профиля `graph`, px. */
const PILL_H = CLOUD_H + 6;
/** Верхняя граница зума; нижняя приходит из раскладки (`minScale`). */
const MAX_ZOOM_SCALE = 3;
/** Сторона метки корзины на помеченном ребре, px (мир графа). */
const TRASH_BADGE_SIZE = 18;
/**
 * Где на ребре живёт метка корзины (доля от начала): не в середине — там
 * постоянная подпись типа связи (ошибка 355319d4).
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
  /** Строки свойств карточки центра — имена и границы шариков (T1). */
  propertyRows: GraphPropertyRow[];
  /** Ключи свёрнутых шариков в памяти вкладки по владельцу. */
  collapsedKeys: ReadonlySet<string>;
  /**
   * Занять всю доступную высоту родителя (вкладка «Граф»). По умолчанию
   * `false` — фиксированные 280 px, как в группе «Локальный граф».
   */
  fillHeight?: boolean;
  /** Восстановить зум/панораму и стартовые позиции узлов после пересборки. */
  view?: MiniGraphView;
}

/** Узел веера: пилюля-облачко в мировых координатах (не узел симуляции). */
interface GNode {
  id: string;
  title: string;
  /** Полная карточка для отрисовки в цветах/шрифте мысли. */
  ref: ThoughtRef | Thought;
  /** Позиция и размер пилюли в мировых координатах, px. */
  x: number;
  y: number;
  width: number;
  height: number;
  center: boolean;
  /** SVG-группа узла (проставляется при отрисовке). */
  g?: SVGGElement;
}

/** Ребро веера: оба конца — пилюли раскладки. */
interface GEdge {
  /** Ключ ребра — id связи. */
  key: string;
  source: GNode;
  target: GNode;
  /** Имя типа связи в направлении источника→цели ('' — связи без типа). */
  label: string;
  /** Исходная связь — для эффективного оформления линии. */
  link: Link;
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

  // Модель шариков: группы по строкам свойств карточки центра, счётчики и
  // инвариант покрытия рёбер. Пределов наглядности нет — все соседи и все
  // связи идут в отрисовку; шарики (T2/T3) используют те же группы.
  const model = buildMiniGraphModel({
    centerId: center.id,
    properties: opts.propertyRows,
    neighbours: opts.neighbours.map((nb) => ({ id: nb.id, title: nb.title })),
    links: opts.links,
    linkTypes: store.state.linkTypes,
    collapsed: opts.collapsedKeys,
  });

  // --- Раскладка T2: детерминированный веер ---------------------------------
  // Скрытый пробник для замера реальной ширины фабричных облачков (раскладка
  // ограничивает видимую длину названия, а не подсчёт символов).
  const probeHost = div('mini-graph-probe');
  probeHost.style.cssText = 'position:fixed;left:-10000px;top:0;visibility:hidden;pointer-events:none;';
  document.body.append(probeHost);

  const pills: MiniGraphPill[] = [];
  const refById = new Map<string, ThoughtRef | Thought>();
  pills.push({
    id: center.id,
    title: center.title,
    width: measureCloudWidth(probeHost, center),
    height: PILL_H,
  });
  refById.set(center.id, center);
  for (const nb of opts.neighbours) {
    pills.push({
      id: nb.id,
      title: nb.title,
      width: measureCloudWidth(probeHost, nb),
      height: PILL_H,
    });
    refById.set(nb.id, nb);
  }
  probeHost.remove();

  const layoutInput = {
    centerId: center.id,
    groups: model.groups,
    pills,
    manualPositions: opts.view?.positions ?? {},
  };
  // Первый проход — без viewport: позиции веера от него не зависят. Когда
  // контейнер получит размер, пересчёт даст fitScale/minScale (S2).
  const layout = computeMiniGraphLayout(layoutInput);

  // Узлы плоской отрисовки T2: одна пилюля на мысль (`layout.nodes`), центр
  // отдельно. Шарики (`layout.balls`) резервируют место в bbox, их отрисовка
  // и сворачивание — T3.
  const nodes: GNode[] = [];
  const centerNode: GNode = {
    id: center.id,
    title: center.title,
    ref: center,
    x: layout.center.x,
    y: layout.center.y,
    width: layout.center.width,
    height: layout.center.height,
    center: true,
  };
  nodes.push(centerNode);
  for (const node of layout.nodes) {
    const ref = refById.get(node.id);
    if (ref === undefined) continue;
    nodes.push({
      id: node.id,
      title: ref.title,
      ref,
      x: node.x,
      y: node.y,
      width: node.width,
      height: node.height,
      center: false,
    });
  }
  const nodeById = new Map(nodes.map((n) => [n.id, n]));

  // Плоская отрисовка T1: каждое ребро из модели становится линией — из
  // одиночных линий (свойства/структурные/fallback) или из шарика (когда
  // развёрнут). Покрытие проверено моделью (`coverage.ok`), поэтому линий не
  // больше и не меньше, чем рёбер мысли. Чипы «+N» и массовые пороги удалены.
  const visibleLinks = [
    ...model.balls.filter((ball) => !ball.collapsed).flatMap((ball) => ball.links),
    ...model.lines.map((line) => line.link),
  ];
  const linkTypes = store.state.linkTypes;
  const linkById = new Map(visibleLinks.map((link) => [link.id, link]));

  // Рёбра: список и полосы встречных связей берём у раскладки (она обошла те
  // же группы модели), направление и имя типа — у САМОЙ связи (фактический
  // источник → цель), а не «от центра»: входящая связь рисуется стрелкой в
  // центр (задача 6811d5e7, п.1).
  const edges: GEdge[] = [];
  for (const layoutEdge of layout.edges) {
    const link = linkById.get(layoutEdge.key);
    const other = nodeById.get(layoutEdge.thoughtId);
    if (link === undefined || other === undefined) continue;
    const oriented = orientLink(link, center.id);
    const type =
      link.type_id === null ? undefined : linkTypes.find((lt) => lt.id === link.type_id);
    edges.push({
      key: link.id,
      source: oriented.fromCenter ? centerNode : other,
      target: oriented.fromCenter ? other : centerNode,
      label: edgeTypeName(type, oriented.fromCenter),
      link,
      laneOffset: layoutEdge.laneOffset,
    });
  }

  // --- SVG-холст: единое пространство координат -----------------------------
  const svg = svgEl('svg');
  svg.setAttribute('class', 'mini-graph-canvas');
  // Без viewBox: мировые координаты графа = CSS-пиксели контейнера, а
  // единственный масштаб/сдвиг даёт трансформ world-группы (d3-zoom).
  const world = svgEl('g');
  world.setAttribute('class', 'mini-graph-world');
  const edgesG = svgEl('g');
  edgesG.setAttribute('class', 'mini-graph-edges');
  const nodesG = svgEl('g');
  nodesG.setAttribute('class', 'mini-graph-nodes');
  world.append(edgesG, nodesG);
  svg.append(world);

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
     * позиционируется в `paintEdge`. `null` у живых рёбер.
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
    const visual = resolveEdgeVisual(linkTypes, edge.link);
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
    // что и на карте (ошибка 355319d4).
    let badge: SVGForeignObjectElement | null = null;
    if (trashed) {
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
    fo.setAttribute('width', String(node.width));
    fo.setAttribute('height', String(node.height));
    // Пилюля центрирована на узле (как прежний rect): без x/y контейнер
    // рисовался бы от точки узла вправо-вниз, а облачко отклеивалось бы.
    fo.setAttribute('x', String(-node.width / 2));
    fo.setAttribute('y', String(-node.height / 2));
    fo.append(cloud);
    g.append(fo);

    node.g = g;
    byId.set(node.id, { node, g, cloud });
    nodesG.append(g);
  }

  // --- Геометрия рёбер (чистая раскладка) -----------------------------------
  const paintEdge = (draw: EdgeDraw): void => {
    const { edge, line, arrow, label, hit, badge } = draw;
    // Общая геометрия с раскладкой: обрезка по эллипсу пилюли, полоса
    // встречных рёбер, стрелка у фактической цели, подпись над серединой.
    const geometry = buildMiniGraphEdgeGeometry(edge.source, edge.target, {
      laneOffset: edge.laneOffset,
      hasLabel: edge.label !== '',
      labelOffset: MINI_GRAPH_LAYOUT_DEFAULTS.labelOffset,
    });
    const { source: a, target: b } = geometry;
    line.setAttribute('x1', String(a.x));
    line.setAttribute('y1', String(a.y));
    line.setAttribute('x2', String(b.x));
    line.setAttribute('y2', String(b.y));
    hit.setAttribute('x1', String(a.x));
    hit.setAttribute('y1', String(a.y));
    hit.setAttribute('x2', String(b.x));
    hit.setAttribute('y2', String(b.y));
    // Ровно одна стрелка на ребро — у конца (цель), по вектору ребра.
    arrow.setAttribute(
      'points',
      geometry.arrow.map((point) => `${point.x},${point.y}`).join(' '),
    );
    if (label !== null && geometry.label !== null) {
      label.setAttribute('x', String(geometry.label.x));
      label.setAttribute('y', String(geometry.label.y));
    }
    // Метка корзины — на трети ребра (не в середине: там подпись типа), в
    // мировых координатах; положение пересчитывается при перетаскивании
    // узлов, чтобы метка не отклеивалась от линии (ошибка 355319d4).
    if (badge !== null) {
      const bx = a.x + (b.x - a.x) * TRASH_BADGE_T;
      const by = a.y + (b.y - a.y) * TRASH_BADGE_T;
      badge.setAttribute('x', String(bx - TRASH_BADGE_SIZE / 2));
      badge.setAttribute('y', String(by - TRASH_BADGE_SIZE / 2));
    }
  };

  const paintAll = (): void => {
    for (const entry of byId.values()) {
      entry.g.setAttribute('transform', `translate(${entry.node.x},${entry.node.y})`);
    }
    for (const draw of edgeDraws) paintEdge(draw);
  };
  paintAll();

  // --- Зум (колесо) и пан (ЛЕВАЯ кнопка) единым трансформом world ----------
  // Левая кнопка по пустому месту — панорама; на узле d3-drag перехватывает
  // mousedown и гасит распространение, поэтому узел тащится, а не панорамирует
  // холст. Правая кнопка холст не двигает: контекстные меню работают как есть.
  // Нижняя граница зума — из раскладки (`min(0.3, fitScale)`), а не константа:
  // иначе граф на 500+ пилюль нельзя было бы увидеть целиком (S2).
  const zoomBehavior = zoom<SVGSVGElement, unknown>()
    .scaleExtent([layout.minScale, MAX_ZOOM_SCALE])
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

  // Текущий fit-вид (стартовый S2) и вид сброса к 100% (Ctrl+Alt+0); оба
  // считаются после замера контейнера, когда известны его размеры.
  let fitTransform: ZoomTransform = zoomIdentity;
  let resetTransform: ZoomTransform = zoomIdentity;
  /**
   * Держит нижнюю границу зума не выше уже показанного масштаба: сохранённый
   * вид из прошлой сборки законен, даже если новый fit оказался крупнее.
   */
  const applyScaleExtent = (minScale: number): void => {
    const current = zoomTransform(svg).k;
    const lower = Math.min(
      minScale,
      Number.isFinite(current) && current > 0 ? current : minScale,
    );
    zoomBehavior.scaleExtent([Math.max(1e-4, lower), MAX_ZOOM_SCALE]);
  };

  // --- Локальный зум с клавиатуры (требование 8866647b, задача 8572ef40) ----
  // Канвас — точка остановки Tab: пока фокус в нём, действует область
  // `editor-graph`; её сочетания Ctrl+Alt+=/Ctrl+Alt+-/Ctrl+Alt+0 (ошибка
  // 029452f3) затеняют глобальный зум холста (требование 552da9eb), а уход
  // каретки возвращает жест холсту.
  svg.setAttribute('tabindex', '0');
  svg.setAttribute('role', 'application');
  svg.setAttribute('aria-label', t('graphTab.zoomCanvasLabel'));
  bindGraphZoomKeys(svg, zoomBehavior, () => resetTransform);

  // --- Drag узлов ------------------------------------------------------------
  // Позиции веера детерминированы; перетаскивание — ручное смещение поверх
  // веера. Перерисовываются только рёбра перемещаемой мысли (соседи стоят).
  const drawsByNode = new Map<GNode, EdgeDraw[]>();
  for (const draw of edgeDraws) {
    for (const node of new Set<GNode>([draw.edge.source, draw.edge.target])) {
      const list = drawsByNode.get(node);
      if (list === undefined) drawsByNode.set(node, [draw]);
      else list.push(draw);
    }
  }
  for (const { node, g, cloud } of byId.values()) {
    select(g)
      .datum(node)
      .call(
        drag<SVGGElement, GNode>()
          .on('drag', (event) => {
            // d3-drag стартует уже на mousedown — помечаем «было
            // перетаскивание» только при реальном движении, иначе любой
            // клик с микросдвигом подавлялся бы как drag (приёмка 0.8.1).
            // Метка на облачке: клик, который браузер отправит сразу после
            // drag, подавляется в onClick фабричных действий.
            draggedByDrag.add(cloud);
            node.x = event.x;
            node.y = event.y;
            g.setAttribute('transform', `translate(${node.x},${node.y})`);
            for (const draw of drawsByNode.get(node) ?? []) paintEdge(draw);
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

  // --- Стартовый вид: fit по границам веера (S2) -----------------------------
  // Контейнер получает размер только после вставки root в DOM, поэтому fit
  // считается по первому измерению; до него действует сохранённый вид или
  // единичный масштаб. Нижняя граница зума — из раскладки.
  let fitted = opts.view !== undefined;
  const applyMeasuredView = (): void => {
    const width = viewport.clientWidth;
    const height = viewport.clientHeight;
    if (width <= 0 || height <= 0) return;
    const measured = computeMiniGraphLayout({
      ...layoutInput,
      viewport: { width, height },
    });
    fitTransform = zoomIdentity
      .translate(width / 2, height / 2)
      .scale(measured.fitScale)
      .translate(-measured.bbox.centerX, -measured.bbox.centerY);
    // Сброс зума клавиатурой — к 100% с центром мысли в центре вида
    // (прежняя семантика viewBox), раскладка не пересобирается.
    resetTransform = zoomIdentity.translate(width / 2, height / 2);
    applyScaleExtent(measured.minScale);
    if (!fitted) {
      fitted = true;
      select(svg).call(zoomBehavior.transform, fitTransform);
    }
  };
  applyMeasuredView();
  if (typeof ResizeObserver === 'function') {
    const resizeObserver = new ResizeObserver(() => applyMeasuredView());
    resizeObserver.observe(viewport);
  }

  // Шапка: понятные показатели, каждый со своей подсказкой (задача 6811d5e7,
  // п.6; новые счётчики — T1 608c9f2f). «Соседей» — уникальные мысли-соседи;
  // «Скрыто мыслей» — уникальные мысли, скрытые свёрнутыми шариками (ноль не
  // показывается). Числа считает модель от фактических рёбер, не от предела.
  const header = div('mini-graph-header');
  for (const entry of graphStatEntries(model.stats)) {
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
  resetTransform: () => ZoomTransform,
): void {
  const zoomTo = (factor: number | 'reset'): boolean => {
    // Панель могли пересобрать, пока контекст держал фокус: мёртвый канвас
    // ничего не масштабирует, нажатие остаётся слоям ниже.
    if (svg.isConnected !== true) return false;
    // Сброс — к стартовому fit-виду веера, а не к identity: у веера центр
    // мира (0,0) не совпадает с центром экрана (S2).
    if (factor === 'reset') zoomBehavior.transform(select(svg), resetTransform());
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

/**
 * Клик по метке корзины помеченного ребра: диалог одной связи (восстановление
 * или окончательное удаление). Общий диалог корзины нужен только для скрытых
 * рёбер шарика — его подключит отрисовка шариков (T3).
 */
async function openTrashedLinkDialog(linkId: string): Promise<void> {
  const networkId = store.state.networkId;
  if (networkId === null) return;
  const { openLinkDeleteDialog } = await import('../trash.js');
  await openLinkDeleteDialog(networkId, linkId);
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
