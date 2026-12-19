/**
 * Карточка публикации: группа «Иерархия разделов» (0.17.2, задача dea01588;
 * тех.проект 02fb2f17; ADR 82f99976 «явная настройка документа», ADR 421dc47d
 * п.13 «один контрол на все места»; требование e20746ec — пустой набор не
 * сохраняется).
 *
 * Покрытие DoD:
 *   * группа стоит на вкладке «Рецепт» после «Отбора разделов» и использует
 *     общий трёхрежимный контрол `buildFilterHierarchyControl` (второго нет);
 *   * правка режима/набора автосохраняется в `section_hierarchy`; пустой набор
 *     третьего режима НЕ сохраняется (блокирующая ошибка, как в редакторе) —
 *     при заполнении набора сохранение уходит;
 *   * открытая карточка показывает сохранённую настройку (режим и набор);
 *   * кнопка «Взять иерархию из рецепта» переносит иерархию из условия
 *     «в иерархии» AST-рецепта: набор типов либо режим «по всем связям» для
 *     устаревшей формы `{all:true}` (решение заказчика 16.12.2026).
 *
 * DOM-шим — общий (`dom-shim.ts`); markdown-редактор подменяется заглушкой
 * через тестовый шов карточки (CodeMirror в шиме не исполняется).
 */

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';

import type {
  FilterAst,
  LinkType,
  Publication,
  PublicationTitleRecipe,
  PublicationUpdateInput,
} from '@etn/shared';

import { ShimElement } from './dom-shim.js';
import type { MdEditor } from '../src/renderer/editor/md-editor.js';
import { recipeHierarchyLinkTypes } from '../src/renderer/screens/publications/recipe.js';
import { store } from '../src/renderer/state.js';
import {
  clearEntities,
  resetQueryRegistry,
} from '../src/renderer/lib/live/index.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

const NETWORK_ID = 'net-1';

interface Calls {
  updates: Array<{ id: string; changes: PublicationUpdateInput; version: number }>;
}

let calls: Calls;
const db = new Map<string, Publication>();

/** Каталог типов связей для чип-поля набора. */
const LINK_TYPES = [
  { id: 'lt-book', name_forward: 'Входит в книгу', name_reverse: 'Содержит главу' },
  { id: 'lt-chapter', name_forward: 'Глава книги', name_reverse: 'Книга главы' },
] as unknown as LinkType[];

/** Публикация-фикстура с настройкой иерархии по умолчанию (NULL). */
function publication(overrides: Partial<Publication> = {}): Publication {
  return {
    id: 'pub-1',
    title: 'Иерархия',
    subtitle: null,
    summary_md: null,
    authorship: null,
    cover_attachment_id: null,
    cover_url: null,
    cover_kind: 'none',
    assembly_date: null,
    title_recipe: null,
    section_hierarchy: null,
    text_sources: [],
    extra_properties: [],
    numbering_from: null,
    numbering_to: null,
    active: true,
    marked_for_deletion: false,
    marked_for_deletion_at: null,
    marked_for_deletion_by: null,
    version: 1,
    created_at: '2026-10-01T00:00:00.000Z',
    created_by: 'u',
    updated_at: '2026-10-01T00:00:00.000Z',
    updated_by: 'u',
    ...overrides,
  };
}

/** AST-рецепт с условием «Родители — в иерархии — по выбранным типам». */
function astRecipe(linkTypes: {
  type_ids?: string[];
  include_untyped?: boolean;
  all?: true;
}): PublicationTitleRecipe {
  const leaf: Record<string, unknown> = {
    entity: { kind: 'parents' },
    operator: 'in_hierarchy',
    mode: 'link_types',
    link_types: linkTypes.all === true ? { all: true } : { ...linkTypes },
  };
  const ast: FilterAst = {
    version: 1,
    filter: { op: 'and', children: [leaf as never] },
    sort: [],
  };
  return ast;
}

