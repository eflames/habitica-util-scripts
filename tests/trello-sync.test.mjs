/**
 * Pruebas del sync Trello → Habitica contra un mock de las dos APIs.
 *
 *   node tests/trello-sync.test.mjs
 *
 * Levanta un servidor HTTP que imita a Trello y a Habitica, ejecuta el script
 * como proceso hijo (igual que el panel: Node puro, configuración por `env`) y
 * comprueba el resultado. No toca ninguna cuenta real.
 */

import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(TEST_DIR, '..', 'sync-trello-to-habitica.mjs');
const CARACAS_OFFSET_MS = 4 * 60 * 60 * 1000;
const TRELLO_TOKEN = 'trello-token-secret-999';

// Tarjetas de prueba. La fecha es un instante: 16:00Z es mediodía en Caracas,
// así que el día del calendario es el mismo 20 y 21 de noviembre.
const CARDS = {
  proposal: {
    id: 'aaaaaaaaaaaaaaaaaaaaaaaa',
    name: 'Preparar propuesta',
    desc: 'Detalle de la propuesta para el cliente.',
    due: '2026-11-20T16:00:00.000Z',
    dueComplete: false,
    closed: false,
    shortUrl: 'https://trello.com/c/aaa',
    idBoard: 'board1',
    idList: 'list1',
    idChecklists: ['chk1'],
  },
  noDue: {
    id: 'bbbbbbbbbbbbbbbbbbbbbbbb',
    name: 'Sin fecha',
    desc: '',
    due: null,
    dueComplete: false,
    closed: false,
    shortUrl: 'https://trello.com/c/bbb',
    idBoard: 'board1',
    idList: 'list1',
    idChecklists: [],
  },
  done: {
    id: 'cccccccccccccccccccccccc',
    name: 'Ya terminada en Trello',
    desc: '',
    due: '2026-11-19T16:00:00.000Z',
    dueComplete: true,
    closed: false,
    shortUrl: 'https://trello.com/c/ccc',
    idBoard: 'board1',
    idList: 'list1',
    idChecklists: [],
  },
  imported: {
    id: 'dddddddddddddddddddddddd',
    name: 'Ya importada antes',
    desc: '',
    due: '2026-11-18T16:00:00.000Z',
    dueComplete: false,
    closed: false,
    shortUrl: 'https://trello.com/c/ddd',
    idBoard: 'board1',
    idList: 'list1',
    idChecklists: [],
  },
  archived: {
    id: 'eeeeeeeeeeeeeeeeeeeeeeee',
    name: 'Archivada',
    desc: '',
    due: '2026-11-18T16:00:00.000Z',
    dueComplete: false,
    closed: true,
    shortUrl: 'https://trello.com/c/eee',
    idBoard: 'board1',
    idList: 'list1',
    idChecklists: [],
  },
  simple: {
    id: 'ffffffffffffffffffffffff',
    name: 'Llamar al banco',
    desc: '',
    due: '2026-11-21T16:00:00.000Z',
    dueComplete: false,
    closed: false,
    shortUrl: 'https://trello.com/c/fff',
    idBoard: 'board1',
    idList: 'list1',
    idChecklists: [],
  },
  // Tiene checklists declaradas pero el detalle no las trae: fuerza el fallback
  // a /cards/{id}/checklists.
  lazyChecklist: {
    id: '111111111111111111111111',
    name: 'Con checklist aparte',
    desc: '',
    due: '2026-11-22T16:00:00.000Z',
    dueComplete: false,
    closed: false,
    shortUrl: 'https://trello.com/c/ggg',
    idBoard: 'board1',
    idList: 'list1',
    idChecklists: ['chk2'],
  },
};

