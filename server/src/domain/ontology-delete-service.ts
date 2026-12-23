/**
 * Single-entity delete service for `etn.ontology.delete` (задача cc9ca65e,
 * версия 0.7.2, docs/05-mcp-server.md §4.2b).
 *
 * Удаляет одну сущность онтологии с учётом правил:
 *
 *   * Без `force` — отвергается, если элемент используется; в `details`
 *     возвращаются счётчики (`thoughts_count` / `links_count` /
 *     `type_properties_count`).
 *   * С `force` — каскад:
 *     - `thought_type` → обнулить `type_id` у связанных мыслей, удалить
 *       `type_properties` этого типа;
 *     - `link_type` → рёбра типа **не удаляются**: у них обнуляется `type_id`,
 *       и они становятся структурными («Родители/Потомки»); удаляются
 *       привязки и парное свойство-связь. Число живых рёбер, потерявших тип,
 *       считается до удаления и отдаётся в
 *       `affected_counts.links_becoming_structural`;
 *     - `property` → удалить `property_values` и `type_properties` этого
 *       свойства; для свойства-связи — тем же путём, что REST
 *       `DELETE /properties/:id`: удаляется и парный тип связи, рёбра теряют
 *       `type_id` (число живых — `affected_counts.links_becoming_structural`,
 *       ошибка 937b4d81). В рабочем слое (ошибка 81184542) основа физически не
 *       трогается: видимые привязки и значения (при `force`) получают
 *       надгробия, строка реестра скрывается слоевым удалением;
 *     - `type_property` → удалить строку привязки.
 *   * Элемент, занятый в `type_roles` сети → `VALIDATION_ERROR` даже с
 *     `force`. Сначала снять роль через `etn.networks.write`.
 *
 * Дополнительная защита: HOME-мысль не имеет типа (её `type_id` всегда
 * NULL), поэтому `thought_type` delete не задевает её по построению. После
 * каскада повторно проверяем, что `type_id` HOME остался NULL.
 */

import {
  EtnError,
  type OntologyDeleteAffectedCounts,
  type OntologyDeleteKind,
  type OntologyDeleteParams,
  type OntologyDeleteResult,
} from '@etn/shared';

import type { NetworkDb } from '../db/network-db.js';
import { deleteRowLayered, isBaseContext } from '../db/layer-write.js';
import { getRootTypeId, subtreeIds } from './type-hierarchy.js';
import {
  countLinksBecomingStructural,
  deleteNetworkProperty,
  deleteTypeProperty,
  getLinkPropertyByLinkTypeId,
  getNetworkProperty,
} from './property-service.js';
import { deleteThoughtTypeWithViews } from './thought-type-delete-service.js';
import { deleteLinkType } from './link-type-service.js';
import { deleteThoughtTypeView } from './thought-type-views-service.js';
import { assertTypesFreeOfRoles } from './type-roles.js';
import { enforceLock, enforceLocks } from './lock-service.js';

export {
  EtnError,
  type OntologyDeleteAffectedCounts,
  type OntologyDeleteKind,
  type OntologyDeleteParams,
  type OntologyDeleteResult,
};

/** Type guard по `kind`. */
function isKind(value: unknown): value is OntologyDeleteKind {
  return (
    value === 'thought_type' ||
    value === 'link_type' ||
    value === 'property' ||
    value === 'type_property' ||
    value === 'type_view'
  );
}

/**
 * Счётчики использования для конкретной сущности — собираются ДО удаления
 * и возвращаются как `details` в `VALIDATION_ERROR` (без `force`).
 */
