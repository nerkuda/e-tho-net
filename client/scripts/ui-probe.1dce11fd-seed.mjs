#!/usr/bin/env node
/**
 * Фикстура GUI-пробы задачи 1dce11fd «Экранные панели хрома: верхняя строка и
 * нижняя панель».
 *
 * Стенд `ui-probe-stand.mjs` сеет одну сеть (HOME + мысль-центр). Для сценариев
 * `cca74e9a` (2+ вкладки сетей) и `af1e715a` (2+ чипа истории) нужно больше:
 *  - вторая сеть — чтобы открыть второй таб (появляется `{{netB}}`, `{{nameB}}`);
 *  - вторая мысль в сети пробы — чтобы в истории посещений было две записи и
 *    полоса истории показала чипы (`{{secondThoughtId}}`, `{{secondThoughtTitle}}`).
 *
 * Идемпотентность: сеть и мысль ищутся по имени; повторный запуск не плодит
 * дубликаты (правило стенда: фикстура не меняет поведение прогона).
 *
 * Использование (аргументы передаёт стенд):
 *   node client/scripts/ui-probe.1dce11fd-seed.mjs \
 *     --api http://127.0.0.1:4417/api/v1 --api-key etn_: \
 *     --network-id <uuid> --center-id <uuid>
 */

const NETWORK_B_NAME = 'Сеть для 1dce11fd';
const SECOND_THOUGHT_TITLE = 'Вторая мысль пробы 1dce11fd';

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
  if (parsed !== null && typeof parsed === 'object' && 'data' in parsed) return parsed.data;
  return parsed;
}

async function main() {
  const argv = parseArgs(process.argv.slice(2));
  const api = argv.api;
  const key = argv['api-key'];
  const networkId = argv['network-id'];
  if (typeof api !== 'string' || typeof key !== 'string' || typeof networkId !== 'string') {
    throw new Error('фикстуре нужны --api, --api-key и --network-id (их передаёт стенд)');
  }

  const networks = await rest(api, key, 'GET', '/networks');
  const list = Array.isArray(networks) ? networks : (networks.items ?? []);
  const existing = list.find((net) => net.display_name === NETWORK_B_NAME);
  const netB =
    existing ?? (await rest(api, key, 'POST', '/networks', { display_name: NETWORK_B_NAME }));

  // Вторая мысль в сети пробы (для двух чипов истории). Тип не задаём —
  // сервер берёт тип по умолчанию сети; имя уникально в пределах прогона.
  const second = await rest(api, key, 'POST', `/networks/${networkId}/thoughts`, {
    title: SECOND_THOUGHT_TITLE,
  });

  // Последняя строка stdout — JSON: стенд превращает скаляры в `--var`.
  process.stdout.write(
    `${JSON.stringify({
      netB: netB.id,
      nameB: NETWORK_B_NAME,
      secondThoughtId: second.id,
      secondThoughtTitle: SECOND_THOUGHT_TITLE,
    })}\n`,
  );
}

main().catch((err) => {
  console.error(`[ui-probe.1dce11fd-seed] ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
