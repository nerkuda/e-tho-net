/**
 * Запись ролика таймлапса (задача de752e56, требования 7579ae3e, 0f425dca,
 * 65e4d452; ADR 648922f3-c73c-47ce-b526-983e77b33772): композитор кадров на
 * 2D-canvas (`export-canvas.ts`) → `canvas.captureStream(30)` →
 * `MediaRecorder` в выбранном сборкой формате (WebM/VP9, иначе MP4/H.264).
 *
 * Кадры подаются по `requestAnimationFrame` через аккумулятор 30 fps
 * (`recordFrameTick`): на один тик — не больше трёх кадров, отставание
 * скрытого/заторможенного окна отбрасывается. Запись целиком локальная,
 * сервер не участвует (требование 1f905f29).
 */

import { chooseRecordingFormat, recordFrameTick, RECORDING_FPS, RECORDING_FRAME_INTERVAL_MS, RECORDING_MAX_CATCHUP_FRAMES, videoFileExtensionForMimeType, videoFrameSize, VIDEO_BITRATES, type VideoExtension } from './export.js';
import { drawRecordingFrame, ensureLogoLoaded } from './export-canvas.js';
import type { TimelapseEngineHandle } from './engine.js';
import type { TimelapseQuality } from './time-strip.js';

/** Параметры запуска записи ролика. */
export interface RecordingStartOptions {
  /** Движок таймлапса — источник снимков холста (`exportSnapshot`). */
  engine: TimelapseEngineHandle;
  /** Качество ролика из настроек таймлапса (720p/Full HD/4K). */
  quality: TimelapseQuality;
  /** Сбой `MediaRecorder` во время записи (диагностика/уведомление). */
  onError?: (error: unknown) => void;
}

/** Итог записи: контейнер с байтами и фактический формат. */
export interface RecordingResult {
  blob: Blob;
  extension: VideoExtension;
  mimeType: string;
}

/** Рукоятка идущей записи. */
export interface RecordingSession {
  /** Запрошенный MIME-тип записи. */
  readonly mimeType: string;
  /** Расширение запрошенного формата (`mp4`/`webm`). */
  readonly extension: VideoExtension;
  /** Остановить и вернуть записанное (или `null`, если кадров нет/сбой). */
  stop(): Promise<RecordingResult | null>;
  /** Прервать запись без результата (teardown/смена экрана). */
  cancel(): void;
}

/** Периодичность выдачи чанков `MediaRecorder`, мс. */
export const RECORDER_TIMESLICE_MS = 1000;

/**
 * Запускает запись ролика. `null` — запись невозможна: нет `MediaRecorder`,
 * сборка не поддерживает ни одного формата, движок не готов или canvas не
 * создался. Формат выбирается по фактической поддержке сборки: WebM
 * (VP9/VP8), иначе MP4 (H.264) (решение 28.12.2026, ошибка e6f58d8f; ADR
 * 648922f3).
 */
