/**
 * Сторож: агентские тексты MCP учат связи свойством, а не техническим полем
 * (задача 16e012ef, решение пользователя 2026-12-05; законы — `conventions`
 * сети ETN, раздел «Связи и свойства (0.17.1)»).
 *
 * Класс дефекта: `description` инструмента, описание поля `inputSchema`,
 * промпт `etn.how_to_write_batch` или тема `etn.guide` подают `links[]`,
 * `direction`, `dir`, `side`, `name_forward`/`name_reverse` как способ
 * связать две мысли. Холодный агент читает только `tools/list` и уходит в
 * `links[]` + `direction` вместо «заполни подходящее свойство в мысли —
 * зеркальное заполнится само». Исходная ревизия — задача `acf435cc` (правила
 * сети) и `16e012ef` (тексты MCP).
 *
 * Правило сторожа:
 *   * предложение, где рядом стоят техническое поле и формулировка «как
 *     связать», обязано нести разрешающую рамку — «technical», «not the way»,
 *     отрицание или форму чтения (`read`, `counters`, `operand`, `filter`,
 *     `response`, `payload`, `bulk`): читающие поля (`dir`, `parents`/
 *     `children`, `meta.link_stats.direction`, `name_forward`/`name_reverse`)
 *     — законная форма ответа, а не решение агента;
 *   * точные легаси-формулировки, учившие направлению связи, запрещены всегда;
 *   * переведённые имена структурных свойств («Parents»/«Children» в кавычках)
 *     не выдаются за ключи сети: ключи — имена сети, как на карточке мысли
 *     (DoD п.1 задачи 16e012ef);
 *   * канон проверяется положительно: `etn.thoughts.write` и
 *     `etn.properties.add` называют путь через свойство и зеркало, шаблон
 *     how-to не показывает связь через `links[]` с `type`.
 *
 * Поверхности — ровно те, что видит агент: `tools/list` (описания и
 * `inputSchema`), промпты через wire-вызов `prompts/get`, реестр `etn.guide`
 * и каждая его тема. Сторож поднимает реальную MCP-сессию поверх
 * production-фабрики. Пропускается без нативного биндинга `better-sqlite3`.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { Client } from '@modelcontextprotocol/sdk/client/index.js';

import { GUIDE_TOPIC_NAMES } from '../src/mcp/tools/ops-catalog.js';
import {
  buildMcpContext,
  closeMcpContext,
  connectMcpClient,
  nativeAvailable,
  toolText,
  wirePromptArguments,
  type McpTestContext,
} from './mcp-helpers.js';

/** Одна агентская поверхность: откуда текст и сам текст. */
interface AgentText {
  source: string;
  text: string;
}

/** Технические поля: допустимы только как технический адрес или форма ответа. */
const TECHNICAL_FIELD =
  /(?:links\[\]|\bdirection\b|\bdir\b|\bside\b|\bname_forward\b|\bname_reverse\b|\blink_direction\b)/u;

/** Формулировки «как связать мысли»: не в одном предложении с техническим полем. */
const LINKING_CUE =
  /\b(?:to link|to connect|to attach|link (?:two|both|the|these) thoughts?|connect (?:two|the) thoughts?|attach (?:two|the) thoughts?|creates? (?:a )?links?|creating links?|the way to link)\b/iu;

/**
 * Разрешающая рамка: технический адрес/форма чтения ИМЕННО поля, отрицание или
 * ограничение. Рамка действует только в своей клаузе (аудит проверок
 * 12.12.2026): раньше `\bread\b` разрешал всё предложение, и совет
 * «Use `links[]` to link two thoughts, then read the result» проходил зелёным.
 * Поэтому из рамки убраны свободные `read`/`filter`/`response`/`payload`/
 * `bulk` — они описывают чтение, а не снимают запрет учить связи через поле.
 * `needs no` — отрицание необходимости поля в клаузе («needs no `links[]`
 * entry»), а не маркер рамки для совета: совет всё равно требует своей рамки.
 */
const TECHNICAL_FRAME =
  /\btechnical\b|\bnot the way\b|\bdoes not\b|\bdo not\b|\bis not\b|\bare not\b|\bnever\b|\bnot a\b|\bnot the\b|\bneeds? no\b|\breading form\b|\bread-only\b|\bcounters?\b|\boperand\b/iu;

/** Клаузы предложения: запятая, точка с запятой, двоеточие. Рамка в соседней
 *  клаузе НЕ разрешает совет использовать техническое поле — «then read the
 *  result» после «Use `links[]` to link two thoughts» не является рамкой. */
function clausesOf(sentence: string): string[] {
  return sentence
    .split(/[,;:]/u)
    .map((clause) => clause.trim())
    .filter((clause) => clause !== '');
}

