# DESIGN.md ─ Referencia de Diseño e Interfaz

> **Cómo usar este documento:**
>
> 1. Consulta este documento **antes de modificar cualquier archivo de interfaz** (`public/index.html`, `public/css/style.css`, `public/img/icons.svg` o los módulos `public/js/`).
> 2. Mantén actualizado este documento cada vez que añadas o modifiques un componente, regla o token visual.
> 3. Para la lógica interna, pipelines OpenCV.js / Waifu2x y contratos técnicos, consulta `AGENTS.md`.

---

## 1. Dirección e Identidad

- **Filosofía visual:** Estética inspirada en Apple HIG: modo oscuro exclusivo sin tema claro, jerarquía por capas de elevación, tipografía clara con tracking óptico, radios continuos, efecto cristal selectivo (`backdrop-filter`) reservado a capas flotantes/modales y transiciones físicas interrumpibles.
- **Skills de referencia:** `apple-design`, `emil-design-eng`.
- **Acento principal:**
  - `--accentColor: #ff9ac5` | Texto sobre acento: `--accentContrastText: #12070c` (ratio de contraste > 8.5:1).
- **Fondo base oscuro:** `--surfaceBase: #0d0e12` (gris neutro profundo en lugar de negro puro para reducir fatiga visual y distinguir con claridad las capas de elevación).

---

## 2. Tipografía y Espaciado Óptico

- **Familia principal:** `Inter` cargada desde Google Fonts (`https://fonts.googleapis.com/css2?family=Inter:opsz,wght@14..32,400..800&display=swap`), sin fuentes autoalojadas en el repositorio.
- **Tokens tipográficos:**
  - `--fontPrimary: "Inter", -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif;`
  - `--fontMono: "SF Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;`
- **Ajustes OpenType:** `font-feature-settings: "cv02", "cv03", "cv04", "cv11";` aplicados globalmente en `body`, junto con `font-optical-sizing: auto` en el titular `h1`.
- **Tracking óptico:**
  - `--trackingTight: -0.02em` (Headings `h1`, títulos de sección, tarjetas de parámetros y modales).
  - `--trackingNormal: 0em` (Texto base, botones y controles).
  - `--trackingWide: 0.04em` (Badges y etiquetas compactas).
  - `--trackingWider: 0.08em` (Reservado para metadatos o encabezados en mayúsculas).
- **Cifras tabulares:** `font-variant-numeric: tabular-nums` obligatorio en lecturas de sliders, resolución objetivo, pesos de archivo, estadísticas de lote, metadatos del comparador y títulos numerados de sección.

---

## 3. Tokens (`camelCase`)

Todos los valores visuales están centralizados en `:root` dentro de `public/css/style.css` (solo modo oscuro).

### 3.1 Colores, Superficies y Estados

