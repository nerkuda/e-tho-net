#!/usr/bin/env node
/**
 * Фикстура GUI-стенда ошибки a6cb4910 «Облачка под панелью выделенных
 * недоступны: при открытии панели граф не смещается».
 *
 * Стенд `ui-probe-stand.mjs` засеивает сеть, HOME и одну центральную мысль.
 * Этот скрипт строит вокруг HOME плотную окрестность, чтобы облачка занимали
 * ЛЕВЫЙ край зон (и верхний — в горизонтальном доке редактора): при открытой
 * панели выделения они обязаны оказаться вне её полосы, а на дофиксовом коде
 * остаются под ней.
 *
 *  • 30 потомков HOME — нижняя зона заполняет ряды целиком, левая колонка
 *    прижата к краю плекса;
 *  • 10 родителей HOME — верхняя полоса (родители) заполняется тоже, поэтому
 *    горизонтальная форма панели (док редактора сверху/снизу) перекрывает
 *    облачка и на дофиксовом коде.
 *
 * Скрипт идемпотентен на свежем каталоге стенда: повторный запуск не создаёт
 * дублей (мысли ищутся по точным заголовкам). Работает только через REST
 * стенда, живые данные и полигон не трогает.
 *
 * Использование:
 *   node client/scripts/ui-probe.a6cb4910-selection-free-area.seed.mjs \
 *     --data-dir .tmp/<стенд>/data --network-id <uuid> --center-id <uuid> \
 *     --api http://127.0.0.1:<порт>/api/v1 --api-key etn_…
 *
 * Печатает JSON фикстуры: `{ childCount, parentCount }` — сводка состава;
 * сценарий эти переменные не использует (зоны ждутся порогом «>= 2», полноту
 * раскладки доказывает проба `under: 0`).
 */

const CHILD_COUNT = 30;
const PARENT_COUNT = 10;

/** Разбор аргументов; неизвестный флаг — ошибка (опечатка не должна молчать). */
function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = argv[i + 1];
    const need = () => {
      if (value === undefined) throw new Error(`аргумент ${arg} требует значения`);
      i += 1;
      return value;
    };
    switch (arg) {
      case '-h':
      case '--help':
        opts.help = true;
        break;
      case '--data-dir':
        opts.dataDir = need();
        break;
      case '--network-id':
        opts.networkId = need();
        break;
      case '--center-id':
        opts.centerId = need();
        break;
      case '--api':
        opts.api = need().replace(/\/$/, '');
        break;
      case '--api-key':
        opts.apiKey = need();
        break;
      default:
        throw new Error(`неизвестный аргумент «${arg}»`);
    }
  }
  return opts;
}

/** REST-вызов стенда; возвращает развёрнутое `data`. */
async function rest(base, key, method, apiPath, body) {
  const headers = { authorization: `Bearer ${key}` };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${base}${apiPath}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // не-JSON — вернём строкой (ошибка ниже покажет тело)
  }
  if (!res.ok) {
    throw new Error(`REST ${method} ${apiPath}: HTTP ${res.status} ${text.slice(0, 300)}`);
  }
  if (parsed !== null && typeof parsed === 'object' && 'data' in parsed) return parsed.data;
  return parsed;
}

/** Найти мысль по точному заголовку или `null`. */
async function findThought(base, key, networkId, title) {
  const found = await rest(base, key, 'POST', `/networks/${networkId}/thoughts/query`, {
    keywords: title,
    limit: 50,
  });
  const list = Array.isArray(found) ? found : (found.items ?? []);
  return list.find((item) => item.title === title) ?? null;
}

/** Создать мысль со структурной связью с центром (идемпотентно по заголовку). */
async function ensureThought(base, key, networkId, centerId, title, direction) {
  const existing = await findThought(base, key, networkId, title);
  if (existing !== null) return existing;
  return rest(base, key, 'POST', `/networks/${networkId}/thoughts`, {
    title,
    comment: { body_md: `Фикстура a6cb4910: ${title}` },
    create_link: { direction, target_thought_id: centerId },
  });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help === true) {
    process.stdout.write('Фикстура a6cb4910: 30 потомков и 10 родителей центральной мысли.\n');
    return;
  }
  for (const [name, value] of [
    ['--network-id', opts.networkId],
    ['--center-id', opts.centerId],
    ['--api', opts.api],
    ['--api-key', opts.apiKey],
  ]) {
    if (value === undefined || value === '') throw new Error(`нужен ${name}`);
  }

  // Потомки центра: create_link.direction 'parent' — цель становится родителем
  // новой мысли (контракт POST /thoughts).
  for (let i = 1; i <= CHILD_COUNT; i += 1) {
    const title = `Проба a6cb4910 · потомок ${String(i).padStart(2, '0')}`;
    await ensureThought(opts.api, opts.apiKey, opts.networkId, opts.centerId, title, 'parent');
  }
  // Родители центра: новая мысль получает цель потомком — центр оказывается её
  // родителем, а у центра появляется входящая структурная связь.
  for (let i = 1; i <= PARENT_COUNT; i += 1) {
    const title = `Проба a6cb4910 · родитель ${String(i).padStart(2, '0')}`;
    await ensureThought(opts.api, opts.apiKey, opts.networkId, opts.centerId, title, 'child');
  }

  process.stdout.write(`${JSON.stringify({ childCount: CHILD_COUNT, parentCount: PARENT_COUNT })}\n`);
}

main().catch((error) => {
  process.stderr.write(`ui-probe a6cb4910 seed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
