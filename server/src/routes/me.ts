/**
 * Self-service user & API-key routes (task B12, 03-server-api.md §3).
 *
 *   GET    /api/v1/me              — current user (no secrets)
 *   PATCH  /api/v1/me              — edit own profile (display_name only)
 *   GET    /api/v1/me/keys         — list own keys (prefix only)
 *   POST   /api/v1/me/keys         — create a key, full key returned once (201)
 *   PATCH  /api/v1/me/keys/:id     — edit a key's write rate limit (O8)
 *   DELETE /api/v1/me/keys/:id     — revoke an own key (204)
 *   GET    /api/v1/users/me/settings       — all server-level user settings
 *   PUT    /api/v1/users/me/settings/:key  — set one server-level user setting
 *
 * The `/users/me/settings` pair (task f57524ab, ADR 3a829d25) stores L3s
 * settings — per-user values shared by all networks and devices of the user on
 * this server (table `_system.db.user_settings`, spec «/api/v1/users/me/settings»).
 *
 * Registered under the `/api/v1` prefix by the server factory. The auth
 * preHandler runs first; the idempotency preHandler is attached to the
 * mutating endpoints so client retries are safe.
 */

import { randomUUID } from 'node:crypto';

import type { FastifyInstance, FastifyPluginAsync, FastifyRequest } from 'fastify';

import type {
  ApiKeyWithSecret,
  CreateApiKeyInput,
  CurrentUser,
  UpdateApiKeyInput,
  User,
  UserSettingsMap,
} from '@etn/shared';

import {
  EtnError,
  normalizeLanguageTag,
  UI_MODES,
  UI_THEME_NAMES,
  USER_SETTING_KEY,
} from '@etn/shared';

/** Max length of `users.display_name`; mirrors the schema CHECK. */
const DISPLAY_NAME_MAX_LENGTH = 200;

/**
 * Max length of one `keymap_overrides` chord string (requirement 1bcec79e):
 * headroom for future key names, not a chord grammar — the server does not
 * parse chords at all (ADR 0011f77a). The longest canonical dispatcher chord
 * (`Ctrl+Shift+Alt+Meta+ArrowLeft`) fits twice over.
 */
const KEYMAP_OVERRIDE_CHORD_MAX_LENGTH = 64;

/** Control characters never belong to a chord (C0, DEL, C1 — requirement 1bcec79e). */
const CONTROL_CHARACTERS_RE = /\p{Cc}/u;

/** Keys this server understands; anything else is a client/server mismatch. */
const KNOWN_USER_SETTING_KEYS = new Set<string>(Object.values(USER_SETTING_KEY));

/** Body of `PATCH /me`. */
interface PatchMeBody {
  display_name?: unknown;
}

/** Shape returned by `PATCH /me` and `GET /me` (subset of {@link User}). */
function currentUserDto(user: User): CurrentUser {
  return {
    id: user.id,
    username: user.username,
    display_name: user.display_name,
    is_admin: user.is_admin,
  };
}

import { generateApiKey, hashApiKey } from '../auth/api-key.js';
import { parseRest, RestUserSettingKey } from '../contracts.js';
import { sendCreated, sendList, sendSuccess } from '../http/responses.js';

/** Body of `POST /me/keys`. */
type CreateKeyBody = CreateApiKeyInput;

/** Body of `PATCH /me/keys/:id`. */
type UpdateKeyBody = UpdateApiKeyInput;

/** Path params for `DELETE /me/keys/:id`. */
interface KeyIdParams {
  id: string;
}

/**
 * Validate a `max_writes_per_minute` value from a request body. Accepts `null`
 * (clear/inherit the server default) or a positive integer; anything else
 * raises `VALIDATION_ERROR`.
 */
export function parseMaxWritesPerMinute(value: unknown, requestId?: string): number | null {
  if (value === null) {
    return null;
  }
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new EtnError(
      'VALIDATION_ERROR',
      'max_writes_per_minute must be a positive integer or null.',
      { field: 'max_writes_per_minute' },
      requestId,
    );
  }
  return value;
}

