#!/usr/bin/env node
/**
 * generate-guard-anchors — штатный пересчёт якорей самопроверки сторожей
 * (ошибка 57f99f5d, круг 2).
 *
 * Что делает. В заданных сторожах пересчитывает `SELF_SOURCE_SKELETON_HASH`
 * и `SELF_SOURCE_ANCHORS` по текущему тексту файла. Хеширует не сам: функции
 * `selfSourceSkeletonHash`, `collectSelfSourceItAnchors` берутся из
 * `guard-helpers.ts` того пакета, которому принадлежит сторож (`client` или
 * `server`) — второй реализации хеша нет. Блок якорей в файле обязан уже быть:
 * маркеры `self-source-anchors:start` и `self-source-anchors:end`.
 *
 * Запуск (TypeScript-импорт помощника, поэтому через tsx):
 *   npm run guard:anchors -- client            # все сторожа клиента
 *   npm run guard:anchors -- server            # все сторожа сервера
 *   npm run guard:anchors -- client/tests/guard-foo.test.ts
 *   npm run guard:anchors:check -- client      # только проверка, без записи
 *
 * `--check` — режим проверки: расхождение объявленных якорей с текущим
 * текстом печатается и даёт ненулевой код возврата; файлы не меняются. В
 * режиме пакета проверяются все `guard-*.test.ts` (и прочие тесты с блоком
 * якорей): сторож без блока якорей тоже даёт `STALE` и код 1. Тот же
 * инвариант проверяет тест `tests/guard-anchors-fresh.test.ts` в каждом пакете.
 *
 * Порядок после правки сторожа: правка → `npm run guard:anchors -- <пакет>` →
 * прогон сторожа (и `guard-anchors-fresh.test.ts`). Комментарии из скелета
 * вырезаются, но `stripSourceComments` наивна к кавычкам в регулярках и концу
 * файла — после правки комментариев запускай `guard:anchors:check`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..', '..');
const SKELETON_START = '/* self-source-anchors:start */';
const SKELETON_END = '/* self-source-anchors:end */';
const ANCHOR_BLOCK_MARKER_RE = /^\/\* self-source-anchors:start \*\/$/m;
const SKELETON_RE = /const SELF_SOURCE_SKELETON_HASH = '([^']*)';/;
const ANCHORS_HEADER = 'const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [';
const ANCHORS_BLOCK_RE =
  /(const SELF_SOURCE_ANCHORS: ReadonlyArray<\{ name: string; hash: string \}> = \[)([\s\S]*?)(\n\];)/;
