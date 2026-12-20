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
 * КАЖДЫЙ сборщик extras целиком (`insertImageMenuItem`,
 * `insertTemplateMenuItem`, `insertPublicationMenuItem`,
 * `commentThoughtInsertMenuItems`): массив, который продуктовая сборка
 * `markdown-field.ts` разворачивает в меню, проверяется по всей длине, а не по
 * первым элементам. Состав сборщика закреплён ожиданием (`EXTRAS_BUILDERS`):
 * лишний пункт — даже с записью реестра — краснит, пока ожидание не обновлено
 * явно.
 *
 * Самопроверка. Детекторы `registryViolations` и `builderViolations`
 * проверяются на синтетических данных (снятый `actionId`, чужой `actionId`,
 * незарегистрированный id, исключение с записью, лишний пункт с записью и без,
 * пропавший пункт, подменённый id) и на матрицах «снятие записи у КАЖДОГО
 * пункта раскладки и у каждого пункта сборщиков extras». Поэтому сторож
 * краснеет и от реальной мутации: снятие записей `comment.bold`,
 * `comment.find`, `comment.save` и каждой из четырёх новых команд вставки, а
 * также лишний пункт в сборщике extras (проверено с откатом в отдельном
 * worktree).
 *
 * Исключение по замечанию верификатора — `comment.split`: тело есть, записи
 * реестра нет, намеренная точка расширения ТП3. Дополнительно сторожа выявил
 * три пункта подменю «Прочие блочные» (`comment.table`, `comment.hr`,
 * `comment.htmlComment`): тела есть, записей реестра нет — это долг, а не
 * точка расширения; перевод в реестр требует решения о сочетаниях и составе
 * палитры и в класс d90a5e64 не входит. Они названы явно, молча выпасть не
 * могут; как только у пункта появится запись, исключение обязано исчезнуть
 * (тест падает на «исключение, но пункт несёт actionId»).
 * Якорь самопроверки: `SELF_SOURCE_ANCHORS` + `selfSourceAnchorsViolations` держат
 * полный текст каждого `it(...)`, `SELF_SOURCE_SKELETON_HASH` + `selfSourceSkeletonViolations` —
 * весь код, фикстуры и чтения источников вне `it`; подмена чтения/источника, no-op
 * помощника, снятие `it`/ассерта — красный (скелет помнит и число `it`); пара
 * взаимных якорных `it` ловит снятие каждого из них, identity `SELF_FILE` (где есть) и
 * `fs.statSync`-сверка — подмену собственного файла копией-фикстурой.
 * Границы самопроверки (точный список; пересчёт — `npm run guard:anchors -- <пакет>`,
 * проверка без записи — `npm run guard:anchors:check -- <пакет>`; свежесть якорей
 * стережёт `guard-anchors-fresh.test.ts`):
 *  1. Снятие якорного блока целиком (`self-source-anchors:start`…`end`) или обоих
 *     якорных `it` при целых константах ловится проверкой свежести якорей
 *     (`npm run guard:anchors:check -- <путь>`; для `guard-*.test.ts` — также
 *     `guard-anchors-fresh.test.ts` и `npm run guard:anchors:check -- <пакет>`),
 *     а в сторожах с позитивами-мета «якорь: … удерживается» — ещё и самим
 *     сторожем (красный логический `it`).
 *  2. Правка теста с полным пересчётом обоих хешей штатным генератором (включая
 *     подмену источника/чтения с пересчётом) — открытая граница, вынесена заказчику
 *     (решение по стандарту `f36a5207`).
 *  3. `fs.statSync`-сверка сравнивает длину, а не содержимое: подмена чтения
 *     собственного файла копией-фикстурой той же длины ею не ловится.
 *  4. Только `guard-attachment-path-boundary`: правило проверяет присутствие вызова
 *     `resolveStoredAttachmentPathInside` в теле функции, а не в каждой ветке —
 *     снятие одного из двух вызовов в `resolveBoundedEtnxTargetPath`
 *     (`export-service.ts`) остаётся зелёным.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fs from 'node:fs';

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
import {
  selfSourceAnchorHash,
  selfSourceAnchorsViolations,
  selfSourceSkeletonHash,
  selfSourceSkeletonViolations,
} from './guard-helpers.js';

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

