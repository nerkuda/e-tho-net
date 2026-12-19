#!/usr/bin/env node
/**
 * Фикстура GUI-стенда замены мысли на НЕДОГРУЖЕННОЙ странице отбора (задача
 * 10f61d81, версия 0.17.2; блокер круга 3 проверки `b9752fca`).
 *
 * Обёртка запускает штатную фикстуру смены состава отбора
 * (`ui-probe.10f61d81-zone-bulk-cache-view-seed.mjs`; режим `small`, если не
 * задан) и расширяет её сюжет до полного состава в 120 строк:
 *
 *  • мысли `ZB 10f61d81 cache member 5..120` получают тип `ZB cache type`;
 *  • отбор `ZB cache type view` (`type eq <typeId>`) отдаёт 120 строк —
 *    первая страница прогона (100) загружена, вторая (20) остаётся
 *    недогруженной;
 *  • `cachePage2MemberId` — первая мысль второй страницы: сценарий выводит её
 *    из типа, а внешнюю (`cacheOutsideId`) вводит в тип. `total` остаётся 120,
 *    первая страница не меняется — ровно путь, на котором фоновый прогон не
 *    доходит до `onViewResultUpdated`, и кэш полного состава переживал смену
 *    состава (блокер круга 3).
 *
 * Идемпотентен: мысли ищутся по точным заголовкам, повторный запуск дублей не
 * создаёт. Работает только в каталоге `.tmp/`.
 *
 * Использование:
 *   node client/scripts/ui-probe.10f61d81-zone-bulk-cache-unloaded-seed.mjs \
 *     --data-dir <dir> --network-id <uuid> --center-id <uuid> \
 *     --api http://127.0.0.1:4417/api/v1 --api-key etn_… [--mode small]
 *
 * Печатает JSON исходной фикстуры плюс { cachePage2MemberId }.
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const args = process.argv.slice(2);
// Сюжет рассчитан на small-зону; режим не задан — ставим small, чтобы стенд
// запускался одной командой.
if (!args.includes('--mode')) args.push('--mode', 'small');

const BASE_SEED = path.resolve(
  import.meta.dirname,
  'ui-probe.10f61d81-zone-bulk-cache-view-seed.mjs',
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

const MEMBER_TITLE = (index) => `ZB 10f61d81 cache member ${index}`;
const MEMBER_COUNT = 120;

// Все уже существующие мысли стенда — карта «точный заголовок → мысль».
const existing = new Map();
for (let offset = 0; offset < 2000; offset += 100) {
  const page = await rest(
    'POST',
    `/networks/${networkId}/thoughts/query`,
    { limit: 100, offset },
  );
  const items = Array.isArray(page) ? page : (page.items ?? []);
  for (const item of items) existing.set(item.title, item);
  if (items.length < 100) break;
}

for (let index = 5; index <= MEMBER_COUNT; index += 1) {
  const title = MEMBER_TITLE(index);
  let thought = existing.get(title);
  if (thought === undefined) {
    thought = await rest('POST', `/networks/${networkId}/thoughts`, { title });
    existing.set(title, thought);
  }
  if (thought.type_id !== base.cacheTypeId) {
    await rest('PATCH', `/networks/${networkId}/thoughts/${thought.id}`, {
      type_id: base.cacheTypeId,
    });
  }
}

// Первая строка второй страницы отбора: сценарий выведет её из типа.
const page2 = await rest(
  'POST',
  `/networks/${networkId}/thoughts/${centerId}/views/${encodeURIComponent(base.cacheViewName)}/run`,
  { limit: 100, offset: 100 },
);
const rows = Array.isArray(page2) ? page2 : (page2.items ?? page2.data ?? []);
if (!Array.isArray(rows) || rows.length === 0) {
  throw new Error(`вторая страница отбора пуста: ${JSON.stringify(page2).slice(0, 300)}`);
}

process.stdout.write(
  `${JSON.stringify({
    ...base,
    networkId,
    thoughtId: centerId,
    cachePage2MemberId: rows[0].id,
  })}\n`,
);
