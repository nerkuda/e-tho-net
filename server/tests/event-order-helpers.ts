/**
 * Общий помощник проверки порядка событий в `events[]` одного вызова записи
 * (0.17.3, ошибка ac768a1f).
 *
 * Инвариант: в пределах одного вызова записи события одной сущности идут по
 * возрастанию `version` — в порядке применения операций. Помощник читает
 * `outcome.events`, события шины и `event_log` (у них общий payload `data`),
 * и падает, если версия события той же сущности не строго больше предыдущей.
 */

import assert from 'node:assert/strict';

/** Минимальная форма события: `type` + payload `data`. */
export interface VersionedEventLike {
  type: string;
  data: unknown;
}

/** Событие с версией сущности, извлечённой из payload. */
export interface VersionedEventEntry {
  entity: string;
  type: string;
  version: number;
}

/** Нарушение порядка версий одной сущности. */
export interface EventVersionOrderViolation {
  entity: string;
  previous: { type: string; version: number };
  current: { type: string; version: number };
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

function nestedEntity(
  type: string,
  data: Record<string, unknown>,
  key: string,
  entityType: string,
): VersionedEventEntry | null {
  const entity = recordOf(data[key]);
  if (entity === null) return null;
  const id = entity.id;
  const version = entity.version;
  if (typeof id !== 'string' || typeof version !== 'number') return null;
  return { entity: `${entityType}:${id}`, type, version };
}

function flatEntity(
  type: string,
  data: Record<string, unknown>,
  entityType: string,
): VersionedEventEntry | null {
  const id = data.id;
  const version = data.version;
  if (typeof id !== 'string' || typeof version !== 'number') return null;
  return { entity: `${entityType}:${id}`, type, version };
}

/** Извлечь сущность и версию события; null — событие версии не несёт. */
export function versionedEventEntry(event: VersionedEventLike): VersionedEventEntry | null {
  const data = recordOf(event.data);
  if (data === null) return null;
  switch (event.type) {
    case 'thought.created':
      return nestedEntity(event.type, data, 'thought', 'thought');
    case 'thought.updated':
      return flatEntity(event.type, data, 'thought');
    case 'link.created':
      return nestedEntity(event.type, data, 'link', 'link');
    case 'link.updated':
      return flatEntity(event.type, data, 'link');
    case 'comment.created':
      return nestedEntity(event.type, data, 'comment', 'comment');
    case 'comment.updated':
      return flatEntity(event.type, data, 'comment');
    case 'thought-type.created':
      return nestedEntity(event.type, data, 'type', 'thought-type');
    case 'thought-type.updated':
      return flatEntity(event.type, data, 'thought-type');
    case 'link-type.created':
      return nestedEntity(event.type, data, 'type', 'link-type');
    case 'link-type.updated':
      return flatEntity(event.type, data, 'link-type');
    default:
      return null;
  }
}

/** Нарушения строгого возрастания версий по каждой сущности. */
export function eventVersionOrderViolations(
  events: readonly VersionedEventLike[],
): EventVersionOrderViolation[] {
  const violations: EventVersionOrderViolation[] = [];
  const lastByEntity = new Map<string, VersionedEventEntry>();
  for (const event of events) {
    const entry = versionedEventEntry(event);
    if (entry === null) continue;
    const previous = lastByEntity.get(entry.entity);
    if (previous !== undefined && entry.version <= previous.version) {
      violations.push({
        entity: entry.entity,
        previous: { type: previous.type, version: previous.version },
        current: { type: entry.type, version: entry.version },
      });
    }
    lastByEntity.set(entry.entity, entry);
  }
  return violations;
}

/**
 * Проверить, что события каждой сущности в `events[]` идут строго по
 * возрастанию версии.
 */
export function assertEventVersionsAscending(
  events: readonly VersionedEventLike[] | undefined,
  label = 'events[]',
): void {
  const violations = eventVersionOrderViolations(events ?? []);
  assert.deepEqual(
    violations,
    [],
    `${label}: события одной сущности обязаны идти по возрастанию version: ${violations
      .map(
        (v) =>
          `${v.entity} (${v.previous.type} v${v.previous.version} → ${v.current.type} v${v.current.version})`,
      )
      .join('; ')}`,
  );
}
