/**
 * Общий строитель полезной нагрузки событий `thought.updated` и
 * `link.updated` (0.17.3, ошибка 046cd76a).
 *
 * Поля времени и автора правки берутся из записанной строки (DTO после
 * записи) — те же значения, что в DTO сущности и ответе REST этой же
 * операции. Все эмиттеры идут через этот модуль, чтобы поля нельзя было
 * забыть в отдельной ветке.
 */

import {
  EtnError,
  type Link,
  type LinkUpdateInput,
  type LinkUpdatedData,
  type Thought,
  type ThoughtUpdateInput,
  type ThoughtUpdatedData,
} from '@etn/shared';

/** Сущность со штампом последней правки из строки БД. */
interface StampedEntity {
  id: string;
  updated_at: string;
  updated_at_ms?: number;
  updated_by?: string;
}

/** Штамп последней правки строки, который несёт событие обновления. */
export interface UpdatedStamp {
  updated_at: string;
  updated_at_ms: number;
  updated_by: string;
}

/**
 * Извлечь штамп последней правки из записанной строки. Полная карточка
 * всегда заполняет `updated_at_ms` и `updated_by`; их отсутствие — признак
 * «облегчённого» DTO и повод не публиковать неполное событие.
 */
export function updatedStampOf(entity: StampedEntity): UpdatedStamp {
  if (entity.updated_at_ms === undefined || entity.updated_by === undefined) {
    throw new EtnError(
      'INTERNAL',
      `update event entity ${entity.id} has no updated_at_ms/updated_by`,
      { entity_id: entity.id },
    );
  }
  return {
    updated_at: entity.updated_at,
    updated_at_ms: entity.updated_at_ms,
    updated_by: entity.updated_by,
  };
}

/** Payload события `thought.updated` из записанной строки мысли. */
export function thoughtUpdatedData(
  thought: Pick<Thought, 'id' | 'version' | 'updated_at' | 'updated_at_ms' | 'updated_by'>,
  changes: ThoughtUpdateInput,
): ThoughtUpdatedData {
  return {
    id: thought.id,
    changes,
    version: thought.version,
    ...updatedStampOf(thought),
  };
}

/** Payload события `link.updated` из записанной строки связи. */
export function linkUpdatedData(
  link: Pick<Link, 'id' | 'version' | 'updated_at' | 'updated_at_ms' | 'updated_by'>,
  changes: LinkUpdateInput,
): LinkUpdatedData {
  return {
    id: link.id,
    changes,
    version: link.version,
    ...updatedStampOf(link),
  };
}
