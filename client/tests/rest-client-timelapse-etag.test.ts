/**
 * Условный GET метаданных истории таймлапса: ETag / If-None-Match / 304
 * (0.18.1, задача 17938f0d; контракт 31f2bcdc, задача сервера 3ebe4827).
 *
 * Повторное открытие вида не тянет тяжёлый снимок заново, если на сервере он
 * не изменился: `RestClient` запоминает ETag ответа вместе со снимком в ключе
 * (API-ключ, сеть, слой) и на повторном вызове шлёт `If-None-Match`. Ответ
 * 304 без тела не ошибка — возвращается уже загруженный снимок. Смена слоя,
 * ключа или поколения данных меняет ETag на сервере: приходит 200 с новым
 * снимком и обновляет запись кэша.
 *
 * Маршрут и заголовки проверяются на уровне `RestClient` с подменённым fetch —
 * как в `rest-client-wallpaper.test.ts`.
 */

import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

import type { TimelapseHistory } from '@etn/shared';

import { RestClient } from '../src/main/net/rest-client.js';

interface FetchCall {
  url: string;
  init: RequestInit;
}

interface CannedResponse {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

const NET_A = '11111111-1111-1111-1111-111111111111';
const NET_B = '44444444-4444-4444-4444-444444444444';
const LAYER_A = '22222222-2222-2222-2222-222222222222';
const LAYER_B = '33333333-3333-3333-3333-333333333333';

/** Минимальный снимок истории: одна мысль. */
function snapshot(thoughtId: string): TimelapseHistory {
  return {
    thoughts: [[thoughtId, 1_000, 1_000, 1_000, true, false]],
    links: [],
    diary: [],
  };
}

const SNAPSHOT_A = snapshot('thought-a');
const SNAPSHOT_B = snapshot('thought-b');

/** Подменённый `fetch`, отдающий заготовленные ответы по очереди. */
function makeFetch(responses: CannedResponse[]): { fetch: typeof fetch; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  let cursor = 0;
  const fetchStub = mock.fn((url: string, init?: RequestInit): Promise<Response> => {
    calls.push({ url, init: init ?? {} });
    const canned = responses[Math.min(cursor, responses.length - 1)];
    if (canned === undefined) throw new Error('makeFetch: responses must not be empty');
    cursor++;
    const text = canned.body === undefined ? '' : JSON.stringify(canned.body);
    const response = {
      ok: canned.status >= 200 && canned.status < 300,
      status: canned.status,
      headers: new Headers({ 'content-type': 'application/json', ...(canned.headers ?? {}) }),
      text: () => Promise.resolve(text),
    } as unknown as Response;
    return Promise.resolve(response);
  }) as unknown as typeof fetch;
  return { fetch: fetchStub, calls };
}

function makeClient(fetchImpl: typeof fetch, getApiKey: () => Promise<string>): RestClient {
  return new RestClient({
    baseUrl: 'http://localhost:3000',
    getApiKey,
    getClientId: () => '11111111-1111-1111-1111-111111111111',
    clientVersion: '0.18.1',
    fetchImpl,
    random: () => 0,
  });
}

function headerOf(call: FetchCall, name: string): string | null {
  return new Headers(call.init.headers as HeadersInit).get(name);
}

describe('RestClient: ETag истории таймлапса', () => {
  it('первый запрос идёт без If-None-Match, ETag ответа запоминается', async () => {
    const { fetch, calls } = makeFetch([
      { status: 200, body: { data: SNAPSHOT_A }, headers: { etag: '"v1"' } },
    ]);
    const client = makeClient(fetch, async () => 'etn_key1');

    const result = await client.timelapseHistory(NET_A, LAYER_A);

    assert.equal(calls.length, 1);
    assert.equal(
      calls[0]!.url,
      `http://localhost:3000/api/v1/networks/${NET_A}/timelapse-history`,
    );
    assert.equal(headerOf(calls[0]!, 'If-None-Match'), null);
    assert.deepEqual(result, SNAPSHOT_A);
  });

  it('повторный запрос шлёт If-None-Match, а 304 возвращает уже загруженный снимок', async () => {
    const { fetch, calls } = makeFetch([
      { status: 200, body: { data: SNAPSHOT_A }, headers: { etag: '"v1"' } },
      { status: 304 },
    ]);
    const client = makeClient(fetch, async () => 'etn_key1');

    const first = await client.timelapseHistory(NET_A, LAYER_A);
    const second = await client.timelapseHistory(NET_A, LAYER_A);

    assert.equal(calls.length, 2);
    assert.equal(headerOf(calls[1]!, 'If-None-Match'), '"v1"');
    assert.deepEqual(second, SNAPSHOT_A);
    assert.equal(second, first, '304 отдаёт тот же загруженный снимок, не сбрасывая его');
  });

  it('200 с новым ETag обновляет кэш и возвращает новый снимок; следующий запрос шлёт новый ETag', async () => {
    const { fetch, calls } = makeFetch([
      { status: 200, body: { data: SNAPSHOT_A }, headers: { etag: '"v1"' } },
      { status: 200, body: { data: SNAPSHOT_B }, headers: { etag: '"v2"' } },
      { status: 304 },
    ]);
    const client = makeClient(fetch, async () => 'etn_key1');

    await client.timelapseHistory(NET_A, LAYER_A);
    const updated = await client.timelapseHistory(NET_A, LAYER_A);
    const cached = await client.timelapseHistory(NET_A, LAYER_A);

    assert.equal(calls.length, 3);
    assert.equal(headerOf(calls[1]!, 'If-None-Match'), '"v1"');
    assert.equal(headerOf(calls[2]!, 'If-None-Match'), '"v2"');
    assert.deepEqual(updated, SNAPSHOT_B);
    assert.equal(cached, updated);
  });

  it('другой слой — отдельный ключ кэша: чужой ETag не отправляется', async () => {
    const { fetch, calls } = makeFetch([
      { status: 200, body: { data: SNAPSHOT_A }, headers: { etag: '"layer-a"' } },
      { status: 200, body: { data: SNAPSHOT_B }, headers: { etag: '"layer-b"' } },
    ]);
    const client = makeClient(fetch, async () => 'etn_key1');

    await client.timelapseHistory(NET_A, LAYER_A);
    const otherLayer = await client.timelapseHistory(NET_A, LAYER_B);

    assert.equal(calls.length, 2);
    assert.equal(headerOf(calls[1]!, 'If-None-Match'), null);
    assert.deepEqual(otherLayer, SNAPSHOT_B);
  });

  it('другая сеть — отдельный ключ кэша: чужой ETag не отправляется', async () => {
    const { fetch, calls } = makeFetch([
      { status: 200, body: { data: SNAPSHOT_A }, headers: { etag: '"net-a"' } },
      { status: 200, body: { data: SNAPSHOT_B }, headers: { etag: '"net-b"' } },
    ]);
    const client = makeClient(fetch, async () => 'etn_key1');

    await client.timelapseHistory(NET_A, LAYER_A);
    const otherNet = await client.timelapseHistory(NET_B, LAYER_A);

    assert.equal(calls.length, 2);
    assert.equal(
      calls[1]!.url,
      `http://localhost:3000/api/v1/networks/${NET_B}/timelapse-history`,
    );
    assert.equal(headerOf(calls[1]!, 'If-None-Match'), null);
    assert.deepEqual(otherNet, SNAPSHOT_B);
  });

  it('другой API-ключ — отдельный ключ кэша: старый ETag не отправляется', async () => {
    let apiKey = 'etn_key1';
    const { fetch, calls } = makeFetch([
      { status: 200, body: { data: SNAPSHOT_A }, headers: { etag: '"key1"' } },
      { status: 200, body: { data: SNAPSHOT_B }, headers: { etag: '"key2"' } },
    ]);
    const client = makeClient(fetch, async () => apiKey);

    await client.timelapseHistory(NET_A, LAYER_A);
    apiKey = 'etn_key2';
    const rotated = await client.timelapseHistory(NET_A, LAYER_A);

    assert.equal(calls.length, 2);
    assert.equal(headerOf(calls[1]!, 'If-None-Match'), null);
    assert.deepEqual(rotated, SNAPSHOT_B);
  });

  it('ответ без ETag не запоминается: следующий запрос идёт без условия', async () => {
    const { fetch, calls } = makeFetch([
      { status: 200, body: { data: SNAPSHOT_A } },
      { status: 200, body: { data: SNAPSHOT_A } },
    ]);
    const client = makeClient(fetch, async () => 'etn_key1');

    await client.timelapseHistory(NET_A, LAYER_A);
    await client.timelapseHistory(NET_A, LAYER_A);

    assert.equal(calls.length, 2);
    assert.equal(headerOf(calls[1]!, 'If-None-Match'), null);
  });
});
