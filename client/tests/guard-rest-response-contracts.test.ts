/**
 * Сторож форм ОТВЕТОВ `RestClient` (задача 120385ba, версия 0.8.2;
 * дополняет серверный `server/tests/guard-rest-contracts.test.ts` из
 * коммита 217e5db, который следит за ВХОДОМ).
 *
 * Нормативное правило — стандарт мыслесети ETN `01268f2d` «Клиент: тип ответа
 * RestClient — именованный общий контракт @etn/shared» (0.8.3, задача 0284c89e):
 * формулировка стандарта и две проверки ниже обязаны совпадать.
 *
 * Прецедент — ошибка c83f0215 (коммит d548888): клиент объявлял ответ
 * `PATCH /properties/{id}` как конверт `{ property, converted, dropped }`,
 * а сервер отдавал ПЛОСКИЙ `{ ...property, converted, dropped }`. Обе стороны
 * компилировались (у каждой был свой inline-тип), рассинхрон всплыл только на
 * новых операциях. Класс лечится контракт-центрично: составные формы ответа
 * объявлены один раз в `@etn/shared` (`shared/src/types/rest.ts`), сервер
 * собирает payload с `satisfies <общий тип>` (компилятор ловит расхождение),
 * клиент читает тот же тип.
 *
 * Сторож закрывает оставшуюся лазейку — inline-тип в `rest-client.ts`:
 *
 *  1. Ответ публичного метода `RestClient` не может быть inline-формой
 *     (объектным литералом в типе возврата) — он обязан быть именованным типом
 *     из `@etn/shared`. Исключение — три метода сырого транспорта (байты, не
 *     JSON-контракт), перечисленные явно ниже. Краснеет на умышленном
 *     рассинхроне: вернуть ответ к inline-форме — тест падает.
 *  2. Каждый общий тип, которым типизирован ответ, должен использоваться и на
 *     сервере (`server/src/**`) — иначе «общий» тип на деле односторонний и
 *     снова может разойтись.
 *  3. Возврат метода может ссылаться только на типы, импортированные из
 *     `@etn/shared` (и встроенные типы TS/Node): клиентский named-тип —
 *     такое же зеркало DTO, как inline-форма, и расходится с сервером молча
 *     (вердикт приёмки ca26c59d: `ServerUpdateStatusDto` в клиентском модуле).
 *
 * Проверка статическая: разбор исходников без запуска сервера. Для правил
 * есть self-проба на синтетическом источнике: ослабление детектора краснит
 * тест, даже если в реальном `rest-client.ts` нарушений ещё нет.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { selfSourceAnchorSuite } from './guard-helpers.js';

const CLIENT_TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(CLIENT_TEST_DIR, '..', '..');
const REST_CLIENT_TS = path.join(REPO_ROOT, 'client', 'src', 'main', 'net', 'rest-client.ts');
const SHARED_TS_DIR = path.join(REPO_ROOT, 'shared', 'src');
const SERVER_TS_DIR = path.join(REPO_ROOT, 'server', 'src');

/**
 * Методы сырого транспорта: ответ — байты файла/архива, а не JSON-контракт,
 * поэтому собственный inline-тип здесь уместен (имя поля — обёртка содержимого,
 * а не форма сущности сервера).
 */
const RAW_TRANSPORT_METHODS = new Set([
  'getAttachmentRaw',
  'downloadJob',
  'downloadServerLogFile',
  // Байты фоновой картинки карты (0.16.1, задача 80324150, операция 31ef478a):
  // ответ — файл + заголовки Content-Type/ETag, JSON-контракта у него нет.
  'getWallpaperRaw',
]);

/**
 * Формы, которые клиент СОБИРАЕТ сам из success-конверта (`data` + `meta`) —
 * у сервера нет такого одного объекта, поэтому имени на сервере и не будет.
 * Сущности внутри них (`AuditLogEntry`, `ThoughtTypeView`, `ThoughtRef`) —
 * общие типы из `@etn/shared`, они проходят первую проверку и типизируются на
 * сервере. Список закрытый: новый односторонний тип сюда не попадёт молча.
 */
const CLIENT_COMPOSED_RESULTS = new Set([
  'AuditListResult',
  'ThoughtTypeViewsResult',
  // Внетиповые отборы мысли (0.14.1, операция 5e55b7bb): сервер отдаёт
  // `sendList` (`data` + `meta.effective`), клиент сводит их в одну форму —
  // единого серверного объекта с таким именем нет (прецедент `NeighborPage`).
  'ThoughtViewsResult',
  'RunThoughtTypeViewResult',
  // Форма порции соседей (задача c8fa74ba): сервер отдаёт страницу через
  // `sendList` (`data` + `meta{total,limit,offset}`), клиент сводит их в одну
  // форму `NeighborPage`; единого серверного объекта с таким именем нет.
  'NeighborPage',
  // ids-only выборка (этап 4, требование 5adebf61): сервер отдаёт
  // `StructureIdsQueryResponse` с `total: number | null` (COUNT только по
  // флагу), а клиент нормализует `total` до числа, запрашивая `count: true`
  // явно, — единого серверного объекта с именем `StructureIdsQueryResult` нет.
  'StructureIdsQueryResult',
  // Список публикаций (0.11.1, задача a3cfc018): сервер отдаёт страницу через
  // `sendList` (`data` + `meta{total,limit,offset}`), клиент сводит их в форму
  // `PublicationListResult`; единого серверного объекта с таким именем нет
  // (прецедент `NeighborPage`).
  'PublicationListResult',
  // Импорт `.etnx` (задача 423a4288, контракт D): сервер отдаёт `data`
  // (`ImportSummary`) через `sendSuccess`, а `meta.layer` добавляет onSend-хук
  // слоёв; клиент сводит их в форму `ImportCommitResult` (`summary` + `layer`),
  // единого серверного объекта с таким именем нет.
  'ImportCommitResult',
]);

