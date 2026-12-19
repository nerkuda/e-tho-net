/**
 * Чистая детерминированная веерная раскладка мини-графа редактора (T2
 * тех.проекта 32e63179, задача 0a8eef07).
 *
 * Вход — выход модели T1 (`editor/mini-graph-model.ts`): группы-шарики,
 * одиночные и структурные связи, рёбра, свёрнутость, порядок строк свойств
 * карточки, — плюс ИЗМЕРЕННЫЕ размеры пилюль и подписей шариков и размер
 * viewport. Выход — позиции узлов (центр, шарики на внутреннем кольце, мысли
 * на внешнем), геометрия линий/стрелок/подписей, bbox, `fitScale` и нижняя
 * граница зума. Шарик — кружок фиксированного диаметра, имя свойства стоит
 * под ним снаружи и входит в габарит раскладки (решение заказчика 10.12.2026;
 * прежде была пилюля-эллипс с текстом внутри). Свёрнутый шарик связан с
 * центром синтетическим ребром-узлом со стрелкой по стороне свойства.
 * Дистанции «центр→шарик» и «шарик→мысль» — раздельные параметры: базовая
 * орбита шарика 130 px, но у развёрнутой группы шарик уходит к своим мыслям и
 * встаёт на `memberDistance` (110 px) внутри них — иначе широкая группа
 * оставляла бы зазор ~609 px (замечание заказчика 11.12.2026, круг 3).
 * Линии развёрнутого шарика идут ОТ ШАРИКА к его мыслям (решение заказчика
 * 11.12.2026, круг 3); подписи на них нет — имя свойства стоит под кружком.
 * Радиус мыслей считается ПО ГРУППЕ: маленькая группа жмётся к центру/шарику,
 * большой приходится уходить дальше. Сектор группы при этом остаётся прежним:
 * группа использует его середину, а не растягивается на весь угол.
 *
 * Здесь нет DOM, d3-force, i18n и глобального состояния: модуль проверяется
 * обычными юнит-тестами (`client/tests/editor-mini-graph-layout.test.ts`).
 * Правила — ADR «веерная раскладка мини-графа вместо d3-force» (00e74eba) и
 * требование «Веерная раскладка не допускает наложения линий и пилюль»
 * (eae2511e): порядок групп — порядок строк карточки, внутри группы — по
 * названию и id; ширина сектора пропорциональна содержимому; радиус растёт до
 * гарантированного дугового шага; ручные позиции применяются поверх.
 *
 * Гарантия непересечения действует для раскладки по умолчанию. Ручные позиции
 * (перетаскивание, снимок вида) её снимают — это осознанное поведение: команда
 * «Вернуть расположение» (T3) возвращает веер.
 */

import type { MiniGraphGroup, MiniGraphGroupKind } from './mini-graph-model.js';

/** Точка в мировых координатах графа (до зума/панорамы). */
export interface MiniGraphPoint {
  x: number;
  y: number;
}

/**
 * Измеренная пилюля мысли. `title` нужен только для детерминированного
 * порядка внутри группы (по имени и id), `width`/`height` — для секторов,
 * bbox и обрезки линий.
 */
export interface MiniGraphPill {
  id: string;
  title: string;
  width: number;
  height: number;
}

/** Измеренный шарик свойства (узел-группа): кружок + подпись под ним. */
export interface MiniGraphBallPill {
  groupKey: string;
  /** Имя свойства — подпись под кружком (решение заказчика 10.12.2026). */
  label: string;
  /** Измеренная ширина подписи, px; габарит — `max(диаметр, labelWidth)`. */
  labelWidth: number;
  /** Диаметр кружка; не задан — {@link MINI_GRAPH_BALL_DIAMETER}. */
  diameter?: number;
}

/** Ребро-узел «центр ↔ шарик»: ключ группы и направление стрелки. */
export interface MiniGraphBallEdgeSpec {
  groupKey: string;
  /** `true` — центр → шарик (сторона `out`), `false` — шарик → центр (`in`). */
  fromCenter: boolean;
}

/** Размер области отрисовки в пикселях (до зума). */
export interface MiniGraphViewport {
  width: number;
  height: number;
}

/** Настройки раскладки; частичное переопределение — через `options` входа. */
export interface MiniGraphLayoutOptions {
  /** Зазор между соседними пилюлями по дуге, px. */
  gap: number;
  /** Дополнительный зазор между секторами разных групп, px. */
  groupGap: number;
  /** Минимальный радиус кольца мыслей, px (эстетический минимум). */
  minRadius: number;
  /** Дистанция от центра до шарика (внутреннее кольцо), px. */
  ballOrbit: number;
  /** Дистанция от шарика до его мыслей по умолчанию, px. */
  memberDistance: number;
  /** Отступ fit от краёв viewport, px. */
  fitPadding: number;
  /** Смещение подписи ребра от середины линии, px. */
  labelOffset: number;
  /** Привычная нижняя граница зума; фактическая — `min(0.3, fitScale)`. */
  minScaleFloor: number;
  /** Минимальная дуговая ширина пустой/вырожденной группы, px. */
  minSector: number;
}

/** Умолчания раскладки. */
export const MINI_GRAPH_LAYOUT_DEFAULTS: Readonly<MiniGraphLayoutOptions> = Object.freeze({
  gap: 14,
  groupGap: 18,
  minRadius: 150,
  ballOrbit: 130,
  memberDistance: 110,
  fitPadding: 24,
  labelOffset: 6,
  minScaleFloor: 0.3,
  minSector: 48,
});

/**
 * Диаметр кружка шарика, px. Фиксирован решением заказчика 10.12.2026:
 * «должен быть кружок фиксированного размера»; CSS-переменная
 * `--mini-graph-ball-size` обязана совпадать (сторож в тестах отрисовки).
 */
export const MINI_GRAPH_BALL_DIAMETER = 48;

/** Зазор между кружком шарика и подписью под ним, px. */
export const MINI_GRAPH_BALL_LABEL_GAP = 4;

/** Высота строки подписи шарика, px (font-size 11 / line-height 14). */
export const MINI_GRAPH_BALL_LABEL_HEIGHT = 14;

/** Максимальная ширина подписи шарика, px: длинное имя обрезается многоточием. */
export const MINI_GRAPH_BALL_LABEL_MAX_W = 220;

/** Зазор между габаритом шарика и чужими пилюлями при выборе его позиции, px. */
const BALL_CLEARANCE = 6;

/** Шаг поиска позиции шарика к центру, px. */
const BALL_INWARD_STEP = 6;

