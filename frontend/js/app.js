// =====================================================================
// SCRIPT DE LA PAGE DE SUPERVISION
// Assure la liaison entre l'interface (HTML) et le backend (API REST).
//
// Organisation du fichier :
//   1. Réglages                      5. Graphique, statistiques, période
//   2. État de l'application         6. Formulaire (ajout / modification / suppression)
//   3. Fonctions utilitaires         7. Export CSV
//   4. Authentification              puis : liste, onglets, filtres et initialisation
// =====================================================================


// ---------------------------------------------------------------------
// 1. RÉGLAGES
// ---------------------------------------------------------------------

// Adresse de l'API : même hôte que la page, port 3000.
// Si la page est ouverte depuis un autre poste (ex. http://192.168.1.20:8080),
// l'adresse de l'API est déduite automatiquement (http://192.168.1.20:3000/api).
const API_URL = `http://${window.location.hostname || 'localhost'}:3000/api`;

// Nombre maximal de points demandés à l'API pour le graphique.
const MAX_POINTS = 2000;

// Clé de stockage de la session dans le navigateur (conservée jusqu'à la fermeture de l'onglet).
const CLE_SESSION = 'supervision_session';

// Noms lisibles des types d'objets Modbus (affichés sous le nom de la variable).
const NOMS_TYPES = {
  holding: 'registre de maintien',
  input: 'registre d\'entrée',
  coil: 'bit (bobine)',
  discrete: 'entrée discrète',
};

// Noms lisibles des rôles.
const NOMS_ROLES = { admin: 'Administrateur', operator: 'Opérateur' };


// ---------------------------------------------------------------------
// 2. ÉTAT DE L'APPLICATION
// ---------------------------------------------------------------------

let session = null;          // session : { token, user: { login, role } } (null si déconnecté)
let variables = [];          // toutes les variables (issues de la base de données)
let variableChoisie = null;  // variable dont le graphique est affiché
let graphique = null;        // l'objet Chart.js
let minuteur = null;         // minuteur de rafraîchissement du graphique
let minuteurEtats = null;    // minuteur de mise à jour des états (ok / muet)
let minuteurBackend = null;  // minuteur de contrôle de disponibilité du backend
let ongletActif = 'reel';    // 'reel' (automate réel) ou 'simulation'
let filtreUnite = null;      // null = toutes les unités ; sinon unité retenue ('' = sans unité)
let recherche = '';          // texte saisi dans la barre de recherche
let periodeSecondes = 300;   // durée affichée sur le graphique (300 s = 5 min)
let numeroRequete = 0;       // numéro de requête, pour ignorer les réponses obsolètes
let gele = false;            // vrai lorsque l'affichage du graphique est gelé


// ---------------------------------------------------------------------
// 3. FONCTIONS UTILITAIRES
// ---------------------------------------------------------------------

// Raccourci : $('liste') équivaut à document.getElementById('liste').
const $ = (id) => document.getElementById(id);

// Crée un élément HTML : creer('p', 'detail', 'Bonjour') -> <p class="detail">Bonjour</p>
// textContent est utilisé à la place d'innerHTML : le texte est affiché tel quel,
// ce qui évite l'injection de code HTML (faille XSS).
function creer(balise, classe, texte) {
  const element = document.createElement(balise);
  if (classe) element.className = classe;
  if (texte !== undefined) element.textContent = texte;
  return element;
}

// Vrai si la personne connectée est administrateur.
function estAdmin() {
  return Boolean(session) && session.user.role === 'admin';
}

// Indique si la variable est un bit (bobine ou entrée discrète).
// Un bit est affiché en ON / OFF, avec une courbe en escalier.
function estBit(v) {
  return Boolean(v) && (v.register_type === 'coil' || v.register_type === 'discrete');
}

// Une variable est considérée comme simulée si son adresse IP est locale (127.x.x.x ou localhost).
// Dans le cas contraire, il s'agit d'un automate réel. Ce critère répartit les variables entre les deux onglets.
function sourceDe(v) {
  const ip = String(v.plc_ip).trim().toLowerCase();
  return ip.startsWith('127.') || ip === 'localhost' ? 'simulation' : 'reel';
}

// Catégorie d'unité d'une variable, utilisée par le filtre :
// l'unité saisie (°C, %, bar...), "ON / OFF" pour un bit, ou '' en l'absence d'unité.
function categorieDe(v) {
  if (estBit(v)) return 'ON / OFF';
  return (v.measure_unit || '').trim();
}

// Met un nombre au format français : 25.347 -> "25,347"
function formater(valeur) {
  return Number(valeur).toLocaleString('fr-FR', { maximumFractionDigits: 3 });
}