/** Собрать все `.ts` под каталогом (рекурсивно). */
function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectTsFiles(full));
    else if (entry.name.endsWith('.ts')) out.push(full);
  }
  return out;
}

/** Имена, экспортируемые `@etn/shared` (интерфейсы/типы/константы). */
function sharedTypeNames(): Set<string> {
  const names = new Set<string>();
  const re = /export (?:interface|type|const|class|function) (\w+)/g;
  for (const file of collectTsFiles(SHARED_TS_DIR)) {
    const src = fs.readFileSync(file, 'utf8');
    for (let m = re.exec(src); m !== null; m = re.exec(src)) names.add(m[1]!);
  }
  return names;
}

/** Публичные методы `RestClient` с текстом типа возврата. */
function publicResponseTypes(source: string): Array<{ name: string; ret: string; line: number }> {
  const lines = source.split('\n');
  const re = /^\s*public (?:async )?(\w+)/;
  const out: Array<{ name: string; ret: string; line: number }> = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i]!.match(re);
    if (m === null) continue;
    const buf: string[] = [];
    for (let j = i; j < lines.length && j - i <= 30; j++) {
      buf.push(lines[j]!);
      const all = buf.join('\n');
      const idx = all.indexOf('Promise<');
      if (idx === -1) continue;
      // Открывающая `<` уже пройдена — глубина начинается с 1.
      let depth = 1;
      let end = -1;
      for (let k = idx + 'Promise<'.length; k < all.length; k++) {
        const c = all[k];
        if (c === '<') depth++;
        else if (c === '>') {
          depth--;
          if (depth === 0) {
            end = k;
            break;
          }
        }
      }
      if (end !== -1) {
        out.push({ name: m[1]!, ret: all.slice(idx + 'Promise<'.length, end), line: i + 1 });
        i = j;
        break;
      }
    }
  }
  return out;
}

/**
 * Имена, импортированные `rest-client.ts` из `@etn/shared`. Возврат публичного
 * метода может ссылаться только на них: named-тип, объявленный в клиентском
 * модуле, — то же зеркало DTO, что и inline-форма, и расходится с сервером
 * молча (вердикт приёмки ca26c59d).
 */