/** Вход раскладки. */
export interface MiniGraphLayoutInput {
  centerId: string;
  /** Группы модели T1 — порядок массива и есть порядок строк карточки. */
  groups: readonly MiniGraphGroup[];
  /**
   * Видимые мысли модели (круг 4): прямые связи плюс мысли раскрытых шариков.
   * Не задано — видимы все мысли групп (совместимость с чистыми тестами).
   * Скрытая мысль не получает узла и линий.
   */
  visible?: ReadonlySet<string>;
  /** Все измеренные пилюли мыслей: центр и соседи (лишние игнорируются). */
  pills: readonly MiniGraphPill[];
  /** Измеренные шарики; отсутствующий шарик оценивается по подписи. */
  balls?: readonly MiniGraphBallPill[];
  /** Рёбра-узлы «центр ↔ шарик» — по одному на каждый шарик (направление — от модели). */
  ballEdges?: readonly MiniGraphBallEdgeSpec[];
  /** Размер viewport; без него `fitScale = 1`, `minScale = 0.3`. */
  viewport?: MiniGraphViewport | null;
  /**
   * Ручные позиции поверх раскладки. Ключи: составной
   * `property_id|direction` + мысль (будущий T3), id мысли (снимок вида T2,
   * применяется ко всем вхождениям), для шарика — `group:<key>` (или `<key>`).
   */
  manualPositions?: Readonly<Record<string, MiniGraphPoint>>;
  options?: Partial<MiniGraphLayoutOptions>;
}

/** Кольцо, на котором стоит узел. */
export type MiniGraphLayoutRing = 'center' | 'inner' | 'outer';

/** Узел раскладки: пилюля мысли или шарик-группа. */
export interface MiniGraphLayoutNode {
  /** id мысли; у шарика — `group:<key>` (`miniGraphBallNodeId`). */
  id: string;
  /** Ключ группы модели, которой принадлежит узел (у центра — пустая строка). */
  groupKey: string;
  /** id мысли (у шарика — `null`). */
  thoughtId: string | null;
  ring: MiniGraphLayoutRing;
  x: number;
  y: number;
  width: number;
  height: number;
  /**
   * Диаметр кружка шарика; у обычной пилюли мысли не задан. Позиция узла —
   * центр кружка, подпись уходит вниз и входит в `height` (габарит).
   */
  circleDiameter?: number;
  /** Ширина подписи шарика (замер); у пилюли мысли не задана. */
  labelWidth?: number;
  /** Угол от центра, радианы (у центра — 0). */
  angle: number;
  /** Позиция пришла из ручных, а не из веера. */
  manual: boolean;
}

/** Разложенная группа модели: сектор, шарик и мысли на внешнем кольце. */
export interface MiniGraphLayoutGroup {
  key: string;
  kind: MiniGraphGroupKind;
  startAngle: number;
  endAngle: number;
  ball: MiniGraphLayoutNode | null;
  members: readonly MiniGraphLayoutNode[];
}

/** Геометрия ребра: обрезанные концы, стрелка и подпись. */
export interface MiniGraphEdgeGeometry {
  /** Начало линии в фактическом направлении связи (source). */
  source: MiniGraphPoint;
  /** Конец линии в фактическом направлении связи (target). */
  target: MiniGraphPoint;
  /** Треугольник стрелки у конца `target`. */
  arrow: readonly [MiniGraphPoint, MiniGraphPoint, MiniGraphPoint];
  /** Положение подписи над серединой линии; `null` — подписи нет. */
  label: MiniGraphPoint | null;
}

/** Разложенное ребро (для тестов геометрии и отрисовки T3). */
export interface MiniGraphLayoutEdge extends MiniGraphEdgeGeometry {
  /** id связи (ключ снимка/событий). */
  key: string;
  groupKey: string;
  /** Мысль на другом конце ребра. */
  thoughtId: string;
  /**
   * Смещение встречных рёбер одной пары (0 — центральная полоса).
   * Линия развёрнутого шарика идёт от шарика к своей мысли (круг 3);
   * подписи у неё нет: имя свойства уже на шарике.
   */
  laneOffset: number;
}

/** Разложенное ребро-узел «центр ↔ шарик» — видно всегда (T3, круг 4). */
export interface MiniGraphLayoutBallEdge extends MiniGraphEdgeGeometry {
  /** Ключ ребра — `ball:<ключ группы>`. */
  key: string;
  groupKey: string;
  /** `true` — центр → шарик (сторона `out`), `false` — шарик → центр (`in`). */
  fromCenter: boolean;
}

/** Границы раскладки в мировых координатах. */
export interface MiniGraphBBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
}

/** Результат раскладки. */
export interface MiniGraphLayoutResult {
  center: MiniGraphLayoutNode;
  groups: readonly MiniGraphLayoutGroup[];
  /**
   * Видимые мысли — ровно ОДИН узел на мысль (круг 4): встречные связи и
   * участие в нескольких свойствах приходят линиями к этой же пилюле.
   */
  nodes: readonly MiniGraphLayoutNode[];
  /** Шарики-группы на внутреннем кольце. */
  balls: readonly MiniGraphLayoutNode[];
  edges: readonly MiniGraphLayoutEdge[];
  /** Рёбра-узлы «центр ↔ свёрнутый шарик» — по одному на свёрнутую группу. */
  ballEdges: readonly MiniGraphLayoutBallEdge[];
  bbox: MiniGraphBBox;
  /** Масштаб, при котором bbox помещается в viewport с отступами (≤ 1). */
  fitScale: number;
  /** Нижняя граница d3-zoom: `min(0.3, fitScale)`. */
  minScale: number;
  /**
   * Базовая орбита шариков (нижняя граница); 0 — шариков нет. Развёрнутый
   * шарик может стоять дальше — на `memberDistance` внутри своих мыслей
   * (круг 3), фактическая позиция — в `balls[].x/y`.
   */
  innerRadius: number;
  /** Радиус внешнего кольца (мысли). */
  outerRadius: number;
}

/** Шаг между полосами встречных рёбер одной пары мыслей, px. */
export const EDGE_LANE_GAP = 12;

/** Длина и ширина стрелки направления, px (как в отрисовке). */
export const EDGE_ARROW_LEN = 9;
export const EDGE_ARROW_WIDTH = 7;

/** id узла-шарика по ключу группы. */
export function miniGraphBallNodeId(groupKey: string): string {
  return `group:${groupKey}`;
}