/**
 * Validate the `keymap_overrides` map (entity 32d98a28, requirement 1bcec79e).
 *
 * Only the STRUCTURE is checked: the value is a JSON object (not `null`, not an
 * array), keys are non-empty strings, values are non-empty strings no longer
 * than {@link KEYMAP_OVERRIDE_CHORD_MAX_LENGTH} without control characters.
 * Anything else is `VALIDATION_ERROR` (422).
 *
 * The chord grammar and the existence of an `actionId` are the client's zone
 * (ADR 0011f77a): the server knows no action registry and must not duplicate
 * one, so the value is stored verbatim — no canonicalisation, no trimming. The
 * client sends the full map (ADR c4ea4ea8 §6), so bogus/unknown `actionId`s are
 * kept as they came (requirement 6bb82d4e); the server never merges or filters.
 */
function validateKeymapOverrides(value: unknown, requestId: string): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new EtnError(
      'VALIDATION_ERROR',
      'keymap_overrides must be a JSON object "actionId → chord".',
      { field: 'value' },
      requestId,
    );
  }
  for (const [actionId, chord] of Object.entries(value as Record<string, unknown>)) {
    if (actionId === '') {
      throw new EtnError(
        'VALIDATION_ERROR',
        'keymap_overrides keys must be non-empty action ids.',
        { field: 'value', actionId },
        requestId,
      );
    }
    if (typeof chord !== 'string' || chord === '') {
      throw new EtnError(
        'VALIDATION_ERROR',
        `Chord of action "${actionId}" must be a non-empty string.`,
        { field: 'value', actionId },
        requestId,
      );
    }
    if (chord.length > KEYMAP_OVERRIDE_CHORD_MAX_LENGTH || CONTROL_CHARACTERS_RE.test(chord)) {
      throw new EtnError(
        'VALIDATION_ERROR',
        `Chord of action "${actionId}" must not exceed ` +
          `${KEYMAP_OVERRIDE_CHORD_MAX_LENGTH} characters or contain control characters.`,
        { field: 'value', actionId },
        requestId,
      );
    }
  }
  return value;
}

/**
 * Validate the `value` of a server-level user setting (`PUT /users/me/settings/:key`).
 *
 * The `value` field is mandatory. The key must be one this server version
 * knows (`USER_SETTING_KEY`): an unknown key is a client/server version
 * mismatch and is rejected instead of being stored opaquely (task 3b1716e3).
 * Known keys get a value check: `ui_theme` — a name from `UI_THEME_NAMES`,
 * `ui_mode` — `light | dark`; `null` on either clears the value (the client
 * reads it as unset), `app_language` — BCP-47/null (ADR daab6ac4),
 * `keymap_overrides` — a flat JSON map «actionId → chord» checked for structure
 * only (ADR 0011f77a, see {@link validateKeymapOverrides}),
 * `comment_hotkeys` — a JSON map «command → combination» (legacy rule: string
 * values only, no length/emptiness checks). A violation is a
 * `VALIDATION_ERROR` (HTTP 422), same as `app_language`.
 *
 * Returns the value to store: known keys may canonicalise it (the language tag
 * of `app_language` is normalised to BCP-47 canonical form — ADR daab6ac4).
 */
export function validateUserSettingValue(key: string, value: unknown, requestId: string): unknown {
  if (!KNOWN_USER_SETTING_KEYS.has(key)) {
    throw new EtnError(
      'VALIDATION_ERROR',
      `Unknown user setting key "${key}".`,
      { field: 'key', key },
      requestId,
    );
  }
  if (value === undefined) {
    throw new EtnError('VALIDATION_ERROR', 'value is required.', { field: 'value' }, requestId);
  }
  if (key === USER_SETTING_KEY.UI_THEME) {
    if (value === null) return null;
    if (typeof value === 'string' && (UI_THEME_NAMES as readonly string[]).includes(value)) {
      return value;
    }
    throw new EtnError(
      'VALIDATION_ERROR',
      `ui_theme must be one of: ${UI_THEME_NAMES.join(', ')}.`,
      { field: 'value', value, allowed: [...UI_THEME_NAMES] },
      requestId,
    );
  }
  if (key === USER_SETTING_KEY.UI_MODE) {
    if (value === null) return null;
    if (typeof value === 'string' && (UI_MODES as readonly string[]).includes(value)) {
      return value;
    }
    throw new EtnError(
      'VALIDATION_ERROR',
      `ui_mode must be one of: ${UI_MODES.join(', ')}.`,
      { field: 'value', value, allowed: [...UI_MODES] },
      requestId,
    );
  }
  if (key === USER_SETTING_KEY.APP_LANGUAGE) {
    if (value === null) return null;
    const language = normalizeLanguageTag(value);
    if (language === null) {
      throw new EtnError(
        'VALIDATION_ERROR',
        'app_language must be null or a valid BCP-47 language tag.',
        { field: 'value', value },
        requestId,
      );
    }
    return language;
  }
  if (key === USER_SETTING_KEY.KEYMAP_OVERRIDES) {
    return validateKeymapOverrides(value, requestId);
  }
  if (key !== USER_SETTING_KEY.COMMENT_HOTKEYS) {
    return value;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new EtnError(
      'VALIDATION_ERROR',
      'comment_hotkeys must be a JSON object "command → combination".',
      { field: 'value' },
      requestId,
    );
  }
  for (const [command, combination] of Object.entries(value as Record<string, unknown>)) {
    if (typeof combination !== 'string') {
      throw new EtnError(
        'VALIDATION_ERROR',
        `Combination of command "${command}" must be a string.`,
        { field: 'value', command },
        requestId,
      );
    }
  }
  return value;
}

