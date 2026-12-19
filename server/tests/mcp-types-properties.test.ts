/**
 * Витрина свойств в MCP: `etn.types.list { scope: "properties" }` и
 * `etn.types.get { scope: "properties" }` (0.17.2, задача 1b8c9b7e; требования
 * 8e9a7114, 077ae79e, 4c9ed45a; стандарт описаний 57b8928a).
 *
 * Покрыто:
 *   * `etn.types.list` — компактные строки по умолчанию (`{id, name,
 *     value_type}`; у связи + `name_forward`/`name_reverse`/`symmetric`),
 *     `compact: false` добавляет описание РЕЕСТРА, `keywords` фильтрует по
 *     обоим именам пары, `limit`/`offset`/`meta` как у каталогов;
 *   * неприменимые параметры (`in_subtree_of`, `max_depth`) и неизвестные
 *     (`usage_count`) — `VALIDATION_ERROR`; `scope: "all"` свойства не ищет;
 *   * `etn.types.get` — по `id` XOR `name` (любая сторона пары), полная запись
 *     с `description` и `config`; `NOT_FOUND` и `VALIDATION_ERROR` с
 *     `details.candidates` при совпадении имени у разных свойств;
 *   * компактность: строки не несут `config`, служебных полей и описаний по
 *     умолчанию; витрина полного реестра ETN (фикстура 45 строк реальной формы)
 *     укладывается в 9216 Б фактического MCP-текста и 7168 Б компактного JSON
 *     (критерий 6 сценария 400d0ab2 v3, проверка cec11411);
 *   * каталоги типов без `scope` работают как прежде.
 *
 * Пропускается, если нативный биндинг `better-sqlite3` недоступен.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { NetworkProperty } from '@etn/shared';

import { openNetworkDb } from '../src/db/network-db.js';
import { createNetworkProperty, createTypeProperty } from '../src/domain/property-service.js';
import { createThoughtType } from '../src/domain/thought-type-service.js';
import {
  buildMcpContext,
  closeMcpContext,
  connectMcpClient,
  nativeAvailable,
  toolJson,
  toolText,
  type ClientCallToolResult,
} from './mcp-helpers.js';

interface PropertyRow {
  id: string;
  name: string;
  value_type: string;
  name_forward?: string | null;
  name_reverse?: string | null;
  symmetric?: boolean;
  description?: string | null;
  config?: Record<string, unknown> | null;
  [key: string]: unknown;
}

interface PropertiesListBody {
  properties?: PropertyRow[];
  thought_types?: unknown[];
  link_types?: unknown[];
  meta?: {
    properties_total?: number;
    properties_returned?: number;
    truncated?: boolean;
    reason?: string | null;
    limit?: number;
    offset?: number;
    keywords?: string;
    compact?: boolean;
    has_more?: boolean;
    next_offset?: number | null;
    max_chars?: number;
    original_chars?: number;
    final_chars?: number;
  };
}

/** `details` ошибки MCP-инструмента (`ETN error [CODE]: …\nDetails: {json}`). */
function errorDetails(result: ClientCallToolResult): Record<string, unknown> {
  const text = toolText(result);
  const marker = 'Details: ';
  const index = text.indexOf(marker);
  assert.ok(index >= 0, `в ошибке нет блока Details: ${text}`);
  return JSON.parse(text.slice(index + marker.length)) as Record<string, unknown>;
}

async function list(
  client: Client,
  networkId: string,
  args: Record<string, unknown>,
): Promise<PropertiesListBody> {
  const result = await client.callTool({
    name: 'etn.types.list',
    arguments: { network_id: networkId, ...args },
  });
  assert.equal(result.isError, undefined, toolText(result));
  return toolJson<PropertiesListBody>(result);
}

async function get(
  client: Client,
  networkId: string,
  args: Record<string, unknown>,
): Promise<PropertyRow> {
  const result = await client.callTool({
    name: 'etn.types.get',
    arguments: { network_id: networkId, ...args },
  });
  assert.equal(result.isError, undefined, toolText(result));
  return toolJson<PropertyRow>(result);
}

