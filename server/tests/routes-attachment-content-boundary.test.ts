/**
 * Граница серверного хранения файлов вложений (ошибка 079163d8, решение
 * пользователя 12.12.2026).
 *
 * Правило: сервер читает, пишет и хеширует файл вложения только внутри
 * каталога `<dataDir>/networks/<nid>/attachments`; внешние пути запрещены по
 * умолчанию и обслуживаются лишь при включённой настройке
 * `ETN_ALLOW_EXTERNAL_ATTACHMENT_PATHS` (`configureAttachmentPaths`). Отказ
 * одинаков для `GET` и `PUT …/content`: `404 NOT_FOUND`,
 * `details: { field: 'file_path', reason: 'not_server_stored' }`, без значения
 * пути; файл и метаданные не меняются, `attachment.updated` не эмитится,
 * журнала нет.
 *
 * Покрытие раздела «Проверка» карточки: контракт отказа GET/PUT; файл и
 * метаданные прежние; нет события; внутри каталога — читается и пишется;
 * не-текстовое внешнее — `200` с `null`; отсутствующий внутри — `422`; файл
 * больше потолка — без хеша; junction из каталога наружу не проходит; при
 * включённой настройке внешний путь снова читается и пишется.
 *
 * Остаток класса 079163d8 (ошибка 378341fd): потоковая выдача
 * `GET …/attachments/raw?path=` обязана идти по РЕАЛЬНОМУ пути внутри каталога
 * вложений. Junction наружу не расширяет поток ни при выключенной, ни при
 * включённой настройке внешних путей: настройка разрешает только содержимое
 * (`/content`), но не бинарный поток.
 *
 * Пропускается, когда нативная сборка `better-sqlite3` недоступна.
 */

import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { afterEach, describe, it } from 'node:test';

import type { AnyRealtimeEvent } from '@etn/shared';

import { ATTACHMENT_FILE_MAX_BYTES, configureAttachmentPaths } from '../src/domain/attachment-service.js';
import {
  authHeaders,
  buildRestContext,
  closeRestContext,
  nativeAvailable,
  type RestTestContext,
} from './rest-helpers.js';

const skip = !nativeAvailable();

async function api(
  ctx: RestTestContext,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  payload?: Record<string, unknown>,
) {
  return ctx.app.inject({
    method,
    url: `/api/v1/networks/${ctx.networkId}${path}`,
    headers: authHeaders(ctx),
    ...(payload === undefined ? {} : { payload }),
  });
}

async function createThought(ctx: RestTestContext, title: string): Promise<string> {
  const res = await api(ctx, 'POST', '/thoughts', { title });
  assert.equal(res.statusCode, 201, res.body);
  return (res.json().data as { id: string }).id;
}

function attachmentsDir(ctx: RestTestContext): string {
  return join(dirname(ctx.ndb.dbPath), 'attachments');
}

function externalDir(ctx: RestTestContext): string {
  const dir = join(ctx.dataDir, 'scratch');
  mkdirSync(dir, { recursive: true });
  return dir;
}

