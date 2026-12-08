/**
 * Sync Trello → Habitica — versión para la plataforma app.isdose (Node puro).
 *
 * Qué hace: cada tarjeta de Trello **asignada a ti**, abierta y con fecha de
 * vencimiento, se crea como To-Do en Habitica con su descripción, enlace,
 * tablero, lista, fecha y checklist. Las tarjetas sin asignar, cerradas o ya
 * marcadas como completas en Trello se ignoran.
 *
 * Es de una sola dirección: Trello manda, Habitica recibe. No escribe en Trello
 * (por eso el token puede ser de solo lectura) ni modifica tareas existentes.
 *
 * Variables de entorno (objeto `env` del script en el panel):
 * {
 *   "TRELLO_API_KEY": "...",
 *   "TRELLO_TOKEN": "...",
 *   "HABITICA_USER_ID": "...",
 *   "HABITICA_API_TOKEN": "...",
 *   "HABITICA_TAG_NAME": "🏯 Terrenos del Gremio",
 *   "HABITICA_DIFFICULTY": "1.5",
 *   "HABITICA_TIMEZONE": "America/Caracas",
 *   "SYNC_MAX_CARDS": "20",
 *   "SYNC_DRY_RUN": "false"
 * }
 *
 * Opcionales: TRELLO_MEMBER (default "me"), HABITICA_TAG_NAME (default
 * "🏯 Terrenos del Gremio"), HABITICA_DIFFICULTY (default 1.5 = Media),
 * HABITICA_TIMEZONE (default SCRIPT_TIMEZONE o America/Caracas), SYNC_MAX_CARDS
 * (default 20 tarjetas nuevas por ejecución, para no chocar con el timeout),
 * SYNC_DRY_RUN (default false; "true" solo informa lo que haría),
 * HABITICA_REQUEST_DELAY_MS (default 1000) y TRELLO_API_BASE /
 * HABITICA_API_BASE (para apuntar a otra instancia o a un mock).
 *
 * Notas de operación:
 *   - Idempotente: la tarea guarda "Trello card ID: <id>" en las notas, así que
 *     repetir la ejecución no duplica nada. Si el proceso muere por timeout,
 *     basta con volver a lanzarlo.
 *   - Solo se importan tarjetas con `due`: una tarjeta sin fecha no se crea.
 *   - La fecha `due` de Trello es un instante; se convierte a la fecha del
 *     calendario en HABITICA_TIMEZONE y se envía como medianoche LOCAL de esa
 *     zona (no UTC), para que Habitica no la muestre corrida un día.
 *   - Los ítems de checklist llegan a Habitica sin marcar: la API de Habitica no
 *     permite crearlos ya completos, solo el texto.
 *   - Termina con exit code 1 si alguna tarjeta o ítem de checklist falla.
 */

const DEFAULT_TRELLO_API_BASE = 'https://api.trello.com/1';
const DEFAULT_HABITICA_API_BASE = 'https://habitica.com/api/v3';
const DEFAULT_TAG_NAME = '🏯 Terrenos del Gremio';
const DEFAULT_DIFFICULTY = 1.5;
const DEFAULT_TIME_ZONE = 'America/Caracas';
const DEFAULT_MAX_CARDS = 20;
const MAX_TEXT_LENGTH = 255;
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_RETRIES = 3;

// Solo lo necesario para armar la tarea; el resto de campos de la tarjeta no se usa.
const CARD_FIELDS = 'id,name,desc,due,dueComplete,closed,idShort,shortUrl,idBoard,idList,idChecklists';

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
  const maxCards = Number(readEnv('SYNC_MAX_CARDS') ?? DEFAULT_MAX_CARDS);

  return {
    trelloKey: requireEnv('TRELLO_API_KEY'),
    trelloToken: requireEnv('TRELLO_TOKEN'),
    trelloMember: readEnv('TRELLO_MEMBER') ?? 'me',
    habiticaUserId: requireEnv('HABITICA_USER_ID'),
    habiticaToken: requireEnv('HABITICA_API_TOKEN'),
    tagName: readEnv('HABITICA_TAG_NAME') ?? DEFAULT_TAG_NAME,
    difficulty,
    timeZone: readEnv('HABITICA_TIMEZONE') ?? readEnv('SCRIPT_TIMEZONE') ?? DEFAULT_TIME_ZONE,
    dryRun: /^(1|true|yes|si|sí)$/i.test(readEnv('SYNC_DRY_RUN') ?? 'false'),
    delayMs: Number.isFinite(delayMs) && delayMs > 0 ? delayMs : 0,
    maxCards: Number.isFinite(maxCards) && maxCards > 0 ? Math.floor(maxCards) : DEFAULT_MAX_CARDS,
    trelloApiBase: (readEnv('TRELLO_API_BASE') ?? DEFAULT_TRELLO_API_BASE).replace(/\/+$/, ''),
    habiticaApiBase: (readEnv('HABITICA_API_BASE') ?? DEFAULT_HABITICA_API_BASE).replace(/\/+$/, ''),
  };
}

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

