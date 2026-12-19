/**
 * Сервис токенов действия обмена файлами (0.17.2, задача 0ba37e4d; сущность
 * fccf782d, операции 268fbdbc / 1f0f3d55 / 2a6d41ad).
 *
 * Проверяется ядро токена: выпуск (предусловия, константы, хранение только
 * SHA-256), матрица отказов проверки, атомарный расход, лимит 50 активных на
 * ключ, read-only, слой, retention и аудит без значения токена.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import { BASE_LAYER_ID, EtnError, type Attachment } from '@etn/shared';

import { generateApiKey, hashApiKey } from '../src/auth/api-key.js';
import { closeNetworkDb, openNetworkDb } from '../src/db/network-db.js';
import {
  createAttachment,
  createAttachmentFileResult,
} from '../src/domain/attachment-service.js';
import {
  hashAttachmentToken,
  isAttachmentActionToken,
  issueAttachmentToken,
  startAttachmentTokenCleanup,
  verifyAndConsumeAttachmentToken,
  type AttachmentTokenServiceDeps,
} from '../src/domain/attachment-token-service.js';
import { createLayer, deleteLayer } from '../src/domain/layer-service.js';
import {
  buildRestContext,
  closeRestContext,
  nativeAvailable,
  type RestTestContext,
} from './rest-helpers.js';

/** Ожидаемый `EtnError` (проверка кода и `details.reason`). */
function tokenError(fn: () => unknown): EtnError {
  try {
    fn();
  } catch (err) {
    assert.ok(err instanceof EtnError, `ожидался EtnError, получено: ${String(err)}`);
    return err;
  }
  assert.fail('ожидался отказ, вызов прошёл');
}

/** Момент истечения токена — TTL 10 минут. */
const TTL_MS = 10 * 60 * 1000;

