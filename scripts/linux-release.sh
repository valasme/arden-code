#!/usr/bin/env bash
# Gathers the Linux packages a release publishes (ADR 0062), with their update signatures, into
# release/, and writes release/latest-linux.json: the part of latest.json that lists them.
#
#   scripts/linux-release.sh <version> <download address of the release> <trusted public key>
#
# Each package's signature is checked over its bytes against the trusted key before it is listed.
#
# Each package updates itself through the same signed updater as Windows: the AppImage is also the
# entry for a Linux copy that was installed some other way (`linux-x86_64`).
set -euo pipefail

version="$1"
base_url="$2"
trusted_key="${3:?the trusted public key (plugins.updater.pubkey) is missing}"
# Where `tauri build` put the packages. A cached or earlier build can leave packages of other
# versions there, so each package is taken by its exact version and architecture.
bundle="${ARDEN_BUNDLE_DIR:-target/release/bundle}"
latest_json="$(dirname "$0")/latest-json.ts"
mkdir -p release

# Copies the one package of this version in a bundle folder, and its signature, into release/, and
# prints its file name. Refuses a folder with none, or with more than one.
take() {
  local found=()
  local file
  shopt -s nullglob
  for file in "$bundle/$1"/$2; do found+=("$file"); done
  shopt -u nullglob
  if [ "${#found[@]}" -ne 1 ]; then
    echo "expected exactly one $2 in $bundle/$1, found ${#found[@]}" >&2
    exit 1
  fi
  local package="${found[0]}"
  if [ ! -f "$package.sig" ]; then
    echo "$(basename "$package") has no update signature" >&2
    exit 1
  fi
  cp "$package" "$package.sig" release/
  basename "$package"
}

deb="$(take deb "*_${version}_amd64.deb")"
rpm="$(take rpm "*-${version}-1.x86_64.rpm")"
appimage="$(take appimage "*_${version}_amd64.AppImage")"

# The address of a file of the release, with the characters an address cannot hold escaped.
address() {
  node -e 'console.log(process.argv[1] + "/" + encodeURIComponent(process.argv[2]))' "$base_url" "$1"
}

node "$latest_json" --version "$version" --platform linux-x86_64-deb \
  --url "$(address "$deb")" --artifact "release/$deb" --signature-file "release/$deb.sig" \
  --trusted-key "$trusted_key" > release/latest-deb.json
node "$latest_json" --version "$version" --platform linux-x86_64-rpm \
  --url "$(address "$rpm")" --artifact "release/$rpm" --signature-file "release/$rpm.sig" \
  --trusted-key "$trusted_key" > release/latest-rpm.json
node "$latest_json" --version "$version" --platform linux-x86_64-appimage,linux-x86_64 \
  --url "$(address "$appimage")" --artifact "release/$appimage" --signature-file "release/$appimage.sig" \
  --merge release/latest-deb.json,release/latest-rpm.json --trusted-key "$trusted_key" > release/latest-linux.json
rm release/latest-deb.json release/latest-rpm.json

ls -l release
cat release/latest-linux.json
