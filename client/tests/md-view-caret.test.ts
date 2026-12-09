/**
 * Юнит-тесты маппинга выделения просмотра в диапазон исходника markdown
 * (0.12.1, задача 189da39e; требование bac754e4, ADR ee4e721b).
 *
 * Проверяются контракты `sourceRangeFromSelection` из `editor/markdown-field.ts`:
 *  - для размеченного рендера (`@etn/markdown` с `sourceMap`) выделение DOM
 *    переводится в смещения исходника (лист — 1:1 внутри, блок — от якоря
 *    `data-md-after`);
 *  - узлы вне размеченного рендера дают `null` — поле откатывается к
 *    каретке в конец (старое поведение);
 *  - `null`-узлы (выделение потеряно) тоже дают `null`.
 *
 * DOM-shim, как в соседних тестах поля (`clipboard-system.test.ts`):
 * `markdown-field.ts` тянет граф модулей рендерера, читающий `window`/
 * `document` при импорте. Дерево рендера строится вручную — резолвер
 * `sourceOffsetFromCaret` структурный и раскладку не требует.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  expandTransclusions,
  MD_SOURCE_AFTER_ATTR,
  MD_SOURCE_END_ATTR,
  MD_SOURCE_LEAF_ATTR,
  MD_SOURCE_SHIFT_ATTR,
  MD_SOURCE_START_ATTR,
} from '@etn/markdown';

import { ShimElement } from './dom-shim.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

/** Минимальный `document`/`window` шим — до первого импорта поля. */
function shimDom(): void {
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    body: new ShimElement('body'),
    documentElement: { style: {} },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    querySelector: () => null,
    activeElement: null,
  };
  const win = ((globalThis as any).window ?? ((globalThis as any).window = {})) as Record<
    string,
    unknown
  >;
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
}

shimDom();
const {
  buildExpandedSourceMap,
  commentViewEntrySelection,
  commentViewSelectionSourceRange,
  commentViewSelectionStart,
  firstVisibleCommentBlock,
  mapViewOffsetToSource,
  outerRefStartForNested,
  sourceRangeFromSelection,
  transclusionBlockInfo,
  viewSelectionOffsets,
  viewSelectionToSourceRange,
} = await import('../src/renderer/editor/markdown-field.js');
const { transclusionInternals } = await import('../src/renderer/editor/transclusion.js');

/** Текстовый узел структурной модели резолвера. */
function textNode(value: string): any {
  return { nodeType: 3, textContent: value, parentNode: null, childNodes: null };
}

/** Элемент с `data-md-*` атрибутами; `children` прописывает `parentNode`. */
function element(attrs: Record<string, string>, children: any[]): any {
  const node: any = {
    nodeType: 1,
    getAttribute: (name: string) => attrs[name] ?? null,
    parentNode: null,
    childNodes: children,
    get textContent(): string {
      return children.map((c) => c.textContent ?? '').join('');
    },
  };
  for (const child of children) child.parentNode = node;
  return node;
}

/**
 * Дерево рендера фрагмента `абзац с ==меткой== хвост`:
 * блок `<p data-md-start=0 data-md-end=25>`, лист `<mark>` над «меткой».
 */
function annotatedParagraph(): { root: any; paragraph: any; mark: any; tail: any } {
  const lead = textNode('абзац с ');
  const mark = element(
    {
      [MD_SOURCE_START_ATTR]: '10',
      [MD_SOURCE_END_ATTR]: '16',
      [MD_SOURCE_LEAF_ATTR]: '1',
      [MD_SOURCE_AFTER_ATTR]: '18',
    },
    [textNode('меткой')],
  );
  const space = textNode(' ');
  const tail = textNode('хвост');
  const paragraph = element(
    { [MD_SOURCE_START_ATTR]: '0', [MD_SOURCE_END_ATTR]: '25' },
    [lead, mark, space, tail],
  );
  const root = element({}, [paragraph]);
  return { root, paragraph, mark, tail };
}

