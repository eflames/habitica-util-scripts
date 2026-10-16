/**
 * Auto-aceptar misiones de Habitica — versión para la plataforma app.isdose (Node puro).
 *
 * Cuando tu Party tiene una misión pendiente (te invitaron) y aún no te has unido,
 * la acepta. Si no hay party, no hay misión, la misión ya empezó o ya estás dentro,
 * no hace nada.
 *
 * Ojo con el original de Apps Script (`auto-join-quest.js`): llamaba a
 * `/groups/party/quests/accept` con **GET**, y esa ruta solo existe con **POST**
 * (devuelve 404). Como no comprobaba la respuesta, fallaba en silencio: en la
 * práctica nunca aceptó una misión.
 *
 * Variables de entorno (objeto `env` del script en el panel):
 * {
 *   "HABITICA_USER_ID": "...",
 *   "HABITICA_API_TOKEN": "...",
 *   "SYNC_DRY_RUN": "false"
 * }
 *
 * Opcionales: SYNC_DRY_RUN (default false; "true" solo informa) y HABITICA_API_BASE
 * (para apuntar a un mock). Recomendado programarlo cada 15 o 30 minutos.
 */

const DEFAULT_HABITICA_API_BASE = 'https://habitica.com/api/v3';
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
  return {
    habiticaUserId: requireEnv('HABITICA_USER_ID'),
    habiticaToken: requireEnv('HABITICA_API_TOKEN'),
    dryRun: /^(1|true|yes|si|sí)$/i.test(readEnv('SYNC_DRY_RUN') ?? 'false'),
    apiBase: (readEnv('HABITICA_API_BASE') ?? DEFAULT_HABITICA_API_BASE).replace(/\/+$/, ''),
  };
}

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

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

async function habiticaRequest(method, path) {
  const { status, data } = await requestJson(`${config.apiBase}${path}`, {
    method,
    headers: {
      'x-api-user': config.habiticaUserId,
      'x-api-key': config.habiticaToken,
      'x-client': `${config.habiticaUserId}-isdose`,
      Accept: 'application/json',
    },
  }, { retries: MAX_RETRIES });

  if (status < 200 || status >= 300 || !data || data.success !== true) {
    const message = data && data.message ? data.message : `HTTP ${status}`;

    throw new Error(`Habitica (${status}): ${message}`);
  }

  return data;
}

/** El usuario ya está apuntado a la misión pendiente. */
function alreadyJoined(quest) {
  return Boolean(quest.members && quest.members[config.habiticaUserId]);
}

async function main() {
  config = loadConfig();

  console.log('=== AUTO-ACEPTAR MISIONES DE HABITICA ===');
  console.log(config.dryRun ? 'MODO PRUEBA (no se acepta nada)' : 'Modo real');

  const party = (await habiticaRequest('get', '/groups/party')).data;

  if (!party || typeof party !== 'object') {
    console.log('No perteneces a ningún party (o no tiene datos). Nada que hacer.');

    return;
  }

  const quest = party.quest;

  if (!quest || !quest.key) {
    console.log(`Party "${party.name ?? 'sin nombre'}": no hay ninguna misión pendiente. Nada que hacer.`);

    return;
  }

  console.log(`Misión detectada: "${quest.key}"${party.name ? ` en el party "${party.name}"` : ''}`);

  if (quest.active === true) {
    console.log('La misión ya está en marcha. Nada que hacer.');

    return;
  }

  if (alreadyJoined(quest)) {
    console.log('Ya estás apuntado a la misión. Nada que hacer.');

    return;
  }

  if (config.dryRun) {
    console.log(`[PRUEBA] Aceptaría la misión "${quest.key}".`);

    return;
  }

  await habiticaRequest('post', '/groups/party/quests/accept');
  console.log(`Misión aceptada: "${quest.key}". ¡A por ella!`);
}

try {
  await main();
} catch (error) {
  console.error(`[auto-join-quest] ERROR: ${error.message}`);

  if (error.stack) {
    console.error(error.stack);
  }

  process.exitCode = 1;
}
