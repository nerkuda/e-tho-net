/**
 * Сторож контракта моста «поле поиска → список» (стандарт b6b2821d,
 * задача 15236418).
 *
 * Правило: вызов `bindSearchNav(search, { handleKey })` обязан передавать
 * модификаторы нажатия в обработчик списка —
 * `handleKey: (key, modifiers) => target.handleKey(key, modifiers)`.
 * Иначе Ctrl+↑/↓ из поля поиска приходит в фасад как обычная ↑/↓ (или теряется
 * вовсе), и сворачивание группы/полки из поиска молча перестаёт работать.
 * Мост не разбирает клавиши повторно — он лишь пробрасывает событие.
 *
 * Почему отдельный сторож: тест моста (`lib-ui-list-nav.test.ts`) проверяет
 * сам мост, но не потребителей. Возврат к прежней форме
 * `handleKey: (key) => nav.handleKey(key)` в любом экране проходит остальные
 * тесты зелёными — ловится только структурной проверкой вызовов.
 *
 * Область — `src/renderer/**`, кроме самого моста (`lib/ui/search-nav.ts`,
 * там объявление функции, а не подключение). SAM-проверка: фикстура без
 * модификаторов обязана краснеть.
 *
 * Сторож входит в обычный прогон `npm -w @etn/client test`.
 * Якорь самопроверки: `SELF_SOURCE_ANCHORS` + `selfSourceAnchorsViolations` держат
 * полный текст каждого `it(...)`, `SELF_SOURCE_SKELETON_HASH` + `selfSourceSkeletonViolations` —
 * весь код, фикстуры и чтения источников вне `it`; подмена чтения/источника, no-op
 * помощника, снятие `it`/ассерта — красный (скелет помнит и число `it`); пара
 * взаимных якорных `it` ловит снятие каждого из них, identity `SELF_FILE` (где есть) и
 * `fs.statSync`-сверка — подмену собственного файла копией-фикстурой.
 * Границы самопроверки (точный список; пересчёт — `npm run guard:anchors -- <пакет>`,
 * проверка без записи — `npm run guard:anchors:check -- <пакет>`; свежесть якорей
 * стережёт `guard-anchors-fresh.test.ts`):
 *  1. Снятие якорного блока целиком (`self-source-anchors:start`…`end`) или обоих
 *     якорных `it` при целых константах ловится проверкой свежести якорей
 *     (`npm run guard:anchors:check -- <путь>`; для `guard-*.test.ts` — также
 *     `guard-anchors-fresh.test.ts` и `npm run guard:anchors:check -- <пакет>`),
 *     а в сторожах с позитивами-мета «якорь: … удерживается» — ещё и самим
 *     сторожем (красный логический `it`).
 *  2. Правка теста с полным пересчётом обоих хешей штатным генератором (включая
 *     подмену источника/чтения с пересчётом) — открытая граница, вынесена заказчику
 *     (решение по стандарту `f36a5207`).
 *  3. `fs.statSync`-сверка сравнивает длину, а не содержимое: подмена чтения
 *     собственного файла копией-фикстурой той же длины ею не ловится.
 *  4. Только `guard-attachment-path-boundary`: правило проверяет присутствие вызова
 *     `resolveStoredAttachmentPathInside` в теле функции, а не в каждой ветке —
 *     снятие одного из двух вызовов в `resolveBoundedEtnxTargetPath`
 *     (`export-service.ts`) остаётся зелёным.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { listSourceFiles, selfSourceAnchorHash, selfSourceAnchorsViolations, selfSourceSkeletonHash, selfSourceSkeletonViolations } from './guard-helpers.js';

const RENDERER = path.resolve(import.meta.dirname, '..', 'src', 'renderer');

/** Объявление моста: вызовы ищем только у потребителей. */
const BRIDGE_DECLARATION = 'lib/ui/search-nav.ts';

/**
 * Потребители моста: у каждого обязано быть подключение с модификаторами.
 * Перечень фиксирует охват явно — новый потребитель без записи сюда всё равно
 * проверяется сканированием каталога, но сломать существующий незаметно нельзя.
 */
const BRIDGE_CONSUMERS = [
  'lib/property-list.ts',
  'lib/saved-filter-bar.ts',
  'lib/entity-picker.ts',
  'screens/publications/publications.ts',
  'editor/attachment-picker.ts',
  'editor/attachments.ts',
  'trash.ts',
  'admin/admin.ts',
  'screens/type-manager.ts',
  'screens/property-manager.ts',
] as const;