describe('маппинг выделения просмотра в исходник (189da39e)', () => {
  it('клик внутри листа даёт смещение start + символов до каретки', () => {
    const { mark } = annotatedParagraph();
    const range = sourceRangeFromSelection(
      { node: mark.childNodes[0], offset: 2 },
      { node: mark.childNodes[0], offset: 6 },
    );
    assert.deepEqual(range, { anchor: 12, head: 16 });
  });

  it('карта сдвига листа компенсирует escape/HTML-entity (ошибка 1b9cf949)', () => {
    // `**a \* b**`: диапазон видимого текста [2, 8), `\*` короче исходника на 1.
    const text = textNode('a * b');
    const strong = element(
      {
        [MD_SOURCE_START_ATTR]: '2',
        [MD_SOURCE_END_ATTR]: '8',
        [MD_SOURCE_LEAF_ATTR]: '1',
        [MD_SOURCE_SHIFT_ATTR]: '3:1',
      },
      [text],
    );
    element({ [MD_SOURCE_START_ATTR]: '0', [MD_SOURCE_END_ATTR]: '10' }, [strong]);
    // Каретка на `b` (4-й отрисованный символ) → 2 + 4 + 1 = 7 (истина).
    const range = sourceRangeFromSelection({ node: text, offset: 4 }, { node: text, offset: 4 });
    assert.deepEqual(range, { anchor: 7, head: 7 });
    // До укороченного прогона сдвиг не применяется.
    const before = sourceRangeFromSelection({ node: text, offset: 2 }, { node: text, offset: 2 });
    assert.deepEqual(before, { anchor: 4, head: 4 });
  });

  it('блочная карта сдвига компенсирует escape/HTML-entity вне конструкции (49ebba76)', () => {
    // `a &amp; b`: диапазон блока [0, 9), `&amp;` короче исходника на 4.
    const text = textNode('a & b');
    const paragraph = element(
      {
        [MD_SOURCE_START_ATTR]: '0',
        [MD_SOURCE_END_ATTR]: '9',
        [MD_SOURCE_SHIFT_ATTR]: '3:4',
      },
      [text],
    );
    element({}, [paragraph]);
    // Каретка на `b` (4-й отрисованный символ) → 0 + 4 + 4 = 8 (истина).
    const range = sourceRangeFromSelection({ node: text, offset: 4 }, { node: text, offset: 4 });
    assert.deepEqual(range, { anchor: 8, head: 8 });
    // До укороченного прогона сдвиг не применяется.
    const before = sourceRangeFromSelection({ node: text, offset: 2 }, { node: text, offset: 2 });
    assert.deepEqual(before, { anchor: 2, head: 2 });
  });

  it('блок с вложенной конструкцией: сдвиг после анкера суммируется один раз (49ebba76)', () => {
    // `**x** &amp; b`: анкер strong.after=5 на отрисованном 3, entity — за ним.
    const lead = textNode('a ');
    const strong = element(
      {
        [MD_SOURCE_START_ATTR]: '2',
        [MD_SOURCE_END_ATTR]: '3',
        [MD_SOURCE_LEAF_ATTR]: '1',
        [MD_SOURCE_AFTER_ATTR]: '5',
      },
      [textNode('x')],
    );
    const tail = textNode(' & b');
    const paragraph = element(
      {
        [MD_SOURCE_START_ATTR]: '0',
        [MD_SOURCE_END_ATTR]: '13',
        [MD_SOURCE_SHIFT_ATTR]: '4:4',
      },
      [lead, strong, tail],
    );
    element({}, [paragraph]);
    // Каретка на `b`: отрисовано 6 символов, база — анкер (source 5, rendered 3)
    // → 5 + (6 - 3) + 4 = 12.
    const range = sourceRangeFromSelection({ node: tail, offset: 3 }, { node: tail, offset: 3 });
    assert.deepEqual(range, { anchor: 12, head: 12 });
  });

  it('сдвиг ДО анкера не применяется повторно — guard `at > baseRendered` (49ebba76)', () => {
    // `a &amp; **x** b`: entity стоит ДО конструкции, её сдвиг ({at:3, delta:4})
    // уже поглощён анкером strong.after=13 на отрисованном 5. Если guard
    // `entry.at > baseRendered` снять, дельта применится второй раз и каретка
    // перед `b` уедет с 14 на 18.
    const lead = textNode('a & ');
    const strong = element(
      {
        [MD_SOURCE_START_ATTR]: '10',
        [MD_SOURCE_END_ATTR]: '11',
        [MD_SOURCE_LEAF_ATTR]: '1',
        [MD_SOURCE_AFTER_ATTR]: '13',
      },
      [textNode('x')],
    );
    const tail = textNode(' b');
    const paragraph = element(
      {
        [MD_SOURCE_START_ATTR]: '0',
        [MD_SOURCE_END_ATTR]: '15',
        [MD_SOURCE_SHIFT_ATTR]: '3:4',
      },
      [lead, strong, tail],
    );
    element({}, [paragraph]);
    // Каретка перед `b`: отрисовано 6, база — анкер (rendered 5, source 13)
    // → 13 + (6 - 5) = 14; повторного применения дельты нет.
    const range = sourceRangeFromSelection({ node: tail, offset: 1 }, { node: tail, offset: 1 });
    assert.deepEqual(range, { anchor: 14, head: 14 });
  });

  it('клик на уровне блока отсчитывается от предыдущего data-md-after', () => {
    const { tail } = annotatedParagraph();
    // «хвост» — после ' ' (15-й отрисованный символ), якорь mark.after=18.
    const range = sourceRangeFromSelection(
      { node: tail, offset: 0 },
      { node: tail, offset: 5 },
    );
    assert.deepEqual(range, { anchor: 19, head: 24 });
  });

  it('скрытый прогон (HTML-комментарий) на границе анкера компенсируется включительно (29aa3108)', () => {
    // `**a ==c==<!--x--> b**`: скрытый прогон рендерится нулём символов и
    // начинается ровно на границе анкера вложенной конструкции, поэтому его
    // сдвиг применяется в т.ч. при `at === baseRendered`.
    const tail = textNode('cd');
    const anchored = element({ [MD_SOURCE_AFTER_ATTR]: '10' }, []);
    const paragraph = element(
      {
        [MD_SOURCE_START_ATTR]: '0',
        [MD_SOURCE_END_ATTR]: '30',
        [MD_SOURCE_SHIFT_ATTR]: '2:5!',
      },
      [textNode('ab'), anchored, tail],
    );
    element({}, [paragraph]);
    const range = sourceRangeFromSelection({ node: tail, offset: 1 }, { node: tail, offset: 1 });
    // base=10, caret=3, baseRendered=2 → 10 + 1 + 5 = 16.
    assert.deepEqual(range, { anchor: 16, head: 16 });
  });

  it('узлы вне размеченного рендера дают null (откат к каретке в конец)', () => {
    const plain = element({}, [textNode('обычный html')]);
    assert.equal(
      sourceRangeFromSelection(
        { node: plain.childNodes[0], offset: 0 },
        { node: plain.childNodes[0], offset: 3 },
      ),
      null,
    );
  });

  it('потерянное выделение (null-узлы) даёт null', () => {
    assert.equal(
      sourceRangeFromSelection({ node: null, offset: 0 }, { node: null, offset: 0 }),
      null,
    );
  });
});

