/**
 * Клавиатурный профиль общего меню (`options.keyboard`, 0.15.4, тех.проект
 * 43329662, задача 33ed043c, элемент 50299ca1, ADR 8f0e9412).
 *
 * Профиль обслуживает список выбора привязки дневниковой записи: контейнер —
 * ARIA `listbox`, строки — `option` с `aria-selected`, ↑/↓ двигают подсвеченный
 * пункт с ПРОПУСКОМ недоступных, Enter выбирает его, Esc закрывает меню. Клавиши
 * гасятся в контексте меню общего диспетчера (`lib/keymap.ts`, записи реестра
 * `menu.close`/`menu.navigate` в фазе `capture`, задача 103d39f5): иначе стрелки
 * одновременно двигали бы список результатов/холст под меню.
 *
 * Зачем поведенческий тест (замечание приёмки 1): до него профиль проверялся
 * только GUI-сценарием стенда — потеря ↓/Enter оставалась незамеченной в
 * обычном прогоне. Здесь меню строится на общем DOM-шиме, а клавиши приходят
 * тем же путём, что из окна (capture/bubble-фазы диспетчера).
 */

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { beforeEach, describe, it } from 'node:test';

import { dispatchKeyEvent, keymapInternals } from '../src/renderer/lib/keymap.js';
import { ShimElement } from './dom-shim.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

/** Стили меню: подсветка клавиатурного курсора — здесь. */
const MENUS_CSS = resolve(import.meta.dirname, '..', 'src', 'renderer', 'styles', 'menus.css');

type MenuModule = typeof import('../src/renderer/lib/menu.js');
type Listener = (event: any) => void;

let menu: MenuModule;
let body: ShimElement;
const windowListeners = new Map<string, Set<Listener>>();

/** Минимальное окружение окна: `document`, `window`, реестр слушателей. */
function installShim(): void {
  windowListeners.clear();
  body = new ShimElement('body');
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    body,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    querySelector: () => null,
    activeElement: null,
  };
  const win = ((globalThis as any).window ??= {}) as Record<string, unknown>;
  win.innerWidth = 1200;
  win.innerHeight = 800;
  win.addEventListener = (type: string, listener: Listener): void => {
    const set = windowListeners.get(type) ?? new Set<Listener>();
    set.add(listener);
    windowListeners.set(type, set);
  };
  win.removeEventListener = (type: string, listener: Listener): void => {
    windowListeners.get(type)?.delete(listener);
  };
}

/** Модификаторы нажатия (как их видит событие окна). */
interface KeyModifiers {
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
}

/** Клавиатурное событие через диспетчер: сначала capture, затем bubble. */
function keydown(key: string, mods: KeyModifiers = {}): { prevented: number; handled: boolean } {
  const calls = { prevented: 0 };
  const event = {
    type: 'keydown',
    key,
    code: key === ' ' ? 'Space' : key,
    target: body,
    repeat: false,
    ctrlKey: mods.ctrlKey ?? false,
    altKey: mods.altKey ?? false,
    shiftKey: mods.shiftKey ?? false,
    metaKey: mods.metaKey ?? false,
    defaultPrevented: false,
    preventDefault: (): void => {
      calls.prevented += 1;
      (event as { defaultPrevented: boolean }).defaultPrevented = true;
    },
    stopImmediatePropagation: (): void => undefined,
  };
  const handled =
    dispatchKeyEvent(event as unknown as KeyboardEvent, 'capture') ||
    dispatchKeyEvent(event as unknown as KeyboardEvent, 'bubble');
  return { prevented: calls.prevented, handled };
}

/** Строки-пункты открытого меню (прямые дети корня). */
function rows(root: ShimElement): ShimElement[] {
  return root.querySelectorAll(':scope > .menu-item');
}

/** Состояние подсветки: `aria-selected` по строкам. */
function selected(root: ShimElement): boolean[] {
  return rows(root).map((row) => row.getAttribute('aria-selected') === 'true');
}

beforeEach(async () => {
  installShim();
  keymapInternals.reset();
  menu = await import('../src/renderer/lib/menu.js');
  menu.closeMenu();
});

