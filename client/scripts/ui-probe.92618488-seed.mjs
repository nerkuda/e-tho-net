#!/usr/bin/env node
/**
 * Фикстура GUI-сценария ошибки 92618488
 * (`ui-probe.92618488-link-repoint-migration.scenario.json`):
 *  • мысль-владелец «Link owner 92618488» под HOME;
 *  • структурная связь HOME↔владелец с постоянным комментарием-маркером
 *    «Marker92618488 link comment.» — открывается хитом поиска (`editorTarget` —
 *    связь), на холсте видна её линия;
 *  • рабочий слой «Слой 92618488» под основой — в сценарии переключается
 *    через меню слоя, после чего связь инвертируется из контекстного меню
 *    линии: в рабочем слое сервер вернёт НОВУЮ связь с новым id.
 *
 * Идемпотентна: находит или создаёт сущности по именам, возвращает связь к
 * исходному направлению HOME→владелец и печатает JSON
 * `{ linkId, ownerId, initialSource, initialTarget, baseLayerTitle, layerId, layerTitle }`.
 */
import path from 'node:path';

const OWNER_TITLE = 'Link owner 92618488';
const MARKER = 'Marker92618488 link comment.';
const LAYER_TITLE = 'Слой 92618488';
const BASE_LAYER_ID = '00000000-0000-4000-8000-0000000000ba5e';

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

/** Снимает пометку корзины с мысли фикстуры, оставшейся от сорванного прогона. */
async function untrashFixtureThoughts(opts) {
  const trash = await rest(opts, 'GET', `/networks/${opts.networkId}/trash`);
  for (const thought of trash?.thoughts ?? []) {
    if (thought.title !== OWNER_TITLE) continue;
    await rest(opts, 'PATCH', `/networks/${opts.networkId}/thoughts/${thought.id}`, {
      marked_for_deletion: false,
    });
  }
}

async function ensureOwner(opts, home) {
  let thought = await findThoughtByTitle(opts, OWNER_TITLE);
  if (thought === null) {
    thought = await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts`, {
      title: OWNER_TITLE,
      create_link: { direction: 'parent', target_thought_id: home.id },
    });
  } else {
    const reset = {};
    if (thought.title !== OWNER_TITLE) reset.title = OWNER_TITLE;
    if ((thought.type_id ?? null) !== null) reset.type_id = null;
    if (thought.active !== true) reset.active = true;
    if (thought.marked_for_deletion === true) reset.marked_for_deletion = false;
    if (Object.keys(reset).length > 0) {
      thought = await rest(opts, 'PATCH', `/networks/${opts.networkId}/thoughts/${thought.id}`, reset);
    }
  }
  return thought;
}

/** Находит связь HOME↔other в группированном списке связей HOME. */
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

async function ensureHomeLink(opts, home, owner) {
  let hit = await findHomeLink(opts, home, owner.id);
  if (hit === null) {
    await rest(opts, 'PATCH', `/networks/${opts.networkId}/thoughts/${owner.id}`, {
      parent_id: home.id,
    });
    hit = await findHomeLink(opts, home, owner.id);
    if (hit === null) throw new Error('не удалось создать структурную связь HOME↔владелец');
  }
  const linkId = hit.link.id;
  const linkReset = {};
  if (hit.link.active !== true) linkReset.active = true;
  if ((hit.link.type_id ?? null) !== null) linkReset.type_id = null;
  if (hit.link.marked_for_deletion === true) linkReset.marked_for_deletion = false;
  // Исходное направление фикстуры — HOME → владелец (родитель → ребёнок):
  // сценарий проверяет, что инверсия в рабочем слое поменяет концы местами.
  if (hit.link.source_id !== home.id || hit.link.target_id !== owner.id) {
    linkReset.source_id = home.id;
    linkReset.target_id = owner.id;
  }
  if (Object.keys(linkReset).length > 0) {
    await rest(opts, 'PATCH', `/networks/${opts.networkId}/links/${linkId}`, linkReset);
  }
  return rest(opts, 'GET', `/networks/${opts.networkId}/links/${linkId}`) ?? { id: linkId };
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

  const homePage = await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts/query`, {
    limit: 50,
  });
  const home = asList(homePage).find((t) => t.is_root === true || t.title === 'HOME');
  if (!home) throw new Error('в сети не найдена корневая мысль HOME');

  await untrashFixtureThoughts(opts);
  const owner = await ensureOwner(opts, home);
  const link = await ensureHomeLink(opts, home, owner);
  await ensureMarker(opts, link.id);

  const layers = asList(await rest(opts, 'GET', `/networks/${opts.networkId}/layers`));
  const baseLayer = layers.find((l) => l.id === BASE_LAYER_ID || l.is_base === true);
  if (!baseLayer) throw new Error('в сети не найден базовый слой');
  const existingLayer = layers.find((l) => l.title === LAYER_TITLE);
  const createdLayer =
    existingLayer ??
    (await rest(opts, 'POST', `/networks/${opts.networkId}/layers`, {
      title: LAYER_TITLE,
      parent_id: baseLayer.id,
    }));
  const layer = createdLayer?.layer ?? createdLayer;
  if (!layer || typeof layer.id !== 'string') throw new Error('не удалось получить слой фикстуры');

  process.stdout.write(
    JSON.stringify({
      linkId: link.id,
      ownerId: owner.id,
      initialSource: link.source_id,
      initialTarget: link.target_id,
      baseLayerTitle: baseLayer.title,
      layerId: layer.id,
      layerTitle: layer.title,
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
