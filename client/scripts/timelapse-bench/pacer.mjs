/* global window */

/**
 * Глобальный ограничитель requestAnimationFrame до 60 Гц.
 *
 * Замеры должны быть воспроизводимы на мониторах с разной герцовкой: на
 * 240-Гц дисплее браузер иначе выдаёт 240 кадров/с (и симуляция cosmos.gl
 * делает вчетверо больше шагов в секунду), а на 60-Гц — 60. Подменяем
 * window.requestAnimationFrame так, чтобы все библиотеки и цикл стенда
 * получали кадры не чаще целевой частоты. На 240-Гц дисплее это ровно каждый
 * 4-й системный кадр (16.67 мс), на 60-Гц — каждый. Обратно восстанавливается
 * после прогона (не обязательно: страница закрывается вместе с окном).
 */
export function installRafPacer(targetHz = 60) {
  const nativeRaf = window.requestAnimationFrame.bind(window);
  const nativeCancel = window.cancelAnimationFrame.bind(window);
  const periodMs = 1000 / targetHz;
  let nextId = 1;
  const queue = new Map();
  let nextDue = -Infinity;
  let running = true;

  const pump = (ts) => {
    if (!running) return;
    nativeRaf(pump);
    // Накопительный график: на 78-Гц дисплее кадры идут с прореживанием
    // (например, 25.7/12.9/25.7/12.9 мс), в среднем — целевая частота.
    if (ts < nextDue) return;
    if (ts - nextDue > periodMs * 3) nextDue = ts;
    nextDue += periodMs;
    const items = Array.from(queue.values());
    queue.clear();
    for (const cb of items) {
      try {
        cb(ts);
      } catch (err) {
        console.error('raf pacer callback:', err);
      }
    }
  };

  window.requestAnimationFrame = (cb) => {
    const id = nextId;
    nextId += 1;
    queue.set(id, cb);
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    queue.delete(id);
  };
  nativeRaf(pump);

  return {
    restore() {
      running = false;
      queue.clear();
      window.requestAnimationFrame = nativeRaf;
      window.cancelAnimationFrame = nativeCancel;
    },
  };
}
