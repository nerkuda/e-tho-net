/**
 * Мини-граф редактора (задача 8ab775d9, единая модель связей; веерная
 * раскладка — T2 тех.проекта 32e63179, задача 0a8eef07; отрисовка шариков и
 * восстановление расположения — T3, задача 107e53d1).
 *
 * В стиле Obsidian: центральный узел — редактируемая мысль, вокруг — все
 * мысли, до которых из центра доходит одно ребро любого типа (структурное
 * «Родители»/«Потомки» или типизированное свойство-связь, оба направления).
 *
 * Интерактив:
 *  - детерминированный веер без физики (ADR «веерная раскладка мини-графа
 *    вместо d3-force»): сектора групп считает чистая раскладка
 *    `editor/mini-graph-layout.ts`, DOM не пересчитывается каждый кадр; узлы и
 *    шарики можно перетаскивать, после drag рисуются только рёбра перемещаемой
 *    ветви;
 *  - шарик — узел-группа строки свойства центра (T3, ADR 7b4001a2): клик
 *    сворачивает и разворачивает его мысли; кружок фиксированного диаметра,
 *    имя свойства — подписью снаружи под ним, внутри кружка — число живых
 *    связей свойства ВСЕГДА, у свёрнутого и развёрнутого (решение 10.12.2026,
 *    расширено кругом 3 11.12.2026); подсказка называет число мыслей и живых
 *    связей. Шарик собран из эталонного тумблера `lib/ui/toggle` и бейджа
 *    `lib/ui/badge` — облик по стандарту a2488f05 без нового модуля
 *    дизайн-системы;
 *  - ребро «центр ↔ шарик» видно ВСЕГДА: и у свёрнутого, и у развёрнутого
 *    шарика; стрелка — по стороне свойства (`out` — центр → шарик, `in` —
 *    шарик → центр), толщина от числа связей не зависит (решения 10.12.2026,
 *    круг 4 11.12.2026);
 *  - одна мысль — ОДНА пилюля (круг 4): сколько бы свойств и направлений её
 *    ни содержали, встречные связи и участие в нескольких шариках приходят
 *    линиями к этой же пилюле; снимок вида хранит позицию по id мысли
 *    (старый составной ключ `property_id|direction` + мысль читается);
 *  - видимость (круг 4): мысль с прямой связью (структурной или одиночной
 *    типизированной) видна всегда; мысль без прямой связи видна, пока раскрыт
 *    хотя бы один её шарик; прямые линии идут пачкой параллельных полос, а
 *    раскрытый шарик тянет линии ко всем своим мыслям — к уже стоящим пилюлям;
 *  - колесо — зум, ПАН — левой кнопкой по пустому месту; ЛИНИИ И УЗЛЫ ЖИВУТ В
 *    ОДНОМ пространстве координат (единый трансформ world-группы), поэтому
 *    облачка всегда «приклеяны» к концам связей;
 *  - стартовый вид — fit по границам веера с отступами; нижняя граница зума
 *    берётся из раскладки (`min(0.3, fitScale)`), поэтому большой граф всегда
 *    помещается целиком;
 *  - «Вернуть расположение» (кнопка в шапке и действие `editorGraph.resetLayout`)
 *    сбрасывает ручные позиции мыслей и шариков и заново применяет fit;
 *    данные и свёрнутость не меняет. `Ctrl+Alt+0` остаётся сбросом масштаба;
 *  - hover на связи — tooltip «тип: источник -> назначение», линия
 *    подсвечивается, связанные облачка и шарик получают оранжевую рамку и
 *    всплывают наверх;
 *  - стрелки на линиях показывают ФАКТИЧЕСКОЕ направление связи (источник →
 *    цель), а не «от центра»: для входящей связи стрелка смотрит в шарик/центр;
 *    ровно одна стрелка на связь, встречные связи одной пары мыслей разведены
 *    по параллельным полосам;
 *  - линии окрашены/штрихованы/утолщены по эффективному оформлению типа связи
 *    (наследование по цепочке предков, как на карте), для связи без типа —
 *    нейтральное оформление приложения; помеченное на удаление ребро
 *    приглушается, становится пунктирным, помечается в тултипе «(в корзине)» и
 *    получает кликабельную метку корзины (восстановление через диалог связи);
 *    у свёрнутого шарика со скрытыми рёбрами в корзине метка стоит на шарике и
 *    открывает общий диалог корзины;
 *  - облачка мыслей — как везде: значок (свой, иначе унаследованный от типа по
 *    цепочке предков, иначе встроенное дефолтное облачко) и цвета/шрифт мысли,
 *    неактуальная бледная, помеченная на удаление — с меткой корзины;
 *  - Ctrl+hover — предпросмотр постоянного комментария (как на карте), а на
 *    иконке-картинке — «лупа» с полной картинкой (как везде, `lib/image-zoom`);
 *  - клик — открыть в редакторе, двойной — в фокус (с активацией карты),
 *    правый/Shift+F10 — контекстное меню облачка.
 *
 * Правила рёбер, группировки и счётчиков шапки живут в чистой модели
 * `mini-graph-model.ts` (направление/имя типа/тултип, оформление линии,
 * шарики по строкам свойств карточки, показатели), геометрия веера и рёбер —
 * в `mini-graph-layout.ts`; здесь только отрисовка и интерактив. Пределов
 * наглядности нет: показываются все соседи и все живые связи, а роль
 * ограничителя отдана шарикам.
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
// Шарик — эталонный тумблер и бейдж дизайн-системы (стандарт a2488f05):
// семантика сворачивания, клавиатура Space/Enter и aria-pressed уже в фасаде,
// вид владельца — классом `mini-graph-ball` в styles/legacy.css.
import { badge } from '../lib/ui/badge.js';
import { uiButton } from '../lib/ui/button.js';
import { toggleButton } from '../lib/ui/toggle.js';
import { store } from '../state.js';
import { toggleSelection } from '../selection/selection.js';
import {
  buildMiniGraphEdgeGeometry,
  computeMiniGraphLayout,
  miniGraphBallNodeId,
  MINI_GRAPH_BALL_DIAMETER,
  MINI_GRAPH_BALL_LABEL_GAP,
  MINI_GRAPH_BALL_LABEL_HEIGHT,
  MINI_GRAPH_BALL_LABEL_MAX_W,
  MINI_GRAPH_LAYOUT_DEFAULTS,
  type MiniGraphBallEdgeSpec,
  type MiniGraphBallPill,
  type MiniGraphLayoutInput,
  type MiniGraphLayoutNodeLike,
  type MiniGraphLayoutResult,
  type MiniGraphPill,
  type MiniGraphPoint,
} from './mini-graph-layout.js';
import {
  ballBadgeCount,
  ballCenterEdge,
  ballTooltip,
  buildMiniGraphModel,
  edgeTooltip,
  edgeTypeName,
  graphStatEntries,
  isTrashedEdge,
  orientLink,
  resolveEdgeVisual,
  resolveGraphVisibility,
  type EdgeVisual,
  type GraphPropertyRow,
  type GraphVisibility,
  type MiniGraphGroup,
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
/** Минимальная ширина подписи шарика; короче — подпись центрируется под кружком. */
const BALL_LABEL_MIN_W = 24;
/** Порог подавления клика после перетаскивания шарика, px (R2). */
const CLICK_SUPPRESS_PX = 3;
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
 *
 * Ключ позиции (круг 4): id мысли — одна пилюля на мысль; `group:<key>` у
 * шарика и id центра. Записи старого формата «составной ключ экземпляра»
 * (T3) и «только id мысли» (снимок T2) читаются раскладкой.
 */
export interface MiniGraphView {
  /** Текущий зум/панорама (d3 transform мира). */
  zoom: { k: number; x: number; y: number };
  /** Позиции узлов в мировых координатах по ключам, описанным выше. */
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
   * Переключение свёрнутости шарика: владелец состояния (вкладка) обновляет
   * набор ключей и пересобирает панель. Без колбэка шарик только отрисовывается.
   */
  onToggleBall?: (groupKey: string, collapsed: boolean) => void;
  /**
   * Занять всю доступную высоту родителя (вкладка «Граф»). По умолчанию
   * `false` — фиксированные 280 px, как в группе «Локальный граф».
   */
  fillHeight?: boolean;
  /** Восстановить зум/панораму и стартовые позиции узлов после пересборки. */
  view?: MiniGraphView;
  /**
   * Видимость неактуальных и корзины по сетевым настройкам. Панель передаёт
   * снимок `store.state` того же момента, что и фильтрацию соседей/связей;
   * без опции берутся текущие настройки store.
   */
  visibility?: GraphVisibility;
}

