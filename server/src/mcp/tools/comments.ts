/**
 * comments.ts — MCP-инструменты области «registerCommentsGetTool, registerCommentsWriteTools».
 * Вынесено из `tools.ts` (ADR 8c93f03a, веха 7 версии 0.8.2) без изменения
 * поведения: фасады разбиты на модули по областям, логика — в домене.
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { McpRuntime } from '../context.js';
import { EtnError, MCP_TOOL_ANNOTATIONS } from '@etn/shared';
import type { McpMutationResult, MutationWarning } from '@etn/shared';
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

export function registerCommentsGetTool(mcp: McpServer, rt: McpRuntime): void {
  mcp.registerTool(
    'etn.comments.get',
    {
      title: 'Comment (full text)',
      description:
        'Fetch one comment in full: by `comment_id` — any comment (permanent or chronological) with its ' +
        "complete `body_md`; by `thought_id` — the thought's permanent comment, or `{thought_id, permanent: " +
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
        // исходная ссылка, REST-ответы её сохраняют. `body_html` пересобирается
        // из развёрнутого текста — иначе кеш показывает нетронутую ссылку-
        // трансклюзию как обычный текст (ошибка a6da3d37). Разворот делает
        // reader-воркер: он тоже читает источники из БД (ошибка 49e05ea0).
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
          return comment;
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
          permanent,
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
        'Patch a comment (permanent or chronological) by `comment_id` — last-write-wins per field. ' +
        '`valid_from`/`valid_to` apply to chronological entries (permanent ignores them). ' +
        '`expected_version` enables optimistic concurrency — mismatch fails VERSION_CONFLICT. ' +
        'Returns { id, version }.',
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
                  changes: args.changes,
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
        '`comment_id` XOR `thought_id`. Returns ' +
        '`{ id, version, sections[], chars_total }`.',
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
