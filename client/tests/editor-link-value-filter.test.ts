/**
 * Юнит-тесты отбора кандидатов свойства-связи по допустимым типам значения
 * (ошибка a6513df0 — переделка фикса cfbf3855, 0.8.2).
 *
 * Источник ограничения — привязки ПРОТИВОПОЛОЖНОЙ стороны свойства в реестре
 * `type_properties`, а не ключи `config` (их модель 0.8.2 не предусматривает:
 * редактор значения их не читает). Сервер считает набор по реестру и отдаёт
 * его в `EffectiveTypeProperty.allowed_opposite_type_ids` (типовая строка)
 * либо в производных полях реестра `binding_*_type_ids` (внетиповая строка и
 * массовый диалог, ошибка f8f8fa49); редактор значения расширяет список до
 * поддеревьев типов (L21) и применяет его и к живому поиску поля, и к диалогу
 * «выбрать». Пусто — фильтра нет (любые мысли).
 *
 * Харнесс повторяет editor-link-value-chip.test.ts: DOM-shim без dispatch
 * асинхронной отрисовки выпадашки. Мы НЕ фокусируем поле — тогда `render`
 * выпадашки не вызывается (условие `focused` в wireSuggest), а `source.load`
 * доходит до `etn.thoughts.search` (порционный живой поиск целей, задача
 * c8fa74ba), чьи аргументы и перехватываются.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { ShimElement } from './dom-shim.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

let sharedWindow: Record<string, unknown> = {};
/** Аргументы каждого вызова `etn.thoughts.search` (живой поиск целей). */
let searchCalls: Array<{ query: string; typeIds: string[] }> = [];

/**
 * Шим: document/window + `etn.thoughts.search`/`resolve`. Один глобальный
 * объект на файл (`lib/etn.ts` привязывается к `window.etn` при первом импорте).
 * Живой поиск целей свойства-связи порционный (задача c8fa74ba) — источник
 * ходит в `thoughts.search` (`scope: 'names'`, фильтр по `type_id`), а не в
 * `findDuplicates`, поэтому перехватываются аргументы именно `search`.
 */
