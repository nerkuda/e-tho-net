/**
 * «Удерживающие слои» для проверки физического удаления (S2,
 * docs/02-data-model.md §3.1.2 п.2–3, docs/13-layers.md §6.3).
 *
 * После снятия SQL-FK между сущностями (логический `id` больше не уникален)
 * физическое удаление мысли/связи из корзины обязано смотреть в теневые
 * строки **всех** слоёв сети: надгробие (`deleted = 1`) в слое означает
 * «слой тоже хочет удалить» и не удерживает, а живая (`deleted = 0`) теневая
 * строка — удерживает: физическое удаление вырвало бы землю из-под неё.
 *
 * Для мысли удерживающими являются и теневые строки **связей**, у которых она
 * — конец (13-layers.md §6.3): связь, перекрытая в слое, не должна превращаться
 * в висячую ссылку.
 *
 * Контекст текущего слоя соединения (S11, «проверка из рабочего слоя»):
 * теневая строка **самого** текущего слоя — это и есть проверяемая строка,
 * поэтому она из удержаний исключается (иначе мысль, созданная в слое,
 * блокировала бы сама себя); а живая строка **основы** удерживает — «удалить
 * совсем» в слое можно только то, чего в основе нет, иначе удаление не
 * физическое (надгробие), а эффект «пропало из основы» появится лишь после
 * слияния — для пользователя это обман. Такая проверка возвращает основу
 * элементом списка `{ id: BASE_LAYER_ID, title: 'Основа' }`.
 *
 * **Служебные (резервные) слои не удерживают** (ошибка 1d0620a8, §8.2). Резерв
 * слияния (`is_service = 1`) — техническая копия для отката: `mergeLayer` перед
 * реплеем кладёт в него `copyRowToLayer` строки-«победители» из целевой цепочки
 * (что именно слияние перезапишет или удалит), дословно. Своих живых правок в
 * резерве нет — он зеркалит до-слиянийное состояние основы, поэтому не означает
 * «другой слой тоже хочет эту сущность». Физическое удаление (`DELETE FROM
 * <table> WHERE id = ?`) сносит теневые строки всех слоёв, включая резервные,
 * так что удержание резерва ничего бы не спасло, лишь навсегда запирало purge
 * после любого перезаписывающего слияния. Откат слияния, вернувший бы сознательно
 * вычищенную пользователем сущность, смысла не имеет — исключаем `is_service`.
 */

import { BASE_LAYER_ID, type HoldingLayerRef } from '@etn/shared';

import type { NetworkDb } from '../db/network-db.js';
import { existsInBaseLayer, isBaseContext } from '../db/layer-write.js';

/** Заголовок основы фиксирован спецификацией (13-layers.md §2.2). */
const BASE_LAYER_TITLE = 'Основа';

/**
 * Живые теневые строки-удержания во всех не-основных, **не-служебных** слоях,
 * кроме текущего слоя соединения (его собственная тень — и есть проверяемая
 * строка). Резервы слияния (`is_service = 1`) удерживающими не считаются —
 * обоснование в шапке модуля (ошибка 1d0620a8).
 */
function otherHoldingLayers(
  ndb: NetworkDb,
  holdersQuery: string,
  params: unknown[],
): HoldingLayerRef[] {
  return ndb
    .prepare(
      `SELECT l.id, l.title
       FROM layers l
       WHERE l.is_base = 0 AND l.is_service = 0 AND l.id <> ? AND l.id IN (
       ${holdersQuery}
       )
       ORDER BY l.created_at, l.id`,
    )
    .all(ndb.layerId, ...params) as HoldingLayerRef[];
}

/**
 * Layers holding a **thought** back from physical deletion: every non-base
 * layer other than the connection's own with a live (`deleted = 0`) shadow row
 * of the thought itself or of a link where the thought is an endpoint, plus —
 * in a working-layer context — the base layer when the thought still has a live
 * row there (the deletion would be a tombstone, not a real delete). Ordered by
 * layer creation time so the caller's list is stable; the base entry goes first.
 */
export function listThoughtHoldingLayers(ndb: NetworkDb, thoughtId: string): HoldingLayerRef[] {
  const holding = otherHoldingLayers(
    ndb,
    `SELECT layer_id FROM thoughts WHERE id = ? AND deleted = 0 -- layers:physical-read
     UNION
     SELECT layer_id FROM links WHERE (source_id = ? OR target_id = ?) AND deleted = 0 -- layers:physical-read`,
    [thoughtId, thoughtId, thoughtId],
  );
  if (!isBaseContext(ndb) && existsInBaseLayer(ndb, 'thoughts', thoughtId)) {
    holding.unshift({ id: BASE_LAYER_ID, title: BASE_LAYER_TITLE });
  }
  return holding;
}

