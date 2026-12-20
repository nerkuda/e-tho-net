/**
 * Сторож единственной точки отображения сочетаний (требование 6f4c3220,
 * задача ddaec9b0; ADR «Отображение сочетаний — отдельный модуль
 * lib/chord-label.ts; разбор остаётся в lib/keymap.ts»).
 *
 * Правило: «человеческий» вид сочетания собирает только `lib/chord-label.ts`
 * (`formatChord`). Разбор строки — `lib/keymap.ts` и его лист
 * `lib/keymap-chords.ts` (ADR 1711a783). Любая другая склейка строки сочетания
 * для показа — `split('+')`, `join('+')`, шаблон `${…}+${…}` — или ВТОРОЕ
 * определение `formatChord` краснит тест.
 *
 * Белый список ниже — только фактически существующие места на момент задачи
 * (список обязан сокращаться, как у сторожа реестра): разбор и сравнение
 * сочетаний по канонической форме это не отображение, но использует тот же
 * синтаксис; `lib/shortcut-editor.ts` — прежний форматтер, который по
 * требованию 6f4c3220 переводится на `formatChord` (владение файлом у другой
 * работы, здесь только фиксируется долг). Новое место в список НЕ прячется.
 *
 * Тест проверяет детектор на синтетических данных: он обязан краснеть, а не
 * только быть зелёным на текущем коде.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { selfSourceAnchorSuite } from './guard-helpers.js';

const CLIENT_ROOT = path.resolve(import.meta.dirname, '..');
const RENDERER_ROOT = path.join(CLIENT_ROOT, 'src', 'renderer');

/** Разрешённые модули: точка отображения и разбор сочетаний. */
const DISPLAY_MODULE = 'lib/chord-label.ts';
const PARSE_MODULES = new Set(['lib/keymap.ts', 'lib/keymap-chords.ts']);

/**
 * Известные места вне точки отображения с точным числом совпадений (по
 * файлам): сокращать при переводе, новое — не добавлять. Второй форматтер
 * `lib/shortcut-editor.ts` переведён на `formatChord` (задача ddaec9b0) и из
 * списка удалён — его там быть не должно.
 */
const KNOWN_SITES: Readonly<Record<string, number>> = {
  'editor/comment-format.ts': 1, // CM6-жесты поля: разбор «Ctrl+…» для перехвата
  'lib/action-registry.ts': 2, // сравнение канонических форм (занятость/затенение)
  'lib/command-palette.ts': 1, // нормализация поискового запроса
};

/** Признаки склейки/отображения сочетаний в исходнике. */
export function chordDisplaySites(source: string): string[] {
  const sites: string[] = [];
  for (const [re, label] of [
    [/\.split\('\+'\)/g, "split('+')"],
    [/\.join\('\+'\)/g, "join('+')"],
    [/`[^`]*\$\{[^}]*\}\+\$\{[^}]*\}[^`]*`/g, 'шаблон ${…}+${…}'],
    [/(?:export\s+)?function\s+formatChord\s*\(/g, 'определение formatChord'],
  ] as const) {
    const count = source.match(re)?.length ?? 0;
    for (let index = 0; index < count; index += 1) sites.push(label);
  }
  return sites;
}

/** Относительный путь в форме списка (прямые слэши). */
function relativeOf(file: string): string {
  return path.relative(RENDERER_ROOT, file).replace(/\\/g, '/');
}

/** Все исходники renderer, кроме самой точки отображения. */
function rendererSources(): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (full.endsWith('.ts')) out.push([relativeOf(full), fs.readFileSync(full, 'utf8')]);
    }
  };
  walk(RENDERER_ROOT);
  return out;
}

