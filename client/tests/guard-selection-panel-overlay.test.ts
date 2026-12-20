/**
 * Сторож плавающей панели выделенных мыслей (ошибка 265c3214).
 *
 * Правило (спека ef8112b0, ревизия 2026-12-02; требование e6d586d3): панель
 * выделения — временный плавающий слой поверх канвы. Открытие/закрытие панели
 * НЕ меняет коробку `.canvas`, поэтому подложка (cover от прямоугольника
 * холста) не пересчитывается. Пока панель была flex-соседом `.view-host`, она
 * сужала холст на `--selection-w` и картинка масштабировалась.
 *
 * Сторож проверяет структурную причину (CSS), а не пиксели: если панели
 * вернуть `flex`, она снова попадёт в поток и сожмёт канву. Геометрию
 * «открыл/закрыл — коробка та же» доказывает ui-probe
 * `ui-probe.265c3214-selection-overlay.scenario.json`.
 *
 * Смещение `--selection-left` = левый док редактора + видимая панель
 * использования: панель использования остаётся в потоке (спека f7623077),
 * плавающая панель встаёт сразу правее неё и не накрывает.
 *
 * Сторож входит в обычный прогон `npm -w @etn/client test`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { RENDERER_ROOT, readRendererCss } from './renderer-css.js';
import { selfSourceAnchorSuite } from './guard-helpers.js';

const LAYOUT_CSS = path.join(RENDERER_ROOT, 'styles', 'layout.css');
const WORKSPACE_TS = path.join(RENDERER_ROOT, 'screens', 'workspace.ts');
const layout = fs.readFileSync(LAYOUT_CSS, 'utf8');
const workspace = fs.readFileSync(WORKSPACE_TS, 'utf8');
const css = readRendererCss();

const escapeRe = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Тело первого правила с точным селектором (комментарии сняты). */
function exactBlock(source: string, selector: string): string | null {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '');
  const m = new RegExp(`(?:^|\\})\\s*${escapeRe(selector)}\\s*\\{([^{}]*)\\}`).exec(code);
  return m === null ? null : (m[1] ?? null);
}

/** Значение числового свойства из тела правила (null — не объявлено). */
function numericDeclaration(block: string | null, property: string): number | null {
  if (block === null) return null;
  const m = new RegExp(`\\b${escapeRe(property)}\\s*:\\s*(\\d+)`).exec(block);
  return m === null ? null : Number(m[1]);
}