/** Один вызов `bindSearchNav(` с номером строки и текстом до `);`. */
interface BridgeCall {
  line: number;
  chunk: string;
}

/** Все вызовы моста в исходнике. Аргументы вызова заканчиваются на `);`. */
export function bridgeCalls(source: string): BridgeCall[] {
  const out: BridgeCall[] = [];
  // `unbindSearchNav(` — не вызов моста: перед `bindSearchNav(` не должно быть
  // символа идентификатора (иначе снятие подписки считалось бы подключением).
  const call = /(?<![\w$])bindSearchNav\(/g;
  for (let match = call.exec(source); match !== null; match = call.exec(source)) {
    const start = match.index;
    const end = source.indexOf(');', start);
    const stop = end < 0 ? source.length : end + 2;
    out.push({
      line: source.slice(0, start).split('\n').length,
      chunk: source.slice(start, stop),
    });
  }
  return out;
}

/**
 * Нарушение контракта: обработчик не принимает `modifiers` либо не передаёт
 * их в `handleKey` цели. Проверяются обе половины — иначе форма
 * `(key, modifiers) => nav.handleKey(key)` потеряет Ctrl так же молча.
 */
export function violatesBridgeContract(chunk: string): boolean {
  if (!/handleKey:/.test(chunk)) return true;
  if (!/handleKey:\s*\([^)]*\bmodifiers\b[^)]*\)\s*=>/.test(chunk)) return true;
  return !/\.handleKey\(\s*key\s*,\s*modifiers\s*\)/.test(chunk);
}

/** Нарушения в каталоге: `путь:строка`. */
export function findBridgeContractViolations(rootDir: string): string[] {
  const out: string[] = [];
  for (const file of listSourceFiles(rootDir, { extensions: ['.ts'] })) {
    const rel = path.relative(rootDir, file).replace(/\\/g, '/');
    if (rel === BRIDGE_DECLARATION) continue;
    const source = fs.readFileSync(file, 'utf8');
    if (!source.includes('bindSearchNav(')) continue;
    for (const call of bridgeCalls(source)) {
      if (violatesBridgeContract(call.chunk)) out.push(`${rel}:${call.line}`);
    }
  }
  return out.sort();
}

/**
 * Обязательный набор моста: клавиши, доступные списку прямо из поля поиска
 * (решение задачи 7d3e3818 — полный набор списка, не только стрелки).
 */
export const REQUIRED_SEARCH_NAV_KEYS = [
  'ArrowUp',
  'ArrowDown',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'Enter',
  'Ctrl+ArrowUp',
  'Ctrl+ArrowDown',
  // Меню текущей строки из единственной остановки Tab (задача 9ccc567b,
  // круг 2): список без roving-фокуса обязан давать клавиатурный путь к
  // операциям строки; сочетание то же, что `list.menu` на самой строке.
  'Shift+F10',
  'ContextMenu',
] as const;

/**
 * Дефекты набора моста: клавиша объявлена в `SEARCH_NAV_KEYS`, но у неё нет
 * привязки контекста к записи реестра, либо наоборот. Сочетания живут в
 * умолчаниях записей `listSearch.*` (задача 7a262f49), поэтому полнота
 * умолчаний проверяется отдельно по реестру. Мутация любой клавиши набора
 * (в том числе PgUp/PgDn/Home/End) обязана краснеть: иначе клавиша молча
 * перестанет доходить из поля поиска до списка, и заметит это только живой
 * прогон.
 */
export function searchNavKeyDefects(source: string): string[] {
  const decl = /export const SEARCH_NAV_KEYS\s*=\s*\[([\s\S]*?)\]\s*as const/.exec(source);
  if (decl === null) return ['SEARCH_NAV_KEYS: объявление не найдено'];
  const declared = new Set([...decl[1]!.matchAll(/'([^']+)'/g)].map((match) => match[1]));
  const defects: string[] = [];
  for (const key of REQUIRED_SEARCH_NAV_KEYS) {
    if (!declared.has(key)) defects.push(`SEARCH_NAV_KEYS: нет ${key}`);
    const command = SEARCH_NAV_COMMANDS[key];
    if (!source.includes(`binding('listSearch.${command}'`)) {
      defects.push(`привязка: нет ${key}`);
    }
  }
  return defects;
}

/** Клавиша моста → id записи реестра контекста `listSearch.*`. */
const SEARCH_NAV_COMMANDS: Readonly<Record<(typeof REQUIRED_SEARCH_NAV_KEYS)[number], string>> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  Home: 'home',
  End: 'end',
  PageUp: 'pageUp',
  PageDown: 'pageDown',
  Enter: 'enter',
  'Ctrl+ArrowUp': 'collapse',
  'Ctrl+ArrowDown': 'expand',
  // Обе клавиши меню — одна запись реестра (одна привязка контекста).
  'Shift+F10': 'menu',
  ContextMenu: 'menu',
};

