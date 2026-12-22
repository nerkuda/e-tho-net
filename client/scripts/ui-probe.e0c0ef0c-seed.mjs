#!/usr/bin/env node
/**
 * Фикстура GUI-сценария ошибки e0c0ef0c (пользовательский текст main и
 * preload всегда на русском при интерфейсе en и zh): слой «E2E Layer» и
 * `.etnx`-архив, экспортированный из засеянной мысли стенда.
 *
 * Стенд засеивает сеть (HOME + мысль `{{thoughtId}}` с постоянным
 * комментарием). Скрипт:
 *   - создаёт (идемпотентно по заголовку) небазовый слой «E2E Layer» под
 *     основой — импорт `.etnx` в сессии этого слоя пишет в слой, и сценарий
 *     проверяет локализованный результат (задача f74a9e57: временная мера
 *     отказа в слое снята);
 *   - запускает REST-экспорт мысли `{{thoughtId}}` в формат `etnx`, дожидается
 *     готовности задания и скачивает архив в изолированный каталог данных
 *     стенда (`e0c0ef0c-export.etnx`).
 *
 * Печатает JSON-строку (последняя строка stdout становится `--var` сценария):
 *   { layerId, layerTitle, etnxPath, centerId }
 *
 * Все запросы — REST напрямую (мимо прокси). Скрипт отказывается работать вне
 * каталога `.tmp/`.
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';

const LAYER_TITLE = 'E2E Layer';
const ARCHIVE_NAME = 'e0c0ef0c-export.etnx';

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
  if (!res.ok) {
    throw new Error(`REST GET /jobs/${jobId}/download: HTTP ${res.status}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length === 0) throw new Error('скачан пустой .etnx-архив');
  const target = path.join(opts.dataDir, ARCHIVE_NAME);
  writeFileSync(target, buf);
  return { path: target, size: buf.length };
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stdout.write(
      'node client/scripts/ui-probe.e0c0ef0c-seed.mjs ' +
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

  // 1. Небазовый слой под основой (идемпотентно по заголовку).
  const layers = listOf(await rest(opts, 'GET', `/networks/${opts.networkId}/layers`));
  const layer =
    layers.find((item) => item.title === LAYER_TITLE) ??
    (await rest(opts, 'POST', `/networks/${opts.networkId}/layers`, { title: LAYER_TITLE }));

  // 2. Экспорт засеянной мысли в `.etnx` (REST-задание + скачивание файла).
  const started = await rest(opts, 'POST', `/networks/${opts.networkId}/export`, {
    thought_ids: [opts.centerId],
    format: 'etnx',
  });
  const job = await waitJobDone(opts, started.job_id);
  const archive = await downloadArchive(opts, started.job_id);

  process.stdout.write(
    `ui-probe-seed e0c0ef0c: слой «${layer.title}» (${layer.id}), ` +
      `архив ${archive.path} (${archive.size} байт, job ${job.job_id})\n`,
  );
  process.stdout.write(
    `${JSON.stringify({
      layerId: layer.id,
      layerTitle: layer.title,
      etnxPath: archive.path,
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
    process.stderr.write(`ui-probe-seed e0c0ef0c: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  });