describe('меню: клавиатурный профиль списка выбора (задача 33ed043c)', () => {
  it('ARIA: контейнер — listbox, строки — option, стартовая подсветка на первом пункте', () => {
    const root = menu.showMenuAt(
      10,
      10,
      [menu.menuAction('Первый'), menu.menuAction('Второй'), menu.menuAction('Третий')],
      { keyboard: true },
    ) as unknown as ShimElement;

    assert.equal(root.getAttribute('role'), 'listbox', 'контейнер объявлен списком выбора');
    assert.deepEqual(
      rows(root).map((row) => row.getAttribute('role')),
      ['option', 'option', 'option'],
      'каждая строка — пункт списка',
    );
    assert.deepEqual(
      selected(root),
      [true, false, false],
      'подсвечен первый пункт: курсор виден без первого нажатия стрелки',
    );
  });

  it('подсветка клавиатурного пункта нарисована: `aria-selected` без стиля = «стрелки не работают»', () => {
    const css = readFileSync(MENUS_CSS, 'utf8');
    assert.match(
      css,
      /\.menu-item\[aria-selected='true'\]\s*\{[^}]*background\s*:/,
      'выбранная стрелками строка должна быть видна (замечание заказчика, задача c9961d7d)',
    );
  });

  it('курсор отличается от hover и от фона меню в ОБЕИХ темах (тёмная: курсор ≠ hover)', () => {
    const css = readFileSync(MENUS_CSS, 'utf8');
    const backgroundToken = (pattern: RegExp, label: string): string => {
      const rule = pattern.exec(css);
      const body = rule?.[1];
      if (body === undefined) throw new Error(`правило ${label} не найдено в styles/menus.css`);
      const match = /background\s*:\s*var\((--[a-z0-9-]+)\)/i.exec(body);
      const token = match?.[1];
      if (token === undefined) throw new Error(`фон ${label} не задан токеном темы`);
      return token;
    };

    const hoverToken = backgroundToken(/\.menu-item:hover\s*\{([^}]*)\}/, '.menu-item:hover');
    const cursorToken = backgroundToken(
      /\.menu-item\[aria-selected='true'\]\s*\{([^}]*)\}/,
      ".menu-item[aria-selected='true']",
    );
    assert.notEqual(
      cursorToken,
      hoverToken,
      'курсор и hover — разные токены: иначе под мышью строка неотличима',
    );

    // В тёмных темах `--bg-hover` совпадает с `--surface-2` (фоном hover), поэтому
    // токен курсора обязан быть ступенью сильнее в КАЖДОМ блоке каждой темы и режима.
    const themesDir = resolve(import.meta.dirname, '..', 'src', 'renderer', 'lib', 'ui', 'themes');
    const themeFiles = readdirSync(themesDir).filter((file) => file.endsWith('.css'));
    assert.ok(themeFiles.length >= 6, 'все темы дизайн-системы на месте');

    const normalize = (value: string): string => value.replace(/\s+/g, '').toLowerCase();
    const checked: string[] = [];
    for (const file of themeFiles) {
      const themeCss = readFileSync(join(themesDir, file), 'utf8');
      for (const block of themeCss.matchAll(/\{([^}]*)\}/g)) {
        const body = block[1];
        if (body === undefined) continue;
        const declarations = body.replace(/\/\*[\s\S]*?\*\//g, '');
        const value = (token: string): string | undefined => {
          const found = new RegExp(`${token}\\s*:\\s*([^;]+);`).exec(declarations);
          const raw = found?.[1];
          return raw === undefined ? undefined : normalize(raw);
        };
        const surface = value('--surface');
        const hover = value(hoverToken);
        const cursor = value(cursorToken);
        if (surface === undefined || hover === undefined || cursor === undefined) continue;
        const where = `${file}: ${cursorToken}=${cursor}, ${hoverToken}=${hover}, --surface=${surface}`;
        checked.push(where);
        assert.notEqual(cursor, hover, `курсор неотличим от hover — ${where}`);
        assert.notEqual(cursor, surface, `курсор неотличим от фона меню — ${where}`);
      }
    }

    assert.ok(checked.length >= 12, `проверены все темы и оба режима (найдено ${checked.length})`);
  });

  it('↓/↑ двигают подсветку и ПРОПУСКАЮТ недоступные пункты', () => {
    const root = menu.showMenuAt(
      10,
      10,
      [
        menu.menuAction('Первый'),
        menu.menuAction('Недоступный', undefined, { disabled: true }),
        menu.menuAction('Третий'),
      ],
      { keyboard: true },
    ) as unknown as ShimElement;

    assert.deepEqual(selected(root), [true, false, false], 'старт — первый доступный');

    const down = keydown('ArrowDown');
    assert.deepEqual(selected(root), [false, false, true], '↓ через недоступный — к третьему');
    assert.equal(down.prevented, 1, '↓ погашена: не двигает список под меню');
    assert.equal(down.handled, true, '↓ обработана контекстом меню, а не слоями ниже');

    keydown('ArrowUp');
    assert.deepEqual(selected(root), [true, false, false], '↑ возвращает на первый доступный');
  });

  it('↑/↓ на краю списка не заворачивают подсветку и не гасят клавишу', () => {
    const root = menu.showMenuAt(10, 10, [menu.menuAction('Первый'), menu.menuAction('Второй')], {
      keyboard: true,
    }) as unknown as ShimElement;

    const up = keydown('ArrowUp');
    assert.deepEqual(selected(root), [true, false], 'выше первого пункта двигаться некуда');
    assert.equal(up.prevented, 0, 'необработанная клавиша не гасится');

    keydown('ArrowDown');
    const down = keydown('ArrowDown');
    assert.deepEqual(selected(root), [false, true], 'на последнем пункте подсветка остаётся');
    assert.equal(down.prevented, 0, 'край списка — клавиша свободна');
  });

  it('Enter выбирает подсвеченный пункт и закрывает меню', () => {
    const chosen: string[] = [];
    const root = menu.showMenuAt(
      10,
      10,
      [
        menu.menuAction('Первый', () => chosen.push('первый')),
        menu.menuAction('Второй', () => chosen.push('второй')),
      ],
      { keyboard: true },
    ) as unknown as ShimElement;

    keydown('ArrowDown');
    const enter = keydown('Enter');

    assert.deepEqual(chosen, ['второй'], 'Enter выполняет команду подсвеченного пункта');
    assert.equal(menu.isMenuOpen(), false, 'выбор закрывает меню');
    assert.equal(enter.prevented, 1, 'Enter погашен — не активирует строку под меню');
    assert.equal(enter.handled, true, 'Enter обработан контекстом меню');
    assert.equal(rows(root).length, 2, 'строки меню не пересобирались');
  });

  it('Esc закрывает меню списка выбора', () => {
    menu.showMenuAt(10, 10, [menu.menuAction('Первый')], { keyboard: true });
    assert.equal(menu.isMenuOpen(), true, 'меню открыто');

    const escape = keydown('Escape');
    assert.equal(menu.isMenuOpen(), false, 'Esc закрывает меню');
    assert.equal(escape.prevented, 1, 'Esc принадлежит меню, а не слоям под ним');
  });

  it('профиль включён по умолчанию: меню без опции — listbox со стрелками (задача 611d47d1)', () => {
    const root = menu.showMenuAt(10, 10, [
      menu.menuAction('Первый'),
      menu.menuAction('Второй'),
    ]) as unknown as ShimElement;

    assert.equal(root.getAttribute('role'), 'listbox', 'меню само объявляет себя списком');
    assert.deepEqual(
      rows(root).map((row) => row.getAttribute('aria-selected')),
      ['true', 'false'],
      'курсор стоит на первом доступном пункте сразу',
    );

    const down = keydown('ArrowDown');
    assert.equal(down.prevented, 1, 'стрелка принадлежит меню');
    assert.equal(down.handled, true, 'событие погашено до слоёв ниже');
  });

  it('осознанный `keyboard: false` выключает профиль: нет listbox и стрелки не гасятся', () => {
    const root = menu.showMenuAt(10, 10, [menu.menuAction('Первый'), menu.menuAction('Второй')], {
      keyboard: false,
    }) as unknown as ShimElement;

    assert.equal(root.getAttribute('role'), null, 'меню не объявляет себя списком');
    assert.deepEqual(
      rows(root).map((row) => row.getAttribute('aria-selected')),
      [null, null],
      'подсветки пунктов нет',
    );

    const down = keydown('ArrowDown');
    assert.equal(down.prevented, 0, 'стрелка остаётся слоям ниже меню');
    assert.equal(down.handled, false, 'событие не гасится');
  });

  it('недоступный пункт нельзя выбрать Enter-ом', () => {
    const chosen: string[] = [];
    menu.showMenuAt(
      10,
      10,
      [
        menu.menuAction('Только доступный', () => chosen.push('ok')),
        menu.menuAction('Недоступный', () => chosen.push('bad'), { disabled: true }),
      ],
      { keyboard: true },
    );

    keydown('ArrowDown');
    keydown('Enter');

    assert.deepEqual(chosen, ['ok'], 'Enter выбрал доступный пункт, недоступный пропущен');
  });

  it('Shift+↓ и Shift+Enter работают как прежний литеральный жест (круг доработки 103d39f5)', () => {
    const chosen: string[] = [];
    const root = menu.showMenuAt(
      10,
      10,
      [
        menu.menuAction('Первый', () => chosen.push('первый')),
        menu.menuAction('Второй', () => chosen.push('второй')),
      ],
      { keyboard: true },
    ) as unknown as ShimElement;

    const down = keydown('ArrowDown', { shiftKey: true });
    assert.deepEqual(selected(root), [false, true], 'Shift+↓ двигает подсветку, как прежний жест');
    assert.equal(down.handled, true, 'Shift+↓ обработана контекстом меню');
    assert.equal(down.prevented, 1, 'Shift+↓ погашена — не двигает список под меню');

    const enter = keydown('Enter', { shiftKey: true });
    assert.deepEqual(chosen, ['второй'], 'Shift+Enter выбирает подсвеченный пункт');
    assert.equal(enter.handled, true, 'Shift+Enter обработан контекстом меню');
    assert.equal(menu.isMenuOpen(), false, 'выбор закрывает меню');
  });

  it('контекст меню снимается при закрытии: циклы открыть/закрыть не копят объявления', () => {
    const menuContexts = (): string[] =>
      keymapInternals.contextIds().filter((id) => id.startsWith('menu-'));

    for (let i = 0; i < 5; i += 1) {
      menu.showMenuAt(10, 10, [menu.menuAction('Первый')], { keyboard: true });
      assert.equal(menuContexts().length, 1, 'пока меню открыто, объявлен ровно один контекст');
      menu.closeMenu();
    }

    assert.deepEqual(menuContexts(), [], 'после закрытия объявлений menu- не остаётся');
  });
});

