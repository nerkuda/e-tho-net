/**
 * Юнит-тесты чистой модели локального графа (задача 6811d5e7; модель шариков и
 * полная загрузка — T1 тех.проекта 32e63179, задача 608c9f2f).
 *
 * Проверяют правила без DOM и d3: направление стрелки/тултипа по фактическому
 * ребру, эффективное оформление линии, полосы встречных рёбер, группировку по
 * строкам свойств карточки центра (шарик = 2+ живых связи, структурные не
 * сворачиваются, fallback не теряет ребро), свёрнутость и уникальные счётчики,
 * инвариант покрытия рёбер, полную пагинацию/резолв и явный перечень событий
 * пересборки. Независимость от отборов проверяется структурно в
 * `editor-mini-graph.test.ts` (источник данных).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { Link, LinkType, ThoughtLinksGrouped, ThoughtRef } from '@etn/shared';

import {
  EDGE_LANE_GAP,
  GRAPH_LINK_FIELDS,
  GRAPH_VISIBILITY_DEFAULTS,
  TRASHED_EDGE_DASH,
  untypedLinkLabel,
  assignParallelLanes,
  ballBadgeCount,
  ballTooltip,
  buildMiniGraphModel,
  ballCenterEdge,
  collectAllPages,
  edgeTooltip,
  edgeTypeName,
  flattenThoughtLinks,
  graphEventAffects,
  graphStatEntries,
  isLinkPropertyRow,
  isLinkVisible,
  isThoughtVisible,
  isTrashedEdge,
  linkChangeAffectsGraph,
  linkPatchAffectsGraph,
  loadAllNeighbours,
  neutralEdgeVisual,
  orientLink,
  resolveAllInBatches,
  resolveEdgeVisual,
  resolveGraphVisibility,
  shiftEdgeByLane,
  thoughtChangesAffectGraph,
  type GraphPropertyRow,
  type GraphSide,
  type MiniGraphInput,
} from '../src/renderer/editor/mini-graph-model.js';

const CENTER = 'thought-center';
const OTHER = 'thought-other';
const THIRD = 'thought-third';
const HIDDEN = 'thought-hidden';

function link(over: Partial<Link> = {}): Link {
  return {
    id: over.id ?? `link-${Math.random().toString(36).slice(2)}`,
    source_id: over.source_id ?? CENTER,
    target_id: over.target_id ?? OTHER,
    type_id: over.type_id ?? null,
    color: over.color ?? null,
    style: over.style ?? null,
    width: over.width ?? null,
    active: over.active ?? true,
    marked_for_deletion: over.marked_for_deletion ?? false,
    marked_for_deletion_at: null,
    marked_for_deletion_by: null,
    version: 1,
    created_at: '2026-09-20T00:00:00.000Z',
    updated_at: '2026-09-20T00:00:00.000Z',
  };
}

function linkType(over: Partial<LinkType> = {}): LinkType {
  return {
    id: over.id ?? 'type-1',
    name_forward: over.name_forward ?? 'включает',
    name_reverse: over.name_reverse ?? 'входит в',
    parent_id: over.parent_id ?? null,
    is_root: over.is_root ?? false,
    color: over.color ?? null,
    style: over.style ?? null,
    width: over.width ?? null,
    description: over.description ?? null,
    version: 1,
    created_at: '2026-09-20T00:00:00.000Z',
    updated_at: '2026-09-20T00:00:00.000Z',
    created_by: 'user-1',
  };
}

/** Строка свойства-связи карточки центра. */
function propRow(over: {
  property_id?: string;
  property_name?: string;
  direction?: GraphSide;
  link_type_id?: string | null;
  link_ids?: readonly string[];
}): GraphPropertyRow {
  return {
    property_id: over.property_id ?? 'prop-1',
    property_name: over.property_name ?? 'Включает',
    direction: over.direction ?? 'out',
    link_type_id: over.link_type_id ?? null,
    values: (over.link_ids ?? []).map((link_id) => ({ link_id })),
  };
}

function build(over: Partial<MiniGraphInput> = {}) {
  return buildMiniGraphModel({
    centerId: CENTER,
    properties: [],
    neighbours: [],
    links: [],
    linkTypes: [],
    ...over,
  });
}

/** Мысль-ссылка для ответа `links.listByThought`. */
function ref(id: string): ThoughtRef {
  return {
    id,
    title: id,
    type_id: null,
    icon: null,
    icon_kind: 'emoji',
    icon_attachment_id: null,
    active: true,
    marked_for_deletion: false,
    fg_color: null,
    bg_color: null,
    font_bold: null,
    font_italic: null,
    font_underline: null,
    font_strike: null,
  };
}

describe('mini-graph-model — направление и тултип ребра (п.1/3)', () => {
  it('ориентирует ребро по фактическому направлению связи, а не «от центра»', () => {
    const outgoing = orientLink(link({ source_id: CENTER, target_id: OTHER }), CENTER);
    assert.equal(outgoing.fromCenter, true);
    assert.equal(outgoing.sourceId, CENTER);
    assert.equal(outgoing.targetId, OTHER);

    const incoming = orientLink(link({ source_id: OTHER, target_id: CENTER }), CENTER);
    assert.equal(incoming.fromCenter, false);
    assert.equal(incoming.sourceId, OTHER);
    assert.equal(incoming.targetId, CENTER);
  });

  it('выбирает прямое/обратное имя типа по направлению source → target', () => {
    const type = linkType({ name_forward: 'содержит', name_reverse: 'содержится в' });
    assert.equal(edgeTypeName(type, true), 'содержит');
    assert.equal(edgeTypeName(type, false), 'содержится в');
    assert.equal(edgeTypeName(undefined, true), '', 'untyped link has no type name');
  });

  it('тултип: «<тип>: <источник> -> <назначение>», без типа — слово «связь»', () => {
    assert.equal(edgeTooltip('включает', 'Работа', 'Задача'), 'включает: Работа -> Задача');
    assert.equal(edgeTooltip('', 'Работа', 'Задача'), 'связь: Работа -> Задача');
    assert.equal(untypedLinkLabel(), 'связь');
    const inc = orientLink(link({ source_id: OTHER, target_id: CENTER }), CENTER);
    const text = edgeTooltip('включает', 'Сосед', 'Центр');
    assert.equal(inc.sourceId, OTHER);
    assert.equal(text, 'включает: Сосед -> Центр');
  });

  it('помеченное на удаление ребро помечается в тултипе «(в корзине)» (355319d4)', () => {
    assert.equal(
      edgeTooltip('включает', 'Работа', 'Задача', true),
      'включает: Работа -> Задача (в корзине)',
    );
    assert.equal(
      edgeTooltip('', 'Работа', 'Задача', true),
      'связь: Работа -> Задача (в корзине)',
    );
    assert.equal(edgeTooltip('включает', 'Работа', 'Задача', false), 'включает: Работа -> Задача');
  });
});

describe('mini-graph-model — ребро в корзине (ошибка 355319d4)', () => {
  it('isTrashedEdge различает помеченное ребро и ребро без записи связи', () => {
    assert.equal(isTrashedEdge(link({ marked_for_deletion: true })), true);
    assert.equal(isTrashedEdge(link({ marked_for_deletion: false })), false);
    assert.equal(isTrashedEdge(null), false);
  });

  it('оформление помеченного ребра — всегда приглушённый пунктир', () => {
    const type = linkType({ id: 't-solid', color: '#3366ff', style: 'solid', width: 3 });
    const visual = resolveEdgeVisual(
      [type],
      link({ type_id: 't-solid', marked_for_deletion: true }),
    );
    assert.equal(visual.dash, TRASHED_EDGE_DASH);
    assert.equal(visual.color, '#3366ff');
    assert.equal(visual.width, 3);
  });
});

describe('mini-graph-model — пачка параллельных рёбер (ошибка 6452c840, круг 4)', () => {
  it('одиночная связь остаётся на центральной полосе', () => {
    const lanes = assignParallelLanes([{ key: 'l1', sourceId: CENTER, targetId: OTHER }]);
    assert.equal(lanes.get('l1'), 0);
  });

  it('встречные связи одной пары уходят на РАЗНЫЕ полосы', () => {
    const lanes = assignParallelLanes([
      { key: 'out', sourceId: CENTER, targetId: OTHER },
      { key: 'in', sourceId: OTHER, targetId: CENTER },
    ]);
    const out = lanes.get('out')!;
    const inc = lanes.get('in')!;
    assert.notEqual(out, inc);
    assert.equal(out, -inc);
    assert.equal(Math.abs(out), EDGE_LANE_GAP / 2);
  });

  it('все связи одной пары (в т.ч. одного направления) идут рядом, каждая своей полосой', () => {
    const lanes = assignParallelLanes([
      { key: 'a', sourceId: CENTER, targetId: OTHER },
      { key: 'b', sourceId: CENTER, targetId: OTHER },
      { key: 'c', sourceId: OTHER, targetId: CENTER },
    ]);
    assert.deepEqual(
      ['a', 'b', 'c'].map((key) => lanes.get(key)),
      [-EDGE_LANE_GAP, 0, EDGE_LANE_GAP],
      'три линии пачки — три различимые полосы подряд (круг 4)',
    );
  });

  it('shiftEdgeByLane уводит встречные линии в противоположные стороны', () => {
    const forward = shiftEdgeByLane({ x: 0, y: 0 }, { x: 100, y: 0 }, CENTER, OTHER, -6);
    const backward = shiftEdgeByLane({ x: 100, y: 0 }, { x: 0, y: 0 }, OTHER, CENTER, 6);
    assert.equal(forward.a.y, -6);
    assert.equal(forward.b.y, -6);
    assert.equal(backward.a.y, 6);
    assert.equal(backward.b.y, 6);
    assert.equal(forward.b.x - forward.a.x, 100);
  });
});

