/**
 * Сторож: агентские тексты MCP ссылаются только на существующие инструменты
 * (ошибка 60f085b4-60dc-4d4b-a788-d45f9006a0bd).
 *
 * Класс дефекта: `description` инструмента, промпта, темы `etn.guide` или
 * MCP-ресурса отправляет агента к инструменту, которого нет в `tools/list` —
 * инструмент снят (поглощён `etn.thoughts.write` или перенесён в `etn.ops`).
 * Агент строит план по такому указанию и упирается в `NOT_FOUND`/неизвестное
 * имя. Исходный случай: `etn.thoughts.find_duplicates` требовал «Always call
 * before `etn.thoughts.create`» (снят в 0.8.2). Рецидивы: промпт
 * `etn.how_to_merge_partial` вёл в `etn.layers.merge`/`etn.layers.diff` —
 * эти операции живут только как `etn.ops { action: "layers.*" }`; описание
 * ресурса `etn.trash` ссылалось на снятый `etn.trash.list` (возврат
 * верификатора, круг 1).
 *
 * Проверяются все агентские поверхности, которые видит модель:
 *   - `tools/list` (имена и `description`);
 *   - `prompts/list` (имена и `description`) и тело каждого промпта;
 *   - `resources/list` и `resources/templates/list` (имена, title,
 *     description, `uriTemplate` шаблонов);
 *   - `etn.guide` без темы (реестр) и каждая тема (`etn.guide { topic }`).
 *
 * Разрешены ссылки только на живой набор: `MCP_TOOL_NAMES`,
 * `MCP_PROMPT_NAMES`, имена MCP-ресурсов и темы справочника. Историческая
 * справка допустима, только если ссылка явно помечена формулировкой снятия:
 * «migration», «replaced», «absorbed» или «removed from the permanent set»
 * (строка-маркер распространяется на абзац до пустой строки — так живёт
 * таблица миграции в `etn.how_to_write_batch`). Голые «deleted»/«removed»/
 * «deletion» маркером НЕ считаются: рядом с бытовым словом ссылка
 * на несуществующий инструмент обязана краснеть.
 *
 * Сторож поднимает реальную MCP-сессию (`buildMcpContext` +
 * `connectMcpClient`) поверх production-фабрики, поэтому видит ровно то, что
 * увидят агенты. Пропускается без нативного биндинга `better-sqlite3`.
 *
 * 0.17.2 (задача 8cba2135): отдельное правило — ЛЮБАЯ голая ссылка
 * `etn.<один сегмент>`, кроме имени из `tools/list`, красная. Такая ссылка
 * выглядит как вызов инструмента, но им не является (рецидив — «Step-by-step —
 * `etn.how_to_write_batch`» в описании `etn.thoughts.write`). Правило ловит и
 * опечатку (`etn.how_to_write_batch2`), и несуществующую тему
 * (`etn.unknown_topic`): живым может быть только имя инструмента, а справка
 * адресуется формой `etn.guide { topic: "…" }`.
 * Якорь самопроверки: `SELF_SOURCE_ANCHORS` + `selfSourceAnchorsViolations` держат
 * полный текст каждого `it(...)`, `SELF_SOURCE_SKELETON_HASH` + `selfSourceSkeletonViolations` —
 * весь код, фикстуры и чтения источников вне `it`; подмена чтения/источника, no-op
 * помощника, снятие `it`/ассерта — красный (скелет помнит и число `it`); пара
 * взаимных якорных `it` ловит снятие каждого из них, identity `SELF_FILE` (где есть) и
 * `fs.statSync`-сверка — подмену собственного файла копией-фикстурой.
 * Границы самопроверки (точный список; пересчёт — `npm run guard:anchors -- <пакет>`,
 * проверка без записи — `npm run guard:anchors:check -- <пакет>`; свежесть якорей
 * стережёт `guard-anchors-fresh.test.ts`):
 *  1. Снятие якорного блока целиком (`self-source-anchors:start`…`end`) или обоих
 *     якорных `it` при целых константах ловится проверкой свежести якорей
 *     (`npm run guard:anchors:check -- <путь>`; для `guard-*.test.ts` — также
 *     `guard-anchors-fresh.test.ts` и `npm run guard:anchors:check -- <пакет>`),
 *     а в сторожах с позитивами-мета «якорь: … удерживается» — ещё и самим
 *     сторожем (красный логический `it`).
 *  2. Правка теста с полным пересчётом обоих хешей штатным генератором (включая
 *     подмену источника/чтения с пересчётом) — открытая граница, вынесена заказчику
 *     (решение по стандарту `f36a5207`).
 *  3. `fs.statSync`-сверка сравнивает длину, а не содержимое: подмена чтения
 *     собственного файла копией-фикстурой той же длины ею не ловится.
 *  4. Только `guard-attachment-path-boundary`: правило проверяет присутствие вызова
 *     `resolveStoredAttachmentPathInside` в теле функции, а не в каждой ветке —
 *     снятие одного из двух вызовов в `resolveBoundedEtnxTargetPath`
 *     (`export-service.ts`) остаётся зелёным.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fs from 'node:fs';

import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { MCP_PROMPT_NAMES, MCP_TOOL_NAMES } from '@etn/shared';

import { GUIDE_TOPIC_NAMES, MODEL_TOPIC, OPS_ACTION_NAMES } from '../src/mcp/tools/ops-catalog.js';
import {
  buildMcpContext,
  closeMcpContext,
  connectMcpClient,
  nativeAvailable,
  toolText,
  wirePromptArguments,
} from './mcp-helpers.js';
import {
  selfSourceAnchorHash,
  selfSourceAnchorsViolations,
  selfSourceSkeletonHash,
  selfSourceSkeletonViolations,
} from './guard-helpers.js';

/** Ссылка на инструмент в полной форме `etn.<группа>.<имя>`. */
const TOOL_REF = /etn\.[a-z_]+(?:\.[a-z_]+)+/g;

