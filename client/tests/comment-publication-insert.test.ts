/**
 * Команда «Вставить ссылку на публикацию…» поля комментария (ошибка d90a5e64).
 *
 * До работы пункт меню жил замыканием в `markdown-field.ts` и записи реестра не
 * имел. Проверяются: конструкция ссылки, маршрут «реестр → команда → порт →
 * каретка», отмена диалога, прежнее молчаливое поведение ошибок и пункт меню с
 * `actionId` и колонкой действующего сочетания (общий словарь `lib/menu.ts`).
 * Сеть и диалог подменяются портом `setCommentPublicationInsertPort`.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';

const NET = '11111111-2222-3333-4444-555555555555';
const PUB = '33333333-3333-4333-8333-333333333333';

function shimDom(): void {
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).Node = ShimElement;
  const body = new ShimElement('body');
  const doc = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    documentElement: new ShimElement('html'),
    head: new ShimElement('head'),
    body,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => undefined,
    querySelector: () => null,
    querySelectorAll: () => [],
    activeElement: null,
  };
  (globalThis as any).document = doc;
  (ShimElement.prototype as any).ownerDocument = doc;
  const win = ((globalThis as any).window ??= {}) as Record<string, unknown>;
  win['document'] = doc;
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.innerWidth = 1200;
  win.innerHeight = 800;
  win.dispatchEvent = () => undefined;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
  win.requestAnimationFrame = () => 1;
  win.cancelAnimationFrame = () => undefined;
  win.getComputedStyle = () => ({ getPropertyValue: () => '' });
}

shimDom();

const { store } = await import('../src/renderer/state.js');
store.update({ networkId: NET } as never);

const {
  INSERT_PUBLICATION_COMMAND,
  insertPublicationMenuItem,
  publicationLinkRef,
  runCommentPublicationInsert,
  setCommentPublicationInsertPort,
} = await import('../src/renderer/editor/comment-publication-insert.js');
const { enterCommentEdit, hasCommentCommandRunner, runCommentCommand } = await import(
  '../src/renderer/editor/comment-commands.js'
);

/** Редактор-стаб: собирает вставленное в каретку. */
function fakeEditor(): { editor: any; inserted: string[] } {
  const inserted: string[] = [];
  return {
    inserted,
    editor: {
      dom: new ShimElement('div'),
      insertAtCaret: (text: string) => inserted.push(text),
    },
  };
}

function ctxFor(editor: any): any {
  return { editor, root: new ShimElement('div'), getCommentOwner: () => null };
}

describe('ссылка на публикацию', () => {
  it('форма ref — [[#pub:<id>|<заголовок>]]', () => {
    assert.equal(publicationLinkRef(PUB, 'Заголовок'), `[[#pub:${PUB}|Заголовок]]`);
  });
});

