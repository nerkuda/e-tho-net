/**
 * Визуальные атрибуты мысли и типа и сторона привязки свойства-связи в цикле
 * «экспорт → импорт» `.etnx` (ошибка 6e22c487, остаток класса 6da6de72).
 *
 * Экспорт собирает эти поля DTO-чтением (`getThought`, `getThoughtType`,
 * `listTypeProperties`) и кладёт их в манифест. Импорт (`import-service`)
 * писал явные списки колонок и восемь из них пропускал:
 *   * `thoughts.icon_color` — четыре писателя мысли не упоминали колонку;
 *   * `thoughts.font_italic` / `font_underline` / `font_strike` — tri-state
 *     (null = наследование) схлопывался в false: `font_manual` ставился в 15,
 *     а сырое значение — `? 1 : 0`;
 *   * `thought_types.icon_kind` / `icon_color` / `comment_template_md` —
 *     `insertThoughtType` не писал колонки;
 *   * `type_properties.side` — `insertPropertyDefinition` не писал сторону,
 *     и читатель подставлял её из legacy `config.direction`.
 *
 * Тесты закрепляют раунд-трип каждой колонки: источник → продуктовый экспорт →
 * импорт в свежую сеть → доменное чтение и REST равны источнику; у флагов —
 * отдельно null/true/false; у `side` — привязки к типам мыслей со сторонами
 * `source` и `target` и скалярная привязка с `null`.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { exportToEtnx } from '../src/domain/export-service.js';
import { readManifestFromBuffer } from '../src/domain/import-service.js';
import { getThought } from '../src/domain/thought-service.js';
import { getThoughtType } from '../src/domain/thought-type-service.js';
import { listTypeProperties } from '../src/domain/property-service.js';
import { closeNetworkDb, openNetworkDb } from '../src/db/network-db.js';
import { logger } from '../src/logger.js';
import {
  authHeaders,
  buildRestContext,
  closeRestContext,
  nativeAvailable,
  type RestTestContext,
} from './rest-helpers.js';

type Json = Record<string, unknown>;

async function call(
  ctx: RestTestContext,
  method: 'GET' | 'POST' | 'PATCH' | 'PUT',
  url: string,
  payload?: unknown,
): Promise<{ status: number; body: string; json: Json }> {
  const res = await ctx.app.inject({
    method,
    url: `/api/v1${url}`,
    headers: {
      ...authHeaders(ctx),
      ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(payload === undefined ? {} : { payload: payload as object }),
  });
  let json: Json = {};
  try {
    json = JSON.parse(res.body) as Json;
  } catch {
    json = {};
  }
  return { status: res.statusCode, body: res.body, json };
}

function dataOf(res: { json: Json }): Json {
  return (res.json.data ?? {}) as Json;
}

/** Мысль под HOME тестовой сети; возвращает её id. */
async function createThought(
  ctx: RestTestContext,
  title: string,
  typeId?: string,
): Promise<string> {
  const res = await call(ctx, 'POST', `/networks/${ctx.networkId}/thoughts`, {
    title,
    ...(typeId === undefined ? {} : { type_id: typeId }),
    create_link: { direction: 'parent', target_thought_id: ctx.homeId },
  });
  assert.equal(res.status, 201, res.body);
  return dataOf(res).id as string;
}

/** Тип мысли с заданными визуальными полями. */
async function createThoughtType(
  ctx: RestTestContext,
  body: Record<string, unknown>,
): Promise<string> {
  const res = await call(ctx, 'POST', `/networks/${ctx.networkId}/thought-types`, body);
  assert.equal(res.status, 201, res.body);
  return dataOf(res).id as string;
}

/** Экспорт продуктовым кодом в файл и чтение архива. */
async function exportSlice(
  ctx: RestTestContext,
  thoughtIds: string[],
  outPath: string,
): Promise<{ archive: Buffer; manifest: Awaited<ReturnType<typeof readManifestFromBuffer>> }> {
  await exportToEtnx(
    ctx.ndb,
    thoughtIds,
    { include_types: true, include_attachments: true, include_chronology: true },
    { network_id: ctx.networkId, network_name: ctx.networkId, user_id: 'test' },
    outPath,
  );
  const archive = readFileSync(outPath);
  const manifest = await readManifestFromBuffer(archive, logger);
  return { archive, manifest };
}

