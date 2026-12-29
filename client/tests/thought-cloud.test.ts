/**
 * Unit tests for the shared thought-cloud factory (задача b28ab6d6,
 * client/src/renderer/lib/thought-cloud.ts).
 *
 * Фабрика собирает DOM, поэтому тесты гоняются под Node с минимальным
 * DOM-шимом (как в editor-header.test.ts): проверяются структура разметки
 * по профилям, признаки состояния, обрезка названия, жесты и реэкспорт
 * канона из canvas.ts. Раскладка в тестах не выполняется — обрезка
 * названия раскладкой проверяется по инлайн-стилям и `title`-подсказке.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, mock } from 'node:test';

import {
  CLOUD_PROFILES,
  CLOUD_WIDTHS,
  CLOUD_WIDTH_CONTAINER_CLASS,
  SINGLE_CLICK_DELAY_MS,
  applyThoughtIcon,
  createThoughtCloud,
  deferSingleClick,
  resolveCloudStyle,
  resolveThoughtIcon,
  type CloudProfile,
  type ThoughtCloudInput,
  type ThoughtCloudOptions,
} from '../src/renderer/lib/thought-cloud.js';
import { ShimElement } from './dom-shim.js';

// ---------------------------------------------------------------------------
// Минимальный DOM-шим
// ---------------------------------------------------------------------------

// Прежняя копия шима хранила тег в верхнем регистре — тесты проверяли `SPAN`/`SVG`.
ShimElement.uppercaseTagNames = true;

/** Рекурсивно ищет первый элемент с указанным классом. */
function findByClass(root: ShimElement, className: string): ShimElement | undefined {
  if (root.classList.contains(className)) return root;
  for (const child of root.children) {
    const hit = findByClass(child, className);
    if (hit !== undefined) return hit;
  }
  return undefined;
}

/** Фейковое событие мыши с флагами модификаторов и учётом preventDefault. */
interface FakeMouseEvent {
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  defaultPrevented: boolean;
  propagationStopped: boolean;
  preventDefault: () => void;
  stopPropagation: () => void;
}

function mouseEvent(init: Partial<FakeMouseEvent> = {}): FakeMouseEvent {
  const e: FakeMouseEvent = {
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    defaultPrevented: false,
    propagationStopped: false,
    preventDefault: () => {
      e.defaultPrevented = true;
    },
    stopPropagation: () => {
      e.propagationStopped = true;
    },
    ...init,
  };
  return e;
}

/** Событие клавиатуры с флагами, как их читает `wireCloudGestures`. */
interface FakeKeyEvent {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  isComposing: boolean;
  defaultPrevented: boolean;
  propagationStopped: boolean;
  immediatePropagationStopped: boolean;
  /** Цель события: вложенный контрол проверяется по ней. */
  target?: unknown;
  preventDefault: () => void;
  stopPropagation: () => void;
  stopImmediatePropagation: () => void;
}

function keyEvent(init: Partial<FakeKeyEvent> = {}): FakeKeyEvent {
  const e: FakeKeyEvent = {
    key: 'Enter',
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    isComposing: false,
    defaultPrevented: false,
    propagationStopped: false,
    immediatePropagationStopped: false,
    preventDefault: () => {
      e.defaultPrevented = true;
    },
    stopPropagation: () => {
      e.propagationStopped = true;
    },
    stopImmediatePropagation: () => {
      e.immediatePropagationStopped = true;
      e.propagationStopped = true;
    },
    ...init,
  };
  return e;
}

/** Устанавливает шим DOM и window.setTimeout (таким, что mock.timers его видит). */
function installShim(): void {
  // Класс элемента — сам шим: по `instanceof HTMLElement` распознаётся
  // вложенный контрол внутри облачка (`isFromNestedControl`).
  (globalThis as Record<string, unknown>).HTMLElement = ShimElement;
  (globalThis as Record<string, unknown>).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
  };
  const win = ((globalThis as Record<string, unknown>).window ??
    ((globalThis as Record<string, unknown>).window = {})) as Record<string, unknown>;
  Object.defineProperty(win, 'setTimeout', {
    configurable: true,
    get: () => globalThis.setTimeout,
  });
  Object.defineProperty(win, 'clearTimeout', {
    configurable: true,
    get: () => globalThis.clearTimeout,
  });
}

function cloud(
  input: ThoughtCloudInput,
  options: ThoughtCloudOptions,
): ShimElement {
  return createThoughtCloud(input, options) as unknown as ShimElement;
}

const thought = (overrides: Partial<ThoughtCloudInput> = {}): ThoughtCloudInput => ({
  id: 't-1',
  title: 'Мысль',
  ...overrides,
});

installShim();

// ---------------------------------------------------------------------------
// Профили
// ---------------------------------------------------------------------------