/** Нарушения правила в наборе исходников: файл → лишние места. */
function offenders(sources: ReadonlyArray<readonly [string, string]>): string[] {
  const problems: string[] = [];
  for (const [rel, source] of sources) {
    const sites = chordDisplaySites(source);
    if (sites.length === 0) continue;
    if (rel === DISPLAY_MODULE || PARSE_MODULES.has(rel)) {
      // Точка отображения и разбор — вне периметра правила.
      continue;
    }
    const allowed = KNOWN_SITES[rel] ?? 0;
    if (sites.length > allowed) {
      problems.push(
        `${rel}: ${sites.length} склейк(и) отображения, в списке ${allowed} (${sites.join(', ')})`,
      );
    }
  }
  return problems;
}

describe('guard: отображение сочетания — одна точка (требование 6f4c3220)', () => {
  it('вне lib/chord-label.ts и разбора нет новой склейки сочетания', () => {
    const problems = offenders(rendererSources());
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  it('список известных мест не больше фактического (сокращается, а не растёт)', () => {
    const actual = new Map<string, number>();
    for (const [rel, source] of rendererSources()) {
      const sites = chordDisplaySites(source);
      if (sites.length > 0) actual.set(rel, sites.length);
    }
    for (const [rel, allowed] of Object.entries(KNOWN_SITES)) {
      const count = actual.get(rel) ?? 0;
      assert.ok(
        count <= allowed,
        `${rel}: в списке ${allowed}, в коде ${count} — список обязан сокращаться`,
      );
    }
  });

  it('детектор видит шаблонную склейку и второе определение formatChord', () => {
    assert.deepEqual(chordDisplaySites('const label = `${prefix}+${key}`;'), ['шаблон ${…}+${…}']);
    assert.deepEqual(
      chordDisplaySites('export function formatChord(chord: string): string { return chord; }'),
      ['определение formatChord'],
    );
    assert.deepEqual(chordDisplaySites("const parts = chord.split('+');"), ["split('+')"]);
    assert.deepEqual(chordDisplaySites("parts.filter(Boolean).join('+')"), ["join('+')"]);
    assert.deepEqual(chordDisplaySites('const x = 1 + 2;'), []);
  });

  it('возврат второго форматтера в редактор краснит (долг 6f4c3220 закрыт)', () => {
    const source = fs.readFileSync(path.join(RENDERER_ROOT, 'lib', 'shortcut-editor.ts'), 'utf8');
    const mutated =
      source + '\nexport function formatChord(chord: string): string { return chord; }\n';
    const problems = offenders([['lib/shortcut-editor.ts', mutated]]);
    assert.equal(problems.length, 1, problems.join('\n'));
    assert.match(problems[0]!, /определение formatChord/);
  });

  it('детектор краснит новый файл вне списка', () => {
    const problems = offenders([['lib/new-screen.ts', "const text = mods.join('+') + '+' + key;"]]);
    assert.equal(problems.length, 1);
    assert.match(problems[0]!, /lib\/new-screen\.ts/);
  });

  it('разбор и точка отображения из периметра исключены', () => {
    assert.deepEqual(
      offenders([
        [DISPLAY_MODULE, "const x = parts.join('+'); `${a}+${b}`"],
        ['lib/keymap-chords.ts', "const x = chord.split('+'); const y = parts.join('+');"],
      ]),
      [],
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
const SELF_SOURCE_SKELETON_HASH = '5a72ff94d625d0e9';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'вне lib/chord-label.ts и разбора нет новой склейки сочетания', hash: '6d570395980277e5' },
  { name: 'список известных мест не больше фактического (сокращается, а не растёт)', hash: '167e509deebffc83' },
  { name: 'детектор видит шаблонную склейку и второе определение formatChord', hash: 'c0f2fe2dd503fadb' },
  { name: 'возврат второго форматтера в редактор краснит (долг 6f4c3220 закрыт)', hash: 'ac06180b8c5f47aa' },
  { name: 'детектор краснит новый файл вне списка', hash: 'b847a631201ba681' },
  { name: 'разбор и точка отображения из периметра исключены', hash: '759d157526a178b0' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(import.meta.url, 'guard-chord-format-single-point.test.ts', SELF_SOURCE_SKELETON_HASH, SELF_SOURCE_ANCHORS);
