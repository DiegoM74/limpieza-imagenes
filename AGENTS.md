# Documentación para Agentes de IA (AGENTS.md)

Este documento describe la arquitectura y la lógica interna de la versión web de este proyecto (no del script de consola) para que cualquier modelo de IA pueda comprenderlo y modificarlo de forma inmediata sin necesidad de análisis exploratorio redundante. Para las convenciones visuales, tokens CSS y reglas de interfaz, consulta también `DESIGN.md`.

---

## Objetivo del Proyecto

Suite web estática 100% Client-Side orientada a la restauración y mejora de ilustraciones y portadas de novelas ligeras. Integra dos herramientas en una misma interfaz:

1. **Limpieza de Portadas**: elimina zonas de texto reemplazándolas por áreas correspondientes de una imagen limpia (sin texto). Para preservar el arte original al 100%, modifica únicamente los píxeles demarcados por una máscara, alineando ambas imágenes y ajustando sus colores para que la fusión sea imperceptible.
2. **Escalado por Lotes**: aplica súper-resolución y reducción de ruido mediante Waifu2x por lotes y normaliza cada imagen a una resolución objetivo exacta con OpenCV (`INTER_AREA`).

---

## Estructura de Archivos

- `cover_editor.py`: Script de terminal en Python. Utiliza OpenCV (SIFT + RANSAC) y Pillow para alinear, ajustar el color (Stats, Reinhard, LUT) y aplicar la máscara.
- `public/index.html`: Estructura HTML única de la aplicación web (SPA estática para Cloudflare Pages). Implementa cabecera `.appHeader` (`banner`) fuera de `<main class="mainContainer">` con selector de modo (`Limpieza de Portadas` / `Escalado por Lotes`), flujo adaptativo `1 → 2 → 3` con `<fieldset>`/`<legend>`, `<output>`, `<progress>` y `<pre role="log">`, bloque Waifu2x compartido, modales `<dialog closedby="any">` nativos, scripts con `defer` y SRI (`integrity="sha384-..."`) en CDNs versionados, y pie `.appFooter`.
- `public/_headers`: Cabeceras HTTP de seguridad y aislamiento de origen cruzado para Cloudflare Pages (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy: credentialless` para habilitar `SharedArrayBuffer` / WASM multi-hilo manteniendo compatibilidad con OpenCV.js y CDNs, y `Permissions-Policy`).
- `public/css/style.css`: Hoja de estilos en modo oscuro exclusivo basada en `DESIGN.md`, con tokens y selectores en `camelCase`, tipografía _Inter_ (Google Fonts), contenedor `--containerMaxWidth: 1080px`, `scrollbar-gutter: stable` con contención vía `overscroll-behavior: contain` en `:modal`/`::backdrop`, responsividad (`768px`, `680px`, `480px`), `(hover: hover) and (pointer: fine)` y soporte para `prefers-reduced-motion`, `prefers-reduced-transparency`, `prefers-contrast: more` y `forced-colors: active`.
- `public/js/shared.js`: Núcleo compartido (`window.AppShared`). Gestiona el selector de modo con navegación por teclado (`ArrowLeft`/`ArrowRight`/`Home`/`End`), el bloqueo de cambios durante el procesamiento, el historial de consola independiente por modo, la persistencia independiente de opciones Waifu2x por modo, la inicialización única de OpenCV.js vía `addEventListener`, la gestión de diálogos animados (`openDialog`, `closeDialog`, `bindDialogDismiss`, `showCustomConfirm`) con transición top-layer y fallback `data-closing`, utilidades (`yieldToUI` con `scheduler.yield()`, `formatBytes`, `safeDeleteCvObjects`) y el componente reutilizable `createCompareViewer` basado en Pointer Events y teclado.
- `public/js/cleaner.js`: Lógica del modo **Limpieza de Portadas** (`window.CleanerTool`): carga de 3 entradas con metadatos de resolución, auto-máscara por diferencia perceptual Lab (`ΔE`), editor interactivo de máscara (`#maskModal` con Pincel, Rectángulo, Borrador, Mover, tintes visuales, Undo/Redo, Ver Limpia y descarga PNG), alineación híbrida ORB + pirámide ECC (Afín/Homografía/1:1 + refinamiento local por región + offset manual), ajuste de color por región independiente (`connectedComponentsWithStats`), fusión Gaussiana o Multibanda (Pirámide Laplaciana), visor con modos Divisor/Alternar/Diferencias y exportación PNG sin pérdida vía `UPNG.js`.
- `public/js/upscaler.js`: Lógica del modo **Escalado por Lotes** (`window.UpscalerTool`): carga múltiple, ejecución por lotes en `Waifu2xEngine`, downscale con `cv.INTER_AREA`, codificación selectiva (PNG lossless, JPG al 100% u original intacto), empaquetado `.zip` (`JSZip`) y diálogo comparador a pantalla completa (`#compareModal`).
- `public/js/guide.js`: Definición estructurada y renderizado dinámico del diálogo de ayuda (`#guideModal`, `window.AppGuide`), con filtro entre `Modo actual` y `Ver todas` y navegación focalizada.
- `public/js/waifu2x-engine.js` y `public/js/waifu2x-worker.js`: Motor de super-resolución y reducción de ruido 100% Client-Side expuesto en `window.Waifu2xEngine`, ejecutando ONNX Runtime Web `1.31.1` (WebGPU `high-performance` / WASM) en un Web Worker dedicado con transferencia de buffers sin copia.
- `public/img/icons.svg` y `public/img/favicon.ico`: Sprite SVG con símbolos vectoriales nombrados en `camelCase` (`#coverIcon`, `#cleanIcon`, `#maskIcon`, `#upscaleIcon`, `#trashIcon`, `#downloadIcon`, `#resetIcon`, `#brushIcon`, `#eraserIcon`, `#infoIcon`, `#panIcon`, `#closeIcon`, `#compareArrowsIcon`, `#rectIcon`, `#undoIcon`, `#redoIcon`, `#wandIcon`, `#eyeIcon`, `#layersIcon`, `#chevronRightIcon`, `#chevronLeftIcon`, `#opacityIcon`, `#helpIcon`, `#githubIcon`) y favicon.
- **Modelos ONNX externos (Cloudflare R2):** Alojados en el bucket `waifu2x-models` servido vía `https://waifu2x.kasniaproject.com/onnx_models/` (FP32: `swin_unet/art`, `swin_unet/art_scan`, `cunet/art` y `utils`) y `https://waifu2x.kasniaproject.com/onnx_models_fp16/` (FP16 optimizado para `swin_unet/art` y `swin_unet/art_scan`), descargados bajo demanda y almacenados en caché local con Cache API (`waifu2x-onnx-v1`).

---

## Especificaciones Técnicas de la Aplicación Web

### 1. Arquitectura Modular y Gestión de Modos (`shared.js`)

- **Selector de Modo (`.modeSwitcher`)**: Alterna entre `#tabCleaner` (`cleaner`) y `#tabUpscaler` (`upscaler`) mediante `AppShared.setMode` y actualiza `data-active-mode` para animar `.modeIndicator`. Los bloques específicos de cada herramienta usan el atributo `data-tool` y se ocultan con `.toolHidden`, conservando en memoria las imágenes cargadas, máscaras y resultados de ambos modos.
- **Bloqueo Durante Ejecución (`setBusy`)**: Deshabilita el cambio de modo mientras OpenCV.js o WebGPU están ejecutando un pipeline para evitar accesos concurrentes a memoria WASM o VRAM.
- **Estado Independiente en Bloque Compartido**: La consola `#consoleOutput` mantiene buffers separados por modo (`logsByMode`) y el panel compartido `Optimización Waifu2x` guarda y restaura los valores de escala, ruido y modelo de cada herramienta (`waifu2xStateByMode`).

### 2. Motor de Visión Computacional (OpenCV.js) y Gestión de Memoria WASM

- **Origen**: Carga diferida asíncrona desde `https://docs.opencv.org/4.x/opencv.js`, notificada mediante listeners `load` / `error` registrados sobre `#opencvScript` en `public/js/shared.js`. Al completarse, `markOpenCvReady()` oculta `#loadingOverlay` aplicando `.isHidden`.
- **Representación**: OpenCV.js lee las imágenes del DOM en formato RGBA (`CV_8UC4`).
- **Gestión de Memoria y Resiliencia (`AppShared.safeDeleteCvObjects`)**: Todos los objetos de OpenCV.js (`Mat`, `KeyPointVector`, `MatVector`, `ORB`, `BFMatcher`, `DMatchVector`) están protegidos mediante llamadas de eliminación en bloques `try...finally` para garantizar la liberación completa de memoria en el heap de WebAssembly.

### 3. Algoritmo de Alineación Híbrida ORB + ECC (`cleaner.js`)

- **Pre-normalización sin aliasing:** Si la imagen limpia es mayor que la portada original (incluyendo tras Waifu2x 2x/4x), se normaliza primero a la resolución de la portada mediante `cv.INTER_AREA` (o `cv.INTER_CUBIC` al ampliar). Esto elimina aliasing y garantiza que la validación del determinante (`0.5 < det < 2.0`) sea invariante a diferencias de resolución.
- **Modos de Alineación (`#paramAlignMode`):**
  - `autoEcc` (**Automática Precisa — por defecto**): Etapa 1 gruesa con `cv.ORB(6000)` aplicando la **máscara invertida (`invMask`)** sobre la portada para excluir el texto + `cv.estimateAffine2D` (RANSAC `3.0 px`); Etapa 2 de refinamiento fotométrico subpíxel `cv.findTransformECC` (`cv.MOTION_AFFINE`) en pirámide (`0.25x → 0.5x`) usando `invMask`, con degradación segura automática a ORB o 1:1 si no converge.
  - `homography` (**Perspectiva / Homografía**): Mismo flujo de 2 etapas con `cv.findHomography` y `cv.MOTION_HOMOGRAPHY` (3×3) validando términos proyectivos.
  - `direct` (**Directa 1:1**): Conserva geometría 1:1 sin deformación proyectiva/afín.
- **Refinamiento Local por Región (`#paramLocalRefine`, opcional):** Ejecuta `cv.connectedComponentsWithStats` sobre la máscara y aplica `cv.findTransformECC` (`cv.MOTION_TRANSLATION`, acotado a `±4 px` y correlación $\ge 0.90$) sobre el anillo exterior de cada isla independiente.
- **Ajuste Fino Manual (`#paramOffsetX` / `#paramOffsetY`):** Permite desplazar el parche en pasos de `0.5 px` componiendo una traslación exacta en la matriz final antes del único resampleo (`cv.INTER_CUBIC | cv.WARP_INVERSE_MAP`).

### 4. Ajuste de Color por Región, Alcances e Intensidad (`cleaner.js`)

- **Alcances (`#paramColorScope`):**
  - `perRegion` (**Por Región Independiente — por defecto**): Usa `cv.connectedComponentsWithStats` para ajustar cada bloque de texto con las estadísticas de su propio anillo exterior (`dilate(isla, dilatePx) & ~maskGlobal`) y escribe el resultado incluyendo el margen de difuminado (`ceil(blurSigma * 3) + 4 px`) para evitar halos en los bordes.
  - `ring` (**Anillo Unificado**): Calcula sobre el anillo exterior conjunto alrededor de toda la máscara.
  - `global` (**Global sin texto**): Calcula sobre `invMask` excluyendo todo el texto.
  - `none` (**Desactivado**): Mantiene el color original de la imagen limpia.
- **Métodos (`#paramMethod`):** Estadísticas RGB (`stats`), Reinhard en espacio perceptual Lab (`reinhard`) y mapeo de histogramas CDF (`lut`), modulables con `#paramColorStrength` (`0–100%`).

### 5. Expansión de Máscara, Fusión y Exportación PNG (`cleaner.js`)

- **Expansión/Contracción (`#paramMaskExpand`):** Aplica morfología elíptica (`cv.dilate` / `cv.erode`, `-10` a `+25 px`) antes del difuminado.
- **Modos de Fusión (`#paramBlendMode`):**
  - `gaussian`: Difuminado gaussiano (`cv.GaussianBlur`) con `paramBlur` y mezcla alfa exacta que deja intactos los píxeles donde `blurredMask === 0`.
  - `multiband`: Pirámide Laplaciana de 4 niveles (`cv.pyrDown` / `cv.pyrUp` con padding reflectante), acotada estrictamente a una zona segura alrededor de la máscara para garantizar 0 píxeles alterados en el resto del arte.
- **Exportación PNG Sin Pérdida:** Codifica con `UPNG.js` + `pako` y hereda el nombre base del archivo original (`<nombre>_limpia.png`). La vista previa del visor utiliza `ObjectURL` PNG sin recompresión JPEG.

### 6. Auto-Máscara por Diferencia (Histéresis) y Editor con Carriles Laterales (`cleaner.js`)

- **Auto-Máscara Lab con Doble Umbral (`#btnAutoMask` y `#editorAutoMask`):** Alinea rápidamente con ECC (`0.5x`), calcula distancia perceptual `ΔE` en espacio `Lab` tras suavizado ligero (`3×3`, `σ = 1.0`) y aplica **histéresis de doble umbral**: semillas fuertes (`Umbral ΔE`, rango `6–50`, apertura mínima `3×3` para preservar trazos finos) combinadas con crecimiento conectado de umbral suave (`Captura de Glow y Trazos`, `0–100%`) acotado alrededor de cada semilla + `Expansión` (`0–60 px`).
- **Editor (`#maskModal`):** Modal casi pantalla completa (`94dvh × min(1280px, 96dvw)`) con cabecera única (`Cancelar`, `Guardar Máscara`, popover `?` de atajos) y **dos carriles laterales independientes** (`56 px` colapsados a iconos → `196 px` expandidos individualmente como overlay `--surfaceGlass` sin desplazar la portada; dock horizontal inferior en móvil `<= 768px`). Los sliders y selectores (`Tamaño` `2–300 px` + presets rápidos, `Opacidad`, `Tinte` Magenta/Cian/Verde/Blanco, `Auto-detectar`) abren como **flyouts flotantes `popover="auto"`** al hacer clic/toque, cerrándose automáticamente al pintar o hacer clic fuera. Incluye `Pincel`, `Rectángulo`, `Borrador`, `Mover`, `Undo`/`Redo` (`25` estados), `Ver Limpia`, descarga PNG y exportación canónica blanco sólido + alfa transparente.

### 7. Visor Comparador Reutilizable (`shared.js`)

- `AppShared.createCompareViewer` gestiona tanto el visor inline de **Limpieza de Portadas** (`#cleanerCompareViewer`) como el visor a pantalla completa de **Escalado por Lotes** (`#compareModal`).
- Soporta tres modos de inspección (`setViewMode`): `split` (deslizador con `clip-path` complementario en ambas imágenes para evitar superposición de transparencia/glow en PNGs), `toggle` (alternancia rápida Original ↔ Resultado ocultando la capa inactiva mediante botón o tecla `Espacio`) y `diff` (mapa de diferencias amplificado `×4`), además de mostrar la barra de diagnóstico `#cleanerStatsBar` con correlación ECC, desfase y porcentaje de píxeles modificados.

### 8. Guía Dinámica de Parámetros (`guide.js`)

- `AppGuide` (`public/js/guide.js`) centraliza el contenido de ayuda en `GUIDE_CATEGORIES` y renderiza dinámicamente las tarjetas dentro de `#guideModal` (`#guideCardsContainer`).
- Incluye un filtro entre `Modo actual` y `Ver todas` dentro del diálogo (`#guideFilterGroup`).
- Al hacer clic en cualquier botón `.btnInfoIcon`, `AppGuide.openGuide` abre el diálogo (cambiando el filtro a `all` automáticamente si el destino pertenece al otro modo), aplica `.guideCardHighlight` y realiza un desplazamiento hacia la tarjeta respetando `prefers-reduced-motion`.

### 9. Motor Waifu2x Client-Side (`waifu2x-engine.js`) y Escalador por Lotes (`upscaler.js`)

- **Motor (`public/js/waifu2x-engine.js` + `public/js/waifu2x-worker.js`)**:
  - Ejecuta redes neuronales Waifu2x en un **Web Worker dedicado** mediante **ONNX Runtime Web `1.31.1`** (`ort.webgpu.min.js`) con aceleración **WebGPU (`powerPreference: "high-performance"`, `graphOptimizationLevel: "all"`)** y fallback automático a **WASM multi-hilo** (habilitado vía `COOP: same-origin` + `COEP: credentialless`, ajustando `numThreads` a núcleos físicos estimados hasta 6 hilos para evitar contención SMT), manteniendo el hilo principal fluido (~60+ FPS) y actualizando la línea de progreso en sitio (`AppShared.logProgress`). Cuando el adaptador WebGPU soporta `shader-f16`, selecciona automáticamente los modelos **FP16** (`onnx_models_fp16/`, ~8.6–9.6 MB) para `swin_unet_art` y `swin_unet_art_scan` con guardia anti-NaN y fallback transparente a **FP32** (`onnx_models/`), mientras `cunet_art` permanece en FP32. Todos los pesos se descargan bajo demanda desde Cloudflare R2 y se almacenan en `Cache API` (`waifu2x-onnx-v1`).
  - Modelos disponibles: `swin_unet_art` (**Swin-UNet Art** — principal/recomendado, con `1x`, `2x` y **`4x` nativo en una pasada**), `swin_unet_art_scan` (**Swin-UNet Art Scan** — scans/manga/compresión alta, `1x`/`2x`/`4x` nativo) y `cunet_art` (**CUNet Art** — rápido/ligero para CPU/WASM, `1x`/`2x` y `4x` en doble pasada).
  - Niveles de reducción de ruido: `none` (`Ninguno`), `0` (`Muy leve`), `1` (`Leve`), `2` (`Recomendado`) y `3` (`Fuerte`).
  - Procesa con **teselado adaptativo** por eje (`400`/`304`/`256`/`160`/`112` en WebGPU FP16; `304`/`256`/`160`/`112` en WebGPU FP32; `160`/`112` en WASM, recortando automáticamente las teselas de borde a dimensiones válidas `(dim - 16) % 48 === 0` desde `64 px` en Swin-UNet o múltiplos de 4 en CUNet para minimizar relleno desperdiciado), reutilización del buffer `Float32Array` de entrada, escritura directa de salida sin copia intermedia, fusión lineal bilineal en el solapamiento (`blendIn = 8`), preservación automática del canal alfa (pre-sangrado RGB sin halos + recomposición alfa), salto de teselas fuera de ROI (`roiMask`), descarte explícito de tensores (`.dispose()`), degradación de tesela/backend ante errores y caché LRU de sesiones con liberación explícita (`session.release()`).
  - En **Limpieza de Portadas**, al activar `paramWaifu2x`, soporta escala `auto` (calcula `1x`/`2x`/`4x` comparando la imagen limpia con la portada original), `1x` (solo reducción de ruido), `2x` y `4x`. Cuando `colorScope !== "global"`, ejecuta primero la alineación ORB + ECC sobre la imagen limpia original, proyecta la máscara dilatada al espacio de `imgClean` (`buildCleanRoiMask`) y corre Waifu2x **solo sobre las teselas que intersectan el parche**, aplicando después el único resampleo final con la misma matriz exacta.
- **Escalado por Lotes (`public/js/upscaler.js`)**:
  - Gestiona múltiples imágenes en cola (`filesList`), evaluando la orientación de cada archivo (ancho relevante en verticales `origW <= origH`, alto relevante en horizontales) respecto a `paramTargetRes` (por defecto `1400px`).
  - Soporta escala `auto` (por defecto): omite Waifu2x si la dimensión original ya es $\ge$ `targetRes`, elige `2x` si duplicar alcanza `targetRes`, o elige `4x` si necesita mayor ampliación. También soporta `1x` (solo reducción de ruido incluso si la imagen ya cumple `targetRes`), `2x` y `4x`.
  - Si tras Waifu2x la dimensión relevante supera `targetRes`, reduce proporcionalmente la imagen usando OpenCV `cv.resize` con interpolación `cv.INTER_AREA`.
  - **Codificación Inteligente**: Si la imagen fue procesada, detecta transparencia (`hasTransparency`) para exportar en PNG sin pérdida o en JPG al 100%; si no sufrió modificaciones, conserva el archivo original intacto sin re-codificar.
  - Renderiza el resumen de pesos en `#summaryOutput`, permite comparar cada resultado en `#compareModal` y descarga directamente (1 archivo) o empaquetado en `imagenes_escaladas.zip` mediante `JSZip` (`compression: "STORE"`).
