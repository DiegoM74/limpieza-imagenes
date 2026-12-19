/**
 * ==============================================================================
 * Guía Dinámica de Parámetros (js/guide.js)
 * ==============================================================================
 * Define los datos de ayuda de ambas herramientas y renderiza el diálogo de guía
 * dinámicamente, con filtrado por herramienta y navegación focalizada.
 * ==============================================================================
 */

window.AppGuide = (function () {
  "use strict";

  const GUIDE_CATEGORIES = [
    {
      id: "catAlignment",
      title: "Alineación Híbrida (ORB + ECC)",
      modes: ["cleaner"],
      cards: [
        {
          id: "guideAlignMode",
          header: "Modo de Alineación",
          badge: "Híbrido ORB + ECC",
          desc: "Determina cómo se encaja geométricamente la imagen limpia (IA) sobre la portada original, ignorando las áreas cubiertas por texto para evitar falsas coincidencias.",
          list: [
            {
              strong: "Automática Precisa (ORB + ECC) [Recomendado]:",
              text: "Combina reescalado INTER_AREA, detección gruesa ORB fuera de la máscara y refinamiento fotométrico subpíxel ECC Afín en pirámide. Corrige cambios de escala, relación de aspecto y micro-desplazamientos.",
            },
            {
              strong: "Perspectiva / Homografía (ORB + ECC):",
              text: "Aplica una matriz proyectiva 3×3 refinada con ECC. Útil si la portada limpia tiene inclinación, recorte asimétrico o deformación de perspectiva.",
            },
            {
              strong: "Directa (1:1):",
              text: "Reescala directamente sin deformación geométrica. Ideal si la imagen limpia proviene del mismo lienzo 1:1 (por ejemplo, editada en Photoshop).",
            },
          ],
          tags: [
            {
              type: "pro",
              label: "Resiliencia automática:",
              text: "Si ECC no converge en una imagen muy plana, degrada automáticamente al encaje grueso ORB o 1:1 sin abortar el proceso.",
            },
          ],
        },
        {
          id: "guideLocalRefine",
          header: "Refinamiento Local por Región (ECC)",
          desc: "Analiza cada zona independiente de la máscara por separado y aplica un micro-desplazamiento de traslación acotado (±4 px) usando el contorno inmediato de esa región.",
          tags: [
            {
              type: "pro",
              label: "Cuándo activarlo:",
              text: "Útil cuando la IA desplazó ligeramente una esquina (por ejemplo, un logo o número de volumen) de forma distinta al resto de la portada.",
            },
            {
              type: "con",
              label: "Precaución:",
              text: "Desactivado por defecto porque en fondos lisos sin textura alrededor del texto no aporta mejora adicional.",
            },
          ],
        },
        {
          id: "guideManualOffset",
          header: "Ajuste Fino Manual (ΔX / ΔY en px)",
          desc: "Desplaza manualmente la imagen limpia alineada en incrementos de 0.5 px en horizontal (X) o vertical (Y).",
          tags: [
            {
              type: "pro",
              label: "Consejo:",
              text: "Úsalo junto con el modo Alternar (Espacio) del visor si notas un salto de 1–2 px en algún trazo fino.",
            },
          ],
        },
      ],
    },
    {
      id: "catColor",
      title: "Ajuste y Corrección de Color",
      modes: ["cleaner"],
      cards: [
        {
          id: "guideColorScope",
          header: "Alcance de Color",
          badge: "Por Región Recomendado",
          desc: "Define qué píxeles sanos de la portada original se usan como referencia para igualar el tono y brillo de la imagen limpia.",
          list: [
            {
              strong: "Por Región Independiente (Recomendado):",
              text: "Detecta cada bloque de texto por separado (título, autor, volumen, logo) y ajusta el color de cada uno usando únicamente su anillo adyacente, extendiendo la corrección sobre el margen de difuminado para evitar halos.",
            },
            {
              strong: "Anillo Unificado:",
              text: "Calcula una sola corrección promediando el contorno alrededor de toda la máscara.",
            },
            {
              strong: "Global (Sin texto):",
              text: "Calcula el balance sobre toda la portada excluyendo las zonas con texto.",
            },
            {
              strong: "Desactivado:",
              text: "Conserva los colores exactos de la imagen limpia sin modificarlos.",
            },
          ],
        },
        {
          id: "guideMethod",
          header: "Método de Ajuste de Color (Stats, Reinhard, LUT)",
          list: [
            {
              strong: "Estadísticas (Stats - RGB):",
              text: "Ajuste lineal rápido canal por canal. Equilibrio excelente en la mayoría de portadas.",
            },
            {
              strong: "Reinhard (Espacio Lab):",
              text: "Ajuste en espacio perceptual Lab. Separa luminosidad y cromaticidad, evitando alterar tonos de piel o degradados suaves.",
            },
            {
              strong: "LUT (Histogram Matching):",
              text: "Igualación no lineal de histogramas. Recomendado si la IA cambió el contraste o las curvas de sombra.",
            },
          ],
        },
        {
          id: "guideDilate",
          header: "Dilación de Contexto (px)",
          desc: "Ancho en píxeles del anillo exterior alrededor de cada bloque de texto usado como muestra de referencia (Default: 20 px).",
          tags: [
            {
              type: "pro",
              label: "Recomendación:",
              text: "Aumentar (30–50 px) en degradados amplios; reducir (10–15 px) si hay cambios bruscos de color pegados al texto.",
            },
          ],
        },
        {
          id: "guideColorStrength",
          header: "Intensidad de Color (%)",
          desc: "Controla cuánto del ajuste de color calculado se mezcla sobre la imagen limpia (Default: 100%).",
          tags: [
            {
              type: "pro",
              label: "Cuándo bajarlo:",
              text: "Bajar al 40–70% si un objeto de color muy saturado junto al texto sesga ligeramente el tono del parche.",
            },
          ],
        },
      ],
    },
    {
      id: "catBlur",
      title: "Fusión, Bordes y Auto-Máscara",
      modes: ["cleaner"],
      cards: [
        {
          id: "guideMaskExpand",
          header: "Expansión de Máscara (px)",
          desc: "Expande (valores positivos) o contrae (valores negativos) la máscara morfológicamente antes de fusionar, sin tener que reabrir el editor (Default: 0 px).",
          tags: [
            {
              type: "pro",
              label: "Uso rápido:",
              text: "Aumentar a +3/+6 px si quedaron restos de resplandor exterior o sombras de las letras alrededor del contorno.",
            },
          ],
        },
        {
          id: "guideBlur",
          header: "Difuminado del Borde (Blur px)",
          desc: "Radio de suavizado gaussiano aplicado al contorno de la máscara para lograr una transición imperceptible (Default: 4 px).",
          tags: [
            {
              type: "pro",
              label: "Recomendación:",
              text: "Subir a 6–10 px si el corte se nota; bajar a 1.5–3 px cerca de líneas finas o contornos muy nítidos.",
            },
          ],
        },
        {
          id: "guideBlendMode",
          header: "Modo de Fusión (Gaussiano vs. Multibanda)",
          list: [
            {
              strong: "Difuminado Gaussiano (Estándar):",
              text: "Mezcla alfa clásica rápida y predecible. Garantiza 0 píxeles modificados fuera del radio de blur.",
            },
            {
              strong: "Multibanda (Pirámide Laplaciana):",
              text: "Combina iluminación y degradados a frecuencias bajas con un radio más suave mientras mantiene nítido el trazo fino en el borde, acotando estrictamente los cambios a la zona de máscara.",
            },
          ],
        },
      ],
    },
    {
      id: "catUpscalerTarget",
      title: "Resolución Objetivo y Escalado por Lotes",
      modes: ["upscaler"],
      cards: [
        {
          id: "guideTargetRes",
          header: "Resolución Objetivo (px)",
          badge: "Ajuste inteligente",
          desc: "Define la dimensión mínima deseada según la orientación de cada imagen en el lote (Default: 1400px):",
          list: [
            {
              strong: "Imágenes verticales (ancho <= alto):",
              text: "Se garantiza que el ancho alcance el valor indicado.",
            },
            {
              strong: "Imágenes horizontales (ancho > alto):",
              text: "Se garantiza que el alto alcance el valor indicado.",
            },
            {
              strong: "Downscale con INTER_AREA:",
              text: "Si tras Waifu2x la imagen supera la meta, se reduce con OpenCV INTER_AREA para conservar máxima nitidez; si la original ya cumple o supera la meta, se omite Waifu2x.",
            },
          ],
          tags: [
            {
              type: "pro",
              label: "Exportación sin pérdida innecesaria:",
              text: "Las imágenes con transparencia se guardan en PNG; las opacas en JPG al 100%; y las que no requieren cambios conservan el archivo original intacto.",
            },
          ],
        },
      ],
    },
    {
      id: "catWaifu2x",
      title: "Optimización por IA (Waifu2x Client-Side)",
      modes: ["cleaner", "upscaler"],
      cards: [
        {
          id: "guideWaifu2xExec",
          modes: ["cleaner"],
          header: "Ejecutar Waifu2x en Imagen Limpia",
          badge: "Recomendado para IA",
          desc: "Aplica súper-resolución y eliminación de ruido en la versión limpia generada por IA antes de realizar la alineación y el reemplazo de texto sobre la portada original.",
          tags: [
            {
              type: "pro",
              label: "Pros:",
              text: "100% Client-Side con aceleración WebGPU/WASM. Elimina artefactos de compresión y restaura trazos finos en arte de novelas ligeras.",
            },
            {
              type: "con",
              label: "Contras:",
              text: "Añade unos segundos de cálculo según la resolución.",
            },
          ],
        },
        {
          id: "guideWaifu2xScale",
          header: "Aumento de Resolución (Automático / 1x / 2x / 4x)",
          badge: "Automático Recomendado",
          desc: "Multiplicador de dimensiones para la red neuronal. Los modelos Swin-UNet ejecutan 4x de forma nativa en una sola pasada y preservan automáticamente la transparencia (canal alfa).",
          list: [
            {
              strong: "Automático (Recomendado):",
              text: "En Escalado por Lotes decide por cada imagen si omitir Waifu2x (ya cumple el objetivo), usar 2x o usar 4x para alcanzar la resolución deseada sin sobreescalado innecesario. En Limpieza de Portadas elige 1x, 2x o 4x comparando la imagen limpia contra la portada original.",
            },
            {
              strong: "Solo reducción de ruido (1x):",
              text: "Conserva las dimensiones originales aplicando únicamente eliminación de artefactos y ruido (siempre que la reducción de ruido no sea Ninguno).",
            },
            {
              strong: "2x:",
              text: "Duplica ancho y alto (4 veces más píxeles). Equilibrio ideal entre velocidad y nitidez.",
            },
            {
              strong: "4x:",
              text: "Cuadruplica dimensiones (nativo en una sola pasada con Swin-UNet; doble pasada 2x en CUNet). Útil para ilustraciones o logos pequeños.",
            },
          ],
        },
        {
          id: "guideWaifu2xNoise",
          header: "Reducción de Ruido (Niveles 0, 1, 2 y 3)",
          desc: "Nivel de eliminación de artefactos JPEG, compresión o distorsión producida por motores de IA.",
          list: [
            {
              strong: "Ninguno:",
              text: "Mantiene la textura y el grano original sin aplicar denoise.",
            },
            {
              strong: "Nivel 0 (Muy leve):",
              text: "Limpieza mínima para ilustraciones muy limpias donde solo se desea pulir micro-artefactos sin tocar el trazo.",
            },
            {
              strong: "Nivel 1 (Leve):",
              text: "Limpieza suave para imágenes de alta calidad con ruido ligero.",
            },
            {
              strong: "Nivel 2 (Recomendado):",
              text: "Eliminación equilibrada de artefactos sin perder detalle en líneas finas.",
            },
            {
              strong: "Nivel 3 (Fuerte):",
              text: "Limpieza intensa para imágenes con alto nivel de ruido o compresión visible.",
            },
          ],
        },
        {
          id: "guideWaifu2xModel",
          header: "Modelo Waifu2x (Swin-UNet Art, Art Scan y CUNet)",
          badge: "Descarga con caché",
          desc: "Los modelos ONNX se descargan bajo demanda desde Cloudflare R2 (usando automáticamente precisión FP16 en GPUs WebGPU compatibles con fallback a FP32) y quedan guardados en la caché del navegador para ejecuciones posteriores.",
          list: [
            {
              strong: "Swin-UNet Art (Recomendado):",
              text: "Arquitectura moderna Transformer + U-Net con soporte 4x nativo. Máxima fidelidad en trazos finos, ojos, cabello y degradados de novelas ligeras.",
            },
            {
              strong: "Swin-UNet Art Scan (Scans / Manga):",
              text: "Variante Swin-UNet entrenada específicamente para ilustraciones escaneadas, tramas de impresión, manga y compresión agresiva.",
            },
            {
              strong: "CUNet Art (Rápido / Ligero):",
              text: "Red convolucional U-Net clásica más liviana. Recomendada si tu navegador no soporta WebGPU (ejecución por CPU/WASM) o para lotes muy grandes.",
            },
          ],
        },
      ],
    },
  ];

  let currentFilter = "current"; // "current" | "all"
  let modalEl = null;
  let containerEl = null;

  function createEl(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function renderTags(tags) {
    const wrapper = createEl("div", "guideTags");
    tags.forEach((tag) => {
      const tagDiv = createEl(
        "div",
        `tag ${tag.type === "pro" ? "tagPro" : "tagCon"}`,
      );
      const strong = createEl("strong", "", `${tag.label} `);
      tagDiv.appendChild(strong);
      tagDiv.appendChild(document.createTextNode(tag.text));
      wrapper.appendChild(tagDiv);
    });
    return wrapper;
  }

  function renderList(items) {
    const ul = createEl("ul", "guideList");
    items.forEach((item) => {
      const li = createEl("li");
      const strong = createEl("strong", "", `${item.strong} `);
      li.appendChild(strong);
      li.appendChild(document.createTextNode(item.text));
      ul.appendChild(li);
    });
    return ul;
  }

  function renderCard(card) {
    const cardEl = createEl("article", "guideCard");
    cardEl.id = card.id;

    const headerEl = createEl("div", "guideCardHeader");
    headerEl.appendChild(createEl("h4", "", card.header));
    if (card.badge) {
      headerEl.appendChild(
        createEl("span", "badge badgeRecommended", card.badge),
      );
    }
    cardEl.appendChild(headerEl);

    if (card.desc) {
      cardEl.appendChild(createEl("p", "guideDesc", card.desc));
    }

    if (card.subcards) {
      const subContainer = createEl("div", "guideSubgroupContainer");
      card.subcards.forEach((sub, idx) => {
        if (idx > 0) {
          subContainer.appendChild(createEl("div", "guideSubcardDivider"));
        }
        const subEl = createEl("div", "guideSubcard");
        subEl.id = sub.id;

        const subTitle = createEl("div", "guideSubcardTitle");
        subTitle.appendChild(createEl("h5", "", sub.title));
        if (sub.badge) {
          subTitle.appendChild(
            createEl("span", "badge badgeRecommended", sub.badge),
          );
        }
        subEl.appendChild(subTitle);
        subEl.appendChild(createEl("p", "guideDesc", sub.desc));
        if (sub.tags) subEl.appendChild(renderTags(sub.tags));
        subContainer.appendChild(subEl);
      });
      cardEl.appendChild(subContainer);
    }

    if (card.list) {
      cardEl.appendChild(renderList(card.list));
    }

    if (card.tags) {
      cardEl.appendChild(renderTags(card.tags));
    }

    return cardEl;
  }

  function renderGuide() {
    if (!containerEl) return;
    containerEl.replaceChildren();

    const activeMode = window.AppShared.getActiveMode();

    GUIDE_CATEGORIES.forEach((cat) => {
      if (currentFilter === "current" && !cat.modes.includes(activeMode)) {
        return;
      }

      const visibleCards = cat.cards.filter(
        (card) =>
          currentFilter === "all" ||
          !card.modes ||
          card.modes.includes(activeMode),
      );
      if (visibleCards.length === 0) return;

      const catEl = createEl("section", "guideCategory");
      catEl.appendChild(createEl("h3", "guideCategoryTitle", cat.title));
      visibleCards.forEach((card) => {
        catEl.appendChild(renderCard(card));
      });
      containerEl.appendChild(catEl);
    });

    updateFilterButtons();
  }

  function updateFilterButtons() {
    const filterGroup = document.getElementById("guideFilterGroup");
    if (filterGroup) {
      filterGroup.setAttribute("data-active-filter", currentFilter);
    }

    document
      .querySelectorAll(".guideFilterBtn[data-guide-filter]")
      .forEach((btn) => {
        const val = btn.getAttribute("data-guide-filter");
        const isActive = val === currentFilter;
        btn.classList.toggle("active", isActive);
        btn.setAttribute("aria-pressed", isActive ? "true" : "false");
      });
  }

  function openGuide(targetCardId = null) {
    if (!modalEl) return;
    currentFilter = "current";
    renderGuide();

    // Si la tarjeta buscada no aparece bajo el filtro actual, mostramos todas
    if (targetCardId && !document.getElementById(targetCardId)) {
      currentFilter = "all";
      renderGuide();
    }

    window.AppShared.openDialog(modalEl);

    document.querySelectorAll(".guideCard, .guideSubcard").forEach((c) => {
      c.classList.remove("guideCardHighlight");
    });

    if (targetCardId) {
      const targetCard = document.getElementById(targetCardId);
      if (targetCard) {
        targetCard.classList.add("guideCardHighlight");
        const parentCard = targetCard.closest(".guideCard");
        if (parentCard && parentCard !== targetCard) {
          parentCard.classList.add("guideCardHighlight");
        }
        const prefersReduced = window.matchMedia(
          "(prefers-reduced-motion: reduce)",
        ).matches;
        setTimeout(() => {
          targetCard.scrollIntoView({
            behavior: prefersReduced ? "auto" : "smooth",
            block: "center",
          });
        }, 80);
      }
    }
  }

  function closeGuide() {
    if (modalEl) window.AppShared.closeDialog(modalEl);
  }

  function init() {
    modalEl = document.getElementById("guideModal");
    containerEl = document.getElementById("guideCardsContainer");
    const btnOpenGuide = document.getElementById("btnOpenGuide");
    const btnClose = document.getElementById("guideModalClose");
    const btnAccept = document.getElementById("guideModalAccept");

    if (!modalEl || !containerEl) return;

    if (btnOpenGuide) {
      btnOpenGuide.addEventListener("click", () => openGuide());
    }
    if (btnClose) btnClose.addEventListener("click", closeGuide);
    if (btnAccept) btnAccept.addEventListener("click", closeGuide);

    document
      .querySelectorAll(".guideFilterBtn[data-guide-filter]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          currentFilter = btn.getAttribute("data-guide-filter") || "current";
          renderGuide();
        });
      });

    window.AppShared.bindDialogDismiss(modalEl, closeGuide);

    document.querySelectorAll(".btnInfoIcon").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const targetId = btn.getAttribute("data-guide-target");
        openGuide(targetId);
      });
    });
  }

  window.addEventListener("DOMContentLoaded", init);

  return {
    openGuide,
    closeGuide,
  };
})();
