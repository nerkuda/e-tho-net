/**
 * Навигационная каретка — «текущий элемент окна» (ТП 5, ADR `d99c9d78`,
 * элементы `c2e1a8d5`/`0a3a15d4`, задача `5246bd93`): `lib/ui/current-element.ts`.
 *
 * Проверяем то, за что отвечает модуль, а не экраны:
 *   • одна каретка на окно: смена текущего снимает признак у прежнего элемента,
 *     а свой контейнер помнит последнюю позицию;
 *   • обе механики (roving tabindex и `aria-activedescendant`) и один Tab-вход
 *     на контейнер;
 *   • три вида индикации не смешиваются: на элементе с DOM-фокусом рамки нет, на
 *     элементе, открытом в редакторе, — тоже (правило `shouldDrawCurrentFrame`);
 *   • персист позиции per-контейнер (включая суффикс таба), восстановление,
 *     исчезнувший элемент и пустой контейнер;
 *   • прокрутка — только при клавиатурном перемещении;
 *   • повторное применение после перерисовки строк и подписка на смену.
 *
 * jsdom в проекте нет — общий DOM-шим (`./dom-shim.js`); фокус окна
 * подставляется глобальным `document.activeElement` (шим фокус окна не ведёт).
 */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';
import {
  CARET_FRAME_CLASS,
  applyCaretFrame,
  clearCaret,
  currentCaret,
  currentElementInternals,
  getCurrent,
  onCaretChange,
  registerCaretContainer,
  releaseCaret,
  restoreCaret,
  setCurrent,
  unregisterCaretContainer,
  type CaretContainerOptions,
  type CaretPersist,
} from '../src/renderer/lib/ui/current-element.js';

type El = HTMLElement;

/** Корень контейнера и его строки — элементы шима под видом `HTMLElement`. */
interface Fixture {
  root: El;
  keys: string[];
  rows: Map<string, El>;
  /** Пересобрать строки (эмуляция перерисовки): те же ключи, новые узлы. */
  rerender: () => void;
  /** Снять строку из набора (элемент исчез из данных). */
  drop: (key: string) => void;
}

function makeFixture(keys: readonly string[], className = 'ui-row'): Fixture {
  const root = new ShimElement('div', 'ui-list') as unknown as El;
  const rows = new Map<string, El>();
  const ordered = [...keys];
  const build = (): void => {
    rows.clear();
    for (const key of ordered) {
      const row = new ShimElement('div', className) as unknown as El;
      row.dataset.key = key;
      rows.set(key, row);
    }
  };
  build();
  return {
    root,
    get keys() {
      return [...ordered];
    },
    rows,
    rerender: build,
    drop: (key: string) => {
      const index = ordered.indexOf(key);
      if (index >= 0) ordered.splice(index, 1);
      rows.delete(key);
    },
  };
}

/** Заглушка окна: модуль читает `document.activeElement` (фокус клавиатуры). */
function setActive(element: El | null): void {
  (globalThis as unknown as { document: { activeElement: El | null } }).document = {
    activeElement: element,
  };
}

/** Объявление контейнера поверх фикстуры. */
function containerOptions(
  fixture: Fixture,
  overrides: Partial<CaretContainerOptions> = {},
): CaretContainerOptions {
  return {
    id: 'list',
    mechanic: 'roving',
    root: fixture.root,
    keys: () => fixture.keys,
    elementOf: (key) => fixture.rows.get(key) ?? null,
    ...overrides,
  };
}

/** Хранилище владельца: запоминает ключи и значения (L4 / L4+tab). */
function makePersist(initial: Record<string, string | null> = {}): {
  persist: CaretPersist;
  store: Map<string, string | null>;
} {
  const store = new Map<string, string | null>(Object.entries(initial));
  return {
    store,
    persist: {
      read: (storageKey) => store.get(storageKey) ?? null,
      write: (storageKey, key) => {
        store.set(storageKey, key);
      },
    },
  };
}

/** `classList.contains` строки — для кратких проверок отрисовки. */
function hasFrame(element: El): boolean {
  return element.classList.contains(CARET_FRAME_CLASS);
}

/** DOM-фокус узла: шим держит его полем `focused`, у `HTMLElement` такого нет. */
function isFocused(element: El): boolean {
  return (element as unknown as { focused?: boolean }).focused === true;
}

