/**
 * Контракт {@link codeRanges} — диапазоны литерального кода для сканеров
 * сырого markdown (ошибка `780e5614`: сборщик вложений экспорта принимал
 * `![](etnimg://attachment/<id>)` из код-спана за ссылку).
 *
 * Правило проверяется по измерениям: форма кода (спан/фенс/тильды/отступ) ×
 * место (абзац, цитата, список, таблица, HTML-блок). Вне кода ссылка НЕ должна
 * маскироваться — иначе сканер спрячет настоящую ошибку вложения.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { codeRanges, renderMarkdown } from '../src/index.js';

/** `source` без литерального кода: диапазоны заменены пробелами (как в сканере). */
function mask(source: string): string {
  const chars = source.split('');
  for (const range of codeRanges(source)) {
    for (let i = range.start; i < range.end; i += 1) chars[i] = ' ';
  }
  return chars.join('');
}

/** Покрыт ли офсет диапазоном кода. */
function covered(source: string, index: number): boolean {
  return codeRanges(source).some((r) => index >= r.start && index < r.end);
}

const URL = 'etnimg://attachment/<id>';

test('codeRanges: код-спан и фенс маскируются целиком', () => {
  const span = `Пример: \`![](etnimg://attachment/<id>)\` — не ссылка.`;
  assert.equal(codeRanges(span).length, 1);
  assert.ok(!mask(span).includes('etnimg://'), mask(span));
  assert.ok(mask(span).includes('Пример: '), mask(span));

  const fence = `до\n\n\`\`\`md\n![](etnimg://attachment/<id>)\n\`\`\`\n\nпосле`;
  assert.equal(codeRanges(fence).length, 1);
  assert.ok(!mask(fence).includes('etnimg://'), mask(fence));
  assert.ok(mask(fence).includes('после'), mask(fence));

  const tildes = `\`\`\`\n~~~\n${URL}\n~~~\n\`\`\``;
  // Фенс из тильд внутри бэктик-фенса — содержимое бэктик-фенса целиком.
  assert.equal(codeRanges(tildes).length, 1);
});

test('codeRanges: многотиковый спан и спан с отступом', () => {
  const multi = '``код `с` бэктиком: ' + URL + '``';
  assert.equal(codeRanges(multi).length, 1);
  assert.ok(!mask(multi).includes('etnimg://'), mask(multi));

  const indented = `  \`${URL}\` и обычный текст`;
  assert.equal(codeRanges(indented).length, 1);
  assert.ok(!mask(indented).includes('etnimg://'), mask(indented));
});

test('codeRanges: незакрытый фенс — до конца источника (как markdown-it)', () => {
  const open = 'текст\n```\n' + URL;
  assert.equal(codeRanges(open).length, 1);
  assert.ok(!mask(open).includes('etnimg://'), mask(open));
});

test('codeRanges: настоящие ссылки вне кода не маскируются (абзац, цитата, список, таблица, HTML)', () => {
  const cases = [
    `Абзац: ![pic](${URL})`,
    `> Цитата: ![pic](${URL})`,
    `- Пункт: ![pic](${URL})\n- Второй`,
    `1. Пункт: ![pic](${URL})`,
    `| Заголовок |\n| --- |\n| ![pic](${URL}) |`,
    `<div>HTML-блок: ![pic](${URL})</div>`,
  ];
  for (const source of cases) {
    const at = source.indexOf('etnimg://');
    assert.ok(at >= 0, source);
    assert.ok(!covered(source, at), `ссылка замаскирована: ${source}`);
  }
});

test('codeRanges: несколько диапазонов в порядке источника', () => {
  const source = `A \`${URL}\` B\n\n\`\`\`\n${URL}\n\`\`\`\nC`;
  const ranges = codeRanges(source);
  assert.equal(ranges.length, 2);
  assert.ok(ranges[0]!.end <= ranges[1]!.start);
  assert.equal(mask(source).includes('etnimg://'), false, mask(source));
  assert.ok(mask(source).includes('A ') && mask(source).includes('C'), mask(source));
});

// ---------------------------------------------------------------------------
// Границы код-разметки: маскируется ровно литеральный код (проверка 780e5614)
// ---------------------------------------------------------------------------

/** Бэктик и экранированный бэктик — без heredoc-эскейпов в шаблонных строках. */
const TICK = String.fromCharCode(96);
const ESCAPED_TICK = String.fromCharCode(92) + TICK;

/** Мини-ссылка «настоящего» вложения, отличная от литерального примера `URL`. */
const REAL = 'etnimg://attachment/real.png';

test('codeRanges: экранированные бэктики не открывают код-спан (Б1)', () => {
  const sources = [
    `Пример ${ESCAPED_TICK} и ![pic](${REAL}) и ${ESCAPED_TICK} конец`,
    // Открыт только один «настоящий» бэктик — пара не складывается.
    `Пример ${ESCAPED_TICK} и ![pic](${REAL}) и ${TICK} конец`,
  ];
  for (const source of sources) {
    // Сверка с рендерером: markdown-it видит картинку, кода в разметке нет.
    assert.ok(renderMarkdown(source).includes('<img'), source);
    assert.deepEqual(codeRanges(source), [], source);
    assert.ok(mask(source).includes(REAL), mask(source));
  }
});

test('codeRanges: бэктики в разных абзацах не образуют код-спан (Б1)', () => {
  const separate = `Начало ${TICK} абзац\n\n![pic](${REAL})\n\nконец ${TICK} текст`;
  assert.ok(renderMarkdown(separate).includes('<img'), separate);
  assert.deepEqual(codeRanges(separate), []);
  assert.ok(mask(separate).includes(REAL), mask(separate));

  // Контроль: в ОДНОМ абзаце мягкий перенос спан не разрывает — там код.
  const same = `Начало ${TICK} абзац\n![pic](${REAL})\nконец ${TICK} текст`;
  assert.ok(!renderMarkdown(same).includes('<img'), same);
  assert.equal(codeRanges(same).length, 1);
  assert.ok(!mask(same).includes('etnimg://'), mask(same));
});

