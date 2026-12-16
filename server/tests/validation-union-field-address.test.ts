/**
 * Адрес отказа union-поля в контрактах REST/MCP (ошибка 4cc50cf8, версия 0.17.2).
 *
 * Симптом до фикса: значение свойства `{}` в `etn.thoughts.write` давало
 * `ETN error [VALIDATION_ERROR]:  must be a string.` с `Details: {"field":""}` —
 * ни путь, ни ключ не названы, в батче до 50 элементов нечего исправлять.
 *
 * Корень — `firstIssue` (`server/src/contracts.ts`): для `invalid_union` он
 * спускался к первому issue первой ветви, но пути ветвей в zod 4 ОТНОСИТЕЛЬНЫ
 * значению union, и путь самого union-issue (`thoughts.0.properties.<ключ>`)
 * терялся. `issueKey('', issue)` с пустым путём возвращал пустую строку.
 *
 * Этот файл закрывает класс целиком — все union-поля контрактов REST и MCP:
 *  - `PropertyValueSchema` в `etn.thoughts.write` (`properties` мысли и ребра
 *    `links[]`, `server/src/mcp/tools/properties.ts` / `bundles.ts`);
 *  - `ImportSourceSchema` (`etn.import.dry_run` / `etn.import.subgraph`);
 *  - discriminated union (`ops[]` у `etn.comments.edit`, `views[]` у
 *    `etn.custom_views.write`) — на HEAD с неизвестным дискриминатором zod
 *    отдаёт `invalid_union` с `errors: []`, и спуск `firstIssue` зацикливался
 *    (запрос не возвращался; доказано shell-таймаутом в отчёте ошибки);
 *  - `synonyms` REST-тел создания и правки мысли (`RestThoughtCreateBody` /
 *    `RestThoughtUpdateBody`);
 *  - `PropertyValueSchema` REST-карты `rest:properties.put` (`value`).
 *
 * `QUERY_PROPERTY_VALUE` в отборах `properties[]` проверен прогоном: union
 * НЕ проваливается (`{}` проходит схему как presence-форма), отказ даёт
 * custom-подсказка с явным перечнем форм — её поведение карточка требует не
 * менять (строка аудита — «не применимо», хроно ошибки).
 *
 * Механика путей ветвей закреплена тестом на используемой версии zod: при
 * обновлении библиотеки тест обязан упасть и заставить перепроверить спуск.
 *
 * Остаток класса (ошибка d4d04c3b, версия 0.17.2):
 *  - `details.allowed` при провале литерала union собирается по ВСЕМ ветвям
 *    на том же относительном пути (раньше — значения первой ветви:
 *    `source: {}` давал `allowed: ["etnx_file"]` вместо пары литералов);
 *  - форма ветви-массива описывается типом элементов (`an array of numbers`),
 *    а не всегда `an array of strings`; проверка — на схеме-примере внутри
 *    теста, потому что в текущих контрактах нестроковых массивов в union нет.
 *
 * Tie-break ветвей union при равной глубине провала (коммит `bc887ad9`, ошибка
 * bda0be1a): побеждает единственная ветвь без issue на общем литеральном пути,
 * но только если литерал объявлен минимум в двух ветвях-кандидатах. В контрактах
 * продукта объектные ветви с общим литералом-дискриминатором есть только у
 * `ImportSourceSchema`, и остальные правила условия на ней не проверяются, —
 * поэтому они удержаны схемами-примерами в отдельном `describe` в конце файла.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { z } from 'zod';

import { defineContract, mcpValidationError } from '../src/contracts.js';
import {
  buildMcpContext,
  closeMcpContext,
  connectMcpClient,
  toolText,
} from './mcp-helpers.js';
import { authHeaders, buildRestContext, closeRestContext } from './rest-helpers.js';
/** Код и сообщение канонического MCP-текста `ETN error [CODE]: message`. */
function mcpErrorParts(text: string): { code: string; message: string } {
  const match = /^ETN error \[([A-Z_]+)\]: (.*)$/s.exec(text);
  assert.ok(match !== null, `ожидался канонический MCP-текст ошибки: ${text}`);
  return { code: match[1]!, message: match[2]!.split('\nDetails:')[0]! };
}

/** `details` из текста ошибки MCP (`…\nDetails: {...}`); нет строки — undefined. */
function mcpErrorDetails(text: string): Record<string, unknown> | undefined {
  const match = /\nDetails: ([\s\S]+)$/.exec(text);
  return match === null
    ? undefined
    : (JSON.parse(match[1]!) as Record<string, unknown>);
}

/** Поля, которые реально видит агент в отказе MCP-инструмента. */
function mcpRejection(text: string): {
  code: string;
  message: string;
  details: Record<string, unknown> | undefined;
} {
  return { ...mcpErrorParts(text), details: mcpErrorDetails(text) };
}