/** Узел веера: пилюля-облачко или шарик-группа в мировых координатах. */
interface GNode {
  /** id мысли; у шарика — `group:<key>` (`miniGraphBallNodeId`). */
  id: string;
  /** Ключ снимка вида: id мысли; `group:<key>` у шарика. */
  positionKey: string;
  /** Ключ группы модели (у центра — `null`). */
  groupKey: string | null;
  title: string;
  /** Полная карточка для отрисовки в цветах/шрифте мысли; у шарика — `null`. */
  ref: ThoughtRef | Thought | null;
  /** Позиция и размер габарита в мировых координатах, px. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Диаметр кружка шарика; у мысли — 0 (габарит — пилюля). */
  diameter: number;
  /** Ширина подписи под кружком шарика; у мысли — 0. */
  labelWidth: number;
  /** Угол веера: нужен шарику, чтобы отличить ручной сдвиг от позиции веера. */
  angle: number;
  center: boolean;
  /** Мысль или шарик свойства. */
  kind: 'thought' | 'ball';
  /** Шарик свёрнут (только `kind: 'ball'`). */
  collapsed: boolean;
  /** Позиция сдвинута вручную — только такие попадают в снимок вида. */
  manual: boolean;
  /** SVG-группа узла (проставляется при отрисовке). */
  g?: SVGGElement;
}

/** Ребро веера: мысль на внешнем кольце и её шарик (если группа — шарик). */
interface GEdge {
  /** Ключ ребра — id связи. */
  key: string;
  /** Ключ группы модели — адрес для DOM-проб линий свойства. */
  groupKey: string;
  /** Мысль — конец ребра на внешнем кольце. */
  member: GNode;
  /** Шарик группы; линия развёрнутой группы идёт от него (круг 3). */
  ball: GNode | null;
  /** Центр — источник связи (фактическое направление). */
  fromCenter: boolean;
  /** Подпись на линии; у ветвей шарика и структурных пустая. */
  label: string;
  /** Тултип фактического направления с именем типа (не зависит от подписи). */
  tooltip: string;
  /** Исходная связь — для эффективного оформления линии. */
  link: Link;
  /**
   * Смещение полосы (px мира) вдоль канонической нормали пары — все прямые
   * связи одной пары (в т.ч. встречные) идут параллельной пачкой, не
   * перекрываясь (см. `assignParallelLanes`, круг 4).
   */
  laneOffset: number;
}

/** Измеренная подпись и собранный кружок шарика до раскладки. */
interface BallBase {
  group: MiniGraphGroup;
  button: HTMLButtonElement;
  /** Диаметр кружка (константа, решение 10.12.2026). */
  diameter: number;
  /** Измеренная ширина подписи под кружком. */
  labelWidth: number;
}

/** SVG namespace helper. */
function svgEl<K extends keyof SVGElementTagNameMap>(tag: K): SVGElementTagNameMap[K] {
  return document.createElementNS('http://www.w3.org/2000/svg', tag);
}

/** Стрелка ребра: ровно одна на ребро, класс — вид ребра (обычное/шарик). */
function edgeArrow(className: string): SVGPolygonElement {
  const arrow = svgEl('polygon');
  arrow.setAttribute('class', className);
  return arrow;
}

/**
 * Ширина пилюли узла: ограничена раскладкой фабричного облачка (текст
 * обрезается многоточием внутри), а не подсчётом символов (ADR «Обрезка
 * текста — раскладкой, а не подсчётом символов»). Облачко собирается заранее
 * и замеряется в скрытом пробнике — раскладка получает реальную ширину.
 */
function measureCloudWidth(probeHost: HTMLElement, input: Parameters<typeof createThoughtCloud>[0]): number {
  const probe = createThoughtCloud(input, { profile: 'graph' });
  probeHost.append(probe);
  const w = probe.offsetWidth;
  probe.remove();
  return Math.min(CLOUD_MAX_W, Math.max(CLOUD_MIN_W, w));
}

/** Собирает кружок шарика: тумблер, бейдж живых связей, подсказка. */
function buildBallButton(
  group: MiniGraphGroup,
  onToggle: ((groupKey: string, collapsed: boolean) => void) | undefined,
): HTMLButtonElement {
  let title = ballTooltip(group);
  if (group.trashedLinks > 0) {
    title = `${title} ${t('miniGraph.ballTrashHint', group.trashedLinks)}`;
  }
  // Имя свойства стоит снаружи кружка подписью; внутри — число живых связей
  // свойства ВСЕГДА, и у свёрнутого, и у развёрнутого шарика (решение
  // заказчика 11.12.2026, круг 3). Доступное имя кнопки даёт title/aria-label.
  const handle = toggleButton({
    title,
    pressed: group.collapsed,
    extraClass: group.collapsed ? 'mini-graph-ball mini-graph-ball--collapsed' : 'mini-graph-ball',
    onChange: (pressed) => onToggle?.(group.key, pressed),
  });
  // Число живых связей свойства, а не скрытых мыслей: 0 невозможен, и
  // «число 0 при живых связях» больше не воспроизводится (10.12.2026).
  const count = badge(String(ballBadgeCount(group)), {
    extraClass: 'mini-graph-ball-count',
  });
  count.setAttribute('aria-hidden', 'true');
  handle.root.append(count);
  return handle.root;
}

/**
 * Ширина подписи шарика в пикселях мира: подпись стоит под кружком, поэтому
 * её ширина входит в габарит раскладки (длинное имя не ложится на соседей).
 * Оценка по символам — запасной путь, когда CSS/шрифт ещё не дали размер.
 */
