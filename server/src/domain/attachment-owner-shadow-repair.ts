/**
 * Разовый ремонт теней владельцев вложений в неосновных слоях
 * (ошибка 30817bd2, следствие f9e2a5ec).
 *
 * **Дефект.** До фикса `f9e2a5ec` (`insertOwnership` → `materializeOwnerShadow`,
 * коммит `64ce5053`) владение вложением в рабочем слое записывалось без тени
 * владельца. Строки `attachment_owners` в неосновных слоях, созданные до фикса
 * (в том числе скопированные миграцией 050 с `layer_id` слоя вложения), остались
 * без строки владельца в СВОЁМ слое. `listLinkChildHoldingLayers` такого
 * держателя не видит: смена концов ребра в родителе проходит, merge оставляет
 * живое владение на мёртвом `link_id`, а `checkLayerIntegrity` даёт
 * `attachments owner missing → links`.
 *
 * **Форма ремонта — разовый проход при старте, не SQL-миграция.** Приём
 * материализации тени живёт в `materializeOwnerShadow` (копия строки-победителя
 * цепочки по `base_version`/`version`, правила `insertShadowCopy`) и требует
 * контекста слоя (`ndb.useLayer` + temp-представления `*_v`); SQL-миграция
 * заставила бы продублировать эту семантику. Свип — тот же приём, что
 * `sweepCommentHtml`/`sweepTaskProjection`: гейт версии в L1-настройках
 * `_system.db`, идемпотентность и повтор при сбое сети.
 *
 * **Границы (решения исполнителя, обоснование).**
 *   * Ремонтируются ТОЛЬКО рабочие неосновные слои (`is_base = 0 AND
 *     is_service = 0`). Служебные (резервные) слои — технические копии для
 *     отката слияния (§8.2, ошибка 1d0620a8): своих живых правок у них нет,
 *     проверки удержания и `checkLayerIntegrity` их не учитывают, а запись тени
 *     в резерв могла бы вернуться в основу при откате слияния.
 *   * Строки владения на УДАЛЁННЫХ владельцах не ремонтируются: владельца не
 *     видно из цепочки слоя (надгробие в нём самом или в предке, либо владелец
 *     в чужой ветке), и `materializeShadow` вернул бы `false`. Материализовать
 *     надгробную «тень» нельзя — это не тень живого владельца; такие остатки
 *     остаются видимыми нарушениями `checkLayerIntegrity` и решаются отдельной
 *     очисткой данных, а не ремонтом.
 *   * Живое владение, у которого тень УЖЕ есть в своём слое (в том числе
 *     надгробие — владелец удалён в этом слое), — не ремонтируется: это норма
 *     или уже принятое состояние слоя.
 *
 * Материализация идёт тем же помощником, что и запись владения, поэтому
 * обновляет `layers.last_activity_at` слоя (`touchLayerActivity`) — свип
 * разовый, метка активности отражает фактическую запись ремонта.
 */

import { ATTACHMENT_OWNER_TYPES, type AttachmentOwnerType } from '@etn/shared';

import type { Logger } from '../logger.js';
import { openNetworkDb, type NetworkDb } from '../db/network-db.js';
import type { SystemDb } from '../db/system-db.js';
import { attachmentOwnerShadowTable, materializeOwnerShadow } from './attachment-service.js';

/**
 * L1-настройка `_system.db`: разовый ремонт выполнен. Гейт не даёт гонять
 * осмотр всех слоёв всех сетей на каждом старте; смена значения пере-запустит
 * проход (как `md.render_version`/`tasks.projection_version`).
 */
export const ATTACHMENT_OWNER_SHADOW_REPAIR_SETTING = 'layers.attachment_owner_shadow_repair';

/** Версия ремонта: смена значения пере-запускает свип при следующем старте. */
export const ATTACHMENT_OWNER_SHADOW_REPAIR_VERSION = '1';

/** Итог осмотра одной сети. */
export interface AttachmentOwnerShadowRepairResult {
  /** Осмотрено рабочих неосновных слоёв. */
  layers: number;
  /** Живых пар (владелец) из `attachment_owners` этих слоёв. */
  owners: number;
  /** Материализовано теней этим проходом. */
  materialized: number;
  /** Владений, у которых строка владельца уже есть в своём слое. */
  existing: number;
  /** Владений, чей владелец не виден из цепочки слоя (не ремонтируются). */
  unresolved: number;
}

/**
 * Материализовать тень владельца для каждой живой строки владения в рабочих
 * неосновных слоях, где владелец виден из цепочки слоя, но своей строки в этом
 * слое нет. Идемпотентен: повторный проход ничего не добавляет.
 *
 * Контекст слоя соединения восстанавливается в `finally` — вызывающий (свип)
 * продолжает работать в основе.
 */
