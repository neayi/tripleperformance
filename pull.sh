#!/usr/bin/env bash
#
# Met à jour toute la stack puis lance les migrations.
#
#   ./pull.sh              en dev : tout ; en prod : prod + preprod
#   ./pull.sh prod         en prod : seulement la prod
#   ./pull.sh preprod      en prod : seulement la preprod
#   ./pull.sh --no-git     ne fait pas le git pull de ce dépôt
#   ./pull.sh web_preprod  seulement ce(s) service(s) compose (plusieurs possibles) :
#                          pull/build, up -d --no-deps, puis ses migrations éventuelles
#
# L'environnement (dev / prod) est lu dans .env (variable ENV), comme le fait wiki.php.
#
# Étapes :
#   1. git pull --ff-only de ce dépôt (le script se relance s'il a changé)
#   2. docker compose pull des images, build --pull des images construites ici (n8n, graphe...)
#   3. docker compose up -d
#   4. migrations : wiki (build_project.php --update en dev, puis update.php), insights (artisan migrate),
#      itinera (npm run db:migrate)

set -euo pipefail

cd "$(dirname "$(readlink -f "$0")")"

step() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }

ENV_NAME=$(sed -n 's/^\s*ENV\s*=\s*//p' .env 2>/dev/null | tr -d '"'"'"'\r' | tail -1)
case "$ENV_NAME" in
    dev)  COMPOSE=(docker compose -f docker-compose.yml) ;;
    prod) COMPOSE=(docker compose -f docker-compose.prod.yml) ;;
    *)    echo "ENV doit valoir dev ou prod dans .env (trouvé : '$ENV_NAME')" >&2; exit 1 ;;
esac

GIT_PULL=1
TARGET=all
SERVICES=()
KNOWN_SERVICES=$("${COMPOSE[@]}" --profile '*' config --services)
for arg in "$@"; do
    case "$arg" in
        --no-git) GIT_PULL=0 ;;
        prod|preprod|all) TARGET=$arg ;;
        *)  if grep -qxF -- "$arg" <<<"$KNOWN_SERVICES"; then
                SERVICES+=("$arg")
            else
                echo "Argument inconnu : $arg (ni option, ni service de ${COMPOSE[*]})" >&2; exit 1
            fi ;;
    esac
done

if (( ${#SERVICES[@]} )) && [[ $TARGET != all ]]; then
    echo "Donnez soit prod/preprod, soit des services, pas les deux." >&2
    exit 1
fi

if [[ $ENV_NAME == dev && $TARGET != all ]]; then
    echo "En dev, il n'y a ni prod ni preprod : lancez ./pull.sh sans argument." >&2
    exit 1
fi

# 1. Dépôt git
if (( GIT_PULL )); then
    step "git pull"
    before=$(git rev-parse HEAD)
    git pull --ff-only
    if [[ $(git rev-parse HEAD) != "$before" ]]; then
        # Ce script a pu changer : on relance la nouvelle version, sans refaire le pull.
        exec "$0" --no-git "$@"
    fi
fi

# 2. Images
step "Téléchargement des images ($ENV_NAME)"
# --ignore-pull-failures : une image absente du registre (tag supprimé) mais présente
# localement ne doit pas tout arrêter ; up -d échouera de toute façon si elle manque vraiment.
"${COMPOSE[@]}" pull --ignore-buildable --ignore-pull-failures "${SERVICES[@]}"

step "Reconstruction des images locales"
if ! "${COMPOSE[@]}" build --pull "${SERVICES[@]}"; then
    # Typiquement un 429 d'un registre : on reconstruit avec les images de base déjà présentes.
    echo "Le build avec --pull a échoué, nouvel essai avec les images de base locales." >&2
    "${COMPOSE[@]}" build "${SERVICES[@]}"
fi

# 3. Conteneurs
step "Redémarrage des conteneurs modifiés"
if (( ${#SERVICES[@]} )); then
    # --no-deps : ne touche pas aux dépendances (db, redis...) des services demandés.
    "${COMPOSE[@]}" up -d --no-deps "${SERVICES[@]}"
else
    "${COMPOSE[@]}" up -d
fi

# 4. Migrations
# wants <service> : vrai si on met tout à jour, ou si ce service a été demandé.
wants() {
    (( ${#SERVICES[@]} == 0 )) && return 0
    local s; for s in "${SERVICES[@]}"; do [[ $s == "$1" ]] && return 0; done
    return 1
}

wiki_update() { # $1 = --dev | --prod | --preprod, $2... = langues
    local env=$1; shift
    php wiki.php "$env" "$@" update.php
}

if [[ $ENV_NAME == dev ]]; then
  if wants web; then
    step "Wiki : mise à jour du code (build_project.php --update)"
    php wiki.php --dev build_project.php --update

    # En dev, seules certaines langues ont une base : on ne migre que celles-là.
    step "Wiki : update.php"
    langs=$("${COMPOSE[@]}" exec -T db sh -c 'mysql -uroot -p"$MYSQL_ROOT_PASSWORD" -N -e "SHOW DATABASES"' 2>/dev/null \
        | sed -n 's/^wiki$/fr/p; s/^wiki_\([a-z][a-z]\)$/\1/p')
    for lang in $langs; do
        wiki_update --dev "--$lang"
    done
  fi

    if wants insights_php; then
        step "Insights : migrations"
        "${COMPOSE[@]}" exec -T insights_php php artisan migrate --force
    fi

    if wants itinera; then
        step "Itinera : migrations"
        "${COMPOSE[@]}" exec -T itinera npm run db:migrate
    fi
else
    targets=()
    [[ $TARGET == all || $TARGET == prod ]] && targets+=(prod)
    [[ $TARGET == all || $TARGET == preprod ]] && targets+=(preprod)

    for t in "${targets[@]}"; do
        suffix=""
        [[ $t == preprod ]] && suffix=_preprod

        if wants "web$suffix"; then
            step "Wiki $t : update.php"
            wiki_update "--$t" --all-languages
        fi

        if wants "insights$suffix"; then
            step "Insights $t : migrations"
            "${COMPOSE[@]}" exec -T --user=www-data:www-data "insights$suffix" php /var/www/html/artisan migrate --force
        fi

        if wants "itinera$suffix"; then
            step "Itinera $t : migrations"
            "${COMPOSE[@]}" exec -T "itinera$suffix" npm run db:migrate
        fi
    done
fi

step "Terminé"