| Token                                                                         | Valor                                                                       | Uso y Semántica                                                                                   |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `--accentColor`                                                               | `#ff9ac5`                                                                   | Color de acento principal (botones primarios, tabs activos, sliders, checks)                      |
| `--accentHover`                                                               | `#ffb3d4`                                                                   | Hover fino sobre acento principal                                                                 |
| `--accentContrastText`                                                        | `#12070c`                                                                   | Texto e iconos de alto contraste sobre `--accentColor`                                            |
| `--accentTint`                                                                | `rgba(255, 154, 197, 0.12)`                                                 | Tinte suave para estados activos, dragover y tarjeta resaltada en guía                            |
| `--accentTintHover`                                                           | `rgba(255, 154, 197, 0.2)`                                                  | Hover sobre superficies tintadas de acento                                                        |
| `--accentBorder`                                                              | `rgba(255, 154, 197, 0.36)`                                                 | Bordes destacados de acento                                                                       |
| `--accentGlow`                                                                | `0 0 0 1px rgba(255, 154, 197, 0.36), 0 8px 24px rgba(255, 154, 197, 0.16)` | Resalte focalizado en tarjetas de la guía                                                         |
| `--surfaceBase`                                                               | `#0d0e12`                                                                   | Fondo principal de página y consola                                                               |
| `--surfaceSecondary`                                                          | `#13151b`                                                                   | Paneles anidados (dropzones, grupos de parámetros, filas de lote, footer)                         |
| `--surfaceCard`                                                               | `#181a22`                                                                   | Tarjetas de sección principales (`.sectionCard`), pista del selector de modo                      |
| `--surfaceElevated`                                                           | `#20232e`                                                                   | Controles interactivos, selects, inputs, botones secundarios, badges                              |
| `--surfaceElevatedHover`                                                      | `#282c3a`                                                                   | Hover fino en botones secundarios                                                                 |
| `--surfaceGlass`                                                              | `rgba(24, 26, 34, 0.84)`                                                    | Superficie translúcida para modales `<dialog>`, loader, etiquetas comparador y `::picker(select)` |
| `--surfaceFlyoutGlass`                                                        | `rgba(20, 22, 30, 0.94)`                                                    | Superficie translúcida de mayor legibilidad para flyouts flotantes (`.editorFlyout`)              |
| `--surfaceGlassSolid`                                                         | `#181a22`                                                                   | Fallback sólido bajo `prefers-reduced-transparency: reduce`                                       |
| `--surfaceActionGlass`                                                        | `rgba(13, 14, 18, 0.8)`                                                     | Fondo flotante translúcido para acciones sobre miniaturas (`.btnEditMask`, `.btnRemoveFile`)      |
| `--surfaceActionGlassSolid`                                                   | `#13151b`                                                                   | Fallback sólido para botones flotantes bajo transparencia reducida                                |
| `--scrimBg`                                                                   | `rgba(9, 10, 14, 0.72)`                                                     | Backdrop de modales y overlay inicial                                                             |
| `--viewerCanvasBg`                                                            | `#07080a`                                                                   | Lienzo neutro de visores comparadores, previews y editor de máscara                               |
| `--textPrimary`                                                               | `#f5f5f7`                                                                   | Texto principal de alto contraste                                                                 |
| `--textSecondary`                                                             | `#98989f`                                                                   | Subtítulos, etiquetas, descripciones y footer                                                     |
| `--textMuted`                                                                 | `#6e6e77`                                                                   | Texto deshabilitado                                                                               |
| `--borderSubtle`                                                              | `rgba(255, 255, 255, 0.08)`                                                 | Bordes estructurales y divisores internos                                                         |
| `--borderStrong`                                                              | `rgba(255, 255, 255, 0.16)`                                                 | Bordes de dropzones discontinuas, checks y estados hover                                          |
| `--borderContrast`                                                            | `rgba(255, 255, 255, 0.32)`                                                 | Reservado para alto contraste                                                                     |
| `--shadowSubtle`                                                              | `0 2px 8px rgba(0, 0, 0, 0.25)`                                             | Sombra ligera para botones y controles                                                            |
| `--shadowMedium`                                                              | `0 8px 24px rgba(0, 0, 0, 0.35)`                                            | Elevación estándar de tarjetas de sección                                                         |
| `--shadowElevated`                                                            | `0 16px 40px rgba(0, 0, 0, 0.45)`                                           | Sombra para modales y capas flotantes                                                             |
| `--successSolid` / `--successSolidHover`                                      | `#15803d` / `#166534`                                                       | Botones de descarga y guardado (`.btnSuccess`) con texto `--successContrastText: #ffffff`         |
| `--successTint` / `--successBorder` / `--successAccent` / `--successSoftText` | `rgba(48, 209, 88, 0.12)` / `0.34` / `#30d158` / `#c7f9d4`                  | Badges recomendados, WebGPU y tags Pro en guía                                                    |
| `--warningTint` / `--warningAccent` / `--warningSoftText`                     | `rgba(255, 159, 10, 0.12)` / `#ff9f0a` / `#fef3c7`                          | Tags de advertencia / Contras en guía                                                             |
| `--dangerSolid` / `--dangerSolidHover`                                        | `#b91c1c` / `#991b1b`                                                       | Confirmación destructiva (`.btnDanger`) con `--dangerContrastText: #ffffff`                       |
| `--dangerTint` / `--dangerTintHover` / `--dangerBorder` / `--dangerText`      | `rgba(255, 69, 58, 0.14)` / `0.24` / `0.34` / `#ff6961`                     | Acciones destructivas secundarias (`.btnDangerSoft`) y errores                                    |
| `--infoTint` / `--infoBorder` / `--infoText`                                  | `rgba(100, 210, 255, 0.12)` / `0.3` / `#64d2ff`                             | Badge informativo de backend CPU/WASM                                                             |
| `--consoleText`                                                               | `#6ee7b7`                                                                   | Salida de consola `#consoleOutput`                                                                |
| `--maskPreviewFill` / `--maskCursorFill`                                      | `rgba(255, 77, 148, 0.45)` / `0.22`                                         | Vista previa y cursor flotante del pincel en el editor                                            |
| `--maskTintMagenta` / `--maskTintCyan` / `--maskTintGreen` / `--maskTintWhite` | `#ff4d94` / `#22d3ee` / `#34d399` / `#ffffff`                              | Tintes visuales de alto contraste seleccionables en el editor de máscara                          |
| `--scrollbarThumb` / `--scrollbarTrack`                                       | `#63677a` / `var(--surfaceSecondary)`                                       | Pulgar y pista de scrollbars con contraste $\ge 3:1$ (reforzado en `prefers-contrast: more`)     |