/** Свежая сеть через продуктовый REST и импорт архива в неё продуктовым маршрутом. */
async function importIntoFreshNetwork(
  ctx: RestTestContext,
  archive: Buffer,
  stamp: string,
): Promise<string> {
  const created = await call(ctx, 'POST', '/networks', { display_name: `${stamp} B` });
  assert.equal(created.status, 201, created.body);
  const netId = dataOf(created).id as string;
  const ndbB = openNetworkDb(ctx.dataDir, netId);
  const homeB = ndbB.prepare('SELECT id FROM thoughts WHERE is_root = 1 LIMIT 1').get() as {
    id: string;
  };
  const commit = await call(ctx, 'POST', `/networks/${netId}/import/commit`, {
    archive_b64: archive.toString('base64'),
    parent_thought_id: homeB.id,
  });
  assert.equal(commit.status, 200, commit.body);
  return netId;
}

/** id импортированной мысли по заголовку. */
function importedThoughtId(ctx: RestTestContext, netId: string, title: string): string {
  const ndbB = openNetworkDb(ctx.dataDir, netId);
  const row = ndbB.prepare('SELECT id FROM thoughts_v WHERE title = ? LIMIT 1').get(title) as
    | { id: string }
    | undefined;
  assert.ok(row, `мысль «${title}» импортирована`);
  return row.id;
}

