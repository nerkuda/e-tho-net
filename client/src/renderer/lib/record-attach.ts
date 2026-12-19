/**
 * Привязка мыслей к дневниковой записи — общий путь «+ мысль», перетаскивания
 * облачка и команд вставки мысли из текста записи (требование `d6361b9c`).
 *
 * Модуль переехал из экрана `screens/chronicle/chronicle.ts` в нижний слой
 * (0.17.2, задача `c410ab3c`, круг 2): та же операция нужна вкладке «Дневник»
 * редактора, а `editor/` не импортирует `screens/` (сторож
 * `guard-record-title`). Экранный слой остаётся владельцем отрисовки: свежий
 * DOM ленты после привязки заказывается зарегистрированным обновлением
 * ({@link registerRecordAttachRefresh}); если лента не смонтирована, хватает
 * инвалидации ключа — при следующем открытии она перечитает записи.
 */

import { errText } from './dom.js';
import { etn } from './etn.js';
import { t } from './i18n.js';
import { queryKeys } from './live/query-keys.js';
import { invalidateQueries } from './live/query-registry.js';
import { notice } from './notice.js';

/** Обновление ленты «Дневника» после привязки — регистрирует экран. */
type RecordAttachRefresh = () => Promise<void>;

let feedRefresh: RecordAttachRefresh | null = null;

/**
 * Экран «Дневник» регистрирует обновление ленты (свежий DOM сразу после
 * локальной мутации). `null` — снять регистрацию.
 */
export function registerRecordAttachRefresh(refresh: RecordAttachRefresh | null): void {
  feedRefresh = refresh;
}

/**
 * Привязать мысли к дневниковой записи (слот мыслей записи) — общий путь
 * «+ мысль», перетаскивания облачка и команд вставки мысли из текста записи
 * (требование `d6361b9c`). Уже привязанные цели пропускаются — повтор
 * идемпотентен. Привязка НЕ меняет позицию записи в ленте: сортировка — только
 * по дате/времени (требование `c6ddc1ea`), прокрутка к записи не требуется.
 * Ошибка чтения/записи показывается тостом и не отклоняет промис: вызывающие
 * команды не должны падать из-за привязки.
 */
export async function attachThoughtsToRecord(
  networkId: string,
  rowId: string,
  thoughtIds: readonly string[],
): Promise<void> {
  if (thoughtIds.length === 0) return;
  try {
    const fresh = await etn.comments.get(networkId, rowId);
    let version = fresh.version;
    let attached = 0;
    for (const id of thoughtIds) {
      if (fresh.targets.some((tg) => tg.owner_type === 'thought' && tg.owner_id === id)) continue;
      const updated = await etn.comments.addTarget(networkId, rowId, 'thought', id, version);
      version = updated.version;
      attached += 1;
    }
    if (attached === 0) notice(t('diary.alreadyAttached'), 'info');
    // Локальная мутация — через слой: гасим ключ ленты и ДОЖИДАЕМСЯ свежего
    // DOM, если экран ленты сейчас смонтирован (снятый отложенный перезапрос —
    // `refreshFeedAndCalendar`).
    invalidateQueries(queryKeys.chronicleFeedAll());
    await feedRefresh?.();
  } catch (err) {
    notice(t('diary.attachFailed', [errText(err)]), 'error');
  }
}