### 3.2 Radios, Espaciado y Contenedor

- **Radios:** `--radiusSmall: 8px` (botones, inputs, selects, tags), `--radiusMedium: 14px` (dropzones, grupos de parámetros, consola, filas de resultados, visor comparador), `--radiusLarge: 20px` (`.sectionCard`, `.modalContent`, `.loaderContent`), `--radiusXLarge: 28px` (radios superiores de bottom sheets móviles), `--radiusFull: 9999px` (cápsulas, `.modeSwitcher`, `.guideFilterGroup`, badges, botones circulares).
- **Espaciado:** `--space2xs: 4px`, `--spaceXs: 8px`, `--spaceSm: 12px`, `--spaceMd: 16px`, `--spaceLg: 24px`, `--spaceXl: 32px`, `--space2xl: 48px`, `--space3xl: 64px`.
- **Contenedor:** `--containerMaxWidth: 1080px`.

### 3.3 Movimiento, Curvas y Duraciones

- **Curvas:**
  - `--easeOutStrong: cubic-bezier(0.23, 1, 0.32, 1)` (entradas, microinteracciones, feedback `:active`, selects).
  - `--easeInOutSmooth: cubic-bezier(0.77, 0, 0.175, 1)` (movimientos simétricos en pantalla).
  - `--easeDrawer: cubic-bezier(0.32, 0.72, 0, 1)` (hojas inferiores móviles `<= 680px`).
- **Duraciones:**
  - `--durationInstant: 100ms` (feedback táctil `:active`).
  - `--durationFast: 160ms` (hovers, salida de modales, transición de selects).
  - `--durationNormal: 240ms` (entrada de modales, indicador de modo, fade-out del loader).
  - `--durationSlow: 350ms` (reservado para transiciones amplias).

---

## 4. Componentes y Estructura de Página Única

### 4.1 Cabecera y Selector de Modo (`.appHeader`, `.modeSwitcher`)

- Página única sin barra de navegación fija (`navbar`), sin botón "Volver arriba" y sin resplandor ambiental (`ambient glow`).
- `<header class="appHeader">` ubicado como landmark `banner` hermano superior de `<main class="mainContainer">`, centrado con el mismo ancho `--containerMaxWidth`, con `<h1>` ("Suite de Ilustraciones Web", `clamp(2rem, 1.25rem + 2.5vw, 2.75rem)`, peso `800`, `--trackingTight`) y subtítulo descriptivo (`text-wrap: pretty`).
- `.modeSwitcher`: Segmented Control de dos columnas iguales (`grid-template-columns: 1fr 1fr`) en cápsula `--radiusFull` con indicador deslizante `.modeIndicator` accionado por `data-active-mode="cleaner|upscaler"`, `focusgroup="tablist nomemory"`, roving `tabindex` y navegación por flechas (`ArrowLeft`/`ArrowRight`/`Home`/`End`).

### 4.2 Flujo Principal `1 → 2 → 3`

- **Sección 1 (`.dropzonesContainer`, `.dropzone`):**
  - Rejilla CSS intrínseca (`repeat(auto-fit, minmax(min(100%, 240px), 1fr))`) que se adapta automáticamente sin media queries de columnas.
  - Modo Limpieza: 3 zonas paralelas (`#dzCover`, `#dzClean`, `#dzMask` con acciones `Pintar` y `Auto-detectar`, además de píldora de metadatos `.dzMeta` con resolución y aviso `.dzMetaWarn`); Modo Escalado: 1 zona múltiple (`#dzMultiple`).
  - Inputs `.fileInput` ocultos solo visualmente (accesibles por teclado y lectores de pantalla) mediante `<label class="dzTrigger">` con pseudo-elemento expansivo y foco visible en `.dropzone:has(.fileInput:focus-visible)`.
  - Iconos en caja `.dzIconWrap` (`48×48px`), botones flotantes sobre vista previa (`.btnEditMask`, `.btnRemoveFile`) de `36×36px` visuales con superficie `.surfaceActionGlass` y área táctil extendida de `48×48px` vía `::after`.
