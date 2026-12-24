/**
 * Живой режим таймлапса (волна 4 ТП aa432b2b, задача ff013396; требования
 * 60dba1e2, 7dcb8bf1, a6646f0f, 0a0e323e).
 *
 * Живые изменения приходят на СУЩЕСТВУЮЩИХ событиях WebSocket — новых
 * каналов и событий нет (60dba1e2). Здесь чистый редьюсер: событие сети →
 * обновлённый снимок истории (`TimelapseHistory`). Правила:
 *  - на «сегодня» новые мысли, связи и дневниковые записи появляются сразу;
 *  - закрытия (неактуальность, корзина) вступают в силу на следующей границе
 *    периода — это обеспечивает проекция: редьюсер лишь обновляет снимок,
 *    проставляя `actuality_changed_at_ms` моментом события;
 *  - на позиции, отличной от «сегодня», картинка заморожена (a6646f0f) —
 *    экран не применяет обновления, пока позиция не на «сегодня»;
 *  - с отбором новые мысли, подходящие под отбор, появляются после пересчёта
 *    id-набора (0a0e323e) — экран откладывает обновление до пересчёта.
 */

import type {
  AnyRealtimeEvent,
  CommentTarget,
  Link,
  Thought,
  TimelapseDiaryRow,
  TimelapseHistory,
  TimelapseLinkRow,
  TimelapseThoughtRow,
} from '@etn/shared';

/** Результат применения события к снимку истории. */
export interface LiveHistoryUpdate {
  history: TimelapseHistory;
  /** Снимок изменился — нужно перестроить проекцию. */
  changed: boolean;
  /** Нужна полная перезагрузка истории (например, слияние слоя). */
  resync: boolean;
  /** Изменился состав истории (мог сдвинуться диапазон/появление). */
  rangeAffected: boolean;
}

/** Момент ISO-строки в мс; невалидное — запасное значение. */
function isoMs(iso: string | null | undefined, fallback: number): number {
  if (typeof iso !== 'string' || iso === '') return fallback;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? fallback : ms;
}

/** Строка снимка из DTO мысли. */
function thoughtRowOf(thought: Thought, atMs: number): TimelapseThoughtRow {
  const createdMs = thought.created_at_ms ?? isoMs(thought.created_at, atMs);
  const updatedMs = thought.updated_at_ms ?? isoMs(thought.updated_at, createdMs);
  return [
    thought.id,
    createdMs,
    updatedMs,
    updatedMs,
    thought.active !== false,
    thought.marked_for_deletion === true,
  ];
}

/** Строка снимка из DTO связи. */
function linkRowOf(link: Link, atMs: number): TimelapseLinkRow {
  const createdMs = link.created_at_ms ?? isoMs(link.created_at, atMs);
  const updatedMs = link.updated_at_ms ?? isoMs(link.updated_at, createdMs);
  return [
    link.id,
    link.source_id,
    link.target_id,
    createdMs,
    updatedMs,
    link.active !== false,
    link.marked_for_deletion === true,
  ];
}

