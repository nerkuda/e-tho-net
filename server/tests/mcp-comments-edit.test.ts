/**
 * 0.7.2 — `etn.comments.edit` (задача d28abe04, спека 154df95d).
 *
 * Секционная правка комментария ops-ами одной транзакцией:
 * `append` / `prepend` / `replace_section` / `delete_section`.
 * Адресация — по тексту markdown-заголовка (виртуальная первая строка
 * для текстов без `#`). Ops применяются последовательно; ошибка любой
 * откатывает весь вызов.
 *
 * Тесты гоняются против реального MCP-фасада через in-memory transport:
 * видят ту же валидацию, что агент, и тот же контракт записи в БД
 * (включая журнал активности и audit_log).
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';

import {
  buildMcpContext,
  closeMcpContext,
  connectMcpClient,
  nativeAvailable,
  toolJson,
  toolText,
  upsertPermanentViaWrite,
} from './mcp-helpers.js';
import { renderMarkdown } from '@etn/markdown';
import { openNetworkDb } from '../src/db/network-db.js';
import { acquireLock } from '../src/domain/lock-service.js';

interface EditResult {
  id: string;
  version: number;
  sections: string[];
  chars_total: number;
  request_id?: string;
}

interface CommentBody {
  body_md: string;
  version: number;
}

/** Создать мысль и вернуть её id — нужно для адресации `thought_id`. */
function makeThought(
  ndb: ReturnType<typeof openNetworkDb>,
  title: string,
  adminId: string,
): string {
  const id = randomUUID();
  const now = new Date().toISOString();
  ndb
    .prepare(
      `INSERT INTO thoughts (id, layer_id, title, title_norm, type_id, icon, icon_kind,
                             icon_attachment_id, active, is_protected, is_root,
                             marked_for_deletion, version, created_at, updated_at,
                             created_by, updated_by, created_at_ms, updated_at_ms)
       VALUES (?, ?, ?, ?, NULL, NULL, 'emoji', NULL, 1, 0, 0,
               0, 1, ?, ?, ?, ?, ?, ?)`,
    )
    .run(id, ndb.layerId, title, title.toLowerCase(), now, now, adminId, adminId,
         Date.now(), Date.now());
  return id;
}

/** Прочитать текущее тело и версию комментария напрямую из БД (минуя preview). */
function readBody(
  ndb: ReturnType<typeof openNetworkDb>,
  commentId: string,
): CommentBody {
  const row = ndb
    .prepare('SELECT body_md, version FROM comments_v WHERE id = ?')
    .get(commentId) as { body_md: string; version: number } | undefined;
  assert.ok(row, `comment ${commentId} must exist`);
  return row;
}

/** Каноническая ошибка MCP: код и `Details`-объект (как в ops-links-comment). */
function errorOf(text: string): { code: string; details: Record<string, unknown> } {
  const match = /^ETN error \[([A-Z_]+)\]:/.exec(text);
  assert.notEqual(match, null, `не канонический текст ошибки: ${text}`);
  const marker = text.indexOf('Details: ');
  const details =
    marker === -1
      ? {}
      : (JSON.parse(text.slice(marker + 'Details: '.length)) as Record<string, unknown>);
  return { code: match![1]!, details };
}

