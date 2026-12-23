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
 *   * каждая клауза предложения, где рядом стоят техническое поле и
 *     формулировка «как связать», обязана нести разрешающую рамку —
 *     «technical», «not the way», отрицание или форму чтения (`counters`,
 *     `operand`): читающие поля (`dir`, `parents`/`children`,
 *     `meta.link_stats.direction`, `name_forward`/`name_reverse`) — законная
 *     форма ответа, а не решение агента; рамка в соседней клаузе (в том числе
 *     после тире) совет не разрешает;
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
 * и каждая его тема, а также MCP-ресурсы: `resources/list` и
 * `resources/templates/list` (имена и описания) плюс чтение ресурсов
 * (`resources/read`, включая `etn://networks/{id}`). Сторож поднимает
 * реальную MCP-сессию поверх production-фабрики. Пропускается без нативного
 * биндинга `better-sqlite3`.
 *
 * Самопроверка (стандарт f36a5207). Линии включения по данным: список
 * {@link RESOURCE_SURFACE_SOURCES} — каждая запись линии обязана быть непустой
 * (прямое покрытие), и каждый фактический `resources/*`-источник обязан быть
 * покрыт записью линии (обратное покрытие): снятие одной записи при живых
 * данных краснит, а не молча сужает проверку. Реестры снятых форм
 * {@link REMOVED_WRITE_FORMS} и {@link REMOVED_BULK_UPDATE_FORMS} — по
 * образцу-негативу на запись, счётчики сверяются по данным. Образцы снятой
 * записи связи проходят ТЕМ ЖЕ обходом, что и живые поверхности: снятие
 * правила из обхода оставляет их не пойманными. Удаление всего блока
 * `resources/*` вместе с линией включения (M1b) и одновременное удаление
 * правила снятых форм, его образцов и проверки краснят якорь самопроверки
 * этого файла.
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
import {
  selfSourceAnchorHash,
  selfSourceAnchorsViolations,
  selfSourceSkeletonHash,
  selfSourceSkeletonViolations,
} from './guard-helpers.js';

/** Одна агентская поверхность: откуда текст и сам текст. */
interface AgentText {
  source: string;
  text: string;
}

/** Технические поля: допустимы только как технический адрес или форма ответа. */
const TECHNICAL_FIELD =
  /(?:links\[\]|\bdirection\b|\bdir\b|\bside\b|\bname_forward\b|\bname_reverse\b|\blink_direction\b)/u;

/**
 * Формулировки «как связать мысли»: инфинитив (`to link`), императив и
 * герундий с определителем и без (`link thoughts`, `linking two thoughts`,
 * `linking the two thoughts`, `connecting both of the thoughts`), а также
 * легаси-обороты. Не в одном предложении с техническим полем без рамки.
 * Составные определители `the`/`these`/`those`/`both (of) (the)` и `two`
 * добавлены проверкой `10de75e4`.
 *
 * Граница эвристики (осознанно): покрыты инфинитив, императив, герундий и
 * перечисленные определители; НЕ покрыты экзотические формулировки — «link
 * some thoughts», «link a pair of thoughts», «link a couple of thoughts»,
 * герундий с `a` («linking a thought»). Описательная проза с теми же словами
 * («the link the thoughts refer to») при техническом поле в предложении
 * покраснеет — принятая цена; на 79 поверхностях таких нет. Расширять список —
 * только на реальном воспроизведении, а не «на всякий случай»: каждое
 * расширение рискует ложным красным на технических описаниях.
 */
const LINKING_CUE =
  /\b(?:to link|to connect|to attach|(?:linking|connecting|attaching|link|connect|attach) (?:the |these |those |both (?:of )?(?:the )?)?(?:two )?thoughts?|creates? (?:a )?links?|creating links?|the way to link)\b/iu;

/**
 * Разрешающая рамка: технический адрес/форма чтения ИМЕННО поля, отрицание или
 * ограничение. Рамка действует только в своей клаузе (аудит проверок
 * 12.12.2026): раньше `\bread\b` разрешал всё предложение, и совет
 * «Use `links[]` to link two thoughts, then read the result» проходил зелёным.
 * Поэтому из рамки убраны свободные `read`/`filter`/`response`/`payload`/
 * `bulk` — они описывают чтение, а не снимают запрет учить связи через поле.
 * Сторож сам держит это сужение: негатив «поле и совет в одной клаузе»
 * («Use `links[]` to link two thoughts and read the result.») обязан краснеть,
 * а возврат `read` в рамку ломает самопроверку.
 * `needs no` — отрицание необходимости поля в клаузе («needs no `links[]`
 * entry»), а не маркер рамки для совета: совет всё равно требует своей рамки.
 */