/** Строки дневника из DTO комментария (хронологическая запись, её цели). */
function diaryRowsOfTargets(
  commentId: string,
  targets: readonly CommentTarget[],
  validFromMs: number,
  validToMs: number,
): TimelapseDiaryRow[] {
  const rows: TimelapseDiaryRow[] = [];
  const seen = new Set<string>();
  for (const target of targets) {
    if (target.owner_type !== 'thought' && target.owner_type !== 'link') continue;
    const key = `${target.owner_type}:${target.owner_id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push([commentId, target.owner_id, validFromMs, validToMs]);
  }
  return rows;
}

/** Удалить строки дневника по id записи. */
function withoutDiaryRows(history: TimelapseHistory, commentId: string): TimelapseDiaryRow[] {
  return history.diary.filter((row) => row[0] !== commentId);
}

/**
 * Применить событие сети к снимку истории. На неинтересные события возвращает
 * тот же снимок (`changed: false`).
 */
export function applyTimelapseLiveEvent(
  history: TimelapseHistory,
  event: AnyRealtimeEvent,
  nowMs: number = Date.now(),
): LiveHistoryUpdate {
  const unchanged = (resync = false): LiveHistoryUpdate => ({
    history,
    changed: false,
    resync,
    rangeAffected: false,
  });

  switch (event.type) {
    case 'thought.created': {
      const { thought, link } = event.data;
      if (history.thoughts.some((row) => row[0] === thought.id)) return unchanged();
      const row = thoughtRowOf(thought, nowMs);
      const thoughts = [...history.thoughts, row];
      let links = history.links;
      if (link !== undefined && !history.links.some((l) => l[0] === link.id)) {
        links = [...links, linkRowOf(link, nowMs)];
      }
      return {
        history: { ...history, thoughts, links },
        changed: true,
        resync: false,
        rangeAffected: true,
      };
    }
    case 'thought.updated': {
      const index = history.thoughts.findIndex((row) => row[0] === event.data.id);
      if (index < 0) return unchanged(true);
      const old = history.thoughts[index]!;
      const changes = event.data.changes;
      const atMs = event.data.updated_at_ms ?? isoMs(event.data.updated_at, nowMs);
      const activeChanged =
        changes.active !== undefined && changes.active !== old[4];
      const trashChanged =
        changes.marked_for_deletion !== undefined &&
        changes.marked_for_deletion !== old[5];
      const contentChanged = Object.keys(changes).some(
        (key) =>
          key !== 'active' &&
          key !== 'marked_for_deletion' &&
          key !== 'parent_id' &&
          key !== 'synonyms',
      );
      const nextActive = changes.active ?? old[4];
      const nextMarked = changes.marked_for_deletion ?? old[5];
      const nextContent = contentChanged ? atMs : old[2];
      const nextActuality = activeChanged || trashChanged ? atMs : old[3];
      const row: TimelapseThoughtRow = [
        old[0],
        old[1],
        nextContent,
        nextActuality,
        nextActive,
        nextMarked,
      ];
      const thoughts = [...history.thoughts];
      thoughts[index] = row;
      return {
        history: { ...history, thoughts },
        changed: true,
        resync: changes.parent_id !== undefined,
        rangeAffected: false,
      };
    }
    case 'thought.deleted': {
      const id = event.data.id;
      if (!history.thoughts.some((row) => row[0] === id)) return unchanged();
      const thoughts = history.thoughts.filter((row) => row[0] !== id);
      const removedLinks = new Set(
        history.links.filter((row) => row[1] === id || row[2] === id).map((row) => row[0]),
      );
      const links = history.links.filter((row) => row[1] !== id && row[2] !== id);
      const diary = history.diary.filter(
        (row) => row[1] !== id && !removedLinks.has(row[1]),
      );
      return {
        history: { ...history, thoughts, links, diary },
        changed: true,
        resync: false,
        rangeAffected: true,
      };
    }
    case 'link.created': {
      const { link } = event.data;
      if (history.links.some((row) => row[0] === link.id)) return unchanged();
      if (
        !history.thoughts.some((row) => row[0] === link.source_id) ||
        !history.thoughts.some((row) => row[0] === link.target_id)
      ) {
        // Конец связи ещё не пришёл в снимок — полная перезагрузка.
        return unchanged(true);
      }
      const row = linkRowOf(link, nowMs);
      return {
        history: { ...history, links: [...history.links, row] },
        changed: true,
        resync: false,
        rangeAffected: false,
      };
    }
    case 'link.updated': {
      const index = history.links.findIndex((row) => row[0] === event.data.id);
      if (index < 0) return unchanged(true);
      const old = history.links[index]!;
      const changes = event.data.changes;
      const atMs = event.data.updated_at_ms ?? isoMs(event.data.updated_at, nowMs);
      const activeChanged = changes.active !== undefined && changes.active !== old[5];
      const trashChanged =
        changes.marked_for_deletion !== undefined &&
        changes.marked_for_deletion !== old[6];
      const row: TimelapseLinkRow = [
        old[0],
        old[1],
        old[2],
        old[3],
        activeChanged || trashChanged ? atMs : old[4],
        changes.active ?? old[5],
        changes.marked_for_deletion ?? old[6],
      ];
      const links = [...history.links];
      links[index] = row;
      return {
        history: { ...history, links },
        changed: true,
        resync: changes.source_id !== undefined || changes.target_id !== undefined,
        rangeAffected: false,
      };
    }
    case 'link.deleted': {
      const id = event.data.id;
      if (!history.links.some((row) => row[0] === id)) return unchanged();
      const links = history.links.filter((row) => row[0] !== id);
      const diary = history.diary.filter((row) => row[1] !== id);
      return {
        history: { ...history, links, diary },
        changed: true,
        resync: false,
        rangeAffected: false,
      };
    }
    case 'comment.created': {
      const comment = event.data.comment;
      if (comment.kind !== 'chronological') return unchanged();
      const fromMs = isoMs(comment.valid_from, nowMs);
      const toMs = isoMs(comment.valid_to ?? comment.valid_from, fromMs);
      const rows = diaryRowsOfTargets(comment.id, comment.targets, fromMs, toMs);
      if (rows.length === 0) return unchanged();
      const diary = [...withoutDiaryRows(history, comment.id), ...rows];
      return {
        history: { ...history, diary },
        changed: true,
        resync: false,
        rangeAffected: false,
      };
    }
    case 'comment.updated': {
      const data = event.data;
      if (data.kind !== 'chronological') return unchanged();
      const oldRows = history.diary.filter((row) => row[0] === data.id);
      const changes = data.changes;
      const fromIso = changes.valid_from;
      const toIso = changes.valid_to;
      const changedPeriod = fromIso !== undefined || toIso !== undefined;
      if (!changedPeriod && changes.targets === undefined) return unchanged();
      const prev = oldRows[0];
      const fromMs = fromIso !== undefined ? isoMs(fromIso, nowMs) : (prev?.[2] ?? nowMs);
      const toMs =
        toIso !== undefined
          ? toIso === null
            ? fromMs
            : isoMs(toIso, fromMs)
          : (prev?.[3] ?? fromMs);
      const targets: readonly CommentTarget[] =
        changes.targets !== undefined
          ? changes.targets
          : oldRows.map((row) => ({ owner_type: 'thought' as const, owner_id: row[1] }));
      const rows = diaryRowsOfTargets(data.id, targets, fromMs, toMs);
      const diary = [...withoutDiaryRows(history, data.id), ...rows];
      return {
        history: { ...history, diary },
        changed: true,
        resync: false,
        rangeAffected: false,
      };
    }
    case 'comment.deleted': {
      const data = event.data;
      if (!history.diary.some((row) => row[0] === data.id)) return unchanged();
      return {
        history: { ...history, diary: withoutDiaryRows(history, data.id) },
        changed: true,
        resync: false,
        rangeAffected: false,
      };
    }
    case 'layer.merged':
      return { history, changed: true, resync: true, rangeAffected: true };
    default:
      return unchanged();
  }
}
