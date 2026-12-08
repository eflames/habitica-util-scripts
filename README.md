# Habitica Utility Scripts 🛡️

Colección de scripts para automatizar y mejorar tu experiencia en [Habitica](https://habitica.com/).

La mayoría están hechos para **Google Apps Script**: corren en la nube sin que tu ordenador esté encendido, con activadores de Google. Los marcados como **runner propio** son módulos `.mjs` que ejecutan en Node 20+ (self-hosted) y **no** funcionan si los pegas en el editor de Google.

| # | Script | Dónde corre | Qué hace |
|---|--------|-------------|----------|
| 1 | [`auto-join-quest.js`](auto-join-quest.js) | Apps Script | Acepta misiones de party automáticamente |
| 2 | [`get-google-task-lists.js`](get-google-task-lists.js) | Apps Script | Lista tus listas de Google Tasks (para sacar el ID) |
| 3 | [`sync-habitica-to-google-tasks.js`](sync-habitica-to-google-tasks.js) | Apps Script | To-Dos con fecha de Habitica → **Google Tasks** |
| 4 | [`sync-habitica-completions-to-google-tasks.js`](sync-habitica-completions-to-google-tasks.js) | Apps Script | Completada en Habitica → **completada en Google Tasks** |
| 5 | [`sync-habitica-to-google-calendar-allday.js`](sync-habitica-to-google-calendar-allday.js) | Apps Script | To-Dos con fecha de Habitica → **eventos all-day** en Google Calendar |
| 6 | [`sync-asana-to-habitica.js`](sync-asana-to-habitica.js) | Apps Script | Tareas de Asana → To-Dos de Habitica |
| 7 | [`sync-asana-to-habitica.mjs`](sync-asana-to-habitica.mjs) | runner propio | Lo mismo que el nº 6, para Node |
| 8 | [`auto-join-quest.mjs`](auto-join-quest.mjs) | runner propio | Lo mismo que el nº 1, para Node |
| 9 | [`sync-trello-to-habitica.mjs`](sync-trello-to-habitica.mjs) | runner propio | Tarjetas de Trello asignadas a ti → To-Dos de Habitica |

---

## 🚀 Los scripts de Apps Script

### 1. Auto-Join Quest (`auto-join-quest.js`)
Comprueba si tu party inició una misión nueva y, si aún no te has unido, te une automáticamente. ¡Nunca más te quedarás fuera de una misión por olvido!

### 2. Get Google Task List (`get-google-task-lists.js`)
Utilidad de apoyo: imprime el nombre y el **ID** de todas tus listas de **Google Tasks**. Lo necesitas para configurar el script nº 3.

- Solo tienes que pegarlo en un proyecto nuevo (con la API de Tasks activada) y ejecutarlo una vez.

### 3. Sync Habitica to Google Tasks (`sync-habitica-to-google-tasks.js`)
Lleva tus To-Dos de Habitica con fecha de vencimiento a **Google Tasks** (y de ahí a Google Calendar, como tareas y no como eventos).

- Crea las tareas en la lista que indiques, con su fecha de vencimiento.
- Evita duplicados comparando contra las tareas existentes.
- Incluye las notas de la tarea y los tags en el título.
- Guarda `Habitica ID: …` al final de las notas: es lo que usa el script nº 4 para emparejar de forma fiable.

### 4. Sync Habitica Completions to Google Tasks (`sync-habitica-completions-to-google-tasks.js`)
La otra dirección del script nº 3: cuando completas un To-Do en **Habitica**, lo marca como completada en **Google Tasks**.

- Lee los To-Dos completados con la API de Habitica (`type=completedTodos`).
- Empareja por el `Habitica ID: …` guardado en las notas; si la tarea no lo tiene (creadas antes del ajuste), empareja por título como respaldo.
- Respeta la paginación de la API de Tasks, así que funciona con listas grandes.

> ⚠️ Habitica solo conserva los To-Dos completados unos ~30 días. Dale a este script un activador **horario** (o de cada pocas horas) y nunca perderás una.

### 5. Sync Habitica to Google Calendar All Day (`sync-habitica-to-google-calendar-allday.js`)
Variante del nº 3 para quien prefiera **eventos de día completo** en Google Calendar en vez de tareas.

- Crea eventos all-day en el calendario que indiques.
- Incluye los tags de Habitica en el título del evento.
- Evita duplicados buscando eventos existentes con el mismo nombre.
- Incluye las notas de la tarea en la descripción.

### 6. Sync Asana to Habitica (`sync-asana-to-habitica.js`)
Importa en Habitica las tareas abiertas de un proyecto de **Asana** que tengan fecha de vencimiento.

- Copia la fecha de vencimiento y las notas de Asana.
- Crea las tareas con dificultad media y el tag `🏯 Terrenos del Gremio` (el tag debe existir previamente en Habitica).
- Evita duplicados guardando el GID de Asana en las notas de Habitica.

## 🖥️ Scripts para runner propio (Node)

Estos **no** se pegan en Apps Script. Necesitan un *runner* de Node 20+ que los ejecute como módulos ES y les inyecte credenciales por variables de entorno. Si no tienes una plataforma así, usa su equivalente de Apps Script (nº 6 y nº 1).

### 7. Sync Asana to Habitica para runner propio (`sync-asana-to-habitica.mjs`)
Misma idea que el nº 6, pero para Node.

- Variables obligatorias: `ASANA_TOKEN`, `ASANA_PROJECT_ID`, `HABITICA_USER_ID`, `HABITICA_API_TOKEN`.
- Opcionales: `HABITICA_TAG_NAME`, `HABITICA_DIFFICULTY`, `HABITICA_TIMEZONE`, `SYNC_DRY_RUN`, `HABITICA_REQUEST_DELAY_MS`.
- **Corrige el bug de la fecha corrida**: la fecha de Asana (`YYYY-MM-DD`) se envía como la medianoche local de `HABITICA_TIMEZONE`, no como medianoche UTC. Así una tarea "para mañana" ya no aparece como "Hoy" en zonas detrás de UTC.
- `SYNC_DRY_RUN=true` informa lo que haría sin crear nada (recomendado para la primera prueba).
- Termina con código de salida 1 si algo falla, para que el runner lo registre como error.

### 8. Auto-Join Quest para runner propio (`auto-join-quest.mjs`)
Lo mismo que el nº 1, para Node.

- Variables: `HABITICA_USER_ID` y `HABITICA_API_TOKEN` (opcional `SYNC_DRY_RUN`).
- Acepta la misión pendiente de tu party y no hace nada si no hay party, no hay misión, la misión ya empezó o ya estás dentro.
- **Corrige dos fallos del original de Apps Script**: aceptaba la misión con `GET` (esa ruta solo existe con `POST`, así que respondía 404) y leía el cuerpo sin comprobar la respuesta, fallando en silencio.
- Recomendado programarlo cada 15 o 30 minutos.

### 9. Sync Trello to Habitica para runner propio (`sync-trello-to-habitica.mjs`)
Importa en Habitica cada tarjeta de **Trello asignada a ti**, abierta y con fecha de vencimiento, como un To-Do con toda su información.

- Copia la descripción, el tablero, la lista, el enlace, la fecha y cada ítem de las checklists de la tarjeta.
- Aplica el tag `🏯 Terrenos del Gremio` y dificultad media (ambos configurables).
- Ignora las tarjetas sin fecha, las archivadas y las marcadas como completas en Trello. Es de **una sola dirección**: nunca escribe en Trello, así que el token puede ser de solo lectura.
- Evita duplicados guardando `Trello card ID: …` en las notas: repetir la ejecución no crea nada nuevo y, si se corta, se puede volver a lanzar sin miedo.
- La fecha `due` de Trello se convierte al día del calendario en `HABITICA_TIMEZONE` y se envía como medianoche local (no UTC), así que no aparece corrida un día.
- Variables obligatorias: `TRELLO_API_KEY`, `TRELLO_TOKEN`, `HABITICA_USER_ID`, `HABITICA_API_TOKEN`.
- Opcionales: `TRELLO_MEMBER` (`me` por defecto), `HABITICA_TAG_NAME`, `HABITICA_DIFFICULTY`, `HABITICA_TIMEZONE`, `SYNC_MAX_CARDS`, `SYNC_DRY_RUN`, `HABITICA_REQUEST_DELAY_MS`.
- `SYNC_MAX_CARDS` (20 por defecto) limita cuántas tarjetas nuevas se crean por ejecución, de la más urgente a la más lejana; el resto queda para la siguiente vuelta y el log lo avisa.
- Pruebas incluidas contra un mock de las dos APIs: `node tests/trello-sync.test.mjs`.
- Los ítems de checklist llegan a Habitica sin marcar: su API no permite crearlos ya completos.

#### Cómo obtener las credenciales de Trello

1. Entra en <https://trello.com/power-ups/admin> con tu cuenta.
2. **New** (o elige un Power-Up existente) → nombre como `Habitica Sync`, elige tu Workspace y guarda. *Iframe connector URL* puede quedar vacío.
3. Abre la pestaña **API key** de ese Power-Up y copia el **Key** (`TRELLO_API_KEY`).
4. Genera el token abriendo esta URL con tu key ya puesta:
   `https://trello.com/1/authorize?expiration=never&name=Habitica%20Sync&scope=read&response_type=token&key=TU_API_KEY`
   Autoriza y copia el token (`TRELLO_TOKEN`). Con `scope=read` basta, porque el script no escribe en Trello.

---

## 🛠️ Cómo usar los scripts de Apps Script (nº 1 a 6)

1. Ve a [Google Apps Script](https://script.google.com/) y crea un **Nuevo proyecto**.
2. Copia el contenido del `.js` que quieras usar y pégalo en el editor.
3. **Configura las constantes del inicio del archivo**:
   - `HABITICA_USER_ID` y `HABITICA_API_TOKEN`: tus credenciales de Habitica (más abajo te digo dónde).
   - `GOOGLE_CALENDAR_ID` (script nº 5): el ID del calendario, o `'primary'` para el principal.
   - `GOOGLE_TASKS_LIST_ID` (scripts nº 3 y 4): el ID de la lista de Google Tasks. Si no lo conoces, usa el script nº 2 para listarlas.
4. **Activa los servicios**: en la barra lateral, en el `+` de *Services*, añade **Tasks** (scripts nº 2, 3 y 4) o **Calendar** (script nº 5). El resto no necesita ninguno.
5. Guarda y **prueba una ejecución manual** (botón ▶). El log te dice qué creó y qué ya existía.
6. **Automatiza**: en el icono del reloj (Activadores), crea un activador para la función:
   - Sincronizaciones: cada hora funciona bien. El nº 4 (completados) **necesita** un activador frecuente, porque Habitica borra los completados pasados ~30 días.
   - Auto-Join Quest: cada 15 o 30 minutos, para no quedar fuera de la misión.

## 🔑 Dónde encontrar tus credenciales de Habitica

En Habitica: `Usuario → Configuración → API` (User ID y API Token).

---

## ✒️ Créditos

Creado por: **dose**

*Nota: estos scripts son herramientas de terceros y no están oficialmente afiliados a Habitica (ojalá y me pagaran por hacerle estas integraciones que ya deberían ser un estándar en cualquier herramienta del mundo).*
