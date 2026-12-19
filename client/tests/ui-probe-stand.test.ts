/**
 * Юнит-тесты чистых функций стенда (`client/scripts/ui-probe-stand.mjs`,
 * задача 38ef87cc): разбор аргументов и извлечение API-key из вывода `etn init`.
 * Импорт модуля не поднимает стенд — точка входа защищена проверкой прямого
 * вызова.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import {
  applyDeclaredStandFlags,
  applyServerLanguage,
  buildProbeArgs,
  collectProbeVars,
  muteGateResult,
  normalizeLanguageTag,
  parseArgs,
  parseDelaySeedRule,
  parseFixtureVars,
  parseInitKey,
  readReportStepWindows,
  readScenarioLogRules,
  readScenarioStandFlags,
  resolveDelaySeedPath,
  resolveLogRuleVars,
  scenarioStubVarNames,
  serverLogViolations,
  substituteProbeVars,
  waitAuthReady,
} from '../scripts/ui-probe-stand.mjs';
import {
  STUB_MARK,
  buildDialogQueue,
  buildShellQueue,
  patchMainSource,
  prepareStubApp,
  stubEnvKeys,
} from '../scripts/ui-probe-stand-stub.mjs';
import {
  createWsMuteFilter,
  delayForUrl,
  matchDelayRule,
  needsDelay,
  startDelayProxy,
} from '../scripts/ui-probe-delay-proxy.mjs';

test('parseArgs: значения по умолчанию', () => {
  const opts = parseArgs([]);
  assert.equal(opts.scenario, null);
  assert.equal(opts.dataFrom, null);
  assert.equal(opts.serverPort, 0);
  assert.equal(opts.cdpPort, 0);
  assert.equal(opts.seed, true);
  assert.equal(opts.seedName, 'GUI-стенд');
  assert.equal(opts.keep, false);
  assert.equal(opts.help, false);
  assert.deepEqual(opts.delaySeedRules, []);
  assert.equal(opts.muteWsEvent, '');
  assert.equal(opts.failSeedPath, '');
  assert.equal(opts.failSeedStatus, 404);
});

test('parseArgs: --fail-seed-status — статус подмены, только вместе с путём', () => {
  const opts = parseArgs(['--fail-seed-path', 'thoughts/x/focus', '--fail-seed-status', '500']);
  assert.equal(opts.failSeedPath, 'thoughts/x/focus');
  assert.equal(opts.failSeedStatus, 500);
  assert.throws(
    () => parseArgs(['--fail-seed-status', '500']),
    /требует --fail-seed-path/,
    'статус без пути не имеет смысла',
  );
  assert.throws(
    () => parseArgs(['--fail-seed-path', 'p', '--fail-seed-status', '302']),
    /400\.\.599/,
  );
});

test('parseArgs: --server-language задаёт язык стенда и проверяет тег', () => {
  assert.equal(parseArgs([]).serverLanguage, null, 'без флага язык сервера не трогаем');
  assert.equal(parseArgs(['--server-language', 'ru']).serverLanguage, 'ru');
  assert.equal(parseArgs(['--server-language', 'en-US']).serverLanguage, 'en-US');
  assert.throws(
    () => parseArgs(['--server-language', 'русский']),
    /языковой тег/,
    'не тег — ошибка разбора, а не молчаливый пропуск',
  );
  assert.throws(() => parseArgs(['--server-language']), /требует значения/);
});

test('applyServerLanguage: ставит язык через REST и сверяет ответ сервера', async () => {
  const requests: Array<{ method: string; url: string; language: unknown }> = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      const parsed = body === '' ? null : (JSON.parse(body) as { language?: unknown });
      requests.push({ method: req.method ?? '', url: req.url ?? '', language: parsed?.language });
      const language = parsed?.language ?? 'en';
      res.writeHead(200, { 'content-type': 'application/json' });
      // Сервер отвечает тем, что принял: сверка ответа — часть флага.
      res.end(JSON.stringify({ data: { language } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as net.AddressInfo).port;
  try {
    assert.equal(await applyServerLanguage(`http://127.0.0.1:${port}/api/v1`, 'etn_x', 'ru'), 'ru');
    assert.deepEqual(requests, [
      { method: 'PUT', url: '/api/v1/admin/settings/language', language: 'ru' },
    ]);
    // Сервер не принял язык — прогон не должен молча идти на прежнем.
    const stubborn = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: { language: 'en' } }));
    });
    await new Promise<void>((resolve) => stubborn.listen(0, '127.0.0.1', resolve));
    const stubbornPort = (stubborn.address() as net.AddressInfo).port;
    try {
      await assert.rejects(
        () => applyServerLanguage(`http://127.0.0.1:${stubbornPort}/api/v1`, 'etn_x', 'ru'),
        /сервер сообщил язык «en»/,
      );
    } finally {
      await new Promise<void>((resolve) => stubborn.close(() => resolve()));
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('--server-language: регистр и «_» не важны — EN/Ru/en_US (c73bcb60)', async () => {
  // Флаг нормализует тег на входе: `EN` и `Ru` — валидные теги того же языка.
  assert.equal(parseArgs(['--server-language', 'EN']).serverLanguage, 'en');
  assert.equal(parseArgs(['--server-language', 'Ru']).serverLanguage, 'ru');
  assert.equal(parseArgs(['--server-language', 'en_US']).serverLanguage, 'en-US');
  assert.equal(normalizeLanguageTag(' Ru '), 'ru');

  // Сервер канонизирует тег сам (Intl.getCanonicalLocales, ADR daab6ac4 §2):
  // ответ «en» на заказ «EN» — тот же язык, а не «сервер проигнорировал флаг».
  const asked: unknown[] = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      const parsed = body === '' ? null : (JSON.parse(body) as { language?: string });
      asked.push(parsed?.language);
      const language = Intl.getCanonicalLocales(String(parsed?.language ?? 'en'))[0]!;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: { language } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as net.AddressInfo).port;
  try {
    const base = `http://127.0.0.1:${port}/api/v1`;
    assert.equal(await applyServerLanguage(base, 'etn_x', 'EN'), 'en');
    assert.equal(await applyServerLanguage(base, 'etn_x', 'Ru'), 'ru');
    assert.equal(await applyServerLanguage(base, 'etn_x', 'en_us'), 'en-US');
    assert.deepEqual(asked, ['en', 'ru', 'en-US']);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('parseArgs: сценарий, порты, флаги, сид', () => {
  const opts = parseArgs([
    '--scenario',
    's.json',
    '--server-port',
    '4405',
    '--cdp-port',
    '9340',
    '--no-seed',
    '--seed-name',
    'Проба',
    '--seed-title',
    'Мысль',
    '--seed-comment',
    'текст',
    '--keep',
  ]);
  assert.equal(opts.scenario, path.resolve('s.json'));
  assert.equal(opts.serverPort, 4405);
  assert.equal(opts.cdpPort, 9340);
  assert.equal(opts.seed, false);
  assert.equal(opts.seedName, 'Проба');
  assert.equal(opts.seedTitle, 'Мысль');
  assert.equal(opts.seedComment, 'текст');
  assert.equal(opts.keep, true);
});

test('parseArgs: --data-from и --api-key; ошибки на неизвестном и порте', () => {
  const opts = parseArgs(['--data-from', 'dir', '--api-key', 'etn_x']);
  assert.equal(opts.apiKey, 'etn_x');
  assert.throws(() => parseArgs(['--bogus']), /неизвестный аргумент/);
  assert.throws(() => parseArgs(['--server-port', '70000']), /65535/);
  assert.throws(() => parseArgs(['--scenario']), /требует значения/);
});

test('parseInitKey: извлекает ключ etn_… из вывода init', () => {
  const log = 'ETN инициализирован.\n\nПервичный API-key:\n  etn_0123456789abcdef0123456789abcdef\n';
  assert.equal(parseInitKey(log), 'etn_0123456789abcdef0123456789abcdef');
  assert.throws(() => parseInitKey('нет ключа'), /не удалось извлечь/);
});

test('waitAuthReady: ждёт приём ключа и падает на прикладном отказе (a08eea45)', async () => {
  // Health отвечает раньше авторизации: стенд обязан дождаться 200 на /me,
  // иначе клиент холодного старта получает 401 malformed_token (флейк 3 из 12).
  const requests: Array<{ url: string; authorization: string | undefined }> = [];
  const server = http.createServer((req, res) => {
    requests.push({ url: req.url ?? '', authorization: req.headers.authorization });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data: { id: 'u1' } }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as net.AddressInfo).port;
  try {
    assert.equal(await waitAuthReady(`http://127.0.0.1:${port}/api/v1`, 'etn_key', 5000), true);
    assert.deepEqual(requests, [{ url: '/api/v1/me', authorization: 'Bearer etn_key' }]);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  // Отказ прикладного уровня повторять бессмысленно: ключ стенда битый или
  // сервер чужой — падаем сразу, с телом ответа в диагностике.
  const reject = http.createServer((_req, res) => {
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end('{"error":{"code":"UNAUTHORIZED"}}');
  });
  await new Promise<void>((resolve) => reject.listen(0, '127.0.0.1', resolve));
  const rejectPort = (reject.address() as net.AddressInfo).port;
  try {
    await assert.rejects(
      () => waitAuthReady(`http://127.0.0.1:${rejectPort}/api/v1`, 'etn_bad', 5000),
      /сервер отверг ключ стенда: HTTP 401/,
    );
  } finally {
    await new Promise<void>((resolve) => reject.close(() => resolve()));
  }
});

test('buildProbeArgs: со сценарием содержит --scenario и подстановки id', () => {
  const opts = parseArgs(['--scenario', 's.json', '--out', 'out']);
  const seed = {
    networkId: 'n1',
    networkName: 'Сеть',
    homeId: 'h1',
    thoughtId: 't1',
  };
  const args = buildProbeArgs(
    opts,
    { cdp: 9455, serverRoot: 'http://127.0.0.1:4455', apiBase: 'http://127.0.0.1:4455/api/v1' },
    seed,
    'etn_key',
  );
  assert.ok(args.includes('--scenario'));
  assert.equal(args[args.indexOf('--scenario') + 1], opts.scenario);
  assert.ok(args.includes('--var'));
  assert.ok(args.includes('thoughtId=t1'));
  assert.equal(args.includes('--api-key') ? args[args.indexOf('--api-key') + 1] : null, 'etn_key');
  assert.equal(args.some((arg) => arg === null || arg === undefined), false);
});

test('parseFixtureVars: JSON фикстуры становится переменными сценария', () => {
  const stdout = [
    'фикстура: засеваю данные',
    '{"pubId":"p1","networkId":"n1","index":2,"fresh":true}',
    '',
  ].join('\n');
  assert.deepEqual(parseFixtureVars(stdout), { pubId: 'p1', networkId: 'n1', index: '2', fresh: 'true' });
});

test('parseFixtureVars: берётся последний JSON-объект, не-скаляры и пустышки отброшены', () => {
  const stdout = [
    '{"old":"первый"}',
    '{"pubId":"p2","nested":{"id":"x"},"list":[1,2],"empty":"","nil":null}',
  ].join('\n');
  assert.deepEqual(parseFixtureVars(stdout), { pubId: 'p2' }, 'подставляются только скаляры');
});

test('parseFixtureVars: без JSON-объекта переменных нет (прогон не выдумывает id)', () => {
  for (const stdout of ['', 'только лог', '[1,2]', 'null', '"строка"']) {
    assert.deepEqual(parseFixtureVars(stdout), {}, `stdout «${stdout}»`);
  }
});

test('buildProbeArgs: переменные фикстуры идут в --var последними', () => {
  const opts = parseArgs(['--scenario', 's.json']);
  const seed = { networkId: 'n1', networkName: 'Сеть', homeId: 'h1', thoughtId: 't1' };
  const args = buildProbeArgs(
    opts,
    { cdp: 9455, serverRoot: 'http://127.0.0.1:4455', apiBase: 'http://127.0.0.1:4455/api/v1' },
    seed,
    'etn_key',
    { pubId: 'p1' },
  );
  assert.equal(args.filter((arg) => arg === '--var').length, 9, '4 общие + 4 стенда + 1 фикстуры');
  assert.equal(args[args.lastIndexOf('--var') + 1], 'pubId=p1', 'id фикстуры подставлен');
});

test('buildProbeArgs: интерактив (scenario=null) без --scenario и без null-аргументов', () => {
  const opts = parseArgs([]);
  const args = buildProbeArgs(
    opts,
    { cdp: 9455, serverRoot: 'http://127.0.0.1:4455', apiBase: 'http://127.0.0.1:4455/api/v1' },
    null,
    'etn_key',
  );
  assert.equal(args.includes('--scenario'), false);
  assert.equal(args.some((arg) => arg === null || arg === undefined), false);
  // Печатная команда строится из тех же аргументов — «.includes» по null не падает.
  assert.doesNotThrow(() => args.map((arg) => arg.includes(' ')));
});

test('parseArgs: --delay-seed-ms (простой и с ошибкой)', () => {
  assert.equal(parseArgs([]).delaySeedMs, 0);
  assert.equal(parseArgs(['--delay-seed-ms', '3000']).delaySeedMs, 3000);
  assert.throws(() => parseArgs(['--delay-seed-ms', 'fast']), /0\.\.600000/);
  assert.throws(() => parseArgs(['--delay-seed-ms']), /требует значения/);
});

// Парное требование «--delay-seed-path требует --delay-seed-ms» проверяет
// `main` стенда (parseArgs значений не связывает) — здесь только разбор значения.
test('parseArgs: --delay-seed-path (пусто по умолчанию, значение, пропущенное значение)', () => {
  assert.equal(parseArgs([]).delaySeedPath, '');
  assert.equal(
    parseArgs(['--delay-seed-ms', '3000', '--delay-seed-path', '/thoughts/resolve']).delaySeedPath,
    '/thoughts/resolve',
  );
  assert.throws(() => parseArgs(['--delay-seed-path']), /требует значения/);
});

test('parseArgs: --delay-seed-response-limit (0 по умолчанию, значение, требует правила)', () => {
  assert.equal(parseArgs([]).responseSeedLimit, 0);
  const opts = parseArgs([
    '--delay-seed-response-rule',
    '4000:thoughts/x/properties',
    '--delay-seed-response-limit',
    '2',
  ]);
  assert.equal(opts.responseSeedLimit, 2);
  assert.equal(opts.responseSeedRules.length, 1);
  assert.throws(
    () => parseArgs(['--delay-seed-response-limit', '2']),
    /--delay-seed-response-rule/,
  );
});

test('parseArgs: --fail-seed-path (пусто по умолчанию, значение, пропущенное значение)', () => {
  assert.equal(parseArgs([]).failSeedPath, '');
  assert.equal(
    parseArgs(['--fail-seed-path', 'thoughts/resolve']).failSeedPath,
    'thoughts/resolve',
  );
  assert.throws(() => parseArgs(['--fail-seed-path']), /требует значения/);
});

test('needsDelay: pathFilter сужает задержку до конкретного ожидания', () => {
  const id = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const resolve = `/api/v1/networks/${id}/thoughts/resolve`;
  const focus = `/api/v1/networks/${id}/thoughts/x/focus`;
  assert.equal(needsDelay(resolve, id, '/thoughts/resolve'), true);
  assert.equal(needsDelay(focus, id, '/thoughts/resolve'), false);
  // Без фильтра задерживается вся медленная сеть, как раньше.
  assert.equal(needsDelay(focus, id), true);
  assert.equal(needsDelay(focus, id, ''), true);
});

test('needsDelay: медленная сеть — только по сегменту /<networkId>/', () => {
  const id = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  assert.equal(needsDelay(`/api/v1/networks/${id}/thoughts`, id), true);
  assert.equal(needsDelay(`/api/v1/networks/${id}`, id), true);
  assert.equal(needsDelay('/api/v1/networks/other/thoughts', id), false);
  // Похожий префикс id не считается своей сетью (сегмент целиком).
  assert.equal(needsDelay(`/api/v1/networks/${id}x/thoughts`, id), false);
  assert.equal(needsDelay('/api/v1/health', id), false);
  assert.equal(needsDelay(undefined, id), false);
  assert.equal(needsDelay('/api/v1/networks/x/', ''), false);
});

test('needsDelay: сеть в query network_id=<id> — маршрут картинки фона (5b06611e)', () => {
  const id = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const wallpaper = `/api/v1/users/me/wallpaper?network_id=${id}`;
  // Маршруты без id в пути несут сеть только в query: без этого правила
  // отказ/задержка картинки фона стендом не моделировались (замечание 5b06611e).
  assert.equal(needsDelay(wallpaper, id, 'users/me/wallpaper'), true);
  assert.equal(needsDelay(`/api/v1/users/me/wallpaper/raw?network_id=${id}`, id), true);
  assert.equal(needsDelay(`/api/v1/users/me/wallpaper?foo=1&network_id=${id}`, id), true);
  // Чужая сеть, похожий префикс id и пустое значение — не своя сеть.
  assert.equal(needsDelay('/api/v1/users/me/wallpaper?network_id=other', id), false);
  assert.equal(needsDelay(`/api/v1/users/me/wallpaper?network_id=${id}x`, id), false);
  assert.equal(needsDelay('/api/v1/users/me/wallpaper?network_id=', id), false);
  assert.equal(needsDelay('/api/v1/users/me/wallpaper', id), false);
});

test('resolveDelaySeedPath: id засеянных сущностей подставляются в путь фильтра', () => {
  const seed = {
    networkId: 'net-1',
    networkName: 'Сеть',
    homeId: 'home-1',
    thoughtId: 'thought-1',
  };
  // Сценарий гонки фокуса (1656ef58) знает мысль только как seed-id.
  assert.equal(
    resolveDelaySeedPath('/thoughts/{{thoughtId}}/focus', seed),
    '/thoughts/thought-1/focus',
  );
  assert.equal(
    resolveDelaySeedPath('/networks/{{networkId}}/thoughts/{{homeId}}/focus', seed),
    '/networks/net-1/thoughts/home-1/focus',
  );
  // Пустой фильтр и отсутствие сида (интерактивный стенд) — без изменений.
  assert.equal(resolveDelaySeedPath('', seed), '');
  assert.equal(resolveDelaySeedPath('/thoughts/resolve', null), '/thoughts/resolve');
});

test('parseDelaySeedRule: <ms>:<путь>, ошибки на пустом пути и мусоре', () => {
  assert.deepEqual(parseDelaySeedRule('6000:views/parentsof6d78ccab'), {
    delayMs: 6000,
    path: 'views/parentsof6d78ccab',
  });
  // Разделитель — ПЕРВОЕ двоеточие: остальное принадлежит пути.
  assert.deepEqual(parseDelaySeedRule('1500:a:b'), { delayMs: 1500, path: 'a:b' });
  assert.throws(() => parseDelaySeedRule('6000:'), /путь обязателен/);
  assert.throws(() => parseDelaySeedRule('views/x'), /<ms>:<путь>/);
  assert.throws(() => parseDelaySeedRule('x:views'), /целое/);
});

test('parseArgs: повторяемые --delay-seed-rule', () => {
  const opts = parseArgs([
    '--delay-seed-rule',
    '6000:views/a',
    '--delay-seed-rule',
    '1500:views/b',
  ]);
  assert.deepEqual(opts.delaySeedRules, [
    { delayMs: 6000, path: 'views/a' },
    { delayMs: 1500, path: 'views/b' },
  ]);
});

test('parseArgs: повторяемые --delay-seed-response-rule (задержка ответа)', () => {
  assert.deepEqual(parseArgs([]).responseSeedRules, []);
  assert.deepEqual(
    parseArgs([
      '--delay-seed-response-rule',
      '4000:thoughts/{{thoughtId}}/properties',
      '--delay-seed-response-rule',
      '1000:thought-types',
    ]).responseSeedRules,
    [
      { delayMs: 4000, path: 'thoughts/{{thoughtId}}/properties' },
      { delayMs: 1000, path: 'thought-types' },
    ],
  );
  assert.throws(() => parseArgs(['--delay-seed-response-rule']), /требует значения/);
  // Формат тот же: без пути — ошибка разбора, а не молчаливая задержка всех путей.
  assert.throws(
    () => parseArgs(['--delay-seed-response-rule', '4000']),
    /<ms>:<путь>/,
  );
});

test('matchDelayRule: rule.method сужает правило до метода запроса (da7bbb53)', () => {
  const id = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const read = `/api/v1/networks/${id}/thoughts/t1/properties`;
  const mutation = `/api/v1/networks/${id}/thoughts/t1/properties/Tags`;
  const rules = [{ delayMs: 5000, pathFilter: 'properties', method: 'GET' }];
  assert.equal(matchDelayRule(read, id, rules, 'GET'), 0, 'GET-чтение придержано');
  assert.equal(
    matchDelayRule(mutation, id, rules, 'DELETE'),
    -1,
    'DELETE «Очистить» не придержан: иначе мутация завершается после снимка',
  );
  assert.equal(delayForUrl(mutation, id, rules, 'DELETE'), null);
  // Правило без method совпадает с любым методом (поведение до круга 4).
  assert.equal(matchDelayRule(mutation, id, [{ delayMs: 1, pathFilter: 'properties' }], 'DELETE'), 0);
});

test('parseArgs: --delay-seed-response-method ограничивает правила ответа', () => {
  const opts = parseArgs([
    '--delay-seed-response-rule',
    '5000:thoughts/{{thoughtId}}/properties',
    '--delay-seed-response-method',
    'get',
  ]);
  assert.equal(opts.responseSeedMethod, 'GET');
  assert.throws(
    () => parseArgs(['--delay-seed-response-method', 'GET']),
    /требует --delay-seed-response-rule/,
  );
  assert.throws(
    () =>
      parseArgs([
        '--delay-seed-response-rule',
        '1:x',
        '--delay-seed-response-method',
        'G3T',
      ]),
    /HTTP-метод/,
  );
});

test('delayForUrl: правило B короче A, GET набора не задерживается', () => {
  const id = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const a = `/api/v1/networks/${id}/thoughts/f/views/parentsof6d78ccab/run`;
  const b = `/api/v1/networks/${id}/thoughts/f/views/childrenof6d78ccab/run`;
  const list = `/api/v1/networks/${id}/thoughts/f/views?include_effective=true`;
  const rules = [
    { delayMs: 6000, pathFilter: 'views/parentsof6d78ccab' },
    { delayMs: 1500, pathFilter: 'views/childrenof6d78ccab' },
  ];
  assert.equal(delayForUrl(a, id, rules), 6000);
  // B ждёт меньше A: при старте B после A ответ B приходит РАНЬШЕ — это и
  // есть воспроизведение гонки «поздний A» (замечание круга 2 к 6d78ccab).
  assert.equal(delayForUrl(b, id, rules), 1500);
  assert.equal(delayForUrl(list, id, rules), null, 'GET эффективного набора не задержан');
  assert.equal(matchDelayRule(a, id, rules), 0);
  assert.equal(matchDelayRule(b, id, rules), 1);
  assert.equal(matchDelayRule(list, id, rules), -1);
  // URL чужой сети — не задерживается ни одним правилом.
  assert.equal(delayForUrl(a, 'other-network', rules), null);
  // Первое совпадение выигрывает: широкое правило раньше узкого.
  assert.equal(delayForUrl(a, id, [{ delayMs: 100, pathFilter: 'views/' }, ...rules]), 100);
});

test('serverLogViolations: absent/present и некорректная регулярка', () => {
  const bad = '{"url":"/api/v1/networks/b/chronicle/query","status":422}';
  const ok = '{"url":"/api/v1/networks/b/chronicle/query","status":200}';
  const log = [bad, ok].join('\n');
  assert.deepEqual(
    serverLogViolations(log, { absent: ['"status":500'], present: ['"status":200'] }),
    [],
  );
  // Нарушение несёт счётчик и первые совпавшие строки: по ним видно, СКОЛЬКО
  // и КАКИЕ запросы нарушили гейт (ошибка 58c55bb9).
  assert.deepEqual(serverLogViolations(log, { absent: ['"status":422'] }), [
    { kind: 'absent', pattern: '"status":422', count: 1, matches: [bad] },
  ]);
  assert.deepEqual(serverLogViolations(log, { present: ['"status":201'] }), [
    { kind: 'present', pattern: '"status":201', count: 0, matches: [] },
  ]);
  assert.throws(() => serverLogViolations(log, { absent: ['['] }), /некорректное регулярное/);
});

test('serverLogViolations: atMost — предел числа совпадений (b213cf60)', () => {
  const line = '{"url":"/api/v1/networks/n/thoughts/resolve","status":200}';
  const log = [line, line, line].join('\n');
  const pattern = '"url":"[^"]*/thoughts/resolve","status":200';
  // В пределах предела — нарушений нет; выше — нарушение с max и счётчиком.
  assert.deepEqual(serverLogViolations(log, { atMost: [{ pattern, max: 3 }] }), []);
  assert.deepEqual(serverLogViolations(log, { atMost: [{ pattern, max: 2 }] }), [
    { kind: 'atMost', pattern, max: 2, count: 3, matches: [line, line, line] },
  ]);
  // Чужие пути в счёт не идут — но ноль совпадений теперь НАРУШЕНИЕ:
  // вакуумный гейт (опечатка в pattern) не должен давать зелёный прогон
  // (замечание верификатора к b213cf60).
  assert.deepEqual(
    serverLogViolations('{"url":"/api/v1/networks/n/thoughts","status":200}', {
      atMost: [{ pattern, max: 0 }],
    }),
    [{ kind: 'atMost', pattern, max: 0, count: 0, matches: [] }],
  );
});

