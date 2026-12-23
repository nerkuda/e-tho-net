#!/usr/bin/env node
/**
 * Раннер прототипа-бенчмарка движка таймлапса (задача 9afc5bb2).
 *
 * Что делает:
 *  1. собирает renderer-стенд в .tmp/timelapse-bench/bundle.js (esbuild);
 *  2. для каждого кандидата и режима (gpu / software-без-аппаратного-GPU)
 *     запускает СКРЫТОЕ окно Electron (electron-main.cjs, изолированный профиль,
 *     без фокуса) со страницей замера;
 *  3. собирает JSON-результаты и печатает сводную таблицу.
 *
 * Пример (полный прогон, воспроизводит таблицу отчёта):
 *   npm install --prefix client/scripts/timelapse-bench
 *   node client/scripts/timelapse-bench/run.mjs
 *
 * Быстрый дымовой прогон:
 *   node client/scripts/timelapse-bench/run.mjs --profile smoke --candidates sigma --modes gpu \
 *     --warmup-ms 3000 --playback-ms 3000 --steady-ms 2000 --steps 20 --out .tmp/timelapse-bench/smoke.json
 */
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..', '..');
const workDir = path.join(repoRoot, '.tmp', 'timelapse-bench');
const require = createRequire(import.meta.url);

const ALL_CANDIDATES = ['sigma', 'cosmos', 'force-graph', 'd3-force'];

function parseArgs(argv) {
  const opts = {
    candidates: ALL_CANDIDATES,
    modes: ['gpu', 'software'],
    profile: 'full',
    out: path.join(workDir, `results-${new Date().toISOString().replace(/[:.]/g, '-')}.json`),
    warmupMs: 15000,
    playbackMs: 10000,
    steadyMs: 10000,
    steps: 60,
    inactiveAlpha: 0.35,
    timeoutMs: 600000,
    pacedHz: 60,
    skipBuild: false,
    verbose: false,
    probe: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const need = () => {
      if (argv[i + 1] === undefined) throw new Error(`аргумент ${arg} требует значения`);
      i += 1;
      return argv[i];
    };
    switch (arg) {
      case '--candidates':
        opts.candidates = need().split(',').map((s) => s.trim()).filter(Boolean);
        break;
      case '--modes':
        opts.modes = need().split(',').map((s) => s.trim()).filter(Boolean);
        break;
      case '--profile':
        opts.profile = need();
        break;
      case '--out':
        opts.out = path.resolve(need());
        break;
      case '--warmup-ms':
        opts.warmupMs = Number(need());
        break;
      case '--playback-ms':
        opts.playbackMs = Number(need());
        break;
      case '--steady-ms':
        opts.steadyMs = Number(need());
        break;
      case '--steps':
        opts.steps = Number(need());
        break;
      case '--inactive-alpha':
        opts.inactiveAlpha = Number(need());
        break;
      case '--timeout-ms':
        opts.timeoutMs = Number(need());
        break;
      case '--paced-hz':
        opts.pacedHz = Number(need());
        break;
      case '--skip-build':
        opts.skipBuild = true;
        break;
      case '--verbose':
        opts.verbose = true;
        break;
      case '--probe':
        opts.probe = need();
        break;
      case '-h':
      case '--help':
        process.stdout.write(
          'node client/scripts/timelapse-bench/run.mjs [--candidates a,b] [--modes gpu,software] ' +
            '[--profile full|smoke] [--warmup-ms N] [--playback-ms N] [--steady-ms N] [--steps N] ' +
            '[--out file.json] [--skip-build] [--verbose]\n',
        );
        process.exit(0);
        break;
      default:
        throw new Error(`неизвестный аргумент «${arg}»`);
    }
  }
  return opts;
}

