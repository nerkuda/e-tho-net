/**
 * Третий режим «в иерархии» — набор типов связей (задача 60021b4f; требование
 * ad129d4c, ADR 421dc47d). Покрывает:
 *
 *   * исполнение `mode: "link_types"` у «Родителей», «Потомков», «Мысли»,
 *     свойства-связи и значения-под-выборки — общий AST-движок;
 *   * раскрытие подтипов типов связей НА ИСПОЛНЕНИИ (новый подтип не требует
 *     пересохранения отбора);
 *   * `include_untyped` и `{ all: true }` (эквивалент `all_links`);
 *   * кэш поддеревьев: одни корни и РАЗНЫЕ наборы — разные поддеревья (иначе
 *     тихо неверный отбор, ADR 421dc47d п.9);
 *   * «Цели» хроники, «Владельцы» вложений, поиск и `views.run` исполняют те же
 *     рёбра (требование eee4ccad — режим во всех применимых местах);
 *   * старые режимы без `link_types` исполняются как прежде (регресс).
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';

import DatabaseConstructor from 'better-sqlite3';

import { createInMemoryNetworkDb } from '../src/db/network-db.js';
import type { NetworkDb } from '../src/db/network-db.js';
import { createAttachmentResult, searchAttachmentsByAst } from '../src/domain/attachment-service.js';
import { parseChronicleQueryBody, queryChronicle } from '../src/domain/chronicle-service.js';
import { diagnoseFilterAst } from '../src/domain/filter-diagnostics.js';
import {
  queryThoughts,
  type ThoughtQueryRequest as CanonicalQueryRequest,
} from '../src/domain/query-service.js';
import { search } from '../src/domain/search-service.js';
import { executeViewDefinitionForThought } from '../src/domain/thought-type-views-service.js';
import {
  apiCreateThought,
  authHeaders,
  buildRestContext,
  closeRestContext,
  type RestTestContext,
} from './rest-helpers.js';
import { EtnError, FILTER_AST_VERSION, typeNameKey, type FilterAst, type FilterAstNode } from '@etn/shared';

const BASE_LAYER = '00000000-0000-4000-8000-0000000000ba5e';
const USER = '00000000-0000-4000-8000-000000000001';
const NOW = new Date('2024-03-15T12:00:00.000Z');

function nativeAvailable(): boolean {
  try {
    const db = new DatabaseConstructor(':memory:');
    db.close();
    return true;
  } catch {
    return false;
  }
}

function seedThought(ndb: NetworkDb, title: string): string {
  const id = randomUUID();
  ndb
    .prepare(
      `INSERT INTO thoughts (id, title, title_norm, type_id, active, is_protected, is_root,
                             version, created_at, created_by, updated_at, updated_by)
       VALUES (?, ?, ?, NULL, 1, 0, 0, 1, '2024-01-01T00:00:00.000Z', 'u', '2024-01-01T00:00:00.000Z', 'u')`,
    )
    .run(id, title, title.normalize('NFC').trim().toLowerCase());
  return id;
}

function seedLinkType(ndb: NetworkDb, nameForward: string, parentId: string | null = null): string {
  const id = randomUUID();
  ndb
    .prepare(
      `INSERT INTO link_types (id, parent_id, name_forward, name_forward_key, name_reverse,
                               name_reverse_key, version, created_at, updated_at, created_by)
       VALUES (?, ?, ?, lower(?), ?, lower(?), 1, '2024-01-01T00:00:00.000Z', '2024-01-01T00:00:00.000Z', 'u')`,
    )
    .run(id, parentId, nameForward, nameForward, `${nameForward}-обратно`, `${nameForward}-обратно`);
  return id;
}

function seedLink(
  ndb: NetworkDb,
  sourceId: string,
  targetId: string,
  typeId: string | null = null,
): void {
  ndb
    .prepare(
      `INSERT INTO links (id, source_id, target_id, type_id, active, marked_for_deletion, version,
                          created_at, updated_at, created_by, updated_by)
       VALUES (?, ?, ?, ?, 1, 0, 1, '2024', '2024', 'u', 'u')`,
    )
    .run(randomUUID(), sourceId, targetId, typeId);
}

function seedLinkProperty(ndb: NetworkDb, name: string, config: Record<string, unknown>): string {
  const id = randomUUID();
  ndb
    .prepare(
      `INSERT INTO properties (id, layer_id, name, name_key, value_type, config, description, created_at, updated_at)
       VALUES (?, ?, ?, lower(?), 'link', ?, NULL, '2024', '2024')`,
    )
    .run(id, BASE_LAYER, name, name, JSON.stringify(config));
  return id;
}

/** Прямая вставка хроно-записи с привязкой к мысли-цели (`comment_targets`). */
function seedChronicleEntry(ndb: NetworkDb, targetId: string, title: string): string {
  const id = randomUUID();
  ndb
    .prepare(
      `INSERT INTO comments (id, layer_id, owner_type, owner_id, kind, title, body_md, body_html,
                             valid_from, valid_to, use_time, version,
                             created_at, updated_at, created_by, updated_by, created_at_ms, updated_at_ms)
       VALUES (?, ?, 'thought', ?, 'chronological', ?, 'текст', '<p>текст</p>', ?, ?, 0, 1,
               '2024', '2024', 'u', 'u', 0, 0)`,
    )
    .run(id, ndb.layerId, targetId, title, '2024-03-01T00:00:00.000Z', '2024-03-01T00:00:00.000Z');
  ndb
    .prepare(
      `INSERT INTO comment_targets (id, comment_id, owner_type, owner_id)
       VALUES (?, ?, 'thought', ?)`,
    )
    .run(randomUUID(), id, targetId);
  return id;
}

