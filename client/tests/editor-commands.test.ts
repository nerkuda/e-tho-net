/**
 * Команды редактора мысли и локальный зум (задача 8572ef40, требования
 * 37e4e6ab и 8866647b).
 *
 * Проверяем закрытые контракты без монтирования всей панели:
 *  • записи реестра — шесть команд редактора и шесть записей локального зума:
 *    id, область, канонические непустые умолчания, нет занятости внутри
 *    области, названия берутся из словаря;
 *  • контекст `editor` держится фокусом ВНУТРИ панели и снимается при уходе
 *    (уход каретки возвращает сочетания глобальным действиям — 552da9eb);
 *  • карта тел команд покрывает записи области `editor` ровно один раз;
 *  • клавиатурный масштаб markdown: шаг, сброс и границы диапазона.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';

/** Минимальный DOM-шим: модулю редактора нужны document/window на импорте. */
function installShim(): void {
  const style = new Map<string, string>();
  const documentElement = {
    style: {
      setProperty: (name: string, value: string) => style.set(name, value),
      getPropertyValue: (name: string) => style.get(name) ?? '',
    },
  };
  const body = new ShimElement('body');
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
  (globalThis as any).requestAnimationFrame = (cb: () => void): number => {
    cb();
    return 0;
  };
  (globalThis as any).getComputedStyle = () => ({ paddingLeft: '0px', paddingRight: '0px' });
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    documentElement,
    body,
    activeElement: body,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => undefined,
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const win = ((globalThis as any).window ?? ((globalThis as any).window = {})) as Record<
    string,
    unknown
  >;
  win.etn = { ui: { setState: async () => undefined } };
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
  win.dispatchEvent = () => undefined;
  (globalThis as any).__mdStyle = style;
}

installShim();

const { t } = await import('../src/renderer/lib/i18n.js');
const keymap = await import('../src/renderer/lib/keymap.js');
const { normalizeChord } = await import('../src/renderer/lib/keymap-chords.js');
const registry = await import('../src/renderer/lib/action-registry.js');
const { applyMdZoomAction, MD_ZOOM_MAX, MD_ZOOM_MIN } =
  await import('../src/renderer/editor/md-zoom.js');

const EDITOR_IDS = [
  'editor.editCurrent',
  'editor.focus',
  'editor.toggleTrash',
  'editor.toggleActive',
  'editor.reminder',
  'editor.link',
  'editor.preview',
] as const;

const ZOOM_IDS = [
  'editorGraph.zoomIn',
  'editorGraph.zoomOut',
  'editorGraph.zoomReset',
  'markdownZoom.zoomIn',
  'markdownZoom.zoomOut',
  'markdownZoom.zoomReset',
] as const;

beforeEach(() => {
  keymap.keymapInternals.reset();
  registry.actionRegistryInternals.reset();
  registry.registerEditorActions();
  registry.registerEditorZoomActions();
});

