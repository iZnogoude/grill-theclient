#!/bin/sh
# Administration de grill-theclient sur le serveur, depuis ton poste, par SSH.
#
#   GRILL_SSH=root@serveur GRILL_DOSSIER=/opt/docker/grill-theclient \
#     deploiement/distant.sh publier <dossier> --client <nom> [--jours 15]
#   … distant.sh liste | lire <id> | prolonger <id> --jours <n> | couper <id> | purger
#
# <dossier> : un seul fichier .md (les questions), ses images, et charte.json + logo si
# besoin. Il est copié dans entree/ le temps de la publication, puis effacé (les images
# sont alors dans donnees/). Le lien n'est affiché qu'ici, une seule fois.
set -eu
: "${GRILL_SSH:?GRILL_SSH manquant (ex. root@serveur)}"
: "${GRILL_DOSSIER:?GRILL_DOSSIER manquant (dossier du compose sur le serveur)}"
[ $# -ge 1 ] || { sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'; exit 1; }

commande=$1; shift
# GRILL_SSH=local : même chose sur cette machine (essais du kit de déploiement).
if [ "$GRILL_SSH" = local ]; then
  distant() { sh -c "$1"; }
  copier() { cp -- "$1"/* "$2/"; }
else
  distant() { ssh -o BatchMode=yes "$GRILL_SSH" "$1"; }
  copier() { scp -q -o BatchMode=yes "$1"/* "$GRILL_SSH:$2/"; }
fi
citer() { printf "'%s'" "$(printf %s "$1" | sed "s/'/'\\\\''/g")"; }
outil() {
  args=""; for a in "$@"; do args="$args $(citer "$a")"; done
  distant "cd $(citer "$GRILL_DOSSIER") && docker compose exec -T grill node /app/outil.mjs$args"
}

if [ "$commande" != publier ]; then outil "$commande" "$@"; exit; fi

dossier=${1:?dossier attendu}; shift
[ -d "$dossier" ] || { echo "Erreur : $dossier n'est pas un dossier." >&2; exit 1; }
nb=0; md=""
for f in "$dossier"/*.md; do [ -f "$f" ] && { nb=$((nb + 1)); md=$(basename "$f"); }; done
[ "$nb" -eq 1 ] || { echo "Erreur : il faut un et un seul fichier .md dans $dossier ($nb trouvé)." >&2; exit 1; }
lot=$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')
entree="$GRILL_DOSSIER/entree/$lot"

distant "install -d -m 700 $(citer "$entree")"
copier "$dossier" "$entree"
distant "chown -R 1000:1000 $(citer "$entree") && chmod -R go-rwx $(citer "$entree")"
statut=0
if [ -f "$dossier/charte.json" ]; then
  outil publier "/entree/$lot/$md" "$@" --charte "/entree/$lot/charte.json" || statut=$?
else
  outil publier "/entree/$lot/$md" "$@" || statut=$?
fi
distant "rm -rf $(citer "$entree")"
exit "$statut"
