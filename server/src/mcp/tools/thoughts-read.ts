/**
 * thoughts-read.ts — MCP-инструменты области «registerThoughtsReadTools, registerFindDuplicatesTool».
 * Вынесено из `tools.ts` (ADR 8c93f03a, веха 7 версии 0.8.2) без изменения
 * поведения: фасады разбиты на модули по областям, логика — в домене.
 *
 * Cross-network (fan-out) режим (задача eb1a3f43, требование c98d5d19):
 * `etn.thoughts.search`, `etn.thoughts.query` и `etn.thoughts.find_duplicates`
 * принимают опциональный `network_ids`. При его наличии вызов делегирует
 * `cross-network-search-service` (fan-out + merge), фильтруя сети по
 * `hasNetworkAccess`. Сети без доступа молча исключаются.
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { McpRuntime } from '../context.js';
import { EtnError, MCP_TOOL_ANNOTATIONS, SUBGRAPH_PERMANENT_PREVIEW_CHARS, parseLinkTypeFilterValue } from '@etn/shared';
import type {
  EffectiveThoughtView,
  FlatPropertyOp,
  FocusDir,
  FocusNeighbor,
  McpViewMode,
  PropertyQueryCondition,
  SubgraphEdge,
} from '@etn/shared';
import {
  annotateNeighborDirections,
  getLinkPermanentCommentIds,
  getNeighborLinkGroups,
  getThoughtOrThrow,
  getThoughtsByIds,
  type NeighborOptions,
} from '../../domain/thought-service.js';
import type { NetworkDb } from '../../db/network-db.js';
import { ThoughtsFindDuplicates, ThoughtsGet, ThoughtsNeighbors, ThoughtsQuery, ThoughtsResolve, ThoughtsSearch, ThoughtsSubgraph, ThoughtsUsage } from '../../contracts.js';
import { getLinkFillingFlags } from '../../domain/link-service.js';
import { findThoughtUsageValues, getNetworkProperty, getPropertyValuesResolved, getRegistryPropertiesById, resolveConditionPropertyRef, toCompactCardProperties } from '../../domain/property-service.js';
import { shrinkSubgraphToBudget } from '../subgraph-budget.js';
import { mcpRequestToQuery } from '../../domain/query-service.js';
import { parseFilterAst } from '../../domain/filter-ast.js';
import {
  commentsPreviewBatchAsync,
  findDuplicatesAsync,
  neighborsWithTotalAsync,
  queryThoughtsAsync,
  resolveThoughtCardsAsync,
  resolveThoughtRefsAsync,
  searchAsync,
  subgraphAsync,
  traverseAsync,
} from '../../domain/heavy-read.js';
import { getThoughtMeta, toCompactThoughtMeta } from '../../domain/thought-meta.js';
import { getThoughtDealsMeta } from '../../domain/thought-task-meta.js';
import { recordReads } from '../../domain/read-metrics-service.js';
import { linkTypeCatalog, thoughtTypeCatalog, toCardThoughtType, withSanitizedIcon } from '../catalogs.js';
import {
  omitEmptyContainers,
  projectCardThought,
  projectLinkRow,
  projectThoughtRows,
  toPropertyDescriptions,
} from '../../domain/response-projection.js';
import { getThoughtType, resolveThoughtTypeIdByName } from '../../domain/thought-type-service.js';
import { getEffectiveViewsForThought } from '../../domain/thought-type-views-service.js';
import {
  hasNetworkAccess,
  mcpLayerClientId,
  openMemberNetwork,
  runTool,
  showInactiveFor,
  showTrashFor,
} from '../context.js';
import { mcpTokenContext } from './token-context.js';
import {
  fanOutFindDuplicates,
  fanOutQuery,
  fanOutSearch,
  type CrossNetworkAccess,
} from '../../domain/cross-network-search-service.js';

/** Собрать кросс-сетевой «доступ»: отфильтровать сети по правам, подтянуть
 *  `display_name` из `systemDb` для справочника. Используется только когда
 *  в MCP-вызове передан `network_ids` (задача eb1a3f43). */
function buildCrossNetworkAccess(
  rt: McpRuntime,
  requested: string[],
): CrossNetworkAccess & { accessibleIds: string[] } {
  const seen = new Set<string>();
  const accessibleIds: string[] = [];
  for (const id of requested) {
    if (seen.has(id)) continue;
    seen.add(id);
    if (hasNetworkAccess(rt, id)) accessibleIds.push(id);
  }
  const networks = accessibleIds
    .map((id) => {
      const row = rt.deps.systemDb.getNetworkById(id);
      return { id, display_name: row?.display_name ?? id };
    });
  return {
    networks,
    accessibleIds,
    dataDir: rt.deps.dataDir,
    userId: rt.deps.auth.userId,
    clientId: mcpLayerClientId(rt),
    logger: rt.deps.logger,
  };
}

/**
 * Приведение условия `properties[]` из MCP-контракта к канону домена
 * (`PropertyQueryCondition`). Схема принимает `value` любой читаемой формы
 * (строка/число/логическое/массив/объект/`null`): пара наличия
 * (`is_empty`/`not_empty`) значение ЛЮБОЙ формы игнорирует — паритет с REST,
 * а для операторов сравнения допустимую форму уже проверил refine контракта
 * (`QUERY_PROPERTY_VALUE`). Presence-пара приводится к `''` ниже.
 */
function toDomainPropertyCondition(cond: {
  property_id?: string;
  property?: string;
  direction?: 'out' | 'in' | 'both';
  operator: FlatPropertyOp;
  value?: unknown;
}): PropertyQueryCondition {
  return {
    ...cond,
    value:
      cond.operator === 'is_empty' || cond.operator === 'not_empty'
        ? ''
        : (cond.value as PropertyQueryCondition['value']),
  };
}

/**
 * Эхо резолва имени свойства в плоском условии (требование 39e75e8f,
 * 0.17.2): `input` — имя из запроса, `name` — имя использованной стороны,
 * `side` — сторона (`source`/`target`; `null` — не определена), `other_name` —
 * второе имя пары (`null` у скалярного и симметричного). Прежние поля `input`/
 * `id`/`name` сохранены.
 */
interface ResolvedPropertyEcho {
  input: string;
  id: string;
  name: string;
  side: 'source' | 'target' | null;
  other_name: string | null;
}

/**
 * Резолв имён свойств плоских условий `properties[]` в реестр сети
 * (требование 39e75e8f): прямое/обратное имя стороны свойства-связи и
 * симметричное имя разрешаются одним доменным резолвером
 * (`resolveConditionPropertyRef`), сторона доходит до движка в условии
 * (K4 — плоское условие компилируется в AST-лист с `direction`).
 *
 * Неразрешимое имя — `NOT_FOUND` (ошибки 090d0242/f4580fff, 0.12.1): условие
 * не выпадает из отбора молча. Адресация по `property_id` проверяется на
 * существование в реестре (ошибки 4f17cb73/f4580fff).
 *
 * `fanOut`: имя проверяется и эхо строится по первой сети, но в домен едет
 * ИМЯ — веер применяет критерии в каждой сети по её реестру (спека
 * `etn.thoughts.query`, «Кросс-сетевой режим»); сторону и симметричное имя
 * движок резолвит в реестре своей сети.
 */
function resolveFlatPropertyConditions(
  ndb: NetworkDb,
  conditions: ReadonlyArray<{
    property_id?: string;
    property?: string;
    direction?: 'out' | 'in';
    operator: FlatPropertyOp;
    value?: unknown;
  }>,
  options: { fanOut?: boolean } = {},
): {
  domainProperties: PropertyQueryCondition[];
  resolvedProperties: ResolvedPropertyEcho[] | undefined;
} {
  const out: PropertyQueryCondition[] = [];
  const resolved: ResolvedPropertyEcho[] = [];
  for (const cond of conditions) {
    if (cond.property !== undefined) {
      const ref = resolveConditionPropertyRef(ndb, cond.property, undefined, cond.direction);
      if (ref === null) {
        // Неразрешимое имя — `NOT_FOUND` (ошибки 090d0242/f4580fff, 0.12.1):
        // код выровнен по конвенции резолва имён реестровых сущностей.
        throw new EtnError('NOT_FOUND', `Property "${cond.property}" was not found in the network registry.`, {
          field: 'property',
          name: cond.property,
        });
      }
      out.push(
        toDomainPropertyCondition({
          // Веер: имя применяется в КАЖДОЙ сети по её реестру (спека
          // `etn.thoughts.query`, «Кросс-сетевой режим»), поэтому в домен едет
          // имя, а не id первой сети; сторону и обе стороны симметричного имени
          // движок резолвит в реестре своей сети. Одиночная сеть: id + сторона
          // из резолва (K4).
          property_id: options.fanOut === true ? cond.property : ref.propertyId,
          operator: cond.operator,
          value: cond.value,
          // Симметричное имя без `direction` читает обе стороны (union
          // целей); `property_id` адресует каноническую сторону.
          direction:
            options.fanOut === true
              ? cond.direction
              : ref.bothSides
                ? 'both'
                : (ref.direction ?? undefined),
        }),
      );
      resolved.push({
        input: cond.property,
        id: ref.propertyId,
        name: ref.name,
        side: ref.side,
        other_name: ref.otherName,
      });
      continue;
    }
    // Адресация по id: убеждаемся, что свойство есть в реестре сети
    // (ошибки 4f17cb73/f4580fff, 0.12.1) — иначе отбор молча расширяется.
    if (cond.property_id !== undefined && getNetworkProperty(ndb, cond.property_id) === null) {
      throw new EtnError('NOT_FOUND', `Property "${cond.property_id}" was not found in the network registry.`, {
        field: 'property_id',
        property_id: cond.property_id,
      });
    }
    out.push(
      toDomainPropertyCondition({
        property_id: cond.property_id,
        operator: cond.operator,
        value: cond.value,
        direction: cond.direction,
      }),
    );
  }
  return { domainProperties: out, resolvedProperties: resolved.length > 0 ? resolved : undefined };
}

