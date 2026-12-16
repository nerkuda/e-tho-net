/**
 * types.ts — MCP-инструменты области «каталог типов».
 * Вынесено из `tools.ts` (ADR 8c93f03a, веха 7 версии 0.8.2) без изменения
 * поведения: фасады разбиты на модули по областям, логика — в домене.
 *
 * 0.15.1 (задача 17ff4619): к `etn.types.list` добавлен точечный
 * `etn.types.get` (один тип по `id`/`name`), фильтр `keywords` и режим
 * `compact`, а пагинация стала явной (`meta.has_more`/`meta.next_offset`).
 * Записи обоих инструментов собираются ОДНИМИ И ТЕМИ ЖЕ функциями
 * (`buildThoughtTypeEntry`/`buildLinkTypeEntry`) — форма ответа `get` и
 * `list` не может разъехаться.
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { McpRuntime } from '../context.js';

import {
  EtnError,
  MCP_TOOL_ANNOTATIONS,
  TRAVERSAL_DEFAULTS,
  keywordMatchesText,
  parseFilterKeywords,
} from '@etn/shared';
import type {
  LinkType,
  McpLinkTypeCompactEntry,
  McpLinkTypeEntry,
  McpPropertyEntry,
  McpPropertyListEntry,
  McpThoughtTypeCompactEntry,
  McpThoughtTypeEntry,
  McpTypesGetResult,
  McpTypesListMeta,
  McpTypesListResult,
  McpTypesListTruncationReason,
  NetworkProperty,
  PropertyConfig,
  ThoughtType,
} from '@etn/shared';
import type { NetworkDb } from '../../db/network-db.js';
import { getThoughtOrThrow } from '../../domain/thought-service.js';
import { TypesGet, TypesList } from '../../contracts.js';
import {
  findNetworkPropertiesByName,
  getNetworkProperty,
  isStructuralLinkProperty,
  linkPropertyPairNames,
  listEffectiveTypeProperties,
  listNetworkProperties,
} from '../../domain/property-service.js';
import { collectSubtreeTypes } from '../../domain/search-service.js';
import { shrinkTypesListToBudget, type TypesListBudgetPayload } from '../types-list-budget.js';
import { sanitizeIcon } from '../catalogs.js';
import {
  STRUCTURAL_PROPERTIES_NOTE,
  projectTypeRow,
  stripPropertyBindingServiceFields,
} from '../../domain/response-projection.js';
import {
  getThoughtType,
  listThoughtTypes,
  resolveThoughtTypeIdByName,
} from '../../domain/thought-type-service.js';
import {
  getLinkType,
  listLinkTypes,
  resolveLinkTypeIdByName,
} from '../../domain/link-type-service.js';
import { listThoughtTypeViewsByType } from '../../domain/thought-type-views-service.js';
import { createBodyExpander } from '../../domain/transclusion-service.js';
import { openMemberNetwork, runTool } from '../context.js';

/** Разворот трансклюзий в текстах типа (`description`, `comment_template_md`). */
type ExpandText = (text: string | null) => string | null;

/**
 * Снять с записи каталога сервисные поля привязки свойств
 * (`owner_type`/`owner_id`/`defined_on`/…) и структурные «Родители»/«Потомки»
 * — они наследуются всеми типами, их место — одна строка-константа на ответ
 * (0.8.3, требование «Каталоги типов в ответах read-инструментов»).
 */
function projectTypeProperties<T extends { properties: unknown[] }>(entry: T): T {
  return {
    ...entry,
    properties: entry.properties
      .filter(
        (p) => !isStructuralLinkProperty((p as { config?: PropertyConfig | null }).config ?? null),
      )
      .map(stripPropertyBindingServiceFields),
  };
}

/**
 * Полная запись типа мысли — та же форма, что у `etn.types.list` и
 * `etn.types.get`: иерархия L21, AI-описание и шаблон комментария с
 * развёрнутыми трансклюзиями (требование 39e30070), санитайз иконки,
 * эффективные свойства, собственные отборы типа.
 */
