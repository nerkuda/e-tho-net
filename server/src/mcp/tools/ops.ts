/**
 * etn.guide + etn.ops — прогрессивное раскрытие редких операций MCP
 * (задача 86ef2ff4, версия 0.8.3).
 *
 * `etn.guide` — read-only витрина: без параметров отдаёт компактный реестр
 * «действие → когда нужно» (бюджет ≤ 20 КБ), с `topic` — полную инструкцию
 * вызова (состав `params`, обязательность `confirm`, эффекты, коды ошибок).
 * `etn.ops` — исполнитель: `action` + плоский `params` + `confirm: true` для
 * деструктивных. Перечень действий и схемы — в `ops-catalog.ts` (данные в
 * коде); обработчики — здесь, вызывают те же доменные сервисы, что и снятые
 * инструменты, без дублирования логики.
 *
 * Семантика каждой операции перенесена без изменений: те же доменные вызовы,
 * те же события/журнал/аудит, тот же write-бюджет и проверка прав. Имя
 * операции в `audit_log` остаётся прежним (`entry.tool`).
 *
 * Схемы обоих инструментов — плоские объекты без union (грабля 5498e16c);
 * `params` — свободный объект, валидация внутри по `action`.
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { statSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

import { BASE_LAYER_ID, EtnError, MCP_TOOL_ANNOTATIONS, TRAVERSAL_DEFAULTS, parseLinkTypeFilterValue, validateTypeRoles } from '@etn/shared';
import type { Attachment, ExportFormat, LayerMergeReport, LinkType, McpChangeEntry, McpMutationResult, MutationWarning, Network, NetworkProperty, OntologyDeleteParams, OntologyDeleteResult, ThoughtType } from '@etn/shared';

import { closeNetworkDb, openNetworkDb } from '../../db/network-db.js';
import type { NetworkDb } from '../../db/network-db.js';
import { BRANCHABLE_TABLES } from '../../db/layer-chain.js';
import type { BranchableTable } from '../../db/layer-write.js';
import { mcpValidationError, Ops, Guide, ATTACHMENT_TEXT_PAGE_MAX } from '../../contracts.js';
import type { OperationContract } from '../../contracts.js';
import {
  ActivityRollup,
  ActivityTruncate,
  AttachmentsAdd,
  AttachmentsCopy,
  AttachmentsDownload,
  AttachmentsList,
  AttachmentsRead,
  AttachmentsRemoveOwner,
  AttachmentsSearch,
  AttachmentsUpdate,
  AttachmentsUpload,
  AttachmentsUsage,
  ChangesList,
  CommentsDelete,
  ExportSubgraph,
  ImportDryRun,
  ImportSubgraph,
  LayersCreate,
  LayersDelete,
  LayersDiff,
  LayersDiffDoc,
  LayersConflicts,
  LayersDiscard,
  LayersMerge,
  LayersResetOverride,
  LayersUpdate,
  LinksComment,
  LinksDelete,
  LinksInvert,
  LinksRestore,
  LocksAcquire,
  LocksClear,
  LocksList,
  LocksRelease,
  MembersList,
  MetricsReads,
  MetricsTools,
  NetworksDelete,
  NetworksWrite,
  OntologyDelete,
  PropertiesRemove,
  PropertiesResolve,
  ThoughtsBacklinks,
  ThoughtsCopySubtree,
  ThoughtsDelete,
  ThoughtsDeletionCheck,
  ThoughtsMentions,
  ThoughtsMentionsScan,
  ThoughtsPath,
  ThoughtsTrash,
  ThoughtsUsageClear,
  TrashList,
  TrashPurge,
} from '../../contracts.js';
import {
  acquireLock,
  clearLocksForUser,
  listLocks,
  releaseLock,
} from '../../domain/lock-service.js';
import {
  AttachmentFileCopier,
  copyAttachment,
  createAttachmentFromInputResult,
  getAttachment,
  getAttachmentContent,
  isServerStoredAttachmentPath,
  listAttachments,
  listAttachmentUsage,
  parseAttachmentSearchQuery,
  removeOwner,
  resolveServerStoredAttachmentPath,
  searchAttachments,
  updateAttachment,
} from '../../domain/attachment-service.js';
import { issueAttachmentToken } from '../../domain/attachment-token-service.js';
import { resolvePublicBaseUrl } from '../../config.js';
import { rollupActivity, truncateActivity } from '../../domain/activity-service.js';
import {
  createLayer,
  deleteLayerWithEvents,
  getLayerSnapshot,
  layerSubtreeIds,
  updateLayer,
} from '../../domain/layer-service.js';
import { layerDiffDoc, resolveDiffTarget, structuralLayerDiffPage } from '../../domain/layer-diff-service.js';
import { listPendingMergeConflicts, mergeLayer, mergeLayerThought, resetLayerOverride, discardLayerThought } from '../../domain/merge-service.js';
import type { MergeSelection } from '../../domain/merge-service.js';
import { findPath } from '../../domain/graph-traversal.js';
import { subgraphAsync, resolveThoughtRefsAsync } from '../../domain/heavy-read.js';
import { getHomeThoughtId, getThought, getThoughtOrThrow, checkThoughtDeletion, deleteThought, updateThought } from '../../domain/thought-service.js';
import { getLink, getLinkOrThrow, updateLink } from '../../domain/link-service.js';
import {
  removeLinkTargets,
  type LinkRemovalAction,
} from '../../domain/link-target-removal.js';
import { findMentions } from '../../domain/search-service.js';
import { findBacklinks } from '../../domain/backlinks-service.js';
import { deleteComment, getComment, upsertPermanentComment } from '../../domain/comment-service.js';
import { copySubtree as copySubtreeFn } from '../../domain/thought-subtree-copy-service.js';
import { importFromBuffer, importSourceDirectory, planImportFromBuffer, readImportSource } from '../../domain/import-service-mcp.js';
import { listTrash, purgeTrash } from '../../domain/trash-service.js';
import { exportTargetDirectory, exportToEtnxFile, exportToMarkdown, getExportJobContent, startExportJob } from '../../domain/export-service.js';
import { clampReadMetricsParams, getColdReads, getTopReads } from '../../domain/read-metrics-service.js';
import {
  clearThoughtRefUsages,
  crossResolvePropertyValue,
  deletePropertyValue,
  getLinkPropertyByLinkTypeId,
  getNetworkProperty,
  getTypeProperty,
  isStructuralLinkProperty,
  linkPropertyLinkTypeId,
  removeLinkPropertyValue,
} from '../../domain/property-service.js';
import { deleteOntologyEntity } from '../../domain/ontology-delete-service.js';
import { getThoughtType } from '../../domain/thought-type-service.js';
import { subtreeIds } from '../../domain/type-hierarchy.js';
import { getLinkType } from '../../domain/link-type-service.js';
import {
  getThoughtTypeView,
  listOwnEffectiveTypeViews,
  toEffectiveTypeView,
} from '../../domain/thought-type-views-service.js';
import type { CrossNetworkAccessContext } from '../../domain/cross-network-ref-service.js';
import {
  assertNetworkSelfDescriptionLimit,
  resolveNetworkSelfDescriptionPatch,
  updateNetwork,
} from '../../domain/network-write-service.js';
import { resolveSessionLayer, resolveSessionSwitchSeq } from '../../domain/layer-service.js';
import { isEventVisibleInLayer } from '../../realtime/layer-visibility.js';
import { emitDomainEvent, emitNetworkDeletedEvent } from '../../realtime/emit.js';
import { linkUpdatedData, thoughtUpdatedData } from '../../realtime/updated-event.js';
import { projectLinkRow, projectThoughtRows } from '../../domain/response-projection.js';
import { thoughtTypeCatalog, withSanitizedIcon } from '../catalogs.js';
import {
  deletedAttachmentActivityEntries,
  type AnyWriteEvent,
  type WriteActivityEntry,
} from '../../domain/write-wrapper.js';
import type { DeletedAttachmentSnapshot } from '../../domain/owner-cleanup.js';
import {
  assertNetworkAccess,
  auditAgentCall,
  etnErrorText,
  mcpLayerClientId,
  mcpCrossNetworkAccess,
  mcpWriteFx,
  openMemberNetwork,
  openMemberNetworkBase,
  requireWritable,
  requireWriteBudget,
  resolveRuntimeLayer,
  runTool,
  runWrite,
  runWriteTool,
  serverUpdatingToolResult,
} from '../context.js';
import type { McpRuntime } from '../context.js';
import { executeMentionsScan } from './shared.js';
import { projectNetworkList } from './networks.js';
import { mcpTokenContext } from './token-context.js';
import { PUBLICATION_OPS_HANDLERS } from './publications.js';
import { REMINDER_OPS_HANDLERS } from './reminders.js';
import { TASK_OPS_HANDLERS } from './tasks.js';
import { GUIDE_TOPICS, GUIDE_TOPICS_BY_NAME, GUIDE_TOPIC_NAMES, MODEL_TOPIC, OPS_ACTIONS, OPS_ACTIONS_BY_NAME, OPS_ACTION_NAMES, isMutatingOpCall, type MutatingParamRule, type OpEntry } from './ops-catalog.js';

/** Разложить `params` по схеме действия (уже провалидированы контрактом). */
export type Params = Record<string, unknown>;

/** Обработчик одного действия: получает runtime, проверенные `params` и extra вызова. */
export type OpHandler = (
  rt: McpRuntime,
  params: Params,
  extra: { requestId?: string | number },
) => CallToolResult | Promise<CallToolResult>;

// ---------------------------------------------------------------------------
// Обработчики действий
// ---------------------------------------------------------------------------

/** Итог `links.delete`: что стало с ребром (noop — ребра нет или оно уже в корзине). */
interface LinkDeleteOutcome {
  link_id: string;
  action: LinkRemovalAction | 'noop';
}

/**
 * Элемент ответа `links.invert` (требование 67259981, ревизия 14.12.2026):
 * `link_id` — запрошенный id, `new_link_id` — фактический (в основе совпадает;
 * в слое — новый), концы — ПОСЛЕ операции, `version` — версия фактического
 * ребра (в слое 1), иначе `expected_version` для `new_link_id` недоступен.
 */
interface LinkInvertItem {
  link_id: string;
  new_link_id: string;
  source_id: string;
  target_id: string;
  version: number;
  action: 'repointed';
}

// ---------------------------------------------------------------------------
// Обмен файлами вложений: команды и экранирование (0.17.2, задача df30be9e)
// ---------------------------------------------------------------------------

/**
 * Управляющие символы, запрещённые в полях готовой команды (0.17.2, задача
 * df30be9e): команда — ОДНА строка POSIX-shell, поэтому переводы строк и
 * прочие непечатаемые знаки в `file_name`/`local_file`/`title`/`description`
 * отвергаются `VALIDATION_ERROR` до сборки, а не ломают shell.
 */
// eslint-disable-next-line no-control-regex -- проверка ввода: эти символы и есть предмет отказа
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;

/** Отказ на управляющий символ в поле команды. */
function assertNoControlChars(field: string, value: string): void {
  if (CONTROL_CHARS.test(value)) {
    throw new EtnError(
      'VALIDATION_ERROR',
      `${field} must not contain control characters (newlines and other non-printing characters): the command is one POSIX-shell line.`,
      { field },
    );
  }
}

/**
 * Одинарные кавычки POSIX: `'` → `'\''` (закрыть, экранировать, открыть
 * снова). Внутри одинарных кавычек shell не делает ни подстановок, ни
 * раскрытия `$`/обратных кавычек — команда самодостаточна.
 */
function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * Строгий MIME-токен RFC 9110 (`type/subtype`, только tchar): параметры
 * (`;charset=…`, `;headers=@…`), кавычки, обратные слэши, пробелы и
 * управляющие символы отвергаются до сборки команды (0.17.2, задача
 * df30be9e; сценарий инъекции — `c794dcca`).
 */
