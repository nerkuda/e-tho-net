/**
 * Юнит-тесты общего пикера сущностей (client/src/renderer/lib/entity-picker.ts,
 * ADR «выбор сущности — один пикер на типы мыслей, типы связей и мысли»;
 * задача ae0d4ffb вехи 3 версии 0.8.2).
 *
 * Два слоя:
 *  1. Чистая логика списка — `visibleEntityIds` (правило «пустой поиск
 *     показывает ВЕСЬ каталог», включая типы верхнего уровня, у которых
 *     родитель — исключённый из `options` корень иерархии), отступ строк,
 *     каталоги типов. Гоняется без DOM.
 *  2. Встроенное комбо (`buildEntityCombo`) — под минимальным DOM-шимом (тот
 *     же подход, что у suggest-dropdown.test.ts). Проверяется, что фокус на
 *     пустом поле и каретка ▾ показывают полный каталог ОДИН раз (регрессия
 *     двойного списка), что строки — облачка с иерархическим отступом и
 *     тогглом, что у типа связи есть свотч и подпись «прямое / обратное», и
 *     что строка «Создать новый» вызывает `onCreateNew`.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { LinkType, ThoughtType } from '@etn/shared';

import {
  buildEntityChipField,
  buildEntityCombo,
  filterEntityOptions,
  linkPropertyEntityOptions,
  linkTypeEntityOptions,
  normalizeParentTypeId,
  pickEntitiesModal,
  thoughtTypeEntityOptions,
  typeRowIndentSteps,
  visibleEntityIds,
  type EntityChipFieldOptions,
  type EntityOption,
} from '../src/renderer/lib/entity-picker.js';
import {
  buildPropertyListRows,
  type PropertyRegistryRow,
} from '../src/renderer/lib/property-list.js';
import { store } from '../src/renderer/state.js';
import { dispatchKeyEvent } from '../src/renderer/lib/keymap.js';
import { ShimElement } from './dom-shim.js';
import { pressThroughDispatcher } from './key-press.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

// ---------------------------------------------------------------------------
// Каталоги типов
// ---------------------------------------------------------------------------

function tt(
  id: string,
  name: string,
  parentId: string | null,
  extra: Partial<ThoughtType> = {},
): ThoughtType {
  return {
    id,
    name,
    parent_id: parentId,
    is_root: false,
    icon: null,
    icon_kind: 'emoji',
    fg_color: null,
    bg_color: null,
    font_bold: null,
    font_italic: null,
    font_underline: null,
    font_strike: null,
    description: null,
    comment_template_md: null,
    version: 1,
    created_at: '',
    updated_at: '',
    created_by: '',
    ...extra,
  };
}

function lt(id: string, parentId: string | null, extra: Partial<LinkType> = {}): LinkType {
  return {
    id,
    name_forward: `f${id}`,
    name_reverse: `r${id}`,
    parent_id: parentId,
    is_root: false,
    color: null,
    style: null,
    width: null,
    description: null,
    version: 1,
    created_at: '',
    updated_at: '',
    created_by: '',
    ...extra,
  };
}

/** root → (a → b), c — плоское дерево из двух уровней. */
const ROOT = tt('root', 'основной тип', 'root', { is_root: true });
const A = tt('a', 'Проект', 'root');
const B = tt('b', 'Задача', 'a');
const C = tt('c', 'Архив', 'root');
const THOUGHT_TYPES = [ROOT, A, B, C];

const LINK_ROOT = lt('lroot', 'lroot', { is_root: true });
const LINK_A = lt('la', 'lroot');
const LINK_B = lt('lb', 'la', { color: '#123456', style: 'dashed', width: 3 });
const LINK_TYPES = [LINK_ROOT, LINK_A, LINK_B];

// ---------------------------------------------------------------------------
// Чистая логика
// ---------------------------------------------------------------------------

describe('entity-picker: каталоги типов без корня иерархии', () => {
  it('thoughtTypeEntityOptions убирает корень и сдвигает глубины', () => {
    const options = thoughtTypeEntityOptions(THOUGHT_TYPES);
    assert.deepEqual(
      options.map((o) => [o.id, o.depth, o.parentId]),
      [
        ['c', 1, 'root'],
        ['a', 1, 'root'],
        ['b', 2, 'a'],
      ],
    );
    assert.ok(options.every((o) => o.selectable === true));
    // Облачко резолвит значок/цвета/начертание по типу.
    assert.ok(options.every((o) => o.cloud?.type_id === o.id));
  });

  it('linkTypeEntityOptions подписывает «прямое / обратное» и несёт свотч', () => {
    const options = linkTypeEntityOptions(LINK_TYPES);
    assert.deepEqual(options.map((o) => o.id), ['la', 'lb']);
    assert.deepEqual(options.map((o) => o.depth), [1, 2]);
    assert.equal(options[0]!.title, 'fla / rla');
    assert.deepEqual(options[1]!.line, { color: '#123456', style: 'dashed', width: 3 });
    // Обратное имя остаётся доступным для поиска.
    assert.equal(options[0]!.searchText, 'rla');
  });
});

describe('entity-picker: пустой поиск показывает весь каталог', () => {
  const options = thoughtTypeEntityOptions(THOUGHT_TYPES);
  const noneExpanded = new Set<string>();

  it('иерархический каталог: верхний уровень виден, хотя корня нет в options', () => {
    // Регрессия: `parentId` верхнеуровневых типов ссылается на корень
    // иерархии, исключённый из options (`thoughtTypeEntityOptions`), поэтому
    // без правила «отсутствующий родитель раскрыт» верхний уровень пропадал
    // и по пустому запросу оставался только потомок a → b.
    const visible = visibleEntityIds(options, '', noneExpanded);
    assert.deepEqual([...visible].sort(), ['a', 'c']);
  });

  it('плоский каталог: все варианты без родителя видны', () => {
    const flat: EntityOption[] = [
      { id: 'x', title: 'X', parentId: null, selectable: true, cloud: { id: 'x', title: 'X' } },
      { id: 'y', title: 'Y', selectable: true, cloud: { id: 'y', title: 'Y' } },
    ];
    assert.deepEqual([...visibleEntityIds(flat, '', noneExpanded)], ['x', 'y']);
  });

  it('раскрытый родитель открывает потомков, свёрнутый — нет', () => {
    assert.deepEqual([...visibleEntityIds(options, '', new Set(['a']))].sort(), ['a', 'b', 'c']);
    assert.deepEqual([...visibleEntityIds(options, '', noneExpanded)].sort(), ['a', 'c']);
  });

  it('непустой поиск оставляет совпадения с цепочкой предков', () => {
    const visible = visibleEntityIds(options, 'зада', noneExpanded);
    assert.deepEqual([...visible].sort(), ['a', 'b']);
  });

  it('отступ строки: верхний уровень — 0 шагов, потомок — 1', () => {
    assert.equal(typeRowIndentSteps(1), 0);
    assert.equal(typeRowIndentSteps(2), 1);
    assert.equal(typeRowIndentSteps(undefined), 0);
  });
});

describe('entity-picker: filterEntityOptions сужает каталог по вводу (ошибка 698800be)', () => {
  const options = thoughtTypeEntityOptions(THOUGHT_TYPES);

  it('пустой и пробельный запросы возвращают весь каталог', () => {
    assert.deepEqual(
      filterEntityOptions(options, '').map((o) => o.id).sort(),
      ['a', 'b', 'c'],
    );
    assert.deepEqual(
      filterEntityOptions(options, '   ').map((o) => o.id).sort(),
      ['a', 'b', 'c'],
    );
  });

  it('совпадение по подстроке title, регистр не важен', () => {
    assert.deepEqual(
      filterEntityOptions(options, 'зад').map((o) => o.id),
      ['b'],
    );
    assert.deepEqual(
      filterEntityOptions(options, 'ПРОЕКТ').map((o) => o.id),
      ['a'],
    );
    // Пробелы по краям срезаются.
    assert.deepEqual(
      filterEntityOptions(options, '  проект  ').map((o) => o.id),
      ['a'],
    );
  });

  it('совпадение по searchText (обратное имя типа связи)', () => {
    const links = linkTypeEntityOptions(LINK_TYPES);
    assert.deepEqual(
      filterEntityOptions(links, 'rlb').map((o) => o.id),
      ['lb'],
    );
    // Прямое имя тоже находится.
    assert.deepEqual(
      filterEntityOptions(links, 'fla').map((o) => o.id),
      ['la'],
    );
  });

  it('нет совпадений — пустой список, исходный массив не мутируется', () => {
    assert.deepEqual(filterEntityOptions(options, 'неттакого'), []);
    const before = [...options];
    filterEntityOptions(options, 'зад');
    assert.deepEqual(options, before);
  });
});

// ---------------------------------------------------------------------------
// DOM-шим
// ---------------------------------------------------------------------------

interface ShimWindow {
  innerWidth: number;
  innerHeight: number;
  addEventListener(type: string, listener: (event: any) => void, capture?: boolean): void;
  removeEventListener(type: string, listener: (event: any) => void, capture?: boolean): void;
}

function installShim(): { body: ShimElement; pressEscape: () => void } {
  const body = new ShimElement('body');
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    body,
    // Шим не ведёт учёт фокуса браузера: `activeElement` читает модуль под
    // тестом, а тест выставляет его сам (`setActive`) — иначе фокус «повисает».
    activeElement: body,
  };
  /** Слушатели `window` — каркас диалога вешает сюда Esc и Ctrl+Enter. */
  const windowListeners: Array<{ type: string; listener: (event: any) => void }> = [];
  const win: ShimWindow = {
    innerWidth: 1200,
    innerHeight: 800,
    addEventListener: (type, listener) => {
      windowListeners.push({ type, listener });
    },
    removeEventListener: (type, listener) => {
      const index = windowListeners.findIndex((l) => l.type === type && l.listener === listener);
      if (index >= 0) windowListeners.splice(index, 1);
    },
  };
  (globalThis as any).window = win;
  /** Нажатие Esc — реальный путь каркаса: его `keydown`-слушатель закрывает диалог. */
  const pressEscape = (): void => {
    const event = {
      key: 'Escape',
      repeat: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      altKey: false,
      defaultPrevented: false,
      preventDefault: () => {
        event.defaultPrevented = true;
      },
    };
    pressThroughDispatcher(event);
  };
  return { body, pressEscape };
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

