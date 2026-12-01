#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
context="$fixture/context"
output="$fixture/copied"
ignored=(
  .env .env.local .env.production.local .env.example.local .decupa/credentials
  projects/example/.env projects/example/.env.test.local
  projects/example/.decupa/credentials projects/example/.decupa/decision.json
)
kept=(
  .env.example package.json pnpm-lock.yaml scripts/setup.mjs
  scripts/engine/video-agent-kit.bundle services/speech/uv.lock projects/example/brief.txt
)

for path in "${ignored[@]}" "${kept[@]}"; do
  mkdir -p "$context/$(dirname "$path")"
  touch "$context/$path"
done
cp .gitignore .dockerignore docker-compose.yml "$context/"
printf 'DECUPA_AUTH_PASSWORD=senha-ficticia-para-teste\n' > "$context/.env.example"
install -m 600 "$context/.env.example" "$context/.env"
printf 'FROM scratch\nCOPY . /\n' > "$context/Dockerfile"

git -C "$context" init --quiet --template=
git -C "$context" -c core.excludesFile=/dev/null add --all
for path in "${ignored[@]}"; do
  if git -C "$context" ls-files --error-unmatch -- "$path" >/dev/null 2>&1; then
    echo "Git incluiu $path" >&2
    exit 1
  fi
done
git -C "$context" ls-files --error-unmatch -- "${kept[@]}" >/dev/null

(cd "$context" && env -i PATH="$PATH" docker compose config --quiet)
docker buildx build --builder default --network none --output "type=local,dest=$output" "$context"
for path in "${ignored[@]}"; do
  [[ ! -e "$output/$path" ]] || { echo "Docker incluiu $path" >&2; exit 1; }
done
for path in "${kept[@]}"; do
  [[ -f "$output/$path" ]] || { echo "Docker excluiu $path" >&2; exit 1; }
done