function buildThoughtTypeEntry(
  ndb: NetworkDb,
  expandText: ExpandText,
  t: ThoughtType,
  usageCount?: number,
): McpThoughtTypeEntry {
  return projectTypeRow(
    projectTypeProperties({
      id: t.id,
      name: t.name,
      parent_id: t.parent_id,
      is_root: t.is_root,
      description: expandText(t.description),
      comment_template_md: expandText(t.comment_template_md),
      // Bug fix (§5.1e): `etn.types.list`/`get` have no `view` param — always
      // sanitize the inline `data:` icon URL.
      icon: sanitizeIcon(t.icon),
      properties: listEffectiveTypeProperties(ndb, 'thought_type', t.id),
      // Собственные отборы типа (задача c1fa71d4, 0.7.3): без наследования от
      // предков — это контракт каталога; эффективный набор для конкретной мысли
      // идёт через `etn.thoughts.get { meta.views }`. Читаем через
      // `thought_type_views_v` (представление сворачивает слои по правилу
      // «ближайший побеждает»); `currentLayerOnly: true` здесь не уместен —
      // при работе из дочернего слоя он дал бы пустой `views: []` для типов,
      // чьи отборы лежат в базовом слое (ошибка 24632488, 0.7.4).
      views: listThoughtTypeViewsByType(ndb, t.id).map((v) => ({
        id: v.id,
        name: v.name,
        name_key: v.name_key,
        description: v.description,
        position: v.position,
        is_default: v.is_default,
      })),
      ...(usageCount === undefined ? {} : { usage_count: usageCount }),
    }),
  ) as McpThoughtTypeEntry;
}

/** Полная запись типа связи — `etn.types.list`/`etn.types.get`. */
function buildLinkTypeEntry(
  ndb: NetworkDb,
  expandText: ExpandText,
  t: LinkType,
  usageCount?: number,
): McpLinkTypeEntry {
  return projectTypeRow(
    projectTypeProperties({
      id: t.id,
      name_forward: t.name_forward,
      name_reverse: t.name_reverse,
      parent_id: t.parent_id,
      is_root: t.is_root,
      description: expandText(t.description),
      color: t.color,
      style: t.style,
      properties: listEffectiveTypeProperties(ndb, 'link_type', t.id),
      ...(usageCount === undefined ? {} : { usage_count: usageCount }),
    }),
  ) as McpLinkTypeEntry;
}

/** Компактная запись типа мысли (`compact: true`): только идентификация. */
function buildThoughtTypeCompactEntry(
  t: ThoughtType,
  usageCount?: number,
): McpThoughtTypeCompactEntry {
  return {
    id: t.id,
    name: t.name,
    parent_id: t.parent_id,
    is_root: t.is_root,
    ...(usageCount === undefined ? {} : { usage_count: usageCount }),
  };
}

/** Компактная запись типа связи (`compact: true`): только идентификация. */
function buildLinkTypeCompactEntry(t: LinkType, usageCount?: number): McpLinkTypeCompactEntry {
  return {
    id: t.id,
    name_forward: t.name_forward,
    name_reverse: t.name_reverse,
    parent_id: t.parent_id,
    is_root: t.is_root,
    ...(usageCount === undefined ? {} : { usage_count: usageCount }),
  };
}

/**
 * Имена обеих сторон свойства-связи для строки витрины (0.17.2, задача
 * 1b8c9b7e): в реестре хранится одно имя (каноническая сторона), пару даёт
 * тип связи. Структурное свойство и скаляр пары не имеют — `null`.
 */
function propertyPairNames(
  ndb: NetworkDb,
  property: NetworkProperty,
): { name_forward: string; name_reverse: string; symmetric: boolean } | null {
  return property.value_type === 'link' ? linkPropertyPairNames(ndb, property.config) : null;
}

/**
 * Строка витрины свойств `etn.types.list { scope: "properties" }` (0.17.2,
 * задача 1b8c9b7e, требование 8e9a7114): скаляр — `{id, name, value_type}`;
 * свойство-связь добавляет `name_forward`/`name_reverse` и `symmetric`.
 * `compact: false` добавляет `description` — описание РЕЕСТРА (стандарт
 * 57b8928a: одно описание на пару имён; переопределения на привязках типа его
 * не подменяют). `config` в витрину не входит — это карточка одного свойства.
 */
function buildPropertyListEntry(
  ndb: NetworkDb,
  property: NetworkProperty,
  withDescription: boolean,
): McpPropertyListEntry {
  const entry: McpPropertyListEntry = {
    id: property.id,
    name: property.name,
    value_type: property.value_type,
  };
  if (property.value_type === 'link') {
    const pair = propertyPairNames(ndb, property);
    entry.name_forward = pair?.name_forward ?? null;
    entry.name_reverse = pair?.name_reverse ?? null;
    entry.symmetric = pair?.symmetric ?? false;
  }
  if (withDescription) entry.description = property.description;
  return entry;
}

