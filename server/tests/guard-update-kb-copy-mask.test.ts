/**
 * Сторож scripts/update-kb-copy.sh: маскирование секретов и description kb_copy.
 *
 * Задача 85cdad6e. Постоянная проверка того, что уже ломалось в разовых пробах
 * верификаторов (ошибки 4449da17, 6ae275e4, 606cad66, 5a526055):
 *
 *   * print_holders печатает каждый процесс одной строкой (без Format-List),
 *     не использует mktemp и пропускает вывод через mask_cmdline;
 *   * mask_cmdline маскирует секретные флаги, env-присваивания, Bearer и
 *     секретные заголовки в --header, не трогает безопасные аргументы,
 *     переживает отказ mktemp и node, сохраняет спецсимволы stdin;
 *   * get_description/set_description отказывают без строки description или
 *     блока kb_copy, синхронизируют оба TOML и сообщают точно;
 *   * cleanup восстанавливает пустой description по флагам чтения.
 *
 * Только синтетика во временных каталогах: реальные секреты, kb_copy и TOML
 * полигона не читаются и не меняются.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { selfSourceAnchorSuite } from './guard-helpers.js';

const SERVER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(SERVER_ROOT, '..');
const SCRIPT = path.join(REPO_ROOT, 'scripts', 'update-kb-copy.sh');

/** Текст скрипта; отсутствие файла — понятная ошибка сторожа. */
function readScript(): string {
  assert.ok(
    fs.existsSync(SCRIPT),
    'Нет scripts/update-kb-copy.sh — сторож маскирования и description не может проверить контракт.',
  );
  return fs.readFileSync(SCRIPT, 'utf8');
}

/**
 * Извлекает тело shell-функции верхнего уровня. Строки внутри heredoc
 * включаются в результат, но пропускаются при поиске закрывающей `}`:
 * в JS-коде есть скобки, не относящиеся к shell.
 */
function extractFunction(name: string): string {
  const lines = readScript().split('\n');
  const start = lines.findIndex((line) => line === `${name}() {`);
  assert.ok(start >= 0, `scripts/update-kb-copy.sh: нет функции ${name}()`);
  const body: string[] = [];
  let heredoc: string | null = null;
  for (let index = start; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    body.push(line);
    if (index === start) continue;
    if (heredoc !== null) {
      if (line === heredoc) heredoc = null;
      continue;
    }
    const opener = /<<'([A-Za-z_][A-Za-z0-9_]*)'/.exec(line);
    if (opener) {
      heredoc = opener[1] ?? null;
      continue;
    }
    if (line === '}') return body.join('\n');
  }
  assert.fail(`scripts/update-kb-copy.sh: не найдена закрывающая скобка функции ${name}()`);
}

/** Путь к bash для spawnSync: на Windows cygpath даёт путь, понятный CreateProcess. */
let cachedBash: string | null = null;
function resolveBash(): string {
  if (cachedBash !== null) return cachedBash;
  const probe = spawnSync(
    'bash',
    [
      '--noprofile',
      '--norc',
      '-c',
      'p=$(command -v bash); if command -v cygpath >/dev/null 2>&1; then cygpath -w "$p"; else printf "%s" "$p"; fi',
    ],
    { encoding: 'utf8' },
  );
  cachedBash = probe.status === 0 && probe.stdout.trim() !== '' ? probe.stdout.trim() : 'bash';
  return cachedBash;
}

