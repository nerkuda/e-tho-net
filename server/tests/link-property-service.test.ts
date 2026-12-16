/**
 * Unit tests for the link-property value type (0.8.1, задача c0b729cb):
 * определение свойства-связи в реестре, уникальность пары (тип связи +
 * направление), имя из типа связи по направлению, проекция рёбер в свойства
 * при чтении (счётчики в карточке, рёбра в запросе значений), зеркало по
 * `allowed_target_type_ids`, обязательность в warnings, и исключение
 * `thought_ref` из допустимых видов значения.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';

import {
  BASE_LAYER_ID,
  EtnError,
  type ResolvedLinkProperty,
  type ResolvedPropertyValue,
} from '@etn/shared';
import DatabaseConstructor from 'better-sqlite3';

import { createInMemoryNetworkDb, type NetworkDb } from '../src/db/network-db.js';
import {
  computeThoughtCardWarnings,
  createNetworkProperty,
  createTypeProperty,
  deleteTypeProperty,
  findNetworkPropertiesByName,
  findThoughtUsageValues,
  getNetworkProperty,
  getNetworkPropertyByName,
  getPropertyValuesResolved,
  getPropertyValuesWithLinks,
  linkPropertyPairNames,
  linkWriteEchoOf,
  listEffectiveTypeProperties,
  listThoughtLinkProperties,
  resolveConditionPropertyRef,
  resolveUsageProperty,
  setPropertyValue,
  writePropertySet,
  type ThoughtUsageValuesParams,
} from '../src/domain/property-service.js';
import { createLinkType } from '../src/domain/link-type-service.js';
import { createLink, updateLink } from '../src/domain/link-service.js';
import { createThoughtType } from '../src/domain/thought-type-service.js';
import { createThought, deleteThought, updateThought } from '../src/domain/thought-service.js';
import { getPermanentComment } from '../src/domain/comment-service.js';
import { seedLegacyLinkChronology } from './legacy-link-chronology.js';

const USER = 'user-1';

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
  'link-property (0.8.1)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('declares a link property and derives its name from the link type (direction out)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const lt = createLinkType(
          ndb,
          { name_forward: 'применяется к', name_reverse: 'регулируется из' },
          USER,
        );
        const tt = createThoughtType(ndb, { name: 'Требование' }, USER);
        createTypeProperty(
          ndb,
          'thought_type',
          tt.id,
          { key: 'применяется к', value_type: 'link', config: { link_type_id: lt.id, direction: 'out' } },
          USER,
        );
        const effective = listEffectiveTypeProperties(ndb, 'thought_type', tt.id);
        const linkProp = effective.find((p) => p.value_type === 'link' && p.key === 'применяется к');
        assert.ok(linkProp !== undefined);
        // Имя берётся из типа связи (name_forward), а не из переданного key.
        assert.equal(linkProp!.key, 'применяется к');
        assert.equal(linkProp!.config?.link_type_id, lt.id);
      } finally {
        ndb.close();
      }
    });

    it('derives the reverse name for direction in', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const lt = createLinkType(
          ndb,
          { name_forward: 'применяется к', name_reverse: 'регулируется из' },
          USER,
        );
        const tt = createThoughtType(ndb, { name: 'Сущность' }, USER);
        createTypeProperty(
          ndb,
          'thought_type',
          tt.id,
          { key: 'x', value_type: 'link', config: { link_type_id: lt.id, direction: 'in' } },
          USER,
        );
        const effective = listEffectiveTypeProperties(ndb, 'thought_type', tt.id);
        const linkProp = effective.find((p) => p.value_type === 'link' && p.key === 'регулируется из');
        assert.ok(linkProp !== undefined);
        assert.equal(linkProp!.key, 'регулируется из');
      } finally {
        ndb.close();
      }
    });

    it('rejects a second link property with the same (link_type, direction) on one type', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const lt = createLinkType(ndb, { name_forward: 'см. также', name_reverse: 'см. также' }, USER);
        const tt = createThoughtType(ndb, { name: 'Проект' }, USER);
        createTypeProperty(
          ndb,
          'thought_type',
          tt.id,
          { key: 'см. также', value_type: 'link', config: { link_type_id: lt.id, direction: 'out' } },
          USER,
        );
        assert.throws(
          () =>
            createTypeProperty(
              ndb,
              'thought_type',
              tt.id,
              { key: 'см. также 2', value_type: 'link', config: { link_type_id: lt.id, direction: 'out' } },
              USER,
            ),
          (e: unknown) => e instanceof EtnError && e.code === 'DUPLICATE',
        );
      } finally {
        ndb.close();
      }
    });

    it('rejects creating a new thought_ref property (ADR thought_ref упраздняется)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const tt = createThoughtType(ndb, { name: 'Книга' }, USER);
        assert.throws(
          () => createTypeProperty(ndb, 'thought_type', tt.id, { key: 'автор', value_type: 'thought_ref' }, USER),
          (e: unknown) => e instanceof EtnError && e.code === 'VALIDATION_ERROR',
        );
      } finally {
        ndb.close();
      }
    });

    it('projects typed edges into the card as counters and returns edges via the values query', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const lt = createLinkType(
          ndb,
          { name_forward: 'зависит от', name_reverse: 'используется в' },
          USER,
        );
        const task = createThoughtType(ndb, { name: 'Задача' }, USER);
        const comp = createThoughtType(ndb, { name: 'Компонент' }, USER);
        createTypeProperty(
          ndb,
          'thought_type',
          task.id,
          { key: 'зависит от', value_type: 'link', config: { link_type_id: lt.id, direction: 'out' } },
          USER,
        );
        const a = createThought(ndb, { title: 'Задача A', type_id: task.id }, USER);
        const b = createThought(ndb, { title: 'Компонент B', type_id: comp.id }, USER);
        const c = createThought(ndb, { title: 'Компонент C', type_id: comp.id }, USER);
        createLink(ndb, { source_id: a.id, target_id: b.id, type_id: lt.id }, USER);
        createLink(ndb, { source_id: a.id, target_id: c.id, type_id: lt.id }, USER);

        // Карточка: счётчик, а не список целей.
        const card = getPropertyValuesResolved(ndb, 'thought', a.id).filter(
          (v): v is ResolvedPropertyValue => v.value_type !== 'link',
        );
        assert.equal(card.length, 0, 'no scalar values on the task');
        const links = getPropertyValuesResolved(ndb, 'thought', a.id).filter(
          (v) => v.value_type === 'link' && !(v as ResolvedLinkProperty).structural,
        );
        assert.equal(links.length, 1);
        const linkProp = links[0] as Extract<(typeof links)[number], { value_type: 'link' }>;
        assert.equal(linkProp.count, 2);
        assert.equal(linkProp.property_name, 'зависит от');
        assert.equal(linkProp.direction, 'out');
        assert.equal(linkProp.outside_type, false);

        // Запрос значений: id ребра + цель.
        const values = getPropertyValuesWithLinks(ndb, 'thought', a.id);
        const linkValues = values.find((v) => v.value_type === 'link' && 'values' in v && v.property_name === 'зависит от');
        assert.ok(linkValues !== undefined && 'values' in linkValues);
        const items = (linkValues as { values: Array<{ link_id: string; target_id: string; target_title: string | null }> }).values;
        assert.equal(items.length, 2);
        const targets = items.map((i) => i.target_title).sort();
        assert.deepEqual(targets, ['Компонент B', 'Компонент C']);
        assert.ok(items.every((i) => typeof i.link_id === 'string' && i.link_id.length > 0));

        // Обратная сторона: компонент видит «используется в» внетиповым.
        const bLinks = getPropertyValuesResolved(ndb, 'thought', b.id).filter(
          (v): v is ResolvedLinkProperty => v.value_type === 'link' && !(v as ResolvedLinkProperty).structural,
        );
        assert.equal(bLinks.length, 1);
        assert.equal(bLinks[0]!.property_name, 'используется в');
        assert.equal(bLinks[0]!.direction, 'in');
        assert.equal(bLinks[0]!.outside_type, true);
      } finally {
        ndb.close();
      }
    });

    it('mirror: allowed_target_type_ids spawns the reverse property on allowed target types', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const lt = createLinkType(
          ndb,
          { name_forward: 'применяется к', name_reverse: 'регулируется из' },
          USER,
        );
        const req = createThoughtType(ndb, { name: 'Требование' }, USER);
        const comp = createThoughtType(ndb, { name: 'Компонент' }, USER);
        createTypeProperty(
          ndb,
          'thought_type',
          req.id,
          {
            key: 'применяется к',
            value_type: 'link',
            config: { link_type_id: lt.id, direction: 'out', allowed_target_type_ids: [comp.id] },
          },
          USER,
        );
        const r = createThought(ndb, { title: 'Требование 1', type_id: req.id }, USER);
        const c = createThought(ndb, { title: 'Компонент 1', type_id: comp.id }, USER);
        createLink(ndb, { source_id: r.id, target_id: c.id, type_id: lt.id }, USER);

        // Цель (компонент) получает зеркальное обратное свойство, не внетиповое.
        // 0.8.1: зеркало материализуется в type_properties при создании source-привязки
        // (задача e1fbf304; требование 115e44fa), поэтому в карточке — одна запись
        // (материализованная привязка target), без внетипового дубликата.
        const cLinks = getPropertyValuesResolved(ndb, 'thought', c.id).filter(
          (v): v is ResolvedLinkProperty => v.value_type === 'link' && !(v as ResolvedLinkProperty).structural,
        );
        // Возвращается 1 запись (материализованная target-привязка); legacy-зеркала
        // из appendMirroredLinkProperties больше не добавляются — пара уже покрыта.
        assert.equal(cLinks.length, 1);
        const linkProp = cLinks[0]!;
        assert.equal(linkProp.property_name, 'регулируется из');
        assert.equal(linkProp.direction, 'in');
        assert.equal(linkProp.outside_type, false);
      } finally {
        ndb.close();
      }
    });

    it('detaching a materialized target binding is not resurrected by the legacy mirror (ошибка 3ac05cff)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const lt = createLinkType(
          ndb,
          { name_forward: 'зависит от', name_reverse: 'от него зависят' },
          USER,
        );
        const src = createThoughtType(ndb, { name: 'Источник' }, USER);
        const dst = createThoughtType(ndb, { name: 'Назначение' }, USER);
        const sourceBinding = createTypeProperty(
          ndb,
          'thought_type',
          src.id,
          {
            key: 'зависит от',
            value_type: 'link',
            config: { link_type_id: lt.id, direction: 'out', allowed_target_type_ids: [dst.id] },
          },
          USER,
        );
        // Ограничение целей материализует настоящую target-привязку у типа-назначения.
        const ownLinks = (): ReturnType<typeof listEffectiveTypeProperties> =>
          listEffectiveTypeProperties(ndb, 'thought_type', dst.id).filter(
            (p) => p.property_id === sourceBinding.property_id,
          );
        const before = ownLinks();
        assert.equal(before.length, 1, 'одна материализованная target-привязка');
        assert.equal(before[0]!.mirrored === true, false, 'материализованная привязка — не зеркало');
        const targetBindingId = before[0]!.id;

        deleteTypeProperty(ndb, targetBindingId, USER);

        // Снятая привязка назначения не должна возвращаться legacy-зеркалом
        // (appendMirroredLinkProperties) — иначе «✕» в редакторе типа no-op.
        assert.equal(ownLinks().length, 0, 'снятая привязка назначения не возвращается');
        // Legacy-список целей синхронизирован: тип-назначение из него убран.
        const prop = getNetworkProperty(ndb, sourceBinding.property_id);
        assert.deepEqual(prop?.config?.allowed_target_type_ids ?? [], []);
      } finally {
        ndb.close();
      }
    });

    it('внетиповая проекция свойства-связи несёт реестровый property_id (45248206)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const prop = createNetworkProperty(
          ndb,
          {
            name: 'depends-on-outside',
            value_type: 'link',
            name_forward: 'Depends on',
            name_reverse: 'Depended by',
          },
          USER,
        );
        const owner = createThought(ndb, { title: 'Владелец без типа' }, USER);
        const target = createThought(ndb, { title: 'Цель без типа' }, USER);
        setPropertyValue(ndb, 'thought', owner.id, 'Depends on', target.id, USER);

        // GET-проекция (getPropertyValuesWithLinks — то же, что отдаёт
        // GET /thoughts/{id}/properties): у владельца свойство вне типа.
        const ownerProjection = getPropertyValuesWithLinks(ndb, 'thought', owner.id).find(
          (value) => value.value_type === 'link' && value.property_name === 'Depends on',
        );
        assert.ok(ownerProjection !== undefined && ownerProjection.value_type === 'link');
        assert.equal(ownerProjection.property_id, prop.id, 'реестровый id у внетиповой проекции');
        assert.equal(ownerProjection.outside_type, true);

        // Обратная сторона у цели: id тоже резолвится (fallback по типу связи).
        const targetProjection = getPropertyValuesWithLinks(ndb, 'thought', target.id).find(
          (value) => value.value_type === 'link' && value.property_name === 'Depended by',
        );
        assert.ok(targetProjection !== undefined && targetProjection.value_type === 'link');
        assert.equal(targetProjection.property_id, prop.id);

        // Resolved-проекция карточки — тот же id.
        const resolved = getPropertyValuesResolved(ndb, 'thought', owner.id).find(
          (value): value is ResolvedLinkProperty =>
            value.value_type === 'link' && value.property_name === 'Depends on',
        );
        assert.ok(resolved !== undefined);
        assert.equal(resolved.property_id, prop.id);
      } finally {
        ndb.close();
      }
    });

    it('an edge whose link type has no registry property still projects as outside-type (e5cfacb9)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        // Легаси-ребро: тип связи есть, свойства-связи в реестре нет —
        // проекция «ребро → свойство» полная, связь обязана быть видна
        // внетиповым свойством-связью (имя — из типа связи).
        const lt = createLinkType(
          ndb,
          { name_forward: 'Сотрудники', name_reverse: 'Место работы' },
          USER,
        );
        const org = createThoughtType(ndb, { name: 'Организация' }, USER);
        const person = createThoughtType(ndb, { name: 'Персона' }, USER);
        const firm = createThought(ndb, { title: 'Фирма 1С', type_id: org.id }, USER);
        const p1 = createThought(ndb, { title: 'Иванов', type_id: person.id }, USER);
        createLink(ndb, { source_id: firm.id, target_id: p1.id, type_id: lt.id }, USER);

        // У источника: внетиповое свойство-связь с прямым именем типа связи.
        const firmLinks = getPropertyValuesResolved(ndb, 'thought', firm.id).filter(
          (v): v is ResolvedLinkProperty =>
            v.value_type === 'link' && !(v as ResolvedLinkProperty).structural,
        );
        const firmOut = firmLinks.find((l) => l.outside_type === true && l.link_type_id === lt.id);
        assert.ok(firmOut !== undefined, 'edge without a registry property is visible');
        assert.equal(firmOut.direction, 'out');
        assert.equal(firmOut.property_name, 'Сотрудники');
        assert.equal(firmOut.property_id, '');
        assert.equal(firmOut.count, 1);

        // У цели: то же ребро — обратным именем и направлением.
        const p1Links = getPropertyValuesResolved(ndb, 'thought', p1.id).filter(
          (v): v is ResolvedLinkProperty =>
            v.value_type === 'link' && !(v as ResolvedLinkProperty).structural,
        );
        const p1Out = p1Links.find((l) => l.outside_type === true && l.link_type_id === lt.id);
        assert.ok(p1Out !== undefined);
        assert.equal(p1Out.direction, 'in');
        assert.equal(p1Out.property_name, 'Место работы');

        // Запрос значений отдаёт рёбра и у внетипового свойства.
        const values = getPropertyValuesWithLinks(ndb, 'thought', firm.id).find(
          (v) => v.value_type === 'link' && 'values' in v && v.property_name === 'Сотрудники',
        );
        assert.ok(values !== undefined && 'values' in values);
        assert.equal((values as { values: unknown[] }).values.length, 1);
      } finally {
        ndb.close();
      }
    });

    it('a link property with display ≠ registry name is writable under both keys (migration 040 legacy)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        // Пост-миграционное состояние 040: свойство-связь сохранило прежнее
        // имя реестра («место работы»), а его тип связи называется
        // «upd: место работы» — чтение отдаёт ключ- display, и запись из
        // редактора по нему падала NOT_FOUND.
        const lt = createLinkType(
          ndb,
          { name_forward: 'upd: место работы', name_reverse: 'upd: место работы' },
          USER,
        );
        const person = createThoughtType(ndb, { name: 'Персона' }, USER);
        const def = createTypeProperty(
          ndb,
          'thought_type',
          person.id,
          {
            key: 'upd: место работы',
            value_type: 'link',
            config: { link_type_id: lt.id, direction: 'out' },
          },
          USER,
        );
        // Имитация миграции 040: реестровое имя осталось прежним, display
        // (имя прямое типа связи) расходится с ним.
        ndb
          .prepare(
            `UPDATE properties SET name = ?, name_key = type_name_key(?) WHERE id = ? AND layer_id = ?`,
          )
          .run('место работы', 'место работы', def.property_id, ndb.layerId);

        const a = createThought(ndb, { title: 'Иванов', type_id: person.id }, USER);
        const org = createThoughtType(ndb, { name: 'Организация' }, USER);
        const firm = createThought(ndb, { title: 'Фирма', type_id: org.id }, USER);

        // Чтение отдаёт ключ-display.
        const eff = listEffectiveTypeProperties(ndb, 'thought_type', person.id);
        assert.ok(eff.some((d) => d.key === 'upd: место работы' && d.value_type === 'link'));

        // Запись по display-ключу (путь редактора мысли) создаёт ребро.
        setPropertyValue(ndb, 'thought', a.id, 'upd: место работы', [firm.id], USER);
        let values = getPropertyValuesWithLinks(ndb, 'thought', a.id).find(
          (v) => v.value_type === 'link' && 'values' in v && v.property_name === 'upd: место работы',
        );
        assert.ok(values !== undefined && 'values' in values);
        assert.equal((values as { values: unknown[] }).values.length, 1);

        // Запись по прежнему имени реестра (канонический путь) работает тоже.
        setPropertyValue(ndb, 'thought', a.id, 'место работы', [firm.id], USER);
        values = getPropertyValuesWithLinks(ndb, 'thought', a.id).find(
          (v) => v.value_type === 'link' && 'values' in v && v.property_name === 'upd: место работы',
        );
        assert.ok(values !== undefined && 'values' in values);
        assert.equal((values as { values: unknown[] }).values.length, 1, 'no duplicate edge');
      } finally {
        ndb.close();
      }
    });

    it('a required link property is checked in card warnings (empty → warning, filled → none)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const lt = createLinkType(
          ndb,
          { name_forward: 'применяется к', name_reverse: 'регулируется из' },
          USER,
        );
        const req = createThoughtType(ndb, { name: 'ТребованиеR' }, USER);
        createTypeProperty(
          ndb,
          'thought_type',
          req.id,
          {
            key: 'применяется к',
            value_type: 'link',
            required: true,
            config: { link_type_id: lt.id, direction: 'out' },
          },
          USER,
        );
        const r = createThought(ndb, { title: 'Без связей', type_id: req.id }, USER);
        const warnings = computeThoughtCardWarnings(ndb, r.id);
        assert.equal(warnings.length, 1);
        assert.equal(warnings[0]!.code, 'REQUIRED_PROPERTY_MISSING');

        // Живое ребро снимает предупреждение.
        const target = createThought(ndb, { title: 'Цель', type_id: req.id }, USER);
        createLink(ndb, { source_id: r.id, target_id: target.id, type_id: lt.id }, USER);
        assert.deepEqual(computeThoughtCardWarnings(ndb, r.id), []);
      } finally {
        ndb.close();
      }
    });

    // -------------------------------------------------------------------------
    // Зеркала в каталоге типа (требование dde92461): listEffectiveTypeProperties
    // синтезирует обратное свойство у накрываемых типов, а не только при чтении
    // карточки мысли. Без этого редактор типа, etn.types.list и конструктор
    // отборов зеркало не видели вовсе.
    // -------------------------------------------------------------------------

    it('mirror in type catalogue: allowed type gets the reverse property (materialized as own)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const lt = createLinkType(
          ndb,
          { name_forward: 'версия -> работы', name_reverse: 'работы версии' },
          USER,
        );
        const ver = createThoughtType(ndb, { name: 'Версия' }, USER);
        const task = createThoughtType(ndb, { name: 'ЗадачаM' }, USER);
        createTypeProperty(
          ndb,
          'thought_type',
          task.id,
          {
            key: 'версия',
            value_type: 'link',
            config: { link_type_id: lt.id, direction: 'out', allowed_target_type_ids: [ver.id] },
          },
          USER,
        );

        // У исходного типа — прямое свойство (side=source).
        const taskEffective = listEffectiveTypeProperties(ndb, 'thought_type', task.id);
        const taskLink = taskEffective.find(
          (p) => p.value_type === 'link' && p.config?.link_type_id === lt.id,
        );
        assert.ok(taskLink !== undefined);
        assert.equal(taskLink!.key, 'версия -> работы');
        assert.equal(taskLink!.side, 'source');

        // У накрываемого типа — материализованная зеркальная привязка
        // (0.8.1, задача e1fbf304; требование 115e44fa). Свойство стало own,
        // не синтетическое зеркало — пара (link_type, side) адресует ровно одно
        // свойство (требование b9562306).
        const verEffective = listEffectiveTypeProperties(ndb, 'thought_type', ver.id);
        const verLink = verEffective.find(
          (p) => p.value_type === 'link' && p.config?.link_type_id === lt.id,
        );
        assert.ok(verLink !== undefined);
        assert.equal(verLink!.key, 'работы версии');
        assert.equal(verLink!.value_type, 'link');
        assert.equal(verLink!.config?.link_type_id, lt.id);
        // Направление задаётся привязкой (side='target' → direction='in');
        // config.direction остаётся исходным значением свойства-реестра.
        assert.equal(verLink!.side, 'target');
        assert.equal(verLink!.inherited, false);
        assert.equal(verLink!.defined_on, ver.id);
        assert.equal(verLink!.required, false);
        // Только эта типизированная link-привязка у ver (структурные
        // «Родители»/«Потомки» наследуются от корневого типа и здесь
        // не учитываются — у них `link_type_id` пустой).
        assert.equal(
          verEffective.filter(
            (p) => p.value_type === 'link' && p.config?.link_type_id !== undefined,
          ).length,
          1,
        );
      } finally {
        ndb.close();
      }
    });

    it('mirror in type catalogue: inherited by descendants of an allowed type', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const lt = createLinkType(
          ndb,
          { name_forward: 'применяется к', name_reverse: 'регулируется из' },
          USER,
        );
        const req = createThoughtType(ndb, { name: 'ТребованиеD' }, USER);
        const comp = createThoughtType(ndb, { name: 'КомпонентD' }, USER);
        const subComp = createThoughtType(
          ndb,
          { name: 'ПодкомпонентD', parent_id: comp.id },
          USER,
        );
        createTypeProperty(
          ndb,
          'thought_type',
          req.id,
          {
            key: 'применяется к',
            value_type: 'link',
            config: { link_type_id: lt.id, direction: 'out', allowed_target_type_ids: [comp.id] },
          },
          USER,
        );

        // 0.8.1: зеркальная привязка материализуется на comp (target, side='target')
        // при создании source-привязки на req. Подтип subComp наследует её по цепочке
        // типов (требование 115e44fa: «привязки назначения наследуются наравне
        // с привязками источника»), а не через динамически вычисляемое зеркало.
        const subEffective = listEffectiveTypeProperties(ndb, 'thought_type', subComp.id);
        const inherited = subEffective.filter(
          (p) =>
            p.value_type === 'link' &&
            p.config?.link_type_id === lt.id &&
            p.inherited === true,
        );
        assert.equal(inherited.length, 1);
        assert.equal(inherited[0]!.key, 'регулируется из');
        assert.equal(inherited[0]!.side, 'target');
        assert.equal(inherited[0]!.defined_on, comp.id);
      } finally {
        ndb.close();
      }
    });

    it('mirror in type catalogue: no duplicate when the pair is already explicit', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const lt = createLinkType(
          ndb,
          { name_forward: 'применяется к', name_reverse: 'регулируется из' },
          USER,
        );
        const req = createThoughtType(ndb, { name: 'ТребованиеU' }, USER);
        const comp = createThoughtType(ndb, { name: 'КомпонентU' }, USER);
        // В 0.8.1 у типа связи ровно ОДНО свойство-связь (ошибка 117a999a:
        // второе свойство на тот же тип — DUPLICATE); стороны пары задаются
        // привязками `side`, а не отдельными строками реестра.
        // Сначала явная target-привязка на comp.id: в 0.8.1 на одну сторону —
        // ровно одна привязка пары (link_type, side).
        const config = { link_type_id: lt.id, direction: 'out' as const };
        createTypeProperty(
          ndb,
          'thought_type',
          comp.id,
          { key: 'применяется к', value_type: 'link', config, side: 'target' },
          USER,
        );
        // Source-привязка с allowed_target_type_ids=[comp.id] — зеркало
        // уже материализовано, повторного создания не происходит (0.8.1,
        // задача e1fbf304; требование 115e44fa).
        createTypeProperty(
          ndb,
          'thought_type',
          req.id,
          {
            key: 'применяется к',
            value_type: 'link',
            config: { ...config, allowed_target_type_ids: [comp.id] },
            side: 'source',
          },
          USER,
        );

        const compEffective = listEffectiveTypeProperties(ndb, 'thought_type', comp.id);
        const samePair = compEffective.filter(
          (p) => p.value_type === 'link' && p.config?.link_type_id === lt.id && p.side === 'target',
        );
        // Пара адресует ровно одно свойство: ни дубликата, ни синтетического зеркала.
        assert.equal(samePair.length, 1);
        assert.equal(samePair[0]!.side, 'target');
      } finally {
        ndb.close();
      }
    });

    it('mirror in type catalogue: absent without allowed_target_type_ids and for link types', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const lt = createLinkType(
          ndb,
          { name_forward: 'см. также', name_reverse: 'см. также' },
          USER,
        );
        const a = createThoughtType(ndb, { name: 'ТипA' }, USER);
        const b = createThoughtType(ndb, { name: 'ТипB' }, USER);
        createTypeProperty(
          ndb,
          'thought_type',
          a.id,
          { key: 'см. также', value_type: 'link', config: { link_type_id: lt.id, direction: 'out' } },
          USER,
        );

        // Без ограничения — в каталоге типа B зеркала нет (обратная сторона
        // остаётся внетиповой при чтении мысли, требование dde92461).
        const bEffective = listEffectiveTypeProperties(ndb, 'thought_type', b.id);
        assert.equal(bEffective.filter((p) => p.mirrored === true).length, 0);

        // У типов связей зеркал тоже не появляется (владелец не thought_type).
        const ltEffective = listEffectiveTypeProperties(ndb, 'link_type', lt.id);
        assert.equal(ltEffective.filter((p) => p.mirrored === true).length, 0);
      } finally {
        ndb.close();
      }
    });

    it('allowed_opposite_type_ids: допустимые типы из привязок противоположной стороны (a6513df0)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const lt = createLinkType(
          ndb,
          { name_forward: 'версия', name_reverse: 'включает работы' },
          USER,
        );
        const srcA = createThoughtType(ndb, { name: 'Работа' }, USER);
        const srcB = createThoughtType(ndb, { name: 'Задача' }, USER);
        const tgt = createThoughtType(ndb, { name: 'Версия' }, USER);
        const config = { link_type_id: lt.id, direction: 'out' as const };
        createTypeProperty(
          ndb,
          'thought_type',
          srcA.id,
          { key: 'версия', value_type: 'link', config, side: 'source' },
          USER,
        );
        createTypeProperty(
          ndb,
          'thought_type',
          srcB.id,
          { key: 'версия', value_type: 'link', config, side: 'source' },
          USER,
        );
        createTypeProperty(
          ndb,
          'thought_type',
          tgt.id,
          { key: 'версия', value_type: 'link', config, side: 'target' },
          USER,
        );

        // Сторона источника: допустимые ЦЕЛИ — типы привязок со стороны назначения.
        const ofSource = listEffectiveTypeProperties(ndb, 'thought_type', srcA.id).find(
          (p) => p.value_type === 'link' && p.key === 'версия',
        );
        assert.deepEqual(ofSource?.allowed_opposite_type_ids, [tgt.id]);

        // Сторона назначения: допустимые ИСТОЧНИКИ — типы со стороны источника.
        const ofTarget = listEffectiveTypeProperties(ndb, 'thought_type', tgt.id).find(
          (p) => p.value_type === 'link' && p.key === 'включает работы',
        );
        assert.deepEqual(
          [...(ofTarget?.allowed_opposite_type_ids ?? [])].sort(),
          [srcA.id, srcB.id].sort(),
        );
      } finally {
        ndb.close();
      }
    });

    it('allowed_opposite_type_ids пуст без привязок противоположной стороны (a6513df0)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const lt = createLinkType(
          ndb,
          { name_forward: 'версия', name_reverse: 'включает работы' },
          USER,
        );
        const src = createThoughtType(ndb, { name: 'Работа' }, USER);
        createTypeProperty(
          ndb,
          'thought_type',
          src.id,
          {
            key: 'версия',
            value_type: 'link',
            config: { link_type_id: lt.id, direction: 'out' },
            side: 'source',
          },
          USER,
        );
        const effective = listEffectiveTypeProperties(ndb, 'thought_type', src.id).find(
          (p) => p.value_type === 'link' && p.key === 'версия',
        );
        assert.deepEqual(effective?.allowed_opposite_type_ids, []);
      } finally {
        ndb.close();
      }
    });

    it('ADD через writePropertySet: проекция несёт обе цели, прежняя не снята (cd67777c)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const lt = createLinkType(
          ndb,
          { name_forward: 'add зависит', name_reverse: 'add используется' },
          USER,
        );
        const tt = createThoughtType(ndb, { name: 'ADD-носитель' }, USER);
        const key = 'add зависит';
        createTypeProperty(
          ndb,
          'thought_type',
          tt.id,
          { key, value_type: 'link', config: { link_type_id: lt.id, direction: 'out' } },
          USER,
        );
        const owner = createThought(ndb, { title: 'ADD-владелец', type_id: tt.id }, USER);
        const a = createThought(ndb, { title: 'ADD-цель A', type_id: tt.id }, USER);
        const b = createThought(ndb, { title: 'ADD-цель B', type_id: tt.id }, USER);

        writePropertySet(ndb, owner.id, { properties: { [key]: a.id } }, USER);
        const second = writePropertySet(ndb, owner.id, { properties: { [key]: b.id } }, USER);
        // Canon echo: ADD по умолчанию отдаёт итоговый набор.
        const echo = linkWriteEchoOf(second.values[key]!);
        assert.ok(echo !== null);
        assert.deepEqual(echo.targets, [a.id, b.id].sort());

        // Чтение карточки: проекция свойства-связи видит обе цели с рёбрами.
        const projected = getPropertyValuesWithLinks(ndb, 'thought', owner.id).find(
          (value) => 'link_type_id' in value && value.link_type_id === lt.id,
        );
        assert.ok(projected !== undefined && 'values' in projected);
        assert.deepEqual(
          projected.values.map((value) => value.target_id).sort(),
          [a.id, b.id].sort(),
        );
        assert.ok(projected.values.every((value) => value.link_id !== null));
      } finally {
        ndb.close();
      }
    });

    it('linkPropertyPairNames: обе стороны пары и симметричность из типа связи (1b8c9b7e)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const link = createNetworkProperty(
          ndb,
          {
            name: 'от',
            value_type: 'link',
            name_forward: 'от',
            name_reverse: 'к',
            description: 'A — от B.',
          },
          USER,
        );
        assert.deepEqual(linkPropertyPairNames(ndb, link.config), {
          name_forward: 'от',
          name_reverse: 'к',
          symmetric: false,
        });

        const symmetric = createNetworkProperty(
          ndb,
          { name: 'рядом', value_type: 'link', name_forward: 'рядом', name_reverse: 'Рядом' },
          USER,
        );
        assert.deepEqual(
          linkPropertyPairNames(ndb, symmetric.config),
          { name_forward: 'рядом', name_reverse: 'Рядом', symmetric: false },
          'симметричность — строгое равенство имён: регистр значим (требование 8e9a7114)',
        );

        const strictSymmetric = createNetworkProperty(
          ndb,
          {
            name: 'симметрично',
            value_type: 'link',
            name_forward: 'симметрично',
            name_reverse: 'симметрично',
          },
          USER,
        );
        assert.deepEqual(
          linkPropertyPairNames(ndb, strictSymmetric.config),
          { name_forward: 'симметрично', name_reverse: 'симметрично', symmetric: true },
          'одинаковые имена сторон — симметричное свойство',
        );

        const scalar = createNetworkProperty(ndb, { name: 'Число', value_type: 'number' }, USER);
        assert.equal(linkPropertyPairNames(ndb, scalar.config), null, 'скаляр пары не имеет');

        const structural = getNetworkPropertyByName(ndb, 'Родители');
        assert.ok(structural !== null, 'структурное свойство засеяно миграцией');
        assert.equal(
          linkPropertyPairNames(ndb, structural.config),
          null,
          'структурное свойство пары не имеет',
        );
      } finally {
        ndb.close();
      }
    });

    it('resolveConditionPropertyRef: прямое/обратное/симметричное имя и сторона (39e75e8f)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const planned = createNetworkProperty(
          ndb,
          {
            name: 'запланировано в версию',
            value_type: 'link',
            name_forward: 'запланировано в версию',
            name_reverse: 'включает работы',
          },
          USER,
        );
        // Прямое имя — сторона источника; эхо несёт второе имя пары.
        assert.deepEqual(resolveConditionPropertyRef(ndb, 'запланировано в версию'), {
          propertyId: planned.id,
          direction: 'out',
          name: 'запланировано в версию',
          side: 'source',
          otherName: 'включает работы',
          bothSides: false,
        });
        // Обратное имя — сторона назначения; имя не подменяется каноническим.
        assert.deepEqual(resolveConditionPropertyRef(ndb, 'ВКЛЮЧАЕТ РАБОТЫ'), {
          propertyId: planned.id,
          direction: 'in',
          name: 'включает работы',
          side: 'target',
          otherName: 'запланировано в версию',
          bothSides: false,
        });

        // Симметричное имя без direction — обе стороны, не ошибка неоднозначности.
        const symmetric = createNetworkProperty(
          ndb,
          {
            name: 'см. также',
            value_type: 'link',
            name_forward: 'см. также',
            name_reverse: 'см. также',
          },
          USER,
        );
        assert.deepEqual(resolveConditionPropertyRef(ndb, 'см. также'), {
          propertyId: symmetric.id,
          direction: null,
          name: 'см. также',
          side: null,
          otherName: null,
          bothSides: true,
        });
        // С direction — названная сторона чтения (имя остаётся симметричным).
        const outSide = resolveConditionPropertyRef(ndb, 'см. также', undefined, 'out');
        assert.equal(outSide?.direction, 'out');
        assert.equal(outSide?.side, 'source');
        assert.equal(outSide?.otherName, null);
        assert.equal(outSide?.bothSides, false);
        const inSide = resolveConditionPropertyRef(ndb, 'см. также', undefined, 'in');
        assert.equal(inSide?.direction, 'in');
        assert.equal(inSide?.side, 'target');
        assert.equal(inSide?.otherName, null);
        // `'both'` — внутренний маркер фасада («обе стороны»): для резолва он
        // равен «сторона не задана» и не выдумывает техническую сторону.
        const both = resolveConditionPropertyRef(ndb, 'см. также', undefined, 'both');
        assert.equal(both?.bothSides, true);
        assert.equal(both?.direction, null);
        assert.equal(both?.side, null);

        // Скаляр: стороны и второго имени нет.
        const scalar = createNetworkProperty(ndb, { name: 'статус', value_type: 'text' }, USER);
        assert.deepEqual(resolveConditionPropertyRef(ndb, 'статус'), {
          propertyId: scalar.id,
          direction: null,
          name: 'статус',
          side: null,
          otherName: null,
          bothSides: false,
        });

        // property_id адресует каноническую сторону (обе стороны — только имя
        // симметричного свойства без direction).
        const byId = resolveConditionPropertyRef(ndb, symmetric.id);
        assert.equal(byId?.propertyId, symmetric.id);
        assert.equal(byId?.direction, null);
        assert.equal(byId?.bothSides, false);

        assert.equal(resolveConditionPropertyRef(ndb, 'нет такого свойства'), null);
      } finally {
        ndb.close();
      }
    });

    it('resolveConditionPropertyRef: совпадение имён РАЗНЫХ свойств — direction или candidates (39e75e8f, K4)', () => {
      const ndb = createInMemoryNetworkDb();
      // Коллизия display-имён РАЗНЫХ свойств запрещена валидацией записи
      // (требование e85464fc), поэтому реестр сеется напрямую — это сценарий
      // старой сети/слияния слоёв.
      const insertLinkType = (forward: string, reverse: string): string => {
        const id = randomUUID();
        ndb
          .prepare(
            `INSERT INTO link_types (id, name_forward, name_forward_key, name_reverse, name_reverse_key,
                                     version, created_at, updated_at, created_by)
             VALUES (?, ?, lower(?), ?, lower(?), 1, '2024', '2024', 'u')`,
          )
          .run(id, forward, forward, reverse, reverse);
        return id;
      };
      const insertLinkProperty = (name: string, linkTypeId: string): string => {
        const id = randomUUID();
        ndb
          .prepare(
            `INSERT INTO properties (id, layer_id, name, name_key, value_type, config, description, created_at, updated_at)
             VALUES (?, ?, ?, lower(?), 'link', ?, NULL, '2024', '2024')`,
          )
          .run(id, ndb.layerId, name, name, JSON.stringify({ link_type_id: linkTypeId }));
        return id;
      };
      try {
        // «общее имя» — обратное имя первого свойства и прямое имя второго.
        const first = insertLinkProperty('прямое', insertLinkType('прямое', 'общее имя'));
        const second = insertLinkProperty('общее имя', insertLinkType('общее имя', 'другое'));

        assert.throws(
          () => resolveConditionPropertyRef(ndb, 'общее имя'),
          (error: unknown) =>
            error instanceof EtnError &&
            error.code === 'VALIDATION_ERROR' &&
            Array.isArray((error.details as { candidates?: unknown[] }).candidates) &&
            (error.details as { candidates: unknown[] }).candidates.length === 2,
          'без direction имя РАЗНЫХ свойств — VALIDATION_ERROR с details.candidates',
        );

        const incoming = resolveConditionPropertyRef(ndb, 'общее имя', undefined, 'in');
        assert.equal(incoming?.propertyId, first, 'direction in — обратное имя первого свойства');
        assert.equal(incoming?.direction, 'in');
        assert.equal(incoming?.name, 'общее имя');
        assert.equal(incoming?.side, 'target');
        assert.equal(incoming?.otherName, 'прямое');

        const outgoing = resolveConditionPropertyRef(ndb, 'общее имя', undefined, 'out');
        assert.equal(outgoing?.propertyId, second, 'direction out — прямое имя второго свойства');
        assert.equal(outgoing?.direction, 'out');
        assert.equal(outgoing?.side, 'source');
        assert.equal(outgoing?.otherName, 'другое');

        // Внутренний маркер фасада `'both'` не техническая сторона: коллизию
        // РАЗНЫХ свойств он не снимает (это делает только out/in).
        assert.throws(
          () => resolveConditionPropertyRef(ndb, 'общее имя', undefined, 'both'),
          (error: unknown) =>
            error instanceof EtnError &&
            error.code === 'VALIDATION_ERROR' &&
            (error.details as { candidates: unknown[] }).candidates.length === 2,
          "'both' — не сторона: неоднозначность имени РАЗНЫХ свойств остаётся",
        );
      } finally {
        ndb.close();
      }
    });

    it('findNetworkPropertiesByName: имя любой стороны пары адресует одно свойство (1b8c9b7e)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const link = createNetworkProperty(
          ndb,
          { name: 'Альфа', value_type: 'link', name_forward: 'Альфа', name_reverse: 'Бета' },
          USER,
        );
        const scalar = createNetworkProperty(ndb, { name: 'Гамма', value_type: 'text' }, USER);

        assert.deepEqual(
          findNetworkPropertiesByName(ndb, 'Альфа').map((p) => p.id),
          [link.id],
          'прямое имя',
        );
        assert.deepEqual(
          findNetworkPropertiesByName(ndb, 'бета').map((p) => p.id),
          [link.id],
          'обратное имя, регистр не важен',
        );
        assert.deepEqual(
          findNetworkPropertiesByName(ndb, '  БЕТА  ').map((p) => p.id),
          [link.id],
          'имя триммится',
        );
        assert.deepEqual(
          findNetworkPropertiesByName(ndb, 'Гамма').map((p) => p.id),
          [scalar.id],
          'скаляр — хранимым именем',
        );
        assert.deepEqual(
          findNetworkPropertiesByName(ndb, 'Родители').map((p) => p.id).length,
          1,
          'структурное — хранимым именем',
        );
        assert.deepEqual(findNetworkPropertiesByName(ndb, 'нет такого'), []);

        // Имя обратной стороны пары занято скаляром — два РАЗНЫХ свойства.
        const clash = createNetworkProperty(ndb, { name: 'Бета', value_type: 'text' }, USER);
        assert.deepEqual(
          new Set(findNetworkPropertiesByName(ndb, 'Бета').map((p) => p.id)),
          new Set([link.id, clash.id]),
          'совпадение имени у разных свойств возвращается целиком',
        );
      } finally {
        ndb.close();
      }
    });
  },
);

// ===========================================================================
// Витрина значений одного свойства-связи (0.17.2, задача efb6feea)
// ===========================================================================

const VALUE_VIEW_LAYER = '33333333-3333-4333-8333-333333333333';

/** Рабочий слой над основой — тени, корзина и инверсия ребра в слое. */
function insertValueViewLayer(ndb: NetworkDb): void {
  const now = new Date().toISOString();
  ndb
    .prepare(
      `INSERT INTO layers (id, parent_id, title, is_base, depth, created_by, created_at,
                           last_activity_at, version)
       VALUES (?, ?, 'value-view', 0, 1, ?, ?, ?, 1)`,
    )
    .run(VALUE_VIEW_LAYER, BASE_LAYER_ID, USER, now, now);
}

