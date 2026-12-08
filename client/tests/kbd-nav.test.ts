/**
 * Unit tests for the spatial candidate picker of the canvas keyboard
 * navigation (client/src/renderer/canvas/kbd-nav.ts, 08-ui-spec.md §2.9).
 * Pure geometry — no DOM required.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  pickSpatialCandidate,
  pageZoneCandidates,
  reorderCursor,
  type CloudBox,
} from '../src/renderer/canvas/kbd-nav.js';
import { UI_KEYMAP_ACTION_DEFS } from '../src/renderer/lib/action-registry.js';

function box(id: string, x: number, y: number, w = 100, h = 60): CloudBox {
  return { id, x, y, w, h };
}

describe('pickSpatialCandidate', () => {
  it('picks the cloud straight below over a diagonally closer one', () => {
    const current = box('cur', 200, 200);
    const straight = box('below', 200, 300); // dx=0, dy=100
    const diagonal = box('diag', 230, 260); // dx=30, dy=60 — closer forward
    const next = pickSpatialCandidate([straight, diagonal], current, 0, 1);
    assert.equal(next?.id, 'below');
  });

  it('moves left and right between columns', () => {
    const left = box('left', 0, 100);
    const right = box('right', 220, 100);
    assert.equal(pickSpatialCandidate([right], left, 1, 0)?.id, 'right');
    assert.equal(pickSpatialCandidate([left], right, -1, 0)?.id, 'left');
  });

  it('prefers the smaller lateral offset among forward candidates', () => {
    const current = box('cur', 200, 200);
    const nearAxis = box('near', 210, 300); // lateral 10
    const farAxis = box('far', 320, 280); // lateral 120 — closer forward though
    const next = pickSpatialCandidate([nearAxis, farAxis], current, 0, 1);
    assert.equal(next?.id, 'near');
  });

  it('returns null when nothing lies in the direction', () => {
    const current = box('cur', 200, 200);
    const other = box('other', 200, 100); // above
    assert.equal(pickSpatialCandidate([other], current, 0, 1), null); // asked down
    assert.equal(pickSpatialCandidate([], current, 0, -1), null);
  });

  it('never returns the current cloud itself', () => {
    const current = box('cur', 200, 200);
    const sameSpot = box('cur', 200, 200);
    assert.equal(pickSpatialCandidate([sameSpot], current, 0, 1), null);
  });
});

describe('pageZoneCandidates (PgUp/PgDn карты, требование 1008cd8f)', () => {
  it('идёт от текущей зоны к краю в порядке обхода, без закольцовки', () => {
    assert.deepEqual(pageZoneCandidates('parents', 1), ['siblings', 'children']);
    assert.deepEqual(pageZoneCandidates('siblings', 1), ['children']);
    assert.deepEqual(pageZoneCandidates('children', 1), []);
    assert.deepEqual(pageZoneCandidates('children', -1), ['siblings', 'parents']);
    assert.deepEqual(pageZoneCandidates('parents', -1), []);
  });

  it('без зоны-якоря отсчитывает от края по направлению', () => {
    assert.deepEqual(pageZoneCandidates(null, 1), ['parents', 'siblings', 'children']);
    assert.deepEqual(pageZoneCandidates(null, -1), ['children', 'siblings', 'parents']);
    // Фокусное облачко вне зон — тот же край.
    assert.deepEqual(pageZoneCandidates('focus', 1), ['parents', 'siblings', 'children']);
    assert.deepEqual(pageZoneCandidates('focus', -1), ['children', 'siblings', 'parents']);
  });
});

describe('перестановка мысли в зоне — Alt+↑/↓ (требование b6d8edc7, ошибка 6c93e893, задача 921ddb1c)', () => {
  /** Умолчания записей перестановки: id → сочетания. */
  const reorderChords = new Map(
    UI_KEYMAP_ACTION_DEFS.filter((def) => def.id.startsWith('canvas.reorder')).map((def) => [
      def.id,
      [...(def.defaultChords ?? [])],
    ]),
  );

  it('перестановка объявлена только на Alt+↑/↓, без OS-двойников', () => {
    assert.deepEqual([...reorderChords.keys()].sort(), [
      'canvas.reorderNext',
      'canvas.reorderPrev',
    ]);
    assert.deepEqual(reorderChords.get('canvas.reorderPrev'), ['Alt+ArrowUp']);
    assert.deepEqual(reorderChords.get('canvas.reorderNext'), ['Alt+ArrowDown']);
  });

  it('прежнее Ctrl+Shift+↑/↓ убрано без алиаса, горизонтальные стрелки свободны', () => {
    const chords = [...reorderChords]
      .flatMap(([id, list]) => list.map((chord) => ({ id, chord })));
    assert.deepEqual(
      chords.filter(({ chord }) => /Ctrl|Meta|Shift/.test(chord)),
      [],
      'старое сочетание и мета-двойники не остались алиасом',
    );
    assert.deepEqual(
      chords.filter(({ chord }) => /Arrow(Left|Right)/.test(chord)),
      [],
      'горизонтальные стрелки порядка не меняют',
    );
  });
});

describe('очередь шагов автоповтора перестановки — Alt+↑/↓ (задача 921ddb1c, круг 3)', () => {
  /** Даёт отработать микрозадачам и хвостам setImmediate. */
  const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

  /**
   * Запись придерживается до команды теста — модель сетевой задержки, которой
   * нет у быстрого локального стенда. Шаг читает порядок при старте и меняет его
   * только после «ответа сервера»: без сериализации второй шаг читает устаревший
   * порядок и пишет тот же результат (одна позиция вместо двух).
   */
  it('два шага подряд: второй ждёт подтверждения первого, итог — две позиции', async () => {
    let order = ['a', 'b', 'c'];
    const pendingWrites: Array<() => void> = [];
    const step = async (delta: -1 | 1): Promise<void> => {
      const idx = order.indexOf('c');
      const target = idx + delta;
      if (idx === -1 || target < 0 || target >= order.length) return;
      const next = order.slice();
      next[idx] = order[target] as string;
      next[target] = order[idx] as string;
      await new Promise<void>((resolve) => {
        pendingWrites.push(() => {
          order = next;
          resolve();
        });
      });
    };

    const first = reorderCursor(-1, step);
    const second = reorderCursor(-1, step);
    await flush();
    assert.equal(
      pendingWrites.length,
      1,
      'второй шаг НЕ читает порядок, пока запись первого не подтверждена',
    );
    const releaseFirst = pendingWrites.shift();
    assert.ok(releaseFirst, 'первая запись в полёте');
    releaseFirst();
    await flush();
    assert.deepEqual(order, ['a', 'c', 'b'], 'первый шаг применён');
    const releaseSecond = pendingWrites.shift();
    assert.ok(releaseSecond, 'второй шаг стартовал после подтверждения первого');
    releaseSecond();
    await Promise.all([first, second]);
    assert.deepEqual(order, ['c', 'a', 'b'], 'два нажатия — две позиции, шаг не потерян');
  });

  it('сбой записи не заклинивает очередь: следующий шаг выполняется', { timeout: 2000 }, async () => {
    const calls: Array<-1 | 1> = [];
    const step = async (delta: -1 | 1): Promise<void> => {
      calls.push(delta);
      if (calls.length === 1) throw new Error('write failed');
    };

    const first = reorderCursor(-1, step);
    await assert.rejects(first, /write failed/);
    const second = reorderCursor(1, step);
    await second;
    assert.deepEqual(calls, [-1, 1], 'после сбоя очередь продолжает работать');
  });
});
