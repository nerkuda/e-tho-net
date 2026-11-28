/**
 * Тесты редактора сочетаний — каркас диалога (задача 5d756190, элемент
 * `2b84929e`, требования c089b880 «группы и строка», e3bfd7a2 «поиск»,
 * 7e3e6b7a «сброс в черновике», 54334971 «клавиатура»).
 *
 * Проверяем закрытый контракт библиотечного модуля `lib/shortcut-editor.ts`
 * с учётом правки по визуальному срезу 2026-11-28 и круга доработки:
 *   • список строится из реестра действий ровно один раз; «Глобальные» первой,
 *     классы действий — свёрнутыми подгруппами, контексты — группами;
 *   • группы и подгруппы сворачиваются общим компонентом `collapsible`,
 *     поиск раскрывает совпадения, после очистки запроса свёрнутость цела;
 *   • подписей класса и состояния в строках нет: сочетание по умолчанию —
 *     просто текст, пользовательское — жирное (маркер `data-custom`);
 *   • сброс строки и «Сбросить все» меняют только черновик — слой настроек
 *     (`getKeymapOverrides`) не трогается; после сброса фокус возвращается в
 *     поле поиска (выключенная кнопка иначе роняет его в `body`);
 *   • ↑/↓/Enter из поля идут общим мостом `search-nav` и обработчиком списка.
 *
 * jsdom в проекте нет — общий DOM-шим (`./dom-shim.js`, прецедент
 * `dialog-dirty-close.test.ts`): диалог открывается на подставном каркасе
 * `lib/dialog.ts`.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';
import { pressThroughDispatcher } from './key-press.js';

/**
 * Тестовое окружение: каркасу диалога нужны `body`/`createElement`,
 * компоненту списка — `addEventListener`/`removeEventListener` (есть у шима)
 * и `activeElement` (уда исходного фокуса после действий).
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
  // Клик по заголовку группы идёт через `collapsibleSection`, а он проверяет
  // `event.target instanceof HTMLElement` (шиму нужен свой конструктор).
  (globalThis as any).HTMLElement = ShimElement;
}

installShim();

const { closeDialog } = await import('../src/renderer/lib/dialog.js');
const { t } = await import('../src/renderer/lib/i18n.js');
const keymap = await import('../src/renderer/lib/keymap.js');
const { GLOBAL_ACTION_SCOPE, allActions, defineActions } =
  await import('../src/renderer/lib/action-registry.js');
const { openShortcutEditor } = await import('../src/renderer/lib/shortcut-editor.js');

/**
 * Дополнительные записи реестра: в фикстуре под тестами создаются только
 * действия глобальной области, а приложение регистрирует `app.ts`.
 * Названия берутся из существующих ключей, чтобы обеспечить фильтры (i18n-ключ).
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

/** Области реестра: «Глобальные» первой, дальше порядок появления. */
function orderedScopes(): string[] {
  const scopes: string[] = [];
  for (const action of allActions()) {
    if (!scopes.includes(action.scope)) scopes.push(action.scope);
  }
  return scopes.includes(GLOBAL_ACTION_SCOPE)
    ? [GLOBAL_ACTION_SCOPE, ...scopes.filter((scope) => scope !== GLOBAL_ACTION_SCOPE)]
    : scopes;
}

/** Порядок подгрупп «Глобальных» — навигационные действия первыми. */
const GLOBAL_CLASS_ORDER = ['navigation', 'text'] as const;

/** Ожидаемый порядок строк: подгруппы классов у «Глобальных», затем контексты. */
function expectedRowKeys(): string[] {
  const out: string[] = [];
  for (const scope of orderedScopes()) {
    const actions = allActions().filter((action) => action.scope === scope);
    if (scope === GLOBAL_ACTION_SCOPE) {
      for (const actionClass of GLOBAL_CLASS_ORDER) {
        out.push(
          ...actions
            .filter((action) => action.class === actionClass)
            .map((action) => `action:${action.id}`),
        );
      }
      continue;
    }
    out.push(...actions.map((action) => `action:${action.id}`));
  }
  return out;
}

type RegistryAction = ReturnType<typeof allActions>[number];

function body(): ShimElement {
  return (globalThis as any).document.body as ShimElement;
}

/** Все подложки диалогов: верхняя открывается последней. */
function backdrops(): ShimElement[] {
  return body().children.filter((c) => c.classList.contains('dialog-backdrop'));
}

