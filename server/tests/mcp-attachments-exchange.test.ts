/**
 * Обмен файлами вложений через MCP (0.17.2, задача df30be9e).
 *
 * Агентская поверхность ядра вложений: `etn.ops`-действия `attachments.list`,
 * `attachments.read`, `attachments.download` и `attachments.upload` отдают
 * метаданные без серверного `file_path`, текст страницами и готовые
 * POSIX-shell команды с короткоживущим токеном действия. REST-маршруты,
 * выпуск и проверка токена, адрес и настройка флага — ядро задачи 0ba37e4d;
 * здесь проверяется только то, что MCP не искажает его ответы и отказы.
 *
 * Мир — парный: REST-приложение и MCP-сервер живут на одном `systemDb` и
 * `dataDir` (паритет `9e5cff3f`), поэтому токен из команды исполняется
 * `app.inject` по тому же пути и с тем же заголовком, что в команде: так
 * проверяются побайтное равенство файла, три применения download-токена,
 * `201` multipart-загрузки и `401 token_exhausted` на повторе.
 *
 * Пропускается без нативного `better-sqlite3`.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import Fastify, { type FastifyInstance } from 'fastify';

import { createApiKeyAuthProvider } from '../src/mcp/auth.js';
import { createMcpHttpEndpoint } from '../src/mcp/http.js';
import { createLogger } from '../src/logger.js';
import { NetworkServiceImpl } from '../src/domain/network-service.js';
import { createAttachment, getAttachment, configureAttachmentPaths } from '../src/domain/attachment-service.js';
import { generateApiKey, hashApiKey } from '../src/auth/api-key.js';
import {
  buildMcpContext,
  callOp,
  closeMcpContext,
  connectMcpClient,
  nativeAvailable,
  toolJson,
  toolText,
  type McpClientHandle,
  type McpTestContext,
} from './mcp-helpers.js';
import {
  buildRestContext,
  closeRestContext,
  type RestTestContext,
} from './rest-helpers.js';

/**
 * Публичный адрес мира: команда должна получить адрес из настройки, а не из
 * запроса. Порт не слушается — токен исполняется `app.inject` по ПУТИ команды,
 * поэтому адрес проверяется как строка, а не как сетевой маршрут.
 */
const PUBLIC_BASE_URL = 'http://127.0.0.1:4319';

/** API-ключ в любом поле ответа — утечка (ключ здесь 32 hex-знака). */
const API_KEY_SHAPE = /etn_[0-9a-f]{32}/;

/** Пара REST+MCP поверх одного мира. */
interface World {
  rest: RestTestContext;
  mcp: McpTestContext;
  handle: McpClientHandle;
  extraHandles: McpClientHandle[];
}

async function buildWorld(publicBaseUrl: string = PUBLIC_BASE_URL): Promise<World> {
  const rest = await buildRestContext();
  const mcp = await buildMcpContext({
    dataDir: rest.dataDir,
    networkId: rest.networkId,
    systemDb: rest.sys,
  });
  const handle = await connectMcpClient(mcp, rest.adminKey, { publicBaseUrl });
  return { rest, mcp, handle, extraHandles: [] };
}

/**
 * Второй MCP-сервер в том же мире: фикстуры нужны, когда поведение зависит от
 * отсутствия настройки (`ETN_PUBLIC_BASE_URL`), а первый сервер её несёт.
 */
async function openHandle(w: World, publicBaseUrl?: string): Promise<McpClientHandle> {
  const handle = await connectMcpClient(
    w.mcp,
    w.rest.adminKey,
    publicBaseUrl === undefined ? {} : { publicBaseUrl },
  );
  w.extraHandles.push(handle);
  return handle;
}

async function closeWorld(w: World): Promise<void> {
  for (const handle of w.extraHandles) await handle.close();
  await w.handle.close();
  await closeMcpContext(w.mcp, {
    dataDir: w.rest.dataDir,
    networkId: w.rest.networkId,
    systemDb: w.rest.sys,
  });
  await closeRestContext(w.rest);
}

/** Канонический MCP-текст ошибки → код и `details`. */
function errorOf(text: string): { code: string; message: string; details: Record<string, unknown> } {
  const match = /^ETN error \[([A-Z_]+)\]: (.*)$/s.exec(text);
  assert.notEqual(match, null, `не канонический текст ошибки: ${text}`);
  const rest = match![2]!;
  const marker = rest.indexOf('\nDetails: ');
  const message = marker === -1 ? rest : rest.slice(0, marker);
  const details =
    marker === -1
      ? {}
      : (JSON.parse(rest.slice(marker + '\nDetails: '.length)) as Record<string, unknown>);
  return { code: match![1]!, message, details };
}

/** Вложение-файл с серверной копией через `attachments.add` (`data_base64`). */
async function addServerFile(
  handle: McpClientHandle,
  networkId: string,
  ownerId: string,
  content: Buffer,
  mimeType: string,
  extra: Record<string, unknown> = {},
): Promise<string> {
  const res = await callOp(handle.client, 'attachments.add', {
    network_id: networkId,
    owner_type: 'thought',
    owner_id: ownerId,
    kind: 'file',
    mime_type: mimeType,
    data_base64: content.toString('base64'),
    ...extra,
  });
  assert.equal(res.isError, undefined, toolText(res));
  return toolJson<{ id: string }>(res).id;
}

/** URL-вложение через `attachments.add`. */
async function addUrlAttachment(
  handle: McpClientHandle,
  networkId: string,
  ownerId: string,
  url: string,
): Promise<string> {
  const res = await callOp(handle.client, 'attachments.add', {
    network_id: networkId,
    owner_type: 'thought',
    owner_id: ownerId,
    kind: 'url',
    url,
  });
  assert.equal(res.isError, undefined, toolText(res));
  return toolJson<{ id: string }>(res).id;
}