/** Корень AST из узла (версия подставляется автоматически). */
function ast(filter: FilterAstNode): FilterAst {
  return { version: FILTER_AST_VERSION, filter };
}

/** Лист-условие по операнду; `linkTypes` — объект набора третьего режима. */
function leaf(
  entity: Record<string, unknown>,
  operator: string,
  value?: unknown,
  linkTypes?: Record<string, unknown>,
): FilterAstNode {
  const base: Record<string, unknown> = { entity, operator };
  if (value !== undefined) base['value'] = value;
  if (linkTypes !== undefined) {
    base['mode'] = 'link_types';
    base['link_types'] = linkTypes;
  }
  return base as unknown as FilterAstNode;
}

/**
 * Ожидание красной диагностики `entity_deleted` с точным путём и причиной
 * `filter_entity_deleted` (замечание приёмки 60021b4f: тест держал только код).
 */
function isDeletedEntityError(expectedPath: string): (error: unknown) => boolean {
  return (error: unknown): boolean => {
    assert.ok(error instanceof EtnError, `ожидали EtnError, получили ${String(error)}`);
    assert.equal(error.code, 'VALIDATION_ERROR');
    const details = error.details as {
      reason?: string;
      diagnostics?: Array<{ code: string; path: string }>;
    };
    assert.equal(
      details.reason,
      'filter_entity_deleted',
      `неверная причина отказа: ${JSON.stringify(error.details)}`,
    );
    assert.ok(
      details.diagnostics?.some(
        (entry) => entry.code === 'entity_deleted' && entry.path === expectedPath,
      ),
      `нет красной диагностики entity_deleted по пути ${expectedPath}: ${JSON.stringify(error.details)}`,
    );
    return true;
  };
}

/** Прогнать AST через единый исполнитель и вернуть отсортированные заголовки. */
function runAst(ndb: NetworkDb, tree: FilterAst): string[] {
  const req: CanonicalQueryRequest = {
    sort: 'alpha',
    order: 'asc',
    limit: 200,
    offset: 0,
    count: true,
    ast: tree,
  };
  const res = queryThoughts(ndb, 'u', req, { emptyFilterMode: 'all', maxLimit: 200 });
  return res.items.map((i) => i.title).sort();
}

/**
 * Граф уровней: `root` — источник, три потомка разной природы:
 *   * `typed` — типизированное ребро типа `A` (подтип `A1`),
 *   * `struct` — нетипизированное (структурное) ребро,
 *   * `other` — типизированное ребро чужого типа `B`.
 */
interface Fixture {
  ndb: NetworkDb;
  root: string;
  typed: string;
  struct: string;
  other: string;
  typeA: string;
  typeA1: string;
  typeB: string;
}

