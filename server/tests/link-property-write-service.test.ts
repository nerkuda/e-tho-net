/**
 * Unit tests for writing links through link-property values (0.8.1, задача
 * 2fe173c5): заполнение свойства-связи создаёт ребро без указания направления,
 * симметрия (прямое/обратное), инварианты рёбер, операции add/remove/set,
 * структурные «Родители»/«Потомки», удаление в корзину с сохранением
 * комментария.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BASE_LAYER_ID, EtnError } from '@etn/shared';
import DatabaseConstructor from 'better-sqlite3';

import { createInMemoryNetworkDb } from '../src/db/network-db.js';
import type { NetworkDb } from '../src/db/network-db.js';
import {
  addLinkPropertyValue,
  computeThoughtCardWarnings,
  createNetworkProperty,
  createTypeProperty,
  filterApplicableLinkDefaultTargets,
  getLinkPropertyValues,
  getNetworkProperty,
  getPropertyValuesWithLinks,
  linkWriteEchoOf,
  listNetworkProperties,
  removeLinkPropertyValue,
  setPropertyValue,
  updateNetworkProperty,
  writePropertySet,
} from '../src/domain/property-service.js';
import { createLinkType, updateLinkType } from '../src/domain/link-type-service.js';
import { createLink, getLink, updateLink } from '../src/domain/link-service.js';
import { createThoughtType } from '../src/domain/thought-type-service.js';
import { createThought } from '../src/domain/thought-service.js';
import { writeThoughts } from '../src/domain/thought-write-service.js';
import { createComment, getComment } from '../src/domain/comment-service.js';

const USER = 'user-1';
const LAYER_A = '11111111-1111-4111-8111-111111111111';

function nativeAvailable(): boolean {
  try {
    const db = new DatabaseConstructor(':memory:');
    db.close();
    return true;
  } catch {
    return false;
  }
}

describe(
  'link-property write (0.8.1)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('заполнение свойства-связи (set) создаёт ребро, направление из определения', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const lt = createLinkType(ndb, { name_forward: 'применяется к', name_reverse: 'регулируется из' }, USER);
        const req = createThoughtType(ndb, { name: 'Требование' }, USER);
        const comp = createThoughtType(ndb, { name: 'Компонент' }, USER);
        createTypeProperty(
          ndb, 'thought_type', req.id,
          { key: 'применяется к', value_type: 'link', config: { link_type_id: lt.id, direction: 'out' } },
          USER,
        );
        const r = createThought(ndb, { title: 'Требование 1', type_id: req.id }, USER);
        const c = createThought(ndb, { title: 'Компонент 1', type_id: comp.id }, USER);

        setPropertyValue(ndb, 'thought', r.id, 'применяется к', c.id, USER);
        const values = getLinkPropertyValues(ndb, 'thought', r.id, lt.id, 'out');
        assert.equal(values.length, 1);
        assert.equal(values[0]!.target_id, c.id);
      } finally {
        ndb.close();
      }
    });

    it('значение-цель свойства-связи принимает короткий id: set/add/remove (68802297)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const lt = createLinkType(
          ndb,
          { name_forward: 'ссылается на', name_reverse: 'сослано из' },
          USER,
        );
        const t = createThoughtType(ndb, { name: 'Узел ссылок' }, USER);
        createTypeProperty(
          ndb,
          'thought_type',
          t.id,
          { key: 'ссылается на', value_type: 'link', config: { link_type_id: lt.id, direction: 'out' } },
          USER,
        );
        const owner = createThought(ndb, { title: 'Владелец', type_id: t.id }, USER);
        const target = createThought(ndb, { title: 'Цель', type_id: t.id }, USER);
        const short = target.id.slice(0, 8);

        // set: короткая форма резолвится в полный id — живое ребро создано.
        setPropertyValue(ndb, 'thought', owner.id, 'ссылается на', short, USER);
        let values = getLinkPropertyValues(ndb, 'thought', owner.id, lt.id, 'out');
        assert.deepEqual(values.map((v) => v.target_id), [target.id]);

        // add: тот же короткий id идемпотентен — ребро уже есть.
        const added = addLinkPropertyValue(ndb, 'thought', owner.id, 'ссылается на', short, USER);
        assert.equal(added.created, false);

        // remove: короткий id снимает то же ребро.
        const removed = removeLinkPropertyValue(ndb, 'thought', owner.id, 'ссылается на', short, USER);
        assert.notEqual(removed.link_id, null);
        values = getLinkPropertyValues(ndb, 'thought', owner.id, lt.id, 'out');
        assert.deepEqual(values.map((v) => v.target_id), []);
      } finally {
        ndb.close();
      }
    });

    it('симметрия: заполнение обратного свойства создаёт то же ребро', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const lt = createLinkType(ndb, { name_forward: 'применяется к', name_reverse: 'регулируется из' }, USER);
        const req = createThoughtType(ndb, { name: 'ТребованиеS' }, USER);
        const comp = createThoughtType(ndb, { name: 'КомпонентS' }, USER);
        // 0.8.1 / ошибка 117a999a: у типа связи одно свойство-связь, стороны
        // пары задаются привязками `side` (второе свойство — DUPLICATE).
        const config = { link_type_id: lt.id, direction: 'out' as const };
        createTypeProperty(
          ndb, 'thought_type', req.id,
          { key: 'применяется к', value_type: 'link', config, side: 'source' },
          USER,
        );
        createTypeProperty(
          ndb, 'thought_type', comp.id,
          { key: 'применяется к', value_type: 'link', config, side: 'target' },
          USER,
        );
        const r = createThought(ndb, { title: 'Требование S1', type_id: req.id }, USER);
        const c = createThought(ndb, { title: 'Компонент S1', type_id: comp.id }, USER);

        // Обратное свойство: компонент заполняет «регулируется из» требованием.
        setPropertyValue(ndb, 'thought', c.id, 'регулируется из', r.id, USER);
        const values = getLinkPropertyValues(ndb, 'thought', r.id, lt.id, 'out');
        assert.equal(values.length, 1);
        assert.equal(values[0]!.target_id, c.id);
        // То же ребро видно и с обратной стороны.
        const inValues = getLinkPropertyValues(ndb, 'thought', c.id, lt.id, 'in');
        assert.equal(inValues.length, 1);
        assert.equal(inValues[0]!.target_id, r.id);
      } finally {
        ndb.close();
      }
    });

    it('запрещает петлю', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const lt = createLinkType(ndb, { name_forward: 'см. также', name_reverse: 'см. также' }, USER);
        const tt = createThoughtType(ndb, { name: 'ПроектLoop' }, USER);
        createTypeProperty(
          ndb, 'thought_type', tt.id,
          { key: 'см. также', value_type: 'link', config: { link_type_id: lt.id, direction: 'out' } },
          USER,
        );
        const a = createThought(ndb, { title: 'A', type_id: tt.id }, USER);
        assert.throws(
          () => setPropertyValue(ndb, 'thought', a.id, 'см. также', a.id, USER),
          (e: unknown) => e instanceof EtnError && e.code === 'VALIDATION_ERROR',
        );
      } finally {
        ndb.close();
      }
    });

    it('side — только адрес коллизии display-имён: у однозначного имени отказ, у коллизии сужение', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const isSideRejected = (err: unknown): boolean =>
          err instanceof EtnError &&
          err.code === 'VALIDATION_ERROR' &&
          (err.details as { field?: string }).field === 'side';
        const owner = createThought(ndb, { title: 'Владелец адреса стороны' }, USER);
        const a = createThought(ndb, { title: 'Цель адреса A' }, USER);
        const b = createThought(ndb, { title: 'Цель адреса B' }, USER);

        // Однозначное имя: `side` — технический адрес при коллизии РАЗНЫХ
        // свойств; адресовать нечего (требование ce82641f, задача 74e94948).
        const plain = createNetworkProperty(
          ndb,
          {
            name: 'адрес стороны 74e94948',
            value_type: 'link',
            name_forward: 'адрес стороны 74e94948',
            name_reverse: 'адрес стороны 74e94948 обратно',
          },
          USER,
        );
        assert.throws(
          () => addLinkPropertyValue(ndb, 'thought', owner.id, 'адрес стороны 74e94948', a.id, USER, 'target'),
          isSideRejected,
        );
        assert.throws(
          () => removeLinkPropertyValue(ndb, 'thought', owner.id, 'адрес стороны 74e94948', a.id, USER, 'target'),
          isSideRejected,
        );
        assert.deepEqual(
          getLinkPropertyValues(ndb, 'thought', owner.id, plain.config?.link_type_id as string, 'out'),
          [],
          'отказ по side не создал ребро',
        );

        // Коллизия display-имён РАЗНЫХ свойств (фикстура — переименование типов
        // связи: создание новых коллизий сервис запрещает).
        const forwardProp = createNetworkProperty(
          ndb,
          {
            name: 'коллизия адреса fwd',
            value_type: 'link',
            name_forward: 'коллизия адреса fwd',
            name_reverse: 'коллизия адреса fwd обратно',
          },
          USER,
        );
        const reverseProp = createNetworkProperty(
          ndb,
          {
            name: 'коллизия адреса rev',
            value_type: 'link',
            name_forward: 'коллизия адреса rev',
            name_reverse: 'коллизия адреса rev обратно',
          },
          USER,
        );
        const fwdTypeId = forwardProp.config?.link_type_id as string;
        const revTypeId = reverseProp.config?.link_type_id as string;
        updateLinkType(ndb, fwdTypeId, { name_forward: 'коллизия адреса общая' }, undefined, USER);
        updateLinkType(ndb, revTypeId, { name_reverse: 'коллизия адреса общая' }, undefined, USER);

        // Без адреса — 422 со списком сторон.
        assert.throws(
          () => addLinkPropertyValue(ndb, 'thought', owner.id, 'коллизия адреса общая', a.id, USER),
          (err: unknown) =>
            isSideRejected(err) &&
            JSON.stringify((err as EtnError).details).includes('"allowed":["source","target"]'),
        );

        // side=source адресует свойство прямой стороны — исходящее ребро.
        const outWrite = addLinkPropertyValue(
          ndb, 'thought', owner.id, 'коллизия адреса общая', a.id, USER, 'source',
        );
        assert.equal(outWrite.created, true);
        assert.deepEqual(
          getLinkPropertyValues(ndb, 'thought', owner.id, fwdTypeId, 'out').map((v) => v.target_id),
          [a.id],
        );
        assert.deepEqual(getLinkPropertyValues(ndb, 'thought', owner.id, revTypeId, 'in'), []);
        // Повтор по живому ребру — no-op.
        const again = addLinkPropertyValue(
          ndb, 'thought', owner.id, 'коллизия адреса общая', a.id, USER, 'source',
        );
        assert.equal(again.created, false);
        assert.equal(again.restored, false);
        assert.equal(again.link_id, outWrite.link_id);

        // side=target адресует второе свойство — входящее ребро.
        const inWrite = addLinkPropertyValue(
          ndb, 'thought', owner.id, 'коллизия адреса общая', b.id, USER, 'target',
        );
        assert.deepEqual(
          getLinkPropertyValues(ndb, 'thought', owner.id, revTypeId, 'in').map((v) => v.target_id),
          [b.id],
        );
        // Снятие с адресом снимает ребро выбранного свойства.
        const removed = removeLinkPropertyValue(
          ndb, 'thought', owner.id, 'коллизия адреса общая', a.id, USER, 'source',
        );
        assert.equal(removed.link_id, outWrite.link_id);
        assert.deepEqual(getLinkPropertyValues(ndb, 'thought', owner.id, fwdTypeId, 'out'), []);
        assert.deepEqual(
          getLinkPropertyValues(ndb, 'thought', owner.id, revTypeId, 'in').map((v) => v.target_id),
          [b.id],
          'ребро второго свойства не тронуто',
        );
        assert.equal(getLink(ndb, inWrite.link_id)?.marked_for_deletion, false);
      } finally {
        ndb.close();
      }
    });

    it('allowed_target_type_ids — подсказка пикера, а не ограничение записи (ревизия 11.12.2026)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const lt = createLinkType(ndb, { name_forward: 'применяется к', name_reverse: 'регулируется из' }, USER);
        const req = createThoughtType(ndb, { name: 'ТребованиеT' }, USER);
        const comp = createThoughtType(ndb, { name: 'КомпонентT' }, USER);
        const other = createThoughtType(ndb, { name: 'ЗадачаT' }, USER);
        createTypeProperty(
          ndb, 'thought_type', req.id,
          { key: 'применяется к', value_type: 'link', config: { link_type_id: lt.id, direction: 'out', allowed_target_type_ids: [comp.id] } },
          USER,
        );
        const r = createThought(ndb, { title: 'Требование T1', type_id: req.id }, USER);
        const o = createThought(ndb, { title: 'Задача T1', type_id: other.id }, USER);
        // Цель вне allowed_target_type_ids принимается: набор привязок —
        // подсказка пикера, сервер его как запрет не применяет (55853d6e).
        const written = setPropertyValue(ndb, 'thought', r.id, 'применяется к', o.id, USER);
        assert.equal(written.value, o.id);
        assert.deepEqual(
          getLinkPropertyValues(ndb, 'thought', r.id, lt.id, 'out').map((v) => v.target_id),
          [o.id],
        );
      } finally {
        ndb.close();
      }
    });

    it('несуществующая цель — VALIDATION_ERROR; ни set, ни add не создают ребро (ревизия 12.12.2026)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const lt = createLinkType(ndb, { name_forward: 'ссылается на', name_reverse: 'сослано из' }, USER);
        const t = createThoughtType(ndb, { name: 'Узел существования' }, USER);
        createTypeProperty(
          ndb, 'thought_type', t.id,
          { key: 'ссылается на', value_type: 'link', config: { link_type_id: lt.id, direction: 'out' } },
          USER,
        );
        const owner = createThought(ndb, { title: 'Владелец существования', type_id: t.id }, USER);
        const missing = '00000000-0000-4000-8000-0000000000ff';
        const isMissingTargetError = (e: unknown): boolean =>
          e instanceof EtnError &&
          e.code === 'VALIDATION_ERROR' &&
          /references a missing thought/.test(e.message);

        assert.throws(
          () => setPropertyValue(ndb, 'thought', owner.id, 'ссылается на', missing, USER),
          isMissingTargetError,
        );
        assert.throws(
          () => addLinkPropertyValue(ndb, 'thought', owner.id, 'ссылается на', missing, USER),
          isMissingTargetError,
        );
        assert.deepEqual(
          getLinkPropertyValues(ndb, 'thought', owner.id, lt.id, 'out'),
          [],
          'отказ по несуществующей цели не меняет состояние сети',
        );
      } finally {
        ndb.close();
      }
    });

    it('несуществующий владелец — NOT_FOUND, ребра нет (ошибка 4d522a2e)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        createNetworkProperty(
          ndb,
          {
            name: 'владелец 4d522a2e',
            value_type: 'link',
            name_forward: 'владелец 4d522a2e',
            name_reverse: 'владелец 4d522a2e обратно',
          },
          USER,
        );
        const target = createThought(ndb, { title: 'Цель 4d522a2e' }, USER);
        const missingOwner = '00000000-0000-4000-8000-0000000000aa';
        assert.throws(
          () =>
            addLinkPropertyValue(
              ndb, 'thought', missingOwner, 'владелец 4d522a2e', target.id, USER,
            ),
          (err: unknown) => err instanceof EtnError && err.code === 'NOT_FOUND',
        );
        assert.deepEqual(
          ndb
            .prepare('SELECT id FROM links WHERE source_id = ? OR target_id = ?')
            .all(missingOwner, missingOwner),
          [],
          'сиротского ребра нет',
        );
      } finally {
        ndb.close();
      }
    });

    it('add по живому ребру — no-op без touchOwner: updated_at владельца не двигается', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const lt = createLinkType(
          ndb,
          { name_forward: 'no-touch зависит от', name_reverse: 'no-touch используется в' },
          USER,
        );
        const tt = createThoughtType(ndb, { name: 'Узел no-touch' }, USER);
        createTypeProperty(
          ndb,
          'thought_type',
          tt.id,
          {
            key: 'no-touch зависит от',
            value_type: 'link',
            config: { link_type_id: lt.id, direction: 'out' },
          },
          USER,
        );
        const owner = createThought(ndb, { title: 'Владелец no-touch', type_id: tt.id }, USER);
        const target = createThought(ndb, { title: 'Цель no-touch', type_id: tt.id }, USER);
        const created = addLinkPropertyValue(ndb, 'thought', owner.id, 'no-touch зависит от', target.id, USER);
        assert.equal(created.created, true);

        /** Метка владельца; 1000 — заведомо старше любой реальной записи. */
        const stampOwner = (): void => {
          ndb
            .prepare('UPDATE thoughts SET updated_at = ?, updated_at_ms = ? WHERE id = ?')
            .run('1970-01-01T00:00:01.000Z', 1000, owner.id);
        };
        const ownerStamp = (): number | undefined =>
          (ndb.prepare('SELECT updated_at_ms FROM thoughts WHERE id = ?').get(owner.id) as
            | { updated_at_ms: number }
            | undefined)?.updated_at_ms;

        stampOwner();
        const noop = addLinkPropertyValue(ndb, 'thought', owner.id, 'no-touch зависит от', target.id, USER);
        assert.equal(noop.created, false);
        assert.equal(noop.restored, false);
        assert.equal(noop.link_id, created.link_id);
        assert.equal(ownerStamp(), 1000, 'no-op не двигает updated_at владельца');

        // Создание ребра — двигает: проверка выше не вакуумная.
        const next = createThought(ndb, { title: 'Цель no-touch 2', type_id: tt.id }, USER);
        stampOwner();
        const second = addLinkPropertyValue(ndb, 'thought', owner.id, 'no-touch зависит от', next.id, USER);
        assert.equal(second.created, true);
        assert.notEqual(ownerStamp(), 1000, 'создание ребра обновляет владельца');
      } finally {
        ndb.close();
      }
    });

    it('remove симметричной пары снимает оба встречных ребра, запись removed одна (876a59ac)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const symKey = 'симметрия снятия 876a59ac';
        const sym = createNetworkProperty(
          ndb,
          { name: symKey, value_type: 'link', name_forward: symKey, name_reverse: symKey },
          USER,
        );
        const linkTypeId = sym.config?.link_type_id as string;
        const owner = createThought(ndb, { title: 'Владелец снятия 876a59ac' }, USER);
        const target = createThought(ndb, { title: 'Цель снятия 876a59ac' }, USER);
        // Оба встречных ребра — прямая фикстура: add живого встречного ребра
        // по симметричному значению — no-op (требование 876a59ac).
        const outLink = createLink(
          ndb,
          { source_id: owner.id, target_id: target.id, type_id: linkTypeId },
          USER,
        );
        const inLink = createLink(
          ndb,
          { source_id: target.id, target_id: owner.id, type_id: linkTypeId },
          USER,
        );

        const removed = removeLinkPropertyValue(ndb, 'thought', owner.id, symKey, target.id, USER);
        assert.equal(removed.removals.length, 2, 'сняты оба встречных ребра');
        assert.equal(removed.link_id, outLink.id, 'link_id — исходящее ребро владельца');
        assert.deepEqual(getLinkPropertyValues(ndb, 'thought', owner.id, linkTypeId, 'out'), []);
        assert.deepEqual(getLinkPropertyValues(ndb, 'thought', owner.id, linkTypeId, 'in'), []);
        assert.equal(getLink(ndb, outLink.id), null);
        assert.equal(getLink(ndb, inLink.id), null);
        // Повтор — no-op.
        const again = removeLinkPropertyValue(ndb, 'thought', owner.id, symKey, target.id, USER);
        assert.equal(again.link_id, null);
        assert.deepEqual(again.removals, []);
      } finally {
        ndb.close();
      }
    });

    it('дефолт в реестре отвергает несуществующую цель; применение молча пропускает её (55853d6e)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const prop = createNetworkProperty(
          ndb,
          {
            name: 'default-link',
            value_type: 'link',
            name_forward: 'default-link',
            name_reverse: 'default-link-back',
          },
          USER,
        );
        const missing = '00000000-0000-4000-8000-0000000000fe';
        const isMissingTargetError = (e: unknown): boolean =>
          e instanceof EtnError &&
          e.code === 'VALIDATION_ERROR' &&
          /references a missing thought/.test(e.message);
        const storedConfig = (): Record<string, unknown> | null =>
          (getNetworkProperty(ndb, prop.id)?.config ?? null) as Record<string, unknown> | null;

        // Путь записи реестра (:609 → normalizeLinkDefaultValue): несуществующий
        // id в config.default_value — VALIDATION_ERROR, конфиг не сохранён.
        assert.equal(storedConfig()?.default_value, undefined, 'дефолта до записи нет');
        assert.throws(
          () =>
            updateNetworkProperty(
              ndb,
              prop.id,
              { config: { ...(prop.config ?? {}), default_value: [missing] } },
              USER,
            ),
          isMissingTargetError,
        );
        assert.equal(
          storedConfig()?.default_value,
          undefined,
          'отказ не сохранил несуществующий id в конфиг свойства',
        );
        assert.throws(
          () =>
            createNetworkProperty(
              ndb,
              {
                name: 'default-link-bad',
                value_type: 'link',
                name_forward: 'default-link-bad',
                name_reverse: 'default-link-bad-back',
                config: { default_value: [missing] },
              },
              USER,
            ),
          isMissingTargetError,
        );
        assert.equal(
          listNetworkProperties(ndb).some((entry) => entry.name === 'default-link-bad'),
          false,
          'отказ не создал свойство с битым дефолтом',
        );

        // Применение дефолта (:1176): тип цели не проверяется — живая цель
        // «чужого» типа остаётся применимой; несуществующая молча пропускается.
        const allowedType = createThoughtType(ndb, { name: 'Разрешённый тип дефолта' }, USER);
        const foreignType = createThoughtType(ndb, { name: 'Чужой тип дефолта' }, USER);
        const withAllowed = updateNetworkProperty(
          ndb,
          prop.id,
          {
            config: {
              ...(prop.config ?? {}),
              allowed_target_type_ids: [allowedType.id],
            },
          },
          USER,
        );
        const allowed = createThought(ndb, { title: 'Цель разрешённого типа', type_id: allowedType.id }, USER);
        const foreign = createThought(ndb, { title: 'Цель чужого типа', type_id: foreignType.id }, USER);
        assert.deepEqual(
          filterApplicableLinkDefaultTargets(ndb, withAllowed.config, [
            allowed.id,
            foreign.id,
            missing,
          ]),
          [allowed.id, foreign.id],
          'тип цели не проверяется: цель вне allowed_target_type_ids остаётся применимой',
        );
        ndb.prepare('DELETE FROM thoughts WHERE id = ?').run(allowed.id);
        ndb.prepare('DELETE FROM thoughts WHERE id = ?').run(foreign.id);
        assert.deepEqual(
          filterApplicableLinkDefaultTargets(ndb, withAllowed.config, [allowed.id, foreign.id]),
          [],
          'физически удалённые цели не применяются',
        );
      } finally {
        ndb.close();
      }
    });

    it('add идемпотентен и не пишет комментарий ребра (задача 74e94948)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const lt = createLinkType(ndb, { name_forward: 'зависит от', name_reverse: 'используется в' }, USER);
        const task = createThoughtType(ndb, { name: 'ЗадачаA' }, USER);
        const comp = createThoughtType(ndb, { name: 'КомпонентA' }, USER);
        createTypeProperty(
          ndb, 'thought_type', task.id,
          { key: 'зависит от', value_type: 'link', config: { link_type_id: lt.id, direction: 'out' } },
          USER,
        );
        const a = createThought(ndb, { title: 'Задача A1', type_id: task.id }, USER);
        const b = createThought(ndb, { title: 'Компонент A1', type_id: comp.id }, USER);

        const first = addLinkPropertyValue(ndb, 'thought', a.id, 'зависит от', b.id, USER);
        assert.equal(first.created, true);
        const second = addLinkPropertyValue(ndb, 'thought', a.id, 'зависит от', b.id, USER);
        assert.equal(second.created, false);
        assert.equal(second.link_id, first.link_id);

        const values = getLinkPropertyValues(ndb, 'thought', a.id, lt.id, 'out');
        assert.equal(values.length, 1);
        // Параметр `comment` снят: комментарий ребра пишется отдельным шагом.
        assert.equal(values[0]!.comment, null);
      } finally {
        ndb.close();
      }
    });

    it('remove в основе удаляет ребро физически (умное удаление, 0.14.1)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const lt = createLinkType(ndb, { name_forward: 'зависит от', name_reverse: 'используется в' }, USER);
        const task = createThoughtType(ndb, { name: 'ЗадачаR' }, USER);
        const comp = createThoughtType(ndb, { name: 'КомпонентR' }, USER);
        createTypeProperty(
          ndb, 'thought_type', task.id,
          { key: 'зависит от', value_type: 'link', config: { link_type_id: lt.id, direction: 'out' } },
          USER,
        );
        const a = createThought(ndb, { title: 'Задача R1', type_id: task.id }, USER);
        const b = createThought(ndb, { title: 'Компонент R1', type_id: comp.id }, USER);

        const { link_id } = addLinkPropertyValue(ndb, 'thought', a.id, 'зависит от', b.id, USER);
        const removed = removeLinkPropertyValue(ndb, 'thought', a.id, 'зависит от', b.id, USER);

        // 0.14.1 (ADR a967d865): удаление в основе — физическое, без корзины.
        assert.equal(removed.action, 'deleted');
        assert.equal(getLinkPropertyValues(ndb, 'thought', a.id, lt.id, 'out').length, 0);
        assert.equal(getLink(ndb, link_id), null);
      } finally {
        ndb.close();
      }
    });

    it('повторная установка значения восстанавливает корзинное ребро той же тройки', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const lt = createLinkType(ndb, { name_forward: 'зависит от', name_reverse: 'используется в' }, USER);
        const task = createThoughtType(ndb, { name: 'ЗадачаBack' }, USER);
        const comp = createThoughtType(ndb, { name: 'КомпонентBack' }, USER);
        createTypeProperty(
          ndb, 'thought_type', task.id,
          { key: 'зависит от', value_type: 'link', config: { link_type_id: lt.id, direction: 'out' } },
          USER,
        );
        const a = createThought(ndb, { title: 'Задача Back1', type_id: task.id }, USER);
        const b = createThought(ndb, { title: 'Компонент Back1', type_id: comp.id }, USER);

        const { link_id } = addLinkPropertyValue(ndb, 'thought', a.id, 'зависит от', b.id, USER);
        // Постоянный комментарий ребра пишется отдельным шагом (параметр
        // `comment` у add снят, задача 74e94948) — фикстура прямой записью.
        createComment(
          ndb,
          'link',
          link_id,
          { kind: 'permanent', title: null, body_md: 'важно' },
          USER,
        );
        // Корзина создаётся явной командой корзины (PATCH/DELETE links), а не
        // умным удалением цели: в основе то удаляет физически.
        updateLink(ndb, link_id, { marked_for_deletion: true }, undefined, USER);

        // Постановка значения поверх корзинного ребра той же тройки: не сырая
        // ошибка UNIQUE (029) и не дубль, а восстановление того же ребра.
        const again = addLinkPropertyValue(ndb, 'thought', a.id, 'зависит от', b.id, USER);
        assert.equal(again.created, false, 'восстановление — не создание');
        assert.equal(again.restored, true);
        assert.equal(again.link_id, link_id, 'восстанавливается то же ребро');
        const link = getLink(ndb, link_id);
        assert.ok(link !== null && link.marked_for_deletion === false);
        const values = getLinkPropertyValues(ndb, 'thought', a.id, lt.id, 'out');
        assert.equal(values.length, 1);
        assert.equal(values[0]!.comment, 'важно', 'комментарий корзинного ребра сохраняется');

        // Идемпотентность: повтор по живому ребру — no-op с тем же id.
        const third = addLinkPropertyValue(ndb, 'thought', a.id, 'зависит от', b.id, USER);
        assert.equal(third.created, false);
        assert.equal(third.link_id, link_id);
      } finally {
        ndb.close();
      }
    });

    it('set работает по живым рёбрам: цель в корзине не восстанавливается (0.14.1)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const lt = createLinkType(ndb, { name_forward: 'зависит от', name_reverse: 'используется в' }, USER);
        const task = createThoughtType(ndb, { name: 'ЗадачаBackSet' }, USER);
        const comp = createThoughtType(ndb, { name: 'КомпонентBackSet' }, USER);
        createTypeProperty(
          ndb, 'thought_type', task.id,
          { key: 'зависит от', value_type: 'link', config: { link_type_id: lt.id, direction: 'out' } },
          USER,
        );
        const a = createThought(ndb, { title: 'Задача BackSet1', type_id: task.id }, USER);
        const b = createThought(ndb, { title: 'Компонент BackSet1', type_id: comp.id }, USER);
        const c = createThought(ndb, { title: 'Компонент BackSet2', type_id: comp.id }, USER);

        setPropertyValue(ndb, 'thought', a.id, 'зависит от', [b.id, c.id], USER);
        // Корзина создаётся явной командой корзины: умное удаление в основе
        // удаляет физически, поэтому Z1-инвариант проверяем над заведомо
        // помеченным ребром.
        const cLink = getLinkPropertyValues(ndb, 'thought', a.id, lt.id, 'out').find(
          (valuesRow) => valuesRow.target_id === c.id,
        );
        updateLink(ndb, cLink!.link_id, { marked_for_deletion: true }, undefined, USER);
        // 0.14.1 (спека 906a29c9): set работает по ЖИВЫМ рёбрам — корзинная
        // цель набором не восстанавливается (её возвращает только links.restore)
        // и не удаляется; дубль не создаётся (уникальный индекс 029).
        const echoed = setPropertyValue(ndb, 'thought', a.id, 'зависит от', [b.id, c.id], USER);
        assert.deepEqual([echoed.value], [b.id], 'эхо — фактический живой набор');
        const values = getLinkPropertyValues(ndb, 'thought', a.id, lt.id, 'out');
        assert.equal(values.length, 1);
        assert.equal(values[0]!.target_id, b.id);
        const trashed = getLink(ndb, cLink!.link_id);
        assert.ok(trashed !== null && trashed.marked_for_deletion === true, 'корзинное ребро не тронуто');
      } finally {
        ndb.close();
      }
    });

    it('set — полная замена набора, лишние рёбра удаляются по умному правилу', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const lt = createLinkType(ndb, { name_forward: 'зависит от', name_reverse: 'используется в' }, USER);
        const task = createThoughtType(ndb, { name: 'ЗадачаSet' }, USER);
        const comp = createThoughtType(ndb, { name: 'КомпонентSet' }, USER);
        createTypeProperty(
          ndb, 'thought_type', task.id,
          { key: 'зависит от', value_type: 'link', config: { link_type_id: lt.id, direction: 'out' } },
          USER,
        );
        const a = createThought(ndb, { title: 'Задача Set1', type_id: task.id }, USER);
        const b = createThought(ndb, { title: 'Компонент Set1', type_id: comp.id }, USER);
        const c = createThought(ndb, { title: 'Компонент Set2', type_id: comp.id }, USER);

        setPropertyValue(ndb, 'thought', a.id, 'зависит от', [b.id, c.id], USER);
        assert.equal(getLinkPropertyValues(ndb, 'thought', a.id, lt.id, 'out').length, 2);

        setPropertyValue(ndb, 'thought', a.id, 'зависит от', [b.id], USER);
        const values = getLinkPropertyValues(ndb, 'thought', a.id, lt.id, 'out');
        assert.equal(values.length, 1);
        assert.equal(values[0]!.target_id, b.id);
      } finally {
        ndb.close();
      }
    });

    it('структурные «Родители»/«Потомки» есть у каждой мысли и не обязательны', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const tt = createThoughtType(ndb, { name: 'Раздел' }, USER);
        const parent = createThought(ndb, { title: 'Родитель', type_id: tt.id }, USER);
        const child = createThought(ndb, { title: 'Ребёнок', type_id: tt.id }, USER);

        // Не обязательны: у корневой мысли родителей нет — предупреждений нет.
        assert.deepEqual(computeThoughtCardWarnings(ndb, parent.id), []);

        // Запись через «Потомки» создаёт структурное ребро.
        setPropertyValue(ndb, 'thought', parent.id, 'Потомки', [child.id], USER);
        const values = getPropertyValuesWithLinks(ndb, 'thought', parent.id);
        const potomki = values.find(
          (v) => v.value_type === 'link' && 'values' in v && v.property_name === 'Потомки',
        ) as { values: Array<{ target_id: string }> } | undefined;
        assert.ok(potomki !== undefined);
        assert.deepEqual(potomki.values.map((v) => v.target_id), [child.id]);
      } finally {
        ndb.close();
      }
    });
  },
);

