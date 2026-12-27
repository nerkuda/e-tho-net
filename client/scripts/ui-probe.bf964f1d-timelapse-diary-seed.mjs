#!/usr/bin/env node
/**
 * Фикстура GUI-сценария задачи bf964f1d «Полоса дневниковых записей таймлапса»
 * (`ui-probe.bf964f1d-timelapse-diary-strip.scenario.json`, волна 19).
 *
 * Стенд `ui-probe-stand.mjs` засевает сеть, HOME и одну мысль «сегодня»
 * (`--center-id`, «Проба стенда»). Этот скрипт раскладывает историю с
 * дневниковыми записями:
 *
 *   • HOME — запись 2026-08-15T12:00Z (самое раннее появление сети; период
 *     появления — неделя 10–16 августа) с именем из первой строки тела
 *     «Home diary record»;
 *   • неделя 14–20 сентября 2026 — 24 записи периода переполнения: имя из
 *     поля `title`, имя из первой строки markdown-тела, пустая запись
 *     (`displayTitle` пустой → UI покажет `diary.emptyTitle`), «учитывать
 *     время» (`use_time`), интервальная запись, многоместная запись с целями
 *     Alpha + Beta + HOME (меню без HOME) и 18 записей-заполнителей;
 *   • неделя 9–15 ноября 2026 — пустой период (записей нет);
 *   • сегодня (локальный полдень стенда) — запись на засеянной мысли стенда
 *     (`--center-id`), плюс сценарий создаёт ещё одну живую запись на «сегодня».
 *
 * Записи создаются штатным REST (`POST /networks/:id/comments` с целями);
 * REST сохраняет переданные `valid_from`/`valid_to` как есть (даты истории
 * мыслей не переписываются: мысль-цель появляется по самой ранней своей
 * дневниковой записи — min(created_at, valid_from)).
 *
 * Скрипт идемпотентен: мысли ищутся по названию, записи — по владельцу и
 * периоду/телу/заголовку. Отказывается работать вне каталога `.tmp/`.
 *
 * Использование:
 *   node client/scripts/ui-probe.bf964f1d-timelapse-diary-seed.mjs \
 *     --data-dir .tmp/<стенд>/data --network-id <uuid> --center-id <uuid> \
 *     --api http://127.0.0.1:<port>/api/v1 --api-key etn_…
 *
 * Печатает JSON с id мыслей и записей, названиями и ISO-датами для —var
 * сценария.
 */
import path from 'node:path';

const MARKER = 'bf964f1d';

const SINGLE_A_TITLE = 'Diary single A bf964f1d';
const SINGLE_B_TITLE = 'Diary single B bf964f1d';
const ALPHA_TITLE = 'Diary alpha target bf964f1d';
const BETA_TITLE = 'Diary beta target bf964f1d';
const FILLER_TITLE = 'Diary filler target bf964f1d';

const HOME_RECORD_TITLE = 'Home diary record';
const HOME_RECORD_BODY = 'Home diary record\n\nПодробности домашней записи bf964f1d';
const HOME_ISO = '2026-08-15T12:00:00.000Z';

const SINGLE_TITLE_TITLE = 'Chip title record bf964f1d';
const SINGLE_BODY_TITLE = 'Chip body record bf964f1d';
const SINGLE_BODY = '# Chip body record bf964f1d\nВторая строка тела записи';
const MULTI_TITLE = 'Chip multi record bf964f1d';
const TIMED_TITLE = 'Chip timed record bf964f1d';
const INTERVAL_TITLE = 'Chip interval record bf964f1d';
const TODAY_TITLE = 'Today diary record bf964f1d';

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
      continue;
    }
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

async function rest(opts, method, apiPath, body) {
  const headers = { authorization: `Bearer ${opts.apiKey}` };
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
    throw new Error(`REST ${method} ${apiPath}: HTTP ${res.status} ${text.slice(0, 300)}`);
  }
  return parsed !== null && typeof parsed === 'object' && 'data' in parsed ? parsed.data : parsed;
}

function asList(value) {
  if (Array.isArray(value)) return value;
  if (Array.isArray(value?.items)) return value.items;
  return [];
}

function assertIsolatedDataDir(dataDir) {
  const tmpMarker = `${path.sep}.tmp${path.sep}`;
  if (!`${dataDir}${path.sep}`.includes(tmpMarker)) {
    throw new Error(`отказ: каталог данных вне .tmp/: ${dataDir}`);
  }
}