const MIME_TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+\/[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

/** Отказ на MIME-тип, который не является строгим токеном. */
function assertStrictMimeType(value: string): void {
  if (!MIME_TOKEN.test(value)) {
    throw new EtnError(
      'VALIDATION_ERROR',
      'mime_type must be a strict RFC MIME token "type/subtype" without parameters: semicolons, quotes, backslashes, spaces and control characters are rejected.',
      { field: 'mime_type', value },
    );
  }
}

/** Базовое имя без каталогов — и для POSIX-, и для Windows-разделителей. */
function basenameAny(filePath: string): string {
  const parts = filePath.split(/[\\/]+/).filter((part) => part !== '');
  return parts.length === 0 ? '' : parts[parts.length - 1]!;
}

/** Вид владельца → сегмент REST-маршрута загрузки. */
const OWNER_PATH_SEGMENT = {
  thought: 'thoughts',
  link: 'links',
  publication: 'publications',
} as const;

/**
 * Метаданные вложения для MCP (0.17.2, задача df30be9e): серверный
 * `file_path` в ответе НЕ появляется ни на одном уровне (`attachments.list` и
 * `attachments.search`), `downloadable` — истина только при серверной копии
 * внутри каталога вложений сети.
 */
interface McpAttachmentMetadata {
  id: string;
  kind: Attachment['kind'];
  url: string | null;
  title: string | null;
  description: string | null;
  mime_type: string | null;
  file_size: number | null;
  downloadable: boolean;
}

function projectAttachmentForMcp(ndb: NetworkDb, attachment: Attachment): McpAttachmentMetadata {
  const downloadable =
    attachment.kind === 'file' &&
    attachment.file_path !== null &&
    isServerStoredAttachmentPath(ndb, attachment.file_path);
  return {
    id: attachment.id,
    kind: attachment.kind,
    url: attachment.url,
    title: attachment.title,
    description: attachment.description,
    mime_type: attachment.mime_type,
    file_size: attachment.file_size,
    downloadable,
  };
}

/** Подсказка к готовой команде скачивания (одна строка POSIX-shell). */
const DOWNLOAD_HINT =
  'Run the command in a POSIX shell (Git Bash or WSL): cmd.exe and PowerShell are not supported. ' +
  'The token is short-lived (10 minutes, 3 downloads); when the command is refused, request a new one with ' +
  '`etn.ops { action: "attachments.download" }`. The command needs no environment variables and contains no API key.';

/** Подсказка к готовой команде загрузки. */
const UPLOAD_HINT =
  'Run the command in a POSIX shell (Git Bash or WSL): cmd.exe and PowerShell are not supported. ' +
  'The upload token is single-use (10 minutes); a repeat answers with `401 token_exhausted` — request a new command with ' +
  '`etn.ops { action: "attachments.upload" }`. The server never reads `local_file`: the file goes from your machine in the request body.';

/** Подсказка, когда команда ждёт локальный путь агента. */
const LOCAL_FILE_PLACEHOLDER_HINT =
  'Replace <LOCAL_FILE> in the command with the path to your file on this machine.';

const HANDLERS: Record<string, OpHandler> = {
  // ---- locks ---------------------------------------------------------------
  'locks.acquire': (rt, p, extra) => {
    const a = p as unknown as z.infer<typeof LocksAcquire.schema>;
    return runWriteTool(rt, a.network_id, () => {
      requireWritable(rt);
      requireWriteBudget(rt);
      const ndb = openMemberNetwork(rt, a.network_id);
      const fx = mcpWriteFx(rt, a.network_id, extra.requestId);
      const lock = runWrite(ndb, fx, () => {
        const acquired = acquireLock(ndb, {
          entityType: a.entity_type,
          entityId: a.entity_id,
          userId: rt.deps.auth.userId,
          clientId: null,
        });
        return {
          result: acquired,
          events: [
            {
              type: 'edit.acquired',
              data: {
                entity_type: acquired.entity_type,
                entity_id: acquired.entity_id,
                lock_id: acquired.id,
                user_id: acquired.user_id,
                client_id: acquired.client_id,
                acquired_at_ms: acquired.acquired_at_ms,
              },
            },
          ],
          audit: {
            action: 'etn.locks.acquire',
            targetType: acquired.entity_type,
            targetId: acquired.entity_id,
            details: { lock_id: acquired.id },
          },
        };
      });
      return { ...lock, request_id: String(extra.requestId) };
    });
  },
  'locks.release': (rt, p, extra) => {
    const a = p as unknown as z.infer<typeof LocksRelease.schema>;
    return runWriteTool(rt, a.network_id, () => {
      requireWritable(rt);
      requireWriteBudget(rt);
      const ndb = openMemberNetwork(rt, a.network_id);
      const fx = mcpWriteFx(rt, a.network_id, extra.requestId);
      const released = runWrite(ndb, fx, () => {
        const dropped = releaseLock(ndb, a.lock_id, rt.deps.auth.userId);
        return {
          result: dropped,
          events: [
            {
              type: 'edit.released',
              data: {
                entity_type: dropped.entity_type,
                entity_id: dropped.entity_id,
                lock_id: dropped.id,
                user_id: dropped.user_id,
                client_id: dropped.client_id,
              },
            },
          ],
          audit: {
            action: 'etn.locks.release',
            targetType: dropped.entity_type,
            targetId: dropped.entity_id,
            details: { lock_id: dropped.id },
          },
        };
      });
      return { released: true as const, lock_id: released.id, request_id: String(extra.requestId) };
    });
  },
  'locks.clear': (rt, p, extra) => {
    const a = p as unknown as z.infer<typeof LocksClear.schema>;
    return runWriteTool(rt, a.network_id, () => {
      requireWritable(rt);
      requireWriteBudget(rt);
      const ndb = openMemberNetwork(rt, a.network_id);
      const fx = mcpWriteFx(rt, a.network_id, extra.requestId);
      const removed = runWrite(ndb, fx, () => {
        const cleared = clearLocksForUser(ndb, a.user_id);
        return {
          result: cleared,
          events: cleared.map((lock) => ({
            type: 'edit.cleared' as const,
            data: {
              entity_type: lock.entity_type,
              entity_id: lock.entity_id,
              lock_id: lock.id,
              user_id: lock.user_id,
              client_id: lock.client_id,
              reason: 'manual' as const,
            },
          })),
          audit: {
            action: 'etn.locks.clear',
            targetType: 'network',
            targetId: a.network_id,
            details: { user_id: a.user_id, cleared: cleared.length },
          },
        };
      });
      return { cleared: removed.length, request_id: String(extra.requestId) };
    });
  },
  'locks.list': (rt, p) => {
    const a = p as unknown as z.infer<typeof LocksList.schema>;
    return runTool(() => {
      const ndb = openMemberNetwork(rt, a.network_id);
      const locks = listLocks(ndb, {
        userId: a.user_id === undefined ? undefined : a.user_id,
        clientId: a.client_id === undefined ? undefined : a.client_id,
      });
      return { data: locks, meta: { total: locks.length, offset: 0, limit: locks.length } };
    });
  },

  // ---- attachments ---------------------------------------------------------
  'attachments.add': (rt, p, extra) => {
    const a = p as unknown as z.infer<typeof AttachmentsAdd.schema>;
    return runWriteTool(rt, a.network_id, () => {
      requireWritable(rt);
      requireWriteBudget(rt);
      const ndb = openMemberNetwork(rt, a.network_id);
      const fx = mcpWriteFx(rt, a.network_id, extra.requestId);
      const attachment = runWrite(ndb, fx, () => {
        const { attachment: created, reused, ownership_added } = createAttachmentFromInputResult(
          ndb,
          a.owner_type,
          a.owner_id,
          {
            kind: a.kind,
            url: a.url ?? null,
            file_path: a.file_path ?? null,
            mime_type: a.mime_type ?? null,
            data_base64: a.data_base64 ?? null,
            title: a.title ?? null,
            description: a.description ?? null,
          },
          rt.deps.auth.userId,
        );
        // `details` пишутся в audit_log: base64-полезная нагрузка там не
        // нужна (десятки МБ на строку) — сохраняем только её длину.
        const auditDetails: Record<string, unknown> = {
          owner_type: a.owner_type,
          owner_id: a.owner_id,
          kind: a.kind,
        };
        if (a.title !== undefined) auditDetails.title = a.title;
        if (a.description !== undefined) auditDetails.description = a.description;
        if (a.url !== undefined) auditDetails.url = a.url;
        if (a.file_path !== undefined) auditDetails.file_path = a.file_path;
        if (a.mime_type !== undefined) auditDetails.mime_type = a.mime_type;
        if (a.data_base64 !== undefined && a.data_base64 !== null) {
          auditDetails.data_base64_chars = a.data_base64.length;
        }
        return {
          result: created,
          // Дедуп-переиспользование: строки нет, добавлен владелец —
          // `attachment.owner.added` вместо ложного `attachment.created`
          // (0.12.1, задача f77382ba). Повтор тому же владельцу нового
          // владения не даёт — событий нет.
          events: reused
            ? ownership_added
              ? [
                  {
                    type: 'attachment.owner.added' as const,
                    data: {
                      attachment_id: created.id,
                      owner_type: a.owner_type,
                      owner_id: a.owner_id,
                    },
                  },
                ]
              : []
            : [{ type: 'attachment.created', data: { attachment: created } }],
          // Журнал по факту (ошибка 75db9781): создание — `created`, reuse с
          // новым владением — `updated`, полный no-op — без записи.
          activity: !reused
            ? [{ kind: 'attachment', action: 'created', attachment: created }]
            : ownership_added
              ? [{ kind: 'attachment', action: 'updated', attachment: created }]
              : [],
          audit: {
            action: 'etn.attachments.add',
            targetType: 'attachment',
            targetId: created.id,
            details: auditDetails,
          },
        };
      });
      return { id: attachment.id, version: 0, request_id: String(extra.requestId) } satisfies McpMutationResult;
    });
  },
  // Обмен файлами (0.17.2, задача df30be9e): метаданные, текст страницами и
  // готовые POSIX-shell команды. Токен и адрес — из ядра: MCP не строит URL
  // сам и не дублирует проверки выпуска (read-only ключ, владелец, копия).
  'attachments.list': (rt, p) => {
    const a = p as unknown as z.infer<typeof AttachmentsList.schema>;
    return runTool(() => {
      const ndb = openMemberNetwork(rt, a.network_id);
      const items = listAttachments(ndb, a.owner_type, a.owner_id);
      return {
        data: items.map((item) => projectAttachmentForMcp(ndb, item)),
        meta: { total: items.length },
      };
    });
  },
  'attachments.read': (rt, p) => {
    const a = p as unknown as z.infer<typeof AttachmentsRead.schema>;
    const offset = a.offset ?? 0;
    const limit = a.limit ?? ATTACHMENT_TEXT_PAGE_MAX;
    return runTool(() => {
      const ndb = openMemberNetwork(rt, a.network_id);
      const attachment = getAttachment(ndb, a.attachment_id);
      if (attachment === null) {
        throw new EtnError('NOT_FOUND', 'the attachment was not found', {
          entity: 'attachment',
          id: a.attachment_id,
        });
      }
      const base = {
        attachment_id: attachment.id,
        mime_type: attachment.mime_type,
        offset,
        limit,
      };
      // Читается только серверная копия (ревизия 12.12.2026): внешний путь
      // при включённом флаге `ETN_ALLOW_EXTERNAL_ATTACHMENT_PATHS` тоже даёт
      // `text: null` — MCP не открывает файлы вне каталога вложений сети.
      const serverCopy =
        attachment.kind === 'file' &&
        attachment.file_path !== null &&
        isServerStoredAttachmentPath(ndb, attachment.file_path);
      if (!serverCopy) {
        return {
          ...base,
          text: null,
          truncated: false,
          source_truncated: false,
          next_offset: null,
          hint:
            attachment.kind === 'url'
              ? 'This attachment is a URL, not a server file: open `url`; there is nothing to read or download.'
              : 'The server stores no copy of this file (the path points outside the network attachment directory): its text is not available and `etn.ops { action: "attachments.download" }` will refuse. Ask the attachment owner to upload the content again.',
        };
      }
      const content = getAttachmentContent(ndb, attachment.id);
      if (content.text === null) {
        return {
          ...base,
          text: null,
          truncated: false,
          source_truncated: content.truncated,
          next_offset: null,
          hint:
            'This file is not text: download it with `etn.ops { action: "attachments.download" }`.',
        };
      }
      // Страница меряется КОДОВЫМИ ТОЧКАМИ Unicode (`Array.from`), а не
      // единицами UTF-16: 10 000 эмодзи доходят целиком.
      const codePoints = Array.from(content.text);
      const page = codePoints.slice(offset, offset + limit);
      const nextOffset = offset + page.length < codePoints.length ? offset + page.length : null;
      return {
        ...base,
        text: page.join(''),
        truncated: nextOffset !== null,
        source_truncated: content.truncated,
        next_offset: nextOffset,
      };
    });
  },
  'attachments.download': (rt, p) => {
    const a = p as unknown as z.infer<typeof AttachmentsDownload.schema>;
    return runTool(() => {
      if (a.file_name !== undefined) assertNoControlChars('file_name', a.file_name);
      // Адрес — только из настройки (требование 63e54320): без неё ядро даёт
      // `INTERNAL` с `details.setting`, MCP передаёт текст как есть.
      const baseUrl = resolvePublicBaseUrl({ config: { publicBaseUrl: rt.deps.publicBaseUrl } });
      const ndb = openMemberNetwork(rt, a.network_id);
      const attachment = getAttachment(ndb, a.attachment_id);
      if (attachment === null) {
        throw new EtnError('NOT_FOUND', 'the attachment was not found', {
          entity: 'attachment',
          id: a.attachment_id,
        });
      }
      const storedPath =
        attachment.kind === 'file' && attachment.file_path !== null
          ? resolveServerStoredAttachmentPath(ndb, attachment.file_path)
          : null;
      const requestedName = a.file_name === undefined ? null : basenameAny(a.file_name);
      if (requestedName !== null && (requestedName === '' || requestedName === '.' || requestedName === '..')) {
        throw new EtnError(
          'VALIDATION_ERROR',
          'file_name must contain a base name, not a directory.',
          { field: 'file_name' },
        );
      }
      const fileName =
        requestedName ?? (storedPath === null ? `attachment-${attachment.id}` : path.basename(storedPath));
      const layer = resolveRuntimeLayer(rt, a.network_id);
      // Предусловия (вложение видно в слое ключа, вид `file`, серверная копия,
      // read-only ключ, лимит 50 токенов) проверяет ЯДРО; отказы пробрасываются
      // как есть (FORBIDDEN/read_only_key, NOT_FOUND/no_file, RATE_LIMITED).
      const issued = issueAttachmentToken(
        { systemDb: rt.deps.systemDb, dataDir: rt.deps.dataDir, logger: rt.deps.logger },
        {
          action: 'download',
          networkId: a.network_id,
          userId: rt.deps.auth.userId,
          keyId: rt.deps.auth.keyId,
          layerId: layer.id,
          attachmentId: a.attachment_id,
        },
      );
      const url = `${baseUrl}/api/v1/networks/${a.network_id}/attachments/${a.attachment_id}/raw`;
      const size =
        attachment.file_size ?? (storedPath === null ? null : statSync(storedPath).size);
      // Точная форма команды карточки: токен в `Authorization`, файл — `-o`.
      const command =
        `curl -sS --fail -H ${shellQuote(`Authorization: Bearer ${issued.token}`)} ` +
        `-o ${shellQuote(fileName)} ${shellQuote(url)}`;
      return {
        command,
        method: 'GET' as const,
        url,
        headers: { Authorization: `Bearer ${issued.token}` },
        expires_at: issued.expiresAt,
        uses_left: issued.usesLeft,
        file: { name: fileName, mime_type: attachment.mime_type, size },
        hint: DOWNLOAD_HINT,
      };
    });
  },
  'attachments.upload': (rt, p) => {
    const a = p as unknown as z.infer<typeof AttachmentsUpload.schema>;
    return runTool(() => {
      // Ввод проверяется ДО выпуска токена и сборки команды: инъекция в
      // `mime_type` и управляющие символы отказ получают здесь (сценарий
      // `c794dcca`), токен не тратится.
      if (a.mime_type !== undefined) assertStrictMimeType(a.mime_type);
      if (a.local_file !== undefined) assertNoControlChars('local_file', a.local_file);
      if (a.title !== undefined) assertNoControlChars('title', a.title);
      if (a.description !== undefined) assertNoControlChars('description', a.description);
      const baseUrl = resolvePublicBaseUrl({ config: { publicBaseUrl: rt.deps.publicBaseUrl } });
      const layer = resolveRuntimeLayer(rt, a.network_id);
      // Read-only ключ отвергает ЯДРО (`FORBIDDEN`, `details.reason =
      // read_only_key`), поэтому `requireWritable` здесь не вызывается: иначе
      // отказ потерял бы причину.
      const issued = issueAttachmentToken(
        { systemDb: rt.deps.systemDb, dataDir: rt.deps.dataDir, logger: rt.deps.logger },
        {
          action: 'upload',
          networkId: a.network_id,
          userId: rt.deps.auth.userId,
          keyId: rt.deps.auth.keyId,
          layerId: layer.id,
          ownerType: a.owner_type,
          ownerId: a.owner_id,
        },
      );
      const url =
        `${baseUrl}/api/v1/networks/${a.network_id}/${OWNER_PATH_SEGMENT[a.owner_type]}/` +
        `${a.owner_id}/attachments`;
      // Внутри формы путь — в двойных кавычках curl: `\` → `\\`, `"` → `\"`;
      // вся форма — в одинарных кавычках POSIX.
      const localPath = a.local_file ?? '<LOCAL_FILE>';
      const escapedPath = localPath.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      const form = `file=@"${escapedPath}"${a.mime_type === undefined ? '' : `;type=${a.mime_type}`}`;
      const parts = [
        'curl -sS --fail',
        `-H ${shellQuote(`Authorization: Bearer ${issued.token}`)}`,
        `-F ${shellQuote(form)}`,
      ];
      if (a.title !== undefined) parts.push(`--form-string ${shellQuote(`title=${a.title}`)}`);
      if (a.description !== undefined) {
        parts.push(`--form-string ${shellQuote(`description=${a.description}`)}`);
      }
      parts.push(shellQuote(url));
      return {
        command: parts.join(' '),
        method: 'POST' as const,
        url,
        headers: { Authorization: `Bearer ${issued.token}` },
        expires_at: issued.expiresAt,
        uses_left: issued.usesLeft,
        target: { owner_type: a.owner_type, owner_id: a.owner_id },
        hint:
          a.local_file === undefined
            ? `${UPLOAD_HINT} ${LOCAL_FILE_PLACEHOLDER_HINT}`
            : UPLOAD_HINT,
      };
    });
  },
  'attachments.copy': (rt, p, extra) => {
    const a = p as unknown as z.infer<typeof AttachmentsCopy.schema>;
    return runWriteTool(rt, a.network_id, () => {
      requireWritable(rt);
      requireWriteBudget(rt);
      const ndb = openMemberNetwork(rt, a.network_id);
      const fx = mcpWriteFx(rt, a.network_id, extra.requestId);
      runWrite(ndb, fx, () => {
        const copied = copyAttachment(
          ndb,
          a.attachment_id,
          { target_owner_type: a.target_owner_type, target_owner_ids: a.target_owner_ids },
          rt.deps.auth.userId,
        );
        // Муль-владение: копия добавляет владельцев той же строке — новое
        // владение меняет вложение, строка журнала `updated` (51a1f579,
        // требование b0c7a57c). Без новых владельцев изменения нет, журнал молчит.
        const snapshot = copied.added.length > 0 ? getAttachment(ndb, a.attachment_id) : null;
        return {
          result: copied,
          // Нет новых строк-копий (муль-владение): на каждое добавленное
          // владение — `attachment.owner.added` (операция 45903e1d).
          events: copied.added.map((ref) => ({
            type: 'attachment.owner.added' as const,
            data: {
              attachment_id: a.attachment_id,
              owner_type: ref.owner_type,
              owner_id: ref.owner_id,
            },
          })),
          ...(snapshot === null
            ? {}
            : {
                activity: [
                  { kind: 'attachment' as const, action: 'updated' as const, attachment: snapshot },
                ],
              }),
          audit: {
            action: 'etn.attachments.copy',
            targetType: 'attachment',
            targetId: a.attachment_id,
            details: a,
          },
        };
      });
      // Строки не создаются — результат пуст (владельцы не сущности мутации).
      return [] satisfies McpMutationResult[];
    });
  },
  'attachments.search': (rt, p) => {
    const a = p as unknown as z.infer<typeof AttachmentsSearch.schema>;
    return runTool(() => {
      const ndb = openMemberNetwork(rt, a.network_id);
      // `ast` XOR плоские фильтры (задача 5a007bed) — разбирает домен.
      const query = parseAttachmentSearchQuery({ ...a }, '');
      // Контекст профиля «вложения»: время не несётся (withTime=false), нужен
      // пользователь для под-выборки мыслей-владельцев.
      const tokenCtx = mcpTokenContext(rt, a.network_id, 'attachments');
      const { items, total, warnings } = searchAttachments(ndb, query, {
        userId: tokenCtx.userId,
      });
      // 0.15.1 (ошибка b23a7104): ответ — конверт REST (`data` + `meta`), а не
      // голый массив: в `meta` помещается `warnings` ядра отбора той же
      // семантики, что у хроники и `etn.views.run` («пусто — поля нет»).
      // 0.17.2 (задача df30be9e): `data` — проекция без серверного
      // `file_path` (его не отдаёт и `attachments.list`): путь — деталь ФС
      // сервера, агенту он не нужен; `downloadable` заменяет его.
      return {
        data: items.map((item) => projectAttachmentForMcp(ndb, item)),
        meta: {
          total,
          offset: query.offset ?? 0,
          limit: query.limit ?? 50,
          ...(warnings !== undefined && warnings.length > 0 ? { warnings } : {}),
        },
      };
    });
  },
  'attachments.usage': (rt, p) => {
    const a = p as unknown as z.infer<typeof AttachmentsUsage.schema>;
    return runTool(() => {
      const ndb = openMemberNetwork(rt, a.network_id);
      return listAttachmentUsage(ndb, a.attachment_id);
    });
  },
  'attachments.update': (rt, p, extra) => {
    const a = p as unknown as z.infer<typeof AttachmentsUpdate.schema>;
    return runWriteTool(rt, a.network_id, () => {
      requireWritable(rt);
      requireWriteBudget(rt);
      const ndb = openMemberNetwork(rt, a.network_id);
      const fx = mcpWriteFx(rt, a.network_id, extra.requestId);
      // 0.12.1 (задача 478f8c1f): только метаданные, владелец не меняется.
      const changes: {
        title?: string | null;
        description?: string | null;
        icon?: string | null;
      } = {};
      if (a.title !== undefined) changes.title = a.title;
      if (a.description !== undefined) changes.description = a.description;
      if (a.icon !== undefined) changes.icon = a.icon;
      const attachment = runWrite(ndb, fx, () => {
        const updated = updateAttachment(ndb, a.attachment_id, changes, rt.deps.auth.userId);
        return {
          result: updated,
          events: [{ type: 'attachment.updated', data: { id: updated.id, changes } }],
          activity: [{ kind: 'attachment', action: 'updated', attachment: updated }],
          audit: {
            action: 'etn.attachments.update',
            targetType: 'attachment',
            targetId: updated.id,
            details: a,
          },
        };
      });
      return { id: attachment.id, version: 0, request_id: String(extra.requestId) } satisfies McpMutationResult;
    });
  },
  'attachments.removeOwner': (rt, p, extra) => {
    const a = p as unknown as z.infer<typeof AttachmentsRemoveOwner.schema>;
    return runWriteTool(rt, a.network_id, () => {
      requireWritable(rt);
      requireWriteBudget(rt);
      const ndb = openMemberNetwork(rt, a.network_id);
      const fx = mcpWriteFx(rt, a.network_id, extra.requestId);
      const removed = runWrite(ndb, fx, () => {
        // Снимок до снятия: при уходе последнего владельца вложение удаляется,
        // и строка журнала обязана сохранить его заголовок (51a1f579).
        const before = getAttachment(ndb, a.attachment_id);
        const result = removeOwner(
          ndb,
          a.attachment_id,
          a.owner_type,
          a.owner_id,
          false,
          rt.deps.auth.userId,
        );
        // В слое `attachment_deleted` остаётся false (файл общий, не
        // удаляется — ADR 9f90b010), но надгробие строки вложения прячет
        // его из `attachments_v`: факт удаления определяем по видимости
        // (ошибка 82ca4d12).
        const attachmentRemoved =
          result.attachment_deleted || getAttachment(ndb, a.attachment_id) === null;
        return {
          result,
          // Снятие владения — `attachment.owner.removed` (операция 4924d61e);
          // уход последнего владельца (в том числе надгробие в слое)
          // дополнительно удаляет вложение — `attachment.deleted`
          // (0.12.1, задача f77382ba).
          events: [
            {
              type: 'attachment.owner.removed' as const,
              data: {
                attachment_id: a.attachment_id,
                owner_type: a.owner_type,
                owner_id: a.owner_id,
              },
            },
            ...(attachmentRemoved
              ? ([{ type: 'attachment.deleted' as const, data: { id: a.attachment_id } }] as const)
              : []),
          ],
          // Снятие владения — изменение вложения (51a1f579, требование
          // b0c7a57c): `updated`; уход последнего живого владельца удаляет
          // вложение (в слое — надгробие) — `deleted` со снимком до удаления.
          ...(before === null
            ? {}
            : {
                activity: [
                  {
                    kind: 'attachment' as const,
                    action: attachmentRemoved ? ('deleted' as const) : ('updated' as const),
                    attachment: before,
                  },
                ],
              }),
          audit: {
            action: 'etn.attachments.removeOwner',
            targetType: 'attachment',
            targetId: a.attachment_id,
            details: a,
          },
        };
      });
      return { ...removed, request_id: String(extra.requestId) };
    });
  },

  // ---- activity ------------------------------------------------------------
  'activity.rollup': (rt, p, extra) => {
    const a = p as unknown as z.infer<typeof ActivityRollup.schema>;
    return runWriteTool(rt, a.network_id, () => {
      requireWritable(rt);
      requireWriteBudget(rt);
      const ndb = openMemberNetwork(rt, a.network_id);
      const fx = mcpWriteFx(rt, a.network_id, extra.requestId);
      const result = runWrite(ndb, fx, () => {
        const rolled = rollupActivity(ndb, a.network_id, a.until_ms);
        return {
          result: rolled,
          audit: {
            action: 'etn.activity.rollup',
            targetType: 'network',
            targetId: a.network_id,
            details: { until_ms: a.until_ms, removed: rolled.removed, kept: rolled.kept },
          },
        };
      });
      return { ...result, request_id: String(extra.requestId) };
    });
  },
  'activity.truncate': (rt, p, extra) => {
    const a = p as unknown as z.infer<typeof ActivityTruncate.schema>;
    return runWriteTool(rt, a.network_id, () => {
      requireWritable(rt);
      requireWriteBudget(rt);
      const ndb = openMemberNetwork(rt, a.network_id);
      const fx = mcpWriteFx(rt, a.network_id, extra.requestId);
      const result = runWrite(ndb, fx, () => {
        const truncated = truncateActivity(ndb, a.network_id, a.until_ms);
        return {
          result: truncated,
          audit: {
            action: 'etn.activity.truncate',
            targetType: 'network',
            targetId: a.network_id,
            details: { until_ms: a.until_ms, removed: truncated.removed },
          },
        };
      });
      return { ...result, request_id: String(extra.requestId) };
    });
  },

  // ---- layers --------------------------------------------------------------
  'layers.create': (rt, p, extra) => {
    const a = p as unknown as z.infer<typeof LayersCreate.schema>;
    return runWriteTool(rt, a.network_id, () => {
      requireWritable(rt);
      requireWriteBudget(rt);
      const ndb = openMemberNetworkBase(rt, a.network_id);
      const sessionLayer = resolveRuntimeLayer(rt, a.network_id);
      const parent = a.parent_id ?? sessionLayer.id;
      const fx = mcpWriteFx(rt, a.network_id, extra.requestId);
      const layer = runWrite(ndb, fx, () => {
        const created = createLayer(ndb, {
          parentId: parent,
          title: a.title,
          comment: a.comment ?? null,
          gitBranch: a.git_branch ?? null,
          createdBy: rt.deps.auth.userId,
        });
        return {
          result: created,
          activity: [{ kind: 'layer', action: 'created', layer: created }],
          audit: {
            action: 'etn.layers.create',
            targetType: 'layer',
            targetId: created.id,
            details: { title: a.title, parent_id: parent },
          },
        };
      });
      return { ...layer, current: layer.id === sessionLayer.id, request_id: String(extra.requestId) };
    });
  },
  'layers.update': (rt, p, extra) => {
    const a = p as unknown as z.infer<typeof LayersUpdate.schema>;
    return runWriteTool(rt, a.network_id, () => {
      requireWritable(rt);
      requireWriteBudget(rt);
      if (a.title === undefined && a.comment === undefined) {
        throw new EtnError('VALIDATION_ERROR', "nothing to change: provide title and/or comment.", {
          fields: ['title', 'comment'],
        });
      }
      const ndb = openMemberNetworkBase(rt, a.network_id);
      const sessionLayer = resolveRuntimeLayer(rt, a.network_id);
      const fx = mcpWriteFx(rt, a.network_id, extra.requestId);
      const layer = runWrite(ndb, fx, () => {
        const updated = updateLayer(
          ndb,
          a.layer_id,
          {
            ...(a.title !== undefined ? { title: a.title } : {}),
            ...(a.comment !== undefined ? { comment: a.comment } : {}),
          },
          a.expected_version,
          rt.deps.auth.userId,
        );
        return {
          result: updated,
          activity: [{ kind: 'layer', action: 'updated', layer: updated }],
          audit: {
            action: 'etn.layers.update',
            targetType: 'layer',
            targetId: updated.id,
            details: { title: a.title, comment: a.comment },
          },
        };
      });
      return { ...layer, current: layer.id === sessionLayer.id, request_id: String(extra.requestId) };
    });
  },
  'layers.delete': (rt, p, extra) => {
    const a = p as unknown as z.infer<typeof LayersDelete.schema>;
    return runWriteTool(rt, a.network_id, () => {
      requireWritable(rt);
      requireWriteBudget(rt);
      const ndb = openMemberNetworkBase(rt, a.network_id);
      const parentRow = getLayerSnapshot(ndb, a.layer_id);
      const subtreeIds = layerSubtreeIds(ndb, a.layer_id);
      for (const id of subtreeIds) {
        if (id !== BASE_LAYER_ID) closeNetworkDb(a.network_id, id);
      }
      const switchedAtSeq = rt.deps.systemDb.getMaxEventSeq(a.network_id) ?? 0;
      const fx = {
        ...mcpWriteFx(rt, a.network_id, extra.requestId),
        layerId: parentRow?.parent_id ?? BASE_LAYER_ID,
      };
      const result = runWrite(ndb, fx, () => {
        const res = deleteLayerWithEvents(ndb, a.layer_id, a.cascade, switchedAtSeq);
        const activity: WriteActivityEntry[] = [
          ...(parentRow === null
            ? []
            : [
                {
                  kind: 'layer' as const,
                  action: 'deleted' as const,
                  layer: { id: a.layer_id, title: parentRow.title },
                },
              ]),
          // Авто-очистка корзины (deleted-строки жертв, включая
          // attachment/deleted — ошибка c997ddc7). Жертвы удалены
          // физически из основы, поэтому записи идут в основу, а не в слой
          // перепривязки (`parentRow?.parent_id`): иначе DELETE родителя
          // вычищает их из журнала по layer_id ∈ subtree.
          ...res.purge_activity.map((entry) => ({ ...entry, layerId: BASE_LAYER_ID })),
        ];
        return {
          result: res,
          events: [
            ...res.deleted_thought_ids.map((id) => ({ type: 'thought.deleted' as const, data: { id } })),
            ...res.deleted_link_ids.map((id) => ({ type: 'link.deleted' as const, data: { id } })),
          ],
          ...(activity.length === 0 ? {} : { activity }),
          audit: {
            action: 'etn.layers.delete',
            targetType: 'layer',
            targetId: a.layer_id,
            details: { cascade: a.cascade, deleted: res.deleted },
          },
        };
      });
      return {
        deleted: result.deleted,
        purged: result.purged,
        skipped: result.skipped,
        request_id: String(extra.requestId),
      };
    });
  },
  'layers.diff': (rt, p) => {
    const a = p as unknown as z.infer<typeof LayersDiff.schema>;
    return runTool(() => {
      const ndb = openMemberNetworkBase(rt, a.network_id);
      const { layer, target } = resolveDiffTarget(ndb, a.layer_id);
      const layerNdb = openNetworkDb(rt.deps.dataDir, a.network_id, rt.deps.logger, layer.id);
      const targetNdb = openNetworkDb(rt.deps.dataDir, a.network_id, rt.deps.logger, target.id);
      // Всегда постранично: вызов без параметров отдаёт первую страницу с
      // дефолтным лимитом + counts по всем секциям (задача ddb67ddc).
      return structuralLayerDiffPage(layerNdb, targetNdb, layer, target, {
        sections: a.sections,
        limit: a.limit,
        cursor: a.cursor,
      });
    });
  },
  'layers.diff_doc': (rt, p) => {
    const a = p as unknown as z.infer<typeof LayersDiffDoc.schema>;
    return runTool(() => {
      const ndb = openMemberNetworkBase(rt, a.network_id);
      const { layer, target } = resolveDiffTarget(ndb, a.layer_id);
      const layerNdb = openNetworkDb(rt.deps.dataDir, a.network_id, rt.deps.logger, layer.id);
      const targetNdb = openNetworkDb(rt.deps.dataDir, a.network_id, rt.deps.logger, target.id);
      return layerDiffDoc(layerNdb, targetNdb, layer, target);
    });
  },
  'layers.merge': (rt, p, extra) => {
    const a = p as unknown as z.infer<typeof LayersMerge.schema>;
    return runWriteTool(rt, a.network_id, () => {
      requireWritable(rt);
      requireWriteBudget(rt);
      const ndb = openMemberNetworkBase(rt, a.network_id);
      // Записи журнала авто-очистки корзины пишутся в слой основы (ошибка
      // c997ddc7), авто-свёртка слоя остаётся с layer_id = NULL.
      const fx = { ...mcpWriteFx(rt, a.network_id, extra.requestId), layerId: BASE_LAYER_ID };
      // Задача f5c363a3: слияние одной мысли — сервер собирает замкнутое
      // подмножество её строк, `tables` не участвует.
      if (a.thought_id !== undefined) {
        const result = runWrite(ndb, fx, () => {
          const merged = mergeLayerThought(
            ndb,
            a.layer_id,
            a.thought_id as string,
            a.mode ?? 'overwrite',
            rt.deps.auth.userId,
          );
          const report: LayerMergeReport = {
            applied: merged.applied,
            skipped: merged.skipped,
            reorder_collapsed: merged.reorder_collapsed,
            reserve_layer_id: merged.reserve_layer_id,
            purged: merged.purged,
            activity_rollup: merged.activity_rollup,
            thought_merge: merged.thought_merge,
          };
          return {
            result: merged,
            events: [
              {
                type: 'layer.merged',
                data: { ...report, layer: merged.merged_layer, target_layer: merged.target_layer },
                options: { layerId: merged.target_layer.id },
              },
              ...merged.deleted_thought_ids.map((id) => ({ type: 'thought.deleted' as const, data: { id } })),
              ...merged.deleted_link_ids.map((id) => ({ type: 'link.deleted' as const, data: { id } })),
            ],
            ...(merged.purge_activity.length === 0
              ? {}
              : { activity: merged.purge_activity }),
            audit: {
              action: 'etn.layers.merge',
              targetType: 'layer',
              targetId: a.layer_id,
              details: { thought_id: a.thought_id, mode: a.mode ?? 'overwrite', applied: report.applied },
            },
          };
        });
        return {
          applied: result.applied,
          skipped: result.skipped,
          reorder_collapsed: result.reorder_collapsed,
          reserve_layer_id: result.reserve_layer_id,
          purged: result.purged,
          activity_rollup: result.activity_rollup,
          thought_merge: result.thought_merge,
          request_id: String(extra.requestId),
        };
      }
      let selection: MergeSelection | undefined;
      if (a.tables !== undefined) {
        selection = {};
        for (const [table, ids] of Object.entries(a.tables)) {
          if (!(BRANCHABLE_TABLES as readonly string[]).includes(table)) {
            throw new EtnError('VALIDATION_ERROR', `unknown branchable table "${table}".`, {
              field: 'tables',
              table,
              allowed: BRANCHABLE_TABLES,
            });
          }
          selection[table as BranchableTable] = ids;
        }
      }
      const result = runWrite(ndb, fx, () => {
        const merged = mergeLayer(ndb, a.layer_id, selection, rt.deps.auth.userId);
        const report: LayerMergeReport = {
          applied: merged.applied,
          skipped: merged.skipped,
          reorder_collapsed: merged.reorder_collapsed,
          reserve_layer_id: merged.reserve_layer_id,
          purged: merged.purged,
          activity_rollup: merged.activity_rollup,
        };
        return {
          result: merged,
          events: [
            {
              type: 'layer.merged',
              data: {
                ...report,
                layer: merged.merged_layer,
                target_layer: merged.target_layer,
              },
              options: { layerId: merged.target_layer.id },
            },
            ...merged.deleted_thought_ids.map((id) => ({ type: 'thought.deleted' as const, data: { id } })),
            ...merged.deleted_link_ids.map((id) => ({ type: 'link.deleted' as const, data: { id } })),
          ],
          ...(merged.purge_activity.length === 0
            ? {}
            : { activity: merged.purge_activity }),
          audit: {
            action: 'etn.layers.merge',
            targetType: 'layer',
            targetId: a.layer_id,
            details: { tables: a.tables, applied: report.applied },
          },
        };
      });
      return {
        applied: result.applied,
        skipped: result.skipped,
        reorder_collapsed: result.reorder_collapsed,
        reserve_layer_id: result.reserve_layer_id,
        purged: result.purged,
        activity_rollup: result.activity_rollup,
        request_id: String(extra.requestId),
      };
    });
  },
  'layers.conflicts': (rt, p) => {
    const a = p as unknown as z.infer<typeof LayersConflicts.schema>;
    return runTool(() => {
      const ndb = openMemberNetworkBase(rt, a.network_id);
      const preview = listPendingMergeConflicts(ndb, a.layer_id);
      return {
        layer: preview.layer,
        target_layer: preview.target_layer,
        overridden: preview.overridden,
        conflicts: preview.conflicts,
      };
    });
  },
  'layers.reset_override': (rt, p, extra) => {
    const a = p as unknown as z.infer<typeof LayersResetOverride.schema>;
    return runWriteTool(rt, a.network_id, () => {
      requireWritable(rt);
      requireWriteBudget(rt);
      // Та же валидация имён ветвимых таблиц, что и у слияния (§8.1): иначе
      // опечатка в имени таблицы молча не попала бы в набор.
      const selection: MergeSelection = {};
      for (const [table, ids] of Object.entries(a.tables)) {
        if (!(BRANCHABLE_TABLES as readonly string[]).includes(table)) {
          throw new EtnError('VALIDATION_ERROR', `unknown branchable table "${table}".`, {
            field: 'tables',
            table,
            allowed: BRANCHABLE_TABLES,
          });
        }
        selection[table as BranchableTable] = ids;
      }
      const ndb = openMemberNetworkBase(rt, a.network_id);
      // Сброс меняет состояние слоя — журнал и слой события приписываем ему.
      const fx = {
        ...mcpWriteFx(rt, a.network_id, extra.requestId),
        layerId: a.layer_id,
      };
      const result = runWrite(ndb, fx, () => {
        const reset = resetLayerOverride(ndb, a.layer_id, selection);
        return {
          result: reset,
          activity: [{ kind: 'layer' as const, action: 'updated' as const, layer: reset.layer }],
          audit: {
            action: 'etn.layers.reset_override',
            targetType: 'layer',
            targetId: a.layer_id,
            details: {
              tables: a.tables,
              reset: reset.reset.length,
              unchanged: reset.unchanged.length,
            },
          },
        };
      });
      return {
        layer: result.layer,
        target_layer: result.target_layer,
        reset: result.reset,
        unchanged: result.unchanged,
        request_id: String(extra.requestId),
      };
    });
  },
  'layers.discard': (rt, p, extra) => {
    const a = p as unknown as z.infer<typeof LayersDiscard.schema>;
    return runWriteTool(rt, a.network_id, () => {
      requireWritable(rt);
      requireWriteBudget(rt);
      const ndb = openMemberNetworkBase(rt, a.network_id);
      // Строки удаляются из слоя — журнал и слой события приписываем ему.
      const fx = { ...mcpWriteFx(rt, a.network_id, extra.requestId), layerId: a.layer_id };
      const result = runWrite(ndb, fx, () => {
        const report = discardLayerThought(ndb, a.layer_id, a.thought_id);
        const empty: LayerMergeReport = {
          applied: {},
          skipped: [],
          reorder_collapsed: [],
          reserve_layer_id: null,
          purged: 0,
          activity_rollup: { groups: 0, removed: 0 },
        };
        return {
          result: report,
          events: [
            {
              type: 'layer.merged',
              data: { ...empty, layer: report.layer, target_layer: report.target_layer },
              options: { layerId: report.layer.id },
            },
          ],
          // Журнал: слой обновлён + deleted для сущностей, физически убранных
          // отказом: мысль, её связи, комментарии и вложения (ошибки ef36e23a,
          // 0f3600f7; требование b0c7a57c).
          activity: [
            { kind: 'layer' as const, action: 'updated' as const, layer: report.layer },
            ...report.deleted_thoughts.map((thought) => ({
              kind: 'thought' as const,
              action: 'deleted' as const,
              thought,
            })),
            ...report.deleted_links.map((link) => ({
              kind: 'link' as const,
              action: 'deleted' as const,
              link,
            })),
            ...report.deleted_comments.map((comment) => ({
              kind: 'comment' as const,
              action: 'deleted' as const,
              comment,
            })),
            ...deletedAttachmentActivityEntries(report.deleted_attachments),
          ],
          audit: {
            action: 'etn.layers.discard',
            targetType: 'layer',
            targetId: a.layer_id,
            details: { thought_id: a.thought_id, total: report.total },
          },
        };
      });
      // Служебный список снимков (`deleted_attachments`) в ответ не входит.
      return {
        layer: result.layer,
        target_layer: result.target_layer,
        thought_id: result.thought_id,
        discarded: result.discarded,
        total: result.total,
        request_id: String(extra.requestId),
      };
    });
  },

  // ---- thoughts ------------------------------------------------------------
  'thoughts.path': (rt, p) => {
    const a = p as unknown as z.infer<typeof ThoughtsPath.schema>;
    return runTool(async () => {
      const ndb = openMemberNetwork(rt, a.network_id);
      // 0.14.1 (ошибка 35c8f16e, правило аналогов): MCP-путь тоже валидирует
      // `link_filter` строго — присутствующий пустой фильтр не означает «без
      // фильтра» (`parseLinkTypeFilterValue`, паритет с neighbors/query/subgraph).
      const linkFilter = parseLinkTypeFilterValue(a.link_filter);
      const path = findPath(ndb, a.from_id, a.to_id, a.max_depth ?? TRAVERSAL_DEFAULTS.MAX_DEPTH, linkFilter);
      const thoughts =
        path === null
          ? undefined
          : projectThoughtRows(
              (await resolveThoughtRefsAsync(ndb, path)).map((t) => withSanitizedIcon(t)),
            );
      return {
        from_id: a.from_id,
        to_id: a.to_id,
        path,
        ...(thoughts === undefined
          ? {}
          : {
              thoughts,
              thought_types: thoughtTypeCatalog(ndb, thoughts.map((t) => t.type_id)),
            }),
      };
    });
  },
  'thoughts.mentions': (rt, p) => {
    const a = p as unknown as z.infer<typeof ThoughtsMentions.schema>;
    return runTool(() => {
      const ndb = openMemberNetwork(rt, a.network_id);
      return findMentions(ndb, a.thought_id);
    });
  },
  'thoughts.backlinks': (rt, p) => {
    const a = p as unknown as z.infer<typeof ThoughtsBacklinks.schema>;
    return runTool(() => {
      const ndb = openMemberNetwork(rt, a.network_id);
      return findBacklinks(ndb, a.thought_id);
    });
  },
  'thoughts.mentions_scan': (rt, p, extra) => {
    const a = p as unknown as z.infer<typeof ThoughtsMentionsScan.schema>;
    if (a.create_links === true) {
      return runWriteTool(rt, a.network_id, () => {
        requireWritable(rt);
        requireWriteBudget(rt);
        const ndb = openMemberNetwork(rt, a.network_id);
        const fx = mcpWriteFx(rt, a.network_id, extra.requestId);
        const result = runWrite(ndb, fx, () => {
          const scanned = executeMentionsScan(ndb, a, rt.deps.auth.userId);
          return {
            result: scanned,
            audit: {
              action: 'etn.thoughts.mentions_scan',
              targetType: 'network',
              targetId: a.network_id,
              details: { matches: scanned.matches.length, links_created: scanned.links_created },
            },
          };
        });
        return { matches: result.matches, links_created: result.links_created, request_id: String(extra.requestId) };
      });
    }
    return runTool(() => {
      const ndb = openMemberNetwork(rt, a.network_id);
      const result = executeMentionsScan(ndb, a, rt.deps.auth.userId);
      return { matches: result.matches, links_created: result.links_created, request_id: String(extra.requestId) };
    });
  },
  'thoughts.copy_subtree': (rt, p, extra) => {
    const a = p as unknown as z.infer<typeof ThoughtsCopySubtree.schema>;
    return runWriteTool(rt, a.target_network_id, () => {
      requireWritable(rt);
      requireWriteBudget(rt);
      // Сеть-ИСТОЧНИК проверяется до открытия: `openNetworkDb` создаёт
      // каталог и `data.db`, поэтому неизвестный/недоступный id оставлял в
      // каталоге данных фантомную сеть (ошибка 6613839f). Тот же guard, что у
      // сети-получателя (`openMemberNetwork`) и корневой проверки 2c3a42cd.
      assertNetworkAccess(rt, a.source_network_id);
      const sourceNdb = openNetworkDb(rt.deps.dataDir, a.source_network_id);
      const targetNdb = openMemberNetwork(rt, a.target_network_id);
      const fx = mcpWriteFx(rt, a.target_network_id, extra.requestId);
      const parentId = a.target_parent_thought_id ?? '';
      // Межсетевое копирование: файлы вложений (мыслей и связей) физически
      // переносятся в сеть-получатель. Планировщик создаётся ЗДЕСЬ и
      // коммитится ПОСЛЕ фиксации `runWrite` — иначе при откате внешней
      // транзакции в каталоге целевой сети остался бы файл-сирота, хотя строки
      // БД откатились (регресс b83a7d89). Внутри сети файл шарится как есть.
      const fileCopier =
        a.source_network_id !== a.target_network_id
          ? new AttachmentFileCopier(
              targetNdb,
              path.join(path.dirname(sourceNdb.dbPath), 'attachments'),
              (message, details) => rt.deps.logger.warn({ ...details }, message),
            )
          : null;
      const summary = runWrite(targetNdb, fx, () => {
        const copied = copySubtreeFn({
          source_ndb: sourceNdb,
          target_ndb: targetNdb,
          root_thought_ids: a.root_thought_ids,
          max_depth: a.max_depth ?? 5,
          include: a.include ?? ['thought', 'links', 'properties', 'comments', 'attachments'],
          duplicate_policy: a.duplicate_policy ?? 'fail',
          target_parent_thought_id: parentId,
          actor_user_id: rt.deps.auth.userId,
          fileCopier,
          // Кросс-сетевой контекст для значений `cross_network_ref` (ошибка
          // 24d1293a, требование 717ca2cb): значение переносится как есть —
          // живой резолв цели в чужой сети и снапшот имени; без него
          // не перенесённые значения вернулись бы в `warnings` сводки.
          crossNetworkAccess: mcpCrossNetworkAccess(rt, a.target_network_id),
        });
        const events: AnyWriteEvent[] = [];
        const activity: WriteActivityEntry[] = [];
        // События/журнал — строго по РЕАЛЬНО созданным сущностям (ошибка
        // 0a30c5e4): `thought_id_map`/`link_id_map` включают при `reuse` и
        // переиспользованные id, по ним события «создания» были бы ложными.
        for (const newId of copied.created_thought_ids) {
          const thought = getThoughtOrThrow(targetNdb, newId);
          events.push({ type: 'thought.created', data: { thought } });
          activity.push({ kind: 'thought', action: 'created', thought });
        }
        for (const newId of copied.created_link_ids) {
          const link = getLink(targetNdb, newId);
          if (link !== null) {
            events.push({ type: 'link.created', data: { link } });
            activity.push({ kind: 'link', action: 'created', link });
          }
        }
        // Вложения, созданные копированием (включая докопированные при reuse):
        // `attachment.created` и строка журнала `created` (ошибка 497b4bb0).
        for (const newId of copied.created_attachment_ids) {
          const attachment = getAttachment(targetNdb, newId);
          if (attachment !== null) {
            events.push({ type: 'attachment.created', data: { attachment } });
            activity.push({ kind: 'attachment', action: 'created', attachment });
          }
        }
        return {
          result: copied,
          events,
          activity,
          audit: {
            action: 'etn.thoughts.copy_subtree',
            targetType: 'network',
            targetId: a.target_network_id,
            details: {
              thoughts_created: copied.thoughts_created,
              thoughts_reused: copied.thoughts_reused,
              thoughts_skipped: copied.thoughts_skipped,
              links_created: copied.links_created,
            },
          },
        };
      });
      // Файлы вложений — только после успешного коммита внешней транзакции.
      fileCopier?.commit();
      const layer = resolveRuntimeLayer(rt, a.target_network_id);
      const includeRemap = a.id_remap !== false;
      return {
        thoughts_created: summary.thoughts_created,
        thoughts_reused: summary.thoughts_reused,
        thoughts_skipped: summary.thoughts_skipped,
        links_created: summary.links_created,
        ...(includeRemap ? { thought_id_map: summary.thought_id_map } : {}),
        ...(includeRemap ? { link_id_map: summary.link_id_map } : {}),
        conflicts: summary.conflicts,
        warnings: summary.warnings,
        layer: { id: layer.id, title: layer.title },
        request_id: String(extra.requestId),
      };
    });
  },
  'thoughts.delete': (rt, p, extra) => {
    const a = p as unknown as z.infer<typeof ThoughtsDelete.schema>;
    return runWriteTool(rt, a.network_id, () => {
      requireWritable(rt);
      requireWriteBudget(rt);
      const ndb = openMemberNetwork(rt, a.network_id);
      const fx = mcpWriteFx(rt, a.network_id, extra.requestId);
      runWrite(ndb, fx, () => {
        const existing = getThoughtOrThrow(ndb, a.thought_id);
        const deletedAttachments = deleteThought(
          ndb,
          a.thought_id,
          a.expected_version,
          rt.deps.auth.userId,
        );
        return {
          result: undefined,
          events: [{ type: 'thought.deleted', data: { id: a.thought_id } }],
          activity: [
            { kind: 'thought' as const, action: 'deleted' as const, thought: existing },
            ...deletedAttachments.map((attachment) => ({
              kind: 'attachment' as const,
              action: 'deleted' as const,
              attachment,
            })),
          ],
          audit: {
            action: 'etn.thoughts.delete',
            targetType: 'thought',
            targetId: a.thought_id,
            details: { expected_version: a.expected_version },
          },
        };
      });
      return { id: a.thought_id, version: 0, request_id: String(extra.requestId) } satisfies McpMutationResult;
    });
  },
  'thoughts.deletion_check': (rt, p) => {
    const a = p as unknown as z.infer<typeof ThoughtsDeletionCheck.schema>;
    return runTool(() => {
      const ndb = openMemberNetwork(rt, a.network_id);
      const result: Record<string, unknown> = {};
      for (const id of [...new Set(a.thought_ids)]) {
        result[id] = checkThoughtDeletion(ndb, id);
      }
      return result;
    });
  },
  'usage_clear': (rt, p, extra) => {
    const a = p as unknown as z.infer<typeof ThoughtsUsageClear.schema>;
    return runWriteTool(rt, a.network_id, () => {
      requireWritable(rt);
      requireWriteBudget(rt);
      const ndb = openMemberNetwork(rt, a.network_id);
      const fx = mcpWriteFx(rt, a.network_id, extra.requestId);
      const cleared = runWrite(ndb, fx, () => {
        getThoughtOrThrow(ndb, a.thought_id);
        const result = clearThoughtRefUsages(ndb, a.thought_id, rt.deps.auth.userId);
        return {
          result,
          audit: {
            action: 'etn.thoughts.usage_clear',
            targetType: 'thought',
            targetId: a.thought_id,
            details: { cleared: result },
          },
        };
      });
      return { cleared, request_id: String(extra.requestId) };
    });
  },
  'thoughts.trash': (rt, p, extra) => {
    const a = p as unknown as z.infer<typeof ThoughtsTrash.schema>;
    return runWriteTool(rt, a.network_id, () => {
      requireWritable(rt);
      requireWriteBudget(rt);
      const ndb = openMemberNetwork(rt, a.network_id);
      const fx = mcpWriteFx(rt, a.network_id, extra.requestId);
      const thought = runWrite(ndb, fx, () => {
        const updated = updateThought(
          ndb,
          a.thought_id,
          { marked_for_deletion: a.trashed },
          undefined,
          rt.deps.auth.userId,
        );
        return {
          result: updated,
          events: [
            {
              type: 'thought.updated',
              data: thoughtUpdatedData(updated, { marked_for_deletion: a.trashed }),
            },
          ],
          activity: [
            { kind: 'thought', action: a.trashed ? 'trashed' : 'restored', thought: updated },
          ],
          audit: {
            action: 'etn.thoughts.trash',
            targetType: 'thought',
            targetId: updated.id,
            details: { trashed: a.trashed },
          },
        };
      });
      return {
        id: thought.id,
        version: thought.version,
        request_id: String(extra.requestId),
      } satisfies McpMutationResult;
    });
  },
  'links.restore': (rt, p, extra) => {
    const a = p as unknown as z.infer<typeof LinksRestore.schema>;
    return runWriteTool(rt, a.network_id, () => {
      requireWritable(rt);
      requireWriteBudget(rt);
      const ndb = openMemberNetwork(rt, a.network_id);
      const fx = mcpWriteFx(rt, a.network_id, extra.requestId);
      const link = runWrite(ndb, fx, () => {
        const current = getLinkOrThrow(ndb, a.link_id);
        // Идемпотентность (0.17.2, аудит): живое ребро уже восстановлено —
        // no-op без инкремента версии, события, строки журнала и аудита
        // (как `properties.add` для живого ребра).
        if (!current.marked_for_deletion) return { result: current };
        const updated = updateLink(
          ndb,
          a.link_id,
          { marked_for_deletion: false },
          undefined,
          rt.deps.auth.userId,
        );
        return {
          result: updated,
          events: [
            {
              type: 'link.updated',
              data: linkUpdatedData(updated, { marked_for_deletion: false }),
            },
          ],
          activity: [{ kind: 'link', action: 'restored', link: updated }],
          audit: {
            action: 'etn.links.restore',
            targetType: 'link',
            targetId: updated.id,
            details: {},
          },
        };
      });
      return {
        id: link.id,
        version: link.version,
        request_id: String(extra.requestId),
      } satisfies McpMutationResult;
    });
  },
  'links.delete': (rt, p, extra) => {
    const a = p as unknown as z.infer<typeof LinksDelete.schema>;
    return runWriteTool(rt, a.network_id, () => {
      requireWritable(rt);
      requireWriteBudget(rt);
      const ndb = openMemberNetwork(rt, a.network_id);
      const fx = mcpWriteFx(rt, a.network_id, extra.requestId);
      const removal = runWrite<LinkDeleteOutcome>(ndb, fx, () => {
        // Умное удаление (0.14.1, ADR a967d865) — та же процедура, что у удаления
        // цели свойства-связи: основа и свежее ребро слоя физически
        // (`link.deleted`); ребро основы/предка при работе в слое — корзина
        // (`link.updated`), восстановление — `links.restore`. Физическое удаление
        // строки слоя под живой тенью дочернего слоя — 422 `blocking.layers`
        // (0.16.2, ошибка 97b64a69); живой дубль тройки в разных слоях снимается
        // целиком (0.16.2, ошибка 374c9776) — событие по каждой строке, а строки,
        // уже лежащие в корзине, живыми не считаются и повторно не помечаются.
        const removals = removeLinkTargets(ndb, a.link_id, rt.deps.auth.userId);
        const [removed] = removals;
        const audit = {
          action: 'etn.links.delete',
          targetType: 'link',
          targetId: a.link_id,
          details: { action: removed?.action ?? 'noop' },
        };
        // Идемпотентность (ошибка 7df2b3d1): ребра нет или оно уже в корзине —
        // no-op без события и без строки журнала.
        if (removed === undefined) {
          return { result: { link_id: a.link_id, action: 'noop' as const }, audit };
        }
        // Живой дубль тройки снимается целиком (ошибка 374c9776): каждая снятая
        // строка идёт своим событием и строкой журнала.
        const events: AnyWriteEvent[] = [];
        const activity: WriteActivityEntry[] = [];
        for (const removal of removals) {
          if (removal.action === 'deleted') {
            events.push({ type: 'link.deleted', data: { id: removal.link_id } });
            activity.push({ kind: 'link', action: 'deleted', link: removal.link });
            // Вложения удалённого ребра — отдельные строки журнала (c997ddc7).
            activity.push(...deletedAttachmentActivityEntries(removal.deleted_attachments));
            continue;
          }
          // Корзина слоя: строка уже помечена — событие и журнал показывают
          // итоговое состояние ребра, как у прочих пометок.
          const marked = getLink(ndb, removal.link_id);
          if (marked === null) continue;
          events.push({
            type: 'link.updated',
            data: linkUpdatedData(marked, { marked_for_deletion: true }),
          });
          activity.push({ kind: 'link', action: 'trashed', link: marked });
        }
        return {
          result: { link_id: removed.link_id, action: removed.action },
          ...(events.length === 0 ? {} : { events }),
          ...(activity.length === 0 ? {} : { activity }),
          audit,
        };
      });
      return {
        link_id: removal.link_id,
        action: removal.action,
        request_id: String(extra.requestId),
      };
    });
  },

  'links.invert': (rt, p, extra) => {
    const a = p as unknown as z.infer<typeof LinksInvert.schema>;
    // XOR адресов и запрет `expected_version` со списком — правила уровня
    // контракта: они не адресуют ребро, поэтому `details.link_id` здесь нет
    // (единственное исключение из общего правила, ревизия 14.12.2026).
    if ((a.link_id === undefined) === (a.link_ids === undefined)) {
      throw new EtnError('VALIDATION_ERROR', 'provide exactly one of link_id or link_ids', {
        field: a.link_id === undefined ? 'link_id' : 'link_ids',
      });
    }
    if (a.link_ids !== undefined && a.expected_version !== undefined) {
      throw new EtnError(
        'VALIDATION_ERROR',
        'expected_version is allowed only with a single link_id',
        { field: 'expected_version' },
      );
    }
    const ids = a.link_ids ?? [a.link_id!];
    const duplicates = [...new Set(ids.filter((id, index) => ids.indexOf(id) !== index))];
    if (duplicates.length > 0) {
      throw new EtnError('VALIDATION_ERROR', 'link_ids contains duplicate ids', {
        duplicate_ids: duplicates,
      });
    }
    return runWriteTool(rt, a.network_id, () => {
      requireWritable(rt);
      // Один write-бюджет на весь пакет и одна транзакция: ошибка любого
      // элемента откатывает все (требование 5628d7be).
      requireWriteBudget(rt);
      const ndb = openMemberNetwork(rt, a.network_id);
      const fx = mcpWriteFx(rt, a.network_id, extra.requestId);
      const items = runWrite<LinkInvertItem[]>(ndb, fx, () => {
        const events: AnyWriteEvent[] = [];
        const activity: WriteActivityEntry[] = [];
        const results: LinkInvertItem[] = [];
        for (const linkId of ids) {
          // Концы ДО операции: инверсия — обмен местами, а «другая сторона» —
          // сам смысл ребра (направление задаёт свойство-связь).
          const current = getLink(ndb, linkId);
          if (current === null) {
            throw new EtnError('NOT_FOUND', `link ${linkId} not found`, {
              entity: 'link',
              id: linkId,
              link_id: linkId,
            });
          }
          const deletedAttachments: DeletedAttachmentSnapshot[] = [];
          const updated = updateLink(
            ndb,
            linkId,
            { source_id: current.target_id, target_id: current.source_id },
            a.expected_version,
            rt.deps.auth.userId,
            deletedAttachments,
          );
          if (updated.id !== linkId) {
            // S14: в слое смена концов — надгробие + вставка, поэтому
            // подписчики видят delete + create, а не update строки, которую
            // уже не разрешат (паритет с REST `PATCH /links/{id}`).
            events.push({ type: 'link.deleted', data: { id: linkId } });
            events.push({ type: 'link.created', data: { link: updated } });
          } else {
            events.push({
              type: 'link.updated',
              data: linkUpdatedData(updated, {
                source_id: updated.source_id,
                target_id: updated.target_id,
              }),
            });
          }
          // Журнал — по строкам, как у REST-инверсии: новое состояние ребра
          // показано обновлением (старая строка уже мертва в этом слое).
          activity.push({ kind: 'link', action: 'updated', link: updated });
          activity.push(...deletedAttachmentActivityEntries(deletedAttachments));
          results.push({
            link_id: linkId,
            new_link_id: updated.id,
            source_id: updated.source_id,
            target_id: updated.target_id,
            version: updated.version,
            action: 'repointed',
          });
        }
        return {
          result: results,
          events,
          activity,
          // Один аудит на ВЫЗОВ; targetId — первый элемент пакета.
          audit: {
            action: 'etn.links.invert',
            targetType: 'link',
            targetId: ids[0]!,
            details: { link_ids: ids },
          },
        };
      });
      return { items, request_id: String(extra.requestId) };
    });
  },

  'links.comment': (rt, p, extra) => {
    const a = p as unknown as z.infer<typeof LinksComment.schema>;
    return runWriteTool(rt, a.network_id, () => {
      requireWritable(rt);
      // Один write-бюджет и одна транзакция на вызов: запись тела и её аудит
      // неразделимы (ревизия 14.12.2026).
      requireWriteBudget(rt);
      const ndb = openMemberNetwork(rt, a.network_id);
      const fx = mcpWriteFx(rt, a.network_id, extra.requestId);
      // Коллектор предупреждений записи (требование 822a9149): перезапись,
      // теряющая живые трансклюзии, применяется, но сообщает `TRANSCLUSION_LOST`.
      const warnings: MutationWarning[] = [];
      const written = runWrite(ndb, fx, () => {
        // NOT_FOUND — общий доменный контракт ребра, `details.link_id` уже несёт.
        const link = getLinkOrThrow(ndb, a.link_id);
        // Комментарий ребру в корзине не пишется: проверка ДО записи, без
        // события/журнала/аудита (решение M аудита 11.12.2026).
        if (link.marked_for_deletion) {
          throw new EtnError(
            'VALIDATION_ERROR',
            `link ${a.link_id} is in the basket: a comment cannot be written`,
            { reason: 'link_in_trash', link_id: a.link_id },
          );
        }
        let upserted: ReturnType<typeof upsertPermanentComment>;
        try {
          // Upsert — ТОЛЬКО по владельцу (`getPermanentComment` внутри): после
          // `links.invert` в слое id сохранён от прежнего владельца, и
          // расчётный UUIDv5 завёл бы второй комментарий или дал DUPLICATE.
          // Проверка `expected_version` — тоже доменная: читать комментарий
          // синхронно из фасада запрещено сторожем reader-пула, а в транзакции
          // записи чтение по владельцу видит ровно ту же строку.
          upserted = upsertPermanentComment(
            ndb,
            'link',
            a.link_id,
            { body_md: a.body_md },
            rt.deps.auth.userId,
            {
              warnings,
              ...(a.expected_version === undefined
                ? {}
                : { expectedVersion: a.expected_version }),
            },
          );
        } catch (err) {
          // Семантические ошибки действия несут адрес ребра (`details.link_id`,
          // ревизия 14.12.2026). У `LOCKED` адреса нет — это общий доменный
          // контракт захвата, он идёт как есть.
          if (err instanceof EtnError && err.code === 'VERSION_CONFLICT') {
            throw new EtnError('VERSION_CONFLICT', err.message, {
              ...(err.details as Record<string, unknown>),
              link_id: a.link_id,
            });
          }
          // Лимит рендера — доменная VALIDATION_ERROR.
          if (
            err instanceof EtnError &&
            err.code === 'VALIDATION_ERROR' &&
            (err.details as { field?: unknown } | undefined)?.field === 'body_md'
          ) {
            throw new EtnError('VALIDATION_ERROR', err.message, {
              ...(err.details as Record<string, unknown>),
              link_id: a.link_id,
            });
          }
          throw err;
        }
        const { comment } = upserted;
        return {
          result: {
            link_id: a.link_id,
            comment_id: comment.id,
            version: comment.version,
            action: upserted.action,
          },
          // Событие — КОММЕНТАРИЯ, не ребра: открытый редактор связи слушает
          // именно их и иначе не перерисовал бы пояснение (ревизия 14.12.2026).
          events:
            upserted.action === 'created'
              ? [{ type: 'comment.created' as const, data: { comment } }]
              : [
                  {
                    type: 'comment.updated' as const,
                    data: {
                      id: comment.id,
                      owner_id: comment.owner_id,
                      owner_type: comment.owner_type,
                      kind: comment.kind,
                      changes: { body_md: a.body_md },
                      version: comment.version,
                    },
                  },
                ],
          activity: [{ kind: 'comment', action: upserted.action, comment }],
          // Одна строка аудита на ВЫЗОВ; `details` — адреса обоих объектов.
          audit: {
            action: 'etn.links.comment',
            targetType: 'link',
            targetId: a.link_id,
            details: { link_id: a.link_id, comment_id: comment.id, action: upserted.action },
          },
        };
      });
      return {
        link_id: written.link_id,
        comment_id: written.comment_id,
        version: written.version,
        action: written.action,
        request_id: String(extra.requestId),
        // Пустой список не печатается: поле присутствует только при потере
        // живых трансклюзий (ревизия 14.12.2026).
        ...(warnings.length > 0 ? { warnings } : {}),
      };
    });
  },

  // ---- trash ---------------------------------------------------------------
  'trash.list': (rt, p) => {
    const a = p as unknown as z.infer<typeof TrashList.schema>;
    return runTool(() => {
      const ndb = openMemberNetwork(rt, a.network_id);
      const trash = listTrash(ndb);
      return {
        thoughts: projectThoughtRows(trash.thoughts.map((t) => withSanitizedIcon(t))),
        links: trash.links.map((l) => projectLinkRow(l)),
      };
    });
  },
  'trash.purge': (rt, p, extra) => {
    const a = p as unknown as z.infer<typeof TrashPurge.schema>;
    return runWriteTool(rt, a.network_id, () => {
      requireWritable(rt);
      requireWriteBudget(rt);
      const ndb = openMemberNetwork(rt, a.network_id);
      const fx = mcpWriteFx(rt, a.network_id, extra.requestId);
      const { purged, skipped } = runWrite(ndb, fx, () => {
        const swept = purgeTrash(ndb, undefined, rt.deps.auth.userId);
        return {
          ...swept,
          audit: {
            action: 'etn.trash.purge',
            targetType: 'network',
            targetId: a.network_id,
            details: { purged: swept.result.purged, skipped: swept.result.skipped },
          },
        };
      });
      return {
        purged,
        skipped,
        ...(skipped > 0 ? { how_to: 'etn.how_to_purge' } : {}),
        request_id: String(extra.requestId),
      };
    });
  },

  // ---- export / import -----------------------------------------------------
  'export.subgraph': (rt, p) => {
    const a = p as unknown as z.infer<typeof ExportSubgraph.schema>;
    return runTool(async () => {
      const ndb = openMemberNetwork(rt, a.network_id);
      const format: ExportFormat = a.format ?? 'markdown';
      // Имя сети-источника для манифеста `.etnx` — display_name из реестра,
      // а не id (ошибка b52caa66); фолбэк на id, если записи нет.
      const sourceNetworkName =
        rt.deps.systemDb.getNetworkById(a.network_id)?.display_name ?? a.network_id;
      const result = await subgraphAsync(ndb, a.seed_ids, a.radius, { maxNodes: rt.limits.maxNodesPerSubgraph });
      // `destination` — только для файлового `.etnx` (задача 99c16033).
      if (a.destination !== undefined && format !== 'etnx') {
        throw new EtnError('VALIDATION_ERROR', "destination applies only to format: \"etnx\".", {
          field: 'destination',
        });
      }
      if (format === 'markdown') {
        return { format, truncated: result.truncated, content: exportToMarkdown(ndb, result.nodes) };
      }
      if (format === 'etnx') {
        const source = {
          network_id: a.network_id,
          network_name: sourceNetworkName,
          user_id: rt.deps.auth.userId,
        };
        // Файловый вывод: сервер пишет архив по пути и отдаёт путь + счётчики,
        // без base64 в ответе (задача 99c16033). Job store не задействован.
        if (a.destination !== undefined) {
          const written = await exportToEtnxFile(
            ndb,
            result.nodes,
            a.etnx_options ?? {},
            source,
            {
              path: a.destination.path,
              ...(a.destination.overwrite === undefined
                ? {}
                : { overwrite: a.destination.overwrite }),
            },
            // Журнал транспорта: в stdio — stderr, иначе служебные строки и
            // текст сбоя ОС попали бы в stdout с кадрами протокола (9cf5a6b9).
            rt.deps.logger,
            // Граница записи `.etnx` (ошибка 7fe66e8e, 0.17.3): только
            // `<dataDir>/exports`, внешний путь — по явно включённой
            // `ETN_ALLOW_EXTERNAL_EXPORT_PATHS`.
            {
              exportDir: exportTargetDirectory(rt.deps.dataDir),
              dataDir: rt.deps.dataDir,
              allowExternalPaths: rt.deps.allowExternalExportPaths === true,
            },
          );
          return {
            format,
            truncated: result.truncated,
            path: written.path,
            size: written.size,
            counts: written.counts,
          };
        }
        const job = await startExportJob(ndb, result.nodes, format, {
          etnx: a.etnx_options ?? {},
          source,
          logger: rt.deps.logger,
        });
        const downloaded = getExportJobContent(job.job_id, format);
        if (downloaded === null) {
          throw new EtnError('INTERNAL', 'export content unavailable', { format });
        }
        if (typeof downloaded.body === 'string') {
          throw new EtnError('INTERNAL', 'expected binary export content, got string', {
            format,
          });
        }
        return {
          format,
          truncated: result.truncated,
          content_b64: downloaded.body.toString('base64'),
          size: downloaded.body.length,
        };
      }
      const job = await startExportJob(ndb, result.nodes, format, {
        source: {
          network_id: a.network_id,
          network_name: sourceNetworkName,
          user_id: rt.deps.auth.userId,
        },
      });
      const downloaded = getExportJobContent(job.job_id, format);
      if (downloaded === null) {
        throw new EtnError('INTERNAL', 'export content unavailable', { format });
      }
      if (typeof downloaded.body !== 'string') {
        throw new EtnError('INTERNAL', 'expected textual export content, got binary', {
          format,
        });
      }
      return { format, truncated: result.truncated, content: downloaded.body };
    });
  },
  'import.dry_run': (rt, p) => {
    const a = p as unknown as z.infer<typeof ImportDryRun.schema>;
    return runTool(async () => {
      const ndb = openMemberNetwork(rt, a.network_id);
      // Граница `etnx_file` (ошибка f4895fc1, 0.17.3): только `<dataDir>/imports`,
      // внешний путь — по явно включённой `ETN_ALLOW_EXTERNAL_IMPORT_PATHS`.
      const buf = readImportSource(a.source, {
        importDir: importSourceDirectory(rt.deps.dataDir),
        dataDir: rt.deps.dataDir,
        allowExternalPaths: rt.deps.allowExternalImportPaths === true,
      });
      const plan = await planImportFromBuffer(ndb, buf, a.collision_policy, rt.deps.logger);
      return {
        ok: true as const,
        manifest_version: plan.manifest_version,
        source_network_name: plan.source_network_name,
        plan: plan.plan,
        conflicts: plan.conflicts,
      };
    });
  },
  'import.subgraph': (rt, p, extra) => {
    const a = p as unknown as z.infer<typeof ImportSubgraph.schema>;
    return runWriteTool(rt, a.network_id, async () => {
      requireWritable(rt);
      requireWriteBudget(rt);
      // Та же граница `etnx_file`, что и у `import.dry_run` (ошибка f4895fc1).
      const buf = readImportSource(a.source, {
        importDir: importSourceDirectory(rt.deps.dataDir),
        dataDir: rt.deps.dataDir,
        allowExternalPaths: rt.deps.allowExternalImportPaths === true,
      });
      const ndb = openMemberNetwork(rt, a.network_id);
      let parentId = a.parent_thought_id;
      if (parentId === undefined) {
        const homeId = getHomeThoughtId(ndb);
        if (homeId === null) {
          throw new EtnError('INTERNAL', 'target network has no HOME thought', {
            network_id: a.network_id,
          });
        }
        parentId = homeId;
      }
      const result = await importFromBuffer(
        ndb,
        buf,
        { actorUserId: rt.deps.auth.userId, parentThoughtId: parentId },
        rt.deps.logger,
        a.collision_policy,
      );
      runWrite(ndb, mcpWriteFx(rt, a.network_id, extra.requestId), () => {
        const events: AnyWriteEvent[] = [];
        const activity: WriteActivityEntry[] = [];
        for (const id of result.createdThoughtIds) {
          const thought = getThoughtOrThrow(ndb, id);
          events.push({ type: 'thought.created', data: { thought } });
          activity.push({ kind: 'thought', action: 'created', thought });
        }
        for (const id of result.updatedThoughtIds) {
          const thought = getThought(ndb, id);
          if (thought === null) continue;
          events.push({ type: 'thought.updated', data: thoughtUpdatedData(thought, {}) });
          activity.push({ kind: 'thought', action: 'updated', thought });
        }
        // Обновлённые постоянные комментарии: `comment.updated` и activity
        // `comment updated` — та же форма, что у REST `/import/commit`
        // (ошибка 969f0955, паритет REST/MCP).
        for (const id of result.updatedCommentIds) {
          const comment = getComment(ndb, id);
          if (comment === null) continue;
          events.push({
            type: 'comment.updated',
            data: {
              id: comment.id,
              owner_id: comment.owner_id,
              owner_type: comment.owner_type,
              kind: comment.kind,
              changes: {
                body_md: comment.body_md,
                body_html: comment.body_html,
                title: comment.title,
              },
              version: comment.version,
            },
          });
          activity.push({ kind: 'comment', action: 'updated', comment });
        }
        for (const id of result.createdLinkIds) {
          const link = getLink(ndb, id);
          if (link !== null) {
            events.push({ type: 'link.created', data: { link } });
            activity.push({ kind: 'link', action: 'created', link });
          }
        }
        // Обновлённые при слиянии связи (норма 09443c54): `link.updated` и
        // activity `link updated` — та же форма, что у REST `/import/commit`.
        for (const id of result.updatedLinkIds) {
          const link = getLink(ndb, id);
          if (link === null) continue;
          events.push({ type: 'link.updated', data: linkUpdatedData(link, {}) });
          activity.push({ kind: 'link', action: 'updated', link });
        }
        for (const id of result.createdAttachmentIds) {
          const attachment = getAttachment(ndb, id);
          if (attachment === null) continue;
          events.push({ type: 'attachment.created', data: { attachment } });
          activity.push({ kind: 'attachment', action: 'created', attachment });
        }
        // Обновлённые при слиянии вложения публикуют `attachment.created`
        // (норма 09443c54), журнал — `updated` (паритет с REST).
        for (const id of result.updatedAttachmentIds) {
          const attachment = getAttachment(ndb, id);
          if (attachment === null) continue;
          events.push({ type: 'attachment.created', data: { attachment } });
          activity.push({ kind: 'attachment', action: 'updated', attachment });
        }
        return {
          result: undefined,
          events,
          activity,
          audit: {
            action: 'etn.import.subgraph',
            targetType: 'network',
            targetId: a.network_id,
            details: {
              thoughts_created: result.thoughts_created,
              thoughts_updated: result.thoughts_updated,
              thoughts_reused: result.thoughts_reused,
              links_created: result.links_created,
              attachments_imported: result.attachments_imported,
              attachments_skipped: result.attachments_skipped ?? 0,
            },
          },
        };
      });
      const layer = resolveRuntimeLayer(rt, a.network_id);
      return {
        imported: {
          thoughts_created: result.thoughts_created,
          thoughts_updated: result.thoughts_updated,
          thoughts_reused: result.thoughts_reused,
          thoughts_skipped: result.thoughts_skipped ?? 0,
          updated_thought_ids: [...result.updatedThoughtIds],
          updated_link_ids: [...result.updatedLinkIds],
          created_attachment_ids: [...result.createdAttachmentIds],
          updated_attachment_ids: [...result.updatedAttachmentIds],
          links_created: result.links_created,
          // Счётчики пропуска — числовой сигнал агенту (12г ошибки 9be614c4):
          // REST отдаёт ImportSummary целиком, MCP-ответ обязан не отставать,
          // иначе предупреждение остаётся только в журнале сервера.
          link_collisions: result.link_collisions ?? 0,
          link_duplicates: result.link_duplicates ?? 0,
          link_tombstones: result.link_tombstones ?? 0,
          publication_order_skipped: result.publication_order_skipped ?? 0,
          permanent_comments_updated: result.permanent_comments_updated,
          chronological_comments_added: result.chronological_comments_added,
          // Пропуск хронологии без мысли-владельца (12г ошибки 07f44e0b):
          // норма f009d46e запрещает строки хронологии с владельцем-связью.
          chronological_comments_skipped: result.chronological_comments_skipped ?? 0,
          // Пропуск целей-связей хронологии (ошибка 80cb9639): смешанная
          // запись переносится мыслями, привязки к связям отбрасываются —
          // счётчик обязан дойти до агента так же, как в REST ImportSummary.
          chronological_link_targets_skipped: result.chronological_link_targets_skipped ?? 0,
          property_values_set: result.property_values_set,
          attachments_imported: result.attachments_imported,
          attachments_skipped: result.attachments_skipped ?? 0,
          thought_types_created: result.thought_types_created,
          thought_types_reused: result.thought_types_reused,
          link_types_created: result.link_types_created,
          link_types_reused: result.link_types_reused,
        },
        conflicts: [],
        manifest_version: result.manifest_version,
        layer: { id: layer.id, title: layer.title },
        request_id: String(extra.requestId),
      };
    });
  },

  // ---- metrics -------------------------------------------------------------
  'metrics.reads': (rt, p) => {
    const a = p as unknown as z.infer<typeof MetricsReads.schema>;
    return runTool(() => {
      const network = rt.deps.systemDb.getNetworkById(a.network_id);
      if (network === null) throw new EtnError('NOT_FOUND', `Network ${a.network_id} not found.`);
      assertAccess(rt, a.network_id);
      const { kind, limit } = clampReadMetricsParams({ kind: a.kind, limit: a.limit });
      const includeInactive = a.include_inactive === true;
      const since = kind === 'cold' ? a.since : undefined;
      const ndb = openMemberNetwork(rt, a.network_id);
      const items =
        kind === 'cold'
          ? getColdReads(ndb, { limit, since, includeInactive })
          : getTopReads(ndb, { limit, includeInactive });
      return {
        network_id: a.network_id,
        kind,
        since: since ?? null,
        limit,
        items,
        thought_types: thoughtTypeCatalog(ndb, items.map((i) => i.type_id)),
      };
    });
  },
  'metrics.tools': (rt, p) => {
    const a = p as unknown as z.infer<typeof MetricsTools.schema>;
    return runTool(() => {
      if (a.network_id !== undefined) assertAccess(rt, a.network_id);
      const groupBy = a.group_by ?? 'tool';
      const limit = Math.min(Math.max(a.limit ?? 50, 1), 200);
      const isAdmin = rt.deps.auth.isAdmin;
      const items = rt.deps.systemDb.aggregateToolCallMetrics({
        groupBy,
        networkId: a.network_id,
        fromMs: a.from_ms,
        toMs: a.to_ms,
        limit,
        visibleNetworks: isAdmin ? null : rt.deps.systemDb.listMemberNetworkIds(rt.deps.auth.userId),
        visibleKeyIds: isAdmin ? [] : rt.deps.systemDb.listApiKeyIdsByUser(rt.deps.auth.userId),
      });
      return { group_by: groupBy, limit, items };
    });
  },

  // ---- networks / members / changes ---------------------------------------
  'networks.list': (rt) =>
    runTool(() => projectNetworkList(rt.deps.systemDb.listNetworksForUser(rt.deps.auth.userId))),
  'networks.write': (rt, p, extra) => {
    const a = p as unknown as z.infer<typeof NetworksWrite.schema>;
    const op = async (): Promise<unknown> => {
      requireWritable(rt);
      // Проверки самоописания — ДО списания бюджета записи (задача 5a5adeaa):
      // превышение предела 600 и `when_to_use` при создании не тратят бюджет
      // и не оставляют строк `audit_log` (ни доменной, ни агентской).
      // При создании проверяется только `description`; `when_to_use` при
      // создании не сохраняется и отклоняется с подсказкой задать его
      // обновлением (молчаливое отбрасывание запрещено).
      let createDescription: string | null = null;
      let preExisting: Network | null = null;
      if (a.network_id === undefined) {
        if (a.when_to_use !== undefined) {
          throw new EtnError(
            'VALIDATION_ERROR',
            'when_to_use cannot be set when creating a network: create the network first and set the field with an update (PATCH /networks/{id} or etn.networks.write with network_id).',
            { field: 'when_to_use' },
          );
        }
        // HOME у новой сети своя (сеется вместе с сетью) — назначать при
        // создании нечего; отказ вместо молчаливого отбрасывания.
        if (a.home_thought_id !== undefined) {
          throw new EtnError(
            'VALIDATION_ERROR',
            'home_thought_id cannot be set when creating a network: a new network gets its own HOME; assign another one with an update (PATCH /networks/{id} or etn.networks.write with network_id).',
            { field: 'home_thought_id' },
          );
        }
        createDescription = a.description === undefined || a.description === '' ? null : a.description;
        assertNetworkSelfDescriptionLimit('description', createDescription);
      } else {
        // Для «проверять только изменяемое значение» (7faff500) нужно
        // хранимое значение; отсутствующую сеть не проверяем — штатный
        // NOT_FOUND придёт ниже, как и раньше.
        preExisting = rt.deps.systemDb.getNetworkById(a.network_id);
        if (preExisting !== null) {
          resolveNetworkSelfDescriptionPatch(preExisting, {
            ...(a.description !== undefined ? { description: a.description } : {}),
            ...(a.when_to_use !== undefined ? { when_to_use: a.when_to_use } : {}),
          });
        }
      }
      requireWriteBudget(rt);
      const requestedRoles = a.type_roles !== undefined ? validateTypeRoles(a.type_roles) : undefined;
      let network: Network;
      if (a.network_id === undefined) {
        const displayName = (a.display_name ?? '').trim();
        if (displayName.length === 0) {
          throw new EtnError('VALIDATION_ERROR', "display_name is required when creating a network.", {
            field: 'display_name',
          });
        }
        for (const [role, value] of Object.entries(requestedRoles ?? {}) as Array<[string, string | null]>) {
          if (value !== null) {
            throw new EtnError(
              'VALIDATION_ERROR',
              `A non-empty type_roles.${role} role cannot be provided when creating a network: the new network has no types yet.`,
              { field: `type_roles.${role}`, value },
            );
          }
        }
        network = await rt.deps.networkService.createNetwork(
          rt.deps.auth.userId,
          displayName,
          createDescription,
          requestedRoles ?? {},
        );
        rt.deps.systemDb.insertAuditLog({
          actorUserId: rt.deps.auth.userId,
          networkId: network.id,
          category: 'network',
          action: 'network.create',
          targetType: 'network',
          targetId: network.id,
          details: { display_name: displayName, type_roles: requestedRoles ?? {}, via: 'mcp.etn.ops' },
        });
      } else {
        const networkId = a.network_id;
        const existing = preExisting;
        if (existing === null) {
          throw new EtnError('NOT_FOUND', `Network ${networkId} not found.`, { network_id: networkId });
        }
        const role = rt.deps.systemDb.getMemberRole(rt.deps.auth.userId, networkId);
        if (!rt.deps.auth.isAdmin && role !== 'owner') {
          throw new EtnError('FORBIDDEN', "Network owner or administrator rights are required.", {
            network_id: networkId,
          });
        }
        const { network: updated, changes } = updateNetwork(
          rt.deps.systemDb,
          rt.deps.networkService,
          existing,
          {
            ...(a.display_name !== undefined ? { display_name: a.display_name } : {}),
            ...(a.description !== undefined ? { description: a.description } : {}),
            ...(a.when_to_use !== undefined ? { when_to_use: a.when_to_use } : {}),
            ...(a.conventions !== undefined ? { conventions: a.conventions } : {}),
            ...(a.examples !== undefined ? { examples: a.examples } : {}),
            ...(requestedRoles !== undefined ? { type_roles: requestedRoles } : {}),
            ...(a.first_day_of_week !== undefined ? { first_day_of_week: a.first_day_of_week } : {}),
            ...(a.home_thought_id !== undefined ? { home_thought_id: a.home_thought_id } : {}),
          },
          { userId: rt.deps.auth.userId, via: 'mcp.etn.ops' },
        );
        if (Object.keys(changes).length > 0) {
          emitDomainEvent(
            { systemDb: rt.deps.systemDb, pubsub: rt.deps.pubsub },
            networkId,
            'network.updated',
            changes,
            { user_id: rt.deps.auth.userId, client_id: rt.deps.auth.keyId },
            { meta: { request_id: String(extra.requestId) } },
          );
        }
        network = updated;
      }
      auditAgentCall(rt, 'etn.networks.write', network.id, 'network', network.id, {
        created: a.network_id === undefined,
        type_roles_keys: Object.keys(requestedRoles ?? {}),
      });
      return {
        id: network.id,
        display_name: network.display_name,
        owner_id: network.owner_id,
        description: network.description,
        when_to_use: network.when_to_use,
        conventions: network.conventions,
        examples: network.examples,
        type_roles: network.type_roles,
        has_structure: typeof network.type_roles.table_of_contents === 'string',
        first_day_of_week: network.first_day_of_week,
        created_at: network.created_at,
        updated_at: network.updated_at,
        request_id: String(extra.requestId),
      };
    };
    return a.network_id === undefined
      ? runTool(op)
      : runWriteTool(rt, a.network_id, op);
  },
  'networks.delete': (rt, p, extra) => {
    const a = p as unknown as z.infer<typeof NetworksDelete.schema>;
    return runTool(async () => {
      requireWritable(rt);
      requireWriteBudget(rt);
      if (!rt.deps.auth.isAdmin) {
        throw new EtnError('FORBIDDEN', "Only a server administrator can delete a network.", {
          network_id: a.network_id,
        });
      }
      const existing = rt.deps.systemDb.getNetworkById(a.network_id);
      if (existing === null) {
        throw new EtnError('NOT_FOUND', `Network ${a.network_id} not found.`, { network_id: a.network_id });
      }
      // Удаление → событие (ошибка abcd3f0b): при сбое удаления фантомного
      // network.deleted быть не должно.
      await rt.deps.networkService.deleteNetwork(a.network_id);
      emitNetworkDeletedEvent(
        { systemDb: rt.deps.systemDb, pubsub: rt.deps.pubsub },
        a.network_id,
        { user_id: rt.deps.auth.userId, client_id: rt.deps.auth.keyId },
        { meta: { request_id: String(extra.requestId) } },
      );
      rt.deps.systemDb.insertAuditLog({
        actorUserId: rt.deps.auth.userId,
        networkId: a.network_id,
        category: 'network',
        action: 'delete',
        targetType: 'network',
        targetId: a.network_id,
        details: { by_admin: true, via: 'mcp.etn.ops' },
      });
      auditAgentCall(rt, 'etn.networks.delete', a.network_id, 'network', a.network_id, { confirm: true });
      return { deleted: true, network_id: a.network_id, request_id: String(extra.requestId) };
    });
  },
  'members.list': (rt, p) => {
    const a = p as unknown as z.infer<typeof MembersList.schema>;
    return runTool(() => {
      openMemberNetwork(rt, a.network_id);
      const rows = rt.deps.systemDb.listNetworkMembers(a.network_id);
      return {
        members: rows.map((r) => ({
          user_id: r.user_id,
          display_name: r.display_name,
          role: r.role,
          joined_at: r.added_at,
        })),
      };
    });
  },
  'changes.list': (rt, p) => {
    const a = p as unknown as z.infer<typeof ChangesList.schema>;
    return runTool(() => {
      const network = rt.deps.systemDb.getNetworkById(a.network_id);
      if (network === null) throw new EtnError('NOT_FOUND', `Network ${a.network_id} not found.`);
      assertAccess(rt, a.network_id);
      const limit = a.limit ?? 1000;
      const minSeq = rt.deps.systemDb.getMinEventSeq(a.network_id);
      const maxSeq = rt.deps.systemDb.getMaxEventSeq(a.network_id);
      const events = rt.deps.systemDb.readEventsAfter(a.network_id, a.since_seq, limit);
      const authUserId = rt.deps.auth.userId;
      const baseNdb = openNetworkDb(rt.deps.dataDir, a.network_id, rt.deps.logger);
      const clientId = mcpLayerClientId(rt);
      const sessionLayer = resolveSessionLayer(baseNdb, authUserId, clientId);
      const switchedAtSeq = resolveSessionSwitchSeq(baseNdb, authUserId, clientId);
      const layerNdb =
        sessionLayer.id === baseNdb.layerId
          ? baseNdb
          : openNetworkDb(rt.deps.dataDir, a.network_id, rt.deps.logger, sessionLayer.id);
      const filtered: McpChangeEntry[] = events
        .filter((e) => e.audience === 'network' || e.actor.user_id === authUserId)
        .filter((e) => e.audience === 'user' || isEventVisibleInLayer(layerNdb, e, sessionLayer.id))
        .map((e) => ({
          type: e.type,
          seq: e.seq,
          ts: e.ts,
          data: e.data,
          audience: e.audience,
          layer_id: e.layer_id,
        }));
      const truncated =
        a.since_seq !== 0 &&
        ((minSeq !== null && a.since_seq < minSeq - 1) || (switchedAtSeq > 0 && a.since_seq < switchedAtSeq));
      return {
        network_id: a.network_id,
        cursor: { min_seq: minSeq, max_seq: maxSeq },
        events: filtered,
        truncated,
        limit,
      };
    });
  },

  // ---- comments / properties ----------------------------------------------
  'comments.delete': (rt, p, extra) => {
    const a = p as unknown as z.infer<typeof CommentsDelete.schema>;
    return runWriteTool(rt, a.network_id, () => {
      requireWritable(rt);
      requireWriteBudget(rt);
      const ndb = openMemberNetwork(rt, a.network_id);
      const fx = mcpWriteFx(rt, a.network_id, extra.requestId);
      runWrite(ndb, fx, () => {
        const existing = getComment(ndb, a.comment_id);
        if (existing === null) {
          throw new EtnError('NOT_FOUND', `comment ${a.comment_id} not found`, {
            comment_id: a.comment_id,
          });
        }
        deleteComment(ndb, a.comment_id, a.expected_version, rt.deps.auth.userId);
        return {
          result: undefined,
          events: [
            {
              type: 'comment.deleted',
              data: { owner_type: existing.owner_type, owner_id: existing.owner_id, id: a.comment_id },
            },
          ],
          activity: [{ kind: 'comment', action: 'deleted', comment: existing }],
          audit: {
            action: 'etn.comments.delete',
            targetType: 'comment',
            targetId: a.comment_id,
            details: { expected_version: a.expected_version },
          },
        };
      });
      return { id: a.comment_id, version: 0, request_id: String(extra.requestId) } satisfies McpMutationResult;
    });
  },
  'properties.remove': (rt, p, extra) => {
    const a = p as unknown as z.infer<typeof PropertiesRemove.schema>;
    return runWriteTool(rt, a.network_id, () => {
      requireWritable(rt);
      requireWriteBudget(rt);
      const ndb = openMemberNetwork(rt, a.network_id);
      const fx = mcpWriteFx(rt, a.network_id, extra.requestId);
      // Без `value` — удаление значения свойства ЦЕЛИКОМ (задача 82d13d13,
      // ошибка 61bc6eb9): строка скалярного значения; у свойства-связи — все
      // цели. Семантика — REST `DELETE …/properties/:key` (`deletePropertyValue`).
      // `side` передаётся всегда (микро-круг по приёмке, хроно 410727be,
      // замечание 91ab87b1): без него путь молча игнорировал ЗАПРОШЕННУЮ
      // сторону — скаляр удалялся вместо 422, а у симметричного имени при одной
      // живой стороне `side: 'target'` снимал цели source. С 0.17.2 (задача
      // 74e94948) `side` на этом пути — только адрес коллизии display-имён:
      // значение симметричного свойства снимается целиком, обе встречные
      // стороны (876a59ac), без требования `side`.
      if (a.value === undefined) {
        const removed = runWrite(ndb, fx, () => {
          const result = deletePropertyValue(
            ndb,
            a.owner_type,
            a.owner_id,
            a.key,
            rt.deps.auth.userId,
            a.side ?? null,
            // MCP-путь: `side` — только технический адрес коллизии display-имён
            // разных свойств (требование ce82641f). REST DELETE не меняется.
            { sideAddressOnly: true },
          );
          // Идемпотентный DELETE (REST cefb4db0): нечего снимать — без события
          // и строки журнала, вызов не имел эффекта.
          if (!result.deleted) return { result, events: [], activity: [] };
          const ownerEntity =
            a.owner_type === 'thought'
              ? getThought(ndb, a.owner_id)
              : getLink(ndb, a.owner_id);
          const removals = result.removals ?? [];
          const events: AnyWriteEvent[] = [
            {
              type: 'property-value.deleted',
              data: {
                owner_type: a.owner_type,
                owner_id: a.owner_id,
                property_id: result.property_id,
              },
            },
            // Свойство-связь: умное удаление (ADR a967d865) — по каждому ребру
            // физическое `link.deleted` или корзина `link.updated`.
            ...removals.flatMap<AnyWriteEvent>((removal) => {
              if (removal.action === 'deleted') {
                return [{ type: 'link.deleted' as const, data: { id: removal.link_id } }];
              }
              const link = getLink(ndb, removal.link_id);
              return link === null
                ? []
                : [
                    {
                      type: 'link.updated' as const,
                      data: linkUpdatedData(link, { marked_for_deletion: true }),
                    },
                  ];
            }),
          ];
          return {
            result,
            events,
            activity: [
              ...(ownerEntity === null
                ? []
                : [{ kind: 'owner' as const, entityType: a.owner_type, entity: ownerEntity }]),
              ...deletedAttachmentActivityEntries(
                removals.flatMap((removal) => removal.deleted_attachments),
              ),
            ],
          };
        });
        return {
          property_id: removed.property_id,
          deleted: removed.deleted,
          request_id: String(extra.requestId),
        };
      }
      // value задан: снятие одной цели свойства-связи. Сужаем тип явно —
      // внутри замыкания runWrite TS не сохраняет проверку !== undefined.
      const targetId = a.value;
      const res = runWrite(ndb, fx, () => {
        const result = removeLinkPropertyValue(
          ndb,
          a.owner_type,
          a.owner_id,
          a.key,
          targetId,
          rt.deps.auth.userId,
          a.side ?? null,
        );
        const audit = {
          action: 'etn.properties.remove',
          targetType: a.owner_type,
          targetId: a.owner_id,
          details: { key: a.key, value: a.value },
        };
        // Живой дубль тройки снимается целиком (ошибка 374c9776): событие и
        // строка журнала — по каждой снятой строке.
        const events: AnyWriteEvent[] = [];
        const activity: WriteActivityEntry[] = [];
        for (const removal of result.removals) {
          if (removal.action === 'deleted') {
            events.push({ type: 'link.deleted', data: { id: removal.link_id } });
            activity.push({ kind: 'link', action: 'deleted', link: removal.link });
            continue;
          }
          const marked = getLink(ndb, removal.link_id);
          if (marked === null) continue;
          events.push({
            type: 'link.updated',
            data: linkUpdatedData(marked, { marked_for_deletion: true }),
          });
          activity.push({ kind: 'link', action: 'trashed', link: marked });
        }
        // Вложения физически удалённых рёбер — отдельные строки журнала
        // (ошибка c997ddc7), без дублей по id.
        activity.push(
          ...deletedAttachmentActivityEntries(
            result.removals.flatMap((removal) => removal.deleted_attachments),
          ),
        );
        return {
          result,
          ...(events.length === 0 ? {} : { events }),
          ...(activity.length === 0 ? {} : { activity }),
          audit,
        };
      });
      return { link_id: res.link_id, request_id: String(extra.requestId) };
    });
  },
  'properties.resolve': (rt, p, extra) => {
    const a = p as unknown as z.infer<typeof PropertiesResolve.schema>;
    return runWriteTool(rt, a.network_id, () => {
      const ndb = openMemberNetwork(rt, a.network_id);
      // Список сетей пользователя и прочие координаты — общий помощник
      // рантайма (тот же контекст, что и на записи значения).
      const ctx: CrossNetworkAccessContext = mcpCrossNetworkAccess(rt, a.network_id);
      const values = crossResolvePropertyValue(
        ndb,
        a.owner_type,
        a.owner_id,
        a.key,
        ctx,
      );
      return { values, request_id: String(extra.requestId) };
    });
  },
  'ontology.delete': (rt, p, extra) => {
    const a = p as unknown as z.infer<typeof OntologyDelete.schema>;
    return runWriteTool(rt, a.network_id, () => {
      requireWritable(rt);
      requireWriteBudget(rt);
      const ndb = openMemberNetwork(rt, a.network_id);
      const fx = mcpWriteFx(rt, a.network_id, extra.requestId);
      const network = rt.deps.systemDb.getNetworkById(a.network_id);
      const networkRoles = network?.type_roles ?? {};
      const deleteInput: OntologyDeleteParams = {
        network_id: a.network_id,
        kind: a.kind,
        id: a.id,
        ...(a.force !== undefined ? { force: a.force } : {}),
      };
      const result: OntologyDeleteResult = runWrite(ndb, fx, () => {
        // Pre-fetch snapshots BEFORE the mutation, to record accurate
        // activity rows (mirror REST) and events. Каскад отборов типа снимаем
        // ДО удаления: после удаления типа `listOwnEffectiveTypeViews` уже
        // пуст, и события `thought-type-view.deleted` не уходили (0.14.1,
        // ошибка 1242f78d). Отдельный `type_view` тоже читаем до удаления —
        // иначе событие несло `thought_type_id: ''` (ошибка 1242f78d, п. в).
        let snapshot: unknown = null;
        /** id ВСЕХ типов, которые уносит удаление: с `force` — всё поддерево
         *  (ошибка d4802371), поэтому события уходят на каждый тип, как в REST. */
        let cascadedTypeIds: string[] = [];
        /** Карточки тех же типов (снапшоты ДО удаления) — строки журнала
         *  активности на каждый тип (ошибка 872d00ef, требование b0c7a57c). */
        const cascadedTypeCards: ThoughtType[] = [];
        const cascadedViews: ReturnType<typeof listOwnEffectiveTypeViews> = [];
        let removedView: ReturnType<typeof toEffectiveTypeView> | null = null;
        /** Парное свойство-связь удаляемого типа (ошибка 117a999a): снимок до
         *  удаления, чтобы отправить `property-registry.deleted`. */
        let removedLinkPropertyId: string | null = null;
        /** Карточка того же парного свойства — строка журнала активности:
         *  pair удаляется вместе с типом (ошибка 872d00ef). */
        let removedLinkProperty: NetworkProperty | null = null;
        /** Парный тип связи удаляемого свойства-связи (снимок ДО удаления):
         *  deleteNetworkProperty уносит его вместе со свойством (требование
         *  09f692ff) — своя `deleted`-строка журнала (ошибка a55ce14f). */
        let removedPairLinkType: LinkType | null = null;
        /** Снимаемая привязка свойства — снапшот ДО удаления для строки
         *  журнала владельца (ошибка f0e194a3, паритет с REST DELETE). */
        let removedBinding: { owner_type: 'thought_type' | 'link_type'; owner_id: string } | null =
          null;
        try {
          if (a.kind === 'thought_type') {
            snapshot = getThoughtType(ndb, a.id);
            // Поддерево (ошибка d4802371): с `force` тип уносится вместе со
            // всеми потомками — снимки отборов снимаем с каждого типа.
            cascadedTypeIds = subtreeIds(ndb, 'thought_types', a.id);
            for (const typeId of cascadedTypeIds) {
              cascadedViews.push(...listOwnEffectiveTypeViews(ndb, typeId));
              const card = getThoughtType(ndb, typeId);
              if (card !== null) cascadedTypeCards.push(card);
            }
          } else if (a.kind === 'link_type') {
            snapshot = getLinkType(ndb, a.id);
            removedLinkProperty = getLinkPropertyByLinkTypeId(ndb, a.id);
            removedLinkPropertyId = removedLinkProperty?.id ?? null;
          } else if (a.kind === 'property') {
            snapshot = getNetworkProperty(ndb, a.id);
            const propertyCard = snapshot as NetworkProperty | null | undefined;
            const pairTypeId =
              propertyCard != null &&
              propertyCard.value_type === 'link' &&
              !isStructuralLinkProperty(propertyCard.config)
                ? linkPropertyLinkTypeId(propertyCard.config)
                : null;
            removedPairLinkType = pairTypeId === null ? null : getLinkType(ndb, pairTypeId);
          } else if (a.kind === 'type_view') {
            const view = getThoughtTypeView(ndb, a.id);
            removedView = view === null ? null : toEffectiveTypeView(view);
          } else if (a.kind === 'type_property') {
            removedBinding = getTypeProperty(ndb, a.id);
          }
        } catch {
          snapshot = null;
        }
        const removed = deleteOntologyEntity(ndb, deleteInput, rt.deps.auth.userId, networkRoles);

        // Real-time (mirror REST) + журнал активности: каждая фактически
        // удалённая сущность — одна `deleted`-строка (ошибка 872d00ef,
        // требование b0c7a57c; паритет с REST DELETE типа и свойства).
        const events: AnyWriteEvent[] = [];
        const activity: WriteActivityEntry[] = [];
        if (snapshot !== null && snapshot !== undefined) {
          if (a.kind === 'thought_type') {
            // Каскад поддерева (ошибка d4802371): событие на КАЖДЫЙ удалённый
            // тип — запрошенный и всех потомков.
            for (const typeId of cascadedTypeIds) {
              events.push({ type: 'thought-type.deleted', data: { id: typeId } });
            }
            // Журнал: одна `deleted`-строка на каждый удалённый тип, снимок —
            // карточка ДО удаления (ошибка 872d00ef, паритет с REST).
            for (const card of cascadedTypeCards) {
              activity.push({ kind: 'thought-type', action: 'deleted', type: card });
            }
            // Каскад отборов (задача c1fa71d4): отдельное событие
            // `thought-type-view.deleted` на каждый удалённый отбор — с полной
            // карточкой-снапшотом (0.14.1, ошибки 69aa355c/1242f78d).
            for (const view of cascadedViews) {
              events.push({
                type: 'thought-type-view.deleted',
                data: {
                  thought_type_id: view.thought_type_id,
                  view_id: view.id,
                  view,
                },
              });
            }
          } else if (a.kind === 'link_type') {
            events.push({ type: 'link-type.deleted', data: { id: a.id } });
            activity.push({
              kind: 'link-type',
              action: 'deleted',
              type: snapshot as LinkType,
            });
            // Пара удалена вместе с типом (ошибка 117a999a) — отдельное
            // событие на изменённую строку реестра и строка журнала: это
            // тоже фактически удалённая сущность (ошибка 872d00ef).
            if (removedLinkPropertyId !== null) {
              events.push({
                type: 'property-registry.deleted',
                data: { id: removedLinkPropertyId },
              });
              if (removedLinkProperty !== null) {
                activity.push({
                  kind: 'property',
                  action: 'deleted',
                  property: removedLinkProperty,
                });
              }
            }
          } else if (a.kind === 'property') {
            events.push({ type: 'property-registry.deleted', data: { id: a.id } });
            activity.push({
              kind: 'property',
              action: 'deleted',
              property: snapshot as NetworkProperty,
            });
            // Пара удаляется вместе со свойством-связью (требование 09f692ff):
            // снимок ДО удаления — своя `deleted`-строка, паритет с REST
            // DELETE /properties/{id} (ошибка a55ce14f, требование b0c7a57c).
            if (removedPairLinkType !== null) {
              activity.push({ kind: 'link-type', action: 'deleted', type: removedPairLinkType });
            }
          }
        }
        // Отдельный отбор: событие — только если строку реально нашли до
        // удаления (иначе это повторный delete, менять нечего и адресовать
        // событие нечем — 0.14.1, ошибка 1242f78d).
        if (a.kind === 'type_view' && removedView !== null) {
          events.push({
            type: 'thought-type-view.deleted',
            data: {
              thought_type_id: removedView.thought_type_id,
              view_id: removedView.id,
              view: removedView,
            },
          });
          // Журнал: строка обновления типа-владельца (ошибка f0e194a3).
          const ownerTypeCard = getThoughtType(ndb, removedView.thought_type_id);
          if (ownerTypeCard !== null) {
            activity.push({ kind: 'thought-type', action: 'updated', type: ownerTypeCard });
          }
        }
        // Снятие привязки свойства: строка обновления типа-владельца — как
        // REST DELETE …/types/{id}/properties (ошибка f0e194a3).
        if (a.kind === 'type_property' && removedBinding !== null) {
          if (removedBinding.owner_type === 'link_type') {
            const ownerTypeCard = getLinkType(ndb, removedBinding.owner_id);
            if (ownerTypeCard !== null) {
              activity.push({
                kind: 'type-property',
                action: 'updated',
                ownerType: 'link_type',
                typeId: ownerTypeCard.id,
                typeName: ownerTypeCard.name_forward,
              });
            }
          } else {
            const ownerTypeCard = getThoughtType(ndb, removedBinding.owner_id);
            if (ownerTypeCard !== null) {
              activity.push({
                kind: 'type-property',
                action: 'updated',
                ownerType: 'thought_type',
                typeId: ownerTypeCard.id,
                typeName: ownerTypeCard.name,
              });
            }
          }
        }

        return {
          result: removed,
          events,
          ...(activity.length === 0 ? {} : { activity }),
          // ONE audit row for the whole call.
          audit: {
            action: 'etn.ontology.delete',
            targetType: a.kind,
            targetId: a.id,
            details: {
              force: a.force === true,
              affected_counts: removed.affected_counts,
            },
          },
        };
      });

      return {
        ...result,
        request_id: String(extra.requestId),
      } satisfies OntologyDeleteResult & { request_id: string };
    });
  },

  // ---- publications / shelves (0.11.1, задача 094653b6) --------------------
  // 25 операций публикаций и полок перенесены из собственных инструментов в
  // паттерн guide+ops; обработчики — в publications.ts (единый источник).
  ...PUBLICATION_OPS_HANDLERS,

  // ---- reminders (0.16.1, задача b47f1fd2) ----------------------------------
  // 6 операций напоминаний: обработчики — в reminders.ts (единый источник).
  ...REMINDER_OPS_HANDLERS,

  // ---- tasks (0.16.1, задача f34066e1) --------------------------------------
  // 6 операций задач: обработчики — в tasks.ts (единый источник).
  ...TASK_OPS_HANDLERS,
};

/** Проверка доступа к сети для read-действий (форwards на общий хелпер). */
function assertAccess(rt: McpRuntime, networkId: string): void {
  if (rt.deps.auth.isAdmin) return;
  if (rt.deps.systemDb.getMemberRole(rt.deps.auth.userId, networkId) === null) {
    throw new EtnError('FORBIDDEN', `You are not a member of network ${networkId}; this API key cannot access it.`, {
      network_id: networkId,
    });
  }
}

// ---------------------------------------------------------------------------
// Регистрация инструментов
// ---------------------------------------------------------------------------

/** Условие условной мутируемости для гайда: равенство или наличие параметра. */
function mutatingParamCondition(rule: MutatingParamRule): string {
  return rule.present === true
    ? `\`${rule.param}\` present`
    : `\`${rule.param}: ${JSON.stringify(rule.equals)}\``;
}

/** Короткое условие для пометки реестра (бюджет реестра ≤ 20 КБ). */
function mutatingRegistryCondition(rule: MutatingParamRule): string {
  return rule.present === true
    ? rule.param
    : `${rule.param}: ${JSON.stringify(rule.equals)}`;
}

/** Текст реестра «действие → когда нужно» (бюджет ≤ 20 КБ). */
function renderRegistry(): string {
  const groups: { group: string; entries: OpEntry[] }[] = [];
  for (const entry of OPS_ACTIONS) {
    const bucket = groups.find((g) => g.group === entry.group);
    if (bucket === undefined) groups.push({ group: entry.group, entries: [entry] });
    else bucket.entries.push(entry);
  }
  const lines: string[] = [
    '# ETN model and rare operations (etn.ops)',
    '',
    'Model of ETN: `etn.guide { topic: "model" }`. Call: `etn.ops { action, params, confirm: true }` — `confirm` required when destructive.',
    'Full instruction: `etn.guide { topic: "<action>" }`.',
    '',
  ];
  // Строка модели — до групп действий: реестр открывается устройством системы,
  // а редкие операции идут после (порядок GUIDE_TOPICS позицию не задаёт).
  const model = GUIDE_TOPICS_BY_NAME.get(MODEL_TOPIC);
  if (model !== undefined) {
    lines.push(`- **${model.topic}** — ${model.when}`, '');
  }
  for (const { group, entries } of groups) {
    lines.push(`## ${group}`);
    for (const entry of entries) {
      const mutating = entry.mutatingParams ?? [];
      // Условно мутирующее действие (ошибка df2d971f, 7fe66e8e) не получает
      // безусловную пометку `(read-only)`: без изменяющих аргументов оно
      // читает, с ними — блокируется гейтом обслуживания.
      const flag = entry.destructive
        ? ' (confirm)'
        : entry.readOnly
          ? mutating.length === 0
            ? ' (read-only)'
            : ` (read-only unless ${mutating.map(mutatingRegistryCondition).join(', ')})`
          : '';
      // Действие, доступное постоянным инструментом, называет его
      // предпочтительным (0.17.2, задача 20c704a7).
      const toolPref =
        entry.permanentTool === true ? ` (also tool \`${entry.tool}\`, preferred)` : '';
      lines.push(`- **${entry.action}**${flag}${toolPref} — ${entry.when}`);
    }
    lines.push('');
  }
  const frequentTopics = GUIDE_TOPICS.filter((topic) => topic.topic !== MODEL_TOPIC);
  if (frequentTopics.length > 0) {
    lines.push('## Frequent operations — details');
    for (const topic of frequentTopics) {
      lines.push(`- **${topic.topic}** — ${topic.when}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

/** Текст полной инструкции по действию. */
function renderTopic(entry: OpEntry): string {
  const permanent = entry.permanentTool === true;
  const mutating = entry.mutatingParams ?? [];
  // Строка «Read-only» условная для условно мутирующего действия
  // (ошибка df2d971f, 7fe66e8e): `export.subgraph` без `destination` читает,
  // с `destination` пишет файл.
  const readOnly = entry.readOnly
    ? mutating.length === 0
      ? 'yes'
      : `yes without mutating arguments; a call with ${mutating
          .map(mutatingParamCondition)
          .join(', ')} is mutating`
    : 'no';
  const lines: string[] = [
    `# ${entry.action}`,
    '',
    entry.when,
    '',
    `Group: ${entry.group}. ${
      permanent
        ? `Also a permanent tool: \`${entry.tool}\` (preferred). The \`etn.ops\` action is kept for backward compatibility.`
        : entry.introducedInOps === true
          ? 'Introduced as an `etn.ops` action; it was never a standalone tool.'
          : `Removed from the permanent set: \`${entry.tool}\`.`
    }`,
    ...(permanent
      ? []
      : [`Call only via \`etn.ops { action: "${entry.action}" }\`.`]),
    `Destructive: ${entry.destructive ? 'yes — `confirm: true` is required at the top level of `etn.ops`' : 'no'}.`,
    `Read-only: ${readOnly}.`,
    ...(mutating.length === 0
      ? []
      : [
          `Mutating with arguments: ${mutating
            .map(mutatingParamCondition)
            .join(', ')} — such a call is blocked during server maintenance (SERVER_UPDATING).`,
        ]),
    '',
    '## params',
  ];
  if (entry.params.length === 0) {
    lines.push('No parameters.');
  } else {
    for (const param of entry.params) {
      lines.push(`- \`${param.name}\`${param.required === true ? ' (required)' : ''} — ${param.desc}`);
    }
  }
  lines.push('', '## Effects', entry.effects, '', '## Errors', entry.errors, '');
  lines.push('## Example');
  const exampleParams = entry.params.reduce<Record<string, string>>((acc, param) => {
    if (param.required === true) acc[param.name] = '<value>';
    return acc;
  }, {});
  lines.push(
    '```json',
    JSON.stringify(
      {
        action: entry.action,
        params: exampleParams,
        ...(entry.destructive ? { confirm: true } : {}),
      },
      null,
      2,
    ),
    '```',
  );
  return lines.join('\n');
}