/** Прямоугольник узла в мировых координатах (с учётом подписи шарика). */
export interface MiniGraphNodeBounds {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/**
 * Габарит узла: у пилюли мысли — прямоугольник по центру, у шарика —
 * асимметричный: кружок в точке узла, подпись под ним входит в `height`.
 * Одна формула для bbox раскладки, тестов и пустот — расхождений нет.
 */
export function miniGraphNodeBounds(node: {
  x: number;
  y: number;
  width: number;
  height: number;
  circleDiameter?: number;
}): MiniGraphNodeBounds {
  if (node.circleDiameter !== undefined && node.circleDiameter > 0) {
    const radius = node.circleDiameter / 2;
    return {
      left: node.x - node.width / 2,
      right: node.x + node.width / 2,
      top: node.y - radius,
      bottom: node.y + node.height - radius,
    };
  }
  return {
    left: node.x - node.width / 2,
    right: node.x + node.width / 2,
    top: node.y - node.height / 2,
    bottom: node.y + node.height / 2,
  };
}

/**
 * Раскладывает КАЖДОЕ ребро пачки по своей полосе: все прямые связи одной
 * пары (центр ↔ мысль) идут рядом с постоянным шагом, а не одной линией
 * (круг 4: «нарисованы рядом, не перекрывая друг друга»). Порядок полос —
 * порядок входа; одинокая связь остаётся на центральной полосе 0.
 */
export function assignParallelLanes(
  edges: readonly { key: string; sourceId: string; targetId: string }[],
  gap: number = EDGE_LANE_GAP,
): Map<string, number> {
  const pairs = new Map<string, string[]>();
  for (const edge of edges) {
    if (edge.sourceId === edge.targetId) continue;
    const pairKey =
      edge.sourceId < edge.targetId
        ? `${edge.sourceId}|${edge.targetId}`
        : `${edge.targetId}|${edge.sourceId}`;
    const keys = pairs.get(pairKey);
    if (keys === undefined) pairs.set(pairKey, [edge.key]);
    else keys.push(edge.key);
  }
  const lanes = new Map<string, number>();
  for (const keys of pairs.values()) {
    keys.forEach((key, index) => {
      lanes.set(key, (index - (keys.length - 1) / 2) * gap);
    });
  }
  return lanes;
}

/**
 * Сдвигает линию ребра на `offset` вдоль КАНОНИЧЕСКОЙ нормали пары: нормаль к
 * прямой между узлами, ориентированная от узла с меньшим id к большему.
 * Ориентация берётся из id, а не из направления связи — иначе встречные рёбра
 * сместились бы навстречу друг другу и снова совпали.
 */
export function shiftEdgeByLane(
  a: MiniGraphPoint,
  b: MiniGraphPoint,
  sourceId: string,
  targetId: string,
  offset: number,
): { a: MiniGraphPoint; b: MiniGraphPoint } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const sign = sourceId < targetId ? 1 : -1;
  const nx = (-dy / len) * sign;
  const ny = (dx / len) * sign;
  const ox = nx * offset;
  const oy = ny * offset;
  return { a: { x: a.x + ox, y: a.y + oy }, b: { x: b.x + ox, y: b.y + oy } };
}

/** Узел, геометрия которого нужна для ребра (позиция и размер пилюли). */
export interface MiniGraphLayoutNodeLike {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Геометрия ребра между двумя пилюлями: обрезка по эллипсу, полоса встречных
 * рёбер, стрелка у фактической цели и подпись над серединой. Одна реализация
 * для раскладки и для перерисовки после ручного перетаскивания — расхождений
 * между тестом и экраном быть не должно.
 */
export function buildMiniGraphEdgeGeometry(
  source: MiniGraphLayoutNodeLike,
  target: MiniGraphLayoutNodeLike,
  options: { laneOffset?: number; hasLabel?: boolean; labelOffset?: number } = {},
): MiniGraphEdgeGeometry {
  const start = boundaryPoint(source, target);
  const end = boundaryPoint(target, source);
  const { a, b } = shiftEdgeByLane(
    start,
    end,
    source.id,
    target.id,
    options.laneOffset ?? 0,
  );
  const angle = Math.atan2(b.y - a.y, b.x - a.x);
  const tip = { x: b.x - Math.cos(angle) * 2, y: b.y - Math.sin(angle) * 2 };
  const arrow: [MiniGraphPoint, MiniGraphPoint, MiniGraphPoint] = [
    tip,
    {
      x: tip.x - EDGE_ARROW_LEN * Math.cos(angle) - (EDGE_ARROW_WIDTH / 2) * Math.sin(angle),
      y: tip.y - EDGE_ARROW_LEN * Math.sin(angle) + (EDGE_ARROW_WIDTH / 2) * Math.cos(angle),
    },
    {
      x: tip.x - EDGE_ARROW_LEN * Math.cos(angle) + (EDGE_ARROW_WIDTH / 2) * Math.sin(angle),
      y: tip.y - EDGE_ARROW_LEN * Math.sin(angle) - (EDGE_ARROW_WIDTH / 2) * Math.cos(angle),
    },
  ];
  let label: MiniGraphPoint | null = null;
  if (options.hasLabel === true) {
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    let px = -Math.sin(angle);
    let py = Math.cos(angle);
    if (py > 0) {
      px = -px;
      py = -py;
    }
    const offset = options.labelOffset ?? MINI_GRAPH_LAYOUT_DEFAULTS.labelOffset;
    label = { x: mx + px * offset, y: my + py * offset };
  }
  return { source: a, target: b, arrow, label };
}

/** Точка на границе эллипса пилюли `node` в направлении к `other`. */
function boundaryPoint(
  node: MiniGraphLayoutNodeLike,
  other: MiniGraphLayoutNodeLike,
): MiniGraphPoint {
  const dx = other.x - node.x;
  const dy = other.y - node.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-9) return { x: node.x, y: node.y };
  const ux = dx / len;
  const uy = dy / len;
  // +2 — визуальный зазор между линией и рамкой пилюли (как в T1).
  const rx = node.width / 2 + 2;
  const ry = node.height / 2 + 2;
  const t = 1 / Math.sqrt((ux / rx) ** 2 + (uy / ry) ** 2);
  return { x: node.x + ux * t, y: node.y + uy * t };
}

/** Внутренняя единица раскладки: шарик или одна мысль вне шарика. */
interface LayoutUnit {
  group: MiniGraphGroup;
  members: readonly LayoutMember[];
  /** У единицы есть узел-шарик на внутреннем кольце. */
  hasBall: boolean;
  weight: number;
  start: number;
  end: number;
}

interface LayoutMember {
  thoughtId: string;
  pill: MiniGraphPill;
}

/** Мысль группы с вычисленными углом и радиусом (до стыковки групп). */
interface PlacedMember {
  groupKey: string;
  member: LayoutMember;
  angle: number;
  radius: number;
}

/**
 * Считает раскладку. Функция чистая и детерминированная: результат зависит
 * только от входа, порядок обхода — от порядка групп модели и порядка
 * «название, id» внутри группы.
 */