/**
 * Запись соседа в выдаче MCP: доменный {@link FocusNeighbor} плюс аннотация
 * `comment_id`. Поле живёт только в MCP-слое — REST и доменный
 * `FocusNeighbor` не меняются (спека `etn.thoughts.neighbors`, 97c82a0e).
 */
export type McpNeighborRow = FocusNeighbor & { comment_id: string | null };

/**
 * Ребро подграфа в выдаче MCP: `SubgraphEdge` плюс `comment_id` — адрес
 * постоянного комментария ИМЕННО этого ребра (`null` — постоянного нет).
 * Как и у соседей, поле — только MCP-слой (требование efaa94f4).
 */
type McpSubgraphEdge = SubgraphEdge & { comment_id: string | null };

/**
 * Строка витрины значений `etn.thoughts.usage` (требование e12bc8ee):
 * адрес значения, состояние МЫСЛИ-ЦЕЛИ (`active`, `marked_for_deletion`) и
 * адреса показанного ребра и его постоянного комментария. Локальный MCP-тип
 * (прецедент {@link McpNeighborRow}): в shared-типы строка не выносится —
 * границы владения ревизии 15.12.2026. Домен отдаёт ту же форму, но своим
 * результатом; здесь она объявлена ещё раз как контракт MCP-выдачи, чтобы
 * правка ответа инструмента не протекала в домен незаметно.
 */
type McpUsageValueRow = {
  thought_id: string;
  title: string;
  type_id: string | null;
  active: boolean;
  marked_for_deletion: boolean;
  link_id: string;
  comment_id: string | null;
};

/**
 * Аннотация ребра MCP-выдачи: признаки наполнения связи плюс адрес
 * постоянного комментария. `has_comment` — любой комментарий ребра
 * (постоянный, хронологический или через `comment_targets`);
 * `comment_id` — id ТОЛЬКО постоянного комментария. Поля независимы:
 * `has_comment: true` при `comment_id: null` — норма.
 */
interface McpEdgeFilling {
  has_properties: boolean;
  has_comment: boolean;
  comment_id: string | null;
}

/**
 * Общий помощник аннотации рёбер MCP-выдачи (`etn.thoughts.neighbors` и
 * `etn.thoughts.subgraph`): на весь набор id — две агрегирующие выборки
 * ({@link getLinkFillingFlags} и {@link getLinkPermanentCommentIds}), а не
 * запрос на ребро. Возвращает запись для каждого переданного id; отсутствие
 * id в карте вызывающий трактует как пустое ребро.
 */
function annotateEdgeFillings(
  ndb: NetworkDb,
  linkIds: readonly string[],
): Map<string, McpEdgeFilling> {
  const flags = getLinkFillingFlags(ndb, linkIds);
  const permanentComments = getLinkPermanentCommentIds(ndb, linkIds);
  const result = new Map<string, McpEdgeFilling>();
  for (const linkId of new Set(linkIds)) {
    const flag = flags.get(linkId);
    result.set(linkId, {
      has_properties: flag?.has_properties ?? false,
      has_comment: flag?.has_comment ?? false,
      comment_id: permanentComments.get(linkId) ?? null,
    });
  }
  return result;
}

/**
 * `comment_id` строки соседей по норме `etn.thoughts.neighbors` (ошибка
 * 16aaa252): постоянный комментарий ребра-представителя; если у него
 * постоянного нет — постоянный комментарий ребра группы с наименьшим
 * `link_id` среди имеющих постоянный; иначе `null`. Хронологические записи в
 * `comment_id` не попадают (их видит только `has_comment`).
 *
 * `groupLinkIds` — рёбра группы по возрастанию `link_id`
 * ({@link getNeighborLinkGroups}); для строки без группы это представитель.
 */
function pickNeighborCommentId(
  representativeLinkId: string,
  groupLinkIds: readonly string[],
  fillings: ReadonlyMap<string, McpEdgeFilling>,
): string | null {
  const representative = fillings.get(representativeLinkId)?.comment_id;
  if (representative !== undefined && representative !== null) return representative;
  for (const linkId of groupLinkIds) {
    const commentId = fillings.get(linkId)?.comment_id;
    if (commentId !== undefined && commentId !== null) return commentId;
  }
  return null;
}

/**
 * Общая аннотация страницы `etn.thoughts.neighbors`: санитайз иконки, флаги
 * ребра (`has_properties`/`has_comment`/`comment_id`) и реальные
 * `has_incoming`/`has_outgoing` по рёбрам каждого соседа.
 *
 * Аудит 12.12.2026: обе ветки `neighbors` (одно направление и `dir: "both"`)
 * дублировали один и тот же блок, а `has_incoming`/`has_outgoing` оставались
 * константой `false` из `rowToNeighbor` — агент читал «продолжения нет» там,
 * где рёбра есть. Флаги направлений проставляет доменный
 * `annotateNeighborDirections` (внутри — `getLinkDirections`) — тот же
 * источник, что у `focus()`, REST-маршрута и ресурса соседей (рёбра
 * `active = 1`, с тем же `link_filter`).
 *
 * Ошибка 16aaa252: строка — представитель группы параллельных рёбер, поэтому
 * `has_comment`/`comment_id`/пометка корзины считаются по ВСЕЙ видимой группе
 * (тот же набор, что у страницы и `total`): комментарий любого ребра группы
 * виден, а корзина ставится, только когда помечены все рёбра. `has_properties`
 * остаётся признаком представителя — это техническое поле адресуемого ребра.
 * `dir` нужен, чтобы группа считалась тем же направлением и с теми же
 * фильтрами (`showInactive`/`showTrash`/`link_filter`), что и страница.
 * Экспортируется для MCP-ресурса `etn.thought.neighbors` — ресурс и
 * инструмент обязаны отдавать одну форму записи (требование efaa94f4).
 */
export function annotateNeighborRows(
  ndb: NetworkDb,
  thoughtId: string,
  dir: FocusDir,
  rows: readonly FocusNeighbor[],
  opts: NeighborOptions,
): McpNeighborRow[] {
  const sanitized = rows.map((row) => withSanitizedIcon(row));
  const groups = getNeighborLinkGroups(
    ndb,
    thoughtId,
    dir,
    opts,
    sanitized.map((row) => row.id),
  );
  // Один батч на все рёбра групп страницы: флаги наполнения, постоянные
  // комментарии и `comment_id` считаются агрегирующими запросами, не по
  // запросу на ребро (общий помощник с subgraph).
  const groupLinkIds = [...new Set([...groups.values()].flatMap((group) => group.link_ids))];
  const fillings = annotateEdgeFillings(ndb, groupLinkIds);
  const directed = annotateNeighborDirections(ndb, sanitized, opts.linkFilter);
  return directed.map((row) => {
    const group = groups.get(row.id);
    // Страховка: строка без группы ведёт себя как группа из одного ребра.
    const groupIds = group?.link_ids ?? [row.link_id];
    return {
      ...row,
      has_properties: fillings.get(row.link_id)?.has_properties ?? false,
      has_comment: groupIds.some((linkId) => fillings.get(linkId)?.has_comment === true),
      comment_id: pickNeighborCommentId(row.link_id, groupIds, fillings),
      link_marked_for_deletion: group?.all_marked_for_deletion ?? row.link_marked_for_deletion,
    };
  });
}

/**
 * Конверт страницы `etn.thoughts.neighbors` при `depth: 1`: мысль-фокус,
 * направление, записи соседей, честный `total`/`truncated` и справочники
 * только по реально использованным типам. Единая точка для обеих веток —
 * контракт `dir: "both"` и одного направления не расходятся (аудит
 * 12.12.2026).
 */
function neighborsDepthOneEnvelope(
  ndb: NetworkDb,
  thought: { id: string; title: string },
  dir: FocusDir,
  rows: readonly FocusNeighbor[],
  total: number,
) {
  return omitEmptyContainers({
    thought: { id: thought.id, title: thought.title },
    dir,
    depth: 1,
    neighbors: projectThoughtRows(rows),
    total,
    truncated: total > rows.length,
    link_types: linkTypeCatalog(ndb, rows.map((row) => row.link_type_id)),
    thought_types: thoughtTypeCatalog(ndb, rows.map((row) => row.type_id)),
  });
}

