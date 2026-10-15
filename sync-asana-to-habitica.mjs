/**
 * Sync Asana → Habitica — versión para la plataforma app.isdose (Node puro).
 *
 * Diferencias con `sync-asana-to-habitica.js` (Apps Script):
 *   - No usa ningún shim de Google: solo `fetch`, `console` y `process.env`.
 *   - Las credenciales salen del campo `env` del panel, no de constantes.
 *   - Se invoca a sí mismo con top-level `await` (el panel no tiene "activadores").
 *   - La fecha se envía como medianoche LOCAL de la zona configurada, no como
 *     medianoche UTC. Ese era el bug: "2026-10-16" sin hora se interpretaba como
 *     2026-10-16T00:00:00Z y, en zonas detrás de UTC, Habitica lo mostraba como
 *     el día anterior ("Hoy").
 *
 * Variables de entorno (objeto `env` del script en el panel):
 * {
 *   "ASANA_TOKEN": "...",
 *   "ASANA_PROJECT_ID": "...",
 *   "HABITICA_USER_ID": "...",
 *   "HABITICA_API_TOKEN": "...",
 *   "HABITICA_TAG_NAME": "🏯 Terrenos del Gremio",
 *   "HABITICA_DIFFICULTY": "1.5",
 *   "HABITICA_TIMEZONE": "America/Caracas",
 *   "SYNC_DRY_RUN": "false"
 * }
 *
 * Opcionales: HABITICA_TAG_NAME (default "🏯 Terrenos del Gremio"),
 * HABITICA_DIFFICULTY (default 1.5 = Media), HABITICA_TIMEZONE (default
 * SCRIPT_TIMEZONE o America/Caracas), SYNC_DRY_RUN (default false; "true" solo
 * informa lo que haría), HABITICA_REQUEST_DELAY_MS (default 1000) y
 * ASANA_API_BASE / HABITICA_API_BASE (para apuntar a otra instancia o a un mock).
 *
 * Notas de operación:
 *   - El script es reanudable: deduplica por el GID de Asana, así que si el
 *     proceso muere por timeout basta con volver a ejecutarlo.
 *   - Si vas a importar muchas tareas de golpe, sube `timeout_seconds` (el panel
 *     llega a 300) y, si hace falta, HABITICA_REQUEST_DELAY_MS a 2000 para no
 *     acercarte al límite de peticiones de Habitica (30/minuto).
 *   - Termina con exit code 1 si alguna tarea individual falla, para que el run
 *     quede marcado como error en el historial del panel.
 */

const DEFAULT_ASANA_API_BASE = 'https://app.asana.com/api/1.0';
const DEFAULT_HABITICA_API_BASE = 'https://habitica.com/api/v3';
const DEFAULT_TAG_NAME = '🏯 Terrenos del Gremio';
const DEFAULT_DIFFICULTY = 1.5;
const DEFAULT_TIME_ZONE = 'America/Caracas';
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_RETRIES = 3;

let config;

