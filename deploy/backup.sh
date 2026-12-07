#!/usr/bin/env bash
# Nightly backup: a consistent copy of the database plus all photos.
# Cron (as root):  30 1 * * * /opt/siteiq/deploy/backup.sh
# Optional: set S3_BUCKET to also copy backups off the server (needs the AWS CLI).
set -euo pipefail
SRC_DB=${DB_PATH:-/var/lib/siteiq/siteiq.db}
SRC_UP=${UPLOAD_DIR:-/var/lib/siteiq/uploads}
DEST=/var/backups/siteiq
STAMP=$(date +%F)
mkdir -p "$DEST"
sqlite3 "$SRC_DB" ".backup '$DEST/siteiq-$STAMP.db'"
tar -czf "$DEST/uploads-$STAMP.tgz" -C "$(dirname "$SRC_UP")" "$(basename "$SRC_UP")"
# Keep 30 days on the server
find "$DEST" -type f -mtime +30 -delete
if [ -n "${S3_BUCKET:-}" ]; then
  aws s3 cp "$DEST/siteiq-$STAMP.db" "s3://$S3_BUCKET/siteiq/" --only-show-errors
  aws s3 cp "$DEST/uploads-$STAMP.tgz" "s3://$S3_BUCKET/siteiq/" --only-show-errors
fi
echo "Backup done: $STAMP"
