/**
 * Тесты чистой веерной раскладки мини-графа (T2 тех.проекта 32e63179, задача
 * 0a8eef07): детерминизм, непересечение линий и пилюль, bbox/fitScale для
 * узкого и широкого viewport, вырожденные группы, ручные позиции и порог
 * производительности 500+200.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import type { Link } from '@etn/shared';

import type { MiniGraphGroup } from '../src/renderer/editor/mini-graph-model.js';
import {
  buildMiniGraphEdgeGeometry,
  computeMiniGraphLayout,
  miniGraphBallNodeId,
  miniGraphNodeBounds,
  MINI_GRAPH_BALL_DIAMETER,
  MINI_GRAPH_BALL_LABEL_GAP,
  MINI_GRAPH_BALL_LABEL_HEIGHT,
  MINI_GRAPH_LAYOUT_DEFAULTS,
  type MiniGraphBallPill,
  type MiniGraphLayoutNode,
  type MiniGraphLayoutResult,
  type MiniGraphPill,
  type MiniGraphPoint,
} from '../src/renderer/editor/mini-graph-layout.js';

const CENTER = 'center';
const PILL_HEIGHT = 24;

/** Связь с умолчаниями; поля, влияющие на раскладку, задаются явно. */
function link(
  id: string,
  sourceId: string,
  targetId: string,
  typeId: string | null = 'type-1',
): Link {
  return {
    id,
    source_id: sourceId,
    target_id: targetId,
    type_id: typeId,
    color: null,
    style: null,
    width: null,
    active: true,
    marked_for_deletion: false,
    marked_for_deletion_at: null,
    marked_for_deletion_by: null,
    version: 1,
    created_at: '2026-12-09T00:00:00.000Z',
    updated_at: '2026-12-09T00:00:00.000Z',
  };
}

interface GroupSpec {
  key: string;
  kind: MiniGraphGroup['kind'];
  label?: string;
  direction?: MiniGraphGroup['direction'];
  links: Link[];
  collapsed?: boolean;
}

/** Группа модели T1 с минимально нужными раскладке полями. */
function group(spec: GroupSpec): MiniGraphGroup {
  const thoughtIds: string[] = [];
  for (const edge of spec.links) {
    const other = edge.source_id === CENTER ? edge.target_id : edge.source_id;
    if (!thoughtIds.includes(other)) thoughtIds.push(other);
  }
  const liveLinks = spec.links.filter((edge) => edge.active && !edge.marked_for_deletion).length;
  return {
    key: spec.key,
    kind: spec.kind,
    label: spec.label ?? spec.key,
    direction: spec.direction ?? 'out',
    propertyId: spec.kind === 'structural' ? null : spec.key,
    propertyName: spec.kind === 'structural' ? null : (spec.label ?? spec.key),
    linkTypeId: spec.kind === 'structural' ? null : 'type-1',
    fallback: false,
    collapsed: spec.collapsed === true,
    links: spec.links,
    thoughtIds,
    liveLinks,
    trashedLinks: spec.links.length - liveLinks,
    hiddenThoughtIds: [],
  };
}

function pills(ids: readonly string[], width = 120): MiniGraphPill[] {
  return ids.map((id) => ({ id, title: `Мысль ${id}`, width, height: PILL_HEIGHT }));
}

/** Фикстура «одна мысль»: центр + одиночная связь. */
function fixtureOne(): { groups: MiniGraphGroup[]; pills: MiniGraphPill[] } {
  const edges = [link('l-1', CENTER, 't-1')];
  return {
    groups: [group({ key: 'p-1|out', kind: 'single', links: edges })],
    pills: [{ id: CENTER, title: 'Центр', width: 160, height: PILL_HEIGHT }, ...pills(['t-1'])],
  };
}

/** Фикстура «две мысли»: две одиночные группы. */
function fixtureTwo(): { groups: MiniGraphGroup[]; pills: MiniGraphPill[] } {
  const edges = [link('l-1', CENTER, 't-1'), link('l-2', CENTER, 't-2')];
  return {
    groups: [
      group({ key: 'p-1|out', kind: 'single', links: [edges[0] as Link] }),
      group({ key: 'p-2|out', kind: 'single', links: [edges[1] as Link] }),
    ],
    pills: [{ id: CENTER, title: 'Центр', width: 160, height: PILL_HEIGHT }, ...pills(['t-1', 't-2'])],
  };
}

/** Фикстура «один шарик из двух мыслей» — минимальный граф с группой-узлом. */
function fixtureOneBall(): { groups: MiniGraphGroup[]; pills: MiniGraphPill[] } {
  const edges = [link('l-1', CENTER, 't-1'), link('l-2', CENTER, 't-2')];
  return {
    groups: [group({ key: 'p|out', kind: 'ball', label: 'Свойство', links: edges })],
    pills: [{ id: CENTER, title: 'Центр', width: 160, height: PILL_HEIGHT }, ...pills(['t-1', 't-2'])],
  };
}

/**
 * Фикстура круга 4: мысль x входит в два раскрытых шарика (C и E), у каждого
 * шарика есть ещё своя мысль. Одна пилюля x — линии от обоих шариков.
 */
function fixtureSharedBalls(): { groups: MiniGraphGroup[]; pills: MiniGraphPill[] } {
  const cLinks = [link('c-x', CENTER, 'x'), link('c-c', CENTER, 'c')];
  const eLinks = [link('e-x', CENTER, 'x'), link('e-e', CENTER, 'e')];
  return {
    groups: [
      group({ key: 'pc|out', kind: 'ball', label: 'C', links: cLinks }),
      group({ key: 'pe|out', kind: 'ball', label: 'E', links: eLinks }),
    ],
    pills: [
      { id: CENTER, title: 'Центр', width: 160, height: PILL_HEIGHT },
      ...pills(['c', 'e', 'x']),
    ],
  };
}