async function getError(
  client: Client,
  networkId: string,
  args: Record<string, unknown>,
): Promise<{ text: string; details: Record<string, unknown> }> {
  const result = await client.callTool({
    name: 'etn.types.get',
    arguments: { network_id: networkId, ...args },
  });
  assert.equal(result.isError, true, `ожидалась ошибка, пришло: ${toolText(result)}`);
  return { text: toolText(result), details: errorDetails(result) };
}

/** Набор свойств сценария: скаляр, пара имён и симметричное свойство. */
interface Seeds {
  scalar: NetworkProperty;
  link: NetworkProperty;
  symmetric: NetworkProperty;
}

function seedProperties(ctx: { dataDir: string; networkId: string; adminId: string }): Seeds {
  const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
  const scalar = createNetworkProperty(
    ndb,
    {
      name: 'Статус документа',
      value_type: 'text',
      description: 'Текущее состояние документа.',
    },
    ctx.adminId,
  );
  const link = createNetworkProperty(
    ndb,
    {
      name: 'зависит от',
      value_type: 'link',
      name_forward: 'зависит от',
      name_reverse: 'используется в',
      description:
        'A не работает или не имеет смысла без B. Заполняется с любой стороны: у A — «зависит от», у B — «используется в».',
    },
    ctx.adminId,
  );
  const symmetric = createNetworkProperty(
    ndb,
    {
      name: 'см. также',
      value_type: 'link',
      name_forward: 'см. также',
      name_reverse: 'см. также',
      description: 'Слабая кросс-ссылка между равнозначными мыслями.',
    },
    ctx.adminId,
  );
  return { scalar, link, symmetric };
}