test('serverLogViolations: atMost без совпадений — вакуумный гейт (b213cf60)', () => {
  const pattern = '"url":"[^"]*/thoughts/resolve","status":200';
  const log = '{"url":"/api/v1/networks/n/thoughts","status":200}';
  // Правило с опечаткой/несовпавшим путём обязано краснеть: иначе гейт
  // «не больше N запросов» молча зелёный при нуле наблюдений.
  assert.deepEqual(serverLogViolations(log, { atMost: [{ pattern, max: 10 }] }), [
    { kind: 'atMost', pattern, max: 10, count: 0, matches: [] },
  ]);
});

test('serverLogViolations: atOnly — ровно N совпадений в окне времени шага', () => {
  const inWindow =
    '{"level":30,"time":1500,"method":"GET","url":"/api/v1/me","status":200,"msg":"request completed"}';
  const early =
    '{"level":30,"time":500,"method":"GET","url":"/api/v1/me","status":200,"msg":"request completed"}';
  const late =
    '{"level":30,"time":2500,"method":"GET","url":"/api/v1/me","status":200,"msg":"request completed"}';
  const pattern = '"url":"/api/v1/me"';
  const steps = [{ name: 'probe-window', startedAtMs: 1000, endedAtMs: 2000 }];
  // Ровно одно совпадение в окне шага — чисто; строки до и после окна не
  // считаются (at-фильтр времени: лог читается только за окно шага).
  assert.deepEqual(
    serverLogViolations([early, inWindow, late].join('\n'), {
      atOnly: [{ pattern, step: 'probe-window', count: 1 }],
    }, steps),
    [],
  );
  // 2 совпадения в окне при ожидании 1 — нарушение со счётчиком и ожиданием.
  assert.deepEqual(
    serverLogViolations([inWindow, inWindow].join('\n'), {
      atOnly: [{ pattern, step: 'probe-window', count: 1 }],
    }, steps),
    [
      {
        kind: 'atOnly',
        pattern,
        step: 'probe-window',
        expected: 1,
        count: 2,
        matches: [inWindow, inWindow],
      },
    ],
  );
  // 0 в окне (совпадения только вне окна) при ожидании 1 — нарушение.
  assert.deepEqual(
    serverLogViolations([early, late].join('\n'), {
      atOnly: [{ pattern, step: 'probe-window', count: 1 }],
    }, steps),
    [
      { kind: 'atOnly', pattern, step: 'probe-window', expected: 1, count: 0, matches: [] },
    ],
  );
  // Ожидание 0 — законное правило: в окне ни одного совпадения.
  assert.deepEqual(
    serverLogViolations([early].join('\n'), {
      atOnly: [{ pattern, step: 'probe-window', count: 0 }],
    }, steps),
    [],
  );
  // Строка без числового time в окно не попадает (её время не определить).
  assert.deepEqual(
    serverLogViolations('"url":"/api/v1/me"', {
      atOnly: [{ pattern, step: 'probe-window', count: 1 }],
    }, steps),
    [
      { kind: 'atOnly', pattern, step: 'probe-window', expected: 1, count: 0, matches: [] },
    ],
  );
  // Имени шага нет в отчёте прогона — гейт вакуумный: нарушение с reason.
  assert.deepEqual(
    serverLogViolations(inWindow, {
      atOnly: [{ pattern, step: 'missing-step', count: 1 }],
    }, steps),
    [
      {
        kind: 'atOnly',
        pattern,
        step: 'missing-step',
        expected: 1,
        count: 0,
        matches: [],
        reason: 'step-not-found',
      },
    ],
  );
  // Повтор имени шага — окна всех шагов с этим именем объединяются.
  const twoSteps = [
    { name: 'probe-window', startedAtMs: 1000, endedAtMs: 2000 },
    { name: 'probe-window', startedAtMs: 3000, endedAtMs: 4000 },
  ];
  const second = '{"level":30,"time":3500,"url":"/api/v1/me"}';
  assert.deepEqual(
    serverLogViolations([inWindow, second].join('\n'), {
      atOnly: [{ pattern, step: 'probe-window', count: 1 }],
    }, twoSteps),
    [
      {
        kind: 'atOnly',
        pattern,
        step: 'probe-window',
        expected: 1,
        count: 2,
        matches: [inWindow, second],
      },
    ],
  );
  // Без меток времени шагов правило atOnly не проверить — ошибка, а не
  // молчаливый зелёный прогон.
  assert.throws(
    () => serverLogViolations(inWindow, { atOnly: [{ pattern, step: 'probe-window', count: 1 }] }),
    /serverLog\.atOnly/,
  );
});

