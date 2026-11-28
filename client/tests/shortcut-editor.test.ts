/**
 * Редактор сочетаний клавиш — каркас диалога (задача 5d756190, элемент
 * `2b84929e`, требования c089b880 «группы и строка», e3bfd7a2 «поиск»,
 * 7e3e6b7a «сброс в черновике», 54334971 «клавиатура»).
 *
 * Проверяем контракт библиотечного модуля `lib/shortcut-editor.ts`:
 *   • список строится ТОЛЬКО из реестра действий — каждое действие видно
 *     ровно один раз, «Глобальные» стоят первой группой;
 *   • поиск фильтрует по локализованному названию, пустой результат — заглушка
 *     в прежней области списка (область не схлопывается);
 *   • сброс строки и «Сбросить все» меняют только черновик — слой настроек
 *     (`getKeymapOverrides`) не трогается;
 *   • «Сохранить» отдаёт черновик наружу и закрывает диалог, «Отмена»/закрытие
 *     отбрасывают правки;
 *   • ↓/Enter из поля поиска идут мостом `search-nav` в компонент списка.
 *
 * jsdom в проекте нет — общий DOM-шим (`./dom-shim.js`, конвенция
 * `dialog-dirty-close.test.ts`): диалог открывается на настоящем каркасе
 * `lib/dialog.ts`.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';
import { pressThroughDispatcher } from './key-press.js';

/**
 * Урезанный документ: каркасу диалога нужны `body`/`createElement`, а
 * компоненту списка — `addEventListener`/`removeEventListener` (клик вне
 * списка) и `activeElement` (куда возвращать фокус после перерисовки).
 */