/** Закрыть все накопленные диалоги, чтобы тесты не делили состояние. */
function drainDialogs(): void {
  for (let i = 0; i < 20; i += 1) closeDialog();
}

function editorBackdrop(): ShimElement {
  const all = backdrops();
  assert.equal(all.length, 1, 'редактор открыт один');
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
  return listOf(backdrop).querySelectorAll('.shortcut-editor-row');
}

/** Группы верхнего уровня (подгруппы вложены в их тела). */
function topGroupsOf(backdrop: ShimElement): ShimElement[] {
  return listOf(backdrop).children.filter(
    (child) =>
      child.classList.contains('shortcut-editor-group') &&
      !child.classList.contains('shortcut-editor-subgroup'),
  );
}

function subgroupsOf(group: ShimElement): ShimElement[] {
  return group.querySelectorAll('.shortcut-editor-subgroup');
}

function groupTitleOf(group: ShimElement): string {
  return group.querySelector('.group-title')?.textContent ?? '';
}

function headerOf(group: ShimElement): ShimElement {
  const header = group.querySelector('.group-header');
  assert.ok(header !== null, `у группы «${groupTitleOf(group)}» есть заголовок`);
  return header!;
}

function rowOf(backdrop: ShimElement, action: RegistryAction): ShimElement {
  const row = listOf(backdrop).querySelector(`[data-key="action:${action.id}"]`);
  assert.ok(row !== null, `строка действия <${action.id}> есть в списке`);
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
  assert.ok(btn !== undefined, `в футере есть кнопка <${label}>`);
  return btn!;
}

/** Ввод текста в поле поиска и обработка того же события, что у живого поля. */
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

/** Нажатие из поля поиска: контекст списка кладёт `focusin` моста. */
function pressInSearch(input: ShimElement, key: string, ctrlKey = false): void {
  input.emit('focusin', {});
  pressThroughDispatcher({
    key,
    ctrlKey,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    target: input,
    preventDefault: () => undefined,
  });
  input.emit('focusout', {});
}

/** Нажатие на самом узле (заголовок-раскрывашка вне поля поиска). */
function pressOn(target: ShimElement, key: string): void {
  target.dispatchEvent({
    type: 'keydown',
    key,
    target,
    bubbles: true,
    preventDefault: () => undefined,
  });
}

beforeEach(() => {
  installShim();
  drainDialogs();
  keymap.setKeymapOverrides({});
  defineActions(GLOBAL_FIXTURES);
});

