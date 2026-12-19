#!/usr/bin/env node
/**
 * Сид GUI-сценария задачи ad682693 «Фоновый цвет карты мыслей как вариант
 * оформления фона» (версия 0.17.3).
 *
 * Стенд `ui-probe-stand.mjs` уже засеял сеть A («GUI-стенд») и HOME. Скрипт
 * готовит фикстуру сценария:
 *   • сеть B того же пользователя — проверка, что настройка фона карты
 *     хранится парой «пользователь × сеть» и не протекает в другую сеть;
 *   • второго пользователя (не администратор) и делаёт его участником сети A —
 *     проверка, что у другого пользователя своя настройка фона;
 *   • пачку дочерних мыслей HOME — зона детей становится прокручиваемой, и
 *     сценарий может проверить, что прокрутка/зум карты не сдвигают фон.
 *
 * Использование:
 *   node client/scripts/ui-probe.ad682693-canvas-background-seed.mjs \
 *     --data-dir .tmp/... --network-id <uuid A> --center-id <uuid мысли стенда> \
 *     --api http://127.0.0.1:4417/api/v1 --api-key etn_…
 *
 * Печатает JSON: { networkB, networkBName, secondUserId, secondApiKey }.
 */
import path from 'node:path';

const NETWORK_B_NAME = 'Сеть B ad682693 canvas background';
const CHILD_COUNT = 72;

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

function assertIsolatedDataDir(dataDir) {
  const tmpMarker = `${path.sep}.tmp${path.sep}`;
  if (!`${dataDir}${path.sep}`.includes(tmpMarker)) {
    throw new Error(`отказ: каталог данных вне .tmp/: ${dataDir}`);
  }
}

async function listOf(opts, apiPath) {
  const value = await rest(opts, 'GET', apiPath);
  return Array.isArray(value) ? value : (value.items ?? []);
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stdout.write(
      'node client/scripts/ui-probe.ad682693-canvas-background-seed.mjs ' +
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

  // --- сеть B --------------------------------------------------------------
  const networks = await listOf(opts, '/networks');
  const existing = networks.filter((item) => item.display_name === NETWORK_B_NAME);
  if (existing.length > 1) {
    throw new Error(`в стенде ${existing.length} сетей «${NETWORK_B_NAME}» — каталог не чист`);
  }
  const networkB =
    existing.length === 1
      ? existing[0]
      : await rest(opts, 'POST', '/networks', { display_name: NETWORK_B_NAME });

  // --- второй пользователь (не админ), участник сети A ---------------------
  const username = `canvasbg-${Date.now().toString(36)}`;
  const created = await rest(opts, 'POST', '/admin/users', {
    username,
    display_name: 'Второй пользователь ad682693',
    is_admin: false,
  });
  const secondUserId = created?.user?.id;
  const secondApiKey = created?.key?.key;
  if (typeof secondUserId !== 'string' || typeof secondApiKey !== 'string') {
    throw new Error(`POST /admin/users не вернул пользователя и ключ: ${JSON.stringify(created)}`);
  }
  await rest(opts, 'POST', `/networks/${opts.networkId}/members`, { user_id: secondUserId });

  // --- прокручиваемая зона детей HOME --------------------------------------
  const items = await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts/query`, { limit: 50 });
  const list = Array.isArray(items) ? items : (items.items ?? []);
  const home = list.find((item) => item.title === 'HOME');
  if (home === undefined) throw new Error('в сети стенда не найдена корневая мысль HOME');
  const homeId = home.id;
  for (let i = 1; i <= CHILD_COUNT; i += 1) {
    await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts`, {
      title: `Проба фона ${i}`,
      comment: { body_md: `Дочерняя мысль HOME для прокрутки зоны (${i}).` },
      create_link: { direction: 'parent', target_thought_id: homeId },
    });
  }

  process.stdout.write(
    `${JSON.stringify({ networkB: networkB.id, networkBName: NETWORK_B_NAME, secondUserId, secondApiKey })}\n`,
  );
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    process.stderr.write(
      `ui-probe.ad682693-canvas-background-seed: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exitCode = 1;
  },
);
