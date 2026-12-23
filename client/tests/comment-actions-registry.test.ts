/**
 * Команды поля комментария — записи реестра действий (задача 631bf35d,
 * версия 0.17.1, требования f806ea75, 6b5ba293, 9fbc6041, 9564a82a).
 *
 * Контракт:
 *  - 41 запись области `comment-field`: 25 команд прежней таблицы
 *    `COMMENT_KEYMAP_DEFAULTS`, `comment.edit` (`F2`), `comment.save`
 *    (`Ctrl+Enter`), `comment.cancel` (`Esc`), пять команд задачи 70d8105d
 *    (создание мыслей из текста и буфер «как текст»), `comment.insertImage`
 *    (`Ctrl+Shift+B`, ошибка eb49417c), четыре команды вставки остатка меню
 *    поля (`comment.insertPublication`/`insertThoughtLink`/
 *    `insertThoughtTransclusion`/`insertTemplate`, ошибка d90a5e64) и три
 *    команды подменю «Прочие блочные» (`comment.table`/`comment.hr`/
 *    `comment.htmlComment`, ошибка a8ced902, ADR fc1f92c9) — без сочетаний;
 *    сочетания остальных канонические, занятость в области без дублей;
 *  - стандартные команды буфера (`comment.copy`/`cut`/`paste`) — тоже записи
 *    реестра (`COMMENT_CLIPBOARD_ACTION_DEFS`), но в диалог не выводятся, а по
 *    умолчанию отдают нажатие нативному пути (решение заказчика 2026-11-28);
 *  - контекст `comment-field` строится через `keymap.binding` — своих сочетаний
 *    модуль команд не объявляет;
 *  - пользовательское переопределение `comment.save` вытесняет умолчание:
 *    старый `Ctrl+Enter` перестаёт сохранять, новое сочетание — сохраняет
 *    (сценарий 8c504e1c);
 *  - карта `COMMENT_KEYMAP_DEFAULTS` — вид совместимости для подписей команд
 *    и CM6-перекрытия, выведенный из записей реестра (порядок и состав совпадают);
 *  - CM6-жест поля проверяет ДЕЙСТВУЮЩЕЕ сочетание из реестра
 *    (`commentEventMatches`), поэтому переопределение доходит до поля.
 */

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';

import {
  COMMENT_ACTION_DEFS,
  COMMENT_ACTION_SCOPE,
  COMMENT_CLIPBOARD_ACTION_DEFS,
  actionRegistryInternals,
  chordConflicts,
  getAction,
} from '../src/renderer/lib/action-registry.js';
import {
  COMMENT_KEYMAP_DEFAULTS,
  dispatchKeyEvent,
  keymapInternals,
  normalizeChord,
  pushKeyContext,
  runAction,
  setKeymapOverrides,
} from '../src/renderer/lib/keymap.js';
import {
  COMMENT_KEY_CONTEXT_ID,
  commentCommandsInternals,
  commentEventMatches,
  defineCommentKeyContext,
  pushCommentCommandHost,
} from '../src/renderer/editor/comment-commands.js';

/** Минимальное событие клавиатуры. */
interface FakeKeyEvent {
  key: string;
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  repeat: boolean;
  defaultPrevented: boolean;
  target: null;
  preventDefault(): void;
}

function keyEvent(init: Partial<FakeKeyEvent>): KeyboardEvent {
  const event: FakeKeyEvent = {
    key: init.key ?? '',
    code: init.code ?? '',
    ctrlKey: init.ctrlKey ?? false,
    altKey: init.altKey ?? false,
    shiftKey: init.shiftKey ?? false,
    metaKey: init.metaKey ?? false,
    repeat: init.repeat ?? false,
    defaultPrevented: init.defaultPrevented ?? false,
    target: null,
    preventDefault(): void {
      event.defaultPrevented = true;
    },
  };
  return event as unknown as KeyboardEvent;
}

const SAVE_DEFAULT = { key: 'Enter', code: 'Enter', ctrlKey: true } as const;
const SAVE_CUSTOM = {
  key: 'Enter',
  code: 'Enter',
  ctrlKey: true,
  altKey: true,
} as const;
const BOLD = { key: 'b', code: 'KeyB', ctrlKey: true } as const;

beforeEach(() => {
  keymapInternals.reset();
  actionRegistryInternals.reset();
  commentCommandsInternals.reset();
});

afterEach(() => {
  keymapInternals.reset();
  actionRegistryInternals.reset();
  commentCommandsInternals.reset();
});

