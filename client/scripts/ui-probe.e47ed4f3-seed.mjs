#!/usr/bin/env node
/**
 * Фикстура GUI-сценария ошибки e47ed4f3
 * (`ui-probe.e47ed4f3-mentions-panel-heights.scenario.json`).
 *
 * Вкладка «Упоминания» штатной мысли стенда (`--center-id`, заголовок по
 * умолчанию «Проба стенда») должна получить ДЛИННУЮ группу «Упоминания в
 * тексте» и две пустые группы: «Ссылки на мысль» и «Публикации». Скрипт
 * создаёт 26 мыслей-упоминателей, у каждой — постоянный комментарий с
 * заголовком центральной мысли (поиск упоминаний в тексте идёт по
 * постоянным комментариям чужих мыслей). Ни одна строка не содержит явной
 * ссылки `[[#id]]`, поэтому «Ссылки на мысль» остаются пустыми; публикаций
 * в свежей сети стенда нет — «Публикации» тоже пусты.
 *
 * Мысли-упоминатели создаются без структурных связей (сироты): холст фокуса
 * остаётся прежним (HOME и центральная мысль), лишние облачка не мешают
 * сценарию.
 *
 * Скрипт ИДЕМПОТЕНТЕН: находит уже созданные мысли по префиксу заголовка и
 * досоздаёт только недостающие. Отказывается работать вне каталога `.tmp/` —
 * живые данные пользователя и полигон он трогать не должен.
 *
 * Использование:
 *   node client/scripts/ui-probe.e47ed4f3-seed.mjs \
 *     --data-dir .tmp/e47ed4f3/stand/data \
 *     --network-id <uuid> --center-id <uuid> \
 *     --api http://127.0.0.1:4417/api/v1 --api-key etn_…
 *
 * Печатает JSON: { centerTitle, mentionTotal, mentionCount, created }.
 */
import path from 'node:path';

/** Сколько мыслей-упоминателей должно быть в группе «Упоминания в тексте». */
const MENTION_TOTAL = 26;
/** Префикс заголовков мыслей-упоминателей (по нему же идемпотентность). */
const TITLE_PREFIX = 'Упоминатель e47ed4f3-';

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

/** Список из ответа (`sendList`: массив или `{ items }`). */
function listOf(page) {
  if (Array.isArray(page)) return page;
  return Array.isArray(page?.items) ? page.items : [];
}

/** Требование изоляции стенда: каталог данных обязан быть внутри `.tmp/`. */
function assertIsolatedDataDir(dataDir) {
  const tmpMarker = `${path.sep}.tmp${path.sep}`;
  if (!`${dataDir}${path.sep}`.includes(tmpMarker)) {
    throw new Error(`отказ: каталог данных вне .tmp/: ${dataDir}`);
  }
}

/** Все активные мысли сети (для идемпотентности по заголовкам). */
async function loadThoughts(opts) {
  const all = [];
  for (let offset = 0; ; offset += 100) {
    const page = await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts/query`, {
      active: true,
      limit: 100,
      offset,
    });
    const items = listOf(page);
    all.push(...items);
    if (items.length < 100) break;
  }
  return all;
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stdout.write(
      'node client/scripts/ui-probe.e47ed4f3-seed.mjs --data-dir <dir> --network-id <uuid> ' +
        '--center-id <uuid> --api <url> --api-key <key>\n',
    );
    return 0;
  }
  for (const key of ['dataDir', 'networkId', 'centerId', 'api', 'apiKey']) {
    if (typeof opts[key] !== 'string' || opts[key] === '') {
      throw new Error(`не задан --${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`);
    }
  }
  assertIsolatedDataDir(opts.dataDir);

  const center = await rest(
    opts,
    'GET',
    `/networks/${opts.networkId}/thoughts/${opts.centerId}`,
  );
  if (center === null || typeof center !== 'object' || typeof center.title !== 'string') {
    throw new Error(`центральная мысль стенда ${opts.centerId} не найдена или без заголовка`);
  }
  const centerTitle = center.title;

  const thoughts = await loadThoughts(opts);
  const existing = new Set(
    thoughts
      .map((item) => item?.title)
      .filter((title) => typeof title === 'string' && title.startsWith(TITLE_PREFIX)),
  );
  if (existing.size > MENTION_TOTAL) {
    throw new Error(
      `в стенде уже ${existing.size} мыслей с префиксом «${TITLE_PREFIX}» ` +
        `(цель ${MENTION_TOTAL}) — каталог не чист, поднимите свежий стенд`,
    );
  }

  let created = 0;
  for (let i = 1; i <= MENTION_TOTAL; i += 1) {
    const number = String(i).padStart(2, '0');
    const title = `${TITLE_PREFIX}${number}`;
    if (existing.has(title)) continue;
    const body =
      `Постоянный комментарий ${title}. ` +
      `Упоминание мысли «${centerTitle}» в тексте: строка ${number} длинного списка ` +
      'для проверки высоты панелей вкладки «Упоминания».';
    await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts`, {
      title,
      comment: { body_md: body },
    });
    created += 1;
  }

  // Контроль фактической выдачи сервера: группа «Упоминания в тексте» должна
  // содержать все MENTION_TOTAL владельческих строк (строк-записей нет).
  const hits = listOf(
    await rest(
      opts,
      'GET',
      `/networks/${opts.networkId}/thoughts/${opts.centerId}/mentions`,
    ),
  );
  const ownerTitles = new Set(
    hits
      .filter((hit) => hit?.kind !== 'record' && hit?.owner_type === 'thought')
      .map((hit) => hit.title)
      .filter((title) => typeof title === 'string' && title.startsWith(TITLE_PREFIX)),
  );
  const mentionCount = ownerTitles.size;
  if (mentionCount < MENTION_TOTAL) {
    throw new Error(
      `сервер вернул ${mentionCount} упоминаний из ожидаемых ${MENTION_TOTAL} ` +
        `(заголовок центральной мысли «${centerTitle}»): проверьте сид`,
    );
  }

  process.stdout.write(
    `${JSON.stringify({ centerTitle, mentionTotal: MENTION_TOTAL, mentionCount, created })}\n`,
  );
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    process.stderr.write(
      `ui-probe.e47ed4f3-seed: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exitCode = 1;
  },
);
