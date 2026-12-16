/**
 * Unit tests for the structured thought query service (task N1):
 * directed subtree walk with depth, type/active/keyword filters, property
 * value conditions (number/bool/text/thought_ref), date ranges, sorting and
 * the max-nodes bound.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';

import DatabaseConstructor from 'better-sqlite3';

import { createInMemoryNetworkDb } from '../src/db/network-db.js';
import type { NetworkDb } from '../src/db/network-db.js';
import {
  mcpRequestToQuery,
  queryThoughts,
  structureRequestToQuery,
  type ThoughtQueryRequest as CanonicalQueryRequest,
  type ThoughtQueryResult,
} from '../src/domain/query-service.js';
import {
  EtnError,
  FILTER_AST_VERSION,
  type FilterAstNode,
  type StructureQueryRequest,
  type ThoughtQueryRequest,
  typeNameKey,
} from '@etn/shared';

/** True when the `better-sqlite3` native binding loads. */
function nativeAvailable(): boolean {
  try {
    const db = new DatabaseConstructor(':memory:');
    db.close();
    return true;
  } catch {
    return false;
  }
}

/** Insert a thought row directly. */
function seedThought(
  ndb: NetworkDb,
  title: string,
  opts: {
    type_id?: string;
    active?: number;
    created_at?: string;
    updated_at?: string;
  } = {},
): string {
  const id = randomUUID();
  ndb
    .prepare(
      `INSERT INTO thoughts (id, title, title_norm, type_id, active, is_protected, is_root,
                             version, created_at, created_by, updated_at, updated_by)
       VALUES (?, ?, ?, ?, ?, 0, 0, 1, ?, 'u', ?, 'u')`,
    )
    .run(
      id,
      title,
      title.normalize('NFC').trim().toLowerCase(),
      opts.type_id ?? null,
      opts.active ?? 1,
      opts.created_at ?? '2024-01-01T00:00:00.000Z',
      opts.updated_at ?? '2024-01-01T00:00:00.000Z',
    );
  return id;
}

/** Insert a directed link source → target, optionally typed. */
function seedLink(ndb: NetworkDb, sourceId: string, targetId: string, typeId: string | null = null): string {
  const id = randomUUID();
  ndb
    .prepare(
      `INSERT INTO links (id, source_id, target_id, type_id, active, version,
                          created_at, updated_at, created_by, updated_by)
       VALUES (?, ?, ?, ?, 1, 1, '2024', '2024', 'u', 'u')`,
    )
    .run(id, sourceId, targetId, typeId);
  return id;
}

/** Пометить мысль на удаление (корзина) — колонка `marked_for_deletion`. */
function markTrashed(ndb: NetworkDb, thoughtId: string): void {
  ndb.prepare('UPDATE thoughts SET marked_for_deletion = 1 WHERE id = ?').run(thoughtId);
}

/** Insert a link type and return its id. */
function seedLinkType(ndb: NetworkDb, nameForward: string, nameReverse: string): string {
  const id = randomUUID();
  ndb
    .prepare(
      `INSERT INTO link_types (id, name_forward, name_forward_key, name_reverse, name_reverse_key,
                               version, created_at, updated_at, created_by)
       VALUES (?, ?, lower(?), ?, lower(?), 1, '2024-01-01T00:00:00.000Z', '2024-01-01T00:00:00.000Z', 'u')`,
    )
    .run(id, nameForward, nameForward, nameReverse, nameReverse);
  return id;
}

/** Insert a synonym for a thought. */
function seedSynonym(ndb: NetworkDb, thoughtId: string, synonym: string): void {
  ndb
    .prepare(
      'INSERT OR IGNORE INTO thought_synonyms (thought_id, synonym, synonym_norm) VALUES (?, ?, ?)',
    )
    .run(thoughtId, synonym, synonym.normalize('NFC').trim().toLowerCase());
}

/** Insert a thought type and return its id. */
function seedThoughtType(ndb: NetworkDb, name: string): string {
  const id = randomUUID();
  ndb
    .prepare(
      `INSERT INTO thought_types (id, name, name_key, version, created_at, updated_at, created_by)
       VALUES (?, ?, ?, 1, '2024-01-01T00:00:00.000Z', '2024-01-01T00:00:00.000Z', 'u')`,
    )
    .run(id, name, typeNameKey(name));
  return id;
}

/** Insert a property definition (on a fake thought type) and return its id. */
function seedPropertyDefinition(
  ndb: NetworkDb,
  key: string,
  valueType: string,
  config: Record<string, unknown> | null = null,
): string {
  // 0.6.5: properties live in the `properties` registry; `property_values.property_id`
  // references the registry, so the test id is a registry id. No type binding is
  // created — the test only needs the registry row to match `p.name` in queries.
  // Задача 20effcbd: `config` — для `value_type: 'link'` (link_type_id/direction/structural).
  const id = randomUUID();
  ndb
    .prepare(
      `INSERT INTO properties (id, layer_id, name, name_key, value_type, config, description, created_at, updated_at)
       VALUES (?, '00000000-0000-4000-8000-0000000000ba5e', ?, lower(?), ?, ?, NULL, '2024', '2024')`,
    )
    .run(id, key, key, valueType, config === null ? null : JSON.stringify(config));
  return id;
}

/** Insert a property value on a thought. */
function seedPropertyValue(
  ndb: NetworkDb,
  thoughtId: string,
  propertyId: string,
  valueType: string,
  value: string | number | boolean,
): void {
  const column =
    valueType === 'number'
      ? 'value_number'
      : valueType === 'bool'
        ? 'value_bool'
        : valueType === 'date'
          ? 'value_date'
          : valueType === 'thought_ref'
            ? 'value_thought_ref'
            : 'value_text';
  const bound = typeof value === 'boolean' ? (value ? 1 : 0) : value;
  ndb
    .prepare(
      `INSERT INTO property_values (id, owner_type, owner_id, property_id, ${column}, updated_at)
       VALUES (?, 'thought', ?, ?, ?, '2024')`,
    )
    .run(randomUUID(), thoughtId, propertyId, bound);
}

/** Потолок узлов BFS-обхода поддерева (MCP `max_nodes_per_subgraph`). */
const BOUNDS_MAX_NODES = 100;

/**
 * Проекция канонного результата в MCP-форму `{ total, hits, truncated, reason }`
 * — та же, что делает фасад `etn.thoughts.query` (задача c5265deb).
 */
function toMcpResponse(result: ThoughtQueryResult) {
  return {
    total: result.total,
    hits: result.items.map((t) => ({
      id: t.id,
      title: t.title,
      type_id: t.type_id,
      active: t.active,
      depth: result.depths === null ? null : (result.depths.get(t.id) ?? null),
    })),
    truncated: result.truncated,
    reason: result.reason,
  };
}

/**
 * Прогнать MCP-запрос через единый движок и вернуть MCP-форму ответа.
 *
 * `count: true` подставляется явно: большинство проверок ниже утверждают
 * полное число совпадений, а COUNT по умолчанию не считается (требование
 * 5adebf61). Поведение «без флага» закреплено отдельным тестом.
 */
function run(ndb: NetworkDb, request: ThoughtQueryRequest, maxNodes: number = BOUNDS_MAX_NODES) {
  return toMcpResponse(
    queryThoughts(ndb, 'u', mcpRequestToQuery({ count: true, ...request }, { maxNodes }), {
      emptyFilterMode: 'all',
      maxLimit: 200,
    }),
  );
}

