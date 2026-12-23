#!/usr/bin/env node
/**
 * Фикстура GUI-сценария ошибки e77a8aae
 * (`ui-probe.e77a8aae-link-thoughts-realtime.scenario.json`):
 *  • мысль-источник «Источник e77a8aae» под HOME;
 *  • мысль-назначение «Назначение e77a8aae» под источником — структурная
 *    связь источник→назначение открывается хитом поиска по постоянному
 *    комментарию-маркеру «MarkerE77a8aae link comment.» (снимок
 *    `editorTarget.link`; вкладка «Мысли» показывает «Источник» и
 *    «Назначение» по концам связи).
 *
 * Идемпотентна: находит фикстуру по префиксам заголовков (в живых и в
 * корзине); если связь источник→назначение цела — возвращает мысли и связь к
 * исходному состоянию (заголовки, активность, без корзины и начертания, связь
 * активна и без типа, маркер на месте); если целостности нет (прошлый прогон
 * сценария удалил одну из мыслей) — физически удаляет остатки и создаёт
 * фикстуру заново. Печатает JSON `{ sourceId, targetId, linkId }`.
 */
import path from 'node:path';

const MARKER = 'e77a8aae';
const SOURCE_TITLE = 'Источник e77a8aae';
const TARGET_TITLE = 'Назначение e77a8aae';
const LINK_MARKER = 'MarkerE77a8aae link comment.';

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

/** Находит живую мысль с заголовком, начинающимся на `prefix`. */
async function findLive(opts, prefix) {
  for (let offset = 0; ; offset += 100) {
    const page = await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts/query`, {
      limit: 100,
      offset,
      keywords: MARKER,
    });
    const items = asList(page);
    const hit = items.find((t) => typeof t.title === 'string' && t.title.startsWith(prefix));
    if (hit) return hit;
    if (items.length < 100) return null;
  }
}

/** Находит фикстуру в корзине (остатки сорванного прогона). */
async function findInTrash(opts, prefix) {
  const trash = await rest(opts, 'GET', `/networks/${opts.networkId}/trash`);
  const thoughts = Array.isArray(trash?.thoughts) ? trash.thoughts : [];
  return thoughts.find((t) => typeof t.title === 'string' && t.title.startsWith(prefix)) ?? null;
}

async function findFixture(opts, prefix) {
  return (await findLive(opts, prefix)) ?? (await findInTrash(opts, prefix));
}

/** Физически удаляет мысль (через корзину) — для пересоздания фикстуры. */
async function purgeThought(opts, thought) {
  if (thought === null) return;
  try {
    await rest(opts, 'PATCH', `/networks/${opts.networkId}/thoughts/${thought.id}`, {
      marked_for_deletion: true,
    });
  } catch (err) {
    if (err.status !== 404) throw err;
    return;
  }
  try {
    await rest(opts, 'POST', `/networks/${opts.networkId}/trash/purge`, { ids: [thought.id] });
  } catch (err) {
    if (err.status !== 404) throw err;
  }
}

async function groupedLinks(opts, thoughtId) {
  const grouped = await rest(
    opts,
    'GET',
    `/networks/${opts.networkId}/thoughts/${thoughtId}/links?group=type&show_inactive=true&show_trash=true`,
  );
  return [
    ...(grouped?.by_type ?? []).flatMap((g) => g.items ?? []),
    ...(grouped?.untyped_parents ?? []),
    ...(grouped?.untyped_children ?? []),
  ];
}

async function findEdge(opts, sourceId, targetId) {
  const items = await groupedLinks(opts, sourceId);
  return (
    items.find((it) => {
      if (!it.link) return false;
      const other = it.target_thought ?? it.source_thought;
      return other !== undefined && other !== null && other.id === targetId;
    }) ?? null
  );
}

async function ensureLinkMarker(opts, linkId) {
  try {
    await rest(opts, 'POST', `/networks/${opts.networkId}/links/${linkId}/comments`, {
      kind: 'permanent',
      body_md: LINK_MARKER,
    });
  } catch (err) {
    // Дубль постоянного комментария — не ошибка (идемпотентность).
    if (err.status !== 409 && err.status !== 400) throw err;
  }
}

async function resetLink(opts, linkId) {
  const current = await rest(opts, 'GET', `/networks/${opts.networkId}/links/${linkId}`);
  const patch = {};
  if (current?.active !== true) patch.active = true;
  if ((current?.type_id ?? null) !== null) patch.type_id = null;
  if (current?.marked_for_deletion === true) patch.marked_for_deletion = false;
  if (Object.keys(patch).length > 0) {
    await rest(opts, 'PATCH', `/networks/${opts.networkId}/links/${linkId}`, patch);
  }
}

async function resetThought(opts, thought, title) {
  const patch = {};
  if (thought.title !== title) patch.title = title;
  if (thought.active !== true) patch.active = true;
  if (thought.marked_for_deletion === true) patch.marked_for_deletion = false;
  if (thought.font_bold === true) patch.font_bold = null;
  if (Object.keys(patch).length > 0) {
    return rest(opts, 'PATCH', `/networks/${opts.networkId}/thoughts/${thought.id}`, patch);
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

  let source = await findFixture(opts, SOURCE_TITLE);
  let target = await findFixture(opts, TARGET_TITLE);

  let edge = null;
  if (source !== null && target !== null && source.marked_for_deletion !== true) {
    edge = await findEdge(opts, source.id, target.id);
  }

  if (source !== null && target !== null && edge !== null) {
    // Целая фикстура: вернуть к исходному состоянию.
    source = await resetThought(opts, source, SOURCE_TITLE);
    target = await resetThought(opts, target, TARGET_TITLE);
    await resetLink(opts, edge.link.id);
    await ensureLinkMarker(opts, edge.link.id);
    process.stdout.write(
      JSON.stringify({ sourceId: source.id, targetId: target.id, linkId: edge.link.id }) + '\n',
    );
    return 0;
  }

  // Остатки: удалить и создать фикстуру заново.
  await purgeThought(opts, target);
  await purgeThought(opts, source);

  source = await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts`, {
    title: SOURCE_TITLE,
    create_link: { direction: 'parent', target_thought_id: home.id },
  });
  target = await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts`, {
    title: TARGET_TITLE,
    create_link: { direction: 'parent', target_thought_id: source.id },
  });

  edge = await findEdge(opts, source.id, target.id);
  if (edge === null) throw new Error('не найдена структурная связь источник→назначение');
  await resetLink(opts, edge.link.id);
  await ensureLinkMarker(opts, edge.link.id);

  process.stdout.write(
    JSON.stringify({ sourceId: source.id, targetId: target.id, linkId: edge.link.id }) + '\n',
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
