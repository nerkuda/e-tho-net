/**
 * Сторож формы записей списочных ответов MCP (задача 6ee904ad, требование
 * «Компактная проекция ответов view compact и full», блок «Актуализация 0.8.3»).
 *
 * Правило. Записи всех списочных ответов формируются единым сериализатором
 * `server/src/mcp/projection.ts`. В компактном списке не остаётся:
 *   * визуальных полей (`fg_color`, `bg_color`, `font_*`, `icon_kind`,
 *     `icon_attachment_id`);
 *   * сервисных полей (`version`, `created_by`, `updated_by`,
 *     `marked_for_deletion_at`, `marked_for_deletion_by`, `manual_position`);
 *   * пустых контейнеров (`views`, `synonyms`, `link_types`, `chronological`);
 *   * дублей тела постоянного комментария (текст едет один раз).
 *
 * Сторож 0.8.3 (задача 8b8f8123, блок в конце файла) добавляет проверки
 * облегчённых карточек и справочников: структурные «Родители»/«Потомки» в
 * `properties` карточки — только счётчики (`count`, без целей; 0.17.1,
 * задача 2d48584f), `meta.link_stats` несёт имена типов
 * связей рядом с id (без отдельного справочника), справочники списков — только
 * `id`+`name`(+`icon`), а каталог `etn.types.list` — без повторов структурных
 * свойств и без сервисных полей привязок.
 *
 * Как проверяется. Сторож поднимает реальную MCP-сессию (`buildMcpContext` +
 * `connectMcpClient`), засевает граф с заполненными визуальными/сервисными
 * полями и вызывает каждый списочный инструмент, после чего сканирует именно
 * массивы записей ответа. Инструмент, который соберёт запись в обход
 * сериализатора, уронит сторож при обычном `npm test`.
 *
 * Наборы ключей импортируются из самого сериализатора — расширение проекции
 * расширяет и сторож, отдельного списка держать не нужно.
 * Якорь самопроверки: `SELF_SOURCE_ANCHORS` + `selfSourceAnchorsViolations` держат
 * полный текст каждого `it(...)`, `SELF_SOURCE_SKELETON_HASH` + `selfSourceSkeletonViolations` —
 * весь код, фикстуры и чтения источников вне `it`; подмена чтения/источника, no-op
 * помощника, снятие `it`/ассерта — красный (скелет помнит и число `it`); пара
 * взаимных якорных `it` ловит снятие каждого из них, identity `SELF_FILE` (где есть) и
 * `fs.statSync`-сверка — подмену собственного файла копией-фикстурой.
 * Границы самопроверки (точный список; пересчёт — `npm run guard:anchors -- <пакет>`,
 * проверка без записи — `npm run guard:anchors:check -- <пакет>`; свежесть якорей
 * стережёт `guard-anchors-fresh.test.ts`):
 *  1. Снятие якорного блока целиком (`self-source-anchors:start`…`end`) или обоих
 *     якорных `it` при целых константах ловится проверкой свежести якорей
 *     (`npm run guard:anchors:check -- <путь>`; для `guard-*.test.ts` — также
 *     `guard-anchors-fresh.test.ts` и `npm run guard:anchors:check -- <пакет>`),
 *     а в сторожах с позитивами-мета «якорь: … удерживается» — ещё и самим
 *     сторожем (красный логический `it`).
 *  2. Правка теста с полным пересчётом обоих хешей штатным генератором (включая
 *     подмену источника/чтения с пересчётом) — открытая граница, вынесена заказчику
 *     (решение по стандарту `f36a5207`).
 *  3. `fs.statSync`-сверка сравнивает длину, а не содержимое: подмена чтения
 *     собственного файла копией-фикстурой той же длины ею не ловится.
 *  4. Только `guard-attachment-path-boundary`: правило проверяет присутствие вызова
 *     `resolveStoredAttachmentPathInside` в теле функции, а не в каждой ветке —
 *     снятие одного из двух вызовов в `resolveBoundedEtnxTargetPath`
 *     (`export-service.ts`) остаётся зелёным.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';
import fs from 'node:fs';

import {
  SUBGRAPH_PERMANENT_PREVIEW_CHARS,
} from '@etn/shared';

import { openNetworkDb } from '../src/db/network-db.js';
import {
  CARD_ENVELOPE_BLOCK_KEYS,
  CARD_PROPERTY_ROW_SERVICE_FIELD_KEYS,
  COMPACT_CARD_THOUGHT_KEYS,
  COMPACT_EMPTY_CONTAINER_KEYS,
  COMPACT_PROPERTY_ROW_KEYS,
  COMPACT_SERVICE_FIELD_KEYS,
  COMPACT_VISUAL_FIELD_KEYS,
  FIRST_SENTENCE_MAX_CHARS,
  PROPERTY_BINDING_SERVICE_FIELDS,
  STRUCTURAL_PROPERTIES_NOTE,
  firstSentence,
  isEmptyContainer,
} from '../src/domain/response-projection.js';
import {
  buildMcpContext,
  callOp,
  closeMcpContext,
  connectMcpClient,
  createThoughtViaWrite,
  nativeAvailable,
  toolJson,
  toolText,
  upsertPermanentViaWrite,
  type ClientCallToolResult,
  type McpTestContext,
} from './mcp-helpers.js';
import {
  selfSourceAnchorHash,
  selfSourceAnchorsViolations,
  selfSourceSkeletonHash,
  selfSourceSkeletonViolations,
} from './guard-helpers.js';

/** Обязательные к отсутствию поля записи списка. */
const FORBIDDEN_FIELD_KEYS = [...COMPACT_VISUAL_FIELD_KEYS, ...COMPACT_SERVICE_FIELD_KEYS];

/**
 * Проверить форму одной записи: нет запрещённых полей и нет пустых контейнеров.
 */
function assertRowShape(row: unknown, label: string): void {
  assert.ok(row !== null && typeof row === 'object', `${label}: запись должна быть объектом`);
  const record = row as Record<string, unknown>;
  for (const key of FORBIDDEN_FIELD_KEYS) {
    assert.equal(key in record, false, `${label}: запись списка не должна нести «${key}»`);
  }
  for (const key of COMPACT_EMPTY_CONTAINER_KEYS) {
    if (key in record) {
      assert.equal(
        isEmptyContainer(key, record[key]),
        false,
        `${label}: пустой контейнер «${key}» не должен сериализоваться`,
      );
    }
  }
}

/** Проверить форму массива записей. */
function assertRowsShape(rows: unknown, label: string): void {
  assert.ok(Array.isArray(rows), `${label}: ожидался массив записей`);
  rows.forEach((row, index) => assertRowShape(row, `${label}[${index}]`));
}

/** Проверить форму словаря-справочника записей. */
function assertCatalogShape(catalog: unknown, label: string): void {
  if (catalog === undefined) return;
  assert.ok(catalog !== null && typeof catalog === 'object', `${label}: ожидался справочник`);
  for (const [key, row] of Object.entries(catalog as Record<string, unknown>)) {
    assertRowShape(row, `${label}.${key}`);
  }
}

// ---------------------------------------------------------------------------
// Фикстура: типы, мысли с богатыми визуальными/сервисными полями, роли
// ---------------------------------------------------------------------------

interface Fixture {
  richId: string;
  grandId: string;
  sectionId: string;
  instructionId: string;
  nestedInstructionId: string;
  /** Тип инструкции — проверяет `type_id` карточки перечня. */
  instructionTypeId: string;
  searchId: string;
  trashedId: string;
  versionTypeId: string;
  sectionTypeId: string;
  /** Маркер `conventions` сети — проверяет, что правила возвращаются всегда. */
  conventionsMarker: string;
}

/** Прямая SQL-вставка типа мысли (MCP-инструмента создания типа нет). */
function insertThoughtType(
  ndb: ReturnType<typeof openNetworkDb>,
  name: string,
  userId: string,
  opts: { isRoot?: boolean; parentId?: string | null } = {},
): string {
  const id = randomUUID();
  const now = new Date().toISOString();
  ndb
    .prepare(
      `INSERT INTO thought_types (id, name, name_key, is_root, parent_id, version,
                                  description, icon, icon_kind, fg_color, bg_color, font_bold,
                                  created_at, updated_at, created_by, updated_by)
       VALUES (?, ?, ?, ?, ?, 1, ?, '🧩', 'emoji', '#010203', '#040506', 1, ?, ?, ?, ?)`,
    )
    .run(id, name, name.toLowerCase(), opts.isRoot ? 1 : 0, opts.parentId ?? null,
      'тип для сторожа проекции', now, now, userId, userId);
  return id;
}

/**
 * Прямая SQL-вставка мысли со всеми визуальными/сервисными полями: `icon_kind`,
 * `fg_color`/`bg_color`, ручные флаги шрифта, `version`, авторство, отметки
 * удаления. Через MCP такие поля не выставить — они и есть цель сторожа.
 */
function insertRichThought(
  ndb: ReturnType<typeof openNetworkDb>,
  title: string,
  opts: { typeId: string | null; userId: string; trashed?: boolean; markedAt?: string | null },
): string {
  const id = randomUUID();
  const now = new Date().toISOString();
  ndb
    .prepare(
      `INSERT INTO thoughts (id, layer_id, title, title_norm, type_id, icon, icon_kind,
                             icon_attachment_id, active, is_protected, is_root,
                             marked_for_deletion, marked_for_deletion_at, marked_for_deletion_by,
                             fg_color, bg_color, font_bold, font_italic, font_underline, font_strike,
                             font_manual, version, created_at, updated_at,
                             created_by, updated_by, created_at_ms, updated_at_ms)
       VALUES (?, ?, ?, ?, ?, '🎨', 'emoji', ?, 1, 0, 0,
               ?, ?, ?,
               '#112233', '#445566', 1, 0, 1, 0,
               5, 7, ?, ?,
               ?, ?, ?, ?)`,
    )
    .run(
      id,
      ndb.layerId,
      title,
      title.toLowerCase(),
      opts.typeId,
      null, // icon_attachment_id — поле присутствует в сырой строке как `null`
      opts.trashed ? 1 : 0,
      opts.markedAt ?? null,
      opts.markedAt === undefined || opts.markedAt === null ? null : opts.userId,
      now,
      now,
      opts.userId,
      opts.userId,
      Date.now(),
      Date.now(),
    );
  return id;
}

