/**
 * Unit tests for {@link RealtimeClient} (task G6).
 *
 * A real `ws` {@link WebSocketServer} is spun up on an ephemeral port so the
 * handshake, resume handshake, event/last_seq propagation, `resume.stale`,
 * ping/pong and the close-code branching (4401/4404 vs reconnect) are exercised
 * end-to-end without any real ETN server. The 7f4cef31 block additionally
 * covers the receive-idle watchdog (half-open sockets after OS sleep) and
 * `forceReconnect` (system resume / network online). `LocalDb` is stubbed
 * in-memory so the tests do not depend on the better-sqlite3 native build.
 */
import assert from 'node:assert/strict';
import net from 'node:net';
import { afterEach, describe, it } from 'node:test';

import { WebSocketServer, type WebSocket } from 'ws';

import {
  RealtimeClient,
  normaliseWsUrl,
  type RealtimeStatus,
  type RealtimeStatusDetail,
} from '../src/main/net/ws-client.js';
import type { LocalDb } from '../src/main/db/local-db.js';

/** In-memory `LocalDb` stub: only `getMeta`/`setMeta` are used by the WS client. */
function makeFakeDb(initial: Record<string, string> = {}): LocalDb {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    getMeta: (key: string) => store.get(key) ?? null,
    setMeta: (key: string, value: string) => {
      store.set(key, value);
    },
  } as unknown as LocalDb;
}

/** Promise that resolves after `ms` (used to let async socket events settle). */
function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Resolves once `cond()` turns true, polling every 15 ms (deadline `ms`).
 * Used instead of fixed sleeps where a watchdog/reconnect races with asserts.
 * The deadline only turns a hung client into a readable failure; it is NOT a
 * timing budget (under full-suite CPU load a reconnect attempt can lag well
 * past a second, so the ceiling is generous like `waitForReconnectDetail`).
 */
async function until(cond: () => boolean, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > deadline) {
      throw new Error(`condition not met within ${ms}ms`);
    }
    await wait(15);
  }
}

/**
 * Управляемые таймеры для детерминированной проверки receive-idle watchdog:
 * время клиента идёт только шагами `advance(ms)`, срабатывают лишь таймеры с
 * наступившим сроком (в порядке срока). Сетевые кадры при этом реальные (`ws`
 * на петлевом порту): тест сам задаёт, когда идёт время и когда приходит кадр,
 * поэтому не соревнуется с циклом событий под полной прогонкой.
 */
function makeManualTimers(): {
  now: () => number;
  advance: (ms: number) => void;
  setTimeoutFn: typeof setTimeout;
  clearTimeoutFn: typeof clearTimeout;
} {
  let now = 0;
  let nextId = 1;
  const pending = new Map<number, { at: number; fn: () => void }>();
  const setTimeoutFn = ((fn: () => void, ms?: number) => {
    const id = nextId++;
    pending.set(id, { at: now + Number(ms ?? 0), fn });
    return id as unknown as NodeJS.Timeout;
  }) as unknown as typeof setTimeout;
  const clearTimeoutFn = ((handle: NodeJS.Timeout) => {
    pending.delete(handle as unknown as number);
  }) as unknown as typeof clearTimeout;
  const advance = (ms: number): void => {
    const target = now + ms;
    for (;;) {
      let dueId: number | null = null;
      let dueAt = Number.POSITIVE_INFINITY;
      for (const [id, timer] of pending) {
        if (timer.at > target) continue;
        if (timer.at < dueAt || (timer.at === dueAt && (dueId === null || id < dueId))) {
          dueAt = timer.at;
          dueId = id;
        }
      }
      if (dueId === null) break;
      const timer = pending.get(dueId)!;
      pending.delete(dueId);
      now = timer.at;
      timer.fn();
    }
    now = target;
  };
  return { now: () => now, advance, setTimeoutFn, clearTimeoutFn };
}

/**
 * Waits for the NEXT `reconnecting` status carrying `detail`, driven by the
 * `status` EVENT rather than by polling (flake 292a365c). The state is
 * transient: a planned-restart reconnect is immediate, so `connected` follows
 * within a few milliseconds, and a 15 ms poll loop can miss the whole window
 * (the test then waits out its deadline although the client behaved correctly).
 * A `reconnecting` transition with a DIFFERENT detail rejects at once, so the
 * mutation «no server-restart detail» fails fast instead of waiting out the
 * diagnostic ceiling. The ceiling exists only to turn a hung client into a
 * readable failure; it is not a timing budget for the reconnect itself.
 */
