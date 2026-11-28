/**
 * ==============================================================================
 * Escalador Waifu2x por Lotes (js/upscaler.js)
 * ==============================================================================
 * Gestiona la cola de imágenes múltiples, inferencia con Waifu2xEngine,
 * redimensionado exacto a resolución objetivo mediante OpenCV (INTER_AREA),
 * exportación lossless/JPG 100%, empaquetado ZIP y visor comparador modal.
 * ==============================================================================
 */

window.UpscalerTool = (function () {
  "use strict";

  const MODE = "upscaler";

  let filesList = [];
  let processedResults = [];
  let hasSummary = false;
  let modalViewer = null;
  let activeModalRes = null;

  function init() {
    const S = window.AppShared;

    setupDropzone();
    setupCompareModal();

    const btnDownload = document.getElementById("btn-download-batch");
    if (btnDownload) btnDownload.addEventListener("click", downloadResults);

    const btnClearAll = document.getElementById("btn-clear-all");
    if (btnClearAll) btnClearAll.addEventListener("click", clearAllFiles);

    S.registerModule(MODE, {
      onModeChange: (activeMode) => {
        if (activeMode !== MODE) return;
        S.setProcessHandler(processBatch);

        const secResult = document.getElementById("section-result");
        if (secResult) secResult.style.display = "block";

        const summaryBox = document.getElementById("summary-output");
        if (summaryBox) {
          summaryBox.style.display = hasSummary ? "block" : "none";
        }

        syncButtonsState();
      },
    });
  }

  function syncButtonsState() {
    if (window.AppShared.getActiveMode() !== MODE) return;
    const btnProcess = document.getElementById("btn-process");
    const btnClear = document.getElementById("btn-clear-all");
    const btnDownload = document.getElementById("btn-download-batch");

    if (btnProcess) btnProcess.disabled = filesList.length === 0;
    if (btnClear) btnClear.disabled = filesList.length === 0;
    if (btnDownload) btnDownload.disabled = processedResults.length === 0;
  }

  // ────────────────────────────────────────────────────────────────────────────
  // CARGA Y GESTIÓN DE ARCHIVOS
  // ────────────────────────────────────────────────────────────────────────────

  function setupDropzone() {
    const dz = document.getElementById("dz-multiple");
    const input = document.getElementById("input-images");
    if (!dz || !input) return;

    dz.addEventListener("click", (e) => {
      if (e.target.closest("button")) return;
      input.click();
    });

    dz.addEventListener("dragover", (e) => {
      e.preventDefault();
      dz.classList.add("dragover");
    });

    dz.addEventListener("dragleave", () => dz.classList.remove("dragover"));

    dz.addEventListener("drop", (e) => {
      e.preventDefault();
      dz.classList.remove("dragover");
      if (e.dataTransfer.files.length > 0) {
        addFiles(e.dataTransfer.files);
      }
    });

    input.addEventListener("change", () => {
      if (input.files.length > 0) {
        addFiles(input.files);
        input.value = "";
      }
    });
  }

  function addFiles(newFiles) {
    for (const file of newFiles) {
      if (file.type.startsWith("image/")) {
        filesList.push({
          id: `file_${Date.now()}_${Math.floor(Math.random() * 10000)}`,
          file,
          name: file.name,
          size: file.size,
          previewUrl: URL.createObjectURL(file),
        });
      }
    }
    processedResults = [];
    hasSummary = false;
    const summaryBox = document.getElementById("summary-output");
    if (summaryBox) summaryBox.style.display = "none";
    renderFilesList();
  }

  function revokeItemUrls(item) {
    if (item && item.previewUrl && item.previewUrl.startsWith("blob:")) {
      URL.revokeObjectURL(item.previewUrl);
    }
  }

  function revokeResultUrls(res) {
    if (res && res.finalDataUrl && res.finalDataUrl.startsWith("blob:")) {
      URL.revokeObjectURL(res.finalDataUrl);
    }
  }

  function clearAllFiles() {
    filesList.forEach(revokeItemUrls);
    processedResults.forEach(revokeResultUrls);
    filesList = [];
    processedResults = [];
    hasSummary = false;

    const summaryBox = document.getElementById("summary-output");
    if (summaryBox) summaryBox.style.display = "none";

    renderFilesList();
    syncButtonsState();
  }

  function renderFilesList() {
    const S = window.AppShared;
    const resultsContainer = document.getElementById("results-list");
    if (!resultsContainer) return;

    resultsContainer.innerHTML = "";

    if (filesList.length === 0) {
      const empty = document.createElement("p");
      empty.className = "empty-results";
      empty.textContent = "No hay imágenes cargadas.";
      resultsContainer.appendChild(empty);
      syncButtonsState();
      return;
    }

    filesList.forEach((item, idx) => {
      const row = document.createElement("div");
      row.className = "result-item";
      row.id = `item-row-${item.id}`;

      const thumb = document.createElement("img");
      thumb.className = "result-thumb";
      thumb.src = item.previewUrl;
      thumb.alt = item.name;

      const info = document.createElement("div");
      info.className = "result-info";

      const nameEl = document.createElement("div");
      nameEl.className = "result-name";
      nameEl.textContent = item.name;

      const metaEl = document.createElement("div");
      metaEl.className = "result-meta";
      metaEl.id = `meta-${item.id}`;
      metaEl.textContent = `Pendiente de proceso (${S.formatBytes(item.size)})`;

      info.appendChild(nameEl);
      info.appendChild(metaEl);

      const actionsEl = document.createElement("div");
      actionsEl.className = "batch-item-actions";
      actionsEl.id = `actions-${item.id}`;

      const btnRemove = document.createElement("button");
      btnRemove.type = "button";
      btnRemove.className = "btn btn-danger btn-sm";
      btnRemove.textContent = "Eliminar";
      btnRemove.addEventListener("click", () => removeOriginalFile(idx));
      actionsEl.appendChild(btnRemove);

      row.appendChild(thumb);
      row.appendChild(info);
      row.appendChild(actionsEl);
      resultsContainer.appendChild(row);
    });

    syncButtonsState();
  }

  function removeOriginalFile(idx) {
    const removed = filesList.splice(idx, 1)[0];
    revokeItemUrls(removed);
    renderFilesList();
  }

  function removeResult(fileId) {
    const rIdx = processedResults.findIndex((r) => r.id === fileId);
    if (rIdx > -1) {
      const removedRes = processedResults.splice(rIdx, 1)[0];
      revokeResultUrls(removedRes);
    }

    const fIdx = filesList.findIndex((f) => f.id === fileId);
    if (fIdx > -1) {
      const removedFile = filesList.splice(fIdx, 1)[0];
      revokeItemUrls(removedFile);
    }

    const row = document.getElementById(`item-row-${fileId}`);
    if (row) row.remove();

    if (filesList.length === 0) {
      hasSummary = false;
      const summaryBox = document.getElementById("summary-output");
      if (summaryBox) summaryBox.style.display = "none";
      renderFilesList();
      return;
    }

    if (processedResults.length === 0) {
      hasSummary = false;
      const summaryBox = document.getElementById("summary-output");
      if (summaryBox) summaryBox.style.display = "none";
    }

    syncButtonsState();
  }

  // ────────────────────────────────────────────────────────────────────────────
  // UTILIDADES DE IMAGEN
  // ────────────────────────────────────────────────────────────────────────────

  function hasTransparency(ctx, width, height) {
    const imgData = ctx.getImageData(0, 0, width, height).data;
    for (let i = 3; i < imgData.length; i += 16) {
      if (imgData[i] < 255) return true;
    }
    for (let i = 3; i < imgData.length; i += 4) {
      if (imgData[i] < 255) return true;
    }
    return false;
  }

  function canvasToBlobAsync(canvas, mimeType, quality) {
    return new Promise((resolve) => canvas.toBlob(resolve, mimeType, quality));
  }

  // ────────────────────────────────────────────────────────────────────────────
  // PIPELINE POR LOTES (WAIFU2X + OPENCV INTER_AREA)
  // ────────────────────────────────────────────────────────────────────────────

  async function processBatch() {
    const S = window.AppShared;
    if (filesList.length === 0) return;
    if (!S.isOpenCvReady()) {
      alert("OpenCV.js sigue cargando, espera unos segundos.");
      return;
    }

    const btnProcess = document.getElementById("btn-process");
    const btnDownload = document.getElementById("btn-download-batch");
    const btnClear = document.getElementById("btn-clear-all");

    if (btnProcess) btnProcess.disabled = true;
    if (btnDownload) btnDownload.disabled = true;
    if (btnClear) btnClear.disabled = true;
    S.setBusy(true);

    S.clearLog(MODE);
    S.log(
      `Iniciando procesamiento por lotes de ${filesList.length} imagen(es)...`,
      "info",
      MODE,
    );

    const targetResInput = document.getElementById("param-target-res");
    const targetRes = Math.max(
      100,
      parseInt(targetResInput?.value || "1400", 10) || 1400,
    );
    const wScale =
      document.getElementById("param-waifu2x-scale")?.value || "2x";
    const wNoise =
      document.getElementById("param-waifu2x-noise")?.value || "2";
    const wModel =
      document.getElementById("param-waifu2x-model")?.value || "cunet";

    processedResults.forEach(revokeResultUrls);
    processedResults = [];
    hasSummary = false;
    const summaryBox = document.getElementById("summary-output");
    if (summaryBox) summaryBox.style.display = "none";

    let totalOriginalSize = 0;
    let totalFinalSize = 0;

    try {
      for (let i = 0; i < filesList.length; i++) {
        const item = filesList[i];
        const metaDiv = document.getElementById(`meta-${item.id}`);
        const actionsDiv = document.getElementById(`actions-${item.id}`);

        if (metaDiv) metaDiv.innerHTML = "<strong>Procesando...</strong>";
        if (actionsDiv) actionsDiv.innerHTML = "";

        S.log(
          `\n[${i + 1}/${filesList.length}] Procesando: ${item.name}`,
          "info",
          MODE,
        );
        totalOriginalSize += item.size;
        await S.yieldToUI(10);

        try {
          const origDataUrl = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = (e) => resolve(e.target.result);
            reader.onerror = reject;
            reader.readAsDataURL(item.file);
          });

          const img = new Image();
          await new Promise((resolve, reject) => {
            img.onload = resolve;
            img.onerror = reject;
            img.src = origDataUrl;
          });

          const origW = img.naturalWidth;
          const origH = img.naturalHeight;
          const origCanvas = document.createElement("canvas");
          origCanvas.width = origW;
          origCanvas.height = origH;
          const origCtx = origCanvas.getContext("2d", {
            willReadFrequently: true,
          });
          origCtx.drawImage(img, 0, 0);

          const isVertical = origW <= origH;
          const relevantOriginalDim = isVertical ? origW : origH;
          const dimensionName = isVertical ? "Ancho" : "Alto";

          S.log(
            `Resolución original: ${origW}x${origH} (${dimensionName} relevante: ${relevantOriginalDim}px)`,
            "info",
            MODE,
          );

          let currentCanvas = origCanvas;
          let wasProcessed = false;

          if (wScale !== "none" && wScale !== "1x") {
            if (relevantOriginalDim >= targetRes) {
              S.log(
                `La dimensión original (${relevantOriginalDim}px) ya es igual o mayor al objetivo (${targetRes}px). Se omite Waifu2x.`,
                "info",
                MODE,
              );
            } else {
              S.log(
                `Aplicando Waifu2x (Modelo: ${wModel}, Ruido: ${wNoise}, Escala: ${wScale})...`,
                "info",
                MODE,
              );
              await S.yieldToUI(10);

              currentCanvas = await Waifu2xEngine.processImage(
                origCanvas,
                {
                  model: wModel,
                  noise: wNoise,
                  scale: wScale,
                  tileSize: 256,
                  overlap: 16,
                },
                (_percent, msg) => {
                  S.log(`[Waifu2x] ${msg}`, "info", MODE);
                },
              );
              wasProcessed = true;
            }
          }

          const waifuW = currentCanvas.width;
          const waifuH = currentCanvas.height;
          const relevantWaifuDim = isVertical ? waifuW : waifuH;
          S.log(
            `Resolución post-Waifu2x: ${waifuW}x${waifuH} (${dimensionName}: ${relevantWaifuDim}px)`,
            "info",
            MODE,
          );

          let finalCanvas = currentCanvas;
          if (relevantWaifuDim > targetRes) {
            S.log(
              `La dimensión (${relevantWaifuDim}px) supera el objetivo (${targetRes}px). Aplicando downscale (INTER_AREA)...`,
              "info",
              MODE,
            );
            await S.yieldToUI(10);

            const scaleFactor = targetRes / relevantWaifuDim;
            const finalW = Math.round(waifuW * scaleFactor);
            const finalH = Math.round(waifuH * scaleFactor);

            let srcMat = null;
            let dstMat = null;
            try {
              srcMat = cv.imread(currentCanvas);
              dstMat = new cv.Mat();
              cv.resize(
                srcMat,
                dstMat,
                new cv.Size(finalW, finalH),
                0,
                0,
                cv.INTER_AREA,
              );

              finalCanvas = document.createElement("canvas");
              finalCanvas.width = finalW;
              finalCanvas.height = finalH;
              cv.imshow(finalCanvas, dstMat);
            } finally {
              S.safeDeleteCvObjects(srcMat, dstMat);
            }

            wasProcessed = true;
            S.log(`Downscale completado a: ${finalW}x${finalH}`, "success", MODE);
          } else {
            S.log(
              `La dimensión (${relevantWaifuDim}px) es <= al objetivo (${targetRes}px). No se requiere downscale.`,
              "success",
              MODE,
            );
          }

          let finalBlob;
          let finalSize;
          let finalDataUrl;
          let finalResString;

          if (wasProcessed) {
            S.log("Codificando archivo resultante...", "info", MODE);
            await S.yieldToUI(10);

            const finalCtx = finalCanvas.getContext("2d", {
              willReadFrequently: true,
            });
            const hasAlpha = hasTransparency(
              finalCtx,
              finalCanvas.width,
              finalCanvas.height,
            );

            let mimeType;
            let quality;
            if (hasAlpha) {
              mimeType = "image/png";
              quality = undefined;
              S.log(
                "Se detectó transparencia. Exportando como PNG (Lossless).",
                "info",
                MODE,
              );
            } else {
              mimeType = "image/jpeg";
              quality = 1.0;
              S.log(
                "Imagen opaca. Exportando como JPG al 100% (Máxima calidad).",
                "info",
                MODE,
              );
            }

            finalBlob = await canvasToBlobAsync(finalCanvas, mimeType, quality);
            finalSize = finalBlob.size;
            finalDataUrl = URL.createObjectURL(finalBlob);
            finalResString = `${finalCanvas.width}x${finalCanvas.height}`;
          } else {
            finalBlob = item.file;
            finalSize = item.size;
            finalDataUrl = origDataUrl;
            finalResString = `${origW}x${origH}`;
            S.log(
              "La imagen se mantuvo intacta y no se re-codificó.",
              "success",
              MODE,
            );
          }

          totalFinalSize += finalSize;

          const resData = {
            id: item.id,
            name: item.name,
            originalSize: item.size,
            originalRes: `${origW}x${origH}`,
            finalSize,
            finalRes: finalResString,
            blob: finalBlob,
            originalDataUrl: origDataUrl,
            finalDataUrl,
          };

          processedResults.push(resData);

          const imgThumb = document.querySelector(
            `#item-row-${item.id} .result-thumb`,
          );
          if (imgThumb) imgThumb.src = finalDataUrl;

          if (metaDiv) {
            metaDiv.innerHTML = "";
            metaDiv.appendChild(document.createTextNode("Original: "));
            const origResStrong = document.createElement("strong");
            origResStrong.textContent = resData.originalRes;
            metaDiv.appendChild(origResStrong);
            metaDiv.appendChild(
              document.createTextNode(
                ` (${S.formatBytes(resData.originalSize)})`,
              ),
            );
            metaDiv.appendChild(document.createElement("br"));
            metaDiv.appendChild(document.createTextNode("Final: "));
            const finalResStrong = document.createElement("strong");
            finalResStrong.textContent = resData.finalRes;
            metaDiv.appendChild(finalResStrong);
            metaDiv.appendChild(
              document.createTextNode(
                ` (${S.formatBytes(resData.finalSize)})`,
              ),
            );
          }

          if (actionsDiv) {
            const btnCompare = document.createElement("button");
            btnCompare.type = "button";
            btnCompare.className = "btn btn-secondary btn-sm";
            btnCompare.textContent = "Comparar";
            btnCompare.addEventListener("click", () => openCompareModal(resData));

            const btnDelete = document.createElement("button");
            btnDelete.type = "button";
            btnDelete.className = "btn btn-danger btn-sm";
            btnDelete.textContent = "Eliminar";
            btnDelete.addEventListener("click", () => removeResult(item.id));

            actionsDiv.appendChild(btnCompare);
            actionsDiv.appendChild(btnDelete);
          }
        } catch (e) {
          S.log(`Error procesando ${item.name}: ${e.message}`, "error", MODE);
          if (metaDiv) {
            metaDiv.innerHTML = "";
            const errSpan = document.createElement("span");
            errSpan.className = "result-error";
            errSpan.textContent = "Error al procesar";
            metaDiv.appendChild(errSpan);
          }
          if (actionsDiv) {
            const btnDelete = document.createElement("button");
            btnDelete.type = "button";
            btnDelete.className = "btn btn-danger btn-sm";
            btnDelete.textContent = "Eliminar";
            btnDelete.addEventListener("click", () => removeResult(item.id));
            actionsDiv.appendChild(btnDelete);
          }
        }
      }

      S.log("\nProcesamiento por lotes finalizado.", "success", MODE);

      if (summaryBox) {
        summaryBox.innerHTML = `
          <div class="summary-stats">
            <div class="summary-stat-item">Procesadas: <strong class="summary-success">${processedResults.length}</strong> / ${filesList.length}</div>
            <div class="summary-stat-item">Objetivo: <strong>${targetRes}px</strong></div>
            <div class="summary-stat-item">Original: <strong>${S.formatBytes(totalOriginalSize)}</strong></div>
            <div class="summary-stat-item">Final: <strong>${S.formatBytes(totalFinalSize)}</strong></div>
          </div>
        `;
        hasSummary = true;
        if (S.getActiveMode() === MODE) {
          summaryBox.style.display = "block";
        }
      }
    } finally {
      S.setBusy(false);
      syncButtonsState();
    }
  }

  // ────────────────────────────────────────────────────────────────────────────
  // DESCARGA (ARCHIVO ÚNICO O ZIP)
  // ────────────────────────────────────────────────────────────────────────────

  async function downloadResults() {
    const S = window.AppShared;
    if (processedResults.length === 0) return;

    if (processedResults.length === 1) {
      const res = processedResults[0];
      const a = document.createElement("a");
      a.href = res.finalDataUrl;
      a.download = res.name;
      a.click();
      return;
    }

    if (typeof JSZip === "undefined") {
      alert("La librería JSZip no está disponible.");
      return;
    }

    const btnDownload = document.getElementById("btn-download-batch");
    if (btnDownload) btnDownload.disabled = true;
    S.log("Empaquetando imágenes en archivo ZIP...", "info", MODE);
    await S.yieldToUI(10);

    try {
      const zip = new JSZip();
      processedResults.forEach((res) => {
        zip.file(res.name, res.blob, { compression: "STORE" });
      });

      const content = await zip.generateAsync({ type: "blob" });
      const url = URL.createObjectURL(content);
      const a = document.createElement("a");
      a.href = url;
      a.download = "imagenes_escaladas.zip";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      S.log("Descarga ZIP iniciada.", "success", MODE);
    } finally {
      if (btnDownload) btnDownload.disabled = processedResults.length === 0;
    }
  }

  // ────────────────────────────────────────────────────────────────────────────
  // MODAL DE COMPARACIÓN A PANTALLA COMPLETA
  // ────────────────────────────────────────────────────────────────────────────

  function setupCompareModal() {
    const S = window.AppShared;
    const modal = document.getElementById("compare-modal");
    const btnClose = document.getElementById("compare-modal-close");

    modalViewer = S.createCompareViewer({
      viewerEl: document.getElementById("modal-compare-viewer"),
      panZoomEl: document.getElementById("modal-viewer-pan-zoom"),
      handleEl: document.getElementById("modal-compare-handle"),
      imgBeforeEl: document.getElementById("modal-img-before"),
      imgAfterEl: document.getElementById("modal-img-after"),
      resetBtnEl: document.getElementById("btn-modal-reset-view"),
    });

    const close = () => {
      if (modal) modal.style.display = "none";
      activeModalRes = null;
    };

    if (btnClose) btnClose.addEventListener("click", close);

    window.addEventListener("click", (e) => {
      if (e.target === modal) close();
    });

    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && modal && modal.style.display === "flex") {
        close();
      }
    });

    window.addEventListener("resize", () => {
      if (modal && modal.style.display === "flex" && activeModalRes && modalViewer) {
        modalViewer.fitAndCenter(0.95);
      }
    });
  }

  function openCompareModal(res) {
    const S = window.AppShared;
    const modal = document.getElementById("compare-modal");
    const title = document.getElementById("compare-title");
    const infoBefore = document.getElementById("compare-info-before");
    const infoAfter = document.getElementById("compare-info-after");

    if (!modal || !res) return;

    activeModalRes = res;
    if (title) title.innerText = `Comparando: ${res.name}`;
    if (infoBefore) {
      infoBefore.innerHTML = `${res.originalRes} &bull; ${S.formatBytes(res.originalSize)}`;
    }
    if (infoAfter) {
      infoAfter.innerHTML = `${res.finalRes} &bull; ${S.formatBytes(res.finalSize)}`;
    }

    modal.style.display = "flex";

    requestAnimationFrame(() => {
      if (modalViewer) {
        modalViewer.setImages(res.originalDataUrl, res.finalDataUrl, {
          fitMargin: 0.95,
        });
      }
    });
  }

  window.addEventListener("DOMContentLoaded", init);

  return {
    processBatch,
  };
})();