/** Файлы каталога, подключающие мост (для проверки охвата перечня). */
export function bridgeConsumerFiles(rootDir: string): string[] {
  const out: string[] = [];
  for (const file of listSourceFiles(rootDir, { extensions: ['.ts'] })) {
    const rel = path.relative(rootDir, file).replace(/\\/g, '/');
    if (rel === BRIDGE_DECLARATION) continue;
    if (bridgeCalls(fs.readFileSync(file, 'utf8')).length > 0) out.push(rel);
  }
  return out.sort();
}

describe('guard: мост поиска передаёт модификаторы (15236418, стандарт b6b2821d)', () => {
  it('все вызовы bindSearchNav передают модификаторы в handleKey', () => {
    const found = findBridgeContractViolations(RENDERER);
    assert.deepEqual(
      found,
      [],
      `Вызовы bindSearchNav без передачи модификаторов: ${found.join(', ')}. ` +
        'Форма обязательна: `handleKey: (key, modifiers) => target.handleKey(key, modifiers)` — ' +
        'иначе Ctrl+↑/↓ из поля поиска читается списком как обычная ↑/↓ (стандарт b6b2821d).',
    );
  });

  it('перечень потребителей моста полон и каждый подключает мост', () => {
    const files = bridgeConsumerFiles(RENDERER);
    for (const rel of BRIDGE_CONSUMERS) {
      assert.ok(files.includes(rel), `${rel}: перечень потребителей устарел — мост не найден`);
    }
  });

  it('правило краснеет на вызове без модификаторов (самопроверка)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-guard-search-nav-mods-'));
    try {
      fs.mkdirSync(path.join(dir, 'fresh'));
      // Нарушение: модификаторы не принимаются и не передаются.
      fs.writeFileSync(
        path.join(dir, 'fresh', 'old-form.ts'),
        'bindSearchNav(input, { handleKey: (key) => table.handleKey(key) });\n',
        'utf8',
      );
      assert.deepEqual(
        findBridgeContractViolations(dir),
        ['fresh/old-form.ts:1'],
        'вызов без модификаторов обязан попадать в нарушение',
      );
      // Правильная форма — в том числе многострочная, как в живых потребителях.
      fs.writeFileSync(
        path.join(dir, 'fresh', 'new-form.ts'),
        'bindSearchNav(input, { handleKey: (key, modifiers) => table.handleKey(key, modifiers) });\n' +
          'bindSearchNav(search, {\n' +
          '  handleKey: (key, modifiers) => nav?.handleKey(key, modifiers) === true,\n' +
          '});\n',
        'utf8',
      );
      assert.deepEqual(findBridgeContractViolations(dir), ['fresh/old-form.ts:1']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('набор моста полный; умолчания реестра и мутации PgUp/PgDn/Home/End краснеют', async () => {
    const source = fs.readFileSync(path.join(RENDERER, BRIDGE_DECLARATION), 'utf8');
    assert.deepEqual(searchNavKeyDefects(source), [], 'набор моста обязан быть полным');

    // Полнота сочетаний — в умолчаниях записей реестра, а не в литералах моста.
    const { UI_KEYMAP_ACTION_DEFS } = await import('../src/renderer/lib/action-registry.js');
    const defaults = new Map(
      UI_KEYMAP_ACTION_DEFS.map((action) => [action.id, action.defaultChords]),
    );
    for (const key of REQUIRED_SEARCH_NAV_KEYS) {
      const command = SEARCH_NAV_COMMANDS[key];
      const chords = defaults.get(`listSearch.${command}`);
      assert.ok(chords !== undefined, `listSearch.${command}: запись реестра не найдена`);
      assert.ok(chords.includes(key), `listSearch.${command}: умолчание содержит ${key}`);
    }

    for (const keyName of ['Home', 'End', 'PageUp', 'PageDown'] as const) {
      // Мутация 1: клавиша выпала из объявленного набора SEARCH_NAV_KEYS.
      const withoutDeclaration = source.replace(new RegExp(`\\n\\s*'${keyName}',`), '');
      assert.notEqual(withoutDeclaration, source, `${keyName}: строка набора найдена`);
      assert.ok(
        searchNavKeyDefects(withoutDeclaration).includes(`SEARCH_NAV_KEYS: нет ${keyName}`),
        `${keyName}: выпадение из SEARCH_NAV_KEYS обязано краснеть`,
      );

      // Мутация 2: у клавиши пропала привязка контекста (набор объявлен, но
      // нажатие не перехватывается).
      const command = SEARCH_NAV_COMMANDS[keyName];
      const withoutBinding = source.replace(
        `binding('listSearch.${command}'`,
        `binding('listSearch.${command}.gone'`,
      );
      assert.notEqual(withoutBinding, source, `${keyName}: привязка найдена`);
      assert.ok(
        searchNavKeyDefects(withoutBinding).includes(`привязка: нет ${keyName}`),
        `${keyName}: пропажа привязки обязана краснеть`,
      );
    }
  });
});

/* self-source-anchors:start */
/**
 * Якорь самопроверки: полный текст каждого верхнеуровневого `it(...)` этого
 * файла удержан по хешу, а весь остальной код, фикстуры и чтения источников —
 * хешем скелета (файл без блока якорей, комментариев и `it`). Снятие `it`,
 * изменение ассерта, no-op помощника или подмена чтения/источника — красный;
 * пара взаимных якорных `it` ловит снятие каждого из них и подмену собственного
 * чтения; границы самопроверки — точный список 1–4 в шапке файла, пересчёт —
 * `npm run guard:anchors -- <пакет>`; свежесть якорей стережёт
 * `guard-anchors-fresh.test.ts`.
 */
const SELF_SOURCE_SKELETON_HASH = '2dc87897bbf52720';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'все вызовы bindSearchNav передают модификаторы в handleKey', hash: '363eaac3a133ebf0' },
  { name: 'перечень потребителей моста полон и каждый подключает мост', hash: '3dfc365f61382c4e' },
  { name: 'правило краснеет на вызове без модификаторов (самопроверка)', hash: '9cef49f357b46575' },
  { name: 'набор моста полный; умолчания реестра и мутации PgUp/PgDn/Home/End краснеют', hash: '7675f9535c967682' },
  { name: 'якорь самопроверки: тексты it не сокращены (прямой)', hash: '20a7fb8741d0850c' },
  { name: 'якорь самопроверки: тексты it не сокращены (взаимный)', hash: '9af619796dab2b86' },
];