/** Путь для bash (Git Bash понимает /c/...); на остальных платформах — как есть. */
function toBashPath(winPath: string): string {
  if (process.platform !== 'win32') return winPath;
  return winPath
    .replace(/\\/g, '/')
    .replace(/^([A-Za-z]):\//, (_match, drive: string) => `/${drive.toLowerCase()}/`);
}

interface BashResult {
  status: number;
  stdout: string;
  stderr: string;
}

function runBash(script: string, args: readonly string[], input?: string): BashResult {
  // Скрипт пишется во временный файл: argv Windows искажает кавычки и heredoc.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-guard-bash-'));
  try {
    const file = path.join(dir, 'harness.sh');
    fs.writeFileSync(file, script, 'utf8');
    const result = spawnSync(
      resolveBash(),
      ['--noprofile', '--norc', toBashPath(file), ...args],
      {
        encoding: 'utf8',
        input,
        env: process.env,
        timeout: 30000,
      },
    );
    if (result.error) throw result.error;
    return {
      status: result.status ?? -1,
      stdout: String(result.stdout ?? ''),
      stderr: String(result.stderr ?? ''),
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function withTempDir<T>(prefix: string, fn: (dir: string) => T): T {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Выполняет mask_cmdline из скрипта на stdin с возможной подменой PATH. */
function runMask(input: string, prependPath?: string, setup?: readonly string[]): BashResult {
  const lines = ['set -u', extractFunction('mask_cmdline')];
  if (setup) lines.push(...setup);
  if (prependPath) lines.push(`PATH="${prependPath}:$PATH"`);
  lines.push('mask_cmdline');
  return runBash(lines.join('\n'), [], input);
}

function tomlWithKbDescription(description: string | null): string {
  const kbLines = ['[[sources]]', 'id = "kb_copy"'];
  if (description !== null) kbLines.push(`description = ${JSON.stringify(description)}`);
  kbLines.push(
    'dsn = "sqlite:///C:/tmp/synthetic-kb-copy.db"',
    'lazy = true',
  );
  return [
    '[[sources]]\nid = "system"\ndescription = "System"\ndsn = "sqlite:///C:/tmp/_system.db"',
    kbLines.join('\n'),
    '[[tools]]\nname = "execute_sql"\nsource = "kb_copy"\nreadonly = true\nmax_rows = 100',
  ].join('\n\n') + '\n';
}

function tomlWithoutKbBlock(): string {
  return [
    '[[sources]]\nid = "system"\ndescription = "System"\ndsn = "sqlite:///C:/tmp/_system.db"',
    '[[tools]]\nname = "execute_sql"\nsource = "system"\nreadonly = true\nmax_rows = 100',
  ].join('\n\n') + '\n';
}

function readKbDescription(file: string): string | null {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  let index = 0;
  while (index < lines.length) {
    if (!/^\s*\[\[sources\]\]\s*$/.test(lines[index] ?? '')) {
      index += 1;
      continue;
    }
    let end = index + 1;
    while (end < lines.length && !/^\s*\[/.test(lines[end] ?? '')) end += 1;
    const block = lines.slice(index, end);
    if (block.some((line) => /^\s*id\s*=\s*"kb_copy"\s*$/.test(line))) {
      const descLine = block.find((line) => /^\s*description\s*=/.test(line));
      if (!descLine) return null;
      const q1 = descLine.indexOf('"');
      const q2 = descLine.lastIndexOf('"');
      return q1 >= 0 && q2 > q1 ? descLine.slice(q1 + 1, q2) : null;
    }
    index = end;
  }
  return null;
}

function runGetDescription(file: string): BashResult {
  const script = ['set -u', extractFunction('get_description'), 'get_description "$1"'].join('\n');
  return runBash(script, [toBashPath(file)]);
}

function runSetDescription(
  zcode: string,
  opencode: string,
  description: string,
  files: readonly string[] = [],
): BashResult {
  const script = [
    'set -u',
    extractFunction('set_description'),
    'TOML_ZCODE="$1"',
    'TOML_OPENCODE="$2"',
    'desc="$3"',
    'shift 3',
    'set_description "$desc" "$@"',
  ].join('\n');
  return runBash(script, [
    toBashPath(zcode),
    toBashPath(opencode),
    description,
    ...files.map(toBashPath),
  ]);
}

describe('guard: scripts/update-kb-copy.sh — маскирование секретов и description kb_copy', () => {
  it('статически: print_holders без Format-List и mktemp, заголовок о скрытых секретах', () => {
    const text = readScript();
    const printHolders = extractFunction('print_holders');
    const mask = extractFunction('mask_cmdline');

    assert.ok(
      printHolders.includes('секретные значения флагов скрыты'),
      'print_holders: нет заголовка «секретные значения флагов скрыты» — признака маскирования вывода.',
    );
    assert.doesNotMatch(
      printHolders,
      /Format-List/i,
      'print_holders: вернулся Format-List — PowerShell переносит длинную CommandLine, маскирование обрезается по строке.',
    );
    assert.match(
      printHolders,
      /\[Console\]::Out\.WriteLine/,
      'print_holders: вывод процесса должен идти одной строкой через [Console]::Out.WriteLine.',
    );
    assert.match(
      printHolders,
      /\|\s*mask_cmdline\b/,
      'print_holders: вывод PowerShell обязан проходить через mask_cmdline.',
    );
    assert.doesNotMatch(
      text,
      /\bmktemp\b/,
      'scripts/update-kb-copy.sh: вернулся mktemp — при его отказе пустой путь ведёт к node "" и утечке секрета.',
    );
    assert.match(mask, /node -e/, 'mask_cmdline: ожидается node -e без временного файла.');
    assert.match(mask, /cat <<'NODE'/, 'mask_cmdline: JS-код должен передаваться через heredoc в node -e.');
  });

  it('mask_cmdline маскирует флаги, env, Bearer, заголовки и не трогает безопасные аргументы', () => {
    const input = [
      '101 node.exe --auth-token SYNTH_FLAG_AUTH_TOKEN --api-key "SYNTH FLAG API KEY" --token=SYNTH_FLAG_TOKEN --secret "SYNTH SECRET SPACE" --password=\'SYNTH_PASSWORD\' --key SYNTH_KEY --authorization "SYNTH AUTHZ" --bearer \'SYNTH_BEARER_FLAG\'',
      '102 node.exe --header "X-Api-Key: SYNTH_HEADER_APIKEY" --header "X-Auth-Token: SYNTH_HEADER_AUTHTOKEN" --header "Authorization: Bearer SYNTH_HEADER_BEARER"',
      '103 node.exe API_TOKEN=SYNTH_ENV_TOKEN MY_PASSWORD="SYNTH ENV PASS SPACE" API_SECRET=\'SYNTH_ENV_SECRET\' api_key=\'SYNTH_ENV_KEY\' Bearer "SYNTH BEARER QUOTED" Authorization: Bearer SYNTH_BEARER_PLAIN',
      '104 node.exe --author "John Doe" --authors "Jane Roe" --oauth "keep" --port 8232 --name probe --host 127.0.0.1 NAME=keepme --monkey 5 --keyboard x --mykey 5 --authentication keep',
      '105 node.exe --header "Authorization: Basic SYNTH_BASIC_AUTHZ" --header "Proxy-Authorization: Basic SYNTH_PROXY_AUTHZ" --header \'Authorization: Bearer SYNTH_SINGLE_AUTHZ\'',
      '106 node.exe --header "X-Api-Key: SYNTH_SPACE_PART_1 SYNTH_SPACE_PART_2" --header "X-Auth-Token: SYNTH_TOKEN_PART_1 SYNTH_TOKEN_PART_2" --header "X-Api-Key-Suffix: SYNTH_SUFFIX" --header "X-Secret-Key: SYNTH_SECRET_KEY" --header "X-Authorization: SYNTH_X_AUTHORIZATION"',
      '107 node.exe --header "X-Api-Key: SYNTH_NESTED \'inner\' TAIL_1" --header "X-Api-Key: \\"SYNTH_QUOTED\\"" --header "X-Api-Key: SYNTH_TAB\tTAIL_2"',
      '108 node.exe --api-key "SYNTH \\"ESCAPED QUOTED\\" TAIL_3" --header "X-Custom: keep-header" --header "X-Request-Id: keep-req"',
      '109 node.exe MY_PASSWORD="SYNTH \\"ENV QUOTED\\" TAIL_4" Bearer "SYNTH \\"BEARER QUOTED\\" TAIL_5" Authorization: Basic SYNTH_BARE_BASIC X-Custom: keep-bare',
      '110 node.exe "--header=X-Api-Key: SYNTH_EQ_SPACE_1 SYNTH_EQ_SPACE_2" "--header=Authorization: Basic SYNTH_EQ_AUTHZ TAIL" "--header=X-Secret-Key: SYNTH_EQ_SECRET PART" --port 8232',
      '111 node.exe "--header=\\"X-Api-Key: SYNTH_ESC_QUOTE PART\\"" "--header=X-Auth-Token: SYNTH_EQ_TAB\tTAIL" --port 8232',
      '112 node.exe "--api-key=SYNTH_EQ_FLAG_1 PART" "--password=SYNTH_EQ_FLAG_2 PART" --port 8232',
      '113 node.exe "X-Api-Key: SYNTH_BARE_QUOTED PART12" "X-Api-Key: \\"SYNTH_BARE_ESC PART23\\"" "Authorization: Basic SYNTH_BARE_BASIC2" --port 8232',
      '114 node.exe X-Api-Key: \\"SYNTH_RAW_ESC_1\\" Authorization: Basic \\"SYNTH_RAW_ESC_2\\" Authorization: Bearer \\"SYNTH_RAW_ESC_3\\" --port 8232',
      '115 node.exe X-Api-Key: SYNTH_RAW_RUN_1 PART_1 Authorization: Custom SYNTH_RAW_RUN_2 --port 8232',
      '116 node.exe --header=\'X-Api-Key: SYNTH_EQ_SINGLE PART\' --header="X-Api-Key: SYNTH_EQ_DOUBLE PART" --port 8232',
      '117 node.exe --header "X_Api_Key: SYNTH_UNDERSCORE_APIKEY" --header "X_Passwd: SYNTH_UNDERSCORE_PASSWD" --header "X-Access-Token: SYNTH_HDR_ACCESS" --header "X-Refresh-Token: SYNTH_HDR_REFRESH" --port 8232',
      '118 node.exe --header "X-Secret-Sauce: SYNTH_HDR_SECRET" --header "Token: SYNTH_HDR_TOKEN" --header "Secret: SYNTH_HDR_SECRET2" --header "Password: SYNTH_HDR_PASSWORD" --header "Credential: SYNTH_HDR_CREDENTIAL" --port 8232',
      '119 node.exe --header "Authentication: SYNTH_HDR_AUTHENTICATION" --header "X-Auth-Foo: SYNTH_HDR_AUTH" --header "X-Bearer: SYNTH_HDR_BEARER" --header "apikey: SYNTH_HDR_APIKEY" --port 8232',
    ].join('\n') + '\n';

    const result = runMask(input);
    assert.equal(result.status, 0, `mask_cmdline завершился с ошибкой: ${result.stderr}`);
    assert.equal(result.stderr, '', 'mask_cmdline не должен печатать в stderr на штатном вводе.');
    assert.ok(!result.stdout.includes('SYNTH'), `секреты остались в выводе:\n${result.stdout}`);
    assert.match(result.stdout, /--header "X-Api-Key: \*\*\*"/);
    assert.match(result.stdout, /--header "X-Auth-Token: \*\*\*"/);
    assert.match(result.stdout, /--auth-token \*\*\*/);
    assert.match(result.stdout, /--api-key "\*\*\*"/);
    assert.match(result.stdout, /Bearer "\*\*\*"/);
    assert.match(result.stdout, /Authorization: \*\*\*/);
    assert.match(result.stdout, /^105 .*--header "Authorization: \*\*\*" --header "Proxy-Authorization: \*\*\*" --header 'Authorization: \*\*\*'$/m);
    assert.match(result.stdout, /^106 .*--header "X-Api-Key: \*\*\*" --header "X-Auth-Token: \*\*\*" --header "X-Api-Key-Suffix: \*\*\*" --header "X-Secret-Key: \*\*\*" --header "X-Authorization: \*\*\*"$/m);
    assert.match(result.stdout, /^107 .*--header "X-Api-Key: \*\*\*" --header "X-Api-Key: \*\*\*" --header "X-Api-Key: \*\*\*"$/m);
    assert.match(result.stdout, /^108 node\.exe --api-key "\*\*\*" --header "X-Custom: keep-header" --header "X-Request-Id: keep-req"$/m);
    assert.match(result.stdout, /^109 node\.exe MY_PASSWORD="\*\*\*" Bearer "\*\*\*" Authorization: \*\*\* X-Custom: keep-bare$/m);
    assert.match(result.stdout, /^110 node\.exe "--header=X-Api-Key: \*\*\*" "--header=Authorization: \*\*\*" "--header=X-Secret-Key: \*\*\*" --port 8232$/m);
    assert.match(result.stdout, /^111 node\.exe "--header=\\"X-Api-Key: \*\*\*\\"" "--header=X-Auth-Token: \*\*\*" --port 8232$/m);
    assert.match(result.stdout, /^112 node\.exe "--api-key=\*\*\*" "--password=\*\*\*" --port 8232$/m);
    assert.match(result.stdout, /^113 node\.exe "X-Api-Key: \*\*\*" "X-Api-Key: \*\*\*" "Authorization: \*\*\*" --port 8232$/m);
    assert.match(result.stdout, /^114 node\.exe X-Api-Key: \*\*\* Authorization: \*\*\* Authorization: \*\*\* --port 8232$/m);
    assert.match(result.stdout, /^115 node\.exe X-Api-Key: \*\*\* Authorization: \*\*\* --port 8232$/m);
    assert.match(result.stdout, /^116 node\.exe --header='X-Api-Key: \*\*\*' --header="X-Api-Key: \*\*\*" --port 8232$/m);
    for (const safe of [
      '--author "John Doe"',
      '--authors "Jane Roe"',
      '--oauth "keep"',
      '--port 8232',
      '--name probe',
      '--host 127.0.0.1',
      'NAME=keepme',
      '--monkey 5',
      '--keyboard x',
      '--mykey 5',
      '--authentication keep',
      '--header "X-Custom: keep-header"',
      '--header "X-Request-Id: keep-req"',
      'X-Custom: keep-bare',
    ]) {
      assert.ok(result.stdout.includes(safe), `безопасный аргумент потерян: ${safe}`);
    }
  });

  it('mask_cmdline переживает отказ mktemp, отказ node и отсутствие node в PATH', () => {
    withTempDir('etn-guard-mask-fail-', (dir) => {
      const fakeBin = path.join(dir, 'fake-bin');
      fs.mkdirSync(fakeBin, { recursive: true });
      const fakeBinPosix = toBashPath(fakeBin);

      const mktempMarker = path.join(dir, 'mktemp-called');
      const mktemp = path.join(fakeBin, 'mktemp');
      fs.writeFileSync(
        mktemp,
        `#!/bin/sh\nprintf called > '${toBashPath(mktempMarker)}'\nexit 1\n`,
        { mode: 0o755 },
      );
      const mktempInput = '201 node.exe --api-key SYNTH_MKTEMP_SECRET --port 8232\n';
      const mktempResult = runMask(
        mktempInput,
        fakeBinPosix,
        [`chmod +x '${fakeBinPosix}/mktemp'`],
      );
      assert.equal(mktempResult.status, 0, `отказ mktemp сломал маскирование: ${mktempResult.stderr}`);
      assert.ok(
        !fs.existsSync(mktempMarker),
        'mask_cmdline вызвала mktemp — временный файл вернулся, риск node "" при отказе.',
      );
      assert.ok(!mktempResult.stdout.includes('SYNTH_MKTEMP_SECRET'));
      assert.ok(!mktempResult.stderr.includes('SYNTH_MKTEMP_SECRET'));
      assert.ok(mktempResult.stdout.includes('--api-key ***'));

      const nodeDir = path.join(dir, 'fail-node-bin');
      fs.mkdirSync(nodeDir, { recursive: true });
      const nodeDirPosix = toBashPath(nodeDir);
      const fakeNode = path.join(nodeDir, 'node');
      fs.writeFileSync(
        fakeNode,
        [
          '#!/bin/sh',
          'if [ -z "$1" ]; then',
          '  IFS= read -r line || true',
          '  echo "[stdin]:1 $line" >&2',
          '  exit 1',
          'fi',
          'echo fake-node-exit-7 >&2',
          'exit 7',
          '',
        ].join('\n'),
        { mode: 0o755 },
      );
      const nodeInput = '202 node.exe --api-key SYNTH_NODE_SECRET --port 8232\n';
      const nodeResult = runMask(
        nodeInput,
        nodeDirPosix,
        [`chmod +x '${nodeDirPosix}/node'`],
      );
      assert.equal(nodeResult.status, 7, 'при отказе node должен вернуться его код выхода.');
      assert.ok(!nodeResult.stdout.includes('SYNTH_NODE_SECRET'));
      assert.ok(!nodeResult.stderr.includes('SYNTH_NODE_SECRET'));
      assert.ok(!nodeResult.stderr.includes('SyntaxError'), 'node не должен читать stdin как JS.');

      const noNodeInput = '203 node.exe --api-key SYNTH_NO_NODE_SECRET --port 8232\n';
      const noNodeScript = [
        'set -u',
        extractFunction('mask_cmdline'),
        'REAL_CAT="$(command -v cat)"',
        'cat() { command "$REAL_CAT" "$@"; }',
        `PATH="${fakeBinPosix}"`,
        'command -v node >/dev/null 2>&1 && { echo SETUP_NODE_FOUND >&2; exit 99; }',
        'mask_cmdline',
      ].join('\n');
      const noNodeResult = runBash(noNodeScript, [], noNodeInput);
      assert.notEqual(noNodeResult.status, 99, 'сторож не смог убрать node из PATH.');
      assert.ok(!noNodeResult.stdout.includes('SYNTH_NO_NODE_SECRET'));
      assert.ok(!noNodeResult.stderr.includes('SYNTH_NO_NODE_SECRET'));
      assert.ok(!noNodeResult.stderr.includes('SyntaxError'));
    });
  });

  it('mask_cmdline сохраняет спецсимволы stdin без искажения', () => {
    const input =
      '301 node.exe --name "a\'b$c\\\\d$(keep)" --api-key \'SYNTH "quoted" $HOME \\\\ tail\' --note `echo keep`\n';
    const result = runMask(input);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(!result.stdout.includes('SYNTH'));
    assert.ok(
      result.stdout.includes('--name "a\'b$c\\\\d$(keep)"'),
      `безопасное значение со спецсимволами искажено: ${result.stdout}`,
    );
    assert.ok(result.stdout.includes('--note `echo keep`'));
    assert.ok(result.stdout.includes("--api-key '***'"));
  });

  it('get_description: пустой description, отсутствие строки и блока kb_copy', () => {
    withTempDir('etn-guard-desc-get-', (dir) => {
      const normal = path.join(dir, 'normal.toml');
      fs.writeFileSync(normal, tomlWithKbDescription('SYNTH-DESC-NORMAL'));
      const normalResult = runGetDescription(normal);
      assert.equal(normalResult.status, 0, normalResult.stderr);
      assert.equal(normalResult.stdout, 'SYNTH-DESC-NORMAL');

      const empty = path.join(dir, 'empty.toml');
      fs.writeFileSync(empty, tomlWithKbDescription(''));
      const emptyResult = runGetDescription(empty);
      assert.equal(emptyResult.status, 0, emptyResult.stderr);
      assert.equal(emptyResult.stdout, '');

      const noDesc = path.join(dir, 'no-desc.toml');
      fs.writeFileSync(noDesc, tomlWithKbDescription(null));
      const noDescResult = runGetDescription(noDesc);
      assert.equal(noDescResult.status, 1, 'без строки description get_description обязан падать.');
      assert.equal(noDescResult.stdout, '');
      assert.match(noDescResult.stderr, /у источника kb_copy нет строки description/);

      const noBlock = path.join(dir, 'no-block.toml');
      fs.writeFileSync(noBlock, tomlWithoutKbBlock());
      const noBlockResult = runGetDescription(noBlock);
      assert.equal(noBlockResult.status, 1, 'без блока kb_copy get_description обязан падать.');
      assert.equal(noBlockResult.stdout, '');
      assert.match(noBlockResult.stderr, /источник kb_copy не найден/);

      const second = path.join(dir, 'second-kb.toml');
      fs.writeFileSync(
        second,
        [
          '[[sources]]\nid = "first"\ndescription = "FIRST"\ndsn = "sqlite:///C:/tmp/first.db"',
          '[[sources]]\nid = "kb_copy"\ndescription = "SYNTH-SECOND-KB"\ndsn = "sqlite:///C:/tmp/synthetic-kb-copy.db"',
        ].join('\n\n') + '\n',
      );
      const secondResult = runGetDescription(second);
      assert.equal(secondResult.status, 0, secondResult.stderr);
      assert.equal(secondResult.stdout, 'SYNTH-SECOND-KB');
    });
  });

  it('set_description: синхронизирует оба TOML, один файл и точное сообщение', () => {
    withTempDir('etn-guard-desc-set-', (dir) => {
      const zcode = path.join(dir, 'z.toml');
      const opencode = path.join(dir, 'o.toml');

      fs.writeFileSync(zcode, tomlWithKbDescription('OLD-Z'));
      fs.writeFileSync(opencode, tomlWithKbDescription('OLD-O'));
      const both = runSetDescription(zcode, opencode, 'NEW-BOTH');
      assert.equal(both.status, 0, both.stderr);
      assert.equal(readKbDescription(zcode), 'NEW-BOTH');
      assert.equal(readKbDescription(opencode), 'NEW-BOTH');
      assert.match(both.stdout, /Описание kb_copy обновлено в обоих TOML/);

      fs.writeFileSync(zcode, tomlWithKbDescription('OLD-Z'));
      fs.writeFileSync(opencode, tomlWithKbDescription('OLD-O'));
      const single = runSetDescription(zcode, opencode, 'NEW-ONE', [zcode]);
      assert.equal(single.status, 0, single.stderr);
      assert.equal(readKbDescription(zcode), 'NEW-ONE');
      assert.equal(readKbDescription(opencode), 'OLD-O');
      assert.ok(
        !single.stdout.includes('в обоих TOML'),
        'один файл не должен печатать «в обоих TOML».',
      );
      assert.match(single.stdout, /Описание kb_copy обновлено в TOML:/);

      fs.writeFileSync(zcode, tomlWithKbDescription('FINAL'));
      fs.writeFileSync(opencode, tomlWithKbDescription('OLD-O'));
      const oneChanged = runSetDescription(zcode, opencode, 'FINAL');
      assert.equal(oneChanged.status, 0, oneChanged.stderr);
      assert.equal(readKbDescription(zcode), 'FINAL');
      assert.equal(readKbDescription(opencode), 'FINAL');
      assert.ok(
        !oneChanged.stdout.includes('в обоих TOML'),
        'если обновлён один из двух файлов, сообщение обязано перечислять фактически обновлённый.',
      );
      assert.match(oneChanged.stdout, /Описание kb_copy обновлено в TOML:/);

      const zBefore = fs.readFileSync(zcode);
      const oBefore = fs.readFileSync(opencode);
      const same = runSetDescription(zcode, opencode, 'FINAL');
      assert.equal(same.status, 0, same.stderr);
      assert.equal(same.stdout, '', 'без изменений сообщение печатать не нужно.');
      assert.deepEqual(fs.readFileSync(zcode), zBefore);
      assert.deepEqual(fs.readFileSync(opencode), oBefore);

      fs.writeFileSync(zcode, tomlWithKbDescription('KEEP-Z'));
      fs.writeFileSync(opencode, tomlWithKbDescription(null));
      const missingDesc = runSetDescription(zcode, opencode, 'NEW');
      assert.equal(missingDesc.status, 1, 'отсутствие description в одном TOML — отказ.');
      assert.match(missingDesc.stderr, /добавьте её вручную/);
      assert.equal(
        readKbDescription(zcode),
        'KEEP-Z',
        'при отказе first-файл не должен меняться (двухпроходная проверка).',
      );

      fs.writeFileSync(zcode, tomlWithKbDescription('KEEP-Z'));
      fs.writeFileSync(opencode, tomlWithoutKbBlock());
      const missingBlock = runSetDescription(zcode, opencode, 'NEW');
      assert.equal(missingBlock.status, 1, 'отсутствие блока kb_copy в одном TOML — отказ.');
      assert.match(missingBlock.stderr, /источник kb_copy не найден/);
      assert.equal(readKbDescription(zcode), 'KEEP-Z');
    });
  });

  it('cleanup восстанавливает пустой description по флагам ORIG_DESC_SET и ORIG_DESC_OPENCODE_SET', () => {
    withTempDir('etn-guard-cleanup-', (dir) => {
      const scriptFn = [
        extractFunction('get_description'),
        extractFunction('set_description'),
        extractFunction('cleanup'),
      ].join('\n');
      const runCleanup = (
        zcode: string,
        opencode: string,
        origZ: string,
        origO: string,
      ): BashResult => {
        const script = [
          'set -u',
          'TOML_ZCODE="$1"',
          'TOML_OPENCODE="$2"',
          'ORIG_DESC="$3"',
          'ORIG_DESC_OPENCODE="$4"',
          'ORIG_DESC_SET=1',
          'ORIG_DESC_OPENCODE_SET=1',
          'NEW_IN_PLACE=0',
          'DESC_TOUCHED=1',
          'BACKUP_DONE=0',
          'BACKUP=""',
          'TARGET_DB=""',
          'TMP_DIR=""',
          scriptFn,
          '( exit 1 )',
          'cleanup',
        ].join('\n');
        return runBash(script, [toBashPath(zcode), toBashPath(opencode), origZ, origO]);
      };

      const z1 = path.join(dir, 'z1.toml');
      const o1 = path.join(dir, 'o1.toml');
      fs.writeFileSync(z1, tomlWithKbDescription('FINAL '));
      fs.writeFileSync(o1, tomlWithKbDescription('FINAL '));
      const emptyZ = runCleanup(z1, o1, '', 'FINAL');
      assert.equal(emptyZ.status, 1, 'cleanup должен сохранить код ошибки.');
      assert.equal(readKbDescription(z1), '', 'пустой description в .zcode обязан восстановиться.');
      assert.equal(readKbDescription(o1), 'FINAL');

      const z2 = path.join(dir, 'z2.toml');
      const o2 = path.join(dir, 'o2.toml');
      fs.writeFileSync(z2, tomlWithKbDescription('FINAL '));
      fs.writeFileSync(o2, tomlWithKbDescription('FINAL '));
      const emptyO = runCleanup(z2, o2, 'OLD-Z', '');
      assert.equal(emptyO.status, 1);
      assert.equal(readKbDescription(z2), 'OLD-Z');
      assert.equal(readKbDescription(o2), '', 'пустой description в .opencode обязан восстановиться.');
    });
  });
});

/* self-source-anchors:start */
const SELF_SOURCE_SKELETON_HASH = 'd625b7eaf67ac9c5';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'статически: print_holders без Format-List и mktemp, заголовок о скрытых секретах', hash: '7749ab77fb79ae98' },
  { name: 'mask_cmdline маскирует флаги, env, Bearer, заголовки и не трогает безопасные аргументы', hash: 'bc446e60050770f2' },
  { name: 'mask_cmdline переживает отказ mktemp, отказ node и отсутствие node в PATH', hash: '4902c51030df3b59' },
  { name: 'mask_cmdline сохраняет спецсимволы stdin без искажения', hash: 'b4bc2396e9a58bbc' },
  { name: 'get_description: пустой description, отсутствие строки и блока kb_copy', hash: '3f68386094d0f649' },
  { name: 'set_description: синхронизирует оба TOML, один файл и точное сообщение', hash: '13f37f57b3432ea2' },
  { name: 'cleanup восстанавливает пустой description по флагам ORIG_DESC_SET и ORIG_DESC_OPENCODE_SET', hash: '7eda4976b0ec681b' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(
  import.meta.url,
  'guard-update-kb-copy-mask.test.ts',
  SELF_SOURCE_SKELETON_HASH,
  SELF_SOURCE_ANCHORS,
);