const CARD_DETAILS = {
  [CARDS.proposal.id]: {
    ...CARDS.proposal,
    board: { id: 'board1', name: 'Gremio' },
    list: { id: 'list1', name: 'En curso' },
    checklists: [{
      id: 'chk1',
      name: 'Pasos',
      checkItems: [
        { id: 'i1', name: 'Paso uno', state: 'incomplete' },
        { id: 'i2', name: 'Paso dos', state: 'complete' },
      ],
    }],
  },
  [CARDS.simple.id]: {
    ...CARDS.simple,
    board: { id: 'board1', name: 'Personal' },
    list: { id: 'list1', name: 'Hoy' },
    checklists: [],
  },
  [CARDS.lazyChecklist.id]: {
    ...CARDS.lazyChecklist,
    board: { id: 'board1', name: 'Gremio' },
    list: { id: 'list1', name: 'Pendientes' },
    // Sin `checklists`: el script debe pedirlas aparte.
  },
};

const EXTRA_CHECKLISTS = {
  [CARDS.lazyChecklist.id]: [{
    id: 'chk2',
    name: 'Detalles',
    checkItems: [{ id: 'i3', name: 'Aparte uno', state: 'incomplete' }],
  }],
};

const REQUIRED_TAG = { id: 'tag-terrenos', name: '🏯 Terrenos del Gremio' };

function startMock({
  cards = Object.values(CARDS),
  tags = [REQUIRED_TAG],
  todos = [],
  trelloUnauthorized = false,
} = {}) {
  const state = {
    cards,
    tags,
    todos: [...todos],
    completedTodos: [],
    created: [],
    checklistItems: [],
  };

  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://mock');
    const chunks = [];

    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body = null;

      if (raw !== '') {
        try {
          body = JSON.parse(raw);
        } catch {
          body = raw;
        }
      }

      const reply = (status, payload) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(payload));
      };

      // --- Trello ---
      if (trelloUnauthorized) {
        res.writeHead(401, { 'Content-Type': 'text/plain' });
        return res.end('invalid token');
      }

      if (url.pathname === '/1/members/me/cards' && req.method === 'GET') {
        return reply(200, state.cards);
      }

      const trelloDetail = url.pathname.match(/^\/1\/cards\/([^/]+)$/);
      if (trelloDetail && req.method === 'GET') {
        const detail = CARD_DETAILS[decodeURIComponent(trelloDetail[1])];
        return detail ? reply(200, detail) : reply(404, { message: 'Card not found' });
      }

      const trelloChecklists = url.pathname.match(/^\/1\/cards\/([^/]+)\/checklists$/);
      if (trelloChecklists && req.method === 'GET') {
        return reply(200, EXTRA_CHECKLISTS[decodeURIComponent(trelloChecklists[1])] ?? []);
      }

      // --- Habitica ---
      if (url.pathname === '/api/v3/tags' && req.method === 'GET') {
        return reply(200, { success: true, data: state.tags });
      }

      if (url.pathname === '/api/v3/tasks/user' && req.method === 'GET') {
        const type = url.searchParams.get('type');

        return reply(200, {
          success: true,
          data: type === 'completedTodos' ? state.completedTodos : state.todos,
        });
      }

      if (url.pathname === '/api/v3/tasks/user' && req.method === 'POST') {
        const task = { ...body, id: `task-${state.created.length + 1}`, checklist: [] };
        state.created.push(task);
        state.todos.push(task);

        return reply(201, { success: true, data: task });
      }

      const checklist = url.pathname.match(/^\/api\/v3\/tasks\/([^/]+)\/checklist$/);
      if (checklist && req.method === 'POST') {
        const item = { id: `item-${state.checklistItems.length + 1}`, text: body.text };
        state.checklistItems.push({ taskId: decodeURIComponent(checklist[1]), text: body.text });

        return reply(200, { success: true, data: item });
      }

      return reply(404, { success: false, message: `Ruta no simulada: ${req.method} ${url.pathname}` });
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();

      resolve({
        state,
        base: `http://127.0.0.1:${port}`,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

function runScript(base, extraEnv = {}) {
  const env = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    TRELLO_API_KEY: 'trello-key-123',
    TRELLO_TOKEN,
    TRELLO_API_BASE: `${base}/1`,
    HABITICA_USER_ID: 'habitica-user-id',
    HABITICA_API_TOKEN: 'habitica-token-secret-888',
    HABITICA_API_BASE: `${base}/api/v3`,
    HABITICA_TIMEZONE: 'America/Caracas',
    HABITICA_REQUEST_DELAY_MS: '0',
    ...extraEnv,
  };

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SCRIPT], { cwd: path.join(TEST_DIR, '..'), env });
    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

