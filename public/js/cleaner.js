/**
 * ==============================================================================
 * Limpiador de Portadas (js/cleaner.js)
 * ==============================================================================
 * Gestiona las 3 zonas de carga (Original, Limpia, Máscara), detección
 * automática de máscara por diferencia perceptual Lab, editor modal interactivo
 * (Pincel, Rectángulo, Borrador, Mover, Tintes, Deshacer/Rehacer, Ver Limpia),
 * alineación híbrida ORB + ECC en pirámide (Afín/Homografía/1:1 + refinamiento
 * local por región + offset manual), ajuste de color por región independiente
 * (Stats, Reinhard Lab, LUT), fusión Gaussiana o Multibanda (Pirámide Laplaciana),
 * visor con modos Divisor/Alternar/Diferencias y exportación PNG vía UPNG.
 * ==============================================================================
 */

window.CleanerTool = (function () {
  "use strict";

  const MODE = "cleaner";
  const MAX_UNDO_STATES = 25;

  const TINT_COLORS = {
    magenta: { hex: "#ff4d94", preview: "rgba(255, 77, 148, 0.48)", cursor: "rgba(255, 77, 148, 0.24)" },
    cyan: { hex: "#22d3ee", preview: "rgba(34, 211, 238, 0.48)", cursor: "rgba(34, 211, 238, 0.24)" },
    green: { hex: "#34d399", preview: "rgba(52, 211, 153, 0.48)", cursor: "rgba(52, 211, 153, 0.24)" },
    white: { hex: "#ffffff", preview: "rgba(255, 255, 255, 0.48)", cursor: "rgba(255, 255, 255, 0.24)" },
  };

  const PREVIEW_ALT_BY_DROPZONE = {
    dzCover: "Vista previa de portada original",
    dzClean: "Vista previa de imagen limpia",
    dzMask: "Vista previa de máscara",
  };

  const VIEWER_INSTRUCTIONS_BY_MODE = {
    split:
      "Usa la rueda del mouse para hacer <strong>Zoom</strong> y arrastra la imagen para moverla. Arrastra la barra central para comparar.",
    toggle:
      "Mantén pulsado <strong>Ver Original</strong> o la tecla <strong>Espacio</strong> para alternar instantáneamente entre la portada original y el resultado.",
    diff:
      "Mapa de diferencias amplificado (×4): las zonas negras confirman <strong>0 píxeles alterados</strong> fuera de la máscara; las zonas iluminadas muestran las áreas sustituidas.",
  };

  let imgOriginal = null;
  let imgClean = null;
  let imgMask = null;
  let originalBaseName = "portada";
  let maskSourceLabel = "";
  let hasResult = false;
  let resultViewer = null;
  let latestResultCanvas = null;
  let latestResultObjectUrl = null;
  let latestDiffObjectUrl = null;

  // Editor de Máscara
  let bgCanvas = null;
  let paintCanvas = null;
  let overlayCanvas = null;
  let ctxPaint = null;
  let ctxOverlay = null;
  let isDrawing = false;
  let activePointerId = null;
  let lastX = 0;
  let lastY = 0;
  let rectStartX = 0;
  let rectStartY = 0;
  let currentTool = "brush"; // "brush" | "rect" | "eraser" | "pan"
  let currentTint = "magenta";
  let brushSize = 20;
  let undoStack = [];
  let redoStack = [];
  let showingCleanBg = false;
  let autoMaskOpen = false;
  let cachedAutoMaskDiff = null; // { w, h, deltaE: Float32Array, alignedCanvas }
  let pendingAutoMaskCanvas = null;

  let editorScale = 1;
  let editorPanX = 0;
  let editorPanY = 0;
  let editorIsPanning = false;
  let editorStartX = 0;
  let editorStartY = 0;
  let editorDisplayW = 0;
  let editorDisplayH = 0;
  let spacePressed = false;

  // ────────────────────────────────────────────────────────────────────────────
  // INICIALIZACIÓN
  // ────────────────────────────────────────────────────────────────────────────

  function init() {
    const S = window.AppShared;

    setupDropzones();
    setupParameters();
    setupMaskEditor();
    setupViewerControls();
    setupKeyboardShortcuts();

    resultViewer = S.createCompareViewer({
      viewerEl: document.getElementById("cleanerCompareViewer"),
      panZoomEl: document.getElementById("cleanerViewerPanZoom"),
      handleEl: document.getElementById("cleanerCompareHandle"),
      imgBeforeEl: document.getElementById("cleanerImgBefore"),
      imgAfterEl: document.getElementById("cleanerImgAfter"),
      imgDiffEl: document.getElementById("cleanerImgDiff"),
      resetBtnEl: document.getElementById("btnResetView"),
    });

    const btnDownload = document.getElementById("btnDownloadCleaner");
    if (btnDownload) {
      btnDownload.addEventListener("click", () => {
        if (latestResultCanvas) {
          downloadCanvasAsOptimizedPng(
            latestResultCanvas,
            `${originalBaseName}_limpia.png`,
          );
        }
      });
    }

    S.registerModule(MODE, {
      onModeChange: (activeMode) => {
        syncWaifu2xControlStates(activeMode);
        if (activeMode !== MODE) return;
        S.setProcessHandler(processImages);
        checkReadyToProcess();
        syncResultVisibility();
        if (hasResult && resultViewer) {
          requestAnimationFrame(() => resultViewer.fitAndCenter());
        }
      },
    });
  }

  function syncResultVisibility() {
    const secResult = document.getElementById("sectionResult");
    if (secResult && window.AppShared.getActiveMode() === MODE) {
      secResult.hidden = !hasResult;
    }
  }

  function checkReadyToProcess() {
    if (window.AppShared.getActiveMode() !== MODE) return;
    const btn = document.getElementById("btnProcess");
    if (btn) {
      btn.disabled = !(imgOriginal && imgClean && imgMask);
    }
  }

  function updateMaskActionButtons() {
    const btnPaint = document.getElementById("btnPaintMask");
    const btnAuto = document.getElementById("btnAutoMask");
    if (btnPaint) btnPaint.disabled = !imgOriginal;
    if (btnAuto) btnAuto.disabled = !(imgOriginal && imgClean);
  }

  function sanitizeBaseName(fileName) {
    if (!fileName) return "portada";
    const noExt = fileName.replace(/\.[^/.]+$/, "");
    const clean = noExt.replace(/[^\w\-áéíóúÁÉÍÓÚñÑ ]+/g, "").trim();
    return clean || "portada";
  }

  function updateDropzoneMeta() {
    const metaCover = document.getElementById("metaCover");
    const metaClean = document.getElementById("metaClean");
    const metaMask = document.getElementById("metaMask");

    if (metaCover) {
      if (imgOriginal) {
        metaCover.textContent = `${imgOriginal.naturalWidth}×${imgOriginal.naturalHeight} px`;
        metaCover.classList.remove("dzMetaWarn");
        metaCover.hidden = false;
      } else {
        metaCover.textContent = "";
        metaCover.hidden = true;
      }
    }

    if (metaClean) {
      if (imgClean) {
        let text = `${imgClean.naturalWidth}×${imgClean.naturalHeight} px`;
        let warn = false;
        if (
          imgOriginal &&
          (imgClean.naturalWidth < imgOriginal.naturalWidth * 0.9 ||
            imgClean.naturalHeight < imgOriginal.naturalHeight * 0.9)
        ) {
          text += " · Menor res. (usa Waifu2x)";
          warn = true;
        }
        metaClean.textContent = text;
        metaClean.classList.toggle("dzMetaWarn", warn);
        metaClean.hidden = false;
      } else {
        metaClean.textContent = "";
        metaClean.classList.remove("dzMetaWarn");
        metaClean.hidden = true;
      }
    }

    if (metaMask) {
      if (imgMask) {
        const suffix = maskSourceLabel ? ` · ${maskSourceLabel}` : "";
        metaMask.textContent = `${imgMask.naturalWidth}×${imgMask.naturalHeight} px${suffix}`;
        metaMask.hidden = false;
      } else {
        metaMask.textContent = "";
        metaMask.hidden = true;
      }
    }
  }

  function invalidateAutoMaskCache() {
    cachedAutoMaskDiff = null;
    pendingAutoMaskCanvas = null;
  }

  // ────────────────────────────────────────────────────────────────────────────
  // CONTROLES DEL VISOR DE RESULTADOS (DIVISOR / ALTERNAR / DIFERENCIAS)
  // ────────────────────────────────────────────────────────────────────────────

  function setupViewerControls() {
    const modeGroup = document.getElementById("viewerModeGroup");
    const modeButtons = document.querySelectorAll(
      ".viewerModeBtn[data-view-mode]",
    );
    const btnToggle = document.getElementById("btnToggleOriginal");
    const instructionsText = document.getElementById(
      "cleanerViewerInstructionsText",
    );

    function setActiveViewMode(mode) {
      if (modeGroup) modeGroup.setAttribute("data-active-view", mode);
      modeButtons.forEach((btn) => {
        const isActive = btn.getAttribute("data-view-mode") === mode;
        btn.classList.toggle("active", isActive);
        btn.setAttribute("aria-pressed", isActive ? "true" : "false");
      });
      if (btnToggle) {
        btnToggle.hidden = mode !== "toggle";
        btnToggle.setAttribute("aria-pressed", "false");
      }
      if (instructionsText && VIEWER_INSTRUCTIONS_BY_MODE[mode]) {
        instructionsText.innerHTML = VIEWER_INSTRUCTIONS_BY_MODE[mode];
      }
      if (resultViewer) {
        resultViewer.setViewMode(mode);
      }
    }

    modeButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const next = btn.getAttribute("data-view-mode");
        if (next) setActiveViewMode(next);
      });
    });

    if (btnToggle) {
      const showOrig = (flag) => {
        btnToggle.setAttribute("aria-pressed", flag ? "true" : "false");
        if (resultViewer) resultViewer.setShowingOriginal(flag);
      };
      btnToggle.addEventListener("pointerdown", (e) => {
        if (e.pointerType === "mouse" && e.button !== 0) return;
        showOrig(true);
      });
      btnToggle.addEventListener("pointerup", () => showOrig(false));
      btnToggle.addEventListener("pointerleave", () => showOrig(false));
      btnToggle.addEventListener("pointercancel", () => showOrig(false));
      btnToggle.addEventListener("keydown", (e) => {
        if (e.code === "Space" || e.code === "Enter") {
          e.preventDefault();
          showOrig(true);
        }
      });
      btnToggle.addEventListener("keyup", (e) => {
        if (e.code === "Space" || e.code === "Enter") {
          e.preventDefault();
          showOrig(false);
        }
      });
    }
  }

  // ────────────────────────────────────────────────────────────────────────────
  // ATAJOS DE TECLADO (EDITOR DE MÁSCARA + VISOR ALTERNAR)
  // ────────────────────────────────────────────────────────────────────────────

  function setupKeyboardShortcuts() {
    window.addEventListener("keydown", (e) => {
      const modal = document.getElementById("maskModal");
      const confirmModal = document.getElementById("confirmModal");
      const isMaskModalOpen =
        modal &&
        modal.open &&
        !modal.hasAttribute("data-closing") &&
        !(confirmModal && confirmModal.open);

      const activeTag = document.activeElement?.tagName;
      const isFormField =
        activeTag === "INPUT" ||
        activeTag === "SELECT" ||
        activeTag === "TEXTAREA";

      // Atajo Espacio en el visor en modo "Alternar"
      if (
        !isMaskModalOpen &&
        hasResult &&
        window.AppShared.getActiveMode() === MODE &&
        resultViewer &&
        resultViewer.getViewMode() === "toggle" &&
        e.code === "Space" &&
        !isFormField &&
        activeTag !== "BUTTON"
      ) {
        e.preventDefault();
        resultViewer.setShowingOriginal(true);
        const btnToggle = document.getElementById("btnToggleOriginal");
        if (btnToggle) btnToggle.setAttribute("aria-pressed", "true");
        return;
      }

      if (!isMaskModalOpen) return;

      if (
        (e.ctrlKey || e.metaKey) &&
        !e.shiftKey &&
        e.key.toLowerCase() === "z"
      ) {
        e.preventDefault();
        undo();
        return;
      }

      if (
        (e.ctrlKey || e.metaKey) &&
        (e.key.toLowerCase() === "y" ||
          (e.shiftKey && e.key.toLowerCase() === "z"))
      ) {
        e.preventDefault();
        redo();
        return;
      }

      if (isFormField) return;

      if (e.code === "Space") {
        if (!spacePressed) {
          spacePressed = true;
          updateCursor();
        }
        e.preventDefault();
        return;
      }

      if (e.key === "[" || e.key === "]") {
        e.preventDefault();
        const delta = e.key === "]" ? (brushSize >= 60 ? 10 : 4) : brushSize > 60 ? -10 : -4;
        setBrushSize(Math.max(2, Math.min(300, brushSize + delta)));
        return;
      }

      const keyLower = e.key.toLowerCase();
      if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        if (keyLower === "b") selectEditorTool("brush");
        else if (keyLower === "r") selectEditorTool("rect");
        else if (keyLower === "e") selectEditorTool("eraser");
      }
    });

    window.addEventListener("keyup", (e) => {
      if (e.code === "Space") {
        if (spacePressed) {
          spacePressed = false;
          const modal = document.getElementById("maskModal");
          if (modal && modal.open && !modal.hasAttribute("data-closing")) {
            updateCursor();
          }
        }
        if (
          hasResult &&
          resultViewer &&
          resultViewer.getViewMode() === "toggle"
        ) {
          resultViewer.setShowingOriginal(false);
          const btnToggle = document.getElementById("btnToggleOriginal");
          if (btnToggle) btnToggle.setAttribute("aria-pressed", "false");
        }
      }
    });
  }

  function announceEditorStatus(msg) {
    const status = document.getElementById("editorStatus");
    if (status) {
      status.textContent = "";
      requestAnimationFrame(() => {
        status.textContent = msg;
      });
    }
  }

  function updateCursor() {
    if (!paintCanvas) return;
    if (currentTool === "pan" || spacePressed) {
      paintCanvas.style.cursor = editorIsPanning ? "grabbing" : "grab";
    } else if (currentTool === "eraser") {
      paintCanvas.style.cursor = "cell";
    } else {
      paintCanvas.style.cursor = "crosshair";
    }
  }

  function updateHistoryButtons() {
    const btnUndo = document.getElementById("editorUndo");
    const btnRedo = document.getElementById("editorRedo");
    if (btnUndo) {
      btnUndo.setAttribute(
        "aria-disabled",
        undoStack.length === 0 ? "true" : "false",
      );
    }
    if (btnRedo) {
      btnRedo.setAttribute(
        "aria-disabled",
        redoStack.length === 0 ? "true" : "false",
      );
    }
  }

  function saveUndoState() {
    if (!paintCanvas || !ctxPaint) return;
    const state = ctxPaint.getImageData(
      0,
      0,
      paintCanvas.width,
      paintCanvas.height,
    );
    undoStack.push(state);
    if (undoStack.length > MAX_UNDO_STATES) {
      undoStack.shift();
    }
    redoStack = [];
    updateHistoryButtons();
  }

  function recolorCanvasToCurrentTint(ctx, w, h) {
    ctx.save();
    ctx.globalCompositeOperation = "source-in";
    ctx.fillStyle = TINT_COLORS[currentTint].hex;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
  }

  function undo() {
    if (!paintCanvas || !ctxPaint || undoStack.length === 0) return;
    const currentState = ctxPaint.getImageData(
      0,
      0,
      paintCanvas.width,
      paintCanvas.height,
    );
    redoStack.push(currentState);
    if (redoStack.length > MAX_UNDO_STATES) redoStack.shift();

    const prevState = undoStack.pop();
    ctxPaint.putImageData(prevState, 0, 0);
    recolorCanvasToCurrentTint(ctxPaint, paintCanvas.width, paintCanvas.height);
    updateHistoryButtons();
    announceEditorStatus("Acción deshecha");
  }

  function redo() {
    if (!paintCanvas || !ctxPaint || redoStack.length === 0) return;
    const currentState = ctxPaint.getImageData(
      0,
      0,
      paintCanvas.width,
      paintCanvas.height,
    );
    undoStack.push(currentState);
    if (undoStack.length > MAX_UNDO_STATES) undoStack.shift();

    const nextState = redoStack.pop();
    ctxPaint.putImageData(nextState, 0, 0);
    recolorCanvasToCurrentTint(ctxPaint, paintCanvas.width, paintCanvas.height);
    updateHistoryButtons();
    announceEditorStatus("Acción rehecha");
  }

  function setBrushSize(nextSize) {
    brushSize = nextSize;
    const slider = document.getElementById("editorBrushSize");
    const label = document.getElementById("editorValBrushSize");
    const railVal = document.getElementById("editorRailSizeVal");
    if (slider) {
      slider.value = String(brushSize);
      slider.setAttribute("aria-valuetext", `${brushSize} px`);
    }
    if (label) label.textContent = String(brushSize);
    if (railVal) railVal.textContent = String(brushSize);
    updateBrushPreview();
  }

  function updateBrushPreview() {
    const brushPreview = document.getElementById("brushPreview");
    if (brushPreview) {
      const visualSize = Math.max(3, Math.min(44, (brushSize / 300) * 44));
      brushPreview.style.width = `${visualSize}px`;
      brushPreview.style.height = `${visualSize}px`;
      brushPreview.style.backgroundColor = TINT_COLORS[currentTint].preview;
    }
    const railDot = document.getElementById("railBrushDot");
    if (railDot) {
      const dotSize = Math.max(5, Math.min(14, Math.round(4 + (brushSize / 300) * 10)));
      railDot.style.width = `${dotSize}px`;
      railDot.style.height = `${dotSize}px`;
      railDot.style.backgroundColor = TINT_COLORS[currentTint].hex;
    }
  }

  function selectEditorTool(tool) {
    currentTool = tool;
    const map = {
      brush: document.getElementById("editorToolBrush"),
      rect: document.getElementById("editorToolRect"),
      eraser: document.getElementById("editorToolEraser"),
      pan: document.getElementById("editorToolPan"),
    };
    Object.entries(map).forEach(([key, btn]) => {
      if (!btn) return;
      btn.setAttribute("aria-pressed", key === tool ? "true" : "false");
    });
    updateCursor();
  }

  // ────────────────────────────────────────────────────────────────────────────
  // DROPZONES Y CARGA DE ARCHIVOS
  // ────────────────────────────────────────────────────────────────────────────

  function setupDropzones() {
    const dropzoneIds = ["dzCover", "dzClean", "dzMask"];

    dropzoneIds.forEach((id) => {
      const dz = document.getElementById(id);
      if (!dz) return;
      const input = dz.querySelector(".fileInput");

      dz.addEventListener("click", (e) => {
        if (
          e.target.closest("label") ||
          e.target.closest("input") ||
          e.target.closest("button") ||
          e.target.closest(".btnRemoveFile") ||
          e.target.closest(".btnEditMask")
        ) {
          return;
        }
        input.click();
      });

      const btnRemove = dz.querySelector(".btnRemoveFile");
      if (btnRemove) {
        btnRemove.addEventListener("click", (e) => {
          e.stopPropagation();
          removeFile(id);
        });
      }

      dz.addEventListener("dragover", (e) => {
        e.preventDefault();
        dz.classList.add("dragover");
      });

      dz.addEventListener("dragleave", () => {
        dz.classList.remove("dragover");
      });

      dz.addEventListener("drop", (e) => {
        e.preventDefault();
        dz.classList.remove("dragover");
        if (e.dataTransfer.files.length > 0) {
          handleFile(e.dataTransfer.files[0], id);
        }
      });

      input.addEventListener("change", () => {
        if (input.files.length > 0) {
          handleFile(input.files[0], id);
          input.value = "";
        }
      });
    });

    const btnAutoMask = document.getElementById("btnAutoMask");
    if (btnAutoMask) {
      btnAutoMask.addEventListener("click", async (e) => {
        e.stopPropagation();
        await runQuickAutoMaskFromDropzone();
      });
    }
  }

  function handleFile(file, dzId) {
    const S = window.AppShared;
    if (!file.type.startsWith("image/")) {
      alert("Por favor selecciona un archivo de imagen válido.");
      return;
    }

    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const dz = document.getElementById(dzId);
        const preview = dz.querySelector(".dzPreview");
        const previewImg = img.cloneNode(true);
        previewImg.alt = PREVIEW_ALT_BY_DROPZONE[dzId] || "Vista previa";
        preview.replaceChildren(previewImg);
        preview.hidden = false;

        const btnRemove = dz.querySelector(".btnRemoveFile");
        if (btnRemove) btnRemove.hidden = false;

        if (dzId === "dzCover") {
          imgOriginal = img;
          originalBaseName = sanitizeBaseName(file.name);
          invalidateAutoMaskCache();
          S.log(
            `Portada original cargada (${img.naturalWidth}×${img.naturalHeight} px).`,
            "info",
            MODE,
          );
        } else if (dzId === "dzClean") {
          imgClean = img;
          invalidateAutoMaskCache();
          S.log(
            `Imagen limpia cargada (${img.naturalWidth}×${img.naturalHeight} px).`,
            "info",
            MODE,
          );
        } else if (dzId === "dzMask") {
          imgMask = img;
          maskSourceLabel = "Externa";
          S.log(
            `Máscara externa cargada (${img.naturalWidth}×${img.naturalHeight} px).`,
            "info",
            MODE,
          );
          const btnEdit = dz.querySelector(".btnEditMask");
          if (btnEdit) btnEdit.hidden = false;
        }

        updateMaskActionButtons();
        updateDropzoneMeta();
        checkReadyToProcess();
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  }

  function removeFile(dzId) {
    const S = window.AppShared;
    const dz = document.getElementById(dzId);
    if (!dz) return;

    const input = dz.querySelector(".fileInput");
    const preview = dz.querySelector(".dzPreview");
    const btnRemove = dz.querySelector(".btnRemoveFile");

    if (input) input.value = "";
    if (preview) {
      preview.replaceChildren();
      preview.hidden = true;
    }
    if (btnRemove) btnRemove.hidden = true;

    if (dzId === "dzCover") {
      imgOriginal = null;
      originalBaseName = "portada";
      invalidateAutoMaskCache();
      S.log("Portada original eliminada.", "info", MODE);
    } else if (dzId === "dzClean") {
      imgClean = null;
      invalidateAutoMaskCache();
      S.log("Imagen limpia eliminada.", "info", MODE);
    } else if (dzId === "dzMask") {
      imgMask = null;
      maskSourceLabel = "";
      const btnEdit = dz.querySelector(".btnEditMask");
      if (btnEdit) btnEdit.hidden = true;
      S.log("Máscara eliminada.", "info", MODE);
    }

    updateMaskActionButtons();
    updateDropzoneMeta();
    checkReadyToProcess();
  }

  function setMaskFromCanvas(canvas, sourceLabel) {
    return new Promise((resolve) => {
      const dataURL = canvas.toDataURL("image/png");
      const img = new Image();
      img.onload = () => {
        const preview = document.getElementById("previewMask");
        if (preview) {
          const previewImg = img.cloneNode(true);
          previewImg.alt = PREVIEW_ALT_BY_DROPZONE.dzMask;
          preview.replaceChildren(previewImg);
          preview.hidden = false;
        }

        imgMask = img;
        maskSourceLabel = sourceLabel;
        const btnRemove = document.querySelector("#dzMask .btnRemoveFile");
        if (btnRemove) btnRemove.hidden = false;
        const btnEdit = document.querySelector("#dzMask .btnEditMask");
        if (btnEdit) btnEdit.hidden = false;

        updateDropzoneMeta();
        checkReadyToProcess();
        resolve(img);
      };
      img.src = dataURL;
    });
  }

  // ────────────────────────────────────────────────────────────────────────────
  // PARÁMETROS DE PROCESAMIENTO Y DEPENDENCIAS
  // ────────────────────────────────────────────────────────────────────────────

  function setRowDisabled(controlEl, disabled) {
    if (!controlEl) return;
    controlEl.disabled = Boolean(disabled);
    const row = controlEl.closest(".controlRow");
    if (row) row.classList.toggle("isControlDisabled", Boolean(disabled));
  }

  function syncWaifu2xControlStates(activeMode = window.AppShared.getActiveMode()) {
    const waifuCheck = document.getElementById("paramWaifu2x");
    const scaleEl = document.getElementById("paramWaifu2xScale");
    const noiseEl = document.getElementById("paramWaifu2xNoise");
    const modelEl = document.getElementById("paramWaifu2xModel");

    const shouldDisable =
      activeMode === MODE && waifuCheck ? !waifuCheck.checked : false;
    setRowDisabled(scaleEl, shouldDisable);
    setRowDisabled(noiseEl, shouldDisable);
    setRowDisabled(modelEl, shouldDisable);
  }

  function syncParamDependencies() {
    const alignMode = document.getElementById("paramAlignMode")?.value || "autoEcc";
    const localRefineEl = document.getElementById("paramLocalRefine");
    setRowDisabled(localRefineEl, alignMode === "direct");

    const colorScope =
      document.getElementById("paramColorScope")?.value || "perRegion";
    const methodEl = document.getElementById("paramMethod");
    const dilateEl = document.getElementById("paramDilate");
    const strengthEl = document.getElementById("paramColorStrength");

    setRowDisabled(methodEl, colorScope === "none");
    setRowDisabled(
      dilateEl,
      colorScope === "none" || colorScope === "global",
    );
    setRowDisabled(strengthEl, colorScope === "none");

    syncWaifu2xControlStates();
  }

  function setupParameters() {
    const sliders = [
      { id: "paramDilate", valId: "valDilate", fmt: (v) => v, aria: (v) => `${v} px` },
      { id: "paramColorStrength", valId: "valColorStrength", fmt: (v) => `${v}%`, aria: (v) => `${v}%` },
      {
        id: "paramMaskExpand",
        valId: "valMaskExpand",
        fmt: (v) => (Number(v) > 0 ? `+${v}` : v),
        aria: (v) => `${v} px`,
      },
      { id: "paramBlur", valId: "valBlur", fmt: (v) => v, aria: (v) => `${v} px` },
    ];

    sliders.forEach((s) => {
      const slider = document.getElementById(s.id);
      const label = document.getElementById(s.valId);
      if (slider && label) {
        slider.addEventListener("input", () => {
          label.textContent = s.fmt(slider.value);
          slider.setAttribute("aria-valuetext", s.aria(slider.value));
        });
      }
    });

    const alignModeEl = document.getElementById("paramAlignMode");
    const colorScopeEl = document.getElementById("paramColorScope");
    const waifuCheckEl = document.getElementById("paramWaifu2x");

    if (alignModeEl) alignModeEl.addEventListener("change", syncParamDependencies);
    if (colorScopeEl) colorScopeEl.addEventListener("change", syncParamDependencies);
    if (waifuCheckEl) waifuCheckEl.addEventListener("change", syncParamDependencies);

    const offsetXEl = document.getElementById("paramOffsetX");
    const offsetYEl = document.getElementById("paramOffsetY");
    const btnResetOffset = document.getElementById("btnResetOffset");

    const syncOffsetReset = () => {
      if (!btnResetOffset) return;
      const dx = parseFloat(offsetXEl?.value || "0") || 0;
      const dy = parseFloat(offsetYEl?.value || "0") || 0;
      btnResetOffset.hidden = dx === 0 && dy === 0;
    };

    if (offsetXEl) offsetXEl.addEventListener("input", syncOffsetReset);
    if (offsetYEl) offsetYEl.addEventListener("input", syncOffsetReset);
    if (btnResetOffset) {
      btnResetOffset.addEventListener("click", () => {
        if (offsetXEl) offsetXEl.value = "0";
        if (offsetYEl) offsetYEl.value = "0";
        syncOffsetReset();
      });
    }

    syncParamDependencies();
  }

  // ────────────────────────────────────────────────────────────────────────────
  // AUTO-MÁSCARA POR DIFERENCIA PERCEPTUAL LAB
  // ────────────────────────────────────────────────────────────────────────────

  async function ensureAutoMaskDiffMap() {
    if (cachedAutoMaskDiff) return cachedAutoMaskDiff;
    if (!imgOriginal || !imgClean || !window.AppShared.isOpenCvReady()) {
      return null;
    }

    const S = window.AppShared;
    const origW = imgOriginal.naturalWidth;
    const origH = imgOriginal.naturalHeight;
    const maxWorkDim = 960;
    const workScale = Math.min(1, maxWorkDim / Math.max(origW, origH));
    const w = Math.max(64, Math.round(origW * workScale));
    const h = Math.max(64, Math.round(origH * workScale));

    let srcO = null;
    let srcC = null;
    let oSmall = null;
    let cSmall = null;
    let gO = null;
    let gC = null;
    let gO1 = null;
    let gC1 = null;
    let warp = null;
    let alignedSmall = null;
    let oBlur = null;
    let cBlur = null;
    let oRgb = null;
    let cRgb = null;
    let oLab = null;
    let cLab = null;

    try {
      srcO = cv.imread(imgOriginal);
      srcC = cv.imread(imgClean);

      oSmall = new cv.Mat();
      cSmall = new cv.Mat();
      cv.resize(srcO, oSmall, new cv.Size(w, h), 0, 0, cv.INTER_AREA);
      cv.resize(srcC, cSmall, new cv.Size(w, h), 0, 0, cv.INTER_AREA);

      gO = new cv.Mat();
      gC = new cv.Mat();
      cv.cvtColor(oSmall, gO, cv.COLOR_RGBA2GRAY);
      cv.cvtColor(cSmall, gC, cv.COLOR_RGBA2GRAY);

      // Alineación rápida ECC a escala 0.5x de trabajo
      const sEcc = 0.5;
      const ew = Math.max(48, Math.round(w * sEcc));
      const eh = Math.max(48, Math.round(h * sEcc));
      gO1 = new cv.Mat();
      gC1 = new cv.Mat();
      cv.resize(gO, gO1, new cv.Size(ew, eh), 0, 0, cv.INTER_AREA);
      cv.resize(gC, gC1, new cv.Size(ew, eh), 0, 0, cv.INTER_AREA);

      warp = cv.matFromArray(2, 3, cv.CV_32F, [1, 0, 0, 0, 1, 0]);
      const emptyEccMask = new cv.Mat();
      try {
        const crit = new cv.TermCriteria(
          cv.TermCriteria_EPS | cv.TermCriteria_COUNT,
          50,
          1e-4,
        );
        cv.findTransformECC(
          gO1,
          gC1,
          warp,
          cv.MOTION_AFFINE,
          crit,
          emptyEccMask,
          5,
        );
        warp.data32F[2] /= sEcc;
        warp.data32F[5] /= sEcc;
      } catch (_) {
        warp.data32F.set([1, 0, 0, 0, 1, 0]);
      } finally {
        emptyEccMask.delete();
      }

      alignedSmall = new cv.Mat();
      cv.warpAffine(
        cSmall,
        alignedSmall,
        warp,
        new cv.Size(w, h),
        cv.INTER_LINEAR | cv.WARP_INVERSE_MAP,
        cv.BORDER_REPLICATE,
      );

      // Guardar imagen limpia alineada (para "Ver Limpia" en editor)
      const alignedCanvas = document.createElement("canvas");
      alignedCanvas.width = w;
      alignedCanvas.height = h;
      cv.imshow(alignedCanvas, alignedSmall);

      oBlur = new cv.Mat();
      cBlur = new cv.Mat();
      cv.GaussianBlur(oSmall, oBlur, new cv.Size(3, 3), 1.0, 1.0);
      cv.GaussianBlur(alignedSmall, cBlur, new cv.Size(3, 3), 1.0, 1.0);

      oRgb = new cv.Mat();
      cRgb = new cv.Mat();
      oLab = new cv.Mat();
      cLab = new cv.Mat();
      cv.cvtColor(oBlur, oRgb, cv.COLOR_RGBA2RGB);
      cv.cvtColor(cBlur, cRgb, cv.COLOR_RGBA2RGB);
      cv.cvtColor(oRgb, oLab, cv.COLOR_RGB2Lab);
      cv.cvtColor(cRgb, cLab, cv.COLOR_RGB2Lab);

      const nPx = w * h;
      const deltaE = new Float32Array(nPx);
      const oData = oLab.data;
      const cData = cLab.data;
      for (let i = 0, p = 0; p < nPx; i += 3, p++) {
        const dL = oData[i] - cData[i];
        const da = oData[i + 1] - cData[i + 1];
        const db = oData[i + 2] - cData[i + 2];
        deltaE[p] = Math.sqrt(dL * dL + da * da + db * db);
      }

      cachedAutoMaskDiff = { w, h, workScale, deltaE, alignedCanvas };
      return cachedAutoMaskDiff;
    } finally {
      S.safeDeleteCvObjects(
        srcO,
        srcC,
        oSmall,
        cSmall,
        gO,
        gC,
        gO1,
        gC1,
        warp,
        alignedSmall,
        oBlur,
        cBlur,
        oRgb,
        cRgb,
        oLab,
        cLab,
      );
    }
  }

  function buildAutoMaskFromDiff(
    diffInfo,
    threshold,
    expandOrigPx,
    glowPercent = 70,
  ) {
    const S = window.AppShared;
    const { w, h, workScale, deltaE } = diffInfo;
    const nPx = w * h;
    const glowFactor = Math.max(0, Math.min(1, glowPercent / 100));

    const toFree = [];
    const track = (m) => {
      if (m) toFree.push(m);
      return m;
    };

    try {
      // 1. Semillas fuertes (núcleos claros de texto, apertura mínima 3×3 para preservar trazos finos)
      const strongRaw = track(new cv.Mat(h, w, cv.CV_8U));
      const strongRawData = strongRaw.data;
      for (let i = 0; i < nPx; i++) {
        strongRawData[i] = deltaE[i] > threshold ? 255 : 0;
      }

      const kOpenFine = track(
        cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(3, 3)),
      );
      const strongOpen = track(new cv.Mat());
      cv.morphologyEx(strongRaw, strongOpen, cv.MORPH_OPEN, kOpenFine);

      const closeRad = Math.max(11, Math.round(18 * workScale) | 1);
      const kClose = track(
        cv.getStructuringElement(
          cv.MORPH_ELLIPSE,
          new cv.Size(closeRad, closeRad),
        ),
      );
      const strongGrp = track(new cv.Mat());
      cv.morphologyEx(strongOpen, strongGrp, cv.MORPH_CLOSE, kClose);

      const seedLabels = track(new cv.Mat());
      const seedStats = track(new cv.Mat());
      const seedCentroids = track(new cv.Mat());
      const numSeeds = cv.connectedComponentsWithStats(
        strongGrp,
        seedLabels,
        seedStats,
        seedCentroids,
      );

      const minSeedArea = Math.max(24, Math.round(nPx * 0.00075));
      const keepSeed = new Uint8Array(numSeeds);
      for (let i = 1; i < numSeeds; i++) {
        if (seedStats.intPtr(i, cv.CC_STAT_AREA)[0] >= minSeedArea) {
          keepSeed[i] = 1;
        }
      }

      const seedMask = track(new cv.Mat(h, w, cv.CV_8U));
      const seedData = seedMask.data;
      const seedLabData = seedLabels.data32S;
      for (let p = 0; p < nPx; p++) {
        seedData[p] = keepSeed[seedLabData[p]] ? 255 : 0;
      }

      // 2. Histéresis (doble umbral): captura glow y trazos delgados conectados a las semillas
      let combined = seedMask;
      if (glowFactor > 0) {
        const weakThresh = Math.max(
          4.5,
          threshold * (0.85 - 0.65 * glowFactor),
        );
        const weakRaw = track(new cv.Mat(h, w, cv.CV_8U));
        const weakRawData = weakRaw.data;
        for (let i = 0; i < nPx; i++) {
          weakRawData[i] = deltaE[i] > weakThresh ? 255 : 0;
        }

        const weakOpen = track(new cv.Mat());
        cv.morphologyEx(weakRaw, weakOpen, cv.MORPH_OPEN, kOpenFine);

        const seedZoneRad = Math.max(
          11,
          Math.round((16 + 10 * glowFactor) * workScale) | 1,
        );
        const proxRad = Math.max(
          21,
          Math.round((30 + 26 * glowFactor) * workScale) | 1,
        );
        const kSeedZone = track(
          cv.getStructuringElement(
            cv.MORPH_ELLIPSE,
            new cv.Size(seedZoneRad, seedZoneRad),
          ),
        );
        const kProx = track(
          cv.getStructuringElement(
            cv.MORPH_ELLIPSE,
            new cv.Size(proxRad, proxRad),
          ),
        );

        const seedZone = track(new cv.Mat());
        const proxLimit = track(new cv.Mat());
        cv.dilate(seedMask, seedZone, kSeedZone);
        cv.dilate(seedMask, proxLimit, kProx);

        const weakCand = track(new cv.Mat());
        cv.bitwise_and(weakOpen, proxLimit, weakCand);

        const wLabels = track(new cv.Mat());
        const wStats = track(new cv.Mat());
        const wCentroids = track(new cv.Mat());
        const numWeak = cv.connectedComponentsWithStats(
          weakCand,
          wLabels,
          wStats,
          wCentroids,
        );

        const keepWeak = new Uint8Array(numWeak);
        const wLabData = wLabels.data32S;
        const zoneData = seedZone.data;
        for (let p = 0; p < nPx; p++) {
          const lbl = wLabData[p];
          if (lbl > 0 && zoneData[p] > 0) {
            keepWeak[lbl] = 1;
          }
        }

        const merged = track(new cv.Mat(h, w, cv.CV_8U));
        const mergedData = merged.data;
        const freshSeedData = seedMask.data;
        const freshWLabData = wLabels.data32S;
        for (let p = 0; p < nPx; p++) {
          mergedData[p] =
            freshSeedData[p] > 0 || keepWeak[freshWLabData[p]] ? 255 : 0;
        }
        combined = merged;
      }

      // 3. Cierre de huecos interiores y expansión configurable
      const closed = track(new cv.Mat());
      cv.morphologyEx(combined, closed, cv.MORPH_CLOSE, kClose);

      let finalMat = closed;
      const dilPx = Math.round(expandOrigPx * workScale);
      if (dilPx > 0) {
        const dSize = dilPx * 2 + 1;
        const kDil = track(
          cv.getStructuringElement(
            cv.MORPH_ELLIPSE,
            new cv.Size(dSize, dSize),
          ),
        );
        const dilated = track(new cv.Mat());
        cv.dilate(closed, dilated, kDil);
        finalMat = dilated;
      }

      const finalLabels = track(new cv.Mat());
      const finalStats = track(new cv.Mat());
      const finalCentroids = track(new cv.Mat());
      const regionsCount = Math.max(
        0,
        cv.connectedComponentsWithStats(
          finalMat,
          finalLabels,
          finalStats,
          finalCentroids,
        ) - 1,
      );

      const outCanvas = document.createElement("canvas");
      outCanvas.width = w;
      outCanvas.height = h;
      const outCtx = outCanvas.getContext("2d");
      const outImg = outCtx.createImageData(w, h);
      const outPixels = outImg.data;
      const finalData = finalMat.data;
      let coveredPx = 0;

      for (let p = 0, idx = 0; p < nPx; p++, idx += 4) {
        if (finalData[p] > 0) {
          outPixels[idx] = 255;
          outPixels[idx + 1] = 255;
          outPixels[idx + 2] = 255;
          outPixels[idx + 3] = 255;
          coveredPx++;
        }
      }
      outCtx.putImageData(outImg, 0, 0);

      // Escalar a resolución nativa de la portada original
      const fullCanvas = document.createElement("canvas");
      fullCanvas.width = imgOriginal.naturalWidth;
      fullCanvas.height = imgOriginal.naturalHeight;
      const fullCtx = fullCanvas.getContext("2d");
      fullCtx.drawImage(outCanvas, 0, 0, fullCanvas.width, fullCanvas.height);

      return {
        canvas: fullCanvas,
        regionsCount,
        coveragePercent: ((coveredPx / nPx) * 100).toFixed(1),
      };
    } finally {
      S.safeDeleteCvObjects(...toFree);
    }
  }

  async function runQuickAutoMaskFromDropzone() {
    const S = window.AppShared;
    if (!imgOriginal || !imgClean) return;
    if (!S.isOpenCvReady()) {
      alert("Cargando motor OpenCV.js, por favor espera unos segundos.");
      return;
    }

    const btnAuto = document.getElementById("btnAutoMask");
    if (btnAuto) btnAuto.disabled = true;

    try {
      S.log(
        "Detectando zonas de texto automáticamente (diferencia Lab + histéresis de glow)...",
        "info",
        MODE,
      );
      await S.yieldToUI();
      const diffInfo = await ensureAutoMaskDiffMap();
      if (!diffInfo) return;
      const { canvas, regionsCount, coveragePercent } = buildAutoMaskFromDiff(
        diffInfo,
        22,
        12,
        70,
      );
      await setMaskFromCanvas(canvas, `Auto (${regionsCount} zonas)`);
      S.log(
        `Auto-máscara generada: ${regionsCount} zona(s) detectadas (${coveragePercent}% del área). Puedes retocarla en el editor.`,
        "success",
        MODE,
      );
    } catch (err) {
      S.log(`Error al auto-detectar máscara: ${err.message || err}`, "error", MODE);
    } finally {
      updateMaskActionButtons();
    }
  }

  // ────────────────────────────────────────────────────────────────────────────
  // EDITOR INTERACTIVO DE MÁSCARA (#maskModal)
  // ────────────────────────────────────────────────────────────────────────────

  function setupToolbarRovingFallback(toolbar) {
    if (!toolbar || "focusGroup" in HTMLElement.prototype) return;
    const getItems = () =>
      Array.from(toolbar.querySelectorAll('button:not([hidden])'));

    const initTabStops = () => {
      const items = getItems();
      items.forEach((b, i) => {
        b.tabIndex = i === 0 ? 0 : -1;
      });
    };
    initTabStops();

    toolbar.addEventListener("focusin", (e) => {
      const items = getItems();
      const target = e.target.closest("button");
      if (target && items.includes(target)) {
        items.forEach((b) => {
          b.tabIndex = b === target ? 0 : -1;
        });
      }
    });

    toolbar.addEventListener("keydown", (e) => {
      const items = getItems();
      const current = document.activeElement?.closest("button");
      const idx = items.indexOf(current);
      if (idx === -1) return;

      const isVertical =
        toolbar.getAttribute("aria-orientation") === "vertical" &&
        window.innerWidth > 768;

      let nextIdx = null;
      if ((isVertical && e.key === "ArrowDown") || (!isVertical && e.key === "ArrowRight")) {
        nextIdx = (idx + 1) % items.length;
      } else if ((isVertical && e.key === "ArrowUp") || (!isVertical && e.key === "ArrowLeft")) {
        nextIdx = (idx - 1 + items.length) % items.length;
      } else if (e.key === "Home") {
        nextIdx = 0;
      } else if (e.key === "End") {
        nextIdx = items.length - 1;
      }

      if (nextIdx === null) return;
      e.preventDefault();
      items[nextIdx].focus();
    });
  }

  function exportCanonicalWhiteMaskCanvas() {
    const out = document.createElement("canvas");
    out.width = paintCanvas.width;
    out.height = paintCanvas.height;
    const ctx = out.getContext("2d");
    ctx.drawImage(paintCanvas, 0, 0);
    ctx.globalCompositeOperation = "source-in";
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.globalCompositeOperation = "source-over";
    return out;
  }

  function positionEditorFlyout(popoverEl) {
    if (!popoverEl) return;
    const anchorId = popoverEl.getAttribute("data-anchor-id");
    const anchorSide = popoverEl.getAttribute("data-anchor-side") || "left";
    const trigger = anchorId ? document.getElementById(anchorId) : null;
    if (!trigger) return;

    const tRect = trigger.getBoundingClientRect();
    const pRect = popoverEl.getBoundingClientRect();
    const popW = pRect.width || 260;
    const popH = pRect.height || 160;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const pad = 12;

    let left = pad;
    let top = pad;

    if (anchorSide === "bottom") {
      top = tRect.bottom + 8;
      left = tRect.right - popW;
    } else if (vw <= 768) {
      // Móvil: centrar horizontalmente encima de la barra inferior
      left = (vw - popW) / 2;
      const leftRail = document.getElementById("editorRailLeft");
      const dockTop = leftRail ? leftRail.getBoundingClientRect().top : tRect.top;
      top = dockTop - popH - 10;
    } else {
      // Escritorio: flotar a la izquierda del carril derecho usando su ancho final exacto
      const rightRail = document.getElementById("editorRailRight");
      const workspace = document.getElementById("editorWorkspace");
      const targetRailW =
        rightRail && rightRail.getAttribute("data-expanded") === "true"
          ? 196
          : 56;
      const railLeft = workspace
        ? workspace.getBoundingClientRect().right - targetRailW
        : tRect.left;
      left = railLeft - popW - 10;
      top = tRect.top + tRect.height / 2 - popH / 2;
    }

    left = Math.max(pad, Math.min(left, vw - popW - pad));
    top = Math.max(pad, Math.min(top, vh - popH - pad));

    popoverEl.style.left = `${Math.round(left)}px`;
    popoverEl.style.top = `${Math.round(top)}px`;
  }

  function hideAllEditorFlyouts() {
    document.querySelectorAll("#maskModal .editorFlyout").forEach((el) => {
      try {
        if (typeof el.hidePopover === "function" && el.matches(":popover-open")) {
          el.hidePopover();
        }
      } catch (_) {}
    });
  }

  function setRailExpanded(railId, btnId, expanded) {
    const rail = document.getElementById(railId);
    const btn = document.getElementById(btnId);
    if (rail) rail.setAttribute("data-expanded", expanded ? "true" : "false");
    if (btn) {
      btn.setAttribute("aria-expanded", expanded ? "true" : "false");
      btn.setAttribute(
        "aria-label",
        expanded ? "Contraer etiquetas del panel" : "Expandir etiquetas del panel",
      );
    }
    // Reposicionar cualquier flyout abierto (p. ej. si el carril derecho cambió de ancho)
    document.querySelectorAll("#maskModal .editorFlyout").forEach((el) => {
      try {
        if (el.matches(":popover-open")) {
          requestAnimationFrame(() => positionEditorFlyout(el));
        }
      } catch (_) {}
    });
  }

  function setupMaskEditor() {
    const S = window.AppShared;
    const modal = document.getElementById("maskModal");
    const leftToolbar = document.getElementById("editorLeftToolbar");
    const rightToolbar = document.getElementById("editorRightToolbar");
    const btnPaint = document.getElementById("btnPaintMask");
    const btnEditMask = document.getElementById("btnEditMask");
    const btnClose = document.getElementById("maskModalClose");
    const btnCancel = document.getElementById("editorCancel");
    const btnSave = document.getElementById("editorSave");
    const btnClear = document.getElementById("editorClear");

    bgCanvas = document.getElementById("editorBgCanvas");
    paintCanvas = document.getElementById("editorPaintCanvas");
    overlayCanvas = document.getElementById("editorOverlayCanvas");
    if (!paintCanvas || !bgCanvas || !overlayCanvas) return;
    ctxPaint = paintCanvas.getContext("2d", { willReadFrequently: true });
    ctxOverlay = overlayCanvas.getContext("2d");

    setupToolbarRovingFallback(leftToolbar);
    setupToolbarRovingFallback(rightToolbar);

    // Botones independientes de expansión por carril
    const btnExpandLeft = document.getElementById("editorExpandLeft");
    const btnExpandRight = document.getElementById("editorExpandRight");
    if (btnExpandLeft) {
      btnExpandLeft.addEventListener("click", () => {
        const next = btnExpandLeft.getAttribute("aria-expanded") !== "true";
        setRailExpanded("editorRailLeft", "editorExpandLeft", next);
      });
    }
    if (btnExpandRight) {
      btnExpandRight.addEventListener("click", () => {
        const next = btnExpandRight.getAttribute("aria-expanded") !== "true";
        setRailExpanded("editorRailRight", "editorExpandRight", next);
      });
    }

    // Posicionamiento y sincronización ARIA de todos los flyouts (popover="auto")
    document.querySelectorAll("#maskModal .editorFlyout").forEach((pop) => {
      pop.addEventListener("toggle", (e) => {
        const isOpen = e.newState === "open";
        const anchorId = pop.getAttribute("data-anchor-id");
        const trigger = anchorId ? document.getElementById(anchorId) : null;
        if (trigger && trigger.hasAttribute("aria-expanded")) {
          trigger.setAttribute("aria-expanded", isOpen ? "true" : "false");
        }
        if (isOpen) {
          positionEditorFlyout(pop);
        }
      });
    });

    window.addEventListener("resize", () => {
      if (!modal || !modal.open) return;
      document.querySelectorAll("#maskModal .editorFlyout").forEach((pop) => {
        try {
          if (pop.matches(":popover-open")) positionEditorFlyout(pop);
        } catch (_) {}
      });
    });

    const editorContainer = document.querySelector(".editorCanvasContainer");
    let brushCursor = document.getElementById("editorBrushCursor");
    if (!brushCursor && editorContainer) {
      brushCursor = document.createElement("div");
      brushCursor.id = "editorBrushCursor";
      editorContainer.appendChild(brushCursor);
    }

    if (btnPaint) {
      btnPaint.addEventListener("click", (e) => {
        e.stopPropagation();
        if (!imgOriginal) return;
        openMaskModal();
      });
    }

    if (btnEditMask) {
      btnEditMask.addEventListener("click", (e) => {
        e.stopPropagation();
        if (!imgOriginal) return;
        openMaskModal();
      });
    }

    if (btnClose) btnClose.addEventListener("click", closeModal);
    if (btnCancel) btnCancel.addEventListener("click", closeModal);
    if (modal) {
      S.bindDialogDismiss(modal, closeModal);
      modal.addEventListener("close", () => {
        const cursor = document.getElementById("editorBrushCursor");
        if (cursor) cursor.style.display = "none";
        hideAllEditorFlyouts();
        closeAutoMaskPanel();
      });
    }

    if (btnSave) {
      btnSave.addEventListener("click", async () => {
        hideAllEditorFlyouts();
        const canonicalCanvas = exportCanonicalWhiteMaskCanvas();
        await setMaskFromCanvas(canonicalCanvas, "Editada");
        S.log("Máscara guardada desde el editor.", "success", MODE);
        closeModal();
      });
    }

    if (btnClear) {
      btnClear.addEventListener("click", async () => {
        hideAllEditorFlyouts();
        const confirmed = await S.showCustomConfirm(
          "¿Seguro que deseas borrar toda la máscara pintada?",
        );
        if (confirmed) {
          saveUndoState();
          ctxPaint.clearRect(0, 0, paintCanvas.width, paintCanvas.height);
          announceEditorStatus("Máscara borrada");
        }
      });
    }

    // Herramientas
    const btnBrush = document.getElementById("editorToolBrush");
    const btnRect = document.getElementById("editorToolRect");
    const btnEraser = document.getElementById("editorToolEraser");
    const btnPan = document.getElementById("editorToolPan");
    const btnUndo = document.getElementById("editorUndo");
    const btnRedo = document.getElementById("editorRedo");
    const btnEditorAutoMask = document.getElementById("editorAutoMask");
    const btnToggleClean = document.getElementById("editorToggleClean");
    const btnDownloadMask = document.getElementById("editorDownloadMask");
    const btnResetZoom = document.getElementById("editorResetZoom");

    if (btnBrush) btnBrush.addEventListener("click", () => selectEditorTool("brush"));
    if (btnRect) btnRect.addEventListener("click", () => selectEditorTool("rect"));
    if (btnEraser) btnEraser.addEventListener("click", () => selectEditorTool("eraser"));
    if (btnPan) btnPan.addEventListener("click", () => selectEditorTool("pan"));

    if (btnUndo) {
      btnUndo.addEventListener("click", () => {
        if (btnUndo.getAttribute("aria-disabled") === "true") return;
        undo();
      });
    }

    if (btnRedo) {
      btnRedo.addEventListener("click", () => {
        if (btnRedo.getAttribute("aria-disabled") === "true") return;
        redo();
      });
    }

    if (btnDownloadMask) {
      btnDownloadMask.addEventListener("click", () => {
        const canonical = exportCanonicalWhiteMaskCanvas();
        downloadCanvasAsOptimizedPng(canonical, `${originalBaseName}_mascara.png`);
        announceEditorStatus("Máscara descargada en PNG");
      });
    }

    if (btnToggleClean) {
      btnToggleClean.addEventListener("click", () => {
        if (btnToggleClean.getAttribute("aria-disabled") === "true") return;
        showingCleanBg = !showingCleanBg;
        btnToggleClean.setAttribute(
          "aria-pressed",
          showingCleanBg ? "true" : "false",
        );
        redrawEditorBackground();
      });
    }

    if (btnResetZoom) {
      btnResetZoom.addEventListener("click", resetEditorView);
    }

    // Presets rápidos de tamaño de pincel
    document.querySelectorAll(".brushPresetBtn[data-brush-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const size = parseInt(btn.getAttribute("data-brush-preset"), 10);
        if (Number.isFinite(size)) setBrushSize(size);
      });
    });

    // Selector de tinte de máscara
    const TINT_CLASS_MAP = {
      magenta: "tintSwatchMagenta",
      cyan: "tintSwatchCyan",
      green: "tintSwatchGreen",
      white: "tintSwatchWhite",
    };

    document.querySelectorAll(".tintOptionBtn[data-mask-tint]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextTint = btn.getAttribute("data-mask-tint");
        if (!nextTint || !TINT_COLORS[nextTint]) return;
        currentTint = nextTint;
        document
          .querySelectorAll(".tintOptionBtn[data-mask-tint]")
          .forEach((sw) => {
            sw.setAttribute("aria-pressed", sw === btn ? "true" : "false");
          });
        const railTintDot = document.getElementById("railTintDot");
        if (railTintDot) {
          railTintDot.className = `railTintDot ${TINT_CLASS_MAP[nextTint]}`;
        }
        recolorCanvasToCurrentTint(ctxPaint, paintCanvas.width, paintCanvas.height);
        if (autoMaskOpen && pendingAutoMaskCanvas) {
          renderAutoMaskOverlayPreview();
        }
        updateBrushPreview();
      });
    });

    // Flyout de Auto-Máscara por Diferencia (Histéresis)
    const autoMaskPopover = document.getElementById("editorAutoMaskPopover");
    const autoMaskThreshold = document.getElementById("autoMaskThreshold");
    const valAutoMaskThreshold = document.getElementById("valAutoMaskThreshold");
    const autoMaskGlow = document.getElementById("autoMaskGlow");
    const valAutoMaskGlow = document.getElementById("valAutoMaskGlow");
    const autoMaskExpand = document.getElementById("autoMaskExpand");
    const valAutoMaskExpand = document.getElementById("valAutoMaskExpand");
    const btnApplyAutoMask = document.getElementById("btnApplyAutoMask");
    const btnCancelAutoMask = document.getElementById("btnCancelAutoMask");

    const updateAutoMaskPreview = () => {
      if (!cachedAutoMaskDiff) return;
      const th = parseInt(autoMaskThreshold?.value || "22", 10);
      const gl = parseInt(autoMaskGlow?.value || "70", 10);
      const ex = parseInt(autoMaskExpand?.value || "12", 10);
      if (valAutoMaskThreshold) valAutoMaskThreshold.textContent = String(th);
      if (valAutoMaskGlow) valAutoMaskGlow.textContent = `${gl}%`;
      if (valAutoMaskExpand) valAutoMaskExpand.textContent = String(ex);
      const res = buildAutoMaskFromDiff(cachedAutoMaskDiff, th, ex, gl);
      pendingAutoMaskCanvas = res.canvas;
      renderAutoMaskOverlayPreview();
    };

    if (autoMaskPopover) {
      autoMaskPopover.addEventListener("toggle", async (e) => {
        if (e.newState === "open") {
          autoMaskOpen = true;
          if (btnEditorAutoMask) btnEditorAutoMask.setAttribute("aria-pressed", "true");
          await window.AppShared.yieldToUI();
          await ensureAutoMaskDiffMap();
          if (autoMaskOpen) updateAutoMaskPreview();
        } else {
          autoMaskOpen = false;
          pendingAutoMaskCanvas = null;
          clearOverlayCanvas();
          if (btnEditorAutoMask) btnEditorAutoMask.setAttribute("aria-pressed", "false");
        }
      });
    }

    if (btnEditorAutoMask) {
      btnEditorAutoMask.addEventListener("click", () => {
        if (btnEditorAutoMask.getAttribute("aria-disabled") === "true") return;
        if (!window.AppShared.isOpenCvReady() || !autoMaskPopover) return;
        if (typeof autoMaskPopover.togglePopover === "function") {
          autoMaskPopover.togglePopover();
        }
      });
    }

    if (autoMaskThreshold) {
      autoMaskThreshold.addEventListener("input", () => {
        autoMaskThreshold.setAttribute("aria-valuetext", autoMaskThreshold.value);
        updateAutoMaskPreview();
      });
    }
    if (autoMaskGlow) {
      autoMaskGlow.addEventListener("input", () => {
        autoMaskGlow.setAttribute("aria-valuetext", `${autoMaskGlow.value}%`);
        updateAutoMaskPreview();
      });
    }
    if (autoMaskExpand) {
      autoMaskExpand.addEventListener("input", () => {
        autoMaskExpand.setAttribute("aria-valuetext", `${autoMaskExpand.value} px`);
        updateAutoMaskPreview();
      });
    }

    if (btnCancelAutoMask) {
      btnCancelAutoMask.addEventListener("click", closeAutoMaskPanel);
    }

    if (btnApplyAutoMask) {
      btnApplyAutoMask.addEventListener("click", () => {
        if (!pendingAutoMaskCanvas) {
          closeAutoMaskPanel();
          return;
        }
        saveUndoState();
        const replace =
          document.getElementById("autoMaskReplace")?.checked ?? true;
        if (replace) {
          ctxPaint.clearRect(0, 0, paintCanvas.width, paintCanvas.height);
        }
        ctxPaint.globalCompositeOperation = "source-over";
        ctxPaint.drawImage(pendingAutoMaskCanvas, 0, 0);
        recolorCanvasToCurrentTint(
          ctxPaint,
          paintCanvas.width,
          paintCanvas.height,
        );
        closeAutoMaskPanel();
        announceEditorStatus("Auto-máscara aplicada al lienzo");
      });
    }

    // Sliders de tamaño y opacidad
    const brushSizeSlider = document.getElementById("editorBrushSize");
    const opacitySlider = document.getElementById("editorOpacity");
    const opacityVal = document.getElementById("editorValOpacity");
    const railOpacityVal = document.getElementById("editorRailOpacityVal");

    if (brushSizeSlider) {
      brushSizeSlider.addEventListener("input", () => {
        setBrushSize(parseInt(brushSizeSlider.value, 10));
      });
    }

    if (opacitySlider) {
      opacitySlider.addEventListener("input", () => {
        const opacity = parseFloat(opacitySlider.value);
        const pct = `${Math.round(opacity * 100)}%`;
        if (opacityVal) opacityVal.textContent = pct;
        if (railOpacityVal) railOpacityVal.textContent = pct;
        opacitySlider.setAttribute("aria-valuetext", pct);
        paintCanvas.style.opacity = String(opacity);
        overlayCanvas.style.opacity = String(opacity);
      });
    }

    // Eventos Pointer unificados sobre el lienzo
    paintCanvas.addEventListener("contextmenu", (e) => e.preventDefault());

    paintCanvas.addEventListener("pointerdown", (e) => {
      if (activePointerId !== null) return;
      activePointerId = e.pointerId;
      try {
        paintCanvas.setPointerCapture(e.pointerId);
      } catch (_) {}

      if (
        e.button === 2 ||
        e.button === 1 ||
        currentTool === "pan" ||
        spacePressed
      ) {
        editorIsPanning = true;
        editorStartX = e.clientX - editorPanX;
        editorStartY = e.clientY - editorPanY;
        updateCursor();
        e.preventDefault();
        return;
      }

      if (e.pointerType === "mouse" && e.button !== 0) {
        activePointerId = null;
        return;
      }

      const pos = getMousePos(e);
      if (currentTool === "rect") {
        isDrawing = true;
        rectStartX = pos.x;
        rectStartY = pos.y;
        lastX = pos.x;
        lastY = pos.y;
        drawRectPreview(rectStartX, rectStartY, pos.x, pos.y);
      } else {
        saveUndoState();
        isDrawing = true;
        lastX = pos.x;
        lastY = pos.y;
        drawDot(pos.x, pos.y);
      }
      e.preventDefault();
    });

    paintCanvas.addEventListener("pointermove", (e) => {
      updateBrushCursorPosition(e);

      if (e.pointerId !== activePointerId) return;

      if (editorIsPanning) {
        editorPanX = e.clientX - editorStartX;
        editorPanY = e.clientY - editorStartY;
        updateEditorTransform();
        return;
      }

      if (isDrawing) {
        const pos = getMousePos(e);
        if (currentTool === "rect") {
          lastX = pos.x;
          lastY = pos.y;
          drawRectPreview(rectStartX, rectStartY, pos.x, pos.y);
        } else {
          drawStroke(lastX, lastY, pos.x, pos.y);
          lastX = pos.x;
          lastY = pos.y;
        }
      }
    });

    const endPointerAction = (e) => {
      if (e.pointerId !== activePointerId) return;
      try {
        paintCanvas.releasePointerCapture(e.pointerId);
      } catch (_) {}

      if (isDrawing && currentTool === "rect") {
        const x = Math.min(rectStartX, lastX);
        const y = Math.min(rectStartY, lastY);
        const rw = Math.abs(lastX - rectStartX);
        const rh = Math.abs(lastY - rectStartY);
        clearOverlayCanvas();
        if (rw >= 2 && rh >= 2) {
          saveUndoState();
          ctxPaint.globalCompositeOperation = "source-over";
          ctxPaint.fillStyle = TINT_COLORS[currentTint].hex;
          ctxPaint.fillRect(x, y, rw, rh);
        }
      }

      activePointerId = null;
      if (editorIsPanning) {
        editorIsPanning = false;
        updateCursor();
      }
      isDrawing = false;
    };

    paintCanvas.addEventListener("pointerup", endPointerAction);
    paintCanvas.addEventListener("pointercancel", endPointerAction);

    paintCanvas.addEventListener("pointerenter", (e) => {
      updateCursor();
      updateBrushCursorPosition(e);
    });

    paintCanvas.addEventListener("pointerleave", () => {
      if (brushCursor) brushCursor.style.display = "none";
    });

    if (editorContainer) {
      editorContainer.addEventListener(
        "wheel",
        (e) => {
          e.preventDefault();
          const rect = editorContainer.getBoundingClientRect();
          const mouseX = e.clientX - rect.left;
          const mouseY = e.clientY - rect.top;

          const localX = (mouseX - editorPanX) / editorScale;
          const localY = (mouseY - editorPanY) / editorScale;

          const zoomFactor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
          editorScale = Math.min(Math.max(0.15, editorScale * zoomFactor), 20);

          editorPanX = mouseX - localX * editorScale;
          editorPanY = mouseY - localY * editorScale;

          updateEditorTransform();
          updateBrushCursorPosition(e);
        },
        { passive: false },
      );
    }

    function updateBrushCursorPosition(e) {
      if (!brushCursor || !editorContainer) return;
      if (
        currentTool === "pan" ||
        currentTool === "rect" ||
        spacePressed ||
        editorIsPanning
      ) {
        brushCursor.style.display = "none";
        return;
      }

      const rect = editorContainer.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;

      if (e.target !== paintCanvas) {
        brushCursor.style.display = "none";
        return;
      }

      const scaleRatio = editorDisplayW / paintCanvas.width;
      const diameter = brushSize * scaleRatio * editorScale;

      brushCursor.style.width = `${diameter}px`;
      brushCursor.style.height = `${diameter}px`;
      brushCursor.style.left = `${mx}px`;
      brushCursor.style.top = `${my}px`;
      brushCursor.style.backgroundColor =
        currentTool === "eraser"
          ? "rgba(255, 255, 255, 0.16)"
          : TINT_COLORS[currentTint].cursor;
      brushCursor.style.display = "block";
    }
  }

  function clearOverlayCanvas() {
    if (!ctxOverlay || !overlayCanvas) return;
    ctxOverlay.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
  }

  function drawRectPreview(x1, y1, x2, y2) {
    if (!ctxOverlay || !overlayCanvas) return;
    clearOverlayCanvas();
    const x = Math.min(x1, x2);
    const y = Math.min(y1, y2);
    const w = Math.abs(x2 - x1);
    const h = Math.abs(y2 - y1);

    ctxOverlay.save();
    ctxOverlay.fillStyle = TINT_COLORS[currentTint].preview;
    ctxOverlay.strokeStyle = TINT_COLORS[currentTint].hex;
    ctxOverlay.lineWidth = Math.max(2, Math.round(overlayCanvas.width / 450));
    ctxOverlay.setLineDash([
      Math.max(6, overlayCanvas.width / 140),
      Math.max(4, overlayCanvas.width / 220),
    ]);
    ctxOverlay.fillRect(x, y, w, h);
    ctxOverlay.strokeRect(x, y, w, h);
    ctxOverlay.restore();
  }

  function renderAutoMaskOverlayPreview() {
    if (!ctxOverlay || !overlayCanvas || !pendingAutoMaskCanvas) return;
    clearOverlayCanvas();
    ctxOverlay.save();
    ctxOverlay.globalCompositeOperation = "source-over";
    ctxOverlay.drawImage(pendingAutoMaskCanvas, 0, 0);
    ctxOverlay.globalCompositeOperation = "source-in";
    ctxOverlay.fillStyle = TINT_COLORS[currentTint].hex;
    ctxOverlay.fillRect(0, 0, overlayCanvas.width, overlayCanvas.height);
    ctxOverlay.restore();
  }

  function closeAutoMaskPanel() {
    autoMaskOpen = false;
    pendingAutoMaskCanvas = null;
    clearOverlayCanvas();
    const pop = document.getElementById("editorAutoMaskPopover");
    if (pop && typeof pop.hidePopover === "function") {
      try {
        if (pop.matches(":popover-open")) pop.hidePopover();
      } catch (_) {}
    }
    const btn = document.getElementById("editorAutoMask");
    if (btn) btn.setAttribute("aria-pressed", "false");
  }

  function redrawEditorBackground() {
    if (!bgCanvas || !imgOriginal) return;
    const ctxBg = bgCanvas.getContext("2d");
    ctxBg.clearRect(0, 0, bgCanvas.width, bgCanvas.height);
    if (showingCleanBg && imgClean) {
      if (cachedAutoMaskDiff?.alignedCanvas) {
        ctxBg.drawImage(
          cachedAutoMaskDiff.alignedCanvas,
          0,
          0,
          bgCanvas.width,
          bgCanvas.height,
        );
      } else {
        ctxBg.drawImage(imgClean, 0, 0, bgCanvas.width, bgCanvas.height);
      }
    } else {
      ctxBg.drawImage(imgOriginal, 0, 0);
    }
  }

  function drawStroke(x1, y1, x2, y2) {
    ctxPaint.beginPath();
    ctxPaint.moveTo(x1, y1);
    ctxPaint.lineTo(x2, y2);
    ctxPaint.lineCap = "round";
    ctxPaint.lineJoin = "round";
    ctxPaint.lineWidth = brushSize;

    if (currentTool === "eraser") {
      ctxPaint.globalCompositeOperation = "destination-out";
      ctxPaint.strokeStyle = "rgba(0,0,0,1)";
    } else {
      ctxPaint.globalCompositeOperation = "source-over";
      ctxPaint.strokeStyle = TINT_COLORS[currentTint].hex;
    }
    ctxPaint.stroke();
  }

  function drawDot(x, y) {
    ctxPaint.beginPath();
    ctxPaint.arc(x, y, brushSize / 2, 0, Math.PI * 2);
    if (currentTool === "eraser") {
      ctxPaint.globalCompositeOperation = "destination-out";
      ctxPaint.fillStyle = "rgba(0,0,0,1)";
    } else {
      ctxPaint.globalCompositeOperation = "source-over";
      ctxPaint.fillStyle = TINT_COLORS[currentTint].hex;
    }
    ctxPaint.fill();
  }

  function resetEditorView() {
    const container = document.querySelector(".editorCanvasContainer");
    if (!container) return;
    const containerWidth = container.clientWidth || 860;
    const containerHeight = container.clientHeight || 460;
    editorScale = 1;
    editorPanX = (containerWidth - editorDisplayW) / 2;
    editorPanY = (containerHeight - editorDisplayH) / 2;
    updateEditorTransform();
  }

  function openMaskModal() {
    const S = window.AppShared;
    const modal = document.getElementById("maskModal");
    const container = document.querySelector(".editorCanvasContainer");
    if (!modal || !container || !imgOriginal) return;

    S.openDialog(modal);
    undoStack = [];
    redoStack = [];
    showingCleanBg = false;
    hideAllEditorFlyouts();
    closeAutoMaskPanel();
    setRailExpanded("editorRailLeft", "editorExpandLeft", false);
    setRailExpanded("editorRailRight", "editorExpandRight", false);
    updateHistoryButtons();

    const btnEditorAutoMask = document.getElementById("editorAutoMask");
    const btnToggleClean = document.getElementById("editorToggleClean");
    const hasClean = Boolean(imgClean);
    if (btnEditorAutoMask) {
      btnEditorAutoMask.setAttribute("aria-disabled", hasClean ? "false" : "true");
    }
    if (btnToggleClean) {
      btnToggleClean.setAttribute("aria-disabled", hasClean ? "false" : "true");
      btnToggleClean.setAttribute("aria-pressed", "false");
    }

    const imgWidth = imgOriginal.naturalWidth;
    const imgHeight = imgOriginal.naturalHeight;

    bgCanvas.width = imgWidth;
    bgCanvas.height = imgHeight;
    paintCanvas.width = imgWidth;
    paintCanvas.height = imgHeight;
    overlayCanvas.width = imgWidth;
    overlayCanvas.height = imgHeight;

    const containerWidth = container.clientWidth || 960;
    const containerHeight = container.clientHeight || 700;
    const scaleX = containerWidth / imgWidth;
    const scaleY = containerHeight / imgHeight;
    const displayScale = Math.min(scaleX, scaleY) * 0.96;

    editorDisplayW = imgWidth * displayScale;
    editorDisplayH = imgHeight * displayScale;

    [bgCanvas, paintCanvas, overlayCanvas].forEach((c) => {
      c.style.width = `${editorDisplayW}px`;
      c.style.height = `${editorDisplayH}px`;
    });

    const wrapper = paintCanvas.parentNode;
    if (wrapper) {
      wrapper.style.width = `${editorDisplayW}px`;
      wrapper.style.height = `${editorDisplayH}px`;
    }

    resetEditorView();
    redrawEditorBackground();

    ctxPaint.clearRect(0, 0, paintCanvas.width, paintCanvas.height);
    if (imgMask) {
      try {
        const tempCanvas = document.createElement("canvas");
        tempCanvas.width = paintCanvas.width;
        tempCanvas.height = paintCanvas.height;
        const tempCtx = tempCanvas.getContext("2d");
        tempCtx.drawImage(imgMask, 0, 0, paintCanvas.width, paintCanvas.height);

        const imgData = tempCtx.getImageData(
          0,
          0,
          tempCanvas.width,
          tempCanvas.height,
        );
        const data = imgData.data;
        let hasTransparency = false;

        for (let i = 3; i < data.length; i += 4) {
          if (data[i] < 200) {
            hasTransparency = true;
            break;
          }
        }

        if (!hasTransparency) {
          for (let i = 0; i < data.length; i += 4) {
            const r = data[i];
            const g = data[i + 1];
            const b = data[i + 2];
            if (r < 50 && g < 50 && b < 50) {
              data[i + 3] = 0;
            } else {
              data[i] = 255;
              data[i + 1] = 255;
              data[i + 2] = 255;
              data[i + 3] = 255;
            }
          }
          tempCtx.putImageData(imgData, 0, 0);
        }

        ctxPaint.drawImage(tempCanvas, 0, 0);
        recolorCanvasToCurrentTint(
          ctxPaint,
          paintCanvas.width,
          paintCanvas.height,
        );
      } catch (e) {
        console.error("Error al cargar la máscara en el lienzo del editor:", e);
        try {
          ctxPaint.drawImage(
            imgMask,
            0,
            0,
            paintCanvas.width,
            paintCanvas.height,
          );
          recolorCanvasToCurrentTint(
            ctxPaint,
            paintCanvas.width,
            paintCanvas.height,
          );
        } catch (_) {}
      }
    }

    const brushSizeElem = document.getElementById("editorBrushSize");
    if (brushSizeElem) {
      setBrushSize(parseInt(brushSizeElem.value, 10));
    }

    const opacitySlider = document.getElementById("editorOpacity");
    const opacityVal = document.getElementById("editorValOpacity");
    const railOpacityVal = document.getElementById("editorRailOpacityVal");
    if (opacitySlider) {
      opacitySlider.value = "0.7";
      opacitySlider.setAttribute("aria-valuetext", "70%");
    }
    if (opacityVal) opacityVal.textContent = "70%";
    if (railOpacityVal) railOpacityVal.textContent = "70%";
    paintCanvas.style.opacity = "0.7";
    overlayCanvas.style.opacity = "0.7";

    selectEditorTool("brush");
  }

  function updateEditorTransform() {
    const wrapper = paintCanvas ? paintCanvas.parentNode : null;
    if (wrapper) {
      wrapper.style.transform = `translate(${editorPanX}px, ${editorPanY}px) scale(${editorScale})`;
    }
    const zoomOut = document.getElementById("editorZoomVal");
    if (zoomOut) {
      zoomOut.textContent = `${Math.round(editorScale * 100)}%`;
    }
  }

  function closeModal() {
    hideAllEditorFlyouts();
    const modal = document.getElementById("maskModal");
    if (modal) window.AppShared.closeDialog(modal);
    const brushCursor = document.getElementById("editorBrushCursor");
    if (brushCursor) brushCursor.style.display = "none";
    closeAutoMaskPanel();
  }

  function getMousePos(e) {
    const container = document.querySelector(".editorCanvasContainer");
    const containerRect = container.getBoundingClientRect();

    const mx = e.clientX - containerRect.left;
    const my = e.clientY - containerRect.top;

    const displayX = (mx - editorPanX) / editorScale;
    const displayY = (my - editorPanY) / editorScale;

    const scaleX = paintCanvas.width / editorDisplayW;
    const scaleY = paintCanvas.height / editorDisplayH;

    return {
      x: displayX * scaleX,
      y: displayY * scaleY,
    };
  }

  // ────────────────────────────────────────────────────────────────────────────
  // EXPORTACIÓN PNG SIN PÉRDIDA (UPNG.js)
  // ────────────────────────────────────────────────────────────────────────────

  async function downloadCanvasAsOptimizedPng(canvas, fileName) {
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);

    if (typeof UPNG !== "undefined") {
      const pngBuffer = UPNG.encode(
        [imgData.data.buffer],
        canvas.width,
        canvas.height,
        0,
      );
      const blob = new Blob([pngBuffer], { type: "image/png" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.download = fileName;
      a.href = url;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } else {
      const a = document.createElement("a");
      a.download = fileName;
      a.href = canvas.toDataURL("image/png");
      a.click();
    }
  }

  // ────────────────────────────────────────────────────────────────────────────
  // UTILIDADES MATRICIALES 3×3 (PARA COMPOSICIÓN DE ALINEACIÓN)
  // ────────────────────────────────────────────────────────────────────────────

  function mat3Mul(A, B) {
    const C = new Float64Array(9);
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        C[r * 3 + c] =
          A[r * 3] * B[c] +
          A[r * 3 + 1] * B[3 + c] +
          A[r * 3 + 2] * B[6 + c];
      }
    }
    return C;
  }

  function mat3Inv(M) {
    const a = M[0], b = M[1], c = M[2];
    const d = M[3], e = M[4], f = M[5];
    const g = M[6], h = M[7], i = M[8];
    const A = e * i - f * h;
    const B = -(d * i - f * g);
    const C = d * h - e * g;
    const D = -(b * i - c * h);
    const E = a * i - c * g;
    const F = -(a * h - b * g);
    const G = b * f - c * e;
    const H = -(a * f - c * d);
    const I = a * e - b * d;
    const det = a * A + b * B + c * C;
    if (Math.abs(det) < 1e-10) return null;
    const invDet = 1 / det;
    return new Float64Array([
      A * invDet, D * invDet, G * invDet,
      B * invDet, E * invDet, H * invDet,
      C * invDet, F * invDet, I * invDet,
    ]);
  }

  function isValidNormalizedMatrix(M, isHomography) {
    if (!M || Math.abs(M[8]) < 1e-7) return false;
    const h00 = M[0] / M[8];
    const h01 = M[1] / M[8];
    const h10 = M[3] / M[8];
    const h11 = M[4] / M[8];
    const h20 = M[6] / M[8];
    const h21 = M[7] / M[8];
    const det = h00 * h11 - h01 * h10;
    if (!(det > 0.5 && det < 2.0)) return false;
    if (isHomography && (Math.abs(h20) > 0.0025 || Math.abs(h21) > 0.0025)) {
      return false;
    }
    return true;
  }

  // ────────────────────────────────────────────────────────────────────────────
  // ALINEACIÓN HÍBRIDA (PRE-ESCALA INTER_AREA + ORB CON INVMASK + PIRÁMIDE ECC)
  // ────────────────────────────────────────────────────────────────────────────

  function warpWithTotalInvMat(srcMat, targetW, targetH, totalInvMat3) {
    const S = window.AppShared;
    const dsize = new cv.Size(targetW, targetH);
    let base = null;
    let warped = null;
    let mWarp = null;

    try {
      base = new cv.Mat();
      if (srcMat.cols > targetW || srcMat.rows > targetH) {
        cv.resize(srcMat, base, dsize, 0, 0, cv.INTER_AREA);
      } else if (srcMat.cols !== targetW || srcMat.rows !== targetH) {
        cv.resize(srcMat, base, dsize, 0, 0, cv.INTER_CUBIC);
      } else {
        base = srcMat.clone();
      }

      warped = new cv.Mat();
      const hasPerspectiveTerms =
        Math.abs(totalInvMat3[6]) > 1e-9 || Math.abs(totalInvMat3[7]) > 1e-9;

      if (hasPerspectiveTerms) {
        mWarp = cv.matFromArray(3, 3, cv.CV_64F, Array.from(totalInvMat3));
        cv.warpPerspective(
          base,
          warped,
          mWarp,
          dsize,
          cv.INTER_CUBIC | cv.WARP_INVERSE_MAP,
          cv.BORDER_REPLICATE,
        );
      } else {
        mWarp = cv.matFromArray(2, 3, cv.CV_64F, [
          totalInvMat3[0],
          totalInvMat3[1],
          totalInvMat3[2],
          totalInvMat3[3],
          totalInvMat3[4],
          totalInvMat3[5],
        ]);
        cv.warpAffine(
          base,
          warped,
          mWarp,
          dsize,
          cv.INTER_CUBIC | cv.WARP_INVERSE_MAP,
          cv.BORDER_REPLICATE,
        );
      }

      return warped;
    } catch (err) {
      S.safeDeleteCvObjects(warped);
      throw err;
    } finally {
      S.safeDeleteCvObjects(base, mWarp);
    }
  }

  /**
   * Proyecta la máscara dilatada de la portada al espacio de la imagen limpia
   * original para que Waifu2x procese solo las teselas que cubren el parche.
   */
  function buildCleanRoiMask(
    maskBin,
    coverW,
    coverH,
    cleanW,
    cleanH,
    totalInvMat3,
    padPx,
  ) {
    const S = window.AppShared;
    let smallMask = null;
    let dilated = null;
    let kernel = null;
    let roiMat = null;
    let mForward = null;

    try {
      // Dilatar sobre versión reducida (0.25x) con MORPH_RECT separable (<5 ms vs decenas de segundos con elipse gigante)
      const downScale = 0.25;
      const sw = Math.max(32, Math.round(coverW * downScale));
      const sh = Math.max(32, Math.round(coverH * downScale));
      smallMask = new cv.Mat();
      cv.resize(maskBin, smallMask, new cv.Size(sw, sh), 0, 0, cv.INTER_AREA);
      cv.threshold(smallMask, smallMask, 1, 255, cv.THRESH_BINARY);

      const rad = Math.max(2, Math.ceil(padPx * downScale) + 2);
      kernel = cv.getStructuringElement(
        cv.MORPH_RECT,
        new cv.Size(rad * 2 + 1, rad * 2 + 1),
      );
      dilated = new cv.Mat();
      cv.dilate(smallMask, dilated, kernel);

      // Mapear coordenadas smallMask -> cover -> baseClean -> clean
      const smallToCover = new Float64Array([
        coverW / sw, 0, 0,
        0, coverH / sh, 0,
        0, 0, 1,
      ]);
      const baseToClean = new Float64Array([
        cleanW / Math.max(1, coverW), 0, 0,
        0, cleanH / Math.max(1, coverH), 0,
        0, 0, 1,
      ]);
      const smallToClean = mat3Mul(baseToClean, mat3Mul(totalInvMat3, smallToCover));
      mForward = cv.matFromArray(3, 3, cv.CV_64F, Array.from(smallToClean));

      roiMat = new cv.Mat();
      cv.warpPerspective(
        dilated,
        roiMat,
        mForward,
        new cv.Size(cleanW, cleanH),
        cv.INTER_NEAREST,
        cv.BORDER_CONSTANT,
        new cv.Scalar(0),
      );

      if (cv.countNonZero(roiMat) === 0) {
        return null;
      }

      return {
        data: new Uint8Array(roiMat.data),
        width: cleanW,
        height: cleanH,
      };
    } catch (err) {
      console.warn("[CleanerTool] No se pudo construir ROI de máscara:", err);
      return null;
    } finally {
      S.safeDeleteCvObjects(smallMask, dilated, kernel, roiMat, mForward);
    }
  }

  async function alignCleanImage({
    srcCover,
    srcClean,
    grayCover,
    invMask,
    maskBin,
    alignMode,
    enableLocalRefine,
    offsetX,
    offsetY,
    dilatePx,
    blurSigma,
    skipFinalWarp = false,
  }) {
    const S = window.AppShared;
    const w = srcCover.cols;
    const h = srcCover.rows;
    const dsize = new cv.Size(w, h);

    let baseClean = null;
    let grayBase = null;
    let alignedClean = null;
    let orb = null;
    let kpCover = null;
    let desCover = null;
    let kpClean = null;
    let desClean = null;
    let matcher = null;
    let matches = null;
    let ptsClean = null;
    let ptsCover = null;
    let Hmat = null;
    let inlierMask = null;
    let grayCoarse = null;

    const metrics = {
      alignLabel: alignMode === "direct" ? "Directa 1:1" : alignMode === "homography" ? "Homografía + ECC" : "ORB + ECC Afín",
      eccScore: null,
      inliers: null,
      shiftX: 0,
      shiftY: 0,
      localRegionsAdjusted: 0,
    };

    try {
      // 1. Normalizar resolución de srcClean a (w, h) con INTER_AREA al reducir (evita aliasing y bug de escala con Waifu2x)
      baseClean = new cv.Mat();
      if (srcClean.cols > w || srcClean.rows > h) {
        cv.resize(srcClean, baseClean, dsize, 0, 0, cv.INTER_AREA);
      } else if (srcClean.cols !== w || srcClean.rows !== h) {
        cv.resize(srcClean, baseClean, dsize, 0, 0, cv.INTER_CUBIC);
      } else {
        baseClean = srcClean.clone();
      }

      // Matriz total inversa (mapea destino Cover -> origen baseClean, para WARP_INVERSE_MAP)
      let totalInvMat3 = new Float64Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
      let usePerspective = alignMode === "homography";

      if (alignMode !== "direct") {
        grayBase = new cv.Mat();
        cv.cvtColor(baseClean, grayBase, cv.COLOR_RGBA2GRAY);

        // Etapa 1 (Gruesa): ORB con máscara invertida (excluye texto de la portada)
        S.log(
          "Etapa 1: detectando puntos clave fuera de la máscara (ORB)...",
          "info",
          MODE,
        );
        await S.yieldToUI();

        orb = new cv.ORB(6000);
        kpCover = new cv.KeyPointVector();
        desCover = new cv.Mat();
        kpClean = new cv.KeyPointVector();
        desClean = new cv.Mat();

        const emptyMask = new cv.Mat();
        orb.detectAndCompute(grayCover, invMask, kpCover, desCover);
        orb.detectAndCompute(grayBase, emptyMask, kpClean, desClean);
        emptyMask.delete();

        let coarseFwd3 = null;
        let coarseInv3 = null;
        let coarseShiftMag = 0;

        if (
          kpCover.size() >= 8 &&
          kpClean.size() >= 8 &&
          !desCover.empty() &&
          !desClean.empty()
        ) {
          matcher = new cv.BFMatcher(cv.NORM_HAMMING);
          matches = new cv.DMatchVectorVector();
          matcher.knnMatch(desClean, desCover, matches, 2);

          const goodMatches = [];
          for (let i = 0; i < matches.size(); i++) {
            const pair = matches.get(i);
            if (pair.size() < 2) continue;
            const m = pair.get(0);
            const n = pair.get(1);
            if (m.distance < 0.75 * n.distance) {
              goodMatches.push(m);
            }
          }

          if (goodMatches.length >= 8) {
            ptsClean = new cv.Mat(goodMatches.length, 1, cv.CV_32FC2);
            ptsCover = new cv.Mat(goodMatches.length, 1, cv.CV_32FC2);
            for (let i = 0; i < goodMatches.length; i++) {
              const m = goodMatches[i];
              const pCl = kpClean.get(m.queryIdx).pt;
              const pCo = kpCover.get(m.trainIdx).pt;
              ptsClean.data32F[i * 2] = pCl.x;
              ptsClean.data32F[i * 2 + 1] = pCl.y;
              ptsCover.data32F[i * 2] = pCo.x;
              ptsCover.data32F[i * 2 + 1] = pCo.y;
            }

            inlierMask = new cv.Mat();
            if (alignMode === "autoEcc" && typeof cv.estimateAffine2D === "function") {
              try {
                Hmat = cv.estimateAffine2D(
                  ptsClean,
                  ptsCover,
                  inlierMask,
                  cv.RANSAC,
                  3.0,
                );
              } catch (_) {
                Hmat = null;
              }
            }

            if (!Hmat || Hmat.empty()) {
              Hmat = cv.findHomography(
                ptsClean,
                ptsCover,
                cv.RANSAC,
                3.0,
                inlierMask,
              );
            }

            const inliersCount = !inlierMask.empty()
              ? cv.countNonZero(inlierMask)
              : 0;
            metrics.inliers = inliersCount;

            if (Hmat && !Hmat.empty() && inliersCount >= 6) {
              const cand = new Float64Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
              if (Hmat.rows === 2 && Hmat.cols === 3) {
                cand[0] = Hmat.data64F[0];
                cand[1] = Hmat.data64F[1];
                cand[2] = Hmat.data64F[2];
                cand[3] = Hmat.data64F[3];
                cand[4] = Hmat.data64F[4];
                cand[5] = Hmat.data64F[5];
              } else if (Hmat.rows === 3 && Hmat.cols === 3) {
                for (let k = 0; k < 9; k++) cand[k] = Hmat.data64F[k];
                const h22 = cand[8] || 1;
                for (let k = 0; k < 9; k++) cand[k] /= h22;
              }

              if (isValidNormalizedMatrix(cand, alignMode === "homography")) {
                const invCand = mat3Inv(cand);
                if (invCand) {
                  coarseFwd3 = cand;
                  coarseInv3 = invCand;
                  // Calcular desplazamiento medio en esquinas respecto a identidad
                  const cx = w / 2, cy = h / 2;
                  const wx = (cand[0] * cx + cand[1] * cy + cand[2]) / (cand[6] * cx + cand[7] * cy + 1);
                  const wy = (cand[3] * cx + cand[4] * cy + cand[5]) / (cand[6] * cx + cand[7] * cy + 1);
                  coarseShiftMag = Math.hypot(wx - cx, wy - cy);
                  S.log(
                    `ORB completado: ${inliersCount} inliers (desfase grueso ~${coarseShiftMag.toFixed(1)} px).`,
                    "info",
                    MODE,
                  );
                }
              }
            }
          }
        }

        // Si ORB encontró un desplazamiento significativo (>3.5px) o estamos en Homografía,
        // pre-alineamos la imagen en gris para que ECC refine sin quedarse atrapado en mínimos locales.
        let eccTargetGray = grayBase;
        let usedCoarseBase = false;
        if (coarseFwd3 && (coarseShiftMag > 3.5 || alignMode === "homography")) {
          grayCoarse = new cv.Mat();
          const mCv = cv.matFromArray(3, 3, cv.CV_64F, Array.from(coarseFwd3));
          cv.warpPerspective(
            grayBase,
            grayCoarse,
            mCv,
            dsize,
            cv.INTER_LINEAR,
            cv.BORDER_REPLICATE,
          );
          mCv.delete();
          eccTargetGray = grayCoarse;
          totalInvMat3 = coarseInv3;
          usedCoarseBase = true;
        }

        // Etapa 2 (Refinamiento fotométrico subpíxel ECC en pirámide 0.25x -> 0.5x)
        S.log(
          `Etapa 2: refinamiento subpíxel ECC (${usePerspective ? "Homografía" : "Afín"}) en pirámide...`,
          "info",
          MODE,
        );
        await S.yieldToUI();

        const eccRes = runPyramidEcc(
          grayCover,
          eccTargetGray,
          invMask,
          usePerspective,
        );

        if (eccRes.ok && isValidNormalizedMatrix(eccRes.mat3, usePerspective)) {
          totalInvMat3 = usedCoarseBase
            ? mat3Mul(totalInvMat3, eccRes.mat3)
            : eccRes.mat3;
          metrics.eccScore = eccRes.cc;
          S.log(
            `Refinamiento ECC completado (correlación: ${(eccRes.cc * 100).toFixed(2)}%).`,
            "success",
            MODE,
          );
        } else if (coarseInv3) {
          totalInvMat3 = coarseInv3;
          S.log(
            "[!] ECC no convergió; manteniendo alineación gruesa ORB.",
            "info",
            MODE,
          );
        } else {
          S.log(
            "[!] Sin desplazamiento detectable; usando encaje directo 1:1 con INTER_AREA.",
            "info",
            MODE,
          );
        }
      } else {
        S.log(
          "Modo Directo (1:1): conservando geometría original con reescalado de alta calidad.",
          "info",
          MODE,
        );
      }

      // Calcular desfase efectivo en el centro de la portada
      const cx = w / 2, cy = h / 2;
      const sx =
        (totalInvMat3[0] * cx + totalInvMat3[1] * cy + totalInvMat3[2]) /
        (totalInvMat3[6] * cx + totalInvMat3[7] * cy + totalInvMat3[8]);
      const sy =
        (totalInvMat3[3] * cx + totalInvMat3[4] * cy + totalInvMat3[5]) /
        (totalInvMat3[6] * cx + totalInvMat3[7] * cy + totalInvMat3[8]);
      metrics.shiftX = -(sx - cx) + offsetX;
      metrics.shiftY = -(sy - cy) + offsetY;

      // Aplicar offset manual (ΔX, ΔY)
      if (offsetX !== 0 || offsetY !== 0) {
        const tOffsetInv = new Float64Array([
          1, 0, -offsetX,
          0, 1, -offsetY,
          0, 0, 1,
        ]);
        totalInvMat3 = mat3Mul(totalInvMat3, tOffsetInv);
        S.log(
          `Aplicando ajuste fino manual (ΔX: ${offsetX >= 0 ? "+" : ""}${offsetX} px, ΔY: ${offsetY >= 0 ? "+" : ""}${offsetY} px).`,
          "info",
          MODE,
        );
      }

      if (skipFinalWarp) {
        return { alignedClean: null, metrics, totalInvMat3 };
      }

      // Resampleo único final
      alignedClean = warpWithTotalInvMat(baseClean, w, h, totalInvMat3);

      // Etapa 3 opcional: Refinamiento Local por Región (ECC traslación ±4px)
      if (enableLocalRefine && alignMode !== "direct") {
        S.log(
          "Etapa 3: refinamiento local por región independiente...",
          "info",
          MODE,
        );
        await S.yieldToUI();
        metrics.localRegionsAdjusted = refineAlignmentPerRegion(
          grayCover,
          alignedClean,
          maskBin,
          dilatePx,
          blurSigma,
        );
      }

      return { alignedClean, metrics, totalInvMat3 };
    } finally {
      S.safeDeleteCvObjects(
        baseClean,
        grayBase,
        orb,
        kpCover,
        desCover,
        kpClean,
        desClean,
        matcher,
        matches,
        ptsClean,
        ptsCover,
        Hmat,
        inlierMask,
        grayCoarse,
      );
    }
  }

  function runPyramidEcc(grayTemplate, grayInput, invMask, useHomography) {
    const S = window.AppShared;
    const w = grayTemplate.cols;
    const h = grayTemplate.rows;
    const scales = [0.25, 0.5];
    const iters = [60, 40];
    const motionType = useHomography
      ? cv.MOTION_HOMOGRAPHY
      : cv.MOTION_AFFINE;

    let warp = useHomography
      ? cv.matFromArray(3, 3, cv.CV_32F, [1, 0, 0, 0, 1, 0, 0, 0, 1])
      : cv.matFromArray(2, 3, cv.CV_32F, [1, 0, 0, 0, 1, 0]);

    let finalCc = 0;
    let ok = false;

    try {
      for (let lvl = 0; lvl < scales.length; lvl++) {
        const s = scales[lvl];
        const sw = Math.max(64, Math.round(w * s));
        const sh = Math.max(64, Math.round(h * s));

        const gT = new cv.Mat();
        const gI = new cv.Mat();
        const mS = new cv.Mat();
        try {
          cv.resize(grayTemplate, gT, new cv.Size(sw, sh), 0, 0, cv.INTER_AREA);
          cv.resize(grayInput, gI, new cv.Size(sw, sh), 0, 0, cv.INTER_AREA);
          cv.resize(invMask, mS, new cv.Size(sw, sh), 0, 0, cv.INTER_NEAREST);

          // Escalar traslación (y términos proyectivos) al nivel actual
          if (useHomography) {
            warp.data32F[2] *= s;
            warp.data32F[5] *= s;
            warp.data32F[6] /= s;
            warp.data32F[7] /= s;
          } else {
            warp.data32F[2] *= s;
            warp.data32F[5] *= s;
          }

          const crit = new cv.TermCriteria(
            cv.TermCriteria_EPS | cv.TermCriteria_COUNT,
            iters[lvl],
            1e-5,
          );
          finalCc = cv.findTransformECC(
            gT,
            gI,
            warp,
            motionType,
            crit,
            mS,
            5,
          );

          // Volver a coordenadas 1:1
          if (useHomography) {
            warp.data32F[2] /= s;
            warp.data32F[5] /= s;
            warp.data32F[6] *= s;
            warp.data32F[7] *= s;
          } else {
            warp.data32F[2] /= s;
            warp.data32F[5] /= s;
          }
          ok = true;
        } catch (_) {
          // Si falla el segundo nivel pero el primero convergió, deshacemos escala y conservamos el nivel 1
          if (lvl > 0 && ok) {
            if (useHomography) {
              warp.data32F[2] /= s;
              warp.data32F[5] /= s;
              warp.data32F[6] *= s;
              warp.data32F[7] *= s;
            } else {
              warp.data32F[2] /= s;
              warp.data32F[5] /= s;
            }
          } else {
            ok = false;
          }
          break;
        } finally {
          S.safeDeleteCvObjects(gT, gI, mS);
        }
      }

      const mat3 = new Float64Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
      if (useHomography) {
        const h22 = warp.data32F[8] || 1;
        for (let k = 0; k < 9; k++) mat3[k] = warp.data32F[k] / h22;
      } else {
        mat3[0] = warp.data32F[0];
        mat3[1] = warp.data32F[1];
        mat3[2] = warp.data32F[2];
        mat3[3] = warp.data32F[3];
        mat3[4] = warp.data32F[4];
        mat3[5] = warp.data32F[5];
      }
      return { ok, cc: finalCc, mat3 };
    } finally {
      S.safeDeleteCvObjects(warp);
    }
  }

  function refineAlignmentPerRegion(
    grayCover,
    alignedClean,
    maskBin,
    dilatePx,
    blurSigma,
  ) {
    const S = window.AppShared;
    const w = grayCover.cols;
    const h = grayCover.rows;

    let grayAligned = null;
    let labels = null;
    let stats = null;
    let centroids = null;
    let adjustedCount = 0;

    try {
      grayAligned = new cv.Mat();
      cv.cvtColor(alignedClean, grayAligned, cv.COLOR_RGBA2GRAY);

      labels = new cv.Mat();
      stats = new cv.Mat();
      centroids = new cv.Mat();
      const numLabels = cv.connectedComponentsWithStats(
        maskBin,
        labels,
        stats,
        centroids,
      );

      const writeMargin = Math.max(
        10,
        dilatePx + Math.ceil(blurSigma * 3) + 4,
      );
      const ringRadius = Math.max(24, Math.min(40, dilatePx || 28));
      const pad = Math.max(56, writeMargin + 16);

      for (let r = 1; r < numLabels; r++) {
        const bx = stats.intPtr(r, cv.CC_STAT_LEFT)[0];
        const by = stats.intPtr(r, cv.CC_STAT_TOP)[0];
        const bw = stats.intPtr(r, cv.CC_STAT_WIDTH)[0];
        const bh = stats.intPtr(r, cv.CC_STAT_HEIGHT)[0];

        const x0 = Math.max(0, bx - pad);
        const y0 = Math.max(0, by - pad);
        const x1 = Math.min(w, bx + bw + pad);
        const y1 = Math.min(h, by + bh + pad);
        const rw = x1 - x0;
        const rh = y1 - y0;
        if (rw < 32 || rh < 32) continue;

        let regMask = null;
        let ringMask = null;
        let writeMask = null;
        let kRing = null;
        let kWrite = null;
        let cropCover = null;
        let cropAligned = null;
        let cropAlignedRgba = null;
        let cropWarped = null;
        let warp = null;

        try {
          regMask = new cv.Mat(rh, rw, cv.CV_8U);
          const labelsData = labels.data32S;
          const regData = regMask.data;
          for (let yy = 0; yy < rh; yy++) {
            const srcRow = (y0 + yy) * w + x0;
            const dstRow = yy * rw;
            for (let xx = 0; xx < rw; xx++) {
              regData[dstRow + xx] = labelsData[srcRow + xx] === r ? 255 : 0;
            }
          }

          kRing = cv.getStructuringElement(
            cv.MORPH_ELLIPSE,
            new cv.Size(ringRadius * 2 + 1, ringRadius * 2 + 1),
          );
          ringMask = new cv.Mat();
          cv.dilate(regMask, ringMask, kRing);
          const ringData = ringMask.data;
          const maskData = maskBin.data;
          let ringCount = 0;
          for (let yy = 0; yy < rh; yy++) {
            const srcRow = (y0 + yy) * w + x0;
            const dstRow = yy * rw;
            for (let xx = 0; xx < rw; xx++) {
              if (ringData[dstRow + xx] > 0 && maskData[srcRow + xx] === 0) {
                ringCount++;
              } else {
                ringData[dstRow + xx] = 0;
              }
            }
          }

          if (ringCount < 300) continue;

          const roiRect = new cv.Rect(x0, y0, rw, rh);
          cropCover = grayCover.roi(roiRect);
          cropAligned = grayAligned.roi(roiRect);

          warp = cv.matFromArray(2, 3, cv.CV_32F, [1, 0, 0, 0, 1, 0]);
          const crit = new cv.TermCriteria(
            cv.TermCriteria_EPS | cv.TermCriteria_COUNT,
            40,
            1e-4,
          );
          const cc = cv.findTransformECC(
            cropCover,
            cropAligned,
            warp,
            cv.MOTION_TRANSLATION,
            crit,
            ringMask,
            5,
          );

          const dx = warp.data32F[2];
          const dy = warp.data32F[5];
          const mag = Math.hypot(dx, dy);

          if (cc >= 0.9 && mag >= 0.25 && mag <= 4.0) {
            kWrite = cv.getStructuringElement(
              cv.MORPH_ELLIPSE,
              new cv.Size(writeMargin * 2 + 1, writeMargin * 2 + 1),
            );
            writeMask = new cv.Mat();
            cv.dilate(regMask, writeMask, kWrite);

            cropAlignedRgba = alignedClean.roi(roiRect);
            cropWarped = new cv.Mat();
            cv.warpAffine(
              cropAlignedRgba,
              cropWarped,
              warp,
              new cv.Size(rw, rh),
              cv.INTER_CUBIC | cv.WARP_INVERSE_MAP,
              cv.BORDER_REPLICATE,
            );
            cropWarped.copyTo(cropAlignedRgba, writeMask);
            adjustedCount++;
            S.log(
              `  Región ${r}: micro-ajuste local (Δx: ${(-dx).toFixed(2)} px, Δy: ${(-dy).toFixed(2)} px, corr: ${(cc * 100).toFixed(1)}%).`,
              "info",
              MODE,
            );
          }
        } catch (_) {
          // Ignorar regiones sin textura suficiente para converger
        } finally {
          S.safeDeleteCvObjects(
            regMask,
            ringMask,
            writeMask,
            kRing,
            kWrite,
            cropCover,
            cropAligned,
            cropAlignedRgba,
            cropWarped,
            warp,
          );
        }
      }

      return adjustedCount;
    } finally {
      S.safeDeleteCvObjects(grayAligned, labels, stats, centroids);
    }
  }

  // ────────────────────────────────────────────────────────────────────────────
  // AJUSTE DE COLOR (POR REGIÓN INDEPENDIENTE / ANILLO / GLOBAL + INTENSIDAD)
  // ────────────────────────────────────────────────────────────────────────────

  function runColorMethod(method, src, ref, mask) {
    if (method === "reinhard") return matchColorReinhard(src, ref, mask);
    if (method === "lut") return matchColorLut(src, ref, mask);
    return matchColorStats(src, ref, mask);
  }

  async function applyColorAdjustment({
    alignedClean,
    srcCover,
    maskBin,
    invMask,
    colorScope,
    method,
    dilatePx,
    blurSigma,
    strength,
  }) {
    const S = window.AppShared;
    if (colorScope === "none" || strength <= 0) {
      return alignedClean.clone();
    }

    S.log(
      `Aplicando ajuste de color (${colorScope === "perRegion" ? "Por Región Independiente" : colorScope === "ring" ? "Anillo Unificado" : "Global sin texto"} · ${method} · ${Math.round(strength * 100)}%)...`,
      "info",
      MODE,
    );
    await S.yieldToUI();

    let resultMat = alignedClean.clone();

    if (colorScope === "global") {
      const corrected = runColorMethod(method, alignedClean, srcCover, invMask);
      S.safeDeleteCvObjects(resultMat);
      resultMat = corrected;
    } else if (colorScope === "ring") {
      let ringMask = null;
      try {
        if (dilatePx > 0) {
          const kSize = dilatePx * 2 + 1;
          const kernel = cv.getStructuringElement(
            cv.MORPH_ELLIPSE,
            new cv.Size(kSize, kSize),
          );
          const dilated = new cv.Mat();
          cv.dilate(maskBin, dilated, kernel);
          ringMask = new cv.Mat();
          cv.bitwise_and(dilated, invMask, ringMask);
          S.safeDeleteCvObjects(kernel, dilated);

          const nz = cv.countNonZero(ringMask);
          if (nz < 100) {
            S.safeDeleteCvObjects(ringMask);
            ringMask = null;
            S.log(
              "Anillo de contexto insuficiente; usando portada sin texto como referencia.",
              "info",
              MODE,
            );
          } else {
            S.log(
              `Usando anillo unificado de ${nz.toLocaleString("es")} píxeles.`,
              "info",
              MODE,
            );
          }
        }
        const corrected = runColorMethod(
          method,
          alignedClean,
          srcCover,
          ringMask || invMask,
        );
        S.safeDeleteCvObjects(resultMat);
        resultMat = corrected;
      } finally {
        S.safeDeleteCvObjects(ringMask);
      }
    } else if (colorScope === "perRegion") {
      let labels = null;
      let stats = null;
      let centroids = null;
      let globalFallback = null;

      try {
        labels = new cv.Mat();
        stats = new cv.Mat();
        centroids = new cv.Mat();
        const numLabels = cv.connectedComponentsWithStats(
          maskBin,
          labels,
          stats,
          centroids,
        );
        const w = maskBin.cols;
        const h = maskBin.rows;
        const featherMargin = Math.max(6, Math.ceil(blurSigma * 3) + 4);
        const ringRad = Math.max(8, dilatePx);

        for (let r = 1; r < numLabels; r++) {
          const bx = stats.intPtr(r, cv.CC_STAT_LEFT)[0];
          const by = stats.intPtr(r, cv.CC_STAT_TOP)[0];
          const bw = stats.intPtr(r, cv.CC_STAT_WIDTH)[0];
          const bh = stats.intPtr(r, cv.CC_STAT_HEIGHT)[0];

          const pad = Math.max(ringRad, featherMargin) + 6;
          const x0 = Math.max(0, bx - pad);
          const y0 = Math.max(0, by - pad);
          const x1 = Math.min(w, bx + bw + pad);
          const y1 = Math.min(h, by + bh + pad);
          const rw = x1 - x0;
          const rh = y1 - y0;

          let regMask = null;
          let ringMask = null;
          let writeMask = null;
          let kRing = null;
          let kWrite = null;
          let cropSrc = null;
          let cropRef = null;
          let cropOut = null;
          let cropCorrected = null;

          try {
            regMask = new cv.Mat(rh, rw, cv.CV_8U);
            const labelsData = labels.data32S;
            const regData = regMask.data;
            for (let yy = 0; yy < rh; yy++) {
              const srcRow = (y0 + yy) * w + x0;
              const dstRow = yy * rw;
              for (let xx = 0; xx < rw; xx++) {
                regData[dstRow + xx] = labelsData[srcRow + xx] === r ? 255 : 0;
              }
            }

            kRing = cv.getStructuringElement(
              cv.MORPH_ELLIPSE,
              new cv.Size(ringRad * 2 + 1, ringRad * 2 + 1),
            );
            ringMask = new cv.Mat();
            cv.dilate(regMask, ringMask, kRing);
            const ringData = ringMask.data;
            const maskData = maskBin.data;
            let ringCount = 0;
            for (let yy = 0; yy < rh; yy++) {
              const srcRow = (y0 + yy) * w + x0;
              const dstRow = yy * rw;
              for (let xx = 0; xx < rw; xx++) {
                if (ringData[dstRow + xx] > 0 && maskData[srcRow + xx] === 0) {
                  ringCount++;
                } else {
                  ringData[dstRow + xx] = 0;
                }
              }
            }

            kWrite = cv.getStructuringElement(
              cv.MORPH_ELLIPSE,
              new cv.Size(featherMargin * 2 + 1, featherMargin * 2 + 1),
            );
            writeMask = new cv.Mat();
            cv.dilate(regMask, writeMask, kWrite);
            // No sobrescribir el interior de otras regiones distintas
            const wData = writeMask.data;
            const freshLabelsData = labels.data32S;
            for (let yy = 0; yy < rh; yy++) {
              const srcRow = (y0 + yy) * w + x0;
              const dstRow = yy * rw;
              for (let xx = 0; xx < rw; xx++) {
                const lbl = freshLabelsData[srcRow + xx];
                if (lbl > 0 && lbl !== r) {
                  wData[dstRow + xx] = 0;
                }
              }
            }

            const roi = new cv.Rect(x0, y0, rw, rh);
            cropSrc = alignedClean.roi(roi);
            cropRef = srcCover.roi(roi);
            cropOut = resultMat.roi(roi);

            if (ringCount >= 80) {
              cropCorrected = runColorMethod(method, cropSrc, cropRef, ringMask);
              cropCorrected.copyTo(cropOut, writeMask);
            } else {
              if (!globalFallback) {
                globalFallback = runColorMethod(
                  method,
                  alignedClean,
                  srcCover,
                  invMask,
                );
              }
              const cropFb = globalFallback.roi(roi);
              cropFb.copyTo(cropOut, writeMask);
              cropFb.delete();
            }
          } finally {
            S.safeDeleteCvObjects(
              regMask,
              ringMask,
              writeMask,
              kRing,
              kWrite,
              cropSrc,
              cropRef,
              cropOut,
              cropCorrected,
            );
          }
        }

        S.log(
          `Ajuste de color local aplicado independientemente a ${Math.max(0, numLabels - 1)} región(es).`,
          "info",
          MODE,
        );
      } finally {
        S.safeDeleteCvObjects(labels, stats, centroids, globalFallback);
      }
    }

    if (strength < 0.999) {
      const blended = new cv.Mat();
      cv.addWeighted(
        resultMat,
        strength,
        alignedClean,
        1 - strength,
        0,
        blended,
      );
      S.safeDeleteCvObjects(resultMat);
      resultMat = blended;
    }

    return resultMat;
  }

  // ────────────────────────────────────────────────────────────────────────────
  // FUSIÓN MULTIBANDA (PIRÁMIDE LAPLACIANA ACOTADA A ZONA SEGURA)
  // ────────────────────────────────────────────────────────────────────────────

  function blendMultiband(srcCover, colorMatchedClean, maskBin, blurredMask, blurSigma) {
    const S = window.AppShared;
    const w = srcCover.cols;
    const h = srcCover.rows;
    const levels = 4;
    const mult = 1 << levels;
    const pw = (mult - (w % mult)) % mult;
    const ph = (mult - (h % mult)) % mult;

    const toFree = [];
    const track = (m) => {
      if (m) toFree.push(m);
      return m;
    };

    try {
      const covRgb = track(new cv.Mat());
      const clnRgb = track(new cv.Mat());
      cv.cvtColor(srcCover, covRgb, cv.COLOR_RGBA2RGB);
      cv.cvtColor(colorMatchedClean, clnRgb, cv.COLOR_RGBA2RGB);

      const covF = track(new cv.Mat());
      const clnF = track(new cv.Mat());
      const mskF = track(new cv.Mat());
      covRgb.convertTo(covF, cv.CV_32FC3);
      clnRgb.convertTo(clnF, cv.CV_32FC3);
      blurredMask.convertTo(mskF, cv.CV_32FC1, 1.0 / 255.0);

      const padA = track(new cv.Mat());
      const padB = track(new cv.Mat());
      const padM = track(new cv.Mat());
      cv.copyMakeBorder(covF, padA, 0, ph, 0, pw, cv.BORDER_REFLECT);
      cv.copyMakeBorder(clnF, padB, 0, ph, 0, pw, cv.BORDER_REFLECT);
      cv.copyMakeBorder(mskF, padM, 0, ph, 0, pw, cv.BORDER_REFLECT);

      const gA = [padA];
      const gB = [padB];
      const gM = [padM];
      for (let i = 0; i < levels; i++) {
        const dA = track(new cv.Mat());
        const dB = track(new cv.Mat());
        const dM = track(new cv.Mat());
        cv.pyrDown(gA[i], dA);
        cv.pyrDown(gB[i], dB);
        cv.pyrDown(gM[i], dM);
        gA.push(dA);
        gB.push(dB);
        gM.push(dM);
      }

      const lA = [gA[levels]];
      const lB = [gB[levels]];
      for (let i = levels; i > 0; i--) {
        const upA = track(new cv.Mat());
        const upB = track(new cv.Mat());
        const sizePrev = new cv.Size(gA[i - 1].cols, gA[i - 1].rows);
        cv.pyrUp(gA[i], upA, sizePrev);
        cv.pyrUp(gB[i], upB, sizePrev);

        const diffA = track(new cv.Mat());
        const diffB = track(new cv.Mat());
        cv.subtract(gA[i - 1], upA, diffA);
        cv.subtract(gB[i - 1], upB, diffB);
        lA.push(diffA);
        lB.push(diffB);
      }

      const blendedLevels = [];
      for (let idx = 0; idx <= levels; idx++) {
        const la = lA[idx];
        const lb = lB[idx];
        const gm = gM[levels - idx];
        const outLvl = track(new cv.Mat(la.rows, la.cols, cv.CV_32FC3));
        const aD = la.data32F;
        const bD = lb.data32F;
        const mD = gm.data32F;
        const oD = outLvl.data32F;
        const nPx = la.rows * la.cols;
        for (let p = 0, c = 0; p < nPx; p++, c += 3) {
          const m = Math.max(0, Math.min(1, mD[p]));
          const inv = 1 - m;
          oD[c] = aD[c] * inv + bD[c] * m;
          oD[c + 1] = aD[c + 1] * inv + bD[c + 1] * m;
          oD[c + 2] = aD[c + 2] * inv + bD[c + 2] * m;
        }
        blendedLevels.push(outLvl);
      }

      let cur = blendedLevels[0];
      for (let idx = 1; idx < blendedLevels.length; idx++) {
        const up = track(new cv.Mat());
        const target = blendedLevels[idx];
        cv.pyrUp(cur, up, new cv.Size(target.cols, target.rows));
        const sum = track(new cv.Mat());
        cv.add(up, target, sum);
        cur = sum;
      }

      // Acotar estrictamente al área de máscara + margen suave para garantizar 0 píxeles alterados fuera
      const safePad = Math.max(10, Math.ceil(blurSigma * 3) + 12);
      const kSafe = track(
        cv.getStructuringElement(
          cv.MORPH_ELLIPSE,
          new cv.Size(safePad * 2 + 1, safePad * 2 + 1),
        ),
      );
      const safeDil = track(new cv.Mat());
      cv.dilate(maskBin, safeDil, kSafe);
      const safeMask = track(new cv.Mat());
      cv.GaussianBlur(safeDil, safeMask, new cv.Size(0, 0), 4, 4);

      const coverData = srcCover.data;
      const curData = cur.data32F;
      const curCols = cur.cols;
      const safeData = safeMask.data;
      const resultData = new Uint8ClampedArray(coverData.length);

      for (let y = 0; y < h; y++) {
        const dstRow = y * w;
        const srcRow = y * curCols;
        for (let x = 0; x < w; x++) {
          const p = dstRow + x;
          const rgbaIdx = p * 4;
          const gate = safeData[p] / 255.0;
          if (gate === 0) {
            resultData[rgbaIdx] = coverData[rgbaIdx];
            resultData[rgbaIdx + 1] = coverData[rgbaIdx + 1];
            resultData[rgbaIdx + 2] = coverData[rgbaIdx + 2];
            resultData[rgbaIdx + 3] = 255;
          } else {
            const cIdx = (srcRow + x) * 3;
            const r = Math.max(0, Math.min(255, curData[cIdx]));
            const g = Math.max(0, Math.min(255, curData[cIdx + 1]));
            const b = Math.max(0, Math.min(255, curData[cIdx + 2]));
            resultData[rgbaIdx] = coverData[rgbaIdx] * (1 - gate) + r * gate;
            resultData[rgbaIdx + 1] =
              coverData[rgbaIdx + 1] * (1 - gate) + g * gate;
            resultData[rgbaIdx + 2] =
              coverData[rgbaIdx + 2] * (1 - gate) + b * gate;
            resultData[rgbaIdx + 3] = 255;
          }
        }
      }

      return resultData;
    } finally {
      S.safeDeleteCvObjects(...toFree);
    }
  }

  // ────────────────────────────────────────────────────────────────────────────
  // GENERACIÓN DE MAPA DE DIFERENCIAS Y BARRA DE DIAGNÓSTICO
  // ────────────────────────────────────────────────────────────────────────────

  function buildDifferenceCanvas(coverData, resultData, w, h) {
    const diffData = new Uint8ClampedArray(coverData.length);
    let modifiedPx = 0;
    for (let i = 0; i < coverData.length; i += 4) {
      const dr = Math.abs(coverData[i] - resultData[i]);
      const dg = Math.abs(coverData[i + 1] - resultData[i + 1]);
      const db = Math.abs(coverData[i + 2] - resultData[i + 2]);
      const maxD = Math.max(dr, dg, db);
      if (maxD > 0) modifiedPx++;
      diffData[i] = Math.min(255, dr * 4);
      diffData[i + 1] = Math.min(255, dg * 4);
      diffData[i + 2] = Math.min(255, db * 4);
      diffData[i + 3] = 255;
    }
    const diffCanvas = document.createElement("canvas");
    diffCanvas.width = w;
    diffCanvas.height = h;
    diffCanvas.getContext("2d").putImageData(new ImageData(diffData, w, h), 0, 0);
    return { diffCanvas, modifiedPercent: ((modifiedPx / (w * h)) * 100).toFixed(1) };
  }

  function renderStatsBar({
    w,
    h,
    metrics,
    regionsCount,
    modifiedPercent,
    elapsedMs,
  }) {
    const bar = document.getElementById("cleanerStatsBar");
    if (!bar) return;
    bar.replaceChildren();

    const addPill = (label, value, extraClass = "") => {
      const span = document.createElement("span");
      span.className = `cleanerStatPill ${extraClass}`.trim();
      span.appendChild(document.createTextNode(`${label} `));
      const strong = document.createElement("strong");
      strong.textContent = value;
      span.appendChild(strong);
      bar.appendChild(span);
    };

    addPill("Resolución:", `${w}×${h} px`);
    addPill("Alineación:", metrics.alignLabel, "cleanerStatPillAccent");
    if (metrics.eccScore !== null) {
      addPill(
        "Correlación ECC:",
        `${(metrics.eccScore * 100).toFixed(2)}%`,
        "cleanerStatPillSuccess",
      );
    } else if (metrics.inliers !== null) {
      addPill("Inliers ORB:", `${metrics.inliers}`);
    }
    if (
      Math.abs(metrics.shiftX) >= 0.05 ||
      Math.abs(metrics.shiftY) >= 0.05
    ) {
      const dx = `${metrics.shiftX >= 0 ? "+" : ""}${metrics.shiftX.toFixed(1)}`;
      const dy = `${metrics.shiftY >= 0 ? "+" : ""}${metrics.shiftY.toFixed(1)}`;
      addPill("Desfase:", `X ${dx} · Y ${dy} px`);
    }
    addPill("Zonas limpiadas:", `${regionsCount} (${modifiedPercent}%)`);
    addPill("Tiempo:", `${(elapsedMs / 1000).toFixed(2)} s`);

    bar.hidden = false;
  }

  function canvasToPngObjectUrl(canvas) {
    return new Promise((resolve) => {
      canvas.toBlob((blob) => {
        if (blob) {
          resolve(URL.createObjectURL(blob));
        } else {
          resolve(canvas.toDataURL("image/png"));
        }
      }, "image/png");
    });
  }

  // ────────────────────────────────────────────────────────────────────────────
  // PIPELINE PRINCIPAL (OPENCV.JS + WAIFU2X)
  // ────────────────────────────────────────────────────────────────────────────

  async function processImages() {
    const S = window.AppShared;
    if (!S.isOpenCvReady()) {
      alert("Cargando motor OpenCV.js, por favor espera unos segundos.");
      return;
    }
    if (!(imgOriginal && imgClean && imgMask)) return;

    const tStart = performance.now();
    const btnProcess = document.getElementById("btnProcess");
    if (btnProcess) btnProcess.disabled = true;
    S.setBusy(true);

    S.clearLog(MODE);
    S.log("Iniciando procesamiento de limpieza...", "info", MODE);
    await S.yieldToUI();

    const alignMode =
      document.getElementById("paramAlignMode")?.value || "autoEcc";
    const enableLocalRefine =
      document.getElementById("paramLocalRefine")?.checked ?? false;
    const offsetX =
      parseFloat(document.getElementById("paramOffsetX")?.value || "0") || 0;
    const offsetY =
      parseFloat(document.getElementById("paramOffsetY")?.value || "0") || 0;

    const colorScope =
      document.getElementById("paramColorScope")?.value || "perRegion";
    const method = document.getElementById("paramMethod")?.value || "stats";
    const dilatePx = parseInt(
      document.getElementById("paramDilate")?.value || "20",
      10,
    );
    const colorStrength =
      (parseInt(
        document.getElementById("paramColorStrength")?.value || "100",
        10,
      ) || 0) / 100;

    const maskExpandPx = parseInt(
      document.getElementById("paramMaskExpand")?.value || "0",
      10,
    );
    const blurSigma = parseFloat(
      document.getElementById("paramBlur")?.value || "4",
    );
    const blendMode =
      document.getElementById("paramBlendMode")?.value || "gaussian";

    const useWaifu2x =
      document.getElementById("paramWaifu2x")?.checked ?? false;
    const waifu2xScale =
      document.getElementById("paramWaifu2xScale")?.value || "auto";
    const waifu2xNoise =
      document.getElementById("paramWaifu2xNoise")?.value || "2";
    const waifu2xModel =
      document.getElementById("paramWaifu2xModel")?.value || "swin_unet_art";

    let srcCover = null;
    let srcClean = null;
    let srcMask = null;
    let grayCover = null;
    let maskGray = null;
    let maskBin = null;
    let invMask = null;
    let alignedClean = null;
    let colorMatchedClean = null;
    let blurredMask = null;
    let compLabels = null;
    let compStats = null;
    let compCentroids = null;

    try {
      let effectiveScale = null;
      if (useWaifu2x && typeof Waifu2xEngine !== "undefined") {
        let candidateScale = waifu2xScale;
        if (waifu2xScale === "auto") {
          const ratioW =
            imgOriginal.naturalWidth / Math.max(1, imgClean.naturalWidth);
          const ratioH =
            imgOriginal.naturalHeight / Math.max(1, imgClean.naturalHeight);
          const ratio = Math.max(ratioW, ratioH);
          if (ratio <= 1.05) {
            candidateScale = "1x";
          } else if (ratio <= 2.05) {
            candidateScale = "2x";
          } else {
            candidateScale = "4x";
          }
          S.log(
            `Escala automática seleccionada: ${candidateScale} (limpia ${imgClean.naturalWidth}×${imgClean.naturalHeight} → portada ${imgOriginal.naturalWidth}×${imgOriginal.naturalHeight})`,
            "info",
            MODE,
          );
        } else if (waifu2xScale === "none") {
          candidateScale = "1x";
        }

        if (candidateScale === "1x" && waifu2xNoise === "none") {
          S.log(
            "Waifu2x omitido: escala 1x sin reducción de ruido no modifica la imagen.",
            "info",
            MODE,
          );
        } else {
          effectiveScale = candidateScale;
        }
      }

      S.log(
        "Cargando imágenes y máscara en memoria WebAssembly...",
        "info",
        MODE,
      );
      await S.yieldToUI();

      srcCover = cv.imread(imgOriginal);
      srcMask = cv.imread(imgMask);

      grayCover = new cv.Mat();
      cv.cvtColor(srcCover, grayCover, cv.COLOR_RGBA2GRAY);

      const w = srcCover.cols;
      const h = srcCover.rows;
      const dsize = new cv.Size(w, h);
      maskGray = new cv.Mat();

      if (srcMask.channels() === 4) {
        const channels = new cv.MatVector();
        cv.split(srcMask, channels);
        const alphaChan = channels.get(3);
        const meanVal = cv.mean(alphaChan)[0];
        if (meanVal > 250) {
          cv.cvtColor(srcMask, maskGray, cv.COLOR_RGBA2GRAY);
        } else {
          maskGray = alphaChan.clone();
        }
        for (let i = 0; i < channels.size(); i++) {
          S.safeDeleteCvObjects(channels.get(i));
        }
        channels.delete();
      } else if (srcMask.channels() === 3) {
        cv.cvtColor(srcMask, maskGray, cv.COLOR_RGB2GRAY);
      } else {
        maskGray = srcMask.clone();
      }

      if (maskGray.cols !== w || maskGray.rows !== h) {
        const resizedMask = new cv.Mat();
        cv.resize(maskGray, resizedMask, dsize, 0, 0, cv.INTER_LINEAR);
        maskGray.delete();
        maskGray = resizedMask;
      }

      // Expansión / contracción morfológica de máscara
      if (maskExpandPx !== 0) {
        const rad = Math.abs(maskExpandPx);
        const kExp = cv.getStructuringElement(
          cv.MORPH_ELLIPSE,
          new cv.Size(rad * 2 + 1, rad * 2 + 1),
        );
        const morphed = new cv.Mat();
        if (maskExpandPx > 0) {
          cv.dilate(maskGray, morphed, kExp);
        } else {
          cv.erode(maskGray, morphed, kExp);
        }
        kExp.delete();
        maskGray.delete();
        maskGray = morphed;
        S.log(
          `Máscara ${maskExpandPx > 0 ? "expandida" : "contraída"} en ${Math.abs(maskExpandPx)} px.`,
          "info",
          MODE,
        );
      }

      maskBin = new cv.Mat();
      invMask = new cv.Mat();
      cv.threshold(maskGray, maskBin, 127, 255, cv.THRESH_BINARY);
      cv.threshold(maskGray, invMask, 127, 255, cv.THRESH_BINARY_INV);

      compLabels = new cv.Mat();
      compStats = new cv.Mat();
      compCentroids = new cv.Mat();
      const regionsCount = Math.max(
        0,
        cv.connectedComponentsWithStats(
          maskBin,
          compLabels,
          compStats,
          compCentroids,
        ) - 1,
      );

      let metrics;
      const canUseMaskRoi =
        Boolean(effectiveScale) &&
        colorScope !== "global" &&
        regionsCount > 0;

      const onWaifuProgress = (_percent, statusMsg, isTileProgress) => {
        if (isTileProgress) {
          S.logProgress(`[Waifu2x] ${statusMsg}`, MODE);
        } else {
          S.log(`[Waifu2x] ${statusMsg}`, "info", MODE);
        }
      };

      if (canUseMaskRoi) {
        // 1A. Alineación previa sobre la imagen limpia original para proyectar ROI exacto
        srcClean = cv.imread(imgClean);
        const alignOut = await alignCleanImage({
          srcCover,
          srcClean,
          grayCover,
          invMask,
          maskBin,
          alignMode,
          enableLocalRefine: false,
          offsetX,
          offsetY,
          dilatePx,
          blurSigma,
          skipFinalWarp: true,
        });
        metrics = alignOut.metrics;

        const roiPad = Math.max(
          24,
          dilatePx +
            Math.ceil(blurSigma * 3) +
            (blendMode === "multiband" ? 36 : 16) +
            24,
        );
        const roiMask = buildCleanRoiMask(
          maskBin,
          w,
          h,
          imgClean.naturalWidth,
          imgClean.naturalHeight,
          alignOut.totalInvMat3,
          roiPad,
        );

        S.log(
          `Ejecutando Waifu2x optimizado por ROI en la imagen limpia (Modelo: ${waifu2xModel}, Ruido: ${waifu2xNoise}, Escala: ${effectiveScale})...`,
          "info",
          MODE,
        );
        await S.yieldToUI();

        try {
          const waifuCanvas = await Waifu2xEngine.processImage(
            imgClean,
            {
              model: waifu2xModel,
              noise: waifu2xNoise,
              scale: effectiveScale,
              roiMask,
            },
            onWaifuProgress,
          );
          S.log(
            `Waifu2x finalizado correctamente (${waifuCanvas.width}×${waifuCanvas.height}px).`,
            "success",
            MODE,
          );
          await S.yieldToUI();
          S.safeDeleteCvObjects(srcClean);
          srcClean = cv.imread(waifuCanvas);
        } catch (e) {
          const errMsg =
            e && (e.message || e.stack) ? e.message || e.stack : String(e);
          S.log(`Error al ejecutar Waifu2x: ${errMsg}`, "error", MODE);
          S.log(
            "[!] Continuando proceso con la imagen limpia original...",
            "info",
            MODE,
          );
        }

        // Resampleo único final con la misma matriz exacta
        alignedClean = warpWithTotalInvMat(
          srcClean,
          w,
          h,
          alignOut.totalInvMat3,
        );

        if (enableLocalRefine && alignMode !== "direct") {
          S.log(
            "Etapa 3: refinamiento local por región independiente...",
            "info",
            MODE,
          );
          await S.yieldToUI();
          metrics.localRegionsAdjusted = refineAlignmentPerRegion(
            grayCover,
            alignedClean,
            maskBin,
            dilatePx,
            blurSigma,
          );
        }
      } else {
        // 1B. Flujo completo (sin Waifu2x o con colorScope === "global")
        let cleanInputForCv = imgClean;
        if (effectiveScale) {
          S.log(
            `Ejecutando Waifu2x en la imagen limpia (Modelo: ${waifu2xModel}, Ruido: ${waifu2xNoise}, Escala: ${effectiveScale})...`,
            "info",
            MODE,
          );
          await S.yieldToUI();
          try {
            cleanInputForCv = await Waifu2xEngine.processImage(
              imgClean,
              {
                model: waifu2xModel,
                noise: waifu2xNoise,
                scale: effectiveScale,
              },
              onWaifuProgress,
            );
            S.log(
              `Waifu2x finalizado correctamente (${cleanInputForCv.width}×${cleanInputForCv.height}px).`,
              "success",
              MODE,
            );
            await S.yieldToUI();
          } catch (e) {
            const errMsg =
              e && (e.message || e.stack) ? e.message || e.stack : String(e);
            S.log(`Error al ejecutar Waifu2x: ${errMsg}`, "error", MODE);
            S.log(
              "[!] Continuando proceso con la imagen limpia original...",
              "info",
              MODE,
            );
            cleanInputForCv = imgClean;
          }
        }

        srcClean = cv.imread(cleanInputForCv);
        const alignOut = await alignCleanImage({
          srcCover,
          srcClean,
          grayCover,
          invMask,
          maskBin,
          alignMode,
          enableLocalRefine,
          offsetX,
          offsetY,
          dilatePx,
          blurSigma,
        });
        alignedClean = alignOut.alignedClean;
        metrics = alignOut.metrics;
      }

      // 2. Ajuste de color
      colorMatchedClean = await applyColorAdjustment({
        alignedClean,
        srcCover,
        maskBin,
        invMask,
        colorScope,
        method,
        dilatePx,
        blurSigma,
        strength: colorStrength,
      });

      // 3. Difuminado del borde y fusión final
      S.log(
        `Fusionando imágenes (${blendMode === "multiband" ? "Multibanda Pirámide Laplaciana" : "Difuminado Gaussiano"}, Blur: ${blurSigma} px)...`,
        "info",
        MODE,
      );
      await S.yieldToUI();

      blurredMask = new cv.Mat();
      if (blurSigma > 0) {
        cv.GaussianBlur(
          maskGray,
          blurredMask,
          new cv.Size(0, 0),
          blurSigma,
          blurSigma,
        );
      } else {
        blurredMask = maskGray.clone();
      }

      let resultData = null;

      if (blendMode === "multiband") {
        resultData = blendMultiband(
          srcCover,
          colorMatchedClean,
          maskBin,
          blurredMask,
          blurSigma,
        );
      } else {
        const coverData = srcCover.data;
        const cleanData = colorMatchedClean.data;
        const maskData = blurredMask.data;
        resultData = new Uint8ClampedArray(coverData.length);
        for (let i = 0; i < coverData.length; i += 4) {
          const mv = maskData[i >> 2];
          if (mv === 0) {
            resultData[i] = coverData[i];
            resultData[i + 1] = coverData[i + 1];
            resultData[i + 2] = coverData[i + 2];
            resultData[i + 3] = 255;
          } else if (mv === 255) {
            resultData[i] = cleanData[i];
            resultData[i + 1] = cleanData[i + 1];
            resultData[i + 2] = cleanData[i + 2];
            resultData[i + 3] = 255;
          } else {
            const m = mv / 255.0;
            const inv = 1 - m;
            resultData[i] = coverData[i] * inv + cleanData[i] * m;
            resultData[i + 1] = coverData[i + 1] * inv + cleanData[i + 1] * m;
            resultData[i + 2] = coverData[i + 2] * inv + cleanData[i + 2] * m;
            resultData[i + 3] = 255;
          }
        }
      }

      const finalCanvas = document.createElement("canvas");
      finalCanvas.width = w;
      finalCanvas.height = h;
      finalCanvas
        .getContext("2d")
        .putImageData(new ImageData(resultData, w, h), 0, 0);

      // Re-leer srcCover.data tras todas las asignaciones WASM (evita buffer detached si el heap creció)
      const freshCoverData = srcCover.data;
      const { diffCanvas, modifiedPercent } = buildDifferenceCanvas(
        freshCoverData,
        resultData,
        w,
        h,
      );

      const prevResultUrl = latestResultObjectUrl;
      const prevDiffUrl = latestDiffObjectUrl;

      latestResultObjectUrl = await canvasToPngObjectUrl(finalCanvas);
      latestDiffObjectUrl = await canvasToPngObjectUrl(diffCanvas);
      latestResultCanvas = finalCanvas;

      const elapsedMs = Math.round(performance.now() - tStart);
      hasResult = true;
      syncResultVisibility();
      renderStatsBar({
        w,
        h,
        metrics,
        regionsCount,
        modifiedPercent,
        elapsedMs,
      });

      S.log(
        `¡Procesamiento finalizado en ${(elapsedMs / 1000).toFixed(2)} s! (${regionsCount} zonas, ${modifiedPercent}% píxeles modificados).`,
        "success",
        MODE,
      );

      if (resultViewer) {
        resultViewer.setDiffImage(latestDiffObjectUrl);
        await resultViewer.setImages(imgOriginal.src, latestResultObjectUrl, {
          fallbackW: imgOriginal.naturalWidth,
          fallbackH: imgOriginal.naturalHeight,
        });
      }

      if (prevResultUrl && prevResultUrl.startsWith("blob:")) {
        setTimeout(() => URL.revokeObjectURL(prevResultUrl), 1000);
      }
      if (prevDiffUrl && prevDiffUrl.startsWith("blob:")) {
        setTimeout(() => URL.revokeObjectURL(prevDiffUrl), 1000);
      }
    } catch (err) {
      const errMsg = err && err.message ? err.message : String(err);
      S.log(`Error: ${errMsg}`, "error", MODE);
      alert(`Error al procesar: ${errMsg}`);
      console.error(err);
    } finally {
      S.safeDeleteCvObjects(
        srcCover,
        srcClean,
        srcMask,
        grayCover,
        maskGray,
        maskBin,
        invMask,
        alignedClean,
        colorMatchedClean,
        blurredMask,
        compLabels,
        compStats,
        compCentroids,
      );
      S.setBusy(false);
      checkReadyToProcess();
    }
  }

  // ────────────────────────────────────────────────────────────────────────────
  // ALGORITMOS DE AJUSTE DE COLOR (RGB STATS, LAB REINHARD, LUT)
  // ────────────────────────────────────────────────────────────────────────────

  function matchColorStats(src, ref, mask) {
    const S = window.AppShared;
    const meanSrc = new cv.Mat();
    const stddevSrc = new cv.Mat();
    const meanRef = new cv.Mat();
    const stddevRef = new cv.Mat();
    const activeMask = mask || new cv.Mat();
    const srcChannels = new cv.MatVector();
    const result = new cv.Mat();

    try {
      cv.meanStdDev(src, meanSrc, stddevSrc, activeMask);
      cv.meanStdDev(ref, meanRef, stddevRef, activeMask);

      cv.split(src, srcChannels);

      for (let c = 0; c < 3; c++) {
        const s_mean = meanSrc.data64F[c];
        const s_std = stddevSrc.data64F[c] + 1e-6;
        const r_mean = meanRef.data64F[c];
        const r_std = stddevRef.data64F[c] + 1e-6;

        const ch = srcChannels.get(c);
        const scale = r_std / s_std;
        const shift = -s_mean * scale + r_mean;

        const correctedCh = new cv.Mat();
        ch.convertTo(correctedCh, -1, scale, shift);
        srcChannels.set(c, correctedCh);

        S.safeDeleteCvObjects(ch, correctedCh);
      }

      cv.merge(srcChannels, result);
      return result;
    } finally {
      S.safeDeleteCvObjects(meanSrc, stddevSrc, meanRef, stddevRef);
      if (!mask && activeMask) S.safeDeleteCvObjects(activeMask);
      for (let i = 0; i < srcChannels.size(); i++) {
        S.safeDeleteCvObjects(srcChannels.get(i));
      }
      srcChannels.delete();
    }
  }

  function matchColorReinhard(src, ref, mask) {
    const S = window.AppShared;
    const srcRGB = new cv.Mat();
    const refRGB = new cv.Mat();
    const srcLab = new cv.Mat();
    const refLab = new cv.Mat();
    const meanSrc = new cv.Mat();
    const stddevSrc = new cv.Mat();
    const meanRef = new cv.Mat();
    const stddevRef = new cv.Mat();
    const activeMask = mask || new cv.Mat();
    const labChannels = new cv.MatVector();
    const correctedLab = new cv.Mat();
    const correctedRGB = new cv.Mat();
    const srcChannels = new cv.MatVector();
    const rgbChannels = new cv.MatVector();
    const result = new cv.Mat();

    try {
      cv.cvtColor(src, srcRGB, cv.COLOR_RGBA2RGB);
      cv.cvtColor(ref, refRGB, cv.COLOR_RGBA2RGB);

      cv.cvtColor(srcRGB, srcLab, cv.COLOR_RGB2Lab);
      cv.cvtColor(refRGB, refLab, cv.COLOR_RGB2Lab);

      cv.meanStdDev(srcLab, meanSrc, stddevSrc, activeMask);
      cv.meanStdDev(refLab, meanRef, stddevRef, activeMask);

      cv.split(srcLab, labChannels);

      for (let c = 0; c < 3; c++) {
        const s_mean = meanSrc.data64F[c];
        const s_std = stddevSrc.data64F[c] + 1e-6;
        const r_mean = meanRef.data64F[c];
        const r_std = stddevRef.data64F[c] + 1e-6;

        const ch = labChannels.get(c);
        const scale = r_std / s_std;
        const shift = -s_mean * scale + r_mean;

        const correctedCh = new cv.Mat();
        ch.convertTo(correctedCh, -1, scale, shift);
        labChannels.set(c, correctedCh);

        S.safeDeleteCvObjects(ch, correctedCh);
      }

      cv.merge(labChannels, correctedLab);
      cv.cvtColor(correctedLab, correctedRGB, cv.COLOR_Lab2RGB);

      cv.split(src, srcChannels);
      const alpha = srcChannels.get(3);

      cv.split(correctedRGB, rgbChannels);
      rgbChannels.push_back(alpha);

      cv.merge(rgbChannels, result);
      S.safeDeleteCvObjects(alpha);
      return result;
    } finally {
      S.safeDeleteCvObjects(
        srcRGB,
        refRGB,
        srcLab,
        refLab,
        meanSrc,
        stddevSrc,
        meanRef,
        stddevRef,
        correctedLab,
        correctedRGB,
      );
      if (!mask && activeMask) S.safeDeleteCvObjects(activeMask);
      for (let i = 0; i < labChannels.size(); i++) {
        S.safeDeleteCvObjects(labChannels.get(i));
      }
      labChannels.delete();
      for (let i = 0; i < rgbChannels.size(); i++) {
        S.safeDeleteCvObjects(rgbChannels.get(i));
      }
      rgbChannels.delete();
      for (let i = 0; i < srcChannels.size(); i++) {
        S.safeDeleteCvObjects(srcChannels.get(i));
      }
      srcChannels.delete();
    }
  }

  function matchColorLut(src, ref, mask) {
    const S = window.AppShared;
    const srcChannels = new cv.MatVector();
    const refChannels = new cv.MatVector();
    const activeMask = mask || new cv.Mat();
    const result = new cv.Mat();

    try {
      cv.split(src, srcChannels);
      cv.split(ref, refChannels);

      for (let c = 0; c < 3; c++) {
        const sCh = srcChannels.get(c);
        const rCh = refChannels.get(c);

        const sHist = new cv.Mat();
        const rHist = new cv.Mat();

        const sVec = new cv.MatVector();
        sVec.push_back(sCh);
        const rVec = new cv.MatVector();
        rVec.push_back(rCh);

        cv.calcHist(sVec, [0], activeMask, sHist, [256], [0, 256]);
        cv.calcHist(rVec, [0], activeMask, rHist, [256], [0, 256]);

        const sCdf = new Float64Array(256);
        const rCdf = new Float64Array(256);
        let sSum = 0;
        let rSum = 0;
        for (let i = 0; i < 256; i++) {
          sSum += sHist.data32F[i];
          sCdf[i] = sSum;
          rSum += rHist.data32F[i];
          rCdf[i] = rSum;
        }

        const sMax = sCdf[255] + 1e-6;
        const rMax = rCdf[255] + 1e-6;
        for (let i = 0; i < 256; i++) {
          sCdf[i] /= sMax;
          rCdf[i] /= rMax;
        }

        const lut = new cv.Mat(1, 256, cv.CV_8U);
        let j = 0;
        for (let i = 0; i < 256; i++) {
          while (j < 255 && rCdf[j] < sCdf[i]) {
            j++;
          }
          lut.data[i] = j;
        }

        const correctedCh = new cv.Mat();
        cv.LUT(sCh, lut, correctedCh);
        srcChannels.set(c, correctedCh);

        S.safeDeleteCvObjects(
          sHist,
          rHist,
          sVec,
          rVec,
          lut,
          sCh,
          rCh,
          correctedCh,
        );
      }

      cv.merge(srcChannels, result);
      return result;
    } finally {
      if (!mask && activeMask) S.safeDeleteCvObjects(activeMask);
      for (let i = 0; i < srcChannels.size(); i++) {
        S.safeDeleteCvObjects(srcChannels.get(i));
      }
      srcChannels.delete();
      for (let i = 0; i < refChannels.size(); i++) {
        S.safeDeleteCvObjects(refChannels.get(i));
      }
      refChannels.delete();
    }
  }

  window.addEventListener("DOMContentLoaded", init);

  return {
    processImages,
  };
})();
