/**
 * ==============================================================================
 * Motor de Super-resolución Waifu2x Client-Side (waifu2x-engine.js)
 * ==============================================================================
 * Fachada principal que delega toda la inferencia ONNX (WebGPU / WASM), caché
 * de modelos en Cloudflare R2, teselado adaptativo, ROI por máscara y canal alfa
 * a un Web Worker dedicado (`js/waifu2x-worker.js`) mediante buffers transferibles
 * sin copia, manteniendo la interfaz 100% fluida.
 * ==============================================================================
 */

window.Waifu2xEngine = (function () {
  "use strict";

  const WORKER_URL = "js/waifu2x-worker.js?v=1.2";

  let worker = null;
  let nextReqId = 1;
  let currentBackend = "detecting";
  let supportsShaderF16 = false;
  const pending = new Map();

  function getWorker() {
    if (worker) return worker;
    worker = new Worker(WORKER_URL);

    worker.onmessage = (event) => {
      const msg = event.data;
      if (!msg || !pending.has(msg.id)) return;
      const entry = pending.get(msg.id);

      if (msg.type === "progress") {
        if (typeof entry.progressCallback === "function") {
          entry.progressCallback(
            msg.percent ?? 0,
            msg.message || "",
            Boolean(msg.isTileProgress),
          );
        }
        return;
      }

      pending.delete(msg.id);
      if (msg.ok) {
        entry.resolve(msg);
      } else {
        entry.reject(new Error(msg.message || "Error en Waifu2x Worker."));
      }
    };

    worker.onerror = (event) => {
      const err = new Error(
        event?.message || "Error inesperado en el Web Worker de Waifu2x.",
      );
      for (const [, entry] of pending) {
        entry.reject(err);
      }
      pending.clear();
      try {
        worker.terminate();
      } catch (_) {}
      worker = null;
    };

    return worker;
  }

  function sendWorkerRequest(payload, transferables = [], progressCallback = null) {
    return new Promise((resolve, reject) => {
      const w = getWorker();
      const id = nextReqId++;
      pending.set(id, { resolve, reject, progressCallback });
      w.postMessage({ ...payload, id }, transferables);
    });
  }

  /**
   * Detecta el backend disponible (WebGPU high-performance / WASM) en el Worker.
   * @returns {Promise<string>} Nombre descriptivo del backend activo.
   */
  async function detectBackend() {
    try {
      const res = await sendWorkerRequest({ type: "detectBackend" });
      currentBackend = res.backend || "wasm";
      supportsShaderF16 = Boolean(res.supportsF16);
      return res.label || "WebAssembly (CPU)";
    } catch (err) {
      console.warn("[Waifu2xEngine] Error al detectar backend:", err);
      currentBackend = "wasm";
      supportsShaderF16 = false;
      return "WebAssembly (CPU)";
    }
  }

  /**
   * Extrae ImageData RGBA (buffer propio transferible) desde Canvas/Img/ImageData.
   */
  function extractImageData(inputSource) {
    if (inputSource instanceof ImageData) {
      const copy = new Uint8ClampedArray(inputSource.data);
      return {
        pixels: copy,
        width: inputSource.width,
        height: inputSource.height,
      };
    }

    if (inputSource instanceof HTMLCanvasElement) {
      const w = inputSource.width;
      const h = inputSource.height;
      const ctx = inputSource.getContext("2d", { willReadFrequently: true });
      const imgData = ctx.getImageData(0, 0, w, h);
      return { pixels: imgData.data, width: w, height: h };
    }

    if (
      inputSource instanceof HTMLImageElement ||
      inputSource instanceof Image ||
      (inputSource && inputSource.tagName === "IMG")
    ) {
      const w = inputSource.naturalWidth || inputSource.width;
      const h = inputSource.naturalHeight || inputSource.height;
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(inputSource, 0, 0, w, h);
      const imgData = ctx.getImageData(0, 0, w, h);
      return { pixels: imgData.data, width: w, height: h };
    }

    throw new Error("Fuente de imagen no válida para Waifu2xEngine.");
  }

  /**
   * Inferencia de súper-resolución / reducción de ruido en Web Worker sin bloquear la UI.
   *
   * @param {HTMLCanvasElement|HTMLImageElement|ImageData} inputSource Fuente de imagen.
   * @param {Object} options { model, noise, scale, roiMask?: { data: Uint8Array, width, height } }
   * @param {Function} progressCallback Callback de estado: (percent, msg, isTileProgress)
   * @returns {Promise<HTMLCanvasElement>} Canvas resultante.
   */
  async function processImage(
    inputSource,
    options = {},
    progressCallback = null,
  ) {
    const { pixels, width, height } = extractImageData(inputSource);
    const transferables = [pixels.buffer];

    const payload = {
      type: "processImage",
      pixelsBuffer: pixels.buffer,
      width,
      height,
      options: {
        model: options.model,
        noise: options.noise,
        scale: options.scale,
      },
    };

    if (
      options.roiMask &&
      options.roiMask.data &&
      options.roiMask.width > 0 &&
      options.roiMask.height > 0
    ) {
      const roiCopy = new Uint8Array(options.roiMask.data);
      payload.roiMaskBuffer = roiCopy.buffer;
      payload.roiMaskW = options.roiMask.width;
      payload.roiMaskH = options.roiMask.height;
      transferables.push(roiCopy.buffer);
    }

    const res = await sendWorkerRequest(
      payload,
      transferables,
      progressCallback,
    );

    const outPixels = new Uint8ClampedArray(res.pixelsBuffer);
    const outCanvas = document.createElement("canvas");
    outCanvas.width = res.width;
    outCanvas.height = res.height;
    const outCtx = outCanvas.getContext("2d", { willReadFrequently: true });
    outCtx.putImageData(new ImageData(outPixels, res.width, res.height), 0, 0);
    return outCanvas;
  }

  return {
    detectBackend,
    processImage,
    getBackendName: () => currentBackend,
    supportsF16: () => supportsShaderF16,
  };
})();
