/**
 * networks.ts — MCP-инструменты «etn.networks.list» и «etn.networks.structure».
 * Вынесено из `tools.ts` (ADR 8c93f03a, веха 7 версии 0.8.2).
 *
 * 0.8.3 (задача 86ef2ff4): `networks.list`/`networks.write`/`networks.delete`
 * сняты из постоянного набора и упакованы в `etn.ops` (tools/ops.ts). Здесь
 * остаётся частый `etn.networks.structure`.
 *
 * 0.17.2 (задача 20c704a7, требование ae79201e; спека операции 0b96e13e):
 * `etn.networks.list` возвращён в постоянный набор отдельным инструментом без
 * параметров — список сетей доступен первым вызовом агента. Строка списка —
 * ровно 10 полей (без клиентского `my_focus_thought_id`), а
 * `description`/`when_to_use` сокращены до первых двух непустых строк
 * (требование 771464c7). Проекция — общий хелпер инструмента и сохранённого
 * действия `etn.ops { action: "networks.list" }`; полный `listNetworksForUser`
 * остаётся источником REST `GET /networks`.
 *
 * 0.17.2 (задача 31d66cd6, требование cca482ba, спека операции f13c1f0f):
 * ответ переработан под сценарий «войти в незнакомую сеть». В одном вызове:
 * самоописание сети (`display_name`, полные `description`/`when_to_use`),
 * `conventions` всегда, HOME по системному признаку `is_root = 1` с полным
 * постоянным комментарием, строки разделов `{ id, title, purpose,
 * children_count }`, `instructions_count`/`instructions_ref`, слой сессии
 * (`layer`), `notice` о пустой сети. Сняты превью постоянных комментариев
 * разделов (600 знаков), значения свойств разделов, справочник `thought_types`
 * и `node_section_type` — они давали 54 КБ и обрезались клиентом; полнота
 * раздела — `etn.thoughts.get`, справочник типов — `etn.types.list`.
 *
 * Регистрация прочтения (`recordReads`) — только для реально открытой HOME
 * (полный `body_md`): строки `sections` несут только заголовок и назначение,
 * прочтением раздела не считаются.
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { McpRuntime } from '../context.js';

import { NetworksList, NetworksStructure } from '../../contracts.js';
import {
  EtnError,
  MCP_TOOL_ANNOTATIONS,
  type NetworkListItem,
  type NetworkRole,
} from '@etn/shared';
import { getPermanentFull } from '../../domain/comment-service.js';
import { countNetworkInstructions } from '../../domain/instructions-service.js';
import { createBodyExpander } from '../../domain/transclusion-service.js';
import {
  FIRST_SENTENCE_MAX_CHARS,
  firstSentence,
} from '../../domain/response-projection.js';
import {
  buildStructureNotice,
  getHomeThought,
  listTocSections,
} from '../../domain/network-structure-service.js';

import { recordReads } from '../../domain/read-metrics-service.js';
import { assertNetworkAccess, openMemberNetwork, resolveRuntimeLayer, runTool } from '../context.js';

/**
 * `description`/`when_to_use` MCP-списка — первые две непустые строки
 * (требование 771464c7): пустые и состоящие только из пробелов строки не
 * считаются; первые две непустые склеиваются `\n`; одна — она; нет или
 * `null` — `null`. Переводы строк понимаются так же, как в
 * `response-projection` (`\r\n`, одиночный `\r` и `\n` — границы строк).
 * Это представление списка, данные сети не меняются.
 */
export function firstTwoNonEmptyLines(text: string | null): string | null {
  if (text === null) return null;
  const lines = text.split(/\r\n?|\n/).filter((line) => line.trim() !== '');
  if (lines.length === 0) return null;
  return lines.slice(0, 2).join('\n');
}

/**
 * Строка MCP-списка сетей — ровно 10 полей (задача 20c704a7, дополнение к DoD
 * 12.12.2026). `my_focus_thought_id` — клиентское состояние (сервер всегда
 * отдаёт `null`), в MCP-строку не входит.
 */
export interface McpNetworkListRow {
  id: string;
  display_name: string;
  owner: { id: string; display_name: string | null };
  role: NetworkRole;
  members_count: number;
  description: string | null;
  when_to_use: string | null;
  has_structure: boolean;
  first_day_of_week: number;
  language: string | null;
}