// Convertit une durée en secondes en texte : 45 -> "45 s", 150 -> "2 min", 7300 -> "2 h".
function duree(secondes) {
  if (secondes < 60) return `${secondes} s`;
  if (secondes < 3600) return `${Math.floor(secondes / 60)} min`;
  return `${Math.floor(secondes / 3600)} h`;
}

// Détermine l'état d'une variable d'après l'ancienneté de sa dernière mesure.
// Le backend fournit "seconds_since_last" : secondes écoulées depuis la dernière mesure.
//   ok      : les mesures arrivent normalement
//   muet    : aucune mesure depuis plus de 3 périodes d'acquisition (automate injoignable)
//   attente : aucune mesure reçue pour l'instant
function etatDe(v) {
  const age = v.seconds_since_last;
  if (age === null || age === undefined) {
    return { code: 'attente', texte: 'Aucune mesure reçue pour l\'instant' };
  }
  const limite = Math.max(v.frequency_seconds * 3, 10); // 3 périodes, 10 s minimum
  if (age > limite) {
    return { code: 'muet', texte: `Automate muet depuis ${duree(age)}` };
  }
  return { code: 'ok', texte: 'Mesures reçues normalement' };
}

// Décrit une variable en une phrase (liste et sous-titre du relevé).
// Exemple : "127.0.0.1, registre de maintien 0, toutes les 5 s"
function decrire(v) {
  const type = NOMS_TYPES[v.register_type] || NOMS_TYPES.holding;
  return `${v.plc_ip}, ${type} ${v.register_address}, toutes les ${v.frequency_seconds} s`;
}

// Déclenche le téléchargement d'un fichier par le navigateur (export CSV et image PNG).
function telecharger(blob, nomFichier) {
  const adresse = URL.createObjectURL(blob);
  const lien = document.createElement('a');
  lien.href = adresse;
  lien.download = nomFichier;
  document.body.append(lien);
  lien.click();
  lien.remove();
  setTimeout(() => URL.revokeObjectURL(adresse), 1000);
}

// Appelle l'API et renvoie la réponse décodée (JSON).
//   chemin  : suite de l'adresse de l'API, par exemple "/variables"
//   options : méthode HTTP (POST, PUT, DELETE...) et corps de la requête
// Lorsqu'une session est ouverte, le jeton est joint à chaque requête (en-tête Authorization).
async function appelApi(chemin, options = {}) {
  const entetes = { 'Content-Type': 'application/json' };
  if (session) entetes.Authorization = 'Bearer ' + session.token;

  const reponse = await fetch(API_URL + chemin, { ...options, headers: entetes });

  // 401 : le serveur ne reconnaît plus la session (expirée, ou backend redémarré).
  if (reponse.status === 401 && session) {
    deconnecter('Votre session a expiré. Reconnectez-vous.');
    throw new Error('Session expirée');
  }

  // Autre erreur HTTP : le message renvoyé par le serveur est transmis sous forme d'exception.
  if (!reponse.ok) {
    const corps = await reponse.json().catch(() => ({}));
    throw new Error(corps.error || `Erreur ${reponse.status}`);
  }

  // 204 : succès sans contenu (cas de la suppression).
  if (reponse.status === 204) return null;
  return reponse.json();
}

// Affiche la valeur principale et déclenche un bref flash jaune si elle a changé.
function afficherValeur(texte) {
  const zone = $('releve-valeur');
  if (zone.textContent === String(texte)) return; // valeur inchangée : pas d'animation
  zone.textContent = texte;
  zone.classList.remove('maj');
  void zone.offsetWidth;        // force un recalcul de la mise en page pour relancer l'animation CSS
  zone.classList.add('maj');
}


// ---------------------------------------------------------------------
// 4. AUTHENTIFICATION ET DÉMARRAGE DE L'APPLICATION
// ---------------------------------------------------------------------

// Lit la session mémorisée par le navigateur (null si absente ou illisible).
function lireSession() {
  try {
    return JSON.parse(sessionStorage.getItem(CLE_SESSION));
  } catch (erreur) {
    return null;
  }
}

// Enregistre ou efface la session. Elle est supprimée à la fermeture de l'onglet.
function memoriserSession() {
  try {
    if (session) sessionStorage.setItem(CLE_SESSION, JSON.stringify(session));
    else sessionStorage.removeItem(CLE_SESSION);
  } catch (erreur) {
    // Stockage indisponible : l'utilisateur devra simplement se reconnecter.
  }
}

// Affiche l'utilisateur connecté et adapte l'interface à son rôle.
function afficherSession() {
  $('session-nom').textContent = session.user.login;
  const role = $('session-role');
  role.textContent = NOMS_ROLES[session.user.role] || session.user.role;
  role.className = 'role ' + session.user.role;

  // Seuls les administrateurs peuvent ajouter une variable.
  $('btn-nouvelle').hidden = !estAdmin();
  if (!estAdmin()) fermerFormulaire();
}

