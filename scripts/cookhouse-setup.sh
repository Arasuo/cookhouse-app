#!/bin/bash
# Sourced by both local launchers from the checkout root.
tools="$root/.t3/bootstrap"
export PATH="$tools/node_modules/.bin:$PATH"
node_version=26.14.0
pnpm_version=12.26.0
tools_ready() {
  [[ "$(node --version 2>/dev/null)" == "v$node_version" &&
     "$(pnpm --version </dev/null 2>/dev/null)" == "$pnpm_version" ]]
}
if ! tools_ready; then
  if ! command -v npm >/dev/null; then
    printf '%s\n' 'Install Node.js with npm from https://nodejs.org/ and reopen cookhouse.' >&2
    exit 1
  fi
  printf '%s\n' 'Preparing local tools for cookhouse…'
  mkdir -p "$tools"
  if ! npm install --prefix "$tools" --no-audit --no-fund --no-save --package-lock=false \
      "node@$node_version" "pnpm@$pnpm_version"; then
    printf '%s\n' 'Could not download local tools. Check your internet connection and reopen cookhouse.' >&2
    exit 1
  fi
  hash -r
  if ! tools_ready; then
    printf '%s\n' 'Local Node.js or pnpm setup is incomplete. Install the latest Node.js with npm and reopen cookhouse.' >&2
    exit 1
  fi
fi

cookhouse_install_dependencies() {
  # An interrupted install or build can leave apparently current output behind.
  mkdir -p "$root/.t3"
  if [[ -f .t3/cookhouse-install-pending || ! -x node_modules/.bin/vp || ! -f node_modules/.modules.yaml || \
        pnpm-lock.yaml -nt node_modules/.modules.yaml ]]; then
    printf '%s\n' 'Installing the locked project dependencies…'
    touch .t3/cookhouse-install-pending
    if ! pnpm install --frozen-lockfile; then
      printf '%s\n' 'Setup stopped before it finished. Check the error above and reopen cookhouse to retry.' >&2
      exit 1
    fi
    rm -f .t3/cookhouse-install-pending
  fi

  # T3 can install Codex outside the login shell's PATH. Share the executable only.
  if ! command -v codex >/dev/null && [[ -d "$HOME/.t3/tools/codex" ]]; then
    bin=$(node -e '
      const fs = require("node:fs");
      const root = process.argv[1];
      const versions = fs.readdirSync(root).filter(v => /^\d+\.\d+\.\d+$/.test(v))
        .sort((a,b) => b.localeCompare(a,"en",{numeric:true}));
      const installed = versions.find(v => fs.existsSync(root+"/"+v+"/bin/codex"));
      if (installed) process.stdout.write(root+"/"+installed+"/bin");
    ' "$HOME/.t3/tools/codex")
    if [[ -n "$bin" ]]; then export PATH="$bin:$PATH"; fi
  fi
  export PATH="$root/node_modules/.bin:$PATH"
}
