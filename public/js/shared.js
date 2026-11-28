/**
 * ==============================================================================
 * Núcleo Compartido de la Suite (js/shared.js)
 * ==============================================================================
 * Gestiona el selector de modo de la aplicación, inicialización de OpenCV.js
 * y ONNX/Waifu2x, logs por herramienta, visor de comparación reutilizable
 * (Pointer Events: zoom/paneo/deslizador) y diálogos nativos animados.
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
  const dialogTimers = new WeakMap();
  let processHandler = null;

  function init() {
    setupModeSwitcher();
    setupWaifu2xStatePersistence();
    initWaifu2xBackend();

    const btnProcess = document.getElementById("btnProcess");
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
    const modeButtons = document.querySelectorAll(".modeBtn[data-mode]");
    modeButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextMode = btn.getAttribute("data-mode");
        if (nextMode) setMode(nextMode);
      });
    });
  }

  function setupWaifu2xStatePersistence() {
    const scaleEl = document.getElementById("paramWaifu2xScale");
    const noiseEl = document.getElementById("paramWaifu2xNoise");
    const modelEl = document.getElementById("paramWaifu2xModel");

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
    const scaleEl = document.getElementById("paramWaifu2xScale");
    const noiseEl = document.getElementById("paramWaifu2xNoise");
    const modelEl = document.getElementById("paramWaifu2xModel");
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
    // 1. Actualizar botones e indicador deslizante del selector
    const switcher = document.getElementById("modeSwitcher");
    if (switcher) {
      switcher.setAttribute("data-active-mode", mode);
    }

    document.querySelectorAll(".modeBtn[data-mode]").forEach((btn) => {
      const isSelected = btn.getAttribute("data-mode") === mode;
      btn.classList.toggle("active", isSelected);
      btn.setAttribute("aria-selected", isSelected ? "true" : "false");
    });

    // 2. Alternar visibilidad de bloques específicos por herramienta
    document.querySelectorAll("[data-tool]").forEach((el) => {
      const targetTool = el.getAttribute("data-tool");
      el.classList.toggle("toolHidden", targetTool !== mode);
    });

    // 3. Restaurar configuración Waifu2x propia de este modo
    restoreWaifu2xSelects(mode);

    // 4. Sincronizar consola de logs del modo activo
    const consoleBox = document.getElementById("consoleOutput");
    if (consoleBox) {
      const modeLog = logsByMode[mode] || "";
      consoleBox.innerText = modeLog;
      consoleBox.style.display = modeLog ? "block" : "none";
      if (modeLog) {
        consoleBox.scrollTop = consoleBox.scrollHeight;
      }
    }

    // 5. Texto y estado del botón principal de proceso
    const btnProcess = document.getElementById("btnProcess");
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
    document.querySelectorAll(".modeBtn[data-mode]").forEach((btn) => {
      btn.disabled = isBusy;
    });
  }

  async function initWaifu2xBackend() {
    if (typeof Waifu2xEngine !== "undefined") {
      const backendName = await Waifu2xEngine.detectBackend();
      const badge = document.getElementById("waifu2xBackendBadge");
      if (badge) {
        badge.innerText = backendName;
        badge.className = backendName.includes("WebGPU")
          ? "badge badgeRecommended"
          : "badge badgeInfo";
      }
    }
  }

  function markOpenCvReady() {
    openCvLoaded = true;
    const loadingOverlay = document.getElementById("loadingOverlay");
    if (loadingOverlay) {
      loadingOverlay.classList.add("isHidden");
      loadingOverlay.setAttribute("aria-hidden", "true");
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
      const consoleBox = document.getElementById("consoleOutput");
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
      const consoleBox = document.getElementById("consoleOutput");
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

  // ────────────────────────────────────────────────────────────────────────────
  // GESTIÓN DE DIÁLOGOS NATIVOS (<dialog>) CON TRANSICIONES INTERRUMPIBLES
  // ────────────────────────────────────────────────────────────────────────────

  function openDialog(dialog) {
    if (!dialog) return;
    const pendingTimer = dialogTimers.get(dialog);
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      dialogTimers.delete(dialog);
    }
    dialog.classList.remove("isClosing");
    if (typeof dialog.showModal === "function") {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else {
      dialog.setAttribute("open", "");
    }
  }

  function closeDialog(dialog, onClosed = null) {
    if (!dialog) {
      if (typeof onClosed === "function") onClosed();
      return;
    }

    const isOpen =
      typeof dialog.open === "boolean"
        ? dialog.open
        : dialog.hasAttribute("open");
    if (!isOpen || dialog.classList.contains("isClosing")) return;

    const finish = () => {
      const timer = dialogTimers.get(dialog);
      if (timer) {
        clearTimeout(timer);
        dialogTimers.delete(dialog);
      }
      dialog.removeEventListener("transitionend", handleTransitionEnd);
      if (!dialog.classList.contains("isClosing")) return;
      dialog.classList.remove("isClosing");
      if (typeof dialog.close === "function") {
        if (dialog.open) dialog.close();
      } else {
        dialog.removeAttribute("open");
      }
      if (typeof onClosed === "function") onClosed();
    };

    const handleTransitionEnd = (e) => {
      if (e.target !== dialog) return;
      if (e.propertyName === "opacity" || e.propertyName === "transform") {
        finish();
      }
    };

    dialog.classList.add("isClosing");
    dialog.addEventListener("transitionend", handleTransitionEnd);
    const fallbackMs = window.matchMedia("(prefers-reduced-motion: reduce)")
      .matches
      ? 180
      : 240;
    const timer = setTimeout(finish, fallbackMs);
    dialogTimers.set(dialog, timer);
  }

  function bindDialogDismiss(dialog, onDismiss) {
    if (!dialog || typeof onDismiss !== "function") return;
    let startedOnBackdrop = false;

    dialog.addEventListener("pointerdown", (e) => {
      startedOnBackdrop = e.target === dialog;
    });

    dialog.addEventListener("click", (e) => {
      if (e.target === dialog && startedOnBackdrop) {
        onDismiss();
      }
      startedOnBackdrop = false;
    });

    dialog.addEventListener("cancel", (e) => {
      e.preventDefault();
      onDismiss();
    });
  }

  function showCustomConfirm(message, acceptText = "Borrar Todo") {
    return new Promise((resolve) => {
      const modal = document.getElementById("confirmModal");
      const text = document.getElementById("confirmModalText");
      const btnCancel = document.getElementById("confirmCancel");
      const btnAccept = document.getElementById("confirmAccept");

      if (!modal || !text || !btnCancel || !btnAccept) {
        resolve(confirm(message));
        return;
      }

      text.innerText = message;
      btnAccept.innerText = acceptText;

      let settled = false;
      let startedOnBackdrop = false;

      const settle = (result) => {
        if (settled) return;
        settled = true;
        btnCancel.removeEventListener("click", handleCancel);
        btnAccept.removeEventListener("click", handleAccept);
        modal.removeEventListener("cancel", handleNativeCancel);
        modal.removeEventListener("pointerdown", handlePointerDown);
        modal.removeEventListener("click", handleBackdropClick);
        closeDialog(modal);
        resolve(result);
      };

      const handleCancel = () => settle(false);
      const handleAccept = () => settle(true);
      const handleNativeCancel = (e) => {
        e.preventDefault();
        settle(false);
      };
      const handlePointerDown = (e) => {
        startedOnBackdrop = e.target === modal;
      };
      const handleBackdropClick = (e) => {
        if (e.target === modal && startedOnBackdrop) {
          settle(false);
        }
        startedOnBackdrop = false;
      };

      btnCancel.addEventListener("click", handleCancel);
      btnAccept.addEventListener("click", handleAccept);
      modal.addEventListener("cancel", handleNativeCancel);
      modal.addEventListener("pointerdown", handlePointerDown);
      modal.addEventListener("click", handleBackdropClick);

      openDialog(modal);
    });
  }

  /**
   * Crea un visor de comparación interactivo reutilizable con Zoom, Paneo y Deslizador
   * mediante Pointer Events y captura de puntero 1:1.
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
    let activePointerId = null;
    let dragMode = null; // "pan" | "slide"
    let startX = 0;
    let startY = 0;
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
      handleEl.setAttribute("aria-valuenow", String(Math.round(sliderPercent)));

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
        if (activePointerId !== null) return;
        if (e.pointerType === "mouse" && e.button !== 0) return;
        e.stopPropagation();
        e.preventDefault();
        activePointerId = e.pointerId;
        dragMode = "slide";
        try {
          handleEl.setPointerCapture(e.pointerId);
        } catch (_) {}
      };

      const startPan = (e) => {
        if (activePointerId !== null) return;
        if (e.target === handleEl || handleEl.contains(e.target)) return;
        if (e.pointerType === "mouse" && e.button !== 0) return;
        activePointerId = e.pointerId;
        dragMode = "pan";
        startX = e.clientX - panX;
        startY = e.clientY - panY;
        viewerEl.style.cursor = "grabbing";
        try {
          viewerEl.setPointerCapture(e.pointerId);
        } catch (_) {}
      };

      const onPointerMove = (e) => {
        if (e.pointerId !== activePointerId || !dragMode) return;

        if (dragMode === "pan") {
          panX = e.clientX - startX;
          panY = e.clientY - startY;
          updateTransform();
        } else if (dragMode === "slide") {
          const rect = viewerEl.getBoundingClientRect();
          const relX = e.clientX - rect.left;
          sliderPercent = Math.max(0, Math.min(100, (relX / rect.width) * 100));
          updateSliderPosition();
        }
      };

      const onPointerEnd = (e) => {
        if (e.pointerId !== activePointerId) return;
        try {
          if (dragMode === "slide") {
            handleEl.releasePointerCapture(e.pointerId);
          } else if (dragMode === "pan") {
            viewerEl.releasePointerCapture(e.pointerId);
          }
        } catch (_) {}
        activePointerId = null;
        dragMode = null;
        viewerEl.style.cursor = "grab";
      };

      handleEl.addEventListener("pointerdown", startSlide);
      handleEl.addEventListener("pointermove", onPointerMove);
      handleEl.addEventListener("pointerup", onPointerEnd);
      handleEl.addEventListener("pointercancel", onPointerEnd);

      viewerEl.addEventListener("pointerdown", startPan);
      viewerEl.addEventListener("pointermove", onPointerMove);
      viewerEl.addEventListener("pointerup", onPointerEnd);
      viewerEl.addEventListener("pointercancel", onPointerEnd);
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
    openDialog,
    closeDialog,
    bindDialogDismiss,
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
