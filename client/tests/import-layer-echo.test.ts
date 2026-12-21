/**
 * Проброс эха слоя `meta.layer` из REST commit импорта `.etnx` через main
 * в рендерер (задача 423a4288, контракт D техпроекта
 * 6d4161de-1751-4a9a-992d-4042c55c07e1).
 *
 * Сервер добавляет `meta.layer` в мутирующие ответы `/api/v1/networks…`
 * (onSend-хук); `RestClient.importEtnx` обязан читать конверт целиком, а
 * IPC-обработчик `system.importEtnx` — донести эхо до диалога прогресса,
 * чтобы после импорта показать фактический целевой слой.
 */

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import type { ImportSummary } from '@etn/shared';

import { createHandlers, type HandlerDeps } from '../src/main/ipc/handlers.js';
import { RestClient } from '../src/main/net/rest-client.js';

const summary: ImportSummary = {
  thought_types_created: 0,
  thought_types_reused: 0,
  link_types_created: 0,
  link_types_reused: 0,
  properties_created: 0,
  property_definitions_created: 0,
  thoughts_created: 1,
  thoughts_updated: 0,
  thoughts_reused: 0,
  links_created: 0,
  permanent_comments_updated: 0,
  chronological_comments_added: 0,
  property_values_set: 0,
  attachments_imported: 0,
  warnings: [],
  manifest_version: '1.0',
};

const layer = { id: '7942d969-5f4f-48e3-af7c-049636a4d2fc', title: 'Слой X' };

function makeFetch(body: unknown): {
  fetch: typeof fetch;
  calls: Array<{ url: string; init: RequestInit }>;
} {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const bodyText = JSON.stringify(body);
  const fetchStub = ((url: string, init?: RequestInit): Promise<Response> => {
    calls.push({ url, init: init ?? {} });
    const response = {
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: () => Promise.resolve(bodyText),
      json: () => Promise.resolve(body),
    } as unknown as Response;
    return Promise.resolve(response);
  }) as unknown as typeof fetch;
  return { fetch: fetchStub, calls };
}

function makeClient(fetchImpl: typeof fetch): RestClient {
  return new RestClient({
    baseUrl: 'http://localhost:3000',
    getApiKey: async () => 'etn_testkey',
    getClientId: () => '11111111-1111-1111-1111-111111111111',
    clientVersion: '0.15.1',
    fetchImpl,
    random: () => 0,
  });
}

describe('main: эхо слоя meta.layer при импорте .etnx (423a4288)', () => {
  it('RestClient.importEtnx читает meta.layer из конверта ответа commit', async () => {
    const { fetch, calls } = makeFetch({ data: summary, meta: { layer } });
    const client = makeClient(fetch);
    const result = await client.importEtnx('net-1', 'parent-1', 'UEsDBAo=');
    assert.deepEqual(result, { summary, layer });
    assert.equal(calls.length, 1);
    assert.match(
      String(calls[0]!.url),
      /\/api\/v1\/networks\/net-1\/import\/commit$/,
      'вызван маршрут commit',
    );
    const sent = JSON.parse(String(calls[0]!.init.body)) as Record<string, unknown>;
    assert.equal(sent['archive_b64'], 'UEsDBAo=');
    assert.equal(sent['parent_thought_id'], 'parent-1');
  });

  it('RestClient.importEtnx без meta.layer в ответе возвращает layer: null', async () => {
    const { fetch } = makeFetch({ data: summary, meta: {} });
    const client = makeClient(fetch);
    const result = await client.importEtnx('net-1', 'parent-1', 'UEsDBAo=');
    assert.deepEqual(result, { summary, layer: null });
  });

  it('IPC system.importEtnx доводит эхо слоя до рендерера', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'etn-import-echo-'));
    const file = path.join(dir, 'archive.etnx');
    writeFileSync(file, Buffer.from('PK\x03\x04'));
    const fakeRest = {
      importEtnx: async () => ({ summary, layer }),
    };
    const handlers = createHandlers({ getRest: () => fakeRest } as unknown as HandlerDeps);
    const handler = handlers.get('system.importEtnx');
    assert.ok(handler !== undefined, 'обработчик system.importEtnx зарегистрирован');
    try {
      const result = await Promise.resolve(
        handler(['net-1', 'parent-1', file], { signal: new AbortController().signal }),
      );
      assert.deepEqual(result, {
        status: 'ok',
        filename: 'archive.etnx',
        summary,
        layer,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
