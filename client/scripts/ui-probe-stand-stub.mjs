/**
 * Стендовый стаб собранного main клиента для GUI-проверок (ошибка e0c0ef0c,
 * круг 2: блокер 1 — воспроизводимый штатный режим стенда).
 *
 * Нативные диалоги ОС, `shell.openExternal`/`openPath`, `safeStorage`,
 * локаль ОС и статус сокета сети в собранном клиенте не поддаются управлению
 * из сценария. Стенд (`ui-probe-stand.mjs`) при `stand.stubMain: true` или
 * `--stub-main` копирует `client/out` во ВРЕМЕННЫЙ каталог, применяет к копии
 * `out/main/index.js` правки этого модуля и запускает клиент из копии —
 * общий `client/out` не изменяется.
 *
 * Модуль намеренно не тянет Electron: только строковые замены и сборка
 * очередей ответов, поэтому проверяется юнит-тестами
 * (`tests/ui-probe-stand.test.ts`).
 */
import { cpSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** Маркеры блока стаба в собранном main (идемпотентность/откат). */
export const STUB_MARK = '/* __ETN_STAND_STUB_BEGIN__ */';
export const STUB_MARK_END = '/* __ETN_STAND_STUB_END__ */';

/**
 * Код стаба, вставляемый в начало собранного main (перед `ETNIMG_CONTENT_TYPES`).
 * Использует уже импортированный бандлом `fs` и `process.env`:
 *   ETN_DIALOG_LOG/ETN_DIALOG_RESULT/ETN_DIALOG_COUNTER — журнал и очередь
 *   нативных диалогов; ETN_SHELL_LOG/ETN_SHELL_RESULT/ETN_SHELL_COUNTER —
 *   журнал и очередь shell.openExternal/openPath; ETN_FAKE_SYSTEM_LANGS —
 *   локаль ОС через запятую; ETN_FAULT_SAFE_STORAGE=1 — недоступное
 *   безопасное хранилище; ETN_FAULT_CONNECTION_LOST=1 — статус сети
 *   `reconnecting` при живом пуле.
 */
export const STUB_SOURCE = `${STUB_MARK}
function __etnStubLog(fileEnv, obj) {
  const log = process.env[fileEnv];
  if (!log) return;
  try { fs.appendFileSync(log, JSON.stringify(obj) + "\\n"); } catch {}
}
function __etnStubNext(envName, counterEnvName) {
  const raw = process.env[envName];
  let parsed = null;
  if (raw) {
    try { parsed = JSON.parse(raw); } catch {}
  }
  if (Array.isArray(parsed)) {
    const counterFile = process.env[counterEnvName] || "";
    let idx = 0;
    if (counterFile) {
      try { idx = Number(fs.readFileSync(counterFile, "utf8")) || 0; } catch {}
      try { fs.writeFileSync(counterFile, String(idx + 1)); } catch {}
    }
    parsed = parsed[Math.min(idx, parsed.length - 1)] ?? null;
  }
  return parsed && typeof parsed === "object" ? parsed : {};
}
async function __etnStubDialog(kind, ...args) {
  const opts = args.length > 1 ? args[1] : args[0];
  __etnStubLog("ETN_DIALOG_LOG", { kind, title: opts?.title, filters: opts?.filters, properties: opts?.properties });
  let parsed = null;
  const raw = process.env["ETN_DIALOG_RESULT"];
  if (raw) {
    try { parsed = JSON.parse(raw); } catch {}
  }
  if (Array.isArray(parsed)) {
    const counterFile = process.env["ETN_DIALOG_COUNTER"] || "";
    let idx = 0;
    if (counterFile) {
      try { idx = Number(fs.readFileSync(counterFile, "utf8")) || 0; } catch {}
      try { fs.writeFileSync(counterFile, String(idx + 1)); } catch {}
    }
    parsed = parsed[Math.min(idx, parsed.length - 1)] ?? null;
  }
  if (parsed && typeof parsed === "object") {
    if (typeof parsed.findNewest === "string") {
      const found = [];
      const walk = (dir) => {
        let entries = [];
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const entry of entries) {
          const full = dir + "/" + entry.name;
          if (entry.isDirectory()) walk(full);
          else if (entry.isFile() && entry.name === parsed.name) {
            let mtime = 0;
            try { mtime = fs.statSync(full).mtimeMs; } catch {}
            found.push({ full, mtime });
          }
        }
      };
      walk(parsed.findNewest);
      found.sort((a, b) => b.mtime - a.mtime);
      if (found.length > 0) return { canceled: false, filePaths: [found[0].full.replaceAll("/", "\\\\")] };
      return kind === "showOpenDialog" ? { canceled: true, filePaths: [] } : { canceled: true };
    }
    return parsed;
  }
  return kind === "showOpenDialog" ? { canceled: true, filePaths: [] } : { canceled: true };
}
async function __etnStubOpenExternal(target) {
  const r = __etnStubNext("ETN_SHELL_RESULT", "ETN_SHELL_COUNTER");
  const fail = r.ok === false;
  __etnStubLog("ETN_SHELL_LOG", { kind: "openExternal", target, result: fail ? String(r.message || "stub failure") : "ok" });
  if (fail) throw new Error(String(r.message || "stub: openExternal failed"));
}
async function __etnStubOpenPath(target) {
  const r = __etnStubNext("ETN_SHELL_RESULT", "ETN_SHELL_COUNTER");
  const fail = r.ok === false;
  __etnStubLog("ETN_SHELL_LOG", { kind: "openPath", target, result: fail ? String(r.message || "stub failure") : "ok" });
  return fail ? String(r.message || "stub: openPath failed") : "";
}
function __etnStubSafeStorageAvailable() {
  if (process.env["ETN_FAULT_SAFE_STORAGE"] === "1") return false;
  return safeStorage.isEncryptionAvailable();
}
function __etnStubSystemLanguages(appRef) {
  const raw = process.env["ETN_FAKE_SYSTEM_LANGS"];
  if (typeof raw === "string" && raw !== "") return raw.split(",");
  return appRef.getPreferredSystemLanguages();
}
function __etnStubNetworkStatus(poolRef, networkId) {
  if (process.env["ETN_FAULT_CONNECTION_LOST"] === "1") return "reconnecting";
  return poolRef?.getStatus(networkId) ?? "idle";
}
${STUB_MARK_END}
`;

/**
 * Замены вызовов в собранном main: слева — фрагмент текущей сборки, справа —
 * вызов стаба (с теми же аргументами). Порядок важен только для отката.
 */
export const STUB_REPLACEMENTS = [
  ['dialog.showOpenDialog(', "__etnStubDialog('showOpenDialog', "],
  ['dialog.showSaveDialog(', "__etnStubDialog('showSaveDialog', "],
  ['shell2.openExternal(', '__etnStubOpenExternal('],
  ['shell.openExternal(', '__etnStubOpenExternal('],
  ['shell2.openPath(', '__etnStubOpenPath('],
  ['safeStorage.isEncryptionAvailable()', '__etnStubSafeStorageAvailable()'],
  ['app2.getPreferredSystemLanguages()', '__etnStubSystemLanguages(app2)'],
  [
    '(networkId) => pool?.getStatus(networkId) ?? "idle"',
    '(networkId) => __etnStubNetworkStatus(pool, networkId)',
  ],
];

/** Якорь вставки блока стаба в начало собранного main. */
const STUB_ANCHOR = 'const ETNIMG_CONTENT_TYPES = {';

/**
 * Переменные окружения, смысл которых задаёт ТОЛЬКО стаб main. Сценарий,
 * объявляющий их (или `dialogQueue`/`shellQueue`, или `{{dialogLog}}`…),
 * требует стаба; без него стенд обязан сказать об этом ошибкой, а не ждать
 * таймаута сценария.
 */
export const STUB_ONLY_ENV_VARS = [
  'ETN_DIALOG_RESULT',
  'ETN_DIALOG_LOG',
  'ETN_DIALOG_COUNTER',
  'ETN_SHELL_RESULT',
  'ETN_SHELL_LOG',
  'ETN_SHELL_COUNTER',
  'ETN_FAKE_SYSTEM_LANGS',
  'ETN_FAULT_SAFE_STORAGE',
  'ETN_FAULT_CONNECTION_LOST',
];

/** Ветки стаба, управляемые стендом (в `stand.clientEnv` их задавать нельзя). */
export const STUB_MANAGED_ENV_VARS = [
  'ETN_DIALOG_RESULT',
  'ETN_DIALOG_LOG',
  'ETN_DIALOG_COUNTER',
  'ETN_SHELL_RESULT',
  'ETN_SHELL_LOG',
  'ETN_SHELL_COUNTER',
];

/** Режимы генератора очередей диалогов (перенесено из .tmp/make-dialog-queue). */
export const DIALOG_QUEUE_MODES = ['import-errors', 'write-fail'];

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireString(value, where) {
  if (typeof value !== 'string' || value === '') {
    throw new Error(`${where}: ожидается непустая строка`);
  }
  return value;
}

/**
 * Применить стаб к тексту собранного main. Возвращает НОВУЮ строку; файл не
 * пишет (копию готовит {@link prepareStubApp}). Ошибка с понятным текстом,
 * если сборка изменилась и якоря/фрагменты не найдены.
 */
export function patchMainSource(text) {
  if (typeof text !== 'string') throw new Error('patchMainSource: ожидается строка собранного main');
  if (text.includes(STUB_MARK)) {
    throw new Error('patchMainSource: собранный main уже содержит стендовый стаб');
  }
  let out = text;
  for (const [from, to] of STUB_REPLACEMENTS) {
    if (!out.includes(from)) {
      throw new Error(
        `стендовый стаб main: не найден фрагмент «${from}» — сборка клиента изменилась, ` +
          'обновите client/scripts/ui-probe-stand-stub.mjs (npm -w @etn/client run build)',
      );
    }
    out = out.split(from).join(to);
  }
  if (!out.includes(STUB_ANCHOR)) {
    throw new Error(
      `стендовый стаб main: не найден якорь вставки «${STUB_ANCHOR}» — сборка клиента изменилась`,
    );
  }
  return out.replace(STUB_ANCHOR, `${STUB_SOURCE}${STUB_ANCHOR}`);
}

/**
 * Собрать очередь ответов стендового стаба диалогов (`ETN_DIALOG_RESULT`).
 * Принимает либо `{ mode: 'import-errors' | 'write-fail' }` (генератор
 * очередей стенда), либо готовый объект/массив ответов Electron-диалога.
 * Переменные `{{имя}}` в готовых ответах подставляет вызывающий стенд.
 *
 * @param {unknown} spec значение `stand.dialogQueue` (после подстановки vars)
 * @param {{ dataDir?: string, workDir?: string }} [ctx] каталоги стенда
 */
export function buildDialogQueue(spec, ctx = {}) {
  if (isPlainObject(spec) && Object.hasOwn(spec, 'mode')) {
    const keys = Object.keys(spec);
    if (keys.length !== 1) {
      throw new Error('dialogQueue: с «mode» допускается только поле mode');
    }
    const mode = requireString(spec.mode, 'dialogQueue.mode');
    if (mode === 'import-errors') {
      const dataDir = requireString(ctx.dataDir, 'dialogQueue(import-errors): dataDir стенда');
      const open = (name) => ({ canceled: false, filePaths: [path.join(dataDir, name)] });
      return [
        open('e0c0ef0c-missing.etnx'),
        open('e0c0ef0c-too-large.etnx'),
        open('e0c0ef0c-not-etnx.etnx'),
        open('e0c0ef0c-not-etnx.zip'),
        { canceled: true, filePaths: [] },
      ];
    }
    if (mode === 'write-fail') {
      const dataDir = requireString(ctx.dataDir, 'dialogQueue(write-fail): dataDir стенда');
      const noDir = path.join(path.dirname(dataDir), 'no-such-dir-e0c0');
      return [
        { canceled: false, filePath: path.join(noDir, 'e0c0-export.html') },
        { canceled: false, filePath: path.join(noDir, 'e0c0-export.pdf') },
        { canceled: false, filePath: path.join(noDir, 'e0c0-server.log') },
      ];
    }
    throw new Error(
      `dialogQueue: неизвестный режим «${mode}» (есть: ${DIALOG_QUEUE_MODES.join(', ')})`,
    );
  }
  if (Array.isArray(spec)) {
    if (spec.length === 0) throw new Error('dialogQueue: пустой массив очереди');
    for (const [index, item] of spec.entries()) {
      if (!isPlainObject(item)) throw new Error(`dialogQueue[${index}]: ожидается объект ответа`);
    }
    return spec;
  }
  if (isPlainObject(spec)) return spec;
  throw new Error('dialogQueue: ожидается { mode } или объект/массив ответов диалога');
}

/** Собрать очередь ответов стендового стаба shell (`ETN_SHELL_RESULT`). */
export function buildShellQueue(spec) {
  if (Array.isArray(spec)) {
    if (spec.length === 0) throw new Error('shellQueue: пустой массив очереди');
    for (const [index, item] of spec.entries()) {
      if (!isPlainObject(item)) throw new Error(`shellQueue[${index}]: ожидается объект ответа`);
    }
    return spec;
  }
  if (isPlainObject(spec)) return spec;
  throw new Error('shellQueue: ожидается объект или массив ответов shell');
}

/**
 * Подготовить временное приложение клиента со стабом:
 *   <appDir>/out/       — копия собранного клиента с пропатченным main;
 *   <appDir>/package.json — точка входа `out/main/index.js`, type module;
 *   <appDir>/migrations, <appDir>/resources — копии из client/;
 *   <appDir>/node_modules → junction на node_modules репозитория.
 * Исходный `outSourceDir` НЕ меняется: из него только читаем/копируем.
 */
export function prepareStubApp({ outSourceDir, appDir, clientDir, repoRoot }) {
  const sourceOut = requireString(outSourceDir, 'prepareStubApp.outSourceDir');
  const targetApp = requireString(appDir, 'prepareStubApp.appDir');
  const sourceMain = path.join(sourceOut, 'main', 'index.js');
  if (!existsSync(sourceMain)) {
    throw new Error(
      `нет собранного клиента: ${sourceMain} — выполните npm -w @etn/client run build`,
    );
  }
  mkdirSync(targetApp, { recursive: true });
  const outDest = path.join(targetApp, 'out');
  cpSync(sourceOut, outDest, { recursive: true });
  const mainDest = path.join(outDest, 'main', 'index.js');
  const patched = patchMainSource(readFileSync(mainDest, 'utf8'));
  writeFileSync(mainDest, patched, 'utf8');
  for (const dir of ['migrations', 'resources']) {
    const from = path.join(clientDir, dir);
    if (existsSync(from)) cpSync(from, path.join(targetApp, dir), { recursive: true });
  }
  // Версия обязана совпадать с версией клиента: по ней main проверяет
  // совместимость с сервером (version из package.json), а без неё Electron
  // подставляет свою версию (31.7.7) и подключение падает «versions are
  // incompatible».
  let version = '0.0.0';
  try {
    const clientPkg = JSON.parse(readFileSync(path.join(clientDir, 'package.json'), 'utf8'));
    if (typeof clientPkg?.version === 'string' && clientPkg.version !== '') version = clientPkg.version;
  } catch {
    // пакета нет/битый — остаётся нейтральная версия (стенд не про версию)
  }
  writeFileSync(
    path.join(targetApp, 'package.json'),
    `${JSON.stringify(
      {
        name: 'etn-stand-client',
        version,
        private: true,
        type: 'module',
        main: 'out/main/index.js',
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
  const repoModules = path.join(repoRoot, 'node_modules');
  const link = path.join(targetApp, 'node_modules');
  if (existsSync(repoModules) && !existsSync(link)) {
    symlinkSync(repoModules, link, 'junction');
  }
  return { mainFile: mainDest, outDir: outDest, appDir: targetApp };
}

/** Ключи `env` из {@link STUB_ONLY_ENV_VARS}, заданные непустым значением. */
export function stubEnvKeys(env) {
  const keys = [];
  if (env === null || typeof env !== 'object') return keys;
  for (const key of STUB_ONLY_ENV_VARS) {
    if (!Object.hasOwn(env, key)) continue;
    const value = env[key];
    if (typeof value === 'string' && value !== '') keys.push(key);
  }
  return keys;
}