/**
 * Предложения агентской поверхности. Кроме `.!?` границами служат маркдаун-
 * маркеры: список ` - ` пункт реестра`etn.guide` и заголовок `##`. Без этого
 * весь реестр — одно «предложение», и рамка/поле из разных пунктов склеивались
 * (ложная зелень 12.12.2026).
 */
function sentencesOf(text: string): string[] {
  return text
    .replace(/\s+/gu, ' ')
    .split(/(?<=[.!?])\s+|\s+-\s+|\s+(?=##\s)/u)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== '');
}

/**
 * Проза схемы `inputSchema` — только строковые ЗНАЧЕНИЯ (описания полей), а не
 * сырой JSON. Сырой JSON дробится запятыми/двоеточиями структуры на
 * псевдоклаузы и даёт ложные срабатывания; агенту важна проза, которую он
 * читает, — имена полей в описаниях и так называют себя в бэктиках.
 */
function schemaDescriptions(schema: unknown): string {
  const texts: string[] = [];
  const walk = (value: unknown): void => {
    if (typeof value === 'string') {
      if (value.includes(' ')) texts.push(value);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    if (typeof value === 'object' && value !== null) {
      for (const item of Object.values(value)) walk(item);
    }
  };
  walk(schema);
  return texts.join('. ');
}

/** Легаси-формулировки, учившие направлению связи (задача 16e012ef). */
const LEGACY_PHRASING: readonly RegExp[] = [
  /hung under the target/iu,
  /becomes the parent of the target/iu,
  /each link addresses its target/iu,
  /role of target_thought_id/iu,
  /display name of the binding side/iu,
  /the side when one symmetric name maps to both\b/iu,
  /links\[0\]/iu,
];

/**
 * Переведённые имена структурных свойств, выданные за ключи сети (DoD п.1):
 * ключ — имя сети, как на карточке мысли, а не перевод-ярлык «Parents»/
 * «Children». Ловятся только кавычки: строчные `parents`/`children` — законные
 * значения `dir` и формы ответа.
 */
const TRANSLATED_STRUCTURAL_KEY =
  /(?:"(?:Parents|Children)"|'(?:Parents|Children)'|`(?:Parents|Children)`)/u;

/** Нарушения правила «ключи структурных свойств — имена сети» на поверхности. */
export function structuralKeyViolations({ source, text }: AgentText): string[] {
  const bad: string[] = [];
  for (const sentence of sentencesOf(text)) {
    const shown = sentence.slice(0, 200);
    if (TRANSLATED_STRUCTURAL_KEY.test(sentence)) {
      bad.push(`${source}: переведённое имя структурного свойства выдано за ключ — «${shown}»`);
    }
  }
  return bad;
}

/** Нарушения правила на одной поверхности (экспортируется для мутационной пробы). */
export function linkGuidanceViolations({ source, text }: AgentText): string[] {
  const bad: string[] = [];
  for (const sentence of sentencesOf(text)) {
    const shown = sentence.slice(0, 200);
    for (const legacy of LEGACY_PHRASING) {
      if (legacy.test(sentence)) {
        bad.push(`${source}: легаси-формулировка направления связи — «${shown}»`);
      }
    }
    // Техническое поле и «как связать» в одном предложении: рамка обязана
    // стоять и в клаузе с полем, и в клаузе с советом. Совет «Use `links[]` to
    // link two thoughts, then read the result» краснеет — «read» в соседней
    // клаузе рамкой не считается. Рамка только у поля тоже не разрешает:
    // «`links[]` is a technical address; use it to link two thoughts» краснеет
    // (аудит 12.12.2026). Текст «`links[]` is a technical address …, not the
    // way to link thoughts» зелёный: рамка есть и у поля, и у совета.
    if (!TECHNICAL_FIELD.test(sentence) || !LINKING_CUE.test(sentence)) continue;
    const clauses = clausesOf(sentence);
    const fieldClauses = clauses.filter((clause) => TECHNICAL_FIELD.test(clause));
    const cueClauses = clauses.filter((clause) => LINKING_CUE.test(clause));
    const framed = (clause: string): boolean => TECHNICAL_FRAME.test(clause);
    const fieldAndCueUnframed = clauses.some(
      (clause) => TECHNICAL_FIELD.test(clause) && LINKING_CUE.test(clause) && !framed(clause),
    );
    const crossClauseUnframed =
      fieldClauses.length > 0 &&
      cueClauses.length > 0 &&
      (!fieldClauses.some(framed) || !cueClauses.some(framed));
    if (fieldAndCueUnframed || crossClauseUnframed) {
      bad.push(`${source}: техническое поле подано как способ связать мысли — «${shown}»`);
    }
  }
  return bad;
}

/** Тексты промптов — wire-вызовом `prompts/get`, ровно как у агента. */
async function promptTexts(
  client: Client,
  networkId: string,
  thoughtId: string,
): Promise<AgentText[]> {
  const texts: AgentText[] = [];
  const { prompts } = await client.listPrompts();
  for (const prompt of prompts) {
    texts.push({ source: `prompts/list ${prompt.name}.description`, text: prompt.description ?? '' });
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

/** Все агентские поверхности, которые обязаны держать закон «связь = свойство». */
async function agentSurfaces(ctx: McpTestContext): Promise<AgentText[]> {
  const handle = await connectMcpClient(ctx, ctx.adminKey);
  try {
    const texts: AgentText[] = [];
    const { tools } = await handle.client.listTools();
    for (const tool of tools) {
      texts.push({ source: `tools/list ${tool.name}.description`, text: tool.description ?? '' });
      texts.push({
        source: `tools/list ${tool.name}.inputSchema`,
        text: schemaDescriptions(tool.inputSchema),
      });
    }
    texts.push(...(await promptTexts(handle.client, ctx.networkId, ctx.homeId)));

    const registry = await handle.client.callTool({ name: 'etn.guide', arguments: {} });
    texts.push({ source: 'etn.guide registry', text: toolText(registry) });
    for (const topic of GUIDE_TOPIC_NAMES) {
      const response = await handle.client.callTool({
        name: 'etn.guide',
        arguments: { topic },
      });
      assert.equal(response.isError, undefined, `etn.guide { topic: "${topic}" }: ${toolText(response)}`);
      texts.push({ source: `etn.guide ${topic}`, text: toolText(response) });
    }
    return texts;
  } finally {
    await handle.close();
  }
}

/** Один инструмент из `tools/list` по имени. */
function toolSurface(surfaces: readonly AgentText[], name: string): string {
  const description = surfaces.find((s) => s.source === `tools/list ${name}.description`);
  assert.ok(description !== undefined, `инструмент ${name} отсутствует в tools/list`);
  return description.text;
}

describe('guard: MCP учит связи свойством, а не направлением (16e012ef)', { skip: !nativeAvailable() }, () => {
  it('tools/list, промпты и все темы etn.guide не подают технические поля как способ связи', async () => {
    const ctx = await buildMcpContext();
    try {
      const surfaces = await agentSurfaces(ctx);
      const violations = surfaces.flatMap((surface) => [
        ...linkGuidanceViolations(surface),
        ...structuralKeyViolations(surface),
      ]);
      assert.deepEqual(
        violations,
        [],
        `технические поля/переведённые имена поданы как способ связи:\n${violations.join('\n')}`,
      );
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('канон: связь — свойство мысли с автоматическим зеркалом; структурный путь назван', async () => {
    const ctx = await buildMcpContext();
    try {
      const surfaces = await agentSurfaces(ctx);
      const write = toolSurface(surfaces, 'etn.thoughts.write');
      for (const phrase of ['mirror property', 'structural parent', '`etn.properties.add`']) {
        assert.ok(write.includes(phrase), `etn.thoughts.write: нет канона «${phrase}»;\n${write}`);
      }
      const add = toolSurface(surfaces, 'etn.properties.add');
      for (const phrase of ['technical address', 'both sides', 'mirror property']) {
        assert.ok(add.includes(phrase), `etn.properties.add: нет канона «${phrase}»;\n${add}`);
      }

      // Ключи структурных свойств — имена сети, как на карточке (DoD п.1).
      const structure = toolSurface(surfaces, 'etn.networks.structure');
      for (const phrase of [
        'structural parent/child',
        'network names visible on the thought card',
      ]) {
        assert.ok(
          structure.includes(phrase),
          `etn.networks.structure: нет правила «${phrase}»;\n${structure}`,
        );
      }

      // Шаблон how-to (промпт и тема гайда — один текст) не показывает связь
      // двух мыслей через `links[]` с `type`; технический адрес `target_ref`
      // как единственная оставшаяся роль поля назван.
      const howToPrompt = surfaces.find((s) => s.source === 'prompt etn.how_to_write_batch');
      assert.ok(howToPrompt !== undefined, 'промпт etn.how_to_write_batch отсутствует');
      const howToTopic = surfaces.find((s) => s.source === 'etn.guide how_to_write_batch');
      assert.ok(howToTopic !== undefined, 'тема etn.guide how_to_write_batch отсутствует');
      for (const [label, text] of [
        ['prompt', howToPrompt.text],
        ['guide topic', howToTopic.text],
      ] as const) {
        const fenced = text.match(/```[\s\S]*?```/u);
        assert.ok(fenced !== null, `how-to ${label}: нет JSON-шаблона в фенсе`);
        assert.ok(
          !/"links"\s*:/u.test(fenced[0]),
          `how-to ${label}: шаблон снова показывает связь через links[]:\n${fenced[0]}`,
        );
        assert.ok(text.includes('target_ref'), `how-to ${label}: потерян технический адрес target_ref`);
        assert.ok(text.includes('mirror property'), `how-to ${label}: потерян канон зеркала`);
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('правило не вакуумное: легаси-текст краснеет, читающее поле — нет', () => {
    const legacy = linkGuidanceViolations({
      source: 'mutation:legacy',
      text: 'To link two thoughts, use `links[]` with `direction: parent` or `child`.',
    });
    assert.ok(legacy.length > 0, 'сторож не поймал связь через links[]/direction');
    const technical = linkGuidanceViolations({
      source: 'mutation:technical',
      text: "`links[]` is a technical address for the edge's own comment, not the way to link thoughts.",
    });
    assert.deepEqual(technical, [], `разрешённая техническая рамка ложно покраснела: ${technical.join('; ')}`);

    // Ложная зелень (аудит проверок 12.12.2026): `\bread\b` в рамке разрешал
    // всё предложение, и совет использовать `links[]` с «read» проходил
    // зелёным. Рамка теперь клаузная, а `read`/`filter`/`response` из неё убраны.
    const adviceWithRead = linkGuidanceViolations({
      source: 'mutation:read-advice',
      text: 'Use `links[]` to link two thoughts, then read the result.',
    });
    assert.ok(
      adviceWithRead.length > 0,
      'сторож пропустил совет использовать links[] с «read» в соседней клаузе',
    );

    // Вторая половина той же ложной зелени (аудит 12.12.2026): рамка стоит
    // только у поля, а совет в соседней клаузе не обрамлён. Техническое
    // описание поля не разрешает совет использовать его для связи.
    const frameOnFieldOnly = linkGuidanceViolations({
      source: 'mutation:frame-on-field-only',
      text: '`links[]` is a technical address; use it to link two thoughts.',
    });
    assert.ok(
      frameOnFieldOnly.length > 0,
      'сторож пропустил совет использовать links[], когда рамка стоит только у поля',
    );

    const reading = linkGuidanceViolations({
      source: 'mutation:reading',
      text: '`meta.link_stats` — active link counters by `(link_type_id, direction)` with type names.',
    });
    assert.deepEqual(reading, [], `читающее поле ложно покраснело: ${reading.join('; ')}`);

    const hanging = linkGuidanceViolations({
      source: 'mutation:hanging',
      text: '`direction`: `parent` — the current thought is hung UNDER the target.',
    });
    assert.ok(hanging.length > 0, 'сторож не поймал легаси-формулировку направления');

    const translatedKey = structuralKeyViolations({
      source: 'mutation:translated-key',
      text: 'property values (the structural link properties "Parents"/"Children" are summarized by `counters` and not repeated)',
    });
    assert.ok(
      translatedKey.length > 0,
      'сторож не поймал переведённые имена структурных свойств, выданные за ключи',
    );

    const networkKey = structuralKeyViolations({
      source: 'mutation:network-key',
      text: 'their keys are the network names visible on the thought card',
    });
    assert.deepEqual(
      networkKey,
      [],
      `правило о именах сети ложно покраснело: ${networkKey.join('; ')}`,
    );
  });

  it('каждая легаси-формулировка родительской ревизии краснеет (исходный текст 16e012ef)', () => {
    // Тексты из родительского коммита задачи — сторож обязан краснеть на них,
    // иначе «зелёный» не доказывает, что класс закрыт.
    const legacyTexts = [
      '5. Links — `links[]`: each link addresses its target either by `target_id` (an existing thought) or by `target_ref` (a ref inside this same batch).',
      '`direction`: `parent` — the current thought is hung UNDER the target; `child` — the current thought becomes the parent of the target.',
      'Role of target_thought_id for the NEW thought: "parent" — attach the new thought UNDER target_thought_id.',
      'A link property is addressed by ANY name under which it is visible on the card: the canonical registry name or the display name of the binding side (`name_forward`/`name_reverse`).',
      'Accepts an optional `side` (`source` | `target`): it addresses the side when one symmetric name maps to both, or creates the side that is still missing on the thought.',
      '- `etn.links.create` → one item with `links[0]`. Properties/comment on a link are now inline, not separate calls.',
    ];
    for (const text of legacyTexts) {
      assert.ok(
        linkGuidanceViolations({ source: 'parent-revision', text }).length > 0,
        `легаси-текст прошёл зелёным:\n${text}`,
      );
    }
  });
});