describe('профили отображения (закрытый перечень)', () => {
  // Профиль timelapse из фабрики ушёл: на таймлапсе мысль показывает
  // собственный DOM-слой эллипсов с именами (ревизия 24.12.2026, ошибка
  // 24bd993c).
  it('перечень ровно из четырёх профилей: canvas/tree/chip/graph', () => {
    assert.deepEqual([...CLOUD_PROFILES], ['canvas', 'tree', 'chip', 'graph']);
  });

  for (const profile of CLOUD_PROFILES) {
    it(`${profile}: корень несёт data-id и маркер профиля`, () => {
      const root = cloud(thought(), { profile });
      assert.equal(root.dataset['id'], 't-1');
      assert.ok(root.classList.contains(`cloud-profile-${profile}`));
    });
  }

  // Требование cc3747f1 (задача edf978c4): фокусируемое облачко обязано иметь
  // действие — облачко без действий в Tab-порядок не встаёт.
  for (const profile of CLOUD_PROFILES) {
    it(`${profile}: без действий облачко вне Tab-порядка`, () => {
      const root = cloud(thought(), { profile });
      assert.equal(root.tabIndex, -1);
    });

    it(`${profile}: с действием облачко — точка Tab`, () => {
      const root = cloud(thought(), { profile, actions: { onClick: () => undefined } });
      assert.equal(root.tabIndex, 0);
    });
  }

  it('canvas: .cloud с иконкой и колонкой .cloud-main > .cloud-title, название в несколько строк (без инлайна)', () => {
    const root = cloud(thought(), { profile: 'canvas' });
    assert.ok(root.classList.contains('cloud'));
    const icon = findByClass(root, 'cloud-icon');
    assert.ok(icon !== undefined);
    const main = findByClass(root, 'cloud-main');
    assert.ok(main !== undefined);
    const title = findByClass(main, 'cloud-title');
    assert.ok(title !== undefined);
    assert.equal(title.style.whiteSpace ?? '', '');
  });

  it('tree: одна строка — обрезка раскладкой (nowrap + ellipsis + overflow)', () => {
    const root = cloud(thought(), { profile: 'tree' });
    const title = findByClass(root, 'cloud-title');
    assert.ok(title !== undefined);
    assert.equal(title.style.whiteSpace, 'nowrap');
    assert.equal(title.style.textOverflow, 'ellipsis');
    assert.equal(title.style.overflow, 'hidden');
  });

  it('chip: .prop-ref-cloud, значок .mini-icon и подпись .prc-title (span) с обрезкой', () => {
    const root = cloud(thought(), { profile: 'chip' });
    assert.ok(root.classList.contains('prop-ref-cloud'));
    const icon = findByClass(root, 'mini-icon');
    assert.ok(icon !== undefined);
    const title = findByClass(root, 'prc-title');
    assert.ok(title !== undefined);
    assert.equal(title.tagName, 'SPAN');
    assert.equal(title.style.whiteSpace, 'nowrap');
    assert.equal(title.style.textOverflow, 'ellipsis');
  });

  it('graph: минимальный набор — значок и подпись напрямую, без .cloud-main', () => {
    const root = cloud(thought(), { profile: 'graph' });
    assert.ok(root.classList.contains('cloud'));
    assert.ok(findByClass(root, 'cloud-icon') !== undefined);
    assert.ok(findByClass(root, 'cloud-title') !== undefined);
    assert.ok(findByClass(root, 'cloud-main') === undefined);
  });
});

// ---------------------------------------------------------------------------
// Ширина: предел места (`fixed`) или ширина контейнера (`container`)
// ---------------------------------------------------------------------------

describe('ширина облачка — предел места или ширина контейнера', () => {
  it('перечень ширин — ровно fixed и container', () => {
    assert.deepEqual([...CLOUD_WIDTHS], ['fixed', 'container']);
    assert.equal(CLOUD_WIDTH_CONTAINER_CLASS, 'cloud-width-container');
  });

  it('без опции ширины (и с fixed) корень НЕ несёт библиотечный класс', () => {
    for (const options of [{ profile: 'tree' as const }, { profile: 'chip' as const, width: 'fixed' as const }]) {
      const root = cloud(thought(), options);
      assert.ok(
        !root.classList.contains(CLOUD_WIDTH_CONTAINER_CLASS),
        'fixed (дефолт) — ширину задаёт место/контейнер, класс не нужен',
      );
    }
  });

  for (const profile of CLOUD_PROFILES) {
    it(`${profile}: width 'container' вешает библиотечный класс на корень`, () => {
      const root = cloud(thought(), { profile, width: 'container' });
      assert.ok(root.classList.contains(CLOUD_WIDTH_CONTAINER_CLASS));
      // Профиль и состояние при этом не теряются.
      assert.ok(root.classList.contains(`cloud-profile-${profile}`));
      assert.equal(root.dataset['id'], 't-1');
    });
  }

  it('однострочная обрезка имени от ширины контейнера не зависит (раскладка)', () => {
    const root = cloud(thought({ title: 'длинное имя' }), { profile: 'tree', width: 'container' });
    const title = findByClass(root, 'cloud-title');
    assert.ok(title !== undefined);
    assert.equal(title.style.textOverflow, 'ellipsis');
    assert.equal(title.title, 'длинное имя');
  });
});

