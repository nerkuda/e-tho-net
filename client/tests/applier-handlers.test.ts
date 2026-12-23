/**
 * Unit tests for the realtime applier (task G8) and the IPC handler factory
 * (task G7). Pure TS — no Electron runtime required.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { REALTIME_EVENT_TYPES } from '@etn/shared';
import type { AnyRealtimeEvent, Thought, Link } from '@etn/shared';

import {
  RealtimeState,
  applyRealtimeEvent,
  isDataChangingEvent,
  type ApplierHooks,
} from '../src/main/realtime/applier.js';
import { createHandlers, type HandlerDeps } from '../src/main/ipc/handlers.js';
import type { IpcCallContext } from '../src/main/ipc/contract.js';

/** Контекст вызова IPC-обработчика (требование ebed4980) для прямых вызовов. */
function noopContext(): IpcCallContext {
  return { signal: new AbortController().signal };
}

/** Build a minimal thought record for cache assertions. */
function thought(id: string, title: string, version = 1): Thought {
  return {
    id,
    title,
    type_id: null,
    icon: null,
    icon_kind: 'emoji',
    icon_attachment_id: null,
    active: true,
    is_protected: false,
    is_root: false,
    marked_for_deletion: false,
    marked_for_deletion_at: null,
    marked_for_deletion_by: null,
    fg_color: null,
    bg_color: null,
    font_bold: false,
    font_italic: false,
    font_underline: false,
    font_strike: false,
    synonyms: [],
    version,
    created_at: '2026-08-13T00:00:00.000Z',
    created_by: 'u1',
    updated_at: '2026-08-13T00:00:00.000Z',
    updated_by: 'u1',
  };
}

function link(id: string, source: string, target: string): Link {
  return {
    id,
    source_id: source,
    target_id: target,
    type_id: null,
    color: null,
    style: null,
    width: null,
    active: true,
    marked_for_deletion: false,
    marked_for_deletion_at: null,
    marked_for_deletion_by: null,
    version: 1,
    created_at: '2026-08-13T00:00:00.000Z',
    created_by: 'u1',
    updated_at: '2026-08-13T00:00:00.000Z',
    updated_by: 'u1',
  };
}

/** Base event envelope factory. */
function envelope(type: string, data: unknown, actorClientId = 'other-client'): AnyRealtimeEvent {
  return {
    type,
    seq: 1,
    ts: '2026-08-13T00:00:00.000Z',
    actor: { user_id: 'u2', client_id: actorClientId },
    network_id: 'net-1',
    audience: 'network',
    data,
  } as AnyRealtimeEvent;
}

function makeHooks(overrides: Partial<ApplierHooks> = {}): ApplierHooks {
  return {
    getCurrentUserId: () => 'u1',
    removeFromFocusHistoryEverywhere: () => {},
    getCurrentFocusId: () => null,
    ...overrides,
  };
}

