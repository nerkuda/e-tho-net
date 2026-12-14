#!/usr/bin/env node
/**
 * Сид GUI-сценария задачи 3e106642 «Настройки сети: пометка длинных значений и
 * рекомендуемые пределы» (шаги 4–9 сценария c7cae353).
 *
 * Сеть с сохранённым `description` 900 знаков через GUI/REST не создать:
 * серверный предел — 600 (требование 2da0e70e). Такое значение — исторические
 * данные, пережившие ограничение, поэтому фикстура правит ИЗОЛИРОВАННУЮ БД
 * стенда напрямую (тот же приём, что в `ui-probe.6d78ccab-parent-filter-seed.mjs`).
 *
 * Стенд `ui-probe-stand.mjs` засеивает сеть, HOME и одну мысль-фокус. Скрипт:
 *   1. ставит сети `description` из ровно 900 знаков Unicode (891 «о» и
 *      префикс «3e106642 ») прямым UPDATE `_system.db`;
 *   2. проверяет через REST, что сервер действительно отдаёт 900 знаков.
 *
 * «Правила» 7000 и текст HOME 5000 сценарий вводит через GUI и сохраняет —
 * здесь их не засеваем: шаги 7–8 проверяют именно ввод и сохранение.
 * Скрипт ИДЕМПОТЕНТЕН: повторный запуск ставит то же значение.
 *
 * Использование:
 *   node client/scripts/ui-probe.3e106642-network-limits-seed.mjs \
 *     --data-dir .tmp/3e106642/stand/data \
 *     --network-id <uuid> --center-id <uuid> \
 *     --api http://127.0.0.1:4417/api/v1 --api-key etn_…
 *
 * Печатает JSON: { networkId, descriptionLength, marker }.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

/**
 * `better-sqlite3` клиентского workspace собран под Electron и в обычном Node 22
 * не загружается — берём серверную копию (собрана под Node).
 */
function loadSqlite() {
  const serverCopy = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '..',
    '..',
    'server',
    'node_modules',
    'better-sqlite3',
  );
  try {
    return require(serverCopy);
  } catch {
    return require('better-sqlite3');
  }
}

const Database = loadSqlite();

/** Маркер фикстуры в описании: по нему проба отличает своё значение. */
const MARKER = '3e106642 ';
/** Ровно 900 знаков Unicode: префикс-маркер + 891 «о». */
const DESCRIPTION_LENGTH = 900;
const DESCRIPTION = MARKER + 'о'.repeat(DESCRIPTION_LENGTH - [...MARKER].length);

/**
 * Длинные тексты для шагов ввода: сценарий подставляет их в `text` шаг через
 * переменные стенда. Строки живут здесь, а не в JSON сценария, чтобы не
 * раздувать файл прогона и держать состав фикстуры в одном месте.
 */
const CONVENTIONS_7000 = 'п'.repeat(7_000);
/** 14 000 сверх 7000 — рост выше технического предела 20 000 блокируется. */
const OVER_TECHNICAL = 'ж'.repeat(14_000);
const HOME_5000 = 'т'.repeat(5_000);
/**
 * Замена выделенного: 900 → Ctrl+A → 700. Новое значение КОРОЧЕ фактического,
 * поэтому проходит фильтр роста, но пометка «600» остаётся (решение предполёта
 * 14.12.2026, кейс сценария c7cae353). */
const PASTE_700 = 'я'.repeat(700);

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

function assertIsolatedDataDir(dataDir) {
  const tmpMarker = `${path.sep}.tmp${path.sep}`;
  if (!`${dataDir}${path.sep}`.includes(tmpMarker)) {
    throw new Error(`отказ: каталог данных вне .tmp/: ${dataDir}`);
  }
}

async function rest(opts, method, apiPath) {
  const res = await fetch(`${opts.api}${apiPath}`, {
    method,
    headers: { authorization: `Bearer ${opts.apiKey}` },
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

/**
 * Ставит `description` сети прямым UPDATE изолированной БД стенда: штатный
 * `PATCH /networks/{id}` значение длиннее 600 отклоняет (требование 2da0e70e).
 */
function seedLongDescription(dataDir, networkId) {
  const dbPath = path.join(dataDir, '_system.db');
  const db = new Database(dbPath, { fileMustExist: true });
  try {
    const row = db.prepare('SELECT description FROM networks WHERE id = ?').get(networkId);
    if (row === undefined) {
      throw new Error(`сеть ${networkId} не найдена в _system.db стенда`);
    }
    if (row.description !== DESCRIPTION) {
      db.prepare('UPDATE networks SET description = ?, updated_at = ? WHERE id = ?').run(
        DESCRIPTION,
        new Date().toISOString(),
        networkId,
      );
    }
    const saved = db.prepare('SELECT description FROM networks WHERE id = ?').get(networkId);
    return [...String(saved.description)].length;
  } finally {
    db.close();
  }
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stdout.write(
      'node client/scripts/ui-probe.3e106642-network-limits-seed.mjs ' +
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

  const descriptionLength = seedLongDescription(opts.dataDir, opts.networkId);
  if (descriptionLength !== DESCRIPTION_LENGTH) {
    throw new Error(`в БД ${descriptionLength} знаков описания, ожидалось ${DESCRIPTION_LENGTH}`);
  }
  // Сервер читает сеть из БД на каждый запрос — подтверждаем фактический ответ.
  const network = await rest(opts, 'GET', `/networks/${opts.networkId}`);
  const served = [...String(network.description ?? '')].length;
  if (served !== DESCRIPTION_LENGTH) {
    throw new Error(`REST отдаёт ${served} знаков описания, ожидалось ${DESCRIPTION_LENGTH}`);
  }

  process.stdout.write(
    `${JSON.stringify({
      networkId: opts.networkId,
      centerId: opts.centerId,
      descriptionLength: served,
      marker: MARKER,
      conventions7000: CONVENTIONS_7000,
      overTechnical: OVER_TECHNICAL,
      home5000: HOME_5000,
      paste700: PASTE_700,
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
      `ui-probe.3e106642-network-limits-seed: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exitCode = 1;
  },
);