function waitForReconnectDetail(
  client: RealtimeClient,
  detail: RealtimeStatusDetail,
  observed: () => string,
  timeoutMs = 10_000,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let timer: NodeJS.Timeout | null = null;
    const cleanup = (): void => {
      if (timer !== null) clearTimeout(timer);
      client.offTyped('status', onStatus);
    };
    const onStatus = (status: RealtimeStatus, nextDetail?: RealtimeStatusDetail): void => {
      if (status !== 'reconnecting') return;
      if (nextDetail === detail) {
        cleanup();
        resolve();
        return;
      }
      cleanup();
      reject(
        new Error(
          `reconnecting с detail «${nextDetail ?? 'нет'}» вместо «${detail}»; ${observed()}`,
        ),
      );
    };
    timer = setTimeout(() => {
      cleanup();
      reject(
        new Error(
          `detail «${detail}» не выставлен за ${timeoutMs} мс; текущее состояние: ` +
            `${client.getStatus()}/${client.getStatusDetail() ?? 'нет'}; ${observed()}`,
        ),
      );
    }, timeoutMs);
    // Never hold the process alive on the diagnostic timer alone.
    timer.unref?.();
    client.onTyped('status', onStatus);
  });
}

/** Builds a client pointing at `serverUrl`. Also registers a `disconnect()`
 * teardown so that a test failure (which skips the explicit `client.disconnect()`)
 * does not leave the watchdog/reconnect loop running into the next test, where
 * the cumulative reconnect attempts would surface as an unhandled
 * `Превышен лимит попыток реконнекта real-time` error. */
function makeClient(
  serverUrl: string,
  db: LocalDb,
  networkId: string | null = 'net1',
  opts: {
    random?: () => number;
    idleTimeoutMs?: number;
    silenceThresholdMs?: number;
    probeDeadlineMs?: number;
    handshakeTimeoutMs?: number;
    offlineAfterMs?: number;
    fastReconnectWindowMs?: number;
    now?: () => number;
    setTimeoutFn?: typeof setTimeout;
    clearTimeoutFn?: typeof clearTimeout;
  } = {},
): RealtimeClient {
  const client = new RealtimeClient({
    baseUrl: serverUrl,
    getApiKey: async () => 'etn_testkey',
    getClientId: () => 'cid-aaa',
    getNetworkId: () => networkId,
    localDb: db,
    random: opts.random ?? (() => 0),
    idleTimeoutMs: opts.idleTimeoutMs,
    silenceThresholdMs: opts.silenceThresholdMs,
    probeDeadlineMs: opts.probeDeadlineMs,
    handshakeTimeoutMs: opts.handshakeTimeoutMs,
    offlineAfterMs: opts.offlineAfterMs,
    fastReconnectWindowMs: opts.fastReconnectWindowMs,
    now: opts.now,
    setTimeout: opts.setTimeoutFn,
    clearTimeout: opts.clearTimeoutFn,
  });
  teardowns.push(async () => {
    // Defensive: never throw out of a teardown — would mask the real failure.
    try {
      client.disconnect();
    } catch {
      // best effort
    }
  });
  return client;
}

/** Spins up a WebSocket server on an ephemeral port. */
function startServer(): Promise<{
  server: WebSocketServer;
  url: string;
  close: () => Promise<void>;
}> {
  return new Promise((resolve) => {
    const server = new WebSocketServer({ port: 0 });
    server.on('listening', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolve({
        server,
        url: `ws://127.0.0.1:${port}`,
        // Force-close every live connection first, otherwise `server.close()`
        // hangs waiting for lingering sockets and the test process never exits.
        close: () => {
          for (const ws of server.clients) ws.terminate();
          return new Promise<void>((res, rej) => {
            server.close((err) => (err ? rej(err) : res()));
          });
        },
      });
    });
  });
}

/**
 * Resolves with the next server-side socket once the client connects. MUST be
 * created before calling `connect()`. The returned socket has a `messages` array
 * collecting every text frame the client sends (e.g. the `resume` handshake).
 */
function nextConnection(server: WebSocketServer): Promise<WebSocket & { messages: string[] }> {
  return new Promise((resolve) => {
    server.once('connection', (ws) => {
      const messages: string[] = [];
      ws.on('message', (data) => messages.push(data.toString()));
      resolve(Object.assign(ws, { messages }) as WebSocket & { messages: string[] });
    });
  });
}

/** Tracks every server-side socket opened so a test can force-close them. */
function trackSockets(server: WebSocketServer): WebSocket[] {
  const sockets: WebSocket[] = [];
  server.on('connection', (ws) => sockets.push(ws));
  return sockets;
}