function sharedImportedNames(source: string): Set<string> {
  const names = new Set<string>();
  const re = /import\s+(?:type\s+)?\{([\s\S]*?)\}\s+from\s+['"]@etn\/shared['"]/g;
  for (const m of source.matchAll(re)) {
    for (const part of m[1]!.split(',')) {
      const clean = part.replace(/\btype\s+/g, '').trim();
      if (clean === '') continue;
      const [imported, alias] = clean.split(/\s+as\s+/);
      if (imported !== undefined && imported !== '') names.add(imported.trim());
      if (alias !== undefined && alias !== '') names.add(alias.trim());
    }
  }
  return names;
}

/** Встроенные типы TS/Node, допустимые внутри именованного общего типа. */
const BUILTIN_TYPE_NAMES = new Set([
  'null',
  'undefined',
  'void',
  'string',
  'number',
  'boolean',
  'unknown',
  'never',
  'any',
  'Buffer',
  'Array',
  'ReadonlyArray',
  'Record',
  'Partial',
  'Pick',
  'Omit',
  'Date',
  'Uint8Array',
  'Promise',
]);

/**
 * Клиентские named-типы в ответах: идентификатор типа возврата не импортирован
 * из `@etn/shared` и не встроенный. Квалифицированный `import('@etn/shared').X`
 * разрешён — это по-прежнему общий контракт, просто записанный инлайн.
 */
function clientOwnedReturnTypes(
  methods: Array<{ name: string; ret: string; line: number }>,
  sharedNames: Set<string>,
): string[] {
  const out: string[] = [];
  for (const m of methods) {
    if (RAW_TRANSPORT_METHODS.has(m.name)) continue;
    const ret = m.ret.replace(/import\(\s*['"]@etn\/shared['"]\s*\)\.\w+/g, ' ');
    for (const id of ret.matchAll(/[A-Za-z_$][\w$]*/g)) {
      const name = id[0];
      if (sharedNames.has(name) || BUILTIN_TYPE_NAMES.has(name)) continue;
      out.push(`rest-client.ts:${m.line} ${m.name} — ${name} (${ret.replace(/\s+/g, ' ').trim()})`);
    }
  }
  return [...new Set(out)];
}

describe('guard: формы ответов RestClient — общие контракты @etn/shared', () => {
  it('ответы типизированы именованными общими типами, не inline-формами', () => {
    const methods = publicResponseTypes(fs.readFileSync(REST_CLIENT_TS, 'utf8'));
    assert.ok(methods.length > 100, `методы RestClient не найдены: ${methods.length}`);

    const inline = methods
      .filter((m) => m.ret.includes('{') && !RAW_TRANSPORT_METHODS.has(m.name))
      .map((m) => `rest-client.ts:${m.line} ${m.name} — ${m.ret.replace(/\s+/g, ' ')}`);

    assert.deepEqual(
      inline,
      [],
      'ответ описан inline-объектом в типе возврата — вынесите форму в ' +
        '`shared/src/types/rest.ts` и используйте на обеих сторонах ' +
        `(ошибка c83f0215):\n  ${inline.join('\n  ')}`,
    );
  });

  it('ответы типизированы только типами из @etn/shared (клиентский named-тип — красный)', () => {
    const source = fs.readFileSync(REST_CLIENT_TS, 'utf8');
    const problems = clientOwnedReturnTypes(
      publicResponseTypes(source),
      sharedImportedNames(source),
    );
    assert.deepEqual(
      problems,
      [],
      'ответ публичного метода типизирован клиентским named-типом — это ' +
        'зеркало DTO, а не общий контракт (стандарт 01268f2d). Объявите форму ' +
        `в \`shared/src/types/rest.ts\` и импортируйте из \`@etn/shared\`:\n  ${problems.join('\n  ')}`,
    );
  });

  it('сторож распознаёт клиентский named-тип в ответе (self-проба)', () => {
    const source = [
      "import type { SystemUpdateStatus } from '@etn/shared';",
      'type ClientOwnedDto = { current_version: string };',
      'class RestClient {',
      '  public async good(): Promise<SystemUpdateStatus> { throw new Error(); }',
      '  public async bad(): Promise<ClientOwnedDto> { throw new Error(); }',
      '  public async qualified(): Promise<import(\'@etn/shared\').VersionResponse> { throw new Error(); }',
      '}',
    ].join('\n');
    const problems = clientOwnedReturnTypes(
      publicResponseTypes(source),
      sharedImportedNames(source),
    );
    assert.equal(
      problems.length,
      1,
      `ожидалось ровно одно нарушение (клиентский ClientOwnedDto):\n${problems.join('\n')}`,
    );
    assert.match(problems[0]!, /bad — ClientOwnedDto/);
  });

  it('общие типы ответов используются и на сервере', () => {
    const shared = sharedTypeNames();
    const serverSrc = collectTsFiles(SERVER_TS_DIR)
      .map((f) => fs.readFileSync(f, 'utf8'))
      .join('\n');

    const referenced = new Set<string>();
    for (const m of publicResponseTypes(fs.readFileSync(REST_CLIENT_TS, 'utf8'))) {
      for (const id of m.ret.matchAll(/[A-Za-z_$][\w$]*/g)) {
        if (shared.has(id[0])) referenced.add(id[0]);
      }
    }

    const clientOnly = [...referenced]
      .filter((name) => !serverSrc.includes(name) && !CLIENT_COMPOSED_RESULTS.has(name))
      .sort();
    assert.ok(referenced.size > 20, `общих типов в ответах не найдено: ${referenced.size}`);
    assert.deepEqual(
      clientOnly,
      [],
      'тип ответа RestClient объявлен в @etn/shared, но сервер его не ' +
        'использует — форма не общая, рассинхрон снова возможен. ' +
        `Привяжите серверный payload через \`satisfies\`:\n  ${clientOnly.join('\n  ')}`,
    );
  });
});

/* self-source-anchors:start */
/**
 * Якорь самопроверки: полный текст каждого верхнеуровневого `it(...)` удержан
 * `SELF_SOURCE_ANCHORS`, остальной код — хешем скелета `SELF_SOURCE_SKELETON_HASH`
 * (пересчёт — `npm run guard:anchors -- <путь файла>`, свежесть —
 * `guard-anchors-fresh.test.ts`, два взаимных якорных `it` — `selfSourceAnchorSuite`).
 */
const SELF_SOURCE_SKELETON_HASH = '668f6fb46baf74a6';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'ответы типизированы именованными общими типами, не inline-формами', hash: '75507a443a7853d3' },
  { name: 'ответы типизированы только типами из @etn/shared (клиентский named-тип — красный)', hash: '4a787aff8ca85603' },
  { name: 'сторож распознаёт клиентский named-тип в ответе (self-проба)', hash: 'e56180f73c5e320b' },
  { name: 'общие типы ответов используются и на сервере', hash: '1fbd1cc4714a9426' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(import.meta.url, 'guard-rest-response-contracts.test.ts', SELF_SOURCE_SKELETON_HASH, SELF_SOURCE_ANCHORS);