interface ListedAttachment {
  id: string;
  kind: string;
  url: string | null;
  title: string | null;
  description: string | null;
  mime_type: string | null;
  file_size: number | null;
  downloadable: boolean;
}

async function listAttachmentsOf(
  handle: McpClientHandle,
  networkId: string,
  ownerId: string,
): Promise<{ data: ListedAttachment[]; meta: { total: number } }> {
  const res = await callOp(handle.client, 'attachments.list', {
    network_id: networkId,
    owner_type: 'thought',
    owner_id: ownerId,
  });
  assert.equal(res.isError, undefined, toolText(res));
  return toolJson(res);
}

/** Обход JSON: есть ли ключ `file_path` на любом уровне. */
function hasKeyDeep(value: unknown, key: string): boolean {
  if (Array.isArray(value)) return value.some((item) => hasKeyDeep(item, key));
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value as Record<string, unknown>).some(
      ([k, v]) => k === key || hasKeyDeep(v, key),
    );
  }
  return false;
}

/** Внешний файл-вложение (путь вне каталога вложений сети) — строка в БД. */
function createExternalAttachment(w: World, fileName: string, content: string): {
  id: string;
  dir: string;
  filePath: string;
} {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-mcp-ext-'));
  const filePath = path.join(dir, fileName);
  fs.writeFileSync(filePath, content);
  const attachment = createAttachment(
    w.rest.ndb,
    'thought',
    w.rest.homeId,
    { kind: 'file', file_path: filePath, mime_type: 'text/plain' },
    w.rest.adminId,
  );
  return { id: attachment.id, dir, filePath };
}

/** Путь из URL команды (токен проверяется по пути, хост — как строка). */
function requestPathOf(url: string): string {
  const parsed = new URL(url);
  return `${parsed.pathname}${parsed.search}`;
}