describe('mini-graph-model — оформление линии из типа связи (п.4)', () => {
  it('берёт цвет/штрих/толщину типа связи', () => {
    const type = linkType({ id: 't-colored', color: '#3366ff', style: 'dashed', width: 3 });
    const visual = resolveEdgeVisual([type], link({ type_id: 't-colored' }));
    assert.deepEqual(visual, { color: '#3366ff', dash: '6 4', width: 3 });
  });

  it('наследует незаданные поля по цепочке предков (L21)', () => {
    const parent = linkType({ id: 't-parent', color: '#111111', width: 4 });
    const child = linkType({ id: 't-child', parent_id: 't-parent', color: '#222222', width: null });
    const visual = resolveEdgeVisual([parent, child], link({ type_id: 't-child' }));
    assert.equal(visual.color, '#222222');
    assert.equal(visual.width, 4);
  });

  it('собственное переопределение связи сильнее настроек типа', () => {
    const type = linkType({ id: 't-x', color: '#000000', width: 1, style: 'solid' });
    const visual = resolveEdgeVisual(
      [type],
      link({ type_id: 't-x', color: '#ff0000', style: 'dotted', width: 5 }),
    );
    assert.deepEqual(visual, { color: '#ff0000', dash: '2 4', width: 5 });
  });

  it('связь БЕЗ типа получает нейтральное оформление', () => {
    const root = linkType({ id: 't-root', is_root: true, color: '#abcdef', width: 7 });
    const visual = resolveEdgeVisual([root], link({ type_id: null }));
    assert.deepEqual(visual, neutralEdgeVisual());
    assert.equal(visual.color, null);
    assert.equal(visual.dash, 'none');
    assert.equal(visual.width, 1);
  });
});