/**
 * Направление ЗАПИСИ свойства-связи по стороне привязки владельца (0.8.2, ошибка
 * c67676f3): свойство привязано источником к одному типу и назначением к
 * другому; заполнение у цели обязано создать ребро значение → владелец, чтобы
 * прочитаться тем же свойством (а не лечь в обратную сторону).
 */
describe(
  'link-property write direction by owner binding side (0.8.2, c67676f3)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    /** Живые типизированные рёбра сети — для проверки направления. */
    function liveTypedEdges(
      ndb: NetworkDb,
      linkTypeId: string,
    ): Array<{ source_id: string; target_id: string }> {
      return ndb
        .prepare(
          `SELECT source_id, target_id FROM links_v
            WHERE type_id = ? AND active = 1 AND marked_for_deletion = 0
            ORDER BY source_id, target_id`,
        )
        .all(linkTypeId) as Array<{ source_id: string; target_id: string }>;
    }

    /** Карточка: свойство-связь по имени с его значениями. */
    function findLinkValues(
      ndb: NetworkDb,
      thoughtId: string,
      propertyName: string,
    ): Array<{ target_id: string }> | undefined {
      const found = getPropertyValuesWithLinks(ndb, 'thought', thoughtId).find(
        (v) => v.value_type === 'link' && 'values' in v && v.property_name === propertyName,
      );
      return found !== undefined && 'values' in found
        ? (found.values as Array<{ target_id: string }>).map((v) => ({ target_id: v.target_id }))
        : undefined;
    }

    /**
     * Свойство «организации категории / категория организации»: тип источника
     * «Категория» привязан стороной source, тип назначения «Организация» —
     * стороной target. Третий тип к свойству не привязан.
     */
    function seedCategoryOrg(ndb: NetworkDb) {
      const category = createThoughtType(ndb, { name: 'Категория-тип' }, USER);
      const org = createThoughtType(ndb, { name: 'Организация-тип' }, USER);
      const other = createThoughtType(ndb, { name: 'Прочее-тип' }, USER);
      const prop = createNetworkProperty(
        ndb,
        {
          name: 'организации категории',
          value_type: 'link',
          name_forward: 'организации категории',
          name_reverse: 'категория организации',
        },
        USER,
      );
      const linkTypeId = (prop.config?.link_type_id ?? '') as string;
      createTypeProperty(
        ndb,
        'thought_type',
        category.id,
        { key: 'организации категории', value_type: 'link', side: 'source' },
        USER,
      );
      createTypeProperty(
        ndb,
        'thought_type',
        org.id,
        { key: 'организации категории', value_type: 'link', side: 'target' },
        USER,
      );
      return { category, org, other, linkTypeId };
    }

    it('со стороны source: ребро владелец → значение, видно с обеих сторон', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const { category, org, linkTypeId } = seedCategoryOrg(ndb);
        const c = createThought(ndb, { title: 'Медицина', type_id: category.id }, USER);
        const o = createThought(ndb, { title: 'Поликлиника', type_id: org.id }, USER);

        setPropertyValue(ndb, 'thought', c.id, 'организации категории', o.id, USER);

        assert.deepEqual(liveTypedEdges(ndb, linkTypeId), [{ source_id: c.id, target_id: o.id }]);
        const catVals = getLinkPropertyValues(ndb, 'thought', c.id, linkTypeId, 'out');
        assert.equal(catVals.length, 1);
        assert.equal(catVals[0]!.target_id, o.id);
        // Обратная сторона тоже прочитывает то же ребро.
        assert.deepEqual(findLinkValues(ndb, o.id, 'категория организации'), [{ target_id: c.id }]);
      } finally {
        ndb.close();
      }
    });

    it('со стороны target: ребро значение → владелец, значение читается этим же свойством', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const { category, org, linkTypeId } = seedCategoryOrg(ndb);
        const c = createThought(ndb, { title: 'Медицина 2', type_id: category.id }, USER);
        const o = createThought(ndb, { title: 'Поликлиника 2', type_id: org.id }, USER);

        // Заполняем свойство У ОРГАНИЗАЦИИ (владелец — цель привязки).
        setPropertyValue(ndb, 'thought', o.id, 'категория организации', c.id, USER);

        // Ребро обязано лечь категория → организация (значение → владелец).
        assert.deepEqual(liveTypedEdges(ndb, linkTypeId), [{ source_id: c.id, target_id: o.id }]);
        // И прочитаться этим же свойством у организации.
        assert.deepEqual(findLinkValues(ndb, o.id, 'категория организации'), [{ target_id: c.id }]);
        const inVals = getLinkPropertyValues(ndb, 'thought', o.id, linkTypeId, 'in');
        assert.equal(inVals.length, 1);
        assert.equal(inVals[0]!.target_id, c.id);
      } finally {
        ndb.close();
      }
    });

    it('повторное заполнение target-стороны идемпотентно (значение не теряется)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const { category, org, linkTypeId } = seedCategoryOrg(ndb);
        const c = createThought(ndb, { title: 'Медицина 3', type_id: category.id }, USER);
        const o = createThought(ndb, { title: 'Поликлиника 3', type_id: org.id }, USER);

        setPropertyValue(ndb, 'thought', o.id, 'категория организации', c.id, USER);
        setPropertyValue(ndb, 'thought', o.id, 'категория организации', c.id, USER);
        assert.deepEqual(liveTypedEdges(ndb, linkTypeId), [{ source_id: c.id, target_id: o.id }]);
        assert.deepEqual(findLinkValues(ndb, o.id, 'категория организации'), [{ target_id: c.id }]);
      } finally {
        ndb.close();
      }
    });

    it('любой тип цели принимается; направление — по стороне привязки (ревизия 11.12.2026)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const { category, org, other, linkTypeId } = seedCategoryOrg(ndb);
        const c = createThought(ndb, { title: 'Медицина 4', type_id: category.id }, USER);
        const o = createThought(ndb, { title: 'Поликлиника 4', type_id: org.id }, USER);
        const x = createThought(ndb, { title: 'Прочее 4', type_id: other.id }, USER);

        // Владелец target: «Прочее» не отвергается — тип привязки подсказывает
        // пикеру, но запись принимает любую существующую мысль (55853d6e).
        setPropertyValue(ndb, 'thought', o.id, 'категория организации', x.id, USER);
        assert.deepEqual(liveTypedEdges(ndb, linkTypeId), [
          { source_id: x.id, target_id: o.id },
        ]);
        // Владелец source: та же свобода, направление — владелец → цель.
        setPropertyValue(ndb, 'thought', c.id, 'организации категории', x.id, USER);
        assert.deepEqual(
          liveTypedEdges(ndb, linkTypeId),
          [
            { source_id: x.id, target_id: o.id },
            { source_id: c.id, target_id: x.id },
          ].sort((a, b) => a.source_id.localeCompare(b.source_id)),
        );
        // Правильная по привязке сторона по-прежнему проходит.
        setPropertyValue(ndb, 'thought', o.id, 'категория организации', c.id, USER);
      } finally {
        ndb.close();
      }
    });

    it('remove находит ребро с обеих сторон', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const { category, org, linkTypeId } = seedCategoryOrg(ndb);
        const c1 = createThought(ndb, { title: 'Медицина 5', type_id: category.id }, USER);
        const o1 = createThought(ndb, { title: 'Поликлиника 5', type_id: org.id }, USER);
        const c2 = createThought(ndb, { title: 'Медицина 6', type_id: category.id }, USER);
        const o2 = createThought(ndb, { title: 'Поликлиника 6', type_id: org.id }, USER);

        // Ребро создано со стороны source; удаляем со стороны target.
        const first = addLinkPropertyValue(
          ndb, 'thought', c1.id, 'организации категории', o1.id, USER,
        );
        const removed = removeLinkPropertyValue(
          ndb, 'thought', o1.id, 'категория организации', c1.id, USER,
        );
        assert.equal(removed.link_id, first.link_id);

        // Ребро создано со стороны target; удаляем со стороны source.
        const second = addLinkPropertyValue(
          ndb, 'thought', o2.id, 'категория организации', c2.id, USER,
        );
        const removed2 = removeLinkPropertyValue(
          ndb, 'thought', c2.id, 'организации категории', o2.id, USER,
        );
        assert.equal(removed2.link_id, second.link_id);

        assert.deepEqual(liveTypedEdges(ndb, linkTypeId), []);
        // Умное удаление в основе физическое: рёбер нет ни в каком виде.
        assert.equal(removed.action, 'deleted');
        assert.equal(removed2.action, 'deleted');
        assert.equal(getLink(ndb, first.link_id), null);
        assert.equal(getLink(ndb, second.link_id), null);
      } finally {
        ndb.close();
      }
    });
  },
);

