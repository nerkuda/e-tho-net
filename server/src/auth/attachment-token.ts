/**
 * Dispatcher of the attachment action tokens on the two file-exchange routes
 * (task 0ba37e4d; operation 268fbdbc; revision 2026-12-15).
 *
 * A `Bearer etn_at_…` value is resolved by the token branch; any other Bearer
 * goes to the regular `app.authPreHandler` unchanged. The dispatcher is
 * installed as a route-level **`onRequest` hook** and replaces
 * `app.authPreHandler` on those routes: Fastify parses the body before
 * `preHandler`, so a token branch that ran there would fall through to the
 * general preHandler and be rejected as `malformed_token`.
 *
 * The token branch itself registers its own failures: the general preHandler
 * would have counted a malformed value in the `__noprefix__` bucket, while this
 * dispatcher only counts `invalid_token` (token not found) — in its own bucket
 * `bucketKey(ip, 'etn_at_')`, so token guessing never mixes with API-key
 * buckets. Other rejections belong to an existing token and do not feed the
 * limiter.
 *
 * Upload ordering (revision 2026-12-15): a JSON body is `wrong_action` (no use
 * spent — the token opens the multipart branch only); a non-multipart
 * `Content-Type` is `415` (no use spent); multipart runs the matrix, then
 * spends the use atomically and only then parses the body — so 413 (busboy) and
 * 422 (no `file` part) do spend the single use.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import {
  ATTACHMENT_TOKEN_DEFAULTS,
  EtnError,
  type ApiKey,
  type AttachmentOwnerType,
  type User,
} from '@etn/shared';

import { extractBearerToken, readClientId } from '../http/context.js';
import { sendEtnError } from '../http/errors.js';
import type { Logger } from '../logger.js';
import type { SystemDb } from '../db/system-db.js';
import {
  isAttachmentActionToken,
  verifyAndConsumeAttachmentToken,
  type AttachmentTokenAction,
  type AttachmentTokenRecord,
} from '../domain/attachment-token-service.js';
import {
  recordAuthFailure,
  replyAuthFailure,
  requestIp,
  type AuthPreHandlerFn,
} from './auth-middleware.js';
import { AuthRateLimiter, bucketKey } from './rate-limiter.js';

declare module 'fastify' {
  interface FastifyRequest {
    /**
     * Verified action token of this request, or `null` when the request was
     * authenticated with an API key (or has not authenticated yet). The upload
     * route uses it to check that the token branch is active.
     */
    attachmentActionToken: AttachmentTokenRecord | null;
  }
}

/** Idempotently register the `attachmentActionToken` request decorator. */
export function ensureAttachmentTokenDecorator(app: FastifyInstance): void {
  if (app.hasRequestDecorator('attachmentActionToken')) {
    return;
  }
  app.decorateRequest('attachmentActionToken', null);
}

/** Dependencies of the dispatcher (the service deps plus the auth plumbing). */
export interface AttachmentTokenDispatcherDeps {
  systemDb: SystemDb;
  dataDir: string;
  logger: Logger;
  /** Shared brute-force limiter (`app.rateLimiter`). */
  rateLimiter: AuthRateLimiter;
  /** The regular API-key preHandler — the non-token branch. */
  fallback: AuthPreHandlerFn;
}

/** Which exchange the route opens, and (upload) its owner kind. */
export interface AttachmentTokenDispatcherOptions {
  action: AttachmentTokenAction;
  /** Owner kind of the upload route (`thought` / `link` / `publication`). */
  ownerType?: AttachmentOwnerType;
}

/** Owner id of the upload route / attachment id of the download route. */
function targetId(req: FastifyRequest): string {
  const params = req.params as { id?: unknown };
  return typeof params.id === 'string' ? params.id : '';
}

/** Network id of the matched route. */
function networkIdOf(req: FastifyRequest): string {
  const params = req.params as { networkId?: unknown };
  return typeof params.networkId === 'string' ? params.networkId : '';
}

/** Lower-case request `content-type` (empty when absent). */
function requestContentType(req: FastifyRequest): string {
  const raw = req.headers['content-type'];
  return typeof raw === 'string' ? raw.toLowerCase() : '';
}

/** Reason carried by an `EtnError` in `details.reason`, when present. */
function errorReason(err: unknown): string | null {
  if (!(err instanceof EtnError)) return null;
  const details = err.details;
  if (typeof details !== 'object' || details === null) return null;
  const reason = (details as { reason?: unknown }).reason;
  return typeof reason === 'string' ? reason : null;
}

/**
 * Build the route-level `onRequest` hook for one target route.
 *
 * The hook never accepts an API key in the token branch and never accepts a
 * token on any other route (there the general preHandler answers
 * `wrong_action` — see `auth-middleware`).
 */