/** Активный элемент документа — как его видит браузер (шим его не считает). */
function setActive(element: ShimElement): void {
  (globalThis as any).document.activeElement = element;
}

/** Потеря фокуса в браузере: активный узел исчез из DOM — фокус ушёл на `<body>`. */
function loseFocusToBody(body: ShimElement): void {
  setActive(body);
}

function mousedownEvent(target: unknown): any {
  return { target, preventDefault: () => undefined, stopPropagation: () => undefined };
}

/** Строки открытого списка (класс `type-combo-item`). */
function itemRows(body: ShimElement): ShimElement[] {
  const list = body.children.find((c) => c.classList.contains('type-combo-list'));
  if (list === undefined) return [];
  return list.children.filter((c) => c.classList.contains('type-combo-item'));
}

/** Id-облачка строки (для проверки отсутствия дублей). */
function cloudIds(body: ShimElement): string[] {
  return itemRows(body)
    .map((row) => row.children.find((c) => c.classList.contains('prop-ref-cloud'))?.dataset['id'])
    .filter((id): id is string => id !== undefined);
}

/** Рекурсивный поиск первого элемента по классу (поле выбора вложено в рамку
 *  `.entity-combo-field`, поэтому прямой перебор детей корня не годится). */
function findByClass(root: ShimElement, cls: string): ShimElement | undefined {
  if (root.classList.contains(cls)) return root;
  for (const child of root.children) {
    const found = findByClass(child, cls);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** Все элементы с классом (для проверки отсутствия/наличия частей). */
function findAllByClass(root: ShimElement, cls: string): ShimElement[] {
  const out: ShimElement[] = [];
  if (root.classList.contains(cls)) out.push(root);
  for (const child of root.children) out.push(...findAllByClass(child, cls));
  return out;
}

/** Кнопка «Выбрать» футера одиночного пикера (правило 6, ошибка d1a009fa). */
function pickSelectButton(root: ShimElement): ShimElement {
  const btn = findAllByClass(root, 'ui-btn')
    .filter((b) => !b.classList.contains('ui-btn--icon'))
    .find((b) => b.textContent === 'Выбрать');
  assert.ok(btn !== undefined, 'в футере одиночного пикера есть «Выбрать»');
  return btn!;
}

/** Части поля одиночного выбора. */
function parts(combo: { root: HTMLElement }): {
  input: ShimElement;
  caret: ShimElement;
  pick: ShimElement;
  field: ShimElement;
  valueHost: ShimElement;
} {
  const root = combo.root as unknown as ShimElement;
  const input = findByClass(root, 'entity-combo-input');
  const caret = findByClass(root, 'entity-combo-caret');
  const pick = findByClass(root, 'entity-combo-pick');
  const field = findByClass(root, 'entity-combo-field');
  const valueHost = findByClass(root, 'entity-combo-value');
  assert.ok(input !== undefined, 'в комбо есть строка ввода');
  assert.ok(caret !== undefined, 'в комбо есть каретка');
  assert.ok(pick !== undefined, 'в комбо есть кнопка «…»');
  assert.ok(field !== undefined, 'в комбо есть рамка поля');
  assert.ok(valueHost !== undefined, 'в комбо есть хост значения');
  return { input, caret, pick, field, valueHost };
}

/** Облачко значения в поле (класс `.prop-ref-cloud`), или `undefined`. */
function valueCloud(combo: { root: HTMLElement }): ShimElement | undefined {
  const root = combo.root as unknown as ShimElement;
  return findByClass(root, 'prop-ref-cloud');
}

// ---------------------------------------------------------------------------
// Встроенное комбо: каталог, каретка, иерархия, создание
// ---------------------------------------------------------------------------

// Ошибка 11f14a81: пикеры мыслей — живой поиск. Режим обязан передаваться
// явно (`search`), иначе серверный дефолт `dedupe` отсекает инфиксных
// кандидатов и словоформы wildcard-синонимов.
describe('entity-picker: живой поиск мыслей — mode=search (ошибка 11f14a81)', () => {
  it('комбо мысли передаёт mode=search в findDuplicates', async () => {
    installShim();
    const modes: Array<string | undefined> = [];
    (globalThis as any).window.etn = {
      thoughts: {
        findDuplicates: async (
          _networkId: string,
          _title: string,
          _synonyms?: string[],
          _typeIds?: string[],
          mode?: string,
        ) => {
          modes.push(mode);
          return [];
        },
        get: async () => {
          throw new Error('id-lookup не ожидался: запрос текстовый');
        },
      },
    };
    const combo = buildEntityCombo({
      networkId: 'n',
      kind: 'thoughts',
      value: null,
      onChange: () => undefined,
    });
    const { input } = parts(combo);
    input.emit('focus');
    await flush();
    input.value = 'Багфикс';
    input.emit('input');
    await flush();
    assert.deepEqual(modes, ['search'], 'пикер запрашивает живой поиск');
    combo.dispose();
  });
});

describe('entity-picker: встроенное комбо', () => {
  it('setDisabled выключает ввод и выбор после сборки (ошибка 4f18d9f5)', () => {
    installShim();
    store.update({ thoughtTypes: THOUGHT_TYPES });
    const combo = buildEntityCombo({ networkId: 'n', kind: 'link-types', value: null, onChange: () => undefined });
    const { input, pick } = parts(combo);

    combo.setDisabled(true);
    assert.equal(input.disabled, true, 'ввод выключен');
    assert.equal(pick.disabled, true, 'кнопка выбора выключена');
    assert.ok((combo.root as unknown as ShimElement).classList.contains('disabled'));

    combo.setDisabled(false);
    assert.equal(input.disabled, false, 'ввод снова доступен');
    assert.equal(pick.disabled, false, 'кнопка выбора снова доступна');
  });

  it('фокус на пустом поле показывает весь каталог, включая верхний уровень', async () => {
    const { body } = installShim();
    store.update({ thoughtTypes: THOUGHT_TYPES });
    const combo = buildEntityCombo({ networkId: 'n', kind: 'thought-types', value: null, emptyLabel: 'без типа', onChange: () => undefined });
    const { input } = parts(combo);
    input.emit('focus');
    await flush();
    assert.deepEqual(cloudIds(body), ['c', 'a'], 'верхний уровень виден; потомок свёрнутого a скрыт');
  });

  it('каретка ▾ не дублирует каталог (единственный источник, регрессия двойного списка)', async () => {
    const { body } = installShim();
    store.update({ thoughtTypes: THOUGHT_TYPES });
    const combo = buildEntityCombo({ networkId: 'n', kind: 'thought-types', value: null, emptyLabel: 'без типа', onChange: () => undefined });
    const { input, caret } = parts(combo);
    // Поле пустое: ручное открытие раньше будило и «empty»-, и «typed»-источник,
    // и каталог рисовался дважды.
    caret.emit('mousedown', mousedownEvent(caret));
    caret.emit('click');
    await flush();
    const ids = cloudIds(body);
    assert.deepEqual(ids, ['c', 'a'], 'каталог показан один раз, без повторов');
    assert.equal(new Set(ids).size, ids.length, 'дублей нет');
    assert.equal(input.value, '', 'каретка не подставляет текст');
  });

  it('строка типа — облачко с иерархическим отступом; тоггл раскрывает потомков', async () => {
    const { body } = installShim();
    store.update({ thoughtTypes: THOUGHT_TYPES });
    const combo = buildEntityCombo({ networkId: 'n', kind: 'thought-types', value: null, onChange: () => undefined });
    const { input } = parts(combo);
    input.emit('focus');
    await flush();
    const rows = itemRows(body);
    // c, a — строки первого уровня; у каждой есть колонка тоггла/листа.
    const rowA = rows.find((r) => r.children.some((c) => c.dataset['id'] === 'a'));
    assert.ok(rowA !== undefined, 'строка типа a есть');
    assert.equal(rowA!.style.paddingLeft, '8px', 'верхний уровень — без отступа');
    const cloud = rowA!.children.find((c) => c.classList.contains('prop-ref-cloud'));
    assert.ok(cloud !== undefined, 'строка типа — облачко (значок/цвета/начертание)');
    assert.ok(cloud!.classList.contains('cloud-width-container'));

    // Клик по тогглу a раскрывает b.
    const toggle = rowA!.children.find((c) => c.classList.contains('type-combo-toggle'));
    assert.ok(toggle !== undefined, 'у узла с потомками есть тоггл');
    toggle!.emit('click', { preventDefault: () => undefined, stopPropagation: () => undefined });
    await flush();
    assert.deepEqual(cloudIds(body), ['c', 'a', 'b'], 'тоггл раскрыл потомков');
    const rowB = itemRows(body).find((r) => r.children.some((c) => c.dataset['id'] === 'b'));
    assert.equal(rowB!.style.paddingLeft, '24px', 'потомок сдвинут на шаг');
  });

  it('expandAll раскрывает дерево целиком', async () => {
    const { body } = installShim();
    store.update({ thoughtTypes: THOUGHT_TYPES });
    const combo = buildEntityCombo({ networkId: 'n', kind: 'thought-types', value: null, expandAll: true, onChange: () => undefined });
    const { input } = parts(combo);
    input.emit('focus');
    await flush();
    assert.deepEqual(cloudIds(body), ['c', 'a', 'b']);
  });

  it('тип связи: свотч линии и подпись «прямое / обратное»', async () => {
    const { body } = installShim();
    store.update({ linkTypes: LINK_TYPES });
    const combo = buildEntityCombo({ networkId: 'n', kind: 'link-types', value: null, expandAll: true, onChange: () => undefined });
    const { input } = parts(combo);
    input.emit('focus');
    await flush();
    const rowB = itemRows(body).find((r) => r.children.some((c) => c.dataset['id'] === 'lb'));
    assert.ok(rowB !== undefined, 'строка типа связи lb есть');
    const swatch = rowB!.children.find((c) => c.classList.contains('type-combo-swatch'));
    assert.ok(swatch !== undefined, 'у типа связи есть свотч линии');
    assert.equal(swatch!.style.borderTop, '3px dashed #123456');
    const cloud = rowB!.children.find((c) => c.classList.contains('prop-ref-cloud'));
    assert.equal(cloud!.children.find((c) => c.tagName === 'span')?.textContent, 'flb / rlb');
  });

  it('«Создать новый» появляется на запрос без совпадений и вызывает onCreateNew', async () => {
    const { body } = installShim();
    store.update({ thoughtTypes: THOUGHT_TYPES });
    const queries: string[] = [];
    const combo = buildEntityCombo({
      networkId: 'n',
      kind: 'thought-types',
      value: null,
      onChange: () => undefined,
      onCreateNew: async (query) => {
        queries.push(query);
        return null;
      },
    });
    const { input } = parts(combo);
    input.emit('focus');
    await flush();
    input.value = 'новая сущность';
    input.emit('input');
    await flush();
    const createRow = itemRows(body).find((r) => r.classList.contains('type-combo-create'));
    assert.ok(createRow !== undefined, 'строка создания показана');
    createRow!.click();
    await flush();
    assert.deepEqual(queries, ['новая сущность'], 'onCreateNew получил запрос');
  });

  it('есть совпадения — строки создания нет', async () => {
    const { body } = installShim();
    store.update({ thoughtTypes: THOUGHT_TYPES });
    const combo = buildEntityCombo({
      networkId: 'n',
      kind: 'thought-types',
      value: null,
      onChange: () => undefined,
      onCreateNew: async () => null,
    });
    const { input } = parts(combo);
    input.emit('focus');
    await flush();
    input.value = 'зада';
    input.emit('input');
    await flush();
    assert.ok(
      !itemRows(body).some((r) => r.classList.contains('type-combo-create')),
      'при совпадениях создание не предлагается',
    );
  });
});

describe('entity-picker: Enter по имени без вариантов открывает диалог (ошибка ff179cda)', () => {
  /** Событие клавиши для диспетчера сочетаний. */
  function keyOf(key: string): any {
    return {
      key,
      code: key,
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      repeat: false,
      defaultPrevented: false,
      preventDefault(): void {
        this.defaultPrevented = true;
      },
    };
  }

  it('чип-поле-мысль: пикер получает набранное имя, его ответ становится значением', async () => {
    installShim();
    const calls: Array<{ managed: readonly string[]; prefill?: string }> = [];
    const changes: string[][] = [];
    const field = buildEntityChipField({
      getValues: () => [],
      onChange: (values) => changes.push([...values]),
      loadOptions: () => [],
      pickerOnEnter: true,
      picker: {
        label: 'Выбрать мысль',
        open: async (managed, prefill) => {
          calls.push({ managed, prefill });
          return ['new-thought'];
        },
      },
    });
    const inner = findByClass(field.root as unknown as ShimElement, 'entity-chip-field-inner');
    assert.ok(inner !== undefined, 'рамка чип-поля есть');
    const input = findByClass(inner!, 'entity-chip-input');
    assert.ok(input !== undefined, 'строка ввода чип-поля есть');
    inner!.emit('focusin', {});
    input!.value = '  Новая мысль  ';
    assert.equal(
      dispatchKeyEvent(keyOf('Enter') as KeyboardEvent),
      true,
      'Enter разобран контекстом поля',
    );
    await flush();
    await flush();
    assert.deepEqual(calls, [{ managed: [], prefill: 'Новая мысль' }], 'пикер открыт с именем');
    assert.deepEqual(changes, [['new-thought']], 'ответ пикера лёг в значение поля');
    inner!.emit('focusout', {});
  });

  it('чип-поле: токен отбора по Enter остаётся значением, пикер не открывается', async () => {
    installShim();
    const calls: string[] = [];
    const changes: string[][] = [];
    const field = buildEntityChipField({
      getValues: () => [],
      onChange: (values) => changes.push([...values]),
      loadOptions: () => [],
      pickerOnEnter: true,
      picker: {
        label: 'Выбрать мысль',
        open: async (_managed, prefill) => {
          calls.push(prefill ?? '');
          return ['new-thought'];
        },
      },
    });
    const inner = findByClass(field.root as unknown as ShimElement, 'entity-chip-field-inner');
    const input = findByClass(inner!, 'entity-chip-input');
    inner!.emit('focusin', {});
    input!.value = '$today';
    assert.equal(dispatchKeyEvent(keyOf('Enter') as KeyboardEvent), true, 'Enter разобран контекстом поля');
    await flush();
    assert.deepEqual(calls, [], 'пикер для токена не открывается');
    assert.deepEqual(changes, [['$today']], 'токен лёг в значение поля');
    inner!.emit('focusout', {});
  });

  it('комбо-мысль: Enter без вариантов открывает пикер с набранным именем', async () => {
    installShim();
    const saved = (globalThis as any).window.etn;
    (globalThis as any).window.etn = {
      thoughts: { findDuplicates: async () => [], resolve: async () => [] },
    };
    try {
      const calls: Array<{ managed: readonly string[]; prefill?: string }> = [];
      const changes: Array<string | null> = [];
      const combo = buildEntityCombo({
        networkId: 'n',
        kind: 'thoughts',
        value: null,
        picker: {
          label: 'Выбрать мысль',
          open: async (managed, prefill) => {
            calls.push({ managed, prefill });
            return ['new-thought'];
          },
        },
        onChange: (id) => changes.push(id),
      });
      const { input } = parts(combo);
      input.emit('focus');
      await flush();
      input.value = 'Новая мысль';
      input.emit('input');
      await flush();
      input.emit('keydown', keyOf('Enter'));
      await flush();
      await flush();
      assert.deepEqual(calls, [{ managed: [], prefill: 'Новая мысль' }], 'пикер открыт с именем');
      assert.deepEqual(changes, ['new-thought'], 'единственное значение — id из диалога');
      combo.dispose();
    } finally {
      (globalThis as any).window.etn = saved;
    }
  });
});

describe('entity-picker: поле одиночного выбора — заполнено = только просмотр (ba2f57d3)', () => {
  it('пустое значение: строка живого поиска и каретка видны, облачка нет', () => {
    installShim();
    store.update({ thoughtTypes: THOUGHT_TYPES });
    const combo = buildEntityCombo({
      networkId: 'n',
      kind: 'thought-types',
      value: null,
      emptyLabel: 'без типа',
      placeholder: 'без типа',
      onChange: () => undefined,
    });
    const { input, caret } = parts(combo);
    assert.equal(input.classList.contains('hidden'), false, 'пусто — строка ввода доступна');
    assert.equal(caret.classList.contains('hidden'), false, 'пусто — каретка доступна');
    assert.equal(valueCloud(combo), undefined, 'пусто — облачка значения нет');
  });

  it('заполненное значение: облачко прямо в поле, ввод и каретка недоступны', () => {
    installShim();
    store.update({ thoughtTypes: THOUGHT_TYPES });
    const combo = buildEntityCombo({
      networkId: 'n',
      kind: 'thought-types',
      value: 'a',
      onChange: () => undefined,
    });
    const { input, caret, field } = parts(combo);
    const cloud = valueCloud(combo);
    assert.ok(cloud !== undefined, 'значение показано облачком в поле');
    assert.equal(cloud!.dataset['id'], 'a');
    assert.ok(field.contains(cloud!), 'облачко лежит ВНУТРИ рамки поля');
    assert.equal(
      input.classList.contains('hidden'),
      true,
      'заполнено — строка ввода недоступна (нет второго поля рядом с облачком)',
    );
    assert.equal(caret.classList.contains('hidden'), true, 'заполнено — каретка скрыта');
  });

  it('крестик на облачке очищает значение и возвращает ввод', () => {
    installShim();
    store.update({ thoughtTypes: THOUGHT_TYPES });
    const changes: Array<string | null> = [];
    const combo = buildEntityCombo({
      networkId: 'n',
      kind: 'thought-types',
      value: 'a',
      onChange: (id) => changes.push(id),
    });
    const { input, caret } = parts(combo);
    const remove = findByClass(combo.root as unknown as ShimElement, 'st-f-clear-inline');
    assert.ok(remove !== undefined, 'у облачка значения есть крестик очистки');
    remove!.emit('click', { stopPropagation: () => undefined });
    assert.deepEqual(changes, [null], 'крестик очистил значение');
    assert.equal(valueCloud(combo), undefined, 'облачко убрано');
    assert.equal(input.classList.contains('hidden'), false, 'поле снова принимает ввод');
    assert.equal(caret.classList.contains('hidden'), false, 'каретка вернулась');
    assert.equal(combo.value(), null);
  });

  it('кнопка «…» открывает диалог одиночного выбора и применяет выбранное', async () => {
    const { body } = installShim();
    store.update({ thoughtTypes: THOUGHT_TYPES });
    const changes: Array<string | null> = [];
    const combo = buildEntityCombo({
      networkId: 'n',
      kind: 'thought-types',
      value: 'a',
      onChange: (id) => changes.push(id),
    });
    const { pick } = parts(combo);
    pick.click();
    await flush();
    await flush();
    const rows = findAllByClass(body, 'ui-tree-row');
    assert.ok(rows.length > 0, 'диалог «…» показал каталог типов');
    const target = rows.find((r) => findByClass(r, 'prop-ref-cloud')?.dataset['id'] === 'c');
    assert.ok(target !== undefined, 'в диалоге есть строка типа c');
    target!.click();
    assert.deepEqual(changes, [], 'клик только делает строку текущей (правило 6)');
    pickSelectButton(body).click();
    await flush();
    assert.deepEqual(changes, ['c'], 'диалог применил выбранный единственный тип');
    assert.equal(combo.value(), 'c');
    assert.equal(valueCloud(combo)?.dataset['id'], 'c', 'новое значение показано в поле');
  });

  it('disabled: «…» не открывает диалог и крестика очистки нет', () => {
    installShim();
    store.update({ thoughtTypes: THOUGHT_TYPES });
    const changes: Array<string | null> = [];
    const combo = buildEntityCombo({
      networkId: 'n',
      kind: 'thought-types',
      value: 'a',
      disabled: true,
      onChange: (id) => changes.push(id),
    });
    const { pick, input } = parts(combo);
    assert.equal(pick.disabled, true, 'кнопка «…» выключена');
    assert.equal(input.disabled, true, 'строка ввода выключена');
    assert.equal(
      findByClass(combo.root as unknown as ShimElement, 'st-f-clear-inline'),
      undefined,
      'у выключенного поля крестика очистки нет',
    );
  });
});

describe('entity-picker: выбор из списка не роняет клавиатурный фокус (ошибка 797d0485)', () => {
  // Регрессия 797d0485: узел, державший фокус, исчезает или скрывается —
  // браузер переводит фокус на <body>, и клавиатура диалога замолкает:
  // Tab/Shift+Tab перестают ходить по полям. Виджет обязан вернуть фокус
  // своему живому узлу (строка ввода пустого поля / кнопка «…» заполненного).

  it('комбо: выбор строки мышью переводит фокус на живой узел поля', async () => {
    const { body } = installShim();
    store.update({ thoughtTypes: THOUGHT_TYPES });
    const combo = buildEntityCombo({
      networkId: 'n',
      kind: 'thought-types',
      value: null,
      emptyLabel: 'без типа',
      onChange: () => undefined,
    });
    const { input, pick } = parts(combo);
    input.emit('focus');
    await flush();
    const row = itemRows(body).find((r) => findByClass(r, 'prop-ref-cloud')?.dataset['id'] === 'a');
    assert.ok(row !== undefined, 'строка типа a есть');

    // Клик по строке: mousedown гасится (фокус остаётся в поле), клик выбирает.
    setActive(input);
    row!.emit('mousedown', mousedownEvent(row));
    row!.click();

    assert.equal(input.classList.contains('hidden'), true, 'выбор заполнил поле — ввод скрыт');
    assert.equal(
      pick.focused,
      true,
      'фокус переведён на живой узел поля (кнопку «…»), а не потерян на <body>',
    );
  });

  it('комбо: выбор строки с клавиатуры (Enter) тоже удерживает фокус в поле', async () => {
    installShim();
    store.update({ thoughtTypes: THOUGHT_TYPES });
    const combo = buildEntityCombo({
      networkId: 'n',
      kind: 'thought-types',
      value: null,
      emptyLabel: 'без типа',
      onChange: () => undefined,
    });
    const { input, pick } = parts(combo);
    input.emit('focus');
    await flush();

    setActive(input);
    // Первая строка каталога — «без типа» (пустое значение); вниз дважды —
    // реальный тип «Архив» (c), как выбрал бы пользователь стрелками.
    input.emit('keydown', { key: 'ArrowDown', preventDefault: () => undefined });
    input.emit('keydown', { key: 'ArrowDown', preventDefault: () => undefined });
    input.emit('keydown', {
      key: 'Enter',
      shiftKey: false,
      altKey: false,
      metaKey: false,
      preventDefault: () => undefined,
    });
    assert.equal(combo.value(), 'c', 'Enter выбрал выделенный тип');
    assert.equal(pick.focused, true, 'Enter выбрал строку и не уронил фокус на <body>');
  });

  it('комбо: крестик очистки возвращает фокус в строку ввода', () => {
    installShim();
    store.update({ thoughtTypes: THOUGHT_TYPES });
    const combo = buildEntityCombo({
      networkId: 'n',
      kind: 'thought-types',
      value: 'a',
      onChange: () => undefined,
    });
    const { input } = parts(combo);
    const remove = findByClass(combo.root as unknown as ShimElement, 'st-f-clear-inline');
    assert.ok(remove !== undefined, 'у облачка значения есть крестик очистки');

    // Клик по крестику сфокусировал его; после очистки узел исчезает.
    setActive(remove!);
    remove!.emit('click', { stopPropagation: () => undefined });

    assert.equal(input.classList.contains('hidden'), false, 'поле снова принимает ввод');
    assert.equal(input.focused, true, 'фокус вернулся в строку ввода, а не упал на <body>');
  });

  it('комбо: закрытие диалога «…» оставляет фокус в поле (он был на <body>)', async () => {
    const { body } = installShim();
    store.update({ thoughtTypes: THOUGHT_TYPES });
    const combo = buildEntityCombo({
      networkId: 'n',
      kind: 'thought-types',
      value: 'a',
      onChange: () => undefined,
    });
    const { pick } = parts(combo);
    pick.click();
    await flush();
    await flush();
    const rows = findAllByClass(body, 'ui-tree-row');
    const target = rows.find((r) => findByClass(r, 'prop-ref-cloud')?.dataset['id'] === 'c');
    assert.ok(target !== undefined, 'в диалоге есть строка типа c');

    // Модальный пикер закрылся, фокус остался на <body> — поле забирает его себе.
    loseFocusToBody(body);
    target!.click();
    pickSelectButton(body).click();
    await flush();
    assert.equal(combo.value(), 'c', 'значение применено');
    assert.equal(pick.focused, true, 'фокус вернулся на живой узел поля, а не остался на <body>');
  });

  it('чип-поле: выбор строки списка не роняет фокус — он остаётся в поле ввода', async () => {
    const { body } = installShim();
    let values: string[] = [];
    const field = buildEntityChipField({
      getValues: () => values,
      onChange: (next) => {
        values = next;
      },
      loadOptions: () => [{ id: 'x', title: 'Икс', cloud: { id: 'x', title: 'Икс' } }],
    });
    await flush();
    const root = field.root as unknown as ShimElement;
    const input = findByClass(root, 'entity-chip-input');
    assert.ok(input !== undefined, 'у чип-поля есть строка ввода');

    input!.emit('focus');
    await flush();
    const row = itemRows(body)[0];
    assert.ok(row !== undefined, 'строка списка показана');

    setActive(input!);
    row!.emit('mousedown', mousedownEvent(row));
    row!.click();
    assert.deepEqual(values, ['x'], 'значение добавлено чипом');
    assert.equal(
      input!.focused,
      true,
      'фокус остался в строке ввода (перерисовка чипов не сбросила его на <body>)',
    );
  });

  it('чип-поле: множественный выбор — чекбоксы в выпадающем списке (da24f1e7)', async () => {
    const { body } = installShim();
    let values = ['a'];
    const field = buildEntityChipField({
      getValues: () => values,
      onChange: (next) => {
        values = next;
      },
      loadOptions: () => [
        { id: 'a', title: 'А', cloud: { id: 'a', title: 'А' } },
        { id: 'b', title: 'Б', cloud: { id: 'b', title: 'Б' } },
      ],
    });
    await flush();
    const root = field.root as unknown as ShimElement;
    const input = findByClass(root, 'entity-chip-input');
    assert.ok(input !== undefined, 'у чип-поля есть строка ввода');
    input!.emit('focus');
    await flush();

    const rowA = itemRows(body).find(
      (r) => findByClass(r, 'prop-ref-cloud')?.dataset['id'] === 'a',
    );
    const rowB = itemRows(body).find(
      (r) => findByClass(r, 'prop-ref-cloud')?.dataset['id'] === 'b',
    );
    assert.ok(rowA !== undefined && rowB !== undefined, 'обе строки списка показаны');

    // Требование 73bf1489: чекбоксы — только в выпадающем списке; состояние
    // отражает текущий набор значения.
    const checkA = rowA!.querySelector('.type-combo-check') as unknown as ShimElement | null;
    const checkB = rowB!.querySelector('.type-combo-check') as unknown as ShimElement | null;
    assert.ok(checkA !== null && checkB !== null, 'в каждой строке есть чекбокс');
    assert.equal((checkA as unknown as { type: string }).type, 'checkbox');
    assert.equal((checkA as unknown as { checked: boolean }).checked, true, 'выбранное отмечено');
    assert.equal((checkB as unknown as { checked: boolean }).checked, false, 'невыбранное — нет');
    assert.equal(findByClass(root, 'type-combo-check'), undefined, 'в поле чекбоксов нет');

    // Повторный выбор отмеченной строки снимает значение; список не закрывается.
    setActive(input!);
    rowA!.emit('mousedown', mousedownEvent(rowA));
    rowA!.click();
    assert.deepEqual(values, [], 'значение снято');
    assert.equal(itemRows(body).length, 2, 'список остался открыт (множественный режим)');

    rowB!.emit('mousedown', mousedownEvent(rowB));
    rowB!.click();
    assert.deepEqual(values, ['b'], 'новое значение добавлено');
  });

  it('чип-поле: снятие чипа крестиком возвращает фокус в поле ввода', () => {
    installShim();
    let values = ['x'];
    const field = buildEntityChipField({
      getValues: () => values,
      onChange: (next) => {
        values = next;
      },
      loadOptions: () => [{ id: 'x', title: 'Икс', cloud: { id: 'x', title: 'Икс' } }],
    });
    const root = field.root as unknown as ShimElement;
    const input = findByClass(root, 'entity-chip-input');
    const remove = findByClass(root, 'st-f-clear-inline');
    assert.ok(input !== undefined && remove !== undefined, 'чип со снятием есть');

    setActive(remove!);
    remove!.emit('click', { stopPropagation: () => undefined });
    assert.deepEqual(values, [], 'чип снят');
    assert.equal(input!.focused, true, 'фокус вернулся в строку ввода, а не упал на <body>');
  });
});

describe('normalizeParentTypeId — служебный корень это «без родителя»', () => {
  // Регрессия e0a4345 (0.8.2): у типов верхнего уровня parent_id указывает на
  // служебный корень иерархии (миграция 021), корень в каталог вариантов не
  // попадает — без нормализации комбо рисовал его сырой id чипом.
  it('id корня нормализуется в null, чужой id и null проходят как есть', () => {
    const ROOT = '00000000-0000-4000-8000-000000000002';
    assert.equal(normalizeParentTypeId(ROOT, ROOT), null);
    assert.equal(normalizeParentTypeId('11111111-1111-4111-8111-111111111111', ROOT), '11111111-1111-4111-8111-111111111111');
    assert.equal(normalizeParentTypeId(null, ROOT), null);
    // корня нет в каталоге (пустой store) — значение не трогаем
    assert.equal(normalizeParentTypeId(ROOT, undefined), ROOT);
    assert.equal(normalizeParentTypeId(ROOT, null), ROOT);
  });
});

// ---------------------------------------------------------------------------
// Команды-иконки верхней строки чек-листа (ошибка bd8b78a0)
// ---------------------------------------------------------------------------

describe('entity-picker: команды-иконки верхней строки чек-листа (bd8b78a0)', () => {
  /** Варианты каталога для диалога без обращения к store. */
  const CATALOGUE: EntityOption[] = [
    { id: 'la', title: 'f / r', selectable: true, cloud: { id: 'la', title: 'f / r' } },
    { id: 'lb', title: 'g / s', selectable: true, cloud: { id: 'lb', title: 'g / s' } },
  ];

  it('верхняя строка = поиск + команды-иконки, футер = «Отмена»/применение', () => {
    const { body } = installShim();
    void pickEntitiesModal({
      networkId: 'n',
      kind: 'link-types',
      title: 'Фильтр типов связей на карте',
      catalogue: CATALOGUE,
      currentIds: ['la'],
      allowEmpty: false,
      applyLabel: 'Применить и закрыть',
      commands: () => [
        { icon: 'check-check', title: 'Пометить все', onClick: () => undefined },
        { icon: 'rotate-ccw', title: 'Вернуть умолчания', onClick: () => undefined },
      ],
    });

    const backdrop = body.children[0];
    assert.ok(backdrop, 'диалог смонтирован');

    // Верхняя строка: строка поиска и три команды-иконки (общая «Очистить» +
    // две команды вызывающего) — справа от поиска, текстовых надписей нет.
    const searchbar = findByClass(backdrop, 'st-f-searchbar');
    assert.ok(searchbar, 'есть верхняя строка');
    assert.ok(findByClass(searchbar, 'st-f-search'), 'в верхней строке есть поиск');
    const commands = findAllByClass(searchbar, 'ui-btn--icon');
    assert.equal(commands.length, 3, 'три команды-иконки в верхней строке');
    assert.deepEqual(
      commands.map((b) => b.title),
      ['Очистить', 'Пометить все', 'Вернуть умолчания'],
      'тултипы несут полные названия команд',
    );
    for (const btn of commands) {
      assert.equal(btn.getAttribute('aria-label'), btn.title, 'кнопка доступна по aria-label');
    }

    // Футер: ровно «Отмена» и «Применить и закрыть», без команд.
    const footerButtons = findAllByClass(backdrop, 'ui-btn').filter((b) => !b.classList.contains('ui-btn--icon'));
    assert.deepEqual(
      footerButtons.map((b) => b.textContent),
      ['Отмена', 'Применить и закрыть'],
      'в футере только отмена и применение',
    );
    assert.equal(
      findAllByClass(backdrop, 'st-f-searchbar').length,
      1,
      'команды не продублированы в футере',
    );
  });

  it('«Очистить» в верхней строке снимает отметки', () => {
    const { body } = installShim();
    void pickEntitiesModal({
      networkId: 'n',
      kind: 'link-types',
      title: 'Фильтр',
      catalogue: CATALOGUE,
      currentIds: ['la', 'lb'],
      allowEmpty: true,
    });
    const backdrop = body.children[0];
    assert.ok(backdrop, 'диалог смонтирован');
    const clear = findAllByClass(backdrop, 'ui-btn--secondary')[0];
    assert.ok(clear, 'есть кнопка «Очистить»');
    assert.equal(clear.disabled, false, 'при непустом наборе активна');
    clear.click();
    // После очистки кнопка выключается (updateButtons).
    assert.equal(clear.disabled, true, 'пустой набор выключает «Очистить»');
  });
});

// ---------------------------------------------------------------------------
// Завершение модального чек-листа (ошибка c9bd04ed)
// ---------------------------------------------------------------------------

describe('entity-picker: завершение модального чек-листа (c9bd04ed)', () => {
  /** Плоский каталог типов мыслей для диалога без обращения к store. */
  const CATALOGUE: EntityOption[] = [
    { id: 'ta', title: 'Проект', selectable: true, cloud: { id: 'ta', title: 'Проект' } },
    { id: 'tb', title: 'Задача', selectable: true, cloud: { id: 'tb', title: 'Задача' } },
  ];

  it('одиночный выбор: клик ставит текущую, «Выбрать» возвращает выбор и закрывает диалог', async () => {
    // Регрессия c9bd04ed: выбор резолвил промис, но диалог оставался поверх
    // всего — закрывали его только кнопки футера. Правило 6 требования
    // 11ddd910 (ошибка d1a009fa): клик только делает строку текущей, выбор
    // подтверждают «Выбрать», двойной клик иEnter.
    const { body } = installShim();
    let result: string[] | null | undefined;
    const done = pickEntitiesModal({
      networkId: 'n',
      kind: 'thought-types',
      title: 'Выбрать тип мысли',
      catalogue: CATALOGUE,
      single: true,
    }).then((ids) => {
      result = ids;
    });
    assert.equal(body.children.length, 1, 'диалог открыт');
    const backdrop = body.children[0]!;
    const rows = findAllByClass(backdrop, 'ui-tree-row');
    assert.equal(rows.length, 2, 'каталог показан целиком');
    rows[0]!.click();
    assert.equal(body.children.length, 1, 'клик по строке не закрывает диалог (только текущая)');
    assert.equal(result, undefined, 'до подтверждения результат не отдан');
    const select = findAllByClass(backdrop, 'ui-btn')
      .filter((b) => !b.classList.contains('ui-btn--icon'))
      .find((b) => b.textContent === 'Выбрать');
    assert.ok(select, 'в футере есть «Выбрать»');
    select!.click();
    await done;
    assert.deepEqual(result, ['ta'], 'одиночный выбор вернул выбранный id');
    assert.equal(body.children.length, 0, 'диалог закрыт после подтверждения');
  });

  it('одиночный выбор: двойной клик по строке тоже подтверждает и закрывает', async () => {
    const { body } = installShim();
    let result: string[] | null | undefined;
    const done = pickEntitiesModal({
      networkId: 'n',
      kind: 'thought-types',
      title: 'Выбрать тип мысли',
      catalogue: CATALOGUE,
      single: true,
    }).then((ids) => {
      result = ids;
    });
    const backdrop = body.children[0]!;
    findAllByClass(backdrop, 'ui-tree-row')[1]!.emit('dblclick');
    await done;
    assert.deepEqual(result, ['tb'], 'двойной клик подтвердил выбор');
    assert.equal(body.children.length, 0, 'диалог закрыт');
  });

  it('одиночный выбор: в футере «Отмена» и «Выбрать»', () => {
    const { body } = installShim();
    void pickEntitiesModal({
      networkId: 'n',
      kind: 'thought-types',
      title: 'Выбрать тип мысли',
      catalogue: CATALOGUE,
      single: true,
    });
    const backdrop = body.children[0];
    assert.ok(backdrop, 'диалог смонтирован');
    assert.deepEqual(
      findAllByClass(backdrop, 'ui-btn').filter((b) => !b.classList.contains('ui-btn--icon')).map((b) => b.textContent),
      ['Отмена', 'Выбрать'],
      'одиночный пикер подтверждается «Выбрать» (правило 6 требования 11ddd910)',
    );
  });

  it('множественный выбор: клик по строке не закрывает, закрывает применение', async () => {
    const { body } = installShim();
    let result: string[] | null | undefined;
    const done = pickEntitiesModal({
      networkId: 'n',
      kind: 'thought-types',
      title: 'Типы мыслей',
      catalogue: CATALOGUE,
      currentIds: ['tb'],
    }).then((ids) => {
      result = ids;
    });
    const backdrop = body.children[0];
    assert.ok(backdrop, 'диалог смонтирован');
    // Клик по строке в множественном режиме отмечает вариант (флажок
    // переключает сам компонент дерева — `lib/ui/tree.ts`), но диалог не
    // закрывает и ничего не возвращает (в отличие от одиночного).
    findAllByClass(backdrop, 'ui-tree-row')[0]!.click();
    assert.equal(body.children.length, 1, 'клик по строке не закрыл диалог');
    assert.equal(result, undefined, 'до применения результат не отдан');
    const apply = findAllByClass(backdrop, 'ui-btn').filter((b) => !b.classList.contains('ui-btn--icon')).find((b) => b.textContent === 'Применить');
    assert.ok(apply, 'в футере есть кнопка применения');
    apply!.click();
    await done;
    assert.deepEqual(result, ['tb', 'ta'], 'применение отдало текущий набор (tb был отмечен, ta — кликом)');
    assert.equal(body.children.length, 0, 'применение закрыло диалог');
  });
});

// ---------------------------------------------------------------------------
// Отмена модального чек-листа резолвит промис (ошибка 12dfb87e)
// ---------------------------------------------------------------------------

describe('entity-picker: отмена модального чек-листа (12dfb87e)', () => {
  /** Плоский каталог типов мыслей для диалога без обращения к store. */
  const CATALOGUE: EntityOption[] = [
    { id: 'ta', title: 'Проект', selectable: true, cloud: { id: 'ta', title: 'Проект' } },
    { id: 'tb', title: 'Задача', selectable: true, cloud: { id: 'tb', title: 'Задача' } },
  ];

  /** Кнопка «Отмена» футера открытого диалога. */
  function cancelButton(backdrop: ShimElement): ShimElement {
    const btn = findAllByClass(backdrop, 'ui-btn').filter((b) => !b.classList.contains('ui-btn--icon')).find((b) => b.textContent === 'Отмена');
    assert.ok(btn !== undefined, 'в футере есть «Отмена»');
    return btn!;
  }

  it('кнопка «Отмена» (одиночный режим) резолвит промис в null и закрывает диалог', async () => {
    // Регрессия 12dfb87e: у «Отмены» не было onClick, а `closeSelf` из правки
    // c9bd04ed только снимал диалог — промис висел вечно.
    const { body } = installShim();
    let result: string[] | null | undefined;
    const done = pickEntitiesModal({
      networkId: 'n',
      kind: 'thought-types',
      title: 'Выбрать тип мысли',
      catalogue: CATALOGUE,
      single: true,
    }).then((ids) => {
      result = ids;
    });
    const backdrop = body.children[0];
    assert.ok(backdrop !== undefined, 'диалог смонтирован');
    cancelButton(backdrop).click();
    await done;
    assert.equal(result, null, 'отмена отдана как null, а не зависшим промисом');
    assert.equal(body.children.length, 0, 'диалог закрыт');
  });

  it('Esc резолвит промис в null (путь закрытия каркаса)', async () => {
    const { body, pressEscape } = installShim();
    let result: string[] | null | undefined;
    const done = pickEntitiesModal({
      networkId: 'n',
      kind: 'thought-types',
      title: 'Типы мыслей',
      catalogue: CATALOGUE,
      currentIds: ['ta'],
    }).then((ids) => {
      result = ids;
    });
    assert.equal(body.children.length, 1, 'диалог открыт');
    pressEscape();
    await done;
    assert.equal(result, null, 'Esc — отмена, промис резолвлен');
    assert.equal(body.children.length, 0, 'Esc снял диалог');
  });

  it('× в заголовке резолвит промис в null', async () => {
    const { body } = installShim();
    let result: string[] | null | undefined;
    const done = pickEntitiesModal({
      networkId: 'n',
      kind: 'thought-types',
      title: 'Выбрать тип мысли',
      catalogue: CATALOGUE,
      single: true,
    }).then((ids) => {
      result = ids;
    });
    const backdrop = body.children[0];
    assert.ok(backdrop !== undefined, 'диалог смонтирован');
    const closeBtn = findAllByClass(backdrop, 'ui-btn--ghost')[0];
    assert.ok(closeBtn !== undefined, 'в заголовке есть ×');
    closeBtn!.click();
    await done;
    assert.equal(result, null, '× — отмена');
    assert.equal(body.children.length, 0, 'диалог закрыт');
  });

  it('множественный чек-лист: «Отмена» отдаёт null, а не текущий набор', async () => {
    const { body } = installShim();
    let result: string[] | null | undefined;
    const done = pickEntitiesModal({
      networkId: 'n',
      kind: 'thought-types',
      title: 'Типы мыслей',
      catalogue: CATALOGUE,
      currentIds: ['ta'],
    }).then((ids) => {
      result = ids;
    });
    const backdrop = body.children[0];
    assert.ok(backdrop !== undefined, 'диалог смонтирован');
    // «Очистить» меняет набор, но промис до завершения молчит.
    findAllByClass(backdrop, 'ui-btn--secondary')[0]!.click();
    assert.equal(result, undefined, 'до завершения результат не отдан');
    cancelButton(backdrop).click();
    await done;
    assert.equal(result, null, 'отмена отдана как null даже при пустом наборе');
  });

  it('применение пустого набора отдаёт [], а не null (отмена отличима)', async () => {
    const { body } = installShim();
    let result: string[] | null | undefined;
    const done = pickEntitiesModal({
      networkId: 'n',
      kind: 'thought-types',
      title: 'Типы мыслей',
      catalogue: CATALOGUE,
    }).then((ids) => {
      result = ids;
    });
    const backdrop = body.children[0];
    assert.ok(backdrop !== undefined, 'диалог смонтирован');
    const apply = findAllByClass(backdrop, 'ui-btn').filter((b) => !b.classList.contains('ui-btn--icon')).find((b) => b.textContent === 'Применить');
    assert.ok(apply !== undefined, 'в футере есть «Применить»');
    apply!.click();
    await done;
    assert.deepEqual(result, [], 'осознанное применение пустого набора — []');
  });

  it('встроенное комбо: отмена в диалоге «…» не меняет значение', async () => {
    // Ветка `if (ids === null) return;` в `openPicker` была недостижима
    // (ошибка 12dfb87e) — теперь отмена доходит до вызывающего.
    const { body } = installShim();
    store.update({ thoughtTypes: THOUGHT_TYPES });
    const calls: Array<string | null> = [];
    const combo = buildEntityCombo({
      networkId: 'n',
      kind: 'thought-types',
      value: null,
      onChange: (id) => calls.push(id),
    });
    parts(combo).pick.click();
    await flush();
    const backdrop = body.children[0];
    assert.ok(backdrop !== undefined, 'диалог «…» открыт');
    cancelButton(backdrop).click();
    await flush();
    assert.deepEqual(calls, [], 'отмена не позвала onChange');
    assert.equal(combo.value(), null, 'значение осталось пустым');
  });

  it('встроенное комбо: выбор в диалоге «…» по-прежнему задаёт значение', async () => {
    const { body } = installShim();
    store.update({ thoughtTypes: THOUGHT_TYPES });
    const calls: Array<string | null> = [];
    const combo = buildEntityCombo({
      networkId: 'n',
      kind: 'thought-types',
      value: null,
      onChange: (id) => calls.push(id),
    });
    parts(combo).pick.click();
    await flush();
    const backdrop = body.children[0];
    assert.ok(backdrop !== undefined, 'диалог «…» открыт');
    const row = findAllByClass(backdrop, 'ui-tree-row')[0];
    assert.ok(row !== undefined, 'каталог показан');
    row!.click();
    pickSelectButton(body).click();
    await flush();
    assert.deepEqual(calls, ['c'], 'выбор строки задал значение');
    assert.equal(combo.value(), 'c', 'значение в поле обновилось');
    assert.equal(body.children.length, 0, 'диалог закрыт выбором');
  });
});

// ---------------------------------------------------------------------------
// Четвёртый источник: свойства-связи (требование cdb6b52f, ошибка a7abe50e).
// Поглощён прежний модуль lib/link-property-field.ts: то же поле — общее комбо.
// ---------------------------------------------------------------------------

const LP_FORWARD = 'запланировано в версию';
const LP_REVERSE = 'включает работы';

function lpLinkType(): LinkType {
  return {
    id: 'lt1',
    name_forward: LP_FORWARD,
    name_reverse: LP_REVERSE,
    parent_id: null,
    is_root: false,
    color: '#e08a3c',
    style: 'dashed',
    width: 3,
    description: null,
    version: 1,
    created_at: '',
    updated_at: '',
    created_by: '',
  };
}

function lpRow(extra: Partial<PropertyRegistryRow>): PropertyRegistryRow {
  return {
    id: 'p1',
    name: LP_FORWARD,
    value_type: 'link',
    config: { link_type_id: 'lt1' },
    description: null,
    created_at: '',
    updated_at: '',
    types_count: 2,
    values_count: 0,
    types_source_count: 1,
    types_target_count: 1,
    ...extra,
  } as PropertyRegistryRow;
}

/** Свойство-связь (две стороны) + скаляр + структурное — в поле попадают только стороны. */
const LP_ROWS = buildPropertyListRows(
  [
    lpRow({}),
    lpRow({ id: 'p2', name: 'Скаляр', value_type: 'text', config: null }),
    lpRow({ id: 'p3', name: 'Родители', config: { structural: true } }),
  ],
  [lpLinkType()],
);

describe('entity-picker: четвёртый источник «свойство связи» (требование cdb6b52f)', () => {
  it('по варианту на имя стороны, единый алфавит, парная подпись и значок конца связи', () => {
    const options = linkPropertyEntityOptions(LP_ROWS);
    assert.deepEqual(options.map((o) => o.title), [LP_REVERSE, LP_FORWARD]);
    assert.deepEqual(options.map((o) => o.linkProperty?.side), ['target', 'source']);
    assert.equal(options[0]!.note, `(${LP_FORWARD} -> ${LP_REVERSE})`, 'пара имён типа связи в скобках');
    assert.equal(options[0]!.linkEnd?.direction, 'up', 'назначение — входящая, стрелка вверх');
    assert.equal(options[1]!.linkEnd?.direction, 'down', 'источник — исходящая, стрелка вниз');
    assert.equal(options[0]!.linkEnd?.color, '#e08a3c');
    assert.deepEqual(
      options[1]!.linkProperty,
      { propertyId: 'p1', side: 'source', key: LP_FORWARD },
      'значение варианта — свойство, сторона и имя стороны-ключ',
    );
    assert.ok(options.every((o) => o.cloud === undefined), 'у варианта-свойства нет облачка мысли');
  });

  it('живой поиск находит свойство по обратному имени и по описанию', () => {
    const options = linkPropertyEntityOptions(LP_ROWS);
    const found = visibleEntityIds(options, 'включает', new Set());
    assert.deepEqual(
      options.filter((o) => found.has(o.id)).map((o) => o.title),
      [LP_REVERSE, LP_FORWARD],
      'обратное имя находит свойство целиком (обе стороны)',
    );
    const withDesc = linkPropertyEntityOptions(
      buildPropertyListRows([lpRow({ description: 'планирование версии' })], [lpLinkType()]),
    );
    assert.equal(visibleEntityIds(withDesc, 'планирование', new Set()).size, 2, 'поиск по описанию');
  });

  it('без известного типа связи обратное имя назвать нечем — пары нет, сторона одна', () => {
    const options = linkPropertyEntityOptions(
      buildPropertyListRows([lpRow({ config: null })], [lpLinkType()]),
    );
    assert.equal(options.length, 1);
    assert.equal(options[0]!.note, undefined);
  });
});

describe('entity-picker: комбо свойства-связи как поле «Тип мысли» (ошибка a7abe50e)', () => {
  it('пустое поле подписано «без свойства», а не «поиск»; список — обе стороны со значком', async () => {
    const { body } = installShim();
    const combo = buildEntityCombo({
      networkId: 'n',
      kind: 'link-properties',
      value: null,
      placeholder: 'без свойства',
      emptyLabel: 'без свойства',
      linkPropertyRows: () => LP_ROWS,
      onChange: () => undefined,
    });
    const { input, caret, pick } = parts(combo);
    assert.equal(input.placeholder, 'без свойства', 'подпись пустого значения — «без свойства», не «поиск»');
    assert.ok(pick.classList.contains('entity-combo-pick'), 'кнопка «…» — как у поля типа');
    assert.ok(caret.classList.contains('entity-combo-caret'), 'каретка ▾ — как у поля типа');
    input.emit('focus');
    await flush();
    const labels = itemRows(body).map((r) => r.querySelector('.type-combo-label')?.textContent ?? '');
    assert.deepEqual(
      labels,
      ['без свойства', LP_REVERSE, LP_FORWARD],
      'в списке — «без свойства» и обе стороны свойства-связи; скаляр и структурное отсеяны',
    );
    const sideRow = itemRows(body).find(
      (r) => r.querySelector('.type-combo-label')?.textContent === LP_FORWARD,
    );
    assert.ok(sideRow !== undefined, 'строка-сторона есть в списке');
    assert.ok(
      sideRow!.querySelector('.property-list-link-icon') !== null,
      'у строки-стороны значок конца связи (направление + оформление)',
    );
    assert.equal(
      sideRow!.querySelector('.type-combo-note')?.textContent,
      `(${LP_FORWARD} -> ${LP_REVERSE})`,
    );
  });

  it('выбор стороны отдаёт вариант с linkProperty; крестик очищает значение', async () => {
    const { body } = installShim();
    const entities: Array<EntityOption | null> = [];
    const ids: Array<string | null> = [];
    const combo = buildEntityCombo({
      networkId: 'n',
      kind: 'link-properties',
      value: null,
      emptyLabel: 'без свойства',
      linkPropertyRows: () => LP_ROWS,
      onChange: (id) => ids.push(id),
      onChangeEntity: (opt) => entities.push(opt),
    });
    const { input, pick } = parts(combo);
    input.emit('focus');
    await flush();
    const row = itemRows(body).find((r) => r.querySelector('.type-combo-label')?.textContent === LP_FORWARD);
    assert.ok(row !== undefined, 'строка-сторона есть');
    row!.emit('mousedown', mousedownEvent(row));
    row!.click();
    assert.equal(combo.value(), 'p1:source');
    assert.deepEqual(
      entities.at(-1)?.linkProperty,
      { propertyId: 'p1', side: 'source', key: LP_FORWARD },
    );
    assert.deepEqual(ids, ['p1:source']);
    // 83ca2841: облачко ВЫБРАННОГО значения несёт значок свойства, а не глиф
    // мысли по умолчанию (в списке значок был, при выборе терялся).
    const valueChip = findByClass(combo.root as unknown as ShimElement, 'prop-ref-cloud');
    assert.ok(valueChip !== undefined, 'выбранное значение — облачко');
    assert.ok(
      findByClass(valueChip!, 'property-list-link-icon') !== undefined,
      'у облачка выбранного свойства — значок конца связи, как в списке',
    );
    assert.equal(pick.focused, true, 'фокус удержан на живом узле поля');

    const remove = findByClass(combo.root as unknown as ShimElement, 'st-f-clear-inline');
    assert.ok(remove !== undefined, 'у значения есть крестик очистки, как у поля типа');
    remove!.emit('click', { stopPropagation: () => undefined });
    assert.equal(combo.value(), null);
    assert.equal(entities.at(-1), null, 'очистка отдаёт null');
  });

  it('кнопка «…» открывает тот же диалог пикера с полным списком свойства-связи', async () => {
    const { body } = installShim();
    const entities: Array<EntityOption | null> = [];
    const combo = buildEntityCombo({
      networkId: 'n',
      kind: 'link-properties',
      value: null,
      emptyLabel: 'без свойства',
      pickerTitle: 'Выбрать свойство связи',
      linkPropertyRows: () => LP_ROWS,
      onChange: () => undefined,
      onChangeEntity: (opt) => entities.push(opt),
    });
    parts(combo).pick.click();
    await flush();
    await flush();
    const rows = findAllByClass(body, 'ui-tree-row');
    assert.equal(rows.length, 2, 'в диалоге — обе стороны свойства-связи (скаляр и структурное отсеяны)');
    const target = rows.find((r) => findByClass(r, 'entity-pick-label')?.textContent === LP_REVERSE);
    assert.ok(target !== undefined, 'в диалоге есть строка обратной стороны');
    target!.click();
    pickSelectButton(body).click();
    await flush();
    assert.deepEqual(
      entities.at(-1)?.linkProperty,
      { propertyId: 'p1', side: 'target', key: LP_REVERSE },
    );
    assert.equal(combo.value(), 'p1:target');
    const pickedChip = findByClass(combo.root as unknown as ShimElement, 'prop-ref-cloud');
    assert.ok(pickedChip !== undefined, 'выбранное в диалоге значение — облачко');
    assert.ok(
      findByClass(pickedChip!, 'property-list-link-icon') !== undefined,
      'после выбора в диалоге облачко сохраняет значок свойства (83ca2841)',
    );
  });
});

// ---------------------------------------------------------------------------
// Контекстное меню чипа-мысли (ошибка ada6a69d)
// ---------------------------------------------------------------------------

/** Разрешающий заглушечный `window.etn` (как в filter-value.test.ts): облачко
 *  значения-мысли догружается резолвом, реальной сети в тестах нет. */
function etnStub(): unknown {
  const target = async (): Promise<unknown[]> => [];
  return new Proxy(target as unknown as Record<string, unknown>, {
    get: (obj, prop) => (prop === 'then' ? undefined : prop in obj ? (obj as any)[prop] : etnStub()),
    apply: () => Promise.resolve([]),
  });
}

/** Ставит заглушку `window.etn`; возвращает восстановление. */
function installEtnStub(): () => void {
  const saved = (globalThis as any).window.etn;
  (globalThis as any).window.etn = etnStub();
  return () => {
    (globalThis as any).window.etn = saved;
  };
}

describe('entity-picker: контекстное меню чипа-мысли поля выбора (ошибка ada6a69d)', () => {
  /** Чип-поле значений-мыслей: значения задаёт вызывающий, каталог пуст. */
  function thoughtField(
    values: string[],
    extra: Partial<EntityChipFieldOptions> = {},
  ): ReturnType<typeof buildEntityChipField> {
    return buildEntityChipField({
      getValues: () => [...values],
      onChange: () => undefined,
      loadOptions: () => [],
      thoughtPreview: true,
      ...extra,
    });
  }

  function chipOf(field: { root: HTMLElement }): ShimElement | undefined {
    return findByClass(field.root as unknown as ShimElement, 'prop-ref-cloud');
  }

  function chipsOf(field: { root: HTMLElement }): ShimElement[] {
    return findAllByClass(field.root as unknown as ShimElement, 'prop-ref-cloud');
  }

  /** Поле чип-листа: контекст диспетчера поднимается на его `focusin`. */
  function chipFieldInner(field: { root: HTMLElement }): ShimElement {
    const inner = findByClass(field.root as unknown as ShimElement, 'entity-chip-field-inner');
    assert.ok(inner !== undefined, 'в чип-поле есть рамка контекста сочетаний');
    return inner!;
  }

  /** Событие клавиши для диспетчера сочетаний (`lib/keymap.ts`). */
  function keyEvent(init: { key: string; code: string; shiftKey?: boolean }): any {
    const event: any = {
      key: init.key,
      code: init.code,
      shiftKey: init.shiftKey === true,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      repeat: false,
      defaultPrevented: false,
      preventDefault: () => {
        event.defaultPrevented = true;
      },
    };
    return event;
  }

  it('правый клик по чипу-мысли зовёт обработчик со значением, чипом и событием (фокус не нужен)', () => {
    installShim();
    const calls: Array<{ value: string; anchor: unknown; event: unknown }> = [];
    const field = thoughtField(['uuid-1'], {
      titleOf: () => 'Мысль о кофе',
      onThoughtMenu: (value, anchor, event) => calls.push({ value, anchor, event }),
    });
    const chip = chipOf(field);
    assert.ok(chip !== undefined, 'чип-мысль построен');
    // Правый клик фокуса не даёт — путь мышью живёт жестом фабрики, а не
    // клавиатурным контекстом диспетчера.
    assert.equal((globalThis as any).document.activeElement !== chip, true, 'чип не в фокусе');
    const event = { preventDefault: () => undefined };
    chip!.emit('contextmenu', event);
    assert.equal(calls.length, 1, 'правый клик открывает меню мысли без фокуса');
    assert.equal(calls[0]!.value, 'uuid-1', 'обработчик получает значение чипа');
    assert.equal(calls[0]!.anchor, chip, 'якорь меню — сам чип');
    assert.equal(calls[0]!.event, event, 'событие передаётся вызывающему');
  });

  it('Shift+F10 и клавиша ContextMenu открывают то же меню через диспетчер, прочие клавиши — нет', () => {
    installShim();
    const calls: string[] = [];
    const field = thoughtField(['uuid-1'], {
      onThoughtMenu: (value) => calls.push(value),
    });
    const chip = chipOf(field)!;
    const inner = chipFieldInner(field);
    // Фокус внутри поля поднимает его контекст сочетаний (ADR b420b08c).
    inner.emit('focusin', {});
    setActive(chip);
    const shiftF10 = keyEvent({ key: 'F10', code: 'F10', shiftKey: true });
    assert.equal(
      dispatchKeyEvent(shiftF10 as KeyboardEvent),
      true,
      'Shift+F10 разобран диспетчером (локального keydown у чипа нет)',
    );
    assert.equal(shiftF10.defaultPrevented, true, 'нажатие гасится — браузерное меню не всплывает');
    const contextMenu = keyEvent({ key: 'ContextMenu', code: 'ContextMenu' });
    assert.equal(dispatchKeyEvent(contextMenu as KeyboardEvent), true, 'клавиша ContextMenu разобрана');
    assert.deepEqual(calls, ['uuid-1', 'uuid-1'], 'обе клавиши открывают меню того же чипа');
    // F10 без Shift меню не открывает: путь — только «меню клавиатурой».
    assert.equal(dispatchKeyEvent(keyEvent({ key: 'F10', code: 'F10' }) as KeyboardEvent), false);
    // Shift+Enter может быть занят другим контекстом — важно лишь, что меню чипа
    // он не открывает.
    dispatchKeyEvent(keyEvent({ key: 'Enter', code: 'Enter', shiftKey: true }) as KeyboardEvent);
    assert.equal(calls.length, 2, 'посторонние клавиши меню не открывают');
    inner.emit('focusout', {});
  });

  it('фокус на внутренней кнопке «✕» чипа — меню открывается тем же сочетанием', () => {
    installShim();
    const calls: string[] = [];
    const field = thoughtField(['uuid-1'], { onThoughtMenu: (value) => calls.push(value) });
    const chip = chipOf(field)!;
    const clear = findByClass(chip, 'st-f-clear-inline');
    assert.ok(clear !== undefined, 'у чипа есть кнопка «✕» (снятие значения)');
    const inner = chipFieldInner(field);
    inner.emit('focusin', {});
    // `Tab` с чипа уводит фокус на дочернюю кнопку — сочетание должно работать.
    setActive(clear);
    const event = keyEvent({ key: 'F10', code: 'F10', shiftKey: true });
    assert.equal(
      dispatchKeyEvent(event as KeyboardEvent),
      true,
      'фокус ВНУТРИ чипа (на «✕») — меню того же чипа',
    );
    assert.deepEqual(calls, ['uuid-1'], 'открыто меню чипа, которому принадлежит кнопка');
    inner.emit('focusout', {});
  });

  it('фокус вне чипа (посторонний узел поля) меню не открывает — событие идёт ниже по стеку', () => {
    installShim();
    const calls: string[] = [];
    const field = thoughtField(['uuid-1'], { onThoughtMenu: (value) => calls.push(value) });
    const inner = chipFieldInner(field);
    inner.emit('focusin', {});
    const stranger = findByClass(field.root as unknown as ShimElement, 'entity-chip-input');
    assert.ok(stranger !== undefined, 'в поле есть узел вне чипа (строка ввода)');
    setActive(stranger);
    assert.equal(
      dispatchKeyEvent(keyEvent({ key: 'F10', code: 'F10', shiftKey: true }) as KeyboardEvent),
      false,
      'чипа в фокусе нет — команда не обработана',
    );
    assert.deepEqual(calls, [], 'меню не открыто');
    inner.emit('focusout', {});
  });

  it('токен `$…` и пустое значение меню не получают — ни мышью, ни клавиатурой', () => {
    installShim();
    const calls: string[] = [];
    const field = thoughtField(['$thought', ''], { onThoughtMenu: (value) => calls.push(value) });
    const chips = chipsOf(field);
    assert.equal(chips.length, 2, 'оба чипа построены (токен и пустое значение)');
    const inner = chipFieldInner(field);
    inner.emit('focusin', {});
    for (const chip of chips) {
      chip.emit('contextmenu', { preventDefault: () => undefined });
      setActive(chip);
      assert.equal(
        dispatchKeyEvent(keyEvent({ key: 'F10', code: 'F10', shiftKey: true }) as KeyboardEvent),
        false,
        'у не-мысли команда меню не обрабатывается',
      );
    }
    assert.deepEqual(calls, [], 'меню у токена и пустого значения не открывается');
    inner.emit('focusout', {});
  });

  it('без обработчика меню клавиатурная команда не обрабатывается', () => {
    installShim();
    const field = thoughtField(['uuid-1']);
    const chip = chipOf(field)!;
    const inner = chipFieldInner(field);
    inner.emit('focusin', {});
    setActive(chip);
    assert.equal(
      dispatchKeyEvent(keyEvent({ key: 'F10', code: 'F10', shiftKey: true }) as KeyboardEvent),
      false,
      'обработчика нет — меню не открывается',
    );
    inner.emit('focusout', {});
  });

  it('метка корзины чипа-мысли кликабельна: диалог «Удалить/Восстановить»', () => {
    installShim();
    const trashed: string[] = [];
    const field = thoughtField(['uuid-1'], {
      cloudOf: (value) => ({ id: value, title: 'Мысль в корзине', marked_for_deletion: true }),
      onThoughtTrashBadge: (value) => trashed.push(value),
    });
    const mark = findByClass(field.root as unknown as ShimElement, 'list-trash-mark');
    assert.ok(mark !== undefined, 'у помеченной мысли есть метка корзины');
    mark!.emit('click', { stopPropagation: () => undefined });
    assert.deepEqual(trashed, ['uuid-1'], 'метка открывает диалог удаления/восстановления');
  });

  it('комбо-поле мысли: правый клик и Shift+F10 открывают то же меню', () => {
    installShim();
    const restore = installEtnStub();
    try {
      const calls: string[] = [];
      const combo = buildEntityCombo({
        networkId: 'n',
        kind: 'thoughts',
        value: 'uuid-1',
        titleOf: () => 'Мысль о кофе',
        onThoughtMenu: (value) => calls.push(value),
        onChange: () => undefined,
      });
      const chip = valueCloud(combo);
      assert.ok(chip !== undefined, 'заполненное поле показано чипом');
      // Мышь — жест фабрики (фокуса не требует), клавиатура — контекст комбо.
      chip!.emit('contextmenu', { preventDefault: () => undefined });
      (combo.root as unknown as ShimElement).emit('focusin', {});
      setActive(chip!);
      assert.equal(
        dispatchKeyEvent(keyEvent({ key: 'F10', code: 'F10', shiftKey: true }) as KeyboardEvent),
        true,
        'Shift+F10 разобран контекстом комбо',
      );
      assert.deepEqual(calls, ['uuid-1', 'uuid-1'], 'мышь и клавиатура открывают меню значения');
      (combo.root as unknown as ShimElement).emit('focusout', {});
    } finally {
      restore();
    }
  });

  it('комбо-поле мысли: фокус на кнопке «✕» внутри облачка — меню того же значения', () => {
    installShim();
    const restore = installEtnStub();
    try {
      const calls: string[] = [];
      const combo = buildEntityCombo({
        networkId: 'n',
        kind: 'thoughts',
        value: 'uuid-1',
        onThoughtMenu: (value) => calls.push(value),
        onChange: () => undefined,
      });
      const chip = valueCloud(combo)!;
      const clear = findByClass(chip, 'st-f-clear-inline');
      assert.ok(clear !== undefined, 'у облачка комбо есть кнопка «✕»');
      (combo.root as unknown as ShimElement).emit('focusin', {});
      setActive(clear);
      assert.equal(
        dispatchKeyEvent(keyEvent({ key: 'F10', code: 'F10', shiftKey: true }) as KeyboardEvent),
        true,
        'фокус внутри облачка — сочетание разобрано',
      );
      assert.deepEqual(calls, ['uuid-1'], 'открыто меню значения комбо');
      (combo.root as unknown as ShimElement).emit('focusout', {});
    } finally {
      restore();
    }
  });

  it('недоступное комбо-поле: меню работает, очистки значения нет (решение 5)', () => {
    installShim();
    const restore = installEtnStub();
    try {
      const calls: string[] = [];
      const combo = buildEntityCombo({
        networkId: 'n',
        kind: 'thoughts',
        value: 'uuid-1',
        disabled: true,
        onThoughtMenu: (value) => calls.push(value),
        onChange: () => undefined,
      });
      const chip = valueCloud(combo);
      assert.ok(chip !== undefined, 'значение выключенного поля показано чипом');
      chip!.emit('contextmenu', { preventDefault: () => undefined });
      assert.deepEqual(calls, ['uuid-1'], 'меню — навигация, а не правка: работает и у выключенного поля');
      assert.equal(
        findByClass(combo.root as unknown as ShimElement, 'st-f-clear-inline'),
        undefined,
        'очистка значения у выключенного поля не рисуется',
      );
    } finally {
      restore();
    }
  });

  it('комбо-поле: токен `$…` меню не получает', () => {
    installShim();
    const restore = installEtnStub();
    try {
      const calls: string[] = [];
      const combo = buildEntityCombo({
        networkId: 'n',
        kind: 'thoughts',
        value: '$thought',
        onThoughtMenu: (value) => calls.push(value),
        onChange: () => undefined,
      });
      const chip = valueCloud(combo)!;
      // Токен — не мысль: ни правого меню, ни клавиатурной команды.
      chip.emit('contextmenu', { preventDefault: () => undefined });
      (combo.root as unknown as ShimElement).emit('focusin', {});
      setActive(chip);
      assert.equal(
        dispatchKeyEvent(keyEvent({ key: 'F10', code: 'F10', shiftKey: true }) as KeyboardEvent),
        false,
        'у токена команда меню не обрабатывается',
      );
      assert.deepEqual(calls, [], 'меню токену не полагается');
      (combo.root as unknown as ShimElement).emit('focusout', {});
    } finally {
      restore();
    }
  });
});