export function registerThoughtsReadTools(mcp: McpServer, rt: McpRuntime): void {
  mcp.registerTool(
    'etn.thoughts.search',
    {
      title: 'Full-text search',
      description:
        'Full-text search across thought names, comment texts, link texts and chronology. `scope` selects ' +
        'result groups (`names`/`texts`/`links`/`chronology`/`all`); `in_subtree_of`, `type_id` (or its ' +
        'name-form `type`, resolved case-insensitively via `etn.types.list`; `NOT_FOUND` if no such type, ' +
        '`VALIDATION_ERROR` with `details.candidates` on ambiguity), `author_id`/`editor_id` narrow it. ' +
        '`query` — the §6.10 mini-syntax: words ANDed, `*` — wildcard, `-word` — exclusion; ' +
        'in the `by_names` group a query word without `*` also matches a WORD of a stored `*`-synonym ' +
        'on word boundaries (`design*` finds "designing"), query words are independent. ' +
        'Also accepts `ast` — thought view settings (the `thoughts` profile: subtree, thought types, ' +
        '"show inactive", "basket"); validated by the profile, `VALIDATION_ERROR` outside the profile; ' +
        '`ast` XOR flat thought parameters. `focus_thought_id` — the map focus thought: ' +
        'the `$thought*` token context in `ast` (compatible with `ast`). ' +
        '`limit` (1–200, default 50) + `offset` walk the tail; `meta.total_in_group` gives unfiltered totals ' +
        'per group.',
      inputSchema: ThoughtsSearch.schema,
      annotations: MCP_TOOL_ANNOTATIONS['etn.thoughts.search'],
    },
    (args) =>
      runTool(async () => {
        // AST-условие мыслевых настроек (профиль `thoughts`, задача d5e8ddc1):
        // строгий разбор формы доменом; XOR с плоскими мыслевыми параметрами
        // проверен схемой ThoughtsSearch.
        const ast = args.ast === undefined ? undefined : parseFilterAst(args.ast);
        // Задача eb1a3f43, требование c98d5d19: веерный режим.
        if (args.network_ids !== undefined) {
          const access = buildCrossNetworkAccess(rt, args.network_ids);
          if (access.networks.length === 0) {
            // Ни одна сеть не доступна — пустой ответ со справочником.
            return {
              by_names: [],
              by_texts: [],
              by_links: [],
              by_chrono: [],
              meta: { total_in_group: { names: 0, texts: 0, links: 0, chronology: 0 } },
              networks: [],
            };
          }
          // Резолв имени типа — только если задано. В веерном режиме одна и та
          // же строка `type` может означать разные id в разных сетях; используем
          // первую сеть как «контекст» для резолва и фильтруем остальные по тому
          // же имени на уровне `expandTypeIdsToSubtree` (внутри `search`).
          let resolvedType: { input: string; id: string; name: string } | undefined;
          if (args.type !== undefined) {
            const firstNdb = openMemberNetwork(rt, access.networks[0]!.id);
            const id = resolveThoughtTypeIdByName(firstNdb, args.type);
            const name = getThoughtType(firstNdb, id)?.name;
            resolvedType = { input: args.type, id, name: name ?? args.type };
          }
          const result = fanOutSearch(access, {
            networkIds: access.accessibleIds,
            q: args.query,
            ast,
            scope: args.scope,
            in: args.in_subtree_of === undefined ? undefined : 'subtree',
            from_thought_id: args.in_subtree_of,
            type_id: resolvedType !== undefined ? [resolvedType.id] : (args.type_id !== undefined && args.type_id !== null ? [args.type_id] : undefined),
            type: args.type,
            author_id: args.author_id,
            editor_id: args.editor_id,
            // Мысль-фокус карты — контекст токенов `$thought*` в `ast` (задача
            // 2220340b): один id по всем сетям веера, домен ищет мысль в
            // реестре КАЖДОЙ сети — паритет с REST `fanOutSearch`.
            focus_thought_id: args.focus_thought_id,
            show_inactive: args.show_inactive,
            limit: args.limit ?? 50,
            offset: args.offset ?? 0,
            showInactiveDefault: false,
            // Токены AST в веере разрешаются по реестру КАЖДОЙ сети (свой
            // первый день недели) — фабрика берёт networkId (задача 56a143ff).
            tokenContextFor: (nid) => mcpTokenContext(rt, nid),
          });
          // O10: count reads for the «head» network — the per-network reads
          // counter is per-network, so we count hits from each network in its
          // own session.
          for (const net of access.networks) {
            const ndb = openMemberNetwork(rt, net.id);
            const thoughtIds = [
              ...result.response.by_names.filter((h) => h.network_id === net.id).map((h) => h.thought_id),
              ...result.response.by_texts.filter((h) => h.network_id === net.id).map((h) => h.thought_id),
              ...result.response.by_chrono
                .filter((h) => h.network_id === net.id && h.owner === 'thought')
                .map((h) => h.owner_id),
            ];
            if (thoughtIds.length > 0) recordReads(ndb, thoughtIds, { now: new Date().toISOString() });
          }
          return {
            ...result.response,
            by_names: projectThoughtRows(result.response.by_names.map((h) => withSanitizedIcon(h))),
            by_texts: projectThoughtRows(result.response.by_texts.map((h) => withSanitizedIcon(h))),
            networks: result.networks,
            ...(resolvedType !== undefined ? { resolved_type: resolvedType } : {}),
          };
        }
        const ndb = openMemberNetwork(rt, args.network_id as string);
        // Резолв имени типа в id (задача d5ab1630). Сбор эха для ответа —
        // `resolved_type` приходит, только если агент передал `type`.
        let resolvedType: { input: string; id: string; name: string } | undefined;
        let typeIdForDomain: string[] | undefined;
        if (args.type !== undefined) {
          const id = resolveThoughtTypeIdByName(ndb, args.type);
          const name = getThoughtType(ndb, id)?.name;
          resolvedType = { input: args.type, id, name: name ?? args.type };
          typeIdForDomain = [id];
        } else if (args.type_id !== undefined && args.type_id !== null) {
          typeIdForDomain = [args.type_id];
        }
        const result = await searchAsync(
          ndb,
          {
            q: args.query,
            ast,
            scope: args.scope,
            in: args.in_subtree_of === undefined ? undefined : 'subtree',
            from_thought_id: args.in_subtree_of,
            type_id: typeIdForDomain,
            author_id: args.author_id,
            editor_id: args.editor_id,
            // Мысль-фокус карты — контекст токенов `$thought*` в `ast` (задача
            // 2220340b, паритет с REST `routes/search.ts`).
            focus_thought_id: args.focus_thought_id,
            // Требование 4f31a33c (задача 112c311e): `show_inactive` — плоский
            // флаг поиска, умолчание `false`. Раньше он терялся в
            // односетевом пути (веер его передавал), и `show_inactive: true`
            // молча не показывал неактуальные мысли — расхождение с описанием.
            show_inactive: args.show_inactive,
            limit: args.limit,
            offset: args.offset,
          },
          false,
          // Контекст календарных токенов AST (задача 56a143ff): часы сервера,
          // `userId` ключа, «первый день недели» сети, профиль «мысли».
          mcpTokenContext(rt, args.network_id as string),
        );
        // O10: count the thoughts referenced by name/text/chrono hits. Link hits
        // (`by_links`) carry only `link_id`, so they don't move a thought counter.
        const thoughtIds = [
          ...result.by_names.map((h) => h.thought_id),
          ...result.by_texts.map((h) => h.thought_id),
          ...result.by_chrono
            .filter((h) => h.owner === 'thought')
            .map((h) => h.owner_id),
        ];
        recordReads(ndb, thoughtIds, { now: new Date().toISOString() });
        // Bug fix (§5.1e): `search` is shared with the REST `/search` route
        // (which needs the real icon to render results), so project only at
        // this MCP-facing call site. Every MCP list record goes through the
        // single `projection.ts` — compact drops visual/service fields and
        // omits empty containers; the icon itself stays and `data:` URLs are
        // sanitized inside the projection.
        return {
          ...result,
          by_names: projectThoughtRows(result.by_names.map((h) => withSanitizedIcon(h))),
          by_texts: projectThoughtRows(result.by_texts.map((h) => withSanitizedIcon(h))),
          ...(resolvedType !== undefined ? { resolved_type: resolvedType } : {}),
        };
      }),
  );
  mcp.registerTool(
    'etn.thoughts.query',
    {
      title: 'Structural thought query',
      // 0.14.1 (ошибка 6ff9749f): «пустая страница и unresolved» — семантика
      // СОХРАНЁННЫХ отборов (`etn.views.run`), не этого инструмента. Для плоских
      // полей неизвестное имя типа/свойства — `NOT_FOUND`; значения `ast`-листьев
      // — только id: имена не резолвятся и молча не совпадают (решение
      // оркестратора: документировать поведение как есть, резолв не добавлять).
      // 0.14.1 (задача 54573522): неразрешимый `ast`-токен (проба: `$thought.id`)
      // ДАЁТ пустую страницу + `unresolved` — клауза добавлена с привязкой к
      // ast-токенам, чтобы не смешать с плоскими именами (`NOT_FOUND`).
      // 0.14.1 (ошибка 40c76144): плоская форма `properties[]` принимает канон
      // `FLAT_PROPERTY_OPS` (14 операторов) — в `in`/`not_in`/`is_empty`/
      // `not_empty` паритет с REST; пара наличия обходится без `value`.
      // Прирост прозы уложен сжатием тех же описаний (бюджет `tools/list`).
      description:
        'Structural query, AND: ' +
        '`in_subtree_of`(+`max_depth`; ALL active links by default, structural-only via ' +
        '`link_filter { include_structural: true }`), `type_id[]` (or `type[]`), `active`/`trashed`, ' +
        '`keywords` (mini-syntax; a word without `*` matches a `*`-synonym: `design*` → "designing"), ' +
        '`properties[]` (canon ' +
        'eq/ne/contains/gt/gte/lt/lte/in/not_in/is_empty/not_empty/any_of/all_of/none_of; ' +
        '`is_empty`/`not_empty` — without `value`; a link property takes `direction: out|in`; ' +
        'else name pair: forward — source, reverse — target; symmetric name reads both sides), ' +
        '`created_*`/`updated_*`, ' +
        '`author_id`/`editor_id`, `link_filter` (with `ast`: pre-narrowing over the tree). ' +
        'Or `ast` — a condition tree ' +
        '(grammar — `etn.guide { topic: "thoughts.query" }`), XOR flat. ' +
        'Response: `thought_types`, echo `resolved_types`/`resolved_properties` for names ' +
        '(`resolved_properties[]` = `{input, id, name, side, other_name}`); ' +
        'an unknown name in flat fields — `NOT_FOUND`; `ast` leaf values — ids only (names ' +
        'are not resolved and silently do not match); an unresolvable `ast` token → an empty page and ' +
        '`unresolved`; a deleted entity — `VALIDATION_ERROR` ' +
        '(`details.diagnostics`).',
      inputSchema: ThoughtsQuery.schema,
      annotations: MCP_TOOL_ANNOTATIONS['etn.thoughts.query'],
    },
    (args) =>
      runTool(async () => {
        // AST-тело (задача cb78315b): строгий разбор формы доменом — неизвестные
        // поля любого уровня, версия формы и согласованность оператора листа с
        // под-выборкой → `VALIDATION_ERROR` (не молчаливый игнор).
        const ast = args.ast === undefined ? undefined : parseFilterAst(args.ast);
        // 0.14.1 (ошибка 35c8f16e): строгая валидация `link_filter` тем же
        // парсером, что REST (`parseLinkTypeFilterValue`): присутствующий, но
        // пустой фильтр — `VALIDATION_ERROR`, а не «без фильтра». До правки
        // `linkFilterToAst` превращал пустой набор в `undefined` и обход молча
        // расширялся до всех рёбер.
        const linkFilter = parseLinkTypeFilterValue(args.link_filter);
        // Задача eb1a3f43, требование c98d5d19: веерный режим.
        if (args.network_ids !== undefined) {
          const access = buildCrossNetworkAccess(rt, args.network_ids);
          if (access.networks.length === 0) {
            return {
              total: 0,
              hits: [],
              truncated: false,
              reason: null,
              networks: [],
            };
          }
          // Резолв имён типов — берём первую сеть как контекст, как и в search.
          let resolvedTypes: Array<{ input: string; id: string; name: string }> | undefined;
          let resolvedTypeIds: string[] | undefined;
          if (args.type !== undefined) {
            const firstNdb = openMemberNetwork(rt, access.networks[0]!.id);
            resolvedTypes = [];
            resolvedTypeIds = [];
            for (const name of args.type) {
              const id = resolveThoughtTypeIdByName(firstNdb, name);
              const rowName = getThoughtType(firstNdb, id)?.name;
              resolvedTypes.push({ input: name, id, name: rowName ?? name });
              resolvedTypeIds.push(id);
            }
          }
          // Резолв имён свойств в первой сети (при наличии имён). Другие сети
          // сети будут фильтроваться по тому же `property_id` — если свойства
          // нет, фильтр вернёт пусто, что корректно. Сторона имени доходит до
          // движка в условии (K4, требование 39e75e8f).
          let resolvedProperties: ResolvedPropertyEcho[] | undefined;
          let domainProperties: PropertyQueryCondition[] | undefined;
          if (args.properties !== undefined) {
            const firstNdb = openMemberNetwork(rt, access.networks[0]!.id);
            const resolved = resolveFlatPropertyConditions(firstNdb, args.properties, { fanOut: true });
            domainProperties = resolved.domainProperties;
            resolvedProperties = resolved.resolvedProperties;
          }
          const result = await fanOutQuery(access, {
            networkIds: access.accessibleIds,
            // Используем `mcpRequestToQuery` — единый канонический конвертер,
            // тот же, что и в обычном (односетевом) пути ниже.
            query: mcpRequestToQuery(
              {
                ...args,
                // Разобранное AST-тело (сырое `...args.ast` перекрыто
                // типизированным) — веер тоже принимает `ast`, паритет с REST.
                ast,
                // Валидированный фильтр (ошибка 35c8f16e) — сырое поле `...args`
                // перекрыто нормализованным.
                link_filter: linkFilter,
                type_id: args.type_id ?? resolvedTypeIds,
                type: undefined,
                properties: domainProperties,
              },
              { maxNodes: rt.limits.maxNodesPerSubgraph },
            ),
            limit: args.limit ?? 50,
            offset: args.offset ?? 0,
            // Токены AST разрешаются в контексте КАЖДОЙ сети (первый день
            // недели у сети свой) — паритет с REST (`tokenContextFor`).
            tokenContextFor: (nid) => mcpTokenContext(rt, nid),
            // Настройка корзины — per-user и per-network: фабрика по сети.
            showTrashFor: (nid) => showTrashFor(rt, nid),
          });
          // O10: count reads per network.
          for (const net of access.networks) {
            const ndb = openMemberNetwork(rt, net.id);
            const ids = result.response.hits.filter((h) => h.network_id === net.id).map((h) => h.id);
            if (ids.length > 0) recordReads(ndb, ids, { now: new Date().toISOString() });
          }
          return {
            total: result.response.total,
            hits: result.response.hits,
            truncated: result.response.truncated,
            reason: result.response.reason,
            networks: result.networks,
            ...(resolvedTypes !== undefined ? { resolved_types: resolvedTypes } : {}),
            ...(resolvedProperties !== undefined ? { resolved_properties: resolvedProperties } : {}),
            // Неразрешимые токены AST по сетям (требование b7fdab20) — та же
            // семантика, что у одиночного `unresolved`, плюс `network_id`.
            ...(result.response.unresolved !== undefined && result.response.unresolved.length > 0
              ? { unresolved: result.response.unresolved }
              : {}),
          };
        }
        const ndb = openMemberNetwork(rt, args.network_id as string);
        // Резолв имён типов в id (задача d5ab1630). Сбор эха для ответа —
        // `resolved_types` приходит, только если агент передал `type`.
        let resolvedTypes: Array<{ input: string; id: string; name: string }> | undefined;
        if (args.type !== undefined) {
          resolvedTypes = [];
          for (const name of args.type) {
            const id = resolveThoughtTypeIdByName(ndb, name);
            const rowName = getThoughtType(ndb, id)?.name;
            resolvedTypes.push({ input: name, id, name: rowName ?? name });
          }
        }
        // Резолв имён свойств в id. Сбор эха `resolved_properties` —
        // аналогично, только при наличии условий с `property`.
        // Задача df992826 / требование 39e75e8f: имя разрешается по паре имён
        // (прямое/обратное) и по симметричному имени; сторона доходит до
        // движка в условии (K4), эхо несёт `{ input, id, name, side,
        // other_name }`.
        let resolvedProperties: ResolvedPropertyEcho[] | undefined;
        let domainProperties: PropertyQueryCondition[] | undefined;
        if (args.properties !== undefined) {
          const resolved = resolveFlatPropertyConditions(ndb, args.properties);
          domainProperties = resolved.domainProperties;
          resolvedProperties = resolved.resolvedProperties;
        }
        // Единый движок выборки (задача c5265deb): MCP-запрос переводится в
        // канонический адаптером (имена типов/свойств уже отрезолвнуты фасадом
        // выше) и исполняется той же доменной функцией, что REST-фильтр.
        const result = await queryThoughtsAsync(
          ndb,
          rt.deps.auth.userId,
          mcpRequestToQuery(
            {
              ...args,
              // Разобранное AST-тело (сырое `...args.ast` перекрыто типизированным).
              ast,
              // Валидированный фильтр (ошибка 35c8f16e).
              link_filter: linkFilter,
              // Передаём уже резолвнутые id (MCP-фасад гарантирует, что
              // XOR-схема соблюдена и обе формы не приходят одновременно).
              type_id:
                args.type_id ??
                (resolvedTypes !== undefined ? resolvedTypes.map((r) => r.id) : undefined),
              type: undefined,
              properties: domainProperties,
            },
            { maxNodes: rt.limits.maxNodesPerSubgraph },
          ),
          {
            maxLimit: 200,
            emptyFilterMode: 'all',
            // Обязательный пункт задачи cb78315b: контекст разрешения токенов AST.
            tokenContext: mcpTokenContext(rt, args.network_id as string),
            // Профиль точки применения (требование 0095daad, ADR 0c02ab4f).
            profile: 'thoughts',
            // Лист «Есть задачи» считает задачи по настройке корзины
            // запросившего (0.16.1, пачка 11, задача 173e8368).
            showTrash: showTrashFor(rt, args.network_id as string),
          },
        );
        // O10: count every hit in the structured query.
        recordReads(ndb, result.items.map((h) => h.id), { now: new Date().toISOString() });
        const hits = result.items.map((t) => ({
          id: t.id,
          title: t.title,
          type_id: t.type_id,
          active: t.active,
          depth: result.depths === null ? null : (result.depths.get(t.id) ?? null),
        }));
        return {
          total: result.total,
          hits,
          has_more: result.has_more,
          next_cursor: result.next_cursor,
          truncated: result.truncated,
          reason: result.reason,
          thought_types: thoughtTypeCatalog(ndb, result.items.map((h) => h.type_id)),
          ...(resolvedTypes !== undefined ? { resolved_types: resolvedTypes } : {}),
          ...(resolvedProperties !== undefined ? { resolved_properties: resolvedProperties } : {}),
          // Неразрешимый токен AST — пустая страница с пояснением
          // (требование b7fdab20): условие не теряется молча.
          ...(result.unresolved !== undefined && result.unresolved.length > 0
            ? { unresolved: result.unresolved.map((u) => ({ token: u.token, reason: u.reason })) }
            : {}),
        };
      }),
  );
  mcp.registerTool(
    'etn.thoughts.get',
    {
      title: 'Thought (full)',
      description:
        'One thought: thought fields, embedded type (`name` + AI description) and property values ' +
        '(out-of-type first, then type ones in the type\'s order; `outside_type: true` — property ' +
        'not on the owner type chain). `properties` — one row per link-property name with a ' +
        'live-edge `count` (symmetric — unique targets, `symmetric: true`); network structural ' +
        'parent/child rows are counters only (names visible on the card; the key sets a parent — ' +
        'see `etn.thoughts.write`). ' +
        '`meta.incoming_count`/`outgoing_count` — live edges per direction; ' +
        '`meta.deletion_blocks`; `meta.permanent` — full permanent comment (in full — ' +
        '`etn.comments.get`); `meta.views` — type then out-of-type views (`scope`, `defined_on`), ' +
        'run via `etn.views.run`. `view: "compact"` (default) — no visual/service fields; row ' +
        '`description` — first sentence of the registry description. `view: "full"` — legacy ' +
        'shape: service fields, `meta.link_stats`, `parents_count`/`children_count`, row ' +
        'descriptions. `include_task_meta: true` adds `meta.open_tasks`/`meta.reminders` (full ' +
        'lists — `etn.ops` `tasks.list`/`reminders.list`); OFF by default.',
      inputSchema: ThoughtsGet.schema,
      annotations: MCP_TOOL_ANNOTATIONS['etn.thoughts.get'],
    },
    (args) =>
      runTool(async () => {
        const ndb = openMemberNetwork(rt, args.network_id);
        const rawThought = getThoughtOrThrow(ndb, args.thought_id);
        const rawType = rawThought.type_id === null ? null : getThoughtType(ndb, rawThought.type_id);
        // Задача 7849008a, требование 6d4ad9ac: значения `cross_network_ref`
        // фильтруются по правам доступа к целевой сети. Список сетей
        // пользователя запрашивается в системной БД.
        const accessibleNetworkIds = new Set(
          rt.deps.systemDb.listNetworksForUser(rt.deps.auth.userId).map((n) => n.id),
        );
        const properties = getPropertyValuesResolved(
          ndb,
          'thought',
          args.thought_id,
          accessibleNetworkIds,
        );
        // O10: count this single read for `etn.metrics.reads` analytics.
        recordReads(ndb, [rawThought.id], { now: new Date().toISOString() });
        // Задача 3ea09a54: для `etn.thoughts.get` `meta.permanent` отдаётся
        // полным текстом (без `chars_*`/`truncated`). Все остальные выборки
        // сущностей (subgraph, structure, списки) продолжают получать
        // preview-форму — требование «выборка сущностей → превью».
        // `meta.views` (задача c1fa71d4, операция cb8d8e43) собирается
        // внутри `getThoughtMeta` (домен, требование eaca1253): эффективный
        // набор отборов для мысли по цепочке типов. Агент видит, какие
        // отборы доступны, и дёргает их по имени через `etn.views.run`.
        const meta = getThoughtMeta(ndb, args.thought_id, { fullPermanent: true });
        // 0.16.1 (задача f34066e1, операция 22f1ea95): «Открытые дела» и
        // напоминания запросившего — только по флагу. По умолчанию карточка их
        // не несёт (бюджет ответа держит сторож guard-mcp-list-projection).
        const deals =
          args.include_task_meta === true
            ? getThoughtDealsMeta(ndb, args.thought_id, {
                userId: rt.deps.auth.userId,
                showInactive: showInactiveFor(rt, args.network_id),
                showTrash: showTrashFor(rt, args.network_id),
              })
            : null;
        const view: McpViewMode = args.view ?? 'compact';
        // Bug fix (docs/05-mcp-server.md §5.1e): a `data:` icon URL is dropped
        // in every view — see `sanitizeIcon`/`withSanitizedIcon` in
        // ./catalogs.ts for the rationale. Applied before the projection
        // branch so both `full` and `compact` get the same treatment.
        const thought = withSanitizedIcon(rawThought);
        // 0.8.3 (требование «Каталоги типов в ответах read-инструментов»):
        // вложенный тип карточки — `name` + `description`, без визуальных
        // полей. Полное определение — в `etn.types.list`.
        const type = toCardThoughtType(rawType);
        const cardMeta = deals === null ? meta : { ...meta, ...deals };
        if (view === 'full') {
          // 0.17.2 (задача 68e7d0ed): `full` — прежняя форма карточки (K5):
          // сервисные поля, `meta.link_stats` и `parents_count`/`children_count`,
          // описания свойств в строках.
          return { ...thought, type, properties, meta: cardMeta };
        }
        // 0.17.2: компактная карточка. `properties` — одна строка на имя
        // свойства-связи со счётчиком (структурные «Родители»/«Потомки» —
        // счётчиками, 0.17.1/3e4acdc4), `description` — первое предложение
        // описания реестра; `meta` — без `link_stats`, счётчики направлений —
        // `incoming_count`/`outgoing_count`; наборы ключей общие с карточками
        // `resolve` (`response-projection.ts`, `thought-meta.ts`).
        return {
          ...projectCardThought(thought),
          type,
          properties: toCompactCardProperties(ndb, args.thought_id, properties, {
            rowDescriptions: true,
          }),
          meta: toCompactThoughtMeta(cardMeta),
        };
      }),
  );

  // etn.thoughts.resolve — пакетное чтение по списку id (задача 6d45ab37,
  // спека 85b94925, P1-паритет MCP↔REST `POST /thoughts/resolve`).
  // Возвращает карточки в порядке первого появления id в запросе плюс
  // `missing[]` для отсутствующих. Лимит по размеру пачки —
  // `THOUGHT_RESOLVE_MAX_IDS` (100), как в REST `POST /thoughts/resolve`.
  mcp.registerTool(
    'etn.thoughts.resolve',
    {
      title: 'Batch thought read',
      description:
        'Batch read by ids: `items[]` (first-appearance order, duplicates collapsed) + `missing[]` ' +
        '(an unresolvable or ambiguous id goes there instead of failing the batch). The card: ' +
        'thought (compact by default — no visual/service fields), embedded type, `properties` (one ' +
        'row per link-property name with a live-edge `count`; structural parent/child — counters ' +
        'only), `meta.incoming_count`/`outgoing_count`, full-text `comment_preview`, `meta.views` ' +
        '(`scope`, `defined_on`). `property_descriptions` — property descriptions once per ' +
        'response, keyed by property id (both views). No `meta.link_stats`; `view: "full"` ' +
        'restores the legacy shape (service fields, `link_stats`, row descriptions). The permanent ' +
        'comment — once, in `comment_preview`; `meta.permanent` is intentionally `null` (the full ' +
        'form — `etn.thoughts.get`). Limit — 100 ids. `include_task_meta: true` adds ' +
        '`meta.open_tasks`/`meta.reminders` to every card (as in `etn.thoughts.get`); OFF by default.',
      inputSchema: ThoughtsResolve.schema,
      annotations: MCP_TOOL_ANNOTATIONS['etn.thoughts.resolve'],
    },
    (args) =>
      runTool(async () => {
        const ndb = openMemberNetwork(rt, args.network_id);
        const view: McpViewMode = args.view ?? 'compact';
        const result = await resolveThoughtCardsAsync(ndb, args.thought_ids);
        // O10: count reads for `etn.metrics.reads` analytics.
        recordReads(
          ndb,
          result.items.map((c) => c.id),
          { now: new Date().toISOString() },
        );
        // Bug fix (§5.1e): `getThoughtsByIdsResolved` returns the raw `data:`
        // icon URL — sanitize in both views so the agent never sees an inline
        // image payload. The compact projection below also reads `card.icon`,
        // so sanitising the source once is enough.
        // 0.8.3: вложенный тип карточки — `name` + `description` без
        // визуальных полей (требование «Каталоги типов в ответах
        // read-инструментов»), поэтому иконку типа больше не санитайзим.
        // Структурные «Родители»/«Потомки» остаются в `properties` счётчиками
        // (0.17.1, задача 2d48584f, ошибка 3e4acdc4): значения не перечисляются,
        // числа дублируются в `meta`.
        const sanitizedItems = result.items.map((card) => ({
          ...withSanitizedIcon(card),
          type: toCardThoughtType(card.type),
        }));
        // `meta.views` (задача c1fa71d4) — собирается внутри `getThoughtMeta`,
        // которую зовёт `getThoughtsByIdsResolved` (домен, требование eaca1253).
        // Дополнительной обвязки здесь не требуется — `card.meta.views` уже
        // заполнен.
        // 0.17.2 (задача 68e7d0ed, требование 75a47975): описания свойств —
        // один раз на ответ словарём `property_descriptions` (обе проекции).
        // Источник — реестр, а не строки: реестр читается одним запросом на
        // пачку карточек.
        const propertyRegistry = getRegistryPropertiesById(
          ndb,
          sanitizedItems.flatMap((card) => card.properties.map((row) => row.property_id)),
        );
        const propertyDescriptions = toPropertyDescriptions(propertyRegistry.values());
        // Компакт-проекция карточки — та же, что у `etn.thoughts.get` (общие
        // наборы ключей в `response-projection.ts`/`thought-meta.ts`): одна
        // строка на имя свойства-связи, `meta` без `link_stats` и со
        // счётчиками направлений `incoming_count`/`outgoing_count`; `full` —
        // прежняя форма (K5): сервисные поля, `link_stats`, описания в строках.
        const items =
          view === 'full'
            ? sanitizedItems
            : sanitizedItems.map((card) => ({
                ...projectCardThought(card),
                properties: toCompactCardProperties(ndb, card.id, card.properties, {
                  rowDescriptions: false,
                  registry: propertyRegistry,
                }),
                meta: toCompactThoughtMeta(card.meta),
              }));
        // 0.16.1 (задача f34066e1, операция 22f1ea95): блоки «Открытые дела» и
        // напоминания — на каждую карточку и только по флагу; по умолчанию
        // пакет не раздувается задачами (бюджет держит guard-mcp-list-projection).
        const withDeals =
          args.include_task_meta === true
            ? items.map((card) => ({
                ...card,
                meta: {
                  ...card.meta,
                  ...getThoughtDealsMeta(ndb, card.id, {
                    userId: rt.deps.auth.userId,
                    showInactive: showInactiveFor(rt, args.network_id),
                    showTrash: showTrashFor(rt, args.network_id),
                  }),
                },
              }))
            : items;
        // Reference table: только типы, реально использованные в items.
        const thoughtTypes = thoughtTypeCatalog(
          ndb,
          sanitizedItems.map((c) => c.type_id),
        );
        return {
          items: withDeals,
          missing: result.missing,
          thought_types: thoughtTypes,
          // 0.17.2 (задача 68e7d0ed): описания свойств — один раз на ответ.
          property_descriptions: propertyDescriptions,
        };
      }),
  );
  mcp.registerTool(
    'etn.thoughts.neighbors',
    {
      title: 'Thought neighbors',
      description:
        'Neighbours by direction (`parents`/`children`/`siblings`/`both`); ' +
        '`dir` is a read-direction selector, not a linking choice: `parents` — INCOMING edges (the ' +
        'thought is the target, neighbours are sources), `children` — OUTGOING (the thought is the ' +
        'source, neighbours are targets), by DATA direction, never by property name or side. ' +
        '`depth > 1` does a bounded BFS walk (`siblings` — the common-source relation, one hop per ' +
        'step); the seed is the first walk node (direct access, like `etn.thoughts.get`). ' +
        '`dir: "both"` — both directions, entries carry `direction: "in"|"out"`. Edges ' +
        'carry `has_properties`/`has_comment`/`comment_id` (one aggregate per parallel-edge group): ' +
        '`has_comment` covers ANY comment of any group edge (permanent, chronological or via ' +
        '`comment_targets`); `comment_id` is a PERMANENT comment only — of the representative edge, ' +
        'else of the group edge with the smallest `link_id` having one, else `null` (it may disagree ' +
        'with `has_comment`). `has_incoming`/`has_outgoing` — whether the neighbour has any ' +
        'active incoming/outgoing link; `link_marked_for_deletion` — the group is in the basket only ' +
        'when ALL its parallel edges are marked; a marked edge stays visible but marked. INACTIVE ' +
        'neighbors (a thought or an edge with `active: false`) are hidden by default and not counted ' +
        'in `total`; `show_inactive: true` shows them — both at `depth: 1` ' +
        'and in the BFS walk. At `depth: 1` the page is 50 — `total`/`truncated` show the remainder; ' +
        'beyond that — `etn.thoughts.query { in_subtree_of, max_depth: 1 }`. `link_filter` — ' +
        '{ type_ids?, include_structural? } limits counted links. ' +
        'Reference tables `link_types`/`thought_types`.',
      inputSchema: ThoughtsNeighbors.schema,
      annotations: MCP_TOOL_ANNOTATIONS['etn.thoughts.neighbors'],
    },
    (args) =>
      runTool(async () => {
        const ndb = openMemberNetwork(rt, args.network_id);
        const depth = args.depth ?? 1;
        const view: McpViewMode = args.view ?? 'compact';
        // 0.14.1 (ошибка 35c8f16e): та же строгая валидация, что в REST —
        // присутствующий пустой `link_filter` не означает «без фильтра».
        const linkFilter = parseLinkTypeFilterValue(args.link_filter);
        if (depth === 1) {
          const thought = getThoughtOrThrow(ndb, args.thought_id);
          const neighborOpts = {
            userId: rt.deps.auth.userId,
            linkFilter,
            showInactive: args.show_inactive,
          };
          // `dir: "both"` (0.7.2) — both directions in one call. The domain
          // `getNeighbors` is built for parents/children/siblings (REST trio)
          // and would map `both` to siblings; we call it twice and glue the
          // results here. Each entry carries its own `direction: "in"|"out"`.
          if (args.dir === 'both') {
            const parentsPage = await neighborsWithTotalAsync(
              ndb,
              args.thought_id,
              'parents',
              neighborOpts,
            );
            const childrenPage = await neighborsWithTotalAsync(
              ndb,
              args.thought_id,
              'children',
              neighborOpts,
            );
            // Concatenate in arrival order (parents first, then children) — a
            // single thought can appear in both lists when it has both an
            // incoming and an outgoing edge to the focus, in which case BOTH
            // entries surface (separate `link_id`s). Аннотация группы рёбер
            // считается ПО НАПРАВЛЕНИЮ (ошибка 16aaa252): группа строки — рёбра
            // того же направления, а не смесь входящих и исходящих.
            const parents = annotateNeighborRows(
              ndb,
              args.thought_id,
              'parents',
              parentsPage.neighbors,
              neighborOpts,
            ).map((n) => ({ ...n, direction: 'in' as const }));
            const children = annotateNeighborRows(
              ndb,
              args.thought_id,
              'children',
              childrenPage.neighbors,
              neighborOpts,
            ).map((n) => ({ ...n, direction: 'out' as const }));
            // Bug fix (0.6.3): honest counts come from the pooled neighbours
            // op — `total` считается тем же WHERE без LIMIT/OFFSET.
            const total = parentsPage.total + childrenPage.total;
            const annotated = [...parents, ...children];
            return neighborsDepthOneEnvelope(ndb, thought, args.dir, annotated, total);
          }
          const page = await neighborsWithTotalAsync(
            ndb,
            args.thought_id,
            args.dir,
            neighborOpts,
          );
          // Bug fix (0.6.3, thought f2c7c7d3): `total`/`truncated` give the
          // same honesty `etn.thoughts.query` already has; use
          // `etn.thoughts.query { in_subtree_of, max_depth: 1 }` to page
          // through the rest when `truncated` is true. `total` приходит из
          // той же pooled-задачи, что и страница (ошибка 49e05ea0).
          const annotated = annotateNeighborRows(
            ndb,
            args.thought_id,
            args.dir,
            page.neighbors,
            neighborOpts,
          );
          return neighborsDepthOneEnvelope(ndb, thought, args.dir, annotated, page.total);
        }
        // `depth > 1` — BFS по выбранному направлению. Seed проверяется ДО
        // обхода (аудит 12.12.2026): раньше неизвестный id молча давал 200 с
        // фантомным id, тогда как `depth: 1` отвечал `NOT_FOUND`; короткий
        // префикс, кроме того, не доходил до рёбер и давал пустой обход.
        // `dir: "siblings"` — настоящий обход сиблингов через общего родителя
        // (graph-traversal.ts), а не молчаливая подмена на `both`.
        const thought = getThoughtOrThrow(ndb, args.thought_id);
        const walk = await traverseAsync(ndb, [thought.id], args.dir, {
          maxDepth: depth,
          maxNodes: rt.limits.maxNodesPerSubgraph,
          linkFilter,
          showInactive: args.show_inactive,
          // Описание обещает скрытие неактивных мыслей-соседей и в BFS;
          // seed остаётся в выдаче как прямо адресованная мысль.
          hideInactiveThoughts: args.show_inactive !== true,
        });
        // Bug fix (§5.1e): sanitize before the O12 branch so both `view`s drop
        // any inline `data:` icon URL, not just the compact projection.
        // Ошибка 251a5c8b: некапнутый лёгкий resolve через пул — `ids` обхода
        // доходит до `max_nodes_per_subgraph` (500), и кап 100 молча терял узлы.
        const thoughts = (await resolveThoughtRefsAsync(ndb, walk.ids, { uncapped: true })).map((t) =>
          withSanitizedIcon(t),
        );
        // Depth>1 returns ThoughtRef rows (the lightweight identity slice);
        // project each entry through the single list serializer under
        // `view: 'compact'`.
        const projected =
          view === 'full' ? thoughts : projectThoughtRows(thoughts);
        return {
          thought_id: thought.id,
          dir: args.dir,
          depth,
          ids: walk.ids,
          thoughts: projected,
          truncated: walk.truncated,
          reason: walk.reason ?? null,
          thought_types: thoughtTypeCatalog(ndb, thoughts.map((t) => t.type_id)),
        };
      }),
  );
  mcp.registerTool(
    'etn.thoughts.subgraph',
    {
      title: 'Subgraph within N edges',
      description:
        'The key RAG tool: radius-bounded subgraph around seeds — nodes, active edges, `thought_types`/' +
        '`link_types` tables, and with `include_comments` per-node previews (permanent ≤ 600 chars, ' +
        'last 10 chronological; full texts via `etn.comments.get` when `truncated`). `max_nodes` is ' +
        'capped by max_nodes_per_subgraph; `max_chars` caps the JSON size — the server first shrinks ' +
        'previews, then drops the farthest nodes (BFS level), reporting `truncated: true` + `reason`. ' +
        'Edges carry `has_properties`/`has_comment`/' +
        '`comment_id`: `comment_id` — that edge\'s PERMANENT comment only (`null` — none), `has_comment` — ' +
        'ANY comment (permanent, chronological or via `comment_targets`), so `true` with ' +
        '`comment_id: null` is normal; `link_marked_for_deletion` — the edge is in the basket. ' +
        'INACTIVE thoughts are never returned, INCLUDING seeds: an inactive seed gives `nodes: []`; ' +
        'the walk does not pass through an inactive node (an active node behind it is not reached), ' +
        'and an edge incident to a hidden node is dropped. ' +
        '`nodes[].views` — the effective view set only on seed nodes (type and out-of-type with ' +
        '`scope`); on others `views: []` (dropped in `compact`), executed via ' +
        '`etn.views.run { view_name }`. ' +
        '`link_filter` — { type_ids?, include_structural? } limits edges; ' +
        '`view: "compact"` (default) drops visual fields.',
      inputSchema: ThoughtsSubgraph.schema,
      annotations: MCP_TOOL_ANNOTATIONS['etn.thoughts.subgraph'],
    },
    (args) =>
      runTool(async () => {
        const ndb = openMemberNetwork(rt, args.network_id);
        const effectiveMax = Math.min(
          args.max_nodes ?? rt.limits.maxNodesPerSubgraph,
          rt.limits.maxNodesPerSubgraph,
        );
        // N15b (задача 112c311e, требование 4f31a33c): неактивные узлы не
        // возвращаются, ВКЛЮЧАЯ seed. Seed-ы фильтруются по активности ДО
        // обхода: обход держит seed-ы как прямо адресованные мысли (как
        // `etn.thoughts.get`) и иначе вернул бы неактивный seed и пустил бы
        // обход по его рёбрам. Неактивные ПРОМЕЖУТОЧНЫЕ узлы отсекает обход
        // (`hideInactiveThoughts`): ветка за скрытым узлом не достигается,
        // поэтому компонента без пути от активного seed-а по видимым узлам в
        // `nodes` не появляется. Рёбра, инцидентные скрытому узлу, отсекаются
        // окном выдачи (`subgraph` берёт рёбра только между собранными
        // узлами). Фильтр — здесь, в MCP-слое: потребители
        // `graph-traversal.ts` (экспорт, копирование) сохраняют прежнее
        // поведение.
        // 0.14.1 (ошибка 35c8f16e): присутствующий пустой `link_filter` —
        // `VALIDATION_ERROR`, как в REST (парсер `parseLinkTypeFilterValue`).
        // Разбор стоит ДО ветвления по активности seed-ов: неактивный seed даёт
        // ранний `nodes: []`, но неверный фильтр обязан быть отвергнут и тогда
        // (верификация 112c311e, круг 1; до 186f809c оба случая отвечали ошибкой).
        const linkFilter = parseLinkTypeFilterValue(args.link_filter);
        const activeSeedIds = getThoughtsByIds(ndb, args.seed_ids)
          .filter((seed) => seed.active)
          .map((seed) => seed.id);
        const result =
          activeSeedIds.length === 0
            ? { nodes: [] as string[], edges: [] as SubgraphEdge[], truncated: false }
            : await subgraphAsync(ndb, activeSeedIds, args.radius, {
                maxNodes: effectiveMax,
                linkFilter,
                hideInactiveThoughts: true,
              });
        // Bug fix (§5.1e): sanitize before the O12 branch so `view: 'full'`
        // subgraphs cannot leak inline `data:` icon URLs either. Гидратация
        // узлов — одним батчем (аудит 12.12.2026): раньше N+1 `getThoughtOrThrow`
        // на каждый из до `max_nodes` узлов. Один `IN (...)` + один запрос
        // синонимов; порядок — как у обхода.
        const nodes = getThoughtsByIds(ndb, result.nodes).map((node) => withSanitizedIcon(node));
        // `nodes[].views` (задача c1fa71d4) — эффективный набор отборов только
        // для seed-узлов: для остальных узлов агент может прочитать карточку
        // через `etn.thoughts.get` отдельно.
        const seedViews = new Map<string, EffectiveThoughtView[]>();
        for (const seedId of activeSeedIds) {
          const seed = nodes.find((n) => n.id === seedId);
          if (seed === undefined) continue;
          seedViews.set(
            seedId,
            getEffectiveViewsForThought(ndb, { id: seed.id, type_id: seed.type_id }),
          );
        }
        // MCP-выдача подграфа отдаёт превью с развёрнутыми трансклюзиями
        // (ТП2, задача bcfc7eb7). Превью всех узлов — одна задача reader-пула:
        // expander создаётся в воркере и переиспользует кэш источников между
        // владельцами, а главный поток не читает комментарии по одному
        // (ошибка 49e05ea0).
        const comments =
          args.include_comments === true
            ? (
                await commentsPreviewBatchAsync(
                  ndb,
                  'thought',
                  result.nodes,
                  {
                    // Требование «Бюджет ответа subgraph: max_chars», блок
                    // «Актуализация 0.8.3»: постоянный комментарий узла —
                    // 600 символов; хронология остаётся 2000.
                    permanent: SUBGRAPH_PERMANENT_PREVIEW_CHARS,
                  },
                  true,
                )
              ).map((preview, index) => ({
                thought_id: result.nodes[index]!,
                ...omitEmptyContainers(preview),
              }))
            : undefined;
        // O10: one batched UPSERT covers every node returned by the subgraph.
        recordReads(ndb, result.nodes, { now: new Date().toISOString() });
        const view: McpViewMode = args.view ?? 'compact';
        // The traversal already returns edges with the minimal shape (no
        // colour/style/width — see graph-traversal/subgraph), so the only O12
        // effects here are the node projection and the link-type catalogue.
        // 0.8.3: справочник типов связей худой (`view` его не меняет).
        const linkTypes = linkTypeCatalog(ndb, result.edges.map((e) => e.type_id));
        // 0.7.2 (requirement 8ab42ea8) — annotate every edge with two presence
        // flags (`has_properties`, `has_comment`) so the agent sees, in one
        // read, which links hold knowledge worth following up. 0.17.2
        // (требование efaa94f4): каждое ребро несёт свой `comment_id` — адрес
        // постоянного комментария ЭТОГО ребра (`null` — постоянного нет);
        // хронология и `comment_targets` дают только `has_comment`, поэтому
        // `has_comment: true` при `comment_id: null` — норма. Общий помощник с
        // `neighbors`: один агрегирующий батч на весь набор рёбер.
        const fillings = annotateEdgeFillings(
          ndb,
          result.edges.map((e) => e.id),
        );
        const edges = result.edges.map((edge) => {
          const filling = fillings.get(edge.id);
          // `satisfies` сверяет форму с MCP-типом ребра, но оставляет вывод
          // объектным литералом — иначе интерфейс без индекс-сигнатуры не
          // проходит в бюджет подграфа (`SubgraphBudgetPayload`).
          const annotated = {
            ...edge,
            has_properties: filling?.has_properties ?? false,
            has_comment: filling?.has_comment ?? false,
            comment_id: filling?.comment_id ?? null,
          } satisfies McpSubgraphEdge;
          return view === 'full' ? annotated : projectLinkRow(annotated);
        });
        // When the hard `max_nodes` bound fires during traversal, the response is
        // already structurally incomplete — running the budget shrinker on top
        // would only hide that fact behind a softer reason. Surface the
        // `max_nodes` reason verbatim in that case and skip budget trimming.
        const thoughtTypes = thoughtTypeCatalog(ndb, nodes.map((n) => n.type_id));
        // `nodes[].views` (задача c1fa71d4) — отборы для seed-узлов. Для
        // остальных узлов поле пустое (агент может прочитать их карточку
        // отдельно через `etn.thoughts.get`).
        const nodesWithViews = nodes.map((n) => {
          const effectiveViews = seedViews.get(n.id);
          if (effectiveViews === undefined) {
            return { ...n, views: [] };
          }
          return {
            ...n,
            views: effectiveViews.map((v) => ({
              id: v.id,
              name: v.name,
              name_key: v.name_key,
              description: v.description,
              defined_on: v.defined_on,
              scope: v.scope,
              inherited: v.inherited,
              is_default: v.is_default,
              own_default: v.own_default,
            })),
          };
        });
        // Единый сериализатор списочных записей (projection.ts): у узлов
        // compact-проекции снимаются визуальные/сервисные поля и пустые
        // `views`. `view: 'full'` сохраняет прежнюю форму.
        const projectedNodesWithViews =
          view === 'full' ? nodesWithViews : projectThoughtRows(nodesWithViews);
        const payload: {
          nodes: typeof projectedNodesWithViews;
          edges: typeof edges;
          thought_types: typeof thoughtTypes;
          link_types: typeof linkTypes;
          comments?: typeof comments;
        } = {
          nodes: projectedNodesWithViews,
          edges,
          thought_types: thoughtTypes,
          link_types: linkTypes,
          ...(comments === undefined ? {} : { comments }),
        };
        const traversalTruncated = result.truncated;
        const budget =
          args.max_chars !== undefined && !traversalTruncated
            ? shrinkSubgraphToBudget(payload, {
                seed_ids: activeSeedIds,
                max_chars: args.max_chars,
              })
            : null;
        return omitEmptyContainers({
          nodes: payload.nodes,
          edges: payload.edges,
          truncated: traversalTruncated || (budget?.truncated ?? false),
          max_nodes: effectiveMax,
          // Reason: explicit `max_nodes` (from `traverse`) takes priority over
          // budget diagnostics — a traversal-level cap is the more informative
          // answer for the agent, because it means *not every reachable node
          // was even considered*. `null` when nothing was trimmed.
          reason: traversalTruncated
            ? 'max_nodes'
            : (budget?.reason ?? null),
          thought_types: payload.thought_types,
          link_types: payload.link_types,
          ...(payload.comments === undefined ? {} : { comments: payload.comments }),
          // Echo of the budget diagnostic so the agent can distinguish "we
          // shrank to 40k chars from 90k" from "we dropped 50 nodes". Absent
          // when the caller did not set `max_chars` or when traversal already
          // truncated.
          ...(budget === null
            ? {}
            : {
                budget: {
                  max_chars: args.max_chars as number,
                  original_chars: budget.original_chars,
                  final_chars: budget.final_chars,
                  steps: budget.reason,
                },
              }),
        });
      }),
  );
  // `etn.thoughts.path` / `etn.thoughts.mentions` / `etn.thoughts.backlinks` /
  // `etn.thoughts.deletion_check` (0.8.3, задача 86ef2ff4) сняты из постоянного
  // набора — упакованы в `etn.ops` (tools/ops.ts).
  mcp.registerTool(
    'etn.thoughts.usage',
    {
      title: 'Value view of one link property',
      // 0.17.2, задача efb6feea (витрина значений, карточка операции 8d542aba):
      // прежний ответ «кто ссылается на мысль» заменён страницей значений
      // ОДНОГО свойства-связи; REST-ответ использования мысли и MCP-ресурс
      // `usage` не меняются.
      description:
        'Values of ONE link property of this thought, paged: { values: [{thought_id, title, type_id, ' +
        'active, marked_for_deletion, link_id, comment_id}], total, returned, has_more, next_offset }. ' +
        '`property` — any side name of the link property pair or `property_id` (canonical side: the ' +
        'anchor type binding, else config.direction); a symmetric property gives one row per unique ' +
        'target (shown edge: outgoing from the anchor, else incoming with the smallest link_id). ' +
        'Filters (AND): `value_ids`, `type_id`/`type`, `keywords` over the title, `active`/`trashed` over ' +
        'the EDGE (defaults "true"/"false"; the target state is in the row fields). Order: title ' +
        'case-insensitive, thought_id, link_id. `comment_id` — permanent comment of the shown edge only.',
      inputSchema: ThoughtsUsage.schema,
      annotations: MCP_TOOL_ANNOTATIONS['etn.thoughts.usage'],
    },
    (args) =>
      runTool(async () => {
        const ndb = openMemberNetwork(rt, args.network_id);
        // Якорь не найден или скрыт слоем — NOT_FOUND (ревизия 15.12.2026).
        getThoughtOrThrow(ndb, args.thought_id);
        // `type` — имена типов (с подчинёнными), `type_id` — id; XOR проверен
        // схемой контракта.
        const typeIds =
          args.type !== undefined
            ? [...new Set(args.type.map((name) => resolveThoughtTypeIdByName(ndb, name)))]
            : args.type_id;
        const limit = args.limit ?? 20;
        const offset = args.offset ?? 0;
        const page = findThoughtUsageValues(ndb, {
          thoughtId: args.thought_id,
          property: args.property,
          ...(args.value_ids === undefined ? {} : { valueIds: args.value_ids }),
          ...(typeIds === undefined ? {} : { typeIds }),
          ...(args.keywords === undefined ? {} : { keywords: args.keywords }),
          active: args.active ?? 'true',
          trashed: args.trashed ?? 'false',
          limit,
          offset,
        });
        const returned = page.values.length;
        const hasMore = offset + returned < page.total;
        const values: McpUsageValueRow[] = page.values;
        return {
          values,
          total: page.total,
          returned,
          has_more: hasMore,
          next_offset: hasMore ? offset + returned : null,
        };
      }),
  );
  // `etn.thoughts.deletion_check` (0.8.3, задача 86ef2ff4) снят — в `etn.ops`.

}

