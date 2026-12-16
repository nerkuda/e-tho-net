#!/usr/bin/env node
/**
 * Фикстура GUI-сценария `ui-probe.dea01588-publication-hierarchy` (0.17.2,
 * задача dea01588; тех.проект 02fb2f17; ADR 82f99976/421dc47d; требование
 * e20746ec).
 *
 * Готовит ОДНУ публикацию «ИЕРАРХИЯ-ПРОБА»:
 *  - рецепт заголовков — AST-тело с условием «Родители — в иерархии — по
 *    выбранным типам связей» и непустым набором `{include_untyped: true}`
 *    (без конкретных id: стенд не зависит от каталога типов связей). Это
 *    делает доступной кнопку «Взять типы из условия рецепта»;
 *  - `section_hierarchy` — NULL: сценарий переключает режимы и проверяет
 *    автосохранение, поэтому повторный прогон обязан начинать с прежнего
 *    поведения (структурные связи).
 *
 * Идемпотентна: публикация находится по названию, рецепт и настройка
 * перезаписываются. Запросы — REST напрямую (мимо прокси задержки). Печатает
 * JSON `{ pubId }` — стенд передаёт его сценарию как `--var`.
 *
 *   node client/scripts/ui-probe-stand.mjs \
 *     --scenario client/scripts/ui-probe.dea01588-publication-hierarchy.scenario.json \
 *     --scenario-seed client/scripts/ui-probe.dea01588-publication-hierarchy-seed.mjs
 */
import path from 'node:path';

const TITLE = 'ИЕРАРХИЯ-ПРОБА';

/**
 * AST-рецепт: лист «Родители» режима `link_types` с набором «связь без типа».
 * Набор непуст (правило `filterHierarchyLinkTypesEmpty`), id типов не нужны.
 */
const RECIPE = {
  version: 1,
  filter: {
    op: 'and',
    children: [
      {
        entity: { kind: 'parents' },
        operator: 'in_hierarchy',
        mode: 'link_types',
        link_types: { type_ids: [], include_untyped: true },
      },
    ],
  },
  sort: [],
};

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

/** Публикация по названию (неоднозначный стенд — отказ). */
async function findPublication(opts, title) {
  const found = listOf(
    await rest(opts, 'GET', `/networks/${opts.networkId}/publications?limit=200`),
  ).filter((item) => item.title === title);
  if (found.length > 1) {
    throw new Error(`в сети ${opts.networkId} ${found.length} публикаций «${title}» — каталог не чист`);
  }
  return found[0] ?? null;
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stdout.write(
      'node client/scripts/ui-probe.dea01588-publication-hierarchy-seed.mjs ' +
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

  const existing = await findPublication(opts, TITLE);
  const pub =
    existing === null
      ? await rest(opts, 'POST', `/networks/${opts.networkId}/publications`, {
          title: TITLE,
          title_recipe: RECIPE,
        })
      : await rest(opts, 'PATCH', `/networks/${opts.networkId}/publications/${existing.id}`, {
          title_recipe: RECIPE,
          // Сброс настройки: PATCH с null возвращает прежнее поведение (NULL).
          section_hierarchy: null,
        });

  process.stdout.write(`${JSON.stringify({ pubId: pub.id })}\n`);
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    process.stderr.write(
      `ui-probe.dea01588-publication-hierarchy-seed: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exitCode = 1;
  },
);