/** Фикстура «40»: шарик из 20, шарик из 10 и 10 структурных потомков. */
function fixtureForty(): { groups: MiniGraphGroup[]; pills: MiniGraphPill[] } {
  const ballA: Link[] = [];
  const ballB: Link[] = [];
  const structural: Link[] = [];
  const ids: string[] = [];
  for (let index = 0; index < 20; index += 1) {
    const id = `a-${String(index).padStart(2, '0')}`;
    ids.push(id);
    ballA.push(link(`la-${index}`, CENTER, id));
  }
  for (let index = 0; index < 10; index += 1) {
    const id = `b-${String(index).padStart(2, '0')}`;
    ids.push(id);
    ballB.push(link(`lb-${index}`, CENTER, id));
  }
  for (let index = 0; index < 10; index += 1) {
    const id = `s-${String(index).padStart(2, '0')}`;
    ids.push(id);
    structural.push(link(`ls-${index}`, CENTER, id, null));
  }
  return {
    groups: [
      group({ key: 'pa|out', kind: 'ball', label: 'Свойство A', links: ballA }),
      group({ key: 'pb|out', kind: 'ball', label: 'Свойство B', links: ballB }),
      group({
        key: 'structural-children',
        kind: 'structural',
        label: 'Потомки',
        links: structural,
      }),
    ],
    pills: [{ id: CENTER, title: 'Центр', width: 160, height: PILL_HEIGHT }, ...pills(ids)],
  };
}

/**
 * Широкий веер: 5 шариков по 2 мысли и 10 структурных потомков, все пилюли
 * 200 px — как на живом стенде (ширина облачка задана токеном
 * `--cloud-width`). Внешнее кольцо ~720 px: старый зазор шарик→мысль был бы
 * ~600 px, новый — `memberDistance`.
 */
function fixtureWideBalls(): { groups: MiniGraphGroup[]; pills: MiniGraphPill[] } {
  const ids: string[] = [];
  const groups: MiniGraphGroup[] = [];
  const addPill = (id: string): void => {
    ids.push(id);
  };
  for (const letter of ['a', 'b', 'c', 'd', 'e']) {
    const edges: Link[] = [];
    for (let index = 0; index < 2; index += 1) {
      const id = `${letter}-${String(index)}`;
      addPill(id);
      edges.push(link(`${letter}-${String(index)}`, CENTER, id));
    }
    groups.push(group({ key: `${letter}|out`, kind: 'ball', label: `Свойство ${letter}`, links: edges }));
  }
  const structural: Link[] = [];
  for (let index = 0; index < 10; index += 1) {
    const id = `s-${String(index).padStart(2, '0')}`;
    addPill(id);
    structural.push(link(`ls-${index}`, CENTER, id, null));
  }
  groups.push(group({ key: 'structural-children', kind: 'structural', label: 'Потомки', links: structural }));
  return {
    groups,
    pills: [
      { id: CENTER, title: 'Центр', width: 160, height: PILL_HEIGHT },
      ...ids.map((id) => ({ id, title: `Мысль ${id}`, width: 200, height: PILL_HEIGHT })),
    ],
  };
}

/** Большая фикстура: 500 типизированных связей + 200 структурных потомков. */
function fixtureHuge(): { groups: MiniGraphGroup[]; pills: MiniGraphPill[] } {
  const typed: Link[] = [];
  const structural: Link[] = [];
  const ids: string[] = [];
  for (let index = 0; index < 500; index += 1) {
    const id = `t-${String(index).padStart(3, '0')}`;
    ids.push(id);
    typed.push(link(`lt-${index}`, CENTER, id));
  }
  for (let index = 0; index < 200; index += 1) {
    const id = `s-${String(index).padStart(3, '0')}`;
    ids.push(id);
    structural.push(link(`ls-${index}`, CENTER, id, null));
  }
  return {
    groups: [
      group({ key: 'p|out', kind: 'ball', label: 'Смок-связи', links: typed }),
      group({
        key: 'structural-children',
        kind: 'structural',
        label: 'Потомки',
        links: structural,
      }),
    ],
    pills: [{ id: CENTER, title: 'Центр', width: 160, height: PILL_HEIGHT }, ...pills(ids)],
  };
}

/**
 * Фикстура «bounding-окружности»: пять отдельных одиночных связей с
 * синтетическими квадратными пилюлями 600×600. Дуговой радиус ≈ 503 px,
 * клиренс от центра ≈ 519 px — оба меньше ≈ 722 px, которые требуют
 * bounding-окружности соседей при угловом шаге 72°. Без финального
 * `adjacentRadius` квадраты перекрываются, поэтому фикстура различает
 * bounding-ветку и рост радиуса по дуге.
 */
function fixtureBounding(): { groups: MiniGraphGroup[]; pills: MiniGraphPill[] } {
  const ids = ['b-0', 'b-1', 'b-2', 'b-3', 'b-4'];
  const edges = ids.map((id, index) => link(`lb-${index}`, CENTER, id));
  return {
    groups: edges.map((edge, index) =>
      group({ key: `pb-${index}|out`, kind: 'single', links: [edge] }),
    ),
    pills: [
      { id: CENTER, title: 'Центр', width: 160, height: PILL_HEIGHT },
      ...ids.map((id) => ({ id, title: `Квадрат ${id}`, width: 600, height: 600 })),
    ],
  };
}

