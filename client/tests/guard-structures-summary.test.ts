/**
 * Сторож раскладки строки итогов «Структур мыслей» (задача 62ad518e).
 *
 * Раскладка в юнит-тестах идёт на DOM-шиме, без геометрии, поэтому контракт,
 * нарушение которого видно только на экране, закрепляется структурно:
 *
 *   1. обёртка результатов `.st-results-wrap` — flex-колонка, а `.st-results`
 *      остаётся прокручиваемым хостом (`flex: 1 1 auto; min-height: 0;
 *      overflow-y: auto`), чтобы строка итогов не скроллилась вместе с деревом;
 *   2. строка итогов `.st-summary` — `flex: 0 0 auto`, без `position: sticky`
 *      поверх строк результата (сиблинг, а не наложение);
 *   3. на узком окне строка переносится (`flex-wrap: wrap`), счётчик усекается
 *      многоточием, индикатор масштаба не сжимается и не переносится; числовых
 *      ширин нет — горизонтального переполнения и наложения на дерево нет;
 *   4. скрытая панель отбора (`fp-hidden`) оставляет слева плавающую кнопку
 *      `.fp-toggle` — строка резервирует отступ, чтобы не закрыть счётчик;
 *   5. фон/тинт, позиционирование и padding `.st-results` сохранены (см. также
 *      `guard-wallpaper-tint`, `layer-colors`, `guard-ui-hit-area`).
 *
 * Сторож входит в обычный прогон `npm -w @etn/client test`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

const RENDERER = path.resolve(import.meta.dirname, '..', 'src', 'renderer');
/** Комментарии сняты: упоминания селекторов в пояснениях — не правила. */
const CSS = fs
  .readFileSync(path.join(RENDERER, 'styles', 'filter-panel.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, ' ');

/** Схлопывает пробелы и снимает комментарии. */
function norm(value: string): string {
  return value.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\s+/g, ' ').trim();
}

/** Тело ПЕРВОГО правила по точному селектору (null — правила нет). */
function ruleBody(css: string, selector: string): string | null {
  const marker = `${selector} {`;
  const start = css.indexOf(marker);
  if (start === -1) return null;
  const end = css.indexOf('}', start);
  if (end === -1) return null;
  return norm(css.slice(start + marker.length, end));
}

/** Последнее объявление свойства в теле правила (`null` — не объявлено). */
function decl(body: string | null, property: string): string | null {
  if (body === null) return null;
  const re = new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`, 'g');
  let value: string | null = null;
  for (const match of body.matchAll(re)) value = match[1]!.trim();
  return value;
}

/** Нарушения раскладки строки итогов и обёртки результатов. */
function summaryLayoutViolations(css: string): string[] {
  const out: string[] = [];
  const wrap = ruleBody(css, '.st-results-wrap');
  if (wrap === null) out.push('нет правила .st-results-wrap');
  else {
    if (decl(wrap, 'display') !== 'flex') out.push('обёртка результатов не flex');
    if (decl(wrap, 'flex-direction') !== 'column') out.push('обёртка результатов не колонка');
    if (decl(wrap, 'flex') !== '1 1 auto') out.push('обёртка результатов не растягивается');
    if (decl(wrap, 'min-width') !== '0') out.push('у обёртки результатов нет min-width: 0');
    if (decl(wrap, 'min-height') !== '0') out.push('у обёртки результатов нет min-height: 0');
  }

  const summary = ruleBody(css, '.st-summary');
  if (summary === null) out.push('нет правила .st-summary');
  else {
    if (decl(summary, 'flex') !== '0 0 auto') out.push('строка итогов не flex: 0 0 auto');
    if (decl(summary, 'display') !== 'flex') out.push('строка итогов не flex-контейнер');
    if (decl(summary, 'flex-wrap') !== 'wrap') out.push('строка итогов не переносит содержимое');
    if (decl(summary, 'align-items') !== 'center') out.push('элементы строки итогов не выровнены');
    if (/position\s*:\s*sticky/.test(summary)) {
      out.push('строка итогов — position: sticky (должна быть сиблингом вне прокрутки)');
    }
  }

  const count = ruleBody(css, '.st-summary-count');
  if (count === null) out.push('нет правила .st-summary-count');
  else {
    if (decl(count, 'min-width') !== '0') out.push('счётчик не усекается (нет min-width: 0)');
    if (decl(count, 'overflow') !== 'hidden') out.push('счётчик не усекается (нет overflow: hidden)');
    if (decl(count, 'text-overflow') !== 'ellipsis') out.push('счётчик без многоточия');
    if (decl(count, 'white-space') !== 'nowrap') out.push('счётчик переносится');
    if (decl(count, 'width') !== null) out.push('счётчику задана числовая ширина');
  }

  const down = ruleBody(css, '.st-summary-down');
  if (down === null) out.push('нет правила .st-summary-down');
  else if (decl(down, 'flex') !== '0 0 auto') out.push('кнопка «Вниз» сжимается');

  const zoom = ruleBody(css, '.st-summary-zoom');
  if (zoom === null) out.push('нет правила .st-summary-zoom');
  else {
    if (decl(zoom, 'flex') !== '0 0 auto') out.push('индикатор масштаба сжимается');
    if (decl(zoom, 'margin-left') !== 'auto') out.push('индикатор масштаба не прижат вправо');
    if (decl(zoom, 'white-space') !== 'nowrap') out.push('индикатор масштаба переносит проценты');
    if (decl(zoom, 'width') !== null) out.push('индикатору масштаба задана числовая ширина');
  }

  const hidden = ruleBody(css, '.fp-host.fp-hidden > .st-results-wrap > .st-summary');
  if (hidden === null) out.push('нет отступа под кнопку скрытой панели отбора');
  else if (decl(hidden, 'padding-left') !== '40px') {
    out.push('отступ строки итогов при fp-hidden не 40px');
  }

  const results = ruleBody(css, '.st-results');
  if (results === null) out.push('нет правила .st-results');
  else {
    if (decl(results, 'flex') !== '1 1 auto') out.push('.st-results не flex: 1 1 auto');
    if (decl(results, 'min-height') !== '0') out.push('у .st-results нет min-height: 0');
    if (decl(results, 'min-width') !== '0') out.push('у .st-results нет min-width: 0');
    if (decl(results, 'overflow-y') !== 'auto') out.push('.st-results не прокручивается');
    if (decl(results, 'position') !== 'relative') out.push('.st-results потерял position: relative');
    if (decl(results, 'padding') !== '16px 18px 60px') out.push('padding .st-results изменён');
    if (!(decl(results, 'background') ?? '').includes('var(--layer-bg, var(--bg))')) {
      out.push('фон .st-results потерял слой --layer-bg');
    }
  }
  return out;
}

describe('guard: раскладка строки итогов «Структур» (62ad518e)', () => {
  it('строка итогов вне прокрутки, узкое окно и отступ под fp-toggle учтены', () => {
    assert.deepEqual(summaryLayoutViolations(CSS), []);
  });

  it('детектор краснеет на возврате к прежней раскладке', () => {
    const cases: Array<{ name: string; mutate: (css: string) => string }> = [
      {
        name: 'строка итогов стала sticky',
        mutate: (css) => css.replace('.st-summary {\n  flex: 0 0 auto;', '.st-summary {\n  position: sticky;\n  flex: 0 0 auto;'),
      },
      {
        name: 'строка итогов потеряла flex-wrap',
        mutate: (css) => css.replace('  flex-wrap: wrap;\n  align-items: center;', '  align-items: center;'),
      },
      {
        name: '.st-results потерял min-height: 0 (скролл не сжимается)',
        mutate: (css) => css.replace('  flex: 1 1 auto;\n  min-width: 0;\n  min-height: 0;\n  overflow-y: auto;', '  flex: 1 1 auto;\n  min-width: 0;\n  overflow-y: auto;'),
      },
      {
        name: '.st-results потерял прокрутку',
        mutate: (css) => css.replace('  min-height: 0;\n  overflow-y: auto;', '  min-height: 0;'),
      },
      {
        name: 'исчез отступ под fp-toggle',
        mutate: (css) =>
          css.replace('.fp-host.fp-hidden > .st-results-wrap > .st-summary {\n  padding-left: 40px;\n}', ''),
      },
      {
        name: 'индикатору масштаба задана ширина',
        mutate: (css) =>
          css.replace('.st-summary-zoom {\n  flex: 0 0 auto;', '.st-summary-zoom {\n  width: 80px;\n  flex: 0 0 auto;'),
      },
      {
        name: 'счётчик перестал усекаться',
        mutate: (css) => css.replace('  text-overflow: ellipsis;\n  white-space: nowrap;\n  font-size: var(--font-size-xs);', '  white-space: nowrap;\n  font-size: var(--font-size-xs);'),
      },
    ];
    for (const item of cases) {
      const mutated = item.mutate(CSS);
      assert.notEqual(mutated, CSS, `${item.name}: мутация не применилась`);
      assert.ok(
        summaryLayoutViolations(mutated).length > 0,
        `${item.name}: нарушение обязано краснеть`,
      );
    }
  });
});
