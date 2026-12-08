// --- CONFIGURACIÓN ---
const HABITICA_USER_ID = 'TU_HABITICA_USER_ID';
const HABITICA_API_TOKEN = 'TU_API_TOKEN';
// ---------------------

function autoJoinQuest() {
  const headers = {
    'x-api-user': HABITICA_USER_ID,
    'x-api-key': HABITICA_API_TOKEN,
    'x-client': HABITICA_USER_ID + '-GoogleAppsScript'
  };

  const response = UrlFetchApp.fetch('https://habitica.com/api/v3/groups/party', {
    method: 'get',
    headers: headers,
    muteHttpExceptions: true
  });
  const party = JSON.parse(response.getContentText());

  if (!party.data || !party.data.quest || !party.data.quest.key) {
    Logger.log('No hay party o no hay misión pendiente.');
    return;
  }

  if (party.data.quest.active === true) {
    Logger.log('La misión ya está en marcha.');
    return;
  }

  if (party.data.quest.members && party.data.quest.members[HABITICA_USER_ID]) {
    Logger.log('Ya estás apuntado a la misión.');
    return;
  }

  // OJO: aceptar la misión es POST. Con GET la API responde 404 y, si no se
  // comprueba la respuesta, el script falla en silencio.
  const accept = UrlFetchApp.fetch('https://habitica.com/api/v3/groups/party/quests/accept', {
    method: 'post',
    headers: headers,
    muteHttpExceptions: true
  });

  Logger.log('Misión aceptada (' + accept.getResponseCode() + '): ' + party.data.quest.key);
}