describe(
  'attachment token service (0ba37e4d)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    let ctx: RestTestContext;
    let keyId: string;

    before(async () => {
      ctx = await buildRestContext();
      keyId = ctx.sys.listApiKeysByUser(ctx.adminId)[0]!.id;
    });

    after(async () => {
      await closeRestContext(ctx);
    });

    /** Доменные зависимости сервиса; `now` — подменяемые часы теста. */
    function deps(now?: () => number): AttachmentTokenServiceDeps {
      return { systemDb: ctx.sys, dataDir: ctx.dataDir, ...(now === undefined ? {} : { now }) };
    }

    /** Серверная копия файла, принадлежащая HOME-мысли сети. */
    function storedFile(content = 'attachment payload', title = 'report.txt'): Attachment {
      const { attachment } = createAttachmentFileResult(
        ctx.ndb,
        'thought',
        ctx.homeId,
        {
          title,
          mime_type: 'text/plain',
          data_base64: Buffer.from(content).toString('base64'),
        },
        ctx.adminId,
      );
      return attachment;
    }

    /** Выпуск токена скачивания для вложения. */
    function issueDownload(
      attachmentId: string,
      layerId: string = BASE_LAYER_ID,
      clock?: () => number,
    ): string {
      return issueAttachmentToken(deps(clock), {
        action: 'download',
        networkId: ctx.networkId,
        userId: ctx.adminId,
        keyId,
        layerId,
        attachmentId,
      }).token;
    }

    /** Второй ключ пользователя (для отказов по ключу и лимита). */
    function apiKeyFor(userId: string, readOnly = false): string {
      const gen = generateApiKey();
      ctx.sys.createApiKey({
        id: randomUUID(),
        userId,
        label: null,
        keyHash: hashApiKey(gen.key),
        keyPrefix: gen.keyPrefix,
        readOnly,
      });
      return ctx.sys.listApiKeysByUser(userId).at(-1)!.id;
    }

    /** Член сети с собственным ключом. */
    function member(name: string): { userId: string; keyId: string } {
      const userId = randomUUID();
      ctx.sys.createUser({ id: userId, username: `${name}-${userId.slice(0, 8)}`, displayName: null });
      ctx.sys.addNetworkMember(ctx.networkId, userId, 'member', ctx.adminId);
      return { userId, keyId: apiKeyFor(userId) };
    }

    it('выпуск: префикс, только SHA-256 в БД, TTL 10 минут, применения 3/1, аудит', () => {
      const attachment = storedFile();
      const before = Date.now();
      const issued = issueAttachmentToken(deps(), {
        action: 'download',
        networkId: ctx.networkId,
        userId: ctx.adminId,
        keyId,
        layerId: BASE_LAYER_ID,
        attachmentId: attachment.id,
      });
      assert.ok(isAttachmentActionToken(issued.token));
      assert.match(issued.token, /^etn_at_[A-Za-z0-9_-]{43}$/);
      assert.equal(issued.usesLeft, 3);

      const row = ctx.sys.findAttachmentActionTokenByHash(hashAttachmentToken(issued.token));
      assert.ok(row !== null, 'строка токена не найдена по SHA-256');
      assert.equal(row.token_hash, hashAttachmentToken(issued.token));
      assert.ok(!row.token_hash.includes(issued.token.slice('etn_at_'.length)));
      assert.equal(row.action, 'download');
      assert.equal(row.max_uses, 3);
      assert.equal(row.uses_left, 3);
      assert.equal(row.attachment_id, attachment.id);
      assert.equal(row.layer_id, BASE_LAYER_ID);
      assert.equal(row.expires_at_ms - Date.parse(row.created_at), TTL_MS);
      assert.ok(row.expires_at_ms >= before + TTL_MS);

      const issuedAudit = ctx.sys
        .queryAudit({ category: 'auth', limit: 200 })
        .filter((entry) => entry.action === 'attachment_token.issued');
      assert.ok(issuedAudit.length > 0, 'нет аудита attachment_token.issued');
      assert.ok(issuedAudit.some((entry) => (entry.details as { token_id?: string }).token_id === row.id));
    });

    it('выпуск upload: применений 1, объект — владелец', () => {
      const issued = issueAttachmentToken(deps(), {
        action: 'upload',
        networkId: ctx.networkId,
        userId: ctx.adminId,
        keyId,
        layerId: BASE_LAYER_ID,
        ownerType: 'thought',
        ownerId: ctx.homeId,
      });
      assert.equal(issued.usesLeft, 1);
      const row = ctx.sys.findAttachmentActionTokenByHash(hashAttachmentToken(issued.token));
      assert.equal(row?.max_uses, 1);
      assert.equal(row?.owner_type, 'thought');
      assert.equal(row?.owner_id, ctx.homeId);
      assert.equal(row?.attachment_id, null);
    });

    it('выпуск: URL-вложение и внешний путь — no_file, отсутствующее — not_found', () => {
      const url = createAttachment(
        ctx.ndb,
        'thought',
        ctx.homeId,
        { kind: 'url', url: 'https://example.com/page', title: 'Page' },
        ctx.adminId,
      );
      const urlError = tokenError(() =>
        issueAttachmentToken(deps(), {
          action: 'download',
          networkId: ctx.networkId,
          userId: ctx.adminId,
          keyId,
          layerId: BASE_LAYER_ID,
          attachmentId: url.id,
        }),
      );
      assert.equal(urlError.code, 'NOT_FOUND');
      assert.equal((urlError.details as { reason?: string }).reason, 'no_file');

      const externalDir = mkdtempSync(path.join(os.tmpdir(), 'etn-token-ext-'));
      try {
        const external = path.join(externalDir, 'outside.txt');
        writeFileSync(external, 'external');
        const externalAttachment = createAttachment(
          ctx.ndb,
          'thought',
          ctx.homeId,
          { kind: 'file', file_path: external, mime_type: 'text/plain' },
          ctx.adminId,
        );
        const externalError = tokenError(() =>
          issueAttachmentToken(deps(), {
            action: 'download',
            networkId: ctx.networkId,
            userId: ctx.adminId,
            keyId,
            layerId: BASE_LAYER_ID,
            attachmentId: externalAttachment.id,
          }),
        );
        assert.equal(externalError.code, 'NOT_FOUND');
        assert.equal((externalError.details as { reason?: string }).reason, 'no_file');
        assert.ok(!JSON.stringify(externalError.details).includes('outside.txt'));
      } finally {
        rmSync(externalDir, { recursive: true, force: true });
      }

      const missing = tokenError(() =>
        issueAttachmentToken(deps(), {
          action: 'download',
          networkId: ctx.networkId,
          userId: ctx.adminId,
          keyId,
          layerId: BASE_LAYER_ID,
          attachmentId: randomUUID(),
        }),
      );
      assert.equal(missing.code, 'NOT_FOUND');
      assert.equal((missing.details as { reason?: string }).reason, 'not_found');
    });

    it('выпуск: неизвестная сеть — 404, неизвестный владелец — not_found', () => {
      const networkError = tokenError(() =>
        issueAttachmentToken(deps(), {
          action: 'download',
          networkId: randomUUID(),
          userId: ctx.adminId,
          keyId,
          layerId: BASE_LAYER_ID,
          attachmentId: randomUUID(),
        }),
      );
      assert.equal(networkError.code, 'NOT_FOUND');

      const ownerError = tokenError(() =>
        issueAttachmentToken(deps(), {
          action: 'upload',
          networkId: ctx.networkId,
          userId: ctx.adminId,
          keyId,
          layerId: BASE_LAYER_ID,
          ownerType: 'thought',
          ownerId: randomUUID(),
        }),
      );
      assert.equal(ownerError.code, 'NOT_FOUND');
      assert.equal((ownerError.details as { reason?: string }).reason, 'not_found');
    });

    it('выпуск: read-only ключ upload — FORBIDDEN read_only_key, download разрешён', () => {
      const readOnlyKeyId = apiKeyFor(ctx.adminId, true);
      const error = tokenError(() =>
        issueAttachmentToken(deps(), {
          action: 'upload',
          networkId: ctx.networkId,
          userId: ctx.adminId,
          keyId: readOnlyKeyId,
          layerId: BASE_LAYER_ID,
          ownerType: 'thought',
          ownerId: ctx.homeId,
        }),
      );
      assert.equal(error.code, 'FORBIDDEN');
      assert.equal((error.details as { reason?: string }).reason, 'read_only_key');

      const download = issueAttachmentToken(deps(), {
        action: 'download',
        networkId: ctx.networkId,
        userId: ctx.adminId,
        keyId: readOnlyKeyId,
        layerId: BASE_LAYER_ID,
        attachmentId: storedFile().id,
      });
      assert.ok(download.token.startsWith('etn_at_'));
    });

    it('выпуск: не-член сети — 403 без reason, слой отсутствует — layer_missing', () => {
      const stranger = randomUUID();
      ctx.sys.createUser({ id: stranger, username: `stranger-${stranger.slice(0, 8)}`, displayName: null });
      const strangerKeyId = apiKeyFor(stranger);
      const membership = tokenError(() =>
        issueAttachmentToken(deps(), {
          action: 'download',
          networkId: ctx.networkId,
          userId: stranger,
          keyId: strangerKeyId,
          layerId: BASE_LAYER_ID,
          attachmentId: storedFile().id,
        }),
      );
      assert.equal(membership.code, 'FORBIDDEN');
      assert.equal(membership.details, undefined);

      const layerError = tokenError(() =>
        issueAttachmentToken(deps(), {
          action: 'download',
          networkId: ctx.networkId,
          userId: ctx.adminId,
          keyId,
          layerId: randomUUID(),
          attachmentId: storedFile().id,
        }),
      );
      assert.equal(layerError.code, 'UNAUTHORIZED');
      assert.equal((layerError.details as { reason?: string }).reason, 'layer_missing');
    });

    it('проверка: успешное применение, остаток и значение не в БД/аудите', () => {
      const attachment = storedFile();
      const token = issueDownload(attachment.id);
      const record = verifyAndConsumeAttachmentToken(deps(), token, {
        action: 'download',
        networkId: ctx.networkId,
        attachmentId: attachment.id,
      });
      assert.equal(record.action, 'download');
      assert.equal(record.layerId, BASE_LAYER_ID);
      assert.equal(record.layerTitle.length > 0, true);
      assert.equal(record.usesLeft, 2);
      assert.equal(record.attachmentId, attachment.id);

      const used = ctx.sys
        .queryAudit({ category: 'auth', limit: 200 })
        .filter((entry) => entry.action === 'attachment_token.used');
      assert.ok(used.length > 0);
      assert.ok(!JSON.stringify(used).includes(token));
    });

    it('проверка: истечение, исчерпание, гонка — token_exhausted', () => {
      const attachment = storedFile();
      let clock = Date.parse('2026-01-01T00:00:00Z');
      const token = issueDownload(attachment.id, BASE_LAYER_ID, () => clock);
      clock += TTL_MS + 1;
      const expired = tokenError(() =>
        verifyAndConsumeAttachmentToken(deps(() => clock), token, {
          action: 'download',
          networkId: ctx.networkId,
          attachmentId: attachment.id,
        }),
      );
      assert.equal(expired.code, 'UNAUTHORIZED');
      assert.equal((expired.details as { reason?: string }).reason, 'expired_token');
      // Строка не удалена при выпуске/истечении: причина различима.
      assert.ok(ctx.sys.findAttachmentActionTokenByHash(hashAttachmentToken(token)) !== null);

      const fresh = issueDownload(attachment.id);
      for (let i = 0; i < 3; i++) {
        verifyAndConsumeAttachmentToken(deps(), fresh, {
          action: 'download',
          networkId: ctx.networkId,
          attachmentId: attachment.id,
        });
      }
      const exhausted = tokenError(() =>
        verifyAndConsumeAttachmentToken(deps(), fresh, {
          action: 'download',
          networkId: ctx.networkId,
          attachmentId: attachment.id,
        }),
      );
      assert.equal((exhausted.details as { reason?: string }).reason, 'token_exhausted');

      // Атомарность: у upload-токена остаток 1, второй расход проигрывает.
      const upload = issueAttachmentToken(deps(), {
        action: 'upload',
        networkId: ctx.networkId,
        userId: ctx.adminId,
        keyId,
        layerId: BASE_LAYER_ID,
        ownerType: 'thought',
        ownerId: ctx.homeId,
      });
      const row = ctx.sys.findAttachmentActionTokenByHash(hashAttachmentToken(upload.token))!;
      assert.equal(ctx.sys.consumeAttachmentActionToken(row.id, Date.now()), true);
      assert.equal(ctx.sys.consumeAttachmentActionToken(row.id, Date.now()), false);
      const race = tokenError(() =>
        verifyAndConsumeAttachmentToken(deps(), upload.token, {
          action: 'upload',
          networkId: ctx.networkId,
          ownerType: 'thought',
          ownerId: ctx.homeId,
        }),
      );
      assert.equal((race.details as { reason?: string }).reason, 'token_exhausted');
    });

    it('проверка: матрица — invalid/ wrong_action/ wrong_object/ network_mismatch', () => {
      const attachment = storedFile();
      const other = storedFile('other');
      const invalid = tokenError(() =>
        verifyAndConsumeAttachmentToken(deps(), 'etn_at_unknown', {
          action: 'download',
          networkId: ctx.networkId,
          attachmentId: attachment.id,
        }),
      );
      assert.equal((invalid.details as { reason?: string }).reason, 'invalid_token');

      const downloadToken = issueDownload(attachment.id);
      const wrongAction = tokenError(() =>
        verifyAndConsumeAttachmentToken(deps(), downloadToken, {
          action: 'upload',
          networkId: ctx.networkId,
          ownerType: 'thought',
          ownerId: ctx.homeId,
        }),
      );
      assert.equal((wrongAction.details as { reason?: string }).reason, 'wrong_action');

      const wrongObject = tokenError(() =>
        verifyAndConsumeAttachmentToken(deps(), downloadToken, {
          action: 'download',
          networkId: ctx.networkId,
          attachmentId: other.id,
        }),
      );
      assert.equal((wrongObject.details as { reason?: string }).reason, 'wrong_object');

      const wrongNetwork = tokenError(() =>
        verifyAndConsumeAttachmentToken(deps(), downloadToken, {
          action: 'download',
          networkId: randomUUID(),
          attachmentId: attachment.id,
        }),
      );
      assert.equal((wrongNetwork.details as { reason?: string }).reason, 'network_mismatch');

      const uploadToken = issueAttachmentToken(deps(), {
        action: 'upload',
        networkId: ctx.networkId,
        userId: ctx.adminId,
        keyId,
        layerId: BASE_LAYER_ID,
        ownerType: 'thought',
        ownerId: ctx.homeId,
      }).token;
      const wrongOwner = tokenError(() =>
        verifyAndConsumeAttachmentToken(deps(), uploadToken, {
          action: 'upload',
          networkId: ctx.networkId,
          ownerType: 'thought',
          ownerId: randomUUID(),
        }),
      );
      assert.equal((wrongOwner.details as { reason?: string }).reason, 'wrong_object');
    });

    it('проверка: ключ отключён/удалён, пользователь деактивирован', () => {
      const first = member('token-key');
      const attachment = storedFile();
      const issue = (userId: string, tokenKeyId: string): string =>
        issueAttachmentToken(deps(), {
          action: 'download',
          networkId: ctx.networkId,
          userId,
          keyId: tokenKeyId,
          layerId: BASE_LAYER_ID,
          attachmentId: attachment.id,
        }).token;

      const disabledToken = issue(first.userId, first.keyId);
      ctx.sys.disableApiKey(first.keyId);
      const disabled = tokenError(() =>
        verifyAndConsumeAttachmentToken(deps(), disabledToken, {
          action: 'download',
          networkId: ctx.networkId,
          attachmentId: attachment.id,
        }),
      );
      assert.equal((disabled.details as { reason?: string }).reason, 'key_disabled');

      const second = member('token-user');
      const inactiveToken = issue(second.userId, second.keyId);
      ctx.sys.updateUser(second.userId, { displayName: null, isAdmin: false, disabled: true });
      const inactive = tokenError(() =>
        verifyAndConsumeAttachmentToken(deps(), inactiveToken, {
          action: 'download',
          networkId: ctx.networkId,
          attachmentId: attachment.id,
        }),
      );
      assert.equal((inactive.details as { reason?: string }).reason, 'user_inactive');

      const third = member('token-deleted');
      const missingToken = issue(third.userId, third.keyId);
      ctx.sys.deleteUser(third.userId);
      const missing = tokenError(() =>
        verifyAndConsumeAttachmentToken(deps(), missingToken, {
          action: 'download',
          networkId: ctx.networkId,
          attachmentId: attachment.id,
        }),
      );
      assert.equal((missing.details as { reason?: string }).reason, 'key_missing');
    });

    it('проверка: членство пропало — 403 без reason', () => {
      const gone = member('token-membership');
      const attachment = storedFile();
      const token = issueAttachmentToken(deps(), {
        action: 'download',
        networkId: ctx.networkId,
        userId: gone.userId,
        keyId: gone.keyId,
        layerId: BASE_LAYER_ID,
        attachmentId: attachment.id,
      }).token;
      ctx.sys.removeNetworkMember(ctx.networkId, gone.userId);
      const forbidden = tokenError(() =>
        verifyAndConsumeAttachmentToken(deps(), token, {
          action: 'download',
          networkId: ctx.networkId,
          attachmentId: attachment.id,
        }),
      );
      assert.equal(forbidden.code, 'FORBIDDEN');
      assert.equal(forbidden.details, undefined);
    });

    it('слой: токен работает в своём слое и отвергается после удаления слоя', () => {
      const layer = createLayer(ctx.ndb, {
        parentId: BASE_LAYER_ID,
        title: 'Token layer',
        createdBy: ctx.adminId,
      });
      const layerNdb = openNetworkDb(ctx.dataDir, ctx.networkId, undefined, layer.id);
      let attachment: Attachment;
      try {
        attachment = createAttachmentFileResult(
          layerNdb,
          'thought',
          ctx.homeId,
          { title: 'in-layer.txt', mime_type: 'text/plain', data_base64: Buffer.from('x').toString('base64') },
          ctx.adminId,
        ).attachment;
      } finally {
        closeNetworkDb(ctx.networkId, layer.id);
      }
      const token = issueDownload(attachment.id, layer.id);
      const record = verifyAndConsumeAttachmentToken(deps(), token, {
        action: 'download',
        networkId: ctx.networkId,
        attachmentId: attachment.id,
      });
      assert.equal(record.layerId, layer.id);
      assert.equal(record.layerTitle, 'Token layer');

      const doomed = createLayer(ctx.ndb, {
        parentId: BASE_LAYER_ID,
        title: 'Doomed layer',
        createdBy: ctx.adminId,
      });
      const uploadToken = issueAttachmentToken(deps(), {
        action: 'upload',
        networkId: ctx.networkId,
        userId: ctx.adminId,
        keyId,
        layerId: doomed.id,
        ownerType: 'thought',
        ownerId: ctx.homeId,
      }).token;
      deleteLayer(ctx.ndb, doomed.id, undefined, 0);
      const missing = tokenError(() =>
        verifyAndConsumeAttachmentToken(deps(), uploadToken, {
          action: 'upload',
          networkId: ctx.networkId,
          ownerType: 'thought',
          ownerId: ctx.homeId,
        }),
      );
      assert.equal((missing.details as { reason?: string }).reason, 'layer_missing');
    });

    it('лимит 50 активных на ключ: 51-й — RATE_LIMITED, после расхода выпуск снова работает', () => {
      const owner = member('token-limit');
      const attachment = storedFile();
      const issue = (): string =>
        issueAttachmentToken(deps(), {
          action: 'download',
          networkId: ctx.networkId,
          userId: owner.userId,
          keyId: owner.keyId,
          layerId: BASE_LAYER_ID,
          attachmentId: attachment.id,
        }).token;
      const tokens: string[] = [];
      for (let i = 0; i < 50; i++) tokens.push(issue());
      const error = tokenError(() => issue());
      assert.equal(error.code, 'RATE_LIMITED');
      assert.equal((error.details as { limit?: number }).limit, 50);

      // Один исчерпанный токен освобождает место: лимит считается запросом,
      // а не предварительной чисткой.
      for (let i = 0; i < 3; i++) {
        verifyAndConsumeAttachmentToken(deps(), tokens[0]!, {
          action: 'download',
          networkId: ctx.networkId,
          attachmentId: attachment.id,
        });
      }
      assert.ok(issue().startsWith('etn_at_'));
    });

    it('retention: уборка удаляет строки старше 24 часов после истечения, не при выпуске', () => {
      const attachment = storedFile();
      const token = issueDownload(attachment.id);
      // Повторный выпуск строку не удаляет.
      issueDownload(attachment.id);
      assert.ok(ctx.sys.findAttachmentActionTokenByHash(hashAttachmentToken(token)) !== null);

      const now = Date.now();
      const oldId = randomUUID();
      const freshId = randomUUID();
      const insert = (id: string, expiresAtMs: number): void => {
        ctx.sys.insertAttachmentActionToken({
          id,
          token_hash: `test-${id}`,
          action: 'download',
          network_id: ctx.networkId,
          user_id: ctx.adminId,
          key_id: keyId,
          layer_id: BASE_LAYER_ID,
          attachment_id: attachment.id,
          owner_type: null,
          owner_id: null,
          created_at: new Date(expiresAtMs - TTL_MS).toISOString(),
          expires_at: new Date(expiresAtMs).toISOString(),
          expires_at_ms: expiresAtMs,
          max_uses: 3,
          uses_left: 3,
        });
      };
      insert(oldId, now - 25 * 60 * 60 * 1000);
      insert(freshId, now - 1 * 60 * 60 * 1000);
      const stop = startAttachmentTokenCleanup(ctx.sys, undefined, { intervalMs: 60_000 });
      try {
        assert.equal(ctx.sys.findAttachmentActionTokenByHash(`test-${oldId}`), null);
        assert.ok(ctx.sys.findAttachmentActionTokenByHash(`test-${freshId}`) !== null);
      } finally {
        stop();
      }
    });

    it('аудит: категория auth, причины отказов, без значения токена и ключа API', () => {
      const attachment = storedFile();
      const token = issueDownload(attachment.id);
      tokenError(() =>
        verifyAndConsumeAttachmentToken(deps(), token, {
          action: 'download',
          networkId: ctx.networkId,
          attachmentId: randomUUID(),
        }),
      );
      tokenError(() =>
        verifyAndConsumeAttachmentToken(deps(), 'etn_at_bogus', {
          action: 'download',
          networkId: ctx.networkId,
          attachmentId: attachment.id,
        }),
      );
      const entries = ctx.sys.queryAudit({ category: 'auth', limit: 500 });
      const rejected = entries.filter((entry) => entry.action === 'attachment_token.rejected');
      assert.ok(rejected.some((entry) => (entry.details as { reason?: string }).reason === 'wrong_object'));
      assert.ok(rejected.some((entry) => (entry.details as { reason?: string }).reason === 'invalid_token'));
      const serialised = JSON.stringify(entries);
      assert.ok(!serialised.includes(token), 'значение токена попало в audit_log');
      assert.ok(!serialised.includes(ctx.adminKey), 'ключ API попал в audit_log');
      // Категории справочника не расширялись: все записи токена — `auth`.
      for (const action of ['attachment_token.issued', 'attachment_token.used', 'attachment_token.rejected']) {
        for (const entry of entries.filter((item) => item.action === action)) {
          assert.equal(entry.category, 'auth');
        }
      }
    });
  },
);