describe('Realtime applier (G8)', () => {
  it('B1: forwards the author’s own event too (no echo suppression)', () => {
    const state = new RealtimeState();
    const result = applyRealtimeEvent(
      state,
      makeHooks(),
      envelope('thought.created', { thought: thought('t1', 'T') }, 'my-client'),
    );
    assert.equal(result.applied, true);
    assert.equal(state.getThought('t1')?.title, 'T');
  });

  it('applies thought.created into the cache', () => {
    const state = new RealtimeState();
    const result = applyRealtimeEvent(
      state,
      makeHooks(),
      envelope('thought.created', { thought: thought('t1', 'T') }),
    );
    assert.equal(result.applied, true);
    assert.equal(state.getThought('t1')?.title, 'T');
  });

  it('ignores stale thought.updated versions', () => {
    const state = new RealtimeState();
    state.setThought(thought('t1', 'Old', 5));
    const result = applyRealtimeEvent(
      state,
      makeHooks(),
      envelope('thought.updated', { id: 't1', changes: { title: 'New' }, version: 3 }),
    );
    assert.equal(result.applied, false);
    assert.equal(state.getThought('t1')?.title, 'Old');
  });

  it('merges newer thought.updated versions', () => {
    const state = new RealtimeState();
    state.setThought(thought('t1', 'Old', 5));
    applyRealtimeEvent(
      state,
      makeHooks(),
      envelope('thought.updated', { id: 't1', changes: { title: 'New' }, version: 6 }),
    );
    assert.equal(state.getThought('t1')?.title, 'New');
    assert.equal(state.getThought('t1')?.version, 6);
  });

  it('thought.updated несёт updated_at/updated_at_ms/updated_by в кэш (046cd76a)', () => {
    const state = new RealtimeState();
    state.setThought(thought('t1', 'Old', 5));
    applyRealtimeEvent(
      state,
      makeHooks(),
      envelope('thought.updated', {
        id: 't1',
        changes: { title: 'New' },
        version: 6,
        updated_at: '2026-12-20T06:00:00.000Z',
        updated_at_ms: 1797746400000,
        updated_by: 'u2',
      }),
    );
    const cached = state.getThought('t1');
    assert.equal(cached?.title, 'New');
    assert.equal(cached?.updated_at, '2026-12-20T06:00:00.000Z', 'updated_at в кэш main');
    assert.equal(cached?.updated_at_ms, 1797746400000, 'updated_at_ms в кэш main');
    assert.equal(cached?.updated_by, 'u2', 'updated_by в кэш main');
  });

  it('link.updated несёт updated_at/updated_at_ms/updated_by в кэш (046cd76a)', () => {
    const state = new RealtimeState();
    state.setLink(link('l1', 'a', 'b'));
    applyRealtimeEvent(
      state,
      makeHooks(),
      envelope('link.updated', {
        id: 'l1',
        changes: { active: false },
        version: 2,
        updated_at: '2026-12-20T06:00:01.000Z',
        updated_at_ms: 1797746401000,
        updated_by: 'u2',
      }),
    );
    const cached = state.getLink('l1');
    assert.equal(cached?.active, false);
    assert.equal(cached?.updated_at, '2026-12-20T06:00:01.000Z', 'updated_at связи в кэш main');
    assert.equal(cached?.updated_at_ms, 1797746401000, 'updated_at_ms связи в кэш main');
    assert.equal(cached?.updated_by, 'u2', 'updated_by связи в кэш main');
  });

  it('thought.updated без полей авторства сохраняет прежние значения в кэше (старый сервер)', () => {
    const state = new RealtimeState();
    state.setThought(thought('t1', 'Old', 5));
    applyRealtimeEvent(
      state,
      makeHooks(),
      envelope('thought.updated', { id: 't1', changes: { title: 'Legacy' }, version: 6 }),
    );
    const cached = state.getThought('t1');
    assert.equal(cached?.title, 'Legacy');
    assert.equal(cached?.updated_at, '2026-08-13T00:00:00.000Z');
    assert.equal(cached?.updated_by, 'u1');
  });

  it('reports focus-lost when the deleted thought was focused', () => {
    const state = new RealtimeState();
    state.setThought(thought('t1', 'Focused'));
    let historyCleanups = 0;
    const result = applyRealtimeEvent(
      state,
      makeHooks({
        getCurrentFocusId: (nid) => (nid === 'net-1' ? 't1' : null),
        removeFromFocusHistoryEverywhere: () => {
          historyCleanups++;
        },
      }),
      envelope('thought.deleted', { id: 't1' }),
    );
    assert.equal(result.effect, 'focus-lost');
    assert.equal(historyCleanups, 1);
    assert.equal(state.getThought('t1'), null);
  });

  it('own-client thought.deleted prunes the cache AND the focus history (B1)', () => {
    // B1: the author receives its own delete now — both the cache eviction and
    // the focus-history prune must run.
    const state = new RealtimeState();
    state.setThought(thought('t1', 'Mine'));
    let historyCleanups = 0;
    const result = applyRealtimeEvent(
      state,
      makeHooks({
        removeFromFocusHistoryEverywhere: () => {
          historyCleanups++;
        },
      }),
      envelope('thought.deleted', { id: 't1' }, 'my-client'),
    );
    assert.equal(result.applied, true);
    assert.equal(state.getThought('t1'), null);
    assert.equal(historyCleanups, 1);
  });

  it('reports network-lost on self member.removed', () => {
    const state = new RealtimeState();
    const result = applyRealtimeEvent(
      state,
      makeHooks(),
      envelope('member.removed', { user_id: 'u1' }),
    );
    assert.equal(result.effect, 'network-lost');
  });

  it('tracks links through create/update/delete', () => {
    const state = new RealtimeState();
    applyRealtimeEvent(
      state,
      makeHooks(),
      envelope('link.created', { link: link('l1', 'a', 'b') }),
    );
    assert.equal(state.getLink('l1')?.source_id, 'a');
    applyRealtimeEvent(
      state,
      makeHooks(),
      envelope('link.updated', { id: 'l1', changes: { active: false }, version: 2 }),
    );
    assert.equal(state.getLink('l1')?.active, false);
    applyRealtimeEvent(state, makeHooks(), envelope('link.deleted', { id: 'l1' }));
    assert.equal(state.getLink('l1'), null);
  });
});

