#!/usr/bin/env node
/**
 * Фикстура GUI-сценария ошибки 4c0204f6 (команды мысли на «Структурах» обязаны
 * называть мысль её именем, а не идентификатором).
 *
 * Стенд засеивает сеть (HOME + мысль `{{thoughtId}}` — центр карты фокуса).
 * Скрипт достраивает цепочку под центром:
 *
 *   HOME → центр (`--center-id`) → «Середина 4c0204f6» → «Цель 4c0204f6»
 *
 * Смысл: цель — ВНУК центра, поэтому её нет ни в фокусе карты, ни в его зонах
 * (родители/дети/соседи), и имя цели не может прийти из кэша облачков карты.
 * Каретка дерева «Структур» встаёт на цель; команды «Добавить дочернюю мысль»,
 * «Удалить» и «События» обязаны назвать цель её именем.
 *
 * Все запросы — REST напрямую (мимо прокси). Скрипт идемпотентен: повторный
 * запуск переиспользует сущности по заголовку. Последняя строка stdout —
 * JSON-объект переменных сценария (`{{middleId}}`, `{{targetName}}` и т.д.).
 */
import path from 'node:path';

const MIDDLE_TITLE = 'Середина 4c0204f6';
const TARGET_TITLE = 'Цель 4c0204f6';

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

/** Список из ответа `sendList` (массив или `{ items }`). */
function listOf(page) {
  if (Array.isArray(page)) return page;
  return Array.isArray(page?.items) ? page.items : [];
}

/** Дети мысли (REST neighbors, dir=children) — только для идемпотентности. */
async function childrenOf(opts, thoughtId) {
  const page = await rest(
    opts,
    'GET',
    `/networks/${opts.networkId}/thoughts/${thoughtId}/neighbors?dir=children&limit=100`,
  );
  return listOf(page);
}

/** Создать дочернюю мысль (идемпотентность обеспечивает вызывающий). */
async function createChild(opts, title, parentId) {
  return rest(opts, 'POST', `/networks/${opts.networkId}/thoughts`, {
    title,
    comment: { body_md: `Имя в командах «Структур» (4c0204f6): ${title}` },
    create_link: { direction: 'parent', target_thought_id: parentId },
  });
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stdout.write(
      'node client/scripts/ui-probe.4c0204f6-seed.mjs ' +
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

  // 1. Центр карты — по id (пустой query отдаёт только HOME и сирот, §15.3).
  const center = await rest(opts, 'GET', `/networks/${opts.networkId}/thoughts/${opts.centerId}`);

  // 2. Цепочка центр → середина → цель: цель вне фокуса карты и его зон.
  // Повторный запуск переиспользует сущности по заголовку среди детей.
  let created = 0;
  let middle = (await childrenOf(opts, center.id)).find((item) => item.title === MIDDLE_TITLE);
  if (middle === undefined) {
    middle = await createChild(opts, MIDDLE_TITLE, center.id);
    created += 1;
  }
  let target = (await childrenOf(opts, middle.id)).find((item) => item.title === TARGET_TITLE);
  if (target === undefined) {
    target = await createChild(opts, TARGET_TITLE, middle.id);
    created += 1;
  }

  process.stdout.write(
    `ui-probe-seed 4c0204f6: цепочка «${center.title}» → «${middle.title}» → ` +
      `«${target.title}», создано мыслей ${created}\n`,
  );
  // Переменные сценария: стенд разбирает последнюю JSON-строку stdout.
  process.stdout.write(
    `${JSON.stringify({
      centerId: center.id,
      centerName: center.title,
      middleId: middle.id,
      middleName: middle.title,
      targetId: target.id,
      targetName: target.title,
    })}\n`,
  );
  return 0;
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    process.stderr.write(
      `ui-probe-seed 4c0204f6: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exitCode = 1;
  });
