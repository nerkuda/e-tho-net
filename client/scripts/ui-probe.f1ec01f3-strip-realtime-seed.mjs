#!/usr/bin/env node
/**
 * Фикстура GUI-сценария ошибки f1ec01f3 «Полоса отборов под фокусом после
 * realtime-изменения свойств мыслей отбора сворачивается в меню «⋯»».
 *
 * Стенд `ui-probe-stand.mjs` засеивает сеть, HOME и одну мысль — она становится
 * фокусом сценария. Скрипт готовит:
 *   - собственный тип фокуса «Тип f1ec01f3» (у засеянной мысли типа нет);
 *   - девять типовых отборов на этом типе с длинными именами (как у пользователя:
 *     «Актуальные работы», «Ключевые техпроекты», …) — полоса кнопок, которая
 *     помещается в ширину холста стенда; первый отбор — по умолчанию;
 *   - текстовое свойство «StatusF1ec01f3» и работу-ребёнка фокуса с этим
 *     свойством; отбор по умолчанию — условие «Свойство = v1» — видит работу
 *     строкой результата;
 *   - сценарий меняет значение свойства работы через api (внешняя запись,
 *     событие `property-value.set`): работа выходит из отбора, фоновое
 *     обновление результата перестраивает полосу без смены фокуса.
 *
 * Все запросы — REST напрямую (фикстура стенда идёт мимо прокси).
 * Скрипт ИДЕМПОТЕНТЕН: повторный запуск на том же стенде переиспользует тип,
 * свойство, работу и отборы по точным именам и возвращает значение свойства в
 * исходное «v1».
 *
 * Использование:
 *   node client/scripts/ui-probe.f1ec01f3-strip-realtime-seed.mjs \
 *     --data-dir .tmp/stand/data --network-id <uuid> --center-id <uuid> \
 *     --api http://127.0.0.1:4417/api/v1 --api-key etn_…
 *
 * Печатает JSON: { networkId, focusId, typeId, workId, propertyId, views }.
 */
import path from 'node:path';

const FOCUS_TYPE_NAME = 'Тип f1ec01f3';
const PROPERTY_NAME = 'StatusF1ec01f3';
const VALUE_ACTIVE = 'v1';
const VALUE_DONE = 'v2';
const WORK_TITLE = 'Работа f1ec01f3';

/** Имена отборов типа — как в карточке ошибки (девять длинных кнопок). */
const VIEW_NAMES = [
  'Актуальные работы',
  'Ключевые техпроекты',
  'Требуют согласования',
  'Требуют предполёта',
  'В реализации',
  'Проверяются верификатором',
  'Проверяется заказчиком',
  'Протестировано/проверено',
  'Закрыто',
];

/** Условие отбора: свойство работы равно значению (AST-лист). */
function propertyLeaf(propertyId, value) {
  return JSON.stringify({
    version: 1,
    filter: {
      op: 'and',
      children: [
        {
          entity: { kind: 'property', property_id: propertyId },
          operator: 'eq',
          value,
        },
      ],
    },
  });
}

/** AST-лист структурного условия — форма «Родитель = $thought» (дети фокуса). */
function childrenLeaf() {
  return JSON.stringify({
    version: 1,
    filter: {
      op: 'and',
      children: [{ entity: { kind: 'parents' }, operator: 'eq', value: '$thought' }],
    },
  });
}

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

/** Дети мысли (актуальные, без корзины). */
async function childrenOf(opts, thoughtId) {
  const page = await rest(
    opts,
    'GET',
    `/networks/${opts.networkId}/thoughts/${thoughtId}/neighbors?dir=children&limit=200&show_trash=false`,
  );
  return Array.isArray(page) ? page : (page.items ?? []);
}

/**
 * Свой тип для мысли фокуса: у засеянной стендом мысли `type_id` пуст, а
 * типовой отбор создаётся только на типе. Тип заводится под корневым и
 * назначается фокусу — идемпотентно по имени и по текущему `type_id`.
 */