/** Состояние `:focus-visible` браузера: `matches` на шиме подставляет тест. */
function setFocusVisible(element: El, visible: boolean): void {
  (element as unknown as { matches: (selector: string) => boolean }).matches = (selector) =>
    selector === ':focus-visible' ? visible : false;
}

beforeEach(() => {
  currentElementInternals.reset();
  setActive(null);
});

describe('каретка: одна на окно, механика roving', () => {
  it('у текущего элемента tabindex=0, у остальных -1; прежний теряет признак', () => {
    const fixture = makeFixture(['a', 'b', 'c']);
    registerCaretContainer(containerOptions(fixture));

    setActive(fixture.root);
    setCurrent('list', 'b', { scroll: false });
    assert.equal(fixture.rows.get('b')!.tabIndex, 0, 'текущий — единственный Tab-вход');
    assert.equal(fixture.rows.get('a')!.tabIndex, -1);
    assert.equal(fixture.rows.get('c')!.tabIndex, -1);
    assert.deepEqual(currentCaret(), { containerId: 'list', key: 'b' });

    setCurrent('list', 'c');
    const rows = fixture.rows;
    assert.equal(rows.get('c')!.tabIndex, 0);
    assert.equal(rows.get('b')!.tabIndex, -1, 'прежний текущий снят');
    assert.equal(hasFrame(rows.get('b')!), false, 'рамка ушла с прежнего элемента');
    assert.equal(hasFrame(rows.get('c')!), true, 'рамка на новом текущем');
  });

  it('смена контейнера снимает рамку у прежнего; свой контейнер помнит позицию', () => {
    const first = makeFixture(['a', 'b']);
    const second = makeFixture(['x', 'y']);
    registerCaretContainer(containerOptions(first, { id: 'one' }));
    registerCaretContainer(containerOptions(second, { id: 'two' }));

    setActive(first.root);
    setCurrent('one', 'a');
    setActive(second.root);
    setCurrent('two', 'y');

    assert.equal(hasFrame(first.rows.get('a')!), false, 'каретка в окне одна');
    assert.equal(hasFrame(second.rows.get('y')!), true);
    assert.deepEqual(currentCaret(), { containerId: 'two', key: 'y' });
    assert.equal(getCurrent('one'), 'a', 'контейнер помнит свою позицию');
    assert.equal(getCurrent('two'), 'y');
  });

  it('каждый roving-контейнер — одна точка остановки Tab ещё до первого визита', () => {
    const fixture = makeFixture(['a', 'b', 'c']);
    registerCaretContainer(containerOptions(fixture));
    const stops = fixture.keys.filter((key) => fixture.rows.get(key)!.tabIndex === 0);
    assert.deepEqual(stops, ['a'], 'без позиции Tab входит в первую строку');
  });

  it('focus: true переводит фокус на элемент, а не на контейнер', () => {
    const fixture = makeFixture(['a', 'b']);
    registerCaretContainer(containerOptions(fixture));

    setCurrent('list', 'b', { focus: true });
    assert.equal(isFocused(fixture.rows.get('b')!), true, 'roving: фокус на текущем элементе');
    assert.equal(isFocused(fixture.rows.get('a')!), false);
    assert.equal(isFocused(fixture.root), false, 'корень не точка фокуса в roving');

    setCurrent('list', 'a');
    assert.equal(isFocused(fixture.rows.get('b')!), true, 'без focus: true фокус не переносим');
  });
});