export function computeMiniGraphLayout(input: MiniGraphLayoutInput): MiniGraphLayoutResult {
  const options: MiniGraphLayoutOptions = {
    ...MINI_GRAPH_LAYOUT_DEFAULTS,
    ...(input.options ?? {}),
  };
  const pills = new Map<string, MiniGraphPill>();
  for (const pill of input.pills) {
    pills.set(pill.id, {
      id: pill.id,
      title: typeof pill.title === 'string' ? pill.title : '',
      width: positive(pill.width, MINI_GRAPH_LAYOUT_DEFAULTS.minSector),
      height: positive(pill.height, 24),
    });
  }
  const balls = new Map<string, MiniGraphBallPill>();
  for (const ball of input.balls ?? []) {
    balls.set(ball.groupKey, {
      groupKey: ball.groupKey,
      label: typeof ball.label === 'string' ? ball.label : '',
      labelWidth: positive(ball.labelWidth, MINI_GRAPH_BALL_DIAMETER),
      ...(ball.diameter !== undefined ? { diameter: ball.diameter } : {}),
    });
  }
  const manual = input.manualPositions ?? {};
  const centerPill = pills.get(input.centerId) ?? defaultPill(input.centerId, '');
  const center = makeNode({
    id: input.centerId,
    groupKey: '',
    thoughtId: input.centerId,
    ring: 'center',
    x: 0,
    y: 0,
    pill: centerPill,
    angle: 0,
    manual: false,
  });

  // 0. Видимость и дедупликация (круг 4): у мысли ровно одна пилюля. Сначала
  //    занимают место прямые группы (одиночные/структурные — их линия идёт от
  //    центра, пилюля должна стоять в своём секторе), затем раскрытые шарики
  //    добавляют оставшиеся видимые мысли. Скрытая мысль места не занимает.
  const visibleIds = input.visible ?? null;
  const isVisible = (id: string): boolean => visibleIds === null || visibleIds.has(id);
  const membersByGroup = new Map<string, LayoutMember[]>();
  const placedThoughts = new Set<string>();
  const orderedForPlacement: MiniGraphGroup[] = [
    ...input.groups.filter((group) => group.kind !== 'ball'),
    ...input.groups.filter((group) => group.kind === 'ball' && !group.collapsed),
  ];
  for (const group of orderedForPlacement) {
    const members: LayoutMember[] = [];
    for (const thoughtId of group.thoughtIds) {
      if (placedThoughts.has(thoughtId) || !isVisible(thoughtId)) continue;
      placedThoughts.add(thoughtId);
      members.push({
        thoughtId,
        pill: pills.get(thoughtId) ?? defaultPill(thoughtId, ''),
      });
    }
    members.sort(compareMembers);
    membersByGroup.set(group.key, members);
  }
  for (const group of input.groups) {
    if (!membersByGroup.has(group.key)) membersByGroup.set(group.key, []);
  }

  // 1. Единицы веера: шарик — один сектор; одиночная/структурная группа —
  //    отдельный сектор на каждую мысль (структурные не собираются в шарик).
  const units: LayoutUnit[] = [];
  for (const group of input.groups) {
    const members = membersByGroup.get(group.key) ?? [];
    const ball = group.kind === 'ball' ? ballPill(group, balls) : null;
    if (group.kind === 'ball') {
      const content = members.reduce((sum, member) => sum + member.pill.width + options.gap, 0);
      const ballArc = ball === null ? 0 : ballBox(ball).width + options.gap;
      units.push({
        group,
        members,
        hasBall: true,
        weight:
          Math.max(options.minSector, members.length === 0 ? ballArc : content) +
          options.groupGap,
        start: 0,
        end: 0,
      });
      continue;
    }
    if (members.length === 0) {
      units.push({
        group,
        members,
        hasBall: false,
        weight: Math.max(options.minSector, 1) + options.groupGap,
        start: 0,
        end: 0,
      });
      continue;
    }
    members.forEach((member, index) => {
      units.push({
        group,
        members: [member],
        hasBall: false,
        weight:
          Math.max(options.minSector, member.pill.width + options.gap) +
          (index === 0 ? options.groupGap : 0),
        start: 0,
        end: 0,
      });
    });
  }

  const totalWeight = units.reduce((sum, unit) => sum + unit.weight, 0);
  const TAU = Math.PI * 2;
  let cursor = -Math.PI / 2;
  for (const unit of units) {
    const span = totalWeight > 0 ? (TAU * unit.weight) / totalWeight : 0;
    unit.start = cursor;
    unit.end = cursor + span;
    cursor += span;
  }

  // 2. Сектора групп: сектор группы — объединение её единиц, его середина —
  //    место шарика. Мысли группы стоят КОМПАКТНЫМ подвеером вокруг середины
  //    сектора, а не растягиваются на весь сектор: так маленькая группа жмётся
  //    к шарику, и только широкая уходит дальше (круг 3, 11.12.2026).
  const groupOrder: string[] = [];
  const unitsByGroup = new Map<string, LayoutUnit[]>();
  for (const unit of units) {
    const list = unitsByGroup.get(unit.group.key);
    if (list === undefined) {
      groupOrder.push(unit.group.key);
      unitsByGroup.set(unit.group.key, [unit]);
    } else {
      list.push(unit);
    }
  }
  interface GroupSpan {
    start: number;
    end: number;
    mid: number;
    span: number;
  }
  const groupSpans = new Map<string, GroupSpan>();
  for (const [key, list] of unitsByGroup) {
    const first = list[0];
    const last = list[list.length - 1];
    if (first === undefined || last === undefined) continue;
    groupSpans.set(key, {
      start: first.start,
      end: last.end,
      mid: (first.start + last.end) / 2,
      span: last.end - first.start,
    });
  }
  const ballSpecs = new Map<
    string,
    { groupKey: string; angle: number; pill: MiniGraphBallPill }
  >();
  for (const group of input.groups) {
    if (group.kind !== 'ball') continue;
    const span = groupSpans.get(group.key);
    if (span === undefined) continue;
    ballSpecs.set(group.key, {
      groupKey: group.key,
      angle: span.mid,
      pill: ballPill(group, balls),
    });
  }

  // 3. Внутреннее кольцо (шарики): орбита и клиренс центра/сектора.
  const centerRadius = boundingRadius(center);
  const gap = options.gap;
  const maxBallRadius = [...ballSpecs.values()].reduce(
    (max, spec) => Math.max(max, boundingRadius(ballBox(spec.pill))),
    0,
  );
  let innerRadius = 0;
  if (maxBallRadius > 0) {
    // Шарик — у центра на своей орбите: клиренс считается по полному габариту
    // шарика (кружок + подпись), иначе длинное имя ляжет на центральное
    // облачко.
    innerRadius = Math.max(options.ballOrbit, centerRadius + maxBallRadius + gap);
    for (const unit of units) {
      if (!unit.hasBall) continue;
      const span = unit.end - unit.start;
      if (span <= 1e-9) continue;
      const ball = ballPill(unit.group, balls);
      innerRadius = Math.max(innerRadius, (ballBox(ball).width + gap) / span);
    }
  }

  // 4. Компактный подвеер каждой группы: радиус = max(базовая дистанция до
  //    центра/шарика, радиус, на котором содержимое группы помещается в её
  //    секторе). Углы группы занимают только нужную дугу вокруг середины
  //    сектора; остаток сектора остаётся пустым и отделяет соседей.
  const hasBalls = ballSpecs.size > 0;
  const placedMembers: PlacedMember[] = [];
  const groupRadius = new Map<string, number>();
  for (const group of input.groups) {
    // Скрытые мысли (свёрнутые шарики без прямой связи) места не занимают;
    // видимые в другом свойстве уже стоят своей единственной пилюлей (круг 4).
    const members = membersByGroup.get(group.key) ?? [];
    if (members.length === 0) continue;
    const span = groupSpans.get(group.key);
    const sectorSpan = span === undefined ? TAU : Math.max(span.span, 1e-9);
    const mid = span?.mid ?? 0;
    const contentPx = members.reduce((sum, member) => sum + member.pill.width + gap, 0);
    const maxMemberBounding = members.reduce(
      (max, member) => Math.max(max, boundingRadius(member.pill)),
      0,
    );
    // С шариками мысли не заходят на внутреннее кольцо: иначе пилюля
    // одиночной линии легла бы на чужой шарик. Без шариков — только клиренс
    // центра (эстетический минимум — minRadius).
    const clearanceRadius = hasBalls
      ? innerRadius + options.memberDistance
      : centerRadius + maxMemberBounding + gap;
    const baseRadius = Math.max(options.minRadius, clearanceRadius);
    let radius = baseRadius;
    let angles: number[] = [];
    for (let iteration = 0; iteration < 8; iteration += 1) {
      angles = distributeGroupAngles(
        members,
        mid,
        Math.min(sectorSpan, contentPx / Math.max(radius, 1)),
        gap,
      );
      const required = requiredGroupRadius(members, angles);
      const next = Math.max(baseRadius, required);
      if (next <= radius * (1 + 1e-6)) {
        radius = next;
        break;
      }
      radius = next;
    }
    // Финальные углы — по итоговому радиусу: при росте радиуса дуга сжимается
    // (зазор между мыслями только увеличивается, наложения не появляется).
    angles = distributeGroupAngles(
      members,
      mid,
      Math.min(sectorSpan, contentPx / Math.max(radius, 1)),
      gap,
    );
    groupRadius.set(group.key, radius);
    members.forEach((member, index) => {
      placedMembers.push({
        groupKey: group.key,
        member,
        angle: angles[index] ?? mid,
        radius,
      });
    });
  }

  // 4b. Стыки секторов: пилюли соседних групп не должны слипаться. Радиус
  //     поднимается у более компактной группы; при равных — обе подтягиваются
  //     к симметричному решению (минимум максимума).
  raiseBoundaryRadii(groupOrder, placedMembers, groupRadius, ballSpecs, innerRadius);
  for (const item of placedMembers) {
    const raised = groupRadius.get(item.groupKey);
    if (raised !== undefined && raised > item.radius) item.radius = raised;
  }

  // 4c. Шарик развёрнутой группы стоит между центром и своими мыслями на
  //     расстоянии memberDistance от них: при широком веере он уходит за
  //     мыслями к внешнему кольцу, а не остаётся у центра (круг 3: зазор
  //     шарик→мысль ~609 px признан заказчиком чрезмерным). Свёрнутый шарик
  //     остаётся на базовой орбите — его мысли скрыты, тянуть его некуда.
  const collapsedByKey = new Map(input.groups.map((group) => [group.key, group.collapsed]));
  const ballRadii = new Map<string, number>();
  for (const spec of ballSpecs.values()) {
    const collapsed = collapsedByKey.get(spec.groupKey) === true;
    const ownRadius = groupRadius.get(spec.groupKey);
    if (collapsed || ownRadius === undefined) {
      ballRadii.set(spec.groupKey, innerRadius);
      continue;
    }
    // Широкий веер нельзя приблизить к шарику: линия к крайней мысли прошла
    // бы сквозь соседнюю. Дистанция от кольца выбирается не меньше безопасной
    // для этого веера (fanSafeDistance).
    const own = placedMembers.filter((item) => item.groupKey === spec.groupKey);
    const safe = fanSafeDistance(own, spec.angle, ownRadius);
    ballRadii.set(
      spec.groupKey,
      Math.max(innerRadius, ownRadius - Math.max(options.memberDistance, safe)),
    );
  }

  // 4d. Подпись шарика — широкий прямоугольник под кружком: у внешнего кольца
  //     она может накрыть пилюли соседних групп. Шарик подвигается к центру
  //     шагом, пока габарит не освободится; базовая орбита — нижняя граница
  //     (её клиренс от центра и соседей уже гарантирован выше).
  resolveBallPositions(ballSpecs, ballRadii, placedMembers, innerRadius);

  // 5. Координаты узлов (ручные позиции — поверх веера). Каждая видимая мысль
  //    уже закреплена за одной группой (шаг 0), поэтому массив `nodes` — это и
  //    есть дедуплицированный набор: одна пилюля на мысль (круг 4).
  const centerManual = manual[input.centerId];
  if (centerManual !== undefined) {
    centerManualApply(center, centerManual);
  }
  const nodes: MiniGraphLayoutNode[] = [];
  for (const item of placedMembers) {
    const pill = item.member.pill;
    const node = makeNode({
      id: pill.id,
      groupKey: item.groupKey,
      thoughtId: pill.id,
      ring: 'outer',
      x: item.radius * Math.cos(item.angle),
      y: item.radius * Math.sin(item.angle),
      pill,
      angle: item.angle,
      manual: false,
    });
    applyManual(node, item.groupKey, pill.id, manual, false);
    nodes.push(node);
  }
  const ballsPlaced: MiniGraphLayoutNode[] = [];
  for (const spec of ballSpecs.values()) {
    const box = ballBox(spec.pill);
    const radius = ballRadii.get(spec.groupKey) ?? innerRadius;
    const node = makeNode({
      id: miniGraphBallNodeId(spec.groupKey),
      groupKey: spec.groupKey,
      thoughtId: null,
      ring: 'inner',
      x: radius * Math.cos(spec.angle),
      y: radius * Math.sin(spec.angle),
      pill: {
        id: spec.groupKey,
        title: spec.pill.label,
        width: box.width,
        height: box.height,
      },
      angle: spec.angle,
      manual: false,
    });
    // Позиция узла — центр кружка; подпись уходит вниз и входит в height.
    node.circleDiameter = box.diameter;
    node.labelWidth = box.labelWidth;
    applyManual(node, spec.groupKey, null, manual, true);
    ballsPlaced.push(node);
  }
  let outerRadius = 0;
  for (const item of placedMembers) outerRadius = Math.max(outerRadius, item.radius);
  if (outerRadius <= 0 && innerRadius > 0) outerRadius = innerRadius;
  if (!Number.isFinite(outerRadius) || outerRadius <= 0) {
    outerRadius = Math.max(options.minRadius, options.ballOrbit + options.memberDistance);
  }

  // Одна пилюля на мысль: карта нужна рёбрам, чтобы ЛЮБАЯ линия — прямое
  // свойство, встречное направление или линия шарика — пришла к этой пилюле
  // (круг 4: «сколько бы строк её ни содержали, значок один»).
  const nodeByThought = new Map(nodes.map((node) => [node.id, node]));

  // 6. Группы результата: сектор (объединение единиц structural-группы),
  //    шарик и мысли, которым группа дала место.
  const groups: MiniGraphLayoutGroup[] = groupOrder.map((key) => {
    const groupUnits = unitsByGroup.get(key) ?? [];
    const first = groupUnits[0];
    const last = groupUnits[groupUnits.length - 1];
    const group = first?.group;
    return {
      key,
      kind: group?.kind ?? 'single',
      startAngle: first?.start ?? 0,
      endAngle: last?.end ?? 0,
      ball: ballSpecs.has(key)
        ? (ballsPlaced.find((node) => node.groupKey === key) ?? null)
        : null,
      members: nodes.filter((node) => node.groupKey === key),
    };
  });

  // 7. Рёбра: все видимые связи (прямые строки и РАСКРЫТЫЕ шарики, включая
  //    помеченные на удаление — их рисует отрисовка). Геометрия — общая с
  //    отрисовкой, полосы пачки прямых линий — assignParallelLanes (круг 4).
  //    Линии развёрнутого шарика идут ОТ ШАРИКА (решение заказчика 11.12.2026).
  const ballNodeByKey = new Map(ballsPlaced.map((node) => [node.groupKey, node]));
  const visibleLinks: Array<{ group: MiniGraphGroup; link: MiniGraphGroup['links'][number] }> = [];
  for (const group of input.groups) {
    if (group.kind === 'ball' && group.collapsed) continue;
    for (const link of group.links) visibleLinks.push({ group, link });
  }
  const lanes = assignParallelLanes(
    visibleLinks.map(({ link }) => ({
      key: link.id,
      sourceId: link.source_id,
      targetId: link.target_id,
    })),
  );
  const edges: MiniGraphLayoutEdge[] = [];
  for (const { group, link } of visibleLinks) {
    const thoughtId = link.source_id === input.centerId ? link.target_id : link.source_id;
    if (thoughtId === input.centerId) continue;
    const node = nodeByThought.get(thoughtId);
    if (node === undefined) continue;
    const fromCenter = link.source_id === input.centerId;
    const ballNode = group.kind === 'ball' ? ballNodeByKey.get(group.key) : undefined;
    const anchorShape = ballNode === undefined ? center : ballCircleShape(ballNode);
    const geometry = buildMiniGraphEdgeGeometry(
      fromCenter ? anchorShape : node,
      fromCenter ? node : anchorShape,
      {
        laneOffset: lanes.get(link.id) ?? 0,
        // Имя свойства уже написано на шарике; подпись на каждой из N линий
        // была бы шумом (решение заказчика 08.12.2026, R1/п.4).
        hasLabel: group.kind !== 'ball' && link.type_id !== null,
        labelOffset: options.labelOffset,
      },
    );
    edges.push({
      key: link.id,
      groupKey: group.key,
      thoughtId,
      laneOffset: lanes.get(link.id) ?? 0,
      ...geometry,
    });
  }

  // 7b. Рёбра-узлы «центр ↔ шарик» — по одному на КАЖДЫЙ шарик: линия видна
  //     и у свёрнутого, и у развёрнутого (круг 4, 11.12.2026). Направление
  //     решает модель (`ballCenterEdge`): сторона out — центр → шарик (стрелка
  //     на шарике), in — шарик → центр (стрелка у центра). Геометрия обрезает
  //     линию по кружку, а не по габариту с подписью.
  const ballEdges: MiniGraphLayoutBallEdge[] = [];
  for (const spec of input.ballEdges ?? []) {
    const ballNode = ballsPlaced.find((node) => node.groupKey === spec.groupKey);
    if (ballNode === undefined) continue;
    const diameter = ballNode.circleDiameter ?? MINI_GRAPH_BALL_DIAMETER;
    const ballShape = {
      id: ballNode.id,
      x: ballNode.x,
      y: ballNode.y,
      width: diameter,
      height: diameter,
    };
    const geometry = buildMiniGraphEdgeGeometry(
      spec.fromCenter ? center : ballShape,
      spec.fromCenter ? ballShape : center,
      { hasLabel: false, labelOffset: options.labelOffset },
    );
    ballEdges.push({
      key: `ball:${spec.groupKey}`,
      groupKey: spec.groupKey,
      fromCenter: spec.fromCenter,
      ...geometry,
    });
  }

  // 8. Bbox по фактическим позициям (включая ручные) и fit.
  const bbox = layoutBBox([center, ...nodes, ...ballsPlaced]);
  const { fitScale, minScale } = fitFor(bbox, input.viewport ?? null, options);

  return {
    center,
    groups,
    nodes,
    balls: ballsPlaced,
    edges,
    ballEdges,
    bbox,
    fitScale,
    minScale,
    innerRadius,
    outerRadius,
  };
}

