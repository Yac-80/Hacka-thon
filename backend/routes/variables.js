// =====================================================================
// ROUTES DES VARIABLES : /api/variables
//
//   GET    /api/variables                  liste des variables (tous les utilisateurs connectés)
//   GET    /api/variables/:id/measures     dernières mesures d'une variable (?limit=N)
//   POST   /api/variables                  création            (administrateur uniquement)
//   PUT    /api/variables/:id              modification        (administrateur uniquement)
//   DELETE /api/variables/:id              suppression         (administrateur uniquement)
//
// La connexion est déjà exigée pour toute l'API par server.js ;
// exigerAdmin restreint en plus les opérations d'écriture au rôle "admin".
// =====================================================================

const express = require('express');
const pool = require('../pool'); // pool de connexions MariaDB (async / await)
const auth = require('../auth');
const scheduler = require('../scheduler');

const router = express.Router();

// Valeurs autorisées pour les réglages Modbus.
const TYPES_REGISTRE = ['holding', 'input', 'coil', 'discrete'];
const FORMATS = ['uint16', 'int16', 'float32'];

// Nombre de mesures renvoyées par défaut, et maximum autorisé.
const LIMITE_PAR_DEFAUT = 100;
const LIMITE_MAXIMALE = 5000;

// Requête de base : une variable avec l'ancienneté de sa dernière mesure (en secondes).
// seconds_since_last vaut NULL tant qu'aucune mesure n'a été enregistrée.
const SELECT_VARIABLES = `
  SELECT v.id, v.name, v.plc_ip, v.register_address, v.frequency_seconds,
         v.unit_id, v.register_type, v.data_type, v.swap_words, v.divisor, v.measure_unit,
         (SELECT TIMESTAMPDIFF(SECOND, MAX(m.recorded_at), NOW())
            FROM measure m WHERE m.variable_id = v.id) AS seconds_since_last
    FROM variables v`;

// Met en forme une ligne SQL pour la réponse JSON.
function formater(ligne) {
  return {
    ...ligne,
    swap_words: Boolean(ligne.swap_words),
    seconds_since_last: ligne.seconds_since_last === null ? null : Math.max(0, Number(ligne.seconds_since_last)),
  };
}

// Relance la collecte périodique : à appeler après toute modification des variables.
async function recharger() {
  try {
    await scheduler.reload();
  } catch (err) {
    console.error('Erreur au rechargement de la collecte :', err.message);
  }
}

// Convertit un paramètre d'URL en entier strictement positif (null si invalide).
function lireIdentifiant(texte) {
  const id = Number(texte);
  return Number.isInteger(id) && id > 0 ? id : null;
}

// Vérifie le corps d'une requête de création / modification.
// Renvoie { erreur } si une valeur est invalide, sinon { donnees } prêtes pour la base.
function lireDonnees(corps) {
  corps = corps || {};

  const name = String(corps.name ?? '').trim();
  if (!name) return { erreur: 'Le nom est obligatoire' };
  if (name.length > 100) return { erreur: 'Le nom est trop long (100 caractères maximum)' };

  const plcIp = String(corps.plc_ip ?? '').trim();
  if (!plcIp) return { erreur: 'L\'adresse IP est obligatoire' };
  if (plcIp.length > 100) return { erreur: 'L\'adresse IP est trop longue' };

  const registre = Number(corps.register_address);
  if (!Number.isInteger(registre) || registre < 0 || registre > 65535) {
    return { erreur: 'Le registre doit être un entier compris entre 0 et 65535' };
  }

  const frequence = Number(corps.frequency_seconds);
  if (!Number.isInteger(frequence) || frequence < 1 || frequence > 86400) {
    return { erreur: 'La fréquence doit être un entier de secondes compris entre 1 et 86400' };
  }

  const unitId = corps.unit_id === undefined ? 1 : Number(corps.unit_id);
  if (!Number.isInteger(unitId) || unitId < 0 || unitId > 255) {
    return { erreur: 'L\'Unit ID doit être un entier compris entre 0 et 255' };
  }

  const typeRegistre = corps.register_type === undefined ? 'holding' : corps.register_type;
  if (!TYPES_REGISTRE.includes(typeRegistre)) return { erreur: 'Type d\'objet Modbus invalide' };

  let format = corps.data_type === undefined ? 'uint16' : corps.data_type;
  if (!FORMATS.includes(format)) return { erreur: 'Format de valeur invalide' };
  // Un bit n'a pas de format numérique : on impose la valeur neutre.
  if (typeRegistre === 'coil' || typeRegistre === 'discrete') format = 'uint16';

  const diviseur = corps.divisor === undefined ? 1 : Number(corps.divisor);
  if (!Number.isFinite(diviseur) || diviseur <= 0) return { erreur: 'Le diviseur doit être un nombre strictement positif' };

  const unite = String(corps.measure_unit ?? '').trim();
  if (unite.length > 20) return { erreur: 'L\'unité est trop longue (20 caractères maximum)' };

  return {
    donnees: [name, plcIp, registre, frequence, unitId, typeRegistre, format, corps.swap_words ? 1 : 0, diviseur, unite],
  };
}