// Bascule de l'écran de connexion vers l'application.
function demarrerApplication() {
  $('ecran-connexion').hidden = true;
  $('application').hidden = false;
  afficherSession();

  // Le graphique est créé une seule fois, lorsque la page est visible.
  if (!graphique) creerGraphique();

  verifierBackend();
  minuteurBackend = setInterval(verifierBackend, 10000); // contrôle de disponibilité du backend (10 s)
  minuteurEtats = setInterval(actualiserEtats, 5000);    // mise à jour des états ok / muet (5 s)

  chargerVariables().catch((erreur) => {
    $('liste-vide').textContent = 'Impossible de charger les variables : ' + erreur.message;
    $('liste-vide').hidden = false;
  });
}

// Arrête tous les minuteurs et réinitialise l'affichage (appelée à la déconnexion).
function arreterApplication() {
  clearInterval(minuteur);
  clearInterval(minuteurEtats);
  clearInterval(minuteurBackend);
  numeroRequete++; // invalide les réponses encore en attente
  variables = [];
  variableChoisie = null;
  gele = false;
  $('btn-gel').textContent = 'Geler l\'affichage';
  $('btn-gel').setAttribute('aria-pressed', 'false');
  $('cadre-graphique').classList.remove('gele');
  reinitialiserFiltres();
  fermerFormulaire();
  viderGraphique();
}

// Déconnexion : invalide le jeton côté serveur, efface la session locale et affiche l'écran de connexion.
function deconnecter(message) {
  const jeton = session ? session.token : null;
  session = null;
  memoriserSession();
  arreterApplication();

  $('application').hidden = true;
  $('ecran-connexion').hidden = false;
  $('connexion-erreur').textContent = message || '';
  $('connexion-mdp').value = '';
  $('connexion-id').focus();

  if (jeton) {
    fetch(`${API_URL}/logout`, { method: 'POST', headers: { Authorization: 'Bearer ' + jeton } })
      .catch(() => {}); // serveur injoignable : le jeton expirera de lui-même
  }
}

// Soumission du formulaire de connexion.
$('form-connexion').addEventListener('submit', async (evenement) => {
  evenement.preventDefault();
  $('connexion-erreur').textContent = '';

  try {
    const reponse = await appelApi('/login', {
      method: 'POST',
      body: JSON.stringify({ login: $('connexion-id').value, password: $('connexion-mdp').value }),
    });
    session = { token: reponse.token, user: reponse.user };
    memoriserSession();
    $('connexion-mdp').value = '';
    demarrerApplication();
  } catch (erreur) {
    // TypeError : la requête n'a pas pu être envoyée (backend arrêté, réseau coupé).
    $('connexion-erreur').textContent = erreur instanceof TypeError
      ? 'Backend injoignable. Vérifiez qu\'il est démarré.'
      : erreur.message;
  }
});

$('btn-deconnexion').addEventListener('click', () => deconnecter());

// Met à jour l'indicateur "Backend connecté / injoignable" du bandeau.
async function verifierBackend() {
  try {
    await appelApi('/health');
    $('statut').className = 'statut ok';
    $('statut').textContent = 'Backend connecté';
  } catch (erreur) {
    $('statut').className = 'statut erreur';
    $('statut').textContent = 'Backend injoignable';
  }
}


// ---------------------------------------------------------------------
// LISTE DES VARIABLES, ONGLETS, FILTRES ET ÉTAT DES AUTOMATES (colonne de gauche)
// ---------------------------------------------------------------------

// Variables de l'onglet ouvert, hors filtres.
function variablesDeLOnglet() {
  return variables.filter((v) => sourceDe(v) === ongletActif);
}

// Variables à afficher : celles de l'onglet, filtrées par unité et par recherche.
function variablesAffichees() {
  return variablesDeLOnglet().filter((v) =>
    (filtreUnite === null || categorieDe(v) === filtreUnite) &&
    (recherche === '' || v.name.toLowerCase().includes(recherche) || String(v.plc_ip).includes(recherche))
  );
}

// Réinitialise les filtres (unité et recherche).
function reinitialiserFiltres() {
  filtreUnite = null;
  recherche = '';
  $('recherche').value = '';
}

// Met à jour l'état visuel des deux onglets et leurs compteurs.
function majOnglets() {
  for (const nom of ['reel', 'simulation']) {
    const actif = nom === ongletActif;
    $('onglet-' + nom).classList.toggle('actif', actif);
    $('onglet-' + nom).setAttribute('aria-selected', String(actif));
    $('compte-' + nom).textContent = variables.filter((v) => sourceDe(v) === nom).length;
  }
}

