/**
 * Сегментная маска поля даты (волна 27, ошибка 4341a02a, решение заказчика
 * 28.12.2026): `lib/date-field.ts` показывает ввод как три сегмента
 * `yyyy|MM|dd` с разделителями «-» — вид нативного `<input type="date">`, но
 * в фиксированном порядке год-месяц-день.
 *
 * Проверяется контракт компонента без движка раскладки (DOM-шим):
 *  • разметка маски — три сегмента year/month/day, два разделителя «-»,
 *    визуальный слой `aria-hidden`, фокус один (единственный `<input>`);
 *  • активный сегмент подсвечен классом `--active`, пустые показывают подсказку
 *    из существующего словарного ключа (новых строк словаря нет);
 *  • ввод цифр заполняет сегмент и переходит к следующему, лишние символы
 *    не вставляются, модификаторы не перехватываются;
 *  • ←/→ и Tab/Shift+Tab ходят по сегментам; на краю маски Tab не гасится
 *    (фокус штатно уходит дальше — обход панелей/F6 цел);
 *  • Backspace/Delete работают по активному сегменту;
 *  • частичный и невалидный ввод откатывается на `change`/`blur` как раньше,
 *    пустой — очищает; календарь и крестик очистки не изменились;
 *  • волна 28 (ошибка 581f5edb): `hideClear` скрывает крестик, `revertOnEmpty`
 *    возвращает прежнее значение при ручной очистке всех сегментов.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';
import {
  DATE_FIELD_CLEAR_CLASS,
  DATE_FIELD_MASK_CLASS,
  DATE_FIELD_PICK_CLASS,
  DATE_FIELD_SEGMENT_ACTIVE_CLASS,
  DATE_FIELD_SEGMENT_CLASS,
  DATE_FIELD_SEGMENT_EMPTY_CLASS,
  DATE_FIELD_SEPARATOR_CLASS,
  DATE_FIELD_SEGMENTS_CLASS,
  dateField,
} from '../src/renderer/lib/date-field.js';

/** Минимальный DOM-шим для компонента поля и его фасадов `lib/ui`. */
function installShim(): void {
  const body = new ShimElement('body');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (globalThis as any).document = {
    documentElement: new ShimElement('html'),
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    createTextNode: (text: string) => new ShimElement('#text', undefined, text),
    body,
    activeElement: body,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const win = ((globalThis as any).window ?? ((globalThis as any).window = {})) as Record<
    string,
    unknown
  >;
  win['setTimeout'] = setTimeout;
  win['clearTimeout'] = clearTimeout;
  win['innerWidth'] = 1200;
  win['innerHeight'] = 800;
  win['addEventListener'] = () => undefined;
  win['removeEventListener'] = () => undefined;
  win['dispatchEvent'] = () => undefined;
}

/** Событие клавиатуры с шпионом `preventDefault` (шим не хранит defaultPrevented). */
function keyEvent(key: string, opts: { shiftKey?: boolean; ctrlKey?: boolean; altKey?: boolean; metaKey?: boolean } = {}): {
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  prevented: boolean;
  preventDefault: () => void;
} {
  const event = {
    key,
    shiftKey: opts.shiftKey === true,
    ctrlKey: opts.ctrlKey === true,
    altKey: opts.altKey === true,
    metaKey: opts.metaKey === true,
    prevented: false,
    preventDefault(): void {
      event.prevented = true;
    },
  };
  return event;
}

/** Нажать клавишу на вводе; вернуть, было ли погашено событие. */
function press(input: ShimElement, key: string, opts: Parameters<typeof keyEvent>[1] = {}): boolean {
  const event = keyEvent(key, opts);
  input.emit('keydown', event);
  return event.prevented;
}

/** Напечатать последовательность клавиш. */
function type(input: ShimElement, keys: string): void {
  for (const ch of keys) press(input, ch);
}

function segmentsOf(root: ShimElement): ShimElement[] {
  return root.querySelectorAll(`.${DATE_FIELD_SEGMENT_CLASS}`);
}

function segment(root: ShimElement, name: 'year' | 'month' | 'day'): ShimElement {
  const found = segmentsOf(root).find((el) => el.getAttribute('data-segment') === name);
  assert.ok(found !== undefined, `сегмент ${name} на месте`);
  return found!;
}

function activeSegment(root: ShimElement): string | undefined {
  return segmentsOf(root)
    .find((el) => el.classList.contains(DATE_FIELD_SEGMENT_ACTIVE_CLASS))
    ?.getAttribute('data-segment') ?? undefined;
}

/** Тексты сегментов тройкой (год, месяц, день). */
function segmentTexts(root: ShimElement): [string, string, string] {
  return [
    segment(root, 'year').textContent,
    segment(root, 'month').textContent,
    segment(root, 'day').textContent,
  ];
}

describe('dateField: сегментная маска yyyy-MM-dd', () => {
  it('разметка: три сегмента year/month/day через «-», слой aria-hidden, фокус один', () => {
    installShim();
    const handle = dateField({ value: '2026-09-10', ariaLabel: 'Дата' });
    const root = handle.root as unknown as ShimElement;

    const mask = root.querySelector(`.${DATE_FIELD_MASK_CLASS}`);
    assert.ok(mask !== undefined, 'обёртка маски есть');
    const overlay = mask!.querySelector(`.${DATE_FIELD_SEGMENTS_CLASS}`);
    assert.ok(overlay !== undefined, 'визуальный слой сегментов есть');
    assert.equal(overlay!.getAttribute('aria-hidden'), 'true', 'слой сегментов скрыт от скринридера');
    assert.equal(overlay!.children.length, 5, 'год, «-», месяц, «-», день');
    assert.deepEqual(
      overlay!.children.map((c) => c.getAttribute('data-segment') ?? (c.className === DATE_FIELD_SEPARATOR_CLASS ? '-' : c.className)),
      ['year', '-', 'month', '-', 'day'],
      'порядок узлов маски',
    );
    assert.equal(
      overlay!.children.filter((c) => c.classList.contains(DATE_FIELD_SEGMENT_CLASS)).length,
      3,
      'три сегмента несут класс сегмента',
    );
    assert.deepEqual(
      segmentsOf(root).map((el) => el.getAttribute('data-segment')),
      ['year', 'month', 'day'],
      'порядок сегментов — yyyy-MM-dd',
    );
    assert.deepEqual(
      overlay!.children.filter((c) => c.className === DATE_FIELD_SEPARATOR_CLASS).map((c) => c.textContent),
      ['-', '-'],
      'разделители — «-»',
    );
    assert.equal(root.querySelectorAll('input').length, 1, 'единственный фокус поля — один input');
    assert.equal(segmentsOf(root).every((el) => el.tagName === 'span'), true, 'сегменты — не поля ввода');
    assert.deepEqual(segmentTexts(root), ['2026', '09', '10'], 'значение разложено по сегментам');
    assert.equal(handle.input.value, '2026-09-10', 'значение ввода сохранено');
    assert.equal(handle.input.inputMode, 'numeric');
  });

  it('пустые сегменты показывают подсказку из существующего ключа локали и помечены --empty', () => {
    installShim();
    const handle = dateField({});
    const root = handle.root as unknown as ShimElement;
    assert.deepEqual(segmentTexts(root), ['ГГГГ', 'ММ', 'ДД'], 'подсказка — части ключа dateField.placeholder.ggggMmDd');
    for (const el of segmentsOf(root)) {
      assert.equal(el.classList.contains(DATE_FIELD_SEGMENT_EMPTY_CLASS), true, 'пустой сегмент помечен');
    }
    assert.equal(activeSegment(root), 'year', 'по умолчанию активен год');
  });

  it('фокус подсвечивает активный сегмент; печать цифр заполняет его и переходит к следующему', () => {
    installShim();
    const seen: string[] = [];
    const handle = dateField({ onChange: (v) => seen.push(v) });
    const root = handle.root as unknown as ShimElement;
    const input = handle.input as unknown as ShimElement;
    input.focus();
    assert.equal(activeSegment(root), 'year', 'фокус встал на год');

    type(input, '2026');
    assert.equal(activeSegment(root), 'month', '4 цифры года — переход к месяцу');
    assert.equal(segment(root, 'year').textContent, '2026');
    assert.equal(segment(root, 'year').classList.contains(DATE_FIELD_SEGMENT_EMPTY_CLASS), false);
    assert.equal(handle.input.value, '2026', 'черновик года в значении ввода');
    assert.equal(seen.length, 0, 'до commit onChange не зовётся');

    type(input, '09');
    assert.equal(activeSegment(root), 'day', '2 цифры месяца — переход к дню');
    type(input, '13');
    assert.equal(segment(root, 'day').textContent, '13');
    assert.equal(handle.input.value, '2026-09-13', 'полный черновик yyyy-MM-dd');
    assert.equal(activeSegment(root), 'day', 'день — край маски');

    // change (уход фокуса) фиксирует валидную дату
    input.emit('change');
    assert.equal(handle.value(), '2026-09-13');
    assert.deepEqual(seen, ['2026-09-13'], 'onChange — один раз на валидную дату');
  });

  it('в активном сегменте следующая цифра заменяет сегмент целиком (как выделенный сегмент)', () => {
    installShim();
    const handle = dateField({ value: '2026-09-10' });
    const root = handle.root as unknown as ShimElement;
    const input = handle.input as unknown as ShimElement;
    input.focus();
    type(input, '2030');
    assert.equal(segment(root, 'year').textContent, '2030', 'новый год перезаписан');
    assert.equal(activeSegment(root), 'month');
    input.emit('change');
    assert.equal(handle.value(), '2030-09-10', 'месяц и день прежние');
  });

  it('прочие печатные символы и модификаторы не попадают в маску', () => {
    installShim();
    const handle = dateField({ value: '2026-09-10' });
    const root = handle.root as unknown as ShimElement;
    const input = handle.input as unknown as ShimElement;
    input.focus();
    const prevented = press(input, 'a');
    assert.equal(prevented, true, 'буква гасится');
    assert.deepEqual(segmentTexts(root), ['2026', '09', '10'], 'маска не изменилась');
    // Ctrl+A и прочие сочетания не перехватываем
    assert.equal(press(input, 'a', { ctrlKey: true }), false, 'Ctrl+A не гасится');
    assert.equal(press(input, '1', { ctrlKey: true }), false, 'Ctrl+1 не гасится');
    assert.equal(press(input, 'ArrowLeft', { altKey: true }), false, 'Alt+← не гасится');
  });

  it('←/→ ходят по сегментам и не выходят за края', () => {
    installShim();
    const handle = dateField({ value: '2026-09-10' });
    const root = handle.root as unknown as ShimElement;
    const input = handle.input as unknown as ShimElement;
    input.focus();
    assert.equal(activeSegment(root), 'year');
    press(input, 'ArrowLeft');
    assert.equal(activeSegment(root), 'year', 'левее года — край');
    press(input, 'ArrowRight');
    assert.equal(activeSegment(root), 'month');
    press(input, 'ArrowRight');
    assert.equal(activeSegment(root), 'day');
    press(input, 'ArrowRight');
    assert.equal(activeSegment(root), 'day', 'правее дня — край');
    press(input, 'ArrowLeft');
    assert.equal(activeSegment(root), 'month');
  });

  it('Tab/Shift+Tab ходят по сегментам; на краю маски Tab не гасится (обход не ломается)', () => {
    installShim();
    const handle = dateField({ value: '2026-09-10' });
    const root = handle.root as unknown as ShimElement;
    const input = handle.input as unknown as ShimElement;
    input.focus();

    // На первом сегменте Shift+Tab не гасится — фокус уходит к предыдущему контролу.
    assert.equal(press(input, 'Tab', { shiftKey: true }), false, 'Shift+Tab на краю не гасится');
    assert.equal(activeSegment(root), 'year');

    assert.equal(press(input, 'Tab'), true, 'Tab внутри маски гасится и ведёт к месяцу');
    assert.equal(activeSegment(root), 'month');
    assert.equal(press(input, 'Tab'), true, 'Tab ведёт ко дню');
    assert.equal(activeSegment(root), 'day');
    assert.equal(press(input, 'Tab'), false, 'Tab на последнем сегменте не гасится — фокус уходит дальше');
    assert.equal(activeSegment(root), 'day');
    assert.equal(press(input, 'Tab', { shiftKey: true }), true, 'Shift+Tab возвращает к месяцу');
    assert.equal(activeSegment(root), 'month');
  });

  it('Backspace удаляет последнюю цифру сегмента, в пустом — шаг назад; Delete очищает сегмент', () => {
    installShim();
    const handle = dateField({ value: '2026-09-10' });
    const root = handle.root as unknown as ShimElement;
    const input = handle.input as unknown as ShimElement;
    input.focus();
    press(input, 'ArrowRight'); // месяц
    press(input, 'Backspace');
    assert.equal(segment(root, 'month').textContent, '0', 'снята последняя цифра месяца');
    assert.equal(activeSegment(root), 'month', 'сегмент прежний');
    press(input, 'Backspace');
    assert.equal(segment(root, 'month').textContent, 'ММ', 'месяц опустел — подсказка');
    assert.equal(segment(root, 'month').classList.contains(DATE_FIELD_SEGMENT_EMPTY_CLASS), true);
    press(input, 'Backspace');
    assert.equal(activeSegment(root), 'year', 'Backspace в пустом сегменте шагает назад');
    press(input, 'Backspace');
    assert.equal(segment(root, 'year').textContent, '202', 'снята последняя цифра года');

    // Delete очищает активный сегмент целиком, соседние не трогает
    press(input, 'ArrowRight'); // месяц
    press(input, 'ArrowRight'); // день
    press(input, 'Delete');
    assert.equal(segment(root, 'day').textContent, 'ДД', 'день очищен');
    assert.equal(segment(root, 'year').textContent, '202', 'год не тронут');
    // невалидный черновик — откат к текущему значению
    input.emit('change');
    assert.equal(handle.value(), '2026-09-10', 'частичный черновик откатился');
    assert.deepEqual(segmentTexts(root), ['2026', '09', '10'], 'маска вернулась к значению поля');
  });

  it('частичный и невалидный ввод откатывается на change/blur, пустой — очищает', () => {
    installShim();
    const seen: string[] = [];
    const handle = dateField({ value: '2026-09-10', onChange: (v) => seen.push(v) });
    const root = handle.root as unknown as ShimElement;
    const input = handle.input as unknown as ShimElement;
    input.focus();

    // Частичный год + уход фокуса → откат, onChange не зовётся
    type(input, '202');
    assert.equal(handle.input.value, '202-09-10', 'черновик несёт недобранный год');
    input.blur();
    assert.equal(handle.value(), '2026-09-10', 'частичный год откатился');
    assert.deepEqual(segmentTexts(root), ['2026', '09', '10'], 'маска восстановлена');
    assert.deepEqual(seen, [], 'откат не порождает onChange');

    // Невалидная дата (13 месяц) → откат
    input.focus();
    type(input, '2026');
    type(input, '13');
    type(input, '40');
    assert.equal(handle.input.value, '2026-13-40');
    input.emit('change');
    assert.equal(handle.value(), '2026-09-10', 'невалидная дата откатилась');
    assert.deepEqual(seen, [], 'невалидная дата не применяется');

    // Очистка сегментов до пустого → commit очищает значение
    input.focus();
    press(input, 'Delete'); // год
    press(input, 'ArrowRight');
    press(input, 'Delete'); // месяц
    press(input, 'ArrowRight');
    press(input, 'Delete'); // день
    assert.equal(handle.input.value, '');
    input.emit('change');
    assert.equal(handle.value(), '', 'пустое поле — «не задано»');
    assert.deepEqual(seen, [''], 'очистка сообщает onChange пустое значение');
  });

  it('hideClear скрывает крестик, revertOnEmpty возвращает прежнее значение при ручной очистке', () => {
    installShim();
    const seen: string[] = [];
    const handle = dateField({
      value: '2026-09-10',
      hideClear: true,
      revertOnEmpty: true,
      onChange: (v) => seen.push(v),
    });
    const root = handle.root as unknown as ShimElement;
    const input = handle.input as unknown as ShimElement;
    assert.equal(root.querySelector(`.${DATE_FIELD_CLEAR_CLASS}`), null, 'крестик очистки скрыт');
    input.focus();
    press(input, 'Delete'); // год
    press(input, 'ArrowRight');
    press(input, 'Delete'); // месяц
    press(input, 'ArrowRight');
    press(input, 'Delete'); // день
    assert.equal(handle.input.value, '', 'черновик всех сегментов пуст');
    input.emit('change');
    assert.equal(handle.value(), '2026-09-10', 'ручная очистка вернула прежнее значение');
    assert.equal(handle.input.value, '2026-09-10');
    assert.deepEqual(segmentTexts(root), ['2026', '09', '10'], 'маска восстановлена');
    assert.deepEqual(seen, [], 'возврат прежнего значения не зовёт onChange');
    input.emit('blur');
    assert.equal(handle.value(), '2026-09-10', 'blur не очищает поле');
  });

  it('внешняя правка input.value (вставка/сценарий) обновляет сегменты', () => {
    installShim();
    const handle = dateField({ value: '2026-09-10' });
    const root = handle.root as unknown as ShimElement;
    const input = handle.input as unknown as ShimElement;
    input.value = '2027-01-05';
    input.emit('input');
    assert.deepEqual(segmentTexts(root), ['2027', '01', '05'], 'сегменты догнали внешнее значение');
    input.emit('change');
    assert.equal(handle.value(), '2027-01-05');
  });

  it('календарь и очистка работают как раньше: onPick обновляет сегменты, крестик очищает', async () => {
    installShim();
    const seen: string[] = [];
    const handle = dateField({
      value: '2026-09-10',
      onPick: async () => '2026-10-01',
      onChange: (v) => seen.push(v),
    });
    const root = handle.root as unknown as ShimElement;

    root.querySelector(`.${DATE_FIELD_PICK_CLASS}`)!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(handle.value(), '2026-10-01', 'дата календаря применена');
    assert.deepEqual(segmentTexts(root), ['2026', '10', '01'], 'маска показала дату календаря');
    assert.equal(handle.input.value, '2026-10-01');
    assert.deepEqual(seen, ['2026-10-01']);

    root.querySelector(`.${DATE_FIELD_CLEAR_CLASS}`)!.click();
    assert.equal(handle.value(), '', 'крестик очистил');
    assert.equal(handle.input.value, '');
    assert.deepEqual(segmentTexts(root), ['ГГГГ', 'ММ', 'ДД'], 'маска вернулась к подсказке');
    assert.equal(seen.at(-1), '', 'очистка сообщена');
  });

  it('setValue и setDisabled: значение раскладывается по сегментам, выключенное поле не вводится', () => {
    installShim();
    const seen: string[] = [];
    const handle = dateField({ value: '2026-09-10', onPick: async () => null, onChange: (v) => seen.push(v) });
    const root = handle.root as unknown as ShimElement;
    const input = handle.input as unknown as ShimElement;

    handle.setValue('2026-12-31');
    assert.equal(handle.value(), '2026-12-31');
    assert.deepEqual(segmentTexts(root), ['2026', '12', '31'], 'setValue обновил маску');
    assert.equal(handle.input.value, '2026-12-31');
    assert.deepEqual(seen, [], 'setValue не зовёт onChange');

    // невалидное setValue — пустое поле
    handle.setValue('2026-02-30');
    assert.equal(handle.value(), '');
    assert.deepEqual(segmentTexts(root), ['ГГГГ', 'ММ', 'ДД']);

    handle.setValue('2026-09-10');
    handle.setDisabled(true);
    assert.equal(root.classList.contains('date-field--disabled'), true, 'корень помечен выключенным');
    assert.equal(input.disabled, true, 'ввод выключен');
    assert.equal((root.querySelector(`.${DATE_FIELD_PICK_CLASS}`) as ShimElement).disabled, true, 'календарь выключен');
    assert.equal((root.querySelector(`.${DATE_FIELD_CLEAR_CLASS}`) as ShimElement).disabled, true, 'крестик выключен');
    input.focus();
    assert.equal(press(input, '2'), false, 'выключенное поле не обрабатывает клавиши');
    assert.deepEqual(segmentTexts(root), ['2026', '09', '10'], 'маска не изменилась');

    handle.setDisabled(false);
    assert.equal(root.classList.contains('date-field--disabled'), false);
    assert.equal(input.disabled, false);
  });

  it('клик по сегменту делает его активным (clientX попадает в прямоугольник)', () => {
    installShim();
    const handle = dateField({ value: '2026-09-10' });
    const root = handle.root as unknown as ShimElement;
    const input = handle.input as unknown as ShimElement;
    const rect = (left: number, right: number) => ({ left, top: 0, right, bottom: 20, width: right - left, height: 20 });
    segment(root, 'year').rect = rect(0, 40);
    segment(root, 'month').rect = rect(42, 70);
    segment(root, 'day').rect = rect(72, 100);
    input.focus();
    input.emit('click', { clientX: 55 });
    assert.equal(activeSegment(root), 'month', 'клик по месяцу активирует месяц');
    input.emit('click', { clientX: 90 });
    assert.equal(activeSegment(root), 'day', 'клик по дню активирует день');
  });
});