/**
 * Одно свойство реестра целиком — `etn.types.get { scope: "properties" }`
 * (0.17.2, задача 1b8c9b7e, требование 077ae79e): у скалярного свойства
 * `name_forward`/`name_reverse` — `null`, `symmetric` — `false`; `description` —
 * полный текст, `config` — конфигурация реестра.
 */
function buildPropertyEntry(ndb: NetworkDb, property: NetworkProperty): McpPropertyEntry {
  const pair = propertyPairNames(ndb, property);
  return {
    id: property.id,
    name: property.name,
    value_type: property.value_type,
    name_forward: pair?.name_forward ?? null,
    name_reverse: pair?.name_reverse ?? null,
    symmetric: pair?.symmetric ?? false,
    description: property.description,
    config: property.config,
  };
}

/** Кандидат `details.candidates` при совпадении имени у РАЗНЫХ свойств. */
function propertyCandidate(
  ndb: NetworkDb,
  property: NetworkProperty,
): Record<string, unknown> {
  const pair = propertyPairNames(ndb, property);
  return {
    id: property.id,
    name: property.name,
    ...(pair === null
      ? {}
      : { name_forward: pair.name_forward, name_reverse: pair.name_reverse }),
  };
}

/**
 * `etn.types.get { scope: "properties" }` — одно свойство реестра целиком
 * (0.17.2, задача 1b8c9b7e, требование 077ae79e). `name` принимает имя ЛЮБОЙ
 * стороны пары свойства-связи (требование 4c9ed45a); совпадений нет —
 * `NOT_FOUND`, одно имя у РАЗНЫХ свойств — `VALIDATION_ERROR` с кандидатами.
 */
function getPropertyForGet(
  ndb: NetworkDb,
  args: { id?: string; name?: string },
): McpPropertyEntry {
  if (args.id !== undefined) {
    const property = getNetworkProperty(ndb, args.id);
    if (property === null) {
      throw new EtnError('NOT_FOUND', `property ${args.id} not found`, {
        field: 'id',
        id: args.id,
      });
    }
    return buildPropertyEntry(ndb, property);
  }
  const name = args.name!;
  const matches = findNetworkPropertiesByName(ndb, name);
  if (matches.length === 0) {
    throw new EtnError('NOT_FOUND', `property "${name}" not found`, {
      field: 'name',
      name,
    });
  }
  if (matches.length > 1) {
    throw new EtnError('VALIDATION_ERROR', `property name "${name}" is ambiguous`, {
      field: 'name',
      name,
      candidates: matches.map((property) => propertyCandidate(ndb, property)),
    });
  }
  return buildPropertyEntry(ndb, matches[0]!);
}

/**
 * Фильтр `keywords` мини-синтаксиса §6.10 (задача 17ff4619): слова через
 * пробел — AND, `*` — подстановка, `-слово` — исключение, регистронезависимо.
 * Матчер — общий `keywordMatchesText` (`@etn/shared`); запрос из одних
 * исключений допустим. У типа связи имя проверяется по ОБОИМ сторонам
 * (`name_forward`/`name_reverse`) — как резолв `type` в `etn.thoughts.write`.
 */
function matchesTypeKeywords(keywords: string, names: readonly string[]): boolean {
  const { include, exclude } = parseFilterKeywords(keywords);
  const hit = (word: string): boolean => names.some((name) => keywordMatchesText(word, name));
  return include.every(hit) && exclude.every((word) => !hit(word));
}

/** Границы окна страницы: `offset` без `limit` — хвост каталога от позиции. */
function paginateTypes<T>(rows: T[], offset: number, limit: number | undefined): T[] {
  return rows.slice(offset, limit === undefined ? rows.length : offset + limit);
}

/** Параметры витрины свойств, влияющие на страницу и `meta`. */
interface PropertiesShowcaseArgs {
  limit?: number;
  offset?: number;
  max_chars?: number;
  keywords?: string;
  compact?: boolean;
}

/** `meta` включается любым из новых/пагинационных параметров (задача 17ff4619). */
function wantsTypesListMeta(args: PropertiesShowcaseArgs): boolean {
  return (
    args.limit !== undefined ||
    args.offset !== undefined ||
    args.max_chars !== undefined ||
    args.keywords !== undefined ||
    args.compact !== undefined
  );
}