/** Контекст поля объявлен, поле — текущий элемент; возвращает снятие. */
function enterFieldContext(): () => void {
  defineCommentKeyContext();
  return pushKeyContext(COMMENT_KEY_CONTEXT_ID);
}

/** Три пункта подменю «Прочие блочные» — записи без сочетаний (ошибка a8ced902). */
const CHORDLESS_IDS: ReadonlySet<string> = new Set([
  'comment.table',
  'comment.hr',
  'comment.htmlComment',
]);

describe('записи реестра команд поля комментария', () => {
  it('41 запись области comment-field: сочетания канонические, три — без сочетаний', async () => {
    defineCommentKeyContext();
    const { ru } = await import('../src/renderer/lib/locales/ru.js');
    const { en } = await import('../src/renderer/lib/locales/en.js');
    const { zh } = await import('../src/renderer/lib/locales/zh.js');
    const locales = [ru, en, zh] as unknown as Array<Record<string, string>>;
    assert.equal(
      COMMENT_ACTION_DEFS.length,
      41,
      '25 команд таблицы + правка/сохранение/отмена + пять команд задачи 70d8105d + «Вставить картинку…» + четыре команды меню вставки (d90a5e64) + три блочные команды без сочетаний (a8ced902)',
    );
    const ids = COMMENT_ACTION_DEFS.map((action) => action.id);
    assert.equal(new Set(ids).size, ids.length, 'id не повторяются');
    for (const action of COMMENT_ACTION_DEFS) {
      const registered = getAction(action.id);
      assert.ok(registered !== undefined, `${action.id} зарегистрировано`);
      assert.equal(registered?.scope, COMMENT_ACTION_SCOPE, `${action.id}: область поля`);
      assert.equal(registered?.class, undefined, `${action.id}: локальное действие без класса`);
      assert.equal(registered?.titleKey, `comment.cmd.${action.id.slice('comment.'.length)}`);
      assert.equal(registered?.scopeTitleKey, 'comment.scope.field');
      for (const locale of locales) {
        assert.ok(
          (locale[action.titleKey] ?? '').trim() !== '',
          `${action.id}: ключ названия ${action.titleKey} есть во всех локалях`,
        );
        assert.ok(
          (locale['comment.scope.field'] ?? '').trim() !== '',
          'ключ контекста есть во всех локалях',
        );
      }
      if (CHORDLESS_IDS.has(action.id)) {
        assert.deepEqual(
          registered?.defaultChords,
          [],
          `${action.id}: без сочетания (ADR fc1f92c9, ошибка a8ced902)`,
        );
      } else {
        assert.equal(registered?.defaultChords.length, 1, `${action.id}: одно умолчание`);
        const chord = registered?.defaultChords[0] ?? '';
        assert.equal(normalizeChord(chord), chord, `${action.id}: сочетание каноническое`);
      }
    }
    assert.deepEqual(chordConflicts(COMMENT_ACTION_SCOPE), [], 'занятость в области без дублей');
    assert.equal(getAction('comment.edit')?.defaultChords[0], 'F2');
    assert.equal(getAction('comment.save')?.defaultChords[0], 'Ctrl+Enter');
    assert.equal(getAction('comment.cancel')?.defaultChords[0], 'Escape');
    assert.equal(
      getAction('comment.insertImage')?.defaultChords[0],
      'Ctrl+Shift+B',
      'команда вставки картинки имеет умолчание Ctrl+Shift+B (ошибка eb49417c)',
    );
    // Остаток меню поля — записи реестра со свободными сочетаниями (ошибка
    // d90a5e64): колонка сочетания в меню и переназначение из редактора.
    assert.deepEqual(
      {
        insertPublication: getAction('comment.insertPublication')?.defaultChords[0],
        insertThoughtLink: getAction('comment.insertThoughtLink')?.defaultChords[0],
        insertThoughtTransclusion:
          getAction('comment.insertThoughtTransclusion')?.defaultChords[0],
        insertTemplate: getAction('comment.insertTemplate')?.defaultChords[0],
      },
      {
        insertPublication: 'Ctrl+Alt+Shift+P',
        insertThoughtLink: 'Ctrl+Alt+Shift+K',
        insertThoughtTransclusion: 'Ctrl+Alt+Shift+T',
        insertTemplate: 'Ctrl+Alt+Shift+M',
      },
      'четыре команды вставки остатка меню имеют свои умолчания',
    );
  });

  it('карта совместимости диалога совпадает с записями реестра', () => {
    defineCommentKeyContext();
    assert.deepEqual(
      Object.keys(COMMENT_KEYMAP_DEFAULTS),
      COMMENT_ACTION_DEFS.map((action) => action.id),
      'порядок и состав — как у записей реестра',
    );
    for (const action of COMMENT_ACTION_DEFS) {
      assert.equal(
        COMMENT_KEYMAP_DEFAULTS[action.id],
        action.defaultChords[0] ?? '',
        `${action.id}: значение выведено из реестра`,
      );
    }
  });
});