// ---------------------------------------------------------------------------
// Признаки состояния
// ---------------------------------------------------------------------------

describe('признаки состояния', () => {
  it('неактуальная — бледность (.dim)', () => {
    const root = cloud(thought({ active: false }), { profile: 'canvas' });
    assert.ok(root.classList.contains('dim'));
  });

  it('в корзине — бледность + кликабельная метка корзины (.cloud-trash-badge)', () => {
    const root = cloud(thought({ marked_for_deletion: true }), { profile: 'canvas' });
    assert.ok(root.classList.contains('dim'));
    const badge = findByClass(root, 'cloud-trash-badge');
    assert.ok(badge !== undefined);
    assert.equal(badge.children[0]?.tagName, 'SVG');
    assert.equal(badge.title, 'Мысль находится в корзине. Нажмите для удаления/восстановления');
  });

  it('в корзине (chip) — компактная метка .list-trash-mark', () => {
    const root = cloud(thought({ marked_for_deletion: true }), { profile: 'chip' });
    assert.ok(root.classList.contains('dim'));
    const mark = findByClass(root, 'list-trash-mark');
    assert.ok(mark !== undefined);
    assert.equal(mark.children[0]?.tagName, 'SVG');
    assert.ok(findByClass(root, 'cloud-trash-badge') === undefined);
  });

  it('в корзине (tree) — бледность + метка корзины, как на холсте (ошибка 8bbc9542)', () => {
    // Дерево «Структур» собирает узел той же фабрикой: как только сервер
    // присылает флаг соседа (REF_COLUMNS), метка появляется без отдельной
    // отрисовки — проверяем ровно это.
    const root = cloud(thought({ marked_for_deletion: true }), { profile: 'tree' });
    assert.ok(root.classList.contains('dim'));
    const badge = findByClass(root, 'cloud-trash-badge');
    assert.ok(badge !== undefined);
    assert.equal(badge.children[0]?.tagName, 'SVG');
    assert.equal(badge.title, 'Мысль находится в корзине. Нажмите для удаления/восстановления');
  });

  it('актуальная и не в корзине — без бледности и меток', () => {
    const root = cloud(thought(), { profile: 'canvas' });
    assert.ok(!root.classList.contains('dim'));
    assert.ok(findByClass(root, 'cloud-trash-badge') === undefined);
    assert.ok(findByClass(root, 'list-trash-mark') === undefined);
  });

  it('захват чужим клиентом — рамка locked-by-other и бейдж с именем', () => {
    const root = cloud(thought(), {
      profile: 'canvas',
      lock: { holder: 'Анна', bySelf: false },
    });
    assert.ok(root.classList.contains('locked-by-other'));
    assert.ok(!root.classList.contains('locked-by-self'));
    const badge = findByClass(root, 'cloud-lock-badge');
    assert.ok(badge !== undefined);
    assert.ok(!badge.classList.contains('own'));
    assert.equal(badge.title, 'Редактирует Анна');
  });

  it('захват своим клиентом — рамка locked-by-self и мягкий бейдж .own', () => {
    const root = cloud(thought(), {
      profile: 'canvas',
      lock: { holder: null, bySelf: true },
    });
    assert.ok(root.classList.contains('locked-by-self'));
    assert.ok(!root.classList.contains('locked-by-other'));
    const badge = findByClass(root, 'cloud-lock-badge');
    assert.ok(badge !== undefined);
    assert.ok(badge.classList.contains('own'));
    assert.equal(badge.title, 'Вы редактируете эту мысль.');
  });

  it('без захвата — ни рамок, ни бейджа', () => {
    const root = cloud(thought(), { profile: 'canvas', lock: null });
    assert.ok(!root.classList.contains('locked-by-other'));
    assert.ok(!root.classList.contains('locked-by-self'));
    assert.ok(findByClass(root, 'cloud-lock-badge') === undefined);
  });
});

// ---------------------------------------------------------------------------
// Стиль и значок
// ---------------------------------------------------------------------------

