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
 * Дистанции «центр→шарик» и «шарик→мысль» — раздельные параметры, поэтому
 * шарик стоит между центром и своими мыслями, а не прижат к внешнему кольцу.
 * Линия развёрнутого шарика в раскладке по умолчанию идёт от центра и
 * проходит под шариком (T2); подписи на ней нет — имя свойства стоит под
 * кружком. Отрисовка якорит линию на шарике, когда шарик сдвинут вручную, —
 * тогда линия тянется за ним (T3).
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

/** Ребро-узел свёрнутого шарика: ключ группы и направление стрелки. */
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
  /** Минимальный радиус внешнего кольца, px (эстетический минимум). */
  minRadius: number;
  /** Дистанция от центра до шарика (внутреннее кольцо), px. */
  ballOrbit: number;
  /** Дистанция от шарика до его мыслей (внешнее кольцо минус внутреннее), px. */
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

/** Вход раскладки. */
export interface MiniGraphLayoutInput {
  centerId: string;
  /** Группы модели T1 — порядок массива и есть порядок строк карточки. */
  groups: readonly MiniGraphGroup[];
  /** Все измеренные пилюли мыслей: центр и соседи (лишние игнорируются). */
  pills: readonly MiniGraphPill[];
  /** Измеренные шарики; отсутствующий шарик оценивается по подписи. */
  balls?: readonly MiniGraphBallPill[];
  /** Рёбра-узлы свёрнутых шариков (направление решает модель T1). */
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
   * Линия шарика в раскладке по умолчанию идёт от центра и проходит под
   * шариком (T2); отрисовка якорит её на шарике только когда шарик сдвинут
   * вручную — тогда линия тянется за ним (T3). Подписи у линий шарика нет:
   * имя свойства уже на шарике.
   */
  laneOffset: number;
}

/** Разложенное ребро-узел «центр ↔ свёрнутый шарик» (T3, доработка 10.12). */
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
   * Уникальные мысли (первое видимое вхождение) — плоская отрисовка T2:
   * одна пилюля на мысль, даже если она входит в несколько групп.
   */
  nodes: readonly MiniGraphLayoutNode[];
  /** Все вхождения мыслей по группам (для отрисовки шариков T3). */
  instances: readonly MiniGraphLayoutNode[];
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
  /** Радиус внутреннего кольца (шарики); 0 — шариков нет. */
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
 * Раскладывает рёбра по полосам, чтобы ВСТРЕЧНЫЕ связи одной пары мыслей
 * (A → B и B → A) не рисовались одной линией. Ключ пары — оба id без порядка,
 * поэтому раскладка не зависит от направления связи; одинаково направленные
 * кратные рёбра делят одну полосу (сервер не создаёт дубль живой тройки).
 */
