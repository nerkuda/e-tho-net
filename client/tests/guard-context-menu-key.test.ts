/**
 * Сторож пути `Shift+F10` к контекст-меню экранных поверхностей (требование
 * `07ab244c`, задача `62032bf9`, конвенция `ea469a22`).
 *
 * Правило: у поверхности, где меню элемента открывается правым кликом, тот же
 * состав пунктов доступен по `Shift+F10`/клавише `ContextMenu` для ТЕКУЩЕГО
 * элемента каретки. Клавишу ловит общий механизм (контекст реестра действий),
 * экран только отдаёт вызов СВОЕГО меню: обработчиков `F10` в экранах нет.
 *
 * Сторож краснеет, если:
 *  - у поверхности из перечня требования пропал путь клавиши (маркер ниже);
 *  - в экранном слое появился собственный `keydown`-обработчик `F10`;
 *  - из реестра пропало действие контекст-меню поверхности или его сочетание.
 *
 * Входит в обычный `npm -w @etn/client test`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { selfSourceAnchorSuite } from './guard-helpers.js';

const RENDERER_ROOT = path.resolve(import.meta.dirname, '..', 'src', 'renderer');

/** Путь клавиши у поверхности из перечня требования `07ab244c`. */
interface MenuKeySurface {
  /** Файл относительно `renderer/`, posix. */
  file: string;
  /** Маркер общего пути: привязка действия или вызов меню ядра. */
  marker: RegExp;
  note: string;
}

const SURFACES: readonly MenuKeySurface[] = [
  {
    file: 'lib/thought-cloud.ts',
    marker: /binding\('cloud\.menu'/,
    note: 'облачка вне карты: выделение, закреплённые, история, чипы',
  },
  {
    file: 'lib/ui/list.ts',
    marker: /binding\('list\.menu'/,
    note: 'списки экранов (общее ядро)',
  },
  {
    file: 'lib/ui/table.ts',
    marker: /binding\('table\.menu'/,
    note: 'таблицы экранов (общее ядро)',
  },
  {
    file: 'lib/ui/strip-nav.ts',
    marker: /binding\('strip\.menu'/,
    note: 'полосы кнопок, вкладки сетей и ▾N',
  },
  {
    file: 'canvas/kbd-nav.ts',
    marker: /openCloudContextMenu/,
    note: 'карта: облачко каретки',
  },
  {
    file: 'screens/structures/kbd-nav.ts',
    marker: /openCloudContextMenu/,
    note: 'структуры: узел каретки',
  },
  {
    file: 'screens/chronicle/feed-nav.ts',
    marker: /onMenu\?:/,
    note: 'дневник: запись и день',
  },
  {
    file: 'screens/chronicle/chronicle.ts',
    marker: /dayMenuItems/,
    note: 'дневник: единый состав меню дня',
  },
  {
    file: 'editor/attachments.ts',
    marker: /onMenu: \(attachment\)/,
    note: 'вкладка «Вложения»',
  },
  {
    file: 'lib/shortcut-editor.ts',
    marker: /onMenu: \(entry\)/,
    note: 'редактор сочетаний: запись и сброс строки',
  },
  {
    file: 'screens/publications/library-nav.ts',
    marker: /onMenu\?:/,
    note: 'публикации: полка и карточка',
  },
  {
    file: 'screens/publications/publications.ts',
    marker: /onMenu: \(entity, el\)/,
    note: 'публикации: меню правого клика',
  },
];

/** Действия реестра, дающие клавишу контекст-меню поверхностям. */
const ACTIONS: readonly string[] = [
  'cloud.menu',
  'list.menu',
  'table.menu',
  'strip.menu',
  'canvas.menu',
  'structures.menu',
];

function read(rel: string): string {
  return fs.readFileSync(path.join(RENDERER_ROOT, rel), 'utf8');
}

/** Файлы экранного слоя (рекурсивно). */
function screenFiles(dir = path.join(RENDERER_ROOT, 'screens'), prefix = 'screens'): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) out.push(...screenFiles(path.join(dir, entry.name), rel));
    else if (entry.name.endsWith('.ts')) out.push(rel);
  }
  return out;
}

describe('сторож: Shift+F10 открывает контекст-меню текущего элемента (07ab244c)', () => {
  it('у каждой поверхности перечня есть путь клавиши к своему меню', () => {
    const missing = SURFACES.filter((surface) => !surface.marker.test(read(surface.file))).map(
      (surface) => `${surface.file} — ${surface.note}`,
    );
    assert.deepEqual(missing, [], `потерян путь Shift+F10:\n${missing.join('\n')}`);
  });

  it('карта и «Структуры» открывают меню тем же путём, что правый клик', () => {
    // Оба экрана зовут меню облачка через фабрику (`openCloudContextMenu`):
    // это ровно тот обработчик, который висит на правом клике, — состав
    // пунктов не может разойтись. Сочетание обязано быть привязано в контексте
    // реестра: сам обработчик без `binding(<surface>.menu)` мёртв (карта
    // потеряла Shift+F10 — обнаружено сценарием ошибки 2029119a).
    const surfaces = [
      { file: 'canvas/kbd-nav.ts', binding: "binding('canvas.menu'" },
      { file: 'screens/structures/kbd-nav.ts', binding: "binding('structures.menu'" },
    ];
    for (const { file, binding } of surfaces) {
      const text = read(file);
      assert.ok(
        text.includes('openCloudContextMenu'),
        `${file}: меню открывается не через облачко`,
      );
      assert.ok(text.includes(binding), `${file}: сочетание Shift+F10 не привязано (${binding})`);
      assert.ok(
        !/addEventListener\('keydown'/.test(text),
        `${file}: экранный keydown-обработчик вместо контекста реестра`,
      );
    }
  });

  it('экраны не заводят собственных keydown-обработчиков F10/ContextMenu', () => {
    const offenders: string[] = [];
    for (const file of screenFiles()) {
      const text = read(file);
      if (!text.includes("addEventListener('keydown'")) continue;
      for (const line of text.split(/\r?\n/)) {
        if (!line.includes("addEventListener('keydown'")) continue;
        if (/F10|ContextMenu/.test(line)) offenders.push(`${file}: ${line.trim()}`);
      }
    }
    assert.deepEqual(
      offenders,
      [],
      `клавиша должна идти через реестр действий и общее ядро:\n${offenders.join('\n')}`,
    );
  });

  it('реестр знает действия контекст-меню и сочетание Shift+F10/ContextMenu', () => {
    const registry = read('lib/action-registry.ts');
    for (const id of ACTIONS) {
      assert.ok(registry.includes(`'${id}'`), `в реестре нет действия ${id}`);
    }
    assert.ok(
      registry.includes("['Shift+F10', 'ContextMenu']"),
      'сочетание Shift+F10/ContextMenu пропало из реестра',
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
const SELF_SOURCE_SKELETON_HASH = 'ad7869dbb9e2774f';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'у каждой поверхности перечня есть путь клавиши к своему меню', hash: '2cee0a5c71c5b9a1' },
  { name: 'карта и «Структуры» открывают меню тем же путём, что правый клик', hash: '7d7e3a82738efd8b' },
  { name: 'экраны не заводят собственных keydown-обработчиков F10/ContextMenu', hash: '3b5e7badbcaa5fd5' },
  { name: 'реестр знает действия контекст-меню и сочетание Shift+F10/ContextMenu', hash: '2e17f8d5cc591b59' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(import.meta.url, 'guard-context-menu-key.test.ts', SELF_SOURCE_SKELETON_HASH, SELF_SOURCE_ANCHORS);
