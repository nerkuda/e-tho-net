/**
 * Ошибка e1b5daa0: снапшот копирования мысли без типа не должен терять её
 * свойства. `resolvePropertyKeys` для `type_id === null` возвращал пустую
 * Map — `getProperties` молча пропускал все значения.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

function shimDom(): void {
  (globalThis as any).HTMLElement = class {};
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    body: new ShimElement('body'),
    documentElement: { style: {} },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => undefined,
    querySelector: () => null,
    querySelectorAll: () => [],
    activeElement: null,
  };
  const win = ((globalThis as any).window ?? ((globalThis as any).window = {})) as Record<string, unknown>;
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.dispatchEvent = () => undefined;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
}

function untypedThought(id: string): any {
  return {
    id,
    title: `Мысль ${id}`,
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
    font_bold: null,
    font_italic: null,
    font_underline: null,
    font_strike: null,
    synonyms: [],
    version: 1,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  };
}

interface StubOptions {
  /** Имя свойства в DTO значения (может отличаться от имени реестра). */
  dtoPropertyName?: string;
  /** Имя свойства в реестре сети. */
  registryName?: string;
  /** `error` — реестр недоступен (промис отклоняется). */
  registry?: 'ok' | 'error';
}

function stubEtn(opts: StubOptions = {}): void {
  const dtoPropertyName = opts.dtoPropertyName ?? 'Заметка';
  const registryName = opts.registryName ?? 'Заметка';
  const win = (globalThis as any).window;
  win.etn = {
    thoughts: { get: async (_networkId: string, id: string) => untypedThought(id) },
    comments: { list: async () => [] },
    properties: {
      get: async () => [
        {
          id: 'pv1',
          owner_type: 'thought',
          owner_id: 't1',
          property_id: 'p1',
          outside_type: true,
          property_name: dtoPropertyName,
          value_type: 'text',
          value: 'значение',
          updated_at: '2026-01-01T00:00:00.000Z',
        },
      ],
    },
    attachments: { list: async () => [] },
    links: { listByThought: async () => null },
    types: { listTypeProperties: async () => [] },
    propertyRegistry: {
      list: async () => {
        if (opts.registry === 'error') throw new Error('реестр свойств недоступен');
        return [
          {
            id: 'p1',
            name: registryName,
            value_type: 'text',
            config: null,
            description: null,
            created_at: '2026-01-01T00:00:00.000Z',
            updated_at: '2026-01-01T00:00:00.000Z',
          },
        ];
      },
    },
  };
}

describe(
  'снапшот копирования мысли без типа сохраняет свойства (e1b5daa0)',
  () => {
    it('makeSelectionSnapshotDeps отдаёт свойства мысли без типа', async () => {
      shimDom();
      stubEtn();
      const { makeSelectionSnapshotDeps } = await import(
        '../src/renderer/selection/selection.js'
      );
      const deps = makeSelectionSnapshotDeps('net-audit');
      assert.deepEqual(await deps.getProperties('t1'), { Заметка: 'значение' });
    });

    it('makeSnapshotDeps контекстного меню отдаёт свойства мысли без типа', async () => {
      shimDom();
      stubEtn();
      const { makeSnapshotDeps } = await import(
        '../src/renderer/canvas/context-menu.js'
      );
      const deps = makeSnapshotDeps('net-audit');
      assert.deepEqual(await deps.getProperties('t1'), { Заметка: 'значение' });
    });

    it('selection: ключ мысли без типа берётся из реестра, а не из имени DTO', async () => {
      shimDom();
      stubEtn({ dtoPropertyName: 'Имя из DTO', registryName: 'Имя из реестра' });
      const { makeSelectionSnapshotDeps } = await import(
        '../src/renderer/selection/selection.js'
      );
      const deps = makeSelectionSnapshotDeps('net-audit');
      assert.deepEqual(await deps.getProperties('t1'), { 'Имя из реестра': 'значение' });
    });

    it('context-menu: ключ мысли без типа берётся из реестра, а не из имени DTO', async () => {
      shimDom();
      stubEtn({ dtoPropertyName: 'Имя из DTO', registryName: 'Имя из реестра' });
      const { makeSnapshotDeps } = await import(
        '../src/renderer/canvas/context-menu.js'
      );
      const deps = makeSnapshotDeps('net-audit');
      assert.deepEqual(await deps.getProperties('t1'), { 'Имя из реестра': 'значение' });
    });

    it('selection: при ошибке реестра ключ берётся из property_name значения', async () => {
      shimDom();
      stubEtn({ dtoPropertyName: 'Запасное имя из DTO', registry: 'error' });
      const { makeSelectionSnapshotDeps } = await import(
        '../src/renderer/selection/selection.js'
      );
      const deps = makeSelectionSnapshotDeps('net-audit');
      assert.deepEqual(await deps.getProperties('t1'), { 'Запасное имя из DTO': 'значение' });
    });

    it('context-menu: при ошибке реестра ключ берётся из property_name значения', async () => {
      shimDom();
      stubEtn({ dtoPropertyName: 'Запасное имя из DTO', registry: 'error' });
      const { makeSnapshotDeps } = await import(
        '../src/renderer/canvas/context-menu.js'
      );
      const deps = makeSnapshotDeps('net-audit');
      assert.deepEqual(await deps.getProperties('t1'), { 'Запасное имя из DTO': 'значение' });
    });
  },
);
