/**
 * Поля дат истории таймлапса (0.18.1, задача db54196a; ADR b1a6fe13):
 * `content_changed_at` (последняя правка содержимого) и `actuality_changed_at`
 * (последняя смена `active`/`marked_for_deletion`) в `thoughts` и `links`.
 *
 * Покрытие:
 *   * создание мысли/связи заполняет обе даты;
 *   * хронологическая запись (создание/правка/добавление и снятие цели/удаление)
 *     НЕ сдвигает `content_changed_at`, а постоянный комментарий — сдвигает;
 *   * смена `active`/`marked_for_deletion` (включая восстановление из корзины)
 *     сдвигает `actuality_changed_at`, не трогая `content_changed_at`;
 *   * оформление (иконка/цвета/стиль) не считается содержимым;
 *   * правка содержимого (название, синонимы, тип, свойство) двигает
 *     `content_changed_at`;
 *   * удаление типа (`force`) сдвигает `content_changed_at` владельцев;
 *   * свойство-связь создаёт ребро с обеими датами;
 *   * удаление цели свойства-связи в слое (корзина ребра) сдвигает
 *     `actuality_changed_at`;
 *   * поля ветвятся в рабочем слое и переносятся слиянием в основу.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import DatabaseConstructor from 'better-sqlite3';

import { BASE_LAYER_ID } from '@etn/shared';

import { createInMemoryNetworkDb, type NetworkDb } from '../src/db/network-db.js';
import {
  addCommentTarget,
  createComment,
  deleteComment,
  removeCommentTarget,
  updateComment,
} from '../src/domain/comment-service.js';
import { createLink, updateLink } from '../src/domain/link-service.js';
import { deleteLinkType, createLinkType } from '../src/domain/link-type-service.js';
import { mergeLayer } from '../src/domain/merge-service.js';
import {
  createNetworkProperty,
  removeLinkPropertyValue,
  setPropertyValue,
} from '../src/domain/property-service.js';
import {
  addSynonyms,
  createThought,
  removeSynonym,
  updateThought,
} from '../src/domain/thought-service.js';
import { createThoughtType, deleteThoughtType } from '../src/domain/thought-type-service.js';

/** True when the `better-sqlite3` native binding loads. */
function nativeAvailable(): boolean {
  try {
    const db = new DatabaseConstructor(':memory:');
    db.close();
    return true;
  } catch {
    return false;
  }
}

const USER = 'u';
const LAYER_A = '11111111-1111-4111-8111-111111111111';

interface HistoryDates {
  content_changed_at: string;
  actuality_changed_at: string;
  created_at: string;
  updated_at: string;
}

/** Физические даты истории строки (по умолчанию — строка основы). */
function dates(
  ndb: NetworkDb,
  table: 'thoughts' | 'links',
  id: string,
  layerId: string = BASE_LAYER_ID,
): HistoryDates {
  const row = ndb
    .prepare(
      `SELECT content_changed_at, actuality_changed_at, created_at, updated_at
         FROM ${table} WHERE id = ? AND layer_id = ?`,
    )
    .get(id, layerId) as HistoryDates | undefined;
  assert.ok(row !== undefined, `${table} ${id} отсутствует в слое ${layerId}`);
  return row;
}

/** Пауза, гарантирующая смену миллисекундного штампа ISO. */
function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 6));
}

/** Создать рабочий слой A (ребёнок основы). */
function insertLayerA(ndb: NetworkDb): void {
  const now = new Date().toISOString();
  ndb
    .prepare(
      `INSERT INTO layers (id, parent_id, title, is_base, depth, created_by, created_at, last_activity_at)
       VALUES (?, ?, ?, 0, 1, ?, ?, ?)`,
    )
    .run(LAYER_A, BASE_LAYER_ID, 'Слой A', USER, now, now);
}