const TECHNICAL_FRAME =
  /\btechnical\b|\bnot the way\b|\bdoes not\b|\bdo not\b|\bis not\b|\bare not\b|\bnever\b|\bnot a\b|\bnot the\b|\bneeds? no\b|\breading form\b|\bread-only\b|\bcounters?\b|\boperand\b/iu;

/**
 * Канонический совет: связать мысли заполнением подходящего свойства (и/или
 * зеркала). Освобождает от рамки САМУ клаузу-совет (или придаточное цели, за
 * которым сразу идёт такая клауза) — но не всё предложение (проверка
 * bc4b48df): иначе «…; fill the appropriate property; to link two thoughts,
 * use `links[]`» освобождал придаточное, а необрамлённое указание
 * использовать поле уходило из-под проверки. Освобождение действует только
 * когда ВСЕ клаузы с техническим полем обрамлены: рядом не должно стоять
 * указания использовать поле. Ложные красные, которые канон снимает:
 * «To link two thoughts, fill the appropriate property; `links[]` is a
 * technical address.» и «…; use the mirror property to link two thoughts.».
 */
const PROPERTY_CANON =
  /\b(?:fill|fills|filling|set|sets|setting)\b[^.;]{0,60}\bpropert(?:y|ies)\b|\bmirror propert(?:y|ies)\b|`etn\.properties\.add`/iu;

/** Придаточное цели «to link/connect/attach …» — не совет, а вводная фраза.
 *  Освобождается, только если следующая клауза называет путь через свойство. */
const PURPOSE_CLAUSE = /^(?:so as\s+)?to\s+(?:link|connect|attach)\b/iu;

/** Клаузы предложения: запятая, точка с запятой, двоеточие и тире (em/en dash,
 *  дефис с пробелами). Тире — такой же делитель, как `;`: без него совет после
 *  тире склеивался с обрамлённым полем и проходил зелёным («`links[]` is a
 *  technical address — use it to link two thoughts»). Рамка в соседней клаузе
 *  НЕ разрешает совет использовать техническое поле — «then read the result»
 *  после «Use `links[]` to link two thoughts» не является рамкой. */
function clausesOf(sentence: string): string[] {
  return sentence
    .split(/[,;:]|\s+[—–-]\s+/u)
    .map((clause) => clause.trim())
    .filter((clause) => clause !== '');
}

/**
 * Предложения агентской поверхности. Кроме `.!?` границами служат маркдаун-
 * маркеры: пункт списка (строка, начинающаяся с `- `, — реестр `etn.guide`
 * собран из строк `- **action** — when`) и заголовок `##`. Без этого весь
 * реестр — одно «предложение», и рамка/поле из разных пунктов склеивались
 * (ложная зелень 12.12.2026). Тире ВНУТРИ прозы границей предложения не
 * является: оно делит клаузы (`clausesOf`), иначе вариант воспроизведения
 * «…, not the way to link thoughts - use it to link two thoughts» снова
 * зеленел бы (аудит 12.12.2026).
 */