describe(
  'визуальные атрибуты и сторона привязки в .etnx (6e22c487)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('thoughts.icon_color переносится импортом и читается доменом/REST', async () => {
      const ctx = await buildRestContext();
      const outPath = path.join(tmpdir(), `etnx-attr-color-${randomUUID()}.etnx`);
      const stamp = `COL ${randomUUID().slice(0, 6)}`;
      let netB: string | null = null;
      try {
        const title = `${stamp} мысль с цветом`;
        const tId = await createThought(ctx, title);
        const patch = await call(ctx, 'PATCH', `/networks/${ctx.networkId}/thoughts/${tId}`, {
          icon: 'star',
          icon_kind: 'icon',
          icon_color: '#223344',
        });
        assert.equal(patch.status, 200, patch.body);

        const { archive, manifest } = await exportSlice(ctx, [ctx.homeId, tId], outPath);
        const manifestThought = manifest.thoughts.find((t) => t.id === tId);
        assert.ok(manifestThought, 'мысль в манифесте');
        assert.equal(manifestThought.icon_color, '#223344', 'манифест несёт icon_color');

        netB = await importIntoFreshNetwork(ctx, archive, stamp);
        const importedId = importedThoughtId(ctx, netB, title);
        const thought = getThought(openNetworkDb(ctx.dataDir, netB), importedId);
        assert.ok(thought !== null);
        assert.equal(thought.icon_color, '#223344', 'доменное чтение отдаёт цвет иконки');

        const restThought = await call(ctx, 'GET', `/networks/${netB}/thoughts/${importedId}`);
        assert.equal(restThought.status, 200, restThought.body);
        assert.equal(dataOf(restThought).icon_color, '#223344', 'REST-карточка отдаёт цвет');
      } finally {
        rmSync(outPath, { force: true });
        if (netB !== null) closeNetworkDb(netB);
        await closeRestContext(ctx);
      }
    });

    it('флаги начертания мысли сохраняют null (наследование), true и false', async () => {
      const ctx = await buildRestContext();
      const outPath = path.join(tmpdir(), `etnx-attr-font-${randomUUID()}.etnx`);
      const stamp = `FNT ${randomUUID().slice(0, 6)}`;
      let netB: string | null = null;
      try {
        const cases: Array<{
          state: 'null' | 'true' | 'false';
          value: boolean | null;
        }> = [
          { state: 'null', value: null },
          { state: 'true', value: true },
          { state: 'false', value: false },
        ];
        const ids = new Map<string, string>();
        for (const c of cases) {
          const title = `${stamp} ${c.state}`;
          const id = await createThought(ctx, title);
          ids.set(c.state, id);
          if (c.value !== null) {
            const patch = await call(
              ctx,
              'PATCH',
              `/networks/${ctx.networkId}/thoughts/${id}`,
              {
                font_italic: c.value,
                font_underline: c.value,
                font_strike: c.value,
              },
            );
            assert.equal(patch.status, 200, patch.body);
          }
          const source = getThought(ctx.ndb, id);
          assert.ok(source !== null);
          assert.equal(source.font_italic, c.value, `источник font_italic=${c.state}`);
          assert.equal(source.font_underline, c.value, `источник font_underline=${c.state}`);
          assert.equal(source.font_strike, c.value, `источник font_strike=${c.state}`);
        }

        const { archive, manifest } = await exportSlice(
          ctx,
          [ctx.homeId, ...ids.values()],
          outPath,
        );
        for (const c of cases) {
          const manifestThought = manifest.thoughts.find((t) => t.id === ids.get(c.state));
          assert.ok(manifestThought, `мысль ${c.state} в манифесте`);
          assert.equal(manifestThought.font_italic, c.value, `манифест font_italic=${c.state}`);
          assert.equal(
            manifestThought.font_underline,
            c.value,
            `манифест font_underline=${c.state}`,
          );
          assert.equal(manifestThought.font_strike, c.value, `манифест font_strike=${c.state}`);
        }

        netB = await importIntoFreshNetwork(ctx, archive, stamp);
        const ndbB = openNetworkDb(ctx.dataDir, netB);
        for (const c of cases) {
          const importedId = importedThoughtId(ctx, netB, `${stamp} ${c.state}`);
          const thought = getThought(ndbB, importedId);
          assert.ok(thought !== null);
          assert.equal(thought.font_italic, c.value, `после импорта font_italic=${c.state}`);
          assert.equal(thought.font_underline, c.value, `после импорта font_underline=${c.state}`);
          assert.equal(thought.font_strike, c.value, `после импорта font_strike=${c.state}`);

          const restThought = await call(ctx, 'GET', `/networks/${netB}/thoughts/${importedId}`);
          assert.equal(restThought.status, 200, restThought.body);
          const card = dataOf(restThought);
          assert.equal(card.font_italic, c.value, `REST font_italic=${c.state}`);
          assert.equal(card.font_underline, c.value, `REST font_underline=${c.state}`);
          assert.equal(card.font_strike, c.value, `REST font_strike=${c.state}`);
        }
      } finally {
        rmSync(outPath, { force: true });
        if (netB !== null) closeNetworkDb(netB);
        await closeRestContext(ctx);
      }
    });

    it('thought_types.icon_kind переносится импортом и читается доменом/REST', async () => {
      const ctx = await buildRestContext();
      const outPath = path.join(tmpdir(), `etnx-attr-tkind-${randomUUID()}.etnx`);
      const stamp = `TKI ${randomUUID().slice(0, 6)}`;
      const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
      const dataUrl = `data:image/png;base64,${png.toString('base64')}`;
      let netB: string | null = null;
      try {
        const typeId = await createThoughtType(ctx, {
          name: `${stamp} тип`,
          icon: dataUrl,
          icon_kind: 'image',
        });
        const tId = await createThought(ctx, `${stamp} мысль`, typeId);

        const { archive, manifest } = await exportSlice(ctx, [ctx.homeId, tId], outPath);
        const manifestType = manifest.thought_types.find((t) => t.id === typeId);
        assert.ok(manifestType, 'тип в манифесте');
        assert.equal(manifestType.icon_kind, 'image', 'манифест несёт icon_kind');
        assert.equal(manifestType.icon, dataUrl, 'манифест несёт data-URL иконки');

        netB = await importIntoFreshNetwork(ctx, archive, stamp);
        const ndbB = openNetworkDb(ctx.dataDir, netB);
        const type = getThoughtType(ndbB, typeId);
        assert.ok(type !== null);
        assert.equal(type.icon_kind, 'image', 'доменное чтение отдаёт вид иконки');
        assert.equal(type.icon, dataUrl, 'иконка типа не повреждена');

        const restType = await call(ctx, 'GET', `/networks/${netB}/thought-types/${typeId}`);
        assert.equal(restType.status, 200, restType.body);
        assert.equal(dataOf(restType).icon_kind, 'image', 'REST-карточка типа отдаёт вид');
      } finally {
        rmSync(outPath, { force: true });
        if (netB !== null) closeNetworkDb(netB);
        await closeRestContext(ctx);
      }
    });

    it('thought_types.icon_color переносится импортом и читается доменом/REST', async () => {
      const ctx = await buildRestContext();
      const outPath = path.join(tmpdir(), `etnx-attr-tcolor-${randomUUID()}.etnx`);
      const stamp = `TCO ${randomUUID().slice(0, 6)}`;
      let netB: string | null = null;
      try {
        const typeId = await createThoughtType(ctx, {
          name: `${stamp} тип`,
          icon: 'star',
          icon_kind: 'icon',
          icon_color: '#112233',
        });
        const tId = await createThought(ctx, `${stamp} мысль`, typeId);

        const { archive, manifest } = await exportSlice(ctx, [ctx.homeId, tId], outPath);
        const manifestType = manifest.thought_types.find((t) => t.id === typeId);
        assert.ok(manifestType, 'тип в манифесте');
        assert.equal(manifestType.icon_color, '#112233', 'манифест несёт icon_color типа');

        netB = await importIntoFreshNetwork(ctx, archive, stamp);
        const ndbB = openNetworkDb(ctx.dataDir, netB);
        const type = getThoughtType(ndbB, typeId);
        assert.ok(type !== null);
        assert.equal(type.icon_color, '#112233', 'доменное чтение отдаёт цвет иконки типа');

        const restType = await call(ctx, 'GET', `/networks/${netB}/thought-types/${typeId}`);
        assert.equal(restType.status, 200, restType.body);
        assert.equal(dataOf(restType).icon_color, '#112233', 'REST-карточка типа отдаёт цвет');
      } finally {
        rmSync(outPath, { force: true });
        if (netB !== null) closeNetworkDb(netB);
        await closeRestContext(ctx);
      }
    });

    it('thought_types.comment_template_md переносится импортом и читается доменом/REST', async () => {
      const ctx = await buildRestContext();
      const outPath = path.join(tmpdir(), `etnx-attr-tpl-${randomUUID()}.etnx`);
      const stamp = `TPL ${randomUUID().slice(0, 6)}`;
      const template = `## ${stamp} шаблон\n\n- пункт`;
      let netB: string | null = null;
      try {
        const typeId = await createThoughtType(ctx, {
          name: `${stamp} тип`,
          comment_template_md: template,
        });
        const tId = await createThought(ctx, `${stamp} мысль`, typeId);

        const { archive, manifest } = await exportSlice(ctx, [ctx.homeId, tId], outPath);
        const manifestType = manifest.thought_types.find((t) => t.id === typeId);
        assert.ok(manifestType, 'тип в манифесте');
        assert.equal(manifestType.comment_template_md, template, 'манифест несёт шаблон');

        netB = await importIntoFreshNetwork(ctx, archive, stamp);
        const ndbB = openNetworkDb(ctx.dataDir, netB);
        const type = getThoughtType(ndbB, typeId);
        assert.ok(type !== null);
        assert.equal(type.comment_template_md, template, 'доменное чтение отдаёт шаблон');

        const restType = await call(ctx, 'GET', `/networks/${netB}/thought-types/${typeId}`);
        assert.equal(restType.status, 200, restType.body);
        assert.equal(dataOf(restType).comment_template_md, template, 'REST-карточка типа отдаёт шаблон');
      } finally {
        rmSync(outPath, { force: true });
        if (netB !== null) closeNetworkDb(netB);
        await closeRestContext(ctx);
      }
    });

    it('type_properties.side переносится: source и target у типов мысли, null у скаляра', async () => {
      const ctx = await buildRestContext();
      const outPath = path.join(tmpdir(), `etnx-attr-side-${randomUUID()}.etnx`);
      const stamp = `SID ${randomUUID().slice(0, 6)}`;
      let netB: string | null = null;
      try {
        const nid = ctx.networkId;
        // Один POST создаёт и свойство-связь, и парный тип связи.
        const linkProperty = await call(ctx, 'POST', `/networks/${nid}/properties`, {
          name: `${stamp} связан с`,
          value_type: 'link',
          name_forward: `${stamp} связан с`,
          name_reverse: `${stamp} связаны`,
        });
        assert.equal(linkProperty.status, 201, linkProperty.body);
        const linkPropId = dataOf(linkProperty).id as string;
        const linkTypeId = (dataOf(linkProperty).config as Json).link_type_id as string;

        const scalarProperty = await call(ctx, 'POST', `/networks/${nid}/properties`, {
          name: `${stamp} текст`,
          value_type: 'text',
        });
        assert.equal(scalarProperty.status, 201, scalarProperty.body);
        const scalarPropId = dataOf(scalarProperty).id as string;

        const sourceTypeId = await createThoughtType(ctx, { name: `${stamp} источник` });
        const targetTypeId = await createThoughtType(ctx, { name: `${stamp} назначение` });

        const attachSource = await call(
          ctx,
          'POST',
          `/networks/${nid}/thought-types/${sourceTypeId}/properties`,
          { property_id: linkPropId, side: 'source' },
        );
        assert.equal(attachSource.status, 201, attachSource.body);
        const attachTarget = await call(
          ctx,
          'POST',
          `/networks/${nid}/thought-types/${targetTypeId}/properties`,
          { property_id: linkPropId, side: 'target' },
        );
        assert.equal(attachTarget.status, 201, attachTarget.body);
        const attachScalar = await call(
          ctx,
          'POST',
          `/networks/${nid}/thought-types/${sourceTypeId}/properties`,
          { property_id: scalarPropId },
        );
        assert.equal(attachScalar.status, 201, attachScalar.body);

        const ta = await createThought(ctx, `${stamp} мысль A`, sourceTypeId);
        const tb = await createThought(ctx, `${stamp} мысль B`, targetTypeId);
        const link = await call(ctx, 'POST', `/networks/${nid}/thoughts/batch`, {
          ids: [ta],
          op: 'link_parents',
          args: { parent_ids: [tb], link_type_id: linkTypeId },
        });
        assert.equal(link.status, 200, link.body);

        const { archive, manifest } = await exportSlice(ctx, [ctx.homeId, ta, tb], outPath);
        const sourceBinding = manifest.type_properties.find(
          (p) => p.owner_id === sourceTypeId && p.property_id === linkPropId,
        );
        const targetBinding = manifest.type_properties.find(
          (p) => p.owner_id === targetTypeId && p.property_id === linkPropId,
        );
        const scalarBinding = manifest.type_properties.find(
          (p) => p.owner_id === sourceTypeId && p.property_id === scalarPropId,
        );
        assert.equal(sourceBinding?.side, 'source', 'манифест: привязка источника');
        assert.equal(targetBinding?.side, 'target', 'манифест: привязка назначения');
        assert.equal(scalarBinding?.side ?? null, null, 'манифест: у скаляра стороны нет');

        netB = await importIntoFreshNetwork(ctx, archive, stamp);
        const ndbB = openNetworkDb(ctx.dataDir, netB);

        // Физическая колонка — корень дефекта: читатель подставляет сторону из
        // legacy `config.direction`, поэтому проверяем и её, и доменное чтение.
        const physical = (ownerId: string, propertyId: string): string | null => {
          const row = ndbB
            .prepare(
              `SELECT side FROM type_properties
                WHERE owner_type = 'thought_type' AND owner_id = ? AND property_id = ?`,
            )
            .get(ownerId, propertyId) as { side: string | null } | undefined;
          assert.ok(row, `привязка ${ownerId}/${propertyId} импортирована`);
          return row.side;
        };
        assert.equal(physical(sourceTypeId, linkPropId), 'source', 'колонка: сторона источника');
        assert.equal(physical(targetTypeId, linkPropId), 'target', 'колонка: сторона назначения');
        assert.equal(physical(sourceTypeId, scalarPropId), null, 'колонка: у скаляра NULL');

        const sideOf = (ownerId: string, propertyId: string): string | null => {
          const binding = listTypeProperties(ndbB, 'thought_type', ownerId).find(
            (p) => p.property_id === propertyId,
          );
          assert.ok(binding, `доменная привязка ${ownerId}/${propertyId}`);
          return binding.side ?? null;
        };
        assert.equal(sideOf(sourceTypeId, linkPropId), 'source', 'домен: сторона источника');
        assert.equal(sideOf(targetTypeId, linkPropId), 'target', 'домен: сторона назначения');
        assert.equal(sideOf(sourceTypeId, scalarPropId), null, 'домен: у скаляра стороны нет');

        const restProps = await call(
          ctx,
          'GET',
          `/networks/${netB}/thought-types/${targetTypeId}/properties`,
        );
        assert.equal(restProps.status, 200, restProps.body);
        const restTarget = (restProps.json.data ?? []) as Json[];
        const restBinding = restTarget.find((p) => p.property_id === linkPropId);
        assert.ok(restBinding, 'REST-список привязок типа назначения');
        assert.equal(restBinding.side, 'target', 'REST-привязка отдаёт сторону назначения');
      } finally {
        rmSync(outPath, { force: true });
        if (netB !== null) closeNetworkDb(netB);
        await closeRestContext(ctx);
      }
    });
  },
);