interface ErrorBody {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

function errorBody(res: { json: () => unknown }): ErrorBody {
  return (res.json() as { error: ErrorBody }).error;
}

/** Контракт отказа доступа к несерверному файлу (одинаков для GET и PUT). */
function assertNotServerStored(res: { statusCode: number; body: string; json: () => unknown }): void {
  assert.equal(res.statusCode, 404, res.body);
  const error = errorBody(res);
  assert.equal(error.code, 'NOT_FOUND');
  assert.equal(error.message, 'the attachment file was not found');
  assert.equal(error.details?.['field'], 'file_path');
  assert.equal(error.details?.['reason'], 'not_server_stored');
}

async function createFileAttachment(
  ctx: RestTestContext,
  thoughtId: string,
  filePath: string,
  mime = 'text/markdown',
): Promise<{ id: string; hash: string | null }> {
  const res = await api(ctx, 'POST', `/thoughts/${thoughtId}/attachments`, {
    kind: 'file',
    file_path: filePath,
    mime_type: mime,
    title: 'boundary',
  });
  assert.equal(res.statusCode, 201, res.body);
  const id = (res.json().data as { id: string }).id;
  const hash = ctx.ndb
    .prepare('SELECT content_hash FROM attachments WHERE id = ?')
    .pluck()
    .get(id) as string | null;
  return { id, hash };
}

/** Живые строки журнала сети. */
function activityCount(ctx: RestTestContext): number {
  return ctx.ndb.prepare('SELECT COUNT(*) FROM activity_log').pluck().get() as number;
}

/** Детерминированное байтовое содержимое до правок. */
function snapshotMetadata(ctx: RestTestContext, id: string): Promise<Record<string, unknown>> {
  return api(ctx, 'GET', `/attachments/${id}`).then(
    (res) => (res.json().data as Record<string, unknown>),
  );
}

afterEach(() => {
  configureAttachmentPaths();
});

describe('граница файлов вложений: внешний путь по умолчанию запрещён', { skip }, () => {
  it('GET и PUT внешнего пути — 404 по контракту; файл, метаданные, события и журнал не тронуты', async () => {
    const ctx = await buildRestContext();
    const seen: AnyRealtimeEvent[] = [];
    const unsubscribe = ctx.app.pubsub.subscribe(ctx.networkId, (e) =>
      seen.push(e as unknown as AnyRealtimeEvent),
    );
    try {
      const thoughtId = await createThought(ctx, 'Внешний');
      const filePath = join(externalDir(ctx), 'server-secret.md');
      const original = Buffer.from('# секрет сервера\n', 'utf8');
      writeFileSync(filePath, original);
      const { id } = await createFileAttachment(ctx, thoughtId, filePath);

      const beforeMeta = await snapshotMetadata(ctx, id);
      const beforeActivity = activityCount(ctx);
      const beforeEventTypes = seen
        .filter((e) => e.type.startsWith('attachment.'))
        .map((e) => e.type);

      const get = await api(ctx, 'GET', `/attachments/${id}/content`);
      assertNotServerStored(get);
      assert.ok(
        !get.body.includes(filePath) && !get.body.includes('server-secret.md'),
        'ответ не должен раскрывать значение пути',
      );

      const put = await api(ctx, 'PUT', `/attachments/${id}/content`, {
        data_base64: Buffer.from('# перезаписано\n').toString('base64'),
      });
      assertNotServerStored(put);
      assert.ok(
        !put.body.includes(filePath) && !put.body.includes('server-secret.md'),
        'ответ не должен раскрывать значение пути',
      );

      assert.deepEqual(readFileSync(filePath), original, 'файл побайтно прежний');
      assert.deepEqual(await snapshotMetadata(ctx, id), beforeMeta, 'метаданные прежние');
      assert.deepEqual(
        seen.filter((e) => e.type.startsWith('attachment.')).map((e) => e.type),
        beforeEventTypes,
        'новых attachment.* событий нет',
      );
      assert.equal(activityCount(ctx), beforeActivity, 'записи журнала нет');

      // Повтор GET — состояние не изменилось.
      const again = await api(ctx, 'GET', `/attachments/${id}/content`);
      assertNotServerStored(again);
    } finally {
      unsubscribe();
      await closeRestContext(ctx);
    }
  });

  it('внешний путь не хешируется и не дедуплицируется при выключенной настройке', async () => {
    const ctx = await buildRestContext();
    const seen: AnyRealtimeEvent[] = [];
    const unsubscribe = ctx.app.pubsub.subscribe(ctx.networkId, (e) =>
      seen.push(e as unknown as AnyRealtimeEvent),
    );
    const attEvents = (): string[] =>
      seen.filter((e) => e.type.startsWith('attachment.')).map((e) => e.type);
    try {
      const a = await createThought(ctx, 'A');
      const b = await createThought(ctx, 'B');
      const filePath = join(externalDir(ctx), 'small-external.md');
      writeFileSync(filePath, '# маленький внешний\n');

      seen.length = 0;
      const first = await createFileAttachment(ctx, a, filePath);
      assert.equal(first.hash, null, 'внешний путь хеша не имеет');
      assert.deepEqual(attEvents(), ['attachment.created']);

      // Тот же внешний путь другому владельцу — новая строка, не дедуп:
      // хеша нет, повторное создание идёт как `attachment.created`
      // (признак reused = false).
      seen.length = 0;
      const second = await createFileAttachment(ctx, b, filePath);
      assert.equal(second.hash, null, 'у второго владельца хеша тоже нет');
      assert.notEqual(second.id, first.id, 'дедупликации нет: новая строка');
      assert.deepEqual(
        attEvents(),
        ['attachment.created'],
        'новая строка — создание, не добавление владения',
      );
    } finally {
      unsubscribe();
      await closeRestContext(ctx);
    }
  });

  it('файл внутри каталога вложений читается и пишется, attachment.updated приходит', async () => {
    const ctx = await buildRestContext();
    const seen: AnyRealtimeEvent[] = [];
    const unsubscribe = ctx.app.pubsub.subscribe(ctx.networkId, (e) =>
      seen.push(e as unknown as AnyRealtimeEvent),
    );
    try {
      const thoughtId = await createThought(ctx, 'Внутренний');
      mkdirSync(attachmentsDir(ctx), { recursive: true });
      const filePath = join(attachmentsDir(ctx), 'inner.md');
      writeFileSync(filePath, '# внутренний\n');

      const { id, hash } = await createFileAttachment(ctx, thoughtId, filePath);
      assert.notEqual(hash, null, 'файл внутри каталога хешируется');

      const get = await api(ctx, 'GET', `/attachments/${id}/content`);
      assert.equal(get.statusCode, 200, get.body);
      assert.match((get.json().data as { text: string }).text, /внутренний/);

      seen.length = 0;
      const beforeActivity = activityCount(ctx);
      const put = await api(ctx, 'PUT', `/attachments/${id}/content`, {
        data_base64: Buffer.from('# обновлено\n', 'utf8').toString('base64'),
      });
      assert.equal(put.statusCode, 200, put.body);
      assert.equal(readFileSync(filePath, 'utf8'), '# обновлено\n');
      const meta = (await snapshotMetadata(ctx, id)) as {
        file_size: number;
        mime_type: string;
      };
      assert.equal(meta.file_size, Buffer.byteLength('# обновлено\n', 'utf8'));
      assert.equal(meta.mime_type, 'text/markdown');
      assert.deepEqual(
        seen.filter((e) => e.type.startsWith('attachment.')).map((e) => e.type),
        ['attachment.updated'],
      );
      assert.equal(activityCount(ctx), beforeActivity + 1, 'правка записана в журнал');
      // Подмена файла не оставляет временных файлов рядом с целью.
      assert.deepEqual(
        readdirSync(attachmentsDir(ctx)).sort(),
        [basename(filePath)],
      );
    } finally {
      unsubscribe();
      await closeRestContext(ctx);
    }
  });

  it('не-текстовое внешнее вложение: GET — 200 с null, PUT — 422', async () => {
    const ctx = await buildRestContext();
    try {
      const thoughtId = await createThought(ctx, 'PDF');
      const filePath = join(externalDir(ctx), 'doc.pdf');
      writeFileSync(filePath, Buffer.from('%PDF-1.4'));
      const { id } = await createFileAttachment(ctx, thoughtId, filePath, 'application/pdf');

      const get = await api(ctx, 'GET', `/attachments/${id}/content`);
      assert.equal(get.statusCode, 200, get.body);
      const content = get.json().data as { text: null; html: null };
      assert.equal(content.text, null);
      assert.equal(content.html, null);

      const put = await api(ctx, 'PUT', `/attachments/${id}/content`, {
        data_base64: Buffer.from('x').toString('base64'),
      });
      assert.equal(put.statusCode, 422, put.body);
      assert.equal(readFileSync(filePath).toString(), '%PDF-1.4', 'файл не тронут');
    } finally {
      await closeRestContext(ctx);
    }
  });

  it('отсутствующий файл внутри каталога — 422 для GET и PUT, как прежде (K2)', async () => {
    const ctx = await buildRestContext();
    const seen: AnyRealtimeEvent[] = [];
    const unsubscribe = ctx.app.pubsub.subscribe(ctx.networkId, (e) =>
      seen.push(e as unknown as AnyRealtimeEvent),
    );
    try {
      const thoughtId = await createThought(ctx, 'Пропавший');
      mkdirSync(attachmentsDir(ctx), { recursive: true });
      const filePath = join(attachmentsDir(ctx), 'gone.md');
      writeFileSync(filePath, 'временный');
      const { id } = await createFileAttachment(ctx, thoughtId, filePath);
      rmSync(filePath);

      const get = await api(ctx, 'GET', `/attachments/${id}/content`);
      assert.equal(get.statusCode, 422, get.body);
      assert.equal(errorBody(get).code, 'VALIDATION_ERROR');
      assert.equal(errorBody(get).details?.['field'], 'file_path');

      // K2 (аудит 12.12.2026): PUT не создаёт отсутствующий файл внутри
      // каталога — 422, а строка, события и журнал остаются прежними.
      const beforeMeta = await snapshotMetadata(ctx, id);
      const beforeActivity = activityCount(ctx);
      seen.length = 0;

      const put = await api(ctx, 'PUT', `/attachments/${id}/content`, {
        data_base64: Buffer.from('# созданный файл\n', 'utf8').toString('base64'),
      });
      assert.equal(put.statusCode, 422, put.body);
      const putError = errorBody(put);
      assert.equal(putError.code, 'VALIDATION_ERROR');
      assert.equal(putError.details?.['field'], 'file_path');
      assert.equal(existsSync(filePath), false, 'PUT не создаёт отсутствующий файл');
      assert.deepEqual(await snapshotMetadata(ctx, id), beforeMeta, 'метаданные прежние');
      assert.deepEqual(
        seen.filter((e) => e.type.startsWith('attachment.')).map((e) => e.type),
        [],
        'новых attachment.* событий нет',
      );
      assert.equal(activityCount(ctx), beforeActivity, 'записи журнала нет');

      // Порядок «файл проверяется до декодирования»: невалидный base64 не
      // перехватывает отказ — поле остаётся `file_path`. Без ранней проверки
      // 422 пришёл бы позже (stageFileReplacement/copyFileSync) либо с полем
      // `data_base64`; тест ловит удаление проверки `isResolvableFile`.
      const invalidBase64 = await api(ctx, 'PUT', `/attachments/${id}/content`, {
        data_base64: '!!not-base64!!',
      });
      assert.equal(invalidBase64.statusCode, 422, invalidBase64.body);
      const invalidError = errorBody(invalidBase64);
      assert.equal(invalidError.code, 'VALIDATION_ERROR');
      assert.equal(
        invalidError.details?.['field'],
        'file_path',
        'отказ по файлу раньше декодирования',
      );
      assert.equal(existsSync(filePath), false, 'файл не создан и при невалидном base64');
      assert.deepEqual(await snapshotMetadata(ctx, id), beforeMeta, 'метаданные прежние');
      assert.deepEqual(
        seen.filter((e) => e.type.startsWith('attachment.')).map((e) => e.type),
        [],
        'новых attachment.* событий нет',
      );
      assert.equal(activityCount(ctx), beforeActivity, 'записи журнала нет');
    } finally {
      unsubscribe();
      await closeRestContext(ctx);
    }
  });

  it('отсутствующий каталог вложений целиком: raw 404 без значения пути (378341fd)', async () => {
    const ctx = await buildRestContext();
    try {
      const thoughtId = await createThought(ctx, 'Нет каталога');
      mkdirSync(attachmentsDir(ctx), { recursive: true });
      const filePath = join(attachmentsDir(ctx), 'gone.md');
      writeFileSync(filePath, 'payload');
      await createFileAttachment(ctx, thoughtId, filePath);

      // Каталог вложений пропал целиком: принадлежность пути каталогу
      // доказать нельзя (realpath каталога не раскрывается), поэтому путь
      // трактуется как несерверный — безопасный отказ 404, а не прежний 422.
      rmSync(attachmentsDir(ctx), { recursive: true, force: true });

      const raw = await api(ctx, 'GET', `/attachments/raw?path=${encodeURIComponent(filePath)}`);
      assert.equal(raw.statusCode, 404, raw.body);
      const rawError = errorBody(raw);
      assert.equal(rawError.code, 'NOT_FOUND');
      assert.equal(rawError.details?.['field'], 'path');
      assert.ok(!raw.body.includes('gone.md'), 'ответ не раскрывает значение пути');
      assert.ok(!raw.body.includes(attachmentsDir(ctx).replace(/\\/g, '\\\\')), 'ответ без каталога');
    } finally {
      await closeRestContext(ctx);
    }
  });

  it('файл больше потолка не хешируется: content_hash = null, reused = false', async () => {
    const ctx = await buildRestContext();
    try {
      const thoughtA = await createThought(ctx, 'A');
      const thoughtB = await createThought(ctx, 'B');
      const bigBytes = Buffer.alloc(ATTACHMENT_FILE_MAX_BYTES + 1, 7);

      // Внешний файл сверх потолка: при выключенной настройке не читается вовсе.
      const extBig = join(externalDir(ctx), 'big-external.bin');
      writeFileSync(extBig, bigBytes);
      const ext = await createFileAttachment(ctx, thoughtA, extBig, 'application/octet-stream');
      assert.equal(ext.hash, null, 'внешний файл хеша не имеет');

      // Внутри каталога действует тот же потолок.
      mkdirSync(attachmentsDir(ctx), { recursive: true });
      const innerBig = join(attachmentsDir(ctx), 'big-inner.bin');
      writeFileSync(innerBig, bigBytes);
      const inner = await createFileAttachment(ctx, thoughtA, innerBig, 'application/octet-stream');
      assert.equal(inner.hash, null, 'файл внутри каталога больше потолка хеша не имеет');

      // Повторная привязка того же большого файла — не переиспользование.
      const repeat = await api(ctx, 'POST', `/thoughts/${thoughtB}/attachments`, {
        kind: 'file',
        file_path: innerBig,
        mime_type: 'application/octet-stream',
        title: 'big again',
      });
      assert.equal(repeat.statusCode, 201, repeat.body);
      const repeatId = (repeat.json().data as { id: string }).id;
      assert.notEqual(repeatId, inner.id, 'переиспользования нет');

      // Контроль: файл ровно на потолке — читается и хешируется.
      const atLimit = join(attachmentsDir(ctx), 'at-limit.bin');
      writeFileSync(atLimit, Buffer.alloc(ATTACHMENT_FILE_MAX_BYTES, 1));
      const exact = await createFileAttachment(ctx, thoughtA, atLimit, 'application/octet-stream');
      assert.notEqual(exact.hash, null, 'ровно потолок — хеш есть');
    } finally {
      await closeRestContext(ctx);
    }
  });

  it('junction из каталога вложений наружу не проходит (реальный путь снаружи)', async () => {
    const ctx = await buildRestContext();
    try {
      const thoughtId = await createThought(ctx, 'Junction');
      const targetDir = join(externalDir(ctx), 'junction-target');
      mkdirSync(targetDir, { recursive: true });
      const secretPath = join(targetDir, 'secret.md');
      writeFileSync(secretPath, 'junction secret');
      mkdirSync(attachmentsDir(ctx), { recursive: true });
      const linkPath = join(attachmentsDir(ctx), 'escape');
      if (!existsSync(linkPath)) {
        symlinkSync(targetDir, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
      }
      const viaLink = join(linkPath, 'secret.md');
      const { id } = await createFileAttachment(ctx, thoughtId, viaLink);

      const get = await api(ctx, 'GET', `/attachments/${id}/content`);
      assertNotServerStored(get);
      const put = await api(ctx, 'PUT', `/attachments/${id}/content`, {
        data_base64: Buffer.from('переписано через ссылку').toString('base64'),
      });
      assertNotServerStored(put);
      assert.equal(readFileSync(secretPath, 'utf8'), 'junction secret', 'файл наружу не тронут');

      // Потоковая выдача идёт по реальному пути: путь через junction наружу —
      // 404 по контракту raw и без байтов внешнего файла (378341fd).
      const raw = await api(
        ctx,
        'GET',
        `/attachments/raw?path=${encodeURIComponent(viaLink)}`,
      );
      assert.equal(raw.statusCode, 404, raw.body);
      const rawError = errorBody(raw);
      assert.equal(rawError.code, 'NOT_FOUND');
      assert.equal(rawError.details?.['field'], 'path');
      assert.ok(!raw.body.includes('junction secret'), 'байты внешнего файла не отданы');
      assert.ok(!raw.body.includes(viaLink), 'ответ не раскрывает значение пути');
    } finally {
      await closeRestContext(ctx);
    }
  });
});

describe('граница файлов вложений: внешние пути включены настройкой', { skip }, () => {
  it('настройка разрешает чтение и запись внешнего пути, но не хеш и не дедупликацию', async () => {
    const ctx = await buildRestContext();
    const seen: AnyRealtimeEvent[] = [];
    const unsubscribe = ctx.app.pubsub.subscribe(ctx.networkId, (e) =>
      seen.push(e as unknown as AnyRealtimeEvent),
    );
    const attEvents = (): string[] =>
      seen.filter((e) => e.type.startsWith('attachment.')).map((e) => e.type);
    try {
      configureAttachmentPaths({ allowExternalPaths: true });
      const thoughtA = await createThought(ctx, 'Внешний разрешён');
      const thoughtB = await createThought(ctx, 'Внешний разрешён Б');
      const filePath = join(externalDir(ctx), 'allowed.md');
      writeFileSync(filePath, '# разрешено\n');

      seen.length = 0;
      const { id, hash } = await createFileAttachment(ctx, thoughtA, filePath);
      assert.equal(hash, null, 'настройка разрешает содержимое, но не хеш');
      assert.deepEqual(attEvents(), ['attachment.created']);

      const get = await api(ctx, 'GET', `/attachments/${id}/content`);
      assert.equal(get.statusCode, 200, get.body);
      assert.match((get.json().data as { text: string }).text, /разрешено/);

      const put = await api(ctx, 'PUT', `/attachments/${id}/content`, {
        data_base64: Buffer.from('# правка\n', 'utf8').toString('base64'),
      });
      assert.equal(put.statusCode, 200, put.body);
      assert.equal(readFileSync(filePath, 'utf8'), '# правка\n');

      // Настройка не расширяет потоковую выдачу: raw внешнего пути — 404 без
      // байтов и без значения пути (378341fd).
      const raw = await api(
        ctx,
        'GET',
        `/attachments/raw?path=${encodeURIComponent(filePath)}`,
      );
      assert.equal(raw.statusCode, 404, raw.body);
      const rawError = errorBody(raw);
      assert.equal(rawError.code, 'NOT_FOUND');
      assert.equal(rawError.details?.['field'], 'path');
      assert.ok(!raw.body.includes('# правка'), 'содержимое внешнего файла не отдано');
      assert.ok(!raw.body.includes(filePath), 'ответ не раскрывает значение пути');

      // Тот же внешний путь другому владельцу — новая строка (reused = false):
      // хеша нет и при включённой настройке, дедупликации нет.
      seen.length = 0;
      const second = await createFileAttachment(ctx, thoughtB, filePath);
      assert.equal(second.hash, null, 'внешний путь хеша не имеет и при включённой настройке');
      assert.notEqual(second.id, id, 'дедупликации нет: новая строка');
      assert.deepEqual(
        attEvents(),
        ['attachment.created'],
        'новая строка — создание, не добавление владения',
      );
    } finally {
      unsubscribe();
      configureAttachmentPaths();
      await closeRestContext(ctx);
    }
  });
});