function buildFixture(): Fixture {
  const ndb = createInMemoryNetworkDb();
  const typeA = seedLinkType(ndb, 'Входит в книгу');
  const typeA1 = seedLinkType(ndb, 'Входит в главу', typeA);
  const typeB = seedLinkType(ndb, 'Ссылается');
  const root = seedThought(ndb, 'root');
  const typed = seedThought(ndb, 'typed');
  const struct = seedThought(ndb, 'struct');
  const other = seedThought(ndb, 'other');
  seedLink(ndb, root, typed, typeA1); // подтип — раскрывается на исполнении
  seedLink(ndb, root, struct, null);
  seedLink(ndb, root, other, typeB);
  return { ndb, root, typed, struct, other, typeA, typeA1, typeB };
}

describe(
  'третий режим «в иерархии»: набор типов связей (60021b4f)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('«Родители»: набор типов исполняется, подтипы раскрываются, include_untyped и all', () => {
      const f = buildFixture();
      try {
        // Старый режим без link_types — только структурное ребро.
        assert.deepEqual(runAst(f.ndb, ast(leaf({ kind: 'parents' }, 'in_hierarchy', [f.root]))), [
          'struct',
        ]);
        // Набор одного типа: потомок по ребру подтипа (раскрытие с подтипами).
        assert.deepEqual(
          runAst(
            f.ndb,
            ast(leaf({ kind: 'parents' }, 'in_hierarchy', [f.root], { type_ids: [f.typeA] })),
          ),
          ['typed'],
        );
        // `include_untyped` добавляет нетипизированное ребро.
        assert.deepEqual(
          runAst(
            f.ndb,
            ast(
              leaf({ kind: 'parents' }, 'in_hierarchy', [f.root], {
                type_ids: [f.typeA],
                include_untyped: true,
              }),
            ),
          ),
          ['struct', 'typed'],
        );
        // `{ all: true }` = все живые рёбра, эквивалент режима all_links.
        assert.deepEqual(
          runAst(f.ndb, ast(leaf({ kind: 'parents' }, 'in_hierarchy', [f.root], { all: true }))),
          ['other', 'struct', 'typed'],
        );
        assert.deepEqual(
          runAst(f.ndb, ast(leaf({ kind: 'parents' }, 'in_hierarchy', [f.root], { all: true }))),
          runAst(
            f.ndb,
            ast({
              entity: { kind: 'parents' },
              operator: 'in_hierarchy',
              value: [f.root],
              mode: 'all_links',
            } as unknown as FilterAstNode),
          ),
          '`{all:true}` эквивалентен режиму all_links',
        );
        // Чужой тип не входит в набор.
        assert.ok(
          !runAst(
            f.ndb,
            ast(leaf({ kind: 'parents' }, 'in_hierarchy', [f.root], { type_ids: [f.typeB] })),
          ).includes('typed'),
        );
        // Отрицание — зеркально тому же поддереву.
        assert.deepEqual(
          runAst(
            f.ndb,
            ast(leaf({ kind: 'parents' }, 'not_in_hierarchy', [f.root], { type_ids: [f.typeA] })),
          ),
          ['other', 'root', 'struct'],
        );
      } finally {
        f.ndb.close();
      }
    });

    it('«Потомки»: набор типов работает и в обратном направлении операнда', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const typeA = seedLinkType(ndb, 'Входит в книгу');
        const root = seedThought(ndb, 'root');
        const t1 = seedThought(ndb, 't1');
        const t2 = seedThought(ndb, 't2');
        const s = seedThought(ndb, 's');
        seedLink(ndb, root, t1, typeA);
        seedLink(ndb, t1, t2, typeA);
        seedLink(ndb, root, s, null);
        // «Потомки»: проходит мысль, ЧЕЙ потомок входит в поддерево по набору.
        // Поддерево типа A — {root, t1, t2}: root (потомок t1) и t1 (потомок t2).
        assert.deepEqual(
          runAst(ndb, ast(leaf({ kind: 'children' }, 'in_hierarchy', [root], { type_ids: [typeA] }))),
          ['root', 't1'],
        );
        // Структурный режим: поддерево {root, s}, проходит только root.
        assert.deepEqual(runAst(ndb, ast(leaf({ kind: 'children' }, 'in_hierarchy', [root]))), [
          'root',
        ]);
      } finally {
        ndb.close();
      }
    });

    it('«Мысль» (id): режим листа теперь действует и на поддерево выбранных мыслей', () => {
      const f = buildFixture();
      try {
        // Прежнее поведение (structural): R ∪ структурное поддерево.
        assert.deepEqual(
          runAst(f.ndb, ast(leaf({ kind: 'id' }, 'in_hierarchy', [f.root]))),
          ['root', 'struct'],
        );
        // Новый режим: R ∪ поддерево по выбранным типам связей (ADR 421dc47d п.5).
        assert.deepEqual(
          runAst(
            f.ndb,
            ast(leaf({ kind: 'id' }, 'in_hierarchy', [f.root], { type_ids: [f.typeA] })),
          ),
          ['root', 'typed'],
        );
        assert.deepEqual(
          runAst(
            f.ndb,
            ast(leaf({ kind: 'id' }, 'not_in_hierarchy', [f.root], { type_ids: [f.typeA] })),
          ),
          ['other', 'struct'],
        );
      } finally {
        f.ndb.close();
      }
    });

    it('свойство-связь: значение проверяется против поддерева по набору типов', () => {
      const f = buildFixture();
      const prop = seedLinkProperty(f.ndb, 'Входит в книгу', {
        link_type_id: f.typeA,
        direction: 'out',
      });
      try {
        const s1 = seedThought(f.ndb, 's1'); // P → typed (в поддереве по типу A)
        const s2 = seedThought(f.ndb, 's2'); // P → struct (структурное ребро)
        seedLink(f.ndb, s1, f.typed, f.typeA);
        seedLink(f.ndb, s2, f.struct, f.typeA);
        assert.deepEqual(
          runAst(
            f.ndb,
            ast(leaf({ kind: 'property', property_id: prop }, 'in_hierarchy', [f.root], {
              type_ids: [f.typeA],
            })),
          ),
          ['s1'],
        );
        // Структурный режим — значение по структурному ребру.
        assert.deepEqual(
          runAst(f.ndb, ast(leaf({ kind: 'property', property_id: prop }, 'in_hierarchy', [f.root]))),
          ['s2'],
        );
      } finally {
        f.ndb.close();
      }
    });

    it('под-выборка как источник корней подчиняется режиму листа', () => {
      const f = buildFixture();
      try {
        const sub = {
          query: { entity: { kind: 'id' }, operator: 'in', value: [f.root] },
          operator: 'in',
        };
        assert.deepEqual(
          runAst(f.ndb, ast(leaf({ kind: 'parents' }, 'in_hierarchy', sub, { type_ids: [f.typeA] }))),
          ['typed'],
        );
        // Регресс: без режима под-выборка даёт структурное поддерево.
        assert.deepEqual(
          runAst(f.ndb, ast(leaf({ kind: 'parents' }, 'in_hierarchy', sub))),
          ['struct'],
        );
      } finally {
        f.ndb.close();
      }
    });

    it('кэш поддеревьев: одни корни и разные наборы — разные поддеревья', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        // Различие наборов — НА ГЛУБИНЕ: root --A--> mid, mid --B--> deep.
        // Поддерево типа A — {root, mid}; поддерево типа B от тех же корней —
        // только {root}. Ключ кэша без набора (`mode|roots`) отдал бы второму
        // листу чужое поддерево: ребро B из mid притянуло бы deep — тихо
        // неверный отбор [deep, mid] вместо [mid] (ADR 421dc47d п.9).
        const typeA = seedLinkType(ndb, 'Входит в книгу');
        const typeB = seedLinkType(ndb, 'Ссылается');
        const root = seedThought(ndb, 'root');
        const mid = seedThought(ndb, 'mid');
        const deep = seedThought(ndb, 'deep');
        seedLink(ndb, root, mid, typeA);
        seedLink(ndb, mid, deep, typeB);
        // Порядок листьев важен: первым кэш заполняет поддерево типа A.
        const tree = ast({
          op: 'or',
          children: [
            leaf({ kind: 'parents' }, 'in_hierarchy', [root], { type_ids: [typeA] }),
            leaf({ kind: 'parents' }, 'in_hierarchy', [root], { type_ids: [typeB] }),
          ],
        } as unknown as FilterAstNode);
        assert.deepEqual(runAst(ndb, tree), ['mid']);
      } finally {
        ndb.close();
      }
    });

    it('диагностика: удалённый тип связи в наборе — красная ошибка, как у операнда', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const typeA = seedLinkType(ndb, 'Входит в книгу');
        const deleted = randomUUID();
        const root = seedThought(ndb, 'root');
        const child = seedThought(ndb, 'child');
        seedLink(ndb, root, child, typeA);
        // Контроль: тот же удалённый id в операнде «Тип связи» уже даёт красную
        // диагностику — исполнение не запускается.
        assert.throws(
          () =>
            runAst(
              ndb,
              ast({
                entity: { kind: 'link_type' },
                operator: 'in',
                value: [deleted],
              } as unknown as FilterAstNode),
            ),
          isDeletedEntityError('filter.value'),
        );
        // Набор режима `link_types` обязан диагностироваться так же, а не
        // молча давать пустую выборку (требование e20746ec, переиспользует
        // dea01588: общий словарь — диагностика сервера). Путь указывает на
        // элемент набора, причина — как у операнда.
        assert.throws(
          () =>
            runAst(
              ndb,
              ast(leaf({ kind: 'parents' }, 'in_hierarchy', [root], { type_ids: [deleted] })),
            ),
          isDeletedEntityError('filter.link_types.type_ids[0]'),
        );
        // Смешанный набор: путь — индекс удалённого элемента, не первый.
        assert.throws(
          () =>
            runAst(
              ndb,
              ast(leaf({ kind: 'parents' }, 'in_hierarchy', [root], { type_ids: [typeA, deleted] })),
            ),
          isDeletedEntityError('filter.link_types.type_ids[1]'),
        );
      } finally {
        ndb.close();
      }
    });

    it('диагностика: прямой вызов с набором без type_ids — без TypeError (60021b4f)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const root = seedThought(ndb, 'root');
        // Продуктовые входы парсят AST и всегда несут `type_ids`; прямой вызов
        // движка форму не гарантирует — страховка `type_ids ?? []` обязана
        // вернуть пустую диагностику, а не TypeError.
        const result = diagnoseFilterAst(ndb, {
          version: FILTER_AST_VERSION,
          filter: leaf({ kind: 'parents' }, 'in_hierarchy', [root], { include_untyped: true }),
        });
        assert.deepEqual(result.errors, []);
      } finally {
        ndb.close();
      }
    });

    it('обход: прямой вызов с набором без type_ids — без TypeError (60021b4f)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const root = seedThought(ndb, 'root');
        // Продуктовые входы парсят AST и всегда несут `type_ids`; прямой вызов
        // исполнения форму не гарантирует — страховка `type_ids ?? []` в
        // resolveHierarchyEdgeFilter обязана дать пустой фильтр рёбер, а не
        // TypeError в expandTypeIdsToSubtree.
        assert.doesNotThrow(() =>
          runAst(
            ndb,
            ast(leaf({ kind: 'parents' }, 'in_hierarchy', [root], { include_untyped: true })),
          ),
        );
      } finally {
        ndb.close();
      }
    });

    it('поиск: AST-сужение по набору типов связей', () => {
      const f = buildFixture();
      try {
        const a = seedThought(f.ndb, 'искомое типовое');
        const s = seedThought(f.ndb, 'искомое структурное');
        seedLink(f.ndb, f.root, a, f.typeA);
        seedLink(f.ndb, f.root, s, null);
        const res = search(f.ndb, {
          q: 'искомое',
          scope: 'names',
          ast: ast(leaf({ kind: 'parents' }, 'in_hierarchy', [f.root], { type_ids: [f.typeA] })),
        });
        assert.deepEqual(res.by_names.map((h) => h.thought_id), [a]);
      } finally {
        f.ndb.close();
      }
    });

    it('«Цели» хроники: записи целей в поддереве по набору типов', () => {
      const f = buildFixture();
      try {
        const typedEntry = seedChronicleEntry(f.ndb, f.typed, 'запись типовой цели');
        seedChronicleEntry(f.ndb, f.struct, 'запись структурной цели');
        const request = parseChronicleQueryBody(
          {
            ast: ast(leaf({ kind: 'targets' }, 'in_hierarchy', [f.root], { type_ids: [f.typeA] })),
            order: 'asc',
            limit: 100,
            offset: 0,
          },
          'test',
        );
        const res = queryChronicle(f.ndb, request, { userId: USER, now: () => NOW, withTime: true });
        assert.deepEqual(res.rows.map((r) => r.id), [typedEntry]);
      } finally {
        f.ndb.close();
      }
    });

    it('«Владельцы» вложений: владелец-мысль в поддереве по набору типов', () => {
      const f = buildFixture();
      try {
        const typedAttachment = createAttachmentResult(
          f.ndb,
          'thought',
          f.typed,
          { kind: 'url', url: 'https://example.test/typed', title: 'типовое' },
          USER,
        ).attachment.id;
        createAttachmentResult(
          f.ndb,
          'thought',
          f.struct,
          { kind: 'url', url: 'https://example.test/struct', title: 'структурное' },
          USER,
        );
        const res = searchAttachmentsByAst(
          f.ndb,
          ast(leaf({ kind: 'owner' }, 'in_hierarchy', [f.root], { type_ids: [f.typeA] })),
          { limit: 50, offset: 0 },
          { requestId: 'test' },
        );
        assert.deepEqual(res.items.map((a) => a.id), [typedAttachment]);
      } finally {
        f.ndb.close();
      }
    });

    it('views.run: ad-hoc AST с набором типов исполняется тем же движком', async () => {
      const f = buildFixture();
      try {
        const tree = ast(leaf({ kind: 'parents' }, 'in_hierarchy', [f.root], { all: true }));
        const res = await executeViewDefinitionForThought(f.ndb, {
          definition: tree as unknown as Record<string, unknown>,
          thoughtId: f.root,
          userId: USER,
          requestId: 'test',
        });
        assert.deepEqual(res.items.map((i) => i.title).sort(), ['other', 'struct', 'typed']);
      } finally {
        f.ndb.close();
      }
    });
  },
);