function installShim(): void {
  const html = new ShimElement('html');
  const bodyEl = new ShimElement('body');
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    documentElement: html,
    body: bodyEl,
    activeElement: bodyEl,
    activeElementTracking: true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
  (globalThis as any).window = {
    innerWidth: 1200,
    innerHeight: 800,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
}

installShim();

const { closeDialog } = await import('../src/renderer/lib/dialog.js');
const { t } = await import('../src/renderer/lib/i18n.js');
const keymap = await import('../src/renderer/lib/keymap.js');
const { GLOBAL_ACTION_SCOPE, allActions, defineActions } =
  await import('../src/renderer/lib/action-registry.js');
const { openShortcutEditor } = await import('../src/renderer/lib/shortcut-editor.js');

/**
 * Демонстрационные глобальные записи: в тестовом процессе реестр содержит
 * только действия импортированных модулей, а глобальные регистрирует `app.ts`.
 * Записи идемпотентны, ключи названий — существующие (литералов не заводим).
 */
const GLOBAL_FIXTURES = [
  {
    id: 'shortcutEditorFixture.globalNav',
    titleKey: 'shortcutEditor.record',
    scopeTitleKey: 'action.scope.global',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: ['Ctrl+Alt+F11'],
  },
  {
    id: 'shortcutEditorFixture.globalText',
    titleKey: 'shortcutEditor.resetRow',
    scopeTitleKey: 'action.scope.global',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'text',
    defaultChords: ['Ctrl+Alt+F12'],
  },
] as const;

/** Области в порядке показа: «Глобальные» первой, дальше порядок регистрации. */
function orderedScopes(): string[] {
  const scopes: string[] = [];
  for (const action of allActions()) {
    if (!scopes.includes(action.scope)) scopes.push(action.scope);
  }
  return scopes.includes(GLOBAL_ACTION_SCOPE)
    ? [GLOBAL_ACTION_SCOPE, ...scopes.filter((scope) => scope !== GLOBAL_ACTION_SCOPE)]
    : scopes;
}

/** Ожидаемый порядок строк редактора: группы в порядке показа, внутри — реестр. */
function expectedRowKeys(): string[] {
  return orderedScopes().flatMap((scope) =>
    allActions()
      .filter((action) => action.scope === scope)
      .map((action) => `action:${action.id}`),
  );
}

type RegistryAction = ReturnType<typeof allActions>[number];

function body(): ShimElement {
  return (globalThis as any).document.body as ShimElement;
}

/** Все подложки открытых диалогов: редактор первым, подтверждения последними. */
function backdrops(): ShimElement[] {
  return body().children.filter((c) => c.classList.contains('dialog-backdrop'));
}

/** Полная очистка стека диалогов между сценариями. */
function drainDialogs(): void {
  for (let i = 0; i < 20; i += 1) closeDialog();
}

function editorBackdrop(): ShimElement {
  const all = backdrops();
  assert.equal(all.length, 1, 'редактор сочетаний открыт');
  return all[0]!;
}

function listOf(backdrop: ShimElement): ShimElement {
  const scroll = backdrop.querySelector('.admin-table-wrap');
  assert.ok(scroll !== null, 'область списка есть в теле диалога');
  const list = scroll!.children.find((child) => child.id.startsWith('shortcut-editor-list-'));
  assert.ok(list !== undefined, 'в области списка есть сам список');
  return list!;
}

function rowsOf(backdrop: ShimElement): ShimElement[] {
  return listOf(backdrop).children.filter((child) => child.getAttribute('role') === 'option');
}

function groupsOf(backdrop: ShimElement): ShimElement[] {
  return listOf(backdrop)
    .children.filter((child) => child.getAttribute('role') === 'presentation')
    .filter((node) => (node.getAttribute('data-key') ?? '').startsWith('group:'));
}

function rowOf(backdrop: ShimElement, action: RegistryAction): ShimElement {
  const row = listOf(backdrop).querySelector(`[data-key="action:${action.id}"]`);
  assert.ok(row !== null, `строка действия «${action.id}» есть в списке`);
  return row!;
}

function searchOf(backdrop: ShimElement): ShimElement {
  const input = backdrop
    .querySelectorAll('input')
    .find((node) => node.getAttribute('role') === 'combobox');
  assert.ok(input !== undefined, 'поле поиска — combobox');
  return input!;
}

function footerButton(backdrop: ShimElement, label: string): ShimElement {
  const btn = backdrop.querySelectorAll('button').find((b) => b.textContent === label);
  assert.ok(btn !== undefined, `в футере есть кнопка «${label}»`);
  return btn!;
}

/** Набор запроса в поле поиска с публикацией события `input`. */
function typeQuery(input: ShimElement, value: string): void {
  input.value = value;
  input.emit('input', { target: input });
}

function textOf(selector: string, row: ShimElement): string {
  return row.querySelector(selector)?.textContent ?? '';
}

function pressEscape(): void {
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
}

/** Нажатие из поля поиска: контекст моста кладётся на `focusin` поля. */
function pressInSearch(input: ShimElement, key: string): void {
  input.emit('focusin', {});
  pressThroughDispatcher({
    key,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    target: input,
    preventDefault: () => undefined,
  });
  input.emit('focusout', {});
}

beforeEach(() => {
  installShim();
  drainDialogs();
  keymap.setKeymapOverrides({});
  defineActions(GLOBAL_FIXTURES);
});

describe('shortcut-editor: группы и строки из реестра (c089b880)', () => {
  it('все действия реестра видны ровно один раз', () => {
    openShortcutEditor();
    const backdrop = editorBackdrop();
    const rows = rowsOf(backdrop);
    assert.equal(rows.length, allActions().length, 'строк столько же, сколько действий реестра');
    const keys = rows.map((row) => row.getAttribute('data-key'));
    assert.equal(new Set(keys).size, keys.length, 'дублей строк нет');
    assert.deepEqual(
      keys,
      expectedRowKeys(),
      'порядок строк — группы в порядке показа, внутри — реестр',
    );
  });

  it('«Глобальные» — первая группа, дальше контексты реестра', () => {
    openShortcutEditor();
    const groups = groupsOf(editorBackdrop());
    const scopes = orderedScopes();
    assert.equal(groups.length, scopes.length, 'групп столько же, сколько контекстов');
    assert.equal(groups[0]!.textContent, t('action.scope.global'), 'первая группа — «Глобальные»');
    assert.deepEqual(
      groups.map((group) => group.textContent),
      scopes.map((scope) =>
        t(allActions().find((action) => action.scope === scope)!.scopeTitleKey as any),
      ),
      'подписи групп — ключи записей реестра',
    );
  });

  it('строка показывает название, сочетание и пометку состояния', () => {
    openShortcutEditor();
    const backdrop = editorBackdrop();
    const action = allActions().find((candidate) => candidate.defaultChords.length > 0)!;
    const row = rowOf(backdrop, action);
    assert.equal(textOf('[data-title]', row), t(action.titleKey as any), 'название из titleKey');
    assert.equal(
      textOf('[data-chords]', row),
      action.defaultChords.join(', '),
      'действующее сочетание — умолчание действия',
    );
    assert.equal(
      textOf('[data-state]', row),
      t('shortcutEditor.chord.default'),
      'пометка «по умолчанию»',
    );
    const reset = row.querySelector('[data-reset]') as ShimElement;
    assert.equal(reset.disabled, true, 'сброс строки без переопределения недоступен');
  });
});

describe('shortcut-editor: поиск (e3bfd7a2)', () => {
  it('фильтрует по названию на языке интерфейса', () => {
    openShortcutEditor();
    const backdrop = editorBackdrop();
    const action = allActions().find((candidate) => t(candidate.titleKey as any).includes(' '))!;
    const title = t(action.titleKey as any);
    const [firstWord, secondWord] = title.split(/\s+/);
    typeQuery(searchOf(backdrop), `${firstWord} ${secondWord}`);
    const rows = rowsOf(backdrop);
    assert.ok(rows.length >= 1, 'совпадение есть');
    assert.ok(
      rows.some((row) => row.getAttribute('data-key') === `action:${action.id}`),
      'искомое действие в выдаче',
    );
    for (const row of rows) {
      assert.ok(
        textOf('[data-title]', row).toLocaleLowerCase().includes(firstWord!.toLocaleLowerCase()),
        'каждая строка содержит первое слово запроса',
      );
    }
    assert.equal(searchOf(backdrop).getAttribute('aria-expanded'), 'true', 'список раскрыт');
  });

  it('пустой результат — заглушка в прежней области, список не схлопывается', () => {
    openShortcutEditor();
    const backdrop = editorBackdrop();
    typeQuery(searchOf(backdrop), 'нет-такого-действия-никогда');
    assert.equal(rowsOf(backdrop).length, 0, 'строк нет');
    const empty = backdrop.querySelector('.ui-empty');
    assert.ok(empty !== null, 'показана заглушка пустого состояния');
    assert.equal(
      empty!.parent?.classList.contains('hidden'),
      false,
      'заглушка видима в области списка',
    );
    assert.ok(listOf(backdrop) !== null, 'сам список остался в DOM');
    assert.equal(
      searchOf(backdrop).getAttribute('aria-expanded'),
      'false',
      'комбобокс объявляет пустой набор',
    );

    typeQuery(searchOf(backdrop), '');
    assert.equal(
      rowsOf(backdrop).length,
      allActions().length,
      'очистка запроса вернула весь реестр',
    );
    assert.equal(backdrop.querySelector('.ui-empty'), null, 'заглушка убрана');
  });
});

describe('shortcut-editor: сброс только в черновике (7e3e6b7a)', () => {
  it('сброс строки возвращает умолчание, но не пишет настройки', () => {
    const action = allActions().find((candidate) => candidate.defaultChords.length > 0)!;
    keymap.setKeymapOverrides({ [action.id]: 'Ctrl+Shift+F12' });
    openShortcutEditor();
    const backdrop = editorBackdrop();
    const row = rowOf(backdrop, action);
    assert.equal(textOf('[data-chords]', row), 'Ctrl+Shift+F12', 'показано переопределение');
    assert.equal(
      textOf('[data-state]', row),
      t('shortcutEditor.chord.custom'),
      'пометка «изменено»',
    );
    const reset = row.querySelector('[data-reset]') as ShimElement;
    assert.equal(reset.disabled, false, 'сброс доступен');

    reset.click();
    const updated = rowOf(backdrop, action);
    assert.equal(
      textOf('[data-chords]', updated),
      action.defaultChords.join(', '),
      'вернулось умолчание действия',
    );
    assert.equal(
      textOf('[data-state]', updated),
      t('shortcutEditor.chord.default'),
      'пометка снова «по умолчанию»',
    );
    assert.deepEqual(
      keymap.getKeymapOverrides(),
      { [action.id]: 'Ctrl+Shift+F12' },
      'слой настроек не тронут',
    );
  });

  it('«Сбросить все» очищает черновик, настройки остаются; закрытие требует подтверждения', () => {
    const [first, second] = allActions();
    keymap.setKeymapOverrides({ [first!.id]: 'Ctrl+F7', [second!.id]: 'Ctrl+F8' });
    openShortcutEditor();
    const backdrop = editorBackdrop();
    footerButton(backdrop, t('shortcutEditor.resetAll')).click();

    for (const action of [first!, second!]) {
      assert.equal(
        textOf('[data-state]', rowOf(backdrop, action)),
        t('shortcutEditor.chord.default'),
        `«${action.id}» вернулось к умолчанию`,
      );
    }
    assert.deepEqual(
      keymap.getKeymapOverrides(),
      { [first!.id]: 'Ctrl+F7', [second!.id]: 'Ctrl+F8' },
      'настройки не перезаписаны',
    );

    pressEscape();
    const all = backdrops();
    assert.equal(all.length, 2, 'черновик отличается — показано подтверждение');
    footerButton(all[1]!, t('dialog.unsaved.discard')).click();
    assert.equal(backdrops().length, 0, '«Не сохранять» закрыло редактор');
    assert.deepEqual(
      keymap.getKeymapOverrides(),
      { [first!.id]: 'Ctrl+F7', [second!.id]: 'Ctrl+F8' },
      'отказ от сохранения не пишет настройки',
    );
  });
});

describe('shortcut-editor: сохранение и клавиатура (54334971)', () => {
  it('«Сохранить» отдаёт черновик и закрывает диалог', () => {
    const action = allActions()[0]!;
    keymap.setKeymapOverrides({ [action.id]: 'Ctrl+F7' });
    let saved: Record<string, string | null> | null = null;
    openShortcutEditor({
      onSave: (draft, close) => {
        saved = { ...draft };
        close();
      },
    });
    const backdrop = editorBackdrop();
    footerButton(backdrop, t('shortcutEditor.resetAll')).click();
    footerButton(backdrop, t('actions.save')).click();

    assert.equal(backdrops().length, 0, 'диалог закрыт');
    assert.deepEqual(saved, {}, 'в обработчик пришёл очищенный черновик');
    assert.deepEqual(
      keymap.getKeymapOverrides(),
      { [action.id]: 'Ctrl+F7' },
      'каркас сам ничего не пишет',
    );
  });

  it('без обработчика «Сохранить» просто закрывает (границы задачи-каркаса)', () => {
    openShortcutEditor();
    footerButton(editorBackdrop(), t('actions.save')).click();
    assert.equal(backdrops().length, 0, 'диалог закрыт');
  });

  it('↓ двигает текущую строку, Enter активирует её — из поля поиска', () => {
    const captured: string[] = [];
    openShortcutEditor({ onRequestCapture: (id) => captured.push(id) });
    const backdrop = editorBackdrop();
    const input = searchOf(backdrop);
    const rows = rowsOf(backdrop);
    assert.equal(
      input.getAttribute('aria-activedescendant'),
      rows[0]!.id,
      'при открытии текущая — первая строка',
    );

    pressInSearch(input, 'ArrowDown');
    assert.equal(
      input.getAttribute('aria-activedescendant'),
      rows[1]!.id,
      '↓ перевёл текущую строку на вторую',
    );
    assert.equal(rows[0]!.getAttribute('aria-selected'), 'false', 'подсветка прежней строки снята');
    assert.equal(rows[1]!.getAttribute('aria-selected'), 'true', 'новая строка подсвечена');

    pressInSearch(input, 'Enter');
    assert.deepEqual(
      captured,
      [(rows[1]!.getAttribute('data-key') ?? '').replace(/^action:/, '')],
      'Enter активировал текущее действие',
    );
  });

  it('кнопка записи строки просит запись сочетания (границы задачи-каркаса)', () => {
    const captured: string[] = [];
    openShortcutEditor({ onRequestCapture: (id) => captured.push(id) });
    const backdrop = editorBackdrop();
    const action = allActions()[0]!;
    const record = rowOf(backdrop, action).querySelector('[data-record]') as ShimElement;
    record.click();
    assert.deepEqual(captured, [action.id], 'наружу ушёл id действия');
  });
});
