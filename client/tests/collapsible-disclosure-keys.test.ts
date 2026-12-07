/**
 * Клавиатура disclosure заголовка (`collapsible.ts`, требование `0f4d4571`,
 * задача 59271539).
 *
 * Проверяем то, за что отвечает общий механизм:
 *   • Space/Enter на самом заголовке переключают секцию и гасят прокрутку;
 *   • событие, всплывшее из вложенного контрола (кнопки зоны действий), секцию
 *     НЕ переключает — кнопка обрабатывает клавишу сама. Без этой страховки
 *     Enter на «Отмена»/«Обновить» в заголовке панели задач переключал секцию
 *     (регресс круга 1 приёмки 59271539);
 *   • клик по кнопке зоны действий по-прежнему не переключает секцию;
 *   • повторное подключение клавиатуры к тому же заголовку — no-op: два
 *     владельца (группа и панель) не переключают состояние дважды.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

type El = HTMLElement;

function shimDom(): void {
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    createTextNode: (text: string) => new ShimElement('#text', undefined, text),
    documentElement: { style: { setProperty: () => undefined, removeProperty: () => undefined } },
    body: new ShimElement('body'),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    querySelector: () => null,
    activeElement: null,
  };
  const win = ((globalThis as any).window ?? ((globalThis as any).window = {})) as Record<
    string,
    unknown
  >;
  win['addEventListener'] ??= () => undefined;
  win['removeEventListener'] ??= () => undefined;
  win['dispatchEvent'] ??= () => undefined;
  (globalThis as any).HTMLElement = ShimElement;
}

function keydown(target: El, key: string, prevented: { count: number }): void {
  const event = {
    type: 'keydown',
    key,
    target,
    bubbles: true,
    preventDefault: () => {
      prevented.count += 1;
    },
  };
  (target as unknown as ShimElement).dispatchEvent(event);
}

/** Keydown с модификаторами: Ctrl+↑/↓ — сочетания стандарта b6b2821d. */
function keydownMod(
  target: El,
  key: string,
  modifiers: { ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean; metaKey?: boolean },
  prevented: { count: number },
): void {
  const event = {
    type: 'keydown',
    key,
    target,
    bubbles: true,
    ctrlKey: modifiers.ctrlKey === true,
    altKey: modifiers.altKey === true,
    shiftKey: modifiers.shiftKey === true,
    metaKey: modifiers.metaKey === true,
    preventDefault: () => {
      prevented.count += 1;
    },
  };
  (target as unknown as ShimElement).dispatchEvent(event);
}

describe('disclosure-клавиатура заголовка: вложенные кнопки', () => {
  it('Space и Enter на самом заголовке переключают секцию', async () => {
    shimDom();
    const { collapsibleSection } = await import('../src/renderer/lib/ui/collapsible.js');
    const section = collapsibleSection({ title: 'Секция' });
    const prevented = { count: 0 };

    keydown(section.header, ' ', prevented);
    assert.equal(section.collapsed(), true);
    assert.equal(prevented.count, 1, 'Space не прокручивает страницу');

    keydown(section.header, 'Enter', prevented);
    assert.equal(section.collapsed(), false);
  });

  it('Enter и Space с кнопки зоны действий секцию не переключают', async () => {
    shimDom();
    const { collapsibleSection } = await import('../src/renderer/lib/ui/collapsible.js');
    const button = new ShimElement('button') as unknown as El;
    const section = collapsibleSection({ title: 'Задачи', actions: [button] });

    let toggles = 0;
    section.root.addEventListener('etn:toggled', () => {
      toggles += 1;
    });

    const prevented = { count: 0 };
    keydown(button, 'Enter', prevented);
    keydown(button, ' ', prevented);

    assert.equal(section.collapsed(), false, 'секция осталась развёрнутой');
    assert.equal(toggles, 0, 'событие переключения не отправлено');
    assert.equal(prevented.count, 0, 'клавиша принадлежит кнопке');
  });

  it('клик по кнопке зоны действий секцию не переключает (страховка клика цела)', async () => {
    shimDom();
    const { collapsibleSection } = await import('../src/renderer/lib/ui/collapsible.js');
    const button = new ShimElement('button') as unknown as El;
    const section = collapsibleSection({ title: 'Задачи', actions: [button] });

    (button as unknown as ShimElement).click();
    assert.equal(section.collapsed(), false);
  });

  it('клик по SVG-иконке в кнопке зоны действий секцию не переключает (f3fc6756)', async () => {
    shimDom();
    const { collapsibleSection } = await import('../src/renderer/lib/ui/collapsible.js');
    const button = new ShimElement('button') as unknown as El;
    const section = collapsibleSection({ title: 'Задачи', actions: [button] });
    // SVGElement не наследует HTMLElement, но у него есть `closest` — ровно
    // так клик приходит от иконки icon-only кнопки «⋮».
    const icon = {
      closest: (selector: string): Element | null =>
        selector === '.ui-collapsible-actions' ? (button as unknown as Element) : null,
    };
    (section.header as unknown as ShimElement).dispatchEvent({
      type: 'click',
      target: icon,
      bubbles: true,
    });
    assert.equal(section.collapsed(), false, 'клик по иконке кнопки не сворачивает секцию');

    // Клик по самому заголовку по-прежнему переключает состояние.
    (section.header as unknown as ShimElement).dispatchEvent({
      type: 'click',
      target: section.header,
      bubbles: true,
    });
    assert.equal(section.collapsed(), true, 'клик вне зоны действий сворачивает секцию');
  });

  it('повторное подключение клавиатуры к тому же заголовку — no-op', async () => {
    shimDom();
    const { wireDisclosureKeys } = await import('../src/renderer/lib/ui/collapsible.js');
    const header = new ShimElement('div') as unknown as El;
    let calls = 0;

    assert.equal(
      wireDisclosureKeys(header, () => {
        calls += 1;
      }),
      true,
      'первое подключение',
    );
    assert.equal(
      wireDisclosureKeys(header, () => {
        calls += 1;
      }),
      false,
      'второй владелец обработчик не получает',
    );

    keydown(header, ' ', { count: 0 });
    assert.equal(calls, 1, 'состояние переключается один раз');
  });
});

