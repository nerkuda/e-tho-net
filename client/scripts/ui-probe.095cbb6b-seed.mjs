#!/usr/bin/env node
/**
 * Фикстура GUI-сценария ошибки 095cbb6b
 * (`ui-probe.095cbb6b-editor-target-deleted.scenario.json`):
 *  • мысль-цель «Target 095cbb6b» под HOME — открывается кликом по облачку
 *    (`editorTarget` — мысль);
 *  • мысль-владелец «Link owner 095cbb6b» под HOME и структурная связь
 *    HOME↔владелец с постоянным комментарием-маркером
 *    «Marker095cbb6b link comment.» — связь открывается хитом поиска
 *    (`editorTarget` — связь).
 *
 * Идемпотентна: находит или создаёт сущности по именам, а если предыдущий
 * прогон оставил их помеченными в корзине или связь удалённой — возвращает
 * цель к исходному состоянию (мысль активна и не в корзине, связь активна
 * с маркером, концы под HOME). Печатает JSON `{ targetId, linkId, ownerId }`.
 */
import path from 'node:path';

const TITLE = 'Target 095cbb6b';
const OWNER_TITLE = 'Link owner 095cbb6b';
const MARKER = 'Marker095cbb6b link comment.';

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

/** Снимает пометку корзины с мыслей фикстуры, оставшихся от сорванного прогона. */
async function untrashFixtureThoughts(opts) {
  const trash = await rest(opts, 'GET', `/networks/${opts.networkId}/trash`);
  for (const thought of trash?.thoughts ?? []) {
    if (thought.title !== TITLE && thought.title !== OWNER_TITLE) continue;
    await rest(opts, 'PATCH', `/networks/${opts.networkId}/thoughts/${thought.id}`, {
      marked_for_deletion: false,
    });
  }
}

async function ensureThought(opts, home, title) {
  let thought = await findThoughtByTitle(opts, title);
  if (thought === null) {
    thought = await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts`, {
      title,
      create_link: { direction: 'parent', target_thought_id: home.id },
    });
  } else {
    const reset = {};
    if (thought.title !== title) reset.title = title;
    if ((thought.type_id ?? null) !== null) reset.type_id = null;
    if (thought.active !== true) reset.active = true;
    if (thought.marked_for_deletion === true) reset.marked_for_deletion = false;
    if (Object.keys(reset).length > 0) {
      thought = await rest(opts, 'PATCH', `/networks/${opts.networkId}/thoughts/${thought.id}`, reset);
    }
  }
  return thought;
}

/** Находит структурную связь HOME↔other в группированном списке связей HOME. */
async function findHomeLink(opts, home, otherId) {
  const grouped = await rest(
    opts,
    'GET',
    `/networks/${opts.networkId}/thoughts/${home.id}/links?group=type&show_inactive=true&show_trash=true`,
  );
  const items = [
    ...(grouped?.by_type ?? []).flatMap((g) => g.items ?? []),
    ...(grouped?.untyped_parents ?? []),
    ...(grouped?.untyped_children ?? []),
  ];
  return (
    items.find((it) => {
      const other = it.target_thought ?? it.source_thought;
      return it.link && other && other.id === otherId;
    }) ?? null
  );
}

async function ensureHomeLink(opts, home, thought) {
  let hit = await findHomeLink(opts, home, thought.id);
  if (hit === null) {
    // Связь могла быть удалена прошлым прогоном (сценарий удаляет её совсем) —
    // восстанавливаем структурного родителя HOME у мысли-владельца.
    await rest(opts, 'PATCH', `/networks/${opts.networkId}/thoughts/${thought.id}`, {
      parent_id: home.id,
    });
    hit = await findHomeLink(opts, home, thought.id);
    if (hit === null) throw new Error('не удалось создать структурную связь HOME↔мысль');
  }
  const linkId = hit.link.id;
  const linkReset = {};
  if (hit.link.active !== true) linkReset.active = true;
  if ((hit.link.type_id ?? null) !== null) linkReset.type_id = null;
  if (hit.link.marked_for_deletion === true) linkReset.marked_for_deletion = false;
  if (Object.keys(linkReset).length > 0) {
    await rest(opts, 'PATCH', `/networks/${opts.networkId}/links/${linkId}`, linkReset);
  }
  return linkId;
}

async function ensureMarker(opts, linkId) {
  try {
    await rest(opts, 'POST', `/networks/${opts.networkId}/links/${linkId}/comments`, {
      kind: 'permanent',
      body_md: MARKER,
    });
  } catch (err) {
    if (err.status !== 409 && err.status !== 400) throw err;
  }
}

async function main(argv) {
  const opts = parseArgs(argv);
  for (const required of ['dataDir', 'networkId', 'centerId', 'api', 'apiKey']) {
    if (opts[required] === undefined) throw new Error(`не задан --${required}`);
  }
  assertIsolatedDataDir(opts.dataDir);

  // 0. HOME сети (корневая мысль).
  const homePage = await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts/query`, {
    limit: 50,
  });
  const home = asList(homePage).find((t) => t.is_root === true || t.title === 'HOME');
  if (!home) throw new Error('в сети не найдена корневая мысль HOME');

  // 1. Мысль-цель (открывается кликом по облачку) под HOME.
  await untrashFixtureThoughts(opts);
  const target = await ensureThought(opts, home, TITLE);
  await ensureHomeLink(opts, home, target);

  // 2. Мысль-владелец связи и сама структурная связь HOME↔владелец с маркером.
  const owner = await ensureThought(opts, home, OWNER_TITLE);
  const linkId = await ensureHomeLink(opts, home, owner);
  await ensureMarker(opts, linkId);

  process.stdout.write(
    JSON.stringify({ targetId: target.id, linkId, ownerId: owner.id }) + '\n',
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