describe('etn.comments.edit (0.7.2)', { skip: !nativeAvailable() }, () => {
  it('append к одной секции: добавляет в конец с одним разделителем', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-append', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, '## Раздел\nИзначальный текст');
        const result = toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              ops: [{ op: 'append', text: 'Добавка' }],
            },
          }),
        );
        assert.equal(result.version, 2);
        assert.deepEqual(result.sections, ['Раздел']);
        assert.equal(typeof result.chars_total, 'number');
        assert.ok(result.chars_total > 0);
        const body = readBody(ndb, upserted.id);
        assert.equal(body.body_md, '## Раздел\nИзначальный текст\n\nДобавка');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('повторный append не плодит тройные переводы строки', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-append-2', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, '## Раздел\nA');
        // Делаем три append подряд; между блоками не должно быть `\n\n\n`.
        for (let i = 0; i < 3; i++) {
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              ops: [{ op: 'append', text: `Добавка ${i}` }],
            },
          });
        }
        const body = readBody(ndb, upserted.id);
        assert.ok(
          !body.body_md.includes('\n\n\n'),
          `тройной перевод строки не должен появляться, body=${JSON.stringify(body.body_md)}`,
        );
        // Каждый append даёт ровно одну пустую строку-разделитель.
        assert.equal(body.body_md, '## Раздел\nA\n\nДобавка 0\n\nДобавка 1\n\nДобавка 2');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('prepend к началу: добавляет с одним разделителем', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-prepend', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, '## Раздел\nТело');
        const result = toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              ops: [{ op: 'prepend', text: 'Преамбула' }],
            },
          }),
        );
        assert.equal(result.version, 2);
        const body = readBody(ndb, upserted.id);
        assert.equal(body.body_md, 'Преамбула\n\n## Раздел\nТело');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('replace_section с тем же уровнем заголовка', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-replace', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, [
                '## Запрет',
                'Нельзя делать X.',
                '',
                '## Прочее',
                'Оставить как есть.',
              ].join('\n'));
        const result = toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              ops: [
                {
                  op: 'replace_section',
                  section: 'Запрет',
                  text: '## Запрет\nНельзя делать Y.',
                },
              ],
            },
          }),
        );
        assert.equal(result.version, 2);
        assert.deepEqual(result.sections, ['Запрет', 'Прочее']);
        const body = readBody(ndb, upserted.id);
        assert.equal(
          body.body_md,
          ['## Запрет', 'Нельзя делать Y.', '## Прочее', 'Оставить как есть.'].join('\n'),
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('replace_section с текстом без заголовка — заголовок добавляется автоматически', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-replace-nohead', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, '## Запрет\nСтарое содержимое');
        const result = toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              ops: [
                {
                  op: 'replace_section',
                  section: 'Запрет',
                  text: 'Новое содержимое без заголовка',
                },
              ],
            },
          }),
        );
        assert.equal(result.version, 2);
        const body = readBody(ndb, upserted.id);
        assert.equal(body.body_md, '## Запрет\nНовое содержимое без заголовка');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('delete_section удаляет одну секцию, остальные остаются', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-delete', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, [
                '## A',
                'один',
                '',
                '## B',
                'два',
                '',
                '## C',
                'три',
              ].join('\n'));
        const result = toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              ops: [{ op: 'delete_section', section: 'B' }],
            },
          }),
        );
        assert.deepEqual(result.sections, ['A', 'C']);
        const body = readBody(ndb, upserted.id);
        assert.equal(
          body.body_md,
          ['## A', 'один', '', '## C', 'три'].join('\n'),
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('delete_section единственной секции оставляет пустое тело, но запись сохраняется', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-delete-only', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, '## Только');
        const result = toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              ops: [{ op: 'delete_section', section: 'Только' }],
            },
          }),
        );
        assert.equal(result.version, 2);
        assert.deepEqual(result.sections, []);
        assert.equal(result.chars_total, 0);
        // Запись в БД жива.
        const still = readBody(ndb, upserted.id);
        assert.equal(still.body_md, '');
        assert.equal(still.version, 2);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('неизвестный заголовок → NOT_FOUND со списком доступных', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-not-found', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, ['## Альфа', 'A', '', '## Бета', 'B'].join('\n'));
        const err = await handle.client.callTool({
          name: 'etn.comments.edit',
          arguments: {
            network_id: ctx.networkId,
            comment_id: upserted.id,
            ops: [{ op: 'replace_section', section: 'Гамма', text: '?' }],
          },
        });
        assert.equal(err.isError, true);
        const text = toolText(err);
        assert.match(text, /NOT_FOUND/);
        assert.match(text, /sections/);
        assert.match(text, /Альфа/);
        assert.match(text, /Бета/);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('повторяющиеся заголовки одного уровня → VALIDATION_ERROR', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-dupes', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, ['## Дубль', 'A', '', '## Дубль', 'B'].join('\n'));
        const err = await handle.client.callTool({
          name: 'etn.comments.edit',
          arguments: {
            network_id: ctx.networkId,
            comment_id: upserted.id,
            ops: [{ op: 'append', text: 'хвост' }],
          },
        });
        assert.equal(err.isError, true);
        assert.match(toolText(err), /VALIDATION_ERROR/);
        assert.match(toolText(err), /Дубль/);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('текст без `#`: ops адресуются по виртуальной первой строке', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-virtual', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, 'Просто текст без заголовков.\nВторая строка.');
        const result = toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              ops: [{ op: 'append', text: 'Добавка' }],
            },
          }),
        );
        // Виртуальный заголовок — первая непустая строка целиком (ошибка 1d0504aa).
        assert.deepEqual(result.sections, ['Просто текст без заголовков.']);
        const body = readBody(ndb, upserted.id);
        // Сам текст не меняется (нет `#`), добавка идёт через разделитель.
        assert.equal(
          body.body_md,
          'Просто текст без заголовков.\nВторая строка.\n\nДобавка',
        );

        // Replace_section по виртуальному заголовку — заменяет «единственную»
        // секцию целиком; сам виртуальный заголовок не сохраняется, тело
        // становится равным переданному `text` (спека 154df95d: «Заголовок
        // НЕ сохраняется, текст замены целиком замещает секцию»).
        const replace = toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              ops: [
                {
                  op: 'replace_section',
                  section: 'Просто текст без заголовков.',
                  text: 'Совершенно новый текст\nСо второй строкой',
                },
              ],
            },
          }),
        );
        // Новая первая строка становится новым виртуальным заголовком.
        assert.deepEqual(replace.sections, ['Совершенно новый текст']);
        const after = readBody(ndb, upserted.id);
        assert.equal(
          after.body_md,
          'Совершенно новый текст\nСо второй строкой',
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('вводный абзац перед `##`-секциями адресуем как виртуальная секция (ошибка a39046d9)', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-preamble', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const upserted = await upsertPermanentViaWrite(
          handle.client,
          ctx.networkId,
          thoughtId,
          'Вводный абзац до первого заголовка.\n\n## Раздел\nТекст раздела',
        );
        // Вводный абзац виден в `sections[]` — по первой непустой строке.
        const append = toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              ops: [{ op: 'append', text: 'Хвост' }],
            },
          }),
        );
        assert.deepEqual(append.sections, ['Вводный абзац до первого заголовка.', 'Раздел']);

        // replace_section по вводному абзацу НЕ трогает реальные секции.
        const replaced = toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              ops: [
                {
                  op: 'replace_section',
                  section: 'Вводный абзац до первого заголовка.',
                  text: 'Новый вводный абзац.',
                },
              ],
            },
          }),
        );
        assert.deepEqual(replaced.sections, ['Новый вводный абзац.', 'Раздел']);
        assert.equal(
          readBody(ndb, upserted.id).body_md,
          'Новый вводный абзац.\n## Раздел\nТекст раздела\n\nХвост',
        );

        // delete_section по вводному абзацу оставляет заголовки нетронутыми.
        const deleted = toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              ops: [{ op: 'delete_section', section: 'Новый вводный абзац.' }],
            },
          }),
        );
        assert.deepEqual(deleted.sections, ['Раздел']);
        assert.equal(readBody(ndb, upserted.id).body_md, '## Раздел\nТекст раздела\n\nХвост');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('транзакционность: [append_ok, replace_section_fail] → откат всего вызова', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-rollback', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const initial = ['## X', 'раз', '', '## Y', 'два'].join('\n');
        const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, initial);
        // Первая op прошла бы (append), но вторая — NOT_FOUND.
        const err = await handle.client.callTool({
          name: 'etn.comments.edit',
          arguments: {
            network_id: ctx.networkId,
            comment_id: upserted.id,
            ops: [
              { op: 'append', text: 'хвост' },
              { op: 'replace_section', section: 'Несуществующая', text: '!' },
            ],
          },
        });
        assert.equal(err.isError, true);
        assert.match(toolText(err), /NOT_FOUND/);
        // Тело и версия не изменились.
        const after = readBody(ndb, upserted.id);
        assert.equal(after.body_md, initial);
        assert.equal(after.version, 1);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('правильный expected_version — успех; неправильный — VERSION_CONFLICT без правки', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-version', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, '## X\nраз');

        // Корректный expected_version=1 → успех.
        const ok = toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              expected_version: 1,
              ops: [{ op: 'append', text: 'хвост' }],
            },
          }),
        );
        assert.equal(ok.version, 2);

        // Теперь версия 2; передаём устаревший 1 → VERSION_CONFLICT, тело без изменений.
        const conflict = await handle.client.callTool({
          name: 'etn.comments.edit',
          arguments: {
            network_id: ctx.networkId,
            comment_id: upserted.id,
            expected_version: 1,
            ops: [{ op: 'append', text: 'ещё хвост' }],
          },
        });
        assert.equal(conflict.isError, true);
        assert.match(toolText(conflict), /VERSION_CONFLICT/);
        const after = readBody(ndb, upserted.id);
        assert.equal(after.version, 2);
        assert.ok(!after.body_md.endsWith('ещё хвост'), 'тело не изменилось');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('захват владельца проверяется раньше версии: LOCKED, паритет с etn.comments.update', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-lock-order', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const initial = '## Раздел\nисходное тело';
        const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, initial);

        // Владелец-мысль захвачен другим участником (ошибка 68be6829).
        acquireLock(ndb, {
          entityType: 'thought',
          entityId: thoughtId,
          userId: 'another-member',
          clientId: 'another-client',
        });

        // (а) Устаревшая версия + захват: канон `updateComment` — locks → version,
        // поэтому LOCKED, а не VERSION_CONFLICT.
        const stale = await handle.client.callTool({
          name: 'etn.comments.edit',
          arguments: {
            network_id: ctx.networkId,
            comment_id: upserted.id,
            expected_version: upserted.version + 5,
            ops: [{ op: 'append', text: 'под захватом' }],
          },
        });
        assert.equal(stale.isError, true);
        const staleError = errorOf(toolText(stale));
        assert.equal(staleError.code, 'LOCKED', 'захват проверяется раньше версии');
        assert.equal(
          (staleError.details.holder as { user_id: string }).user_id,
          'another-member',
        );

        // (б) Совпавшая версия + захват — тоже LOCKED.
        const fresh = await handle.client.callTool({
          name: 'etn.comments.edit',
          arguments: {
            network_id: ctx.networkId,
            comment_id: upserted.id,
            expected_version: upserted.version,
            ops: [{ op: 'append', text: 'под захватом' }],
          },
        });
        assert.equal(fresh.isError, true);
        assert.equal(errorOf(toolText(fresh)).code, 'LOCKED');

        // Тело и версия прежние — правка не применилась.
        const after = readBody(ndb, upserted.id);
        assert.equal(after.body_md, initial);
        assert.equal(after.version, upserted.version);

        // Паритет: `etn.comments.update` в тех же условиях (захват + устаревшая
        // версия) отвечает так же — LOCKED.
        const update = await handle.client.callTool({
          name: 'etn.comments.update',
          arguments: {
            network_id: ctx.networkId,
            comment_id: upserted.id,
            changes: { body_md: 'другое тело' },
            expected_version: upserted.version + 5,
          },
        });
        assert.equal(update.isError, true);
        assert.equal(errorOf(toolText(update)).code, 'LOCKED');

        // Без захвата устаревшая версия — прежний VERSION_CONFLICT (не сломан).
        const freeThought = makeThought(ndb, 'edit-lock-order-free', ctx.adminId);
        const free = await upsertPermanentViaWrite(handle.client, ctx.networkId, freeThought, '## Y\nраз');
        const conflict = await handle.client.callTool({
          name: 'etn.comments.edit',
          arguments: {
            network_id: ctx.networkId,
            comment_id: free.id,
            expected_version: free.version + 5,
            ops: [{ op: 'append', text: 'без захвата' }],
          },
        });
        assert.equal(conflict.isError, true);
        assert.equal(errorOf(toolText(conflict)).code, 'VERSION_CONFLICT');
        assert.equal(readBody(ndb, free.id).version, free.version);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('адресация по thought_id (постоянный комментарий мысли)', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-by-thought', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, '## X\nраз');
        const result = toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              thought_id: thoughtId,
              ops: [{ op: 'append', text: 'хвост' }],
            },
          }),
        );
        assert.equal(result.version, 2);
        // Достаём постоянный комментарий мысли и убеждаемся, что запись обновилась.
        const row = ndb
          .prepare(
            `SELECT body_md, version FROM comments_v
             WHERE owner_type = 'thought' AND owner_id = ? AND kind = 'permanent'`,
          )
          .get(thoughtId) as { body_md: string; version: number };
        assert.equal(row.version, 2);
        assert.equal(row.body_md, '## X\nраз\n\nхвост');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('без одновременно comment_id и thought_id → VALIDATION_ERROR', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const err = await handle.client.callTool({
          name: 'etn.comments.edit',
          arguments: {
            network_id: ctx.networkId,
            ops: [{ op: 'append', text: 'хвост' }],
          },
        });
        assert.equal(err.isError, true);
        assert.match(toolText(err), /Invalid arguments|comment_id or thought_id/);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('отсутствующий комментарий → NOT_FOUND', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const err = await handle.client.callTool({
          name: 'etn.comments.edit',
          arguments: {
            network_id: ctx.networkId,
            comment_id: '00000000-0000-4000-8000-0000000000aa',
            ops: [{ op: 'append', text: 'хвост' }],
          },
        });
        assert.equal(err.isError, true);
        assert.match(toolText(err), /NOT_FOUND/);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('после успешного edit — событие в журнале активности', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-activity', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, '## X\nраз');
        await handle.client.callTool({
          name: 'etn.comments.edit',
          arguments: {
            network_id: ctx.networkId,
            comment_id: upserted.id,
            ops: [{ op: 'append', text: 'хвост' }],
          },
        });
        // Через `etn.activity.list` напрямую проверяем, что запись с типом
        // «comment» и действием «updated» появилась (тот же фасад, что
        // видит REST-клиент).
        const activity = toolJson<{ data: Array<{ entity_type: string; action: string; entity_id: string }> }>(
          await handle.client.callTool({
            name: 'etn.activity.list',
            arguments: { network_id: ctx.networkId, entity_type: 'comment' },
          }),
        );
        const entry = activity.data.find(
          (row) => row.entity_id === upserted.id && row.action === 'updated',
        );
        assert.ok(entry, 'в журнале должна появиться запись updated по комментарию');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});

/**
 * Ошибка f15f389e: `replace_section` по секции документа с вводным текстом
 * до первого заголовка задваивал заголовок (исходный `##` + заголовок из
 * replacement другого уровня) и дублировал имя секции в `sections[]`.
 * Вводный блок при этом терялся (вторая часть уже закрыта ошибкой a39046d9 —
 * вводный абзац адресуется как виртуальная секция).
 *
 * Принятое поведение: `replace_section` заменяет ТОЛЬКО тело адресованной
 * секции. Заголовок в `text` — необязательная эхо-строка: если её текст
 * совпадает с адресованным заголовком (уровень игнорируется), строка
 * отбрасывается и сохраняется исходный заголовок. Заголовок того же или
 * более высокого уровня с ДРУГИМ текстом (попытка переименования или
 * подмены секции) — `VALIDATION_ERROR`: молча оставлять пустой старый
 * заголовок (грабля 0.8.3) нельзя. Заголовок более низкого уровня — это
 * подраздел внутри тела, он допустим.
 *
 * Тело — всё после строки заголовка дословно, включая пустые строки (ошибка
 * dff59afa): пустая строка после эхо-заголовка в `text` теперь сохраняется,
 * иначе ломалось побайтовое равенство артефакта генератора.
 */
describe('etn.comments.edit replace_section — заголовок и вводный блок (f15f389e)', { skip: !nativeAvailable() }, () => {
  /** Документ карточки: вводный абзац + две реальные секции. */
  const CARD_BODY = [
    'Вводный абзац до первого заголовка.',
    'Вторая строка вводного абзаца.',
    '',
    '## Заголовок A',
    'Старый контент A.',
    '',
    '## Заголовок B',
    'Контент B.',
  ].join('\n');

  it('кейс карточки: заголовок из replacement не задваивается, вводный блок цел', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-card-case', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, CARD_BODY);
        const result = toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              // Реальный вызов из карточки: заголовок того же текста, но `###`.
              ops: [
                {
                  op: 'replace_section',
                  section: 'Заголовок A',
                  text: '### Заголовок A\n\nНовый контент A.',
                },
              ],
            },
          }),
        );
        assert.equal(result.version, 2);
        // Имя секции не дублируется в ответе.
        assert.deepEqual(result.sections, [
          'Вводный абзац до первого заголовка.',
          'Заголовок A',
          'Заголовок B',
        ]);
        assert.equal(new Set(result.sections).size, result.sections.length);
        const body = readBody(ndb, upserted.id).body_md;
        // Пустая строка после эха заголовка сохраняется как часть тела
        // (ошибка dff59afa): текст в `text` пишется в тело дословно.
        assert.equal(
          body,
          [
            'Вводный абзац до первого заголовка.',
            'Вторая строка вводного абзаца.',
            '',
            '## Заголовок A',
            '',
            'Новый контент A.',
            '## Заголовок B',
            'Контент B.',
          ].join('\n'),
        );
        // Исходный заголовок ровно один, заголовка из replacement нет.
        assert.equal(body.match(/Заголовок A/g)?.length, 1, body);
        assert.ok(!body.includes('### Заголовок A'), body);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('replace_section не первой секции: вводный блок и соседи не тронуты', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-middle-section', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, CARD_BODY);
        const result = toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              ops: [
                {
                  op: 'replace_section',
                  section: 'Заголовок B',
                  text: '### Заголовок B\n\nНовый контент B.',
                },
              ],
            },
          }),
        );
        assert.deepEqual(result.sections, [
          'Вводный абзац до первого заголовка.',
          'Заголовок A',
          'Заголовок B',
        ]);
        assert.equal(
          readBody(ndb, upserted.id).body_md,
          [
            'Вводный абзац до первого заголовка.',
            'Вторая строка вводного абзаца.',
            '',
            '## Заголовок A',
            'Старый контент A.',
            '',
            '## Заголовок B',
            '',
            'Новый контент B.',
          ].join('\n'),
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('документ без вводного текста: заголовок первой секции не задваивается', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-no-preamble', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const upserted = await upsertPermanentViaWrite(
          handle.client,
          ctx.networkId,
          thoughtId,
          ['## Секция', 'Старое.', '', '## Хвост', 'Хвост.'].join('\n'),
        );
        const result = toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              ops: [
                { op: 'replace_section', section: 'Секция', text: '### Секция\n\nНовое.' },
              ],
            },
          }),
        );
        assert.deepEqual(result.sections, ['Секция', 'Хвост']);
        assert.equal(
          readBody(ndb, upserted.id).body_md,
          ['## Секция', '', 'Новое.', '## Хвост', 'Хвост.'].join('\n'),
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('документ только из вводного текста: замена виртуальной секции', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-only-preamble', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const upserted = await upsertPermanentViaWrite(
          handle.client,
          ctx.networkId,
          thoughtId,
          'Только вводный текст без заголовков.',
        );
        const result = toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              ops: [
                {
                  op: 'replace_section',
                  section: 'Только вводный текст без заголовков.',
                  text: 'Совершенно новый текст.',
                },
              ],
            },
          }),
        );
        assert.deepEqual(result.sections, ['Совершенно новый текст.']);
        assert.equal(readBody(ndb, upserted.id).body_md, 'Совершенно новый текст.');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('заголовок другого текста того же уровня → VALIDATION_ERROR, тело не меняется', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-rename-rejected', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const initial = ['## Старое имя', 'Старое тело.', '', '## Хвост', 'Хвост.'].join('\n');
        const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, initial);
        const err = await handle.client.callTool({
          name: 'etn.comments.edit',
          arguments: {
            network_id: ctx.networkId,
            comment_id: upserted.id,
            ops: [
              { op: 'replace_section', section: 'Старое имя', text: '## Новое имя\nНовое тело.' },
            ],
          },
        });
        assert.equal(err.isError, true);
        const text = toolText(err);
        assert.match(text, /VALIDATION_ERROR/);
        // Сообщение объясняет правило, а не просто «нельзя».
        assert.match(text, /heading/i);
        assert.match(text, /body/i);
        const after = readBody(ndb, upserted.id);
        assert.equal(after.body_md, initial);
        assert.equal(after.version, 1);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('заголовок более низкого уровня в начале text — допустимый подраздел', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-subsection', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, '## Секция\nСтарое.');
        const result = toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              ops: [
                { op: 'replace_section', section: 'Секция', text: '### Подраздел\nТекст подраздела.' },
              ],
            },
          }),
        );
        assert.deepEqual(result.sections, ['Секция', 'Подраздел']);
        assert.equal(
          readBody(ndb, upserted.id).body_md,
          ['## Секция', '### Подраздел', 'Текст подраздела.'].join('\n'),
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('эхо заголовка с 1–3 ведущими пробелами снимается (круг 1)', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-indented-echo', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const upserted = await upsertPermanentViaWrite(
          handle.client,
          ctx.networkId,
          thoughtId,
          ['## Заголовок A', 'Старое.', '', '## Заголовок B', 'Хвост.'].join('\n'),
        );
        // markdown-it считает заголовком строку с 1–3 ведущими пробелами —
        // эхо обязано сниматься так же, как без отступа.
        for (const spaces of [1, 2, 3]) {
          const result = toolJson<EditResult>(
            await handle.client.callTool({
              name: 'etn.comments.edit',
              arguments: {
                network_id: ctx.networkId,
                comment_id: upserted.id,
                ops: [
                  {
                    op: 'replace_section',
                    section: 'Заголовок A',
                    text: `${' '.repeat(spaces)}## Заголовок A\nНовое ${spaces}.`,
                  },
                ],
              },
            }),
          );
          assert.deepEqual(result.sections, ['Заголовок A', 'Заголовок B']);
          const body = readBody(ndb, upserted.id).body_md;
          assert.equal(
            body,
            ['## Заголовок A', `Новое ${spaces}.`, '## Заголовок B', 'Хвост.'].join('\n'),
          );
          assert.equal(body.match(/^## Заголовок A$/gm)?.length, 1, body);
        }
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('4+ ведущих пробела — блок кода, а не заголовок: тело остаётся как есть', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-indented-code', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, '## Заголовок A\nСтарое.');
        const result = toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              ops: [
                {
                  op: 'replace_section',
                  section: 'Заголовок A',
                  text: '    ## Заголовок A\nНовое.',
                },
              ],
            },
          }),
        );
        // Строка с четырьмя пробелами рендерится как код, а не как второй h2:
        // это тело секции, отступ не снимается.
        assert.deepEqual(result.sections, ['Заголовок A']);
        assert.equal(
          readBody(ndb, upserted.id).body_md,
          ['## Заголовок A', '    ## Заголовок A', 'Новое.'].join('\n'),
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('fenced-блок не даёт секций и не рвётся при правке (круг 1)', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-fence', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // Внутри fence — заголовки (в том числе повторяющий адресованный и с
        // отступами): секциями они не считаются, validateSections молчит.
        const initial = [
          '## Секция',
          'Текст.',
          '',
          '```',
          '## Секция',
          '  ## поддельный',
          '   # тоже',
          '```',
          '',
          '## Хвост',
          'Хвост.',
        ].join('\n');
        const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, initial);
        const result = toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              ops: [{ op: 'append', text: 'Добавка' }],
            },
          }),
        );
        assert.deepEqual(result.sections, ['Секция', 'Хвост']);
        // Fence целиком сохранён — ни заголовков, ни пустых строк не добавилось.
        assert.equal(readBody(ndb, upserted.id).body_md, `${initial}\n\nДобавка`);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});

