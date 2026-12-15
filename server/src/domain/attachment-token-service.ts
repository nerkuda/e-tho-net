/**
 * Action tokens of the attachment file exchange (0.17.2, task 0ba37e4d;
 * entity fccf782d, ADR f11571a2, requirements 5803470a / e29146c5 / 0ed20f4e).
 *
 * An agent must be able to exchange a file with the server through one shell
 * command without putting a long-lived API key into that command. The MCP
 * action (`attachments.download` / `attachments.upload`, task df30be9e) asks
 * this service for a token; the REST routes accept it once as
 * `Authorization: Bearer etn_at_…`:
 *
 *   download — `GET /networks/{nid}/attachments/{id}/raw`, 3 uses;
 *   upload   — `POST /networks/{nid}/{owner_type}/{owner_id}/attachments`
 *              (multipart), 1 use.
 *
 * Value: `etn_at_` + 32 random bytes (base64url). Only the SHA-256 hex hash is
 * stored; the value is returned once by {@link issueAttachmentToken} and never
 * written to the database, logs, audit_log or error bodies (requirement
 * 0ed20f4e) — the `guard-attachment-token-secrets` test holds this.
 *
 * The token pins one action, one object, one network and one session layer.
 * Verification checks the matrix in a fixed order (operation `268fbdbc`) and
 * spends a use atomically; the second concurrent request with the last use
 * gets `token_exhausted` (the `UPDATE … WHERE uses_left > 0` is the point of
 * truth).
 *
 * Retention (revision 2026-12-15): rows are not deleted on issue — that would
 * erase the difference between `expired_token` and `token_exhausted`. Rows
 * live 24 hours past expiry and are swept by {@link startAttachmentTokenCleanup}
 * (modelled on `event-log-cleanup`).
 */

import { createHash, randomBytes, randomUUID } from 'node:crypto';

import {
  ATTACHMENT_TOKEN_DEFAULTS,
  BASE_LAYER_ID,
  EtnError,
  type AttachmentOwnerType,
} from '@etn/shared';

import { openNetworkDb, type NetworkDb } from '../db/network-db.js';
import type { AttachmentActionTokenRow, SystemDb } from '../db/system-db.js';
import { getLayerSnapshot } from './layer-service.js';
import { getAttachment, isServerStoredAttachmentPath } from './attachment-service.js';
import type { Logger } from '../logger.js';

/** One of the two actions a token can open. */
export type AttachmentTokenAction = 'download' | 'upload';

/** Machine-readable `details.reason` of every token rejection (matrix 268fbdbc). */
export type AttachmentTokenRejectionReason =
  | 'invalid_token'
  | 'expired_token'
  | 'token_exhausted'
  | 'wrong_action'
  | 'wrong_object'
  | 'network_mismatch'
  | 'key_missing'
  | 'key_disabled'
  | 'user_inactive'
  | 'layer_missing';

/** Dependencies of the token service (system DB + access to network DBs). */
export interface AttachmentTokenServiceDeps {
  /** `_system.db` — the token table lives here (shared by HTTP and stdio). */
  systemDb: SystemDb;
  /** ETN data directory — network databases are opened under it. */
  dataDir: string;
  logger?: Logger;
  /** Test clock; defaults to `Date.now`. */
  now?: () => number;
}

/** Input of {@link issueAttachmentToken}. */
export interface IssueAttachmentTokenInput {
  action: AttachmentTokenAction;
  networkId: string;
  /** Owner of the issuing key at issue time. */
  userId: string;
  /** `api_keys.id` of the issuing MCP key. */
  keyId: string;
  /** Session layer of the issuing MCP key — the token works in it. */
  layerId: string;
  /** Target attachment of a `download` token. */
  attachmentId?: string;
  /** Target owner kind of an `upload` token. */
  ownerType?: AttachmentOwnerType;
  /** Target owner id of an `upload` token. */
  ownerId?: string;
}

/** Value returned to the MCP surface once; it is never stored. */
export interface IssuedAttachmentToken {
  token: string;
  /** ISO-8601 UTC expiry (10 minutes). */
  expiresAt: string;
  usesLeft: number;
}

/** Expected action/object of the route that presents the token. */
export interface ExpectedAttachmentToken {
  action: AttachmentTokenAction;
  networkId: string;
  attachmentId?: string;
  ownerType?: AttachmentOwnerType;
  ownerId?: string;
}

