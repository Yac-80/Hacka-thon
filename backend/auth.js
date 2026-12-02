// =====================================================================
// AUTHENTIFICATION ET RÔLES
// Ce module gère : les comptes (table "users"), les mots de passe,
// les sessions (jeton remis après connexion) et les contrôles d'accès.
//
// Deux rôles :
//   admin    : peut tout faire (ajouter, modifier, supprimer des variables)
//   operator : peut seulement consulter les mesures et exporter
//
// Aucune bibliothèque externe : le module "crypto" fourni par Node.js suffit.
// =====================================================================

const crypto = require('crypto');

// Pool de connexions MariaDB, compatible avec async / await (voir pool.js).
const pool = require('./pool');

// ---------- Réglages ----------
const DUREE_SESSION_MS = 8 * 60 * 60 * 1000; // durée de validité d'une session : 8 heures
const MAX_ECHECS = 10;                        // nombre d'échecs consécutifs avant blocage
const BLOCAGE_MS = 60 * 1000;                // durée du blocage : 1 minute

// Comptes créés automatiquement au premier démarrage (si la table est vide).
// Les mots de passe sont enregistrés hachés : ils ne peuvent pas être relus en base.
const COMPTES_PAR_DEFAUT = [
  { login: 'Yacine', motDePasse: '123456', role: 'admin' },
  { login: 'Operateur1', motDePasse: 'Operateur1', role: 'operator' },
  { login: 'Operateur2', motDePasse: 'Operateur2', role: 'operator' },
  { login: 'Operateur3', motDePasse: 'Operateur3', role: 'operator' },
  { login: 'Operateur4', motDePasse: 'Operateur4', role: 'operator' },
  { login: 'Operateur5', motDePasse: 'Operateur5', role: 'operator' },
];

// ---------- Mémoire du serveur ----------
// Sessions actives : jeton -> { user, expire }.
// Elles sont perdues au redémarrage du backend (les utilisateurs doivent se reconnecter).
const sessions = new Map();
// Échecs de connexion : "adresse|identifiant" -> { nb, bloqueJusqua }
const echecs = new Map();

// ---------- Mots de passe ----------

// Transforme un mot de passe en "sel:empreinte" (algorithme scrypt).
// Le sel est aléatoire : deux comptes de même mot de passe ont des empreintes différentes.
function hacherMotDePasse(motDePasse) {
  const sel = crypto.randomBytes(16).toString('hex');
  const empreinte = crypto.scryptSync(motDePasse, sel, 64).toString('hex');
  return `${sel}:${empreinte}`;
}

// Vérifie un mot de passe saisi par rapport à l'empreinte enregistrée.
function verifierMotDePasse(motDePasse, stocke) {
  const [sel, empreinte] = String(stocke).split(':');
  if (!sel || !empreinte) return false;
  const calcule = crypto.scryptSync(motDePasse, sel, 64);
  const attendu = Buffer.from(empreinte, 'hex');
  // timingSafeEqual compare en temps constant : la durée du calcul ne révèle rien.
  return attendu.length === calcule.length && crypto.timingSafeEqual(calcule, attendu);
}

// Empreinte factice, utilisée lorsque l'identifiant n'existe pas : le temps de réponse
// reste identique et ne permet pas de deviner quels identifiants sont valides.
const FAUSSE_EMPREINTE = hacherMotDePasse('empreinte-factice');

// ---------- Démarrage : table des comptes ----------

// Crée la table "users" si nécessaire, puis les comptes par défaut si elle est vide.
// À appeler une fois au démarrage du backend.
async function initialiser() {
  await pool.query(
    `CREATE TABLE IF NOT EXISTS users (
       id INT AUTO_INCREMENT PRIMARY KEY,
       login VARCHAR(50) NOT NULL UNIQUE,
       password_hash VARCHAR(200) NOT NULL,
       role VARCHAR(20) NOT NULL DEFAULT 'operator'
     )`
  );

  const [[{ nb }]] = await pool.query('SELECT COUNT(*) AS nb FROM users');
  if (Number(nb) > 0) return; // des comptes existent déjà : aucune modification

  for (const compte of COMPTES_PAR_DEFAUT) {
    await pool.query('INSERT INTO users (login, password_hash, role) VALUES (?, ?, ?)', [
      compte.login,
      hacherMotDePasse(compte.motDePasse),
      compte.role,
    ]);
  }
  console.log(`[auth] ${COMPTES_PAR_DEFAUT.length} comptes créés (1 admin, ${COMPTES_PAR_DEFAUT.length - 1} opérateurs)`);
}