describe('каретка: механика aria-activedescendant', () => {
  it('фокус на контейнере, текущая строка — в aria-activedescendant', () => {
    const fixture = makeFixture(['a', 'b']);
    registerCaretContainer(containerOptions(fixture, { mechanic: 'activedescendant' }));

    setActive(fixture.root);
    setCurrent('list', 'b');

    assert.equal(fixture.root.tabIndex, 0, 'контейнер — точка остановки Tab');
    const row = fixture.rows.get('b')!;
    assert.notEqual(row.id, '', 'текущей строке выдан id для aria-activedescendant');
    assert.equal(fixture.root.getAttribute('aria-activedescendant'), row.id);
    assert.equal(hasFrame(row), true, 'каретка рисуется на строке, кольцо фокуса — на контейнере');

    setCurrent('list', 'a');
    assert.equal(fixture.root.getAttribute('aria-activedescendant'), fixture.rows.get('a')!.id);
  });

  it('ключи с одинаковым «безопасным» видом получают разные id (aria не врёт)', () => {
    const fixture = makeFixture(['a b', 'a_b']);
    registerCaretContainer(containerOptions(fixture, { mechanic: 'activedescendant' }));
    setActive(fixture.root);
    setCurrent('list', 'a b');
    setCurrent('list', 'a_b');
    const [first, second] = fixture.rows.values();
    assert.notEqual(first!.id, '', 'id выдан первой строке');
    assert.notEqual(second!.id, '', 'id выдан второй строке');
    assert.notEqual(first!.id, second!.id, 'дубли DOM-id запрещены');
    assert.equal(fixture.root.getAttribute('aria-activedescendant'), second!.id);
  });

  it('пустой контейнер: aria снимается, каретка — на контейнере', () => {
    const fixture = makeFixture(['a']);
    registerCaretContainer(containerOptions(fixture, { mechanic: 'activedescendant' }));
    setCurrent('list', 'a');
    fixture.drop('a');

    assert.equal(restoreCaret('list'), null, 'сохранённого нет — правило решает вызывающий');
    setCurrent('list', null);
    assert.equal(fixture.root.getAttribute('aria-activedescendant'), null);
    assert.deepEqual(currentCaret(), { containerId: 'list', key: null });
  });

  it('focus: true переводит фокус на корень (aria-activedescendant)', () => {
    const fixture = makeFixture(['a', 'b']);
    registerCaretContainer(containerOptions(fixture, { mechanic: 'activedescendant' }));

    setCurrent('list', 'b', { focus: true });
    assert.equal(isFocused(fixture.root), true, 'фокус на контейнере — механика activedescendant');
    assert.equal(isFocused(fixture.rows.get('b')!), false, 'строка фокус не забирает');

    fixture.rows.get('b')!.focus();
    setCurrent('list', 'a', { focus: true });
    assert.equal(isFocused(fixture.root), true, 'и при смене строки фокус остаётся на корне');
  });

  it('id текущей строки стабилен после перерисовки (aria не переписывается)', () => {
    const fixture = makeFixture(['a', 'b']);
    registerCaretContainer(containerOptions(fixture, { mechanic: 'activedescendant' }));
    setActive(fixture.root);
    setCurrent('list', 'b');
    const remembered = fixture.rows.get('b')!.id;
    assert.notEqual(remembered, '', 'id выдан');

    // Перерисовка: строки новые, id у них пустые — модуль обязан вернуть ТОТ ЖЕ id.
    fixture.rerender();
    applyCaretFrame();
    assert.equal(fixture.rows.get('b')!.id, remembered, 'id ключа не перегенерируется');
    assert.equal(fixture.root.getAttribute('aria-activedescendant'), remembered);
  });
});

describe('каретка: смена механики при перерегистрации', () => {
  /** Точки остановки Tab: корень и строки с `tabIndex === 0`. */
  function tabStops(fixture: Fixture): string[] {
    const stops: string[] = [];
    if (fixture.root.tabIndex === 0) stops.push('root');
    for (const key of fixture.keys) {
      if (fixture.rows.get(key)!.tabIndex === 0) stops.push(key);
    }
    return stops;
  }

  it('roving → activedescendant: остаётся одна точка Tab — корень', () => {
    const fixture = makeFixture(['a', 'b']);
    registerCaretContainer(containerOptions(fixture));
    setActive(fixture.root);
    setCurrent('list', 'a');
    assert.deepEqual(tabStops(fixture), ['a']);

    registerCaretContainer(containerOptions(fixture, { mechanic: 'activedescendant' }));
    assert.deepEqual(tabStops(fixture), ['root'], 'строка бывшего roving не осталась Tab-входом');
    assert.equal(fixture.root.getAttribute('aria-activedescendant'), fixture.rows.get('a')!.id);
  });

  it('activedescendant → roving: корень перестаёт быть точкой Tab', () => {
    const fixture = makeFixture(['a', 'b']);
    registerCaretContainer(containerOptions(fixture, { mechanic: 'activedescendant' }));
    setActive(fixture.root);
    setCurrent('list', 'b');
    assert.deepEqual(tabStops(fixture), ['root']);

    registerCaretContainer(containerOptions(fixture));
    assert.deepEqual(tabStops(fixture), ['b'], 'корень сброшен, Tab входит в текущую строку');
    assert.equal(fixture.root.getAttribute('aria-activedescendant'), null);
  });
});

