/**
 * Unit tests for the comment domain service and the markdown renderer
 * (task C7).
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';

import { BASE_LAYER_ID, EtnError } from '@etn/shared';

import DatabaseConstructor from 'better-sqlite3';

import { createInMemoryNetworkDb } from '../src/db/network-db.js';
import type { NetworkDb } from '../src/db/network-db.js';
import {
  createComment,
  createCommentWithTargets,
  addCommentTarget,
  removeCommentTarget,
  deleteComment,
  getComment,
  getCommentsPreview,
  listComments,
  updateComment,
} from '../src/domain/comment-service.js';
import { DEFAULT_MAX_LENGTH, renderMarkdown } from '@etn/markdown';
import { acquireLock } from '../src/domain/lock-service.js';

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

/** Seed a thought directly so the polymorphic owner exists. */
function seedThought(ndb: NetworkDb, title = 'Seed'): string {
  const id = randomUUID();
  ndb
    .prepare(
      `INSERT INTO thoughts (id, title, title_norm, active, is_protected, is_root,
                             version, created_at, created_by, updated_at, updated_by)
       VALUES (?, ?, ?, 1, 0, 0, 1, '2024-01-01T00:00:00Z', 'u', '2024-01-01T00:00:00Z', 'u')`,
    )
    .run(id, title, title.toLowerCase());
  return id;
}

/** Seed the protected HOME thought (is_root = 1). */
function seedHome(ndb: NetworkDb): string {
  const id = randomUUID();
  ndb
    .prepare(
      `INSERT INTO thoughts (id, title, title_norm, active, is_protected, is_root,
                             version, created_at, created_by, updated_at, updated_by)
       VALUES (?, ?, ?, 1, 1, 1, 1, '2024-01-01T00:00:00Z', 'u', '2024-01-01T00:00:00Z', 'u')`,
    )
    .run(id, 'HOME', 'home');
  return id;
}

/** Seed a link directly so the polymorphic owner exists. */
function seedLink(ndb: NetworkDb): string {
  const a = seedThought(ndb, 'A');
  const b = seedThought(ndb, 'B');
  const id = randomUUID();
  ndb
    .prepare(
      `INSERT INTO links (id, source_id, target_id, type_id, active, version,
                          created_at, updated_at, created_by, updated_by)
       VALUES (?, ?, ?, NULL, 1, 1, '2024', '2024', 'u', 'u')`,
    )
    .run(id, a, b);
  return id;
}

/**
 * Вставить комментарий напрямую (минуя рендер markdown): стенд плана
 * `listComments` создаёт тысячи строк, `createComment` для этого слишком дорог.
 */
function insertCommentRow(
  ndb: NetworkDb,
  id: string,
  ownerId: string,
  kind: 'permanent' | 'chronological',
  body: string,
  validFrom: string,
): void {
  ndb
    .prepare(
      `INSERT INTO comments (id, owner_type, owner_id, kind, title, body_md, body_html,
                             valid_from, valid_to, version, created_at, updated_at,
                             created_by, updated_by)
       VALUES (?, 'thought', ?, ?, NULL, ?, ?, ?, ?, 1, ?, ?, 'u', 'u')`,
    )
    .run(id, ownerId, kind, body, `<p>${body}</p>`, validFrom, kind === 'permanent' ? null : validFrom, validFrom, validFrom);
}

/**
 * Шум стенда: `count` комментариев с уникальными владельцами (не наш владелец).
 * Как и в живой базе, у каждого комментария есть первичная привязка в
 * `comment_targets` (L20: `comments.owner_*` — лишь первая из целей).
 */
function seedNoiseComments(ndb: NetworkDb, count: number): void {
  const attach = ndb.prepare(
    `INSERT INTO comment_targets (comment_id, owner_type, owner_id) VALUES (?, 'thought', ?)`,
  );
  ndb.transaction(() => {
    for (let i = 0; i < count; i += 1) {
      const id = `noise-${randomUUID()}`;
      const ownerId = `noise-owner-${randomUUID()}`;
      insertCommentRow(ndb, id, ownerId, 'chronological', `шум ${i}`, '2024-02-01T00:00:00.000Z');
      attach.run(id, ownerId);
    }
  });
}

/**
 * Перехватить SQL, который чтение комментариев (`run`) готовит на этом
 * соединении, и снять `EXPLAIN QUERY PLAN` по каждому запросу к комментариям
 * (кроме `loadTargets`, который адресует строки по `comment_id`).
 *
 * Параметры подставляются литералами реального владельца: `NULL` для этой
 * проверки негоден — со статистикой (`ANALYZE`) SQLite знает, что `col = NULL`
 * заведомо не даёт строк, и планирует по пустому результату (скан вместо
 * индекса). Литерал даёт ровно тот план, что исполняется на реальных bind-
 * параметрах.
 */
function captureCommentQueryPlans(
  ndb: NetworkDb,
  ownerId: string,
  run: () => void,
): string[][] {
  const captured: string[] = [];
  const original = ndb.prepare.bind(ndb) as (sql: string) => unknown;
  (ndb as unknown as { prepare: (sql: string) => unknown }).prepare = (sql: string) => {
    captured.push(sql);
    return original(sql);
  };
  try {
    run();
  } finally {
    (ndb as unknown as { prepare: (sql: string) => unknown }).prepare = original;
  }
  const literals = ["'thought'", `'${ownerId.replace(/'/g, "''")}'`];
  return captured
    .filter((sql) => /\bcomments_v\b/.test(sql) && !/\bcomment_id IN\b/.test(sql))
    .map((sql) => {
      let index = 0;
      const bound = sql.replace(/\?/g, () => literals[index++ % literals.length]!);
      return (
        ndb.prepare(`EXPLAIN QUERY PLAN ${bound}`).all() as Array<{ detail: string }>
      ).map((row) => row.detail);
    });
}

/** Планы запросов {@link listComments} (ошибка 46bda0e8). */
function captureListCommentPlans(ndb: NetworkDb, ownerId: string): string[][] {
  return captureCommentQueryPlans(ndb, ownerId, () => {
    listComments(ndb, 'thought', ownerId);
  });
}

/** Планы запросов {@link getCommentsPreview} (ошибка cda15fb3). */
function capturePreviewPlans(ndb: NetworkDb, ownerId: string): string[][] {
  return captureCommentQueryPlans(ndb, ownerId, () => {
    getCommentsPreview(ndb, 'thought', ownerId);
  });
}
/**
 * «Отпечаток» плана: какие индексы/ключи используются, без конкретных
 * оценок и порядка строк. Нужен для сравнения планов на разных объёмах —
 * стоимость не должна зависеть от общего числа комментариев сети.
 */
function indexFingerprint(details: string): string {
  const used = details.match(/(?:USING (?:COVERING )?INDEX|USING INTEGER PRIMARY KEY) [^\s|]+/g) ?? [];
  return used.join(',');
}

describe('markdown renderer', () => {
  it('escapes raw HTML so injected tags are inert', () => {
    const html = renderMarkdown('<script>alert(1)</script>');
    assert.ok(!html.includes('<script>'));
    assert.ok(html.includes('&lt;script&gt;'));
  });

  it('renders headings, bold, italic, code and lists', () => {
    const html = renderMarkdown('# Title\n\n**bold** *italic* `code`\n\n- a\n- b');
    assert.ok(html.includes('<h1>Title</h1>'));
    assert.ok(html.includes('<strong>bold</strong>'));
    assert.ok(html.includes('<em>italic</em>'));
    assert.ok(html.includes('<code>code</code>'));
    assert.ok(html.includes('<li>a</li>'));
    assert.ok(html.includes('<li>b</li>'));
  });

  it('renders a fenced code block with a language class', () => {
    const html = renderMarkdown('```ts\nconst x = 1;\n```');
    assert.ok(html.includes('<pre><code class="hljs language-ts">'));
    assert.ok(html.includes('hljs-keyword'));
    assert.ok(html.includes('const'));
  });

  it('renders images and links with allow-listed URLs', () => {
    const html = renderMarkdown('![alt](https://e.com/i.png "t") [x](http://e.com)');
    assert.ok(html.includes('<img src="https://e.com/i.png" alt="alt" title="t" />'));
    assert.ok(html.includes('<a href="http://e.com">x</a>'));
  });

  it('rejects javascript: URLs, rendering them as plain text', () => {
    const html = renderMarkdown('[click](javascript:alert(1))');
    assert.ok(!html.includes('href="javascript'));
    assert.ok(html.includes('click'));
  });

  it('allows file:// and etnimg:// URLs for images; etnimg:// also in link position', () => {
    // Images pasted from the clipboard reference local attachment files —
    // file:// directly, or via the client's etnimg:// protocol (which also
    // loads from the dev http origin).
    const img = renderMarkdown('![alt](file:///C:/pics/img%201.png)');
    assert.ok(img.includes('<img src="file:///C:/pics/img%201.png" alt="alt"'));
    const etnimg = renderMarkdown('![alt](etnimg://c/pics/img%201.png)');
    assert.ok(etnimg.includes('<img src="etnimg://c/pics/img%201.png" alt="alt"'));
    // Attachment-file references `[имя](etnimg://…)` render as a real `<a>`
    // (карточка ETN 33379769); file:// stays plain text in link position.
    const link = renderMarkdown('[x](file:///C:/secrets.txt) [y](etnimg://c/s.txt)');
    assert.ok(!link.includes('href="file'));
    assert.ok(link.includes('<a href="etnimg://c/s.txt">y</a>'));
  });

  it('renders a GFM table', () => {
    const html = renderMarkdown('| a | b |\n| --- | --- |\n| 1 | 2 |');
    assert.ok(html.includes('<table>'));
    assert.ok(html.includes('<th>a</th>'));
    assert.ok(html.includes('<td>1</td>'));
  });

  it('renders a blockquote', () => {
    const html = renderMarkdown('> wisdom');
    assert.ok(html.includes('<blockquote>'));
    assert.ok(html.includes('wisdom'));
  });
});