function measureBallLabelWidth(probeHost: HTMLElement, label: string): number {
  const probe = span(label, 'mini-graph-ball-label');
  probe.style.display = 'inline-block';
  probeHost.append(probe);
  const measured = probe.offsetWidth;
  probe.remove();
  const fallback = label.length * 7;
  return Math.min(
    MINI_GRAPH_BALL_LABEL_MAX_W,
    Math.max(BALL_LABEL_MIN_W, measured > 0 ? measured : fallback),
  );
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
  // связи идут в отрисовку; шарики используют те же группы. Невидимое по
  // сетевым настройкам отсекает модель (задача 2028c5e8) — панель передаёт
  // тот же снимок настроек, по которому фильтровала данные.
  const visibility = resolveGraphVisibility(
    opts.visibility ?? {
      showInactive: store.state.showInactive,
      showTrash: store.state.showTrash,
    },
  );
  const model = buildMiniGraphModel({
    centerId: center.id,
    properties: opts.propertyRows,
    neighbours: opts.neighbours.map((nb) => ({
      id: nb.id,
      title: nb.title,
      active: nb.active,
      marked_for_deletion: nb.marked_for_deletion,
    })),
    links: opts.links,
    linkTypes: store.state.linkTypes,
    visibility,
    collapsed: opts.collapsedKeys,
  });
  const groupByKey = new Map(model.groups.map((group) => [group.key, group]));

  // --- Замеры до раскладки: облачка и шарики в скрытом пробнике -------------
  // Ширины пилюль кэшируются до раскладки: один reflow на весь граф, а не
  // чтение DOM на каждую координату (R5).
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

  // Шарики — кружок фиксированного диаметра и подпись под ним (решение
  // 10.12.2026): измеряется только ширина подписи, габарит раскладки —
  // max(диаметр, подпись) × (диаметр + зазор + высота подписи). Бейдж живых
  // связей стоит внутри кружка и габарит не меняет.
  const ballBases = new Map<string, BallBase>();
  for (const group of model.balls) {
    ballBases.set(group.key, {
      group,
      button: buildBallButton(group, opts.onToggleBall),
      diameter: MINI_GRAPH_BALL_DIAMETER,
      labelWidth: measureBallLabelWidth(probeHost, group.label),
    });
  }
  probeHost.remove();
  const ballPills: MiniGraphBallPill[] = [...ballBases.values()].map((base) => ({
    groupKey: base.group.key,
    label: base.group.label,
    labelWidth: base.labelWidth,
    diameter: base.diameter,
  }));
  // Ребро «центр ↔ шарик»: линия видна ВСЕГДА — и у свёрнутого, и у
  // развёрнутого шарика (круг 4, 11.12.2026). Направление стрелки — сторона
  // свойства (`out` — центр → шарик, `in` — шарик → центр); толщина от числа
  // связей не зависит (решение 10.12.2026).
  const ballEdges: MiniGraphBallEdgeSpec[] = [];
  for (const group of model.balls) {
    const edge = ballCenterEdge(group);
    if (edge !== null) ballEdges.push({ groupKey: group.key, fromCenter: edge.fromCenter });
  }

  // Ручные позиции поверх веера; команда восстановления заменяет набор пустым
  // и пересчитывает раскладку (данные и свёрнутость не трогаются).
  let manualPositions: Record<string, MiniGraphPoint> = { ...(opts.view?.positions ?? {}) };
  const layoutInput: MiniGraphLayoutInput = {
    centerId: center.id,
    groups: model.groups,
    // Видимость круга 4: прямые связи плюс мысли раскрытых шариков; у скрытой
    // мысли нет ни пилюли, ни линий.
    visible: new Set(model.visibleThoughtIds),
    pills,
    balls: ballPills,
    ballEdges,
    manualPositions,
  };
  // Первый проход — без viewport: позиции веера от него не зависят. Когда
  // контейнер получит размер, пересчёт даст fitScale/minScale (S2).
  const layout = computeMiniGraphLayout(layoutInput);

  // --- Узлы: центр + ОДНА пилюля на видимую мысль --------------------------
  // Круг 4: одна мысль — одна пилюля, сколько бы свойств и направлений её ни
  // содержали. Встречные связи и участие в нескольких шариках приходят
  // линиями к этой же пилюле. Скрытые мысли (все шарики свёрнуты, прямых
  // связей нет) раскладка не размещает и линии к ним не рисует.
  const nodes: GNode[] = [];
  const centerNode: GNode = {
    id: center.id,
    positionKey: center.id,
    groupKey: null,
    title: center.title,
    ref: center,
    x: layout.center.x,
    y: layout.center.y,
    width: layout.center.width,
    height: layout.center.height,
    diameter: 0,
    labelWidth: 0,
    angle: 0,
    center: true,
    kind: 'thought',
    collapsed: false,
    manual: layout.center.manual,
  };
  nodes.push(centerNode);
  for (const node of layout.nodes) {
    const ref = refById.get(node.id);
    if (ref === undefined) continue;
    nodes.push({
      id: node.id,
      // Одна мысль — один ключ позиции; старый составной ключ T3 читается
      // раскладкой как fallback (`property_id|direction|thought_id`).
      positionKey: node.id,
      groupKey: node.groupKey,
      title: ref.title,
      ref,
      x: node.x,
      y: node.y,
      width: node.width,
      height: node.height,
      diameter: 0,
      labelWidth: 0,
      angle: node.angle,
      center: false,
      kind: 'thought',
      collapsed: false,
      manual: node.manual,
    });
  }
  const nodeByThought = new Map(
    nodes.filter((node) => !node.center).map((node) => [node.id, node]),
  );

  // --- Шарики на внутреннем кольце ------------------------------------------
  const ballNodes: GNode[] = [];
  for (const ball of layout.balls) {
    const base = ballBases.get(ball.groupKey);
    if (base === undefined) continue;
    ballNodes.push({
      id: ball.id,
      positionKey: miniGraphBallNodeId(ball.groupKey),
      groupKey: ball.groupKey,
      title: base.group.label,
      ref: null,
      x: ball.x,
      y: ball.y,
      width: ball.width,
      height: ball.height,
      diameter: ball.circleDiameter ?? base.diameter,
      labelWidth: ball.labelWidth ?? base.labelWidth,
      angle: ball.angle,
      center: false,
      kind: 'ball',
      collapsed: base.group.collapsed,
      manual: ball.manual,
    });
  }
  const ballByKey = new Map(
    ballNodes
      .filter((ball) => ball.groupKey !== null)
      .map((ball) => [ball.groupKey as string, ball]),
  );

  // Ребра: все видимые связи — прямые строки и линии РАСКРЫТЫХ шариков
  // (включая помеченные на удаление). Линия шарика идёт от шарика к своей
  // пилюле — при перетаскивании шарика она тянется; подписи на ней нет, имя
  // свойства стоит на шарике (R1/п.4). Одиночная типизированная линия
  // подписана именем свойства центральной мысли (круг 3, 11.12.2026) — его
  // готовит модель T1 (`MiniGraphLine.label`), включая суффикс стороны при
  // совпадении имён; структурная линия остаётся без подписи.
  const lineLabelById = new Map(model.lines.map((line) => [line.link.id, line.label]));
  const visibleLinks: Link[] = [];
  for (const group of model.groups) {
    // Линии свёрнутого шарика остаются внутри него (круг 4): к его мыслям,
    // если они не видны прямой связью, линий нет.
    if (group.kind === 'ball' && group.collapsed) continue;
    for (const link of group.links) visibleLinks.push(link);
  }
  const linkTypes = store.state.linkTypes;
  const linkById = new Map(visibleLinks.map((link) => [link.id, link]));
  const edges: GEdge[] = [];
  for (const layoutEdge of layout.edges) {
    const link = linkById.get(layoutEdge.key);
    // Круг 4: любая линия приходит к единственной пилюле мысли — и встречная
    // связь, и линия второго шарика.
    const member = nodeByThought.get(layoutEdge.thoughtId);
    if (link === undefined || member === undefined) continue;
    const oriented = orientLink(link, center.id);
    const type =
      link.type_id === null ? undefined : linkTypes.find((lt) => lt.id === link.type_id);
    const typeName = edgeTypeName(type, oriented.fromCenter);
    const group = groupByKey.get(layoutEdge.groupKey);
    const trashed = isTrashedEdge(link);
    edges.push({
      key: link.id,
      groupKey: layoutEdge.groupKey,
      member,
      ball: ballByKey.get(layoutEdge.groupKey) ?? null,
      fromCenter: oriented.fromCenter,
      label:
        group?.kind === 'ball'
          ? ''
          : (lineLabelById.get(link.id) ?? typeName),
      tooltip: edgeTooltip(
        typeName,
        oriented.fromCenter ? center.title : member.title,
        oriented.fromCenter ? member.title : center.title,
        trashed,
      ),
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
  // Шарики между линиями и мыслями: линии под ними, облачка поверх.
  const ballsG = svgEl('g');
  ballsG.setAttribute('class', 'mini-graph-balls');
  const nodesG = svgEl('g');
  nodesG.setAttribute('class', 'mini-graph-nodes');
  world.append(edgesG, ballsG, nodesG);
  svg.append(world);

  // --- Слои предпросмотра перетаскивания шарика (R5) -------------------------
  // У развёрнутого шарика 500 рёбер; поштучная перерисовка SVG-линий, стрелок
  // и прозрачных hit-зон давала ~22 fps на стенде 500+200. На время drag рёбра
  // шарика сводятся в один `<path>` на вариант оформления. Путь живёт в
  // основном SVG поверх обычных линий (в экранных координатах), а шарики и
  // мысли на время drag поднимаются в отдельный слой ещё выше — визуальный
  // порядок «линии под узлами» сохраняется. Обновление пути перерисовывает
  // только основной SVG без облачков, поэтому кадр дешёвый; отдельный
  // промежуточный SVG-слой, наоборот, стоил десятки миллисекунд (software-
  // compositing двух прозрачных слоёв).
  const previewG = svgEl('g');
  previewG.setAttribute('class', 'mini-graph-drag-preview');
  svg.append(previewG);
  const nodesOverlay = svgEl('svg');
  nodesOverlay.setAttribute('class', 'mini-graph-nodes-overlay');
  const overlayWorld = svgEl('g');
  overlayWorld.setAttribute('class', 'mini-graph-world');
  nodesOverlay.append(overlayWorld);
  // Перетаскиваемый шарик — в собственном верхнем слое: иначе его transform
  // каждый кадр перерисовывает весь слой с сотнями облачков (R5).
  const ballOverlay = svgEl('svg');
  ballOverlay.setAttribute('class', 'mini-graph-ball-overlay');
  const ballOverlayWorld = svgEl('g');
  ballOverlayWorld.setAttribute('class', 'mini-graph-world');
  ballOverlay.append(ballOverlayWorld);
  const worldLayers = [world, overlayWorld, ballOverlayWorld];
  const applyWorldTransform = (value: string): void => {
    for (const layer of worldLayers) layer.setAttribute('transform', value);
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
     * позиционируется в `paintEdge`. `null` у живых рёбер.
     */
    badge: SVGForeignObjectElement | null;
  }
  const edgeDraws: EdgeDraw[] = [];
  /** Поднимает узел внутри его собственного слоя (шарик — в слое шариков). */
  const raiseNode = (node: GNode): void => {
    node.g?.parentNode?.appendChild(node.g);
  };
  /**
   * Якорь ребра со стороны центра: шарик развёрнутой группы — линии
   * расходятся ОТ ШАРИКА (решение заказчика 11.12.2026, круг 3); у одиночной
   * и структурной связи — центральная мысль.
   */
  const edgeAnchor = (edge: GEdge): GNode => edge.ball ?? centerNode;
  /**
   * Форма шарика для геометрии ребра: кружок фиксированного диаметра, а не
   * габарит с подписью под ним (иначе линия обрезалась бы по невидимому
   * прямоугольнику подписи).
   */
  const ballAnchorShape = (ball: GNode): MiniGraphLayoutNodeLike => ({
    id: ball.id,
    x: ball.x,
    y: ball.y,
    width: ball.diameter,
    height: ball.diameter,
  });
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
    // Ключ группы — адрес линии для стендовых проб (линии свойства/шарика).
    line.setAttribute('data-group-key', edge.groupKey);
    // Цвет — кастомным свойством, а не inline `stroke`: иначе inline-стиль
    // перебил бы CSS подсветки `.mini-graph-edge.hovered` (акцент при наведении).
    if (visual.color !== null) line.style.setProperty('--edge-color', visual.color);
    line.style.setProperty('--edge-width', `${visual.width}px`);
    line.style.setProperty('--edge-hover-width', `${Math.max(2, visual.width + 1)}px`);
    if (visual.dash !== 'none') line.style.strokeDasharray = visual.dash;
    edgesG.append(line);
    // Стрелка направления: источник → цель (фактическое направление связи).
    const arrow = edgeArrow(
      trashed ? 'mini-graph-edge-arrow trashed' : 'mini-graph-edge-arrow',
    );
    if (visual.color !== null) arrow.style.setProperty('--edge-color', visual.color);
    edgesG.append(arrow);
    // Постоянная подпись на середине ребра (приёмка 0.8.1): имя СТОРОНЫ
    // свойства-связи с точки зрения центральной мысли. У ветвей шарика и
    // структурных связей подписи нет (T3, R1).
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
    // слово «связь». Направление — фактическое; у помеченного ребра добавлено
    // «(в корзине)». Для линии шарика участники — центральная мысль и мысль,
    // а не подпись шарика.
    const title = svgEl('title');
    title.textContent = edge.tooltip;
    hit.append(title);
    edgesG.append(hit);
    // Метка корзины помеченного ребра: кликом открывается диалог связи
    // («Вернуть из корзины» / «Удалить совсем») — та же симметрия с мыслью,
    // что и на карте (ошибка 355319d4).
    let badgeEl: SVGForeignObjectElement | null = null;
    if (trashed) {
      const linkId = edge.link.id;
      badgeEl = svgEl('foreignObject');
      badgeEl.setAttribute('class', 'mini-graph-edge-trash');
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
      badgeEl.append(btn);
      edgesG.append(badgeEl);
    }

    // Подсвеченный якорь запоминаем на время наведения: при ручном сдвиге
    // шарика им может быть шарик, иначе центр.
    let hoverAnchor: GNode | null = null;
    hit.addEventListener('mouseenter', () => {
      line.classList.add('hovered');
      arrow.classList.add('hovered');
      // Круг 4: наведение на прямую линию подсвечивает и её подпись — имя
      // свойства читается как часть линии, а не как случайная метка.
      if (label !== null) label.classList.add('hovered');
      hoverAnchor = edgeAnchor(edge);
      hoverAnchor.g?.classList.add('edge-hi');
      edge.member.g?.classList.add('edge-hi');
      edgesG.append(line, arrow);
      if (label !== null) edgesG.append(label);
      // g проставлены при отрисовке узлов ниже; к моменту события они есть.
      raiseNode(hoverAnchor);
      raiseNode(edge.member);
    });
    hit.addEventListener('mouseleave', () => {
      line.classList.remove('hovered');
      arrow.classList.remove('hovered');
      if (label !== null) label.classList.remove('hovered');
      hoverAnchor?.g?.classList.remove('edge-hi');
      edge.member.g?.classList.remove('edge-hi');
      hoverAnchor = null;
    });
    edgeDraws.push({ edge, visual, line, arrow, label, hit, badge: badgeEl });
  }

  // --- Рёбра «центр ↔ свёрнутый шарик» ---------------------------------------
  // Свёрнутый шарик — не тупик: свойство связано с центром, и направление
  // ребра показывает сторона свойства (`out` — центр → шарик, `in` — шарик →
  // центр). Толщина от числа связей не зависит (решение 10.12.2026).
  interface BallEdgeDraw {
    ball: GNode;
    fromCenter: boolean;
    line: SVGLineElement;
    arrow: SVGPolygonElement;
    hit: SVGLineElement;
  }
  const ballEdgeDraws: BallEdgeDraw[] = [];
  for (const spec of layout.ballEdges) {
    const ball = ballByKey.get(spec.groupKey);
    const base = ballBases.get(spec.groupKey);
    if (ball === undefined || base === undefined) continue;
    const line = svgEl('line');
    line.setAttribute('class', 'mini-graph-ball-edge');
    // Ключ группы на ребре — адрес для проб и подсветки формы шарика.
    line.setAttribute('data-ball-key', spec.groupKey);
    const arrow = edgeArrow('mini-graph-ball-edge-arrow');
    arrow.setAttribute('data-ball-key', spec.groupKey);
    const hit = svgEl('line');
    hit.setAttribute('class', 'mini-graph-ball-edge-hit');
    hit.setAttribute('data-ball-key', spec.groupKey);
    const title = svgEl('title');
    title.textContent = ballTooltip(base.group);
    hit.append(title);
    hit.addEventListener('mouseenter', () => {
      line.classList.add('hovered');
      arrow.classList.add('hovered');
      ball.g?.classList.add('edge-hi');
      edgesG.append(line, arrow);
      raiseNode(ball);
    });
    hit.addEventListener('mouseleave', () => {
      line.classList.remove('hovered');
      arrow.classList.remove('hovered');
      ball.g?.classList.remove('edge-hi');
    });
    edgesG.append(line, arrow, hit);
    ballEdgeDraws.push({
      ball,
      fromCenter: spec.fromCenter,
      line,
      arrow,
      hit,
    });
  }

  // --- Пилюли-облачка: центр и все экземпляры мыслей ------------------------
  for (const node of nodes) {
    const ref = node.ref;
    if (ref === null) continue;
    const g = svgEl('g');
    g.setAttribute('class', node.center ? 'mini-node mini-node-center' : 'mini-node');
    // id мысли на группе узла — для снятия снимка вида при пересборке панели
    // (`readMiniGraphView`) и адресных DOM-проб.
    g.setAttribute('data-thought-id', node.id);
    // Составной ключ позиции: одна мысль может иметь несколько экземпляров.
    g.setAttribute('data-position-key', node.positionKey);

    // Пилюля — HTML-облачко общей фабрики (профиль `graph`), положенное в SVG
    // через <foreignObject>: значок, цвета, начертание, бледность, метка
    // корзины и обрезка названия раскладкой с подсказкой — как во всех
    // списках клиента. Класс `mini-node-cloud` переносит на контейнер рамки
    // hover/focus/центра/edge-hi из styles.css (SVG stroke).
    const cloud = createThoughtCloud(ref, {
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
        const thought = await etn.thoughts.get(networkId, node.id);
        markThoughtCommentPreview(cloud, thought.id, thought.title);
      } catch {
        // нет превью — игнор
      }
    });

    const fo = svgEl('foreignObject');
    fo.setAttribute('width', String(node.width));
    fo.setAttribute('height', String(node.height));
    // Пилюля центрирована на узле: без x/y контейнер рисовался бы от точки
    // узла вправо-вниз, а облачко отклеивалось бы.
    fo.setAttribute('x', String(-node.width / 2));
    fo.setAttribute('y', String(-node.height / 2));
    fo.append(cloud);
    g.append(fo);

    node.g = g;
    nodesG.append(g);
  }

  // --- Шарики: тумблер свойства + бейдж скрытых мыслей + корзина -------------
  /**
   * Координаты указателя в КЛИЕНТСКИХ пикселях — та же метрика, что у
   * `drag.clickDistance` d3: порог подавления клика не зависит от зума
   * (вердикт 92026ff5: мировой сдвиг при k≠1 расходился с d3).
   */
  const pointerClientPoint = (
    source: MouseEvent | TouchEvent | null,
  ): { x: number; y: number } | null => {
    if (source === null) return null;
    if ('clientX' in source) return { x: source.clientX, y: source.clientY };
    const touch = source.touches[0] ?? source.changedTouches[0];
    return touch === undefined ? null : { x: touch.clientX, y: touch.clientY };
  };
  /** Состояние перетаскивания шарика: порог подавления клика — 3 px (R2). */
  const ballDrags = new Map<
    string,
    {
      moved: boolean;
      startX: number;
      startY: number;
      startClientX: number | null;
      startClientY: number | null;
    }
  >();
  for (const ball of ballNodes) {
    const base = ballBases.get(ball.groupKey ?? '');
    if (base === undefined) continue;
    const g = svgEl('g');
    g.setAttribute(
      'class',
      ball.collapsed ? 'mini-ball mini-ball--collapsed' : 'mini-ball',
    );
    g.setAttribute('data-ball-key', ball.positionKey);
    g.setAttribute('data-position-key', ball.positionKey);
    const fo = svgEl('foreignObject');
    fo.setAttribute('width', String(ball.diameter));
    fo.setAttribute('height', String(ball.diameter));
    fo.setAttribute('x', String(-ball.diameter / 2));
    fo.setAttribute('y', String(-ball.diameter / 2));
    fo.append(base.button);
    g.append(fo);

    // Имя свойства — подписью снаружи под кружком (решение 10.12.2026):
    // внутри только число живых связей при свёртке, эллипс-пилюля ушёл.
    // Габарит подписи учтён раскладкой, поэтому имя не ложится на соседей.
    const labelFo = svgEl('foreignObject');
    labelFo.setAttribute('class', 'mini-graph-ball-label-box');
    labelFo.setAttribute('width', String(ball.labelWidth));
    labelFo.setAttribute('height', String(MINI_GRAPH_BALL_LABEL_HEIGHT));
    labelFo.setAttribute('x', String(-ball.labelWidth / 2));
    labelFo.setAttribute('y', String(ball.diameter / 2 + MINI_GRAPH_BALL_LABEL_GAP));
    const label = span(base.group.label, 'mini-graph-ball-label');
    label.setAttribute('title', ballTooltip(base.group));
    label.addEventListener('click', (event) => {
      event.stopPropagation();
      base.button.click();
    });
    labelFo.append(label);
    g.append(labelFo);

    // Помеченные на удаление рёбра свёрнутого шарика скрыты; путь
    // восстановления — общий диалог корзины, а число названо в подсказке.
    if (ball.collapsed && base.group.trashedLinks > 0) {
      const trashFo = svgEl('foreignObject');
      trashFo.setAttribute('class', 'mini-graph-ball-trash');
      trashFo.setAttribute('width', String(TRASH_BADGE_SIZE));
      trashFo.setAttribute('height', String(TRASH_BADGE_SIZE));
      trashFo.setAttribute(
        'x',
        String(ball.diameter / 2 - TRASH_BADGE_SIZE / 2),
      );
      trashFo.setAttribute(
        'y',
        String(-ball.diameter / 2 - TRASH_BADGE_SIZE / 2),
      );
      const btn = el('button', 'link-trash-badge');
      btn.type = 'button';
      btn.append(svgIcon('trash', 12));
      setTooltip(btn, t('miniGraph.ballTrashBadge', base.group.trashedLinks));
      btn.addEventListener('mousedown', (event) => event.stopPropagation());
      btn.addEventListener('click', (event) => {
        event.stopPropagation();
        void openTrashDialogForNetwork();
      });
      trashFo.append(btn);
      g.append(trashFo);
    }

    // Клик, который браузер отправит после реального перетаскивания, не
    // переключает свёрнутость: перехватываем его на фазе всплытия-вниз до
    // кнопки-тумблера (порог 3 px).
    g.addEventListener(
      'click',
      (event) => {
        const state = ballDrags.get(ball.positionKey);
        if (state?.moved !== true) return;
        state.moved = false;
        event.stopPropagation();
        event.preventDefault();
      },
      true,
    );

    ball.g = g;
    ballsG.append(g);
  }

  // --- Геометрия рёбер (чистая раскладка) -----------------------------------
  /**
   * Геометрия одного ребра. Якорь — центральная мысль у одиночной и
   * структурной связи, шарик у развёрнутой группы: линии расходятся от шарика
   * и тянутся за ним при перетаскивании (круг 3, 11.12.2026). Вынесена из
   * `paintEdge`, чтобы пакетный предпросмотр перетаскивания шарика считал те
   * же точки.
   */
  const edgeGeometryFor = (edge: GEdge) => {
    const anchor = edgeAnchor(edge);
    // Шарик обрезается по кружку, а не по габариту с подписью.
    const anchorShape = edge.ball !== null ? ballAnchorShape(edge.ball) : anchor;
    const source = edge.fromCenter ? anchorShape : edge.member;
    const target = edge.fromCenter ? edge.member : anchorShape;
    // Обрезка по эллипсу пилюли/шарика, полоса встречных рёбер, стрелка у
    // фактической цели, подпись над серединой — та же чистая раскладка.
    return buildMiniGraphEdgeGeometry(source, target, {
      laneOffset: edge.laneOffset,
      hasLabel: edge.label !== '',
      labelOffset: MINI_GRAPH_LAYOUT_DEFAULTS.labelOffset,
    });
  };
  const paintEdge = (draw: EdgeDraw): void => {
    const { edge, line, arrow, label, hit, badge: badgeEl } = draw;
    const geometry = edgeGeometryFor(edge);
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
    if (badgeEl !== null) {
      const bx = a.x + (b.x - a.x) * TRASH_BADGE_T;
      const by = a.y + (b.y - a.y) * TRASH_BADGE_T;
      badgeEl.setAttribute('x', String(bx - TRASH_BADGE_SIZE / 2));
      badgeEl.setAttribute('y', String(by - TRASH_BADGE_SIZE / 2));
    }
  };

  /**
   * Геометрия ребра шарика: считается от текущих позиций (шарик можно
   * перетащить), кружок обрезается по диаметру, а не по габариту подписи;
   * направление и стрелка — из `fromCenter` (сторона свойства).
   */
  const ballEdgeGeometryFor = (draw: BallEdgeDraw) => {
    const ballShape = {
      id: draw.ball.id,
      x: draw.ball.x,
      y: draw.ball.y,
      width: draw.ball.diameter,
      height: draw.ball.diameter,
    };
    return buildMiniGraphEdgeGeometry(
      draw.fromCenter ? centerNode : ballShape,
      draw.fromCenter ? ballShape : centerNode,
      { hasLabel: false, labelOffset: MINI_GRAPH_LAYOUT_DEFAULTS.labelOffset },
    );
  };
  const paintBallEdge = (draw: BallEdgeDraw): void => {
    const geometry = ballEdgeGeometryFor(draw);
    const { source: a, target: b } = geometry;
    draw.line.setAttribute('x1', String(a.x));
    draw.line.setAttribute('y1', String(a.y));
    draw.line.setAttribute('x2', String(b.x));
    draw.line.setAttribute('y2', String(b.y));
    draw.hit.setAttribute('x1', String(a.x));
    draw.hit.setAttribute('y1', String(a.y));
    draw.hit.setAttribute('x2', String(b.x));
    draw.hit.setAttribute('y2', String(b.y));
    draw.arrow.setAttribute(
      'points',
      geometry.arrow.map((point) => `${point.x},${point.y}`).join(' '),
    );
  };

  const allNodes = [...nodes, ...ballNodes];
  const paintAll = (): void => {
    for (const node of allNodes) {
      node.g?.setAttribute('transform', `translate(${node.x},${node.y})`);
      if (node.g !== undefined) {
        // В снимок вида попадают только ручные позиции: позиции веера
        // детерминированы и не должны превращаться в «ручные» после
        // пересборки (иначе веер дрейфует при каждом toggle, T3).
        if (node.manual) node.g.dataset.manual = 'true';
        else delete node.g.dataset.manual;
      }
    }
    for (const draw of edgeDraws) paintEdge(draw);
    for (const draw of ballEdgeDraws) paintBallEdge(draw);
  };
  paintAll();

  // --- Зум (колесо) и пан (ЛЕВАЯ кнопка) единым трансформом world ----------
  // Левая кнопка по пустому месту — панорама; на узле/шарике d3-drag
  // перехватывает mousedown и гасит распространение, поэтому элемент тащится,
  // а не панорамирует холст. Правая кнопка холст не двигает.
  // Нижняя граница зума — из раскладки (`min(0.3, fitScale)`), а не константа:
  // иначе граф на 500+ пилюль нельзя было бы увидеть целиком (S2).
  const zoomBehavior = zoom<SVGSVGElement, unknown>()
    .scaleExtent([layout.minScale, MAX_ZOOM_SCALE])
    .filter((event) => event.type === 'wheel' || (event.type === 'mousedown' && event.button === 0))
    .on('zoom', (event: D3ZoomEvent<SVGSVGElement, unknown>) => {
      applyWorldTransform(event.transform.toString());
      // Предпросмотр drag живёт в экранных координатах — при зуме пересчитать.
      if (ballDragPreview !== null) drawBallDragPreview();
    });
  svg.addEventListener('contextmenu', (event) => event.preventDefault());
  select(svg).call(zoomBehavior).on('dblclick.zoom', null);

  // --- Контейнер ---------------------------------------------------------------
  const viewport = div('mini-graph-viewport');
  if (opts.fillHeight === true) {
    viewport.classList.add('mini-graph-viewport--fill');
    // Инлайн-страховка от устаревшего CSS-кеша Vite (см. .mini-graph выше).
    viewport.style.flex = '1 1 auto';
    viewport.style.minHeight = '0';
    viewport.style.height = 'auto';
  }
  // Слои предпросмотра уже созданы; основной SVG — нижний (линии), над ним
  // предпросмотр рёбер шарика, верхний — шарики и мысли на время drag.
  viewport.append(svg, nodesOverlay, ballOverlay);

  // Текущий fit-вид (стартовый S2) и вид сброса к 100% (Ctrl+Alt+0); оба
  // считаются после замера контейнера, когда известны его размеры.
  let fitTransform: ZoomTransform = zoomIdentity;
  let resetTransform: ZoomTransform = zoomIdentity;
  let fitted = opts.view !== undefined;
  /** Сохранённый вид применяется после вставки в DOM: у отсоединённого SVG
   *  d3-zoom не может прочитать extent (`SVGLength.value` бросает на
   *  относительной длине) — пересборка панели падала (T3, живой стенд). */
  let pendingView = opts.view;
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

  /** Fit-вид для измеренной раскладки: bbox в центр, масштаб с отступами. */
  const fitTransformFor = (
    measured: Pick<MiniGraphLayoutResult, 'fitScale' | 'bbox'>,
    width: number,
    height: number,
  ): ZoomTransform =>
    zoomIdentity
      .translate(width / 2, height / 2)
      .scale(measured.fitScale)
      .translate(-measured.bbox.centerX, -measured.bbox.centerY);

  // --- «Вернуть расположение»: ручные позиции → веер + fit (R6) -------------
  const resetLayout = (): void => {
    manualPositions = {};
    layoutInput.manualPositions = manualPositions;
    for (const node of allNodes) {
      node.manual = false;
      if (node.g !== undefined) delete node.g.dataset.manual;
    }
    const width = viewport.clientWidth;
    const height = viewport.clientHeight;
    const measured = computeMiniGraphLayout({
      ...layoutInput,
      ...(width > 0 && height > 0 ? { viewport: { width, height } } : {}),
    });
    centerNode.x = measured.center.x;
    centerNode.y = measured.center.y;
    const nodeByPosition = new Map(allNodes.map((node) => [node.positionKey, node]));
    for (const measuredNode of measured.nodes) {
      const node = nodeByPosition.get(measuredNode.id);
      if (node === undefined) continue;
      node.x = measuredNode.x;
      node.y = measuredNode.y;
    }
    for (const ball of measured.balls) {
      const node = nodeByPosition.get(miniGraphBallNodeId(ball.groupKey));
      if (node === undefined) continue;
      node.x = ball.x;
      node.y = ball.y;
    }
    paintAll();
    if (width > 0 && height > 0) {
      fitTransform = fitTransformFor(measured, width, height);
      applyScaleExtent(measured.minScale);
      fitted = true;
      select(svg).call(zoomBehavior.transform, fitTransform);
    }
  };

  // --- Стартовый вид: fit по границам веера (S2) -----------------------------
  // Контейнер получает размер только после вставки root в DOM, поэтому fit
  // считается по первому измерению; до него действует сохранённый вид или
  // единичный масштаб. Нижняя граница зума — из раскладки.
  const applyMeasuredView = (): void => {
    const width = viewport.clientWidth;
    const height = viewport.clientHeight;
    if (width <= 0 || height <= 0) return;
    const measured = computeMiniGraphLayout({
      ...layoutInput,
      viewport: { width, height },
    });
    fitTransform = fitTransformFor(measured, width, height);
    // Сброс зума клавиатурой — к 100% с центром мысли в центре вида
    // (прежняя семантика viewBox), раскладка не пересобирается.
    resetTransform = zoomIdentity.translate(width / 2, height / 2);
    // Пересборка панели возвращает прежний зум и панораму (круг 3); применяем
    // его только теперь, когда SVG уже в документе и extent читается.
    if (pendingView !== undefined) {
      const saved = pendingView;
      pendingView = undefined;
      fitted = true;
      select(svg).call(
        zoomBehavior.transform,
        zoomIdentity.translate(saved.zoom.x, saved.zoom.y).scale(saved.zoom.k),
      );
    }
    applyScaleExtent(measured.minScale);
    if (!fitted) {
      fitted = true;
      select(svg).call(zoomBehavior.transform, fitTransform);
    }
  };

  // --- Локальный зум и восстановление раскладки с клавиатуры -----------------
  // Канвас — точка остановки Tab: пока фокус в нём, действует область
  // `editor-graph`; её сочетания Ctrl+Alt+=/Ctrl+Alt+-/Ctrl+Alt+0 затеняют
  // глобальный зум холста, а уход каретки возвращает жест холсту.
  svg.setAttribute('tabindex', '0');
  svg.setAttribute('role', 'application');
  svg.setAttribute('aria-label', t('graphTab.zoomCanvasLabel'));
  bindGraphZoomKeys(svg, zoomBehavior, () => resetTransform, resetLayout);

  // --- Drag узлов и шариков ---------------------------------------------------
  // Позиции веера детерминированы; перетаскивание — ручное смещение поверх
  // веера. Перерисовываются только рёбра перемещаемого элемента (соседи
  // стоят). У шарика двигается только шарик: мысли остаются на местах, а
  // линии от шарика к ним тянутся.
  const drawsByNode = new Map<GNode, EdgeDraw[]>();
  for (const draw of edgeDraws) {
    // Линия зависит от мысли, центра и своего шарика: сдвиг любого из них
    // перерисовывает только эти рёбра (R5).
    const affected = new Set<GNode>([draw.edge.member, centerNode]);
    if (draw.edge.ball !== null) affected.add(draw.edge.ball);
    for (const node of affected) {
      const list = drawsByNode.get(node);
      if (list === undefined) drawsByNode.set(node, [draw]);
      else list.push(draw);
    }
  }
  const paintNodeEdges = (node: GNode): void => {
    for (const draw of drawsByNode.get(node) ?? []) paintEdge(draw);
    // Ребро «центр ↔ шарик» зависит от обоих концов: сдвиг центра или шарика
    // перерисовывает его, соседние мысли стоят.
    for (const draw of ballEdgeDraws) {
      if (draw.ball === node || node === centerNode) paintBallEdge(draw);
    }
  };

  /**
   * Пакетный предпросмотр перетаскивания шарика (R5): у развёрнутого шарика
   * 500 рёбер, и поштучная перерисовка SVG-линий, стрелок и прозрачных
   * hit-зон давала ~22 fps на стенде 500+200. На время drag они скрываются,
   * рёбра сводятся в один `<path>` на вариант оформления в отдельном SVG над
   * основным; шарики и мысли поднимаются в слой выше предпросмотра, чтобы
   * линии оставались под узлами. По окончании drag поштучные элементы
   * возвращаются и перерисовываются штатно — hover/корзина/подписи не меняются.
   */
  const DRAG_HIDE_CLASS = 'mini-graph-edge--drag-preview';
  /**
   * Порог, с которого обновление батча прореживается до каждого второго
   * кадра: сам шарик и его слой двигаются каждый кадр, а перерисовка сотен
   * рёбер в software-композитинге стенда стоит дороже кадра. На финале drag
   * поштучные рёбра перерисовываются точно, поэтому отставание не накапливается.
   */
  const PREVIEW_THROTTLE_EDGES = 120;
  interface PreviewEdgeStyle {
    stroke: string;
    dash: string;
    width: string;
  }
  interface PreviewEdgePaths {
    lines: SVGPathElement;
    arrows: SVGPathElement;
  }
  interface BallDragPreview {
    ball: GNode;
    draws: EdgeDraw[];
    styles: Map<string, PreviewEdgeStyle>;
    paths: Map<string, PreviewEdgePaths>;
    /** Номер кадра drag — прореживание обновления батча (R5). */
    tick: number;
  }
  let ballDragPreview: BallDragPreview | null = null;
  const previewStyleKey = (draw: EdgeDraw): string =>
    `${draw.visual.color ?? ''}\u0000${draw.visual.dash}\u0000${draw.visual.width}`;
  const previewStyleFor = (
    draw: EdgeDraw,
    cache: Map<string, PreviewEdgeStyle>,
  ): PreviewEdgeStyle => {
    const key = previewStyleKey(draw);
    let style = cache.get(key);
    if (style === undefined) {
      // Оформление берём с уже оформленной SVG-линии: так разрешаются и
      // кастомное свойство связи, и нейтральный цвет темы из CSS.
      const computed = getComputedStyle(draw.line);
      const dash =
        computed.strokeDasharray === 'none' || computed.strokeDasharray === ''
          ? ''
          : computed.strokeDasharray
              .trim()
              .split(/[ ,]+/)
              .map((value) => Number.parseFloat(value))
              .filter((value) => Number.isFinite(value))
              .join(' ');
      style = {
        stroke:
          computed.stroke === 'none' || computed.stroke === ''
            ? '#888'
            : computed.stroke,
        dash,
        width: computed.strokeWidth === '' ? '1.2' : computed.strokeWidth,
      };
      cache.set(key, style);
    }
    return style;
  };
  const drawBallDragPreview = (): void => {
    if (ballDragPreview === null) return;
    const transform = zoomTransform(svg);
    const k = transform.k;
    // Экранные координаты, а не мировые: у графа на 700+ узлов мировой bbox
    // достигает десятков тысяч единиц, и Chrome тратит десятки миллисекунд
    // на растеризацию такого пути даже при малом масштабе. Экранный bbox —
    // размер контейнера, поэтому предпросмотр стабильно дешёвый (R5).
    const toScreen = (point: { x: number; y: number }): { x: number; y: number } => ({
      x: point.x * k + transform.x,
      y: point.y * k + transform.y,
    });
    const lineData = new Map<string, string>();
    const arrowData = new Map<string, string>();
    for (const draw of ballDragPreview.draws) {
      const key = previewStyleKey(draw);
      const geometry = edgeGeometryFor(draw.edge);
      const a = toScreen(geometry.source);
      const b = toScreen(geometry.target);
      const p1 = toScreen(geometry.arrow[0]);
      const p2 = toScreen(geometry.arrow[1]);
      const p3 = toScreen(geometry.arrow[2]);
      lineData.set(key, `${lineData.get(key) ?? ''}M${a.x} ${a.y}L${b.x} ${b.y}`);
      arrowData.set(
        key,
        `${arrowData.get(key) ?? ''}M${p1.x} ${p1.y}L${p2.x} ${p2.y}L${p3.x} ${p3.y}Z`,
      );
    }
    for (const [key, paths] of ballDragPreview.paths) {
      const style = ballDragPreview.styles.get(key);
      if (style === undefined) continue;
      // Толщина и пунктир заданы в мировых единицах — на экране умножаем на k.
      paths.lines.setAttribute('d', lineData.get(key) ?? '');
      paths.lines.setAttribute('stroke-width', String(Number.parseFloat(style.width) * k));
      paths.lines.setAttribute(
        'stroke-dasharray',
        style.dash
          .split(' ')
          .filter((value) => value !== '')
          .map((value) => String(Number.parseFloat(value) * k))
          .join(' '),
      );
      paths.arrows.setAttribute('d', arrowData.get(key) ?? '');
    }
  };
  const endBallDragPreview = (): void => {
    if (ballDragPreview === null) return;
    const { ball, draws, paths } = ballDragPreview;
    ballDragPreview = null;
    const active = document.activeElement;
    // Шарик возвращается в свой слой, затем штатный порядок слоёв:
    // линии → шарики → мысли.
    if (ball.g !== undefined) ballsG.append(ball.g);
    ballOverlay.style.display = 'none';
    world.append(ballsG, nodesG);
    // Батч предпросмотра — временные элементы: снимаем ровно свои.
    for (const previewPaths of paths.values()) {
      previewPaths.lines.remove();
      previewPaths.arrows.remove();
    }
    nodesOverlay.style.display = 'none';
    for (const draw of draws) {
      draw.line.classList.remove(DRAG_HIDE_CLASS);
      draw.arrow.classList.remove(DRAG_HIDE_CLASS);
      draw.hit.classList.remove(DRAG_HIDE_CLASS);
      paintEdge(draw);
    }
    // Перенос групп в другой SVG снимает фокус с кнопки/облачка — возвращаем.
    if (
      active instanceof HTMLElement &&
      active.isConnected &&
      document.activeElement !== active
    ) {
      active.focus({ preventScroll: true });
    }
  };
  const beginBallDragPreview = (ball: GNode): void => {
    const draws = (drawsByNode.get(ball) ?? []).filter(
      (draw) => !isTrashedEdge(draw.edge.link),
    );
    // Одно ребро дешевле нарисовать поштучно; пакетный путь — для сотен рёбер.
    if (draws.length < 2) return;
    const styles = new Map<string, PreviewEdgeStyle>();
    // Стили снимаем до скрытия линий: getComputedStyle скрытого элемента
    // тоже работает, но так порядок не зависит от CSS-движка.
    for (const draw of draws) previewStyleFor(draw, styles);
    const active = document.activeElement;
    for (const draw of draws) {
      draw.line.classList.add(DRAG_HIDE_CLASS);
      draw.arrow.classList.add(DRAG_HIDE_CLASS);
      // Невидимая hit-линия (stroke-width: 14, pointer-events: stroke) тоже
      // стоит браузеру tessellation на каждый кадр: на время drag её не
      // рисуем — указатель всё равно захвачен d3-drag, наведение не нужно.
      draw.hit.classList.add(DRAG_HIDE_CLASS);
    }
    const transform = world.getAttribute('transform');
    if (transform !== null) {
      overlayWorld.setAttribute('transform', transform);
      ballOverlayWorld.setAttribute('transform', transform);
    }
    // Шарики и мысли — в верхний слой: предпросмотр рисуется под ними;
    // перетаскиваемый шарик — ещё выше, чтобы его transform не перерисовывал
    // сотни облачков в слое соседей (R5).
    overlayWorld.append(ballsG, nodesG);
    if (ball.g !== undefined) ballOverlayWorld.append(ball.g);
    ballOverlay.style.display = '';
    nodesOverlay.style.display = '';
    const paths = new Map<string, PreviewEdgePaths>();
    for (const [key, style] of styles) {
      const lines = svgEl('path');
      lines.setAttribute('fill', 'none');
      lines.setAttribute('stroke', style.stroke);
      const arrows = svgEl('path');
      arrows.setAttribute('fill', style.stroke);
      arrows.setAttribute('stroke', 'none');
      previewG.append(lines, arrows);
      paths.set(key, { lines, arrows });
    }
    ballDragPreview = { ball, draws, styles, paths, tick: 0 };
    drawBallDragPreview();
    // Перенос групп снимает фокус с кнопки/облачка — возвращаем его.
    if (
      active instanceof HTMLElement &&
      active.isConnected &&
      document.activeElement !== active
    ) {
      active.focus({ preventScroll: true });
    }
  };
  /**
   * Перерисовка рёбер шарика на кадре drag: пакетный слой, а помеченные на
   * удаление рёбра (их единицы, у них кликабельная метка) остаются поштучными.
   * Для сотен рёбер батч обновляется через кадр: шарик двигается каждый кадр,
   * геометрия догоняет на следующем без накопления ошибки (R5).
   */
  const paintBallWhileDragging = (ball: GNode): void => {
    if (ballDragPreview === null) beginBallDragPreview(ball);
    if (ballDragPreview === null) {
      paintNodeEdges(ball);
      return;
    }
    ballDragPreview.tick += 1;
    const throttled = ballDragPreview.draws.length >= PREVIEW_THROTTLE_EDGES;
    if (!throttled || ballDragPreview.tick % 2 === 1) drawBallDragPreview();
    for (const draw of drawsByNode.get(ball) ?? []) {
      if (isTrashedEdge(draw.edge.link)) paintEdge(draw);
    }
  };
  for (const node of nodes) {
    const g = node.g;
    if (g === undefined) continue;
    const cloud = g.querySelector<HTMLElement>('.mini-node-cloud');
    select(g)
      .datum(node)
      .call(
        drag<SVGGElement, GNode>()
          .on('drag', (event) => {
            // d3-drag стартует уже на mousedown — помечаем «было
            // перетаскивание» только при реальном движении, иначе любой
            // клик с микросдвигом подавлялся бы как drag (приёмка 0.8.1).
            if (cloud !== null) draggedByDrag.add(cloud);
            node.manual = true;
            if (g !== undefined) g.dataset.manual = 'true';
            node.x = event.x;
            node.y = event.y;
            g.setAttribute('transform', `translate(${node.x},${node.y})`);
            paintNodeEdges(node);
          }),
      );
  }
  for (const ball of ballNodes) {
    const g = ball.g;
    if (g === undefined) continue;
    select(g)
      .datum(ball)
      .call(
        drag<SVGGElement, GNode>()
          // Порог d3-drag — в клиентских пикселях: иначе (по умолчанию 0)
          // d3 ставит capture-подавитель клика уже при любом сдвиге и
          // «перебивает» собственный порог 3 px (вердикт 92026ff5).
          .clickDistance(CLICK_SUPPRESS_PX)
          .on('start', (event) => {
            const client = pointerClientPoint(
              event.sourceEvent as MouseEvent | TouchEvent | null,
            );
            ballDrags.set(ball.positionKey, {
              moved: false,
              startX: event.x,
              startY: event.y,
              startClientX: client?.x ?? null,
              startClientY: client?.y ?? null,
            });
          })
          .on('drag', (event) => {
            const state = ballDrags.get(ball.positionKey);
            if (state !== undefined) {
              // Сравниваем клиентские пиксели, как d3; мировой сдвиг — только
              // запасной путь, если источник события не дал координат.
              const client = pointerClientPoint(
                event.sourceEvent as MouseEvent | TouchEvent | null,
              );
              const dx =
                client !== null && state.startClientX !== null
                  ? client.x - state.startClientX
                  : event.x - state.startX;
              const dy =
                client !== null && state.startClientY !== null
                  ? client.y - state.startClientY
                  : event.y - state.startY;
              if (Math.hypot(dx, dy) > CLICK_SUPPRESS_PX) {
                state.moved = true;
              }
            }
            ball.manual = true;
            g.dataset.manual = 'true';
            ball.x = event.x;
            ball.y = event.y;
            g.setAttribute('transform', `translate(${ball.x},${ball.y})`);
            paintBallWhileDragging(ball);
          })
          .on('end', () => {
            // Возвращаем поштучные линии/стрелки и их геометрию после drag.
            endBallDragPreview();
            // Клик браузер отправляет сразу после mouseup — снимаем флаг
            // после него, но не оставляем «протухший» запрет на следующий клик.
            setTimeout(() => {
              const state = ballDrags.get(ball.positionKey);
              if (state !== undefined) state.moved = false;
            }, 0);
          }),
      );
  }

  // --- Шапка: показатели и «Вернуть расположение» ---------------------------
  // Показатели считает модель от фактических рёбер; «Соседей» — уникальные
  // мысли-соседи, «Скрыто мыслей» — уникальные мысли, скрытые свёрнутыми
  // шариками (ноль не показывается). Кнопка — эталонный фасад `lib/ui`.
  const header = div('mini-graph-header');
  for (const entry of graphStatEntries(model.stats)) {
    const stat = span(entry.text, 'mini-graph-header-stat');
    setTooltip(stat, entry.tooltip);
    header.append(stat);
  }
  header.append(
    uiButton({
      label: t('miniGraph.resetLayout'),
      role: 'ghost',
      size: 's',
      title: t('miniGraph.resetLayoutTooltip'),
      class: 'mini-graph-reset',
      onClick: () => resetLayout(),
    }),
  );

  root.append(header, viewport);
  // Подвал с подсказкой.
  const hint = div('mini-graph-hint muted');
  hint.textContent = t('miniGraph.kolesoZumLevayaKnopkaPustomuMestu');
  root.append(hint);

  applyMeasuredView();
  if (typeof ResizeObserver === 'function') {
    const resizeObserver = new ResizeObserver(() => applyMeasuredView());
    resizeObserver.observe(viewport);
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

/** Общий диалог корзины сети — путь восстановления скрытых рёбер шарика. */
async function openTrashDialogForNetwork(): Promise<void> {
  const networkId = store.state.networkId;
  if (networkId === null) return;
  const { openTrashDialog } = await import('../trash.js');
  await openTrashDialog(networkId);
}

/**
 * Клик по метке корзины помеченного ребра: диалог одной связи (восстановление
 * или окончательное удаление).
 */
async function openTrashedLinkDialog(linkId: string): Promise<void> {
  const networkId = store.state.networkId;
  if (networkId === null) return;
  const { openLinkDeleteDialog } = await import('../trash.js');
  await openLinkDeleteDialog(networkId, linkId);
}

/** Множитель зума на одно нажатие клавиши. */
const KEY_ZOOM_STEP = 1.2;

/**
 * Клавиатурный зум канваса мини-графа (требование 8866647b, задача 8572ef40) и
 * команда восстановления расположения (T3, `editorGraph.resetLayout`):
 * контекст `editor-graph` живёт, пока фокус внутри свг. Значение объявляется в
 * строке сообщений; сам масштаб переживает пересборку панели снимком вида
 * (`readMiniGraphView`).
 */
function bindGraphZoomKeys(
  svg: SVGSVGElement,
  zoomBehavior: ZoomBehavior<SVGSVGElement, unknown>,
  resetTransform: () => ZoomTransform,
  resetLayout: () => void,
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
    {
      actionId: 'editorGraph.resetLayout',
      run: () => {
        if (svg.isConnected !== true) return false;
        resetLayout();
        return true;
      },
    },
  ]);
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
  const ref = node.ref;
  if (ref === null) return;
  // Пилюля не в зоне холста — родителя «налево (родственник)» и сверку сети
  // держит фасад меню вне холста (ошибки 2baa78fb/89964a9b).
  await showOutOfCanvasThoughtMenu(
    { anchor },
    {
      id: node.id,
      title: node.title,
      dir: 'siblings',
      trashed: ref.marked_for_deletion === true,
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
 * (ошибка 42a7c0a1, круг 3). Ключ позиции — `data-position-key`: составной у
 * экземпляра мысли, `group:<key>` у шарика, id у центра. `null` — граф ещё не
 * отрисован.
 */
export function readMiniGraphView(host: HTMLElement): MiniGraphView | null {
  const svg = host.querySelector<SVGSVGElement>('.mini-graph-canvas');
  if (svg === null) return null;
  const transform = zoomTransform(svg);
  const positions: Record<string, { x: number; y: number }> = {};
  for (const g of host.querySelectorAll<SVGGElement>(
    '.mini-node[data-thought-id], .mini-ball[data-position-key]',
  )) {
    // Снимок хранит только ручные позиции (T3): веер детерминирован и после
    // пересборки должен остаться веером, а не набором «ручных» точек.
    if (g.dataset.manual !== 'true') continue;
    const id = g.dataset.positionKey ?? g.dataset.thoughtId;
    const match = /translate\(\s*([^,\s]+)\s*,\s*([^)\s]+)\s*\)/.exec(
      g.getAttribute('transform') ?? '',
    );
    if (id === undefined || match === null) continue;
    positions[id] = { x: Number(match[1]), y: Number(match[2]) };
  }
  return { zoom: { k: transform.k, x: transform.x, y: transform.y }, positions };
}