describe('mini-graph-model — шарики по строкам свойств карточки (T1, 608c9f2f)', () => {
  const type = linkType({ id: 't-1', name_forward: 'включает', name_reverse: 'входит в' });

  /** n живых рёбер одного типа: по умолчанию центр → OTHER. */
  const outgoing = (
    n: number,
    typeId: string | null = type.id,
    prefix = 'out',
    target = OTHER,
  ): Link[] =>
    Array.from({ length: n }, (_, i) =>
      link({ id: `${prefix}${i}`, source_id: CENTER, target_id: target, type_id: typeId }),
    );

  /** n живых рёбер встречного направления: OTHER → центр. */
  const incoming = (n: number, typeId: string | null = type.id, prefix = 'in'): Link[] =>
    Array.from({ length: n }, (_, i) =>
      link({ id: `${prefix}${i}`, source_id: OTHER, target_id: CENTER, type_id: typeId }),
    );

  it('порог 2: две живые связи — шарик, одна — одиночная линия', () => {
    const two = outgoing(2);
    const ball = build({
      properties: [propRow({ property_id: 'p-ball', link_type_id: type.id, link_ids: two.map((l) => l.id) })],
      links: two,
      linkTypes: [type],
    });
    assert.equal(ball.balls.length, 1);
    assert.equal(ball.balls[0]!.kind, 'ball');
    assert.equal(ball.balls[0]!.liveLinks, 2);
    assert.equal(ball.lines.length, 0);
    assert.deepEqual(ball.balls[0]!.thoughtIds, [OTHER]);
    assert.equal(ball.coverage.ok, true);

    const one = outgoing(1, type.id, 'one');
    const single = build({
      properties: [propRow({ property_id: 'p-one', link_type_id: type.id, link_ids: one.map((l) => l.id) })],
      links: one,
      linkTypes: [type],
    });
    assert.equal(single.balls.length, 0);
    assert.equal(single.groups[0]!.kind, 'single');
    assert.equal(single.lines.length, 1);
    assert.equal(single.lines[0]!.label, 'Включает', 'подпись стороны — property_name строки');
  });

  it('структурные связи не сворачиваются никогда — даже при 10+', () => {
    const parents = outgoing(10, null, 'p');
    const model = build({
      properties: [
        propRow({
          property_id: 'p-parents',
          property_name: 'Родители',
          direction: 'out',
          link_type_id: null,
          link_ids: parents.map((l) => l.id),
        }),
      ],
      links: parents,
    });
    assert.equal(model.balls.length, 0);
    assert.equal(model.structural.length, 1);
    assert.equal(model.lines.length, 10);
    for (const line of model.lines) assert.equal(line.label, '', 'структурные линии без подписи');
    assert.equal(model.coverage.ok, true);
  });

  it('встречные связи: каждая сторона — своя строка и своя группа', () => {
    // Симметричное имя типа: обе строки называются одинаково, поэтому к
    // подписям добавляется сторона (R1, be3371e9).
    const symmetric = linkType({ id: 't-sym', name_forward: 'см. также', name_reverse: 'см. также' });
    const out = outgoing(2, symmetric.id, 'o');
    const inc = incoming(1, symmetric.id, 'i');
    const model = build({
      properties: [
        propRow({ property_id: 'p-out', property_name: 'см. также', link_type_id: symmetric.id, link_ids: out.map((l) => l.id) }),
        propRow({ property_id: 'p-in', property_name: 'см. также', direction: 'in', link_type_id: symmetric.id, link_ids: inc.map((l) => l.id) }),
      ],
      links: [...out, ...inc],
      linkTypes: [symmetric],
    });
    assert.equal(model.balls.length, 1, '2 исходящих — шарик');
    assert.equal(model.balls[0]!.label, 'см. также (исходящие)');
    const incomingGroup = model.groups.find((group) => group.direction === 'in')!;
    assert.equal(incomingGroup.kind, 'single', '1 входящая — одиночная линия');
    assert.equal(incomingGroup.label, 'см. также (входящие)');
    assert.equal(model.lines.length, 1);
    assert.equal(model.lines[0]!.label, 'см. также (входящие)');
  });

  it('две встречные связи к одной мысли — две одиночные линии, не шарик (S4: правило (а))', () => {
    const out = outgoing(1, type.id, 'oo');
    const inc = incoming(1, type.id, 'ii');
    const model = build({
      properties: [
        propRow({ property_id: 'p-out', link_type_id: type.id, link_ids: out.map((l) => l.id) }),
        propRow({ property_id: 'p-in', direction: 'in', link_type_id: type.id, link_ids: inc.map((l) => l.id) }),
      ],
      links: [...out, ...inc],
      linkTypes: [type],
    });
    assert.equal(model.balls.length, 0);
    assert.equal(model.lines.length, 2);
    assert.deepEqual(
      model.lines.map((line) => line.groupKey).sort(),
      ['p-in|in', 'p-out|out'],
    );
    assert.equal(model.coverage.ok, true);
  });

  it('мысль в двух свойствах показывается в двух шариках', () => {
    const cLinks = [
      link({ id: 'c1', source_id: CENTER, target_id: 'X', type_id: type.id }),
      link({ id: 'c2', source_id: CENTER, target_id: OTHER, type_id: type.id }),
    ];
    const eLinks = [
      link({ id: 'e1', source_id: CENTER, target_id: 'X', type_id: type.id }),
      link({ id: 'e2', source_id: CENTER, target_id: THIRD, type_id: type.id }),
    ];
    const model = build({
      properties: [
        propRow({ property_id: 'p-c', property_name: 'C', link_type_id: type.id, link_ids: cLinks.map((l) => l.id) }),
        propRow({ property_id: 'p-e', property_name: 'E', link_type_id: type.id, link_ids: eLinks.map((l) => l.id) }),
      ],
      links: [...cLinks, ...eLinks],
      linkTypes: [type],
    });
    assert.equal(model.balls.length, 2);
    assert.deepEqual(model.balls[0]!.thoughtIds, ['X', OTHER]);
    assert.deepEqual(model.balls[1]!.thoughtIds, ['X', THIRD]);
    assert.equal(model.stats.neighbours, 3, 'X уникальна в счётчике соседей');
  });

  it('одна мысль в двух свёрнутых шариках — счётчик шапки +1, не +2', () => {
    const cLinks = [
      link({ id: 'c1', source_id: CENTER, target_id: 'X', type_id: type.id }),
      link({ id: 'c2', source_id: CENTER, target_id: OTHER, type_id: type.id }),
    ];
    const eLinks = [
      link({ id: 'e1', source_id: CENTER, target_id: 'X', type_id: type.id }),
      link({ id: 'e2', source_id: CENTER, target_id: THIRD, type_id: type.id }),
    ];
    const model = build({
      properties: [
        propRow({ property_id: 'p-c', property_name: 'C', link_type_id: type.id, link_ids: cLinks.map((l) => l.id) }),
        propRow({ property_id: 'p-e', property_name: 'E', link_type_id: type.id, link_ids: eLinks.map((l) => l.id) }),
      ],
      links: [...cLinks, ...eLinks],
      linkTypes: [type],
      collapsed: new Set(['p-c|out', 'p-e|out']),
    });
    assert.deepEqual(model.collapsedKeys.sort(), ['p-c|out', 'p-e|out']);
    assert.deepEqual(model.balls[0]!.hiddenThoughtIds, ['X', OTHER]);
    assert.deepEqual(model.balls[1]!.hiddenThoughtIds, ['X', THIRD]);
    assert.equal(
      model.stats.hiddenThoughts,
      3,
      'X, OTHER, THIRD уникальны — X из двух шариков считается один раз',
    );
  });

  it('мысль, видимая через другое развёрнутое свойство, не скрывается и не входит в число шарика', () => {
    const cLinks = [
      link({ id: 'c1', source_id: CENTER, target_id: 'X', type_id: type.id }),
      link({ id: 'c2', source_id: CENTER, target_id: OTHER, type_id: type.id }),
    ];
    const eLinks = [
      link({ id: 'e1', source_id: CENTER, target_id: 'X', type_id: type.id }),
      link({ id: 'e2', source_id: CENTER, target_id: THIRD, type_id: type.id }),
    ];
    const model = build({
      properties: [
        propRow({ property_id: 'p-c', property_name: 'C', link_type_id: type.id, link_ids: cLinks.map((l) => l.id) }),
        propRow({ property_id: 'p-e', property_name: 'E', link_type_id: type.id, link_ids: eLinks.map((l) => l.id) }),
      ],
      links: [...cLinks, ...eLinks],
      linkTypes: [type],
      collapsed: new Set(['p-c|out']),
    });
    const c = model.balls.find((ball) => ball.propertyId === 'p-c')!;
    assert.deepEqual(c.hiddenThoughtIds, [OTHER], 'X видна через развёрнутый E — скрыта только OTHER');
    assert.equal(model.stats.hiddenThoughts, 1);
    assert.equal(model.balls.find((ball) => ball.propertyId === 'p-e')!.collapsed, false);
  });

  it('fallback без строки свойства: группа по (тип, сторона), ребро не теряется', () => {
    const two = outgoing(2, 't-orphan', 'f');
    const model = build({ links: two, linkTypes: [linkType({ id: 't-orphan' })] });
    assert.equal(model.groups.length, 1);
    assert.equal(model.groups[0]!.fallback, true);
    assert.equal(model.groups[0]!.kind, 'ball');
    assert.equal(model.groups[0]!.key, 'type:t-orphan|out');
    assert.equal(model.groups[0]!.label, 'включает');
    assert.equal(model.coverage.ok, true);

    const one = outgoing(1, 't-orphan', 'single');
    const single = build({ links: one, linkTypes: [linkType({ id: 't-orphan' })] });
    assert.equal(single.balls.length, 0);
    assert.equal(single.lines.length, 1);
    assert.equal(single.lines[0]!.label, 'включает');
    assert.equal(single.lines[0]!.groupKey, 'type:t-orphan|out');
  });

  it('совпадающие fallback-подписи различаются стороной (симметричное имя типа)', () => {
    const symmetric = linkType({ id: 't-sym', name_forward: 'связано с', name_reverse: 'связано с' });
    const out = outgoing(1, symmetric.id, 'fo');
    const inc = incoming(1, symmetric.id, 'fi');
    const model = build({ links: [...out, ...inc], linkTypes: [symmetric] });
    assert.equal(model.groups.length, 2);
    const labels = model.lines.map((line) => line.label).sort();
    assert.deepEqual(labels, ['связано с (входящие)', 'связано с (исходящие)']);
  });

  it('рёбра из корзины достаиваются к строке по (тип, сторона)', () => {
    // Значения строки приходят только для живых рёбер; помеченное ребро в
    // корзине сервер не отдаёт, но граф его показывает — оно должно попасть
    // в свою строку, а не в fallback.
    const live = outgoing(2, type.id, 'lv');
    const trashed = link({
      id: 'tr',
      type_id: type.id,
      marked_for_deletion: true,
    });
    const model = build({
      properties: [propRow({ property_id: 'p', link_type_id: type.id, link_ids: live.map((l) => l.id) })],
      links: [...live, trashed],
      linkTypes: [type],
    });
    assert.equal(model.balls.length, 1);
    assert.equal(model.balls[0]!.links.length, 3);
    assert.equal(model.balls[0]!.liveLinks, 2);
    assert.equal(model.balls[0]!.trashedLinks, 1);
    assert.equal(model.groups.filter((group) => group.fallback).length, 0);
    assert.equal(model.coverage.ok, true);
  });

  it('1 активная + 1 неактивная связь — линия, не шарик; неактивная исключена', () => {
    // Живая связь = `active === true` и не в корзине (постановка T1, круг 2).
    // Неактивную связь карточка скрывает по умолчанию, поэтому модель её не
    // показывает и не считает в пороге шарика; остаётся одна живая — линия.
    const active = link({ id: 'active', type_id: type.id });
    const inactive = link({
      id: 'inactive',
      target_id: THIRD,
      type_id: type.id,
      active: false,
    });
    const model = build({
      properties: [
        propRow({
          property_id: 'p-mixed',
          link_type_id: type.id,
          link_ids: [active.id, inactive.id],
        }),
      ],
      links: [active, inactive],
      linkTypes: [type],
    });
    assert.equal(model.balls.length, 0, 'одна живая связь не образует шарик');
    assert.equal(model.groups.length, 1);
    assert.equal(model.groups[0]!.kind, 'single');
    assert.equal(model.groups[0]!.liveLinks, 1);
    assert.deepEqual(
      model.groups[0]!.links.map((item) => item.id),
      ['active'],
      'неактивная связь в модель не попадает',
    );
    assert.equal(model.lines.length, 1);
    assert.equal(model.lines[0]!.thoughtId, OTHER);
    assert.equal(model.stats.neighbours, 1, 'мысль неактивной связи не в счётчике');
    assert.equal(model.coverage.total, 1, 'покрытие считает только показанные живые рёбра');
    assert.equal(model.coverage.ok, true);
  });

  it('окончательное удаление связи убирает пустой шарик, purge мысли уменьшает оба счётчика (S6)', () => {
    const two = outgoing(2, type.id, 'pg');
    const rows = (linkIds: readonly string[]) => [
      propRow({ property_id: 'p-pg', property_name: 'P', link_type_id: type.id, link_ids: linkIds }),
    ];
    const before = build({
      properties: rows(two.map((item) => item.id)),
      links: two,
      linkTypes: [type],
      collapsed: new Set(['p-pg|out']),
    });
    assert.equal(before.balls.length, 1, 'две живые связи — шарик');
    assert.equal(before.stats.neighbours, 1);

    // Окончательно удалена одна связь: шарик с одной живой связью — линия,
    // ключ исчезнувшего шарика не остаётся в модели.
    const one = build({
      properties: rows([two[0]!.id]),
      links: [two[0]!],
      linkTypes: [type],
      collapsed: new Set(['p-pg|out']),
    });
    assert.equal(one.balls.length, 0);
    assert.equal(one.lines.length, 1);
    assert.deepEqual(one.collapsedKeys, [], 'свёрнутость исчезнувшего шарика не держится');

    // Удалена последняя связь вместе с соседом (purge мысли): ни групп, ни
    // мыслей, ни связей — оба счётчика уменьшились.
    const gone = build({
      properties: rows([]),
      links: [],
      linkTypes: [type],
      collapsed: new Set(['p-pg|out']),
    });
    assert.deepEqual(gone.groups, []);
    assert.deepEqual(gone.lines, []);
    assert.deepEqual(gone.stats, { neighbours: 0, hiddenThoughts: 0 });
    assert.equal(gone.coverage.total, 0);
  });

  it('пустой вход: ни групп, ни линий, нулевые счётчики, покрытие пустое', () => {
    const model = build();
    assert.deepEqual(model.groups, []);
    assert.deepEqual(model.balls, []);
    assert.deepEqual(model.structural, []);
    assert.deepEqual(model.lines, []);
    assert.deepEqual(model.stats, { neighbours: 0, hiddenThoughts: 0 });
    assert.deepEqual(model.coverage, {
      total: 0,
      placed: 0,
      missing: [],
      duplicates: [],
      ok: true,
    });
  });

  it('покрытие: каждое ребро мысли ровно в одной группе, посторонние рёбра не в счёте', () => {
    const a = outgoing(2, type.id, 'a');
    const b = incoming(1, type.id, 'b');
    const orphan = outgoing(1, 't-orphan', 'o');
    const foreign = link({ id: 'foreign', source_id: OTHER, target_id: THIRD, type_id: type.id });
    const model = build({
      properties: [
        propRow({ property_id: 'p-a', property_name: 'A', link_type_id: type.id, link_ids: a.map((l) => l.id) }),
        propRow({ property_id: 'p-b', property_name: 'B', direction: 'in', link_type_id: type.id, link_ids: b.map((l) => l.id) }),
      ],
      links: [...a, ...b, ...orphan, foreign],
      linkTypes: [type, linkType({ id: 't-orphan' })],
    });
    assert.equal(model.coverage.total, 4, 'foreign-ребро не принадлежит центру');
    assert.equal(model.coverage.placed, 4);
    assert.equal(model.coverage.ok, true);
    assert.deepEqual(model.coverage.missing, []);
    assert.deepEqual(model.coverage.duplicates, []);
    assert.equal(model.balls.length, 1);
    assert.equal(model.lines.length, 2, 'входящая строка + fallback-линия');
  });

  it('подсказка шарика: имя, число мыслей и число живых связей', () => {
    const links = [
      ...outgoing(2, type.id, 't', 'X'),
      link({ id: 't2', source_id: CENTER, target_id: OTHER, type_id: type.id }),
    ];
    const rows = [propRow({ property_id: 'p', property_name: 'Связи', link_type_id: type.id, link_ids: links.map((l) => l.id) })];
    const expanded = build({ properties: rows, links, linkTypes: [type] });
    assert.equal(
      ballTooltip(expanded.balls[0]!),
      'Шарик «Связи»: мыслей — 2, живых связей — 3. Нажмите, чтобы свернуть или развернуть.',
    );
    const collapsed = build({
      properties: rows,
      links,
      linkTypes: [type],
      collapsed: new Set(['p|out']),
    });
    assert.equal(
      ballTooltip(collapsed.balls[0]!),
      'Шарик «Связи»: мыслей — 2, живых связей — 3. Нажмите, чтобы свернуть или развернуть.',
    );
  });

  it('подсказка шарика стабильна: число мыслей группы и живых связей не зависят от видимости', () => {
    // Свёрнутый C содержит X и OTHER, но X видна через развёрнутый E.
    // Подсказка называет мысли ШАРИКА (2) и его живые связи (2), а не число
    // скрытых: число на бейдже — живые связи (решение 10.12.2026).
    const cLinks = [
      link({ id: 'pc1', source_id: CENTER, target_id: 'X', type_id: type.id }),
      link({ id: 'pc2', source_id: CENTER, target_id: OTHER, type_id: type.id }),
    ];
    const eLinks = [
      link({ id: 'pe1', source_id: CENTER, target_id: 'X', type_id: type.id }),
      link({ id: 'pe2', source_id: CENTER, target_id: THIRD, type_id: type.id }),
    ];
    const model = build({
      properties: [
        propRow({ property_id: 'p-c', property_name: 'C', link_type_id: type.id, link_ids: cLinks.map((l) => l.id) }),
        propRow({ property_id: 'p-e', property_name: 'E', link_type_id: type.id, link_ids: eLinks.map((l) => l.id) }),
      ],
      links: [...cLinks, ...eLinks],
      linkTypes: [type],
      collapsed: new Set(['p-c|out']),
    });
    const ball = model.balls.find((group) => group.key === 'p-c|out')!;
    assert.deepEqual(ball.thoughtIds, ['X', OTHER], 'все мысли шарика');
    assert.deepEqual(ball.hiddenThoughtIds, [OTHER], 'X видна через развёрнутый E');
    assert.equal(
      ballTooltip(ball),
      'Шарик «C»: мыслей — 2, живых связей — 2. Нажмите, чтобы свернуть или развернуть.',
      'подсказка называет мысли шарика и живые связи, а не скрытых',
    );
    assert.equal(ballBadgeCount(ball), 2, 'бейдж считает живые связи свойства');
  });

  it('число в свёрнутом шарике — живые связи, а не скрытые мысли (решение 10.12.2026)', () => {
    // Обе мысли шарика C видны ещё и структурной строкой «Потомки»:
    // hiddenThoughtIds пуст — прежний бейдж показал бы 0 при живых связях.
    const ballLinks = [
      link({ id: 'bl1', source_id: CENTER, target_id: 'X', type_id: type.id }),
      link({ id: 'bl2', source_id: CENTER, target_id: OTHER, type_id: type.id }),
    ];
    const structural = [
      link({ id: 'st1', source_id: CENTER, target_id: 'X', type_id: null }),
      link({ id: 'st2', source_id: CENTER, target_id: OTHER, type_id: null }),
    ];
    const visibleElsewhere = build({
      properties: [
        propRow({
          property_id: 'p-c',
          property_name: 'C',
          link_type_id: type.id,
          link_ids: ballLinks.map((l) => l.id),
        }),
        propRow({
          property_id: 'p-children',
          property_name: 'Потомки',
          link_type_id: null,
          link_ids: structural.map((l) => l.id),
        }),
      ],
      links: [...ballLinks, ...structural],
      linkTypes: [type],
      collapsed: new Set(['p-c|out']),
    });
    const ball = visibleElsewhere.balls[0]!;
    assert.deepEqual(ball.hiddenThoughtIds, [], 'обе мысли видны структурной строкой');
    assert.equal(ball.liveLinks, 2);
    assert.equal(ballBadgeCount(ball), 2, 'бейдж 2 при нуле скрытых мыслей — баг «0» закрыт');

    // Помеченное на удаление ребро на графе есть (метка корзины), но живым
    // не считается: бейдж и подсказка называют 2, а не 3.
    const trashed = link({
      id: 'bl-trash',
      source_id: CENTER,
      target_id: THIRD,
      type_id: type.id,
      marked_for_deletion: true,
    });
    const withTrash = build({
      properties: [
        propRow({
          property_id: 'p-c',
          property_name: 'C',
          link_type_id: type.id,
          link_ids: ballLinks.map((l) => l.id),
        }),
      ],
      links: [...ballLinks, trashed],
      linkTypes: [type],
      collapsed: new Set(['p-c|out']),
    });
    const withTrashBall = withTrash.balls[0]!;
    assert.equal(withTrashBall.links.length, 3, 'ребро из корзины остаётся в группе');
    assert.equal(withTrashBall.liveLinks, 2);
    assert.equal(ballBadgeCount(withTrashBall), 2, 'ребро в корзине не входит в число на шарике');
    assert.equal(
      ballTooltip(withTrashBall),
      'Шарик «C»: мыслей — 3, живых связей — 2. Нажмите, чтобы свернуть или развернуть.',
      'подсказка называет те же живые связи, что и бейдж',
    );
  });

  it('ребро-узел «центр ↔ шарик» видно всегда; направление по стороне свойства', () => {
    const outLinks = outgoing(2);
    const out = build({
      properties: [
        propRow({ property_id: 'p-out', link_type_id: type.id, link_ids: outLinks.map((l) => l.id) }),
      ],
      links: outLinks,
      linkTypes: [type],
    });
    assert.deepEqual(
      ballCenterEdge(out.balls[0]!),
      { fromCenter: true },
      'развёрнутый шарик линию не прячет (круг 4): сторона out — стрелка на шарике',
    );
    assert.deepEqual(
      ballCenterEdge({ ...out.balls[0]!, collapsed: true }),
      { fromCenter: true },
      'свёрнутый шарик — та же линия и та же сторона',
    );

    const inLinks = incoming(2);
    const incomingModel = build({
      properties: [
        propRow({
          property_id: 'p-in',
          direction: 'in',
          link_type_id: type.id,
          link_ids: inLinks.map((l) => l.id),
        }),
      ],
      links: inLinks,
      linkTypes: [type],
    });
    assert.deepEqual(
      ballCenterEdge({ ...incomingModel.balls[0]!, collapsed: true }),
      { fromCenter: false },
      'сторона in — стрелка у центра (шарик → центр)',
    );

    const singleLinks = outgoing(1, type.id, 'single');
    const single = build({
      properties: [
        propRow({ property_id: 'p-one', link_type_id: type.id, link_ids: ['single0'] }),
      ],
      links: singleLinks,
      linkTypes: [type],
    });
    assert.equal(
      ballCenterEdge({ ...single.groups[0]!, collapsed: true }),
      null,
      'одиночная строка — линия, а не ребро-узел',
    );
  });

  it('шапка: «Соседей» всегда, «Скрыто мыслей» только при ненулевом значении', () => {
    const rows = [propRow({ property_id: 'p', link_type_id: type.id, link_ids: ['l1', 'l2'] })];
    const links = [link({ id: 'l1', type_id: type.id }), link({ id: 'l2', type_id: type.id, target_id: THIRD })];
    const expanded = build({ properties: rows, links, linkTypes: [type] });
    assert.deepEqual(
      graphStatEntries(expanded.stats).map((entry) => entry.text),
      ['Соседей: 2'],
    );
    const collapsed = build({
      properties: rows,
      links,
      linkTypes: [type],
      collapsed: new Set(['p|out']),
    });
    assert.deepEqual(
      graphStatEntries(collapsed.stats).map((entry) => entry.text),
      ['Соседей: 2', 'Скрыто мыслей: 2'],
    );
    const entries = graphStatEntries(collapsed.stats);
    assert.ok(entries[1]!.tooltip.length > 40, 'у счётчика есть объяснение');
    assert.ok(!entries[1]!.tooltip.includes('массов'), 'старая механика чипов не упоминается');
  });

  it('isLinkPropertyRow принимает только свойства-связи со values', () => {
    const row = propRow({ link_ids: ['l1'] });
    assert.equal(isLinkPropertyRow({ ...row, value_type: 'link' }), true);
    assert.equal(isLinkPropertyRow({ ...row, value_type: 'text' }), false);
    assert.equal(isLinkPropertyRow({ ...row, direction: 'both' }), false);
    assert.equal(isLinkPropertyRow({ ...row, value_type: 'link', values: undefined }), false);
    assert.equal(isLinkPropertyRow(null), false);
  });
});

