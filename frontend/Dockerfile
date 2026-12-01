# Nginx : un serveur web léger qui sert les fichiers HTML, CSS et JS
FROM nginx:alpine

# On copie le contenu du dossier frontend dans le dossier que Nginx publie
COPY . /usr/share/nginx/html

# Nginx écoute sur le port 80 dans le conteneur
EXPOSE 80