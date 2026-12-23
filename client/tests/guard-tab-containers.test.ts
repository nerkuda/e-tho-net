/**
 * Сторож: каждый контейнер вкладок регистрируется в общем реестре Alt+цифр
 * (требование 31980c9d, задача 7cf99a14; замечание верификатора f6062a3f).
 *
 * Правило. Список владельцев контейнеров вкладок — четырёхугольник требования:
 * вкладки редактора (1..7), разделы диалога «Все настройки» (1..5), режимы
 * библиотеки публикаций «Полки»/«Список» (1..2) и табы сетей. Каждый обязан
 * вызвать `registerTabContainer` (`lib/tab-containers.ts`) с тремя полями
 * `root`/`count`/`activate` и снять регистрацию при teardown — иначе Alt+цифры
 * в этом контейнере молча не работают, а профильные тесты остаются зелёными
 * (именно так мутация «удалить регистрацию из settings.ts» прошла мимо
 * приёмки).
 *
 * Почему текстовый сторож. Регистрация — это вызов внутри `mount`-функции
 * экрана, которую в node-тестах не поднять без Electron-окружения; живой
 * сценарий стенда проверяет только те контейнеры, куда дошёл (редактор и
 * полоса сетей). Сторож сканирует исходники — тот же приём, что у
 * `guard-keymap-single-point`: удаление вызова краснит тест в обычном
 * `npm -w @etn/client test`.
 *
 * Владельцы не могут обойти список: регистрация вне перечисленных файлов —
 * тоже нарушение (второй контейнер задваивает Alt+цифры и путает разрешение
 * фокуса).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { selfSourceAnchorSuite } from './guard-helpers.js';

const RENDERER_ROOT = path.resolve(import.meta.dirname, '..', 'src', 'renderer');
const REGISTRY_REL = 'lib/tab-containers.ts';

/** Владелец контейнера вкладок: файл, что за вкладки и якорь счётчика. */
interface TabContainerOwner {
  /** Путь от `renderer/` (posix). */
  file: string;
  /** Контейнер требования 31980c9d — для сообщений об ошибке. */
  container: string;
  /** Подстрока счётчика: сколько вкладок отдаёт владелец. */
  countAnchor: string;
}

/**
 * Ожидаемые владельцы контейнеров вкладок (требование 31980c9d). Новый
 * контейнер вкладок — новая запись здесь и в реестре: без регистрации
 * Alt+цифры в нём не работают.
 */
const OWNERS: readonly TabContainerOwner[] = [
  {
    file: 'editor/editor.ts',
    container: 'вкладки редактора (1..7)',
    countAnchor: 'tabsFor(renderCtx).length',
  },
  {
    file: 'screens/settings.ts',
    container: 'разделы диалога «Все настройки» (1..5)',
    countAnchor: 'SECTION_ORDER.length',
  },
  {
    file: 'screens/publications/publications.ts',
    container: 'режимы библиотеки публикаций «Полки»/«Список» (1..2)',
    countAnchor: 'count: () => 2',
  },
  {
    file: 'screens/tabs/tabs.ts',
    container: 'табы открытых сетей',
    countAnchor: 'store.state.tabs.length',
  },
];

/** Рекурсивно собирает `.ts`-файлы под каталогом (posix-пути от `renderer/`). */
function collectTsFiles(dir: string, base = ''): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = base === '' ? entry.name : `${base}/${entry.name}`;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectTsFiles(abs, rel));
    else if (entry.isFile() && entry.name.endsWith('.ts')) out.push(rel);
  }
  return out;
}

const SOURCES = new Map(
  collectTsFiles(RENDERER_ROOT).map((rel) => [
    rel,
    fs.readFileSync(path.join(RENDERER_ROOT, rel), 'utf8'),
  ]),
);

/** Число вызовов регистрации в исходнике (импорт вызовом не считается). */
function countRegistrations(source: string): number {
  return source.match(/registerTabContainer\s*\(/g)?.length ?? 0;
}

/** Импорт регистратора из реестра (путь относительный — от владельца). */
const IMPORT_RE =
  /import\s*\{[^}]*\bregisterTabContainer\b[^}]*\}\s*from\s*'[^']*lib\/tab-containers\.js'/;

/**
 * Тело вызова `registerTabContainer({ … })`: от первой скобки до парной
 * (строковые литералы пропускаются — внутри есть `() => …`). `null` — вызова нет.
 */