describe(
  'поля дат истории таймлапса (ADR b1a6fe13)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('создание мысли и связи заполняет обе даты моментом создания', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const a = createThought(ndb, { title: 'A' }, USER);
        const b = createThought(ndb, { title: 'B' }, USER);
        const link = createLink(ndb, { source_id: a.id, target_id: b.id }, USER);

        for (const [table, id] of [
          ['thoughts', a.id],
          ['links', link.id],
        ] as const) {
          const d = dates(ndb, table, id);
          assert.equal(d.content_changed_at, d.created_at, `${table}: content = created_at`);
          assert.equal(d.actuality_changed_at, d.created_at, `${table}: actuality = created_at`);
        }
      } finally {
        ndb.close();
      }
    });

    it('хронологическая запись не сдвигает content_changed_at, постоянный комментарий — сдвигает', async () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const thought = createThought(ndb, { title: 'A' }, USER);
        const other = createThought(ndb, { title: 'B' }, USER);
        const base = dates(ndb, 'thoughts', thought.id);

        await tick();
        const chrono = createComment(
          ndb,
          'thought',
          thought.id,
          { kind: 'chronological', body_md: 'запись' },
          USER,
        );
        let d = dates(ndb, 'thoughts', thought.id);
        assert.equal(d.content_changed_at, base.content_changed_at, 'создание хронозаписи');
        assert.equal(d.actuality_changed_at, base.actuality_changed_at);
        assert.notEqual(d.updated_at, base.updated_at, 'активность владельца сдвинулась');

        await tick();
        updateComment(ndb, chrono.id, { body_md: 'правка' }, undefined, USER);
        d = dates(ndb, 'thoughts', thought.id);
        assert.equal(d.content_changed_at, base.content_changed_at, 'правка хронозаписи');

        await tick();
        addCommentTarget(ndb, chrono.id, 'thought', other.id, undefined, USER);
        d = dates(ndb, 'thoughts', thought.id);
        assert.equal(d.content_changed_at, base.content_changed_at, 'привязка хронозаписи');
        assert.equal(
          dates(ndb, 'thoughts', other.id).content_changed_at,
          dates(ndb, 'thoughts', other.id).created_at,
          'привязка хронозаписи не тронула и нового владельца',
        );

        await tick();
        removeCommentTarget(ndb, chrono.id, 'thought', other.id, undefined, USER);
        d = dates(ndb, 'thoughts', thought.id);
        assert.equal(d.content_changed_at, base.content_changed_at, 'снятие привязки хронозаписи');

        await tick();
        deleteComment(ndb, chrono.id, undefined, USER);
        d = dates(ndb, 'thoughts', thought.id);
        assert.equal(d.content_changed_at, base.content_changed_at, 'удаление хронозаписи');

        // Постоянный комментарий — содержимое мысли.
        await tick();
        const perm = createComment(
          ndb,
          'thought',
          thought.id,
          { kind: 'permanent', body_md: 'содержание' },
          USER,
        );
        const afterCreate = dates(ndb, 'thoughts', thought.id);
        assert.ok(afterCreate.content_changed_at > base.content_changed_at, 'создание постоянника');
        assert.equal(afterCreate.actuality_changed_at, base.actuality_changed_at);

        await tick();
        updateComment(ndb, perm.id, { body_md: 'новое содержание' }, undefined, USER);
        const afterUpdate = dates(ndb, 'thoughts', thought.id);
        assert.ok(afterUpdate.content_changed_at > afterCreate.content_changed_at, 'правка постоянника');

        await tick();
        deleteComment(ndb, perm.id, undefined, USER);
        const afterDelete = dates(ndb, 'thoughts', thought.id);
        assert.ok(afterDelete.content_changed_at > afterUpdate.content_changed_at, 'удаление постоянника');
        assert.equal(afterDelete.actuality_changed_at, base.actuality_changed_at);
      } finally {
        ndb.close();
      }
    });

    it('постоянный комментарий связи двигает её content_changed_at, не трогая actuality_changed_at', async () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const a = createThought(ndb, { title: 'A' }, USER);
        const b = createThought(ndb, { title: 'B' }, USER);
        const link = createLink(ndb, { source_id: a.id, target_id: b.id }, USER);
        const base = dates(ndb, 'links', link.id);

        await tick();
        createComment(ndb, 'link', link.id, { kind: 'permanent', body_md: 'зачем' }, USER);
        const d = dates(ndb, 'links', link.id);
        assert.ok(d.content_changed_at > base.content_changed_at);
        assert.equal(d.actuality_changed_at, base.actuality_changed_at);
      } finally {
        ndb.close();
      }
    });

    it('смена active/marked_for_deletion сдвигает actuality_changed_at (мысль и связь), восстановление — тоже', async () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const thought = createThought(ndb, { title: 'A' }, USER);
        const thoughtBase = dates(ndb, 'thoughts', thought.id);

        await tick();
        updateThought(ndb, thought.id, { active: false }, undefined, USER);
        const inactive = dates(ndb, 'thoughts', thought.id);
        assert.ok(inactive.actuality_changed_at > thoughtBase.actuality_changed_at, 'active=false');
        assert.equal(inactive.content_changed_at, thoughtBase.content_changed_at);

        await tick();
        updateThought(ndb, thought.id, { active: false }, undefined, USER);
        assert.equal(
          dates(ndb, 'thoughts', thought.id).actuality_changed_at,
          inactive.actuality_changed_at,
          'повтор того же флага актуальность не двигает',
        );

        await tick();
        updateThought(ndb, thought.id, { marked_for_deletion: true }, undefined, USER);
        const trashed = dates(ndb, 'thoughts', thought.id);
        assert.ok(trashed.actuality_changed_at > inactive.actuality_changed_at, 'корзина');

        await tick();
        updateThought(ndb, thought.id, { marked_for_deletion: false }, undefined, USER);
        const restored = dates(ndb, 'thoughts', thought.id);
        assert.ok(restored.actuality_changed_at > trashed.actuality_changed_at, 'возврат из корзины');
        assert.equal(restored.content_changed_at, thoughtBase.content_changed_at);

        // Оформление — не содержимое и не актуальность.
        await tick();
        updateThought(
          ndb,
          thought.id,
          { icon: '★', fg_color: '#ff0000', font_bold: true },
          undefined,
          USER,
        );
        const styled = dates(ndb, 'thoughts', thought.id);
        assert.equal(styled.content_changed_at, thoughtBase.content_changed_at, 'иконка/цвет не содержимое');
        assert.equal(styled.actuality_changed_at, restored.actuality_changed_at);

        const link = createLink(
          ndb,
          { source_id: thought.id, target_id: createThought(ndb, { title: 'B' }, USER).id },
          USER,
        );
        const linkBase = dates(ndb, 'links', link.id);

        await tick();
        updateLink(ndb, link.id, { color: '#00ff00', style: 'dashed', width: 3 }, undefined, USER);
        const linkStyled = dates(ndb, 'links', link.id);
        assert.equal(linkStyled.content_changed_at, linkBase.content_changed_at);
        assert.equal(linkStyled.actuality_changed_at, linkBase.actuality_changed_at);

        await tick();
        updateLink(ndb, link.id, { active: false }, undefined, USER);
        const linkInactive = dates(ndb, 'links', link.id);
        assert.ok(linkInactive.actuality_changed_at > linkBase.actuality_changed_at);
        assert.equal(linkInactive.content_changed_at, linkBase.content_changed_at);

        await tick();
        updateLink(ndb, link.id, { marked_for_deletion: true }, undefined, USER);
        const linkTrashed = dates(ndb, 'links', link.id);
        assert.ok(linkTrashed.actuality_changed_at > linkInactive.actuality_changed_at);

        // Повторное создание той же тройки возвращает ребро из корзины.
        await tick();
        const sourceId = link.source_id;
        const targetId = link.target_id;
        const resurrected = createLink(ndb, { source_id: sourceId, target_id: targetId }, USER);
        assert.equal(resurrected.id, link.id, 'живая тройка восстановлена');
        const linkRestored = dates(ndb, 'links', link.id);
        assert.ok(linkRestored.actuality_changed_at > linkTrashed.actuality_changed_at);
        assert.equal(linkRestored.content_changed_at, linkBase.content_changed_at);
      } finally {
        ndb.close();
      }
    });

    it('правка содержимого мысли (название, синонимы, тип, свойство) двигает content_changed_at', async () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const thought = createThought(ndb, { title: 'A' }, USER);
        const base = dates(ndb, 'thoughts', thought.id);
        let previous = base.content_changed_at;

        await tick();
        updateThought(ndb, thought.id, { title: 'B' }, undefined, USER);
        let d = dates(ndb, 'thoughts', thought.id);
        assert.ok(d.content_changed_at > previous, 'название');
        assert.equal(d.actuality_changed_at, base.actuality_changed_at);
        previous = d.content_changed_at;

        await tick();
        updateThought(ndb, thought.id, { synonyms: ['один'] }, undefined, USER);
        d = dates(ndb, 'thoughts', thought.id);
        assert.ok(d.content_changed_at > previous, 'синонимы через updateThought');
        previous = d.content_changed_at;

        await tick();
        addSynonyms(ndb, thought.id, ['два']);
        d = dates(ndb, 'thoughts', thought.id);
        assert.ok(d.content_changed_at > previous, 'addSynonyms');
        previous = d.content_changed_at;

        await tick();
        removeSynonym(ndb, thought.id, 'два');
        d = dates(ndb, 'thoughts', thought.id);
        assert.ok(d.content_changed_at > previous, 'removeSynonym');
        previous = d.content_changed_at;

        const type = createThoughtType(ndb, { name: 'Тип-для-истории' }, USER);
        await tick();
        updateThought(ndb, thought.id, { type_id: type.id }, undefined, USER);
        d = dates(ndb, 'thoughts', thought.id);
        assert.ok(d.content_changed_at > previous, 'смена типа');
        assert.equal(d.actuality_changed_at, base.actuality_changed_at);
        previous = d.content_changed_at;

        createNetworkProperty(ndb, { name: 'Статус', value_type: 'text' }, USER);
        await tick();
        setPropertyValue(ndb, 'thought', thought.id, 'Статус', 'готово', USER);
        d = dates(ndb, 'thoughts', thought.id);
        assert.ok(d.content_changed_at > previous, 'значение свойства');
        assert.equal(d.actuality_changed_at, base.actuality_changed_at);
      } finally {
        ndb.close();
      }
    });

    it('удаление типа с force сдвигает content_changed_at владельцев (мысль и связь)', async () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const thoughtType = createThoughtType(ndb, { name: 'Удаляемый-мысль' }, USER);
        const thought = createThought(ndb, { title: 'X', type_id: thoughtType.id }, USER);
        const thoughtBefore = dates(ndb, 'thoughts', thought.id);

        await tick();
        deleteThoughtType(ndb, thoughtType.id, undefined, { force: true, actorUserId: USER });
        const thoughtAfter = dates(ndb, 'thoughts', thought.id);
        assert.ok(thoughtAfter.content_changed_at > thoughtBefore.content_changed_at, 'тип мысли снят');
        assert.equal(thoughtAfter.actuality_changed_at, thoughtBefore.actuality_changed_at);

        const a = createThought(ndb, { title: 'A' }, USER);
        const b = createThought(ndb, { title: 'B' }, USER);
        const linkType = createLinkType(
          ndb,
          { name_forward: 'удаляемая', name_reverse: 'удаляемая-обр' },
          USER,
        );
        const link = createLink(
          ndb,
          { source_id: a.id, target_id: b.id, type_id: linkType.id },
          USER,
        );
        const linkBefore = dates(ndb, 'links', link.id);

        await tick();
        deleteLinkType(ndb, linkType.id, undefined, { force: true, actorUserId: USER });
        const linkAfter = dates(ndb, 'links', link.id);
        assert.ok(linkAfter.content_changed_at > linkBefore.content_changed_at, 'тип связи снят');
        assert.equal(linkAfter.actuality_changed_at, linkBefore.actuality_changed_at);
      } finally {
        ndb.close();
      }
    });

    it('свойство-связь создаёт ребро с заполненными датами истории', async () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const owner = createThought(ndb, { title: 'Владелец' }, USER);
        const target = createThought(ndb, { title: 'Цель' }, USER);
        createNetworkProperty(
          ndb,
          {
            name: 'Depends on',
            value_type: 'link',
            name_forward: 'Depends on',
            name_reverse: 'Depended by',
          },
          USER,
        );

        await tick();
        setPropertyValue(ndb, 'thought', owner.id, 'Depends on', target.id, USER);
        const row = ndb
          .prepare('SELECT id FROM links_v WHERE source_id = ? AND target_id = ? LIMIT 1')
          .get(owner.id, target.id) as { id: string } | undefined;
        assert.ok(row !== undefined, 'ребро свойства-связи создано');
        const d = dates(ndb, 'links', row.id);
        assert.equal(d.content_changed_at, d.created_at);
        assert.equal(d.actuality_changed_at, d.created_at);
      } finally {
        ndb.close();
      }
    });

    it('удаление цели свойства-связи в слое (корзина ребра) сдвигает actuality_changed_at', async () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const owner = createThought(ndb, { title: 'Владелец' }, USER);
        const target = createThought(ndb, { title: 'Цель' }, USER);
        createNetworkProperty(
          ndb,
          {
            name: 'Ссылка',
            value_type: 'link',
            name_forward: 'Ссылка',
            name_reverse: 'Обратная ссылка',
          },
          USER,
        );
        setPropertyValue(ndb, 'thought', owner.id, 'Ссылка', target.id, USER);
        const row = ndb
          .prepare('SELECT id FROM links_v WHERE source_id = ? AND target_id = ? LIMIT 1')
          .get(owner.id, target.id) as { id: string };
        const base = dates(ndb, 'links', row.id);

        insertLayerA(ndb);
        ndb.useLayer(LAYER_A);
        try {
          await tick();
          removeLinkPropertyValue(ndb, 'thought', owner.id, 'Ссылка', target.id, USER);
          const layer = dates(ndb, 'links', row.id, LAYER_A);
          assert.ok(layer.actuality_changed_at > base.actuality_changed_at, 'корзина ребра в слое');
          assert.equal(layer.content_changed_at, base.content_changed_at);
          const baseAfter = dates(ndb, 'links', row.id);
          assert.equal(baseAfter.actuality_changed_at, base.actuality_changed_at, 'основа не тронута');
        } finally {
          ndb.useLayer(BASE_LAYER_ID);
        }
      } finally {
        ndb.close();
      }
    });

    it('поля ветвятся в рабочем слое и переносятся слиянием в основу', async () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const a = createThought(ndb, { title: 'Базовая' }, USER);
        const b = createThought(ndb, { title: 'Цель' }, USER);
        const link = createLink(ndb, { source_id: a.id, target_id: b.id }, USER);
        const thoughtBase = dates(ndb, 'thoughts', a.id);
        const linkBase = dates(ndb, 'links', link.id);

        insertLayerA(ndb);
        ndb.useLayer(LAYER_A);
        let layerThought: HistoryDates;
        let layerLink: HistoryDates;
        try {
          await tick();
          updateThought(ndb, a.id, { title: 'В слое' }, undefined, USER);
          updateThought(ndb, a.id, { active: false }, undefined, USER);
          await tick();
          updateLink(ndb, link.id, { active: false }, undefined, USER);

          layerThought = dates(ndb, 'thoughts', a.id, LAYER_A);
          assert.ok(
            layerThought.content_changed_at > thoughtBase.content_changed_at,
            'content_changed_at ветвится в слое',
          );
          assert.ok(
            layerThought.actuality_changed_at > thoughtBase.actuality_changed_at,
            'actuality_changed_at ветвится в слое',
          );
          layerLink = dates(ndb, 'links', link.id, LAYER_A);
          assert.ok(
            layerLink.actuality_changed_at > linkBase.actuality_changed_at,
            'actuality_changed_at ребра ветвится в слое',
          );
          assert.equal(layerLink.content_changed_at, linkBase.content_changed_at);

          // Основа до слияния не изменилась.
          assert.deepEqual(dates(ndb, 'thoughts', a.id), thoughtBase);
          assert.deepEqual(dates(ndb, 'links', link.id), linkBase);
        } finally {
          ndb.useLayer(BASE_LAYER_ID);
        }

        mergeLayer(ndb, LAYER_A, undefined, USER);

        const mergedThought = dates(ndb, 'thoughts', a.id);
        assert.equal(
          mergedThought.content_changed_at,
          layerThought.content_changed_at,
          'content_changed_at перенесён слиянием',
        );
        assert.equal(
          mergedThought.actuality_changed_at,
          layerThought.actuality_changed_at,
          'actuality_changed_at перенесён слиянием',
        );
        assert.ok(mergedThought.content_changed_at > thoughtBase.content_changed_at);
        assert.ok(mergedThought.actuality_changed_at > thoughtBase.actuality_changed_at);

        // После слияния строки слоя уехали в основу — читаем основу.
        const mergedLink = dates(ndb, 'links', link.id);
        assert.equal(
          mergedLink.actuality_changed_at,
          layerLink.actuality_changed_at,
          'actuality_changed_at ребра перенесён слиянием',
        );
        assert.equal(mergedLink.content_changed_at, linkBase.content_changed_at);
      } finally {
        ndb.close();
      }
    });
  },
);
