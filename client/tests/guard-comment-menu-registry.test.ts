/**
 * Сторож реестра команд контекстного меню поля комментария (ошибка d90a5e64,
 * доработка по замечаниям верификатора).
 *
 * Правило: каждый пункт меню поля комментария — запись реестра действий области
 * `comment-field`; пункт несёт `actionId` своей команды, действие
 * зарегистрировано и имеет ту же область. Пункт без записи допустим только как
 * ЯВНОЕ исключение с комментарием в карте `EXCEPTIONS` — тогда исключение
 * обязано оставаться честным: записи реестра нет, `actionId` у пункта нет.
 *
 * Почему сторож, а не поимённые проверки. Тесты `comment-publication-insert`,
 * `comment-thought-insert`, `markdown-field-comment-gestures` проверяют пять
 * пунктов вставки по именам: новый пункт меню без `actionId` выпадал бы из них
 * молча. Сторож обходит ВСЮ раскладку `COMMENT_MENU_LAYOUT` (включая подменю) и
 * сборщики extras (`insertImageMenuItem`, `insertTemplateMenuItem`,
 * `insertPublicationMenuItem`, `commentThoughtInsertMenuItems`) и требует
 * запись от каждого пункта.
 *
 * Самопроверка. Детектор `registryViolations` проверяется на синтетических
 * данных (снятый `actionId`, чужой `actionId`, незарегистрированный id,
 * исключение с записью) и на матрице «снятие записи у КАЖДОГО реального
 * пункта»: снятие `actionId` у любого пункта, кроме исключений, обязано дать
 * ровно одно нарушение. Поэтому сторож краснеет и от реальной мутации реестра
 * (проверено снятием записей `comment.bold`, `comment.find`, `comment.copy` и
 * каждой из четырёх новых команд вставки с откатом).
 *
 * Исключение по замечанию верификатора — `comment.split`: тело есть, записи
 * реестра нет, намеренная точка расширения ТП3. Дополнительно сторожа выявил
 * три пункта подменю «Прочие блочные» (`comment.table`, `comment.hr`,
 * `comment.htmlComment`): тела есть, записей реестра нет — это долг, а не
 * точка расширения; перевод в реестр требует решения о сочетаниях и составе
 * палитры и в класс d90a5e64 не входит. Они названы явно, молча выпасть не
 * могут; как только у пункта появится запись, исключение обязано исчезнуть
 * (тест падает на «исключение, но пункт несёт actionId»).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

/** DOM-шим, достаточный импорту поля комментария и сборке пунктов меню. */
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
  };
  (globalThis as any).document = doc;
  (ShimElement.prototype as any).ownerDocument = doc;
  const win = ((globalThis as any).window ??= {}) as Record<string, unknown>;
  win['document'] = doc;
  win['getSelection'] = () => null;
  win['etn'] = { ui: { getState: async () => null, setState: async () => undefined } };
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
store.update({ networkId: 'net-1' });

const { COMMENT_ACTION_SCOPE, UI_KEYMAP_ACTION_DEFS, getAction } = await import(
  '../src/renderer/lib/action-registry.js'
);
const { COMMENT_MENU_LAYOUT, buildCommentMenuItems } = await import(
  '../src/renderer/editor/comment-commands.js'
);
const { insertImageMenuItem, insertTemplateMenuItem } = await import(
  '../src/renderer/editor/markdown-field.js'
);
const { insertPublicationMenuItem } = await import(
  '../src/renderer/editor/comment-publication-insert.js'
);
const { commentThoughtInsertMenuItems } = await import(
  '../src/renderer/editor/comment-thought-insert.js'
);
import type { MenuItem } from '../src/renderer/lib/menu.js';
import type { CommentCommandHost } from '../src/renderer/editor/comment-commands.js';

/**
 * Явные исключения: id команды → почему пункт живёт без записи реестра.
 * Карта обязана сокращаться: запись появилась — исключение удаляется (тест
 * ловит «исключение, но пункт несёт actionId»).
 */
const EXCEPTIONS: ReadonlyMap<string, string> = new Map([
  [
    'comment.split',
    'ТП3: тело есть, записи реестра нет — намеренная точка расширения (замечание верификатора d90a5e64)',
  ],
  [
    'comment.table',
    'Долг: тело есть, записи реестра нет; пункт подменю «Прочие блочные». Перевод в реестр — отдельное решение о сочетаниях и палитре',
  ],
  [
    'comment.hr',
    'Долг: тело есть, записи реестра нет; пункт подменю «Прочие блочные». Перевод в реестр — отдельное решение о сочетаниях и палитре',
  ],
  [
    'comment.htmlComment',
    'Долг: тело есть, записи реестра нет; пункт подменю «Прочие блочные». Перевод в реестр — отдельное решение о сочетаниях и палитре',
  ],
]);

