#!/usr/bin/env node
/**
 * Фикстура GUI-стенда ВНЕШНЕГО link-события на недогруженной странице зоны
 * потомков (задача 10f61d81, версия 0.17.2; микрокруг 6 проверки `6e82535e`).
 *
 * Обёртка запускает фикстуру атомарной замены
 * (`ui-probe.10f61d81-zone-bulk-cache-neighbors-seed.mjs`: 120 потомков фокуса)
 * и переводит замену на путь ВНЕШНЕГО клиента: набор фокуса раскладывается на
 * два свойства-связи, чтобы замена одного ребра была ОДНИМ set-запросом без
 * массива из 120 id:
 *
 *  • структурное свойство «Потомки» (`out`, миграция 039) — 119 потомков,
 *    кроме выбранного `neighborRemovedId`;
 *  • типизированное свойство «зависит от» (`out`) — ровно один потомок
 *    `neighborRemovedId` (последний по created, за первой порцией зоны).
 *    Стенд засевает свежую сеть, где этого свойства нет, — фикстура создаёт
 *    его сама (`POST /properties` с парой имён, как пользовательский тип
 *    связи).
 *
 * Сценарий меняет «зависит от» фокуса на `neighborOutsideId` одним
 * `PUT /thoughts/{id}/properties/зависит от` ИЗ РАННЕРА стенда — это отдельное
 * HTTP-соединение, не путь `window.etn.properties.set` (локальная мутация
 * клиента). Клиент получает пару `link.created`/`link.deleted` по WebSocket —
 * внешнее realtime-событие, и кэш полного состава снимает ветка
 * `zoneBulkComplete.clear()` в `canvas.ts` (`onQueryInvalidated`).
 *
 * `total` остаётся 120, первые страницы зоны не меняются: оба конца замены —
 * за первой порцией (`ZONE_PAGE_SIZE = 50`), поэтому `reconcileZoneTotals`
 * (сверяет только первые порции `focus` и total) сам замену не видит.
 *
 * Идемпотентна: перед базовой фикстурой типизированное свойство очищается
 * (прошлый запуск оставил бы там внешнюю мысль и 121-го потомка), мысли
 * ищутся по точным заголовкам, оба набора нормализуются set-записью. Работает
 * только в каталоге `.tmp/`.
 *
 * Использование:
 *   node client/scripts/ui-probe.10f61d81-zone-bulk-cache-neighbors-external-seed.mjs \
 *     --data-dir <dir> --network-id <uuid> --center-id <uuid> \
 *     --api http://127.0.0.1:4417/api/v1 --api-key etn_…
 *
 * Печатает JSON фикстуры neighbors плюс { neighborTypedProperty,
 * neighborStructuralCount, neighborChildrenTotal }.
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const args = process.argv.slice(2);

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

/** Свойства фикстуры. */
const CHILDREN_PROPERTY = 'Потомки';
const TYPED_PROPERTY = 'зависит от';
const ZONE_FIRST_PAGE = 50;
const BASE_CHILD_COUNT = 119;

/** Все потомки фокуса (полный набор, не первая порция ответа `focus`). */
async function children() {
  const page = await rest(
    'GET',
    `/networks/${networkId}/thoughts/${centerId}/neighbors?dir=children&limit=500&show_trash=false`,
  );
  return Array.isArray(page) ? page : (page.items ?? []);
}

/** Реестр свойств сети стенда: display-имя → запись. */
async function propertyRegistry() {
  const registry = await rest('GET', `/networks/${networkId}/properties`);
  const items = Array.isArray(registry) ? registry : (registry.items ?? []);
  return new Map(items.map((item) => [item.name, item]));
}