/** Pausa entre escrituras a Habitica para no acercarse a su límite de peticiones. */
async function pause() {
  if (config.delayMs > 0) {
    await sleep(config.delayMs);
  }
}

/** Quita los secretos del texto antes de escribirlo en el historial del panel. */
function redact(value) {
  let output = String(value ?? '');

  for (const secret of [config.trelloKey, config.trelloToken, config.habiticaToken]) {
    if (typeof secret === 'string' && secret.length > 3) {
      output = output.split(secret).join('[REDACTED]');
    }
  }

  return output;
}

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return 'el servidor';
  }
}

/**
 * Envuelve `fetch`: reintenta ante 429/5xx y fallos de red, y devuelve el cuerpo
 * ya parseado cuando es JSON. Un cuerpo no-JSON no rompe la lectura porque
 * Trello responde a veces con texto plano en los errores.
 */
async function request(url, options, { retries = 0 } = {}) {
  for (let attempt = 0; ; attempt += 1) {
    let response;

    try {
      response = await fetch(url, { ...options, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch (error) {
      if (attempt < retries) {
        const waitMs = retryDelayMs(new Headers(), attempt);

        console.log(`Fallo de red con ${hostOf(url)} (${error.message}); reintento en ${waitMs} ms...`);
        await sleep(waitMs);

        continue;
      }

      throw new Error(`No se pudo conectar con ${hostOf(url)}: ${error.message}`);
    }

    const body = await response.text();
    const retryable = response.status === 429 || response.status >= 500;

    if (retryable && attempt < retries) {
      const waitMs = retryDelayMs(response.headers, attempt);

      console.log(`${hostOf(url)} respondió ${response.status}; reintento en ${waitMs} ms...`);
      await sleep(waitMs);

      continue;
    }

    let data = null;

    if (body !== '') {
      try {
        data = JSON.parse(body);
      } catch {
        data = null;
      }
    }

    return { status: response.status, data, text: body };
  }
}

function retryDelayMs(headers, attempt) {
  const requested = Number(headers.get('retry-after'));

  if (Number.isFinite(requested) && requested > 0) {
    return requested * 1000;
  }

  return Math.min(5000 * 2 ** attempt, 30_000);
}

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
    throw new Error(`Se esperaba una fecha YYYY-MM-DD y llegó "${dateOnly}".`);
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

/** La `due` de Trello es un instante ISO; Habitica quiere el día del calendario. */
function trelloDueToHabiticaDate(due, timeZone) {
  const instant = Date.parse(due);

  if (!Number.isFinite(instant)) {
    throw new Error(`Trello devolvió una fecha inesperada: "${due}".`);
  }

  const dateOnly = zonedParts(instant, formatterFor(timeZone)).date;

  return { dateOnly, dueIso: localMidnightIso(dateOnly, timeZone) };
}

async function trelloGet(path, params = {}) {
  const url = new URL(`${config.trelloApiBase}${path}`);

  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') {
      url.searchParams.set(key, String(value));
    }
  }

  // Credenciales en la query, como documenta Trello para tokens de /1/authorize.
  // Nunca se registran: los logs muestran el host, no la URL completa.
  url.searchParams.set('key', config.trelloKey);
  url.searchParams.set('token', config.trelloToken);

  const { status, data, text } = await request(
    url.toString(),
    { headers: { Accept: 'application/json' } },
    { retries: 2 },
  );

  if (status === 401 || status === 403) {
    throw new Error(
      `Trello rechazó las credenciales (HTTP ${status}). Revisa TRELLO_API_KEY y TRELLO_TOKEN.`,
    );
  }

  if (status < 200 || status >= 300 || data === null) {
    const detail = data && typeof data === 'object' && data.message ? data.message : text;

    throw new Error(`Trello (${status}): ${redact(detail).slice(0, 300) || 'sin detalle'}`);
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

  const { status, data } = await request(url, options, { retries: MAX_RETRIES });

  if (status < 200 || status >= 300 || !data || data.success !== true) {
    const message = data && data.message ? data.message : `HTTP ${status}`;

    throw new Error(`Habitica (${status}): ${redact(message)}`);
  }

  return data;
}

/** Tarjetas abiertas en las que apareces como miembro, en cualquier tablero visible. */
async function getAssignedCards() {
  const cards = await trelloGet(`/members/${encodeURIComponent(config.trelloMember)}/cards`, {
    filter: 'open',
  });

  if (!Array.isArray(cards)) {
    throw new Error('Trello no devolvió una lista de tarjetas.');
  }

  return cards;
}

async function getCardDetails(cardId) {
  const card = await trelloGet(`/cards/${encodeURIComponent(cardId)}`, {
    fields: CARD_FIELDS,
    board: 'true',
    board_fields: 'name',
    list: 'true',
    list_fields: 'name',
    checklists: 'all',
  });

  // `checklists=all` normalmente trae los ítems; si el tablero los recorta por
  // tamaño, se piden aparte solo para tarjetas que sí tienen checklist.
  const declared = Array.isArray(card.idChecklists) ? card.idChecklists.length : 0;
  const returned = Array.isArray(card.checklists) ? card.checklists.length : 0;

  if (declared > 0 && returned === 0) {
    const checklists = await trelloGet(`/cards/${encodeURIComponent(cardId)}/checklists`, {
      checkItems: 'all',
      checkItem_fields: 'name,state',
    });

    return { ...card, checklists: Array.isArray(checklists) ? checklists : [] };
  }

  return card;
}

/** Texto de las notas: descripción, contexto y el ID que evita duplicados. */
function buildNotes(card) {
  const sections = [];
  const description = typeof card.desc === 'string' ? card.desc.trim() : '';

  if (description !== '') {
    sections.push(description);
  }

  const meta = [];
  const boardName = card.board && card.board.name;
  const listName = card.list && card.list.name;

  if (boardName) {
    meta.push(`Tablero: ${boardName}`);
  }

  if (listName) {
    meta.push(`Lista: ${listName}`);
  }

  if (card.shortUrl) {
    meta.push(`Trello: ${card.shortUrl}`);
  }

  meta.push(`Trello card ID: ${card.id}`);
  sections.push(meta.join('\n'));

  return sections.join('\n\n');
}

/** Todos los ítems de todas las checklists de la tarjeta, en orden. */
function checklistTexts(card) {
  const items = [];

  for (const checklist of Array.isArray(card.checklists) ? card.checklists : []) {
    for (const item of Array.isArray(checklist.checkItems) ? checklist.checkItems : []) {
      const text = typeof item.name === 'string' ? item.name.trim() : '';

      if (text !== '') {
        items.push([...text].slice(0, MAX_TEXT_LENGTH).join(''));
      }
    }
  }

  return items;
}

function habiticaText(name) {
  const text = typeof name === 'string' ? name.trim() : '';

  return [...text].slice(0, MAX_TEXT_LENGTH).join('') || 'Tarjeta de Trello sin título';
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

async function addChecklistItem(taskId, text) {
  return habiticaRequest('post', `/tasks/${encodeURIComponent(taskId)}/checklist`, { text });
}

async function main() {
  config = loadConfig();
  formatterFor(config.timeZone);

  console.log('=== INICIO DE SINCRONIZACIÓN DE TRELLO A HABITICA ===');
  console.log(`Zona horaria para fechas: ${config.timeZone}${config.dryRun ? ' | MODO PRUEBA (no se crea nada)' : ''}`);

  const assignedCards = await getAssignedCards();
  const openCards = assignedCards.filter((card) => card && card.closed !== true);
  const withDue = openCards.filter((card) => typeof card.due === 'string' && card.due !== '');
  const importable = withDue.filter((card) => card.dueComplete !== true);

  console.log(`Tarjetas asignadas y abiertas en Trello: ${openCards.length}`);
  console.log(`Sin fecha de vencimiento (se omiten): ${openCards.length - withDue.length}`);
  console.log(`Ya completas en Trello (se omiten): ${withDue.length - importable.length}`);
  console.log(`Candidatas para Habitica: ${importable.length}`);

  if (importable.length === 0) {
    console.log('No hay tarjetas nuevas que importar.');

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
  const importedCardIds = new Set();

  [...openTodos, ...completedTodos].forEach((task) => {
    const match = (task.notes || '').match(/Trello card ID:\s*([A-Za-z0-9]+)/);

    if (match) {
      importedCardIds.add(match[1]);
    }
  });

  // Primero las más urgentes: si SYNC_MAX_CARDS corta el lote, lo que queda
  // para la siguiente ejecución es lo que vence más tarde.
  const queue = [...importable].sort((left, right) => Date.parse(left.due) - Date.parse(right.due));
  const batch = queue.slice(0, config.maxCards);

  if (queue.length > batch.length) {
    console.log(
      `Se procesan ${batch.length} de ${queue.length} tarjetas (SYNC_MAX_CARDS=${config.maxCards}); el resto queda para la próxima ejecución.`,
    );
  }

  let createdCount = 0;
  let skippedCount = 0;
  let checklistCreatedCount = 0;
  let checklistFailedCount = 0;
  let failedCount = 0;

  for (const summaryCard of batch) {
    if (importedCardIds.has(summaryCard.id)) {
      console.log(`Ya existe en Habitica: "${summaryCard.name}" (${summaryCard.id}).`);
      skippedCount += 1;

      continue;
    }

    let card;

    try {
      card = await getCardDetails(summaryCard.id);
    } catch (error) {
      failedCount += 1;
      console.error(`No se pudo leer la tarjeta "${summaryCard.name}" (${summaryCard.id}): ${error.message}`);

      continue;
    }

    let dueDate;
    let dueDateOnly;

    // La tarjeta pudo cerrarse o completarse entre la lectura del listado y esta.
    if (card.closed === true || card.dueComplete === true) {
      console.log(`Se omite "${card.name}" (${card.id}): ya no está pendiente en Trello.`);
      skippedCount += 1;

      continue;
    }

    try {
      const converted = trelloDueToHabiticaDate(card.due ?? summaryCard.due, config.timeZone);

      dueDate = converted.dueIso;
      dueDateOnly = converted.dateOnly;
    } catch (error) {
      failedCount += 1;
      console.error(`Fecha inválida en "${card.name}" (${card.id}): ${error.message}`);

      continue;
    }

    const items = checklistTexts(card);
    const notes = buildNotes(card);

    if (config.dryRun) {
      console.log(
        `[PRUEBA] Se crearía: "${card.name}" | Trello ${dueDateOnly} -> ${dueDate} | ${items.length} ítem(s) de checklist`,
      );

      continue;
    }

    // Un fallo puntual no debe abortar el resto de la sincronización: el proceso
    // es reanudable y el resultado se resume al final.
    let createdTaskId;

    try {
      const created = await createHabiticaTodo({
        text: habiticaText(card.name),
        type: 'todo',
        date: dueDate,
        priority: config.difficulty,
        tags: [requiredTag.id],
        notes,
      });

      createdTaskId = created.data && created.data.id;

      if (!createdTaskId) {
        throw new Error('Habitica no devolvió el id de la tarea creada.');
      }

      importedCardIds.add(card.id);
      createdCount += 1;
      console.log(
        `Creada en Habitica: "${card.name}" | Trello ${dueDateOnly} -> ${dueDate} | ${items.length} ítem(s) de checklist`,
      );
    } catch (error) {
      failedCount += 1;
      console.error(`No se pudo crear "${card.name}" (${card.id}): ${error.message}`);

      continue;
    }

    for (const item of items) {
      await pause();

      try {
        await addChecklistItem(createdTaskId, item);
        checklistCreatedCount += 1;
      } catch (error) {
        checklistFailedCount += 1;
        console.error(`No se pudo añadir el ítem "${item}" a "${card.name}": ${error.message}`);
      }
    }

    await pause();
  }

  console.log(
    `=== FIN: ${createdCount} creada(s), ${skippedCount} omitida(s) por existir, ${failedCount} fallida(s), `
    + `${checklistCreatedCount} ítem(s) de checklist creados, ${checklistFailedCount} ítem(s) fallidos ===`,
  );

  if (failedCount > 0 || checklistFailedCount > 0) {
    process.exitCode = 1;
  }
}

try {
  await main();
} catch (error) {
  console.error(`[trello→habitica] ERROR: ${error.message}`);

  if (error.stack) {
    console.error(error.stack);
  }

  process.exitCode = 1;
}
