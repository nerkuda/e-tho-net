#!/usr/bin/env node
/**
 * Фикстура GUI-сценария `ui-probe.d90a5e64-comment-insert-commands` (0.17.2,
 * ошибка d90a5e64: четыре команды меню поля комментария — записи реестра).
 *
 * Готовит ровно то, без чего сценарий не воспроизводим на чистом стенде:
 *  - тип мысли `D90A5E64 Тип с шаблоном` с непустым `comment_template_md` —
 *    условие команды «Вставить текст шаблона из типа мысли»;
 *  - тип назначается засеянной мысли стенда (`--center-id`): её комментарий
 *    открыт в редакторе, поэтому команда шаблона применима;
 *  - вторая мысль `D90A5E64 Мысль для ссылки` — цель команд «Вставить ссылку
 *    на мысль» и «Вставить трансклюзию мысли» (диалог выбора находит её по
 *    точному имени);
 *  - публикация `D90A5E64 Публикация` — цель команды «Вставить ссылку на
 *    публикацию…».
 *
 * Идемпотентна: всё находится по имени и перезаписывается. Запросы — REST
 * напрямую. Печатает JSON `{ templateText, partnerId, partnerTitle,
 * publicationId, publicationTitle }` — стенд передаёт его сценарию как `--var`.
 *
 *   node client/scripts/ui-probe-stand.mjs \
 *     --scenario client/scripts/ui-probe.d90a5e64-comment-insert-commands.scenario.json \
 *     --scenario-seed client/scripts/ui-probe.d90a5e64-comment-insert-commands-seed.mjs \
 *     --server-language ru --out .tmp/d90a5e64/out
 */
import path from 'node:path';

const TYPE_NAME = 'D90A5E64 Тип с шаблоном';
const TEMPLATE = 'Шаблон комментария d90a5e64';
const PARTNER_TITLE = 'D90A5E64 Мысль для ссылки';
const PUBLICATION_TITLE = 'D90A5E64 Публикация';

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

/** Список из ответа (массив или `{ items }`). */
function listOf(page) {
  if (Array.isArray(page)) return page;
  return Array.isArray(page?.items) ? page.items : [];
}

/** Одна сущность по названию (неоднозначный стенд — отказ). */
function single(items, title, what) {
  const found = items.filter((item) => item.title === title);
  if (found.length > 1) {
    throw new Error(`в сети ${found.length} ${what} «${title}» — каталог не чист`);
  }
  return found[0] ?? null;
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stdout.write(
      'node client/scripts/ui-probe.d90a5e64-comment-insert-commands-seed.mjs ' +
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

  // 1. Тип мысли с шаблоном комментария (идемпотентно по имени).
  const types = listOf(await rest(opts, 'GET', `/networks/${opts.networkId}/thought-types`));
  let type = types.find((item) => item.name === TYPE_NAME);
  if (type === undefined) {
    type = await rest(opts, 'POST', `/networks/${opts.networkId}/thought-types`, {
      name: TYPE_NAME,
      comment_template_md: TEMPLATE,
    });
  } else {
    type = await rest(opts, 'PATCH', `/networks/${opts.networkId}/thought-types/${type.id}`, {
      comment_template_md: TEMPLATE,
    });
  }

  // 2. Тип — засеянной мысли стенда (её комментарий видит сценарий).
  await rest(opts, 'PATCH', `/networks/${opts.networkId}/thoughts/${opts.centerId}`, {
    type_id: type.id,
  });

  // 3. HOME — родитель второй мысли.
  // Предел страницы запроса — 100 (контракт `POST /thoughts/query`): стенд
  // засевает несколько мыслей, HOME гарантированно на первой странице.
  const page = listOf(
    await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts/query`, { limit: 100 }),
  );
  const home = page.find((item) => item.title === 'HOME');
  if (home === undefined) throw new Error('в сети не найдена корневая мысль HOME');

  // 4. Вторая мысль — цель ссылки/трансклюзии (идемпотентно по заголовку).
  let partner = single(page, PARTNER_TITLE, 'мыслей');
  if (partner === null) {
    partner = await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts`, {
      title: PARTNER_TITLE,
      create_link: { direction: 'parent', target_thought_id: home.id },
    });
  }

  // 5. Публикация — цель «Вставить ссылку на публикацию…».
  const publications = listOf(
    await rest(opts, 'GET', `/networks/${opts.networkId}/publications?limit=200`),
  );
  let publication = single(publications, PUBLICATION_TITLE, 'публикаций');
  if (publication === null) {
    publication = await rest(opts, 'POST', `/networks/${opts.networkId}/publications`, {
      title: PUBLICATION_TITLE,
    });
  }

  process.stdout.write(
    `${JSON.stringify({
      templateText: TEMPLATE,
      partnerId: partner.id,
      partnerTitle: PARTNER_TITLE,
      publicationId: publication.id,
      publicationTitle: PUBLICATION_TITLE,
    })}\n`,
  );
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    process.stderr.write(
      `ui-probe.d90a5e64-comment-insert-commands-seed: ${
        err instanceof Error ? err.message : String(err)
      }\n`,
    );
    process.exitCode = 1;
  },
);