describe('команда реестра «Вставить ссылку на публикацию…» (ошибка d90a5e64)', () => {
  it('тело команды спрашивает диалог и вставляет ссылку в каретку', async () => {
    const { editor, inserted } = fakeEditor();
    const calls: Array<{ networkId: string; id: string }> = [];
    setCommentPublicationInsertPort({
      pick: async (networkId) => {
        assert.equal(networkId, NET, 'диалог получил сеть поля');
        return PUB;
      },
      publicationTitle: async (networkId, id) => {
        calls.push({ networkId, id });
        return 'Заголовок публикации';
      },
    });
    try {
      await runCommentPublicationInsert(ctxFor(editor));
      assert.deepEqual(calls, [{ networkId: NET, id: PUB }], 'заголовок спрошен по выбранному id');
      assert.deepEqual(
        inserted,
        [`[[#pub:${PUB}|Заголовок публикации]]`],
        'ссылка вставлена в каретку',
      );
    } finally {
      setCommentPublicationInsertPort(null);
    }
  });

  it('каретка во вложенном редакторе — ссылка идёт в его документ (ошибка f37ae845)', async () => {
    const { editor, inserted } = fakeEditor();
    const nested: string[] = [];
    const ctx: any = ctxFor(editor);
    ctx.getActiveInsertEditor = () => ({ insert: (text: string) => nested.push(text) });
    setCommentPublicationInsertPort({
      pick: async () => PUB,
      publicationTitle: async () => 'Публикация',
    });
    try {
      await runCommentPublicationInsert(ctx);
      assert.deepEqual(nested, [`[[#pub:${PUB}|Публикация]]`], 'ссылка вставлена во вложенный блок');
      assert.deepEqual(inserted, [], 'внешнее поле не тронуто');
    } finally {
      setCommentPublicationInsertPort(null);
    }
  });

  it('цель вставки захватывается синхронно, до открытия диалога', async () => {
    const { editor, inserted } = fakeEditor();
    let targetQueried = false;
    const nested: string[] = [];
    const ctx: any = ctxFor(editor);
    ctx.getActiveInsertEditor = () => {
      targetQueried = true;
      return { insert: (text: string) => nested.push(text) };
    };
    setCommentPublicationInsertPort({
      pick: async () => {
        assert.equal(targetQueried, true, 'цель спрошена до диалога (фокус ещё во вложенном)');
        return PUB;
      },
      publicationTitle: async () => 'Публикация',
    });
    try {
      await runCommentPublicationInsert(ctx);
      assert.deepEqual(nested, [`[[#pub:${PUB}|Публикация]]`]);
      assert.deepEqual(inserted, []);
    } finally {
      setCommentPublicationInsertPort(null);
    }
  });

  it('отмена диалога ничего не вставляет', async () => {
    const { editor, inserted } = fakeEditor();
    setCommentPublicationInsertPort({
      pick: async () => null,
      publicationTitle: async () => {
        throw new Error('заголовок не должен спрашиваться');
      },
    });
    try {
      await runCommentPublicationInsert(ctxFor(editor));
      assert.deepEqual(inserted, [], 'отмена — текст не менялся');
    } finally {
      setCommentPublicationInsertPort(null);
    }
  });

  it('ошибка диалога/сети глушится — прежнее поведение пункта меню', async () => {
    const { editor, inserted } = fakeEditor();
    setCommentPublicationInsertPort({
      pick: async () => {
        throw new Error('нет сети');
      },
      publicationTitle: async () => 'не важно',
    });
    try {
      await runCommentPublicationInsert(ctxFor(editor));
      assert.deepEqual(inserted, [], 'ошибка не выброшена и ничего не вставлено');
    } finally {
      setCommentPublicationInsertPort(null);
    }
  });

  it('исполнение через runCommentCommand идёт зарегистрированным телом', async () => {
    assert.equal(hasCommentCommandRunner(INSERT_PUBLICATION_COMMAND), true, 'тело зарегистрировано');
    const { editor, inserted } = fakeEditor();
    setCommentPublicationInsertPort({
      pick: async () => PUB,
      publicationTitle: async () => 'Публикация',
    });
    try {
      const handled = runCommentCommand(INSERT_PUBLICATION_COMMAND, {
        getEditor: () => editor,
        root: new ShimElement('div') as unknown as HTMLElement,
      });
      assert.equal(handled, true, 'команда реестра обработана');
      await new Promise((resolve) => setTimeout(resolve, 0));
      assert.deepEqual(inserted, [`[[#pub:${PUB}|Публикация]]`], 'ссылка ушла в каретку');
    } finally {
      setCommentPublicationInsertPort(null);
    }
  });
});

describe('пункт меню «Вставить ссылку на публикацию…»', () => {
  it('несёт actionId и колонку сочетания Ctrl+Alt+Shift+P', async () => {
    const { chordLabelInternals } = await import('../src/renderer/lib/chord-label.js');
    const { closeMenu, showMenuAt } = await import('../src/renderer/lib/menu.js');
    const host = {
      getEditor: () => null,
      root: new ShimElement('div') as unknown as HTMLElement,
    };
    chordLabelInternals.setPlatform('win32');
    const leave = enterCommentEdit(host);
    try {
      const item = insertPublicationMenuItem(host);
      assert.equal(item.actionId, INSERT_PUBLICATION_COMMAND, 'пункт адресует действие реестра');

      showMenuAt(10, 10, [item]);
      const body = (globalThis as any).document.body as ShimElement;
      const root = body.children[body.children.length - 1] as ShimElement;
      const row = root.children.find((child) => child.classList.contains('menu-item'));
      assert.ok(row !== undefined, 'строка меню построена');
      assert.equal(
        row.dataset['actionId'],
        INSERT_PUBLICATION_COMMAND,
        'id действия — в разметке строки',
      );
      const chord = row.children.find((child) => child.classList.contains('menu-item-chord'));
      assert.equal(chord?.textContent, 'Ctrl+Alt+Shift+P', 'колонка показывает сочетание');
    } finally {
      closeMenu();
      leave();
    }
  });
});
