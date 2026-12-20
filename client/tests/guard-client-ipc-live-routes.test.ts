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
 * Самопроверка. Логика сторожа — извлечённые чистые функции; именованные
 * кейсы `SELF_CHECK_CASES` держат «должно краснить» и «должно быть чисто» для
 * извлечения, сопоставления маршрутов и паритета слоёв. Каждый кейс — ровно
 * одна проверка: позитив, негатив и каждая мутация-поломка разведены на
 * отдельные именованные кейсы. Имена кейсов сверяются с линией
 * `SELF_CHECK_BASELINE` двусторонне (`caseLineViolations`): снятый кейс и кейс
 * вне линии — красный. Пустой `run()` (снятый ассерт при живом имени) ловит
 * счётчик проверок `assertionCountViolations`: его правило удержано
 * фикстурными кейсами «нулевое число проверок — красный» и «тело кейса — no-op
 * — красный», а сам счётчик и его вызов в цикле самопроверки — позитивами-мета
 * `GUARD_POSITIVE_CHECKS` по собственному тексту файла: первый и последний `it`
 * скреплены взаимным якорем, три средних `it` удержаны шаблонами полного текста
 * с их ассертами, объявление `SELF_FILE` сверяется с `import.meta.url`, тело
 * `assertNonEmptyLines` удержано отдельным шаблоном. Линии включения по данным
 * (`LOCAL_CONTRACT_METHODS`, `CONTRACT_HANDLER_ALIASES`, `SELF_CHECK_BASELINE`)
 * проверяются на непустоту отдельно: пустая линия — красный.
 *
 * Базовые линии. `SELF_CHECK_BASELINE` и `GUARD_POSITIVE_BASELINE` —
 * снимки имён кейсов/записей позитивов этого же файла; одновременное удаление
 * строки линии и кейса (записи позитива) краснит якорь скелета и тексты `it`,
 * как и снятие любой одной стороны. Вызов `assertNonEmptyLines()` и сверка длин
 * удержаны шаблонами полного текста.
 *
 * Граница. Сторож статический, компилятор типов он не заменяет: формы
 * параметров и ответов держат `guard-rest-response-contracts.test.ts` и
 * `typecheck`. Наличие у метода рендерер-потребителя не проверяется: часть
 * методов контракта используется тестами и служебными путями; условие «нет
 * вызова из рендерера или вызов доходит до живого маршрута» выполнено, раз
 * любой вызов идёт на живой маршрут. Согласованное удаление метода из всех
 * слоёв и серверного маршрута сторож принимает за норму.
 * Динамические сегменты клиентского пути (`${ownerType}`, `${action}`)
 * сопоставляются с любым сегментом серверного маршрута.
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
import nodeAssert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import {
  selfSourceAnchorHash,
  selfSourceAnchorsViolations,
  selfSourceSkeletonHash,
  selfSourceSkeletonViolations,
} from './guard-helpers.js';

/**
 * Счётчик проверок: кейс самопроверки обязан выполнить хотя бы одну проверку.
 * Пустой `run()` (снятый ассерт при живом имени кейса) — красный.
 */
let selfCheckAssertions = 0;
const assert: typeof nodeAssert = new Proxy(nodeAssert, {
  get(target, prop, receiver) {
    const value = Reflect.get(target, prop, receiver) as unknown;
    if (typeof value !== 'function') return value;
    return (...args: unknown[]): unknown => {
      selfCheckAssertions += 1;
      return Reflect.apply(value, target, args);
    };
  },
});

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const CONTRACT_TS = path.join(REPO_ROOT, 'client', 'src', 'main', 'ipc', 'contract.ts');
const HANDLERS_TS = path.join(REPO_ROOT, 'client', 'src', 'main', 'ipc', 'handlers.ts');
const REST_CLIENT_TS = path.join(REPO_ROOT, 'client', 'src', 'main', 'net', 'rest-client.ts');
const PRELOAD_TS = path.join(REPO_ROOT, 'client', 'src', 'preload', 'index.ts');
const SERVER_HTTP_TS = path.join(REPO_ROOT, 'server', 'src', 'http', 'server.ts');
const SERVER_ROUTES_DIR = path.join(REPO_ROOT, 'server', 'src', 'routes');
/** Сам файл сторожа: позитивы-мета проверяют его собственный текст. */
const SELF_FILE = path.join(import.meta.dirname, 'guard-client-ipc-live-routes.test.ts');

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

/** Живой GET-маршрут для фикстур clientRouteViolations. */
const SELF_LIVE_ROUTES: readonly ServerRoute[] = [
  {
    verb: 'GET',
    path: '/networks/:networkId/link-types',
    pattern: ['networks', ':', 'link-types'],
    dead: false,
  },
];

