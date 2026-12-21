/**
 * comments.ts — MCP-инструменты области «registerCommentsGetTool, registerCommentsWriteTools».
 * Вынесено из `tools.ts` (ADR 8c93f03a, веха 7 версии 0.8.2) без изменения
 * поведения: фасады разбиты на модули по областям, логика — в домене.
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { McpRuntime } from '../context.js';
import { EtnError, MCP_TOOL_ANNOTATIONS } from '@etn/shared';
import type { Comment, McpMutationResult, MutationWarning } from '@etn/shared';
import { getThoughtOrThrow } from '../../domain/thought-service.js';
import {
  CommentsEdit,
  CommentsGet,
  CommentsUpdate,
} from '../../contracts.js';
import {
  editComment,
  getComment,
  listComments,
  updateComment,
} from '../../domain/comment-service.js';
import { getPermanentPresentedAsync, getPresentedCommentAsync } from '../../domain/heavy-read.js';
import {
  mcpWriteFx,
  openMemberNetwork,
  requireWritable,
  requireWriteBudget,
  runTool,
  runWrite,
  runWriteTool,
} from '../context.js';

/**
 * Форма комментария в ответе MCP `etn.comments.get`: белый список 13 ключей
 * (0.17.2, задача c1bc3522, требование 24183478). Домен (`heavy-read`)
 * отдаёт полную запись — вместе с `body_html`, `created_by`/`updated_by` и
 * `created_at_ms`/`updated_at_ms`; агенту они не нужны, а `body_html` — второй
 * полный текст того же комментария, который к тому же собирается отдельно от
 * развёрнутого `body_md`. Проекция перечисляет ключи явно, чтобы новый ключ
 * домена не протёк в MCP-выдачу молча.
 */
export interface McpCommentGet {
  body_md: string;
  id: string;
  owner_type: Comment['owner_type'];
  owner_id: string;
  targets: Comment['targets'];
  kind: Comment['kind'];
  title: string | null;
  valid_from: string;
  valid_to: string | null;
  use_time: boolean;
  version: number;
  created_at: string;
  updated_at: string;
}

/** Сузить запись домена до {@link McpCommentGet} (без `body_html` и служебных полей). */
function projectComment(comment: Comment): McpCommentGet {
  return {
    body_md: comment.body_md,
    id: comment.id,
    owner_type: comment.owner_type,
    owner_id: comment.owner_id,
    targets: comment.targets,
    kind: comment.kind,
    title: comment.title,
    valid_from: comment.valid_from,
    valid_to: comment.valid_to,
    // Сервер всегда возвращает флаг (`rowToComment`); `?? false` держит ключ
    // в ответе, если запись пришла из кода без флага, — проекция не должна
    // молча терять `use_time` (дополнение DoD карточки c1bc3522).
    use_time: comment.use_time ?? false,
    version: comment.version,
    created_at: comment.created_at,
    updated_at: comment.updated_at,
  };
}