describe('каретка: индикация не смешивается с фокусом и редактором', () => {
  it('на элементе с DOM-фокусом рамки нет; фокус ушёл — рамка появилась', () => {
    const fixture = makeFixture(['a', 'b']);
    registerCaretContainer(containerOptions(fixture));
    const row = fixture.rows.get('a')!;

    setActive(row);
    setCurrent('list', 'a');
    assert.equal(hasFrame(row), false, 'роль каретки исполняет focus-ring');
    assert.equal(row.tabIndex, 0, 'механика при этом применена');

    setActive(fixture.root);
    applyCaretFrame();
    assert.equal(hasFrame(row), true, 'фокус ушёл на контейнер — каретка нарисована');
  });

  it('фокус внутри элемента (чекбокс строки) тоже снимает рамку', () => {
    const fixture = makeFixture(['a']);
    registerCaretContainer(containerOptions(fixture));
    const row = fixture.rows.get('a')!;
    const checkbox = new ShimElement('input') as unknown as El;
    (row as unknown as ShimElement).appendChild(checkbox as unknown as ShimElement);

    setActive(checkbox);
    setCurrent('list', 'a');
    assert.equal(hasFrame(row), false, 'двойной индикации быть не может');
  });

  it('клик по строке activedescendant (фокус без :focus-visible) рамку не гасит', () => {
    const fixture = makeFixture(['a', 'b']);
    registerCaretContainer(containerOptions(fixture, { mechanic: 'activedescendant' }));
    const row = fixture.rows.get('a')!;
    setFocusVisible(row, false);

    // Браузер фокусирует строку по клику, но кольца `:focus-visible` нет.
    setActive(row);
    setCurrent('list', 'a');
    assert.equal(hasFrame(row), true, 'каретка не пропадает до первого клавиатурного шага');

    // Клавиатурный фокус показывает кольцо — вторая рамка не нужна.
    setFocusVisible(row, true);
    applyCaretFrame();
    assert.equal(hasFrame(row), false, 'роль каретки исполняет focus-ring');
  });

  it('позиция внутри inert-поддерева рамку не рисует (тело свёрнутой панели)', () => {
    const root = new ShimElement('div') as unknown as El;
    const body = new ShimElement('div') as unknown as El;
    const row = new ShimElement('div', 'ui-row') as unknown as El;
    root.append(body as unknown as Node);
    (body as unknown as ShimElement).append(row as unknown as ShimElement);
    registerCaretContainer({
      id: 'hidden',
      mechanic: 'roving',
      root,
      keys: () => ['r'],
      elementOf: () => row,
    });
    setActive(root);
    setCurrent('hidden', 'r');
    assert.equal(hasFrame(row), true);

    body.setAttribute('inert', '');
    applyCaretFrame();
    assert.equal(hasFrame(row), false, 'в inert-теле каретка не светится');

    body.setAttribute('aria-hidden', 'true');
    body.removeAttribute('inert');
    applyCaretFrame();
    assert.equal(hasFrame(row), false, 'aria-hidden-предок тоже скрывает');

    body.removeAttribute('aria-hidden');
    applyCaretFrame();
    assert.equal(hasFrame(row), true, 'тело снова доступно — каретка на месте');
  });

  it('элемент, открытый в редакторе, рамку каретки не получает (ADR e6d48e09)', () => {
    const fixture = makeFixture(['a', 'b']);
    let opened: string | null = 'a';
    registerCaretContainer(containerOptions(fixture, { openedKey: () => opened }));
    setActive(fixture.root);

    setCurrent('list', 'a');
    assert.equal(hasFrame(fixture.rows.get('a')!), false, 'остаётся сплошная рамка редактора');

    opened = null;
    applyCaretFrame();
    assert.equal(hasFrame(fixture.rows.get('a')!), true, 'позиции развелись — рамка вернулась');

    opened = 'a';
    setCurrent('list', 'b');
    assert.equal(hasFrame(fixture.rows.get('b')!), true, 'другая позиция — рамка на каретке');
  });
});