/* ------------------------------------------------------------------------- *
 * Просмотр с трансклюзиями (ошибка 0fdd8c86)
 * ------------------------------------------------------------------------- */

const TR_ID = '8e0d670e-de61-4da7-b13e-9232cd1c6ca5';

/** Развёрнутый текст просмотра с маркерами (как его строит поле: expandWithLoader). */
function expandOnce(raw: string, body: string): string {
  return expandTransclusions(raw, () => ({ found: true, body_md: body }), { markers: true });
}

/**
 * Блок `<p>` с разметкой позиций развёрнутого текста над `text`: имитирует
 * узел рендера просмотра, по которому пришёл двойной клик.
 */
function expandedBlock(expStart: number, text: string): any {
  return element(
    { [MD_SOURCE_START_ATTR]: String(expStart), [MD_SOURCE_END_ATTR]: String(expStart + text.length) },
    [textNode(text)],
  );
}

describe('просмотр с трансклюзией: смещения развёртки → исходник (0fdd8c86)', () => {
  const raw = `Перед блоком.\n\n![[#${TR_ID}]]\n\nПосле блока.\n`;
  const expanded = expandOnce(raw, 'Текст источника.\n\nВторой абзац источника.');

  it('без трансклюзий карта не строится (прежнее поведение)', () => {
    const plain = 'Просто текст без развёртки.\n';
    assert.equal(buildExpandedSourceMap(plain, plain), null);
    assert.equal(buildExpandedSourceMap('', ''), null);
  });

  it('неразвёрнутый фрагмент переводится 1:1 (в место клика)', () => {
    const map = buildExpandedSourceMap(raw, expanded);
    assert.ok(map !== null);
    const expStart = expanded.indexOf('После блока.');
    const srcStart = raw.indexOf('После блока.');
    assert.ok(expStart > raw.indexOf('После блока.'), 'развёртка сдвигает позицию хвоста');
    for (let k = 0; k <= 'После блока.'.length; k += 1) {
      assert.equal(mapViewOffsetToSource(map!, expStart + k), srcStart + k);
    }
  });

  it('двойной клик по хвосту входит в правку с кареткой в месте клика', () => {
    const map = buildExpandedSourceMap(raw, expanded);
    assert.ok(map !== null);
    const expStart = expanded.indexOf('После блока.');
    // «блока» — 2-й и последующие символы слова; клик на границе символов слова.
    const word = 'блока';
    const expWordStart = expStart + 'После '.length;
    const block = expandedBlock(expStart, 'После блока.');
    const range = sourceRangeFromSelection(
      { node: block.childNodes[0], offset: 'После '.length },
      { node: block.childNodes[0], offset: 'После '.length + word.length },
      map!,
    );
    assert.deepEqual(range, {
      anchor: raw.indexOf('После блока.') + 'После '.length,
      head: raw.indexOf('После блока.') + 'После '.length + word.length,
    });
    // и без карты смещение осталось бы в координатах развёртки (регресс не вернулся)
    assert.equal(expWordStart, expStart + 'После '.length);
  });

  it('клик внутри развёрнутого блока ведёт к ссылке-трансклюзии', () => {
    const map = buildExpandedSourceMap(raw, expanded);
    assert.ok(map !== null);
    const refStart = raw.indexOf('![[');
    const inside = expanded.indexOf('Текст источника');
    assert.equal(mapViewOffsetToSource(map!, inside), refStart);
    assert.equal(mapViewOffsetToSource(map!, inside + 3), refStart);
  });

  it('вложенные трансклюзии и отсутствующий источник разбираются', () => {
    const inner = `Внутренний.\n\n![[#${TR_ID}]]\n`;
    const nested = expandOnce(raw, inner);
    const mapNested = buildExpandedSourceMap(raw, nested);
    assert.ok(mapNested !== null);
    assert.equal(
      mapViewOffsetToSource(mapNested!, nested.indexOf('После блока.')),
      raw.indexOf('После блока.'),
    );

    const missing = expandTransclusions(raw, () => ({ found: false, body_md: '' }), {
      markers: true,
    });
    const mapMissing = buildExpandedSourceMap(raw, missing);
    assert.ok(mapMissing !== null);
    assert.equal(
      mapViewOffsetToSource(mapMissing!, missing.indexOf('После блока.')),
      raw.indexOf('После блока.'),
    );
  });
});

