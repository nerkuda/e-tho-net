#!/usr/bin/env node
/**
 * Фикстура GUI-сценария ошибки 90d40f50
 * (`ui-probe.90d40f50-metadata-secondary-task.scenario.json`):
 *  • второй пользователь «author90d40f50» с отображаемым именем
 *    «Other Author 90d40f50» и членством в сети стенда;
 *  • две мысли под HOME: A (первичный владелец записи) и B (вторичный
 *    владелец — его редактор открывает сценарий);
 *  • дневниковая запись с задачей `- [ ] 90d40f50 task`: владелец A, привязана
 *    ко второй цели B (comment_targets), даты — сегодняшний полдень локального
 *    пояса стенда, чтобы карточка попала в дефолтный отбор экрана «Дневник».
 *    Последняя правка обеих мыслей — вторым пользователем: вкладка
 *    «Метаданные» до локального клика по чекбоксу показывает его имя и время.
 * Сценарий открывает редактор на B (вторичном владельце), вкладку «Метаданные»,
 * затем экран «Дневник» и кликает живой чекбокс задачи в карточке записи. До
 * исправления эхо `comment.updated` перечитывает только первичного владельца A,
 * и метаданные B остаются прежними; после — строки обновляются на месте.
 *
 * Идемпотентна: находит или создаёт пользователя, мысль A/B и запись, удаляет
 * прежние записи-маркеры A и создаёт запись заново, возвращает мыслям исходные
 * названия и авторство второго пользователя. Печатает JSON
 * `{ targetAId, targetBId, recordId }`.
 */
import path from 'node:path';

const TITLE_A = 'Metadata secondary A 90d40f50';
const TITLE_B = 'Metadata secondary B 90d40f50';
const RECORD_TITLE = 'Record secondary 90d40f50';
const RECORD_BODY = '- [ ] 90d40f50 task';
const MARKER = '90d40f50';
const OTHER_USERNAME = 'author90d40f50';
const OTHER_DISPLAY = 'Other Author 90d40f50';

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

async function ensureOtherUser(opts) {
  const users = asList(await rest(opts, 'GET', '/admin/users'));
  let user = users.find((u) => u.username === OTHER_USERNAME) ?? null;
  let otherKey = null;
  if (user === null) {
    const created = await rest(opts, 'POST', '/admin/users', {
      username: OTHER_USERNAME,
      display_name: OTHER_DISPLAY,
    });
    user = created?.user ?? created;
    otherKey = created?.key?.key ?? null;
  } else {
    const issued = await rest(opts, 'POST', `/admin/users/${user.id}/keys`, {
      label: 'ui-probe-90d40f50',
    });
    otherKey = issued?.key ?? null;
  }
  if (user === null || user === undefined || typeof user.id !== 'string') {
    throw new Error('не удалось найти или создать второго пользователя 90d40f50');
  }
  if (typeof otherKey !== 'string' || otherKey === '') {
    throw new Error('не удалось получить API-ключ второго пользователя 90d40f50');
  }
  const members = asList(await rest(opts, 'GET', `/networks/${opts.networkId}/members`));
  const isMember = members.some((m) => (m.user_id ?? m.id) === user.id);
  if (!isMember) {
    await rest(opts, 'POST', `/networks/${opts.networkId}/members`, { user_id: user.id });
  }
  return { id: user.id, apiKey: otherKey };
}

async function ensureThought(opts, home, title, apiKey) {
  let thought = await findThoughtByTitle(opts, title);
  if (thought === null) {
    thought = await rest(
      opts,
      'POST',
      `/networks/${opts.networkId}/thoughts`,
      { title, create_link: { direction: 'parent', target_thought_id: home.id } },
      apiKey,
    );
  } else {
    thought = await rest(
      opts,
      'PATCH',
      `/networks/${opts.networkId}/thoughts/${thought.id}`,
      { title, ...(thought.active === true ? {} : { active: true }) },
      apiKey,
    );
  }
  return thought;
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

  const other = await ensureOtherUser(opts);
  let targetA = await ensureThought(opts, home, TITLE_A, other.apiKey);
  let targetB = await ensureThought(opts, home, TITLE_B, other.apiKey);

  // Чистим прежние записи-маркеры цели A (идемпотентность повторного прогона).
  const existing = asList(
    await rest(opts, 'GET', `/networks/${opts.networkId}/thoughts/${targetA.id}/comments`),
  );
  for (const comment of existing) {
    if (comment.kind !== 'chronological') continue;
    if (typeof comment.title !== 'string' || !comment.title.includes(MARKER)) continue;
    await rest(opts, 'DELETE', `/networks/${opts.networkId}/comments/${comment.id}`, undefined, other.apiKey);
  }

  // Сегодняшний полдень в локальном поясе стенда: дефолтный отбор экрана
  // «Дневник» покажет запись.
  const now = new Date();
  const todayIso = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0, 0).toISOString();
  const record = await rest(
    opts,
    'POST',
    `/networks/${opts.networkId}/thoughts/${targetA.id}/comments`,
    {
      kind: 'chronological',
      title: RECORD_TITLE,
      body_md: RECORD_BODY,
      valid_from: todayIso,
      valid_to: todayIso,
      use_time: false,
    },
    other.apiKey,
  );
  await rest(
    opts,
    'POST',
    `/networks/${opts.networkId}/comments/${record.id}/targets`,
    { owner_type: 'thought', owner_id: targetB.id },
    other.apiKey,
  );

  // Последняя правка обеих мыслей — вторым пользователем: вкладка
  // «Метаданные» до локального сохранения показывает его имя и время.
  targetA = await rest(
    opts,
    'PATCH',
    `/networks/${opts.networkId}/thoughts/${targetA.id}`,
    { title: TITLE_A },
    other.apiKey,
  );
  targetB = await rest(
    opts,
    'PATCH',
    `/networks/${opts.networkId}/thoughts/${targetB.id}`,
    { title: TITLE_B },
    other.apiKey,
  );

  process.stdout.write(
    JSON.stringify({
      targetAId: targetA.id,
      targetBId: targetB.id,
      recordId: record.id,
      otherUserId: other.id,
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