function layout(
  fixture: { groups: MiniGraphGroup[]; pills: MiniGraphPill[] },
  extra: Partial<Parameters<typeof computeMiniGraphLayout>[0]> = {},
): MiniGraphLayoutResult {
  return computeMiniGraphLayout({
    centerId: CENTER,
    groups: fixture.groups,
    pills: fixture.pills,
    ...extra,
  });
}

function rectOf(node: MiniGraphLayoutNode): {
  left: number;
  right: number;
  top: number;
  bottom: number;
} {
  // Габарит шарика несимметричен: кружок в точке узла, подпись — под ним.
  const bounds = miniGraphNodeBounds(node);
  return {
    left: bounds.left,
    right: bounds.right,
    top: bounds.top,
    bottom: bounds.bottom,
  };
}

/** Пересечение прямоугольников по площади (касание не считается). */
function rectsOverlap(left: MiniGraphLayoutNode, right: MiniGraphLayoutNode): boolean {
  const a = rectOf(left);
  const b = rectOf(right);
  const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return overlapX > 1e-6 && overlapY > 1e-6;
}

function assertNoPillOverlaps(result: MiniGraphLayoutResult): void {
  const nodes = [result.center, ...result.nodes, ...result.balls];
  for (let i = 0; i < nodes.length; i += 1) {
    for (let j = i + 1; j < nodes.length; j += 1) {
      const left = nodes[i];
      const right = nodes[j];
      if (left === undefined || right === undefined) continue;
      assert.equal(
        rectsOverlap(left, right),
        false,
        `пилюли не пересекаются: ${left.id} и ${right.id}`,
      );
    }
  }
}

