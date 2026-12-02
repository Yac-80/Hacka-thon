# Prototype : mini-SCADA de supervision de données process

**Équipe : Protontype**
Yacine Naciri et Jean-Baptiste Millou, UniLaSalle Amiens

> Vidéo de démonstration : [LIEN VIDÉO À AJOUTER]

## 1. Présentation

Ce projet répond au TP « Déploiement d'un SI ». Il s'agit d'un mini-SCADA : une application web qui interroge des automates programmables par le protocole **Modbus TCP**, enregistre les mesures dans une base de données **MariaDB** et les affiche en temps réel sous forme de graphiques.

L'ensemble tourne dans des conteneurs **Docker** et se lance avec une seule commande.

### Fonctionnalités

- Lecture périodique de registres Modbus (registres de maintien, registres d'entrée, bobines, entrées discrètes).
- Formats de valeur : entier 16 bits, entier signé 16 bits, réel 32 bits (avec inversion des mots).
- **Diviseur et unité** configurables pour chaque variable (exemple : 1945 reçu de l'automate, diviseur 100, unité °C, soit 19,45 °C affichés).
- Graphique en temps réel (Chart.js) avec choix de la période (5 min, 30 min, 2 h), minimum, maximum et moyenne.
- Indication de l'état de chaque automate : mesures reçues normalement, automate muet, en attente.
- **Authentification avec deux rôles** : administrateur et opérateur.
- Filtre des variables par **unité** et recherche par nom ou adresse IP.
- Onglets « Automate réel » et « Simulation ».
- Export de l'historique en **CSV** (compatible Excel en français) et enregistrement du graphique en image PNG.
- Simulateur d'automate intégré (température, vitesse, pression) pour tester sans matériel.

## 2. Architecture

```
  Navigateur  ──HTTP──►  Frontend (nginx, port 8080)
      │
      └──────HTTP + jeton──►  Backend (Node.js / Express, port 3000)
                                   │            │
                                   │            └──Modbus TCP──►  Automates (réels ou simulés)
                                   │
                                   └──SQL──►  MariaDB (variables, mesures, comptes)
```

| Service | Technologie | Rôle |
|---|---|---|
| `db` | MariaDB 11 | Stockage des variables, des mesures et des comptes |
| `backend` | Node.js, Express, modbus-serial, node-cron | API REST, authentification, collecte périodique des mesures |
| `frontend` | HTML, CSS, JavaScript, Chart.js, nginx | Interface de supervision |
| `simulator` | Node.js, modbus-serial | Automate simulé (profil `simulation`) |

## 3. Prérequis

- Docker Desktop (avec Docker Compose)
- Git

## 4. Installation et lancement

```powershell
git clone https://github.com/Yac-80/Hacka-thon.git
cd Hacka-thon
```

Le fichier `.env` n'est pas versionné, car il contient les identifiants de la base de données. Il doit être créé avant le premier lancement, avec les valeurs attendues par `docker-compose.yml`.

Lancement de l'application avec le simulateur :

```powershell
docker compose --profile simulation up -d --build
```

Lancement sans le simulateur (automates réels uniquement) :

```powershell
docker compose up -d --build
```

| Adresse | Contenu |
|---|---|
| http://localhost:8080 | Interface de supervision |
| http://localhost:3000/api/health | Contrôle de disponibilité de l'API |

Commandes utiles :

```powershell
docker compose ps                  # état des conteneurs
docker compose logs backend -f     # journaux du backend en continu
docker compose down                # arrêt de l'application
```

Après une modification du code, relancer avec `--build` (et `--force-recreate` si besoin) pour que les conteneurs utilisent la nouvelle version.

## 5. Comptes de connexion

Les comptes sont créés automatiquement au premier démarrage, avec des mots de passe enregistrés sous forme hachée.

| Identifiant | Mot de passe | Rôle |
|---|---|---|
| Yacine | 123456 | Administrateur |
| Operateur1 à Operateur5 | identique à l'identifiant | Opérateur |

| Action | Administrateur | Opérateur |
|---|---|---|
| Consulter les variables et les graphiques | oui | oui |
| Exporter l'historique en CSV | oui | oui |
| Ajouter, modifier, supprimer une variable | oui | non |

Ces restrictions sont appliquées **par le serveur** : un opérateur qui tente une écriture obtient une réponse `403`, même s'il contourne l'interface.

## 6. Utilisation

### Ajouter une variable (administrateur)

1. Cliquer sur **Ajouter**.
2. Renseigner le nom, l'adresse IP de l'automate, le registre à lire et la fréquence de lecture en secondes.
3. Renseigner le **diviseur** et l'**unité**.
4. Si besoin, ouvrir **Réglages Modbus** : type d'objet, format de la valeur, Unit ID, inversion des mots.

Le diviseur est appliqué au moment de la lecture : la valeur enregistrée est la valeur brute divisée par le diviseur. Modifier le diviseur d'une variable ne recalcule pas les mesures déjà enregistrées.

### Tester avec le simulateur

Dans l'onglet **Simulation**, créer les variables suivantes avec l'adresse IP `127.0.0.1`, une fréquence de 2 s et un diviseur de 100 :

| Nom | Registre | Unité | Valeur attendue |
|---|---|---|---|
| Température four | 10 | °C | environ 20 |
| Vitesse convoyeur | 11 | m/s | de 0 à 2,5 (cycle de 60 s) |
| Pression réseau | 12 | bar | environ 6 |
| Moteur en marche (type Bit / bobine) | 1 | | ON ou OFF |

Une variable dont l'adresse IP commence par `127.` ou vaut `localhost` est classée dans l'onglet Simulation. Les autres sont classées dans l'onglet Automate réel.

### Automate réel

Pour interroger un automate réel (par exemple un Modicon M580), le PC doit être sur le même réseau que l'automate. Saisir son adresse IP, le registre (numérotation de l'automate, sans décalage de type 40001) et l'Unit ID. En cas d'absence de réponse, la variable est signalée comme « Automate muet ».

## 7. API REST

Toutes les routes, sauf `/api/health` et `/api/login`, exigent l'en-tête `Authorization: Bearer <jeton>`.

| Méthode | Route | Accès | Description |
|---|---|---|---|
| GET | `/api/health` | public | Disponibilité du serveur et de la base |
| POST | `/api/login` | public | Connexion, renvoie un jeton |
| POST | `/api/logout` | connecté | Déconnexion |
| GET | `/api/me` | connecté | Utilisateur courant |
| GET | `/api/variables` | connecté | Liste des variables |
| GET | `/api/variables/:id/measures?limit=N` | connecté | Dernières mesures d'une variable |
| POST | `/api/variables` | administrateur | Création d'une variable |
| PUT | `/api/variables/:id` | administrateur | Modification d'une variable |
| DELETE | `/api/variables/:id` | administrateur | Suppression d'une variable et de ses mesures |
| GET | `/api/export?from=AAAA-MM-JJ&to=AAAA-MM-JJ&variable_id=N` | connecté | Export CSV de l'historique |

Codes de réponse : `401` si la connexion est absente ou expirée, `403` si le rôle est insuffisant, `400` si les données sont invalides.

## 8. Sécurité

- Mots de passe hachés avec **scrypt** et un sel aléatoire, comparés en temps constant.
- Jeton de session aléatoire de 32 octets, valable 8 heures.
- Blocage temporaire (1 minute) après 5 échecs de connexion consécutifs.
- Requêtes SQL paramétrées (protection contre l'injection SQL).
- Affichage du texte par `textContent` côté navigateur (protection contre l'injection de code HTML).
- Droits vérifiés côté serveur, pas seulement côté interface.

## 9. Structure du dépôt

```
Hacka-thon/
├── docker-compose.yml
├── backend/
│   ├── server.js            point d'entrée de l'API
│   ├── auth.js              comptes, sessions, rôles
│   ├── pool.js              accès à la base (async / await)
│   ├── db.js                configuration de la connexion MariaDB
│   ├── scheduler.js         collecte périodique des mesures
│   ├── modbus.js            lecture des registres Modbus
│   ├── plc-simulator.js     automate simulé
│   └── routes/
│       ├── auth.js          /api/login, /api/logout, /api/me
│       ├── variables.js     variables et mesures
│       └── export.js        export CSV
├── frontend/
│   ├── index.html
│   ├── css/style.css
│   └── js/app.js
└── README.md
```

## 10. Organisation du travail

Le dépôt suit un workflow Git par branches :

- une branche `feature/...` par fonctionnalité ;
- une Pull Request vers `develop` pour chaque fonctionnalité ;
- une Pull Request finale de `develop` vers `main` pour la version rendue.

## 11. Limites et pistes d'amélioration

- Les sessions sont conservées en mémoire : elles sont perdues au redémarrage du backend.
- La communication se fait en HTTP. En production, il faudrait du HTTPS (par exemple avec un reverse proxy Nginx).
- Les mots de passe par défaut doivent être changés avant toute mise en service réelle.
- Pistes : seuils d'alarme, journal des actions des utilisateurs, gestion des comptes depuis l'interface.

## 12. Auteurs

Équipe **Protontype** : Yacine Naciri et Jean-Baptiste Millou, UniLaSalle Amiens.