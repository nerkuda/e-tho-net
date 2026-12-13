/**
 * instructions.ts — MCP-инструменты области «registerInstructionsTool».
 * Вынесено из `tools.ts` (ADR 8c93f03a, веха 7 версии 0.8.2) без изменения
 * поведения: фасады разбиты на модули по областям, логика — в домене.
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { McpRuntime } from '../context.js';

import { Instructions } from '../../contracts.js';
import { EtnError, MCP_TOOL_ANNOTATIONS } from '@etn/shared';
import { openMemberNetwork, runTool } from '../context.js';
import { getNetworkInstructions } from '../../domain/instructions-service.js';
import { createBodyExpander } from '../../domain/transclusion-service.js';

export function registerInstructionsTool(mcp: McpServer, rt: McpRuntime): void {
  // ---------------------------------------------------------------------------
  // этон.instructions — витрина инструкций сети (ADR 717f04df, спека 14b0cc4f).
  //
  // Режимы (взаимоисключающие, схема — один объект с `.refine()`):
  //   * `{ network_id, instruction_id }` — полный текст одной инструкции
  //     (постоянный комментарий мысли целиком, без обрезки);
  //   * `{ network_id, instruction_ids }` — карточки перечня для указанных id
  //     в порядке запроса (ненайденные — в `missing`);
  //   * `{ network_id, keywords }` — фильтр по title+synonyms мини-синтаксом;
  //   * `{ network_id }` — актуальные инструкции сети (модель скиллов):
  //     по умолчанию (`scope: "roots"`) только корневые, `scope: "all"` — все,
  //     включая подчинённые.
  //
  // Если роль `instructions` не задана, ответ — `{ has_instructions: false, instructions: [] }`
  // (без ошибки). Только актуальные мысли; помеченные на удаление исключаются;
  // учитываются подтипы роли (L21-иерархия типов); читается текущий слой сессии.
  // ---------------------------------------------------------------------------
  // ВАЖНО (ошибка 18d7774a): схема инструмента — ОДИН объект, а не
  // `z.union([...])`. MCP-SDK публикует в `inputSchema` только объектные схемы
  // (`normalizeObjectSchema` в `server/zod-compat.js` отдаёт `undefined` на
  // всём, у чего нет `shape`), и union вырождался в пустой
  // `{ type: "object", properties: {} }`: агент видел инструмент без
  // параметров, звал его без аргументов и получал `Invalid input` на
  // обязательном `network_id`. Валидация при этом работала (SDK откатывается
  // на исходную схему), поэтому расхождение было видно только в витрине.
  // Взаимоисключение режимов выражено `.refine()`: в zod 4 он возвращает тот
  // же `ZodObject`, `shape` не теряется и схема публикуется целиком.
  mcp.registerTool(
    'etn.instructions',
    {
      title: 'Network instructions',
      // 0.14.1 (ошибка feb520de): «ROOT only (no untyped parent link)» читалось
      // как «нет структурного родителя вовсе». Фактическое правило
      // (`rootInstructionClause`, instructions-service.ts): корневая — та, среди
      // структурных родителей которой нет ДРУГОЙ инструкции; инструкции под
      // разделами/каталогами показываются в корневом перечне.
      // 0.14.1 (задача 54573522): keywords-режим корневой фильтр не применяет
      // (`instructions-service.ts`: `rootsOnly = … && keywords === undefined`) —
      // под-инструкции находятся `keywords` или `scope: "all"`. Клауза в
      // описании; проза сжата под бюджет tools/list без потери смысла.
      description:
        'Network instructions. `instruction_id` — full UUID or unambiguous hex prefix (≥ 4). ' +
        'Modes: `{ instruction_id }` → FULL comment; `{ instruction_ids }` → cards `{ id, title, ' +
        'summary, type_id }` (summary: first sentence ≤200) in order; unresolved → `missing`; ' +
        '`{ keywords }` → filter over title+synonyms of ALL instructions incl. sub-instructions ' +
        '(whitespace-AND, `-word`; plain word also matches a stored `*`-synonym word: `task*` → ' +
        '"tasks"; root filter off); `{ network_id }` → active, default ROOT only (no other ' +
        'INSTRUCTION among structural parents; sections/catalogues children count as root), ' +
        '`scope: "all"` adds sub-instructions. No role → `{ has_instructions: false, ' +
        'instructions: [] }`.',
      inputSchema: Instructions.schema,
      annotations: MCP_TOOL_ANNOTATIONS['etn.instructions'],
    },
    (args) =>
      runTool(async () => {
        const network = rt.deps.systemDb.getNetworkById(args.network_id);
        if (network === null) {
          throw new EtnError('NOT_FOUND', `Network ${args.network_id} not found.`, {
            network_id: args.network_id,
          });
        }
        // Слой сессии (ошибка 3f535ae8): витрина обязана читать ту же сеть,
        // что и остальные инструменты — `openMemberNetwork` резолвит слой
        // ключа и проверяет доступ. Без выбранного слоя это основа.
        const ndb = openMemberNetwork(rt, args.network_id);
        const result = getNetworkInstructions(
          ndb,
          network.type_roles.instructions ?? null,
          args.network_id,
          {
            // Нормы перечня (только корневые инструкции, карточка
            // { id, title, summary, type_id }) — дефолты доменного сервиса,
            // общие для MCP-витрины и REST-фасада (задача 65cf6074). Здесь
            // остаются только параметры выбора режима.
            ...(args.instruction_id !== undefined
              ? { instructionId: args.instruction_id }
              : {}),
            ...(args.instruction_ids !== undefined
              ? { instructionIds: args.instruction_ids }
              : {}),
            ...(args.keywords !== undefined ? { keywords: args.keywords } : {}),
            ...(args.scope !== undefined ? { scope: args.scope } : {}),
            ...(args.limit !== undefined ? { limit: args.limit } : {}),
            ...(args.offset !== undefined ? { offset: args.offset } : {}),
          },
          // MCP-витрина разворачивает трансклюзии в теле/блоке summary
          // инструкции (ТП2, задача bcfc7eb7, ADR 85a7a01e); REST-фасад — без
          // развёртки.
          createBodyExpander(ndb),
        );
        // Списочный режим собирает записи через общий сериализатор домена
        // (response-projection.ts) — в самом `getNetworkInstructions`. Точечный
        // режим (`instruction_id`) отдаёт полное тело комментария как есть.
        return { network_id: args.network_id, ...result };
      }),
  );

  // =========================================================================
  // `etn.ontology.write` / `etn.ontology.delete` — задача cc9ca65e, 0.7.2.
  //
  // Управление онтологией сети (типы мыслей/связей, реестр свойств,
  // привязки свойств к типам) одной транзакцией.
  //
  // * `etn.ontology.write` — идемпотентный upsert пакетами `thought_types[]` /
  //   `link_types[]` / `properties[]` / `type_properties[]`. Локальные `ref`/
  //   `parent_ref`/`type_ref`/`property_ref` действуют только внутри батча.
  //   Повторный вызов с теми же аргументами не меняет состояние (action =
  //   `unchanged` на каждом элементе).
  // * `etn.ontology.delete` — деструктивное удаление одной сущности; без
  //   `force` отвергается на используемых элементах со счётчиками в
  //   `details`, а тип мысли с дочерними типами — на `details.children`.
  //   С `force` тип мысли уносит ВСЁ поддерево (дети раньше родителя,
  //   ошибка d4802371). Элемент, занятый в `type_roles` сети, отвергается
  //   даже с `force` (у типа мысли проверяется каждый тип поддерева).
  //
  // На каждый вызов — одна запись бюджета и одна строка `audit_log`. Real-time
  // события — по одному на изменённую сущность (`thought-type.*`,
  // `link-type.*`, `property-registry.*`, `property-definition.*`).
  // =========================================================================

}