/** Мёртвый POST-стаб для фикстур clientRouteViolations. */
const SELF_DEAD_ROUTES: readonly ServerRoute[] = [
  {
    verb: 'POST',
    path: '/networks/:networkId/link-types',
    pattern: ['networks', ':', 'link-types'],
    dead: true,
  },
];

/** Чистый паритет слоёв IPC для фикстур ipcParityViolations. */
const IPC_PARITY_FIXTURE: IpcLayers = {
  contract: ['a.x', 'a.local', 'system.openAttachmentFile'],
  preload: ['a.x', 'a.local', 'system.openAttachmentFile'],
  handlers: ['a.x', 'system.openAttachment'],
  invokes: ['a.x', 'system.openAttachment'],
  localMethods: ['a.local'],
  aliases: { 'system.openAttachmentFile': 'system.openAttachment' },
};

/** Позитив-мета: шаблон обязан присутствовать в тексте файла сторожа. */
interface PositiveCheck {
  name: string;
  pattern: RegExp;
  reason: string;
}

const POSITIVE_FIXTURE_CHECK: PositiveCheck = {
  name: 'fixture',
  pattern: /needle/,
  reason: 'шаблон не найден',
};

/** Исходник для кейсов stripComments: `//` в строке, строчный и блочный комментарии. */
const STRIP_COMMENTS_FIXTURE = "const a = 'http://x/y'; // comment\n/* block\n */ const b = 1;\n";