describe('MCP types.showcase: scope properties (1b8c9b7e)', { skip: !nativeAvailable() }, () => {
  it('list: компактные строки по умолчанию — скаляр, обе стороны пары и симметричность', async () => {
    const ctx = await buildMcpContext();
    try {
      const seeds = seedProperties(ctx);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const body = await list(handle.client, ctx.networkId, { scope: 'properties' });
        assert.ok(Array.isArray(body.properties), 'витрина свойств — массив `properties`');
        assert.equal('thought_types' in body, false, 'каталоги типов в режиме свойств не отдаются');
        assert.equal('link_types' in body, false, 'каталоги типов в режиме свойств не отдаются');
        assert.equal(body.meta, undefined, 'scope без новых параметров не включает meta');

        const byId = new Map(body.properties.map((row) => [row.id, row]));
        const scalar = byId.get(seeds.scalar.id);
        assert.ok(scalar !== undefined, 'скаляр есть в витрине');
        assert.deepEqual(
          Object.keys(scalar).sort(),
          ['id', 'name', 'value_type'],
          'компактная строка скаляра — только id/name/value_type',
        );
        assert.equal(scalar.name, 'Статус документа');
        assert.equal(scalar.value_type, 'text');

        const link = byId.get(seeds.link.id);
        assert.ok(link !== undefined, 'свойство-связь есть в витрине');
        assert.deepEqual(
          Object.keys(link).sort(),
          ['id', 'name', 'name_forward', 'name_reverse', 'symmetric', 'value_type'],
          'компактная строка связи — плюс имена обеих сторон и symmetric',
        );
        assert.equal(link.value_type, 'link');
        assert.equal(link.name_forward, 'зависит от');
        assert.equal(link.name_reverse, 'используется в');
        assert.equal(link.symmetric, false);
        assert.equal(link.name, 'зависит от', 'name — хранимое имя реестра');

        const symmetric = byId.get(seeds.symmetric.id);
        assert.ok(symmetric !== undefined);
        assert.equal(symmetric.name_forward, 'см. также');
        assert.equal(symmetric.name_reverse, 'см. также');
        assert.equal(symmetric.symmetric, true, 'симметричное имя не неоднозначно');

        // Структурные свойства реестра — в витрине; пары имён у них нет.
        const parents = body.properties.find((row) => row.name === 'Родители');
        assert.ok(parents !== undefined, 'структурное свойство есть в витрине');
        assert.equal(parents.value_type, 'link');
        assert.equal(parents.name_forward, null);
        assert.equal(parents.name_reverse, null);
        assert.equal(parents.symmetric, false);

        for (const row of body.properties) {
          assert.equal('usage_count' in row, false, 'usage_count — не поле витрины свойств');
          assert.equal('config' in row, false, 'config в компактную витрину не входит');
          assert.equal('description' in row, false, 'описание по умолчанию не отдаётся');
        }
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('list: compact false добавляет описание реестра (не привязки), meta как у каталогов', async () => {
    const ctx = await buildMcpContext();
    try {
      const seeds = seedProperties(ctx);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const body = await list(handle.client, ctx.networkId, {
          scope: 'properties',
          compact: false,
        });
        assert.equal(body.meta?.compact, false);
        assert.equal(body.meta?.truncated, false);
        assert.equal(typeof body.meta?.properties_total, 'number');
        assert.equal(
          body.meta?.properties_returned,
          body.properties?.length,
          'meta.properties_returned — доставлено строк',
        );

        const byId = new Map((body.properties ?? []).map((row) => [row.id, row]));
        assert.equal(
          byId.get(seeds.scalar.id)?.description,
          'Текущее состояние документа.',
          'описание реестра скаляра',
        );
        assert.match(
          String(byId.get(seeds.link.id)?.description),
          /^A не работает или не имеет смысла без B\./,
          'описание пары имён — полный текст реестра',
        );
        assert.equal(
          'config' in (byId.get(seeds.link.id) ?? {}),
          false,
          'compact: false добавляет только description, не config',
        );

        // meta.truncated присутствует при compact: false даже без max_chars.
        assert.equal(body.meta?.reason, null);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('list: keywords фильтрует по именам ОБЕИХ сторон пары', async () => {
    const ctx = await buildMcpContext();
    try {
      const seeds = seedProperties(ctx);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const forward = await list(handle.client, ctx.networkId, {
          scope: 'properties',
          keywords: 'зависит',
        });
        assert.deepEqual(
          forward.properties?.map((row) => row.id),
          [seeds.link.id],
          'прямое имя находит свойство-связь',
        );
        assert.equal(forward.meta?.keywords, 'зависит');
        assert.equal(forward.meta?.properties_total, 1);

        const reverse = await list(handle.client, ctx.networkId, {
          scope: 'properties',
          keywords: 'используется',
        });
        assert.deepEqual(
          reverse.properties?.map((row) => row.id),
          [seeds.link.id],
          'обратное имя адресует то же свойство',
        );

        const excluded = await list(handle.client, ctx.networkId, {
          scope: 'properties',
          keywords: 'зависит -используется',
        });
        assert.deepEqual(
          excluded.properties?.map((row) => row.id),
          [],
          'исключение по второй стороне пары снимает свойство',
        );

        const scalar = await list(handle.client, ctx.networkId, {
          scope: 'properties',
          keywords: 'статус*',
        });
        assert.deepEqual(
          scalar.properties?.map((row) => row.id),
          [seeds.scalar.id],
          'скаляр матчится своим именем (регистр не важен)',
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('list: limit/offset/meta — окно витрины и has_more/next_offset', async () => {
    const ctx = await buildMcpContext();
    try {
      seedProperties(ctx);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const all = await list(handle.client, ctx.networkId, { scope: 'properties' });
        const total = all.properties?.length ?? 0;
        assert.ok(total >= 5, 'в свежей сети есть структурные свойства и посевы');

        const first = await list(handle.client, ctx.networkId, {
          scope: 'properties',
          limit: 1,
          offset: 0,
        });
        assert.equal(first.properties?.length, 1);
        assert.equal(first.meta?.properties_total, total);
        assert.equal(first.meta?.properties_returned, 1);
        assert.equal(first.meta?.limit, 1);
        assert.equal(first.meta?.offset, 0);
        assert.equal(first.meta?.has_more, true);
        assert.equal(first.meta?.next_offset, 1);

        const last = await list(handle.client, ctx.networkId, {
          scope: 'properties',
          limit: 1,
          offset: total - 1,
        });
        assert.equal(last.properties?.length, 1);
        assert.equal(last.meta?.has_more, false);
        assert.equal(last.meta?.next_offset, null);

        const tail = await list(handle.client, ctx.networkId, {
          scope: 'properties',
          offset: total - 1,
        });
        assert.equal(tail.properties?.length, 1, 'offset без limit — хвост витрины');
        assert.equal(tail.meta?.has_more, false);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('list: неприменимые и неизвестные параметры — VALIDATION_ERROR', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        for (const args of [
          { scope: 'properties', in_subtree_of: ctx.homeId },
          { scope: 'properties', max_depth: 2 },
          { scope: 'properties', in_subtree_of: ctx.homeId, max_depth: 2 },
          { scope: 'properties', usage_count: 1 },
        ]) {
          const result = await handle.client.callTool({
            name: 'etn.types.list',
            arguments: { network_id: ctx.networkId, ...args },
          });
          assert.equal(
            result.isError,
            true,
            `ожидалась VALIDATION_ERROR для ${JSON.stringify(args)}: ${toolText(result)}`,
          );
          assert.match(toolText(result), /VALIDATION_ERROR/);
        }
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('list: max_chars — мягкий потолок витрины (сжатие описаний и хвост)', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      for (let i = 0; i < 40; i += 1) {
        createNetworkProperty(
          ndb,
          {
            name: `Свойство ${String(i).padStart(2, '0')}`,
            value_type: 'text',
            description: `Описание свойства номер ${i}. `.repeat(10),
          },
          ctx.adminId,
        );
      }
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const result = await handle.client.callTool({
          name: 'etn.types.list',
          arguments: { network_id: ctx.networkId, scope: 'properties', compact: false, max_chars: 1000 },
        });
        assert.equal(result.isError, undefined, toolText(result));
        const text = toolText(result);
        const body = toolJson<PropertiesListBody>(result);
        assert.equal(body.meta?.max_chars, 1000);
        assert.equal(body.meta?.truncated, true, 'витрина не влезла в бюджет — обрезка');
        assert.equal(body.meta?.reason, 'max_chars_items');
        // Honest-семантика (проверка cec11411): потолок применяется к итоговому
        // MCP-тексту (pretty JSON с `meta`), а не к компактному payload до него.
        assert.equal(
          body.meta?.final_chars,
          text.length,
          'final_chars — длина фактического MCP-текста с meta',
        );
        assert.ok(text.length <= 1000, `MCP-текст ${text.length} симв. — больше 1000`);
        assert.ok(
          (body.meta?.properties_returned ?? 0) < (body.meta?.properties_total ?? 0),
          'часть строк выброшена',
        );
        assert.equal(body.meta?.has_more, true, 'обрезанный ответ не выглядит полным');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('list: без max_chars бюджетных полей в meta нет (как у каталогов)', async () => {
    const ctx = await buildMcpContext();
    try {
      seedProperties(ctx);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // Без `max_chars` бюджетных полей нет — как у каталогов типов (задача
        // a036004d): раньше `final_chars` появлялся из цикла доводки.
        for (const args of [
          { scope: 'properties', compact: false },
          { scope: 'properties', limit: 1 },
          { scope: 'properties', keywords: 'статус' },
        ]) {
          const body = await list(handle.client, ctx.networkId, args);
          assert.equal(body.meta?.truncated, false, JSON.stringify(args));
          assert.equal(
            'final_chars' in (body.meta ?? {}),
            false,
            `без max_chars final_chars не выставляется: ${JSON.stringify(args)}`,
          );
          assert.equal(
            'original_chars' in (body.meta ?? {}),
            false,
            `без max_chars original_chars не выставляется: ${JSON.stringify(args)}`,
          );
          assert.equal('max_chars' in (body.meta ?? {}), false, JSON.stringify(args));
        }
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('list: max_chars без обрезки — original_chars и final_chars точны', async () => {
    const ctx = await buildMcpContext();
    try {
      seedProperties(ctx);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // Бюджет задан и НЕ достигнут: `original_chars` — размер до обрезки,
        // то есть фактический текст; `final_chars` — тоже он.
        const result = await handle.client.callTool({
          name: 'etn.types.list',
          arguments: {
            network_id: ctx.networkId,
            scope: 'properties',
            compact: false,
            max_chars: 100000,
          },
        });
        assert.equal(result.isError, undefined, toolText(result));
        const text = toolText(result);
        const body = toolJson<PropertiesListBody>(result);
        assert.equal(body.meta?.truncated, false, 'бюджет не достигнут');
        assert.equal(
          body.meta?.original_chars,
          text.length,
          'original_chars без обрезки — длина фактического MCP-текста',
        );
        assert.equal(
          body.meta?.final_chars,
          text.length,
          'final_chars без обрезки — длина фактического MCP-текста',
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('list: полный реестр 45 строк — 9216 Б MCP-текста / 7168 Б компактного JSON', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      // Фикстура повторяет форму и длины живого реестра ETN (проверка cec11411,
      // сценарий 400d0ab2 v3): 26 скалярных свойств, 17 свойств-связей
      // (15 привязаны к типу, 2 — нет), 2 структурных «Родители»/«Потомки»
      // засеяны миграцией. UUID, кириллические имена и самые длинные стороны
      // пар реестра — в наборе.
      const scalarNames = [
        'Статус задачи разработки',
        'Статус ошибки',
        'Статус прочей задачи',
        'Путь',
        'Срок',
        'Приоритет',
        'Оценка',
        'Автор',
        'Редактор',
        'Дата создания',
        'Дата изменения',
        'Заголовок',
        'Наименование',
        'Код',
        'Значение',
        'Единица измерения',
        'Количество',
        'Порядок',
        'Условие',
        'Решение',
        'Причина',
        'Источник',
        'Ссылка',
        'Адрес',
        'Телефон',
        'Электронная почта',
      ];
      for (const name of scalarNames) {
        createNetworkProperty(
          ndb,
          { name, value_type: 'text', description: `Свойство реестра «${name}».` },
          ctx.adminId,
        );
      }

      const linkPairs: Array<{ forward: string; reverse: string; bound: boolean }> = [
        { forward: 'зависит от', reverse: 'используется в', bound: true },
        { forward: 'затрагивает', reverse: 'затронут', bound: true },
        { forward: 'относится к подсистемам', reverse: 'охватывает элементы', bound: true },
        { forward: 'запланировано в версию', reverse: 'включает работы', bound: true },
        { forward: 'проверяет сценарии', reverse: 'проверяется в работах', bound: true },
        { forward: 'наводит', reverse: 'наведено', bound: true },
        { forward: 'применяется к', reverse: 'регулируется из', bound: true },
        { forward: 'документирует', reverse: 'документируется в', bound: true },
        { forward: 'взято из документа', reverse: 'разобрано на элементы', bound: true },
        { forward: 'см. также', reverse: 'см. также', bound: true },
        { forward: 'предшествует', reverse: 'следует за', bound: true },
        { forward: 'уточняет', reverse: 'уточняется', bound: true },
        { forward: 'ссылается на', reverse: 'упоминается в', bound: true },
        { forward: 'включает', reverse: 'входит в', bound: true },
        { forward: 'сопровождает', reverse: 'сопровождается', bound: true },
        { forward: 'порождает', reverse: 'порождено', bound: false },
        { forward: 'обсуждает', reverse: 'обсуждается в', bound: false },
      ];
      const boundProperties: NetworkProperty[] = [];
      const unboundProperties: NetworkProperty[] = [];
      for (const pair of linkPairs) {
        const property = createNetworkProperty(
          ndb,
          {
            name: pair.forward,
            value_type: 'link',
            name_forward: pair.forward,
            name_reverse: pair.reverse,
            description: `Свойство-связь «${pair.forward}» / «${pair.reverse}».`,
          },
          ctx.adminId,
        );
        (pair.bound ? boundProperties : unboundProperties).push(property);
      }
      const boundType = createThoughtType(ndb, { name: 'Проверочный тип витрины' }, ctx.adminId);
      for (const property of boundProperties) {
        createTypeProperty(
          ndb,
          'thought_type',
          boundType.id,
          { key: property.name, value_type: 'link', config: property.config },
          ctx.adminId,
        );
      }
      const boundCount = (
        ndb
          .prepare(
            'SELECT COUNT(*) AS n FROM type_properties_v WHERE owner_type = ? AND owner_id = ?',
          )
          .get('thought_type', boundType.id) as { n: number }
      ).n;
      assert.equal(boundCount, 15, '15 свойств-связей привязаны к типу');
      assert.equal(unboundProperties.length, 2, '2 свойства-связи без привязки к типам');

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const result = await handle.client.callTool({
          name: 'etn.types.list',
          arguments: { network_id: ctx.networkId, scope: 'properties' },
        });
        assert.equal(result.isError, undefined, toolText(result));
        const text = toolText(result);
        const body = toolJson<PropertiesListBody>(result);
        const rows = body.properties ?? [];
        assert.equal(rows.length, 45, '26 скаляров + 17 связей + 2 структурных');

        const structural = rows.filter(
          (row) => row.name_forward === null && row.name_reverse === null,
        );
        assert.equal(structural.length, 2, 'структурные — без пары имён');
        assert.deepEqual(
          structural.map((row) => row.name).sort(),
          ['Потомки', 'Родители'],
        );
        const links = rows.filter((row) => row.value_type === 'link' && row.name_forward !== null);
        assert.equal(links.length, 17, '17 свойств-связей с парой имён');
        assert.equal(rows.filter((row) => row.value_type !== 'link').length, 26, '26 скаляров');

        const pairNames = new Set(
          links.flatMap((row) => [row.name_forward ?? '', row.name_reverse ?? '']),
        );
        for (const name of [
          'относится к подсистемам',
          'запланировано в версию',
          'включает работы',
        ]) {
          assert.ok(pairNames.has(name), `пара «${name}» есть в витрине`);
        }

        const mcpBytes = Buffer.byteLength(text, 'utf8');
        const jsonBytes = Buffer.byteLength(JSON.stringify(body), 'utf8');
        if (process.env.ETN_SHOWCASE_METRICS === '1') {
          console.log(
            `showcase fixture: rows=${rows.length} mcp=${mcpBytes}B/${text.length}ch json=${jsonBytes}B`,
          );
        }
        assert.ok(mcpBytes <= 9216, `MCP-текст ${mcpBytes} Б — больше 9216 Б`);
        assert.ok(jsonBytes <= 7168, `компактный JSON ${jsonBytes} Б — больше 7168 Б`);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('get: свойство целиком по id, по любому имени пары и по имени скаляра', async () => {
    const ctx = await buildMcpContext();
    try {
      const seeds = seedProperties(ctx);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const byId = await get(handle.client, ctx.networkId, {
          scope: 'properties',
          id: seeds.link.id,
        });
        assert.equal(byId.id, seeds.link.id);
        assert.equal(byId.name, 'зависит от');
        assert.equal(byId.value_type, 'link');
        assert.equal(byId.name_forward, 'зависит от');
        assert.equal(byId.name_reverse, 'используется в');
        assert.equal(byId.symmetric, false);
        assert.match(String(byId.description), /^A не работает или не имеет смысла без B\./);
        assert.equal(
          (byId.config as { link_type_id?: string } | null)?.link_type_id,
          seeds.link.config?.link_type_id,
          'config реестра отдаётся целиком',
        );

        for (const name of ['зависит от', 'используется в', 'ЗАВИСИТ ОТ', 'Используется В']) {
          const byName = await get(handle.client, ctx.networkId, {
            scope: 'properties',
            name,
          });
          assert.equal(
            byName.id,
            seeds.link.id,
            `имя «${name}» адресует то же свойство (обе стороны пары)`,
          );
        }

        const scalar = await get(handle.client, ctx.networkId, {
          scope: 'properties',
          name: 'Статус документа',
        });
        assert.equal(scalar.value_type, 'text');
        assert.equal(scalar.name_forward, null);
        assert.equal(scalar.name_reverse, null);
        assert.equal(scalar.symmetric, false);
        assert.equal(scalar.description, 'Текущее состояние документа.');
        assert.equal(scalar.config, null);

        const symmetric = await get(handle.client, ctx.networkId, {
          scope: 'properties',
          name: 'см. также',
        });
        assert.equal(symmetric.symmetric, true);
        assert.equal(symmetric.name_forward, symmetric.name_reverse);

        const structural = await get(handle.client, ctx.networkId, {
          scope: 'properties',
          name: 'Родители',
        });
        assert.equal(structural.value_type, 'link');
        assert.equal(structural.name_forward, null);
        assert.equal(structural.symmetric, false);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('get: NOT_FOUND и VALIDATION_ERROR(candidates); all свойства не ищет', async () => {
    const ctx = await buildMcpContext();
    try {
      const seeds = seedProperties(ctx);
      // Одно имя у РАЗНЫХ свойств: обратная сторона пары занята скаляром.
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const clash = createNetworkProperty(
        ndb,
        { name: 'используется в', value_type: 'text' },
        ctx.adminId,
      );
      // Имя свойства совпадает с именем типа — это разные каталоги.
      const typeName = 'Статус документа';
      createThoughtType(ndb, { name: typeName }, ctx.adminId);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const unknownName = await getError(handle.client, ctx.networkId, {
          scope: 'properties',
          name: 'нет такого свойства',
        });
        assert.match(unknownName.text, /NOT_FOUND/);
        assert.equal(unknownName.details.field, 'name');

        const unknownId = await getError(handle.client, ctx.networkId, {
          scope: 'properties',
          id: '00000000-0000-4000-8000-00000000dead',
        });
        assert.match(unknownId.text, /NOT_FOUND/);
        assert.equal(unknownId.details.field, 'id');

        const ambiguous = await getError(handle.client, ctx.networkId, {
          scope: 'properties',
          name: 'используется в',
        });
        assert.match(ambiguous.text, /VALIDATION_ERROR/);
        assert.equal(ambiguous.details.field, 'name');
        const candidates = ambiguous.details.candidates as Array<{ id: string; name: string }>;
        assert.ok(Array.isArray(candidates) && candidates.length === 2, 'два кандидата');
        assert.deepEqual(
          new Set(candidates.map((candidate) => candidate.id)),
          new Set([seeds.link.id, clash.id]),
          'кандидаты — оба свойства с этим именем',
        );

        // `all` (и любой каталог типов) свойства не ищет: id свойства — NOT_FOUND.
        const allById = await getError(handle.client, ctx.networkId, {
          scope: 'all',
          id: seeds.link.id,
        });
        assert.match(allById.text, /NOT_FOUND/);
        const defaultById = await getError(handle.client, ctx.networkId, {
          id: seeds.link.id,
        });
        assert.match(defaultById.text, /NOT_FOUND/);

        // Совпадение имени свойства с именем типа неоднозначностью не считается:
        // `all` возвращает тип, `properties` — свойство.
        const typeBody = await get(handle.client, ctx.networkId, { name: typeName });
        assert.equal(Array.isArray(typeBody.thought_types), true);
        assert.equal((typeBody.thought_types as Array<{ name: string }>)[0]?.name, typeName);
        const propertyBody = await get(handle.client, ctx.networkId, {
          scope: 'properties',
          name: typeName,
        });
        assert.equal(propertyBody.id, seeds.scalar.id);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('каталоги типов без scope работают как прежде; scope all не отдаёт properties', async () => {
    const ctx = await buildMcpContext();
    try {
      seedProperties(ctx);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const legacy = await list(handle.client, ctx.networkId, {});
        assert.equal(Array.isArray(legacy.thought_types), true, 'каталог типов мыслей на месте');
        assert.equal(Array.isArray(legacy.link_types), true, 'каталог типов связей на месте');
        assert.equal('properties' in legacy, false, 'без scope витрины свойств нет');

        const all = await list(handle.client, ctx.networkId, { scope: 'all' });
        assert.equal('properties' in all, false, 'scope all свойства не отдаёт');
        assert.equal(Array.isArray(all.thought_types), true);
        assert.equal(Array.isArray(all.link_types), true);

        // in_subtree_of по-прежнему применим к каталогам типов.
        const subtree = await list(handle.client, ctx.networkId, {
          in_subtree_of: ctx.homeId,
        });
        assert.equal(Array.isArray(subtree.thought_types), true);
        assert.equal('properties' in subtree, false);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});
