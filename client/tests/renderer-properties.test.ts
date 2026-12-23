/**
 * Regression test for the editor properties group body (renderer).
 *
 * Runs the REAL buildPropertiesBody under Node with a minimal DOM shim and a
 * fake window.etn. Guards the failure class where the group gets stuck at
 * «Загрузка…»: a throw anywhere on the reload path (e.g. the temporal-dead-zone
 * ReferenceError shipped in the everMounted guard) rejects the fire-and-forget
 * reload promise and leaves the placeholder forever.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { ShimElement } from './dom-shim.js';

import * as keymap from '../src/renderer/lib/keymap.js';
import { invalidateQueries } from '../src/renderer/lib/live/query-registry.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

/** Memoized properties module for the pure-helper tests. */
let loadedModule: any = null;
/** Memoized value-editor module (общий редактор значения, веха 4). */
let loadedValueEditor: any = null;

/**
 * Дополняет шим window слушателями и таймерами: общая выпадашка
 * (`lib/suggest-dropdown.ts`) вешает window-слушатели при подключении к полю,
 * жесты облачка откладывают одиночный клик через `window.setTimeout`
 * (веха 4, задача 77e7cafd).
 */
function ensureWindowShims(win: Record<string, unknown>): void {
  if (win['addEventListener'] === undefined) win['addEventListener'] = () => undefined;
  if (win['removeEventListener'] === undefined) win['removeEventListener'] = () => undefined;
  if (win['setTimeout'] === undefined) {
    // Отложенный, а не синхронный вызов: `deferSingleClick` в фабрике облачка
    // присваивает `timer` ПОСЛЕ `setTimeout` — синхронный вызов колбека упал
    // бы в TDZ («Cannot access 'timer' before initialization»).
    win['setTimeout'] = (fn: () => void) => setTimeout(fn, 0) as unknown as number;
  }
  if (win['clearTimeout'] === undefined) {
    win['clearTimeout'] = (t: unknown) => clearTimeout(t as NodeJS.Timeout);
  }
}

/**
 * Minimal `document` shim. `documentElement.style` covers CodeMirror 6's
 * import-time browser probing (the markdown editor is imported through the
 * editor chain).
 *
 * Слушатели документа собираются здесь же: таблица свойств перечитывает
 * значения по каналу `etn:property-values-refreshed` (ошибка ec5ba58c), и без
 * `addEventListener`/`dispatchEvent` этот путь не проверить. Список чистится на
 * каждую установку шима — тест шлёт событие тому построению, которое строит сам.
 */
const documentListeners = new Map<string, Array<(event: unknown) => void>>();

/**
 * События, которые производители отправили документу. Канал
 * `etn:property-values-refreshed` шлёт `CustomEvent` (в Node-раннере его нет),
 * поэтому шим заводит и класс события, и запись отправленного — иначе
 * поведение производителя (сохранение значения связи) не проверить.
 */
const dispatchedEvents: Array<{ type: string; detail: unknown }> = [];

function shimDocument(): void {
  documentListeners.clear();
  dispatchedEvents.length = 0;
  (globalThis as any).CustomEvent = class {
    type: string;
    detail: unknown;
    constructor(type: string, init?: { detail?: unknown }) {
      this.type = type;
      this.detail = init?.detail;
    }
  };
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    // Контейнеры значков-облачков (в т.ч. дефолтное облачко мысли, задача
    // 26006db4) строят SVG через `createElementNS` — как значки Lucide.
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    documentElement: { style: {} },
    body: new ShimElement('body'),
    addEventListener: (type: string, fn: (event: unknown) => void) => {
      const list = documentListeners.get(type) ?? [];
      list.push(fn);
      documentListeners.set(type, list);
    },
    removeEventListener: (type: string, fn: (event: unknown) => void) => {
      documentListeners.set(
        type,
        (documentListeners.get(type) ?? []).filter((handler) => handler !== fn),
      );
    },
    dispatchEvent: (event: { type: string; detail?: unknown }) => {
      dispatchedEvents.push({ type: event.type, detail: event.detail });
      for (const handler of documentListeners.get(event.type) ?? []) handler(event);
      return true;
    },
  };
}

/** Шлёт событие документа так, как это делает производитель правки значений. */
function dispatchDocumentEvent(type: string, detail: unknown): void {
  (globalThis as any).document.dispatchEvent({ type, detail });
}

/** Holds a reference to the shared window object the etn Proxy reads. */
let sharedWindow: Record<string, unknown> = {};

// Regression test for the editor «Свойства типа» group body (renderer).
//
// В задаче 8ab775d9 свойства типа редактируются через `buildTypePropertiesBody`
// (внутри `propertiesInternals.buildPropertiesBody` → wrapper). thought_ref-
// определения упразднены миграцией 040 — их место заняло `link`-свойство с
// автокомплитом и чипами; здесь мы тестируем URL-имущество, сохранённое
// под registry `property_id` (карточка 7d094c26).
describe('editor properties group body (DOM-shimmed)', () => {
  /**
   * Установка шима против набора определений + значений; возвращает обёртку
   * «Свойства типа» (тип рендера — `buildTypePropertiesBody`).
   */
  async function buildWithUrlFixture(
    definitions: Array<Record<string, unknown>>,
    values: Array<Record<string, unknown>>,
  ): Promise<ShimElement> {
    shimDocument();
    sharedWindow = (globalThis as any).window ?? {};
    (globalThis as any).window = sharedWindow;
    ensureWindowShims(sharedWindow);
    if (sharedWindow['etn'] === undefined) sharedWindow['etn'] = {};
    const etnApi = sharedWindow['etn'] as Record<string, unknown>;
    etnApi['types'] = { listTypeProperties: async () => definitions };
    etnApi['properties'] = { get: async () => values };
    if (etnApi['system'] === undefined) etnApi['system'] = {};
    (etnApi['system'] as Record<string, unknown>)['openExternal'] = async () => ({ status: 'ok' });

    const { propertiesInternals } = await import('../src/renderer/editor/properties.js');
    const { store } = await import('../src/renderer/state.js');
    store.update({ networkId: 'n1' } as any);

    const ctx = {
      ownerType: 'thought' as const,
      ownerId: 't1',
      thought: {
        id: 't1',
        title: 'T',
        type_id: 'ty1',
        icon: null,
        icon_kind: 'emoji',
        active: true,
        is_protected: false,
        is_root: false,
        fg_color: null,
        bg_color: null,
        font_bold: null,
        font_italic: null,
        font_underline: null,
        font_strike: null,
        synonyms: [],
        version: 1,
        created_at: '2026',
        updated_at: '2026',
      },
      link: null,
    };
    return propertiesInternals.buildPropertiesBody(ctx as any) as unknown as ShimElement;
  }

  it('matches stored values by registry property_id, not binding id (7d094c26)', async () => {
    // The fixture declares bindings whose binding `id` differs from the registry
    // `property_id` (legacy bindings created before the 0.6.5 registry split):
    // «Сайт» has id `p3` / property_id `rp3`, and the stored value is keyed by
    // `rp3`. A lookup by `definition.id` would miss it and render an empty field
    // even though the server stores the value (7d094c26).
    const definitions = [
      {
        id: 'p3',
        property_id: 'rp3',
        owner_type: 'thought_type',
        owner_id: 'ty1',
        key: 'Сайт',
        value_type: 'url',
        config: null,
        required: false,
        position: 0,
      },
    ];
    const values = [
      {
        id: 'v3',
        owner_type: 'thought',
        owner_id: 't1',
        property_id: 'rp3',
        value: 'https://example.com',
        updated_at: '2026',
      },
    ];
    const box = await buildWithUrlFixture(definitions, values);
    await new Promise((resolve) => setTimeout(resolve, 50));
    // Структура новой отрисовки: box → properties-type-body →
    // admin-table-wrap.prop-wrap → table → tbody → rows.
    const typeBody = box.children[0];
    assert.ok(typeBody !== undefined, 'type body rendered');
    const tableWrap = typeBody.children[0];
    assert.ok(tableWrap !== undefined, 'table wrapper rendered');
    const table = tableWrap.children[0];
    assert.ok(table !== undefined, 'table rendered');
    const tbody = table.children[0];
    assert.ok(tbody !== undefined, 'tbody rendered');

    // Single url property («Сайт», row index 0): the input must carry the value.
    // Приёмка 0.8.1: input обёрнут в .clearable-field (угловой «✕») внутри
    // form-row — [clearable-field, «Открыть»].
    const urlCell = tbody.children[0]?.children[1];
    const urlRow = urlCell?.children[0];
    const urlInput = urlRow?.children[0]?.children.find(
      (c) => c.tagName === 'input' && c.type === 'text',
    ) as ShimElement | undefined;
    assert.equal(
      urlInput?.value,
      'https://example.com',
      'single url value populated via registry property_id',
    );
  });

  it('renders link properties through the mini-cloud/chip picker path (a47947c8)', async () => {
    // link-свойство рендерится через `buildLinkValueEditor` — всегда
    // чип-режим (число целей link-свойства не ограничено, спека «properties»
    // 0.8.1): чипы-мини-облачка + поле живого поиска + «выбрать», инструкция
    // «Использовать унифицированные поля выбора ссылок в диалогах». Пустое
    // свойство без значений тоже даёт чип-поле с живым поиском — ввод не
    // пропадает после выбора значения.
    sharedWindow = (globalThis as any).window ?? {};
    (globalThis as any).window = sharedWindow;
    if (sharedWindow['etn'] === undefined) sharedWindow['etn'] = {};
    const etnApi = sharedWindow['etn'] as Record<string, unknown>;
    etnApi['types'] = {
      listTypeProperties: async () => [
        {
          id: 'lk1',
          property_id: 'lk1',
          owner_type: 'thought_type',
          owner_id: 'ty1',
          key: 'Упоминание',
          value_type: 'link',
          config: { allowed_link_type_id: 'lt1' },
          required: false,
          position: 0,
        },
        {
          id: 'lk2',
          property_id: 'lk2',
          owner_type: 'thought_type',
          owner_id: 'ty1',
          key: 'Соавторы',
          value_type: 'link',
          config: {},
          required: false,
          position: 1,
        },
      ],
    };
    etnApi['properties'] = {
      get: async () => [
        // Свойство-связь приходит формой LinkPropertyValues (0.8.1): рёбра
        // в values[], поля .value нет.
        {
          id: 'vlk2',
          owner_type: 'thought',
          owner_id: 't1',
          property_id: 'lk2',
          outside_type: false,
          property_name: 'Соавторы',
          value_type: 'link',
          direction: 'out',
          link_type_id: null,
          structural: false,
          count: 2,
          values: [
            {
              link_id: 'e1',
              target_id: 'ta1',
              target_title: 'Мысль ta1',
              target_type_id: null,
              comment: null,
            },
            {
              link_id: 'e2',
              target_id: 'ta2',
              target_title: 'Мысль ta2',
              target_type_id: null,
              comment: null,
            },
          ],
        },
      ],
    };
    etnApi['thoughts'] = {
      findDuplicates: async () => [],
      resolve: async (_n: string, ids: string[]) =>
        ids.map((id) => ({
          id,
          title: `Мысль ${id}`,
          type_id: null,
          icon: null,
          icon_kind: 'emoji',
          icon_attachment_id: null,
          active: true,
          marked_for_deletion: false,
          fg_color: null,
          bg_color: null,
          font_bold: null,
          font_italic: null,
          font_underline: null,
          font_strike: null,
        })),
    };
    if (etnApi['system'] === undefined) etnApi['system'] = {};
    (etnApi['system'] as Record<string, unknown>)['openExternal'] = async () => ({ status: 'ok' });

    const { propertiesInternals } = await import('../src/renderer/editor/properties.js');
    const { store } = await import('../src/renderer/state.js');
    store.update({ networkId: 'n1' } as any);

    const ctx = {
      ownerType: 'thought' as const,
      ownerId: 't1',
      thought: {
        id: 't1',
        title: 'T',
        type_id: 'ty1',
        icon: null,
        icon_kind: 'emoji',
        active: true,
        is_protected: false,
        is_root: false,
        fg_color: null,
        bg_color: null,
        font_bold: null,
        font_italic: null,
        font_underline: null,
        font_strike: null,
        synonyms: [],
        version: 1,
        created_at: '2026',
        updated_at: '2026',
      },
      link: null,
    };
    const box = propertiesInternals.buildPropertiesBody(ctx as any) as unknown as ShimElement;
    await new Promise((resolve) => setTimeout(resolve, 50));
    const typeBody = box.children[0]!;
    const tableWrap = typeBody.children[0]!;
    const table = tableWrap.children[0]!;
    const tbody = table.children[0]!;

    // Row 0 — single link property «Упоминание»: рендерится через
    // buildLinkValueEditor — всегда чип-режим (число целей link-свойства не
    // ограничено, спека «properties» 0.8.1), поле живого поиска остаётся в
    // поле вместе с чипами.
    const singleCell = tbody.children[0]?.children[1];
    assert.ok(singleCell !== undefined, 'single link cell rendered');
    // Структура (приёмка 0.8.1): link-value-editor > form-row >
    // link-value-wrap > [link-value-field, link-value-corner].
    const singleRoot = singleCell.children[0];
    const singleRow = singleRoot?.children[0];
    const singleWrap = singleRow?.children[0];
    const singleField = singleWrap?.children[0];
    const singleInput = singleField?.children.find(
      (c) => c.tagName === 'input' && c.type === 'text',
    ) as ShimElement | undefined;
    assert.ok(singleInput !== undefined, 'link chip field has a live-search input');
    assert.equal(
      singleInput!.placeholder,
      'Название мысли…',
      'empty link chip field uses the seed placeholder',
    );
    const singleCorner = singleWrap?.children.find((c) =>
      (c as ShimElement).className.split(' ').includes('link-value-corner'),
    );
    assert.ok(
      singleCorner !== undefined &&
        singleCorner.children.some((c) => c.textContent === '…'),
      'link chip field has the compact «…» picker button',
    );

    // Row 1 — link property «Соавторы»: два мини-облачка + поле добавления +
    // угловые кнопки.
    const multiCell = tbody.children[1]?.children[1];
    assert.ok(multiCell !== undefined, 'multi link cell rendered');
    const multiRoot = multiCell.children[0];
    const multiRow = multiRoot?.children[0];
    const multiWrap = multiRow?.children[0];
    const multiField = multiWrap?.children[0];
    const clouds = multiField?.children.filter((c) =>
      (c as ShimElement).className.split(' ').includes('prop-ref-cloud'),
    );
    assert.equal(clouds?.length, 2, 'one mini-cloud per stored id (multi link)');
    const addInput = multiField?.children.find(
      (c) => c.tagName === 'input',
    ) as ShimElement | undefined;
    assert.ok(addInput !== undefined, 'multi link has an add input');
    assert.equal(
      (addInput as ShimElement).placeholder,
      '+ ещё одну мысль',
      'multi link uses the chip add placeholder',
    );
    const multiCorner = multiWrap?.children.find((c) =>
      (c as ShimElement).className.split(' ').includes('link-value-corner'),
    );
    assert.ok(
      multiCorner !== undefined &&
        multiCorner.children.some((c) => c.textContent === '…') &&
        multiCorner.children.some((c) => c.textContent === '✕'),
      'multi link has the corner «…» and «✕» buttons',
    );
  });

  it('перечитывает значения по каналу правок — список обновляется (ошибка ec5ba58c)', async () => {
    // Своя правка с карты (диалог добавления, перетаскивание облачка, связь
    // эллипсом) и `crossResolve` снапшота шлют локальный канал: своего
    // realtime-эха у клиента нет, версию мысли правка ребра не поднимает — гейт
    // полной пересборки редактора не срабатывает, и таблица свойств осталась бы
    // со снимком значений, прочитанным при построении. Тест держит именно
    // конец-слушатель: событие канала обязано привести к перечитыванию значений.
    const definitions = [
      {
        id: 'p3',
        property_id: 'rp3',
        owner_type: 'thought_type',
        owner_id: 'ty1',
        key: 'Сайт',
        value_type: 'url',
        config: null,
        required: false,
        position: 0,
      },
    ];
    const values: Array<Record<string, unknown>> = [
      {
        id: 'v3',
        owner_type: 'thought',
        owner_id: 't1',
        property_id: 'rp3',
        value: 'https://old.test',
        updated_at: '2026',
      },
    ];
    const box = await buildWithUrlFixture(definitions, values);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(
      singleUrlInput(box)?.value,
      'https://old.test',
      'таблица построена по первому снимку значений',
    );

    // Правка ребра на сервере: следующий ответ `properties.get` уже новый.
    values[0] = { ...values[0], value: 'https://new.test', id: 'v3b' };
    dispatchDocumentEvent('etn:property-values-refreshed', { key: 'Сайт' });
    await new Promise((resolve) => setTimeout(resolve, 50));

    assert.equal(
      singleUrlInput(box)?.value,
      'https://new.test',
      'значение перечитано по каналу без пересборки карточки',
    );
  });

  /** Значение одиночного url-свойства в отрисованной таблице (первая строка). */
  function singleUrlInput(box: ShimElement): ShimElement | undefined {
    const typeBody = box.children[0];
    const tableWrap = typeBody?.children[0];
    const table = tableWrap?.children[0];
    const tbody = table?.children[0];
    const cell = tbody?.children[0]?.children[1];
    const row = cell?.children[0];
    return row?.children[0]?.children.find(
      (c) => c.tagName === 'input' && c.type === 'text',
    ) as ShimElement | undefined;
  }
});