describe('mini-graph-model — видимость по сетевым настройкам (задача 2028c5e8)', () => {
  const type = linkType({ id: 't-vis', name_forward: 'включает', name_reverse: 'входит в' });
  const OFF = GRAPH_VISIBILITY_DEFAULTS;

  it('умолчания клиента и дополнение частичных настроек', () => {
    assert.deepEqual(OFF, { showInactive: false, showTrash: true });
    assert.deepEqual(resolveGraphVisibility(), { showInactive: false, showTrash: true });
    assert.deepEqual(resolveGraphVisibility({ showInactive: true }), {
      showInactive: true,
      showTrash: true,
    });
    assert.deepEqual(resolveGraphVisibility({ showTrash: false }), {
      showInactive: false,
      showTrash: false,
    });
  });

  it('isThoughtVisible: неактивность и корзина — независимые настройки', () => {
    assert.equal(isThoughtVisible({ active: true, marked_for_deletion: false }, OFF), true);
    assert.equal(isThoughtVisible({ active: false }, OFF), false, 'неактивная скрыта умолчанием');
    assert.equal(
      isThoughtVisible({ marked_for_deletion: true }, OFF),
      true,
      'умолчание корзины — показывать помеченные',
    );
    assert.equal(
      isThoughtVisible({ active: false }, { ...OFF, showInactive: true }),
      true,
      'настройка неактуальных возвращает мысль',
    );
    assert.equal(
      isThoughtVisible({ marked_for_deletion: true }, { ...OFF, showTrash: false }),
      false,
      'выключенная корзина скрывает помеченную мысль',
    );
    assert.equal(
      isThoughtVisible(
        { active: false, marked_for_deletion: true },
        { showInactive: true, showTrash: false },
      ),
      false,
      'каждая настройка фильтрует своё измерение независимо',
    );
    assert.equal(
      isThoughtVisible({ active: undefined }, OFF),
      true,
      'лёгкая ссылка без флага активности считается актуальной',
    );
  });

  it('isLinkVisible: неактивная связь — по настройке неактуальных, помеченная — по корзине', () => {
    assert.equal(isLinkVisible(link({ active: true }), OFF), true);
    assert.equal(isLinkVisible(link({ active: false }), OFF), false, 'неактивная скрыта умолчанием');
    assert.equal(
      isLinkVisible(link({ active: false }), { ...OFF, showInactive: true }),
      true,
      'настройка неактуальных возвращает ребро',
    );
    assert.equal(
      isLinkVisible(link({ marked_for_deletion: true }), OFF),
      true,
      'умолчание корзины — помеченное ребро видно с меткой',
    );
    assert.equal(
      isLinkVisible(link({ marked_for_deletion: true }), { ...OFF, showTrash: false }),
      false,
      'выключенная корзина скрывает помеченное ребро',
    );
  });

  it('включённая настройка неактуальных возвращает неактивную связь и её соседа', () => {
    const live = link({ id: 'vis-live', target_id: OTHER, type_id: type.id });
    const inactive = link({
      id: 'vis-inactive',
      target_id: THIRD,
      type_id: type.id,
      active: false,
    });
    const row = propRow({
      property_id: 'p-vis',
      link_type_id: type.id,
      link_ids: [live.id, inactive.id],
    });
    const neighbours = [
      { id: OTHER, title: 'Другой' },
      { id: THIRD, title: 'Третий', link_active: false },
    ];
    const hidden = build({
      properties: [row],
      neighbours,
      links: [live, inactive],
      linkTypes: [type],
    });
    assert.deepEqual(
      hidden.groups[0]!.links.map((item) => item.id),
      ['vis-live'],
      'по умолчанию неактивная связь в модель не попадает',
    );
    assert.equal(hidden.stats.neighbours, 1, 'и её мысль не в счётчике соседей');

    const shown = build({
      properties: [row],
      neighbours,
      links: [live, inactive],
      linkTypes: [type],
      visibility: { showInactive: true, showTrash: true },
    });
    assert.deepEqual(
      shown.groups[0]!.links.map((item) => item.id),
      ['vis-live', 'vis-inactive'],
      'включённая настройка возвращает неактивное ребро в строку свойства',
    );
    assert.equal(shown.lines.length, 2, 'обе связи — отдельные линии (одна живая)');
    assert.equal(shown.stats.neighbours, 2, 'неактивный сосед входит в фактический набор');
    assert.deepEqual(shown.thoughtIds, [OTHER, THIRD]);
    assert.equal(shown.coverage.total, 2, 'покрытие считает видимые рёбра');
    assert.equal(shown.coverage.ok, true);
  });

  it('выключенная настройка корзины скрывает помеченную связь и мысль', () => {
    const alive = link({ id: 'vis-alive', target_id: OTHER, type_id: type.id });
    const trashed = link({
      id: 'vis-trashed',
      target_id: THIRD,
      type_id: type.id,
      marked_for_deletion: true,
    });
    const row = propRow({
      property_id: 'p-vis',
      link_type_id: type.id,
      link_ids: [alive.id],
    });
    const neighbours = [
      { id: OTHER, title: 'Другой' },
      { id: THIRD, title: 'Третий', marked_for_deletion: true },
    ];
    const shown = build({
      properties: [row],
      neighbours,
      links: [alive, trashed],
      linkTypes: [type],
    });
    assert.deepEqual(
      shown.groups[0]!.links.map((item) => item.id),
      ['vis-alive', 'vis-trashed'],
      'по умолчанию помеченное ребро видно с меткой корзины',
    );
    assert.equal(shown.groups[0]!.trashedLinks, 1);
    assert.equal(shown.stats.neighbours, 2);

    const hidden = build({
      properties: [row],
      neighbours,
      links: [alive, trashed],
      linkTypes: [type],
      visibility: { showInactive: false, showTrash: false },
    });
    assert.deepEqual(
      hidden.groups[0]!.links.map((item) => item.id),
      ['vis-alive'],
      'выключенная корзина убирает помеченное ребро',
    );
    assert.equal(hidden.groups[0]!.trashedLinks, 0);
    assert.equal(hidden.lines.length, 1);
    assert.equal(hidden.stats.neighbours, 1, 'помеченная мысль не в счётчике соседей');
    assert.equal(hidden.coverage.total, 1);
    assert.equal(hidden.coverage.ok, true);
  });

  it('числа шарика и шапки считаются от фактического видимого набора', () => {
    const liveA = link({ id: 'vis-a', target_id: OTHER, type_id: type.id });
    const liveB = link({ id: 'vis-b', target_id: THIRD, type_id: type.id });
    const trashed = link({
      id: 'vis-c',
      target_id: HIDDEN,
      type_id: type.id,
      marked_for_deletion: true,
    });
    const row = propRow({
      property_id: 'p-ball-vis',
      property_name: 'Включает',
      link_type_id: type.id,
      link_ids: [liveA.id, liveB.id],
    });
    const collapsed = new Set(['p-ball-vis|out']);
    const neighbours = [
      { id: OTHER, title: 'Другой' },
      { id: THIRD, title: 'Третий' },
      { id: HIDDEN, title: 'В корзине', marked_for_deletion: true },
    ];
    const withTrash = build({
      properties: [row],
      neighbours,
      links: [liveA, liveB, trashed],
      linkTypes: [type],
      collapsed,
    });
    assert.equal(withTrash.balls.length, 1);
    assert.deepEqual(withTrash.balls[0]!.hiddenThoughtIds, [OTHER, THIRD, HIDDEN]);
    assert.match(ballTooltip(withTrash.balls[0]!), /3/);
    assert.deepEqual(
      graphStatEntries(withTrash.stats).map((entry) => entry.text),
      ['Соседей: 3', 'Скрыто мыслей: 3'],
    );

    const withoutTrash = build({
      properties: [row],
      neighbours,
      links: [liveA, liveB, trashed],
      linkTypes: [type],
      collapsed,
      visibility: { showInactive: false, showTrash: false },
    });
    assert.equal(withoutTrash.balls.length, 1, 'двух живых связей хватает на шарик');
    assert.deepEqual(withoutTrash.balls[0]!.hiddenThoughtIds, [OTHER, THIRD]);
    assert.match(ballTooltip(withoutTrash.balls[0]!), /2/);
    assert.deepEqual(
      graphStatEntries(withoutTrash.stats).map((entry) => entry.text),
      ['Соседей: 2', 'Скрыто мыслей: 2'],
      'оба счётчика уменьшились вместе с видимым набором',
    );
  });
});