/** Вставить тип связи напрямую (фикстура REST-пробы). */
function seedRestLinkType(ctx: RestTestContext, forward: string): string {
  const id = randomUUID();
  ctx.ndb
    .prepare(
      `INSERT INTO link_types (id, name_forward, name_forward_key, name_reverse, name_reverse_key,
                               version, created_at, updated_at, created_by)
       VALUES (?, ?, ?, ?, ?, 1, '2024-01-01T00:00:00Z', '2024-01-01T00:00:00Z', 'u')`,
    )
    .run(id, forward, typeNameKey(forward), `${forward}-rev`, typeNameKey(`${forward}-rev`));
  return id;
}

describe(
  'третий режим через REST: POST /thoughts/query (REST/MCP-паритет)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('wire-форма исполняется тем же движком; нечестная форма — 422 с полем', async (t) => {
      const ctx = await buildRestContext();
      t.after(async () => closeRestContext(ctx));
      const linkType = seedRestLinkType(ctx, 'Входит в книгу');
      const root = (await apiCreateThought(ctx, { title: 'Книга' })).data['id'] as string;
      await apiCreateThought(ctx, {
        title: 'Раздел',
        create_link: { direction: 'parent', target_thought_id: root, type_id: linkType },
      });
      await apiCreateThought(ctx, {
        title: 'Структурный',
        create_link: { direction: 'parent', target_thought_id: root },
      });

      const run = async (
        filter: Record<string, unknown>,
      ): Promise<{ statusCode: number; body: Record<string, unknown> }> => {
        const res = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/query`,
          headers: authHeaders(ctx),
          payload: {
            ast: { version: FILTER_AST_VERSION, filter },
            sort: 'alpha',
            order: 'asc',
            limit: 100,
            offset: 0,
          },
        });
        return { statusCode: res.statusCode, body: res.json() as Record<string, unknown> };
      };

      const ok = await run({
        entity: { kind: 'parents' },
        operator: 'in_hierarchy',
        value: [root],
        mode: 'link_types',
        link_types: { type_ids: [linkType] },
      });
      assert.equal(ok.statusCode, 200, `body: ${JSON.stringify(ok.body)}`);
      // `POST /thoughts/query` отвечает списком `{ data: [...], meta }`.
      const items = ok.body['data'] as Array<{ title: string }>;
      assert.deepEqual(items.map((i) => i.title).sort(), ['Раздел']);

      const bad = await run({
        entity: { kind: 'parents' },
        operator: 'in_hierarchy',
        value: [root],
        mode: 'link_types',
        link_types: { type_ids: [] },
      });
      assert.equal(bad.statusCode, 422, `body: ${JSON.stringify(bad.body)}`);
      const error = bad.body['error'] as { code: string; details: { field?: string } };
      assert.equal(error.code, 'VALIDATION_ERROR');
      assert.equal(error.details.field, 'filter.link_types');
    });
  },
);