describe('механика путей ветвей union в zod (закрепление поведения библиотеки)', () => {
  it('union-issue адресует поле, issue ветвей — относительно значения union', () => {
    const schema = z.object({
      a: z.union([z.string(), z.array(z.string()), z.null()]),
      nested: z.object({ p: z.record(z.string(), z.union([z.string(), z.number()])) }),
    });
    const failed = schema.safeParse({ a: {}, nested: { p: { x: {} } } });
    assert.equal(failed.success, false);
    const issues = failed.error!.issues as unknown as Array<{
      code: string;
      path: Array<string | number>;
      errors?: Array<Array<{ path?: Array<string | number> }>>;
    }>;

    const byPath = (path: string): (typeof issues)[number] => {
      const found = issues.find((issue) => issue.path.join('.') === path);
      assert.ok(found !== undefined, `нет issue с путём ${path}: ${JSON.stringify(issues)}`);
      return found;
    };

    // Поле верхнего уровня: адрес в union-issue, ветви — с пустым путём
    // (значение не подошло ни одной форме ЦЕЛИКОМ).
    const top = byPath('a');
    assert.equal(top.code, 'invalid_union');
    assert.deepEqual(
      top.errors!.map((branch) => branch[0]!.path),
      [[], [], []],
    );

    // union внутри record: адрес union-issue — полный путь до значения
    // (`nested.p.x`), ветви по-прежнему с пустым относительным путём.
    const inRecord = byPath('nested.p.x');
    assert.equal(inRecord.code, 'invalid_union');
    assert.deepEqual(
      inRecord.errors!.map((branch) => branch[0]!.path),
      [[], []],
    );
  });

  it('discriminated union без совпавшей ветви: errors пуст, адрес — у дискриминатора', () => {
    const schema = z.discriminatedUnion('op', [
      z.object({ op: z.literal('append'), text: z.string() }),
      z.object({ op: z.literal('prepend'), text: z.string() }),
    ]);
    const failed = z.object({ ops: z.array(schema) }).safeParse({ ops: [{ op: 'nope' }] });
    assert.equal(failed.success, false);
    const issue = failed.error!.issues[0] as unknown as {
      code: string;
      path: Array<string | number>;
      errors?: unknown[];
      options?: unknown[];
    };
    assert.equal(issue.code, 'invalid_union');
    assert.deepEqual(issue.path, ['ops', 0, 'op']);
    assert.deepEqual(issue.errors, [], 'zod 4 не подставляет ветви — спуск невозможен');
    assert.deepEqual(issue.options, ['append', 'prepend']);
  });
});