export function startTimelapseRecording(
  options: RecordingStartOptions,
): RecordingSession | null {
  if (typeof MediaRecorder === 'undefined') return null;
  const format = chooseRecordingFormat((mime) => MediaRecorder.isTypeSupported(mime));
  if (format === null) return null;
  // Волна 16, ревизия 12: стабилизация имён ролика начинается с чистого листа —
  // первый кадр записи считается точной раскладкой.
  options.engine.beginExportRecording?.();
  const first = options.engine.exportSnapshot();
  if (first === null) return null;
  const size = videoFrameSize(first.cssWidth, first.cssHeight, options.quality);
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext('2d');
  if (ctx === null) return null;
  let stream: MediaStream;
  try {
    stream = canvas.captureStream(RECORDING_FPS);
  } catch {
    return null;
  }
  let recorder: MediaRecorder;
  try {
    recorder = new MediaRecorder(stream, {
      mimeType: format.mimeType,
      videoBitsPerSecond: VIDEO_BITRATES[options.quality],
    });
  } catch (err) {
    options.onError?.(err);
    for (const track of stream.getTracks()) track.stop();
    return null;
  }
  const chunks: Blob[] = [];
  recorder.ondataavailable = (event: BlobEvent) => {
    if (event.data !== undefined && event.data.size > 0) chunks.push(event.data);
  };
  let rafId = 0;
  let accumulatorMs = 0;
  let lastTs = 0;
  let stopped = false;
  let stopPromise: Promise<RecordingResult | null> | null = null;

  const drawOnce = (): void => {
    const snapshot = options.engine.exportSnapshot();
    if (snapshot === null) return;
    drawRecordingFrame(ctx, {
      frameWidth: canvas.width,
      frameHeight: canvas.height,
      snapshot,
    });
  };

  const pump = (ts: number): void => {
    if (stopped) return;
    rafId = requestAnimationFrame(pump);
    const dt = lastTs === 0 ? RECORDING_FRAME_INTERVAL_MS : ts - lastTs;
    lastTs = ts;
    const tick = recordFrameTick(
      accumulatorMs,
      dt,
      RECORDING_FPS,
      RECORDING_MAX_CATCHUP_FRAMES,
    );
    accumulatorMs = tick.accumulatorMs;
    for (let i = 0; i < tick.frames; i += 1) drawOnce();
  };

  // Первый кадр и логотип — до первого тика rAF: запись начинается с
  // изображения даже в заторможенном окне.
  drawOnce();
  void ensureLogoLoaded();
  try {
    recorder.start(RECORDER_TIMESLICE_MS);
  } catch (err) {
    options.onError?.(err);
    for (const track of stream.getTracks()) track.stop();
    return null;
  }
  rafId = requestAnimationFrame(pump);

  const finalize = (mode: 'stop' | 'cancel'): Promise<RecordingResult | null> => {
    if (stopPromise !== null) {
      return mode === 'cancel' ? stopPromise.then(() => null) : stopPromise;
    }
    stopPromise = new Promise<RecordingResult | null>((resolve) => {
      if (stopped) {
        resolve(null);
        return;
      }
      stopped = true;
      cancelAnimationFrame(rafId);
      const release = (): void => {
        for (const track of stream.getTracks()) track.stop();
      };
      if (recorder.state === 'inactive') {
        release();
        resolve(null);
        return;
      }
      recorder.onstop = () => {
        release();
        if (mode === 'cancel') {
          resolve(null);
          return;
        }
        const mimeType = recorder.mimeType !== '' ? recorder.mimeType : format.mimeType;
        if (chunks.length === 0) {
          resolve(null);
          return;
        }
        resolve({
          blob: new Blob(chunks, { type: mimeType }),
          extension: videoFileExtensionForMimeType(mimeType),
          mimeType,
        });
      };
      recorder.onerror = (event: Event) => {
        options.onError?.(event);
        release();
        resolve(null);
      };
      try {
        recorder.stop();
      } catch (err) {
        options.onError?.(err);
        release();
        resolve(null);
      }
    });
    return stopPromise;
  };

  return {
    mimeType: format.mimeType,
    extension: format.extension,
    stop: () => finalize('stop'),
    cancel: () => {
      void finalize('cancel');
    },
  };
}

/**
 * Blob → base64 без префикса data-URL (для `system.saveBinaryFile`):
 * `FileReader.readAsDataURL` кодирует без промежуточных копий строк.
 */
export function blobToBase64(blob: Blob): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      const reader = new FileReader();
      reader.onload = () => {
        const raw = reader.result;
        if (typeof raw !== 'string') {
          resolve(null);
          return;
        }
        const marker = ';base64,';
        const idx = raw.indexOf(marker);
        if (idx < 0) {
          resolve(null);
          return;
        }
        const payload = raw.slice(idx + marker.length);
        resolve(payload.length > 0 ? payload : null);
      };
      reader.onerror = () => {
        resolve(null);
      };
      reader.readAsDataURL(blob);
    } catch {
      resolve(null);
    }
  });
}
