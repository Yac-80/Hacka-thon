// Routes d'authentification : /api/login, /api/logout, /api/me
const express = require('express');
const auth = require('../auth');

const router = express.Router();

// ---------- CONNEXION ----------
// POST /api/login  avec { "login": "Yacine", "password": "..." }
// Réponse : { token, user: { id, login, role } }
router.post('/login', async (req, res) => {
  try {
    const { login, password } = req.body || {};
    // req.ip identifie le poste client ; il sert à limiter les tentatives répétées.
    const resultat = await auth.connecter(login, password, req.ip);

    if (resultat.erreur) {
      return res.status(resultat.statut).json({ error: resultat.erreur });
    }
    res.json({ token: resultat.token, user: resultat.user });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------- DÉCONNEXION ----------
// POST /api/logout : le jeton est invalidé.
router.post('/logout', auth.exigerConnexion, (req, res) => {
  auth.fermerSession(req.token);
  res.status(204).end();
});

// ---------- UTILISATEUR COURANT ----------
// GET /api/me : permet au site de vérifier qu'une session est toujours valide.
router.get('/me', auth.exigerConnexion, (req, res) => {
  res.json(req.user);
});

module.exports = router;