describe('shortcut-editor: группы и строка из реестра (c089b880)', () => {
  it('все действия реестра ровно один раз, в новом порядке групп', () => {
    openShortcutEditor();
    const backdrop = editorBackdrop();
    const rows = rowsOf(backdrop);
    assert.equal(rows.length, allActions().length, 'строк столько же, сколько действий реестра');
    const keys = rows.map((row) => row.getAttribute('data-key'));
    assert.equal(new Set(keys).size, keys.length, 'дублей строк нет');
    assert.deepEqual(
      keys,
      expectedRowKeys(),
      'порядок строк: подгруппы классов «Глобальных», затем контексты реестра',
    );
  });

  it('«Глобальные» — первая группа, классы действий — сворачиваемые подгруппы', () => {
    openShortcutEditor();
    const backdrop = editorBackdrop();
    const groups = topGroupsOf(backdrop);
    const scopes = orderedScopes();
    assert.equal(groups.length, scopes.length, 'групп столько же, сколько областей реестра');
    assert.equal(
      groupTitleOf(groups[0]!),
      t('action.scope.global'),
      'первая группа — «Глобальные»',
    );
    assert.deepEqual(
      groups.map((group) => groupTitleOf(group)),
      scopes.map((scope) =>
        t(allActions().find((action) => action.scope === scope)!.scopeTitleKey as any),
      ),
      'дальше группы — по порядку реестра',
    );
    const globalSubgroups = subgroupsOf(groups[0]!);
    assert.deepEqual(
      globalSubgroups.map((subgroup) => groupTitleOf(subgroup)),
      [t('shortcutEditor.class.navigation'), t('shortcutEditor.class.text')],
      'классы действий — подгруппы «Глобальных» (навигационные первыми)',
    );
    for (const subgroup of globalSubgroups) {
      assert.equal(
        headerOf(subgroup).getAttribute('role'),
        'button',
        'заголовок подгруппы — раскрывашка',
      );
    }
  });

  it('в строках нет подписей класса и состояния; сочетание — просто текст', () => {
    openShortcutEditor();
    const backdrop = editorBackdrop();
    const action = allActions().find((candidate) => candidate.defaultChords.length > 0)!;
    const row = rowOf(backdrop, action);
    assert.equal(textOf('[data-title]', row), t(action.titleKey as any), 'название по titleKey');
    assert.equal(
      textOf('[data-chords]', row),
      action.defaultChords.join(', '),
      'действующее сочетание — умолчание действия',
    );
    assert.equal(row.dataset['custom'], 'false', 'умолчание — не пользовательское');
    assert.equal(
      row.querySelector('.shortcut-editor-chord--custom'),
      null,
      'жирного начертания у умолчания нет',
    );
    assert.equal(row.querySelector('[data-state]'), null, 'пометки «по умолчанию» нет');
    assert.equal(
      row.querySelector('[data-class]'),
      null,
      'подписи класса в строке нет — класс стал подгруппой',
    );
    const reset = row.querySelector('[data-reset]') as ShimElement;
    assert.equal(reset.disabled, true, 'без переопределения сброс неактивен');
  });

  it('группа сворачивается заголовком и разворачивается обратно', () => {
    openShortcutEditor();
    const backdrop = editorBackdrop();
    const action =
      allActions().find((candidate) => candidate.scope !== GLOBAL_ACTION_SCOPE) ?? allActions()[0]!;
    const groups = topGroupsOf(backdrop);
    const group = groups.find(
      (candidate) => candidate.getAttribute('data-key') === `group:${action.scope}`,
    )!;
    const before = rowsOf(backdrop).length;
    const inside = group.querySelectorAll('.shortcut-editor-row').length;
    assert.ok(inside > 0, 'в группе есть строки');
    const header = headerOf(group);
    assert.equal(header.getAttribute('aria-expanded'), 'true', 'по умолчанию группа раскрыта');

    header.click();
    assert.equal(header.getAttribute('aria-expanded'), 'false', 'заголовок сообщил о свёртке');
    assert.equal(
      rowsOf(backdrop).length,
      before - inside,
      'строки свёрнутой группы ушли из списка',
    );

    header.click();
    assert.equal(header.getAttribute('aria-expanded'), 'true', 'повторный клик раскрыл группу');
    assert.equal(rowsOf(backdrop).length, before, 'строки вернулись');
  });

  it('подгруппа класса «Глобальных» сворачивается независимо от группы', () => {
    openShortcutEditor();
    const backdrop = editorBackdrop();
    const global = topGroupsOf(backdrop).find(
      (group) => group.getAttribute('data-key') === `group:${GLOBAL_ACTION_SCOPE}`,
    )!;
    const subgroup = subgroupsOf(global)[0]!;
    const inside = subgroup.querySelectorAll('.shortcut-editor-row').length;
    assert.ok(inside > 0, 'в подгруппе есть строки');
    const before = rowsOf(backdrop).length;
    headerOf(subgroup).click();
    assert.equal(rowsOf(backdrop).length, before - inside, 'строки подгруппы скрыты');
    assert.equal(
      headerOf(global).getAttribute('aria-expanded'),
      'true',
      'сама «Глобальные» осталась раскрытой',
    );
  });

  it('поиск раскрывает группу с совпадением; после очистки свёрнутость возвращается', () => {
    openShortcutEditor();
    const backdrop = editorBackdrop();
    const action = allActions().find((candidate) => candidate.scope !== GLOBAL_ACTION_SCOPE)!;
    const group = topGroupsOf(backdrop).find(
      (candidate) => candidate.getAttribute('data-key') === `group:${action.scope}`,
    )!;
    headerOf(group).click();
    assert.equal(
      rowsOf(backdrop).some((row) => row.getAttribute('data-key') === `action:${action.id}`),
      false,
      'до поиска строка свёрнутой группы скрыта',
    );

    typeQuery(searchOf(backdrop), t(action.titleKey as any));
    assert.ok(
      rowsOf(backdrop).some((row) => row.getAttribute('data-key') === `action:${action.id}`),
      'поиск показал совпадение из свёрнутой группы',
    );

    typeQuery(searchOf(backdrop), '');
    assert.equal(
      rowsOf(backdrop).some((row) => row.getAttribute('data-key') === `action:${action.id}`),
      false,
      'после очистки запроса группа снова свёрнута',
    );
  });

  it('Ctrl+↑ при непустом запросе не сворачивает группу и не теряет совпадения', () => {
    openShortcutEditor();
    const backdrop = editorBackdrop();
    const action = allActions().find((candidate) => candidate.defaultChords.length > 0)!;
    const input = searchOf(backdrop);
    typeQuery(input, t(action.titleKey as any));
    const beforeActive = input.getAttribute('aria-activedescendant');
    assert.ok(beforeActive !== null, 'текущая строка объявлена до сворачивания');
    const group = topGroupsOf(backdrop).find(
      (candidate) => candidate.getAttribute('data-key') === `group:${action.scope}`,
    )!;
    assert.ok(group !== undefined, 'группа совпадения построена');

    pressInSearch(input, 'ArrowUp', true);

    assert.equal(
      headerOf(group).getAttribute('aria-expanded'),
      'true',
      'группа осталась раскрытой — совпадения видны (требование c089b880)',
    );
    assert.ok(
      rowsOf(backdrop).some((row) => row.getAttribute('data-key') === `action:${action.id}`),
      'строка совпадения осталась в DOM',
    );
    assert.equal(
      input.getAttribute('aria-activedescendant'),
      beforeActive,
      'aria-activedescendant не остался на скрытом узле',
    );
    assert.equal(input.getAttribute('aria-expanded'), 'true', 'список раскрыт');

    typeQuery(input, '');
    assert.equal(
      rowsOf(backdrop).length,
      allActions().length,
      'свёрнутость не пережила очистку запроса',
    );
  });
});