async function ensureFocusType(opts) {
  const types = await rest(opts, 'GET', `/networks/${opts.networkId}/thought-types`);
  const list = Array.isArray(types) ? types : (types.items ?? []);
  let found = list.find((type) => type.name === FOCUS_TYPE_NAME);
  if (found === undefined) {
    const root = list.find((type) => type.is_root === true);
    found = await rest(opts, 'POST', `/networks/${opts.networkId}/thought-types`, {
      name: FOCUS_TYPE_NAME,
      parent_id: root === undefined ? null : root.id,
    });
  }
  const focus = await rest(opts, 'GET', `/networks/${opts.networkId}/thoughts/${opts.centerId}`);
  if (focus.type_id !== found.id) {
    await rest(opts, 'PATCH', `/networks/${opts.networkId}/thoughts/${opts.centerId}`, {
      type_id: found.id,
    });
  }
  return found.id;
}

/** Текстовое свойство «StatusF1ec01f3» — создать или найти по имени. */
async function ensureProperty(opts) {
  const list = await rest(opts, 'GET', `/networks/${opts.networkId}/properties`);
  const items = Array.isArray(list) ? list : (list.items ?? []);
  const found = items.find((item) => item.name === PROPERTY_NAME);
  if (found !== undefined) return found;
  return rest(opts, 'POST', `/networks/${opts.networkId}/properties`, {
    name: PROPERTY_NAME,
    value_type: 'text',
  });
}

/** Работа-ребёнок фокуса: входит в «родитель = $thought» и в отбор по свойству. */
async function ensureWork(opts, children) {
  const found = children.find((item) => item.title === WORK_TITLE);
  if (found !== undefined) return found;
  return rest(opts, 'POST', `/networks/${opts.networkId}/thoughts`, {
    title: WORK_TITLE,
    parent_id: opts.centerId,
  });
}

/** Типовые отборы типа фокуса (без эффективного набора). */
async function typeViews(opts, typeId) {
  const page = await rest(opts, 'GET', `/networks/${opts.networkId}/thought-types/${typeId}/views`);
  return Array.isArray(page) ? page : (page.items ?? []);
}

/** Довести отбор до целевого определения: создать недостающий, поправить разошедшийся. */
async function ensureView(opts, basePath, existing, spec) {
  const found = existing.find((view) => view.name === spec.name);
  if (found === undefined) {
    const created = await rest(opts, 'POST', basePath, {
      name: spec.name,
      definition: spec.definition,
      position: spec.position,
      is_default: spec.is_default === true,
    });
    existing.push(created);
    return created.id;
  }
  if (found.definition !== spec.definition) {
    await rest(opts, 'PATCH', `${basePath}/${found.id}`, { definition: spec.definition });
  }
  return found.id;
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stdout.write(
      'node client/scripts/ui-probe.f1ec01f3-strip-realtime-seed.mjs ' +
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

  const typeId = await ensureFocusType(opts);
  const property = await ensureProperty(opts);
  const children = await childrenOf(opts, opts.centerId);
  const work = await ensureWork(opts, children);
  // Исходное значение свойства: работа видна в отборе по умолчанию.
  await rest(
    opts,
    'PUT',
    `/networks/${opts.networkId}/thoughts/${work.id}/properties/${PROPERTY_NAME}`,
    { value: VALUE_ACTIVE },
  );

  const basePath = `/networks/${opts.networkId}/thought-types/${typeId}/views`;
  const existing = await typeViews(opts, typeId);
  const viewIds = {};
  const defaultDefinition = propertyLeaf(property.id, VALUE_ACTIVE);
  const fallbackDefinition = childrenLeaf();
  for (const [index, name] of VIEW_NAMES.entries()) {
    const spec = {
      name,
      position: index,
      definition: index === 0 ? defaultDefinition : fallbackDefinition,
      is_default: index === 0,
    };
    viewIds[name] = await ensureView(opts, basePath, existing, spec);
  }

  process.stdout.write(
    `${JSON.stringify({
      networkId: opts.networkId,
      focusId: opts.centerId,
      typeId,
      workId: work.id,
      propertyId: property.id,
      propertyName: PROPERTY_NAME,
      valueActive: VALUE_ACTIVE,
      valueDone: VALUE_DONE,
      views: viewIds,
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
      `ui-probe.f1ec01f3-strip-realtime-seed: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exitCode = 1;
  },
);
