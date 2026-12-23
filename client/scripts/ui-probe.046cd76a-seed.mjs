#!/usr/bin/env node
/**
 * Фикстура GUI-сценария ошибки 046cd76a
 * (`ui-probe.046cd76a-metadata-realtime-author.scenario.json`):
 *  • второй пользователь «author046cd76a» с отображаемым именем
 *    «Other Author 046cd76a» и членством в сети стенда;
 *  • мысль-цель «Metadata realtime 046cd76a» под HOME, последний редактор
 *    которой — этот второй пользователь (создаёт или правит её его ключом).
 *    Сценарий затем внешним PATCH от пользователя стенда «stand» меняет
 *    заголовок: в событии `thought.updated` приходят свежие время и автор
 *    (`stand`), и вкладка «Метаданные» обязана показать их без переоткрытия.
 *
 * Идемпотентна: находит или создаёт пользователя, выдаёт ему свежий ключ,
 * добавляет в сеть, находит или создаёт цель и возвращает ей исходное название
 * и авторство второго пользователя. Печатает JSON `{ targetId }`.
 */
import path from 'node:path';

const TITLE = 'Metadata realtime 046cd76a';
const EXTERNAL_TITLE = 'External 046cd76a';
const OTHER_USERNAME = 'author046cd76a';
const OTHER_DISPLAY = 'Other Author 046cd76a';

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
      label: 'ui-probe-046cd76a',
    });
    otherKey = issued?.key ?? null;
  }
  if (user === null || user === undefined || typeof user.id !== 'string') {
    throw new Error('не удалось найти или создать второго пользователя 046cd76a');
  }
  if (typeof otherKey !== 'string' || otherKey === '') {
    throw new Error('не удалось получить API-ключ второго пользователя 046cd76a');
  }
  const members = asList(await rest(opts, 'GET', `/networks/${opts.networkId}/members`));
  const isMember = members.some((m) => (m.user_id ?? m.id) === user.id);
  if (!isMember) {
    await rest(opts, 'POST', `/networks/${opts.networkId}/members`, { user_id: user.id });
  }
  return { id: user.id, apiKey: otherKey };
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
  let target =
    (await findThoughtByTitle(opts, TITLE)) ?? (await findThoughtByTitle(opts, EXTERNAL_TITLE));
  if (target === null) {
    target = await rest(
      opts,
      'POST',
      `/networks/${opts.networkId}/thoughts`,
      {
        title: TITLE,
        create_link: { direction: 'parent', target_thought_id: home.id },
      },
      other.apiKey,
    );
  } else {
    // Возвращаем исходное название и авторство второго пользователя: PATCH
    // записывает updated_by/updated_at даже при совпадающем заголовке.
    target = await rest(
      opts,
      'PATCH',
      `/networks/${opts.networkId}/thoughts/${target.id}`,
      { title: TITLE, ...(target.active === true ? {} : { active: true }) },
      other.apiKey,
    );
  }

  process.stdout.write(JSON.stringify({ targetId: target.id }) + '\n');
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code ?? 0),
  (err) => {
    process.stderr.write(String(err?.stack ?? err) + '\n');
    process.exit(1);
  },
);