/* ------------------------------------------------------------------------- *
 * Вложенные трансклюзии: клик внутри вложенного блока (ошибка 5ecb9f0b)
 * ------------------------------------------------------------------------- */

const NESTED_A = 'aaaaaaaa-1111-4111-8111-111111111111';
const NESTED_B = 'bbbbbbbb-2222-4222-8222-222222222222';
const NESTED_C = 'cccccccc-3333-4333-8333-333333333333';

/**
 * Развёртка трёх уровней: комментарий ссылается на A, A — на B, B — на C.
 * Возвращает исходник поля и развёрнутый текст с вложенными блоками.
 */
function expandThreeLevels(): { raw: string; expanded: string } {
  const raw = `Перед блоком.\n\n![[#${NESTED_A}]]\n\nПосле блока.\n`;
  const bodies: Record<string, string> = {
    [NESTED_A]: `Внешний текст.\n\n![[#${NESTED_B}]]\n\nХвост A.\n`,
    [NESTED_B]: `Глубокий текст.\n\n![[#${NESTED_C}]]\n\nХвост B.\n`,
    [NESTED_C]: `Самый глубокий.\n`,
  };
  return {
    raw,
    expanded: expandTransclusions(raw, (id) => ({ found: id in bodies, body_md: bodies[id] ?? '' }), {
      markers: true,
    }),
  };
}

describe('просмотр с трансклюзией: вложенные блоки (5ecb9f0b)', () => {
  it('клик во внешней части блока ведёт к внешней ссылке, во вложенный — не схлопывается', () => {
    const { raw, expanded } = expandThreeLevels();
    const map = buildExpandedSourceMap(raw, expanded);
    assert.ok(map !== null);
    const outerRef = raw.indexOf('![[');
    // Текст внешнего блока вне вложенных блоков — ссылка внешней трансклюзии.
    assert.equal(mapViewOffsetToSource(map!, expanded.indexOf('Внешний текст.')), outerRef);
    assert.equal(mapViewOffsetToSource(map!, expanded.indexOf('Хвост A.')), outerRef);
    // Вложенный текст (2-й и 3-й уровень) в body_md поля отсутствует — позиции нет,
    // и карта НЕ схлопывает её на внешнюю ссылку (регресс ошибки 5ecb9f0b).
    assert.equal(raw.includes('Глубокий текст.'), false, 'развёртка заменяет вложенную ссылку блоком');
    assert.equal(mapViewOffsetToSource(map!, expanded.indexOf('Глубокий текст.')), null);
    assert.equal(mapViewOffsetToSource(map!, expanded.indexOf('Самый глубокий.')), null);
    assert.equal(mapViewOffsetToSource(map!, expanded.indexOf('Хвост B.')), null);
    // Вне блоков — прежнее поведение 1:1 (ошибка 0fdd8c86).
    assert.equal(
      mapViewOffsetToSource(map!, expanded.indexOf('После блока.')),
      raw.indexOf('После блока.'),
    );
  });

  it('двойной клик внутри вложенного блока даёт null (каретка не на внешней ссылке)', () => {
    const { raw, expanded } = expandThreeLevels();
    const map = buildExpandedSourceMap(raw, expanded);
    assert.ok(map !== null);
    const nestedStart = expanded.indexOf('Глубокий текст.');
    const block = expandedBlock(nestedStart, 'Глубокий текст.');
    const range = sourceRangeFromSelection(
      { node: block.childNodes[0], offset: 0 },
      { node: block.childNodes[0], offset: 'Глубокий'.length },
      map!,
    );
    assert.equal(range, null);
  });

  it('двойной клик во внешней части блока по-прежнему входит в правку на внешней ссылке', () => {
    const { raw, expanded } = expandThreeLevels();
    const map = buildExpandedSourceMap(raw, expanded);
    assert.ok(map !== null);
    const expStart = expanded.indexOf('Внешний текст.');
    const block = expandedBlock(expStart, 'Внешний текст.');
    const range = sourceRangeFromSelection(
      { node: block.childNodes[0], offset: 0 },
      { node: block.childNodes[0], offset: 'Внешний'.length },
      map!,
    );
    assert.deepEqual(range, { anchor: raw.indexOf('![['), head: raw.indexOf('![[') });
  });
});