/**
 * Хост, записывающий вызовы команд поля: `runFieldCommand` возвращает `true`,
 * поэтому проверяется именно маршрут «сочетание → запись реестра → команда».
 */
function recordingHost(): {
  commands: string[];
  host: Parameters<typeof pushCommentCommandHost>[0];
} {
  const commands: string[] = [];
  return {
    commands,
    host: {
      getEditor: () => null,
      root: {} as HTMLElement,
      runFieldCommand: (command: string) => {
        commands.push(command);
        return true;
      },
    },
  };
}

describe('перенесённые в реестр команды поля (задача 70d8105d)', () => {
  it('три стандартные команды буфера зарегистрированы с нативными умолчаниями', () => {
    defineCommentKeyContext();
    assert.deepEqual(
      COMMENT_CLIPBOARD_ACTION_DEFS.map((action) => action.id),
      ['comment.copy', 'comment.cut', 'comment.paste'],
    );
    for (const action of COMMENT_CLIPBOARD_ACTION_DEFS) {
      const registered = getAction(action.id);
      assert.ok(registered !== undefined, `${action.id} зарегистрировано`);
      assert.equal(registered?.scope, COMMENT_ACTION_SCOPE, `${action.id}: область поля`);
      assert.deepEqual(registered?.defaultChords, action.defaultChords);
    }
    assert.deepEqual(getAction('comment.copy')?.defaultChords, ['Ctrl+C', 'Meta+C']);
  });

  it('нативные копирование/вырезание/вставка не перехватываются по умолчанию', () => {
    const { commands, host } = recordingHost();
    pushCommentCommandHost(host);
    const release = enterFieldContext();
    try {
      const native = keyEvent({ key: 'c', code: 'KeyC', ctrlKey: true });
      assert.equal(dispatchKeyEvent(native), false, 'Ctrl+C остаётся платформе');
      assert.equal(native.defaultPrevented, false, 'нативное копирование не съедено');
      assert.deepEqual(commands, [], 'команда реестра не запускалась');
    } finally {
      release();
    }
  });

  it('переназначенное сочетание исполняет команду буфера', () => {
    const { commands, host } = recordingHost();
    pushCommentCommandHost(host);
    const release = enterFieldContext();
    try {
      setKeymapOverrides({ 'comment.copy': 'Ctrl+Alt+C' });
      assert.equal(
        dispatchKeyEvent(keyEvent({ key: 'c', code: 'KeyC', ctrlKey: true, altKey: true })),
        true,
        'переназначенное сочетание перехвачено',
      );
      assert.deepEqual(commands, ['comment.copy'], 'исполнена команда той же записи');
    } finally {
      release();
    }
  });

  it('пять новых команд исполняют ту же команду поля, что и раньше', () => {
    const { commands, host } = recordingHost();
    pushCommentCommandHost(host);
    const release = enterFieldContext();
    try {
      assert.equal(
        dispatchKeyEvent(keyEvent({ key: 'Enter', code: 'Enter', ctrlKey: true, altKey: true })),
        true,
        'Ctrl+Alt+Enter — «Создать мысль из выделенного»',
      );
      assert.equal(
        dispatchKeyEvent(keyEvent({ key: 'c', code: 'KeyC', ctrlKey: true, shiftKey: true })),
        true,
        'Ctrl+Shift+C — «Копировать как текст»',
      );
      assert.deepEqual(
        commands,
        ['comment.createFromSelection', 'comment.copyAsText'],
        'действие реестра маршрутизирует в прежний реестр команд поля',
      );
    } finally {
      release();
    }
  });
});