test('codeRanges: фенс на строке пункта списка не съедает ссылку после блока (Б2)', () => {
  const source = `- ${TICK}${TICK}${TICK}md\n  ![](${URL})\n  ${TICK}${TICK}${TICK}\n\nПосле: ![pic](${REAL})`;
  const literalAt = source.indexOf(URL);
  const realAt = source.indexOf(REAL);
  assert.ok(literalAt >= 0 && realAt > literalAt, source);
  const ranges = codeRanges(source);
  assert.ok(
    ranges.some((r) => literalAt >= r.start && literalAt < r.end),
    `литерал в блоке не покрыт: ${JSON.stringify(ranges)}`,
  );
  assert.ok(
    !ranges.some((r) => realAt >= r.start && realAt < r.end),
    `настоящая ссылка после блока покрыта: ${JSON.stringify(ranges)}`,
  );
  // Хвост за блоком — обычный markdown: рендерер рисует ровно одну картинку.
  assert.equal((renderMarkdown(source).match(/<img /g) ?? []).length, 1);
  assert.ok(mask(source).includes(REAL), mask(source));
  assert.ok(!mask(source).includes(URL), mask(source));
});

test('codeRanges: тильда-фенс в цитате закрывается своей строкой (Б2)', () => {
  const source = `> ~~~md\n> ![](${URL})\n> ~~~\n\nПосле: ![pic](${REAL})`;
  const literalAt = source.indexOf(URL);
  const realAt = source.indexOf(REAL);
  const ranges = codeRanges(source);
  assert.ok(
    ranges.some((r) => literalAt >= r.start && literalAt < r.end),
    JSON.stringify(ranges),
  );
  assert.ok(
    !ranges.some((r) => realAt >= r.start && realAt < r.end),
    JSON.stringify(ranges),
  );
  assert.ok(mask(source).includes(REAL), mask(source));
});

test('codeRanges: отступный блок кода (4 пробела) — литерал покрыт, ссылка после не покрыта', () => {
  // Отступ в 4 пробела после пустой строки — блок кода markdown-it
  // (`code_block`, не фенс): его литерал `etnimg://…` не ссылка, а строка
  // ПОСЛЕ блока — обычный markdown с настоящей ссылкой. Раньше диапазон
  // такого блока не отдавался, и сканер принимал литерал за ссылку.
  const source = `Пример вставки:\n\n    ![](${URL})\n\nПосле: ![pic](${REAL})`;
  const literalAt = source.indexOf(URL);
  const realAt = source.indexOf(REAL);
  assert.ok(literalAt >= 0 && realAt > literalAt, source);
  const ranges = codeRanges(source);
  assert.ok(
    ranges.some((r) => literalAt >= r.start && literalAt < r.end),
    `литерал в отступном блоке не покрыт: ${JSON.stringify(ranges)}`,
  );
  assert.ok(
    !ranges.some((r) => realAt >= r.start && realAt < r.end),
    `настоящая ссылка после блока покрыта: ${JSON.stringify(ranges)}`,
  );
  // Сверка с рендерером: литерал — блок кода, ссылка после — одна картинка.
  const html = renderMarkdown(source);
  assert.ok(html.includes('<pre><code>'), html);
  assert.equal((html.match(/<img /g) ?? []).length, 1, html);
  assert.ok(mask(source).includes(REAL), mask(source));
  assert.ok(!mask(source).includes(URL), mask(source));
});

test('codeRanges: фенс из 4+ тиков закрывается только своим ограждением', () => {
  const source =
    `${TICK}${TICK}${TICK}${TICK}md\n${URL}\n${TICK}${TICK}${TICK}\n` +
    `ещё ${URL}\n${TICK}${TICK}${TICK}${TICK}\n\nПосле: ![pic](${REAL})`;
  const ranges = codeRanges(source);
  assert.equal(ranges.length, 1, JSON.stringify(ranges));
  // Три тика внутри четырёхтикового блока — содержимое: оба литерала покрыты.
  let from = 0;
  for (;;) {
    const at = source.indexOf(URL, from);
    if (at === -1) break;
    assert.ok(
      ranges.some((r) => at >= r.start && at < r.end),
      `литерал на ${at} не покрыт: ${JSON.stringify(ranges)}`,
    );
    from = at + URL.length;
  }
  const realAt = source.indexOf(REAL);
  assert.ok(!ranges.some((r) => realAt >= r.start && realAt < r.end), JSON.stringify(ranges));
  assert.ok(mask(source).includes(REAL), mask(source));
});

test('codeRanges: маска сохраняет длину и не склеивает URL через границу', () => {
  const source = `etnimg:${TICK}код${TICK}//attachment/x`;
  const ranges = codeRanges(source);
  assert.equal(ranges.length, 1);
  const masked = mask(source);
  // Длина сохраняется: маскирование заменой на пробелы, не удалением.
  assert.equal(masked.length, source.length);
  // Через границу диапазона ничего не склеивается — ложного URL не возникает.
  assert.ok(!masked.includes('etnimg://'), masked);
  // Положительный контроль: удаление символов дало бы ложное совпадение.
  const deleted = source
    .split('')
    .filter((_, i) => !ranges.some((r) => i >= r.start && i < r.end))
    .join('');
  assert.ok(deleted.includes('etnimg://'), deleted);
});