/**
 * Resolves once the client's `resume` handshake frame has landed on the
 * server-side socket. Deterministic replacement for a fixed sleep: the resume
 * is sent right after `open`, so under load a `wait(20)` could observe the
 * socket before the frame arrived (flake `85657ee0`).
 */
function waitForResume(ws: WebSocket & { messages: string[] }): Promise<void> {
  return until(() => ws.messages.some((m) => m.includes('"type":"resume"')));
}

const teardowns: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (teardowns.length) {
    const fn = teardowns.pop()!;
    await fn();
  }
});

describe('RealtimeClient — handshake & resume', () => {
  it('sends resume with the stored last_seq on open', async () => {
    const { server, url, close } = await startServer();
    teardowns.push(close);
    const db = makeFakeDb({ last_seq: JSON.stringify({ net1: 41 }) });

    const conn = nextConnection(server);
    const client = makeClient(url, db);
    client.connect();
    const ws = await conn;
    await waitForResume(ws);

    const resumes = ws.messages.map((m) => JSON.parse(m) as { type: string; last_seq: number });
    assert.ok(
      resumes.some((m) => m.type === 'resume' && m.last_seq === 41),
      `${JSON.stringify(resumes)}`,
    );
    client.disconnect();
  });

  it('sends last_seq=0 when the client has no prior position', async () => {
    const { server, url, close } = await startServer();
    teardowns.push(close);
    const db = makeFakeDb({});

    const conn = nextConnection(server);
    const client = makeClient(url, db);
    client.connect();
    const ws = await conn;
    await waitForResume(ws);

    const resumes = ws.messages.map((m) => JSON.parse(m) as { type: string; last_seq: number });
    assert.ok(resumes.some((m) => m.type === 'resume' && m.last_seq === 0));
    client.disconnect();
  });

  it('forwards Authorization and Client-Id headers and network_id query', async () => {
    const { server, url, close } = await startServer();
    teardowns.push(close);
    const db = makeFakeDb({});

    const connInfo = new Promise<{
      url: string;
      auth: string | undefined;
      cid: string | undefined;
    }>((resolve) => {
      const header = (v: string | string[] | undefined): string | undefined =>
        Array.isArray(v) ? v[0] : v;
      server.once('connection', (_ws, req) => {
        resolve({
          url: req.url ?? '',
          auth: header(req.headers['authorization']),
          cid: header(req.headers['client-id']),
        });
      });
    });

    const client = makeClient(url, db, 'net-xyz');
    client.connect();
    const info = await connInfo;
    assert.ok(info.url.includes('network_id=net-xyz'), info.url);
    assert.ok(info.url.includes('client_id=cid-aaa'), info.url);
    assert.equal(info.auth, 'Bearer etn_testkey');
    assert.equal(info.cid, 'cid-aaa');
    client.disconnect();
  });
});

describe('RealtimeClient — events & last_seq', () => {
  it('emits received events and advances last_seq in the store', async () => {
    const { server, url, close } = await startServer();
    teardowns.push(close);
    const db = makeFakeDb({});
    const client = makeClient(url, db);

    const events: unknown[] = [];
    client.onTyped('event', (e) => events.push(e));

    const conn = nextConnection(server);
    client.connect();
    const ws = await conn;

    const evt = {
      type: 'thought.created',
      seq: 7,
      ts: '2026-08-13T00:00:00.000Z',
      actor: { user_id: 'u1', client_id: 'other' },
      network_id: 'net1',
      audience: 'network',
      data: { thought: { id: 't1' } },
    };
    ws.send(JSON.stringify(evt));
    await until(() => events.length >= 1);

    assert.equal(events.length, 1);
    assert.deepEqual(events[0], evt);
    assert.equal(client.getLastSeq('net1'), 7);
    client.disconnect();
  });

  it('never rewinds last_seq on an out-of-order (older) seq', () => {
    const db = makeFakeDb({ last_seq: JSON.stringify({ net1: 10 }) });
    const client = makeClient('ws://127.0.0.1:1', db); // no real connect needed
    client.setLastSeq('net1', 5); // older
    assert.equal(client.getLastSeq('net1'), 10);
  });

  it('answers an application-level ping with pong', async () => {
    const { server, url, close } = await startServer();
    teardowns.push(close);
    const db = makeFakeDb({});
    const client = makeClient(url, db);

    const conn = nextConnection(server);
    client.connect();
    const ws = await conn;
    // Let the client send its resume first so the only remaining frame is the pong.
    await waitForResume(ws);
    ws.messages.length = 0;

    ws.send(JSON.stringify({ type: 'ping' }));
    await until(() => ws.messages.some((m) => m.includes('"type":"pong"')));

    const replies = ws.messages.map((m) => JSON.parse(m) as { type: string });
    assert.ok(
      replies.some((m) => m.type === 'pong'),
      JSON.stringify(replies),
    );
    client.disconnect();
  });

  it('emits stale on resume.stale and advances last_seq to the server head', async () => {
    const { server, url, close } = await startServer();
    teardowns.push(close);
    const db = makeFakeDb({});
    const client = makeClient(url, db);

    let staleSeq: number | undefined;
    client.onTyped('stale', (seq) => (staleSeq = seq));

    const conn = nextConnection(server);
    client.connect();
    const ws = await conn;

    ws.send(JSON.stringify({ type: 'resume.stale', last_seq: 9001 }));
    await until(() => staleSeq === 9001);

    assert.equal(staleSeq, 9001);
    assert.equal(client.getLastSeq('net1'), 9001);
    client.disconnect();
  });
});

