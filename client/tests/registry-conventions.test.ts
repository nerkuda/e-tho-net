/**
 * Сверка умолчаний реестра действий с пакетом конвенций 0.17.1 (задача
 * c2a0a7c4; требование «Умолчания действий реестра — пакет конвенций 0.17.1»
 * — мысль ad2229fd; требованиe db18bcd5 «Ctrl+K и Ctrl+цифры не назначаются»).
 *
 * Контракт:
 *  - у каждого действия реестра есть непустой набор умолчаний, сочетания
 *    канонические; жестовые записи (одна модификаторная клавиша, keyup-пара)
 *    назначаемыми сочетаниями не являются и в показ не попадают;
 *  - занятость внутри области без дублей (`chordConflicts` пуст для каждой
 *    области);
 *  - реализованные конвенции пакета `ad2229fd` совпадают с реестром;
 *  - `Ctrl+K` и `Ctrl+1..9` не назначаются; исключения нет — сброс масштаба
 *    холста переведён на `Ctrl+Alt+0` (ошибка 029452f3), а `Ctrl+0` освобождён
 *    командам зумирования Electron.
 *
 * Умолчания для конвенций, которых в коде нет (F7/Delete/Alt+Enter,
 * `Space`/`PgUp`/`PgDn` карты, `Ctrl+T`), реестр не получает: «висящих»
 * сочетаний не бывает — пакет требует реализации раньше умолчания.
 * `Insert` / `Shift+Insert` реализованы задачей c2abc15f (добавление мысли
 * вниз/вверх); `Insert` в списках и таблицах — механизм `list.add`.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  COMMENT_ACTION_DEFS,
  COMMENT_CLIPBOARD_ACTION_DEFS,
  DIALOG_ACTION_DEFS,
  FIELD_ACTION_DEFS,
  HOVER_PREVIEW_ACTION_DEFS,
  IMAGE_ZOOM_ACTION_DEFS,
  MENU_ACTION_DEFS,
  PUBLICATION_DOCUMENT_ACTION_DEFS,
  STRIP_ACTION_DEFS,
  SUGGEST_ACTION_DEFS,
  actionRegistryInternals,
  allActions,
  chordConflicts,
  defineActions,
} from '../src/renderer/lib/action-registry.js';
import { formatChord } from '../src/renderer/lib/chord-label.js';
import { normalizeChord } from '../src/renderer/lib/keymap.js';
import { keymapInternals } from '../src/renderer/lib/keymap.js';
import { PANEL_COMMAND_DEFS } from '../src/renderer/lib/panel-commands.js';
import { PALETTE_ACTION_DEFS } from '../src/renderer/lib/command-palette.js';
import { appInternals } from '../src/renderer/app.js';

/** Все наборы записей реестра: реестр + панели + палитра + глобальные `app.ts`. */
function registerAll(): void {
  actionRegistryInternals.reset();
  for (const defs of [
    COMMENT_ACTION_DEFS,
    COMMENT_CLIPBOARD_ACTION_DEFS,
    FIELD_ACTION_DEFS,
    DIALOG_ACTION_DEFS,
    MENU_ACTION_DEFS,
    STRIP_ACTION_DEFS,
    SUGGEST_ACTION_DEFS,
    IMAGE_ZOOM_ACTION_DEFS,
    HOVER_PREVIEW_ACTION_DEFS,
    PUBLICATION_DOCUMENT_ACTION_DEFS,
  ]) {
    defineActions(defs);
  }
  defineActions(PANEL_COMMAND_DEFS);
  defineActions(PALETTE_ACTION_DEFS);
  appInternals.registerGlobalActions();
}

/**
 * Реализованные конвенции пакета `ad2229fd`: действие → ожидаемые умолчания
 * (все входят в запись, порядок записи может содержать и парную форму ОС).
 */
const CONVENTIONS: ReadonlyArray<readonly [string, readonly string[]]> = [
  // Поле комментария и текущий элемент.
  ['comment.edit', ['F2']],
  ['comment.save', ['Ctrl+Enter']],
  ['comment.cancel', ['Escape']],
  ['comment.createFromSelection', ['Ctrl+Alt+Enter']],
  ['comment.createFromSection', ['Ctrl+Alt+Shift+Enter']],
  ['comment.copyAsText', ['Ctrl+Shift+C']],
  ['comment.cutAsText', ['Ctrl+Shift+X']],
  ['comment.pasteAsText', ['Ctrl+Shift+V']],
  ['comment.copy', ['Ctrl+C', 'Meta+C']],
  ['comment.cut', ['Ctrl+X', 'Meta+X']],
  ['comment.paste', ['Ctrl+V', 'Meta+V']],
  // Экраны workspace: Alt+Shift+1..5.
  ['screen.map', ['Alt+Shift+1']],
  ['screen.structures', ['Alt+Shift+2']],
  ['screen.chronicle', ['Alt+Shift+3']],
  // «Таймлапс» (задача f94af44b): новый вид продолжает ряд — Alt+Shift+6;
  // умолчания видов 1..5 пакета ad2229fd не переименовываются.
  ['screen.timelapse', ['Alt+Shift+6']],
  ['screen.publications', ['Alt+Shift+4']],
  ['screen.activity', ['Alt+Shift+5']],
  ['app.settings', ['Ctrl+,', 'Meta+,']],
  // Вкладки, панели, диалоги.
  ['tabs.closeCurrent', ['Ctrl+W', 'Meta+W']],
  ['tabs.network.next', ['Ctrl+Tab']],
  ['tabs.network.prev', ['Ctrl+Shift+Tab']],
  ['tabs.container.1', ['Alt+1']],
  ['tabs.container.7', ['Alt+7']],
  ['panel.next', ['F6']],
  ['panel.prev', ['Shift+F6']],
  ['panel.toggle', ['Space']],
  ['panel.collapse', ['Ctrl+ArrowUp', 'Meta+ArrowUp']],
  ['panel.expand', ['Ctrl+ArrowDown', 'Meta+ArrowDown']],
  // Карта и масштаб (ошибка 029452f3: Ctrl+Alt+… не конфликтует с зумом Electron).
  ['canvas.zoomIn', ['Ctrl+Alt+=']],
  ['canvas.zoomOut', ['Ctrl+Alt+-']],
  ['canvas.zoomReset', ['Ctrl+Alt+0']],
  // Команды и диалоги.
  ['app.commandPalette', ['Ctrl+F1']],
  ['app.shortcutEditor', ['Ctrl+F2']],
  // Снимок окна (волна 26, задача 9ad1ea8d, решение заказчика 28.12.2026):
  // Ctrl+F3 — глобальная команда вне ряда модальностей.
  ['app.screenshot', ['Ctrl+F3']],
  ['palette.configureShortcut', ['F2']],
  // Добавление мысли (решения заказчика 2026-12-06, задача c2abc15f); механизм
  // `list.add` (Insert в списках и таблицах) проверяет сторож guard-insert-add.
  ['thought.addChild', ['Insert']],
  ['thought.addParent', ['Shift+Insert']],
];

