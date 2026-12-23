#!/usr/bin/env node
/**
 * Фикстура GUI-сценария задачи ab38af1f «Дневниковые записи в статистике
 * мыслесети» (0.17.3).
 *
 * Готовит данные для строки «Дневниковые записи» таблицы статистики: у штатной
 * мысли стенда (`--center-id`) должно быть ровно 2 дневниковые записи
 * (хронологических комментария) и 1 постоянный комментарий. Постоянный
 * комментарий уже создаёт штатный засев стенда (`seedComment`); если его нет
 * (стенд поднят без засева комментария), фикстура создаёт его сама.
 *
 * Idempotent: повторный запуск на том же стенде переиспользует существующие
 * записи по телу и новых не создаёт — ожидание сценария (итог 2) не разъезжается.
 */
import path from 'node:path';

/** Постоянный комментарий, если штатный засев его не создал. */
const PERMANENT_BODY = 'Постоянный комментарий стенда (не дневниковая запись)';
/** Две дневниковые записи: по телам фикстура узнаёт уже созданные. */
const DIARY_BODIES = [
  'Первая дневниковая запись стенда: утренние мысли.',
  'Вторая дневниковая запись стенда: вечерние итоги.',
];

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

/** Требование изоляции стенда: каталог данных обязан быть внутри `.tmp/`. */
function assertIsolatedDataDir(dataDir) {
  const tmpMarker = `${path.sep}.tmp${path.sep}`;
  if (!`${dataDir}${path.sep}`.includes(tmpMarker)) {
    throw new Error(`отказ: каталог данных вне .tmp/: ${dataDir}`);
  }
}

/** Список из ответа (`sendList`: массив или `{ items }`). */
function listOf(page) {
  if (Array.isArray(page)) return page;
  return Array.isArray(page?.items) ? page.items : [];
}

/** Комментарии мысли-владельца. */
async function loadComments(opts) {
  return listOf(
    await rest(
      opts,
      'GET',
      `/networks/${opts.networkId}/thoughts/${opts.centerId}/comments`,
    ),
  );
}

function isoNow() {
  return new Date().toISOString();
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stdout.write(
      'node client/scripts/ui-probe.network-stats-diary-seed.mjs ' +
        '--data-dir <dir> --network-id <uuid> --center-id <uuid> --api <url> --api-key <key>\n',
    );
    return 0;
  }
  for (const key of ['dataDir', 'networkId', 'centerId', 'api', 'apiKey']) {
    if (typeof opts[key] !== 'string' || opts[key] === '') {
      throw new Error(`не задан --${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`);
    }
  }
  assertIsolatedDataDir(opts.dataDir);

  let comments = await loadComments(opts);

  // 1. Постоянный комментарий: штатный засев стенда его уже создал; если нет —
  //    создаём сами (в статистику он не входит, но фикстура его обещает).
  let permanent = comments.find((c) => c.kind === 'permanent') ?? null;
  const permanentCreated = permanent === null;
  if (permanentCreated) {
    permanent = await rest(
      opts,
      'POST',
      `/networks/${opts.networkId}/thoughts/${opts.centerId}/comments`,
      { kind: 'permanent', body_md: PERMANENT_BODY },
    );
  }

  // 2. Две дневниковые записи: ровно две хронологические записи (идемпотентно
  //    по телу).
  const createdDiaries = [];
  for (const bodyMd of DIARY_BODIES) {
    const existing = comments.find(
      (c) => c.kind === 'chronological' && c.body_md === bodyMd,
    );
    if (existing !== undefined) continue;
    const now = isoNow();
    const created = await rest(
      opts,
      'POST',
      `/networks/${opts.networkId}/thoughts/${opts.centerId}/comments`,
      { kind: 'chronological', body_md: bodyMd, valid_from: now, valid_to: now },
    );
    createdDiaries.push(created.id);
  }

  comments = await loadComments(opts);
  const diaryCount = comments.filter((c) => c.kind === 'chronological').length;
  const permanentCount = comments.filter((c) => c.kind === 'permanent').length;
  if (diaryCount !== DIARY_BODIES.length) {
    throw new Error(
      `у мысли ${opts.centerId} ${diaryCount} дневниковых записей вместо ${DIARY_BODIES.length}`,
    );
  }

  process.stdout.write(
    `ui-probe-seed ab38af1f: мысль ${opts.centerId}: постоянный комментарий ` +
      `${permanent.id} (${permanentCreated ? 'создан' : 'был'}), ` +
      `дневниковые записи ${diaryCount} (создано ${createdDiaries.length}), ` +
      `всего постоянных ${permanentCount}\n`,
  );
  return 0;
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    process.stderr.write(
      `ui-probe-seed ab38af1f: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exitCode = 1;
  });