describe('якорь самопроверки: тексты it не сокращены', () => {
  it('якорь самопроверки: тексты it не сокращены (прямой)', () => {
    const source = fs.readFileSync(new URL(import.meta.url), 'utf8');
    assert.equal(
      fs.statSync(new URL(import.meta.url)).size,
      Buffer.byteLength(source, 'utf8'),
      'чтение сторожа не совпадает с реальным размером файла',
    );
    const skeletonFound = selfSourceSkeletonViolations(source, SELF_SOURCE_SKELETON_HASH);
    assert.deepEqual(skeletonFound, [], skeletonFound.join('\n'));
    assert.equal(
      selfSourceSkeletonViolations('const x = 1;', 'broken').length,
      1,
      'фикстура скелета: несовпавший якорь — красный',
    );
    assert.equal(
      selfSourceSkeletonViolations('const x = 1;', selfSourceSkeletonHash('const x = 1;')).length,
      0,
      'фикстура скелета: совпавший якорь — чисто',
    );
    const found = selfSourceAnchorsViolations(source, SELF_SOURCE_ANCHORS);
    assert.deepEqual(found, [], found.join('\n'));
    const probe = 'it("x", () => { assert.ok(true); })';
    assert.equal(
      selfSourceAnchorsViolations(probe, [{ name: 'x', hash: selfSourceAnchorHash(probe) }]).length,
      0,
      'фикстура якоря: совпадающий текст — чисто',
    );
    assert.equal(
      selfSourceAnchorsViolations(probe, [{ name: 'x', hash: 'broken' }]).length,
      1,
      'фикстура якоря: изменённый текст — красный',
    );
  });

  it('якорь самопроверки: тексты it не сокращены (взаимный)', () => {
    const source = fs.readFileSync(new URL(import.meta.url), 'utf8');
    assert.equal(
      fs.statSync(new URL(import.meta.url)).size,
      Buffer.byteLength(source, 'utf8'),
      'чтение сторожа не совпадает с реальным размером файла',
    );
    const skeletonFound = selfSourceSkeletonViolations(source, SELF_SOURCE_SKELETON_HASH);
    assert.deepEqual(skeletonFound, [], skeletonFound.join('\n'));
    const found = selfSourceAnchorsViolations(source, SELF_SOURCE_ANCHORS);
    assert.deepEqual(found, [], found.join('\n'));
  });
});
/* self-source-anchors:end */
