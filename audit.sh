#!/usr/bin/env bash
cd "$(dirname "$0")" || exit 1
R=$'\e[1;31m'; G=$'\e[1;32m'; Y=$'\e[1;33m'; N=$'\e[0m'
bad=0
ok()   { echo "${G}[ OK ]${N} $1"; }
ko()   { echo -e "${R}[FAIL]${N} $1"; bad=1; }
warn() { echo -e "${Y}[WARN]${N} $1"; }

git rev-parse --is-inside-work-tree >/dev/null 2>&1 || { ko "Pas un dépôt git"; exit 1; }

if git remote -v | grep -qE "://[^/@ ]+(:[^@ ]+)?@"; then ko "Token/credentials dans l'URL du remote"; else ok "Remote propre"; fi

f=$(find . \( -path ./node_modules -o -path ./.git \) -prune -o \( -name ".env*" -o -name ".npmrc" -o -name "*.pem" -o -name "*.key" -o -name "*.p12" -o -name "id_rsa*" \) -print)
[ -n "$f" ] && ko "Fichiers sensibles:\n$f" || ok "Aucun fichier sensible (.env, .pem, .key...)"

PAT='(api[_-]?key|secret|token|passw(or)?d|bearer|authorization)["'"'"' ]*[:=]["'"'"' ]*[A-Za-z0-9_\-\.]{12,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{20,}|hf_[A-Za-z0-9]{30,}|sk-[A-Za-z0-9]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----'
h=$(grep -rnIEi "$PAT" --exclude-dir=node_modules --exclude-dir=.git --exclude="*.onnx" --exclude="*.wasm" --exclude="*.min.js" --exclude="*.map" --exclude="package-lock.json" --exclude=audit.sh . | cut -c1-160)
[ -n "$h" ] && ko "Secrets potentiels:\n$h" || ok "Aucun secret détecté dans les fichiers"

t=$(git ls-files | grep -E "(\.bak$|^assets/Temp$|\.env|goodreads-vinted-bridge\.user\.js)")
[ -n "$t" ] && warn "Fichiers à relire (suivis par git):\n$t" || ok "Pas de .bak/Temp/userscript suivis par git"

git check-ignore -q node_modules && ok "node_modules ignoré" || ko "node_modules NON ignoré"

big=$(git ls-files -z | xargs -0 -I{} find {} -size +100M 2>/dev/null)
[ -n "$big" ] && ko "Fichiers >100 Mo (refusés par GitHub hors LFS):\n$big" || ok "Aucun fichier >100 Mo"

git ls-files | grep -qi "dyslexie-" && warn "Police Dyslexie (licence commerciale) suivie par git"

if command -v gitleaks >/dev/null; then
  gitleaks detect --source . --log-opts="--all" --no-banner -q >/dev/null 2>&1 && ok "gitleaks: historique propre" || ko "gitleaks: secrets dans l'historique (lance: gitleaks detect -v)"
else warn "gitleaks absent (brew install gitleaks)"; fi

echo; [ $bad -eq 0 ] && echo "${G}RÉSULTAT: OK${N}" || echo "${R}RÉSULTAT: PROBLÈMES DÉTECTÉS${N}"
exit $bad
