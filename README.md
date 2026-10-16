# Habitica Utility Scripts 🛡️

Este repositorio contiene una colección de scripts útiles para automatizar y mejorar tu experiencia en [Habitica](https://habitica.com/).

La **mayoría** están diseñados para ejecutarse en **Google Apps Script**, lo que permite que corran en la nube sin necesidad de tener tu ordenador encendido. La única excepción es el nº 7, que **no es un script de Apps Script**: es un `.mjs` para un **runner de Node propio** (self-hosted) y no funcionará si lo pegas en el editor de Google.

## 🚀 Scripts Incluidos

### 1. Auto-Join Quest (`auto-join-quest.js`)
Este script comprueba automáticamente si tu equipo (Party) ha iniciado una nueva misión (Quest). Si hay una misión disponible y aún no te has unido, el script te unirá automáticamente. ¡Nunca más te quedarás fuera de una misión por olvido!

### 2. Sync Habitica to Google Calendar (`sync-google-calendar.js`)
Sincroniza tus tareas pendientes ("To-Dos") de Habitica que tengan una fecha de vencimiento directamente con tu **Google Calendar**.
- Crea eventos de día completo.
- Evita duplicados buscando eventos existentes con el mismo nombre.
- Incluye las notas de la tarea en la descripción del evento de Google.

### 3. Sync Habitica to Google Task (`sync-habitica-to-google-tasks.js`) - NUEVO
Sincroniza tus tareas pendientes ("To-Dos") de Habitica que tengan una fecha de vencimiento directamente con tu **Google Task**.
- Crea tareas directamente en la lista de tareas que indiques
- Evita duplicados buscando eventos existentes con el mismo nombre de igual forma que el script anterior
- Incluye las notas de la tarea en la descripción del task de Google.

### 4. Get Google Task List (`temp-get-google-task.list.js`) - NUEVO
Obtiene el ID de todas tus listas de **Google Task**.
- Solo debes crear un proyecto nuevo y ejecutar solo este script (recuerda activar el API)

### 5. Sync Habitica to Google Calendar All Day (`sync-habitica-to-google-calendar-allday.js`) - NUEVO
Basado en el script de Google Tasks, pero en lugar de crear tareas, crea **eventos de día completo** en tu **Google Calendar**.
- Crea eventos all day directamente en el calendario que indiques
- Incluye los tags de Habitica en el título del evento
- Evita duplicados buscando eventos existentes con el mismo nombre de igual forma que el script anterior
- Incluye las notas de la tarea en la descripción del evento.

### 6. Sync Asana to Habitica (`sync-asana-to-habitica.js`)
Importa en Habitica las tareas abiertas de un proyecto de **Asana** que tengan fecha de vencimiento.
- Copia la fecha de vencimiento y las notas de Asana
- Crea las tareas con dificultad media y el tag `🏯 Terrenos del Gremio`
- Evita duplicados guardando el GID de Asana en las notas de Habitica
- Configura `ASANA_HABITICA_USER_ID`, `ASANA_HABITICA_API_TOKEN`, `ASANA_PERSONAL_ACCESS_TOKEN` y `ASANA_PROJECT_ID` al inicio del archivo
- El tag debe existir previamente en Habitica; configura un activador periódico en Apps Script para importar tareas nuevas

## 🖥️ Para sistemas propios (no Google Apps Script)

El script de esta sección **no se pega en Apps Script**. Necesita un *runner* propio de Node 20+ que lo ejecute como módulo ES (`.mjs`) e inyecte las credenciales por variables de entorno. Si no tienes una plataforma así, usa el nº 6.

### 7. Sync Asana to Habitica para runner propio (`sync-asana-to-habitica.mjs`) - NUEVO
Misma idea que el script 6, pero para ejecutarse en un panel/runner propio de Node (self-hosted) en lugar de Apps Script.
- Requiere **Node 20+** y lanzarse como módulo ES. No hay activadores: la programación la define tu runner (intervalo o cron).
- No usa ninguna utilidad de Google: solo `fetch`, `console` y `process.env`.
- La configuración **no** va en constantes dentro del archivo sino en variables de entorno: obligatorias `ASANA_TOKEN`, `ASANA_PROJECT_ID`, `HABITICA_USER_ID` y `HABITICA_API_TOKEN`; opcionales `HABITICA_TAG_NAME`, `HABITICA_DIFFICULTY`, `HABITICA_TIMEZONE`, `SYNC_DRY_RUN` y `HABITICA_REQUEST_DELAY_MS`.
- **Corrige el bug de la fecha corrida**: la fecha de Asana (`YYYY-MM-DD`) se envía como la **medianoche local** de `HABITICA_TIMEZONE`, no como medianoche UTC. Así una tarea "para mañana" ya no aparece como "Hoy" en zonas detrás de UTC.
- `SYNC_DRY_RUN=true` informa lo que haría sin crear nada en Habitica (recomendado para la primera prueba).
- Termina con código de salida 1 si algo falla, para que el runner registre la ejecución como error.

### 8. Auto-Join Quest para runner propio (`auto-join-quest.mjs`) - NUEVO
Lo mismo que el script 1, pero para un runner propio de Node.
- Acepta la misión pendiente de tu Party cuando te invitan, y no hace nada si no hay party, no hay misión, la misión ya empezó o ya estás dentro.
- **Corrige dos fallos del original de Apps Script**: aceptaba la misión con `GET` (esa ruta solo existe con `POST`, así que respondía 404) y leía el cuerpo con `JSON.parse(response)` en vez de `response.getContentText()`. Como no comprobaba la respuesta, fallaba en silencio: en la práctica nunca aceptó nada.
- Variables de entorno: `HABITICA_USER_ID` y `HABITICA_API_TOKEN` (opcional `SYNC_DRY_RUN`).
- Recomendado programarlo cada 15 o 30 minutos.

---

## 🛠️ Cómo Usarlos

> Esta guía aplica a los scripts de **Google Apps Script** (nº 1 al 6). Los scripts nº 7 y 8 (`.mjs`) van por otro camino: se ejecutan en un runner de Node propio con las variables de entorno descritas más arriba.

Para usar estos scripts, sigue estos pasos:

1. Ve a [Google Apps Script](https://script.google.com/).
2. Haz clic en **Nuevo proyecto**.
3. Copia el contenido de uno de los archivos `.js` de este repositorio y pégalo en el editor de Google Apps Script.
4. **Configuración**: Busca las constantes al principio del script y reemplaza los valores con tu propia información:
   - `HABITICA_USER_ID`: Tu ID de usuario de Habitica.
   - `HABITICA_API_TOKEN`: Tu Token de API de Habitica.
   - `CALENDAR_ID` (en el script de calendario): Tu ID de calendario (puedes usar `'primary'` para tu calendario principal).
   - `GOOGLE_CALENDAR_ID` (en el script de calendario all day): Tu ID de calendario (puedes usar `'primary'` para tu calendario principal).
   - `GOOGLE_TASKS_LIST_ID`: Tu ID de la lista de tareas de Google Task, para obtenerlo he creado un script para ello.
5. Guarda el proyecto.
6. **Automatización**: Haz clic en el icono del reloj (Activadores) en la barra lateral izquierda y añade un nuevo activador para que la función se ejecute automáticamente (por ejemplo, cada hora o una vez al día).
7. Recuerda que tanto para el Calendar como para los Tasks, debes activar las APIs de dichos servicios en Google Script, en la barra lateral haciendo click en el + de "services"

## 🔑 Dónde encontrar tus credenciales
Puedes encontrar tu **User ID** y **API Token** en la configuración de Habitica:
`Usuario > Configuración > API`

---

## ✒️ Créditos
Creado por: **dose**

---

*Nota: Estos scripts son herramientas de terceros y no están oficialmente afiliados a Habitica (ojalá y me pagaran por hacerle estas integraciones que ya deberían ser un estandar en cualquier herramiento del mundo)*
