/**
 * Регресс-тест ошибки b0a80a89 «Меню пользователя открывается в стороне от
 * кнопки вызова».
 *
 * Корень: меню, вызываемое кнопкой, позиционировалось не по якорю-элементу, а
 * по координате с зашитой шириной меню (`rect.right - 200`, `rect.right - 140`).
 * Такая координата выравнивает меню только при совпадении фактической ширины с
 * константой: ширина зависит от языка, состава пунктов и метрик шрифта, поэтому
 * меню уезжает от кнопки тем сильнее, чем больше разница.
 *
 * Правило: меню, открываемое кнопкой, передаёт фабрике `lib/menu.ts` якорь
 * `anchor: { element, align: 'end' }` (правый край меню — по правому краю
 * кнопки); контекстные меню по клику/правому клику остаются по координатам.
 *
 * Сторож читает исходники renderer: вызов `showMenuAt`, первым аргументом
 * которого служит `rect.right - <число>`, — нарушение (именно эта обёртка
 * давала смещение). Числовое смещение от левого/нижнего края — легально: это
 * точка привязки, а не подмена ширины.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

const RENDERER_ROOT = path.resolve(import.meta.dirname, '..', 'src', 'renderer');

/** Все `.ts`-файлы renderer (posix-пути от `renderer/`). */
function rendererFiles(dir = RENDERER_ROOT, prefix = ''): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) out.push(...rendererFiles(path.join(dir, entry.name), rel));
    else if (entry.name.endsWith('.ts')) out.push(rel);
  }
  return out;
}

/** Номер строки (1-based) по смещению в тексте файла. */
function lineOf(text: string, index: number): number {
  return text.slice(0, index).split('\n').length;
}

/**
 * Нарушения «жёсткая ширина вместо якоря»: аргумент X вызова `showMenuAt`
 * выведен из `rect.right` вычитанием литерала.
 */
export function magicWidthMenuOffsets(text: string): Array<{ index: number; snippet: string }> {
  const found: Array<{ index: number; snippet: string }> = [];
  const call = /showMenuAt\s*\(([\s\S]{0,240}?)\)/g;
  for (const match of text.matchAll(call)) {
    const args = match[1] ?? '';
    const first = args.split(',')[0] ?? '';
    if (/\.right\s*-\s*\d+/.test(first)) {
      found.push({
        index: match.index ?? 0,
        snippet: args.replace(/\s+/g, ' ').slice(0, 120),
      });
    }
  }
  return found;
}

describe('guard: меню от кнопки позиционируется якорем, а не зашитой шириной (b0a80a89)', () => {
  it('в renderer нет вызовов showMenuAt с координатой rect.right - <число>', () => {
    const violations: string[] = [];
    for (const file of rendererFiles()) {
      const text = fs.readFileSync(path.join(RENDERER_ROOT, file), 'utf8');
      if (!text.includes('showMenuAt')) continue;
      for (const hit of magicWidthMenuOffsets(text)) {
        violations.push(`${file}:${lineOf(text, hit.index)} — ${hit.snippet}`);
      }
    }
    assert.deepEqual(
      violations,
      [],
      'Меню от кнопки открывается якорем (anchor: { element, align }): координата ' +
        'rect.right - <ширина> подменяет фактическую ширину меню и уводит его от ' +
        'кнопки при другой ширине (язык, состав пунктов, метрики шрифта):\n' +
        violations.join('\n'),
    );
  });

  it('правило краснеет на умышленном нарушении', () => {
    const bad = 'showMenuAt(rect.right - 200, rect.bottom + 4, buildUserMenuItems());';
    assert.equal(magicWidthMenuOffsets(bad).length, 1, 'жёсткая ширина — нарушение');
    const good =
      'showMenuAt(rect.left, rect.bottom + 4, items, { anchor: { element: button, align: "end" } });';
    assert.deepEqual(magicWidthMenuOffsets(good), [], 'якорь-элемент — не нарушение');
    const context = 'showMenuAt(event.clientX, event.clientY, items);';
    assert.deepEqual(
      magicWidthMenuOffsets(context),
      [],
      'контекстное меню по координатам легально',
    );
  });

  it('меню пользователя и мыслесети передают якорь кнопки с выравниванием по правому краю', () => {
    const text = fs.readFileSync(path.join(RENDERER_ROOT, 'screens', 'workspace-menus.ts'), 'utf8');
    const anchored = text.match(/anchor:\s*\{\s*element:[^}]*align:\s*'end'/g) ?? [];
    assert.ok(
      anchored.length >= 2,
      'меню пользователя и меню «Мыслесеть» открываются от кнопки (align end)',
    );
  });
});