const SELF_CHECK_CASES: ReadonlyArray<{ name: string; run: () => void }> = [
  {
    name: 'stripComments: строка с // внутри кавычек сохранена',
    run: () => assert.match(stripComments(STRIP_COMMENTS_FIXTURE), /'http:\/\/x\/y'/),
  },
  {
    name: 'stripComments: строчный комментарий удалён',
    run: () => assert.doesNotMatch(stripComments(STRIP_COMMENTS_FIXTURE), /comment/),
  },
  {
    name: 'stripComments: блочный комментарий удалён',
    run: () => assert.doesNotMatch(stripComments(STRIP_COMMENTS_FIXTURE), /block/),
  },
  {
    name: 'stripComments: номера строк сохранены',
    run: () =>
      assert.equal(
        stripComments(STRIP_COMMENTS_FIXTURE).split('\n').length,
        STRIP_COMMENTS_FIXTURE.split('\n').length,
      ),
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
    name: 'clientPathPatterns: параметр encodeURIComponent и запрос отброшены',
    run: () =>
      assert.deepEqual(clientPathPatterns('/networks/${encodeURIComponent(id)}/link-types?x=1'), [
        ['networks', ':', 'link-types'],
      ]),
  },
  {
    name: 'clientPathPatterns: динамический сегмент становится *',
    run: () =>
      assert.deepEqual(
        clientPathPatterns(
          '/networks/${encodeURIComponent(id)}/publications/${encodeURIComponent(id)}/${action}',
        ),
        [['networks', ':', 'publications', ':', '*']],
      ),
  },
  {
    name: 'clientPathPatterns: typeCollectionPath разворачивается в thought-types и link-types',
    run: () =>
      assert.deepEqual(
        clientPathPatterns(
          '${RestClient.typeCollectionPath(networkId, ownerType)}/${encodeURIComponent(id)}/properties',
        ),
        [
          ['networks', ':', 'thought-types', ':', 'properties'],
          ['networks', ':', 'link-types', ':', 'properties'],
        ],
      ),
  },
  {
    name: 'routeMatches: литеральный маршрут совпадает',
    run: () =>
      assert.equal(
        routeMatches(['networks', ':', 'link-types'], ['networks', ':', 'link-types']),
        true,
      ),
  },
  {
    name: 'routeMatches: * совпадает с литералом',
    run: () => assert.equal(routeMatches(['networks', ':', '*'], ['networks', ':', 'trash']), true),
  },
  {
    name: 'routeMatches: * совпадает с параметром',
    run: () => assert.equal(routeMatches(['networks', ':', '*'], ['networks', ':', ':']), true),
  },
  {
    name: 'routeMatches: параметр не совпадает с литералом',
    run: () =>
      assert.equal(routeMatches(['networks', ':', ':'], ['networks', ':', 'trash']), false),
  },
  {
    name: 'routeMatches: параметр совпадает с параметром',
    run: () => assert.equal(routeMatches(['networks', ':', ':'], ['networks', ':', ':']), true),
  },
  {
    name: 'routeMatches: разная длина — не совпадает',
    run: () =>
      assert.equal(
        routeMatches(['networks', ':', 'link-types'], ['networks', ':', 'link-types', ':']),
        false,
      ),
  },
  {
    name: 'routeMatches: разные литералы — не совпадает',
    run: () =>
      assert.equal(
        routeMatches(['networks', ':', 'link-types'], ['networks', ':', 'properties']),
        false,
      ),
  },
  {
    name: 'routeMatches: литерал не совпадает с параметром',
    run: () =>
      assert.equal(
        routeMatches(['networks', 'x', 'link-types'], ['networks', ':', 'link-types']),
        false,
      ),
  },
  {
    name: 'clientRouteViolations: живой маршрут — чисто',
    run: () =>
      assert.deepEqual(
        clientRouteViolations(
          [{ verb: 'GET', pathExpr: '/networks/${encodeURIComponent(id)}/link-types', line: 1 }],
          SELF_LIVE_ROUTES,
          SELF_DEAD_ROUTES,
        ),
        [],
      ),
  },
  {
    name: 'clientRouteViolations: мёртвый маршрут-заглушка — красный',
    run: () =>
      assert.deepEqual(
        clientRouteViolations(
          [{ verb: 'POST', pathExpr: '/networks/${encodeURIComponent(id)}/link-types', line: 7 }],
          SELF_LIVE_ROUTES,
          SELF_DEAD_ROUTES,
        ),
        [
          'строка 7: POST /networks/:/link-types — мёртвый маршрут-заглушка сервера (/networks/:networkId/link-types)',
        ],
      ),
  },
  {
    name: 'clientRouteViolations: отсутствующий маршрут — красный',
    run: () =>
      assert.deepEqual(
        clientRouteViolations(
          [{ verb: 'DELETE', pathExpr: '/networks/${encodeURIComponent(id)}/attachments/${id}', line: 9 }],
          SELF_LIVE_ROUTES,
          SELF_DEAD_ROUTES,
        ),
        ['строка 9: DELETE /networks/:/attachments/* — маршрут не найден на сервере'],
      ),
  },
  {
    name: 'ipcParityViolations: чистый паритет — чисто',
    run: () => assert.deepEqual(ipcParityViolations(IPC_PARITY_FIXTURE), []),
  },
  {
    name: 'ipcParityViolations: метод контракта не объявлен в preload',
    run: () =>
      assert.ok(
        ipcParityViolations({
          ...IPC_PARITY_FIXTURE,
          contract: [...IPC_PARITY_FIXTURE.contract, 'a.onlyContract'],
        }).includes('контракт: метод a.onlyContract не объявлен в preload buildApi'),
      ),
  },
  {
    name: 'ipcParityViolations: метод preload отсутствует в контракте',
    run: () =>
      assert.ok(
        ipcParityViolations({
          ...IPC_PARITY_FIXTURE,
          preload: [...IPC_PARITY_FIXTURE.preload, 'a.preloadOnly'],
        }).includes('preload: метод a.preloadOnly отсутствует в контракте EtnApi'),
      ),
  },
  {
    name: 'ipcParityViolations: лишний обработчик не соответствует контракту',
    run: () =>
      assert.ok(
        ipcParityViolations({
          ...IPC_PARITY_FIXTURE,
          handlers: [...IPC_PARITY_FIXTURE.handlers, 'a.stale'],
        }).includes('handlers: ключ a.stale не соответствует методу контракта'),
      ),
  },
  {
    name: 'ipcParityViolations: нет обработчика для метода контракта',
    run: () =>
      assert.ok(
        ipcParityViolations({
          ...IPC_PARITY_FIXTURE,
          handlers: IPC_PARITY_FIXTURE.handlers.filter((k) => k !== 'a.x'),
        }).includes('handlers: нет обработчика для a.x'),
      ),
  },
  {
    name: 'ipcParityViolations: вызов preload без обработчика',
    run: () =>
      assert.ok(
        ipcParityViolations({
          ...IPC_PARITY_FIXTURE,
          invokes: [...IPC_PARITY_FIXTURE.invokes, 'a.orphan'],
        }).includes('preload invoke: ключ a.orphan не имеет обработчика'),
      ),
  },
  {
    name: 'ipcParityViolations: обработчик не вызывается из preload',
    run: () =>
      assert.ok(
        ipcParityViolations({
          ...IPC_PARITY_FIXTURE,
          invokes: IPC_PARITY_FIXTURE.invokes.filter((k) => k !== 'a.x'),
        }).includes('handlers: ключ a.x не вызывается из preload'),
      ),
  },
  {
    name: 'ipcParityViolations: алиас ведёт на отсутствующего обработчика',
    run: () =>
      assert.ok(
        ipcParityViolations({
          ...IPC_PARITY_FIXTURE,
          aliases: { 'system.openAttachmentFile': 'system.missing' },
        }).includes('алиас system.openAttachmentFile → system.missing: обработчика system.missing нет'),
      ),
  },
  {
    name: 'ipcParityViolations: алиас из метода, которого нет в контракте',
    run: () =>
      assert.ok(
        ipcParityViolations({
          ...IPC_PARITY_FIXTURE,
          aliases: {
            ...IPC_PARITY_FIXTURE.aliases,
            'a.missingSource': 'system.openAttachment',
          },
        }).includes(
          'алиас a.missingSource → system.openAttachment: метода a.missingSource нет в контракте',
        ),
      ),
  },
  {
    name: 'ipcParityViolations: локальный метод не найден в контракте',
    run: () =>
      assert.ok(
        ipcParityViolations({
          ...IPC_PARITY_FIXTURE,
          localMethods: [...IPC_PARITY_FIXTURE.localMethods, 'a.missingLocal'],
        }).includes('локальный метод a.missingLocal не найден в контракте'),
      ),
  },
  {
    name: 'ipcParityViolations: обработчик локального метода — лишний',
    run: () =>
      assert.ok(
        ipcParityViolations({
          ...IPC_PARITY_FIXTURE,
          handlers: [...IPC_PARITY_FIXTURE.handlers, 'a.local'],
        }).includes('handlers: ключ a.local не соответствует методу контракта'),
      ),
  },
  {
    name: 'позитив-мета: шаблон найден — чисто',
    run: () => assert.deepEqual(positiveCheckViolations([POSITIVE_FIXTURE_CHECK], 'needle'), []),
  },
  {
    name: 'позитив-мета: шаблон не найден — красный',
    run: () =>
      assert.deepEqual(positiveCheckViolations([POSITIVE_FIXTURE_CHECK], 'other'), [
        'fixture: шаблон не найден',
      ]),
  },
  {
    name: 'счётчик проверок: проверка выполнена — чисто',
    run: () => assert.deepEqual(assertionCountViolations('fixture', 0, 1), []),
  },
  {
    name: 'счётчик проверок: нулевое число проверок — красный',
    run: () =>
      assert.deepEqual(assertionCountViolations('fixture', 0, 0), [
        'кейс самопроверки «fixture» не выполнил ни одной проверки',
      ]),
  },
  {
    name: 'счётчик проверок: тело кейса — no-op — красный',
    run: () => {
      const noopCase = { name: 'fixture-noop', run: (): void => {} };
      const before = selfCheckAssertions;
      noopCase.run();
      assert.deepEqual(assertionCountViolations(noopCase.name, before, selfCheckAssertions), [
        'кейс самопроверки «fixture-noop» не выполнил ни одной проверки',
      ]);
    },
  },
  {
    name: 'линия кейсов: пустая линия',
    run: () =>
      assert.deepEqual(caseLineViolations('fixtureLine', [], [{ name: 'fixture-a' }]), [
        'линия fixtureLine пуста — перечень кейсов не сокращается до нуля',
      ]),
  },
  {
    name: 'линия кейсов: пустая линия без кейсов',
    run: () =>
      assert.deepEqual(caseLineViolations('fixtureLine', [], []), [
        'линия fixtureLine пуста — перечень кейсов не сокращается до нуля',
      ]),
  },
  {
    name: 'линия кейсов: строка линии без кейса',
    run: () =>
      assert.deepEqual(
        caseLineViolations('fixtureLine', ['fixture-a', 'fixture-b'], [{ name: 'fixture-a' }]),
        ['fixture-b: кейс линии fixtureLine снят'],
      ),
  },
  {
    name: 'линия кейсов: кейс вне линии',
    run: () =>
      assert.deepEqual(
        caseLineViolations(
          'fixtureLine',
          ['fixture-a'],
          [{ name: 'fixture-a' }, { name: 'fixture-b' }],
        ),
        ['fixture-b: кейса нет в линии fixtureLine'],
      ),
  },
  {
    name: 'линия кейсов: согласована',
    run: () =>
      assert.deepEqual(caseLineViolations('fixtureLine', ['fixture-a'], [{ name: 'fixture-a' }]), []),
  },
];