/**
 * Проекция полного списка `listNetworksForUser` в MCP-список — общий хелпер
 * инструмента `etn.networks.list` и действия `etn.ops { action:
 * "networks.list" }`. REST `GET /networks` остаётся полным: проекция живёт в
 * MCP-слое и не меняет источник.
 */
export function projectNetworkList(rows: NetworkListItem[]): McpNetworkListRow[] {
  return rows.map((row) => ({
    id: row.id,
    display_name: row.display_name,
    owner: { id: row.owner.id, display_name: row.owner.display_name },
    role: row.role,
    members_count: row.members_count,
    description: firstTwoNonEmptyLines(row.description),
    when_to_use: firstTwoNonEmptyLines(row.when_to_use),
    has_structure: row.has_structure,
    first_day_of_week: row.first_day_of_week,
    language: row.language,
  }));
}

export function registerNetworksReadTools(mcp: McpServer, rt: McpRuntime): void {
  // `etn.networks.list` возвращён в постоянный набор в 0.17.2 (задача
  // 20c704a7, требование ae79201e): сети пользователя ключа — первая операция
  // агента при подключении. Действие `etn.ops { action: "networks.list" }`
  // сохранено для обратной совместимости и отдаёт тот же список через общий
  // хелпер проекции `projectNetworkList`.
  mcp.registerTool(
    'etn.networks.list',
    {
      title: 'Networks list',
      description:
        'Networks available to the key user; no parameters. Row: ' +
        '`id`, `display_name`, `owner {id, display_name}`, `role`, `members_count`, ' +
        '`description`, `when_to_use`, `has_structure`, `first_day_of_week`, `language`. ' +
        '`description`/`when_to_use` — first two non-empty lines ' +
        '(full: `etn.networks.structure`). Empty list — not an error.',
      inputSchema: NetworksList.schema,
      annotations: MCP_TOOL_ANNOTATIONS['etn.networks.list'],
    },
    () =>
      runTool(() =>
        projectNetworkList(rt.deps.systemDb.listNetworksForUser(rt.deps.auth.userId)),
      ),
  );

  // `etn.networks.write` и `etn.networks.delete` живут действиями `etn.ops`.
  // Здесь — частый `etn.networks.structure` — входная точка агента в базу
  // знаний сети (self-description, один вызов на вход).
  //
  // Bug fix (self-description reachability): §3/§4 of docs/05-mcp-server.md
  // describe FOUR markdown self-description fields (`description`,
  // `when_to_use`, `conventions`, `examples`), read via `GET /networks/{id}`
  // or the `etn://networks/{id}` resource. Neither exists as an MCP tool
  // (there is no `etn.networks.get`, and the ZCode MCP client does not expose
  // resources to the agent at all), so `conventions`/`examples` were
  // write-only from the agent's point of view. `etn.networks.structure` is
  // already the tool an agent calls first when orienting in a network, so it
  // carries `conventions` ALWAYS (спека f13c1f0f: правила нужны агенту перед
  // каждым create/update, другого пути чтения нет) — строкой или `null`,
  // включая ветку `has_structure: false`. Ошибка bb862b8d (0.15.4): до правки
  // поле включалось только по `include_conventions` (требование cca482ba,
  // 0.8.3) — правила сети были невидимы агенту. `examples` остаётся
  // опциональным (`include_examples: true`): объёмное поле, в ориентировке
  // нужно редко.
  mcp.registerTool(
    'etn.networks.structure',
    {
      title: 'Network structure',
      description:
        'Network self-description. `conventions` ALWAYS — string/`null`, even if ' +
        '`has_structure: false`. `home` `{id, title, body_md}`: HOME by `is_root = 1`; ' +
        '`body_md` — full permanent comment (`null` if empty, `home: null` if absent). ' +
        '`has_structure` — `table_of_contents` assigned; `sections[]` ' +
        '`{id, title, purpose, children_count}` (`purpose` — first sentence of its comment, ' +
        '≤200/`null`; `children_count` — live outgoing edges). ' +
        '`instructions_count` — active instructions incl. sub-instructions; `instructions_ref` — ' +
        '`etn.instructions { network_id }` hint, `null` when 0. `layer` `{id, title}`. ' +
        '`notice` — `string | null`: why the network looks empty; fallback ' +
        '`etn.thoughts.search`/`etn.thoughts.query`. Also full ' +
        '`description`/`when_to_use`, `type_roles`, `first_day_of_week` (ISO, = `GET /networks/:id`). ' +
        '`include_examples: true` adds `examples`. No role → empty `sections`.',
      inputSchema: NetworksStructure.schema,
      annotations: MCP_TOOL_ANNOTATIONS['etn.networks.structure'],
    },
    (args) =>
      runTool(async () => {
        const network = rt.deps.systemDb.getNetworkById(args.network_id);
        if (network === null) {
          throw new EtnError('NOT_FOUND', `Network ${args.network_id} not found.`);
        }
        // Access re-check mirrors `openMemberNetwork` (member or global admin,
        // 06-auth.md §4.1); the session layer is read once for `layer` and the
        // same context feeds every read below (ошибка 3f535ae8: правки слоя
        // видны в слое).
        assertNetworkAccess(rt, args.network_id);
        const layer = resolveRuntimeLayer(rt, args.network_id);
        const ndb = openMemberNetwork(rt, args.network_id);
        const examplesField =
          args.include_examples === true ? { examples: network.examples } : {};
        // `conventions` — всегда (спека f13c1f0f, ошибка bb862b8d): строка
        // правил или `null`, независимо от `has_structure`.
        const hasStructure = typeof network.type_roles.table_of_contents === 'string';
        const sectionTypeId = hasStructure
          ? (network.type_roles.table_of_contents as string)
          : null;

        // HOME — системный признак `is_root = 1` (требование 7de2f3e0), не
        // обход дерева и не название: пользователь может переименовать HOME.
        // `body_md` — полный постоянный комментарий с развёрнутыми
        // трансклюзиями, `null` для пустого текста (как в `etn.instructions`).
        const homeRow = getHomeThought(ndb);
        const home =
          homeRow === null
            ? null
            : {
                id: homeRow.id,
                title: homeRow.title,
                body_md: (() => {
                  const permanent = getPermanentFull(
                    ndb,
                    'thought',
                    homeRow.id,
                    createBodyExpander(ndb),
                  );
                  const body = permanent === null ? '' : permanent.body_md;
                  return body.trim() === '' ? null : body;
                })(),
              };

        // Строки разделов: назначение — первое предложение постоянного
        // комментария (без метки «Зачем», ≤ 200 знаков), счётчик детей — живые
        // исходящие рёбра (тот же, что `counters.children_count` карточки).
        const sections =
          sectionTypeId === null
            ? []
            : listTocSections(ndb, sectionTypeId, (thoughtId) =>
                firstSentence(
                  getPermanentFull(ndb, 'thought', thoughtId)?.body_md ?? null,
                  FIRST_SENTENCE_MAX_CHARS,
                ),
              );

        // `instructions_count` — активные инструкции сети в текущем слое,
        // включая подчинённые (роль `instructions` + подтипы); `0` без роли.
        // `instructions_ref` — подсказка вызвать `etn.instructions` ровно при
        // непустом счётчике, иначе `null` (требование a33204b4).
        const instructionsCount = countNetworkInstructions(
          ndb,
          network.type_roles.instructions,
        );
        const instructionsRef =
          instructionsCount > 0
            ? `Read instructions: \`etn.instructions { network_id: ${args.network_id} }\`.`
            : null;

        const notice = buildStructureNotice({
          hasStructure,
          sectionsCount: sections.length,
          hasHome: home !== null,
          homeBodyEmpty: home !== null && home.body_md === null,
        });

        // O10: реально открытая мысль — только HOME с полным текстом; строки
        // `sections` прочтением раздела не считаются (только заголовок и
        // назначение, без комментария).
        if (home !== null && home.body_md !== null) {
          recordReads(ndb, [home.id], { now: new Date().toISOString() });
        }

        return {
          network_id: args.network_id,
          display_name: network.display_name,
          description: network.description,
          when_to_use: network.when_to_use,
          conventions: network.conventions,
          home,
          has_structure: hasStructure,
          sections,
          instructions_count: instructionsCount,
          instructions_ref: instructionsRef,
          layer: { id: layer.id, title: layer.title },
          notice,
          type_roles: network.type_roles,
          // Настройка сети (задача 8eaeba9a): управляет семантикой
          // `$weekStart`/`$weekEnd` в отборах; паритет с `GET /networks/:id`.
          first_day_of_week: network.first_day_of_week,
          ...examplesField,
        };
      }),
  );
}
