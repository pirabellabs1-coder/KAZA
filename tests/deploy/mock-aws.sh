#!/usr/bin/env bash
# Faux CLI « aws » pour tester infra/aws/deploy-from-local.sh sans AWS.
# - S3 simulé dans $MOCK_DIR/s3/<clé>.
# - SSM : les commandes envoyées sont réellement EXÉCUTÉES dans un bac à sable
#   ($MOCK_DIR/srv remplace / ; faux docker ; deploy.sh et build-on-host.sh
#   remplacés par des marqueurs), pour vérifier le comportement et pas le texte.
# Scénarios (variables d'environnement) :
#   MOCK_FAIL_PUT=<n>       les n premiers envois S3 concernés « réussissent » sans rien déposer
#   MOCK_FAIL_KEY=<préfixe> limite MOCK_FAIL_PUT aux clés commençant par ce préfixe
#   MOCK_FAIL_GET_KEY=<préfixe> les téléchargements de ces clés échouent toujours
#   MOCK_BUILD_NOIMAGE=1    la construction « réussit » sans produire d'image
#   MOCK_SSM_FAIL_ON=<n>    la n-ième commande SSM renvoie Failed sans être exécutée
set -u
D="${MOCK_DIR:?}"
mkdir -p "$D/s3" "$D/images" "$D/srv/opt/kaza" "$D/srv/tmp"

case "$1 $2" in
  "sts get-caller-identity") echo "111111111111" ;;
  "ssm get-parameter")
    name=""; while [ $# -gt 0 ]; do [ "$1" = "--name" ] && name="$2"; shift; done
    case "$name" in
      */S3_BUCKET) echo "bucket-test" ;;
      */INSTANCE_ID) echo "i-test" ;;
      */ECR_URI) echo "ecr.example/kaza-web" ;;
      */SITE_HOST) echo "example.test" ;;
    esac ;;
  "s3 cp")
    src="$3"; dst="$4"
    if [[ "$src" == s3://* ]]; then
      key="${src#s3://*/}"
      if [ -n "${MOCK_FAIL_GET_KEY:-}" ] && [[ "$key" == "$MOCK_FAIL_GET_KEY"* ]]; then exit 1; fi
      [ -f "$D/s3/$key" ] || exit 1
      cp "$D/s3/$key" "$dst"
    else
      key="${dst#s3://*/}"
      if [ -z "${MOCK_FAIL_KEY:-}" ] || [[ "$key" == "$MOCK_FAIL_KEY"* ]]; then
        n=$(cat "$D/puts" 2>/dev/null || echo 0); n=$((n+1)); echo "$n" > "$D/puts"
        if [ "$n" -le "${MOCK_FAIL_PUT:-0}" ]; then exit 0; fi
      fi
      mkdir -p "$(dirname "$D/s3/$key")"; cp "$src" "$D/s3/$key"
      echo "$key" >> "$D/put-log"
    fi ;;
  "s3api head-object")
    key=""; while [ $# -gt 0 ]; do [ "$1" = "--key" ] && key="$2"; shift; done
    [ -f "$D/s3/$key" ] || { echo "An error occurred (403)" >&2; exit 255; }
    wc -c < "$D/s3/$key" | tr -d ' ' ;;
  "ssm send-command")
    n=$(ls "$D"/ssm-*.json 2>/dev/null | wc -l); n=$((n+1))
    while [ $# -gt 0 ]; do [ "$1" = "--parameters" ] && printf '%s' "$2" > "$D/ssm-$n.json"; shift; done
    # Le bundle était-il déjà déposé au moment de cette commande ?
    if ls "$D/s3/deploy/"bundle-*.tgz >/dev/null 2>&1; then echo yes > "$D/bundle-before-ssm-$n"; else echo no > "$D/bundle-before-ssm-$n"; fi
    if [ "${MOCK_SSM_FAIL_ON:-0}" = "$n" ]; then
      echo Failed > "$D/ssm-$n.status"
    else
      python -c 'import json,sys; print("\n".join(json.load(sys.stdin)["commands"]))' < "$D/ssm-$n.json" \
        | sed -e "s#bash /opt/kaza/deploy.sh#bash @@D@@/fake-deploy.sh#g" \
              -e "s#bash /tmp/build-on-host.sh#bash @@D@@/fake-build.sh#g" \
              -e "s#/opt/kaza#@@D@@/srv/opt/kaza#g" -e "s#/tmp/#@@D@@/srv/tmp/#g" \
              -e "s#@@D@@#$D#g" > "$D/ssm-$n.sh"
      cat > "$D/fake-deploy.sh" <<EOF
echo "deploy \$KAZA_IMAGE" >> "$D/deployed"
EOF
      cat > "$D/fake-build.sh" <<EOF
[ "\${MOCK_BUILD_NOIMAGE:-0}" = 1 ] || touch "$D/images/kaza-web:\$TAG"
echo "build \$TAG" >> "$D/built"
EOF
      [ -s "$D/ssm-$n.sh" ] || { echo "mock : commande SSM vide" >&2; exit 3; }
      if bash "$D/ssm-$n.sh" > "$D/ssm-$n.out" 2>&1; then echo Success > "$D/ssm-$n.status"; else echo Failed > "$D/ssm-$n.status"; fi
    fi
    echo "cmd-$n" ;;
  "ssm get-command-invocation")
    id=""; a=("$@"); for ((k=0;k<${#a[@]};k++)); do [ "${a[$k]}" = "--command-id" ] && id="${a[$((k+1))]}"; done
    n="${id#cmd-}"
    if printf '%s' "$*" | grep -q "Status"; then
      # Premier appel : « en cours », pour exercer la boucle d'attente.
      if [ ! -f "$D/polled-$n" ]; then touch "$D/polled-$n"; echo InProgress; else cat "$D/ssm-$n.status"; fi
    else
      printf '%s\t\n' "$(tail -5 "$D/ssm-$n.out" 2>/dev/null)"
    fi ;;
  *) echo "mock aws : commande non prévue : $*" >&2; exit 2 ;;
esac