/**
 * Маркеры исторической справки — только явная формулировка снятия инструмента.
 * Бытовая лексика («deleted», «removed», «marked for deletion») маркером не
 * является: иначе висячая ссылка в такой фразе остаётся незамеченной.
 */
const REMOVAL_MARKERS =
  /migration|replaced|absorbed|removed\s+from\s+the\s+permanent\s+set/iu;

/** Живые имена инструментов и промптов, на которые вправе ссылаться тексты. */
const LIVE_REFS: ReadonlySet<string> = new Set<string>([
  ...MCP_TOOL_NAMES,
  ...MCP_PROMPT_NAMES,
  // Тема `model` — устройство системы, а не имя инструмента или промпта:
  // `etn.model` не существует и живой ссылкой не считается (задача 608d738d).
  // Остальные темы остаются живыми: часть совпадает с инструментом или
  // промптом, часть (`publications`, `shelves`, `tasks`, `reminders`,
  // `find_duplicates`) — темы только справочника.
  ...GUIDE_TOPIC_NAMES.filter((topic) => topic !== MODEL_TOPIC).map((topic) => `etn.${topic}`),
]);

/** Одна агентская поверхность: откуда текст и сам текст. */
interface AgentText {
  source: string;
  text: string;
}

/** Имена инструментов `tools/list` — единственная живая голая форма `etn.<имя>`. */
const TOOL_REFS: ReadonlySet<string> = new Set(MCP_TOOL_NAMES);

/**
 * Голая ссылка `etn.<один сегмент>`: ровно один сегмент после `etn.`, граница —
 * не буква, не цифра, не `_` и не точка. Цифры и `_` входят в сегмент, поэтому
 * опечатка `etn.how_to_write_batch2` ловится целиком, а не обрезается до живого
 * имени; многосегментные ссылки (`etn.ops { action: … }`,
 * `etn.publications.create`, `etn.thought.neighbors`) этим правилом не
 * задеваются — их проверяет `danglingRefs`.
 */
const BARE_REF = /(?<![a-z0-9_.])etn\.[a-z][a-z0-9_]*(?![a-z0-9_.])/g;