/* ------------------------------------------------------------------------- *
 * Вложенный блок из просмотра: вход в правку источника (ошибка 23570aef)
 * ------------------------------------------------------------------------- */

describe('просмотр с трансклюзией: двойной клик по вложенному блоку (23570aef)', () => {
  it('клик во вложенном блоке даёт позицию ВНЕШНЕЙ ссылки (2-й и 3-й уровень)', () => {
    const { raw, expanded } = expandThreeLevels();
    const map = buildExpandedSourceMap(raw, expanded);
    assert.ok(map !== null);
    const outerRef = raw.indexOf('![[');
    // Внешняя часть внешнего блока — не вложенный: прежнее поведение.
    assert.equal(outerRefStartForNested(map!, expanded.indexOf('Внешний текст.')), null);
    assert.equal(outerRefStartForNested(map!, expanded.indexOf('Хвост A.')), null);
    // 2-й и 3-й уровень — вложенные блоки: дают позицию внешней ссылки контейнера.
    assert.equal(outerRefStartForNested(map!, expanded.indexOf('Глубокий текст.')), outerRef);
    assert.equal(outerRefStartForNested(map!, expanded.indexOf('Самый глубокий.')), outerRef);
    assert.equal(outerRefStartForNested(map!, expanded.indexOf('Хвост B.')), outerRef);
    // Вне блоков — прежнее поведение 1:1.
    assert.equal(outerRefStartForNested(map!, expanded.indexOf('После блока.')), null);
  });

  it('смещения выделения просмотра дают координаты развёртки для вложенного блока', () => {
    const { raw, expanded } = expandThreeLevels();
    void raw;
    const nestedStart = expanded.indexOf('Глубокий текст.');
    const block = expandedBlock(nestedStart, 'Глубокий текст.');
    const view = viewWithSelection(
      { node: block.childNodes[0], offset: 0 },
      { node: block.childNodes[0], offset: 'Глубокий'.length },
    );
    const offsets = viewSelectionOffsets(view);
    assert.deepEqual(offsets, { from: nestedStart, to: nestedStart + 'Глубокий'.length });
    const map = buildExpandedSourceMap(raw, expanded);
    assert.equal(outerRefStartForNested(map!, offsets!.from), raw.indexOf('![['));
  });

  it('transclusionBlockInfo читает источник, раздел и глубину обёртки', () => {
    const el = new ShimElement('div');
    el.setAttribute('data-transclusion-source', NESTED_B);
    el.setAttribute('data-transclusion-depth', '2');
    el.setAttribute('data-transclusion-section', 'Раздел B');
    assert.deepEqual(transclusionBlockInfo(el as unknown as Element), {
      sourceId: NESTED_B,
      section: 'Раздел B',
      depth: 2,
    });
    // Внешний блок без раздела — глубина 1, раздел null.
    const outer = new ShimElement('div');
    outer.setAttribute('data-transclusion-source', NESTED_A);
    outer.setAttribute('data-transclusion-depth', '1');
    assert.deepEqual(transclusionBlockInfo(outer as unknown as Element), {
      sourceId: NESTED_A,
      section: null,
      depth: 1,
    });
    // Не обёртка блока трансклюзии.
    assert.equal(transclusionBlockInfo(new ShimElement('div') as unknown as Element), null);
    assert.equal(transclusionBlockInfo(null), null);
  });
});

/* ------------------------------------------------------------------------- *
 * Склейка renderView → viewMap → selectionInView (ошибка 3e74715f)
 * ------------------------------------------------------------------------- */

/**
 * Фейковое поле просмотра: `ownerDocument.getSelection` отдаёт заданное
 * выделение, `contains` определяет, внутри ли поля его концы. Проверяется сам
 * шов `viewSelectionToSourceRange` — та же функция, что зовёт `selectionInView`
 * по двойному клику.
 */
function viewWithSelection(
  anchor: { node: any; offset: number },
  focus: { node: any; offset: number },
  inside = true,
  selectedText?: string,
): any {
  const selection: any = {
    rangeCount: 1,
    anchorNode: anchor.node,
    anchorOffset: anchor.offset,
    focusNode: focus.node,
    focusOffset: focus.offset,
    isCollapsed: selectedText === '',
  };
  // Текст выделения доступен только когда задан явно: без него шов ведёт себя
  // как прежде (пробельность не определяется — ошибка 0e39d301).
  if (selectedText !== undefined) selection.toString = () => selectedText;
  return { contains: () => inside, ownerDocument: { getSelection: () => selection } };
}