describe('меню: подменю с клавиатуры (решение заказчика 2026-11-28, задача 02a99e32)', () => {
  /** Открытое подменю корня (прямой ребёнок `.menu-sub`). */
  function submenu(root: ShimElement): ShimElement | null {
    return root.querySelector(':scope > .menu-sub') as ShimElement | null;
  }

  function withSubmenu(): { root: ShimElement; chosen: string[] } {
    const chosen: string[] = [];
    const root = menu.showMenuAt(
      10,
      10,
      [
        menu.menuAction('Первый', () => chosen.push('первый')),
        menu.menuSubmenu('Родитель', [
          menu.menuAction('Дочерний первый', () => chosen.push('дочерний-1')),
          menu.menuAction('Дочерний второй', () => chosen.push('дочерний-2')),
        ]),
        menu.menuAction('Третий', () => chosen.push('третий')),
      ],
      { keyboard: true },
    ) as unknown as ShimElement;
    keydown('ArrowDown');
    return { root, chosen };
  }

  it('→ раскрывает подменю пункта-родителя и ставит подсветку на его первый пункт', () => {
    const { root } = withSubmenu();
    assert.deepEqual(selected(root), [false, true, false], 'исходно подсвечен пункт-родитель');

    const right = keydown('ArrowRight');
    const sub = submenu(root);
    assert.ok(sub !== null, '→ строит подменю тем же построителем, что и наведение');
    assert.deepEqual(selected(sub as unknown as ShimElement), [true, false], 'подсветка в подменю');
    assert.equal(right.prevented, 1, '→ принадлежит меню');
    assert.equal(right.handled, true, '→ не уходит слоям под меню');
    assert.equal(menu.isMenuOpen(), true, 'меню остаётся открытым');
  });

  it('↑/↓ ходят по пунктам открытого подменю, а не по корню', () => {
    const { root } = withSubmenu();
    keydown('ArrowRight');
    const sub = submenu(root) as unknown as ShimElement;

    keydown('ArrowDown');
    assert.deepEqual(selected(sub), [false, true], '↓ двигает подсветку внутри подменю');
    assert.deepEqual(selected(root), [false, true, false], 'подсветка корня не тронута');

    keydown('ArrowUp');
    assert.deepEqual(selected(sub), [true, false], '↑ возвращает на первый пункт подменю');
  });

  it('← закрывает подменю и возвращает подсветку на пункт-родитель', () => {
    const { root } = withSubmenu();
    keydown('ArrowRight');
    assert.ok(submenu(root) !== null, 'подменю открыто');

    const left = keydown('ArrowLeft');
    assert.equal(submenu(root), null, '← убирает подменю');
    assert.deepEqual(selected(root), [false, true, false], 'подсветка вернулась на родителя');
    assert.equal(left.prevented, 1, '← принадлежит открытому подменю');
    assert.equal(menu.isMenuOpen(), true, 'меню остаётся открытым');
  });

  it('Esc снимает ровно верхний слой: сначала подменю, затем меню (требование 77319b3a)', () => {
    const { root } = withSubmenu();
    keydown('ArrowRight');
    assert.ok(submenu(root) !== null, 'подменю открыто');

    const first = keydown('Escape');
    assert.equal(submenu(root), null, 'первый Esc убирает только подменю');
    assert.equal(menu.isMenuOpen(), true, 'меню остаётся открытым');
    assert.deepEqual(
      selected(root),
      [false, true, false],
      'подсветка вернулась на пункт-родителя, курсор не потерян',
    );
    assert.equal(first.prevented, 1, 'Esc принадлежит меню, а не слоям под ним');

    const second = keydown('Escape');
    assert.equal(menu.isMenuOpen(), false, 'второй Esc закрывает меню');
    assert.equal(second.prevented, 1, 'Esc закрытого меню тоже погашен');
  });

  it('Enter на пункте-родителе раскрывает подменю, а не закрывает меню', () => {
    const { root } = withSubmenu();
    const enter = keydown('Enter');
    const sub = submenu(root);
    assert.ok(sub !== null, 'Enter раскрывает подменю пункта-родителя');
    assert.deepEqual(selected(sub as unknown as ShimElement), [true, false], 'подсветка в подменю');
    assert.equal(enter.prevented, 1, 'Enter принадлежит меню');
    assert.equal(menu.isMenuOpen(), true, 'меню не закрыто: выбора не было');
  });

  it('Space выбирает пункт подменю, как Enter', () => {
    const { chosen } = withSubmenu();
    keydown('ArrowRight');
    keydown('ArrowDown');
    const space = keydown(' ');

    assert.deepEqual(chosen, ['дочерний-2'], 'Space выполнил команду подсвеченного пункта');
    assert.equal(menu.isMenuOpen(), false, 'выбор закрывает меню');
    assert.equal(space.prevented, 1, 'Space погашен — не активирует элемент под меню');
    assert.equal(space.handled, true, 'Space обработан контекстом меню');
  });

  it('наведение мыши, снявшее подменю, не оставляет клавиатуре фантомного пункта', () => {
    const { root, chosen } = withSubmenu();
    keydown('ArrowRight');
    assert.ok(submenu(root) !== null, 'подменю открыто клавиатурой');

    // Мышь переходит на другой пункт корня: построитель подменю (тот же, что у
    // клавиатуры) снимает слой, а клавиатурная подсветка остаётся в отсоединённой
    // строке. Enter обязан ничего не исполнить (круг 3: PATCH /tasks не уходит).
    rows(root)[2]?.dispatchEvent({ type: 'mouseenter' });
    assert.equal(submenu(root), null, 'наведение мыши сняло подменю');

    const enter = keydown('Enter');
    assert.deepEqual(chosen, [], 'команда снятого пункта не исполнена');
    assert.equal(menu.isMenuOpen(), true, 'меню остаётся открытым');
    assert.equal(enter.handled, true, 'Enter всё равно принадлежит открытому меню');

    // Состояние восстановимо: ↓ снова встаёт на пункт ВИДИМОГО списка (корня).
    keydown('ArrowDown');
    assert.deepEqual(
      selected(root),
      [true, false, false],
      'подсветка снова на первом пункте корня',
    );
  });
});