/**
 * Ссылки на несуществующие инструменты. Строка-ссылка легальна, если несёт
 * маркер снятия сама либо идёт внутри абзаца, начатого таким маркером
 * (абзац разделяется пустой строкой). `live` — живой набор имён: инструменты,
 * промпты, темы справочника и имена MCP-ресурсов.
 */
function danglingRefs({ source, text }: AgentText, live: ReadonlySet<string> = LIVE_REFS): string[] {
  const bad: string[] = [];
  let historical = false;
  for (const line of text.split('\n')) {
    if (line.trim() === '') {
      historical = false;
      continue;
    }
    const marker = REMOVAL_MARKERS.test(line);
    if (marker) historical = true;
    for (const match of line.matchAll(TOOL_REF)) {
      const ref = match[0];
      if (live.has(ref)) continue;
      if (marker || historical) continue;
      bad.push(`${source}: ${ref} — «${line.trim()}»`);
    }
  }
  return bad;
}

/**
 * Голые ссылки `etn.<один сегмент>` не на инструмент (0.17.2, задача
 * 8cba2135). Голая форма — форма ВЫЗОВА, поэтому живым может быть только имя
 * из `tools/list`: тема справочника (`etn.publications`), имя промпта
 * (`etn.how_to_write_batch`), опечатка (`etn.how_to_write_batch2`) и
 * несуществующая тема (`etn.unknown_topic`) в такой форме обманывают агента —
 * он строит вызов и получает неизвестное имя. Допустима форма
 * `etn.guide { topic: "…" }`.
 */
function barePhantomRefs({ source, text }: AgentText): string[] {
  const bad: string[] = [];
  for (const line of text.split('\n')) {
    for (const match of line.matchAll(BARE_REF)) {
      const ref = match[0];
      if (TOOL_REFS.has(ref)) continue;
      bad.push(`${source}: ${ref} — голая ссылка не на инструмент «${line.trim()}»`);
    }
  }
  return bad;
}

/** Сторожевая проверка одного текста: голая ссылка — только имя инструмента. */
function assertNoBarePhantomRefs(text: AgentText): void {
  const bad = barePhantomRefs(text);
  assert.deepEqual(
    bad,
    [],
    `голые ссылки не на инструменты в агентском тексте (${bad.length}):\n${bad.join('\n')}`,
  );
}

/**
 * Тексты промптов снимаются wire-вызовом `prompts/get` в реальной
 * MCP-сессии — ровно то, что видит агент. До исправления ошибки b2223e98
 * захват шёл с production-регистрации в обход протокола: `seed_ids`
 * `etn.generate_report` был объявлен массивом, wire-вызов падал до тела.
 * Теперь промпты достижимы, и сторож ловит не только висячие ссылки, но и
 * нестроковый контракт аргументов (падение `getPrompt`).
 */
async function promptTexts(
  client: Client,
  networkId: string,
  thoughtId: string,
): Promise<AgentText[]> {
  const texts: AgentText[] = [];
  const { prompts } = await client.listPrompts();
  for (const prompt of prompts) {
    texts.push({ source: `prompts/list ${prompt.name}.title`, text: prompt.title ?? '' });
    texts.push({
      source: `prompts/list ${prompt.name}.description`,
      text: prompt.description ?? '',
    });
    for (const argument of prompt.arguments ?? []) {
      if (argument.description !== undefined) {
        texts.push({
          source: `prompts/list ${prompt.name}.arguments.${argument.name}`,
          text: argument.description,
        });
      }
    }
    const result = await client.getPrompt({
      name: prompt.name,
      arguments: wirePromptArguments(prompt.name, networkId, thoughtId),
    });
    for (const message of result.messages) {
      if (message.content.type === 'text') {
        texts.push({ source: `prompt ${prompt.name}`, text: message.content.text });
      }
    }
  }
  return texts;
}

