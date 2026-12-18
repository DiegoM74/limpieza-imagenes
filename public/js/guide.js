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
      id: "catColor",
      title: "Ajuste y Corrección de Color",
      modes: ["cleaner"],
      cards: [
        {
          id: "guideColorMatch",
          header: "Modos de Ajuste de Color (General vs. Local)",
          badge: "Seleccionar uno",
          desc: "Determina el área de referencia donde se analiza y corrige el color. Son opciones complementarias y mutuamente exclusivas.",
          subcards: [
            {
              id: "guideColorMatchSub",
              title: "1. Ajuste General (Color Match)",
              badge: "Por defecto",
              desc: "Iguala la media y desviación estándar de color de toda la imagen limpia para coincidir con la portada original.",
              tags: [
                {
                  type: "pro",
                  label: "Pros:",
                  text: "Corrige diferencias globales de brillo o tonalidad (más fría/cálida) causadas por la IA.",
                },
                {
                  type: "con",
                  label: "Contras:",
                  text: "En ilustraciones con fondos muy heterogéneos, puede alterar tonos fuera del texto.",
                },
              ],
            },
            {
              id: "guideColorLocal",
              title: "2. Ajuste Local (Dentro de Máscara)",
              desc: "Toma como referencia los píxeles del anillo adyacente al texto y aplica la corrección exclusivamente dentro de la máscara.",
              tags: [
                {
                  type: "pro",
                  label: "Pros:",
                  text: "Preserva el 100% del arte original fuera del texto y fusiona el parche sobre el fondo inmediato.",
                },
                {
                  type: "con",
                  label: "Contras:",
                  text: "Requiere que el contorno del texto tenga píxeles sanos suficientes de muestra.",
                },
              ],
            },
          ],
        },
        {
          id: "guideMethod",
          header: "Método de Ajuste de Color (Stats, Reinhard, LUT)",
          list: [
            {
              strong: "Estadísticas (Stats - RGB):",
              text: "Ajuste lineal rápido canal por canal. Ideal para diferencias levemente uniformes.",
            },
            {
              strong: "Reinhard (Espacio Lab):",
              text: "Ajuste en espacio perceptual Lab. Separa brillo y color, evitando quemar pieles o degradados.",
            },
            {
              strong: "LUT (Histogram Matching):",
              text: "Igualación no lineal de la curva de histogramas. Ideal cuando la IA alteró contraste o curvas de sombra.",
            },
          ],
        },
        {
          id: "guideDilate",
          header: "Dilación de Contexto (px)",
          desc: "Ancho en píxeles del anillo exterior alrededor del texto usado como muestra de referencia (Default: 20px).",
          tags: [
            {
              type: "pro",
              label: "Recomendación:",
              text: "Aumentar (30-50px) para degradados amplios; reducir si hay otros dibujos pegados al texto.",
            },
          ],
        },
      ],
    },
    {
      id: "catAlignment",
      title: "Alineación y Geometría por Homografía (IA)",
      modes: ["cleaner"],
      cards: [
        {
          id: "guideHomography",
          header: "Deformación por Homografía (Alinear IA - Beta)",
          badge: "Recomendado para IA",
          desc: "Aplica una transformación proyectiva de perspectiva 3x3 calculada mediante RANSAC sobre puntos clave ORB.",
          tags: [
            {
              type: "pro",
              label: "Pros:",
              text: "Encaja automáticamente cambios de zoom, escala o leve distorsión espacial creados por la IA.",
            },
            {
              type: "con",
              label: "Contras:",
              text: "Desactivar solo si usas imágenes idénticas superpuestas 1:1.",
            },
          ],
        },
        {
          id: "guideMaskPriority",
          header: "Priorizar Puntos Cercanos a Máscara (Beta)",
          badge: "Recomendado",
          desc: "Filtra y prioriza los puntos de interés ORB ubicados en el área cercana a todas las regiones de la máscara.",
          tags: [
            {
              type: "pro",
              label: "Pros:",
              text: "Asegura precisión milimétrica de alineación exactamente en las zonas donde se sustituirá el texto.",
            },
          ],
        },
        {
          id: "guideFallbackDirect",
          header: "Permitir Fallback a Alineación Directa (1:1)",
          desc: "Permite sobreposición directa 1:1 sin perspectiva si la homografía detecta pocos puntos (Default: Desactivado).",
          tags: [
            {
              type: "con",
              label: "Advertencia:",
              text: "Mantener desmarcado al usar imágenes de IA, ya que el 1:1 desalineará el parche si hubo cambios de zoom.",
            },
          ],
        },
      ],
    },
    {
      id: "catBlur",
      title: "Suavizado y Bordes de Fusión",
      modes: ["cleaner"],
      cards: [
        {
          id: "guideBlur",
          header: "Difuminado del Borde (Blur px)",
          desc: "Radio de suavizado gaussiano aplicado al contorno de la máscara para fusión (Default: 4px).",
          tags: [
            {
              type: "pro",
              label: "Recomendación:",
              text: "Aumentar (6-10px) si los bordes del parche se notan marcados; reducir si hay trazos finos cerca.",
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
          header: "Aumento de Resolución (Escala 2x / 4x)",
          desc: "Multiplicador de dimensiones para escalar la imagen mediante red neuronal.",
          list: [
            {
              strong: "Ninguno (1x):",
              text: "En limpieza evita escalado; en el escalador por lotes omite el paso neuronal y solo aplica ajuste de resolución si excede el objetivo.",
            },
            {
              strong: "2x (Recomendado):",
              text: "Duplica ancho y alto (4 veces más píxeles). Equilibrio ideal entre velocidad y nitidez.",
            },
            {
              strong: "4x:",
              text: "Cuadruplica dimensiones mediante pasadas secuenciales 2x. Útil para ilustraciones muy pequeñas o impresiones exigentes.",
            },
          ],
        },
        {
          id: "guideWaifu2xNoise",
          header: "Reducción de Ruido (Niveles 1, 2 y 3)",
          desc: "Nivel de eliminación de artefactos JPEG, compresión o distorsión producida por motores de IA.",
          list: [
            {
              strong: "Ninguno:",
              text: "Mantiene la textura y el grano original de la imagen.",
            },
            {
              strong: "Nivel 1:",
              text: "Limpieza leve para imágenes de alta calidad con mínimo ruido.",
            },
            {
              strong: "Nivel 2 (Recomendado):",
              text: "Eliminación equilibrada de artefactos sin perder detalle en líneas finas.",
            },
            {
              strong: "Nivel 3:",
              text: "Limpieza intensa para imágenes con alto nivel de ruido o compresión visible.",
            },
          ],
        },
        {
          id: "guideWaifu2xModel",
          header: "Modelo Waifu2x (models-cunet vs models-upconv_7_anime)",
          list: [
            {
              strong: "models-cunet (Recomendado):",
              text: "Red neuronal convolucional U-Net de alta precisión. Excelente en preservación de detalles, ojos, cabello y coloreado en novelas ligeras e ilustraciones.",
            },
            {
              strong: "models-upconv_7_anime:",
              text: "Modelo clásico UpConv de 7 capas. Más ligero pero menos preciso en degradados complejos.",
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