describe('просмотр с трансклюзией: склейка viewMap → selectionInView (3e74715f)', () => {
  const raw = `Перед блоком.\n\n![[#${TR_ID}]]\n\nПосле блока.\n`;
  const body = 'Текст источника.\n\nВторой абзац источника.';
  const loader = (): Promise<{ found: boolean; title: string; body_md: string }> =>
    Promise.resolve({ found: true, title: 'Источник', body_md: body });

  /** Прод-путь renderView: развёртка `expandWithLoader` → карта смещений. */
  async function renderViewMap(): Promise<{ expanded: string; map: NonNullable<ReturnType<typeof buildExpandedSourceMap>> }> {
    const { text } = await transclusionInternals.expandWithLoader(raw, loader);
    const map = buildExpandedSourceMap(raw, text);
    assert.ok(map !== null, 'карта развёртки построена — как в renderView');
    return { expanded: text, map };
  }

  it('двойной клик вне развёрнутого блока входит в правку в месте клика', async () => {
    const { expanded, map } = await renderViewMap();
    const expStart = expanded.indexOf('После блока.');
    const srcStart = raw.indexOf('После блока.');
    const block = expandedBlock(expStart, 'После блока.');
    const view = viewWithSelection(
      { node: block.childNodes[0], offset: 'После '.length },
      { node: block.childNodes[0], offset: 'После '.length + 'блока'.length },
    );

    assert.deepEqual(viewSelectionToSourceRange(view, map), {
      anchor: srcStart + 'После '.length,
      head: srcStart + 'После '.length + 'блока'.length,
    });
  });

  it('двойной клик внутри развёрнутого блока ведёт к ссылке-трансклюзии', async () => {
    const { expanded, map } = await renderViewMap();
    const refStart = raw.indexOf('![[');
    const inside = expanded.indexOf('Текст источника');
    const block = expandedBlock(inside, 'Текст источника.');
    const view = viewWithSelection(
      { node: block.childNodes[0], offset: 0 },
      { node: block.childNodes[0], offset: 'Текст'.length },
    );

    assert.deepEqual(viewSelectionToSourceRange(view, map), { anchor: refStart, head: refStart });
  });

  it('выделение вне поля просмотра не даёт офсета (вход в правку без каретки)', async () => {
    const { expanded, map } = await renderViewMap();
    const inside = expanded.indexOf('Текст источника');
    const block = expandedBlock(inside, 'Текст источника.');
    const view = viewWithSelection(
      { node: block.childNodes[0], offset: 0 },
      { node: block.childNodes[0], offset: 3 },
      false,
    );

    assert.equal(viewSelectionToSourceRange(view, map), undefined);
  });

  it('без развёртки карты нет — смещение берётся из разметки как есть', () => {
    const plain = 'Просто текст без развёртки.\n';
    const start = plain.indexOf('текст');
    const block = expandedBlock(start, 'текст');
    const view = viewWithSelection(
      { node: block.childNodes[0], offset: 0 },
      { node: block.childNodes[0], offset: 'текст'.length },
    );

    assert.deepEqual(viewSelectionToSourceRange(view, null), {
      anchor: start,
      head: start + 'текст'.length,
    });
  });
});

/* ------------------------------------------------------------------------- *
 * Пустое/пробельное выделение просмотра (ошибка 0e39d301)
 * ------------------------------------------------------------------------- */

describe('двойной клик по пустому месту: каретка без выделения (0e39d301)', () => {
  it('двойной клик по слову выделяет диапазон слова', () => {
    const start = 10;
    const block = expandedBlock(start, 'слово хвост');
    const view = viewWithSelection(
      { node: block.childNodes[0], offset: 0 },
      { node: block.childNodes[0], offset: 'слово'.length },
      true,
      'слово',
    );

    assert.deepEqual(viewSelectionToSourceRange(view, null), {
      anchor: start,
      head: start + 'слово'.length,
    });
  });

  it('двойной клик по пробелам даёт пустое выделение (каретка в месте клика)', () => {
    const start = 10;
    const block = expandedBlock(start, 'слово  хвост');
    // Браузер выделил прогон из двух пробелов (индексы 5..7).
    const view = viewWithSelection(
      { node: block.childNodes[0], offset: 5 },
      { node: block.childNodes[0], offset: 7 },
      true,
      '  ',
    );

    assert.deepEqual(viewSelectionToSourceRange(view, null), { anchor: start + 5, head: start + 5 });
  });

  it('двойной клик по переводам строк тоже схлопывает выделение', () => {
    const start = 40;
    const block = expandedBlock(start, 'a\n\nb');
    const view = viewWithSelection(
      { node: block.childNodes[0], offset: 1 },
      { node: block.childNodes[0], offset: 3 },
      true,
      '\n\n',
    );

    assert.deepEqual(viewSelectionToSourceRange(view, null), { anchor: start + 1, head: start + 1 });
  });

  it('пустое (collapsed) выделение остаётся кареткой без выделения', () => {
    const start = 20;
    const block = expandedBlock(start, 'текст');
    const view = viewWithSelection(
      { node: block.childNodes[0], offset: 2 },
      { node: block.childNodes[0], offset: 2 },
      true,
      '',
    );

    assert.deepEqual(viewSelectionToSourceRange(view, null), { anchor: start + 2, head: start + 2 });
  });
});

/* ------------------------------------------------------------------------- *
 * F2 «на той же позиции» и Ctrl+↑/↓: узел каретки просмотра (задача 155b521c)
 * ------------------------------------------------------------------------- */