/**
 * Прогнать REST-эквивалент запроса: `structureRequestToQuery` (маппинг wire →
 * канон REST: `parent_ids`, `show_inactive`, `trashed`) и движок в режиме REST
 * (`emptyFilterMode: 'home_orphans'` — так его вызывает `POST /thoughts/query`).
 * `limit`/`offset` у REST-контракта обязательны — в тестах подставляются.
 */
function runRestQuery(ndb: NetworkDb, request: Omit<StructureQueryRequest, 'limit' | 'offset'>) {
  return queryThoughts(ndb, 'u', structureRequestToQuery({ count: true, ...request, limit: 100, offset: 0 }), {
    emptyFilterMode: 'home_orphans',
    maxLimit: 200,
  });
}

describe('query service (N1)', { skip: !nativeAvailable() }, () => {
  it('lists every thought without filters, sorted by title', () => {
    const ndb = createInMemoryNetworkDb();
    seedThought(ndb, 'Beta');
    seedThought(ndb, 'Alpha');
    const res = run(ndb, {});
    assert.equal(res.total, 2);
    assert.deepEqual(
      res.hits.map((h) => h.title),
      ['Alpha', 'Beta'],
    );
    assert.equal(res.hits[0]?.depth, null);
    assert.equal(res.truncated, false);
  });

  it('returns every thought when active is "any" and no other filter is set', () => {
    // Regression: joinClauses used to produce an empty WHERE clause when
    // active === 'any' was the only criterion, yielding a dangling
    // `WHERE ` and "incomplete input" from SQLite.
    const ndb = createInMemoryNetworkDb();
    seedThought(ndb, 'Active thought', { active: 1 });
    seedThought(ndb, 'Inactive thought', { active: 0 });
    const res = run(ndb, { active: 'any' });
    assert.equal(res.total, 2);
    assert.deepEqual(
      res.hits.map((h) => h.title).sort(),
      ['Active thought', 'Inactive thought'],
    );
    const limited = run(ndb, { active: 'any', limit: 1 });
    assert.equal(limited.total, 2);
    assert.equal(limited.hits.length, 1);
  });

  it('walks the directed subtree downwards and reports depth', () => {
    const ndb = createInMemoryNetworkDb();
    const root = seedThought(ndb, 'Root');
    const child = seedThought(ndb, 'Child');
    const grandchild = seedThought(ndb, 'Grandchild');
    seedThought(ndb, 'Detached');
    // Grandchild also has an edge back to root (cycle) — must not loop.
    seedLink(ndb, root, child);
    seedLink(ndb, child, grandchild);
    seedLink(ndb, grandchild, root);

    const res = run(ndb, { in_subtree_of: root, max_depth: 10 });
    const byTitle = new Map(res.hits.map((h) => [h.title, h.depth]));
    assert.equal(res.total, 3);
    assert.equal(byTitle.get('Root'), 0);
    assert.equal(byTitle.get('Child'), 1);
    assert.equal(byTitle.get('Grandchild'), 2);
    assert.ok(!byTitle.has('Detached'));
    assert.equal(res.truncated, false);
  });

  it('filters by type, актуальность and keywords (title + synonym)', () => {
    const ndb = createInMemoryNetworkDb();
    const typeA = seedThoughtType(ndb, 'задача');
    const typeB = seedThoughtType(ndb, 'смета');
    const t1 = seedThought(ndb, 'План работ', { type_id: typeA });
    const _t2 = seedThought(ndb, 'План отдыха', { type_id: typeA, active: 0 });
    seedThought(ndb, 'Смета', { type_id: typeB });
    seedSynonym(ndb, t1, 'roadmap');

    const byType = run(ndb, { type_id: [typeA], active: 'any' });
    assert.deepEqual(byType.hits.map((h) => h.title).sort(), ['План отдыха', 'План работ']);

    const onlyActive = run(ndb, { type_id: [typeA], active: 'true' });
    assert.deepEqual(onlyActive.hits.map((h) => h.title), ['План работ']);
    assert.equal(onlyActive.hits[0]?.active, true);

    const onlyInactive = run(ndb, { type_id: [typeA], active: 'false' });
    assert.deepEqual(onlyInactive.hits.map((h) => h.title), ['План отдыха']);

    const anyActive = run(ndb, { type_id: [typeA], active: 'any' });
    assert.equal(anyActive.total, 2);

    const byWord = run(ndb, { keywords: 'план', active: 'any' });
    assert.deepEqual(byWord.hits.map((h) => h.title).sort(), ['План отдыха', 'План работ']);

    const bySynonym = run(ndb, { keywords: 'roadmap' });
    assert.deepEqual(bySynonym.hits.map((h) => h.title), ['План работ']);

    const byExactWord = run(ndb, { keywords: 'смета' });
    assert.deepEqual(byExactWord.hits.map((h) => h.title), ['Смета']);
  });

  it('applies the §6.10 keywords mini-syntax: * wildcard, -exclusion, AND, escaping, only-exclusions', () => {
    const ndb = createInMemoryNetworkDb();
    const typeInst = seedThoughtType(ndb, 'инструкция');
    const typeSmeta = seedThoughtType(ndb, 'смета');
    seedThought(ndb, 'Начать разработку версии', { type_id: typeInst });
    seedThought(ndb, 'Разработка сметы', { type_id: typeSmeta });
    const plan = seedThought(ndb, 'План работ', { type_id: typeInst });
    seedThought(ndb, 'План отдыха', { type_id: typeInst });
    seedThought(ndb, 'Смета', { type_id: typeSmeta });
    seedThought(ndb, 'Готово на 100%', { type_id: typeInst });
    seedThought(ndb, 'Готово на 100', { type_id: typeInst });
    seedThought(ndb, 'a_b', { type_id: typeInst });
    seedThought(ndb, 'axb', { type_id: typeInst });
    seedSynonym(ndb, plan, 'roadmap');

    // `*` — infix wildcard (regression 0.5.4: it used to be a literal char).
    const wildcard = run(ndb, { keywords: 'план*', active: 'any' });
    assert.deepEqual(wildcard.hits.map((h) => h.title).sort(), ['План отдыха', 'План работ']);

    const infix = run(ndb, { keywords: 'с*та', active: 'any' });
    assert.deepEqual(infix.hits.map((h) => h.title), ['Смета']);

    // `-слово` — exclusion.
    const excluded = run(ndb, { keywords: 'план* -отдых*', active: 'any' });
    assert.deepEqual(excluded.hits.map((h) => h.title), ['План работ']);

    // AND of words, order arbitrary; a word may hit the synonym instead of the title.
    const andSynonym = run(ndb, { keywords: 'roadmap план', active: 'any' });
    assert.deepEqual(andSynonym.hits.map((h) => h.title), ['План работ']);

    // The live finding: `разработк*` with a type filter used to return 0.
    const typedWildcard = run(ndb, { keywords: 'разработк*', type_id: [typeInst] });
    assert.deepEqual(typedWildcard.hits.map((h) => h.title), ['Начать разработку версии']);

    // LIKE specials are escaped: `%` and `_` match themselves, not anything.
    const percent = run(ndb, { keywords: '100%', active: 'any' });
    assert.deepEqual(percent.hits.map((h) => h.title), ['Готово на 100%']);
    const underscore = run(ndb, { keywords: 'a_b', active: 'any' });
    assert.deepEqual(underscore.hits.map((h) => h.title), ['a_b']);

    // Only exclusions — «everything except» (same behaviour as the structures filter).
    const onlyExclude = run(ndb, { keywords: '-план', active: 'any' });
    assert.ok(!onlyExclude.hits.some((h) => h.title.includes('План')));
    assert.equal(onlyExclude.total, 7); // 9 seeded − 2 «План…»

    // Whitespace-only input behaves as no filter.
    const blank = run(ndb, { keywords: '   ', active: 'any' });
    assert.equal(blank.total, 9);
  });

  it('filters by property values: number, bool, text contains, thought_ref', () => {
    const ndb = createInMemoryNetworkDb();
    const statusDef = seedPropertyDefinition(ndb, 'status', 'text');
    const priorityDef = seedPropertyDefinition(ndb, 'priority', 'number');
    const doneDef = seedPropertyDefinition(ndb, 'done', 'bool');
    const projectDef = seedPropertyDefinition(ndb, 'project', 'thought_ref');

    const project = seedThought(ndb, 'Проект Альфа');
    const open = seedThought(ndb, 'Задача 1');
    const closed = seedThought(ndb, 'Задача 2');
    seedPropertyValue(ndb, open, statusDef, 'text', 'open');
    seedPropertyValue(ndb, open, priorityDef, 'number', 3);
    seedPropertyValue(ndb, open, doneDef, 'bool', false);
    seedPropertyValue(ndb, open, projectDef, 'thought_ref', project);
    seedPropertyValue(ndb, closed, statusDef, 'text', 'closed');
    seedPropertyValue(ndb, closed, priorityDef, 'number', 8);
    seedPropertyValue(ndb, closed, doneDef, 'bool', true);
    seedLink(ndb, project, open);
    seedLink(ndb, project, closed);

    const high = run(ndb, { properties: [{ property_id: priorityDef, operator: 'gte', value: 5 }] });
    assert.deepEqual(high.hits.map((h) => h.title), ['Задача 2']);

    const openTasks = run(ndb, { properties: [{ property_id: statusDef, operator: 'eq', value: 'open' }] });
    assert.deepEqual(openTasks.hits.map((h) => h.title), ['Задача 1']);

    const contains = run(ndb, { properties: [{ property_id: statusDef, operator: 'contains', value: 'clos' }] });
    assert.deepEqual(contains.hits.map((h) => h.title), ['Задача 2']);

    // `contains` — только строка (ошибка 9420a34c). Движок — вторая линия
    // после фасадов: прямой вызов (AST-лист, домен) тоже не stringify-ит
    // массив через запятую, а даёт явную VALIDATION_ERROR с теми же details.
    for (const bad of [['alpha'], ['al', 'pha'], 5] as const) {
      assert.throws(
        () =>
          run(ndb, {
            properties: [
              { property_id: statusDef, operator: 'contains', value: bad as string | number | string[] },
            ],
          }),
        (e: unknown) =>
          e instanceof EtnError &&
          e.code === 'VALIDATION_ERROR' &&
          (e.details as { operator?: string }).operator === 'contains',
        `contains ${JSON.stringify(bad)} обязан падать в движке`,
      );
    }

    const undone = run(ndb, { properties: [{ property_id: doneDef, operator: 'eq', value: false }] });
    assert.deepEqual(undone.hits.map((h) => h.title), ['Задача 1']);

    const inProject = run(ndb, {
      properties: [{ property_id: projectDef, operator: 'eq', value: project }],
    });
    assert.deepEqual(inProject.hits.map((h) => h.title), ['Задача 1']);

    // An unknown property_id no longer widens the candidate set: the condition
    // stays in the WHERE as a false clause («нет совпадений»), so the response
    // is empty (ошибки 090d0242/4f17cb73, 0.12.1). Previously the condition was
    // dropped silently, returning every active thought.
    const unknown = run(ndb, { properties: [{ property_id: randomUUID(), operator: 'eq', value: 'x' }] });
    assert.equal(unknown.total, 0);

    // Combining a property condition with the subtree filter.
    const combined = run(ndb, {
      in_subtree_of: project,
      properties: [{ property_id: priorityDef, operator: 'lt', value: 5 }],
    });
    assert.deepEqual(combined.hits.map((h) => h.title), ['Задача 1']);
  });

  it('AST not_contains с не-строкой: details.operator = "not_contains" (9420a34c)', () => {
    const ndb = createInMemoryNetworkDb();
    const statusDef = seedPropertyDefinition(ndb, 'status', 'text');
    const open = seedThought(ndb, 'Задача 1');
    seedPropertyValue(ndb, open, statusDef, 'text', 'open');

    // `not_contains` исполняется как отрицание `contains`, но диагностика
    // обязана называть ФАКТИЧЕСКИЙ оператор: проверка формы value стоит до
    // делегата (замечание верификатора круга 2). До правки `String(value)`
    // молча склеивал массив, а `details.operator` был "contains".
    const astLeaf = (value?: unknown): CanonicalQueryRequest => ({
      sort: 'alpha',
      order: 'asc',
      limit: 50,
      offset: 0,
      count: true,
      ast: {
        version: FILTER_AST_VERSION,
        filter: {
          entity: { kind: 'property', property_id: statusDef },
          operator: 'not_contains',
          // Отсутствие ключа — отдельная форма от `value: null`.
          ...(value === undefined ? {} : { value }),
        } as FilterAstNode,
      },
    });
    for (const bad of [['alpha'], ['al', 'pha'], [], 5, true, null] as const) {
      assert.throws(
        () => queryThoughts(ndb, 'u', astLeaf(bad), { emptyFilterMode: 'all', maxLimit: 100 }),
        (e: unknown) =>
          e instanceof EtnError &&
          e.code === 'VALIDATION_ERROR' &&
          (e.details as { operator?: string }).operator === 'not_contains',
        `AST not_contains ${JSON.stringify(bad)}: details.operator обязан быть "not_contains"`,
      );
    }

    // Отсутствие `value` — тоже не-строка: проверка формы стоит ДО делегата
    // `contains`, поэтому диагностика называет фактический оператор (в
    // фасадах `value` обязателен для сравнений, но движок страхует прямых
    // вызывающих — AST-лист приходит без `value`).
    assert.throws(
      () => queryThoughts(ndb, 'u', astLeaf(), { emptyFilterMode: 'all', maxLimit: 100 }),
      (e: unknown) =>
        e instanceof EtnError &&
        e.code === 'VALIDATION_ERROR' &&
        (e.details as { operator?: string }).operator === 'not_contains',
      'AST not_contains без value: details.operator обязан быть "not_contains"',
    );

    // Штатный `not_contains` строкой продолжает работать: «Задача 1» (open)
    // не содержит «clos».
    const hits = queryThoughts(ndb, 'u', astLeaf('clos'), {
      emptyFilterMode: 'all',
      maxLimit: 100,
    });
    assert.deepEqual(hits.items.map((t) => t.title), ['Задача 1']);
  });

  it('a property condition addressed by registry NAME equals the same addressed by property_id (ошибка 090d0242, 0.12.1)', () => {
    // Движок резолвит ссылку условия: registry id ИЛИ имя строки реестра
    // (`resolveConditionPropertyRef`). Обе формы обязаны дать один результат —
    // иначе адресация по имени молча выпадала бы из отбора.
    const ndb = createInMemoryNetworkDb();
    const statusDef = seedPropertyDefinition(ndb, 'статус', 'text');
    const open = seedThought(ndb, 'Задача 1');
    const closed = seedThought(ndb, 'Задача 2');
    seedPropertyValue(ndb, open, statusDef, 'text', 'открыта');
    seedPropertyValue(ndb, closed, statusDef, 'text', 'закрыта');

    const byId = run(ndb, { properties: [{ property_id: statusDef, operator: 'eq', value: 'открыта' }] });
    const byName = run(ndb, { properties: [{ property_id: 'статус', operator: 'eq', value: 'открыта' }] });
    assert.deepEqual(byId.hits.map((h) => h.title), ['Задача 1']);
    assert.deepEqual(byName.hits.map((h) => h.title), byId.hits.map((h) => h.title));
  });

  it('AST/плоское условие по имени: direction снимает коллизию, симметричное имя без direction — обе стороны (39325cea)', () => {
    // Проверка задачи нашла дыру класса: AST-лист (и веер) звали резолвер без
    // `direction`, и коллизия имён РАЗНЫХ свойств давала VALIDATION_ERROR даже
    // с явной стороной. Коллизию реестра сеет прямой SQL — валидация записи
    // такую сеть не создаст (сценарий старой сети/слияния слоёв).
    const ndb = createInMemoryNetworkDb();
    // «общее имя» — обратное имя первого свойства и прямое имя второго.
    const incomingType = seedLinkType(ndb, 'прямое', 'общее имя');
    seedPropertyDefinition(ndb, 'прямое', 'link', { link_type_id: incomingType });
    const outgoingType = seedLinkType(ndb, 'общее имя', 'другое');
    seedPropertyDefinition(ndb, 'общее имя', 'link', { link_type_id: outgoingType });
    // Симметричное свойство: одно имя, две стороны.
    const symmetricType = seedLinkType(ndb, 'см. также', 'см. также');
    seedPropertyDefinition(ndb, 'см. также', 'link', { link_type_id: symmetricType });

    const source = seedThought(ndb, 'Источник');
    const target = seedThought(ndb, 'Цель');
    const outgoingOwner = seedThought(ndb, 'Исход');
    const outgoingTarget = seedThought(ndb, 'Приёмник');
    seedLink(ndb, source, target, incomingType);
    seedLink(ndb, outgoingOwner, outgoingTarget, outgoingType);
    const x = seedThought(ndb, 'Узел X');
    const y = seedThought(ndb, 'Узел Y');
    seedLink(ndb, x, y, symmetricType);

    const astLeaf = (entity: Record<string, unknown>): CanonicalQueryRequest => ({
      sort: 'alpha',
      order: 'asc',
      limit: 50,
      offset: 0,
      count: true,
      ast: {
        version: FILTER_AST_VERSION,
        filter: { entity, operator: 'not_empty' } as FilterAstNode,
      },
    });
    const runAst = (entity: Record<string, unknown>) =>
      toMcpResponse(
        queryThoughts(ndb, 'u', astLeaf(entity), { emptyFilterMode: 'all', maxLimit: 200 }),
      );
    const hasTwoCandidates = (error: unknown): boolean =>
      error instanceof EtnError &&
      error.code === 'VALIDATION_ERROR' &&
      (error.details as { candidates?: unknown[] } | null)?.candidates?.length === 2;

    // AST-лист: явная сторона снимает неоднозначность имени РАЗНЫХ свойств.
    const astIn = runAst({ kind: 'property', property: 'общее имя', direction: 'in' });
    assert.deepEqual(astIn.hits.map((h) => h.title), ['Цель']);
    const astOut = runAst({ kind: 'property', property: 'общее имя', direction: 'out' });
    assert.deepEqual(astOut.hits.map((h) => h.title), ['Исход']);
    assert.throws(
      () => runAst({ kind: 'property', property: 'общее имя' }),
      hasTwoCandidates,
      'AST без direction: коллизия имён разных свойств — VALIDATION_ERROR с candidates',
    );

    // AST-лист симметричного имени без direction — обе стороны (не ошибка,
    // требование 4c9ed45a); с direction — названная сторона.
    const symmetricBoth = runAst({ kind: 'property', property: 'см. также' });
    assert.deepEqual(symmetricBoth.hits.map((h) => h.title).sort(), ['Узел X', 'Узел Y']);
    const symmetricOut = runAst({ kind: 'property', property: 'см. также', direction: 'out' });
    assert.deepEqual(symmetricOut.hits.map((h) => h.title), ['Узел X']);
    const symmetricIn = runAst({ kind: 'property', property: 'см. также', direction: 'in' });
    assert.deepEqual(symmetricIn.hits.map((h) => h.title), ['Узел Y']);

    // Плоское условие движка (тот же `propertyClauses`, что зовёт веер):
    // direction доезжает до резолвера и здесь.
    const flatIn = run(ndb, { properties: [{ property_id: 'общее имя', operator: 'not_empty', direction: 'in' }] });
    assert.deepEqual(flatIn.hits.map((h) => h.title), ['Цель']);
    const flatOut = run(ndb, { properties: [{ property_id: 'общее имя', operator: 'not_empty', direction: 'out' }] });
    assert.deepEqual(flatOut.hits.map((h) => h.title), ['Исход']);
    assert.throws(
      () => run(ndb, { properties: [{ property_id: 'общее имя', operator: 'not_empty' }] }),
      hasTwoCandidates,
      'плоское условие без direction: та же ошибка с candidates',
    );
  });

  it('property eq also matches ids inside multiple thought_ref arrays', () => {
    const ndb = createInMemoryNetworkDb();
    const projectDef = seedPropertyDefinition(ndb, 'team', 'thought_ref');
    const project = seedThought(ndb, 'Проект Бета');
    const member1 = seedThought(ndb, 'Задача 1');
    const member2 = seedThought(ndb, 'Задача 2');
    // A multiple thought_ref value: a JSON array of ids in value_thought_ref
    // (02-data-model.md §3.5).
    seedPropertyValue(ndb, member1, projectDef, 'thought_ref', JSON.stringify([project, member2]));
    seedPropertyValue(ndb, member2, projectDef, 'thought_ref', member2);

    // eq by an id inside the array matches; so does a plain single id.
    const viaArray = run(ndb, {
      properties: [{ property_id: projectDef, operator: 'eq', value: project }],
    });
    assert.deepEqual(viaArray.hits.map((h) => h.title), ['Задача 1']);
    const viaSingle = run(ndb, {
      properties: [{ property_id: projectDef, operator: 'eq', value: member2 }],
    });
    assert.deepEqual(
      viaSingle.hits.map((h) => h.title).sort(),
      ['Задача 1', 'Задача 2'],
    );
    // A look-alike id (prefix of a stored one) must not match.
    const lookAlike = run(ndb, {
      properties: [{ property_id: projectDef, operator: 'eq', value: `${project}x` }],
    });
    assert.equal(lookAlike.total, 0);
  });

  it('one condition «Статус = согласовано» matches thoughts of any type that attaches the property (0.6.5 registry, task 171a438e)', () => {
    // Same property id, several thought types: a single `eq` clause must
    // find them all (no (type, key) scoping, no `name`-based join).
    const ndb = createInMemoryNetworkDb();
    const typeTask = seedThoughtType(ndb, 'задача');
    const typeBug = seedThoughtType(ndb, 'ошибка');
    const typeTech = seedThoughtType(ndb, 'тех.проект');
    const statusDef = seedPropertyDefinition(ndb, 'Статус', 'text');

    const approvedTask = seedThought(ndb, 'Согласованная задача', { type_id: typeTask });
    const draftTask = seedThought(ndb, 'Черновик задачи', { type_id: typeTask });
    const approvedBug = seedThought(ndb, 'Согласованная ошибка', { type_id: typeBug });
    const approvedTech = seedThought(ndb, 'Согласованный тех.проект', { type_id: typeTech });
    const untyped = seedThought(ndb, 'Мысль без типа');

    seedPropertyValue(ndb, approvedTask, statusDef, 'text', 'согласовано');
    seedPropertyValue(ndb, draftTask, statusDef, 'text', 'черновик');
    seedPropertyValue(ndb, approvedBug, statusDef, 'text', 'согласовано');
    seedPropertyValue(ndb, approvedTech, statusDef, 'text', 'согласовано');
    seedPropertyValue(ndb, untyped, statusDef, 'text', 'согласовано');

    // No type filter — the registry id alone scopes the condition.
    const res = run(ndb, {
      properties: [{ property_id: statusDef, operator: 'eq', value: 'согласовано' }],
    });
    assert.equal(res.total, 4);
    assert.deepEqual(
      res.hits.map((h) => h.title).sort(),
      ['Мысль без типа', 'Согласованная задача', 'Согласованная ошибка', 'Согласованный тех.проект'].sort(),
    );

    // Adding a type filter narrows but does not change the addressing: the
    // condition keeps finding thoughts on every selected type.
    const onlyTasks = run(ndb, {
      type_id: [typeTask, typeBug],
      properties: [{ property_id: statusDef, operator: 'eq', value: 'согласовано' }],
    });
    assert.deepEqual(
      onlyTasks.hits.map((h) => h.title).sort(),
      ['Согласованная задача', 'Согласованная ошибка'],
    );
  });

  it('property condition selects the column from the property `value_type`, not from the supplied value runtime type', () => {
    // The same wire value `"5"` against a `number` property hits
    // `value_number` (5); against a `text` property it hits `value_text`
    // (the literal "5"). The runtime JS type of `value` no longer steers
    // the column — the registry row does.
    const ndb = createInMemoryNetworkDb();
    const numDef = seedPropertyDefinition(ndb, 'priority', 'number');
    const textDef = seedPropertyDefinition(ndb, 'tag', 'text');
    const numHit = seedThought(ndb, 'Числовая 5');
    const textHit = seedThought(ndb, 'Текст 5');
    seedPropertyValue(ndb, numHit, numDef, 'number', 5);
    seedPropertyValue(ndb, textHit, textDef, 'text', '5');

    const byNumber = run(ndb, { properties: [{ property_id: numDef, operator: 'eq', value: 5 }] });
    assert.deepEqual(byNumber.hits.map((h) => h.title), ['Числовая 5']);
    const byText = run(ndb, { properties: [{ property_id: textDef, operator: 'eq', value: '5' }] });
    assert.deepEqual(byText.hits.map((h) => h.title), ['Текст 5']);
  });

  it('rejects operators that do not match the addressed property `value_type`', () => {
    const ndb = createInMemoryNetworkDb();
    const boolDef = seedPropertyDefinition(ndb, 'done', 'bool');
    const target = seedThought(ndb, 'Выполнено');
    seedPropertyValue(ndb, target, boolDef, 'bool', true);

    // `bool` does not allow `gt`/`contains`: the value_type operator map
    // gives it `eq`/`ne` plus the presence pair `is_empty`/`not_empty`
    // (task 2dd47944; `false` is a value).
    assert.throws(
      () => run(ndb, { properties: [{ property_id: boolDef, operator: 'gt', value: 0 }] }),
      (e: unknown) => e instanceof EtnError && e.code === 'VALIDATION_ERROR',
    );
    assert.throws(
      () => run(ndb, { properties: [{ property_id: boolDef, operator: 'contains', value: 'true' }] }),
      (e: unknown) => e instanceof EtnError && e.code === 'VALIDATION_ERROR',
    );
  });

  it('filters by creation/update date ranges', () => {
    const ndb = createInMemoryNetworkDb();
    seedThought(ndb, 'Старая', { created_at: '2024-01-01T00:00:00.000Z' });
    seedThought(ndb, 'Новая', { created_at: '2025-06-15T12:00:00.000Z' });
    const res = run(ndb, { created_after: '2025-01-01T00:00:00.000Z' });
    assert.deepEqual(res.hits.map((h) => h.title), ['Новая']);
    const both = run(ndb, { created_before: '2025-01-01T00:00:00.000Z' });
    assert.deepEqual(both.hits.map((h) => h.title), ['Старая']);
  });

  it('sorts by updated_at desc and pages', () => {
    const ndb = createInMemoryNetworkDb();
    seedThought(ndb, 'A', { updated_at: '2024-01-01T00:00:00.000Z' });
    seedThought(ndb, 'B', { updated_at: '2025-01-01T00:00:00.000Z' });
    seedThought(ndb, 'C', { updated_at: '2026-01-01T00:00:00.000Z' });
    const res = run(ndb, { sort: 'updated_at', order: 'desc' });
    assert.deepEqual(res.hits.map((h) => h.title), ['C', 'B', 'A']);
    const page = run(ndb, { limit: 1, offset: 1, sort: 'title' });
    assert.deepEqual(page.hits.map((h) => h.title), ['B']);
  });

  it('reports truncation when the subtree walk hits maxNodes', () => {
    const ndb = createInMemoryNetworkDb();
    const root = seedThought(ndb, 'Root');
    for (let i = 0; i < 5; i++) {
      seedLink(ndb, root, seedThought(ndb, `Leaf ${i}`));
    }
    const res = run(ndb, { in_subtree_of: root }, 3);
    assert.equal(res.truncated, true);
    assert.equal(res.reason, 'max_nodes');
    assert.ok((res.total ?? 0) <= 3);
  });

  // ===========================================================================
  // Фасадное пред-сужение поддерева при пустом наборе критериев (ошибка
  // a9bf5bb5; та же причина — ошибка de30602c, задача 112c311e).
  //
  // Явные `active: "any"` и `trashed: "any"` снимают оба умолчания видимости;
  // если других критериев нет, листьев AST не остаётся — но `in_subtree_of` /
  // `parent_ids` остаётся критерием запроса: пустое поддерево даёт пустую
  // выдачу, непустое — ограничение поверх базового WHERE, а не «вся сеть».
  // ===========================================================================

  describe('фасадное пред-сужение поддерева (ошибка a9bf5bb5)', () => {
    /** Сцена: корень S с тремя потомками (живой/неактуальный/корзинный) и чужак вне сцены. */
    function seedScene(ndb: NetworkDb) {
      const scene = seedThought(ndb, 'Сцена');
      const live = seedThought(ndb, 'Живая мысль сцены');
      const inactive = seedThought(ndb, 'Неактуальная мысль сцены', { active: 0 });
      const trashed = seedThought(ndb, 'Помеченная мысль сцены');
      markTrashed(ndb, trashed);
      const foreign = seedThought(ndb, 'Живая мысль вне сцены');
      seedLink(ndb, scene, live);
      seedLink(ndb, scene, inactive);
      seedLink(ndb, scene, trashed);
      return { scene, live, inactive, trashed, foreign };
    }

    it('active "any" + trashed "any": поддерево, включая неактуальную и помеченную, и только оно', () => {
      const ndb = createInMemoryNetworkDb();
      const { scene, live, inactive, trashed, foreign } = seedScene(ndb);

      const res = run(ndb, {
        in_subtree_of: scene,
        max_depth: 1,
        active: 'any',
        trashed: 'any',
      });
      assert.deepEqual(
        res.hits.map((h) => h.id).sort(),
        [scene, live, inactive, trashed].sort(),
        'выдача — сцена целиком, включая неактуальную и помеченную',
      );
      assert.equal(res.total, 4, 'счётчик — по поддереву, а не по всей сети');
      assert.equal(res.hits.some((h) => h.id === foreign), false, 'вне поддерева — ничего');
      const depths = new Map(res.hits.map((h) => [h.id, h.depth]));
      assert.equal(depths.get(scene), 0);
      assert.equal(depths.get(trashed), 1);
    });

    it('связка с keywords: слово ищется внутри поддерева (поведение не изменилось)', () => {
      const ndb = createInMemoryNetworkDb();
      const { scene, live, foreign } = seedScene(ndb);
      // Одно и то же слово есть в сцене и вне её: без поддерева — обе мысли…
      const withoutSubtree = run(ndb, { keywords: 'жив*', active: 'any', trashed: 'any' });
      assert.deepEqual(withoutSubtree.hits.map((h) => h.id).sort(), [live, foreign].sort());
      // …с поддеревом — только мысль сцены (лист keywords держит AST непустым).
      const inSubtree = run(ndb, {
        in_subtree_of: scene,
        max_depth: 1,
        keywords: 'жив*',
        active: 'any',
        trashed: 'any',
      });
      assert.deepEqual(inSubtree.hits.map((h) => h.id), [live]);
      assert.equal(inSubtree.total, 1);
    });

    it('пустое поддерево — пустая выдача, а не вся сеть', () => {
      const ndb = createInMemoryNetworkDb();
      seedScene(ndb);
      const res = run(ndb, {
        in_subtree_of: randomUUID(),
        max_depth: 1,
        active: 'any',
        trashed: 'any',
      });
      assert.equal(res.total, 0);
      assert.deepEqual(res.hits, []);
    });

    it('прямой вызов движка: пустой обход поддерева (include_roots: false) — 0 строк, а не вся сеть', () => {
      const ndb = createInMemoryNetworkDb();
      seedScene(ndb);
      const leaf = seedThought(ndb, 'Одиночная мысль без связей');
      // Оба фасада всегда ставят `include_roots: true`, поэтому пустой обход
      // (`walk.depths.size === 0` — ветка `WHERE 0`, query-service.ts:4088)
      // достижим только прямым вызовом движка: лист-корень не включается
      // (`include_roots: false`), детей у него нет — кандидатов ноль.
      const res = queryThoughts(
        ndb,
        'u',
        {
          active: 'any',
          trashed: 'any',
          subtree: {
            roots: [leaf],
            include_roots: false,
            max_depth: 1,
            include_inactive_links: false,
          },
          sort: 'alpha',
          order: 'asc',
          limit: 50,
          offset: 0,
          count: true,
        },
        { emptyFilterMode: 'all', maxLimit: 200 },
      );
      assert.equal(res.total, 0, 'пустой обход — WHERE 0, а не WHERE 1=1');
      assert.deepEqual(res.items, []);
    });

    it('REST-эквивалент: parent_ids + show_inactive + trashed подчиняются тому же правилу', () => {
      const ndb = createInMemoryNetworkDb();
      const { scene, live, inactive, trashed, foreign } = seedScene(ndb);

      // `show_inactive` → active 'any', `trashed: true` → trashed 'any': других
      // листьев у фильтра нет — ровно случай ошибки a9bf5bb5.
      const res = runRestQuery(ndb, {
        parent_ids: [scene],
        show_inactive: true,
        trashed: true,
        sort: 'alpha',
        order: 'asc',
      });
      assert.deepEqual(
        res.items.map((t) => t.id).sort(),
        [scene, live, inactive, trashed].sort(),
        'REST-путь: только поддерево, включая неактуальную и помеченную',
      );
      assert.equal(res.total, 4);
      assert.equal(res.items.some((t) => t.id === foreign), false);
    });

    it('умолчания видимости не изменились: без флагов — только живые узлы поддерева', () => {
      const ndb = createInMemoryNetworkDb();
      const { scene, live, inactive, trashed } = seedScene(ndb);

      // MCP-умолчания: active 'true' / trashed 'false'.
      const viaMcp = run(ndb, { in_subtree_of: scene, max_depth: 1 });
      assert.deepEqual(viaMcp.hits.map((h) => h.id).sort(), [scene, live].sort());
      assert.equal(viaMcp.total, 2);
      assert.equal(viaMcp.hits.some((h) => h.id === inactive || h.id === trashed), false);

      // REST-умолчания: те же active 'true' и корзина выключена.
      const viaRest = runRestQuery(ndb, { parent_ids: [scene], sort: 'alpha', order: 'asc' });
      assert.deepEqual(viaRest.items.map((t) => t.id).sort(), [scene, live].sort());
      assert.equal(viaRest.total, 2);

      // Явный active: 'false' по-прежнему даёт только неактуальные узлы поддерева.
      const onlyInactive = run(ndb, { in_subtree_of: scene, max_depth: 1, active: 'false' });
      assert.deepEqual(onlyInactive.hits.map((h) => h.id), [inactive]);
    });
  });

  // ===========================================================================
  // Задача 20effcbd (0.8.1): отбор по свойствам-связям + операторы наборов.
  // ===========================================================================

  describe('link property conditions (задача 20effcbd)', () => {
    it('eq/ne by a specific target work in the direct direction (owner = source)', () => {
      const ndb = createInMemoryNetworkDb();
      const lt = seedLinkType(ndb, 'зависит от', 'используется в');
      const propId = seedPropertyDefinition(ndb, 'зависит от', 'link', {
        link_type_id: lt,
        direction: 'out',
      });
      const a = seedThought(ndb, 'A');
      const b = seedThought(ndb, 'B');
      seedThought(ndb, 'C');
      seedLink(ndb, a, b, lt); // A --зависит от--> B

      const eqB = run(ndb, { properties: [{ property_id: propId, operator: 'eq', value: b }] });
      assert.deepEqual(eqB.hits.map((h) => h.title), ['A']);

      const neB = run(ndb, { properties: [{ property_id: propId, operator: 'ne', value: b }] });
      assert.deepEqual(neB.hits.map((h) => h.title).sort(), ['B', 'C']);
    });

    it('eq/ne with a boolean value test presence of the link type regardless of target', () => {
      const ndb = createInMemoryNetworkDb();
      const lt = seedLinkType(ndb, 'зависит от', 'используется в');
      const propId = seedPropertyDefinition(ndb, 'зависит от', 'link', {
        link_type_id: lt,
        direction: 'out',
      });
      const a = seedThought(ndb, 'A');
      const b = seedThought(ndb, 'B');
      seedThought(ndb, 'C');
      seedLink(ndb, a, b, lt);

      const hasLink = run(ndb, { properties: [{ property_id: propId, operator: 'eq', value: true }] });
      assert.deepEqual(hasLink.hits.map((h) => h.title), ['A']);

      const noLink = run(ndb, { properties: [{ property_id: propId, operator: 'eq', value: false }] });
      assert.deepEqual(noLink.hits.map((h) => h.title).sort(), ['B', 'C']);

      // `ne` is the mirror of `eq` for booleans (De Morgan).
      const neTrue = run(ndb, { properties: [{ property_id: propId, operator: 'ne', value: true }] });
      assert.deepEqual(neTrue.hits.map((h) => h.title).sort(), noLink.hits.map((h) => h.title).sort());
      const neFalse = run(ndb, { properties: [{ property_id: propId, operator: 'ne', value: false }] });
      assert.deepEqual(neFalse.hits.map((h) => h.title), hasLink.hits.map((h) => h.title));
    });

    it('works in the reverse direction too (owner = target)', () => {
      const ndb = createInMemoryNetworkDb();
      const lt = seedLinkType(ndb, 'зависит от', 'используется в');
      // «используется в» — обратное свойство (direction: 'in'): владелец — цель ребра.
      const usedInProp = seedPropertyDefinition(ndb, 'используется в', 'link', {
        link_type_id: lt,
        direction: 'in',
      });
      const a = seedThought(ndb, 'A');
      const b = seedThought(ndb, 'B');
      seedLink(ndb, a, b, lt); // A --зависит от--> B, т.е. «B используется в A».

      const usedInA = run(ndb, {
        properties: [{ property_id: usedInProp, operator: 'eq', value: a }],
      });
      assert.deepEqual(usedInA.hits.map((h) => h.title), ['B']);

      const anyOf = run(ndb, {
        properties: [{ property_id: usedInProp, operator: 'any_of', value: [a] }],
      });
      assert.deepEqual(anyOf.hits.map((h) => h.title), ['B']);
    });

    // Задача df992826: условие адресует ОБЕ стороны свойства-связи по имени.
    it('addresses both sides of a link property by its forward/reverse name (задача df992826)', () => {
      const ndb = createInMemoryNetworkDb();
      const lt = seedLinkType(ndb, 'организации категории', 'категория организации');
      const propId = seedPropertyDefinition(ndb, 'организации категории', 'link', {
        link_type_id: lt,
      });
      const category = seedThought(ndb, 'Категория');
      const org = seedThought(ndb, 'Организация');
      seedLink(ndb, category, org, lt); // Категория --организации категории--> Организация

      // Прямое имя адресует сторону источника (`out`) — как и раньше.
      const forward = run(ndb, {
        properties: [{ property_id: 'организации категории', operator: 'eq', value: org }],
      });
      assert.deepEqual(forward.hits.map((h) => h.title), ['Категория']);

      // Обратное имя — сторону цели (`in`): организации текущей категории.
      const reverse = run(ndb, {
        properties: [{ property_id: 'категория организации', operator: 'eq', value: category }],
      });
      assert.deepEqual(reverse.hits.map((h) => h.title), ['Организация']);

      // Адресация по registry id сохраняет прежнее поведение (направление из config).
      const byId = run(ndb, {
        properties: [{ property_id: propId, operator: 'eq', value: org }],
      });
      assert.deepEqual(byId.hits.map((h) => h.title), ['Категория']);
    });

    it('rejects a property name that collides between sides of different link properties (задача df992826)', () => {
      const ndb = createInMemoryNetworkDb();
      // «общее имя» — обратное имя первого свойства и прямое имя второго.
      const lt1 = seedLinkType(ndb, 'прямое', 'общее имя');
      const lt2 = seedLinkType(ndb, 'общее имя', 'другое');
      seedPropertyDefinition(ndb, 'прямое', 'link', { link_type_id: lt1 });
      seedPropertyDefinition(ndb, 'общее имя', 'link', { link_type_id: lt2 });
      seedThought(ndb, 'A');

      assert.throws(
        () => run(ndb, { properties: [{ property_id: 'общее имя', operator: 'eq', value: 'x' }] }),
        /is ambiguous/,
      );
    });

    it('any_of/all_of/none_of on a link property test the whole set of edge targets', () => {
      const ndb = createInMemoryNetworkDb();
      const lt = seedLinkType(ndb, 'зависит от', 'используется в');
      const propId = seedPropertyDefinition(ndb, 'зависит от', 'link', {
        link_type_id: lt,
        direction: 'out',
      });
      const x = seedThought(ndb, 'X');
      const y = seedThought(ndb, 'Y');
      const z = seedThought(ndb, 'Z');
      const w = seedThought(ndb, 'W'); // not referenced by X
      seedLink(ndb, x, y, lt);
      seedLink(ndb, x, z, lt);

      const anyOfYW = run(ndb, {
        properties: [{ property_id: propId, operator: 'any_of', value: [y, w] }],
      });
      assert.deepEqual(anyOfYW.hits.map((h) => h.title), ['X']);

      const allOfYZ = run(ndb, {
        properties: [{ property_id: propId, operator: 'all_of', value: [y, z] }],
      });
      assert.deepEqual(allOfYZ.hits.map((h) => h.title), ['X']);

      const allOfYW = run(ndb, {
        properties: [{ property_id: propId, operator: 'all_of', value: [y, w] }],
      });
      assert.equal(allOfYW.total, 0);

      const noneOfW = run(ndb, {
        properties: [{ property_id: propId, operator: 'none_of', value: [w] }],
      });
      assert.ok(noneOfW.hits.some((h) => h.title === 'X'));

      const noneOfY = run(ndb, {
        properties: [{ property_id: propId, operator: 'none_of', value: [y] }],
      });
      assert.ok(!noneOfY.hits.some((h) => h.title === 'X'));
    });

    it('a misconfigured link property (no link_type_id, not structural) matches nothing instead of throwing', () => {
      const ndb = createInMemoryNetworkDb();
      const propId = seedPropertyDefinition(ndb, 'битое свойство-связь', 'link', {});
      seedThought(ndb, 'Кто-то');
      const res = run(ndb, { properties: [{ property_id: propId, operator: 'eq', value: true }] });
      assert.equal(res.total, 0);
    });

    it('structural link properties («Родители»/«Потомки», migration 039) project untyped edges', () => {
      const ndb = createInMemoryNetworkDb();
      const PARENTS_PROP_ID = '00000000-0000-4000-8000-0000000000c1'; // direction: in
      const CHILDREN_PROP_ID = '00000000-0000-4000-8000-0000000000c2'; // direction: out
      const root = seedThought(ndb, 'Root');
      const child = seedThought(ndb, 'Child');
      seedLink(ndb, root, child); // untyped edge — type_id NULL

      const rootHasChild = run(ndb, {
        properties: [{ property_id: CHILDREN_PROP_ID, operator: 'any_of', value: [child] }],
      });
      assert.deepEqual(rootHasChild.hits.map((h) => h.title), ['Root']);

      const childHasParent = run(ndb, {
        properties: [{ property_id: PARENTS_PROP_ID, operator: 'eq', value: root }],
      });
      assert.deepEqual(childHasParent.hits.map((h) => h.title), ['Child']);
    });

    it('rejects an eq/ne value that is neither a thought id (string) nor a boolean', () => {
      const ndb = createInMemoryNetworkDb();
      const lt = seedLinkType(ndb, 'связано с', 'связано с');
      const propId = seedPropertyDefinition(ndb, 'связано с', 'link', {
        link_type_id: lt,
        direction: 'out',
      });
      seedThought(ndb, 'A');
      assert.throws(
        () => run(ndb, { properties: [{ property_id: propId, operator: 'eq', value: 5 }] }),
        (e: unknown) => e instanceof EtnError && e.code === 'VALIDATION_ERROR',
      );
    });
  });

  describe('set operators any_of/all_of/none_of on ordinary multiple properties (задача 20effcbd)', () => {
    it('work on a multiple thought_ref property (JSON array in value_thought_ref)', () => {
      const ndb = createInMemoryNetworkDb();
      const teamDef = seedPropertyDefinition(ndb, 'команда', 'thought_ref');
      const project = seedThought(ndb, 'Проект');
      const member1 = seedThought(ndb, 'Участник 1');
      const member2 = seedThought(ndb, 'Участник 2');
      seedThought(ndb, 'Без значения');
      seedPropertyValue(ndb, member1, teamDef, 'thought_ref', JSON.stringify([project, member2]));
      seedPropertyValue(ndb, member2, teamDef, 'thought_ref', member2);
      // `control` has no property_values row at all for this property.

      const anyOfProject = run(ndb, {
        properties: [{ property_id: teamDef, operator: 'any_of', value: [project] }],
      });
      assert.deepEqual(anyOfProject.hits.map((h) => h.title), ['Участник 1']);

      const allOfBoth = run(ndb, {
        properties: [{ property_id: teamDef, operator: 'all_of', value: [project, member2] }],
      });
      assert.deepEqual(allOfBoth.hits.map((h) => h.title), ['Участник 1']);

      const allOfJustMember2 = run(ndb, {
        properties: [{ property_id: teamDef, operator: 'all_of', value: [member2] }],
      });
      assert.deepEqual(
        allOfJustMember2.hits.map((h) => h.title).sort(),
        ['Участник 1', 'Участник 2'],
      );

      const noneOfProject = run(ndb, {
        properties: [{ property_id: teamDef, operator: 'none_of', value: [project] }],
      });
      assert.deepEqual(
        noneOfProject.hits.map((h) => h.title).sort(),
        ['Без значения', 'Проект', 'Участник 2'].sort(),
      );
    });

    it('work on a multiple url property (JSON array in value_text)', () => {
      const ndb = createInMemoryNetworkDb();
      const linksDef = seedPropertyDefinition(ndb, 'ссылки', 'url', { multiple: true });
      const withBoth = seedThought(ndb, 'С обеими');
      const withOne = seedThought(ndb, 'С одной');
      seedPropertyValue(
        ndb,
        withBoth,
        linksDef,
        'url',
        JSON.stringify(['https://a.example', 'https://b.example']),
      );
      seedPropertyValue(ndb, withOne, linksDef, 'url', 'https://a.example');

      const anyOfA = run(ndb, {
        properties: [{ property_id: linksDef, operator: 'any_of', value: ['https://a.example'] }],
      });
      assert.deepEqual(anyOfA.hits.map((h) => h.title).sort(), ['С обеими', 'С одной']);

      const allOfBoth = run(ndb, {
        properties: [
          {
            property_id: linksDef,
            operator: 'all_of',
            value: ['https://a.example', 'https://b.example'],
          },
        ],
      });
      assert.deepEqual(allOfBoth.hits.map((h) => h.title), ['С обеими']);

      const noneOfB = run(ndb, {
        properties: [{ property_id: linksDef, operator: 'none_of', value: ['https://b.example'] }],
      });
      assert.deepEqual(noneOfB.hits.map((h) => h.title), ['С одной']);
    });

    it('rejects an empty value array', () => {
      const ndb = createInMemoryNetworkDb();
      const teamDef = seedPropertyDefinition(ndb, 'команда 2', 'thought_ref');
      seedThought(ndb, 'X');
      assert.throws(
        () => run(ndb, { properties: [{ property_id: teamDef, operator: 'any_of', value: [] }] }),
        (e: unknown) => e instanceof EtnError && e.code === 'VALIDATION_ERROR',
      );
    });

    it('rejects any_of/all_of/none_of on value_types that do not support sets (e.g. number)', () => {
      const ndb = createInMemoryNetworkDb();
      const priorityDef = seedPropertyDefinition(ndb, 'приоритет 2', 'number');
      seedThought(ndb, 'X');
      assert.throws(
        () =>
          run(ndb, { properties: [{ property_id: priorityDef, operator: 'any_of', value: ['1'] }] }),
        (e: unknown) => e instanceof EtnError && e.code === 'VALIDATION_ERROR',
      );
    });
  });
});

