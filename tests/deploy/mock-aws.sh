#!/usr/bin/env bash
# Faux CLI « aws » pour tester infra/aws/deploy-from-local.sh sans AWS.
# Stockage simulé dans $MOCK_DIR/s3/<clé>. Variables de scénario :
#   MOCK_FAIL_PUT=<n>     : les n premiers envois S3 « réussissent » sans rien déposer
#                           (reproduit l'incident du 29/11)
#   MOCK_SSM_FAIL_ON=<n>  : la n-ième commande SSM échoue (Failed), les autres réussissent
# Chaque commande SSM envoyée est enregistrée dans $MOCK_DIR/ssm-<n>.json.
set -u
D="${MOCK_DIR:?}"
mkdir -p "$D/s3"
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
      key="${src#s3://*/}"; [ -f "$D/s3/$key" ] || exit 1; cp "$D/s3/$key" "$dst"
    else
      key="${dst#s3://*/}"
      n=$(cat "$D/puts" 2>/dev/null || echo 0); n=$((n+1)); echo "$n" > "$D/puts"
      if [ "$n" -le "${MOCK_FAIL_PUT:-0}" ]; then exit 0; fi
      mkdir -p "$(dirname "$D/s3/$key")"; cp "$src" "$D/s3/$key"
    fi ;;
  "s3api head-object")
    key=""; while [ $# -gt 0 ]; do [ "$1" = "--key" ] && key="$2"; shift; done
    [ -f "$D/s3/$key" ] || { echo "An error occurred (403)" >&2; exit 255; }
    wc -c < "$D/s3/$key" | tr -d ' ' ;;
  "ssm send-command")
    n=$(ls "$D"/ssm-*.json 2>/dev/null | wc -l); n=$((n+1))
    while [ $# -gt 0 ]; do [ "$1" = "--parameters" ] && printf '%s' "$2" > "$D/ssm-$n.json"; shift; done
    echo "cmd-$n" ;;
  "ssm get-command-invocation")
    id=""; a=("$@"); for ((k=0;k<${#a[@]};k++)); do [ "${a[$k]}" = "--command-id" ] && id="${a[$((k+1))]}"; done
    if printf '%s' "$*" | grep -q "Status"; then
      if [ "cmd-${MOCK_SSM_FAIL_ON:-0}" = "$id" ]; then echo "Failed"; else echo "Success"; fi
    else printf 'sortie simulée\t\n'; fi ;;
  *) echo "mock aws : commande non prévue : $*" >&2; exit 2 ;;
esac
