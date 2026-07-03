# Open Generative AI — Inspección y Plan de Mejora Total

> Auditoría técnica del repositorio (Next.js 15 + Vite + Electron + submódulos, estudio de IA generativa que
> hace de proxy a la API de muapi.ai y ejecuta inferencia local).
> Fecha: 2026-07-03. Rama: `claude/inspection-improvement-plan-vs9oz3`.

## 1. Resumen ejecutivo

Open Generative AI es un "studio" de generación de imagen/vídeo/cine/lip-sync que existe en **tres encarnaciones
simultáneas** dentro del mismo repo: una app Vanilla-JS servida por Vite y empaquetada con Electron
(`src/`), una app Next.js (`app/`) que renderiza `StandaloneShell`, y un paquete React de workspace
(`packages/studio/`). Las tres reimplementan las mismas pantallas (`ImageStudio`, `VideoStudio`,
`CinemaStudio`, `LipSyncStudio`, `WorkflowStudio`...). El motor común es un proxy a `api.muapi.ai` más una capa
de inferencia local en Electron.

El código está más limpio que el de un proyecto medio, pero la **duplicación estructural** es el problema
dominante: multiplica el coste de cada cambio por tres y hace divergir el comportamiento entre plataformas. En
seguridad, la configuración de Electron (`webSecurity: false`) y el manejo de la API key merecen atención.

**Semáforo de áreas:**

| Área | Estado | Nota |
|------|--------|------|
| Duplicación de UI (3 implementaciones) | 🔴 Crítico | `src/components/*.js`, `packages/studio/*.jsx` y `app/` reimplementan lo mismo |
| Seguridad Electron | 🟠 Alto | `webSecurity: false` desactiva CORS/same-origin en el renderer |
| Gestión de la API key (muapi) | 🟠 Alto | Key en `localStorage` + proxy que la reenvía; se loguea un prefijo |
| Submódulos / workspaces frágiles | 🟠 Alto | Build depende de `git submodule` + rutas `file:`; fácil de romper |
| Duplicación de librería (`muapi.js`, `models.js`) | 🟡 Medio | Copias en `src/lib` y `packages/studio/src` |
| Tests / CI | 🟡 Medio | Solo 4 tests de inferencia local; sin CI que los ejecute |
| Higiene / assets | 🟢 Bajo | `.gitignore` razonable; `models_dump.json` (69 KB) versionado |

## 2. Hallazgo crítico: triple implementación de la misma app

### El problema
La misma pantalla existe tres veces con tecnologías distintas:

- **Vanilla JS** — `src/components/ImageStudio.js` (1322 líneas), cargado por `src/main.js` → `index.html` →
  Vite/Electron.
- **React (workspace)** — `packages/studio/src/components/ImageStudio.jsx` (1471 líneas), el paquete `studio`.
- **Next.js shell** — `app/studio/[[...slug]]/page.js` → `components/StandaloneShell.js`.

Los tres directorios de componentes tienen prácticamente los mismos nombres de archivo (`AgentStudio`,
`AuthModal`, `CameraControls`, `CinemaStudio`, `Header`, `LipSyncStudio`, `LocalModelManager`, `McpCliStudio`,
`VideoStudio`, `WorkflowStudio`...). Un cambio de producto (p. ej. añadir un modelo o un parámetro de cámara)
obliga a tocar hasta tres bases de código en dos paradigmas (imperativo DOM vs React), y en la práctica
**divergen** — el `ImageStudio` React tiene ~150 líneas más que el Vanilla.

### Impacto
- Coste de cada feature ×2–3 y bugs asimétricos entre "web (Next)", "desktop (Electron/Vite)" y "paquete".
- Onboarding confuso: no está claro cuál es la fuente de verdad.
- El `muapi.js`/`models.js` también está duplicado (`src/lib/` vs `packages/studio/src/`), así que la lista de
  modelos puede quedar desincronizada entre plataformas.

### Recomendación
Elegir **una** capa de UI (recomendado: el paquete React `packages/studio`, que es el más completo) como fuente
única, y que tanto Next.js (`app/`) como Electron la consuman:
- Electron carga el build de Next.js (o de Vite sobre el paquete React) en lugar de mantener el árbol Vanilla
  `src/`.
- `app/` importa componentes desde `studio` (ya declarado como workspace y dependencia `"studio": "*"`).
- Borrar `src/components/*` Vanilla una vez migrado el arranque de Electron.

Si por rendimiento de arranque se quiere conservar el árbol Vanilla, entonces **generar** ambas variantes desde
una capa común de lógica (los `muapi.js`/`models.js` deben ser un único paquete importado por las dos UIs), en
vez de mantener dos copias a mano.

## 3. Seguridad

### S1 — `webSecurity: false` en Electron (`electron/main.js:26`)
Desactiva la política de mismo origen en el renderer para permitir llamadas directas a APIs remotas y cargar
recursos cross-origin. Es una relajación de seguridad importante: si el renderer carga cualquier contenido
remoto o HTML no confiable, se abre a ataques cross-origin.
- **Mitigación:** mantener `webSecurity: true` y resolver el CORS en el lado correcto (el proxy Next.js ya existe
  para eso, `app/api/.../route.js`). El renderer debería hablar solo con el proxy local, no con `api.muapi.ai`
  directamente. Los buenos puntos: `contextIsolation: true`, `nodeIntegration: false` y
  `setWindowOpenHandler`→`shell.openExternal` ya están bien configurados.

