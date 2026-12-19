/**
 * ==============================================================================
 * Web Worker de Inferencia Waifu2x (waifu2x-worker.js)
 * ==============================================================================
 * Ejecuta ONNX Runtime Web (WebGPU / WASM), descarga y caché de modelos en
 * Cloudflare R2 (Cache API), teselado adaptativo con seam blending bilineal,
 * salto de teselas fuera de ROI (máscara) y preservación de canal alfa
 * completamente fuera del hilo principal para mantener la UI fluida.
 * ==============================================================================
 */

/* global importScripts, ort, OffscreenCanvas */
"use strict";

const ORT_VERSION = "1.31.1";
const ORT_DIST_BASE = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`;
const R2_MODELS_BASE_URL = "https://waifu2x.kasniaproject.com/onnx_models";
const R2_MODELS_FP16_BASE_URL =
  "https://waifu2x.kasniaproject.com/onnx_models_fp16";
const MODEL_CACHE_NAME = "waifu2x-onnx-v1";
const MAX_CACHED_SESSIONS = 2;

let ortLoaded = false;
let currentBackend = "detecting";
let supportsShaderF16 = false;
const sessionLru = new Map();

// Buffer reutilizable para tensores de entrada (evita GC por tesela)
let reusableInputBuf = null;

/**
 * Especificaciones exactas por familia de modelo (basadas en nagadomi/nunif).
 * - swin_unet: (dim - 16) % 48 === 0 (válidos: 64, 112, 160, 208, 256, 304...)
 *   Benchmark empírico en WebGPU: 304px ofrece el mejor kpx/s sin spill de caché
 *   y las teselas de borde adaptativas (64..256) evitan relleno desperdiciado.
 * - cunet: dim % 4 === 0; encogimiento de entrada: 28 px (1x) y 18 px (2x).
 */
const MODEL_SPECS = {
  swin_unet_art: {
    id: "swin_unet_art",
    label: "Swin-UNet Art",
    path: "swin_unet/art",
    arch: "swin",
    supportsFp16: true,
    nativeScales: [1, 2, 4],
    inputShrinkByScale: { 1: 8, 2: 8, 4: 8 },
    tileSizesWebGpuFp16: [400, 304, 256, 160, 112],
    tileSizesWebGpu: [304, 256, 160, 112],
    tileSizesWasm: [160, 112],
    blendIn: 8,
  },
  swin_unet_art_scan: {
    id: "swin_unet_art_scan",
    label: "Swin-UNet Art Scan",
    path: "swin_unet/art_scan",
    arch: "swin",
    supportsFp16: true,
    nativeScales: [1, 2, 4],
    inputShrinkByScale: { 1: 8, 2: 8, 4: 8 },
    tileSizesWebGpuFp16: [400, 304, 256, 160, 112],
    tileSizesWebGpu: [304, 256, 160, 112],
    tileSizesWasm: [160, 112],
    blendIn: 8,
  },
  cunet_art: {
    id: "cunet_art",
    label: "CUNet Art",
    path: "cunet/art",
    arch: "cunet",
    supportsFp16: false,
    nativeScales: [1, 2],
    inputShrinkByScale: { 1: 28, 2: 18 },
    tileSizesWebGpu: [304, 256, 160, 112],
    tileSizesWasm: [160, 112],
    blendIn: 8,
  },
};

function getOptimalWasmThreads() {
  if (!self.crossOriginIsolated || typeof SharedArrayBuffer === "undefined") {
    return 1;
  }
  const logical = navigator.hardwareConcurrency || 4;
  // Estimación de núcleos físicos (evita contención SMT en WASM; tope en 6 hilos)
  if (logical <= 2) return 1;
  if (logical <= 4) return logical - 1;
  return Math.min(6, Math.floor(logical / 2));
}

function ensureOrtLoaded() {
  if (ortLoaded && typeof ort !== "undefined") return;
  importScripts(`${ORT_DIST_BASE}ort.webgpu.min.js`);
  if (typeof ort === "undefined") {
    throw new Error("No se pudo cargar ONNX Runtime Web dentro del Worker.");
  }
  if (ort.env) {
    ort.env.logLevel = "error";
    if (ort.env.webgpu) {
      ort.env.webgpu.powerPreference = "high-performance";
    }
    if (ort.env.wasm) {
      ort.env.wasm.wasmPaths = ORT_DIST_BASE;
      ort.env.wasm.numThreads = getOptimalWasmThreads();
    }
  }
  ortLoaded = true;
}

async function detectBackend() {
  if (typeof navigator !== "undefined" && navigator.gpu) {
    try {
      const adapter = await navigator.gpu.requestAdapter({
        powerPreference: "high-performance",
      });
      if (adapter) {
        currentBackend = "webgpu";
        supportsShaderF16 = Boolean(
          adapter.features && adapter.features.has("shader-f16"),
        );
        return {
          backend: "webgpu",
          label: supportsShaderF16 ? "WebGPU (FP16)" : "WebGPU (FP32)",
          supportsF16: supportsShaderF16,
        };
      }
    } catch (err) {
      console.warn("[Waifu2xWorker] Error al inicializar WebGPU:", err);
    }
  }
  currentBackend = "wasm";
  supportsShaderF16 = false;
  const wasmThreads = getOptimalWasmThreads();
  return {
    backend: "wasm",
    label:
      wasmThreads > 1
        ? `WebAssembly (${wasmThreads} hilos)`
        : "WebAssembly (CPU)",
    supportsF16: false,
  };
}

function resolveModelSpec(modelId) {
  if (modelId === "cunet") return MODEL_SPECS.cunet_art;
  return MODEL_SPECS[modelId] || MODEL_SPECS.swin_unet_art;
}

function normalizeScale(scale) {
  if (scale === 1 || scale === "1" || scale === "1x" || scale === "none") {
    return 1;
  }
  if (scale === 4 || scale === "4" || scale === "4x") {
    return 4;
  }
  return 2;
}

function normalizeNoise(noise) {
  if (
    noise === null ||
    noise === undefined ||
    noise === "" ||
    noise === "none"
  ) {
    return "none";
  }
  const str = String(noise);
  if (str === "0" || str === "1" || str === "2" || str === "3") {
    return str;
  }
  return "2";
}

function getModelUrl(spec, noiseLevel, passScale, precision = "fp32") {
  let fileName;
  if (passScale === 1) {
    if (noiseLevel === "none") return null;
    fileName = `noise${noiseLevel}.onnx`;
  } else if (noiseLevel === "none") {
    fileName = `scale${passScale}x.onnx`;
  } else {
    fileName = `noise${noiseLevel}_scale${passScale}x.onnx`;
  }
  const baseUrl =
    precision === "fp16" ? R2_MODELS_FP16_BASE_URL : R2_MODELS_BASE_URL;
  return `${baseUrl}/${spec.path}/${fileName}`;
}

async function fetchModelBytes(url, label, emitProgress) {
  let cache = null;
  if (typeof caches !== "undefined") {
    try {
      cache = await caches.open(MODEL_CACHE_NAME);
      const cachedResp = await cache.match(url);
      if (cachedResp && cachedResp.ok) {
        emitProgress(0, `Cargando modelo ${label} desde caché local...`, false);
        const buf = await cachedResp.arrayBuffer();
        return new Uint8Array(buf);
      }
    } catch (err) {
      console.warn("[Waifu2xWorker] Cache API no disponible:", err);
      cache = null;
    }
  }

  emitProgress(0, `Descargando modelo ${label} desde Cloudflare R2...`, false);

  const resp = await fetch(url, { mode: "cors", credentials: "omit" });
  if (!resp.ok) {
    throw new Error(
      `Error HTTP ${resp.status} al descargar el modelo ONNX (${url}).`,
    );
  }

  const totalBytes = Number(resp.headers.get("Content-Length") || 0);
  let bytes;

  if (resp.body && typeof resp.body.getReader === "function") {
    const reader = resp.body.getReader();
    const chunks = [];
    let received = 0;
    let lastPct = -1;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.byteLength;

      if (totalBytes > 0) {
        const pct = Math.floor((received / totalBytes) * 100);
        if (pct >= lastPct + 20 && pct < 100) {
          lastPct = pct;
          const mbRec = (received / 1048576).toFixed(1);
          const mbTot = (totalBytes / 1048576).toFixed(1);
          emitProgress(
            pct,
            `Descargando ${label}: ${mbRec}/${mbTot} MB (${pct}%)...`,
            true,
          );
        }
      }
    }

    bytes = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
  } else {
    bytes = new Uint8Array(await resp.arrayBuffer());
  }

  if (cache) {
    try {
      await cache.put(
        url,
        new Response(bytes.slice().buffer, {
          headers: {
            "Content-Type": "application/octet-stream",
            "Cache-Control": "public, max-age=31536000, immutable",
          },
        }),
      );
    } catch (err) {
      console.warn("[Waifu2xWorker] No se pudo guardar en Cache API:", err);
    }
  }

  return bytes;
}

async function evictOldSessionsIfNeeded() {
  while (sessionLru.size > MAX_CACHED_SESSIONS) {
    const oldestKey = sessionLru.keys().next().value;
    const oldestSession = sessionLru.get(oldestKey);
    sessionLru.delete(oldestKey);
    if (oldestSession && typeof oldestSession.release === "function") {
      try {
        await oldestSession.release();
      } catch (_) {}
    }
  }
}

async function releaseSessionByKey(key) {
  const existing = sessionLru.get(key);
  if (!existing) return;
  sessionLru.delete(key);
  if (typeof existing.release === "function") {
    try {
      await existing.release();
    } catch (_) {}
  }
}

async function getOrCreateSession(
  spec,
  noiseLevel,
  passScale,
  backend,
  precision,
  emitProgress,
) {
  ensureOrtLoaded();

  const url = getModelUrl(spec, noiseLevel, passScale, precision);
  if (!url) return null;

  const key = `${spec.id}_${noiseLevel}_${passScale}x_${backend}_${precision}`;
  if (sessionLru.has(key)) {
    const cached = sessionLru.get(key);
    sessionLru.delete(key);
    sessionLru.set(key, cached);
    return { session: cached, backendUsed: backend, precisionUsed: precision, key };
  }

  const noiseDesc =
    noiseLevel === "none" ? "sin ruido" : `ruido ${noiseLevel}`;
  const precTag = precision.toUpperCase();
  const label = `${spec.label} (${passScale}x, ${noiseDesc}, ${precTag})`;
  const modelBytes = await fetchModelBytes(url, label, emitProgress);

  emitProgress(
    0,
    `Inicializando sesión ONNX (${label}) en ${backend.toUpperCase()}...`,
    false,
  );
  const session = await ort.InferenceSession.create(modelBytes, {
    executionProviders: [backend],
    graphOptimizationLevel: "all",
    logSeverityLevel: 3,
    logVerbosityLevel: 3,
  });
  sessionLru.set(key, session);
  await evictOldSessionsIfNeeded();
  return { session, backendUsed: backend, precisionUsed: precision, key };
}

function detectTransparency(pixels) {
  for (let i = 3; i < pixels.length; i += 4) {
    if (pixels[i] < 255) return true;
  }
  return false;
}

function createAlphaBleedPixels(srcPixels, w, h, iterations = 16) {
  const total = w * h;
  const rgb = new Uint8ClampedArray(total * 4);
  let mask = new Uint8Array(total);
  let nextMask = new Uint8Array(total);
  const alphaOriginal = new Uint8ClampedArray(total);

  for (let i = 0; i < total; i++) {
    const idx = i * 4;
    const a = srcPixels[idx + 3];
    alphaOriginal[i] = a;
    rgb[idx] = srcPixels[idx];
    rgb[idx + 1] = srcPixels[idx + 1];
    rgb[idx + 2] = srcPixels[idx + 2];
    rgb[idx + 3] = 255;
    mask[i] = a > 0 ? 1 : 0;
  }

  const work = new Uint8ClampedArray(rgb);
  const neighbors = [
    [-1, 0],
    [1, 0],
    [0, -1],
    [0, 1],
    [-1, -1],
    [1, -1],
    [-1, 1],
    [1, 1],
  ];

  for (let iter = 0; iter < iterations; iter++) {
    let filledAny = false;
    nextMask.set(mask);

    for (let y = 0; y < h; y++) {
      const rowOff = y * w;
      for (let x = 0; x < w; x++) {
        const pos = rowOff + x;
        if (mask[pos]) continue;

        let sumR = 0;
        let sumG = 0;
        let sumB = 0;
        let count = 0;

        for (let n = 0; n < 8; n++) {
          const nx = x + neighbors[n][0];
          const ny = y + neighbors[n][1];
          if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
          const nPos = ny * w + nx;
          if (!mask[nPos]) continue;
          const nIdx = nPos * 4;
          sumR += rgb[nIdx];
          sumG += rgb[nIdx + 1];
          sumB += rgb[nIdx + 2];
          count++;
        }

        if (count > 0) {
          const idx = pos * 4;
          work[idx] = Math.round(sumR / count);
          work[idx + 1] = Math.round(sumG / count);
          work[idx + 2] = Math.round(sumB / count);
          nextMask[pos] = 1;
          filledAny = true;
        }
      }
    }

    if (!filledAny) break;
    rgb.set(work);
    const tmp = mask;
    mask = nextMask;
    nextMask = tmp;
  }

  return { bleedPixels: rgb, alphaOriginal };
}

function upscaleAlphaChannel(alphaOriginal, origW, origH, targetW, targetH) {
  if (origW === targetW && origH === targetH) {
    return alphaOriginal;
  }

  if (typeof OffscreenCanvas !== "undefined") {
    try {
      const srcC = new OffscreenCanvas(origW, origH);
      const srcCtx = srcC.getContext("2d", { willReadFrequently: true });
      const srcImg = srcCtx.createImageData(origW, origH);
      const sData = srcImg.data;
      for (let i = 0; i < alphaOriginal.length; i++) {
        const a = alphaOriginal[i];
        const idx = i * 4;
        sData[idx] = a;
        sData[idx + 1] = a;
        sData[idx + 2] = a;
        sData[idx + 3] = 255;
      }
      srcCtx.putImageData(srcImg, 0, 0);

      const dstC = new OffscreenCanvas(targetW, targetH);
      const dstCtx = dstC.getContext("2d", { willReadFrequently: true });
      dstCtx.imageSmoothingEnabled = true;
      dstCtx.imageSmoothingQuality = "high";
      dstCtx.drawImage(srcC, 0, 0, targetW, targetH);
      const dData = dstCtx.getImageData(0, 0, targetW, targetH).data;
      const out = new Uint8ClampedArray(targetW * targetH);
      for (let i = 0; i < out.length; i++) {
        out[i] = dData[i * 4];
      }
      return out;
    } catch (_) {
      // Fallback bilineal puro
    }
  }

  // Fallback bilineal puro en JS
  const out = new Uint8ClampedArray(targetW * targetH);
  const scaleX = origW / targetW;
  const scaleY = origH / targetH;
  for (let y = 0; y < targetH; y++) {
    const sy = Math.min(origH - 1, Math.max(0, (y + 0.5) * scaleY - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(origH - 1, y0 + 1);
    const fy = sy - y0;
    const row0 = y0 * origW;
    const row1 = y1 * origW;
    const dstRow = y * targetW;
    for (let x = 0; x < targetW; x++) {
      const sx = Math.min(origW - 1, Math.max(0, (x + 0.5) * scaleX - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(origW - 1, x0 + 1);
      const fx = sx - x0;
      const v0 = alphaOriginal[row0 + x0] * (1 - fx) + alphaOriginal[row0 + x1] * fx;
      const v1 = alphaOriginal[row1 + x0] * (1 - fx) + alphaOriginal[row1 + x1] * fx;
      out[dstRow + x] = Math.round(v0 * (1 - fy) + v1 * fy);
    }
  }
  return out;
}

function buildPassPlan(spec, requestedScale, noiseLevel) {
  if (requestedScale === 1) {
    if (noiseLevel === "none") return [];
    return [{ scale: 1, noise: noiseLevel }];
  }
  if (spec.nativeScales.includes(requestedScale)) {
    return [{ scale: requestedScale, noise: noiseLevel }];
  }
  if (requestedScale === 4 && spec.nativeScales.includes(2)) {
    return [
      { scale: 2, noise: noiseLevel },
      { scale: 2, noise: "none" },
    ];
  }
  return [{ scale: 2, noise: noiseLevel }];
}

/**
 * Calcula particiones adaptativas a lo largo de un eje para minimizar relleno
 * desperdiciado en bordes sin violar las restricciones de ventana de Swin-UNet/CUNet.
 */
function buildAxisSlices(length, maxTile, inputShrink, blendIn, arch) {
  const slices = [];
  let pos = 0;

  while (pos < length) {
    const remaining = length - pos;
    const neededInput = remaining + 2 * inputShrink;
    let aligned;

    if (arch === "swin") {
      // Swin-UNet exige (dim - 16) % 48 === 0 y dim >= 64
      aligned = Math.max(
        64,
        16 + Math.ceil(Math.max(0, neededInput - 16) / 48) * 48,
      );
    } else {
      // CUNet exige dim % 4 === 0 y núcleo útil >= 32
      aligned = Math.max(
        2 * inputShrink + 32,
        Math.ceil(neededInput / 4) * 4,
      );
    }

    const inputDim = Math.min(maxTile, aligned);
    const validDim = inputDim - 2 * inputShrink;
    slices.push({ pos, inputDim, validDim });

    if (pos + validDim >= length) break;
    pos += validDim - blendIn;
  }

  return slices;
}

/**
 * Comprueba si la tesela [x0..x0+validW, y0..y0+validH] intersecta la máscara ROI.
 */
function tileIntersectsRoi(
  roiMask,
  passW,
  passH,
  x0,
  y0,
  validW,
  validH,
) {
  if (!roiMask || !roiMask.data) return true;
  const { data, width: rw, height: rh } = roiMask;
  const sx = rw / passW;
  const sy = rh / passH;

  const rx0 = Math.max(0, Math.floor(x0 * sx));
  const ry0 = Math.max(0, Math.floor(y0 * sy));
  const rx1 = Math.min(rw, Math.ceil(Math.min(passW, x0 + validW) * sx));
  const ry1 = Math.min(rh, Math.ceil(Math.min(passH, y0 + validH) * sy));

  for (let y = ry0; y < ry1; y++) {
    const rowOff = y * rw;
    for (let x = rx0; x < rx1; x++) {
      if (data[rowOff + x] > 0) return true;
    }
  }
  return false;
}

/**
 * Rellena una tesela omitida (fuera de ROI) con copia rápida escalada del origen.
 */
function fillSkippedTile(
  srcPixels,
  srcW,
  srcH,
  rowBuf,
  targetW,
  outX0,
  x0,
  y0,
  tileCopyW,
  rowH,
  passScale,
) {
  for (let oy = 0; oy < rowH; oy++) {
    const sy = Math.min(srcH - 1, y0 + Math.floor(oy / passScale));
    const srcRowOff = sy * srcW;
    const dstRowOff = oy * targetW + outX0;
    for (let ox = 0; ox < tileCopyW; ox++) {
      const sx = Math.min(srcW - 1, x0 + Math.floor(ox / passScale));
      const sIdx = (srcRowOff + sx) * 4;
      const dIdx = (dstRowOff + ox) * 4;
      rowBuf[dIdx] = srcPixels[sIdx];
      rowBuf[dIdx + 1] = srcPixels[sIdx + 1];
      rowBuf[dIdx + 2] = srcPixels[sIdx + 2];
      rowBuf[dIdx + 3] = 255;
    }
  }
}

/**
 * Inferencia de una tesela rectangular [1, 3, inputH, inputW] reutilizando buffer
 * y consumiendo el tensor de salida sin copia intermedia antes de liberarlo.
 */
async function runSingleTileOnnx(
  session,
  srcPixels,
  srcW,
  srcH,
  startX,
  startY,
  inputW,
  inputH,
  onOutputData,
) {
  const planeSize = inputW * inputH;
  const totalFloats = 3 * planeSize;
  if (!reusableInputBuf || reusableInputBuf.length < totalFloats) {
    reusableInputBuf = new Float32Array(totalFloats);
  }
  const floatView =
    reusableInputBuf.length === totalFloats
      ? reusableInputBuf
      : reusableInputBuf.subarray(0, totalFloats);

  const inv255 = 1.0 / 255.0;
  for (let y = 0; y < inputH; y++) {
    const sy = Math.min(Math.max(0, startY + y), srcH - 1);
    const rowSrcOff = sy * srcW;
    const rowDstOff = y * inputW;
    for (let x = 0; x < inputW; x++) {
      const sx = Math.min(Math.max(0, startX + x), srcW - 1);
      const srcIdx = (rowSrcOff + sx) * 4;
      const dstIdx = rowDstOff + x;

      floatView[dstIdx] = srcPixels[srcIdx] * inv255;
      floatView[planeSize + dstIdx] = srcPixels[srcIdx + 1] * inv255;
      floatView[2 * planeSize + dstIdx] = srcPixels[srcIdx + 2] * inv255;
    }
  }

  const inputName = session.inputNames[0];
  const inputTensor = new ort.Tensor("float32", floatView, [
    1,
    3,
    inputH,
    inputW,
  ]);
  let results = null;

  try {
    const feeds = {};
    feeds[inputName] = inputTensor;
    results = await session.run(feeds);

    const outputName = session.outputNames[0];
    const outputTensor = results[outputName] || Object.values(results)[0];
    if (!outputTensor) {
      throw new Error(
        "La inferencia de ONNX Runtime no devolvió un tensor de salida.",
      );
    }

    const outData =
      typeof outputTensor.getData === "function"
        ? await outputTensor.getData()
        : outputTensor.data;

    if (!outData || outData.length === 0) {
      throw new Error("No se pudieron extraer los datos del tensor de salida.");
    }

    const dims = outputTensor.dims;
    const outH = dims[2];
    const outW = dims[3];

    // Verificación rápida anti-NaN/Inf (protege ante drivers GPU con FP16 inestable)
    const sampleStep = Math.max(1, Math.floor(outData.length / 64));
    for (let s = 0; s < outData.length; s += sampleStep) {
      if (!Number.isFinite(outData[s])) {
        throw new Error(
          "Salida numérica no finita (NaN/Inf) detectada en la inferencia.",
        );
      }
    }

    // Escribir directamente desde outData sin reservar ni copiar otro Float32Array gigante
    onOutputData(outData, outW, outH);
  } finally {
    if (inputTensor && typeof inputTensor.dispose === "function") {
      try {
        inputTensor.dispose();
      } catch (_) {}
    }
    if (results) {
      for (const k in results) {
        if (results[k] && typeof results[k].dispose === "function") {
          try {
            results[k].dispose();
          } catch (_) {}
        }
      }
    }
  }
}

/**
 * Ejecuta una pasada completa por teselas adaptativas con seam blending exacto
 * y soporte para salto de teselas fuera de ROI.
 */
async function runPassTiled(
  session,
  srcPixels,
  passW,
  passH,
  spec,
  passScale,
  maxTile,
  roiMask,
  passIndex,
  totalPasses,
  emitProgress,
) {
  const targetW = passW * passScale;
  const targetH = passH * passScale;
  const inputShrink = spec.inputShrinkByScale[passScale] ?? 8;
  const blendIn = spec.blendIn || 8;
  const blendOut = blendIn * passScale;

  const xSlices = buildAxisSlices(
    passW,
    maxTile,
    inputShrink,
    blendIn,
    spec.arch,
  );
  const ySlices = buildAxisSlices(
    passH,
    maxTile,
    inputShrink,
    blendIn,
    spec.arch,
  );

  const numTilesX = xSlices.length;
  const numTilesY = ySlices.length;
  const totalGridTiles = numTilesX * numTilesY;

  // Pre-evaluar máscara de actividad por tesela (ROI)
  const activeGrid = new Uint8Array(totalGridTiles);
  let activeTilesCount = 0;
  for (let ty = 0; ty < numTilesY; ty++) {
    const ys = ySlices[ty];
    for (let tx = 0; tx < numTilesX; tx++) {
      const xs = xSlices[tx];
      const active = tileIntersectsRoi(
        roiMask,
        passW,
        passH,
        xs.pos,
        ys.pos,
        xs.validDim,
        ys.validDim,
      );
      if (active) {
        activeGrid[ty * numTilesX + tx] = 1;
        activeTilesCount++;
      }
    }
  }

  if (roiMask && activeTilesCount < totalGridTiles) {
    const savedPct = Math.round(
      ((totalGridTiles - activeTilesCount) / totalGridTiles) * 100,
    );
    emitProgress(
      0,
      `ROI de máscara activo: procesando ${activeTilesCount}/${totalGridTiles} teselas (ahorro del ${savedPct}%)`,
      false,
    );
  }

  const outPixels = new Uint8ClampedArray(targetW * targetH * 4);
  let completedActive = 0;
  let lastProgressEmit = 0;

  for (let ty = 0; ty < numTilesY; ty++) {
    const ys = ySlices[ty];
    const y0 = ys.pos;
    const outY0 = y0 * passScale;
    const validOutH = ys.validDim * passScale;
    const rowH = Math.min(validOutH, targetH - outY0);
    if (rowH <= 0) continue;

    const rowBuf = new Uint8ClampedArray(targetW * rowH * 4);

    for (let tx = 0; tx < numTilesX; tx++) {
      const xs = xSlices[tx];
      const x0 = xs.pos;
      const outX0 = x0 * passScale;
      const validOutW = xs.validDim * passScale;
      const tileCopyW = Math.min(validOutW, targetW - outX0);
      const isActive = activeGrid[ty * numTilesX + tx] === 1;

      if (!isActive) {
        fillSkippedTile(
          srcPixels,
          passW,
          passH,
          rowBuf,
          targetW,
          outX0,
          x0,
          y0,
          tileCopyW,
          rowH,
          passScale,
        );
        continue;
      }

      const prevLeftActive =
        tx > 0 && activeGrid[ty * numTilesX + (tx - 1)] === 1;

      await runSingleTileOnnx(
        session,
        srcPixels,
        passW,
        passH,
        x0 - inputShrink,
        y0 - inputShrink,
        xs.inputDim,
        ys.inputDim,
        (outData, outW, outH) => {
          const outPlane = outW * outH;
          const cropOffX = Math.max(0, Math.round((outW - validOutW) / 2));
          const cropOffY = Math.max(0, Math.round((outH - validOutH) / 2));

          for (let oy = 0; oy < rowH; oy++) {
            const srcY = cropOffY + oy;
            if (srcY >= outH) break;
            const srcRowOff = srcY * outW + cropOffX;
            const dstRowOff = oy * targetW + outX0;

            for (let ox = 0; ox < tileCopyW; ox++) {
              const srcPos = srcRowOff + ox;
              const r = Math.min(255, Math.max(0, outData[srcPos] * 255.0));
              const g = Math.min(
                255,
                Math.max(0, outData[outPlane + srcPos] * 255.0),
              );
              const b = Math.min(
                255,
                Math.max(0, outData[2 * outPlane + srcPos] * 255.0),
              );

              const dstIdx = (dstRowOff + ox) * 4;
              if (prevLeftActive && blendOut > 0 && ox < blendOut) {
                const wx = (ox + 0.5) / blendOut;
                const invWx = 1.0 - wx;
                rowBuf[dstIdx] = Math.round(rowBuf[dstIdx] * invWx + r * wx);
                rowBuf[dstIdx + 1] = Math.round(
                  rowBuf[dstIdx + 1] * invWx + g * wx,
                );
                rowBuf[dstIdx + 2] = Math.round(
                  rowBuf[dstIdx + 2] * invWx + b * wx,
                );
                rowBuf[dstIdx + 3] = 255;
              } else {
                rowBuf[dstIdx] = Math.round(r);
                rowBuf[dstIdx + 1] = Math.round(g);
                rowBuf[dstIdx + 2] = Math.round(b);
                rowBuf[dstIdx + 3] = 255;
              }
            }
          }
        },
      );

      completedActive++;
      const now = performance.now();
      if (
        completedActive === activeTilesCount ||
        completedActive === 1 ||
        now - lastProgressEmit >= 200
      ) {
        lastProgressEmit = now;
        const pct = Math.floor(
          (completedActive / Math.max(1, activeTilesCount)) * 100,
        );
        const passPrefix =
          totalPasses > 1 ? ` Pasada ${passIndex}/${totalPasses}: ` : " ";
        emitProgress(
          pct,
          `${spec.label} (${passScale}x)${passPrefix}tesela ${completedActive}/${activeTilesCount} (${pct}%)`,
          true,
        );
      }
    }

    // Mezcla vertical en la franja superior donde ambas filas tienen teselas activas
    if (ty > 0 && blendOut > 0) {
      const overlapH = Math.min(blendOut, rowH);
      for (let tx = 0; tx < numTilesX; tx++) {
        const curActive = activeGrid[ty * numTilesX + tx] === 1;
        const prevActive = activeGrid[(ty - 1) * numTilesX + tx] === 1;
        if (!curActive && !prevActive) continue;

        const xs = xSlices[tx];
        const outX0 = xs.pos * passScale;
        const validOutW = xs.validDim * passScale;
        const tileCopyW = Math.min(validOutW, targetW - outX0);
        // Evitar doble mezcla en la intersección horizontal con tx - 1 solo si tx - 1 fue procesada
        const prevColHandled =
          tx > 0 &&
          (activeGrid[ty * numTilesX + (tx - 1)] === 1 ||
            activeGrid[(ty - 1) * numTilesX + (tx - 1)] === 1);
        const startOx = prevColHandled ? Math.min(blendOut, tileCopyW) : 0;

        if (curActive && prevActive) {
          for (let oy = 0; oy < overlapH; oy++) {
            const wy = (oy + 0.5) / blendOut;
            const invWy = 1.0 - wy;
            const prevRowOff = (outY0 + oy) * targetW;
            const curRowOff = oy * targetW;
            for (let x = outX0 + startOx; x < outX0 + tileCopyW; x++) {
              const pIdx = (prevRowOff + x) * 4;
              const cIdx = (curRowOff + x) * 4;
              rowBuf[cIdx] = Math.round(
                outPixels[pIdx] * invWy + rowBuf[cIdx] * wy,
              );
              rowBuf[cIdx + 1] = Math.round(
                outPixels[pIdx + 1] * invWy + rowBuf[cIdx + 1] * wy,
              );
              rowBuf[cIdx + 2] = Math.round(
                outPixels[pIdx + 2] * invWy + rowBuf[cIdx + 2] * wy,
              );
              rowBuf[cIdx + 3] = 255;
            }
          }
        } else if (prevActive && !curActive) {
          // Conservar la fila superior activa en vez de sobreescribir con tesela omitida
          for (let oy = 0; oy < overlapH; oy++) {
            const prevRowOff = (outY0 + oy) * targetW;
            const curRowOff = oy * targetW;
            for (let x = outX0 + startOx; x < outX0 + tileCopyW; x++) {
              const pIdx = (prevRowOff + x) * 4;
              const cIdx = (curRowOff + x) * 4;
              rowBuf[cIdx] = outPixels[pIdx];
              rowBuf[cIdx + 1] = outPixels[pIdx + 1];
              rowBuf[cIdx + 2] = outPixels[pIdx + 2];
              rowBuf[cIdx + 3] = 255;
            }
          }
        }
      }
    }

    // Copiar la fila completa al buffer final
    outPixels.set(rowBuf, outY0 * targetW * 4);
  }

  return { pixels: outPixels, width: targetW, height: targetH };
}

async function processImageTask(msg) {
  const {
    id,
    pixelsBuffer,
    width,
    height,
    options = {},
    roiMaskBuffer = null,
    roiMaskW = 0,
    roiMaskH = 0,
  } = msg;

  const emitProgress = (percent, message, isTileProgress = false) => {
    self.postMessage({
      id,
      type: "progress",
      percent,
      message,
      isTileProgress,
    });
  };

  const spec = resolveModelSpec(options.model);
  const noiseLevel = normalizeNoise(options.noise);
  const requestedScale = normalizeScale(options.scale);
  const passPlan = buildPassPlan(spec, requestedScale, noiseLevel);

  let workingPixels = new Uint8ClampedArray(pixelsBuffer);
  let curW = width;
  let curH = height;

  if (passPlan.length === 0) {
    self.postMessage(
      {
        id,
        type: "result",
        ok: true,
        pixelsBuffer: workingPixels.buffer,
        width: curW,
        height: curH,
      },
      [workingPixels.buffer],
    );
    return;
  }

  if (currentBackend === "detecting") {
    await detectBackend();
  }

  const roiMask =
    roiMaskBuffer && roiMaskW > 0 && roiMaskH > 0
      ? { data: new Uint8Array(roiMaskBuffer), width: roiMaskW, height: roiMaskH }
      : null;

  // Preservar canal alfa automáticamente si existe transparencia
  const hasAlpha = detectTransparency(workingPixels);
  let alphaOriginal = null;
  if (hasAlpha) {
    emitProgress(
      0,
      "Transparencia detectada: preparando bordes alfa sin halos...",
      false,
    );
    const bleed = createAlphaBleedPixels(workingPixels, curW, curH, 16);
    workingPixels = bleed.bleedPixels;
    alphaOriginal = bleed.alphaOriginal;
  }

  let preferredBackend = currentBackend === "webgpu" ? "webgpu" : "wasm";
  let allowFp16 = preferredBackend === "webgpu" && supportsShaderF16 && spec.supportsFp16;

  for (let i = 0; i < passPlan.length; i++) {
    const { scale: passScale, noise: passNoise } = passPlan[i];
    let passCompleted = false;
    let lastPassError = null;

    const profiles = [];
    if (preferredBackend === "webgpu") {
      if (allowFp16) {
        profiles.push({ backend: "webgpu", precision: "fp16" });
      }
      profiles.push({ backend: "webgpu", precision: "fp32" });
    }
    profiles.push({ backend: "wasm", precision: "fp32" });

    for (const profile of profiles) {
      const { backend: tryBackend, precision: tryPrecision } = profile;
      let sessionInfo;
      try {
        sessionInfo = await getOrCreateSession(
          spec,
          passNoise,
          passScale,
          tryBackend,
          tryPrecision,
          emitProgress,
        );
      } catch (err) {
        lastPassError = err;
        console.warn(
          `[Waifu2xWorker] Falló inicialización (${tryBackend}/${tryPrecision}):`,
          err,
        );
        if (tryPrecision === "fp16") {
          allowFp16 = false;
          emitProgress(
            0,
            "FP16 no disponible para este modelo/GPU; cambiando automáticamente a FP32...",
            false,
          );
        } else if (tryBackend === "webgpu") {
          emitProgress(
            0,
            "WebGPU no pudo inicializar este modelo; cambiando automáticamente a WebAssembly (CPU)...",
            false,
          );
        }
        continue;
      }

      if (!sessionInfo) {
        passCompleted = true;
        break;
      }

      const activeBackend = sessionInfo.backendUsed;
      const tileSizes =
        activeBackend === "webgpu"
          ? tryPrecision === "fp16" && spec.tileSizesWebGpuFp16
            ? spec.tileSizesWebGpuFp16
            : spec.tileSizesWebGpu
          : spec.tileSizesWasm;

      for (const maxTile of tileSizes) {
        try {
          const out = await runPassTiled(
            sessionInfo.session,
            workingPixels,
            curW,
            curH,
            spec,
            passScale,
            maxTile,
            roiMask,
            i + 1,
            passPlan.length,
            emitProgress,
          );
          workingPixels = out.pixels;
          curW = out.width;
          curH = out.height;
          preferredBackend = activeBackend;
          passCompleted = true;
          break;
        } catch (err) {
          lastPassError = err;
          console.warn(
            `[Waifu2xWorker] Falló pasada ${passScale}x (${activeBackend}/${tryPrecision}, tile ${maxTile}):`,
            err,
          );
          if (tryPrecision === "fp16" && String(err?.message || "").includes("NaN")) {
            allowFp16 = false;
            emitProgress(
              0,
              "Inestabilidad numérica en FP16; cambiando automáticamente a FP32...",
              false,
            );
            break;
          }
          emitProgress(
            0,
            `Error en ${activeBackend.toUpperCase()} (${tryPrecision.toUpperCase()}) con tesela ${maxTile}px; reintentando configuración segura...`,
            false,
          );
        }
      }

      if (passCompleted) break;
      await releaseSessionByKey(sessionInfo.key);
    }

    if (!passCompleted) {
      throw new Error(
        `Falló la inferencia Waifu2x (${spec.label} ${passScale}x): ${lastPassError?.message || lastPassError}`,
        { cause: lastPassError },
      );
    }
  }

  if (alphaOriginal) {
    const scaledAlpha = upscaleAlphaChannel(
      alphaOriginal,
      width,
      height,
      curW,
      curH,
    );
    for (let i = 0; i < scaledAlpha.length; i++) {
      workingPixels[i * 4 + 3] = scaledAlpha[i];
    }
  }

  self.postMessage(
    {
      id,
      type: "result",
      ok: true,
      pixelsBuffer: workingPixels.buffer,
      width: curW,
      height: curH,
    },
    [workingPixels.buffer],
  );
}

self.onmessage = async (event) => {
  const msg = event.data;
  if (!msg || typeof msg.type !== "string") return;

  try {
    if (msg.type === "detectBackend") {
      const info = await detectBackend();
      self.postMessage({ id: msg.id, type: "detectBackend", ok: true, ...info });
    } else if (msg.type === "processImage") {
      await processImageTask(msg);
    }
  } catch (err) {
    self.postMessage({
      id: msg.id,
      type: "error",
      ok: false,
      message: err?.message || String(err),
    });
  }
};