async function buildBundle() {
  fs.mkdirSync(workDir, { recursive: true });
  const outfile = path.join(workDir, 'bundle.js');
  await build({
    entryPoints: [path.join(__dirname, 'renderer.mjs')],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'chrome126',
    outfile,
    sourcemap: false,
    logLevel: 'warning',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  fs.copyFileSync(path.join(__dirname, 'index.html'), path.join(workDir, 'index.html'));
  return outfile;
}

function resolveElectron() {
  try {
    const bin = require('electron');
    if (typeof bin === 'string' && bin) return bin;
  } catch {
    // ищем в корне node_modules
  }
  const candidate = path.join(repoRoot, 'node_modules', 'electron', 'dist', 'electron.exe');
  if (fs.existsSync(candidate)) return candidate;
  throw new Error('не найден Electron: выполните npm install в корне репозитория');
}

function killTree(child) {
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } else {
      child.kill('SIGKILL');
    }
  } catch {
    // уже завершился
  }
}

function runOne({ electronBin, candidate, mode, opts }) {
  const outPath = path.join(workDir, `result-${candidate}-${mode}.json`);
  try {
    fs.rmSync(outPath, { force: true });
  } catch {
    // нет файла
  }
  const configPath = path.join(workDir, `config-${candidate}-${mode}.json`);
  const query = {
    candidate,
    profile: opts.profile,
    inactiveAlpha: String(opts.inactiveAlpha),
    warmupMaxMs: String(opts.warmupMs),
    playbackMs: String(opts.playbackMs),
    steadyMs: String(opts.steadyMs),
    interactionSteps: String(opts.steps),
    pacedHz: String(opts.pacedHz),
    ...(opts.probe ? { probe: opts.probe } : {}),
  };
  fs.writeFileSync(
    configPath,
    JSON.stringify({ outPath, query, timeoutMs: opts.timeoutMs, verbose: opts.verbose }, null, 2),
  );
  const args = [path.join(__dirname, 'electron-main.cjs'), '--config', configPath];
  if (mode === 'software') args.push('--bench-no-gpu');

  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(electronBin, args, {
      cwd: repoRoot,
      env: { ...process.env },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const tag = `${candidate}/${mode}`;
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      const text = String(chunk);
      stdout += text;
      if (opts.verbose) process.stdout.write(`  [${tag}] ${text}`);
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    let killed = false;
    const killer = setTimeout(() => {
      killed = true;
      killTree(child);
    }, opts.timeoutMs + 15000);
    child.on('exit', (code) => {
      clearTimeout(killer);
      const elapsedSec = Math.round((Date.now() - started) / 100) / 10;
      let result = null;
      if (fs.existsSync(outPath)) {
        try {
          result = JSON.parse(fs.readFileSync(outPath, 'utf8'));
        } catch (err) {
          result = { candidate, profile: opts.profile, mode, error: `не читается результат: ${err.message}` };
        }
      } else {
        result = {
          candidate,
          profile: opts.profile,
          mode,
          error: killed ? 'killed by runner timeout' : `нет результата (code=${code})`,
          stderrTail: stderr.slice(-2000),
          stdoutTail: stdout.slice(-1000),
        };
      }
      result.mode = mode;
      result.exitCode = code;
      result.wallSec = elapsedSec;
      resolve(result);
    });
    child.on('error', (err) => {
      clearTimeout(killer);
      resolve({ candidate, profile: opts.profile, mode, error: `spawn: ${err.message}` });
    });
  });
}

function p(...parts) {
  process.stdout.write(`${parts.join(' ')}\n`);
}

function fmt(v, digits = 1) {
  if (v === null || v === undefined) return '—';
  if (typeof v === 'number') return String(Math.round(v * 10 ** digits) / 10 ** digits);
  return String(v);
}