describe(
  'comment-service',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    const USER = 'user-1';

    it('creates a permanent comment and renders body_html', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = seedThought(ndb);
        const c = createComment(ndb, 'thought', t, { kind: 'permanent', body_md: '# Hi' }, USER);
        assert.equal(c.kind, 'permanent');
        assert.equal(c.title, null);
        assert.equal(c.valid_to, null, 'permanent valid_to is always null');
        assert.equal(c.valid_from, c.created_at, 'permanent valid_from = created_at');
        assert.equal(c.version, 1);
        assert.ok(c.body_html.includes('<h1>Hi</h1>'));
      } finally {
        ndb.close();
      }
    });

    it('rejects a second permanent comment for the same owner (409 DUPLICATE)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = seedThought(ndb);
        createComment(ndb, 'thought', t, { kind: 'permanent', body_md: 'first' }, USER);
        assert.throws(
          () => createComment(ndb, 'thought', t, { kind: 'permanent', body_md: 'second' }, USER),
          (e: unknown) => e instanceof EtnError && e.code === 'DUPLICATE',
        );
      } finally {
        ndb.close();
      }
    });

    it('allows many chronological comments and respects validity defaults', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = seedThought(ndb);
        const c1 = createComment(
          ndb,
          'thought',
          t,
          { kind: 'chronological', body_md: 'one', valid_from: '2024-01-01' },
          USER,
        );
        const c2 = createComment(
          ndb,
          'thought',
          t,
          { kind: 'chronological', body_md: 'two', valid_from: '2024-02-01', valid_to: '' },
          USER,
        );
        // 0.10.1: date-only → полный UTC-инстанс; пустое окончание
        // хронологической заполняется её началом (ADR 994d076a).
        assert.equal(c1.valid_from, '2024-01-01T00:00:00.000Z');
        assert.equal(c1.valid_to, c1.valid_from, 'valid_to по умолчанию = valid_from');
        assert.equal(c2.valid_to, c2.valid_from, 'пустое valid_to = valid_from');
        const list = listComments(ndb, 'thought', t);
        assert.equal(list.length, 2);
        assert.deepEqual(
          list.map((c) => c.body_md),
          ['one', 'two'],
          'chronological ordered by valid_from',
        );
      } finally {
        ndb.close();
      }
    });

    /**
     * Регресс ошибки 46bda0e8 (корень 2): `listComments` читается клиентом на
     * каждую видимую строку холста/дерева (N+1), и его стоимость не должна
     * зависеть от общего числа комментариев сети.
     *
     * Прежний предикат `owner = ? OR EXISTS (SELECT … FROM comment_targets_v)`
     * не даёт планировщику OR-оптимизации через temp-представление: запрос
     * сканировал ВСЕ комментарии видимого слоя
     * (`SEARCH t USING INDEX idx_comments_layer (layer_id=?)`). Тест
     * перехватывает SQL, который готовит сервис, и закрепляет: выборки
     * ведутся индексами владельца (`idx_comments_owner`/`idx_comments_chrono`
     * и `idx_comment_targets_owner`), а план одинаков при любом объёме чужих
     * комментариев.
     */
    it('listComments читает только комментарии владельца: индексы владельца, не скан слоя', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const owner = seedThought(ndb, 'Владелец');
        const other = seedThought(ndb, 'Чужой');

        // Два комментария владельца: один — первичным владельцем, второй —
        // только m2m-целью (семантика L20 обязана сохраниться).
        const ownId = randomUUID();
        insertCommentRow(ndb, ownId, owner, 'chronological', 'свой', '2024-01-01T00:00:00.000Z');
        insertCommentRow(ndb, randomUUID(), other, 'chronological', 'чужой', '2024-01-02T00:00:00.000Z');
        const sharedId = randomUUID();
        insertCommentRow(ndb, sharedId, other, 'chronological', 'общий', '2024-01-03T00:00:00.000Z');
        ndb
          .prepare(
            `INSERT INTO comment_targets (comment_id, owner_type, owner_id) VALUES (?, 'thought', ?)`,
          )
          .run(sharedId, owner);

        seedNoiseComments(ndb, 50);
        // Статистика планировщика — часть контракта (требование 239be851):
        // живая база получает её на открытии после миграций и поддерживает
        // `PRAGMA optimize` при закрытии соединения. Без статистики SQLite
        // оценивает `idx_comments_layer` ниже owner-индексов и выбирает
        // перебор слоя — тест закрепляет план при НОРМАЛЬНОЙ статистике.
        // Малые объёмы не показательны (скан крошечной таблицы дешевле
        // индекса), поэтому план проверяется на объёмах живой сети.
        seedNoiseComments(ndb, 5000);
        ndb.exec('ANALYZE');
        const list = listComments(ndb, 'thought', owner);
        const plans = captureListCommentPlans(ndb, owner);

        assert.deepEqual(
          list.map((c) => c.id),
          [ownId, sharedId],
          'владелец видит свой комментарий и комментарий, привязанный целью',
        );

        const details = plans.flat().join(' | ');
        assert.ok(
          !/USING (?:COVERING )?INDEX idx_comments_layer \(layer_id=\?\)/.test(details),
          `listComments не должен перебирать комментарии слоя: ${details}`,
        );
        assert.ok(
          plans.some((plan) =>
            plan.some((d) =>
              /USING (?:COVERING )?INDEX idx_comments_(?:owner|chrono) \(owner_type=\? AND owner_id=\?\)/.test(d),
            ),
          ),
          `выборка владельца обязана идти индексом владельца: ${details}`,
        );
        assert.ok(
          plans.some((plan) =>
            plan.some((d) =>
              /USING (?:COVERING )?INDEX idx_comment_targets_owner \(owner_type=\? AND owner_id=\?\)/.test(d),
            ),
          ),
          `выборка по m2m-целям обязана идти idx_comment_targets_owner: ${details}`,
        );

        // План не зависит от объёма: ещё 15 тыс. чужих комментариев дают те же
        // индексы (проверка «стоимость не зависит от числа комментариев сети»).
        seedNoiseComments(ndb, 15_000);
        ndb.exec('ANALYZE');
        const grownDetails = captureListCommentPlans(ndb, owner).flat().join(' | ');
        assert.equal(
          indexFingerprint(grownDetails),
          indexFingerprint(details),
          `план изменился от объёма: было «${details}», стало «${grownDetails}»`,
        );
      } finally {
        ndb.close();
      }
    });

    /**
     * Регресс ошибки cda15fb3: `getCommentsPreview` (MCP
     * `comments.previewBatch`, подграф мыслей) планировал `SCAN t` — предикат
     * `owner = ? OR EXISTS (…)` по `comments_v` не даёт OR-оптимизации через
     * temp-представление, стоимость росла с объёмом сети (замер верификатора:
     * 0.68 → 17.12 мс при 937 → 21 074 комментариях). Тот же класс, что
     * `listComments` (46bda0e8): две индексируемые выборки (владелец и
     * m2m-цели), дедупликация и порядок — в памяти.
     */
    it('getCommentsPreview читает только комментарии владельца: индексы, не скан слоя', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const owner = seedThought(ndb, 'Владелец превью');
        const other = seedThought(ndb, 'Чужой превью');

        // Два комментария владельца: свой (первичный владелец) и общий
        // (только m2m-цель) — семантика L20 обязана сохраниться.
        const ownId = randomUUID();
        insertCommentRow(ndb, ownId, owner, 'chronological', 'свой', '2024-01-01T00:00:00.000Z');
        insertCommentRow(
          ndb,
          randomUUID(),
          other,
          'chronological',
          'чужой',
          '2024-01-02T00:00:00.000Z',
        );
        const sharedId = randomUUID();
        insertCommentRow(ndb, sharedId, other, 'chronological', 'общий', '2024-01-03T00:00:00.000Z');
        ndb
          .prepare(
            `INSERT INTO comment_targets (comment_id, owner_type, owner_id) VALUES (?, 'thought', ?)`,
          )
          .run(sharedId, owner);

        // Тот же объём и та же статистика, что у сторожа listComments:
        // малые объёмы не показательны (скан крошечной таблицы дешевле
        // индекса), план проверяется на объёмах живой сети.
        seedNoiseComments(ndb, 50);
        seedNoiseComments(ndb, 5000);
        ndb.exec('ANALYZE');

        const preview = getCommentsPreview(ndb, 'thought', owner);
        const plans = capturePreviewPlans(ndb, owner);

        assert.deepEqual(
          preview.chronological.entries.map((e) => e.id),
          [sharedId, ownId],
          'владелец видит свой комментарий и комментарий-цель, порядок — valid_from DESC',
        );
        assert.equal(preview.chronological.total, 2, 'total — число видимых владельцу записей');

        const details = plans.flat().join(' | ');
        assert.ok(
          !/\bSCAN\b/.test(details),
          `getCommentsPreview не должен сканировать комментарии: ${details}`,
        );
        assert.ok(
          !/USING (?:COVERING )?INDEX idx_comments_layer \(layer_id=\?\)/.test(details),
          `getCommentsPreview не должен перебирать комментарии слоя: ${details}`,
        );
        assert.ok(
          plans.some((plan) =>
            plan.some((d) =>
              /USING (?:COVERING )?INDEX idx_comments_(?:owner|chrono) \(owner_type=\? AND owner_id=\?\)/.test(d),
            ),
          ),
          `выборка владельца обязана идти индексом владельца: ${details}`,
        );
        assert.ok(
          plans.some((plan) =>
            plan.some((d) =>
              /USING (?:COVERING )?INDEX idx_comment_targets_owner \(owner_type=\? AND owner_id=\?\)/.test(d),
            ),
          ),
          `выборка по m2m-целям обязана идти idx_comment_targets_owner: ${details}`,
        );

        // План не зависит от объёма: ещё 15 тыс. чужих комментариев дают те же
        // индексы (стоимость зависит от числа комментариев владельца, не сети).
        seedNoiseComments(ndb, 15_000);
        ndb.exec('ANALYZE');
        const grownDetails = capturePreviewPlans(ndb, owner).flat().join(' | ');
        assert.equal(
          indexFingerprint(grownDetails),
          indexFingerprint(details),
          `план изменился от объёма: было «${details}», стало «${grownDetails}»`,
        );
      } finally {
        ndb.close();
      }
    });

    it('listComments puts the permanent comment first', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = seedThought(ndb);
        createComment(
          ndb,
          'thought',
          t,
          { kind: 'chronological', body_md: 'chrono', valid_from: '2024-01-01' },
          USER,
        );
        createComment(ndb, 'thought', t, { kind: 'permanent', body_md: 'perm' }, USER);
        const list = listComments(ndb, 'thought', t);
        assert.equal(list[0]!.kind, 'permanent');
        assert.equal(list[1]!.kind, 'chronological');
      } finally {
        ndb.close();
      }
    });

    it('getCommentsPreview trims bodies and caps chronological entries (N5)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = seedThought(ndb);
        const longBody = 'x'.repeat(2500);
        // The long entry is the NEWEST (valid_from 2024-01-22 > the 10..21 range),
        // so it must be the first of the returned previews.
        createComment(
          ndb,
          'thought',
          t,
          { kind: 'chronological', body_md: longBody, valid_from: '2024-01-22' },
          USER,
        );
        for (let i = 0; i < 12; i++) {
          createComment(
            ndb,
            'thought',
            t,
            { kind: 'chronological', body_md: `entry-${i}`, valid_from: `2024-01-${String(10 + i).padStart(2, '0')}` },
            USER,
          );
        }
        createComment(ndb, 'thought', t, { kind: 'permanent', body_md: 'perm' }, USER);

        const preview = getCommentsPreview(ndb, 'thought', t);
        // Permanent preview is present and untruncated.
        assert.equal(preview.permanent?.body_md, 'perm');
        assert.equal(preview.permanent?.truncated, false);
        // Chronology: 13 total, only the 10 newest returned (valid_from DESC).
        assert.equal(preview.chronological.total, 13);
        assert.equal(preview.chronological.returned, 10);
        assert.equal(preview.chronological.truncated, true);
        // The newest entry is the long one.
        const newest = preview.chronological.entries[0];
        assert.equal(newest?.chars_total, 2500);
        assert.equal(newest?.chars_returned, 2000);
        assert.equal(newest?.truncated, true);
        assert.equal(newest?.body_md.length, 2000);
        // The second-newest (2024-01-21) passes through whole.
        assert.equal(preview.chronological.entries[1]?.truncated, false);
        assert.equal(preview.chronological.entries[1]?.body_md, 'entry-11');
      } finally {
        ndb.close();
      }
    });

    it('getCommentsPreview is empty for an owner without comments', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const preview = getCommentsPreview(ndb, 'thought', seedThought(ndb));
        assert.equal(preview.permanent, null);
        assert.deepEqual(preview.chronological, {
          entries: [],
          total: 0,
          returned: 0,
          truncated: false,
        });
      } finally {
        ndb.close();
      }
    });

    it('rejects creation for an unknown owner (404)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        assert.throws(
          () =>
            createComment(ndb, 'thought', randomUUID(), { kind: 'permanent', body_md: 'x' }, USER),
          (e: unknown) => e instanceof EtnError && e.code === 'NOT_FOUND',
        );
      } finally {
        ndb.close();
      }
    });

    it('creates and lists link-owned comments', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const linkId = seedLink(ndb);
        // У ребра остаётся только постоянный комментарий (ADR 45f3d9a4):
        // хронология связи запрещена доменом (ошибка 4fecb0c6).
        const c = createComment(
          ndb,
          'link',
          linkId,
          { kind: 'permanent', body_md: 'note' },
          USER,
        );
        assert.equal(c.owner_type, 'link');
        // FTS sync: the link text index should now contain the body.
        const hit = ndb
          .prepare("SELECT 1 FROM fts_link_texts WHERE fts_link_texts MATCH 'note' LIMIT 1")
          .get();
        assert.ok(hit, 'comment body indexed into fts_link_texts');
      } finally {
        ndb.close();
      }
    });

    it('updates body_md, re-renders html and bumps version', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = seedThought(ndb);
        const c = createComment(ndb, 'thought', t, { kind: 'permanent', body_md: 'old' }, USER);
        const updated = updateComment(ndb, c.id, { body_md: '**new**' }, c.version, USER);
        assert.equal(updated.version, c.version + 1);
        assert.ok(updated.body_html.includes('<strong>new</strong>'));
      } finally {
        ndb.close();
      }
    });

    it('returns VERSION_CONFLICT when expectedVersion does not match', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = seedThought(ndb);
        const c = createComment(ndb, 'thought', t, { kind: 'permanent', body_md: 'x' }, USER);
        assert.throws(
          () => updateComment(ndb, c.id, { body_md: 'y' }, c.version + 9, USER),
          (e: unknown) => e instanceof EtnError && e.code === 'VERSION_CONFLICT',
        );
      } finally {
        ndb.close();
      }
    });

    it('deletes a comment', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = seedThought(ndb);
        const c = createComment(ndb, 'thought', t, { kind: 'permanent', body_md: 'x' }, USER);
        deleteComment(ndb, c.id, c.version, USER);
        assert.equal(listComments(ndb, 'thought', t).length, 0);
      } finally {
        ndb.close();
      }
    });

    it('comment activity bumps the owner updated_at, not its version (ошибка 228df7a4)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = seedThought(ndb);
        const read = (): { updated_at: string; updated_by: string; updated_at_ms: number; version: number } =>
          ndb
            .prepare('SELECT updated_at, updated_by, updated_at_ms, version FROM thoughts_v WHERE id = ?')
            .get(t) as { updated_at: string; updated_by: string; updated_at_ms: number; version: number };
        const before = read();
        assert.equal(before.updated_at, '2024-01-01T00:00:00Z');

        // Создание хроно-записи двигает активность владельца.
        const c = createComment(ndb, 'thought', t, { kind: 'chronological', body_md: 'x' }, USER);
        const afterCreate = read();
        assert.notEqual(afterCreate.updated_at, before.updated_at);
        assert.equal(afterCreate.updated_by, USER);
        // Версия владельца (optimistic concurrency) не меняется от комментария.
        assert.equal(afterCreate.version, before.version);

        // Правка и удаление тоже двигают активность (не откатывают её назад).
        updateComment(ndb, c.id, { body_md: 'y' }, undefined, USER);
        assert.ok(read().updated_at_ms >= afterCreate.updated_at_ms);
        deleteComment(ndb, c.id, undefined, USER);
        assert.ok(read().updated_at_ms >= afterCreate.updated_at_ms);
        assert.equal(read().version, before.version);
      } finally {
        ndb.close();
      }
    });

    // --- L20: multi-target chronological comments ---------------------------

    it('creates a chronological comment with several targets, visible from each (L20)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const a = seedThought(ndb, 'A');
        const b = seedThought(ndb, 'B');
        const c = createCommentWithTargets(
          ndb,
          [
            { owner_type: 'thought', owner_id: a },
            { owner_type: 'thought', owner_id: b },
          ],
          { kind: 'chronological', body_md: 'multi', valid_from: '2024-03-01' },
          USER,
        );
        assert.equal(c.owner_type, 'thought');
        assert.equal(c.owner_id, a, 'first target is the primary owner');
        assert.deepEqual(
          c.targets.map((t) => `${t.owner_type}:${t.owner_id}`).sort(),
          [`thought:${a}`, `thought:${b}`].sort(),
        );
        assert.equal(listComments(ndb, 'thought', a).length, 1);
        assert.equal(listComments(ndb, 'thought', b).length, 1, 'visible via secondary target');
      } finally {
        ndb.close();
      }
    });

    /**
     * Ошибка 4fecb0c6 / ADR 45f3d9a4 (решение заказчика 16.12.2026): у ребра
     * только постоянный комментарий; хронологическая запись принадлежит
     * только мыслям. Запрет — доменный, на общем входе создания, поэтому его
     * получают оба фасада (REST и MCP). Уже созданные записи не удаляются:
     * их читают, правят и отвязывают (легаси-фикстуры — прямой вставкой).
     */
    it('запрещает хронологию у связи: создание и привязка (ошибка 4fecb0c6)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = seedThought(ndb, 'Владелец-мысль');
        const linkId = seedLink(ndb);
        const isLinkChronoError = (e: unknown): boolean => {
          if (!(e instanceof EtnError) || e.code !== 'VALIDATION_ERROR') return false;
          const details = e.details as { reason?: unknown } | undefined;
          return (
            typeof details === 'object' &&
            details !== null &&
            details.reason === 'link_chronology_not_supported'
          );
        };

        // 1. Владелец-связь в адресном создании — отказ.
        assert.throws(
          () => createComment(ndb, 'link', linkId, { kind: 'chronological', body_md: 'x' }, USER),
          isLinkChronoError,
          'создание хроники у связи отклоняется доменной ошибкой',
        );
        // 2. Связь среди целей мультиадресной записи — тоже отказ: запись у
        //    связи появляется при ЛЮБОЙ цели-связи, не только первичной.
        assert.throws(
          () =>
            createCommentWithTargets(
              ndb,
              [
                { owner_type: 'thought', owner_id: t },
                { owner_type: 'link', owner_id: linkId },
              ],
              { kind: 'chronological', body_md: 'x' },
              USER,
            ),
          isLinkChronoError,
        );
        // 3. Привязка существующей хроники мысли к связи — тот же класс.
        const chrono = createComment(
          ndb,
          'thought',
          t,
          { kind: 'chronological', body_md: 'хроника мысли' },
          USER,
        );
        assert.throws(
          () => addCommentTarget(ndb, chrono.id, 'link', linkId, undefined, USER),
          isLinkChronoError,
          'привязка хроники к связи отклоняется',
        );

        // Ни одна отклонённая попытка не оставила строк.
        assert.equal(listComments(ndb, 'link', linkId).length, 0, 'у связи хроники нет');
        assert.equal(listComments(ndb, 'thought', t).length, 1, 'хроника мысли на месте');

        // Постоянный комментарий связи разрешён и читается (ADR 45f3d9a4).
        const permanent = createComment(
          ndb,
          'link',
          linkId,
          { kind: 'permanent', body_md: 'зачем эта связь' },
          USER,
        );
        assert.equal(listComments(ndb, 'link', linkId)[0]?.id, permanent.id);
      } finally {
        ndb.close();
      }
    });

    it('collapses duplicate targets and rejects a permanent comment with many targets (L20)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const a = seedThought(ndb, 'A');
        const c = createCommentWithTargets(
          ndb,
          [
            { owner_type: 'thought', owner_id: a },
            { owner_type: 'thought', owner_id: a },
          ],
          { kind: 'chronological', body_md: 'dup' },
          USER,
        );
        assert.equal(c.targets.length, 1);
        assert.throws(
          () =>
            createCommentWithTargets(
              ndb,
              [
                { owner_type: 'thought', owner_id: a },
                { owner_type: 'thought', owner_id: seedThought(ndb, 'B') },
              ],
              { kind: 'permanent', body_md: 'x' },
              USER,
            ),
          (e: unknown) => e instanceof EtnError && e.code === 'VALIDATION_ERROR',
        );
      } finally {
        ndb.close();
      }
    });

    it('rejects a comment body over the render limit with VALIDATION_ERROR (ошибка 2764d7bb)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = seedThought(ndb, 'OverLimit');
        const big = 'a'.repeat(DEFAULT_MAX_LENGTH + 1);
        let caught: unknown;
        try {
          createComment(ndb, 'thought', t, { kind: 'permanent', body_md: big }, USER);
        } catch (e) {
          caught = e;
        }
        assert.ok(caught instanceof EtnError, 'должна бросаться EtnError, а не голый Error');
        assert.equal(caught.code, 'VALIDATION_ERROR');
        assert.deepEqual(caught.details, { field: 'body_md', limit: DEFAULT_MAX_LENGTH });
        const count = ndb.prepare('SELECT COUNT(*) AS n FROM comments_v').get() as { n: number };
        assert.equal(count.n, 0, 'при отказе ничего не записано');
      } finally {
        ndb.close();
      }
    });

    it('accepts a comment body exactly at the render limit (boundary, ошибка 2764d7bb)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = seedThought(ndb, 'AtLimit');
        const body = 'a'.repeat(DEFAULT_MAX_LENGTH);
        const c = createComment(ndb, 'thought', t, { kind: 'permanent', body_md: body }, USER);
        assert.equal(c.body_md.length, DEFAULT_MAX_LENGTH);
      } finally {
        ndb.close();
      }
    });

    it('uses the caller-supplied field path in details.field (ошибка 2764d7bb)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = seedThought(ndb, 'NestedField');
        const big = 'a'.repeat(DEFAULT_MAX_LENGTH + 1);
        assert.throws(
          () =>
            createComment(
              ndb,
              'thought',
              t,
              { kind: 'permanent', body_md: big },
              USER,
              { bodyField: 'comment.body_md' },
            ),
          (e: unknown) =>
            e instanceof EtnError &&
            e.code === 'VALIDATION_ERROR' &&
            (e.details as { field?: string }).field === 'comment.body_md',
        );
      } finally {
        ndb.close();
      }
    });

    it('rejects an over-limit body on update and keeps the stored body (ошибка 2764d7bb)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = seedThought(ndb, 'UpdateOverLimit');
        const c = createComment(ndb, 'thought', t, { kind: 'permanent', body_md: 'ok' }, USER);
        const big = 'a'.repeat(DEFAULT_MAX_LENGTH + 1);
        assert.throws(
          () => updateComment(ndb, c.id, { body_md: big }, undefined, USER),
          (e: unknown) =>
            e instanceof EtnError &&
            e.code === 'VALIDATION_ERROR' &&
            (e.details as { field?: string }).field === 'body_md',
        );
        assert.equal(listComments(ndb, 'thought', t)[0]?.body_md, 'ok');
      } finally {
        ndb.close();
      }
    });

    it('addCommentTarget attaches one more owner and rejects duplicates (L20)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const a = seedThought(ndb, 'A');
        const b = seedThought(ndb, 'B');
        const c = createComment(ndb, 'thought', a, { kind: 'chronological', body_md: 'x' }, USER);
        const updated = addCommentTarget(ndb, c.id, 'thought', b, c.version, USER);
        assert.equal(updated.targets.length, 2);
        assert.equal(updated.version, c.version + 1);
        assert.throws(
          () => addCommentTarget(ndb, c.id, 'thought', b, updated.version, USER),
          (e: unknown) => e instanceof EtnError && e.code === 'DUPLICATE',
        );
      } finally {
        ndb.close();
      }
    });

    it('removeCommentTarget moves the primary owner when it is detached (L20)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const a = seedThought(ndb, 'A');
        const b = seedThought(ndb, 'B');
        const c = createCommentWithTargets(
          ndb,
          [
            { owner_type: 'thought', owner_id: a },
            { owner_type: 'thought', owner_id: b },
          ],
          { kind: 'chronological', body_md: 'x' },
          USER,
        );
        const updated = removeCommentTarget(ndb, c.id, 'thought', a, c.version, USER);
        assert.equal(updated.owner_type, 'thought');
        assert.equal(updated.owner_id, b, 'primary moves to the remaining target');
        assert.equal(updated.targets.length, 1);
        assert.equal(listComments(ndb, 'thought', a).length, 0);
        assert.equal(listComments(ndb, 'thought', b).length, 1);
      } finally {
        ndb.close();
      }
    });

    it('detaching the last target re-attaches the comment to HOME (L20)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        seedHome(ndb);
        const a = seedThought(ndb, 'A');
        const c = createComment(ndb, 'thought', a, { kind: 'chronological', body_md: 'x' }, USER);
        const updated = removeCommentTarget(ndb, c.id, 'thought', a, c.version, USER);
        assert.equal(updated.targets.length, 1);
        const home = ndb.prepare('SELECT id FROM thoughts WHERE is_root = 1 LIMIT 1').get() as {
          id: string;
        };
        assert.equal(updated.owner_id, home.id, 'comment re-attached to HOME');
        assert.equal(listComments(ndb, 'thought', home.id).length, 1);
      } finally {
        ndb.close();
      }
    });
  },
);

