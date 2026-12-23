#!/usr/bin/env node
/**
 * Фикстура GUI-сценариев остатка DoD (е) ошибки e0c0ef0c (пользовательский
 * текст main/preload на en и zh).
 *
 * Готовит на изолированном стенде всё, что нужно сценариям:
 *   - небазовый слой «E2E Layer» и валидный `.etnx`-архив (импорт в слое,
 *     импорт из архива);
 *   - заведомо больший 50 МиБ файл `.etnx` (предел PICK_ETNX_MAX_BYTES),
 *     мусорные `.etnx`/`.zip` (не архив ETN) и отсутствующий путь;
 *   - свойство-ссылка `e0c0-url` (множественное) у центральной мысли с
 *     адресами `javascript:`, `obsidian://` и `http://127.0.0.1:9/…`;
 *   - URL-вложения центральной мысли с теми же адресами (открытие внешней
 *     ссылки из редактора и вложения);
 *   - публикацию «E0C0-PUB» с одной мыслью (экспорт публикации MD/HTML/PDF);
 *   - включённое журналирование сервера (файл журнала для кнопки
 *     «Скачать журнал сервера»).
 *
 * Скрипт идемпотентен: сущности находятся по названию/адресу, файлы
 * перезаписываются. Печатает JSON-строку (последняя строка stdout → `--var`
 * сценария): { layerId, layerTitle, etnxPath, etnxTooLargePath, etnxMissingPath,
 *   etnxGarbageEtnxPath, etnxGarbageZipPath, pubId, pubTitle, urlPropName,
 *   urlJs, urlObsidian, urlHttp, centerId }.
 */
import { existsSync, truncateSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const LAYER_TITLE = 'E2E Layer';
const ARCHIVE_NAME = 'e0c0ef0c-export.etnx';
const TOO_LARGE_NAME = 'e0c0ef0c-too-large.etnx';
const GARBAGE_ETNX_NAME = 'e0c0ef0c-not-etnx.etnx';
const GARBAGE_ZIP_NAME = 'e0c0ef0c-not-etnx.zip';
const PICK_ETNX_MAX_BYTES = 50 * 1024 * 1024;
const PUB_TITLE = 'E0C0-PUB';
const PUB_THOUGHT_TITLE = 'E0C0-PUB thought';
const URL_PROPERTY = 'e0c0-url';
const URL_JS = 'javascript:alert(1)';
const URL_BAD_FILE = 'file://bad host';
const URL_OBSIDIAN = 'obsidian://open?vault=E0C0';
const URL_HTTP = 'http://127.0.0.1:9/e0c0';
const URL_ATTACHMENTS = [
  { url: URL_JS, title: 'E0C0 js link' },
  { url: URL_OBSIDIAN, title: 'E0C0 obsidian link' },
  { url: URL_HTTP, title: 'E0C0 http link' },
];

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
  if (!`${dataDir}${path.sep}`.includes(`${path.sep}.tmp${path.sep}`)) {
    throw new Error(`отказ: каталог данных вне .tmp/: ${dataDir}`);
  }
}

function listOf(page) {
  if (Array.isArray(page)) return page;
  return Array.isArray(page?.items) ? page.items : [];
}

async function listThoughts(opts) {
  const items = [];
  for (let offset = 0; ; offset += 100) {
    const page = await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts/query`, {
      limit: 100,
      offset,
    });
    const chunk = listOf(page);
    items.push(...chunk);
    if (chunk.length < 100) break;
  }
  return items;
}

async function waitJobDone(opts, jobId) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const job = await rest(opts, 'GET', `/jobs/${jobId}`);
    if (job.status === 'done') return job;
    if (job.status === 'failed') throw new Error(`экспорт .etnx завершился ошибкой: ${JSON.stringify(job)}`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error('экспорт .etnx не завершился за отведённое время');
}

async function downloadArchive(opts, jobId) {
  const url = `${opts.api}/jobs/${encodeURIComponent(jobId)}/download`;
  const res = await fetch(url, { headers: { authorization: `Bearer ${opts.apiKey}` } });
  if (!res.ok) throw new Error(`REST GET /jobs/${jobId}/download: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length === 0) throw new Error('скачан пустой .etnx-архив');
  const target = path.join(opts.dataDir, ARCHIVE_NAME);
  writeFileSync(target, buf);
  return { path: target, size: buf.length };
}

/** Файл заданного размера без записи нулей (быстро; содержимое не важно). */
function writeSparseFile(filePath, size) {
  writeFileSync(filePath, '');
  truncateSync(filePath, size);
  return filePath;
}

async function ensureLayer(opts) {
  const layers = listOf(await rest(opts, 'GET', `/networks/${opts.networkId}/layers`));
  return (
    layers.find((item) => item.title === LAYER_TITLE) ??
    (await rest(opts, 'POST', `/networks/${opts.networkId}/layers`, { title: LAYER_TITLE }))
  );
}

async function ensureProperty(opts) {
  const registry = listOf(await rest(opts, 'GET', `/networks/${opts.networkId}/properties`));
  const existing = registry.find((item) => item.name === URL_PROPERTY);
  if (existing !== undefined) return existing;
  await rest(opts, 'POST', `/networks/${opts.networkId}/properties`, {
    name: URL_PROPERTY,
    value_type: 'url',
    config: { multiple: true },
  });
  const next = listOf(await rest(opts, 'GET', `/networks/${opts.networkId}/properties`));
  const created = next.find((item) => item.name === URL_PROPERTY);
  if (created === undefined) throw new Error(`свойство ${URL_PROPERTY} не появилось в реестре`);
  return created;
}

