/**
 * ==============================================================================
 * Núcleo Compartido de la Suite (js/shared.js)
 * ==============================================================================
 * Gestiona el selector de modo de la aplicación, inicialización de OpenCV.js
 * y ONNX/Waifu2x, logs por herramienta, visor de comparación reutilizable
 * (zoom/paneo/deslizador) y modales de confirmación.
 * ==============================================================================
 */

window.AppShared = (function () {
  "use strict";

  let activeMode = "cleaner";
  let openCvLoaded = false;
  let isBusy = false;

  const logsByMode = {
    cleaner: "",
    upscaler: "",
  };

  const waifu2xStateByMode = {
    cleaner: { scale: "2x", noise: "2", model: "cunet" },
    upscaler: { scale: "2x", noise: "2", model: "cunet" },
  };

  const modeHandlers = {};
  let processHandler = null;

  function init() {
    setupModeSwitcher();
    setupWaifu2xStatePersistence();
    initWaifu2xBackend();

    const btnProcess = document.getElementById("btn-process");
    if (btnProcess) {
      btnProcess.addEventListener("click", () => {
        if (typeof processHandler === "function") {
          processHandler();
        }
      });
    }

    // Si OpenCV terminó antes de DOMContentLoaded
    if (typeof cv !== "undefined" && cv.Mat && !openCvLoaded) {
      markOpenCvReady();
    }

    applyModeUI(activeMode);
  }

  function setupModeSwitcher() {
    const modeButtons = document.querySelectorAll(".mode-btn[data-mode]");
    modeButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextMode = btn.getAttribute("data-mode");
        if (nextMode) setMode(nextMode);
      });
    });
  }

  function setupWaifu2xStatePersistence() {
    const scaleEl = document.getElementById("param-waifu2x-scale");
    const noiseEl = document.getElementById("param-waifu2x-noise");
    const modelEl = document.getElementById("param-waifu2x-model");

    const syncState = () => {
      if (scaleEl) waifu2xStateByMode[activeMode].scale = scaleEl.value;
      if (noiseEl) waifu2xStateByMode[activeMode].noise = noiseEl.value;
      if (modelEl) waifu2xStateByMode[activeMode].model = modelEl.value;
    };

    if (scaleEl) scaleEl.addEventListener("change", syncState);
    if (noiseEl) noiseEl.addEventListener("change", syncState);
    if (modelEl) modelEl.addEventListener("change", syncState);
  }

  function restoreWaifu2xSelects(mode) {
    const saved = waifu2xStateByMode[mode];
    if (!saved) return;
    const scaleEl = document.getElementById("param-waifu2x-scale");
    const noiseEl = document.getElementById("param-waifu2x-noise");
    const modelEl = document.getElementById("param-waifu2x-model");
    if (scaleEl) scaleEl.value = saved.scale;
    if (noiseEl) noiseEl.value = saved.noise;
    if (modelEl) modelEl.value = saved.model;
  }

  function setMode(mode) {
    if (isBusy || (mode !== "cleaner" && mode !== "upscaler")) return;
    if (mode === activeMode) return;

    activeMode = mode;
    applyModeUI(mode);
  }

  function applyModeUI(mode) {
    // 1. Actualizar botones del selector
    document.querySelectorAll(".mode-btn[data-mode]").forEach((btn) => {
      const isSelected = btn.getAttribute("data-mode") === mode;
      btn.classList.toggle("active", isSelected);
      btn.setAttribute("aria-selected", isSelected ? "true" : "false");
    });

    // 2. Alternar visibilidad de bloques específicos por herramienta
    document.querySelectorAll("[data-tool]").forEach((el) => {
      const targetTool = el.getAttribute("data-tool");
      el.classList.toggle("tool-hidden", targetTool !== mode);
    });

    // 3. Restaurar configuración Waifu2x propia de este modo
    restoreWaifu2xSelects(mode);

    // 4. Sincronizar consola de logs del modo activo
    const consoleBox = document.getElementById("console-output");
    if (consoleBox) {
      const modeLog = logsByMode[mode] || "";
      consoleBox.innerText = modeLog;
      consoleBox.style.display = modeLog ? "block" : "none";
      if (modeLog) {
        consoleBox.scrollTop = consoleBox.scrollHeight;
      }
    }

    // 5. Texto y estado del botón principal de proceso
    const btnProcess = document.getElementById("btn-process");
    if (btnProcess) {
      btnProcess.innerText =
        mode === "cleaner" ? "Procesar Imagen" : "Procesar Imágenes";
    }

    // 6. Notificar a módulos registrados
    Object.values(modeHandlers).forEach((handler) => {
      if (typeof handler.onModeChange === "function") {
        handler.onModeChange(mode);
      }
    });
  }

  function registerModule(mode, handlers) {
    modeHandlers[mode] = handlers || {};
    if (mode === activeMode && typeof handlers.onModeChange === "function") {
      handlers.onModeChange(activeMode);
    }
  }

  function setProcessHandler(fn) {
    processHandler = fn;
  }

  function setBusy(busy) {
    isBusy = Boolean(busy);
    document.querySelectorAll(".mode-btn[data-mode]").forEach((btn) => {
      btn.disabled = isBusy;
    });
  }

  async function initWaifu2xBackend() {
    if (typeof Waifu2xEngine !== "undefined") {
      const backendName = await Waifu2xEngine.detectBackend();
      const badge = document.getElementById("waifu2x-backend-badge");
      if (badge) {
        badge.innerText = backendName;
        badge.className = backendName.includes("WebGPU")
          ? "badge badge-recommended"
          : "badge badge-info";
      }
    }
  }

  function markOpenCvReady() {
    openCvLoaded = true;
    const loadingOverlay = document.getElementById("loading-overlay");
    if (loadingOverlay) {
      loadingOverlay.style.display = "none";
    }
    console.log("[+] OpenCV.js cargado correctamente.");
  }

  function log(msg, type = "info", targetMode = activeMode) {
    let prefix = "[*]";
    if (type === "success") prefix = "[+]";
    if (type === "error") prefix = "[-]";

    const line = `${prefix} ${msg}\n`;
    logsByMode[targetMode] = (logsByMode[targetMode] || "") + line;

    if (targetMode === activeMode) {
      const consoleBox = document.getElementById("console-output");
      if (consoleBox) {
        consoleBox.style.display = "block";
        consoleBox.innerText = logsByMode[targetMode];
        consoleBox.scrollTop = consoleBox.scrollHeight;
      }
    }
  }

  function clearLog(targetMode = activeMode) {
    logsByMode[targetMode] = "";
    if (targetMode === activeMode) {
      const consoleBox = document.getElementById("console-output");
      if (consoleBox) {
        consoleBox.innerText = "";
        consoleBox.style.display = "none";
      }
    }
  }

  function yieldToUI(ms = 20) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function formatBytes(bytes, decimals = 2) {
    if (!+bytes) return "0 Bytes";
    const k = 1024;
    const dm = decimals < 0 ? 0 : decimals;
    const sizes = ["Bytes", "KB", "MB", "GB"];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return `${parseFloat((bytes / Math.pow(k, i)).toFixed(dm))} ${sizes[i]}`;
  }

  function safeDeleteCvObjects(...objs) {
    for (const obj of objs) {
      if (obj && typeof obj.delete === "function") {
        try {
          obj.delete();
        } catch (_) {
          // Ignorar si ya fue liberado
        }
      }
    }
  }

  function showCustomConfirm(message, acceptText = "Borrar Todo") {
    return new Promise((resolve) => {
      const modal = document.getElementById("confirm-modal");
      const text = document.getElementById("confirm-modal-text");
      const btnCancel = document.getElementById("confirm-cancel");
      const btnAccept = document.getElementById("confirm-accept");

      if (!modal || !text || !btnCancel || !btnAccept) {
        resolve(confirm(message));
        return;
      }

      text.innerText = message;
      btnAccept.innerText = acceptText;
      modal.style.display = "flex";
      modal.style.zIndex = "200";

      const cleanup = () => {
        modal.style.display = "none";
        btnCancel.removeEventListener("click", handleCancel);
        btnAccept.removeEventListener("click", handleAccept);
      };

      const handleCancel = () => {
        cleanup();
        resolve(false);
      };

      const handleAccept = () => {
        cleanup();
        resolve(true);
      };

      btnCancel.addEventListener("click", handleCancel);
      btnAccept.addEventListener("click", handleAccept);
    });
  }

  /**
   * Crea un visor de comparación interactivo reutilizable con Zoom, Paneo y Deslizador.
   */
  function createCompareViewer({
    viewerEl,
    panZoomEl,
    handleEl,
    imgBeforeEl,
    imgAfterEl,
    resetBtnEl = null,
  }) {
    let scale = 1;
    let panX = 0;
    let panY = 0;
    let isPanning = false;
    let startX = 0;
    let startY = 0;
    let isSliding = false;
    let sliderPercent = 50;
    let imgW = 0;
    let imgH = 0;

    function updateTransform() {
      if (!panZoomEl) return;
      panZoomEl.style.transform = `translate(${panX}px, ${panY}px) scale(${scale})`;
      updateSliderPosition();
    }

    function updateSliderPosition() {
      if (!handleEl || !viewerEl || !imgAfterEl || !imgW) return;
      handleEl.style.left = `${sliderPercent}%`;

      const viewerW = viewerEl.clientWidth;
      if (!viewerW) return;
      const screenX = (sliderPercent / 100) * viewerW;
      const localX = (screenX - panX) / scale;
      const localPercent = Math.max(0, Math.min(100, (localX / imgW) * 100));

      imgAfterEl.style.clipPath = `inset(0 0 0 ${localPercent}%)`;
    }

    function fitAndCenter(fitMargin = 1.0) {
      if (!viewerEl || !panZoomEl || !imgW || !imgH) return;

      panZoomEl.style.width = `${imgW}px`;
      panZoomEl.style.height = `${imgH}px`;

      const viewerW = viewerEl.clientWidth;
      const viewerH = viewerEl.clientHeight;
      if (!viewerW || !viewerH) return;

      const scaleX = viewerW / imgW;
      const scaleY = viewerH / imgH;
      scale = Math.min(scaleX, scaleY) * fitMargin;

      panX = (viewerW - imgW * scale) / 2;
      panY = (viewerH - imgH * scale) / 2;
      sliderPercent = 50;

      updateTransform();
    }

    function setImages(beforeSrc, afterSrc, options = {}) {
      const fitMargin = options.fitMargin || 1.0;
      return new Promise((resolve) => {
        if (!imgBeforeEl || !imgAfterEl) {
          resolve();
          return;
        }

        const onAfterLoaded = () => {
          imgW = imgAfterEl.naturalWidth || options.fallbackW || 0;
          imgH = imgAfterEl.naturalHeight || options.fallbackH || 0;
          fitAndCenter(fitMargin);
          resolve();
        };

        imgBeforeEl.src = beforeSrc;
        imgAfterEl.onload = onAfterLoaded;
        imgAfterEl.src = afterSrc;

        if (imgAfterEl.complete && imgAfterEl.naturalWidth > 0) {
          onAfterLoaded();
        }
      });
    }

    function getClientPos(e) {
      if (e.touches && e.touches.length > 0) {
        return { x: e.touches[0].clientX, y: e.touches[0].clientY };
      }
      return { x: e.clientX, y: e.clientY };
    }

    if (resetBtnEl) {
      resetBtnEl.addEventListener("click", () => fitAndCenter());
    }

    if (viewerEl && handleEl) {
      viewerEl.addEventListener(
        "wheel",
        (e) => {
          e.preventDefault();
          const rect = viewerEl.getBoundingClientRect();
          const mouseX = e.clientX - rect.left;
          const mouseY = e.clientY - rect.top;

          const localX = (mouseX - panX) / scale;
          const localY = (mouseY - panY) / scale;

          const zoomFactor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
          scale = Math.min(Math.max(0.1, scale * zoomFactor), 20);

          panX = mouseX - localX * scale;
          panY = mouseY - localY * scale;
          updateTransform();
        },
        { passive: false },
      );

      const startSlide = (e) => {
        e.stopPropagation();
        if (e.cancelable) e.preventDefault();
        isSliding = true;
      };

      const startPan = (e) => {
        if (e.target === handleEl || handleEl.contains(e.target)) return;
        if (e.touches && e.touches.length > 1) return;
        const pos = getClientPos(e);
        isPanning = true;
        startX = pos.x - panX;
        startY = pos.y - panY;
        viewerEl.style.cursor = "grabbing";
      };

      const onMove = (e) => {
        if (!isPanning && !isSliding) return;
        const pos = getClientPos(e);

        if (isPanning) {
          panX = pos.x - startX;
          panY = pos.y - startY;
          updateTransform();
        }

        if (isSliding) {
          const rect = viewerEl.getBoundingClientRect();
          const relX = pos.x - rect.left;
          sliderPercent = Math.max(0, Math.min(100, (relX / rect.width) * 100));
          updateSliderPosition();
        }
      };

      const onEnd = () => {
        if (isPanning) {
          isPanning = false;
          viewerEl.style.cursor = "grab";
        }
        isSliding = false;
      };

      handleEl.addEventListener("mousedown", startSlide);
      handleEl.addEventListener("touchstart", startSlide, { passive: false });

      viewerEl.addEventListener("mousedown", startPan);
      viewerEl.addEventListener("touchstart", startPan, { passive: true });

      window.addEventListener("mousemove", onMove);
      window.addEventListener("touchmove", onMove, { passive: true });

      window.addEventListener("mouseup", onEnd);
      window.addEventListener("touchend", onEnd);
    }

    return {
      setImages,
      fitAndCenter,
    };
  }

  window.addEventListener("DOMContentLoaded", init);

  return {
    getActiveMode: () => activeMode,
    setMode,
    isOpenCvReady: () => openCvLoaded,
    markOpenCvReady,
    registerModule,
    setProcessHandler,
    setBusy,
    log,
    clearLog,
    yieldToUI,
    formatBytes,
    safeDeleteCvObjects,
    showCustomConfirm,
    createCompareViewer,
  };
})();

// Callbacks globales requeridos por el script asíncrono de OpenCV.js
window.onOpenCvReady = function () {
  window.AppShared.markOpenCvReady();
};

window.onOpenCvError = function () {
  alert("Error al cargar OpenCV.js. Por favor, recarga la página.");
};
