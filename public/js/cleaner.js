/**
 * ==============================================================================
 * Limpiador de Portadas (js/cleaner.js)
 * ==============================================================================
 * Gestiona las 3 zonas de carga (Original, Limpia, Máscara), el editor modal
 * interactivo de máscara, el pipeline de alineación por homografía (ORB + RANSAC),
 * ajuste de color (Stats, Reinhard Lab, LUT), fusión y exportación PNG via UPNG.
 * ==============================================================================
 */

window.CleanerTool = (function () {
  "use strict";

  const MODE = "cleaner";
  const MAX_UNDO_STATES = 25;

  let imgOriginal = null;
  let imgClean = null;
  let imgMask = null;
  let hasResult = false;
  let resultViewer = null;
  let latestResultCanvas = null;

  const PREVIEW_ALT_BY_DROPZONE = {
    dzCover: "Vista previa de portada original",
    dzClean: "Vista previa de imagen limpia",
    dzMask: "Vista previa de máscara",
  };

  // Editor de Máscara
  let bgCanvas = null;
  let paintCanvas = null;
  let ctxPaint = null;
  let isDrawing = false;
  let lastX = 0;
  let lastY = 0;
  let currentTool = "brush";
  let brushSize = 20;
  let undoStack = [];

  let editorScale = 1;
  let editorPanX = 0;
  let editorPanY = 0;
  let editorIsPanning = false;
  let editorStartX = 0;
  let editorStartY = 0;
  let editorDisplayW = 0;
  let editorDisplayH = 0;
  let spacePressed = false;

  function init() {
    const S = window.AppShared;

    setupDropzones();
    setupParameters();
    setupMaskEditor();
    setupKeyboardShortcuts();

    resultViewer = S.createCompareViewer({
      viewerEl: document.getElementById("cleanerCompareViewer"),
      panZoomEl: document.getElementById("cleanerViewerPanZoom"),
      handleEl: document.getElementById("cleanerCompareHandle"),
      imgBeforeEl: document.getElementById("cleanerImgBefore"),
      imgAfterEl: document.getElementById("cleanerImgAfter"),
      resetBtnEl: document.getElementById("btnResetView"),
    });

    const btnDownload = document.getElementById("btnDownloadCleaner");
    if (btnDownload) {
      btnDownload.addEventListener("click", () => {
        if (latestResultCanvas) {
          downloadCanvasAsOptimizedPng(
            latestResultCanvas,
            "portada_limpia_restaurada.png",
          );
        }
      });
    }

    S.registerModule(MODE, {
      onModeChange: (activeMode) => {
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

  // ────────────────────────────────────────────────────────────────────────────
  // ATANCOS DE TECLADO Y HISTORIAL DEL EDITOR
  // ────────────────────────────────────────────────────────────────────────────

  function setupKeyboardShortcuts() {
    window.addEventListener("keydown", (e) => {
      const modal = document.getElementById("maskModal");
      const confirmModal = document.getElementById("confirmModal");
      const isModalOpen =
        modal &&
        modal.open &&
        !modal.hasAttribute("data-closing") &&
        !(confirmModal && confirmModal.open);
      if (!isModalOpen) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        undo();
        return;
      }

      if (
        e.code === "Space" &&
        document.activeElement.tagName !== "INPUT" &&
        document.activeElement.tagName !== "SELECT" &&
        document.activeElement.tagName !== "TEXTAREA"
      ) {
        if (!spacePressed) {
          spacePressed = true;
          updateCursor();
        }
        e.preventDefault();
      }
    });

    window.addEventListener("keyup", (e) => {
      if (e.code === "Space") {
        spacePressed = false;
        const modal = document.getElementById("maskModal");
        if (modal && modal.open && !modal.hasAttribute("data-closing")) {
          updateCursor();
        }
      }
    });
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
  }

  function undo() {
    if (!paintCanvas || !ctxPaint || undoStack.length === 0) return;
    const prevState = undoStack.pop();
    ctxPaint.putImageData(prevState, 0, 0);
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
          const btnPaint = document.getElementById("btnPaintMask");
          if (btnPaint) btnPaint.disabled = false;
          S.log("Portada original cargada.", "info", MODE);
        } else if (dzId === "dzClean") {
          imgClean = img;
          S.log("Imagen limpia cargada.", "info", MODE);
        } else if (dzId === "dzMask") {
          imgMask = img;
          S.log("Máscara externa cargada.", "info", MODE);
          const btnEdit = dz.querySelector(".btnEditMask");
          if (btnEdit) btnEdit.hidden = false;
        }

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
      const btnPaint = document.getElementById("btnPaintMask");
      if (btnPaint) btnPaint.disabled = true;
      S.log("Portada original eliminada.", "info", MODE);
    } else if (dzId === "dzClean") {
      imgClean = null;
      S.log("Imagen limpia eliminada.", "info", MODE);
    } else if (dzId === "dzMask") {
      imgMask = null;
      const btnEdit = dz.querySelector(".btnEditMask");
      if (btnEdit) btnEdit.hidden = true;
      S.log("Máscara eliminada.", "info", MODE);
    }

    checkReadyToProcess();
  }

  // ────────────────────────────────────────────────────────────────────────────
  // PARÁMETROS DE PROCESAMIENTO
  // ────────────────────────────────────────────────────────────────────────────

  function setupParameters() {
    const sliders = [
      { id: "paramDilate", valId: "valDilate" },
      { id: "paramBlur", valId: "valBlur" },
    ];

    sliders.forEach((s) => {
      const slider = document.getElementById(s.id);
      const label = document.getElementById(s.valId);
      if (slider && label) {
        slider.addEventListener("input", () => {
          label.textContent = slider.value;
          slider.setAttribute("aria-valuetext", `${slider.value} px`);
        });
      }
    });

    const colorMatch = document.getElementById("paramColorMatch");
    const colorLocal = document.getElementById("paramColorLocal");

    if (colorMatch && colorLocal) {
      colorMatch.addEventListener("change", () => {
        if (colorMatch.checked) colorLocal.checked = false;
      });
      colorLocal.addEventListener("change", () => {
        if (colorLocal.checked) colorMatch.checked = false;
      });
    }
  }

  // ────────────────────────────────────────────────────────────────────────────
  // EDITOR INTERACTIVO DE MÁSCARA
  // ────────────────────────────────────────────────────────────────────────────

  function setupMaskEditor() {
    const S = window.AppShared;
    const modal = document.getElementById("maskModal");
    const btnPaint = document.getElementById("btnPaintMask");
    const btnClose = document.getElementById("maskModalClose");
    const btnCancel = document.getElementById("editorCancel");
    const btnSave = document.getElementById("editorSave");
    const btnClear = document.getElementById("editorClear");

    bgCanvas = document.getElementById("editorBgCanvas");
    paintCanvas = document.getElementById("editorPaintCanvas");
    if (!paintCanvas || !bgCanvas) return;
    ctxPaint = paintCanvas.getContext("2d");

    const editorContainer = document.querySelector(".editorCanvasContainer");
    let brushCursor = document.getElementById("editorBrushCursor");
    if (!brushCursor && editorContainer) {
      brushCursor = document.createElement("div");
      brushCursor.id = "editorBrushCursor";
      editorContainer.appendChild(brushCursor);
    }

    if (btnPaint) {
      btnPaint.addEventListener("click", () => {
        if (!imgOriginal) return;
        openMaskModal();
      });
    }

    const btnEditMask = document.getElementById("btnEditMask");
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
      });
    }

    if (btnSave) {
      btnSave.addEventListener("click", () => {
        const dataURL = paintCanvas.toDataURL("image/png");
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
          S.log("Máscara generada en el editor.", "success", MODE);
          checkReadyToProcess();

          const btnRemove = document.querySelector("#dzMask .btnRemoveFile");
          if (btnRemove) btnRemove.hidden = false;
          const btnEdit = document.querySelector("#dzMask .btnEditMask");
          if (btnEdit) btnEdit.hidden = false;

          closeModal();
        };
        img.src = dataURL;
      });
    }

    if (btnClear) {
      btnClear.addEventListener("click", async () => {
        const confirmed = await S.showCustomConfirm(
          "¿Seguro que deseas borrar toda la máscara pintada?",
        );
        if (confirmed) {
          saveUndoState();
          ctxPaint.clearRect(0, 0, paintCanvas.width, paintCanvas.height);
        }
      });
    }

    const btnBrush = document.getElementById("editorToolBrush");
    const btnEraser = document.getElementById("editorToolEraser");
    const btnPan = document.getElementById("editorToolPan");
    const brushSizeSlider = document.getElementById("editorBrushSize");
    const brushSizeVal = document.getElementById("editorValBrushSize");
    const brushPreview = document.getElementById("brushPreview");
    const opacitySlider = document.getElementById("editorOpacity");
    const opacityVal = document.getElementById("editorValOpacity");

    function setActiveToolButton(activeBtn) {
      [btnBrush, btnEraser, btnPan].forEach((btn) => {
        if (!btn) return;
        const isActive = btn === activeBtn;
        btn.setAttribute("aria-pressed", isActive ? "true" : "false");
        if (isActive) {
          btn.classList.add("active", "btnPrimary");
          btn.classList.remove("btnSecondary");
        } else {
          btn.classList.remove("active", "btnPrimary");
          btn.classList.add("btnSecondary");
        }
      });
    }

    if (btnBrush) {
      btnBrush.addEventListener("click", () => {
        currentTool = "brush";
        setActiveToolButton(btnBrush);
        updateCursor();
      });
    }

    if (btnEraser) {
      btnEraser.addEventListener("click", () => {
        currentTool = "eraser";
        setActiveToolButton(btnEraser);
        updateCursor();
      });
    }

    if (btnPan) {
      btnPan.addEventListener("click", () => {
        currentTool = "pan";
        setActiveToolButton(btnPan);
        updateCursor();
      });
    }

    function updateBrushPreview() {
      if (!brushPreview) return;
      const visualSize = Math.max(2, (brushSize / 100) * 46);
      brushPreview.style.width = `${visualSize}px`;
      brushPreview.style.height = `${visualSize}px`;
    }

    if (brushSizeSlider) {
      brushSizeSlider.addEventListener("input", () => {
        brushSize = parseInt(brushSizeSlider.value, 10);
        if (brushSizeVal) brushSizeVal.textContent = brushSize;
        brushSizeSlider.setAttribute("aria-valuetext", `${brushSize} px`);
        updateBrushPreview();
      });
    }

    if (opacitySlider) {
      opacitySlider.addEventListener("input", () => {
        const opacity = parseFloat(opacitySlider.value);
        if (opacityVal) opacityVal.textContent = opacity.toFixed(1);
        opacitySlider.setAttribute("aria-valuetext", opacity.toFixed(1));
        paintCanvas.style.opacity = opacity;
      });
    }

    paintCanvas.addEventListener("contextmenu", (e) => e.preventDefault());

    paintCanvas.addEventListener("mousedown", (e) => {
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

      if (e.button === 0) {
        saveUndoState();
        isDrawing = true;
        const pos = getMousePos(e);
        lastX = pos.x;
        lastY = pos.y;
        drawDot(pos.x, pos.y);
      }
    });

    paintCanvas.addEventListener("mousemove", (e) => {
      updateBrushCursorPosition(e);

      if (editorIsPanning) {
        editorPanX = e.clientX - editorStartX;
        editorPanY = e.clientY - editorStartY;
        updateEditorTransform();
        return;
      }

      if (isDrawing) {
        const pos = getMousePos(e);
        drawStroke(lastX, lastY, pos.x, pos.y);
        lastX = pos.x;
        lastY = pos.y;
      }
    });

    paintCanvas.addEventListener("mouseenter", (e) => {
      updateCursor();
      updateBrushCursorPosition(e);
    });

    paintCanvas.addEventListener("mouseleave", () => {
      if (brushCursor) brushCursor.style.display = "none";
    });

    window.addEventListener("mouseup", () => {
      if (editorIsPanning) {
        editorIsPanning = false;
        updateCursor();
      }
      isDrawing = false;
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
      if (currentTool === "pan" || spacePressed || editorIsPanning) {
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
      brushCursor.style.display = "block";
    }

    paintCanvas.addEventListener(
      "touchstart",
      (e) => {
        if (e.touches.length > 1) return;
        if (currentTool === "pan" || spacePressed) {
          editorIsPanning = true;
          editorStartX = e.touches[0].clientX - editorPanX;
          editorStartY = e.touches[0].clientY - editorPanY;
          e.preventDefault();
          return;
        }
        saveUndoState();
        isDrawing = true;
        const pos = getMousePos(e);
        lastX = pos.x;
        lastY = pos.y;
        drawDot(pos.x, pos.y);
      },
      { passive: false },
    );

    paintCanvas.addEventListener(
      "touchmove",
      (e) => {
        if (editorIsPanning) {
          editorPanX = e.touches[0].clientX - editorStartX;
          editorPanY = e.touches[0].clientY - editorStartY;
          updateEditorTransform();
          e.preventDefault();
          return;
        }
        if (isDrawing) {
          const pos = getMousePos(e);
          drawStroke(lastX, lastY, pos.x, pos.y);
          lastX = pos.x;
          lastY = pos.y;
          e.preventDefault();
        }
      },
      { passive: false },
    );

    paintCanvas.addEventListener("touchend", () => {
      editorIsPanning = false;
      isDrawing = false;
    });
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
      ctxPaint.strokeStyle = "#ffffff";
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
      ctxPaint.fillStyle = "#ffffff";
    }
    ctxPaint.fill();
  }

  function openMaskModal() {
    const S = window.AppShared;
    const modal = document.getElementById("maskModal");
    const container = document.querySelector(".editorCanvasContainer");
    if (!modal || !container || !imgOriginal) return;

    S.openDialog(modal);
    undoStack = [];

    const imgWidth = imgOriginal.naturalWidth;
    const imgHeight = imgOriginal.naturalHeight;

    bgCanvas.width = imgWidth;
    bgCanvas.height = imgHeight;
    paintCanvas.width = imgWidth;
    paintCanvas.height = imgHeight;

    const containerWidth = container.clientWidth || 860;
    const containerHeight = container.clientHeight || 450;
    const scaleX = containerWidth / imgWidth;
    const scaleY = containerHeight / imgHeight;
    const displayScale = Math.min(scaleX, scaleY, 1);

    editorDisplayW = imgWidth * displayScale;
    editorDisplayH = imgHeight * displayScale;

    bgCanvas.style.width = `${editorDisplayW}px`;
    bgCanvas.style.height = `${editorDisplayH}px`;
    paintCanvas.style.width = `${editorDisplayW}px`;
    paintCanvas.style.height = `${editorDisplayH}px`;

    const wrapper = paintCanvas.parentNode;
    if (wrapper) {
      wrapper.style.width = `${editorDisplayW}px`;
      wrapper.style.height = `${editorDisplayH}px`;
    }

    editorScale = 1;
    editorPanX = (containerWidth - editorDisplayW) / 2;
    editorPanY = (containerHeight - editorDisplayH) / 2;

    updateEditorTransform();

    const ctxBg = bgCanvas.getContext("2d");
    ctxBg.drawImage(imgOriginal, 0, 0);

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
        } catch (_) {}
      }
    }

    const brushSizeElem = document.getElementById("editorBrushSize");
    if (brushSizeElem) {
      brushSize = parseInt(brushSizeElem.value, 10);
      brushSizeElem.setAttribute("aria-valuetext", `${brushSize} px`);
    }
    const brushPreview = document.getElementById("brushPreview");
    if (brushPreview) {
      const visualSize = Math.max(2, (brushSize / 100) * 46);
      brushPreview.style.width = `${visualSize}px`;
      brushPreview.style.height = `${visualSize}px`;
    }

    const opacitySlider = document.getElementById("editorOpacity");
    const opacityVal = document.getElementById("editorValOpacity");
    if (opacitySlider) {
      opacitySlider.value = 0.7;
      opacitySlider.setAttribute("aria-valuetext", "0.7");
    }
    if (opacityVal) opacityVal.textContent = "0.7";
    paintCanvas.style.opacity = 0.7;

    const btnBrush = document.getElementById("editorToolBrush");
    const btnEraser = document.getElementById("editorToolEraser");
    const btnPan = document.getElementById("editorToolPan");
    currentTool = "brush";
    [btnBrush, btnEraser, btnPan].forEach((btn) => {
      if (!btn) return;
      const isActive = btn === btnBrush;
      btn.setAttribute("aria-pressed", isActive ? "true" : "false");
      if (isActive) {
        btn.classList.add("active", "btnPrimary");
        btn.classList.remove("btnSecondary");
      } else {
        btn.classList.remove("active", "btnPrimary");
        btn.classList.add("btnSecondary");
      }
    });

    updateCursor();
  }

  function updateEditorTransform() {
    const wrapper = paintCanvas ? paintCanvas.parentNode : null;
    if (wrapper) {
      wrapper.style.transform = `translate(${editorPanX}px, ${editorPanY}px) scale(${editorScale})`;
    }
  }

  function closeModal() {
    const modal = document.getElementById("maskModal");
    if (modal) window.AppShared.closeDialog(modal);
    const brushCursor = document.getElementById("editorBrushCursor");
    if (brushCursor) brushCursor.style.display = "none";
  }

  function getMousePos(e) {
    const container = document.querySelector(".editorCanvasContainer");
    const containerRect = container.getBoundingClientRect();

    let clientX = e.clientX;
    let clientY = e.clientY;
    if (e.touches && e.touches.length > 0) {
      clientX = e.touches[0].clientX;
      clientY = e.touches[0].clientY;
    }

    const mx = clientX - containerRect.left;
    const my = clientY - containerRect.top;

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
  // EXPORTACIÓN PNG OPTIMIZADO (UPNG.js)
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
  // PIPELINE PRINCIPAL (OPENCV.JS + WAIFU2X)
  // ────────────────────────────────────────────────────────────────────────────

  async function processImages() {
    const S = window.AppShared;
    if (!S.isOpenCvReady()) {
      alert("Cargando motor OpenCV.js, por favor espera unos segundos.");
      return;
    }
    if (!(imgOriginal && imgClean && imgMask)) return;

    const btnProcess = document.getElementById("btnProcess");
    if (btnProcess) btnProcess.disabled = true;
    S.setBusy(true);

    S.clearLog(MODE);
    S.log("Iniciando procesamiento de limpieza...", "info", MODE);
    await S.yieldToUI();

    const colorMatch =
      document.getElementById("paramColorMatch")?.checked ?? false;
    const colorMatchLocal =
      document.getElementById("paramColorLocal")?.checked ?? false;
    const enableHomography =
      document.getElementById("paramHomography")?.checked ?? true;
    const enableMaskPriority =
      document.getElementById("paramMaskPriority")?.checked ?? true;
    const enableFallbackDirect =
      document.getElementById("paramFallbackDirect")?.checked ?? false;
    const method = document.getElementById("paramMethod")?.value || "stats";
    const dilatePx = parseInt(
      document.getElementById("paramDilate")?.value || "10",
      10,
    );
    const blurSigma = parseFloat(
      document.getElementById("paramBlur")?.value || "3.0",
    );

    const useWaifu2x =
      document.getElementById("paramWaifu2x")?.checked ?? false;
    const waifu2xScale =
      document.getElementById("paramWaifu2xScale")?.value || "2x";
    const waifu2xNoise =
      document.getElementById("paramWaifu2xNoise")?.value || "2";
    const waifu2xModel =
      document.getElementById("paramWaifu2xModel")?.value || "cunet";

    let srcCover = null;
    let srcClean = null;
    let srcMask = null;
    let grayCover = null;
    let grayClean = null;
    let maskGray = null;
    let maskContext = null;
    let orb = null;
    let kpCover = null;
    let desCover = null;
    let kpClean = null;
    let desClean = null;
    let matcher = null;
    let matches = null;
    let allMatches = null;
    let maskMatches = null;
    let ptsClean = null;
    let ptsCover = null;
    let H_candidate = null;
    let H = null;
    let alignedClean = null;
    let colorMatchedClean = null;
    let blurredMask = null;

    try {
      let cleanInputForCv = imgClean;

      if (useWaifu2x && typeof Waifu2xEngine !== "undefined") {
        S.log(
          `Ejecutando Waifu2x en la imagen limpia (${waifu2xModel}, Ruido: ${waifu2xNoise}, Escala: ${waifu2xScale})...`,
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
              scale: waifu2xScale,
              tileSize: 256,
              overlap: 16,
            },
            (_percent, statusMsg) => {
              S.log(`[Waifu2x] ${statusMsg}`, "info", MODE);
            },
          );
          S.log(
            "Waifu2x finalizado correctamente del lado del cliente.",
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

      S.log(
        "Cargando imágenes y máscara en memoria WebAssembly...",
        "info",
        MODE,
      );
      await S.yieldToUI();

      srcCover = cv.imread(imgOriginal);
      srcClean = cv.imread(cleanInputForCv);
      srcMask = cv.imread(imgMask);

      grayCover = new cv.Mat();
      grayClean = new cv.Mat();
      cv.cvtColor(srcCover, grayCover, cv.COLOR_RGBA2GRAY);
      cv.cvtColor(srcClean, grayClean, cv.COLOR_RGBA2GRAY);

      const dsize = new cv.Size(srcCover.cols, srcCover.rows);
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

      if (maskGray.cols !== srcCover.cols || maskGray.rows !== srcCover.rows) {
        const resizedMask = new cv.Mat();
        cv.resize(maskGray, resizedMask, dsize, 0, 0, cv.INTER_LINEAR);
        maskGray.delete();
        maskGray = resizedMask;
      }

      // Zona de Contexto dilatada
      maskContext = new cv.Mat();
      const kernelRadius = Math.max(15, Math.round(srcCover.cols / 40));
      const kernelSize = kernelRadius * 2 + 1;
      const kernelCtx = cv.Mat.ones(kernelSize, kernelSize, cv.CV_8U);
      cv.dilate(maskGray, maskContext, kernelCtx);
      kernelCtx.delete();

      S.log("Detectando puntos clave de alineación (ORB)...", "info", MODE);
      await S.yieldToUI();

      orb = new cv.ORB(10000);
      kpCover = new cv.KeyPointVector();
      desCover = new cv.Mat();
      kpClean = new cv.KeyPointVector();
      desClean = new cv.Mat();

      const emptyMaskCover = new cv.Mat();
      const emptyMaskClean = new cv.Mat();
      orb.detectAndCompute(grayCover, emptyMaskCover, kpCover, desCover);
      orb.detectAndCompute(grayClean, emptyMaskClean, kpClean, desClean);
      S.safeDeleteCvObjects(emptyMaskCover, emptyMaskClean);

      S.log(
        `Puntos clave - Original: ${kpCover.size()} | Limpia: ${kpClean.size()}`,
        "info",
        MODE,
      );
      await S.yieldToUI();

      matcher = new cv.BFMatcher(cv.NORM_HAMMING);
      matches = new cv.DMatchVectorVector();
      allMatches = new cv.DMatchVector();
      maskMatches = new cv.DMatchVector();

      if (
        kpCover.size() >= 4 &&
        kpClean.size() >= 4 &&
        !desCover.empty() &&
        !desClean.empty()
      ) {
        S.log("Buscando coincidencias de puntos de control...", "info", MODE);
        await S.yieldToUI();

        matcher.knnMatch(desClean, desCover, matches, 2);

        for (let i = 0; i < matches.size(); i++) {
          const matchPair = matches.get(i);
          if (matchPair.size() < 2) continue;
          const m = matchPair.get(0);
          const n = matchPair.get(1);
          if (m.distance < 0.8 * n.distance) {
            allMatches.push_back(m);

            const ptCover = kpCover.get(m.trainIdx).pt;
            const cx = Math.floor(ptCover.x);
            const cy = Math.floor(ptCover.y);
            if (
              cx >= 0 &&
              cx < maskContext.cols &&
              cy >= 0 &&
              cy < maskContext.rows
            ) {
              if (maskContext.ucharPtr(cy, cx)[0] > 0) {
                maskMatches.push_back(m);
              }
            }
          }
        }

        let targetMatches = allMatches;
        let isMaskFocused = false;

        if (enableMaskPriority && maskMatches.size() >= 4) {
          targetMatches = maskMatches;
          isMaskFocused = true;
          S.log(
            `Coincidencias priorizadas cerca de la máscara: ${maskMatches.size()} (de ${allMatches.size()} totales)`,
            "info",
            MODE,
          );
        } else {
          S.log(
            `Coincidencias válidas encontradas: ${allMatches.size()}`,
            "info",
            MODE,
          );
        }
        await S.yieldToUI();

        if (targetMatches.size() >= 4 && enableHomography) {
          S.log(
            `Calculando homografía ${isMaskFocused ? "focalizada en máscara " : ""}por RANSAC...`,
            "info",
            MODE,
          );
          await S.yieldToUI();

          ptsClean = new cv.Mat(targetMatches.size(), 1, cv.CV_32FC2);
          ptsCover = new cv.Mat(targetMatches.size(), 1, cv.CV_32FC2);

          for (let i = 0; i < targetMatches.size(); i++) {
            const m = targetMatches.get(i);
            const ptClean = kpClean.get(m.queryIdx).pt;
            const ptCover = kpCover.get(m.trainIdx).pt;

            ptsClean.data32F[i * 2] = ptClean.x;
            ptsClean.data32F[i * 2 + 1] = ptClean.y;
            ptsCover.data32F[i * 2] = ptCover.x;
            ptsCover.data32F[i * 2 + 1] = ptCover.y;
          }

          const inlierMask = new cv.Mat();
          H_candidate = cv.findHomography(
            ptsClean,
            ptsCover,
            cv.RANSAC,
            5.0,
            inlierMask,
          );
          const inliersCount = cv.countNonZero(inlierMask);
          inlierMask.delete();

          S.log(`Inliers tras RANSAC: ${inliersCount}`, "info", MODE);
          await S.yieldToUI();

          let isValidH = false;
          if (
            !H_candidate.empty() &&
            H_candidate.rows === 3 &&
            H_candidate.cols === 3 &&
            inliersCount >= 4
          ) {
            const h22 = H_candidate.data64F[8];
            if (Math.abs(h22) > 1e-7) {
              const h00 = H_candidate.data64F[0] / h22;
              const h01 = H_candidate.data64F[1] / h22;
              const h10 = H_candidate.data64F[3] / h22;
              const h11 = H_candidate.data64F[4] / h22;
              const h20 = H_candidate.data64F[6] / h22;
              const h21 = H_candidate.data64F[7] / h22;

              const det2x2 = h00 * h11 - h01 * h10;
              if (
                det2x2 > 0.1 &&
                det2x2 < 10.0 &&
                Math.abs(h20) < 0.05 &&
                Math.abs(h21) < 0.05
              ) {
                isValidH = true;
              }
            }
          }

          if (isValidH) {
            H = H_candidate;
            H_candidate = null;
            S.log(
              `Alineación por Homografía aplicada con éxito (${inliersCount} inliers).`,
              "success",
              MODE,
            );
          } else if (enableFallbackDirect) {
            S.safeDeleteCvObjects(H_candidate);
            H_candidate = null;
            S.log(
              "[!] Homografía inestable. Usando alineación directa 1:1 por opción activada.",
              "info",
              MODE,
            );
          } else {
            H = H_candidate;
            H_candidate = null;
            S.log(
              `[*] Homografía aplicada (${inliersCount} inliers, fallback 1:1 desactivado).`,
              "info",
              MODE,
            );
          }
        } else if (!enableHomography) {
          if (enableFallbackDirect) {
            S.log(
              "Homografía desactivada. Usando alineación directa (1:1).",
              "info",
              MODE,
            );
          } else {
            throw new Error(
              "Homografía desactivada y Fallback a Alineación Directa (1:1) no permitido.",
            );
          }
        } else if (enableFallbackDirect) {
          S.log(
            "[!] Pocas coincidencias. Usando alineación directa (1:1).",
            "info",
            MODE,
          );
        } else {
          throw new Error(
            `Pocas coincidencias de alineación (${targetMatches.size()}). Habilita 'Permitir Fallback a Alineación Directa (1:1)' si deseas forzar la alineación.`,
          );
        }
      } else if (enableFallbackDirect) {
        S.log(
          "[!] Puntos clave insuficientes. Usando alineación directa (1:1).",
          "info",
          MODE,
        );
      } else {
        throw new Error(
          "Puntos clave insuficientes en las imágenes para alinear.",
        );
      }
      await S.yieldToUI();

      if (!H && enableFallbackDirect) {
        H = new cv.Mat(3, 3, cv.CV_64F);
        const sx = srcCover.cols / srcClean.cols;
        const sy = srcCover.rows / srcClean.rows;
        H.data64F[0] = sx;
        H.data64F[1] = 0;
        H.data64F[2] = 0;
        H.data64F[3] = 0;
        H.data64F[4] = sy;
        H.data64F[5] = 0;
        H.data64F[6] = 0;
        H.data64F[7] = 0;
        H.data64F[8] = 1;
      }

      if (!H) {
        throw new Error(
          "No se pudo calcular la matriz de alineación por homografía.",
        );
      }

      S.log("Alineando perspectiva de la imagen limpia...", "info", MODE);
      await S.yieldToUI();

      alignedClean = new cv.Mat();
      cv.warpPerspective(
        srcClean,
        alignedClean,
        H,
        dsize,
        cv.INTER_LINEAR,
        cv.BORDER_CONSTANT,
        new cv.Scalar(0, 0, 0, 0),
      );

      colorMatchedClean = alignedClean.clone();
      if (colorMatch || colorMatchLocal) {
        S.log(
          `Aplicando ajuste de color (Método: ${method}${colorMatchLocal ? " - Local" : ""})...`,
          "info",
          MODE,
        );
        await S.yieldToUI();

        let contextMask = null;
        if (dilatePx > 0) {
          const kernel = cv.Mat.ones(
            dilatePx * 2 + 1,
            dilatePx * 2 + 1,
            cv.CV_8U,
          );
          const dilatedMask = new cv.Mat();
          cv.dilate(maskGray, dilatedMask, kernel);

          const invMask = new cv.Mat();
          cv.bitwise_not(maskGray, invMask);

          contextMask = new cv.Mat();
          cv.bitwise_and(dilatedMask, invMask, contextMask);

          S.safeDeleteCvObjects(kernel, dilatedMask, invMask);

          const nz = cv.countNonZero(contextMask);
          if (nz < 100) {
            S.safeDeleteCvObjects(contextMask);
            contextMask = null;
            S.log(
              "Sin contexto suficiente cerca del texto. Usando estadísticas globales.",
              "info",
              MODE,
            );
          } else {
            S.log(
              `Usando anillo de contexto de ${nz} píxeles para calcular color.`,
              "info",
              MODE,
            );
          }
          await S.yieldToUI();
        }

        let corrected = null;
        if (method === "reinhard") {
          corrected = matchColorReinhard(alignedClean, srcCover, contextMask);
        } else if (method === "lut") {
          corrected = matchColorLut(alignedClean, srcCover, contextMask);
        } else {
          corrected = matchColorStats(alignedClean, srcCover, contextMask);
        }

        if (colorMatchLocal) {
          corrected.copyTo(colorMatchedClean, maskGray);
          S.safeDeleteCvObjects(corrected);
        } else {
          S.safeDeleteCvObjects(colorMatchedClean);
          colorMatchedClean = corrected;
        }

        if (contextMask) S.safeDeleteCvObjects(contextMask);
      }

      S.log("Difuminando bordes de la máscara (GaussianBlur)...", "info", MODE);
      await S.yieldToUI();

      blurredMask = new cv.Mat();
      if (blurSigma > 0) {
        const ksize = new cv.Size(0, 0);
        cv.GaussianBlur(maskGray, blurredMask, ksize, blurSigma, blurSigma);
      } else {
        blurredMask = maskGray.clone();
      }

      S.log("Mezclando imágenes finales...", "info", MODE);
      await S.yieldToUI();

      const coverData = srcCover.data;
      const cleanData = colorMatchedClean.data;
      const maskData = blurredMask.data;

      const resultData = new Uint8ClampedArray(coverData.length);
      for (let i = 0; i < coverData.length; i += 4) {
        const m = maskData[i / 4] / 255.0;
        resultData[i] = coverData[i] * (1 - m) + cleanData[i] * m;
        resultData[i + 1] = coverData[i + 1] * (1 - m) + cleanData[i + 1] * m;
        resultData[i + 2] = coverData[i + 2] * (1 - m) + cleanData[i + 2] * m;
        resultData[i + 3] = 255;
      }

      const finalCanvas = document.createElement("canvas");
      finalCanvas.width = srcCover.cols;
      finalCanvas.height = srcCover.rows;
      const finalCtx = finalCanvas.getContext("2d");
      finalCtx.putImageData(
        new ImageData(resultData, srcCover.cols, srcCover.rows),
        0,
        0,
      );

      const dataURL = finalCanvas.toDataURL("image/jpeg", 0.95);
      latestResultCanvas = finalCanvas;

      hasResult = true;
      syncResultVisibility();
      S.log("¡Procesamiento finalizado con éxito!", "success", MODE);

      if (resultViewer) {
        setTimeout(() => {
          resultViewer.setImages(imgOriginal.src, dataURL, {
            fallbackW: imgOriginal.naturalWidth,
            fallbackH: imgOriginal.naturalHeight,
          });
        }, 50);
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
        grayClean,
        maskGray,
        maskContext,
        orb,
        kpCover,
        desCover,
        kpClean,
        desClean,
        matcher,
        matches,
        allMatches,
        maskMatches,
        ptsClean,
        ptsCover,
        H_candidate,
        H,
        alignedClean,
        colorMatchedClean,
        blurredMask,
      );
      S.setBusy(false);
      checkReadyToProcess();
    }
  }

  // ────────────────────────────────────────────────────────────────────────────
  // ALGORITMOS DE AJUSTE DE COLOR (RGB, LAB REINHARD, LUT)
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