describe('Ctrl+↑/↓ — свернуть/развернуть группу (стандарт b6b2821d)', () => {
  it('сворачивает и разворачивает группу, обычные стрелки не трогают состояние', async () => {
    shimDom();
    const { collapsibleSection } = await import('../src/renderer/lib/ui/collapsible.js');
    const section = collapsibleSection({ id: 'grp-ctrl', title: 'Группа' });
    const prevented = { count: 0 };

    keydownMod(section.header as unknown as El, 'ArrowUp', { ctrlKey: true }, prevented);
    assert.equal(section.collapsed(), true, 'Ctrl+↑ сворачивает');
    assert.equal(prevented.count, 1, 'сочетание не прокручивает страницу');

    keydownMod(section.header as unknown as El, 'ArrowDown', { ctrlKey: true }, prevented);
    assert.equal(section.collapsed(), false, 'Ctrl+↓ разворачивает');
    assert.equal(prevented.count, 2);

    keydownMod(section.header as unknown as El, 'ArrowUp', {}, prevented);
    assert.equal(section.collapsed(), false, 'обычная стрелка состояние не меняет');
    assert.equal(prevented.count, 2, 'обычная стрелка не гасится');
  });

  it('заголовок потребителя без собственной свёртки Ctrl+↑/↓ не перехватывает', async () => {
    shimDom();
    const { wireDisclosureKeys } = await import('../src/renderer/lib/ui/collapsible.js');
    const header = new ShimElement('div') as unknown as El;
    let toggles = 0;
    wireDisclosureKeys(header, () => {
      toggles += 1;
    });
    const prevented = { count: 0 };

    keydownMod(header, 'ArrowDown', { ctrlKey: true }, prevented);
    keydownMod(header, 'ArrowUp', { ctrlKey: true }, prevented);
    assert.equal(toggles, 0, 'Ctrl+↑/↓ остаются диспетчеру панельного уровня');
    assert.equal(prevented.count, 0, 'событие не гасится модулем');
  });
});

describe('ARIA заголовка-раскрывашки (требование 0f4d4571)', () => {
  it('роль кнопки, aria-expanded и aria-controls на тело; состояние обновляется', async () => {
    shimDom();
    const { collapsibleSection } = await import('../src/renderer/lib/ui/collapsible.js');
    const body = new ShimElement('div') as unknown as El;
    const section = collapsibleSection({ id: 'grp', title: 'Секция', body });

    assert.equal(section.header.getAttribute('role'), 'button');
    assert.equal(section.header.getAttribute('aria-expanded'), 'true');
    const controls = section.header.getAttribute('aria-controls');
    assert.ok(controls !== null && controls.startsWith('ui-collapsible-grp-body'));
    assert.equal(body.id, controls, 'aria-controls указывает на тело');

    keydown(section.header, ' ', { count: 0 });
    assert.equal(section.header.getAttribute('aria-expanded'), 'false');
    keydown(section.header, 'Enter', { count: 0 });
    assert.equal(section.header.getAttribute('aria-expanded'), 'true');
  });

  it('блок без свёрнутого состояния кнопкой не объявляется', async () => {
    shimDom();
    const { collapsibleSection } = await import('../src/renderer/lib/ui/collapsible.js');
    const section = collapsibleSection({ title: 'Статичный', collapsible: false });

    assert.equal(section.header.getAttribute('role'), null);
    assert.equal(section.header.getAttribute('aria-expanded'), null);
    assert.equal(section.header.getAttribute('aria-controls'), null);
  });
});