function readEnv(name) {
  const value = process.env[name];
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function requireEnv(name) {
  const value = readEnv(name);

  if (value === null) {
    throw new Error(`Falta la variable de entorno ${name}. Configúrala en el campo "env" del panel.`);
  }

  return value;
}

function loadConfig() {
  const difficulty = Number(readEnv('HABITICA_DIFFICULTY') ?? DEFAULT_DIFFICULTY);

  if (![0.1, 1, 1.5, 2].includes(difficulty)) {
    throw new Error('HABITICA_DIFFICULTY debe ser 0.1, 1, 1.5 o 2.');
  }

  const delayMs = Number(readEnv('HABITICA_REQUEST_DELAY_MS') ?? 1000);

  return {
    asanaToken: requireEnv('ASANA_TOKEN'),
    asanaProjectId: requireEnv('ASANA_PROJECT_ID'),
    habiticaUserId: requireEnv('HABITICA_USER_ID'),
    habiticaToken: requireEnv('HABITICA_API_TOKEN'),
    tagName: readEnv('HABITICA_TAG_NAME') ?? DEFAULT_TAG_NAME,
    difficulty,
    timeZone: readEnv('HABITICA_TIMEZONE') ?? readEnv('SCRIPT_TIMEZONE') ?? DEFAULT_TIME_ZONE,
    dryRun: /^(1|true|yes|si|sí)$/i.test(readEnv('SYNC_DRY_RUN') ?? 'false'),
    delayMs: Number.isFinite(delayMs) && delayMs > 0 ? delayMs : 0,
    asanaApiBase: (readEnv('ASANA_API_BASE') ?? DEFAULT_ASANA_API_BASE).replace(/\/+$/, ''),
    habiticaApiBase: (readEnv('HABITICA_API_BASE') ?? DEFAULT_HABITICA_API_BASE).replace(/\/+$/, ''),
  };
}

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

let zoneFormatter = null;
let zoneFormatterTimeZone = null;

function formatterFor(timeZone) {
  if (zoneFormatter !== null && zoneFormatterTimeZone === timeZone) {
    return zoneFormatter;
  }

  try {
    zoneFormatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    throw new Error(`La zona horaria "${timeZone}" no es válida. Revisa HABITICA_TIMEZONE.`);
  }

  zoneFormatterTimeZone = timeZone;

  return zoneFormatter;
}

/** Cómo se ve un instante en una zona: fecha "YYYY-MM-DD" y hora, en esa zona. */
function zonedParts(instantMs, formatter) {
  const parts = Object.fromEntries(
    formatter.formatToParts(instantMs).map(({ type, value }) => [type, value]),
  );

  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
  };
}

/** Desfase de la zona (en minutos) en un instante concreto; contempla el DST. */
function offsetMinutesAt(instantMs, formatter) {
  const { date, time } = zonedParts(instantMs, formatter);
  const asUtc = Date.UTC(
    Number(date.slice(0, 4)),
    Number(date.slice(5, 7)) - 1,
    Number(date.slice(8, 10)),
    Number(time.slice(0, 2)),
    Number(time.slice(3, 5)),
  );

  return (asUtc - instantMs) / 60_000;
}

/**
 * Devuelve el instante ISO (UTC) que corresponde a la medianoche LOCAL de
 * `dateOnly` en `timeZone`. Es lo que espera Habitica en el campo `date`: un
 * instante absoluto que su cliente compara y pinta en la zona del usuario.
 *
 * El desfase se calcula con el propio instante (no con el mediodía), porque en
 * el día exacto del cambio de horario el desfase de la madrugada y el del
 * mediodía no coinciden y la fecha se iría al día anterior.
 */
function localMidnightIso(dateOnly, timeZone) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateOnly)) {
    throw new Error(`Asana devolvió una fecha inesperada: "${dateOnly}" (se esperaba YYYY-MM-DD).`);
  }

  const formatter = formatterFor(timeZone);
  const naive = Date.parse(`${dateOnly}T00:00:00Z`);
  let instant = naive;

  // Punto fijo: dos vueltas suelen bastar, salvo en transiciones de horario.
  for (let pass = 0; pass < 3; pass += 1) {
    const candidate = naive - offsetMinutesAt(instant, formatter) * 60_000;

    if (candidate === instant) {
      break;
    }

    instant = candidate;
  }

  if (zonedParts(instant, formatter).date === dateOnly) {
    return new Date(instant).toISOString();
  }

  // Medianoche local inexistente o ambigua (cambio de horario a las 00:00):
  // se busca el primer instante que ya caiga dentro del día pedido.
  const candidates = [];

  for (let delta = -960; delta <= 960; delta += 15) {
    const candidate = instant + delta * 60_000;

    if (zonedParts(candidate, formatter).date === dateOnly) {
      candidates.push(candidate);
    }
  }

  if (candidates.length > 0) {
    return new Date(Math.min(...candidates)).toISOString();
  }

  throw new Error(`No se pudo calcular la medianoche local de ${dateOnly} en la zona "${timeZone}".`);
}

