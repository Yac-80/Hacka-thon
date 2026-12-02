// =====================================================================
// SERVEUR PRINCIPAL DU BACKEND (Node.js + Express)
//
// Rôle : exposer l'API REST utilisée par le site de supervision et démarrer
// la collecte périodique des mesures auprès des automates (scheduler).
//
// Ordre de déclaration des routes (important) :
//   1. /api/health          publique (contrôle de disponibilité)
//   2. /api/login, /logout, /me   authentification
//   3. barrière de sécurité : tout ce qui suit exige une session valide
//   4. /api/variables, /api/export
// =====================================================================

require('dotenv').config();

const express = require('express');
const cors = require('cors');

const pool = require('./pool'); // pool de connexions MariaDB (async / await)
const auth = require('./auth');
const scheduler = require('./scheduler');
const authRoutes = require('./routes/auth');
const variablesRoutes = require('./routes/variables');
const exportRoutes = require('./routes/export');

const app = express();
const PORT = process.env.PORT || 3000;

// CORS : autorise le site (servi sur un autre port) à appeler l'API,
// y compris avec l'en-tête Authorization.
app.use(cors());
// Lecture automatique des corps de requête au format JSON.
app.use(express.json());

// ---------- 1. Route publique de contrôle ----------
// Vérifie que le serveur répond et que la base de données est joignable.
app.get('/api/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok' });
  } catch (err) {
    res.status(500).json({ status: 'erreur', error: err.message });
  }
});

// ---------- 2. Authentification (publique : /api/login) ----------
app.use('/api', authRoutes);

// ---------- 3. Barrière de sécurité ----------
// Toute route déclarée après cette ligne exige une session valide (jeton Bearer).
app.use('/api', auth.exigerConnexion);

// ---------- 4. Routes protégées ----------
app.use('/api/variables', variablesRoutes);
app.use('/api/export', exportRoutes);

// Route inconnue : réponse JSON plutôt que la page d'erreur HTML par défaut.
app.use('/api', (req, res) => {
  res.status(404).json({ error: 'Route introuvable' });
});

// Gestionnaire d'erreurs global (ex. corps JSON mal formé).
app.use((err, req, res, next) => {
  const statut = err.status || 500;
  res.status(statut).json({ error: statut === 400 ? 'Requête invalide' : err.message });
});

// ---------- Démarrage ----------
app.listen(PORT, async () => {
  console.log(`Backend sur http://localhost:${PORT}`);

  // Création de la table des comptes et des comptes par défaut (premier démarrage uniquement).
  try {
    await auth.initialiser();
  } catch (err) {
    console.error('Erreur initialisation des comptes :', err.message);
  }

  // Démarrage de la collecte périodique des mesures.
  scheduler.reload().catch((err) => console.error('Erreur au démarrage de la collecte :', err.message));
});