describe('mini-graph-model — полная загрузка данных (T1, 608c9f2f)', () => {
  it('collectAllPages дочитывает соседей до total (450 строк — три страницы)', async () => {
    const all = Array.from({ length: 450 }, (_, i) => ({ id: `n${i}` }));
    const calls: Array<[number, number]> = [];
    const items = await collectAllPages(async (offset, limit) => {
      calls.push([offset, limit]);
      return { items: all.slice(offset, offset + limit), total: all.length };
    }, 200);
    assert.equal(items.length, 450);
    assert.deepEqual(calls, [
      [0, 200],
      [200, 200],
      [400, 200],
    ]);
    assert.equal(items[0]!.id, 'n0');
    assert.equal(items.at(-1)!.id, 'n449');
  });

  it('collectAllPages останавливается на пустой странице, даже если total больше', async () => {
    let calls = 0;
    const items = await collectAllPages(async () => {
      calls += 1;
      return { items: [], total: 1000 };
    }, 200);
    assert.deepEqual(items, []);
    assert.equal(calls, 1, 'пустая страница завершает обход — без бесконечного цикла');
  });

  it('collectAllPages по умолчанию просит страницу 200', async () => {
    const limits: number[] = [];
    await collectAllPages(async (_offset, limit) => {
      limits.push(limit);
      return { items: [{ id: 'one' }], total: 1 };
    });
    assert.deepEqual(limits, [200]);
  });

  it('loadAllNeighbours по умолчанию скрывает link_active: false, схлопывает дубли и убирает центр', async () => {
    // Страница соседей при настройке «показывать неактуальное» возвращает концы
    // неактивных рёбер; при выключенной настройке мини-граф их скрывает
    // (умолчание клиента). Дубль между зонами схлопывается, но неактивная
    // строка одной зоны не скрывает активного соседа из другой.
    const pages: Record<'parents' | 'children', Array<{
      id: string;
      title?: string;
      link_active?: boolean;
    }>> = {
      parents: [
        { id: 'inactive-parent', title: 'Скрытый родитель', link_active: false },
        { id: 'shared', title: 'Общий родитель', link_active: true },
        { id: 'reactivated', title: 'Неактивен у родителя', link_active: false },
      ],
      children: [
        { id: 'shared', title: 'Общий потомок', link_active: true },
        { id: 'inactive-child', title: 'Скрытый потомок', link_active: false },
        { id: 'reactivated', title: 'Живой', link_active: true },
        { id: 'active', title: 'Активный', link_active: true },
        { id: 'untitled', link_active: true },
        { id: 'center', title: 'Центр', link_active: true },
      ],
    };
    const calls: Array<{ dir: string; offset: number; limit: number }> = [];
    const fetchPage = async (dir: 'parents' | 'children', offset: number, limit: number) => {
      calls.push({ dir, offset, limit });
      const all = pages[dir];
      return { items: all.slice(offset, offset + limit), total: all.length };
    };
    const neighbours = await loadAllNeighbours('center', fetchPage);
    assert.deepEqual(calls, [
      { dir: 'parents', offset: 0, limit: 200 },
      { dir: 'children', offset: 0, limit: 200 },
    ]);
    assert.deepEqual(neighbours, [
      { id: 'shared', title: 'Общий родитель' },
      { id: 'reactivated', title: 'Живой' },
      { id: 'active', title: 'Активный' },
      { id: 'untitled', title: '' },
    ]);

    // Настройка «Показывать неактуальные мысли и связи» включена: концы
    // неактивных рёбер остаются соседями — иначе граф потерял бы пилюлю
    // видимой неактивной линии (задача 2028c5e8).
    const withInactive = await loadAllNeighbours('center', fetchPage, 200, true);
    assert.deepEqual(withInactive, [
      { id: 'inactive-parent', title: 'Скрытый родитель' },
      { id: 'shared', title: 'Общий родитель' },
      { id: 'reactivated', title: 'Неактивен у родителя' },
      { id: 'inactive-child', title: 'Скрытый потомок' },
      { id: 'active', title: 'Активный' },
      { id: 'untitled', title: '' },
    ]);
  });

  it('resolveAllInBatches резолвит >100 id порциями не больше 100', async () => {
    const ids = Array.from({ length: 250 }, (_, i) => `id-${i}`);
    const batches: number[] = [];
    const resolved = await resolveAllInBatches(ids, 100, async (batch) => {
      batches.push(batch.length);
      return batch.map((id) => ({ id }));
    });
    assert.deepEqual(batches, [100, 100, 50]);
    assert.equal(resolved.length, 250);
    assert.equal(resolved[0]!.id, 'id-0');
    assert.equal(resolved.at(-1)!.id, 'id-249');
  });

  it('resolveAllInBatches отвергает нулевой размер порции', async () => {
    await assert.rejects(
      resolveAllInBatches(['a'], 0, async () => []),
      /batchSize must be positive/,
    );
  });

  it('flattenThoughtLinks разворачивает 500 связей без потерь', () => {
    const typed = Array.from({ length: 480 }, (_, i) =>
      link({ id: `t${i}`, source_id: CENTER, target_id: `n${i}`, type_id: 't-1' }),
    );
    const parents = Array.from({ length: 10 }, (_, i) => link({ id: `p${i}`, source_id: `p${i}`, target_id: CENTER }));
    const children = Array.from({ length: 10 }, (_, i) => link({ id: `c${i}`, source_id: CENTER, target_id: `c${i}` }));
    const grouped: ThoughtLinksGrouped = {
      by_type: [
        {
          type_id: 't-1',
          type_name: 'включает',
          items: typed.map((item) => ({ link: item, target_thought: ref(item.target_id) })),
        },
      ],
      untyped_parents: parents.map((item) => ({ link: item, source_thought: ref(item.source_id) })),
      untyped_children: children.map((item) => ({ link: item, target_thought: ref(item.target_id) })),
    };
    const links = flattenThoughtLinks(grouped);
    assert.equal(links.length, 500);
    assert.equal(new Set(links.map((item) => item.id)).size, 500);
    assert.equal(links[0]!.id, 't0', 'направление/тип берутся у вложенной связи');
    assert.equal(links.at(-1)!.id, 'c9');
  });
});

