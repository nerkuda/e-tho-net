/**
 * Импорт `.etnx` — политика слияния мыслей (задача B `d4625178`, техпроект
 * `6d4161de` ред. 9, норма `09443c54` v6, требование `6679e3d3` v5).
 *
 * Покрываются правила ревизии 9:
 *   * Q4 — каскад ID → заголовок → синонимы (множества) → структурные
 *     родители (множества после сопоставления родителей по ID/заголовку);
 *     неоднозначность (`title_match_ambiguous`) и дубль заголовка в архиве
 *     (`duplicate_title_in_archive`) — новая мысль с UUID архива;
 *   * Q5 — при совпадении по заголовку название и тип локальны, прочие поля
 *     из архива;
 *   * Q6 — `created_at` новых мыслей из архива; у обновляемых не меняется;
 *     при восстановлении надгробия `updated_at` — момент импорта;
 *   * Q14 — неактивные и корзина участвуют в сопоставлении, флаги приёмника
 *     не перезаписываются (расхождение — `property_value_conflict`), у новых
 *     флаги из архива;
 *   * 2.3 — синонимы объединяются, постоянный комментарий дописывается в конец
 *     без задвоения, хронология по ID и по периоду+заголовку, свойства
 *     дополняются (множества — объединение, скалярный конфликт —
 *     `property_value_conflict`), отсутствующее не удаляется;
 *   * вложения мыслей — по ID, затем по имени+размеру/адресу, переиспользование
 *     хеша (Q13), пропуск без бинарника (`attachment_without_binary_skipped`);
 *   * надгробия слоя мысли/комментария/значения/вложения восстанавливаются
 *     с `id_tombstone_restored`;
 *   * `ImportResult` несёт идентификаторы обновлённых/созданных сущностей,
 *     REST-маршрут публикует `thought.updated`, `comment.updated`,
 *     `attachment.created`.
 */

import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';

import archiver from 'archiver';

import {
  BASE_LAYER_ID,
  ETNX_VERSION,
  type Comment,
  type CommentTarget,
  type EtnxManifest,
  type ImportWarning,
  type Thought,
} from '@etn/shared';
import { renderMarkdown } from '@etn/markdown';

import { createInMemoryNetworkDb, type NetworkDb } from '../src/db/network-db.js';
import { createAttachment } from '../src/domain/attachment-service.js';
import { applyManifest, type ImportResult } from '../src/domain/import-service.js';
import { createLink } from '../src/domain/link-service.js';
import { createThought, deleteThought, getThought, normalizeTitle, updateThought } from '../src/domain/thought-service.js';
import { createThoughtType } from '../src/domain/thought-type-service.js';
import { createLogger } from '../src/logger.js';
import {
  authHeaders,
  buildRestContext,
  closeRestContext,
  nativeAvailable,
  type RestTestContext,
} from './rest-helpers.js';

const USER = 'user-import-merge-policy';
const log = createLogger('silent');
const LAYER_A = '33333333-3333-4333-8333-333333333333';

/** Все обязательные коды предупреждений из требования `6679e3d3` v7. */
const REQUIREMENT_WARNING_CODES = new Set([
  'property_value_conflict',
  'type_name_mismatch',
  'property_name_mismatch',
  'binding_name_mismatch',
  'chronology_link_target_skipped',
  'link_id_collision',
  'title_match_ambiguous',
  'duplicate_title_in_archive',
  'type_property_overrides_skipped',
  'attachment_without_binary_skipped',
  'link_attachment_skipped',
  'attachment_owner_unresolved_skipped',
  'home_thought_skipped',
  'comment_targets_limit_exceeded',
  'id_tombstone_restored',
]);

function minimalManifest(extra: Partial<EtnxManifest> = {}): EtnxManifest {
  const now = new Date().toISOString();
  return {
    format: 'etnx',
    version: ETNX_VERSION,
    exported_at: now,
    source: { network_id: 'src', network_name: 'src', user_id: USER },
    thought_types: [],
    link_types: [],
    properties: [],
    type_properties: [],
    thoughts: [],
    thought_synonyms: [],
    links: [],
    comments: [],
    comment_targets: [],
    property_values: [],
    attachments: [],
    publications: [],
    publication_order: [],
    publication_exclusions: [],
    shelves: [],
    shelf_items: [],
    ...extra,
  };
}

function makeThought(id: string, title: string, overrides: Partial<Thought> = {}): Thought {
  const now = new Date().toISOString();
  return {
    id,
    title,
    type_id: null,
    icon: null,
    icon_kind: 'emoji',
    icon_attachment_id: null,
    icon_color: null,
    active: true,
    is_protected: false,
    is_root: false,
    marked_for_deletion: false,
    marked_for_deletion_at: null,
    marked_for_deletion_by: null,
    fg_color: null,
    bg_color: null,
    font_bold: null,
    font_italic: null,
    font_underline: null,
    font_strike: null,
    synonyms: [],
    version: 1,
    created_at: now,
    updated_at: now,
    created_by: USER,
    updated_by: USER,
    created_at_ms: Date.parse(now),
    updated_at_ms: Date.parse(now),
    ...overrides,
  };
}

function makeComment(
  ownerType: 'thought' | 'link',
  ownerId: string,
  id: string,
  kind: 'permanent' | 'chronological',
  bodyMd: string,
  overrides: Partial<Comment> = {},
): Comment {
  const now = new Date().toISOString();
  const targets: CommentTarget[] = [{ owner_type: ownerType, owner_id: ownerId }];
  return {
    id,
    owner_type: ownerType,
    owner_id: ownerId,
    targets,
    kind,
    title: null,
    body_md: bodyMd,
    body_html: renderMarkdown(bodyMd),
    valid_from: now,
    valid_to: kind === 'permanent' ? null : now,
    use_time: false,
    version: 1,
    created_at: now,
    updated_at: now,
    created_by: USER,
    updated_by: USER,
    created_at_ms: Date.parse(now),
    updated_at_ms: Date.parse(now),
    ...overrides,
  };
}

function makeAttachment(
  ownerType: 'thought' | 'link' | 'publication',
  ownerId: string,
  id: string,
  kind: 'url' | 'file',
  fields: Partial<EtnxManifest['attachments'][number]> = {},
): EtnxManifest['attachments'][number] {
  const now = new Date().toISOString();
  return {
    id,
    owner_type: ownerType,
    owner_id: ownerId,
    kind,
    url: null,
    file_path: null,
    file_size: null,
    mime_type: null,
    title: null,
    description: null,
    icon: null,
    position: 0,
    created_at: now,
    created_by: USER,
    ...fields,
  };
}

function makeProperty(
  id: string,
  name: string,
  config: EtnxManifest['properties'][number]['config'] = null,
): EtnxManifest['properties'][number] {
  const now = new Date().toISOString();
  return {
    id,
    name,
    value_type: 'text',
    config,
    description: null,
    created_at: now,
    updated_at: now,
    created_by: USER,
    updated_by: USER,
    created_at_ms: Date.parse(now),
    updated_at_ms: Date.parse(now),
  };
}