/** Тело multipart-запроса с полем `file` и текстовыми полями (как в команде upload). */
function multipartBody(
  fileName: string,
  content: Buffer,
  mimeType = 'text/plain',
  fields: Record<string, string> = {},
): { payload: Buffer; contentType: string } {
  const boundary = `----etn-mcp-boundary-${randomUUID()}`;
  const parts: Buffer[] = [];
  for (const [name, value] of Object.entries(fields)) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
        'utf8',
      ),
    );
  }
  parts.push(
    Buffer.from(
      `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="file"; filename="${fileName}"\r\n` +
        `Content-Type: ${mimeType}\r\n\r\n`,
      'utf8',
    ),
    content,
    Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'),
  );
  return {
    payload: Buffer.concat(parts),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

/**
 * Fastify-приложение с одним MCP-эндпоинтом `/mcp` (как на основном порту):
 * маршрут и отправитель канонической ошибки этой задачи проверяются без
 * поднятия всего REST-приложения.
 */
async function buildSeamApp(w: World): Promise<{
  app: FastifyInstance;
  close: () => Promise<void>;
}> {
  const app = Fastify();
  const endpoint = createMcpHttpEndpoint({
    systemDb: w.rest.sys,
    dataDir: w.rest.dataDir,
    pubsub: w.mcp.pubsub,
    authProvider: createApiKeyAuthProvider(w.rest.sys),
    logger: createLogger('silent'),
    networkService: new NetworkServiceImpl(w.rest.sys, w.rest.dataDir, createLogger('silent')),
  });
  await endpoint.register(app);
  await app.ready();
  return {
    app,
    close: async () => {
      await endpoint.close();
      await app.close();
    },
  };
}

describe('обмен файлами вложений: метаданные и текст (df30be9e)', { skip: !nativeAvailable() }, () => {
  it('attachments.list: метаданные без серверного file_path, downloadable — только серверная копия', async () => {
    const w = await buildWorld();
    const external = createExternalAttachment(w, 'outside.txt', 'external text');
    try {
      const serverCopy = await addServerFile(
        w.handle,
        w.rest.networkId,
        w.rest.homeId,
        Buffer.from('server copy bytes', 'utf8'),
        'text/plain',
        { title: 'Серверная копия' },
      );
      const urlId = await addUrlAttachment(
        w.handle,
        w.rest.networkId,
        w.rest.homeId,
        'https://example.com/picture.png',
      );

      const listed = await listAttachmentsOf(w.handle, w.rest.networkId, w.rest.homeId);
      assert.equal(listed.meta.total, 3, 'три вложения HOME-мысли');
      assert.deepEqual(
        listed.data.map((item) => item.id).sort(),
        [serverCopy, urlId, external.id].sort(),
      );
      for (const item of listed.data) {
        assert.deepEqual(
          Object.keys(item).sort(),
          [
            'description',
            'downloadable',
            'file_size',
            'id',
            'kind',
            'mime_type',
            'title',
            'url',
          ],
          `форма строки attachments.list: ${JSON.stringify(item)}`,
        );
      }
      const byId = new Map(listed.data.map((item) => [item.id, item]));
      assert.equal(byId.get(serverCopy)?.downloadable, true, 'серверная копия скачиваема');
      assert.equal(byId.get(urlId)?.downloadable, false, 'URL-вложение не скачиваемо');
      assert.equal(byId.get(external.id)?.downloadable, false, 'внешний путь не скачиваем');

      // Серверный путь не утекает ни на одном уровне ответа.
      assert.equal(hasKeyDeep(listed, 'file_path'), false, 'attachments.list отдал file_path');
      assert.equal(
        JSON.stringify(listed).includes(w.rest.dataDir),
        false,
        'attachments.list отдал путь каталога данных',
      );
      assert.equal(
        JSON.stringify(listed).includes(external.dir),
        false,
        'attachments.list отдал путь внешнего файла',
      );

      // owner_type ограничен тремя видами: публикация — законный владелец.
      const byPublication = await callOp(w.handle.client, 'attachments.list', {
        network_id: w.rest.networkId,
        owner_type: 'publication',
        owner_id: w.rest.homeId,
      });
      assert.equal(byPublication.isError, undefined, toolText(byPublication));
      assert.deepEqual(toolJson<{ data: unknown[] }>(byPublication).data, []);
    } finally {
      fs.rmSync(external.dir, { recursive: true, force: true });
      await closeWorld(w);
    }
  });

  it('attachments.search does not expose file_path', async () => {
    // Именованный тест карточки (ревизия 12.12.2026): `attachments.search`
    // раньше отдавал строки `Attachment` с серверным `file_path`; теперь обе
    // выдачи — проекция, и ключа нет ни на одном уровне JSON.
    const w = await buildWorld();
    const external = createExternalAttachment(w, 'secret-place.txt', 'external body');
    try {
      await addServerFile(
        w.handle,
        w.rest.networkId,
        w.rest.homeId,
        Buffer.from('searchable text', 'utf8'),
        'text/plain',
        { title: 'Поиск по вложениям' },
      );

      const searchRes = await callOp(w.handle.client, 'attachments.search', {
        network_id: w.rest.networkId,
        q: 'Поиск',
      });
      assert.equal(searchRes.isError, undefined, toolText(searchRes));
      const search = toolJson<{ data: unknown[]; meta: Record<string, unknown> }>(searchRes);
      assert.equal(search.data.length >= 1, true, 'поиск обязан найти вложение');
      assert.equal(hasKeyDeep(search, 'file_path'), false, 'attachments.search отдал file_path');
      const searchText = JSON.stringify(search);
      assert.equal(searchText.includes(external.dir), false, 'поиск отдал внешний путь');
      assert.equal(searchText.includes(w.rest.dataDir), false, 'поиск отдал каталог данных');

      const listed = await listAttachmentsOf(w.handle, w.rest.networkId, w.rest.homeId);
      assert.equal(hasKeyDeep(listed, 'file_path'), false, 'attachments.list отдал file_path');
    } finally {
      fs.rmSync(external.dir, { recursive: true, force: true });
      await closeWorld(w);
    }
  });

  it('attachments.read: страница 10 000 кодовых точек, обход страниц и offset за концом', async () => {
    const w = await buildWorld();
    try {
      const emoji = '😀'.repeat(10_000);
      const id = await addServerFile(
        w.handle,
        w.rest.networkId,
        w.rest.homeId,
        Buffer.from(emoji, 'utf8'),
        'text/plain',
      );

      // По умолчанию страница — все 10 000 знаков: суррогатные пары не режутся.
      const whole = toolJson<{
        text: string;
        offset: number;
        limit: number;
        truncated: boolean;
        source_truncated: boolean;
        next_offset: number | null;
      }>(
        await callOp(w.handle.client, 'attachments.read', {
          network_id: w.rest.networkId,
          attachment_id: id,
        }),
      );
      assert.equal(whole.limit, 10_000);
      assert.equal(Array.from(whole.text).length, 10_000, 'страница 10 000 эмодзи целиком');
      assert.equal(whole.text, emoji);
      assert.equal(whole.truncated, false);
      assert.equal(whole.next_offset, null);

      // Обход страницами собирает текст байт в байт.
      let offset = 0;
      let collected = '';
      const pages: number[] = [];
      for (;;) {
        const page = toolJson<{ text: string; next_offset: number | null; truncated: boolean }>(
          await callOp(w.handle.client, 'attachments.read', {
            network_id: w.rest.networkId,
            attachment_id: id,
            offset,
            limit: 4_000,
          }),
        );
        pages.push(Array.from(page.text).length);
        collected += page.text;
        if (page.next_offset === null) {
          assert.equal(page.truncated, false);
          break;
        }
        assert.equal(page.truncated, true);
        offset = page.next_offset;
      }
      assert.deepEqual(pages, [4_000, 4_000, 2_000], 'три страницы по 4 000/4 000/2 000');
      assert.equal(collected, emoji);

      // offset за концом — пустая страница, а не ошибка.
      const beyond = toolJson<{ text: string; next_offset: number | null; truncated: boolean }>(
        await callOp(w.handle.client, 'attachments.read', {
          network_id: w.rest.networkId,
          attachment_id: id,
          offset: 50_000,
        }),
      );
      assert.equal(beyond.text, '');
      assert.equal(beyond.truncated, false);
      assert.equal(beyond.next_offset, null);

      // Потолок страницы — контракт действия, а не молчаливое усечение.
      const tooBig = await callOp(w.handle.client, 'attachments.read', {
        network_id: w.rest.networkId,
        attachment_id: id,
        limit: 10_001,
      });
      assert.equal(tooBig.isError, true);
      assert.equal(errorOf(toolText(tooBig)).code, 'VALIDATION_ERROR');

      const missing = await callOp(w.handle.client, 'attachments.read', {
        network_id: w.rest.networkId,
        attachment_id: randomUUID(),
      });
      assert.equal(missing.isError, true);
      assert.equal(errorOf(toolText(missing)).code, 'NOT_FOUND');
    } finally {
      await closeWorld(w);
    }
  });

  it('attachments.read: источник длиннее 200 000 знаков — source_truncated и конец страниц', async () => {
    const w = await buildWorld();
    try {
      const id = await addServerFile(
        w.handle,
        w.rest.networkId,
        w.rest.homeId,
        Buffer.from('x'.repeat(200_050), 'utf8'),
        'text/plain',
      );
      const first = toolJson<{
        text: string;
        truncated: boolean;
        source_truncated: boolean;
        next_offset: number | null;
      }>(
        await callOp(w.handle.client, 'attachments.read', {
          network_id: w.rest.networkId,
          attachment_id: id,
          limit: 10_000,
        }),
      );
      assert.equal(Array.from(first.text).length, 10_000);
      assert.equal(first.truncated, true);
      assert.equal(first.source_truncated, true, 'ядро усекло источник на 200 000 знаках');
      assert.equal(first.next_offset, 10_000);

      const last = toolJson<{
        text: string;
        truncated: boolean;
        source_truncated: boolean;
        next_offset: number | null;
      }>(
        await callOp(w.handle.client, 'attachments.read', {
          network_id: w.rest.networkId,
          attachment_id: id,
          offset: 199_000,
          limit: 10_000,
        }),
      );
      assert.equal(Array.from(last.text).length, 1_000);
      assert.equal(last.truncated, false);
      assert.equal(last.source_truncated, true);
      assert.equal(last.next_offset, null, 'после последней доступной страницы — конец');
    } finally {
      await closeWorld(w);
    }
  });

  it('attachments.read: нетекстовое вложение, URL и внешний путь — text: null и подсказка', async () => {
    const w = await buildWorld();
    const external = createExternalAttachment(w, 'notes.txt', 'text outside the store');
    try {
      const binaryId = await addServerFile(
        w.handle,
        w.rest.networkId,
        w.rest.homeId,
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]),
        'image/png',
      );
      const urlId = await addUrlAttachment(
        w.handle,
        w.rest.networkId,
        w.rest.homeId,
        'https://example.com/readme',
      );

      const binary = toolJson<{ text: string | null; hint: string }>(
        await callOp(w.handle.client, 'attachments.read', {
          network_id: w.rest.networkId,
          attachment_id: binaryId,
        }),
      );
      assert.equal(binary.text, null);
      assert.match(binary.hint, /attachments\.download/, 'нетекстовое — подсказка скачать');

      const url = toolJson<{ text: string | null; hint: string }>(
        await callOp(w.handle.client, 'attachments.read', {
          network_id: w.rest.networkId,
          attachment_id: urlId,
        }),
      );
      assert.equal(url.text, null);
      assert.match(url.hint, /URL/, 'URL-вложение — подсказка открыть url');

      // Внешний путь не читается MCP: только серверная копия (ревизия
      // 12.12.2026). Здесь флаг выключен; случай с включённым флагом —
      // отдельный тест ниже.
      const externalRead = toolJson<{ text: string | null; hint: string }>(
        await callOp(w.handle.client, 'attachments.read', {
          network_id: w.rest.networkId,
          attachment_id: external.id,
        }),
      );
      assert.equal(externalRead.text, null);
      assert.match(externalRead.hint, /server stores no copy/);
      assert.equal(JSON.stringify(externalRead).includes(external.dir), false);
    } finally {
      fs.rmSync(external.dir, { recursive: true, force: true });
      await closeWorld(w);
    }
  });

  it('attachments.read: внешнее вложение при включённом флаге — text: null и подсказка', async () => {
    // Флаг границы включён явно: ядро читает внешний файл (REST content — 200),
    // а MCP обязан отдать text: null — читается только серверная копия.
    // Мутация снятия `isServerStoredAttachmentPath` в ops.ts краснит этот тест
    // по `text` (текст внешнего файла стал бы доступен агенту).
    configureAttachmentPaths({ allowExternalPaths: true });
    const w = await buildWorld();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-mcp-ext-on-'));
    try {
      const filePath = path.join(dir, 'allowed.txt');
      fs.writeFileSync(filePath, 'external text readable with the flag on');
      // add внешнего пути принимается и при включённом флаге — строка-ссылка
      // без копии (никакого отказа add нет).
      const added = await callOp(w.handle.client, 'attachments.add', {
        network_id: w.rest.networkId,
        owner_type: 'thought',
        owner_id: w.rest.homeId,
        kind: 'file',
        file_path: filePath,
        mime_type: 'text/plain',
      });
      assert.equal(added.isError, undefined, toolText(added));
      const id = toolJson<{ id: string }>(added).id;

      // Флаг действительно включает чтение содержимого на ядре: REST отдаёт текст.
      const content = await w.rest.app.inject({
        method: 'GET',
        url: `/api/v1/networks/${w.rest.networkId}/attachments/${id}/content`,
        headers: { authorization: `Bearer ${w.rest.adminKey}` },
      });
      assert.equal(content.statusCode, 200, content.body);
      assert.match(
        (content.json().data as { text: string }).text,
        /readable with the flag on/,
        'флаг включён: ядро читает внешний файл',
      );

      const read = toolJson<{ text: string | null; hint: string }>(
        await callOp(w.handle.client, 'attachments.read', {
          network_id: w.rest.networkId,
          attachment_id: id,
        }),
      );
      assert.equal(read.text, null, 'MCP читает только серверную копию и при включённом флаге');
      assert.match(read.hint, /server stores no copy/);
      assert.equal(JSON.stringify(read).includes(dir), false, 'путь внешнего файла не раскрыт');
    } finally {
      configureAttachmentPaths();
      fs.rmSync(dir, { recursive: true, force: true });
      await closeWorld(w);
    }
  });

  it('тексты агента: внешний file_path принимается add, отказа add нет', async () => {
    const w = await buildWorld();
    try {
      const addTopic = toolText(
        await w.handle.client.callTool({
          name: 'etn.guide',
          arguments: { topic: 'attachments.add' },
        }),
      );
      const howTo = toolText(
        await w.handle.client.callTool({
          name: 'etn.guide',
          arguments: { topic: 'how_to_write_batch' },
        }),
      );
      const tools = (await w.handle.client.listTools()).tools;
      const write = tools.find((tool) => tool.name === 'etn.thoughts.write');
      assert.ok(write !== undefined, 'в tools/list нет etn.thoughts.write');
      const description = write!.description ?? '';

      // Add внешнего пути принимается; ложные обещания отказа — красный тест.
      const falseClaims = [
        /rejects an external `file_path`/,
        /the add is refused/,
        /an external `file_path` while/,
      ];
      for (const claim of falseClaims) {
        assert.equal(claim.test(addTopic), false, `тема attachments.add обещает отказ add: ${claim}`);
        assert.equal(claim.test(howTo), false, `how-to обещает отказ add: ${claim}`);
        assert.equal(
          claim.test(description),
          false,
          `описание etn.thoughts.write обещает отказ add: ${claim}`,
        );
      }
      assert.match(addTopic, /this action accepts the path/);
      assert.match(howTo, /`attachments\.add` accepts an external `file_path`/);
      assert.match(description, /the add is accepted/);
    } finally {
      await closeWorld(w);
    }
  });
});

