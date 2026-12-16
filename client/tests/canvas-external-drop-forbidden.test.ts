/**
 * Регресс ошибки 86939577: «Перетаскивание файлов и ссылок: запрещённая зона
 * верх-право не помечает запрет и не отменяет drop».
 *
 * Внешние drop-цели холста подключаются ОДНОЙ проводкой
 * (`wireZoneExternalDrops`): зоны родителей и потомков принимают файл/ссылку и
 * создают мысль со вложением, зона соседей (верх-право) — запрещённая цель
 * сценария 05ceb0ca: dragover не отменяется (системный курсор «запрещено»,
 * `dropEffect = 'none'`), зона помечается классом `drop-forbidden`, drop ничего
 * не создаёт.
 *
 * Тест ведёт настоящую проводку через шим-DOM: события `dragover`/`drop`
 * шлются на зоны, результат проверяется по вызовам мокнутого `window.etn` и по
 * классам зон (`drag-over`/`drop-forbidden` — из styles/canvas.css).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';

/** Созданные мысли (аргументы `thoughts.create`). */
const created: Array<{ networkId: string; input: any }> = [];
/** Добавленные вложения (аргументы `attachments.add`). */
const attachments: any[] = [];

(globalThis as any).document = {
  createElement: (tag: string) => new ShimElement(tag),
  createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
  documentElement: new ShimElement('html'),
  body: new ShimElement('body'),
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  dispatchEvent: () => true,
  querySelector: () => null,
  getElementById: () => null,
};
(globalThis as any).window = {
  innerWidth: 1200,
  innerHeight: 800,
  // Обновление холста после drop в тесте не запускаем: `scheduleRefresh`
  // дебаунсит перечитывание через window.setTimeout.
  setTimeout: () => 1,
  clearTimeout: () => undefined,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  etn: {
    thoughts: {
      create: async (networkId: string, input: any) => {
        created.push({ networkId, input });
        return { id: `new-${created.length}`, title: input.title, version: 1 };
      },
      update: async () => {
        throw new Error('обновление мысли без обогащённого заголовка не ожидается');
      },
    },
    attachments: {
      add: async (_networkId: string, _ownerType: string, _ownerId: string, input: any) => {
        attachments.push(input);
        // Заголовок/иконку сервер не обогатил — патч мысли не нужен.
        return { title: null, icon: null };
      },
    },
  },
};

const { wireZoneExternalDrops } = await import('../src/renderer/canvas/add-dialog.js');
const { store } = await import('../src/renderer/state.js');

/** Комплект зон холста: верх-лево, верх-право и низ. */
function mountedZones(): Record<'parents' | 'siblings' | 'children', ShimElement> {
  return {
    parents: new ShimElement('div', 'zone zone-parents'),
    siblings: new ShimElement('div', 'zone zone-siblings'),
    children: new ShimElement('div', 'zone zone-children'),
  };
}

/** Проводка шим-зон: продукт типизирован на настоящий `HTMLElement`. */
function wire(zones: Record<'parents' | 'siblings' | 'children', ShimElement>): void {
  wireZoneExternalDrops(
    zones as unknown as Record<'parents' | 'siblings' | 'children', HTMLElement>,
  );
}

interface FakeDragEvent {
  defaultPrevented: boolean;
  preventDefault(): void;
  stopPropagation(): void;
  dataTransfer: {
    dropEffect: string;
    effectAllowed: string;
    files: unknown[];
    types: string[];
    getData(format: string): string;
  };
}

/** Синтетическое событие HTML5-перетаскивания с внешним содержимым. */
function externalDrag(init: { urls?: string; files?: unknown[] } = {}): FakeDragEvent {
  const urls = init.urls ?? '';
  const event: FakeDragEvent = {
    defaultPrevented: false,
    preventDefault(): void {
      event.defaultPrevented = true;
    },
    stopPropagation(): void {},
    dataTransfer: {
      dropEffect: 'copy',
      effectAllowed: 'all',
      files: init.files ?? [],
      types: ['text/uri-list', 'text/plain'],
      getData: (format: string) => (format === 'text/uri-list' ? urls : ''),
    },
  };
  return event;
}

/** Даёт отработать `handleExternalDrop` (async-цикл по url/файлам). */
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  created.length = 0;
  attachments.length = 0;
  store.update({
    networkId: 'n1',
    focus: { focused: { id: 'focus-1', title: 'Фокус' } } as any,
  });
});