describe('каретка: releaseCaret отпускает позицию окна', () => {
  it('снимает отрисовку и позицию, шлёт null, персист контейнера не трогает', () => {
    const fixture = makeFixture(['a', 'b']);
    const { persist, store } = makePersist();
    registerCaretContainer(containerOptions(fixture, { persist }));
    setActive(fixture.root);
    setCurrent('list', 'b');
    const row = fixture.rows.get('b')!;
    assert.equal(hasFrame(row), true);
    assert.equal(store.get('list'), 'b');

    const events: unknown[] = [];
    onCaretChange((position) => events.push(position));
    releaseCaret();
    assert.equal(currentCaret(), null, 'позиция окна снята');
    assert.equal(hasFrame(row), false, 'отрисовка снята');
    assert.deepEqual(events, [null], 'подписчик узнал, что каретки нет');
    assert.equal(store.get('list'), 'b', 'сохранённая позиция контейнера цела');

    releaseCaret();
    assert.equal(events.length, 1, 'повторный сброс без позиции не уведомляет');

    assert.equal(restoreCaret('list'), 'b', 'возврат встаёт на прежний элемент');
    assert.deepEqual(currentCaret(), { containerId: 'list', key: 'b' });
  });
});

describe('каретка: прокрутка только по клавиатуре', () => {
  /** Подмена подводки строки: журнал вызовов `scrollIntoView`. */
  function spyScroll(row: El): unknown[] {
    const calls: unknown[] = [];
    (row as unknown as { scrollIntoView: (arg?: { block?: string }) => void }).scrollIntoView = (
      arg,
    ) => {
      calls.push(arg);
    };
    return calls;
  }

  it('scroll: true подводит элемент, клик и меню прокрутку не меняют', () => {
    const fixture = makeFixture(['a', 'b', 'c']);
    registerCaretContainer(containerOptions(fixture));
    const scrolled = spyScroll(fixture.rows.get('c')!);
    const skipped = spyScroll(fixture.rows.get('b')!);
    fixture.root.scrollTop = 120;

    setCurrent('list', 'c', { scroll: true });
    assert.deepEqual(scrolled, [{ block: 'nearest' }], 'минимальная подводка в видимую часть');
    assert.equal(fixture.root.scrollTop, 120, 'контейнер не перерисовывается и не сбрасывается');

    setCurrent('list', 'b');
    assert.deepEqual(skipped, [], 'клик/меню позиционируют без прокрутки');
    assert.equal(scrolled.length, 1, 'прежнюю строку повторно не подводим');
    assert.equal(fixture.root.scrollTop, 120);
  });
});

describe('каретка: персист позиции per-контейнер (L4 / L4+tab)', () => {
  it('пишет позицию по ключу контейнера, табы не перетирают друг друга', () => {
    const fixture = makeFixture(['a', 'b']);
    const { persist, store } = makePersist();
    registerCaretContainer(containerOptions(fixture, { tabId: 'tab-1', persist }));
    setActive(fixture.root);
    setCurrent('list', 'b');
    assert.equal(store.get('list: tab-1'), 'b');

    const other = makeFixture(['a', 'b']);
    registerCaretContainer(containerOptions(other, { id: 'list', tabId: 'tab-2', persist }));
    setCurrent('list', 'a');
    assert.equal(store.get('list: tab-2'), 'a', 'второй таб пишет свой ключ');
    assert.equal(store.get('list: tab-1'), 'b', 'позиция первого таба цела');
  });

  it('восстановление: сохранённая позиция, исчезнувший элемент, холодный старт', () => {
    const fixture = makeFixture(['a', 'b', 'c']);
    const { persist } = makePersist({ list: 'b' });
    registerCaretContainer(containerOptions(fixture, { persist }));
    setActive(fixture.root);
    assert.equal(restoreCaret('list'), 'b');
    assert.equal(hasFrame(fixture.rows.get('b')!), true);

    // Элемент исчез: текущим был последний, набор сократился — встаём не дальше конца.
    setCurrent('list', 'c');
    fixture.drop('c');
    assert.equal(restoreCaret('list'), 'b', 'ближайший по индексу, не дальше конца');

    // Холодный старт: позиции нет — правило «куда встать» решает вызывающий.
    const cold = makeFixture(['x', 'y']);
    registerCaretContainer(containerOptions(cold, { id: 'cold', persist }));
    assert.equal(restoreCaret('cold'), null, 'первый вход модуль не решает сам');
    assert.equal(getCurrent('cold'), null);
  });

  it('пустой контейнер: каретка на контейнере, позиция не пишется', () => {
    const fixture = makeFixture([]);
    const { persist, store } = makePersist();
    registerCaretContainer(containerOptions(fixture, { persist }));
    assert.equal(restoreCaret('list'), null);
    assert.deepEqual(currentCaret(), { containerId: 'list', key: null });
    assert.equal(hasFrame(fixture.root), true, 'каретка на контейнере');
    assert.equal(store.size, 0, 'писать нечего');
  });

  it('без колбэков персиста модуль работает (владелец не обязан сохранять)', () => {
    const fixture = makeFixture(['a']);
    registerCaretContainer(containerOptions(fixture));
    setCurrent('list', 'a');
    assert.deepEqual(currentCaret(), { containerId: 'list', key: 'a' });
  });
});