/**
 * Направление записи/удаления для ВНЕТИПОВОГО display-ключа (0.8.2, ошибка
 * 748b80fd): ключом служит display-имя стороны свойства-связи
 * (`name_forward`/`name_reverse`), и направление рёбер обязано выводиться из
 * ИМЕНИ стороны, а не из стороны привязки владельца. Иначе forward-ключ у
 * владельца-цели удалял бы типовое ВХОДЯЩЕЕ ребро вместо «неправильного»
 * исходящего.
 */
describe(
  'outside-type link key direction from display name (0.8.2, 748b80fd)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    /** Живые типизированные рёбра сети — для проверки направления. */
    function liveTypedEdges(
      ndb: NetworkDb,
      linkTypeId: string,
    ): Array<{ source_id: string; target_id: string }> {
      return ndb
        .prepare(
          `SELECT source_id, target_id FROM links_v
            WHERE type_id = ? AND active = 1 AND marked_for_deletion = 0
            ORDER BY source_id, target_id`,
        )
        .all(linkTypeId) as Array<{ source_id: string; target_id: string }>;
    }

    /**
     * Свойство «организации категории / категория организации»: «Категория»
     * привязана стороной source, «Организация» — стороной target. Третий тип
     * к свойству не привязан (внетиповой владелец).
     */
    function seedCategoryOrg(ndb: NetworkDb) {
      const category = createThoughtType(ndb, { name: 'Категория-тип' }, USER);
      const org = createThoughtType(ndb, { name: 'Организация-тип' }, USER);
      const other = createThoughtType(ndb, { name: 'Прочее-тип' }, USER);
      const prop = createNetworkProperty(
        ndb,
        {
          name: 'организации категории',
          value_type: 'link',
          name_forward: 'организации категории',
          name_reverse: 'категория организации',
        },
        USER,
      );
      const linkTypeId = (prop.config?.link_type_id ?? '') as string;
      createTypeProperty(
        ndb,
        'thought_type',
        category.id,
        { key: 'организации категории', value_type: 'link', side: 'source' },
        USER,
      );
      createTypeProperty(
        ndb,
        'thought_type',
        org.id,
        { key: 'организации категории', value_type: 'link', side: 'target' },
        USER,
      );
      return { category, org, other, linkTypeId };
    }

    it('forward-ключ у владельца-цели удаляет ИСХОДЯЩЕЕ ребро, не задевая типовое входящее', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const { category, org, linkTypeId } = seedCategoryOrg(ndb);
        const c = createThought(ndb, { title: 'Медицина F', type_id: category.id }, USER);
        const o = createThought(ndb, { title: 'Поликлиника F', type_id: org.id }, USER);

        // Правильное типовое входящее ребро (категория → организация): создаётся
        // заполнением обратного имени у организации.
        setPropertyValue(ndb, 'thought', o.id, 'категория организации', c.id, USER);
        // «Неправильное» внетиповое исходящее ребро организация → категория —
        // ровно то, что показывает запись «организации категории (связь)».
        const wrong = createLink(ndb, { source_id: o.id, target_id: c.id, type_id: linkTypeId }, USER);

        const removed = removeLinkPropertyValue(
          ndb, 'thought', o.id, 'организации категории', c.id, USER,
        );
        const { link_id } = removed;

        // Удалено именно исходящее ребро, типовое входящее осталось живым.
        assert.equal(link_id, wrong.id);
        assert.equal(removed.action, 'deleted');
        assert.equal(getLink(ndb, wrong.id), null);
        assert.deepEqual(liveTypedEdges(ndb, linkTypeId), [{ source_id: c.id, target_id: o.id }]);
      } finally {
        ndb.close();
      }
    });

    it('reverse-ключ снимает ВХОДЯЩЕЕ ребро у внетипового владельца', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const { category, other, linkTypeId } = seedCategoryOrg(ndb);
        const c = createThought(ndb, { title: 'Медицина R', type_id: category.id }, USER);
        const x = createThought(ndb, { title: 'Прочее R', type_id: other.id }, USER);
        const edge = createLink(ndb, { source_id: c.id, target_id: x.id, type_id: linkTypeId }, USER);

        // У «Прочего» свойство не подключено: запись «категория организации» —
        // внетиповое входящее ребро, ключ — обратное display-имя.
        const removed = removeLinkPropertyValue(
          ndb, 'thought', x.id, 'категория организации', c.id, USER,
        );
        const { link_id } = removed;
        assert.equal(link_id, edge.id);
        assert.equal(removed.action, 'deleted');
        assert.equal(getLink(ndb, edge.id), null);
        assert.deepEqual(liveTypedEdges(ndb, linkTypeId), []);
      } finally {
        ndb.close();
      }
    });

    it('display-ключ пишет рёбра соответствующего направления', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const { category, org, other, linkTypeId } = seedCategoryOrg(ndb);
        const c = createThought(ndb, { title: 'Медицина W', type_id: category.id }, USER);
        const o = createThought(ndb, { title: 'Поликлиника W', type_id: org.id }, USER);
        const x = createThought(ndb, { title: 'Прочее W', type_id: other.id }, USER);

        // Прямое имя (forward) у внетипового владельца → исходящее ребро.
        setPropertyValue(ndb, 'thought', x.id, 'организации категории', o.id, USER);
        assert.deepEqual(liveTypedEdges(ndb, linkTypeId), [{ source_id: x.id, target_id: o.id }]);

        // Обратное имя (reverse) у того же владельца → входящее ребро.
        addLinkPropertyValue(ndb, 'thought', x.id, 'категория организации', c.id, USER);
        // Порядок рёбер — по строковым id, поэтому сверяем набор пар.
        const edges = liveTypedEdges(ndb, linkTypeId);
        assert.equal(edges.length, 2);
        const pairs = new Set(edges.map((e) => `${e.source_id}|${e.target_id}`));
        assert.ok(pairs.has(`${c.id}|${x.id}`), 'обратный ключ создал входящее ребро c→x');
        assert.ok(pairs.has(`${x.id}|${o.id}`), 'прямой ключ создал исходящее ребро x→o');
      } finally {
        ndb.close();
      }
    });
  },
);