/**
 * Ошибка f15f389e, круг 2: fence и заголовки внутри контейнеров (список,
 * цитата). Круг 1 распознавал заголовки строчной регуляркой и не учитывал
 * префиксы контейнеров: fence, открытый в элементе списка, не считался кодом,
 * `## поддельный` внутри него становился секцией, и правка рвала документ
 * (`delete_section` терял закрывающий fence, реальный `## Хвост` и хвост).
 *
 * Решение: заголовки даёт `extractHeadings` из `@etn/markdown` по block-токенам
 * markdown-it — тот же разбор, что у рендерера (ADR 01ec1467). Секции —
 * только заголовки верхнего уровня (`tokenLevel === 0`); закрывающие решётки
 * `## X ##` нормализуются в `X`, как в рендере.
 */
describe('etn.comments.edit — контейнеры и fence (f15f389e, круг 2)', { skip: !nativeAvailable() }, () => {
  /** Документ блокера: fence открыт в элементе списка. */
  const LIST_FENCE = ['- ```', '  ## поддельный', '  ```', '## Хвост', 'хвост'].join('\n');

  it('fence в `- ` и `1. `: секции только реальные, тело не рвётся', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const orderedFence = ['1. ```', '   ## поддельный', '   ```', '## Хвост', 'хвост'].join('\n');
        const cases = [
          ['edit-list-fence', LIST_FENCE, '- ```'],
          ['edit-ordered-fence', orderedFence, '1. ```'],
        ] as const;
        for (const [title, initial, firstSection] of cases) {
          const thoughtId = makeThought(ndb, title, ctx.adminId);
          const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, initial);
          const result = toolJson<EditResult>(
            await handle.client.callTool({
              name: 'etn.comments.edit',
              arguments: {
                network_id: ctx.networkId,
                comment_id: upserted.id,
                ops: [{ op: 'append', text: 'Добавка' }],
              },
            }),
          );
          assert.deepEqual(result.sections, [firstSection, 'Хвост'], title);
          assert.equal(readBody(ndb, upserted.id).body_md, `${initial}\n\nДобавка`, title);
        }
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('закрывающий fence с отступом 4 пробела внутри списка закрывает блок', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-list-close-indent', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const initial = ['- пример:', '  ```', '    ## поддельный', '    ```', '## Хвост', 'хвост'].join('\n');
        const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, initial);
        const result = toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              ops: [{ op: 'append', text: 'Добавка' }],
            },
          }),
        );
        assert.deepEqual(result.sections, ['- пример:', 'Хвост']);
        assert.equal(readBody(ndb, upserted.id).body_md, `${initial}\n\nДобавка`);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('delete_section не находит «поддельный» и не теряет «Хвост» (документ блокера)', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-list-fence-delete', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, LIST_FENCE);
        const err = await handle.client.callTool({
          name: 'etn.comments.edit',
          arguments: {
            network_id: ctx.networkId,
            comment_id: upserted.id,
            ops: [{ op: 'delete_section', section: 'поддельный' }],
          },
        });
        assert.equal(err.isError, true);
        const text = toolText(err);
        assert.match(text, /NOT_FOUND/);
        assert.match(text, /Хвост/);
        // Тело и версия не изменились: удалять было нечего.
        const after = readBody(ndb, upserted.id);
        assert.equal(after.body_md, LIST_FENCE);
        assert.equal(after.version, 1);
        // Реальная секция «Хвост» адресуема, документ цел.
        const replaced = toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              ops: [{ op: 'replace_section', section: 'Хвост', text: 'новый хвост' }],
            },
          }),
        );
        assert.deepEqual(replaced.sections, ['- ```', 'Хвост']);
        // Пересборка сохраняет разделители дословно (ошибка b57a2267):
        // в исходнике пустой строки перед заголовком не было, и она не
        // появляется; fence и реальный заголовок целы.
        assert.equal(
          readBody(ndb, upserted.id).body_md,
          ['- ```', '  ## поддельный', '  ```', '## Хвост', 'новый хвост'].join('\n'),
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('`~~~`-fence не даёт секций', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-tilde-fence', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const initial = ['~~~', '## поддельный', '~~~', '## Хвост', 'хвост'].join('\n');
        const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, initial);
        const result = toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              ops: [{ op: 'append', text: 'Добавка' }],
            },
          }),
        );
        assert.deepEqual(result.sections, ['~~~', 'Хвост']);
        assert.equal(readBody(ndb, upserted.id).body_md, `${initial}\n\nДобавка`);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('закрывающие решётки `## X ##` нормализуются в `X` (как у рендерера)', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-closing-hashes', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const initial = ['## Заголовок A ##', 'Старое.', '', '## B', 'Хвост.'].join('\n');
        const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, initial);
        const appended = toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              ops: [{ op: 'append', text: 'Добавка' }],
            },
          }),
        );
        // Имя секции — без закрывающей последовательности, как в `<h2>`.
        assert.deepEqual(appended.sections, ['Заголовок A', 'B']);
        // append текст не пересобирает: исходная строка заголовка как есть.
        assert.equal(readBody(ndb, upserted.id).body_md, `${initial}\n\nДобавка`);
        // Адресация по нормализованному имени работает; пересборка тела
        // выдаёт заголовок в ATX-форме без закрывающих решёток.
        const replaced = toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              ops: [{ op: 'replace_section', section: 'Заголовок A', text: 'Новое.' }],
            },
          }),
        );
        assert.deepEqual(replaced.sections, ['Заголовок A', 'B']);
        assert.equal(
          readBody(ndb, upserted.id).body_md,
          ['## Заголовок A', 'Новое.', '## B', 'Хвост.', '', 'Добавка'].join('\n'),
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('вложенный список и цитата с fence: «поддельный» не секция', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const cases = [
          ['edit-quote-fence', ['> ```', '> ## поддельный', '> ```', '## Хвост', 'хвост'].join('\n'), '> ```'],
          [
            'edit-nested-list-fence',
            ['- пункт', '  - ```', '    ## поддельный', '    ```', '## Хвост', 'хвост'].join('\n'),
            '- пункт',
          ],
        ] as const;
        for (const [title, initial, firstSection] of cases) {
          const thoughtId = makeThought(ndb, title, ctx.adminId);
          const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, initial);
          const result = toolJson<EditResult>(
            await handle.client.callTool({
              name: 'etn.comments.edit',
              arguments: {
                network_id: ctx.networkId,
                comment_id: upserted.id,
                ops: [{ op: 'append', text: 'Добавка' }],
              },
            }),
          );
          assert.deepEqual(result.sections, [firstSection, 'Хвост'], title);
          assert.equal(readBody(ndb, upserted.id).body_md, `${initial}\n\nДобавка`, title);
        }
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});

