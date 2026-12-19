/**
 * Предел описания 600 со счётчиком в диалогах создания сети (задача 8c188b36,
 * требование 8756d54d «Диалог создания сети ограничивает описание 600 знаками
 * со счётчиком», элемент интерфейса 08645569).
 *
 * Что проверяем на НАСТОЯЩИХ диалогах под общим DOM-шимом (jsdom в проекте нет):
 *  - экран управления сетями (`showCreateNetworkDialog`) и пикер (`mountPicker`):
 *    вставка 700 знаков обрезается до 600, счётчик показывает `600/600`;
 *  - предел — по кодовым точкам Unicode: суррогатная пара считается одним
 *    знаком и не режется посередине;
 *  - пустое описание клиент отправляет `undefined` (сервер нормализует в
 *    `null` — сквозной тест REST `server/tests/routes-networks.test.ts`);
 *  - «Создать» доступна при заполненном названии; после успеха созданная сеть
 *    сразу открывается (запись в контракт `etn.networks.open` — заглушка
 *    обрывает тяжёлую загрузку рабочего пространства);
 *  - ошибка сервера — строкой в панели кнопок, диалог остаётся открытым.
 *
 * Подтверждение закрытия при несохранённых изменениях удерживает сторож
 * `guard-editor-dirty-close.test.ts` (оба диалога в `EDITOR_SPECS`).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { ShimElement as ShimEl } from './dom-shim.js';

// ---------------------------------------------------------------------------
// DOM-шим: диалог → поля → футер, пикер → кнопка «Создать сеть».
// ---------------------------------------------------------------------------

function shimDom(): void {
  const doc: any = {
    createElement: (tag: string) => new ShimEl(tag),
    createElementNS: (_ns: string, tag: string) => new ShimEl(tag),
    body: new ShimEl('body'),
    documentElement: new ShimEl('html'),
    head: new ShimEl('head'),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => true,
    querySelector: () => null,
    querySelectorAll: () => [],
    activeElement: null,
    activeElementTracking: true,
  };
  (globalThis as any).document = doc;
  const win: any = ((globalThis as any).window ??= {});
  win.document = doc;
  win.innerWidth = 1200;
  win.innerHeight = 800;
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
  win.dispatchEvent = () => true;
  win.matchMedia = () => ({ matches: false, addEventListener: () => undefined });
  win.getComputedStyle = () => ({ getPropertyValue: () => '' });
  win.requestAnimationFrame = (cb: any) => setTimeout(cb, 0);
  win.cancelAnimationFrame = (id: any) => clearTimeout(id);
  win.localStorage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
  if ((globalThis as any).navigator === undefined) {
    (globalThis as any).navigator = { userAgent: 'node', language: 'ru' };
  }
  (globalThis as any).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  (globalThis as any).HTMLElement = ShimEl;
}

shimDom();

const tick = (ms = 40): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Чистое окружение: новый DOM-шим и пустой стек диалогов. */
async function resetDialogs(): Promise<void> {
  shimDom();
  const { closeDialog } = await import('../src/renderer/lib/dialog.js');
  for (let i = 0; i < 20; i += 1) closeDialog();
}

function body(): ShimEl {
  return (globalThis as any).document.body as ShimEl;
}

/** Все подложки открытых диалогов (нижняя первая). */
function backdrops(): ShimEl[] {
  return body().children.filter((c) => c.classList.contains('dialog-backdrop'));
}

/** Верхний (текущий) диалог. */
function topDialog(): ShimEl {
  const dialogs = backdrops();
  assert.ok(dialogs.length > 0, 'диалог открыт');
  return dialogs[dialogs.length - 1]!;
}

/** Кнопка по подписи в диалоге. */
function button(root: ShimEl, label: string): ShimEl {
  const btn = root.findAll((n) => n.tagName === 'button' && n.textContent === label)[0];
  assert.ok(btn !== undefined, `кнопка «${label}» есть в диалоге`);
  return btn!;
}

/** Поля ввода диалога в порядке разметки (название, описание). */
function inputs(root: ShimEl): [ShimEl, ShimEl] {
  const found = root.findAll((n) => n.tagName === 'input');
  assert.ok(found[0] !== undefined && found[1] !== undefined, 'в диалоге два поля');
  return [found[0]!, found[1]!];
}

