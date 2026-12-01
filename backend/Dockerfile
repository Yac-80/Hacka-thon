# Image de départ : Node.js 20 (version "slim" = légère mais compatible avec toutes les bibliothèques)
FROM node:20-slim

# Dossier de travail dans le conteneur : toutes les commandes suivantes s'y exécutent
WORKDIR /app

# On copie d'abord SEULEMENT package.json et package-lock.json, puis on installe.

COPY package*.json ./
RUN npm ci --omit=dev

# On copie ensuite le code du backend (server.js, routes, modbus.js, simulator...)
COPY . .

# Le backend écoute sur le port 3000 (information pour les humains)
EXPOSE 3000

# Commande lancée au démarrage du conteneur
CMD ["node", "server.js"]