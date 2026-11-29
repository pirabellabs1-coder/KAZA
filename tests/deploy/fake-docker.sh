#!/usr/bin/env bash
# Faux « docker » pour les tests de déploiement : seule « image inspect » est
# simulée (image présente si $MOCK_DIR/images/<image> existe).
if [ "$1 $2" = "image inspect" ]; then
  [ -f "${MOCK_DIR:?}/images/$3" ]
  exit $?
fi
echo "faux docker : commande non prévue : $*" >&2
exit 2