describe('shortcut-editor: поиск (e3bfd7a2)', () => {
  it('фильтрация по словам и без учёта регистра', () => {
    openShortcutEditor();
    const backdrop = editorBackdrop();
    const action = allActions().find((candidate) => t(candidate.titleKey as any).includes(' '))!;
    const title = t(action.titleKey as any);
    const [firstWord, secondWord] = title.split(/\s+/);
    typeQuery(searchOf(backdrop), `${firstWord} ${secondWord}`);
    const rows = rowsOf(backdrop);
    assert.ok(rows.length >= 1, 'совпадения есть');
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
    assert.equal(searchOf(backdrop).getAttribute('aria-expanded'), 'true', 'список открыт');
  });

  it('пустой результат — заглушка в прежней области списка, список не схлопывается', () => {
    openShortcutEditor();
    const backdrop = editorBackdrop();
    typeQuery(searchOf(backdrop), 'нет-такого-действия-в-реестре');
    assert.equal(rowsOf(backdrop).length, 0, 'строк нет');
    const empty = backdrop.querySelector('.ui-empty');
    assert.ok(empty !== null, 'заглушка пустого состояния построена');
    assert.equal(
      empty!.parent?.classList.contains('hidden'),
      false,
      'заглушка видна в области списка',
    );
    assert.ok(listOf(backdrop) !== null, 'сам список остался в DOM');
    assert.equal(
      searchOf(backdrop).getAttribute('aria-expanded'),
      'false',
      'расширяемость списка честно выключена',
    );

    typeQuery(searchOf(backdrop), '');
    assert.equal(rowsOf(backdrop).length, allActions().length, 'очистка вернула весь реестр');
    assert.equal(backdrop.querySelector('.ui-empty'), null, 'заглушка убрана');
  });
});