// Construit les puces de filtre par unité : "Toutes (4)", "°C (2)", "bar (1)", "ON / OFF (1)"...
// Elles ne sont affichées que si l'onglet contient au moins deux catégories d'unités.
function afficherFiltres() {
  const dansOnglet = variablesDeLOnglet();
  const categories = [...new Set(dansOnglet.map(categorieDe))].sort((a, b) => {
    if (a === '') return 1;  // la catégorie "sans unité" est placée en dernier
    if (b === '') return -1;
    return a.localeCompare(b, 'fr');
  });

  // Si l'unité filtrée n'existe plus dans cet onglet, le filtre est retiré.
  if (filtreUnite !== null && !categories.includes(filtreUnite)) filtreUnite = null;

  const zone = $('puces-unites');
  zone.innerHTML = '';
  zone.hidden = categories.length < 2;

  const ajouterPuce = (valeur, texte, nombre) => {
    const active = valeur === filtreUnite;
    const puce = creer('button', active ? 'puce actif' : 'puce', `${texte} (${nombre})`);
    puce.type = 'button';
    puce.setAttribute('aria-pressed', String(active));
    puce.addEventListener('click', () => {
      filtreUnite = valeur;
      appliquerFiltres();
    });
    zone.append(puce);
  };

  ajouterPuce(null, 'Toutes', dansOnglet.length);
  for (const categorie of categories) {
    const nombre = dansOnglet.filter((v) => categorieDe(v) === categorie).length;
    ajouterPuce(categorie, categorie === '' ? 'Sans unité' : categorie, nombre);
  }
}

// Après un changement de filtre : redessine la liste et corrige la sélection si besoin.
function appliquerFiltres() {
  const affichees = variablesAffichees();
  const choisieVisible = variableChoisie && affichees.some((v) => v.id === variableChoisie.id);
  if (affichees.length > 0 && !choisieVisible) choisirVariable(affichees[0]);
  else afficherListe();
}

// Ouvre un onglet et sélectionne sa première variable.
function changerOnglet(nom) {
  ongletActif = nom;
  reinitialiserFiltres();
  choisirVariable(variablesAffichees()[0] || null);
}

// Charge les variables depuis l'API puis met l'interface à jour.
//   idACibler : (facultatif) identifiant de la variable à sélectionner ensuite
async function chargerVariables(idACibler) {
  variables = await appelApi('/variables');

  // Après un ajout ou une modification, les filtres sont retirés pour que la variable reste visible.
  if (idACibler !== undefined) reinitialiserFiltres();

  // Variable à afficher : celle demandée, sinon celle déjà sélectionnée.
  const idVoulu = idACibler ?? (variableChoisie ? variableChoisie.id : null);
  let cible = variables.find((v) => v.id === idVoulu) || null;

  if (cible) {
    // Si la variable a changé d'onglet (adresse IP modifiée), l'onglet correspondant est ouvert.
    ongletActif = sourceDe(cible);
  } else {
    // Sinon, si l'onglet ouvert est vide alors que l'autre ne l'est pas, on bascule sur l'autre.
    if (variablesDeLOnglet().length === 0 && variables.length > 0) {
      ongletActif = ongletActif === 'reel' ? 'simulation' : 'reel';
    }
    cible = variablesAffichees()[0] || null;
  }

  remplirListeExport();
  choisirVariable(cible);
}

// Recharge les variables en arrière-plan pour actualiser les états ok / muet.
// Contrairement à chargerVariables, la sélection et le graphique ne sont pas modifiés.
async function actualiserEtats() {
  try {
    variables = await appelApi('/variables');
    if (variableChoisie) {
      variableChoisie = variables.find((v) => v.id === variableChoisie.id) || variableChoisie;
    }
    afficherListe();
    afficherEtatReleve();
  } catch (erreur) {
    // Aucun message ici : l'indicateur "Backend injoignable" signale déjà le problème.
  }
}