async function ensureAttachment(opts, def) {
  const list = listOf(
    await rest(
      opts,
      'GET',
      `/networks/${opts.networkId}/thoughts/${opts.centerId}/attachments`,
    ),
  );
  const existing = list.find((item) => item.kind === 'url' && item.url === def.url);
  if (existing !== undefined) return existing;
  return rest(opts, 'POST', `/networks/${opts.networkId}/thoughts/${opts.centerId}/attachments`, {
    kind: 'url',
    url: def.url,
    title: def.title,
  });
}

async function ensurePublication(opts, homeId) {
  const found = listOf(
    await rest(opts, 'GET', `/networks/${opts.networkId}/publications?limit=200`),
  ).filter((item) => item.title === PUB_TITLE);
  if (found.length > 1) throw new Error(`в сети ${found.length} публикаций «${PUB_TITLE}»`);
  let thought = (await listThoughts(opts)).find((item) => item.title === PUB_THOUGHT_TITLE);
  if (thought === undefined) {
    thought = await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts`, {
      title: PUB_THOUGHT_TITLE,
      comment: { body_md: 'Текст публикации для пробы экспорта e0c0ef0c.' },
      create_link: { direction: 'parent', target_thought_id: homeId },
    });
  }
  if (found.length === 1) return found[0];
  return rest(opts, 'POST', `/networks/${opts.networkId}/publications`, {
    title: PUB_TITLE,
    title_recipe: {
      keywords: PUB_TITLE,
      keyword_scope: ['title'],
      sort: 'alpha',
      order: 'asc',
    },
  });
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stdout.write(
      'node client/scripts/ui-probe.e0c0ef0c-dod-e-seed.mjs ' +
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

  const layer = await ensureLayer(opts);

  // Валидный .etnx из центральной мысли стенда.
  let archive;
  const existingArchive = path.join(opts.dataDir, ARCHIVE_NAME);
  if (existsSync(existingArchive)) {
    archive = { path: existingArchive, size: 0 };
  } else {
    const started = await rest(opts, 'POST', `/networks/${opts.networkId}/export`, {
      thought_ids: [opts.centerId],
      format: 'etnx',
    });
    await waitJobDone(opts, started.job_id);
    archive = await downloadArchive(opts, started.job_id);
  }

  // Ошибочные файлы импорта.
  const tooLarge = writeSparseFile(
    path.join(opts.dataDir, TOO_LARGE_NAME),
    PICK_ETNX_MAX_BYTES + 1,
  );
  const garbage = Buffer.from('this is not an ETN zip archive\n', 'utf8');
  const garbageEtnx = path.join(opts.dataDir, GARBAGE_ETNX_NAME);
  const garbageZip = path.join(opts.dataDir, GARBAGE_ZIP_NAME);
  writeFileSync(garbageEtnx, garbage);
  writeFileSync(garbageZip, garbage);
  const missing = path.join(opts.dataDir, 'e0c0ef0c-missing.etnx');

  // Свойство-ссылка (множественное) и URL-вложения центральной мысли.
  await ensureProperty(opts);
  await rest(
    opts,
    'PUT',
    `/networks/${opts.networkId}/thoughts/${opts.centerId}/properties/${encodeURIComponent(URL_PROPERTY)}`,
    { value: [URL_JS, URL_BAD_FILE, URL_OBSIDIAN, URL_HTTP] },
  );
  for (const def of URL_ATTACHMENTS) {
    await ensureAttachment(opts, def);
  }

  // Публикация для экспорта (меню карточки: MD/HTML/PDF).
  const thoughts = await listThoughts(opts);
  const home = thoughts.find((item) => item.title === 'HOME');
  if (home === undefined) throw new Error('в сети не найдена корневая мысль HOME');
  const pub = await ensurePublication(opts, home.id);

  // Журнал сервера: включённый флаг сразу создаёт файл (WARN об изменении).
  const logging = await rest(opts, 'PUT', '/system/logging', { enabled: true });
  const logFiles = Array.isArray(logging?.files) ? logging.files.length : 0;

  process.stdout.write(
    `ui-probe-seed e0c0ef0c-dod-e: слой «${layer.title}», архив ${archive.path}, ` +
      `публикация ${pub.id}, журнал сервера файлов=${logFiles}\n`,
  );
  process.stdout.write(
    `${JSON.stringify({
      layerId: layer.id,
      layerTitle: layer.title,
      etnxPath: archive.path,
      etnxTooLargePath: tooLarge,
      etnxMissingPath: missing,
      etnxGarbageEtnxPath: garbageEtnx,
      etnxGarbageZipPath: garbageZip,
      pubId: pub.id,
      pubTitle: PUB_TITLE,
      urlPropName: URL_PROPERTY,
      urlJs: URL_JS,
      urlBadFile: URL_BAD_FILE,
      urlObsidian: URL_OBSIDIAN,
      urlHttp: URL_HTTP,
      centerId: opts.centerId,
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
      `ui-probe-seed e0c0ef0c-dod-e: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exitCode = 1;
  });