async function listThoughts(opts) {
  return asList(
    await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts/query`, { limit: 100 }),
  );
}

/** Найти мысль по точному названию (запрос с ключевыми словами названия). */
async function findThoughtByTitle(opts, title) {
  const list = asList(
    await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts/query`, {
      limit: 50,
      keywords: title,
    }),
  );
  return list.find((item) => item.title === title && item.active === true) ?? null;
}

async function ensureThought(opts, title, parentId) {
  const existing = await findThoughtByTitle(opts, title);
  if (existing !== null) return existing;
  return rest(opts, 'POST', `/networks/${opts.networkId}/thoughts`, {
    title,
    create_link: { direction: 'parent', target_thought_id: parentId },
  });
}

function sameRecord(comment, spec) {
  if (comment.kind !== 'chronological') return false;
  const fromMs = Date.parse(comment.valid_from);
  const toMs = Date.parse(comment.valid_to ?? comment.valid_from);
  if (fromMs !== Date.parse(spec.from)) return false;
  if (toMs !== Date.parse(spec.to ?? spec.from)) return false;
  if ((comment.body_md ?? '') !== spec.body) return false;
  if ((comment.title ?? null) !== spec.title) return false;
  if (Boolean(comment.use_time) !== Boolean(spec.useTime)) return false;
  return true;
}