// Construit la liste des variables dans la colonne de gauche.
function afficherListe() {
  majOnglets();
  afficherFiltres();

  const liste = $('liste');
  liste.innerHTML = ''; // la liste est vidée puis reconstruite

  const affichees = variablesAffichees();
  const filtresActifs = filtreUnite !== null || recherche !== '';
  if (filtresActifs && variablesDeLOnglet().length > 0) {
    $('liste-vide').textContent = 'Aucune variable ne correspond à ces filtres.';
  } else if (!estAdmin()) {
    $('liste-vide').textContent = 'Aucune variable ici. Un administrateur peut en ajouter.';
  } else if (ongletActif === 'simulation') {
    $('liste-vide').textContent = 'Aucune variable simulée. Ajoutez-en une avec l\'IP 127.0.0.1 pour tester sans automate.';
  } else {
    $('liste-vide').textContent = 'Aucune variable sur un automate réel. Ajoutez-en une avec l\'IP de l\'automate.';
  }
  $('liste-vide').hidden = affichees.length > 0;

  for (const v of affichees) {
    // Ligne de la liste ; la classe "choisie" met en évidence la variable sélectionnée.
    const estChoisie = variableChoisie && v.id === variableChoisie.id;
    const ligne = creer('li', estChoisie ? 'ligne choisie' : 'ligne');
    const etat = etatDe(v);

    // Nom précédé d'une pastille indiquant l'état de l'automate (vert, rouge ou gris).
    const nom = creer('span', 'ligne-nom');
    nom.append(creer('span', 'pastille ' + etat.code), v.name);

    // Zone cliquable (nom et détails) : sélectionne la variable et affiche son graphique.
    const choix = creer('button', 'ligne-choix');
    choix.type = 'button';
    choix.append(nom, creer('span', 'ligne-detail', decrire(v)));
    // L'état n'est détaillé que lorsqu'il est anormal.
    if (etat.code !== 'ok') choix.append(creer('span', 'ligne-etat ' + etat.code, etat.texte));
    choix.addEventListener('click', () => choisirVariable(v));
    ligne.append(choix);

    // Boutons Modifier et Supprimer : réservés aux administrateurs.
    if (estAdmin()) {
      const modifier = creer('button', 'lien', 'Modifier');
      modifier.type = 'button';
      modifier.addEventListener('click', () => ouvrirFormulaire(v));

      const supprimer = creer('button', 'lien lien-danger', 'Supprimer');
      supprimer.type = 'button';
      supprimer.addEventListener('click', () => supprimerVariable(v));

      const actions = creer('div', 'ligne-actions');
      actions.append(modifier, supprimer);
      ligne.append(actions);
    }

    liste.append(ligne);
  }
}

// Affiche l'état de la variable sélectionnée sous son titre.
// Si l'automate est muet, la valeur principale est grisée (valeur périmée).
function afficherEtatReleve() {
  const ligne = $('releve-etat');
  if (!variableChoisie) {
    ligne.hidden = true;
    $('releve-valeur').classList.remove('perimee');
    return;
  }
  const etat = etatDe(variableChoisie);
  ligne.className = 'etat-ligne ' + etat.code;
  ligne.textContent = etat.texte;
  ligne.hidden = etat.code === 'ok';
  $('releve-valeur').classList.toggle('perimee', etat.code === 'muet');
}

// Sélectionne une variable : met à jour le titre, la liste et le graphique.
function choisirVariable(v) {
  variableChoisie = v;
  afficherListe(); // met à jour la surbrillance de la ligne sélectionnée
  $('stats').hidden = true; // les statistiques sont réaffichées dès la réception des mesures

  // Aucune variable sélectionnée : réinitialisation de l'affichage.
  if (!v) {
    clearInterval(minuteur);
    numeroRequete++; // invalide les réponses encore en attente
    $('releve-nom').textContent = 'Aucune variable sélectionnée';
    $('releve-detail').textContent = '';
    $('releve-valeur').textContent = '-';
    $('releve-unite').textContent = '';
    $('releve-heure').textContent = '';
    afficherEtatReleve();
    viderGraphique();
    return;
  }

  const unite = estBit(v) ? '' : (v.measure_unit || '');

  $('releve-nom').textContent = v.name;
  $('releve-detail').textContent = decrire(v);
  $('releve-valeur').textContent = '-';
  $('releve-unite').textContent = unite;
  afficherEtatReleve();

  if (graphique) {
    // Bit : courbe en escalier et axe légèrement élargi.
    // Valeur analogique : courbe lissée et axe automatique.
    graphique.data.datasets[0].stepped = estBit(v);
    graphique.options.scales.y.suggestedMin = estBit(v) ? -0.1 : undefined;
    graphique.options.scales.y.suggestedMax = estBit(v) ? 1.1 : undefined;
    // L'unité est inscrite le long de l'axe vertical.
    graphique.options.scales.y.title = { display: Boolean(unite), text: unite, color: '#4a5b86' };
  }

  rafraichirGraphique(true); // premier affichage immédiat (même si l'affichage est gelé)
  relancerMinuteur();        // puis rafraîchissement périodique
}

// Écouteurs des onglets et de la barre de recherche.
$('onglet-reel').addEventListener('click', () => changerOnglet('reel'));
$('onglet-simulation').addEventListener('click', () => changerOnglet('simulation'));
$('recherche').addEventListener('input', () => {
  recherche = $('recherche').value.trim().toLowerCase();
  appliquerFiltres();
});


// ---------------------------------------------------------------------
// 5. LE GRAPHIQUE, LES STATISTIQUES ET LA PÉRIODE AFFICHÉE
// ---------------------------------------------------------------------

