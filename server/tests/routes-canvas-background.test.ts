/**
 * REST-проводка L3-предпочтения `canvas_background` (задача ad682693, 0.17.3):
 * `PUT /api/v1/networks/:id/preferences/canvas_background` валидирует значение
 * (422), хранит нормализованный объект для пары «пользователь × сеть» и
 * публикует `user-preference.updated` с audience=user.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { AnyRealtimeEvent } from '@etn/shared';

import {
  buildRestContext,
  closeRestContext,
  createPlainUser,
  createSecondAdminUser,
  nativeAvailable,
  type RestTestContext,
} from './rest-helpers.js';

const VALID = {
  variant: 'color',
  top: '#FF0000',
  middle: '#00FF00',
  bottom: '#0000FF',
  angle: 45,
};

describe(
  'preferences/canvas_background (0.17.3, задача ad682693)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    const put = async (
      ctx: RestTestContext,
      value: unknown,
      key = 'canvas_background',
      authKey = ctx.adminKey,
    ) =>
      ctx.app.inject({
        method: 'PUT',
        url: `/api/v1/networks/${ctx.networkId}/preferences/${key}`,
        headers: { authorization: `Bearer ${authKey}` },
        payload: { value },
      });

    const get = async (ctx: RestTestContext, authKey = ctx.adminKey) =>
      ctx.app.inject({
        method: 'GET',
        url: `/api/v1/networks/${ctx.networkId}/preferences`,
        headers: { authorization: `Bearer ${authKey}` },
      });

    const del = async (
      ctx: RestTestContext,
      key = 'canvas_background',
      authKey = ctx.adminKey,
    ) =>
      ctx.app.inject({
        method: 'DELETE',
        url: `/api/v1/networks/${ctx.networkId}/preferences/${key}`,
        headers: { authorization: `Bearer ${authKey}` },
      });

    it('принимает и нормализует значение, читает обратно и шлёт событие', async () => {
      const ctx = await buildRestContext();
      const events: AnyRealtimeEvent[] = [];
      const unsubscribe = ctx.app.pubsub.subscribe(ctx.networkId, (event) => {
        if (event.type === 'user-preference.updated') {
          events.push(event as unknown as AnyRealtimeEvent);
        }
      });
      try {
        const expected = { ...VALID, top: '#ff0000', middle: '#00ff00', bottom: '#0000ff' };
        const res = await put(ctx, VALID);
        assert.equal(res.statusCode, 200, res.body);
        assert.deepEqual(res.json().data, { key: 'canvas_background', value: expected });

        const list = await get(ctx);
        assert.equal(list.statusCode, 200);
        const prefs = list.json().data as Array<{ key: string; value: unknown }>;
        assert.deepEqual(
          prefs.find((p) => p.key === 'canvas_background')?.value,
          expected,
        );

        assert.equal(events.length, 1);
        assert.equal(events[0]?.audience, 'user');
        assert.deepEqual(events[0]?.data, { key: 'canvas_background', value: expected });
      } finally {
        unsubscribe();
        await closeRestContext(ctx);
      }
    });

    it('отклоняет недопустимое значение ответом 422 и не пишет его в БД', async () => {
      const ctx = await buildRestContext();
      try {
        const invalid: unknown[] = [
          null,
          'color',
          { ...VALID, variant: 'unknown' },
          { ...VALID, top: 'red' },
          { ...VALID, middle: '#abc' },
          { ...VALID, bottom: 123 },
          { ...VALID, angle: -91 },
          { ...VALID, angle: 91 },
          { ...VALID, angle: 45.5 },
          { ...VALID, angle: -0.25 },
          { ...VALID, angle: '45' },
          {},
        ];
        for (const value of invalid) {
          const res = await put(ctx, value);
          assert.equal(res.statusCode, 422, `значение ${JSON.stringify(value)}: ${res.body}`);
          assert.equal(res.json().error.code, 'VALIDATION_ERROR');
        }
        const list = await get(ctx);
        const prefs = list.json().data as Array<{ key: string; value: unknown }>;
        assert.equal(
          prefs.find((p) => p.key === 'canvas_background'),
          undefined,
          'отклонённые значения не должны сохраняться',
        );
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('изолирует пару «пользователь × сеть» и закрыт для не-участника', async () => {
      const ctx = await buildRestContext();
      const plain = createPlainUser(ctx);
      try {
        const strangerWrite = await put(ctx, VALID, 'canvas_background', plain.key);
        assert.equal(strangerWrite.statusCode, 403, strangerWrite.body);
        const strangerRead = await get(ctx, plain.key);
        assert.equal(strangerRead.statusCode, 403, strangerRead.body);

        // Второй пользователь с доступом к сети (глобальный админ — как и у
        // buildRestContext), у него своё значение настройки.
        const other = createSecondAdminUser(ctx);
        const adminValue = { ...VALID, top: '#111111', middle: '#222222', bottom: '#333333' };
        const otherValue = {
          ...VALID,
          variant: 'none',
          top: '#aaaaaa',
          middle: '#bbbbbb',
          bottom: '#cccccc',
          angle: 0,
        };
        assert.equal((await put(ctx, adminValue)).statusCode, 200);
        assert.equal((await put(ctx, otherValue, 'canvas_background', other.key)).statusCode, 200);

        const adminPrefs = (await get(ctx)).json().data as Array<{ key: string; value: unknown }>;
        const otherPrefs = (await get(ctx, other.key)).json().data as Array<{
          key: string;
          value: unknown;
        }>;
        assert.deepEqual(adminPrefs.find((p) => p.key === 'canvas_background')?.value, adminValue);
        assert.deepEqual(otherPrefs.find((p) => p.key === 'canvas_background')?.value, otherValue);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('другие ключи предпочтений не затронуты валидацией фона', async () => {
      const ctx = await buildRestContext();
      try {
        const res = await put(ctx, false, 'show_inactive');
        assert.equal(res.statusCode, 200, res.body);
        assert.deepEqual(res.json().data, { key: 'show_inactive', value: false });
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('DELETE удаляет ключ, идемпотентен, шлёт событие value null и отклоняет чужого', async () => {
      const ctx = await buildRestContext();
      const plain = createPlainUser(ctx);
      const events: AnyRealtimeEvent[] = [];
      const unsubscribe = ctx.app.pubsub.subscribe(ctx.networkId, (event) => {
        if (event.type === 'user-preference.updated') {
          events.push(event as unknown as AnyRealtimeEvent);
        }
      });
      try {
        assert.equal((await put(ctx, VALID)).statusCode, 200);
        assert.equal((await del(ctx, 'canvas_background', plain.key)).statusCode, 403);
        assert.equal((await del(ctx, 'unknown_key')).statusCode, 422);

        const first = await del(ctx);
        assert.equal(first.statusCode, 204, first.body);
        const list = await get(ctx);
        const prefs = list.json().data as Array<{ key: string; value: unknown }>;
        assert.equal(prefs.find((p) => p.key === 'canvas_background'), undefined);
        assert.equal(events.length, 2, 'PUT + DELETE');
        const last = events.at(-1);
        assert.equal(last?.audience, 'user');
        assert.deepEqual(last?.data, { key: 'canvas_background', value: null });

        const second = await del(ctx);
        assert.equal(second.statusCode, 204, 'повторное удаление идемпотентно');
        assert.equal(events.length, 2, 'повторное удаление без строки не шлёт событие');
      } finally {
        unsubscribe();
        await closeRestContext(ctx);
      }
    });
  },
);
