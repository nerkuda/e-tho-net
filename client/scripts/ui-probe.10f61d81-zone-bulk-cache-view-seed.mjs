#!/usr/bin/env node
/**
 * Фикстура GUI-стенда смены СОСТАВА отбора при неизменном `total` (задача
 * 10f61d81, версия 0.17.2; блокер 1 круга 2 проверки `b11a32cf`).
 *
 * Обёртка запускает штатную small-фикстуру задачи (`--mode small`, если режим
 * не задан) и добавляет к её зонам собственный сюжет:
 *
 *  • тип `ZB cache type` и четыре его мысли (`ZB 10f61d81 cache member 1..4`);
 *  • «внешняя» мысль `ZB 10f61d81 cache outside` — без типа;
 *  • внетиповой отбор мысли фокуса `ZB cache type view` с AST
 *    `type eq <typeId>`: ровно четыре мысли типа.
 *
 * Сценарий после «Добавить все» (кэш полного состава, пункт погашен) снаружи
 * выводит из типа первую мысль и вводит в тип внешнюю: состав отбора
 * пересобирается при том же `total = 4` и неизменной окрестности фокуса. Это
 * ровно путь, на котором кэш ошибочно переживал смену состава.
 *
 * Идемпотентен: тип, мысли и отбор ищутся по точным именам/заголовкам,
 * повторный запуск дублей не создаёт. Работает только в каталоге `.tmp/`.
 *
 * Использование:
 *   node client/scripts/ui-probe.10f61d81-zone-bulk-cache-view-seed.mjs \
 *     --data-dir <dir> --network-id <uuid> --center-id <uuid> \
 *     --api http://127.0.0.1:4417/api/v1 --api-key etn_… [--mode small]
 *
 * Печатает JSON: исходные числа зон small-фикстуры плюс
 * { cacheTypeId, cacheViewName, cacheViewId, cacheMember1..4, cacheOutsideId }.
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const args = process.argv.slice(2);
// Сюжет рассчитан на small-зону (3 родителя, 4 потомка); режим не задан —
// фикстура сама ставит small, чтобы стенд запускался одной командой.
if (!args.includes('--mode')) args.push('--mode', 'small');

const SEED = path.resolve(
  import.meta.dirname,
  'ui-probe.10f61d81-zone-bulk-seed.mjs',
);
const run = spawnSync(process.execPath, [SEED, ...args], { encoding: 'utf8' });
if (run.status !== 0) {
  process.stderr.write(run.stderr || `seed exited ${run.status}\n`);
  process.exit(run.status ?? 1);
}
const seedJson = JSON.parse(run.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1));

/** Значение аргумента `--name`. */
function readArg(name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

const api = readArg('--api').replace(/\/$/, '');
const apiKey = readArg('--api-key');
const networkId = readArg('--network-id');
const centerId = readArg('--center-id');
const headers = { authorization: `Bearer ${apiKey}` };

/** REST-вызов стенда: разворачивает конверт `{ data }`. */
async function rest(method, apiPath, body) {
  const requestHeaders = { ...headers };
  if (body !== undefined) requestHeaders['content-type'] = 'application/json';
  const res = await fetch(`${api}${apiPath}`, {
    method,
    headers: requestHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // не-JSON — оставим строкой для диагностики
  }
  if (!res.ok) {
    throw new Error(`REST ${method} ${apiPath}: HTTP ${res.status} ${text.slice(0, 300)}`);
  }
  return parsed !== null && typeof parsed === 'object' && 'data' in parsed ? parsed.data : parsed;
}

const TYPE_NAME = 'ZB cache type';
const MEMBER_TITLE = (index) => `ZB 10f61d81 cache member ${index}`;
const OUTSIDE_TITLE = 'ZB 10f61d81 cache outside';
const VIEW_NAME = 'ZB cache type view';

/** Тип сюжета: ищем по точному имени, создаём под корневым типом сети. */
const typeList = await rest('GET', `/networks/${networkId}/thought-types`);
const types = Array.isArray(typeList) ? typeList : (typeList.items ?? []);
let type = types.find((entry) => entry.name === TYPE_NAME);
if (type === undefined) {
  const root = types.find((entry) => entry.is_root === true);
  type = await rest('POST', `/networks/${networkId}/thought-types`, {
    name: TYPE_NAME,
    parent_id: root === undefined ? null : root.id,
  });
}

/** Мысль сюжета по точному заголовку; создаётся, если её нет. */
async function ensureThought(title) {
  const page = await rest('POST', `/networks/${networkId}/thoughts/query`, {
    limit: 100,
    offset: 0,
    keywords: title,
  });
  const items = Array.isArray(page) ? page : (page.items ?? []);
  const picked = items.find((item) => item.title === title);
  if (picked !== undefined) return picked;
  return rest('POST', `/networks/${networkId}/thoughts`, { title });
}

// Четыре мысли входят в отбор; первая — та, что сценарий выводит из типа.
const members = [];
for (let index = 1; index <= 4; index += 1) {
  const thought = await ensureThought(MEMBER_TITLE(index));
  if (thought.type_id !== type.id) {
    await rest('PATCH', `/networks/${networkId}/thoughts/${thought.id}`, { type_id: type.id });
  }
  members.push(thought.id);
}

// Внешняя мысль — без типа: сценарий вводит её в тип, состав отбора меняется.
const outside = await ensureThought(OUTSIDE_TITLE);
if (outside.type_id !== null) {
  await rest('PATCH', `/networks/${networkId}/thoughts/${outside.id}`, { type_id: null });
}

// Отбор по типу: AST-лист `type eq <typeId>` — тот же счётчик, что у кэша.
const definition = JSON.stringify({
  version: 1,
  filter: { entity: { kind: 'type' }, operator: 'eq', value: type.id },
});
const viewsPage = await rest('GET', `/networks/${networkId}/thoughts/${centerId}/views`);
const views = Array.isArray(viewsPage) ? viewsPage : (viewsPage.items ?? []);
let view = views.find((entry) => entry.name === VIEW_NAME);
if (view === undefined) {
  view = await rest('POST', `/networks/${networkId}/thoughts/${centerId}/views`, {
    name: VIEW_NAME,
    definition,
  });
} else if (view.definition !== definition) {
  await rest('PATCH', `/networks/${networkId}/thoughts/${centerId}/views/${view.id}`, {
    definition,
  });
}

process.stdout.write(
  `${JSON.stringify({
    ...seedJson,
    networkId,
    thoughtId: centerId,
    cacheTypeId: type.id,
    cacheViewName: VIEW_NAME,
    cacheViewId: view.id,
    cacheMember1: members[0],
    cacheMember2: members[1],
    cacheMember3: members[2],
    cacheMember4: members[3],
    cacheOutsideId: outside.id,
  })}\n`,
);
