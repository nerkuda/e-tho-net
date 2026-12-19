/**
 * Сторож живых маршрутов клиентского IPC (ошибка 98f4a38b, версия 0.17.3).
 *
 * Мёртвый клиентский API `types.createLinkType` был протянут через все слои
 * (контракт `EtnApi` → `handlers.set` → `RestClient.createLinkType` → preload
 * `invoke`), а серверный маршрут `POST /link-types` — заглушка, всегда
 * отвечающая 422 (создание типа связи идёт через `POST /properties`). Тот же
 * класс: `types.removeLinkType` (`DELETE /link-types/{id}` → 422) и
 * `attachments.remove` (`DELETE /attachments/{id}` — маршрута нет вовсе).
 *
 * Правила:
 * 1. Паритет слоёв IPC: методы `EtnApi` (`client/src/main/ipc/contract.ts`)
 *    совпадают с методами `buildApi` (`client/src/preload/index.ts`); ключи
 *    `handlers.set` (`client/src/main/ipc/handlers.ts`) — методы контракта без
 *    preload-локальных (`LOCAL_CONTRACT_METHODS`) с псевдонимом
 *    `CONTRACT_HANDLER_ALIASES`; ключи `invoke`/`invokeCancellable` preload
 *    совпадают с ключами обработчиков. Метод, удалённый из одного слоя и
 *    забытый в другом, красит тест.
 * 2. Маршрут каждого прямого REST-вызова `RestClient`
 *    (`client/src/main/net/rest-client.ts`) существует среди серверных
 *    маршрутов (`server/src/routes/*.ts`, `server/src/http/server.ts`;
 *    шаблоны `${pathBase}` раскрываются).
 * 3. Клиент не вызывает мёртвый серверный маршрут-заглушку: блок маршрута
 *    только бросает `EtnError` и не содержит успешного ответа.
 *
 * Самопроверка. Логика сторожа — извлечённые чистые функции; фикстурные
 * таблицы держат «должно краснить» и «должно быть чисто» для извлечения,
 * сопоставления маршрутов и паритета слоёв. Линии включения по данным
 * (`LOCAL_CONTRACT_METHODS`, `CONTRACT_HANDLER_ALIASES`, таблицы самопроверки)
 * проверяются на непустоту отдельно: пустая линия — красный.
 *
 * Граница. Сторож статический, компилятор типов он не заменяет: формы
 * параметров и ответов держат `guard-rest-response-contracts.test.ts` и
 * `typecheck`. Наличие у метода рендерер-потребителя не проверяется: часть
 * методов контракта используется тестами и служебными путями; условие «нет
 * вызова из рендерера или вызов доходит до живого маршрута» выполнено, раз
 * любой вызов идёт на живой маршрут. Одновременное удаление метода из всех
 * слоёв и серверного маршрута неотличимо от «так и было» — это не дефект.
 * Динамические сегменты клиентского пути (`${ownerType}`, `${action}`)
 * сопоставляются с любым сегментом серверного маршрута.
 *
 * Сторож входит в обычный прогон `npm -w @etn/client test`.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const CONTRACT_TS = path.join(REPO_ROOT, 'client', 'src', 'main', 'ipc', 'contract.ts');
const HANDLERS_TS = path.join(REPO_ROOT, 'client', 'src', 'main', 'ipc', 'handlers.ts');
const REST_CLIENT_TS = path.join(REPO_ROOT, 'client', 'src', 'main', 'net', 'rest-client.ts');
const PRELOAD_TS = path.join(REPO_ROOT, 'client', 'src', 'preload', 'index.ts');
const SERVER_HTTP_TS = path.join(REPO_ROOT, 'server', 'src', 'http', 'server.ts');
const SERVER_ROUTES_DIR = path.join(REPO_ROOT, 'server', 'src', 'routes');

/**
 * Методы `EtnApi`, реализованные в самом preload (события, подписки,
 * one-way отправки) — обработчиков `handlers.set` и REST-маршрута у них нет.
 * Линия включения по данным: пустой список красит отдельный тест.
 */
const LOCAL_CONTRACT_METHODS: readonly string[] = [
  'server.onCompatibilityChange',
  'realtime.onEvent',
  'realtime.onStatusChange',
  'realtime.onMaintenance',
  'realtime.onStale',
  'realtime.onNetworkLost',
  'realtime.onLayerControl',
  'realtime.onLanguage',
  'realtime.onSelfMutated',
  'realtime.notifyOnline',
  'deepLink.onDeepLink',
  'deepLink.signalReady',
];