/** Набор для матрицы записи: типовое свойство-связь + владелец + четыре цели. */
function seedWriteMatrix(ndb: NetworkDb): {
  owner: ReturnType<typeof createThought>;
  targets: ReturnType<typeof createThought>[];
  linkTypeId: string;
  key: string;
  typeId: string;
} {
  const lt = createLinkType(
    ndb,
    { name_forward: 'матрица зависит от', name_reverse: 'матрица используется в' },
    USER,
  );
  const tt = createThoughtType(ndb, { name: 'МатрицаЗаписи' }, USER);
  const key = 'матрица зависит от';
  createTypeProperty(
    ndb,
    'thought_type',
    tt.id,
    { key, value_type: 'link', config: { link_type_id: lt.id, direction: 'out' } },
    USER,
  );
  const owner = createThought(ndb, { title: 'Владелец матрицы', type_id: tt.id }, USER);
  const targets = ['M1', 'M2', 'M3', 'M4'].map((suffix) =>
    createThought(ndb, { title: `Цель матрицы ${suffix}`, type_id: tt.id }, USER),
  );
  return { owner, targets, linkTypeId: lt.id, key, typeId: tt.id };
}

describe(
  'матрица записи свойств-связей (cd67777c)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    /** Эхо записи по ключу: канон `targets`/`added[]`/`removed[]` обязателен. */
    function echoOf(
      result: ReturnType<typeof writePropertySet>,
      key: string,
    ): NonNullable<ReturnType<typeof linkWriteEchoOf>> {
      const value = result.values[key];
      assert.ok(value !== undefined, `нет значения по ключу ${key}`);
      const echo = linkWriteEchoOf(value);
      assert.ok(echo !== null, `нет канона эха по ключу ${key}`);
      return echo;
    }

    it('create / no-op / restore / remove / replace / add+remove / add+replace / симметрия', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const s = seedWriteMatrix(ndb);
        const [t1, t2, t3, t4] = s.targets.map((t) => t.id) as [string, string, string, string];

        // create: новое ребро.
        const created = echoOf(
          writePropertySet(ndb, s.owner.id, { properties: { [s.key]: t1 } }, USER),
          s.key,
        );
        assert.deepEqual(created.targets, [t1]);
        assert.deepEqual(
          created.added.map((a) => ({
            target_id: a.target_id,
            created: a.created,
            restored: a.restored,
          })),
          [{ target_id: t1, created: true, restored: false }],
        );
        assert.deepEqual(created.removed, []);
        const t1Link = created.added[0]!.link_id;
        assert.notEqual(getLink(ndb, t1Link), null);

        // no-op: живое ребро — запись есть, оба флага false, id тот же.
        const noop = echoOf(
          writePropertySet(ndb, s.owner.id, { properties: { [s.key]: t1 } }, USER),
          s.key,
        );
        assert.deepEqual(
          noop.added.map((a) => ({
            target_id: a.target_id,
            created: a.created,
            restored: a.restored,
          })),
          [{ target_id: t1, created: false, restored: false }],
        );
        assert.equal(noop.added[0]!.link_id, t1Link);
        assert.deepEqual(noop.removed, []);

        // ADD не снимает прежние цели: ребро t1 остаётся живым.
        const added2 = echoOf(
          writePropertySet(ndb, s.owner.id, { properties: { [s.key]: t2 } }, USER),
          s.key,
        );
        assert.deepEqual(added2.targets, [t1, t2].sort());
        const t2Link = added2.added[0]!.link_id;
        assert.equal(added2.added[0]!.created, true);
        assert.equal(getLink(ndb, t1Link)?.marked_for_deletion, false);

        // restore: корзинное ребро той же тройки поднимается, id не меняется.
        updateLink(ndb, t1Link, { marked_for_deletion: true }, undefined, USER);
        const restored = echoOf(
          writePropertySet(ndb, s.owner.id, { properties: { [s.key]: t1 } }, USER),
          s.key,
        );
        assert.deepEqual(
          restored.added.map((a) => ({
            target_id: a.target_id,
            created: a.created,
            restored: a.restored,
          })),
          [{ target_id: t1, created: false, restored: true }],
        );
        assert.equal(restored.added[0]!.link_id, t1Link);
        assert.equal(getLink(ndb, t1Link)?.marked_for_deletion, false);

        // remove: одна запись на цель, action — фактическое действие.
        const removedT2 = echoOf(
          writePropertySet(ndb, s.owner.id, { properties_remove: { [s.key]: [t2] } }, USER),
          s.key,
        );
        assert.deepEqual(removedT2.targets, [t1]);
        assert.deepEqual(
          removedT2.removed.map((r) => ({ target_id: r.target_id, action: r.action })),
          [{ target_id: t2, action: 'deleted' }],
        );
        assert.equal(removedT2.removed[0]!.link_id, t2Link);
        assert.equal(getLink(ndb, t2Link), null);

        // replace: живой набор заменяется, снятая цель — в removed[].
        const replaced = echoOf(
          writePropertySet(ndb, s.owner.id, { properties_replace: { [s.key]: [t3] } }, USER),
          s.key,
        );
        assert.deepEqual(replaced.targets, [t3]);
        assert.deepEqual(
          replaced.removed.map((r) => ({ target_id: r.target_id, action: r.action })),
          [{ target_id: t1, action: 'deleted' }],
        );
        assert.equal(replaced.removed[0]!.link_id, t1Link);
        const t3Link = replaced.added[0]!.link_id;
        assert.equal(replaced.added[0]!.created, true);

        // add+remove одной цели — противоречие N5, состояние не меняется.
        assert.throws(
          () =>
            writePropertySet(
              ndb,
              s.owner.id,
              {
                properties: { [s.key]: t3 },
                properties_remove: { [s.key]: [t3] },
              },
              USER,
            ),
          (err: unknown) =>
            err instanceof EtnError &&
            err.code === 'VALIDATION_ERROR' &&
            (err.details as { target_id?: string }).target_id === t3,
        );
        assert.deepEqual(
          getLinkPropertyValues(ndb, 'thought', s.owner.id, s.linkTypeId, 'out').map(
            (v) => v.target_id,
          ),
          [t3],
          'состояние не изменилось',
        );

        // add+replace с повторной целью: цель жива, запись в added[] одна.
        const addReplace = echoOf(
          writePropertySet(
            ndb,
            s.owner.id,
            {
              properties: { [s.key]: t4 },
              properties_replace: { [s.key]: [t3, t4] },
            },
            USER,
          ),
          s.key,
        );
        assert.deepEqual(addReplace.targets, [t3, t4].sort());
        assert.deepEqual(
          addReplace.added.map((a) => ({
            target_id: a.target_id,
            created: a.created,
            restored: a.restored,
          })),
          [
            { target_id: t4, created: true, restored: false },
            { target_id: t3, created: false, restored: false },
          ],
        );

        // replace и корзина: MCP-путь — явная ошибка до записи.
        updateLink(ndb, t3Link, { marked_for_deletion: true }, undefined, USER);
        assert.throws(
          () =>
            writePropertySet(
              ndb,
              s.owner.id,
              { properties_replace: { [s.key]: [t3, t4] } },
              USER,
              undefined,
              { rejectBasketTargets: true },
            ),
          (err: unknown) =>
            err instanceof EtnError &&
            err.code === 'VALIDATION_ERROR' &&
            (err.details as { reason?: string }).reason === 'target-in-basket' &&
            (err.details as { target_id?: string }).target_id === t3,
        );
        assert.equal(getLink(ndb, t3Link)?.marked_for_deletion, true);
        assert.deepEqual(
          getLinkPropertyValues(ndb, 'thought', s.owner.id, s.linkTypeId, 'out').map(
            (v) => v.target_id,
          ),
          [t4],
        );

        // add+replace с целью в корзине: ADD восстанавливает её, replace не
        // отвергает — запись по факту (restored: true), без ошибки.
        const t4Link = addReplace.added.find((a) => a.target_id === t4)!.link_id;
        updateLink(ndb, t4Link, { marked_for_deletion: true }, undefined, USER);
        const addReplaceBasket = echoOf(
          writePropertySet(
            ndb,
            s.owner.id,
            {
              properties: { [s.key]: t4 },
              properties_replace: { [s.key]: [t4] },
            },
            USER,
            undefined,
            { rejectBasketTargets: true },
          ),
          s.key,
        );
        assert.deepEqual(
          addReplaceBasket.added.map((a) => ({
            target_id: a.target_id,
            created: a.created,
            restored: a.restored,
          })),
          [{ target_id: t4, created: false, restored: true }],
        );
        assert.deepEqual(addReplaceBasket.removed, []);
        assert.equal(getLink(ndb, t4Link)?.marked_for_deletion, false);

        // Симметричное свойство: одна цель, no-op по встречному ребру, снятие
        // обоих встречных рёбер — одна запись removed[] с исходящим link_id.
        const symLt = createLinkType(
          ndb,
          { name_forward: 'матрица см. также', name_reverse: 'матрица см. также' },
          USER,
        );
        const symKey = 'матрица см. также';
        createTypeProperty(
          ndb,
          'thought_type',
          s.typeId,
          { key: symKey, value_type: 'link', config: { link_type_id: symLt.id, direction: 'out' } },
          USER,
        );
        const symOwner = createThought(ndb, { title: 'Владелец симметрии', type_id: s.typeId }, USER);
        const symTarget = createThought(ndb, { title: 'Цель симметрии', type_id: s.typeId }, USER);
        const symCreated = echoOf(
          writePropertySet(ndb, symOwner.id, { properties: { [symKey]: symTarget.id } }, USER),
          symKey,
        );
        assert.deepEqual(symCreated.targets, [symTarget.id]);
        const symLink = symCreated.added[0]!.link_id;
        const symNoop = echoOf(
          writePropertySet(ndb, symOwner.id, { properties: { [symKey]: symTarget.id } }, USER),
          symKey,
        );
        assert.deepEqual(
          symNoop.added.map((a) => ({ created: a.created, restored: a.restored })),
          [{ created: false, restored: false }],
        );
        assert.equal(symNoop.added[0]!.link_id, symLink);
        // Однозначное симметричное имя: `side` адресовать нечего — отказ
        // (требование ce82641f, задача 74e94948), встречное ребро не создаётся.
        assert.throws(
          () =>
            addLinkPropertyValue(
              ndb, 'thought', symOwner.id, symKey, symTarget.id, USER, 'target',
            ),
          (err: unknown) =>
            err instanceof EtnError &&
            err.code === 'VALIDATION_ERROR' &&
            (err.details as { field?: string }).field === 'side',
        );
        assert.equal(getLinkPropertyValues(ndb, 'thought', symOwner.id, symLt.id, 'in').length, 0);
        const symRemoved = echoOf(
          writePropertySet(ndb, symOwner.id, { properties_remove: { [symKey]: [symTarget.id] } }, USER),
          symKey,
        );
        assert.deepEqual(
          symRemoved.removed.map((r) => ({ target_id: r.target_id, action: r.action })),
          [{ target_id: symTarget.id, action: 'deleted' }],
        );
        assert.equal(symRemoved.removed[0]!.link_id, symLink, 'link_id — исходящее ребро владельца');
        assert.deepEqual(getLinkPropertyValues(ndb, 'thought', symOwner.id, symLt.id, 'out'), []);
        assert.deepEqual(getLinkPropertyValues(ndb, 'thought', symOwner.id, symLt.id, 'in'), []);
      } finally {
        ndb.close();
      }
    });

    it('N25: пустые массивы, дубли и предел 500 целей на ключ', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const s = seedWriteMatrix(ndb);
        const [t1, t2] = s.targets.map((t) => t.id) as [string, string, string, string];
        const first = echoOf(
          writePropertySet(ndb, s.owner.id, { properties: { [s.key]: t1 } }, USER),
          s.key,
        );
        const firstLink = first.added[0]!.link_id;
        const updatedBefore = (
          ndb.prepare('SELECT updated_at FROM thoughts_v WHERE id = ?').get(s.owner.id) as {
            updated_at: string;
          }
        ).updated_at;

        // Пустые блоки — no-op: состояние и владелец не меняются.
        const noopAdd = echoOf(
          writePropertySet(ndb, s.owner.id, { properties: { [s.key]: [] } }, USER),
          s.key,
        );
        assert.deepEqual(noopAdd.targets, [t1]);
        assert.deepEqual(noopAdd.added, []);
        assert.deepEqual(noopAdd.removed, []);
        const noopRemove = echoOf(
          writePropertySet(ndb, s.owner.id, { properties_remove: { [s.key]: [] } }, USER),
          s.key,
        );
        assert.deepEqual(noopRemove.targets, [t1]);
        assert.deepEqual(noopRemove.added, []);
        assert.deepEqual(noopRemove.removed, []);
        const updatedAfter = (
          ndb.prepare('SELECT updated_at FROM thoughts_v WHERE id = ?').get(s.owner.id) as {
            updated_at: string;
          }
        ).updated_at;
        assert.equal(updatedAfter, updatedBefore, 'пустые блоки не трогают владельца');

        // Дубли не размножают added[] и рёбра.
        const dedup = echoOf(
          writePropertySet(ndb, s.owner.id, { properties: { [s.key]: [t2, t2, t2] } }, USER),
          s.key,
        );
        assert.equal(dedup.added.length, 1);
        assert.equal(dedup.added[0]!.target_id, t2);
        assert.deepEqual(dedup.targets, [t1, t2].sort());
        assert.equal(getLink(ndb, firstLink)?.id, firstLink, 'прежнее ребро не снято');

        // Пустой replace очищает набор.
        const cleared = echoOf(
          writePropertySet(ndb, s.owner.id, { properties_replace: { [s.key]: [] } }, USER),
          s.key,
        );
        assert.deepEqual(cleared.targets, []);
        assert.equal(cleared.removed.length, 2);
        assert.deepEqual(
          getLinkPropertyValues(ndb, 'thought', s.owner.id, s.linkTypeId, 'out'),
          [],
        );

        // Предел N25 проверяется до записи: 501 цель — VALIDATION_ERROR.
        const tooMany = Array.from(
          { length: 501 },
          (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
        );
        assert.throws(
          () => writePropertySet(ndb, s.owner.id, { properties: { [s.key]: tooMany } }, USER),
          (err: unknown) =>
            err instanceof EtnError &&
            err.code === 'VALIDATION_ERROR' &&
            (err.details as { limit?: number }).limit === 500 &&
            (err.details as { actual?: number }).actual === 501,
        );
      } finally {
        ndb.close();
      }
    });

    it('properties_remove + properties_replace по одному ключу — VALIDATION_ERROR, состояние не меняется', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const s = seedWriteMatrix(ndb);
        const [t1, t2] = s.targets.map((t) => t.id) as [string, string];
        const before = echoOf(
          writePropertySet(ndb, s.owner.id, { properties: { [s.key]: t1 } }, USER),
          s.key,
        );
        const linkId = before.added[0]!.link_id;

        // Взаимоисключающие намерения по одному ключу отвергаются до записи;
        // `details.fields` называет поле-виновника (контракт батча).
        assert.throws(
          () =>
            writePropertySet(
              ndb,
              s.owner.id,
              {
                properties_remove: { [s.key]: [t2] },
                properties_replace: { [s.key]: [t2] },
              },
              USER,
            ),
          (err: unknown) =>
            err instanceof EtnError &&
            err.code === 'VALIDATION_ERROR' &&
            (err.details as { fields?: string[] }).fields?.[0] === s.key,
        );

        // Состояние не изменилось: живое ребро t1 на месте, ребра к t2 нет.
        assert.equal(getLink(ndb, linkId)?.marked_for_deletion, false);
        assert.deepEqual(
          getLinkPropertyValues(ndb, 'thought', s.owner.id, s.linkTypeId, 'out').map(
            (v) => v.target_id,
          ),
          [t1],
        );
      } finally {
        ndb.close();
      }
    });

    it('added[].comment_id: постоянный комментарий ребра виден и переживает восстановление', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const s = seedWriteMatrix(ndb);
        const [t1] = s.targets.map((t) => t.id) as [string];
        const first = addLinkPropertyValue(
          ndb,
          'thought',
          s.owner.id,
          s.key,
          t1,
          USER,
        );
        // Постоянный комментарий ребра — фикстура прямой записью: `comment` у
        // add снят (задача 74e94948), отдельный шаг появится позднее.
        const seeded = createComment(
          ndb,
          'link',
          first.link_id,
          { kind: 'permanent', title: null, body_md: 'почему эта связь' },
          USER,
        );
        // Уже живое ребро: запись — no-op, но comment_id заполнен.
        const noop = echoOf(
          writePropertySet(ndb, s.owner.id, { properties: { [s.key]: t1 } }, USER),
          s.key,
        );
        const commentId = noop.added[0]!.comment_id;
        assert.equal(commentId, seeded.id);
        assert.equal(getComment(ndb, commentId!)?.body_md, 'почему эта связь');

        updateLink(ndb, first.link_id, { marked_for_deletion: true }, undefined, USER);
        const restored = echoOf(
          writePropertySet(ndb, s.owner.id, { properties: { [s.key]: t1 } }, USER),
          s.key,
        );
        assert.equal(restored.added[0]!.created, false);
        assert.equal(restored.added[0]!.restored, true);
        assert.equal(restored.added[0]!.comment_id, commentId);
        assert.equal(getComment(ndb, commentId!)?.body_md, 'почему эта связь');
        assert.equal(getLink(ndb, first.link_id)?.marked_for_deletion, false);
      } finally {
        ndb.close();
      }
    });

    it('remove в слое: removed[].action = trashed, строка основы не тронута', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const now = new Date().toISOString();
        ndb
          .prepare(
            `INSERT INTO layers (id, parent_id, title, is_base, depth, created_by, created_at, last_activity_at)
             VALUES (?, ?, 'Слой A', 0, 1, 'u', ?, ?)`,
          )
          .run(LAYER_A, BASE_LAYER_ID, now, now);
        const s = seedWriteMatrix(ndb);
        const [t1] = s.targets.map((t) => t.id) as [string];
        const created = echoOf(
          writePropertySet(ndb, s.owner.id, { properties: { [s.key]: t1 } }, USER),
          s.key,
        );
        const linkId = created.added[0]!.link_id;

        // Рабочий слой: ребро основы не удаляется физически, а прячется в
        // корзину слоя — фактическое действие `trashed` (ADR a967d865).
        ndb.useLayer(LAYER_A);
        const removed = echoOf(
          writePropertySet(ndb, s.owner.id, { properties_remove: { [s.key]: [t1] } }, USER),
          s.key,
        );
        assert.deepEqual(removed.targets, []);
        assert.deepEqual(
          removed.removed.map((r) => ({ target_id: r.target_id, action: r.action })),
          [{ target_id: t1, action: 'trashed' }],
        );
        assert.equal(removed.removed[0]!.link_id, linkId);

        const rowIn = (layerId: string) =>
          ndb
            .prepare(
              'SELECT marked_for_deletion FROM links WHERE id = ? AND layer_id = ?',
            )
            .get(linkId, layerId) as { marked_for_deletion: number } | undefined;
        assert.equal(rowIn(BASE_LAYER_ID)?.marked_for_deletion, 0, 'основа не тронута');
        assert.equal(rowIn(LAYER_A)?.marked_for_deletion, 1, 'в слое — корзина');

        // В основе ребро по-прежнему живое.
        ndb.useLayer(BASE_LAYER_ID);
        assert.deepEqual(
          getLinkPropertyValues(ndb, 'thought', s.owner.id, s.linkTypeId, 'out').map(
            (v) => v.target_id,
          ),
          [t1],
        );
        assert.equal(getLink(ndb, linkId)?.marked_for_deletion, false);
      } finally {
        ndb.close();
      }
    });
  },
);