/**
 * Layers holding a **link** back from physical deletion: every non-base layer
 * other than the connection's own with a live (`deleted = 0`) shadow row of the
 * link itself, plus — in a working-layer context — the base layer when the link
 * still has a live row there. (Для связей «использование в свойствах» не бывает
 * — 02-data-model.md §3.1.2.)
 */
export function listLinkHoldingLayers(ndb: NetworkDb, linkId: string): HoldingLayerRef[] {
  const holding = otherHoldingLayers(
    ndb,
    `SELECT layer_id FROM links WHERE id = ? AND deleted = 0 -- layers:physical-read`,
    [linkId],
  );
  if (!isBaseContext(ndb) && existsInBaseLayer(ndb, 'links', linkId)) {
    holding.unshift({ id: BASE_LAYER_ID, title: BASE_LAYER_TITLE });
  }
  return holding;
}

/**
 * Рабочие слои-потомки ТЕКУЩЕГО слоя, держащие живую тень ребра — запись,
 * меняющую его концы в текущем слое (S14: надгробие старого id + вставка под
 * новым), при таком состоянии обязана быть отвергнута 409 с этим списком
 * (требование `b2eefbfb`, ревизия 14.12.2026): надгробие в текущем слое
 * оставило бы потомка с живой строкой, ссылающейся на удалённый предок, и
 * следующий merge воскресил бы старую связь.
 *
 * Отличие от {@link listLinkHoldingLayers} сознательное: там вопрос «можно ли
 * физически удалить строку», и основа/иные слои — часть ответа; здесь вопрос
 * «кто увидит надгробие предка», поэтому в списке ТОЛЬКО собственные потомки
 * текущего слоя (`layers.parent_id` рекурсивно), без основы, самого текущего
 * слоя и соседних веток — иначе в рабочем слое выходил бы ложный 409.
 *
 * Служебные (резервные) слои слияния (`is_service = 1`) не считаются — у них
 * нет собственных живых правок (ошибка 1d0620a8, §8.2). Корзинная строка
 * потомка (`marked_for_deletion = 1`, `deleted = 0`) держит так же, как живая:
 * после merge она вернулась бы в основу как ребро в корзине, но всё равно
 * адресовала бы удалённую строку. В контексте основы стражи нет — возвращается
 * пустой список (в основе смена концов — обычный UPDATE с тем же id).
 */
export function listLinkChildHoldingLayers(ndb: NetworkDb, linkId: string): HoldingLayerRef[] {
  if (isBaseContext(ndb)) return [];
  return ndb
    .prepare(
      `WITH RECURSIVE subtree(id) AS (
         SELECT id FROM layers WHERE parent_id = ?
         UNION
         SELECT l.id FROM layers l JOIN subtree s ON l.parent_id = s.id
       )
       SELECT l.id, l.title
         FROM layers l JOIN subtree s ON s.id = l.id
        WHERE l.is_service = 0
          AND EXISTS (SELECT 1 FROM links WHERE id = ? AND layer_id = l.id AND deleted = 0) -- layers:physical-read
        ORDER BY l.created_at, l.id`,
    )
    .all(ndb.layerId, linkId) as HoldingLayerRef[];
}

/**
 * Layers holding a **publication** back from physical deletion (0.11.1,
 * задача 8178e007; требование жизненного цикла 200b87be): удерживает живая
 * теневая строка самой публикации в ином слое; в рабочем слое — и живая
 * строка основы (удаление там было бы надгробием, а не физическим
 * удалением). Ссылки `[[#pub:]]` и состав полок не удерживают — остаются
 * висячими / подчищаются каскадом.
 */
export function listPublicationHoldingLayers(
  ndb: NetworkDb,
  publicationId: string,
): HoldingLayerRef[] {
  const holding = otherHoldingLayers(
    ndb,
    `SELECT layer_id FROM publications WHERE id = ? AND deleted = 0 -- layers:physical-read`,
    [publicationId],
  );
  if (!isBaseContext(ndb) && existsInBaseLayer(ndb, 'publications', publicationId)) {
    holding.unshift({ id: BASE_LAYER_ID, title: BASE_LAYER_TITLE });
  }
  return holding;
}

