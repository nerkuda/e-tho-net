/**
 * Инфраструктура тестов-сторожей (задача 8d1f8b79, веха 1 версии 0.8.2).
 *
 * Сторож — тест, который сканирует исходники на запрещённые конструкции
 * и падает на каждом совпадении: правило чистоты проверяется обычным
 * прогоном `npm test`, а не ревью. Правило без сторожа не считается
 * введённым, а сторож подключается только зелёным — в том же изменении,
 * которое устраняет нарушения (стандарт «Правило без теста-сторожа
 * не считается введённым» в мыслесети ETN).
 *
 * Пример зелёного сторожа — `guard-renderer-electron.test.ts` в этом же
 * каталоге; запреты вех 2–7 (`guard-thought-cloud`, `guard-entity-picker`,
 * `guard-value-editor`, `guard-filter-builder`) подключаются по тому же
 * образцу. Сам хелпер проверяется тестом `guard-helpers.test.ts`.
 *
 * Копия этого файла живёт в тестах обоих пакетов (`client/tests` и
 * `server/tests`) — пакеты не импортируют тестовый код друг друга;
 * при правке API обновляй обе копии.
 *
 * Порядок пересчёта якорей самопроверки (ошибка 57f99f5d, круг 2). Штатный
 * генератор — `client/scripts/generate-guard-anchors.mjs` (функции хеширования
 * берёт из этого файла); запуск из корня: `npm run guard:anchors -- client`
 * (или `server`, или путь к сторожу), проверка без записи —
 * `npm run guard:anchors:check -- client`. После правки сторожа: правка →
 * пересчёт якорей → прогон сторожа и `guard-anchors-fresh.test.ts` (он
 * краснеет, если объявленные якоря разошлись с текущим текстом). Копии
 * `client/tests/guard-helpers.ts` и `server/tests/guard-helpers.ts` после шапки
 * обязаны совпадать посимвольно — это удерживает `guard-helpers.test.ts`.
 *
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
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

/** Одно найденное нарушение. */
export interface GuardViolation {
  /** Идентификатор правила из {@link GuardRule.name}. */
  rule: string;
  /** Путь к файлу относительно корня сканирования (слеши `/`). */
  file: string;
  /** Номер строки (с 1). */
  line: number;
  /** Текст строки с нарушением (обрезан по краям). */
  text: string;
}

/** Одно запрещающее правило сторожа. */
export interface GuardRule {
  /** Короткий идентификатор — попадает в сообщение об ошибке. */
  name: string;
  /** Человекочитаемое описание запрета — в сообщение об ошибке. */
  description: string;
  /** Регулярка, применяемая к каждой строке файла. */
  pattern?: RegExp;
  /**
   * Регулярка, применяемая к содержимому файла целиком — для многострочных
   * конструкций (например, импортов с переносами). Номер строки вычисляется
   * по позиции совпадения.
   */
  filePattern?: RegExp;
  /**
   * Фильтр файлов по относительному пути: вернула `false` — файл этим
   * правилом не сканируется. По умолчанию сканируются все файлы.
   */
  include?: (relPath: string) => boolean;
  /**
   * Исключения: вернула `true` — строка не считается нарушением. Сюда
   * попадают разрешённые места (сам общий модуль, легаси-файлы на время
   * переноса) и допустимые формы конструкции (например, `import type`).
   * `content` — содержимое файла целиком: нужно контекстным исключениям,
   * которые проверяют охватывающий код, а не номер строки. Всегда сырое:
   * комментарии не вырезаются, даже если правило просит
   * {@link GuardRule.stripComments}.
   */
  allow?: (relPath: string, line: string, lineNo: number, content: string) => boolean;
  /**
   * Сканировать файл без комментариев ({@link stripSourceComments}): строка,
   * где запрещённая конструкция лишь упомянута в пояснении, нарушением не
   * считается. Номера строк сохраняются — вырезанный текст заменяется
   * пробелами. Строковые литералы остаются: правило про SQL в строках
   * продолжает работать. По умолчанию комментарии сканируются как код.
   */
  stripComments?: boolean;
}

/** Настройки сканирования. */
export interface GuardScanOptions {
  /** Расширения файлов для сканирования. По умолчанию {@link DEFAULT_GUARD_EXTENSIONS}. */
  extensions?: string[];
  /**
   * Пути для пропуска (относительно корня, слеши `/`): точное совпадение
   * с файлом или префикс каталога.
   */
  exclude?: string[];
}

