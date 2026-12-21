/**
 * 0.14.1, тех.проект bd349082 / задача Z1 (92903c26): свобода записи значений
 * свойств у владельцев-мыслей и параметр `side` для свойств-связей.
 *
 * Покрывает DoD задачи:
 *   * создание/правка/удаление внетипового скаляра через REST и MCP — у мысли
 *     с типом и без типа;
 *   * несуществующее имя свойства → `422 VALIDATION_ERROR` (REST и MCP);
 *   * внетиповое свойство-связь создаёт ребро через REST PUT и MCP
 *     `etn.properties.add`/`etn.thoughts.write`;
 *   * `side`: только технический адрес при совпадении display-имён РАЗНЫХ
 *     свойств сети (задача 74e94948); направление им не выбирается, у
 *     однозначного имени (включая симметричное) — 422 `details.field="side"`;
 *   * set-запись работает по живым рёбрам (корзинная цель не восстанавливается).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  createNetworkProperty,
  createTypeProperty,
  getLinkPropertyValues,
  listEffectiveTypeProperties,
} from '../src/domain/property-service.js';
import { createLinkType, updateLinkType } from '../src/domain/link-type-service.js';
import { createLink, getLink, updateLink } from '../src/domain/link-service.js';
import { createComment, getPermanentComment } from '../src/domain/comment-service.js';
import { createThoughtType } from '../src/domain/thought-type-service.js';
import { openNetworkDb } from '../src/db/network-db.js';

import {
  authHeaders,
  buildRestContext,
  closeRestContext,
  nativeAvailable,
  type RestTestContext,
} from './rest-helpers.js';
import {
  buildMcpContext,
  callOp,
  closeMcpContext,
  connectMcpClient,
  createThoughtViaWrite,
  toolJson,
  toolText,
} from './mcp-helpers.js';

const USER = 'user-1';

// ---------------------------------------------------------------------------
// REST
// ---------------------------------------------------------------------------

/** POST /properties — строка справочника. */
async function createProperty(
  ctx: RestTestContext,
  payload: Record<string, unknown>,
): Promise<{ id: string; name: string; config: Record<string, unknown> | null }> {
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/networks/${ctx.networkId}/properties`,
    headers: authHeaders(ctx),
    payload,
  });
  assert.equal(res.statusCode, 201, res.body);
  return res.json().data as { id: string; name: string; config: Record<string, unknown> | null };
}

/** POST /thoughts — мысль (опционально с типом), привязанная к HOME. */
async function createThought(
  ctx: RestTestContext,
  title: string,
  typeId?: string,
): Promise<string> {
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/networks/${ctx.networkId}/thoughts`,
    headers: authHeaders(ctx),
    payload: {
      title,
      ...(typeId === undefined ? {} : { type_id: typeId }),
      create_link: { direction: 'parent', target_thought_id: ctx.homeId },
    },
  });
  assert.equal(res.statusCode, 201, res.body);
  return (res.json().data as { id: string }).id;
}

async function putProperty(
  ctx: RestTestContext,
  thoughtId: string,
  key: string,
  value: unknown,
  side?: 'source' | 'target',
) {
  return ctx.app.inject({
    method: 'PUT',
    url: `/api/v1/networks/${ctx.networkId}/thoughts/${thoughtId}/properties/${encodeURIComponent(key)}`,
    headers: authHeaders(ctx),
    payload: { value, ...(side === undefined ? {} : { side }) },
  });
}

async function deleteProperty(
  ctx: RestTestContext,
  thoughtId: string,
  key: string,
  side?: 'source' | 'target',
) {
  return ctx.app.inject({
    method: 'DELETE',
    url:
      `/api/v1/networks/${ctx.networkId}/thoughts/${thoughtId}/properties/${encodeURIComponent(key)}` +
      (side === undefined ? '' : `?side=${side}`),
    headers: authHeaders(ctx),
  });
}

async function listProperties(
  ctx: RestTestContext,
  thoughtId: string,
): Promise<Array<Record<string, unknown>>> {
  const res = await ctx.app.inject({
    method: 'GET',
    url: `/api/v1/networks/${ctx.networkId}/thoughts/${thoughtId}/properties`,
    headers: authHeaders(ctx),
  });
  assert.equal(res.statusCode, 200, res.body);
  return res.json().data as Array<Record<string, unknown>>;
}