let failures = 0;
let checks = 0;

function check(label, condition, detail = '') {
  checks += 1;

  if (condition) {
    console.log(`  ok  ${label}`);

    return;
  }

  failures += 1;
  console.error(`  FALLA  ${label}${detail ? `\n         ${detail}` : ''}`);
}

function expectedMidnight(dateOnly) {
  return new Date(Date.parse(`${dateOnly}T00:00:00Z`) + CARACAS_OFFSET_MS).toISOString();
}

async function testPrimeraSincronizacion() {
  console.log('\n[1] Primera ejecución: importa lo que corresponde y omite el resto');
  const mock = await startMock({
    todos: [{
      id: 'task-vieja',
      text: 'Ya importada antes',
      notes: `Tablero: X\nTrello card ID: ${CARDS.imported.id}`,
    }],
  });

  try {
    const result = await runScript(mock.base);

    check('termina con código 0', result.code === 0, `código ${result.code}\n${result.stderr}`);
    check('crea 3 tareas', mock.state.created.length === 3, `creadas: ${mock.state.created.length}`);
    check('la primera es la más urgente', mock.state.created[0]?.text === 'Preparar propuesta');
    check(
      'la fecha es la medianoche local de Caracas',
      mock.state.created[0]?.date === expectedMidnight('2026-11-20'),
      `date=${mock.state.created[0]?.date}`,
    );
    check('aplica el tag existente', mock.state.created[0]?.tags?.[0] === REQUIRED_TAG.id);
    check('aplica la dificultad media', mock.state.created[0]?.priority === 1.5);
    check('el tipo es todo', mock.state.created[0]?.type === 'todo');

    const notes = mock.state.created[0]?.notes ?? '';
    check('las notas llevan la descripción', notes.includes('Detalle de la propuesta'));
    check('las notas llevan tablero y lista', notes.includes('Tablero: Gremio') && notes.includes('Lista: En curso'));
    check('las notas llevan el enlace', notes.includes('https://trello.com/c/aaa'));
    check('las notas llevan el ID de deduplicación', notes.includes(`Trello card ID: ${CARDS.proposal.id}`));

    check('no importa la tarjeta sin fecha', !mock.state.created.some((t) => t.text === 'Sin fecha'));
    check('no importa la completada', !mock.state.created.some((t) => t.text === 'Ya terminada en Trello'));
    check('no importa la archivada', !mock.state.created.some((t) => t.text === 'Archivada'));
    check('no reimporta la que ya existe', !mock.state.created.some((t) => t.text === 'Ya importada antes'));

    check('crea los ítems de checklist', mock.state.checklistItems.length === 3, `ítems: ${mock.state.checklistItems.length}`);
    check(
      'los ítems van a la tarea correcta',
      mock.state.checklistItems.filter((item) => item.taskId === 'task-1').length === 2,
      JSON.stringify(mock.state.checklistItems),
    );
    check(
      'resuelve el checklist que el detalle no traía',
      mock.state.checklistItems.some((item) => item.text === 'Aparte uno'),
    );
    check(
      'el resumen sale por consola',
      /3 creada\(s\).*1 omitida\(s\)/.test(result.stdout),
      result.stdout.trim().split('\n').at(-1),
    );
    check('no filtra el token de Trello', !`${result.stdout}${result.stderr}`.includes(TRELLO_TOKEN));
    check('no filtra el token de Habitica', !`${result.stdout}${result.stderr}`.includes('habitica-token-secret-888'));
  } finally {
    await mock.close();
  }
}

async function testFallbackChecklist() {
  console.log('\n[2] Fallback: la tarjeta declara checklists pero el detalle no las trae');
  const mock = await startMock({ cards: [CARDS.lazyChecklist] });

  try {
    const result = await runScript(mock.base);

    check('termina con código 0', result.code === 0, `código ${result.code}\n${result.stderr}`);
    check('crea 1 tarea', mock.state.created.length === 1);
    check(
      'crea el ítem del endpoint secundario',
      mock.state.checklistItems.length === 1 && mock.state.checklistItems[0].text === 'Aparte uno',
      JSON.stringify(mock.state.checklistItems),
    );
  } finally {
    await mock.close();
  }
}

