#!/bin/bash
# Builds app/winservice/beamdesk-service.exe with MinGW in Docker (no Windows
# needed). The .exe is committed, so building the installer does not need this.
set -euo pipefail
cd "$(dirname "$0")/../.."
mkdir -p app/winservice
docker run --rm -u "$(id -u):$(id -g)" -v "$PWD":/src -w /src beamdesk-mingw \
  x86_64-w64-mingw32-gcc -O2 -Wall -Wextra -municode -static -s \
  -o app/winservice/beamdesk-service.exe native/winservice/beamdesk-service.c -lwtsapi32 -luserenv -ladvapi32
ls -l app/winservice/beamdesk-service.exe
