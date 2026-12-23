/**
 * Полоса прогресса — фасад дизайн-системы `lib/ui/progress-bar.ts` (задача
 * 423a4288, Q17 техпроекта 6d4161de-1751-4a9a-992d-4042c55c07e1).
 *
 * Проверяются контракт ARIA и состояния: determinate (`aria-valuenow`/`min`/
 * `max`, ширина заливки), indeterminate (без `aria-valuenow`, класс-
 * модификатор), доступное имя через `aria-label` или `aria-labelledby`,
 * обрезка значения по границам и обязательность доступного имени.
 *
 * Дом — общий DOM-шим (`dom-shim.ts`).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';

(globalThis as any).document = {
  createElement: (tag: string) => new ShimElement(tag),
  createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
  documentElement: new ShimElement('html'),
  body: new ShimElement('body'),
};
(globalThis as any).window = (globalThis as any).window ?? {};

const {
  progressBar,
  PROGRESS_BAR_CLASS,
  PROGRESS_BAR_FILL_CLASS,
  PROGRESS_BAR_INDETERMINATE_CLASS,
} = await import('../src/renderer/lib/ui/progress-bar.js');

function fillWidth(root: HTMLElement): string {
  const fill = root.querySelector(`.${PROGRESS_BAR_FILL_CLASS}`) as ShimElement | null;
  assert.ok(fill !== null, 'у полосы есть заливка');
  return fill!.style.width;
}

describe('progressBar: ARIA и состояния (Q17)', () => {
  it('determinate: role=progressbar, aria-valuemin/max/now, aria-label и ширина заливки', () => {
    const bar = progressBar({ ariaLabel: 'Ход импорта', min: 0, max: 200, value: 50 });
    const root = bar.root as unknown as ShimElement;
    assert.equal(root.getAttribute('role'), 'progressbar');
    assert.equal(root.getAttribute('aria-label'), 'Ход импорта');
    assert.equal(root.getAttribute('aria-labelledby'), null);
    assert.equal(root.getAttribute('aria-valuemin'), '0');
    assert.equal(root.getAttribute('aria-valuemax'), '200');
    assert.equal(root.getAttribute('aria-valuenow'), '50');
    assert.equal(bar.value(), 50);
    assert.equal(fillWidth(bar.root), '25%');
    assert.equal(root.classList.contains(PROGRESS_BAR_CLASS), true);
    assert.equal(root.classList.contains(PROGRESS_BAR_INDETERMINATE_CLASS), false);
  });

  it('indeterminate: без aria-valuenow и с классом-модификатором', () => {
    const bar = progressBar({ ariaLabel: 'Импорт', indeterminate: true });
    const root = bar.root as unknown as ShimElement;
    assert.equal(root.getAttribute('role'), 'progressbar');
    assert.equal(root.getAttribute('aria-valuenow'), null);
    assert.equal(root.classList.contains(PROGRESS_BAR_INDETERMINATE_CLASS), true);
    assert.equal(bar.value(), null);
  });

  it('setValue обрезает значение по границам и обновляет ARIA и ширину', () => {
    const bar = progressBar({ ariaLabel: 'Импорт', min: 10, max: 110, value: 10 });
    const root = bar.root as unknown as ShimElement;
    bar.setValue(200);
    assert.equal(bar.value(), 110);
    assert.equal(root.getAttribute('aria-valuenow'), '110');
    assert.equal(fillWidth(bar.root), '100%');
    bar.setValue(-50);
    assert.equal(bar.value(), 10);
    assert.equal(root.getAttribute('aria-valuenow'), '10');
    assert.equal(fillWidth(bar.root), '0%');
    bar.setValue(60);
    assert.equal(root.getAttribute('aria-valuenow'), '60');
    assert.equal(fillWidth(bar.root), '50%');
  });

  it('setIndeterminate переключает состояние и восстанавливает aria-valuenow', () => {
    const bar = progressBar({ ariaLabel: 'Импорт', value: 30 });
    const root = bar.root as unknown as ShimElement;
    bar.setIndeterminate(true);
    assert.equal(root.getAttribute('aria-valuenow'), null);
    assert.equal(root.classList.contains(PROGRESS_BAR_INDETERMINATE_CLASS), true);
    assert.equal(bar.value(), null);
    bar.setValue(70);
    assert.equal(bar.value(), 70);
    assert.equal(root.getAttribute('aria-valuenow'), '70');
    assert.equal(root.classList.contains(PROGRESS_BAR_INDETERMINATE_CLASS), false);
    assert.equal(fillWidth(bar.root), '70%');
    bar.setIndeterminate(true);
    bar.setIndeterminate(false);
    assert.equal(root.getAttribute('aria-valuenow'), '70');
    assert.equal(root.classList.contains(PROGRESS_BAR_INDETERMINATE_CLASS), false);
  });

  it('aria-labelledby вместо aria-label', () => {
    const bar = progressBar({ ariaLabelledBy: 'import-progress-label' });
    const root = bar.root as unknown as ShimElement;
    assert.equal(root.getAttribute('aria-labelledby'), 'import-progress-label');
    assert.equal(root.getAttribute('aria-label'), null);
  });

  it('без доступного имени фасад падает', () => {
    assert.throws(() => progressBar({}), /aria-label|aria-labelledby/);
    assert.throws(() => progressBar({ ariaLabel: '   ' }), /aria-label|aria-labelledby/);
    assert.throws(
      () => progressBar({ ariaLabelledBy: '   ' }),
      /aria-label|aria-labelledby/,
    );
  });

  it('min/max по умолчанию 0..100, значение по умолчанию — min', () => {
    const bar = progressBar({ ariaLabel: 'Импорт' });
    const root = bar.root as unknown as ShimElement;
    assert.equal(root.getAttribute('aria-valuemin'), '0');
    assert.equal(root.getAttribute('aria-valuemax'), '100');
    assert.equal(root.getAttribute('aria-valuenow'), '0');
    assert.equal(fillWidth(bar.root), '0%');
  });
});