describe(
  'comment-service: захват владельца блокирует запись (ошибка 68be6829)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    const ALICE = '00000000-0000-4000-8000-00000000a11ce';
    const BOB = '00000000-0000-4000-8000-00000000b0b00';

    it('правка чужого комментария при захвате мысли-владельца — 409 LOCKED', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = seedThought(ndb, 'Источник');
        const c = createComment(ndb, 'thought', t, { kind: 'permanent', body_md: 'исходный' }, ALICE);
        acquireLock(ndb, { entityType: 'thought', entityId: t, userId: ALICE, clientId: 'alice-cli' });
        assert.throws(
          () => updateComment(ndb, c.id, { body_md: 'правка Боба' }, undefined, BOB),
          (e: unknown) => e instanceof EtnError && e.code === 'LOCKED',
        );
        assert.equal(getCommentsPreview(ndb, 'thought', t).permanent?.body_md, 'исходный');
      } finally {
        ndb.close();
      }
    });

    it('правка комментария держателем захвата проходит', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = seedThought(ndb, 'Источник');
        const c = createComment(ndb, 'thought', t, { kind: 'permanent', body_md: 'исходный' }, ALICE);
        acquireLock(ndb, { entityType: 'thought', entityId: t, userId: ALICE, clientId: 'alice-cli' });
        const updated = updateComment(ndb, c.id, { body_md: 'правка Алисы' }, undefined, ALICE);
        assert.equal(updated.body_md, 'правка Алисы');
      } finally {
        ndb.close();
      }
    });

    it('создание и удаление комментария при чужом захвате — 409 LOCKED', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = seedThought(ndb, 'Источник');
        const c = createComment(ndb, 'thought', t, { kind: 'chronological', body_md: 'x' }, ALICE);
        acquireLock(ndb, { entityType: 'thought', entityId: t, userId: ALICE, clientId: 'alice-cli' });
        assert.throws(
          () => createComment(ndb, 'thought', t, { kind: 'chronological', body_md: 'новая' }, BOB),
          (e: unknown) => e instanceof EtnError && e.code === 'LOCKED',
        );
        assert.throws(
          () => deleteComment(ndb, c.id, undefined, BOB),
          (e: unknown) => e instanceof EtnError && e.code === 'LOCKED',
        );
        assert.equal(listComments(ndb, 'thought', t).length, 1, 'комментарий не удалён');
      } finally {
        ndb.close();
      }
    });

    it('смена привязок комментария при чужом захвате владельца — 409 LOCKED', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = seedThought(ndb, 'Источник');
        const other = seedThought(ndb, 'Другая');
        const c = createComment(ndb, 'thought', t, { kind: 'chronological', body_md: 'x' }, ALICE);
        acquireLock(ndb, { entityType: 'thought', entityId: t, userId: ALICE, clientId: 'alice-cli' });
        assert.throws(
          () => addCommentTarget(ndb, c.id, 'thought', other, c.version, BOB),
          (e: unknown) => e instanceof EtnError && e.code === 'LOCKED',
        );
        assert.throws(
          () => removeCommentTarget(ndb, c.id, 'thought', t, c.version, BOB),
          (e: unknown) => e instanceof EtnError && e.code === 'LOCKED',
        );
        assert.equal(listComments(ndb, 'thought', t).length, 1, 'привязка не изменилась');
        assert.equal(listComments(ndb, 'thought', other).length, 0);
      } finally {
        ndb.close();
      }
    });
  },
);