describe('внешний drop на запрещённую зону соседей (ошибка 86939577)', () => {
  it('dragover помечает запрет, не отменяет событие и гасит dropEffect', () => {
    const zones = mountedZones();
    wire(zones);

    const over = externalDrag({ urls: 'https://example.com' });
    zones.siblings.emit('dragover', over);

    assert.equal(over.defaultPrevented, false, 'dragover не отменяется — курсор «запрещено»');
    assert.equal(over.dataTransfer.dropEffect, 'none', 'эффект drop — none');
    assert.equal(zones.siblings.classList.contains('drop-forbidden'), true, 'зона помечена запретом');
    assert.equal(zones.siblings.classList.contains('drag-over'), false);
  });

  it('drop на запрещённой зоне ничего не создаёт и снимает пометку', async () => {
    const zones = mountedZones();
    wire(zones);

    const over = externalDrag({ urls: 'https://example.com' });
    zones.siblings.emit('dragover', over);
    const drop = externalDrag({ urls: 'https://example.com' });
    zones.siblings.emit('drop', drop);
    await flush();

    assert.equal(created.length, 0, 'мысль не создана');
    assert.equal(attachments.length, 0, 'вложение не создано');
    assert.equal(zones.siblings.classList.contains('drop-forbidden'), false, 'пометка снята после drop');
  });

  it('dragleave снимает пометку запрета', () => {
    const zones = mountedZones();
    wire(zones);

    zones.siblings.emit('dragover', externalDrag({ urls: 'https://example.com' }));
    zones.siblings.emit('dragleave', {});

    assert.equal(zones.siblings.classList.contains('drop-forbidden'), false);
  });
});

describe('разрешённые зоны внешнего drop продолжают работать (ошибка 86939577)', () => {
  it('зона родителей принимает ссылку и создаёт родительскую мысль', async () => {
    const zones = mountedZones();
    wire(zones);

    const over = externalDrag({ urls: 'https://example.com/page' });
    zones.parents.emit('dragover', over);
    assert.equal(over.defaultPrevented, true, 'drop разрешён');
    assert.equal(zones.parents.classList.contains('drag-over'), true);

    zones.parents.emit('drop', externalDrag({ urls: 'https://example.com/page' }));
    await flush();

    assert.equal(created.length, 1, 'создана одна мысль');
    assert.equal(created[0]!.networkId, 'n1');
    assert.deepEqual(created[0]!.input.create_link, {
      // Новая мысль — родитель фокуса: цель (фокус) для неё ребёнок.
      direction: 'child',
      target_thought_id: 'focus-1',
    });
    assert.deepEqual(attachments[0], {
      kind: 'url',
      url: 'https://example.com/page',
      title: null,
    });
    assert.equal(zones.parents.classList.contains('drag-over'), false, 'пометка снята после drop');
  });

  it('зона потомков принимает файл и создаёт дочернюю мысль', async () => {
    const zones = mountedZones();
    wire(zones);

    const file = { name: 'заметка.txt', path: 'C:/tmp/заметка.txt', size: 3, type: 'text/plain' };
    zones.children.emit('dragover', externalDrag({ files: [file] }));
    assert.equal(zones.children.classList.contains('drag-over'), true);

    zones.children.emit('drop', externalDrag({ files: [file] }));
    await flush();

    assert.equal(created.length, 1, 'создана одна мысль');
    assert.deepEqual(created[0]!.input.create_link, {
      // Новая мысль — потомок фокуса: цель (фокус) для неё родитель.
      direction: 'parent',
      target_thought_id: 'focus-1',
    });
    assert.deepEqual(attachments[0], {
      kind: 'file',
      file_path: 'C:/tmp/заметка.txt',
      file_size: 3,
      mime_type: 'text/plain',
      title: 'заметка.txt',
    });
  });

  it('запрещённая зона не влияет на соседние: после неё родители принимают drop', async () => {
    const zones = mountedZones();
    wire(zones);

    zones.siblings.emit('dragover', externalDrag({ urls: 'https://example.com' }));
    const drop = externalDrag({ urls: 'https://example.com/ok' });
    zones.parents.emit('drop', drop);
    await flush();

    assert.equal(drop.defaultPrevented, true);
    assert.equal(created.length, 1);
    assert.equal(created[0]!.input.title, 'https://example.com/ok');
  });
});