// ---------- Sessions ----------

// Crée une session et renvoie son jeton (32 octets aléatoires, en hexadécimal).
function ouvrirSession(user) {
  const jeton = crypto.randomBytes(32).toString('hex');
  sessions.set(jeton, { user, expire: Date.now() + DUREE_SESSION_MS });
  return jeton;
}

function fermerSession(jeton) {
  sessions.delete(jeton);
}

// Nettoyage périodique (toutes les 10 minutes) des sessions expirées.
setInterval(() => {
  const maintenant = Date.now();
  for (const [jeton, session] of sessions) {
    if (session.expire < maintenant) sessions.delete(jeton);
  }
}, 10 * 60 * 1000).unref(); // unref() : ce minuteur n'empêche pas l'arrêt du processus

// ---------- Connexion ----------

// Nombre de secondes restantes avant la fin d'un blocage (0 si non bloqué).
function secondesDeBlocage(cle) {
  const echec = echecs.get(cle);
  if (!echec || echec.bloqueJusqua <= Date.now()) return 0;
  return Math.ceil((echec.bloqueJusqua - Date.now()) / 1000);
}

// Enregistre un échec de connexion et déclenche le blocage au-delà de MAX_ECHECS.
function noterEchec(cle) {
  const echec = echecs.get(cle) || { nb: 0, bloqueJusqua: 0 };
  echec.nb += 1;
  if (echec.nb >= MAX_ECHECS) {
    echec.bloqueJusqua = Date.now() + BLOCAGE_MS;
    echec.nb = 0;
  }
  echecs.set(cle, echec);
}

// Tente une connexion. Renvoie toujours un objet :
//   succès : { statut: 200, token, user }
//   échec  : { statut: 400 | 401 | 429, erreur: 'message' }
async function connecter(login, motDePasse, adresse) {
  login = String(login ?? '').trim();
  motDePasse = String(motDePasse ?? '');

  if (!login || !motDePasse) {
    return { statut: 400, erreur: 'Identifiant et mot de passe requis' };
  }
  if (login.length > 50 || motDePasse.length > 200) {
    return { statut: 400, erreur: 'Identifiant ou mot de passe trop long' };
  }

  const cle = `${adresse}|${login.toLowerCase()}`;
  const attente = secondesDeBlocage(cle);
  if (attente > 0) {
    return { statut: 429, erreur: `Trop de tentatives. Réessayez dans ${attente} s.` };
  }

  const [lignes] = await pool.query(
    'SELECT id, login, password_hash, role FROM users WHERE LOWER(login) = LOWER(?)',
    [login]
  );
  const compte = lignes[0];

  // Une empreinte est toujours vérifiée (réelle ou factice) avant de décider du résultat.
  const motDePasseBon = verifierMotDePasse(motDePasse, compte ? compte.password_hash : FAUSSE_EMPREINTE);
  if (!compte || !motDePasseBon) {
    noterEchec(cle);
    return { statut: 401, erreur: 'Identifiant ou mot de passe incorrect' };
  }

  echecs.delete(cle);
  const user = { id: compte.id, login: compte.login, role: compte.role };
  return { statut: 200, token: ouvrirSession(user), user };
}

// ---------- Contrôles d'accès (middlewares Express) ----------

// Exige une session valide : le navigateur envoie "Authorization: Bearer <jeton>".
// En cas de succès, l'utilisateur est disponible dans req.user.
function exigerConnexion(req, res, next) {
  const entete = req.headers.authorization || '';
  const jeton = entete.startsWith('Bearer ') ? entete.slice(7) : '';
  const session = sessions.get(jeton);

  if (!session || session.expire < Date.now()) {
    sessions.delete(jeton);
    return res.status(401).json({ error: 'Connexion requise' }); // 401 : non authentifié
  }

  req.token = jeton;
  req.user = session.user;
  next();
}

// Exige le rôle administrateur (à placer après exigerConnexion).
function exigerAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Action réservée aux administrateurs' }); // 403 : accès refusé
  }
  next();
}

module.exports = {
  initialiser,
  connecter,
  fermerSession,
  exigerConnexion,
  exigerAdmin,
  hacherMotDePasse,
  verifierMotDePasse,
};