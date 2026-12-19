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

  const progressActiveByMode = {
    cleaner: false,
    upscaler: false,
  };

  const waifu2xStateByMode = {
    cleaner: { scale: "auto", noise: "2", model: "swin_unet_art" },
    upscaler: { scale: "auto", noise: "2", model: "swin_unet_art" },
  };

  const modeHandlers = {};
  let processHandler = null;
  let supportsDisplayTransition;

  function initOpenCvLoader() {
    const opencvScript = document.getElementById("opencvScript");
    if (opencvScript) {
      opencvScript.addEventListener("load", () => {
        if (!openCvLoaded) markOpenCvReady();
      });
      opencvScript.addEventListener("error", handleOpenCvError);
    }
    if (typeof cv !== "undefined" && cv.Mat && !openCvLoaded) {
      markOpenCvReady();
    }
  }

  function handleOpenCvError() {
    alert("Error al cargar OpenCV.js. Por favor, recarga la página.");
  }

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

    if (typeof cv !== "undefined" && cv.Mat && !openCvLoaded) {
      markOpenCvReady();
    }

    applyModeUI(activeMode);
  }

  function setupModeSwitcher() {
    const switcher = document.getElementById("modeSwitcher");
    const modeButtons = document.querySelectorAll(".modeBtn[data-mode]");
    modeButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextMode = btn.getAttribute("data-mode");
        if (nextMode) setMode(nextMode);
      });
    });

    if (switcher) {
      switcher.addEventListener("keydown", (e) => {
        const tabs = Array.from(
          switcher.querySelectorAll('.modeBtn[role="tab"]'),
        );
        const currentIndex = tabs.indexOf(document.activeElement);
        if (currentIndex === -1 || tabs.length === 0) return;

        let nextIndex = null;
        if (e.key === "ArrowRight") {
          nextIndex = (currentIndex + 1) % tabs.length;
        } else if (e.key === "ArrowLeft") {
          nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
        } else if (e.key === "Home") {
          nextIndex = 0;
        } else if (e.key === "End") {
          nextIndex = tabs.length - 1;
        }

        if (nextIndex === null) return;
        e.preventDefault();
        const nextTab = tabs[nextIndex];
        const nextMode = nextTab.getAttribute("data-mode");
        if (nextMode && !isBusy) {
          setMode(nextMode);
          nextTab.focus();
        }
      });
    }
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
      btn.setAttribute("tabindex", isSelected ? "0" : "-1");
      btn.toggleAttribute("focusgroupstart", isSelected);
    });

    document.title =
      mode === "cleaner"
        ? "Limpieza de Portadas | Suite de Ilustraciones Web"
        : "Escalado por Lotes | Suite de Ilustraciones Web";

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
      consoleBox.textContent = modeLog;
      consoleBox.hidden = !modeLog;
      if (modeLog) {
        consoleBox.scrollTop = consoleBox.scrollHeight;
      }
    }

    // 5. Texto y estado del botón principal de proceso
    const btnProcess = document.getElementById("btnProcess");
    if (btnProcess) {
      btnProcess.textContent =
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
        badge.textContent = backendName;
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
    progressActiveByMode[targetMode] = false;

    if (targetMode === activeMode) {
      const consoleBox = document.getElementById("consoleOutput");
      if (consoleBox) {
        consoleBox.hidden = false;
        consoleBox.textContent = logsByMode[targetMode];
        consoleBox.scrollTop = consoleBox.scrollHeight;
      }
    }
  }

  /**
   * Actualiza la última línea de progreso en sitio (evita spam de decenas de
   * líneas de teselas y reduce trabajo de layout en el DOM).
   */
  function logProgress(msg, targetMode = activeMode) {
    const line = `[*] ${msg}\n`;
    const current = logsByMode[targetMode] || "";

    if (progressActiveByMode[targetMode] && current.length > 0) {
      const trimmed = current.endsWith("\n") ? current.slice(0, -1) : current;
      const lastNl = trimmed.lastIndexOf("\n");
      const base = lastNl >= 0 ? trimmed.slice(0, lastNl + 1) : "";
      logsByMode[targetMode] = base + line;
    } else {
      logsByMode[targetMode] = current + line;
      progressActiveByMode[targetMode] = true;
    }

    if (targetMode === activeMode) {
      const consoleBox = document.getElementById("consoleOutput");
      if (consoleBox) {
        consoleBox.hidden = false;
        consoleBox.textContent = logsByMode[targetMode];
        consoleBox.scrollTop = consoleBox.scrollHeight;
      }
    }
  }

  function clearLog(targetMode = activeMode) {
    logsByMode[targetMode] = "";
    progressActiveByMode[targetMode] = false;
    if (targetMode === activeMode) {
      const consoleBox = document.getElementById("consoleOutput");
      if (consoleBox) {
        consoleBox.textContent = "";
        consoleBox.hidden = true;
      }
    }
  }

  async function yieldToUI(ms = 0) {
    if (ms <= 0 && "scheduler" in window && "yield" in window.scheduler) {
      await window.scheduler.yield();
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, ms));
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
  // GESTIÓN DE DIÁLOGOS NATIVOS (<dialog>) CON TRANSICIONES TOP-LAYER
  // ────────────────────────────────────────────────────────────────────────────

  function canTransitionDisplay() {
    if (supportsDisplayTransition !== undefined) {
      return supportsDisplayTransition;
    }
    if (
      !window.CSS?.supports?.("transition-behavior", "allow-discrete") ||
      !document.body
    ) {
      return false;
    }
    const probe = document.createElement("div");
    probe.style.cssText =
      "transition: display 1s allow-discrete !important; display: block;";
    document.body.appendChild(probe);
    getComputedStyle(probe).display;
    probe.style.display = "none";
    supportsDisplayTransition = getComputedStyle(probe).display === "block";
    probe.remove();
    return supportsDisplayTransition;
  }

  function supportsTopLayerExit() {
    return window.CSS?.supports?.("overlay", "auto") && canTransitionDisplay();
  }

  function isPointerOutsideDialog(e, dialog) {
    const rect = dialog.getBoundingClientRect();
    return (
      e.clientX < rect.left ||
      e.clientX > rect.right ||
      e.clientY < rect.top ||
      e.clientY > rect.bottom
    );
  }

  function openDialog(dialog) {
    if (!dialog) return;
    dialog.removeAttribute("data-closing");
    if (typeof dialog.showModal === "function") {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else {
      dialog.setAttribute("open", "");
    }
  }

  async function closeDialog(dialog, onClosed = null) {
    if (!dialog) {
      if (typeof onClosed === "function") onClosed();
      return;
    }

    const isOpen =
      typeof dialog.open === "boolean"
        ? dialog.open
        : dialog.hasAttribute("open");
    if (!isOpen || dialog.hasAttribute("data-closing")) return;

    if (!supportsTopLayerExit()) {
      dialog.setAttribute("data-closing", "");
      const animations = dialog.getAnimations({ subtree: true });
      if (animations.length > 0) {
        await Promise.race([
          Promise.allSettled(animations.map((a) => a.finished)),
          new Promise((r) => setTimeout(r, 400)),
        ]);
      }
      if (!dialog.hasAttribute("data-closing")) return;
      dialog.removeAttribute("data-closing");
    }

    if (typeof dialog.close === "function") {
      if (dialog.open) dialog.close();
    } else {
      dialog.removeAttribute("open");
    }
    if (typeof onClosed === "function") onClosed();
  }

  function bindDialogDismiss(dialog, onDismiss) {
    if (!dialog || typeof onDismiss !== "function") return;

    if (!("closedBy" in HTMLDialogElement.prototype)) {
      let pressedOutside = false;
      dialog.addEventListener("pointerdown", (e) => {
        pressedOutside = isPointerOutsideDialog(e, dialog);
      });
      dialog.addEventListener("pointerup", (e) => {
        if (pressedOutside && isPointerOutsideDialog(e, dialog)) {
          onDismiss();
        }
        pressedOutside = false;
      });
    }

    dialog.addEventListener("cancel", (e) => {
      if (!supportsTopLayerExit()) {
        e.preventDefault();
        onDismiss();
      }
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

      text.textContent = message;
      btnAccept.textContent = acceptText;

      let settled = false;
      let pressedOutside = false;
      const needsOutsideFallback = !("closedBy" in HTMLDialogElement.prototype);

      const cleanup = () => {
        btnCancel.removeEventListener("click", handleCancel);
        btnAccept.removeEventListener("click", handleAccept);
        modal.removeEventListener("cancel", handleNativeCancel);
        modal.removeEventListener("close", handleNativeClose);
        if (needsOutsideFallback) {
          modal.removeEventListener("pointerdown", handlePointerDown);
          modal.removeEventListener("pointerup", handlePointerUp);
        }
      };

      const settle = (result, shouldClose = true) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (shouldClose) {
          closeDialog(modal);
        }
        resolve(result);
      };

      const handleCancel = () => settle(false, true);
      const handleAccept = () => settle(true, true);
      const handleNativeClose = () => settle(false, false);
      const handleNativeCancel = (e) => {
        if (!supportsTopLayerExit()) {
          e.preventDefault();
          settle(false, true);
        }
      };
      const handlePointerDown = (e) => {
        pressedOutside = isPointerOutsideDialog(e, modal);
      };
      const handlePointerUp = (e) => {
        if (pressedOutside && isPointerOutsideDialog(e, modal)) {
          settle(false, true);
        }
        pressedOutside = false;
      };

      btnCancel.addEventListener("click", handleCancel);
      btnAccept.addEventListener("click", handleAccept);
      modal.addEventListener("cancel", handleNativeCancel);
      modal.addEventListener("close", handleNativeClose);
      if (needsOutsideFallback) {
        modal.addEventListener("pointerdown", handlePointerDown);
        modal.addEventListener("pointerup", handlePointerUp);
      }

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
    imgDiffEl = null,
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
    let viewMode = "split"; // "split" | "toggle" | "diff"
    let showingOriginal = false;

    function applyViewModeVisuals() {
      if (viewerEl) {
        viewerEl.setAttribute("data-view-mode", viewMode);
      }
      if (!imgAfterEl) return;

      if (viewMode === "split") {
        if (imgDiffEl) imgDiffEl.hidden = true;
        if (imgBeforeEl) imgBeforeEl.hidden = false;
        imgAfterEl.hidden = false;
        updateSliderPosition();
      } else if (viewMode === "toggle") {
        if (imgDiffEl) imgDiffEl.hidden = true;
        if (imgBeforeEl) {
          imgBeforeEl.style.clipPath = "none";
          imgBeforeEl.hidden = !showingOriginal;
        }
        imgAfterEl.style.clipPath = "none";
        imgAfterEl.hidden = showingOriginal;
      } else if (viewMode === "diff") {
        if (imgBeforeEl) imgBeforeEl.hidden = true;
        imgAfterEl.hidden = true;
        if (imgDiffEl) imgDiffEl.hidden = false;
      }
    }

    function setViewMode(mode) {
      if (mode !== "split" && mode !== "toggle" && mode !== "diff") return;
      viewMode = mode;
      if (mode !== "toggle") showingOriginal = false;
      applyViewModeVisuals();
    }

    function setShowingOriginal(flag) {
      showingOriginal = Boolean(flag);
      if (viewMode === "toggle") {
        applyViewModeVisuals();
      }
    }

    function setDiffImage(diffSrc) {
      if (imgDiffEl && diffSrc) {
        imgDiffEl.src = diffSrc;
      }
    }

    function updateTransform() {
      if (!panZoomEl) return;
      panZoomEl.style.transform = `translate(${panX}px, ${panY}px) scale(${scale})`;
      if (viewMode === "split") {
        updateSliderPosition();
      }
    }

    function updateSliderPosition() {
      if (!handleEl || !viewerEl || !imgAfterEl || !imgW) return;
      const roundedPercent = Math.round(sliderPercent);
      handleEl.style.left = `${sliderPercent}%`;
      handleEl.setAttribute("aria-valuenow", String(roundedPercent));
      handleEl.setAttribute("aria-valuetext", `${roundedPercent}%`);

      const viewerW = viewerEl.clientWidth;
      if (!viewerW) return;
      const screenX = (sliderPercent / 100) * viewerW;
      const localX = (screenX - panX) / scale;
      const localPercent = Math.max(0, Math.min(100, (localX / imgW) * 100));

      if (imgBeforeEl) {
        imgBeforeEl.style.clipPath = `inset(0 ${100 - localPercent}% 0 0)`;
      }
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
      applyViewModeVisuals();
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

      handleEl.addEventListener("keydown", (e) => {
        const step = e.shiftKey ? 10 : 2;
        let nextPercent = null;
        if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
          nextPercent = sliderPercent - step;
        } else if (e.key === "ArrowRight" || e.key === "ArrowUp") {
          nextPercent = sliderPercent + step;
        } else if (e.key === "PageDown") {
          nextPercent = sliderPercent - 10;
        } else if (e.key === "PageUp") {
          nextPercent = sliderPercent + 10;
        } else if (e.key === "Home") {
          nextPercent = 0;
        } else if (e.key === "End") {
          nextPercent = 100;
        }
        if (nextPercent === null) return;
        e.preventDefault();
        sliderPercent = Math.max(0, Math.min(100, nextPercent));
        updateSliderPosition();
      });
    }

    return {
      setImages,
      fitAndCenter,
      setViewMode,
      setShowingOriginal,
      setDiffImage,
      getViewMode: () => viewMode,
    };
  }

  initOpenCvLoader();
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
    logProgress,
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

// Callbacks globales conservados por compatibilidad con el script de OpenCV.js
window.onOpenCvReady = function () {
  window.AppShared.markOpenCvReady();
};

window.onOpenCvError = function () {
  alert("Error al cargar OpenCV.js. Por favor, recarga la página.");
};