export function registerFindDuplicatesTool(mcp: McpServer, rt: McpRuntime): void {
  mcp.registerTool(
    'etn.thoughts.find_duplicates',
    {
      title: 'Find duplicates',
      // 0.14.1 (ошибка 1eaf36df): четвёртый тир — stored `*`-синоним матчит
      // входной термин ЦЕЛИКОМ (anchored regex, границы слов, порядок слов
      // значим; `wildSynRows` + `anchoredWildcardFor`/`mentionPrefilterPass`,
      // search-service.ts). Виден через `matched_on: "synonym"`/`matched_synonym`.
      // Ошибка 11f14a81: строгий режим dedupe по умолчанию — `*` это короткое
      // окончание словоформы, partial начинается с начала названия, чужой тип
      // отсекается. Детали вынесены в тему гайда (бюджет tools/list).
      description:
        'Find existing thoughts matching a proposed title/synonyms BEFORE `etn.thoughts.write`. Exact ' +
        'title/synonym first; then a stored `*`-synonym matched against the WHOLE term (`*` = short ' +
        'wordform ending, no hyphen/space crossing; word boundaries, order matters; `matched_on: ' +
        '"synonym"`/`matched_synonym`); then a weak partial (input word sequence must START a ' +
        'title/literal synonym; foreign type dropped). Details: etn.guide { topic: "find_duplicates" }.',
      inputSchema: ThoughtsFindDuplicates.schema,
      annotations: MCP_TOOL_ANNOTATIONS['etn.thoughts.find_duplicates'],
    },
    (args) =>
      runTool(async () => {
        // Задача eb1a3f43, требование c98d5d19: веерный режим.
        if (args.network_ids !== undefined) {
          const access = buildCrossNetworkAccess(rt, args.network_ids);
          if (access.networks.length === 0) {
            return { hits: [], networks: [] };
          }
          const result = await fanOutFindDuplicates(access, {
            networkIds: access.accessibleIds,
            title: args.title,
            synonyms: args.synonyms,
          });
          return {
            hits: projectThoughtRows(result.hits.map((hit) => withSanitizedIcon(hit))),
            networks: result.networks,
            truncated: result.truncated,
            reason: result.reason,
          };
        }
        const ndb = openMemberNetwork(rt, args.network_id as string);
        // Bug fix (§5.1e): `findDuplicates` is shared with the REST add-thought
        // dialog (which needs the real icon to render candidates), so project
        // only at this MCP-facing call site: every list record goes through the
        // single serializer (`icon` sanitized and kept, visual/service dropped,
        // empty containers omitted).
        const hits = await findDuplicatesAsync(ndb, args.title, args.synonyms ?? []);
        return projectThoughtRows(hits.map((hit) => withSanitizedIcon(hit)));
      }),
  );

  // =========================================================================
  // Activity log (§4.1) — паритет с REST GET /activity
  // (задача f2eca5a4, операция 70dfe81d).
  // =========================================================================

}