describe('команды редактора мысли: реестр (37e4e6ab)', () => {
  it('шесть команд редактора зарегистрированы в своей области с каноническими умолчаниями', () => {
    for (const id of EDITOR_IDS) {
      const action = registry.getAction(id);
      assert.ok(action !== undefined, `${id} зарегистрировано`);
      assert.equal(action!.scope, registry.EDITOR_ACTION_SCOPE, `${id}: область редактора`);
      assert.ok(action!.defaultChords.length > 0, `${id}: умолчание непустое`);
      for (const chord of action!.defaultChords) {
        assert.equal(normalizeChord(chord), chord, `${id}: сочетание ${chord} каноническое`);
      }
      assert.equal(
        t(action!.titleKey as Parameters<typeof t>[0]),
        t(`action.${id}` as Parameters<typeof t>[0]),
        `${id}: название из словаря`,
      );
    }
    assert.deepEqual(registry.chordConflicts(registry.EDITOR_ACTION_SCOPE), []);
  });

  it('переназначение сочетания действует на команду редактора (требование 64b86346)', () => {
    const press = (key: string): KeyboardEvent =>
      ({
        key,
        code: `Key${key}`,
        ctrlKey: true,
        altKey: true,
        shiftKey: true,
        metaKey: false,
      }) as unknown as KeyboardEvent;
    // Умолчание действует; переопределение заменяет ОСНОВНУЮ комбинацию; сброс
    // возвращает умолчание. Диспетчер спрашивает этот же предикат на каждом
    // нажатии, поэтому перенастройка записи редактора работает без правок кода.
    assert.equal(keymap.actionEventMatches('editor.toggleActive', press('A')), true);
    keymap.setKeymapOverrides({ 'editor.toggleActive': 'Ctrl+Alt+Shift+Z' });
    assert.equal(keymap.actionEventMatches('editor.toggleActive', press('Z')), true);
    assert.equal(keymap.actionEventMatches('editor.toggleActive', press('A')), false);
    keymap.setKeymapOverrides({});
    assert.equal(keymap.actionEventMatches('editor.toggleActive', press('A')), true);
  });

  it('локальный зум: свои области, сочетания повторяют глобальный зум холста', () => {
    for (const id of ZOOM_IDS) {
      const action = registry.getAction(id);
      assert.ok(action !== undefined, `${id} зарегистрировано`);
      assert.ok(
        action!.scope === registry.EDITOR_GRAPH_ZOOM_SCOPE ||
          action!.scope === registry.MARKDOWN_ZOOM_SCOPE,
        `${id}: собственная область контейнера`,
      );
      assert.ok(action!.defaultChords.length > 0, `${id}: умолчание непустое`);
      for (const chord of action!.defaultChords) {
        assert.equal(normalizeChord(chord), chord, `${id}: сочетание ${chord} каноническое`);
      }
    }
    for (const scope of ['editorGraph', 'markdownZoom'] as const) {
      // Ошибка 029452f3: локальный зум повторяет новые сочетания зума холста.
      assert.ok(registry.getAction(`${scope}.zoomIn`)!.defaultChords.includes('Ctrl+Alt+='));
      assert.ok(registry.getAction(`${scope}.zoomOut`)!.defaultChords.includes('Ctrl+Alt+-'));
      assert.ok(registry.getAction(`${scope}.zoomReset`)!.defaultChords.includes('Ctrl+Alt+0'));
    }
    assert.deepEqual(registry.chordConflicts(registry.EDITOR_GRAPH_ZOOM_SCOPE), []);
    assert.deepEqual(registry.chordConflicts(registry.MARKDOWN_ZOOM_SCOPE), []);
  });
});

describe('контекст команд редактора по фокусу (8572ef40)', () => {
  it('фокус внутри панели включает область, уход за её пределы — снимает', async () => {
    const { editorCommandInternals } = await import('../src/renderer/editor/editor.js');
    const root = new ShimElement('div', 'editor');
    const child = new ShimElement('input', 'editor-title-input');
    root.append(child);
    (globalThis as any).document.body.append(root);
    assert.ok(!keymap.keyContextStack().includes(registry.EDITOR_ACTION_SCOPE), 'до фокуса нет');

    const release = editorCommandInternals.bind(root as unknown as HTMLElement);
    assert.deepEqual(
      Object.keys(editorCommandInternals.handlers).sort(),
      [...EDITOR_IDS].sort(),
      'тела покрывают записи области редактора',
    );

    root.dispatch('focusin', { target: child });
    assert.ok(
      keymap.keyContextStack().includes(registry.EDITOR_ACTION_SCOPE),
      'фокус в панели — область активна',
    );

    // Фокус переезжает между элементами панели — область не мигает.
    const sibling = new ShimElement('button', 'editor-actions');
    root.append(sibling);
    root.dispatch('focusout', { target: child, relatedTarget: sibling });
    assert.ok(keymap.keyContextStack().includes(registry.EDITOR_ACTION_SCOPE), 'внутри — держится');

    // Фокус ушёл наружу — область снимается: жест возвращается слоям ниже.
    const outside = new ShimElement('button');
    (globalThis as any).document.body.append(outside);
    root.dispatch('focusout', { target: sibling, relatedTarget: outside });
    assert.ok(
      !keymap.keyContextStack().includes(registry.EDITOR_ACTION_SCOPE),
      'уход наружу — область снята',
    );
    release();
  });
});

