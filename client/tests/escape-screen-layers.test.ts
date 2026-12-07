/**
 * Слои экранов в общем реестре Escape (требование a5ebf4f1, задача e320c0ad).
 *
 * Всплывающие слои экранов подчиняются тому же реестру, что меню и диалоги:
 *   • пикер сети регистрирует свой слой при показе и снимает при закрытии;
 *   • меню переполнения вкладок ▾N открывается общей фабрикой меню — слой
 *     регистрирует она, у кнопки своего обработчика Escape нет;
 *   • порядок закрытия строго LIFO: одно нажатие — ровно один (верхний) слой.
 *
 * Проверка — контракт источников (слои не заводят второго механизма, ADR
 * b420b08c, сторож guard-keymap-single-point) и поведение реестра на тех же
 * идентификаторах слоёв, что используют экраны.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, it } from 'node:test';

/* eslint-disable @typescript-eslint/no-explicit-any */

const keymap = await import('../src/renderer/lib/keymap.js');

const RENDERER = path.resolve(import.meta.dirname, '..', 'src', 'renderer');

function source(relative: string): string {
  return readFileSync(path.join(RENDERER, relative), 'utf8');
}

/** Событие Escape: минимум полей, которые читает диспетчер. */
function escapeEvent(): any {
  const event: any = {
    key: 'Escape',
    code: 'Escape',
    repeat: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    defaultPrevented: false,
    preventDefault(): void {
      event.defaultPrevented = true;
    },
  };
  return event;
}

beforeEach(() => keymap.keymapInternals.reset());

describe('экраны: слои Escape — в общем реестре (a5ebf4f1)', () => {
  it('пикер сети регистрирует слой при показе и снимает при закрытии', () => {
    const code = source('screens/tabs/picker.ts');
    assert.match(
      code,
      /escapeOverlay \?\?= pushKeyOverlay\(\{ id: 'picker', onEscape: \(\) => closePicker\(\) \}\);/,
      'пикер входит в реестр на открытии',
    );
    assert.match(code, /escapeOverlay\.release\(\);/, 'запись снимается на закрытии');
    assert.doesNotMatch(
      code,
      /addEventListener\(\s*'keydown'/,
      'своего keydown-обработчика у пикера нет',
    );
  });

  it('меню переполнения ▾N открывается общей фабрикой меню, без своего Escape', () => {
    const code = source('screens/tabs/tab-overflow.ts');
    assert.match(code, /showMenuAt\(/, 'меню ▾N строит общая фабрика lib/menu');
    assert.match(code, /closeMenu\(\)/, 'закрытие — тем же механизмом меню');
    assert.doesNotMatch(
      code,
      /addEventListener\(\s*'keydown'/,
      'кнопка ▾N не слушает клавиатуру сама',
    );
    assert.doesNotMatch(code, /Escape/, 'Escape не разбирается в компоненте слоя');
  });

  it('одно нажатие закрывает ровно верхний слой: ▾N над меню', () => {
    const closed: string[] = [];
    // Слои открываются в том же порядке, что и на экране: сначала меню карты
    // (общая фабрика), поверх него — меню переполнения вкладок.
    const menu = keymap.pushKeyOverlay({
      id: 'menu',
      onEscape: () => {
        closed.push('menu');
      },
    });
    const overflow = keymap.pushKeyOverlay({
      id: 'tabs-overflow',
      onEscape: () => {
        closed.push('tabs-overflow');
        overflow.release();
      },
    });

    assert.equal(keymap.resolveEscapeOverlay(escapeEvent()), true);
    assert.deepEqual(closed, ['tabs-overflow'], 'первое нажатие — только ▾N');
    assert.equal(keymap.resolveEscapeOverlay(escapeEvent()), true);
    assert.deepEqual(closed, ['tabs-overflow', 'menu'], 'второе нажатие — меню под ним');
    menu.release();
  });

  it('пикер поверх меню закрывается первым, меню остаётся живым', () => {
    const closed: string[] = [];
    const menu = keymap.pushKeyOverlay({
      id: 'menu',
      onEscape: () => {
        closed.push('menu');
      },
    });
    const picker = keymap.pushKeyOverlay({
      id: 'picker',
      onEscape: () => {
        closed.push('picker');
        picker.release();
      },
    });

    keymap.resolveEscapeOverlay(escapeEvent());
    assert.deepEqual(closed, ['picker']);
    assert.equal(keymap.resolveEscapeOverlay(escapeEvent()), true);
    assert.deepEqual(closed, ['picker', 'menu'], 'нижележащий слой дождался своего нажатия');
    menu.release();
  });

  it('снятый слой пикера не «съедает» нажатие у экрана', () => {
    const picker = keymap.pushKeyOverlay({ id: 'picker', onEscape: () => undefined });
    picker.release();
    assert.equal(
      keymap.resolveEscapeOverlay(escapeEvent()),
      false,
      'пустой реестр отдаёт Escape экрану',
    );
  });
});
