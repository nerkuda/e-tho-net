/**
 * HOME-мысль сети как настройка существующей сети (задача 1013b281, версия
 * 0.17.2, требование `7de2f3e0`).
 *
 * При создании сети HOME сеется вместе с ней (`network-service.ts`), но у
 * сетей, созданных раньше, HOME нет, и назначить её было нечем. Здесь живёт
 * доменная операция назначения: одна транзакция снимает `is_root`/
 * `is_protected` с прежней HOME и ставит новой.
 *
 * **Признаки HOME — инфраструктурные, а не контент.** `is_root`/
 * `is_protected` не входят в `ThoughtUpdateInput`, слоем не переопределяются
 * и не участвуют в послойном diff. Запись — физическая (`layers:physical-write`):
 * строка основы и строки мысли во всех слоях получают одно и то же значение,
 * поэтому `thoughts_v` показывает признаки HOME одинаково в любой слоёвой
 * сессии, а слияние слоя (оно копирует признаки вместе с остальными колонками)
 * не может «потереть» HOME устаревшей тенью. Версия и `updated_at` при этом НЕ меняются:
 * назначение HOME не редактирование мысли (иначе у всех слоёв с тенью этой
 * мысли возник бы конфликт `base_version`, а мысль всплыла бы в «недавних»).
 * След изменения — строка `audit_log` и событие `network.updated`, их пишут
 * фасады через общий `updateNetwork`.
 *
 * Модуль не открывает соединения: вызывающий передаёт `NetworkDb` (для
 * пользовательской операции — в контексте основы, `network-service.ts`
 * открывает его по `BASE_LAYER_ID`), поэтому чтение-проверка цели смотрит
 * именно строку основы, а не слоевую тень.
 */

import { BASE_LAYER_ID, EtnError } from '@etn/shared';

import type { NetworkDb } from '../db/network-db.js';
import { enforceLocks } from './lock-service.js';
import { getHomeThoughtId } from './network-structure-service.js';

/** Итог назначения HOME: прежняя мысль-вход и новая. */
export interface AssignHomeThoughtResult {
  /** Прежняя HOME (`is_root = 1`) или `null`, если её не было. */
  previous_home_thought_id: string | null;
  /** Назначенная HOME — всегда запрошенная мысль. */
  home_thought_id: string;
  /** Запрошенная мысль уже была HOME: ничего не изменилось. */
  unchanged: boolean;
}

/** Строка цели в основе: для проверки и для решения о no-op. */
interface HomeTargetRow {
  id: string;
  active: number;
  marked_for_deletion: number;
  is_root: number;
  is_protected: number;
}

/**
 * Строка мысли в ОСНОВЕ сети или `undefined`. HOME — свойство сети, а не слоя
 * (требование `7de2f3e0`): мысль, существующая только в слоевой тени, HOME
 * стать не может — другие слои её не увидят.
 */
function readBaseThought(ndb: NetworkDb, thoughtId: string): HomeTargetRow | undefined {
  return ndb
    .prepare(
      `SELECT id, active, marked_for_deletion, is_root, is_protected
         FROM thoughts -- layers:physical-read — HOME живёт в основе, тень слоя не переопределяет
        WHERE id = ? AND layer_id = ? AND deleted = 0
        LIMIT 1`,
    )
    .get(thoughtId, BASE_LAYER_ID) as HomeTargetRow | undefined;
}

/**
 * Записать признаки HOME во все физические строки мысли (основа и все слои) —
 * см. шапку файла. Версия и `updated_at` не трогаются осознанно.
 */
function writeHomeFlags(ndb: NetworkDb, thoughtId: string, isHome: boolean): void {
  const flag = isHome ? 1 : 0;
  // layers:physical-write — признаки HOME обязаны совпадать во всех слоях
  ndb
    .prepare('UPDATE thoughts SET is_root = ?, is_protected = ? WHERE id = ?')
    .run(flag, flag, thoughtId);
}

/**
 * Снять признаки HOME со всех мыслей, кроме указанной. Норма — ровно одна
 * HOME, но аномалия «два корня» устраняется этой же операцией: базовый HOME
 * побеждает все остальные.
 */
function clearOtherHomes(ndb: NetworkDb, keepThoughtId: string): void {
  // layers:physical-write — «в сети ровно одна HOME»: чистим все слои
  ndb
    .prepare('UPDATE thoughts SET is_root = 0, is_protected = 0 WHERE is_root = 1 AND id <> ?')
    .run(keepThoughtId);
}

/**
 * Есть ли живой корень, кроме указанной мысли. Норма — ровно одна HOME, но
 * аномалия «два корня» устраняется ЛЮБОЙ операцией назначения, включая
 * повторную: иначе повтор текущей HOME оставлял бы в сети два входа.
 */