/**
 * Базовая линия имён кейсов самопроверки: снимок таблицы `SELF_CHECK_CASES`.
 * Строка сокращается только вместе с кейсом; новый кейс заводится вместе со
 * строкой линии. Снятие строки линии вместе с кейсом краснит якорь скелета и
 * тексты `it` (точный список границ — в шапке файла).
 */
const SELF_CHECK_BASELINE: readonly string[] = [
  'stripComments: строка с // внутри кавычек сохранена',
  'stripComments: строчный комментарий удалён',
  'stripComments: блочный комментарий удалён',
  'stripComments: номера строк сохранены',
  'extractContractMethods: группы и методы EtnApi',
  'extractPreloadMethods: методы групп buildApi',
  'extractHandlerKeys: ключи handlers.set',
  'extractPreloadInvokeKeys: invoke и invokeCancellable внутри buildApi',
  'extractServerRoutes: живой и мёртвый маршруты различаются',
  'extractServerRoutes: ${pathBase} раскрывается по вызовам register*Routes',
  'extractRestCalls: прямые вызовы, шаблоны и обобщённые типы; комментарий игнорируется',
  'clientPathPatterns: параметр encodeURIComponent и запрос отброшены',
  'clientPathPatterns: динамический сегмент становится *',
  'clientPathPatterns: typeCollectionPath разворачивается в thought-types и link-types',
  'routeMatches: литеральный маршрут совпадает',
  'routeMatches: * совпадает с литералом',
  'routeMatches: * совпадает с параметром',
  'routeMatches: параметр не совпадает с литералом',
  'routeMatches: параметр совпадает с параметром',
  'routeMatches: разная длина — не совпадает',
  'routeMatches: разные литералы — не совпадает',
  'routeMatches: литерал не совпадает с параметром',
  'clientRouteViolations: живой маршрут — чисто',
  'clientRouteViolations: мёртвый маршрут-заглушка — красный',
  'clientRouteViolations: отсутствующий маршрут — красный',
  'ipcParityViolations: чистый паритет — чисто',
  'ipcParityViolations: метод контракта не объявлен в preload',
  'ipcParityViolations: метод preload отсутствует в контракте',
  'ipcParityViolations: лишний обработчик не соответствует контракту',
  'ipcParityViolations: нет обработчика для метода контракта',
  'ipcParityViolations: вызов preload без обработчика',
  'ipcParityViolations: обработчик не вызывается из preload',
  'ipcParityViolations: алиас ведёт на отсутствующего обработчика',
  'ipcParityViolations: алиас из метода, которого нет в контракте',
  'ipcParityViolations: локальный метод не найден в контракте',
  'ipcParityViolations: обработчик локального метода — лишний',
  'позитив-мета: шаблон найден — чисто',
  'позитив-мета: шаблон не найден — красный',
  'счётчик проверок: проверка выполнена — чисто',
  'счётчик проверок: нулевое число проверок — красный',
  'счётчик проверок: тело кейса — no-op — красный',
  'линия кейсов: пустая линия',
  'линия кейсов: пустая линия без кейсов',
  'линия кейсов: строка линии без кейса',
  'линия кейсов: кейс вне линии',
  'линия кейсов: согласована',
];