describe('адрес отказа union-поля: полный путь в details.field', () => {
  it('etn.thoughts.write: properties элемента батча — путь до ключа свойства', async () => {
    const ctx = await buildMcpContext();
    const handle = await connectMcpClient(ctx, ctx.adminKey);
    try {
      const res = await handle.client.callTool({
        name: 'etn.thoughts.write',
        arguments: {
          network_id: ctx.networkId,
          thoughts: [
            { ref: 'a', thought: { title: 'union probe' }, properties: { Родители: {} } },
          ],
        },
      });
      assert.equal(res.isError, true);
      const rejection = mcpRejection(toolText(res));
      assert.equal(rejection.code, 'VALIDATION_ERROR');
      assert.deepEqual(rejection.details, { field: 'thoughts.0.properties.Родители' });
    } finally {
      await handle.close();
      await closeMcpContext(ctx);
    }
  });

  it('etn.thoughts.write: неверный элемент массива значения адресуется индексом', async () => {
    const ctx = await buildMcpContext();
    const handle = await connectMcpClient(ctx, ctx.adminKey);
    try {
      const res = await handle.client.callTool({
        name: 'etn.thoughts.write',
        arguments: {
          network_id: ctx.networkId,
          thoughts: [
            { ref: 'b', thought: { title: 'union probe 2' }, properties: { Родители: [{}] } },
          ],
        },
      });
      assert.equal(res.isError, true);
      const rejection = mcpRejection(toolText(res));
      assert.deepEqual(rejection.details, { field: 'thoughts.0.properties.Родители.0' });
      assert.equal(rejection.message, 'thoughts.0.properties.Родители.0 must be a string.');
    } finally {
      await handle.close();
      await closeMcpContext(ctx);
    }
  });

  it('etn.thoughts.write: снятый links[] отвергается, details.fields называет поле (0.17.2)', async () => {
    const ctx = await buildMcpContext();
    const handle = await connectMcpClient(ctx, ctx.adminKey);
    try {
      // Задача b6c867d4: поле `links[]` снято с инструмента — связь ставится
      // значением свойства-связи. Строгая схема обязана назвать его в
      // машинном `details.fields` (не `field`: адреса у неизвестного ключа нет).
      const res = await handle.client.callTool({
        name: 'etn.thoughts.write',
        arguments: {
          network_id: ctx.networkId,
          thoughts: [
            {
              ref: 'c',
              thought: { title: 'union probe 3' },
              links: [
                { direction: 'parent', target_id: ctx.homeId, properties: { Родство: {} } },
              ],
            },
          ],
        },
      });
      assert.equal(res.isError, true);
      const rejection = mcpRejection(toolText(res));
      assert.deepEqual(rejection.details?.['fields'], ['links']);
      assert.equal(rejection.details?.['field'], undefined);
    } finally {
      await handle.close();
      await closeMcpContext(ctx);
    }
  });

  it('etn.import.dry_run: ImportSourceSchema — источник и его поле адресованы', async () => {
    const ctx = await buildMcpContext();
    const handle = await connectMcpClient(ctx, ctx.adminKey);
    try {
      // Значение не объект: отказ относится к самому union-полю.
      const scalar = await handle.client.callTool({
        name: 'etn.import.dry_run',
        arguments: { network_id: ctx.networkId, source: 5 },
      });
      assert.equal(scalar.isError, true);
      assert.deepEqual(mcpRejection(toolText(scalar)).details, { field: 'source' });

      // Объект без полей: провал относится к первому полю ветви, но адрес
      // обязан включать `source` (до фикса был `kind` — несуществующее поле).
      const empty = await handle.client.callTool({
        name: 'etn.import.dry_run',
        arguments: { network_id: ctx.networkId, source: {} },
      });
      assert.equal(empty.isError, true);
      const emptyRejection = mcpRejection(toolText(empty));
      assert.equal(emptyRejection.details?.['field'], 'source.kind');

      // Поле отсутствует: путь нужен и для определения «обязателен».
      const missing = await handle.client.callTool({
        name: 'etn.import.dry_run',
        arguments: { network_id: ctx.networkId },
      });
      assert.equal(missing.isError, true);
      const missingRejection = mcpRejection(toolText(missing));
      assert.deepEqual(missingRejection.details, { field: 'source' });
      assert.equal(missingRejection.message, 'source is required.');
    } finally {
      await handle.close();
      await closeMcpContext(ctx);
    }
  });

  it('etn.import.dry_run/subgraph: allowed — литералы всех ветвей без дублей (d4d04c3b)', async () => {
    const ctx = await buildMcpContext();
    const handle = await connectMcpClient(ctx, ctx.adminKey);
    try {
      // Обе ветви ImportSourceSchema — литералы `kind` на одном относительном
      // пути; машинный перечень обязан включать оба, а не только первый.
      const empty = await handle.client.callTool({
        name: 'etn.import.dry_run',
        arguments: { network_id: ctx.networkId, source: {} },
      });
      assert.equal(empty.isError, true);
      const emptyRejection = mcpRejection(toolText(empty));
      assert.equal(emptyRejection.message, 'Invalid source.kind.');
      assert.deepEqual(emptyRejection.details, {
        field: 'source.kind',
        allowed: ['etnx_file', 'etnx_base64'],
      });

      // Неизвестный дискриминатор — тот же перечень и то же сообщение.
      const unknown = await handle.client.callTool({
        name: 'etn.import.dry_run',
        arguments: { network_id: ctx.networkId, source: { kind: 'nope' } },
      });
      assert.equal(unknown.isError, true);
      assert.deepEqual(mcpRejection(toolText(unknown)).details, {
        field: 'source.kind',
        allowed: ['etnx_file', 'etnx_base64'],
      });

      // Вторая операция с той же схемой — паритет.
      const subgraph = await handle.client.callTool({
        name: 'etn.import.subgraph',
        arguments: { network_id: ctx.networkId, source: {}, confirm: true },
      });
      assert.equal(subgraph.isError, true);
      assert.deepEqual(mcpRejection(toolText(subgraph)).details, {
        field: 'source.kind',
        allowed: ['etnx_file', 'etnx_base64'],
      });
    } finally {
      await handle.close();
      await closeMcpContext(ctx);
    }
  });

  it('etn.import.dry_run/subgraph: литерал kind совпал со второй ветвью — адрес её поля (bda0be1a)', async () => {
    const ctx = await buildMcpContext();
    const handle = await connectMcpClient(ctx, ctx.adminKey);
    try {
      // `kind: 'etnx_base64'` допустим для второй ветви: её литерал совпал,
      // и отказ обязан адресовать недостающее поле этой ветви, а не литерал,
      // который совпал с другой ветвью.
      const missing = await handle.client.callTool({
        name: 'etn.import.dry_run',
        arguments: { network_id: ctx.networkId, source: { kind: 'etnx_base64' } },
      });
      assert.equal(missing.isError, true);
      const missingRejection = mcpRejection(toolText(missing));
      assert.equal(missingRejection.message, 'source.content_base64 is required.');
      assert.deepEqual(missingRejection.details, { field: 'source.content_base64' });

      // Вторая операция с той же схемой — паритет.
      const subgraph = await handle.client.callTool({
        name: 'etn.import.subgraph',
        arguments: {
          network_id: ctx.networkId,
          source: { kind: 'etnx_base64' },
          confirm: true,
        },
      });
      assert.equal(subgraph.isError, true);
      assert.deepEqual(mcpRejection(toolText(subgraph)).details, {
        field: 'source.content_base64',
      });

      // Неверный тип поля совпавшей ветви — тоже фактическая причина провала.
      const wrongType = await handle.client.callTool({
        name: 'etn.import.dry_run',
        arguments: {
          network_id: ctx.networkId,
          source: { kind: 'etnx_base64', content_base64: 5 },
        },
      });
      assert.equal(wrongType.isError, true);
      const wrongTypeRejection = mcpRejection(toolText(wrongType));
      assert.equal(wrongTypeRejection.message, 'source.content_base64 must be a string.');
      assert.deepEqual(wrongTypeRejection.details, { field: 'source.content_base64' });

      // Литерал первой ветви совпал — адрес её поля прежний.
      const file = await handle.client.callTool({
        name: 'etn.import.dry_run',
        arguments: { network_id: ctx.networkId, source: { kind: 'etnx_file' } },
      });
      assert.equal(file.isError, true);
      const fileRejection = mcpRejection(toolText(file));
      assert.equal(fileRejection.message, 'source.path is required.');
      assert.deepEqual(fileRejection.details, { field: 'source.path' });
    } finally {
      await handle.close();
      await closeMcpContext(ctx);
    }
  });

  it('union литералов: allowed — значения всех ветвей, без дублей (схема-пример)', () => {
    const contract = defineContract(
      'probe:union-literals',
      z.object({ v: z.union([z.literal('a'), z.literal('b'), z.literal('a')]) }),
      {},
    );
    const err = mcpValidationError(contract, { v: {} });
    assert.ok(err !== null, 'ожидался отказ валидации');
    assert.equal(err.message, 'v must be "a" or "b" (received object).');
    assert.deepEqual(err.details, { field: 'v', allowed: ['a', 'b'] });
  });

  it('discriminated union: неизвестный дискриминатор возвращает адрес, а не зависает', async () => {
    const ctx = await buildMcpContext();
    const handle = await connectMcpClient(ctx, ctx.adminKey);
    try {
      // На HEAD первый вызов зацикливал `firstIssue` (errors: []) — процесса
      // не дождаться; shell-таймаут красной фазы зафиксирован в отчёте.
      const edit = await handle.client.callTool({
        name: 'etn.comments.edit',
        arguments: {
          network_id: ctx.networkId,
          thought_id: ctx.homeId,
          ops: [{ op: 'nope', text: 'x' }],
        },
      });
      assert.equal(edit.isError, true);
      const editRejection = mcpRejection(toolText(edit));
      assert.equal(editRejection.details?.['field'], 'ops.0.op');
      assert.deepEqual(editRejection.details?.['allowed'], [
        'append',
        'prepend',
        'replace_section',
        'delete_section',
      ]);

      const views = await handle.client.callTool({
        name: 'etn.custom_views.write',
        arguments: {
          network_id: ctx.networkId,
          thought_id: ctx.homeId,
          views: [{ action: 'nope', name: 'probe', definition: '{}' }],
        },
      });
      assert.equal(views.isError, true);
      const viewsRejection = mcpRejection(toolText(views));
      assert.equal(viewsRejection.details?.['field'], 'views.0.action');
      assert.deepEqual(viewsRejection.details?.['allowed'], ['create', 'update', 'delete']);
    } finally {
      await handle.close();
      await closeMcpContext(ctx);
    }
  });

  it('прочие ошибки валидации не меняются: custom-подсказка, details.fields, side', async () => {
    const ctx = await buildMcpContext();
    const handle = await connectMcpClient(ctx, ctx.adminKey);
    try {
      // Custom-подсказка элемента батча — без Details, как и была.
      const empty = await handle.client.callTool({
        name: 'etn.thoughts.write',
        arguments: { network_id: ctx.networkId, thoughts: [{}] },
      });
      assert.equal(empty.isError, true);
      assert.equal(
        mcpErrorParts(toolText(empty)).message,
        'each batch item must set exactly one of thought_id or thought: neither was given',
      );
      assert.equal(mcpErrorDetails(toolText(empty)), undefined);

      // Неизвестный ключ — details.fields (машинный список), не field.
      const unknownKey = await handle.client.callTool({
        name: 'etn.layers.list',
        arguments: { network_id: ctx.networkId, zzz: 1 },
      });
      assert.equal(unknownKey.isError, true);
      assert.deepEqual(mcpRejection(toolText(unknownKey)).details?.['fields'], ['zzz']);

      // `side` — по-прежнему details.field = 'side'.
      const side = await handle.client.callTool({
        name: 'etn.properties.add',
        arguments: {
          network_id: ctx.networkId,
          owner_type: 'thought',
          owner_id: ctx.homeId,
          key: 'Родители',
          value: ctx.homeId,
          side: 'nope',
        },
      });
      assert.equal(side.isError, true);
      const sideRejection = mcpRejection(toolText(side));
      assert.equal(sideRejection.details?.['field'], 'side');
      assert.deepEqual(sideRejection.details?.['allowed'], ['source', 'target']);
    } finally {
      await handle.close();
      await closeMcpContext(ctx);
    }
  });
});