describe('меню: прокрутка длинного меню (ошибка d15dfc1a)', () => {
  /** Подменный `scrollIntoView`: запоминает строки и аргументы вызовов. */
  function spyScrollIntoView(): {
    calls: Array<{ row: ShimElement; options: unknown }>;
    restore: () => void;
  } {
    const proto = ShimElement.prototype as unknown as { scrollIntoView?: unknown };
    const calls: Array<{ row: ShimElement; options: unknown }> = [];
    const had = Object.prototype.hasOwnProperty.call(proto, 'scrollIntoView');
    const previous = proto.scrollIntoView;
    (ShimElement.prototype as unknown as Record<string, unknown>)['scrollIntoView'] = function (
      this: ShimElement,
      options: unknown,
    ): void {
      calls.push({ row: this, options });
    };
    return {
      calls,
      restore: (): void => {
        if (had) proto.scrollIntoView = previous;
        else delete proto.scrollIntoView;
      },
    };
  }

  /** Открытое подменю корня (прямой ребёнок `.menu-sub`). */
  function submenuOf(root: ShimElement): ShimElement | null {
    return root.querySelector(':scope > .menu-sub') as ShimElement | null;
  }

  it('стартовая подсветка не прокручивает меню, стрелки подводят пункт в видимую область', () => {
    const spy = spyScrollIntoView();
    try {
      const items = Array.from({ length: 30 }, (_, index) => menu.menuAction(`Пункт ${index + 1}`));
      const root = menu.showMenuAt(10, 10, items) as unknown as ShimElement;
      assert.equal(
        spy.calls.length,
        0,
        'стартовый mark не двигает прокрутку: меню ещё не позиционировано',
      );

      keydown('ArrowDown');
      assert.equal(spy.calls.length, 1, '↓ подводит подсвеченный пункт в видимую область');
      assert.equal(spy.calls[0]?.row, rows(root)[1], 'прокручена именно новая строка');
      assert.deepEqual(
        spy.calls[0]?.options,
        { block: 'nearest' },
        'прокрутка минимальная — block nearest, меню не прыгает',
      );
    } finally {
      spy.restore();
    }
  });

  it('→ подводит первый пункт подменю, ← возвращает прокрутку на родителя', () => {
    const spy = spyScrollIntoView();
    try {
      const root = menu.showMenuAt(10, 10, [
        menu.menuAction('Первый'),
        menu.menuSubmenu('Родитель', [
          menu.menuAction('Дочерний первый'),
          menu.menuAction('Дочерний второй'),
        ]),
      ]) as unknown as ShimElement;
      keydown('ArrowDown');
      spy.calls.length = 0;

      keydown('ArrowRight');
      const sub = submenuOf(root);
      assert.ok(sub !== null, '→ открыло подменю');
      assert.equal(spy.calls.length, 1, '→ подводит первый пункт подменю');
      assert.equal(
        spy.calls[0]?.row,
        sub.querySelector(':scope > .menu-item'),
        'прокручен первый пункт подменю',
      );

      spy.calls.length = 0;
      keydown('ArrowLeft');
      assert.equal(spy.calls.length, 1, '← подводит пункт-родителя');
      assert.equal(spy.calls[0]?.row, rows(root)[1], 'прокручен пункт-родитель');
    } finally {
      spy.restore();
    }
  });

  it('прокрутка корня закрывает подменю; под неподвижным курсором оно не пересобирается', () => {
    const root = menu.showMenuAt(10, 10, [
      menu.menuAction('Первый'),
      menu.menuSubmenu('Родитель', [menu.menuAction('Дочерний')]),
    ]) as unknown as ShimElement;
    const parent = rows(root)[1] as ShimElement;

    parent.dispatchEvent({ type: 'mouseenter' });
    assert.ok(submenuOf(root) !== null, 'наведение мышью открывает подменю');

    root.dispatchEvent({ type: 'scroll', target: root });
    assert.equal(submenuOf(root), null, 'прокрутка корня закрывает подменю');

    // Строка проехала под неподвижным указателем: синтетический mouseenter без
    // движения мыши подменю не открывает.
    parent.dispatchEvent({ type: 'mouseenter' });
    assert.equal(
      submenuOf(root),
      null,
      'без движения указателя после прокрутки подменю не открывается',
    );

    root.dispatchEvent({ type: 'mousemove', target: root });
    parent.dispatchEvent({ type: 'mouseenter' });
    assert.ok(submenuOf(root) !== null, 'после движения указателя подменю снова открывается');
  });

  it('прокрутка самого подменю не закрывает его', () => {
    const root = menu.showMenuAt(10, 10, [
      menu.menuSubmenu('Родитель', [menu.menuAction('Дочерний первый'), menu.menuAction('Дочерний второй')]),
    ]) as unknown as ShimElement;
    rows(root)[0]?.dispatchEvent({ type: 'mouseenter' });
    const sub = submenuOf(root);
    assert.ok(sub !== null, 'подменю открыто');

    sub.dispatchEvent({ type: 'scroll', target: sub, bubbles: true });
    assert.ok(
      submenuOf(root) !== null,
      'своя прокрутка подменю — не повод его закрывать (закрывает только прокрутка корня)',
    );
  });
});