// Crée le graphique (vide) ; appelée une seule fois.
function creerGraphique() {
  // Chart.js est chargé depuis un CDN : en l'absence de connexion internet, un message est affiché.
  if (typeof Chart === 'undefined') {
    $('releve-heure').textContent = 'Le graphique est indisponible : Chart.js n\'a pas pu être chargé.';
    return;
  }

  Chart.defaults.font.family = "'IBM Plex Sans', system-ui, sans-serif";

  graphique = new Chart($('graphique'), {
    type: 'line',
    data: {
      labels: [], // l'axe horizontal : les heures
      datasets: [{
        data: [],   // l'axe vertical : les valeurs
        borderColor: '#2457c5',
        backgroundColor: 'rgba(36, 87, 197, 0.10)',
        borderWidth: 2.5,
        pointRadius: 0,       // courbe seule, sans marqueurs
        pointHoverRadius: 4,
        tension: 0.25,        // lissage léger de la courbe
        fill: true,
        stepped: false,       // activé pour les bits (voir choisirVariable)
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false, // le graphique occupe toute la hauteur de son cadre
      animation: false,           // pas d'animation à chaque rafraîchissement
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            // Texte de l'infobulle au survol : valeur et unité (ou ON / OFF).
            label: (contexte) => {
              const y = contexte.parsed.y;
              if (estBit(variableChoisie)) return y ? ' ON' : ' OFF';
              const unite = variableChoisie && variableChoisie.measure_unit;
              return ' ' + formater(y) + (unite ? ' ' + unite : '');
            },
          },
        },
      },
      scales: {
        x: { ticks: { maxTicksLimit: 6, color: '#4a5b86' }, grid: { display: false } },
        y: {
          ticks: { color: '#4a5b86' },
          grid: { color: 'rgba(20, 39, 90, 0.15)' },
          title: { display: false, text: '' },
        },
      },
    },
  });
}

// Vide le graphique.
function viderGraphique() {
  if (!graphique) return;
  graphique.data.labels = [];
  graphique.data.datasets[0].data = [];
  graphique.update();
}

// Nombre de points nécessaires pour couvrir la période choisie.
// Exemple : 5 minutes (300 s) avec une mesure toutes les 5 s -> 60 points.
function nombreDePoints(variable) {
  const frequence = Math.max(variable.frequency_seconds, 1);
  return Math.min(MAX_POINTS, Math.max(2, Math.ceil(periodeSecondes / frequence)));
}

// Affiche le minimum, le maximum et la moyenne des mesures affichées.
// Ces indicateurs n'ont pas de sens pour un bit (ON / OFF) : le bloc est alors masqué.
function afficherStats(valeurs, variable) {
  if (valeurs.length === 0 || estBit(variable)) {
    $('stats').hidden = true;
    return;
  }
  const minimum = Math.min(...valeurs);
  const maximum = Math.max(...valeurs);
  const moyenne = valeurs.reduce((somme, valeur) => somme + valeur, 0) / valeurs.length;
  const suffixe = variable.measure_unit ? ' ' + variable.measure_unit : '';

  $('stat-min').textContent = formater(minimum) + suffixe;
  $('stat-max').textContent = formater(maximum) + suffixe;
  $('stat-moy').textContent = formater(moyenne) + suffixe;
  $('stat-nb').textContent = valeurs.length;
  $('stats').hidden = false;
}

// Récupère les dernières mesures de la variable sélectionnée et met le graphique à jour.
//   forcer : si vrai, le rafraîchissement a lieu même si l'affichage est gelé
async function rafraichirGraphique(forcer = false) {
  if (!variableChoisie || !graphique) return;
  if (gele && !forcer) return; // affichage gelé : aucune mise à jour

  // Chaque requête reçoit un numéro. Si une requête plus récente est lancée entre-temps
  // (autre variable, autre période), la réponse obsolète est ignorée.
  const variable = variableChoisie;
  const requete = ++numeroRequete;

  try {
    const mesures = await appelApi(`/variables/${variable.id}/measures?limit=${nombreDePoints(variable)}`);
    if (requete !== numeroRequete) return;

    // Séparation des heures (axe X) et des valeurs (axe Y).
    const heures = mesures.map((m) => new Date(m.recorded_at).toLocaleTimeString('fr-FR'));
    const valeurs = mesures.map((m) => m.value);

    graphique.data.labels = heures;
    graphique.data.datasets[0].data = valeurs;
    graphique.update();
    afficherStats(valeurs, variable);

    if (mesures.length > 0) {
      // La valeur principale correspond à la mesure la plus récente.
      // Pour un bit : ON si la valeur vaut 1, OFF si elle vaut 0.
      const derniere = valeurs[valeurs.length - 1];
      afficherValeur(estBit(variable) ? (derniere ? 'ON' : 'OFF') : formater(derniere));
      $('releve-heure').textContent = `Dernière mesure à ${heures[heures.length - 1]}`;
    } else {
      $('releve-valeur').textContent = '-';
      $('releve-heure').textContent = 'En attente de la première mesure...';
    }
  } catch (erreur) {
    if (session) $('releve-heure').textContent = 'Lecture impossible : ' + erreur.message;
  }
}