function installShim(seed: Publication[]): void {
  calls = { updates: [] };
  db.clear();
  for (const pub of seed) db.set(pub.id, pub);

  Object.defineProperty(ShimElement.prototype, 'parentElement', {
    configurable: true,
    get(this: ShimElement): ShimElement | null {
      return this.parent;
    },
  });

  const body = new ShimElement('body');
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    body,
    documentElement: new ShimElement('html'),
    activeElement: body,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
  const win = ((globalThis as any).window ?? ((globalThis as any).window = {})) as Record<
    string,
    unknown
  >;
  win.etn = {
    ui: { getState: async () => null, setState: async () => undefined },
    publications: {
      listShelves: async () => [],
      get: async (_n: string, id: string) => {
        const pub = db.get(id);
        if (pub === undefined) throw new Error('NOT_FOUND');
        return pub;
      },
      update: async (_n: string, id: string, changes: PublicationUpdateInput, version: number) => {
        const cur = db.get(id);
        if (cur === undefined) throw new Error('NOT_FOUND');
        calls.updates.push({ id, changes, version });
        const next: Publication = { ...cur, ...changes, version: cur.version + 1 };
        db.set(id, next);
        return next;
      },
      rebuild: async (_n: string, id: string) => db.get(id) as Publication,
    },
    propertyRegistry: { list: async () => [] },
    linkTypes: { list: async () => LINK_TYPES },
    thoughts: { resolve: async () => [] },
    admin: { listUsers: async () => [] },
  };
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
  win.dispatchEvent = () => undefined;
}

function fakeMdEditor(initial: string): MdEditor {
  let value = initial;
  return {
    dom: new ShimElement('div') as unknown as HTMLElement,
    getValue: () => value,
    setValue: (md: string) => {
      value = md;
    },
    insertAtCaret: () => undefined,
    setCaret: () => undefined,
    setSelection: () => undefined,
    enterBlockAt: () => undefined,
    focus: () => undefined,
    focusToEnd: () => undefined,
    blur: () => undefined,
    snapshot: () => ({ text: value, from: value.length, to: value.length }),
    applyEdit: () => undefined,
    subscribe: () => () => undefined,
    setSearchHighlight: () => undefined,
    selectMatch: () => undefined,
    toggleCollapseAtCaret: () => false,
    destroy: () => undefined,
  };
}

type CardModule = typeof import('../src/renderer/editor/publication-card.js');