/**
 * Прямая вставка ребра в названный слой: в рабочем слое пара троек может
 * повторить видимое ребро основы (уникальность — в пределах слоя), это и даёт
 * «параллельные рёбра» для проверки порядка по `link_id`.
 */
function insertRawLink(
  ndb: NetworkDb,
  id: string,
  layerId: string,
  sourceId: string,
  targetId: string,
  typeId: string,
): void {
  const now = new Date().toISOString();
  ndb
    .prepare(
      `INSERT INTO links (id, layer_id, source_id, target_id, type_id, active,
                          marked_for_deletion, version, created_at, updated_at, created_by, updated_by)
       VALUES (?, ?, ?, ?, ?, 1, 0, 1, ?, ?, ?, ?)`,
    )
    .run(id, layerId, sourceId, targetId, typeId, now, now, USER, USER);
}

describe(
  'value view of a link property (0.17.2, efb6feea)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    interface ValueViewSeed {
      ndb: NetworkDb;
      anchorId: string;
      anchorTypeId: string;
      targetTypeId: string;
      linkTypeId: string;
      propertyId: string;
    }

    /** Версия ↔ работы: несимметричное свойство «включает работы» (out). */
    function seedValueView(): ValueViewSeed {
      const ndb = createInMemoryNetworkDb();
      const lt = createLinkType(
        ndb,
        { name_forward: 'включает работы', name_reverse: 'включено в версию' },
        USER,
      );
      const anchorType = createThoughtType(ndb, { name: 'версия' }, USER);
      const targetType = createThoughtType(ndb, { name: 'работа' }, USER);
      const prop = createTypeProperty(
        ndb,
        'thought_type',
        anchorType.id,
        {
          key: 'включает работы',
          value_type: 'link',
          config: { link_type_id: lt.id, direction: 'out' },
        },
        USER,
      );
      const anchor = createThought(ndb, { title: 'Версия 0.17.2', type_id: anchorType.id }, USER);
      return {
        ndb,
        anchorId: anchor.id,
        anchorTypeId: anchorType.id,
        targetTypeId: targetType.id,
        linkTypeId: lt.id,
        propertyId: prop.property_id,
      };
    }

    function addTarget(seed: ValueViewSeed, title: string, typeId?: string): string {
      return createThought(
        seed.ndb,
        { title, ...(typeId === undefined ? {} : { type_id: typeId }) },
        USER,
      ).id;
    }

    function addEdge(
      seed: ValueViewSeed,
      targetId: string,
      opts: { comment?: string; active?: boolean } = {},
    ): string {
      return createLink(
        seed.ndb,
        {
          source_id: seed.anchorId,
          target_id: targetId,
          type_id: seed.linkTypeId,
          ...(opts.active === undefined ? {} : { active: opts.active }),
          ...(opts.comment === undefined ? {} : { comment: { body_md: opts.comment } }),
        },
        USER,
      ).id;
    }

    function view(
      seed: ValueViewSeed,
      params: Partial<Omit<ThoughtUsageValuesParams, 'thoughtId' | 'property'>> = {},
      property = 'включает работы',
    ) {
      return findThoughtUsageValues(seed.ndb, {
        thoughtId: seed.anchorId,
        property,
        limit: 20,
        offset: 0,
        ...params,
      });
    }

    it('страницы 1/2/3, граница одинаковых названий, пустая витрина и offset за пределами', () => {
      const seed = seedValueView();
      try {
        const first = addTarget(seed, 'Одинаковое');
        const second = addTarget(seed, 'Одинаковое');
        const third = addTarget(seed, 'другое');
        const links = new Map<string, string>([
          [first, addEdge(seed, first)],
          [second, addEdge(seed, second)],
          [third, addEdge(seed, third)],
        ]);

        const full = view(seed);
        assert.equal(full.total, 3);
        assert.deepEqual(
          Object.keys(full.values[0]!).sort(),
          ['active', 'comment_id', 'link_id', 'marked_for_deletion', 'thought_id', 'title', 'type_id'],
          'состав строки витрины (требование e12bc8ee)',
        );
        assert.deepEqual(
          new Set(full.values.map((v) => v.thought_id)),
          new Set([first, second, third]),
        );

        // Порядок: название без учёта регистра, thought_id, link_id.
        const expected = [first, second, third].sort((a, b) => {
          const ta = a === third ? 'другое' : 'одинаковое';
          const tb = b === third ? 'другое' : 'одинаковое';
          if (ta !== tb) return ta < tb ? -1 : 1;
          if (a !== b) return a < b ? -1 : 1;
          return links.get(a)! < links.get(b)! ? -1 : 1;
        });
        assert.deepEqual(full.values.map((v) => v.thought_id), expected);

        // Страницы 1/2/3: без повторов и пропусков.
        const walked = [
          ...view(seed, { limit: 1, offset: 0 }).values,
          ...view(seed, { limit: 1, offset: 1 }).values,
          ...view(seed, { limit: 1, offset: 2 }).values,
        ];
        assert.deepEqual(walked.map((v) => v.thought_id), expected);

        // offset за пределами — пустая страница, `total` прежний.
        const beyond = view(seed, { offset: 3 });
        assert.deepEqual(beyond.values, []);
        assert.equal(beyond.total, 3);

        // Пустая витрина — не ошибка.
        const emptyAnchor = createThought(
          seed.ndb,
          { title: 'Версия без работ', type_id: seed.anchorTypeId },
          USER,
        );
        const empty = findThoughtUsageValues(seed.ndb, {
          thoughtId: emptyAnchor.id,
          property: 'включает работы',
          limit: 20,
          offset: 0,
        });
        assert.deepEqual(empty, { values: [], total: 0 });

        // Страница по умолчанию (20 строк) на замеренной форме данных ≤ 8 КБ.
        const bulkAnchor = createThought(
          seed.ndb,
          { title: 'Версия с 20 работами', type_id: seed.anchorTypeId },
          USER,
        );
        for (let i = 0; i < 20; i += 1) {
          const target = createThought(
            seed.ndb,
            {
              title: `Работа ${String(i).padStart(2, '0')} — страница витрины`,
              type_id: seed.targetTypeId,
            },
            USER,
          );
          createLink(
            seed.ndb,
            { source_id: bulkAnchor.id, target_id: target.id, type_id: seed.linkTypeId },
            USER,
          );
        }
        const bulk = findThoughtUsageValues(seed.ndb, {
          thoughtId: bulkAnchor.id,
          property: 'включает работы',
          limit: 20,
          offset: 0,
        });
        assert.equal(bulk.values.length, 20);
        assert.ok(
          Buffer.byteLength(JSON.stringify(bulk.values), 'utf8') <= 8 * 1024,
          'страница 20 значений не тяжелее 8 КБ',
        );
      } finally {
        seed.ndb.close();
      }
    });

    it('обход страницами: total и returned согласованы с числом строк, next_offset без пропусков и повторов', () => {
      const seed = seedValueView();
      try {
        // Число строк, не кратное размеру страницы: последняя страница короче.
        const VALUES = 23;
        for (let i = 0; i < VALUES; i += 1) {
          addEdge(seed, addTarget(seed, `Работа ${String(i).padStart(2, '0')}`));
        }

        // Арифметика конверта MCP-фасада `etn.thoughts.usage`
        // (`mcp/tools/thoughts-read.ts`): `returned` — длина страницы,
        // `has_more`/`next_offset` выводятся из того же `total`. COUNT и
        // страница читаются в одной транзакции (`findThoughtUsageValues`),
        // поэтому на неподвижных данных конверт обязан сходиться на каждой
        // странице, а сумма `returned` — давать ровно `total`.
        const page = (offset: number, limit: number) => {
          const result = findThoughtUsageValues(seed.ndb, {
            thoughtId: seed.anchorId,
            property: 'включает работы',
            limit,
            offset,
          });
          const returned = result.values.length;
          const hasMore = offset + returned < result.total;
          return {
            ...result,
            returned,
            has_more: hasMore,
            next_offset: hasMore ? offset + returned : null,
          };
        };

        const limit = 7;
        const seen: string[] = [];
        let offset = 0;
        let pages = 0;
        for (;;) {
          const current = page(offset, limit);
          pages += 1;
          assert.equal(current.total, VALUES, `total стабилен на странице offset=${offset}`);
          assert.equal(
            current.returned,
            Math.min(limit, VALUES - offset),
            `страница offset=${offset} несёт ровно свои строки`,
          );
          seen.push(...current.values.map((value) => value.thought_id));
          if (current.next_offset === null) {
            assert.equal(current.has_more, false);
            break;
          }
          assert.equal(current.has_more, true);
          assert.equal(current.next_offset, offset + current.returned);
          offset = current.next_offset;
        }
        assert.equal(pages, Math.ceil(VALUES / limit), 'обход дошёл до последней страницы');
        assert.equal(seen.length, VALUES, 'сумма returned равна total');
        assert.equal(new Set(seen).size, VALUES, 'без повторов и пропусков');
      } finally {
        seed.ndb.close();
      }
    });

    it('COUNT и страница витрины — один вызов ndb.transaction на витрину, общий снимок', () => {
      const seed = seedValueView();
      try {
        addEdge(seed, addTarget(seed, 'Работа'));

        // Замечание независимой проверки 15.12.2026: прежняя редакция пробы
        // проверяла лишь `inTransaction` в момент каждого запроса и оставалась
        // зелёной на мутации «COUNT в своей транзакции, страница — в своей» —
        // это уже два read-снимка. Теперь перехватывается сам
        // `ndb.transaction`: на один вызов витрины он обязан произойти РОВНО
        // ОДИН раз, а оба запроса — исполниться внутри этого вызова.
        interface ProbeStmt {
          get: (...args: unknown[]) => unknown;
          all: (...args: unknown[]) => unknown;
        }
        type QueryRole = 'count' | 'page' | 'other';
        interface ExecutedQuery {
          role: QueryRole;
          /** Номер вызова `ndb.transaction`, во время которого исполнился запрос. */
          transactionCall: number | null;
          inTransaction: boolean;
          sql: string;
        }
        const raw = (seed.ndb as unknown as { db: { inTransaction: boolean } }).db;
        const executed: ExecutedQuery[] = [];
        let transactionCalls = 0;
        let currentTransactionCall: number | null = null;

        // Роль запроса — по устойчивому признаку: форме результата, которую
        // читает `findThoughtUsageValues` (`countRow.total`, `row.thought_id`).
        // Текст SQL — подсказка для пустых страниц и диагностика: при смене
        // формы запросов падение остаётся информативным (см. `describe`).
        const classify = (result: unknown, sql: string): QueryRole => {
          if (Array.isArray(result)) {
            const hasThoughtId = result.some(
              (row) => typeof row === 'object' && row !== null && 'thought_id' in row,
            );
            return hasThoughtId || /\bAS\s+thought_id\b/i.test(sql) ? 'page' : 'other';
          }
          if (typeof result === 'object' && result !== null && 'total' in result) return 'count';
          return /\bCOUNT\s*\(/i.test(sql) ? 'count' : 'other';
        };
        const describe = (entries: readonly ExecutedQuery[]): string =>
          entries.length === 0
            ? 'ни один запрос не исполнен'
            : entries
                .map(
                  (entry) =>
                    `${entry.role}: txn=${entry.transactionCall ?? 'нет'}, ` +
                    `inTransaction=${entry.inTransaction}, sql=${entry.sql}`,
                )
                .join(' | ');

        const originalTransaction = seed.ndb.transaction.bind(seed.ndb);
        (seed.ndb as unknown as { transaction: <T>(fn: () => T) => T }).transaction = <T>(
          fn: () => T,
        ): T => {
          transactionCalls += 1;
          const call = transactionCalls;
          const previous = currentTransactionCall;
          currentTransactionCall = call;
          try {
            return originalTransaction(fn);
          } finally {
            currentTransactionCall = previous;
          }
        };

        const originalPrepare = seed.ndb.prepare.bind(seed.ndb);
        (seed.ndb as unknown as { prepare: (sql: string) => unknown }).prepare = (sql: string) => {
          const stmt = originalPrepare(sql) as unknown as ProbeStmt;
          return new Proxy(stmt, {
            get: (target, prop) => {
              if (prop === 'get' || prop === 'all') {
                const method = target[prop];
                return (...args: unknown[]) => {
                  const result = method.apply(target, args);
                  executed.push({
                    role: classify(result, sql),
                    transactionCall: currentTransactionCall,
                    inTransaction: raw.inTransaction,
                    sql: sql.replace(/\s+/g, ' ').trim().slice(0, 160),
                  });
                  return result;
                };
              }
              const value = Reflect.get(target, prop, target);
              return typeof value === 'function' ? value.bind(target) : value;
            },
          });
        };
        try {
          const page = view(seed);
          assert.equal(page.total, 1, 'витрина находит единственное ребро');
        } finally {
          delete (seed.ndb as unknown as Record<string, unknown>).prepare;
          delete (seed.ndb as unknown as Record<string, unknown>).transaction;
        }

        assert.equal(
          transactionCalls,
          1,
          'COUNT и страница витрины делят один read-снимок — findThoughtUsageValues ' +
            `открывает РОВНО одну транзакцию, а открыл ${transactionCalls}; ` +
            `наблюдено: ${describe(executed)}`,
        );
        const showcase = executed.filter((entry) => entry.role !== 'other');
        assert.deepEqual(
          showcase.map((entry) => entry.role),
          ['count', 'page'],
          `порядок запросов витрины: COUNT, затем страница; наблюдено: ${describe(executed)}`,
        );
        for (const entry of showcase) {
          assert.equal(
            entry.transactionCall,
            1,
            `запрос ${entry.role} исполнился вне единственного вызова ndb.transaction; ` +
              `наблюдено: ${describe(executed)}`,
          );
          assert.ok(
            entry.inTransaction,
            `запрос ${entry.role} исполняется не в транзакции соединения; ` +
              `наблюдено: ${describe(executed)}`,
          );
        }
      } finally {
        seed.ndb.close();
      }
    });

    it('параллельные рёбра одного направления: строки различаются link_id и упорядочены по нему', () => {
      const seed = seedValueView();
      try {
        const target = addTarget(seed, 'Работа');
        const baseLink = addEdge(seed, target);
        insertValueViewLayer(seed.ndb);
        seed.ndb.useLayer(VALUE_VIEW_LAYER);
        const layerLink = '11111111-1111-4111-8111-111111111111';
        insertRawLink(seed.ndb, layerLink, VALUE_VIEW_LAYER, seed.anchorId, target, seed.linkTypeId);

        const page = view(seed);
        assert.equal(page.total, 2, 'оба живых ребра видимы в слое');
        assert.deepEqual(page.values.map((v) => v.thought_id), [target, target]);
        assert.deepEqual(
          page.values.map((v) => v.link_id),
          [baseLink, layerLink].sort(),
          'порядок при одинаковых названии и thought_id — по link_id',
        );

        // Равенство счётчику строки свойства в карточке при умолчаниях.
        const cardRow = listThoughtLinkProperties(seed.ndb, seed.anchorId).find(
          (p) => p.property_id === seed.propertyId && p.direction === 'out',
        );
        assert.ok(cardRow !== undefined);
        assert.equal(page.total, cardRow.count, 'total = count строки свойства в карточке');
      } finally {
        seed.ndb.close();
      }
    });

    it('отборы value_ids, type_id с подчинёнными, keywords, active/trashed — по одному и вместе', () => {
      const seed = seedValueView();
      try {
        const subtaskType = createThoughtType(
          seed.ndb,
          { name: 'подзадача', parent_id: seed.targetTypeId },
          USER,
        );
        const alpha = addTarget(seed, 'Работа альфа', seed.targetTypeId);
        const beta = addTarget(seed, 'Работа бета', subtaskType.id);
        const report = addTarget(seed, 'Отчёт', seed.targetTypeId);
        const gamma = addTarget(seed, 'Работа гамма', seed.targetTypeId);
        const delta = addTarget(seed, 'Работа дельта', seed.targetTypeId);
        const epsilon = addTarget(seed, 'Работа эпсилон', seed.targetTypeId);

        addEdge(seed, alpha);
        addEdge(seed, beta);
        addEdge(seed, report, { active: false });
        const trashedLink = addEdge(seed, gamma);
        updateLink(seed.ndb, trashedLink, { marked_for_deletion: true }, undefined, USER);
        addEdge(seed, delta);
        // Состояние ЦЕЛИ не участвует в отборах ребра — только в полях строки.
        updateThought(seed.ndb, delta, { active: false }, undefined, USER);
        addEdge(seed, epsilon);
        updateThought(seed.ndb, epsilon, { marked_for_deletion: true }, undefined, USER);

        const defaults = view(seed);
        assert.equal(defaults.total, 4, 'умолчания: живые рёбра к целям любого состояния');
        const deltaRow = defaults.values.find((v) => v.thought_id === delta)!;
        const epsilonRow = defaults.values.find((v) => v.thought_id === epsilon)!;
        assert.equal(deltaRow.active, false, 'неактуальная цель видна и помечена');
        assert.equal(epsilonRow.marked_for_deletion, true, 'корзинная цель видна и помечена');

        const inactiveOnly = view(seed, { active: 'false' });
        assert.deepEqual(inactiveOnly.values.map((v) => v.thought_id), [report]);
        const activeAny = view(seed, { active: 'any' });
        assert.equal(activeAny.total, 5, 'active: any — неактуальное ребро тоже');

        const trashedOnly = view(seed, { trashed: 'true' });
        assert.deepEqual(trashedOnly.values.map((v) => v.thought_id), [gamma]);
        assert.equal(view(seed, { trashed: 'any' }).total, 5, 'trashed: any — корзинное ребро тоже');

        const byIds = view(seed, { valueIds: [alpha, delta] });
        assert.deepEqual(
          new Set(byIds.values.map((v) => v.thought_id)),
          new Set([alpha, delta]),
        );

        const byParentType = view(seed, { typeIds: [seed.targetTypeId] });
        assert.deepEqual(
          new Set(byParentType.values.map((v) => v.thought_id)),
          new Set([alpha, beta, delta, epsilon]),
          'type_id — тип вместе с подчинёнными',
        );

        const byKeywords = view(seed, { keywords: 'Работа -бета' });
        assert.deepEqual(
          new Set(byKeywords.values.map((v) => v.thought_id)),
          new Set([alpha, delta, epsilon]),
          'keywords — мини-синтаксис §6.10 по названию',
        );
        assert.equal(view(seed, { keywords: 'работ*' }).total, 4, 'wildcard по названию');

        const combined = view(seed, {
          valueIds: [alpha, delta],
          typeIds: [seed.targetTypeId],
          keywords: 'альфа',
        });
        assert.deepEqual(combined.values.map((v) => v.thought_id), [alpha]);
      } finally {
        seed.ndb.close();
      }
    });

    it('симметричное свойство: одна строка на цель, обратное имя, встречные рёбра, отбор по показанному', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const lt = createLinkType(ndb, { name_forward: 'см. также', name_reverse: 'см. также' }, USER);
        const type = createThoughtType(ndb, { name: 'проект' }, USER);
        const prop = createTypeProperty(
          ndb,
          'thought_type',
          type.id,
          { key: 'см. также', value_type: 'link', config: { link_type_id: lt.id, direction: 'out' } },
          USER,
        );
        const anchor = createThought(ndb, { title: 'Проект A', type_id: type.id }, USER);
        const b = createThought(ndb, { title: 'B', type_id: type.id }, USER);
        const c = createThought(ndb, { title: 'C', type_id: type.id }, USER);
        const d = createThought(ndb, { title: 'D', type_id: type.id }, USER);
        const e = createThought(ndb, { title: 'E', type_id: type.id }, USER);
        const f = createThought(ndb, { title: 'F', type_id: type.id }, USER);

        const outB = createLink(ndb, { source_id: anchor.id, target_id: b.id, type_id: lt.id }, USER).id;
        const inC = createLink(
          ndb,
          {
            source_id: c.id,
            target_id: anchor.id,
            type_id: lt.id,
            comment: { body_md: 'комментарий встречного ребра' },
          },
          USER,
        ).id;
        // D: встречные рёбра; показано исходящее, и оно неактивно.
        const outD = createLink(
          ndb,
          { source_id: anchor.id, target_id: d.id, type_id: lt.id, active: false },
          USER,
        ).id;
        createLink(ndb, { source_id: d.id, target_id: anchor.id, type_id: lt.id }, USER);
        // E: два встречных ребра — показано с наименьшим link_id.
        insertRawLink(ndb, '22222222-2222-4222-8222-222222222222', BASE_LAYER_ID, e.id, anchor.id, lt.id);
        insertValueViewLayer(ndb);
        ndb.useLayer(VALUE_VIEW_LAYER);
        insertRawLink(
          ndb,
          '11111111-1111-4111-8111-111111111111',
          VALUE_VIEW_LAYER,
          e.id,
          anchor.id,
          lt.id,
        );
        // F: исходящее без комментария и встречное с комментарием — фолбэка нет.
        createLink(ndb, { source_id: anchor.id, target_id: f.id, type_id: lt.id }, USER);
        createLink(
          ndb,
          {
            source_id: f.id,
            target_id: anchor.id,
            type_id: lt.id,
            comment: { body_md: 'чужой комментарий' },
          },
          USER,
        );

        const page = findThoughtUsageValues(ndb, {
          thoughtId: anchor.id,
          property: 'см. также',
          limit: 20,
          offset: 0,
        });
        assert.equal(page.total, 4, 'уникальные цели; D скрыт неактивным показанным ребром');
        assert.deepEqual(
          new Set(page.values.map((v) => v.thought_id)),
          new Set([b.id, c.id, e.id, f.id]),
        );
        assert.equal(
          page.values.find((v) => v.thought_id === e.id)!.link_id,
          '11111111-1111-4111-8111-111111111111',
          'из встречных показано с наименьшим link_id',
        );
        assert.equal(
          page.values.find((v) => v.thought_id === c.id)!.comment_id !== null,
          true,
          'у единственного встречного ребра комментарий — он и показан',
        );
        assert.equal(
          page.values.find((v) => v.thought_id === f.id)!.comment_id,
          null,
          'comment_id — только показанного ребра: фолбэк на встречное отменён',
        );

        const anyActive = findThoughtUsageValues(ndb, {
          thoughtId: anchor.id,
          property: 'см. также',
          active: 'any',
          limit: 20,
          offset: 0,
        });
        assert.equal(anyActive.total, 5);
        assert.equal(
          anyActive.values.find((v) => v.thought_id === d.id)!.link_id,
          outD,
          'при встречных рёбрах показано исходящее от якоря',
        );

        // `property_id` адресует каноническую сторону, у симметричного
        // свойства витрина та же (одна строка на цель).
        const byId = findThoughtUsageValues(ndb, {
          thoughtId: anchor.id,
          property: prop.property_id,
          active: 'any',
          limit: 20,
          offset: 0,
        });
        assert.equal(byId.total, anyActive.total);

        // Обратный вызов: у B показанным стало встречное ребро.
        const fromB = findThoughtUsageValues(ndb, {
          thoughtId: b.id,
          property: 'см. также',
          limit: 20,
          offset: 0,
        });
        assert.deepEqual(fromB.values.map((v) => v.thought_id), [anchor.id]);
        assert.equal(fromB.values[0]!.link_id, outB);
        void inC;
      } finally {
        ndb.close();
      }
    });

    it('comment_id — только постоянный комментарий показанного ребра; хронология и comment_targets не считаются', () => {
      const seed = seedValueView();
      try {
        const withComment = addTarget(seed, 'С комментарием');
        const chronoOnly = addTarget(seed, 'С хронологией');
        const targetOnly = addTarget(seed, 'С привязкой');
        const plain = addTarget(seed, 'Без комментария');
        const commentedLink = addEdge(seed, withComment, { comment: 'постоянный' });
        const chronoLink = addEdge(seed, chronoOnly);
        // Хронология у связи (в том числе вторичная привязка) — ЛЕГАСИ:
        // домен запретил её создание (ADR 45f3d9a4, ошибка 4fecb0c6), а
        // предмет теста — `comment_id` значения свойства-связи.
        seedLegacyLinkChronology(
          seed.ndb,
          [{ owner_type: 'link', owner_id: chronoLink }],
          { body_md: 'хроно-запись ребра' },
          USER,
        );
        const targetLink = addEdge(seed, targetOnly);
        seedLegacyLinkChronology(
          seed.ndb,
          [
            { owner_type: 'thought', owner_id: seed.anchorId },
            { owner_type: 'link', owner_id: targetLink },
          ],
          { body_md: 'привязана к ребру' },
          USER,
        );
        addEdge(seed, plain);

        const page = view(seed);
        const commentIdOf = (thoughtId: string): string | null =>
          page.values.find((v) => v.thought_id === thoughtId)!.comment_id;
        assert.equal(
          commentIdOf(withComment),
          getPermanentComment(seed.ndb, 'link', commentedLink)!.id,
          'постоянный комментарий показанного ребра',
        );
        assert.equal(commentIdOf(chronoOnly), null, 'хронологическая запись ребра не даёт comment_id');
        assert.equal(commentIdOf(targetOnly), null, 'привязка через comment_targets не даёт comment_id');
        assert.equal(commentIdOf(plain), null, 'комментария нет — null');
      } finally {
        seed.ndb.close();
      }
    });

    it('links.invert в слое: новый link_id, тот же comment_id', () => {
      const seed = seedValueView();
      try {
        const target = addTarget(seed, 'Работа');
        const oldLink = addEdge(seed, target, { comment: 'комментарий ребра' });
        const before = view(seed);
        const beforeComment = before.values[0]!.comment_id;
        assert.ok(beforeComment !== null);

        insertValueViewLayer(seed.ndb);
        seed.ndb.useLayer(VALUE_VIEW_LAYER);
        const inverted = updateLink(
          seed.ndb,
          oldLink,
          { source_id: target, target_id: seed.anchorId },
          undefined,
          USER,
        );
        assert.notEqual(inverted.id, oldLink, 'в слое инверсия — надгробие и новое ребро');

        assert.deepEqual(view(seed).values, [], 'прямая сторона у якоря опустела');
        const reverse = view(seed, {}, 'включено в версию');
        assert.equal(reverse.values.length, 1);
        assert.equal(reverse.values[0]!.thought_id, target);
        assert.equal(reverse.values[0]!.link_id, inverted.id, 'строка несёт новый link_id');
        assert.equal(reverse.values[0]!.comment_id, beforeComment, 'комментарий переехал с ребром');
      } finally {
        seed.ndb.close();
      }
    });

    it('слои: тень цели, корзина ребра и корзина/надгробие цели', () => {
      const seed = seedValueView();
      try {
        const target = addTarget(seed, 'Работа');
        const linkId = addEdge(seed, target, { comment: 'x' });
        insertValueViewLayer(seed.ndb);
        seed.ndb.useLayer(VALUE_VIEW_LAYER);

        // Тень цели: правка в слое видна, логическая мысль и строка те же.
        updateThought(seed.ndb, target, { title: 'Работа (слой)' }, undefined, USER);
        let page = view(seed);
        assert.equal(page.total, 1);
        assert.equal(page.values[0]!.title, 'Работа (слой)');
        assert.equal(page.values[0]!.link_id, linkId);

        // Корзина ребра: умолчания скрывают, явный отбор показывает.
        updateLink(seed.ndb, linkId, { marked_for_deletion: true }, undefined, USER);
        assert.equal(view(seed).total, 0);
        const basket = view(seed, { trashed: 'true' });
        assert.deepEqual(basket.values.map((v) => v.thought_id), [target]);
        assert.equal(basket.values[0]!.link_id, linkId);

        // Корзина цели ребро не скрывает — состояние в строке.
        const target2 = addTarget(seed, 'Работа 2');
        addEdge(seed, target2);
        updateThought(seed.ndb, target2, { marked_for_deletion: true }, undefined, USER);
        page = view(seed);
        assert.deepEqual(page.values.map((v) => v.thought_id), [target2]);
        assert.equal(page.values[0]!.marked_for_deletion, true);

        // Надгробие цели в слое: мысль и ребро исчезают из чтения слоя.
        deleteThought(seed.ndb, target2, undefined, USER);
        assert.equal(view(seed).total, 0);
      } finally {
        seed.ndb.close();
      }
    });

    it('адресация свойства: обратное имя, property_id, ошибки и легаси-свойство без типа связи', () => {
      const seed = seedValueView();
      try {
        const target = addTarget(seed, 'Работа');
        addEdge(seed, target);

        assert.deepEqual(view(seed, {}, 'включено в версию').values, [], 'обратное имя — входящая сторона');
        assert.equal(view(seed, {}, seed.propertyId).total, 1, 'property_id — каноническая сторона');

        assert.throws(
          () => view(seed, {}, 'нет такого свойства'),
          (e: unknown) => e instanceof EtnError && e.code === 'NOT_FOUND',
          'неизвестное имя — NOT_FOUND',
        );
        assert.throws(
          () => view(seed, {}, 'Родители'),
          (e: unknown) =>
            e instanceof EtnError &&
            e.code === 'VALIDATION_ERROR' &&
            (e.details as { structural?: boolean }).structural === true,
          'структурное свойство — VALIDATION_ERROR',
        );
        const scalar = createNetworkProperty(seed.ndb, { name: 'Гамма', value_type: 'text' }, USER);
        assert.throws(
          () => view(seed, {}, scalar.name),
          (e: unknown) => e instanceof EtnError && e.code === 'VALIDATION_ERROR',
          'скалярное свойство — VALIDATION_ERROR',
        );

        // Легаси-свойство-связь без `link_type_id` — пустая витрина, не ошибка.
        seed.ndb
          .prepare(
            `INSERT INTO properties (id, layer_id, name, name_key, value_type, config,
                                     description, created_at, updated_at)
             VALUES (?, ?, 'Легаси связь', 'легаси связь', 'link', NULL, NULL, '2024', '2024')`,
          )
          .run(randomUUID(), BASE_LAYER_ID);
        assert.deepEqual(view(seed, {}, 'Легаси связь'), { values: [], total: 0 });
      } finally {
        seed.ndb.close();
      }
    });

    it('неоднозначное имя разных свойств — VALIDATION_ERROR с details.candidates', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        // Обратное имя свойства-связи занято скаляром — имя адресует ДВА
        // разных свойства (единственная законная коллизия после гварда
        // уникальности display-имён пар).
        const link = createNetworkProperty(
          ndb,
          { name: 'Альфа', value_type: 'link', name_forward: 'Альфа', name_reverse: 'Бета' },
          USER,
        );
        const scalar = createNetworkProperty(ndb, { name: 'Бета', value_type: 'text' }, USER);
        const anchor = createThought(ndb, { title: 'Якорь' }, USER);
        assert.throws(
          () => resolveUsageProperty(ndb, { anchorId: anchor.id, property: 'Бета' }),
          (error: unknown) => {
            if (!(error instanceof EtnError) || error.code !== 'VALIDATION_ERROR') return false;
            const candidates = (
              error.details as {
                candidates?: Array<{ property_id: string; side: string | null }>;
              }
            ).candidates;
            return (
              candidates?.length === 2 &&
              candidates.some((c) => c.property_id === link.id && c.side === 'target') &&
              candidates.some((c) => c.property_id === scalar.id && c.side === null)
            );
          },
          'имя РАЗНЫХ свойств — VALIDATION_ERROR с кандидатами (property_id и сторона)',
        );
      } finally {
        ndb.close();
      }
    });
  },
);
