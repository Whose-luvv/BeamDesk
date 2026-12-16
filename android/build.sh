#!/bin/bash
# Builds downloads/beamdesk_<version>.apk. Run it with: npm run dist:android
set -euo pipefail
cd "$(dirname "$0")"
VERSION=$(node -p "require('../package.json').version")
IFS=. read -r a b c <<<"$VERSION"; CODE=$((a * 10000 + b * 100 + c))
docker build -q -t beamdesk-android . >/dev/null
# Android only accepts updates signed with the same key: keep android/keys safe.
mkdir -p keys ../downloads
[ -f keys/password ] || (umask 077; head -c 24 /dev/urandom | base64 | tr -d '/+=' > keys/password)
cp ../app/icon.png res/mipmap-xxhdpi/icon.png
docker run --rm -u "$(id -u):$(id -g)" -e HOME=/tmp -e VERSION="$VERSION" -e CODE="$CODE" -v "$PWD":/src -v "$PWD/../downloads":/out beamdesk-android bash -euc '
  JAR=$(ls /usr/lib/android-sdk/platforms/android-23/android.jar)
  W=$(mktemp -d); mkdir $W/classes
  javac -nowarn -source 8 -target 8 -bootclasspath $JAR -d $W/classes $(find /src/src -name "*.java") 2>&1 | grep -v "^warning\|^Note\|^[0-9]* warning" || true
  dalvik-exchange --dex --min-sdk-version=26 --output=$W/classes.dex $W/classes
  aapt package -f -M /src/AndroidManifest.xml -S /src/res -I $JAR -0 arsc --version-name "$VERSION" --version-code "$CODE" --replace-version -F $W/raw.apk
  (cd $W && zip -q raw.apk classes.dex)
  zipalign -f 4 $W/raw.apk $W/aligned.apk
  [ -f /src/keys/release.jks ] || keytool -genkeypair -keystore /src/keys/release.jks -storepass:file /src/keys/password -alias beamdesk -keyalg RSA -keysize 3072 -validity 10000 -dname "CN=BeamDesk" 2>/dev/null
  apksigner sign --ks /src/keys/release.jks --ks-pass file:/src/keys/password --out /out/beamdesk_$VERSION.apk $W/aligned.apk
  rm -f /out/*.idsig
  apksigner verify --print-certs /out/beamdesk_$VERSION.apk | head -2
  aapt dump badging /out/beamdesk_$VERSION.apk | grep -E "^package|sdkVersion|targetSdk|launchable"
'