/** Прямая вставка типизированного ребра. */
function insertLink(
  ndb: ReturnType<typeof openNetworkDb>,
  sourceId: string,
  targetId: string,
  typeId: string | null,
  opts: { userId: string; trashed?: boolean } = { userId: '' },
): string {
  const id = randomUUID();
  const now = new Date().toISOString();
  ndb
    .prepare(
      `INSERT INTO links (id, source_id, target_id, type_id, active, marked_for_deletion,
                          color, style, width, version, created_at, updated_at, created_by, updated_by)
       VALUES (?, ?, ?, ?, 1, ?, '#00ff00', 'dotted', 5, 3, ?, ?, ?, ?)`,
    )
    .run(id, sourceId, targetId, typeId, opts.trashed ? 1 : 0, now, now, opts.userId, opts.userId);
  return id;
}

/** Заполнить сеть сторожа. */
function seedFixture(ctx: McpTestContext): Fixture {
  const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
  const userId = ctx.adminId;
  // Пользовательские типы наследуют свойства корневого типа (L21): так они
  // получают и структурные «Родители»/«Потомки» — счётчики в карточке.
  const rootTypeId = (
    ndb.prepare('SELECT id FROM thought_types WHERE is_root = 1').get() as { id: string }
  ).id;
  const versionTypeId = insertThoughtType(ndb, 'версия', userId, { parentId: rootTypeId });
  const sectionTypeId = insertThoughtType(ndb, 'раздел', userId, { parentId: rootTypeId });
  const instructionTypeId = insertThoughtType(ndb, 'инструкция', userId, {
    parentId: rootTypeId,
  });

  // Отбор у типа «версия» — чтобы `etn.views.run` вернул непустую страницу.
  ndb
    .prepare(
      `INSERT INTO thought_type_views (id, layer_id, thought_type_id, name, name_key, description,
                                       definition, position, is_default, version, created_at, updated_at, created_by)
       VALUES (?, ?, ?, 'Работы версии', 'работы версии', NULL, ?, 0, 0, 1, ?, ?, ?)`,
    )
    .run(
      randomUUID(),
      ndb.layerId,
      versionTypeId,
      JSON.stringify({ filters: [], sort: 'alpha', order: 'asc' }),
      new Date().toISOString(),
      new Date().toISOString(),
      userId,
    );

  const richId = insertRichThought(ndb, 'Богатая мысль', { typeId: versionTypeId, userId });
  const grandId = insertRichThought(ndb, 'Внук богатой', { typeId: null, userId });
  insertLink(ndb, richId, grandId, null, { userId });
  // Ребро вверх к HOME — чтобы соседи/подграф видели богатую мысль как ребёнка.
  insertLink(ndb, ctx.homeId, richId, null, { userId });

  const sectionId = insertRichThought(ndb, 'Раздел структуры', { typeId: sectionTypeId, userId });
  insertLink(ndb, ctx.homeId, sectionId, null, { userId });
  const instructionId = insertRichThought(ndb, 'Инструкция сети', {
    typeId: instructionTypeId,
    userId,
  });
  insertLink(ndb, ctx.homeId, instructionId, null, { userId });
  // Под-инструкция: родитель — сама инструкция (модель скиллов). В перечень
  // без `keywords` попадать не должна; `keywords` её находит.
  const nestedInstructionId = insertRichThought(ndb, 'Под-инструкция сети', {
    typeId: instructionTypeId,
    userId,
  });
  insertLink(ndb, instructionId, nestedInstructionId, null, { userId });

  const trashedId = insertRichThought(ndb, 'Корзинная мысль', {
    typeId: null,
    userId,
    trashed: true,
    markedAt: new Date().toISOString(),
  });
  const trashedLinkId = insertLink(ndb, ctx.homeId, trashedId, null, { userId, trashed: true });
  void trashedLinkId;

  // Роли сети: структура (оглавление) и витрина инструкций.
  const conventionsMarker = 'Маркер conventions сторожа проекции.';
  const current = ctx.sys.getNetworkById(ctx.networkId)!;
  ctx.sys.updateNetwork(ctx.networkId, {
    displayName: current.display_name,
    description: current.description,
    when_to_use: current.when_to_use,
    conventions: conventionsMarker,
    examples: current.examples,
    type_roles: { table_of_contents: sectionTypeId, instructions: instructionTypeId },
  });

  return {
    richId,
    grandId,
    sectionId,
    instructionId,
    nestedInstructionId,
    instructionTypeId,
    searchId: '',
    trashedId,
    versionTypeId,
    sectionTypeId,
    conventionsMarker,
  };
}

/** Вызвать инструмент и вернуть JSON, проверив отсутствие ошибки. */
async function call(
  client: Awaited<ReturnType<typeof connectMcpClient>>['client'],
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const result: ClientCallToolResult = await client.callTool({ name, arguments: args });
  assert.equal(result.isError, undefined, `${name}: ${toolText(result)}`);
  return toolJson(result);
}

// ---------------------------------------------------------------------------