export function registerCommentsGetTool(mcp: McpServer, rt: McpRuntime): void {
  mcp.registerTool(
    'etn.comments.get',
    {
      title: 'Comment (full text)',
      description:
        'Fetch one comment in full: by `comment_id` — any comment (permanent/chronological) with `body_md` only ' +
        '(no `body_html`); by `thought_id` — its permanent comment, or `{thought_id, permanent: ' +
        'null}` when absent. Use when a preview (`meta.permanent`, `subgraph` comments) reports `truncated: ' +
        'true`.',
      inputSchema: CommentsGet.schema,
      annotations: MCP_TOOL_ANNOTATIONS['etn.comments.get'],
    },
    (args) =>
      runTool(async () => {
        const ndb = openMemberNetwork(rt, args.network_id);
        // MCP-выдача отдаёт `body_md` с развёрнутыми трансклюзиями и маркерами
        // границ (ТП2, задача bcfc7eb7, ADR 85a7a01e); в базе хранится
        // исходная ссылка, REST-ответы её сохраняют. Разворот делает
        // reader-воркер: он тоже читает источники из БД (ошибка 49e05ea0).
        // Presented-форма домена собирает рядом и `body_html` (ошибка a6da3d37),
        // но MCP его не отдаёт: `projectComment` сужает запись до белого списка
        // (0.17.2, задача c1bc3522, требование 24183478).
        if (args.comment_id !== undefined) {
          // Ошибка ec9918b3: для постоянного комментария идентичность — его
          // владелец, поэтому по-id чтение отдаёт ВИДИМУЮ редакцию (ближайший
          // слой) — ту же, что `etn.instructions`/`meta.permanent`. Без этого
          // устаревший легаси-id возвращал старый текст инструкции.
          const comment = await getPresentedCommentAsync(ndb, args.comment_id);
          if (comment === null) {
            // Самодельный конверт `new Error('ETN error …')` до 0.17.2 давал
            // агенту `Unexpected error: ETN error [NOT_FOUND] …` и терял
            // details (аудит 12.12.2026, ошибка db23eb57): бросаем EtnError.
            throw new EtnError('NOT_FOUND', `comment ${args.comment_id} not found`, {
              comment_id: args.comment_id,
            });
          }
          return projectComment(comment);
        }
        // The refine guarantees exactly one of the two; TS needs an explicit check.
        if (args.thought_id === undefined) {
          throw new EtnError('VALIDATION_ERROR', 'thought_id required', { field: 'thought_id' });
        }
        getThoughtOrThrow(ndb, args.thought_id);
        // Видимый постоянный комментарий по владельцу (ошибка ec9918b3) —
        // та же редакция, что в `etn.instructions`.
        const permanent = await getPermanentPresentedAsync(ndb, 'thought', args.thought_id);
        return {
          thought_id: args.thought_id,
          permanent: permanent === null ? null : projectComment(permanent),
        };
      }),
  );
}