/**
 * Этап 4 тех.проекта e29c0f00: keyset-пагинация вместо OFFSET (требование
 * 3f2fdc41, ADR 5f6cb775), COUNT только по явному флагу (5adebf61) и поиск
 * keywords через индекс `fts_thought_names` (314cbb8d).
 */
describe(
  'query service: keyset, COUNT по флагу, FTS-префикс (этап 4)',
  { skip: !nativeAvailable() },
  () => {
    /** Канонический запрос движка (не MCP-форма): сортировка/пагинация явно. */
    function canon(over: Partial<CanonicalQueryRequest> = {}): CanonicalQueryRequest {
      return { sort: 'alpha', order: 'asc', limit: 2, offset: 0, ...over };
    }

    it('COUNT считается только по явному флагу; хвост сообщает has_more', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        for (const title of ['Alpha', 'Beta', 'Gamma']) seedThought(ndb, title);

        const plain = queryThoughts(ndb, 'u', canon({ limit: 2 }));
        assert.equal(plain.total, null, 'без флага COUNT не считается');
        assert.equal(plain.has_more, true);
        assert.equal(plain.items.length, 2);

        const counted = queryThoughts(ndb, 'u', canon({ limit: 2, count: true }));
        assert.equal(counted.total, 3);
        assert.equal(counted.has_more, true);

        const lastPage = queryThoughts(ndb, 'u', canon({ limit: 10, count: true }));
        assert.equal(lastPage.total, 3);
        assert.equal(lastPage.has_more, false);
        assert.equal(lastPage.next_cursor, null, 'последняя страница курсора не отдаёт');
      } finally {
        ndb.close();
      }
    });

    it('keyset-курсор: обход страниц не теряет и не дублирует строки', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const titles = Array.from({ length: 7 }, (_, i) => `Мысль ${i}`);
        // Одинаковые ключи сортировки — порядок держится только добором `id`.
        for (const title of titles) seedThought(ndb, title, { created_at: '2024-01-01T00:00:00Z' });

        for (const sort of ['created', 'alpha', 'viewed'] as const) {
          const expected = queryThoughts(ndb, 'u', canon({ sort, limit: 50, count: true })).items.map(
            (i) => i.title,
          );
          const seen: string[] = [];
          let cursor: string | undefined;
          for (let guard = 0; guard < 20; guard += 1) {
            const page = queryThoughts(ndb, 'u', canon({ sort, limit: 2, cursor }));
            seen.push(...page.items.map((i) => i.title));
            if (!page.has_more) {
              assert.equal(page.next_cursor, null);
              break;
            }
            assert.equal(typeof page.next_cursor, 'string');
            cursor = page.next_cursor as string;
          }
          assert.deepEqual(seen, expected, `обход по ${sort} совпадает со сплошной страницей`);
          assert.equal(new Set(seen).size, titles.length, `обход по ${sort} не дублирует строки`);
        }
      } finally {
        ndb.close();
      }
    });

    it('ключ сортировки в курсоре обязан совпадать с запросом', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        for (const title of ['Alpha', 'Beta', 'Gamma']) seedThought(ndb, title);
        const page = queryThoughts(ndb, 'u', canon({ limit: 2 }));
        assert.throws(
          () => queryThoughts(ndb, 'u', canon({ limit: 2, cursor: page.next_cursor as string, order: 'desc' })),
          (e: unknown) => e instanceof EtnError && e.code === 'VALIDATION_ERROR',
        );
        assert.throws(
          () => queryThoughts(ndb, 'u', canon({ limit: 2, cursor: 'not-a-cursor' })),
          (e: unknown) => e instanceof EtnError && e.code === 'VALIDATION_ERROR',
        );
      } finally {
        ndb.close();
      }
    });

    it('keywords использует индекс fts_thought_names в плане запроса', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        seedThought(ndb, 'Счётчик электричества');
        seedThought(ndb, 'Смета');

        const captured: string[] = [];
        const orig = ndb.prepare.bind(ndb) as (sql: string) => unknown;
        (ndb as unknown as { prepare: (sql: string) => unknown }).prepare = (sql: string) => {
          captured.push(sql);
          return orig(sql);
        };
        try {
          queryThoughts(ndb, 'u', canon({ keywords: 'счет*', count: true }));
        } finally {
          (ndb as unknown as { prepare: (sql: string) => unknown }).prepare = orig;
        }

        const sql = captured.find((s) => s.includes('fts_thought_names MATCH'));
        assert.ok(sql, 'движок обязан строить FTS-сужатель для include-слова');
        // Планирование не исполняет запрос — параметры можно заменить NULL.
        const rows = ndb.prepare(`EXPLAIN QUERY PLAN ${(sql as string).replace(/\?/g, 'NULL')}`).all() as Array<{ detail: string }>;
        const details = rows.map((r) => r.detail).join(' | ');
        assert.ok(details.includes('fts_thought_names'), `план обязан брать FTS-индекс: ${details}`);
      } finally {
        ndb.close();
      }
    });
  },
);