/**
 * Описание `etn.guide`: костяк модели ETN (12 смысловых якорей, требование
 * fa4170e0) плюс прежний механический текст. Костяк стоит первым — описания
 * инструментов единственный канал, попадающий в контекст агента без вызова;
 * полный текст модели отдаёт тема `model`. Термины направления — строчные
 * `parents (incoming)`/`children (outgoing)`; формулировка `creates the link`
 * дословная (сторож `guard-mcp-link-property-law`).
 */
const GUIDE_TOOL_DESCRIPTION = [
  "ETN is a thought-network server: one installation serves many networks; a network is an isolated knowledge base with its own database, members and settings; every call runs in one network and in the API key's session layer. A layer is a copy-on-write branch: a base layer and a chain of layers, the nearest layer wins. A new layer is created only on the user's instruction or on the network's instruction; otherwise work happens in the session layer.",
  '',
  'A thought is a unit of knowledge: id, title, synonyms, type, property values, a permanent comment (its content), chronological comments, attachments and links. Links are structural (untyped parent-child) or typed. For a thought, parents (incoming) are thoughts the edge comes from; children (outgoing) are thoughts the edge goes to.',
  '',
  'A type defines filling rules: a set of properties with required flags, defaults and order, the type hierarchy and named views. A type is a hint, not a restriction: any property of the registry may be filled in any thought.',
  '',
  'A property is an entry of the network registry: forward and reverse names, value kind, settings. A link property is an edge: filling the property creates the link, the direction comes from the definition, the mirror property fills itself. Link = property: direction and side are not specified on write.',
  '',
  'States: inactivity (history, read on explicit request), marked for deletion (the basket is a selection, not a store), layer tombstone. Physical deletion is blocked by property references and rows changed in other layers; own links, comments, values and attachments are removed in cascade, children stay.',
  '',
  "Comments: one permanent comment is the thought's content; chronological comments are a dated journal. Views are named conditions, type and out-of-type, executed relative to a thought. Other entities: attachments, tasks, reminders, publications and shelves, activity log, settings, layers.",
  '',
  'Reading and writing: tools are facades of domain operations; reading runs in the session layer, writing is one transaction with a budget and a layer echo. Full model — `etn.guide { topic: "model" }`.',
  '',
  'MCP reference (progressive disclosure). Without parameters — the registry of ' +
    '"action/topic → when it is needed". With `topic` — the full instruction: for rare operations — ' +
    'the `params` shape, `confirm`, effects, error codes; for frequent ones — details from their `description`. ' +
    'Rare operations include publications and shelves (`publications.*`/`shelves.*`). ' +
    'The executor of rare operations is `etn.ops`.',
].join('\n');