describe('guard: агентские тексты MCP не ссылаются на снятые инструменты (60f085b4)', { skip: !nativeAvailable() }, () => {
  it('tools/list, промпты, ресурсы и etn.guide называют только живые инструменты', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const texts: AgentText[] = [];
        const resourceNames: string[] = [];

        const { tools } = await handle.client.listTools();
        for (const tool of tools) {
          const title = (tool as { title?: string }).title;
          texts.push({ source: `tools/list ${tool.name}.description`, text: tool.description ?? '' });
          if (title !== undefined) texts.push({ source: `tools/list ${tool.name}.title`, text: title });
        }

        texts.push(...(await promptTexts(handle.client, ctx.networkId, ctx.homeId)));

        // MCP-ресурсы — такая же агентская поверхность, как tools/list:
        // описание шаблона уходит агенту в resources/templates/list.
        const { resources } = await handle.client.listResources();
        for (const resource of resources) {
          resourceNames.push(resource.name);
          const title = (resource as { title?: string }).title;
          texts.push({ source: `resources/list ${resource.name}.description`, text: resource.description ?? '' });
          if (title !== undefined) texts.push({ source: `resources/list ${resource.name}.title`, text: title });
        }
        const { resourceTemplates } = await handle.client.listResourceTemplates();
        for (const template of resourceTemplates) {
          resourceNames.push(template.name);
          const title = (template as { title?: string }).title;
          texts.push({
            source: `resources/templates/list ${template.name}.description`,
            text: template.description ?? '',
          });
          if (title !== undefined) {
            texts.push({ source: `resources/templates/list ${template.name}.title`, text: title });
          }
          texts.push({
            source: `resources/templates/list ${template.name}.uriTemplate`,
            text: template.uriTemplate,
          });
        }

        const registry = await handle.client.callTool({ name: 'etn.guide', arguments: {} });
        texts.push({ source: 'etn.guide registry', text: toolText(registry) });
        for (const topic of [...OPS_ACTION_NAMES, ...GUIDE_TOPIC_NAMES]) {
          const result = await handle.client.callTool({ name: 'etn.guide', arguments: { topic } });
          texts.push({ source: `etn.guide topic ${topic}`, text: toolText(result) });
        }

        // Ссылка на другой MCP-ресурс (например `etn.thought.neighbors`) — живая ссылка.
        const live = new Set<string>([...LIVE_REFS, ...resourceNames]);
        const bad = texts.flatMap((text) => danglingRefs(text, live));
        assert.deepEqual(
          bad,
          [],
          `агентские тексты MCP ссылаются на снятые инструменты (${bad.length}):\n${bad.join('\n')}`,
        );
        // Голая ссылка `etn.<один сегмент>` не на инструмент выглядит как
        // вызов, но им не является — ни на одной поверхности её быть не
        // должно (0.17.2, задача 8cba2135).
        for (const text of texts) assertNoBarePhantomRefs(text);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('мутационная самопроверка: висячая ссылка в тексте ресурса и бытовое «удаление» краснеют', () => {
    // Вставка несуществующего инструмента в описание ресурса — сторож обязан
    // покраснеть именно на этой поверхности (возврат верификатора, круг 1).
    const resourceProbe = danglingRefs({
      source: 'resources/templates/list etn.trash.description',
      text: 'Thoughts and links of the network marked for deletion, see `etn.trash.list`.',
    });
    assert.equal(resourceProbe.length, 1);
    assert.match(resourceProbe[0] ?? '', /etn\.trash\.list/);

    // Бытовая лексика «deleted»/«removed» — не маркер снятия инструмента.
    assert.equal(
      danglingRefs({
        source: 'tools/list etn.layers.list.description',
        text: 'Layers marked for deletion are shown together with `etn.layers.ghost_probe`.',
      }).length,
      1,
    );
    assert.equal(
      danglingRefs({
        source: 'probe',
        text: 'Clearing the mark does not touch `etn.layers.ghost_probe`.',
      }).length,
      1,
    );

    // `etn.model` — фантом: тема `model` описывает устройство системы, но не
    // является ни инструментом, ни промптом, поэтому в наборе живых имён её
    // нет (задача 608d738d). Фильтр узкий: снятие ВСЕХ тем из линии — не эта
    // задача, поэтому `etn.publications` остаётся живой и пинится ниже.
    assert.equal(LIVE_REFS.has('etn.model'), false);
    assert.equal(LIVE_REFS.has('etn.publications'), true);

    // Явные формулировки снятия — легальная историческая справка.
    assert.deepEqual(
      danglingRefs({
        source: 'probe',
        text: 'Removed from the permanent set: `etn.layers.merge`.',
      }),
      [],
    );
    assert.deepEqual(
      danglingRefs({
        source: 'probe',
        text: ['9. Migration from the old tools:', '- `etn.thoughts.create` → `thought`.', ''].join('\n'),
      }),
      [],
    );
    assert.deepEqual(
      danglingRefs({
        source: 'probe',
        text: 'These operations are replaced by the batch: `etn.thoughts.create`, `etn.links.create`.',
      }),
      [],
    );
  });

  it('мутационная самопроверка: голая ссылка не на инструмент краснеет, guide-форма — нет (8cba2135)', () => {
    // Рецидив задачи: «(`details.fields`). Step-by-step —
    // `etn.how_to_write_batch`.» в описании `etn.thoughts.write` — имя
    // промпта/темы, но не инструмент `tools/list`. Вставка такой строки в
    // описание обязана краснить сторож (assert.throws — образец самопроверок
    // проекта), а форма `etn.guide { topic: "…" }` — проходить.
    assert.throws(
      () =>
        assertNoBarePhantomRefs({
          source: 'tools/list etn.thoughts.write.description',
          text: '(`details.fields`). Step-by-step — `etn.how_to_write_batch`.',
        }),
      /etn\.how_to_write_batch/,
    );
    assert.doesNotThrow(() =>
      assertNoBarePhantomRefs({
        source: 'tools/list etn.thoughts.write.description',
        text: '(`details.fields`). Step-by-step — `etn.guide { topic: "how_to_write_batch" }`.',
      }),
    );
    // Правило смотрит на голую форму, а не на список известных тем: опечатка
    // (`…batch2`) и несуществующая тема (`…unknown_topic`) краснеют так же —
    // именно эту дыру закрыло расширение правила (вердикт верификатора).
    assert.throws(
      () =>
        assertNoBarePhantomRefs({
          source: 'tools/list etn.thoughts.write.description',
          text: 'Step-by-step — `etn.how_to_write_batch2`.',
        }),
      /etn\.how_to_write_batch2/,
    );
    assert.throws(
      () => assertNoBarePhantomRefs({ source: 'probe', text: 'See `etn.unknown_topic`.' }),
      /etn\.unknown_topic/,
    );
    // Живой инструмент в голой форме (`etn.ops`, `etn.guide`) — не красное:
    // правило разрешает ровно имена из `tools/list`.
    assert.doesNotThrow(() =>
      assertNoBarePhantomRefs({ source: 'probe', text: 'Use `etn.ops` or `etn.guide`.' }),
    );
    // Тема `publications` — только справочник: голая ссылка красная, даже
    // несмотря на то, что `LIVE_REFS` считает её живой для полной формы.
    assert.throws(
      () => assertNoBarePhantomRefs({ source: 'probe', text: 'See `etn.publications`.' }),
      /etn\.publications/,
    );
    // Многосегментные ссылки — не голая форма: адрес действия `etn.ops`,
    // действие публикаций и имя MCP-ресурса проходят (их судит `danglingRefs`).
    assert.doesNotThrow(() =>
      assertNoBarePhantomRefs({
        source: 'probe',
        text: '`etn.ops { action: "attachments.upload" }`, `etn.publications.create`, `etn.thought.neighbors`.',
      }),
    );
    // Полная форма живого инструмента (`etn.thoughts.write`) — не голая.
    assert.doesNotThrow(() =>
      assertNoBarePhantomRefs({ source: 'probe', text: 'Call `etn.thoughts.write`.' }),
    );
  });

  it('etn.thoughts.find_duplicates отправляет к живому etn.thoughts.write (исходный дефект)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const { tools } = await handle.client.listTools();
        const tool = tools.find((candidate) => candidate.name === 'etn.thoughts.find_duplicates');
        assert.ok(tool !== undefined, 'etn.thoughts.find_duplicates отсутствует в tools/list');
        assert.match(tool.description ?? '', /`etn\.thoughts\.write`/);
        assert.doesNotMatch(tool.description ?? '', /etn\.thoughts\.create/);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});

/* self-source-anchors:start */
/**
 * Якорь самопроверки: полный текст каждого верхнеуровневого `it(...)` этого
 * файла удержан по хешу, а весь остальной код, фикстуры и чтения источников —
 * хешем скелета (файл без блока якорей, комментариев и `it`). Снятие `it`,
 * изменение ассерта, no-op помощника или подмена чтения/источника — красный;
 * пара взаимных якорных `it` ловит снятие каждого из них и подмену собственного
 * чтения; границы самопроверки — точный список 1–4 в шапке файла, пересчёт —
 * `npm run guard:anchors -- <пакет>`; свежесть якорей стережёт
 * `guard-anchors-fresh.test.ts`.
 */
const SELF_SOURCE_SKELETON_HASH = 'b62ec7216a34503c';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'tools/list, промпты, ресурсы и etn.guide называют только живые инструменты', hash: '336be92ab3b8977e' },
  { name: 'мутационная самопроверка: висячая ссылка в тексте ресурса и бытовое «удаление» краснеют', hash: '370c107d68a1e28d' },
  { name: 'мутационная самопроверка: голая ссылка не на инструмент краснеет, guide-форма — нет (8cba2135)', hash: '50f17db778e7dc45' },
  { name: 'etn.thoughts.find_duplicates отправляет к живому etn.thoughts.write (исходный дефект)', hash: '4ecd08aaff75fa56' },
  { name: 'якорь самопроверки: тексты it не сокращены (прямой)', hash: '20a7fb8741d0850c' },
  { name: 'якорь самопроверки: тексты it не сокращены (взаимный)', hash: '9af619796dab2b86' },
];