/**
 * Витрина свойств — `etn.types.list { scope: "properties" }` (0.17.2, задача
 * 1b8c9b7e, требование 8e9a7114). Отдаёт реестр свойств сети ВМЕСТО каталогов
 * типов: по умолчанию компактные строки, `compact: false` добавляет описание.
 * `keywords` фильтрует по именам ОБЕИХ сторон свойства-связи; `limit`/`offset`
 * и `meta` — как у каталогов (`properties_total`/`properties_returned`).
 */
function buildPropertiesShowcase(
  ndb: NetworkDb,
  args: PropertiesShowcaseArgs,
): McpTypesListResult {
  const keywords = args.keywords;
  const filtered = listNetworkProperties(ndb).filter((property) => {
    if (keywords === undefined) return true;
    const pair = propertyPairNames(ndb, property);
    const names = pair === null ? [property.name] : [pair.name_forward, pair.name_reverse];
    return matchesTypeKeywords(keywords, names);
  });

  const offset = args.offset ?? 0;
  const limit = args.limit;
  // Требование 8e9a7114: витрина по умолчанию КОМПАКТНАЯ; описание добавляет
  // только явный `compact: false` (у каталогов типов умолчание обратное —
  // там `compact: true` выбирает короткую запись).
  const withDescription = args.compact === false;
  const entries = paginateTypes(filtered, offset, limit).map((property) =>
    buildPropertyListEntry(ndb, property, withDescription),
  );

  const payload: McpTypesListResult = { properties: entries };

  // `meta` строится одной функцией: при `max_chars` он входит в измеряемый
  // текст, поэтому `properties_returned`/`has_more`/`next_offset` обязаны
  // совпадать с текущим хвостом на каждом шаге обрезки (0.17.2, проверка
  // cec11411).
  const buildMeta = (
    current: McpPropertyListEntry[],
    truncated: boolean,
    reason: McpTypesListTruncationReason | null,
    originalChars: number | undefined,
    finalChars: number | undefined,
  ): McpTypesListMeta => {
    const delivered = current.length;
    const hasMore = offset + delivered < filtered.length;
    return {
      truncated,
      reason,
      properties_total: filtered.length,
      properties_returned: delivered,
      ...(args.limit !== undefined ? { limit: args.limit } : {}),
      ...(args.offset !== undefined ? { offset: args.offset } : {}),
      ...(args.keywords !== undefined ? { keywords: args.keywords } : {}),
      ...(args.compact !== undefined ? { compact: args.compact } : {}),
      has_more: hasMore,
      next_offset: hasMore ? offset + delivered : null,
      ...(args.max_chars === undefined
        ? {}
        : {
            max_chars: args.max_chars,
            original_chars: originalChars,
            final_chars: finalChars,
          }),
    } satisfies McpTypesListMeta;
  };

  // `max_chars` в витрине свойств — «honest»-бюджет ФАКТИЧЕСКОГО MCP-текста
  // (0.17.2, проверка cec11411): `runTool` отдаёт payload как pretty-JSON,
  // поэтому мерим `JSON.stringify(payload, null, 2)` ВМЕСТЕ с `meta` (он
  // присутствует при `max_chars`). `original_chars` — длина ответа ДО обрезки
  // со своим `meta`; её тоже доводим до неподвижной точки (задача a036004d),
  // иначе заглушка-разрядность завышает замер. Числа `original_chars`/
  // `final_chars` в пробном `meta` внутри `measure` — заглушки той же
  // разрядности, что и потолок (на решение об обрезке не влияют: точные
  // значения доводятся ниже).
  let truncated = false;
  let reason: McpTypesListTruncationReason | null = null;
  let originalChars: number | undefined;
  let finalChars: number | undefined;
  if (args.max_chars !== undefined) {
    const maxChars = args.max_chars;
    // Длина полного (необрезанного) ответа: `meta` входит в измеряемый текст,
    // поэтому значение ищется неподвижной точкой.
    const measureFullPage = (): number => {
      let length = 0;
      for (let i = 0; i < 8; i += 1) {
        const measured = JSON.stringify(
          {
            ...payload,
            meta: buildMeta(payload.properties ?? [], false, null, length, length),
          },
          null,
          2,
        ).length;
        if (measured === length) return measured;
        length = measured;
      }
      return length;
    };
    originalChars = measureFullPage();
    const measure = (candidate: TypesListBudgetPayload): number =>
      JSON.stringify(
        {
          ...candidate,
          meta: buildMeta(
            (candidate.properties ?? []) as unknown as McpPropertyListEntry[],
            true,
            'max_chars_preview',
            maxChars,
            maxChars,
          ),
        },
        null,
        2,
      ).length;
    const result = shrinkTypesListToBudget(payload as unknown as TypesListBudgetPayload, {
      max_chars: maxChars,
      measure,
    });
    truncated = result.truncated;
    reason = result.reason;
    finalChars = result.final_chars;
  }

  if (wantsTypesListMeta(args)) {
    // `final_chars` — длина ИТОГОВОГО текста с `meta` (honest), а не размер
    // компактного payload до него. Доводим до неподвижной точки: значение
    // само входит в текст, и его разрядность меняет длину. Без `max_chars`
    // бюджетных полей в `meta` нет (как у каталогов) — доводить нечего.
    const syncMeta = (): number => {
      payload.meta = buildMeta(
        payload.properties ?? [],
        truncated,
        reason,
        originalChars,
        finalChars,
      );
      let length = JSON.stringify(payload, null, 2).length;
      if (args.max_chars !== undefined) {
        for (let i = 0; i < 6 && payload.meta.final_chars !== length; i += 1) {
          payload.meta.final_chars = length;
          length = JSON.stringify(payload, null, 2).length;
        }
        finalChars = length;
      }
      return length;
    };

    let length = syncMeta();
    // Страховка от недоучёта заглушки `original_chars`: если реальный текст
    // всё же выше потолка, выбрасываем хвост и пересобираем `meta`.
    while (
      args.max_chars !== undefined &&
      length > args.max_chars &&
      (payload.properties?.length ?? 0) > 0
    ) {
      payload.properties!.pop();
      truncated = true;
      reason = 'max_chars_items';
      length = syncMeta();
    }
  }
  return payload;
}