interface OntologyDeleteUsage {
  thoughts_count?: number;
  links_count?: number;
  type_properties_count?: number;
  property_values_count?: number;
  /** Для `thought_type` — число отборов типа (задача c1fa71d4, 0.7.3). */
  type_views_count?: number;
  /** Для `thought_type` — число ПОТОМКОВ (всё поддерево без самого типа,
   *  ошибка d4802371): столько типов удалит `force` вместе с запрошенным. */
  children_count?: number;
  /** Для `thought_type` — полное число типов, которые уносит каскад `force`,
   *  включая запрошенный (ошибка d4802371). */
  cascade_types_count?: number;
  /** Для `link_type` — число живых рёбер, теряющих `type_id` (ошибка
   *  3537f1c2): считается до удаления с фильтрами REST и отдаётся всегда,
   *  включая 0. Для `property` — то же число, если это свойство-связь:
   *  вместе с ним удаляется и парный тип связи (ошибка 937b4d81). */
  links_becoming_structural?: number;
}

function buildUsageDetails(
  kind: OntologyDeleteKind,
  id: string,
  counts: OntologyDeleteUsage,
): Record<string, unknown> {
  const details: Record<string, unknown> = { entity: kind, id };
  for (const [k, v] of Object.entries(counts)) {
    if (v !== undefined) details[k] = v;
  }
  // Ошибка d4802371: отказ по типу мысли несёт ТОТ ЖЕ ключ `children`, что и
  // доменный/REST-отказ (`thought-type-service.deleteThoughtType`) — клиенты и
  // тесты читают `details.children`. `children_count` остаётся счётчиком
  // ответа использования (`affected_counts`), в отказе он не нужен.
  if (kind === 'thought_type' && counts.children_count !== undefined) {
    delete details.children_count;
    details.children = counts.children_count;
  }
  return details;
}

/**
 * Захват объектов, которые изменит каскад удаления реестрового свойства
 * (требование f8d55c19): привязки свойства снимаются с типов (в основе —
 * физически, по всем слоям), а с `force` удаляются и значения свойства на
 * мыслях и связях. Затрагиваемые строки собираются до изменения и
 * проверяются массово (`enforceLocks`, без N+1); чужой захват любого из
 * затронутых объектов — `LOCKED` до начала каскада.
 */
function enforcePropertyCascadeLocks(
  ndb: NetworkDb,
  propertyId: string,
  force: boolean,
  actorUserId: string,
): void {
  const base = isBaseContext(ndb);
  const bindings = (
    base
      ? ndb
          // layers:physical-read — основа: физическая чистка снимает привязки всех слоёв
          .prepare(
            'SELECT DISTINCT owner_type, owner_id FROM type_properties WHERE property_id = ? AND deleted = 0 -- layers:physical-read',
          )
          .all(propertyId)
      : ndb
          .prepare('SELECT DISTINCT owner_type, owner_id FROM type_properties_v WHERE property_id = ?')
          .all(propertyId)
  ) as { owner_type: string; owner_id: string }[];
  enforceLocks(
    ndb,
    'thought_type',
    bindings.filter((b) => b.owner_type === 'thought_type').map((b) => b.owner_id),
    actorUserId,
  );
  enforceLocks(
    ndb,
    'link_type',
    bindings.filter((b) => b.owner_type === 'link_type').map((b) => b.owner_id),
    actorUserId,
  );
  if (!force) {
    return;
  }
  const values = (
    base
      ? ndb
          // layers:physical-read — основа: физическая чистка удаляет значения всех слоёв
          .prepare(
            'SELECT DISTINCT owner_type, owner_id FROM property_values WHERE property_id = ? AND deleted = 0 -- layers:physical-read',
          )
          .all(propertyId)
      : ndb
          .prepare('SELECT DISTINCT owner_type, owner_id FROM property_values_v WHERE property_id = ?')
          .all(propertyId)
  ) as { owner_type: string; owner_id: string }[];
  const thoughtIds = values.filter((v) => v.owner_type === 'thought').map((v) => v.owner_id);
  const linkIds = values.filter((v) => v.owner_type === 'link').map((v) => v.owner_id);
  enforceLocks(ndb, 'thought', thoughtIds, actorUserId);
  if (linkIds.length === 0) {
    return;
  }
  enforceLocks(ndb, 'link', linkIds, actorUserId);
  const endpoints = (
    base
      ? ndb
          // layers:physical-read — концы рёбер всех слоёв, чьи значения уносит каскад
          .prepare(
            `SELECT DISTINCT l.source_id, l.target_id FROM property_values pv -- layers:physical-read
               JOIN links l ON l.id = pv.owner_id -- layers:physical-read
              WHERE pv.property_id = ? AND pv.deleted = 0 AND pv.owner_type = 'link'`,
          )
          .all(propertyId)
      : ndb
          .prepare(
            `SELECT DISTINCT l.source_id, l.target_id FROM property_values_v pv
               JOIN links_v l ON l.id = pv.owner_id
              WHERE pv.property_id = ? AND pv.owner_type = 'link'`,
          )
          .all(propertyId)
  ) as { source_id: string; target_id: string }[];
  enforceLocks(
    ndb,
    'thought',
    endpoints.flatMap((e) => [e.source_id, e.target_id]),
    actorUserId,
  );
}