- **Sección 2 (`.parametersGrid`, `fieldset.paramGroup`, `.controlRow`):**
  - Rejilla CSS intrínseca (`repeat(auto-fit, minmax(min(100%, 420px), 1fr))`) equilibrada en 2×2 para Limpieza (`Alineación`, `Ajuste de Color`, `Fusión y Bordes`, `Optimización Waifu2x`), con `min-width: 0` en `.paramGroup` y sus controles para evitar desbordamientos en anchos intermedios, pasando de 2 columnas a 1 automáticamente cuando el espacio disponible no alcanza.
  - Cada grupo es un `<fieldset class="paramGroup">` con `<legend class="paramLegend">` como primer hijo y contenedor consultable (`container: paramGroup / inline-size`): cuando una tarjeta baja de `380px` (`@container paramGroup (inline-size < 380px)`), las filas `.controlRow` apilan su etiqueta sobre el control y permiten ajuste de línea sin desbordamiento.
  - Controles unificados: `<input type="checkbox">` nativos estilizados con `appearance: none` y `for`/`id` explícitos, sliders con pista dedicada, área táctil ampliada y lectura `<output>` con `tabular-nums`, controles de desplazamiento manual `.offsetInputsGroup`, botones contextuales `.btnInfoIcon` con área táctil `44×44px`, selects estilizados en oscuro con mejora progresiva `@supports (appearance: base-select)` (`::picker(select)` con cristal, `@starting-style` y `transition-behavior: allow-discrete`), consola `<pre id="consoleOutput" role="log">` y resumen `#summaryOutput`.
  - Acciones principales (`#btnProcess`, `#btnDownloadBatch`) con altura mínima `48px` (`.btnLarge`).
- **Sección 3 (`#sectionResult`):**
  - **Visor Comparador (`.compareViewer`):** Fondo neutro `--viewerCanvasBg`, altura fluida (`clamp(360px, 65dvh, 700px)`), barra de modos `.viewerModeGroup` (`Divisor`, `Alternar`, `Diferencias`), píldoras de diagnóstico `.cleanerStatsBar` con `tabular-nums`, división mediante `clip-path: inset(...)` e interacción 1:1 por **Pointer Events** (`setPointerCapture`) y teclado (`ArrowLeft`/`ArrowRight`/`Home`/`End`/`Space`). El tirador `.compareHandle` aloja una línea de `2px` y botón circular `44×44px` con icono `#compareArrowsIcon`.
  - **Lista de Lotes (`.resultsGrid`, `.resultItem`):** Contenedor consultable (`container: resultsList / inline-size`) con tarjetas `<article class="resultItem">` en `--surfaceSecondary`, miniatura `72×72px` (`loading="lazy"`), metadatos `tabular-nums` y acciones (`Comparar` en `.btnSecondary`, `Eliminar` en `.btnDangerSoft` con `aria-label` por archivo) que saltan a fila inferior cuando el ancho disponible baja de `520px`.

### 4.3 Pantalla de Carga y Modales `<dialog>`

- **Overlay inicial (`#loadingOverlay`):** Backdrop translúcido con `<progress class="spinner">` en `--accentColor` y fade-out mediante clase `.isHidden` al inicializar OpenCV.js.
- **Modales nativos (`#maskModal`, `#confirmModal`, `#compareModal`, `#guideModal`):**
  - Implementados con `<dialog class="modalDialog" closedby="any">` gestionado por `AppShared.openDialog`, `AppShared.closeDialog` y `AppShared.bindDialogDismiss`.
  - Entrada/salida en _top layer_ desde `opacity: 0; transform: scale(0.95)` vía `@starting-style` + `overlay` y `transition-behavior: allow-discrete` (`240ms` entrada / `160ms` salida), con fallback `[data-closing]` basado en `getAnimations()` para navegadores sin transición discreta de `display`/`overlay`.
  - Contención de scroll sobre el fondo mediante `overscroll-behavior: contain` en `.modalDialog:modal` y `.modalDialog::backdrop` (con `overflow: hidden` en `::backdrop`), evitando `overflow: hidden` en `html` cuando se abre un diálogo.
  - En pantallas `<= 680px`, `#confirmModal` y `#guideModal` (`.modalDialogSheet`) emergen como _bottom sheets_ desde abajo con curva `--easeDrawer` y radios superiores `--radiusXLarge`; `#maskModal` y `#compareModal` conservan máxima área útil (`92dvh`).
  - En `#compareModal`, las etiquetas `.compareLabel` emplean cristal translúcido `--surfaceGlass`.