const DECLARED_ANCHOR_RE =
  /\{ name: (?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"), hash: '([^']*)' \},/g;

const helpersCache = new Map();

/** Загружает помощник пакета: единственный источник функций хеширования. */
async function loadHelpers(packageName) {
  if (!helpersCache.has(packageName)) {
    const helpersPath = path.join(REPO_ROOT, packageName, 'tests', 'guard-helpers.ts');
    helpersCache.set(packageName, await import(pathToFileURL(helpersPath).href));
  }
  return helpersCache.get(packageName);
}

/** Пакет цели по пути от корня репозитория (`client` или `server`). */
function packageOf(relFile) {
  const first = relFile.split('/')[0];
  return first === 'client' || first === 'server' ? first : null;
}

/** Все сторожа пакета (`guard-*.test.ts`) и прочие тесты пакета с блоком якорей. */
function listPackageTests(packageName) {
  const testsDir = path.join(REPO_ROOT, packageName, 'tests');
  return fs
    .readdirSync(testsDir)
    .filter((name) => name.endsWith('.test.ts'))
    .map((name) => `${packageName}/tests/${name}`)
    .filter((relFile) => {
      if (path.basename(relFile).startsWith('guard-')) return true;
      return ANCHOR_BLOCK_MARKER_RE.test(fs.readFileSync(path.join(REPO_ROOT, relFile), 'utf8'));
    })
    .sort();
}

/** Разворачивает аргумент CLI (имя пакета или путь к файлу) в список целей. */
function resolveTargetArg(arg) {
  if (arg === 'client' || arg === 'server') return listPackageTests(arg);
  const fromRoot = path.resolve(REPO_ROOT, arg);
  const abs = fs.existsSync(fromRoot) ? fromRoot : path.resolve(process.cwd(), arg);
  if (!fs.existsSync(abs)) throw new Error(`файл не найден: ${arg}`);
  const relFile = path.relative(REPO_ROOT, abs).replace(/\\/g, '/');
  if (packageOf(relFile) === null) {
    throw new Error(`цель вне client/ и server/: ${arg}`);
  }
  return [relFile];
}

function escapeAnchorName(name) {
  return name.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function unescapeAnchorName(name) {
  return name.replace(/\\(.)/g, '$1');
}

/** Объявленные в файле якоря (для `--check` — сравнение по значениям). */
function declaredAnchorState(source) {
  const skeleton = SKELETON_RE.exec(source);
  const start = source.indexOf(ANCHORS_HEADER);
  const end = start >= 0 ? source.indexOf('\n];', start) : -1;
  if (!skeleton || start < 0 || end < 0) return null;
  const body = source.slice(start + ANCHORS_HEADER.length, end);
  const anchors = [...body.matchAll(DECLARED_ANCHOR_RE)].map((match) => ({
    name: unescapeAnchorName(match[1] ?? match[2] ?? ''),
    hash: match[3] ?? '',
  }));
  return { skeleton: skeleton[1], anchors };
}

/**
 * Пересчитывает якоря одного файла. Возвращает `{ changed, itCount, skeleton }`;
 * при `--check` файл не пишется, а расхождение возвращается как `changed`.
 */
async function recomputeFile(relFile, checkOnly) {
  const pkg = packageOf(relFile);
  if (pkg === null) throw new Error(`цель вне client/ и server/: ${relFile}`);
  const helpers = await loadHelpers(pkg);
  const absFile = path.join(REPO_ROOT, relFile);
  const source = fs.readFileSync(absFile, 'utf8');
  if (!source.includes(SKELETON_START) || !source.includes(SKELETON_END)) {
    throw new Error(`${relFile}: нет блока якорей ${SKELETON_START}…${SKELETON_END}`);
  }
  if (!SKELETON_RE.test(source)) {
    throw new Error(`${relFile}: нет объявления SELF_SOURCE_SKELETON_HASH`);
  }
  if (!ANCHORS_BLOCK_RE.test(source)) {
    throw new Error(`${relFile}: нет объявления SELF_SOURCE_ANCHORS`);
  }
  const declared = declaredAnchorState(source);
  if (declared === null) throw new Error(`${relFile}: объявления якорей не разобраны`);
  const skeleton = helpers.selfSourceSkeletonHash(source);
  let updated = source.replace(
    SKELETON_RE,
    () => `const SELF_SOURCE_SKELETON_HASH = '${skeleton}';`,
  );
  const anchors = helpers.collectSelfSourceItAnchors(updated);
  const fresh =
    declared.skeleton === skeleton &&
    declared.anchors.length === anchors.length &&
    declared.anchors.every(
      (anchor, index) => anchor.name === anchors[index].name && anchor.hash === anchors[index].hash,
    );
  const names = new Set();
  for (const anchor of anchors) {
    if (names.has(anchor.name)) {
      throw new Error(`${relFile}: дубль имени it — ${anchor.name}`);
    }
    names.add(anchor.name);
  }
  const lines = anchors
    .map((anchor) => `  { name: '${escapeAnchorName(anchor.name)}', hash: '${anchor.hash}' },`)
    .join('\n');
  updated = updated.replace(ANCHORS_BLOCK_RE, (_match, head, _body, tail) => `${head}\n${lines}${tail}`);
  const recheck = helpers.collectSelfSourceItAnchors(updated);
  if (JSON.stringify(recheck) !== JSON.stringify(anchors)) {
    throw new Error(`${relFile}: якоря нестабильны после пересчёта`);
  }
  if (helpers.selfSourceSkeletonHash(updated) !== skeleton) {
    throw new Error(`${relFile}: скелет нестабилен после пересчёта`);
  }
  const changed = updated !== source;
  if (changed && !checkOnly) fs.writeFileSync(absFile, updated, 'utf8');
  return { changed, fresh, itCount: anchors.length, skeleton };
}

async function main() {
  const argv = process.argv.slice(2);
  const checkOnly = argv.includes('--check');
  const args = argv.filter((arg) => !arg.startsWith('--'));
  if (args.length === 0) {
    console.error(
      'Использование: node --import tsx client/scripts/generate-guard-anchors.mjs ' +
        '[--check] <client|server|путь-к-сторожу>…',
    );
    process.exitCode = 1;
    return;
  }
  const targets = [...new Set(args.flatMap(resolveTargetArg))];
  let stale = 0;
  for (const relFile of targets) {
    let result;
    try {
      result = await recomputeFile(relFile, checkOnly);
    } catch (error) {
      if (!checkOnly) throw error;
      stale += 1;
      const message = error instanceof Error ? error.message : String(error);
      console.log(`STALE ${relFile} (${message})`);
      continue;
    }
    if (checkOnly) {
      if (!result.fresh) {
        stale += 1;
        console.log(`STALE ${relFile} (it=${result.itCount}, skeleton=${result.skeleton})`);
      } else {
        console.log(`OK ${relFile} (it=${result.itCount}, skeleton=${result.skeleton})`);
      }
    } else {
      console.log(
        `${result.changed ? 'PATCHED' : 'OK'} ${relFile} (it=${result.itCount}, skeleton=${result.skeleton})`,
      );
    }
  }
  if (checkOnly && stale > 0) {
    console.error(
      `Якоря устарели или неполны в ${stale} файл(ах) — пересчитай: npm run guard:anchors -- <пакет>`,
    );
    process.exitCode = 1;
  }
}

const executedDirectly =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();

if (executedDirectly) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
