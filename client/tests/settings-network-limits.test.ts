/**
 * Раздел «Мыслесеть» диалога «Все настройки»: пометка длинных значений и
 * рекомендуемые пределы (задача 3e106642; требования 8dae3d86, 275f708e,
 * a3bcc5a1, 7faff500; сценарий c7cae353, шаги 4–9).
 *
 * Проверяется:
 *   - сеть с сохранённым `description` 900 открывается: значение не обрезано,
 *     счётчик `900/600` и пометка-ошибка, поле редактируемо;
 *   - изменить другое поле при неизменённом длинном описании можно: один
 *     `PATCH` проходит, описание уходит как есть (сервер проверяет только
 *     ИЗМЕНЯЕМОЕ значение — 7faff500);
 *   - «Правила»: 7000 знаков — счётчик `7000/6000`, пометка-предупреждение,
 *     сохранение свободно;
 *   - изменённое описание длиннее 600: сервер отвечает 422, пользователь видит
 *     конкретное «Описание: не длиннее 600 знаков», а не общий VALIDATION_ERROR;
 *   - пометку видит и не-владелец (read-only поле).
 *
 * Прогон без живого окна: DOM-шим + реальные `showSettingsDialog` и
 * `createMarkdownField` (прецеденты — `settings-first-day-of-week.test.ts`,
 * `markdown-field-comment-gestures.test.ts`).
 */

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import { EditorView } from '@codemirror/view';
import { EtnError } from '@etn/shared';

import { ShimElement } from './dom-shim.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

function installShim(): void {
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).Node = ShimElement;
  (globalThis as any).Window = class Window {};
  const doc = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    documentElement: new ShimElement('html'),
    head: new ShimElement('head'),
    body: new ShimElement('body'),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    activeElement: null,
    querySelectorAll: () => [],
    querySelector: () => null,
    defaultView: undefined as unknown,
    getSelection: () => null,
    hasFocus: () => false,
    nodeType: 9,
    contains: () => false,
    createTextNode: (text: string) => {
      const node = new ShimElement('#text');
      node.textContent = text;
      return node;
    },
    createRange: () => ({
      setStart: () => undefined,
      setEnd: () => undefined,
      getClientRects: () => [],
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }),
    }),
  };
  (globalThis as any).document = doc;
  (ShimElement.prototype as any).ownerDocument = doc;
  (ShimElement.prototype as any).getSelection = () => null;
  const win = ((globalThis as any).window ??= {}) as Record<string, unknown>;
  win['document'] = doc;
  win['innerWidth'] = 1200;
  win['innerHeight'] = 800;
  win['getSelection'] = () => null;
  win['etn'] = {
    ui: { getState: async () => null, setState: async () => undefined },
  };
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.requestAnimationFrame = () => 1;
  win.cancelAnimationFrame = () => undefined;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
  win.getComputedStyle = () => ({ getPropertyValue: () => '' });
  win.matchMedia = () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  });
  doc.defaultView = win;
  (globalThis as any).MutationObserver = class {
    observe(): void {
      /* раскладка/мутации в шиме не наблюдаются */
    }
    disconnect(): void {
      /* no-op */
    }
    takeRecords(): unknown[] {
      return [];
    }
  };
  const ls = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => ls.get(k) ?? null,
    setItem: (k: string, v: string) => void ls.set(k, v),
    removeItem: (k: string) => void ls.delete(k),
    clear: () => ls.clear(),
    key: (i: number) => [...ls.keys()][i] ?? null,
    get length() {
      return ls.size;
    },
  };
}

installShim();

const { store } = await import('../src/renderer/state.js');

/** Один `PATCH /networks/{id}` — предмет проверки. */
interface NetworkPatch {
  id: string;
  fields: Record<string, unknown>;
}

/** Хранимое состояние сети в моке сервера: 900 знаков в описании. */
const LONG_DESCRIPTION = 'о'.repeat(900);

interface OpenOptions {
  ownerId?: string;
  isAdmin?: boolean;
}

/** Мок сервера: проверяет предел 600 только у ИЗМЕНЯЕМОГО значения. */
function installEtnMock(patches: NetworkPatch[], options: OpenOptions = {}): void {
  const stored: Record<string, unknown> = {
    id: 'n1',
    display_name: 'Сеть',
    description: LONG_DESCRIPTION,
    when_to_use: null,
    conventions: null,
    examples: null,
    type_roles: {},
    owner_id: options.ownerId ?? 'u1',
    first_day_of_week: 1,
    language: null,
  };
  const base = { ...stored };
  (globalThis as any).window.etn = {
    networks: {
      update: async (id: string, fields: Record<string, unknown>) => {
        patches.push({ id, fields });
        // Серверная сторона (требование 7faff500): неизменённое значение
        // предела не нарушает, изменённое длиннее 600 — 422 с details.field.
        const description = fields['description'];
        if (description !== undefined && description !== stored['description']) {
          const length = typeof description === 'string' ? [...description].length : 0;
          if (length > 600) {
            throw new EtnError(
              'VALIDATION_ERROR',
              `description must be at most 600 Unicode code points; got ${length}.`,
              { field: 'description', value: description },
            );
          }
        }
        Object.assign(stored, fields);
        return { ...base, ...stored };
      },
      setPreference: async () => undefined,
    },
    meta: { set: async () => undefined },
    ui: { setState: async () => undefined },
  };
}