// (Re)lance le rafraîchissement automatique du graphique.
// La période est celle d'acquisition de la variable (2 secondes minimum).
function relancerMinuteur() {
  clearInterval(minuteur); // arrêt de l'ancien minuteur
  if (!variableChoisie) return;
  const periode = Math.max(variableChoisie.frequency_seconds, 2) * 1000; // en millisecondes
  minuteur = setInterval(() => rafraichirGraphique(), periode);
}

// Boutons de période (5 min / 30 min / 2 h) : mémorise la durée choisie puis redessine le graphique.
for (const bouton of document.querySelectorAll('.periode')) {
  bouton.addEventListener('click', () => {
    periodeSecondes = Number(bouton.dataset.secondes);
    for (const autre of document.querySelectorAll('.periode')) {
      autre.classList.toggle('actif', autre === bouton);
    }
    rafraichirGraphique(true);
  });
}

// Bouton "Geler l'affichage" : suspend la mise à jour du graphique pour l'observer.
// L'enregistrement des mesures en base de données se poursuit.
$('btn-gel').addEventListener('click', () => {
  gele = !gele;
  $('btn-gel').textContent = gele ? 'Reprendre' : 'Geler l\'affichage';
  $('btn-gel').setAttribute('aria-pressed', String(gele));
  $('cadre-graphique').classList.toggle('gele', gele);
  if (!gele) rafraichirGraphique(true); // à la reprise, mise à jour immédiate
});

// Bouton "Enregistrer en image" : génère une image PNG du graphique (illustration pour le rapport).
$('btn-image').addEventListener('click', () => {
  if (!graphique || !variableChoisie) return;

  const source = $('graphique');
  const entete = 58; // hauteur ajoutée en haut de l'image pour le titre
  const image = document.createElement('canvas');
  image.width = source.width;
  image.height = source.height + entete;

  const c = image.getContext('2d');
  c.fillStyle = '#ffffff';                       // fond blanc (le canvas du graphique est transparent)
  c.fillRect(0, 0, image.width, image.height);
  c.fillStyle = '#14275a';
  c.font = 'bold 22px sans-serif';
  c.fillText(variableChoisie.name, 16, 30);
  c.fillStyle = '#4a5b86';
  c.font = '14px sans-serif';
  c.fillText(`${new Date().toLocaleString('fr-FR')}  -  ${decrire(variableChoisie)}`, 16, 50);
  c.drawImage(source, 0, entete);                // graphique placé sous le titre

  const nom = variableChoisie.name.replace(/[^a-z0-9]+/gi, '_');
  image.toBlob((blob) => telecharger(blob, `graphique_${nom}.png`), 'image/png');
});


// ---------------------------------------------------------------------
// 6. LE FORMULAIRE : ajouter, modifier, supprimer (administrateurs seulement)
// ---------------------------------------------------------------------

// Ouvre le formulaire : sans argument en mode ajout, avec une variable en mode modification.
function ouvrirFormulaire(variable) {
  if (!estAdmin()) return; // les opérateurs n'ont pas accès au formulaire

  $('champ-id').value = variable ? variable.id : '';
  $('champ-nom').value = variable ? variable.name : '';
  // Dans l'onglet Simulation, l'adresse IP locale est pré-remplie.
  $('champ-ip').value = variable ? variable.plc_ip : (ongletActif === 'simulation' ? '127.0.0.1' : '');
  $('champ-registre').value = variable ? variable.register_address : '';
  $('champ-frequence').value = variable ? variable.frequency_seconds : 5;
  $('champ-diviseur').value = variable ? variable.divisor : 1;
  $('champ-unite').value = variable ? variable.measure_unit : '';

  // Réglages Modbus (valeurs par défaut pour une nouvelle variable).
  $('champ-type').value = variable ? variable.register_type : 'holding';
  $('champ-format').value = variable ? variable.data_type : 'uint16';
  $('champ-unit').value = variable ? variable.unit_id : 1;
  $('champ-swap').checked = variable ? Boolean(variable.swap_words) : false;

  // Les réglages Modbus ne sont dépliés que si la variable s'écarte des valeurs par défaut.
  $('formulaire-avance').open = Boolean(variable) && (
    variable.register_type !== 'holding' || variable.data_type !== 'uint16' ||
    variable.unit_id !== 1 || Boolean(variable.swap_words)
  );

  $('formulaire-titre').textContent = variable ? 'Modifier la variable' : 'Nouvelle variable';
  $('formulaire-erreur').textContent = '';
  $('formulaire').hidden = false;
  $('champ-nom').focus();
}

function fermerFormulaire() {
  $('formulaire').hidden = true;
}