/**
 * Сборщик extras меню поля: сам вызов и ОЖИДАЕМЫЙ состав (id в порядке
 * сборки). Длина и порядок — часть контракта: новый пункт, добавленный в
 * сборщик без правки ожидания, краснит сторож (иначе лишний пункт выпадал бы
 * молча — замечание верификатора по кругу 2). Пустой `expected` — сборщик
 * штатно не даёт пункта для этого хоста.
 */
interface ExtrasBuilder {
  readonly name: string;
  build(host: CommentCommandHost): MenuItem[];
  readonly expected: readonly string[];
}

/** Все сборщики extras, которые продуктовая сборка кладёт в меню правки. */
const EXTRAS_BUILDERS: readonly ExtrasBuilder[] = Object.freeze([
  {
    name: 'insertImageMenuItem',
    build: (host) => {
      const item = insertImageMenuItem(host);
      return item === null ? [] : [item];
    },
    expected: ['comment.insertImage'],
  },
  {
    name: 'insertTemplateMenuItem',
    build: (host) => {
      const item = insertTemplateMenuItem(host);
      return item === null ? [] : [item];
    },
    expected: ['comment.insertTemplate'],
  },
  {
    name: 'insertPublicationMenuItem',
    build: (host) => [insertPublicationMenuItem(host)],
    expected: ['comment.insertPublication'],
  },
  {
    name: 'commentThoughtInsertMenuItems',
    // ВЕСЬ массив, не первые два элемента: продуктовая сборка
    // (`markdown-field.ts`, contextmenu) разворачивает его целиком, поэтому
    // третий/четвёртый пункт обязан попадать под правило.
    build: (host) => [...commentThoughtInsertMenuItems(host)],
    expected: ['comment.insertThoughtLink', 'comment.insertThoughtTransclusion'],
  },
]);

/** Пункты раскладки и нарушения её сборки (состав и записи — отдельно). */
function layoutEntries(host: CommentCommandHost): { entries: MenuEntry[]; problems: string[] } {
  const ids = layoutCommandIds(COMMENT_MENU_LAYOUT);
  const items = leafItems(buildCommentMenuItems(host));
  const problems: string[] = [];
  if (items.length !== ids.length) {
    problems.push(
      `раскладка: собрано ${items.length} пунктов вместо ${ids.length} — раскладка и сборка разошлись`,
    );
  }
  const entries = ids
    .slice(0, Math.min(ids.length, items.length))
    .map((id, index) => ({ id, item: items[index] as MenuItem }));
  for (const extra of items.slice(ids.length)) {
    problems.push(`раскладка: непокрытый пункт «${extra.label}» — сборка дала лишний пункт`);
  }
  return { entries, problems };
}

/**
 * Нарушения контракта ОДНОГО сборщика extras: состав (длина и порядок id) и
 * записи реестра у каждого пункта, включая лишние. Возвращает текст на каждый
 * нарушитель; пустой массив — контракт соблюдён.
 */