async function cardModule(): Promise<CardModule> {
  const mod = await import('../src/renderer/editor/publication-card.js');
  mod.publicationCardInternals.createMdEditor = (initial: string) => fakeMdEditor(initial) as never;
  return mod;
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Открывает карточку и вкладку «Рецепт», дожидаясь загрузки реестра. */
async function openRecipeTab(scrollBox: ShimElement, pub: Publication): Promise<CardModule> {
  const mod = await cardModule();
  mod.showPublicationTarget({ scrollBox: scrollBox as unknown as HTMLElement }, pub.id, pub);
  const recipeTab = scrollBox
    .findAll((el) => el.className.includes('ui-tab') && el.textContent !== '')
    .find((el) => el.textContent === 'Рецепт');
  assert.ok(recipeTab !== undefined, 'вкладка «Рецепт» есть в полосе вкладок');
  recipeTab.click();
  await new Promise((resolve) => setImmediate(resolve));
  await wait(20);
  return mod;
}

/** Корень общего контрола «в иерархии» внутри группы карточки. */
function hierarchyControl(scrollBox: ShimElement): ShimElement {
  const host = scrollBox.querySelector('.pub-card-hierarchy');
  assert.ok(host !== null, 'группа «Иерархия разделов» построена');
  const control = host.querySelector('.fv-hierarchy');
  assert.ok(control !== null, 'группа держит общий контрол `buildFilterHierarchyControl`');
  return control;
}

/** Кнопки режима контрола. */
function segments(control: ShimElement): ShimElement[] {
  return control
    .findAll((node) => node.classList.contains('fv-mode'))[0]!
    .findAll((node) => node.tagName.toUpperCase() === 'BUTTON');
}

/** Флажок набора третьего режима: единственный пункт «Связь без типа». */
function checkboxes(control: ShimElement): ShimElement[] {
  return control
    .findAll((node) => node.classList.contains('ui-choice-row'))
    .map((row) => row.findAll((node) => node.tagName.toUpperCase() === 'INPUT')[0]!);
}

/** Кнопка «Взять иерархию из рецепта» (в строке действий группы). */
function copyButton(scrollBox: ShimElement): ShimElement {
  assert.ok(scrollBox.querySelector('.pub-card-hierarchy') !== null, 'группа построена');
  const button = scrollBox.findAll(
    (node) =>
      node.tagName.toUpperCase() === 'BUTTON' &&
      node.textContent === 'Взять иерархию из рецепта',
  )[0];
  assert.ok(button !== undefined, 'кнопка переноса типов из рецепта есть');
  return button;
}

describe('карточка публикации: иерархия разделов (dea01588)', () => {
  let scrollBox: ShimElement;

  beforeEach(() => {
    installShim([publication()]);
    scrollBox = new ShimElement('div');
    store.update({ networkId: NETWORK_ID, editorTarget: null });
    clearEntities();
    resetQueryRegistry();
  });

  afterEach(async () => {
    const mod = await import('../src/renderer/editor/publication-card.js');
    mod.disposePublicationCard();
    clearEntities();
    resetQueryRegistry();
  });

  it('смена режима сохраняется в section_hierarchy (NULL — структурные связи)', async () => {
    const pub = db.get('pub-1') as Publication;
    await openRecipeTab(scrollBox, pub);
    const control = hierarchyControl(scrollBox);
    assert.deepEqual(
      segments(control).map((btn) => btn.flatText()),
      ['по структуре', 'по всем связям', 'по выбранным типам связей'],
      'контрол собран из общего словаря подписей',
    );

    segments(control)[1]!.fire('click');
    await wait(450);
    assert.equal(calls.updates.length, 1, 'режим сохранён автосейвом');
    assert.deepEqual(calls.updates[0]!.changes.section_hierarchy, { mode: 'all_links' });
    assert.equal(calls.updates[0]!.changes.title_recipe, undefined, 'настройка не трогает рецепт');
  });

  it('пустой набор третьего режима не сохраняется; заполнение набора — сохраняется', async () => {
    const pub = db.get('pub-1') as Publication;
    await openRecipeTab(scrollBox, pub);
    const control = hierarchyControl(scrollBox);

    segments(control)[2]!.fire('click');
    await wait(450);
    assert.equal(calls.updates.length, 0, 'пустой набор — блокирующая ошибка, PATCH не уходит');
    assert.equal(
      control
        .findAll((node) => node.classList.contains('fv-linktypes__diagnostic'))[0]!
        .hidden,
      false,
      'причина видна: набор пуст (словарь редактора)',
    );

    checkboxes(control)[0]!.checked = true; // «Связь без типа»
    checkboxes(control)[0]!.fire('change');
    await wait(450);
    assert.equal(calls.updates.length, 1, 'непустой набор сохранён');
    assert.deepEqual(calls.updates[0]!.changes.section_hierarchy, {
      mode: 'link_types',
      link_types: { type_ids: [], include_untyped: true },
    });
  });

  it('карточка показывает сохранённую настройку (режим и набор)', async () => {
    const pub = publication({
      section_hierarchy: {
        mode: 'link_types',
        link_types: { type_ids: ['lt-book'], include_untyped: true },
      },
    });
    db.set('pub-1', pub);
    await openRecipeTab(scrollBox, pub);
    const control = hierarchyControl(scrollBox);
    assert.equal(
      segments(control)[2]!.getAttribute('aria-pressed'),
      'true',
      'активен третий режим',
    );
    assert.ok(
      control.querySelector('.fv-linktypes') !== null,
      'поле набора построено из сохранённого значения',
    );
    assert.equal(checkboxes(control)[0]!.checked, true, '«Связь без типа» отмечена из значения');
    assert.equal(checkboxes(control).length, 1, 'опции «Все типы связей» в контроле нет');
  });

  it('устаревшая настройка `link_types` + `{all:true}` показывается как «по всем связям»', async () => {
    const pub = publication({
      section_hierarchy: { mode: 'link_types', link_types: { all: true } },
    });
    db.set('pub-1', pub);
    await openRecipeTab(scrollBox, pub);
    const control = hierarchyControl(scrollBox);
    assert.deepEqual(
      segments(control).map((btn) => btn.getAttribute('aria-pressed')),
      ['false', 'true', 'false'],
      'запись по исполнению равна обходу «по всем связям» (ADR 421dc47d, ревизия 2026-12-19)',
    );
    assert.equal(
      control.querySelector('.fv-linktypes'),
      null,
      'пустого поля набора и жёлтой диагностики из старой записи не изобретаем',
    );
  });

  it('«Взять иерархию из рецепта» заполняет набор типами из AST', async () => {
    db.set('pub-1', publication({ title_recipe: astRecipe({ type_ids: ['lt-book'], include_untyped: false }) }));
    await openRecipeTab(scrollBox, db.get('pub-1') as Publication);

    const button = copyButton(scrollBox);
    assert.equal(button.disabled, false, 'в рецепте есть условие — кнопка доступна');
    button.fire('click');
    await wait(450);

    assert.equal(calls.updates.length, 1, 'набор из рецепта сохранён');
    assert.deepEqual(calls.updates[0]!.changes.section_hierarchy, {
      mode: 'link_types',
      link_types: { type_ids: ['lt-book'], include_untyped: false },
    });
    const control = hierarchyControl(scrollBox);
    assert.equal(segments(control)[2]!.getAttribute('aria-pressed'), 'true', 'контрол переведён в третий режим');
  });

  it('«Взять иерархию из рецепта» с `{all:true}` переключает на «по всем связям»', async () => {
    db.set('pub-1', publication({ title_recipe: astRecipe({ all: true }) }));
    await openRecipeTab(scrollBox, db.get('pub-1') as Publication);

    const button = copyButton(scrollBox);
    assert.equal(button.disabled, false, 'условие «все типы связей» в рецепте есть — кнопка доступна');
    button.fire('click');
    await wait(450);

    assert.equal(calls.updates.length, 1, 'выбор сохранён');
    assert.deepEqual(
      calls.updates[0]!.changes.section_hierarchy,
      { mode: 'all_links' },
      'набор `{all:true}` не создаётся — записывается эквивалентный режим (ADR, ревизия 2026-12-19)',
    );
    const control = hierarchyControl(scrollBox);
    assert.equal(segments(control)[1]!.getAttribute('aria-pressed'), 'true', 'активен режим «по всем связям»');
    assert.equal(control.querySelector('.fv-linktypes'), null, 'поля набора нет');
  });

  it('без условия «в иерархии» в рецепте кнопка недоступна', async () => {
    db.set('pub-1', publication({ title_recipe: { keywords: 'старт', sort: 'created', order: 'asc' } }));
    await openRecipeTab(scrollBox, db.get('pub-1') as Publication);
    const button = copyButton(scrollBox);
    assert.equal(button.disabled, true, 'нечего переносить — кнопка погашена');
    assert.ok((button.title ?? '') !== '', 'подсказка объясняет причину');
  });
});

describe('recipeHierarchyLinkTypes: набор типов из условия рецепта (чистая)', () => {
  it('плоский формат и рецепт без условия — undefined', () => {
    assert.equal(
      recipeHierarchyLinkTypes({ keywords: 'старт', sort: 'created', order: 'asc' }),
      undefined,
    );
    assert.equal(recipeHierarchyLinkTypes(null), undefined);
    assert.equal(recipeHierarchyLinkTypes(astRecipe({ type_ids: [] })), undefined, 'пустой набор не копируется');
  });

  it('объединяет типы всех условий «в иерархии», включая вложенные подвыборки', () => {
    const ast: FilterAst = {
      version: 1,
      filter: {
        op: 'or',
        children: [
          {
            entity: { kind: 'parents' },
            operator: 'in_hierarchy',
            mode: 'link_types',
            link_types: { type_ids: ['lt-book', 'lt-chapter'], include_untyped: false },
          } as never,
          {
            entity: { kind: 'parents' },
            operator: 'not_in_hierarchy',
            mode: 'link_types',
            link_types: { type_ids: ['lt-chapter'], include_untyped: true },
          } as never,
          {
            entity: { kind: 'type' },
            operator: 'in',
            value: {
              query: {
                op: 'and',
                children: [
                  {
                    entity: { kind: 'parents' },
                    operator: 'in_hierarchy',
                    mode: 'link_types',
                    link_types: { type_ids: ['lt-book'], include_untyped: false },
                  } as never,
                ],
              },
            },
          } as never,
        ],
      },
      sort: [],
    };
    assert.deepEqual(recipeHierarchyLinkTypes(ast), {
      type_ids: ['lt-book', 'lt-chapter'],
      include_untyped: true,
    });
  });

  it('«Все типы связей» в любом условии выигрывает', () => {
    const ast: FilterAst = {
      version: 1,
      filter: {
        op: 'and',
        children: [
          {
            entity: { kind: 'parents' },
            operator: 'in_hierarchy',
            mode: 'link_types',
            link_types: { type_ids: ['lt-book'], include_untyped: false },
          } as never,
          {
            entity: { kind: 'parents' },
            operator: 'in_hierarchy',
            mode: 'link_types',
            link_types: { all: true },
          } as never,
        ],
      },
      sort: [],
    };
    assert.deepEqual(recipeHierarchyLinkTypes(ast), { all: true });
  });

  it('условие «по всем связям» — тот же перенос «все связи» (эквивалент `{all:true}`)', () => {
    const ast: FilterAst = {
      version: 1,
      filter: {
        op: 'and',
        children: [
          {
            entity: { kind: 'parents' },
            operator: 'in_hierarchy',
            mode: 'all_links',
          } as never,
        ],
      },
      sort: [],
    };
    assert.deepEqual(
      recipeHierarchyLinkTypes(ast),
      { all: true },
      'редактор нормализует устаревшую запись в all_links — перенос обязан видеть её как «все связи»',
    );
  });
});