export function registerTypesListTool(mcp: McpServer, rt: McpRuntime): void {
  mcp.registerTool(
    'etn.types.list',
    {
      title: 'Type catalogue',
      description:
        'Thought and link type catalogues: hierarchy, AI description, effective properties, `views[]`; ' +
        'texts with expanded transclusions. `keywords` — §6.10 over type names; `compact` — `id`, names, ' +
        '`parent_id`, `is_root`, `usage_count`; `in_subtree_of`(+`max_depth`) — subtree types; ' +
        '`limit`/`offset` (1..500 / ≥0) paginate each catalogue; `max_chars` (≥1000) — a soft ceiling. ' +
        'These enable `meta`: `truncated`, `reason`, totals, `has_more`, `next_offset` (details — ' +
        '`etn.guide { topic: "types.list" }`). For ONE type use `etn.types.get`. `scope: "properties"` — ' +
        'the network property registry instead of catalogues: compact rows `{id, name, value_type}`; a link ' +
        'property adds `name_forward`, `name_reverse`, `symmetric`; `compact: false` adds `description`; ' +
        '`keywords` matches both names; `in_subtree_of`/`max_depth` are rejected.',
      inputSchema: TypesList.schema,
      annotations: MCP_TOOL_ANNOTATIONS['etn.types.list'],
    },
    (args) =>
      runTool(async () => {
        const ndb = openMemberNetwork(rt, args.network_id);
        const scope = args.scope ?? 'all';
        // 0.17.2 (задача 1b8c9b7e, требование 8e9a7114): `properties` —
        // витрина реестра свойств ВМЕСТО каталогов типов. `in_subtree_of` и
        // `max_depth` к свойствам не применяются — контракт отвергает их
        // ошибкой валидации ещё до обработчика.
        if (scope === 'properties') {
          return buildPropertiesShowcase(ndb, args);
        }
        // Требование 39e30070, блок «Scope описаний типов» (ТП2, задача bcfc7eb7):
        // тексты типов, отдаваемые MCP (`description`, `comment_template_md`),
        // разворачиваются так же, как body_md комментариев — маркеры ADR 85a7a01e.
        const expand = createBodyExpander(ndb);
        const expandText: ExpandText = (text) => (text === null ? null : expand(text));

        // O16: subtree-scoped catalogue. If `in_subtree_of` references an
        // unknown thought, surface the same error a `thoughts.get` would.
        let thoughtTypeCounts: Map<string, number> | null = null;
        let linkTypeCounts: Map<string, number> | null = null;
        if (args.in_subtree_of !== undefined) {
          const seed = getThoughtOrThrow(ndb, args.in_subtree_of);
          if (seed === null) {
            throw new EtnError(
              'NOT_FOUND',
              `Thought ${args.in_subtree_of} not found.`,
              { thought_id: args.in_subtree_of },
            );
          }
          const subtree = collectSubtreeTypes(ndb, args.in_subtree_of, {
            maxDepth: args.max_depth,
          });
          thoughtTypeCounts = subtree.thought_type_counts;
          linkTypeCounts = subtree.link_type_counts;
        }

        // 0.15.1 (задача 17ff4619): фильтры применяются ДО пагинации, поэтому
        // totals в `meta` и в `scope`-эхе отражают отфильтрованный набор.
        const keywords = args.keywords;
        const filteredThoughtTypes = listThoughtTypes(ndb)
          .filter((t) => thoughtTypeCounts === null || thoughtTypeCounts.has(t.id))
          .filter((t) => keywords === undefined || matchesTypeKeywords(keywords, [t.name]));
        const filteredLinkTypes = listLinkTypes(ndb)
          .filter((t) => linkTypeCounts === null || linkTypeCounts.has(t.id))
          .filter(
            (t) =>
              keywords === undefined ||
              matchesTypeKeywords(keywords, [t.name_forward, t.name_reverse]),
          );

        // Task f9c7dbc5 (0.7.4): `limit`/`offset` slice each catalogue after the
        // (subtree + keywords-filtered) sort. The two catalogues are paginated
        // independently. 0.15.1: `offset` без `limit` отдаёт хвост от позиции
        // (раньше `offset` молча игнорировался — спека его не отменяла).
        const offset = args.offset ?? 0;
        const limit = args.limit;
        const compact = args.compact === true;
        const includesThoughts = scope !== 'links';
        const includesLinks = scope !== 'thoughts';

        // Записи собираются только для страницы: сборка полной записи типа
        // читает эффективные свойства и отборы, а каталог целиком агенту не нужен.
        const thoughtEntries = includesThoughts
          ? paginateTypes(filteredThoughtTypes, offset, limit).map((t) => {
              const usageCount =
                thoughtTypeCounts === null ? undefined : (thoughtTypeCounts.get(t.id) ?? 0);
              return compact
                ? buildThoughtTypeCompactEntry(t, usageCount)
                : buildThoughtTypeEntry(ndb, expandText, t, usageCount);
            })
          : undefined;
        const linkEntries = includesLinks
          ? paginateTypes(filteredLinkTypes, offset, limit).map((t) => {
              const usageCount =
                linkTypeCounts === null ? undefined : (linkTypeCounts.get(t.id) ?? 0);
              return compact
                ? buildLinkTypeCompactEntry(t, usageCount)
                : buildLinkTypeEntry(ndb, expandText, t, usageCount);
            })
          : undefined;

        const payload: McpTypesListResult = {
          ...(includesThoughts
            ? {
                thought_types: thoughtEntries,
                // Одна строка-константа вместо повтора структурных
                // «Родители»/«Потомки» в каждом типе (0.8.3).
                structural_properties_note: STRUCTURAL_PROPERTIES_NOTE,
              }
            : {}),
          ...(includesLinks ? { link_types: linkEntries } : {}),
          ...(args.in_subtree_of === undefined
            ? {}
            : {
                scope: {
                  in_subtree_of: args.in_subtree_of,
                  max_depth: args.max_depth ?? TRAVERSAL_DEFAULTS.MAX_DEPTH,
                  thought_types_total: filteredThoughtTypes.length,
                  link_types_total: filteredLinkTypes.length,
                },
              }),
        };

        // Budget shrink (task f9c7dbc5). Skip entirely when the caller did not
        // pass `max_chars` — preserves the legacy shape verbatim. The shrinker
        // treats entries as key bags (`description`/`comment_template_md` +
        // tail drop); typed catalogue entries are structurally sufficient for
        // it, the cast is only about the `Record<string, unknown>` index
        // signature it declares.
        let truncated = false;
        let reason: McpTypesListTruncationReason | null = null;
        let originalChars: number | undefined;
        let finalChars: number | undefined;
        if (args.max_chars !== undefined) {
          const result = shrinkTypesListToBudget(
            payload as unknown as TypesListBudgetPayload,
            { max_chars: args.max_chars },
          );
          truncated = result.truncated;
          reason = result.reason;
          originalChars = result.original_chars;
          finalChars = result.final_chars;
        }

        // Явная пагинация (задача 17ff4619, 0.15.1): `meta` присутствует при
        // любом из новых/пагинационных параметров; вызов без них даёт прежний
        // конверт без `meta` (обратная совместимость). `truncated`/`reason`
        // описывают обрезку по `max_chars`; `has_more`/`next_offset` — есть ли
        // недоставленный хвост (страница ИЛИ max_chars), поэтому обрезанный по
        // бюджету ответ не выглядит полным.
        const deliveredThoughts = payload.thought_types?.length ?? 0;
        const deliveredLinks = payload.link_types?.length ?? 0;
        const thoughtsRemaining =
          includesThoughts && offset + deliveredThoughts < filteredThoughtTypes.length;
        const linksRemaining =
          includesLinks && offset + deliveredLinks < filteredLinkTypes.length;
        const hasMore = thoughtsRemaining || linksRemaining;
        // Для двух каталогов — минимальная позиция среди недочитанных: повтор
        // записи лучше пропуска (каталоги пагинируются одним `offset`).
        const nextOffsets: number[] = [];
        if (thoughtsRemaining) nextOffsets.push(offset + deliveredThoughts);
        if (linksRemaining) nextOffsets.push(offset + deliveredLinks);
        const nextOffset = hasMore ? Math.min(...nextOffsets) : null;

        if (wantsTypesListMeta(args)) {
          payload.meta = {
            truncated,
            reason,
            ...(includesThoughts
              ? {
                  thought_types_total: filteredThoughtTypes.length,
                  thought_types_returned: deliveredThoughts,
                }
              : {}),
            ...(includesLinks
              ? {
                  link_types_total: filteredLinkTypes.length,
                  link_types_returned: deliveredLinks,
                }
              : {}),
            ...(args.limit !== undefined ? { limit: args.limit } : {}),
            ...(args.offset !== undefined ? { offset: args.offset } : {}),
            ...(args.keywords !== undefined ? { keywords: args.keywords } : {}),
            ...(args.compact !== undefined ? { compact: args.compact } : {}),
            has_more: hasMore,
            next_offset: nextOffset,
            ...(args.max_chars === undefined
              ? {}
              : {
                  max_chars: args.max_chars,
                  original_chars: originalChars,
                  final_chars: finalChars,
                }),
          } satisfies McpTypesListMeta;
        }

        return payload;
      }),
  );
}