describe('F2 «Править текущий»: маршрутизация и молчание (1a4dbd86, d4286655)', () => {
  /** Нажатие F2 в форме диспетчера: основная комбинация записи реестра. */
  const pressF2 = (): KeyboardEvent =>
    ({
      key: 'F2',
      code: 'F2',
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      metaKey: false,
    }) as unknown as KeyboardEvent;

  it('F2 — умолчание записи, переназначается, входит в группу «Команды редактора»', async () => {
    assert.deepEqual(registry.getAction('editor.editCurrent')!.defaultChords, ['F2']);
    assert.equal(keymap.actionEventMatches('editor.editCurrent', pressF2()), true);
    // Переназначение идёт через реестр/слой настроек, как у прочих команд
    // редактора: кнопка «Назначить» группы пишет то же переопределение.
    keymap.setKeymapOverrides({ 'editor.editCurrent': 'Shift+F2' });
    assert.equal(
      keymap.actionEventMatches('editor.editCurrent', pressF2()),
      false,
      'после переназначения F2 больше не основная комбинация',
    );
    assert.equal(
      keymap.actionEventMatches('editor.editCurrent', { ...pressF2(), shiftKey: true } as KeyboardEvent),
      true,
      'новая комбинация действует',
    );
    keymap.setKeymapOverrides({});
    const { EDITOR_GROUP_DEFS } = await import('../src/renderer/lib/shortcut-editor.js');
    const group = EDITOR_GROUP_DEFS.find((entry) => entry.id === 'editor');
    assert.ok(group !== undefined, 'группа «Команды редактора» объявлена');
    assert.ok(
      group!.actions.includes('editor.editCurrent'),
      'F2 присутствует в группе редактора (иначе строки реадктора нет)',
    );
  });

  it('строка списка активируется швом F2; поле, заголовок группы и вкладка молчат', async () => {
    const { editorCommandInternals } = await import('../src/renderer/editor/editor.js');
    const { registerNavActivation } = await import('../src/renderer/lib/ui/nav-activation.js');
    const doc = (globalThis as any).document as Record<string, unknown>;
    const navRoot = new ShimElement('div', 'nav-root');
    (globalThis as any).document.body.append(navRoot);
    const row = new ShimElement('div', 'it-name');
    navRoot.append(row);
    let activated = 0;
    registerNavActivation(navRoot as unknown as HTMLElement, () => {
      activated += 1;
      return true;
    });
    const handler = editorCommandInternals.handlers['editor.editCurrent']!;

    // Строка списка: F2 = Enter — шов контейнера активирует текущую строку.
    doc.activeElement = row;
    assert.equal(handler(), true, 'F2 на строке поглощается командой');
    assert.equal(activated, 1, 'строка активирована швом F2');

    // Поле ввода уже в правке — F2 молчит внутри, событие поглощается, чтобы
    // не уйти глобальным командам (решение заказчика 2026-12-06).
    doc.activeElement = new ShimElement('INPUT', 'editor-title-input');
    assert.equal(handler(), true, 'F2 в поле поглощается');
    assert.equal(activated, 1, 'поле ничего не активирует');

    doc.activeElement = new ShimElement('select');
    assert.equal(handler(), true, 'F2 в select поглощается');
    assert.equal(activated, 1);

    // Заголовок группы и кнопка вкладки живут Space/Enter (disclosure/вкладки).
    doc.activeElement = new ShimElement('div', 'group-header');
    assert.equal(handler(), true, 'F2 на заголовке группы поглощается без переключения');
    assert.equal(activated, 1);
    doc.activeElement = new ShimElement('button', 'editor-tab');
    assert.equal(handler(), true, 'F2 на кнопке вкладки поглощается без переключения');
    assert.equal(activated, 1);

    doc.activeElement = null;
    assert.equal(handler(), false, 'без фокуса команда молчит (событие не гасится)');
  });

  it('в правке комментария и под модальным диалогом команда молчит (false)', async () => {
    const { editorCommandInternals } = await import('../src/renderer/editor/editor.js');
    const { showDialog, hasOpenDialog } = await import('../src/renderer/lib/dialog.js');
    const doc = (globalThis as any).document as Record<string, unknown>;
    const handler = editorCommandInternals.handlers['editor.editCurrent']!;

    // Правка комментария: F2 принадлежит полю правки (требование b8a8420f);
    // команда возвращает false — событие не гасится и не проваливается сюда.
    // Признак режима — корень поля-комментария с атрибутом реестра
    // `data-etn-comment-field`, а не любой `.cm-content`/`md-field--editing`.
    const commentEdit = new ShimElement('div', 'md-field--editing');
    commentEdit.setAttribute('data-etn-comment-field', '1');
    doc.activeElement = commentEdit;
    assert.equal(handler(), false, 'в режиме правки комментария F2 не наша');

    // Просмотр комментария — тоже назначение поля (требование 2d32fa15):
    // `comment.edit` входит в правку, а контекст панели редактора лежит выше в
    // стеке (фокус всплывает от поля к панели) и обязан уступить.
    const commentView = new ShimElement('div', 'md-field');
    commentView.setAttribute('data-etn-comment-field', '1');
    const commentViewBody = new ShimElement('div', 'md-field-view');
    commentView.append(commentViewBody);
    doc.activeElement = commentViewBody;
    assert.equal(handler(), false, 'в просмотре комментария F2 — поле, не редактор');

    // Строка задачи — md-поле в правке БЕЗ атрибута реестра: F2 остаётся
    // командой редактора (поглощается, как было).
    const taskField = new ShimElement('div', 'md-field--editing');
    doc.activeElement = taskField;
    assert.equal(handler(), true, 'строка задачи не забирает F2 у редактора');

    assert.equal(hasOpenDialog(), false, 'диалогов нет — проверка не вакуумная');

    // Модальный диалог: модальность приоритетна, команда молчит — проверяется
    // поведением, а не только focus trap каркаса.
    doc.activeElement = (globalThis as any).document.body;
    const close = showDialog({
      title: 'Модальный диалог',
      body: new ShimElement('div', 'dialog-body') as unknown as HTMLElement,
      buttons: [{ label: 'OK', primary: true }],
    });
    try {
      assert.equal(hasOpenDialog(), true, 'диалог открыт (общий стек каркаса)');
      doc.activeElement = new ShimElement('button', 'dialog-ok');
      assert.equal(handler(), false, 'под модалью F2 не перехватывается');
    } finally {
      close();
    }
    assert.equal(hasOpenDialog(), false, 'стек диалогов пуст после закрытия');
  });
});


describe('клавиатурный масштаб markdown (8866647b)', () => {
  it('шаг вверх/вниз, сброс и границы диапазона', () => {
    assert.equal(applyMdZoomAction('reset'), 1, 'сброс — 100 %');
    const up = applyMdZoomAction('in');
    assert.ok(up > 1, 'шаг вверх увеличивает');
    applyMdZoomAction('reset');
    const down = applyMdZoomAction('out');
    assert.ok(down < 1, 'шаг вниз уменьшает');

    applyMdZoomAction('reset');
    for (let i = 0; i < 40; i += 1) applyMdZoomAction('in');
    assert.equal(applyMdZoomAction('in'), MD_ZOOM_MAX, 'верхняя граница держится');
    applyMdZoomAction('reset');
    for (let i = 0; i < 40; i += 1) applyMdZoomAction('out');
    assert.equal(applyMdZoomAction('out'), MD_ZOOM_MIN, 'нижняя граница держится');
    const style = (globalThis as any).__mdStyle as Map<string, string>;
    assert.ok(
      (style.get('--md-font-size') ?? '').endsWith('px'),
      'значение применено к переменной масштаба',
    );
  });
});