describe('сообщение отказа union-поля: полученный тип и допустимые формы', () => {
  it('etn.thoughts.write: объект вместо значения свойства — формы и тип', async () => {
    const ctx = await buildMcpContext();
    const handle = await connectMcpClient(ctx, ctx.adminKey);
    try {
      const res = await handle.client.callTool({
        name: 'etn.thoughts.write',
        arguments: {
          network_id: ctx.networkId,
          thoughts: [
            { ref: 'a', thought: { title: 'union probe' }, properties: { Родители: {} } },
          ],
        },
      });
      assert.equal(res.isError, true);
      const rejection = mcpRejection(toolText(res));
      assert.equal(
        rejection.message,
        'thoughts.0.properties.Родители must be a string, number, boolean, ' +
          'array of strings or null (received object).',
      );
    } finally {
      await handle.close();
      await closeMcpContext(ctx);
    }
  });

  it('REST PATCH/POST /thoughts: synonyms — строка или массив строк, тип полученного', async () => {
    const ctx = await buildRestContext();
    try {
      const create = await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/networks/${ctx.networkId}/thoughts`,
        headers: authHeaders(ctx),
        payload: { title: 'union rest', synonyms: {} },
      });
      assert.equal(create.statusCode, 422);
      const createError = (create.json() as {
        error: { code: string; message: string; details?: Record<string, unknown> };
      }).error;
      assert.equal(createError.code, 'VALIDATION_ERROR');
      assert.deepEqual(createError.details, { field: 'synonyms' });
      assert.equal(
        createError.message,
        'synonyms must be a string or an array of strings (received object).',
      );

      const update = await ctx.app.inject({
        method: 'PATCH',
        url: `/api/v1/networks/${ctx.networkId}/thoughts/${ctx.homeId}`,
        headers: authHeaders(ctx),
        payload: { synonyms: {} },
      });
      assert.equal(update.statusCode, 422);
      const updateError = (update.json() as {
        error: { code: string; message: string; details?: Record<string, unknown> };
      }).error;
      assert.equal(updateError.message, createError.message, 'паритет создания и правки');
      assert.deepEqual(updateError.details, createError.details);

      // Массив с неверным элементом: путь до элемента, тип элемента.
      const badElement = await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/networks/${ctx.networkId}/thoughts`,
        headers: authHeaders(ctx),
        payload: { title: 'union rest', synonyms: [1] },
      });
      assert.equal(badElement.statusCode, 422);
      const badElementError = (badElement.json() as {
        error: { message: string; details?: Record<string, unknown> };
      }).error;
      assert.deepEqual(badElementError.details, { field: 'synonyms.0' });
      assert.equal(badElementError.message, 'synonyms.0 must be a string.');
    } finally {
      await closeRestContext(ctx);
    }
  });

  it('REST PUT /thoughts/:id/properties/:key: value — формы PropertyValueSchema', async () => {
    const ctx = await buildRestContext();
    try {
      const invalid = await ctx.app.inject({
        method: 'PUT',
        url: `/api/v1/networks/${ctx.networkId}/thoughts/${ctx.homeId}/properties/probe_key`,
        headers: authHeaders(ctx),
        payload: { value: {} },
      });
      assert.equal(invalid.statusCode, 422);
      const invalidError = (invalid.json() as {
        error: { code: string; message: string; details?: Record<string, unknown> };
      }).error;
      assert.equal(invalidError.code, 'VALIDATION_ERROR');
      assert.deepEqual(invalidError.details, { field: 'value' });
      assert.equal(
        invalidError.message,
        'value must be a string, number, boolean, array of strings or null ' +
          '(received object).',
      );

      // Массив с неверным элементом — адрес до элемента.
      const badElement = await ctx.app.inject({
        method: 'PUT',
        url: `/api/v1/networks/${ctx.networkId}/thoughts/${ctx.homeId}/properties/probe_key`,
        headers: authHeaders(ctx),
        payload: { value: [1] },
      });
      assert.equal(badElement.statusCode, 422);
      const badElementError = (badElement.json() as {
        error: { message: string; details?: Record<string, unknown> };
      }).error;
      assert.deepEqual(badElementError.details, { field: 'value.0' });
      assert.equal(badElementError.message, 'value.0 must be a string.');

      // Отсутствие значения — прежнее сообщение обязательности (не меняется).
      const missing = await ctx.app.inject({
        method: 'PUT',
        url: `/api/v1/networks/${ctx.networkId}/thoughts/${ctx.homeId}/properties/probe_key`,
        headers: authHeaders(ctx),
        payload: {},
      });
      assert.equal(missing.statusCode, 422);
      const missingError = (missing.json() as {
        error: { message: string; details?: Record<string, unknown> };
      }).error;
      assert.deepEqual(missingError.details, { field: 'value' });
      assert.equal(missingError.message, 'The value field is required.');
    } finally {
      await closeRestContext(ctx);
    }
  });

  it('QUERY_PROPERTY_VALUE: отказ даёт custom-подсказку с формами (не меняется)', async () => {
    const ctx = await buildMcpContext();
    const handle = await connectMcpClient(ctx, ctx.adminKey);
    try {
      // `{}` проходит permissive-схему как presence-форма; отказ даёт refine
      // с явным перечнем форм — сообщение custom-подсказки карточка требует
      // не менять (строка аудита «не применимо»).
      const res = await handle.client.callTool({
        name: 'etn.thoughts.query',
        arguments: {
          network_id: ctx.networkId,
          properties: [{ property: 'foo', operator: 'eq', value: {} }],
        },
      });
      assert.equal(res.isError, true);
      assert.equal(
        mcpErrorParts(toolText(res)).message,
        'value must be a string, number, boolean or a non-empty array of strings.',
      );
    } finally {
      await handle.close();
      await closeMcpContext(ctx);
    }
  });

  it('схема-пример: ветвь-массив чисел — форма по типу элементов (d4d04c3b)', () => {
    const contract = defineContract(
      'probe:union-array-numbers',
      z.object({ v: z.union([z.array(z.number()), z.string()]) }),
      {},
    );

    // Значение не подошло ни одной ветви: форма массива — по элементу.
    const asObject = mcpValidationError(contract, { v: {} });
    assert.ok(asObject !== null, 'ожидался отказ валидации');
    assert.equal(asObject.message, 'v must be an array of numbers or a string (received object).');
    assert.deepEqual(asObject.details, { field: 'v' });

    const asNumber = mcpValidationError(contract, { v: 5 });
    assert.ok(asNumber !== null);
    assert.equal(asNumber.message, 'v must be an array of numbers or a string (received number).');

    // Адрес и сообщение отказа ЭЛЕМЕНТА массива не меняются: форма ветви
    // участвует только в сообщении «не подошла ни одна форма».
    const element = mcpValidationError(contract, { v: ['a'] });
    assert.ok(element !== null);
    assert.deepEqual(element.details, { field: 'v.0' });
    assert.equal(element.message, 'v.0 must be an integer.');
  });

  it('схема-пример: ветвь-массив объектов и вложенный union — форма по элементам', () => {
    const objects = defineContract(
      'probe:union-array-objects',
      z.object({ v: z.union([z.array(z.object({ x: z.string() })), z.string()]) }),
      {},
    );
    const objectsErr = mcpValidationError(objects, { v: 5 });
    assert.ok(objectsErr !== null);
    assert.equal(
      objectsErr.message,
      'v must be an array of objects or a string (received number).',
    );

    // Union внутри вложенного объекта: схема ветвей резолвится по пути issue.
    const nested = defineContract(
      'probe:union-nested-array-numbers',
      z.object({ outer: z.object({ v: z.union([z.array(z.number()), z.string()]) }) }),
      {},
    );
    const nestedErr = mcpValidationError(nested, { outer: { v: {} } });
    assert.ok(nestedErr !== null);
    assert.deepEqual(nestedErr.details, { field: 'outer.v' });
    assert.equal(
      nestedErr.message,
      'outer.v must be an array of numbers or a string (received object).',
    );

    // Провал на элементе вложенного union — прежний адрес элемента.
    const nestedElement = mcpValidationError(nested, { outer: { v: ['a'] } });
    assert.ok(nestedElement !== null);
    assert.deepEqual(nestedElement.details, { field: 'outer.v.0' });
  });
});