/**
 * `etn.types.get` (задача 17ff4619, 0.15.1) — один тип по `id` XOR `name`.
 * Закрывает основной сценарий агента: «нужен тип „Автор“», а не каталог из
 * 47 типов, который к тому же обрезается по `max_chars`.
 *
 * Резолв имени — ровно тот же, что у параметра `type` в `etn.thoughts.write`:
 * функции домена `resolveThoughtTypeIdByName`/`resolveLinkTypeIdByName` дают
 * `NOT_FOUND` и `VALIDATION_ERROR` с `details.candidates` (id + имя). При
 * `scope: "all"` отсутствие в одном каталоге не ошибка — совпадения в разных
 * каталогах неоднозначностью не являются, возвращаются оба.
 */
/** Резолв имени для `etn.types.get`.
 *
 * Доменные резолверы `resolveThoughtTypeIdByName`/`resolveLinkTypeIdByName`
 * общие с параметром `type` в `etn.thoughts.write` и `etn.ontology.write`, где
 * `details.field = "type"` — правильное имя параметра. У `etn.types.get`
 * параметр называется `name`, поэтому поле ошибки переписывается здесь:
 * агент, разбирающий `details.field`, обязан увидеть имя того параметра,
 * который он действительно передал (ошибка 2f39e8f0). `candidates` и прочие
 * поля `details` сохраняются как есть.
 */