describe('guard: панель выделения — плавающий слой над канвой (265c3214)', () => {
  it('базовая панель не участвует во flex-раскладке', () => {
    const panel = exactBlock(css, '.selection-panel');
    assert.ok(panel !== null, 'правило `.selection-panel` найдено в CSS рендерера');
    assert.doesNotMatch(
      panel!,
      /\b(?:flex|flex-basis)\s*:/,
      'у `.selection-panel` нет `flex`: как flex-сосед панель снова сожмёт `.canvas` ' +
        'и подложка пересчитает cover (ошибка 265c3214)',
    );
  });

  it('панель абсолютно позиционирована поверх канвы и смещается от дока/панели использования', () => {
    const panel = exactBlock(css, '.workspace-body > .selection-panel');
    assert.ok(panel !== null, 'правило `.workspace-body > .selection-panel` найдено');
    assert.match(panel!, /\bposition\s*:\s*absolute/, 'панель — абсолютный слой, а не flex-элемент');
    assert.match(panel!, /\bleft\s*:\s*var\(--selection-left/, 'горизонтальная привязка — `--selection-left`');
    assert.match(panel!, /\bwidth\s*:\s*var\(--selection-w/, 'ширина панели — `--selection-w`');

    assert.match(
      layout,
      /\.workspace-body\[data-editor-pos='left'\]\s*\{[^}]*--selection-left\s*:\s*var\(--editor-w/,
      'при доке редактора слева панель начинается после него (`--editor-w`)',
    );
    assert.match(
      layout,
      /--selection-left\s*:\s*calc\(var\(--editor-w[^)]*\)\s*\+\s*var\(--usage-w/,
      'панель использования в потоке: при доке слева смещение — редактор + панель использования',
    );
    assert.match(
      layout,
      /--selection-left\s*:\s*var\(--usage-w/,
      'видимая панель использования сдвигает плавающую панель (не накрываем её)',
    );
  });

  it('слой панели выше слоёв канвы, шов выше слоя панели', () => {
    const panel = exactBlock(css, '.workspace-body > .selection-panel');
    const resizer = exactBlock(css, '.workspace-body > .selection-resizer');
    const panelZ = numericDeclaration(panel, 'z-index');
    const resizerZ = numericDeclaration(resizer, 'z-index');
    assert.ok(panelZ !== null, 'у панели задан `z-index`');
    // Верхний слой канвы — z-index 12 (`styles/canvas.css`), меню — 1000+.
    assert.ok(panelZ! > 12, `панель выше слоёв канвы: z-index ${panelZ} > 12`);
    assert.ok(resizerZ !== null, 'у шва панели задан `z-index`');
    assert.ok(
      resizerZ! > panelZ!,
      `шов выше панели: z-index ${resizerZ} > ${panelZ} — иначе половина 6px-шва ` +
        'уходит под панель и перестаёт ловить pointerdown',
    );
    assert.match(
      resizer!,
      /\bleft\s*:\s*calc\(var\(--selection-left[^)]*\)\s*\+\s*var\(--selection-w/,
      'шов считается от `--selection-left` + `--selection-w`',
    );
  });

  it('при доке сверху/снизу панель — полоса под доком редактора', () => {
    const top = exactBlock(css, ".workspace-body[data-editor-pos='top'] > .selection-panel");
    assert.ok(top !== null, 'правило для дока сверху найдено');
    assert.match(top!, /\btop\s*:\s*var\(--editor-h/, 'полоса прижата к краю плекса ниже дока редактора');
    const bottom = exactBlock(css, ".workspace-body[data-editor-pos='bottom'] > .selection-panel");
    assert.ok(bottom !== null, 'правило для дока снизу найдено');
    assert.match(bottom!, /\btop\s*:\s*0/, 'при доке снизу полоса прижата к верхнему краю плекса');
  });

  it('шов панели использования не сдвигается плавающей панелью выделения', () => {
    const m = /const usageSeamW =([^;]+);/.exec(workspace);
    assert.ok(m !== null, 'в workspace.ts есть расчёт `usageSeamW`');
    assert.match(m![1]!, /editorW/, 'шов учитывает левый док редактора');
    assert.match(m![1]!, /usageW/, 'шов учитывает ширину панели использования');
    assert.doesNotMatch(
      m![1]!,
      /selectionW|selection\.length/,
      'панель выделения — плавающий слой и в потоке не участвует: её ширина не сдвигает ' +
        'шов панели использования (иначе шов уезжает на --selection-w, ошибка 265c3214)',
    );
  });

  it('проверка краснеет на flex-панели (не вакуумная)', () => {
    const flexPanel = exactBlock('.selection-panel { flex: 0 0 210px; }', '.selection-panel');
    assert.ok(flexPanel !== null, 'мутационный образец разбирается');
    assert.match(
      flexPanel!,
      /\b(?:flex|flex-basis)\s*:/,
      'flex-сосед обязан распознаваться как нарушение (до фикса панель была такой)',
    );
    assert.equal(
      exactBlock('.selection-panel { position: absolute; }', '.workspace-body > .selection-panel'),
      null,
      'точный селектор не подменяется другим правилом',
    );
  });
});

/* self-source-anchors:start */
/**
 * Якорь самопроверки: полный текст каждого верхнеуровневого `it(...)` удержан
 * `SELF_SOURCE_ANCHORS`, остальной код — хешем скелета `SELF_SOURCE_SKELETON_HASH`
 * (пересчёт — `npm run guard:anchors -- <путь файла>`, свежесть —
 * `guard-anchors-fresh.test.ts`, два взаимных якорных `it` — `selfSourceAnchorSuite`).
 */
const SELF_SOURCE_SKELETON_HASH = '89d0658595dbb415';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'базовая панель не участвует во flex-раскладке', hash: 'a848ab77b7d249a1' },
  { name: 'панель абсолютно позиционирована поверх канвы и смещается от дока/панели использования', hash: '7b60b8c214411b73' },
  { name: 'слой панели выше слоёв канвы, шов выше слоя панели', hash: '8f3ed393342a5396' },
  { name: 'при доке сверху/снизу панель — полоса под доком редактора', hash: 'ad2a0033d9dbeefb' },
  { name: 'шов панели использования не сдвигается плавающей панелью выделения', hash: '9dbf3638ecd43370' },
  { name: 'проверка краснеет на flex-панели (не вакуумная)', hash: 'ab8fcb2e2a54d9eb' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(import.meta.url, 'guard-selection-panel-overlay.test.ts', SELF_SOURCE_SKELETON_HASH, SELF_SOURCE_ANCHORS);
