/**
 * `Escape` отменяет начатое перетаскивание облачка (ошибка 43eb86a2, элемент
 * спеки 93644512 «Перетаскивание облачка по холсту»).
 *
 * Требование: `Escape` во время жеста снимает перетаскивание — облачко-призрак,
 * подсветка цели и состояние жеста убираются, бросок не выполняется, повторные
 * нажатия (auto-repeat) игнорируются. Обработчик жеста стоит ВЫШЕ глобального
 * `Escape`: слои, открытые до перетаскивания (меню строки дропдауна — с него
 * жест и начинается), тем же нажатием не закрываются.
 *
 * Почему тест гоняет диспетчер, а не только модуль жеста: `Escape` разрешается
 * единой точкой (`lib/keymap.ts`, ADR b420b08c) — сначала реестр всплывающих
 * слоёв, затем стек контекстов. До фикса жест жил ТОЛЬКО контекстом: меню,
 * открытое раньше, забирало нажатие первым, а контекст клавиатурной навигации
 * холста, положенный на стек при фокусе хоста (`canvas/kbd-nav.ts`), оказывался
 * выше контекста жеста и съедал `Escape` (снимал каретку вместо отмены).
 *
 * Красная фаза до фикса:
 *  - «меню открыто до перетаскивания» — `Escape` закрывал меню, жест оставался;
 *  - «контекст каретки выше жеста» — нажатие уходило в `canvas.escape`, жест
 *    оставался;
 *  - «новый жест после отмены» — после неудавшейся отмены `gesture` не
 *    освобождался, и следующий mousedown игнорировался.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';

const keymap = await import('../src/renderer/lib/keymap.js');
const drag = await import('../src/renderer/canvas/drag-cloud.js');

interface Stage {
  win: ShimElement;
  body: ShimElement;
  chip: ShimElement;
  /** Сколько раз панели получили «жест закончен» (снятие маркера вставки). */
  ends: number;
}

/**
 * Окно/документ/`getComputedStyle` для жеста. `accessors` ставит
 * `wireCloudDrag` — в приложении его зовёт монтаж холста; без него mousemove
 * жеста не активирует (перетаскивание из списка начинается только на карте).
 */
function installStage(): Stage {
  const win = new ShimElement('window');
  const body = new ShimElement('body');
  (globalThis as any).window = win;
  (globalThis as any).document = {
    body,
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    documentElement: { style: {} },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    querySelector: () => null,
    elementFromPoint: () => null,
    activeElement: null,
  };
  (globalThis as any).getComputedStyle = () => ({ getPropertyValue: () => '' });
  drag.wireCloudDrag(new ShimElement('div') as unknown as HTMLElement, {
    getZoneOrder: () => [],
  });
  const stage: Stage = {
    win,
    body,
    chip: new ShimElement('div', 'prop-ref-cloud'),
    ends: 0,
  };
  drag.registerDropActions({ onDragEnd: () => (stage.ends += 1) });
  drag.wireExternalDragSource(stage.chip as unknown as HTMLElement, 'A', 'field-chip');
  return stage;
}

/** mousedown на источнике: начало жеста (как нажатие пользователя). */
function press(stage: Stage, x = 10, y = 10): { defaultPrevented: boolean } {
  const state = { defaultPrevented: false };
  stage.chip.emit('mousedown', {
    button: 0,
    clientX: x,
    clientY: y,
    target: stage.chip,
    preventDefault: () => {
      state.defaultPrevented = true;
    },
    stopPropagation: () => undefined,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
  });
  return state;
}

/** Сдвиг указателя за порог: жест становится активным (призрак + подсветка). */
function move(stage: Stage, x = 140, y = 150): void {
  stage.win.emit('mousemove', {
    clientX: x,
    clientY: y,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
  });
}

/** Отпускание кнопки — бросок либо обычный клик. */
function release(stage: Stage): void {
  stage.win.emit('mouseup', { clientX: 140, clientY: 150, shiftKey: false });
}

