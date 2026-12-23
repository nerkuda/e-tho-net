#!/usr/bin/env node
/**
 * Фикстура GUI-сценария ошибки 7064b22b
 * (`ui-probe.7064b22b-metadata-local-comment.scenario.json`):
 *  • второй пользователь «author7064b22b» с отображаемым именем
 *    «Other Author 7064b22b» и членством в сети стенда;
 *  • мысль-цель «Metadata local 7064b22b» под HOME, её постоянный комментарий
 *    «Initial permanent 7064b22b» и хроно-запись «Initial record 7064b22b»
 *    заведены ключом второго пользователя, а последняя правка мысли — тоже его
 *    (вкладка «Метаданные» до локальных сохранений показывает его время и имя).
 * Сценарий затем локально (пользователем стенда «stand») сохраняет постоянный
 * комментарий и хроно-запись; владелец получает новые updated_at/updated_by,
 * и вкладка «Метаданные» обязана показать их на месте, без переоткрытия.
 *
 * Идемпотентна: находит или создаёт пользователя, выдаёт ему свежий ключ,
 * добавляет в сеть, находит или создаёт цель с комментарием и записью и
 * возвращает ей исходное название и авторство второго пользователя.
 * Печатает JSON `{ targetId }`.
 */
import path from 'node:path';

const TITLE = 'Metadata local 7064b22b';
const TITLE_B = 'Metadata target B 7064b22b';
const PERMANENT_TEXT = 'Initial permanent 7064b22b';
const RECORD_TEXT = 'Initial record 7064b22b';
const RECORD_B_TEXT = 'Initial record target B 7064b22b';
const SAVED_RECORD_TEXT = '7064b22b saved record';
const SAVED_RECORD_B_TEXT = '7064b22b saved record B';
const OTHER_USERNAME = 'author7064b22b';
const OTHER_DISPLAY = 'Other Author 7064b22b';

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
      label: 'ui-probe-7064b22b',
    });
    otherKey = issued?.key ?? null;
  }
  if (user === null || user === undefined || typeof user.id !== 'string') {
    throw new Error('не удалось найти или создать второго пользователя 7064b22b');
  }
  if (typeof otherKey !== 'string' || otherKey === '') {
    throw new Error('не удалось получить API-ключ второго пользователя 7064b22b');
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
  let target = await findThoughtByTitle(opts, TITLE);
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
    target = await rest(
      opts,
      'PATCH',
      `/networks/${opts.networkId}/thoughts/${target.id}`,
      { title: TITLE, ...(target.active === true ? {} : { active: true }) },
      other.apiKey,
    );
  }

  const comments = asList(
    await rest(opts, 'GET', `/networks/${opts.networkId}/thoughts/${target.id}/comments`),
  );
  const hasPermanent = comments.some(
    (c) => c.kind === 'permanent' && (c.body_md ?? '').includes(PERMANENT_TEXT),
  );
  if (!hasPermanent) {
    await rest(
      opts,
      'POST',
      `/networks/${opts.networkId}/thoughts/${target.id}/comments`,
      { kind: 'permanent', body_md: PERMANENT_TEXT },
      other.apiKey,
    );
  }
  const firstLine = (c) => ((c.body_md ?? '').split('\n')[0] ?? '').trim();
  let record =
    comments.find(
      (c) =>
        c.kind === 'chronological' &&
        (firstLine(c) === RECORD_TEXT || firstLine(c) === SAVED_RECORD_TEXT),
    ) ?? null;
  if (record === null) {
    const now = new Date().toISOString();
    record = await rest(
      opts,
      'POST',
      `/networks/${opts.networkId}/thoughts/${target.id}/comments`,
      { kind: 'chronological', body_md: RECORD_TEXT, valid_from: now, valid_to: now },
      other.apiKey,
    );
  }

  // Вторая мысль-цель B и её отдельная хроно-запись, принадлежащая A и
  // привязанная к B через comment_targets. Правка этой записи из редактора B
  // двигает активность ОБОИХ владельцев (touchOwnerActivity), а событие
  // comment.updated несёт owner_id = A — эхо-хук перечитывает только A,
  // поэтому B без локального refreshEditorOwnerMeta остаётся со старым
  // авторством. Запись B старше записи A, чтобы авто-выбор строки A брал R_A.
  let targetB = await findThoughtByTitle(opts, TITLE_B);
  if (targetB === null) {
    targetB = await rest(
      opts,
      'POST',
      `/networks/${opts.networkId}/thoughts`,
      {
        title: TITLE_B,
        create_link: { direction: 'parent', target_thought_id: home.id },
      },
      other.apiKey,
    );
  }
  let recordB =
    comments.find(
      (c) =>
        c.kind === 'chronological' &&
        (firstLine(c) === RECORD_B_TEXT || firstLine(c) === SAVED_RECORD_B_TEXT),
    ) ?? null;
  if (recordB === null) {
    const older = new Date(Date.now() - 120_000).toISOString();
    recordB = await rest(
      opts,
      'POST',
      `/networks/${opts.networkId}/thoughts/${target.id}/comments`,
      { kind: 'chronological', body_md: RECORD_B_TEXT, valid_from: older, valid_to: older },
      other.apiKey,
    );
  }
  const freshRecordB = await rest(
    opts,
    'GET',
    `/networks/${opts.networkId}/comments/${recordB.id}`,
  );
  const targetsB = Array.isArray(freshRecordB?.targets) ? freshRecordB.targets : [];
  const hasB = targetsB.some((t) => t.owner_type === 'thought' && t.owner_id === targetB.id);
  if (!hasB && targetB.id !== target.id) {
    await rest(
      opts,
      'POST',
      `/networks/${opts.networkId}/comments/${recordB.id}/targets`,
      { owner_type: 'thought', owner_id: targetB.id },
      other.apiKey,
    );
  }

  // Последняя правка обеих мыслей — снова вторым пользователем: вкладка
  // «Метаданные» до локальных сохранений показывает его имя и время.
  target = await rest(
    opts,
    'PATCH',
    `/networks/${opts.networkId}/thoughts/${target.id}`,
    { title: TITLE },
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
      targetId: target.id,
      targetBId: targetB.id,
      recordId: record.id,
      recordBId: recordB.id,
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