/** Пересечение двух отрезков во внутренних точках (общие концы — норма). */
function segmentsCross(
  a1: MiniGraphPoint,
  a2: MiniGraphPoint,
  b1: MiniGraphPoint,
  b2: MiniGraphPoint,
): boolean {
  const same = (p: MiniGraphPoint, q: MiniGraphPoint): boolean =>
    Math.abs(p.x - q.x) < 1e-9 && Math.abs(p.y - q.y) < 1e-9;
  if (same(a1, b1) || same(a1, b2) || same(a2, b1) || same(a2, b2)) return false;
  const cross = (p: MiniGraphPoint, q: MiniGraphPoint, r: MiniGraphPoint): number =>
    (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const d1 = cross(b1, b2, a1);
  const d2 = cross(b1, b2, a2);
  const d3 = cross(a1, a2, b1);
  const d4 = cross(a1, a2, b2);
  return d1 * d2 < -1e-9 && d3 * d4 < -1e-9;
}

function assertNoLineCrossings(result: MiniGraphLayoutResult): void {
  // Рёбра-узлы «центр ↔ шарик» тоже участвуют: они делят с линиями общий
  // центр, поэтому общий конец пересечением не считается.
  const edges = [...result.edges, ...result.ballEdges];
  for (let i = 0; i < edges.length; i += 1) {
    for (let j = i + 1; j < edges.length; j += 1) {
      const left = edges[i];
      const right = edges[j];
      if (left === undefined || right === undefined) continue;
      assert.equal(
        segmentsCross(left.source, left.target, right.source, right.target),
        false,
        `линии не пересекаются: ${left.key} и ${right.key}`,
      );
    }
  }
}

/** Отрезок задевает прямоугольник (включая касание). */
function segmentHitsRect(
  point: MiniGraphPoint,
  other: MiniGraphPoint,
  node: MiniGraphLayoutNode,
): boolean {
  const rect = rectOf(node);
  let t0 = 0;
  let t1 = 1;
  const dx = other.x - point.x;
  const dy = other.y - point.y;
  const clip = (p: number, q: number): boolean => {
    if (Math.abs(p) < 1e-12) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  return (
    clip(-dx, point.x - rect.left) &&
    clip(dx, rect.right - point.x) &&
    clip(-dy, point.y - rect.top) &&
    clip(dy, rect.bottom - point.y)
  );
}

/**
 * Линия не проходит через ЧУЖИЕ пилюли: концы ребра (центр и цель) и шарик
 * своей группы исключаются — собственный шарик стоит на пути луча, это
 * допускается требованием («другой группы»).
 */
function assertEdgesMissForeignPills(result: MiniGraphLayoutResult): void {
  const obstacles = [result.center, ...result.nodes, ...result.balls];
  // Ребро-узел идёт в свой шарик: его конец на кружке своей группы — норма.
  const edges: ReadonlyArray<{
    key: string;
    groupKey: string;
    thoughtId?: string;
    source: MiniGraphPoint;
    target: MiniGraphPoint;
  }> = [...result.edges, ...result.ballEdges];
  for (const edge of edges) {
    for (const node of obstacles) {
      if (node.ring === 'center') continue;
      if (edge.thoughtId !== undefined && node.id === edge.thoughtId) continue;
      // Свой шарик стоит на пути луча своей группы — это допускается
      // требованием («другой группы»); чужие пилюли и шарики — нет.
      if (node.thoughtId === null && node.groupKey === edge.groupKey) continue;
      assert.equal(
        segmentHitsRect(edge.source, edge.target, node),
        false,
        `ребро ${edge.key} не проходит через пилюлю ${node.id} чужой группы`,
      );
    }
  }
}

describe('веерная раскладка мини-графа (0a8eef07)', () => {
  it('детерминизм: повторный вызов и перемешанный список пилюль дают тот же результат', () => {
    const fixture = fixtureForty();
    const first = layout(fixture);
    const second = layout(fixture);
    assert.deepEqual(second, first);
    const shuffled = layout({ ...fixture, pills: [...fixture.pills].reverse() });
    assert.deepEqual(shuffled.nodes, first.nodes);
    assert.deepEqual(shuffled.balls, first.balls);
    assert.deepEqual(shuffled.edges, first.edges);
  });

  it('порядок: группы — как в модели, мысли внутри — по названию и id', () => {
    const fixture = fixtureForty();
    // Перемешаем названия, чтобы порядок задавался именами, а не id.
    const renamed = fixture.pills.map((pill) => {
      if (pill.id === CENTER) return pill;
      return { ...pill, title: `Я-${String(1000 - Number(pill.id.split('-')[1] ?? 0))}` };
    });
    const result = layout({ ...fixture, pills: renamed });
    assert.deepEqual(
      result.groups.map((item) => item.key),
      ['pa|out', 'pb|out', 'structural-children'],
    );
    for (const groupResult of result.groups) {
      const angles = groupResult.members.map((node) => node.angle);
      assert.deepEqual(angles, [...angles].sort((a, b) => a - b));
      const titles = groupResult.members.map(
        (node) => renamed.find((pill) => pill.id === node.id)?.title ?? '',
      );
      assert.deepEqual(titles, [...titles].sort((a, b) => a.localeCompare(b)));
    }
  });

  it('одна мысль: линия и пилюля, без NaN и с положительным bbox', () => {
    const result = layout(fixtureOne());
    assert.equal(result.nodes.length, 1);
    assert.equal(result.edges.length, 1);
    assert.equal(result.balls.length, 0);
    assert.ok(Number.isFinite(result.nodes[0]?.x ?? NaN));
    assert.ok(Number.isFinite(result.nodes[0]?.y ?? NaN));
    assert.ok(result.bbox.width > 0 && result.bbox.height > 0);
    assertNoPillOverlaps(result);
    assertNoLineCrossings(result);
    assertEdgesMissForeignPills(result);
  });

  it('две мысли: сектора не пересекаются, порядок стабилен', () => {
    const result = layout(fixtureTwo());
    assert.equal(result.groups.length, 2);
    const [first, second] = result.groups;
    assert.ok(first !== undefined && second !== undefined);
    assert.ok(first.endAngle <= second.startAngle + 1e-9);
    assert.ok(second.endAngle - second.startAngle > 0);
    assertNoPillOverlaps(result);
    assertNoLineCrossings(result);
  });

  it('40 мыслей: пилюли и линии не пересекаются, шарики на внутреннем кольце', () => {
    const result = layout(fixtureForty());
    const ballNodes = result.balls;
    assert.equal(ballNodes.length, 2, 'два шарика свойств');
    for (const ball of ballNodes) {
      assert.equal(ball.ring, 'inner');
      assert.ok(result.innerRadius > 0 && result.innerRadius < result.outerRadius);
    }
    for (const node of result.nodes) assert.equal(node.ring, 'outer');
    assertNoPillOverlaps(result);
    assertNoLineCrossings(result);
    assertEdgesMissForeignPills(result);
  });

  it('шарик — кружок фиксированного диаметра, подпись снаружи входит в габариты', () => {
    const base = fixtureForty();
    const balls: MiniGraphBallPill[] = [
      { groupKey: 'pa|out', label: 'Свойство A', labelWidth: 150 },
      { groupKey: 'pb|out', label: 'Свойство B', labelWidth: 30 },
    ];
    const result = layout(base, { balls });
    const long = result.balls.find((ball) => ball.groupKey === 'pa|out');
    const short = result.balls.find((ball) => ball.groupKey === 'pb|out');
    assert.ok(long !== undefined && short !== undefined);
    assert.equal(long.circleDiameter, MINI_GRAPH_BALL_DIAMETER, 'диаметр фиксирован');
    assert.equal(long.labelWidth, 150, 'ширина подписи — замер, а не зажим текста в пилюле');
    assert.equal(long.width, 150, 'габарит шире кружка по подписи');
    assert.equal(
      long.height,
      MINI_GRAPH_BALL_DIAMETER + MINI_GRAPH_BALL_LABEL_GAP + MINI_GRAPH_BALL_LABEL_HEIGHT,
      'высота габарита — кружок + зазор + подпись',
    );
    assert.equal(short.width, MINI_GRAPH_BALL_DIAMETER, 'узкая подпись не сжимает кружок');
    const bounds = miniGraphNodeBounds(long);
    assert.equal(bounds.top, long.y - MINI_GRAPH_BALL_DIAMETER / 2, 'кружок в точке узла');
    const labelBottom =
      long.y + MINI_GRAPH_BALL_DIAMETER / 2 + MINI_GRAPH_BALL_LABEL_GAP + MINI_GRAPH_BALL_LABEL_HEIGHT;
    assert.ok(
      Math.abs(bounds.bottom - labelBottom) < 1e-9,
      `подпись уходит вниз от кружка (${bounds.bottom} vs ${labelBottom})`,
    );
    assert.ok(bounds.left <= long.x - long.width / 2 + 1e-9);
    assert.ok(bounds.right >= long.x + long.width / 2 - 1e-9);
    assert.ok(
      result.bbox.maxY >= bounds.bottom - 1e-9,
      'bbox раскладки учитывает подпись шарика снизу',
    );
    assertNoPillOverlaps(result);
  });

  it('дистанции раздельные и компактные: шарик между центром и своими мыслями', () => {
    const defaults = MINI_GRAPH_LAYOUT_DEFAULTS;
    // Контракт 10.12.2026 (спека 9a23c3b1 v13): значения выбраны заказчиком.
    // Якорь держит сами числа, а не «параметр больше нуля»: иначе подгонка
    // memberDistance/ballOrbit проходит мимо тестов незамеченной.
    assert.equal(defaults.ballOrbit, 130, 'орбита шарика — 130 px от центра');
    assert.equal(defaults.memberDistance, 110, 'зазор шарик→свои мысли — 110 px');
    assert.ok(
      defaults.minRadius >= 120 && defaults.minRadius <= 160,
      `minRadius в ориентире 140–160 (факт ${defaults.minRadius})`,
    );
    assert.ok(
      defaults.ballOrbit > 0 && defaults.ballOrbit < defaults.minRadius,
      'дистанция центр→шарик — отдельный параметр меньше минимума внешнего кольца',
    );
    assert.ok(defaults.memberDistance > 0, 'дистанция шарик→мысль — отдельный параметр');

    const withBall = layout(fixtureOneBall(), {
      balls: [{ groupKey: 'p|out', label: 'Свойство', labelWidth: 80 }],
    });
    assert.ok(
      withBall.innerRadius >= defaults.ballOrbit - 1e-9 &&
        withBall.innerRadius <= defaults.ballOrbit + 40,
      `шарик стоит на своей орбите (${withBall.innerRadius})`,
    );
    assert.ok(
      withBall.outerRadius - withBall.innerRadius >= defaults.memberDistance - 1e-9,
      'мысли шарика — на расстоянии memberDistance от него',
    );
    assert.ok(
      withBall.outerRadius < 280,
      `внешнее кольцо ближе прежнего жёсткого минимума 280 (факт ${withBall.outerRadius})`,
    );
    assert.ok(
      withBall.innerRadius < withBall.outerRadius * 0.6,
      'шарик визуально ближе к центру, чем его мысли',
    );

    // Фиксированная геометрия, где ветку «шарик + memberDistance» не
    // перекрывают клиренс шарика, дуга и соседние пилюли: зазор равен ровно
    // контрактным 110 px — мутация параметра меняет это число.
    const compact = layout(fixtureOneBall(), {
      pills: [
        { id: CENTER, title: 'Центр', width: 40, height: PILL_HEIGHT },
        { id: 't-1', title: 'Мысль t-1', width: 40, height: PILL_HEIGHT },
        { id: 't-2', title: 'Мысль t-2', width: 40, height: PILL_HEIGHT },
      ],
      balls: [{ groupKey: 'p|out', label: 'Свойство', labelWidth: 48 }],
    });
    assert.equal(compact.innerRadius, 130, 'шарик на контрактной орбите 130 px');
    assert.equal(
      compact.outerRadius - compact.innerRadius,
      110,
      'зазор шарик→свои мысли — контрактные 110 px',
    );

    const lineOnly = layout(fixtureOne());
    assert.ok(
      lineOnly.outerRadius < 200,
      `без шариков связь не отнесена на 280 px (факт ${lineOnly.outerRadius})`,
    );
  });

  it('шарик развёрнутой группы идёт к своим мыслям: зазор memberDistance, а не ~600 px', () => {
    const defaults = MINI_GRAPH_LAYOUT_DEFAULTS;
    const result = layout(fixtureWideBalls());
    assert.equal(result.balls.length, 5, 'у пяти свойств по две живые связи — шарики');
    for (const ball of result.balls) {
      const members = result.nodes.filter((node) => node.groupKey === ball.groupKey);
      assert.equal(members.length, 2);
      const orbit = Math.hypot(ball.x, ball.y);
      const memberRadius = Math.max(...members.map((node) => Math.hypot(node.x, node.y)));
      const radialGap = memberRadius - orbit;
      assert.ok(
        radialGap >= defaults.memberDistance - 1e-6 &&
          radialGap <= defaults.memberDistance + 60,
        `зазор шарик→свои мысли ${ball.groupKey}: ${radialGap.toFixed(1)} px (норма ${defaults.memberDistance})`,
      );
      assert.ok(
        orbit > result.innerRadius + 100,
        `шарик ${ball.groupKey} ушёл от базовой орбиты к своим мыслям (${orbit.toFixed(1)} > ${result.innerRadius.toFixed(1)})`,
      );
    }
    assertNoPillOverlaps(result);
    assertNoLineCrossings(result);
    assertEdgesMissForeignPills(result);
  });

  it('свёрнутый шарик связан с центром ребром-узлом со стрелкой по стороне свойства', () => {
    const base = fixtureForty();
    const collapsed = {
      ...base,
      groups: base.groups.map((item) =>
        item.kind === 'ball' ? { ...item, collapsed: true } : item,
      ),
    };
    const balls: MiniGraphBallPill[] = [
      { groupKey: 'pa|out', label: 'Свойство A', labelWidth: 120 },
      { groupKey: 'pb|out', label: 'Свойство B', labelWidth: 60 },
    ];
    const result = layout(collapsed, {
      balls,
      ballEdges: [
        { groupKey: 'pa|out', fromCenter: true },
        { groupKey: 'pb|out', fromCenter: false },
      ],
    });
    assert.equal(result.ballEdges.length, 2, 'по ребру-узлу на каждый свёрнутый шарик');
    const out = result.ballEdges.find((edge) => edge.groupKey === 'pa|out');
    const inc = result.ballEdges.find((edge) => edge.groupKey === 'pb|out');
    const ballA = result.balls.find((ball) => ball.groupKey === 'pa|out');
    const ballB = result.balls.find((ball) => ball.groupKey === 'pb|out');
    assert.ok(out !== undefined && inc !== undefined && ballA !== undefined && ballB !== undefined);
    assert.equal(out.key, 'ball:pa|out');
    assert.equal(out.fromCenter, true);
    assert.equal(inc.fromCenter, false);

    const tipOut = out.arrow[0] as MiniGraphPoint;
    const tipOutDistance = Math.hypot(tipOut.x - ballA.x, tipOut.y - ballA.y);
    assert.ok(
      tipOutDistance >= MINI_GRAPH_BALL_DIAMETER / 2 - 1 &&
        tipOutDistance <= MINI_GRAPH_BALL_DIAMETER / 2 + 6,
      `исходящий: стрелка у кружка шарика (центр → шарик), ${tipOutDistance}`,
    );
    const tipIn = inc.arrow[0] as MiniGraphPoint;
    const centerEdge = Math.hypot(inc.target.x - result.center.x, inc.target.y - result.center.y);
    assert.ok(
      Math.abs(Math.hypot(tipIn.x - result.center.x, tipIn.y - result.center.y) - centerEdge) < 3,
      'входящий: стрелка у центра (шарик → центр)',
    );
    assert.ok(
      Math.hypot(inc.source.x - ballB.x, inc.source.y - ballB.y) <=
        MINI_GRAPH_BALL_DIAMETER / 2 + 3,
      'входящий: линия начинается на кружке шарика',
    );

    const expanded = layout(base, { balls, ballEdges: [] });
    assert.equal(expanded.ballEdges.length, 0, 'у развёрнутых шариков рёбер-узлов нет');
    assertNoLineCrossings(result);
    assertEdgesMissForeignPills(result);
  });

  it('bounding-окружности: радиус задают соседи, дуги и клиренса не хватает', () => {
    const result = layout(fixtureBounding());
    assert.equal(result.nodes.length, 5);
    // Угловой шаг между соседями 72°: (r + r) / (2·sin 36°) = r / sin 36°.
    // Дуговой радиус этой фикстуры ≈ 503, клиренс от центра ≈ 519 — без
    // bounding-окружностей вышло бы 519, и квадраты 600×600 перекрылись бы.
    const required = Math.hypot(300, 300) / Math.sin(Math.PI / 5);
    assert.ok(
      Math.abs(result.outerRadius - required) < 1e-6,
      `радиус задаёт adjacentRadius (${result.outerRadius}, ожидалось ${required})`,
    );
    assertNoPillOverlaps(result);
    assertNoLineCrossings(result);
  });

  it('500+200: все мысли на месте, без пересечений, укладывается в бюджет', () => {
    const fixture = fixtureHuge();
    const started = performance.now();
    const result = layout(fixture);
    const elapsed = performance.now() - started;
    assert.ok(elapsed <= 300, `раскладка 500+200 ≤ 300 мс (факт ${elapsed.toFixed(1)} мс)`);
    assert.equal(result.nodes.length, 700);
    assert.equal(result.edges.length, 700);
    assert.equal(result.balls.length, 1);
    assert.ok(result.outerRadius > 5_000, `радиус растёт под 500 пилюль (${result.outerRadius})`);
    assertNoPillOverlaps(result);
    assertNoLineCrossings(result);
    assertEdgesMissForeignPills(result);
  });

  it('fitScale: узкий viewport меньше широкого, формула и нижняя граница min(0.3, fit)', () => {
    const fixture = fixtureForty();
    const narrow = layout(fixture, { viewport: { width: 800, height: 600 } });
    const wide = layout(fixture, { viewport: { width: 2400, height: 1400 } });
    assert.ok(narrow.fitScale < wide.fitScale, 'узкий вид требует меньшего масштаба');
    const expected = (result: MiniGraphLayoutResult, width: number, height: number): number =>
      Math.min(
        1,
        Math.min((width - 48) / result.bbox.width, (height - 48) / result.bbox.height),
      );
    assert.ok(Math.abs(narrow.fitScale - expected(narrow, 800, 600)) < 1e-9);
    assert.ok(Math.abs(wide.fitScale - expected(wide, 2400, 1400)) < 1e-9);
    assert.equal(narrow.minScale, Math.min(0.3, narrow.fitScale));
    assert.equal(wide.minScale, 0.3, 'обычный граф сохраняет привычный минимум 0.3');

    const huge = layout(fixtureHuge(), { viewport: { width: 1200, height: 800 } });
    assert.ok(huge.fitScale < 0.3, `для 500 пилюль fit меньше 0.3 (${huge.fitScale})`);
    assert.ok(huge.fitScale > 0.005 && huge.fitScale < 0.1, `fit ≈ 0.02…0.05 (${huge.fitScale})`);
    assert.equal(huge.minScale, Math.min(0.3, huge.fitScale), 'нижняя граница опускается до fit');
  });

  it('вырожденные случаи: пустой граф, пустая группа, свёрнутый шарик', () => {
    const empty = computeMiniGraphLayout({ centerId: CENTER, groups: [], pills: [] });
    assert.equal(empty.groups.length, 0);
    assert.equal(empty.nodes.length, 0);
    assert.equal(empty.edges.length, 0);
    assert.equal(empty.balls.length, 0);
    assert.ok(Number.isFinite(empty.bbox.width));
    assert.equal(empty.fitScale, 1);

    const emptyGroup = group({ key: 'empty|out', kind: 'single', links: [] });
    const emptyResult = layout({ groups: [emptyGroup], pills: [] });
    assert.equal(emptyResult.groups.length, 1);
    assert.equal(emptyResult.groups[0]?.members.length, 0);
    assert.ok((emptyResult.groups[0]?.endAngle ?? 0) > (emptyResult.groups[0]?.startAngle ?? 0));

    const base = fixtureForty();
    const expanded = layout(base);
    const collapsedFixture = {
      ...base,
      groups: base.groups.map((item) =>
        item.kind === 'ball' ? { ...item, collapsed: true } : item,
      ),
    };
    const collapsed = layout(collapsedFixture);
    const collapsedBall = collapsed.balls.find((ball) => ball.groupKey === 'pa|out');
    assert.ok(collapsedBall !== undefined);
    assert.equal(
      collapsed.nodes.filter((node) => node.groupKey === 'pa|out').length,
      0,
      'свёрнутый шарик не резервирует место под скрытые мысли',
    );
    assert.ok(collapsed.outerRadius <= expanded.outerRadius);
  });

  it('ручные позиции: id мысли двигает её, составной ключ важнее, шарик не тянет мысли', () => {
    const base = fixtureForty();
    const target = base.pills.find((pill) => pill.id === 'a-00');
    assert.ok(target !== undefined);
    const moved = layout(base, { manualPositions: { 'a-00': { x: 40, y: 80 } } });
    const node = moved.nodes.find((item) => item.id === 'a-00');
    assert.deepEqual({ x: node?.x, y: node?.y, manual: node?.manual }, { x: 40, y: 80, manual: true });

    const composite = layout(base, {
      manualPositions: {
        'pa|out|a-00': { x: 10, y: 20 },
        'a-00': { x: 40, y: 80 },
      },
    });
    const compositeNode = composite.nodes.find(
      (item) => item.groupKey === 'pa|out' && item.id === 'a-00',
    );
    assert.deepEqual(
      { x: compositeNode?.x, y: compositeNode?.y },
      { x: 10, y: 20 },
      'составной ключ property|direction + мысль важнее id',
    );

    const ballKey = miniGraphBallNodeId('pa|out');
    const ballMoved = layout(base, { manualPositions: { [ballKey]: { x: -5, y: 7 } } });
    const ball = ballMoved.balls.find((item) => item.groupKey === 'pa|out');
    assert.deepEqual({ x: ball?.x, y: ball?.y, manual: ball?.manual }, { x: -5, y: 7, manual: true });
    const member = ballMoved.nodes.find((item) => item.id === 'a-00');
    assert.equal(member?.manual, false, 'мысли шарика остаются на веере');
  });

  it('одна мысль — один узел: обе прямые линии приходят к общей пилюле', () => {
    // Круг 4: одна и та же мысль x в двух прямых свойствах — единственный
    // экземпляр пилюли. Обе линии идут к нему, а не к разным секторам.
    const edges = [link('l-1', CENTER, 'x'), link('l-2', CENTER, 'x')];
    const result = layout({
      groups: [
        group({ key: 'p-1|out', kind: 'single', links: [edges[0] as Link] }),
        group({ key: 'p-2|out', kind: 'single', links: [edges[1] as Link] }),
      ],
      pills: [
        { id: CENTER, title: 'Центр', width: 160, height: PILL_HEIGHT },
        ...pills(['x']),
      ],
    });
    const nodes = result.nodes.filter((item) => item.id === 'x');
    assert.equal(nodes.length, 1, 'мысль на графе в единственном экземпляре');
    const node = nodes[0]!;
    assert.equal(result.edges.length, 2, 'каждая прямая связь — своя линия');
    for (const edge of result.edges) {
      // Конец линии лежит на границе пилюли, сдвинутой на полосу пачки.
      const reach = Math.hypot(node.width / 2, node.height / 2) + Math.abs(edge.laneOffset) + 3;
      assert.ok(
        Math.hypot(edge.target.x - node.x, edge.target.y - node.y) <= reach,
        `линия ${edge.key} приходит к общей пилюле`,
      );
    }
    const lanes = result.edges.map((edge) => edge.laneOffset);
    assert.notEqual(lanes[0], lanes[1], 'параллельные прямые разведены по полосам');
    const [first, second] = result.edges;
    assert.ok(first !== undefined && second !== undefined);
    assert.ok(
      Math.hypot(first.source.x - second.source.x, first.source.y - second.source.y) > 1e-6 ||
        Math.hypot(first.target.x - second.target.x, first.target.y - second.target.y) > 1e-6,
      'линии геометрически не совпадают',
    );
  });

  it('на линиях шарика подписи нет, одиночная типизированная линия подписана', () => {
    const ballEdges = layout(fixtureForty()).edges.filter(
      (edge) => edge.groupKey === 'pa|out',
    );
    assert.ok(ballEdges.length > 0, 'у шарика есть видимые линии');
    for (const edge of ballEdges) {
      assert.equal(edge.label, null, `линия шарика без подписи: ${edge.key}`);
    }
    const single = layout(fixtureOne()).edges[0];
    assert.ok(single !== undefined);
    assert.notEqual(single.label, null, 'одиночная типизированная линия подписана');
  });

  it('видимость круга 4: скрытая мысль не получает узла и линий', () => {
    // x входит в два раскрытых шарика, но модель уже решила, что он скрыт
    // (нет прямых связей и все его шарики свёрнуты — вход `visible`).
    const result = layout(fixtureSharedBalls(), {
      visible: new Set(['c', 'e']),
    });
    assert.deepEqual(
      result.nodes.map((node) => node.id).sort(),
      ['c', 'e'],
      'скрытая мысль x не попадает в раскладку',
    );
    assert.equal(
      result.edges.filter((edge) => edge.thoughtId === 'x').length,
      0,
      'линий к скрытой мысли нет',
    );
    assert.equal(result.edges.length, 2, 'каждая раскрытая группа рисует линию к своей видимой мысли');
  });

  it('раскрытые шарики рисуют линии к общей пилюле, узел не дублируется', () => {
    const result = layout(fixtureSharedBalls(), {
      visible: new Set(['c', 'e', 'x']),
    });
    const xs = result.nodes.filter((node) => node.id === 'x');
    assert.equal(xs.length, 1, 'x — один узел, хотя входит в два шарика');
    const node = xs[0]!;
    const toX = result.edges.filter((edge) => edge.thoughtId === 'x');
    assert.equal(toX.length, 2, 'по линии от каждого раскрытого шарика');
    for (const edge of toX) {
      const ball = result.balls.find((item) => item.groupKey === edge.groupKey);
      assert.ok(ball !== undefined, `у линии ${edge.key} есть шарик своей группы`);
      assert.ok(
        Math.hypot(edge.source.x - ball.x, edge.source.y - ball.y) <
          MINI_GRAPH_BALL_DIAMETER / 2 + 3,
        `линия ${edge.key} начинается на кружке шарика`,
      );
      assert.ok(
        Math.hypot(edge.target.x - node.x, edge.target.y - node.y) <=
          Math.hypot(node.width / 2, node.height / 2) + Math.abs(edge.laneOffset) + 3,
        `линия ${edge.key} приходит к общей пилюле x`,
      );
    }
  });

  it('ребро центр↔шарик есть у развёрнутого шарика; у свёрнутого линий к мыслям нет', () => {
    const expanded = layout(fixtureOneBall(), {
      balls: [{ groupKey: 'p|out', label: 'Свойство', labelWidth: 80 }],
      ballEdges: [{ groupKey: 'p|out', fromCenter: true }],
    });
    assert.equal(expanded.ballEdges.length, 1, 'у развёрнутого шарика ребро к центру');
    assert.equal(expanded.edges.length, 2, 'линии к мыслям развёрнутого шарика остаются');
    const ball = expanded.balls[0]!;
    const tip = expanded.ballEdges[0]!.arrow[0] as MiniGraphPoint;
    assert.ok(
      Math.abs(
        Math.hypot(tip.x - ball.x, tip.y - ball.y) - MINI_GRAPH_BALL_DIAMETER / 2,
      ) <= 6,
      'стрелка ребра стоит у кружка шарика',
    );

    const base = fixtureOneBall();
    const collapsed = {
      ...base,
      groups: base.groups.map((item) => ({ ...item, collapsed: true })),
    };
    const folded = layout(collapsed, {
      balls: [{ groupKey: 'p|out', label: 'Свойство', labelWidth: 80 }],
      ballEdges: [{ groupKey: 'p|out', fromCenter: true }],
    });
    assert.equal(folded.ballEdges.length, 1, 'у свёрнутого ребро к центру тоже есть');
    assert.equal(folded.edges.length, 0, 'к свёрнутому шарику линий к мыслям нет');
    assert.equal(folded.nodes.length, 0, 'скрытые мысли не раскладываются');
  });

  it('сектор группы пропорционален содержимому', () => {
    const fixture = fixtureForty();
    const result = layout(fixture);
    const [ballA, ballB, structural] = result.groups;
    assert.ok(ballA !== undefined && ballB !== undefined && structural !== undefined);
    const span = (item: MiniGraphLayoutResult['groups'][number]): number =>
      item.endAngle - item.startAngle;
    // 20 против 10 мыслей одинаковой ширины — вдвое шире (плюс равные зазоры).
    const ratio = span(ballA) / span(ballB);
    assert.ok(ratio > 1.7 && ratio < 2.3, `20 мыслей ≈ вдвое шире 10 (${ratio.toFixed(2)})`);
  });

  it('геометрия ребра: обрезка по пилюле, стрелка у цели, подпись над серединой', () => {
    const source = { id: 'a', x: 0, y: 0, width: 100, height: 24 };
    const target = { id: 'b', x: 200, y: 0, width: 80, height: 24 };
    const geometry = buildMiniGraphEdgeGeometry(source, target, { hasLabel: true });
    assert.ok(geometry.source.x > 0 && geometry.source.x < 200, 'начало обрезано по источнику');
    assert.ok(geometry.target.x < 200 && geometry.target.x > geometry.source.x, 'конец обрезан по цели');
    const tip = geometry.arrow[0] as MiniGraphPoint;
    assert.ok(Math.abs(tip.x - geometry.target.x) <= 2.5, 'стрелка стоит у цели');
    assert.ok(geometry.label !== null && geometry.label.y < geometry.source.y, 'подпись над линией');
    assert.equal(
      buildMiniGraphEdgeGeometry(source, target, { hasLabel: false }).label,
      null,
      'связь без типа подписи не имеет',
    );
  });

  it('модуль чистый: без d3, DOM и i18n', () => {
    const source = fs.readFileSync(
      path.resolve(import.meta.dirname, '..', 'src', 'renderer', 'editor', 'mini-graph-layout.ts'),
      'utf8',
    );
    assert.doesNotMatch(source, /from\s+['"]d3[^'"]*['"]/, 'd3 не импортируется');
    assert.doesNotMatch(source, /from\s+['"][^'"]*lib\/i18n[^'"]*['"]/, 'i18n не импортируется');
    assert.doesNotMatch(source, /\bdocument\.|\bwindow\./, 'DOM не читается');
    assert.match(
      source,
      /import type \{[^}]*MiniGraphGroup[^}]*\} from '\.\/mini-graph-model\.js'/,
      'модель T1 подключается только как тип (i18n не тянется в рантайм)',
    );
  });
});