describe('обмен файлами вложений: готовые команды (df30be9e)', { skip: !nativeAvailable() }, () => {
  it('attachments.download: POSIX-команда, экранирование и отсутствие ключа API', async () => {
    const w = await buildWorld();
    try {
      const content = Buffer.from('download me byte for byte', 'utf8');
      const id = await addServerFile(
        w.handle,
        w.rest.networkId,
        w.rest.homeId,
        content,
        'text/plain',
        { title: 'Скачивание' },
      );

      const quotedName = `отчёт '1', a;b "q".txt`;
      const res = await callOp(w.handle.client, 'attachments.download', {
        network_id: w.rest.networkId,
        attachment_id: id,
        file_name: quotedName,
      });
      assert.equal(res.isError, undefined, toolText(res));
      const card = toolJson<{
        command: string;
        method: string;
        url: string;
        headers: { Authorization: string };
        expires_at: string;
        uses_left: number;
        file: { name: string; mime_type: string | null; size: number | null };
        hint: string;
      }>(res);

      assert.equal(card.method, 'GET');
      assert.equal(card.uses_left, 3);
      assert.equal(card.file.name, quotedName, 'имя сохраняется базовым именем');
      assert.equal(card.file.mime_type, 'text/plain');
      assert.equal(card.file.size, content.length);
      assert.match(card.url, new RegExp(`^${PUBLIC_BASE_URL}/api/v1/networks/`));
      assert.match(card.headers.Authorization, /^Bearer etn_at_/);

      // Точная форма карточки: одинарные кавычки POSIX, `'` → `'\''`.
      const escapedName = quotedName.replace(/'/g, `'\\''`);
      const expectedCommand =
        `curl -sS --fail -H 'Authorization: ${card.headers.Authorization}' ` +
        `-o '${escapedName}' '${card.url}'`;
      assert.equal(card.command, expectedCommand);
      assert.equal(card.command.includes('\n'), false, 'команда — одна строка');
      assert.equal(/\$\{|\$[A-Z_]/.test(card.command), false, 'команда без переменных окружения');
      assert.equal(API_KEY_SHAPE.test(card.command), false, 'ключ API в команде');
      assert.equal(API_KEY_SHAPE.test(JSON.stringify(card.headers)), false, 'ключ API в headers');
      assert.equal(API_KEY_SHAPE.test(card.url), false, 'ключ API в url');
      assert.equal(card.command.includes(w.rest.dataDir), false, 'серверный путь в команде');
      assert.match(card.hint, /Git Bash|WSL/);
      assert.match(card.hint, /cmd\.exe|PowerShell/);

      // База имени: каталоги отбрасываются, имена-каталоги отвергаются.
      const fromPath = toolJson<{ file: { name: string } }>(
        await callOp(w.handle.client, 'attachments.download', {
          network_id: w.rest.networkId,
          attachment_id: id,
          file_name: 'dir/sub/report.txt',
        }),
      );
      assert.equal(fromPath.file.name, 'report.txt');
      const windowsPath = toolJson<{ file: { name: string } }>(
        await callOp(w.handle.client, 'attachments.download', {
          network_id: w.rest.networkId,
          attachment_id: id,
          file_name: 'C:\\dir\\report.txt',
        }),
      );
      assert.equal(windowsPath.file.name, 'report.txt');

      for (const badName of ['..', '.']) {
        const bad = await callOp(w.handle.client, 'attachments.download', {
          network_id: w.rest.networkId,
          attachment_id: id,
          file_name: badName,
        });
        assert.equal(bad.isError, true, `имя «${badName}» обязано быть отвергнуто`);
        assert.equal(errorOf(toolText(bad)).code, 'VALIDATION_ERROR');
      }
      const newline = await callOp(w.handle.client, 'attachments.download', {
        network_id: w.rest.networkId,
        attachment_id: id,
        file_name: 'line\nbreak.txt',
      });
      assert.equal(newline.isError, true);
      const newlineError = errorOf(toolText(newline));
      assert.equal(newlineError.code, 'VALIDATION_ERROR');
      assert.equal(newlineError.details.field, 'file_name');
    } finally {
      await closeWorld(w);
    }
  });

  it('attachments.download: исполнение токена — побайтное равенство и 3 применения', async () => {
    const w = await buildWorld();
    try {
      // Байты с нулями: сравнение — на уровне Buffer, не строки.
      const content = Buffer.concat([
        Buffer.from('etn-download:', 'utf8'),
        Buffer.from([0x00, 0xff, 0x10, 0x89]),
        Buffer.from(' конец', 'utf8'),
      ]);
      const id = await addServerFile(
        w.handle,
        w.rest.networkId,
        w.rest.homeId,
        content,
        'application/octet-stream',
      );
      const card = toolJson<{
        command: string;
        url: string;
        headers: { Authorization: string };
      }>(
        await callOp(w.handle.client, 'attachments.download', {
          network_id: w.rest.networkId,
          attachment_id: id,
          file_name: 'payload.bin',
        }),
      );

      for (let use = 1; use <= 3; use++) {
        const res = await w.rest.app.inject({
          method: 'GET',
          url: requestPathOf(card.url),
          headers: { ...card.headers, 'accept-encoding': 'identity' },
        });
        assert.equal(res.statusCode, 200, `применение ${use}: ${res.body}`);
        assert.deepEqual(res.rawPayload, content, `применение ${use}: байты равны копии`);
      }
      const exhausted = await w.rest.app.inject({
        method: 'GET',
        url: requestPathOf(card.url),
        headers: { ...card.headers, 'accept-encoding': 'identity' },
      });
      assert.equal(exhausted.statusCode, 401);
      const error = exhausted.json().error as {
        code: string;
        message: string;
        details: { reason?: string };
      };
      assert.equal(error.code, 'UNAUTHORIZED');
      assert.equal(error.details.reason, 'token_exhausted');
      assert.match(error.message, /Request a new command from MCP/, 'подсказка запросить новую команду');
      assert.equal(API_KEY_SHAPE.test(exhausted.body), false, 'ключ API в отказе');

      // Копия на диске не тронута исполнением команды.
      const stored = getAttachment(w.rest.ndb, id);
      assert.ok(stored !== null && stored.file_path !== null);
      assert.deepEqual(fs.readFileSync(stored.file_path), content);
    } finally {
      await closeWorld(w);
    }
  });

  it('attachments.download: URL-вложение и внешний путь — NOT_FOUND no_file, команды нет', async () => {
    const w = await buildWorld();
    const external = createExternalAttachment(w, 'outside-download.txt', 'outside');
    try {
      const urlId = await addUrlAttachment(
        w.handle,
        w.rest.networkId,
        w.rest.homeId,
        'https://example.com/no-file',
      );
      for (const attachmentId of [urlId, external.id]) {
        const res = await callOp(w.handle.client, 'attachments.download', {
          network_id: w.rest.networkId,
          attachment_id: attachmentId,
        });
        assert.equal(res.isError, true, 'команда на несуществующий файл не выдаётся');
        const error = errorOf(toolText(res));
        assert.equal(error.code, 'NOT_FOUND');
        assert.equal(error.details.reason, 'no_file');
        assert.equal(toolText(res).includes('curl '), false, 'в отказе нет команды');
      }
    } finally {
      fs.rmSync(external.dir, { recursive: true, force: true });
      await closeWorld(w);
    }
  });

  it('attachments.upload: multipart-команда, --form-string, ;type и плейсхолдер', async () => {
    const w = await buildWorld();
    try {
      const localFile = 'C:\\tmp dir\\файл "1" \\ a.txt';
      const title = `заголовок 'с' кавычками "и" ;`;
      const description = 'описание\nне должно пройти';
      const res = await callOp(w.handle.client, 'attachments.upload', {
        network_id: w.rest.networkId,
        owner_type: 'thought',
        owner_id: w.rest.homeId,
        local_file: localFile,
        title,
        description: description.slice(0, description.indexOf('\n')),
        mime_type: 'text/plain',
      });
      assert.equal(res.isError, undefined, toolText(res));
      const card = toolJson<{
        command: string;
        method: string;
        url: string;
        headers: { Authorization: string };
        uses_left: number;
        target: { owner_type: string; owner_id: string };
        hint: string;
      }>(res);
      assert.equal(card.method, 'POST');
      assert.equal(card.uses_left, 1);
      assert.deepEqual(card.target, { owner_type: 'thought', owner_id: w.rest.homeId });
      assert.equal(
        card.url,
        `${PUBLIC_BASE_URL}/api/v1/networks/${w.rest.networkId}/thoughts/${w.rest.homeId}/attachments`,
      );
      assert.equal(card.command.includes('\n'), false, 'команда — одна строка');
      assert.equal(API_KEY_SHAPE.test(card.command), false, 'ключ API в команде');
      assert.equal(API_KEY_SHAPE.test(JSON.stringify(card.headers)), false, 'ключ API в headers');
      assert.match(card.headers.Authorization, /^Bearer etn_at_/);

      // Путь внутри формы: обратные слэши удвоены, кавычки экранированы curl,
      // вся форма — в одинарных кавычках POSIX.
      const escapedPath = localFile.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      assert.equal(card.command.includes(`-F 'file=@"${escapedPath}";type=text/plain'`), true);
      // Значения --form-string тоже в одинарных кавычках POSIX: апостроф
      // закрывает кавычку и экранируется (`'` → `'\''`).
      const posix = (value: string): string => value.replace(/'/g, `'\\''`);
      assert.equal(
        card.command.includes(`--form-string 'title=${posix(title)}'`),
        true,
        'title идёт --form-string',
      );
      const descriptionValue = description.slice(0, description.indexOf('\n'));
      assert.equal(
        card.command.includes(`--form-string 'description=${posix(descriptionValue)}'`),
        true,
      );
      assert.equal(card.command.startsWith('curl -sS --fail '), true);
      assert.equal(card.command.includes(w.rest.dataDir), false, 'серверный путь в команде');

      // Без local_file — плейсхолдер и подсказка заменить его.
      const placeholder = toolJson<{ command: string; hint: string }>(
        await callOp(w.handle.client, 'attachments.upload', {
          network_id: w.rest.networkId,
          owner_type: 'thought',
          owner_id: w.rest.homeId,
        }),
      );
      assert.equal(placeholder.command.includes(`-F 'file=@"<LOCAL_FILE>"'`), true);
      assert.equal(placeholder.command.includes(';type='), false, 'без mime_type нет ;type');
      assert.match(placeholder.hint, /Replace <LOCAL_FILE>/);

      // Апостроф в title ломает одинарные кавычки — POSIX-экранирование.
      const apostrophe = toolJson<{ command: string }>(
        await callOp(w.handle.client, 'attachments.upload', {
          network_id: w.rest.networkId,
          owner_type: 'thought',
          owner_id: w.rest.homeId,
          title: "it's",
        }),
      );
      assert.equal(apostrophe.command.includes(`--form-string 'title=it'\\''s'`), true);
    } finally {
      await closeWorld(w);
    }
  });

  it('attachments.upload: инъекция mime_type и управляющие символы — VALIDATION_ERROR до команды', async () => {
    const w = await buildWorld();
    try {
      for (const mimeType of [
        'text/plain;headers=@/etc/passwd',
        'text/plain; charset=utf-8',
        'text/plain"',
        'text/plain\\',
        'text/plain x',
        'text/plain\n',
        'text',
      ]) {
        const res = await callOp(w.handle.client, 'attachments.upload', {
          network_id: w.rest.networkId,
          owner_type: 'thought',
          owner_id: w.rest.homeId,
          local_file: '/tmp/a.txt',
          mime_type: mimeType,
        });
        assert.equal(res.isError, true, `mime_type «${mimeType}» обязан быть отвергнут`);
        const error = errorOf(toolText(res));
        assert.equal(error.code, 'VALIDATION_ERROR');
        assert.equal(error.details.field, 'mime_type');
        assert.equal(toolText(res).includes('curl '), false, 'отказ до сборки команды');
      }

      for (const [field, value] of [
        ['local_file', '/tmp/a\nb.txt'],
        ['title', 'two\nlines'],
        ['description', 'nul\u0000inside'],
      ] as const) {
        const res = await callOp(w.handle.client, 'attachments.upload', {
          network_id: w.rest.networkId,
          owner_type: 'thought',
          owner_id: w.rest.homeId,
          [field]: value,
        });
        assert.equal(res.isError, true, `управляющий символ в ${field} обязан быть отвергнут`);
        const error = errorOf(toolText(res));
        assert.equal(error.code, 'VALIDATION_ERROR');
        assert.equal(error.details.field, field);
      }
    } finally {
      await closeWorld(w);
    }
  });

  it('attachments.upload: исполнение — 201, повтор 401 token_exhausted, вложение видно в списке', async () => {
    const w = await buildWorld();
    try {
      const localDir = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-mcp-upload-'));
      const localFile = path.join(localDir, 'заметка.txt');
      const content = Buffer.from('uploaded from the agent machine', 'utf8');
      fs.writeFileSync(localFile, content);
      try {
        const before = await listAttachmentsOf(w.handle, w.rest.networkId, w.rest.homeId);
        const card = toolJson<{
          command: string;
          url: string;
          headers: { Authorization: string };
          hint: string;
        }>(
          await callOp(w.handle.client, 'attachments.upload', {
            network_id: w.rest.networkId,
            owner_type: 'thought',
            owner_id: w.rest.homeId,
            local_file: localFile,
            title: 'Загрузка через команду',
            mime_type: 'text/plain',
          }),
        );
        // Сервер путь не читает: команда собрана, файл — на машине агента.
        // Путь в форме экранирован (`\`→`\\`, `"`→`\"`) и заключён в
        // одинарные кавычки POSIX; сверка точной формы платформонезависима
        // (на Linux `escapedPath === localFile`, сырой путь в команде есть).
        const escapedPath = localFile.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
        assert.equal(
          card.command.includes(`-F 'file=@"${escapedPath}";type=text/plain'`),
          true,
          'в команде — экранированный путь',
        );
        assert.equal(fs.existsSync(localFile), true);

        const multipart = multipartBody('заметка.txt', content, 'text/plain', {
          title: 'Загрузка через команду',
        });
        const executed = await w.rest.app.inject({
          method: 'POST',
          url: requestPathOf(card.url),
          headers: {
            ...card.headers,
            'content-type': multipart.contentType,
            'accept-encoding': 'identity',
          },
          payload: multipart.payload,
        });
        assert.equal(executed.statusCode, 201, executed.body);
        const created = executed.json().data as { id: string; title: string | null };
        assert.equal(created.title, 'Загрузка через команду');

        const after = await listAttachmentsOf(w.handle, w.rest.networkId, w.rest.homeId);
        assert.equal(after.meta.total, before.meta.total + 1, 'вложение видно в attachments.list');
        assert.equal(after.data.some((item) => item.id === created.id), true);
        assert.equal(API_KEY_SHAPE.test(executed.body), false, 'ключ API в ответе 201');

        // Одноразовый токен: повтор — 401 token_exhausted с подсказкой.
        const repeat = await w.rest.app.inject({
          method: 'POST',
          url: requestPathOf(card.url),
          headers: {
            ...card.headers,
            'content-type': multipart.contentType,
            'accept-encoding': 'identity',
          },
          payload: multipart.payload,
        });
        assert.equal(repeat.statusCode, 401);
        const error = repeat.json().error as {
          code: string;
          message: string;
          details: { reason?: string };
        };
        assert.equal(error.code, 'UNAUTHORIZED');
        assert.equal(error.details.reason, 'token_exhausted');
        assert.match(error.message, /Request a new command from MCP/);
      } finally {
        fs.rmSync(localDir, { recursive: true, force: true });
      }
    } finally {
      await closeWorld(w);
    }
  });
});

describe('обмен файлами вложений: ошибки ядра (df30be9e)', { skip: !nativeAvailable() }, () => {
  it('read-only ключ: attachments.upload → FORBIDDEN read_only_key из ядра', async () => {
    const w = await buildWorld();
    try {
      const ro = generateApiKey();
      w.rest.sys.createApiKey({
        id: randomUUID(),
        userId: w.rest.adminId,
        label: 'mcp-exchange-ro',
        keyHash: hashApiKey(ro.key),
        keyPrefix: ro.keyPrefix,
        readOnly: true,
      });
      const roHandle = await connectMcpClient(w.mcp, ro.key, { publicBaseUrl: PUBLIC_BASE_URL });
      try {
        const res = await callOp(roHandle.client, 'attachments.upload', {
          network_id: w.rest.networkId,
          owner_type: 'thought',
          owner_id: w.rest.homeId,
          local_file: '/tmp/ro.txt',
        });
        assert.equal(res.isError, true);
        const error = errorOf(toolText(res));
        assert.equal(error.code, 'FORBIDDEN');
        assert.equal(error.details.reason, 'read_only_key', 'причина — из ядра, не из requireWritable');
        assert.match(error.message, /read-only API key/, 'текст ядра как есть');
      } finally {
        await roHandle.close();
      }
    } finally {
      await closeWorld(w);
    }
  });

  it('без ETN_PUBLIC_BASE_URL — INTERNAL с details.setting для download и upload', async () => {
    const w = await buildWorld();
    try {
      const id = await addServerFile(
        w.handle,
        w.rest.networkId,
        w.rest.homeId,
        Buffer.from('no base url', 'utf8'),
        'text/plain',
      );
      const bare = await openHandle(w);
      const download = await callOp(bare.client, 'attachments.download', {
        network_id: w.rest.networkId,
        attachment_id: id,
      });
      assert.equal(download.isError, true);
      const downloadError = errorOf(toolText(download));
      assert.equal(downloadError.code, 'INTERNAL');
      assert.equal(downloadError.details.setting, 'ETN_PUBLIC_BASE_URL');
      assert.equal(toolText(download).includes('curl '), false, 'без адреса команда не строится');

      const upload = await callOp(bare.client, 'attachments.upload', {
        network_id: w.rest.networkId,
        owner_type: 'thought',
        owner_id: w.rest.homeId,
      });
      assert.equal(upload.isError, true);
      const uploadError = errorOf(toolText(upload));
      assert.equal(uploadError.code, 'INTERNAL');
      assert.equal(uploadError.details.setting, 'ETN_PUBLIC_BASE_URL');
      assert.equal(toolText(upload).includes('curl '), false);
    } finally {
      await closeWorld(w);
    }
  });

  it('лимит 50 активных токенов ключа — RATE_LIMITED как есть', async () => {
    const w = await buildWorld();
    try {
      const id = await addServerFile(
        w.handle,
        w.rest.networkId,
        w.rest.homeId,
        Buffer.from('rate limited', 'utf8'),
        'text/plain',
      );
      for (let i = 0; i < 50; i++) {
        const ok = await callOp(w.handle.client, 'attachments.download', {
          network_id: w.rest.networkId,
          attachment_id: id,
        });
        assert.equal(ok.isError, undefined, `выпуск ${i + 1}: ${toolText(ok)}`);
      }
      const over = await callOp(w.handle.client, 'attachments.download', {
        network_id: w.rest.networkId,
        attachment_id: id,
      });
      assert.equal(over.isError, true);
      const error = errorOf(toolText(over));
      assert.equal(error.code, 'RATE_LIMITED');
      assert.equal(error.details.limit, 50);
      assert.match(error.message, /Too many active attachment action tokens/);
    } finally {
      await closeWorld(w);
    }
  });

  it('/mcp с токеном etn_at_ — 401 UNAUTHORIZED с details.reason = wrong_action', async () => {
    const w = await buildWorld();
    const seam = await buildSeamApp(w);
    try {
      const res = await seam.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: {
          authorization: `Bearer etn_at_${'a'.repeat(64)}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        payload: {
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'etn-seam-test', version: '0.0.1' },
          },
        },
      });
      assert.equal(res.statusCode, 401, res.body);
      const error = res.json().error as {
        code: string;
        message: string;
        details: { reason?: string };
      };
      assert.equal(error.code, 'UNAUTHORIZED');
      assert.equal(error.details.reason, 'wrong_action', 'тот же reason, что на остальных маршрутах');
      assert.match(error.message, /attachment action token is accepted only/);
      // Текст отказа называет следующий шаг, а не «Invalid API key».
      assert.doesNotMatch(error.message, /Invalid or disabled API key/);
    } finally {
      await seam.close();
      await closeWorld(w);
    }
  });
});
