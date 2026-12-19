/**
 * Unit tests for the thought domain service (task C3).
 *
 * Covers: title normalisation, CRUD with optimistic version checks, protection
 * of the HOME thought, synonym handling, focus (view mark + neighbours), and
 * the inactive filter. Skipped entirely when the `better-sqlite3` native binding
 * is unavailable.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';

import { EtnError } from '@etn/shared';

import DatabaseConstructor from 'better-sqlite3';

import { createInMemoryNetworkDb } from '../src/db/network-db.js';
import type { NetworkDb } from '../src/db/network-db.js';
import { addOwners, createAttachment } from '../src/domain/attachment-service.js';
import {
  addSynonyms,
  countNeighbors,
  createThought,
  deleteThought,
  focus,
  getNeighbors,
  getThought,
  normalizeTitle,
  parseSynonyms,
  removeSynonym,
  replaceSynonyms,
  resolveThoughts,
  updateThought,
} from '../src/domain/thought-service.js';
import { setFocusPreferences } from '../src/domain/focus-service.js';
import { createLinkType } from '../src/domain/link-type-service.js';
import { createTypeProperty, getPropertyValues } from '../src/domain/property-service.js';
import { createThoughtType } from '../src/domain/thought-type-service.js';

/** True when the `better-sqlite3` native binding loads. */
function nativeAvailable(): boolean {
  try {
    const db = new DatabaseConstructor(':memory:');
    db.close();
    return true;
  } catch {
    return false;
  }
}

/** Insert a thought row directly, bypassing the service (e.g. HOME seeding). */
function seedThought(
  ndb: NetworkDb,
  overrides: Partial<{
    id: string;
    title: string;
    is_protected: number;
    is_root: number;
    active: number;
  }> = {},
): string {
  const id = overrides.id ?? randomUUID();
  const title = overrides.title ?? 'Seed';
  ndb
    .prepare(
      `INSERT INTO thoughts (id, title, title_norm, active, is_protected, is_root,
                             version, created_at, created_by, updated_at, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, 1, '2024-01-01T00:00:00Z', 'u', '2024-01-01T00:00:00Z', 'u')`,
    )
    .run(
      id,
      title,
      title.toLowerCase(),
      overrides.active ?? 1,
      overrides.is_protected ?? 0,
      overrides.is_root ?? 0,
    );
  return id;
}

/** Insert a raw link row between two seeded thoughts. */
function seedLink(ndb: NetworkDb, sourceId: string, targetId: string, active = 1): void {
  ndb
    .prepare(
      `INSERT INTO links (id, source_id, target_id, type_id, active, version,
                          created_at, updated_at, created_by, updated_by)
       VALUES (?, ?, ?, NULL, ?, 1, '2024-01-01T00:00:00Z', '2024-01-01T00:00:00Z', 'u', 'u')`,
    )
    .run(randomUUID(), sourceId, targetId, active);
}

/**
 * Insert a raw TYPED link row (non-null `type_id`) between two seeded thoughts.
 * The type must already exist in `link_types` — build it with {@link linkTypeOf}.
 */
function seedTypedLink(
  ndb: NetworkDb,
  sourceId: string,
  targetId: string,
  typeId: string,
): void {
  ndb
    .prepare(
      `INSERT INTO links (id, source_id, target_id, type_id, active, version,
                          created_at, updated_at, created_by, updated_by)
       VALUES (?, ?, ?, ?, 1, 1, '2024-01-01T00:00:00Z', '2024-01-01T00:00:00Z', 'u', 'u')`,
    )
    .run(randomUUID(), sourceId, targetId, typeId);
}

/** Create a link type through the ontology service and return its id. */
function linkTypeOf(ndb: NetworkDb, name: string, actorUserId = 'user-1'): string {
  return createLinkType(
    ndb,
    { name_forward: name, name_reverse: name },
    actorUserId,
  ).id;
}