function installShim(): void {
  searchCalls = [];
  if ((globalThis as any).document === undefined) {
    (globalThis as any).document = {
      createElement: (tag: string) => new ShimElement(tag),
      createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
      documentElement: { style: {} },
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => undefined,
      querySelector: () => null,
      activeElement: null,
      body: new ShimElement('body'),
    };
  }
  sharedWindow = (globalThis as any).window ?? {};
  (globalThis as any).window = sharedWindow;
  if (sharedWindow['etn'] === undefined) sharedWindow['etn'] = {};
  const etnApi = sharedWindow['etn'] as Record<string, unknown>;
  etnApi['thoughts'] = {
    search: async (_n: string, request: { q: string; type_id?: string[] }) => {
      searchCalls.push({ query: request.q, typeIds: [...(request.type_id ?? [])] });
      return {
        by_names: [],
        by_texts: [],
        by_links: [],
        by_chrono: [],
        meta: { total_in_group: { names: 0, texts: 0, links: 0, chronology: 0 } },
      };
    },
    resolve: async (_n: string, ids: string[]) =>
      ids.map((id) => ({
        id,
        title: `Title of ${id}`,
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
  sharedWindow['innerWidth'] = 1024;
  sharedWindow['innerHeight'] = 768;
  sharedWindow['setTimeout'] = setTimeout;
  sharedWindow['clearTimeout'] = clearTimeout;
  sharedWindow['addEventListener'] = () => undefined;
  sharedWindow['removeEventListener'] = () => undefined;
  sharedWindow['dispatchEvent'] = () => undefined;
}

/** Поле ввода живого поиска чип-редактора значения свойства-связи. */
function addInputOf(editor: ShimElement): ShimElement {
  const row = editor.children[0]!;
  const field = row.children[0]!.children[0]!;
  const input = field.children.find((c) => c.tagName === 'input');
  assert.ok(input !== undefined, 'в чип-поле есть поле живого поиска');
  return input!;
}

/** Набирает текст в поле и ждёт, пока источник живого поиска загрузится. */
async function typeAndSettle(input: ShimElement, text: string): Promise<void> {
  input.value = text;
  input.dispatch('input');
  await new Promise((r) => setTimeout(r, 0));
}

/**
 * Определение свойства-связи для редактора значения. `allowedOppositeTypeIds` —
 * то, что сервер посчитал по реестру привязок противоположной стороны;
 * `side` нужен только определениям-фикстурам (редактор по нему больше не
 * фильтрует).
 */
const linkDefinition = (
  allowedOppositeTypeIds: string[] | undefined,
  side?: 'source' | 'target',
) => ({
  property_id: 'lk-prop',
  key: 'Связь',
  value_type: 'link' as const,
  config: { link_type_id: 'lt-1' },
  required: false,
  side: side ?? null,
  allowed_opposite_type_ids: allowedOppositeTypeIds,
  inherited: false,
  defined_on: 'thought_type',
  defined_on_name: 'Тест',
});

describe('linkAllowedTypeIds — нормализация допустимых типов значения (a6513df0)', () => {
  it('отдаёт список как есть и отбрасывает пустые id', async () => {
    installShim();
    const { linkAllowedTypeIds } = await import('../src/renderer/editor/value-editor.js');
    assert.deepEqual(linkAllowedTypeIds(['tt-ver', '']), ['tt-ver']);
    assert.deepEqual(linkAllowedTypeIds(['tt-a', 'tt-b']), ['tt-a', 'tt-b']);
  });

  it('нет ограничения (пусто/undefined) — фильтра нет', async () => {
    installShim();
    const { linkAllowedTypeIds } = await import('../src/renderer/editor/value-editor.js');
    assert.deepEqual(linkAllowedTypeIds([]), []);
    assert.deepEqual(linkAllowedTypeIds(undefined), []);
    assert.deepEqual(linkAllowedTypeIds(null), []);
  });

  it('legacy config.allowed_*_type_ids редактором значения не читаются (f8f8fa49)', async () => {
    installShim();
    const { buildLinkValueEditor } = await import('../src/renderer/editor/value-editor.js');
    // Определение без привязок (например, конструктор условий отбора) даже с
    // заполненными legacy-ключами не сужает поиск: единственный источник —
    // привязки (спека «properties», модель 0.8.2).
    const editor = buildLinkValueEditor({
      networkId: 'n1',
      definition: {
        ...linkDefinition(undefined, 'source'),
        config: { link_type_id: 'lt-1', allowed_target_type_ids: ['tt-org'] },
      } as any,
      values: [],
      save: async () => true,
    }) as unknown as ShimElement;

    await typeAndSettle(addInputOf(editor), 'организация');
    assert.deepEqual(
      searchCalls[0]!.typeIds,
      [],
      'config-ключи не являются источником отбора',
    );
  });

  it('реестр привязок реестрового свойства: source → цели, target → источники (f8f8fa49)', async () => {
    const { registryAllowedOppositeTypeIds } = await import(
      '../src/renderer/lib/link-binding-types.js'
    );
    const row = {
      binding_source_type_ids: ['tt-person'],
      binding_target_type_ids: ['tt-org', 'tt-firm'],
    };
    assert.deepEqual(registryAllowedOppositeTypeIds(row, 'source'), ['tt-org', 'tt-firm']);
    assert.deepEqual(registryAllowedOppositeTypeIds(row, 'target'), ['tt-person']);
    assert.deepEqual(registryAllowedOppositeTypeIds(row, null), []);
    assert.deepEqual(registryAllowedOppositeTypeIds(undefined, 'source'), []);
    assert.deepEqual(
      registryAllowedOppositeTypeIds({ binding_target_type_ids: [''] }, 'source'),
      [],
      'пустые id отбрасываются; пустая противоположная сторона — без ограничения',
    );
  });
});

describe('buildLinkValueEditor — живой поиск фильтруется по допустимым типам (a6513df0)', () => {
  it('прямое имя (мысль-источник): допустимые цели из привязок назначения', async () => {
    installShim();
    const { buildLinkValueEditor } = await import('../src/renderer/editor/value-editor.js');
    const editor = buildLinkValueEditor({
      networkId: 'n1',
      definition: linkDefinition(['tt-ver'], 'source') as any,
      values: [],
      save: async () => true,
    }) as unknown as ShimElement;

    await typeAndSettle(addInputOf(editor), 'версия');
    assert.equal(searchCalls.length, 1, 'живой поиск обратился к серверу');
    assert.deepEqual(
      searchCalls[0]!.typeIds,
      ['tt-ver'],
      'поиск ограничен типами назначений свойства',
    );
  });

  it('обратное имя (мысль-назначение): допустимые источники из привязок источника', async () => {
    installShim();
    const { buildLinkValueEditor } = await import('../src/renderer/editor/value-editor.js');
    const editor = buildLinkValueEditor({
      networkId: 'n1',
      definition: linkDefinition(['tt-work', 'tt-task'], 'target') as any,
      values: [],
      save: async () => true,
    }) as unknown as ShimElement;

    await typeAndSettle(addInputOf(editor), 'работа');
    assert.deepEqual(
      searchCalls[0]!.typeIds,
      ['tt-work', 'tt-task'],
      'у привязки со стороны назначения ограничены источники',
    );
  });

  it('противоположная таблица пуста — поиск не сужается (любые мысли)', async () => {
    installShim();
    const { buildLinkValueEditor } = await import('../src/renderer/editor/value-editor.js');
    const editor = buildLinkValueEditor({
      networkId: 'n1',
      definition: linkDefinition([], 'source') as any,
      values: [],
      save: async () => true,
    }) as unknown as ShimElement;

    await typeAndSettle(addInputOf(editor), 'любая');
    assert.deepEqual(searchCalls[0]!.typeIds, [], 'пустой фильтр — сервер вернёт любые мысли');
  });

  it('фильтр берётся из привязок КОНКРЕТНОГО свойства, а не глобально', async () => {
    installShim();
    const { buildLinkValueEditor } = await import('../src/renderer/editor/value-editor.js');
    const restricted = buildLinkValueEditor({
      networkId: 'n1',
      definition: linkDefinition(['tt-a'], 'source') as any,
      values: [],
      save: async () => true,
    }) as unknown as ShimElement;
    const free = buildLinkValueEditor({
      networkId: 'n1',
      definition: linkDefinition([], 'source') as any,
      values: [],
      save: async () => true,
    }) as unknown as ShimElement;

    await typeAndSettle(addInputOf(restricted), 'a');
    await typeAndSettle(addInputOf(free), 'b');
    assert.deepEqual(searchCalls[0]!.typeIds, ['tt-a'], 'свойство с привязками фильтрует');
    assert.deepEqual(searchCalls[1]!.typeIds, [], 'свойство без ограничения не фильтрует');
  });

  it('допустимый родительский тип раскрывается до поддерева (L21)', async () => {
    installShim();
    const { store } = await import('../src/renderer/state.js');
    const { buildLinkValueEditor } = await import('../src/renderer/editor/value-editor.js');
    store.update({
      thoughtTypes: [
        { id: 'root', name: 'основной тип', parent_id: null, is_root: true },
        { id: 'tt-par', name: 'Раздел', parent_id: 'root', is_root: false },
        { id: 'tt-child', name: 'Подраздел', parent_id: 'tt-par', is_root: false },
      ] as any,
    });
    const editor = buildLinkValueEditor({
      networkId: 'n1',
      definition: linkDefinition(['tt-par'], 'source') as any,
      values: [],
      save: async () => true,
    }) as unknown as ShimElement;

    await typeAndSettle(addInputOf(editor), 'подраздел');
    const ids = new Set(searchCalls[0]!.typeIds);
    assert.ok(ids.has('tt-par') && ids.has('tt-child'), 'родитель вместе с потомком');
    store.update({ thoughtTypes: [] });
  });
});

describe('buildLinkValueEditor — диалог «выбрать» получает тот же отбор (a6513df0)', () => {
  it('openPicker передаёт computed filterIds в searchTypeIds диалога', () => {
    // Диалог (`pickThoughtsDialog`) — статический импорт; в shim-среде его
    // открытие требует document.body. Проверяем связку по исходнику: тот же
    // набор, что ушёл в живой поиск, уезжает в диалог.
    const src = readFileSync(
      resolve(import.meta.dirname, '..', 'src', 'renderer', 'editor', 'value-editor.ts'),
      'utf8',
    );
    // Enter без подходящих вариантов (ошибка ff179cda) добавил параметр
    // «набранный текст», поэтому сигнатура ищется без привязки к пустым
    // скобкам; связка «тот же отбор в диалоге» проверяется ниже.
    const start = src.search(/const openPicker = \([^)]*\): void => \{/);
    assert.ok(start > 0, 'openPicker не найден');
    const body = src.slice(start, src.indexOf('};', start));
    assert.ok(
      /searchTypeIds:\s*filterIds/.test(body),
      'диалог выбора получает отбор по тем же допустимым типам',
    );
    assert.ok(
      /linkAllowedTypeIds\(definition\.allowed_opposite_type_ids\)/.test(src),
      'filterIds вычисляются единым правилом: только allowed_opposite_type_ids (без config)',
    );
    assert.ok(
      /linkSearchSource\(networkId,\s*filterIds\)/.test(src),
      'живой поиск поля использует тот же filterIds',
    );
  });
});
