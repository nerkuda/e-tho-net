/**
 * Tests for the bundled per-network `data.db` migrations (task C2).
 *
 * The first group is a filesystem-only inventory check (no native binding
 * required) and always runs. The second group applies the migrations to an
 * in-memory database, asserts the full schema, and exercises the FTS5
 * synchronisation triggers (docs/02-data-model.md §3.11). It is skipped when
 * `better-sqlite3` is unavailable.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs, {
  closeSync,
  cpSync,
  ftruncateSync,
  mkdtempSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it, mock } from 'node:test';

import Database from 'better-sqlite3';
import {
  registerMigrationHelpers,
  type MigrationHelpersContext,
} from '../src/db/network-db.js';
import { runMigrations } from '../src/db/migrator.js';
import { propertyValueId } from '../src/db/property-value-id.js';
import { ATTACHMENT_FILE_MAX_BYTES } from '../src/domain/attachment-service.js';
import { networkMigrationsDir } from '../src/paths.js';
import { networkMigrationFiles, networkMigrationFilesFrom } from './migration-files.js';

/**
 * Ожидаемый перечень миграций вычисляется из каталога (задача 8816c01f,
 * 0.11.1), а не переписывается вручную: новая миграция попадает в ожидание
 * сама, без правки этого файла. Смысловые якоря версий («состояние до 032»)
 * остаются явными именами файлов внутри соответствующих тестов.
 */
const MIGRATION_FILES = networkMigrationFiles();

/** Последняя миграция каталога (применяется последней). */
const LAST_MIGRATION = MIGRATION_FILES[MIGRATION_FILES.length - 1]!;

/** All `data.db` tables that must exist after migration (FTS5 shadow tables excluded). */
const EXPECTED_TABLES = [
  '_migrations',
  'layers',
  'thoughts',
  'thought_synonyms',
  'thought_types',
  'thought_type_views',
  'thought_custom_views',
  'link_types',
  'properties',
  'type_properties',
  'type_property_overrides',
  'property_values',
  'links',
  'comments',
  'comment_targets',
  'attachments',
  'attachment_owners',
  'publications',
  'publication_order',
  'publication_exclusions',
  'shelves',
  'shelf_items',
  'thought_property_order',
  'user_preferences',
  'thought_views',
  'user_focus_preferences',
  'user_focus_order',
  'saved_filters',
  'user_pinned_thoughts',
  // 054_reminders: сервисная per-user таблица, по слоям НЕ ветвится (0.16.1).
  'reminders',
  // 055_task_projection: материализованная проекция задач (0.16.1). Таблицы по
  // слоям НЕ ветвятся: слой — атрибут строки (`layer_id`), маркер — сервисная
  // одна строка.
  'task_rows',
  'task_row_dates',
  'task_row_subjects',
  'task_projection_state',
  'embeddings',
  'thought_read_metrics',
  'object_locks',
  'activity_log',
];

/** True when the `better-sqlite3` native binding loads. */
function nativeAvailable(): boolean {
  try {
    const db = new Database(':memory:');
    db.close();
    return true;
  } catch {
    return false;
  }
}

describe('network migrations (filesystem)', () => {
  it('ships a non-empty, well-named migration catalog', () => {
    const all = readdirSync(networkMigrationsDir()).sort();
    // В каталоге лежат только сами миграции (сравнение с отфильтрованным по
    // `.sql` перечнем ловит посторонний файл, который migrator молча пропустит).
    assert.deepEqual(all, MIGRATION_FILES, 'в каталоге миграций только *.sql-файлы');
    assert.ok(all.length > 0, 'каталог миграций не пуст');
    for (const f of all) {
      assert.match(f, /^\d{3}_[a-z0-9_]+\.sql$/, `имя миграции вне шаблона NNN_name.sql: ${f}`);
    }
  });
});