/**
 * Ошибка f15f389e, круг 3: форма заголовка при пересборке тела.
 *
 * `joinSections` печатал любой заголовок как ATX `#`×level + пробел + текст.
 * Для многострочного setext-заголовка (`Внимание\nЭто важно` + `---`) это
 * давало `## Внимание` и отдельный абзац «Это важно»: строки заголовка
 * терялись, и правка СОСЕДНЕЙ секции меняла чужую (регресс круга 2). Форму
 * теперь задаёт `formatHeading` из `@etn/markdown`: ATX печатается в
 * ATX-форме (закрывающие решётки снимаются), однострочный setext
 * нормализуется в ATX, многострочный остаётся setext-блоком — в ATX он
 * невыразим.
 */
describe('etn.comments.edit — форма заголовков при пересборке (f15f389e, круг 3)', { skip: !nativeAvailable() }, () => {
  /** Документ блокера круга 3: многострочный setext + соседняя секция. */
  const SETEXT_DOC = ['Внимание', 'Это важно', '---', 'тело', '', '## Другая', 'её тело'].join('\n');

  it('многострочный setext переживает replace_section и delete_section соседней секции', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-setext-multiline', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, SETEXT_DOC);
        const replaced = toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              ops: [{ op: 'replace_section', section: 'Другая', text: 'новое тело' }],
            },
          }),
        );
        assert.deepEqual(replaced.sections, ['Внимание\nЭто важно', 'Другая']);
        const afterReplace = readBody(ndb, upserted.id).body_md;
        // Блок заголовка воспроизведён дословно (подчёркивание — минимум три
        // дефиса), текст «Это важно» не стал отдельным абзацем.
        assert.match(afterReplace, /^Внимание\nЭто важно\n-{3,}\nтело\n\n## Другая\nновое тело$/);
        const html = renderMarkdown(afterReplace);
        const headingHtml = html.slice(html.indexOf('<h2>'), html.indexOf('</h2>') + '</h2>'.length);
        assert.ok(headingHtml.includes('Внимание'), headingHtml);
        assert.ok(headingHtml.includes('Это важно'), headingHtml);
        assert.ok(!html.includes('<p>Это важно</p>'), html);

        const deleted = toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              ops: [{ op: 'delete_section', section: 'Другая' }],
            },
          }),
        );
        assert.deepEqual(deleted.sections, ['Внимание\nЭто важно']);
        assert.match(readBody(ndb, upserted.id).body_md, /^Внимание\nЭто важно\n-{3,}\nтело\n?$/);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('одиночный setext при пересборке нормализуется в ATX', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-setext-single', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const initial = ['Внимание', '---', 'тело', '', '## Другая', 'её тело'].join('\n');
        const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, initial);
        const replaced = toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              ops: [{ op: 'replace_section', section: 'Другая', text: 'новое тело' }],
            },
          }),
        );
        assert.deepEqual(replaced.sections, ['Внимание', 'Другая']);
        assert.equal(
          readBody(ndb, upserted.id).body_md,
          ['## Внимание', 'тело', '', '## Другая', 'новое тело'].join('\n'),
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('append/prepend не пересобирают тело: setext-заголовки остаются дословно', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const thoughtId = makeThought(ndb, 'edit-setext-append', ctx.adminId);
        const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, SETEXT_DOC);
        const appended = toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              ops: [{ op: 'append', text: 'Добавка' }],
            },
          }),
        );
        assert.deepEqual(appended.sections, ['Внимание\nЭто важно', 'Другая']);
        assert.equal(readBody(ndb, upserted.id).body_md, `${SETEXT_DOC}\n\nДобавка`);
        const prepended = toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              ops: [{ op: 'prepend', text: 'Вставка' }],
            },
          }),
        );
        // «Вставка» перед первым заголовком — виртуальная секция-преамбула.
        assert.deepEqual(prepended.sections, ['Вставка', 'Внимание\nЭто важно', 'Другая']);
        assert.equal(readBody(ndb, upserted.id).body_md, `Вставка\n\n${SETEXT_DOC}\n\nДобавка`);

        // Одиночный setext — то же: append не нормализует форму заголовка.
        const singleId = makeThought(ndb, 'edit-setext-single-append', ctx.adminId);
        const single = ['Внимание', '---', 'тело'].join('\n');
        const singleUpserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, singleId, single);
        toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: singleUpserted.id,
              ops: [{ op: 'append', text: 'Добавка' }],
            },
          }),
        );
        assert.equal(readBody(ndb, singleUpserted.id).body_md, `${single}\n\nДобавка`);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('реальный заголовок в списке/цитате не секция: sections[] без него, delete → NOT_FOUND', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const cases = [
          [
            'edit-list-real-heading',
            ['- ## X', '  продолжение', '', '## Хвост', 'тело'].join('\n'),
            '- ## X',
          ],
          [
            'edit-quote-real-heading',
            ['> ## X', '> текст', '', '## Хвост', 'тело'].join('\n'),
            '> ## X',
          ],
        ] as const;
        for (const [title, initial, firstSection] of cases) {
          const thoughtId = makeThought(ndb, title, ctx.adminId);
          const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, initial);
          const appended = toolJson<EditResult>(
            await handle.client.callTool({
              name: 'etn.comments.edit',
              arguments: {
                network_id: ctx.networkId,
                comment_id: upserted.id,
                ops: [{ op: 'append', text: 'Добавка' }],
              },
            }),
          );
          // Фильтр tokenLevel === 0: «X» принадлежит списку/цитате и секцией
          // не считается. Без фильтра здесь был бы ['X', 'Хвост'].
          assert.deepEqual(appended.sections, [firstSection, 'Хвост'], title);
          assert.equal(readBody(ndb, upserted.id).body_md, `${initial}\n\nДобавка`, title);
          const before = readBody(ndb, upserted.id);
          const err = await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              ops: [{ op: 'delete_section', section: 'X' }],
            },
          });
          assert.equal(err.isError, true, title);
          assert.match(toolText(err), /NOT_FOUND/, title);
          const after = readBody(ndb, upserted.id);
          assert.equal(after.body_md, before.body_md, title);
          assert.equal(after.version, before.version, title);
        }
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('эхо-заголовок после вводного текста: вводный текст сохраняется, дубля нет', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-echo-after-preamble', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const upserted = await upsertPermanentViaWrite(
          handle.client,
          ctx.networkId,
          thoughtId,
          '## Заголовок A\nстарое',
        );
        const result = toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              ops: [
                {
                  op: 'replace_section',
                  section: 'Заголовок A',
                  text: 'вводный текст\n\n## Заголовок A\n\nновое',
                },
              ],
            },
          }),
        );
        assert.deepEqual(result.sections, ['Заголовок A']);
        const body = readBody(ndb, upserted.id).body_md;
        assert.equal(body, '## Заголовок A\nвводный текст\n\nновое');
        assert.equal(body.match(/^## Заголовок A$/gm)?.length, 1);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});

/**
 * Ошибка dff59afa: `replace_section` терял пустую строку между заголовком
 * раздела и телом — заголовок склеивался с телом одним `\n`, а ведущий
 * перевод строки в `text` отбрасывался. Страдал побайтно сверяемый артефакт
 * генератора (страница «Горячие клавиши»): вывод `gen-hotkeys-doc.mjs` даёт
 * `## Заголовок` + пустая строка + таблица.
 *
 * Принятая семантика (вариант «б»): тело секции — всё после строки заголовка
 * ДОСЛОВНО, включая пустые строки, а `text` пишется в тело дословно. Поэтому
 * «разбор → замена раздела тем же текстом → сборка» возвращает тело побайтно
 * и для раздела с пустой строкой после заголовка, и без неё; результат не
 * зависит от прежнего форматирования. Вариант «а» (всегда печатать пустую
 * строку) сломал бы байтовое равенство для разделов без неё.
 */
describe('etn.comments.edit replace_section — пустая строка после заголовка (dff59afa)', { skip: !nativeAvailable() }, () => {
  /** Документ артефакта: раздел с таблицей через пустую строку и без неё. */
  const ARTIFACT_DOC = [
    'Вводный абзац страницы.',
    '',
    '## Редактор мысли `editor`',
    '',
    '| Сочетание | Действие |',
    '| --- | --- |',
    '| `F2` | Править |',
    '',
    '## Снимок покрытия',
    '- Действий в реестре: **321**',
  ].join('\n');

  it('round-trip с эхо-заголовком: пустая строка после заголовка остаётся', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-blank-line-echo', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, ARTIFACT_DOC);
        const sectionText = [
          '## Редактор мысли `editor`',
          '',
          '| Сочетание | Действие |',
          '| --- | --- |',
          '| `F2` | Править |',
          '',
        ].join('\n');
        const result = toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              ops: [{ op: 'replace_section', section: 'Редактор мысли `editor`', text: sectionText }],
            },
          }),
        );
        assert.deepEqual(result.sections, ['Вводный абзац страницы.', 'Редактор мысли `editor`', 'Снимок покрытия']);
        // Тот же текст в тот же раздел — тело байт в байт (артефакт генератора).
        assert.equal(readBody(ndb, upserted.id).body_md, ARTIFACT_DOC);
        assert.equal(result.chars_total, ARTIFACT_DOC.length);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('ведущий перевод строки в text без заголовка сохраняется', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-blank-line-body-only', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const upserted = await upsertPermanentViaWrite(
          handle.client,
          ctx.networkId,
          thoughtId,
          ['## Раздел', '', 'Старое тело.', '', '## Хвост', 'Хвост.'].join('\n'),
        );
        toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              ops: [{ op: 'replace_section', section: 'Раздел', text: '\nНовое тело.' }],
            },
          }),
        );
        assert.equal(
          readBody(ndb, upserted.id).body_md,
          ['## Раздел', '', 'Новое тело.', '## Хвост', 'Хвост.'].join('\n'),
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('раздел без пустой строки после заголовка её не получает', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-no-blank-line-kept', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const upserted = await upsertPermanentViaWrite(
          handle.client,
          ctx.networkId,
          thoughtId,
          ['## Раздел', 'Старое тело.', '', '## Хвост', 'Хвост.'].join('\n'),
        );
        toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              ops: [{ op: 'replace_section', section: 'Раздел', text: '## Раздел\nНовое тело.' }],
            },
          }),
        );
        assert.equal(
          readBody(ndb, upserted.id).body_md,
          ['## Раздел', 'Новое тело.', '## Хвост', 'Хвост.'].join('\n'),
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});