describe('shortcut-editor: сброс только в черновике (7e3e6b7a)', () => {
  it('сброс строки возвращает умолчание и фокус в поиск, слой настроек цел', () => {
    const action = allActions().find((candidate) => candidate.defaultChords.length > 0)!;
    keymap.setKeymapOverrides({ [action.id]: 'Ctrl+Shift+F12' });
    openShortcutEditor();
    const backdrop = editorBackdrop();
    const row = rowOf(backdrop, action);
    assert.equal(textOf('[data-chords]', row), 'Ctrl+Shift+F12', 'показано переопределение');
    assert.equal(row.dataset['custom'], 'true', 'строка помечена пользовательской');
    assert.ok(
      row.querySelector('.shortcut-editor-chord--custom') !== null,
      'пользовательское сочетание — жирным',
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
    assert.equal(updated.dataset['custom'], 'false', 'строка снова в умолчании');
    assert.equal(
      (globalThis as any).document.activeElement,
      searchOf(backdrop),
      'после сброса фокус в поле поиска, а не в body',
    );
    assert.deepEqual(
      keymap.getKeymapOverrides(),
      { [action.id]: 'Ctrl+Shift+F12' },
      'слой настроек не тронут',
    );
  });

  it('«Сбросить все» меняет черновик, отмена возвращает прежний набор', () => {
    const [first, second] = allActions();
    keymap.setKeymapOverrides({ [first!.id]: 'Ctrl+F7', [second!.id]: 'Ctrl+F8' });
    openShortcutEditor();
    const backdrop = editorBackdrop();
    footerButton(backdrop, t('shortcutEditor.resetAll')).click();

    for (const action of [first!, second!]) {
      const row = rowOf(backdrop, action);
      assert.equal(row.dataset['custom'], 'false', `<${action.id}> вернулось к умолчанию`);
    }
    assert.equal(
      backdrop.querySelectorAll('.shortcut-editor-row[data-custom="true"]').length,
      0,
      'пользовательских строк в черновике не осталось',
    );
    assert.deepEqual(
      keymap.getKeymapOverrides(),
      { [first!.id]: 'Ctrl+F7', [second!.id]: 'Ctrl+F8' },
      'настройки не перезаписаны',
    );

    pressEscape();
    const all = backdrops();
    assert.equal(all.length, 2, 'открыт диалог подтверждения несохранённых правок');
    footerButton(all[1]!, t('dialog.unsaved.discard')).click();
    assert.equal(backdrops().length, 0, '«Не сохранять» закрыло редактор');
    assert.deepEqual(
      keymap.getKeymapOverrides(),
      { [first!.id]: 'Ctrl+F7', [second!.id]: 'Ctrl+F8' },
      'после отмены настройки прежние',
    );
  });
});

describe('shortcut-editor: клавиатура и сохранение (54334971)', () => {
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
    assert.deepEqual(saved, {}, 'в обработчик ушёл черновик без переопределений');
    assert.deepEqual(
      keymap.getKeymapOverrides(),
      { [action.id]: 'Ctrl+F7' },
      'карта настроек не изменена каркасом',
    );
  });

  it('каркас без обработчика «Сохранить» просто закрывается', () => {
    openShortcutEditor();
    footerButton(editorBackdrop(), t('actions.save')).click();
    assert.equal(backdrops().length, 0, 'диалог закрыт');
  });

  it('Enter на заголовке группы не вытягивает фокус из раскрывашки (после ↓)', () => {
    openShortcutEditor();
    const backdrop = editorBackdrop();
    const input = searchOf(backdrop);
    // «Взводим» навигацию, как это делает ↓ из поля: navActive = true.
    pressInSearch(input, 'ArrowDown');

    const action = allActions().find((candidate) => candidate.scope !== GLOBAL_ACTION_SCOPE)!;
    const group = topGroupsOf(backdrop).find(
      (candidate) => candidate.getAttribute('data-key') === `group:${action.scope}`,
    )!;
    const header = headerOf(group);
    header.focus();
    assert.equal((globalThis as any).document.activeElement, header, 'фокус на раскрывашке');

    pressOn(header, 'Enter');
    assert.equal(header.getAttribute('aria-expanded'), 'false', 'Enter свернул группу');
    assert.equal(
      (globalThis as any).document.activeElement,
      header,
      'фокус остался на раскрывашке, а не ушёл в поиск',
    );

    pressOn(header, 'Enter');
    assert.equal(header.getAttribute('aria-expanded'), 'true', 'повторный Enter развернул группу');
    assert.equal(
      (globalThis as any).document.activeElement,
      header,
      'после разворота фокус по-прежнему на заголовке',
    );
  });

  it('↓/↑ из поля двигают текущую строку, Enter активирует её — без мыши', () => {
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
      '↓ перевёл текущую строку на следующую',
    );
    assert.equal(rows[0]!.getAttribute('aria-selected'), 'false', 'прежняя строка не выделена');
    assert.equal(rows[1]!.getAttribute('aria-selected'), 'true', 'новая строка выделена');

    pressInSearch(input, 'Enter');
    assert.deepEqual(
      captured,
      [(rows[1]!.getAttribute('data-key') ?? '').replace(/^action:/, '')],
      'Enter активировал текущее действие',
    );
  });

  it('кнопка назначения строки отдаёт id действия (каркас задачи 665c4cca)', () => {
    const captured: string[] = [];
    openShortcutEditor({ onRequestCapture: (id) => captured.push(id) });
    const backdrop = editorBackdrop();
    const action = allActions()[0]!;
    const record = rowOf(backdrop, action).querySelector('[data-record]') as ShimElement;
    record.click();
    assert.deepEqual(captured, [action.id], 'кнопка отдала id действия');
  });
});
