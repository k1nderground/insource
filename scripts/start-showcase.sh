#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
config=.test-runtime/showcase.env
if [[ ! -f "$config" ]]; then echo "Local showcase configuration not found: $config" >&2; exit 1; fi
export INSOURCE_ENV_FILE="$config"
exec docker compose --env-file "$config" -p insource-showcase -f docker-compose.yml -f docker-compose.production.yml up -d "$@"