/**
 * Имя метода контракта, отличное от ключа обработчика IPC (историческое имя
 * вызова `system.openAttachment`). Линия включения по данным: пустая карта
 * красит отдельный тест.
 */
const CONTRACT_HANDLER_ALIASES: Readonly<Record<string, string>> = {
  'system.openAttachmentFile': 'system.openAttachment',
};

/* ------------------------------------------------------------------ *
 * Общие чистые функции разбора исходников.
 * ------------------------------------------------------------------ */

/** Удалить комментарии, сохранив номера строк (строки/шаблоны не трогаем). */
function stripComments(source: string): string {
  let out = '';
  let i = 0;
  let state: 'code' | 'line' | 'block' | 'sq' | 'dq' | 'tpl' = 'code';
  while (i < source.length) {
    const c = source[i]!;
    const n = source[i + 1];
    if (state === 'code') {
      if (c === '/' && n === '/') {
        state = 'line';
        i += 2;
        continue;
      }
      if (c === '/' && n === '*') {
        state = 'block';
        i += 2;
        continue;
      }
      if (c === "'") state = 'sq';
      else if (c === '"') state = 'dq';
      else if (c === '`') state = 'tpl';
      out += c;
      i++;
      continue;
    }
    if (state === 'line') {
      if (c === '\n') {
        state = 'code';
        out += c;
      }
      i++;
      continue;
    }
    if (state === 'block') {
      if (c === '*' && n === '/') {
        state = 'code';
        i += 2;
        continue;
      }
      if (c === '\n') out += '\n';
      i++;
      continue;
    }
    // В строке/шаблоне: выводим символы как есть, закрывающая кавычка — конец.
    out += c;
    if (c === '\\') {
      if (i + 1 < source.length) out += source[i + 1];
      i += 2;
      continue;
    }
    if ((state === 'sq' && c === "'") || (state === 'dq' && c === '"') || (state === 'tpl' && c === '`')) {
      state = 'code';
    }
    i++;
  }
  return out;
}

/** Пропустить строковый/шаблонный литерал, начиная с открывающей кавычки. */
function skipStringLiteral(source: string, start: number): number {
  const quote = source[start];
  let i = start + 1;
  while (i < source.length) {
    const c = source[i]!;
    if (c === '\\') {
      i += 2;
      continue;
    }
    if (c === quote) return i + 1;
    i++;
  }
  return source.length;
}

