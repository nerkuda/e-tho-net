/**
 * Переходы в экран «Дневник» из нижних слоёв (`editor/`, `lib/`) — ленивый
 * импорт экрана: статический замкнул бы цикл `editor → chronicle → editor`.
 *
 * Модуль-посредник держит направление зависимостей: `editor/` не импортирует
 * `screens/chronicle/` (сторож `guard-record-title`), а навигационные входы
 * экрана достаются по требованию — тот же приём, что у команд
 * `lib/panel-commands.ts`. Второй реализации перехода нет: вызываются
 * публичные входы `screens/chronicle/chronicle.ts`.
 */

import type { ChronicleRecordRef } from '../screens/chronicle/chronicle.js';

/** Открыть «Дневник» на конкретной записи (календарь + текущая запись). */
export async function openChronicleRecord(record: ChronicleRecordRef): Promise<void> {
  const { openChronicleRecord: open } = await import('../screens/chronicle/chronicle.js');
  await open(record);
}

/** Открыть «Дневник» на конкретном локальном дне (период ленты — эти сутки). */
export async function openChronicleDay(day: string): Promise<void> {
  const { openChronicleDay: open } = await import('../screens/chronicle/chronicle.js');
  await open(day);
}

/** Открыть мысль датового факта в редакторе (вкладка «Дневник» её владельца). */
export async function openChronicleThought(thoughtId: string): Promise<void> {
  const { openChronicleThought: open } = await import('../screens/chronicle/chronicle.js');
  await open(thoughtId);
}
