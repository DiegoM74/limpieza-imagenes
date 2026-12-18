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
- `download_models.py`: Script en Python para descargar y filtrar los modelos ONNX esenciales de Waifu2x (`cunet`, `upconv_7`, `utils`) en `public/models/waifu2x/`.
- `public/index.html`: Estructura HTML única de la aplicación web (SPA estática para Cloudflare Pages). Implementa cabecera `.appHeader` (`banner`) fuera de `<main class="mainContainer">` con selector de modo (`Limpieza de Portadas` / `Escalado por Lotes`), flujo adaptativo `1 → 2 → 3` con `<fieldset>`/`<legend>`, `<output>`, `<progress>` y `<pre role="log">`, bloque Waifu2x compartido, modales `<dialog closedby="any">` nativos, scripts con `defer` y SRI (`integrity="sha384-..."`) en CDNs versionados, y pie `.appFooter`.
- `public/_headers`: Cabeceras HTTP de seguridad para Cloudflare Pages (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Cross-Origin-Opener-Policy`, `Permissions-Policy`).
- `public/css/style.css`: Hoja de estilos en modo oscuro exclusivo basada en `DESIGN.md`, con tokens y selectores en `camelCase`, tipografía _Inter_ (Google Fonts), contenedor `--containerMaxWidth: 1080px`, `scrollbar-gutter: stable` con contención vía `overscroll-behavior: contain` en `:modal`/`::backdrop`, responsividad (`768px`, `680px`, `480px`), `(hover: hover) and (pointer: fine)` y soporte para `prefers-reduced-motion`, `prefers-reduced-transparency`, `prefers-contrast: more` y `forced-colors: active`.
- `public/js/shared.js`: Núcleo compartido (`window.AppShared`). Gestiona el selector de modo con navegación por teclado (`ArrowLeft`/`ArrowRight`/`Home`/`End`), el bloqueo de cambios durante el procesamiento, el historial de consola independiente por modo, la persistencia independiente de opciones Waifu2x por modo, la inicialización única de OpenCV.js vía `addEventListener`, la gestión de diálogos animados (`openDialog`, `closeDialog`, `bindDialogDismiss`, `showCustomConfirm`) con transición top-layer y fallback `data-closing`, utilidades (`yieldToUI` con `scheduler.yield()`, `formatBytes`, `safeDeleteCvObjects`) y el componente reutilizable `createCompareViewer` basado en Pointer Events y teclado.
- `public/js/cleaner.js`: Lógica del modo **Limpieza de Portadas** (`window.CleanerTool`): carga de 3 entradas, editor interactivo de máscara (`#maskModal`), alineación ORB + homografía RANSAC, ajuste de color, mezcla final y exportación PNG vía `UPNG.js`.
- `public/js/upscaler.js`: Lógica del modo **Escalado por Lotes** (`window.UpscalerTool`): carga múltiple, ejecución por lotes en `Waifu2xEngine`, downscale con `cv.INTER_AREA`, codificación selectiva (PNG lossless, JPG al 100% u original intacto), empaquetado `.zip` (`JSZip`) y diálogo comparador a pantalla completa (`#compareModal`).
- `public/js/guide.js`: Definición estructurada y renderizado dinámico del diálogo de ayuda (`#guideModal`, `window.AppGuide`), con filtro entre `Modo actual` y `Ver todas` y navegación focalizada.
- `public/js/waifu2x-engine.js`: Motor de super-resolución y reducción de ruido 100% Client-Side mediante ONNX Runtime Web (WebGPU/WASM), expuesto en `window.Waifu2xEngine`.
- `public/img/icons.svg` y `public/img/favicon.ico`: Sprite SVG con símbolos vectoriales nombrados en `camelCase` (`#coverIcon`, `#cleanIcon`, `#maskIcon`, `#upscaleIcon`, `#trashIcon`, `#downloadIcon`, `#resetIcon`, `#brushIcon`, `#eraserIcon`, `#infoIcon`, `#panIcon`, `#closeIcon`, `#compareArrowsIcon`, `#githubIcon`) y favicon.
- `public/models/waifu2x/`: Modelos ONNX locales utilizados por `Waifu2xEngine`.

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

### 3. Algoritmo de Alineación por Homografía (`cleaner.js`)

- Implementa **ORB** configurado con hasta 10,000 puntos clave (`new cv.ORB(10000)`) para asegurar densidad de características suficiente en portadas de alta resolución.
- **Procesamiento Asíncrono en Tiempo Real**: La ejecución de `processImages` en `CleanerTool` es asíncrona (`async/await`) y cede el hilo principal mediante `AppShared.yieldToUI`, permitiendo renderizar el log de consola en tiempo real.
- **Interruptores de Alineación**:
  - `paramHomography`: Deforma la perspectiva de la imagen limpia generada por IA para encajar los puntos clave con la portada original.
  - `paramMaskPriority`: Dilata una **Zona de Contexto** multi-región alrededor de todas las zonas blancas de la máscara y prioriza los puntos clave cercanos para calcular la Homografía exactamente alrededor de las áreas a sustituir.
  - `paramFallbackDirect`: Controla el fallback a **Matriz de Alineación Directa (1:1 / Escalado)** cuando la homografía no es válida o faltan puntos (desactivado por defecto).
- **Proceso**:
  1. Carga de la Máscara y generación de la **Zona de Contexto dilatada** (`cv.dilate`).
  2. Conversión de la Portada Original y la Imagen Limpia a escala de grises (`cv.COLOR_RGBA2GRAY`).
  3. Detección de puntos clave y descriptores con `cv.ORB(10000)`.
  4. Coincidencia con `cv.BFMatcher` usando distancia de Hamming (`cv.NORM_HAMMING`).
  5. Filtrado de matches mediante el Test de Razón de Lowe (límite `0.80`) y clasificación según su proximidad a la Zona de Contexto de la Máscara.
  6. Cálculo de la matriz homográfica con `cv.findHomography` usando `cv.RANSAC` (umbral `5.0`).
  7. Validación de inliers ($\ge 4$) y aplicación de la homografía $H$ (con fallback directo 1:1 solo si `paramFallbackDirect` está activado).
  8. Transformación de perspectiva de la imagen limpia con `cv.warpPerspective` usando interpolación lineal (`cv.INTER_LINEAR`).

### 4. Métodos de Ajuste de Color (`cleaner.js`)

- Los modos **Ajuste General** (`paramColorMatch`) y **Ajuste Local** (`paramColorLocal`) son mutuamente exclusivos en la interfaz.
- **Estadísticas (Stats)**: Coincidencia de media y desviación estándar canal por canal en espacio RGB.
- **Reinhard**: Igualación de media y desviación estándar en el espacio perceptual Lab (`cv.COLOR_RGB2Lab` y vuelta).
- **LUT (Histogram Matching)**: Mapeo de histogramas mediante igualación de la función de distribución acumulada (CDF) vía `cv.calcHist` y `cv.LUT`.
- **Modo Local (`paramColorLocal`)**:
  1. Dilata la máscara usando un kernel de unos (`cv.dilate`) del tamaño indicado en `paramDilate`.
  2. Resta la máscara original a la dilatada para obtener un **anillo de contexto de fondo**.
  3. Calcula las estadísticas de color únicamente sobre ese anillo de contexto.
  4. Aplica la corrección de color e inserta (`copyTo`) únicamente en los píxeles internos de la máscara original.

### 5. Mezcla Final y Compresión de Descarga (`cleaner.js`)

- Aplica un difuminado gaussiano (`cv.GaussianBlur`) sobre la máscara gris (`maskGray`) usando `paramBlur`.
- La mezcla final opera sobre arrays `Uint8ClampedArray` con la fórmula:
  $$\text{Resultado} = \text{Original} \times (1 - M) + \text{LimpiaAlineadaCorregida} \times M$$
  donde $M$ es el valor del píxel de la máscara difuminada normalizado $[0, 1]$.
- **Exportación PNG Optimizado**: Utiliza `UPNG.js` asistida por `pako` para codificar la imagen restaurada final (`portada_limpia_restaurada.png`).

### 6. Editor de Máscara Interactivo (`cleaner.js`)

- **Estructura**: Un wrapper `.canvasWrapper` dentro de `.editorCanvasContainer` cuyas dimensiones visibles se calculan dinámicamente al abrir `<dialog id="maskModal">` (`container.clientWidth` / `clientHeight`).
- **Zoom y Pan**: Modifican `translate(editorPanX, editorPanY) scale(editorScale)` mediante rueda del ratón, arrastre con botón derecho o central, herramienta Mover, barra espaciadora o gesto táctil.
- **Conversión de Coordenadas**: Las coordenadas de pantalla se transforman al espacio local del canvas restando el desplazamiento, dividiendo entre `editorScale` y escalando a la resolución nativa de `paintCanvas`.
- **Edición de Máscaras Opacas**: Si una máscara subida externamente no tiene canal alfa, los píxeles oscuros ($R,G,B < 50$) se convierten a transparente y los claros a blanco sólido.
- **Deshacer (Undo)**: Soporta `Ctrl+Z` / `Cmd+Z` mediante `undoStack` con un máximo de `25` capturas `getImageData` (solo cuando `#maskModal` está abierto y `#confirmModal` cerrado).
- **Confirmación Integrada**: El borrado total (`#editorClear`) utiliza el diálogo personalizado `<dialog id="confirmModal">` mediante `AppShared.showCustomConfirm`.
- **Estabilidad del Slider**: Rango de opacidad con paso `0.1` y etiqueta formateada con `toFixed(1)` de ancho fijo en CSS.

### 7. Visor Comparador Reutilizable (`shared.js`)

- `AppShared.createCompareViewer` gestiona tanto el visor inline de **Limpieza de Portadas** (`#cleanerCompareViewer`) como el visor en diálogo a pantalla completa de **Escalado por Lotes** (`#compareModal` / `#modalCompareViewer`).
- El manejador `.compareHandle` es hijo estático de `.compareViewer` con `role="slider"` enfocable (`tabindex="0"`), permitiendo arrastrar el divisor y hacer zoom/paneo 1:1 mediante **Pointer Events** (`pointerdown`, `pointermove`, `pointerup`, `pointercancel` + `setPointerCapture`), protección multi-toque (`activePointerId`) y ajuste fino por teclado (`ArrowLeft`/`ArrowRight`/`Home`/`End`).
- El recorte de la capa superior calcula la coordenada local respecto a `panX`, `scale` y el ancho natural de la imagen resultante, aplicando `clip-path: inset(0 0 0 localPercent%)` acotado a `[0, 100]`.

### 8. Guía Dinámica de Parámetros (`guide.js`)

- `AppGuide` (`public/js/guide.js`) centraliza el contenido de ayuda en `GUIDE_CATEGORIES` y renderiza dinámicamente las tarjetas dentro de `#guideModal` (`#guideCardsContainer`).
- Incluye un filtro entre `Modo actual` y `Ver todas` dentro del diálogo (`#guideFilterGroup`).
- Al hacer clic en cualquier botón `.btnInfoIcon`, `AppGuide.openGuide` abre el diálogo (cambiando el filtro a `all` automáticamente si el destino pertenece al otro modo), aplica `.guideCardHighlight` y realiza un desplazamiento hacia la tarjeta respetando `prefers-reduced-motion`.

### 9. Motor Waifu2x Client-Side (`waifu2x-engine.js`) y Escalador por Lotes (`upscaler.js`)

- **Motor (`public/js/waifu2x-engine.js`)**:
  - Ejecuta redes neuronales Waifu2x (`models-cunet` y `models-upconv_7_anime`) mediante **ONNX Runtime Web** (`ort.webgpu.min.js`) con aceleración **WebGPU** y fallback a **WASM**.
  - Procesa en cuadrículas de teselas (`tileSize: 256`, `overlap: 16`, `margin: 14`) con replicación de bordes y descarte explícito de tensores (`.dispose()`) en cada tesela, manteniendo en memoria `sessionCache` entre pasadas y modos.
  - En **Limpieza de Portadas**, al activar `paramWaifu2x`, `imgClean` se procesa con `Waifu2xEngine` antes de la detección ORB y la homografía.
- **Escalado por Lotes (`public/js/upscaler.js`)**:
  - Gestiona múltiples imágenes en cola (`filesList`), evaluando la orientación de cada archivo (ancho relevante en verticales `origW <= origH`, alto relevante en horizontales) respecto a `paramTargetRes` (por defecto `1400px`).
  - Si la dimensión original ya es $\ge$ `targetRes` (o si `paramWaifu2xScale` es `none`/`1x`), omite `Waifu2xEngine`.
  - Si tras Waifu2x la dimensión relevante supera `targetRes`, reduce proporcionalmente la imagen usando OpenCV `cv.resize` con interpolación `cv.INTER_AREA`.
  - **Codificación Inteligente**: Si la imagen fue procesada, detecta transparencia (`hasTransparency`) para exportar en PNG sin pérdida o en JPG al 100%; si no sufrió modificaciones, conserva el archivo original intacto sin re-codificar.
  - Renderiza el resumen de pesos en `#summaryOutput`, permite comparar cada resultado en `#compareModal` y descarga directamente (1 archivo) o empaquetado en `imagenes_escaladas.zip` mediante `JSZip` (`compression: "STORE"`).