describe('якорь самопроверки: тексты it не сокращены', () => {
  it('якорь самопроверки: тексты it не сокращены (прямой)', () => {
    const source = fs.readFileSync(new URL(import.meta.url), 'utf8');
    assert.equal(
      fs.statSync(new URL(import.meta.url)).size,
      Buffer.byteLength(source, 'utf8'),
      'чтение сторожа не совпадает с реальным размером файла',
    );
    const skeletonFound = selfSourceSkeletonViolations(source, SELF_SOURCE_SKELETON_HASH);
    assert.deepEqual(skeletonFound, [], skeletonFound.join('\n'));
    assert.equal(
      selfSourceSkeletonViolations('const x = 1;', 'broken').length,
      1,
      'фикстура скелета: несовпавший якорь — красный',
    );
    assert.equal(
      selfSourceSkeletonViolations('const x = 1;', selfSourceSkeletonHash('const x = 1;')).length,
      0,
      'фикстура скелета: совпавший якорь — чисто',
    );
    const found = selfSourceAnchorsViolations(source, SELF_SOURCE_ANCHORS);
    assert.deepEqual(found, [], found.join('\n'));
    const probe = 'it("x", () => { assert.ok(true); })';
    assert.equal(
      selfSourceAnchorsViolations(probe, [{ name: 'x', hash: selfSourceAnchorHash(probe) }]).length,
      0,
      'фикстура якоря: совпадающий текст — чисто',
    );
    assert.equal(
      selfSourceAnchorsViolations(probe, [{ name: 'x', hash: 'broken' }]).length,
      1,
      'фикстура якоря: изменённый текст — красный',
    );
  });

  it('якорь самопроверки: тексты it не сокращены (взаимный)', () => {
    const source = fs.readFileSync(new URL(import.meta.url), 'utf8');
    assert.equal(
      fs.statSync(new URL(import.meta.url)).size,
      Buffer.byteLength(source, 'utf8'),
      'чтение сторожа не совпадает с реальным размером файла',
    );
    const skeletonFound = selfSourceSkeletonViolations(source, SELF_SOURCE_SKELETON_HASH);
    assert.deepEqual(skeletonFound, [], skeletonFound.join('\n'));
    const found = selfSourceAnchorsViolations(source, SELF_SOURCE_ANCHORS);
    assert.deepEqual(found, [], found.join('\n'));
  });
});
/* self-source-anchors:end */