/** Зарегистрировать `etn.guide` и `etn.ops`. */
export function registerGuideTools(mcp: McpServer, rt: McpRuntime): void {
  mcp.registerTool(
    'etn.guide',
    {
      title: 'MCP reference: ETN model and tool guide',
      description: GUIDE_TOOL_DESCRIPTION,
      inputSchema: Guide.schema,
      annotations: MCP_TOOL_ANNOTATIONS['etn.guide'],
    },
    async (args) => {
      try {
        if (args.topic === undefined) {
          return { content: [{ type: 'text', text: renderRegistry() }] };
        }
        const entry = OPS_ACTIONS_BY_NAME.get(args.topic);
        if (entry !== undefined) {
          return { content: [{ type: 'text', text: renderTopic(entry) }] };
        }
        // Тема может быть названа как без префикса (`how_to_write_batch`),
        // так и полным именем промпта (`etn.how_to_write_batch`) — описание
        // `etn.thoughts.write` ссылается именно на вторую форму. Нормализуем
        // префикс `etn.`, чтобы обе формы находили тему (ошибка e05d4688).
        const topic =
          GUIDE_TOPICS_BY_NAME.get(args.topic) ??
          GUIDE_TOPICS_BY_NAME.get(args.topic.replace(/^etn\./, ''));
        if (topic !== undefined) {
          return { content: [{ type: 'text', text: topic.body_md }] };
        }
        throw new EtnError('VALIDATION_ERROR', `Unknown topic "${args.topic}".`, {
          field: 'topic',
          allowed: [...OPS_ACTION_NAMES, ...GUIDE_TOPIC_NAMES],
        });
      } catch (err) {
        return { content: [{ type: 'text', text: etnErrorText(err) }], isError: true };
      }
    },
  );

  mcp.registerTool(
    'etn.ops',
    {
      title: 'Rare operations executor',
      description:
        'The executor of rare operations removed from the permanent set (progressive disclosure). ' +
        '`action` — a name from the `etn.guide` reference; `params` — a flat object; `confirm: true` ' +
        'is required for destructive ones (delete/purge/truncate/import/layers.delete/merge/usage_clear), ' +
        'without it VALIDATION_ERROR. First read `etn.guide { topic }` — the params shape and effects. ' +
        'Rare ones include administration, layers, export/import, publications and shelves.',
      inputSchema: Ops.schema,
      annotations: MCP_TOOL_ANNOTATIONS['etn.ops'],
    },
    async (args, extra) => {
      try {
        const entry = OPS_ACTIONS_BY_NAME.get(args.action);
        if (entry === undefined) {
          throw new EtnError('VALIDATION_ERROR', `Unknown action "${args.action}". See the list in etn.guide.`, {
            field: 'action',
            allowed: OPS_ACTION_NAMES,
          });
        }
        // Гейт обслуживания сервера (задача 2f599b67, требование f84db18e):
        // read-only действия не блокируются, изменяющие отвечают
        // SERVER_UPDATING до валидации params и любой записи. Тул-уровневая
        // проверка диспетчера (`mcp/server.ts`) `etn.ops` пропускает — здесь
        // роль «изменяющий» играет флаг действия в реестре, а у условно
        // мутирующих (`mutatingParams`, ошибка df2d971f; `export.subgraph` с
        // `destination` пишет файл, 7fe66e8e) — ещё и аргументы:
        // `thoughts.mentions_scan` с `create_links: true` пишет связи и
        // обязан блокироваться так же, как действие с `readOnly: false`.
        if (isMutatingOpCall(entry, args.params ?? {})) {
          const rejection = serverUpdatingToolResult(rt);
          if (rejection !== null) {
            return rejection;
          }
        }
        if (entry.destructive && args.confirm !== true) {
          throw new EtnError(
            'VALIDATION_ERROR',
            `Action "${entry.action}" is destructive: confirm: true is required.`,
            { field: 'confirm' },
          );
        }
        const params = args.params ?? {};
        const verr = mcpValidationError(entry.paramsContract as OperationContract, params);
        if (verr !== null) throw verr;
        const handler = HANDLERS[entry.action];
        if (handler === undefined) {
          throw new EtnError('INTERNAL', `No handler for action "${entry.action}".`);
        }
        return await handler(rt, params, extra as { requestId?: string | number });
      } catch (err) {
        return { content: [{ type: 'text', text: etnErrorText(err) }], isError: true };
      }
    },
  );
}