function makePropertyValue(
  ownerType: 'thought' | 'link',
  ownerId: string,
  propertyId: string,
  value: string | string[] | null,
  updatedAt = new Date().toISOString(),
): EtnxManifest['property_values'][number] {
  return {
    owner_type: ownerType,
    owner_id: ownerId,
    property_id: propertyId,
    value,
    updated_at: updatedAt,
    created_at_ms: Date.parse(updatedAt),
    updated_at_ms: Date.parse(updatedAt),
  } as unknown as EtnxManifest['property_values'][number];
}

function makeStructuralLink(id: string, sourceId: string, targetId: string): EtnxManifest['links'][number] {
  const now = new Date().toISOString();
  return {
    id,
    source_id: sourceId,
    target_id: targetId,
    type_id: null,
    color: null,
    style: null,
    width: null,
    active: true,
    marked_for_deletion: false,
    marked_for_deletion_at: null,
    marked_for_deletion_by: null,
    version: 1,
    created_at: now,
    updated_at: now,
    created_by: USER,
    updated_by: USER,
    created_at_ms: Date.parse(now),
    updated_at_ms: Date.parse(now),
  };
}

function insertLayerA(ndb: NetworkDb): void {
  const now = new Date().toISOString();
  ndb
    .prepare(
      `INSERT INTO layers (id, parent_id, title, is_base, depth, created_by, created_at, last_activity_at)
       VALUES (?, ?, 'Слой A', 0, 1, 'u', ?, ?)`,
    )
    .run(LAYER_A, BASE_LAYER_ID, now, now);
}

function apply(
  ndb: NetworkDb,
  manifest: EtnxManifest,
  parentThoughtId: string,
  actorUserId: string = USER,
  attachments: Map<string, Buffer> = new Map(),
): ImportResult {
  return applyManifest(
    ndb,
    manifest,
    attachments,
    { actorUserId, parentThoughtId },
    log,
  );
}

/** Точная форма предупреждения требования `6679e3d3`: без текста, код из перечня. */
function assertWarningsShape(warnings: readonly ImportWarning[]): void {
  for (const w of warnings) {
    assert.equal(typeof w.code, 'string', 'код предупреждения — строка');
    assert.ok(w.code.length > 0, 'код не пуст');
    assert.ok(REQUIREMENT_WARNING_CODES.has(w.code), `код из требования 6679e3d3: ${w.code}`);
    const keys = Object.keys(w);
    for (const key of keys) {
      assert.ok(
        ['code', 'entity_type', 'entity_id', 'details'].includes(key),
        `лишний ключ предупреждения: ${key}`,
      );
    }
    assert.equal('message' in w, false, 'поле message отсутствует');
    if (w.details !== undefined) {
      assert.ok(
        typeof w.details === 'object' && w.details !== null && !Array.isArray(w.details),
        'details — машинный объект',
      );
    }
  }
}

function findWarning(
  warnings: readonly ImportWarning[],
  code: string,
  entityId: string,
): ImportWarning | undefined {
  return warnings.find((w) => w.code === code && w.entity_id === entityId);
}

