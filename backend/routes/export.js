// =====================================================================
// ROUTE D'EXPORT CSV : GET /api/export?from=AAAA-MM-JJ&to=AAAA-MM-JJ[&variable_id=N]
//
// Renvoie l'historique des mesures entre deux dates (incluses) au format CSV.
// Le séparateur est le point-virgule et la virgule sert de séparateur décimal,
// ce qui permet une ouverture directe dans Excel en version française.
// =====================================================================

const express = require('express');
const pool = require('../pool'); // pool de connexions MariaDB (async / await)

const router = express.Router();

// Nombre maximal de lignes exportées, pour protéger le serveur.
const LIGNES_MAX = 500000;

// Vérifie qu'une chaîne est une date réelle au format AAAA-MM-JJ.
function dateValide(texte) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(texte || '')) return false;
  const date = new Date(`${texte}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === texte;
}

// Met une valeur sous forme d'une cellule CSV (guillemets si le texte contient ; " ou un saut de ligne).
function cellule(valeur) {
  const texte = String(valeur ?? '');
  return /[;"\r\n]/.test(texte) ? `"${texte.replace(/"/g, '""')}"` : texte;
}

router.get('/', async (req, res) => {
  const { from, to } = req.query;
  if (!dateValide(from) || !dateValide(to)) {
    return res.status(400).json({ error: 'Les dates "from" et "to" sont obligatoires (format AAAA-MM-JJ)' });
  }
  if (from > to) {
    return res.status(400).json({ error: 'La date de début doit précéder la date de fin' });
  }

  // Filtre facultatif sur une variable.
  let filtreVariable = '';
  const parametres = [`${from} 00:00:00`, `${to} 23:59:59`];
  if (req.query.variable_id) {
    const id = Number(req.query.variable_id);
    if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'variable_id invalide' });
    filtreVariable = 'AND v.id = ?';
    parametres.push(id);
  }
  parametres.push(LIGNES_MAX);

  try {
    const [lignes] = await pool.query(
      `SELECT v.name, v.plc_ip, v.measure_unit, m.\`value\`, m.recorded_at
         FROM measure m
         JOIN variables v ON v.id = m.variable_id
        WHERE m.recorded_at >= ? AND m.recorded_at <= ? ${filtreVariable}
        ORDER BY v.name, m.recorded_at
        LIMIT ?`,
      parametres
    );

    // En-tête puis une ligne par mesure. La date est exprimée en UTC (fuseau de la base).
    const csv = ['Variable;Adresse IP;Valeur;Unité;Date (UTC)'];
    for (const l of lignes) {
      const date = new Date(l.recorded_at).toISOString().slice(0, 19).replace('T', ' ');
      csv.push([
        cellule(l.name),
        cellule(l.plc_ip),
        cellule(String(l.value).replace('.', ',')),
        cellule(l.measure_unit),
        date,
      ].join(';'));
    }

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="export_${from}_${to}.csv"`);
    // Le BOM (\uFEFF) permet à Excel de reconnaître l'encodage UTF-8.
    res.send('\uFEFF' + csv.join('\r\n') + '\r\n');
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;