/** Хост, при котором собираются ВСЕ пять пунктов вставки. */
function guardHost(): CommentCommandHost {
  return {
    getEditor: () => null,
    root: new ShimElement('div') as unknown as HTMLElement,
    getCommentOwner: () => ({ ownerType: 'thought', ownerId: 'owner-1' }),
    getAttachmentsOwner: () => ({ ownerType: 'thought', ownerId: 'owner-1' }),
    getInsertTemplate: () => 'Шаблон комментария',
  };
}

/** Команды раскладки в порядке обхода (подменю раскрываются на месте). */
function layoutCommandIds(nodes: readonly any[], out: string[] = []): string[] {
  for (const node of nodes) {
    if (node.kind === 'separator') continue;
    if (node.kind === 'submenu') layoutCommandIds(node.items, out);
    else out.push(node.id as string);
  }
  return out;
}

/** Листовые пункты собранного меню в порядке обхода (подменю раскрываются). */
function leafItems(items: readonly MenuItem[], out: MenuItem[] = []): MenuItem[] {
  for (const item of items) {
    if (item.submenu !== undefined) leafItems(item.submenu, out);
    else if (item.label !== '—' && typeof item.onClick === 'function') out.push(item);
  }
  return out;
}

/** Запись пункта меню: id команды и собранный пункт. */
interface MenuEntry {
  id: string;
  item: MenuItem;
}

/** Все пункты меню поля: раскладка (с подменю) и extras. */
function allMenuEntries(host: CommentCommandHost): MenuEntry[] {
  const ids = layoutCommandIds(COMMENT_MENU_LAYOUT);
  const items = leafItems(buildCommentMenuItems(host));
  assert.equal(
    items.length,
    ids.length,
    'каждый узел раскладки даёт ровно один пункт: раскладка и сборка не разошлись',
  );
  const entries: MenuEntry[] = ids.map((id, index) => ({ id, item: items[index] as MenuItem }));
  const image = insertImageMenuItem(host);
  if (image !== null) entries.push({ id: 'comment.insertImage', item: image });
  const template = insertTemplateMenuItem(host);
  if (template !== null) entries.push({ id: 'comment.insertTemplate', item: template });
  entries.push({ id: 'comment.insertPublication', item: insertPublicationMenuItem(host) });
  const [link, transclusion] = commentThoughtInsertMenuItems(host);
  entries.push(
    { id: 'comment.insertThoughtLink', item: link as MenuItem },
    { id: 'comment.insertThoughtTransclusion', item: transclusion as MenuItem },
  );
  return entries;
}

/**
 * Нарушения контракта «пункт ↔ запись реестра». Возвращает текст на каждый
 * нарушитель; пустой массив — контракт соблюдён. Функция — предмет
 * самопроверки: синтетические и мутированные входы обязаны её краснить.
 */
function registryViolations(
  entries: readonly MenuEntry[],
  exceptions: ReadonlyMap<string, string>,
): string[] {
  const problems: string[] = [];
  for (const { id, item } of entries) {
    if (exceptions.has(id)) {
      if (item.actionId !== undefined) {
        problems.push(`${id}: исключение, но пункт несёт actionId — исключение устарело`);
      }
      continue;
    }
    if (item.actionId === undefined) {
      problems.push(`${id}: пункт меню без actionId — команда не адресует запись реестра`);
      continue;
    }
    if (item.actionId !== id) {
      problems.push(`${id}: actionId «${item.actionId}» не совпадает с командой пункта`);
      continue;
    }
    const action = getAction(item.actionId);
    if (action === undefined) {
      problems.push(`${id}: actionId не зарегистрирован в реестре действий`);
      continue;
    }
    if (action.scope !== COMMENT_ACTION_SCOPE) {
      problems.push(`${id}: область «${action.scope}» вместо «${COMMENT_ACTION_SCOPE}»`);
    }
  }
  return problems;
}