/**
 * Расширения, которые сторож считает исходниками. Сопоставление
 * регистронезависимо: `.TS` — тот же исходник, что `.ts`.
 */
export const DEFAULT_GUARD_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.cjs', '.mjs'];

/** Каталоги, которые сторож не сканирует никогда. */
const SKIP_DIRS = new Set(['node_modules', 'dist', 'out', 'release', '.git']);

/** Нормализует относительный путь к виду `a/b.ts` (слеши `/`, без `./`). */
function normalizeRel(rel: string): string {
  return rel.replace(/\\/g, '/').replace(/^\.\/+/, '');
}

/** Рекурсивно собирает файлы для сканирования (в обход SKIP_DIRS и exclude). */
export function listSourceFiles(root: string, options: GuardScanOptions = {}): string[] {
  const extensions = new Set((options.extensions ?? DEFAULT_GUARD_EXTENSIONS).map((ext) => ext.toLowerCase()));
  const exclude = (options.exclude ?? []).map(normalizeRel);
  const result: string[] = [];
  const stack = [path.resolve(root)];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue; // недоступный каталог — не вина сторожа
    }
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) stack.push(abs);
        continue;
      }
      if (!entry.isFile()) continue;
      const rel = normalizeRel(path.relative(root, abs));
      if (!extensions.has(path.extname(entry.name).toLowerCase())) continue;
      if (exclude.some((e) => rel === e || rel.startsWith(`${e}/`))) continue;
      result.push(abs);
    }
  }
  return result.sort();
}

/**
 * Вырезает комментарии, сохраняя переводы строк (номера строк не съезжают).
 * Строковые литералы не трогаются: `https://` внутри строки — не комментарий,
 * а SQL в строке остаётся виден правилу. Шаблонные литералы обрабатываются
 * как строки; `//` внутри `${}` комментарием не считается — в разбираемых
 * файлах такого нет.
 */
