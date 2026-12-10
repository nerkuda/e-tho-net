/**
 * Внешние контейнеры фокус-ловушки верхнего диалога (ошибка a08eea45
 * «Диалог редактора отбора: в списке «Что» фокус не попадает в поле поиска»).
 *
 * Контракт каркаса `lib/dialog.ts`:
 *   1. `holdTopDialogFocusContainer(el)` включает элемент в контейнеры ловушки
 *      ВЕРХНЕГО диалога штатным `updateContainerElements([box, ...extras])` —
 *      так панель, смонтированная в `document.body` (поповер списка), перестаёт
 *      быть «чужой» для ловушки, и поле поиска в ней набирается;
 *   2. снятие hold убирает ТОЛЬКО свой элемент, повторное снятие — no-op;
 *   3. диалога нет (панельный хост) — no-op: ловушки в панельных экранах нет;
 *   4. после закрытия диалога (запись снята с стопки) позднее снятие ничего не
 *      переигрывает — ловушка уже деактивирована.
 *
 * Дом — минимальный шим (конвенция `dialog-backdrop-close.test.ts`). Сама
 * фокус-ловушка здесь не создаётся: в шиме `supportsFocusTrap()` ложен
 * (нет `getComputedStyle`/`createTreeWalker`), поэтому тест подставляет
 * фальшивую ловушку в стопку через `dialogFocusInternals`. Живая механика
 * ловушки проверяется GUI-пробой `ui-probe.a08eea45-*`.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import type { FocusTrap } from 'focus-trap';

import { ShimElement } from './dom-shim.js';

function installShim(): void {
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    documentElement: new ShimElement('html'),
    body: new ShimElement('body'),
    activeElement: null,
  };
  (globalThis as any).window = {
    innerWidth: 1200,
    innerHeight: 800,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
}

installShim();

const { dialogFocusInternals, holdTopDialogFocusContainer } = await import(
  '../src/renderer/lib/dialog.js'
);

/**
 * Запись стопки ловушек: тест подставляет её напрямую, потому что настоящая
 * создаётся только в живом окружении. Форма — как у `focusTraps` в `dialog.ts`.
 */
interface TrapRecord {
  trap: FocusTrap;
  box: HTMLElement;
  extras: Set<HTMLElement>;
}

interface FakeTrap {
  /** Все вызовы `updateContainerElements`: снимок массива контейнеров. */
  calls: HTMLElement[][];
}

function fakeTrap(calls: HTMLElement[][]): FocusTrap {
  const trap = {
    updateContainerElements(containers: HTMLElement | string | Array<HTMLElement | string>): FakeTrap {
      calls.push([...(containers as HTMLElement[])]);
      return { calls };
    },
  };
  return trap as unknown as FocusTrap;
}

function pushRecord(calls: HTMLElement[][], box: HTMLElement): TrapRecord {
  const record: TrapRecord = { trap: fakeTrap(calls), box, extras: new Set() };
  dialogFocusInternals.traps.push(record);
  return record;
}

/** Стопка — между тестами чиста: запись без диалога не должна протечь. */
beforeEach(() => dialogFocusInternals.traps.length = 0);

/** Теги контейнеров для коротких утверждений: 'box'/'pop' вместо ссылок. */
function tags(calls: HTMLElement[][], names: Map<HTMLElement, string>): string[][] {
  return calls.map((list) => list.map((node) => names.get(node) ?? 'other'));
}

describe('holdTopDialogFocusContainer', () => {
  it('без открытого диалога — no-op, снятие безопасно и идемпотентно', () => {
    const pop = new ShimElement('div');
    const release = holdTopDialogFocusContainer(pop as unknown as HTMLElement);
    assert.equal(typeof release, 'function', 'возвращается функция снятия');
    assert.doesNotThrow(() => release());
    assert.doesNotThrow(() => release(), 'повторное снятие — no-op');
  });

  it('включает элемент в контейнеры верхней ловушки: [box, extras]', () => {
    const calls: HTMLElement[][] = [];
    const box = new ShimElement('div');
    const record = pushRecord(calls, box as unknown as HTMLElement);
    const pop = new ShimElement('div');

    const release = holdTopDialogFocusContainer(pop as unknown as HTMLElement);
    assert.equal(calls.length, 1, 'одно обновление контейнеров');
    const names = new Map<HTMLElement, string>([
      [box as unknown as HTMLElement, 'box'],
      [pop as unknown as HTMLElement, 'pop'],
    ]);
    assert.deepEqual(tags(calls, names), [['box', 'pop']]);
    assert.ok(record.extras.has(pop as unknown as HTMLElement), 'элемент учтён в extras');

    release();
    assert.deepEqual(tags(calls, names), [['box', 'pop'], ['box']], 'снятие убрало элемент');
    release();
    assert.equal(calls.length, 2, 'повторное снятие не переигрывает обновление');
  });

  it('два hold — снятие одного оставляет другой', () => {
    const calls: HTMLElement[][] = [];
    const box = new ShimElement('div');
    pushRecord(calls, box as unknown as HTMLElement);
    const first = new ShimElement('div');
    const second = new ShimElement('div');
    const names = new Map<HTMLElement, string>([
      [box as unknown as HTMLElement, 'box'],
      [first as unknown as HTMLElement, 'first'],
      [second as unknown as HTMLElement, 'second'],
    ]);

    const releaseFirst = holdTopDialogFocusContainer(first as unknown as HTMLElement);
    holdTopDialogFocusContainer(second as unknown as HTMLElement);
    assert.deepEqual(tags(calls, names), [['box', 'first'], ['box', 'first', 'second']]);

    releaseFirst();
    assert.deepEqual(tags(calls, names), [
      ['box', 'first'],
      ['box', 'first', 'second'],
      ['box', 'second'],
    ]);
  });

  it('берёт ловушку ВЕРХНЕГО диалога (стек), нижняя не трогается', () => {
    const lowerCalls: HTMLElement[][] = [];
    const upperCalls: HTMLElement[][] = [];
    const lowerBox = new ShimElement('div');
    pushRecord(lowerCalls, lowerBox as unknown as HTMLElement);
    const upperBox = new ShimElement('div');
    pushRecord(upperCalls, upperBox as unknown as HTMLElement);
    const pop = new ShimElement('div');

    holdTopDialogFocusContainer(pop as unknown as HTMLElement);
    assert.equal(lowerCalls.length, 0, 'нижний диалог не получил контейнер');
    assert.equal(upperCalls.length, 1, 'верхний диалог получил контейнер');
  });

  it('после закрытия диалога позднее снятие не обновляет мёртвую ловушку', () => {
    const calls: HTMLElement[][] = [];
    const box = new ShimElement('div');
    pushRecord(calls, box as unknown as HTMLElement);
    const pop = new ShimElement('div');

    const release = holdTopDialogFocusContainer(pop as unknown as HTMLElement);
    assert.equal(calls.length, 1);
    // Закрытие диалога снимает запись со стопки и деактивирует ловушку.
    dialogFocusInternals.traps.length = 0;
    release();
    assert.equal(calls.length, 1, 'снятие hold на закрытом диалоге — no-op');
  });
});