export function createAttachmentTokenDispatcher(
  deps: AttachmentTokenDispatcherDeps,
  options: AttachmentTokenDispatcherOptions,
): AuthPreHandlerFn {
  return async function attachmentTokenDispatcher(
    req: FastifyRequest,
    reply: FastifyReply,
  ): Promise<void> {
    const raw = extractBearerToken(req.headers);
    if (!isAttachmentActionToken(raw)) {
      await deps.fallback(req, reply);
      return;
    }

    const ip = requestIp(req);
    const bucket = bucketKey(ip, ATTACHMENT_TOKEN_DEFAULTS.PREFIX);

    // --- Ban check BEFORE the token is parsed (06-auth.md §9) ----------------
    if (deps.rateLimiter.isBanned(bucket)) {
      const retryAfter = deps.rateLimiter.retryAfterSeconds(bucket);
      deps.systemDb.insertAuditLog({
        category: 'auth',
        action: 'rate_limited',
        details: { ip, key_prefix: ATTACHMENT_TOKEN_DEFAULTS.PREFIX },
      });
      deps.logger.warn(
        { ip, request_id: req.id, retry_after: retryAfter },
        'auth: attachment token rate-limited (banned)',
      );
      reply.header('retry-after', String(retryAfter));
      sendEtnError(
        reply,
        'RATE_LIMITED',
        'Too many failed attachment action token attempts. Try again later.',
        { retry_after_seconds: retryAfter },
        req.id,
      );
      return;
    }

    const networkId = networkIdOf(req);
    const id = targetId(req);

    // --- Upload body branch: JSON is wrong_action, non-multipart is 415 ------
    // Both happen BEFORE the matrix and spend no use: the token opens exactly
    // one multipart upload, and a request Fastify cannot parse as multipart was
    // never the action the token grants.
    if (options.action === 'upload') {
      const contentType = requestContentType(req);
      if (contentType.startsWith('application/json')) {
        deps.systemDb.insertAuditLog({
          category: 'auth',
          action: 'attachment_token.rejected',
          details: { reason: 'wrong_action', action: 'upload', network_id: networkId },
        });
        sendEtnError(
          reply,
          'UNAUTHORIZED',
          'The attachment action token opens the multipart upload only. Request a new command from MCP (etn.ops attachments.upload).',
          { reason: 'wrong_action' },
          req.id,
        );
        return;
      }
      if (!contentType.startsWith('multipart/form-data')) {
        // 415 by the request Content-Type. `sendEtnError` maps the code to 422,
        // so the explicit status rides in `details.status` (the canonical
        // transport honours it); the token is not spent.
        throw new EtnError(
          'VALIDATION_ERROR',
          'multipart/form-data is required for an attachment upload.',
          { status: 415, reason: 'unsupported_media_type' },
        );
      }
    }

    let record: AttachmentTokenRecord;
    try {
      record = verifyAndConsumeAttachmentToken(deps, raw, {
        action: options.action,
        networkId,
        attachmentId: options.action === 'download' ? id : undefined,
        ownerType: options.ownerType,
        ownerId: options.action === 'upload' ? id : undefined,
      });
    } catch (err) {
      // `invalid_token` is the only refusal that feeds the token bucket: the
      // rest belong to an existing token (revision 2026-12-15).
      if (errorReason(err) === 'invalid_token') {
        const result = recordAuthFailure(
          deps.systemDb,
          deps.rateLimiter,
          deps.logger,
          bucket,
          ip,
          ATTACHMENT_TOKEN_DEFAULTS.PREFIX,
          'invalid_token',
          req.id,
        );
        replyAuthFailure(reply, req.id, result, {
          message:
            'Invalid attachment action token. Request a new command from MCP (etn.ops attachments.download / attachments.upload).',
          reason: 'invalid_token',
        });
        return;
      }
      // The service already wrote `attachment_token.rejected`; the global
      // handler renders its canonical 401/403/404 with `details.reason`.
      throw err;
    }

    // --- Install the request context: the token layer wins over Client-Id ----
    // `Client-Id` is still recorded as the event actor tag, but it has no say
    // in the layer: `layerEcho` is already the token layer, so
    // `resolveRequestLayer` never looks at the REST session (requirement
    // e29146c5).
    const resolved = readAuthOfToken(deps, record, readClientId(req.headers));
    req.auth = resolved;
    req.attachmentActionToken = record;
    req.layerEcho = { id: record.layerId, title: record.layerTitle };
  };
}

/**
 * Build the auth context from the (already re-verified) key/user of the token.
 * The service has just checked both; a disappearance here is a race and is
 * reported with the matrix reason rather than a generic 500.
 */
function readAuthOfToken(
  deps: AttachmentTokenDispatcherDeps,
  record: AttachmentTokenRecord,
  clientId: string | null,
): { user: User; keyId: string; keyReadOnly: boolean; keyPrefix: string; clientId: string | null } {
  const key: ApiKey | null = deps.systemDb.getApiKeyById(record.keyId);
  const user: User | null = deps.systemDb.getUserById(record.userId);
  if (key === null) {
    throw new EtnError('UNAUTHORIZED', 'The API key that issued this token no longer exists.', {
      reason: 'key_missing',
    });
  }
  if (user === null || user.disabled) {
    throw new EtnError('UNAUTHORIZED', 'The user who issued this token is inactive.', {
      reason: 'user_inactive',
    });
  }
  return {
    user,
    keyId: key.id,
    keyReadOnly: key.read_only,
    keyPrefix: key.prefix,
    clientId,
  };
}
