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

import { codeRanges } from '../src/index.js';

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