describe('цвет, начертание и значок', () => {
  it('явный цвет текста применяется инлайном', () => {
    const root = cloud(thought({ fg_color: '#ff0000' }), { profile: 'canvas' });
    assert.equal(root.style.color, '#ff0000');
  });

  it('без цвета текста, но с фоном — контрастный текст по WCAG', () => {
    const root = cloud(thought({ fg_color: null, bg_color: '#222222' }), {
      profile: 'canvas',
    });
    assert.equal(root.style.background, '#222222');
    assert.equal(root.style.color, '#ffffff');
  });

  it('фон облачка не помечается классом — полоса иконки берёт его через inherit', () => {
    // Признак cloud-has-bg удалён как мёртвый (задача 1dc56942, ревизия
    // критериев 2026-09-29): фон иконочной полосы равен фону облачка всегда —
    // правилом `background: inherit`, а не условным классом. Фабрика фона
    // классом не помечает ни с фоном, ни без него.
    const withBg = cloud(thought({ bg_color: '#222222' }), { profile: 'canvas' });
    assert.ok(!withBg.classList.contains('cloud-has-bg'));

    const withoutBg = cloud(thought({ bg_color: null }), { profile: 'canvas' });
    assert.ok(!withoutBg.classList.contains('cloud-has-bg'));
  });

  it('начертание — классы font-bold/font-italic', () => {
    const root = cloud(
      thought({ font_bold: true, font_italic: true, font_underline: false }),
      { profile: 'canvas' },
    );
    assert.ok(root.classList.contains('font-bold'));
    assert.ok(root.classList.contains('font-italic'));
    assert.ok(!root.classList.contains('font-underline'));
  });

  it('эмодзи-значок — глифом в боксе; свой значок побеждает', () => {
    const root = cloud(thought({ icon: '⭐', icon_kind: 'emoji' }), { profile: 'canvas' });
    const icon = findByClass(root, 'cloud-icon');
    assert.ok(icon !== undefined);
    assert.equal(icon.textContent, '⭐');
  });

  it('без своего значка — встроенное дефолтное облачко (задача 26006db4)', () => {
    const root = cloud(thought(), { profile: 'canvas' });
    const icon = findByClass(root, 'cloud-icon');
    assert.ok(icon !== undefined);
    // Дефолт — инлайн-SVG облачка формы v1 (path + circle), а не текстовый 💭.
    const svg = icon.children[0];
    assert.ok(svg !== undefined);
    assert.equal(svg.tagName, 'SVG');
    assert.ok(svg.classList.contains('icon'), 'значок несёт класс icon (размер от контекста)');
    assert.equal(svg.getAttribute('viewBox'), '0 0 16 16');
    assert.equal(svg.children.length, 2, 'два элемента: контур-путь и кружок-хвостик');
    const [contour, tail] = svg.children;
    assert.equal(contour?.tagName, 'PATH');
    assert.equal(tail?.tagName, 'CIRCLE');
    // Контур — приглушённый серый токен темы (задача 54c82d64) инлайн-стилем:
    // `var()` в presentation-атрибутах SVG не работает, поэтому не `stroke`.
    assert.equal(contour?.style.stroke, 'var(--text-dim)', 'контур красит токен --text-dim');
    assert.equal(tail?.style.stroke, 'var(--text-dim)', 'хвостик красит токен --text-dim');
    assert.equal(contour?.getAttribute('stroke'), null, 'прежнего атрибута stroke нет');
    assert.equal(tail?.getAttribute('stroke'), null, 'прежнего атрибута stroke нет');
    assert.equal(icon.textContent, '', 'эмодзи-фолбэка 💭 больше нет');
  });

  it('значок-изображение — <img> с src и dataset для Ctrl-hover лупы', () => {
    const root = cloud(
      thought({ icon: 'etnimg://x', icon_kind: 'image', icon_attachment_id: 'a-1' }),
      { profile: 'canvas' },
    );
    const icon = findByClass(root, 'cloud-icon');
    assert.ok(icon !== undefined);
    const img = icon.children[0];
    assert.ok(img !== undefined);
    assert.equal(img.tagName, 'IMG');
    assert.equal(img.src, 'etnimg://x');
    assert.equal(img.dataset['zoomThought'], 't-1');
    assert.equal(img.dataset['zoomAttachment'], 'a-1');
  });
});

// ---------------------------------------------------------------------------
// Обрезка названия
// ---------------------------------------------------------------------------