// Свойство-связь «зависит от» (out): один POST создаёт и свойство, и парный
// тип связи (единый жизненный цикл, 0.8.1). Имя прямого направления — имя
// строки на карточке фокуса; обратное — чтобы тип не был симметричным.
// `config.show_on_map: true` обязателен: карта по умолчанию рисует только
// структурные связи, и без флага фокус вернул бы 119 потомков вместо 120.
const TYPED_FORWARD = TYPED_PROPERTY;
const TYPED_REVERSE = 'от него зависит';
const typedExisting = (await propertyRegistry()).get(TYPED_PROPERTY);
if (typedExisting === undefined) {
  await rest('POST', `/networks/${networkId}/properties`, {
    name: TYPED_FORWARD,
    value_type: 'link',
    name_forward: TYPED_FORWARD,
    name_reverse: TYPED_REVERSE,
    config: { show_on_map: true },
  });
  if (!(await propertyRegistry()).has(TYPED_PROPERTY)) {
    throw new Error(`свойство «${TYPED_PROPERTY}» не появилось в реестре после POST`);
  }
} else if (typedExisting.config?.show_on_map !== true) {
  // Запуск по каталогу данных, где свойство уже создано без флага: карта его
  // не рисует — включаем показ на карте.
  await rest('PATCH', `/networks/${networkId}/properties/${typedExisting.id}`, {
    config: { ...(typedExisting.config ?? {}), show_on_map: true },
  });
}

// Предочистка типизированного свойства: прошлый запуск оставил там внешнюю
// мысль, а базовая фикстура нормализует только «Потомки» и ждёт ровно 120
// детей фокуса. Пустой набор снимает все рёбра этого свойства.
await rest(
  'PUT',
  `/networks/${networkId}/thoughts/${centerId}/properties/${encodeURIComponent(TYPED_PROPERTY)}`,
  { value: [] },
);

const BASE_SEED = path.resolve(
  import.meta.dirname,
  'ui-probe.10f61d81-zone-bulk-cache-neighbors-seed.mjs',
);
const run = spawnSync(process.execPath, [BASE_SEED, ...args], { encoding: 'utf8' });
if (run.status !== 0) {
  process.stderr.write(run.stderr || `seed exited ${run.status}\n`);
  process.exit(run.status ?? 1);
}
const base = JSON.parse(run.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1));

const removedId = base.neighborRemovedId;
if (typeof removedId !== 'string' || removedId === '') {
  throw new Error('фикстура neighbors не выдала neighborRemovedId');
}

// Текущий набор детей: после neighbors-фикстуры там 120 базовых мыслей.
const before = await children();
const structuralIds = before
  .map((node) => node.id)
  .filter((id) => id !== removedId && id !== base.neighborOutsideId);
if (structuralIds.length !== BASE_CHILD_COUNT) {
  throw new Error(
    `до раскладки у фокуса ${structuralIds.length} потомков без removed, ожидалось ${BASE_CHILD_COUNT}`,
  );
}

// Раскладка: 119 структурных + 1 типизированный. Повторный запуск возвращает
// ту же раскладку (set-записи идемпотентны по составу).
await rest(
  'PUT',
  `/networks/${networkId}/thoughts/${centerId}/properties/${encodeURIComponent(CHILDREN_PROPERTY)}`,
  { value: structuralIds },
);
await rest(
  'PUT',
  `/networks/${networkId}/thoughts/${centerId}/properties/${encodeURIComponent(TYPED_PROPERTY)}`,
  { value: [removedId] },
);

// Контроль раскладки и недогруженности: total 120, removed за первой порцией.
const focus = await rest('POST', `/networks/${networkId}/thoughts/${centerId}/focus`, {});
const focusChildren = Array.isArray(focus.children) ? focus.children : [];
if (focusChildren.length !== ZONE_FIRST_PAGE) {
  throw new Error(
    `фокус отдал ${focusChildren.length} потомков в первой порции, ожидалось ${ZONE_FIRST_PAGE}`,
  );
}
const firstPage = new Set(focusChildren.map((node) => node.id));
if (firstPage.has(removedId)) {
  throw new Error('removed попал в первую порцию зоны — замена была бы видимой');
}
if (firstPage.has(base.neighborOutsideId)) {
  throw new Error('внешняя мысль попала в первую порцию зоны — замена была бы видимой');
}
const after = await children();
if (after.length !== BASE_CHILD_COUNT + 1) {
  throw new Error(
    `после раскладки у фокуса ${after.length} потомков, ожидалось ${BASE_CHILD_COUNT + 1}`,
  );
}

process.stdout.write(
  `${JSON.stringify({
    ...base,
    neighborTypedProperty: TYPED_PROPERTY,
    // Готовый сегмент пути: в имени свойства есть пробел, сценарий не должен
    // зависеть от того, как fetch кодирует недопустимые символы URL.
    neighborTypedPropertyPath: encodeURIComponent(TYPED_PROPERTY),
    neighborStructuralCount: structuralIds.length,
    neighborChildrenTotal: after.length,
  })}\n`,
);