/**
 * Условие tie-break (`literalMatchedBranch`, `server/src/contracts.ts`): при
 * равной глубине провала ветвей побеждает единственная ветвь без issue на
 * литеральном пути, объявленном минимум в ДВУХ ветвях-кандидатах. Каждый тест —
 * отдельная схема-пример: на контрактах продукта правила «один литерал»,
 * «ни одного совпадения» и «конфликт путей» недостижимы, и без них мутация
 * порога `< 2` → `< 1` оставляет файл зелёным.
 */
describe('tie-break ветвей union при равной глубине: литерал-дискриминатор (bda0be1a)', () => {
  it('литерал не совпал ни в одной ветви — прежняя первая ветвь, allowed всех ветвей', () => {
    const contract = defineContract(
      'probe:tiebreak-none-matched',
      z.object({
        v: z.union([
          z.object({ kind: z.literal('a'), x: z.string() }),
          z.object({ kind: z.literal('b'), y: z.string() }),
        ]),
      }),
      {},
    );
    // Обе ветви провалили литерал (`failed.length === candidates.length`):
    // выжившей ветви нет — адрес и перечень прежние, по первой ветви.
    const err = mcpValidationError(contract, { v: { kind: 'c' } });
    assert.ok(err !== null, 'ожидался отказ валидации');
    assert.equal(err.message, 'Invalid v.kind.');
    assert.deepEqual(err.details, { field: 'v.kind', allowed: ['a', 'b'] });
  });

  it('литерал объявлен в обеих ветвях, провал во внутреннем поле — первая ветвь', () => {
    const contract = defineContract(
      'probe:tiebreak-same-literal',
      z.object({
        v: z.union([
          z.object({ kind: z.literal('a'), x: z.string() }),
          z.object({ kind: z.literal('a'), y: z.string() }),
        ]),
      }),
      {},
    );
    // Литерал совпал с обеими ветвями: литеральных issue нет, tie-break
    // применять не к чему — адрес первого внутреннего поля первой ветви.
    const err = mcpValidationError(contract, { v: { kind: 'a' } });
    assert.ok(err !== null, 'ожидался отказ валидации');
    assert.equal(err.message, 'v.x is required.');
    assert.deepEqual(err.details, { field: 'v.x' });
  });

  it('литерал объявлен только в одной ветви — прежняя первая ветвь, allowed из одного значения', () => {
    const contract = defineContract(
      'probe:tiebreak-single-literal',
      z.object({
        v: z.union([
          z.object({ kind: z.literal('a'), x: z.string() }),
          z.object({ kind: z.string(), y: z.string() }),
        ]),
      }),
      {},
    );
    // Одиночный литерал — не дискриминатор (порог `declaresLiteral < 2`):
    // выжившая вторая ветвь не доказывает совпадение литерала, адрес прежний.
    // Мутация порога `< 2` → `< 1` даёт `v.y is required.` — тест краснеет.
    const err = mcpValidationError(contract, { v: { kind: 'b' } });
    assert.ok(err !== null, 'ожидался отказ валидации');
    assert.equal(err.message, 'Invalid v.kind.');
    assert.deepEqual(err.details, { field: 'v.kind', allowed: ['a'] });
  });

  it('конфликт литеральных путей — прежняя первая ветвь', () => {
    const contract = defineContract(
      'probe:tiebreak-literal-path-conflict',
      z.object({
        v: z.union([
          z.object({ k1: z.literal('a'), k2: z.literal('x'), a: z.string() }),
          z.object({ k2: z.literal('y'), b: z.string() }),
        ]),
      }),
      {},
    );
    // Литеральные пути разные: `k1` объявлен только в первой ветви (по нему
    // выжила бы вторая), `k2` — в обеих (выживших нет). Выбор неоднозначен,
    // адрес — прежний первый: `k1` первой ветви.
    const err = mcpValidationError(contract, { v: { k1: 'b', k2: 'z' } });
    assert.ok(err !== null, 'ожидался отказ валидации');
    assert.equal(err.message, 'Invalid v.k1.');
    assert.deepEqual(err.details, { field: 'v.k1', allowed: ['a'] });
  });

  it('конфликт литеральных путей: `k2` в первой ветви, `k1`+`k2` во второй — прежняя первая ветвь', () => {
    const contract = defineContract(
      'probe:tiebreak-literal-path-conflict-exact',
      z.object({
        v: z.union([
          z.object({ k2: z.literal('x'), a: z.string() }),
          z.object({ k1: z.literal('a'), k2: z.literal('y'), b: z.string() }),
        ]),
      }),
      {},
    );
    // Схема пробы независимой проверки (хронозапись 63d0afeb): по `k2` обе
    // ветви провалили свой литерал (выживших нет), по `k1` — только вторая;
    // выбор неоднозначен — прежнее поведение, адрес первой ветви.
    const err = mcpValidationError(contract, { v: { k1: 'b', k2: 'z' } });
    assert.ok(err !== null, 'ожидался отказ валидации');
    assert.equal(err.message, 'Invalid v.k2.');
    assert.deepEqual(err.details, { field: 'v.k2', allowed: ['x', 'y'] });
  });

  it('выживших ветвей несколько — прежняя первая ветвь (правило единственной выжившей)', () => {
    const contract = defineContract(
      'probe:tiebreak-survived-not-single',
      z.object({
        v: z.union([
          z.object({ k: z.literal('a'), p: z.string() }),
          z.object({ k: z.literal('b'), q: z.string() }),
          z.object({ k: z.literal('b'), r: z.string() }),
        ]),
      }),
      {},
    );
    // Кандидатов три; литерал `b` совпал с двумя ветвями: `survived.length`
    // равен 2, единственной выжившей нет — адрес и `allowed` прежние.
    // Снятие `if (survived.length !== 1) return undefined;` даёт
    // `v.q is required.` (первая выжившая) — тест краснеет.
    const err = mcpValidationError(contract, { v: { k: 'b' } });
    assert.ok(err !== null, 'ожидался отказ валидации');
    assert.equal(err.message, 'Invalid v.k.');
    assert.deepEqual(err.details, { field: 'v.k', allowed: ['a', 'b'] });
  });

  it('литерал-дискриминатор в форме z.enum тоже считается объявленным', () => {
    const contract = defineContract(
      'probe:tiebreak-enum-declares-literal',
      z.object({
        v: z.union([
          z.object({ kind: z.literal('a'), x: z.string() }),
          z.object({ kind: z.enum(['b', 'c']), y: z.string() }),
        ]),
      }),
      {},
    );
    // `kind: 'c'` совпал только со второй ветвью, её enum объявляет литерал
    // на общем пути (`declaresLiteral` учитывает `z.ZodEnum`) — адрес её поля.
    // Учёт только `z.ZodLiteral` даёт `Invalid v.kind.` — тест краснеет.
    const err = mcpValidationError(contract, { v: { kind: 'c' } });
    assert.ok(err !== null, 'ожидался отказ валидации');
    assert.equal(err.message, 'v.y is required.');
    assert.deepEqual(err.details, { field: 'v.y' });
  });

  it('приоритет глубины выше tie-break: побеждает ветвь с более глубоким первым issue', () => {
    // Ветвь с совпавшим литералом провалилась на поле верхнего уровня, ветвь
    // с несовпавшим — на `nested.p` (глубина 2): адрес глубже, литерал не в счёт.
    const deeperSecond = defineContract(
      'probe:tiebreak-depth-deeper-second',
      z.object({
        v: z.union([
          z.object({ kind: z.literal('a'), q: z.string() }),
          z.object({ nested: z.object({ p: z.string() }), kind: z.literal('b') }),
        ]),
      }),
      {},
    );
    const second = mcpValidationError(deeperSecond, { v: { kind: 'a', nested: {} } });
    assert.ok(second !== null, 'ожидался отказ валидации');
    assert.equal(second.message, 'v.nested.p is required.');
    assert.deepEqual(second.details, { field: 'v.nested.p' });

    // Зеркальный порядок ветвей — то же правило.
    const deeperFirst = defineContract(
      'probe:tiebreak-depth-deeper-first',
      z.object({
        v: z.union([
          z.object({ nested: z.object({ p: z.string() }), kind: z.literal('b') }),
          z.object({ kind: z.literal('a'), q: z.string() }),
        ]),
      }),
      {},
    );
    const first = mcpValidationError(deeperFirst, { v: { kind: 'a', nested: {} } });
    assert.ok(first !== null, 'ожидался отказ валидации');
    assert.equal(first.message, 'v.nested.p is required.');
    assert.deepEqual(first.details, { field: 'v.nested.p' });
  });

  it('литерал совпал со второй ветвью — адрес её поля (положительное направление)', () => {
    const contract = defineContract(
      'probe:tiebreak-matched-second',
      z.object({
        v: z.union([
          z.object({ kind: z.literal('a'), x: z.string() }),
          z.object({ kind: z.literal('b'), y: z.string() }),
        ]),
      }),
      {},
    );
    // Дискриминатор объявлен в обеих ветвях; литерал `b` совпал только со
    // второй — она и адресует фактическую причину провала.
    const err = mcpValidationError(contract, { v: { kind: 'b' } });
    assert.ok(err !== null, 'ожидался отказ валидации');
    assert.equal(err.message, 'v.y is required.');
    assert.deepEqual(err.details, { field: 'v.y' });
  });
});
