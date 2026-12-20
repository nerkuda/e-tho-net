#!/usr/bin/env node
/**
 * Фикстура GUI-сценария ошибки b51c23db
 * (`ui-probe.b51c23db-target-replace.scenario.json`):
 *  • три мысли под HOME: «Owner A b51c23db» (владелец A), «Owner B b51c23db»
 *    (новый владелец B) и «Panel thought b51c23db» (мысль C — её редактор
 *    открыт в сценарии, её зона «Задачи» показывает строку записи R);
 *  • хроно-запись R «Запись переезда b51c23db» владельца A с текстом
 *    `- [ ] Задача переезда b51c23db [[#<C>]]`: строка адресована мысли C
 *    (ID-ссылка), поэтому видна в зоне «Задачи» редактора C, а «Открыть
 *    источник» хроно-строки ведёт в редактор владельца записи (A).
 * Сценарий внешним REST заменяет привязки R: A→B — владелец строки в DTO
 * становится B, и «Открыть источник» обязан вести в редактор B.
 *
 * Идемпотентна: находит или создаёт мысли и запись; если запись уже
 * перепривязана — возвращает владельцем A и единственной целью A.
 * Печатает JSON `{ ownerAId, ownerBId, panelThoughtId, recordId }`.
 */
import path from 'node:path';

const TITLE_A = 'Owner A b51c23db';
const TITLE_B = 'Owner B b51c23db';
const TITLE_C = 'Panel thought b51c23db';
const RECORD_TITLE = 'Запись переезда b51c23db';
const TASK_MARKER = 'Задача переезда b51c23db';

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

async function ensureThought(opts, title, homeId) {
  const found = await findThoughtByTitle(opts, title);
  if (found !== null) return found;
  return rest(opts, 'POST', `/networks/${opts.networkId}/thoughts`, {
    title,
    create_link: { direction: 'parent', target_thought_id: homeId },
  });
}

async function findRecordByTaskMarker(opts, panelThoughtId) {
  for (let offset = 0; ; offset += 200) {
    const page = await rest(
      opts,
      'GET',
      `/networks/${opts.networkId}/tasks?thought_id=${panelThoughtId}&limit=200&offset=${offset}`,
    );
    const items = asList(page);
    const hit = items.find(
      (item) =>
        typeof item?.text === 'string' &&
        item.text.includes(TASK_MARKER) &&
        typeof item?.comment_id === 'string',
    );
    if (hit !== undefined) return hit.comment_id;
    if (items.length < 200) return null;
  }
}

/**
 * Сделать A единственным (и первичным) владельцем записи: при нужде добавить
 * A в цели и отвязывать прочие цели по одной, пока останется только A.
 */
async function normalizeTargetsToA(opts, comment, ownerAId) {
  let cur = comment;
  const isA = (t) => t?.owner_type === 'thought' && t?.owner_id === ownerAId;
  const hasA = Array.isArray(cur?.targets) && cur.targets.some(isA);
  if (!hasA) {
    cur = await rest(opts, 'POST', `/networks/${opts.networkId}/comments/${cur.id}/targets`, {
      owner_type: 'thought',
      owner_id: ownerAId,
    });
  }
  for (let i = 0; i < 12; i += 1) {
    cur = await rest(opts, 'GET', `/networks/${opts.networkId}/comments/${cur.id}`);
    const targets = Array.isArray(cur?.targets) ? cur.targets : [];
    const other = targets.find((t) => !isA(t));
    if (other === undefined) break;
    cur = await rest(
      opts,
      'DELETE',
      `/networks/${opts.networkId}/comments/${cur.id}/targets/${other.owner_type}/${other.owner_id}`,
    );
  }
  return rest(opts, 'GET', `/networks/${opts.networkId}/comments/${cur.id}`);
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

  const thoughtA = await ensureThought(opts, TITLE_A, home.id);
  const thoughtB = await ensureThought(opts, TITLE_B, home.id);
  const thoughtC = await ensureThought(opts, TITLE_C, home.id);

  const body = `- [ ] ${TASK_MARKER} [[#${thoughtC.id}]]`;
  const existingId = await findRecordByTaskMarker(opts, thoughtC.id);
  let record = null;
  if (existingId !== null) {
    record = await rest(opts, 'GET', `/networks/${opts.networkId}/comments/${existingId}`);
    if (record.kind !== 'chronological') record = null;
  }
  if (record === null) {
    const now = new Date().toISOString();
    record = await rest(
      opts,
      'POST',
      `/networks/${opts.networkId}/thoughts/${thoughtA.id}/comments`,
      {
        kind: 'chronological',
        title: RECORD_TITLE,
        body_md: body,
        valid_from: now,
        valid_to: now,
      },
    );
  }
  record = await normalizeTargetsToA(opts, record, thoughtA.id);
  if (record.title !== RECORD_TITLE || record.body_md !== body) {
    record = await rest(opts, 'PATCH', `/networks/${opts.networkId}/comments/${record.id}`, {
      title: RECORD_TITLE,
      body_md: body,
    });
  }

  process.stdout.write(
    JSON.stringify({
      ownerAId: thoughtA.id,
      ownerBId: thoughtB.id,
      panelThoughtId: thoughtC.id,
      recordId: record.id,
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