describe('позиция входа F2 из просмотра комментария (155b521c, 2d32fa15)', () => {
  /** Блок разметки единого рендерера: `data-md-start` + прямоугольник. */
  function viewBlock(start: number, top: number, extra: Record<string, unknown> = {}): any {
    return {
      nodeType: 1,
      getAttribute: (name: string) => (name === MD_SOURCE_START_ATTR ? String(start) : null),
      getBoundingClientRect: () => ({
        left: 0,
        top,
        right: 100,
        bottom: top + 10,
        width: 100,
        height: 10,
      }),
      classList: { contains: () => false },
      parentElement: null,
      ...extra,
    };
  }

  /** Просмотр с блоками, необязательным выделением и прямоугольником. */
  function plainView(
    blocks: any[],
    selection: any = null,
    rect: { top: number; height: number } = { top: 100, height: 50 },
  ): any {
    return {
      ownerDocument: { getSelection: () => selection },
      querySelectorAll: () => blocks,
      getBoundingClientRect: () => ({
        left: 0,
        top: rect.top,
        right: 100,
        bottom: rect.top + rect.height,
        width: 100,
        height: rect.height,
      }),
      scrollTop: 0,
      clientHeight: rect.height,
      contains: () => true,
    };
  }

  it('без выделения — первый ВИДИМЫЙ блок; поле не видно — первый блок', () => {
    const first = viewBlock(10, 0);
    const visible = viewBlock(50, 120);
    const view = plainView([first, visible]);
    assert.equal(firstVisibleCommentBlock(view), visible, 'верхняя граница в видимой части');
    assert.deepEqual(commentViewEntrySelection(view, null, ''), { anchor: 50, head: 50 });

    const hidden = plainView([first, visible], null, { top: 0, height: 0 });
    assert.equal(firstVisibleCommentBlock(hidden), first, 'поле не видно — первый блок');
  });

  it('пробельное выделение считается отсутствующим и даёт первый видимый блок', () => {
    const first = viewBlock(10, 0);
    const visible = viewBlock(50, 120);
    const blank = {
      rangeCount: 1,
      anchorNode: first,
      focusNode: first,
      anchorOffset: 0,
      focusOffset: 3,
      isCollapsed: false,
      toString: () => '   ',
    };
    const view = plainView([first, visible], blank);
    assert.equal(commentViewSelectionStart(view), null, 'пробельное выделение — не каретка');
    assert.deepEqual(commentViewEntrySelection(view, null, ''), { anchor: 50, head: 50 });
  });

  it('непустое выделение переводится в диапазон исходника', () => {
    const start = 30;
    const block = expandedBlock(start, 'слово');
    const view: any = {
      ...viewWithSelection(
        { node: block.childNodes[0], offset: 1 },
        { node: block.childNodes[0], offset: 4 },
        true,
        'лов',
      ),
      querySelectorAll: () => [block],
      getBoundingClientRect: () => ({ top: 0, bottom: 20, height: 20, left: 0, right: 100 }),
      scrollTop: 0,
      clientHeight: 20,
    };
    assert.deepEqual(commentViewEntrySelection(view, null, ''), {
      anchor: start + 1,
      head: start + 4,
    });
  });

  it('первый видимый блок внутри трансклюзии даёт позицию внешней ссылки', () => {
    const source = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const md = `Перед блоком.\n\n![[#${source}]]\n\nПосле.\n`;
    const outer: any = {
      nodeType: 1,
      getAttribute: (name: string) =>
        name === 'data-transclusion-source'
          ? source
          : name === 'data-transclusion-depth'
            ? '1'
            : null,
      classList: { contains: (name: string) => name === 'md-transclusion' },
      parentElement: null,
    };
    const inner = viewBlock(0, 0, { parentElement: outer });
    const view = plainView([inner]);
    assert.deepEqual(commentViewEntrySelection(view, null, md), {
      anchor: md.indexOf('![['),
      head: md.indexOf('![['),
    });
  });

  it('пустой комментарий — позиции нет (запасной путь «каретка в конец»)', () => {
    const view = plainView([]);
    assert.equal(firstVisibleCommentBlock(view), null);
    assert.equal(commentViewEntrySelection(view, null, ''), undefined);
  });
});

/* ------------------------------------------------------------------------- *
 * Диапазон исходника для меню ПРОСМОТРА (задача c410ab3c)
 * ------------------------------------------------------------------------- */