describe('etn.comments.edit — эхо-форма последней секции (b57a2267)', { skip: !nativeAvailable() }, () => {
  /** Документ артефакта с финальным переводом строки. */
  const DOC = [
    '# Страница',
    '',
    'Вводный абзац.',
    '',
    '## Снимок покрытия',
    '- Действий: **321**',
    '- Строк: **315**',
    '',
  ].join('\n');

  it('эхо-форма последней секции сохраняет финальный перевод строки', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-echo-last-eol', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, DOC);
        const echo = [
          '## Снимок покрытия',
          '- Действий: **321**',
          '- Строк: **315**',
          '',
        ].join('\n');
        toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              ops: [{ op: 'replace_section', section: 'Снимок покрытия', text: echo }],
            },
          }),
        );
        assert.equal(readBody(ndb, upserted.id).body_md, DOC);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});

describe('etn.comments.edit — пересборка не изобретает разделители (b57a2267)', { skip: !nativeAvailable() }, () => {
  it('соседние разделы без пустой строки: замена первой тем же телом — байт в байт', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-adjacent-sections', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const doc = ['## Раздел', 'Тело.', '## Хвост', 'Хвост.'].join('\n');
        const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, doc);
        toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              ops: [{ op: 'replace_section', section: 'Раздел', text: 'Тело.' }],
            },
          }),
        );
        assert.equal(readBody(ndb, upserted.id).body_md, doc);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('пустая секция: замена соседней не добавляет ей пустую строку', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-empty-section-neighbor', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const doc = ['## A', '## B', 'тело B'].join('\n');
        const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, doc);
        toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              ops: [{ op: 'replace_section', section: 'B', text: 'новое тело' }],
            },
          }),
        );
        assert.equal(readBody(ndb, upserted.id).body_md, ['## A', '## B', 'новое тело'].join('\n'));
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('delete_section средней: оставшиеся разделы без изобретённой пустой строки', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-delete-adjacent', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const doc = ['## A', 'Тело A', '## B', 'Тело B', '## C', 'Тело C'].join('\n');
        const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, doc);
        toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              ops: [{ op: 'delete_section', section: 'B' }],
            },
          }),
        );
        assert.equal(
          readBody(ndb, upserted.id).body_md,
          ['## A', 'Тело A', '## C', 'Тело C'].join('\n'),
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('вводный абзац вплотную к заголовку: замена его же текстом — байт в байт', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-preamble-adjacent', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const doc = ['Вводный абзац.', '## A', 'тело'].join('\n');
        const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, doc);
        toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              ops: [{ op: 'replace_section', section: 'Вводный абзац.', text: 'Вводный абзац.' }],
            },
          }),
        );
        assert.equal(readBody(ndb, upserted.id).body_md, doc);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});