const LAYER_A = '11111111-1111-4111-8111-111111111111';

/** Seed layer A (child of base) for layered target-replacement tests. */
function insertLayerA(ndb: NetworkDb): void {
  const now = new Date().toISOString();
  ndb
    .prepare(
      `INSERT INTO layers (id, parent_id, title, is_base, depth, created_by, created_at, last_activity_at)
       VALUES (?, ?, ?, 0, ?, 'u', ?, ?)`,
    )
    .run(LAYER_A, BASE_LAYER_ID, 'Слой A', 1, now, now);
}

/** Read a thought's activity columns through the layer chain. */
function readThoughtActivity(
  ndb: NetworkDb,
  id: string,
): { updated_at: string; updated_by: string; version: number } {
  return ndb
    .prepare('SELECT updated_at, updated_by, version FROM thoughts_v WHERE id = ?')
    .get(id) as { updated_at: string; updated_by: string; version: number };
}

describe(
  'comment-service: замена набора целей хронологической записи (8e34b02f)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    const USER = 'user-1';
    const ALICE = '00000000-0000-4000-8000-00000000a11ce';
    const BOB = '00000000-0000-4000-8000-00000000b0b00';

    /** Seed `count` thoughts with unique titles (for the limit test). */
    function seedThoughts(ndb: NetworkDb, count: number): string[] {
      const ids: string[] = [];
      for (let i = 0; i < count; i += 1) ids.push(seedThought(ndb, `T${i}`));
      return ids;
    }

    it('8e34b02f: targets заменяет набор владельцев целиком, первый — первичный, активность сдвинута', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const a = seedThought(ndb, 'A');
        const b = seedThought(ndb, 'B');
        const c = seedThought(ndb, 'C');
        const comment = createCommentWithTargets(
          ndb,
          [
            { owner_type: 'thought', owner_id: a },
            { owner_type: 'thought', owner_id: b },
          ],
          { kind: 'chronological', body_md: 'исходный', valid_from: '2024-03-01' },
          USER,
        );
        // Создание записи уже сдвинуло активность владельца A к текущему
        // моменту; возвращаем A к сиду, чтобы проверка сдвига заменой не
        // зависела от миллисекунды (плавающий тест: создание и замена могли
        // попасть в одну мс — `updated_at` совпадали).
        ndb
          .prepare(
            "UPDATE thoughts SET updated_at = '2024-01-01T00:00:00Z', updated_by = 'u', updated_at_ms = 0 WHERE id = ?",
          )
          .run(a);
        const beforeA = readThoughtActivity(ndb, a);
        assert.equal(beforeA.updated_at, '2024-01-01T00:00:00Z', 'A возвращён к сиду');
        const beforeC = readThoughtActivity(ndb, c);
        const updated = updateComment(ndb, comment.id, { targets: [b, c] }, comment.version, USER);
        assert.equal(updated.version, comment.version + 1);
        assert.equal(updated.owner_type, 'thought');
        assert.equal(updated.owner_id, b, 'первый элемент targets — первичный владелец');
        assert.deepEqual(updated.targets, [
          { owner_type: 'thought', owner_id: b },
          { owner_type: 'thought', owner_id: c },
        ]);
        assert.equal(updated.body_md, 'исходный', 'текст не тронут');
        assert.equal(listComments(ndb, 'thought', a).length, 0, 'потерявший владелец запись не видит');
        assert.equal(listComments(ndb, 'thought', b).length, 1);
        assert.equal(listComments(ndb, 'thought', c).length, 1, 'получивший владелец запись видит');
        const afterA = readThoughtActivity(ndb, a);
        assert.notEqual(afterA.updated_at, beforeA.updated_at, 'активность потерявшего владельца сдвинута');
        assert.equal(afterA.updated_by, USER);
        const afterC = readThoughtActivity(ndb, c);
        assert.notEqual(afterC.updated_at, beforeC.updated_at, 'активность получившего владельца сдвинута');
        assert.equal(afterC.updated_by, USER);
      } finally {
        ndb.close();
      }
    });

    it('8e34b02f: смена первичного владельца при том же наборе переносит первичность', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const a = seedThought(ndb, 'A');
        const b = seedThought(ndb, 'B');
        const comment = createCommentWithTargets(
          ndb,
          [
            { owner_type: 'thought', owner_id: a },
            { owner_type: 'thought', owner_id: b },
          ],
          { kind: 'chronological', body_md: 'x' },
          USER,
        );
        const updated = updateComment(ndb, comment.id, { targets: [b, a] }, comment.version, USER);
        assert.equal(updated.version, comment.version + 1);
        assert.equal(updated.owner_id, b, 'новый первый элемент стал первичным');
        assert.deepEqual(updated.targets, [
          { owner_type: 'thought', owner_id: b },
          { owner_type: 'thought', owner_id: a },
        ]);
        assert.equal(listComments(ndb, 'thought', a).length, 1);
        assert.equal(listComments(ndb, 'thought', b).length, 1);
      } finally {
        ndb.close();
      }
    });

    it('8e34b02f: пустой targets возвращает запись в HOME и двигает его активность', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const home = seedHome(ndb);
        const a = seedThought(ndb, 'A');
        const comment = createComment(
          ndb,
          'thought',
          a,
          { kind: 'chronological', body_md: 'x' },
          USER,
        );
        const beforeHome = readThoughtActivity(ndb, home);
        const updated = updateComment(ndb, comment.id, { targets: [] }, comment.version, USER);
        assert.equal(updated.version, comment.version + 1);
        assert.equal(updated.owner_id, home);
        assert.deepEqual(updated.targets, [{ owner_type: 'thought', owner_id: home }]);
        assert.equal(listComments(ndb, 'thought', a).length, 0);
        assert.equal(listComments(ndb, 'thought', home).length, 1);
        const afterHome = readThoughtActivity(ndb, home);
        assert.notEqual(afterHome.updated_at, beforeHome.updated_at);
        assert.equal(afterHome.updated_by, USER);
      } finally {
        ndb.close();
      }
    });

    it('8e34b02f: дубликаты targets схлопываются с сохранением первого вхождения', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const a = seedThought(ndb, 'A');
        const b = seedThought(ndb, 'B');
        const comment = createComment(
          ndb,
          'thought',
          a,
          { kind: 'chronological', body_md: 'x' },
          USER,
        );
        const updated = updateComment(ndb, comment.id, { targets: [b, a, b] }, comment.version, USER);
        assert.equal(updated.owner_id, b);
        assert.deepEqual(updated.targets, [
          { owner_type: 'thought', owner_id: b },
          { owner_type: 'thought', owner_id: a },
        ]);
        assert.equal(updated.version, comment.version + 1);
      } finally {
        ndb.close();
      }
    });

    it('8e34b02f: итоговый набор не больше 100 целей (дубли схлопываются до лимита)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const ids = seedThoughts(ndb, 101);
        const first = ids[0]!;
        const comment = createComment(
          ndb,
          'thought',
          first,
          { kind: 'chronological', body_md: 'x' },
          USER,
        );
        assert.throws(
          () => updateComment(ndb, comment.id, { targets: ids }, comment.version, USER),
          (e: unknown) =>
            e instanceof EtnError &&
            e.code === 'VALIDATION_ERROR' &&
            (e.details as { field?: string }).field === 'targets' &&
            (e.details as { max?: number }).max === 100,
        );
        const unchanged = getComment(ndb, comment.id);
        assert.equal(unchanged?.version, comment.version);
        assert.deepEqual(unchanged?.targets, [{ owner_type: 'thought', owner_id: first }]);

        const hundredWithDuplicate = [...ids.slice(0, 100), first];
        const updated = updateComment(
          ndb,
          comment.id,
          { targets: hundredWithDuplicate },
          comment.version,
          USER,
        );
        assert.equal(updated.targets.length, 100);
        assert.equal(updated.version, comment.version + 1);
      } finally {
        ndb.close();
      }
    });

    it('8e34b02f: отсутствующая мысль — NOT_FOUND, набор и версия не меняются', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const a = seedThought(ndb, 'A');
        const b = seedThought(ndb, 'B');
        const comment = createComment(
          ndb,
          'thought',
          a,
          { kind: 'chronological', body_md: 'x' },
          USER,
        );
        assert.throws(
          () =>
            updateComment(
              ndb,
              comment.id,
              { targets: [b, randomUUID()] },
              comment.version,
              USER,
            ),
          (e: unknown) => e instanceof EtnError && e.code === 'NOT_FOUND',
        );
        const after = getComment(ndb, comment.id);
        assert.equal(after?.version, comment.version);
        assert.deepEqual(after?.targets, [{ owner_type: 'thought', owner_id: a }]);
      } finally {
        ndb.close();
      }
    });

    it('51a1f579: полный набор + несуществующая цель — NOT_FOUND раньше лимита (единый порядок с REST-маршрутом целей)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const ids = seedThoughts(ndb, 100);
        const first = ids[0]!;
        const comment = createComment(
          ndb,
          'thought',
          first,
          { kind: 'chronological', body_md: 'x' },
          USER,
        );
        // 100 существующих + одна несуществующая = 101: существование целей
        // проверяется до лимита — NOT_FOUND, а не VALIDATION_ERROR (51a1f579).
        assert.throws(
          () =>
            updateComment(
              ndb,
              comment.id,
              { targets: [...ids, randomUUID()] },
              comment.version,
              USER,
            ),
          (e: unknown) => e instanceof EtnError && e.code === 'NOT_FOUND',
          'несуществующая цель при полном наборе — NOT_FOUND, а не лимит',
        );
        const after = getComment(ndb, comment.id);
        assert.equal(after?.version, comment.version);
        assert.deepEqual(after?.targets, [{ owner_type: 'thought', owner_id: first }]);
      } finally {
        ndb.close();
      }
    });

    it('1035abe7: createCommentWithTargets — существование целей проверяется до лимита (101 несуществующая → NOT_FOUND, 101 существующая → VALIDATION_ERROR)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const ids: string[] = [];
        for (let i = 0; i < 101; i += 1) ids.push(seedThought(ndb, `Цель ${i}`));
        const targetsOf = (ownerIds: readonly string[]) =>
          ownerIds.map((id) => ({ owner_type: 'thought' as const, owner_id: id }));
        const missing = randomUUID();

        // 101 существующая цель — превышение лимита: VALIDATION_ERROR field/max.
        assert.throws(
          () =>
            createCommentWithTargets(
              ndb,
              targetsOf(ids),
              { kind: 'chronological', body_md: 'x' },
              USER,
            ),
          (e: unknown) =>
            e instanceof EtnError &&
            e.code === 'VALIDATION_ERROR' &&
            (e.details as { field?: string }).field === 'targets' &&
            (e.details as { max?: number }).max === 100,
        );

        // 100 существующих + 1 несуществующая = 101: существование целей
        // проверяется до лимита — NOT_FOUND, а не VALIDATION_ERROR.
        assert.throws(
          () =>
            createCommentWithTargets(
              ndb,
              targetsOf([...ids.slice(0, 100), missing]),
              { kind: 'chronological', body_md: 'x' },
              USER,
            ),
          (e: unknown) => e instanceof EtnError && e.code === 'NOT_FOUND',
          '101 цель с несуществующей — NOT_FOUND',
        );

        // Несуществующая цель в начале списка из 101 цели — тоже NOT_FOUND.
        assert.throws(
          () =>
            createCommentWithTargets(
              ndb,
              targetsOf([missing, ...ids.slice(0, 100)]),
              { kind: 'chronological', body_md: 'x' },
              USER,
            ),
          (e: unknown) => e instanceof EtnError && e.code === 'NOT_FOUND',
        );

        // Ни одна отклонённая попытка не оставила строки комментария.
        const count = ndb.prepare('SELECT COUNT(*) AS n FROM comments_v').get() as { n: number };
        assert.equal(count.n, 0);
      } finally {
        ndb.close();
      }
    });

    it('8e34b02f: постоянный комментарий targets отвергает — VALIDATION_ERROR field targets', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const a = seedThought(ndb, 'A');
        const b = seedThought(ndb, 'B');
        const permanent = createComment(
          ndb,
          'thought',
          a,
          { kind: 'permanent', body_md: 'постоянный' },
          USER,
        );
        assert.throws(
          () => updateComment(ndb, permanent.id, { targets: [b] }, permanent.version, USER),
          (e: unknown) =>
            e instanceof EtnError &&
            e.code === 'VALIDATION_ERROR' &&
            (e.details as { field?: string }).field === 'targets',
        );
        const after = getComment(ndb, permanent.id);
        assert.equal(after?.version, permanent.version);
        assert.equal(after?.body_md, 'постоянный');
      } finally {
        ndb.close();
      }
    });

    it('8e34b02f: захват цели, новой цели, HOME и комментария — LOCKED раньше VERSION_CONFLICT', () => {
      // 1. Захвачена текущая цель.
      {
        const ndb = createInMemoryNetworkDb();
        try {
          const a = seedThought(ndb, 'A');
          const b = seedThought(ndb, 'B');
          const comment = createComment(
            ndb,
            'thought',
            a,
            { kind: 'chronological', body_md: 'x' },
            ALICE,
          );
          acquireLock(ndb, { entityType: 'thought', entityId: a, userId: ALICE, clientId: 'alice-cli' });
          assert.throws(
            () =>
              updateComment(
                ndb,
                comment.id,
                { targets: [b] },
                comment.version + 5,
                BOB,
              ),
            (e: unknown) => e instanceof EtnError && e.code === 'LOCKED',
            'текущая цель под чужим захватом — LOCKED до проверки версии',
          );
        } finally {
          ndb.close();
        }
      }
      // 2. Захвачена новая цель.
      {
        const ndb = createInMemoryNetworkDb();
        try {
          const a = seedThought(ndb, 'A');
          const b = seedThought(ndb, 'B');
          const comment = createComment(
            ndb,
            'thought',
            a,
            { kind: 'chronological', body_md: 'x' },
            BOB,
          );
          acquireLock(ndb, { entityType: 'thought', entityId: b, userId: ALICE, clientId: 'alice-cli' });
          assert.throws(
            () =>
              updateComment(
                ndb,
                comment.id,
                { targets: [b] },
                comment.version + 5,
                BOB,
              ),
            (e: unknown) => e instanceof EtnError && e.code === 'LOCKED',
            'новая цель под чужим захватом — LOCKED до проверки версии',
          );
        } finally {
          ndb.close();
        }
      }
      // 3. Захвачен HOME при возврате пустым набором.
      {
        const ndb = createInMemoryNetworkDb();
        try {
          const home = seedHome(ndb);
          const a = seedThought(ndb, 'A');
          const comment = createComment(
            ndb,
            'thought',
            a,
            { kind: 'chronological', body_md: 'x' },
            BOB,
          );
          acquireLock(ndb, { entityType: 'thought', entityId: home, userId: ALICE, clientId: 'alice-cli' });
          assert.throws(
            () =>
              updateComment(
                ndb,
                comment.id,
                { targets: [] },
                comment.version + 5,
                BOB,
              ),
            (e: unknown) => e instanceof EtnError && e.code === 'LOCKED',
            'HOME под чужим захватом — LOCKED до проверки версии',
          );
        } finally {
          ndb.close();
        }
      }
      // 4. Захвачен сам комментарий.
      {
        const ndb = createInMemoryNetworkDb();
        try {
          const a = seedThought(ndb, 'A');
          const b = seedThought(ndb, 'B');
          const comment = createComment(
            ndb,
            'thought',
            a,
            { kind: 'chronological', body_md: 'x' },
            BOB,
          );
          acquireLock(ndb, { entityType: 'comment', entityId: comment.id, userId: ALICE, clientId: 'alice-cli' });
          assert.throws(
            () =>
              updateComment(
                ndb,
                comment.id,
                { targets: [b] },
                comment.version + 5,
                BOB,
              ),
            (e: unknown) => e instanceof EtnError && e.code === 'LOCKED',
            'сам комментарий под чужим захватом — LOCKED до проверки версии',
          );
        } finally {
          ndb.close();
        }
      }
    });

    it('8e34b02f: VERSION_CONFLICT не меняет набор целей', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const a = seedThought(ndb, 'A');
        const b = seedThought(ndb, 'B');
        const comment = createComment(
          ndb,
          'thought',
          a,
          { kind: 'chronological', body_md: 'x' },
          USER,
        );
        const updated = updateComment(ndb, comment.id, { targets: [b] }, comment.version, USER);
        assert.deepEqual(updated.targets, [{ owner_type: 'thought', owner_id: b }]);
        assert.throws(
          () =>
            updateComment(
              ndb,
              comment.id,
              { targets: [a] },
              comment.version,
              USER,
            ),
          (e: unknown) => e instanceof EtnError && e.code === 'VERSION_CONFLICT',
        );
        const after = getComment(ndb, comment.id);
        assert.equal(after?.version, updated.version);
        assert.deepEqual(after?.targets, [{ owner_type: 'thought', owner_id: b }]);
        assert.equal(after?.owner_id, b);
      } finally {
        ndb.close();
      }
    });

    it('8e34b02f: прежние легаси-привязки записи к связям при замене снимаются', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const a = seedThought(ndb, 'A');
        const b = seedThought(ndb, 'B');
        const linkId = seedLink(ndb);
        const comment = createComment(
          ndb,
          'thought',
          a,
          { kind: 'chronological', body_md: 'x' },
          USER,
        );
        ndb
          .prepare(
            "INSERT INTO comment_targets (comment_id, owner_type, owner_id) VALUES (?, 'link', ?)",
          )
          .run(comment.id, linkId);
        assert.equal(getComment(ndb, comment.id)?.targets.length, 2);
        const updated = updateComment(ndb, comment.id, { targets: [b] }, comment.version, USER);
        assert.deepEqual(updated.targets, [{ owner_type: 'thought', owner_id: b }]);
        assert.equal(listComments(ndb, 'link', linkId).length, 0, 'привязка к связи снята');
        assert.equal(listComments(ndb, 'thought', a).length, 0, 'прежний владелец-мысль снят');
      } finally {
        ndb.close();
      }
    });

    it('8e34b02f: текст и targets в одном вызове — одна версия, ошибка цели откатывает всё', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const a = seedThought(ndb, 'A');
        const b = seedThought(ndb, 'B');
        const comment = createComment(
          ndb,
          'thought',
          a,
          { kind: 'chronological', body_md: 'старый', valid_from: '2024-01-01' },
          USER,
        );
        const updated = updateComment(
          ndb,
          comment.id,
          {
            title: 'Заголовок',
            body_md: 'новый',
            use_time: true,
            valid_from: '2024-05-01T10:00:00.000Z',
            valid_to: '2024-05-02T10:00:00.000Z',
            targets: [b],
          },
          comment.version,
          USER,
        );
        assert.equal(updated.version, comment.version + 1, 'версия растёт ровно на 1');
        assert.equal(updated.title, 'Заголовок');
        assert.equal(updated.body_md, 'новый');
        assert.equal(updated.use_time, true);
        assert.equal(updated.valid_from, '2024-05-01T10:00:00.000Z');
        assert.equal(updated.valid_to, '2024-05-02T10:00:00.000Z');
        assert.equal(updated.owner_id, b);
        assert.deepEqual(updated.targets, [{ owner_type: 'thought', owner_id: b }]);

        const before = getComment(ndb, comment.id);
        assert.throws(
          () =>
            updateComment(
              ndb,
              comment.id,
              { title: 'Не должен примениться', body_md: 'тоже нет', targets: [randomUUID()] },
              updated.version,
              USER,
            ),
          (e: unknown) => e instanceof EtnError && e.code === 'NOT_FOUND',
        );
        const after = getComment(ndb, comment.id);
        assert.equal(after?.version, before?.version);
        assert.equal(after?.title, before?.title);
        assert.equal(after?.body_md, before?.body_md);
        assert.deepEqual(after?.targets, before?.targets);
      } finally {
        ndb.close();
      }
    });

    it('8e34b02f: рабочий слой — надгробия старых привязок и тень комментария, основа нетронута', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertLayerA(ndb);
        const a = seedThought(ndb, 'A');
        const b = seedThought(ndb, 'B');
        const c = seedThought(ndb, 'C');
        const d = seedThought(ndb, 'D');
        const comment = createCommentWithTargets(
          ndb,
          [
            { owner_type: 'thought', owner_id: a },
            { owner_type: 'thought', owner_id: b },
          ],
          { kind: 'chronological', body_md: 'base-body' },
          USER,
        );
        const baseVersion = comment.version;
        ndb.useLayer(LAYER_A);
        const updated = updateComment(
          ndb,
          comment.id,
          { body_md: 'layer-body', targets: [c, d] },
          comment.version,
          USER,
        );
        assert.equal(updated.version, baseVersion + 1);
        assert.equal(updated.owner_id, c);
        assert.deepEqual(updated.targets, [
          { owner_type: 'thought', owner_id: c },
          { owner_type: 'thought', owner_id: d },
        ]);
        assert.equal(updated.body_md, 'layer-body');

        const commentRowA = ndb
          .prepare('SELECT deleted, base_version, owner_id, version FROM comments WHERE id = ? AND layer_id = ?')
          .get(comment.id, LAYER_A) as
          | { deleted: number; base_version: number; owner_id: string; version: number }
          | undefined;
        assert.ok(commentRowA !== undefined, 'тень комментария в слое создана');
        assert.equal(commentRowA.deleted, 0);
        assert.equal(commentRowA.base_version, baseVersion);
        assert.equal(commentRowA.owner_id, c);
        assert.equal(commentRowA.version, baseVersion + 1);

        const layerTargets = ndb
          .prepare(
            'SELECT owner_type, owner_id, deleted FROM comment_targets WHERE comment_id = ? AND layer_id = ?',
          )
          .all(comment.id, LAYER_A) as Array<{
          owner_type: string;
          owner_id: string;
          deleted: number;
        }>;
        assert.deepEqual(
          layerTargets
            .filter((row) => row.deleted === 0)
            .map((row) => row.owner_id)
            .sort(),
          [c, d].sort(),
          'живые привязки слоя — новый набор',
        );
        assert.deepEqual(
          layerTargets
            .filter((row) => row.deleted === 1)
            .map((row) => row.owner_id)
            .sort(),
          [a, b].sort(),
          'старые привязки — надгробия слоя',
        );

        ndb.useLayer(BASE_LAYER_ID);
        const baseComment = getComment(ndb, comment.id);
        assert.equal(baseComment?.version, baseVersion);
        assert.equal(baseComment?.body_md, 'base-body');
        assert.equal(baseComment?.owner_id, a);
        assert.deepEqual(baseComment?.targets, [
          { owner_type: 'thought', owner_id: a },
          { owner_type: 'thought', owner_id: b },
        ]);
        const baseLive = ndb
          .prepare(
            'SELECT COUNT(*) AS c FROM comment_targets WHERE comment_id = ? AND layer_id = ? AND deleted = 0',
          )
          .get(comment.id, BASE_LAYER_ID) as { c: number };
        assert.equal(baseLive.c, 2, 'привязки основы целы');
      } finally {
        ndb.close();
      }
    });

    it('8e34b02f: возврат снятой в слое цели оживляет надгробие привязки', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertLayerA(ndb);
        const a = seedThought(ndb, 'A');
        const b = seedThought(ndb, 'B');
        const comment = createComment(
          ndb,
          'thought',
          a,
          { kind: 'chronological', body_md: 'x' },
          USER,
        );
        ndb.useLayer(LAYER_A);
        const first = updateComment(ndb, comment.id, { targets: [b] }, comment.version, USER);
        assert.deepEqual(first.targets, [{ owner_type: 'thought', owner_id: b }]);
        const restored = updateComment(
          ndb,
          comment.id,
          { targets: [a, b] },
          first.version,
          USER,
        );
        assert.equal(restored.owner_id, a);
        assert.deepEqual(restored.targets, [
          { owner_type: 'thought', owner_id: a },
          { owner_type: 'thought', owner_id: b },
        ]);
        const rowA = ndb
          .prepare(
            'SELECT deleted FROM comment_targets WHERE comment_id = ? AND owner_type = ? AND owner_id = ? AND layer_id = ?',
          )
          .all(comment.id, 'thought', a, LAYER_A) as Array<{ deleted: number }>;
        assert.equal(rowA.length, 1, 'одна строка привязки к A в слое');
        assert.equal(rowA[0]?.deleted, 0, 'надгробие оживлено');

        ndb.useLayer(BASE_LAYER_ID);
        const baseComment = getComment(ndb, comment.id);
        assert.equal(baseComment?.version, comment.version);
        assert.deepEqual(baseComment?.targets, [{ owner_type: 'thought', owner_id: a }]);
      } finally {
        ndb.close();
      }
    });
  },
);

