# Déployer grill-theclient

Un conteneur, derrière un proxy inverse qui gère le HTTPS (nginx-proxy-manager ici) et
le rejoint par son nom sur un réseau Docker partagé. Aucun port publié.

## Le conteneur

- Image construite depuis ce dépôt (`Dockerfile`) : `node:22-alpine`, aucune dépendance,
  code à root et en lecture seule, processus en uid 1000.
- `compose.yml` : système de fichiers en lecture seule, aucune capacité,
  `no-new-privileges`, 256 Mo, 100 processus, journaux limités.
- `donnees/` (700, uid 1000) : questionnaires et réponses. **À sauvegarder.** Le serveur
  efface lui-même, chaque jour, ce qui est clos depuis plus de 30 jours (`PURGE_JOURS`).
- `entree/` (700, uid 1000), monté en lecture seule : dépôt temporaire des fichiers à
  publier, vidé par `distant.sh` après chaque publication.
- `secrets/ntfy_jeton` (400, uid 1000) : jeton ntfy en écriture seule ; fichier vide si
  pas de notification.
- `CONFIANCE_PROXY=1` : l'adresse du visiteur est lue dans `X-Real-IP`, posé par le proxy.
  Seuls les conteneurs du réseau du proxy joignent le service.

## Première installation

Sur ton poste, depuis le dépôt (`COMMIT` = le commit à déployer) :

```bash
git archive COMMIT | ssh SERVEUR "mkdir -p DOSSIER/source && tar -x -C DOSSIER/source"
```

Sur le serveur, dans `DOSSIER` :

```bash
install -d -m 700 -o 1000 -g 1000 donnees entree
install -d -m 700 secrets && install -m 400 -o 1000 -g 1000 /dev/null secrets/ntfy_jeton
docker build -t grill-theclient:AAAAMMJJ-COMMIT source
cp source/deploiement/compose.yml . && cp source/deploiement/env.exemple .env   # puis remplir .env
docker compose up -d
docker compose ps        # « healthy » au bout de 30 secondes
```

Proxy (nginx-proxy-manager 2.17) : ajouter `npm/questions-http.conf` à la fin de
`/data/nginx/custom/http_top.conf`, `nginx -t`, recharger ; puis créer l'hôte (Forward
`grill-theclient:4340`, Let's Encrypt, Force SSL, HTTP/2, HSTS, onglet Advanced =
`npm/questions-avance.conf`).

## Mettre à jour

Nouvelle archive dans `source/` (vider le dossier avant), nouvelle image avec une nouvelle
étiquette, `VERSION` changée dans `.env`, `docker compose up -d`. Retour arrière : remettre
l'ancienne `VERSION`, `docker compose up -d`. Les données ne bougent pas.

## Administrer

Depuis ton poste, par SSH, avec `distant.sh` (voir l'en-tête du script) :

```bash
export GRILL_SSH=root@serveur GRILL_DOSSIER=/chemin/du/compose
deploiement/distant.sh publier ./tour-1 --client nom-du-client [--tutoiement]
deploiement/distant.sh liste
deploiement/distant.sh lire <id> > reponses.md
```

## Vérifié avant la première mise en ligne

Image et `compose.yml` lancés en local (lecture seule, aucune capacité, uid 1000) ;
publication, liste, lecture et erreurs par `distant.sh` (dossier avec espaces) ; les 12
tests Playwright contre le conteneur ; bloc du proxy rejoué dans nginx 1.31.10 avec les
fichiers d'inclusion de nginx-proxy-manager 2.17.1 : page 200, `/sante` 404, POST sur une
page et GET sur l'API 403, corps de plus de 64 Ko 413, blocage après 20 jetons faux suivant
`X-Real-IP` (une autre adresse passe), 429 au-delà de la rafale de pages.