describe('mini-graph-model — что требует пересборки графа', () => {
  const base = link({ id: 'link-1', type_id: 'type-1' });

  it('GRAPH_LINK_FIELDS покрывает концы, тип, оформление, активность и корзину', () => {
    assert.deepEqual(
      [...GRAPH_LINK_FIELDS].sort(),
      ['active', 'color', 'marked_for_deletion', 'source_id', 'style', 'target_id', 'type_id', 'width'].sort(),
    );
  });

  it('обновление связи значимо, если изменилось видимое на графе поле', () => {
    assert.equal(linkChangeAffectsGraph(base, { ...base, marked_for_deletion: true }), true);
    assert.equal(linkChangeAffectsGraph(base, { ...base, marked_for_deletion: false }), false);
    assert.equal(linkChangeAffectsGraph(base, { ...base, type_id: null }), true);
    assert.equal(linkChangeAffectsGraph(base, { ...base, color: '#f00' }), true);
    assert.equal(linkChangeAffectsGraph(undefined, base), true);
    assert.equal(linkChangeAffectsGraph(base, base), false);
  });

  it('PATCH связи значим только по реально изменённому видимому полю', () => {
    assert.equal(linkPatchAffectsGraph(base, { marked_for_deletion: true }), true);
    assert.equal(
      linkPatchAffectsGraph({ ...base, marked_for_deletion: true }, { marked_for_deletion: true }),
      false,
    );
    assert.equal(linkPatchAffectsGraph(base, { type_id: 'type-1' }), false);
    assert.equal(linkPatchAffectsGraph(base, { active: false }), true);
    assert.equal(linkPatchAffectsGraph(base, {}), false);
  });

  it('правка мысли пересобирает граф только по видимым полям', () => {
    assert.equal(thoughtChangesAffectGraph({ title: 'Новое' }), true);
    assert.equal(thoughtChangesAffectGraph({ marked_for_deletion: true }), true);
    assert.equal(thoughtChangesAffectGraph({ active: false }), true);
    assert.equal(thoughtChangesAffectGraph({ fg_color: '#123456' }), true);
    assert.equal(thoughtChangesAffectGraph({ synonyms: ['x'] }), false);
    assert.equal(thoughtChangesAffectGraph({ comment: 'текст' }), false);
    assert.equal(thoughtChangesAffectGraph({ version: 2 }), false);
  });

  const context = {
    ownerId: CENTER,
    linkIds: new Set(['link-1', 'link-2']),
    neighbourIds: new Set([OTHER, THIRD]),
    propertyIds: new Set(['prop-1']),
  };

  it('события связей: создание/обновление/удаление касательно центра', () => {
    assert.equal(
      graphEventAffects({ type: 'link.created', data: { link: link({ id: 'new' }) } }, context),
      true,
    );
    assert.equal(
      graphEventAffects(
        { type: 'link.created', data: { link: link({ id: 'other-link', source_id: THIRD, target_id: HIDDEN }) } },
        context,
      ),
      false,
    );
    assert.equal(
      graphEventAffects({ type: 'link.updated', data: { id: 'link-1', changes: { width: 2 } } }, context),
      true,
    );
    assert.equal(
      graphEventAffects({ type: 'link.updated', data: { id: 'link-1', changes: {} } }, context),
      false,
    );
    assert.equal(
      graphEventAffects({ type: 'link.updated', data: { id: 'postoronniy', changes: { active: false } } }, context),
      false,
    );
    // Перенос конца ранее посторонней связи на центр — ребро появляется.
    assert.equal(
      graphEventAffects(
        { type: 'link.updated', data: { id: 'postoronniy', changes: { target_id: CENTER } } },
        context,
      ),
      true,
    );
    assert.equal(graphEventAffects({ type: 'link.deleted', data: { id: 'link-1' } }, context), true);
    assert.equal(graphEventAffects({ type: 'link.deleted', data: { id: 'postoronniy' } }, context), false);
  });

  it('активация неактивной связи возвращает ребро на граф (регрессия e4aa6cca)', () => {
    const withInactive = { ...context, inactiveLinkIds: new Set(['dormant']) };
    assert.equal(
      graphEventAffects(
        { type: 'link.updated', data: { id: 'dormant', changes: { active: true } } },
        withInactive,
      ),
      true,
      'активация без смены концов пересобирает панель',
    );
    assert.equal(
      graphEventAffects(
        { type: 'link.updated', data: { id: 'dormant', changes: { width: 2 } } },
        withInactive,
      ),
      false,
      'правка неактивной связи без активации граф не трогает',
    );
    assert.equal(
      graphEventAffects(
        { type: 'link.updated', data: { id: 'postoronniy', changes: { active: true } } },
        withInactive,
      ),
      false,
      'активация посторонней связи — не событие графа',
    );
    assert.equal(
      graphEventAffects(
        { type: 'link.updated', data: { id: 'link-1', changes: { active: false } } },
        withInactive,
      ),
      true,
      'деактивация видимой связи тоже пересобирает панель',
    );
    // Граница: без набора неактивных id активация неотличима от посторонней
    // правки — снимок панели обязан заполнять `inactiveLinkIds`.
    assert.equal(
      graphEventAffects(
        { type: 'link.updated', data: { id: 'dormant', changes: { active: true } } },
        context,
      ),
      false,
    );
  });

  it('восстановление скрытой настройкой связи пересобирает граф (hiddenLinkIds)', () => {
    // Связь, скрытая сетевой настройкой (неактивная/корзина/скрытый конец),
    // не входит ни в `linkIds`, ни в отрисовку; активация и restore приходят
    // `link.updated` без смены концов и обязаны вернуть ребро на граф.
    const hiddenContext = {
      ...context,
      hiddenLinkIds: new Set(['hidden-inactive', 'hidden-trashed']),
      inactiveLinkIds: new Set(['hidden-inactive']),
    };
    assert.equal(
      graphEventAffects(
        { type: 'link.updated', data: { id: 'hidden-inactive', changes: { active: true } } },
        hiddenContext,
      ),
      true,
      'активация неактивной связи, скрытой настройкой, пересобирает граф',
    );
    assert.equal(
      graphEventAffects(
        {
          type: 'link.updated',
          data: { id: 'hidden-trashed', changes: { marked_for_deletion: false } },
        },
        hiddenContext,
      ),
      true,
      'восстановление помеченной связи из корзины пересобирает граф',
    );
    assert.equal(
      graphEventAffects(
        { type: 'link.updated', data: { id: 'hidden-trashed', changes: { comment: 'x' } } },
        hiddenContext,
      ),
      false,
      'невидимая правка скрытой связи граф не трогает',
    );
    assert.equal(
      graphEventAffects(
        { type: 'link.updated', data: { id: 'postoronniy', changes: { active: true } } },
        hiddenContext,
      ),
      false,
      'посторонняя связь вне снимка — не событие графа',
    );
  });

  it('property-value.* пересобирают граф только для своей мысли/связи (проекция рёбер)', () => {
    assert.equal(
      graphEventAffects(
        { type: 'property-value.set', data: { owner_type: 'thought', owner_id: CENTER } },
        context,
      ),
      true,
    );
    assert.equal(
      graphEventAffects(
        { type: 'property-value.deleted', data: { owner_type: 'thought', owner_id: THIRD } },
        context,
      ),
      false,
    );
    assert.equal(
      graphEventAffects(
        { type: 'property-value.set', data: { owner_type: 'link', owner_id: 'link-1' } },
        context,
      ),
      true,
    );
    assert.equal(
      graphEventAffects(
        { type: 'property-value.set', data: { owner_type: 'link', owner_id: 'postoronniy' } },
        context,
      ),
      false,
    );
    // Пара `property-value.*` + `link.*` от одного изменения — обе влияют;
    // одну пересборку обеспечивает коалесценция панели (проверяется структурно).
    assert.equal(
      graphEventAffects(
        { type: 'link.created', data: { link: link({ id: 'new' }) } },
        context,
      ),
      true,
    );
  });

  it('определения свойств и реестр: подпись шарика обновляется, постороннее свойство — нет', () => {
    assert.equal(
      graphEventAffects({ type: 'property-definition.updated', data: { id: 'def-1', changes: {} } }, context),
      true,
    );
    assert.equal(
      graphEventAffects({ type: 'property-definition.deleted', data: { id: 'def-1' } }, context),
      true,
    );
    assert.equal(
      graphEventAffects({ type: 'property-registry.updated', data: { id: 'prop-1', changes: { name: 'Новое' } } }, context),
      true,
    );
    assert.equal(
      graphEventAffects({ type: 'property-registry.updated', data: { id: 'prop-other', changes: { name: 'x' } } }, context),
      false,
    );
    // Без снимка свойств (старые потребители) решение консервативное.
    assert.equal(
      graphEventAffects(
        { type: 'property-registry.deleted', data: { id: 'prop-other' } },
        { ownerId: CENTER, linkIds: new Set(), neighbourIds: new Set() },
      ),
      true,
    );
    assert.equal(
      graphEventAffects({ type: 'property-registry.created', data: { property: { id: 'prop-2' } } }, context),
      false,
    );
  });

  it('сосед и центр: обновление видимых полей, trash/restore и удаление', () => {
    assert.equal(
      graphEventAffects({ type: 'thought.updated', data: { id: OTHER, changes: { marked_for_deletion: true } } }, context),
      true,
    );
    assert.equal(
      graphEventAffects({ type: 'thought.updated', data: { id: OTHER, changes: { active: false } } }, context),
      true,
      'неактуальность пересобирает граф (S6)',
    );
    assert.equal(
      graphEventAffects({ type: 'thought.updated', data: { id: OTHER, changes: { comment: 'x' } } }, context),
      false,
    );
    assert.equal(
      graphEventAffects({ type: 'thought.updated', data: { id: HIDDEN, changes: { title: 'x' } } }, context),
      false,
    );
    assert.equal(graphEventAffects({ type: 'thought.deleted', data: { id: THIRD } }, context), true);
    assert.equal(graphEventAffects({ type: 'thought.deleted', data: { id: HIDDEN } }, context), false);
    // Центр — такая же пилюля, его правка и удаление пересобирают граф.
    assert.equal(
      graphEventAffects({ type: 'thought.updated', data: { id: CENTER, changes: { title: 'x' } } }, context),
      true,
    );
    assert.equal(
      graphEventAffects({ type: 'thought.updated', data: { id: CENTER, changes: { synonyms: ['x'] } } }, context),
      false,
    );
    assert.equal(graphEventAffects({ type: 'thought.deleted', data: { id: CENTER } }, context), true);
  });

  it('типы связей и мыслей меняют оформление — граф пересобирается; прочее — нет', () => {
    for (const type of [
      'link-type.updated',
      'link-type.deleted',
      'thought-type.updated',
      'thought-type.deleted',
    ]) {
      assert.equal(graphEventAffects({ type, data: {} }, context), true, type);
    }
    for (const type of ['comment.updated', 'thought.created', 'link-type.created', 'property-value.created']) {
      assert.equal(graphEventAffects({ type, data: {} }, context), false, type);
    }
  });
});