### 4.4 Footer (`.appFooter`)

- Pie minimalista en `--surfaceSecondary` con borde superior `--borderSubtle`:
  - `© 2026 Kasnia Project · Herramienta web de limpieza y escalado de ilustraciones`
  - Enlace `Repositorio GitHub` (`https://github.com/DiegoM74/limpieza-imagenes`) como bloque separado con icono `#githubIcon` y área táctil mínima de `44px`.

---

## 5. Reglas de Diseño Transversales

1. **Nomenclatura `camelCase` estricta:** Todas las clases CSS, `id` HTML, tokens `--customProperties`, símbolos SVG en `public/img/icons.svg`, variables y funciones JS deben nombrarse en `camelCase` (sin `kebab-case` ni BEM en selectores).
2. **Tokens obligatorios:** Prohibido usar colores hexadecimales sueltos fuera de `:root` en `public/css/style.css` (la única excepción técnica es el chevron SVG embebido en `data:image/svg+xml` para navegadores sin `base-select`).
3. **Uso selectivo de cristal (`backdrop-filter`):** Permitido únicamente en `#loadingOverlay`, `::backdrop` y `.modalContent` de los `<dialog>`, carriles expandidos y flyouts del editor (`.editorRail[data-expanded="true"]`, `.editorFlyout`), `.compareLabel`, botones/metadatos flotantes sobre preview (`.btnEditMask`, `.btnRemoveFile`, `.dzMeta`) y `::picker(select)`. Prohibido en tarjetas principales `.sectionCard` y paneles `.paramGroup`.
4. **Cero SVGs inline:** Ningún bloque HTML ni plantilla JS debe incrustar `<path>` crudos; todos los iconos viven como `<symbol id="...">` en `public/img/icons.svg` y se consumen vía `<use href="img/icons.svg#..."></use>`.
5. **Movimiento y hover responsables:**
   - Prohibido `transition: all` y prohibido `ease-in` en elementos UI.
   - Prohibido animar entradas desde `scale(0)` (usar `scale(0.95)` + `opacity: 0`).
   - Todos los `:hover` deben estar dentro de `@media (hover: hover) and (pointer: fine)`.
   - Todo elemento interactivo responde al instante en `:active` (`scale(0.97)`).
6. **Accesibilidad:**
   - Área táctil mínima de `44×44px` en botones/enlaces principales o hit-area extendida en botones compactos.
   - Foco visible global `:focus-visible { outline: 2px solid var(--accentColor); outline-offset: 3px; }`.
   - Soporte obligatorio para `@media (prefers-reduced-motion: reduce)`, `@media (prefers-reduced-transparency: reduce)`, `@media (prefers-contrast: more)` y `@media (forced-colors: active)`.

---

## 6. Decisiones Vigentes y su Justificación

- **Solo modo oscuro (`#0d0e12`):** La herramienta se utiliza para inspeccionar y restaurar ilustraciones y portadas; un entorno neutro oscuro de bajo deslumbramiento mejora la percepción cromática y evita fatiga visual.
- **Tipografía `Inter` desde Google Fonts:** Aporta ajuste óptico (`opsz`), cifras tabulares limpias y rasgos distintivos (`cv02`–`cv11`) sin añadir archivos de fuente pesados al repositorio estático.
- **`<dialog closedby="any">` + `overscroll-behavior: contain`:** Garantiza _top layer_ automático (incluso al abrir `#confirmModal` sobre `#maskModal`), cierre nativo con `Escape` y light-dismiss declarativo, conteniendo el scroll del fondo sin mutar el overflow de `<html>`.
- **`bindDialogDismiss` con comprobación geométrica de fallback:** En navegadores sin soporte nativo de `closedby="any"`, comprueba que `pointerdown` y `pointerup` ocurran fuera del rectángulo del diálogo para evitar cierres accidentales al arrastrar sliders, trazos o comparadores hacia fuera.
- **Pointer Events con `setPointerCapture` en `createCompareViewer`:** Mantiene seguimiento 1:1 del divisor y del paneo aunque el cursor salga del área del visor e ignora toques adicionales concurrentes.
- **Mejora progresiva con `@supports (appearance: base-select)`:** Ofrece el menú estilizado moderno con glassmorphism y `@starting-style` en navegadores compatibles, manteniendo un `<select>` oscuro limpio en el resto.
