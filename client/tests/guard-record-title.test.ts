/**
 * Сторож единого разбора производного заголовка записи (0.10.2, задача 8e4a965f).
 *
 * Правило: разбор производного заголовка дневниковой записи (снятие ведущих
 * markdown-маркеров, разэкранирование HTML-сущностей, снятие чужого хвостового
 * «…», обрезка по максимальной длине) живёт РОВНО в одном месте —
 * `lib/record-title.ts`. Лента «Дневника» и вкладка «Дневник» редактора
 * используют его; второй реализации нет, и редактор не тянет разбор из экранов
 * (`editor/` ← `screens/` запрещено — иначе верхний слой зависит от нижнего).
 *
 * Сторож зелёный на исправленном коде и краснеет, если разбор снова раздвоится
 * или вкладка вернёт собственную реализацию.
 *
 * Входит в обычный прогон `npm -w @etn/client test`.
 */

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { selfSourceAnchorSuite } from './guard-helpers.js';

const RENDERER = resolve(import.meta.dirname, '..', 'src', 'renderer');

function read(...parts: string[]): string {
  return readFileSync(resolve(RENDERER, ...parts), 'utf8');
}

const LIB = read('lib', 'record-title.ts');
const DIARY = read('screens', 'chronicle', 'diary.ts');
const CHRONO_TAB = read('editor', 'chrono-tab.ts');

/**
 * Зависимость `editor/` от экрана «Дневник» — и статическая, и ЛЕНИВАЯ
 * (0.17.2, задача `c410ab3c`, круг 2): прежний шаблон проверял только
 * `from '…'`, поэтому `await import('../screens/chronicle/chronicle.js')`
 * проходил мимо сторожа. Навигационные входы экрана достаются через
 * `lib/chronicle-nav.ts`, привязка мысли — через `lib/record-attach.ts`:
 * других причин тянуть экран из редактора нет.
 */
const CHRONICLE_IMPORT = /(?:\bfrom\s*|\bimport\(\s*)['"]\.\.\/screens\/chronicle\//;

/** Все исходники редактора: правило действует на каталог, а не на один файл. */
function editorSources(): Array<{ file: string; source: string }> {
  return readdirSync(resolve(RENDERER, 'editor'))
    .filter((name) => name.endsWith('.ts'))
    .map((name) => ({
      file: `editor/${name}`,
      source: readFileSync(resolve(RENDERER, 'editor', name), 'utf8'),
    }));
}

describe('сторож: единый разбор производного заголовка записи (8e4a965f)', () => {
  it('разбор и пределы длины живут в lib/record-title.ts', () => {
    assert.match(LIB, /LEADING_MD_MARKER_RE/, 'снятие ведущих markdown-маркеров');
    assert.match(LIB, /function recordTitleFromBody\(/, 'первая непустая строка тела');
    assert.match(LIB, /function recordDisplayTitle\(/, 'отображаемый заголовок');
    assert.match(LIB, /RECORD_DISPLAY_TITLE_MAX = 150/, 'лимит ленты — 150');
    assert.match(LIB, /EDITOR_RECORD_TITLE_MAX = 250/, 'лимит вкладки редактора — 250');
  });

  it('лента не держит вторую реализацию разбора', () => {
    assert.ok(
      !/LEADING_MD_MARKER_RE/.test(DIARY) && !/recordTitleFromBody/.test(DIARY),
      'screens/chronicle/diary.ts делегирует разбор общему модулю',
    );
  });

  it('вкладка редактора использует общий модуль, а не свои строки заметки', () => {
    assert.match(
      CHRONO_TAB,
      /import \{[^}]*recordDisplayTitle[^}]*\} from '\.\.\/lib\/record-title\.js'/,
      'импорт общего разбора',
    );
    // Источник заголовка проходит через резолвер ID-форм (ошибка 8b647f6c),
    // поэтому общий разбор вызывается на подставленном источнике — сам разбор
    // по-прежнему один, из `lib/record-title.ts` с лимитом вкладки.
    assert.match(
      CHRONO_TAB,
      /recordDisplayTitle\([^)]*EDITOR_RECORD_TITLE_MAX\)/,
      'ячейка «Заголовок» — общий помощник с лимитом вкладки',
    );
    assert.ok(
      !/body_md\.split\(/.test(CHRONO_TAB),
      'собственного разбора первой непустой строки во вкладке нет',
    );
  });

  it('редактор не тянет экран «Дневник» ни статически, ни лениво', () => {
    const offenders = editorSources()
      .filter(({ source }) => CHRONICLE_IMPORT.test(source))
      .map(({ file }) => file);
    assert.deepEqual(
      offenders,
      [],
      `нет зависимости editor/ ← screens/chronicle (в т.ч. динамических импортов): ${offenders.join(', ')}`,
    );
  });

  it('правило краснеет и на статическом, и на ленивом импорте экрана', () => {
    assert.match(
      "import { openChronicleDay } from '../screens/chronicle/chronicle.js';",
      CHRONICLE_IMPORT,
      'статический импорт',
    );
    assert.match(
      "const m = await import('../screens/chronicle/chronicle.js');",
      CHRONICLE_IMPORT,
      'ленивый динамический импорт',
    );
    assert.ok(
      !CHRONICLE_IMPORT.test("import { openChronicleDay } from '../lib/chronicle-nav.js';"),
      'посредник нижнего слоя правилу не соответствует — он и предписан',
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
const SELF_SOURCE_SKELETON_HASH = '16814a325e1e1125';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'разбор и пределы длины живут в lib/record-title.ts', hash: 'ccc4d869386fb0f2' },
  { name: 'лента не держит вторую реализацию разбора', hash: 'e4be1f402ee4f7ed' },
  { name: 'вкладка редактора использует общий модуль, а не свои строки заметки', hash: '4f6de4ed8cddffd7' },
  { name: 'редактор не тянет экран «Дневник» ни статически, ни лениво', hash: 'b593f73d55ba423a' },
  { name: 'правило краснеет и на статическом, и на ленивом импорте экрана', hash: '1e0e52752e9e8143' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(import.meta.url, 'guard-record-title.test.ts', SELF_SOURCE_SKELETON_HASH, SELF_SOURCE_ANCHORS);