describe('каретка: перерисовка, снятие отрисовки, подписка', () => {
  it('applyCaretFrame возвращает рамку и механику на новые узлы после перерисовки', () => {
    const fixture = makeFixture(['a', 'b']);
    registerCaretContainer(containerOptions(fixture));
    setActive(fixture.root);
    setCurrent('list', 'b');
    assert.equal(hasFrame(fixture.rows.get('b')!), true);

    fixture.rerender();
    assert.equal(hasFrame(fixture.rows.get('b')!), false, 'новые узлы каретку не несут');
    applyCaretFrame();
    assert.equal(hasFrame(fixture.rows.get('b')!), true);
    assert.equal(fixture.rows.get('b')!.tabIndex, 0);
    assert.equal(fixture.rows.get('a')!.tabIndex, -1);
  });

  it('clearCaret снимает отрисовку, позиция остаётся; applyCaretFrame её вернёт', () => {
    const fixture = makeFixture(['a']);
    registerCaretContainer(containerOptions(fixture));
    setActive(fixture.root);
    setCurrent('list', 'a');

    clearCaret();
    assert.equal(hasFrame(fixture.rows.get('a')!), false, 'окно потеряло фокус — рамки нет');
    assert.deepEqual(currentCaret(), { containerId: 'list', key: 'a' }, 'позиция не забыта');

    applyCaretFrame();
    assert.equal(hasFrame(fixture.rows.get('a')!), true, 'возврат фокуса — рамка на месте');
  });

  it('подписка уведомляет о смене позиции, повтор — нет; отписка работает', () => {
    const fixture = makeFixture(['a', 'b']);
    registerCaretContainer(containerOptions(fixture));
    const seen: string[] = [];
    const off = onCaretChange((position) =>
      seen.push(position === null ? 'none' : `${position.containerId}:${position.key}`),
    );

    setCurrent('list', 'a');
    setCurrent('list', 'a');
    setCurrent('list', 'b');
    assert.deepEqual(seen, ['list:a', 'list:b'], 'повторная установка того же не событие');

    off();
    setCurrent('list', 'a');
    assert.deepEqual(seen, ['list:a', 'list:b'], 'после отписки тишина');
  });

  it('снятие контейнера убирает рамку и текущую позицию окна', () => {
    const fixture = makeFixture(['a']);
    registerCaretContainer(containerOptions(fixture));
    setActive(fixture.root);
    setCurrent('list', 'a');
    const seen: Array<string | null> = [];
    onCaretChange((position) => seen.push(position === null ? null : position.containerId));

    unregisterCaretContainer('list');
    assert.equal(hasFrame(fixture.rows.get('a')!), false);
    assert.equal(currentCaret(), null);
    assert.equal(getCurrent('list'), null);
    assert.deepEqual(seen, [null], 'подписчики узнают, что каретки в окне нет');
  });

  it('неизвестный контейнер — no-op, не исключение', () => {
    const fixture = makeFixture(['a']);
    assert.doesNotThrow(() => setCurrent('ghost', 'a'));
    assert.equal(getCurrent('ghost'), null);
    assert.equal(restoreCaret('ghost'), null);
    assert.equal(currentCaret(), null);
    assert.equal(hasFrame(fixture.root), false);
  });
});