function printSummary(runs) {
  p('\n=== Сводка ===');
  const header = [
    'кандидат/режим',
    'open,мс',
    'layout:тик/сход,мс',
    'grow fps',
    'steady fps',
    'inter p95/max,мс',
    'память renderer/всего,МБ',
    'примечание',
  ];
  p(header.join(' | '));
  for (const r of runs) {
    const ph = r.phases || {};
    const openMs = ph.open ? fmt(ph.open.totalMs, 0) : '—';
    let layout = '—';
    if (ph.layout) {
      const l = ph.layout;
      if (l.converged === true) layout = `${fmt(l.ticks, 0)}/${fmt(l.convergeMs, 0)}`;
      else if (l.converged === false) layout = `${fmt(l.ticks, 0)}/нет`;
      else layout = `${fmt(l.ticks, 0)}/${fmt(l.msPerTick, 1)}мс/тик`;
    }
    const growFps = ph.grow ? fmt(ph.grow.fps, 1) : '—';
    const steadyFps = ph.steady ? fmt(ph.steady.fps, 1) : '—';
    let inter = '—';
    if (ph.interaction && ph.interaction.applicable !== false) {
      const fi = ph.interaction.frameIntervalMs || {};
      inter = `${fmt(fi.p95, 1)}/${fmt(fi.max, 1)}`;
    }
    const mem = r.memory?.steady?.host;
    const memStr = mem ? `${fmt(mem.rendererWorkingSetMB, 0)}/${fmt(mem.totalWorkingSetMB, 0)}` : '—';
    const note = r.error ? `ОШИБКА: ${String(r.error).slice(0, 80)}` : '';
    p(
      [
        `${r.candidate}/${r.mode}`,
        openMs,
        layout,
        growFps,
        steadyFps,
        inter,
        memStr,
        note,
      ].join(' | '),
    );
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  fs.mkdirSync(workDir, { recursive: true });
  if (!opts.skipBuild) {
    p('Сборка стенда (esbuild)…');
    await buildBundle();
  }
  const electronBin = resolveElectron();
  p(`Electron: ${electronBin}`);
  p(`Профиль: ${opts.profile}; кандидаты: ${opts.candidates.join(', ')}; режимы: ${opts.modes.join(', ')}`);
  p(`Окна: ${
    opts.warmupMs / 1000
  }с укладка / ${opts.playbackMs / 1000}с воспроизведение / ${opts.steadyMs / 1000}с steady / ${opts.steps} кадров взаимодействия`);

  if (opts.probe) {
    p(`→ проба ${opts.probe} …`);
    const result = await runOne({ electronBin, candidate: 'probe', mode: opts.probe, opts });
    const out = { generatedAt: new Date().toISOString(), probe: opts.probe, runs: [result] };
    fs.mkdirSync(path.dirname(opts.out), { recursive: true });
    fs.writeFileSync(opts.out, JSON.stringify(out, null, 2), 'utf8');
    if (result.error) p(`ОШИБКА: ${result.error}`);
    p(`JSON: ${opts.out}`);
    return;
  }

  const runs = [];
  for (const mode of opts.modes) {
    for (const candidate of opts.candidates) {
      p(`→ ${candidate}/${mode} …`);
      const result = await runOne({ electronBin, candidate, mode, opts });
      runs.push(result);
      const err = result.error ? ` ОШИБКА: ${String(result.error).slice(0, 200)}` : '';
      p(`  готово за ${result.wallSec}с${err}`);
    }
  }

  const out = {
    generatedAt: new Date().toISOString(),
    profile: opts.profile,
    windows: {
      warmupMs: opts.warmupMs,
      playbackMs: opts.playbackMs,
      steadyMs: opts.steadyMs,
      interactionSteps: opts.steps,
    },
    runs,
  };
  fs.mkdirSync(path.dirname(opts.out), { recursive: true });
  fs.writeFileSync(opts.out, JSON.stringify(out, null, 2), 'utf8');
  printSummary(runs);
  p(`\nJSON: ${opts.out}`);
}

main().catch((err) => {
  process.stderr.write(`run.mjs: ${err && err.stack ? err.stack : err}\n`);
  process.exitCode = 1;
});