/** Нарушения запрета `Ctrl+K` и `Ctrl+1..9` в наборе действий. */
function reservedViolations(
  actions: ReadonlyArray<{ id: string; defaultChords: readonly string[] }>,
): string[] {
  const problems: string[] = [];
  for (const action of actions) {
    for (const chord of action.defaultChords) {
      const parsed = keymapInternals.parseChord(chord);
      // Запрещены именно Ctrl+цифра и Ctrl+K: сочетания с дополнительными
      // модификаторами (Ctrl+Shift+8, Ctrl+Alt+1, Ctrl+Shift+K) — другие
      // клавиши и под запрет не попадают.
      if (!parsed.mods.has('Ctrl') || parsed.mods.size !== 1) continue;
      const digit = /^[0-9]$/.test(parsed.key);
      if (!digit && parsed.key !== 'K') continue;
      problems.push(`${action.id}: ${chord} — зарезервированное сочетание`);
    }
  }
  return problems;
}

describe('умолчания реестра по пакету конвенций 0.17.1', () => {
  it('сочетания канонические; действие без сочетания — законная запись', () => {
    registerAll();
    const actions = allActions();
    assert.ok(actions.length > 0, 'реестр собран');
    for (const action of actions) {
      // Пустой набор — единственная форма действия БЕЗ клавиатурного сочетания
      // (ADR fc1f92c9, задача c81342e0): такое действие штатно исполняется
      // палитрой/кнопкой/меню либо совпадает по предикату события (свободный
      // ввод на карте, задача 06c04fd7, ADR eb39f13f). Прежний инвариант
      // «у каждого действия непустой набор» противоречил принятой модели.
      if (action.gesture === true) continue;
      for (const chord of action.defaultChords) {
        assert.equal(normalizeChord(chord), chord, `${action.id}: ${chord} каноническое`);
      }
    }
  });

  it('жестовые записи не являются назначаемыми сочетаниями', () => {
    registerAll();
    const gestures = allActions().filter((action) => action.gesture === true);
    assert.ok(gestures.length > 0, 'жестовые записи есть');
    for (const action of gestures) {
      for (const chord of action.defaultChords) {
        assert.equal(formatChord(chord), '', `${action.id}: жест не показывается как сочетание`);
      }
    }
  });

  it('занятость внутри каждой области без дублей', () => {
    registerAll();
    for (const scope of new Set(allActions().map((action) => action.scope))) {
      assert.deepEqual(chordConflicts(scope), [], `область ${scope}: конфликтов нет`);
    }
  });

  it('реализованные конвенции пакета совпадают с реестром', () => {
    registerAll();
    for (const [id, expected] of CONVENTIONS) {
      const action = allActions().find((candidate) => candidate.id === id);
      assert.ok(action !== undefined, `${id}: действие есть в реестре`);
      for (const chord of expected) {
        assert.ok(
          action.defaultChords.includes(chord),
          `${id}: умолчание ${chord} (есть ${action.defaultChords.join(', ')})`,
        );
      }
    }
  });

  it('Ctrl+K и Ctrl+1..9 не назначаются (исключений нет — Ctrl+0 освобождён)', () => {
    registerAll();
    assert.deepEqual(reservedViolations(allActions()), []);
  });

  it('детектор зарезервированных сочетаний краснеет на подложенном умолчании', () => {
    const probe = { id: 'probe.bad', defaultChords: ['Ctrl+5', 'Ctrl+K', 'Ctrl+Shift+8'] };
    assert.deepEqual(reservedViolations([probe]), [
      'probe.bad: Ctrl+5 — зарезервированное сочетание',
      'probe.bad: Ctrl+K — зарезервированное сочетание',
    ]);
    assert.deepEqual(
      reservedViolations([{ id: 'canvas.zoomReset', defaultChords: ['Ctrl+0'] }]),
      ['canvas.zoomReset: Ctrl+0 — зарезервированное сочетание'],
      'Ctrl+0 больше не исключение: он отдан зуму Electron (ошибка 029452f3)',
    );
  });
});
