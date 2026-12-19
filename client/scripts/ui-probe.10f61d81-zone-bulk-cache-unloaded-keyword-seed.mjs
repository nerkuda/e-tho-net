#!/usr/bin/env node
/**
 * Фикстура GUI-стенда смены состава отбора через поля keywords (задача
 * 10f61d81, версия 0.17.2; блокер круга 4 проверки `056b758b`).
 *
 * Обёртка запускает официальную фикстуру замены на недогруженной странице
 * (`ui-probe.10f61d81-zone-bulk-cache-unloaded-seed.mjs`) и добавляет к её
 * сюжету два отбора мысли фокуса, отдающих ТЕ ЖЕ 120 строк:
 *
 *  • `ZB cache keyword view` — AST-определение `version: 1` с листом
 *    `{ entity: { kind: 'keywords', scope: ['title'] }, operator: 'matches',
 *    value: 'cache member' }` — текущий формат конструктора отбора;
 *  • `ZB cache keyword flat view` — легаси-плоское определение
 *    `{ keywords: 'cache member', keyword_scope: ['title'] }` — контроль.
 *
 * Сценарии меняют ЗАГОЛОВКИ: первая мысль второй (недогруженной) страницы
 * выводится из отбора, внешняя вводится — `total` остаётся 120, первая
 * страница не меняется. AST-проба ловит сломанный детектор keywords в
 * определении отбора; плоская — контроль, что старое событие сброса работает.
 *
 * Идемпотентна: отборы ищутся по точным именам, повторный запуск дублей не
 * создаёт. Работает только в каталоге `.tmp/`.
 *
 * Использование:
 *   node client/scripts/ui-probe.10f61d81-zone-bulk-cache-unloaded-keyword-seed.mjs \
 *     --data-dir <dir> --network-id <uuid> --center-id <uuid> \
 *     --api http://127.0.0.1:4417/api/v1 --api-key etn_… [--mode small]
 *
 * Печатает JSON официальной фикстуры плюс
 * { cacheKeywordViewName, cacheKeywordViewId, cacheKeywordFlatViewName,
 *   cacheKeywordFlatViewId }.
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const args = process.argv.slice(2);

const BASE_SEED = path.resolve(
  import.meta.dirname,
  'ui-probe.10f61d81-zone-bulk-cache-unloaded-seed.mjs',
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

const AST_VIEW_NAME = 'ZB cache keyword view';
const FLAT_VIEW_NAME = 'ZB cache keyword flat view';
/** Текущий формат конструктора отбора: AST-лист keywords по заголовку. */
const AST_DEFINITION = JSON.stringify({
  version: 1,
  filter: {
    entity: { kind: 'keywords', scope: ['title'] },
    operator: 'matches',
    value: 'cache member',
  },
});
/** Легаси-плоский формат: контроль, что событие сброса работает по-старому. */
const FLAT_DEFINITION = JSON.stringify({
  keywords: 'cache member',
  keyword_scope: ['title'],
});

/** Отбор мысли фокуса по имени: создаёт или доводит определение. */
async function ensureView(name, definition) {
  const page = await rest('GET', `/networks/${networkId}/thoughts/${centerId}/views`);
  const views = Array.isArray(page) ? page : (page.items ?? []);
  const found = views.find((entry) => entry.name === name);
  if (found === undefined) {
    return rest('POST', `/networks/${networkId}/thoughts/${centerId}/views`, { name, definition });
  }
  if (found.definition !== definition) {
    await rest('PATCH', `/networks/${networkId}/thoughts/${centerId}/views/${found.id}`, {
      definition,
    });
  }
  return found;
}

const astView = await ensureView(AST_VIEW_NAME, AST_DEFINITION);
const flatView = await ensureView(FLAT_VIEW_NAME, FLAT_DEFINITION);

// Первая строка второй (недогруженной) страницы keyword-отбора: сценарии
// переименовывают её, выводя из отбора.
const page2 = await rest(
  'POST',
  `/networks/${networkId}/thoughts/${centerId}/views/${encodeURIComponent(AST_VIEW_NAME)}/run`,
  { limit: 100, offset: 100 },
);
const page2Rows = Array.isArray(page2) ? page2 : (page2.items ?? page2.data ?? []);
if (!Array.isArray(page2Rows) || page2Rows.length === 0) {
  throw new Error(
    `вторая страница keyword-отбора пуста: ${JSON.stringify(page2).slice(0, 300)}`,
  );
}

process.stdout.write(
  `${JSON.stringify({
    ...base,
    networkId,
    thoughtId: centerId,
    cacheKeywordViewName: AST_VIEW_NAME,
    cacheKeywordViewId: astView.id,
    cacheKeywordFlatViewName: FLAT_VIEW_NAME,
    cacheKeywordFlatViewId: flatView.id,
    keywordPage2MemberId: page2Rows[0].id,
  })}\n`,
);