/**
 * Удалить одну сущность онтологии. Семантика соответствует REST-роутам:
 *   * DELETE /thought-types/:id (`thought-type-service.deleteThoughtType`)
 *   * DELETE /link-types/:id (`link-type-service.deleteLinkType`)
 *   * DELETE /properties/:id — каскад + привязки
 *   * DELETE …/types/:id/properties/:propertyId — отдельная привязка
 *
 * Дополнительно перед удалением проверяется занятость в `type_roles`
 * сети (если передан `networkRoles` — словарь `role → type_id`).
 */
export function deleteOntologyEntity(
  ndb: NetworkDb,
  params: OntologyDeleteParams,
  actorUserId: string,
  networkRoles: Record<string, string | null> = {},
): OntologyDeleteResult {
  if (!isKind(params.kind)) {
    throw new EtnError('VALIDATION_ERROR', `invalid kind: ${String(params.kind)}`, {
      field: 'kind',
      allowed: ['thought_type', 'link_type', 'property', 'type_property'] as const,
    });
  }
  const force = params.force === true;
  // Поддерево типа мысли (ошибка d4802371): с `force` тип уносится вместе со
  // всеми потомками, поэтому и счётчики использования, и защита ролей считаются
  // по ВСЕМУ поддереву, а не только по запрошенному типу.
  const typeIds =
    params.kind === 'thought_type' ? subtreeIds(ndb, 'thought_types', params.id) : [params.id];
  const usage = collectUsage(ndb, params.kind, params.id);

  // Защита ролевых типов — даже с force. Проверяются все типы поддерева: роль
  // на дочернем типе так же не должна потеряться (ошибка d4802371).
  if (params.kind === 'thought_type' || params.kind === 'link_type') {
    assertTypesFreeOfRoles(networkRoles, params.kind, typeIds);
  }
  // Защита `type_view` (задача c1fa71d4): отбор не может быть занят в роли
  // сети (роли — это типы), отдельная проверка не нужна.

  // Захват цели — ДО pre-check использования (f8d55c19, остаток 4ba7e788,
  // п.8): занятый И захваченный объект отвечает `LOCKED` с держателем, как в
  // REST `DELETE /properties/:id`, а не `VALIDATION_ERROR` «in use». Без этой
  // проверки pre-check ниже срабатывал раньше транзакционного `enforceLock`
  // (`deleteNetworkProperty` / `deleteThoughtType` / `deleteLinkType`).
  if (params.kind === 'property') {
    enforceLock(ndb, 'property', params.id, actorUserId);
  } else if (params.kind === 'thought_type') {
    // Тип мысли: захват корня и потомков поддерева — как в `deleteThoughtType`.
    enforceLocks(ndb, 'thought_type', typeIds, actorUserId);
  } else if (params.kind === 'link_type') {
    enforceLock(ndb, 'link_type', params.id, actorUserId);
  }

  // Без force — отвергаем на любом использовании. `type_view` не имеет
  // использований (нет мыслей/связей/привязок, ссылающихся на отбор), так
  // что для него ветка force-блока тривиальна.
  if (!force) {
    const hasUsage =
      (usage.thoughts_count ?? 0) > 0 ||
      (usage.links_count ?? 0) > 0 ||
      (usage.type_properties_count ?? 0) > 0 ||
      (usage.property_values_count ?? 0) > 0;
    if (hasUsage) {
      throw new EtnError(
        'VALIDATION_ERROR',
        `${params.kind} ${params.id} is in use; pass force=true for a cascade.`,
        buildUsageDetails(params.kind, params.id, usage),
      );
    }
  }

  ndb.transaction(() => {
    switch (params.kind) {
      case 'thought_type': {
        // Единая точка удаления типа (0.14.1, ошибка 1242f78d): каскад
        // отборов и снапшоты ДО удаления — общая с REST DELETE. Прежде каскад
        // жил только здесь и выполнялся ПОСЛЕ удаления типа, поэтому
        // `listThoughtTypeViewsByType` возвращал пусто, а события каскада не
        // эмитились. Отборы не переживают удаление владеющего типа даже без
        // `force` (тип-то уже удалён/скрыт в слое).
        const deleted = deleteThoughtTypeWithViews(ndb, params.id, undefined, {
          force,
          actorUserId,
        });
        usage.type_views_count = deleted.views.length;
        break;
      }
      case 'link_type': {
        // 0.8.1 / ошибка 117a999a: тип связи живёт в паре со своим
        // свойством-связью. Удаляем пару вместе с типом, но только если
        // свойство свободно: привязки к типам (кроме привязок самого типа,
        // которые снимает deleteLinkType) — отказ с подсказкой. Счётчика
        // `property_values` у пары нет: значения link-свойства живут
        // рёбрами, а не в таблице значений (их судьбу решает deleteLinkType).
        // Живые рёбра типа — существующая семантика deleteLinkType:
        // без `force` отказ, с `force` обнуление `type_id`.
        //
        // Ошибка 3537f1c2: рёбра не удаляются — они теряют `type_id` и
        // становятся структурными. Число таких рёбер считаем ДО удаления
        // (после `deleteLinkType` в `links_v` их уже не найти) и тем же
        // хелпером, что REST `DELETE /properties/:id`: фильтры REST — только
        // живые рёбра. Значение отдаём всегда, включая 0; `links_count` из
        // `collectUsage` считает шире (корзина и неактивные) и его не
        // подменяет.
        usage.links_becoming_structural = countLinksBecomingStructural(ndb, params.id);
        const pair = getLinkPropertyByLinkTypeId(ndb, params.id);
        if (pair !== null) {
          const foreignBindings = (
            ndb
              .prepare(
                `SELECT COUNT(*) AS c FROM type_properties_v
                  WHERE property_id = ?
                    AND NOT (owner_type = 'link_type' AND owner_id = ?)`,
              )
              .get(pair.id, params.id) as { c: number }
          ).c;
          if (foreignBindings > 0) {
            throw new EtnError(
              'VALIDATION_ERROR',
              'the link type has a paired link property bound to types; unbind it or delete the property first',
              {
                entity: 'link_type',
                id: params.id,
                property_id: pair.id,
                type_properties_count: foreignBindings,
              },
            );
          }
        }
        deleteLinkType(ndb, params.id, undefined, { force, actorUserId });
        // Пара удаляется после типа: deleteNetworkProperty не найдёт тип и не
        // станет повторно каскадить рёбра, а сам снесёт строку реестра слоевым
        // удалением. Порядок сохраняет атомарность (одна транзакция).
        if (pair !== null) deleteNetworkProperty(ndb, pair.id, { actorUserId });
        break;
      }
      case 'property': {
        // Чужой захват свойства запрещает его удаление в обеих ветках
        // (основа и рабочий слой), в т.ч. для скалярного значения без
        // deleteNetworkProperty (f8d55c19).
        enforceLock(ndb, 'property', params.id, actorUserId);
        const current = getNetworkProperty(ndb, params.id);
        if (current === null) {
          // Ошибка b49e7690: повторный delete отсутствующей сущности даёт
          // `NOT_FOUND` у всех пяти видов — единый контракт с гайдом и с REST
          // `DELETE /properties/:id` (`deleteNetworkProperty`). Прежде эта
          // ветка молча возвращала `deleted: true` при `current === null`.
          throw new EtnError('NOT_FOUND', `property ${params.id} not found`, {
            entity: 'property',
            id: params.id,
          });
        }
        // Захват типов с привязками свойства и (при force) мыслей/связей со
        // значениями — до любых изменений (f8d55c19).
        enforcePropertyCascadeLocks(ndb, params.id, force, actorUserId);
        if (isBaseContext(ndb)) {
          // Основа: широкая физическая чистка по `property_id` (снимает и
          // слойные строки — сирот не остаётся), затем строка реестра.
          // MCP-семантика `force`.
          if (force) {
            ndb
              // layers:physical-write — базовая ветка слоёного удаления
              .prepare("DELETE FROM property_values WHERE property_id = ?")
              .run(params.id);
          }
          // layers:physical-write — базовая ветка слоёного удаления
          ndb.prepare("DELETE FROM type_properties WHERE property_id = ?").run(params.id);
        } else {
          // Рабочий слой (ошибка 81184542): только надгробия по ВИДИМЫМ
          // строкам — физическая чистка выметала базовые привязки и значения
          // основы, а строка реестра искалась по `layer_id` и не находилась
          // (тихий no-op при `deleted: true`). 13-layers.md §5.2.
          const bindingIds = (
            ndb.prepare('SELECT id FROM type_properties_v WHERE property_id = ?').all(params.id) as {
              id: string;
            }[]
          ).map((row) => row.id);
          for (const bindingId of bindingIds) {
            deleteTypeProperty(ndb, bindingId, actorUserId);
          }
          if (force) {
            const valueIds = (
              ndb
                .prepare('SELECT id FROM property_values_v WHERE property_id = ?')
                .all(params.id) as { id: string }[]
            ).map((row) => row.id);
            for (const valueId of valueIds) {
              deleteRowLayered(ndb, 'property_values', valueId);
            }
          }
        }
        // Ошибка 937b4d81: свойство-связь и его тип связи — один жизненный
        // цикл (требование 09f692ff). Для свойства-связи идём тем же путём,
        // что REST `DELETE /properties/:id`: `deleteNetworkProperty` удаляет
        // и парный `link_type`, рёбра теряют `type_id` и становятся
        // структурными, а число живых таких рёбер возвращается в
        // `links_becoming_structural`. Каскад выше обязателен: занятое
        // свойство `deleteNetworkProperty` отвергает (`DUPLICATE`).
        // В основе каскад физический, в рабочем слое — надгробия: оба вида
        // значения (скаляр и связь) идут одним путём слоевой семантики.
        // (Отсутствующее свойство сюда не доходит: выше — NOT_FOUND.)
        if (current.value_type === 'link') {
          const removed = deleteNetworkProperty(ndb, params.id, { actorUserId });
          if (removed.links_becoming_structural !== null) {
            usage.links_becoming_structural = removed.links_becoming_structural;
          }
        } else {
          deleteRowLayered(ndb, 'properties', params.id);
        }
        break;
      }
      case 'type_property': {
        deleteTypeProperty(ndb, params.id, actorUserId);
        break;
      }
      case 'type_view': {
        // `deleteThoughtTypeView` сам делает pre-check через `getViewOrThrow`:
        // отсутствующий отбор — `NOT_FOUND`, как у остальных видов и в REST
        // (единый контракт повтора, ошибка b49e7690).
        deleteThoughtTypeView(ndb, params.id);
        break;
      }
    }
  });

  // Защита HOME: после каскада проверим, что у HOME-мысли `type_id`
  // остался NULL (теоретически и так, потому что HOME не имеет типа, но
  // дополнительная проверка — гарантия для спеки).
  if (params.kind === 'thought_type' && force) {
    const rootId = getRootTypeId(ndb, 'thought_types');
    if (rootId !== null) {
      const homeRow = ndb
        // layers:physical-read — нам нужен именно базовый HOME (один на сеть),
        // независимо от послойных теней.
        .prepare("SELECT id, type_id FROM thoughts WHERE is_root = 1 LIMIT 1") // layers:physical-read
        .get() as { id: string; type_id: string | null } | undefined;
      if (homeRow !== undefined && homeRow.type_id !== null && homeRow.type_id !== rootId) {
        // Должно быть невозможно (HOME имеет только `is_root = 1`, но
        // защита от regression).
        const now = new Date().toISOString();
        // layers:physical-write — защитный инвариант HOME: собственная строка основы
        ndb
          .prepare('UPDATE thoughts SET type_id = NULL, content_changed_at = ? WHERE id = ?')
          .run(now, homeRow.id);
      }
    }
  }

  return {
    deleted: true,
    affected_counts: usage,
  };
}