describe(
  '0.14.1 — свобода записи значений свойств и side (REST)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('внетиповой скаляр: создание, правка, удаление у мысли с типом и без; 422 для несуществующего', async () => {
      const ctx = await buildRestContext();
      try {
        const prop = await createProperty(ctx, { name: 'период проживания', value_type: 'text' });
        const typeId = createThoughtType(ctx.ndb, { name: 'Квартира-freedom' }, USER).id;
        const typed = await createThought(ctx, 'Квартира', typeId);
        const untyped = await createThought(ctx, 'Конспект');

        for (const thoughtId of [typed, untyped]) {
          // Создание значения вне типа.
          const created = await putProperty(ctx, thoughtId, 'период проживания', '2010–2019');
          assert.equal(created.statusCode, 200, created.body);
          assert.equal((created.json().data as { outside_type: boolean }).outside_type, true);

          const listed = await listProperties(ctx, thoughtId);
          const value = listed.find((v) => v.property_id === prop.id);
          assert.ok(value !== undefined, 'значение видно в чтении');
          assert.equal(value.value, '2010–2019');
          assert.equal(value.outside_type, true);

          // Правка внетипового значения.
          const edited = await putProperty(ctx, thoughtId, 'период проживания', '2010–2024');
          assert.equal(edited.statusCode, 200, edited.body);
          assert.equal(
            (await listProperties(ctx, thoughtId)).find((v) => v.property_id === prop.id)?.value,
            '2010–2024',
          );

          // Удаление любого значения, включая вне типа.
          const removed = await deleteProperty(ctx, thoughtId, 'период проживания');
          assert.equal(removed.statusCode, 204);
          assert.equal(
            (await listProperties(ctx, thoughtId)).find((v) => v.property_id === prop.id),
            undefined,
          );
        }

        // Несуществующее имя — единственный 422 записи.
        const missingPut = await putProperty(ctx, typed, 'нет такого свойства', 'x');
        assert.equal(missingPut.statusCode, 422, missingPut.body);
        assert.equal((missingPut.json() as { error: { code: string } }).error.code, 'VALIDATION_ERROR');
        const missingDelete = await deleteProperty(ctx, typed, 'нет такого свойства');
        assert.equal(missingDelete.statusCode, 422, missingDelete.body);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('config.options — рекомендация: значение вне списка принимается (одиночное и множественное)', async () => {
      const ctx = await buildRestContext();
      try {
        const single = await createProperty(ctx, {
          name: 'город-рекомендация',
          value_type: 'text',
          config: { options: ['Москва', 'Санкт-Петербург'] },
        });
        const multiple = await createProperty(ctx, {
          name: 'города-рекомендация',
          value_type: 'text',
          config: { options: ['Москва', 'Санкт-Петербург'], multiple: true },
        });
        const thoughtId = await createThought(ctx, 'Заметка с городами');

        const valueOf = async (propertyId: string): Promise<unknown> =>
          (await listProperties(ctx, thoughtId)).find((v) => v.property_id === propertyId)?.value;

        // Одиночное: создание значения вне списка.
        const createdSingle = await putProperty(ctx, thoughtId, 'город-рекомендация', 'Казань');
        assert.equal(createdSingle.statusCode, 200, createdSingle.body);
        assert.equal(await valueOf(single.id), 'Казань', 'значение вне списка прочитано как есть');

        // Замена на другое значение вне списка.
        const replacedSingle = await putProperty(ctx, thoughtId, 'город-рекомендация', 'Тверь');
        assert.equal(replacedSingle.statusCode, 200, replacedSingle.body);
        assert.equal(await valueOf(single.id), 'Тверь', 'замена вне списка прочитана как есть');

        // Множественное текстовое: строка нормализуется в массив из одного.
        const createdMultiple = await putProperty(
          ctx,
          thoughtId,
          'города-рекомендация',
          'Москва, Казань',
        );
        assert.equal(createdMultiple.statusCode, 200, createdMultiple.body);
        assert.deepEqual(await valueOf(multiple.id), ['Москва, Казань']);

        // Замена набора на значения вне списка.
        const replacedMultiple = await putProperty(
          ctx,
          thoughtId,
          'города-рекомендация',
          'Тверь, Казань',
        );
        assert.equal(replacedMultiple.statusCode, 200, replacedMultiple.body);
        assert.deepEqual(await valueOf(multiple.id), ['Тверь, Казань']);

        // Значение из списка тоже принимается (контроль).
        const inList = await putProperty(ctx, thoughtId, 'город-рекомендация', 'Москва');
        assert.equal(inList.statusCode, 200, inList.body);
        assert.equal(await valueOf(single.id), 'Москва');
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('внетиповое свойство-связь создаёт ребро через REST PUT', async () => {
      const ctx = await buildRestContext();
      try {
        const prop = createNetworkProperty(
          ctx.ndb,
          {
            name: 'читал в',
            value_type: 'link',
            name_forward: 'читал в',
            name_reverse: 'читальный зал',
          },
          USER,
        );
        const linkTypeId = (prop.config?.link_type_id ?? '') as string;
        const owner = await createThought(ctx, 'Конспект-связь');
        const hall = await createThought(ctx, 'Зал №3');

        const put = await putProperty(ctx, owner, 'читал в', hall);
        assert.equal(put.statusCode, 200, put.body);
        assert.deepEqual(
          getLinkPropertyValues(ctx.ndb, 'thought', owner, linkTypeId, 'out').map(
            (v) => v.target_id,
          ),
          [hall],
          'ребро владелец → цель создано',
        );

        const listed = await listProperties(ctx, owner);
        // Проекция ребра вне типа: реестровое свойство не привязано к типу,
        // поэтому строка идёт по паре (тип связи + направление) — имя из типа
        // связи, property_id у внетиповой проекции пуст
        // (см. `listThoughtLinkProperties`, шаг 3).
        const linkRow = listed.find(
          (v) => v.property_name === 'читал в' && v.value_type === 'link',
        );
        assert.ok(linkRow !== undefined, 'свойство-связь видно в чтении');
        assert.equal(linkRow.outside_type, true);
        assert.equal(linkRow.count, 1);

        const removed = await deleteProperty(ctx, owner, 'читал в');
        assert.equal(removed.statusCode, 204);
        assert.equal(getLinkPropertyValues(ctx.ndb, 'thought', owner, linkTypeId, 'out').length, 0);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('self-ссылка: 422 с field/reason для конкретного текста (884919f6)', async () => {
      const ctx = await buildRestContext();
      try {
        createNetworkProperty(
          ctx.ndb,
          {
            name: 'Прикреплено self 8849',
            value_type: 'link',
            name_forward: 'Прикреплено self 8849',
            name_reverse: 'Прикреплено self 8849 обратно',
          },
          USER,
        );
        const owner = await createThought(ctx, 'Мысль self 8849');
        const res = await putProperty(ctx, owner, 'Прикреплено self 8849', owner);
        assert.equal(res.statusCode, 422, res.body);
        const body = res.json() as {
          error: {
            message: string;
            details: { key?: string; ref?: string; field?: string; reason?: string };
          };
        };
        assert.equal(body.error.details.field, 'value');
        assert.equal(body.error.details.reason, 'self-link');
        assert.equal(body.error.details.key, 'Прикреплено self 8849');
        assert.equal(body.error.details.ref, owner);
        assert.match(body.error.message, /cannot link a thought to itself/);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('side адресует сторону симметричного свойства-связи; сверка при удалении', async () => {
      const ctx = await buildRestContext();
      try {
        const prop = createNetworkProperty(
          ctx.ndb,
          {
            name: 'см. также',
            value_type: 'link',
            name_forward: 'см. также',
            name_reverse: 'см. также',
          },
          USER,
        );
        const linkTypeId = (prop.config?.link_type_id ?? '') as string;
        const owner = await createThought(ctx, 'Тема');
        const first = await createThought(ctx, 'Смежная тема 1');
        const second = await createThought(ctx, 'Смежная тема 2');

        // Ни одной живой стороны: без side работает config.direction (out).
        const defaultSide = await putProperty(ctx, owner, 'см. также', first);
        assert.equal(defaultSide.statusCode, 200, defaultSide.body);
        assert.deepEqual(
          getLinkPropertyValues(ctx.ndb, 'thought', owner, linkTypeId, 'out').map((v) => v.target_id),
          [first],
        );

        // Одна живая сторона: без side направление выводится из неё (out).
        const inferred = await putProperty(ctx, owner, 'см. также', first);
        assert.equal(inferred.statusCode, 200, inferred.body);

        // Создание ОТСУТСТВУЮЩЕЙ стороны — side=target, без сверки.
        const targetSide = await putProperty(ctx, owner, 'см. также', second, 'target');
        assert.equal(targetSide.statusCode, 200, targetSide.body);
        assert.deepEqual(
          getLinkPropertyValues(ctx.ndb, 'thought', owner, linkTypeId, 'in').map((v) => v.target_id),
          [second],
        );

        // Обе стороны живы — без side имя неоднозначно, 422.
        const ambiguous = await putProperty(ctx, owner, 'см. также', first);
        assert.equal(ambiguous.statusCode, 422, ambiguous.body);
        assert.equal(
          (ambiguous.json() as { error: { code: string; details?: { field?: string } } }).error.details
            ?.field,
          'side',
        );

        // Удаление по каждой стороне отдельно: снимается только она.
        const deleteTarget = await deleteProperty(ctx, owner, 'см. также', 'target');
        assert.equal(deleteTarget.statusCode, 204);
        assert.equal(getLinkPropertyValues(ctx.ndb, 'thought', owner, linkTypeId, 'in').length, 0);
        assert.equal(getLinkPropertyValues(ctx.ndb, 'thought', owner, linkTypeId, 'out').length, 1);

        // Сверка при удалении: указанная сторона пуста, а рёбра есть на
        // противоположной — 422 (а не молчаливый no-op).
        const mismatch = await deleteProperty(ctx, owner, 'см. также', 'target');
        assert.equal(mismatch.statusCode, 422, mismatch.body);

        const deleteSource = await deleteProperty(ctx, owner, 'см. также', 'source');
        assert.equal(deleteSource.statusCode, 204);
        assert.equal(getLinkPropertyValues(ctx.ndb, 'thought', owner, linkTypeId, 'out').length, 0);

        // Несимметричное имя + side ДРУГОЙ стороны: при записи `side` — адрес,
        // имя лишь резолвит свойство; 422 «сторона противоречит имени» нет
        // (ошибка d9bc6012) — ребро ложится на указанную сторону.
        const asymmetric = createNetworkProperty(
          ctx.ndb,
          {
            name: 'ссылается на',
            value_type: 'link',
            name_forward: 'ссылается на',
            name_reverse: 'сослано из',
          },
          USER,
        );
        const picked = await putProperty(ctx, owner, 'ссылается на', first, 'target');
        assert.equal(picked.statusCode, 200, picked.body);
        const asymmetricTypeId = asymmetric.config?.link_type_id as string;
        assert.deepEqual(
          getLinkPropertyValues(ctx.ndb, 'thought', owner, asymmetricTypeId, 'in').map(
            (v) => v.target_id,
          ),
          [first],
          'реестровое имя + side=target создаёт рёбра целевой стороны',
        );
        // Чтение показывает имя ЭТОЙ стороны — та же пара «имя + сторона», что
        // видит пользователь в строке свойства.
        const readAsymmetric = (await listProperties(ctx, owner)).find(
          (entry) => entry.property_id === asymmetric.id,
        );
        assert.equal(readAsymmetric?.property_name, 'сослано из');
        assert.equal(readAsymmetric?.side, 'target');

        // Типовая привязка со стороной target: живая сторона одна (по
        // привязке), обеих сторон нет — без side пишется сторона привязки (in).
        const symType = createThoughtType(ctx.ndb, { name: 'Тема-тип' }, USER);
        const boundProp = createNetworkProperty(
          ctx.ndb,
          {
            name: 'связано с',
            value_type: 'link',
            name_forward: 'связано с',
            name_reverse: 'связано с',
          },
          USER,
        );
        createTypeProperty(
          ctx.ndb,
          'thought_type',
          symType.id,
          { key: 'связано с', value_type: 'link', side: 'target' },
          USER,
        );
        const typedOwner = await createThought(ctx, 'Типизированная тема', symType.id);
        const typedPeer = await createThought(ctx, 'Тема-сосед');
        const byBinding = await putProperty(ctx, typedOwner, 'связано с', typedPeer);
        assert.equal(byBinding.statusCode, 200, byBinding.body);
        const boundLinkTypeId = boundProp.config?.link_type_id as string;
        assert.deepEqual(
          getLinkPropertyValues(ctx.ndb, 'thought', typedOwner, boundLinkTypeId, 'in').map(
            (v) => v.target_id,
          ),
          [typedPeer],
          'без side создаётся сторона привязки',
        );
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('ограничение цели по привязке действует и при явном side; пара «имя видимой стороны + side» (d9bc6012, круг 2)', async () => {
      const ctx = await buildRestContext();
      try {
        // Доработка круга 2: явный `side` приоритетен как АДРЕС ребра, но НЕ
        // отменяет валидацию цели по привязке — ограничение берётся с
        // ПРОТИВОПОЛОЖНОЙ стороны той привязки, на которой стоит владелец.
        // Сеть как в справочнике ETN: задача/ошибка — источник (прямая
        // «версия»), версия — назначение (обратная «работы версии»).
        const versionType = createThoughtType(ctx.ndb, { name: 'Версия d9r' }, USER);
        const taskType = createThoughtType(ctx.ndb, { name: 'Задача d9r' }, USER);
        const prop = createNetworkProperty(
          ctx.ndb,
          {
            name: 'версия',
            value_type: 'link',
            name_forward: 'версия',
            name_reverse: 'работы версии',
          },
          USER,
        );
        createTypeProperty(
          ctx.ndb,
          'thought_type',
          taskType.id,
          { key: 'версия', value_type: 'link', side: 'source' },
          USER,
        );
        createTypeProperty(
          ctx.ndb,
          'thought_type',
          versionType.id,
          { key: 'версия', value_type: 'link', side: 'target' },
          USER,
        );
        const linkTypeId = prop.config?.link_type_id as string;
        const task = await createThought(ctx, 'Задача в версии d9r', taskType.id);
        const taskPeer = await createThought(ctx, 'Задача-сосед d9r', taskType.id);
        const version = await createThought(ctx, 'Версия 0.14.1 d9r', versionType.id);
        const inTargets = () =>
          getLinkPropertyValues(ctx.ndb, 'thought', task, linkTypeId, 'in').map(
            (v) => v.target_id,
          );
        const outTargets = () =>
          getLinkPropertyValues(ctx.ndb, 'thought', task, linkTypeId, 'out').map(
            (v) => v.target_id,
          );

        // 1) Пользовательский сценарий: клиент после фикса круга 1 шлёт имя
        //    ВИДИМОЙ обратной строки + side=target, значение — версия. Строка
        //    внетиповая (у типа задачи привязки стороны target нет) — реестрового
        //    ограничения у неё нет, ребро создаётся.
        const clientPair = await putProperty(ctx, task, 'работы версии', version, 'target');
        assert.equal(clientPair.statusCode, 200, clientPair.body);
        assert.deepEqual(
          inTargets(),
          [version],
          'пара «имя обратной стороны + side=target» пишет рёбра стороны назначения',
        );
        // Чтение отдаёт ДВЕ строки одного свойства: типовую прямую «версия» с
        // нулём и внетиповую обратную «работы версии» с живым ребром — именно
        // её видит пользователь, выбирая строку в таблице массового назначения.
        const readRows = (await listProperties(ctx, task)).filter(
          (entry) => entry.property_id === prop.id,
        );
        const readTarget = readRows.find((entry) => entry.side === 'target');
        assert.equal(readTarget?.property_name, 'работы версии');
        assert.equal(readTarget?.count, 1);
        assert.equal(readTarget?.outside_type, true);
        assert.equal(readRows.find((entry) => entry.side === 'source')?.count, 0);

        // 2) Реестровое (типовое) имя «версия» + явный противоположный
        //    side=target. Тип цели НЕ проверяется (ревизия 11.12.2026, ошибка
        //    55853d6e): версия — существующая мысль, ребро создаётся.
        const registryReverse = await putProperty(ctx, task, 'версия', version, 'target');
        assert.equal(registryReverse.statusCode, 200, registryReverse.body);
        assert.deepEqual(
          inTargets(),
          [version],
          'тип цели не ограничен: версия принимается стороной назначения',
        );

        // 3) Та же сторона target с допустимой целью (задача) — 200; set-запись
        //    заменяет набор входящих рёбер.
        const registryReverseOk = await putProperty(ctx, task, 'версия', taskPeer, 'target');
        assert.equal(registryReverseOk.statusCode, 200, registryReverseOk.body);
        assert.deepEqual(inTargets(), [taskPeer]);

        // 4) Прямая сторона: любая существующая цель принимается и при явном
        //    side=source — тип цели не ограничен (ревизия 11.12.2026).
        const forwardAny = await putProperty(ctx, task, 'версия', taskPeer, 'source');
        assert.equal(forwardAny.statusCode, 200, forwardAny.body);
        assert.deepEqual(outTargets(), [taskPeer], 'задача-цель принята на прямой стороне');
        const forward = await putProperty(ctx, task, 'версия', version);
        assert.equal(forward.statusCode, 200, forward.body);
        assert.deepEqual(outTargets(), [version]);

        // 5) Несуществующее свойство — по-прежнему 422 (спека 906a29c9).
        const missing = await putProperty(ctx, task, 'нет такого свойства d9r', version);
        assert.equal(missing.statusCode, 422, missing.body);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('коллизия display-имён разных свойств сети: русский текст и details.reason (d9bc6012, круг 2)', async () => {
      const ctx = await buildRestContext();
      try {
        // Два РАЗНЫХ свойства-связи. После переименования типов связи их
        // display-имя сходится в «rel», а привязки стоят на ОДНОЙ стороне —
        // значит даже явный side не выбирает одно свойство: 422 с
        // машиночитаемой причиной и русским текстом (его читают и MCP/REST-
        // клиенты, английской фразы быть не должно).
        const ownerType = createThoughtType(ctx.ndb, { name: 'Тема коллизии d9r' }, USER);
        const spareType = createThoughtType(ctx.ndb, { name: 'Тема без привязок d9r' }, USER);
        const first = createNetworkProperty(
          ctx.ndb,
          {
            name: 'rel-prop-1 d9r',
            value_type: 'link',
            name_forward: 'rel-one-fwd d9r',
            name_reverse: 'rel-one-rev d9r',
          },
          USER,
        );
        const second = createNetworkProperty(
          ctx.ndb,
          {
            name: 'rel-prop-2 d9r',
            value_type: 'link',
            name_forward: 'rel-two-fwd d9r',
            name_reverse: 'rel-two-rev d9r',
          },
          USER,
        );
        createTypeProperty(
          ctx.ndb,
          'thought_type',
          ownerType.id,
          { key: 'rel-one-fwd d9r', value_type: 'link', side: 'source' },
          USER,
        );
        createTypeProperty(
          ctx.ndb,
          'thought_type',
          ownerType.id,
          { key: 'rel-two-fwd d9r', value_type: 'link', side: 'source' },
          USER,
        );
        updateLinkType(
          ctx.ndb,
          first.config?.link_type_id as string,
          { name_forward: 'rel d9r' },
          undefined,
          USER,
        );
        updateLinkType(
          ctx.ndb,
          second.config?.link_type_id as string,
          { name_forward: 'rel d9r' },
          undefined,
          USER,
        );
        const owner = await createThought(ctx, 'Владелец коллизии d9r', ownerType.id);
        const spare = await createThought(ctx, 'Свободная тема d9r', spareType.id);
        const value = await createThought(ctx, 'Значение коллизии d9r', spareType.id);

        // Типовой ключ + side: фильтр по стороне оставляет ДВЕ записи.
        const typed = await putProperty(ctx, owner, 'rel d9r', value, 'source');
        assert.equal(typed.statusCode, 422, typed.body);
        const typedBody = typed.json() as {
          error: { message: string; details: { field?: string; reason?: string } };
        };
        assert.equal(typedBody.error.details.field, 'property');
        assert.equal(typedBody.error.details.reason, 'property-ambiguous');
        assert.match(typedBody.error.message, /used by several network properties/);
        assert.doesNotMatch(typedBody.error.message, /ambiguous|source|target/i);

        // Внетиповой display-ключ у мысли без привязок — та же коллизия.
        const outside = await putProperty(ctx, spare, 'rel d9r', value);
        assert.equal(outside.statusCode, 422, outside.body);
        const outsideBody = outside.json() as {
          error: { message: string; details: { reason?: string } };
        };
        assert.equal(outsideBody.error.details.reason, 'property-ambiguous');
        assert.doesNotMatch(outsideBody.error.message, /ambiguous|source|target/i);

        // Сужение по стороне не помогает: оба свойства адресуют ОДНУ сторону
        // (name_forward), поэтому с явным side коллизия остаётся настоящей —
        // 422 (0.14.1, круг 3 d9bc6012; спека 906a29c9 v13, п.3).
        const outsideSide = await putProperty(ctx, spare, 'rel d9r', value, 'source');
        assert.equal(outsideSide.statusCode, 422, outsideSide.body);
        assert.equal(
          (outsideSide.json() as { error: { details: { reason?: string } } }).error.details.reason,
          'property-ambiguous',
        );
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('владелец и цель любого типа свободны: тип цели при записи не проверяется (ревизия 11.12.2026)', async () => {
      const ctx = await buildRestContext();
      try {
        // Тип ВЛАДЕЛЬЦА не проверялся и не проверяется (ADR cb95fb4e); тип ЦЕЛИ
        // снят с проверки записи (ревизия 11.12.2026, ошибка 55853d6e) — набор
        // привязок остался подсказкой пикера.
        const taskType = createThoughtType(ctx.ndb, { name: 'Задача-владелец d9' }, USER);
        const versionType = createThoughtType(ctx.ndb, { name: 'Версия-цель d9' }, USER);
        const prop = createNetworkProperty(
          ctx.ndb,
          {
            name: 'версия владельца',
            value_type: 'link',
            name_forward: 'версия владельца',
            name_reverse: 'работы версии владельца',
          },
          USER,
        );
        createTypeProperty(
          ctx.ndb,
          'thought_type',
          taskType.id,
          { key: 'версия владельца', value_type: 'link', side: 'source' },
          USER,
        );
        createTypeProperty(
          ctx.ndb,
          'thought_type',
          versionType.id,
          { key: 'версия владельца', value_type: 'link', side: 'target' },
          USER,
        );
        const linkTypeId = prop.config?.link_type_id as string;

        const task = await createThought(ctx, 'Задача-владелец', taskType.id);
        const taskPeer = await createThought(ctx, 'Задача-сосед', taskType.id);
        const versionOwner = await createThought(ctx, 'Версия-владелец', versionType.id);
        const versionTarget = await createThought(ctx, 'Версия-цель', versionType.id);

        // Владелец — представитель ЦЕЛЕВОГО типа: у его типа есть привязка
        // (сторона target), но отказа по типу владельца нет — значение
        // записывается (уточнение заказчика: «свойство можно назначить даже
        // самой мысли-версии»). Прямое имя адресует сторону источника, цель —
        // версия: цЕль ограничению не противоречит.
        const ownerIsTarget = await putProperty(
          ctx,
          versionOwner,
          'версия владельца',
          versionTarget,
        );
        assert.equal(ownerIsTarget.statusCode, 200, ownerIsTarget.body);
        assert.deepEqual(
          getLinkPropertyValues(ctx.ndb, 'thought', versionOwner, linkTypeId, 'out').map(
            (v) => v.target_id,
          ),
          [versionTarget],
          'свойство назначено мысли-версии — без 422 по типу владельца',
        );

        // Тип цели не ограничен: задача как цель прямой строки принимается.
        const anyTarget = await putProperty(ctx, task, 'версия владельца', taskPeer);
        assert.equal(anyTarget.statusCode, 200, anyTarget.body);
        assert.deepEqual(
          getLinkPropertyValues(ctx.ndb, 'thought', task, linkTypeId, 'out').map(
            (v) => v.target_id,
          ),
          [taskPeer],
        );
        const rightTarget = await putProperty(ctx, task, 'версия владельца', versionTarget);
        assert.equal(rightTarget.statusCode, 200, rightTarget.body);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('симметричное имя с двумя записями набора типа и без живых рёбер: PUT без side проходит', async () => {
      const ctx = await buildRestContext();
      try {
        // Симметричный тип связи: привязка source у родительского типа и
        // материализованное target-зеркало у дочернего дают ДВЕ записи
        // эффективного набора с одним ключом ещё до появления рёбер.
        const parent = createThoughtType(ctx.ndb, { name: 'Тема-родитель' }, USER);
        const child = createThoughtType(
          ctx.ndb,
          { name: 'Тема-потомок', parent_id: parent.id },
          USER,
        );
        const linkType = createLinkType(
          ctx.ndb,
          { name_forward: 'связано с', name_reverse: 'связано с' },
          USER,
        );
        createTypeProperty(
          ctx.ndb,
          'thought_type',
          parent.id,
          {
            key: 'связано с',
            value_type: 'link',
            side: 'source',
            config: {
              link_type_id: linkType.id,
              allowed_target_type_ids: [child.id],
            },
          },
          USER,
        );

        const effective = listEffectiveTypeProperties(ctx.ndb, 'thought_type', child.id).filter(
          (d) => d.key === 'связано с',
        );
        assert.equal(effective.length, 2, 'две записи эффективного набора (source + target)');

        const owner = await createThought(ctx, 'Потомок-владелец', child.id);
        const peer = await createThought(ctx, 'Сосед', child.id);
        // Живых рёбер нет — side не требуется, сторона выводится (config → out).
        const put = await putProperty(ctx, owner, 'связано с', peer);
        assert.equal(put.statusCode, 200, put.body);
        assert.deepEqual(
          getLinkPropertyValues(ctx.ndb, 'thought', owner, linkType.id, 'out').map(
            (v) => v.target_id,
          ),
          [peer],
        );
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('read-time зеркало (allowed_target_type_ids включает сам тип) не требует side без живых рёбер', async () => {
      const ctx = await buildRestContext();
      try {
        // Явная привязка source + СИНТЕТИЧЕСКОЕ read-time зеркало (target,
        // config.direction: 'in') — две записи одного свойства с одним ключом.
        // Без живых рёбер 422 быть не должно: направление задаёт ЯВНАЯ запись.
        const typeId = createThoughtType(ctx.ndb, { name: 'Тип-самозеркало' }, USER).id;
        const linkType = createLinkType(
          ctx.ndb,
          { name_forward: 'связано с', name_reverse: 'связано с' },
          USER,
        );
        createTypeProperty(
          ctx.ndb,
          'thought_type',
          typeId,
          {
            key: 'связано с',
            value_type: 'link',
            side: 'source',
            config: {
              link_type_id: linkType.id,
              allowed_target_type_ids: [typeId],
            },
          },
          USER,
        );

        const effective = listEffectiveTypeProperties(ctx.ndb, 'thought_type', typeId).filter(
          (d) => d.key === 'связано с',
        );
        assert.equal(effective.length, 2, 'явная привязка + read-time зеркало');
        assert.equal(effective.filter((d) => d.mirrored === true).length, 1, 'зеркало синтетическое');

        const owner = await createThought(ctx, 'Владелец-зеркало', typeId);
        const peer = await createThought(ctx, 'Сосед-зеркало', typeId);
        const put = await putProperty(ctx, owner, 'связано с', peer);
        assert.equal(put.statusCode, 200, put.body);
        assert.deepEqual(
          getLinkPropertyValues(ctx.ndb, 'thought', owner, linkType.id, 'out').map(
            (v) => v.target_id,
          ),
          [peer],
        );
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('коллизия имён разных свойств: без side 422, с side выбирается свойство', async () => {
      const ctx = await buildRestContext();
      try {
        const typeId = createThoughtType(ctx.ndb, { name: 'Тип-коллизия' }, USER).id;
        // Два разных свойства с разными реестровыми именами. После переименования
        // типов связи их DISPLAY-имена сходятся в 'rel': LT1 — прямое имя
        // (source-привязка), LT2 — обратное (target-привязка).
        const rp1 = createNetworkProperty(
          ctx.ndb,
          {
            name: 'rel-prop-1',
            value_type: 'link',
            name_forward: 'rel-one-fwd',
            name_reverse: 'rel-one-rev',
          },
          USER,
        );
        const rp2 = createNetworkProperty(
          ctx.ndb,
          {
            name: 'rel-prop-2',
            value_type: 'link',
            name_forward: 'rel-two-fwd',
            name_reverse: 'rel-two-rev',
          },
          USER,
        );
        const lt1Id = rp1.config?.link_type_id as string;
        const lt2Id = rp2.config?.link_type_id as string;
        const p1 = createTypeProperty(
          ctx.ndb,
          'thought_type',
          typeId,
          { key: 'rel-one-fwd', value_type: 'link', side: 'source' },
          USER,
        );
        const p2 = createTypeProperty(
          ctx.ndb,
          'thought_type',
          typeId,
          { key: 'rel-two-fwd', value_type: 'link', side: 'target' },
          USER,
        );
        updateLinkType(ctx.ndb, lt1Id, { name_forward: 'rel' }, undefined, USER);
        updateLinkType(ctx.ndb, lt2Id, { name_reverse: 'rel' }, undefined, USER);

        const effective = listEffectiveTypeProperties(ctx.ndb, 'thought_type', typeId).filter(
          (d) => d.key === 'rel',
        );
        assert.equal(effective.length, 2, 'две записи разных свойств с одним ключом');

        const owner = await createThought(ctx, 'Владелец-коллизия', typeId);
        const peer = await createThought(ctx, 'Сосед-коллизия', typeId);

        // Без side — честный 422: авто-вывод запрещён для разных свойств.
        const ambiguous = await putProperty(ctx, owner, 'rel', peer);
        assert.equal(ambiguous.statusCode, 422, ambiguous.body);
        assert.equal(
          (ambiguous.json() as { error: { code: string; details?: { field?: string } } }).error
            .details?.field,
          'side',
        );

        // side=target выбирает P2 (target-привязка).
        const bySide = await putProperty(ctx, owner, 'rel', peer, 'target');
        assert.equal(bySide.statusCode, 200, bySide.body);
        assert.deepEqual(
          getLinkPropertyValues(ctx.ndb, 'thought', owner, lt2Id, 'in').map((v) => v.target_id),
          [peer],
        );
        assert.equal(getLinkPropertyValues(ctx.ndb, 'thought', owner, lt1Id, 'out').length, 0);
        assert.notEqual(p1.property_id, p2.property_id);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('set-запись работает по живым рёбрам: цель в корзине не восстанавливается и не удаляется', async () => {
      const ctx = await buildRestContext();
      try {
        const prop = createNetworkProperty(
          ctx.ndb,
          {
            name: 'зависит от',
            value_type: 'link',
            name_forward: 'зависит от',
            name_reverse: 'используется в',
          },
          USER,
        );
        const linkTypeId = (prop.config?.link_type_id ?? '') as string;
        const owner = await createThought(ctx, 'Задача-set');
        const b = await createThought(ctx, 'Компонент B');
        const c = await createThought(ctx, 'Компонент C');

        assert.equal((await putProperty(ctx, owner, 'зависит от', [b, c])).statusCode, 200);
        // Корзина создаётся явной командой корзины: умное удаление цели в
        // основе физическое (0.14.1, ADR a967d865).
        const cLink = getLinkPropertyValues(ctx.ndb, 'thought', owner, linkTypeId, 'out').find(
          (value) => value.target_id === c,
        );
        assert.ok(cLink !== undefined);
        const trashed = await ctx.app.inject({
          method: 'PATCH',
          url: `/api/v1/networks/${ctx.networkId}/links/${cLink.link_id}`,
          headers: authHeaders(ctx),
          payload: { marked_for_deletion: true },
        });
        assert.equal(trashed.statusCode, 200, trashed.body);
        // Возврат c набором: корзинная цель не восстанавливается и не удаляется.
        const again = await putProperty(ctx, owner, 'зависит от', [b, c]);
        assert.equal(again.statusCode, 200);
        assert.equal(
          getLinkPropertyValues(ctx.ndb, 'thought', owner, linkTypeId, 'out').length,
          1,
          'живой набор — только b',
        );
        assert.equal(
          getLinkPropertyValues(ctx.ndb, 'thought', owner, linkTypeId, 'out')[0]?.target_id,
          b,
        );
      } finally {
        await closeRestContext(ctx);
      }
    });
  },
);

// ---------------------------------------------------------------------------
// MCP
// ---------------------------------------------------------------------------

describe(
  '0.14.1 — свобода записи значений свойств и side (MCP)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('etn.thoughts.write: внетиповой скаляр у мысли с типом и без; правка; null очищает; 422 неизвестного', async () => {
      const ctx = await buildMcpContext();
      try {
        const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
        const prop = createNetworkProperty(
          ndb,
          { name: 'читальный зал', value_type: 'text' },
          ctx.adminId,
        );
        const typeId = createThoughtType(ndb, { name: 'Конспект-freedom' }, ctx.adminId).id;

        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const typed = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Конспект с типом',
            type_id: typeId,
          });
          const untyped = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Конспект без типа',
          });

          for (const thoughtId of [typed.id, untyped.id]) {
            const created = await handle.client.callTool({
              name: 'etn.thoughts.write',
              arguments: {
                network_id: ctx.networkId,
                thoughts: [{ thought_id: thoughtId, properties: { 'читальный зал': '№3' } }],
              },
            });
            assert.notEqual(created.isError, true, toolText(created));

            const readCard = async (): Promise<
              Array<{ property_id: string; value: unknown; outside_type?: boolean }>
            > => {
              const res = await handle.client.callTool({
                name: 'etn.thoughts.get',
                arguments: { network_id: ctx.networkId, thought_id: thoughtId },
              });
              return toolJson<{
                properties: Array<{ property_id: string; value: unknown; outside_type?: boolean }>;
              }>(res).properties;
            };

            const row = (await readCard()).find((p) => p.property_id === prop.id);
            assert.ok(row !== undefined, 'значение вне типа видно в карточке');
            assert.equal(row.value, '№3');
            assert.equal(row.outside_type, true);

            // Правка.
            const edited = await handle.client.callTool({
              name: 'etn.thoughts.write',
              arguments: {
                network_id: ctx.networkId,
                thoughts: [{ thought_id: thoughtId, properties: { 'читальный зал': '№7' } }],
              },
            });
            assert.notEqual(edited.isError, true, toolText(edited));
            assert.equal((await readCard()).find((p) => p.property_id === prop.id)?.value, '№7');

            // Удаление значения — null.
            const cleared = await handle.client.callTool({
              name: 'etn.thoughts.write',
              arguments: {
                network_id: ctx.networkId,
                thoughts: [{ thought_id: thoughtId, properties: { 'читальный зал': null } }],
              },
            });
            assert.notEqual(cleared.isError, true, toolText(cleared));
            // Запись `null` очищает значение (строка остаётся с value: null —
            // так же, как у любого скаляра после очистки).
            assert.equal(
              (await readCard()).find((p) => p.property_id === prop.id)?.value,
              null,
              'значение очищено',
            );
          }

          // Несуществующее имя — 422, неявного создания нет.
          const missing = await handle.client.callTool({
            name: 'etn.thoughts.write',
            arguments: {
              network_id: ctx.networkId,
              thoughts: [{ thought_id: typed.id, properties: { 'нет такого свойства': 'x' } }],
            },
          });
          assert.equal(missing.isError, true);
          assert.match(toolText(missing), /VALIDATION_ERROR/);
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('etn.thoughts.write: config.options — рекомендация, значение вне списка при создании и замене', async () => {
      const ctx = await buildMcpContext();
      try {
        const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
        const single = createNetworkProperty(
          ndb,
          {
            name: 'город-рекомендация-MCP',
            value_type: 'text',
            config: { options: ['Москва', 'Санкт-Петербург'] },
          },
          ctx.adminId,
        );
        const multiple = createNetworkProperty(
          ndb,
          {
            name: 'города-рекомендация-MCP',
            value_type: 'text',
            config: { options: ['Москва', 'Санкт-Петербург'], multiple: true },
          },
          ctx.adminId,
        );

        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const thought = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Заметка MCP с городами',
          });

          const readValue = async (propertyId: string): Promise<unknown> => {
            const res = await handle.client.callTool({
              name: 'etn.thoughts.get',
              arguments: { network_id: ctx.networkId, thought_id: thought.id },
            });
            return toolJson<{
              properties: Array<{ property_id: string; value: unknown }>;
            }>(res).properties.find((p) => p.property_id === propertyId)?.value;
          };
          const write = async (properties: Record<string, unknown>) =>
            handle.client.callTool({
              name: 'etn.thoughts.write',
              arguments: {
                network_id: ctx.networkId,
                thoughts: [{ thought_id: thought.id, properties }],
              },
            });

          // Одиночное: создание значения вне списка.
          const createdSingle = await write({ 'город-рекомендация-MCP': 'Казань' });
          assert.notEqual(createdSingle.isError, true, toolText(createdSingle));
          assert.equal(await readValue(single.id), 'Казань', 'значение вне списка прочитано как есть');

          // Замена на другое значение вне списка.
          const replacedSingle = await write({ 'город-рекомендация-MCP': 'Тверь' });
          assert.notEqual(replacedSingle.isError, true, toolText(replacedSingle));
          assert.equal(await readValue(single.id), 'Тверь', 'замена вне списка прочитана как есть');

          // Множественное текстовое: строка нормализуется в массив из одного.
          const createdMultiple = await write({ 'города-рекомендация-MCP': 'Москва, Казань' });
          assert.notEqual(createdMultiple.isError, true, toolText(createdMultiple));
          assert.deepEqual(await readValue(multiple.id), ['Москва, Казань']);

          const replacedMultiple = await write({ 'города-рекомендация-MCP': 'Тверь, Казань' });
          assert.notEqual(replacedMultiple.isError, true, toolText(replacedMultiple));
          assert.deepEqual(await readValue(multiple.id), ['Тверь, Казань']);
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('etn.properties.add: внетиповое свойство-связь создаёт ребро; симметричное имя однозначно', async () => {
      const ctx = await buildMcpContext();
      try {
        const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
        const asym = createNetworkProperty(
          ndb,
          {
            name: 'читал в',
            value_type: 'link',
            name_forward: 'читал в',
            name_reverse: 'читальный зал',
          },
          ctx.adminId,
        );
        const sym = createNetworkProperty(
          ndb,
          {
            name: 'см. также',
            value_type: 'link',
            name_forward: 'см. также',
            name_reverse: 'см. также',
          },
          ctx.adminId,
        );

        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const owner = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Агентский конспект',
          });
          const hall = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Зал агента',
          });
          const sibling = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Смежная тема агента',
          });

          const add = async (key: string, value: string, side?: 'source' | 'target') =>
            handle.client.callTool({
              name: 'etn.properties.add',
              arguments: {
                network_id: ctx.networkId,
                owner_type: 'thought',
                owner_id: owner.id,
                key,
                value,
                ...(side === undefined ? {} : { side }),
              },
            });

          // Внетиповое свойство-связь — ребро создаётся, как у типового.
          const first = await add('читал в', hall.id);
          assert.notEqual(first.isError, true, toolText(first));
          assert.equal(toolJson<{ created: boolean }>(first).created, true);
          assert.deepEqual(
            getLinkPropertyValues(ndb, 'thought', owner.id, asym.config?.link_type_id as string, 'out').map(
              (v) => v.target_id,
            ),
            [hall.id],
          );
          // Идемпотентность add: живое ребро — оба флага false.
          const second = await add('читал в', hall.id);
          const secondJson = toolJson<{ created: boolean; restored: boolean }>(second);
          assert.equal(secondJson.created, false);
          assert.equal(secondJson.restored, false);

          // `side` — технический адрес коллизии имён, а не выбор направления:
          // у однозначного имени — VALIDATION_ERROR с field=side (ce82641f).
          const sideRejected = await add('читал в', hall.id, 'source');
          assert.equal(sideRejected.isError, true, toolText(sideRejected));
          assert.match(toolText(sideRejected), /"field":"side"/);

          // Симметричное имя однозначно: ребро идёт от владельца, side не нужен.
          const symFirst = await add('см. также', sibling.id);
          assert.notEqual(symFirst.isError, true, toolText(symFirst));
          const symFirstJson = toolJson<{ link_id: string; created: boolean; restored: boolean }>(
            symFirst,
          );
          assert.equal(symFirstJson.created, true);
          assert.equal(symFirstJson.restored, false);
          const symTypeId = sym.config?.link_type_id as string;
          assert.deepEqual(
            getLinkPropertyValues(ndb, 'thought', owner.id, symTypeId, 'out').map((v) => v.target_id),
            [sibling.id],
          );
          assert.deepEqual(getLinkPropertyValues(ndb, 'thought', owner.id, symTypeId, 'in'), []);

          // Живое встречное ребро между парой — no-op без side: новое ребро не
          // создаётся, ответ возвращает существующее (created/restored false).
          const existing = await add('см. также', sibling.id);
          assert.notEqual(existing.isError, true, toolText(existing));
          const existingJson = toolJson<{ link_id: string; created: boolean; restored: boolean }>(
            existing,
          );
          assert.equal(existingJson.created, false);
          assert.equal(existingJson.restored, false);
          assert.equal(existingJson.link_id, symFirstJson.link_id);
          // У симметричного имени side тоже отвергается.
          const symSide = await add('см. также', sibling.id, 'source');
          assert.equal(symSide.isError, true, toolText(symSide));
          assert.match(toolText(symSide), /"field":"side"/);

          // Новая цель того же симметричного свойства — ребро от владельца.
          const noSide = await add('см. также', hall.id);
          assert.notEqual(noSide.isError, true, toolText(noSide));
          const noSideJson = toolJson<{ created: boolean; restored: boolean }>(noSide);
          assert.equal(noSideJson.created, true);
          assert.equal(noSideJson.restored, false);
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('etn.properties.add: переданный comment — VALIDATION_ERROR details.fields, состояние не изменилось', async () => {
      // DoD-6 (задача 74e94948): параметр `comment` снят — строгая схема
      // обязана назвать его в `details.fields`, а ребро не создаётся.
      const ctx = await buildMcpContext();
      try {
        const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
        const prop = createNetworkProperty(
          ndb,
          {
            name: 'comment reject 74e94948',
            value_type: 'link',
            name_forward: 'comment reject 74e94948',
            name_reverse: 'comment reject 74e94948 обратно',
          },
          ctx.adminId,
        );
        const linkTypeId = prop.config?.link_type_id as string;
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const owner = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Владелец comment reject',
          });
          const target = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Цель comment reject',
          });
          const res = await handle.client.callTool({
            name: 'etn.properties.add',
            arguments: {
              network_id: ctx.networkId,
              owner_type: 'thought',
              owner_id: owner.id,
              key: 'comment reject 74e94948',
              value: target.id,
              comment: 'почему эта связь',
            },
          });
          assert.equal(res.isError, true, 'comment снят — отказ');
          const text = toolText(res);
          assert.match(text, /ETN error \[VALIDATION_ERROR\]/);
          assert.match(text, /"fields":\["comment"\]/);
          assert.deepEqual(
            getLinkPropertyValues(ndb, 'thought', owner.id, linkTypeId, 'out'),
            [],
            'отказ не создал ребро',
          );
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('etn.properties.add: восстановление из корзины — restored:true, комментарий сохранён и link.created', async () => {
      const ctx = await buildMcpContext();
      try {
        const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
        createNetworkProperty(
          ndb,
          {
            name: 'восстановление add cd67777c',
            value_type: 'link',
            name_forward: 'восстановление add cd67777c',
            name_reverse: 'восстановление add cd67777c обратно',
          },
          ctx.adminId,
        );
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const owner = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Владелец восстановления add',
          });
          const target = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Цель восстановления add',
          });
          const add = () =>
            handle.client.callTool({
              name: 'etn.properties.add',
              arguments: {
                network_id: ctx.networkId,
                owner_type: 'thought',
                owner_id: owner.id,
                key: 'восстановление add cd67777c',
                value: target.id,
              },
            });

          const first = toolJson<{ link_id: string; created: boolean; restored: boolean }>(
            await add(),
          );
          assert.equal(first.created, true);
          assert.equal(first.restored, false);
          // Комментарий ребра пишется отдельным шагом (параметр `comment` у add
          // снят, задача 74e94948) — фикстура прямой записью.
          createComment(
            ndb,
            'link',
            first.link_id,
            { kind: 'permanent', title: null, body_md: 'почему эта связь' },
            ctx.adminId,
          );
          const comment = getPermanentComment(ndb, 'link', first.link_id);
          assert.ok(comment !== null, 'постоянный комментарий ребра подготовлен фикстурой');
          assert.equal(comment?.body_md, 'почему эта связь');

          // Корзина — явной командой; add поднимает то же ребро.
          updateLink(ndb, first.link_id, { marked_for_deletion: true }, undefined, ctx.adminId);
          const second = toolJson<{ link_id: string; created: boolean; restored: boolean }>(
            await add(),
          );
          assert.equal(second.link_id, first.link_id);
          assert.equal(second.created, false);
          assert.equal(second.restored, true);
          assert.equal(getLink(ndb, first.link_id)?.marked_for_deletion, false);
          // Восстановление не пересоздаёт комментарий: тот же id и текст.
          assert.equal(getPermanentComment(ndb, 'link', first.link_id)?.id, comment?.id);
          assert.equal(
            getPermanentComment(ndb, 'link', first.link_id)?.body_md,
            'почему эта связь',
          );

          // `link.created` публикуется и на восстановлении (фасад: created || restored).
          const body = toolJson<{ events: Array<{ type: string; data?: unknown }> }>(
            await callOp(handle.client, 'changes.list', {
              network_id: ctx.networkId,
              since_seq: 0,
            }),
          );
          const linkCreated = body.events.filter((event) => event.type === 'link.created');
          assert.ok(
            linkCreated.length >= 2,
            `link.created: ${body.events.map((e) => e.type).join(',')}`,
          );
          const payload = linkCreated[linkCreated.length - 1]!.data as { link?: { id?: string } };
          assert.equal(payload.link?.id, first.link_id);
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('etn.properties.add: несуществующий владелец — NOT_FOUND без ребра, события и аудита (4d522a2e)', async () => {
      // DoD ошибки 4d522a2e: проверка владельца — до resolveDefinition; при
      // отсутствии — ни сиротского ребра, ни link.created, ни строки audit_log.
      const ctx = await buildMcpContext();
      try {
        const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
        createNetworkProperty(
          ndb,
          {
            name: 'владелец add 4d522a2e',
            value_type: 'link',
            name_forward: 'владелец add 4d522a2e',
            name_reverse: 'владелец add 4d522a2e обратно',
          },
          ctx.adminId,
        );
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const target = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Цель без владельца',
          });
          const auditCount = (): number =>
            (
              ctx.rawDb
                .prepare('SELECT COUNT(*) AS c FROM audit_log WHERE action = ? AND network_id = ?')
                .get('etn.properties.add', ctx.networkId) as { c: number }
            ).c;
          const auditBefore = auditCount();
          const missingOwner = '00000000-0000-4000-8000-0000000000ab';
          const response = await handle.client.callTool({
            name: 'etn.properties.add',
            arguments: {
              network_id: ctx.networkId,
              owner_type: 'thought',
              owner_id: missingOwner,
              key: 'владелец add 4d522a2e',
              value: target.id,
            },
          });
          assert.equal(response.isError, true, 'несуществующий владелец — отказ');
          assert.match(toolText(response), /NOT_FOUND/);
          assert.deepEqual(
            ndb
              .prepare('SELECT id FROM links WHERE source_id = ? OR target_id = ?')
              .all(missingOwner, missingOwner),
            [],
            'сиротского ребра нет',
          );
          const body = toolJson<{ events: Array<{ type: string }> }>(
            await callOp(handle.client, 'changes.list', {
              network_id: ctx.networkId,
              since_seq: 0,
            }),
          );
          assert.equal(
            body.events.filter((event) => event.type === 'link.created').length,
            0,
            `link.created не публикуется: ${body.events.map((e) => e.type).join(',')}`,
          );
          assert.equal(auditCount(), auditBefore, 'строки аудита нет');
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('etn.properties.add: живое ребро — no-op без события, журнала и аудита (f9155d35, 74e94948)', async () => {
      // Матрица DoD: created/restored → link.created, журнал и аудит есть;
      // живое ребро → нет ни одного следа записи.
      const ctx = await buildMcpContext();
      try {
        const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
        createNetworkProperty(
          ndb,
          {
            name: 'no-op add 74e94948',
            value_type: 'link',
            name_forward: 'no-op add 74e94948',
            name_reverse: 'no-op add 74e94948 обратно',
          },
          ctx.adminId,
        );
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const owner = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Владелец no-op add',
          });
          const target = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Цель no-op add',
          });
          const auditCount = (): number =>
            (
              ctx.rawDb
                .prepare('SELECT COUNT(*) AS c FROM audit_log WHERE action = ? AND network_id = ?')
                .get('etn.properties.add', ctx.networkId) as { c: number }
            ).c;
          const linkCreatedCount = async (): Promise<number> => {
            const body = toolJson<{ events: Array<{ type: string }> }>(
              await callOp(handle.client, 'changes.list', {
                network_id: ctx.networkId,
                since_seq: 0,
              }),
            );
            return body.events.filter((event) => event.type === 'link.created').length;
          };
          const add = () =>
            handle.client.callTool({
              name: 'etn.properties.add',
              arguments: {
                network_id: ctx.networkId,
                owner_type: 'thought',
                owner_id: owner.id,
                key: 'no-op add 74e94948',
                value: target.id,
              },
            });

          const auditBefore = auditCount();
          const eventsBefore = await linkCreatedCount();
          const first = toolJson<{ link_id: string; created: boolean; restored: boolean }>(
            await add(),
          );
          assert.equal(first.created, true);
          assert.equal(auditCount(), auditBefore + 1, 'создание ребра пишет строку аудита');
          assert.equal(await linkCreatedCount(), eventsBefore + 1, 'создание публикует link.created');

          const auditAfterCreate = auditCount();
          const eventsAfterCreate = await linkCreatedCount();
          const second = toolJson<{ link_id: string; created: boolean; restored: boolean }>(
            await add(),
          );
          assert.equal(second.link_id, first.link_id);
          assert.equal(second.created, false);
          assert.equal(second.restored, false);
          assert.equal(auditCount(), auditAfterCreate, 'живое ребро не пишет аудит');
          assert.equal(await linkCreatedCount(), eventsAfterCreate, 'живое ребро не публикует link.created');
          assert.deepEqual(
            ndb
              .prepare('SELECT action FROM activity_log WHERE entity_type = ? AND entity_id = ?')
              .all('link', first.link_id),
            [{ action: 'created' }],
            'живое ребро не пишет строку журнала',
          );
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('etn.properties.add: self-ссылка отдаёт field/reason для конкретного текста (9edcadc0)', async () => {
      // Замечание верификации 9edcadc0 к 884919f6: set-путь (REST PUT) уже
      // проверялся, add-путь (`addLinkPropertyTarget`) — нет. Отчёт массового
      // изменения значений строится по тем же `field`/`reason`, поэтому
      // add обязан отдавать их так же.
      const ctx = await buildMcpContext();
      try {
        const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
        const prop = createNetworkProperty(
          ndb,
          {
            name: 'Прикреплено add 9edc',
            value_type: 'link',
            name_forward: 'Прикреплено add 9edc',
            name_reverse: 'Прикреплено add 9edc обратно',
          },
          ctx.adminId,
        );
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const owner = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Мысль add 9edc',
          });
          const res = await handle.client.callTool({
            name: 'etn.properties.add',
            arguments: {
              network_id: ctx.networkId,
              owner_type: 'thought',
              owner_id: owner.id,
              key: 'Прикреплено add 9edc',
              value: owner.id,
            },
          });
          assert.equal(res.isError, true, toolText(res));
          const text = toolText(res);
          assert.match(text, /ETN error \[VALIDATION_ERROR\]/);
          const marker = 'Details: ';
          const at = text.indexOf(marker);
          assert.notEqual(at, -1, text);
          const details = JSON.parse(text.slice(at + marker.length)) as {
            key?: string;
            ref?: string;
            field?: string;
            reason?: string;
          };
          assert.equal(details.field, 'value');
          assert.equal(details.reason, 'self-link');
          assert.equal(details.key, 'Прикреплено add 9edc');
          assert.equal(details.ref, owner.id);
          assert.deepEqual(
            getLinkPropertyValues(
              ndb,
              'thought',
              owner.id,
              prop.config?.link_type_id as string,
              'out',
            ),
            [],
            'ребро на себя не создано',
          );
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('etn.properties.add: однозначное имя + side — VALIDATION_ERROR field=side (ce82641f)', async () => {
      const ctx = await buildMcpContext();
      try {
        const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
        // Асимметричный тип связи: имя «читал в» адресует одно свойство — адрес
        // стороны (даже «противоположной» реестровому имени) не нужен, и
        // направление им не выбирается (требование ce82641f, задача 74e94948).
        const prop = createNetworkProperty(
          ndb,
          {
            name: 'читал в',
            value_type: 'link',
            name_forward: 'читал в',
            name_reverse: 'читальный зал',
          },
          ctx.adminId,
        );
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const owner = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Конспект d9bc6012',
          });
          const hall = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Зал d9bc6012',
          });
          const res = await handle.client.callTool({
            name: 'etn.properties.add',
            arguments: {
              network_id: ctx.networkId,
              owner_type: 'thought',
              owner_id: owner.id,
              key: 'читал в',
              value: hall.id,
              side: 'target',
            },
          });
          assert.equal(res.isError, true, toolText(res));
          const text = toolText(res);
          assert.match(text, /ETN error \[VALIDATION_ERROR\]/);
          const marker = 'Details: ';
          const at = text.indexOf(marker);
          assert.notEqual(at, -1, text);
          const details = JSON.parse(text.slice(at + marker.length)) as {
            field?: string;
            key?: string;
          };
          assert.equal(details.field, 'side');
          assert.equal(details.key, 'читал в');
          // Отказ не изменил состояние: ни прямой, ни обратной стороны.
          const linkTypeId = prop.config?.link_type_id as string;
          assert.deepEqual(getLinkPropertyValues(ndb, 'thought', owner.id, linkTypeId, 'out'), []);
          assert.deepEqual(getLinkPropertyValues(ndb, 'thought', owner.id, linkTypeId, 'in'), []);
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('etn.properties.add: тип цели при записи не проверяется (ревизия 11.12.2026, ошибка 55853d6e)', async () => {
      const ctx = await buildMcpContext();
      try {
        const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
        const versionType = createThoughtType(ndb, { name: 'Версия MCP d9r' }, ctx.adminId);
        const taskType = createThoughtType(ndb, { name: 'Задача MCP d9r' }, ctx.adminId);
        const prop = createNetworkProperty(
          ndb,
          {
            name: 'версия mcp',
            value_type: 'link',
            name_forward: 'версия mcp',
            name_reverse: 'работы версии mcp',
          },
          ctx.adminId,
        );
        createTypeProperty(
          ndb,
          'thought_type',
          taskType.id,
          { key: 'версия mcp', value_type: 'link', side: 'source' },
          ctx.adminId,
        );
        createTypeProperty(
          ndb,
          'thought_type',
          versionType.id,
          { key: 'версия mcp', value_type: 'link', side: 'target' },
          ctx.adminId,
        );
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const task = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Задача MCP d9r',
            type_id: taskType.id,
          });
          const peer = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Задача-сосед MCP d9r',
            type_id: taskType.id,
          });
          const version = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Версия MCP d9r',
            type_id: versionType.id,
          });
          const add = (key: string, value: string, side?: 'source' | 'target') =>
            handle.client.callTool({
              name: 'etn.properties.add',
              arguments: {
                network_id: ctx.networkId,
                owner_type: 'thought',
                owner_id: task.id,
                key,
                value,
                ...(side === undefined ? {} : { side }),
              },
            });
          const linkTypeId = prop.config?.link_type_id as string;
          const targets = (direction: 'out' | 'in') =>
            getLinkPropertyValues(ndb, 'thought', task.id, linkTypeId, direction).map(
              (v) => v.target_id,
            );

          // Тип цели не проверяется (ревизия 11.12.2026, ошибка 55853d6e):
          // версия — допустимая цель наравне с задачей, привязки не ограничивают.
          const anyTarget = await add('версия mcp', version.id);
          assert.notEqual(anyTarget.isError, true, toolText(anyTarget));
          assert.deepEqual(targets('out'), [version.id]);

          // Любая существующая цель — ADD добавляет ребро, уже стоящая версия
          // сохраняется (ADD, не SET).
          const ok = await add('версия mcp', peer.id);
          assert.notEqual(ok.isError, true, toolText(ok));
          assert.deepEqual(
            targets('out').slice().sort(),
            [peer.id, version.id].sort(),
            'ADD сохраняет обе цели',
          );

          // `side` — адрес коллизии, а не выбор стороны: на однозначном имени
          // (даже с привязкой source) — VALIDATION_ERROR field=side.
          const sideRejected = await add('версия mcp', peer.id, 'target');
          assert.equal(sideRejected.isError, true, toolText(sideRejected));
          assert.match(toolText(sideRejected), /"field":"side"/);
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('etn.properties.add: внетиповая коллизия display-имён сужается по side (d9bc6012, круг 3)', async () => {
      const ctx = await buildMcpContext();
      try {
        const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
        const ownerType = createThoughtType(ndb, { name: 'Тема без привязок d9j' }, ctx.adminId);
        const holderType = createThoughtType(ndb, { name: 'Тема-держатель d9j' }, ctx.adminId);
        // Два РАЗНЫХ свойства с разными реестровыми именами; после переименования
        // типов связи их display-имя сходится в «rel-wide d9j», но у одного это
        // name_forward (сторона source), у другого — name_reverse (target).
        // Привязки — у постороннего типа, у владельца строки привязки нет
        // (arm 3 внетиповой записи).
        const forwardProp = createNetworkProperty(
          ndb,
          {
            name: 'rel-fwd-a d9j',
            value_type: 'link',
            name_forward: 'rel-fwd-a d9j',
            name_reverse: 'rel-back-a d9j',
          },
          ctx.adminId,
        );
        const reverseProp = createNetworkProperty(
          ndb,
          {
            name: 'rel-fwd-b d9j',
            value_type: 'link',
            name_forward: 'rel-fwd-b d9j',
            name_reverse: 'rel-back-b d9j',
          },
          ctx.adminId,
        );
        createTypeProperty(
          ndb,
          'thought_type',
          holderType.id,
          { key: 'rel-fwd-a d9j', value_type: 'link', side: 'source' },
          ctx.adminId,
        );
        createTypeProperty(
          ndb,
          'thought_type',
          holderType.id,
          { key: 'rel-fwd-b d9j', value_type: 'link', side: 'target' },
          ctx.adminId,
        );
        updateLinkType(
          ndb,
          forwardProp.config?.link_type_id as string,
          { name_forward: 'rel-wide d9j' },
          undefined,
          ctx.adminId,
        );
        updateLinkType(
          ndb,
          reverseProp.config?.link_type_id as string,
          { name_reverse: 'rel-wide d9j' },
          undefined,
          ctx.adminId,
        );
        const forwardLinkTypeId = forwardProp.config?.link_type_id as string;
        const reverseLinkTypeId = reverseProp.config?.link_type_id as string;
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const owner = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Владелец d9j',
            type_id: ownerType.id,
          });
          const valueA = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Значение A d9j',
            type_id: ownerType.id,
          });
          const valueB = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Значение B d9j',
            type_id: ownerType.id,
          });
          const add = (value: string, side: 'source' | 'target') =>
            handle.client.callTool({
              name: 'etn.properties.add',
              arguments: {
                network_id: ctx.networkId,
                owner_type: 'thought',
                owner_id: owner.id,
                key: 'rel-wide d9j',
                value,
                side,
              },
            });
          const targets = (linkTypeId: string, direction: 'out' | 'in') =>
            getLinkPropertyValues(ndb, 'thought', owner.id, linkTypeId, direction).map(
              (v) => v.target_id,
            );

          // Без адреса коллизия не разрешается: 422 со списком сторон.
          const noSide = await handle.client.callTool({
            name: 'etn.properties.add',
            arguments: {
              network_id: ctx.networkId,
              owner_type: 'thought',
              owner_id: owner.id,
              key: 'rel-wide d9j',
              value: valueA.id,
            },
          });
          assert.equal(noSide.isError, true, toolText(noSide));
          assert.match(toolText(noSide), /"field":"side"/);
          assert.match(toolText(noSide), /"allowed":\["source","target"\]/);

          // side=source оставляет только свойство с привязкой source —
          // ребро исходящее, второе свойство не тронуто.
          const sourceSide = await add(valueA.id, 'source');
          assert.notEqual(sourceSide.isError, true, toolText(sourceSide));
          assert.deepEqual(targets(forwardLinkTypeId, 'out'), [valueA.id]);
          assert.deepEqual(targets(reverseLinkTypeId, 'in'), []);

          // side=target оставляет только свойство с привязкой target —
          // ребро входящее, первое свойство не тронуто.
          const targetSide = await add(valueB.id, 'target');
          assert.notEqual(targetSide.isError, true, toolText(targetSide));
          assert.deepEqual(targets(reverseLinkTypeId, 'in'), [valueB.id]);
          assert.deepEqual(targets(forwardLinkTypeId, 'out'), [valueA.id]);
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('etn.properties.remove: симметричная пара снимает оба встречных ребра; side — только адрес коллизии', async () => {
      const ctx = await buildMcpContext();
      try {
        const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
        const sym = createNetworkProperty(
          ndb,
          {
            name: 'см. также',
            value_type: 'link',
            name_forward: 'см. также',
            name_reverse: 'см. также',
          },
          ctx.adminId,
        );
        const linkTypeId = sym.config?.link_type_id as string;

        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const owner = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Владелец remove',
          });
          const outTarget = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Цель out',
          });
          const inTarget = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Цель in',
          });

          const add = async (value: string) =>
            handle.client.callTool({
              name: 'etn.properties.add',
              arguments: {
                network_id: ctx.networkId,
                owner_type: 'thought',
                owner_id: owner.id,
                key: 'см. также',
                value,
              },
            });
          // Прямое ребро — через add; встречное — прямая фикстура (add живого
          // встречного ребра по симметричному значению — no-op, 876a59ac).
          assert.notEqual((await add(outTarget.id)).isError, true);
          createLink(
            ndb,
            { source_id: inTarget.id, target_id: owner.id, type_id: linkTypeId },
            ctx.adminId,
          );

          // Снятие значения симметричного свойства снимает ОБА встречных ребра
          // между парой (требование 876a59ac, ревизия 14.12.2026).
          const removedOut = await callOp(handle.client, 'properties.remove', {
            network_id: ctx.networkId,
            owner_type: 'thought',
            owner_id: owner.id,
            key: 'см. также',
            value: outTarget.id,
          });
          assert.notEqual(removedOut.isError, true, toolText(removedOut));
          assert.deepEqual(
            getLinkPropertyValues(ndb, 'thought', owner.id, linkTypeId, 'out'),
            [],
            'исходящее ребро к цели снято',
          );
          assert.deepEqual(
            getLinkPropertyValues(ndb, 'thought', owner.id, linkTypeId, 'in').map(
              (v) => v.target_id,
            ),
            [inTarget.id],
            'встречное ребро другой пары не тронуто',
          );
          const removedIn = await callOp(handle.client, 'properties.remove', {
            network_id: ctx.networkId,
            owner_type: 'thought',
            owner_id: owner.id,
            key: 'см. также',
            value: inTarget.id,
          });
          assert.notEqual(removedIn.isError, true, toolText(removedIn));
          assert.deepEqual(getLinkPropertyValues(ndb, 'thought', owner.id, linkTypeId, 'in'), []);

          // `side` — только технический адрес коллизии имён: на однозначном
          // симметричном имени отказ, ребро не тронуто (требование ce82641f).
          const hall = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Цель side remove',
          });
          assert.notEqual((await add(hall.id)).isError, true);
          const sideRejected = await callOp(handle.client, 'properties.remove', {
            network_id: ctx.networkId,
            owner_type: 'thought',
            owner_id: owner.id,
            key: 'см. также',
            value: hall.id,
            side: 'target',
          });
          assert.equal(sideRejected.isError, true, toolText(sideRejected));
          assert.match(toolText(sideRejected), /"field":"side"/);
          assert.deepEqual(
            getLinkPropertyValues(ndb, 'thought', owner.id, linkTypeId, 'out').map(
              (v) => v.target_id,
            ),
            [hall.id],
            'отказ по side не снял ребро',
          );
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('etn.properties.remove без value: симметричная пара с двумя встречными рёбрами — снимает оба', async () => {
      // Блокер приёмки DoD-4: whole-value путь звал resolveDefinition без
      // allowAmbiguousLink и падал 422 «both sides are live — specify side»,
      // хотя `side` на MCP-пути запрещён (задача 74e94948, требование 876a59ac).
      const ctx = await buildMcpContext();
      try {
        const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
        const sym = createNetworkProperty(
          ndb,
          {
            name: 'см. также whole',
            value_type: 'link',
            name_forward: 'см. также whole',
            name_reverse: 'см. также whole',
          },
          ctx.adminId,
        );
        const linkTypeId = sym.config?.link_type_id as string;
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const owner = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Владелец remove whole',
          });
          const target = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Цель remove whole',
          });
          // Обе встречные стороны между ОДНОЙ парой: прямое ребро — add,
          // обратное — прямая фикстура (add встречного — no-op, 876a59ac).
          const added = await handle.client.callTool({
            name: 'etn.properties.add',
            arguments: {
              network_id: ctx.networkId,
              owner_type: 'thought',
              owner_id: owner.id,
              key: 'см. также whole',
              value: target.id,
            },
          });
          assert.notEqual(added.isError, true, toolText(added));
          createLink(
            ndb,
            { source_id: target.id, target_id: owner.id, type_id: linkTypeId },
            ctx.adminId,
          );
          assert.equal(
            getLinkPropertyValues(ndb, 'thought', owner.id, linkTypeId, 'out').length,
            1,
            'прямое ребро живо',
          );
          assert.equal(
            getLinkPropertyValues(ndb, 'thought', owner.id, linkTypeId, 'in').length,
            1,
            'встречное ребро живо',
          );

          // Без `value` и без `side`: имя неоднозначно по стороне, но сторона
          // значению не нужна — значение снимается целиком.
          const removed = toolJson<{ deleted: boolean }>(
            await callOp(handle.client, 'properties.remove', {
              network_id: ctx.networkId,
              owner_type: 'thought',
              owner_id: owner.id,
              key: 'см. также whole',
            }),
          );
          assert.equal(removed.deleted, true, 'значение снято целиком');
          assert.deepEqual(
            getLinkPropertyValues(ndb, 'thought', owner.id, linkTypeId, 'out'),
            [],
            'прямое ребро снято',
          );
          assert.deepEqual(
            getLinkPropertyValues(ndb, 'thought', owner.id, linkTypeId, 'in'),
            [],
            'встречное ребро снято',
          );
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });
  },
);