/** Монтирует диалог настроек на разделе «Мыслесеть». */
async function openSettings(
  patches: NetworkPatch[],
  options: OpenOptions = {},
): Promise<ShimElement> {
  installEtnMock(patches, options);
  const me = {
    id: 'u1',
    username: 'me',
    display_name: 'Me',
    is_admin: options.isAdmin === true,
  };
  const networkState = {
    id: 'n1',
    display_name: 'Сеть',
    description: LONG_DESCRIPTION,
    when_to_use: null,
    conventions: null,
    examples: null,
    type_roles: {},
    owner_id: options.ownerId ?? 'u1',
    first_day_of_week: 1,
    language: null,
  };
  store.update({
    networkId: 'n1',
    me,
    network: networkState,
    thoughtTypes: [],
    linkTypes: [],
    activeView: 'map',
    showTrash: false,
    showInactive: false,
  } as any);
  const { showSettingsDialog } = await import('../src/renderer/screens/settings.js');
  showSettingsDialog('network');
  const backdrops = (globalThis as any).document.body.findAll('dialog-backdrop');
  const backdrop = backdrops[backdrops.length - 1];
  assert.ok(backdrop !== undefined, 'диалог настроек смонтирован');
  return backdrop as ShimElement;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Кнопка футера по точной подписи. */
function footerButton(backdrop: ShimElement, label: string): ShimElement {
  const btn = backdrop
    .querySelectorAll('button')
    .find((b) => (b.textContent ?? '') === label);
  assert.ok(btn !== undefined, `кнопка «${label}» не найдена`);
  return btn!;
}

/** Поле markdown, построенное на активной вкладке (последнее собранное). */
function markdownFields(backdrop: ShimElement): ShimElement[] {
  return backdrop.findAll((el) => el.className.split(/\s+/).includes('md-field'));
}

function counterText(field: ShimElement): string | null {
  return field.querySelector('.ui-field-counter')?.textContent ?? null;
}

function markText(field: ShimElement): string | null {
  return field.querySelector('.ui-field-length-mark')?.textContent ?? null;
}

function lengthHint(field: ShimElement): ShimElement | null {
  return field.querySelector('.ui-field-length') as ShimElement | null;
}

/** Переключить вкладку раздела по подписи. */
function openTab(backdrop: ShimElement, label: string): void {
  const tab = backdrop
    .querySelectorAll('button')
    .find((b) => (b.textContent ?? '').trim() === label);
  assert.ok(tab !== undefined, `вкладка «${label}» не найдена`);
  tab!.click();
}

/** Поле ввода названия сети (единственное с значением «Сеть»). */
function networkNameInput(backdrop: ShimElement): ShimElement {
  const input = backdrop
    .findAll((el) => el.tagName === 'input')
    .find((el) => el.value === 'Сеть');
  assert.ok(input !== undefined, 'поле «Название сети» не найдено');
  return input!;
}

/** Войти в правку markdown-поля и вернуть его редактор. */
function enterEdit(field: ShimElement): EditorView {
  markdownFieldModule.editMarkdownField(field as unknown as HTMLElement);
  const editorDom = field.querySelector('.cm-editor');
  assert.ok(editorDom !== null, 'редактор поля смонтирован');
  const view = EditorView.findFromDOM(editorDom as unknown as HTMLElement);
  assert.ok(view !== null, 'инстанс редактора найден по DOM');
  return view;
}

const markdownFieldModule = await import('../src/renderer/editor/markdown-field.js');

afterEach(() => {
  // Диалог живёт до конца файла: store и DOM шима — общий; каждый тест берёт
  // последний backdrop.
});

describe('настройки сети: пометка длинных значений и рекомендуемые пределы (3e106642)', () => {
  it('900 в описании: не обрезано, помечено; правка другого поля сохраняется', async () => {
    const patches: NetworkPatch[] = [];
    const backdrop = await openSettings(patches);

    const fields = markdownFields(backdrop);
    assert.equal(fields.length, 1, 'на первой (активной) вкладке — поле «Описание»');
    const description = fields[0]!;
    assert.equal(
      markdownFieldModule.markdownFieldValue(description as unknown as HTMLElement),
      LONG_DESCRIPTION,
      'сохранённое значение показано целиком, без обрезки',
    );
    assert.equal(counterText(description), '900/600', 'счётчик фактической длины');
    assert.equal(lengthHint(description)?.classList.contains('ui-field-length--error'), true);
    assert.equal(
      markText(description),
      'превышен предел — 600 знаков (изменения этого поля не сохранятся, пока длина больше 600)',
      'текст пометки — по ревизии требования 8dae3d86',
    );

    // Меняем ТОЛЬКО название сети: «Применить» доступна (пометка не блокирует).
    const name = networkNameInput(backdrop);
    name.value = 'Сеть 2';
    name.emit('input');
    const apply = footerButton(backdrop, 'Применить');
    assert.equal(apply.disabled, false, '«Применить» доступна при помеченном поле');

    apply.click();
    await wait(0);

    assert.equal(patches.length, 1, 'один PATCH на весь раздел');
    assert.equal(patches[0]!.fields['display_name'], 'Сеть 2');
    assert.equal(patches[0]!.fields['description'], LONG_DESCRIPTION, 'описание уходит как есть');
    assert.equal(store.state.network?.display_name, 'Сеть 2', 'store обновлён ответом сервера');
    // Сервер принял неизменённое длинное описание — раздел пересобран без ошибки.
    assert.equal(
      backdrop.querySelector('.settings-error')?.textContent ?? '',
      '',
      'строки ошибки нет',
    );
  });

  it('«Правила» 7000: пометка-предупреждение, сохранение не блокируется', async () => {
    const patches: NetworkPatch[] = [];
    const backdrop = await openSettings(patches);
    openTab(backdrop, 'Правила');

    const fields = markdownFields(backdrop);
    const conventions = fields[fields.length - 1]!;
    assert.equal(counterText(conventions), '0/6000', 'счётчик рекомендованного предела');

    const view = enterEdit(conventions);
    view.dispatch({
      changes: { from: 0, insert: 'п'.repeat(7000) },
      userEvent: 'input.paste',
    });
    assert.equal(view.state.doc.length, 7000);
    assert.equal(counterText(conventions), '7000/6000');
    assert.equal(
      lengthHint(conventions)?.classList.contains('ui-field-length--warning'),
      true,
      'превышение рекомендованного — предупреждение, не ошибка',
    );
    assert.equal(
      lengthHint(conventions)?.classList.contains('ui-field-length--error'),
      false,
    );
    assert.equal(markText(conventions), 'сверх рекомендуемого объёма — 6000 знаков');

    footerButton(backdrop, 'Применить').click();
    await wait(0);

    assert.equal(patches.length, 1, 'сохранение прошло');
    assert.equal(
      String(patches[0]!.fields['conventions']).length,
      7000,
      'конвенции ушли целиком, без блокировки',
    );
  });

  it('изменённое описание >600: конкретный текст отказа вместо VALIDATION_ERROR', async () => {
    const patches: NetworkPatch[] = [];
    const backdrop = await openSettings(patches);

    // Длинное сохранённое описание правится вниз до 800 — изменение допустимо
    // (удаление разрешено), но 800 всё ещё больше 600: сервер отклонит.
    const description = markdownFields(backdrop)[0]!;
    const view = enterEdit(description);
    view.dispatch({
      changes: { from: 800, to: 900, insert: '' },
      userEvent: 'delete.selection',
    });
    assert.equal(counterText(description), '800/600', 'удаление прошло, пометка осталась');

    footerButton(backdrop, 'Применить').click();
    await wait(0);

    assert.equal(patches.length, 1, 'PATCH отправлен с изменённым значением');
    assert.equal(patches[0]!.fields['description'], 'о'.repeat(800));
    assert.equal(
      backdrop.querySelector('.settings-error')?.textContent ?? '',
      'Описание: не длиннее 600 знаков',
      'конкретная причина вместо общего «Некорректные данные»',
    );
    assert.equal(store.state.network?.description, LONG_DESCRIPTION, 'сервер ничего не изменил');
  });

  it('пометку видит не-владелец: поле read-only, счётчик и пометка на месте', async () => {
    const patches: NetworkPatch[] = [];
    const backdrop = await openSettings(patches, { ownerId: 'u2' });
    const description = markdownFields(backdrop)[0]!;
    assert.equal(counterText(description), '900/600');
    assert.equal(
      lengthHint(description)?.classList.contains('ui-field-length--error'),
      true,
    );
    const name = networkNameInput(backdrop);
    assert.equal(name.disabled, true, 'поле названия только для чтения у не-владельца');
  });
});
