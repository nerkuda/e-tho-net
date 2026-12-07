/**
 * Юнит-тесты форматтера отображения сочетаний (требование d88bd572, задача
 * ddaec9b0): порядок модификаторов, разделитель, символьные и именованные
 * клавиши, подмена раскладки, отсутствие/отказ `navigator.keyboard`, неполная
 * карта, жестовое сочетание.
 *
 * Раскладка в тестах подменяется `chordLabelInternals.setLayoutMap` — запрос к
 * настоящему `navigator.keyboard` не выполняется (в Node его нет).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

const { formatChord } = await import('../src/renderer/lib/chord-label.js');
const { chordLabelInternals } = await import('../src/renderer/lib/chord-label.js');
const { setLang } = await import('../src/renderer/lib/i18n.js');

const KEY_W = new Map([['KeyW', 'z']]);
const KEY_8 = new Map([['Digit8', '*']]);

/** Вернуть язык интерфейса в исходный после проверки перевода. */
function withLang(code: string, run: () => void): void {
  try {
    setLang(code);
    run();
  } finally {
    setLang('ru');
  }
}

describe('formatChord: порядок, разделитель, клавиша последней', () => {
  it('модификаторы идут в порядке Ctrl → Alt → Shift → Meta независимо от ввода', () => {
    chordLabelInternals.setLayoutMap(null);
    assert.equal(formatChord('Meta+Shift+Alt+Ctrl+K'), 'Ctrl+Alt+Shift+Meta+K');
    assert.equal(formatChord('Shift+Ctrl+Alt+Meta+K'), 'Ctrl+Alt+Shift+Meta+K');
  });

  it('разделитель «+», клавиша последней', () => {
    assert.equal(formatChord('Ctrl+Shift+O'), 'Ctrl+Shift+O');
    assert.equal(formatChord('alt+1'), 'Alt+1');
    assert.equal(formatChord('ctrl+='), 'Ctrl++');
  });

  it('знаки показываются человекочитаемо', () => {
    assert.equal(formatChord('Shift+8'), 'Shift+8');
    assert.equal(formatChord('Ctrl+-'), 'Ctrl+−');
  });

  it('numpad и платформенный модификатор — из решения заказчика', () => {
    chordLabelInternals.setLayoutMap(null);
    assert.equal(formatChord('Ctrl+Add'), 'Ctrl+Num +');
    assert.equal(formatChord('Ctrl+Subtract'), 'Ctrl+Num −');
    // macOS: Meta — это Cmd; вторая форма в строку не попадает.
    assert.equal(formatChord('Meta+B', 'darwin'), 'Cmd+B');
    assert.equal(formatChord('Meta+B', 'win32'), 'Meta+B');
    assert.equal(formatChord('Ctrl+Shift+=', 'darwin'), 'Ctrl+Shift++');
  });
});

describe('formatChord: подписи из словаря', () => {
  it('именованные клавиши и модификаторы — из словаря языка', () => {
    chordLabelInternals.setLayoutMap(null);
    assert.equal(formatChord('Alt+Space'), 'Alt+Пробел');
    assert.equal(formatChord('Escape'), 'Esc');
    assert.equal(formatChord('PageUp'), 'PgUp');
    assert.equal(formatChord('F5'), 'F5');
  });

  it('английский и китайский словари подставляются тем же вызовом', () => {
    chordLabelInternals.setLayoutMap(null);
    withLang('en', () => assert.equal(formatChord('Alt+Space'), 'Alt+Space'));
    withLang('zh', () => assert.equal(formatChord('Alt+Space'), 'Alt+空格'));
    withLang('zh', () => assert.equal(formatChord('Enter'), '回车'));
  });
});

describe('formatChord: раскладка пользователя', () => {
  it('подпись печатной клавиши берётся из раскладки (AZERTY: KeyW → Z)', () => {
    chordLabelInternals.setLayoutMap(KEY_W);
    assert.equal(formatChord('Ctrl+W'), 'Ctrl+Z');
    chordLabelInternals.setLayoutMap(KEY_8);
    assert.equal(formatChord('Shift+8'), 'Shift+*');
  });

  it('кода нет в неполной карте — каноническое en-имя, без пустой строки', () => {
    chordLabelInternals.setLayoutMap(KEY_W);
    assert.equal(formatChord('Ctrl+Q'), 'Ctrl+Q');
    assert.equal(formatChord('Ctrl+Shift+O'), 'Ctrl+Shift+O');
  });

  it('раскладки нет (fallback) — канонические имена', () => {
    chordLabelInternals.resetLayout();
    // В Node `navigator.keyboard` отсутствует: запрос не выполняется, подписи
    // остаются каноническими, исключений нет.
    assert.equal(formatChord('Ctrl+W'), 'Ctrl+W');
    assert.equal(formatChord('Alt+ArrowUp'), 'Alt+↑');
  });

  it('отказ getLayoutMap — тот же fallback, без исключения', async () => {
    chordLabelInternals.resetLayout();
    const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        keyboard: {
          getLayoutMap: () => Promise.reject(new Error('not supported')),
        },
      },
    });
    try {
      assert.equal(formatChord('Ctrl+W'), 'Ctrl+W');
      await new Promise((resolve) => setTimeout(resolve, 0));
      assert.equal(formatChord('Ctrl+W'), 'Ctrl+W', 'после отказа — каноническое имя');
    } finally {
      if (saved === undefined) delete (globalThis as { navigator?: unknown }).navigator;
      else Object.defineProperty(globalThis, 'navigator', saved);
      chordLabelInternals.resetLayout();
    }
  });

  it('готовность раскладки уведомляет подписчиков и меняет подпись', async () => {
    chordLabelInternals.resetLayout();
    const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        keyboard: {
          getLayoutMap: () => Promise.resolve(new Map([['KeyW', 'z']])),
        },
      },
    });
    const { onChordLabelLayoutReady } = await import('../src/renderer/lib/chord-label.js');
    let ready = 0;
    const unsubscribe = onChordLabelLayoutReady(() => {
      ready += 1;
    });
    try {
      assert.equal(formatChord('Ctrl+W'), 'Ctrl+W', 'до ответа — каноническое имя');
      await new Promise((resolve) => setTimeout(resolve, 0));
      assert.equal(ready, 1, 'подписчик получил уведомление');
      assert.equal(formatChord('Ctrl+W'), 'Ctrl+Z', 'после ответа — подпись раскладки');
    } finally {
      unsubscribe();
      if (saved === undefined) delete (globalThis as { navigator?: unknown }).navigator;
      else Object.defineProperty(globalThis, 'navigator', saved);
      chordLabelInternals.resetLayout();
    }
  });
});

describe('formatChord: жестовые и пустые сочетания', () => {
  it('одна модификаторная клавиша — пустая строка', () => {
    assert.equal(formatChord('Ctrl'), '');
    assert.equal(formatChord('Meta'), '');
    assert.equal(formatChord(''), '');
  });
});
