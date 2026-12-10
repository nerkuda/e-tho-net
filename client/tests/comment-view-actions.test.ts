/**
 * Юнит-тесты действий над выделением в ПРОСМОТРЕ комментария (0.17.2, задача
 * `c410ab3c`): `editor/comment-view-actions.ts` и меню
 * `buildCommentViewMenuItems`.
 *
 * Проверяются:
 *  - состав меню просмотра: порядок (три команды создания в относительном
 *    порядке меню правки, затем копирование), пункты, отсутствие
 *    форматирования/вырезания/вставки, недоступность по множеству `disabled`,
 *    отсутствие `actionId` (сочетания действуют только в правке);
 *  - гейт записи меню просмотра (`commentViewMenuDisabled`): чужой захват и
 *    отсутствие порта записи закрывают ровно три команды создания, копирование
 *    остаётся; состояние команд по снимку (раздел/единицы разбора);
 *  - переиспользование тел команд правки через «снимок выделения просмотра»:
 *    копирование сырого среза и развёртки, ошибка буфера;
 *  - создание мысли тем же `CommentThoughtCreatePort`: короткое/длинное,
 *    список, «из раздела» (заголовок/тело/дедуп/блочный префикс), «разделить
 *    выделение» (две единицы, привязка, конфликт версии), отмена диалога,
 *    родитель-связь, запись `body_md`, привязка к дневниковой записи;
 *  - защита от подмены документа, пока шёл диалог (`onStale`).
 *
 * DOM-shim, как у соседних тестов команд поля; сеть и буфер подменяются
 * портами.
 */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import type { CommentOwnerRef } from '../src/renderer/editor/comment-commands.js';
import type {
  CommentThoughtCreatePort,
  CommentThoughtCreateRequest,
} from '../src/renderer/editor/comment-thought-create.js';
import type {
  ViewBodySaveResult,
  ViewCommentActionOptions,
} from '../src/renderer/editor/comment-view-actions.js';
import { ru } from '../src/renderer/lib/locales/ru.js';

import { ShimElement } from './dom-shim.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

function installShim(): void {
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    documentElement: { style: {} },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    body: new ShimElement('body'),
    querySelector: () => null,
    activeElement: null,
  };
  const win = ((globalThis as any).window ??= {}) as Record<string, unknown>;
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
  win.innerWidth = 1024;
  win.innerHeight = 768;
}

type Commands = typeof import('../src/renderer/editor/comment-commands.js');
type Create = typeof import('../src/renderer/editor/comment-thought-create.js');
type Format = typeof import('../src/renderer/editor/comment-format.js');
type Actions = typeof import('../src/renderer/editor/comment-view-actions.js');

let commands: Commands;
let create: Create;
let format: Format;
let actions: Actions;

const PARENT_ID = '11111111-1111-4111-8111-111111111111';
const NEW_ID = '22222222-2222-4222-8222-222222222222';
const SECOND_ID = '33333333-3333-4333-8333-333333333333';
const LINK_ID = '44444444-4444-4444-8444-444444444444';

/** Две макрозадачи: сети/dialog-цепочки команд завершаются за это время. */
async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** Фейковый порт создания: фиксирует запросы и отдаёт заданные id по очереди. */
function fakePort(overrides: Partial<CommentThoughtCreatePort> = {}) {
  const created: CommentThoughtCreateRequest[] = [];
  const resolved: CommentOwnerRef[] = [];
  const ids = [NEW_ID, SECOND_ID];
  const port: CommentThoughtCreatePort = {
    resolveParent: async (owner) => {
      resolved.push(owner);
      return PARENT_ID;
    },
    create: async (request) => {
      created.push(request);
      return { id: ids[created.length - 1] ?? NEW_ID };
    },
    pick: async () => null,
    thoughtTitle: async () => 'Мысль-родитель',
    candidates: async () => [],
    choose: async () => null,
    ...overrides,
  };
  return { port, created, resolved };
}

/** Кандидат дедупа для подмены `candidates` (форма `DuplicateHit`). */
function hit(id: string, title: string, matchedOn: 'title' | 'synonym' = 'title'): any {
  return {
    id,
    title,
    synonyms: [],
    matched_on: matchedOn,
    type_id: null,
    icon: null,
    icon_kind: 'none',
    fg_color: null,
    bg_color: null,
    font_bold: null,
    font_italic: null,
    font_underline: null,
    font_strike: null,
  };
}