function resolveTypeNameForGet(resolve: () => string): string {
  try {
    return resolve();
  } catch (err) {
    if (
      err instanceof EtnError &&
      err.details !== null &&
      typeof err.details === 'object' &&
      (err.details as Record<string, unknown>).field === 'type'
    ) {
      throw new EtnError(
        err.code,
        err.message,
        { ...(err.details as Record<string, unknown>), field: 'name' },
        err.requestId,
      );
    }
    throw err;
  }
}

export function registerTypesGetTool(mcp: McpServer, rt: McpRuntime): void {
  mcp.registerTool(
    'etn.types.get',
    {
      title: 'Type by name or id',
      description:
        'One type by `id` XOR `name` — instead of the whole catalogue; record as in `etn.types.list`, ' +
        'without `usage_count` (fields and `max_chars` — `etn.guide { topic: "types.list" }`). `scope` — ' +
        'the search catalogue (`thoughts`/`links`/`all`, default `all`); a thought name — by `name`, a link — ' +
        'by `name_forward` OR `name_reverse` (case-insensitive). Several matches in one catalogue → ' +
        '`VALIDATION_ERROR` with `details.candidates`; matches in different catalogues with `all` are both ' +
        'returned; none — `NOT_FOUND`. `scope: "properties"` — one property by `id` XOR `name` (either side ' +
        'of a link pair) with `description`, `config`, `symmetric`; unknown — `NOT_FOUND`; one name on ' +
        'different properties — `VALIDATION_ERROR` with `details.candidates`.',
      inputSchema: TypesGet.schema,
      annotations: MCP_TOOL_ANNOTATIONS['etn.types.get'],
    },
    (args) =>
      runTool(async () => {
        const ndb = openMemberNetwork(rt, args.network_id);
        const scope = args.scope ?? 'all';
        // 0.17.2 (задача 1b8c9b7e, требование 077ae79e): `properties` —
        // режим реестра свойств; `all` свойства НЕ ищет (совпадение имени
        // свойства с именем типа в `all` неоднозначностью не считается).
        if (scope === 'properties') {
          return getPropertyForGet(ndb, args);
        }
        const expand = createBodyExpander(ndb);
        const expandText: ExpandText = (text) => (text === null ? null : expand(text));
        const includesThoughts = scope !== 'links';
        const includesLinks = scope !== 'thoughts';

        const thoughtTypes: ThoughtType[] = [];
        const linkTypes: LinkType[] = [];

        if (args.id !== undefined) {
          if (includesThoughts) {
            const t = getThoughtType(ndb, args.id);
            if (t !== null) thoughtTypes.push(t);
          }
          if (includesLinks) {
            const t = getLinkType(ndb, args.id);
            if (t !== null) linkTypes.push(t);
          }
          if (thoughtTypes.length === 0 && linkTypes.length === 0) {
            throw new EtnError('NOT_FOUND', `type ${args.id} not found`, {
              field: 'id',
              id: args.id,
            });
          }
        } else {
          const name = args.name!;
          // Домен сам отвечает NOT_FOUND/VALIDATION_ERROR(candidates); при
          // `scope: "all"` NOT_FOUND одного каталога не отменяет поиск в другом.
          if (includesThoughts) {
            try {
              thoughtTypes.push(
                getThoughtType(ndb, resolveTypeNameForGet(() => resolveThoughtTypeIdByName(ndb, name)))!,
              );
            } catch (err) {
              if (!(err instanceof EtnError) || err.code !== 'NOT_FOUND') throw err;
            }
          }
          if (includesLinks) {
            try {
              linkTypes.push(
                getLinkType(ndb, resolveTypeNameForGet(() => resolveLinkTypeIdByName(ndb, name)))!,
              );
            } catch (err) {
              if (!(err instanceof EtnError) || err.code !== 'NOT_FOUND') throw err;
            }
          }
          if (thoughtTypes.length === 0 && linkTypes.length === 0) {
            throw new EtnError('NOT_FOUND', `type "${name}" not found`, {
              field: 'name',
              name,
            });
          }
        }

        const payload: McpTypesGetResult = {
          ...(includesThoughts
            ? {
                thought_types: thoughtTypes.map((t) => buildThoughtTypeEntry(ndb, expandText, t)),
                ...(thoughtTypes.length === 0
                  ? {}
                  : { structural_properties_note: STRUCTURAL_PROPERTIES_NOTE }),
              }
            : {}),
          ...(includesLinks
            ? { link_types: linkTypes.map((t) => buildLinkTypeEntry(ndb, expandText, t)) }
            : {}),
        };
        return payload;
      }),
  );
}