// Supprime une variable après confirmation de l'utilisateur.
async function supprimerVariable(variable) {
  if (!confirm(`Supprimer "${variable.name}" et toutes ses mesures ?`)) return;
  try {
    await appelApi(`/variables/${variable.id}`, { method: 'DELETE' });
    await chargerVariables();
  } catch (erreur) {
    if (session) alert('Suppression impossible : ' + erreur.message);
  }
}

// Soumission du formulaire : POST (ajout) ou PUT (modification).
$('formulaire').addEventListener('submit', async (evenement) => {
  evenement.preventDefault(); // évite le rechargement de la page

  const id = $('champ-id').value;
  const donnees = {
    name: $('champ-nom').value,
    plc_ip: $('champ-ip').value.trim(),
    register_address: Number($('champ-registre').value),
    frequency_seconds: Number($('champ-frequence').value),
    divisor: Number($('champ-diviseur').value),
    measure_unit: $('champ-unite').value,
    // Réglages Modbus
    unit_id: Number($('champ-unit').value),
    register_type: $('champ-type').value,
    data_type: $('champ-format').value,
    swap_words: $('champ-swap').checked,
  };

  try {
    let idACibler;
    if (id) {
      // Modification : la variable reste sélectionnée.
      await appelApi(`/variables/${id}`, { method: 'PUT', body: JSON.stringify(donnees) });
      idACibler = Number(id);
    } else {
      // Ajout : l'API renvoie la nouvelle variable, qui est sélectionnée.
      const creee = await appelApi('/variables', { method: 'POST', body: JSON.stringify(donnees) });
      idACibler = creee.id;
    }
    fermerFormulaire();
    await chargerVariables(idACibler);
  } catch (erreur) {
    if (session) $('formulaire-erreur').textContent = erreur.message;
  }
});

$('btn-nouvelle').addEventListener('click', () => ouvrirFormulaire(null));
$('btn-annuler').addEventListener('click', fermerFormulaire);


// ---------------------------------------------------------------------
// 7. L'EXPORT CSV
// ---------------------------------------------------------------------

// Remplit la liste déroulante de l'export avec les variables.
function remplirListeExport() {
  const menu = $('export-variable');
  menu.innerHTML = '';
  menu.append(new Option('Toutes les variables', '')); // (texte affiché, valeur envoyée)
  for (const v of variables) {
    menu.append(new Option(v.name, v.id));
  }
  if (variableChoisie) menu.value = variableChoisie.id;
}

// Date du jour au format AAAA-MM-JJ (format attendu par un champ de type date).
function dateDuJour() {
  const d = new Date();
  const mois = String(d.getMonth() + 1).padStart(2, '0');
  const jour = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mois}-${jour}`;
}

// Export CSV : le fichier est demandé à l'API (avec le jeton de session) puis téléchargé.
// Une simple ouverture de lien n'est plus possible, car l'API exige l'authentification.
$('export-form').addEventListener('submit', async (evenement) => {
  evenement.preventDefault();

  const debut = $('export-debut').value;
  const fin = $('export-fin').value;

  if (debut > fin) {
    $('export-erreur').textContent = 'La date de début doit être avant la date de fin.';
    return;
  }
  $('export-erreur').textContent = '';

  // Construction de la requête : /export?from=...&to=...&variable_id=...
  const parametres = new URLSearchParams({ from: debut, to: fin });
  if ($('export-variable').value) parametres.set('variable_id', $('export-variable').value);

  try {
    const reponse = await fetch(`${API_URL}/export?${parametres}`, {
      headers: { Authorization: 'Bearer ' + session.token },
    });
    if (reponse.status === 401) {
      deconnecter('Votre session a expiré. Reconnectez-vous.');
      return;
    }
    if (!reponse.ok) {
      const corps = await reponse.json().catch(() => ({}));
      throw new Error(corps.error || `Erreur ${reponse.status}`);
    }
    telecharger(await reponse.blob(), `export_${debut}_${fin}.csv`);
  } catch (erreur) {
    $('export-erreur').textContent = 'Export impossible : ' + erreur.message;
  }
});


// ---------------------------------------------------------------------
// INITIALISATION : exécutée à l'ouverture de la page
// ---------------------------------------------------------------------

$('export-debut').value = dateDuJour();
$('export-fin').value = dateDuJour();

// Si une session est mémorisée (page rechargée), sa validité est vérifiée auprès du serveur.
// Sinon, l'écran de connexion est affiché.
async function initialiserPage() {
  session = lireSession();
  if (session && session.token && session.user) {
    try {
      session.user = await appelApi('/me'); // récupère le rôle à jour
      memoriserSession();
      demarrerApplication();
      return;
    } catch (erreur) {
      session = null;
      memoriserSession();
    }
  } else {
    session = null;
  }
  $('ecran-connexion').hidden = false;
  $('connexion-id').focus();
}

initialiserPage();