describe('mini-graph-model — видимость, дедупликация и линии (круг 4, 11.12.2026)', () => {
  const type = linkType({ id: 't-r4', name_forward: 'включает', name_reverse: 'входит в' });

  /** Пара живых рёбер одного свойства: шарик на две мысли. */
  const ballLinks = (prefix: string, targets: readonly string[]): Link[] =>
    targets.map((target, index) =>
      link({
        id: `${prefix}${index}`,
        source_id: CENTER,
        target_id: target,
        type_id: type.id,
      }),
    );

  it('правило (а): прямая связь держит мысль видимой при свёрнутом её шарике', () => {
    // X входит в свёрнутый шарик C и одновременно структурный потомок центра.
    const cLinks = ballLinks('c', ['X', 'C']);
    const structural = [link({ id: 's1', source_id: CENTER, target_id: 'X', type_id: null })];
    const model = build({
      properties: [
        propRow({ property_id: 'p-c', property_name: 'C', link_type_id: type.id, link_ids: cLinks.map((l) => l.id) }),
        propRow({
          property_id: 'p-children',
          property_name: 'Потомки',
          link_type_id: null,
          link_ids: structural.map((l) => l.id),
        }),
      ],
      links: [...cLinks, ...structural],
      linkTypes: [type],
      collapsed: new Set(['p-c|out']),
    });
    const ball = model.balls.find((group) => group.key === 'p-c|out')!;
    assert.equal(ball.collapsed, true);
    assert.deepEqual([...model.visibleThoughtIds].sort(), ['X'], 'X видна прямой структурной связью');
    assert.deepEqual([...model.hiddenThoughtIds].sort(), ['C'], 'C скрыта свёрнутым шариком');
    assert.equal(model.stats.hiddenThoughts, 1);
    assert.deepEqual(ball.hiddenThoughtIds, ['C'], 'X не считается скрытой шариком');
    // Прямая линия к X остаётся в модели и рисуется от центра.
    const direct = model.lines.filter((line) => line.thoughtId === 'X');
    assert.equal(direct.length, 1);
    assert.equal(direct[0]!.groupKey, 'p-children|out');
  });

  it('правило (в): без прямой связи мысль видима, пока раскрыт хотя бы один её шарик', () => {
    const cLinks = ballLinks('c', ['X', 'C']);
    const eLinks = ballLinks('e', ['X', 'E']);
    const input: Partial<MiniGraphInput> = {
      properties: [
        propRow({ property_id: 'p-c', property_name: 'C', link_type_id: type.id, link_ids: cLinks.map((l) => l.id) }),
        propRow({ property_id: 'p-e', property_name: 'E', link_type_id: type.id, link_ids: eLinks.map((l) => l.id) }),
      ],
      links: [...cLinks, ...eLinks],
      linkTypes: [type],
    };
    const cCollapsed = build({ ...input, collapsed: new Set(['p-c|out']) });
    assert.deepEqual(
      [...cCollapsed.visibleThoughtIds].sort(),
      ['E', 'X'],
      'X видна через раскрытый шарик E',
    );
    assert.deepEqual([...cCollapsed.hiddenThoughtIds], ['C']);

    const bothCollapsed = build({ ...input, collapsed: new Set(['p-c|out', 'p-e|out']) });
    assert.deepEqual(bothCollapsed.visibleThoughtIds, [], 'мысли нет среди видимых');
    assert.deepEqual(
      [...bothCollapsed.hiddenThoughtIds].sort(),
      ['C', 'E', 'X'],
      'каждая мысль без прямой связи скрыта',
    );
    assert.equal(bothCollapsed.stats.hiddenThoughts, 3, 'X из двух шариков считается один раз');
  });

  it('дедупликация: одна мысль — один видимый элемент, сколько бы строк её ни содержали', () => {
    // Встречные связи D: исходящая строка и входящая — два прямых ребра к D.
    const out = [link({ id: 'd-out', source_id: CENTER, target_id: 'D', type_id: type.id })];
    const inc = [link({ id: 'd-in', source_id: 'D', target_id: CENTER, type_id: type.id })];
    // X входит в два раскрытых шарика.
    const cLinks = ballLinks('c', ['X', 'C']);
    const eLinks = ballLinks('e', ['X', 'E']);
    const model = build({
      properties: [
        propRow({ property_id: 'p-c', property_name: 'C', link_type_id: type.id, link_ids: cLinks.map((l) => l.id) }),
        propRow({ property_id: 'p-e', property_name: 'E', link_type_id: type.id, link_ids: eLinks.map((l) => l.id) }),
        propRow({ property_id: 'p-d-out', property_name: 'D-исходит', link_type_id: type.id, link_ids: [out[0]!.id] }),
        propRow({ property_id: 'p-d-in', property_name: 'D-входит', direction: 'in', link_type_id: type.id, link_ids: [inc[0]!.id] }),
      ],
      links: [...cLinks, ...eLinks, ...out, ...inc],
      linkTypes: [type],
    });
    const unique = new Set(model.visibleThoughtIds);
    assert.equal(unique.size, model.visibleThoughtIds.length, 'видимые мысли не дублируются');
    assert.equal(
      model.visibleThoughtIds.filter((id) => id === 'X').length,
      1,
      'X из шариков C и E — один элемент',
    );
    assert.equal(
      model.visibleThoughtIds.filter((id) => id === 'D').length,
      1,
      'встречные связи D — один элемент',
    );
    const dLines = model.lines.filter((line) => line.thoughtId === 'D');
    assert.equal(dLines.length, 2, 'обе прямые связи D стали отдельными линиями');
    assert.deepEqual(
      dLines.map((line) => line.groupKey).sort(),
      ['p-d-in|in', 'p-d-out|out'],
    );
    assert.equal(model.coverage.ok, true);
  });

  it('ребро «центр ↔ шарик» есть у развёрнутого шарика так же, как у свёрнутого', () => {
    const links = ballLinks('b', ['B1', 'B2']);
    const expanded = build({
      properties: [propRow({ property_id: 'p-b', link_type_id: type.id, link_ids: links.map((l) => l.id) })],
      links,
      linkTypes: [type],
    });
    const expandedBall = expanded.balls[0]!;
    assert.equal(expandedBall.collapsed, false);
    assert.deepEqual(
      ballCenterEdge(expandedBall),
      { fromCenter: true },
      'у развёрнутого шарика ребро к центру не исчезает (круг 4)',
    );
    assert.deepEqual(
      ballCenterEdge({ ...expandedBall, collapsed: true }),
      { fromCenter: true },
      'у свёрнутого направление то же — по стороне свойства',
    );

    const inLinks = [link({ id: 'i1', source_id: 'I1', target_id: CENTER, type_id: type.id }),
      link({ id: 'i2', source_id: 'I2', target_id: CENTER, type_id: type.id })];
    const incoming = build({
      properties: [
        propRow({
          property_id: 'p-in',
          direction: 'in',
          link_type_id: type.id,
          link_ids: inLinks.map((l) => l.id),
        }),
      ],
      links: inLinks,
      linkTypes: [type],
    });
    assert.deepEqual(
      ballCenterEdge(incoming.balls[0]!),
      { fromCenter: false },
      'входящая сторона — шарик → центр',
    );

    const single = build({
      properties: [propRow({ property_id: 'p-s', link_type_id: type.id, link_ids: ['s1'] })],
      links: [link({ id: 's1', source_id: CENTER, target_id: 'S', type_id: type.id })],
      linkTypes: [type],
    });
    assert.equal(ballCenterEdge(single.groups[0]!), null, 'одиночная строка — не шарик');
  });
});