describe(
  'thought-service',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    const USER = 'user-1';

    describe('normalisation & synonyms parsing', () => {
      it('normalizeTitle trims, NFC-normalises and lowercases', () => {
        assert.equal(normalizeTitle('  HÉLLO  '), 'héllo');
        // NFD (e + combining accent) collapses to NFC é.
        assert.equal(normalizeTitle('Cafe\u0301'), 'café');
      });

      it('parseSynonyms splits comma strings and dedups by normalised form', () => {
        assert.deepEqual(parseSynonyms('Alpha, beta , ALPHA'), ['Alpha', 'beta']);
        assert.deepEqual(parseSynonyms(['X', ' x ', '', 'y']), ['X', 'y']);
        assert.deepEqual(parseSynonyms(undefined), []);
      });
    });

    describe('createThought', () => {
      it('generates title_norm and persists synonyms', () => {
        const ndb = createInMemoryNetworkDb();
        try {
          const t = createThought(ndb, { title: '  Café  ', synonyms: ['espresso', 'java'] }, USER);
          assert.equal(t.title, 'Café');
          assert.equal(t.version, 1);
          assert.deepEqual(t.synonyms.sort(), ['espresso', 'java']);

          const row = ndb.prepare('SELECT title_norm FROM thoughts WHERE id = ?').get(t.id) as {
            title_norm: string;
          };
          assert.equal(row.title_norm, 'café');
        } finally {
          ndb.close();
        }
      });

      it('rejects an empty or over-long title', () => {
        const ndb = createInMemoryNetworkDb();
        try {
          assert.throws(
            () => createThought(ndb, { title: '   ' }, USER),
            (e: unknown) => e instanceof EtnError && e.code === 'VALIDATION_ERROR',
          );
          assert.throws(
            () => createThought(ndb, { title: 'x'.repeat(500) }, USER),
            (e: unknown) => e instanceof EtnError && e.code === 'VALIDATION_ERROR',
          );
        } finally {
          ndb.close();
        }
      });

      it('creates an inline child link atomically', () => {
        const ndb = createInMemoryNetworkDb();
        try {
          const parent = createThought(ndb, { title: 'Parent' }, USER);
          // direction: 'parent' — target (parent) becomes the source of a
          // link to the new thought (new thought hangs under target).
          const child = createThought(
            ndb,
            { title: 'Child', create_link: { direction: 'parent', target_thought_id: parent.id } },
            USER,
          );
          const link = ndb.prepare('SELECT source_id, target_id FROM links').get() as {
            source_id: string;
            target_id: string;
          };
          assert.equal(link.source_id, parent.id);
          assert.equal(link.target_id, child.id);
        } finally {
          ndb.close();
        }
      });

      it('applies the type\'s effective default property values (bug 2976daa1)', () => {
        const ndb = createInMemoryNetworkDb();
        try {
          const tt = createThoughtType(ndb, { name: 'Работа' }, USER);
          createTypeProperty(ndb, 'thought_type', tt.id, {
            key: 'статус',
            value_type: 'text',
            config: { default_value: 'черновик' },
          }, USER);
          // A property with no default must stay unset.
          createTypeProperty(ndb, 'thought_type', tt.id, { key: 'note', value_type: 'text' }, USER);

          const t = createThought(ndb, { title: 'Задача X', type_id: tt.id }, USER);
          const values = getPropertyValues(ndb, 'thought', t.id);
          assert.equal(values.length, 1);
          assert.equal(values[0]?.value, 'черновик');
        } finally {
          ndb.close();
        }
      });

      it('leaves an untyped thought without any property values', () => {
        const ndb = createInMemoryNetworkDb();
        try {
          const t = createThought(ndb, { title: 'Untyped' }, USER);
          assert.deepEqual(getPropertyValues(ndb, 'thought', t.id), []);
        } finally {
          ndb.close();
        }
      });

      it('rolls back the thought when an inline link target is missing', () => {
        const ndb = createInMemoryNetworkDb();
        try {
          assert.throws(
            () =>
              createThought(
                ndb,
                { title: 'X', create_link: { direction: 'parent', target_thought_id: 'nope' } },
                USER,
              ),
            (e: unknown) => e instanceof EtnError && e.code === 'NOT_FOUND',
          );
          assert.equal(
            (ndb.prepare('SELECT COUNT(*) AS c FROM thoughts').get() as { c: number }).c,
            0,
          );
        } finally {
          ndb.close();
        }
      });
    });

    describe('updateThought', () => {
      it('updates only the supplied fields and bumps version', () => {
        const ndb = createInMemoryNetworkDb();
        try {
          const t = createThought(ndb, { title: 'Original', icon: '🔧' }, USER);
          const updated = updateThought(
            ndb,
            t.id,
            { title: 'Renamed', active: false },
            t.version,
            USER,
          );
          assert.equal(updated.title, 'Renamed');
          assert.equal(updated.active, false);
          assert.equal(updated.icon, '🔧', 'icon untouched');
          assert.equal(updated.version, t.version + 1);
        } finally {
          ndb.close();
        }
      });

      it('returns VERSION_CONFLICT when expectedVersion does not match', () => {
        const ndb = createInMemoryNetworkDb();
        try {
          const t = createThought(ndb, { title: 'V' }, USER);
          assert.throws(
            () => updateThought(ndb, t.id, { title: 'Other' }, t.version + 5, USER),
            (e: unknown) => e instanceof EtnError && e.code === 'VERSION_CONFLICT',
          );
          assert.equal(getThought(ndb, t.id)?.title, 'V');
        } finally {
          ndb.close();
        }
      });

      it('forbids deactivating the root thought', () => {
        const ndb = createInMemoryNetworkDb();
        try {
          const homeId = seedThought(ndb, { title: 'HOME', is_root: 1, is_protected: 1 });
          assert.throws(
            () => updateThought(ndb, homeId, { active: false }, 1, USER),
            (e: unknown) => e instanceof EtnError && e.code === 'PROTECTED_ENTITY',
          );
        } finally {
          ndb.close();
        }
      });

      it('replaces synonyms when the field is present', () => {
        const ndb = createInMemoryNetworkDb();
        try {
          const t = createThought(ndb, { title: 'T', synonyms: ['old'] }, USER);
          const updated = updateThought(ndb, t.id, { synonyms: ['new1', 'new2'] }, t.version, USER);
          assert.deepEqual(updated.synonyms.sort(), ['new1', 'new2']);
        } finally {
          ndb.close();
        }
      });

      describe('icon_attachment_id (L16)', () => {
        /** An image file attachment owned by the given thought. */
        const seedIconAttachment = (ndb: NetworkDb, thoughtId: string): string =>
          createAttachment(
            ndb,
            'thought',
            thoughtId,
            { kind: 'file', file_path: 'pic.png', mime_type: 'image/png' },
            USER,
          ).id;

        it('accepts an image attachment of the same thought', () => {
          const ndb = createInMemoryNetworkDb();
          try {
            const t = createThought(ndb, { title: 'T' }, USER);
            const attachmentId = seedIconAttachment(ndb, t.id);
            const updated = updateThought(
              ndb,
              t.id,
              {
                icon: 'data:image/png;base64,AAAA',
                icon_kind: 'image',
                icon_attachment_id: attachmentId,
              },
              t.version,
              USER,
            );
            assert.equal(updated.icon_attachment_id, attachmentId);
          } finally {
            ndb.close();
          }
        });

        it('rejects an attachment owned by another thought', () => {
          const ndb = createInMemoryNetworkDb();
          try {
            const a = createThought(ndb, { title: 'A' }, USER);
            const b = createThought(ndb, { title: 'B' }, USER);
            const attachmentId = seedIconAttachment(ndb, b.id);
            assert.throws(
              () =>
                updateThought(
                  ndb,
                  a.id,
                  { icon: 'data:image/png;base64,AAAA', icon_attachment_id: attachmentId },
                  a.version,
                  USER,
                ),
              (e: unknown) => e instanceof EtnError && e.code === 'VALIDATION_ERROR',
            );
          } finally {
            ndb.close();
          }
        });

        it('accepts a foreign image attachment once this thought becomes its owner (0.12.1)', () => {
          const ndb = createInMemoryNetworkDb();
          try {
            const a = createThought(ndb, { title: 'A' }, USER);
            const b = createThought(ndb, { title: 'B' }, USER);
            const attachmentId = seedIconAttachment(ndb, b.id);
            // Клиентский сценарий «выбрать недавнюю иконку из другого объекта»:
            // объект сначала становится владельцем вложения (addOwners), и лишь
            // затем валидация иконки по ЖИВОМУ ВЛАДЕНИЮ (hasOwnership, 0.12.1,
            // задача 08869cfc) пропускает ссылку на чужую прежде картинку.
            addOwners(ndb, attachmentId, 'thought', [a.id], USER);
            const updated = updateThought(
              ndb,
              a.id,
              {
                icon: 'data:image/png;base64,AAAA',
                icon_kind: 'image',
                icon_attachment_id: attachmentId,
              },
              a.version,
              USER,
            );
            assert.equal(updated.icon_attachment_id, attachmentId);
          } finally {
            ndb.close();
          }
        });

        it('rejects a non-image attachment', () => {
          const ndb = createInMemoryNetworkDb();
          try {
            const t = createThought(ndb, { title: 'T' }, USER);
            const attachmentId = createAttachment(
              ndb,
              'thought',
              t.id,
              { kind: 'file', file_path: 'notes.txt', mime_type: 'text/plain' },
              USER,
            ).id;
            assert.throws(
              () =>
                updateThought(
                  ndb,
                  t.id,
                  { icon: 'data:image/png;base64,AAAA', icon_attachment_id: attachmentId },
                  t.version,
                  USER,
                ),
              (e: unknown) => e instanceof EtnError && e.code === 'VALIDATION_ERROR',
            );
          } finally {
            ndb.close();
          }
        });

        it('clears the link when the icon becomes an emoji', () => {
          const ndb = createInMemoryNetworkDb();
          try {
            const t = createThought(ndb, { title: 'T' }, USER);
            const attachmentId = seedIconAttachment(ndb, t.id);
            updateThought(
              ndb,
              t.id,
              { icon: 'data:image/png;base64,AAAA', icon_attachment_id: attachmentId },
              t.version,
              USER,
            );
            const updated = updateThought(ndb, t.id, { icon: '🔧', icon_kind: 'emoji' }, 2, USER);
            assert.equal(updated.icon_attachment_id, null);
          } finally {
            ndb.close();
          }
        });

        it('clears the link when the icon is replaced without one', () => {
          const ndb = createInMemoryNetworkDb();
          try {
            const t = createThought(ndb, { title: 'T' }, USER);
            const attachmentId = seedIconAttachment(ndb, t.id);
            updateThought(
              ndb,
              t.id,
              { icon: 'data:image/png;base64,AAAA', icon_attachment_id: attachmentId },
              t.version,
              USER,
            );
            const updated = updateThought(
              ndb,
              t.id,
              { icon: 'https://example.com/icon.png', icon_kind: 'image' },
              2,
              USER,
            );
            assert.equal(updated.icon_attachment_id, null);
          } finally {
            ndb.close();
          }
        });
      });
    });

    describe('deleteThought', () => {
      it('refuses to delete a protected thought', () => {
        const ndb = createInMemoryNetworkDb();
        try {
          const homeId = seedThought(ndb, { title: 'HOME', is_root: 1, is_protected: 1 });
          assert.throws(
            () => deleteThought(ndb, homeId, 1, USER),
            (e: unknown) => e instanceof EtnError && e.code === 'PROTECTED_ENTITY',
          );
        } finally {
          ndb.close();
        }
      });

      it('cascades synonyms, links and polymorphic owners', () => {
        const ndb = createInMemoryNetworkDb();
        try {
          const a = createThought(ndb, { title: 'A', synonyms: ['syn'] }, USER);
          const b = createThought(ndb, { title: 'B' }, USER);
          seedLink(ndb, a.id, b.id);
          // Polymorphic owner without SQL FK on the thought.
          ndb
            .prepare(
              "INSERT INTO comments (id,owner_type,owner_id,kind,body_md,body_html,valid_from,version,created_at,updated_at,created_by,updated_by) VALUES ('c1','thought',?,'chronological','x','x','2024',1,'2024','2024','u','u')",
            )
            .run(a.id);
          deleteThought(ndb, a.id, 1, USER);
          assert.equal(getThought(ndb, a.id), null);
          assert.equal(
            (ndb.prepare('SELECT COUNT(*) AS c FROM thought_synonyms').get() as { c: number }).c,
            0,
          );
          assert.equal(
            (ndb.prepare('SELECT COUNT(*) AS c FROM links').get() as { c: number }).c,
            0,
            'links cascade-deleted',
          );
          assert.equal(
            (ndb.prepare('SELECT COUNT(*) AS c FROM comments').get() as { c: number }).c,
            0,
            'comments on the thought cleaned up',
          );
        } finally {
          ndb.close();
        }
      });
    });

    describe('synonym helpers', () => {
      it('adds, removes and replaces synonyms', () => {
        const ndb = createInMemoryNetworkDb();
        try {
          const t = createThought(ndb, { title: 'T', synonyms: ['one'] }, USER);
          assert.deepEqual(addSynonyms(ndb, t.id, 'two, three'), ['one', 'three', 'two']);
          assert.deepEqual(removeSynonym(ndb, t.id, 'TWO'), ['one', 'three']);
          assert.deepEqual(replaceSynonyms(ndb, t.id, 'only'), ['only']);
        } finally {
          ndb.close();
        }
      });
    });

    describe('focus & neighbours', () => {
      it('records a view mark and returns parents/children/siblings', () => {
        const ndb = createInMemoryNetworkDb();
        try {
          // Graph: P -> FOCUS, FOCUS -> C1, FOCUS -> C2(inactive), P -> SIB.
          const p = seedThought(ndb, { title: 'Parent' });
          const focusId = seedThought(ndb, { title: 'Focus' });
          const c1 = seedThought(ndb, { title: 'Child1' });
          const c2 = seedThought(ndb, { title: 'Child2', active: 0 });
          const sib = seedThought(ndb, { title: 'Sibling' });
          seedLink(ndb, p, focusId);
          seedLink(ndb, focusId, c1);
          seedLink(ndb, focusId, c2);
          seedLink(ndb, p, sib);

          const res = focus(ndb, USER, focusId);
          assert.equal(res.focused.id, focusId);
          assert.deepEqual(
            res.parents.map((n) => n.id),
            [p],
          );
          assert.deepEqual(
            res.children.map((n) => n.id),
            [c1],
            'inactive child hidden by default',
          );
          assert.deepEqual(
            res.siblings.map((n) => n.id),
            [sib],
          );
          // Per-zone sort defaults to 'created' when no preference is set.
          assert.deepEqual(res.sorts, {
            parents: { sort: 'created', order: 'asc' },
            children: { sort: 'created', order: 'asc' },
            siblings: { sort: 'created', order: 'asc' },
          });

          // Edges among visible thoughts include focus↔neighbour and
          // neighbour↔neighbour (P→SIB). C2 is inactive and hidden, so its edge
          // is absent until showInactive.
          const pairs = (r: typeof res) =>
            r.edges.map((e) => `${e.source_id}->${e.target_id}`).sort();
          assert.deepEqual(pairs(res), [`${p}->${focusId}`, `${focusId}->${c1}`, `${p}->${sib}`].sort());

          const view = ndb
            .prepare(
              'SELECT last_viewed_at FROM thought_views WHERE user_id = ? AND thought_id = ?',
            )
            .get(USER, focusId) as { last_viewed_at: string } | undefined;
          assert.ok(view?.last_viewed_at);

          // showInactive surfaces the inactive child.
          const resAll = focus(ndb, USER, focusId, { showInactive: true });
          assert.deepEqual(resAll.children.map((n) => n.id).sort(), [c1, c2].sort());
          // With C2 visible, its edge from the focus is included too.
          assert.deepEqual(pairs(resAll), [
            `${p}->${focusId}`,
            `${focusId}->${c1}`,
            `${focusId}->${c2}`,
            `${p}->${sib}`,
          ].sort());
        } finally {
          ndb.close();
        }
      });

      it('applies the stored sort preference to the siblings zone', () => {
        const ndb = createInMemoryNetworkDb();
        try {
          // Graph: P -> FOCUS, P -> SIB-A, P -> SIB-B (both siblings of FOCUS).
          const p = seedThought(ndb, { title: 'Parent' });
          const focusId = seedThought(ndb, { title: 'Focus' });
          const sibA = seedThought(ndb, { title: 'SibA' });
          const sibB = seedThought(ndb, { title: 'SibB' });
          seedLink(ndb, p, focusId);
          seedLink(ndb, p, sibA);
          seedLink(ndb, p, sibB);
          // Deterministic creation order (seedThought shares one millisecond).
          ndb.prepare('UPDATE thoughts SET created_at = ? WHERE id = ?')
            .run('2024-01-01T00:00:01Z', sibA);
          ndb.prepare('UPDATE thoughts SET created_at = ? WHERE id = ?')
            .run('2024-01-01T00:00:02Z', sibB);

          // Default: created/asc — SIB-A created before SIB-B.
          assert.deepEqual(focus(ndb, USER, focusId).siblings.map((n) => n.id), [sibA, sibB]);

          // The stored siblings preference must drive the zone order.
          setFocusPreferences(ndb, USER, focusId, {
            dir: 'siblings',
            sort: 'alpha',
            order: 'desc',
          });
          assert.deepEqual(
            focus(ndb, USER, focusId).siblings.map((n) => n.id),
            [sibB, sibA],
            'siblings zone must honour the stored alpha/desc preference',
          );
        } finally {
          ndb.close();
        }
      });

      it('keeps zone membership exclusive: focus > parents > children > siblings', () => {
        const ndb = createInMemoryNetworkDb();
        try {
          // Graph: P -> FOCUS; FOCUS -> DUP (also P -> DUP: child of a parent);
          // P -> SIB (plain sibling); P2 -> FOCUS where P2 is also a sibling
          // (P -> P2) — parents must win over both other zones.
          const p = seedThought(ndb, { title: 'Parent' });
          const focusId = seedThought(ndb, { title: 'Focus' });
          const dup = seedThought(ndb, { title: 'DupChildAndSibling' });
          const sib = seedThought(ndb, { title: 'Sibling' });
          const p2 = seedThought(ndb, { title: 'ParentAndSibling' });
          seedLink(ndb, p, focusId);
          seedLink(ndb, focusId, dup);
          seedLink(ndb, p, dup);
          seedLink(ndb, p, sib);
          seedLink(ndb, p, p2);
          seedLink(ndb, p2, focusId);

          const res = focus(ndb, USER, focusId);
          assert.deepEqual(
            res.parents.map((n) => n.id).sort(),
            [p, p2].sort(),
            'parents win over children/siblings',
          );
          assert.deepEqual(
            res.children.map((n) => n.id),
            [dup],
            'child of focus + of a parent stays in children only',
          );
          assert.deepEqual(
            res.siblings.map((n) => n.id),
            [sib],
            'siblings get only thoughts claimed by no other zone',
          );
          // No thought (including the focus) appears in two zones.
          const all = [...res.parents, ...res.children, ...res.siblings].map((n) => n.id);
          assert.equal(new Set(all).size, all.length);
          assert.ok(!all.includes(focusId));
        } finally {
          ndb.close();
        }
      });

      it('getNeighbors honours the dir parameter', () => {
        const ndb = createInMemoryNetworkDb();
        try {
          const a = seedThought(ndb, { title: 'A' });
          const b = seedThought(ndb, { title: 'B' });
          seedLink(ndb, a, b);
          assert.deepEqual(
            getNeighbors(ndb, b, 'parents').map((n) => n.id),
            [a],
          );
          assert.deepEqual(
            getNeighbors(ndb, a, 'children').map((n) => n.id),
            [b],
          );
        } finally {
          ndb.close();
        }
      });

      // Аудит чтения графа 12.12.2026: `viewed`/`manual` — пользовательские
      // сортировки (docs/11-settings-and-state.md §3.2). Без `userId` JOIN
      // `thought_views`/`user_focus_order` не добавлялся, а ORDER BY на него
      // ссылался — вызов падал SQL-ошибкой вместо понятного отказа.
      it('user-scoped sort без userId — VALIDATION_ERROR, с userId — работает', () => {
        const ndb = createInMemoryNetworkDb();
        try {
          const parent = seedThought(ndb, { title: 'Parent' });
          const child = seedThought(ndb, { title: 'Child' });
          seedLink(ndb, parent, child);

          for (const sort of ['viewed', 'manual'] as const) {
            for (const call of [
              () => getNeighbors(ndb, parent, 'children', { sort }),
              () => countNeighbors(ndb, parent, 'children', { sort }),
            ]) {
              assert.throws(
                call,
                (err: unknown) =>
                  err instanceof EtnError &&
                  err.code === 'VALIDATION_ERROR' &&
                  (err.details as { field?: string }).field === 'sort',
                `${sort} без userId обязан давать VALIDATION_ERROR`,
              );
            }
            assert.equal(
              getNeighbors(ndb, parent, 'children', { sort, userId: USER }).length,
              1,
              `${sort} с userId обязан работать`,
            );
          }
        } finally {
          ndb.close();
        }
      });

      // Bug fix 0.6.3 (thought f2c7c7d3-f19d-4c98-a80e-db373848da94):
      // `GET /thoughts/{id}/neighbors` reported `meta.total` as the returned
      // page's length instead of the real match count, so a thought with
      // more children than the default page size (50) looked complete even
      // though most of them were silently cut off — the exact "agent thinks
      // the rest were orphaned" failure the ticket describes. Re-run the
      // same call several times in a row (as the reporting agent did) to
      // pin down that the undercount is stable, not a one-off cache glitch.
      it('countNeighbors reports the true match count beyond the default page size (bug f2c7c7d3)', () => {
        const ndb = createInMemoryNetworkDb();
        try {
          const parent = seedThought(ndb, { title: 'Справочник персон' });
          const childIds: string[] = [];
          for (let i = 0; i < 65; i += 1) {
            const child = seedThought(ndb, { title: `Person ${i}` });
            seedLink(ndb, parent, child);
            childIds.push(child);
          }

          for (let call = 0; call < 3; call += 1) {
            const page = getNeighbors(ndb, parent, 'children');
            const total = countNeighbors(ndb, parent, 'children');
            // The page is capped at the domain default (50)…
            assert.equal(page.length, 50, `call ${call}: unexpected page length`);
            // …but the true count must still report all 65 every time, not
            // silently collapse to the page length or to 0.
            assert.equal(total, 65, `call ${call}: unexpected total`);
            assert.ok(page.every((n) => childIds.includes(n.id)));
          }
        } finally {
          ndb.close();
        }
      });
    });

    // Ошибка 7102308b: зоны карты показывали в счётчике число СВЯЗЕЙ, а не
    // уникальных мыслей. Одна мысль, пришедшая к фокусу несколькими
    // параллельными связями (разные свойства-связи), должна считаться и
    // отдаваться один раз — тогда индикатор зоны совпадает с числом облачков.
    describe('dedup of parallel links (ошибка 7102308b)', () => {
      it('a thought reached through two links is listed and counted once', () => {
        const ndb = createInMemoryNetworkDb();
        try {
          const focusId = seedThought(ndb, { title: 'Focus' });
          const child = seedThought(ndb, { title: 'Child' });
          // Untyped parallel links share (source, target, NULL) but SQLite
          // treats NULLs as distinct in the live UNIQUE index — both rows stay.
          seedLink(ndb, focusId, child);
          seedLink(ndb, focusId, child);

          const children = getNeighbors(ndb, focusId, 'children');
          assert.equal(children.length, 1, 'one cloud for one thought, not two links');
          assert.equal(children[0]!.id, child);
          assert.equal(countNeighbors(ndb, focusId, 'children'), 1, 'counter counts thoughts');
          assert.equal(
            focus(ndb, USER, focusId).children.length,
            1,
            'focus first page is deduplicated too',
          );
        } finally {
          ndb.close();
        }
      });

      it('two distinct thoughts reached by links count as two', () => {
        const ndb = createInMemoryNetworkDb();
        try {
          const focusId = seedThought(ndb, { title: 'Focus' });
          const a = seedThought(ndb, { title: 'A' });
          const b = seedThought(ndb, { title: 'B' });
          seedLink(ndb, focusId, a);
          seedLink(ndb, focusId, a); // parallel link to the first thought
          seedLink(ndb, focusId, b);

          assert.deepEqual(
            getNeighbors(ndb, focusId, 'children').map((n) => n.id).sort(),
            [a, b].sort(),
          );
          assert.equal(countNeighbors(ndb, focusId, 'children'), 2);
        } finally {
          ndb.close();
        }
      });

      it('pagination offsets walk unique thoughts, not raw links', () => {
        const ndb = createInMemoryNetworkDb();
        try {
          const focusId = seedThought(ndb, { title: 'Focus' });
          const first = seedThought(ndb, { title: 'First' });
          const second = seedThought(ndb, { title: 'Second' });
          // The first thought is held by three parallel links — a row-based
          // offset would return it again at offset=1 and hide `second`.
          seedLink(ndb, focusId, first);
          seedLink(ndb, focusId, first);
          seedLink(ndb, focusId, first);
          seedLink(ndb, focusId, second);

          const page0 = getNeighbors(ndb, focusId, 'children', { limit: 1, offset: 0, sort: 'alpha' });
          const page1 = getNeighbors(ndb, focusId, 'children', { limit: 1, offset: 1, sort: 'alpha' });
          assert.equal(page0.length, 1);
          assert.equal(page0[0]!.id, first);
          assert.equal(page1.length, 1);
          assert.equal(page1[0]!.id, second, 'offset pages over thoughts, not links');
          assert.equal(countNeighbors(ndb, focusId, 'children'), 2);
        } finally {
          ndb.close();
        }
      });

      // Точный сценарий карточки ошибки 7102308b: одна мысль указана в ДВУХ
      // РАЗНЫХ свойствах-связях, то есть две связи разных типов из онтологии.
      it('a thought in two DIFFERENT typed links is deduplicated and counted once', () => {
        const ndb = createInMemoryNetworkDb();
        try {
          const focusId = seedThought(ndb, { title: 'Focus' });
          const child = seedThought(ndb, { title: 'Child' });
          const other = seedThought(ndb, { title: 'Other' });
          const typeA = linkTypeOf(ndb, 'Свойство A');
          const typeB = linkTypeOf(ndb, 'Свойство B');
          assert.notEqual(typeA, typeB);
          // Focus --(A)--> Child ; Focus --(B)--> Child ; Focus --(A)--> Other
          seedTypedLink(ndb, focusId, child, typeA);
          seedTypedLink(ndb, focusId, child, typeB);
          seedTypedLink(ndb, focusId, other, typeA);

          const children = getNeighbors(ndb, focusId, 'children');
          assert.deepEqual(
            children.map((n) => n.id).sort(),
            [child, other].sort(),
            'two typed links to one thought collapse into one row',
          );
          assert.equal(countNeighbors(ndb, focusId, 'children'), 2, 'unique thoughts, not links');
          assert.equal(focus(ndb, USER, focusId).children.length, 2);

          // Родительская сторона — та же дедупликация при обратном направлении.
          const parents = getNeighbors(ndb, child, 'parents');
          assert.deepEqual(parents.map((n) => n.id), [focusId]);
          assert.equal(countNeighbors(ndb, child, 'parents'), 1);
        } finally {
          ndb.close();
        }
      });
    });

    describe('resolveThoughts', () => {
      it('returns metadata for known ids and drops unknown', () => {
        const ndb = createInMemoryNetworkDb();
        try {
          const t = createThought(ndb, { title: 'R' }, USER);
          const refs = resolveThoughts(ndb, [t.id, 'unknown']);
          assert.equal(refs.length, 1);
          assert.equal(refs[0]!.id, t.id);
        } finally {
          ndb.close();
        }
      });
    });
  },
);