/**
 * Линия кейсов самопроверки: пустая линия, снятый кейс и кейс вне линии —
 * красный. Проверка двусторонняя (образец — `guard-keymap-registry`,
 * `caseLineViolations`): линия — снимок таблицы кейсов, поэтому её строка не
 * сокращается молча, а новый кейс заводится вместе со строкой линии.
 */
function caseLineViolations(
  lineName: string,
  baseline: readonly string[],
  cases: readonly { name: string }[],
): string[] {
  if (baseline.length === 0) {
    return [`линия ${lineName} пуста — перечень кейсов не сокращается до нуля`];
  }
  const names = new Set(cases.map((testCase) => testCase.name));
  return [
    ...baseline
      .filter((name) => !names.has(name))
      .map((name) => `${name}: кейс линии ${lineName} снят`),
    ...[...names]
      .filter((name) => !baseline.includes(name))
      .map((name) => `${name}: кейса нет в линии ${lineName}`),
  ];
}

/**
 * Счётчик проверок: кейс самопроверки обязан выполнить хотя бы одну проверку.
 * Пустой `run()` (снятый ассерт при живом имени кейса) — красный.
 */
function assertionCountViolations(caseName: string, before: number, after: number): string[] {
  if (after > before) return [];
  return [`кейс самопроверки «${caseName}» не выполнил ни одной проверки`];
}

/** Нарушения позитивов-мета по переданному тексту файла сторожа. */
function positiveCheckViolations(checks: readonly PositiveCheck[], source: string): string[] {
  return checks
    .filter((check) => !check.pattern.test(source))
    .map((check) => `${check.name}: ${check.reason}`);
}

/** Линии включения по данным и таблица самопроверки не пусты. */
function assertNonEmptyLines(): void {
  assert.ok(LOCAL_CONTRACT_METHODS.length > 0, 'линия LOCAL_CONTRACT_METHODS пуста');
  assert.ok(
    Object.keys(CONTRACT_HANDLER_ALIASES).length > 0,
    'линия CONTRACT_HANDLER_ALIASES пуста',
  );
  assert.ok(SELF_CHECK_CASES.length > 0, 'таблица SELF_CHECK_CASES пуста');
  assert.ok(SELF_CHECK_BASELINE.length > 0, 'линия SELF_CHECK_BASELINE пуста');
}