describe('etn.comments.edit — концы строк документа (b57a2267)', { skip: !nativeAvailable() }, () => {
  /** Выполнить одну op над телом, созданным через постоянный комментарий. */
  async function editDoc(title: string, doc: string, op: Record<string, unknown>): Promise<string> {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, title, ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, doc);
        toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: { network_id: ctx.networkId, comment_id: upserted.id, ops: [op] },
          }),
        );
        return readBody(ndb, upserted.id).body_md;
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  }

  it('CRLF: замена раздела его же телом — байт в байт, концы строк CRLF', async () => {
    const doc = '## Раздел\r\n\r\nТело.\r\n\r\n## Хвост\r\nx';
    assert.equal(
      await editDoc('edit-crlf-body', doc, {
        op: 'replace_section',
        section: 'Раздел',
        text: '\r\nТело.\r\n\r',
      }),
      doc,
    );
  });

  it('CRLF: эхо-форма сохраняет CRLF и финальный перевод строки', async () => {
    const doc = '## Раздел\r\n\r\nТело.\r\n\r\n## Хвост\r\nx';
    assert.equal(
      await editDoc('edit-crlf-echo', doc, {
        op: 'replace_section',
        section: 'Раздел',
        text: '## Раздел\r\n\r\nТело.\r\n\r',
      }),
      doc,
    );
  });

  it('CRLF: delete_section оставляет CRLF и не смешивает концы строк', async () => {
    const doc = '## A\r\n\r\nтело A\r\n\r\n## B\r\nтело B\r\n\r\n## C\r\nтело C';
    assert.equal(
      await editDoc('edit-crlf-delete', doc, { op: 'delete_section', section: 'B' }),
      '## A\r\n\r\nтело A\r\n\r\n## C\r\nтело C',
    );
  });

  it('CRLF: append добавляет разделитель в стиле документа', async () => {
    assert.equal(
      await editDoc('edit-crlf-append', '## A\r\n\r\nтело A', { op: 'append', text: 'хвост' }),
      '## A\r\n\r\nтело A\r\n\r\nхвост',
    );
  });

  it('голый CR: раздел не теряется, стиль CR сохраняется', async () => {
    const doc = '## A\r\rтело A\r\r## B\rтело B';
    assert.equal(
      await editDoc('edit-cr-body', doc, { op: 'replace_section', section: 'B', text: 'тело B' }),
      doc,
    );
  });

  it('LF-документ: text с CRLF перекодируется в LF, концы строк не смешиваются', async () => {
    const doc = '## A\ntext\n\n## B\nb\n';
    assert.equal(
      await editDoc('edit-lf-text-crlf', doc, {
        op: 'replace_section',
        section: 'A',
        text: '\r\ntext\r\n',
      }),
      '## A\n\ntext\n\n## B\nb\n',
    );
  });

  it('LF-документ: append с CRLF в text перекодируется в LF', async () => {
    assert.equal(
      await editDoc('edit-lf-append-crlf', '## A\nbody\n', { op: 'append', text: 'tail\r\n' }),
      '## A\nbody\n\ntail\n',
    );
  });

  it('LF-документ: эхо с голым CR не даёт ложного VALIDATION_ERROR', async () => {
    const doc = '## A\nbody A\n\n## B\nbody B\n';
    assert.equal(
      await editDoc('edit-lf-echo-cr', doc, {
        op: 'replace_section',
        section: 'B',
        text: 'x\r## B\nbody B\n',
      }),
      '## A\nbody A\n\n## B\nx\nbody B\n',
    );
  });

  it('CR-документ: text с CRLF перекодируется в CR', async () => {
    const doc = '## A\rbody\r';
    assert.equal(
      await editDoc('edit-cr-text-crlf', doc, {
        op: 'replace_section',
        section: 'A',
        text: 'body\r\n',
      }),
      doc,
    );
  });

  it('смешанный документ: преобладает LF — одна CRLF-строка не перекрашивает документ', async () => {
    const doc = '## A\nbody A\n\n## B\r\nbody B\r\n';
    assert.equal(
      await editDoc('edit-mixed-majority-lf', doc, {
        op: 'replace_section',
        section: 'A',
        text: '\nbody A\n',
      }),
      '## A\n\nbody A\n\n## B\nbody B\n',
    );
  });

  it('смешанный документ: преобладает CRLF — документ остаётся CRLF', async () => {
    const doc = '## A\r\nbody A\r\n\r\n## B\nbody B\n';
    assert.equal(
      await editDoc('edit-mixed-majority-crlf', doc, { op: 'delete_section', section: 'B' }),
      '## A\r\nbody A\r\n',
    );
  });

  it('документ без переводов строк: append добавляет LF, стиль не ломается', async () => {
    assert.equal(
      await editDoc('edit-no-eol', '## A', { op: 'append', text: 'хвост' }),
      '## A\n\nхвост',
    );
  });

  it('равенство стилей: при равенстве CRLF, CR и LF документ становится CRLF', async () => {
    // По одному переводу строки каждого стиля — ничья; приоритет CRLF > CR > LF.
    const doc = '## A\r\nbody\nend\r';
    assert.equal(
      await editDoc('edit-tie-crlf', doc, {
        op: 'replace_section',
        section: 'A',
        text: 'body\nend\n',
      }),
      '## A\r\nbody\r\nend\r\n',
    );
  });
});