/** Хост действий просмотра с подменённым портом записи тела. */
function viewHost(options: {
  text: string;
  from: number;
  to?: number;
  owner?: CommentOwnerRef;
  writeBodyMd?: (md: string) => Promise<ViewBodySaveResult>;
  currentText?: () => string;
  attachCreatedThought?: (id: string) => void | Promise<void>;
}) {
  const saved: ViewBodySaveResult[] = [];
  const errors: unknown[] = [];
  const clipboardErrors: unknown[] = [];
  const stale: number[] = [];
  const written: string[] = [];
  const config: ViewCommentActionOptions = {
    root: new ShimElement('div') as unknown as HTMLElement,
    snapshot: { text: options.text, from: options.from, to: options.to ?? options.from },
    currentText: options.currentText ?? (() => options.text),
    getCommentOwner: () => options.owner ?? { ownerType: 'thought', ownerId: PARENT_ID },
    getCommentParents: () => null,
    ...(options.attachCreatedThought === undefined
      ? {}
      : { attachCreatedThought: options.attachCreatedThought }),
    writeBodyMd: (md) => {
      written.push(md);
      return options.writeBodyMd === undefined
        ? Promise.resolve({ body_md: md, body_html: `<p>${md}</p>` })
        : options.writeBodyMd(md);
    },
    onSaved: (result) => saved.push(result),
    onError: (error) => errors.push(error),
    onStale: () => stale.push(1),
    onClipboardError: (error) => clipboardErrors.push(error),
    pointAt: () => ({ x: 10, y: 20 }),
  };
  return {
    host: actions.createViewCommentCommandHost(config),
    saved,
    errors,
    clipboardErrors,
    stale,
    written,
  };
}

/** Подмена буфера обмена: пишет в массив и возвращает управление. */
function captureClipboard(written: string[]): void {
  format.setCommentClipboardPort({
    readText: () => Promise.resolve(''),
    writeText: (text) => {
      written.push(text);
      return Promise.resolve();
    },
  });
}

