#!/usr/bin/env node
/**
 * Фикстура GUI-сценария ошибки 5e2ea541
 * (`ui-probe.5e2ea541-editor-realtime-update.scenario.json`):
 *  • мысль-цель «Realtime target 5e2ea541» под HOME — открывается кликом по
 *    облачку (снимок `editorTarget.thought`);
 *  • структурная связь HOME↔цель с постоянным комментарием-маркером
 *    «Marker5e2ea541 link comment.» — открывается хитом поиска (снимок
 *    `editorTarget.link`);
 *  • тип мысли «5e2ea541 Type» и тип связи «5e2ea541 forward / 5e2ea541 reverse»
 *    (создаётся свойством-связью) — для внешней смены типа.
 *
 * Идемпотентна: находит или создаёт сущности по именам и возвращает цель к
 * исходному состоянию (название, без типа, связь активна, без типа), иначе
 * повторный прогон сценария на тех же данных разъедется с ожиданиями.
 * Печатает JSON `{ targetId, linkId, thoughtTypeId, linkTypeId }`.
 */
import path from 'node:path';

const TITLE = 'Realtime target 5e2ea541';
const EXTERNAL_TITLE = 'External 5e2ea541';
const MARKER = 'Marker5e2ea541 link comment.';
const THOUGHT_TYPE = '5e2ea541 Type';
const LINK_PROPERTY = '5e2ea541 link type';
const LINK_FORWARD = '5e2ea541 forward';
const LINK_REVERSE = '5e2ea541 reverse';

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

async function ensureThoughtType(opts) {
  const list = asList(await rest(opts, 'GET', `/networks/${opts.networkId}/thought-types`));
  const existing = list.find((t) => t.name === THOUGHT_TYPE);
  if (existing) return existing;
  return rest(opts, 'POST', `/networks/${opts.networkId}/thought-types`, { name: THOUGHT_TYPE });
}

async function ensureLinkType(opts) {
  const props = asList(await rest(opts, 'GET', `/networks/${opts.networkId}/properties`));
  const existingProp = props.find((p) => p.name === LINK_PROPERTY && p.value_type === 'link');
  if (!existingProp) {
    await rest(opts, 'POST', `/networks/${opts.networkId}/properties`, {
      name: LINK_PROPERTY,
      value_type: 'link',
      config: { show_on_map: true },
      name_forward: LINK_FORWARD,
      name_reverse: LINK_REVERSE,
    });
  }
  const linkTypes = asList(await rest(opts, 'GET', `/networks/${opts.networkId}/link-types`));
  const pair = linkTypes.find((t) => t.name_forward === LINK_FORWARD);
  if (!pair) throw new Error('не найден тип связи свойства-связи 5e2ea541');
  return pair;
}

async function main(argv) {
  const opts = parseArgs(argv);
  for (const required of ['dataDir', 'networkId', 'centerId', 'api', 'apiKey']) {
    if (opts[required] === undefined) throw new Error(`не задан --${required}`);
  }
  assertIsolatedDataDir(opts.dataDir);

  // 0. HOME сети (корневая мысль) — `--center-id` стенда это засеянная мысль,
  //    а не HOME; целевую мысль вешаем на HOME, чтобы она была в зоне фокуса.
  const homePage = await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts/query`, {
    limit: 50,
  });
  const home = asList(homePage).find((t) => t.is_root === true || t.title === 'HOME');
  if (!home) throw new Error('в сети не найдена корневая мысль HOME');

  // 1. Целевая мысль под HOME (идемпотентно — ищем по исходному или
  //    внешнему заголовку, который оставляет после себя сценарий).
  let target = (await findThoughtByTitle(opts, TITLE)) ?? (await findThoughtByTitle(opts, EXTERNAL_TITLE));
  if (!target) {
    target = await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts`, {
      title: TITLE,
      create_link: { direction: 'parent', target_thought_id: home.id },
    });
  } else {
    const reset = {};
    if (target.title !== TITLE) reset.title = TITLE;
    if ((target.type_id ?? null) !== null) reset.type_id = null;
    if (target.active !== true) reset.active = true;
    if (Object.keys(reset).length > 0) {
      target = await rest(opts, 'PATCH', `/networks/${opts.networkId}/thoughts/${target.id}`, reset);
    }
  }

  // 2. Структурная связь HOME↔цель (группированный список связей HOME).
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
  const hit = items.find((it) => {
    const other = it.target_thought ?? it.source_thought;
    return it.link && other && other.id === target.id;
  });
  if (!hit) throw new Error('не найдена структурная связь HOME↔цель');
  const linkId = hit.link.id;
  const linkReset = {};
  if (hit.link.active !== true) linkReset.active = true;
  if ((hit.link.type_id ?? null) !== null) linkReset.type_id = null;
  if (Object.keys(linkReset).length > 0) {
    await rest(opts, 'PATCH', `/networks/${opts.networkId}/links/${linkId}`, linkReset);
  }

  // 3. Постоянный комментарий-маркер на связи (для поиска; дубль — не ошибка).
  try {
    await rest(opts, 'POST', `/networks/${opts.networkId}/links/${linkId}/comments`, {
      kind: 'permanent',
      body_md: MARKER,
    });
  } catch (err) {
    if (err.status !== 409 && err.status !== 400) throw err;
  }

  // 4. Типы для внешней смены типа мысли и связи.
  const thoughtType = await ensureThoughtType(opts);
  const linkType = await ensureLinkType(opts);

  process.stdout.write(
    JSON.stringify({
      targetId: target.id,
      linkId,
      thoughtTypeId: thoughtType.id,
      linkTypeId: linkType.id,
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