function buildZipBuffer(entries: Array<{ name: string; data: Buffer | string }>): Promise<Buffer> {
  const archive = archiver('zip', { zlib: { level: 9 } });
  const sink = new PassThrough();
  const chunks: Buffer[] = [];
  sink.on('data', (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => {
    sink.on('end', () => resolve(Buffer.concat(chunks)));
    sink.on('error', reject);
    archive.on('error', reject);
  });
  archive.pipe(sink);
  for (const entry of entries) archive.append(entry.data, { name: entry.name });
  void archive.finalize();
  return done;
}

async function commitImport(
  ctx: RestTestContext,
  manifest: EtnxManifest,
): Promise<{ statusCode: number; body: string }> {
  const buf = await buildZipBuffer([
    { name: 'manifest.json', data: JSON.stringify(manifest, null, 2) },
  ]);
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/networks/${ctx.networkId}/import/commit`,
    headers: { ...authHeaders(ctx), 'content-type': 'application/json' },
    payload: Buffer.from(
      JSON.stringify({ archive_b64: buf.toString('base64'), parent_thought_id: ctx.homeId }),
    ),
  });
  return { statusCode: res.statusCode, body: res.body };
}

describe(
  'импорт .etnx — политика слияния мыслей (B d4625178)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('Q4/Q5: заголовок — один кандидат; название и тип локальны, прочие поля из архива', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const anchor = createThought(ndb, { title: 'Якорь Q5' }, USER);
        const localType = createThoughtType(ndb, { name: `Тип локальный ${randomUUID().slice(0, 6)}` }, USER);
        const archiveType = createThoughtType(ndb, { name: `Тип архива ${randomUUID().slice(0, 6)}` }, USER);
        const local = createThought(
          ndb,
          { title: 'Локальная мысль', type_id: localType.id, icon: '🧪' },
          USER,
        );
        const before = getThought(ndb, local.id);
        assert.ok(before !== null);

        const archiveId = randomUUID();
        const archiveThought = makeThought(archiveId, '  локальная МЫСЛЬ  ', {
          type_id: archiveType.id,
          icon: '♻️',
          icon_color: '#ff0000',
          fg_color: '#111111',
          bg_color: '#222222',
          font_bold: true,
          font_italic: false,
          active: true,
        });

        const result = apply(
          ndb,
          minimalManifest({ thoughts: [archiveThought] }),
          anchor.id,
        );

        assert.equal(result.thoughts_updated, 1);
        assert.equal(result.thoughts_created, 0);
        assert.deepEqual(result.updatedThoughtIds, [local.id]);
        assert.equal(result.thoughtIdRemap.get(archiveId), local.id);
        assertWarningsShape(result.warnings);
        assert.deepEqual(result.warnings, []);

        const after = getThought(ndb, local.id);
        assert.ok(after !== null);
        assert.equal(after.title, 'Локальная мысль', 'Q5: название локально');
        assert.equal(after.type_id, localType.id, 'Q5: тип локальный');
        assert.equal(after.icon, '♻️', 'прочие поля из архива');
        assert.equal(after.icon_color, '#ff0000');
        assert.equal(after.fg_color, '#111111');
        assert.equal(after.bg_color, '#222222');
        assert.equal(after.font_bold, true);
        assert.equal(after.created_at, before.created_at, 'Q6: created_at обновляемой не меняется');
        assert.ok(after.version > before.version);
      } finally {
        ndb.close();
      }
    });

    it('Q4: синонимы (множества нормализованных строк) уточняют нескольких кандидатов заголовка', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const anchor = createThought(ndb, { title: 'Якорь Q4 синонимы' }, USER);
        const title = 'Дубль по синонимам';
        const first = createThought(
          ndb,
          { title, synonyms: ['Альфа', 'бета', 'gamma*'] },
          USER,
        );
        const second = createThought(
          ndb,
          { title, synonyms: ['альфа', 'дельта'] },
          USER,
        );
        const secondBefore = getThought(ndb, second.id);
        assert.ok(secondBefore !== null);

        const archiveId = randomUUID();
        const archiveThought = makeThought(archiveId, title, {
          synonyms: ['альфа', 'бета', 'gamma*', 'новая'],
        });
        const manifest = minimalManifest({
          thoughts: [archiveThought],
          thought_synonyms: [
            { thought_id: archiveId, synonym: 'альфа', synonym_norm: normalizeTitle('альфа') },
            { thought_id: archiveId, synonym: 'бета', synonym_norm: normalizeTitle('бета') },
            { thought_id: archiveId, synonym: 'gamma*', synonym_norm: normalizeTitle('gamma*') },
            { thought_id: archiveId, synonym: 'новая', synonym_norm: normalizeTitle('новая') },
          ],
        });

        const result = apply(ndb, manifest, anchor.id);

        assert.equal(result.thoughts_updated, 1);
        assert.equal(result.thoughtIdRemap.get(archiveId), first.id, 'прошёл кандидат с подмножеством синонимов');
        assert.deepEqual(result.updatedThoughtIds, [first.id]);
        assertWarningsShape(result.warnings);

        const firstAfter = getThought(ndb, first.id);
        assert.ok(firstAfter !== null);
        assert.deepEqual(
          firstAfter.synonyms.map((s) => normalizeTitle(s)).sort(),
          ['альфа', 'бета', 'gamma*', 'новая'].sort(),
          'синонимы дополняются объединением',
        );
        const secondAfter = getThought(ndb, second.id);
        assert.ok(secondAfter !== null);
        assert.deepEqual(secondAfter.synonyms, secondBefore.synonyms, 'несовместимый кандидат не тронут');

        // Пустой набор синонимов приёмника проходит фильтр (норма Q4).
        const emptyTitle = 'Дубль пустых синонимов';
        const emptyCandidates = createThought(ndb, { title: emptyTitle }, USER);
        const foreignCandidate = createThought(
          ndb,
          { title: emptyTitle, synonyms: ['чужой'] },
          USER,
        );
        const archiveEmptyId = randomUUID();
        const emptyResult = apply(
          ndb,
          minimalManifest({
            thoughts: [makeThought(archiveEmptyId, emptyTitle, { synonyms: ['архивный'] })],
            thought_synonyms: [
              {
                thought_id: archiveEmptyId,
                synonym: 'архивный',
                synonym_norm: normalizeTitle('архивный'),
              },
            ],
          }),
          anchor.id,
        );
        assertWarningsShape(emptyResult.warnings);
        assert.equal(emptyResult.thoughtIdRemap.get(archiveEmptyId), emptyCandidates.id);
        assert.ok(!emptyResult.updatedThoughtIds.includes(foreignCandidate.id));
      } finally {
        ndb.close();
      }
    });

    it('Q4: структурные родители уточняют кандидатов; пустой набор против непустого отсеивается', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const anchor = createThought(ndb, { title: 'Якорь Q4 родители' }, USER);
        const parent = createThought(ndb, { title: 'Родитель отбора A' }, USER);
        const secondParent = createThought(ndb, { title: 'Родитель отбора C' }, USER);
        const title = 'Ребёнок отбора';
        const emptyParent = createThought(ndb, { title }, USER);
        const withParent = createThought(ndb, { title }, USER);
        createLink(ndb, { source_id: parent.id, target_id: withParent.id, type_id: null }, USER);

        const archiveParentId = randomUUID();
        const archiveChildId = randomUUID();
        // Родитель архива сопоставляется по заголовку (у него новый UUID);
        // набор родителей приёмника {parent} входит в набор архива
        // {parent, secondParent}; пустой набор против непустого — отсев.
        const manifest = minimalManifest({
          thoughts: [
            makeThought(archiveChildId, title),
            makeThought(archiveParentId, 'Родитель отбора A'),
          ],
          links: [
            makeStructuralLink(randomUUID(), archiveParentId, archiveChildId),
            makeStructuralLink(randomUUID(), secondParent.id, archiveChildId),
          ],
        });

        const result = apply(ndb, manifest, anchor.id);

        assert.equal(result.thoughtIdRemap.get(archiveChildId), withParent.id);
        assert.equal(result.thoughtIdRemap.get(archiveParentId), parent.id);
        assert.ok(
          !result.updatedThoughtIds.includes(emptyParent.id),
          'кандидат с пустым набором родителей отсеян',
        );
        assert.ok(result.updatedThoughtIds.includes(withParent.id));
        assertWarningsShape(result.warnings);

        const childAfter = getThought(ndb, withParent.id);
        assert.ok(childAfter !== null);
        assert.equal(childAfter.title, title);
      } finally {
        ndb.close();
      }
    });

    it('Q4: неоднозначность и дубль заголовка в архиве — новые мысли с UUID архива и предупреждения', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const anchor = createThought(ndb, { title: 'Якорь Q4 дубли' }, USER);
        const ambiguousTitle = 'Неоднозначный отбор';
        createThought(ndb, { title: ambiguousTitle }, USER);
        createThought(ndb, { title: ambiguousTitle }, USER);
        const dupReceiverTitle = 'Дубль заголовка архива';
        const dupReceiver = createThought(ndb, { title: dupReceiverTitle }, USER);

        const ambiguousId = randomUUID();
        const dupFirstId = randomUUID();
        const dupSecondId = randomUUID();
        const archiveCreated = '2017-07-08T09:10:11.000Z';
        const manifest = minimalManifest({
          thoughts: [
            makeThought(ambiguousId, '  неоднозначный ОТБОР  ', {
              created_at: archiveCreated,
              created_at_ms: Date.parse(archiveCreated),
            }),
            makeThought(dupFirstId, '  дубль заголовка АРХИВА  '),
            makeThought(dupSecondId, dupReceiverTitle, {
              created_at: archiveCreated,
              created_at_ms: Date.parse(archiveCreated),
            }),
          ],
        });

        const result = apply(ndb, manifest, anchor.id);

        assert.equal(result.thoughtIdRemap.get(ambiguousId), ambiguousId, 'новая мысль с UUID архива');
        assert.equal(result.thoughtIdRemap.get(dupFirstId), dupReceiver.id, 'первая сопоставлена');
        assert.equal(result.thoughtIdRemap.get(dupSecondId), dupSecondId, 'вторая — новая с UUID архива');
        assert.equal(result.thoughts_updated, 1);
        assert.equal(result.thoughts_created, 2);
        assert.deepEqual(
          [...result.createdThoughtIds].sort(),
          [ambiguousId, dupSecondId].sort(),
        );
        assertWarningsShape(result.warnings);

        const ambiguousWarning = findWarning(result.warnings, 'title_match_ambiguous', ambiguousId);
        assert.ok(ambiguousWarning !== undefined);
        assert.equal(ambiguousWarning?.entity_type, 'thought');
        const duplicateWarning = findWarning(
          result.warnings,
          'duplicate_title_in_archive',
          dupSecondId,
        );
        assert.ok(duplicateWarning !== undefined);
        assert.equal(duplicateWarning?.entity_type, 'thought');

        const ambiguousRow = getThought(ndb, ambiguousId);
        const dupSecondRow = getThought(ndb, dupSecondId);
        assert.ok(ambiguousRow !== null && dupSecondRow !== null);
        assert.equal(ambiguousRow.created_at, archiveCreated, 'Q6: created_at новой из архива');
        assert.equal(dupSecondRow.created_at, archiveCreated);
        assert.equal(dupSecondRow.title, dupReceiverTitle);
        assert.equal(getThought(ndb, dupReceiver.id)?.title, dupReceiverTitle, 'Q5: заголовок первой сохранён');
      } finally {
        ndb.close();
      }
    });

    it('Q4: повторный импорт дубля заголовка в архиве идемпотентен — лишняя мысль не создаётся', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const anchor = createThought(ndb, { title: 'Якорь Q4 повтор дубля' }, USER);
        const outerParent = createThought(ndb, { title: 'Внешний родитель повтора' }, USER);
        const receiverTitle = 'Дубль заголовка архива';
        const receiver = createThought(ndb, { title: receiverTitle }, USER);
        createLink(
          ndb,
          { source_id: outerParent.id, target_id: receiver.id, type_id: null },
          USER,
        );
        const firstId = randomUUID();
        const secondId = randomUUID();
        const manifest = minimalManifest({
          thoughts: [
            makeThought(firstId, '  дубль заголовка АРХИВА  '),
            makeThought(secondId, receiverTitle),
          ],
        });
        const countMatches = (): number =>
          (
            ndb
              .prepare('SELECT COUNT(*) AS cnt FROM thoughts_v WHERE title_norm = ?')
              .get(normalizeTitle(receiverTitle)) as { cnt: number }
          ).cnt;

        const first = apply(ndb, manifest, anchor.id);
        assertWarningsShape(first.warnings);
        assert.equal(first.thoughts_updated, 1);
        assert.equal(first.thoughts_created, 1);
        assert.equal(first.thoughtIdRemap.get(firstId), receiver.id, 'первая сопоставлена');
        assert.equal(first.thoughtIdRemap.get(secondId), secondId, 'вторая — новая с UUID архива');
        assert.ok(findWarning(first.warnings, 'duplicate_title_in_archive', secondId) !== undefined);
        assert.equal(countMatches(), 2);

        const second = apply(ndb, manifest, anchor.id);
        assertWarningsShape(second.warnings);
        assert.equal(second.thoughts_created, 0, 'повтор не создаёт лишнюю мысль');
        assert.equal(second.thoughts_updated, 2);
        assert.equal(second.thoughtIdRemap.get(firstId), receiver.id);
        assert.equal(second.thoughtIdRemap.get(secondId), secondId);
        assert.equal(countMatches(), 2, 'число мыслей с заголовком не выросло');
        assert.equal(findWarning(second.warnings, 'title_match_ambiguous', firstId), undefined);
        assert.equal(findWarning(second.warnings, 'duplicate_title_in_archive', secondId), undefined);
        assert.equal(getThought(ndb, receiver.id)?.title, receiverTitle);
        assert.equal(getThought(ndb, secondId)?.title, receiverTitle);
      } finally {
        ndb.close();
      }
    });

    it('Q14/Q6: неактивные и корзина участвуют; флаги приёмника сохраняются; новые — из архива', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const anchor = createThought(ndb, { title: 'Якорь Q14' }, USER);
        const inactive = createThought(
          ndb,
          { title: 'Неактивная цель', active: false },
          USER,
        );
        const trashed = createThought(ndb, { title: 'Цель в корзине' }, USER);
        updateThought(ndb, trashed.id, { marked_for_deletion: true }, undefined, USER);
        const inactiveBefore = getThought(ndb, inactive.id);
        const trashedBefore = getThought(ndb, trashed.id);
        assert.ok(inactiveBefore !== null && trashedBefore !== null);

        const archiveInactiveId = randomUUID();
        const archiveTrashedId = randomUUID();
        const newId = randomUUID();
        const archiveCreated = '2016-02-03T04:05:06.000Z';
        const markedAt = '2016-02-04T04:05:06.000Z';
        const manifest = minimalManifest({
          thoughts: [
            makeThought(archiveInactiveId, 'Неактивная цель', { active: true, marked_for_deletion: false }),
            makeThought(archiveTrashedId, 'Цель в корзине', { active: true, marked_for_deletion: false }),
            makeThought(newId, 'Новая неактивная в корзине', {
              active: false,
              marked_for_deletion: true,
              marked_for_deletion_at: markedAt,
              marked_for_deletion_by: 'archive-user',
              created_at: archiveCreated,
              created_at_ms: Date.parse(archiveCreated),
              updated_at: '2016-02-03T04:05:07.000Z',
              updated_at_ms: Date.parse('2016-02-03T04:05:07.000Z'),
            }),
          ],
        });

        const result = apply(ndb, manifest, anchor.id);

        assertWarningsShape(result.warnings);
        assert.equal(result.thoughtIdRemap.get(archiveInactiveId), inactive.id);
        assert.equal(result.thoughtIdRemap.get(archiveTrashedId), trashed.id);
        assert.equal(result.thoughtIdRemap.get(newId), newId);
        assert.equal(result.thoughts_updated, 2);
        assert.equal(result.thoughts_created, 1);

        const inactiveWarning = findWarning(result.warnings, 'property_value_conflict', inactive.id);
        assert.ok(inactiveWarning !== undefined);
        assert.equal(inactiveWarning?.details?.property, 'active');
        assert.equal(inactiveWarning?.details?.existing_value, false);
        assert.equal(inactiveWarning?.details?.imported_value, true);

        const trashWarning = findWarning(result.warnings, 'property_value_conflict', trashed.id);
        assert.ok(trashWarning !== undefined);
        assert.equal(trashWarning?.details?.property, 'marked_for_deletion');
        assert.equal(trashWarning?.details?.existing_value, true);
        assert.equal(trashWarning?.details?.imported_value, false);

        const inactiveAfter = getThought(ndb, inactive.id);
        const trashedAfter = getThought(ndb, trashed.id);
        const newAfter = getThought(ndb, newId);
        assert.ok(inactiveAfter !== null && trashedAfter !== null && newAfter !== null);
        assert.equal(inactiveAfter.active, false, 'флаг активности приёмника сохранён');
        assert.equal(inactiveAfter.created_at, inactiveBefore.created_at, 'Q6: created_at не меняется');
        assert.equal(trashedAfter.marked_for_deletion, true, 'корзина приёмника сохранена');
        assert.equal(trashedAfter.created_at, trashedBefore.created_at);

        assert.equal(newAfter.active, false, 'у новой флаги из архива');
        assert.equal(newAfter.marked_for_deletion, true);
        assert.equal(newAfter.marked_for_deletion_at, markedAt);
        assert.equal(newAfter.marked_for_deletion_by, 'archive-user');
        assert.equal(newAfter.created_at, archiveCreated, 'Q6: created_at новой из архива');
        assert.ok(Date.parse(newAfter.updated_at) > Date.parse(archiveCreated), 'updated_at — момент импорта');
      } finally {
        ndb.close();
      }
    });

    it('2.3: постоянник и хронология дописываются без задвоения; хронология ищется по ID, затем по периоду+заголовку', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const anchor = createThought(ndb, { title: 'Якорь комментариев' }, USER);
        const thoughtId = randomUUID();
        const permId = randomUUID();
        const chrono1Id = randomUUID();
        const chrono2Id = randomUUID();
        const chronoEmptyId = randomUUID();
        const from = '2025-01-02T03:04:05.000Z';
        const to = '2025-01-02T05:00:00.000Z';
        const emptyFrom = '2025-02-02T00:00:00.000Z';
        const baseThought = makeThought(thoughtId, 'Мысль комментариев');

        const firstManifest = minimalManifest({
          thoughts: [baseThought],
          comments: [
            makeComment('thought', thoughtId, permId, 'permanent', 'Первый текст'),
            makeComment('thought', thoughtId, chrono1Id, 'chronological', 'Хроно текст', {
              title: 'Событие',
              valid_from: from,
              valid_to: to,
            }),
            makeComment('thought', thoughtId, chrono2Id, 'chronological', 'Другое', {
              title: 'Другое',
              valid_from: from,
              valid_to: to,
            }),
            makeComment('thought', thoughtId, chronoEmptyId, 'chronological', 'Пусто', {
              title: 'Пустое окончание',
              valid_from: emptyFrom,
              valid_to: null,
            }),
          ],
        });
        const first = apply(ndb, firstManifest, anchor.id);
        assert.equal(first.thoughts_created, 1);
        assert.equal(first.chronological_comments_added, 3);
        assert.equal(first.permanent_comments_updated, 0);
        assertWarningsShape(first.warnings);

        const permNewId = randomUUID();
        const chrono3Id = randomUUID();
        const chronoEmpty2Id = randomUUID();
        const secondManifest = minimalManifest({
          thoughts: [makeThought(thoughtId, 'Мысль комментариев')],
          comments: [
            makeComment('thought', thoughtId, permNewId, 'permanent', 'Второй текст'),
            makeComment('thought', thoughtId, chrono1Id, 'chronological', 'Хроно текст — доп', {
              title: 'Событие',
              valid_from: from,
              valid_to: to,
            }),
            // Моменты с поясом +02:00 равны UTC-инстансам from/to; заголовок с
            // пробелами и регистром нормализуется — совпадение с chrono1Id.
            makeComment('thought', thoughtId, chrono3Id, 'chronological', 'Хроно третье', {
              title: '  СОБЫТИЕ  ',
              valid_from: '2025-01-02T05:04:05+02:00',
              valid_to: '2025-01-02T07:00:00+02:00',
            }),
            // Пустое окончание равно пустому (норма Q10).
            makeComment('thought', thoughtId, chronoEmpty2Id, 'chronological', 'Пусто доп', {
              title: '  пустое ОКОНЧАНИЕ  ',
              valid_from: emptyFrom,
              valid_to: null,
            }),
          ],
        });
        const second = apply(ndb, secondManifest, anchor.id);

        assertWarningsShape(second.warnings);
        assert.equal(second.permanent_comments_updated, 1);
        assert.equal(second.chronological_comments_added, 0, 'совпавшая запись не добавлена');
        assert.deepEqual(
          [...second.updatedCommentIds].sort(),
          [permId, chrono1Id, chronoEmptyId].sort(),
        );

        const commentRows = ndb
          .prepare('SELECT id, kind, body_md FROM comments_v WHERE owner_id = ? ORDER BY id')
          .all(thoughtId) as Array<{ id: string; kind: string; body_md: string }>;
        assert.equal(commentRows.length, 4, 'дублей записей нет');

        const permanent = ndb
          .prepare("SELECT id, body_md FROM comments_v WHERE owner_type = 'thought' AND owner_id = ? AND kind = 'permanent'")
          .get(thoughtId) as { id: string; body_md: string };
        assert.equal(permanent.id, permId, 'постоянник адресуется по владельцу');
        assert.equal(permanent.body_md, 'Первый текст\n\nВторой текст');

        const chrono1 = ndb
          .prepare('SELECT body_md FROM comments_v WHERE id = ?')
          .get(chrono1Id) as { body_md: string };
        assert.equal(
          chrono1.body_md,
          'Хроно текст\n\nХроно текст — доп\n\nХроно третье',
          'хроно по ID и по периоду+заголовку дописано в конец без дубля',
        );
        const chrono2 = ndb
          .prepare('SELECT body_md FROM comments_v WHERE id = ?')
          .get(chrono2Id) as { body_md: string };
        assert.equal(chrono2.body_md, 'Другое', 'запись с другим заголовком не тронута');
        const chronoEmpty = ndb
          .prepare('SELECT body_md FROM comments_v WHERE id = ?')
          .get(chronoEmptyId) as { body_md: string };
        assert.equal(chronoEmpty.body_md, 'Пусто\n\nПусто доп', 'пустое окончание равно пустому');

        // Повторный импорт: тексты уже в текущих — UPDATE и счётчиков нет.
        const repeat = apply(ndb, secondManifest, anchor.id);
        assertWarningsShape(repeat.warnings);
        assert.equal(repeat.permanent_comments_updated, 0);
        assert.equal(repeat.chronological_comments_added, 0);
        assert.deepEqual(repeat.updatedCommentIds, []);
        const rowsAfterRepeat = ndb
          .prepare('SELECT id, body_md FROM comments_v WHERE owner_id = ? ORDER BY id')
          .all(thoughtId) as Array<{ id: string; body_md: string }>;
        assert.equal(rowsAfterRepeat.length, 4);
        assert.equal(
          rowsAfterRepeat.find((r) => r.id === permId)?.body_md,
          'Первый текст\n\nВторой текст',
          'текст постоянника не задвоен',
        );
        assert.equal(
          rowsAfterRepeat.find((r) => r.id === chrono1Id)?.body_md,
          'Хроно текст\n\nХроно текст — доп\n\nХроно третье',
        );
        assert.equal(
          rowsAfterRepeat.find((r) => r.id === chronoEmptyId)?.body_md,
          'Пусто\n\nПусто доп',
        );
      } finally {
        ndb.close();
      }
    });

    it('2.3: свойства дополняются, множества объединяются, скалярный конфликт — property_value_conflict, отсутствующее не удаляется', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const anchor = createThought(ndb, { title: 'Якорь свойств' }, USER);
        const thoughtId = randomUUID();
        const pScalarId = randomUUID();
        const pMultiId = randomUUID();
        const pFillId = randomUUID();
        const pKeepId = randomUUID();
        const properties = [
          makeProperty(pScalarId, 'Скаляр слияния'),
          makeProperty(pMultiId, 'Множество слияния', { multiple: true }),
          makeProperty(pFillId, 'Заполняемое слияния'),
          makeProperty(pKeepId, 'Локальное сохранённое'),
        ];
        const firstManifest = minimalManifest({
          properties,
          thoughts: [makeThought(thoughtId, 'Мысль свойств')],
          property_values: [
            makePropertyValue('thought', thoughtId, pScalarId, 'старое'),
            makePropertyValue('thought', thoughtId, pMultiId, ['a', 'b']),
            makePropertyValue('thought', thoughtId, pKeepId, 'локальное'),
          ],
        });
        const first = apply(ndb, firstManifest, anchor.id);
        assertWarningsShape(first.warnings);
        assert.equal(first.property_values_set, 3);

        const secondManifest = minimalManifest({
          properties,
          thoughts: [makeThought(thoughtId, 'Мысль свойств')],
          property_values: [
            makePropertyValue('thought', thoughtId, pScalarId, 'новое'),
            makePropertyValue('thought', thoughtId, pMultiId, ['b', 'c']),
            makePropertyValue('thought', thoughtId, pFillId, 'заполнено'),
          ],
        });
        const second = apply(ndb, secondManifest, anchor.id);

        assertWarningsShape(second.warnings);
        const conflict = findWarning(second.warnings, 'property_value_conflict', thoughtId);
        assert.ok(conflict !== undefined);
        assert.equal(conflict?.entity_type, 'thought');
        assert.deepEqual(conflict?.details, {
          property: pScalarId,
          existing_value: 'старое',
          imported_value: 'новое',
        });

        const readValues = (): Map<string, string | null> => {
          const rows = ndb
            .prepare(
              'SELECT property_id, value_text FROM property_values_v WHERE owner_type = ? AND owner_id = ?',
            )
            .all('thought', thoughtId) as Array<{ property_id: string; value_text: string | null }>;
          return new Map(rows.map((r) => [r.property_id, r.value_text]));
        };
        const afterSecond = readValues();
        assert.equal(afterSecond.size, 4, 'отсутствующее в архиве значение не удалено');
        assert.equal(afterSecond.get(pScalarId), 'старое', 'скалярное значение не перезаписано');
        assert.deepEqual(
          JSON.parse(afterSecond.get(pMultiId) ?? 'null'),
          ['a', 'b', 'c'],
          'множественное значение объединено без дублей',
        );
        assert.equal(afterSecond.get(pFillId), 'заполнено', 'пустое дополнено импортируемым');
        assert.equal(afterSecond.get(pKeepId), 'локальное');

        // Манифест без значений свойств: существующие значения остаются.
        const third = apply(
          ndb,
          minimalManifest({
            properties,
            thoughts: [makeThought(thoughtId, 'Мысль свойств')],
          }),
          anchor.id,
        );
        assertWarningsShape(third.warnings);
        const afterThird = readValues();
        assert.equal(afterThird.size, 4);
        assert.equal(afterThird.get(pScalarId), 'старое');
        assert.equal(afterThird.get(pKeepId), 'локальное');
      } finally {
        ndb.close();
      }
    });

    it('2.3/Q13: вложения мыслей — URL по адресу, файл по имени+размеру, reuse хеша, пропуск без бинарника', async () => {
      const ctx = await buildRestContext();
      try {
        const thoughtId = randomUUID();
        const urlA = randomUUID();
        const fileA = randomUUID();
        const hello = Buffer.from('hello');
        const initialManifest = minimalManifest({
          thoughts: [makeThought(thoughtId, 'Мысль вложений')],
          attachments: [
            makeAttachment('thought', thoughtId, urlA, 'url', {
              url: 'https://example.com/a',
              title: 'Ссылка A',
            }),
            makeAttachment('thought', thoughtId, fileA, 'file', {
              file_path: 'doc.txt',
              file_size: hello.length,
              title: 'Документ',
            }),
          ],
        });
        const initial = apply(
          ctx.ndb,
          initialManifest,
          ctx.homeId,
          ctx.adminId,
          new Map([['doc.txt', hello]]),
        );
        assert.equal(initial.attachments_imported, 2);
        assert.deepEqual(
          [...initial.createdAttachmentIds].sort(),
          [urlA, fileA].sort(),
        );
        assertWarningsShape(initial.warnings);

        const attachDir = path.join(path.dirname(ctx.ndb.dbPath), 'attachments');
        const filesBefore = readdirSync(attachDir).filter((name) => existsSync(path.join(attachDir, name)));
        assert.equal(filesBefore.length, 1, 'файл распакован один раз');
        const fileARowBefore = ctx.ndb
          .prepare('SELECT file_path, content_hash FROM attachments_v WHERE id = ?')
          .get(fileA) as { file_path: string; content_hash: string | null };
        assert.ok(fileARowBefore.file_path.startsWith(attachDir));
        assert.equal(readFileSync(fileARowBefore.file_path, 'utf8'), 'hello');

        const urlA2 = randomUUID();
        const urlC = randomUUID();
        const fileA2 = randomUUID();
        const fileCopy = randomUUID();
        const fileMissing = randomUUID();
        const fileMissingNull = randomUUID();
        const secondManifest = minimalManifest({
          thoughts: [makeThought(thoughtId, 'Мысль вложений')],
          attachments: [
            makeAttachment('thought', thoughtId, urlA2, 'url', {
              url: 'https://example.com/a',
              title: 'Ссылка A — архив',
              description: 'обновлено',
              position: 5,
            }),
            makeAttachment('thought', thoughtId, urlC, 'url', {
              url: 'https://example.com/c',
              title: 'Ссылка C',
              position: 1,
            }),
            makeAttachment('thought', thoughtId, fileA2, 'file', {
              file_path: 'doc-renamed.txt',
              file_size: hello.length,
              title: 'Документ',
              description: 'новое описание',
              position: 3,
            }),
            makeAttachment('thought', thoughtId, fileCopy, 'file', {
              file_path: 'copy.txt',
              file_size: hello.length,
              title: 'Копия',
              position: 2,
            }),
            makeAttachment('thought', thoughtId, fileMissing, 'file', {
              file_path: 'missing.bin',
              file_size: 3,
              title: 'Пропажа',
            }),
            makeAttachment('thought', thoughtId, fileMissingNull, 'file', {
              file_path: null,
              file_size: 2,
              title: 'Без пути',
            }),
          ],
        });
        const second = apply(
          ctx.ndb,
          secondManifest,
          ctx.homeId,
          ctx.adminId,
          new Map([
            ['doc-renamed.txt', hello],
            ['copy.txt', hello],
          ]),
        );

        assertWarningsShape(second.warnings);
        assert.deepEqual(
          [...second.createdAttachmentIds].sort(),
          [urlC, fileCopy].sort(),
        );
        assert.deepEqual(
          [...second.updatedAttachmentIds].sort(),
          [urlA, fileA].sort(),
        );
        const missingWarning = findWarning(
          second.warnings,
          'attachment_without_binary_skipped',
          fileMissing,
        );
        assert.ok(missingWarning !== undefined);
        assert.equal(missingWarning?.entity_type, 'attachment');
        assert.ok(
          findWarning(second.warnings, 'attachment_without_binary_skipped', fileMissingNull) !== undefined,
          'файловое вложение без пути — пропуск с предупреждением',
        );
        assert.equal(second.attachments_imported, 2);
        // Единая семантика пропуска (задача 63b9f890): счётчик равен
        // plan.attachments.skip и включает пропуск без бинарника
        // (`attachment_without_binary_skipped`), а не только совпавшие вложения:
        // urlA2 + fileA2 (совпали) + fileMissing + fileMissingNull = 4.
        assert.equal(second.attachments_skipped, 4);

        const rows = ctx.ndb
          .prepare(
            `SELECT a.id, a.kind, a.url, a.file_path, a.title, a.description, a.position, a.content_hash
               FROM attachments_v a
               JOIN attachment_owners_v o ON o.attachment_id = a.id
              WHERE o.owner_type = 'thought' AND o.owner_id = ?
              ORDER BY a.id`,
          )
          .all(thoughtId) as Array<{
          id: string;
          kind: string;
          url: string | null;
          file_path: string | null;
          title: string | null;
          description: string | null;
          position: number;
          content_hash: string | null;
        }>;
        assert.equal(rows.length, 4, 'пять архивных записей → четыре строки без дублей');
        const byId = new Map(rows.map((r) => [r.id, r]));
        assert.equal(byId.get(urlA)?.title, 'Ссылка A — архив', 'URL совпал по адресу и обновлён');
        assert.equal(byId.get(urlA)?.position, 5);
        assert.equal(byId.get(urlC)?.url, 'https://example.com/c');
        assert.equal(byId.get(fileA)?.description, 'новое описание', 'файл совпал по имени+размеру');
        assert.equal(byId.get(fileA)?.position, 3);
        assert.equal(byId.get(fileA)?.file_path, fileARowBefore.file_path, 'файл переиспользован по хешу');
        const expectedHash = createHash('sha256').update(hello).digest('hex');
        assert.equal(byId.get(fileA)?.content_hash, expectedHash);
        assert.equal(byId.get(fileCopy)?.file_path, fileARowBefore.file_path, 'новый файл делит путь по хешу');
        assert.equal(byId.get(fileCopy)?.content_hash, expectedHash);
        assert.equal(byId.get(fileMissing), undefined);
        assert.equal(byId.get(fileMissingNull), undefined);

        const filesAfter = readdirSync(attachDir).filter((name) => existsSync(path.join(attachDir, name)));
        assert.equal(filesAfter.length, filesBefore.length, 'новых файлов на диске не появилось');

        // Повторный импорт того же архива идемпотентен.
        const repeat = apply(
          ctx.ndb,
          secondManifest,
          ctx.homeId,
          ctx.adminId,
          new Map([
            ['doc-renamed.txt', hello],
            ['copy.txt', hello],
          ]),
        );
        assertWarningsShape(repeat.warnings);
        assert.deepEqual(repeat.createdAttachmentIds, []);
        assert.deepEqual(repeat.updatedAttachmentIds, []);
        assert.equal(
          (ctx.ndb
            .prepare(
              `SELECT COUNT(*) AS c
                 FROM attachments_v a
                 JOIN attachment_owners_v o ON o.attachment_id = a.id
                WHERE o.owner_type = 'thought' AND o.owner_id = ?`,
            )
            .get(thoughtId) as { c: number }).c,
          4,
          'повтор не плодит вложения',
        );
        assert.equal(
          readdirSync(attachDir).filter((name) => existsSync(path.join(attachDir, name))).length,
          filesBefore.length,
        );
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('слой: надгробия мысли, комментария, значения свойства и вложения восстанавливаются с id_tombstone_restored', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertLayerA(ndb);
        const anchor = createThought(ndb, { title: 'Якорь надгробий' }, USER);
        const thoughtId = randomUUID();
        const permId = randomUUID();
        const propertyId = randomUUID();
        const initialCreated = '2021-01-01T00:00:00.000Z';
        const initialManifest = minimalManifest({
          properties: [makeProperty(propertyId, 'Свойство надгробия')],
          thoughts: [
            makeThought(thoughtId, 'Мысль под надгробием', {
              created_at: initialCreated,
              created_at_ms: Date.parse(initialCreated),
              updated_at: initialCreated,
              updated_at_ms: Date.parse(initialCreated),
            }),
          ],
          comments: [makeComment('thought', thoughtId, permId, 'permanent', 'постоянник основы')],
          property_values: [makePropertyValue('thought', thoughtId, propertyId, 'значение основы')],
        });
        const initial = apply(ndb, initialManifest, anchor.id);
        assert.equal(initial.thoughts_created, 1);
        assertWarningsShape(initial.warnings);

        ndb.useLayer(LAYER_A);
        // Вложение создаём в слое A: удаление мысли основы в слое больше не
        // надгробляет строку вложения при живом владении основы
        // (hasLiveOwnershipAnywhere, ошибка 0eb0e466) — надгробие вложения
        // в слое возникает у вложения, созданного в самом слое.
        const attachmentId = createAttachment(
          ndb,
          'thought',
          thoughtId,
          { kind: 'url', url: 'https://example.com/restore', title: 'ссылка основы' },
          USER,
        ).id;
        deleteThought(ndb, thoughtId, undefined, USER);
        assert.equal(getThought(ndb, thoughtId), null);
        const tombstones = ndb
          .prepare(
            `SELECT
               (SELECT COUNT(*) FROM thoughts WHERE id = ? AND layer_id = ? AND deleted = 1) AS thoughts,
               (SELECT COUNT(*) FROM comments WHERE id = ? AND layer_id = ? AND deleted = 1) AS comments,
               (SELECT COUNT(*) FROM property_values WHERE owner_id = ? AND layer_id = ? AND deleted = 1) AS property_values,
               (SELECT COUNT(*) FROM attachments WHERE id = ? AND layer_id = ? AND deleted = 1) AS attachments`,
          )
          .get(thoughtId, LAYER_A, permId, LAYER_A, thoughtId, LAYER_A, attachmentId, LAYER_A) as {
          thoughts: number;
          comments: number;
          property_values: number;
          attachments: number;
        };
        assert.deepEqual(tombstones, {
          thoughts: 1,
          comments: 1,
          property_values: 1,
          attachments: 1,
        });

        const archiveCreated = '2019-09-09T09:09:09.000Z';
        const restoreManifest = minimalManifest({
          properties: [makeProperty(propertyId, 'Свойство надгробия')],
          thoughts: [
            makeThought(thoughtId, 'Мысль под надгробием — архив', {
              icon: '♻️',
              created_at: archiveCreated,
              created_at_ms: Date.parse(archiveCreated),
              updated_at: archiveCreated,
              updated_at_ms: Date.parse(archiveCreated),
            }),
          ],
          comments: [makeComment('thought', thoughtId, permId, 'permanent', 'постоянник архива')],
          property_values: [makePropertyValue('thought', thoughtId, propertyId, 'значение архива')],
          attachments: [
            makeAttachment('thought', thoughtId, attachmentId, 'url', {
              url: 'https://example.com/restore-2',
              title: 'ссылка архива',
            }),
          ],
        });
        const restoreStartedMs = Date.now();
        const restored = apply(ndb, restoreManifest, anchor.id);

        assertWarningsShape(restored.warnings);
        assert.equal(restored.thoughts_updated, 1);
        assert.equal(restored.thoughts_created, 0);
        assert.deepEqual(restored.updatedThoughtIds, [thoughtId]);
        assert.equal(restored.permanent_comments_updated, 1);
        assert.deepEqual(restored.updatedCommentIds, [permId]);
        assert.equal(restored.property_values_set, 1);
        assert.equal(restored.attachments_imported, 1);
        assert.deepEqual(restored.updatedAttachmentIds, [attachmentId]);

        assert.ok(findWarning(restored.warnings, 'id_tombstone_restored', thoughtId) !== undefined);
        assert.ok(findWarning(restored.warnings, 'id_tombstone_restored', permId) !== undefined);
        assert.ok(findWarning(restored.warnings, 'id_tombstone_restored', attachmentId) !== undefined);
        const valueRestore = restored.warnings.find(
          (w) =>
            w.code === 'id_tombstone_restored' &&
            w.entity_type === 'thought' &&
            w.entity_id === thoughtId &&
            w.details?.property === propertyId,
        );
        assert.ok(valueRestore !== undefined);

        const thoughtRow = ndb
          .prepare('SELECT * FROM thoughts WHERE id = ? AND layer_id = ?')
          .get(thoughtId, LAYER_A) as {
          deleted: number;
          title: string;
          icon: string | null;
          created_at: string;
          updated_at: string;
          active: number;
        };
        assert.equal(thoughtRow.deleted, 0);
        assert.equal(thoughtRow.title, 'Мысль под надгробием — архив');
        assert.equal(thoughtRow.icon, '♻️');
        assert.equal(thoughtRow.created_at, initialCreated, 'Q6: created_at строки не меняется');
        assert.ok(
          Date.parse(thoughtRow.updated_at) >= restoreStartedMs,
          'Q6: updated_at — момент импорта',
        );
        assert.notEqual(thoughtRow.updated_at, archiveCreated);
        assert.equal(thoughtRow.active, 1);
        assert.equal(
          (ndb
            .prepare('SELECT COUNT(*) AS c FROM thoughts WHERE id = ? AND layer_id = ?')
            .get(thoughtId, LAYER_A) as { c: number }).c,
          1,
          'восстановление без дубля',
        );
        assert.equal(
          getThought(ndb, thoughtId)?.title,
          'Мысль под надгробием — архив',
        );
        assert.equal(
          (ndb.prepare('SELECT body_md FROM comments_v WHERE id = ?').get(permId) as { body_md: string }).body_md,
          'постоянник архива',
        );
        assert.equal(
          (ndb
            .prepare('SELECT value_text FROM property_values_v WHERE owner_id = ? AND property_id = ?')
            .get(thoughtId, propertyId) as { value_text: string }).value_text,
          'значение архива',
        );
        const attachmentRow = ndb
          .prepare('SELECT url, title, deleted FROM attachments WHERE id = ? AND layer_id = ?')
          .get(attachmentId, LAYER_A) as { url: string; title: string; deleted: number };
        assert.equal(attachmentRow.deleted, 0);
        assert.equal(attachmentRow.url, 'https://example.com/restore-2');
        assert.equal(attachmentRow.title, 'ссылка архива');

        ndb.useLayer(BASE_LAYER_ID);
        assert.equal(getThought(ndb, thoughtId)?.title, 'Мысль под надгробием', 'основа не тронута');
      } finally {
        ndb.close();
      }
    });

    it('REST: слияние по заголовку публикует thought.updated/comment.updated/attachment.created и не отдаёт служебные id в сводке', async () => {
      const ctx = await buildRestContext();
      try {
        const archiveId = randomUUID();
        const permId = randomUUID();
        const attachmentId = randomUUID();
        const firstManifest = minimalManifest({
          thoughts: [makeThought(archiveId, 'Цель REST слияния')],
          comments: [makeComment('thought', archiveId, permId, 'permanent', 'первое')],
          attachments: [
            makeAttachment('thought', archiveId, attachmentId, 'url', {
              url: 'https://example.com/rest',
              title: 'ссылка',
            }),
          ],
        });
        const firstResponse = await commitImport(ctx, firstManifest);
        assert.equal(firstResponse.statusCode, 200, firstResponse.body);
        const firstData = (JSON.parse(firstResponse.body) as { data?: Record<string, unknown> }).data ?? {};
        assert.equal(firstData.thoughts_created, 1);
        for (const internalKey of [
          'thoughtIdRemap',
          'createdThoughtIds',
          'createdLinkIds',
          'updatedThoughtIds',
          'updatedCommentIds',
          'createdAttachmentIds',
          'updatedAttachmentIds',
        ]) {
          assert.equal(internalKey in firstData, false, `служебный ключ ${internalKey} не в ответе`);
        }
        assert.equal(getThought(ctx.ndb, archiveId)?.title, 'Цель REST слияния');

        const seqBefore = ctx.sys.getMaxEventSeq(ctx.networkId) ?? 0;
        const archiveId2 = randomUUID();
        const permId2 = randomUUID();
        const attachmentId2 = randomUUID();
        const attachmentNew = randomUUID();
        const secondManifest = minimalManifest({
          thoughts: [makeThought(archiveId2, '  цель rest слияния  ', { icon: '♻️' })],
          comments: [makeComment('thought', archiveId2, permId2, 'permanent', 'второе')],
          attachments: [
            makeAttachment('thought', archiveId2, attachmentId2, 'url', {
              url: 'https://example.com/rest',
              title: 'ссылка — архив',
              position: 4,
            }),
            makeAttachment('thought', archiveId2, attachmentNew, 'url', {
              url: 'https://example.com/rest-new',
              title: 'новая ссылка',
              position: 1,
            }),
          ],
        });
        const secondResponse = await commitImport(ctx, secondManifest);
        assert.equal(secondResponse.statusCode, 200, secondResponse.body);
        const secondData = (JSON.parse(secondResponse.body) as { data?: Record<string, unknown> }).data ?? {};
        assertWarningsShape((secondData.warnings as ImportWarning[] | undefined) ?? []);
        assert.equal(secondData.thoughts_updated, 1);
        assert.equal(secondData.permanent_comments_updated, 1);
        assert.equal(secondData.attachments_imported, 1);
        for (const internalKey of [
          'updatedThoughtIds',
          'updatedCommentIds',
          'createdAttachmentIds',
          'updatedAttachmentIds',
        ]) {
          assert.equal(internalKey in secondData, false, `служебный ключ ${internalKey} не в ответе`);
        }

        const events = ctx.sys.readEventsAfter(ctx.networkId, seqBefore, 500) as unknown as Array<{
          type: string;
          data: Record<string, unknown>;
        }>;
        const thoughtUpdated = events.find(
          (e) => e.type === 'thought.updated' && e.data.id === archiveId,
        );
        assert.ok(thoughtUpdated !== undefined, 'thought.updated для фактического id');
        assert.equal(events.some((e) => e.type === 'thought.created' && e.data.id === archiveId2), false);

        const commentUpdated = events.find(
          (e) => e.type === 'comment.updated' && e.data.id === permId,
        );
        assert.ok(commentUpdated !== undefined, 'comment.updated для постоянника');
        assert.equal(
          (commentUpdated?.data.changes as { body_md?: string } | undefined)?.body_md,
          'первое\n\nвторое',
        );

        const attachmentEvents = events.filter((e) => e.type === 'attachment.created');
        assert.ok(
          attachmentEvents.some(
            (e) =>
              (e.data.attachment as { id?: string } | undefined)?.id === attachmentId,
          ),
          'обновлённое вложение публикует attachment.created',
        );
        assert.ok(
          attachmentEvents.some(
            (e) =>
              (e.data.attachment as { id?: string } | undefined)?.id === attachmentNew,
          ),
          'созданное вложение публикует attachment.created',
        );

        assert.equal(getThought(ctx.ndb, archiveId)?.title, 'Цель REST слияния', 'Q5: заголовок сохранён');
        assert.equal(getThought(ctx.ndb, archiveId)?.icon, '♻️');
        assert.equal(
          (ctx.ndb.prepare('SELECT body_md FROM comments_v WHERE id = ?').get(permId) as { body_md: string }).body_md,
          'первое\n\nвторое',
        );
        const attachmentRow = ctx.ndb
          .prepare('SELECT title, position FROM attachments_v WHERE id = ?')
          .get(attachmentId) as { title: string; position: number };
        assert.equal(attachmentRow.title, 'ссылка — архив');
        assert.equal(attachmentRow.position, 4);
        const targets = ctx.ndb
          .prepare('SELECT owner_type, owner_id FROM comment_targets_v WHERE comment_id = ?')
          .all(permId) as Array<{ owner_type: string; owner_id: string }>;
        assert.deepEqual(targets, [{ owner_type: 'thought', owner_id: archiveId }], 'цель на фактический id');
      } finally {
        await closeRestContext(ctx);
      }
    });
  },
);