/** Окружность, описывающая пилюлю: по ней проверяется непересечение. */
function boundingRadius(pill: { width: number; height: number }): number {
  return Math.hypot(pill.width / 2, pill.height / 2);
}

/**
 * Углы компактного подвеера группы: содержимое занимает только `usedSpan`
 * вокруг середины сектора `mid`; подвесок пропорционален ширине пилюли.
 */
function distributeGroupAngles(
  members: readonly LayoutMember[],
  mid: number,
  usedSpan: number,
  gap: number,
): number[] {
  const span = Math.max(0, usedSpan);
  const weights = members.map((member) => member.pill.width + gap);
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const start = mid - span / 2;
  let cursor = start;
  return members.map((_member, index) => {
    const share =
      total > 0
        ? span * ((weights[index] ?? 0) / total)
        : span / Math.max(members.length, 1);
    const angle = cursor + share / 2;
    cursor += share;
    return angle;
  });
}

/**
 * Радиус, при котором мысли группы не пересекаются внутри своего подвеера.
 * В отличие от кольца, подвеер линейный: замыкающей пары «последняя → первая»
 * нет, поэтому соседние пары считаются без перехода через `2π`.
 */
function requiredGroupRadius(
  members: readonly LayoutMember[],
  angles: readonly number[],
): number {
  let required = 0;
  for (let index = 0; index < members.length - 1; index += 1) {
    const current = members[index];
    const next = members[index + 1];
    const currentAngle = angles[index];
    const nextAngle = angles[index + 1];
    if (
      current === undefined ||
      next === undefined ||
      currentAngle === undefined ||
      nextAngle === undefined
    ) {
      continue;
    }
    const delta = Math.abs(nextAngle - currentAngle);
    const halfChord = Math.sin(Math.min(delta, Math.PI * 2 - delta) / 2);
    if (halfChord <= 1e-9) continue;
    required = Math.max(
      required,
      (boundingRadius(current.pill) + boundingRadius(next.pill)) / (2 * halfChord),
    );
  }
  return required;
}

