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
  /**
   * Мысли, чьи визуальные детали (название, цвета, иконка, начертание, тип)
   * изменились событием — движку нужно перечитать кэш деталей, даже если
   * снимок истории не изменился (ревизия 6: правки редактора видны сразу).
   */
  visualThoughtIds?: string[];
}

/**
 * Поля `thought.updated`, меняющие визуал облачка мысли в таймлапсе (ревизия
 * 6). `active`/`marked_for_deletion` сюда не входят — их состояние ведёт
 * проекция, а не кэш деталей; `synonyms` в облачке не отображаются.
 */
const THOUGHT_VISUAL_FIELDS = [
  'title',
  'type_id',
  'icon',
  'icon_kind',
  'icon_attachment_id',
  'icon_color',
  'fg_color',
  'bg_color',
  'font_bold',
  'font_italic',
  'font_underline',
  'font_strike',
] as const;

function hasThoughtVisualChanges(changes: object): boolean {
  return THOUGHT_VISUAL_FIELDS.some((field) =>
    Object.prototype.hasOwnProperty.call(changes, field),
  );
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

/** Строка снимка из DTO связи (визуальные свойства — ревизия 24.12.2026, 24bd993c). */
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
    link.type_id ?? null,
    link.color ?? null,
    link.style ?? null,
    link.width ?? null,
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
 * Сдвинуть `content_changed_at` мысли снимка (правка содержимого по
 * серверному write-path: свойства, постоянный комментарий). Возвращает
 * признак наличия мысли и фактического изменения снимка.
 */
function touchThoughtContent(
  history: TimelapseHistory,
  thoughtId: string,
  atMs: number,
): { history: TimelapseHistory; found: boolean; changed: boolean } {
  const index = history.thoughts.findIndex((row) => row[0] === thoughtId);
  if (index < 0) return { history, found: false, changed: false };
  const old = history.thoughts[index]!;
  if (old[2] === atMs) return { history, found: true, changed: false };
  const thoughts = [...history.thoughts];
  const row: TimelapseThoughtRow = [old[0], old[1], atMs, old[3], old[4], old[5]];
  thoughts[index] = row;
  return { history: { ...history, thoughts }, found: true, changed: true };
}

/**
 * Сдвинуть `content_changed_at` мыслям-целям комментария. Цели-связи
 * пропускаются: у связи даты правки содержимого в снимке истории нет.
 */
function touchCommentThoughtTargets(
  history: TimelapseHistory,
  targets: readonly CommentTarget[],
  atMs: number,
): {
  history: TimelapseHistory;
  hadThoughtTarget: boolean;
  foundThought: boolean;
  changed: boolean;
} {
  let next = history;
  let hadThoughtTarget = false;
  let foundThought = false;
  let changed = false;
  for (const target of targets) {
    if (target.owner_type !== 'thought') continue;
    hadThoughtTarget = true;
    const touched = touchThoughtContent(next, target.owner_id, atMs);
    if (touched.found) foundThought = true;
    if (touched.changed) {
      next = touched.history;
      changed = true;
    }
  }
  return { history: next, hadThoughtTarget, foundThought, changed };
}

/** Момент события-конверта (ISO `ts`) в миллисекундах. */
function eventMs(event: AnyRealtimeEvent, nowMs: number): number {
  return isoMs(event.ts, nowMs);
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
      // Классификация — по серверному write-path (ADR b1a6fe13,
      // `thought-service.ts`): содержимое — `title`, `type_id`, `synonyms`;
      // визуальные поля (`icon`, `icon_kind`, `icon_color`,
      // `icon_attachment_id`, `fg_color`, `bg_color`, `font_*`) содержимым
      // не считаются и дату не двигают. Событие несёт только присланные
      // поля (без прежних значений), поэтому `title`/`type_id` считаются
      // правкой содержимого по факту присутствия: сервер сравнивает их с
      // текущими значениями, а снимок истории этих полей не хранит.
      const contentChanged =
        changes.title !== undefined ||
        changes.type_id !== undefined ||
        changes.synonyms !== undefined;
      // Ручная правка дат (волна 24б, ошибка a1b2ea26): ISO-дата в `changes`
      // перекрывает обычные правила — `created_at` двигает рождение мысли,
      // `updated_at` ставит обе даты истории выбранному значению (сервер
      // пишет их в тех же полях). Состав истории зависит от дат → ресинк.
      const manualCreated = changes.created_at !== undefined;
      const manualUpdated = changes.updated_at !== undefined;
      const manualUpdatedMs =
        manualUpdated && typeof changes.updated_at === 'string'
          ? isoMs(changes.updated_at, atMs)
          : atMs;
      const resync = changes.parent_id !== undefined || manualCreated || manualUpdated;
      const nextCreated = manualCreated
        ? isoMs(typeof changes.created_at === 'string' ? changes.created_at : null, old[1])
        : old[1];
      const nextActive = changes.active ?? old[4];
      const nextMarked = changes.marked_for_deletion ?? old[5];
      const nextContent = manualUpdated
        ? manualUpdatedMs
        : contentChanged
          ? atMs
          : old[2];
      const nextActuality = manualUpdated
        ? manualUpdatedMs
        : activeChanged || trashChanged
          ? atMs
          : old[3];
      const rowChanged =
        nextCreated !== old[1] ||
        nextContent !== old[2] ||
        nextActuality !== old[3] ||
        nextActive !== old[4] ||
        nextMarked !== old[5];
      const visual = hasThoughtVisualChanges(changes);
      const visualThoughtIds = visual ? [event.data.id] : undefined;
      if (!rowChanged && !resync) {
        // Визуальная правка (цвета, иконка, шрифт) снимок истории не меняет,
        // но движок обязан перечитать детали мысли сразу (ревизия 6).
        const base = unchanged();
        return visualThoughtIds === undefined ? base : { ...base, visualThoughtIds };
      }
      let thoughts = history.thoughts;
      if (rowChanged) {
        const row: TimelapseThoughtRow = [
          old[0],
          nextCreated,
          nextContent,
          nextActuality,
          nextActive,
          nextMarked,
        ];
        thoughts = [...history.thoughts];
        thoughts[index] = row;
      }
      return {
        history: rowChanged ? { ...history, thoughts } : history,
        changed: true,
        resync,
        rangeAffected: false,
        ...(visualThoughtIds === undefined ? {} : { visualThoughtIds }),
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
      // Ручная правка дат связи (волна 24б, ошибка a1b2ea26): `created_at`
      // двигает рождение связи, `updated_at` ставит `actuality_changed_at`
      // выбранному значению — состав истории зависит от дат → ресинк.
      const manualCreated = changes.created_at !== undefined;
      const manualUpdated = changes.updated_at !== undefined;
      const manualUpdatedMs =
        manualUpdated && typeof changes.updated_at === 'string'
          ? isoMs(changes.updated_at, atMs)
          : atMs;
      const row: TimelapseLinkRow = [
        old[0],
        old[1],
        old[2],
        manualCreated
          ? isoMs(typeof changes.created_at === 'string' ? changes.created_at : null, old[3])
          : old[3],
        manualUpdated
          ? manualUpdatedMs
          : activeChanged || trashChanged
            ? atMs
            : old[4],
        changes.active ?? old[5],
        changes.marked_for_deletion ?? old[6],
        changes.type_id !== undefined ? changes.type_id : old[7],
        changes.color !== undefined ? changes.color : old[8],
        changes.style !== undefined ? changes.style : old[9],
        changes.width !== undefined ? changes.width : old[10],
      ];
      const links = [...history.links];
      links[index] = row;
      return {
        history: { ...history, links },
        changed: true,
        resync:
          changes.source_id !== undefined ||
          changes.target_id !== undefined ||
          manualCreated ||
          manualUpdated,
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
    case 'property-value.set':
    case 'property-value.deleted': {
      const data = event.data;
      // Запись/удаление значения свойства — правка содержимого владельца
      // (`property-service.ts`, `touchOwner`): у мысли двигает
      // `content_changed_at`; в истории связи даты содержимого нет.
      if (data.owner_type !== 'thought') return unchanged();
      const touched = touchThoughtContent(history, data.owner_id, eventMs(event, nowMs));
      if (!touched.found) return unchanged(true);
      if (!touched.changed) return unchanged();
      return {
        history: touched.history,
        changed: true,
        resync: false,
        rangeAffected: false,
      };
    }
    case 'comment.created': {
      const comment = event.data.comment;
      if (comment.kind === 'permanent') {
        // Постоянный комментарий — содержимое владельца (`comment-service.ts`,
        // `touchOwnerContent`): создание двигает `content_changed_at` мысли.
        const targets: readonly CommentTarget[] =
          comment.targets.length > 0
            ? comment.targets
            : [{ owner_type: comment.owner_type, owner_id: comment.owner_id }];
        const atMs = isoMs(comment.valid_from, eventMs(event, nowMs));
        const touched = touchCommentThoughtTargets(history, targets, atMs);
        if (!touched.foundThought && touched.hadThoughtTarget) return unchanged(true);
        if (!touched.changed) return unchanged();
        return {
          history: touched.history,
          changed: true,
          resync: false,
          rangeAffected: false,
        };
      }
      if (comment.kind !== 'chronological') return unchanged();
      // Хронологическая запись — активность владельца, содержимое и его дату
      // не двигает (`touchOwnerActivity`): меняются только строки дневника.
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
      if (data.kind === 'permanent') {
        // Правка постоянного комментария двигает `content_changed_at` его
        // владельца (`comment-service.ts`, `touchOwnerContent`).
        if (data.owner_type !== 'thought') return unchanged();
        const touched = touchThoughtContent(history, data.owner_id, eventMs(event, nowMs));
        if (!touched.found) return unchanged(true);
        if (!touched.changed) return unchanged();
        return {
          history: touched.history,
          changed: true,
          resync: false,
          rangeAffected: false,
        };
      }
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
      if (history.diary.some((row) => row[0] === data.id)) {
        // Хронологическая запись: убираем строки дневника, дату содержимого
        // владельца удаление хронологии не двигает.
        return {
          history: { ...history, diary: withoutDiaryRows(history, data.id) },
          changed: true,
          resync: false,
          rangeAffected: false,
        };
      }
      // Событие не несёт вида комментария; хронологическая запись живой цели
      // всегда имеет строки в дневнике снимка, значит это постоянный
      // комментарий — его удаление двигает `content_changed_at` владельца
      // (`comment-service.ts`, `touchOwnerContent`).
      if (data.owner_type !== 'thought') return unchanged();
      const touched = touchThoughtContent(history, data.owner_id, eventMs(event, nowMs));
      if (!touched.found) return unchanged(true);
      if (!touched.changed) return unchanged();
      return {
        history: touched.history,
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