describe('RealtimeClient — close codes & reconnect', () => {
  it('emits unauthorized and does NOT reconnect on close 4401', async () => {
    const { server, url, close } = await startServer();
    teardowns.push(close);
    const db = makeFakeDb({});
    const client = makeClient(url, db);

    const sockets = trackSockets(server);
    const events: string[] = [];
    client.onTyped('unauthorized', () => events.push('unauthorized'));
    client.onTyped('status', (s) => events.push(`status:${s}`));

    const conn = nextConnection(server);
    client.connect();
    await conn;
    await until(() => client.getStatus() === 'connected');

    sockets[0]!.close(4401, 'nope');
    await until(() => client.getStatus() === 'offline' && events.includes('unauthorized'));

    assert.ok(events.includes('unauthorized'));
    assert.ok(events.includes('status:offline'));
    assert.equal(sockets.length, 1);
    assert.equal(client.getStatus(), 'offline');
  });

  it('emits not-found and does NOT reconnect on close 4404', async () => {
    const { server, url, close } = await startServer();
    teardowns.push(close);
    const db = makeFakeDb({});
    const client = makeClient(url, db);

    const sockets = trackSockets(server);
    let notFound = false;
    client.onTyped('not-found', () => (notFound = true));

    const conn = nextConnection(server);
    client.connect();
    await conn;
    await until(() => client.getStatus() === 'connected');

    sockets[0]!.close(4404, 'gone');
    await until(() => notFound && client.getStatus() === 'offline');

    assert.equal(notFound, true);
    assert.equal(sockets.length, 1);
    assert.equal(client.getStatus(), 'offline');
  });

  it('reconnects with a fresh resume after a non-terminal close', async () => {
    const { server, url, close } = await startServer();
    teardowns.push(close);
    const db = makeFakeDb({ last_seq: JSON.stringify({ net1: 33 }) });
    const client = makeClient(url, db, 'net1', { random: () => 0 }); // jitter=0 → instant

    const connections = trackSockets(server);
    const resumes: number[] = [];
    server.on('connection', (ws) => {
      ws.on('message', (data) => {
        const msg = JSON.parse(data.toString()) as { type: string; last_seq?: number };
        if (msg.type === 'resume' && typeof msg.last_seq === 'number') {
          resumes.push(msg.last_seq);
        }
      });
    });

    const firstConn = nextConnection(server);
    client.connect();
    await firstConn;
    assert.equal(connections.length, 1);

    // Force a non-terminal close. Client must reconnect and resend resume(33).
    connections[0]!.close(1001, 'server restart');
    // Ждём не только факт второго соединения, но и кадр `resume` на нём:
    // между accept и приходом первого кадра под нагрузкой есть зазор.
    await until(() => connections.length >= 2 && resumes.includes(33));

    assert.ok(resumes.includes(33), `expected resume with last_seq=33, got ${resumes.join(',')}`);
    assert.ok(
      connections.length >= 2,
      `expected a reconnect, saw ${connections.length} connections`,
    );
    client.disconnect();
  });
});