/** Форма шарика для геометрии ребра: кружок, а не габарит с подписью. */
function ballCircleShape(node: MiniGraphLayoutNode): MiniGraphLayoutNodeLike {
  const diameter = node.circleDiameter ?? MINI_GRAPH_BALL_DIAMETER;
  return { id: node.id, x: node.x, y: node.y, width: diameter, height: diameter };
}

/** Узел границы сектора: крайняя мысль группы или шарик свёрнутой группы. */
interface BoundaryItem {
  groupKey: string;
  angle: number;
  bounding: number;
  ball: boolean;
}

/**
 * Стыки секторов: если пилюли соседних групп ближе суммы их bounding-
 * окружностей, поднимает радиус более компактной группы (или обеих при
 * равных) до минимально достаточного. Так маленькая группа остаётся у шарика,
 * а отъезжает только та, которой действительно не хватает места.
 */
function raiseBoundaryRadii(
  groupOrder: readonly string[],
  placed: readonly PlacedMember[],
  groupRadius: Map<string, number>,
  ballSpecs: ReadonlyMap<
    string,
    { groupKey: string; angle: number; pill: MiniGraphBallPill }
  >,
  innerRadius: number,
): void {
  const boundaries = new Map<string, { first: BoundaryItem; last: BoundaryItem }>();
  for (const key of groupOrder) {
    const own = placed.filter((item) => item.groupKey === key);
    if (own.length > 0) {
      const sorted = [...own].sort((left, right) => left.angle - right.angle);
      const first = sorted[0];
      const last = sorted[sorted.length - 1];
      if (first === undefined || last === undefined) continue;
      boundaries.set(key, {
        first: {
          groupKey: key,
          angle: first.angle,
          bounding: boundingRadius(first.member.pill),
          ball: false,
        },
        last: {
          groupKey: key,
          angle: last.angle,
          bounding: boundingRadius(last.member.pill),
          ball: false,
        },
      });
      continue;
    }
    const spec = ballSpecs.get(key);
    if (spec === undefined) continue;
    const ball: BoundaryItem = {
      groupKey: key,
      angle: spec.angle,
      bounding: boundingRadius(ballBox(spec.pill)),
      ball: true,
    };
    boundaries.set(key, { first: ball, last: ball });
  }
  const keys = groupOrder.filter((key) => boundaries.has(key));
  if (keys.length < 2) return;
  const setRadius = (key: string, value: number): void => {
    const current = groupRadius.get(key);
    if (current !== undefined && value > current) groupRadius.set(key, value);
  };
  for (let round = 0; round < 32; round += 1) {
    let changed = false;
    for (let index = 0; index < keys.length; index += 1) {
      const aKey = keys[index];
      const bKey = keys[(index + 1) % keys.length];
      if (aKey === undefined || bKey === undefined || aKey === bKey) continue;
      const aBoundary = boundaries.get(aKey);
      const bBoundary = boundaries.get(bKey);
      if (aBoundary === undefined || bBoundary === undefined) continue;
      const a = aBoundary.last;
      const b = bBoundary.first;
      let delta = b.angle - a.angle;
      while (delta <= 0) delta += Math.PI * 2;
      while (delta > Math.PI * 2) delta -= Math.PI * 2;
      if (delta > Math.PI) delta = Math.PI * 2 - delta;
      const rA = groupRadius.get(aKey) ?? innerRadius;
      const rB = groupRadius.get(bKey) ?? innerRadius;
      const need = a.bounding + b.bounding;
      if (distanceAtRadii(rA, rB, delta) >= need - 1e-9) continue;
      const symmetric = need / (2 * Math.sin(Math.max(delta, 1e-6) / 2));
      const candidates: Array<{ max: number; apply: () => void }> = [];
      if (!a.ball) {
        const solved = radiusForDistance(rB, delta, need);
        if (Number.isFinite(solved) && solved > rA) {
          candidates.push({
            max: Math.max(solved, rB),
            apply: () => setRadius(aKey, solved),
          });
        }
      }
      if (!b.ball) {
        const solved = radiusForDistance(rA, delta, need);
        if (Number.isFinite(solved) && solved > rB) {
          candidates.push({
            max: Math.max(rA, solved),
            apply: () => setRadius(bKey, solved),
          });
        }
      }
      if (!a.ball && !b.ball) {
        const both = Math.max(rA, rB, symmetric);
        candidates.push({
          max: both,
          apply: () => {
            setRadius(aKey, both);
            setRadius(bKey, both);
          },
        });
      }
      let best: { max: number; apply: () => void } | null = null;
      for (const candidate of candidates) {
        if (best === null || candidate.max < best.max) best = candidate;
      }
      if (best === null) continue;
      best.apply();
      changed = true;
    }
    if (!changed) break;
  }
}

