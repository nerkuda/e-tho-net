#!/usr/bin/env node
/**
 * Фикстура GUI-стенда атомарной замены связи на НЕДОГРУЖЕННОЙ странице зоны
 * потомков (задача 10f61d81, версия 0.17.2; обязательная проба круга 5
 * проверки `056b758b`).
 *
 * Обёртка запускает официальную фикстуру большой зоны
 * (`ui-probe.10f61d81-zone-bulk-seed.mjs --mode large`: 120 потомков фокуса) и
 * готовит атомарную замену состава ОДНИМ `PUT` свойства-связи «Потомки»
 * (структурное свойство `out`, миграция 039):
 *
 *  • нормализует набор потомков до 120 базовых мыслей фикстуры large —
 *    повторный запуск после замены не копит состояние;
 *  • читает ответ `focus` как клиент и выбирает потомка, которого НЕТ в первой
 *    порции зоны (`ZONE_PAGE_SIZE = 50`): сценарий заменит его на внешнюю
 *    мысль, не меняя `total` и первые страницы;
 *  • создаёт внешнюю мысль без связи;
 *  • печатает `neighborReplaceIds` — новый набор (119 прежних + внешняя,
 *    сценарий отправляет его одним PUT), `neighborRemovedId` — выведенный
 *    потомок, `neighborOutsideId` — введённая мысль.
 *
 * Сюжет проверяет событийный сброс кэша на замене ребра за недогруженной
 * страницей. `reconcileZoneTotals`/`zoneNeighbourhoodSignatureOf` сверяют
 * ТОЛЬКО первые порции ответа `focus` (`ZONE_PAGE_SIZE = 50`) и `total`:
 * замена ребра за префиксом при неизменном `total` сигнатуру не меняет, и сам
 * по себе пересчёт кэш не снимает. Снимает его ветка `zoneBulkComplete.clear()`
 * в `canvas.ts` (`onQueryInvalidated`) по link-событию — она приходит и на
 * смену связи, поэтому меню снова открывает оба пункта. Если пункт остался
 * погашен — событийный сброс не сработал (это и ловит сценарий).
 *
 * Идемпотентна: мысли ищутся по точным заголовкам, набор потомков
 * нормализуется set-записью свойства. Работает только в каталоге `.tmp/`.
 *
 * Использование:
 *   node client/scripts/ui-probe.10f61d81-zone-bulk-cache-neighbors-seed.mjs \
 *     --data-dir <dir> --network-id <uuid> --center-id <uuid> \
 *     --api http://127.0.0.1:4417/api/v1 --api-key etn_…
 *
 * Печатает JSON официальной фикстуры плюс
 * { neighborReplaceIds, neighborReplaceCount, neighborRemovedId,
 *   neighborOutsideId }.
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const args = process.argv.slice(2);
// Сюжету нужна большая зона: 120 потомков (> ZONE_PAGE_SIZE = 50).
if (!args.includes('--mode')) args.push('--mode', 'large');

const BASE_SEED = path.resolve(
  import.meta.dirname,
  'ui-probe.10f61d81-zone-bulk-seed.mjs',
);
const run = spawnSync(process.execPath, [BASE_SEED, ...args], { encoding: 'utf8' });
if (run.status !== 0) {
  process.stderr.write(run.stderr || `seed exited ${run.status}\n`);
  process.exit(run.status ?? 1);
}
const base = JSON.parse(run.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1));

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

/** Заголовки 120 базовых потомков фикстуры large (создаёт базовая фикстура). */
const CHILD_TITLES = Array.from(
  { length: 120 },
  (_, index) => `ZB 10f61d81 большой потомок ${index + 1}`,
);
const OUTSIDE_TITLE = 'ZB 10f61d81 cache outside neighbor';
/** Имя структурного свойства-связи `out` (миграция 039). */
const CHILDREN_PROPERTY = 'Потомки';
/** Первая порция зоны: её id не меняются — замена идёт за префиксом. */
const ZONE_FIRST_PAGE = 50;