describe('etn.comments.edit — ведущие пустые строки документа (b57a2267, круг 2)', { skip: !nativeAvailable() }, () => {
  /** Выполнить одну op над телом, созданным через постоянный комментарий. */
  async function editDoc(
    title: string,
    doc: string,
    op: Record<string, unknown>,
  ): Promise<{ body: string; sections: string[] }> {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, title, ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, doc);
        const result = toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: { network_id: ctx.networkId, comment_id: upserted.id, ops: [op] },
          }),
        );
        return { body: readBody(ndb, upserted.id).body_md, sections: result.sections };
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  }

  it('replace_section сохраняет ведущую пустую строку документа', async () => {
    const doc = '\n## A\nbody\n';
    assert.equal(
      (await editDoc('edit-leading-replace', doc, {
        op: 'replace_section',
        section: 'A',
        text: 'body\n',
      })).body,
      doc,
    );
  });

  it('delete_section сохраняет ведущие пустые строки документа', async () => {
    assert.equal(
      (await editDoc('edit-leading-delete', '\n\n## A\nbody\n## B\nx', {
        op: 'delete_section',
        section: 'A',
      })).body,
      '\n\n## B\nx',
    );
  });

  it('preamble с интро и пустыми строками вокруг: замена секции его не трогает', async () => {
    const doc = '\nВводный.\n\n## A\nbody\n';
    assert.equal(
      (await editDoc('edit-leading-intro', doc, {
        op: 'replace_section',
        section: 'A',
        text: 'body\n',
      })).body,
      doc,
    );
  });

  it('пробельная ведущая строка сохраняется дословно', async () => {
    const doc = '   \n## A\nbody\n';
    assert.equal(
      (await editDoc('edit-leading-spaces', doc, {
        op: 'replace_section',
        section: 'A',
        text: 'body\n',
      })).body,
      doc,
    );
  });

  it('смешанный документ: ведущая LF-строка перекодируется к преобладающему стилю', async () => {
    // Проба проверки V1 (b57a2267, круг 5): ведущая пустая строка не «дословна» —
    // её конец строки приводится к стилю документа, как у всего тела.
    assert.equal(
      (
        await editDoc('edit-mixed-leading-lf', '\n## A\r\nbody\r\n', {
          op: 'replace_section',
          section: 'A',
          text: 'body\r\n',
        })
      ).body,
      '\r\n## A\r\nbody\r\n',
    );
  });

  it('смешанный документ: delete_section тоже перекодирует ведущую LF-строку', async () => {
    assert.equal(
      (
        await editDoc('edit-mixed-leading-lf-delete', '\n## A\r\nbody\r\n\r\n## B\r\nx\r\n', {
          op: 'delete_section',
          section: 'A',
        })
      ).body,
      '\r\n## B\r\nx\r\n',
    );
  });

  it('смешанный документ: пробельная ведущая строка перекодируется, текст не меняется', async () => {
    assert.equal(
      (
        await editDoc('edit-mixed-leading-spaces', '  \n## A\r\nbody\r\n', {
          op: 'replace_section',
          section: 'A',
          text: 'body\r\n',
        })
      ).body,
      '  \r\n## A\r\nbody\r\n',
    );
  });

  it('ведущие пустые строки не адресуются как секция, интро адресуется', async () => {
    const result = await editDoc('edit-leading-sections', '\nВводный.\n\n## A\nbody\n', {
      op: 'replace_section',
      section: 'Вводный.',
      text: 'Новый вводный.',
    });
    assert.deepEqual(result.sections, ['Новый вводный.', 'A']);
    // text задаёт тело виртуальной секции дословно: пустая строка перед
    // следующим заголовком в него не входит — разделитель не изобретается.
    assert.equal(result.body, 'Новый вводный.\n## A\nbody\n');
  });

  it('append сохраняет ведущую пустую строку документа', async () => {
    assert.equal(
      (await editDoc('edit-leading-append', '\n## A\nbody\n', { op: 'append', text: 'tail' })).body,
      '\n## A\nbody\n\ntail',
    );
  });

  it('prepend добавляет текст в начало, поглощая ведущие пустые строки разделителем', async () => {
    assert.equal(
      (await editDoc('edit-leading-prepend', '\n## A\nbody\n', { op: 'prepend', text: 'intro' })).body,
      'intro\n\n## A\nbody\n',
    );
  });

  it('хвостовая пустая строка документа переживает замену точным телом', async () => {
    const doc = '## A\nbody\n\n';
    assert.equal(
      (await editDoc('edit-trailing-body', doc, {
        op: 'replace_section',
        section: 'A',
        text: 'body\n\n',
      })).body,
      doc,
    );
  });

  it('ведущие пустые строки не попадают в sections[]', async () => {
    const result = await editDoc('edit-leading-not-listed', '\n## A\nbody\n', {
      op: 'replace_section',
      section: 'A',
      text: 'body\n',
    });
    assert.deepEqual(result.sections, ['A']);
  });

  it('ведущие пустые строки не адресуются: section из пробела — NOT_FOUND', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-leading-not-addressable', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const doc = '\n## A\nbody\n';
        const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, doc);
        // `section` после trim пуст — это имя ведущего блока; он не адресуем.
        for (const ops of [
          [{ op: 'replace_section', section: ' ', text: 'x' }],
          [{ op: 'delete_section', section: ' ' }],
        ]) {
          const res = await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: { network_id: ctx.networkId, comment_id: upserted.id, ops },
          });
          assert.equal(res.isError, true);
          assert.match(toolText(res), /NOT_FOUND/);
        }
        assert.equal(readBody(ndb, upserted.id).body_md, doc);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('delete единственной секции: одна ведущая пустая строка даёт пустое тело', async () => {
    assert.equal(
      (await editDoc('edit-delete-only-one-blank', '\n## A\nbody\n', {
        op: 'delete_section',
        section: 'A',
      })).body,
      '',
    );
  });

  it('delete единственной секции: две ведущие пустые строки дают "\\n"', async () => {
    assert.equal(
      (await editDoc('edit-delete-only-two-blanks', '\n\n## A\nbody\n', {
        op: 'delete_section',
        section: 'A',
      })).body,
      '\n',
    );
  });

  it('delete единственной секции: две ведущие CR-строки дают "\\r"', async () => {
    assert.equal(
      (await editDoc('edit-delete-only-two-cr', '\r\r## A\rbody\r', {
        op: 'delete_section',
        section: 'A',
      })).body,
      '\r',
    );
  });

  it('delete единственной секции: пробельный остаток адресуем как виртуальная секция с пустым именем', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, 'edit-delete-only-spaces-addressable', ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const upserted = await upsertPermanentViaWrite(
          handle.client,
          ctx.networkId,
          thoughtId,
          '  \n## A\nbody\n',
        );
        const deleted = toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              ops: [{ op: 'delete_section', section: 'A' }],
            },
          }),
        );
        assert.equal(readBody(ndb, upserted.id).body_md, '  ');
        assert.deepEqual(deleted.sections, ['']);
        // Остаток больше не «ведущий блок»: это виртуальная секция с пустым
        // именем — адресуется через section из пробела.
        toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: {
              network_id: ctx.networkId,
              comment_id: upserted.id,
              ops: [{ op: 'replace_section', section: ' ', text: 'x' }],
            },
          }),
        );
        assert.equal(readBody(ndb, upserted.id).body_md, 'x');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('prepend не поглощает ведущую строку из табов', async () => {
    assert.equal(
      (await editDoc('edit-prepend-tab', '\t\n## A\nbody\n', { op: 'prepend', text: 'intro' })).body,
      'intro\n\n\t\n## A\nbody\n',
    );
  });

  it('prepend не поглощает ведущую пробельную строку', async () => {
    assert.equal(
      (await editDoc('edit-prepend-spaces', '  \n## A\nbody\n', { op: 'prepend', text: 'intro' })).body,
      'intro\n\n  \n## A\nbody\n',
    );
  });

  it('prepend поглощает ведущую пустую строку CRLF-документа', async () => {
    assert.equal(
      (
        await editDoc('edit-prepend-crlf-blank', '\r\n## A\r\nbody\r\n', {
          op: 'prepend',
          text: 'intro',
        })
      ).body,
      'intro\r\n\r\n## A\r\nbody\r\n',
    );
  });

  it('prepend поглощает ведущую пустую строку CR-документа', async () => {
    assert.equal(
      (
        await editDoc('edit-prepend-cr-blank', '\r## A\rbody\r', {
          op: 'prepend',
          text: 'intro',
        })
      ).body,
      'intro\r\r## A\rbody\r',
    );
  });

  it('prepend поглощает ведущую CRLF-строку LF-документа: концы строк нормализуются до склейки', async () => {
    assert.equal(
      (
        await editDoc('edit-prepend-mixed-lead', '\r\n## A\nbody\n', {
          op: 'prepend',
          text: 'intro',
        })
      ).body,
      'intro\n\n## A\nbody\n',
    );
  });
});

