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
bundle="target/release/bundle"
mkdir -p release

# Copies one package and its signature into release/, and prints its file name.
take() {
  local found
  found="$(find "$bundle/$1" -maxdepth 1 -name "$2" -print -quit)"
  if [ -z "$found" ]; then
    echo "No $2 was made in $bundle/$1" >&2
    exit 1
  fi
  if [ ! -f "$found.sig" ]; then
    echo "$(basename "$found") has no update signature" >&2
    exit 1
  fi
  cp "$found" "$found.sig" release/
  basename "$found"
}

deb="$(take deb '*.deb')"
rpm="$(take rpm '*.rpm')"
appimage="$(take appimage '*.AppImage')"


# The address of a file of the release, with the characters an address cannot hold escaped.
address() {
  node -e 'console.log(process.argv[1] + "/" + encodeURIComponent(process.argv[2]))' "$base_url" "$1"
}

node scripts/latest-json.ts --version "$version" --platform linux-x86_64-deb \
  --url "$(address "$deb")" --artifact "release/$deb" --signature-file "release/$deb.sig" \
  --trusted-key "$trusted_key" > release/latest-deb.json
node scripts/latest-json.ts --version "$version" --platform linux-x86_64-rpm \
  --url "$(address "$rpm")" --artifact "release/$rpm" --signature-file "release/$rpm.sig" \
  --trusted-key "$trusted_key" > release/latest-rpm.json
node scripts/latest-json.ts --version "$version" --platform linux-x86_64-appimage,linux-x86_64 \
  --url "$(address "$appimage")" --artifact "release/$appimage" --signature-file "release/$appimage.sig" \
  --merge release/latest-deb.json,release/latest-rpm.json --trusted-key "$trusted_key" > release/latest-linux.json
rm release/latest-deb.json release/latest-rpm.json

ls -l release
cat release/latest-linux.json
