#!/usr/bin/env node
/**
 * Фикстура приёмки 58fa0d00 «живой прогон всех экранов без мыши».
 *
 * Стенд `ui-probe-stand.mjs` сеет НОВУЮ сеть на каждый прогон: HOME + мысль-центр
 * (`--center-id`). Детальным сценариям экранов этого мало:
 *  - «Структуры» (`b628914f`) — дерево с раскрываемыми ветвями (2 ветви, у
 *    первой два потомка);
 *  - «Дневник» (`41ff1b1c`) — две дневные группы (сегодня и вчера) с записями,
 *    чтобы проверить сворачивание дня и переход по записям;
 *  - «Публикации» (`fd8d194d`) — вторая полка и три публикации (сетью сеется
 *    только штатная «Полка»);
 *  - «События» (`8d6bb310`) — журнал активности: события создают сами мутации
 *    фикстуры (мысли, записи, публикации, полки).
 *
 * Сеть прогона всегда новая, поэтому фикстура просто создаёт свои сущности.
 *
 * Использование (аргументы передаёт стенд):
 *   node client/scripts/ui-probe.58fa0d00-screens-seed.mjs \
 *     --api http://127.0.0.1:4417/api/v1 --api-key etn_: \
 *     --network-id <uuid> --center-id <uuid> --data-dir <dir>
 */

import path from 'node:path';

const BRANCH_A = 'Ветка пробы Альфа';
const BRANCH_A1 = 'Ветка пробы Бета';
const BRANCH_A2 = 'Ветка пробы Гамма';
const BRANCH_B = 'Ветка пробы Дельта';
const BRANCH_B1 = 'Ветка пробы Эпсилон';

const RECORD_TODAY_1 = 'Запись пробы: первая за сегодня';
const RECORD_TODAY_2 = 'Запись пробы: вторая за сегодня';
const RECORD_YESTERDAY = 'Запись пробы: вчерашняя';

const SHELF_A = 'Полка пробы А';
const SHELF_B = 'Полка пробы Б';
const PUBLICATIONS = ['Публикация пробы 1', 'Публикация пробы 2', 'Публикация пробы 3'];

/** Аргументы вида `--name value`. */
function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    out[arg.slice(2)] = argv[i + 1];
    i += 1;
  }
  return out;
}

/** REST-вызов: `data` разворачивается, ошибки — исключением. */
async function rest(base, key, method, apiPath, body) {
  const headers = { authorization: `Bearer ${key}` };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${base}${apiPath}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // не-JSON — отдаём как есть
  }
  if (!res.ok) {
    throw new Error(`REST ${method} ${apiPath}: HTTP ${res.status} ${text.slice(0, 300)}`);
  }
  return parsed !== null && typeof parsed === 'object' && 'data' in parsed ? parsed.data : parsed;
}

/** Список из ответа `sendList` (массив или `{ items }`). */
function listOf(page) {
  if (Array.isArray(page)) return page;
  return Array.isArray(page?.items) ? page.items : [];
}

/** Отказ, если каталог данных не изолирован (правило стенда). */
function assertIsolatedDataDir(dataDir) {
  if (!`${dataDir}${path.sep}`.includes(`${path.sep}.tmp${path.sep}`)) {
    throw new Error(`отказ: каталог данных вне .tmp/: ${dataDir}`);
  }
}

/** День в формате ленты: сегодня либо вчера, интервал суток. */
function dayPeriod(daysAgo) {
  const from = new Date();
  from.setHours(0, 0, 0, 0);
  from.setDate(from.getDate() - daysAgo);
  const to = new Date(from.getTime() + 24 * 60 * 60 * 1000 - 1);
  return { now: new Date().toISOString(), from: from.toISOString(), to: to.toISOString() };
}

async function main() {
  const argv = parseArgs(process.argv.slice(2));
  const base = argv.api;
  const key = argv['api-key'];
  const networkId = argv['network-id'];
  const centerId = argv['center-id'];
  const dataDir = argv['data-dir'];
  if (
    typeof base !== 'string' ||
    typeof key !== 'string' ||
    typeof networkId !== 'string' ||
    typeof centerId !== 'string' ||
    typeof dataDir !== 'string'
  ) {
    throw new Error('фикстуре нужны --api, --api-key, --network-id, --center-id, --data-dir');
  }
  assertIsolatedDataDir(dataDir);

  // HOME — корень сети: единственная строка структурного запроса без отбора.
  const rootPage = await rest(base, key, 'POST', `/networks/${networkId}/thoughts/query`, {
    limit: 10,
    offset: 0,
  });
  const home = listOf(rootPage).find((item) => item.title === 'HOME');
  if (home === undefined) throw new Error('в сети не найдена корневая мысль HOME');

  /** Мысль-потомок указанного родителя. */
  const createThought = (title, parentId) =>
    rest(base, key, 'POST', `/networks/${networkId}/thoughts`, {
      title,
      comment: { body_md: `Фикстура 58fa0d00: ${title}` },
      create_link: { direction: 'parent', target_thought_id: parentId },
    });

  const branchA = await createThought(BRANCH_A, centerId);
  const branchA1 = await createThought(BRANCH_A1, branchA.id);
  const branchA2 = await createThought(BRANCH_A2, branchA.id);
  const branchB = await createThought(BRANCH_B, centerId);
  const branchB1 = await createThought(BRANCH_B1, branchB.id);

  /** Хроно-запись (дневниковая запись) на указанный день. */
  const createRecord = async (bodyMd, daysAgo) => {
    const period = dayPeriod(daysAgo);
    return rest(base, key, 'POST', `/networks/${networkId}/comments`, {
      kind: 'chronological',
      title: null,
      body_md: bodyMd,
      valid_from: period.from,
      valid_to: period.to,
      use_time: false,
      targets: [{ owner_type: 'thought', owner_id: home.id }],
    });
  };
  await createRecord(RECORD_TODAY_1, 0);
  await createRecord(RECORD_TODAY_2, 0);
  await createRecord(RECORD_YESTERDAY, 1);

  const shelfA = await rest(base, key, 'POST', `/networks/${networkId}/shelves`, {
    title: SHELF_A,
  });
  const shelfB = await rest(base, key, 'POST', `/networks/${networkId}/shelves`, {
    title: SHELF_B,
  });
  const publications = [];
  for (const title of PUBLICATIONS) {
    publications.push(
      await rest(base, key, 'POST', `/networks/${networkId}/publications`, { title }),
    );
  }
  /** Положить публикацию на полку. */
  const putOnShelf = (shelfId, publicationId) =>
    rest(base, key, 'POST', `/networks/${networkId}/shelves/${shelfId}/items`, {
      publication_id: publicationId,
    });
  await putOnShelf(shelfA.id, publications[0].id);
  await putOnShelf(shelfA.id, publications[1].id);
  await putOnShelf(shelfB.id, publications[2].id);

  process.stdout.write(
    `${JSON.stringify({
      branchAId: branchA.id,
      branchA1Id: branchA1.id,
      branchA2Id: branchA2.id,
      branchBId: branchB.id,
      branchB1Id: branchB1.id,
      shelfAId: shelfA.id,
      shelfBId: shelfB.id,
      publication1Id: publications[0].id,
      publication2Id: publications[1].id,
      publication3Id: publications[2].id,
    })}\n`,
  );
}

main().catch((err) => {
  console.error(
    `[ui-probe.58fa0d00-screens-seed] ${err instanceof Error ? err.message : String(err)}`,
  );
  process.exitCode = 1;
});