describe('etn.comments.edit — виртуальная секция любой длины (1d0504aa)', { skip: !nativeAvailable() }, () => {
  /** Выполнить ops над телом постоянного комментария; вернуть итоговое тело и sections[]. */
  async function editDoc(
    title: string,
    doc: string,
    ops: Record<string, unknown>[],
  ): Promise<{ body: string; sections: string[] }> {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, title, ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, doc);
        const result = toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: { network_id: ctx.networkId, comment_id: upserted.id, ops },
          }),
        );
        return { body: readBody(ndb, upserted.id).body_md, sections: result.sections };
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  }

  /** Выполнить op, ожидая отказ; вернуть текст ошибки вместе с `details`. */
  async function editDocError(
    title: string,
    doc: string,
    op: Record<string, unknown>,
  ): Promise<string> {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, title, ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, doc);
        const res = await handle.client.callTool({
          name: 'etn.comments.edit',
          arguments: { network_id: ctx.networkId, comment_id: upserted.id, ops: [op] },
        });
        assert.equal(res.isError, true, 'op обязана быть отвергнута');
        return toolText(res);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  }

  // Измерения класса: длина первой строки (255 — граница, 256 и 430 — длиннее
  // неё), положение виртуальной секции (весь текст без заголовков / вводный
  // абзац перед реальной секцией), op (replace_section и delete_section),
  // концы строк (LF и CRLF), две формы адреса (усечённое имя из `sections[]`
  // и полная первая строка), хвостовые пробелы первой строки.
  const LONG_255 = 'Я'.repeat(255);
  const LONG_256 = 'Ж'.repeat(256);
  const LONG_430 = 'Д'.repeat(430);

  it('граница: первая строка ровно 255 символов адресуется (replace_section)', async () => {
    const { body, sections } = await editDoc('edit-long-255', `${LONG_255}\nвторая`, [
      { op: 'replace_section', section: LONG_255, text: 'Новое тело' },
    ]);
    assert.equal(body, 'Новое тело');
    assert.deepEqual(sections, ['Новое тело']);
  });

  it('256 символов: replace_section адресует первую строку целиком', async () => {
    const { body } = await editDoc('edit-long-256', `${LONG_256}\nвторая`, [
      { op: 'replace_section', section: LONG_256, text: 'Новое тело' },
    ]);
    assert.equal(body, 'Новое тело');
  });

  it('256 символов: delete_section адресует первую строку целиком', async () => {
    const { body, sections } = await editDoc('edit-long-256-delete', `${LONG_256}\nвторая`, [
      { op: 'delete_section', section: LONG_256 },
    ]);
    assert.equal(body, '');
    assert.deepEqual(sections, []);
  });

  it('430 символов: эхо sections[] усечено до 255 и адресует ту же секцию', async () => {
    const echoed = await editDoc('edit-long-430-echo', `${LONG_430}\nвторая`, [
      { op: 'append', text: 'Хвост' },
    ]);
    assert.deepEqual(echoed.sections, [LONG_430.slice(0, 255)], 'эхо sections[] ограничено 255');
    // Имя скопировано из ответа и передано обратно — секция найдена.
    const replaced = await editDoc('edit-long-430-echo-address', `${LONG_430}\nвторая`, [
      { op: 'replace_section', section: echoed.sections[0]!, text: 'Новое тело' },
    ]);
    assert.equal(replaced.body, 'Новое тело');
  });

  it('430 символов: полная первая строка — тоже адрес секции', async () => {
    const { body } = await editDoc('edit-long-430-full', `${LONG_430}\nвторая`, [
      { op: 'replace_section', section: LONG_430, text: 'Новое тело' },
    ]);
    assert.equal(body, 'Новое тело');
  });

  it('первая строка с хвостовыми пробелами длиннее 255: триммится, работают обе формы адреса', async () => {
    const echoed = await editDoc('edit-long-trim-echo', `${LONG_256}   \nвторая`, [
      { op: 'append', text: 'Хвост' },
    ]);
    assert.deepEqual(echoed.sections, [LONG_256.slice(0, 255)]);
    const { body } = await editDoc('edit-long-trim', `${LONG_256}   \nвторая`, [
      { op: 'replace_section', section: LONG_256, text: 'Новое тело' },
    ]);
    assert.equal(body, 'Новое тело');
  });

  it('вводный абзац перед `##` длиннее 255: replace_section целиком, реальные секции целы', async () => {
    const doc = `${LONG_430}\n\n## Раздел\nТекст раздела`;
    const { body } = await editDoc('edit-long-preamble-replace', doc, [
      { op: 'replace_section', section: LONG_430, text: 'Новый вводный абзац' },
    ]);
    assert.equal(body, 'Новый вводный абзац\n## Раздел\nТекст раздела');
  });

  it('вводный абзац перед `##` длиннее 255: delete_section целиком, реальные секции целы', async () => {
    const doc = `${LONG_430}\n\n## Раздел\nТекст раздела`;
    const { body, sections } = await editDoc('edit-long-preamble-delete', doc, [
      { op: 'delete_section', section: LONG_430 },
    ]);
    assert.equal(body, '## Раздел\nТекст раздела');
    assert.deepEqual(sections, ['Раздел']);
  });

  it('CRLF: длинная первая строка адресуется, концы строк документа сохраняются', async () => {
    const { body } = await editDoc('edit-long-crlf', `${LONG_256}\r\nвторая`, [
      { op: 'replace_section', section: LONG_256, text: 'Новое\r\nтело' },
    ]);
    assert.equal(body, 'Новое\r\nтело');
  });

  it('чужой адрес: NOT_FOUND, а имя из details.sections адресует секцию', async () => {
    const text = await editDocError('edit-long-wrong', `${LONG_430}\nвторая`, {
      op: 'replace_section',
      section: `${LONG_430}!`,
      text: 'X',
    });
    assert.match(text, /NOT_FOUND/);
    assert.ok(text.includes(LONG_430.slice(0, 255)), 'details.sections — усечённое имя');
    // Имя из отказа (255 символов) находит ту же виртуальную секцию.
    const { body } = await editDoc('edit-long-wrong-recover', `${LONG_430}\nвторая`, [
      { op: 'replace_section', section: LONG_430.slice(0, 255), text: 'Новое тело' },
    ]);
    assert.equal(body, 'Новое тело');
  });
});

describe('etn.comments.edit — нормализации канонического списка (b57a2267)', { skip: !nativeAvailable() }, () => {
  // Держат формулировки единого списка нормализаций (гайд `comments.edit`,
  // раздел «Byte equality: what is normalized»; элемент спеки 154df95d и
  // инструкция 9d4e5a98 — те же пункты по-русски). Каждый тест — одна строка
  // списка, которую больше ничто не удерживает.
  /** Выполнить ops над телом постоянного комментария; вернуть итоговое тело. */
  async function editDoc(title: string, doc: string, ops: Record<string, unknown>[]): Promise<string> {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtId = makeThought(ndb, title, ctx.adminId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const upserted = await upsertPermanentViaWrite(handle.client, ctx.networkId, thoughtId, doc);
        toolJson<EditResult>(
          await handle.client.callTool({
            name: 'etn.comments.edit',
            arguments: { network_id: ctx.networkId, comment_id: upserted.id, ops },
          }),
        );
        return readBody(ndb, upserted.id).body_md;
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  }

  it('канон заголовка: ведущие 0–3 пробела и закрывающие решётки снимаются', async () => {
    assert.equal(
      await editDoc('norm-heading-atx', '   ## A ##\nтело\n\n## B\nb', [
        { op: 'replace_section', section: 'B', text: 'b2' },
      ]),
      '## A\nтело\n\n## B\nb2',
    );
  });

  it('многострочный setext: подчёркивание = max(3, длина длиннейшей строки)', async () => {
    assert.equal(
      await editDoc('norm-setext-underline', 'Внимание\nЭто важно\n-\nтело\n\n## Хвост\nx', [
        { op: 'replace_section', section: 'Хвост', text: 'y' },
      ]),
      `Внимание\nЭто важно\n${'-'.repeat(9)}\nтело\n\n## Хвост\ny`,
    );
  });

  it('серии пустых строк схлопываются глобально, включая fenced-блок', async () => {
    assert.equal(
      await editDoc('norm-blank-run-fence', '## A\n```\nx\n\n\n\ny\n```\n\n## B\nb', [
        { op: 'replace_section', section: 'B', text: 'b2' },
      ]),
      '## A\n```\nx\n\ny\n```\n\n## B\nb2',
    );
  });

  it('append/prepend: ровно одна пустая строка между блоками при пустых строках на стыке', async () => {
    assert.equal(
      await editDoc('norm-join-append', '## A\nt\n\n\n', [{ op: 'append', text: '\nX' }]),
      '## A\nt\n\nX',
    );
    assert.equal(
      await editDoc('norm-join-prepend', '\n\n## A\nt', [{ op: 'prepend', text: 'X\n\n' }]),
      'X\n\n## A\nt',
    );
  });

  it('виртуальная секция: заголовки, пришедшие в text, печатаются канонически (822d2864)', async () => {
    // replace_section по виртуальной секции заменяет весь текст значением
    // `text`, но нормализации «Побайтового равенства» применяются к телу
    // целиком: заголовки верхнего уровня в `text` печатаются той же
    // канонической формой, что и у обычной секции (ATX без закрывающих
    // решёток; однострочный setext → ATX). Заголовок самой виртуальной
    // секции по-прежнему только адресация — `#` к нему не добавляется.
    assert.equal(
      await editDoc('norm-virtual-atx', 'intro\nline\n', [
        { op: 'replace_section', section: 'intro', text: '## New ##\nx\n' },
      ]),
      '## New\nx\n',
    );
    assert.equal(
      await editDoc('norm-virtual-setext', 'intro\nline\n', [
        { op: 'replace_section', section: 'intro', text: 'Title\n---\nx\n' },
      ]),
      '## Title\nx\n',
    );
    // Вводный абзац перед реальной секцией: заголовки из `text` становятся
    // реальными секциями в канонической форме, соседняя секция уцелевает.
    assert.equal(
      await editDoc('norm-preamble-heading', 'Вводный.\n\n## A\nbody', [
        { op: 'replace_section', section: 'Вводный.', text: '## New ##\nx\n' },
      ]),
      '## New\nx\n\n## A\nbody',
    );
  });
});