export function registerCommentsWriteTools(mcp: McpServer, rt: McpRuntime): void {
  mcp.registerTool(
    'etn.comments.update',
    {
      title: 'Update comment',
      description:
        'Patch any comment by `comment_id` — last-write-wins per field. ' +
        '`valid_from`/`valid_to` apply to chronological entries only. ' +
        '`changes.targets` — chronological only: the full new owner list as thought ids, first is primary, ' +
        '`[]` re-attaches to HOME. `expected_version` — VERSION_CONFLICT on mismatch. ' +
        'Returns { id, version, targets }.',
      inputSchema: CommentsUpdate.schema,
    },
    (args, extra) =>
      runWriteTool(rt, args.network_id, () => {
        requireWritable(rt);
        requireWriteBudget(rt);
        const ndb = openMemberNetwork(rt, args.network_id);
        const fx = mcpWriteFx(rt, args.network_id, extra.requestId);
        // Коллектор предупреждений записи (требование 822a9149): правка,
        // теряющая живые трансклюзии, применяется, но предупреждение
        // возвращается агенту в `warnings`.
        const warnings: MutationWarning[] = [];
        const comment = runWrite(ndb, fx, () => {
          const updated = updateComment(
            ndb,
            args.comment_id,
            args.changes,
            args.expected_version,
            rt.deps.auth.userId,
            { warnings },
          );
          // Событие несёт нормализованный `changes` — только поля `Comment`:
          // входной `targets` (id мыслей) заменяется итоговым набором владельцев
          // `CommentTarget[]`, как у REST-события привязки цели (0.17.3,
          // ошибка 8e34b02f).
          const { targets: requestedTargets, ...textChanges } = args.changes;
          const normalizedChanges: Partial<Comment> = {
            ...textChanges,
            ...(requestedTargets !== undefined ? { targets: updated.targets } : {}),
          };
          return {
            result: updated,
            events: [
              {
                type: 'comment.updated',
                data: {
                  id: updated.id,
                  owner_id: updated.owner_id,
                  owner_type: updated.owner_type,
                  kind: updated.kind,
                  changes: normalizedChanges,
                  version: updated.version,
                },
              },
            ],
            activity: [{ kind: 'comment', action: 'updated', comment: updated }],
            audit: {
              action: 'etn.comments.update',
              targetType: 'comment',
              targetId: updated.id,
              details: args,
            },
          };
        });
        return {
          id: comment.id,
          version: comment.version,
          targets: comment.targets,
          request_id: String(extra.requestId),
          ...(warnings.length > 0 ? { warnings } : {}),
        } satisfies McpMutationResult;
      }),
  );

  // Задача d28abe04 (0.7.2): секционная правка комментария ops-ами одной
  // транзакцией. Поддерживает append / prepend / replace_section /
  // delete_section; адресация секций — по тексту markdown-заголовка
  // (виртуальная первая строка для текстов без `#`; непустой вводный абзац
  // перед первым `#`-заголовком — тоже виртуальная секция, ошибка a39046d9).
  mcp.registerTool(
    'etn.comments.edit',
    {
      title: 'Edit comment by parts',
      description:
        'Edit a comment by parts: `append`/`prepend`/`replace_section`/' +
        '`delete_section` ops applied sequentially in one transaction ' +
        '(failure rolls back the call). Addressing by markdown heading ' +
        'text; for heading-less text the first non-empty line is a virtual ' +
        'heading, and a leading paragraph before the first heading is too. ' +
        '`replace_section` makes `text` the whole section body, unchanged EXCEPT for normalizations ' +
        '(blank-line runs collapse to one, headings are reprinted canonically, ' +
        'line endings recode to the document style, an echoing heading is dropped): ' +
        'empty lines right after the heading and the empty line before the next heading ' +
        'are part of the body — the server invents no separator, ' +
        'it exists only if `text` carries it (include them in `text` yourself). ' +
        '`append`/`prepend` join through one empty line. ' +
        '`comment_id` XOR `thought_id`. Returns ' +
        '`{ id, version, sections[], chars_total }`. ' +
        'Details — `etn.guide { topic: "comments.edit" }`.',
      inputSchema: CommentsEdit.schema,
      annotations: MCP_TOOL_ANNOTATIONS['etn.comments.edit'],
    },
    (args, extra) =>
      runWriteTool(rt, args.network_id, () => {
        requireWritable(rt);
        requireWriteBudget(rt);
        const ndb = openMemberNetwork(rt, args.network_id);
        const fx = mcpWriteFx(rt, args.network_id, extra.requestId);
        let targetId: string;
        if (args.thought_id !== undefined) {
          // Постоянный комментарий мысли: проверяем, что мысль существует,
          // и достаём единственный постоянный комментарий через listComments.
          getThoughtOrThrow(ndb, args.thought_id);
          const permanent =
            listComments(ndb, 'thought', args.thought_id).find((c) => c.kind === 'permanent') ??
            null;
          if (permanent === null) {
            throw new EtnError(
              'NOT_FOUND',
              `thought ${args.thought_id} has no permanent comment`,
              { thought_id: args.thought_id },
            );
          }
          targetId = permanent.id;
        } else if (args.comment_id !== undefined) {
          targetId = args.comment_id;
        } else {
          // refine гарантирует одну из двух; здесь — для TS.
          throw new EtnError('VALIDATION_ERROR', 'comment_id or thought_id required', {
            fields: ['comment_id', 'thought_id'],
          });
        }
        const result = runWrite(ndb, fx, () => {
          const edited = editComment(
            ndb,
            targetId,
            args.ops,
            args.expected_version,
            rt.deps.auth.userId,
          );
          // Журнал — из результата: снимок обновлённого комментария
          // дочитываем из строки (как прежний MCP-диспетчер).
          const comment = getComment(ndb, edited.id);
          return {
            result: edited,
            events: [
              {
                type: 'comment.updated',
                data: {
                  id: edited.id,
                  owner_id: comment?.owner_id ?? '',
                  owner_type: comment?.owner_type ?? 'thought',
                  kind: edited.kind,
                  changes: { body_md: edited.body_md },
                  version: edited.version,
                },
              },
            ],
            ...(comment === null
              ? {}
              : { activity: [{ kind: 'comment' as const, action: 'updated' as const, comment }] }),
            audit: {
              action: 'etn.comments.edit',
              targetType: 'comment',
              targetId: edited.id,
              details: { expected_version: args.expected_version, ops_count: args.ops.length },
            },
          };
        });
        return {
          id: result.id,
          version: result.version,
          sections: result.sections,
          chars_total: result.chars_total,
          request_id: String(extra.requestId),
          ...(result.warnings.length > 0 ? { warnings: result.warnings } : {}),
        };
      }),
  );
  // `etn.comments.delete` (0.8.3, задача 86ef2ff4) снят из постоянного
  // набора — упакован в `etn.ops { action: "comments.delete" }` (tools/ops.ts).
}