describe('сторож: пункты меню поля комментария — записи реестра comment-field', () => {
  it('весь боевой состав меню проходит контракт (раскладка + пять пунктов вставки)', () => {
    const entries = allMenuEntries(guardHost());
    assert.deepEqual(registryViolations(entries, EXCEPTIONS), [], 'нарушений контракта нет');

    // Пять пунктов вставки обязаны быть В СОСТАВЕ: иначе сторож проверял бы
    // пустоту, если сборщик extras перестал отдавать пункт.
    const insertIds = new Set(
      entries.map((entry) => entry.id).filter((id) => id.startsWith('comment.insert')),
    );
    assert.deepEqual(
      [...insertIds].sort(),
      [
        'comment.insertImage',
        'comment.insertPublication',
        'comment.insertTemplate',
        'comment.insertThoughtLink',
        'comment.insertThoughtTransclusion',
      ],
      'все пять пунктов вставки собраны и покрыты сторожем',
    );
  });

  it('исключения честные: команда в раскладке, записи реестра нет', () => {
    const layoutIds = new Set(layoutCommandIds(COMMENT_MENU_LAYOUT));
    for (const [id, reason] of EXCEPTIONS) {
      assert.equal(layoutIds.has(id), true, `исключение ${id}: команда есть в COMMENT_MENU_LAYOUT`);
      assert.equal(getAction(id), undefined, `исключение ${id}: записи реестра нет`);
      assert.ok(reason.trim().length >= 20, `исключение ${id}: причина описана, а не помечена`);
    }
  });

  it('самопроверка детектора: снятый, чужой и незарегистрированный actionId краснят', () => {
    const plain = (): MenuItem => ({ label: 'Пункт', onClick: () => undefined });
    const strip = (entries: readonly MenuEntry[]): MenuEntry[] =>
      entries.map(({ id, item }) => ({ id, item: { ...item, actionId: undefined } }));

    // 1. Пункт без actionId.
    assert.deepEqual(
      registryViolations([{ id: 'comment.bold', item: plain() }], EXCEPTIONS),
      ['comment.bold: пункт меню без actionId — команда не адресует запись реестра'],
    );
    // 2. id зарегистрирован, но его область не comment-field (записи каркаса
    // интерфейса регистрируются при загрузке модуля — берём реальную чужую).
    const foreign = UI_KEYMAP_ACTION_DEFS[0] as (typeof UI_KEYMAP_ACTION_DEFS)[number];
    assert.notEqual(foreign.scope, COMMENT_ACTION_SCOPE, 'для пробы нужна чужая область');
    assert.match(
      registryViolations(
        [{ id: foreign.id, item: { ...plain(), actionId: foreign.id } }],
        EXCEPTIONS,
      )[0] ?? '',
      /вместо «comment-field»/u,
    );
    // 2б. actionId не совпадает с id команды пункта.
    assert.match(
      registryViolations(
        [{ id: 'comment.bold', item: { ...plain(), actionId: 'editor.link' } }],
        EXCEPTIONS,
      )[0] ?? '',
      /не совпадает с командой пункта/u,
    );
    // 3. Незарегистрированный actionId.
    assert.match(
      registryViolations(
        [{ id: 'comment.ghost', item: { ...plain(), actionId: 'comment.ghost' } }],
        EXCEPTIONS,
      )[0] ?? '',
      /не зарегистрирован/u,
    );
    // 4. Исключение без записи — законно.
    assert.deepEqual(
      registryViolations([{ id: 'comment.split', item: plain() }], EXCEPTIONS),
      [],
      'пункт-исключение без actionId допустим',
    );
    // 5. Исключение с записью — устаревшее исключение, красный.
    assert.deepEqual(
      registryViolations(
        [{ id: 'comment.split', item: { ...plain(), actionId: 'comment.split' } }],
        EXCEPTIONS,
      ),
      ['comment.split: исключение, но пункт несёт actionId — исключение устарело'],
    );
    // 6. Матрица «снятие записи у КАЖДОГО реального пункта, кроме исключений».
    const entries = allMenuEntries(guardHost());
    for (const mutated of strip(entries)) {
      const problems = registryViolations([mutated], EXCEPTIONS);
      if (EXCEPTIONS.has(mutated.id)) {
        assert.deepEqual(problems, [], `${mutated.id}: исключение без actionId остаётся зелёным`);
      } else {
        assert.deepEqual(
          problems,
          [`${mutated.id}: пункт меню без actionId — команда не адресует запись реестра`],
          `${mutated.id}: снятие записи краснит ровно одним нарушением`,
        );
      }
    }
  });
});