/** Build the public DTO of an existing key (no secret). */
function keyPublicDto(k: {
  id: string;
  user_id: string;
  label: string | null;
  prefix: string;
  read_only: boolean;
  max_writes_per_minute: number | null;
  disabled: boolean;
  created_at: string;
  last_used_at: string | null;
}) {
  return {
    id: k.id,
    user_id: k.user_id,
    label: k.label,
    prefix: k.prefix,
    read_only: k.read_only,
    max_writes_per_minute: k.max_writes_per_minute,
    disabled: k.disabled,
    created_at: k.created_at,
    last_used_at: k.last_used_at,
  };
}

/** `/api/v1/me*` route plugin. */
export const meRoutes: FastifyPluginAsync = async (app: FastifyInstance) => {
  app.get('/me', { preHandler: [app.authPreHandler] }, async (req: FastifyRequest, reply) => {
    const user = req.auth!.user;
    sendSuccess(reply, currentUserDto(user));
  });

  app.patch(
    '/me',
    { preHandler: [app.authPreHandler, app.idempotency.preHandler] },
    async (req: FastifyRequest, reply) => {
      const me = req.auth!.user;
      const body = (req.body ?? {}) as PatchMeBody;
      const previousDisplayName = me.display_name;

      let nextDisplayName: string | null;
      if (body.display_name === null) {
        nextDisplayName = null;
      } else if (typeof body.display_name === 'string') {
        const trimmed = body.display_name.trim();
        if (trimmed.length > DISPLAY_NAME_MAX_LENGTH) {
          throw new EtnError(
            'VALIDATION_ERROR',
            `The name must not exceed ${DISPLAY_NAME_MAX_LENGTH} characters.`,
            { field: 'display_name' },
            req.id,
          );
        }
        nextDisplayName = trimmed === '' ? null : trimmed;
      } else if (body.display_name === undefined) {
        nextDisplayName = me.display_name;
      } else {
        throw new EtnError(
          'VALIDATION_ERROR',
          'The display_name field must be a string or null.',
          { field: 'display_name' },
          req.id,
        );
      }

      if (nextDisplayName === previousDisplayName) {
        sendSuccess(reply, currentUserDto(me));
        return;
      }

      app.systemDb.updateUser(me.id, {
        displayName: nextDisplayName,
        isAdmin: me.is_admin,
        disabled: me.disabled,
      });
      app.systemDb.insertAuditLog({
        actorUserId: me.id,
        category: 'user',
        action: 'user.update',
        targetType: 'user',
        targetId: me.id,
        details: {
          display_name: nextDisplayName,
          previous_display_name: previousDisplayName,
          self: true,
        },
      });

      const updated = app.systemDb.getUserById(me.id);
      if (updated === null) {
        // Should not happen — we just updated an existing user.
        throw new EtnError('INTERNAL', 'Failed to read the updated user.', undefined, req.id);
      }
      sendSuccess(reply, currentUserDto(updated));
    },
  );

  app.get('/me/keys', { preHandler: [app.authPreHandler] }, async (req: FastifyRequest, reply) => {
    const keys = app.systemDb.listApiKeysByUser(req.auth!.user.id);
    const data = keys.map(keyPublicDto);
    sendList(reply, data, data.length, 0, data.length);
  });

  app.post(
    '/me/keys',
    { preHandler: [app.authPreHandler, app.idempotency.preHandler] },
    async (req: FastifyRequest, reply) => {
      const body = (req.body ?? {}) as CreateKeyBody;
      const label = typeof body.label === 'string' ? body.label.trim() || null : null;
      const readOnly = body.read_only === true;
      const maxWritesPerMinute =
        body.max_writes_per_minute === undefined
          ? null
          : parseMaxWritesPerMinute(body.max_writes_per_minute, req.id);

      const gen = generateApiKey();
      const apiKey = app.systemDb.createApiKey({
        id: randomUUID(),
        userId: req.auth!.user.id,
        label,
        keyHash: hashApiKey(gen.key),
        keyPrefix: gen.keyPrefix,
        readOnly,
        maxWritesPerMinute,
      });
      app.systemDb.insertAuditLog({
        actorUserId: req.auth!.user.id,
        category: 'user',
        action: 'api_key.create',
        targetType: 'api_key',
        targetId: apiKey.id,
        details: {
          label,
          read_only: readOnly,
          max_writes_per_minute: maxWritesPerMinute,
          self: true,
        },
      });
      const dto: ApiKeyWithSecret = { ...keyPublicDto(apiKey), key: gen.key };
      sendCreated(reply, dto);
    },
  );

  app.patch(
    '/me/keys/:id',
    { preHandler: [app.authPreHandler, app.idempotency.preHandler] },
    async (req: FastifyRequest, reply) => {
      const { id: keyId } = req.params as KeyIdParams;
      const key = app.systemDb.getApiKeyById(keyId);
      if (key === null || key.user_id !== req.auth!.user.id) {
        // Do not leak ownership: treat a foreign key as not-found.
        throw new EtnError('NOT_FOUND', 'Key not found.', undefined, req.id);
      }
      const body = (req.body ?? {}) as UpdateKeyBody;
      if (!('max_writes_per_minute' in body)) {
        throw new EtnError(
          'VALIDATION_ERROR',
          'The max_writes_per_minute field is required (a number or null).',
          { field: 'max_writes_per_minute' },
          req.id,
        );
      }
      const maxWritesPerMinute = parseMaxWritesPerMinute(body.max_writes_per_minute, req.id);
      app.systemDb.updateApiKeyMaxWrites(keyId, maxWritesPerMinute);
      app.systemDb.insertAuditLog({
        actorUserId: req.auth!.user.id,
        category: 'user',
        action: 'api_key.update',
        targetType: 'api_key',
        targetId: keyId,
        details: { max_writes_per_minute: maxWritesPerMinute, self: true },
      });
      const updated = app.systemDb.getApiKeyById(keyId)!;
      sendSuccess(reply, keyPublicDto(updated));
    },
  );

  app.delete(
    '/me/keys/:id',
    { preHandler: [app.authPreHandler, app.idempotency.preHandler] },
    async (req: FastifyRequest, reply) => {
      const { id: keyId } = req.params as KeyIdParams;
      const key = app.systemDb.getApiKeyById(keyId);
      if (key === null) {
        throw new EtnError('NOT_FOUND', 'Key not found.', undefined, req.id);
      }
      if (key.user_id !== req.auth!.user.id) {
        // Do not leak ownership: treat a foreign key as not-found.
        throw new EtnError('NOT_FOUND', 'Key not found.', undefined, req.id);
      }
      app.systemDb.disableApiKey(keyId);
      app.systemDb.insertAuditLog({
        actorUserId: req.auth!.user.id,
        category: 'user',
        action: 'api_key.revoke',
        targetType: 'api_key',
        targetId: keyId,
        details: { self: true },
      });
      reply.code(204).send();
    },
  );

  // --- L3s server-level user settings (task f57524ab, ADR 3a829d25) --------

  app.get(
    '/users/me/settings',
    { preHandler: [app.authPreHandler] },
    async (req: FastifyRequest, reply) => {
      const settings: UserSettingsMap = {};
      for (const entry of app.systemDb.listUserSettings(req.auth!.user.id)) {
        settings[entry.key] = entry.value;
      }
      sendSuccess(reply, settings);
    },
  );

  app.put(
    '/users/me/settings/:key',
    { preHandler: [app.authPreHandler, app.idempotency.preHandler] },
    async (req: FastifyRequest, reply) => {
      const { key } = parseRest(RestUserSettingKey, req);
      const body = (req.body ?? {}) as { value?: unknown };
      const value = validateUserSettingValue(key, body.value, req.id);
      app.systemDb.setUserSetting(req.auth!.user.id, key, value);
      sendSuccess(reply, { key, value });
    },
  );
};