### S2 — Manejo de la API key de muapi
- La key vive en `localStorage` (`src/lib/muapi.js:10`) y se envía como `x-api-key` a través del proxy
  (`app/api/api/v1/[[...path]]/route.js`). `localStorage` es accesible a cualquier script en el renderer; con
  `webSecurity: false` (S1) el riesgo de exfiltración sube.
- El proxy **loguea un prefijo de la key** (`apiKey.slice(0,8)+'...'`). Aunque truncado, es material sensible en
  logs; conviene eliminar ese log en producción.
- **Mitigación:** en Electron, guardar la key con `safeStorage` (cifrado del SO) vía IPC, no en `localStorage`;
  quitar el log del prefijo; considerar que el proxy inyecte la key desde una variable de entorno del servidor
  en lugar de reenviar la del cliente cuando sea posible.

### S3 — Doble proxy `/api/api/v1` como workaround
`app/api/api/v1/[[...path]]/route.js` existe solo porque "la librería AiAgent hardcodea un doble `/api/api`".
Es deuda: un cambio de la librería puede romperlo silenciosamente. Documentarlo y, mejor, corregir la ruta en la
librería/submódulo en vez de mantener el proxy espejo.

## 4. Fragilidad de build (submódulos + workspaces)

`package.json` define 4 workspaces, 3 de ellos **dentro de submódulos git** (`packages/Vibe-Workflow`,
`packages/Open-Poe-AI`, `packages/Open-AI-Design-Agent`) más dependencias por ruta `file:`. El `setup` requiere
`git submodule update --init --recursive`. Riesgos:
- Un clon sin submódulos deja el build roto de forma no obvia (los `file:` apuntan a directorios vacíos).
- Los submódulos apuntan a repos de terceros (`SamurAIGPT`, `Anil-matcha`); sin pin de commit reproducible, el
  build no es determinista.
- **Recomendación:** fijar los submódulos a commits concretos, documentar claramente el flujo de arranque, y
  añadir una verificación temprana ("faltan submódulos → mensaje claro") en `scripts/`. Valorar *vendoring* de
  los paquetes si se usan siempre.

## 5. Tests y CI

- Solo hay 4 tests, todos de la inferencia local de Electron (`tests/localInference*.test.js`,
  `wan2gpModelAvailability.test.js`), ejecutables con el runner nativo `node:test`. **Buena base**, pero no
  cubren la UI ni el proxy.
- **No hay GitHub Actions** que los ejecute ni que valide `next build` / `vite build` / lint.
- **Recomendación:** workflow de CI que corra `node --test`, `next build` y `eslint` en cada PR; añadir tests de
  humo para el proxy (`app/api/.../route.js`) y para la sincronización de la lista de modelos.

## 6. Hallazgos menores

- **models_dump.json (69 KB)** versionado en la raíz: si es un volcado generado, moverlo a `docs/` o generarlo en
  build en lugar de versionarlo.
- **Documentación solapada**: `README.md` (30 KB) + `project_knowledge.md` cubren terreno común; consolidar.
- **`src/counter.js`, `src/javascript.svg`, `public/vite.svg`**: restos del scaffold de Vite; eliminar.
- **Estilos duplicados**: `src/style.css`, `src/styles/*.css`, `packages/studio/src/tailwind.css` — parte del
  problema de duplicación general (sección 2).

## 7. Plan de mejora priorizado

### Fase 0 — Detener la sangría de duplicación (2–3 semanas)
1. Decidir la capa de UI canónica (recomendado: paquete React `packages/studio`). (Sec. 2)
2. Extraer `muapi.js` + `models.js` a **un único** paquete compartido; eliminar la copia divergente. (Sec. 2)
3. Hacer que Electron cargue el build de la UI canónica en vez del árbol Vanilla `src/`.

### Fase 1 — Seguridad (1–2 semanas)
4. Reactivar `webSecurity: true`; enrutar todo el tráfico del renderer por el proxy local. (S1)
5. Migrar la API key a `safeStorage` vía IPC; quitar el log del prefijo de key. (S2)
6. Documentar/eliminar el workaround del doble `/api/api`. (S3)

### Fase 2 — Robustez de build (1 semana)
7. Fijar submódulos a commits; verificación temprana de submódulos ausentes. (Sec. 4)
8. CI en GitHub Actions: `node --test` + `next build` + `eslint`. (Sec. 5)

### Fase 3 — Limpieza (continuo)
9. Borrar restos de scaffold (`counter.js`, `vite.svg`, etc.), consolidar CSS y documentación. (Sec. 6)
10. Sacar `models_dump.json` del control de versiones o generarlo en build.

## 8. Quick wins (bajo esfuerzo, alto valor)

- Quitar el `console.log` que imprime el prefijo de la API key. (unos segundos)
- Eliminar los archivos de scaffold de Vite (`counter.js`, `javascript.svg`, `vite.svg`).
- Añadir un CI mínimo que ejecute los 4 tests existentes + build (evita regresiones inmediatas).
- Unificar `models.js`/`muapi.js` en un solo paquete (elimina la fuente de desincronización más probable).

**Riesgo principal:** la triple implementación no es un problema de "hoy" pero garantiza divergencia de
comportamiento y triplica el coste de mantenimiento. Consolidar la UI es la inversión de mayor retorno del repo.
