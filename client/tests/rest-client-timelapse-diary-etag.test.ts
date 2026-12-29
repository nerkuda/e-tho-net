/**
 * Условный GET подписей полосы дневниковых записей таймлапса: ETag /
 * If-None-Match / 304 (0.18.1, волна 19, задача bf964f1d; серверный контракт
 * `timelapse-diary.get`).
 *
 * Один запрос подписей на сессию просмотра: `RestClient` запоминает ETag
 * вместе с набором подписей в ключе (API-ключ, сеть, слой) и на повторном
 * вызове шлёт `If-None-Match`; 304 без тела возвращает уже загруженный набор
 * (тот же массив). Другой слой, сеть или ключ — отдельный ключ кэша; ответ
 * без ETag не запоминается.
 *
 * Маршрут и заголовки проверяются на уровне `RestClient` с подменённым fetch —
 * как `rest-client-timelapse-etag.test.ts`.
 */

import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

import type { TimelapseDiaryLabel } from '@etn/shared';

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

/** Минимальный набор подписей: одна запись. */
function labels(id: string, displayTitle: string): TimelapseDiaryLabel[] {
  return [
    {
      id,
      displayTitle,
      title: displayTitle,
      valid_from: '2026-09-20T10:00:00.000Z',
      valid_to: '2026-09-20T10:00:00.000Z',
      use_time: false,
    },
  ];
}

const LABELS_A = labels('comment-a', 'Запись A');
const LABELS_B = labels('comment-b', 'Запись B');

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

describe('RestClient: ETag подписей полосы дневниковых записей', () => {
  it('маршрут /timelapse-diary, первый запрос без If-None-Match, повтор шлёт ETag и получает 304', async () => {
    const { fetch, calls } = makeFetch([
      { status: 200, body: { data: LABELS_A }, headers: { etag: '"d1"' } },
      { status: 304 },
    ]);
    const client = makeClient(fetch, async () => 'etn_key1');

    const first = await client.timelapseDiary(NET_A, LAYER_A);
    const second = await client.timelapseDiary(NET_A, LAYER_A);

    assert.equal(calls.length, 2);
    assert.equal(
      calls[0]!.url,
      `http://localhost:3000/api/v1/networks/${NET_A}/timelapse-diary`,
    );
    assert.equal(headerOf(calls[0]!, 'If-None-Match'), null);
    assert.equal(headerOf(calls[1]!, 'If-None-Match'), '"d1"');
    assert.deepEqual(first, LABELS_A);
    assert.equal(second, first, '304 отдаёт тот же загруженный набор, не сбрасывая его');
  });

  it('200 с новым ETag обновляет кэш; следующий запрос шлёт новый ETag', async () => {
    const { fetch, calls } = makeFetch([
      { status: 200, body: { data: LABELS_A }, headers: { etag: '"d1"' } },
      { status: 200, body: { data: LABELS_B }, headers: { etag: '"d2"' } },
      { status: 304 },
    ]);
    const client = makeClient(fetch, async () => 'etn_key1');

    await client.timelapseDiary(NET_A, LAYER_A);
    const updated = await client.timelapseDiary(NET_A, LAYER_A);
    const cached = await client.timelapseDiary(NET_A, LAYER_A);

    assert.equal(calls.length, 3);
    assert.equal(headerOf(calls[1]!, 'If-None-Match'), '"d1"');
    assert.equal(headerOf(calls[2]!, 'If-None-Match'), '"d2"');
    assert.deepEqual(updated, LABELS_B);
    assert.equal(cached, updated);
  });

  it('другой слой — отдельный ключ кэша: чужой ETag не отправляется', async () => {
    const { fetch, calls } = makeFetch([
      { status: 200, body: { data: LABELS_A }, headers: { etag: '"layer-a"' } },
      { status: 200, body: { data: LABELS_B }, headers: { etag: '"layer-b"' } },
    ]);
    const client = makeClient(fetch, async () => 'etn_key1');

    await client.timelapseDiary(NET_A, LAYER_A);
    const otherLayer = await client.timelapseDiary(NET_A, LAYER_B);

    assert.equal(calls.length, 2);
    assert.equal(headerOf(calls[1]!, 'If-None-Match'), null);
    assert.deepEqual(otherLayer, LABELS_B);
  });

  it('другая сеть и другой API-ключ — отдельные ключи кэша', async () => {
    let apiKey = 'etn_key1';
    const { fetch, calls } = makeFetch([
      { status: 200, body: { data: LABELS_A }, headers: { etag: '"net-a"' } },
      { status: 200, body: { data: LABELS_B }, headers: { etag: '"net-b"' } },
      { status: 200, body: { data: LABELS_A }, headers: { etag: '"key2"' } },
    ]);
    const client = makeClient(fetch, async () => apiKey);

    await client.timelapseDiary(NET_A, LAYER_A);
    await client.timelapseDiary(NET_B, LAYER_A);
    apiKey = 'etn_key2';
    await client.timelapseDiary(NET_A, LAYER_A);

    assert.equal(calls.length, 3);
    assert.equal(
      calls[1]!.url,
      `http://localhost:3000/api/v1/networks/${NET_B}/timelapse-diary`,
    );
    assert.equal(headerOf(calls[1]!, 'If-None-Match'), null);
    assert.equal(headerOf(calls[2]!, 'If-None-Match'), null);
  });

  it('ответ без ETag не запоминается: следующий запрос идёт без условия', async () => {
    const { fetch, calls } = makeFetch([
      { status: 200, body: { data: LABELS_A } },
      { status: 200, body: { data: LABELS_A } },
    ]);
    const client = makeClient(fetch, async () => 'etn_key1');

    await client.timelapseDiary(NET_A, LAYER_A);
    await client.timelapseDiary(NET_A, LAYER_A);

    assert.equal(calls.length, 2);
    assert.equal(headerOf(calls[1]!, 'If-None-Match'), null);
  });
});