export function repairAttachmentOwnerShadows(ndb: NetworkDb): AttachmentOwnerShadowRepairResult {
  const result: AttachmentOwnerShadowRepairResult = {
    layers: 0,
    owners: 0,
    materialized: 0,
    existing: 0,
    unresolved: 0,
  };
  const originalLayer = ndb.layerId;
  // layers — физическая (не ветвимая) таблица; порядок обхода детерминирован
  // (глубина, создание, id), чтобы прогоны и логи были воспроизводимы.
  const layers = ndb
    .prepare(
      'SELECT id FROM layers WHERE is_base = 0 AND is_service = 0 ORDER BY depth, created_at, id',
    )
    .all() as Array<{ id: string }>;
  try {
    for (const layer of layers) {
      ndb.useLayer(layer.id);
      result.layers += 1;
      // layers:physical-read — ищется ВЛАДЕНИЕ СВОЕГО слоя, а не видимое из
      // цепочки: строка предка ремонта не требует, а представление скрыло бы
      // именно искомое состояние (живая строка слоя без строки владельца).
      const owners = ndb
        .prepare(
          `SELECT DISTINCT owner_type, owner_id FROM attachment_owners -- layers:physical-read
            WHERE layer_id = ? AND deleted = 0
            ORDER BY owner_type, owner_id`,
        )
        .all(layer.id) as Array<{ owner_type: string; owner_id: string }>;
      for (const owner of owners) {
        result.owners += 1;
        if (!(ATTACHMENT_OWNER_TYPES as readonly string[]).includes(owner.owner_type)) {
          // Неизвестный вид владельца — не наш ремонт (integrity считает его
          // нарушением); молча считать его публикацией нельзя.
          result.unresolved += 1;
          continue;
        }
        const ownerType = owner.owner_type as AttachmentOwnerType;
        const table = attachmentOwnerShadowTable(ownerType);
        // layers:physical-read — «своя строка владельца в этом слое» по
        // определению физическая: строка предка через `*_v` выглядела бы как своя.
        const own = ndb
          .prepare(
            `SELECT deleted FROM ${table} WHERE id = ? AND layer_id = ? LIMIT 1 -- layers:physical-read`,
          )
          .get(owner.owner_id, layer.id) as { deleted: number } | undefined;
        if (own !== undefined) {
          // Живая тень — норма; надгробие — владелец удалён в этом слое.
          result.existing += 1;
          continue;
        }
        if (materializeOwnerShadow(ndb, ownerType, owner.owner_id)) {
          result.materialized += 1;
        } else {
          result.unresolved += 1;
        }
      }
    }
  } finally {
    if (ndb.layerId !== originalLayer) ndb.useLayer(originalLayer);
  }
  return result;
}

/**
 * Стартовый свип: разово (по версии в настройках) прогнать ремонт по всем сетям
 * `_system.db`. Сбой сети не двигает версию — следующий старт повторит проход
 * (ремонт идемпотентен, уже отремонтированное пропустится по факту тени).
 * Соединения сетей не закрываются: они — процессные handles (`network-db.ts`).
 */
export function sweepAttachmentOwnerShadows(dataDir: string, systemDb: SystemDb, log: Logger): void {
  if (
    systemDb.getSetting(ATTACHMENT_OWNER_SHADOW_REPAIR_SETTING) ===
    ATTACHMENT_OWNER_SHADOW_REPAIR_VERSION
  ) {
    return;
  }
  let layers = 0;
  let materialized = 0;
  let failed = 0;
  for (const networkId of systemDb.listAllNetworkIds()) {
    try {
      const ndb = openNetworkDb(dataDir, networkId, log);
      const result = repairAttachmentOwnerShadows(ndb);
      layers += result.layers;
      materialized += result.materialized;
    } catch (err) {
      failed += 1;
      log.warn({ err, networkId }, 'attachment owner shadow sweep: network skipped');
    }
  }
  if (failed > 0) {
    log.warn(
      { failed, layers, materialized },
      'attachment owner shadow sweep incomplete: will retry on next start',
    );
    return;
  }
  systemDb.setSetting(
    ATTACHMENT_OWNER_SHADOW_REPAIR_SETTING,
    ATTACHMENT_OWNER_SHADOW_REPAIR_VERSION,
  );
  log.info(
    { layers, materialized, version: ATTACHMENT_OWNER_SHADOW_REPAIR_VERSION },
    'attachment owner shadow sweep complete',
  );
}
