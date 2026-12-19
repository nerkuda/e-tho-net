/**
 * Unit tests for config validation (task B1).
 *
 * Covers the DoD: missing/invalid configuration surfaces a clear
 * {@link ConfigError} at startup.
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';

import { EtnError } from '@etn/shared';

import { ConfigError, DEFAULT_MCP_SESSION_IDLE_TTL_MS, loadConfig, resolvePublicBaseUrl } from '../src/config.js';

describe('loadConfig', () => {
  it('accepts a minimal valid environment', () => {
    const cfg = loadConfig({ ETN_DATA_DIR: '/tmp/etn-data' });
    assert.equal(cfg.dataDir, path.resolve('/tmp/etn-data'));
    assert.equal(cfg.host, '127.0.0.1');
    assert.equal(cfg.port, 3000);
    assert.equal(cfg.logLevel, 'info');
    assert.equal(cfg.tls, null);
  });

  it('applies host/port/log-level overrides', () => {
    const cfg = loadConfig({
      ETN_DATA_DIR: '/tmp/etn-data',
      ETN_HOST: '0.0.0.0',
      ETN_PORT: '8443',
      ETN_LOG_LEVEL: 'DEBUG',
    });
    assert.equal(cfg.host, '0.0.0.0');
    assert.equal(cfg.port, 8443);
    assert.equal(cfg.logLevel, 'debug');
  });

  it('throws when ETN_DATA_DIR is missing', () => {
    assert.throws(
      () => loadConfig({}),
      (err: unknown) => {
        return err instanceof ConfigError && /ETN_DATA_DIR is required/.test(err.message);
      },
    );
  });

  it('throws when ETN_DATA_DIR is blank', () => {
    assert.throws(
      () => loadConfig({ ETN_DATA_DIR: '   ' }),
      (err: unknown) => err instanceof ConfigError,
    );
  });

  it('throws on non-numeric ETN_PORT', () => {
    assert.throws(
      () => loadConfig({ ETN_DATA_DIR: '/tmp/etn-data', ETN_PORT: 'abc' }),
      (err: unknown) => err instanceof ConfigError && /ETN_PORT/.test(err.message),
    );
  });

  it('throws on out-of-range ETN_PORT', () => {
    assert.throws(
      () => loadConfig({ ETN_DATA_DIR: '/tmp/etn-data', ETN_PORT: '99999' }),
      (err: unknown) => err instanceof ConfigError,
    );
  });

  it('throws when only one of ETN_TLS_CERT/ETN_TLS_KEY is set', () => {
    assert.throws(
      () => loadConfig({ ETN_DATA_DIR: '/tmp/etn-data', ETN_TLS_CERT: '/c.pem' }),
      (err: unknown) => err instanceof ConfigError && /together/.test(err.message),
    );
    assert.throws(
      () => loadConfig({ ETN_DATA_DIR: '/tmp/etn-data', ETN_TLS_KEY: '/k.pem' }),
      (err: unknown) => err instanceof ConfigError,
    );
  });

  it('accepts a TLS pair', () => {
    const cfg = loadConfig({
      ETN_DATA_DIR: '/tmp/etn-data',
      ETN_TLS_CERT: '/c.pem',
      ETN_TLS_KEY: '/k.pem',
    });
    assert.deepEqual(cfg.tls, { cert: '/c.pem', key: '/k.pem' });
  });

  it('throws on invalid ETN_LOG_LEVEL', () => {
    assert.throws(
      () => loadConfig({ ETN_DATA_DIR: '/tmp/etn-data', ETN_LOG_LEVEL: 'verbose' }),
      (err: unknown) => err instanceof ConfigError && /ETN_LOG_LEVEL/.test(err.message),
    );
  });

  it('MCP endpoint is disabled by default', () => {
    const cfg = loadConfig({ ETN_DATA_DIR: '/tmp/etn-data' });
    assert.equal(cfg.mcp.enabled, false);
    assert.equal(cfg.mcp.port, null);
  });

  it('reader pool: sane defaults и разбор ETN_READER_POOL_SIZE / ETN_READER_TASK_TIMEOUT_MS', () => {
    const defaults = loadConfig({ ETN_DATA_DIR: '/tmp/etn-data' });
    assert.ok(defaults.readerPool.size >= 1 && defaults.readerPool.size <= 16);
    assert.equal(defaults.readerPool.taskTimeoutMs, 30_000);

    const cfg = loadConfig({
      ETN_DATA_DIR: '/tmp/etn-data',
      ETN_READER_POOL_SIZE: '3',
      ETN_READER_TASK_TIMEOUT_MS: '5000',
    });
    assert.equal(cfg.readerPool.size, 3);
    assert.equal(cfg.readerPool.taskTimeoutMs, 5000);
  });

  it('reader pool: отвергает недопустимые размер и тайм-аут', () => {
    assert.throws(
      () => loadConfig({ ETN_DATA_DIR: '/tmp/etn-data', ETN_READER_POOL_SIZE: '0' }),
      (err: unknown) => err instanceof ConfigError && /ETN_READER_POOL_SIZE/.test(err.message),
    );
    assert.throws(
      () => loadConfig({ ETN_DATA_DIR: '/tmp/etn-data', ETN_READER_TASK_TIMEOUT_MS: '10' }),
      (err: unknown) => err instanceof ConfigError && /ETN_READER_TASK_TIMEOUT_MS/.test(err.message),
    );
  });

  it('write pool: дефолты и разбор ETN_WRITE_POOL_* (ADR ca3a9218)', () => {
    const defaults = loadConfig({ ETN_DATA_DIR: '/tmp/etn-data' });
    assert.equal(defaults.writePool.size, 2, 'дефолтный размер пула записи — 2');
    assert.equal(defaults.writePool.taskTimeoutMs, 120_000);
    assert.equal(defaults.writePool.idleEvictionMs, 30_000);

    const cfg = loadConfig({
      ETN_DATA_DIR: '/tmp/etn-data',
      ETN_WRITE_POOL_SIZE: '4',
      ETN_WRITE_TASK_TIMEOUT_MS: '5000',
      ETN_WRITE_EVICT_IDLE_MS: '0',
    });
    assert.equal(cfg.writePool.size, 4);
    assert.equal(cfg.writePool.taskTimeoutMs, 5000);
    assert.equal(cfg.writePool.idleEvictionMs, 0);

    // 0 — пул выключен: запись идёт синхронно в главном потоке.
    const off = loadConfig({ ETN_DATA_DIR: '/tmp/etn-data', ETN_WRITE_POOL_SIZE: '0' });
    assert.equal(off.writePool.size, 0);
  });

  it('write pool: отвергает недопустимые настройки', () => {
    // Целые из диапазона 0..16 разбираются (`parseInt`), мусор — ошибка.
    for (const value of ['-1', '17', 'abc']) {
      assert.throws(
        () => loadConfig({ ETN_DATA_DIR: '/tmp/etn-data', ETN_WRITE_POOL_SIZE: value }),
        (err: unknown) => err instanceof ConfigError && /ETN_WRITE_POOL_SIZE/.test(err.message),
      );
    }
    for (const value of ['0', '999', 'abc', String(600_000 + 1)]) {
      assert.throws(
        () => loadConfig({ ETN_DATA_DIR: '/tmp/etn-data', ETN_WRITE_TASK_TIMEOUT_MS: value }),
        (err: unknown) => err instanceof ConfigError && /ETN_WRITE_TASK_TIMEOUT_MS/.test(err.message),
      );
    }
    for (const value of ['-1', 'abc', String(600_000 + 1)]) {
      assert.throws(
        () => loadConfig({ ETN_DATA_DIR: '/tmp/etn-data', ETN_WRITE_EVICT_IDLE_MS: value }),
        (err: unknown) => err instanceof ConfigError && /ETN_WRITE_EVICT_IDLE_MS/.test(err.message),
      );
    }
  });

  it('WAL checkpoint: дефолт раз в минуту, разбор ETN_WAL_CHECKPOINT_INTERVAL_MS', () => {
    const defaults = loadConfig({ ETN_DATA_DIR: '/tmp/etn-data' });
    assert.equal(defaults.walCheckpoint.intervalMs, 60_000);

    const cfg = loadConfig({
      ETN_DATA_DIR: '/tmp/etn-data',
      ETN_WAL_CHECKPOINT_INTERVAL_MS: '5000',
    });
    assert.equal(cfg.walCheckpoint.intervalMs, 5000);

    // 0 — фоновый чекпойнт выключен (чекпойнт при остановке остаётся).
    const off = loadConfig({ ETN_DATA_DIR: '/tmp/etn-data', ETN_WAL_CHECKPOINT_INTERVAL_MS: '0' });
    assert.equal(off.walCheckpoint.intervalMs, 0);
  });

  it('WAL checkpoint: отвергает недопустимый интервал', () => {
    for (const value of ['-1', '999', 'abc', '1.5', String(24 * 60 * 60 * 1000 + 1)]) {
      assert.throws(
        () => loadConfig({ ETN_DATA_DIR: '/tmp/etn-data', ETN_WAL_CHECKPOINT_INTERVAL_MS: value }),
        (err: unknown) =>
          err instanceof ConfigError && /ETN_WAL_CHECKPOINT_INTERVAL_MS/.test(err.message),
      );
    }
  });

  it('accepts ETN_MCP_ENABLED and ETN_MCP_PORT', () => {
    const cfg = loadConfig({
      ETN_DATA_DIR: '/tmp/etn-data',
      ETN_MCP_ENABLED: '1',
      ETN_MCP_PORT: '8787',
    });
    assert.equal(cfg.mcp.enabled, true);
    assert.equal(cfg.mcp.port, 8787);
  });

  it('accepts ETN_MCP_ENABLED=true without a dedicated port', () => {
    const cfg = loadConfig({ ETN_DATA_DIR: '/tmp/etn-data', ETN_MCP_ENABLED: 'true' });
    assert.equal(cfg.mcp.enabled, true);
    assert.equal(cfg.mcp.port, null);
  });

  it('throws on invalid ETN_MCP_PORT', () => {
    assert.throws(
      () => loadConfig({ ETN_DATA_DIR: '/tmp/etn-data', ETN_MCP_PORT: 'abc' }),
      (err: unknown) => err instanceof ConfigError && /ETN_MCP_PORT/.test(err.message),
    );
  });

  // --- ETN_MCP_SESSION_IDLE_TTL_MS (fix: MCP session expired mid-work) ------

  it('MCP session idle TTL defaults to 24 hours', () => {
    const cfg = loadConfig({ ETN_DATA_DIR: '/tmp/etn-data' });
    assert.equal(cfg.mcp.sessionIdleTtlMs, DEFAULT_MCP_SESSION_IDLE_TTL_MS);
    assert.equal(cfg.mcp.sessionIdleTtlMs, 24 * 60 * 60 * 1000);
  });

  it('accepts ETN_MCP_SESSION_IDLE_TTL_MS', () => {
    const cfg = loadConfig({
      ETN_DATA_DIR: '/tmp/etn-data',
      ETN_MCP_SESSION_IDLE_TTL_MS: '600000',
    });
    assert.equal(cfg.mcp.sessionIdleTtlMs, 600_000);
  });

  it('treats an empty ETN_MCP_SESSION_IDLE_TTL_MS as unset', () => {
    const cfg = loadConfig({ ETN_DATA_DIR: '/tmp/etn-data', ETN_MCP_SESSION_IDLE_TTL_MS: '  ' });
    assert.equal(cfg.mcp.sessionIdleTtlMs, DEFAULT_MCP_SESSION_IDLE_TTL_MS);
  });

  it('throws on a non-numeric ETN_MCP_SESSION_IDLE_TTL_MS', () => {
    for (const value of ['abc', '600000ms', '1.5']) {
      assert.throws(
        () => loadConfig({ ETN_DATA_DIR: '/tmp/etn-data', ETN_MCP_SESSION_IDLE_TTL_MS: value }),
        (err: unknown) =>
          err instanceof ConfigError && /ETN_MCP_SESSION_IDLE_TTL_MS/.test(err.message),
      );
    }
  });

  it('throws on an out-of-range ETN_MCP_SESSION_IDLE_TTL_MS', () => {
    for (const value of ['0', '999', '-1000', String(30 * 24 * 60 * 60 * 1000 + 1)]) {
      assert.throws(
        () => loadConfig({ ETN_DATA_DIR: '/tmp/etn-data', ETN_MCP_SESSION_IDLE_TTL_MS: value }),
        (err: unknown) =>
          err instanceof ConfigError && /ETN_MCP_SESSION_IDLE_TTL_MS/.test(err.message),
      );
    }
  });
});

describe('loadConfig: граница внешних путей вложений (079163d8)', () => {
  it('по умолчанию внешние пути запрещены', () => {
    const cfg = loadConfig({ ETN_DATA_DIR: '/tmp/etn-data' });
    assert.equal(cfg.allowExternalAttachmentPaths, false);
    const blank = loadConfig({ ETN_DATA_DIR: '/tmp/etn-data', ETN_ALLOW_EXTERNAL_ATTACHMENT_PATHS: '  ' });
    assert.equal(blank.allowExternalAttachmentPaths, false);
  });

  it('разбирает истинные и ложные значения', () => {
    for (const value of ['1', 'true', 'YES', 'On']) {
      const cfg = loadConfig({
        ETN_DATA_DIR: '/tmp/etn-data',
        ETN_ALLOW_EXTERNAL_ATTACHMENT_PATHS: value,
      });
      assert.equal(cfg.allowExternalAttachmentPaths, true, value);
    }
    for (const value of ['0', 'false', 'NO', 'off']) {
      const cfg = loadConfig({
        ETN_DATA_DIR: '/tmp/etn-data',
        ETN_ALLOW_EXTERNAL_ATTACHMENT_PATHS: value,
      });
      assert.equal(cfg.allowExternalAttachmentPaths, false, value);
    }
  });

  it('мусорное значение — ConfigError на старте', () => {
    for (const value of ['yes please', '2', 'enabled']) {
      assert.throws(
        () =>
          loadConfig({
            ETN_DATA_DIR: '/tmp/etn-data',
            ETN_ALLOW_EXTERNAL_ATTACHMENT_PATHS: value,
          }),
        (err: unknown) =>
          err instanceof ConfigError &&
          /ETN_ALLOW_EXTERNAL_ATTACHMENT_PATHS/.test(err.message),
      );
    }
  });
});

describe('loadConfig: граница внешних путей etnx_file (f4895fc1)', () => {
  it('по умолчанию внешние пути запрещены', () => {
    const cfg = loadConfig({ ETN_DATA_DIR: '/tmp/etn-data' });
    assert.equal(cfg.allowExternalImportPaths, false);
    const blank = loadConfig({ ETN_DATA_DIR: '/tmp/etn-data', ETN_ALLOW_EXTERNAL_IMPORT_PATHS: '  ' });
    assert.equal(blank.allowExternalImportPaths, false);
  });

  it('разбирает истинные и ложные значения', () => {
    for (const value of ['1', 'true', 'YES', 'On']) {
      const cfg = loadConfig({
        ETN_DATA_DIR: '/tmp/etn-data',
        ETN_ALLOW_EXTERNAL_IMPORT_PATHS: value,
      });
      assert.equal(cfg.allowExternalImportPaths, true, value);
    }
    for (const value of ['0', 'false', 'NO', 'off']) {
      const cfg = loadConfig({
        ETN_DATA_DIR: '/tmp/etn-data',
        ETN_ALLOW_EXTERNAL_IMPORT_PATHS: value,
      });
      assert.equal(cfg.allowExternalImportPaths, false, value);
    }
  });

  it('мусорное значение — ConfigError на старте', () => {
    for (const value of ['yes please', '2', 'enabled']) {
      assert.throws(
        () =>
          loadConfig({
            ETN_DATA_DIR: '/tmp/etn-data',
            ETN_ALLOW_EXTERNAL_IMPORT_PATHS: value,
          }),
        (err: unknown) =>
          err instanceof ConfigError && /ETN_ALLOW_EXTERNAL_IMPORT_PATHS/.test(err.message),
      );
    }
  });
});

describe('loadConfig: граница внешних путей destination.etnx_file (7fe66e8e)', () => {
  it('по умолчанию внешние пути запрещены', () => {
    const cfg = loadConfig({ ETN_DATA_DIR: '/tmp/etn-data' });
    assert.equal(cfg.allowExternalExportPaths, false);
    const blank = loadConfig({
      ETN_DATA_DIR: '/tmp/etn-data',
      ETN_ALLOW_EXTERNAL_EXPORT_PATHS: '  ',
    });
    assert.equal(blank.allowExternalExportPaths, false);
  });

  it('разбирает истинные и ложные значения', () => {
    for (const value of ['1', 'true', 'YES', 'On']) {
      const cfg = loadConfig({
        ETN_DATA_DIR: '/tmp/etn-data',
        ETN_ALLOW_EXTERNAL_EXPORT_PATHS: value,
      });
      assert.equal(cfg.allowExternalExportPaths, true, value);
    }
    for (const value of ['0', 'false', 'NO', 'off']) {
      const cfg = loadConfig({
        ETN_DATA_DIR: '/tmp/etn-data',
        ETN_ALLOW_EXTERNAL_EXPORT_PATHS: value,
      });
      assert.equal(cfg.allowExternalExportPaths, false, value);
    }
  });

  it('мусорное значение — ConfigError на старте', () => {
    for (const value of ['yes please', '2', 'enabled']) {
      assert.throws(
        () =>
          loadConfig({
            ETN_DATA_DIR: '/tmp/etn-data',
            ETN_ALLOW_EXTERNAL_EXPORT_PATHS: value,
          }),
        (err: unknown) =>
          err instanceof ConfigError && /ETN_ALLOW_EXTERNAL_EXPORT_PATHS/.test(err.message),
      );
    }
  });
});

describe('loadConfig: публичный адрес сервера (0ba37e4d, требование 63e54320)', () => {
  it('по умолчанию не задан; пустое значение — как незаданное', () => {
    const defaults = loadConfig({ ETN_DATA_DIR: '/tmp/etn-data' });
    assert.equal(defaults.publicBaseUrl, undefined);
    const blank = loadConfig({ ETN_DATA_DIR: '/tmp/etn-data', ETN_PUBLIC_BASE_URL: '   ' });
    assert.equal(blank.publicBaseUrl, undefined);
  });

  it('разбирает http(s)-адрес и нормализует регистр и хвостовой слэш', () => {
    const https = loadConfig({
      ETN_DATA_DIR: '/tmp/etn-data',
      ETN_PUBLIC_BASE_URL: 'HTTPS://KB.Example.COM/',
    });
    assert.equal(https.publicBaseUrl, 'https://kb.example.com');

    // Локальный адрес допустим: команда может выполняться на той же машине.
    const local = loadConfig({
      ETN_DATA_DIR: '/tmp/etn-data',
      ETN_PUBLIC_BASE_URL: 'http://127.0.0.1:3000',
    });
    assert.equal(local.publicBaseUrl, 'http://127.0.0.1:3000');
  });

  it('отвергает путь, запрос, хеш и учётные данные — адрес вставляется в команду', () => {
    for (const value of [
      'https://kb.example.com/api',
      'https://kb.example.com/?x=1',
      'https://kb.example.com/#frag',
      'https://user:pass@kb.example.com',
    ]) {
      assert.throws(
        () => loadConfig({ ETN_DATA_DIR: '/tmp/etn-data', ETN_PUBLIC_BASE_URL: value }),
        (err: unknown) => err instanceof ConfigError && /ETN_PUBLIC_BASE_URL/.test(err.message),
        value,
      );
    }
  });

  it('отвергает не-http(s) схему и не абсолютный URL', () => {
    for (const value of ['ftp://kb.example.com', 'kb.example.com', 'javascript:alert(1)']) {
      assert.throws(
        () => loadConfig({ ETN_DATA_DIR: '/tmp/etn-data', ETN_PUBLIC_BASE_URL: value }),
        (err: unknown) => err instanceof ConfigError && /ETN_PUBLIC_BASE_URL/.test(err.message),
        value,
      );
    }
  });

  it('resolvePublicBaseUrl возвращает настроенный адрес', () => {
    const cfg = loadConfig({
      ETN_DATA_DIR: '/tmp/etn-data',
      ETN_PUBLIC_BASE_URL: 'https://kb.example.com',
    });
    assert.equal(resolvePublicBaseUrl({ config: cfg }), 'https://kb.example.com');
  });

  it('resolvePublicBaseUrl без настройки — INTERNAL с details.setting', () => {
    const cfg = loadConfig({ ETN_DATA_DIR: '/tmp/etn-data' });
    assert.throws(
      () => resolvePublicBaseUrl({ config: cfg }),
      (err: unknown) => {
        if (!(err instanceof EtnError)) return false;
        const details = err.details as { setting?: unknown } | undefined;
        return (
          err.code === 'INTERNAL' &&
          details?.setting === 'ETN_PUBLIC_BASE_URL' &&
          /ETN_PUBLIC_BASE_URL/.test(err.message)
        );
      },
    );
    // Пустая строка в собранном конфиге — тоже «не задан».
    assert.throws(
      () => resolvePublicBaseUrl({ config: { publicBaseUrl: '   ' } }),
      (err: unknown) => err instanceof EtnError && err.code === 'INTERNAL',
    );
  });
});