describe('граница чтения: какие realtime-события меняют данные (da7bbb53)', () => {
  it('данные меняют: значения свойств, мысль, связи, определения', () => {
    const dataChanging = [
      'property-value.set',
      'property-value.deleted',
      'thought.created',
      'thought.updated',
      'thought.deleted',
      'thought.reordered',
      'link.created',
      'link.updated',
      'link.deleted',
      'property-definition.updated',
    ] as const;
    for (const type of dataChanging) {
      assert.equal(isDataChangingEvent(type), true, `событие ${type} обязано двигать эпоху чтения`);
    }
  });

  it('эфемерные presence.* и edit.* эпоху не двигают', () => {
    const ephemeral = [
      'presence.joined',
      'presence.left',
      'presence.focus_changed',
      'edit.acquired',
      'edit.released',
      'edit.cleared',
    ] as const;
    for (const type of ephemeral) {
      assert.equal(isDataChangingEvent(type), false, `событие ${type} не должно двигать эпоху`);
    }
  });

  it('каталог классифицирован полностью: не-данные — ровно presence.* и edit.*', () => {
    for (const type of REALTIME_EVENT_TYPES) {
      assert.equal(
        isDataChangingEvent(type),
        !/^(?:presence|edit)\./.test(type),
        `новый тип события ${type} требует явного решения в isDataChangingEvent`,
      );
    }
  });
});

describe('IPC handler factory (G7)', () => {
  it('routes thoughts.create args to the REST client', async () => {
    let captured: unknown = null;
    const fakeRest = {
      createThought: async (_nid: string, input: unknown) => {
        captured = input;
        return { id: 't1' };
      },
    };
    const deps = {
      getRest: () => fakeRest as never,
    } as unknown as HandlerDeps;

    const handlers = createHandlers(deps);
    const handler = handlers.get('thoughts.create');
    assert.ok(handler);
    const result = await handler(['net-1', { title: 'Hello' }], noopContext());
    assert.deepEqual(captured, { title: 'Hello' });
    assert.deepEqual(result, { id: 't1' });
  });

  it('throws a clear error when called before connect', async () => {
    const deps = { getRest: () => null } as unknown as HandlerDeps;
    const handlers = createHandlers(deps);
    await assert.rejects(async () => {
      await handlers.get('thoughts.get')!(['net-1', 't1'], noopContext());
    }, /Not connected/);
  });

  it('unknown method is rejected by the registry (handler map miss)', () => {
    const deps = { getRest: () => null } as unknown as HandlerDeps;
    const handlers = createHandlers(deps);
    assert.equal(handlers.has('does.not.exist'), false);
  });
});

/** Заглушка главного окна: запоминает цвета фона, умеет «быть уничтоженной». */
function windowStub(options: { destroyed?: boolean } = {}): {
  colors: string[];
  win: { isDestroyed: () => boolean; setBackgroundColor: (color: string) => void };
} {
  const colors: string[] = [];
  return {
    colors,
    win: {
      isDestroyed: () => options.destroyed === true,
      setBackgroundColor: (color: string) => {
        colors.push(color);
      },
    },
  };
}

describe('IPC system.setWindowBackground (0e4a52cd)', () => {
  it('красит фон окна валидным #rrggbb', async () => {
    const stub = windowStub();
    const handlers = createHandlers({
      getWindow: () => stub.win as never,
    } as unknown as HandlerDeps);
    const result = await handlers.get('system.setWindowBackground')!(
      ['#0e1116'],
      noopContext(),
    );
    assert.equal(result, undefined);
    assert.deepEqual(stub.colors, ['#0e1116'], 'фон окна — цвет применённой темы');
  });

  it('отклоняет не-hex цвет канонической ошибкой VALIDATION_ERROR', async () => {
    const stub = windowStub();
    const handlers = createHandlers({
      getWindow: () => stub.win as never,
    } as unknown as HandlerDeps);
    for (const bad of ['dark', '#0e111', '', 'rgb(14, 17, 22)']) {
      await assert.rejects(
        async () =>
          await handlers.get('system.setWindowBackground')!([bad], noopContext()),
        (err: unknown) => (err as { code?: string }).code === 'VALIDATION_ERROR',
        `«${bad}» обязан быть отвергнут`,
      );
    }
    assert.deepEqual(stub.colors, [], 'невалидный цвет не применяется');
  });

  it('окна ещё нет — вызов безопасен (ранний старт renderer)', async () => {
    const handlers = createHandlers({ getWindow: () => null } as unknown as HandlerDeps);
    await handlers.get('system.setWindowBackground')!(['#eef0f4'], noopContext());
  });

  it('окно уничтожено — цвет не применяется, исключения нет', async () => {
    const stub = windowStub({ destroyed: true });
    const handlers = createHandlers({
      getWindow: () => stub.win as never,
    } as unknown as HandlerDeps);
    await handlers.get('system.setWindowBackground')!(['#eef0f4'], noopContext());
    assert.deepEqual(stub.colors, []);
  });
});