/** Мысли по словам заголовка — карта «точный заголовок → мысль» (порции 100). */
async function findByKeywords(keywords) {
  const found = new Map();
  for (let offset = 0; offset < 2000; offset += 100) {
    const page = await rest('POST', `/networks/${networkId}/thoughts/query`, {
      keywords,
      limit: 100,
      offset,
    });
    const items = Array.isArray(page) ? page : (page.items ?? []);
    for (const item of items) found.set(item.title, item);
    if (items.length < 100) break;
  }
  return found;
}

const childrenByTitle = await findByKeywords('большой потомок');
const childIds = CHILD_TITLES.map((title) => {
  const found = childrenByTitle.get(title);
  if (found === undefined) {
    throw new Error(
      `в фикстуре large нет потомка «${title}» (найдено ${childrenByTitle.size}: ` +
        `${[...childrenByTitle.keys()].slice(0, 5).join(' | ')})`,
    );
  }
  return found.id;
});

// Нормализация набора: один PUT структурного свойства «Потомки» (set-запись).
// Повторный запуск после замены возвращает базовые 120 мыслей.
await rest(
  'PUT',
  `/networks/${networkId}/thoughts/${centerId}/properties/${encodeURIComponent(CHILDREN_PROPERTY)}`,
  { value: childIds },
);

const outsideByTitle = await findByKeywords('cache outside neighbor');
let outside = outsideByTitle.get(OUTSIDE_TITLE);
if (outside === undefined) {
  outside = await rest('POST', `/networks/${networkId}/thoughts`, { title: OUTSIDE_TITLE });
}

// Ответ `focus` как у клиента: первая порция зоны (`ZONE_FIRST_PAGE`), её id
// не меняются; полный набор — `neighbors` (фокус отдаёт только первую порцию).
const focus = await rest('POST', `/networks/${networkId}/thoughts/${centerId}/focus`, {});
const focusChildren = Array.isArray(focus.children) ? focus.children : [];
if (focusChildren.length !== ZONE_FIRST_PAGE) {
  throw new Error(
    `фокус отдал ${focusChildren.length} потомков в первой порции, ожидалось ${ZONE_FIRST_PAGE}`,
  );
}
const firstPage = new Set(focusChildren.map((node) => node.id));
const neighbors = await rest(
  'GET',
  `/networks/${networkId}/thoughts/${centerId}/neighbors?dir=children&limit=500&show_trash=false`,
);
const allChildren = Array.isArray(neighbors) ? neighbors : (neighbors.items ?? []);
if (allChildren.length !== CHILD_TITLES.length) {
  throw new Error(
    `после нормализации у фокуса ${allChildren.length} потомков, ожидалось ${CHILD_TITLES.length}`,
  );
}
const removed = [...allChildren].reverse().find((node) => !firstPage.has(node.id));
if (removed === undefined) {
  throw new Error('не найден потомок за первой порцией зоны — замена была бы видимой');
}
const replaceIds = allChildren
  .map((node) => node.id)
  .filter((id) => id !== removed.id)
  .concat(outside.id);
if (replaceIds.length !== allChildren.length) {
  throw new Error(
    `набор замены ${replaceIds.length}, ожидалось ${allChildren.length} (119 прежних + внешняя)`,
  );
}

process.stdout.write(
  `${JSON.stringify({
    ...base,
    networkId,
    thoughtId: centerId,
    neighborReplaceIds: replaceIds,
    // Стенд передаёт в сценарий только строки/числа (массивы отбрасывает),
    // поэтому набор едет JSON-строкой: сценарий разбирает её в eval-шаге.
    neighborReplaceIdsJson: JSON.stringify(replaceIds),
    neighborReplaceCount: replaceIds.length,
    neighborRemovedId: removed.id,
    neighborOutsideId: outside.id,
  })}\n`,
);