describe(
  'comment-service: лимит целей addCommentTarget (ошибка 54791704)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    const USER = 'user-1';

    function seedThoughts(ndb: NetworkDb, count: number): string[] {
      const ids: string[] = [];
      for (let i = 0; i < count; i += 1) ids.push(seedThought(ndb, `T${i}`));
      return ids;
    }

    it('54791704: 100-я цель добавляется; 101-я — VALIDATION_ERROR targets max 100, набор и версия не меняются', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const ids = seedThoughts(ndb, 101);
        const comment = createCommentWithTargets(
          ndb,
          ids.slice(0, 99).map((id) => ({ owner_type: 'thought' as const, owner_id: id })),
          { kind: 'chronological', body_md: 'x' },
          USER,
        );
        assert.equal(comment.targets.length, 99);
        const hundred = addCommentTarget(ndb, comment.id, 'thought', ids[99]!, comment.version, USER);
        assert.equal(hundred.targets.length, 100);
        assert.equal(hundred.version, comment.version + 1);
        const before = getComment(ndb, comment.id);
        assert.throws(
          () => addCommentTarget(ndb, comment.id, 'thought', ids[100]!, hundred.version, USER),
          (e: unknown) =>
            e instanceof EtnError &&
            e.code === 'VALIDATION_ERROR' &&
            (e.details as { field?: string }).field === 'targets' &&
            (e.details as { max?: number }).max === 100,
        );
        const after = getComment(ndb, comment.id);
        assert.equal(after?.version, before?.version, 'версия не выросла');
        assert.deepEqual(after?.targets, before?.targets, 'набор целей не изменился');
        assert.equal(after?.targets.length, 100);
        const rows = ndb
          .prepare('SELECT COUNT(*) AS c FROM comment_targets_v WHERE comment_id = ?')
          .get(comment.id) as { c: number };
        assert.equal(rows.c, 100, 'строк привязок по-прежнему 100');
      } finally {
        ndb.close();
      }
    });

    it('54791704: полный набор — лимит раньше захвата новой цели и сверки версии', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const ids = seedThoughts(ndb, 101);
        const comment = createCommentWithTargets(
          ndb,
          ids.slice(0, 100).map((id) => ({ owner_type: 'thought' as const, owner_id: id })),
          { kind: 'chronological', body_md: 'x' },
          USER,
        );
        assert.equal(comment.targets.length, 100);
        const before = getComment(ndb, comment.id);

        // Лимит раньше сверки версии (порядок «валидация формы → захват →
        // версия»): устаревшая версия при полном наборе — отказ лимита, а не
        // VERSION_CONFLICT (мутация «лимит после версии» обязана краснеть).
        assert.throws(
          () => addCommentTarget(ndb, comment.id, 'thought', ids[100]!, comment.version + 5, USER),
          (e: unknown) =>
            e instanceof EtnError &&
            e.code === 'VALIDATION_ERROR' &&
            (e.details as { field?: string }).field === 'targets' &&
            (e.details as { max?: number }).max === 100,
          'полный набор + устаревшая версия — отказ лимита, а не VERSION_CONFLICT',
        );

        // Лимит раньше захвата новой цели: захваченная новая цель при полном
        // наборе и верной версии — тоже VALIDATION_ERROR, а не LOCKED.
        acquireLock(ndb, {
          entityType: 'thought',
          entityId: ids[100]!,
          userId: '00000000-0000-4000-8000-00000000a11ce',
          clientId: 'lock-owner-cli',
        });
        assert.throws(
          () => addCommentTarget(ndb, comment.id, 'thought', ids[100]!, comment.version, USER),
          (e: unknown) =>
            e instanceof EtnError &&
            e.code === 'VALIDATION_ERROR' &&
            (e.details as { field?: string }).field === 'targets' &&
            (e.details as { max?: number }).max === 100,
          'полный набор + захваченная новая цель — отказ лимита раньше LOCKED',
        );

        const after = getComment(ndb, comment.id);
        assert.equal(after?.version, before?.version, 'версия не выросла');
        assert.deepEqual(after?.targets, before?.targets, 'набор целей не изменился');
      } finally {
        ndb.close();
      }
    });

    it('54791704/51a1f579: полный набор + несуществующая цель — NOT_FOUND раньше лимита', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const ids = seedThoughts(ndb, 100);
        const comment = createCommentWithTargets(
          ndb,
          ids.map((id) => ({ owner_type: 'thought' as const, owner_id: id })),
          { kind: 'chronological', body_md: 'x' },
          USER,
        );
        assert.equal(comment.targets.length, 100);
        // Существование цели — до лимита (тот же порядок, что у MCP targets):
        // несуществующий владелец при полном наборе даёт NOT_FOUND.
        assert.throws(
          () => addCommentTarget(ndb, comment.id, 'thought', randomUUID(), comment.version, USER),
          (e: unknown) => e instanceof EtnError && e.code === 'NOT_FOUND',
          'полный набор + несуществующая цель — NOT_FOUND, а не VALIDATION_ERROR',
        );
        const after = getComment(ndb, comment.id);
        assert.equal(after?.version, comment.version);
        assert.equal(after?.targets.length, 100);
      } finally {
        ndb.close();
      }
    });

    it('54791704: дубль существующей цели при полном наборе — DUPLICATE, а не лимит', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const ids = seedThoughts(ndb, 100);
        const comment = createCommentWithTargets(
          ndb,
          ids.map((id) => ({ owner_type: 'thought' as const, owner_id: id })),
          { kind: 'chronological', body_md: 'x' },
          USER,
        );
        assert.equal(comment.targets.length, 100);
        assert.throws(
          () => addCommentTarget(ndb, comment.id, 'thought', ids[0]!, comment.version, USER),
          (e: unknown) => e instanceof EtnError && e.code === 'DUPLICATE',
        );
        const after = getComment(ndb, comment.id);
        assert.equal(after?.version, comment.version);
        assert.equal(after?.targets.length, 100);
      } finally {
        ndb.close();
      }
    });

    it('54791704: рабочий слой — снятые в слое цели не считаются, лимит по живому набору слоя', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertLayerA(ndb);
        const ids = seedThoughts(ndb, 102);
        const comment = createCommentWithTargets(
          ndb,
          ids.slice(0, 100).map((id) => ({ owner_type: 'thought' as const, owner_id: id })),
          { kind: 'chronological', body_md: 'x' },
          USER,
        );
        ndb.useLayer(LAYER_A);
        const removed = removeCommentTarget(ndb, comment.id, 'thought', ids[1]!, comment.version, USER);
        assert.equal(removed.targets.length, 99);
        const added = addCommentTarget(ndb, comment.id, 'thought', ids[100]!, removed.version, USER);
        assert.equal(added.targets.length, 100);
        assert.equal(added.version, removed.version + 1);
        assert.throws(
          () => addCommentTarget(ndb, comment.id, 'thought', ids[101]!, added.version, USER),
          (e: unknown) =>
            e instanceof EtnError &&
            e.code === 'VALIDATION_ERROR' &&
            (e.details as { field?: string }).field === 'targets' &&
            (e.details as { max?: number }).max === 100,
        );
        const after = getComment(ndb, comment.id);
        assert.equal(after?.version, added.version);
        assert.equal(after?.targets.length, 100);
        ndb.useLayer(BASE_LAYER_ID);
        const base = getComment(ndb, comment.id);
        assert.equal(base?.version, comment.version, 'основа не затронута');
        assert.equal(base?.targets.length, 100, 'привязки основы целы');
      } finally {
        ndb.close();
      }
    });
  },
);