describe('RealtimeClient — receive-idle watchdog & forceReconnect (defect 7f4cef31)', () => {
  it('terminates a silent (half-open) socket after the idle timeout and reconnects with resume', async () => {
    const { server, url, close } = await startServer();
    teardowns.push(close);
    const db = makeFakeDb({ last_seq: JSON.stringify({ net1: 12 }) });
    // Запас idleTimeoutMs нужен не самой проверке (watchdog обязан сработать на
    // тишину), а окну наблюдения после connect: статус connected и «соединение
    // ещё одно» нельзя проверять гонкой с таймером watchdog под нагрузкой.
    const client = makeClient(url, db, 'net1', { idleTimeoutMs: 1_000 });

    const statuses: string[] = [];
    client.onTyped('status', (s) => statuses.push(s));
    const errors: Error[] = [];
    client.onTyped('error', (e) => errors.push(e));
    const events: unknown[] = [];
    client.onTyped('event', (e) => events.push(e));

    const connections = trackSockets(server);
    const conn1 = nextConnection(server);
    const conn2 = nextConnection(server); // collects frames from the reconnect
    const evt = {
      type: 'thought.created',
      seq: 13,
      ts: '2026-08-26T00:00:00.000Z',
      actor: { user_id: 'u1', client_id: 'other' },
      network_id: 'net1',
      audience: 'network',
      data: { thought: { id: 't1' } },
    };
    // The replacement connection must be fully functional: deliver an event
    // the moment it opens (no race with the next watchdog cycle — the frame
    // goes out at handshake time, milliseconds after the client's `open`).
    server.on('connection', (ws) => {
      if (connections.indexOf(ws) === 1) ws.send(JSON.stringify(evt));
    });
    client.connect();
    await conn1;
    await until(() => client.getStatus() === 'connected');
    assert.equal(connections.length, 1);
    assert.equal(client.getStatus(), 'connected');

    // The server stays SILENT — simulating a half-open socket after OS sleep:
    // no close frame ever arrives and no frames are delivered, so neither
    // 'close' nor 'error' would fire without the watchdog.
    await until(() => connections.length >= 2);
    assert.ok(statuses.includes('reconnecting'), statuses.join(','));
    assert.ok(
      errors.some((e) => /half-open/i.test(e.message)),
      errors.map((e) => e.message).join('; '),
    );

    // A fresh resume with the persisted last_seq was sent on the new socket,
    // and the replayed event went through: emitted and last_seq advanced.
    const ws2 = await conn2;
    await waitForResume(ws2);
    await until(() => events.length >= 1);
    assert.equal(client.getLastSeq('net1'), 13);
    client.disconnect();
  });

  it('does NOT kill the connection while frames keep arriving', async () => {
    const { server, url, close } = await startServer();
    teardowns.push(close);
    const db = makeFakeDb({});
    // Управляемые таймеры: время клиента идёт только шагами теста, поэтому
    // проверка сброса watchdog детерминирована и не зависит от загрузки CPU.
    // idleTimeoutMs снова мал (100 мс): за окно 6 кадров × 30 мс = 180 мс
    // клиент проживает дольше порога, так что пропуск сброса хотя бы одним
    // кадром взводит срабатывание watchdog и роняет тест.
    const clock = makeManualTimers();
    const client = makeClient(url, db, 'net1', {
      idleTimeoutMs: 100,
      random: () => 0,
      now: clock.now,
      setTimeoutFn: clock.setTimeoutFn,
      clearTimeoutFn: clock.clearTimeoutFn,
    });
    const errors: Error[] = [];
    client.onTyped('error', (e) => errors.push(e));

    const connections = trackSockets(server);
    const conn = nextConnection(server);
    client.connect();
    const ws = await conn;
    await until(() => client.getStatus() === 'connected');
    await waitForResume(ws);

    // Any frame resets the watchdog — the server-side app ping is answered with pong.
    let pongs = 0;
    for (let i = 0; i < 6; i += 1) {
      clock.advance(30);
      assert.equal(
        errors.length,
        0,
        `watchdog сработал после ${i} кадров (сброс по кадру сломан): ` +
          errors.map((e) => e.message).join('; '),
      );
      assert.equal(connections.length, 1);
      ws.send(JSON.stringify({ type: 'ping' }));
      pongs += 1;
      await until(() => ws.messages.filter((m) => m.includes('"type":"pong"')).length >= pongs);
    }
    // Итог: 180 мс > 100 мс — watchdog не сработал, соединение одно.
    assert.equal(errors.length, 0);
    assert.equal(connections.length, 1);

    // Silence resumes the countdown → the watchdog fires now: последний кадр
    // пришёл на 180 мс, дедлайн — 180 + 100 = 280 мс.
    clock.advance(100);
    assert.ok(
      errors.some((e) => e.message.includes('нет данных от сервера')),
      `watchdog не сработал на тишине: ${errors.map((e) => e.message).join('; ') || 'ошибок нет'}`,
    );
    // Оборванный сокет проходит штатный close → переподключение через 500 мс
    // (random() = 0); виртуальное время двигает тест.
    await until(() => client.getStatus() === 'reconnecting');
    clock.advance(500);
    await until(() => connections.length >= 2);
    client.disconnect();
  });

  it('forceReconnect drops a live socket immediately and resumes without backoff', async () => {
    const { server, url, close } = await startServer();
    teardowns.push(close);
    const db = makeFakeDb({ last_seq: JSON.stringify({ net1: 5 }) });
    const client = makeClient(url, db);

    const connections = trackSockets(server);
    const conn1 = nextConnection(server);
    const conn2 = nextConnection(server);
    client.connect();
    await conn1;
    await until(() => client.getStatus() === 'connected');
    assert.equal(connections.length, 1);

    client.forceReconnect(); // e.g. powerMonitor 'resume'
    const ws2 = await conn2;
    // Ждём и кадр `resume` (он уходит после `open`), и статус connected:
    // фикс. пауза после accept под нагрузкой видела ещё `reconnecting`.
    await waitForResume(ws2);
    await until(() => client.getStatus() === 'connected');

    assert.equal(connections.length, 2);
    assert.equal(client.getStatus(), 'connected');
    const resumes = ws2.messages.map((m) => JSON.parse(m) as { type: string; last_seq?: number });
    assert.ok(
      resumes.some((m) => m.type === 'resume' && m.last_seq === 5),
      JSON.stringify(resumes),
    );
    client.disconnect();
  });

  it('forceReconnect is a no-op after a user-initiated disconnect', async () => {
    const { server, url, close } = await startServer();
    teardowns.push(close);
    const db = makeFakeDb({});
    const client = makeClient(url, db);

    const connections = trackSockets(server);
    const conn1 = nextConnection(server);
    client.connect();
    await conn1;
    await until(() => client.getStatus() === 'connected');
    client.disconnect(); // e.g. the last tab of the network closed
    await wait(50);

    client.forceReconnect();
    await wait(80);

    assert.equal(connections.length, 1); // nothing resurrected
    assert.equal(client.getStatus(), 'idle');
  });

  it('forceReconnect is a no-op after a terminal 4401 close', async () => {
    const { server, url, close } = await startServer();
    teardowns.push(close);
    const db = makeFakeDb({});
    const client = makeClient(url, db);

    const connections = trackSockets(server);
    const conn1 = nextConnection(server);
    client.connect();
    const ws1 = await conn1;
    await until(() => client.getStatus() === 'connected');
    ws1.close(4401, 'membership lost');
    // Дожидаемся терминального offline до forceReconnect: иначе под нагрузкой
    // close-кадр ещё в пути и forceReconnect успевает законно переподключиться.
    await until(() => client.getStatus() === 'offline');

    client.forceReconnect();
    await wait(80);

    assert.equal(connections.length, 1); // no futile retry on a lost membership
    assert.equal(client.getStatus(), 'offline');
  });
});

