/**
 * Фикстура ЛЕГАСИ-данных: хронологическая запись, привязанная к связи.
 *
 * С 0.17.2 создание такой записи запрещено доменом (ADR 45f3d9a4, решение
 * заказчика 16.12.2026, ошибка 4fecb0c6): у ребра остаётся только постоянный
 * комментарий. Но уже созданные записи не удаляются — их читают, правят,
 * отвязывают, экспортируют, переносят слоями и чистят вместе с владельцем.
 * Сценарии такого чтения/переноса готовят строку напрямую — ровно так, как
 * её оставил старый продукт. Доменный путь для этого использовать нельзя
 * (он теперь и должен падать).
 *
 * Тестовая утилита, не продуктовая сущность: вне `server/tests` не импортируется.
 */

import { randomUUID } from 'node:crypto';

import { renderMarkdown } from '@etn/markdown';

import type { NetworkDb } from '../src/db/network-db.js';

/** Цель легаси-записи: мысль или связь. */
export interface LegacyChronologyTarget {
  owner_type: 'thought' | 'link';
  owner_id: string;
}

/** Поля легаси-записи; обязателен только текст. */
export interface LegacyChronologyInput {
  body_md: string;
  title?: string | null;
  valid_from?: string;
  valid_to?: string;
  use_time?: boolean;
}

/**
 * Вставить хронологическую запись с произвольным набором владельцев, минуя
 * доменный запрет (прямой SQL). Первый владелец становится первичным —
 * как у `comments.owner_type/owner_id`; все владельцы попадают в
 * `comment_targets`.
 *
 * @returns id вставленной записи.
 */
export function seedLegacyLinkChronology(
  ndb: NetworkDb,
  targets: readonly LegacyChronologyTarget[],
  input: LegacyChronologyInput,
  actorUserId = 'legacy-user',
): string {
  if (targets.length === 0) throw new Error('legacy chronology needs at least one target');
  const primary = targets[0]!;
  const id = randomUUID();
  const now = new Date().toISOString();
  const nowMs = Date.parse(now);
  const validFrom = input.valid_from ?? now;
  const validTo = input.valid_to ?? validFrom;
  ndb.transaction(() => {
    ndb
      .prepare(
        `INSERT INTO comments (id, layer_id, owner_type, owner_id, kind, title, body_md, body_html,
                               valid_from, valid_to, use_time, version,
                               created_at, updated_at, created_by, updated_by,
                               created_at_ms, updated_at_ms)
         VALUES (?, ?, ?, ?, 'chronological', ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        ndb.layerId,
        primary.owner_type,
        primary.owner_id,
        input.title ?? null,
        input.body_md,
        renderMarkdown(input.body_md),
        validFrom,
        validTo,
        input.use_time === true ? 1 : 0,
        now,
        now,
        actorUserId,
        actorUserId,
        nowMs,
        nowMs,
      );
    const attach = ndb.prepare(
      'INSERT INTO comment_targets (comment_id, owner_type, owner_id, layer_id) VALUES (?, ?, ?, ?)',
    );
    const seen = new Set<string>();
    for (const target of targets) {
      const key = `${target.owner_type}|${target.owner_id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      attach.run(id, target.owner_type, target.owner_id, ndb.layerId);
    }
  });
  return id;
}