/** Минимальное событие `Escape`, которое читает диспетчер. */
function escapeEvent(repeat = false): any {
  const event: any = {
    key: 'Escape',
    code: 'Escape',
    repeat,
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

/** Видимое состояние жеста: активен, призрак на месте, источник приглушён. */
function dragState(stage: Stage): { active: boolean; ghosts: number; dimmed: boolean } {
  return {
    active: stage.body.classList.contains('cloud-dragging'),
    ghosts: stage.body.findAll('drag-ghost').length,
    dimmed: stage.chip.classList.contains('drag-source'),
  };
}

/** Снять жест, если кейс упал до его завершения (модульный `gesture` — на файл). */
function finish(stage: Stage): void {
  release(stage);
  stage.body.classList.remove('cloud-dragging');
  stage.chip.classList.remove('drag-source');
}

afterEach(() => {
  (globalThis as any).document = undefined;
  (globalThis as any).window = undefined;
});

describe('Escape отменяет перетаскивание облачка (43eb86a2)', () => {
  it('жест — верхний слой: меню, открытое до перетаскивания, не закрывается', () => {
    const stage = installStage();
    const menuCalls: string[] = [];
    // Слой меню, открытый ДО жеста — ровно так начинается перетаскивание строки
    // дропдауна (`fromMenu`).
    const menu = keymap.pushKeyOverlay({
      id: 'menu',
      onEscape: () => {
        menuCalls.push('menu');
      },
    });
    try {
      assert.equal(press(stage).defaultPrevented, true, 'mousedown источника принят');
      move(stage);
      assert.equal(dragState(stage).active, true, 'условие кейса: жест активен');

      const event = escapeEvent();
      assert.equal(keymap.dispatchKeyEvent(event), true, 'Escape обработан диспетчером');
      assert.equal(event.defaultPrevented, true, 'нажатие помечено съеденным');

      assert.deepEqual(menuCalls, [], 'меню, открытое до перетаскивания, не закрыто');
      assert.deepEqual(
        dragState(stage),
        { active: false, ghosts: 0, dimmed: false },
        'жест снят: призрак и подсветка убраны, состояние очищено',
      );
      assert.equal(stage.ends, 1, 'панели уведомлены о конце жеста (маркер вставки снят)');
      release(stage);
      assert.equal(stage.ends, 1, 'отпускание после отмены бросок не выполняет');
    } finally {
      menu.release();
      finish(stage);
    }
  });

  it('контекст клавиатурной навигации холста не отбирает Escape у жеста', () => {
    const stage = installStage();
    let cursorCleared = 0;
    // Контекст каретки — как `canvas/kbd-nav.ts`: кладётся на стек при фокусе
    // хоста, то есть ПОСЛЕ контекста жеста, и до фикса оказывался выше него.
    // Порядок важен: mousedown соединяет жест, затем хост получает фокус
    // (`focusin`), и его контекст ложится поверх.
    keymap.defineKeyContext({
      id: 'canvas-kbd-nav-test',
      bindings: [
        {
          command: 'canvas.escape',
          chord: 'Escape',
          run: () => {
            cursorCleared += 1;
            return true;
          },
        },
      ],
    });
    let releaseCtx: (() => void) | null = null;
    try {
      press(stage);
      releaseCtx = keymap.pushKeyContext('canvas-kbd-nav-test');
      move(stage);
      assert.equal(dragState(stage).active, true, 'условие кейса: жест активен');

      const event = escapeEvent();
      assert.equal(keymap.dispatchKeyEvent(event), true, 'Escape обработан');
      assert.equal(cursorCleared, 0, 'каретка не тронута — нажатие принадлежит жесту');
      assert.equal(dragState(stage).active, false, 'жест отменён');
    } finally {
      releaseCtx?.();
      finish(stage);
    }
  });

  it('повторные нажатия (auto-repeat) жест не трогают и отменяют его один раз', () => {
    const stage = installStage();
    try {
      press(stage);
      move(stage);
      const repeat = escapeEvent(true);
      assert.equal(keymap.dispatchKeyEvent(repeat), false, 'auto-repeat не обработан');
      assert.equal(dragState(stage).active, true, 'жест жив после повтора');

      assert.equal(keymap.dispatchKeyEvent(escapeEvent()), true, 'одиночное нажатие отменяет');
      assert.equal(dragState(stage).active, false);
      assert.equal(stage.ends, 1, 'отмена ровно одна');
    } finally {
      finish(stage);
    }
  });

  it('после отмены жест можно начать заново, а Escape снова принадлежит слоям', () => {
    const stage = installStage();
    const lowerCalls: string[] = [];
    const lower = keymap.pushKeyOverlay({
      id: 'lower',
      onEscape: () => {
        lowerCalls.push('lower');
      },
    });
    try {
      press(stage);
      move(stage);
      keymap.dispatchKeyEvent(escapeEvent());
      assert.equal(dragState(stage).active, false, 'первое нажатие отменило жест');

      // Слой жеста снят: следующее нажатие снова достаётся нижнему слою.
      assert.equal(keymap.dispatchKeyEvent(escapeEvent()), true, 'Escape у слоя под жестом');
      assert.deepEqual(lowerCalls, ['lower'], 'слой под жестом получил нажатие после отмены');

      // Состояние модуля очищено: новый mousedown снова начинает жест.
      const second = press(stage);
      assert.equal(second.defaultPrevented, true, 'новый жест принимается');
      move(stage);
      assert.equal(dragState(stage).active, true, 'новый жест активен');
    } finally {
      lower.release();
      finish(stage);
    }
  });
});