function sentencesOf(text: string): string[] {
  return text
    .replace(/\n\s*-\s+/gu, '\n\uE000 ')
    .replace(/\s+/gu, ' ')
    .split(/\uE000|(?<=[.!?])\s+|\s+(?=##\s)/u)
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

/**
 * Обещания, снятые из ответа `etn.networks.structure` в 0.17.2 (задача
 * 31d66cd6, требование cca482ba): превью постоянных комментариев разделов,
 * значения свойств разделов, справочники `thought_types`/`node_section_type`.
 * Новый ответ их не отдаёт; описание, которое их обещает, готовит агента к
 * полям, которых нет. Проверка отрицательная — на весь текст описания.
 */
const STRUCTURE_REMOVED_CLAIMS: readonly RegExp[] = [
  /preview/iu,
  /property values/iu,
  /thought_types/u,
  /node_section_type/u,
];

/**
 * Легаси-фразы — по одной на запись {@link STRUCTURE_REMOVED_CLAIMS} (задача
 * 31d66cd6). Самопроверка идёт по данным, без ручных счётчиков: каждая фраза
 * обязана краснеть, а суммарное число нарушений на общем тексте — равняться
 * числу записей реестра. Снятие ЛЮБОЙ записи оставляет её фразу не пойманной
 * и краснит сторож; запись без образца ломает равенство.
 */
const STRUCTURE_LEGACY_SAMPLES: readonly string[] = [
  'with permanent-comment previews (600 chars)',
  'property values',
  '`thought_types`',
  '`node_section_type`',
];

/** Нарушения: описание `etn.networks.structure` обещает снятые поля. */
export function structureDescriptionViolations({ source, text }: AgentText): string[] {
  const bad: string[] = [];
  for (const claim of STRUCTURE_REMOVED_CLAIMS) {
    const match = claim.exec(text);
    if (match !== null) {
      bad.push(`${source}: описание обещает снятое поле — «${match[0]}»`);
    }
  }
  return bad;
}

/**
 * Снятые в 0.17.2 формы технической записи связи (задача b6c867d4, требование
 * 8cc693c7): `links[]` на `etn.thoughts.write` и локальный адрес цели
 * `target_ref`. Связь ставится значением свойства-связи; постоянный
 * комментарий ребра — `etn.properties.add`. Правило отрицательное — на весь
 * текст поверхности: даже «техническим адресом» эти формы агенту не нужны.
 */
const REMOVED_WRITE_FORMS: readonly RegExp[] = [/links\[\]/u, /\btarget_ref\b/u];

/**
 * Образец-негатив на каждую запись {@link REMOVED_WRITE_FORMS}: снятие записи
 * оставляет её образец не пойманным и краснит самопроверку. Живые поверхности
 * проходят тем же правилом, а образцы — тем же обходом в тесте 1: снятие
 * правила из обхода оставляет образцы не пойманными.
 */
const REMOVED_WRITE_SAMPLES: readonly string[] = [
  'Step 5: `links[]` — one item per edge.',
  'A local `ref` resolves as `target_ref` inside the same batch.',
];

/** Нарушения: снятая форма записи связи вернулась на агентскую поверхность. */
export function removedWriteFormViolations({ source, text }: AgentText): string[] {
  const bad: string[] = [];
  for (const form of REMOVED_WRITE_FORMS) {
    const match = form.exec(text);
    if (match !== null) {
      bad.push(`${source}: снятая форма записи связи вернулась — «${match[0]}»`);
    }
  }
  return bad;
}

/**
 * Снятые в 0.17.2 операции и параметры `etn.thoughts.bulk_update` (задача
 * b6c867d4, требование b7372604): массовая перецепка — REST
 * `POST /thoughts/batch` и панель «Структуры», не агентский путь через MCP.
 * Границы слова обязательны: `unlink_parents` содержит `link_parents`, а
 * `unlink_children` — `link_children` подстрокой, и проверка без `\b` давала
 * ложные совпадения.
 */
const REMOVED_BULK_UPDATE_FORMS: readonly RegExp[] = [
  /\blink_parents\b/u,
  /\blink_children\b/u,
  /\bset_only_parents\b/u,
  /\bunlink_parents\b/u,
  /\bunlink_children\b/u,
  /\bparent_ids\b/u,
  /\bchild_ids\b/u,
];

/** Образец-негатив на каждую запись {@link REMOVED_BULK_UPDATE_FORMS}. */
const REMOVED_BULK_UPDATE_SAMPLES: readonly string[] = [
  '`link_parents` — attach parents to each thought.',
  '`link_children` — attach children to each thought.',
  '`set_only_parents` — replace the parent set.',
  '`unlink_parents` — detach parents.',
  '`unlink_children` — detach children.',
  '`parent_ids` — parent ids for the op.',
  '`child_ids` — child ids for the op.',
];

/** Нарушения: описание `etn.thoughts.bulk_update` обещает снятое. */
export function removedBulkUpdateFormViolations({ source, text }: AgentText): string[] {
  const bad: string[] = [];
  for (const form of REMOVED_BULK_UPDATE_FORMS) {
    const match = form.exec(text);
    if (match !== null) {
      bad.push(`${source}: снятая операция/параметр bulk_update вернулись — «${match[0]}»`);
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
    // Техническое поле и «как связать» в одном предложении: рамка обязательна
    // у КАЖДОЙ клаузы с советом (аудит 12.12.2026 — `some` пропускал
    // «…; use it to link two thoughts», если другая клауза с советом была
    // обрамлена). Рамка только у поля тоже не разрешает: «`links[]` is a
    // technical address; use it to link two thoughts» краснеет. Текст
    // «`links[]` is a technical address …, not the way to link thoughts»
    // зелёный: рамка есть и у поля, и у совета.
    if (!TECHNICAL_FIELD.test(sentence) || !LINKING_CUE.test(sentence)) continue;
    const clauses = clausesOf(sentence);
    const framed = (clause: string): boolean => TECHNICAL_FRAME.test(clause);
    const namesPropertyPath = (clause: string): boolean => PROPERTY_CANON.test(clause);
    const fieldClauses = clauses.filter((clause) => TECHNICAL_FIELD.test(clause));
    const fieldUnframed = !fieldClauses.some(framed);
    const fieldAndCueUnframed = clauses.some(
      (clause) => TECHNICAL_FIELD.test(clause) && LINKING_CUE.test(clause) && !framed(clause),
    );
    // Советы без самого поля в клаузе («use it to link two thoughts»): рамка
    // нужна каждому. Клаузы, где поле и совет стоят вместе, уже покрыты
    // `fieldAndCueUnframed` — у этого условия свой угол и свой негатив.
    //
    // Канон привязан к КЛАУЗЕ-совету, а не ко всему предложению (проверка
    // bc4b48df): иначе «…; fill the appropriate property; to link two thoughts,
    // use `links[]`» освобождал придаточное, а необрамлённое указание
    // использовать поле в соседней клаузе уходило из-под проверки. Совет
    // освобождается, только если (а) сам называет путь через свойство/зеркало
    // («use the mirror property to link …»), либо (б) это придаточное цели,
    // за которым СРАЗУ идёт такая клауза, и (в) все клаузы с полем обрамлены:
    // рядом не стоит указания использовать поле.
    const allFieldsFramed = fieldClauses.every(framed);
    const cueUnframed = clauses.some((clause, index) => {
      if (TECHNICAL_FIELD.test(clause) || !LINKING_CUE.test(clause) || framed(clause)) {
        return false;
      }
      if (allFieldsFramed && namesPropertyPath(clause)) return false;
      if (allFieldsFramed && PURPOSE_CLAUSE.test(clause)) {
        const next = clauses[index + 1];
        if (next !== undefined && namesPropertyPath(next)) return false;
      }
      return true;
    });
    if (fieldUnframed || fieldAndCueUnframed || cueUnframed) {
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

/**
 * Ресурсные поверхности, которые обход обязан собрать (линия включения по
 * данным, стандарт f36a5207): снятие блока `resources/*` из
 * {@link agentSurfaces} оставляло сторож зелёным на пустом наборе. Префикс
 * источника — `resources/list `, `resources/templates/list `, `resources/read `.
 */
const RESOURCE_SURFACE_SOURCES: readonly string[] = [
  'resources/list ',
  'resources/templates/list ',
  'resources/read ',
];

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

    // Ресурсы — такие же агентские поверхности, как инструменты: имя и
    // описание из `resources/list`, описания шаблонов и прочитанное
    // содержимое (JSON/Markdown). Статический `etn://networks` и мета сети
    // читаются всегда — их форма фиксирована; шаблонные ресурсы мыслей
    // зависят от тестовых данных и в закон о текстах не входят.
    const { resources } = await handle.client.listResources();
    for (const resource of resources) {
      texts.push({ source: `resources/list ${resource.uri}.name`, text: resource.name });
      texts.push({
        source: `resources/list ${resource.uri}.description`,
        text: resource.description ?? '',
      });
      const read = await handle.client.readResource({ uri: resource.uri });
      for (const content of read.contents) {
        if ('text' in content && typeof content.text === 'string') {
          texts.push({ source: `resources/read ${resource.uri}`, text: content.text });
        }
      }
    }
    const { resourceTemplates } = await handle.client.listResourceTemplates();
    for (const template of resourceTemplates) {
      texts.push({
        source: `resources/templates/list ${template.uriTemplate}.name`,
        text: template.name,
      });
      texts.push({
        source: `resources/templates/list ${template.uriTemplate}.description`,
        text: template.description ?? '',
      });
    }
    const networkMeta = await handle.client.readResource({
      uri: `etn://networks/${ctx.networkId}`,
    });
    for (const content of networkMeta.contents) {
      if ('text' in content && typeof content.text === 'string') {
        texts.push({
          source: 'resources/read etn://networks/{network_id}',
          text: content.text,
        });
      }
    }

    // Линия включения по данным: каждая ресурсная поверхность обязана быть
    // непустой. Снятый блок `resources/*` оставляет набор без источников —
    // сторож краснеет, а не проходит зелёным по пустоте (стандарт f36a5207).
    assert.ok(
      RESOURCE_SURFACE_SOURCES.length > 0,
      'линия ресурсных поверхностей пуста — обход вакуумный',
    );
    for (const prefix of RESOURCE_SURFACE_SOURCES) {
      assert.ok(
        texts.some((surface) => surface.source.startsWith(prefix)),
        `ресурсная поверхность «${prefix}» пуста — обход вакуумный`,
      );
    }
    // Обратное покрытие: каждый фактический `resources/*`-источник обязан быть
    // покрыт записью линии. Без него снятие одной записи линии молча сужало
    // проверку — оставшиеся asserts проходили на уцелевших поверхностях
    // (проверка круга 2).
    const resourceSources = [
      ...new Set(
        texts
          .map((surface) => surface.source)
          .filter((source) => source.startsWith('resources/')),
      ),
    ];
    const uncoveredResourceSources = resourceSources.filter(
      (source) => !RESOURCE_SURFACE_SOURCES.some((prefix) => source.startsWith(prefix)),
    );
    assert.deepEqual(
      uncoveredResourceSources,
      [],
      `ресурсные источники не покрыты линией включения: ${uncoveredResourceSources.join(', ')}`,
    );

    const registry = await handle.client.callTool({ name: 'etn.guide', arguments: {} });
    texts.push({ source: 'etn.guide registry', text: toolText(registry) });
    // Линия включения по данным: пустой список тем сделал бы обход вакуумным
    // (стандарт f36a5207).
    assert.ok(GUIDE_TOPIC_NAMES.length > 0, 'линия тем etn.guide пуста — сторож вакуумный');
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
  it('tools/list, промпты, ресурсы и все темы etn.guide не подают технические поля как способ связи', async () => {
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

      // 0.17.2 (задача b6c867d4, требование 8cc693c7): `links[]` и `target_ref`
      // сняты с `etn.thoughts.write` — на агентских поверхностях их нет ни в
      // каком виде, даже «техническим адресом». Связь ставится значением
      // свойства-связи; постоянный комментарий ребра — `etn.properties.add`.
      // Образцы-негативы идут ТЕМ ЖЕ обходом, что и живые поверхности:
      // ожидание — источники образцов, поэтому снятие правила из обхода
      // оставляет образцы не пойманными и краснит сторож, а вернувшаяся форма
      // на живой поверхности добавляет лишний источник.
      const removedFormProbes: AgentText[] = REMOVED_WRITE_SAMPLES.map((text, index) => ({
        source: `mutation:removed-write-form-${index}`,
        text,
      }));
      const removedForms = [...surfaces, ...removedFormProbes].flatMap(
        removedWriteFormViolations,
      );
      const violationSource = (violation: string): string => violation.slice(0, violation.indexOf(': '));
      assert.deepEqual(
        removedForms.map(violationSource),
        removedFormProbes.map((probe) => probe.source),
        `снятые формы записи связи вернулись на агентские поверхности: ${removedForms.join('; ')}`,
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

      // 0.17.2 (задача b6c867d4, требование b7372604): `etn.thoughts.bulk_update`
      // несёт только общие операции над мыслью. Массовая перецепка (`link_*`,
      // `parent_ids`/`child_ids`) — REST `POST /thoughts/batch` и панель
      // «Структуры», не агентский путь через MCP: описание не должно её
      // обещать. Реестр снятых форм — с образцом на каждую запись (тест 3).
      const bulk = toolSurface(surfaces, 'etn.thoughts.bulk_update');
      const bulkViolations = removedBulkUpdateFormViolations({
        source: 'tools/list etn.thoughts.bulk_update.description',
        text: bulk,
      });
      assert.deepEqual(
        bulkViolations,
        [],
        `etn.thoughts.bulk_update: снятая операция/параметр вернулись;\n${bulkViolations.join('; ')}`,
      );

      // Ключи структурных свойств — имена сети, как на карточке (DoD п.1).
      // С 0.17.2 (задача 31d66cd6) строки `sections` не несут значения свойств:
      // канон «структурный путь назван» проверяется там, где значения свойств
      // реально отдаются, — в карточке `etn.thoughts.get`.
      const thoughtCard = toolSurface(surfaces, 'etn.thoughts.get');
      for (const phrase of ['structural parent/child', 'names visible on the card']) {
        assert.ok(
          thoughtCard.includes(phrase),
          `etn.thoughts.get: нет правила «${phrase}»;\n${thoughtCard}`,
        );
      }
      // Описание структуры: HOME назван системным признаком и НЕ обещает
      // снятых в 0.17.2 превью/свойств/справочников.
      const structure = toolSurface(surfaces, 'etn.networks.structure');
      assert.ok(
        structure.includes('`is_root = 1`'),
        `etn.networks.structure: HOME не назван системным признаком;\n${structure}`,
      );
      assert.deepEqual(
        structureDescriptionViolations({
          source: 'tools/list etn.networks.structure.description',
          text: structure,
        }),
        [],
        'etn.networks.structure: описание обещает снятые в 0.17.2 поля',
      );

      // Шаблон how-to (промпт и тема гайда — один текст) не показывает связь
      // двух мыслей через `links[]` с `type` и не выдаёт снятый технический
      // адрес `target_ref` за путь: связь ставится значением свойства, а
      // набор целей правят явными блоками `properties_remove` /
      // `properties_replace` (ADD-семантика, задача b6c867d4).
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
        assert.ok(
          !text.includes('target_ref'),
          `how-to ${label}: снятый технический адрес target_ref вернулся`,
        );
        assert.ok(
          !text.includes('links[]'),
          `how-to ${label}: снятое поле links[] вернулось`,
        );
        assert.ok(
          text.includes('is ADD for a link property'),
          `how-to ${label}: потеряна ADD-семантика свойства-связи`,
        );
        for (const phrase of ['properties_remove', 'properties_replace', 'mirror property']) {
          assert.ok(text.includes(phrase), `how-to ${label}: потерян канон «${phrase}»`);
        }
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

    // Рамка обязательна у КАЖДОЙ клаузы с советом (аудит 12.12.2026):
    // обрамлённая клауза «not the way to link thoughts» не разрешает соседний
    // совет «use it to link two thoughts». `some` по клаузам пропускал это.
    const crossClauseAdvice = linkGuidanceViolations({
      source: 'mutation:cross-clause-advice',
      text: '`links[]` is a technical address, not the way to link thoughts; use it to link two thoughts.',
    });
    assert.ok(
      crossClauseAdvice.length > 0,
      'сторож пропустил необрамлённый совет в соседней клаузе при обрамлённой клаузе с советом',
    );

    // Тире — такой же делитель клауз, как `;` (аудит 12.12.2026): без этого
    // совет после тире склеивался с обрамлённым полем и предложением-рамкой.
    for (const [label, dash] of [
      ['em dash', '—'],
      ['дефис с пробелами', '-'],
    ] as const) {
      const dashed = linkGuidanceViolations({
        source: `mutation:dash-clause-advice:${label}`,
        text: `\`links[]\` is a technical address, not the way to link thoughts ${dash} use it to link two thoughts.`,
      });
      assert.ok(dashed.length > 0, `сторож пропустил совет после тире (${label})`);
    }

    // Поле и совет в ОДНОЙ клаузе (аудит 12.12.2026): клауза без рамки обязана
    // краснеть и тогда, когда рамки соседних клауз есть. Негатив держит
    // сужение рамки: возврат `\bread\b` в `TECHNICAL_FRAME` делает эту клаузу
    // «обрамлённой» и ломает самопроверку.
    const sameClauseAdviceWithRead = linkGuidanceViolations({
      source: 'mutation:same-clause-read',
      text: 'Use `links[]` to link two thoughts and read the result.',
    });
    assert.ok(
      sameClauseAdviceWithRead.length > 0,
      'сторож пропустил поле и совет в одной клаузе с «read» (рамка не должна расширяться до read)',
    );

    // Уникальный угол `fieldAndCueUnframed`: совет с полем в одной клаузе без
    // рамки при обрамлённых клаузах рядом. Отключение именно этого условия
    // обязано краснить самопроверку (совет без поля здесь отсутствует, поле
    // в предложении обрамлено хотя бы одной клаузой).
    const fieldAndCueInOneClause = linkGuidanceViolations({
      source: 'mutation:field-and-cue-one-clause',
      text: '`links[]` is a technical address; use `links[]` to link two thoughts; it is not a reading form.',
    });
    assert.ok(
      fieldAndCueInOneClause.length > 0,
      'сторож пропустил поле и совет в одной клаузе без рамки при обрамлённых клаузах рядом',
    );

    // Ложный красный (аудит 12.12.2026): совет канонический — заполнить
    // подходящее свойство, — а поле `links[]` лишь названо техническим в
    // соседней клаузе. Придаточное цели «To link two thoughts …» при каноне —
    // вводная фраза, а не совет использовать поле; текст обязан быть зелёным.
    const purposeWithCanon = linkGuidanceViolations({
      source: 'mutation:purpose-with-canon',
      text: 'To link two thoughts, fill the appropriate property; `links[]` is a technical address.',
    });
    assert.deepEqual(
      purposeWithCanon,
      [],
      `канонический совет заполнить свойство ложно покраснел: ${purposeWithCanon.join('; ')}`,
    );

    // Канон привязан к клаузе-совету, а не ко всему предложению (проверка
    // bc4b48df): придаточное цели не освобождается, если соседняя клауза —
    // необрамлённое указание использовать техническое поле, а канон «fill the
    // appropriate property» стоит отдельно. Все обходы обязаны краснеть.
    const canonBypasses: readonly string[] = [
      '`links[]` is a technical address; fill the appropriate property; to link two thoughts, use `links[]`.',
      '`direction` is a technical address; fill the appropriate property; to link two thoughts, use `direction`.',
      '`side` is a technical address; fill the appropriate property; to link two thoughts, use `side`.',
      'To link two thoughts, use `links[]`; fill the appropriate property; `links[]` is a technical address.',
      // Хвостовой обход: придаточное стоит перед каноном, а необрамлённое
      // указание использовать поле — после него. Держится требованием «все
      // клаузы с полем обрамлены», а не только соседством.
      '`links[]` is a technical address; to link two thoughts, fill the appropriate property; use `links[]`.',
    ];
    for (const [index, text] of canonBypasses.entries()) {
      const bypass = linkGuidanceViolations({ source: `mutation:canon-bypass-${index}`, text });
      assert.ok(bypass.length > 0, `каноническое исключение открыло обход — текст зелёный:\n${text}`);
    }

    // Зеркальный канон (проверка bc4b48df): совет сам называет путь через
    // зеркальное свойство — законная форма, рамки не требует.
    const mirrorAdvice = linkGuidanceViolations({
      source: 'mutation:mirror-canon',
      text: '`links[]` is a technical address; fill the appropriate property; use the mirror property to link two thoughts.',
    });
    assert.deepEqual(
      mirrorAdvice,
      [],
      `канонический совет использовать зеркальное свойство ложно покраснел: ${mirrorAdvice.join('; ')}`,
    );

    // Полнота списка форм совета (проверка `10de75e4`): императив без артикля,
    // герундий и составные определители (`the two`, `these two`, `both of the`)
    // обязаны ловиться так же, как инфинитив и «link two thoughts». Иначе
    // «link thoughts with `links[]`» и «linking the two thoughts is done with
    // `links[]`» проходили зелёными.
    const cueForms: readonly string[] = [
      '`links[]` is a technical address; fill the appropriate property; link thoughts with `links[]`.',
      '`links[]` is a technical address; fill the appropriate property; connecting thoughts is done with `links[]`.',
      '`links[]` is a technical address; fill the appropriate property; linking two thoughts is done with `links[]`.',
      '`links[]` is a technical address; fill the appropriate property; linking the two thoughts is done with `links[]`.',
      '`links[]` is a technical address; fill the appropriate property; linking these two thoughts is done with `links[]`.',
      '`links[]` is a technical address; fill the appropriate property; connecting both of the thoughts is done with `links[]`.',
      '`links[]` is a technical address; fill the appropriate property; link the two thoughts with `links[]`.',
    ];
    for (const [index, text] of cueForms.entries()) {
      const violation = linkGuidanceViolations({ source: `mutation:cue-form-${index}`, text });
      assert.ok(violation.length > 0, `форма совета не покрыта LINKING_CUE — текст зелёный:\n${text}`);
    }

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

    // Самопроверка нового правила `etn.networks.structure` (задача 31d66cd6):
    // легаси-описание с превью, значениями свойств и обоими справочниками
    // (`thought_types`, `node_section_type`) обязано краснеть, а новый ответ —
    // зелёный. Образец — на каждую запись реестра; проверка по данным без
    // ручных счётчиков: снятие ЛЮБОЙ записи оставляет её фразу не пойманной.
    const uncaughtStructureClaims = STRUCTURE_LEGACY_SAMPLES.filter(
      (sample) =>
        structureDescriptionViolations({ source: 'mutation:structure-legacy', text: sample })
          .length === 0,
    );
    assert.deepEqual(
      uncaughtStructureClaims,
      [],
      `сторож не поймал обещания снятых полей: ${uncaughtStructureClaims.join(' | ')}`,
    );
    const legacyStructure = structureDescriptionViolations({
      source: 'mutation:structure-legacy',
      text: STRUCTURE_LEGACY_SAMPLES.join('; '),
    });
    assert.equal(
      legacyStructure.length,
      STRUCTURE_REMOVED_CLAIMS.length,
      `нарушений и записей реестра должно быть поровну (образец на каждую): ${legacyStructure.join('; ')}`,
    );
    const newNode = structureDescriptionViolations({
      source: 'mutation:structure-new',
      text:
        '`home` — HOME thought by `is_root = 1`; `sections[]` — rows ' +
        '`{id, title, purpose, children_count}`.',
    });
    assert.deepEqual(
      newNode,
      [],
      `новое описание структуры ложно покраснело: ${newNode.join('; ')}`,
    );

    // Самопроверка правила снятых форм записи связи (0.17.2, задача b6c867d4):
    // образец-негатив на каждую запись реестра, проверка по данным без ручных
    // счётчиков. Снятие записи оставляет её образец не пойманным; возврат формы
    // в живой текст ловится тем же правилом на поверхностях (тест 1).
    assert.ok(
      REMOVED_WRITE_FORMS.length > 0,
      'реестр снятых форм записи связи пуст — сторож вакуумный',
    );
    assert.ok(
      REMOVED_WRITE_SAMPLES.length > 0,
      'линия образцов снятых форм записи связи пуста — сторож вакуумный',
    );
    assert.equal(
      REMOVED_WRITE_SAMPLES.length,
      REMOVED_WRITE_FORMS.length,
      'образец-негатив обязан быть на каждую запись реестра снятых форм',
    );
    const uncaughtWriteForms = REMOVED_WRITE_SAMPLES.filter(
      (sample) =>
        removedWriteFormViolations({ source: 'mutation:removed-write-form', text: sample })
          .length === 0,
    );
    assert.deepEqual(
      uncaughtWriteForms,
      [],
      `сторож не поймал снятые формы записи связи: ${uncaughtWriteForms.join(' | ')}`,
    );
    const removedWriteForms = removedWriteFormViolations({
      source: 'mutation:removed-write-form',
      text: REMOVED_WRITE_SAMPLES.join('; '),
    });
    assert.equal(
      removedWriteForms.length,
      REMOVED_WRITE_FORMS.length,
      `нарушений и записей реестра должно быть поровну (образец на каждую): ${removedWriteForms.join('; ')}`,
    );
    const propertyPath = removedWriteFormViolations({
      source: 'mutation:property-path',
      text: 'Fill the appropriate property — the mirror property fills itself.',
    });
    assert.deepEqual(
      propertyPath,
      [],
      `путь через свойство ложно покраснел: ${propertyPath.join('; ')}`,
    );

    // Самопроверка реестра снятых операций/параметров `bulk_update` (0.17.2,
    // задача b6c867d4, требование b7372604): образец на каждую запись, снятие
    // записи оставляет её образец не пойманным. Живое описание проверяется тем
    // же правилом в тесте 2.
    assert.ok(
      REMOVED_BULK_UPDATE_FORMS.length > 0,
      'реестр снятых форм bulk_update пуст — сторож вакуумный',
    );
    assert.ok(
      REMOVED_BULK_UPDATE_SAMPLES.length > 0,
      'линия образцов снятых форм bulk_update пуста — сторож вакуумный',
    );
    assert.equal(
      REMOVED_BULK_UPDATE_SAMPLES.length,
      REMOVED_BULK_UPDATE_FORMS.length,
      'образец-негатив обязан быть на каждую запись реестра bulk_update',
    );
    const uncaughtBulkForms = REMOVED_BULK_UPDATE_SAMPLES.filter(
      (sample) =>
        removedBulkUpdateFormViolations({ source: 'mutation:bulk-removed', text: sample })
          .length === 0,
    );
    assert.deepEqual(
      uncaughtBulkForms,
      [],
      `сторож не поймал снятые операции/параметры bulk_update: ${uncaughtBulkForms.join(' | ')}`,
    );
    const removedBulkForms = removedBulkUpdateFormViolations({
      source: 'mutation:bulk-removed',
      text: REMOVED_BULK_UPDATE_SAMPLES.join('; '),
    });
    assert.equal(
      removedBulkForms.length,
      REMOVED_BULK_UPDATE_FORMS.length,
      `нарушений и записей реестра bulk_update должно быть поровну: ${removedBulkForms.join('; ')}`,
    );
    const bulkCanon = removedBulkUpdateFormViolations({
      source: 'mutation:bulk-canon',
      text:
        '`op` ∈ {`set_type`, `clear_type`, `set_active`, `set_inactive`, `trash`}; ' +
        '`args` carries only `type` XOR `type_id`.',
    });
    assert.deepEqual(
      bulkCanon,
      [],
      `новое описание bulk_update ложно покраснело: ${bulkCanon.join('; ')}`,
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
    // Линия включения по данным (стандарт f36a5207): пустой список проб сделал
    // бы цикл вакуумным, а снятая проба — молча уменьшила покрытие. Каждая
    // запись `LEGACY_PHRASING` обязана ловиться хотя бы одной пробой.
    assert.ok(legacyTexts.length > 0, 'линия легаси-проб пуста — самопроверка вакуумная');
    assert.ok(LEGACY_PHRASING.length > 0, 'линия запрещённых формулировок пуста — самопроверка вакуумная');
    for (const legacy of LEGACY_PHRASING) {
      assert.ok(
        legacyTexts.some((text) => legacy.test(text)),
        `запись LEGACY_PHRASING ${String(legacy)} не удержана ни одной пробой — её снятие не краснит`,
      );
    }
    for (const text of legacyTexts) {
      assert.ok(
        linkGuidanceViolations({ source: 'parent-revision', text }).length > 0,
        `легаси-текст прошёл зелёным:\n${text}`,
      );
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
const SELF_SOURCE_SKELETON_HASH = '0789947be1a6744e';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'tools/list, промпты, ресурсы и все темы etn.guide не подают технические поля как способ связи', hash: 'e2b748a870d27d97' },
  { name: 'канон: связь — свойство мысли с автоматическим зеркалом; структурный путь назван', hash: 'a18d9c3168b82929' },
  { name: 'правило не вакуумное: легаси-текст краснеет, читающее поле — нет', hash: '60cf1a08cda9dbc8' },
  { name: 'каждая легаси-формулировка родительской ревизии краснеет (исходный текст 16e012ef)', hash: '77326796e467e7d6' },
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