test('resolveLogRuleVars: {{переменные}} во всех видах правил (задача 5eea6e62)', () => {
  const inWindow = '{"level":30,"time":1500,"url":"/api/v1/networks/abc-123/thoughts"}';
  const steps = [{ name: 'probe-abc-123', startedAtMs: 1000, endedAtMs: 2000 }];
  const raw = {
    atOnly: [
      {
        pattern: '"url":"/api/v1/networks/{{networkId}}/thoughts"',
        step: 'probe-{{networkId}}',
        count: 1,
      },
    ],
  };
  const vars = { networkId: 'abc-123' };
  // Сырое имя шага в отчёте не встречается — ложный step-not-found.
  assert.deepEqual(serverLogViolations(inWindow, raw, steps), [
    {
      kind: 'atOnly',
      pattern: '"url":"/api/v1/networks/{{networkId}}/thoughts"',
      step: 'probe-{{networkId}}',
      expected: 1,
      count: 0,
      matches: [],
      reason: 'step-not-found',
    },
  ]);
  // После подстановки (как у раннера) шаг и шаблон совпадают с отчётом/логом.
  const resolved = resolveLogRuleVars(raw, vars);
  assert.ok(resolved !== null);
  assert.deepEqual(resolved.atOnly, [
    { pattern: '"url":"/api/v1/networks/abc-123/thoughts"', step: 'probe-abc-123', count: 1 },
  ]);
  assert.deepEqual(serverLogViolations(inWindow, resolved, steps), []);
  // Исходное правило не мутировано; неизвестное имя и {{text:…}} не трогаются.
  assert.equal(raw.atOnly[0]?.step, 'probe-{{networkId}}');
  assert.equal(substituteProbeVars('probe-{{missing}}', vars), 'probe-{{missing}}');
  assert.equal(substituteProbeVars('{{text:apply}}', vars), '{{text:apply}}');
  // Все четыре вида правил: переменные подставляются и в pattern (плюс step у
  // atOnly) — иначе отключение подстановки в absent/present/atMost (мутация D,
  // круг 3) осталось бы зелёным.
  const allKinds = {
    absent: ['"url":"/api/v1/networks/{{networkId}}/secret"'],
    present: ['"networkId":"{{networkId}}"'],
    atMost: [{ pattern: 'networks/{{networkId}}/thoughts/resolve', max: 2 }],
    atOnly: raw.atOnly,
  };
  assert.deepEqual(resolveLogRuleVars(allKinds, vars), {
    absent: ['"url":"/api/v1/networks/abc-123/secret"'],
    present: ['"networkId":"abc-123"'],
    atMost: [{ pattern: 'networks/abc-123/thoughts/resolve', max: 2 }],
    atOnly: [
      { pattern: '"url":"/api/v1/networks/abc-123/thoughts"', step: 'probe-abc-123', count: 1 },
    ],
  });
  // Исходные правила не мутированы подстановкой.
  assert.equal(allKinds.absent[0], '"url":"/api/v1/networks/{{networkId}}/secret"');
});