async function ensureRecord(opts, spec) {
  const firstOwner = spec.targets[0];
  const existing = asList(
    await rest(opts, 'GET', `/networks/${opts.networkId}/thoughts/${firstOwner}/comments`),
  );
  const hit = existing.find((comment) => sameRecord(comment, spec));
  if (hit !== undefined) return hit;
  return rest(opts, 'POST', `/networks/${opts.networkId}/comments`, {
    kind: 'chronological',
    title: spec.title,
    body_md: spec.body,
    valid_from: spec.from,
    valid_to: spec.to ?? spec.from,
    use_time: spec.useTime === true,
    targets: spec.targets.map((id) => ({ owner_type: 'thought', owner_id: id })),
  });
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stdout.write(
      'node client/scripts/ui-probe.bf964f1d-timelapse-diary-seed.mjs --data-dir <dir> ' +
        '--network-id <uuid> --center-id <uuid> --api <url> --api-key <key>\n',
    );
    return 0;
  }
  for (const key of ['dataDir', 'networkId', 'centerId', 'api', 'apiKey']) {
    if (typeof opts[key] !== 'string' || opts[key] === '') {
      throw new Error(`не задан --${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`);
    }
  }
  assertIsolatedDataDir(opts.dataDir);

  const thoughts = await listThoughts(opts);
  const home = thoughts.find((item) => item.title === 'HOME' || item.is_root === true);
  if (home === undefined) throw new Error('HOME-мысль не найдена в сети стенда');
  const center = await rest(
    opts,
    'GET',
    `/networks/${opts.networkId}/thoughts/${opts.centerId}`,
  );

  const singleA = await ensureThought(opts, SINGLE_A_TITLE, home.id);
  const singleB = await ensureThought(opts, SINGLE_B_TITLE, home.id);
  const alpha = await ensureThought(opts, ALPHA_TITLE, home.id);
  const beta = await ensureThought(opts, BETA_TITLE, home.id);
  const filler = await ensureThought(opts, FILLER_TITLE, home.id);

  // Сегодняшний полдень локального пояса стенда (как ui-probe.219e1301-seed).
  const now = new Date();
  const todayIso = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    12,
    0,
    0,
    0,
  ).toISOString();

  const specs = [
    {
      key: 'home',
      targets: [home.id],
      title: null,
      body: HOME_RECORD_BODY,
      from: HOME_ISO,
      to: HOME_ISO,
      useTime: false,
    },
    {
      key: 'singleTitle',
      targets: [singleA.id],
      title: SINGLE_TITLE_TITLE,
      body: 'Тело первой записи периода переполнения bf964f1d',
      from: '2026-09-15T08:00:00.000Z',
      to: '2026-09-15T08:00:00.000Z',
      useTime: false,
    },
    {
      key: 'singleBody',
      targets: [singleB.id],
      title: null,
      body: SINGLE_BODY,
      from: '2026-09-15T09:00:00.000Z',
      to: '2026-09-15T09:00:00.000Z',
      useTime: false,
    },
    {
      key: 'multi',
      targets: [alpha.id, beta.id, home.id],
      title: MULTI_TITLE,
      body: 'Тело записи с несколькими целями bf964f1d',
      from: '2026-09-15T10:00:00.000Z',
      to: '2026-09-15T10:00:00.000Z',
      useTime: false,
    },
    {
      key: 'empty',
      targets: [filler.id],
      title: null,
      body: '',
      from: '2026-09-15T11:00:00.000Z',
      to: '2026-09-15T11:00:00.000Z',
      useTime: false,
    },
    {
      key: 'timed',
      targets: [filler.id],
      title: TIMED_TITLE,
      body: 'Тело записи со временем bf964f1d',
      from: '2026-09-15T13:30:00.000Z',
      to: '2026-09-15T13:30:00.000Z',
      useTime: true,
    },
    {
      key: 'interval',
      targets: [filler.id],
      title: INTERVAL_TITLE,
      body: 'Тело интервальной записи bf964f1d',
      from: '2026-09-15T14:00:00.000Z',
      to: '2026-09-16T10:00:00.000Z',
      useTime: false,
    },
  ];

  // 18 заполнителей периода переполнения: 16.09.2026 08:01Z…08:18Z.
  for (let n = 1; n <= 18; n += 1) {
    const pad = String(n).padStart(2, '0');
    const ms = Date.parse('2026-09-16T08:00:00.000Z') + n * 60_000;
    const iso = new Date(ms).toISOString();
    specs.push({
      key: `filler${pad}`,
      targets: [filler.id],
      title: `Chip filler ${pad} bf964f1d`,
      body: `Тело заполнителя ${pad} bf964f1d`,
      from: iso,
      to: iso,
      useTime: false,
    });
  }

  // Запись следующей недели (22.09.2026, неделя с 21.09): даёт событие
  // истории через неделю после периода переполнения — воспроизведение с
  // периода переполнения не перескакивает пустой промежуток сразу к «сегодня».
  specs.push({
    key: 'nextWeek',
    targets: [filler.id],
    title: 'Chip next week record bf964f1d',
    body: 'Тело записи следующей недели bf964f1d',
    from: '2026-09-22T12:00:00.000Z',
    to: '2026-09-22T12:00:00.000Z',
    useTime: false,
  });

  specs.push({
    key: 'today',
    targets: [center.id],
    title: TODAY_TITLE,
    body: 'Тело сегодняшней записи bf964f1d',
    from: todayIso,
    to: todayIso,
    useTime: false,
  });

  const created = {};
  for (const spec of specs) {
    created[spec.key] = await ensureRecord(opts, spec);
  }

  process.stdout.write(
    `${JSON.stringify({
      homeId: home.id,
      centerId: opts.centerId,
      singleAId: singleA.id,
      singleBId: singleB.id,
      alphaId: alpha.id,
      betaId: beta.id,
      fillerId: filler.id,
      singleATitle: SINGLE_A_TITLE,
      alphaTitle: ALPHA_TITLE,
      betaTitle: BETA_TITLE,
      homeRecordId: created.home.id,
      homeIso: HOME_ISO,
      homeDisplayTitle: HOME_RECORD_TITLE,
      singleTitleId: created.singleTitle.id,
      singleTitleIso: created.singleTitle.valid_from,
      singleTitleTitle: SINGLE_TITLE_TITLE,
      singleBodyId: created.singleBody.id,
      singleBodyIso: created.singleBody.valid_from,
      singleBodyTitle: SINGLE_BODY_TITLE,
      multiId: created.multi.id,
      multiIso: created.multi.valid_from,
      multiTitle: MULTI_TITLE,
      emptyId: created.empty.id,
      emptyIso: created.empty.valid_from,
      timedId: created.timed.id,
      timedIso: created.timed.valid_from,
      timedTitle: TIMED_TITLE,
      intervalId: created.interval.id,
      intervalIsoFrom: created.interval.valid_from,
      intervalIsoTo: created.interval.valid_to,
      intervalTitle: INTERVAL_TITLE,
      todayId: created.today.id,
      todayIso: created.today.valid_from,
      todayTitle: TODAY_TITLE,
      marker: MARKER,
    })}\n`,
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
