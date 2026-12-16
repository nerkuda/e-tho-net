/**
 * Настройка «Иерархия разделов» публикации (0.17.2, задача dea01588; тех.проект
 * 02fb2f17 «Иерархия по выбранным типам связей в отборах и публикациях»;
 * ADR 82f99976 «Иерархия разделов публикации — явная настройка документа»,
 * ADR 421dc47d п.2 «форма общая с листом AST»; требования bc147b40 (колонка),
 * 04e0b669 (дерево по настройке), e20746ec (неразрешимые типы)).
 *
 * Покрывается здесь:
 *   * миграция `058_publication_section_hierarchy.sql`: колонка
 *     `publications.section_hierarchy` появляется, у прежних строк — NULL
 *     (прежнее поведение, а не «без миграции»);
 *   * запись/чтение: все режимы (`structural`, `all_links`, `link_types`),
 *     PATCH без поля настройку не сбрасывает, `null` возвращает структурные
 *     связи; DTO карточки и `listAllPublications` отдают настройку;
 *   * валидация формы — единая с листом AST (`parseHierarchyLinkTypes`):
 *     неизвестный режим/ключ, `link_types` при чужом режиме, отсутствующий или
 *     пустой набор — `VALIDATION_ERROR` с полем; удалённый тип связи — та же
 *     диагностика, что у отбора (`filter_entity_deleted`).
 *
 * Сборка дерева по настройке, ручной порядок и предупреждения — соседний
 * блок в `publication-assembly-service.test.ts`; перенос `.etnx` —
 * `etnx-publications.test.ts`; REST/MCP-паритет — `routes-publications.test.ts`
 * и `mcp-publications.test.ts`.
 *
 * Пропускается, когда нативная сборка `better-sqlite3` недоступна.
 */

import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import Database from 'better-sqlite3';

import { EtnError } from '@etn/shared';

import { createInMemoryNetworkDb, NetworkDb, registerMigrationHelpers } from '../src/db/network-db.js';
import { runMigrations } from '../src/db/migrator.js';
import { createLinkType, deleteLinkType } from '../src/domain/link-type-service.js';
import {
  createPublication,
  getPublication,
  listAllPublications,
  updatePublication,
} from '../src/domain/publication-service.js';
import { assemblePublication } from '../src/domain/publication-assembly-service.js';
import { networkMigrationsDir } from '../src/paths.js';

/** Миграция под проверкой (номер зарезервирован за задачей 16.12.2026). */
const MIGRATION = '058_publication_section_hierarchy.sql';
const USER = 'u';
const NOW = '2024-01-01T00:00:00Z';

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

const skip = !nativeAvailable();

/** Код и поле ошибки EtnError. */
function errorOf(err: unknown): { code: string; details: Record<string, unknown> } {
  assert.ok(err instanceof EtnError, `ожидалась EtnError, получено ${String(err)}`);
  return { code: err.code, details: (err.details ?? {}) as Record<string, unknown> };
}

/** Создать тип связи (набор режима `link_types` адресует id типов). */
function seedLinkType(ndb: NetworkDb, forward: string): string {
  return createLinkType(ndb, { name_forward: forward, name_reverse: `${forward}-обр` }, USER).id;
}

/**
 * БД в состоянии «строго до 058»: мигратор читает каталог целиком, поэтому
 * файлы меньше 058 копируются во временный каталог и применяются оттуда.
 */
function pre058Db(): Database.Database {
  const dir = mkdtempSync(path.join(tmpdir(), 'etn-mig-058-'));
  for (const file of readdirSync(networkMigrationsDir()).filter(
    (f) => f.endsWith('.sql') && f < MIGRATION,
  )) {
    cpSync(path.join(networkMigrationsDir(), file), path.join(dir, file));
  }
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  registerMigrationHelpers(db, { warn: () => undefined });
  runMigrations(db, dir);
  rmSync(dir, { recursive: true, force: true });
  return db;
}

/** Есть ли колонка у таблицы. */
function hasColumn(db: Database.Database, table: string, column: string): boolean {
  const info = db.pragma(`table_info(${table})`) as Array<{ name: string }>;
  return info.some((c) => c.name === column);
}