function builderViolations(
  builder: ExtrasBuilder,
  host: CommentCommandHost,
): string[] {
  const problems: string[] = [];
  const items = builder.build(host);
  if (items.length !== builder.expected.length) {
    problems.push(
      `${builder.name}: собрано ${items.length} пунктов, ожидалось ${builder.expected.length} (${builder.expected.join(', ')})`,
    );
  }
  for (let index = 0; index < Math.min(items.length, builder.expected.length); index += 1) {
    const item = items[index] as MenuItem;
    const expectedId = builder.expected[index] as string;
    if (item.actionId === undefined) {
      problems.push(
        `${builder.name}[${index}]: пункт «${item.label}» без actionId — ожидалась запись ${expectedId}`,
      );
      continue;
    }
    problems.push(
      ...registryViolations([{ id: expectedId, item }], new Map()).map(
        (problem) => `${builder.name}[${index}]: ${problem}`,
      ),
    );
  }
  for (let index = builder.expected.length; index < items.length; index += 1) {
    const item = items[index] as MenuItem;
    problems.push(
      `${builder.name}[${index}]: непокрытый пункт «${item.label}» — состав сборщика расширен без явного ожидания`,
    );
  }
  return problems;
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
  it('весь боевой состав меню проходит контракт (раскладка и все сборщики extras)', () => {
    const host = guardHost();
    const layout = layoutEntries(host);
    const problems = [
      ...layout.problems,
      ...registryViolations(layout.entries, EXCEPTIONS),
      // Каждый сборщик — ЦЕЛИКОМ: продуктовая сборка (`markdown-field.ts`)
      // разворачивает массивы extras, поэтому лишний пункт обязан краснить.
      ...EXTRAS_BUILDERS.flatMap((builder) => builderViolations(builder, host)),
    ];
    assert.deepEqual(problems, [], 'нарушений контракта нет');

    // Пять пунктов вставки обязаны быть В СОСТАВЕ: иначе сторож проверял бы
    // пустоту, если сборщик extras перестал отдавать пункт.
    const insertIds = new Set(
      EXTRAS_BUILDERS.flatMap((builder) => builder.build(host))
        .map((item) => item.actionId)
        .filter((id): id is string => id !== undefined && id.startsWith('comment.insert')),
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
    // 6. Матрица «снятие записи у КАЖДОГО пункта раскладки, кроме исключений».
    const layout = layoutEntries(guardHost());
    for (const mutated of strip(layout.entries)) {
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

    // 7. Матрица «снятие записи у КАЖДОГО пункта сборщиков extras»: правило
    // смотрит на весь массив, а не на первые два элемента.
    for (const builder of EXTRAS_BUILDERS) {
      const host = guardHost();
      const items = builder.build(host);
      assert.equal(items.length, builder.expected.length, `${builder.name}: базовый состав полон`);
      for (let index = 0; index < items.length; index += 1) {
        const stripped = items.map((item, itemIndex) =>
          itemIndex === index ? { ...item, actionId: undefined } : item,
        );
        const problems = builderViolations({ ...builder, build: () => stripped }, host);
        assert.equal(problems.length, 1, `${builder.name}[${index}]: ровно одно нарушение`);
        assert.match(problems[0] ?? '', /без actionId/u, `${builder.name}[${index}]: снятая запись`);
      }
    }

    // 8. Состав сборщика extras — часть контракта: лишний пункт (с записью и
    // без) и пропавший пункт краснят, ожидание нельзя расширить молча.
    const host = guardHost();
    const linkItem = (): MenuItem => ({
      label: 'Ссылка на мысль',
      onClick: () => undefined,
      actionId: 'comment.insertThoughtLink',
    });
    const transclusionItem = (): MenuItem => ({
      label: 'Трансклюзия',
      onClick: () => undefined,
      actionId: 'comment.insertThoughtTransclusion',
    });
    const synthetic = (items: MenuItem[]): ExtrasBuilder => ({
      name: 'synthetic',
      build: () => items,
      expected: ['comment.insertThoughtLink', 'comment.insertThoughtTransclusion'],
    });

    // Лишний пункт без записи: длина + непокрытый пункт.
    const thirdWithoutRecord = builderViolations(
      synthetic([linkItem(), transclusionItem(), plain()]),
      host,
    );
    assert.equal(thirdWithoutRecord.length, 2, 'третий пункт без записи: два нарушения');
    assert.match(thirdWithoutRecord[0] ?? '', /собрано 3 пунктов, ожидалось 2/u);
    assert.match(thirdWithoutRecord[1] ?? '', /непокрытый пункт «Пункт»/u);

    // Лишний пункт С записью реестра: состав всё равно расширен молча — красный.
    const thirdWithRecord = builderViolations(
      synthetic([
        linkItem(),
        transclusionItem(),
        { label: 'Публикация', onClick: () => undefined, actionId: 'comment.insertPublication' },
      ]),
      host,
    );
    assert.equal(thirdWithRecord.length, 2, 'третий пункт с записью: состав закреплён явно');
    assert.match(thirdWithRecord[1] ?? '', /непокрытый пункт «Публикация»/u);

    // Пропавший пункт: длина сборки не совпала с ожиданием.
    const missing = builderViolations(synthetic([linkItem()]), host);
    assert.equal(missing.length, 1, 'пропавший пункт: одно нарушение длины');
    assert.match(missing[0] ?? '', /собрано 1 пунктов, ожидалось 2/u);

    // Подменённый actionId у пункта сборщика — нарушение записи с адресом места.
    const wrongId = builderViolations(
      synthetic([{ ...linkItem(), actionId: 'comment.insertPublication' }, transclusionItem()]),
      host,
    );
    assert.equal(wrongId.length, 1, 'подменённый actionId: одно нарушение');
    assert.match(wrongId[0] ?? '', /synthetic\[0\]:.*не совпадает с командой пункта/u);
  });
});

/* self-source-anchors:start */
/**
 * Якорь самопроверки: полный текст каждого верхнеуровневого `it(...)` этого
 * файла удержан по хешу, а весь остальной код, фикстуры и чтения источников —
 * хешем скелета (файл без блока якорей, комментариев и `it`). Снятие `it`,
 * изменение ассерта, no-op помощника или подмена чтения/источника — красный;
 * пара взаимных якорных `it` ловит снятие каждого из них и подмену собственного
 * чтения; границы самопроверки — точный список 1–4 в шапке файла, пересчёт —
 * `npm run guard:anchors -- <пакет>`; свежесть якорей стережёт
 * `guard-anchors-fresh.test.ts`.
 */
const SELF_SOURCE_SKELETON_HASH = 'f23415efd18ae7af';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'весь боевой состав меню проходит контракт (раскладка и все сборщики extras)', hash: 'ac99a8545db806c8' },
  { name: 'исключения честные: команда в раскладке, записи реестра нет', hash: '2bc79c859c635b6f' },
  { name: 'самопроверка детектора: снятый, чужой и незарегистрированный actionId краснят', hash: '6bd06a79aeb9ee4d' },
  { name: 'якорь самопроверки: тексты it не сокращены (прямой)', hash: '20a7fb8741d0850c' },
  { name: 'якорь самопроверки: тексты it не сокращены (взаимный)', hash: '9af619796dab2b86' },
];