/** Текст счётчика предела в диалоге. */
function counterText(root: ShimEl, cssClass: string): string | null {
  const counter = root.findAll((n) => n.classList.contains(cssClass))[0];
  return counter?.textContent ?? null;
}

/** Словарь подписей — тест не держит литералы. */
async function labels(): Promise<{ create: string; pickerCreate: string }> {
  const { t } = await import('../src/renderer/lib/i18n.js');
  return {
    create: t('admin.label.create'),
    pickerCreate: t('tabs.label.createNetwork'),
  };
}

/** Снимаемые подписки пикера между тестами. */
const disposers: Array<() => void> = [];

afterEach(() => {
  while (disposers.length > 0) disposers.pop()!();
});

// ---------------------------------------------------------------------------
// Экран управления сетями.
// ---------------------------------------------------------------------------

describe('создание сети: предел 600 со счётчиком (8c188b36)', () => {
  it('экран сетей: 700 знаков → 600 и 600/600, создание уходит с 600 и открывает сеть', async () => {
    await resetDialogs();
    const L = await labels();
    const { FIELD_COUNTER_CLASS } = await import('../src/renderer/lib/ui/field.js');
    const calls: Array<{ name: string; description?: string | null }> = [];
    const opened: string[] = [];
    (globalThis as any).window.etn = {
      networks: {
        create: async (name: string, description?: string | null) => {
          calls.push({ name, description });
          return { id: 'net-new', display_name: name };
        },
        // Заглушка обрывает тяжёлую загрузку рабочего пространства; важно, что
        // созданная сеть открывается сразу после успеха POST /networks.
        open: async (id: string) => {
          opened.push(id);
          throw new Error('open stub');
        },
        list: async () => [],
      },
    };

    const { showCreateNetworkDialog } = await import('../src/renderer/screens/networks.js');
    void showCreateNetworkDialog();
    await tick(60);

    const root = topDialog();
    const [nameInput, descInput] = inputs(root);
    assert.equal(counterText(root, FIELD_COUNTER_CLASS), '0/600', 'счётчик у пустого описания');

    nameInput.value = 'Сеть предела';
    descInput.value = 'я'.repeat(700);
    descInput.fire('input');
    assert.equal([...descInput.value].length, 600, 'вставка обрезана до 600');
    assert.equal(counterText(root, FIELD_COUNTER_CLASS), '600/600');

    button(root, L.create).fire('click', {});
    await tick(80);

    assert.equal(calls.length, 1, 'один POST /networks');
    assert.equal(calls[0]!.name, 'Сеть предела');
    assert.equal([...calls[0]!.description!].length, 600, 'создание уходит с обрезанным описанием');
    assert.deepEqual(
      opened,
      ['net-new'],
      `созданная сеть открывается сразу; футер: ${root.flatText().slice(-400)}`,
    );
    assert.equal(backdrops().length, 0, 'успех закрывает диалог');
  });

  it('экран сетей: суррогатная пара — один знак, предел не режет пару посередине', async () => {
    await resetDialogs();
    const L = await labels();
    const calls: Array<{ name: string; description?: string | null }> = [];
    (globalThis as any).window.etn = {
      networks: {
        create: async (name: string, description?: string | null) => {
          calls.push({ name, description });
          return { id: 'net-surrogate', display_name: name };
        },
        open: async () => {
          throw new Error('open stub');
        },
      },
    };

    const { showCreateNetworkDialog } = await import('../src/renderer/screens/networks.js');
    void showCreateNetworkDialog();
    await tick(60);

    const root = topDialog();
    const [nameInput, descInput] = inputs(root);
    nameInput.value = 'Суррогат';
    descInput.value = `${'a'.repeat(599)}😀b`;
    descInput.fire('input');
    assert.equal([...descInput.value].length, 600, '601 знак → 600');
    assert.equal(descInput.value, `${'a'.repeat(599)}😀`, 'эмодзи цела, отрезан один знак');

    button(root, L.create).fire('click', {});
    await tick(80);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.description, `${'a'.repeat(599)}😀`, 'на сервер уходит целая пара');
  });

  it('экран сетей: пустое описание уходит undefined (сервер сохранит null)', async () => {
    await resetDialogs();
    const L = await labels();
    const calls: Array<{ name: string; description?: string | null }> = [];
    (globalThis as any).window.etn = {
      networks: {
        create: async (name: string, description?: string | null) => {
          calls.push({ name, description });
          return { id: 'net-empty', display_name: name };
        },
        open: async () => {
          throw new Error('open stub');
        },
      },
    };

    const { showCreateNetworkDialog } = await import('../src/renderer/screens/networks.js');
    void showCreateNetworkDialog();
    await tick(60);

    const root = topDialog();
    const [nameInput] = inputs(root);
    nameInput.value = 'Сеть без описания';
    button(root, L.create).fire('click', {});
    await tick(80);

    assert.equal(calls.length, 1, 'создание проходит при пустом описании');
    assert.equal(calls[0]!.name, 'Сеть без описания');
    assert.equal(calls[0]!.description, undefined, 'пустое поле → undefined, не пустая строка');
  });

  // -------------------------------------------------------------------------
  // Пикер сетей (второй диалог создания).
  // -------------------------------------------------------------------------

  /** Монтирует пикер, открывает его и диалог «Создать сеть». */
  async function openPickerCreateDialog(etn: unknown): Promise<ShimEl> {
    (globalThis as any).window.etn = etn;
    const L = await labels();
    const { mountPicker } = await import('../src/renderer/screens/tabs/picker.js');
    const { store } = await import('../src/renderer/state.js');
    store.update({ pickerOpen: false, networkList: [], tabs: [], activeTabId: null });

    const host = new ShimEl('div');
    host.className = 'workspace-picker hidden';
    body().append(host);
    disposers.push(mountPicker(host as unknown as HTMLElement));

    store.update({ pickerOpen: true });
    await tick(60);

    const create = host.findAll((n) => n.tagName === 'button' && n.textContent === L.pickerCreate)[0];
    assert.ok(create !== undefined, 'кнопка «Создать сеть» в пикере');
    create!.fire('click', {});
    await tick(80);
    return topDialog();
  }

  it('пикер: 700 знаков → 600 и 600/600, создание уходит с 600', async () => {
    await resetDialogs();
    const L = await labels();
    const { FIELD_COUNTER_CLASS } = await import('../src/renderer/lib/ui/field.js');
    const calls: Array<{ name: string; description?: string | null }> = [];
    const opened: string[] = [];
    const root = await openPickerCreateDialog({
      networks: {
        list: async () => [],
        create: async (name: string, description?: string | null) => {
          calls.push({ name, description });
          return { id: 'net-picker', display_name: name };
        },
        open: async (id: string) => {
          opened.push(id);
          throw new Error('open stub');
        },
      },
      tabs: {
        list: async () => [],
        open: async () => ({ tab_id: 'tab-new', network_id: 'net-picker', slot_idx: 0 }),
      },
    });

    const [nameInput, descInput] = inputs(root);
    assert.equal(counterText(root, FIELD_COUNTER_CLASS), '0/600', 'счётчик у пустого описания');
    assert.equal(descInput.maxLength, 2000, 'нативный maxLength остаётся техническим');

    nameInput.value = 'Сеть из пикера';
    descInput.value = 'ж'.repeat(700);
    descInput.fire('input');
    assert.equal([...descInput.value].length, 600, 'вставка обрезана до 600');
    assert.equal(counterText(root, FIELD_COUNTER_CLASS), '600/600');

    button(root, L.create).fire('click', {});
    await tick(100);

    assert.equal(calls.length, 1, 'один POST /networks');
    assert.equal(calls[0]!.name, 'Сеть из пикера');
    assert.equal([...calls[0]!.description!].length, 600, 'создание уходит с обрезанным описанием');
    assert.deepEqual(opened, ['net-picker'], 'созданная сеть открывается сразу');
    assert.equal(backdrops().length, 0, 'успех закрывает диалог');
  });

  it('пикер: ошибка сервера — строкой в панели кнопок, диалог открыт', async () => {
    await resetDialogs();
    const L = await labels();
    const root = await openPickerCreateDialog({
      networks: {
        list: async () => [],
        create: async () => {
          throw new Error('сервер отказал');
        },
      },
      tabs: { list: async () => [] },
    });

    const [nameInput] = inputs(root);
    nameInput.value = 'Сеть с ошибкой';
    button(root, L.create).fire('click', {});
    await tick(80);

    assert.equal(backdrops().length, 1, 'ошибка не закрывает диалог');
    assert.ok(root.flatText().includes('сервер отказал'), 'текст ошибки в панели кнопок');
  });
});