async function testIdempotencia() {
  console.log('\n[3] Segunda ejecución sobre lo ya creado: no duplica');
  const mock = await startMock({ cards: [CARDS.proposal, CARDS.simple] });

  try {
    const primera = await runScript(mock.base);
    const segunda = await runScript(mock.base);

    check('la primera crea 2', primera.code === 0 && mock.state.created.length === 2);
    check('la segunda termina con código 0', segunda.code === 0, segunda.stderr);
    check('la segunda no crea nada', mock.state.created.length === 2, `total: ${mock.state.created.length}`);
    check('la segunda reporta 2 omitidas', /0 creada\(s\), 2 omitida\(s\)/.test(segunda.stdout), segunda.stdout.trim().split('\n').at(-1));
  } finally {
    await mock.close();
  }
}

async function testTagInexistente() {
  console.log('\n[4] Tag inexistente en Habitica: falla con un mensaje claro');
  const mock = await startMock({ cards: [CARDS.simple], tags: [{ id: 'tag-otro', name: 'otro tag' }] });

  try {
    const result = await runScript(mock.base);

    check('termina con código 1', result.code === 1, `código ${result.code}`);
    check('explica que falta el tag', result.stderr.includes('No existe el tag'), result.stderr.trim());
    check('no crea nada', mock.state.created.length === 0);
  } finally {
    await mock.close();
  }
}

async function testDryRun() {
  console.log('\n[5] SYNC_DRY_RUN: informa sin escribir');
  const mock = await startMock({ cards: [CARDS.proposal, CARDS.simple] });

  try {
    const result = await runScript(mock.base, { SYNC_DRY_RUN: 'true' });

    check('termina con código 0', result.code === 0, result.stderr);
    check('no crea tareas', mock.state.created.length === 0);
    check('no crea ítems de checklist', mock.state.checklistItems.length === 0);
    check('informa de lo que haría', result.stdout.includes('[PRUEBA] Se crearía: "Preparar propuesta"'), result.stdout);
    check('informa de la fecha convertida', result.stdout.includes(expectedMidnight('2026-11-20')), result.stdout);
  } finally {
    await mock.close();
  }
}

async function testLimiteDeTarjetas() {
  console.log('\n[6] SYNC_MAX_CARDS: corta el lote y avisa');
  const mock = await startMock({ cards: [CARDS.proposal, CARDS.simple] });

  try {
    const result = await runScript(mock.base, { SYNC_MAX_CARDS: '1' });

    check('termina con código 0', result.code === 0, result.stderr);
    check('crea solo 1', mock.state.created.length === 1, `creadas: ${mock.state.created.length}`);
    check('importa la más urgente', mock.state.created[0]?.text === 'Preparar propuesta');
    check('avisa de lo que queda', result.stdout.includes('Se procesan 1 de 2 tarjetas'), result.stdout);
  } finally {
    await mock.close();
  }
}

async function testCredencialesRechazadas() {
  console.log('\n[7] Credenciales de Trello rechazadas: mensaje específico y código 1');
  const mock = await startMock({ cards: [], trelloUnauthorized: true });

  try {
    const result = await runScript(mock.base);

    check('termina con código 1', result.code === 1, `código ${result.code}`);
    check('señala las credenciales', result.stderr.includes('Trello rechazó las credenciales'), result.stderr.trim());
    check('dice qué variables revisar', result.stderr.includes('TRELLO_API_KEY'), result.stderr.trim());
  } finally {
    await mock.close();
  }
}

async function main() {
  await testPrimeraSincronizacion();
  await testFallbackChecklist();
  await testIdempotencia();
  await testTagInexistente();
  await testDryRun();
  await testLimiteDeTarjetas();
  await testCredencialesRechazadas();

  console.log(`\n${checks - failures}/${checks} comprobaciones correctas`);

  if (failures > 0) {
    console.error(`${failures} comprobación(es) fallida(s)`);
    process.exitCode = 1;
  }
}

await main();
