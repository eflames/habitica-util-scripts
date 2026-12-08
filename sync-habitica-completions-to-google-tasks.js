// --- CONFIGURACIÓN ---
const HABITICA_USER_ID = 'TU_HABITICA_USER_ID';
const HABITICA_API_TOKEN = 'TU_API_TOKEN';
const GOOGLE_TASKS_LIST_ID = 'TU_GOOGLE_TASKS_LIST_ID';
// ---------------------

// Este script completa en Google Tasks las tareas que ya se completaron en Habitica.
// Empareja por el "Habitica ID: ..." guardado en las notas (lo escribe sync-habitica-to-google-tasks.js)
// y, si la task no lo tiene, por título como respaldo.
//
// Nota: Habitica solo conserva los To-Dos completados ~30 días. Con un activador
// horario (o cada pocas horas) nunca se pierde una completada.
// Requiere tener activada la API de "Tasks" en Apps Script.

function syncHabiticaCompletionsToGoogleTasks() {
  Logger.log("=== INICIO DE SINCRONIZACIÓN DE COMPLETADOS ===");

  // 1. Obtener los To-Dos completados en Habitica
  const habiticaCompletions = fetchHabiticaCompletedTodos_();
  if (!habiticaCompletions) {
    Logger.log("No se pudieron obtener los completados de Habitica. Abortando.");
    return;
  }

  Logger.log(`To-Dos completados en Habitica: ${habiticaCompletions.length}`);

  // Mapa de tags para poder reconstruir el título igual que el script de creación
  const tagsMap = fetchHabiticaTagsMap_();
  Logger.log(`Tags obtenidos: ${Object.keys(tagsMap).length}`);

  const completedIds = {};
  const completedTitles = {};
  habiticaCompletions.forEach(task => {
    completedIds[task.id] = true;
    completedTitles[buildGoogleTaskTitle_(task, tagsMap)] = true;
  });

  // 2. Obtener TODAS las Google Tasks de la lista (incluye las completadas)
  const googleTasks = fetchAllGoogleTasks_(GOOGLE_TASKS_LIST_ID);
  Logger.log(`Tasks en la lista de Google (incluidas completadas): ${googleTasks.length}`);

  const openTasks = googleTasks.filter(t => t.status === 'needsAction');
  Logger.log(`Tasks pendientes en Google: ${openTasks.length}`);

  let completedCount = 0;

  Logger.log("\n--- INICIANDO COMPARACIÓN ---");
  openTasks.forEach(gTask => {
    const habiticaId = extractHabiticaId_(gTask.notes || "");
    const title = gTask.title;

    let reason = null;
    if (habiticaId && completedIds[habiticaId]) {
      reason = `por ID de Habitica (${habiticaId})`;
    } else if (!habiticaId && completedTitles[title]) {
      reason = "por título (sin ID guardado en las notas)";
    }

    if (!reason) {
      Logger.log(`- "${title}" | Estado: sigue pendiente en Habitica`);
      return;
    }

    Logger.log(`- "${title}" | Completada en Habitica ${reason}. Marcando en Google...`);

    try {
      const payload = {
        id: gTask.id,
        status: 'completed',
        // Conserva título, notas y due que ya tenía la task
        title: title,
        notes: gTask.notes || "",
        due: gTask.due || ""
      };
      Tasks.Tasks.update(payload, GOOGLE_TASKS_LIST_ID, gTask.id);
      completedCount++;
      Logger.log(`  Estado: COMPLETADA EXITOSAMENTE`);
    } catch (err) {
      Logger.log(`  Estado: ERROR al completar: ${err.message}`);
    }
  });

  Logger.log("\n=== FIN DE SINCRONIZACIÓN DE COMPLETADOS ===");
  Logger.log(`Tasks completadas en Google: ${completedCount}`);

  if (completedCount > 0) {
    Logger.log(`Se completaron ${completedCount} task(s) en Google Tasks`);
  } else {
    Logger.log("No había completados pendientes de reflejar. Todo está sincronizado.");
  }
}

// ------------------------------------------------------------------
// Helpers
// ------------------------------------------------------------------

function habiticaHeaders_() {
  return {
    "x-api-user": HABITICA_USER_ID,
    "x-api-key": HABITICA_API_TOKEN,
    "x-client": HABITICA_USER_ID + "-GoogleAppsScript"
  };
}

function fetchHabiticaCompletedTodos_() {
  const url = "https://habitica.com/api/v3/tasks/user?type=completedTodos";
  const params = {
    "method": "get",
    "headers": habiticaHeaders_(),
    "muteHttpExceptions": true
  };

  Logger.log("Obteniendo To-Dos completados de Habitica...");
  const response = UrlFetchApp.fetch(url, params);
  const responseData = JSON.parse(response.getContentText());

  if (!responseData.success) {
    Logger.log("Error de Habitica: " + responseData.message);
    return null;
  }

  return responseData.data;
}

function fetchHabiticaTagsMap_() {
  const url = "https://habitica.com/api/v3/tags";
  const params = {
    "method": "get",
    "headers": habiticaHeaders_(),
    "muteHttpExceptions": true
  };

  const map = {};
  try {
    const response = UrlFetchApp.fetch(url, params);
    const data = JSON.parse(response.getContentText());
    if (data.success) {
      data.data.forEach(tag => {
        map[tag.id] = tag.name;
      });
    }
  } catch (err) {
    Logger.log("Aviso: no se pudieron obtener los tags (" + err.message + ")");
  }
  return map;
}

// Devuelve todas las tasks de la lista, lidiando con la paginación de la API.
function fetchAllGoogleTasks_(listId) {
  const all = [];
  let pageToken = null;

  do {
    const options = {
      "showCompleted": true,
      "showHidden": true,
      "maxResults": 100
    };
    if (pageToken) {
      options.pageToken = pageToken;
    }

    const response = Tasks.Tasks.list(listId, options);
    (response.items || []).forEach(task => all.push(task));
    pageToken = response.nextPageToken || null;
  } while (pageToken);

  return all;
}

// Mismo formato que usa sync-habitica-to-google-tasks.js
function buildGoogleTaskTitle_(task, tagsMap) {
  const taskTags = (task.tags || []).map(tagId => tagsMap[tagId]).filter(Boolean);
  const tagsString = taskTags.length > 0 ? ` [${taskTags.join(', ')}]` : '';
  return "✅ Habitica: " + task.text + tagsString;
}

// Extrae el ID de Habitica desde las notas, si lo escribió el script de creación.
function extractHabiticaId_(notes) {
  const match = notes.match(/Habitica ID: ([a-f0-9-]+)/i);
  return match ? match[1] : null;
}