test('readReportStepWindows: нет report.json — ошибка', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'etn-stand-windows-'));
  try {
    assert.throws(
      () => readReportStepWindows(path.join(dir, 'missing-report.json')),
      /не удалось прочитать отчёт прогона/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readReportStepWindows: шаг без меток startedAtMs/endedAtMs — ошибка', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'etn-stand-windows-'));
  try {
    const file = path.join(dir, 'report.json');
    writeFileSync(
      file,
      JSON.stringify({
        steps: [
          { name: 'probe-window', startedAtMs: 1000, endedAtMs: 2000 },
          { name: 'no-times', kind: 'api' },
        ],
      }),
      'utf8',
    );
    assert.throws(
      () => readReportStepWindows(file),
      /у шага «no-times» нет меток времени startedAtMs\/endedAtMs/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readScenarioLogRules: правила из сценария; без ключа — null', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'etn-stand-rules-'));
  try {
    const withRules = path.join(dir, 'with.json');
    const atMost = [{ pattern: 'resolve', max: 4 }];
    const atOnly = [{ pattern: '"url":"/api/v1/me"', step: 'probe-window', count: 1 }];
    writeFileSync(
      withRules,
      JSON.stringify({ name: 's', serverLog: { absent: ['a'], present: ['b'], atMost, atOnly } }),
      'utf8',
    );
    assert.deepEqual(readScenarioLogRules(withRules), {
      absent: ['a'],
      present: ['b'],
      atMost,
      atOnly,
    });

    const without = path.join(dir, 'without.json');
    writeFileSync(without, JSON.stringify({ name: 's', steps: [] }), 'utf8');
    assert.equal(readScenarioLogRules(without), null);

    const broken = path.join(dir, 'broken.json');
    writeFileSync(broken, JSON.stringify({ serverLog: { absent: [1] } }), 'utf8');
    assert.throws(() => readScenarioLogRules(broken), /serverLog\.absent/);

    const brokenAtMost = path.join(dir, 'broken-atmost.json');
    writeFileSync(
      brokenAtMost,
      JSON.stringify({ serverLog: { atMost: [{ pattern: '', max: 2 }] } }),
      'utf8',
    );
    assert.throws(() => readScenarioLogRules(brokenAtMost), /serverLog\.atMost/);

    const brokenMax = path.join(dir, 'broken-max.json');
    writeFileSync(
      brokenMax,
      JSON.stringify({ serverLog: { atMost: [{ pattern: 'x', max: -1 }] } }),
      'utf8',
    );
    assert.throws(() => readScenarioLogRules(brokenMax), /serverLog\.atMost/);

    const brokenAtOnlyNotArray = path.join(dir, 'broken-atonly-not-array.json');
    writeFileSync(brokenAtOnlyNotArray, JSON.stringify({ serverLog: { atOnly: {} } }), 'utf8');
    assert.throws(() => readScenarioLogRules(brokenAtOnlyNotArray), /serverLog\.atOnly/);

    const brokenAtOnlyStep = path.join(dir, 'broken-atonly-step.json');
    writeFileSync(
      brokenAtOnlyStep,
      JSON.stringify({ serverLog: { atOnly: [{ pattern: 'x', step: '', count: 1 }] } }),
      'utf8',
    );
    assert.throws(() => readScenarioLogRules(brokenAtOnlyStep), /serverLog\.atOnly/);

    const brokenAtOnlyCount = path.join(dir, 'broken-atonly-count.json');
    writeFileSync(
      brokenAtOnlyCount,
      JSON.stringify({ serverLog: { atOnly: [{ pattern: 'x', step: 's', count: -1 }] } }),
      'utf8',
    );
    assert.throws(() => readScenarioLogRules(brokenAtOnlyCount), /serverLog\.atOnly/);

    const brokenAtOnlyPattern = path.join(dir, 'broken-atonly-pattern.json');
    writeFileSync(
      brokenAtOnlyPattern,
      JSON.stringify({ serverLog: { atOnly: [{ pattern: '', step: 's', count: 1 }] } }),
      'utf8',
    );
    assert.throws(() => readScenarioLogRules(brokenAtOnlyPattern), /serverLog\.atOnly/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readScenarioStandFlags: флаги из сценария; без ключа — null', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'etn-stand-flags-'));
  try {
    const withFlag = path.join(dir, 'with.json');
    writeFileSync(
      withFlag,
      JSON.stringify({ name: 's', stand: { muteWsEvent: 'edit.released' }, steps: [] }),
      'utf8',
    );
    assert.deepEqual(readScenarioStandFlags(withFlag), { muteWsEvent: 'edit.released' });

    const without = path.join(dir, 'without.json');
    writeFileSync(without, JSON.stringify({ name: 's', steps: [] }), 'utf8');
    assert.equal(readScenarioStandFlags(without), null);

    const empty = path.join(dir, 'empty.json');
    writeFileSync(empty, JSON.stringify({ stand: {} }), 'utf8');
    assert.equal(readScenarioStandFlags(empty), null);

    // Опечатка в ключе не должна молча оставить гейт без подавления.
    const typo = path.join(dir, 'typo.json');
    writeFileSync(typo, JSON.stringify({ stand: { muteWsEvents: 'x' } }), 'utf8');
    assert.throws(() => readScenarioStandFlags(typo), /stand\.muteWsEvents/);

    const broken = path.join(dir, 'broken.json');
    writeFileSync(broken, JSON.stringify({ stand: { muteWsEvent: '' } }), 'utf8');
    assert.throws(() => readScenarioStandFlags(broken), /stand\.muteWsEvent/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('parseArgs: --mute-ws-event — подстрока подавляемого realtime-события', () => {
  const opts = parseArgs(['--mute-ws-event', 'property-value.deleted']);
  assert.equal(opts.muteWsEvent, 'property-value.deleted');
  assert.throws(() => parseArgs(['--mute-ws-event']), /требует значения/);
});

test('muteGateResult: ноль при объявленном подавлении — вакуумный гейт (0e4d4f9e)', () => {
  // Опечатка в подстроке/недоставка события: фильтр молчит, и прогон обязан
  // стать красным с этим сообщением, а не молча зелёным.
  const vacuous = muteGateResult({
    needle: 'property-value.deleted',
    messages: 0,
    frames: 0,
  });
  assert.equal(vacuous.ok, false);
  assert.equal(
    vacuous.line,
    'ui-probe-stand: подавление WS «property-value.deleted» не сработало — гейт вакуумный',
  );
  // Сработавшее подавление печатает числа: «зелёный» отличим от вакуумного.
  const fired = muteGateResult({ needle: 'edit.released', messages: 3, frames: 5 });
  assert.equal(fired.ok, true);
  assert.equal(
    fired.line,
    'ui-probe-stand: подавление WS «edit.released» сработало (сообщений: 3, кадров: 5)',
  );
});

/** Серверный (немаскированный) текстовый WebSocket-кадр RFC 6455. */
function wsTextFrame(text: string, fin = true): Buffer {
  const payload = Buffer.from(text, 'utf8');
  let header: Buffer;
  if (payload.length < 126) {
    header = Buffer.from([(fin ? 0x80 : 0x00) | 0x1, payload.length]);
  } else if (payload.length < 65536) {
    header = Buffer.alloc(4);
    header[0] = (fin ? 0x80 : 0x00) | 0x1;
    header[1] = 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = (fin ? 0x80 : 0x00) | 0x1;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  return Buffer.concat([header, payload]);
}

/** Кадр-продолжение (opcode 0) текстового сообщения. */
function wsContinuationFrame(text: string): Buffer {
  const payload = Buffer.from(text, 'utf8');
  return Buffer.concat([Buffer.from([0x80, payload.length]), payload]);
}

/** Серверный (немаскированный) бинарный кадр RFC 6455 (opcode 0x2). */
function wsBinaryFrame(payload: Buffer, fin = true): Buffer {
  const first = (fin ? 0x80 : 0x00) | 0x2;
  if (payload.length < 126) {
    return Buffer.concat([Buffer.from([first, payload.length]), payload]);
  }
  const header = Buffer.alloc(4);
  header[0] = first;
  header[1] = 126;
  header.writeUInt16BE(payload.length, 2);
  return Buffer.concat([header, payload]);
}

/** Клиентский (маскированный) текстовый кадр — направление клиент→сервер. */
function wsMaskedTextFrame(text: string): Buffer {
  const payload = Buffer.from(text, 'utf8');
  const mask = Buffer.from([0x11, 0x22, 0x33, 0x44]);
  const masked = Buffer.alloc(payload.length);
  for (let i = 0; i < payload.length; i += 1) masked[i] = payload[i]! ^ mask[i % 4]!;
  return Buffer.concat([Buffer.from([0x81, 0x80 | payload.length]), mask, masked]);
}

test('createWsMuteFilter: подавляет совпавшие сообщения, прочие кадры проходят (da7bbb53)', () => {
  const out: Buffer[] = [];
  const filter = createWsMuteFilter('property-value.deleted', (chunk: Buffer) => out.push(chunk));
  const handshake = Buffer.from(
    'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n',
    'latin1',
  );
  const keep = wsTextFrame('{"type":"property-value.set"}');
  const muted = wsTextFrame('{"type":"property-value.deleted","data":{}}');
  const ping = Buffer.from([0x89, 0x00]);
  // Один чанк: рукопожатие + проходящий кадр + подавляемый + ping.
  filter.push(Buffer.concat([handshake, keep, muted, ping]));
  filter.end();
  const bytes = Buffer.concat(out);
  assert.ok(bytes.subarray(0, handshake.length).equals(handshake), 'рукопожатие прошло как есть');
  assert.ok(bytes.includes(keep), 'чужое realtime-событие доставлено');
  assert.ok(!bytes.includes(muted.subarray(2)), 'совпавшее событие подавлено целиком');
  assert.ok(bytes.includes(ping), 'ping прошёл');
});

test('createWsMuteFilter: фрагментированное сообщение решается целиком (da7bbb53)', () => {
  const out: Buffer[] = [];
  const filter = createWsMuteFilter('property-value.deleted', (chunk: Buffer) => out.push(chunk));
  filter.push(
    Buffer.from('HTTP/1.1 101 Switching Protocols\r\n\r\n', 'latin1'),
  );
  // Подстрока разрезана между кадрами: по отдельности она бы не совпала.
  filter.push(wsTextFrame('{"type":"property-value.', false));
  filter.push(wsContinuationFrame('deleted"}'));
  filter.push(wsTextFrame('{"type":"keep"}'));
  filter.end();
  const bytes = Buffer.concat(out);
  assert.ok(!bytes.includes(Buffer.from('property-value.', 'utf8')), 'фрагменты подавлены все');
  assert.ok(bytes.includes(Buffer.from('{"type":"keep"}', 'utf8')), 'следующее сообщение прошло');
});

test('createWsMuteFilter: счётчик — одно совпавшее сообщение подавлено целиком (0e4d4f9e)', () => {
  const out: Buffer[] = [];
  const filter = createWsMuteFilter('property-value.deleted', (chunk: Buffer) => out.push(chunk));
  filter.push(Buffer.from('HTTP/1.1 101 Switching Protocols\r\n\r\n', 'latin1'));
  filter.push(wsTextFrame('{"type":"property-value.set"}'));
  filter.push(wsTextFrame('{"type":"property-value.deleted","data":{}}'));
  // Control-кадр сообщением не считается и счётчик не двигает.
  filter.push(Buffer.from([0x89, 0x00]));
  filter.end();
  assert.equal(filter.mutedCount(), 1, 'подавлено ровно одно сообщение');
  assert.equal(filter.mutedFrames(), 1, 'в нём один кадр');
  assert.ok(
    Buffer.concat(out).includes(Buffer.from('"property-value.set"', 'utf8')),
    'несовпавшее сообщение доставлено',
  );
});

test('createWsMuteFilter: счётчик — фрагментированное сообщение считает все кадры (0e4d4f9e)', () => {
  const out: Buffer[] = [];
  const filter = createWsMuteFilter('property-value.deleted', (chunk: Buffer) => out.push(chunk));
  filter.push(Buffer.from('HTTP/1.1 101 Switching Protocols\r\n\r\n', 'latin1'));
  // Подстрока разрезана между кадрами: считаться обязаны ОБА кадра одного
  // подавленного сообщения, иначе счётчик занижает вакуумность гейта.
  filter.push(wsTextFrame('{"type":"property-value.', false));
  filter.push(wsContinuationFrame('deleted"}'));
  filter.end();
  assert.equal(filter.mutedCount(), 1);
  assert.equal(filter.mutedFrames(), 2, 'оба кадра сообщения подавлены');
  assert.ok(Buffer.concat(out).includes(Buffer.from('101 Switching Protocols', 'latin1')));
});

test('createWsMuteFilter: счётчик — без совпадения ноль, кадры проходят (0e4d4f9e)', () => {
  const out: Buffer[] = [];
  const filter = createWsMuteFilter('property-value.deleted', (chunk: Buffer) => out.push(chunk));
  filter.push(Buffer.from('HTTP/1.1 101 Switching Protocols\r\n\r\n', 'latin1'));
  const keep = wsTextFrame('{"type":"keep"}');
  filter.push(keep);
  filter.end();
  assert.equal(filter.mutedCount(), 0, 'подстрока не совпала — подавлений нет');
  assert.equal(filter.mutedFrames(), 0);
  assert.ok(Buffer.concat(out).includes(keep), 'кадр доставлен клиенту');
});

test('createWsMuteFilter: счётчик — бинарный кадр не считается (0e4d4f9e)', () => {
  const out: Buffer[] = [];
  const filter = createWsMuteFilter('property-value.deleted', (chunk: Buffer) => out.push(chunk));
  filter.push(Buffer.from('HTTP/1.1 101 Switching Protocols\r\n\r\n', 'latin1'));
  // Подстрока внутри бинарного кадра: бинарные кадры не решаются по тексту и
  // проходят как есть — ни сообщением, ни кадром счётчика они не считаются.
  const binary = wsBinaryFrame(Buffer.from('{"type":"property-value.deleted"}', 'utf8'));
  filter.push(binary);
  filter.end();
  assert.equal(filter.mutedCount(), 0);
  assert.equal(filter.mutedFrames(), 0);
  assert.ok(Buffer.concat(out).includes(binary), 'бинарный кадр прошёл как есть');
});

test('createWsMuteFilter: счётчик — control-кадры не считаются и не рвут сообщение (0e4d4f9e)', () => {
  const out: Buffer[] = [];
  const filter = createWsMuteFilter('property-value.deleted', (chunk: Buffer) => out.push(chunk));
  filter.push(Buffer.from('HTTP/1.1 101 Switching Protocols\r\n\r\n', 'latin1'));
  // RFC 6455 допускает control-кадры МЕЖДУ фрагментами: сообщение обязано
  // остаться одним, подавиться целиком и посчитаться как 1 сообщение/2 кадра.
  const ping = Buffer.from([0x89, 0x00]);
  const pong = Buffer.from([0x8a, 0x00]);
  const close = Buffer.from([0x88, 0x00]);
  filter.push(wsTextFrame('{"type":"property-value.', false));
  filter.push(ping);
  filter.push(pong);
  filter.push(wsContinuationFrame('deleted"}'));
  filter.push(close);
  filter.end();
  assert.equal(filter.mutedCount(), 1);
  assert.equal(filter.mutedFrames(), 2, 'control-кадры в счёт кадров сообщения не идут');
  const bytes = Buffer.concat(out);
  assert.ok(bytes.includes(ping) && bytes.includes(pong) && bytes.includes(close), 'control-кадры прошли');
  assert.ok(
    !bytes.includes(Buffer.from('property-value.', 'utf8')),
    'все фрагменты сообщения подавлены',
  );
});

test('createWsMuteFilter: счётчик — кадр клиент→сервер не считается (0e4d4f9e)', () => {
  const out: Buffer[] = [];
  const filter = createWsMuteFilter('property-value.deleted', (chunk: Buffer) => out.push(chunk));
  filter.push(Buffer.from('HTTP/1.1 101 Switching Protocols\r\n\r\n', 'latin1'));
  // Клиентские кадры маскированы и идут мимо фильтра; если такой кадр всё же
  // попал в push, он «не наш» — счётчик не двигает и проходит как есть.
  const client = wsMaskedTextFrame('{"type":"property-value.deleted"}');
  filter.push(client);
  filter.end();
  assert.equal(filter.mutedCount(), 0);
  assert.equal(filter.mutedFrames(), 0);
  assert.ok(Buffer.concat(out).includes(client), 'маскированный кадр пропущен как есть');
});

test('startDelayProxy: muteWsEvent не пропускает кадр через WS-апгрейд (da7bbb53)', async () => {
  const upgradedSockets: Array<{ destroy(): void }> = [];
  const upstream = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
  });
  upstream.on('upgrade', (_req, socket) => {
    upgradedSockets.push(socket);
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n',
    );
    socket.write(wsTextFrame('{"type":"keep"}'));
    socket.write(wsTextFrame('{"type":"property-value.deleted"}'));
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const address = upstream.address();
  const upstreamPort = typeof address === 'object' && address !== null ? address.port : 0;
  const proxy = await startDelayProxy({
    targetPort: upstreamPort,
    networkId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    delayMs: 0,
    muteWsEvent: 'property-value.deleted',
  });
  const client = net.connect(proxy.port, '127.0.0.1');
  const received: Buffer[] = [];
  client.on('data', (chunk: Buffer) => received.push(chunk));
  try {
    await new Promise<void>((resolve, reject) => {
      client.once('connect', resolve);
      client.once('error', reject);
    });
    client.write(
      'GET /api/v1/realtime?network_id=n HTTP/1.1\r\n' +
        'Host: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n',
    );
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && !Buffer.concat(received).includes(Buffer.from('"keep"'))) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    // Дать доехать (или не доехать) второму кадру.
    await new Promise((resolve) => setTimeout(resolve, 100));
    const bytes = Buffer.concat(received);
    assert.ok(bytes.includes(Buffer.from('101 Switching Protocols')), 'апгрейд состоялся');
    assert.ok(bytes.includes(Buffer.from('"keep"')), 'несовпавшее событие доставлено');
    assert.ok(
      !bytes.includes(Buffer.from('property-value.deleted')),
      'realtime-эхо подавлено, канал жив',
    );
    // Счётчик стенда (0e4d4f9e): отдаётся по запрошенной подстроке, поэтому
    // опечатка в подстроке даёт ноль, а не «сработавшее» подавление.
    assert.equal(proxy.mutedCount('property-value.deleted'), 1, 'подавлено одно сообщение');
    assert.equal(proxy.mutedFrames('property-value.deleted'), 1, 'кадров в нём один');
    assert.equal(proxy.mutedCount('edit.released'), 0, 'чужая подстрока не считается');
  } finally {
    client.destroy();
    for (const socket of upgradedSockets) socket.destroy();
    await proxy.close();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test('startDelayProxy: счётчик mute агрегирует все WS-соединения (0e4d4f9e)', async () => {
  const upgradedSockets: Array<{ destroy(): void }> = [];
  const upstream = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
  });
  upstream.on('upgrade', (_req, socket) => {
    upgradedSockets.push(socket);
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n',
    );
    // Совпавшее сообщение — ДО keep: увидев keep, проба знает, что фильтр уже
    // обработал подавление на этом соединении (порядок внутри соединения).
    socket.write(wsTextFrame('{"type":"property-value.deleted"}'));
    socket.write(wsTextFrame('{"type":"keep"}'));
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const address = upstream.address();
  const upstreamPort = typeof address === 'object' && address !== null ? address.port : 0;
  const proxy = await startDelayProxy({
    targetPort: upstreamPort,
    networkId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    delayMs: 0,
    muteWsEvent: 'property-value.deleted',
  });
  const open = async (): Promise<{ received: Buffer[]; socket: net.Socket }> => {
    const socket = net.connect(proxy.port, '127.0.0.1');
    const received: Buffer[] = [];
    socket.on('data', (chunk: Buffer) => received.push(chunk));
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('error', reject);
    });
    return { received, socket };
  };
  const waitKeep = async (received: Buffer[]): Promise<void> => {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && !Buffer.concat(received).includes(Buffer.from('"keep"'))) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  const upgradeRequest =
    'GET /api/v1/realtime?network_id=n HTTP/1.1\r\n' +
    'Host: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
    'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n';
  const first = await open();
  const second = await open();
  try {
    first.socket.write(upgradeRequest);
    second.socket.write(upgradeRequest);
    await waitKeep(first.received);
    await waitKeep(second.received);
    // Каждое соединение подавило своё сообщение: счётчик стенда не теряет
    // соединения (иначе два подключения давали бы 1 вместо 2).
    assert.equal(proxy.mutedCount('property-value.deleted'), 2, 'по сообщению на соединение');
    assert.equal(proxy.mutedFrames('property-value.deleted'), 2);
    assert.equal(proxy.mutedCount('edit.released'), 0, 'чужая подстрока не считается');
  } finally {
    first.socket.destroy();
    second.socket.destroy();
    for (const socket of upgradedSockets) socket.destroy();
    await proxy.close();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test('startDelayProxy: failPath — форвард + подмена статуса и счётчик (b213cf60)', async () => {
  const NET = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  let upstreamHits = 0;
  const upstream = http.createServer((req, res) => {
    upstreamHits += 1;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const address = upstream.address();
  const upstreamPort = typeof address === 'object' && address !== null ? address.port : 0;
  // Без delay-правил: подмена статуса не должна задерживать запросы.
  const proxy = await startDelayProxy({
    targetPort: upstreamPort,
    networkId: NET,
    delayMs: 0,
    failPath: 'thoughts/resolve',
  });
  const get = (pathname: string): Promise<{ status: number; body: string }> =>
    new Promise((resolve, reject) => {
      http
        .get({ host: '127.0.0.1', port: proxy.port, path: pathname }, (res) => {
          let body = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => {
            body += chunk;
          });
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
        })
        .on('error', reject);
    });
  try {
    const injected = await get(`/api/v1/networks/${NET}/thoughts/resolve`);
    assert.equal(injected.status, 404, 'клиент получил подменённый статус');
    assert.match(injected.body, /PROBE_INJECTED/);
    assert.equal(proxy.failedCount(), 1);
    assert.equal(upstreamHits, 1, 'подменённый запрос всё равно ушёл на сервер');

    const normal = await get(`/api/v1/networks/${NET}/thoughts`);
    assert.equal(normal.status, 200, 'прочие пути идут обычным форвардом');
    assert.equal(normal.body, '{"ok":true}');
    assert.equal(proxy.failedCount(), 1, 'счётчик считает только подмены');
    assert.equal(upstreamHits, 2);
    assert.equal(proxy.delayedCount(), 0, 'без delay-правил задержки нет');
  } finally {
    await proxy.close();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test('startDelayProxy: failPath на маршруте с network_id в query (картинка фона, 5b06611e)', async () => {
  const NET = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  let upstreamHits = 0;
  const upstream = http.createServer((_req, res) => {
    upstreamHits += 1;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const address = upstream.address();
  const upstreamPort = typeof address === 'object' && address !== null ? address.port : 0;
  const proxy = await startDelayProxy({
    targetPort: upstreamPort,
    networkId: NET,
    delayMs: 0,
    failPath: 'users/me/wallpaper',
    failStatus: 500,
  });
  const get = (pathname: string): Promise<{ status: number; body: string }> =>
    new Promise((resolve, reject) => {
      http
        .get({ host: '127.0.0.1', port: proxy.port, path: pathname }, (res) => {
          let body = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => {
            body += chunk;
          });
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
        })
        .on('error', reject);
    });
  try {
    const injected = await get(`/api/v1/users/me/wallpaper?network_id=${NET}`);
    assert.equal(injected.status, 500, 'отказ картинки фона смоделирован');
    assert.match(injected.body, /PROBE_INJECTED/);
    assert.equal(proxy.failedCount(), 1);
    assert.equal(upstreamHits, 1, 'подменённый запрос всё равно ушёл на сервер');

    const other = await get('/api/v1/users/me/wallpaper?network_id=other');
    assert.equal(other.status, 200, 'чужая сеть — обычный форвард');
    assert.equal(proxy.failedCount(), 1, 'счётчик считает только подмены');
    assert.equal(upstreamHits, 2);
  } finally {
    await proxy.close();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test('startDelayProxy: responseRules придерживают ОТВЕТ, а не запрос (ddcb8e84)', async () => {
  const NET = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  /** Момент, когда сервер реально прочитал запрос (данные — на этот момент). */
  let upstreamHitAt = 0;
  const upstream = http.createServer((req, res) => {
    upstreamHitAt = Date.now();
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const address = upstream.address();
  const upstreamPort = typeof address === 'object' && address !== null ? address.port : 0;
  const proxy = await startDelayProxy({
    targetPort: upstreamPort,
    networkId: NET,
    delayMs: 0,
    responseRules: [{ delayMs: 400, pathFilter: 'properties' }],
  });
  const get = (pathname: string): Promise<{ status: number; body: string }> =>
    new Promise((resolve, reject) => {
      http
        .get({ host: '127.0.0.1', port: proxy.port, path: pathname }, (res) => {
          let body = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => {
            body += chunk;
          });
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
        })
        .on('error', reject);
    });
  try {
    const startedAt = Date.now();
    const held = await get(`/api/v1/networks/${NET}/thoughts/x/properties`);
    const elapsed = Date.now() - startedAt;
    assert.equal(held.status, 200);
    assert.ok(elapsed >= 350, `ответ придержан (${elapsed} мс ≥ 350)`);
    assert.ok(
      upstreamHitAt - startedAt < 200,
      'запрос дошёл до сервера сразу: снимок данных — на момент запроса',
    );
    assert.equal(proxy.delayedCount(), 0, 'отправка запроса не задерживалась');
    assert.equal(proxy.delayedResponseCount(), 1);
    assert.deepEqual(proxy.delayedResponseByRule(), [1]);

    const startedNorm = Date.now();
    await get(`/api/v1/networks/${NET}/thoughts`);
    const normalElapsed = Date.now() - startedNorm;
    assert.ok(normalElapsed < 300, `посторонний путь без задержки ответа (${normalElapsed} мс)`);
    assert.equal(proxy.delayedResponseCount(), 1, 'счётчик считает только совпавшие пути');
  } finally {
    await proxy.close();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test('startDelayProxy: responseLimit придерживает только первые ответы (da7bbb53, круг 3)', async () => {
  const NET = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const upstream = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const address = upstream.address();
  const upstreamPort = typeof address === 'object' && address !== null ? address.port : 0;
  const proxy = await startDelayProxy({
    targetPort: upstreamPort,
    networkId: NET,
    delayMs: 0,
    responseRules: [{ delayMs: 400, pathFilter: 'properties' }],
    responseLimit: 1,
  });
  const get = (pathname: string): Promise<{ status: number; body: string }> =>
    new Promise((resolve, reject) => {
      http
        .get({ host: '127.0.0.1', port: proxy.port, path: pathname }, (res) => {
          let body = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => {
            body += chunk;
          });
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
        })
        .on('error', reject);
    });
  try {
    const firstStarted = Date.now();
    await get(`/api/v1/networks/${NET}/thoughts/x/properties`);
    const firstElapsed = Date.now() - firstStarted;
    assert.ok(firstElapsed >= 350, `первый ответ придержан (${firstElapsed} мс ≥ 350)`);

    // Лимит исчерпан — свежее чтение после правки приходит РАНЬШЕ устаревшего.
    const secondStarted = Date.now();
    await get(`/api/v1/networks/${NET}/thoughts/x/properties`);
    const secondElapsed = Date.now() - secondStarted;
    assert.ok(secondElapsed < 300, `второй ответ прошёл сразу (${secondElapsed} мс < 300)`);
    assert.equal(proxy.delayedResponseCount(), 1, 'придержан ровно один ответ');
    assert.deepEqual(proxy.delayedResponseByRule(), [1]);
  } finally {
    await proxy.close();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

/** Минимальный «собранный main» с якорями стендового стаба. */
const STUB_FIXTURE_MAIN = [
  'const x = 1;',
  'dialog.showOpenDialog(win, opts);',
  'dialog.showSaveDialog(win, opts);',
  'shell2.openExternal(url);',
  'shell.openExternal(url);',
  'shell2.openPath(p);',
  'safeStorage.isEncryptionAvailable();',
  'app2.getPreferredSystemLanguages();',
  'const f = (networkId) => pool?.getStatus(networkId) ?? "idle";',
  'const ETNIMG_CONTENT_TYPES = { png: "image/png" };',
].join('\n');

test('parseArgs: --stub-main / --no-stub-main / --client-out', () => {
  assert.equal(parseArgs([]).stubMain, null, 'по умолчанию решает сценарий');
  assert.equal(parseArgs([]).clientOut, null);
  assert.equal(parseArgs(['--stub-main']).stubMain, true);
  assert.equal(parseArgs(['--no-stub-main']).stubMain, false);
  assert.equal(parseArgs(['--client-out', 'dir']).clientOut, path.resolve('dir'));
  assert.throws(() => parseArgs(['--client-out']), /требует значения/);
});

test('readScenarioStandFlags: расширенные флаги стенда и их проверка', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'etn-stand-flags2-'));
  try {
    const full = path.join(dir, 'full.json');
    writeFileSync(
      full,
      JSON.stringify({
        stand: {
          stubMain: true,
          serverLanguage: 'ZH_CN',
          scenarioSeed: 'ui-probe.seed.mjs',
          clientEnv: { ETN_FAKE_SYSTEM_LANGS: 'zh-CN' },
          serverEnv: { ETN_CLIENT_COMPATIBILITY: '>=0.16.0 <0.17.0' },
          dialogQueue: { mode: 'import-errors' },
          shellQueue: [{ ok: true }],
        },
      }),
      'utf8',
    );
    assert.deepEqual(readScenarioStandFlags(full), {
      stubMain: true,
      serverLanguage: 'zh-CN',
      scenarioSeed: 'ui-probe.seed.mjs',
      clientEnv: { ETN_FAKE_SYSTEM_LANGS: 'zh-CN' },
      serverEnv: { ETN_CLIENT_COMPATIBILITY: '>=0.16.0 <0.17.0' },
      dialogQueue: { mode: 'import-errors' },
      shellQueue: [{ ok: true }],
    });

    const write = (name: string, stand: unknown): string => {
      const file = path.join(dir, name);
      writeFileSync(file, JSON.stringify({ stand }), 'utf8');
      return file;
    };
    assert.throws(
      () => readScenarioStandFlags(write('bad-stub.json', { stubMain: 'yes' })),
      /stand\.stubMain/,
    );
    assert.throws(
      () => readScenarioStandFlags(write('bad-lang.json', { serverLanguage: 'русский' })),
      /stand\.serverLanguage/,
    );
    assert.throws(
      () => readScenarioStandFlags(write('bad-seed.json', { scenarioSeed: '' })),
      /stand\.scenarioSeed/,
    );
    assert.throws(
      () => readScenarioStandFlags(write('bad-env.json', { clientEnv: [] })),
      /stand\.clientEnv/,
    );
    assert.throws(
      () => readScenarioStandFlags(write('bad-env-key.json', { clientEnv: { 'BAD-NAME': 'x' } })),
      /некорректное имя/,
    );
    assert.throws(
      () => readScenarioStandFlags(write('bad-env-val.json', { clientEnv: { X: 1 } })),
      /ожидается строка/,
    );
    assert.throws(
      () => readScenarioStandFlags(write('managed-env.json', { clientEnv: { ETN_DIALOG_LOG: 'x' } })),
      /управляется стендом/,
    );
    assert.throws(
      () =>
        readScenarioStandFlags(
          write('stub-env-no-stub.json', { clientEnv: { ETN_FAKE_SYSTEM_LANGS: 'en-US' } }),
        ),
      /требует stand\.stubMain/,
    );
    assert.throws(
      () => readScenarioStandFlags(write('queue-no-stub.json', { dialogQueue: { mode: 'import-errors' } })),
      /требует stand\.stubMain/,
    );
    assert.throws(
      () =>
        readScenarioStandFlags(
          write('bad-mode.json', { stubMain: true, dialogQueue: { mode: 'nope' } }),
        ),
      /неизвестный режим/,
    );
    assert.throws(
      () => readScenarioStandFlags(write('empty-queue.json', { stubMain: true, dialogQueue: [] })),
      /пустой массив/,
    );
    assert.throws(
      () => readScenarioStandFlags(write('empty-shell.json', { stubMain: true, shellQueue: {} })),
      /ожидается объект или массив/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('applyDeclaredStandFlags: применяет флаги, CLI перекрывает, стаб-требования', () => {
  const scenarioPath = path.resolve('client/scripts/s.scenario.json');
  const declared = {
    muteWsEvent: 'edit.released',
    stubMain: true,
    serverLanguage: 'zh',
    scenarioSeed: 'seed.mjs',
    clientEnv: { ETN_FAKE_SYSTEM_LANGS: 'zh-CN' },
    serverEnv: { X: '1' },
  };
  const opts = parseArgs(['--scenario', 'client/scripts/s.scenario.json']);
  const applied = applyDeclaredStandFlags(opts, declared, { env: {} });
  assert.equal(applied.stubMain, true);
  assert.equal(applied.opts.muteWsEvent, 'edit.released');
  assert.equal(applied.opts.serverLanguage, 'zh');
  assert.equal(applied.opts.scenarioSeed, path.resolve(path.dirname(scenarioPath), 'seed.mjs'));

  // Явные флаги CLI перекрывают объявление.
  const cli = parseArgs([
    '--scenario',
    'client/scripts/s.scenario.json',
    '--mute-ws-event',
    'cli.event',
    '--server-language',
    'en',
    '--scenario-seed',
    'other.mjs',
  ]);
  const cliApplied = applyDeclaredStandFlags(cli, declared, { env: {} });
  assert.equal(cliApplied.opts.muteWsEvent, 'cli.event');
  assert.equal(cliApplied.opts.serverLanguage, 'en');
  assert.equal(cliApplied.opts.scenarioSeed, path.resolve('other.mjs'));

  // --stub-main включает стаб без объявления; сценарий без требований — нет.
  assert.equal(applyDeclaredStandFlags(parseArgs(['--stub-main']), null, { env: {} }).stubMain, true);
  assert.equal(applyDeclaredStandFlags(parseArgs([]), null, { env: {} }).stubMain, false);
  assert.equal(
    applyDeclaredStandFlags(parseArgs([]), { serverLanguage: 'ru' }, { env: {} }).stubMain,
    false,
  );

  // Требование стаба без него — понятная ошибка (не таймаут сценария).
  assert.throws(
    () => applyDeclaredStandFlags(parseArgs(['--no-stub-main']), declared, { env: {} }),
    /--no-stub-main запрещает стаб/,
  );
  assert.throws(
    () => applyDeclaredStandFlags(parseArgs([]), null, { scenarioText: '{{dialogLog}}', env: {} }),
    /требует стаба.*dialogLog/,
  );
  assert.throws(
    () => applyDeclaredStandFlags(parseArgs([]), null, { env: { ETN_DIALOG_LOG: 'x.log' } }),
    /ETN_DIALOG_LOG/,
  );
  assert.deepEqual(scenarioStubVarNames('{"file":"{{dialogLog}}"}{{shellCounter}}'), [
    'dialogLog',
    'shellCounter',
  ]);
  assert.deepEqual(scenarioStubVarNames('plain {{text:x}}'), []);
});

test('buildDialogQueue/buildShellQueue: режимы очередей и валидация', () => {
  const dataDir = path.resolve('work-data', 'data');
  const importErrors = buildDialogQueue({ mode: 'import-errors' }, { dataDir }) as Array<
    Record<string, unknown>
  >;
  assert.equal(importErrors.length, 5);
  assert.deepEqual(
    importErrors.map((item) => (item.filePaths as string[])?.[0]?.split(path.sep).pop()),
    [
      'e0c0ef0c-missing.etnx',
      'e0c0ef0c-too-large.etnx',
      'e0c0ef0c-not-etnx.etnx',
      'e0c0ef0c-not-etnx.zip',
      undefined,
    ],
  );
  assert.deepEqual(importErrors[4], { canceled: true, filePaths: [] });

  const writeFail = buildDialogQueue({ mode: 'write-fail' }, { dataDir }) as Array<
    Record<string, unknown>
  >;
  assert.equal(writeFail.length, 3);
  assert.deepEqual(
    writeFail.map((item) => (item.filePath as string).split(path.sep).pop()),
    ['e0c0-export.html', 'e0c0-export.pdf', 'e0c0-server.log'],
  );
  for (const item of writeFail) {
    assert.ok((item.filePath as string).includes(`no-such-dir-e0c0${path.sep}`));
  }
  assert.equal(
    path.dirname(path.dirname(writeFail[0]!.filePath as string)),
    path.dirname(dataDir),
  );

  assert.deepEqual(buildDialogQueue([{ canceled: true }], {}), [{ canceled: true }]);
  assert.deepEqual(buildDialogQueue({ canceled: false, filePaths: ['x'] }, {}), {
    canceled: false,
    filePaths: ['x'],
  });
  assert.deepEqual(buildShellQueue([{ ok: true }]), [{ ok: true }]);
  assert.deepEqual(buildShellQueue({ ok: false, message: 'm' }), { ok: false, message: 'm' });
  assert.throws(() => buildDialogQueue({ mode: 'nope' }, { dataDir }), /неизвестный режим/);
  assert.throws(() => buildDialogQueue({ mode: 'import-errors' }, {}), /dataDir/);
  assert.throws(() => buildDialogQueue('x', {}), /ожидается/);
  assert.throws(() => buildShellQueue([]), /пустой массив/);
  assert.throws(() => buildShellQueue('x'), /ожидается/);
});

test('patchMainSource: заменяет вызовы, вставляет стаб, ловит чужую сборку', () => {
  const patched = patchMainSource(STUB_FIXTURE_MAIN);
  assert.ok(patched.includes(STUB_MARK));
  assert.ok(patched.includes("__etnStubDialog('showOpenDialog', win, opts)"));
  assert.ok(patched.includes("__etnStubDialog('showSaveDialog', win, opts)"));
  assert.equal(patched.split('__etnStubOpenExternal(url)').length - 1, 2);
  assert.ok(patched.includes('__etnStubOpenPath(p)'));
  assert.ok(patched.includes('__etnStubSafeStorageAvailable()'));
  assert.ok(patched.includes('__etnStubSystemLanguages(app2)'));
  assert.ok(patched.includes('__etnStubNetworkStatus(pool, networkId)'));
  assert.ok(patched.includes('const ETNIMG_CONTENT_TYPES = { png: "image/png" };'));
  assert.throws(() => patchMainSource(patched), /уже содержит/);
  assert.throws(() => patchMainSource('const x = 1;'), /не найден фрагмент/);
  const noAnchor = STUB_FIXTURE_MAIN.replace(
    'const ETNIMG_CONTENT_TYPES = { png: "image/png" };',
    '',
  );
  assert.throws(() => patchMainSource(noAnchor), /не найден якорь/);
  assert.equal(STUB_FIXTURE_MAIN.includes(STUB_MARK), false, 'исходная строка не мутирует');
});

test('prepareStubApp: копия out со стабом, версия клиента, ресурсы; исходник цел', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'etn-stub-app-'));
  try {
    const client = path.join(dir, 'client');
    mkdirSync(path.join(client, 'out', 'main'), { recursive: true });
    mkdirSync(path.join(client, 'out', 'renderer'), { recursive: true });
    writeFileSync(path.join(client, 'out', 'main', 'index.js'), STUB_FIXTURE_MAIN, 'utf8');
    writeFileSync(path.join(client, 'out', 'renderer', 'index.html'), '<html></html>', 'utf8');
    writeFileSync(
      path.join(client, 'package.json'),
      JSON.stringify({ name: '@etn/client', version: '9.8.7' }),
      'utf8',
    );
    mkdirSync(path.join(client, 'migrations'));
    writeFileSync(path.join(client, 'migrations', '001.sql'), '--', 'utf8');
    mkdirSync(path.join(client, 'resources', 'dictionaries'), { recursive: true });
    writeFileSync(path.join(client, 'resources', 'dictionaries', 'en.dic'), 'x', 'utf8');
    const repoRoot = path.join(dir, 'repo');
    mkdirSync(path.join(repoRoot, 'node_modules'), { recursive: true });
    const appDir = path.join(dir, 'work', 'app');

    const prepared = prepareStubApp({
      outSourceDir: path.join(client, 'out'),
      appDir,
      clientDir: client,
      repoRoot,
    });
    assert.equal(prepared.appDir, appDir);
    assert.equal(
      readFileSync(path.join(client, 'out', 'main', 'index.js'), 'utf8'),
      STUB_FIXTURE_MAIN,
      'общий client/out не изменён',
    );
    assert.ok(
      readFileSync(path.join(appDir, 'out', 'main', 'index.js'), 'utf8').includes(STUB_MARK),
    );
    const pkg = JSON.parse(readFileSync(path.join(appDir, 'package.json'), 'utf8')) as {
      version?: string;
      main?: string;
      type?: string;
    };
    assert.equal(pkg.version, '9.8.7', 'версия клиента — иначе Electron подставит свою');
    assert.equal(pkg.main, 'out/main/index.js');
    assert.equal(pkg.type, 'module');
    assert.ok(existsSync(path.join(appDir, 'migrations', '001.sql')));
    assert.ok(existsSync(path.join(appDir, 'resources', 'dictionaries', 'en.dic')));
    assert.ok(existsSync(path.join(appDir, 'node_modules')));

    assert.throws(
      () =>
        prepareStubApp({
          outSourceDir: path.join(dir, 'none'),
          appDir: path.join(dir, 'x'),
          clientDir: client,
          repoRoot,
        }),
      /нет собранного клиента/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('stubEnvKeys: только заданные непустые переменные стаба', () => {
  assert.deepEqual(
    stubEnvKeys({
      ETN_FAKE_SYSTEM_LANGS: 'en-US',
      ETN_DIALOG_LOG: '',
      OTHER: '1',
    }),
    ['ETN_FAKE_SYSTEM_LANGS'],
  );
  assert.deepEqual(stubEnvKeys(null), []);
});

test('buildProbeArgs: переменные стенда (журналы стаба) перед переменными фикстуры', () => {
  const opts = parseArgs(['--scenario', 's.json']);
  const ports = {
    cdp: 9455,
    serverRoot: 'http://127.0.0.1:4455',
    apiBase: 'http://127.0.0.1:4455/api/v1',
  };
  const args = buildProbeArgs(
    opts,
    ports,
    null,
    'etn_key',
    { pubId: 'p1' },
    { dialogLog: 'd.log', shellLog: 's.log' },
  );
  assert.equal(args.filter((arg) => arg === '--var').length, 7, '4 общие + 2 стенда + 1 фикстуры');
  const vars = collectProbeVars(
    opts,
    ports,
    null,
    'etn_key',
    { x: 'fixture' },
    { x: 'stand', dialogLog: 'd' },
  );
  assert.equal(vars.x, 'fixture', 'переменные фикстуры перекрывают одноимённые');
  assert.equal(vars.dialogLog, 'd');
});