describe('меню ПРОСМОТРА комментария (задача c410ab3c)', () => {
  beforeEach(async () => {
    installShim();
    commands = (await import('../src/renderer/editor/comment-commands.js')) as Commands;
    commands.commentCommandsInternals.reset();
    format = (await import('../src/renderer/editor/comment-format.js')) as Format;
    format.setCommentClipboardPort(null);
    format.setTransclusionTextPort(null);
    format.installCommentFormatCommands();
    create = (await import('../src/renderer/editor/comment-thought-create.js')) as Create;
    create.setCommentThoughtCreatePort(null);
    create.installCommentThoughtCreateCommands();
    actions = (await import('../src/renderer/editor/comment-view-actions.js')) as Actions;
  });

  it('состав и порядок: три команды создания мыслей, копировать, копировать как текст', () => {
    const handlers = {
      'comment.createFromSection': () => undefined,
      'comment.createFromSelection': () => undefined,
      'comment.split': () => undefined,
      'comment.copy': () => undefined,
      'comment.copyAsText': () => undefined,
    };
    const items = commands.buildCommentViewMenuItems(handlers);
    assert.deepEqual(
      items.map((item) => item.label),
      [
        (ru as Record<string, string>)['comment.cmd.createFromSection'],
        (ru as Record<string, string>)['comment.cmd.createFromSelection'],
        (ru as Record<string, string>)['comment.cmd.split'],
        (ru as Record<string, string>)['comment.cmd.copy'],
        (ru as Record<string, string>)['comment.cmd.copyAsText'],
      ],
    );
  });

  it('порядок команд создания — паритет с меню правки над выделением', () => {
    // Относительный порядок трёх команд создания в просмотре совпадает с их
    // порядком в меню правки (COMMENT_MENU_LAYOUT), копирование идёт после.
    const editOrder = commands.COMMENT_MENU_LAYOUT.flatMap((node) =>
      node.kind === 'command' && commands.COMMENT_VIEW_WRITE_COMMANDS.has(node.id) ? [node.id] : [],
    );
    const viewOrder = commands.COMMENT_VIEW_MENU_LAYOUT.filter((id) =>
      commands.COMMENT_VIEW_WRITE_COMMANDS.has(id),
    );
    assert.deepEqual(viewOrder, editOrder);
    assert.deepEqual(editOrder, [
      'comment.createFromSection',
      'comment.createFromSelection',
      'comment.split',
    ]);
  });

  it('в меню просмотра нет форматирования, вырезания, вставки и сохранения', () => {
    const items = commands.buildCommentViewMenuItems({
      'comment.createFromSection': () => undefined,
      'comment.createFromSelection': () => undefined,
      'comment.split': () => undefined,
      'comment.copy': () => undefined,
      'comment.copyAsText': () => undefined,
    });
    const labels = items.map((item) => item.label);
    for (const absent of [
      'comment.cmd.bold',
      'comment.cmd.italic',
      'comment.cmd.cut',
      'comment.cmd.cutAsText',
      'comment.cmd.paste',
      'comment.cmd.save',
      'comment.cmd.cancel',
    ]) {
      assert.ok(
        !labels.includes((ru as Record<string, string>)[absent] ?? ''),
        `пункта «${absent}» в просмотре быть не должно`,
      );
    }
  });

  it('пунктам просмотра actionId не ставится (сочетания действуют в правке)', () => {
    const items = commands.buildCommentViewMenuItems({
      'comment.createFromSection': () => undefined,
      'comment.createFromSelection': () => undefined,
      'comment.split': () => undefined,
      'comment.copy': () => undefined,
      'comment.copyAsText': () => undefined,
    });
    assert.equal(items.length, 5);
    for (const item of items) assert.equal(item.actionId, undefined);
  });

  it('недоступность: нет обработчика или команда помечена disabled', () => {
    const items = commands.buildCommentViewMenuItems(
      { 'comment.copy': () => undefined },
      new Set(['comment.copy']),
    );
    assert.equal(items.length, 5);
    assert.equal(items[0]!.disabled, true, '«из раздела» без обработчика недоступна');
    assert.equal(items[1]!.disabled, true, '«из выделенного» без обработчика недоступна');
    assert.equal(items[2]!.disabled, true, '«разделение» без обработчика недоступно');
    assert.equal(items[3]!.disabled, true, 'копирование помечено недоступным');
    assert.equal(items[4]!.disabled, true, 'развёртка без обработчика недоступна');
  });

  it('гейт записи: чужой захват закрывает три команды создания, копирование остаётся', () => {
    const text = '## Раздел стенда\n\nТекст раздела';
    const from = text.indexOf('Раздел');
    const snapshot = { text, from, to: from + 'Раздел стенда'.length };
    const disabled = commands.commentViewMenuDisabled(snapshot, {
      canWrite: true,
      blocked: true,
    });
    assert.deepEqual(
      [...disabled].sort(),
      ['comment.createFromSection', 'comment.createFromSelection', 'comment.split'],
    );
    assert.ok(!disabled.has('comment.copy'), 'копирование не пишет — остаётся');
    assert.ok(!disabled.has('comment.copyAsText'), 'развёртка не пишет — остаётся');
  });

  it('гейт записи: без порта записи создания недоступны, копирование остаётся', () => {
    const text = '- Один\n- Два';
    const snapshot = { text, from: 0, to: text.length };
    const disabled = commands.commentViewMenuDisabled(snapshot, {
      canWrite: false,
      blocked: false,
    });
    for (const id of commands.COMMENT_VIEW_WRITE_COMMANDS) {
      assert.ok(disabled.has(id), `команда записи «${id}» обязана быть недоступна`);
    }
    assert.ok(!disabled.has('comment.copy'));
    assert.ok(!disabled.has('comment.copyAsText'));
  });

  it('доступность по снимку: раздел включает «из раздела», список — «разделение»', () => {
    // Выделение внутри раздела: «из раздела» и «из выделенного» доступны,
    // «разделение» — нет (одна единица разбора).
    const sectionText = '## Раздел стенда\n\nТекст раздела';
    const sectionFrom = sectionText.indexOf('Раздел');
    const sectionSnapshot = {
      text: sectionText,
      from: sectionFrom,
      to: sectionFrom + 'Раздел стенда'.length,
    };
    const sectionDisabled = commands.commentViewMenuDisabled(sectionSnapshot, {
      canWrite: true,
      blocked: false,
    });
    assert.ok(!sectionDisabled.has('comment.createFromSection'), 'раздел найден');
    assert.ok(!sectionDisabled.has('comment.createFromSelection'), 'выделение непустое');
    assert.ok(sectionDisabled.has('comment.split'), 'единица разбора одна');

    // Выделение списка из двух элементов: «разделение» доступно, «из раздела»
    // недоступно (заголовков раздела нет).
    const listText = '- Один\n- Два';
    const listSnapshot = { text: listText, from: 0, to: listText.length };
    const listDisabled = commands.commentViewMenuDisabled(listSnapshot, {
      canWrite: true,
      blocked: false,
    });
    assert.ok(listDisabled.has('comment.createFromSection'), 'раздела нет');
    assert.ok(!listDisabled.has('comment.createFromSelection'), 'выделение непустое');
    assert.ok(!listDisabled.has('comment.split'), 'две единицы разбора');
  });

  it('копировать берёт сырой markdown-срез выделения', () => {
    const written: string[] = [];
    captureClipboard(written);
    const { host } = viewHost({ text: '# Заголовок\nхвост', from: 2, to: 11 });
    assert.equal(commands.runCommentCommand('comment.copy', host), true);
    assert.deepEqual(written, ['Заголовок']);
  });

  it('копировать как текст пишет срез с развёрнутыми трансклюзиями', async () => {
    const written: string[] = [];
    captureClipboard(written);
    format.setTransclusionTextPort({
      expand: (text) => Promise.resolve(text.replace('![[#x]]', 'СОДЕРЖИМОЕ')),
    });
    const source = 'до ![[#x]] после';
    const { host } = viewHost({ text: source, from: 0, to: source.length });
    assert.equal(commands.runCommentCommand('comment.copyAsText', host), true);
    await flush();
    assert.deepEqual(written, ['до СОДЕРЖИМОЕ после']);
  });

  it('ошибка буфера отдаётся полю (тост), а не теряется', async () => {
    format.setCommentClipboardPort({
      readText: () => Promise.resolve(''),
      writeText: () => Promise.reject(new Error('clipboard denied')),
    });
    const host = viewHost({ text: 'текст', from: 0, to: 4 });
    commands.runCommentCommand('comment.copy', host.host);
    await flush();
    assert.equal(host.clipboardErrors.length, 1);
  });

  it('applyViewChanges применяет правки в порядке документа', () => {
    assert.equal(
      actions.applyViewChanges('abcdef', [
        { from: 4, to: 6, insert: 'EF' },
        { from: 0, to: 1, insert: 'A' },
      ]),
      'AbcdEF',
    );
  });

  it('короткое выделение: новая мысль без тела и ссылка на месте', async () => {
    const { port, created, resolved } = fakePort({
      pick: async () => ({ items: [{ kind: 'new', title: 'Короткая заметка' }] }),
    });
    create.setCommentThoughtCreatePort(port);
    const host = viewHost({ text: 'Короткая заметка', from: 0, to: 'Короткая заметка'.length });
    assert.equal(commands.runCommentCommand('comment.createFromSelection', host.host), true);
    await flush();
    assert.deepEqual(resolved, [{ ownerType: 'thought', ownerId: PARENT_ID }]);
    assert.deepEqual(created, [
      { parentId: PARENT_ID, title: 'Короткая заметка', bodyMd: '' },
    ]);
    assert.deepEqual(host.written, [`[[#${NEW_ID}]]`]);
    assert.deepEqual(host.saved, [{ body_md: `[[#${NEW_ID}]]`, body_html: `<p>[[#${NEW_ID}]]</p>` }]);
    assert.equal(host.errors.length, 0);
  });

  it('длинное выделение: имя из первой строки, тело и трансклюзия', async () => {
    const { port, created } = fakePort({
      pick: async () => ({ items: [{ kind: 'new' }] }),
    });
    create.setCommentThoughtCreatePort(port);
    const text = 'Заголовок стенда\nдлинное тело';
    const host = viewHost({ text, from: 0, to: text.length });
    commands.runCommentCommand('comment.createFromSelection', host.host);
    await flush();
    assert.deepEqual(created, [
      { parentId: PARENT_ID, title: 'Заголовок стенда', bodyMd: 'длинное тело' },
    ]);
    assert.deepEqual(host.written, [`![[#${NEW_ID}]]`]);
  });

  it('список идёт пакетным путём: по ссылке на элемент', async () => {
    const { port, created } = fakePort();
    create.setCommentThoughtCreatePort(port);
    const text = '- Один\n- Два';
    const host = viewHost({ text, from: 0, to: text.length });
    commands.runCommentCommand('comment.createFromSelection', host.host);
    await flush();
    assert.equal(created.length, 2);
    assert.deepEqual(
      created.map((request) => request.title),
      ['Один', 'Два'],
    );
    // Блочная разметка списка сохраняется: маркер остаётся, ссылка — содержимое.
    assert.deepEqual(host.written, [`- [[#${NEW_ID}]]\n- [[#${SECOND_ID}]]`]);
  });

  it('создать мысль из раздела: заголовок и тело раздела, трансклюзия на месте', async () => {
    const { port, created } = fakePort();
    create.setCommentThoughtCreatePort(port);
    const text = '## Раздел стенда\n\nТекст раздела';
    const from = text.indexOf('Раздел');
    const host = viewHost({ text, from, to: from + 'Раздел стенда'.length });
    assert.equal(commands.runCommentCommand('comment.createFromSection', host.host), true);
    await flush();
    assert.deepEqual(created, [
      { parentId: PARENT_ID, title: 'Раздел стенда', bodyMd: 'Текст раздела' },
    ]);
    // Новая мысль с телом → трансклюзия, весь раздел заменён (23c11231).
    assert.deepEqual(host.written, [`![[#${NEW_ID}]]`]);
    assert.equal(host.errors.length, 0);
  });

  it('создать мысль из раздела без тела: ссылка сохраняет блочный префикс заголовка', async () => {
    const { port, created } = fakePort();
    create.setCommentThoughtCreatePort(port);
    const text = '## Только заголовок';
    const from = text.indexOf('Только');
    const host = viewHost({ text, from, to: text.length });
    commands.runCommentCommand('comment.createFromSection', host.host);
    await flush();
    assert.deepEqual(created, [
      { parentId: PARENT_ID, title: 'Только заголовок', bodyMd: '' },
    ]);
    // Без тела → ссылка; блочная разметка единицы сохранена (d4f3d8a0).
    assert.deepEqual(host.written, [`## [[#${NEW_ID}]]`]);
  });

  it('создать мысль из раздела: дедуп — существующая мысль и привязка к записи', async () => {
    const attached: string[] = [];
    const { port, created } = fakePort({
      candidates: async () => [hit(SECOND_ID, 'Раздел стенда')],
      thoughtTitle: async () => 'Раздел стенда',
    });
    create.setCommentThoughtCreatePort(port);
    const text = '## Раздел стенда\n\nТекст раздела';
    const from = text.indexOf('Раздел');
    const host = viewHost({
      text,
      from,
      to: from + 'Раздел стенда'.length,
      attachCreatedThought: (id) => {
        attached.push(id);
      },
    });
    commands.runCommentCommand('comment.createFromSection', host.host);
    await flush();
    assert.deepEqual(created, [], 'существующая мысль не дублируется');
    assert.deepEqual(host.written, [`## [[#${SECOND_ID}]]\n\nТекст раздела`]);
    assert.deepEqual(attached, [SECOND_ID], 'подобранная мысль привязана к записи');
  });

  it('разделить выделение: по ссылке на каждый элемент списка', async () => {
    const attached: string[] = [];
    const { port, created, resolved } = fakePort();
    create.setCommentThoughtCreatePort(port);
    const owner: CommentOwnerRef = { ownerType: 'link', ownerId: LINK_ID };
    const text = '- Альфа\n- Бета';
    const host = viewHost({
      text,
      from: 0,
      to: text.length,
      owner,
      attachCreatedThought: (id) => {
        attached.push(id);
      },
    });
    assert.equal(commands.runCommentCommand('comment.split', host.host), true);
    await flush();
    assert.deepEqual(resolved, [owner], 'родитель — источник комментария-связи');
    assert.deepEqual(
      created.map((request) => request.title),
      ['Альфа', 'Бета'],
    );
    assert.deepEqual(host.written, [`- [[#${NEW_ID}]]\n- [[#${SECOND_ID}]]`]);
    assert.deepEqual(attached, [NEW_ID, SECOND_ID], 'обе мысли привязаны к записи');
  });

  it('разделить выделение: конфликт версии — тост, текст не перезаписан', async () => {
    const { port } = fakePort();
    create.setCommentThoughtCreatePort(port);
    const conflict = Object.assign(new Error('version mismatch'), { code: 'VERSION_CONFLICT' });
    const text = '- Альфа\n- Бета';
    const host = viewHost({
      text,
      from: 0,
      to: text.length,
      writeBodyMd: () => Promise.reject(conflict),
    });
    commands.runCommentCommand('comment.split', host.host);
    await flush();
    assert.deepEqual(host.saved, []);
    assert.deepEqual(host.errors, [conflict]);
  });

  it('отмена диалога не пишет тело и не меняет текст', async () => {
    const { port } = fakePort({ pick: async () => null });
    create.setCommentThoughtCreatePort(port);
    const host = viewHost({ text: 'Короткая', from: 0, to: 8 });
    commands.runCommentCommand('comment.createFromSelection', host.host);
    await flush();
    assert.deepEqual(host.written, []);
    assert.deepEqual(host.saved, []);
  });

  it('родитель-связь: владелец-связь уходит в порт как есть', async () => {
    const { port, resolved } = fakePort({
      pick: async () => ({ items: [{ kind: 'new', title: 'Из связи' }] }),
    });
    create.setCommentThoughtCreatePort(port);
    const owner: CommentOwnerRef = { ownerType: 'link', ownerId: LINK_ID };
    const host = viewHost({ text: 'Из связи', from: 0, to: 8, owner });
    commands.runCommentCommand('comment.createFromSelection', host.host);
    await flush();
    assert.deepEqual(resolved, [owner]);
  });

  it('созданная мысль привязывается к дневниковой записи', async () => {
    const attached: string[] = [];
    const { port } = fakePort({
      pick: async () => ({ items: [{ kind: 'new', title: 'Из записи' }] }),
    });
    create.setCommentThoughtCreatePort(port);
    const host = viewHost({
      text: 'Из записи',
      from: 0,
      to: 9,
      attachCreatedThought: (id) => {
        attached.push(id);
      },
    });
    commands.runCommentCommand('comment.createFromSelection', host.host);
    await flush();
    assert.deepEqual(attached, [NEW_ID]);
  });

  it('VERSION_CONFLICT: тост, текст не перезаписан', async () => {
    const { port } = fakePort({
      pick: async () => ({ items: [{ kind: 'new', title: 'Конфликт' }] }),
    });
    create.setCommentThoughtCreatePort(port);
    const conflict = Object.assign(new Error('version mismatch'), { code: 'VERSION_CONFLICT' });
    const host = viewHost({
      text: 'Конфликт',
      from: 0,
      to: 8,
      writeBodyMd: () => Promise.reject(conflict),
    });
    commands.runCommentCommand('comment.createFromSelection', host.host);
    await flush();
    assert.deepEqual(host.saved, []);
    assert.deepEqual(host.errors, [conflict]);
  });

  it('документ изменился во время диалога — запись отменяется', async () => {
    const { port } = fakePort({
      pick: async () => ({ items: [{ kind: 'new', title: 'Устаревшее' }] }),
    });
    create.setCommentThoughtCreatePort(port);
    const host = viewHost({
      text: 'Старый текст',
      from: 0,
      to: 'Старый текст'.length,
      currentText: () => 'Другой текст',
    });
    commands.runCommentCommand('comment.createFromSelection', host.host);
    await flush();
    assert.equal(host.stale.length, 1);
    assert.deepEqual(host.written, []);
  });
});