describe('публикация: настройка «Иерархия разделов» (dea01588)', { skip }, () => {
  it('миграция 058 добавляет section_hierarchy; у прежних строк — NULL', () => {
    const db = pre058Db();
    try {
      assert.equal(
        hasColumn(db, 'publications', 'section_hierarchy'),
        false,
        'до 058 колонки нет (состояние прежних баз)',
      );
      // Строка публикации, созданная до миграции: послe неё настройка — NULL,
      // то есть прежнее поведение (структурные связи), а не потеря данных.
      db.prepare(
        `INSERT INTO publications (id, title, created_at, created_by, updated_at, updated_by)
         VALUES (?, 'До 058', ?, ?, ?, ?)`,
      ).run('pre-058-publication', NOW, USER, NOW, USER);

      runMigrations(db, networkMigrationsDir());

      assert.equal(
        hasColumn(db, 'publications', 'section_hierarchy'),
        true,
        'после 058 колонка есть',
      );
      const row = db
        .prepare('SELECT section_hierarchy FROM publications WHERE id = ?')
        .get('pre-058-publication') as { section_hierarchy: string | null };
      assert.equal(row.section_hierarchy, null, 'прежняя строка — NULL (структурные связи)');
      const info = db.pragma('table_info(publications)') as Array<{
        name: string;
        notnull: number;
        dflt_value: string | null;
      }>;
      const column = info.find((c) => c.name === 'section_hierarchy')!;
      assert.equal(column.notnull, 0, 'колонка nullable: NULL — штатное значение');
      assert.equal(column.dflt_value, null, 'DEFAULT не задан: NULL остаётся NULL');
    } finally {
      db.close();
    }
  });

  it('создание принимает все режимы и отдаёт настройку в карточке и списке среза', () => {
    const ndb = createInMemoryNetworkDb();
    try {
      const linkTypeId = seedLinkType(ndb, 'Входит в книгу');
      const structural = createPublication(
        ndb,
        { title: 'Структурные', section_hierarchy: { mode: 'structural' } },
        USER,
      );
      assert.deepEqual(structural.section_hierarchy, { mode: 'structural' });
      const allLinks = createPublication(
        ndb,
        { title: 'Все связи', section_hierarchy: { mode: 'all_links' } },
        USER,
      );
      assert.deepEqual(allLinks.section_hierarchy, { mode: 'all_links' });
      const typed = createPublication(
        ndb,
        {
          title: 'Типы связей',
          section_hierarchy: {
            mode: 'link_types',
            link_types: { type_ids: [linkTypeId], include_untyped: true },
          },
        },
        USER,
      );
      assert.deepEqual(typed.section_hierarchy, {
        mode: 'link_types',
        link_types: { type_ids: [linkTypeId], include_untyped: true },
      });
      // `{ all: true }` — форма набора, а не отдельный режим (ADR 421dc47d п.1).
      const allTypes = createPublication(
        ndb,
        {
          title: 'Все типы',
          section_hierarchy: { mode: 'link_types', link_types: { all: true } },
        },
        USER,
      );
      assert.deepEqual(allTypes.section_hierarchy, {
        mode: 'link_types',
        link_types: { all: true },
      });
      // Редуцированная wire-запись нормализуется набором (единая функция формы).
      const reduced = createPublication(
        ndb,
        {
          title: 'Редуцированная',
          section_hierarchy: { mode: 'link_types', link_types: { type_ids: [linkTypeId] } } as never,
        },
        USER,
      );
      assert.deepEqual(reduced.section_hierarchy, {
        mode: 'link_types',
        link_types: { type_ids: [linkTypeId], include_untyped: false },
      });

      assert.deepEqual(getPublication(ndb, typed.id)?.section_hierarchy, typed.section_hierarchy);
      const listed = listAllPublications(ndb).find((p) => p.id === typed.id);
      assert.deepEqual(listed?.section_hierarchy, typed.section_hierarchy);
      const defaulted = createPublication(ndb, { title: 'Без настройки' }, USER);
      assert.equal(defaulted.section_hierarchy, null, 'поле не задано — NULL (структурные связи)');
    } finally {
      ndb.close();
    }
  });

  it('PATCH без поля настройку не сбрасывает; null возвращает структурные связи', () => {
    const ndb = createInMemoryNetworkDb();
    try {
      const linkTypeId = seedLinkType(ndb, 'Входит в книгу');
      const pub = createPublication(
        ndb,
        {
          title: 'Правка',
          section_hierarchy: { mode: 'link_types', link_types: { type_ids: [linkTypeId], include_untyped: false } },
        },
        USER,
      );
      const patched = updatePublication(ndb, pub.id, { subtitle: 'Новый подзаголовок' }, USER);
      assert.deepEqual(
        patched.section_hierarchy,
        pub.section_hierarchy,
        'PATCH без поля настройку не трогает',
      );
      assert.equal(patched.version, pub.version + 1, 'PATCH прошёл');

      const reset = updatePublication(ndb, pub.id, { section_hierarchy: null }, USER);
      assert.equal(reset.section_hierarchy, null, 'null — структурные связи');
      assert.deepEqual(getPublication(ndb, pub.id)?.section_hierarchy, null);
    } finally {
      ndb.close();
    }
  });

  it('нечестные формы настройки отвергаются VALIDATION_ERROR с полем', () => {
    const ndb = createInMemoryNetworkDb();
    try {
      const linkTypeId = seedLinkType(ndb, 'Входит в книгу');
      const cases: Array<{ value: unknown; field: string }> = [
        { value: { mode: 'by_parents' }, field: 'section_hierarchy.mode' },
        { value: { mode: 'structural', link_types: { all: true } }, field: 'section_hierarchy.link_types' },
        { value: { mode: 'all_links', link_types: { type_ids: [linkTypeId] } }, field: 'section_hierarchy.link_types' },
        { value: { mode: 'link_types' }, field: 'section_hierarchy.link_types' },
        { value: { mode: 'link_types', link_types: {} }, field: 'section_hierarchy.link_types' },
        {
          value: { mode: 'link_types', link_types: { all: true, type_ids: [linkTypeId] } },
          field: 'section_hierarchy.link_types.type_ids',
        },
        { value: { mode: 'link_types', link_types: { all: true, include_untyped: true } }, field: 'section_hierarchy.link_types.include_untyped' },
        { value: { mode: 'all_links', extra: 1 }, field: 'section_hierarchy' },
        { value: 'structural', field: 'section_hierarchy' },
        { value: [], field: 'section_hierarchy' },
      ];
      for (const { value, field } of cases) {
        try {
          createPublication(ndb, { title: `Плохая форма ${field}`, section_hierarchy: value as never }, USER);
          assert.fail(`ожидалась ошибка формы для ${JSON.stringify(value)}`);
        } catch (err) {
          const { code, details } = errorOf(err);
          assert.equal(code, 'VALIDATION_ERROR', JSON.stringify(value));
          assert.equal(details.field, field, JSON.stringify(value));
        }
      }
      // Невалидный PATCH не меняет сохранённую настройку.
      const pub = createPublication(ndb, { title: 'Живая' }, USER);
      assert.throws(
        () => updatePublication(ndb, pub.id, { section_hierarchy: { mode: 'link_types' } as never }, USER),
        (err: unknown) => errorOf(err).code === 'VALIDATION_ERROR',
      );
      assert.equal(getPublication(ndb, pub.id)?.section_hierarchy, null);
    } finally {
      ndb.close();
    }
  });

  it('не-UUID id типа связи отвергается VALIDATION_ERROR, как у отбора (требование e20746ec)', () => {
    const ndb = createInMemoryNetworkDb();
    try {
      const cases: Array<{ value: unknown; field: string }> = [
        {
          value: { mode: 'link_types', link_types: { type_ids: ['Входит в книгу'], include_untyped: false } },
          field: 'section_hierarchy.link_types.type_ids[0]',
        },
        {
          value: {
            mode: 'link_types',
            link_types: { type_ids: [seedLinkType(ndb, 'Входит в книгу'), 'not-a-uuid'], include_untyped: true },
          },
          field: 'section_hierarchy.link_types.type_ids[1]',
        },
      ];
      for (const { value, field } of cases) {
        try {
          createPublication(ndb, { title: `Не-UUID ${field}`, section_hierarchy: value as never }, USER);
          assert.fail(`ожидалась ошибка не-UUID для ${JSON.stringify(value)}`);
        } catch (err) {
          const { code, details } = errorOf(err);
          assert.equal(code, 'VALIDATION_ERROR', JSON.stringify(value));
          assert.equal(details.field, field, JSON.stringify(value));
          assert.match(String(details.value), /Входит в книгу|not-a-uuid/);
        }
      }
      // PATCH той же формы тоже отвергается — запись не принимает не-UUID id.
      const pub = createPublication(ndb, { title: 'Не-UUID PATCH' }, USER);
      assert.throws(
        () =>
          updatePublication(
            ndb,
            pub.id,
            {
              section_hierarchy: {
                mode: 'link_types',
                link_types: { type_ids: ['Входит в книгу'], include_untyped: false },
              } as never,
            },
            USER,
          ),
        (err: unknown) => {
          const { code, details } = errorOf(err);
          return code === 'VALIDATION_ERROR' && details.field === 'section_hierarchy.link_types.type_ids[0]';
        },
      );
      assert.equal(getPublication(ndb, pub.id)?.section_hierarchy, null, 'живое значение не изменилось');
    } finally {
      ndb.close();
    }
  });

  it('битое значение колонки читается как NULL: сборка не падает (замечание приёмки)', () => {
    const ndb = createInMemoryNetworkDb();
    try {
      const pub = createPublication(ndb, { title: 'Битая настройка' }, USER);
      // Повреждённое значение может попасть в колонку помимо записи (импорт,
      // ручная правка БД). Сырой TypeError из сборки — 500 на GET документа.
      ndb
        .prepare(`UPDATE publications SET section_hierarchy = ? WHERE id = ?`)
        .run('{"mode":"by_parents"}', pub.id);

      assert.equal(
        getPublication(ndb, pub.id)?.section_hierarchy,
        null,
        'неразбираемое значение = отсутствие настройки (структурные связи)',
      );
      const doc = assemblePublication(ndb, pub.id, USER);
      assert.equal(doc.publication.section_hierarchy, null, 'сборка отдаёт NULL, а не исключение');
      assert.ok(Array.isArray(doc.sections), 'дерево собрано');

      // Нечитаемый JSON — та же деградация до NULL.
      ndb
        .prepare(`UPDATE publications SET section_hierarchy = ? WHERE id = ?`)
        .run('{не json', pub.id);
      assert.equal(getPublication(ndb, pub.id)?.section_hierarchy, null);
      assert.equal(assemblePublication(ndb, pub.id, USER).publication.section_hierarchy, null);
    } finally {
      ndb.close();
    }
  });

  it('удалённый тип связи в настройке — VALIDATION_ERROR filter_entity_deleted', () => {
    const ndb = createInMemoryNetworkDb();
    try {
      const linkTypeId = seedLinkType(ndb, 'Удаляемый тип');
      deleteLinkType(ndb, linkTypeId, undefined);
      try {
        createPublication(
          ndb,
          {
            title: 'Мёртвый тип',
            section_hierarchy: { mode: 'link_types', link_types: { type_ids: [linkTypeId], include_untyped: false } },
          },
          USER,
        );
        assert.fail('ожидалась ошибка удалённого типа связи');
      } catch (err) {
        const { code, details } = errorOf(err);
        assert.equal(code, 'VALIDATION_ERROR');
        assert.equal(
          details.reason,
          'filter_entity_deleted',
          'диагностика та же, что у отбора (единый словарь, коммит aaabfbf3)',
        );
        const diagnostics = details.diagnostics as Array<{ code: string; value_label?: string }>;
        assert.ok(Array.isArray(diagnostics) && diagnostics.length === 1, 'diagnostics несёт запись');
        assert.equal(diagnostics[0]!.code, 'entity_deleted');
        assert.equal(diagnostics[0]!.value_label, linkTypeId, 'id удалённого типа в диагностике');
      }
      // PATCH тоже отвергает удалённый тип и сохранённую настройку не меняет.
      const pub = createPublication(ndb, { title: 'Проверка PATCH' }, USER);
      assert.throws(
        () =>
          updatePublication(
            ndb,
            pub.id,
            {
              section_hierarchy: { mode: 'link_types', link_types: { type_ids: [linkTypeId], include_untyped: true } },
            },
            USER,
          ),
        (err: unknown) => errorOf(err).details.reason === 'filter_entity_deleted',
      );
      assert.equal(getPublication(ndb, pub.id)?.section_hierarchy, null);
    } finally {
      ndb.close();
    }
  });

  it('нормализация набора: повтор id схлопывается, порядок не важен', () => {
    const ndb = createInMemoryNetworkDb();
    try {
      const first = seedLinkType(ndb, 'Первый');
      const second = seedLinkType(ndb, 'Второй');
      const pub = createPublication(
        ndb,
        {
          title: 'Повторы',
          section_hierarchy: {
            mode: 'link_types',
            link_types: { type_ids: [second, first, second], include_untyped: false },
          },
        },
        USER,
      );
      assert.deepEqual(pub.section_hierarchy, {
        mode: 'link_types',
        link_types: { type_ids: [second, first], include_untyped: false },
      });
    } finally {
      ndb.close();
    }
  });
});