export function assignEdgeLanes(
  edges: readonly { key: string; sourceId: string; targetId: string }[],
  gap: number = EDGE_LANE_GAP,
): Map<string, number> {
  // пара (без порядка) → направление (source>target) → ключи рёбер
  const pairs = new Map<string, Map<string, string[]>>();
  for (const edge of edges) {
    if (edge.sourceId === edge.targetId) continue;
    const pairKey =
      edge.sourceId < edge.targetId
        ? `${edge.sourceId}|${edge.targetId}`
        : `${edge.targetId}|${edge.sourceId}`;
    let directions = pairs.get(pairKey);
    if (directions === undefined) {
      directions = new Map();
      pairs.set(pairKey, directions);
    }
    const directionKey = `${edge.sourceId}>${edge.targetId}`;
    const keys = directions.get(directionKey);
    if (keys === undefined) directions.set(directionKey, [edge.key]);
    else keys.push(edge.key);
  }
  const lanes = new Map<string, number>();
  for (const directions of pairs.values()) {
    const directionKeys = [...directions.keys()];
    directionKeys.forEach((directionKey, index) => {
      // Одно направление — центральная полоса (0): вид графа не меняется.
      // Встречные — симметрично по обе стороны прямой пары.
      const offset = (index - (directionKeys.length - 1) / 2) * gap;
      for (const key of directions.get(directionKey) ?? []) lanes.set(key, offset);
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

  // 1. Единицы веера: шарик — один сектор; одиночная/структурная группа —
  //    отдельный сектор на каждую мысль (структурные не собираются в шарик).
  const units: LayoutUnit[] = [];
  for (const group of input.groups) {
    const ball = group.kind === 'ball' ? ballPill(group, balls) : null;
    if (group.kind === 'ball') {
      const members = group.collapsed ? [] : sortedMembers(group, pills);
      const content = members.reduce((sum, member) => sum + member.pill.width + options.gap, 0);
      const ballArc = ball === null ? 0 : ballBox(ball).width + options.gap;
      units.push({
        group,
        members,
        hasBall: true,
        weight: Math.max(
          options.minSector,
          group.collapsed ? ballArc : content,
        ) + options.groupGap,
        start: 0,
        end: 0,
      });
      continue;
    }
    const members = sortedMembers(group, pills);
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

  // 2. Углы: шарик — середина сектора; мысли шарика — подсектора по ширине
  //    пилюль; одиночные/структурные — середина своего сектора.
  const ballSpecs = new Map<
    string,
    { groupKey: string; angle: number; pill: MiniGraphBallPill }
  >();
  const membersFlat: LayoutMemberNode[] = [];
  for (const unit of units) {
    const group = unit.group;
    if (unit.hasBall) {
      const ball = ballPill(group, balls);
      ballSpecs.set(group.key, {
        groupKey: group.key,
        angle: (unit.start + unit.end) / 2,
        pill: ball,
      });
      const subWeights = unit.members.map((member) => member.pill.width + options.gap);
      const subTotal = subWeights.reduce((sum, weight) => sum + weight, 0);
      let subCursor = unit.start;
      unit.members.forEach((member, index) => {
        const subSpan =
          subTotal > 0 ? (unit.end - unit.start) * ((subWeights[index] ?? 0) / subTotal) : 0;
        const angle = subCursor + subSpan / 2;
        subCursor += subSpan;
        membersFlat.push({ groupKey: group.key, member, angle });
      });
      continue;
    }
    for (const member of unit.members) {
      membersFlat.push({
        groupKey: group.key,
        member,
        angle: (unit.start + unit.end) / 2,
      });
    }
  }

  // 3. Радиусы. Сектора уже пропорциональны содержимому; радиус растёт, пока
  //    дуговой шаг не станет не меньше ширины пилюли плюс зазор, шарик не
  //    поместится в свой сектор на внутреннем кольце, а соседние пилюли не
  //    разойдутся по своим bounding-окружностям.
  const outerInstances = membersFlat.map((item) => ({
    pill: item.member.pill,
    angle: item.angle,
    radius: boundingRadius(item.member.pill),
  }));
  const maxOuterRadiusValue = outerInstances.reduce(
    (max, item) => Math.max(max, item.radius),
    0,
  );
  const maxBallRadius = [...ballSpecs.values()].reduce(
    (max, spec) => Math.max(max, boundingRadius(ballBox(spec.pill))),
    0,
  );
  const centerRadius = boundingRadius(center);
  const gap = options.gap;
  const contentRadius = totalWeight > 0 ? totalWeight / TAU : 0;
  let radialOuterRadius = Math.max(options.minRadius, contentRadius);
  let innerRadius = 0;
  if (maxBallRadius > 0) {
    // Шарик — у центра на своей орбите, а не у внешнего кольца: дистанции
    // «центр→шарик» и «шарик→мысль» раздельные (доработка 10.12.2026).
    // Клиренс центра и мыслей считается по полному габариту шарика (кружок +
    // подпись): иначе длинное имя ложилось бы на центральное облачко.
    innerRadius = Math.max(options.ballOrbit, centerRadius + maxBallRadius + gap);
    for (const unit of units) {
      if (!unit.hasBall) continue;
      const span = unit.end - unit.start;
      if (span <= 1e-9) continue;
      const ball = ballPill(unit.group, balls);
      innerRadius = Math.max(innerRadius, (ballBox(ball).width + gap) / span);
    }
    radialOuterRadius = Math.max(
      radialOuterRadius,
      innerRadius + options.memberDistance,
      innerRadius + maxBallRadius + maxOuterRadiusValue + gap,
    );
  } else {
    radialOuterRadius = Math.max(
      radialOuterRadius,
      centerRadius + maxOuterRadiusValue + gap,
    );
  }
  let outerRadius = Math.max(radialOuterRadius, adjacentRadius(outerInstances));
  if (!Number.isFinite(outerRadius) || outerRadius <= 0) {
    outerRadius = Math.max(options.minRadius, options.ballOrbit + options.memberDistance);
  }

  // 4. Координаты узлов и ручные позиции поверх веера.
  const centerManual = manual[input.centerId];
  if (centerManual !== undefined) {
    centerManualApply(center, centerManual);
  }
  const instances: MiniGraphLayoutNode[] = [];
  for (const item of membersFlat) {
    const pill = item.member.pill;
    const node = makeNode({
      id: pill.id,
      groupKey: item.groupKey,
      thoughtId: pill.id,
      ring: 'outer',
      x: outerRadius * Math.cos(item.angle),
      y: outerRadius * Math.sin(item.angle),
      pill,
      angle: item.angle,
      manual: false,
    });
    applyManual(node, item.groupKey, pill.id, manual, false);
    instances.push(node);
  }
  const ballsPlaced: MiniGraphLayoutNode[] = [];
  for (const spec of ballSpecs.values()) {
    const box = ballBox(spec.pill);
    const node = makeNode({
      id: miniGraphBallNodeId(spec.groupKey),
      groupKey: spec.groupKey,
      thoughtId: null,
      ring: 'inner',
      x: innerRadius * Math.cos(spec.angle),
      y: innerRadius * Math.sin(spec.angle),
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

  // 5. Плоский набор T2: одна пилюля на мысль — первое видимое вхождение.
  const uniqueNodes = new Map<string, MiniGraphLayoutNode>();
  for (const node of instances) {
    if (!uniqueNodes.has(node.id)) uniqueNodes.set(node.id, node);
  }
  const nodes = [...uniqueNodes.values()];
  // Ребро ведёт к СВОЕМУ экземпляру мысли: одна и та же мысль может стоять в
  // нескольких секторах (разные свойства), и линия из чужого сектора была бы
  // неверной (T3).
  const instanceByGroupThought = new Map(
    instances.map((node) => [`${node.groupKey}|${node.id}`, node]),
  );

  // 6. Группы результата: сектор (объединение единиц structural-группы),
  //    шарик и экземпляры мыслей.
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
      members: instances.filter((node) => node.groupKey === key),
    };
  });

  // 7. Рёбра: все видимые связи (развёрнутые шарики и линии вне шариков,
  //    включая помеченные на удаление — их рисует отрисовка). Геометрия —
  //    общая с отрисовкой, полосы встречных рёбер — из модели T1.
  const visibleLinks: Array<{ group: MiniGraphGroup; link: MiniGraphGroup['links'][number] }> = [];
  for (const group of input.groups) {
    if (group.kind === 'ball' && group.collapsed) continue;
    for (const link of group.links) visibleLinks.push({ group, link });
  }
  const lanes = assignEdgeLanes(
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
    const node = instanceByGroupThought.get(`${group.key}|${thoughtId}`);
    if (node === undefined) continue;
    const fromCenter = link.source_id === input.centerId;
    const geometry = buildMiniGraphEdgeGeometry(fromCenter ? center : node, fromCenter ? node : center, {
      laneOffset: lanes.get(link.id) ?? 0,
      // Имя свойства уже написано на шарике; подпись на каждой из N линий
      // была бы шумом (решение заказчика 08.12.2026, R1/п.4).
      hasLabel: group.kind !== 'ball' && link.type_id !== null,
      labelOffset: options.labelOffset,
    });
    edges.push({
      key: link.id,
      groupKey: group.key,
      thoughtId,
      laneOffset: lanes.get(link.id) ?? 0,
      ...geometry,
    });
  }

  // 7b. Рёбра-узлы свёрнутых шариков. Направление решает модель T1
  //     (`collapsedBallEdge`): сторона out — центр → шарик (стрелка на шарике),
  //     in — шарик → центр (стрелка у центра). Геометрия обрезает линию по
  //     кружку, а не по габариту с подписью.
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
  const bbox = layoutBBox([center, ...instances, ...ballsPlaced]);
  const { fitScale, minScale } = fitFor(bbox, input.viewport ?? null, options);

  return {
    center,
    groups,
    nodes,
    instances,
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

/** Пара «группа + мысль» при обходе единиц — до вычисления координат. */
interface LayoutMemberNode {
  groupKey: string;
  member: LayoutMember;
  angle: number;
}

/** Окружность, описывающая пилюлю: по ней проверяется непересечение. */
function boundingRadius(pill: { width: number; height: number }): number {
  return Math.hypot(pill.width / 2, pill.height / 2);
}

/**
 * Минимальный радиус внешнего кольца, при котором соседние по углу пилюли не
 * пересекаются даже на больших угловых расстояниях (хорда короче дуги).
 */
function adjacentRadius(
  instances: readonly { radius: number; angle: number }[],
): number {
  if (instances.length < 2) return 0;
  let required = 0;
  for (let index = 0; index < instances.length; index += 1) {
    const current = instances[index];
    const next = instances[(index + 1) % instances.length];
    if (current === undefined || next === undefined) continue;
    let gap = next.angle - current.angle;
    if (gap <= 0) gap += Math.PI * 2;
    const smaller = Math.min(gap, Math.PI * 2 - gap);
    const halfChord = Math.sin(smaller / 2);
    if (halfChord <= 1e-9) continue;
    required = Math.max(required, (current.radius + next.radius) / (2 * halfChord));
  }
  return required;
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

/** Пилюли группы в детерминированном порядке: название, затем id. */
function sortedMembers(
  group: MiniGraphGroup,
  pills: ReadonlyMap<string, MiniGraphPill>,
): LayoutMember[] {
  return group.thoughtIds
    .map((thoughtId) => ({
      thoughtId,
      pill: pills.get(thoughtId) ?? defaultPill(thoughtId, ''),
    }))
    .sort((left, right) => {
      const byTitle = compareText(left.pill.title, right.pill.title);
      return byTitle !== 0 ? byTitle : compareText(left.thoughtId, right.thoughtId);
    });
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