export function stripSourceComments(source: string): string {
  let out = '';
  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;
    const next = source[i + 1];
    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') {
        out += ' ';
        i += 1;
      }
      continue;
    }
    if (ch === '/' && next === '*') {
      out += '  ';
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        out += source[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      if (i < source.length) {
        out += '  ';
        i += 2;
      }
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      const quote = ch;
      out += ch;
      i += 1;
      while (i < source.length) {
        const c = source[i]!;
        out += c;
        i += 1;
        if (c === '\\') {
          if (i < source.length) {
            out += source[i];
            i += 1;
          }
          continue;
        }
        if (c === quote) break;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/** Прогоняет правила по дереву и собирает нарушения. */
export function collectViolations(
  root: string,
  rules: GuardRule[],
  options: GuardScanOptions = {},
): GuardViolation[] {
  const violations: GuardViolation[] = [];
  const seen = new Set<string>(); // дедупликация по (правило, файл, строка)
  const push = (v: GuardViolation) => {
    const key = `${v.rule}\0${v.file}\0${v.line}`;
    if (seen.has(key)) return;
    seen.add(key);
    violations.push(v);
  };
  for (const file of listSourceFiles(root, options)) {
    const rel = normalizeRel(path.relative(root, file));
    const content = fs.readFileSync(file, 'utf8');
    for (const rule of rules) {
      if (rule.include && !rule.include(rel)) continue;
      // Комментарии вырезаются только по запросу правила; `allow` всегда
      // получает сырой текст — контекстные исключения смотрят на пояснения.
      const scanned = rule.stripComments ? stripSourceComments(content) : content;
      if (rule.pattern) {
        // Без флагов g/y — test() по строке не запоминает позицию.
        const re = new RegExp(rule.pattern.source, rule.pattern.flags.replace(/[gy]/g, ''));
        const lines = scanned.split('\n');
        lines.forEach((line, i) => {
          if (!re.test(line)) return;
          if (rule.allow && rule.allow(rel, line, i + 1, content)) return;
          push({ rule: rule.name, file: rel, line: i + 1, text: line.trim() });
        });
      }
      if (rule.filePattern) {
        const re = new RegExp(rule.filePattern.source, `g${rule.filePattern.flags.replace(/[gy]/g, '')}`);
        for (const match of scanned.matchAll(re)) {
          const index = match.index ?? 0;
          const lineNo = scanned.slice(0, index).split('\n').length;
          const lineStart = scanned.lastIndexOf('\n', index) + 1;
          const lineEndRaw = scanned.indexOf('\n', index);
          const line = scanned.slice(lineStart, lineEndRaw === -1 ? scanned.length : lineEndRaw);
          if (rule.allow && rule.allow(rel, line, lineNo, content)) continue;
          push({ rule: rule.name, file: rel, line: lineNo, text: line.trim() });
        }
      }
    }
  }
  return violations;
}

/** Читаемое перечисление нарушений для сообщения об ошибке. */
export function formatViolations(violations: GuardViolation[]): string {
  return violations
    .map((v) => `  • ${v.file}:${v.line} [${v.rule}] — ${v.text}`)
    .join('\n');
}

/**
 * Сторож-утверждение: падает с читаемым сообщением, если в дереве есть
 * нарушения. Это единственная функция, которую использует guard-тест.
 */
export function assertGuardClean(root: string, rules: GuardRule[], options: GuardScanOptions = {}): void {
  const violations = collectViolations(root, rules, options);
  if (violations.length === 0) return;
  const rulesInfo = rules.map((r) => `  • ${r.name}: ${r.description}`).join('\n');
  throw new Error(
    `Сторож нашёл запрещённые конструкции (${violations.length}):\n` +
      `${formatViolations(violations)}\n\nПравила:\n${rulesInfo}`,
  );
}

/** Якорь самопроверки: имя `it` и хеш полного текста его вызова. */
export interface SelfSourceAnchor {
  name: string;
  hash: string;
}

let typescriptLoader: typeof import('typescript') | null = null;

function loadTypeScript(): typeof import('typescript') {
  if (!typescriptLoader) {
    const requireFromHere = createRequire(import.meta.url);
    typescriptLoader = requireFromHere('typescript') as typeof import('typescript');
  }
  return typescriptLoader;
}

/** Хеш полного текста `it(...)`: изменение любого ассерта меняет хеш. */
export function selfSourceAnchorHash(text: string): string {
  return createHash('sha256')
    .update(text.replace(/\r\n/g, '\n').trim(), 'utf8')
    .digest('hex')
    .slice(0, 16);
}

/**
 * Собирает все верхнеуровневые вызовы `it(...)` файла сторожа (в том числе
 * внутри `describe`): имя и хеш полного текста вызова. Вложенные `it` не
 * считаются.
 */
export function collectSelfSourceItAnchors(source: string): SelfSourceAnchor[] {
  const ts = loadTypeScript();
  const sf = ts.createSourceFile(
    'guard.test.ts',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const anchors: SelfSourceAnchor[] = [];
  const visit = (node: import('typescript').Node, insideIt: boolean): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'it') {
      if (!insideIt) {
        const nameArg = node.arguments[0];
        const name =
          nameArg && ts.isStringLiteralLike(nameArg) ? nameArg.text : nameArg ? nameArg.getText(sf) : '';
        anchors.push({ name, hash: selfSourceAnchorHash(node.getText(sf)) });
      }
      return;
    }
    ts.forEachChild(node, (child) => visit(child, insideIt));
  };
  visit(sf, false);
  return anchors;
}

/**
 * Двусторонняя сверка «файл ↔ линия якорей самопроверки»: снятый `it`,
 * изменённый хоть на символ текст (включая ассерты) и лишний `it` — красный.
 */
export function selfSourceAnchorsViolations(
  source: string,
  anchors: readonly SelfSourceAnchor[],
): string[] {
  if (anchors.length === 0) {
    return ['линия якорей самопроверки пуста — перечень it не сокращается до нуля'];
  }
  const actual = collectSelfSourceItAnchors(source);
  const violations: string[] = [];
  const seen = new Set<string>();
  for (const anchor of anchors) {
    if (seen.has(anchor.name)) {
      violations.push(`${anchor.name}: дубль строки в линии якорей самопроверки`);
      continue;
    }
    seen.add(anchor.name);
    const matches = actual.filter((item) => item.name === anchor.name);
    if (matches.length === 0) {
      violations.push(`${anchor.name}: it линии якорей самопроверки снят`);
    } else if (matches.length > 1) {
      violations.push(`${anchor.name}: дубль it в файле сторожа`);
    } else if (matches[0] && matches[0].hash !== anchor.hash) {
      violations.push(`${anchor.name}: текст it разошёлся с якорем самопроверки`);
    }
  }
  for (const item of actual) {
    if (!seen.has(item.name)) {
      violations.push(`${item.name}: it вне линии якорей самопроверки`);
    }
  }
  return violations;
}

// Маркеры якорного блока разведены конкатенацией: иначе `selfSourceSkeletonHash`
// и генератор находят их в этих литералах раньше собственного блока помощника.
const SKELETON_START = '/* self-source-anchors:' + 'start */';
const SKELETON_END = '/* self-source-anchors:' + 'end */';

/**
 * Скелет сторожа: весь файл вне блока якорей, с вырезанными комментариями и
 * телами `it(...)` (заменены на `IT`), со схлопнутыми пробелами. Изменение
 * любого помощника, фикстуры, пути, чтения источника или удаление `it` меняет
 * хеш; текст внутри `it` удержан отдельными якорями.
 */
export function selfSourceSkeletonHash(source: string): string {
  const ts = loadTypeScript();
  let body = source;
  const start = body.indexOf(SKELETON_START);
  const end = body.indexOf(SKELETON_END);
  if (start >= 0 && end > start) {
    body = body.slice(0, start) + '\n' + body.slice(end + SKELETON_END.length);
  }
  body = stripSourceComments(body.replace(/\r\n/g, '\n'));
  const sf = ts.createSourceFile('guard.test.ts', body, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const ranges: Array<[number, number]> = [];
  const visit = (node: import('typescript').Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'it'
    ) {
      ranges.push([node.getStart(sf), node.getEnd()]);
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  ranges.sort((a, b) => a[0] - b[0]);
  let out = '';
  let pos = 0;
  for (const [s, e] of ranges) {
    if (s < pos) continue;
    out += `${body.slice(pos, s)}/*IT*/`;
    pos = e;
  }
  out += body.slice(pos);
  const normalized = out.replace(/\s+/g, ' ').trim();
  return createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 16);
}

/** Сверка скелета сторожа с якорем; любое изменение вне `it` — красный. */
export function selfSourceSkeletonViolations(source: string, expectedHash: string): string[] {
  if (!expectedHash) {
    return ['якорь скелета сторожа пуст'];
  }
  const actual = selfSourceSkeletonHash(source);
  return actual === expectedHash
    ? []
    : [`скелет сторожа разошёлся с якорем: ожидалось ${expectedHash}, получено ${actual}`];
}

/** Входные данные проверки anchor-suite: текст и метаданные целевого файла. */
export interface SelfSourceAnchorSuiteTarget {
  /** Текст файла сторожа (или самого помощника). */
  source: string;
  /** Путь к прочитанному файлу — для сверки `basename` с `expectedFile`. */
  filePath: string;
  /** Реальный размер файла по `fs.statSync` — сверяется с длиной `source`. */
  fileSize: number;
  /** Ожидаемое имя файла сторожа. */
  expectedFile: string;
  /** Ожидаемый хеш скелета файла. */
  skeleton: string;
  /** Ожидаемая линия якорей самопроверки файла. */
  anchors: readonly SelfSourceAnchor[];
}

/**
 * Нарушения anchor-suite по тексту и метаданным файла: наличие блока якорей,
 * размер чтения против `fileSize`, имя файла против `expectedFile`, скелет
 * против `skeleton`, тексты `it` против линии `anchors`. Чистая функция:
 * `selfSourceAnchorSuite` применяет её к сторожу и к собственному блоку
 * помощника, фикстуры — в `guard-helpers.test.ts`.
 */
export function selfSourceAnchorSuiteViolations(target: SelfSourceAnchorSuiteTarget): string[] {
  const violations: string[] = [];
  if (!target.source.includes(SKELETON_START) || !target.source.includes(SKELETON_END)) {
    violations.push('нет блока якорей self-source-anchors');
  }
  if (target.fileSize !== Buffer.byteLength(target.source, 'utf8')) {
    violations.push('чтение сторожа не совпадает с реальным размером файла');
  }
  if (path.basename(target.filePath) !== target.expectedFile) {
    violations.push('SELF_FILE указывает не на сам файл сторожа');
  }
  violations.push(...selfSourceSkeletonViolations(target.source, target.skeleton));
  const emptyAnchorsAllowed =
    target.anchors.length === 0 && collectSelfSourceItAnchors(target.source).length === 0;
  if (!emptyAnchorsAllowed) {
    violations.push(...selfSourceAnchorsViolations(target.source, target.anchors));
  }
  return violations;
}

/**
 * Нарушения собственного якорного блока помощника (для `guard-helpers.test.ts`):
 * скелет и якоря `selfSourceAnchorSuite` в тексте `guard-helpers.ts` против
 * констант `SELF_SOURCE_SKELETON_HASH`/`SELF_SOURCE_ANCHORS` этого файла.
 * Файл читает тест — функция чиста по тексту.
 */
export function selfAnchorSuiteOwnViolations(
  helpersSource: string,
  helpersSize: number = Buffer.byteLength(helpersSource, 'utf8'),
): string[] {
  return selfSourceAnchorSuiteViolations({
    source: helpersSource,
    filePath: 'guard-helpers.ts',
    fileSize: helpersSize,
    expectedFile: 'guard-helpers.ts',
    skeleton: SELF_SOURCE_SKELETON_HASH,
    anchors: SELF_SOURCE_ANCHORS,
  });
}

/**
 * Общий механизм якорного блока `self-source-anchors` для всех сторожей:
 * регистрирует два взаимных якорных `it` («прямой» и «взаимный»). Вызывается
 * из файла сторожа сразу после блока объявлений:
 * `selfSourceAnchorSuite(import.meta.url, 'guard-foo.test.ts',
 * SELF_SOURCE_SKELETON_HASH, SELF_SOURCE_ANCHORS)`.
 * `expectedFile` — имя файла сторожа (identity: читается именно он); размер
 * чтения сверяется с `fs.statSync`; скелет и тексты `it` проверяются теми же
 * функциями и фикстурами, что в полном варианте блока. Каждый якорный `it`
 * проверяет и вызывающий сторож, и собственный якорный блок помощника
 * (`SELF_SOURCE_SKELETON_HASH`/`SELF_SOURCE_ANCHORS` в конце `guard-helpers.ts`),
 * поэтому якорные `it` взаимны: снятие или правка одного красит другой, а
 * собственный блок держит `guard-helpers.test.ts` обоих пакетов. Файл без
 * верхнеуровневых `it(...)` (например, только `test(...)`) имеет законно
 * пустую линию якорей — его тела `test(...)` держит скелет.
 */
export function selfSourceAnchorSuite(
  selfUrl: string,
  expectedFile: string,
  skeleton: string,
  anchors: readonly SelfSourceAnchor[],
): void {
  const selfFile = fileURLToPath(selfUrl);
  const helpersFile = fileURLToPath(import.meta.url);
  const readSelf = (): string => fs.readFileSync(selfFile, 'utf8');
  const readHelpers = (): string => fs.readFileSync(helpersFile, 'utf8');
  const checkTarget = (): void => {
    const source = readSelf();
    const found = selfSourceAnchorSuiteViolations({
      source,
      filePath: selfFile,
      fileSize: fs.statSync(selfFile).size,
      expectedFile,
      skeleton,
      anchors,
    });
    assert.deepEqual(found, [], found.join('\n'));
  };
  const checkHelpers = (): void => {
    const source = readHelpers();
    const found = selfSourceAnchorSuiteViolations({
      source,
      filePath: helpersFile,
      fileSize: fs.statSync(helpersFile).size,
      expectedFile: path.basename(helpersFile),
      skeleton: SELF_SOURCE_SKELETON_HASH,
      anchors: SELF_SOURCE_ANCHORS,
    });
    assert.deepEqual(found, [], found.join('\n'));
  };
  describe('якорь самопроверки: тексты it не сокращены', () => {
    it('якорь самопроверки: тексты it не сокращены (прямой)', () => {
      checkTarget();
      checkHelpers();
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
      const probe = 'it("x", () => { assert.ok(true); })';
      assert.equal(
        selfSourceAnchorsViolations(probe, [{ name: 'x', hash: selfSourceAnchorHash(probe) }])
          .length,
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
      checkTarget();
      checkHelpers();
    });
  });
}

/* self-source-anchors:start */
/**
 * Якорь самопроверки помощника: полный текст двух якорных `it` удержан
 * `SELF_SOURCE_ANCHORS`, остальной код помощника — хешем скелета
 * `SELF_SOURCE_SKELETON_HASH`; свежий собственный блок проверяет каждый
 * якорный `it` и `guard-helpers.test.ts` (пересчёт — `npm run guard:anchors --
 * <путь к guard-helpers.ts>`, свежесть — `selfAnchorSuiteOwnViolations`).
 */
const SELF_SOURCE_SKELETON_HASH = '69c5bdbd47fec950';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'якорь самопроверки: тексты it не сокращены (прямой)', hash: 'b4dd6976fb8d8142' },
  { name: 'якорь самопроверки: тексты it не сокращены (взаимный)', hash: 'db3b59b6602d5eb7' },
];
/* self-source-anchors:end */