describe(
  'network migrations (apply)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('creates every data.db table and is idempotent', () => {
      const db = new Database(':memory:');
      db.pragma('foreign_keys = ON');
      registerMigrationHelpers(db);
      try {
        const res = runMigrations(db, networkMigrationsDir());
        assert.equal(res.skipped.length, 0);
        assert.deepEqual(res.applied, MIGRATION_FILES);

        const tables = (
          db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all() as {
            name: string;
          }[]
        ).map((r) => r.name);
        for (const t of EXPECTED_TABLES) {
          assert.ok(tables.includes(t), `missing table: ${t}`);
        }
        // FTS5 virtual tables present.
        assert.ok(tables.includes('fts_thought_names'), 'missing fts_thought_names');
        assert.ok(tables.includes('fts_thought_texts'), 'missing fts_thought_texts');
        assert.ok(tables.includes('fts_link_texts'), 'missing fts_link_texts');

        // The three synchronisation trigger groups exist.
        const triggers = (
          db.prepare("SELECT name FROM sqlite_master WHERE type='trigger'").all() as {
            name: string;
          }[]
        ).map((r) => r.name);
        for (const name of [
          'trg_thoughts_ai_names',
          'trg_synonyms_ai_names',
          'trg_comments_ai_fts',
        ]) {
          assert.ok(triggers.includes(name), `missing trigger: ${name}`);
        }

        // Re-running is idempotent.
        const res2 = runMigrations(db, networkMigrationsDir());
        assert.equal(res2.applied.length, 0);
        assert.equal(res2.skipped.length, MIGRATION_FILES.length);

        // 013 style-inheritance columns: thoughts.font_manual bitmap and
        // thought_types.icon_kind (02-data-model.md §3.1.1, §3.3).
        const thoughtCols = (
          db.prepare('SELECT name FROM pragma_table_info(?)').all('thoughts') as { name: string }[]
        ).map((r) => r.name);
        assert.ok(thoughtCols.includes('font_manual'), 'missing thoughts.font_manual');
        const typeCols = (
          db.prepare('SELECT name FROM pragma_table_info(?)').all('thought_types') as {
            name: string;
          }[]
        ).map((r) => r.name);
        assert.ok(typeCols.includes('icon_kind'), 'missing thought_types.icon_kind');

        // 014 link line-style override columns (02-data-model.md §3.6).
        const linkCols = (
          db.prepare('SELECT name FROM pragma_table_info(?)').all('links') as { name: string }[]
        ).map((r) => r.name);
        assert.ok(linkCols.includes('color'), 'missing links.color');
        assert.ok(linkCols.includes('style'), 'missing links.style');
        assert.ok(linkCols.includes('width'), 'missing links.width');

        // 015 attachment preview icon (02-data-model.md §3.9, workplan L1).
        const attCols = (
          db.prepare('SELECT name FROM pragma_table_info(?)').all('attachments') as {
            name: string;
          }[]
        ).map((r) => r.name);
        assert.ok(attCols.includes('icon'), 'missing attachments.icon');

        // 016b icon ← attachment link (02-data-model.md §3.1, workplan L16).
        assert.ok(
          thoughtCols.includes('icon_attachment_id'),
          'missing thoughts.icon_attachment_id',
        );

        // 024 mark-for-deletion columns (02-data-model.md §3.1.2, task S13).
        assert.ok(thoughtCols.includes('marked_for_deletion'), 'missing thoughts.marked_for_deletion');
        assert.ok(linkCols.includes('marked_for_deletion'), 'missing links.marked_for_deletion');

        // 030 + 032 property descriptions & registry (02-data-model.md
        // §3.4/§3.4a/§3.7.1): the description-override column on
        // type_property_overrides, the `properties` registry (name/name_key/
        // value_type/config/description) and the rebuilt binding shape of
        // type_properties (property_id + role columns, nature columns gone).
        const propDefCols = (
          db.prepare('SELECT name FROM pragma_table_info(?)').all('type_properties') as {
            name: string;
          }[]
        ).map((r) => r.name);
        assert.ok(propDefCols.includes('property_id'), 'missing type_properties.property_id');
        assert.ok(propDefCols.includes('required'), 'missing type_properties.required');
        assert.ok(propDefCols.includes('position'), 'missing type_properties.position');
        assert.ok(!propDefCols.includes('key'), 'type_properties.key must be gone (0.6.5)');
        assert.ok(
          !propDefCols.includes('value_type'),
          'type_properties.value_type must be gone (0.6.5)',
        );
        const propOverrideCols = (
          db.prepare('SELECT name FROM pragma_table_info(?)').all('type_property_overrides') as {
            name: string;
          }[]
        ).map((r) => r.name);
        assert.ok(
          propOverrideCols.includes('description'),
          'missing type_property_overrides.description',
        );
        const registryCols = (
          db.prepare('SELECT name FROM pragma_table_info(?)').all('properties') as {
            name: string;
          }[]
        ).map((r) => r.name);
        for (const col of [
          'name',
          'name_key',
          'value_type',
          'config',
          'description',
          'created_at',
          'updated_at',
        ]) {
          assert.ok(registryCols.includes(col), `missing properties.${col}`);
        }

        // 019 comment_targets: m2m attachments with the primary owner as index.
        const targetCols = (
          db.prepare('SELECT name FROM pragma_table_info(?)').all('comment_targets') as {
            name: string;
          }[]
        ).map((r) => r.name);
        assert.ok(targetCols.includes('comment_id'), 'missing comment_targets.comment_id');
        assert.ok(targetCols.includes('owner_type'), 'missing comment_targets.owner_type');
        assert.ok(targetCols.includes('owner_id'), 'missing comment_targets.owner_id');

        // 020 saved_filters: the per-view column exists.
        const filterCols = (
          db.prepare('SELECT name FROM pragma_table_info(?)').all('saved_filters') as {
            name: string;
          }[]
        ).map((r) => r.name);
        assert.ok(filterCols.includes('view'), 'missing saved_filters.view');

        // 025 change layers (S2, 13-layers.md §3): the layers table exists with
        // exactly one base row, and every branchable table carries the layer
        // columns (layer_id / deleted / base_version) plus a surrogate pk.
        const base = db
          .prepare('SELECT id, is_base, depth, title FROM layers WHERE is_base = 1')
          .get() as { id: string; is_base: number; depth: number; title: string };
        assert.equal(base.is_base, 1);
        assert.equal(base.depth, 0);
        assert.equal(base.title, 'Основа');
        for (const table of [
          'thoughts',
          'thought_synonyms',
          'thought_types',
          'thought_type_views',
          'link_types',
          'properties',
          'type_properties',
          'type_property_overrides',
          'property_values',
          'links',
          'comments',
          'comment_targets',
          'attachments',
          'attachment_owners',
        ]) {
          const cols = (
            db.prepare('SELECT name FROM pragma_table_info(?)').all(table) as { name: string }[]
          ).map((r) => r.name);
          assert.ok(cols.includes('layer_id'), `missing ${table}.layer_id`);
          assert.ok(cols.includes('deleted'), `missing ${table}.deleted`);
          assert.ok(cols.includes('base_version'), `missing ${table}.base_version`);
          assert.ok(cols.includes('pk'), `missing ${table}.pk (surrogate)`);
        }
        // thought_synonyms/comment_targets gained a row id; links gained the
        // T1 order field.
        const synCols = (
          db.prepare('SELECT name FROM pragma_table_info(?)').all('thought_synonyms') as {
            name: string;
          }[]
        ).map((r) => r.name);
        assert.ok(synCols.includes('id'), 'missing thought_synonyms.id');
        assert.ok(linkCols.includes('position'), 'missing links.position');
        // 060 history dates (0.18.1, ADR b1a6fe13): both tables carry both
        // columns; they branch with the rows (plain content columns).
        for (const cols of [thoughtCols, linkCols]) {
          assert.ok(cols.includes('content_changed_at'), 'missing content_changed_at');
          assert.ok(cols.includes('actuality_changed_at'), 'missing actuality_changed_at');
        }
        // FTS carries layer_id (S6 preparation).
        for (const fts of ['fts_thought_names', 'fts_thought_texts', 'fts_link_texts']) {
          const ftsCols = db.prepare(`PRAGMA table_info(${fts})`).all() as { name: string }[];
          assert.ok(
            ftsCols.some((c) => c.name === 'layer_id'),
            `missing ${fts}.layer_id`,
          );
        }
      } finally {
        db.close();
      }
    });

    it('019 backfills comment_targets for pre-existing comments', () => {
      const db = new Database(':memory:');
      db.pragma('foreign_keys = ON');
      registerMigrationHelpers(db);
      runMigrations(db, networkMigrationsDir());
      try {
        const now = '2024-01-01T00:00:00Z';
        db.prepare(
          'INSERT INTO thoughts (id,title,title_norm,active,version,created_at,created_by,updated_at,updated_by) VALUES (?,?,?,?,?,?,?,?,?)',
        ).run('t1', 'A', 'a', 1, 1, now, 'u', now, 'u');
        // Simulate a comment created by the pre-019 code path (no m2m row).
        db.prepare(
          'INSERT INTO comments (id,owner_type,owner_id,kind,title,body_md,body_html,valid_from,version,created_at,updated_at,created_by,updated_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
        ).run('c1', 'thought', 't1', 'chronological', 'T', 'x', '<p>x</p>', now, 1, now, now, 'u', 'u');
        // Re-running the 019 backfill INSERT OR IGNORE must add the target.
        db.exec(
          'INSERT OR IGNORE INTO comment_targets (comment_id, owner_type, owner_id) ' +
            'SELECT id, owner_type, owner_id FROM comments;',
        );
        const targets = db
          .prepare('SELECT comment_id, owner_type, owner_id FROM comment_targets')
          .all() as Array<{ comment_id: string; owner_type: string; owner_id: string }>;
        assert.deepEqual(targets, [{ comment_id: 'c1', owner_type: 'thought', owner_id: 't1' }]);
      } finally {
        db.close();
      }
    });

    it('020 keeps saved-filters names unique per (user, view)', () => {
      const db = new Database(':memory:');
      db.pragma('foreign_keys = ON');
      registerMigrationHelpers(db);
      runMigrations(db, networkMigrationsDir());
      try {
        const ins =
          'INSERT INTO saved_filters (id,user_id,view,name,definition,created_at,updated_at) VALUES (?,?,?,?,?,?,?)';
        db.prepare(ins).run('f1', 'u1', 'structures', 'Отбор', '{}', '2024', '2024');
        db.prepare(ins).run('f2', 'u1', 'chronicle', 'Отбор', '{}', '2024', '2024');
        assert.throws(
          () => db.prepare(ins).run('f3', 'u1', 'structures', 'Отбор', '{}', '2024', '2024'),
          /UNIQUE/,
          'same name within one view must collide',
        );
      } finally {
        db.close();
      }
    });

    it('FTS5 fts_thought_names stays in sync with thoughts and synonyms', () => {
      const db = new Database(':memory:');
      db.pragma('foreign_keys = ON');
      registerMigrationHelpers(db);
      runMigrations(db, networkMigrationsDir());
      try {
        const now = '2024-01-01T00:00:00Z';
        const user = 'user-1';
        const insThought =
          'INSERT INTO thoughts (id,title,title_norm,active,version,created_at,created_by,updated_at,updated_by) VALUES (?,?,?,?,?,?,?,?,?)';
        db.prepare(insThought).run('t1', 'Hello World', 'hello world', 1, 1, now, user, now, user);

        // Insert populates the FTS row with the title only.
        let rows = db.prepare('SELECT thought_id, text FROM fts_thought_names').all() as {
          thought_id: string;
          text: string;
        }[];
        assert.equal(rows.length, 1);
        assert.equal(rows[0]!.text, 'Hello World');

        // Adding a synonym rebuilds the row to include it.
        db.prepare(
          'INSERT INTO thought_synonyms (thought_id,synonym,synonym_norm) VALUES (?,?,?)',
        ).run('t1', 'Hey', 'hey');
        rows = db
          .prepare('SELECT thought_id, text FROM fts_thought_names WHERE thought_id = ?')
          .all('t1') as {
          thought_id: string;
          text: string;
        }[];
        assert.equal(rows[0]!.text, 'Hello World Hey');

        // Search matches both the title and the synonym. `MATCH 'hey'`, not
        // `'hi'`: the `trigram` tokenizer (038_search_trigram.sql) needs ≥3
        // characters per term to produce any index entry.
        const hitHi = db
          .prepare("SELECT thought_id FROM fts_thought_names WHERE fts_thought_names MATCH 'hey'")
          .all() as { thought_id: string }[];
        assert.deepEqual(
          hitHi.map((r) => r.thought_id),
          ['t1'],
        );

        // Deleting the thought removes its FTS row.
        db.prepare('DELETE FROM thoughts WHERE id = ?').run('t1');
        const n = (db.prepare('SELECT COUNT(*) AS c FROM fts_thought_names').get() as { c: number })
          .c;
        assert.equal(n, 0);
      } finally {
        db.close();
      }
    });

    it('FTS5 comment tables split by owner_type and update on change', () => {
      const db = new Database(':memory:');
      db.pragma('foreign_keys = ON');
      registerMigrationHelpers(db);
      runMigrations(db, networkMigrationsDir());
      try {
        const now = '2024-01-01T00:00:00Z';
        const user = 'user-1';
        db.prepare(
          'INSERT INTO thoughts (id,title,title_norm,active,version,created_at,created_by,updated_at,updated_by) VALUES (?,?,?,?,?,?,?,?,?)',
        ).run('t1', 'A', 'a', 1, 1, now, user, now, user);
        db.prepare(
          'INSERT INTO thoughts (id,title,title_norm,active,version,created_at,created_by,updated_at,updated_by) VALUES (?,?,?,?,?,?,?,?,?)',
        ).run('t2', 'B', 'b', 1, 1, now, user, now, user);
        db.prepare(
          'INSERT INTO links (id,source_id,target_id,type_id,active,version,created_at,updated_at,created_by,updated_by) VALUES (?,?,?,?,?,?,?,?,?,?)',
        ).run('l1', 't1', 't2', null, 1, 1, now, now, user, user);

        const insComment =
          'INSERT INTO comments (id,owner_type,owner_id,kind,title,body_md,body_html,valid_from,version,created_at,updated_at,created_by,updated_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)';
        db.prepare(insComment).run(
          'c1',
          'thought',
          't1',
          'chronological',
          'T',
          'alpha note',
          '<p>x</p>',
          now,
          1,
          now,
          now,
          user,
          user,
        );
        db.prepare(insComment).run(
          'c2',
          'link',
          'l1',
          'chronological',
          'T',
          'gamma remark',
          '<p>x</p>',
          now,
          1,
          now,
          now,
          user,
          user,
        );

        // Thought comment landed in fts_thought_texts, link comment in fts_link_texts.
        assert.equal(
          (db.prepare('SELECT COUNT(*) AS c FROM fts_thought_texts').get() as { c: number }).c,
          1,
        );
        assert.equal(
          (db.prepare('SELECT COUNT(*) AS c FROM fts_link_texts').get() as { c: number }).c,
          1,
        );

        // Editing a comment body updates the indexed text.
        db.prepare(
          'UPDATE comments SET body_md = ?, body_html = ?, updated_at = ? WHERE id = ?',
        ).run('edited delta', '<p/>', now, 'c1');
        const row = db
          .prepare('SELECT text FROM fts_thought_texts WHERE thought_id = ?')
          .all('t1') as { text: string }[];
        assert.equal(row[0]!.text, 'edited delta');
      } finally {
        db.close();
      }
    });

    // ------------------------------------------------------------------
    // 032: properties registry migration (0.6.5 — «Унификация работы со
    // свойствами»). Scenarios: a snapshot of the real ETN network, an
    // artificial rename set, and saved-filter redirection.
    // ------------------------------------------------------------------

    /** Apply migrations up to (excluding) 032 and return the prepared db. */
    function pre032Db(): Database.Database {
      const dir = mkdtempSync(path.join(tmpdir(), 'etn-mig-'));
      for (const f of readdirSync(networkMigrationsDir()).filter(
        (f) => f.endsWith('.sql') && f < '032',
      )) {
        cpSync(path.join(networkMigrationsDir(), f), path.join(dir, f));
      }
      const db = new Database(':memory:');
      db.pragma('foreign_keys = ON');
      registerMigrationHelpers(db);
      runMigrations(db, dir);
      rmSync(dir, { recursive: true, force: true });
      return db;
    }

    const BASE = '00000000-0000-4000-8000-0000000000ba5e';

    /** Seed a pre-0.6.5 property definition (old type_properties shape). */
    function seedDef(
      db: Database.Database,
      id: string,
      ownerId: string,
      key: string,
      valueType: string,
      config: string | null,
      position = 0,
      ownerType: 'thought_type' | 'link_type' = 'thought_type',
      description: string | null = null,
    ): void {
      db
        .prepare(
          `INSERT INTO type_properties
             (id, layer_id, owner_type, owner_id, key, value_type, config, required, position, description)
           VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        )
        .run(id, BASE, ownerType, ownerId, key, valueType, config, position, description);
    }

    it('032 migrates the ETN snapshot: 18 definitions → 15 properties, 3 merged groups, no renames', () => {
      const db = pre032Db();
      try {
        // Snapshot of the ETN thought network's own type_properties as of
        // 0.6.5 (ids shortened, natures exact).
        const espec = 'espec';
        const versiya = 'versiya';
        const rabota = 'rabota';
        const komponent = 'komponent';
        const resurs = 'resurs';
        const ukaz = 'ukaz';
        const ssylka = 'ssylka';
        const texproekt = 'texproekt';
        const defs: Array<[string, string, string, string, string | null]> = [
          ['d1', espec, 'для сервера', 'bool', null],
          ['d2', espec, 'для клиента', 'bool', null],
          ['d3', espec, 'подсистемы', 'thought_ref', '{"multiple":true,"allowed_type_ids":["podsys"]}'],
          ['d4', espec, 'источник', 'thought_ref', '{"multiple":true,"allowed_type_ids":["ukaz"]}'],
          ['d5', versiya, 'Плановый срок', 'date', null],
          ['d6', versiya, 'Опубликована', 'bool', null],
          ['d7', versiya, 'Дата публикации', 'date', null],
          ['d8', versiya, 'слой', 'text', null],
          ['d9', rabota, 'Плановый срок', 'date', null],
          [
            'd10',
            rabota,
            'Статус',
            'text',
            '{"options":["черновик","в реализации","реализовано"],"default_value":"черновик"}',
          ],
          ['d11', rabota, 'версия', 'thought_ref', '{"allowed_type_ids":["versiya"]}'],
          ['d12', komponent, 'путь', 'text', null],
          ['d13', resurs, 'URL', 'text', null],
          ['d14', resurs, 'Вид', 'text', null],
          ['d15', ukaz, 'Путь', 'text', null],
          ['d16', ukaz, 'Актуально на версию', 'text', null],
          ['d17', ssylka, 'перенесено', 'bool', null],
          ['d18', texproekt, 'слой', 'text', null],
        ];
        for (const [id, owner, key, vt, cfg] of defs) {
          seedDef(db, id, owner, key, vt, cfg, defs.findIndex((d) => d[0] === id));
        }

        // Values on definitions that will be merged away (d9 «Плановый срок»
        // of «работа», d15 «Путь» of «указатель на документ»).
        db.prepare(
          `INSERT INTO property_values (id, layer_id, owner_type, owner_id, property_id, value_date, updated_at)
           VALUES ('v1', ?, 'thought', 'th1', 'd9', '2026-10-01', '2026-01-01')`,
        ).run(BASE);
        db.prepare(
          `INSERT INTO property_values (id, layer_id, owner_type, owner_id, property_id, value_text, updated_at)
           VALUES ('v2', ?, 'thought', 'th2', 'd15', 'docs/x.md', '2026-01-01')`,
        ).run(BASE);
        // A saved filter referencing the merged-away d9.
        db.prepare(
          `INSERT INTO saved_filters (id, user_id, view, name, definition, created_at, updated_at)
           VALUES ('f1', 'u1', 'structures', 'Мой отбор',
                   '{"properties":[{"property_id":"d9","op":"eq","value":"2026-10-01"}]}', '2026-01-01', '2026-01-01')`,
        ).run();

        const res = runMigrations(db, networkMigrationsDir());
        // База доведена до 031 (pre032Db) — прогон применяет каталог начиная
        // с 032 (задача 8816c01f: ожидание вычисляется, не перечисляется).
        assert.deepEqual(res.applied, networkMigrationFilesFrom('032_properties_registry.sql'));

        // 18 definitions became 15 properties: three groups merged
        // («Плановый срок» d5+d9, «слой» d8+d18, «путь»/«Путь» d12+d15),
        // zero renames. Плюс 2 структурных свойства-связи «Родители»/«Потомки»
        // от миграции 039.
        const props = db
          .prepare('SELECT id, name, name_key, value_type, config FROM properties ORDER BY name')
          .all() as Array<{
          id: string;
          name: string;
          name_key: string;
          value_type: string;
          config: string | null;
        }>;
        assert.equal(props.length, 17, '18 − 3 merged + 2 structural = 17');
        const names = props.map((p) => p.name);
        for (const expected of [
          'URL',
          'Актуально на версию',
          'Вид',
          'Дата публикации',
          'Опубликована',
          'Плановый срок',
          'Статус',
          'версия',
          'перенесено',
          'для клиента',
          'для сервера',
          'источник',
          'подсистемы',
          'путь',
          'слой',
        ]) {
          assert.ok(names.includes(expected), `missing property ${expected}`);
        }
        // No composite (renamed) names: none contains a dot.
        assert.ok(props.every((p) => !p.name.includes('.')), 'renames must not happen');
        // Registry ids are the survivors' old ids (earliest pk per group):
        // d5 (Плановый срок), d8 (слой), d12 (путь) — spelled by the winner.
        assert.equal(props.find((p) => p.name === 'Плановый срок')!.id, 'd5');
        assert.equal(props.find((p) => p.name === 'слой')!.id, 'd8');
        assert.equal(props.find((p) => p.name === 'путь')!.id, 'd12');

        // Every old definition became a binding; merged losers point at the
        // survivor property.
        const bindings = db
          .prepare('SELECT id, owner_id, property_id FROM type_properties ORDER BY id')
          .all() as Array<{ id: string; owner_id: string; property_id: string }>;
        // 18 старых определений → 18 привязок; + 2 структурных «Родители»/
        // «Потомки» на корневом типе от миграции 039.
        assert.equal(bindings.length, 20);
        const byId = new Map(bindings.map((b) => [b.id, b.property_id]));
        assert.equal(byId.get('d5'), 'd5');
        assert.equal(byId.get('d9'), 'd5');
        assert.equal(byId.get('d8'), 'd8');
        assert.equal(byId.get('d18'), 'd8');
        assert.equal(byId.get('d12'), 'd12');
        assert.equal(byId.get('d15'), 'd12');
        // Untouched definitions bind to themselves.
        for (const untouched of ['d1', 'd2', 'd3', 'd4', 'd6', 'd7', 'd10', 'd11', 'd13', 'd14', 'd16', 'd17']) {
          assert.equal(byId.get(untouched), untouched);
        }

        // Values stayed and were redirected to the survivors. (032 itself
        // preserves the seeded row ids, but the run continues into 036,
        // which rewrites the arbitrary legacy ids 'v1'/'v2' to the
        // deterministic UUIDv5 of each natural key.)
        const values = db
          .prepare('SELECT id, property_id, value_date, value_text FROM property_values ORDER BY id')
          .all() as Array<{ id: string; property_id: string; value_date: string | null; value_text: string | null }>;
        assert.deepEqual(
          values.map((v) => ({ id: v.id, property_id: v.property_id })),
          [
            { id: propertyValueId('thought', 'th1', 'd5'), property_id: 'd5' },
            { id: propertyValueId('thought', 'th2', 'd12'), property_id: 'd12' },
          ],
        );
        assert.equal(values[0]!.value_date, '2026-10-01');
        assert.equal(values[1]!.value_text, 'docs/x.md');

        // The saved filter now references the survivor id (see the separate
        // filter scenario below for the full assertion).
        const filter = db.prepare('SELECT definition FROM saved_filters').get() as {
          definition: string;
        };
        assert.ok(filter.definition.includes('"d5"'), 'filter must reference the survivor');
        assert.ok(!filter.definition.includes('"d9"'));
      } finally {
        db.close();
      }
    });

    it('032 renames same-named properties of different nature with composite names and never merges them', () => {
      const db = pre032Db();
      try {
        const now = '2026-01-01T00:00:00Z';
        const seedType = db.prepare(
          `INSERT INTO thought_types
             (id, layer_id, name, name_key, parent_id, is_root, icon_kind, version, created_at, updated_at, created_by)
           VALUES (?, ?, ?, type_name_key(?), '00000000-0000-4000-8000-000000000001', 0, 'emoji', 1, ?, ?, 'u')`,
        );
        seedType.run('t-problem', BASE, 'проблема', 'проблема', now, now);
        seedType.run('t-zadacha', BASE, 'задача2', 'задача2', now, now);
        db.prepare(
          `INSERT INTO link_types
             (id, layer_id, name_forward, name_forward_key, name_reverse, name_reverse_key,
              parent_id, is_root, style, width, style_set, width_set, version, created_at, updated_at, created_by)
           VALUES ('lt-1', ?, 'связан с', type_name_key('связан с'), 'связь', type_name_key('связь'),
                   '00000000-0000-4000-8000-000000000002', 0, 'solid', 1, 1, 1, 1, ?, ?, 'u')`,
        ).run(BASE, now, now);

        // Same name, three different natures — none may merge.
        seedDef(db, 'a1', 't-problem', 'подсистема', 'text', null);
        seedDef(db, 'a2', 't-zadacha', 'подсистема', 'number', null);
        seedDef(
          db,
          'a3',
          'lt-1',
          'подсистема',
          'thought_ref',
          '{"multiple":true,"allowed_type_ids":["t-problem"]}',
          0,
          'link_type',
        );
        // Same nature on two types → merge, allowed_type_ids unioned
        // (list form + legacy single form both count).
        seedDef(db, 'a4', 't-problem', 'связь', 'thought_ref', '{"multiple":true,"allowed_type_ids":["t-problem"]}');
        seedDef(db, 'a5', 't-zadacha', 'связь', 'thought_ref', '{"multiple":true,"allowed_type_id":"t-zadacha"}');

        runMigrations(db, networkMigrationsDir());

        const props = db
          .prepare('SELECT id, name, value_type, config FROM properties ORDER BY name')
          .all() as Array<{ id: string; name: string; value_type: string; config: string | null }>;
        // 5 definitions − 1 merge (a4+a5) = 4 registry properties; плюс 2
        // структурных свойства-связи «Родители»/«Потомки» от миграции 039;
        // плюс 1 свойство для голого lt-1 от миграции 042 (lt-1 сидирован
        // вручную, у него нет своего свойства — 040 создал свой lt для a3,
        // так что lt-1 остался голым и 042 заводит ему свойство «связан с»
        // с пустым allowed_target_type_ids).
        assert.equal(props.length, 7);

        // The earliest definition (a1) keeps the plain name; the others get
        // composite names from their owner types (link type → forward name).
        const byName = new Map(props.map((p) => [p.name, p]));
        assert.equal(byName.get('подсистема')!.id, 'a1');
        assert.equal(byName.get('задача2.подсистема')!.value_type, 'number');
        // 040 конвертирует thought_ref-свойства в свойства-связи.
        assert.equal(byName.get('связан с.подсистема')!.value_type, 'link');
        assert.equal(byName.get('связь')!.id, 'a4');

        // Merged thought_ref property: allowed ids unioned across both forms;
        // 040 конвертирует в свойство-связь — multiple сохранён, объединённый
        // allowed_type_ids переехал в allowed_target_type_ids.
        const svyaz = byName.get('связь')!;
        const cfg = JSON.parse(svyaz.config!) as {
          multiple?: number | boolean;
          allowed_target_type_ids?: string[];
          link_type_id?: string;
          direction?: string;
          show_on_map?: boolean;
          blocks_target_deletion?: boolean;
        };
        assert.equal(cfg.multiple, 1);
        // direction снимается миграцией 042 (требование b9562306) —
        // сторона теперь живёт в type_properties.side, не в config.
        assert.equal(cfg.direction, undefined);
        // Флаги — настоящие JSON-булевы: потребители (`computeDefaultCanvasLinkFilter`,
        // `listBlockingLinkProperties`, клиентский редактор) сравнивают строго `=== true`.
        // thought_ref-свойство после 040 на карте не рисуется (ADR), но блокирует удаление.
        assert.equal(cfg.show_on_map, false);
        assert.equal(cfg.blocks_target_deletion, true);
        assert.ok(typeof cfg.link_type_id === 'string' && cfg.link_type_id.length > 0);
        assert.deepEqual([...(cfg.allowed_target_type_ids ?? [])].sort(), ['t-problem', 't-zadacha']);

        // Bindings: a5 attaches to the surviving a4.
        const a5 = db
          .prepare('SELECT property_id FROM type_properties WHERE id = ?')
          .get('a5') as { property_id: string };
        assert.equal(a5.property_id, 'a4');
      } finally {
        db.close();
      }
    });

    it('032 rewrites saved filters referencing a merged duplicate so the filter still resolves', () => {
      const db = pre032Db();
      try {
        seedDef(db, 'x1', 'tt', 'Статус', 'text', '{"options":["a","b"],"default_value":"a"}');
        seedDef(db, 'x2', 'tt2', 'Статус', 'text', '{"options":["a","b"],"default_value":"a"}');
        db.prepare(
          `INSERT INTO saved_filters (id, user_id, view, name, definition, created_at, updated_at)
           VALUES ('f1', 'u1', 'structures', 'Отбор по статусу',
                   '{"keywords":"x","properties":[{"property_id":"x2","op":"eq","value":"a"}],"sort":"title"}',
                   '2026-01-01', '2026-01-01')`,
        ).run();

        runMigrations(db, networkMigrationsDir());

        const filter = db.prepare('SELECT definition FROM saved_filters WHERE id = ?').get('f1') as {
          definition: string;
        };
        const parsed = JSON.parse(filter.definition) as {
          keywords: string;
          properties: Array<{ property_id: string; op: string; value: string }>;
          sort: string;
        };
        assert.equal(parsed.properties[0]!.property_id, 'x1', 'loser x2 → survivor x1');
        assert.equal(parsed.keywords, 'x', 'unrelated JSON parts untouched');
        assert.equal(parsed.sort, 'title');
      } finally {
        db.close();
      }
    });

    // ------------------------------------------------------------------
    // 036: property_values — deterministic ids from the natural key
    // (bug dc119240). Historical databases can hold TWO different random ids
    // for one natural key (independent first-writes in layers that could not
    // see each other); the migration collapses every row onto the
    // deterministic UUIDv5 of its natural key.
    // ------------------------------------------------------------------

    /** Apply migrations up to (excluding) 036 and return the prepared db. */
    function pre036Db(): Database.Database {
      const dir = mkdtempSync(path.join(tmpdir(), 'etn-mig-'));
      for (const f of readdirSync(networkMigrationsDir()).filter(
        (f) => f.endsWith('.sql') && f < '036',
      )) {
        cpSync(path.join(networkMigrationsDir(), f), path.join(dir, f));
      }
      const db = new Database(':memory:');
      db.pragma('foreign_keys = ON');
      registerMigrationHelpers(db);
      runMigrations(db, dir);
      rmSync(dir, { recursive: true, force: true });
      return db;
    }

    /** Seed a legacy property_values row with an arbitrary (pre-fix) id. */
    function seedPv(
      db: Database.Database,
      id: string,
      layerId: string,
      ownerId: string,
      propertyId: string,
      valueText: string,
      deleted = 0,
    ): void {
      db
        .prepare(
          `INSERT INTO property_values (id, layer_id, owner_type, owner_id, property_id,
                                        value_text, updated_at, deleted)
           VALUES (?, ?, 'thought', ?, ?, ?, '2026-09-01T00:00:00Z', ?)`,
        )
        .run(id, layerId, ownerId, propertyId, valueText, deleted);
    }

    it('036 collapses historical duplicate ids of one natural key onto the deterministic id', () => {
      const db = pre036Db();
      try {
        // A child layer and a grandchild layer (as in the bug's repro).
        db.prepare(
          `INSERT INTO layers (id, parent_id, title, is_base, depth, created_by, created_at, last_activity_at)
           VALUES ('11111111-1111-4111-8111-111111111111', ?, 'A', 0, 1, 'u', '2026-01-01', '2026-01-01')`,
        ).run(BASE);
        db.prepare(
          `INSERT INTO layers (id, parent_id, title, is_base, depth, created_by, created_at, last_activity_at)
           VALUES ('22222222-2222-4222-8222-222222222222', '11111111-1111-4111-8111-111111111111', 'B', 0, 2, 'u', '2026-01-01', '2026-01-01')`,
        ).run();
        const owner = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
        const prop = '01234567-89ab-4cde-8f01-234567890abc';

        // Pre-fix shape: two independent live rows for the same natural key
        // with DIFFERENT random ids (layer A's own write + base's
        // independent write — UNIQUE (…, layer_id) keeps them in separate
        // layers), plus a tombstone shadow copy of A's winner in child
        // layer B (materializeTombstone copies the nearest row's id).
        seedPv(db, '11111111-2222-4333-8444-555555555555', '11111111-1111-4111-8111-111111111111', owner, prop, 'в работе (А)');
        seedPv(db, '66666666-7777-4888-8999-aaaaaaaaaaaa', BASE, owner, prop, 'открыто (основа)');
        seedPv(db, '11111111-2222-4333-8444-555555555555', '22222222-2222-4222-8222-222222222222', owner, prop, 'в работе (А)', 1);

        const applied = runMigrations(db, networkMigrationsDir());
        // База доведена до 035 (pre036Db) — применяется каталог с 036.
        assert.deepEqual(
          applied.applied,
          networkMigrationFilesFrom('036_property_values_deterministic_id.sql'),
        );

        const expectedId = propertyValueId('thought', owner, prop);
        const rows = db
          .prepare('SELECT id, layer_id, value_text, deleted FROM property_values ORDER BY layer_id, deleted')
          .all() as Array<{ id: string; layer_id: string; value_text: string; deleted: number }>;
        // Every row of the natural key — live, shadow and tombstone alike —
        // converged on ONE deterministic id; values/columns are untouched.
        assert.equal(rows.length, 3);
        assert.deepEqual(
          rows.map((r) => r.id),
          [expectedId, expectedId, expectedId],
        );
        assert.deepEqual(
          rows.map((r) => [r.layer_id, r.value_text, r.deleted]),
          [
            [BASE, 'открыто (основа)', 0],
            ['11111111-1111-4111-8111-111111111111', 'в работе (А)', 0],
            ['22222222-2222-4222-8222-222222222222', 'в работе (А)', 1],
          ],
        );
        // The id stays a well-formed UUIDv5 (clients parse it as a UUID).
        assert.match(expectedId, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      } finally {
        db.close();
      }
    });

    it('036 leaves already-deterministic rows and other natural keys alone', () => {
      const db = pre036Db();
      try {
        const owner = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
        const prop = '01234567-89ab-4cde-8f01-234567890abc';
        const detId = propertyValueId('thought', owner, prop);
        // A row that already carries the deterministic id (e.g. re-applying
        // the UPDATE manually) and an unrelated row that must keep its own
        // deterministic id, not inherit the first one's.
        seedPv(db, detId, BASE, owner, prop, 'v1');
        const owner2 = '99999999-9999-4999-8999-999999999999';
        seedPv(db, 'deadbeef-dead-4dea-8dea-deaddeadbeef', BASE, owner2, prop, 'v2');

        runMigrations(db, networkMigrationsDir());

        const byOwner = new Map(
          (db.prepare('SELECT id, owner_id FROM property_values').all() as Array<{
            id: string;
            owner_id: string;
          }>).map((r) => [r.owner_id, r.id]),
        );
        assert.equal(byOwner.get(owner), detId, 'already-deterministic row untouched');
        assert.equal(
          byOwner.get(owner2),
          propertyValueId('thought', owner2, prop),
          'other natural key gets its OWN deterministic id',
        );
      } finally {
        db.close();
      }
    });

    it('040 converts thought_ref properties to link properties with materialised edges', () => {
      const db = new Database(':memory:');
      db.pragma('foreign_keys = ON');
      registerMigrationHelpers(db);
      try {
        const res = runMigrations(db, networkMigrationsDir());
        assert.equal(res.applied[res.applied.length - 1], LAST_MIGRATION);
        // 040 уже применён в прогоне — откатываем запись, сеем данные
        // thought_ref-эпохи и применяем повторно (как апгрейд живой сети).
        // 041 (DDL — добавление колонки `side`) и 042 (DML — снятие direction,
        // материализация зеркал) не откатываем: ALTER TABLE ADD COLUMN в
        // SQLite 3.46 не идемпотентен, а повторный 040 перезаписывает config
        // (включая direction) на месте, и финальное состояние совпадает с
        // состоянием после первого прогона.
        db.prepare(
          "DELETE FROM _migrations WHERE name = '040_thought_ref_to_link_properties.sql'",
        ).run();
        const now = '2026-09-13T00:00:00Z';
        const BASE = '00000000-0000-4000-8000-0000000000ba5e';

        const insThought = db.prepare(
          `INSERT INTO thoughts (id, layer_id, title, title_norm, active, created_at, updated_at, created_by, updated_by, created_at_ms, updated_at_ms)
           VALUES (?, ?, ?, ?, 1, ?, ?, 'u1', 'u1', 0, 0)`,
        );
        insThought.run('ta', BASE, 'Мысль A', 'мысль a', now, now);
        insThought.run('tb', BASE, 'Мысль B', 'мысль b', now, now);
        insThought.run('tc', BASE, 'Мысль C', 'мысль c', now, now);

        const insProp = db.prepare(
          `INSERT INTO properties (id, layer_id, name, name_key, value_type, config, created_at, updated_at, created_by, updated_by)
           VALUES (?, ?, ?, type_name_key(?), 'thought_ref', ?, ?, ?, 'u1', 'u1')`,
        );
        insProp.run('p1', BASE, 'версия', 'версия', '{"allowed_type_ids":["tt1"]}', now, now);
        insProp.run('p2', BASE, 'подсистемы', 'подсистемы', '{"multiple":true}', now, now);

        const insVal = db.prepare(
          `INSERT INTO property_values (id, layer_id, owner_type, owner_id, property_id, value_thought_ref, updated_at, created_by, updated_by, created_at_ms, updated_at_ms)
           VALUES (?, ?, 'thought', ?, ?, ?, ?, 'u1', 'u1', 0, 0)`,
        );
        insVal.run('v1', BASE, 'ta', 'p1', 'tb', now); // одиночная
        insVal.run('v2', BASE, 'tc', 'p2', '["ta","tb"]', now); // multiple: порядок → position
        insVal.run('v3', BASE, 'ta', 'p2', '["tb","tz"]', now); // цель tz не существует — призрак

        // Второй слой со своим thought_ref-свойством и значением.
        db.prepare(
          `INSERT INTO layers (id, parent_id, title, comment, git_branch, is_service, is_base, depth, created_by, updated_by, created_at, last_activity_at, created_at_ms, updated_at_ms, version)
           VALUES ('lay1', ?, 'слой', NULL, NULL, 0, 0, 1, 'u1', 'u1', ?, ?, 0, 0, 1)`,
        ).run(BASE, now, now);
        insProp.run('p3', 'lay1', 'источник', 'источник', null, now, now);
        insVal.run('v4', 'lay1', 'tb', 'p3', 'ta', now);

        // Ребро с хроно-комментарием, вложением, значением свойства на ребре,
        // постоянным комментарием и привязкой свойства к типу связи.
        db.prepare(
          `INSERT INTO links (id, layer_id, source_id, target_id, type_id, position, active, version, created_at, updated_at, created_by, updated_by)
           VALUES ('lnk1', ?, 'ta', 'tb', NULL, 0, 1, 1, ?, ?, 'u1', 'u1')`,
        ).run(BASE, now, now);
        const insComment = db.prepare(
          `INSERT INTO comments (id, layer_id, owner_type, owner_id, kind, title, body_md, body_html, valid_from, version, created_at, updated_at, created_by, updated_by)
           VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, 1, ?, ?, 'u1', 'u1')`,
        );
        insComment.run('cch', BASE, 'link', 'lnk1', 'chronological', 'хроника ребра', '<p>x</p>', now, now, now);
        insComment.run('cper', BASE, 'link', 'lnk1', 'permanent', 'постоянный', '<p>x</p>', now, now, now);
        db.prepare(
          `INSERT INTO attachments (id, layer_id, owner_type, owner_id, kind, url, title, position, created_at, created_by)
           VALUES ('at1', ?, 'link', 'lnk1', 'url', 'https://x', 'вложение', 0, ?, 'u1')`,
        ).run(BASE, now);
        db.prepare(
          `INSERT INTO properties (id, layer_id, name, name_key, value_type, config, created_at, updated_at, created_by, updated_by)
           VALUES ('p9', ?, 'путь', type_name_key('путь'), 'text', NULL, ?, ?, 'u1', 'u1')`,
        ).run(BASE, now, now);
        db.prepare(
          `INSERT INTO property_values (id, layer_id, owner_type, owner_id, property_id, value_text, updated_at, created_by, updated_by, created_at_ms, updated_at_ms)
           VALUES ('v5', ?, 'link', 'lnk1', 'p9', ' docs/x.md ', ?, 'u1', 'u1', 0, 0)`,
        ).run(BASE, now);
        db.prepare(
          `INSERT INTO type_properties (id, layer_id, owner_type, owner_id, property_id, required, position)
           VALUES ('tp9', ?, 'link_type', '00000000-0000-4000-8000-000000000002', 'p9', 0, 0)`,
        ).run(BASE);

        const res2 = runMigrations(db, networkMigrationsDir());
        assert.deepEqual(res2.applied, ['040_thought_ref_to_link_properties.sql']);

        // Виды связи: по одному на якорь каждого свойства, в слое якоря.
        const lts = db
          .prepare(
            "SELECT id, name_forward, layer_id FROM link_types WHERE name_forward LIKE 'upd: %'",
          )
          .all() as Array<{ id: string; name_forward: string; layer_id: string }>;
        assert.equal(lts.length, 3, JSON.stringify(lts));
        const ltNames = lts.map((l) => `${l.name_forward}@${l.layer_id === BASE ? 'base' : 'lay1'}`);
        for (const expected of ['upd: версия@base', 'upd: подсистемы@base', 'upd: источник@lay1']) {
          assert.ok(ltNames.includes(expected), `missing ${expected}`);
        }

        // Определения сконвертированы на месте (id сохранены), config по АДР.
        const props = db
          .prepare("SELECT id, value_type, config FROM properties WHERE id IN ('p1','p2','p3')")
          .all() as Array<{ id: string; value_type: string; config: string }>;
        assert.equal(props.length, 3);
        const cfg1 = JSON.parse(props.find((p) => p.id === 'p1')!.config!);
        assert.equal(props.find((p) => p.id === 'p1')!.value_type, 'link');
        assert.ok(typeof cfg1.link_type_id === 'string' && cfg1.link_type_id.length > 0);
        assert.equal(cfg1.direction, 'out');
        // Флаги — настоящие JSON-булевы (0.8.1-доработка): строгие проверки
        // `=== true` в shared/домене не срабатывают на числе 1.
        assert.equal(cfg1.show_on_map, false);
        assert.equal(cfg1.blocks_target_deletion, true);
        assert.deepEqual(cfg1.allowed_target_type_ids, ['tt1']);
        assert.equal(cfg1.multiple, undefined);
        const cfg2 = JSON.parse(props.find((p) => p.id === 'p2')!.config!);
        assert.equal(cfg2.multiple, 1);
        assert.equal(cfg2.allowed_target_type_ids, undefined);

        // Значения → рёбра в тех же слоях; position хранит порядок массива.
        const edges = db
          .prepare(
            `SELECT source_id, target_id, layer_id, position FROM links
              WHERE type_id IN (SELECT id FROM link_types WHERE name_forward LIKE 'upd: %')
              ORDER BY source_id, position`,
          )
          .all() as Array<{ source_id: string; target_id: string; layer_id: string; position: number }>;
        assert.equal(edges.length, 4, JSON.stringify(edges));
        const e1 = edges.find((e) => e.source_id === 'ta' && e.target_id === 'tb');
        assert.ok(e1 !== undefined && e1.layer_id === BASE && e1.position === 0);
        const tcEdges = edges.filter((e) => e.source_id === 'tc');
        assert.deepEqual(
          tcEdges.map((e) => [e.target_id, e.position]),
          [
            ['ta', 0],
            ['tb', 1],
          ],
        );
        const layEdge = edges.find((e) => e.layer_id === 'lay1');
        assert.ok(layEdge !== undefined && layEdge.source_id === 'tb' && layEdge.target_id === 'ta');

        // Призрак с несуществующей целью остался строкой; остальные значения удалены.
        const ghost = db
          .prepare("SELECT owner_id, value_thought_ref FROM property_values WHERE id = 'v3'")
          .get() as { owner_id: string; value_thought_ref: string };
        assert.equal(ghost.owner_id, 'ta');
        assert.equal(ghost.value_thought_ref, '["tb","tz"]');
        assert.equal(
          (db.prepare('SELECT COUNT(*) AS c FROM property_values').get() as { c: number }).c,
          1,
        );

        // Хроно-комментарий переподчинён источнику с пометкой о переносе.
        const chrono = db
          .prepare("SELECT owner_type, owner_id, body_md, body_html FROM comments WHERE id = 'cch'")
          .get() as { owner_type: string; owner_id: string; body_md: string; body_html: string };
        assert.equal(chrono.owner_type, 'thought');
        assert.equal(chrono.owner_id, 'ta');
        assert.ok(
          chrono.body_md.startsWith('*(перенесено с связи «Мысль A» → «Мысль B»'),
          chrono.body_md,
        );
        assert.ok(chrono.body_md.endsWith('хроника ребра'));
        assert.equal(chrono.body_html, '', 'body_html пересоберёт markdown-sweep');

        // Вложение ребра переподчинено источнику.
        const att = db
          .prepare("SELECT owner_type, owner_id FROM attachments WHERE id = 'at1'")
          .get() as { owner_type: string; owner_id: string };
        assert.equal(att.owner_type, 'thought');
        assert.equal(att.owner_id, 'ta');

        // Значение свойства на ребре дописано в постоянный комментарий
        // (markdown-списком), строка значения удалена.
        const perm = db
          .prepare("SELECT body_md FROM comments WHERE id = 'cper'")
          .get() as { body_md: string };
        assert.ok(perm.body_md.startsWith('постоянный'), perm.body_md);
        assert.ok(perm.body_md.includes('- путь: docs/x.md'), perm.body_md);
        assert.equal(
          (
            db
              .prepare("SELECT COUNT(*) AS c FROM property_values WHERE owner_type = 'link'")
              .get() as { c: number }
          ).c,
          0,
        );

        // Привязка свойства к типу связи удалена.
        assert.equal(
          (
            db
              .prepare("SELECT COUNT(*) AS c FROM type_properties WHERE owner_type = 'link_type'")
              .get() as { c: number }
          ).c,
          0,
        );
      } finally {
        db.close();
      }
    });

    // ------------------------------------------------------------------
    // 042: миграция единого реестра свойств и связей (0.8.1 — задача
    // f7633481, сценарий e93001ac). Пять сценариев:
    //   1) слияние встречных свойств (прямое + обратное на один link_type);
    //   2) свойство каждому «голому» типу связи;
    //   3) материализация зеркал для свойств с непустым
    //      `allowed_target_type_ids`;
    //   4) снятие `direction` из config;
    //   5) восстановление висячих `link_type_id`.
    // Все правки — в одной транзакции; рёбра живы.
    // ------------------------------------------------------------------

    /** Apply migrations up to (excluding) 042 and return the prepared db. */
    function pre042Db(): Database.Database {
      const dir = mkdtempSync(path.join(tmpdir(), 'etn-mig-'));
      for (const f of readdirSync(networkMigrationsDir()).filter(
        (f) => f.endsWith('.sql') && f < '042',
      )) {
        cpSync(path.join(networkMigrationsDir(), f), path.join(dir, f));
      }
      const db = new Database(':memory:');
      db.pragma('foreign_keys = ON');
      registerMigrationHelpers(db);
      runMigrations(db, dir);
      rmSync(dir, { recursive: true, force: true });
      return db;
    }

    const ROOT_THOUGHT_TYPE = '00000000-0000-4000-8000-000000000001';

    it('042 merges reciprocal properties, materialises mirrors, restores bare/dangling link types and drops direction', () => {
      const db = pre042Db();
      try {
        const now = '2026-09-15T00:00:00Z';

        // Два типа мыслей и два типа связи.
        const insType = db.prepare(
          `INSERT INTO thought_types
             (id, layer_id, name, name_key, parent_id, is_root, icon_kind, version,
              created_at, updated_at, created_by, updated_by,
              created_at_ms, updated_at_ms)
           VALUES (?, ?, ?, type_name_key(?), ?, ?, 'emoji', 1, ?, ?, 'u1', 'u1', 0, 0)`,
        );
        insType.run('tt-task', BASE, 'задача', 'задача', ROOT_THOUGHT_TYPE, 0, now, now);
        insType.run('tt-comp', BASE, 'компонент', 'компонент', ROOT_THOUGHT_TYPE, 0, now, now);

        const insLinkType = db.prepare(
          `INSERT INTO link_types
             (id, layer_id, name_forward, name_forward_key, name_reverse, name_reverse_key,
              parent_id, is_root, style, width, style_set, width_set, version,
              created_at, updated_at, created_by, updated_by,
              created_at_ms, updated_at_ms)
           VALUES (?, ?, ?, type_name_key(?), ?, type_name_key(?),
                   '00000000-0000-4000-8000-000000000002', 0, 'solid', 1, 1, 1, 1,
                   ?, ?, 'u1', 'u1', 0, 0)`,
        );
        insLinkType.run(
          'lt-reciprocal',
          BASE,
          'зависит от',
          'зависит от',
          'блокирует',
          'блокирует',
          now,
          now,
        );
        insLinkType.run(
          'lt-mirror',
          BASE,
          'блокирует',
          'блокирует',
          'блокируется',
          'блокируется',
          now,
          now,
        );
        insLinkType.run(
          'lt-bare',
          BASE,
          'рецензирует',
          'рецензирует',
          'рецензент',
          'рецензент',
          now,
          now,
        );

        // Мысли и рёбра — на момент миграции 042 у каждого link_type
        // минимум одно живое ребро (проверка «ни одно ребро не теряется»).
        const insThought = db.prepare(
          `INSERT INTO thoughts
             (id, layer_id, type_id, title, title_norm, active, version,
              created_at, updated_at, created_by, updated_by,
              created_at_ms, updated_at_ms)
           VALUES (?, ?, ?, ?, ?, 1, 1, ?, ?, 'u1', 'u1', 0, 0)`,
        );
        insThought.run('th-task-1', BASE, 'tt-task', 'Задача 1', 'задача 1', now, now);
        insThought.run('th-task-2', BASE, 'tt-task', 'Задача 2', 'задача 2', now, now);
        insThought.run('th-comp-1', BASE, 'tt-comp', 'Компонент 1', 'компонент 1', now, now);

        const insLink = db.prepare(
          `INSERT INTO links
             (id, layer_id, source_id, target_id, type_id, position, active, version,
              created_at, updated_at, created_by, updated_by,
              created_at_ms, updated_at_ms)
           VALUES (?, ?, ?, ?, ?, ?, 1, 1, ?, ?, 'u1', 'u1', 0, 0)`,
        );
        insLink.run('lnk-reciprocal', BASE, 'th-task-1', 'th-task-2', 'lt-reciprocal', 0, now, now);
        insLink.run('lnk-bare', BASE, 'th-task-1', 'th-comp-1', 'lt-bare', 0, now, now);

        // Сценарий 1: встречные свойства на `lt-reciprocal`. Прямое (out)
        // с минимальным pk — `p-forward`. Обратное (in) — `p-backward`,
        // у него расходящийся show_on_map.
        const insProp = db.prepare(
          `INSERT INTO properties
             (id, layer_id, name, name_key, value_type, config, description,
              created_at, updated_at, created_by, updated_by,
              created_at_ms, updated_at_ms)
           VALUES (?, ?, ?, type_name_key(?), ?, ?, NULL, ?, ?, 'u1', 'u1', 0, 0)`,
        );
        insProp.run(
          'p-forward',
          BASE,
          'зависит от',
          'зависит от',
          'link',
          JSON.stringify({
            link_type_id: 'lt-reciprocal',
            direction: 'out',
            show_on_map: 1,
            blocks_target_deletion: 1,
          }),
          now,
          now,
        );
        insProp.run(
          'p-backward',
          BASE,
          'обратная: зависит от',
          'обратная: зависит от',
          'link',
          JSON.stringify({
            link_type_id: 'lt-reciprocal',
            direction: 'in',
            show_on_map: 0,
            blocks_target_deletion: 1,
          }),
          now,
          now,
        );

        const insTp = db.prepare(
          `INSERT INTO type_properties
             (id, layer_id, owner_type, owner_id, property_id, required, position, side)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        // Прямая сторона: p-forward привязан к tt-task со стороны source.
        insTp.run(
          'tp-fwd-task',
          BASE,
          'thought_type',
          'tt-task',
          'p-forward',
          0,
          0,
          'source',
        );
        // Обратная сторона: p-backward привязан к tt-task со стороны
        // target — должна переехать на p-forward с side='target'.
        insTp.run(
          'tp-bwd-task',
          BASE,
          'thought_type',
          'tt-task',
          'p-backward',
          0,
          1,
          'target',
        );
        // Обратная сторона: p-backward привязан к tt-comp со стороны
          // target — должна переехать на p-forward с side='target'.
        insTp.run(
          'tp-bwd-comp',
          BASE,
          'thought_type',
          'tt-comp',
          'p-backward',
          0,
          0,
          'target',
        );

        // Сценарий 3: свойство с непустым allowed_target_type_ids и
        // привязкой только со стороны source. Зеркало-назначение должно
        // материализоваться.
        insProp.run(
          'p-mirror',
          BASE,
          'блокирует',
          'блокирует',
          'link',
          JSON.stringify({
            link_type_id: 'lt-mirror',
            direction: 'out',
            show_on_map: 0,
            blocks_target_deletion: 1,
            allowed_target_type_ids: ['tt-task', 'tt-comp'],
          }),
          now,
          now,
        );
        insTp.run(
          'tp-mirror-fwd',
          BASE,
          'thought_type',
          'tt-task',
          'p-mirror',
          0,
          0,
          'source',
        );

        // Сценарий 5: свойство с висячим link_type_id (указывает на
        // удалённый link_type). Должен восстановиться новый link_type.
        insProp.run(
          'p-dangling',
          BASE,
          'устаревшая связь',
          'устаревшая связь',
          'link',
          JSON.stringify({
            link_type_id: 'lt-deleted-ghost',
            direction: 'out',
            show_on_map: 0,
            blocks_target_deletion: 1,
          }),
          now,
          now,
        );
        insTp.run(
          'tp-dangling',
          BASE,
          'thought_type',
          'tt-task',
          'p-dangling',
          0,
          0,
          'source',
        );

        const res = runMigrations(db, networkMigrationsDir());
        // База доведена до 041 (pre042Db) — применяется каталог с 042.
        assert.deepEqual(
          res.applied,
          networkMigrationFilesFrom('042_unified_property_link_registry.sql'),
        );

        // Сценарий 1: p-backward удалён, его привязки перенесены на
        // p-forward с side='target'. У p-forward осталась своя привязка
        // source на tt-task; добавились две привязки target на tt-task и
        // tt-comp.
        const fwd = db
          .prepare("SELECT id, config FROM properties WHERE id = 'p-forward'")
          .get() as { id: string; config: string };
        assert.ok(fwd !== undefined, 'winner property p-forward must survive');
        const fwdCfg = JSON.parse(fwd.config) as Record<string, unknown>;
        assert.equal(
          fwdCfg.direction,
          undefined,
          'direction must be removed from non-structural link property config',
        );
        assert.equal(fwdCfg.link_type_id, 'lt-reciprocal');
        assert.equal(fwdCfg.show_on_map, 1, 'winner config kept');
        assert.equal(
          (db.prepare("SELECT COUNT(*) AS c FROM properties WHERE id = 'p-backward'").get() as {
            c: number;
          }).c,
          0,
          'loser property p-backward must be deleted',
        );

        const fwdBindings = db
          .prepare(
            "SELECT owner_id, side FROM type_properties WHERE property_id = 'p-forward' ORDER BY owner_id, side",
          )
          .all() as Array<{ owner_id: string; side: string }>;
        // У tt-task уже была source-привязка p-forward (tp-fwd-task) — она
        // покрывает оба направления; target-привязка tp-bwd-task
        // отбрасывается как дубликат. Target остаётся только для tt-comp,
        // где привязки p-forward раньше не было.
        assert.deepEqual(
          fwdBindings.map((b) => `${b.owner_id}:${b.side}`).sort(),
          ['tt-comp:target', 'tt-task:source'],
        );

        // Сценарий 2: lt-bare получил автоматическое свойство с
        // именем lt-bare.name_forward. Свойство создаётся БЕЗ привязки к
        // типам мысли (type_properties пусто) — соответствует требованию
        // e93001ac «с пустыми таблицами источников и назначений». Рёбра
        // этого link_type видны как внетиповое свойство.
        const bareProp = db
          .prepare(
            "SELECT id, name, value_type, config FROM properties " +
              "WHERE json_extract(config, '$.link_type_id') = 'lt-bare' " +
              "AND (json_extract(config, '$.structural') IS NULL OR json_extract(config, '$.structural') = 0)",
          )
          .get() as { id: string; name: string; value_type: string; config: string };
        assert.ok(bareProp !== undefined, 'bare link_type must receive a property');
        assert.equal(bareProp.value_type, 'link');
        assert.ok(bareProp.name.startsWith('рецензирует'));
        // Рёбра голого link_type рисовались на карте до 0.8.1 — авто-свойство
        // получает `show_on_map = true`, иначе миграция молча убрала бы их с карты
        // (флаг стал дефолтом клиентского фильтра, требование ce399a5f).
        // Значение — настоящий JSON-boolean, а не 1: `computeDefaultCanvasLinkFilter`
        // сравнивает строго `config.show_on_map === true`.
        const bareCfg = JSON.parse(bareProp.config) as {
          show_on_map?: unknown;
          blocks_target_deletion?: unknown;
          link_type_id?: string;
        };
        assert.equal(bareCfg.show_on_map, true, 'bare link_type property must show on map');
        assert.equal(bareCfg.blocks_target_deletion, true);
        // Страховка от числового представления (json_object('show_on_map', 1)).
        assert.equal(typeof bareCfg.show_on_map, 'boolean');
        // Привязок к типам мысли быть не должно — свойство существует в
        // реестре как внетиповое (требование e93001ac).
        const bareBindingCount = (
          db
            .prepare('SELECT COUNT(*) AS c FROM type_properties WHERE property_id = ?')
            .get(bareProp.id) as { c: number }
        ).c;
        assert.equal(
          bareBindingCount,
          0,
          'bare link_type property must have NO type bindings — it lives outside types',
        );

        // Сценарий 3: для p-mirror (allowed_target_type_ids = tt-task,
        // tt-comp) материализованы привязки target. У tt-task уже была
        // source — добавление target для того же типа было бы дублированием
        // (одна привязка уже покрывает тип). У tt-comp — добавлена target.
        const mirrorBindings = db
          .prepare(
            "SELECT owner_id, side FROM type_properties WHERE property_id = 'p-mirror' ORDER BY owner_id, side",
          )
          .all() as Array<{ owner_id: string; side: string }>;
        assert.deepEqual(
          mirrorBindings.map((b) => `${b.owner_id}:${b.side}`).sort(),
          ['tt-comp:target', 'tt-task:source'],
        );

        // Сценарий 4: у всех живых link-свойств (включая только что
        // созданное bare) `direction` отсутствует в config.
        const dirLeftovers = (
          db
            .prepare(
              "SELECT COUNT(*) AS c FROM properties " +
                "WHERE value_type = 'link' " +
                "AND deleted = 0 " +
                "AND (json_extract(config, '$.structural') IS NULL OR json_extract(config, '$.structural') = 0) " +
                "AND json_extract(config, '$.direction') IS NOT NULL",
            )
            .get() as { c: number }
        ).c;
        assert.equal(dirLeftovers, 0, 'direction must be removed from every non-structural link property');

        // Структурные свойства-связи не трогаются.
        const structuralDirs = db
          .prepare(
            "SELECT id, json_extract(config, '$.direction') AS d FROM properties " +
              "WHERE json_extract(config, '$.structural') = 1",
          )
          .all() as Array<{ id: string; d: string }>;
        assert.ok(structuralDirs.length >= 2);
        for (const s of structuralDirs) {
          assert.ok(s.d === 'in' || s.d === 'out', `structural property ${s.id} keeps direction`);
        }

        // Сценарий 5: висячее свойство p-dangling переадресовано на
        // новый link_type; новый тип связи создан с name_forward = «устаревшая связь».
        const dangling = db
          .prepare("SELECT config FROM properties WHERE id = 'p-dangling'")
          .get() as { config: string };
        const newLtId = JSON.parse(dangling.config).link_type_id as string;
        assert.notEqual(newLtId, 'lt-deleted-ghost');
        const newLt = db
          .prepare(
            'SELECT id, name_forward, name_reverse FROM link_types WHERE id = ?',
          )
          .get(newLtId) as { id: string; name_forward: string; name_reverse: string };
        assert.ok(newLt !== undefined, 'dangling link_type must be recreated');
        assert.equal(newLt.name_forward, 'устаревшая связь');
        assert.ok(newLt.name_reverse.startsWith('обратная сторона'));

        // Ни одно ребро не потеряно и не сменило типа.
        const links = db
          .prepare('SELECT id, type_id FROM links WHERE deleted = 0 ORDER BY id')
          .all() as Array<{ id: string; type_id: string }>;
        assert.deepEqual(links, [
          { id: 'lnk-bare', type_id: 'lt-bare' },
          { id: 'lnk-reciprocal', type_id: 'lt-reciprocal' },
        ]);

        // Имя свойства висячей связи теперь разрешается (не деградирует
        // до id): name_forward у восстановленного link_type.
        assert.equal(newLt.name_forward, 'устаревшая связь');

        // Каждый link_type (включая восстановленный) имеет ровно одно
        // свойство — структурные не в счёт.
        const propCounts = db
          .prepare(
            'SELECT json_extract(p.config, \'$.link_type_id\') AS lt_id, COUNT(*) AS cnt ' +
              'FROM properties p ' +
              "WHERE p.value_type = 'link' AND p.deleted = 0 " +
              'AND (json_extract(p.config, \'$.structural\') IS NULL OR json_extract(p.config, \'$.structural\') = 0) ' +
              'GROUP BY lt_id',
          )
          .all() as Array<{ lt_id: string; cnt: number }>;
        for (const r of propCounts) {
          assert.equal(r.cnt, 1, `link_type ${r.lt_id} must have exactly one property (got ${r.cnt})`);
        }
      } finally {
        db.close();
      }
    });

    // ------------------------------------------------------------------
    // 050: attachment_owners + content_hash (0.12.1, задача 369241e4;
    // ADR 9f90b010; сущности `attachments` 19dd0b5d и `attachment_owners`
    // 2868dac0). Владельцы переносятся из owner-колонок `attachments` в новую
    // ветвимую таблицу — включая владения СВЯЗЕЙ (`owner_type='link'`,
    // уточнение аудита K1); `content_hash` заполняется best-effort по
    // фактическому файлу. Колонки owner_* у `attachments` на этом шаге
    // остаются (объём «а»: снятие — задача домена 7678876a).
    // ------------------------------------------------------------------

    /** Apply migrations up to (excluding) 050 and return the prepared db. */
    function pre050Db(ctx: MigrationHelpersContext = {}): Database.Database {
      const dir = mkdtempSync(path.join(tmpdir(), 'etn-mig-'));
      for (const f of readdirSync(networkMigrationsDir()).filter(
        (f) => f.endsWith('.sql') && f < '050',
      )) {
        cpSync(path.join(networkMigrationsDir(), f), path.join(dir, f));
      }
      const db = new Database(':memory:');
      db.pragma('foreign_keys = ON');
      registerMigrationHelpers(db, ctx);
      runMigrations(db, dir);
      rmSync(dir, { recursive: true, force: true });
      return db;
    }

    it('050 creates the branchable attachment_owners table and keeps owner_* on attachments (volume «a»)', () => {
      const db = pre050Db();
      try {
        runMigrations(db, networkMigrationsDir());
        const cols = (
          db.prepare('SELECT name FROM pragma_table_info(?)').all('attachment_owners') as {
            name: string;
          }[]
        ).map((r) => r.name);
        for (const col of [
          'pk',
          'id',
          'layer_id',
          'deleted',
          'base_version',
          'attachment_id',
          'owner_type',
          'owner_id',
          'position',
          'created_at',
          'created_by',
        ]) {
          assert.ok(cols.includes(col), `missing attachment_owners.${col}`);
        }
        const indexes = new Set(
          (
            db
              .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
              .all() as { name: string }[]
          ).map((r) => r.name),
        );
        assert.ok(indexes.has('idx_attachment_owners_owner'), 'missing owner index');
        assert.ok(indexes.has('idx_attachment_owners_attachment'), 'missing attachment index');
        assert.ok(indexes.has('idx_attachment_owners_layer'), 'missing layer index');

        // content_hash добавлена, owner-колонки attachments сохранены.
        const attCols = (
          db.prepare('SELECT name FROM pragma_table_info(?)').all('attachments') as {
            name: string;
          }[]
        ).map((r) => r.name);
        assert.ok(attCols.includes('content_hash'), 'missing attachments.content_hash');
        assert.ok(attCols.includes('owner_type'), 'attachments.owner_type must stay (volume «a»)');
        assert.ok(attCols.includes('owner_id'), 'attachments.owner_id must stay (volume «a»)');
        assert.ok(
          indexes.has('idx_attachments_content_hash'),
          'missing partial index on attachments.content_hash',
        );
      } finally {
        db.close();
      }
    });

    it('050 migrates thought/link/publication owners into attachment_owners (link ownerships included)', () => {
      const db = pre050Db();
      try {
        const now = '2026-10-10T00:00:00Z';
        const insAtt = db.prepare(
          `INSERT INTO attachments (id, layer_id, owner_type, owner_id, kind, url, title, position, created_at, created_by)
           VALUES (?, ?, ?, ?, 'url', ?, ?, ?, ?, 'u1')`,
        );
        insAtt.run('at-thought', BASE, 'thought', 't1', 'https://a', 'мысль', 5, now);
        insAtt.run('at-link', BASE, 'link', 'l1', 'https://b', 'связь', 2, now);
        insAtt.run('at-pub', BASE, 'publication', 'p1', 'https://c', 'публикация', 0, now);

        const res = runMigrations(db, networkMigrationsDir());
        assert.deepEqual(res.applied, networkMigrationFilesFrom('050_attachment_owners.sql'));

        const rows = db
          .prepare(
            `SELECT attachment_id, owner_type, owner_id, position, layer_id, deleted
               FROM attachment_owners ORDER BY attachment_id`,
          )
          .all() as Array<{
          attachment_id: string;
          owner_type: string;
          owner_id: string;
          position: number;
          layer_id: string;
          deleted: number;
        }>;
        assert.deepEqual(rows, [
          { attachment_id: 'at-link', owner_type: 'link', owner_id: 'l1', position: 2, layer_id: BASE, deleted: 0 },
          { attachment_id: 'at-pub', owner_type: 'publication', owner_id: 'p1', position: 0, layer_id: BASE, deleted: 0 },
          { attachment_id: 'at-thought', owner_type: 'thought', owner_id: 't1', position: 5, layer_id: BASE, deleted: 0 },
        ]);
        // Ровно одно владение на вложение в слое — без дублей.
        const perAttachment = db
          .prepare('SELECT attachment_id, COUNT(*) AS c FROM attachment_owners GROUP BY attachment_id')
          .all() as { attachment_id: string; c: number }[];
        assert.ok(perAttachment.every((r) => r.c === 1), 'one ownership row per attachment expected');
      } finally {
        db.close();
      }
    });

    it('050 copies ownership per layer with the same tombstone (layer snapshot parity)', () => {
      const db = pre050Db();
      try {
        const now = '2026-10-10T00:00:00Z';
        db.prepare(
          `INSERT INTO layers (id, parent_id, title, is_base, depth, created_by, created_at, last_activity_at)
           VALUES ('lay1', ?, 'слой', 0, 1, 'u1', ?, ?)`,
        ).run(BASE, now, now);
        const insAtt = db.prepare(
          `INSERT INTO attachments (id, layer_id, owner_type, owner_id, kind, url, title, position, deleted, created_at, created_by)
           VALUES (?, ?, 'thought', 't1', 'url', ?, 'x', 0, ?, ?, 'u1')`,
        );
        insAtt.run('at-lay', BASE, 'https://x', 0, now);
        insAtt.run('at-lay', 'lay1', 'https://x', 1, now);

        runMigrations(db, networkMigrationsDir());

        const rows = db
          .prepare(
            `SELECT attachment_id, layer_id, deleted FROM attachment_owners WHERE attachment_id = 'at-lay' ORDER BY layer_id`,
          )
          .all() as Array<{ attachment_id: string; layer_id: string; deleted: number }>;
        assert.deepEqual(rows, [
          { attachment_id: 'at-lay', layer_id: BASE, deleted: 0 },
          { attachment_id: 'at-lay', layer_id: 'lay1', deleted: 1 },
        ]);
      } finally {
        db.close();
      }
    });

    it('050 fills content_hash best-effort from the file, NULL when unreadable', () => {
      const dir = mkdtempSync(path.join(tmpdir(), 'etn-hash-'));
      const attachmentsDir = path.join(dir, 'attachments');
      mkdirSync(attachmentsDir, { recursive: true });
      // Граница каталога вложений (ошибки fb21b6ba, 75d37f9b): хешируется
      // только файл внутри каталога вложений, а сам каталог обязан лежать
      // внутри dataDir; без контекста каталога хеш не считается.
      const db = pre050Db({ attachmentsDir, dataDir: dir });
      try {
        const filePath = path.join(attachmentsDir, 'sample.bin');
        const payload = Buffer.from('ETN attachment payload', 'utf8');
        writeFileSync(filePath, payload);
        const expected = createHash('sha256').update(payload).digest('hex');

        const insAtt = db.prepare(
          `INSERT INTO attachments (id, layer_id, owner_type, owner_id, kind, url, file_path, title, position, created_at, created_by)
           VALUES (?, ?, 'thought', 't1', ?, ?, ?, ?, 0, '2026-10-10T00:00:00Z', 'u1')`,
        );
        insAtt.run('at-file', BASE, 'file', null, filePath, 'файл');
        insAtt.run(
          'at-missing',
          BASE,
          'file',
          null,
          path.join(attachmentsDir, 'nope.bin'),
          'нет файла',
        );
        insAtt.run('at-url', BASE, 'url', 'https://x', null, 'url');

        runMigrations(db, networkMigrationsDir());

        const byId = new Map(
          (
            db.prepare('SELECT id, content_hash FROM attachments').all() as Array<{
              id: string;
              content_hash: string | null;
            }>
          ).map((r) => [r.id, r.content_hash]),
        );
        assert.equal(byId.get('at-file'), expected, 'existing file hashed');
        assert.equal(byId.get('at-missing'), null, 'unreadable file → NULL');
        assert.equal(byId.get('at-url'), null, 'url attachment → NULL');
      } finally {
        db.close();
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('050 does not read a file above ATTACHMENT_FILE_MAX_BYTES: content_hash stays NULL', () => {
      const dir = mkdtempSync(path.join(tmpdir(), 'etn-hash-cap-'));
      const attachmentsDir = path.join(dir, 'attachments');
      mkdirSync(attachmentsDir, { recursive: true });
      const db = pre050Db({ attachmentsDir, dataDir: dir });
      try {
        // Разреженные файлы на потолке и на байт больше: потолок — это
        // ATTACHMENT_FILE_MAX_BYTES (тот же, что у серверного хранения
        // вложений), поэтому ровно потолок хешируется, а сверх — нет.
        // Файлы лежат внутри каталога вложений (граница fb21b6ba).
        const grow = (name: string, bytes: number): string => {
          const filePath = path.join(attachmentsDir, name);
          const fd = openSync(filePath, 'w');
          try {
            ftruncateSync(fd, bytes);
          } finally {
            closeSync(fd);
          }
          return filePath;
        };
        const atLimitPath = grow('at-limit.bin', ATTACHMENT_FILE_MAX_BYTES);
        const overLimitPath = grow('over-limit.bin', ATTACHMENT_FILE_MAX_BYTES + 1);
        const dirPath = path.join(attachmentsDir, 'attachment-dir');
        mkdirSync(dirPath);
        const expectedAtLimit = createHash('sha256')
          .update(readFileSync(atLimitPath))
          .digest('hex');

        const insAtt = db.prepare(
          `INSERT INTO attachments (id, layer_id, owner_type, owner_id, kind, url, file_path, title, position, created_at, created_by)
           VALUES (?, ?, 'thought', 't1', ?, ?, ?, ?, 0, '2026-10-10T00:00:00Z', 'u1')`,
        );
        insAtt.run('at-limit', BASE, 'file', null, atLimitPath, 'на потолке');
        insAtt.run('at-over', BASE, 'file', null, overLimitPath, 'сверх потолка');
        insAtt.run('at-dir', BASE, 'file', null, dirPath, 'каталог');

        // Удержание «сверх потолка не читается» (ошибка e536f35c): путь сверх
        // потолка и каталог (не-обычный файл) не должны появляться среди
        // аргументов readFileSync. Мутация «прочитать, потом сравнить размер»
        // возвращает NULL, но это удержание ломает — всплеск памяти вернулся бы.
        // spy без реализации делегирует оригинал; named-импорты видят подмену
        // после syncBuiltinESMExports (node:fs — встроенный модуль).
        const readSpy = mock.method(fs, 'readFileSync');
        syncBuiltinESMExports();
        try {
          runMigrations(db, networkMigrationsDir());
        } finally {
          readSpy.mock.restore();
          syncBuiltinESMExports();
        }
        const readPaths = readSpy.mock.calls.map((call) => String(call.arguments[0]));

        const byId = new Map(
          (
            db.prepare('SELECT id, content_hash FROM attachments').all() as Array<{
              id: string;
              content_hash: string | null;
            }>
          ).map((r) => [r.id, r.content_hash]),
        );
        assert.equal(byId.get('at-limit'), expectedAtLimit, 'file at the cap is hashed');
        assert.equal(byId.get('at-over'), null, 'file above the cap is not read and stays NULL');
        assert.equal(byId.get('at-dir'), null, 'non-regular file (directory) → NULL');
        assert.ok(
          !readPaths.includes(overLimitPath),
          'file above the cap must not reach readFileSync',
        );
        assert.ok(!readPaths.includes(dirPath), 'directory must not reach readFileSync');
      } finally {
        db.close();
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('050 keeps content_hash NULL when the attachments dir is outside dataDir or dataDir is absent', () => {
      // Граница 75d37f9b на уровне миграций: каталог вложений обязан лежать
      // внутри dataDir. Каталог вложений вне dataDir (отдельный временный
      // каталог) и контекст без dataDir — файл не читается, content_hash NULL.
      const dataDir = mkdtempSync(path.join(tmpdir(), 'etn-hash-data-'));
      const outsideDir = mkdtempSync(path.join(tmpdir(), 'etn-hash-outside-'));
      const makeFile = (attachmentsDir: string): string => {
        mkdirSync(attachmentsDir, { recursive: true });
        const filePath = path.join(attachmentsDir, 'sample.bin');
        writeFileSync(filePath, Buffer.from('ETN attachment payload', 'utf8'));
        return filePath;
      };
      try {
        const outsideAttachments = path.join(outsideDir, 'attachments');
        const insideAttachments = path.join(dataDir, 'attachments');
        const cases: Array<{ name: string; ctx: MigrationHelpersContext; filePath: string }> = [
          {
            name: 'attachmentsDir outside dataDir',
            ctx: { attachmentsDir: outsideAttachments, dataDir },
            filePath: makeFile(outsideAttachments),
          },
          {
            name: 'attachmentsDir without dataDir',
            ctx: { attachmentsDir: insideAttachments },
            filePath: makeFile(insideAttachments),
          },
        ];

        for (const c of cases) {
          const db = pre050Db(c.ctx);
          try {
            const insAtt = db.prepare(
              `INSERT INTO attachments (id, layer_id, owner_type, owner_id, kind, url, file_path, title, position, created_at, created_by)
               VALUES (?, ?, 'thought', 't1', 'file', NULL, ?, 'файл', 0, '2026-10-10T00:00:00Z', 'u1')`,
            );
            insAtt.run('at-file', BASE, c.filePath);

            const readSpy = mock.method(fs, 'readFileSync');
            syncBuiltinESMExports();
            try {
              runMigrations(db, networkMigrationsDir());
            } finally {
              readSpy.mock.restore();
              syncBuiltinESMExports();
            }
            const readPaths = readSpy.mock.calls.map((call) => String(call.arguments[0]));
            const row = db
              .prepare("SELECT content_hash FROM attachments WHERE id = 'at-file'")
              .get() as { content_hash: string | null };
            assert.equal(row.content_hash, null, `${c.name}: content_hash stays NULL`);
            assert.ok(
              !readPaths.includes(c.filePath),
              `${c.name}: file must not reach readFileSync`,
            );
          } finally {
            db.close();
          }
        }
      } finally {
        rmSync(dataDir, { recursive: true, force: true });
        rmSync(outsideDir, { recursive: true, force: true });
      }
    });

    // ------------------------------------------------------------------
    // 053: парное свойство-связь каждому «голому» типу связи (0.15.4,
    // ошибка 117a999a). Исторические данные: MCP `etn.ontology.write`
    // создавал тип без пары, и GUI не давал править такой тип.
    // ------------------------------------------------------------------

    /** Apply migrations up to (excluding) 053 and return the prepared db. */
    function pre053Db(): Database.Database {
      const dir = mkdtempSync(path.join(tmpdir(), 'etn-mig-'));
      for (const f of readdirSync(networkMigrationsDir()).filter(
        (f) => f.endsWith('.sql') && f < '053',
      )) {
        cpSync(path.join(networkMigrationsDir(), f), path.join(dir, f));
      }
      const db = new Database(':memory:');
      db.pragma('foreign_keys = ON');
      registerMigrationHelpers(db);
      runMigrations(db, dir);
      rmSync(dir, { recursive: true, force: true });
      return db;
    }

    const ROOT_LINK_TYPE = '00000000-0000-4000-8000-000000000002';

    it('053 создаёт пару голым типам связи в базовом и рабочем слое, обходя надгробия', () => {
      const db = pre053Db();
      try {
        const now = '2026-11-09T00:00:00Z';
        const insLinkType = db.prepare(
          `INSERT INTO link_types
             (id, layer_id, name_forward, name_forward_key, name_reverse, name_reverse_key,
              parent_id, is_root, style, width, style_set, width_set, version,
              created_at, updated_at, created_by, updated_by,
              created_at_ms, updated_at_ms)
           VALUES (?, ?, ?, type_name_key(?), ?, type_name_key(?),
                   ?, ?, 'solid', 1, 1, 1, 1, ?, ?, 'u1', 'u1', 0, 0)`,
        );
        // Уникальность в `link_types` — по ПАРЕ имён, поэтому одинаковый
        // forward при разных reverse допустим (это и есть коллизия имён пары).
        const addLinkType = (
          id: string,
          layer: string,
          forward: string,
          isRoot = 0,
          reverse = `${forward}-обр`,
        ): void => {
          insLinkType.run(
            id,
            layer,
            forward,
            forward,
            reverse,
            reverse,
            isRoot === 1 ? null : ROOT_LINK_TYPE,
            isRoot,
            now,
            now,
          );
        };

        // Рабочий слой (живой, не базовый).
        db.prepare(
          `INSERT INTO layers (id, parent_id, title, is_base, depth, created_by, created_at, last_activity_at)
           VALUES ('lay-053', ?, 'слой-053', 0, 1, 'u1', ?, ?)`,
        ).run(BASE, now, now);

        addLinkType('lt-bare', BASE, 'голый-базовый');
        addLinkType('lt-layer', 'lay-053', 'голый-слойный');
        addLinkType('lt-root', BASE, 'корень-053', 1);
        // Тип, у которого пара уже есть, — не трогаем.
        addLinkType('lt-has-prop', BASE, 'уже-свойство');
        // Имя занято надгробием (deleted = 1) в базовом слое — числовой суффикс.
        addLinkType('lt-tomb', BASE, 'занято-труп');
        // Два голых типа с одинаковым forward-именем в одном слое.
        addLinkType('lt-dup1', BASE, 'дубль-имя');
        addLinkType('lt-dup2', BASE, 'дубль-имя', 0, 'дубль-имя-обр-2');

        const insProperty = db.prepare(
          `INSERT INTO properties
             (id, layer_id, deleted, base_version, name, name_key, value_type, config,
              description, created_at, updated_at, created_by, updated_by,
              created_at_ms, updated_at_ms)
           VALUES (?, ?, ?, 0, ?, type_name_key(?), ?, ?, NULL, ?, ?, 'u1', 'u1', 0, 0)`,
        );
        insProperty.run(
          'p-has-prop',
          BASE,
          0,
          'уже-свойство',
          'уже-свойство',
          'link',
          JSON.stringify({ link_type_id: 'lt-has-prop' }),
          now,
          now,
        );
        insProperty.run(
          'p-tomb',
          BASE,
          1,
          'занято-труп',
          'занято-труп',
          'text',
          null,
          now,
          now,
        );

        const bindingsBefore = (
          db.prepare('SELECT COUNT(*) AS c FROM type_properties').get() as { c: number }
        ).c;
        runMigrations(db, networkMigrationsDir());

        interface PropRow {
          id: string;
          layer_id: string;
          name: string;
          description: string | null;
          config: string;
          show_on_map: string;
          blocks_target_deletion: string;
        }
        const pairs = db
          .prepare(
            `SELECT id, layer_id, name, description, config,
                    json_type(config, '$.show_on_map') AS show_on_map,
                    json_type(config, '$.blocks_target_deletion') AS blocks_target_deletion
               FROM properties
              WHERE value_type = 'link'
                AND (json_extract(config, '$.structural') IS NULL
                     OR json_extract(config, '$.structural') = 0)
              ORDER BY name`,
          )
          .all() as PropRow[];
        const byLinkType = new Map(
          pairs.map((p) => [(JSON.parse(p.config) as { link_type_id: string }).link_type_id, p]),
        );

        // Голый тип в основе: имя = name_forward, флаги — настоящие JSON-булевы.
        const bare = byLinkType.get('lt-bare')!;
        assert.equal(bare.name, 'голый-базовый');
        assert.equal(bare.layer_id, BASE, 'свойство живёт в слое типа');
        assert.equal(bare.show_on_map, 'true', 'show_on_map — JSON true, не 1');
        assert.equal(bare.blocks_target_deletion, 'true', 'blocks_target_deletion — JSON true');
        assert.match(bare.description ?? '', /^создано миграцией 053/, 'маркер миграции');

        // Голый тип в рабочем слое — свойство в том же слое.
        const layer = byLinkType.get('lt-layer')!;
        assert.equal(layer.layer_id, 'lay-053');
        assert.equal(layer.name, 'голый-слойный');

        // Рутовый тип пары не получает.
        assert.equal(byLinkType.has('lt-root'), false, 'рутовый тип — без пары');

        // Тип с парой не раздвоен.
        assert.equal(
          pairs.filter((p) => p.id === 'p-has-prop').length,
          1,
          'существующая пара не дублируется',
        );

        // Надгробие имени: числовой суффикс.
        assert.equal(byLinkType.get('lt-tomb')!.name, 'занято-труп 2', 'суффикс при надгробии');

        // Два одинаковых forward-имени в слое — второе получает суффикс.
        const dupNames = ['lt-dup1', 'lt-dup2'].map((id) => byLinkType.get(id)!.name).sort();
        assert.deepEqual(dupNames, ['дубль-имя', 'дубль-имя 2']);

        // Привязок к типам мысли миграция не создаёт (требование e93001ac).
        const bindings = (
          db.prepare('SELECT COUNT(*) AS c FROM type_properties').get() as { c: number }
        ).c;
        assert.equal(bindings, bindingsBefore, 'type_properties не пополняются');

        // Диагностический отчёт: строка на каждую созданную пару.
        const report = db
          .prepare('SELECT link_type_id, details FROM _mig053_report')
          .all() as Array<{ link_type_id: string; details: string }>;
        assert.deepEqual(
          report.map((r) => r.link_type_id).sort(),
          ['lt-bare', 'lt-dup1', 'lt-dup2', 'lt-layer', 'lt-tomb'],
        );
        const tombDetails = JSON.parse(
          report.find((r) => r.link_type_id === 'lt-tomb')!.details,
        ) as { final_name: string; name_suffixed: number };
        assert.equal(tombDetails.final_name, 'занято-труп 2');
        assert.equal(tombDetails.name_suffixed, 1);

        // Идемпотентность SQL: повторный прогон ничего не создаёт.
        const sql = readFileSync(
          path.join(networkMigrationsDir(), '053_bare_link_type_properties.sql'),
          'utf8',
        );
        const before = pairs.length;
        db.exec(sql);
        const after = (
          db
            .prepare(
              `SELECT COUNT(*) AS c FROM properties
                WHERE value_type = 'link'
                  AND (json_extract(config, '$.structural') IS NULL
                       OR json_extract(config, '$.structural') = 0)`,
            )
            .get() as { c: number }
        ).c;
        assert.equal(after, before, 'повторный прогон — no-op');
        assert.equal(
          (db.prepare('SELECT COUNT(*) AS c FROM _mig053_report').get() as { c: number }).c,
          0,
          'отчёт повторного прогона пуст',
        );
      } finally {
        db.close();
      }
    });

    it('053 — no-op без голых типов связи', () => {
      const db = pre053Db();
      try {
        runMigrations(db, networkMigrationsDir());
        const affected = (
          db
            .prepare(
              `SELECT COUNT(*) AS c FROM properties
                WHERE json_extract(config, '$.link_type_id') IS NOT NULL
                  AND (json_extract(config, '$.structural') IS NULL
                       OR json_extract(config, '$.structural') = 0)`,
            )
            .get() as { c: number }
        ).c;
        assert.equal(affected, 0, 'голых типов нет — миграция ничего не создаёт');
        assert.equal(
          (db.prepare('SELECT COUNT(*) AS c FROM _mig053_report').get() as { c: number }).c,
          0,
        );
      } finally {
        db.close();
      }
    });

    // ------------------------------------------------------------------
    // 060: поля дат истории таймлапса (0.18.1, задача db54196a; ADR
    // b1a6fe13). Backfill существующих строк — обе даты равны created_at,
    // а не updated_at (запрет ADR).
    // ------------------------------------------------------------------

    const MIGRATION_060 = '060_thought_link_history_dates.sql';

    /** Apply migrations up to (excluding) 060 and return the prepared db. */
    function pre060Db(): Database.Database {
      const dir = mkdtempSync(path.join(tmpdir(), 'etn-mig-060-'));
      for (const f of readdirSync(networkMigrationsDir()).filter(
        (f) => f.endsWith('.sql') && f < MIGRATION_060,
      )) {
        cpSync(path.join(networkMigrationsDir(), f), path.join(dir, f));
      }
      const db = new Database(':memory:');
      db.pragma('foreign_keys = ON');
      registerMigrationHelpers(db);
      runMigrations(db, dir);
      rmSync(dir, { recursive: true, force: true });
      return db;
    }

    it('060 добавляет поля истории и backfill-ит их из created_at (не из updated_at)', () => {
      const db = pre060Db();
      try {
        const createdThought = '2024-03-01T10:00:00.000Z';
        const updatedThought = '2025-01-01T00:00:00.000Z';
        const createdLink = '2024-04-02T11:30:00.000Z';
        const updatedLink = '2025-02-02T00:00:00.000Z';
        db.prepare(
          `INSERT INTO thoughts (id, title, title_norm, active, version,
                                 created_at, created_by, updated_at, updated_by)
           VALUES (?, ?, ?, 1, 1, ?, 'u', ?, 'u')`,
        ).run('t-060', 'Мысль 060', 'мысль 060', createdThought, updatedThought);
        db.prepare(
          `INSERT INTO links (id, source_id, target_id, type_id, active, version,
                              created_at, updated_at, created_by, updated_by)
           VALUES (?, ?, ?, NULL, 1, 1, ?, ?, 'u', 'u')`,
        ).run('l-060', 't-060', 't-060-b', createdLink, updatedLink);

        const res = runMigrations(db, networkMigrationsDir());
        assert.deepEqual(res.applied, networkMigrationFilesFrom(MIGRATION_060));

        const thought = db
          .prepare(
            'SELECT content_changed_at, actuality_changed_at, created_at, updated_at FROM thoughts WHERE id = ?',
          )
          .get('t-060') as {
          content_changed_at: string;
          actuality_changed_at: string;
          created_at: string;
          updated_at: string;
        };
        assert.equal(thought.content_changed_at, createdThought, 'content_changed_at = created_at');
        assert.equal(thought.actuality_changed_at, createdThought, 'actuality_changed_at = created_at');
        assert.notEqual(thought.content_changed_at, thought.updated_at, 'updated_at не используется');

        const link = db
          .prepare(
            'SELECT content_changed_at, actuality_changed_at, created_at, updated_at FROM links WHERE id = ?',
          )
          .get('l-060') as {
          content_changed_at: string;
          actuality_changed_at: string;
          created_at: string;
          updated_at: string;
        };
        assert.equal(link.content_changed_at, createdLink, 'content_changed_at = created_at');
        assert.equal(link.actuality_changed_at, createdLink, 'actuality_changed_at = created_at');
        assert.notEqual(link.content_changed_at, link.updated_at, 'updated_at не используется');

        // Повторный прогон мигратора — файл уже применён, значения не меняются.
        const res2 = runMigrations(db, networkMigrationsDir());
        assert.equal(res2.applied.length, 0);
        assert.equal(
          (
            db.prepare('SELECT content_changed_at FROM thoughts WHERE id = ?').get('t-060') as {
              content_changed_at: string;
            }
          ).content_changed_at,
          createdThought,
        );
      } finally {
        db.close();
      }
    });

  },
);