/** Собрать счётчики использования для данного вида сущности. */
function collectUsage(
  ndb: NetworkDb,
  kind: OntologyDeleteKind,
  id: string,
): OntologyDeleteUsage {
  switch (kind) {
    case 'thought_type': {
      // Ошибка d4802371: счётчики — по всему поддереву, ведь `force` уносит его
      // целиком. `children_count`/`cascade_types_count` описывают размер
      // каскада; для типа-листа они равны 0 и 1, прежние счётчики не меняются.
      const ids = subtreeIds(ndb, 'thought_types', id);
      let thoughts = 0;
      let bindings = 0;
      let typeViews = 0;
      for (const typeId of ids) {
        thoughts += (
          ndb.prepare('SELECT COUNT(*) AS c FROM thoughts_v WHERE type_id = ?').get(typeId) as {
            c: number;
          }
        ).c;
        bindings += countTypeProperties(ndb, 'thought_type', typeId);
        typeViews += (
          ndb
            .prepare('SELECT COUNT(*) AS c FROM thought_type_views_v WHERE thought_type_id = ?')
            .get(typeId) as { c: number }
        ).c;
      }
      return {
        thoughts_count: thoughts,
        type_properties_count: bindings,
        type_views_count: typeViews,
        children_count: ids.length - 1,
        cascade_types_count: ids.length,
      };
    }
    case 'link_type': {
      const links = (
        ndb.prepare('SELECT COUNT(*) AS c FROM links_v WHERE type_id = ?').get(id) as {
          c: number;
        }
      ).c;
      return { links_count: links, type_properties_count: countTypeProperties(ndb, 'link_type', id) };
    }
    case 'property': {
      const valuesCount = (
        ndb.prepare('SELECT COUNT(*) AS c FROM property_values_v WHERE property_id = ?').get(id) as {
          c: number;
        }
      ).c;
      const tpCount = (
        ndb.prepare('SELECT COUNT(*) AS c FROM type_properties_v WHERE property_id = ?').get(id) as {
          c: number;
        }
      ).c;
      return { property_values_count: valuesCount, type_properties_count: tpCount };
    }
    case 'type_property': {
      return {};
    }
    case 'type_view': {
      // `type_view` сам по себе не имеет использований: нет мыслей, ссылок
      // или свойств, привязанных к отбору. Повторный delete отсутствующего
      // отбора даёт `NOT_FOUND` — общий контракт пяти видов (b49e7690).
      return {};
    }
  }
}

function countTypeProperties(
  ndb: NetworkDb,
  ownerType: 'thought_type' | 'link_type',
  ownerId: string,
): number {
  return (
    ndb
      .prepare('SELECT COUNT(*) AS c FROM type_properties_v WHERE owner_type = ? AND owner_id = ?')
      .get(ownerType, ownerId) as { c: number }
  ).c;
}