/**
 * Regression test for the «Свойства вне типа» group (task 6a83abe4,
 * 0.6.5 «Значения вне типа сохраняются»). The group lives BELOW the main
 * properties table and renders the values whose property is no longer attached
 * to the owner's type — read-only, one «×» per row.
 */
// В задаче 8ab775d9 «Свойства вне типа» переехали в собственную группу
// вкладки «Свойства» (buildOutsidePropertiesBody), а не вложены в основную
// таблицу. Этот describe проверяет, что `buildPropertiesBody` отныне НЕ
// рендерит outside-type значения — они живут в отдельной группе.
// Сама отдельная группа тестируется через editor-internals (editor.ts) и
// через mount-интеграцию (см. renderer-editor-mount.test.ts); здесь же —
// ключевая инвариантность разделения.
describe('editor properties — «Свойства вне типа» group (0.6.5)', () => {
  /**
   * Spins up `buildPropertiesBody` against a thought that has at least one
   * value flagged `outside_type: true`. The `outsideValues` parameter
   * controls which `PropertyValue` rows the mock returns with that flag.
   *
   * Reuses the SAME `sharedWindow` (set up by the first describe block).
   */
  async function renderWithOutsideType(
    outsideValues: Array<{
      id: string;
      property_id: string;
      property_name: string;
      value_type: string;
      value: unknown;
      outside_type: true;
      updated_at?: string;
    }>,
  ): Promise<ShimElement> {
    shimDocument();
    sharedWindow = (globalThis as any).window ?? {};
    (globalThis as any).window = sharedWindow;
    ensureWindowShims(sharedWindow);
    if (sharedWindow['etn'] === undefined) sharedWindow['etn'] = {};
    const etnApi = sharedWindow['etn'] as Record<string, unknown>;
    if (etnApi['system'] === undefined) etnApi['system'] = {};
    (etnApi['system'] as Record<string, unknown>)['openExternal'] = async () => ({ status: 'ok' });

    etnApi['types'] = {
      // Одно свойство «Новое», которое есть в типе — основная таблица
      // рендерит его; outside-type значения остаются в отдельной группе.
      listTypeProperties: async () => [
        {
          id: 'pNew',
          property_id: 'pNew',
          owner_type: 'thought_type',
          owner_id: 'ty2',
          key: 'Новое',
          value_type: 'text',
          config: null,
          required: false,
          position: 0,
        },
      ],
    };
    etnApi['properties'] = {
      get: async () => [
        {
          id: 'v1',
          owner_type: 'thought',
          owner_id: 't1',
          property_id: 'pNew',
          property_name: 'Новое',
          value_type: 'text',
          value: 'текущее',
          outside_type: false,
          updated_at: '2026',
        },
        ...outsideValues,
      ],
    };

    const { propertiesInternals } = await import('../src/renderer/editor/properties.js');
    const { store } = await import('../src/renderer/state.js');
    store.update({ networkId: 'n1' } as any);

    const ctx = {
      ownerType: 'thought' as const,
      ownerId: 't1',
      thought: {
        id: 't1',
        title: 'T',
        type_id: 'ty2',
        icon: null,
        icon_kind: 'emoji',
        active: true,
        is_protected: false,
        is_root: false,
        fg_color: null,
        bg_color: null,
        font_bold: null,
        font_italic: null,
        font_underline: null,
        font_strike: null,
        synonyms: [],
        version: 1,
        created_at: '2026',
        updated_at: '2026',
      },
      link: null,
    };
    return propertiesInternals.buildPropertiesBody(ctx as any) as unknown as ShimElement;
  }

  /** Рекурсивно ищет элемент с классом `className` в поддереве. */
  function findByClass(root: ShimElement, className: string): ShimElement | undefined {
    if (root.className === className) return root;
    for (const child of root.children) {
      const hit = findByClass(child, className);
      if (hit !== undefined) return hit;
    }
    return undefined;
  }

  it('outside-type values are not rendered in the main «Свойства типа» table (8ab775d9)', async () => {
    // outside-type значение с property_name, отличным от определений типа —
    // оно НЕ должно появиться в основной таблице «Свойства типа».
    const box = await renderWithOutsideType([
      {
        id: 'vOut1',
        property_id: 'pDropped',
        property_name: 'Отвалившееся',
        value_type: 'text',
        value: 'историческое значение',
        outside_type: true,
        updated_at: '2026',
      },
    ]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    // prop-outside-* — маркеры отдельной группы; их быть не должно в
    // buildPropertiesBody (это «Свойства типа», не «Свойства вне типа»).
    assert.ok(
      findByClass(box, 'prop-outside') === undefined,
      'main table must not contain the outside-type root',
    );
    assert.ok(
      findByClass(box, 'prop-outside-table') === undefined,
      'main table must not contain the outside-type table',
    );
    assert.ok(
      findByClass(box, 'prop-outside-wrap') === undefined,
      'main table must not contain the legacy outside-type wrapper',
    );
    // И само название свойства «Отвалившееся» нигде в дереве нет —
    // иначе оно бы отрисовалось в основной таблице.
    const haystack = JSON.stringify(box);
    assert.equal(
      haystack.includes('Отвалившееся'),
      false,
      'outside-type property name must not leak into the main table',
    );
  });

  it('hides the group entirely when no value carries outside_type: true (smoke)', async () => {
    // Архитектурный smoke: без outside-type значений buildPropertiesBody
    // возвращает «Свойства типа» без каких-либо outside-type артефактов.
    const box = await renderWithOutsideType([]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(
      findByClass(box, 'prop-outside') === undefined,
      'no outside-type root when there are no outside-type values',
    );
  });

  it('типовой скаляр несёт значок вида значения, как в эталонном списке (8d78fada)', async () => {
    const box = await renderWithOutsideType([]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const nameCells = box.findAll((node) => node.className.includes('prop-name-cell'));
    assert.ok(nameCells.length > 0, 'типовая таблица построена');
    const icon = nameCells[0]!.findAll((node) =>
      node.className.includes('property-list-icon'),
    )[0];
    assert.ok(icon !== undefined, 'у имени типового скаляра есть значок вида значения');
  });
});

describe('editor properties — внетиповые свойства-связи в «Свойства вне типа» (e5cfacb9)', () => {
  /**
   * Ошибка e5cfacb9: живое ребро обязано проецироваться в свойство — типовое
   * или внетиповое. Здесь — таблица отдельной группы с миксом: скаляр вне
   * типа + свойство-связь вне типа без ключа реестра (легаси-рёбра, чей тип
   * связи не имеет свойства в реестре).
   */
  it('renders an outside-type link property without a registry key as read-only chips', async () => {
    shimDocument();
    sharedWindow = (globalThis as any).window ?? {};
    (globalThis as any).window = sharedWindow;
    if (sharedWindow['etn'] === undefined) sharedWindow['etn'] = {};
    const etnApi = sharedWindow['etn'] as Record<string, unknown>;
    if (etnApi['system'] === undefined) etnApi['system'] = {};
    (etnApi['system'] as Record<string, unknown>)['openExternal'] = async () => ({ status: 'ok' });

    const { propertiesInternals } = await import('../src/renderer/editor/properties.js');
    const table = propertiesInternals.buildOutsideTypeTable(
      [
        {
          id: 'vOut',
          owner_type: 'thought',
          owner_id: 't1',
          property_id: 'pDropped',
          property_name: 'Отвалившееся',
          value_type: 'text',
          value: 'историческое значение',
          outside_type: true,
          updated_at: '2026',
        },
        {
          id: '',
          owner_type: 'thought',
          owner_id: 't1',
          property_id: '',
          outside_type: true,
          property_name: 'Сотрудники',
          value_type: 'link',
          direction: 'out',
          link_type_id: 'lt1',
          structural: false,
          count: 2,
          values: [
            { link_id: 'l1', target_id: 'p1', target_title: 'Иванов', target_type_id: null, comment: null },
            { link_id: 'l2', target_id: 'p2', target_title: 'Петров', target_type_id: null, comment: null },
          ],
        },
      ],
      'n1',
      'thought',
      't1',
      () => {},
    );

    const json = JSON.stringify(table);
    // Обе строки таблицы: скаляр вне типа и свойство-связь вне типа.
    assert.ok(json.includes('Отвалившееся'), 'scalar outside-type row is rendered');
    assert.ok(json.includes('Сотрудники'), 'outside-type link row is rendered');
    assert.ok(!json.includes('Сотрудники (связь)'), 'подписи типа в скобках у имени нет (9717157f)');
    assert.ok(json.includes('Иванов'), 'edge target chip #1');
    assert.ok(json.includes('Петров'), 'edge target chip #2');
    // Read-only для рёбер без ключа реестра: нет маркеров редактора-поля
    // («выбрать») у этой строки.
    assert.equal(
      json.includes('link-value-corner'),
      false,
      'registry-less link chips must not carry editor corner buttons',
    );
    // 0.14.1 (задача 626b29bd): скаляр вне типа — полноценная редактируемая
    // строка общего редактора значения, а не read-only подпись.
    assert.ok(
      (table as unknown as ShimElement).querySelectorAll('input').length > 0,
      'скаляр вне типа редактируется общим редактором значения',
    );
    // Ошибка 748b80fd: у внетипового ребра без реестрового свойства остался
    // крестик очистки набора (ключ записи — display-имя стороны связи);
    // у скаляра теперь штатный крестик поля редактора, а не `prop-outside-remove`.
    const clearButtons = json.split('prop-outside-remove').length - 1;
    assert.equal(clearButtons, 1, '748b80fd: outside-type link set keeps its clear button');
  });

  /**
   * Задача 3df6b477: строки «Свойства вне типа» обновляются инкрементально
   * (`reconcileKeyed`), а не пересобираются коллекцией на каждом перечитывании.
   * Проверяем identity неизменившихся строк при realtime-правке значения и при
   * перепривязке к другому владельцу.
   */
  it('строки «Свойства вне типа» обновляются инкрементально (3df6b477)', async () => {
    shimDocument();
    sharedWindow = (globalThis as any).window ?? {};
    (globalThis as any).window = sharedWindow;
    ensureWindowShims(sharedWindow);
    if (sharedWindow['etn'] === undefined) sharedWindow['etn'] = {};
    const etnApi = sharedWindow['etn'] as Record<string, unknown>;
    etnApi['system'] = { openExternal: async () => ({ status: 'ok' }) };

    const scalar = (id: string, propertyId: string, name: string, value: string) => ({
      id,
      owner_type: 'thought',
      owner_id: 't1',
      property_id: propertyId,
      property_name: name,
      value_type: 'text',
      value,
      outside_type: true,
      updated_at: '2026',
    });
    let values: Array<Record<string, unknown>> = [
      scalar('v1', 'po1', 'Отвалившееся', 'A'),
      scalar('v2', 'po2', 'Ещё одно', 'B'),
    ];
    etnApi['properties'] = {
      get: async () => values,
      remove: async () => undefined,
    };

    const { propertiesInternals } = await import('../src/renderer/editor/properties.js');
    const { store } = await import('../src/renderer/state.js');
    store.update({ networkId: 'n1' } as any);

    const target = { ownerType: 'thought' as const, ownerId: 't1', typeId: null, hasOwnType: false };
    const body = propertiesInternals.buildOutsidePropertiesBody(target) as unknown as ShimElement;
    (globalThis as any).document.body.append(body);
    await new Promise((resolve) => setTimeout(resolve, 10));

    const wrap = body.children[0] as ShimElement;
    const table = wrap.children[0] as ShimElement;
    const tbody = table.children[0] as ShimElement;
    assert.equal(tbody.children.length, 2, 'обе строки вне типа построены');
    const row1 = tbody.children.find((r) => r.getAttribute('data-key') === 'po1')!;
    const row2 = tbody.children.find((r) => r.getAttribute('data-key') === 'po2')!;
    // 8d78fada: у скаляров в группе «Свойства вне типа» есть значок вида
    // значения — как в типовой строке и эталонном списке свойств.
    for (const row of [row1, row2]) {
      const nameCell = row.children[0]!;
      assert.equal(
        nameCell.findAll((node) => node.className.includes('property-list-icon')).length,
        1,
        `у строки «${nameCell.flatText()}» ровно один значок вида значения`,
      );
    }
    const row2Name = row2.children[0];

    // Realtime property-value.set: меняется значение po1, соседняя строка po2
    // не должна быть пересоздана или пересобрана.
    values = [scalar('v1', 'po1', 'Отвалившееся', 'A2'), scalar('v2', 'po2', 'Ещё одно', 'B')];
    dispatchDocumentEvent('etn:property-values-refreshed', undefined);
    await new Promise((resolve) => setTimeout(resolve, 10));

    assert.ok(wrap.children[0] === table, 'узел таблицы сохранён');
    assert.ok(table.children[0] === tbody, 'узел tbody сохранён');
    const row1After = tbody.children.find((r) => r.getAttribute('data-key') === 'po1')!;
    const row2After = tbody.children.find((r) => r.getAttribute('data-key') === 'po2')!;
    assert.ok(row1After === row1, 'строка изменённого значения сохранена как узел');
    assert.ok(row2After === row2, 'соседняя неизменившаяся строка — тот же узел');
    assert.ok(row2After.children[0] === row2Name, 'соседняя строка не пересобиралась');
    assert.ok(JSON.stringify(row1After).includes('A2'), 'значение изменённой строки обновлено');

    // Перепривязка к другому владельцу: строки с теми же ключами переиспользуются
    // как узлы (update), а не пересоздаются вместе с таблицей.
    values = [scalar('v3', 'po1', 'Отвалившееся', 'C'), scalar('v4', 'po2', 'Ещё одно', 'D')];
    target.ownerId = 't2';
    dispatchDocumentEvent('etn:property-values-refreshed', undefined);
    await new Promise((resolve) => setTimeout(resolve, 10));

    assert.ok(wrap.children[0] === table, 'таблица не пересобрана при перепривязке');
    const row1T2 = tbody.children.find((r) => r.getAttribute('data-key') === 'po1')!;
    assert.ok(row1T2 === row1, 'строка того же ключа сохранена как узел при перепривязке');
    assert.ok(JSON.stringify(row1T2).includes('C'), 'значение нового владельца отрисовано');
  });

  /**
   * Круг 1 проверки задачи 3df6b477: у рёбер типа связи без свойства в реестре
   * display-имя НЕ уникально (уникальна только пара forward/reverse), поэтому
   * ключ строки берётся из серверной пары «тип связи + направление». Иначе два
   * типа с одинаковым `name_forward` дали бы дубль ключа, и `reconcileKeyed`
   * упал бы в async `reload()` — группа «Свойства вне типа» опустела бы.
   */
  it('дубликаты display-имени типа связи не ломают reconcile (3df6b477)', async () => {
    shimDocument();
    sharedWindow = (globalThis as any).window ?? {};
    (globalThis as any).window = sharedWindow;
    ensureWindowShims(sharedWindow);
    if (sharedWindow['etn'] === undefined) sharedWindow['etn'] = {};
    const etnApi = sharedWindow['etn'] as Record<string, unknown>;
    etnApi['system'] = { openExternal: async () => ({ status: 'ok' }) };
    etnApi['thoughts'] = { resolve: async () => [] };

    const linkRow = (linkTypeId: string, targetId: string) => ({
      id: '',
      owner_type: 'thought',
      owner_id: 't1',
      property_id: '',
      outside_type: true,
      property_name: 'связано с',
      value_type: 'link',
      direction: 'out',
      link_type_id: linkTypeId,
      structural: false,
      count: 1,
      values: [
        {
          link_id: `l-${linkTypeId}`,
          target_id: targetId,
          target_title: targetId,
          target_type_id: null,
          comment: null,
        },
      ],
    });

    const { propertiesInternals } = await import('../src/renderer/editor/properties.js');
    const table = propertiesInternals.buildOutsideTypeTable(
      [linkRow('lt1', 'p1'), linkRow('lt2', 'p2')] as any,
      'n1',
      'thought',
      't1',
      () => {},
    ) as unknown as ShimElement;

    const tbody = table.children[0]!.children[0] as ShimElement;
    assert.equal(tbody.children.length, 2, 'обе строки с одинаковым display-именем отрисованы');
    const keys = tbody.children.map((r) => r.getAttribute('data-key'));
    assert.equal(new Set(keys).size, 2, 'ключи строк уникальны');
    const json = JSON.stringify(table);
    assert.ok(json.includes('связано с'), 'display-имя отрисовано');
    assert.ok(json.includes('p1') && json.includes('p2'), 'обе строки несут своё ребро');
  });
});

describe('внетиповые строки: сторона и исключение присутствующих (626b29bd)', () => {
  /** Модуль строится поверх шимов (DOM нужен для констант модуля). */
  async function internals(): Promise<any> {
    if (loadedModule === null) {
      shimDocument();
      (globalThis as any).window = {
        etn: {},
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      };
      loadedModule = await import('../src/renderer/editor/properties.js');
    }
    return loadedModule.propertiesInternals;
  }

  function linkValue(
    propertyId: string,
    side: 'source' | 'target',
    direction: 'out' | 'in',
    propertyName: string,
  ): any {
    return {
      property_id: propertyId,
      property_name: propertyName,
      value_type: 'link',
      outside_type: true,
      direction,
      side,
      link_type_id: 'lt1',
      structural: false,
      count: 1,
      values: [],
    };
  }

  it('симметричные стороны одного свойства — разные ключи строк', async () => {
    const { outsideRowKey } = await internals();
    const source = outsideRowKey(linkValue('p-sym', 'source', 'out', 'см. также'));
    const target = outsideRowKey(linkValue('p-sym', 'target', 'in', 'см. также'));
    assert.notEqual(source, target, 'стороны одного property_id не схлопываются');
  });

  it('определение внетиповой двухсторонней строки несёт сторону из значения (45248206)', async () => {
    const { outsideLinkDefinition } = await internals();
    // Именно этот объект `buildOutsideLinkCell` передаёт в `buildEditorCell`
    // → `buildValueEditor`; снятие рёбер читает `definition.side`. Тест не
    // передаёт сторону мимо пути построения — только серверную проекцию.
    const target = outsideLinkDefinition(
      linkValue('p-sym', 'target', 'in', 'Содержится в B'),
      'thought',
    );
    assert.equal(target.side, 'target', 'сторона строки попала в определение');
    assert.equal(target.key, 'Содержится в B');
    assert.deepEqual(target.config, { link_type_id: 'lt1', direction: 'in' });

    const source = outsideLinkDefinition(
      linkValue('p-sym', 'source', 'out', 'Содержит A'),
      'thought',
    );
    assert.equal(source.side, 'source');
    assert.deepEqual(source.config, { link_type_id: 'lt1', direction: 'out' });
  });

  it('ограничение типов значения внетиповой строки — из привязок реестра по стороне (f8f8fa49)', async () => {
    const { outsideLinkDefinition, pendingOutsideDefinition } = await internals();
    // Конфиг реестра намеренно содержит запрещённый legacy-ключ: редактор
    // значения его не читает, ограничение — только по привязкам.
    const registry = {
      id: 'p-org',
      name: 'Место работы',
      value_type: 'link',
      config: {
        link_type_id: 'lt1',
        allowed_target_type_ids: ['tt-forbidden'],
        show_on_map: true,
      },
      description: null,
      binding_source_type_ids: ['tt-person'],
      binding_target_type_ids: ['tt-org'],
    };
    const source = outsideLinkDefinition(
      linkValue('p-org', 'source', 'out', 'Место работы'),
      'thought',
      registry,
    );
    assert.deepEqual(
      source.config,
      { link_type_id: 'lt1', direction: 'out' },
      'config реестра целиком в определение не переносится',
    );
    assert.deepEqual(
      source.allowed_opposite_type_ids,
      ['tt-org'],
      'прямое имя: допустимые цели — типы привязок стороны назначения',
    );

    const target = outsideLinkDefinition(
      linkValue('p-org', 'target', 'in', 'Сотрудники'),
      'thought',
      registry,
    );
    assert.deepEqual(
      target.allowed_opposite_type_ids,
      ['tt-person'],
      'обратное имя: допустимые источники — типы привязок стороны источника',
    );

    const noRegistry = outsideLinkDefinition(
      linkValue('p-out', 'source', 'out', 'Без реестра'),
      'thought',
    );
    assert.deepEqual(noRegistry.allowed_opposite_type_ids, [], 'нет реестра — нет ограничения');

    // Строка-черновик «+ свойство»: определение собирается из того же снимка
    // реестра и несёт тот же набор (сторона — выбранный конец связи).
    const pending = pendingOutsideDefinition(
      {
        propertyId: 'p-org',
        property: registry,
        name: 'Сотрудники',
        side: 'target',
        linkTypeId: 'lt1',
        focus: false,
      },
      'thought',
    );
    assert.deepEqual(pending.allowed_opposite_type_ids, ['tt-person']);
    assert.equal('allowed_target_type_ids' in (pending.config ?? {}), false);
  });

  it('уникальность по стороне сохраняется и у рёбер без реестрового свойства', async () => {
    const { outsideRowKey } = await internals();
    assert.equal(
      outsideRowKey(linkValue('', 'source', 'out', 'одно имя')),
      'link:lt1|out',
      'legacy-ключ — тип связи + направление',
    );
  });

  it('присутствующие: типовая группа (определения) + внетиповые значения по стороне', async () => {    const { presentPropertyRowIds } = await internals();
    const ids = presentPropertyRowIds(
      [
        linkValue('p-out', 'source', 'out', 'вперёд'),
        {
          id: 'v1',
          property_id: 'p-scalar-out',
          property_name: 'Личное',
          value_type: 'text',
          value: 'x',
          outside_type: true,
          owner_type: 'thought',
          owner_id: 't1',
          updated_at: '2026',
        },
      ],
      [
        {
          property_id: 'p-scalar-typed',
          value_type: 'text',
          config: null,
          side: null,
        },
        {
          property_id: 'p-link-typed',
          value_type: 'link',
          config: { link_type_id: 'lt2' },
          side: 'target',
        },
        // Структурные «Родители»/«Потомки» в пикер не попадают вовсе.
        {
          property_id: 'p-structural',
          value_type: 'link',
          config: { structural: true, link_type_id: null },
          side: null,
        },
      ],
      [],
    );
    assert.ok(ids.has('p-scalar-typed'), 'типовой скаляр присутствует');
    assert.ok(ids.has('p-link-typed:target'), 'типовая сторона связи присутствует по стороне');
    assert.ok(!ids.has('p-link-typed:source'), 'вторая сторона не исключается');
    assert.ok(ids.has('p-out:source'), 'внетиповое значение по стороне');
    assert.ok(ids.has('p-scalar-out'), 'внетиповой скаляр');
    assert.ok(!ids.has('p-structural'), 'системное структурное свойство не считается');
  });

  it('обе группы «Свойства» развёрнуты по умолчанию; сохранённые свёртости не трогаются', () => {
    const src = readFileSync(
      resolve(import.meta.dirname, '..', 'src', 'renderer', 'editor', 'properties.ts'),
      'utf8',
    );
    assert.match(
      src,
      /id: 'properties\.type',[\s\S]{0,120}?defaultCollapsed: false/,
      '«Свойства типа» развёрнута по умолчанию',
    );
    assert.match(
      src,
      /id: 'properties\.outside',[\s\S]{0,120}?defaultCollapsed: false/,
      '«Свойства вне типа» развёрнута по умолчанию (было true)',
    );
    // Дефолт применяется только без сохранённого значения: `groupSection`
    // читает `collapsedGroups[groupId]` раньше `defaultCollapsed`.
    const group = readFileSync(
      resolve(import.meta.dirname, '..', 'src', 'renderer', 'editor', 'group.ts'),
      'utf8',
    );
    assert.match(
      group,
      /const saved = store\.state\.collapsedGroups\[spec\.id\];\s*return saved === undefined \? spec\.defaultCollapsed === true : saved;/,
      'сохранённая свёрнутость пользователя сильнее дефолта',
    );
  });
});

describe('типовая строка связи и значение чужой стороны (45248206, повтор Z6)', () => {
  /**
   * Состояние из репро верификатора: у одного симметричного свойства
   * привязана типовая сторона (`source`), а значение ДРУГОЙ стороны
   * (`target`) лежит внетиповым. До правки обе записи несли один непустой
   * `property_id`, и типовая строка получала последнюю запись из `values` —
   * обычно внетиповую: показывала чужие цели, а «×» на видимом чипе трогал
   * невидимое пользователю значение.
   */
  const edge = (linkId: string, targetId: string, title: string): Record<string, unknown> => ({
    link_id: linkId,
    target_id: targetId,
    target_title: title,
    target_type_id: null,
    comment: null,
  });

  const definitions = [
    {
      id: 'lk1',
      property_id: 'p-sym',
      owner_type: 'thought_type',
      owner_id: 'ty1',
      key: 'Содержит A',
      value_type: 'link',
      config: { link_type_id: 'lt1', direction: 'out' },
      required: false,
      position: 0,
      side: 'source',
    },
  ];
  const values = [
    {
      property_id: 'p-sym',
      property_name: 'Содержит A',
      value_type: 'link',
      outside_type: false,
      direction: 'out',
      side: 'source',
      link_type_id: 'lt1',
      structural: false,
      count: 2,
      values: [edge('l-typed-1', 'typed-1', 'Цель SOURCE'), edge('l-typed-2', 'typed-2', 'Цель SOURCE 2')],
    },
    {
      property_id: 'p-sym',
      property_name: 'Содержится в B',
      value_type: 'link',
      outside_type: true,
      direction: 'in',
      side: 'target',
      link_type_id: 'lt1',
      structural: false,
      count: 2,
      values: [edge('l-out-1', 'outside-1', 'Цель TARGET'), edge('l-out-2', 'outside-2', 'Цель TARGET 2')],
    },
  ];

  interface MixedSideFixture {
    typedRow: ShimElement;
    outsideRow: ShimElement;
    saves: unknown[][];
  }

  async function buildMixedSides(): Promise<MixedSideFixture> {
    shimDocument();
    sharedWindow = (globalThis as any).window ?? {};
    (globalThis as any).window = sharedWindow;
    ensureWindowShims(sharedWindow);
    if (sharedWindow['etn'] === undefined) sharedWindow['etn'] = {};
    const etnApi = sharedWindow['etn'] as Record<string, unknown>;
    const saves: unknown[][] = [];
    etnApi['types'] = { listTypeProperties: async () => definitions };
    etnApi['properties'] = {
      get: async () => values,
      set: async (...args: unknown[]) => {
        saves.push(args);
      },
    };
    etnApi['thoughts'] = {
      findDuplicates: async () => [],
      resolve: async (_n: string, ids: string[]) =>
        ids.map((id) => ({
          id,
          title: id,
          type_id: null,
          icon: null,
          icon_kind: 'emoji',
          icon_attachment_id: null,
          active: true,
          marked_for_deletion: false,
          fg_color: null,
          bg_color: null,
          font_bold: null,
          font_italic: null,
          font_underline: null,
          font_strike: null,
        })),
    };
    if (etnApi['system'] === undefined) etnApi['system'] = {};
    (etnApi['system'] as Record<string, unknown>)['openExternal'] = async () => ({ status: 'ok' });

    const { propertiesInternals } = await import('../src/renderer/editor/properties.js');
    const { store } = await import('../src/renderer/state.js');
    store.update({ networkId: 'n1' } as any);
    const ctx = {
      ownerType: 'thought' as const,
      ownerId: 't1',
      thought: {
        id: 't1',
        title: 'T',
        type_id: 'ty1',
        icon: null,
        icon_kind: 'emoji',
        active: true,
        is_protected: false,
        is_root: false,
        fg_color: null,
        bg_color: null,
        font_bold: null,
        font_italic: null,
        font_underline: null,
        font_strike: null,
        synonyms: [],
        version: 1,
        created_at: '2026',
        updated_at: '2026',
      },
      link: null,
    };
    const box = propertiesInternals.buildPropertiesBody(ctx as any) as unknown as ShimElement;
    await new Promise((resolve) => setTimeout(resolve, 50));
    const typedTbody = box.children[0]!.children[0]!.children[0]!.children[0]!;
    const typedRow = typedTbody.children[0]!;
    const outsideRoot = propertiesInternals.buildOutsideTypeTable(
      (values as any[]).filter((v) => v.outside_type === true),
      'n1',
      'thought',
      't1',
      () => undefined,
    ) as unknown as ShimElement;
    const outsideRow = outsideRoot.children[0]!.children[0]!.children[0]!;
    return { typedRow, outsideRow, saves };
  }

  function chipIds(row: ShimElement): string[] {
    return row
      .findAll((e) => e.dataset['id'] !== undefined && e.className.includes('cloud-profile-chip'))
      .map((e) => e.dataset['id']!);
  }

  it('типовая строка показывает чипы своей стороны, внетиповая — своей', async () => {
    const { typedRow, outsideRow } = await buildMixedSides();
    assert.deepEqual(chipIds(typedRow).sort(), ['typed-1', 'typed-2'], 'типовая — свои цели');
    assert.deepEqual(chipIds(outsideRow).sort(), ['outside-1', 'outside-2'], 'внетиповая — свои цели');
  });

  it('«×» на типовой строке снимает только типовое значение', async () => {
    const { typedRow, saves } = await buildMixedSides();
    const chip = typedRow.findAll((e) => e.dataset['id'] === 'typed-1')[0];
    assert.ok(chip !== undefined, 'виден чип типовой цели');
    const btn = chip!.findAll((e) => e.className.includes('st-f-clear-inline'))[0];
    assert.ok(btn !== undefined, 'у чипа есть «×»');
    btn!.fire('click', {
      shiftKey: true,
      preventDefault: () => undefined,
      stopPropagation: () => undefined,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(
      saves,
      [['n1', 'thought', 't1', 'Содержит A', ['typed-2'], 'source']],
      'записана типовая сторона без снятой типовой цели',
    );
  });

  it('«×» на внетиповой строке снимает только внетиповое значение', async () => {
    const { outsideRow, saves } = await buildMixedSides();
    const chip = outsideRow.findAll((e) => e.dataset['id'] === 'outside-1')[0];
    assert.ok(chip !== undefined, 'виден чип внетиповой цели');
    const btn = chip!.findAll((e) => e.className.includes('st-f-clear-inline'))[0];
    assert.ok(btn !== undefined, 'у чипа есть «×»');
    btn!.fire('click', {
      shiftKey: true,
      preventDefault: () => undefined,
      stopPropagation: () => undefined,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(
      saves,
      [['n1', 'thought', 't1', 'Содержится в B', ['outside-2'], 'target']],
      'записана внетиповая сторона без снятой внетиповой цели',
    );
  });

  it('типовая строка ОБРАТНОЙ стороны пишет пару «имя стороны + сторона» (d9bc6012)', async () => {
    // Карточка мысли: свойство-связь привязано стороной target, и сервер
    // отдаёт эффективным ключом имя ЭТОЙ стороны («Содержится в B»). Запись
    // обязана уйти той же парой; реестровое имя адресовало бы source, и
    // пользователь сохранял бы значение не под тем именем (ошибка d9bc6012).
    shimDocument();
    sharedWindow = (globalThis as any).window ?? {};
    (globalThis as any).window = sharedWindow;
    ensureWindowShims(sharedWindow);
    if (sharedWindow['etn'] === undefined) sharedWindow['etn'] = {};
    const etnApi = sharedWindow['etn'] as Record<string, unknown>;
    const saves: unknown[][] = [];
    etnApi['types'] = {
      listTypeProperties: async () => [
        {
          id: 'lk-rev',
          property_id: 'p-rev',
          owner_type: 'thought_type',
          owner_id: 'ty1',
          key: 'Содержится в B',
          value_type: 'link',
          config: { link_type_id: 'lt1', direction: 'in' },
          required: false,
          position: 0,
          side: 'target',
        },
      ],
    };
    etnApi['properties'] = {
      get: async () => [
        {
          property_id: 'p-rev',
          property_name: 'Содержится в B',
          value_type: 'link',
          outside_type: false,
          direction: 'in',
          side: 'target',
          link_type_id: 'lt1',
          structural: false,
          count: 2,
          values: [
            edge('rev-1', 'rev-target-1', 'Цель 1'),
            edge('rev-2', 'rev-target-2', 'Цель 2'),
          ],
        },
      ],
      set: async (...args: unknown[]) => {
        saves.push(args);
      },
    };
    etnApi['thoughts'] = { findDuplicates: async () => [], resolve: async () => [] };
    if (etnApi['system'] === undefined) etnApi['system'] = {};
    (etnApi['system'] as Record<string, unknown>)['openExternal'] = async () => ({ status: 'ok' });

    const { propertiesInternals } = await import('../src/renderer/editor/properties.js');
    const { store } = await import('../src/renderer/state.js');
    store.update({ networkId: 'n1' } as any);
    const box = propertiesInternals.buildPropertiesBody({
      ownerType: 'thought',
      ownerId: 't1',
      thought: {
        id: 't1',
        title: 'T',
        type_id: 'ty1',
        icon: null,
        icon_kind: 'emoji',
        active: true,
        is_protected: false,
        is_root: false,
        fg_color: null,
        bg_color: null,
        font_bold: null,
        font_italic: null,
        font_underline: null,
        font_strike: null,
        synonyms: [],
        version: 1,
        created_at: '2026',
        updated_at: '2026',
      },
      link: null,
    } as any) as unknown as ShimElement;
    await new Promise((resolve) => setTimeout(resolve, 50));

    const row = box.children[0]!.children[0]!.children[0]!.children[0]!.children[0]!;
    const chip = row.findAll((e) => e.dataset['id'] === 'rev-target-1')[0];
    assert.ok(chip !== undefined, 'виден чип обратной стороны');
    const btn = chip!.findAll((e) => e.className.includes('st-f-clear-inline'))[0];
    assert.ok(btn !== undefined, 'у чипа есть «×»');
    btn!.fire('click', {
      shiftKey: true,
      preventDefault: () => undefined,
      stopPropagation: () => undefined,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(
      saves,
      [['n1', 'thought', 't1', 'Содержится в B', ['rev-target-2'], 'target']],
      'ключ записи — имя обратной стороны, сторона — target',
    );
  });

  it('definitionValueKey: property_id + сторона у связи, property_id у скаляра', async () => {
    const { propertiesInternals } = await import('../src/renderer/editor/properties.js');
    const key = propertiesInternals.definitionValueKey as unknown as (
      d: Record<string, unknown>,
    ) => string;
    assert.equal(key({ property_id: 'p-sym', value_type: 'link', side: 'target' }), 'p-sym:target');
    assert.equal(key({ property_id: 'p-sym', value_type: 'link', side: 'source' }), 'p-sym:source');
    assert.equal(key({ property_id: 'p-text', value_type: 'text' }), 'p-text');
  });

  it('элемент набора порядка: у связи сторона строки, у скаляра — без side', async () => {
    const { propertiesInternals } = await import('../src/renderer/editor/properties.js');
    const toOrderItem = propertiesInternals.toOrderItem as unknown as (
      v: unknown,
      position: number,
    ) => Record<string, unknown>;
    assert.deepEqual(
      toOrderItem(
        { property_id: 'p-sym', value_type: 'link', side: 'target', direction: 'in', count: 1, values: [] },
        2,
      ),
      { property_id: 'p-sym', side: 'target', position: 2 },
    );
    assert.deepEqual(
      toOrderItem({ property_id: 'p-text', value_type: 'text', value: 'x' }, 0),
      { property_id: 'p-text', position: 0 },
    );
  });

  it('черновик и легаси-ребро не входят в набор порядка и не сдвигают слоты', async () => {
    const { propertiesInternals } = await import('../src/renderer/editor/properties.js');
    const slots = propertiesInternals.reorderableOutsideSlots as unknown as (
      rows: readonly { pending: unknown; value: Record<string, unknown> | null }[],
    ) => number[];
    // Серверная A, черновик, легаси-ребро без реестрового id, серверная B.
    const rows = [
      { pending: null, value: { property_id: 'p-a', value_type: 'text', value: '1' } },
      { pending: { property_id: 'p-draft', property_name: 'Черновик' }, value: null },
      { pending: null, value: { property_id: '', value_type: 'link', values: [] } },
      { pending: null, value: { property_id: 'p-b', value_type: 'text', value: '2' } },
    ];
    assert.deepEqual(
      slots(rows),
      [0, 3],
      'в набор порядка входят только серверные строки с реестровым свойством',
    );
  });
});

describe('порядок и клавиатурная навигация таблицы свойств (2e87285b)', () => {
  function outsideValue(
    propertyId: string,
    name: string,
    value: string,
  ): Record<string, unknown> {
    return {
      id: `v-${propertyId}`,
      owner_type: 'thought',
      owner_id: 't1',
      property_id: propertyId,
      outside_type: true,
      property_name: name,
      value_type: 'text',
      value,
      updated_at: '2026',
    };
  }

  /** Шимы + `window.etn`; `reorderCalls` собирает аргументы операции порядка. */
  function setUpEtn(
    values: unknown[],
    reorderCalls: unknown[][],
    definitions: unknown[] = [],
  ): { getCount: () => number } {
    shimDocument();
    sharedWindow = (globalThis as any).window ?? {};
    (globalThis as any).window = sharedWindow;
    ensureWindowShims(sharedWindow);
    if (sharedWindow['etn'] === undefined) sharedWindow['etn'] = {};
    const etnApi = sharedWindow['etn'] as Record<string, unknown>;
    let reads = 0;
    etnApi['types'] = { listTypeProperties: async () => definitions };
    etnApi['properties'] = {
      get: async () => {
        reads += 1;
        return values;
      },
      set: async () => undefined,
      remove: async () => undefined,
      reorder: async (...args: unknown[]) => {
        reorderCalls.push(args);
        return [];
      },
    };
    etnApi['propertyRegistry'] = { list: async () => [] };
    etnApi['thoughts'] = {
      findDuplicates: async () => [],
      resolve: async (_n: string, ids: string[]) =>
        ids.map((id) => ({
          id,
          title: id,
          type_id: null,
          icon: null,
          icon_kind: 'emoji',
          icon_attachment_id: null,
          active: true,
          marked_for_deletion: false,
          fg_color: null,
          bg_color: null,
          font_bold: null,
          font_italic: null,
          font_underline: null,
          font_strike: null,
        })),
    };
    etnApi['system'] = { openExternal: async () => ({ status: 'ok' }) };
    return { getCount: () => reads };
  }

  async function buildOutside(
    values: unknown[],
    calls: unknown[][],
    registryRows: unknown[] = [],
  ): Promise<{ box: ShimElement; getCount: () => number }> {
    const counter = setUpEtn(values, calls);
    (globalThis as any).window.etn.propertyRegistry.list = async () => registryRows;
    const { propertiesInternals } = await import('../src/renderer/editor/properties.js');
    const { store } = await import('../src/renderer/state.js');
    store.update({ networkId: 'n1' } as any);
    const box = propertiesInternals.buildOutsidePropertiesBody({
      ownerType: 'thought',
      ownerId: 't1',
      typeId: 'ty1',
      hasOwnType: true,
    }) as unknown as ShimElement;
    await new Promise((resolve) => setTimeout(resolve, 50));
    return { box, getCount: counter.getCount };
  }

  function outsideTbody(box: ShimElement): ShimElement {
    return box.children[0]!.children[0]!.children[0]!;
  }

  function rowNames(tbody: ShimElement): string[] {
    return tbody.children.map(
      (row) => row.querySelector('.prop-name-cell')?.flatText() ?? '',
    );
  }

  function menuItem(text: string): ShimElement | undefined {
    const body = (globalThis as any).document.body as ShimElement;
    return body
      .findAll((e) => e.className.includes('menu-item'))
      .find((row) =>
        row
          .findAll((e) => e.className.includes('menu-item-label'))
          .some((label) => label.textContent === text),
      );
  }

  function reorderedCause(
    thoughtId: string,
    items: Array<{ property_id: string; side: null; position: number }>,
  ): unknown {
    return {
      type: 'thought.properties.reordered',
      network_id: 'n1',
      seq: 1,
      data: { thought_id: thoughtId, items },
    };
  }

  it('меню: «Переместить ниже» сразу меняет порядок и шлёт полный набор', async () => {
    keymap.keymapInternals.reset();
    const calls: unknown[][] = [];
    const { box } = await buildOutside(
      [
        outsideValue('p-a', 'Альфа', '1'),
        outsideValue('p-b', 'Бета', '2'),
        outsideValue('p-c', 'Гамма', '3'),
      ],
      calls,
    );
    const tbody = outsideTbody(box);
    assert.deepEqual(rowNames(tbody), [
      'Альфа',
      'Бета',
      'Гамма',
    ]);

    const nameCell = tbody.children[0]!.querySelector('.prop-name-cell')!;
    nameCell.fire('contextmenu', {
      preventDefault: () => undefined,
      stopPropagation: () => undefined,
      clientX: 10,
      clientY: 10,
    });
    const up = menuItem('Переместить выше');
    const down = menuItem('Переместить ниже');
    assert.ok(up !== undefined && down !== undefined, 'пункты порядка в меню строки');
    assert.equal(up!.className.includes('menu-item-disabled'), true, 'первая — выше disabled');

    down!.fire('click', { stopPropagation: () => undefined });
    assert.deepEqual(rowNames(tbody), ['Бета', 'Альфа', 'Гамма']);

    // Позиция в меню вычисляется при ОТКРЫТИИ: после перестановки та же
    // строка стала второй, и «ниже» обязано двигать её дальше, а не молчать
    // из-за устаревшего индекса (задача 2e87285b).
    const movedCell = tbody.children[1]!.querySelector('.prop-name-cell')!;
    movedCell.fire('contextmenu', {
      preventDefault: () => undefined,
      stopPropagation: () => undefined,
      clientX: 10,
      clientY: 10,
    });
    menuItem('Переместить ниже')!.fire('click', { stopPropagation: () => undefined });
    assert.deepEqual(rowNames(tbody), ['Бета', 'Гамма', 'Альфа']);

    assert.deepEqual(calls, [
      [
        'n1',
        't1',
        [
          { property_id: 'p-b', position: 0 },
          { property_id: 'p-a', position: 1 },
          { property_id: 'p-c', position: 2 },
        ],
      ],
      [
        'n1',
        't1',
        [
          { property_id: 'p-b', position: 0 },
          { property_id: 'p-c', position: 1 },
          { property_id: 'p-a', position: 2 },
        ],
      ],
    ], 'полный набор позиций, сторона у скаляра не передаётся');
  });

  it('Alt+↓ двигает текущую строку через общий drag-фасад', async () => {
    keymap.keymapInternals.reset();
    const calls: unknown[][] = [];
    const { box } = await buildOutside(
      [outsideValue('p-a', 'Альфа', '1'), outsideValue('p-b', 'Бета', '2')],
      calls,
    );
    const tbody = outsideTbody(box);
    const nameCell = tbody.children[0]!.querySelector('.prop-name-cell')!;
    // Текущая строка — клик; затем фокус внутри списка взводит контексты
    // навигации и drag-фасада (в реальном DOM focusin всплывает).
    box.emit('click', { target: nameCell });
    // 21f4465f: мышиное выделение обязано ставить фокус в ячейку имени —
    // только тогда `focusin` поднимает контексты навигации и drag-фасада,
    // без которых Alt+↑/↓ молчит в живом клиенте.
    assert.equal(nameCell.focused, true, 'клик по имени взводит фокус списка');
    tbody.emit('focusin', {});
    box.emit('focusin', {});
    keymap.dispatchKeyEvent({
      key: 'ArrowDown',
      altKey: true,
      target: tbody,
      preventDefault: () => undefined,
    } as unknown as KeyboardEvent);

    assert.equal(calls.length, 1, 'та же операция порядка, что DnD и меню');
    assert.deepEqual(rowNames(tbody), ['Бета', 'Альфа']);
    // Граница: последняя строка дальше вниз не двигается.
    keymap.dispatchKeyEvent({
      key: 'ArrowDown',
      altKey: true,
      target: tbody,
      preventDefault: () => undefined,
    } as unknown as KeyboardEvent);
    assert.equal(calls.length, 1, 'у нижнего края операции нет');
  });

  it('тело таблицы свойств — одна остановка Tab: каретка и DOM-фокус согласованы (6136196f)', async () => {
    keymap.keymapInternals.reset();
    const calls: unknown[][] = [];
    const { box } = await buildOutside(
      [outsideValue('p-a', 'Альфа', '1'), outsideValue('p-b', 'Бета', '2')],
      calls,
    );
    const tbody = outsideTbody(box);
    const nameCells = tbody.children.map(
      (row) => row.querySelector('.prop-name-cell') as ShimElement,
    );
    assert.equal(nameCells.length, 2, 'обе строки построены');
    // Без каретки единственная остановка — Tab-стоп ПЕРВОЙ строки (работа
    // 0d842b67): Tab входит в тело на строку, а не на корень; корень вне
    // Tab-обхода, остальные ячейки имени тоже.
    assert.equal(box.tabIndex, -1, 'корень тела вне Tab-обхода');
    assert.deepEqual(
      nameCells.map((cell) => cell.tabIndex),
      [0, -1],
      'без каретки Tab-стоп — первая строка',
    );

    // Клик по имени первой строки ставит каретку: её ячейка становится
    // остановкой, корень уступает, DOM-фокус уходит туда же.
    box.emit('click', { target: nameCells[0] });
    assert.deepEqual(
      nameCells.map((cell) => cell.tabIndex),
      [0, -1],
      'Tab-стоп — только у текущей строки',
    );
    assert.equal(box.tabIndex, -1, 'корень уступает стоп каретке');
    assert.equal(nameCells[0]!.focused, true, 'DOM-фокус согласован с кареткой');
    // Вложенные фокусируемые узлы строки (меню значения) из Tab выведены:
    // строка — одна остановка, значения достижимы Enter/F2.
    assert.equal(
      tbody.children[0]!.findAll((node) => node.hasAttribute('tabindex'))
        .filter((node) => !node.classList.contains('prop-name-cell'))
        .every((node) => node.tabIndex === -1),
      true,
      'прочие tabindex-узлы строки — вне Tab',
    );

    // Каретка перешла на вторую строку — стоп переехал, первый узел вышел.
    box.emit('click', { target: nameCells[1] });
    assert.deepEqual(
      nameCells.map((cell) => cell.tabIndex),
      [-1, 0],
      'стоп переехал вместе с кареткой',
    );
    assert.equal(nameCells[1]!.focused, true, 'фокус за кареткой');
  });

  it('внетиповая строка с описанием свойства несёт ⓘ (9717157f)', async () => {
    keymap.keymapInternals.reset();
    const calls: unknown[][] = [];
    const { box } = await buildOutside(
      [outsideValue('p-a', 'Альфа', '1'), outsideValue('p-b', 'Бета', '2')],
      calls,
      [
        {
          id: 'p-a',
          name: 'Альфа',
          value_type: 'text',
          description: 'Что означает Альфа',
        },
        {
          id: 'p-b',
          name: 'Бета',
          value_type: 'text',
          description: '  ',
        },
      ],
    );
    const tbody = outsideTbody(box);
    const first = tbody.children[0]!.querySelector('.prop-name-cell')!;
    const second = tbody.children[1]!.querySelector('.prop-name-cell')!;
    const hint = first.findAll((node) => node.className.includes('prop-hint'))[0];
    assert.ok(hint !== undefined, 'у строки с описанием есть ⓘ');
    assert.equal(hint!.title, 'Что означает Альфа', 'ⓘ несёт описание из справочника');
    assert.equal(
      second.findAll((node) => node.className.includes('prop-hint')).length,
      0,
      'пустое/пробельное описание ⓘ не создаёт',
    );
  });

  it('событие reordered применяет порядок без перечитывания и не трогает ввод', async () => {
    keymap.keymapInternals.reset();
    const calls: unknown[][] = [];
    const { box, getCount } = await buildOutside(
      [outsideValue('p-a', 'Альфа', '1'), outsideValue('p-b', 'Бета', '2')],
      calls,
    );
    const tbody = outsideTbody(box);
    const readsBefore = getCount();

    invalidateQueries(
      'focus:@t1',
      reorderedCause('t1', [
        { property_id: 'p-b', side: null, position: 0 },
        { property_id: 'p-a', side: null, position: 1 },
      ]) as never,
    );
    assert.deepEqual(rowNames(tbody), ['Бета', 'Альфа']);
    assert.equal(getCount(), readsBefore, 'вкладка не перечитывается — порядок применён к строкам');

    // Строка, в которой идёт ввод пользователя, не двигается.
    const input = tbody.children[0]!.querySelector('input')!;
    (globalThis as any).document.activeElement = input;
    invalidateQueries(
      'focus:@t1',
      reorderedCause('t1', [
        { property_id: 'p-a', side: null, position: 0 },
        { property_id: 'p-b', side: null, position: 1 },
      ]) as never,
    );
    assert.deepEqual(rowNames(tbody), ['Бета', 'Альфа'], 'ввод не потревожен');
    (globalThis as any).document.activeElement = null;
  });

  it('↑/↓ выделяют строку типовой таблицы, Enter ставит курсор в редактор', async () => {
    keymap.keymapInternals.reset();
    setUpEtn(
      [
        {
          id: 'v1',
          owner_type: 'thought',
          owner_id: 't1',
          property_id: 'p1',
          outside_type: false,
          property_name: 'Первый',
          value_type: 'text',
          value: 'один',
          updated_at: '2026',
        },
        {
          id: 'v2',
          owner_type: 'thought',
          owner_id: 't1',
          property_id: 'p2',
          outside_type: false,
          property_name: 'Второй',
          value_type: 'text',
          value: 'два',
          updated_at: '2026',
        },
      ],
      [],
      [
        {
          id: 'b1',
          property_id: 'p1',
          owner_type: 'thought_type',
          owner_id: 'ty1',
          key: 'Первый',
          value_type: 'text',
          config: null,
          required: false,
          position: 0,
        },
        {
          id: 'b2',
          property_id: 'p2',
          owner_type: 'thought_type',
          owner_id: 'ty1',
          key: 'Второй',
          value_type: 'text',
          config: null,
          required: false,
          position: 1,
        },
      ],
    );
    const { propertiesInternals } = await import('../src/renderer/editor/properties.js');
    const { store } = await import('../src/renderer/state.js');
    store.update({ networkId: 'n1' } as any);
    const box = propertiesInternals.buildPropertiesBody({
      ownerType: 'thought',
      ownerId: 't1',
      thought: { id: 't1', type_id: 'ty1' },
    } as never) as unknown as ShimElement;
    await new Promise((resolve) => setTimeout(resolve, 50));
    const tbody = box.children[0]!.children[0]!.children[0]!.children[0]!;
    assert.equal(tbody.children.length, 2);
    const typeBody = box.children[0]!;

    typeBody.emit('focusin', {});
    keymap.dispatchKeyEvent({
      key: 'ArrowDown',
      target: typeBody,
      preventDefault: () => undefined,
    } as unknown as KeyboardEvent);
    assert.equal(
      tbody.children[0]!.className.includes('prop-row-current'),
      true,
      'первая строка выделена',
    );
    keymap.dispatchKeyEvent({
      key: 'ArrowDown',
      target: typeBody,
      preventDefault: () => undefined,
    } as unknown as KeyboardEvent);
    assert.equal(tbody.children[1]!.className.includes('prop-row-current'), true);
    assert.equal(tbody.children[0]!.className.includes('prop-row-current'), false);

    keymap.dispatchKeyEvent({
      key: 'Enter',
      target: typeBody,
      preventDefault: () => undefined,
    } as unknown as KeyboardEvent);
    const field = tbody.children[1]!.querySelector('input') as ShimElement | null;
    assert.equal(field?.focused, true, 'Enter активирует строку — курсор в редакторе значения');
  });
});

describe('property value helpers (pure)', () => {
  /** Imports the modules (once) with the DOM shims installed. */
  async function loadPropsModule(): Promise<any> {
    if (loadedModule === null) {
      shimDocument();
      (globalThis as any).window = {
        etn: {},
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      };
      loadedModule = await import('../src/renderer/editor/properties.js');
    }
    return loadedModule;
  }
  /** Хелперы ввода значений переехали в общий редактор (веха 4, 77e7cafd). */
  async function loadValueEditorModule(): Promise<any> {
    if (loadedValueEditor === null) {
      shimDocument();
      (globalThis as any).window = {
        etn: {},
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      };
      loadedValueEditor = await import('../src/renderer/editor/value-editor.js');
    }
    return loadedValueEditor;
  }

  it('множественный text: легаси-скаляр — один чип, save получает массив (328189e2)', async () => {
    const { buildValueEditor } = await loadValueEditorModule();
    const saved: unknown[] = [];
    const root = buildValueEditor({
      networkId: 'n1',
      definition: {
        value_type: 'text',
        config: { multiple: true },
        required: false,
        default_value: null,
      },
      value: 'a, b',
      save: (next: unknown) => {
        saved.push(next);
        return true;
      },
    }) as unknown as ShimElement;
    const chipClass = (e: ShimElement): boolean => e.className.split(' ').includes('prop-ref-cloud');
    const chips = root.findAll(chipClass);
    assert.equal(chips.length, 1, 'легаси-скаляр — одно значение, по запятой не делится');
    assert.ok((chips[0]!.textContent ?? '').includes('a, b'));
    const input = root.findAll((e) => e.className.split(' ').includes('value-chips-input'))[0];
    assert.ok(input !== undefined, 'поле добавления построено');
    input!.value = 'c';
    input!.emit('keydown', {
      key: 'Enter',
      defaultPrevented: false,
      preventDefault: () => undefined,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(saved, [['a, b', 'c']], 'save получает массив значений');
  });

  it('propertyHint: the trimmed description or null (no hint rendered without one)', async () => {
    const { propertyHint } = await loadPropsModule();
    assert.equal(propertyHint({ description: '  город записи  ' }), 'город записи');
    assert.equal(propertyHint({ description: 'город записи' }), 'город записи');
    assert.equal(propertyHint({ description: null }), null);
    assert.equal(propertyHint({ description: undefined }), null);
    assert.equal(propertyHint({ description: '   ' }), null);
    assert.equal(propertyHint({}), null);
  });
});

describe('value-editor: кнопка «✕» очистки значения (ошибка a8e9eef1)', () => {
  /** Загружает общий редактор с DOM-шимами (модуль кешируется на файл). */
  async function loadValueEditor(): Promise<any> {
    if (loadedValueEditor === null) {
      shimDocument();
      (globalThis as any).window = {
        etn: {},
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      };
      loadedValueEditor = await import('../src/renderer/editor/value-editor.js');
    }
    return loadedValueEditor;
  }

  interface FieldFixture {
    root: ShimElement;
    input: ShimElement;
    btn: ShimElement;
    saved: unknown[];
  }

  /** Собирает скалярное поле общего редактора и отдаёт корень/инпут/кнопку. */
  async function buildField(valueType: string, value: unknown): Promise<FieldFixture> {
    const { buildValueEditor } = await loadValueEditor();
    const saved: unknown[] = [];
    const root = buildValueEditor({
      networkId: 'n',
      definition: { value_type: valueType, config: null, required: false, default_value: null },
      value,
      commitOn: 'change',
      save: (next: unknown) => {
        saved.push(next);
        return true;
      },
    }) as ShimElement;
    return {
      root,
      input: root.children[0] as ShimElement,
      btn: root.children[root.children.length - 1] as ShimElement,
      saved,
    };
  }

  it('дата очищается одним кликом крестика; после очистки крестик скрыт', async () => {
    const { input, btn, saved } = await buildField('date', '2026-09-18');
    assert.equal(btn.textContent, '✕');
    assert.equal(btn.hidden, false, 'крестик виден у заполненного поля');
    btn.dispatch('click', { stopPropagation: () => undefined });
    assert.equal(input.value, '');
    assert.deepEqual(saved, [null]);
    assert.equal(btn.hidden, true, 'после очистки крестик скрыт');
  });

  it('у пустого поля крестик скрыт (date/number/text)', async () => {
    for (const valueType of ['date', 'number', 'text']) {
      const { btn } = await buildField(valueType, '');
      assert.equal(btn.hidden, true, `${valueType}: крестик скрыт у пустого поля`);
    }
  });

  it('число и строка очищаются одним кликом', async () => {
    const num = await buildField('number', 42);
    num.btn.dispatch('click', { stopPropagation: () => undefined });
    assert.equal(num.input.value, '');
    assert.deepEqual(num.saved, [null]);

    const text = await buildField('text', 'привет');
    text.btn.dispatch('click', { stopPropagation: () => undefined });
    assert.equal(text.input.value, '');
    assert.deepEqual(text.saved, [null]);
  });

  it('сохранение значения свойства-связи шлёт канал перечитывания значений (ошибка da032ee3)', async () => {
    // Остаточная дыра ec5ba58c: сверка окрестности на карте уведомляет таблицу
    // свойств только когда меняется подпись окрестности. Второе ребро ДРУГОГО
    // типа к уже видимому соседу за границей первой порции сектора её не меняет
    // — производитель у самой записи значения-связи обязан уведомить таблицу
    // независимо от карты.
    const { buildLinkValueEditor } = await loadValueEditor();
    dispatchedEvents.length = 0;
    const saved: unknown[] = [];
    const root = buildLinkValueEditor({
      networkId: 'n',
      definition: { value_type: 'link', key: 'Связь', config: null, required: false },
      values: [
        {
          link_id: 'l1',
          target_id: 't2',
          target_title: 'Цель',
          target_type_id: null,
          comment: null,
        },
      ],
      save: (next: unknown) => {
        saved.push(next);
        return Promise.resolve(true);
      },
    }) as ShimElement;

    // Без владельца (дефолт свойства) очистка набора идёт тем же `persist`,
    // что и обычная запись: клик по угловому «✕» пишет `null` и должен
    // уведомить таблицу значений свойств ключом этого свойства.
    const clear = root.findAll(
      (e) => e.className.includes('link-value-corner-btn') && e.textContent === '✕',
    )[0];
    assert.ok(clear !== undefined, 'у чип-редактора связи есть угловой «✕»');
    clear!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.deepEqual(saved, [null], 'очистка записана');
    const refreshed = dispatchedEvents.filter((e) => e.type === 'etn:property-values-refreshed');
    assert.equal(refreshed.length, 1, 'уведомление ушло ровно один раз');
    assert.deepEqual(
      refreshed[0]?.detail,
      { key: 'Связь' },
      'уведомление несёт ключ записанного свойства',
    );
  });

  it('неудачная запись значения связи таблицу не уведомляет', async () => {
    const { buildLinkValueEditor } = await loadValueEditor();
    dispatchedEvents.length = 0;
    const root = buildLinkValueEditor({
      networkId: 'n',
      definition: { value_type: 'link', key: 'Связь', config: null, required: false },
      values: [
        {
          link_id: 'l1',
          target_id: 't2',
          target_title: 'Цель',
          target_type_id: null,
          comment: null,
        },
      ],
      save: () => Promise.resolve(false),
    }) as ShimElement;
    const clear = root.findAll(
      (e) => e.className.includes('link-value-corner-btn') && e.textContent === '✕',
    )[0];
    clear!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(
      dispatchedEvents.filter((e) => e.type === 'etn:property-values-refreshed').length,
      0,
      'на неудаче перечитывать нечего',
    );
  });
});

/**
 * Regression test for the date/number editor cells (error cefb4db0): focusing
 * a property field and leaving it (Tab / click away) WITHOUT entering a value
 * must not fire `properties.remove` when nothing was stored — an empty value
 * is a legitimate state, and the server's former 404 flashed as
 * «Ошибка: no value stored…» in the cell. Mirrors the text field's baseline
 * approach: blur commits the value only when it actually changed.
 */
// Skipped: задача 8ab775d9 — структура свойств переехала в отдельную
// Тесты date/number (задача 8ab775d9, 0.8.1): buildPropertiesBody теперь
// обёртка над buildTypePropertiesBody (новый уровень `properties-type-body`).
// Всё остальное — те же blur-коммиты на инпуты даты/числа, что и раньше.
describe('editor properties — date/number blur commits (error cefb4db0)', () => {
  /** What the etn.properties stub recorded: remove/set calls with keys. */
  interface PropertyCalls {
    removed: string[];
    set: Array<{ key: string; value: unknown }>;
  }

  /**
   * Renders buildPropertiesBody against one date and one number definition
   * (`withValues` toggles whether each has a stored value) and returns the
   * body plus the recorded etn.properties write calls.
   */
  async function renderDateNumber(withValues: boolean): Promise<{
    box: ShimElement;
    calls: PropertyCalls;
  }> {
    shimDocument();
    // The autocomplete describe block above REPLACES globalThis.window with a
    // bare object, but the etn Proxy in lib/etn.ts captured the ORIGINAL
    // window (first import) and still reads it. The module-level sharedWindow
    // variable keeps that original object — realign the global and install
    // the mocks on the object the Proxy actually sees. If `sharedWindow.etn`
    // somehow got lost (e.g. a later helper reassigned it to a fresh `{}`),
    // recreate the minimal `etn` stub here — the test only cares about
    // `types` / `properties` / `thoughts` calls in this describe.
    if (sharedWindow['etn'] === undefined) sharedWindow['etn'] = {};
    ensureWindowShims(sharedWindow);
    (globalThis as any).window = sharedWindow;
    const etnApi = sharedWindow['etn'] as Record<string, unknown>;
    const calls: PropertyCalls = { removed: [], set: [] };
    etnApi['types'] = {
      listTypeProperties: async () => [
        {
          id: 'pDate',
          property_id: 'pDate',
          owner_type: 'thought_type',
          owner_id: 'ty1',
          key: 'Плановый срок',
          value_type: 'date',
          config: null,
          required: false,
          position: 0,
        },
        {
          id: 'pNumber',
          property_id: 'pNumber',
          owner_type: 'thought_type',
          owner_id: 'ty1',
          key: 'Оценка',
          value_type: 'number',
          config: null,
          required: false,
          position: 1,
        },
      ],
    };
    etnApi['properties'] = {
      get: async () =>
        withValues
          ? [
              {
                id: 'vDate',
                owner_type: 'thought',
                owner_id: 't1',
                property_id: 'pDate',
                value: '2026-09-01',
                updated_at: '2026',
              },
              {
                id: 'vNumber',
                owner_type: 'thought',
                owner_id: 't1',
                property_id: 'pNumber',
                value: 5,
                updated_at: '2026',
              },
            ]
          : [],
      remove: async (_networkId: string, _ownerType: string, _ownerId: string, key: string) => {
        calls.removed.push(key);
      },
      set: async (
        _networkId: string,
        _ownerType: string,
        _ownerId: string,
        key: string,
        value: unknown,
      ) => {
        calls.set.push({ key, value });
      },
    };
    etnApi['thoughts'] = { resolve: async () => [] };

    const { propertiesInternals } = await import('../src/renderer/editor/properties.js');
    const { store } = await import('../src/renderer/state.js');
    store.update({ networkId: 'n1' } as any);

    const ctx = {
      ownerType: 'thought' as const,
      ownerId: 't1',
      thought: {
        id: 't1',
        title: 'T',
        type_id: 'ty1',
        icon: null,
        icon_kind: 'emoji',
        active: true,
        is_protected: false,
        is_root: false,
        fg_color: null,
        bg_color: null,
        font_bold: null,
        font_italic: null,
        font_underline: null,
        font_strike: null,
        synonyms: [],
        version: 1,
        created_at: '2026',
        updated_at: '2026',
      },
      link: null,
    };
    const box = propertiesInternals.buildPropertiesBody(ctx as any) as unknown as ShimElement;
    await new Promise((resolve) => setTimeout(resolve, 50));
    return { box, calls };
  }

  /** Returns the value CELL of row `index` (0 = date, 1 = number). */
  function rowCell(box: ShimElement, index: number): ShimElement | undefined {
    // Новая вложенность (8ab775d9): box → properties-type-body →
    // admin-table-wrap.prop-wrap → table → tbody → tr.
    const typeBody = box.children[0];
    const tableWrap = typeBody?.children[0];
    const table = tableWrap?.children[0];
    const tbody = table?.children[0];
    return tbody?.children[index]?.children[1];
  }

  /** Returns the input element of row `index` (0 = date, 1 = number). */
  function rowInput(box: ShimElement, index: number): ShimElement | undefined {
    // Приёмка 0.8.1: одиночные поля обёрнуты в .clearable-field с угловым
    // «✕» — input лежит внутри обёртки.
    return rowCell(box, index)?.children[0]?.children[0];
  }

  it('blur on an already-empty date/number field fires no remove and shows no error', async () => {
    const { box, calls } = await renderDateNumber(false);
    const dateInput = rowInput(box, 0);
    const numberInput = rowInput(box, 1);
    assert.ok(dateInput !== undefined, 'date input rendered');
    assert.ok(numberInput !== undefined, 'number input rendered');

    dateInput!.dispatch('blur');
    numberInput!.dispatch('blur');
    await new Promise((resolve) => setTimeout(resolve, 10));

    assert.deepEqual(calls.removed, [], 'no remove for a never-stored value');
    assert.deepEqual(calls.set, [], 'no set either');
    // No error text appeared next to the fields (the former 404 flash).
    assert.equal(
      rowCell(box, 0)?.children.length,
      1,
      'date cell still holds only the input',
    );
    assert.equal(
      rowCell(box, 1)?.children.length,
      1,
      'number cell still holds only the input',
    );
  });

  it('blur on an unchanged stored date/number value writes nothing', async () => {
    const { box, calls } = await renderDateNumber(true);
    const dateInput = rowInput(box, 0);
    const numberInput = rowInput(box, 1);
    assert.equal(dateInput?.value, '2026-09-01', 'date input pre-filled');
    assert.equal(numberInput?.value, '5', 'number input pre-filled');

    dateInput!.dispatch('blur');
    numberInput!.dispatch('blur');
    await new Promise((resolve) => setTimeout(resolve, 10));

    assert.deepEqual(calls.removed, [], 'unchanged value — no remove');
    assert.deepEqual(calls.set, [], 'unchanged value — no set');
  });

  it('clearing a stored value blurs into remove; entering a new one blurs into set', async () => {
    const { box, calls } = await renderDateNumber(true);
    const dateInput = rowInput(box, 0);
    const numberInput = rowInput(box, 1);

    // Clear the date → blur commits remove once; a SECOND blur of the now
    // empty field must not repeat the remove.
    dateInput!.value = '';
    dateInput!.dispatch('blur');
    dateInput!.dispatch('blur');
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(calls.removed, ['Плановый срок'], 'remove fired exactly once');

    // Change the number → blur commits the new value.
    numberInput!.value = '7';
    numberInput!.dispatch('blur');
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(calls.set, [{ key: 'Оценка', value: 7 }], 'set fired with the new number');

    // Clearing the number now also removes it.
    numberInput!.value = '';
    numberInput!.dispatch('blur');
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(
      calls.removed,
      ['Плановый срок', 'Оценка'],
      'clearing a stored number removes the value',
    );
  });
});

/**
 * Tests for the multi-value `url` editor (task 0.6.2). В вехе 4 (77e7cafd)
 * множественные значения вводятся ЧИПАМИ общего редактора значения
 * (`buildValueEditor` с `config.multiple`): прежний список строк
 * `buildMultiUrlEditor` упразднён — вместо него чипы-облачка фабрики
 * (профиль `chip`) с кнопкой «✕», клик по чипу открывает URL, Enter в поле
 * добавления создаёт чип. `etn.system.openExternal` застаблен, чтобы
 * «Открыть» не попадал в реальный системный обработчик.
 */
describe('buildValueEditor — множественный url чипами (веха 4, 77e7cafd)', () => {
  /** Loads the module under test with a stubbed `etn.system.openExternal`. */
  async function loadModule(): Promise<any> {
    shimDocument();
    // Mutate (not replace) `window`/`etn`/`etn.system` so the etn Proxy
    // (which caches `window` on first import via `lib/etn.ts`) keeps reading
    // the SAME object across tests — otherwise a later `loadModule()` would
    // install a fresh object the cached Proxy never sees.
    if ((globalThis as any).window === undefined) {
      (globalThis as any).window = {};
    }
    const win = (globalThis as any).window as Record<string, unknown>;
    ensureWindowShims(win);
    if (win['etn'] === undefined) win['etn'] = {};
    const etnApi = win['etn'] as Record<string, unknown>;
    if (etnApi['system'] === undefined) etnApi['system'] = {};
    const system = etnApi['system'] as Record<string, unknown>;
    system['openExternal'] = async () => ({ status: 'ok' });
    return import('../src/renderer/editor/value-editor.js');
  }

  /** Определение множественного url-свойства для общего редактора. */
  function urlDefinition(): any {
    return {
      id: '',
      property_id: 'rp-u',
      owner_type: 'thought_type',
      owner_id: '',
      key: 'Сайты',
      value_type: 'url',
      config: { multiple: true },
      required: false,
      position: 0,
      description: null,
      inherited: false,
      defined_on: '',
      defined_on_name: '',
      default_value: null,
      overridden_here: false,
      description_overridden: false,
    };
  }

  /** Returns true if `node` carries the given CSS class. */
  function hasClass(node: ShimElement, cls: string): boolean {
    return node.className.split(' ').includes(cls);
  }

  /** Собирает чипы (профиль `chip` фабрики облачка) из корня редактора. */
  function findChips(editor: ShimElement): ShimElement[] {
    return editor.children.filter((c) => hasClass(c, 'prop-ref-cloud'));
  }

  it('renders one chip per stored URL and an add input', async () => {
    const { buildValueEditor } = await loadModule();
    const editor = buildValueEditor({
      networkId: 'n1',
      definition: urlDefinition(),
      value: ['https://a.test', 'https://b.test'],
      save: async () => true,
    }) as unknown as ShimElement;

    const chips = findChips(editor);
    assert.equal(chips.length, 2, 'one chip per stored URL');
    const titles = chips.map((c) => c.children.find((x) => hasClass(x, 'prc-title'))?.textContent);
    assert.deepEqual(titles, ['https://a.test', 'https://b.test'], 'chip carries the full URL');
    const addInput = editor.children.find((c) => hasClass(c, 'value-chips-input'));
    assert.ok(addInput !== undefined, 'add input is present');
    assert.equal(addInput?.placeholder, 'https://… или путь к файлу');
  });

  it('Enter on free text adds a chip and saves the array', async () => {
    const { buildValueEditor } = await loadModule();
    const saved: unknown[] = [];
    const editor = buildValueEditor({
      networkId: 'n1',
      definition: urlDefinition(),
      value: ['https://a.test'],
      save: async (next: unknown) => {
        saved.push(next);
        return true;
      },
    }) as unknown as ShimElement;

    const addInput = editor.children.find((c) => hasClass(c, 'value-chips-input'))!;
    (addInput as unknown as ShimElement).value = 'https://b.test';
    addInput.dispatch('keydown', { key: 'Enter', defaultPrevented: false, preventDefault: () => undefined });
    await new Promise((resolve) => setTimeout(resolve, 10));

    assert.deepEqual(saved, [['https://a.test', 'https://b.test']], 'save called with the extended array');
    const chips = findChips(editor);
    assert.equal(chips.length, 2, 'a chip was added');
  });

  it('chip click opens the URL via `etn.system.openExternal`', async () => {
    const { buildValueEditor } = await loadModule();
    const seen: string[] = [];
    const win = (globalThis as any).window as Record<string, unknown>;
    const etnApi = win['etn'] as Record<string, unknown>;
    const system = (etnApi['system'] ?? {}) as Record<string, unknown>;
    system['openExternal'] = async (url: string) => {
      seen.push(url);
      return { status: 'ok' };
    };
    etnApi['system'] = system;

    const editor = buildValueEditor({
      networkId: 'n1',
      definition: urlDefinition(),
      value: ['  https://trim.test  '],
      save: async () => true,
    }) as unknown as ShimElement;

    const chip = findChips(editor)[0]!;
    chip.dispatch('click', { ctrlKey: false, metaKey: false });
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.deepEqual(seen, ['https://trim.test'], 'openExternal called with the trimmed URL');
  });

  it('chip «✕» removes the URL and saves the remainder', async () => {
    const { buildValueEditor } = await loadModule();
    const saved: unknown[] = [];
    const editor = buildValueEditor({
      networkId: 'n1',
      definition: urlDefinition(),
      value: ['https://a.test', 'https://b.test'],
      save: async (next: unknown) => {
        saved.push(next);
        return true;
      },
    }) as unknown as ShimElement;

    const chips = findChips(editor);
    const removeBtn = chips[0]!.children.find((c) => hasClass(c, 'st-f-clear-inline'))!;
    removeBtn.dispatch('click', { stopPropagation: () => undefined });
    await new Promise((resolve) => setTimeout(resolve, 10));

    assert.deepEqual(saved, [['https://b.test']], 'save called with the remaining URL');
    assert.equal(findChips(editor).length, 1, 'the chip is gone');
  });

  it('removing the last chip saves null (clears the value)', async () => {
    const { buildValueEditor } = await loadModule();
    const saved: unknown[] = [];
    const editor = buildValueEditor({
      networkId: 'n1',
      definition: urlDefinition(),
      value: ['https://a.test'],
      save: async (next: unknown) => {
        saved.push(next);
        return true;
      },
    }) as unknown as ShimElement;

    const removeBtn = findChips(editor)[0]!.children.find((c) => hasClass(c, 'st-f-clear-inline'))!;
    removeBtn.dispatch('click', { stopPropagation: () => undefined });
    await new Promise((resolve) => setTimeout(resolve, 10));

    assert.deepEqual(saved, [null], 'an empty list clears the property');
  });

  it('registerPendingCommit фиксирует набранный без Enter текст (bba5a7ce)', async () => {
    const { buildValueEditor } = await loadModule();
    const saved: unknown[] = [];
    let pending: (() => Promise<void>) | null = null;
    const editor = buildValueEditor({
      networkId: 'n1',
      definition: urlDefinition(),
      value: ['https://a.test'],
      save: async (next: unknown) => {
        saved.push(next);
        return true;
      },
      registerPendingCommit: (commit: () => Promise<void>) => {
        pending = commit;
      },
    }) as unknown as ShimElement;

    const addInput = editor.children.find((c) => hasClass(c, 'value-chips-input'))!;
    addInput.value = 'https://b.test';
    assert.equal(saved.length, 0, 'набранное без Enter в save не уходит');
    assert.ok(pending !== null, 'хост получил функцию фиксации');
    await (pending as () => Promise<void>)();

    assert.deepEqual(saved, [['https://a.test', 'https://b.test']], 'набранное стало значением');
    assert.equal(findChips(editor).length, 2, 'чип появился');
    assert.equal(
      editor.children.find((c) => hasClass(c, 'value-chips-input'))!.value,
      '',
      'поле ввода очищено после фиксации',
    );
  });

  it('черновик (`change`): уход из поля фиксирует набранное, уход внутрь поля — нет (bba5a7ce)', async () => {
    const { buildValueEditor } = await loadModule();
    const saved: unknown[] = [];
    const editor = buildValueEditor({
      networkId: 'n1',
      definition: urlDefinition(),
      value: ['https://a.test'],
      commitOn: 'change',
      save: async (next: unknown) => {
        saved.push(next);
        return true;
      },
    }) as unknown as ShimElement;

    const inputOf = (): ShimElement =>
      editor.children.find((c) => hasClass(c, 'value-chips-input'))!;

    // Уход ВНУТРЬ поля (каретка ▾ открывает список вариантов) — не значение.
    inputOf().value = 'https://inside.test';
    inputOf().dispatch('blur', { relatedTarget: inputOf() });
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(saved, [], 'уход внутрь поля набранное не фиксирует');

    // Уход ИЗ поля (любая кнопка диалога) — фиксирует.
    inputOf().dispatch('blur', { relatedTarget: null });
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(
      saved,
      [['https://a.test', 'https://inside.test']],
      'уход из поля сохраняет набранное значение',
    );
  });

  it('карточка (`blur`): уход из чип-поля фиксирует набранное без Enter (bfe1bc24)', async () => {
    const { buildValueEditor } = await loadModule();
    const saved: unknown[] = [];
    const editor = buildValueEditor({
      networkId: 'n1',
      definition: urlDefinition(),
      value: ['https://a.test'],
      // `commitOn` НЕ задан — режим карточки мысли `'blur'` (умолчание).
      save: async (next: unknown) => {
        saved.push(next);
        return true;
      },
    }) as unknown as ShimElement;

    const inputOf = (): ShimElement =>
      editor.children.find((c) => hasClass(c, 'value-chips-input'))!;

    // Уход ВНУТРЬ поля (каретка ▾ открывает список вариантов) — не значение.
    inputOf().value = 'https://inside.test';
    inputOf().dispatch('blur', { relatedTarget: inputOf() });
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(saved, [], 'уход внутрь поля набранное не фиксирует');

    // Уход ИЗ поля — набранное становится значением, как у скаляров режима
    // `'blur'`; раньше чип-поле молча теряло текст (ошибка bfe1bc24).
    inputOf().dispatch('blur', { relatedTarget: null });
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(
      saved,
      [['https://a.test', 'https://inside.test']],
      'уход из поля сохраняет набранное значение',
    );
    assert.equal(findChips(editor).length, 2, 'чип появился');
    assert.equal(inputOf().value, '', 'поле ввода очищено');

    // Пустое поле при повторном blur — записи нет (no-op, без шторма).
    inputOf().dispatch('blur', { relatedTarget: null });
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(saved, [['https://a.test', 'https://inside.test']], 'пустой blur не пишет');
  });

  it('карточка (`blur`): «✕» другого чипа фиксирует набранное, а не теряет (bfe1bc24, круг 2)', async () => {
    const { buildValueEditor } = await loadModule();
    const saved: unknown[] = [];
    const editor = buildValueEditor({
      networkId: 'n1',
      definition: urlDefinition(),
      value: ['https://a.test'],
      // `commitOn` НЕ задан — режим карточки мысли `'blur'` (умолчание).
      save: async (next: unknown) => {
        saved.push(next);
        return true;
      },
    }) as unknown as ShimElement;

    const inputOf = (): ShimElement =>
      editor.children.find((c) => hasClass(c, 'value-chips-input'))!;
    const removeBtnOf = (): ShimElement =>
      findChips(editor)[0]!.children.find((c) => hasClass(c, 'st-f-clear-inline'))!;

    // Клик по «✕» — уход ВНУТРЬ корня: blur пропускается, затем onRemove
    // перерисовывает поле. Набранное обязано стать значением до перерисовки.
    inputOf().value = 'https://b.test';
    const removeBtn = removeBtnOf();
    inputOf().dispatch('blur', { relatedTarget: removeBtn });
    removeBtn.dispatch('click', { stopPropagation: () => undefined });
    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.deepEqual(
      saved,
      [['https://b.test']],
      'конечное состояние: удалён выбранный чип, набранное добавлено',
    );
    assert.equal(findChips(editor).length, 1, 'остался один чип');
    assert.equal(inputOf().value, '', 'поле добавления очищено');
  });

  it('карточка (`blur`): «✕» при пустом вводе даёт одну запись удаления (bfe1bc24, круг 2)', async () => {
    const { buildValueEditor } = await loadModule();
    const saved: unknown[] = [];
    const editor = buildValueEditor({
      networkId: 'n1',
      definition: urlDefinition(),
      value: ['https://a.test', 'https://b.test'],
      save: async (next: unknown) => {
        saved.push(next);
        return true;
      },
    }) as unknown as ShimElement;

    const removeBtn = findChips(editor)[0]!.children.find((c) => hasClass(c, 'st-f-clear-inline'))!;
    removeBtn.dispatch('click', { stopPropagation: () => undefined });
    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.deepEqual(saved, [['https://b.test']], 'ровно одна запись — остаток набора');
  });
});

/**
 * Ошибка bfe1bc24: строка карточки пересобирается (`reconcileKeyed` →
 * `fillRow` → `replaceChildren`) без события `blur` у снятого узла. Набранный
 * без Enter текст чип-поля обязан быть зафиксирован ДО перечитывания/сверки —
 * иначе он гибнет при первой же пересборке (смена мысли, realtime-правка,
 * сворачивание группы, закрытие карточки).
 */
describe('editor properties — flush недописанного значения перед пересборкой (bfe1bc24)', () => {
  /**
   * Контекст редактора для владельца `ownerId` (тип один — `ty1`): вкладка
   * «Свойства» перепривязывается к другому владельцу ТОГО ЖЕ типа.
   */
  function ctxOf(ownerId: string): Record<string, unknown> {
    return {
      ownerType: 'thought',
      ownerId,
      thought: {
        id: ownerId,
        title: ownerId,
        type_id: 'ty1',
        icon: null,
        icon_kind: 'emoji',
        active: true,
        is_protected: false,
        is_root: false,
        fg_color: null,
        bg_color: null,
        font_bold: null,
        font_italic: null,
        font_strike: null,
        synonyms: [],
        version: 1,
        created_at: '2026',
        updated_at: '2026',
      },
      link: null,
    };
  }

  /**
   * Таблица «Свойства типа» с одним multiple-text свойством (чип-поле) и
   * записанными вызовами `etn.properties.set`. `asTab` — строить вкладку
   * целиком (две группы; даёт retarget при смене владельца), `getValues` —
   * подменить чтение значений (управляемые/отложенные ответы для окна гонки).
   */
  async function buildMultipleTextBody(
    asTab = false,
    getValues: () => Promise<unknown[]> = async () => [],
  ): Promise<{ box: ShimElement; saves: unknown[][] }> {
    shimDocument();
    sharedWindow = (globalThis as any).window ?? {};
    (globalThis as any).window = sharedWindow;
    ensureWindowShims(sharedWindow);
    if (sharedWindow['etn'] === undefined) sharedWindow['etn'] = {};
    const etnApi = sharedWindow['etn'] as Record<string, unknown>;
    const saves: unknown[][] = [];
    etnApi['types'] = {
      listTypeProperties: async () => [
        {
          id: 'pTags',
          property_id: 'pTags',
          owner_type: 'thought_type',
          owner_id: 'ty1',
          key: 'Теги',
          value_type: 'text',
          config: { multiple: true },
          required: false,
          position: 0,
        },
      ],
    };
    etnApi['properties'] = {
      get: getValues,
      set: async (...args: unknown[]) => {
        saves.push(args);
      },
      remove: async () => undefined,
    };
    etnApi['thoughts'] = { resolve: async () => [] };
    etnApi['propertyRegistry'] = { list: async () => [] };
    if (etnApi['system'] === undefined) etnApi['system'] = {};
    (etnApi['system'] as Record<string, unknown>)['openExternal'] = async () => ({ status: 'ok' });

    const { propertiesInternals } = await import('../src/renderer/editor/properties.js');
    const { store } = await import('../src/renderer/state.js');
    store.update({ networkId: 'n1' } as any);
    const box = (
      asTab
        ? propertiesInternals.buildPropertiesTab(ctxOf('t1') as any, {
            onDispose: () => undefined,
            onShow: () => undefined,
          })
        : propertiesInternals.buildPropertiesBody(ctxOf('t1') as any)
    ) as unknown as ShimElement;
    await new Promise((resolve) => setTimeout(resolve, 50));
    return { box, saves };
  }

  function chipInputOf(box: ShimElement): ShimElement | undefined {
    return box.findAll((e) => e.className.split(' ').includes('value-chips-input'))[0];
  }

  it('перечитывание таблицы фиксирует набранное до сверки строк', async () => {
    const { box, saves } = await buildMultipleTextBody();
    const input = chipInputOf(box);
    assert.ok(input !== undefined, 'чип-поле построено');
    input!.value = 'срочно';
    assert.deepEqual(saves, [], 'до blur/пересборки записи нет');

    // Любое перечитывание вкладки (здесь — канал локальной правки значений)
    // сверяет строки и может их пересобрать; недописанное фиксируется заранее.
    dispatchDocumentEvent('etn:property-values-refreshed', undefined);
    await new Promise((resolve) => setTimeout(resolve, 50));

    assert.deepEqual(
      saves,
      [['n1', 'thought', 't1', 'Теги', ['срочно'], null]],
      'набранное записано до пересборки строки (ключ, значение, сторона null)',
    );
    assert.equal(chipInputOf(box)?.value, '', 'поле очищено — значение стало чипом');
  });

  it('смена мысли сохраняет набранное за ПРЕЖНИМ владельцем (retarget)', async () => {
    const { box, saves } = await buildMultipleTextBody(true);
    const input = chipInputOf(box);
    assert.ok(input !== undefined, 'чип-поле построено во вкладке');
    input!.value = 'срочно';

    // Перепривязка вкладки к другой мысли того же типа: строки сверяются по
    // ключам и пересобираются для нового владельца; недописанное значение
    // обязано уйти СТАРОМУ владельцу (ошибка bfe1bc24).
    const { retargetPropertiesTab } = await import('../src/renderer/editor/properties.js');
    retargetPropertiesTab(ctxOf('t2') as any);
    await new Promise((resolve) => setTimeout(resolve, 100));

    assert.deepEqual(
      saves,
      [['n1', 'thought', 't1', 'Теги', ['срочно'], null]],
      'набранное записано владельцу, у которого оно было набрано',
    );
  });

  it('пустое перечитывание не снимает регистрацию: следующее фиксирует набранное', async () => {
    const { box, saves } = await buildMultipleTextBody();

    // Перечитывание при пустом поле: коммитов нет, строки не изменились —
    // `reconcileKeyed` их не пересобирает, редактор не перерегистрируется.
    dispatchDocumentEvent('etn:property-values-refreshed', undefined);
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.deepEqual(saves, [], 'до ввода записей нет');

    const input = chipInputOf(box);
    assert.ok(input !== undefined, 'чип-поле построено');
    input!.value = 'срочно';

    // Следующее перечитывание обязано зафиксировать набранное: регистрация
    // редактора неизменённой строки не потеряна (bfe1bc24, круг 2).
    dispatchDocumentEvent('etn:property-values-refreshed', undefined);
    await new Promise((resolve) => setTimeout(resolve, 80));

    assert.deepEqual(
      saves,
      [['n1', 'thought', 't1', 'Теги', ['срочно'], null]],
      'набранное записано после пустого перечитывания',
    );
    assert.equal(chipInputOf(box)?.value, '', 'поле очищено — значение стало чипом');
  });

  it('окно гонки: набрано во время перечитывания — фиксируется перед сверкой строк', async () => {
    // Перечитывание уже идёт (ответ `properties.get` отложен), и только ПОСЛЕ
    // начала чтения пользователь набирает текст. Flush в начале reload к этому
    // моменту уже отработал: без второго flush перед `reconcileKeyed` пришедшее
    // значение пересобирает изменившуюся строку и снимает поле с набранным
    // (bfe1bc24, круг 3).
    let releaseSecondRead: (() => void) | null = null;
    let reads = 0;
    const getValues = async (): Promise<unknown[]> => {
      reads += 1;
      if (reads === 1) return [];
      return new Promise<unknown[]>((resolve) => {
        releaseSecondRead = () =>
          resolve([
            {
              id: 'vTags',
              owner_type: 'thought',
              owner_id: 't1',
              property_id: 'pTags',
              property_name: 'Теги',
              value_type: 'text',
              value: ['срочно'],
              outside_type: false,
              updated_at: '2026',
            },
          ]);
      });
    };
    const { box, saves } = await buildMultipleTextBody(false, getValues);
    const input = chipInputOf(box);
    assert.ok(input !== undefined, 'чип-поле построено');

    dispatchDocumentEvent('etn:property-values-refreshed', undefined);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(releaseSecondRead !== null, 'второе чтение запрошено и ещё не завершено');
    input!.value = 'окно';
    assert.deepEqual(saves, [], 'чтение ещё идёт — записи нет');

    (releaseSecondRead as () => void)();
    await new Promise((resolve) => setTimeout(resolve, 80));

    assert.deepEqual(
      saves,
      [['n1', 'thought', 't1', 'Теги', ['окно'], null]],
      'набранное сохранено ДО пересборки изменившейся строки',
    );
  });

  it('окно гонки (внетиповая таблица): набранное фиксируется перед сверкой строк', async () => {
    // Та же гонка для группы «Свойства вне типа»: скаляр перечитывается с
    // изменённым значением уже после ввода — строка пересобирается, и без
    // второго flush перед сверкой набранное гибнет (bfe1bc24, круг 3).
    shimDocument();
    sharedWindow = (globalThis as any).window ?? {};
    (globalThis as any).window = sharedWindow;
    ensureWindowShims(sharedWindow);
    if (sharedWindow['etn'] === undefined) sharedWindow['etn'] = {};
    const etnApi = sharedWindow['etn'] as Record<string, unknown>;
    etnApi['system'] = { openExternal: async () => ({ status: 'ok' }) };
    const saves: unknown[][] = [];
    const scalar = (value: string): Record<string, unknown> => ({
      id: 'v1',
      owner_type: 'thought',
      owner_id: 't1',
      property_id: 'po1',
      property_name: 'Отвалившееся',
      value_type: 'text',
      value,
      outside_type: true,
      updated_at: '2026',
    });
    let reads = 0;
    let releaseSecondRead: (() => void) | null = null;
    etnApi['properties'] = {
      get: async (): Promise<unknown[]> => {
        reads += 1;
        if (reads === 1) return [scalar('A')];
        return new Promise<unknown[]>((resolve) => {
          releaseSecondRead = () => resolve([scalar('A2')]);
        });
      },
      set: async (...args: unknown[]) => {
        saves.push(args);
      },
      remove: async () => undefined,
    };

    const { propertiesInternals } = await import('../src/renderer/editor/properties.js');
    const { store } = await import('../src/renderer/state.js');
    store.update({ networkId: 'n1' } as any);
    const box = propertiesInternals.buildOutsidePropertiesBody({
      ownerType: 'thought',
      ownerId: 't1',
      typeId: null,
      hasOwnType: false,
    }) as unknown as ShimElement;
    await new Promise((resolve) => setTimeout(resolve, 50));

    const input = box.findAll(
      (e) => e.className.split(' ').includes('prop-editor'),
    )[0];
    assert.ok(input !== undefined, 'поле внетиповой строки построено');

    dispatchDocumentEvent('etn:property-values-refreshed', undefined);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(releaseSecondRead !== null, 'второе чтение запрошено и ещё не завершено');
    input!.value = 'B2';
    assert.deepEqual(saves, [], 'чтение ещё идёт — записи нет');

    (releaseSecondRead as () => void)();
    await new Promise((resolve) => setTimeout(resolve, 80));

    assert.deepEqual(
      saves,
      [['n1', 'thought', 't1', 'Отвалившееся', 'B2', null]],
      'набранное сохранено ДО пересборки изменившейся внетиповой строки',
    );
  });

  it('смена мысли после пустого перечитывания фиксирует набранное прежнему владельцу', async () => {
    const { box, saves } = await buildMultipleTextBody(true);

    dispatchDocumentEvent('etn:property-values-refreshed', undefined);
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.deepEqual(saves, [], 'до ввода записей нет');

    const input = chipInputOf(box);
    assert.ok(input !== undefined, 'чип-поле построено во вкладке');
    input!.value = 'срочно';

    const { retargetPropertiesTab } = await import('../src/renderer/editor/properties.js');
    retargetPropertiesTab(ctxOf('t2') as any);
    await new Promise((resolve) => setTimeout(resolve, 150));

    assert.deepEqual(
      saves,
      [['n1', 'thought', 't1', 'Теги', ['срочно'], null]],
      'набранное ушло прежнему владельцу t1',
    );
  });

  it('повторный flush без нового ввода не дублирует запись', async () => {
    const { box, saves } = await buildMultipleTextBody();
    chipInputOf(box)!.value = 'срочно';

    dispatchDocumentEvent('etn:property-values-refreshed', undefined);
    await new Promise((resolve) => setTimeout(resolve, 80));
    // Реестр не очищается намеренно (bfe1bc24, круг 2); коммит чипа после
    // успешной записи видит пустой ввод и не пишет второй раз.
    dispatchDocumentEvent('etn:property-values-refreshed', undefined);
    await new Promise((resolve) => setTimeout(resolve, 80));

    assert.deepEqual(
      saves,
      [['n1', 'thought', 't1', 'Теги', ['срочно'], null]],
      'ровно одна запись',
    );
  });
});

/**
 * Regression test for карточка 7d094c26 «Не сохраняются значения свойств типа
 * "строка"». The baseline-guard for `text`/`url` cells used to be updated
 * *before* the save promise settled (`baseline = next; void save(next)`):
 * if save failed — typically a 5xx / network error retried up to 3 times for
 * ~30s, plenty of time to outlive the rebuild — the baseline already carried
 * the unsaved value, the error was appended to an orphaned `<td>`, and the
 * next blur saw `next === baseline` and skipped the write. Reopening the
 * thought showed the old value, with no visible cue that the edit had been
 * dropped.
 *
 * The fix makes `commitValue` await `save` and roll `baseline` back on a
 * `false` return; `save` itself now surfaces failures through the document
 * toast (`notice`) instead of mutating an orphan cell. The tests below
 * pin the three observable consequences of that contract:
 *  1. a failed save leaves baseline at the stored value, so a second blur
 *     with the same edit re-saves (the original symptom: silent drop);
 *  2. a failed save leaves baseline at the stored value, so a second blur
 *     with a *different* edit saves the new one and succeeds;
 *  3. a successful save updates baseline normally, so the baseline guard
 *     still suppresses redundant writes of the unchanged value.
 */
// Тест text/url rollback (задача 8ab775d9, 0.8.1): buildPropertiesBody теперь
// обёртка над buildTypePropertiesBody (новый уровень `properties-type-body`).
// Логика blur-коммитов и rollback baseline не менялась — обновлён только
// обход DOM к инпуту.
describe('editor properties — text/url save failure rolls back baseline (7d094c26)', () => {
  /** What the etn.properties stub recorded. */
  interface PropertyCalls {
    set: Array<{ key: string; value: unknown }>;
    removed: string[];
  }

  /**
   * Renders buildPropertiesBody for a thought whose type has ONE text
   * property with predefined options (the dropdown picker path is also
   * exercised by the render). The mock `etn.properties.set` follows the
   * `mode` toggle so each test can script success/failure per call.
   */
  async function renderTextProperty(
    mode: { fail: boolean },
  ): Promise<{ box: ShimElement; calls: PropertyCalls }> {
    shimDocument();
    // Realign with the module-shared window — the Proxy in lib/etn.ts cached
    // the very first window it saw during `buildWithFixtures`. If the etn
    // stub got lost (an earlier describe replaced `globalThis.window`),
    // recreate the minimal shape so this describe can install its own mocks.
    if (sharedWindow['etn'] === undefined) sharedWindow['etn'] = {};
    (globalThis as any).window = sharedWindow;
    // `save` failures go through `notice(...)` which arms `window.setTimeout`
    // to auto-dismiss the toast. The other describe blocks in this file
    // never trigger that path; install a synchronous setTimeout so the
    // rejection from the failed save doesn't escape the test as an
    // unhandled `window.setTimeout is not a function`.
    Object.assign(sharedWindow, {
      setTimeout: (fn: () => void) => {
        fn();
        return 1;
      },
      clearTimeout: () => undefined,
    });
    const etnApi = sharedWindow['etn'] as Record<string, unknown>;
    const calls: PropertyCalls = { set: [], removed: [] };
    etnApi['types'] = {
      listTypeProperties: async () => [
        {
          id: 'pStatus',
          property_id: 'pStatus',
          owner_type: 'thought_type',
          owner_id: 'ty1',
          key: 'Статус',
          value_type: 'text',
          config: { options: ['Открыт', 'Закрыт'], multiple: false },
          required: false,
          position: 0,
        },
      ],
    };
    etnApi['properties'] = {
      get: async () => [
        {
          id: 'vStatus',
          owner_type: 'thought',
          owner_id: 't1',
          property_id: 'pStatus',
          value: 'Открыт',
          updated_at: '2026',
        },
      ],
      remove: async (_n: string, _o: string, _i: string, key: string) => {
        calls.removed.push(key);
      },
      set: async (
        _n: string,
        _o: string,
        _i: string,
        key: string,
        value: unknown,
      ) => {
        calls.set.push({ key, value });
        if (mode.fail) throw new Error('network down');
      },
    };
    etnApi['thoughts'] = { resolve: async () => [] };

    const { propertiesInternals } = await import('../src/renderer/editor/properties.js');
    const { store } = await import('../src/renderer/state.js');
    store.update({ networkId: 'n1' } as any);

    const ctx = {
      ownerType: 'thought' as const,
      ownerId: 't1',
      thought: {
        id: 't1',
        title: 'T',
        type_id: 'ty1',
        icon: null,
        icon_kind: 'emoji',
        active: true,
        is_protected: false,
        is_root: false,
        fg_color: null,
        bg_color: null,
        font_bold: null,
        font_italic: null,
        font_underline: null,
        font_strike: null,
        synonyms: [],
        version: 1,
        created_at: '2026',
        updated_at: '2026',
      },
      link: null,
    };
    const box = propertiesInternals.buildPropertiesBody(ctx as any) as unknown as ShimElement;
    await new Promise((resolve) => setTimeout(resolve, 50));
    return { box, calls };
  }

  /** The text cell's input — wrapped in row > cell (with-options layout). */
  function rowInput(box: ShimElement): ShimElement | undefined {
    // Вложенность (8ab775d9 + приёмка 0.8.1): box → properties-type-body →
    // admin-table-wrap.prop-wrap → table → tbody → tr → td(cell) →
    // form-row → clearable-field → input.
    const typeBody = box.children[0];
    const tableWrap = typeBody?.children[0];
    const table = tableWrap?.children[0];
    const tbody = table?.children[0];
    const cell = tbody?.children[0]?.children[1];
    return cell?.children[0]?.children[0]?.children[0];
  }

  /** The value cell of the only row (with-options layout: row > cell). */
  function rowCell(box: ShimElement): ShimElement | undefined {
    const typeBody = box.children[0];
    const tableWrap = typeBody?.children[0];
    const table = tableWrap?.children[0];
    const tbody = table?.children[0];
    return tbody?.children[0]?.children[1];
  }

  it('failed save leaves baseline at the stored value — same-value blur retries', async () => {
    const mode = { fail: true };
    const { box, calls } = await renderTextProperty(mode);
    const input = rowInput(box);
    assert.ok(input !== undefined, 'text input rendered');
    assert.equal(input?.value, 'Открыт', 'input pre-filled with the stored value');

    input!.value = 'Закрыт';
    input!.dispatch('blur');
    // commitValue is async (awaits save); yield enough cycles for the
    // rejection to land and the baseline to roll back.
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.deepEqual(
      calls.set,
      [{ key: 'Статус', value: 'Закрыт' }],
      'save was attempted once with the new value',
    );

    // The same input is blurred again WITHOUT a change — the buggy code
    // would treat baseline='Закрыт' as the new ground truth and skip the
    // write. With the rollback, baseline='Открыт' is restored and the
    // input's value ('Закрыт') differs from it again, so the retry fires.
    input!.dispatch('blur');
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(
      calls.set.length,
      2,
      'second blur re-saves because the first failure rolled baseline back',
    );
    assert.deepEqual(
      calls.set[1],
      { key: 'Статус', value: 'Закрыт' },
      'retry carries the same new value the first attempt lost',
    );
  });

  it('failed save leaves baseline at the stored value — different-value blur saves the new one', async () => {
    const mode = { fail: true };
    const { box, calls } = await renderTextProperty(mode);
    const input = rowInput(box);

    input!.value = 'Закрыт';
    input!.dispatch('blur');
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(calls.set.length, 1, 'first save attempted');

    // Switch to a different value while still in failure mode — the
    // rollback ensures baseline='Открыт' so 'Новый' is treated as a fresh
    // edit and saves (fails again, rolls back again).
    input!.value = 'Новый';
    input!.dispatch('blur');
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(calls.set.length, 2, 'second save attempted');
    assert.deepEqual(
      calls.set[1],
      { key: 'Статус', value: 'Новый' },
      'second blur saved the new value (not skipped as a no-op)',
    );
  });

  it('after a failed save followed by a successful one, the baseline guard skips re-saves of the same value', async () => {
    const mode = { fail: true };
    const { box, calls } = await renderTextProperty(mode);
    const input = rowInput(box);

    input!.value = 'Закрыт';
    input!.dispatch('blur');
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(calls.set.length, 1, 'failed first attempt');

    // Flip to success and blur again — this time save resolves, baseline
    // advances to 'Закрыт', and any further blur with 'Закрыт' is a no-op.
    mode.fail = false;
    input!.dispatch('blur');
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(calls.set.length, 2, 'retry succeeded');

    input!.dispatch('blur');
    await new Promise((resolve) => setTimeout(resolve, 30));
    input!.dispatch('blur');
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(
      calls.set.length,
      2,
      'unchanged value after a successful save does not re-save (baseline guard intact)',
    );
  });

  it('a failure does not leave an inline error-text span in the cell', async () => {
    const mode = { fail: true };
    const { box } = await renderTextProperty(mode);
    const input = rowInput(box);
    const cell = rowCell(box);
    assert.ok(cell !== undefined, 'cell located');

    input!.value = 'Закрыт';
    input!.dispatch('blur');
    await new Promise((resolve) => setTimeout(resolve, 30));

    // The bug used to write ` Ошибка: …` into the cell — a fragment that
    // was orphaned on the very next rebuild and so invisible. The fix
    // surfaces errors through `notice` (document.body) instead. The cell
    // must keep its original children — only the form-row with the input
    // and the picker caret.
    const errorText = cell?.children.find((c) =>
      (c as ShimElement).className.split(' ').includes('error-text'),
    );
    assert.ok(errorText === undefined, 'no inline error-text span left in the cell');
  });
});