function retryDelayMs(headers, attempt) {
  const requested = Number(headers.get('retry-after'));

  if (Number.isFinite(requested) && requested > 0) {
    return requested * 1000;
  }

  return Math.min(5000 * 2 ** attempt, 30_000);
}

async function requestJson(url, options, { retries = 0 } = {}) {
  for (let attempt = 0; ; attempt += 1) {
    let response;

    try {
      response = await fetch(url, { ...options, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch (error) {
      if (attempt < retries) {
        const waitMs = retryDelayMs(new Headers(), attempt);

        console.log(`Fallo de red con ${new URL(url).host} (${error.message}); reintento en ${waitMs} ms...`);
        await sleep(waitMs);

        continue;
      }

      throw new Error(`No se pudo conectar con ${new URL(url).host}: ${error.message}`);
    }

    const body = await response.text();
    const retryable = response.status === 429 || response.status >= 500;

    if (retryable && attempt < retries) {
      const waitMs = retryDelayMs(response.headers, attempt);

      console.log(`${new URL(url).host} respondió ${response.status}; reintento en ${waitMs} ms...`);
      await sleep(waitMs);

      continue;
    }

    let data = null;

    if (body !== '') {
      try {
        data = JSON.parse(body);
      } catch {
        throw new Error(`Respuesta no válida de ${new URL(url).host} (HTTP ${response.status}): ${body.slice(0, 300)}`);
      }
    }

    return { status: response.status, data };
  }
}

async function asanaGet(url) {
  const { status, data } = await requestJson(url, {
    headers: {
      Authorization: `Bearer ${config.asanaToken}`,
      Accept: 'application/json',
    },
  }, { retries: 2 });

  if (status < 200 || status >= 300 || (data && data.errors)) {
    const message = data && data.errors
      ? data.errors.map((error) => error.message).filter(Boolean).join('; ')
      : `HTTP ${status}`;

    throw new Error(`Asana (${status}): ${message || 'sin detalle'}`);
  }

  return data;
}

async function habiticaRequest(method, path, payload) {
  const url = /^https?:\/\//.test(path) ? path : `${config.habiticaApiBase}${path}`;
  const headers = {
    'x-api-user': config.habiticaUserId,
    'x-api-key': config.habiticaToken,
    'x-client': `${config.habiticaUserId}-isdose`,
    Accept: 'application/json',
  };
  const options = { method, headers };

  if (payload !== undefined) {
    headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(payload);
  }

  const { status, data } = await requestJson(url, options, { retries: MAX_RETRIES });

  if (status < 200 || status >= 300 || !data || data.success !== true) {
    const message = data && data.message ? data.message : `HTTP ${status}`;

    throw new Error(`Habitica (${status}): ${message}`);
  }

  return data;
}

async function getAsanaProjectTasks() {
  const fields = 'gid,name,due_on,notes,completed';
  const tasks = [];
  const visited = new Set();
  let nextUrl = `${config.asanaApiBase}/projects/${encodeURIComponent(config.asanaProjectId)}/tasks?limit=100&opt_fields=${fields}`;

  while (nextUrl && !visited.has(nextUrl)) {
    visited.add(nextUrl);

    const page = await asanaGet(nextUrl);

    tasks.push(...(page.data ?? []));
    nextUrl = page.next_page && page.next_page.uri
      ? new URL(page.next_page.uri, config.asanaApiBase).toString()
      : null;
  }

  return tasks;
}

async function getHabiticaTags() {
  const response = await habiticaRequest('get', '/tags');

  return response.data ?? [];
}

async function getHabiticaTasks(type) {
  const response = await habiticaRequest('get', `/tasks/user?type=${type}`);

  return response.data ?? [];
}

async function createHabiticaTodo(todo) {
  return habiticaRequest('post', '/tasks/user', todo);
}

async function main() {
  config = loadConfig();
  formatterFor(config.timeZone);

  console.log('=== INICIO DE SINCRONIZACIÓN DE ASANA A HABITICA ===');
  console.log(`Zona horaria para fechas: ${config.timeZone}${config.dryRun ? ' | MODO PRUEBA (no se crea nada)' : ''}`);

  const asanaTasks = await getAsanaProjectTasks();
  const tasksWithDate = asanaTasks.filter((task) => task.due_on && !task.completed);

  console.log(`Tareas del proyecto de Asana: ${asanaTasks.length}`);
  console.log(`Tareas abiertas con fecha: ${tasksWithDate.length}`);

  if (tasksWithDate.length === 0) {
    console.log('No hay tareas abiertas con fecha para importar.');

    return;
  }

  const habiticaTags = await getHabiticaTags();
  const wantedTagName = config.tagName.normalize('NFC');
  const requiredTag = habiticaTags.find((tag) => (tag.name ?? '').normalize('NFC') === wantedTagName);

  if (!requiredTag) {
    const available = habiticaTags.map((tag) => `"${tag.name}"`).join(', ') || 'ninguno';
    throw new Error(`No existe el tag "${config.tagName}" en Habitica. Tags disponibles: ${available}`);
  }

  // Los todos completados no vienen en `?type=todos`, pero se revisan para no
  // volver a importar algo que ya se completó en Habitica.
  const [openTodos, completedTodos] = await Promise.all([
    getHabiticaTasks('todos'),
    getHabiticaTasks('completedTodos'),
  ]);
  const importedAsanaIds = new Set();

  [...openTodos, ...completedTodos].forEach((task) => {
    const match = (task.notes || '').match(/Asana task GID: (\d+)/);

    if (match) {
      importedAsanaIds.add(match[1]);
    }
  });

  let createdCount = 0;
  let skippedCount = 0;
  let failedCount = 0;

  for (const task of tasksWithDate) {
    if (importedAsanaIds.has(task.gid)) {
      console.log(`Ya existe en Habitica: "${task.name}" (${task.gid}).`);
      skippedCount += 1;

      continue;
    }

    let dueDate;

    try {
      dueDate = localMidnightIso(task.due_on, config.timeZone);
    } catch (error) {
      console.error(`Fecha inválida en "${task.name}" (${task.gid}): ${error.message}`);
      failedCount += 1;

      continue;
    }

    const notes = [task.notes || '', `Asana task GID: ${task.gid}`]
      .filter(Boolean)
      .join('\n\n');

    if (config.dryRun) {
      console.log(`[PRUEBA] Se crearía: "${task.name}" | Asana ${task.due_on} -> ${dueDate}`);

      continue;
    }

    // Un fallo puntual no debe abortar el resto de la sincronización: el
    // proceso es reanudable y el resultado se resume al final.
    try {
      await createHabiticaTodo({
        text: task.name,
        type: 'todo',
        date: dueDate,
        priority: config.difficulty,
        tags: [requiredTag.id],
        notes,
      });

      importedAsanaIds.add(task.gid);
      createdCount += 1;
      console.log(`Creada en Habitica: "${task.name}" | Asana ${task.due_on} -> ${dueDate}`);
    } catch (error) {
      failedCount += 1;
      console.error(`No se pudo crear "${task.name}" (${task.gid}): ${error.message}`);
    }

    if (config.delayMs > 0) {
      await sleep(config.delayMs);
    }
  }

  console.log(
    `=== FIN: ${createdCount} creada(s), ${skippedCount} omitida(s) por existir, ${failedCount} fallida(s) ===`,
  );

  if (failedCount > 0) {
    process.exitCode = 1;
  }
}

try {
  await main();
} catch (error) {
  console.error(`[asana→habitica] ERROR: ${error.message}`);

  if (error.stack) {
    console.error(error.stack);
  }

  process.exitCode = 1;
}