function registrationBlock(source: string): string | null {
  const start = source.search(/registerTabContainer\s*\(/);
  if (start < 0) return null;
  const open = source.indexOf('(', start);
  if (open < 0) return null;
  let depth = 0;
  let quote: string | null = null;
  for (let i = open; i < source.length; i += 1) {
    const ch = source[i];
    if (quote !== null) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  return null;
}

describe('сторож: контейнеры вкладок зарегистрированы в реестре Alt+цифр (задача 7cf99a14)', () => {
  it('реестр объявляет контекст и девять слотов без собственного keydown', () => {
    const registry = SOURCES.get(REGISTRY_REL);
    assert.ok(registry !== undefined, `есть ${REGISTRY_REL}`);
    assert.match(registry, /export const TAB_CONTAINER_CONTEXT_ID = 'tabs-container'/, 'контекст');
    assert.match(registry, /export const TAB_CONTAINER_SLOTS = 9/, 'девять слотов Alt+1…Alt+9');
    assert.match(registry, /defineKeyContext\s*\(/, 'контекст объявляется в диспетчере');
    assert.match(registry, /pushKeyContext\s*\(/, 'контекст кладётся на стек по фокусу');
    assert.equal(
      registry.match(/addEventListener\??\.?\(\s*['"]keydown['"]/g)?.length ?? 0,
      0,
      'реестр не заводит собственный keydown — клавиатура только через lib/keymap',
    );
  });

  for (const owner of OWNERS) {
    it(`${owner.file}: регистрирует контейнер «${owner.container}»`, () => {
      const source = SOURCES.get(owner.file);
      assert.ok(source !== undefined, `${owner.file}: файл существует`);
      assert.match(source!, IMPORT_RE, `${owner.file}: импорт registerTabContainer из реестра`);
      assert.equal(
        countRegistrations(source!),
        1,
        `${owner.file}: ровно одна регистрация контейнера вкладок`,
      );

      const block = registrationBlock(source!);
      assert.ok(block !== null, `${owner.file}: вызов registerTabContainer есть`);
      // Три поля контракта: корень (разрешение фокуса), счётчик (молчание при
      // одной вкладке) и исполнение (активация остаётся у владельца).
      for (const field of ['root:', 'count:', 'activate:']) {
        assert.ok(block!.includes(field), `${owner.file}: в регистрации есть поле ${field}`);
      }
      assert.ok(
        source!.includes(owner.countAnchor),
        `${owner.file}: счётчик вкладок — ${owner.countAnchor}`,
      );
      assert.match(
        source!,
        /releaseTabContainer\??\.?\s*\(\s*\)/,
        `${owner.file}: регистрация снимается при teardown`,
      );
    });
  }

  it('вне перечисленных владельцев контейнеры не регистрируются', () => {
    const owners = new Set(OWNERS.map((owner) => owner.file));
    const offenders: string[] = [];
    for (const [rel, source] of SOURCES) {
      if (rel === REGISTRY_REL || owners.has(rel)) continue;
      const count = countRegistrations(source);
      if (count > 0) offenders.push(`${rel} (${count} шт.)`);
    }
    assert.deepEqual(
      offenders,
      [],
      `новый контейнер вкладок добавляется в список владельцев сторожа: ${offenders.join('; ')}`,
    );
  });

  it('app.ts объявляет девять действий реестра от слотов реестра', () => {
    const app = SOURCES.get('app.ts');
    assert.ok(app !== undefined, 'есть app.ts');
    assert.ok(app.includes('TAB_CONTAINER_ACTIONS'), 'набор действий контейнеров объявлен');
    assert.ok(app.includes('TAB_CONTAINER_SLOTS'), 'длина набора — из реестра, не литерал');
    assert.ok(
      app.includes('scope: TAB_CONTAINER_CONTEXT_ID'),
      'область действий — контекст реестра',
    );
    assert.ok(app.includes('`Alt+${slot + 1}`'), 'сочетания Alt+1…Alt+9 строятся из слота');
    assert.ok(
      app.includes("'action.tabs.containerLast'"),
      'Alt+9 — «последняя вкладка», а не девятая по счёту',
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
const SELF_SOURCE_SKELETON_HASH = 'b59f9cd90703a4b8';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'реестр объявляет контекст и девять слотов без собственного keydown', hash: '3c9831cf69783b8b' },
  { name: '`${owner.file}: регистрирует контейнер «${owner.container}»`', hash: '714e80019c3b45a3' },
  { name: 'вне перечисленных владельцев контейнеры не регистрируются', hash: 'd10ef4885dbc04d2' },
  { name: 'app.ts объявляет девять действий реестра от слотов реестра', hash: '8ed57bc32b502570' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(import.meta.url, 'guard-tab-containers.test.ts', SELF_SOURCE_SKELETON_HASH, SELF_SOURCE_ANCHORS);