describe('меню просмотра: выделение → диапазон исходника (c410ab3c)', () => {
  it('непустое выделение внутри блока даёт нормализованный диапазон', () => {
    const block = expandedBlock(10, 'слово хвост');
    const view = viewWithSelection(
      { node: block.childNodes[0], offset: 6 },
      { node: block.childNodes[0], offset: 0 },
      true,
      'слово ',
    );
    // Выделение назад (focus раньше anchor) нормализуется по порядку текста.
    assert.deepEqual(commentViewSelectionSourceRange(view, null, 100), {
      from: 10,
      to: 16,
    });
  });

  it('выделение через несколько блоков берёт весь диапазон', () => {
    const first = expandedBlock(0, 'первый ');
    const second = expandedBlock(7, 'второй');
    const view = viewWithSelection(
      { node: first.childNodes[0], offset: 0 },
      { node: second.childNodes[0], offset: 'второй'.length },
      true,
      'первый второй',
    );
    assert.deepEqual(commentViewSelectionSourceRange(view, null, 13), {
      from: 0,
      to: 13,
    });
  });

  it('пробельное выделение и каретка меню не открывают', () => {
    const block = expandedBlock(10, 'слово  хвост');
    const blank = viewWithSelection(
      { node: block.childNodes[0], offset: 5 },
      { node: block.childNodes[0], offset: 7 },
      true,
      '  ',
    );
    assert.equal(commentViewSelectionSourceRange(blank, null, 100), null);
    const collapsed = viewWithSelection(
      { node: block.childNodes[0], offset: 2 },
      { node: block.childNodes[0], offset: 2 },
      true,
      '',
    );
    assert.equal(commentViewSelectionSourceRange(collapsed, null, 100), null);
  });

  it('выделение вне поля не даёт диапазона', () => {
    const block = expandedBlock(10, 'слово');
    const view = viewWithSelection(
      { node: block.childNodes[0], offset: 0 },
      { node: block.childNodes[0], offset: 'слово'.length },
      false,
      'слово',
    );
    assert.equal(commentViewSelectionSourceRange(view, null, 100), null);
  });

  it('выделение в тексте вложенной трансклюзии позиции не имеет (5ecb9f0b)', () => {
    const { raw, expanded } = expandThreeLevels();
    const map = buildExpandedSourceMap(raw, expanded);
    assert.ok(map !== null);
    const nestedStart = expanded.indexOf('Глубокий текст.');
    const block = expandedBlock(nestedStart, 'Глубокий текст.');
    const view = viewWithSelection(
      { node: block.childNodes[0], offset: 0 },
      { node: block.childNodes[0], offset: 'Глубокий'.length },
      true,
      'Глубокий',
    );
    assert.equal(commentViewSelectionSourceRange(view, map!, raw.length), null);
  });

  it('выделение внутри ВЕРХНЕУРОВНЕВОЙ трансклюзии схлопывается на её ссылку', () => {
    // Поведение верное (решение 6 постановки, круг 2 задачи c410ab3c): весь
    // развёрнутый текст блока переводится в позицию ссылки `![[#…]]`, поэтому
    // `from === to` — среза исходника нет, обработчик меню оставляет нативное
    // меню. Это НЕ `null`: позиция ссылки в `body_md` существует.
    const raw = `Перед блоком.\n\n![[#${TR_ID}]]\n\nПосле блока.\n`;
    const expanded = expandOnce(raw, 'Текст источника.');
    const map = buildExpandedSourceMap(raw, expanded);
    assert.ok(map !== null);
    const inside = expanded.indexOf('Текст источника.');
    const block = expandedBlock(inside, 'Текст источника.');
    const view = viewWithSelection(
      { node: block.childNodes[0], offset: 0 },
      { node: block.childNodes[0], offset: 'Текст'.length },
      true,
      'Текст',
    );
    const range = commentViewSelectionSourceRange(view, map!, raw.length);
    assert.ok(range !== null, 'диапазон есть — позиция ссылки в исходнике');
    assert.equal(range.from, raw.indexOf('![['), 'начало — ссылка трансклюзии');
    assert.equal(range.to, range.from, 'схлопнут: меню просмотра не открывается');
  });

  it('с viewMap хвост после блока переводится в исходник', () => {
    const raw = `Перед блоком.\n\n![[#${TR_ID}]]\n\nПосле блока.\n`;
    const expanded = expandOnce(raw, 'Текст источника.');
    const map = buildExpandedSourceMap(raw, expanded);
    assert.ok(map !== null);
    const expStart = expanded.indexOf('После блока.');
    const srcStart = raw.indexOf('После блока.');
    const block = expandedBlock(expStart, 'После блока.');
    const view = viewWithSelection(
      { node: block.childNodes[0], offset: 'После '.length },
      { node: block.childNodes[0], offset: 'После блока.'.length },
      true,
      'блока.',
    );
    assert.deepEqual(commentViewSelectionSourceRange(view, map!, raw.length), {
      from: srcStart + 'После '.length,
      to: srcStart + 'После блока.'.length,
    });
  });

  it('конец развёрнутого текста переводится в конец исходника', () => {
    // Синтетическая карта: один отрезок [0, 3) из позиции 5 исходника длиной 8.
    const map = { segments: [{ expStart: 0, expEnd: 3, srcStart: 5 }] };
    const block = expandedBlock(0, 'abc');
    const view = viewWithSelection(
      { node: block.childNodes[0], offset: 1 },
      { node: block.childNodes[0], offset: 3 },
      true,
      'bc',
    );
    assert.deepEqual(commentViewSelectionSourceRange(view, map, 8), { from: 6, to: 8 });
  });
});