/** Позиция закрывающей скобки для открывающей `openIdx` (строки пропускаются). */
function matchingParen(source: string, openIdx: number): number {
  let depth = 0;
  let i = openIdx;
  while (i < source.length) {
    const c = source[i]!;
    if (c === "'" || c === '"' || c === '`') {
      i = skipStringLiteral(source, i);
      continue;
    }
    if (c === '(') depth++;
    else if (c === ')') {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  return -1;
}

/** Позиция закрывающей `}` для открывающей `openIdx` (строки пропускаются). */
function matchingBrace(source: string, openIdx: number): number {
  let depth = 0;
  let i = openIdx;
  while (i < source.length) {
    const c = source[i]!;
    if (c === "'" || c === '"' || c === '`') {
      i = skipStringLiteral(source, i);
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  return -1;
}

/* ------------------------------------------------------------------ *
 * IPC-слои: контракт, preload, обработчики.
 * ------------------------------------------------------------------ */

/** Тело `export interface EtnApi { ... }` (без внешних скобок). */
function extractEtnApiBody(source: string): string {
  const s = stripComments(source);
  const start = s.indexOf('export interface EtnApi');
  if (start < 0) return '';
  const open = s.indexOf('{', start);
  if (open < 0) return '';
  const end = matchingBrace(s, open);
  if (end < 0) return '';
  return s.slice(open + 1, end);
}

/** Методы `EtnApi` в виде `группа.метод`. */
function extractContractMethods(source: string): string[] {
  const body = extractEtnApiBody(source);
  const keys: string[] = [];
  let group: string | null = null;
  for (const line of body.split(/\r?\n/)) {
    const g = line.match(/^ {2}(\w+): \{/);
    if (g !== null) {
      group = g[1]!;
      continue;
    }
    if (/^ {2}\};?$/.test(line)) {
      group = null;
      continue;
    }
    const m = line.match(/^ {4}(\w+)\s*\(/);
    if (group !== null && m !== null) keys.push(`${group}.${m[1]!}`);
  }
  return keys;
}

/** Объектный литерал, возвращаемый `buildApi()` в preload. */
function extractBuildApiObject(source: string): string {
  const s = stripComments(source);
  const fnStart = s.indexOf('function buildApi');
  if (fnStart < 0) return '';
  const retStart = s.indexOf('return {', fnStart);
  if (retStart < 0) return '';
  const open = s.indexOf('{', retStart);
  if (open < 0) return '';
  const end = matchingBrace(s, open);
  if (end < 0) return '';
  return s.slice(open, end + 1);
}

/** Методы `EtnApi`, объявленные в `buildApi()` preload (`группа.метод`). */
function extractPreloadMethods(source: string): string[] {
  const obj = extractBuildApiObject(source);
  const keys: string[] = [];
  let group: string | null = null;
  let depth = 0;
  for (const line of obj.split(/\r?\n/)) {
    if (group === null) {
      const g = line.match(/^ {4}(\w+): \{/);
      if (g !== null) {
        group = g[1]!;
        depth = 1;
      }
      continue;
    }
    // Объявление метода группы — строка на глубине 1 (до учёта её собственных скобок).
    if (depth === 1) {
      const m = line.match(/^ {6}(?:async )?(\w+)(?::|\()/);
      if (m !== null) keys.push(`${group}.${m[1]!}`);
    }
    depth += braceDelta(line);
    if (depth <= 0) group = null;
  }
  return keys;
}

/** Изменение глубины скобок в строке (без учёта строковых литералов). */
function braceDelta(line: string): number {
  let delta = 0;
  let i = 0;
  while (i < line.length) {
    const c = line[i]!;
    if (c === "'" || c === '"' || c === '`') {
      i = skipStringLiteral(line, i);
      continue;
    }
    if (c === '{') delta++;
    else if (c === '}') delta--;
    i++;
  }
  return delta;
}

/** Ключи `handlers.set('...', ...)` из handlers.ts. */
function extractHandlerKeys(source: string): string[] {
  const s = stripComments(source);
  return [...s.matchAll(/handlers\.set\(\s*'([^']+)'/g)].map((m) => m[1]!);
}

/** Ключи `invoke('...')` и `invokeCancellable('...')` внутри `buildApi()`. */
function extractPreloadInvokeKeys(source: string): string[] {
  const obj = extractBuildApiObject(source);
  return [...obj.matchAll(/invoke(?:Cancellable)?\(\s*'([^']+)'/g)].map((m) => m[1]!);
}

interface IpcLayers {
  readonly contract: readonly string[];
  readonly preload: readonly string[];
  readonly handlers: readonly string[];
  readonly invokes: readonly string[];
  readonly localMethods: readonly string[];
  readonly aliases: Readonly<Record<string, string>>;
}

/** Нарушения паритета слоёв IPC (пусто — паритет). */
function ipcParityViolations(layers: IpcLayers): string[] {
  const violations: string[] = [];
  const contract = new Set(layers.contract);
  const preload = new Set(layers.preload);
  const handlers = new Set(layers.handlers);
  const invokes = new Set(layers.invokes);
  const local = new Set(layers.localMethods);

  for (const method of contract) {
    if (!preload.has(method)) {
      violations.push(`контракт: метод ${method} не объявлен в preload buildApi`);
    }
  }
  for (const method of preload) {
    if (!contract.has(method)) {
      violations.push(`preload: метод ${method} отсутствует в контракте EtnApi`);
    }
  }

  const expectedHandlers = new Set<string>();
  for (const method of contract) {
    if (local.has(method)) continue;
    expectedHandlers.add(layers.aliases[method] ?? method);
  }
  for (const key of expectedHandlers) {
    if (!handlers.has(key)) violations.push(`handlers: нет обработчика для ${key}`);
  }
  for (const key of handlers) {
    if (!expectedHandlers.has(key)) {
      violations.push(`handlers: ключ ${key} не соответствует методу контракта`);
    }
  }
  for (const method of local) {
    if (!contract.has(method)) {
      violations.push(`локальный метод ${method} не найден в контракте`);
    }
  }
  for (const [from, to] of Object.entries(layers.aliases)) {
    if (!contract.has(from)) violations.push(`алиас ${from} → ${to}: метода ${from} нет в контракте`);
    if (!handlers.has(to)) violations.push(`алиас ${from} → ${to}: обработчика ${to} нет`);
  }

  for (const key of invokes) {
    if (!handlers.has(key)) violations.push(`preload invoke: ключ ${key} не имеет обработчика`);
  }
  for (const key of handlers) {
    if (!invokes.has(key)) violations.push(`handlers: ключ ${key} не вызывается из preload`);
  }
  return violations;
}

/* ------------------------------------------------------------------ *
 * Маршруты: серверная сторона и клиентские REST-вызовы.
 * ------------------------------------------------------------------ */

/** Сегмент маршрута: литерал, `:` — параметр, `*` — динамический сегмент клиента. */
type RouteSegment = string;

interface ServerRoute {
  readonly verb: string;
  readonly path: string;
  readonly pattern: readonly RouteSegment[];
  readonly dead: boolean;
  readonly file?: string;
}

interface RestCall {
  readonly verb: string;
  readonly pathExpr: string;
  readonly line: number;
}

/** Нормализовать серверный путь в сегменты (`/api/v1` снимается, `:param` → `:`). */
function serverPathPattern(rawPath: string): RouteSegment[] {
  const p = rawPath.replace(/^\/api\/v1/, '').replace(/\?.*$/, '');
  return p
    .split('/')
    .filter((seg, idx) => !(idx === 0 && seg === ''))
    .map((seg) => (/^:[A-Za-z0-9_]+$/.test(seg) ? ':' : seg));
}

/** Только бросает `EtnError` и не имеет успешного ответа — мёртвая заглушка. */
function isDeadRouteBlock(block: string): boolean {
  if (!/\bthrow\s+new\s+EtnError\s*\(/.test(block)) return false;
  const hasSuccess =
    /\b(?:sendSuccess|sendCreated|sendList|sendNoContent|sendError)\s*\(/.test(block) ||
    /\.\s*send\s*\(/.test(block) ||
    /reply\s*\.\s*code\s*\(\s*20[0-9]\s*\)/.test(block);
  return !hasSuccess;
}

/**
 * Маршруты одного серверного файла. Шаблоны `${pathBase}` раскрываются по
 * вызовам `register*Routes('<base>', ...)` того же файла.
 */
function extractServerRoutes(source: string): ServerRoute[] {
  const s = stripComments(source);
  const bases = [...s.matchAll(/register\w*Routes\(\s*'([^']+)'/g)].map((m) => m[1]!);
  const routes: ServerRoute[] = [];
  const re = /app\.(get|post|patch|delete|put)\(/g;
  let m;
  while ((m = re.exec(s)) !== null) {
    const verb = m[1]!.toUpperCase();
    const openParen = s.indexOf('(', m.index);
    const endParen = matchingParen(s, openParen);
    if (endParen < 0) continue;
    const block = s.slice(openParen, endParen + 1);
    const pathMatch = block.match(/^\s*\(\s*'([^']+)'|^\s*\(\s*`([^`]+)`/);
    if (pathMatch === null) continue;
    const rawPath = pathMatch[1] ?? pathMatch[2]!;
    const dead = isDeadRouteBlock(block);
    if (rawPath.includes('${pathBase}')) {
      for (const base of new Set(bases)) {
        const path = rawPath.replace(/\$\{pathBase\}/g, base);
        routes.push({ verb, path, pattern: serverPathPattern(path), dead });
      }
    } else {
      routes.push({ verb, path: rawPath, pattern: serverPathPattern(rawPath), dead });
    }
  }
  return routes;
}

/** Прямые клиентские REST-вызовы `this.request*('VERB', '<путь>', ...)`. */
function extractRestCalls(source: string): RestCall[] {
  const s = stripComments(source);
  const calls: RestCall[] = [];
  const re = /this\.(?:request|requestEnvelope|requestRaw)\b/g;
  let m;
  while ((m = re.exec(s)) !== null) {
    let i = m.index + m[0].length;
    // Не идентификатор длиннее (this.requestFoo) — следующее должно быть <, ( или пробел.
    const after = s[i] ?? '';
    if (after !== '' && !/[\s<(]/.test(after)) continue;
    while (i < s.length && /\s/.test(s[i]!)) i++;
    if (s[i] === '<') {
      let angle = 0;
      while (i < s.length) {
        const c = s[i]!;
        if (c === "'" || c === '"' || c === '`') {
          i = skipStringLiteral(s, i);
          continue;
        }
        if (c === '<' && s[i - 1] !== '=') angle++;
        else if (c === '>' && s[i - 1] !== '=') {
          angle--;
          if (angle === 0) {
            i++;
            break;
          }
        }
        i++;
      }
      while (i < s.length && /\s/.test(s[i]!)) i++;
    }
    if (s[i] !== '(') continue;
    i++;
    while (i < s.length && /\s/.test(s[i]!)) i++;
    if (s[i] !== "'") continue;
    const verbEnd = s.indexOf("'", i + 1);
    if (verbEnd < 0) continue;
    const verb = s.slice(i + 1, verbEnd);
    if (!/^[A-Z]+$/.test(verb)) continue;
    i = verbEnd + 1;
    while (i < s.length && /\s/.test(s[i]!)) i++;
    if (s[i] !== ',') continue;
    i++;
    while (i < s.length && /\s/.test(s[i]!)) i++;
    const quote = s[i];
    if (quote !== "'" && quote !== '`') continue;
    let j = i + 1;
    let pathExpr = '';
    while (j < s.length) {
      const c = s[j]!;
      if (c === '\\') {
        pathExpr += c + (s[j + 1] ?? '');
        j += 2;
        continue;
      }
      if (c === quote) break;
      pathExpr += c;
      j++;
    }
    if (j >= s.length) continue;
    const line = s.slice(0, m.index).split('\n').length;
    calls.push({ verb, pathExpr, line });
    re.lastIndex = j + 1;
  }
  return calls;
}

/** Шаблон пути клиентского вызова → сегменты (может дать два варианта). */
function clientPathPatterns(pathExpr: string): RouteSegment[][] {
  const TYPE_COLLECTION = '${RestClient.typeCollectionPath(networkId, ownerType)}';
  const cleaned = pathExpr.replace(/\?.*$/, '');
  const variants = cleaned.includes(TYPE_COLLECTION)
    ? ['thought-types', 'link-types'].map((kind) =>
        cleaned.split(TYPE_COLLECTION).join(`networks/\${encodeURIComponent(networkId)}/${kind}`),
      )
    : [cleaned];
  return variants.map((variant) =>
    variant
      .split('/')
      .filter((seg, idx) => !(idx === 0 && seg === ''))
      .map((seg) => {
        const resolved = seg.replace(/\$\{encodeURIComponent\([^)]+\)\}/g, ':');
        return /\$\{[^}]+\}/.test(resolved) ? '*' : resolved;
      }),
  );
}

/** Сегменты клиентского шаблона и серверного маршрута совместимы. */
function routeMatches(pattern: readonly RouteSegment[], route: readonly RouteSegment[]): boolean {
  if (pattern.length !== route.length) return false;
  return pattern.every((seg, idx) => {
    const server = route[idx]!;
    if (seg === '*') return true;
    if (seg === ':') return server === ':';
    return seg === server;
  });
}

/** Нарушения соответствия клиентских REST-вызовов живым маршрутам сервера. */
function clientRouteViolations(
  calls: readonly RestCall[],
  liveRoutes: readonly ServerRoute[],
  deadRoutes: readonly ServerRoute[],
): string[] {
  const violations = new Set<string>();
  for (const call of calls) {
    for (const pattern of clientPathPatterns(call.pathExpr)) {
      const shown = pattern.join('/');
      const deadHit = deadRoutes.find(
        (route) => route.verb === call.verb && routeMatches(pattern, route.pattern),
      );
      if (deadHit !== undefined) {
        violations.add(
          `строка ${call.line}: ${call.verb} /${shown} — мёртвый маршрут-заглушка сервера (${deadHit.path})`,
        );
        continue;
      }
      const liveHit = liveRoutes.some(
        (route) => route.verb === call.verb && routeMatches(pattern, route.pattern),
      );
      if (!liveHit) {
        violations.add(`строка ${call.line}: ${call.verb} /${shown} — маршрут не найден на сервере`);
      }
    }
  }
  return [...violations];
}

/* ------------------------------------------------------------------ *
 * Самопроверка: фикстурные таблицы «должно краснить» / «должно быть чисто».
 * ------------------------------------------------------------------ */

const SELF_CHECK_CASES: ReadonlyArray<{ name: string; run: () => void }> = [
  {
    name: 'stripComments: комментарии удалены, строки и номера строк живы',
    run: () => {
      const src = "const a = 'http://x/y'; // comment\n/* block\n */ const b = 1;\n";
      const out = stripComments(src);
      assert.match(out, /'http:\/\/x\/y'/);
      assert.doesNotMatch(out, /comment/);
      assert.doesNotMatch(out, /block/);
      assert.equal(out.split('\n').length, src.split('\n').length);
    },
  },
  {
    name: 'extractContractMethods: группы и методы EtnApi',
    run: () => {
      const src = `export interface EtnApi {\n  types: {\n    createLinkType(networkId: string): Promise<void>;\n    list(): Promise<void>;\n  };\n}`;
      assert.deepEqual(extractContractMethods(src), ['types.createLinkType', 'types.list']);
    },
  },
  {
    name: 'extractPreloadMethods: методы групп buildApi',
    run: () => {
      const src = `function buildApi() {\n  return {\n    types: {\n      create: (id) => invoke('types.create', id),\n      onFoo(cb) {\n        return () => undefined;\n      },\n    },\n  };\n}`;
      assert.deepEqual(extractPreloadMethods(src), ['types.create', 'types.onFoo']);
    },
  },
  {
    name: 'extractHandlerKeys: ключи handlers.set',
    run: () => {
      const src = "handlers.set('types.create', bind(() => 1));\nhandlers.set(\n  'types.remove',\n  bind(() => 2),\n);";
      assert.deepEqual(extractHandlerKeys(src), ['types.create', 'types.remove']);
    },
  },
  {
    name: 'extractPreloadInvokeKeys: invoke и invokeCancellable внутри buildApi',
    run: () => {
      const src = `function buildApi() {\n  return {\n    a: {\n      x: () => invoke('a.x'),\n      y: (id) => invokeCancellable('a.y', [], id),\n      z: (cb) => { ipcRenderer.on('evt', cb); },\n    },\n  };\n}`;
      assert.deepEqual(extractPreloadInvokeKeys(src), ['a.x', 'a.y']);
    },
  },
  {
    name: 'extractServerRoutes: живой и мёртвый маршруты различаются',
    run: () => {
      const src = `
        app.get('/networks/:networkId/live', {}, async (req, reply) => {
          sendSuccess(reply, {});
        });
        app.post('/networks/:networkId/dead', {}, async (_req, reply) => {
          throw new EtnError('VALIDATION_ERROR', 'stub', {}, reply.request.id);
        });
        app.patch('/networks/:networkId/guarded', {}, async (req, reply) => {
          if (bad) throw new EtnError('VALIDATION_ERROR', 'no', {}, req.id);
          sendSuccess(reply, {});
        });
      `;
      const routes = extractServerRoutes(src);
      assert.deepEqual(
        routes.map((r) => [r.verb, r.path, r.dead]),
        [
          ['GET', '/networks/:networkId/live', false],
          ['POST', '/networks/:networkId/dead', true],
          ['PATCH', '/networks/:networkId/guarded', false],
        ],
      );
    },
  },
  {
    name: 'extractServerRoutes: ${pathBase} раскрывается по вызовам register*Routes',
    run: () => {
      const src = `
        const registerOwnerRoutes = (pathBase: string, ownerType: string) => {
          app.get(\`\${pathBase}/attachments\`, {}, async (req, reply) => {
            sendList(reply, [], 0, 0, 50);
          });
        };
        registerOwnerRoutes('/networks/:networkId/thoughts/:id', 'thought');
      `;
      const routes = extractServerRoutes(src);
      assert.deepEqual(routes.map((r) => r.path), ['/networks/:networkId/thoughts/:id/attachments']);
    },
  },
  {
    name: 'extractRestCalls: прямые вызовы, шаблоны и обобщённые типы; комментарий игнорируется',
    run: () => {
      const src = `
        // this.request('GET', '/commented');
        const a = this.request('GET', '/me');
        const b = this.requestEnvelope<import('@etn/shared').Foo[]>(
          'POST',
          \`/networks/\${encodeURIComponent(networkId)}/thoughts\`,
          {},
        );
        const c = this.requestRaw<Record<string, number>>('GET', '/health');
      `;
      const calls = extractRestCalls(src);
      assert.deepEqual(
        calls.map((c) => [c.verb, c.pathExpr]),
        [
          ['GET', '/me'],
          ['POST', '/networks/${encodeURIComponent(networkId)}/thoughts'],
          ['GET', '/health'],
        ],
      );
    },
  },
  {
    name: 'clientPathPatterns: параметры, динамические сегменты, запрос и typeCollectionPath',
    run: () => {
      assert.deepEqual(clientPathPatterns('/networks/${encodeURIComponent(id)}/link-types?x=1'), [
        ['networks', ':', 'link-types'],
      ]);
      assert.deepEqual(
        clientPathPatterns(
          '/networks/${encodeURIComponent(id)}/publications/${encodeURIComponent(id)}/${action}',
        ),
        [['networks', ':', 'publications', ':', '*']],
      );
      const expanded = clientPathPatterns(
        '${RestClient.typeCollectionPath(networkId, ownerType)}/${encodeURIComponent(id)}/properties',
      );
      assert.deepEqual(expanded, [
        ['networks', ':', 'thought-types', ':', 'properties'],
        ['networks', ':', 'link-types', ':', 'properties'],
      ]);
    },
  },
  {
    name: 'routeMatches: параметр, динамический сегмент, длина и литерал',
    run: () => {
      assert.equal(routeMatches(['networks', ':', 'link-types'], ['networks', ':', 'link-types']), true);
      assert.equal(routeMatches(['networks', ':', '*'], ['networks', ':', 'trash']), true);
      assert.equal(routeMatches(['networks', ':', '*'], ['networks', ':', ':']), true);
      assert.equal(routeMatches(['networks', ':', ':'], ['networks', ':', 'trash']), false);
      assert.equal(routeMatches(['networks', ':', ':'], ['networks', ':', ':']), true);
      assert.equal(routeMatches(['networks', ':', 'link-types'], ['networks', ':', 'link-types', ':']), false);
      assert.equal(routeMatches(['networks', ':', 'link-types'], ['networks', ':', 'properties']), false);
      assert.equal(routeMatches(['networks', 'x', 'link-types'], ['networks', ':', 'link-types']), false);
    },
  },
  {
    name: 'clientRouteViolations: живой — чисто, мёртвый — красный, отсутствующий — красный',
    run: () => {
      const live: ServerRoute[] = [
        { verb: 'GET', path: '/networks/:networkId/link-types', pattern: ['networks', ':', 'link-types'], dead: false },
      ];
      const dead: ServerRoute[] = [
        { verb: 'POST', path: '/networks/:networkId/link-types', pattern: ['networks', ':', 'link-types'], dead: true },
      ];
      assert.deepEqual(
        clientRouteViolations(
          [{ verb: 'GET', pathExpr: '/networks/${encodeURIComponent(id)}/link-types', line: 1 }],
          live,
          dead,
        ),
        [],
      );
      const deadViolations = clientRouteViolations(
        [{ verb: 'POST', pathExpr: '/networks/${encodeURIComponent(id)}/link-types', line: 7 }],
        live,
        dead,
      );
      assert.equal(deadViolations.length, 1);
      assert.match(deadViolations[0]!, /мёртвый маршрут-заглушка/);
      const missingViolations = clientRouteViolations(
        [{ verb: 'DELETE', pathExpr: '/networks/${encodeURIComponent(id)}/attachments/${id}', line: 9 }],
        live,
        dead,
      );
      assert.equal(missingViolations.length, 1);
      assert.match(missingViolations[0]!, /маршрут не найден/);
    },
  },
  {
    name: 'ipcParityViolations: чистый паритет, псевдоним, локальный метод и каждая мутация-поломка',
    run: () => {
      const base: IpcLayers = {
        contract: ['a.x', 'a.local', 'system.openAttachmentFile'],
        preload: ['a.x', 'a.local', 'system.openAttachmentFile'],
        handlers: ['a.x', 'system.openAttachment'],
        invokes: ['a.x', 'system.openAttachment'],
        localMethods: ['a.local'],
        aliases: { 'system.openAttachmentFile': 'system.openAttachment' },
      };
      assert.deepEqual(ipcParityViolations(base), []);
      assert.ok(
        ipcParityViolations({ ...base, contract: [...base.contract, 'a.onlyContract'] }).includes(
          'контракт: метод a.onlyContract не объявлен в preload buildApi',
        ),
      );
      assert.ok(
        ipcParityViolations({ ...base, preload: [...base.preload, 'a.preloadOnly'] }).includes(
          'preload: метод a.preloadOnly отсутствует в контракте EtnApi',
        ),
      );
      assert.ok(
        ipcParityViolations({ ...base, handlers: [...base.handlers, 'a.stale'] }).includes(
          'handlers: ключ a.stale не соответствует методу контракта',
        ),
      );
      assert.ok(
        ipcParityViolations({
          ...base,
          handlers: base.handlers.filter((k) => k !== 'a.x'),
        }).includes('handlers: нет обработчика для a.x'),
      );
      assert.ok(
        ipcParityViolations({ ...base, invokes: [...base.invokes, 'a.orphan'] }).includes(
          'preload invoke: ключ a.orphan не имеет обработчика',
        ),
      );
      assert.ok(
        ipcParityViolations({ ...base, invokes: base.invokes.filter((k) => k !== 'a.x') }).includes(
          'handlers: ключ a.x не вызывается из preload',
        ),
      );
      assert.ok(
        ipcParityViolations({
          ...base,
          aliases: { 'system.openAttachmentFile': 'system.missing' },
        }).includes('алиас system.openAttachmentFile → system.missing: обработчика system.missing нет'),
      );
      assert.ok(
        ipcParityViolations({ ...base, handlers: [...base.handlers, 'a.local'] }).includes(
          'handlers: ключ a.local не соответствует методу контракта',
        ),
      );
      assert.ok(
        ipcParityViolations({
          ...base,
          localMethods: [...base.localMethods, 'a.missingLocal'],
        }).includes('локальный метод a.missingLocal не найден в контракте'),
      );
    },
  },
];

/** Линии включения по данным и таблица самопроверки не пусты. */
function assertNonEmptyLines(): void {
  assert.ok(LOCAL_CONTRACT_METHODS.length > 0, 'линия LOCAL_CONTRACT_METHODS пуста');
  assert.ok(
    Object.keys(CONTRACT_HANDLER_ALIASES).length > 0,
    'линия CONTRACT_HANDLER_ALIASES пуста',
  );
  assert.ok(SELF_CHECK_CASES.length > 0, 'таблица SELF_CHECK_CASES пуста');
}

describe('сторож: клиентский IPC не ведёт на мёртвые маршруты (98f4a38b)', () => {
  it('линии включения по данным и самопроверка не пусты', () => {
    assertNonEmptyLines();
  });

  it('самопроверка логики сторожа', () => {
    for (const probe of SELF_CHECK_CASES) {
      try {
        probe.run();
      } catch (error) {
        assert.fail(`кейс самопроверки «${probe.name}»: ${(error as Error).message}`);
      }
    }
  });

  it('контракт EtnApi, preload и обработчики IPC согласованы', () => {
    const contract = extractContractMethods(fs.readFileSync(CONTRACT_TS, 'utf8'));
    const preload = extractPreloadMethods(fs.readFileSync(PRELOAD_TS, 'utf8'));
    const handlers = extractHandlerKeys(fs.readFileSync(HANDLERS_TS, 'utf8'));
    const invokes = extractPreloadInvokeKeys(fs.readFileSync(PRELOAD_TS, 'utf8'));
    assert.ok(contract.length > 100, `методы контракта не разобраны: ${contract.length}`);
    assert.ok(handlers.length > 100, `обработчики не разобраны: ${handlers.length}`);
    assert.ok(invokes.length > 100, `ключи invoke не разобраны: ${invokes.length}`);
    const violations = ipcParityViolations({
      contract,
      preload,
      handlers,
      invokes,
      localMethods: LOCAL_CONTRACT_METHODS,
      aliases: CONTRACT_HANDLER_ALIASES,
    });
    assert.equal(violations.length, 0, violations.join('\n'));
  });

  it('клиентские REST-вызовы идут только на живые маршруты сервера', () => {
    const serverFiles = [
      SERVER_HTTP_TS,
      ...fs
        .readdirSync(SERVER_ROUTES_DIR)
        .filter((name) => name.endsWith('.ts'))
        .map((name) => path.join(SERVER_ROUTES_DIR, name)),
    ];
    const routes: ServerRoute[] = [];
    for (const file of serverFiles) {
      for (const route of extractServerRoutes(fs.readFileSync(file, 'utf8'))) {
        routes.push({ ...route, file: path.relative(REPO_ROOT, file) });
      }
    }
    const liveRoutes = routes.filter((route) => !route.dead);
    const deadRoutes = routes.filter((route) => route.dead);
    assert.ok(liveRoutes.length > 100, `серверные маршруты не разобраны: ${liveRoutes.length}`);

    const calls = extractRestCalls(fs.readFileSync(REST_CLIENT_TS, 'utf8'));
    assert.ok(calls.length > 100, `клиентские REST-вызовы не разобраны: ${calls.length}`);
    const violations = clientRouteViolations(calls, liveRoutes, deadRoutes);
    assert.equal(violations.length, 0, violations.join('\n'));
  });
});