describe('guard: форма записей списочных ответов MCP (задача 6ee904ad)', { skip: !nativeAvailable() }, () => {
  it('все списочные инструменты отдают записи без визуальных/сервисных полей и пустых контейнеров', async () => {
    const ctx = await buildMcpContext();
    try {
      const fixture = seedFixture(ctx);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const client = handle.client;

        // --- search ---------------------------------------------------------
        const searchId = (
          await createThoughtViaWrite(client, ctx.networkId, {
            title: 'Сторожевая мысль поиска',
            comment: { body_md: 'тело комментария для полнотекстового поиска' },
          })
        ).id;
        const search = (await call(client, 'etn.thoughts.search', {
          network_id: ctx.networkId,
          query: 'Сторожевая',
        })) as Record<string, unknown>;
        assertRowsShape(search.by_names, 'search.by_names');
        assertRowsShape(search.by_texts, 'search.by_texts');
        assertRowsShape(search.by_links, 'search.by_links');
        assertRowsShape(search.by_chrono, 'search.by_chrono');
        void searchId;

        // --- views.run ------------------------------------------------------
        const views = (await call(client, 'etn.views.run', {
          network_id: ctx.networkId,
          thought_id: fixture.richId,
          view_name: 'Работы версии',
        })) as Record<string, unknown>;
        assertRowsShape(views.data, 'views.run.data');

        // --- resolve --------------------------------------------------------
        const resolve = (await call(client, 'etn.thoughts.resolve', {
          network_id: ctx.networkId,
          thought_ids: [fixture.richId, fixture.sectionId],
        })) as { items: Array<Record<string, unknown>> };
        assertRowsShape(resolve.items, 'resolve.items');
        for (const card of resolve.items) {
          // Дубль тела постоянного комментария запрещён: текст — только в
          // `comment_preview`, `meta.permanent` обнулён (ошибка 29def270).
          const meta = card.meta as { permanent?: unknown } | undefined;
          assert.equal(meta?.permanent ?? null, null, 'resolve: meta.permanent не должен дублировать текст');
        }

        // --- neighbors (depth 1, both) --------------------------------------
        const neighbors = (await call(client, 'etn.thoughts.neighbors', {
          network_id: ctx.networkId,
          thought_id: fixture.richId,
          dir: 'both',
        })) as Record<string, unknown>;
        assertRowsShape(neighbors.neighbors, 'neighbors.neighbors');
        assertCatalogShape(neighbors.thought_types, 'neighbors.thought_types');
        assertCatalogShape(neighbors.link_types, 'neighbors.link_types');
        // depth>1 — ThoughtRef[].
        const deep = (await call(client, 'etn.thoughts.neighbors', {
          network_id: ctx.networkId,
          thought_id: fixture.richId,
          dir: 'children',
          depth: 2,
        })) as Record<string, unknown>;
        assertRowsShape(deep.thoughts, 'neighbors(depth=2).thoughts');

        // --- subgraph -------------------------------------------------------
        const subgraph = (await call(client, 'etn.thoughts.subgraph', {
          network_id: ctx.networkId,
          seed_ids: [fixture.richId],
          radius: 2,
        })) as Record<string, unknown>;
        assertRowsShape(subgraph.nodes, 'subgraph.nodes');
        assertRowsShape(subgraph.edges, 'subgraph.edges');
        assertCatalogShape(subgraph.thought_types, 'subgraph.thought_types');
        assertCatalogShape(subgraph.link_types, 'subgraph.link_types');

        // --- instructions ---------------------------------------------------
        const instructions = (await call(client, 'etn.instructions', {
          network_id: ctx.networkId,
        })) as { instructions: Array<Record<string, unknown>> };
        assertRowsShape(instructions.instructions, 'instructions.instructions');
        // Карточка перечня (задача dda232e6) — ровно { id, title, summary,
        // type_id }: снятые preview/synonyms не возвращаются. В фикстуре у
        // инструкций нет постоянного комментария — summary null.
        for (const item of instructions.instructions) {
          assert.deepEqual(
            Object.keys(item).sort(),
            ['id', 'summary', 'title', 'type_id'],
            'instructions: карточка перечня — четыре поля',
          );
          assert.equal('preview' in item, false, 'instructions: preview снят');
          assert.equal('synonyms' in item, false, 'instructions: synonyms сняты');
          assert.equal(item.summary, null, 'instructions: нет комментария — summary null');
        }

        // --- networks.structure ---------------------------------------------
        // 0.17.2 (задача 31d66cd6): ответ — self-description входа в сеть;
        // строки разделов `{ id, title, purpose, children_count }`, без превью,
        // свойств и справочников `thought_types`/`node_section_type`.
        const structure = (await call(client, 'etn.networks.structure', {
          network_id: ctx.networkId,
        })) as Record<string, unknown>;
        assert.ok(Array.isArray(structure.sections), 'structure.sections — массив');
        for (const row of structure.sections as Array<Record<string, unknown>>) {
          assert.deepEqual(
            Object.keys(row).sort(),
            ['children_count', 'id', 'purpose', 'title'],
            'structure.sections[]: строка — ровно { id, title, purpose, children_count }',
          );
          assert.equal(typeof row.children_count, 'number');
          assert.ok(row.purpose === null || typeof row.purpose === 'string');
          assert.equal('permanent' in row, false, 'structure: превью снято');
          assert.equal('properties' in row, false, 'structure: значения свойств сняты');
        }
        const home = structure.home as Record<string, unknown> | null;
        assert.ok(home !== null && typeof home === 'object', 'structure.home присутствует');
        assert.deepEqual(
          Object.keys(home).sort(),
          ['body_md', 'id', 'title'],
          'structure.home — { id, title, body_md }',
        );
        assert.equal(typeof structure.instructions_count, 'number');
        assert.ok(
          structure.instructions_ref === null || typeof structure.instructions_ref === 'string',
        );
        const layer = structure.layer as Record<string, unknown>;
        assert.equal(typeof layer.id, 'string');
        assert.equal(typeof layer.title, 'string');
        assert.ok(structure.notice === null || typeof structure.notice === 'string');
        assert.equal('node_section_type' in structure, false);
        assert.equal('thought_types' in structure, false);

        // --- types.list -----------------------------------------------------
        const types = (await call(client, 'etn.types.list', {
          network_id: ctx.networkId,
        })) as Record<string, unknown>;
        assertRowsShape(types.thought_types, 'types.list.thought_types');
        assertRowsShape(types.link_types, 'types.list.link_types');

        // --- find_duplicates / path / trash.list / usage (тот же класс списков) --
        const duplicates = (await call(client, 'etn.thoughts.find_duplicates', {
          network_id: ctx.networkId,
          title: 'Богатая мысль',
        })) as unknown;
        assertRowsShape(duplicates, 'find_duplicates[]');

        const path = toolJson(await callOp(client, 'thoughts.path', {
          network_id: ctx.networkId,
          from_id: ctx.homeId,
          to_id: fixture.richId,
        })) as Record<string, unknown>;
        assertRowsShape(path.thoughts, 'path.thoughts');

        const trash = toolJson(await callOp(client, 'trash.list', {
          network_id: ctx.networkId,
        })) as Record<string, unknown>;
        assertRowsShape(trash.thoughts, 'trash.thoughts');
        assertRowsShape(trash.links, 'trash.links');

        // Витрина значений (0.17.2, задача efb6feea): строки `values[]` вместо
        // `groups[]`, одно свойство-связь. Фикстура — тип связи и
        // типизированное ребро: у витрины только ребро свойства, а не
        // `thought_ref`-значение.
        const usageNdb = openNetworkDb(ctx.dataDir, ctx.networkId);
        const usageLinkTypeId = randomUUID();
        usageNdb
          .prepare(
            `INSERT INTO link_types (id, name_forward, name_reverse, description, color, style,
                                     version, created_at, updated_at, created_by)
             VALUES (?, 'сторожит значение', 'сторожится значением', 'тип связи сторожа витрины',
                     '#ff0000', 'dashed', 1, '2024', '2024', ?)`,
          )
          .run(usageLinkTypeId, ctx.adminId);
        usageNdb
          .prepare(
            `INSERT INTO properties (id, name, name_key, value_type, config, description,
                                     created_at, updated_at)
             VALUES (?, 'сторожит значение', 'сторожит значение', 'link', ?, NULL, '2024', '2024')`,
          )
          .run(
            randomUUID(),
            JSON.stringify({ link_type_id: usageLinkTypeId, direction: 'out' }),
          );
        insertLink(usageNdb, fixture.richId, fixture.grandId, usageLinkTypeId, {
          userId: ctx.adminId,
        });

        const usage = (await call(client, 'etn.thoughts.usage', {
          network_id: ctx.networkId,
          thought_id: fixture.grandId,
          property: 'сторожится значением',
        })) as {
          values: unknown[];
          total: number;
          returned: number;
          has_more: boolean;
          next_offset: number | null;
        };
        assertRowsShape(usage.values, 'usage.values');
        // Точный состав строки витрины — адрес и состояние ЦЕЛИ плюс адреса
        // ребра и его постоянного комментария (требование e12bc8ee). Тот же
        // набор закреплён в `mcp-tools.test.ts`; лишнее поле — красное.
        assert.deepEqual(
          Object.keys(usage.values[0]!).sort(),
          ['active', 'comment_id', 'link_id', 'marked_for_deletion', 'thought_id', 'title', 'type_id'],
          'usage.values[0]: точный состав строки витрины',
        );
        assert.equal(usage.values.length, 1, 'usage: типизированное ребро — одна строка');
        assert.equal(usage.total, 1, 'usage: total — число значений под отбор');
        assert.equal(usage.returned, 1);
        assert.equal(usage.has_more, false);
        assert.equal(usage.next_offset, null);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

/** Размер JSON-ответа в байтах UTF-8. */
function responseBytes(result: ClientCallToolResult): number {
  return Buffer.byteLength(toolText(result), 'utf8');
}

/**
 * Бюджеты объёма типовых ответов на фикстуре сторожа (байты UTF-8).
 * Фактические значения, измеренные на фикстуре (2026-09-23, ветка 0.8.3):
 *
 *   search=526, views.run=918, resolve=3039, neighbors=1140,
 *   subgraph=4864, instructions=334, networks.structure=1562, types.list=2308
 *
 * Против первой редакции 0.8.3 (resolve=3271, subgraph=5221,
 * networks.structure=1681, types.list=3856) ответы облегчены задачей 8b8f8123:
 * справочники типов в списках стали худыми (id+name+icon), из карточек ушли
 * структурные «Родители»/«Потомки» (в 0.17.1 возвращены счётчиками — задача
 * 2d48584f), `link_stats` перешёл на единственный
 * формат с именами типов, а `types.list` перестал повторять структурные
 * свойства в каждом типе. Ранее `networks.structure` уменьшился
 * (1704 → 1681): из разделов ушли
 * структурные свойства-связи «Родители»/«Потомки» (требование «networks.structure
 * отдаёт худой перечень разделов», задача 2ea88bba). Пределы текста в
 * перечнях (summary инструкции ≤ 200, превью раздела 600, узел subgraph 600)
 * здесь не видны — фикстура этого теста держит короткие комментарии; их
 * отдельно проверяет describe «худые перечни MCP» ниже.
 *
 * 0.15.4 (ошибка bb862b8d): `conventions` возвращаются всегда (спека
 * f13c1f0f) — на этой фикстуре networks.structure=1595 Б (было 1562).
 *
 * 0.17.2 (задача dda232e6): карточка инструкции в перечне — `{id, title,
 * summary, type_id}` (первое предложение вместо превью 300 знаков), порог
 * `instructions` 600 Б оставлен с запасом. Предел summary отдельно проверяют
 * describe «худые перечни MCP» ниже и тесты хелпера `firstSentence`.
 *
 * 0.17.1 (задача 2d48584f): карточки get/resolve снова несут структурные
 * «Родители»/«Потомки» счётчиками — на этой фикстуре resolve=5796 Б (2 карточки),
 * порог поднят с 5000 до 8200 (факт × ~1,4).
 *
 * 0.17.2 (задача 31d66cd6): `networks.structure` — новый состав ответа
 * (требование cca482ba, спека f13c1f0f): self-description, `home`, строки
 * разделов `{id, title, purpose, children_count}`, `instructions_count`/
 * `instructions_ref`, `layer`, `notice`. Превью разделов, значения свойств,
 * `thought_types` и `node_section_type` сняты. Бюджет 2400 → 3200 Б:
 * 790 Б скелет ответа (HOME без текста, один раздел) + 2396 Б на полные
 * `description`/`when_to_use` в пределе 600 знаков Unicode кириллицей
 * (2 Б/знак) — около 3186 Б. Фикстура бюджета поэтому выставляет оба поля
 * выбором по 600 кириллических знаков (см. `longMarkdown` в тесте ниже).
 *
 * 0.17.2 (задача 8cba2135, приёмка: карточка 8ab48ff3 в своём DoD прямо
 * поручает замер `neighbors`/`subgraph` этой задаче; замер 2026-12-15,
 * HEAD 788db7c6): после `comment_id`/`has_comment` в записях рёбер
 * neighbors=1190 Б, subgraph=5053 Б
 * (было 1140/4864 по замеру 2026-09-23) — потолки 1700/7500 НЕ менялись
 * (факт × ~1,43/~1,48 по принципу «факт × ~1,4» ниже). Тот же прогон:
 * search=526, views.run=987, resolve=3623, instructions=334,
 * networks.structure=3146, types.list=2701.
 *
 * Пороги — «факт × ~1,4», чтобы правка с ожидаемым ростом данных не краснила
 * зря, а утечка визуальных/сервисных полей или возврат пустых контейнеров
 * (рост на десятки процентов) роняла сторож. Ориентир критериев приёмки
 * тех.проекта — типичный обзорный вызов ≤ 10 КБ; все бюджеты ниже.
 */
const RESPONSE_BUDGET_BYTES = {
  search: 800,
  viewsRun: 1400,
  resolve: 8200,
  neighbors: 1700,
  subgraph: 7500,
  instructions: 600,
  structure: 3200,
  typesList: 5500,
} as const;

describe('guard: бюджеты объёма типовых ответов MCP (задача 6ee904ad)', { skip: !nativeAvailable() }, () => {
  it('типичные списочные ответы укладываются в числовые пороги', async () => {
    const ctx = await buildMcpContext();
    try {
      const fixture = seedFixture(ctx);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const client = handle.client;
        await createThoughtViaWrite(client, ctx.networkId, {
          title: 'Обзорная мысль',
          comment: { body_md: 'тело комментария для обзора' },
        });

        // `networks.structure` несёт ПОЛНЫЕ `description`/`when_to_use`
        // (требование 2da0e70e, предел 600 знаков). Бюджет 3200 Б задан на
        // худшем допустимом случае: оба поля по 600 кириллических знаков
        // (2 Б/знак UTF-8) + скелет ответа.
        const longMarkdown = 'Описание сети в пределе. '.repeat(25).slice(0, 600);
        assert.equal(longMarkdown.length, 600, 'фикстура: ровно 600 знаков Unicode');
        const currentNetwork = ctx.sys.getNetworkById(ctx.networkId)!;
        ctx.sys.updateNetwork(ctx.networkId, {
          displayName: currentNetwork.display_name,
          description: longMarkdown,
          when_to_use: longMarkdown,
          conventions: currentNetwork.conventions,
          examples: currentNetwork.examples,
          type_roles: currentNetwork.type_roles,
        });

        const cases: Array<{ name: string; budget: number; call: () => Promise<ClientCallToolResult> }> = [
          {
            name: 'search',
            budget: RESPONSE_BUDGET_BYTES.search,
            call: () =>
              client.callTool({
                name: 'etn.thoughts.search',
                arguments: { network_id: ctx.networkId, query: 'Обзорная' },
              }),
          },
          {
            name: 'views.run',
            budget: RESPONSE_BUDGET_BYTES.viewsRun,
            call: () =>
              client.callTool({
                name: 'etn.views.run',
                arguments: { network_id: ctx.networkId, thought_id: fixture.richId, view_name: 'Работы версии' },
              }),
          },
          {
            name: 'resolve',
            budget: RESPONSE_BUDGET_BYTES.resolve,
            call: () =>
              client.callTool({
                name: 'etn.thoughts.resolve',
                arguments: { network_id: ctx.networkId, thought_ids: [fixture.richId, fixture.sectionId] },
              }),
          },
          {
            name: 'neighbors',
            budget: RESPONSE_BUDGET_BYTES.neighbors,
            call: () =>
              client.callTool({
                name: 'etn.thoughts.neighbors',
                arguments: { network_id: ctx.networkId, thought_id: fixture.richId, dir: 'both' },
              }),
          },
          {
            name: 'subgraph',
            budget: RESPONSE_BUDGET_BYTES.subgraph,
            call: () =>
              client.callTool({
                name: 'etn.thoughts.subgraph',
                arguments: { network_id: ctx.networkId, seed_ids: [fixture.richId], radius: 2 },
              }),
          },
          {
            name: 'instructions',
            budget: RESPONSE_BUDGET_BYTES.instructions,
            call: () =>
              client.callTool({ name: 'etn.instructions', arguments: { network_id: ctx.networkId } }),
          },
          {
            name: 'networks.structure',
            budget: RESPONSE_BUDGET_BYTES.structure,
            call: () =>
              client.callTool({
                name: 'etn.networks.structure',
                arguments: { network_id: ctx.networkId },
              }),
          },
          {
            name: 'types.list',
            budget: RESPONSE_BUDGET_BYTES.typesList,
            call: () =>
              client.callTool({ name: 'etn.types.list', arguments: { network_id: ctx.networkId } }),
          },
        ];

        const measured: string[] = [];
        const overBudget: string[] = [];
        for (const testCase of cases) {
          const result = await testCase.call();
          assert.equal(result.isError, undefined, `${testCase.name}: ${toolText(result)}`);
          const bytes = responseBytes(result);
          measured.push(`${testCase.name}=${bytes}`);
          if (bytes > testCase.budget) {
            overBudget.push(`${testCase.name}: ответ ${bytes} Б превышает бюджет ${testCase.budget} Б`);
          }
        }
        // Фактические значения фиксируются в выводе теста ДО проверки порогов:
        // при регрессии объёма видно все размеры, а не только первый провал.
        console.log(`[budgets] фактические размеры: ${measured.join(', ')}`);
        assert.deepEqual(overBudget, [], overBudget.join('; '));
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('компактная проекция строго меньше полной на той же карточке', async () => {
    const ctx = await buildMcpContext();
    try {
      const fixture = seedFixture(ctx);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const compact = responseBytes(
          await handle.client.callTool({
            name: 'etn.thoughts.resolve',
            arguments: { network_id: ctx.networkId, thought_ids: [fixture.richId] },
          }),
        );
        const full = responseBytes(
          await handle.client.callTool({
            name: 'etn.thoughts.resolve',
            arguments: { network_id: ctx.networkId, thought_ids: [fixture.richId], view: 'full' },
          }),
        );
        console.log(`[budgets] resolve.card compact=${compact}, full=${full}`);
        assert.ok(
          compact < full,
          `compact-проекция resolve (${compact} Б) должна быть меньше full (${full} Б)`,
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});

  it('точечный thoughts.get: compact по умолчанию, view full — прежняя форма', async () => {
    const ctx = await buildMcpContext();
    try {
      const fixture = seedFixture(ctx);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const compact = (await call(handle.client, 'etn.thoughts.get', {
          network_id: ctx.networkId,
          thought_id: fixture.richId,
        })) as Record<string, unknown>;
        // 0.17.2 (задача 68e7d0ed): компактная карточка get — набор
        // `COMPACT_CARD_THOUGHT_KEYS` плюс конверт `CARD_ENVELOPE_BLOCK_KEYS`;
        // сервисные и визуальные поля сняты, пустые контейнеры не пишутся.
        for (const key of [...COMPACT_SERVICE_FIELD_KEYS, ...COMPACT_VISUAL_FIELD_KEYS]) {
          assert.equal(key in compact, false, `get.compact: поле «${key}» снято`);
        }
        for (const key of Object.keys(compact)) {
          assert.ok(
            COMPACT_CARD_THOUGHT_KEYS.includes(key as never) ||
              CARD_ENVELOPE_BLOCK_KEYS.includes(key),
            `get.compact: лишнее поле «${key}»`,
          );
        }
        // Пустой контейнер не пишется — как у списочных записей (O12).
        assert.equal('synonyms' in compact, false, 'get.compact: пустые synonyms не пишутся');
        // Позитивная проба непустых `synonyms` (доработка 68e7d0ed по
        // замечанию верификатора): `synonyms` входит в
        // `COMPACT_CARD_THOUGHT_KEYS`, поэтому непустой массив доходит до
        // компактной карточки как есть. Удаление ключа из набора обязано
        // краснить эту проверку. Порядок фикстуры — как `ORDER BY synonym`
        // чтения синонимов.
        const synonyms = ['Альфа-синоним', 'Бета-синоним'];
        const withSynonyms = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Мысль с синонимами',
          synonyms,
        });
        const withSynonymsCard = (await call(handle.client, 'etn.thoughts.get', {
          network_id: ctx.networkId,
          thought_id: withSynonyms.id,
        })) as Record<string, unknown>;
        assert.deepEqual(
          withSynonymsCard.synonyms,
          synonyms,
          'get.compact: непустые synonyms присутствуют и равны исходному массиву',
        );
        // `meta` компактной карточки: без `link_stats` и прежних счётчиков
        // направлений, с `incoming_count`/`outgoing_count` (77ad0f43, 17ae1e97).
        const compactMeta = compact.meta as Record<string, unknown>;
        assert.equal('link_stats' in compactMeta, false, 'get.compact: meta.link_stats снят');
        assert.equal('parents_count' in compactMeta, false, 'get.compact: parents_count снят');
        assert.equal('children_count' in compactMeta, false, 'get.compact: children_count снят');
        assert.equal(typeof compactMeta.incoming_count, 'number', 'get.compact: incoming_count');
        assert.equal(typeof compactMeta.outgoing_count, 'number', 'get.compact: outgoing_count');

        // `view: "full"` — прежняя форма карточки (K5): сервисные и
        // визуальные поля, `meta.link_stats`, `parents_count`/`children_count`.
        const full = (await call(handle.client, 'etn.thoughts.get', {
          network_id: ctx.networkId,
          thought_id: fixture.richId,
          view: 'full',
        })) as Record<string, unknown>;
        assert.equal(full.version, 7);
        assert.equal(full.created_by, ctx.adminId);
        assert.equal(full.fg_color, '#112233');
        assert.equal(full.font_bold, true);
        const fullMeta = full.meta as Record<string, unknown>;
        assert.ok('link_stats' in fullMeta, 'get.full: meta.link_stats на месте');
        assert.equal(typeof fullMeta.parents_count, 'number');
        assert.equal(typeof fullMeta.children_count, 'number');
        assert.equal('incoming_count' in fullMeta, false, 'get.full: компактных счётчиков нет');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});

describe('guard: худые перечни MCP — инструкции/structure/subgraph (задача 2ea88bba)', { skip: !nativeAvailable() }, () => {
  /** Размер JSON-ответа в байтах UTF-8 (локально: `responseBytes` живёт в
   *  блоке другого describe). */
  const bytesOf = (result: ClientCallToolResult): number =>
    Buffer.byteLength(toolText(result), 'utf8');

  interface InstructionRow {
    id: string;
    summary: string | null;
    type_id: string | null;
  }
  interface StructureRow {
    id: string;
    title: string;
    purpose: string | null;
    children_count: number;
  }

  it('instructions — только корневые + summary; structure — строки purpose/children_count без превью и свойств, conventions всегда; subgraph — permanent ≤ 600', async () => {
    const ctx = await buildMcpContext();
    try {
      const fixture = seedFixture(ctx);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const client = handle.client;
        const longComment = 'Текст постоянного комментария для проверки предела превью. '.repeat(60);

        // Отдельные мысли с длинными комментариями: не пересекаются с карточками
        // resolve, поэтому раздувают только целевые перечни.
        await upsertPermanentViaWrite(client, ctx.networkId, fixture.instructionId, longComment);
        const longInstruction = await createThoughtViaWrite(client, ctx.networkId, {
          title: 'Длинная корневая инструкция',
          type: 'инструкция',
          comment: { body_md: longComment },
        });
        const longSection = await createThoughtViaWrite(client, ctx.networkId, {
          title: 'Длинный раздел',
          type: 'раздел',
          comment: { body_md: longComment },
        });
        const longNode = await createThoughtViaWrite(client, ctx.networkId, {
          title: 'Длинный узел подграфа',
          comment: { body_md: longComment },
          link: { direction: 'child', target_thought_id: fixture.richId },
        });

        const instructionsRaw = await client.callTool({
          name: 'etn.instructions',
          arguments: { network_id: ctx.networkId },
        });
        const instructions = toolJson<{ instructions: InstructionRow[] }>(instructionsRaw);
        const structureRaw = await client.callTool({
          name: 'etn.networks.structure',
          arguments: { network_id: ctx.networkId },
        });
        const structure = toolJson<{ conventions: string | null; sections: StructureRow[] }>(
          structureRaw,
        );
        const subgraphRaw = await client.callTool({
          name: 'etn.thoughts.subgraph',
          arguments: {
            network_id: ctx.networkId,
            seed_ids: [longNode.id],
            radius: 1,
            include_comments: true,
          },
        });
        const subgraph = toolJson<{
          comments?: Array<{ thought_id: string; permanent: { body_md: string } | null }>;
        }>(subgraphRaw);

        // --- замер (до проверок, чтобы факт печатался и при провале) ---------
        const longInstructionCard = instructions.instructions.find(
          (i) => i.id === longInstruction.id,
        );
        const longSectionRow = structure.sections.find((s) => s.id === longSection.id);
        const longNodeComments = subgraph.comments?.find((c) => c.thought_id === longNode.id);
        console.log(
          `[summary] instructions.summary=${
            longInstructionCard?.summary?.length ?? -1
          } structure.purpose=${longSectionRow?.purpose?.length ?? -1} subgraph.permanent=${
            longNodeComments?.permanent?.body_md.length ?? -1
          } | bytes: instructions=${bytesOf(instructionsRaw)} structure=${bytesOf(
            structureRaw,
          )} subgraph=${bytesOf(subgraphRaw)}`,
        );

        // --- instructions: только корневые + summary первого предложения -----
        const instructionIds = instructions.instructions.map((i) => i.id);
        assert.ok(instructionIds.includes(fixture.instructionId), 'корневая инструкция в перечне');
        assert.ok(
          !instructionIds.includes(fixture.nestedInstructionId),
          'под-инструкция НЕ должна попадать в перечень без keywords',
        );
        assert.ok(longInstructionCard !== undefined, 'длинная корневая инструкция в перечне');
        assert.equal(
          longInstructionCard!.summary,
          'Текст постоянного комментария для проверки предела превью',
          'summary — первое предложение своего комментария',
        );
        assert.equal(longInstructionCard!.type_id, fixture.instructionTypeId);
        assert.equal(
          'preview' in (longInstructionCard as unknown as Record<string, unknown>),
          false,
          'preview снят из карточки перечня',
        );

        // keywords ищет по всем инструкциям, включая подчинённые.
        const byKeywords = (await call(client, 'etn.instructions', {
          network_id: ctx.networkId,
          keywords: 'Под-инструкция',
        })) as { instructions: InstructionRow[] };
        assert.ok(
          byKeywords.instructions.some((i) => i.id === fixture.nestedInstructionId),
          'keywords должен находить под-инструкцию',
        );

        // --- structure: строки с purpose, без превью и свойств, conventions всегда
        assert.equal(structure.conventions, fixture.conventionsMarker, 'conventions — всегда');
        assert.ok(longSectionRow !== undefined, 'длинный раздел в перечне');
        // Назначение — первое предложение постоянного комментария (общий
        // хелпер `firstSentence`), а не превью на 600 знаков: в строке раздела
        // нет ни `permanent`, ни `properties` (0.17.2, задача 31d66cd6).
        assert.equal(
          longSectionRow!.purpose,
          'Текст постоянного комментария для проверки предела превью',
          'purpose — первое предложение своего комментария',
        );
        assert.equal(longSectionRow!.children_count, 0);
        for (const row of structure.sections) {
          assert.deepEqual(
            Object.keys(row).sort(),
            ['children_count', 'id', 'purpose', 'title'],
            'structure.sections[]: строка — ровно { id, title, purpose, children_count }',
          );
        }

        // --- subgraph: permanent ≤ 600 --------------------------------------
        assert.ok(longNodeComments !== undefined, 'комментарии узла подграфа присутствуют');
        assert.equal(
          longNodeComments!.permanent!.body_md.length,
          SUBGRAPH_PERMANENT_PREVIEW_CHARS,
          `превью permanent узла обязано быть ${SUBGRAPH_PERMANENT_PREVIEW_CHARS} символов`,
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});

// ===========================================================================
// Сторож 0.8.3 (задача 8b8f8123): карточка без дублей счётчиков, худые
// справочники, каталог типов без повторов структурных свойств.
// ===========================================================================

/**
 * Нарушения справочника `link_types` ответа `etn.thoughts.neighbors`
 * (ошибка e4751f8f). Справочник строится по представителям видимой группы,
 * поэтому его отсутствие законно, пока ни одна строка не несёт типа: в
 * смешанной параллельной группе представителем может стать нетипизированное
 * ребро (спека 97c82a0e, ревизия 12.12.2026). Обязательность условная — как
 * только хотя бы у одной строки непустой `link_type_id`, справочник обязан
 * присутствовать и содержать этот id; форма записей — прежняя
 * (`id`+`name_forward`+`name_reverse`). Возвращает список нарушений (пусто —
 * чисто), как самопроверки других сторожей (`guard-attachment-path-boundary`).
 */
function neighborCatalogViolations(
  neighbors: ReadonlyArray<{ link_type_id?: string | null }>,
  linkTypes: unknown,
): string[] {
  const violations: string[] = [];
  const table =
    typeof linkTypes === 'object' && linkTypes !== null && !Array.isArray(linkTypes)
      ? (linkTypes as Record<string, unknown>)
      : undefined;
  for (const row of neighbors) {
    const typeId = row.link_type_id;
    if (typeof typeId !== 'string' || typeId.length === 0) continue;
    if (table === undefined) {
      violations.push(`строка с link_type_id ${typeId}: справочник link_types отсутствует`);
    } else if (!(typeId in table)) {
      violations.push(`строка с link_type_id ${typeId}: типа нет в справочнике link_types`);
    }
  }
  for (const [id, entry] of Object.entries(table ?? {})) {
    const keys =
      typeof entry === 'object' && entry !== null && !Array.isArray(entry)
        ? Object.keys(entry).sort()
        : [];
    if (keys.join(',') !== 'id,name_forward,name_reverse') {
      violations.push(
        `neighbors.link_types.${id}: только id+имена, получено ${JSON.stringify(keys)}`,
      );
    }
  }
  return violations;
}

describe('guard: справочник link_types ответа соседей (ошибка e4751f8f)', () => {
  it('самопроверка: убрать таблицу из фикстуры — красный, вернуть — зелёный', () => {
    const typeId = '11111111-1111-4111-8111-111111111111';
    const typedRow = { link_type_id: typeId };
    const fullTable = {
      [typeId]: { id: typeId, name_forward: 'сторожит', name_reverse: 'охраняется' },
    };
    assert.deepEqual(
      neighborCatalogViolations([typedRow], fullTable),
      [],
      'полная фикстура — сторож зелёный',
    );
    assert.notDeepEqual(
      neighborCatalogViolations([typedRow], undefined),
      [],
      'таблица убрана из фикстуры — сторож обязан краснеть',
    );
    assert.notDeepEqual(
      neighborCatalogViolations([typedRow], {}),
      [],
      'пустая таблица при типизированной строке — красный',
    );
    assert.deepEqual(
      neighborCatalogViolations([typedRow], fullTable),
      [],
      'таблица возвращена — снова зелёный',
    );
    // Строка без типа: отсутствие справочника законно (смешанная группа).
    assert.deepEqual(
      neighborCatalogViolations([{ link_type_id: null }], undefined),
      [],
      'нетипизированная строка не требует справочника',
    );
    // Форма записи справочника — та же, что в исходном стороже.
    assert.notDeepEqual(
      neighborCatalogViolations([], { [typeId]: { id: typeId } }),
      [],
      'усечённая запись справочника — красный',
    );
  });
});

describe('guard: карточки, справочники и каталог типов (задача 8b8f8123)', { skip: !nativeAvailable() }, () => {
  /**
   * Нарушения формы компактной карточки (0.17.2, задача 68e7d0ed). Общий
   * валидатор для живого ответа и самопроверки: карточка старой формы
   * (сервисные поля, `meta.link_stats`, две строки одного имени, полное
   * описание вместо первого предложения) обязана давать непустой список.
   */
  function compactCardViolations(card: Record<string, unknown>): string[] {
    const violations: string[] = [];
    for (const key of Object.keys(card)) {
      if (
        !COMPACT_CARD_THOUGHT_KEYS.includes(key as never) &&
        !CARD_ENVELOPE_BLOCK_KEYS.includes(key)
      ) {
        violations.push(`лишнее поле «${key}»`);
      }
    }
    const meta = (card.meta ?? {}) as Record<string, unknown>;
    if ('link_stats' in meta) violations.push('meta.link_stats');
    if ('parents_count' in meta || 'children_count' in meta) {
      violations.push('прежние счётчики направлений');
    }
    if (typeof meta.incoming_count !== 'number' || typeof meta.outgoing_count !== 'number') {
      violations.push('нет incoming_count/outgoing_count');
    }
    const rows = Array.isArray(card.properties)
      ? (card.properties as Array<Record<string, unknown>>)
      : [];
    const names = rows.filter((row) => row.value_type === 'link').map((row) => String(row.property_name));
    if (new Set(names).size !== names.length) violations.push('дубли имён свойств-связей');
    for (const row of rows) {
      for (const key of CARD_PROPERTY_ROW_SERVICE_FIELD_KEYS) {
        if (key in row) violations.push(`служебное поле строки «${key}»`);
      }
      if (typeof row.description === 'string' && row.description.includes('. ')) {
        violations.push('описание строки — не первое предложение');
      }
    }
    return violations;
  }

  it('карточка: одна строка на имя свойства-связи, описания из реестра, meta-счётчики направлений, справочники id+name(+icon), types.list без повторов', async () => {
    const ctx = await buildMcpContext();
    try {
      const fixture = seedFixture(ctx);
      // Точечный ndb (та же кэшированная связь, что у MCP-сервера): тип связи
      // и типизированное ребро без MCP-обвязки.
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const linkTypeId = randomUUID();
      ndb
        .prepare(
          `INSERT INTO link_types (id, name_forward, name_forward_key, name_reverse,
                                   name_reverse_key, description, color, style,
                                   version, created_at, updated_at, created_by)
           VALUES (?, 'сторожит', type_name_key('сторожит'), 'охраняется',
                   type_name_key('охраняется'), 'описание сторожа связи', '#ff0000', 'dashed',
                   1, '2024', '2024', ?)`,
        )
        .run(linkTypeId, ctx.adminId);
      insertLink(ndb, fixture.richId, fixture.grandId, linkTypeId, { userId: ctx.adminId });
      // Реестровое свойство-связь БЕЗ привязки к типу: в карточке даёт
      // внетиповую строку (`outside_type: true`), описание — из реестра
      // (0.17.2, требование 75a47975). Пара к типу связи создаётся здесь
      // напрямую, чтобы не гонять полный `etn.ontology.write`.
      const propertyId = randomUUID();
      ndb
        .prepare(
          `INSERT INTO properties (id, layer_id, deleted, base_version, name, name_key,
                                   value_type, config, description,
                                   created_at, updated_at, created_by, updated_by,
                                   created_at_ms, updated_at_ms)
           VALUES (?, ?, 0, 0, 'сторожит', type_name_key('сторожит'), 'link', ?,
                   'Внетиповое свойство сторожа. Хвост описания.', '2024', '2024', ?, ?, 0, 0)`,
        )
        .run(propertyId, ndb.layerId, JSON.stringify({ link_type_id: linkTypeId }), ctx.adminId, ctx.adminId);

      // Симметричное свойство-связь (одно имя пары на оба направления): одна
      // строка карточки, счётчик — УНИКАЛЬНЫЕ цели, а не рёбра.
      const symmetricLinkTypeId = randomUUID();
      ndb
        .prepare(
          `INSERT INTO link_types (id, name_forward, name_forward_key, name_reverse,
                                   name_reverse_key, description, color, style,
                                   version, created_at, updated_at, created_by)
           VALUES (?, 'корешится', type_name_key('корешится'), 'корешится',
                   type_name_key('корешится'), 'симметрия сторожа', '#00ff00', 'solid',
                   1, '2024', '2024', ?)`,
        )
        .run(symmetricLinkTypeId, ctx.adminId);
      const symmetricPropertyId = randomUUID();
      ndb
        .prepare(
          `INSERT INTO properties (id, layer_id, deleted, base_version, name, name_key,
                                   value_type, config, description,
                                   created_at, updated_at, created_by, updated_by,
                                   created_at_ms, updated_at_ms)
           VALUES (?, ?, 0, 0, 'корешится', type_name_key('корешится'), 'link', ?,
                   'Симметричное свойство сторожа. Хвост описания.', '2024', '2024', ?, ?, 0, 0)`,
        )
        .run(
          symmetricPropertyId,
          ndb.layerId,
          JSON.stringify({ link_type_id: symmetricLinkTypeId }),
          ctx.adminId,
          ctx.adminId,
        );
      insertLink(ndb, fixture.richId, fixture.grandId, symmetricLinkTypeId, { userId: ctx.adminId });
      insertLink(ndb, fixture.grandId, fixture.richId, symmetricLinkTypeId, { userId: ctx.adminId });
      const trashedTargetId = insertRichThought(ndb, 'Корзинная цель симметрии', {
        typeId: null,
        userId: ctx.adminId,
        trashed: true,
        markedAt: new Date().toISOString(),
      });
      insertLink(ndb, fixture.richId, trashedTargetId, symmetricLinkTypeId, {
        userId: ctx.adminId,
        trashed: true,
      });

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const client = handle.client;

        // --- resolve: карточка (тоже «карточка» — без дублей) ---------------
        const resolve = (await call(client, 'etn.thoughts.resolve', {
          network_id: ctx.networkId,
          thought_ids: [fixture.richId],
        })) as {
          items: Array<Record<string, unknown>>;
          thought_types: Record<string, Record<string, unknown>>;
          property_descriptions: Record<string, string>;
        };
        const card = resolve.items[0]!;
        assert.deepEqual(compactCardViolations(card), [], 'resolve: карточка компактная');
        // 1. Компактная карточка resolve: одна строка на ИМЯ свойства-связи,
        //    набор полей строки — `COMPACT_PROPERTY_ROW_KEYS`, служебные поля
        //    строк сняты, описаний в строках нет (они в словаре ответа).
        const cardProps = card.properties as Array<Record<string, unknown>>;
        assert.ok(Array.isArray(cardProps), 'resolve: properties — массив');
        assert.ok(cardProps.length > 0, 'resolve: непустой набор свойств');
        const linkNames = cardProps
          .filter((p) => p.value_type === 'link')
          .map((p) => String(p.property_name));
        assert.deepEqual(
          [...new Set(linkNames)].sort(),
          [...linkNames].sort(),
          'resolve: имя свойства-связи встречается одной строкой',
        );
        for (const row of cardProps) {
          for (const key of Object.keys(row)) {
            assert.ok(
              COMPACT_PROPERTY_ROW_KEYS.includes(key),
              `resolve.property «${String(row.property_name)}»: лишнее поле «${key}»`,
            );
          }
          for (const key of CARD_PROPERTY_ROW_SERVICE_FIELD_KEYS) {
            assert.equal(key in row, false, `resolve: служебное поле строки «${key}» снято`);
          }
          assert.equal('description' in row, false, 'resolve: описание в строке не дублируется');
        }
        // 2. Структурные «Родители»/«Потомки» — счётчики без значений.
        const structuralRows = cardProps.filter(
          (p) => p.property_name === 'Родители' || p.property_name === 'Потомки',
        );
        assert.equal(structuralRows.length, 2, 'resolve: обе структурные строки');
        for (const row of structuralRows) {
          assert.equal(row.value_type, 'link', 'resolve: структурная строка — свойство-связь');
          assert.equal(typeof row.count, 'number', 'resolve: у структурного свойства есть count');
          assert.equal('value' in row, false, 'resolve: структурное свойство без значений');
          assert.equal('targets' in row, false, 'resolve: структурное свойство без целей');
        }
        // 3. `meta` компактной карточки: без `link_stats`, счётчики направлений
        //    считают живые рёбра всех типов (17ae1e97).
        const cardMeta = card.meta as Record<string, unknown>;
        assert.equal('link_stats' in cardMeta, false, 'resolve: meta.link_stats снят');
        assert.equal('parents_count' in cardMeta, false, 'resolve: parents_count снят');
        assert.equal('children_count' in cardMeta, false, 'resolve: children_count снят');
        const liveEdgeCount = (column: 'source_id' | 'target_id'): number =>
          (
            ndb
              .prepare(
                `SELECT COUNT(*) AS c FROM links_v
                  WHERE ${column} = ? AND active = 1 AND marked_for_deletion = 0`,
              )
              .get(fixture.richId) as { c: number }
          ).c;
        assert.equal(
          cardMeta.incoming_count,
          liveEdgeCount('target_id'),
          'resolve: incoming_count — живые входящие рёбра всех типов',
        );
        assert.equal(
          cardMeta.outgoing_count,
          liveEdgeCount('source_id'),
          'resolve: outgoing_count — живые исходящие рёбра всех типов',
        );
        // 4. Симметричное свойство: одна строка, `symmetric: true`, счётчик —
        //    УНИКАЛЬНЫЕ цели (как `total` витрины значений), а не рёбра.
        const symmetricRow = cardProps.find((p) => p.property_name === 'корешится');
        assert.ok(symmetricRow, 'resolve: строка симметричного свойства');
        assert.equal(symmetricRow!.symmetric, true, 'resolve: признак симметричности');
        assert.equal(
          symmetricRow!.count,
          1,
          'resolve: симметричное свойство считает цели, а не рёбра',
        );
        // 5. Описания свойств — один раз на ответ, первым предложением реестра.
        assert.equal(
          resolve.property_descriptions[propertyId],
          'Внетиповое свойство сторожа',
          'resolve: property_descriptions — первое предложение описания реестра',
        );
        assert.equal(
          resolve.property_descriptions[symmetricPropertyId],
          'Симметричное свойство сторожа',
          'resolve: словарь покрывает симметричное свойство',
        );
        // 6. Вложенный тип карточки — без визуальных полей и иерархии.
        const cardType = card.type as Record<string, unknown>;
        for (const key of COMPACT_VISUAL_FIELD_KEYS) {
          assert.equal(key in cardType, false, `resolve: card.type не должен нести «${key}»`);
        }
        assert.equal('parent_id' in cardType, false, 'resolve: card.type без parent_id');
        assert.equal('is_root' in cardType, false, 'resolve: card.type без is_root');
        assert.equal(typeof cardType.name, 'string', 'resolve: card.type.name');
        assert.ok('description' in cardType, 'resolve: card.type.description');
        // 7. Справочник thought_types списка — только id+name+icon.
        for (const [id, entry] of Object.entries(resolve.thought_types)) {
          assert.deepEqual(
            Object.keys(entry).sort(),
            ['icon', 'id', 'name'],
            `resolve.thought_types.${id}: только id+name+icon`,
          );
        }

        // --- get: та же компактная карточка, описание — в строке -------------
        const got = (await call(client, 'etn.thoughts.get', {
          network_id: ctx.networkId,
          thought_id: fixture.richId,
        })) as Record<string, unknown>;
        assert.deepEqual(compactCardViolations(got), [], 'get: карточка компактная');
        const gotProps = got.properties as Array<Record<string, unknown>>;
        const gotStructural = gotProps.filter(
          (p) => p.property_name === 'Родители' || p.property_name === 'Потомки',
        );
        assert.equal(gotStructural.length, 2, 'get: обе структурные строки');
        for (const p of gotStructural) {
          assert.equal(typeof p.count, 'number', 'get: у структурного свойства есть count');
        }
        const gotSymmetric = gotProps.find((p) => p.property_name === 'корешится');
        assert.ok(gotSymmetric, 'get: строка симметричного свойства');
        assert.equal(gotSymmetric!.symmetric, true, 'get: признак симметричности');
        assert.equal(gotSymmetric!.count, 1, 'get: счётчик симметричного — цели, не рёбра');
        const gotOutside = gotProps.find((p) => p.property_id === propertyId);
        assert.ok(gotOutside, 'get: внетиповая строка с реестровым id');
        assert.equal(gotOutside!.outside_type, true, 'get: внетиповая строка помечена');
        assert.equal(
          gotOutside!.description,
          'Внетиповое свойство сторожа',
          'get: описание реестра — первое предложение, в том числе у внетиповой строки',
        );
        assert.equal(
          'link_stats' in (got.meta as Record<string, unknown>),
          false,
          'get.compact: meta.link_stats снят',
        );
        assert.equal('property_descriptions' in got, false, 'get: словаря описаний нет');
        const gotType = got.type as Record<string, unknown>;
        for (const key of COMPACT_VISUAL_FIELD_KEYS) {
          assert.equal(key in gotType, false, `get: type не должен нести «${key}»`);
        }

        // --- subgraph / neighbors: худые справочники ------------------------
        const sg = (await call(client, 'etn.thoughts.subgraph', {
          network_id: ctx.networkId,
          seed_ids: [fixture.richId],
          radius: 1,
        })) as { thought_types: Record<string, object>; link_types: Record<string, object> };
        for (const [id, entry] of Object.entries(sg.thought_types)) {
          assert.deepEqual(
            Object.keys(entry).sort(),
            ['icon', 'id', 'name'],
            `subgraph.thought_types.${id}: только id+name+icon`,
          );
        }
        for (const [id, entry] of Object.entries(sg.link_types)) {
          assert.deepEqual(
            Object.keys(entry).sort(),
            ['id', 'name_forward', 'name_reverse'],
            `subgraph.link_types.${id}: только id+имена`,
          );
        }
        const nb = (await call(client, 'etn.thoughts.neighbors', {
          network_id: ctx.networkId,
          thought_id: fixture.richId,
          dir: 'both',
        })) as {
          neighbors: Array<{ link_type_id?: string | null }>;
          link_types?: Record<string, unknown>;
        };
        // Ошибка e4751f8f: справочник — по представителям видимой группы,
        // поэтому в смешанной параллельной группе его отсутствие законно;
        // обязательность условная — типизированная строка требует справочник
        // со своим id. Форма записей проверяется как раньше.
        const catalogViolations = neighborCatalogViolations(nb.neighbors, nb.link_types);
        assert.deepEqual(
          catalogViolations,
          [],
          `neighbors.link_types: ${catalogViolations.join('; ')}`,
        );

        // Детерминированная типизированная строка: фильтр по типу оставляет в
        // видимой группе только типизированное ребро, поэтому представитель
        // несёт link_type_id и справочник обязан содержать этот тип — без
        // фильтра нетипизированный представитель смешанной группы скрыл бы
        // проверку наличия справочника.
        const typedNeighbors = (await call(client, 'etn.thoughts.neighbors', {
          network_id: ctx.networkId,
          thought_id: fixture.richId,
          dir: 'children',
          link_filter: { type_ids: [linkTypeId] },
        })) as {
          neighbors: Array<{ link_id: string; link_type_id?: string | null }>;
          link_types?: Record<string, unknown>;
        };
        assert.ok(typedNeighbors.neighbors.length > 0, 'фильтр по типу оставил ребро');
        assert.ok(
          typedNeighbors.neighbors.every((row) => row.link_type_id === linkTypeId),
          'каждая строка под фильтром типа несёт его id',
        );
        const typedCatalogViolations = neighborCatalogViolations(
          typedNeighbors.neighbors,
          typedNeighbors.link_types,
        );
        assert.deepEqual(
          typedCatalogViolations,
          [],
          `neighbors.link_types (typed): ${typedCatalogViolations.join('; ')}`,
        );

        // --- types.list: без повторов структурных и сервисных полей ---------
        const types = (await call(client, 'etn.types.list', {
          network_id: ctx.networkId,
        })) as {
          thought_types: Array<{ id: string; properties: Array<Record<string, unknown>> }>;
          structural_properties_note?: string;
        };
        assert.equal(
          types.structural_properties_note,
          STRUCTURAL_PROPERTIES_NOTE,
          'types.list: строка-константа о структурных свойствах',
        );
        let structuralSeen = 0;
        for (const type of types.thought_types) {
          for (const prop of type.properties) {
            const cfg = prop.config as { structural?: boolean } | null | undefined;
            if (cfg?.structural === true) structuralSeen += 1;
            for (const field of PROPERTY_BINDING_SERVICE_FIELDS) {
              assert.equal(
                field in prop,
                false,
                `types.list.${type.id}.properties: сервисное поле «${field}» не должно возвращаться`,
              );
            }
          }
        }
        assert.equal(
          structuralSeen,
          0,
          'types.list: структурные «Родители»/«Потомки» не повторяются в каждом типе',
        );

        // --- types.list { scope: "properties" }: строки витрины свойств -------
        // 0.17.2 (задача 1b8c9b7e, требование 8e9a7114): витрина компактна по
        // умолчанию — `{id, name, value_type}`; у свойства-связи добавляются
        // имена обеих сторон и `symmetric`; описание — только `compact: false`.
        const propertyShowcase = (await call(client, 'etn.types.list', {
          network_id: ctx.networkId,
          scope: 'properties',
        })) as { properties?: Array<Record<string, unknown>>; meta?: unknown };
        assert.ok(
          Array.isArray(propertyShowcase.properties) && propertyShowcase.properties.length > 0,
          'types.list.properties: витрина свойств непуста',
        );
        assertRowsShape(propertyShowcase.properties, 'types.list.properties');
        for (const row of propertyShowcase.properties!) {
          const isLink = row.value_type === 'link';
          assert.deepEqual(
            Object.keys(row).sort(),
            isLink
              ? ['id', 'name', 'name_forward', 'name_reverse', 'symmetric', 'value_type']
              : ['id', 'name', 'value_type'],
            `types.list.properties.${String(row.id)}: форма компактной строки`,
          );
          assert.equal(typeof row.name, 'string', 'types.list.properties: name — строка');
          assert.equal(
            'description' in row,
            false,
            'types.list.properties: описание по умолчанию не отдаётся',
          );
          assert.equal('config' in row, false, 'types.list.properties: config не в витрине');
          if (isLink) {
            assert.equal(typeof row.symmetric, 'boolean', 'types.list.properties: symmetric');
            assert.ok(
              row.name_forward === null || typeof row.name_forward === 'string',
              'types.list.properties: name_forward — строка или null',
            );
            assert.ok(
              row.name_reverse === null || typeof row.name_reverse === 'string',
              'types.list.properties: name_reverse — строка или null',
            );
          }
        }

        const propertyShowcaseFull = (await call(client, 'etn.types.list', {
          network_id: ctx.networkId,
          scope: 'properties',
          compact: false,
        })) as { properties?: Array<Record<string, unknown>> };
        assertRowsShape(propertyShowcaseFull.properties, 'types.list.properties.compact:false');
        for (const row of propertyShowcaseFull.properties ?? []) {
          assert.equal(
            'description' in row,
            true,
            'types.list.properties: compact:false добавляет описание',
          );
          assert.ok(
            row.description === null || typeof row.description === 'string',
            'types.list.properties: description — строка или null',
          );
          assert.equal('config' in row, false, 'types.list.properties: config не в витрине');
        }
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('самопроверка: карточка старой формы краснеет, компактная — зелёная', () => {
    // Подсунутая карточка прежней формы: сервисные поля и `version`,
    // `meta.link_stats` с прежними счётчиками, две строки одного имени
    // свойства-связи, полное описание вместо первого предложения.
    const legacy = {
      id: 'legacy',
      title: 'Старая карточка',
      type_id: null,
      icon: null,
      active: true,
      marked_for_deletion: false,
      created_at: '2024',
      updated_at: '2024',
      version: 7,
      created_by: 'u',
      properties: [
        {
          property_id: 'p1',
          property_name: 'Родители',
          value_type: 'link',
          count: 1,
          outside_type: false,
          direction: 'in',
          structural: true,
          description: 'Первое предложение. Второе предложение.',
        },
        { property_id: 'p2', property_name: 'Родители', value_type: 'link', count: 2, outside_type: false },
      ],
      meta: { link_stats: { stats: [] }, parents_count: 0, children_count: 0 },
    };
    const violations = compactCardViolations(legacy);
    assert.notDeepEqual(violations, [], 'старая форма обязана краснеть');
    for (const expected of [
      'лишнее поле «version»',
      'лишнее поле «created_by»',
      'meta.link_stats',
      'прежние счётчики направлений',
      'нет incoming_count/outgoing_count',
      'дубли имён свойств-связей',
      'служебное поле строки «structural»',
      'описание строки — не первое предложение',
    ]) {
      assert.ok(violations.includes(expected), `самопроверка: «${expected}» найдено`);
    }
    const compact = {
      id: 'compact',
      title: 'Компактная карточка',
      type_id: null,
      icon: null,
      active: true,
      marked_for_deletion: false,
      created_at: '2024',
      updated_at: '2024',
      properties: [
        {
          property_id: 'p1',
          property_name: 'Родители',
          value_type: 'link',
          count: 1,
          outside_type: false,
          description: 'Первое предложение',
        },
      ],
      meta: { incoming_count: 0, outgoing_count: 0 },
    };
    assert.deepEqual(compactCardViolations(compact), [], 'компактная форма зелёная');
  });
});// ===========================================================================
// Сторож 0.16.1 (задача f34066e1, операция 22f1ea95): блоки «Открытые дела» и
// напоминания карточки включаются ТОЛЬКО флагом `include_task_meta` и не
// раздувают ответ сверх бюджета 10+10 строк.
// ===========================================================================

/**
 * Бюджеты прироста ответа от `include_task_meta` (байты UTF-8) на карточке с
 * ПРЕДЕЛЬНЫМ блоком: 10 открытых задач и 1 напоминание.
 *
 * Факты (фикстура сторожа, 2026-11-14): get +4794 Б, resolve на 2 карточки +5575 Б.
 * Пороги — «факт × ~1,4» (факты фиксирует `console.log` теста): правка с
 * ожидаемым ростом данных не краснит зря, а снятие лимита 10 строк или возврат
 * блоков по умолчанию (прирост на десятки процентов) роняет сторож.
 */
const THOUGHT_META_GET_BUDGET_BYTES = 6700;
const THOUGHT_META_RESOLVE_BUDGET_BYTES = 7800;

describe(
  'guard: meta карточки — флаг include_task_meta и бюджет (задача f34066e1)',
  { skip: !nativeAvailable() },
  () => {
    /** Размер JSON-ответа в байтах UTF-8 (в этой области видимости своего нет). */
    const bytesOf = (result: ClientCallToolResult): number =>
      Buffer.byteLength(toolText(result), 'utf8');

    it('по умолчанию блоков нет; с флагом прирост укладывается в бюджет 10+10', async () => {
      const ctx = await buildMcpContext();
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const client = handle.client;
          const subject = await createThoughtViaWrite(client, ctx.networkId, {
            title: 'Предмет дел',
          });
          const other = await createThoughtViaWrite(client, ctx.networkId, {
            title: 'Соседняя карточка',
          });
          // Источник задач — постоянный комментарий отдельной мысли (карточка
          // субъекта остаётся без собственного комментария).
          const owner = await createThoughtViaWrite(client, ctx.networkId, {
            title: 'Список дел сторожа',
          });
          const lines = Array.from(
            { length: 12 },
            (_, index) =>
              `- [ ] Дело ${index + 1} [[2027-03-${String(index + 1).padStart(2, '0')}]] [[#${subject.id}]]`,
          );
          await upsertPermanentViaWrite(client, ctx.networkId, owner.id, lines.join('\n'));
          const reminder = await callOp(client, 'reminders.create', {
            network_id: ctx.networkId,
            subject_type: 'thought',
            subject_id: subject.id,
            kind: 'one',
            schedule: { type: 'once' },
            anchor_at: '2030-01-15T09:00:00.000Z',
          });
          assert.equal(reminder.isError, undefined, toolText(reminder));

          const getPlain = await client.callTool({
            name: 'etn.thoughts.get',
            arguments: { network_id: ctx.networkId, thought_id: subject.id },
          });
          const getMeta = await client.callTool({
            name: 'etn.thoughts.get',
            arguments: {
              network_id: ctx.networkId,
              thought_id: subject.id,
              include_task_meta: true,
            },
          });
          const resolvePlain = await client.callTool({
            name: 'etn.thoughts.resolve',
            arguments: { network_id: ctx.networkId, thought_ids: [subject.id, other.id] },
          });
          const resolveMeta = await client.callTool({
            name: 'etn.thoughts.resolve',
            arguments: {
              network_id: ctx.networkId,
              thought_ids: [subject.id, other.id],
              include_task_meta: true,
            },
          });
          for (const [label, result] of [
            ['get.plain', getPlain],
            ['get.meta', getMeta],
            ['resolve.plain', resolvePlain],
            ['resolve.meta', resolveMeta],
          ] as const) {
            assert.equal(result.isError, undefined, `${label}: ${toolText(result)}`);
          }

          // 1. По умолчанию блоков нет ни в одной карточке.
          const plainCard = toolJson<{ meta: Record<string, unknown> }>(getPlain);
          assert.equal('open_tasks' in plainCard.meta, false, 'get без флага не несёт open_tasks');
          assert.equal('reminders' in plainCard.meta, false, 'get без флага не несёт reminders');
          const plainBatch = toolJson<{ items: Array<{ meta: Record<string, unknown> }> }>(
            resolvePlain,
          );
          for (const card of plainBatch.items) {
            assert.equal('open_tasks' in card.meta, false, 'resolve без флага не несёт open_tasks');
            assert.equal('reminders' in card.meta, false, 'resolve без флага не несёт reminders');
          }

          // 2. С флагом блоки полны до бюджета 10+10.
          const metaCard = toolJson<{
            meta: {
              open_tasks: { total: number; shown: number; truncated: boolean; items: unknown[] };
              reminders: { total: number; shown: number; items: unknown[] };
            };
          }>(getMeta);
          assert.equal(metaCard.meta.open_tasks.total, 12);
          assert.equal(metaCard.meta.open_tasks.items.length, 10);
          assert.equal(metaCard.meta.open_tasks.shown, 10);
          assert.equal(metaCard.meta.open_tasks.truncated, true);
          assert.equal(metaCard.meta.reminders.items.length, 1);

          // 3. Прирост ограничен: лимит строк и отсутствие блоков по умолчанию.
          const getDelta = bytesOf(getMeta) - bytesOf(getPlain);
          const resolveDelta = bytesOf(resolveMeta) - bytesOf(resolvePlain);
          console.log(
            `[meta budget] get: plain=${bytesOf(getPlain)} meta=${bytesOf(getMeta)} (+${getDelta}); ` +
              `resolve: plain=${bytesOf(resolvePlain)} meta=${bytesOf(resolveMeta)} (+${resolveDelta})`,
          );
          assert.ok(getDelta > 0, 'с флагом блоки реально добавляются');
          assert.ok(
            getDelta <= THOUGHT_META_GET_BUDGET_BYTES,
            `get с include_task_meta: прирост ${getDelta} Б превышает бюджет ${THOUGHT_META_GET_BUDGET_BYTES} Б`,
          );
          assert.ok(resolveDelta > 0, 'resolve с флагом блоки реально добавляет');
          assert.ok(
            resolveDelta <= THOUGHT_META_RESOLVE_BUDGET_BYTES,
            `resolve с include_task_meta: прирост ${resolveDelta} Б превышает бюджет ${THOUGHT_META_RESOLVE_BUDGET_BYTES} Б`,
          );
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });
  },
);

// ===========================================================================
// Общий хелпер первого предложения (задача dda232e6, N10)
//
// Тесты общие для `summary` инструкции (эта задача) и `purpose` раздела
// (задача 31d66cd6): один алгоритм — один набор краёв. Проверяется сигнатура
// `firstSentence(text, maxChars?)` и зафиксированный N10 алгоритм: терминатор
// `.`/`!`/`?` с пробелом или концом строки (знак не входит), переносы — в
// пробел, шаблонные метки «Когда применять»/«Зачем» отбрасываются, длинное
// предложение обрезается по границе слова с многоточием и итог ≤ maxChars.
// ===========================================================================

describe('firstSentence — общий хелпер первого предложения (N10, задача dda232e6)', () => {
  it('терминаторы .!? с пробелом или концом строки; знак не входит; переносы — пробел', () => {
    assert.equal(firstSentence('Первое. Второе!'), 'Первое');
    assert.equal(firstSentence('Первое! Второе?'), 'Первое');
    assert.equal(firstSentence('Вопрос? Ответ.'), 'Вопрос');
    assert.equal(firstSentence('Точка в конце.'), 'Точка в конце');
    assert.equal(firstSentence('Единственное предложение'), 'Единственное предложение');
    // Десятичная точка и имя файла предложение не рвут — после знака нет пробела.
    assert.equal(firstSentence('Число 3.14 не конец. Конец.'), 'Число 3.14 не конец');
    assert.equal(
      firstSentence('Код в `server/src/domain/file.ts:12`. Дальше.'),
      'Код в `server/src/domain/file.ts:12`',
    );
    // Перенос строки внутри абзаца — пробел, а не граница предложения.
    assert.equal(firstSentence('Строка\nпродолжается. Вторая.'), 'Строка продолжается');
  });

  it('метка «Когда применять» отбрасывается — жирная и заголовком', () => {
    assert.equal(
      firstSentence('**Когда применять.** Абзац с содержанием. Ещё.'),
      'Абзац с содержанием',
    );
    assert.equal(firstSentence('## Когда применять\n\nАбзац с содержанием.'), 'Абзац с содержанием');
    // Заголовок и содержание без пустой строки — метка-строка отброшена.
    assert.equal(firstSentence('## Когда применять\nПо команде пользователя.'), 'По команде пользователя');
    assert.equal(firstSentence('**Когда применять.**'), null);
  });

  it('метка «Зачем» отбрасывается; шаблон без содержания и пустой текст — null', () => {
    assert.equal(firstSentence('## Зачем\n\nНужна для проверки.'), 'Нужна для проверки');
    assert.equal(firstSentence('**Зачем.** Смысл правила.'), 'Смысл правила');
    assert.equal(firstSentence('**Зачем.**'), null);
    assert.equal(firstSentence('## Зачем'), null);
    assert.equal(firstSentence(''), null);
    assert.equal(firstSentence('   \n\n '), null);
    assert.equal(firstSentence(null), null);
    assert.equal(firstSentence(undefined), null);
  });

  it('maxChars: длинный первый абзац — обрезка по границе слова с многоточием', () => {
    const summary = firstSentence('Слово '.repeat(100), FIRST_SENTENCE_MAX_CHARS);
    assert.ok(summary !== null);
    assert.ok(summary.length <= FIRST_SENTENCE_MAX_CHARS, 'итог ≤ maxChars');
    assert.ok(summary.endsWith('…'), 'многоточие в конце');
    assert.match(summary, /^(?:Слово )+Слово…$/u, 'слово не разорвано');
    // Итог не длиннее maxChars, включая многоточие.
    const capped = firstSentence('Alpha Beta Gamma Delta', 12);
    assert.equal(capped, 'Alpha Beta…');
    assert.ok((capped ?? '').length <= 12);
  });

  it('maxChars не задан — предложение целиком, без обрезки', () => {
    const long = `${'Очень длинное предложение '.repeat(20)}конец`;
    assert.equal(firstSentence(long), long);
  });
});

/* self-source-anchors:start */
/**
 * Якорь самопроверки: полный текст каждого верхнеуровневого `it(...)` этого
 * файла удержан по хешу, а весь остальной код, фикстуры и чтения источников —
 * хешем скелета (файл без блока якорей, комментариев и `it`). Снятие `it`,
 * изменение ассерта, no-op помощника или подмена чтения/источника — красный;
 * пара взаимных якорных `it` ловит снятие каждого из них и подмену собственного
 * чтения; границы самопроверки — точный список 1–4 в шапке файла, пересчёт —
 * `npm run guard:anchors -- <пакет>`; свежесть якорей стережёт
 * `guard-anchors-fresh.test.ts`.
 */
const SELF_SOURCE_SKELETON_HASH = '65b86ef657ab80fc';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'все списочные инструменты отдают записи без визуальных/сервисных полей и пустых контейнеров', hash: '39232250f59d8f5c' },
  { name: 'типичные списочные ответы укладываются в числовые пороги', hash: 'df22543c4886afed' },
  { name: 'компактная проекция строго меньше полной на той же карточке', hash: '242b5182fafb9113' },
  { name: 'точечный thoughts.get: compact по умолчанию, view full — прежняя форма', hash: '18763d69440cdc8f' },
  { name: 'instructions — только корневые + summary; structure — строки purpose/children_count без превью и свойств, conventions всегда; subgraph — permanent ≤ 600', hash: '211b1326587b9c72' },
  { name: 'самопроверка: убрать таблицу из фикстуры — красный, вернуть — зелёный', hash: '45cdfedbbd690a81' },
  { name: 'карточка: одна строка на имя свойства-связи, описания из реестра, meta-счётчики направлений, справочники id+name(+icon), types.list без повторов', hash: '853687e5bfeac0a1' },
  { name: 'самопроверка: карточка старой формы краснеет, компактная — зелёная', hash: '03c1c8f8b627613c' },
  { name: 'по умолчанию блоков нет; с флагом прирост укладывается в бюджет 10+10', hash: '30b2a680f6fe1664' },
  { name: 'терминаторы .!? с пробелом или концом строки; знак не входит; переносы — пробел', hash: '8a2cbe2f5ae33bd8' },
  { name: 'метка «Когда применять» отбрасывается — жирная и заголовком', hash: '8199641b18b7b6a1' },
  { name: 'метка «Зачем» отбрасывается; шаблон без содержания и пустой текст — null', hash: 'd979f62ad0f9d019' },
  { name: 'maxChars: длинный первый абзац — обрезка по границе слова с многоточием', hash: '88686cc5cf1c5eb2' },
  { name: 'maxChars не задан — предложение целиком, без обрезки', hash: '218b46dce59032a9' },
  { name: 'якорь самопроверки: тексты it не сокращены (прямой)', hash: '20a7fb8741d0850c' },
  { name: 'якорь самопроверки: тексты it не сокращены (взаимный)', hash: '9af619796dab2b86' },
];

describe('якорь самопроверки: тексты it не сокращены', () => {
  it('якорь самопроверки: тексты it не сокращены (прямой)', () => {
    const source = fs.readFileSync(new URL(import.meta.url), 'utf8');
    assert.equal(
      fs.statSync(new URL(import.meta.url)).size,
      Buffer.byteLength(source, 'utf8'),
      'чтение сторожа не совпадает с реальным размером файла',
    );
    const skeletonFound = selfSourceSkeletonViolations(source, SELF_SOURCE_SKELETON_HASH);
    assert.deepEqual(skeletonFound, [], skeletonFound.join('\n'));
    assert.equal(
      selfSourceSkeletonViolations('const x = 1;', 'broken').length,
      1,
      'фикстура скелета: несовпавший якорь — красный',
    );
    assert.equal(
      selfSourceSkeletonViolations('const x = 1;', selfSourceSkeletonHash('const x = 1;')).length,
      0,
      'фикстура скелета: совпавший якорь — чисто',
    );
    const found = selfSourceAnchorsViolations(source, SELF_SOURCE_ANCHORS);
    assert.deepEqual(found, [], found.join('\n'));
    const probe = 'it("x", () => { assert.ok(true); })';
    assert.equal(
      selfSourceAnchorsViolations(probe, [{ name: 'x', hash: selfSourceAnchorHash(probe) }]).length,
      0,
      'фикстура якоря: совпадающий текст — чисто',
    );
    assert.equal(
      selfSourceAnchorsViolations(probe, [{ name: 'x', hash: 'broken' }]).length,
      1,
      'фикстура якоря: изменённый текст — красный',
    );
  });

  it('якорь самопроверки: тексты it не сокращены (взаимный)', () => {
    const source = fs.readFileSync(new URL(import.meta.url), 'utf8');
    assert.equal(
      fs.statSync(new URL(import.meta.url)).size,
      Buffer.byteLength(source, 'utf8'),
      'чтение сторожа не совпадает с реальным размером файла',
    );
    const skeletonFound = selfSourceSkeletonViolations(source, SELF_SOURCE_SKELETON_HASH);
    assert.deepEqual(skeletonFound, [], skeletonFound.join('\n'));
    const found = selfSourceAnchorsViolations(source, SELF_SOURCE_ANCHORS);
    assert.deepEqual(found, [], found.join('\n'));
  });
});
/* self-source-anchors:end */
