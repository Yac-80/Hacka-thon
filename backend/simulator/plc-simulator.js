// =====================================================================
// SIMULATEUR D'AUTOMATE (serveur Modbus TCP)
// Reproduit le comportement d'un automate : le backend lit ses registres
// à l'adresse 127.0.0.1 (onglet "Simulation" de l'application).
//
// Registres de maintien (type "Registre de maintien (%MW)") :
//   0 à 9  : petites ondes entre 0 et 100 (valeurs de test simples)
//   10     : TEMPÉRATURE   brut 1945  -> diviseur 100 -> 19,45 °C
//   11     : VITESSE       brut 125   -> diviseur 100 -> 1,25 m/s
//   12     : PRESSION      brut 612   -> diviseur 100 -> 6,12 bar
// Bits (type "Bit / bobine (%M)") :
//   0      : change d'état toutes les 10 s (ON / OFF)
//   1      : "moteur en marche" (ON lorsque la vitesse n'est pas nulle)
// =====================================================================

const ModbusRTU = require('modbus-serial');

const PORT = 502;           // port Modbus standard (à l'intérieur du conteneur)
const holding = new Array(100).fill(0);   // registres de maintien
const bits = new Array(16).fill(false);   // bits (bobines)
const debut = Date.now();

// Bruit aléatoire compris entre -amplitude et +amplitude (simule les fluctuations d'une mesure).
function bruit(amplitude) {
  return (Math.random() - 0.5) * 2 * amplitude;
}

// Recalcule toutes les valeurs simulées (appelée chaque seconde).
function actualiser() {
  const s = (Date.now() - debut) / 1000; // secondes écoulées depuis le démarrage

  // Registres 0 à 9 : onde lente entre 10 et 90, déphasée pour chaque registre.
  for (let i = 0; i < 10; i++) {
    holding[i] = Math.round(50 + 40 * Math.sin(s / 20 + i));
  }

  // Registre 10, température : autour de 20,00 °C, +/- 3,5 °C sur 4 minutes environ.
  // Brut entre ~1650 et ~2350 -> avec le diviseur 100 : 16,5 à 23,5 °C.
  holding[10] = Math.round(2000 + 350 * Math.sin(s / 40) + bruit(15));

  // Registre 11, vitesse : cycle de 60 s (montée, palier, descente, arrêt).
  // Brut 0 à 250 -> avec le diviseur 100 : 0 à 2,50 m/s.
  const cycle = s % 60;
  let vitesse;
  if (cycle < 10) vitesse = 25 * cycle;              // 0-10 s  : accélération
  else if (cycle < 40) vitesse = 250 + bruit(4);     // 10-40 s : vitesse de croisière
  else if (cycle < 50) vitesse = 250 - 25 * (cycle - 40); // 40-50 s : décélération
  else vitesse = 0;                                  // 50-60 s : arrêt
  holding[11] = Math.max(0, Math.round(vitesse));

  // Registre 12, pression : autour de 6,00 bar, +/- 0,3 bar.
  // Brut entre ~570 et ~630 -> avec le diviseur 100 : 5,70 à 6,30 bar.
  holding[12] = Math.round(600 + 30 * Math.sin(s / 25) + bruit(3));

  // Bits
  bits[0] = Math.floor(s / 10) % 2 === 0; // change d'état toutes les 10 secondes
  bits[1] = holding[11] > 0;              // moteur en marche si la vitesse n'est pas nulle
}

actualiser();
setInterval(actualiser, 1000);

// Fonctions de lecture appelées par le serveur Modbus.
// "addr" correspond à l'adresse du registre (ou du bit) demandée par le client.
const vecteur = {
  getHoldingRegister: (addr) => holding[addr] ?? 0,
  getInputRegister: (addr) => holding[addr] ?? 0, // mêmes valeurs pour les registres d'entrée
  getCoil: (addr) => bits[addr] ?? false,
  getDiscreteInput: (addr) => bits[addr] ?? false,
};

// Démarrage du serveur (0.0.0.0 : écoute sur toutes les interfaces réseau).
const serveur = new ModbusRTU.ServerTCP(vecteur, {
  host: '0.0.0.0',
  port: PORT,
  debug: false,
  unitID: 1,
});

serveur.on('error', (erreur) => console.error('[simulateur] erreur :', erreur.message));
serveur.on('socketError', (erreur) => console.error('[simulateur] erreur de connexion :', erreur.message));

console.log(`[simulateur] automate simulé prêt sur le port ${PORT} (registres 0-12, bits 0-1)`);