/**
 * Позитивы-мета сторожа: их исполнение в самом файле ловится шаблоном по
 * тексту `SELF_FILE`. Снятие счётчика, проверки в цикле самопроверки или
 * самого `it` (либо его якоря в первом `it`) краснит прогон.
 */
const GUARD_POSITIVE_CHECKS: readonly PositiveCheck[] = [
  {
    name: 'счётчик проверок: объявлен',
    pattern: /let selfCheckAssertions\s*=\s*0;/,
    reason: 'счётчик проверок снят',
  },
  {
    name: 'счётчик проверок: Proxy считает вызовы',
    pattern: /const assert: typeof nodeAssert = new Proxy\(nodeAssert,\s*\{/,
    reason: 'Proxy-счётчик проверок заменён обычным assert',
  },
  {
    name: 'счётчик проверок: инкремент на каждом вызове',
    pattern: /selfCheckAssertions \+= 1;/,
    reason: 'счётчик проверок не увеличивается',
  },
  {
    name: 'проверка счётчика: before до run в цикле',
    pattern:
      /for \(const probe of SELF_CHECK_CASES\) \{\s*const before = selfCheckAssertions;\s*try \{\s*probe\.run\(\);/,
    reason: 'снимок счётчика до run() в цикле самопроверки снят',
  },
  {
    name: 'проверка счётчика: вызов и проверка в цикле',
    pattern:
      /const assertionViolations = assertionCountViolations\(\s*probe\.name,\s*before,\s*selfCheckAssertions,?\s*\);\s*assert\.deepEqual\(assertionViolations, \[\], assertionViolations\.join\('\\n'\)\);/,
    reason: 'проверка числа проверок в цикле самопроверки снята или изменена',
  },
  {
    name: 'самопроверка: ошибка кейса не глотается',
    pattern: /catch \(error\) \{\s*assert\.fail\(/,
    reason: 'ошибка кейса самопроверки не превращается в красный через assert.fail',
  },
  {
    name: 'позитивы сторожа: it удерживается',
    pattern:
      /it\(\s*'позитивы сторожа: проверки реально исполняются в файле',\s*\(\)\s*=>\s*\{\s*assert\.equal\(\s*path\.resolve\(SELF_FILE\),\s*path\.resolve\(fileURLToPath\(import\.meta\.url\)\),\s*'SELF_FILE указывает не на сам файл сторожа',?\s*\);\s*assert\.deepEqual\(\s*caseLineViolations\(\s*'GUARD_POSITIVE_BASELINE',\s*GUARD_POSITIVE_BASELINE,\s*GUARD_POSITIVE_CHECKS,?\s*\),\s*\[\],\s*'линия позитивов сторожа разошлась с таблицей',?\s*\);\s*assert\.deepEqual\(\s*positiveCheckViolations\(\s*GUARD_POSITIVE_CHECKS,\s*fs\.readFileSync\(SELF_FILE,\s*'utf8'\),?\s*\),\s*\[\],\s*'позитив сторожа не исполняется в его файле',?\s*\);\s*\}\);/,
    reason: 'it проверки позитивов-мета снят или его вызовы изменены',
  },
  {
    name: 'позитивы сторожа: якорь в первом it на месте',
    pattern:
      /it\(\s*'линии включения по данным и самопроверка не пусты',\s*\(\)\s*=>\s*\{\s*assert\.equal\(\s*path\.resolve\(SELF_FILE\),\s*path\.resolve\(fileURLToPath\(import\.meta\.url\)\),\s*'SELF_FILE указывает не на сам файл сторожа',?\s*\);\s*assert\.deepEqual\(\s*caseLineViolations\(\s*'GUARD_POSITIVE_BASELINE',\s*GUARD_POSITIVE_BASELINE,\s*GUARD_POSITIVE_CHECKS,?\s*\),\s*\[\],\s*'якорь: линия позитивов сторожа разошлась с таблицей',?\s*\);\s*assert\.deepEqual\(\s*positiveCheckViolations\(\s*GUARD_POSITIVE_CHECKS,\s*fs\.readFileSync\(SELF_FILE,\s*'utf8'\),?\s*\),\s*\[\],\s*'якорь: позитив сторожа не исполняется в его файле',?\s*\);\s*assertNonEmptyLines\(\);\s*\}\);/,
    reason: 'первый it с якорной сверкой позитивов-мета снят или изменён',
  },
  {
    name: 'линии включения: assertNonEmptyLines проверяет все четыре линии',
    pattern:
      /function assertNonEmptyLines\(\): void \{\s*assert\.ok\(LOCAL_CONTRACT_METHODS\.length > 0, 'линия LOCAL_CONTRACT_METHODS пуста'\);\s*assert\.ok\(\s*Object\.keys\(CONTRACT_HANDLER_ALIASES\)\.length > 0,\s*'линия CONTRACT_HANDLER_ALIASES пуста',?\s*\);\s*assert\.ok\(SELF_CHECK_CASES\.length > 0, 'таблица SELF_CHECK_CASES пуста'\);\s*assert\.ok\(SELF_CHECK_BASELINE\.length > 0, 'линия SELF_CHECK_BASELINE пуста'\);\s*\}/,
    reason: 'проверка непустоты линий включения ослаблена или снята',
  },
  {
    name: 'якорь: линия имён кейсов самопроверки удерживается',
    pattern:
      /it\(\s*'линия имён кейсов самопроверки совпадает с таблицей \(двусторонняя\)',\s*\(\)\s*=>\s*\{\s*assert\.equal\(\s*SELF_CHECK_BASELINE\.length,\s*SELF_CHECK_CASES\.length,\s*'линия SELF_CHECK_BASELINE покрывает таблицу кейсов один к одному',?\s*\);\s*const found = caseLineViolations\('SELF_CHECK_BASELINE', SELF_CHECK_BASELINE, SELF_CHECK_CASES\);\s*assert\.deepEqual\(found, \[\], `линия кейсов самопроверки нарушена:\\n\$\{found\.join\('\\n'\)\}`\);\s*\}\);/,
    reason: 'it двусторонней сверки линии имён кейсов снят или его ассерты изменены',
  },
  {
    name: 'якорь: контракт EtnApi, preload и обработчики согласованы',
    pattern:
      /it\(\s*'контракт EtnApi, preload и обработчики IPC согласованы',\s*\(\)\s*=>\s*\{\s*const contract = extractContractMethods\(fs\.readFileSync\(CONTRACT_TS, 'utf8'\)\);\s*const preload = extractPreloadMethods\(fs\.readFileSync\(PRELOAD_TS, 'utf8'\)\);\s*const handlers = extractHandlerKeys\(fs\.readFileSync\(HANDLERS_TS, 'utf8'\)\);\s*const invokes = extractPreloadInvokeKeys\(fs\.readFileSync\(PRELOAD_TS, 'utf8'\)\);\s*assert\.ok\(contract\.length > 100, `методы контракта не разобраны: \$\{contract\.length\}`\);\s*assert\.ok\(handlers\.length > 100, `обработчики не разобраны: \$\{handlers\.length\}`\);\s*assert\.ok\(invokes\.length > 100, `ключи invoke не разобраны: \$\{invokes\.length\}`\);\s*const violations = ipcParityViolations\(\{\s*contract,\s*preload,\s*handlers,\s*invokes,\s*localMethods: LOCAL_CONTRACT_METHODS,\s*aliases: CONTRACT_HANDLER_ALIASES,?\s*\}\);\s*assert\.equal\(violations\.length, 0, violations\.join\('\\n'\)\);\s*\}\);/,
    reason: 'it паритета слоёв IPC снят или его ассерты изменены',
  },
  {
    name: 'якорь: клиентские REST-вызовы идут только на живые маршруты сервера',
    pattern:
      /it\(\s*'клиентские REST-вызовы идут только на живые маршруты сервера',\s*\(\)\s*=>\s*\{\s*const serverFiles = \[\s*SERVER_HTTP_TS,\s*\.\.\.fs\s*\.readdirSync\(SERVER_ROUTES_DIR\)\s*\.filter\(\(name\) => name\.endsWith\('\.ts'\)\)\s*\.map\(\(name\) => path\.join\(SERVER_ROUTES_DIR, name\)\),?\s*\];\s*const routes: ServerRoute\[\] = \[\];\s*for \(const file of serverFiles\) \{\s*for \(const route of extractServerRoutes\(fs\.readFileSync\(file, 'utf8'\)\)\) \{\s*routes\.push\(\{ \.\.\.route, file: path\.relative\(REPO_ROOT, file\) \}\);\s*\}\s*\}\s*const liveRoutes = routes\.filter\(\(route\) => !route\.dead\);\s*const deadRoutes = routes\.filter\(\(route\) => route\.dead\);\s*assert\.ok\(liveRoutes\.length > 100, `серверные маршруты не разобраны: \$\{liveRoutes\.length\}`\);\s*const calls = extractRestCalls\(fs\.readFileSync\(REST_CLIENT_TS, 'utf8'\)\);\s*assert\.ok\(calls\.length > 100, `клиентские REST-вызовы не разобраны: \$\{calls\.length\}`\);\s*const violations = clientRouteViolations\(calls, liveRoutes, deadRoutes\);\s*assert\.equal\(violations\.length, 0, violations\.join\('\\n'\)\);\s*\}\);/,
    reason: 'it проверки клиентских REST-вызовов снят или его ассерты изменены',
  },
  {
    name: 'якорь: пустота линий проверяется вызовом',
    pattern: /^\s{4}assertNonEmptyLines\(\);/m,
    reason: 'вызов проверки пустоты линий из первого it снят',
  },
];

const GUARD_POSITIVE_BASELINE: readonly string[] = [
  'счётчик проверок: объявлен',
  'счётчик проверок: Proxy считает вызовы',
  'счётчик проверок: инкремент на каждом вызове',
  'проверка счётчика: before до run в цикле',
  'проверка счётчика: вызов и проверка в цикле',
  'самопроверка: ошибка кейса не глотается',
  'позитивы сторожа: it удерживается',
  'позитивы сторожа: якорь в первом it на месте',
  'линии включения: assertNonEmptyLines проверяет все четыре линии',
  'якорь: линия имён кейсов самопроверки удерживается',
  'якорь: контракт EtnApi, preload и обработчики согласованы',
  'якорь: клиентские REST-вызовы идут только на живые маршруты сервера',
  'якорь: пустота линий проверяется вызовом',
];

describe('сторож: клиентский IPC не ведёт на мёртвые маршруты (98f4a38b)', () => {
  it('линии включения по данным и самопроверка не пусты', () => {
    assert.equal(
      path.resolve(SELF_FILE),
      path.resolve(fileURLToPath(import.meta.url)),
      'SELF_FILE указывает не на сам файл сторожа',
    );
    assert.deepEqual(
      caseLineViolations('GUARD_POSITIVE_BASELINE', GUARD_POSITIVE_BASELINE, GUARD_POSITIVE_CHECKS),
      [],
      'якорь: линия позитивов сторожа разошлась с таблицей',
    );
    assert.deepEqual(
      positiveCheckViolations(GUARD_POSITIVE_CHECKS, fs.readFileSync(SELF_FILE, 'utf8')),
      [],
      'якорь: позитив сторожа не исполняется в его файле',
    );
    assertNonEmptyLines();
  });

  it('самопроверка логики сторожа', () => {
    for (const probe of SELF_CHECK_CASES) {
      const before = selfCheckAssertions;
      try {
        probe.run();
      } catch (error) {
        assert.fail(`кейс самопроверки «${probe.name}»: ${(error as Error).message}`);
      }
      const assertionViolations = assertionCountViolations(probe.name, before, selfCheckAssertions);
      assert.deepEqual(assertionViolations, [], assertionViolations.join('\n'));
    }
  });

  it('линия имён кейсов самопроверки совпадает с таблицей (двусторонняя)', () => {
    assert.equal(
      SELF_CHECK_BASELINE.length,
      SELF_CHECK_CASES.length,
      'линия SELF_CHECK_BASELINE покрывает таблицу кейсов один к одному',
    );
    const found = caseLineViolations('SELF_CHECK_BASELINE', SELF_CHECK_BASELINE, SELF_CHECK_CASES);
    assert.deepEqual(found, [], `линия кейсов самопроверки нарушена:\n${found.join('\n')}`);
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

  it('позитивы сторожа: проверки реально исполняются в файле', () => {
    assert.equal(
      path.resolve(SELF_FILE),
      path.resolve(fileURLToPath(import.meta.url)),
      'SELF_FILE указывает не на сам файл сторожа',
    );
    assert.deepEqual(
      caseLineViolations('GUARD_POSITIVE_BASELINE', GUARD_POSITIVE_BASELINE, GUARD_POSITIVE_CHECKS),
      [],
      'линия позитивов сторожа разошлась с таблицей',
    );
    assert.deepEqual(
      positiveCheckViolations(GUARD_POSITIVE_CHECKS, fs.readFileSync(SELF_FILE, 'utf8')),
      [],
      'позитив сторожа не исполняется в его файле',
    );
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
const SELF_SOURCE_SKELETON_HASH = '09bf43f015ddeaa8';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'линии включения по данным и самопроверка не пусты', hash: 'ac167cd371a99d2b' },
  { name: 'самопроверка логики сторожа', hash: '194017f23fcd5ebf' },
  { name: 'линия имён кейсов самопроверки совпадает с таблицей (двусторонняя)', hash: 'e2bd1ca42f46e233' },
  { name: 'контракт EtnApi, preload и обработчики IPC согласованы', hash: 'f0287e222208d2d4' },
  { name: 'клиентские REST-вызовы идут только на живые маршруты сервера', hash: '76786c730a410d40' },
  { name: 'позитивы сторожа: проверки реально исполняются в файле', hash: '50e1cfe0c5dcb594' },
  { name: 'якорь самопроверки: тексты it не сокращены (прямой)', hash: 'a94dbe54e000a51d' },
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
    assert.equal(
      path.resolve(SELF_FILE),
      path.resolve(fileURLToPath(import.meta.url)),
      'SELF_FILE указывает не на сам файл сторожа',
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