function hasOtherHomes(ndb: NetworkDb, keepThoughtId: string): boolean {
  // layers:physical-read — лишний корень ищется во всех слоях: признаки HOME
  // снимаются физически во всех строках мысли.
  return (
    ndb
      .prepare(
        `SELECT 1 AS found FROM thoughts -- layers:physical-read — аномалия «два корня»
          WHERE is_root = 1 AND deleted = 0 AND id <> ?
          LIMIT 1`,
      )
      .get(keepThoughtId) !== undefined
  );
}

/**
 * Назначить HOME существующей сети (требование `7de2f3e0`).
 *
 * Проверки: мысль существует в основе этой сети (`NOT_FOUND`), активна и не
 * помечена на удаление (`VALIDATION_ERROR`, `details.reason` — `inactive` /
 * `trashed`). Захват мыслей, чьи признаки HOME изменятся (прежняя, новая и
 * лишние корни аномалии), проверяется до записи (требование f8d55c19):
 * изменение признаков HOME — изменение мысли, чужой захват — `LOCKED` с
 * держателем и ничего не изменено; свой захват не блокирует. Повторное
 * назначение той же мысли — no-op (`unchanged: true`, ни одной записи), но
 * инвариант «ровно одна HOME» проверяется и здесь: лишний корень (аномалия)
 * вычищается даже при повторе.
 *
 * Вызывающий передаёт соединение в контексте ОСНОВЫ: транзакция должна видеть
 * строку основы, а не тень слоя.
 */
export function assignHomeThought(
  ndb: NetworkDb,
  thoughtId: string,
  actorUserId: string | null = null,
): AssignHomeThoughtResult {
  if (typeof thoughtId !== 'string' || thoughtId.trim() === '') {
    throw new EtnError(
      'VALIDATION_ERROR',
      'home_thought_id must be a non-empty thought id.',
      { field: 'home_thought_id', value: thoughtId },
    );
  }
  const target = readBaseThought(ndb, thoughtId);
  if (target === undefined) {
    throw new EtnError(
      'NOT_FOUND',
      `Thought ${thoughtId} not found in the network's base layer.`,
      { entity: 'thought', id: thoughtId },
    );
  }
  if (target.active !== 1) {
    throw new EtnError(
      'VALIDATION_ERROR',
      'home_thought_id must reference an active thought.',
      { field: 'home_thought_id', value: thoughtId, reason: 'inactive' },
    );
  }
  if (target.marked_for_deletion === 1) {
    throw new EtnError(
      'VALIDATION_ERROR',
      'home_thought_id must reference a thought that is not marked for deletion.',
      { field: 'home_thought_id', value: thoughtId, reason: 'trashed' },
    );
  }

  return ndb.transaction((): AssignHomeThoughtResult => {
    const previous = getHomeThoughtId(ndb);
    // Захват мыслей, чьи признаки HOME изменятся (прежняя, новая и лишние
    // корни аномалии), — до любой записи (f8d55c19): смена HOME — изменение
    // мысли, чужой захват — LOCKED с держателем.
    const touched = new Set<string>([thoughtId]);
    if (previous !== null) touched.add(previous);
    const roots = ndb
      .prepare(
        `SELECT DISTINCT id FROM thoughts -- layers:physical-read — признаки HOME пишутся физически во всех слоях
          WHERE is_root = 1`,
      )
      .all() as { id: string }[];
    for (const row of roots) touched.add(row.id);
    enforceLocks(ndb, 'thought', [...touched], actorUserId);
    const unchanged = previous === thoughtId && target.is_root === 1 && target.is_protected === 1;
    if (unchanged) {
      // Повтор сам по себе — no-op (ни записи, ни события), но заявленный
      // инвариант обязан выполняться: лишний корень вычищается и здесь.
      if (hasOtherHomes(ndb, thoughtId)) {
        clearOtherHomes(ndb, thoughtId);
        writeHomeFlags(ndb, thoughtId, true);
      }
      return { previous_home_thought_id: previous, home_thought_id: thoughtId, unchanged: true };
    }
    clearOtherHomes(ndb, thoughtId);
    writeHomeFlags(ndb, thoughtId, true);
    return { previous_home_thought_id: previous, home_thought_id: thoughtId, unchanged: false };
  });
}

/**
 * Восстановить HOME при импорте `.etnx` (задача 1013b281, формат: поле
 * `home_thought_id`). В отличие от пользовательского назначения это восстановление
 * снапшота: активность/корзина цели не проверяются (импорт переносит мысль как
 * есть, в том числе помеченную на удаление), проверяется только существование
 * строки.
 *
 * @returns `true` — признаки HOME записаны; `false` — мысли в сети нет
 *   (например, её пропустила политика коллизий), манифест не применён к HOME.
 */
export function restoreHomeThought(ndb: NetworkDb, thoughtId: string): boolean {
  if (readBaseThought(ndb, thoughtId) === undefined) {
    return false;
  }
  ndb.transaction(() => {
    clearOtherHomes(ndb, thoughtId);
    writeHomeFlags(ndb, thoughtId, true);
  });
  return true;
}
