#!/usr/bin/env node
/**
 * Фикстура GUI-сценария ошибки 219e1301
 * (`ui-probe.219e1301-chrono-tab-realtime.scenario.json`):
 *  • мысль-цель «Chrono realtime 219e1301» под HOME (открывается кликом по
 *    облачку);
 *  • две дневниковые записи цели: базовая (выбирается авто-выбором как верхняя
 *    по периоду) и удаляемая (её сценарий удалит внешним DELETE, чтобы строка
 *    исчезла из таблицы и счётчик уменьшился);
 *  • запись со сменной целью `Сменная цель 219e1301`, изначально привязанная
 *    только к HOME: сценарий REST-шагами добавит и снимет цель `{{targetId}}`;
 *  • `todayIso` — сегодняшний полдень локального пояса стенда для записи,
 *    созданной при одновременно открытых экране «Дневник» и вкладке.
 *
 * Идемпотентна: находит или создаёт цель, удаляет прежние записи-маркеры
 * `219e1301` у цели и HOME (включая следы прошлого прогона сценария) и создаёт
 * записи заново. Печатает JSON
 * `{ targetId, baseId, extraId, shiftId, todayIso }`.
 */
import path from 'node:path';

const TITLE = 'Chrono realtime 219e1301';
const MARKER = '219e1301';
const BASE_TITLE = 'Базовая запись 219e1301';
const BASE_BODY = 'Исходное тело базовой записи 219e1301';
const EXTRA_TITLE = 'Удаляемая запись 219e1301';
const EXTRA_BODY = 'Тело удаляемой записи 219e1301';
const SHIFT_TITLE = 'Сменная цель 219e1301';
const SHIFT_BODY = 'Тело записи со сменной целью 219e1301';

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const need = () => {
      const value = argv[i + 1];
      if (value === undefined) throw new Error(`аргумент ${arg} требует значения`);
      i += 1;
      return value;
    };
    switch (arg) {
      case '--data-dir':
        opts.dataDir = path.resolve(need());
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

async function rest(opts, method, apiPath, body, apiKey = opts.apiKey) {
  const headers = { authorization: `Bearer ${apiKey}` };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${opts.api}${apiPath}`, {
    method,
    headers,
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
    const err = new Error(`REST ${method} ${apiPath}: HTTP ${res.status} ${text.slice(0, 300)}`);
    err.status = res.status;
    err.text = text;
    throw err;
  }
  return parsed !== null && typeof parsed === 'object' && 'data' in parsed ? parsed.data : parsed;
}

function asList(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.items)) return payload.items;
  if (Array.isArray(payload?.data)) return payload.data;
  return [];
}

function assertIsolatedDataDir(dataDir) {
  const tmpMarker = `${path.sep}.tmp${path.sep}`;
  if (!`${dataDir}${path.sep}`.includes(tmpMarker)) {
    throw new Error(`отказ: каталог данных вне .tmp/: ${dataDir}`);
  }
}

async function findThoughtByTitle(opts, title) {
  for (let offset = 0; ; offset += 100) {
    const page = await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts/query`, {
      limit: 100,
      offset,
      keywords: title,
    });
    const items = asList(page);
    const hit = items.find((t) => t.title === title);
    if (hit) return hit;
    if (items.length < 100) return null;
  }
}

async function main(argv) {
  const opts = parseArgs(argv);
  for (const required of ['dataDir', 'networkId', 'centerId', 'api', 'apiKey']) {
    if (opts[required] === undefined) throw new Error(`не задан --${required}`);
  }
  assertIsolatedDataDir(opts.dataDir);

  const homePage = await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts/query`, {
    limit: 50,
  });
  const home = asList(homePage).find((t) => t.is_root === true || t.title === 'HOME');
  if (!home) throw new Error('в сети не найдена корневая мысль HOME');

  let target = await findThoughtByTitle(opts, TITLE);
  if (target === null) {
    target = await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts`, {
      title: TITLE,
      create_link: { direction: 'parent', target_thought_id: home.id },
    });
  } else {
    target = await rest(opts, 'PATCH', `/networks/${opts.networkId}/thoughts/${target.id}`, {
      title: TITLE,
      ...(target.active === true ? {} : { active: true }),
    });
  }

  // Чистим прежние записи-маркеры цели и HOME (идемпотентность повторного прогона).
  for (const ownerId of [target.id, home.id]) {
    const existing = asList(
      await rest(opts, 'GET', `/networks/${opts.networkId}/thoughts/${ownerId}/comments`),
    );
    for (const comment of existing) {
      if (comment.kind !== 'chronological') continue;
      if (typeof comment.title !== 'string' || !comment.title.includes(MARKER)) continue;
      await rest(opts, 'DELETE', `/networks/${opts.networkId}/comments/${comment.id}`);
    }
  }

  const createRecord = (body) =>
    rest(opts, 'POST', `/networks/${opts.networkId}/thoughts/${target.id}/comments`, body);

  const base = await createRecord({
    kind: 'chronological',
    title: BASE_TITLE,
    body_md: BASE_BODY,
    valid_from: '2026-12-10T10:00:00.000Z',
    valid_to: '2026-12-10T10:00:00.000Z',
    use_time: true,
  });
  const extra = await createRecord({
    kind: 'chronological',
    title: EXTRA_TITLE,
    body_md: EXTRA_BODY,
    valid_from: '2026-12-01T09:00:00.000Z',
    valid_to: '2026-12-01T09:00:00.000Z',
    use_time: false,
  });
  // Запись со сменной целью: висит только на HOME, сценарий добавит/снимет
  // цель {{targetId}} через REST — вкладка цели увидит и приход строки, и уход.
  const shift = await rest(opts, 'POST', `/networks/${opts.networkId}/comments`, {
    kind: 'chronological',
    title: SHIFT_TITLE,
    body_md: SHIFT_BODY,
    valid_from: '2026-12-17T08:00:00.000Z',
    valid_to: '2026-12-17T08:00:00.000Z',
    use_time: false,
    targets: [{ owner_type: 'thought', owner_id: home.id }],
  });
  // Сегодняшний полдень в локальном поясе стенда: дефолтный отбор экрана
  // «Дневник» ($today) покажет запись, созданную при одновременно открытых
  // экране и вкладке редактора.
  const now = new Date();
  const todayIso = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0, 0).toISOString();

  process.stdout.write(
    JSON.stringify({
      targetId: target.id,
      baseId: base.id,
      extraId: extra.id,
      shiftId: shift.id,
      todayIso,
    }) + '\n',
  );
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code ?? 0),
  (err) => {
    process.stderr.write(String(err?.stack ?? err) + '\n');
    process.exit(1);
  },
);