describe(
  'отложенная фаза 2.5: ref в симметричное свойство (cd67777c)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('ref резолвится без side, когда у владельца живы обе стороны; коллизия имён не ослаблена', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        // Симметричное свойство: обе стороны выражают одно отношение, сторона
        // значению не нужна (требование 876a59ac).
        const symKey = 'см. также батч 2.5';
        const sym = createNetworkProperty(
          ndb,
          { name: symKey, value_type: 'link', name_forward: symKey, name_reverse: symKey },
          USER,
        );
        const symTypeId = sym.config?.link_type_id as string;
        const owner = createThought(ndb, { title: 'Владелец симметрии 2.5' }, USER);
        const a = createThought(ndb, { title: 'Симметрия 2.5 A' }, USER);
        const b = createThought(ndb, { title: 'Симметрия 2.5 B' }, USER);
        // Обе стороны владельца живые: out A — ADD, in B — прямая фикстура
        // (направление `side` больше не выбирает, задача 74e94948).
        addLinkPropertyValue(ndb, 'thought', owner.id, symKey, a.id, USER);
        createLink(ndb, { source_id: b.id, target_id: owner.id, type_id: symTypeId }, USER);

        // Отложенный путь: значение называет ref батча, значит весь блок
        // владельца пишется в фазе 2.5, после создания новой мысли.
        const result = writeThoughts(
          ndb,
          {
            network_id: 'in-memory',
            thoughts: [
              { ref: 'n', thought: { title: 'Новая цель симметрии 2.5' } },
              { thought_id: owner.id, properties: { [symKey]: 'n' } },
            ],
          },
          USER,
        );
        const newId = result.items[0]!.id;
        const echo = result.items[1]!.properties?.[symKey];
        assert.ok(echo !== undefined, 'нет эха свойства владельца');
        assert.deepEqual(echo.targets, [a.id, b.id, newId].sort());
        assert.equal(echo.added?.length, 1);
        const added = echo.added![0]!;
        assert.equal(added.target_id, newId);
        assert.equal(added.created, true);
        assert.equal(added.restored, false);
        assert.equal(added.comment_id, null);
        assert.deepEqual(echo.removed, []);
        const createdLink = getLink(ndb, added.link_id);
        assert.notEqual(createdLink, null);
        assert.equal(createdLink?.type_id, symTypeId);
        assert.deepEqual(
          getLinkPropertyValues(ndb, 'thought', owner.id, symTypeId, 'out')
            .map((v) => v.target_id)
            .sort(),
          [a.id, newId].sort(),
        );
        assert.deepEqual(
          getLinkPropertyValues(ndb, 'thought', owner.id, symTypeId, 'in').map((v) => v.target_id),
          [b.id],
        );

        // Контроль: тот же владелец без ref идёт обычной фазой 2 — прежнее
        // поведение ADD сохраняется.
        const c = createThought(ndb, { title: 'Симметрия 2.5 C' }, USER);
        const control = writeThoughts(
          ndb,
          {
            network_id: 'in-memory',
            thoughts: [{ thought_id: owner.id, properties: { [symKey]: c.id } }],
          },
          USER,
        );
        const controlAdded = control.items[0]!.properties?.[symKey]?.added?.[0];
        assert.equal(controlAdded?.target_id, c.id);
        assert.equal(controlAdded?.created, true);
        assert.equal(controlAdded?.restored, false);

        // Коллизия DISPLAY-имён РАЗНЫХ свойств — по-прежнему VALIDATION_ERROR
        // с field=side: `allowAmbiguousLink` снимает только неоднозначность
        // направления одного симметричного свойства.
        const typeId = createThoughtType(ndb, { name: 'Тип-коллизия 2.5' }, USER).id;
        const rp1 = createNetworkProperty(
          ndb,
          {
            name: 'rel-prop-1-25',
            value_type: 'link',
            name_forward: 'rel-one-fwd-25',
            name_reverse: 'rel-one-rev-25',
          },
          USER,
        );
        const rp2 = createNetworkProperty(
          ndb,
          {
            name: 'rel-prop-2-25',
            value_type: 'link',
            name_forward: 'rel-two-fwd-25',
            name_reverse: 'rel-two-rev-25',
          },
          USER,
        );
        const lt1Id = rp1.config?.link_type_id as string;
        const lt2Id = rp2.config?.link_type_id as string;
        createTypeProperty(
          ndb,
          'thought_type',
          typeId,
          { key: 'rel-one-fwd-25', value_type: 'link', side: 'source' },
          USER,
        );
        createTypeProperty(
          ndb,
          'thought_type',
          typeId,
          { key: 'rel-two-fwd-25', value_type: 'link', side: 'target' },
          USER,
        );
        updateLinkType(ndb, lt1Id, { name_forward: 'rel-25' }, undefined, USER);
        updateLinkType(ndb, lt2Id, { name_reverse: 'rel-25' }, undefined, USER);
        const collisionOwner = createThought(
          ndb,
          { title: 'Владелец коллизии 2.5', type_id: typeId },
          USER,
        );

        assert.throws(
          () =>
            writeThoughts(
              ndb,
              {
                network_id: 'in-memory',
                thoughts: [
                  {
                    ref: 'n',
                    thought: { title: 'Новая цель коллизии 2.5', type_id: typeId },
                  },
                  { thought_id: collisionOwner.id, properties: { 'rel-25': 'n' } },
                ],
              },
              USER,
            ),
          (err: unknown) =>
            err instanceof EtnError &&
            err.code === 'VALIDATION_ERROR' &&
            (err.details as { field?: string }).field === 'side',
        );
        // Транзакция батча откатилась: ни рёбер, ни новой мысли.
        assert.equal(getLinkPropertyValues(ndb, 'thought', collisionOwner.id, lt1Id, 'out').length, 0);
        assert.equal(getLinkPropertyValues(ndb, 'thought', collisionOwner.id, lt2Id, 'out').length, 0);
        assert.equal(getLinkPropertyValues(ndb, 'thought', collisionOwner.id, lt1Id, 'in').length, 0);
        assert.equal(getLinkPropertyValues(ndb, 'thought', collisionOwner.id, lt2Id, 'in').length, 0);
        const ghost = ndb
          .prepare('SELECT id FROM thoughts_v WHERE title = ?')
          .get('Новая цель коллизии 2.5');
        assert.equal(ghost, undefined);
      } finally {
        ndb.close();
      }
    });
  },
);