/** Verified token record, enough to build the request context. */
export interface AttachmentTokenRecord {
  id: string;
  action: AttachmentTokenAction;
  networkId: string;
  userId: string;
  keyId: string;
  layerId: string;
  /** Current title of the token layer — for the request layer echo. */
  layerTitle: string;
  attachmentId: string | null;
  ownerType: AttachmentOwnerType | null;
  ownerId: string | null;
  createdAt: string;
  expiresAt: string;
  maxUses: number;
  /** Uses left AFTER this verification. */
  usesLeft: number;
}

/** Recognisable token prefix (never matches the `etn_<32 hex>` API key). */
export const ATTACHMENT_TOKEN_PREFIX = ATTACHMENT_TOKEN_DEFAULTS.PREFIX;

/** True when a bearer value is an attachment action token, not an API key. */
export function isAttachmentActionToken(token: string | null | undefined): token is string {
  return typeof token === 'string' && token.startsWith(ATTACHMENT_TOKEN_PREFIX);
}

/** SHA-256 hex of the token value — the only representation ever stored. */
export function hashAttachmentToken(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

/** Build the token value: fixed prefix + 32 random bytes in base64url. */
function generateAttachmentToken(): string {
  return `${ATTACHMENT_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
}

/** Uses granted by an action (download 3, upload 1). */
function usesForAction(action: AttachmentTokenAction): number {
  return action === 'download'
    ? ATTACHMENT_TOKEN_DEFAULTS.DOWNLOAD_USES
    : ATTACHMENT_TOKEN_DEFAULTS.UPLOAD_USES;
}

/** Rejection text tail: the agent must know it needs a fresh command. */
const NEW_COMMAND_HINT =
  'Request a new command from MCP (etn.ops attachments.download / attachments.upload).';

/** English messages per rejection reason (stored text — never the token). */
function rejectionMessage(reason: AttachmentTokenRejectionReason): string {
  switch (reason) {
    case 'invalid_token':
      return `The attachment action token is not recognized. ${NEW_COMMAND_HINT}`;
    case 'expired_token':
      return `The attachment action token has expired. ${NEW_COMMAND_HINT}`;
    case 'token_exhausted':
      return `The attachment action token has no uses left. ${NEW_COMMAND_HINT}`;
    case 'wrong_action':
      return `The attachment action token is valid for a different action. ${NEW_COMMAND_HINT}`;
    case 'wrong_object':
      return `The attachment action token is valid for a different object. ${NEW_COMMAND_HINT}`;
    case 'network_mismatch':
      return `The attachment action token is valid for a different network. ${NEW_COMMAND_HINT}`;
    case 'key_missing':
      return `The API key that issued this attachment action token no longer exists. ${NEW_COMMAND_HINT}`;
    case 'key_disabled':
      return 'The API key that issued this attachment action token is disabled. Ask the network owner to enable the key.';
    case 'user_inactive':
      return 'The user who issued this attachment action token is inactive. Ask the network owner for access.';
    case 'layer_missing':
      return `The layer this attachment action token was issued for no longer exists. ${NEW_COMMAND_HINT}`;
  }
}

/**
 * Write the `attachment_token.rejected` audit row (category `auth`; the
 * categories list is NOT extended — revision 2026-12-15). One row per refusal,
 * reason only, no token value and no hash.
 */
function auditRejection(
  deps: AttachmentTokenServiceDeps,
  reason: string,
  extra: { action?: string; networkId?: string; tokenId?: string } = {},
): void {
  deps.systemDb.insertAuditLog({
    category: 'auth',
    action: 'attachment_token.rejected',
    details: {
      reason,
      ...(extra.action !== undefined ? { action: extra.action } : {}),
      ...(extra.networkId !== undefined ? { network_id: extra.networkId } : {}),
      ...(extra.tokenId !== undefined ? { token_id: extra.tokenId } : {}),
    },
  });
}

/** Build and record one token refusal, then throw its `401`/`404`/`403`. */
function rejectToken(
  deps: AttachmentTokenServiceDeps,
  reason: AttachmentTokenRejectionReason,
  extra: { action?: string; networkId?: string; tokenId?: string } = {},
): never {
  auditRejection(deps, reason, extra);
  deps.logger?.info({ reason, ...extra }, 'attachment token rejected');
  throw new EtnError('UNAUTHORIZED', rejectionMessage(reason), { reason });
}

/** Owner visible in the given layer (same visibility rule as a key request). */
function ownerVisible(
  ndb: NetworkDb,
  ownerType: AttachmentOwnerType,
  ownerId: string,
): boolean {
  const table =
    ownerType === 'thought' ? 'thoughts_v' : ownerType === 'link' ? 'links_v' : 'publications_v';
  return ndb.prepare(`SELECT 1 FROM ${table} WHERE id = ? LIMIT 1`).get(ownerId) !== undefined;
}

/**
 * Read the token layer row on the base-layer connection: `layers` is not
 * branchable, and the base context is always valid. `null` when the layer no
 * longer exists (issue refuses with `layer_missing`, use rejects with it).
 */
function findTokenLayer(
  deps: AttachmentTokenServiceDeps,
  networkId: string,
  layerId: string,
): { id: string; title: string } | null {
  const base = openNetworkDb(deps.dataDir, networkId, deps.logger, BASE_LAYER_ID);
  const snapshot = getLayerSnapshot(base, layerId);
  return snapshot === null ? null : { id: layerId, title: snapshot.title };
}

/**
 * Issue one action token (task 0ba37e4d; signatures given to the MCP surface —
 * task df30be9e). Issue does NOT spend a write budget and does NOT emit a
 * real-time event.
 *
 * Preconditions (revision 2026-12-15 — they need the network DB in the key's
 * layer, not just the system DB):
 *   * the network exists (checked BEFORE any `openNetworkDb`),
 *   * the key exists and is not disabled; the user exists and is active;
 *   * the user is a member of the network (or a global admin);
 *   * `upload` is refused for a read-only key: `FORBIDDEN`,
 *     `details.reason = "read_only_key"` (the MCP wrapper does not rewrite it);
 *   * the token layer exists (`layer_missing`);
 *   * `download` — the attachment is visible in that layer, `kind = file` and
 *     has a server-stored copy (`not_found` / `no_file`);
 *   * `upload` — the target owner is visible in that layer (`not_found`);
 *   * fewer than 50 active tokens of this key, else `RATE_LIMITED`.
 */
export function issueAttachmentToken(
  deps: AttachmentTokenServiceDeps,
  input: IssueAttachmentTokenInput,
): IssuedAttachmentToken {
  const nowMs = deps.now?.() ?? Date.now();

  // --- Object shape (one action — one object) --------------------------------
  if (input.action === 'download') {
    if (
      typeof input.attachmentId !== 'string' ||
      input.attachmentId === '' ||
      input.ownerType !== undefined ||
      input.ownerId !== undefined
    ) {
      throw new EtnError(
        'VALIDATION_ERROR',
        'a download token requires attachmentId and no owner fields.',
        { field: 'attachmentId' },
      );
    }
  } else if (
    (input.ownerType !== 'thought' &&
      input.ownerType !== 'link' &&
      input.ownerType !== 'publication') ||
    typeof input.ownerId !== 'string' ||
    input.ownerId === '' ||
    input.attachmentId !== undefined
  ) {
    throw new EtnError(
      'VALIDATION_ERROR',
      'an upload token requires ownerType (thought|link|publication) and ownerId, and no attachmentId.',
      { field: 'ownerType' },
    );
  }

  // --- Network existence BEFORE any openNetworkDb ----------------------------
  if (deps.systemDb.getNetworkById(input.networkId) === null) {
    throw new EtnError('NOT_FOUND', 'Network not found.', {
      entity: 'network',
      id: input.networkId,
    });
  }

  // --- Issuing key / user (re-checked again on every use) --------------------
  const key = deps.systemDb.getApiKeyById(input.keyId);
  if (key === null || key.user_id !== input.userId) {
    throw new EtnError('UNAUTHORIZED', rejectionMessage('key_missing'), {
      reason: 'key_missing',
    });
  }
  if (key.disabled) {
    throw new EtnError('UNAUTHORIZED', rejectionMessage('key_disabled'), {
      reason: 'key_disabled',
    });
  }
  const user = deps.systemDb.getUserById(input.userId);
  if (user === null || user.disabled) {
    throw new EtnError('UNAUTHORIZED', rejectionMessage('user_inactive'), {
      reason: 'user_inactive',
    });
  }

  // Read-only is checked HERE, in the core: `requireWritable` reports FORBIDDEN
  // without a reason, and the MCP surface must pass `read_only_key` through.
  if (input.action === 'upload' && key.read_only) {
    throw new EtnError(
      'FORBIDDEN',
      'A read-only API key cannot issue an upload token. Use a writable key.',
      { reason: 'read_only_key' },
    );
  }

  // --- Membership (403 without a reason; admins pass everywhere) -------------
  if (!user.is_admin && deps.systemDb.getMemberRole(user.id, input.networkId) === null) {
    throw new EtnError('FORBIDDEN', 'You are not a member of this network. Ask the network owner for access.');
  }

  // --- Layer + object preconditions in the key's layer -----------------------
  if (findTokenLayer(deps, input.networkId, input.layerId) === null) {
    throw new EtnError('UNAUTHORIZED', rejectionMessage('layer_missing'), {
      reason: 'layer_missing',
    });
  }
  const ndb = openNetworkDb(deps.dataDir, input.networkId, deps.logger, input.layerId);
  if (input.action === 'download') {
    const attachment = getAttachment(ndb, input.attachmentId!);
    if (attachment === null) {
      throw new EtnError('NOT_FOUND', 'the attachment was not found', {
        entity: 'attachment',
        id: input.attachmentId,
        reason: 'not_found',
      });
    }
    if (
      attachment.kind !== 'file' ||
      attachment.file_path === null ||
      !isServerStoredAttachmentPath(ndb, attachment.file_path)
    ) {
      throw new EtnError('NOT_FOUND', 'the attachment file was not found', {
        field: 'file_path',
        reason: 'no_file',
      });
    }
  } else if (!ownerVisible(ndb, input.ownerType!, input.ownerId!)) {
    throw new EtnError('NOT_FOUND', `${input.ownerType} ${input.ownerId} not found`, {
      entity: input.ownerType,
      id: input.ownerId,
      reason: 'not_found',
    });
  }

  // --- Active-token limit (50 per key, counted — not a pre-issue cleanup) ----
  const active = deps.systemDb.countActiveAttachmentActionTokens(input.keyId, nowMs);
  if (active >= ATTACHMENT_TOKEN_DEFAULTS.ACTIVE_LIMIT) {
    throw new EtnError(
      'RATE_LIMITED',
      `Too many active attachment action tokens for this API key (limit ${ATTACHMENT_TOKEN_DEFAULTS.ACTIVE_LIMIT}). Wait until they expire or use them up.`,
      { limit: ATTACHMENT_TOKEN_DEFAULTS.ACTIVE_LIMIT },
    );
  }

  // --- Store the hash, return the value once --------------------------------
  const token = generateAttachmentToken();
  const uses = usesForAction(input.action);
  const expiresAtMs = nowMs + ATTACHMENT_TOKEN_DEFAULTS.TTL_MINUTES * 60_000;
  const nowIso = new Date(nowMs).toISOString();
  const expiresAt = new Date(expiresAtMs).toISOString();
  const id = randomUUID();
  deps.systemDb.insertAttachmentActionToken({
    id,
    token_hash: hashAttachmentToken(token),
    action: input.action,
    network_id: input.networkId,
    user_id: input.userId,
    key_id: input.keyId,
    layer_id: input.layerId,
    attachment_id: input.action === 'download' ? input.attachmentId! : null,
    owner_type: input.action === 'upload' ? input.ownerType! : null,
    owner_id: input.action === 'upload' ? input.ownerId! : null,
    created_at: nowIso,
    expires_at: expiresAt,
    expires_at_ms: expiresAtMs,
    max_uses: uses,
    uses_left: uses,
  });
  deps.systemDb.insertAuditLog({
    category: 'auth',
    action: 'attachment_token.issued',
    details: {
      action: input.action,
      network_id: input.networkId,
      token_id: id,
      ...(input.action === 'download'
        ? { attachment_id: input.attachmentId }
        : { owner_type: input.ownerType, owner_id: input.ownerId }),
    },
  });
  deps.logger?.info(
    { token_id: id, action: input.action, network_id: input.networkId },
    'attachment token issued',
  );
  return { token, expiresAt, usesLeft: uses };
}

/** Map a stored row to the service record. */
function rowToRecord(row: AttachmentActionTokenRow, usesLeft: number, layerTitle: string): AttachmentTokenRecord {
  return {
    id: row.id,
    action: row.action === 'upload' ? 'upload' : 'download',
    networkId: row.network_id,
    userId: row.user_id,
    keyId: row.key_id,
    layerId: row.layer_id,
    layerTitle,
    attachmentId: row.attachment_id,
    ownerType: (row.owner_type ?? null) as AttachmentOwnerType | null,
    ownerId: row.owner_id,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    maxUses: row.max_uses,
    usesLeft,
  };
}

/**
 * Verify a presented token against the route action/object and spend one use
 * atomically (operation 268fbdbc, order of checks below):
 *
 *   1. hash lookup — `invalid_token`;
 *   2. not expired — `expired_token`;
 *   3. uses left — `token_exhausted`;
 *   4. action/object match — `wrong_action` / `wrong_object`;
 *   5. network match — `network_mismatch`;
 *   6. network still exists — `NOT_FOUND` (`not_found`) BEFORE the first
 *      `openNetworkDb`: a deleted network is a missing object, and opening its
 *      database would recreate the directory tree (ошибка 2c3a42cd);
 *   7. key/user still valid — `key_missing` / `key_disabled` / `user_inactive`;
 *   8. membership — `FORBIDDEN` (no reason);
 *   9. token layer exists — `layer_missing`;
 *  10. object visible in the token layer — `NOT_FOUND` (`not_found`);
 *  11. atomic spend — `token_exhausted` when the race is lost;
 *  12. audit `attachment_token.used` (no token value).
 *
 * The returned record carries the layer title for `req.layerEcho`; the caller
 * installs `req.auth` from the key/user and the request runs IN THE TOKEN
 * LAYER regardless of `Client-Id`.
 */
export function verifyAndConsumeAttachmentToken(
  deps: AttachmentTokenServiceDeps,
  rawToken: string,
  expected: ExpectedAttachmentToken,
): AttachmentTokenRecord {
  const nowMs = deps.now?.() ?? Date.now();
  const row = deps.systemDb.findAttachmentActionTokenByHash(hashAttachmentToken(rawToken));
  if (row === null) {
    rejectToken(deps, 'invalid_token', { action: expected.action, networkId: expected.networkId });
  }
  const tokenId = row.id;

  if (row.expires_at_ms <= nowMs) {
    rejectToken(deps, 'expired_token', { action: expected.action, networkId: expected.networkId, tokenId });
  }
  if (row.uses_left <= 0) {
    rejectToken(deps, 'token_exhausted', { action: expected.action, networkId: expected.networkId, tokenId });
  }

  // --- Action and object -----------------------------------------------------
  if (row.action !== expected.action) {
    rejectToken(deps, 'wrong_action', { action: expected.action, networkId: expected.networkId, tokenId });
  }
  if (expected.action === 'download') {
    if (row.attachment_id !== (expected.attachmentId ?? null)) {
      rejectToken(deps, 'wrong_object', { action: expected.action, networkId: expected.networkId, tokenId });
    }
  } else if (
    row.owner_type !== (expected.ownerType ?? null) ||
    row.owner_id !== (expected.ownerId ?? null)
  ) {
    rejectToken(deps, 'wrong_object', { action: expected.action, networkId: expected.networkId, tokenId });
  }

  // --- Network ---------------------------------------------------------------
  if (row.network_id !== expected.networkId) {
    rejectToken(deps, 'network_mismatch', { action: expected.action, networkId: expected.networkId, tokenId });
  }

  // --- Network still exists, BEFORE any openNetworkDb ------------------------
  // A token outlives its network: `DELETE /admin/networks/:id` removes the
  // registry row, but a previously issued token still points at that id.
  // Without this check the verification path reaches `findTokenLayer`, whose
  // `openNetworkDb` recreates `networks/<id>/`, `data.db` and the migrations
  // (ошибка 2c3a42cd — «unknown network must be 404, not an empty network»).
  if (deps.systemDb.getNetworkById(row.network_id) === null) {
    auditRejection(deps, 'not_found', {
      action: expected.action,
      networkId: expected.networkId,
      tokenId,
    });
    throw new EtnError('NOT_FOUND', 'the network was not found', {
      entity: 'network',
      id: row.network_id,
      reason: 'not_found',
    });
  }

  // --- Key and user, re-checked after issue ---------------------------------
  const key = deps.systemDb.getApiKeyById(row.key_id);
  if (key === null) {
    rejectToken(deps, 'key_missing', { action: expected.action, networkId: expected.networkId, tokenId });
  }
  if (key.disabled) {
    rejectToken(deps, 'key_disabled', { action: expected.action, networkId: expected.networkId, tokenId });
  }
  const user = deps.systemDb.getUserById(row.user_id);
  if (user === null || user.disabled) {
    rejectToken(deps, 'user_inactive', { action: expected.action, networkId: expected.networkId, tokenId });
  }

  // --- Membership (403 WITHOUT a reason; admins hold owner-equivalent access) -
  if (!user.is_admin && deps.systemDb.getMemberRole(user.id, row.network_id) === null) {
    auditRejection(deps, 'not_member', {
      action: expected.action,
      networkId: expected.networkId,
      tokenId,
    });
    throw new EtnError('FORBIDDEN', 'You are not a member of this network. Ask the network owner for access.');
  }

  // --- Token layer, then object visibility in it ----------------------------
  const layer = findTokenLayer(deps, row.network_id, row.layer_id);
  if (layer === null) {
    rejectToken(deps, 'layer_missing', {
      action: expected.action,
      networkId: expected.networkId,
      tokenId,
    });
  }
  const ndb = openNetworkDb(deps.dataDir, row.network_id, deps.logger, row.layer_id);
  if (expected.action === 'download') {
    if (getAttachment(ndb, row.attachment_id!) === null) {
      auditRejection(deps, 'not_found', {
        action: expected.action,
        networkId: expected.networkId,
        tokenId,
      });
      throw new EtnError('NOT_FOUND', 'the attachment was not found', {
        entity: 'attachment',
        id: row.attachment_id,
        reason: 'not_found',
      });
    }
  } else if (!ownerVisible(ndb, row.owner_type as AttachmentOwnerType, row.owner_id!)) {
    auditRejection(deps, 'not_found', {
      action: expected.action,
      networkId: expected.networkId,
      tokenId,
    });
    throw new EtnError('NOT_FOUND', `${row.owner_type} ${row.owner_id} not found`, {
      entity: row.owner_type,
      id: row.owner_id,
      reason: 'not_found',
    });
  }

  // --- Atomic spend ----------------------------------------------------------
  if (!deps.systemDb.consumeAttachmentActionToken(tokenId, nowMs)) {
    rejectToken(deps, 'token_exhausted', { action: expected.action, networkId: expected.networkId, tokenId });
  }
  const usesLeft = row.uses_left - 1;
  deps.systemDb.insertAuditLog({
    category: 'auth',
    action: 'attachment_token.used',
    details: {
      action: row.action,
      network_id: row.network_id,
      token_id: tokenId,
      uses_left: usesLeft,
    },
  });
  deps.logger?.info(
    { token_id: tokenId, action: row.action, network_id: row.network_id, uses_left: usesLeft },
    'attachment token used',
  );
  return rowToRecord(row, usesLeft, layer.title);
}

/** Default sweep interval of the retention job (1 hour, as the event log). */
const DEFAULT_CLEANUP_INTERVAL_MS = 60 * 60 * 1000;

/** Tunables for {@link startAttachmentTokenCleanup} (tests shorten them). */
export interface AttachmentTokenCleanupOptions {
  intervalMs?: number;
  /** Retention after expiry, hours (default 24). */
  retentionHours?: number;
}

/**
 * Start the retention sweep of `attachment_action_tokens`: run once
 * immediately, then every `intervalMs`. Rows live `retentionHours` past
 * `expires_at_ms`; the timer is unref'ed so it never keeps the process alive —
 * the same shape as `startEventLogCleanup` (no new scheduler).
 *
 * @returns a stop function that cancels the interval timer.
 */
export function startAttachmentTokenCleanup(
  systemDb: SystemDb,
  log?: Logger,
  options?: AttachmentTokenCleanupOptions,
): () => void {
  const intervalMs = options?.intervalMs ?? DEFAULT_CLEANUP_INTERVAL_MS;
  const retentionMs =
    (options?.retentionHours ?? ATTACHMENT_TOKEN_DEFAULTS.RETENTION_HOURS) * 60 * 60 * 1000;
  const sweep = (): void => {
    try {
      const removed = systemDb.purgeAttachmentActionTokens(Date.now() - retentionMs);
      if (removed > 0) {
        log?.info({ removed }, 'attachment_action_tokens pruned');
      }
    } catch (err) {
      // A failing sweep must not stop the job (or the server) from retrying.
      log?.warn({ err }, 'attachment_action_tokens prune failed');
    }
  };
  sweep();
  const timer = setInterval(sweep, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
