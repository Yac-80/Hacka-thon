// =====================================================================
// ACCÈS À LA BASE DE DONNÉES (version "promesses")
//
// Le module db.js du projet exporte un pool de connexions mysql2. Selon la façon
// dont il a été écrit, ce pool peut être :
//   - une version "callback" (require('mysql2')), incompatible avec async / await ;
//   - une version "promesses" (require('mysql2/promise')), directement utilisable ;
//   - un objet qui contient l'un des deux (propriété "pool" ou "promise").
// Ce module renvoie dans tous les cas un pool utilisable avec async / await.
// =====================================================================

const db = require('./db');

function obtenirPool(source) {
  // Cas 1 : db.js exporte un objet { promise: <pool promesses> }
  if (source.promise && typeof source.promise.query === 'function') return source.promise;

  // Cas 2 : db.js exporte un objet { pool: <pool> } ; sinon le module lui-même est le pool.
  const candidat = source.pool || source;

  // Pool "callback" : la méthode promise() fournit la version compatible avec await.
  if (typeof candidat.promise === 'function') return candidat.promise();

  // Pool déjà au format "promesses".
  return candidat;
}

module.exports = obtenirPool(db);