// ---------- LISTE DES VARIABLES ----------
router.get('/', async (req, res) => {
  try {
    const [lignes] = await pool.query(`${SELECT_VARIABLES} ORDER BY v.id`);
    res.json(lignes.map(formater));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------- MESURES D'UNE VARIABLE ----------
// Renvoie les N dernières mesures, de la plus ancienne à la plus récente.
router.get('/:id/measures', async (req, res) => {
  const id = lireIdentifiant(req.params.id);
  if (!id) return res.status(400).json({ error: 'Identifiant invalide' });

  let limite = Number(req.query.limit);
  if (!Number.isInteger(limite) || limite < 1) limite = LIMITE_PAR_DEFAUT;
  limite = Math.min(limite, LIMITE_MAXIMALE);

  try {
    // La sous-requête récupère les N plus récentes, la requête externe les remet dans l'ordre chronologique.
    const [mesures] = await pool.query(
      `SELECT id, \`value\`, recorded_at FROM (
         SELECT id, \`value\`, recorded_at FROM measure
          WHERE variable_id = ? ORDER BY recorded_at DESC, id DESC LIMIT ?
       ) AS dernieres ORDER BY recorded_at ASC, id ASC`,
      [id, limite]
    );
    res.json(mesures);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------- CRÉATION (administrateur) ----------
router.post('/', auth.exigerConnexion, auth.exigerAdmin, async (req, res) => {
  const { erreur, donnees } = lireDonnees(req.body);
  if (erreur) return res.status(400).json({ error: erreur });

  try {
    const [resultat] = await pool.query(
      `INSERT INTO variables
         (name, plc_ip, register_address, frequency_seconds, unit_id, register_type, data_type, swap_words, divisor, measure_unit)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      donnees
    );
    await recharger();
    const [lignes] = await pool.query(`${SELECT_VARIABLES} WHERE v.id = ?`, [resultat.insertId]);
    res.status(201).json(formater(lignes[0]));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------- MODIFICATION (administrateur) ----------
router.put('/:id', auth.exigerConnexion, auth.exigerAdmin, async (req, res) => {
  const id = lireIdentifiant(req.params.id);
  if (!id) return res.status(400).json({ error: 'Identifiant invalide' });

  const { erreur, donnees } = lireDonnees(req.body);
  if (erreur) return res.status(400).json({ error: erreur });

  try {
    const [resultat] = await pool.query(
      `UPDATE variables
          SET name = ?, plc_ip = ?, register_address = ?, frequency_seconds = ?, unit_id = ?,
              register_type = ?, data_type = ?, swap_words = ?, divisor = ?, measure_unit = ?
        WHERE id = ?`,
      [...donnees, id]
    );
    if (resultat.affectedRows === 0) return res.status(404).json({ error: 'Variable introuvable' });

    await recharger();
    const [lignes] = await pool.query(`${SELECT_VARIABLES} WHERE v.id = ?`, [id]);
    res.json(formater(lignes[0]));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------- SUPPRESSION (administrateur) ----------
// Les mesures de la variable sont supprimées automatiquement (clé étrangère ON DELETE CASCADE).
router.delete('/:id', auth.exigerConnexion, auth.exigerAdmin, async (req, res) => {
  const id = lireIdentifiant(req.params.id);
  if (!id) return res.status(400).json({ error: 'Identifiant invalide' });

  try {
    const [resultat] = await pool.query('DELETE FROM variables WHERE id = ?', [id]);
    if (resultat.affectedRows === 0) return res.status(404).json({ error: 'Variable introuvable' });

    await recharger();
    res.status(204).end();
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;