describe('контекст comment-field строится из реестра', () => {
  it('привязки ссылаются на действия и не несут литеральных сочетаний', () => {
    let handled: string | null = null;
    pushCommentCommandHost({
      getEditor: () => null,
      root: {} as HTMLElement,
      runFieldCommand: (command) => {
        if (command !== 'comment.bold') return false;
        handled = 'comment.bold';
        return true;
      },
    });
    const release = enterFieldContext();
    try {
      const snapshot = keymapInternals.bindingsOf(COMMENT_KEY_CONTEXT_ID);
      assert.equal(snapshot.length, 44, '41 привязка команд + 3 стандартные команды буфера');
      for (const binding of snapshot) {
        assert.equal(binding.registry, true, `${binding.command}: из реестра`);
        assert.equal(binding.chord, undefined, `${binding.command}: без литерального сочетания`);
      }
      assert.equal(dispatchKeyEvent(keyEvent(BOLD)), true, 'Ctrl+B уходит в команду поля');
      assert.equal(handled, 'comment.bold');
    } finally {
      release();
    }
  });

  it('переопределение comment.save вытесняет умолчание (сценарий 8c504e1c)', () => {
    let saved = 0;
    pushCommentCommandHost({
      getEditor: () => null,
      root: {} as HTMLElement,
      runFieldCommand: (command) => {
        if (command !== 'comment.save') return false;
        saved += 1;
        return true;
      },
    });
    const release = enterFieldContext();
    try {
      // Умолчание: Ctrl+Enter сохраняет, новое сочетание ещё не назначено.
      assert.equal(dispatchKeyEvent(keyEvent(SAVE_DEFAULT)), true, 'Ctrl+Enter сохраняет');
      assert.equal(saved, 1);
      assert.equal(commentEventMatches('comment.save', keyEvent(SAVE_DEFAULT)), true);

      setKeymapOverrides({ 'comment.save': 'Ctrl+Alt+Enter' });
      assert.equal(dispatchKeyEvent(keyEvent(SAVE_DEFAULT)), false, 'прежнее сочетание молчит');
      assert.equal(saved, 1, 'умолчание больше не сохраняет');
      assert.equal(dispatchKeyEvent(keyEvent(SAVE_CUSTOM)), true, 'новое сочетание сохраняет');
      assert.equal(saved, 2);
      // CM6-жест поля следует тому же источнику, поэтому переопределение
      // доходит до поля, а прежнее сочетание — нет.
      assert.equal(commentEventMatches('comment.save', keyEvent(SAVE_DEFAULT)), false);
      assert.equal(commentEventMatches('comment.save', keyEvent(SAVE_CUSTOM)), true);
    } finally {
      release();
    }
  });

  it('три пункта подменю «Прочие блочные» — записи comment-field без сочетаний (ошибка a8ced902)', () => {
    defineCommentKeyContext();
    const blockMore = ['comment.table', 'comment.hr', 'comment.htmlComment'] as const;
    for (const id of blockMore) {
      const action = getAction(id);
      assert.ok(action !== undefined, `${id} зарегистрировано`);
      assert.equal(action?.scope, COMMENT_ACTION_SCOPE, `${id}: область comment-field`);
      assert.equal(action?.titleKey, `comment.cmd.${id.slice('comment.'.length)}`);
      assert.deepEqual(action?.defaultChords, [], `${id}: без клавиатурного сочетания`);
      assert.notEqual(action?.palette, false, `${id}: команда палитры, а не механизм`);
    }
  });

  it('runAction исполняет три блочные команды в контексте поля и молчит вне него', () => {
    const blockMore = ['comment.table', 'comment.hr', 'comment.htmlComment'] as const;
    const { commands, host } = recordingHost();
    pushCommentCommandHost(host);
    const release = enterFieldContext();
    try {
      for (const id of blockMore) {
        assert.equal(runAction(id), true, `${id} исполняется из контекста comment-field`);
      }
      assert.deepEqual([...commands], [...blockMore], 'вызваны ровно три команды поля');
    } finally {
      release();
    }
    assert.equal(runAction('comment.table'), false, 'вне контекста поля запись не адресуется');
  });

  it('переопределение comment.cancel меняет жест отмены', () => {
    const release = enterFieldContext();
    try {
      const escape = keyEvent({ key: 'Escape', code: 'Escape' });
      assert.equal(commentEventMatches('comment.cancel', escape), true, 'по умолчанию Escape');
      setKeymapOverrides({ 'comment.cancel': 'Ctrl+Alt+Escape' });
      assert.equal(commentEventMatches('comment.cancel', escape), false, 'умолчание вытеснено');
      assert.equal(
        commentEventMatches(
          'comment.cancel',
          keyEvent({ key: 'Escape', code: 'Escape', ctrlKey: true, altKey: true }),
        ),
        true,
        'новое сочетание отменяет',
      );
    } finally {
      release();
    }
  });
});