describe('normaliseWsUrl', () => {
  it('rewrites http(s) to ws(s) and strips trailing slashes', () => {
    assert.equal(normaliseWsUrl('http://localhost:3000'), 'ws://localhost:3000');
    assert.equal(normaliseWsUrl('https://etn.example.com/'), 'wss://etn.example.com');
    assert.equal(normaliseWsUrl('ws://h:1///'), 'ws://h:1');
    assert.equal(normaliseWsUrl('wss://h'), 'wss://h');
  });
});


describe('RealtimeClient — liveness probe & suspect (defect de34b35b)', () => {
  it('sends exactly one ping after the silence threshold and returns to connected on any frame', async () => {
    const { server, url, close } = await startServer();
    teardowns.push(close);
    const db = makeFakeDb({});
    const client = makeClient(url, db, 'net1', {
      // Порог тишины и дедлайн пробы — с запасом на заминки цикла событий под
      // полной прогонкой: между подключением и проверкой «пинга ещё нет», а
      // также между первым пингом и проверкой «он ровно один» не должно быть
      // гонки с таймерами клиента.
      silenceThresholdMs: 1_000,
      probeDeadlineMs: 3_000,
      idleTimeoutMs: 5_000,
      random: () => 0,
    });

    const statuses: string[] = [];
    client.onTyped('status', (s) => statuses.push(s));

    const conn = nextConnection(server);
    client.connect();
    const ws = await conn;
    await waitForResume(ws);

    // No ping before the threshold.
    assert.equal(ws.messages.filter((m) => m.includes('"type":"ping"')).length, 0);

    await until(() => ws.messages.some((m) => m.includes('"type":"ping"')));
    assert.equal(client.getStatus(), 'suspect');
    assert.ok(statuses.includes('suspect'), statuses.join(','));

    // Still exactly one application ping while the probe awaits its deadline.
    await wait(80);
    assert.equal(ws.messages.filter((m) => m.includes('"type":"ping"')).length, 1);

    // Any inbound frame (here: a pong) proves liveness — no reconnect.
    ws.send(JSON.stringify({ type: 'pong' }));
    await until(() => client.getStatus() === 'connected');
    assert.equal(server.clients.size, 1);
    client.disconnect();
  });

  it('no frame within the probe deadline → suspect → reconnecting → resume with the same last_seq', async () => {
    const { server, url, close } = await startServer();
    teardowns.push(close);
    const db = makeFakeDb({ last_seq: JSON.stringify({ net1: 77 }) });
    const client = makeClient(url, db, 'net1', {
      silenceThresholdMs: 50,
      probeDeadlineMs: 80,
      idleTimeoutMs: 5_000,
      random: () => 0,
    });

    const statuses: string[] = [];
    client.onTyped('status', (s) => statuses.push(s));

    const connections = trackSockets(server);
    const conn1 = nextConnection(server);
    const conn2 = nextConnection(server);
    client.connect();
    await conn1;

    await until(() => connections.length >= 2);
    const ws2 = await conn2;
    await waitForResume(ws2);
    const resumes = ws2.messages.map((m) => JSON.parse(m) as { type: string; last_seq?: number });
    assert.ok(resumes.some((m) => m.type === 'resume' && m.last_seq === 77));
    assert.ok(statuses.includes('suspect'), statuses.join(','));
    assert.ok(statuses.includes('reconnecting'), statuses.join(','));
    client.disconnect();
  });

  it('honours handshakeTimeout when the peer never completes the upgrade', async () => {
    // Raw TCP server that accepts and then stays silent: the upgrade never
    // completes, so only handshakeTimeout can end the attempt.
    const accepted = new Set<net.Socket>();
    const raw = net.createServer((socket) => {
      accepted.add(socket);
    });
    await new Promise<void>((resolve) => raw.listen(0, '127.0.0.1', resolve));
    teardowns.push(async () => {
      // The accepted socket never finishes the upgrade; destroy it explicitly,
      // otherwise `raw.close()` waits for it and the teardown hangs.
      for (const socket of accepted) socket.destroy();
      raw.close();
    });
    const address = raw.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    const db = makeFakeDb({});
    const client = makeClient(`ws://127.0.0.1:${port}`, db, 'net1', {
      handshakeTimeoutMs: 80,
      random: () => 0,
      fastReconnectWindowMs: 100,
    });
    const errors: Error[] = [];
    client.onTyped('error', (e) => errors.push(e));

    client.connect();
    await until(() => errors.length > 0);
    assert.match(errors[0]!.message, /handshake|timeout|closed/i);
    client.disconnect();
  });

  it('1001 server shutdown raises detail server-restart and reconnects immediately', async () => {
    const { server, url, close } = await startServer();
    teardowns.push(close);
    const db = makeFakeDb({});
    const delays: number[] = [];
    const recordingSet = ((fn: () => void, ms: number) => {
      delays.push(ms);
      return setTimeout(fn, ms);
    }) as unknown as typeof setTimeout;
    const client = makeClient(url, db, 'net1', {
      random: () => 0,
      setTimeoutFn: recordingSet,
    });
    const transitions: Array<[string, string | undefined]> = [];
    client.onTyped('status', (s, d) => transitions.push([s, d]));

    const conn = nextConnection(server);
    client.connect();
    const ws = await conn;
    await waitForResume(ws);

    // Подписка — ДО закрытия сокета: ждём событие перехода, а не поллим
    // транзитное состояние (флейк 292a365c). При недостижении в диагностике
    // будут все переходы и запланированные задержки реконнекта.
    const restarted = waitForReconnectDetail(
      client,
      'server-restart',
      () =>
        `переходы: ${JSON.stringify(transitions)}; задержки реконнекта: ${delays.join(',') || 'нет'}`,
    );
    ws.close(1001, 'server shutdown');
    await restarted;
    assert.equal(client.getStatus(), 'reconnecting');
    assert.ok(transitions.some(([s, d]) => s === 'reconnecting' && d === 'server-restart'));
    assert.ok(delays.includes(0), `нет немедленного реконнекта: ${delays.join(',')}`);
    client.disconnect();
  });

  it('1001 pong timeout reconnects without the server-restart detail', async () => {
    const { server, url, close } = await startServer();
    teardowns.push(close);
    const db = makeFakeDb({});
    const client = makeClient(url, db, 'net1', { random: () => 0 });
    const transitions: Array<[string, string | undefined]> = [];
    client.onTyped('status', (s, d) => transitions.push([s, d]));

    const conn = nextConnection(server);
    client.connect();
    const ws = await conn;
    await waitForResume(ws);

    ws.close(1001, 'pong timeout');
    // Переход `reconnecting` транзитный (сразу за ним идёт реконнект): ждём
    // запись в журнале переходов, а не текущее состояние опросом.
    await until(() => transitions.some(([s]) => s === 'reconnecting'));
    assert.equal(client.getStatusDetail(), null);
    assert.ok(transitions.every(([, d]) => d !== 'server-restart'));
    client.disconnect();
  });

  it('disconnect() cancels every scheduled timer and never reconnects', async () => {
    const { server, url, close } = await startServer();
    teardowns.push(close);
    const db = makeFakeDb({});
    const scheduled: number[] = [];
    let cleared = 0;
    const fakeSet = ((_fn: () => void, ms: number) => {
      scheduled.push(ms);
      // Never fire: the test checks that disconnect() clears what was armed.
      return { unref: () => undefined } as unknown as NodeJS.Timeout;
    }) as unknown as typeof setTimeout;
    const fakeClear = (() => {
      cleared += 1;
    }) as unknown as typeof clearTimeout;
    const client = makeClient(url, db, 'net1', {
      setTimeoutFn: fakeSet,
      clearTimeoutFn: fakeClear,
      random: () => 0,
    });

    const connections = trackSockets(server);
    const conn = nextConnection(server);
    client.connect();
    const ws = await conn;
    await waitForResume(ws);
    await until(() => scheduled.length > 0); // silence + idle watchdog

    client.disconnect();
    assert.equal(client.getStatus(), 'idle');
    assert.equal(cleared, scheduled.length, 'все таймеры должны быть погашены');
    await wait(50);
    assert.equal(connections.length, 1);
  });

  it('probeLiveness is a no-op after a terminal 4401 close', async () => {
    const { server, url, close } = await startServer();
    teardowns.push(close);
    const db = makeFakeDb({});
    const client = makeClient(url, db, 'net1', { random: () => 0 });

    const conn = nextConnection(server);
    client.connect();
    const ws = await conn;
    await waitForResume(ws);
    await until(() => client.getStatus() === 'connected');
    ws.close(4401, 'membership lost');
    await until(() => client.getStatus() === 'offline');

    client.probeLiveness('action');
    assert.equal(client.getStatus(), 'offline');
    assert.equal(client.getStatusDetail(), null);
    client.disconnect();
  });

  it('reconnect ladder: fast window 0.5–1 s, then 2/4/8/15 s; offline after 60 s keeps retrying', async () => {
    // Nothing listens on port 1: every attempt fails fast.
    let clock = 0;
    const pending: Array<{ fn: () => void; ms: number }> = [];
    const fakeSet = ((fn: () => void, ms: number) => {
      pending.push({ fn, ms });
      return { unref: () => undefined } as unknown as NodeJS.Timeout;
    }) as unknown as typeof setTimeout;
    const fakeClear = (() => undefined) as unknown as typeof clearTimeout;
    const db = makeFakeDb({});
    const client = makeClient('ws://127.0.0.1:1', db, 'net1', {
      random: () => 0,
      now: () => clock,
      offlineAfterMs: 60_000,
      fastReconnectWindowMs: 10_000,
      silenceThresholdMs: 1_000_000,
      idleTimeoutMs: 1_000_000,
      setTimeoutFn: fakeSet,
      clearTimeoutFn: fakeClear,
    });

    client.connect();
    await until(() => pending.length > 0);
    const first = pending.shift()!;
    assert.ok(first.ms >= 500 && first.ms <= 1_000, `fast delay ${first.ms}`);

    // Leave the fast window; the ladder starts at ~2 s (50 % jitter with
    // random()=0) and doubles up to 15 s.
    clock = 10_000;
    first.fn();
    await until(() => pending.length > 0);
    const second = pending.shift()!;
    assert.equal(second.ms, 1_000, `ladder step 1: ${second.ms}`);

    second.fn();
    await until(() => pending.length > 0);
    const third = pending.shift()!;
    assert.equal(third.ms, 2_000, `ladder step 2: ${third.ms}`);

    third.fn();
    await until(() => pending.length > 0);
    const fourth = pending.shift()!;
    assert.equal(fourth.ms, 4_000, `ladder step 3: ${fourth.ms}`);

    fourth.fn();
    await until(() => pending.length > 0);
    const fifth = pending.shift()!;
    assert.equal(fifth.ms, 7_500, `ladder step 4: ${fifth.ms}`);

    // Past 60 s the status turns red, but attempts keep going (no cap).
    clock = 61_000;
    fifth.fn();
    await until(() => pending.length > 0);
    assert.equal(client.getStatus(), 'offline');
    assert.equal(pending.length, 1, 'попытки продолжаются после offline');
    client.disconnect();
  });
});