describe('якорь самопроверки: тексты it не сокращены', () => {
  it('якорь самопроверки: тексты it не сокращены (прямой)', () => {
    const source = fs.readFileSync(new URL(import.meta.url), 'utf8');
    assert.equal(
      fs.statSync(new URL(import.meta.url)).size,
      Buffer.byteLength(source, 'utf8'),
      'чтение сторожа не совпадает с реальным размером файла',
    );
    const skeletonFound = selfSourceSkeletonViolations(source, SELF_SOURCE_SKELETON_HASH);
    assert.deepEqual(skeletonFound, [], skeletonFound.join('\n'));
    assert.equal(
      selfSourceSkeletonViolations('const x = 1;', 'broken').length,
      1,
      'фикстура скелета: несовпавший якорь — красный',
    );
    assert.equal(
      selfSourceSkeletonViolations('const x = 1;', selfSourceSkeletonHash('const x = 1;')).length,
      0,
      'фикстура скелета: совпавший якорь — чисто',
    );
    const found = selfSourceAnchorsViolations(source, SELF_SOURCE_ANCHORS);
    assert.deepEqual(found, [], found.join('\n'));
    const probe = 'it("x", () => { assert.ok(true); })';
    assert.equal(
      selfSourceAnchorsViolations(probe, [{ name: 'x', hash: selfSourceAnchorHash(probe) }]).length,
      0,
      'фикстура якоря: совпадающий текст — чисто',
    );
    assert.equal(
      selfSourceAnchorsViolations(probe, [{ name: 'x', hash: 'broken' }]).length,
      1,
      'фикстура якоря: изменённый текст — красный',
    );
  });

  it('якорь самопроверки: тексты it не сокращены (взаимный)', () => {
    const source = fs.readFileSync(new URL(import.meta.url), 'utf8');
    assert.equal(
      fs.statSync(new URL(import.meta.url)).size,
      Buffer.byteLength(source, 'utf8'),
      'чтение сторожа не совпадает с реальным размером файла',
    );
    const skeletonFound = selfSourceSkeletonViolations(source, SELF_SOURCE_SKELETON_HASH);
    assert.deepEqual(skeletonFound, [], skeletonFound.join('\n'));
    const found = selfSourceAnchorsViolations(source, SELF_SOURCE_ANCHORS);
    assert.deepEqual(found, [], found.join('\n'));
  });
});
/* self-source-anchors:end */