/** Габарит шарика на луче `spec.angle` для радиуса `radius`. */
function ballBoundsAt(
  spec: { angle: number; pill: MiniGraphBallPill },
  box: ReturnType<typeof ballBox>,
  radius: number,
): MiniGraphNodeBounds {
  const x = radius * Math.cos(spec.angle);
  const y = radius * Math.sin(spec.angle);
  return {
    left: x - box.width / 2,
    right: x + box.width / 2,
    top: y - box.diameter / 2,
    bottom: y + box.height - box.diameter / 2,
  };
}

/** Прямоугольники соприкасаются или ближе `margin` (зазор/наложение). */
function boundsNear(a: MiniGraphNodeBounds, b: MiniGraphNodeBounds, margin: number): boolean {
  return (
    Math.min(a.right, b.right) - Math.max(a.left, b.left) > -margin &&
    Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > -margin
  );
}

/**
 * Безопасная дистанция от шарика до кольца его мыслей: на сколько можно
 * приблизить шарик к вееру, чтобы линия к крайней мысли не прошла сквозь
 * соседнюю пилюлю. Считается по соседним парам: у крайней мысли (дальше от
 * середины сектора) линия при подходе к кольцу смещается к середине на
 * `|θ−mid|·h/d`, где `h` — половина высоты пилюли. Возвращает `Infinity`,
 * если веер настолько плотный, что приближать шарик нельзя.
 */
function fanSafeDistance(
  own: readonly PlacedMember[],
  mid: number,
  radius: number,
): number {
  if (own.length < 2) return 0;
  const sorted = [...own].sort((left, right) => left.angle - right.angle);
  const halfHeight =
    sorted.reduce((max, item) => Math.max(max, item.member.pill.height), 0) / 2 + 2;
  let need = 0;
  for (let index = 0; index < sorted.length - 1; index += 1) {
    const left = sorted[index];
    const right = sorted[index + 1];
    if (left === undefined || right === undefined) continue;
    const leftOffset = Math.abs(left.angle - mid);
    const rightOffset = Math.abs(right.angle - mid);
    const outer = leftOffset >= rightOffset ? left : right;
    const delta = Math.abs(right.angle - left.angle);
    // Ширина внешней пилюли и зазор 6 px — в угловых единицах кольца.
    const denom = delta - (outer.member.pill.width / 2 + 6) / radius;
    if (denom <= 1e-6) return Number.POSITIVE_INFINITY;
    need = Math.max(need, (Math.abs(outer.angle - mid) * halfHeight) / denom);
  }
  // Запас 15% на то, что линия начинается на окружности шарика, а не в центре.
  return need * 1.15;
}

/**
 * Позиции шариков по радиусу: развёрнутый шарик стремится встать на
 * `memberDistance` внутри своих мыслей (4c), но его подпись — широкий
 * прямоугольник — не должна накрывать пилюли и другие шарики (4d). Если на
 * целевой орбите габарит занят, шарик сдвигается к центру шагом; базовая
 * орбита `baseRadius` — нижняя граница и всегда безопасна по клиренсу центра
 * и сектора.
 */
function resolveBallPositions(
  ballSpecs: ReadonlyMap<
    string,
    { groupKey: string; angle: number; pill: MiniGraphBallPill }
  >,
  ballRadii: Map<string, number>,
  placed: readonly PlacedMember[],
  baseRadius: number,
): void {
  const obstacles: MiniGraphNodeBounds[] = placed.map((item) => {
    const x = item.radius * Math.cos(item.angle);
    const y = item.radius * Math.sin(item.angle);
    const width = item.member.pill.width;
    const height = item.member.pill.height;
    return {
      left: x - width / 2,
      right: x + width / 2,
      top: y - height / 2,
      bottom: y + height / 2,
    };
  });
  for (const spec of ballSpecs.values()) {
    const box = ballBox(spec.pill);
    let radius = ballRadii.get(spec.groupKey) ?? baseRadius;
    const maxSteps = Math.ceil(Math.max(0, radius - baseRadius) / BALL_INWARD_STEP) + 1;
    for (let step = 0; step < maxSteps; step += 1) {
      const bounds = ballBoundsAt(spec, box, radius);
      if (!obstacles.some((obstacle) => boundsNear(bounds, obstacle, BALL_CLEARANCE))) break;
      if (radius <= baseRadius + 1e-9) break;
      radius = Math.max(baseRadius, radius - BALL_INWARD_STEP);
    }
    ballRadii.set(spec.groupKey, radius);
    obstacles.push(ballBoundsAt(spec, box, radius));
  }
}