describe('обрезка названия — раскладкой, не подсчётом символов', () => {
  const longTitle = 'Очень длинное название мысли, которое не поместится ни в одну строку дерева и чипа '.repeat(4);

  for (const profile of CLOUD_PROFILES) {
    it(`${profile}: полное имя — подсказкой (title), текст не режется в JS`, () => {
      const root = cloud(thought({ title: longTitle }), { profile });
      const title =
        profile === 'chip'
          ? findByClass(root, 'prc-title')
          : findByClass(root, 'cloud-title');
      assert.ok(title !== undefined);
      assert.equal(title.title, longTitle);
      assert.equal(title.textContent, longTitle);
    });
  }

  it('в модуле нет числовых лимитов отображаемого текста (ADR «Обрезка текста…»)', () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const src = fs.readFileSync(
      path.join(here, '..', 'src', 'renderer', 'lib', 'thought-cloud.ts'),
      'utf8',
    );
    assert.ok(!src.includes('TITLE_CLIP'), 'no TITLE_CLIP constant');
    assert.ok(!/\.slice\(0,/.test(src), 'no slice(0, N) clipping');
    assert.ok(!/\.substring\(0,/.test(src), 'no substring(0, N) clipping');
  });

  it('модуль не импортирует editor/* (грабли «Цикл импортов canvas.ts ↔ editor-модулей»)', () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const src = fs.readFileSync(
      path.join(here, '..', 'src', 'renderer', 'lib', 'thought-cloud.ts'),
      'utf8',
    );
    assert.ok(!/from ['"]\.\.\/editor\//.test(src), 'no ../editor/* imports');
    assert.ok(!/from ['"]\.\/editor\//.test(src), 'no ./editor/* imports');
  });
});

// ---------------------------------------------------------------------------
// Единые жесты
// ---------------------------------------------------------------------------

describe('единые жесты (клик / двойной клик / Ctrl+клик / контекстное меню)', () => {
  it('одиночный клик отложен на время двойного и вызывает onClick с id', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      let opened: string | null = null;
      const root = cloud(thought(), {
        profile: 'canvas',
        actions: { onClick: (id) => (opened = id) },
      });
      root.fire('click', mouseEvent());
      assert.equal(opened, null, 'действие ждёт двойного клика');
      mock.timers.tick(SINGLE_CLICK_DELAY_MS + 10);
      assert.equal(opened, 't-1');
    } finally {
      mock.timers.reset();
    }
  });

  it('двойной клик отменяет отложенный одиночный и вызывает onDoubleClick', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      let opened: string | null = null;
      let focused: string | null = null;
      const root = cloud(thought(), {
        profile: 'canvas',
        actions: { onClick: (id) => (opened = id), onDoubleClick: (id) => (focused = id) },
      });
      root.fire('click', mouseEvent());
      root.fire('dblclick', mouseEvent());
      mock.timers.tick(SINGLE_CLICK_DELAY_MS + 10);
      assert.equal(opened, null, 'одиночный клик отменён');
      assert.equal(focused, 't-1');
    } finally {
      mock.timers.reset();
    }
  });

  it('Ctrl+клик вызывает onCtrlClick сразу и не запускает onClick', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      let opened: string | null = null;
      let toggled: string | null = null;
      const root = cloud(thought(), {
        profile: 'canvas',
        actions: { onClick: (id) => (opened = id), onCtrlClick: (id) => (toggled = id) },
      });
      root.fire('click', mouseEvent({ ctrlKey: true }));
      assert.equal(toggled, 't-1');
      mock.timers.tick(SINGLE_CLICK_DELAY_MS + 10);
      assert.equal(opened, null);
    } finally {
      mock.timers.reset();
    }
  });

  it('двойной клик с модификатором игнорируется', () => {
    let focused: string | null = null;
    const root = cloud(thought(), {
      profile: 'canvas',
      actions: { onDoubleClick: (id) => (focused = id) },
    });
    root.fire('dblclick', mouseEvent({ ctrlKey: true }));
    assert.equal(focused, null);
  });

  it('контекстное меню — preventDefault и общее действие с событием и id', () => {
    let menuFor: string | null = null;
    let sawEvent = false;
    const root = cloud(thought(), {
      profile: 'canvas',
      actions: {
        onContextMenu: (_e, id) => {
          sawEvent = true;
          menuFor = id;
        },
      },
    });
    const e = mouseEvent();
    root.fire('contextmenu', e);
    assert.equal(e.defaultPrevented, true);
    assert.equal(sawEvent, true);
    assert.equal(menuFor, 't-1');
  });

  it('contextmenu ровно один раз вызывает onContextMenu (ошибка ffc173c9)', () => {
    let calls = 0;
    let menuFor: string | null = null;
    const root = cloud(thought(), {
      profile: 'tree',
      actions: {
        onContextMenu: (_e, id) => {
          calls += 1;
          menuFor = id;
        },
      },
    });
    root.fire('contextmenu', mouseEvent());
    assert.equal(calls, 1);
    assert.equal(menuFor, 't-1');
  });

  it('без onContextMenu системное меню НЕ подавляется (мёртвый ПКМ, ffc173c9)', () => {
    // Облачко с действиями, но без меню мысли: `preventDefault()` гасил
    // браузерное меню, а своего не было — правый клик ничего не делал.
    const root = cloud(thought(), {
      profile: 'tree',
      actions: { onClick: () => undefined },
    });
    const e = mouseEvent();
    root.fire('contextmenu', e);
    assert.equal(e.defaultPrevented, false, 'системное меню остаётся доступным');
  });

  it('onContextMenu не срабатывает на левый клик и Ctrl+клик (только ПКМ)', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      let calls = 0;
      const root = cloud(thought(), {
        profile: 'tree',
        actions: {
          onClick: () => undefined,
          onCtrlClick: () => undefined,
          onContextMenu: () => {
            calls += 1;
          },
        },
      });
      root.fire('click', mouseEvent());
      root.fire('click', mouseEvent({ ctrlKey: true }));
      mock.timers.tick(SINGLE_CLICK_DELAY_MS + 10);
      assert.equal(calls, 0);
    } finally {
      mock.timers.reset();
    }
  });

  it('клик по метке корзины — stopPropagation и onTrashBadgeClick вместо открытия', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      let opened: string | null = null;
      let dialogFor: string | null = null;
      const root = cloud(thought({ marked_for_deletion: true }), {
        profile: 'canvas',
        actions: { onClick: (id) => (opened = id), onTrashBadgeClick: (id) => (dialogFor = id) },
      });
      const badge = findByClass(root, 'cloud-trash-badge');
      assert.ok(badge !== undefined);
      const e = mouseEvent();
      badge.fire('click', e);
      assert.equal(e.propagationStopped, true);
      assert.equal(dialogFor, 't-1');
      mock.timers.tick(SINGLE_CLICK_DELAY_MS + 10);
      assert.equal(opened, null);
    } finally {
      mock.timers.reset();
    }
  });

  it('кнопка удаления чипа — onRemove и stopPropagation', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      let removed: string | null = null;
      let opened: string | null = null;
      const root = cloud(thought(), {
        profile: 'chip',
        actions: { onClick: (id) => (opened = id), onRemove: (id) => (removed = id) },
      });
      const btn = findByClass(root, 'st-f-clear-inline');
      assert.ok(btn !== undefined, 'кнопка удаления есть');
      assert.equal(btn.title, 'Убрать из значения');
      const e = mouseEvent();
      btn.fire('click', e);
      assert.equal(e.propagationStopped, true);
      assert.equal(removed, 't-1');
      mock.timers.tick(SINGLE_CLICK_DELAY_MS + 10);
      assert.equal(opened, null);
    } finally {
      mock.timers.reset();
    }
  });

  it('без onRemove кнопка удаления чипа не рисуется', () => {
    const root = cloud(thought(), { profile: 'chip', actions: { onClick: () => undefined } });
    assert.ok(findByClass(root, 'st-f-clear-inline') === undefined);
  });

  it('бейдж захвата подавляет собственные клики (stopPropagation)', () => {
    const root = cloud(thought(), {
      profile: 'canvas',
      lock: { holder: 'Анна', bySelf: false },
      actions: { onClick: () => undefined },
    });
    const badge = findByClass(root, 'cloud-lock-badge');
    assert.ok(badge !== undefined);
    for (const type of ['click', 'dblclick', 'contextmenu'] as const) {
      const e = mouseEvent();
      badge.fire(type, e);
      assert.equal(e.propagationStopped, true, `${type} подавлен`);
    }
  });
});

// ---------------------------------------------------------------------------
// Канон и реэкспорт
// ---------------------------------------------------------------------------

describe('канон стиля/значка', () => {
  it('resolveCloudStyle возвращает поля fg/bg и четыре флага начертания', () => {
    const style = resolveCloudStyle({
      type_id: null,
      fg_color: null,
      bg_color: null,
      font_bold: null,
      font_italic: null,
      font_underline: null,
      font_strike: null,
    });
    assert.deepEqual(Object.keys(style).sort(), [
      'bg',
      'bold',
      'fg',
      'italic',
      'strike',
      'underline',
    ]);
    assert.equal(style.fg, null);
    assert.equal(style.bg, null);
    assert.equal(style.bold, false);
  });

  it('resolveThoughtIcon без своего значка и без типа — null + emoji (рисуется дефолтное облачко)', () => {
    assert.deepEqual(resolveThoughtIcon({ icon: null, icon_kind: 'emoji', type_id: null }), {
      icon: null,
      kind: 'emoji',
      color: null,
    });
  });

  it('applyThoughtIcon рисует глиф в бокс', () => {
    const box = new ShimElement('span');
    applyThoughtIcon(box as unknown as HTMLElement, {
      icon: '🧠',
      icon_kind: 'emoji',
      type_id: null,
    });
    assert.equal(box.textContent, '🧠');
  });

  it('applyThoughtIcon без значка рисует встроенное облачко, эмодзи-фолбэка нет', () => {
    const box = new ShimElement('span');
    applyThoughtIcon(box as unknown as HTMLElement, {
      icon: null,
      icon_kind: 'emoji',
      type_id: null,
    });
    const svg = box.children[0];
    assert.ok(svg !== undefined);
    assert.equal(svg.tagName, 'SVG');
    assert.equal(svg.getAttribute('viewBox'), '0 0 16 16');
    assert.equal(box.textContent, '');
  });

  it('deferSingleClick срабатывает по SINGLE_CLICK_DELAY_MS и отменяется cancel()', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      let fired = 0;
      const handle = deferSingleClick(() => {
        fired++;
      });
      handle.cancel();
      mock.timers.tick(SINGLE_CLICK_DELAY_MS + 10);
      assert.equal(fired, 0, 'cancel гасит таймер');
      deferSingleClick(() => {
        fired++;
      });
      mock.timers.tick(SINGLE_CLICK_DELAY_MS + 10);
      assert.equal(fired, 1);
    } finally {
      mock.timers.reset();
    }
  });

  it('канон стиля/значка живёт только в фабрике — холст его не реэкспортирует', () => {
    // После перевода всех мест на фабрику (веха 2) холст больше не
    // реэкспортирует канон: единственный публичный путь к нему — сам модуль
    // `lib/thought-cloud.ts` (нарушения ловит сторож guard-thought-cloud).
    const src = fs.readFileSync(
      path.resolve(import.meta.dirname, '..', 'src', 'renderer', 'canvas', 'canvas.ts'),
      'utf8',
    );
    assert.ok(
      !/export\s*\{\s*[\s\S]*?(?:applyCloudStyle|applyThoughtIcon|resolveCloudStyle|resolveThoughtIcon)/.test(
        src,
      ),
      'canvas.ts must not re-export the cloud canon',
    );
  });
});

describe('клавиатурные жесты облачка (требование 0d64d860)', () => {
  it('Enter и Space на облачке вне карты — одиночный клик сразу, без задержки', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const opened: string[] = [];
      const root = cloud(thought(), {
        profile: 'tree',
        actions: { onClick: (id) => opened.push(id) },
      });
      const enter = keyEvent();
      root.fire('keydown', enter);
      assert.deepEqual(opened, ['t-1'], 'Enter сработал сразу, без тика таймера');
      assert.equal(enter.defaultPrevented, true, 'прокрутка/сабмит не происходят');
      assert.equal(enter.immediatePropagationStopped, true, 'вторые обработчики не дублируют');

      const space = keyEvent({ key: ' ' });
      root.fire('keydown', space);
      assert.deepEqual(opened, ['t-1', 't-1'], 'Space — тот же одиночный клик');
      mock.timers.tick(SINGLE_CLICK_DELAY_MS + 10);
      assert.equal(opened.length, 2, 'отложенный клик из keydown не появляется');
    } finally {
      mock.timers.reset();
    }
  });

  it('Ctrl+Enter и Cmd+Enter — действие двойного клика, а не одиночного', () => {
    const calls: string[] = [];
    const root = cloud(thought(), {
      profile: 'tree',
      actions: {
        onClick: () => calls.push('click'),
        onDoubleClick: () => calls.push('double'),
      },
    });
    root.fire('keydown', keyEvent({ ctrlKey: true }));
    root.fire('keydown', keyEvent({ metaKey: true }));
    assert.deepEqual(calls, ['double', 'double'], 'оба модификатора дают двойной жест');
  });

  it('Enter отменяет отложенный одиночный клик мыши (двойной активации нет)', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      let calls = 0;
      const root = cloud(thought(), {
        profile: 'chip',
        actions: { onClick: () => (calls += 1) },
      });
      root.fire('click', mouseEvent());
      root.fire('keydown', keyEvent());
      mock.timers.tick(SINGLE_CLICK_DELAY_MS + 10);
      assert.equal(calls, 1, 'клик мыши погашен, сработал только жест клавиатуры');
    } finally {
      mock.timers.reset();
    }
  });

  it('облачко НА карте жестов не получает (навигация холста)', () => {
    const opened: string[] = [];
    const root = cloud(thought(), {
      profile: 'canvas',
      actions: { onClick: (id) => opened.push(id), onDoubleClick: (id) => opened.push(`d:${id}`) },
    });
    root.fire('keydown', keyEvent());
    root.fire('keydown', keyEvent({ ctrlKey: true }));
    assert.deepEqual(opened, []);
  });

  it('узел мини-графа сохраняет свой контракт (жест компонента не подключается)', () => {
    const opened: string[] = [];
    const root = cloud(thought(), {
      profile: 'graph',
      actions: { onClick: (id) => opened.push(id) },
    });
    root.fire('keydown', keyEvent());
    assert.deepEqual(opened, [], 'клавиатуру узла ведёт editor/mini-graph.ts');
    assert.equal(root.hasAttribute('data-cloud-keys'), false);
  });

  it('чип значения без двойного действия: Ctrl+Enter молчит, как двойной клик мыши', () => {
    const calls: string[] = [];
    const root = cloud(thought(), {
      profile: 'chip',
      navigation: false,
      actions: { onClick: () => calls.push('click') },
    });
    root.fire('keydown', keyEvent({ ctrlKey: true }));
    assert.deepEqual(calls, [], 'navigation:false — двойного действия нет');
  });

  it('Shift/Alt+Enter и Ctrl+Space чужие: жест не срабатывает', () => {
    const calls: string[] = [];
    const root = cloud(thought(), {
      profile: 'tree',
      actions: { onClick: () => calls.push('click'), onDoubleClick: () => calls.push('double') },
    });
    root.fire('keydown', keyEvent({ shiftKey: true }));
    root.fire('keydown', keyEvent({ altKey: true }));
    root.fire('keydown', keyEvent({ key: ' ', ctrlKey: true }));
    assert.deepEqual(calls, []);
  });

  it('ARIA: вне карты — кнопка с именем мысли, на карте роли нет', () => {
    const tree = cloud(thought({ title: 'Мысль про жесты' }), {
      profile: 'tree',
      actions: { onClick: () => undefined },
    });
    assert.equal(tree.getAttribute('role'), 'button');
    assert.equal(tree.getAttribute('aria-label'), 'Мысль про жесты');
    assert.equal(tree.getAttribute('data-cloud-keys'), '1');

    const chip = cloud(thought({ title: 'Чип' }), {
      profile: 'chip',
      navigation: false,
      actions: { onClick: () => undefined },
    });
    assert.equal(chip.getAttribute('role'), 'button');
    assert.equal(chip.getAttribute('aria-label'), 'Чип');

    const canvas = cloud(thought(), {
      profile: 'canvas',
      actions: { onClick: () => undefined },
    });
    assert.equal(canvas.getAttribute('role'), null, 'на карте облачко не кнопка');
    assert.equal(canvas.hasAttribute('data-cloud-keys'), false);
  });

  it('Enter/Space из вложенной кнопки чипа не активируют облачко и не гасятся', () => {
    // Блокер приёмки eb0a132c: «✕» удаления значения — настоящая кнопка внутри
    // облачка; жест облачка не имеет права её перехватывать.
    const calls: string[] = [];
    const root = cloud(thought(), {
      profile: 'chip',
      actions: {
        onClick: () => calls.push('click'),
        onDoubleClick: () => calls.push('double'),
      },
    });
    const removeButton = document.createElement('button') as unknown as ShimElement;
    removeButton.classList.add('st-f-clear-inline');
    root.append(removeButton);

    for (const key of ['Enter', ' ', 'Spacebar']) {
      const event = keyEvent({ key, target: removeButton });
      root.fire('keydown', event);
      assert.equal(event.defaultPrevented, false, `«${key}» с кнопки не гасится жестом`);
      assert.equal(event.immediatePropagationStopped, false, 'событие доходит до кнопки');
    }
    assert.deepEqual(calls, [], 'жест облачка не сработал');
  });

  it('вложенный контрол распознаётся по роли, tabindex и contenteditable', () => {
    const calls: string[] = [];
    const root = cloud(thought(), {
      profile: 'chip',
      actions: { onClick: () => calls.push('click') },
    });
    const roleButton = document.createElement('span') as unknown as ShimElement;
    roleButton.setAttribute('role', 'button');
    const tabbable = document.createElement('span') as unknown as ShimElement;
    tabbable.setAttribute('tabindex', '0');
    const editable = document.createElement('span') as unknown as ShimElement;
    editable.setAttribute('contenteditable', 'true');
    for (const child of [roleButton, tabbable, editable]) {
      root.append(child);
      const event = keyEvent({ target: child });
      root.fire('keydown', event);
      assert.equal(event.defaultPrevented, false, 'событие остаётся вложенному контролу');
    }
    assert.deepEqual(calls, []);
  });

  it('обычный потомок (подпись) — не контрол: жест облачка работает', () => {
    const calls: string[] = [];
    const root = cloud(thought(), {
      profile: 'chip',
      actions: { onClick: (id) => calls.push(id) },
    });
    const label = document.createElement('span') as unknown as ShimElement;
    root.append(label);
    const event = keyEvent({ target: label });
    root.fire('keydown', event);
    assert.deepEqual(calls, ['t-1']);
    assert.equal(event.defaultPrevented, true);
  });
});

// Тип профиля на месте — статическая проверка перечня.
const _allProfiles: CloudProfile[] = ['canvas', 'tree', 'chip', 'graph'];
void _allProfiles;