/** Расстояние между точками на лучах радиусов `rA`, `rB` с углом `delta`. */
function distanceAtRadii(rA: number, rB: number, delta: number): number {
  return Math.sqrt(Math.max(0, rA * rA + rB * rB - 2 * rA * rB * Math.cos(delta)));
}

/**
 * Радиус на первом луче, при котором точка второго конца (`fixed`, угол
 * `delta`) отстоит ровно на `need`. `Infinity` — решения нет.
 */
function radiusForDistance(fixed: number, delta: number, need: number): number {
  const cosine = Math.cos(delta);
  const sine = Math.sin(delta);
  const discriminant = need * need - fixed * fixed * sine * sine;
  if (discriminant < 0) return Number.POSITIVE_INFINITY;
  return fixed * cosine + Math.sqrt(discriminant);
}

/** Радиус внешнего кольца, при котором bbox помещается в viewport. */
function fitFor(
  bbox: MiniGraphBBox,
  viewport: MiniGraphViewport | null,
  options: MiniGraphLayoutOptions,
): { fitScale: number; minScale: number } {
  let fitScale = 1;
  if (
    viewport !== null &&
    Number.isFinite(viewport.width) &&
    Number.isFinite(viewport.height) &&
    viewport.width > 0 &&
    viewport.height > 0 &&
    bbox.width > 0 &&
    bbox.height > 0
  ) {
    const usableWidth = Math.max(1, viewport.width - options.fitPadding * 2);
    const usableHeight = Math.max(1, viewport.height - options.fitPadding * 2);
    const raw = Math.min(usableWidth / bbox.width, usableHeight / bbox.height);
    // Fit не приближает граф крупнее 100%: иначе одна пилюля занимала бы экран.
    fitScale = Math.min(1, Math.max(1e-4, raw));
  }
  return {
    fitScale,
    minScale: Math.max(1e-4, Math.min(options.minScaleFloor, fitScale)),
  };
}

/** Границы по габаритам узлов (ручные позиции уже в координатах). */
function layoutBBox(nodes: readonly MiniGraphLayoutNode[]): MiniGraphBBox {
  let minX = 0;
  let minY = 0;
  let maxX = 0;
  let maxY = 0;
  let first = true;
  for (const node of nodes) {
    // У шарика габарит асимметричен: кружок в точке узла, подпись снизу.
    const { left, right, top, bottom } = miniGraphNodeBounds(node);
    if (first) {
      minX = left;
      maxX = right;
      minY = top;
      maxY = bottom;
      first = false;
      continue;
    }
    minX = Math.min(minX, left);
    maxX = Math.max(maxX, right);
    minY = Math.min(minY, top);
    maxY = Math.max(maxY, bottom);
  }
  return {
    minX,
    minY,
    maxX,
    maxY,
    width: maxX - minX,
    height: maxY - minY,
    centerX: (minX + maxX) / 2,
    centerY: (minY + maxY) / 2,
  };
}

/** Детерминированный порядок внутри группы: название, затем id. */
function compareMembers(left: LayoutMember, right: LayoutMember): number {
  const byTitle = compareText(left.pill.title, right.pill.title);
  return byTitle !== 0 ? byTitle : compareText(left.thoughtId, right.thoughtId);
}

/**
 * Сравнение без ICU: сначала регистронезависимо, затем по коду символов.
 * `localeCompare` зависит от локали процесса и сломал бы детерминизм.
 */
function compareText(left: string, right: string): number {
  const leftLower = left.toLowerCase();
  const rightLower = right.toLowerCase();
  if (leftLower < rightLower) return -1;
  if (leftLower > rightLower) return 1;
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function ballPill(
  group: MiniGraphGroup,
  balls: ReadonlyMap<string, MiniGraphBallPill>,
): MiniGraphBallPill {
  const measured = balls.get(group.key);
  if (measured !== undefined) return measured;
  // Отсутствующий замер (юнит-тест без DOM/шрифтов) оценивается по подписи:
  // оценка консервативна и детерминирована.
  return {
    groupKey: group.key,
    label: group.label,
    labelWidth: Math.min(
      MINI_GRAPH_BALL_LABEL_MAX_W,
      Math.max(MINI_GRAPH_BALL_DIAMETER, group.label.length * 7),
    ),
  };
}

/** Диаметр кружка шарика (умолчание — константа фиксированного кружка). */
function ballDiameter(pill: MiniGraphBallPill): number {
  return positive(pill.diameter ?? MINI_GRAPH_BALL_DIAMETER, MINI_GRAPH_BALL_DIAMETER);
}

/**
 * Габарит шарика: кружок диаметром `d` в точке узла и подпись под ним.
 * Ширина — максимум из диаметра и подписи; высота — кружок + зазор + строка.
 * Подпись входит в габарит, чтобы имя не ложилось на линии и соседей
 * (решение заказчика 10.12.2026).
 */
function ballBox(pill: MiniGraphBallPill): {
  width: number;
  height: number;
  diameter: number;
  labelWidth: number;
} {
  const diameter = ballDiameter(pill);
  const labelWidth = Math.min(
    MINI_GRAPH_BALL_LABEL_MAX_W,
    positive(pill.labelWidth, diameter),
  );
  return {
    width: Math.max(diameter, labelWidth),
    height: diameter + MINI_GRAPH_BALL_LABEL_GAP + MINI_GRAPH_BALL_LABEL_HEIGHT,
    diameter,
    labelWidth,
  };
}

function defaultPill(id: string, title: string): MiniGraphPill {
  return { id, title, width: 120, height: 24 };
}

function positive(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function makeNode(input: {
  id: string;
  groupKey: string;
  thoughtId: string | null;
  ring: MiniGraphLayoutRing;
  x: number;
  y: number;
  pill: MiniGraphPill;
  angle: number;
  manual: boolean;
}): MiniGraphLayoutNode {
  return {
    id: input.id,
    groupKey: input.groupKey,
    thoughtId: input.thoughtId,
    ring: input.ring,
    x: input.x,
    y: input.y,
    width: input.pill.width,
    height: input.pill.height,
    angle: input.angle,
    manual: input.manual,
  };
}

/** Ручная позиция центра (отдельно: у центра нет группы). */
function centerManualApply(node: MiniGraphLayoutNode, point: MiniGraphPoint): void {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return;
  node.x = point.x;
  node.y = point.y;
  node.manual = true;
}

/**
 * Ручные позиции поверх веера: составной ключ (T3) важнее id мысли, id мысли
 * (снимок вида T2) применяется ко всем вхождениям, шарик — по ключу группы.
 * `allowGroupKeys` включается только для шарика: позиция группы не двигает её
 * мысли (иначе перетаскивание шарика ломало бы веер всей группы).
 */
function applyManual(
  node: MiniGraphLayoutNode,
  groupKey: string,
  thoughtId: string | null,
  manual: Readonly<Record<string, MiniGraphPoint>>,
  allowGroupKeys: boolean,
): void {
  const candidates: string[] = [];
  if (thoughtId !== null) {
    candidates.push(`${groupKey}|${thoughtId}`, thoughtId);
  }
  if (allowGroupKeys) candidates.push(miniGraphBallNodeId(groupKey), groupKey);
  for (const key of candidates) {
    const point = manual[key];
    if (point === undefined) continue;
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
    node.x = point.x;
    node.y = point.y;
    node.manual = true;
    return;
  }
}
