#!/bin/bash

if type update-alternatives >/dev/null 2>&1; then
    # Remove previous link if it doesn't use update-alternatives
    if [ -L '/usr/bin/${executable}' -a -e '/usr/bin/${executable}' -a "`readlink '/usr/bin/${executable}'`" != '/etc/alternatives/${executable}' ]; then
        rm -f '/usr/bin/${executable}'
    fi
    update-alternatives --install '/usr/bin/${executable}' '${executable}' '/opt/${sanitizedProductName}/${executable}' 100 || ln -sf '/opt/${sanitizedProductName}/${executable}' '/usr/bin/${executable}'
else
    ln -sf '/opt/${sanitizedProductName}/${executable}' '/usr/bin/${executable}'
fi

# The setuid sandbox helper works whether or not user namespaces are allowed.
chmod 4755 '/opt/${sanitizedProductName}/chrome-sandbox' || true

if hash update-mime-database 2>/dev/null; then
    update-mime-database /usr/share/mime || true
fi

if hash update-desktop-database 2>/dev/null; then
    update-desktop-database /usr/share/applications || true
fi

# Install apparmor profile. (Ubuntu 24+)
# First check if the version of AppArmor running on the device supports our profile.
# This is in order to keep backwards compatibility with Ubuntu 22.04 which does not support abi/4.0.
# In that case, we just skip installing the profile since the app runs fine without it on 22.04.
#
# Those apparmor_parser flags are akin to performing a dry run of loading a profile.
# https://wiki.debian.org/AppArmor/HowToUse#Dumping_profiles
#
# Unfortunately, at the moment AppArmor doesn't have a good story for backwards compatibility.
# https://askubuntu.com/questions/1517272/writing-a-backwards-compatible-apparmor-profile
if apparmor_status --enabled > /dev/null 2>&1; then
  APPARMOR_PROFILE_SOURCE='/opt/${sanitizedProductName}/resources/apparmor-profile'
  APPARMOR_PROFILE_TARGET='/etc/apparmor.d/${executable}'
  if apparmor_parser --skip-kernel-load --debug "$APPARMOR_PROFILE_SOURCE" > /dev/null 2>&1; then
    cp -f "$APPARMOR_PROFILE_SOURCE" "$APPARMOR_PROFILE_TARGET"

    # Updating the current AppArmor profile is not possible and probably not meaningful in a chroot'ed environment.
    # Use cases are for example environments where images for clients are maintained.
    # There, AppArmor might correctly be installed, but live updating makes no sense.
    if ! { [ -x '/usr/bin/ischroot' ] && /usr/bin/ischroot; } && hash apparmor_parser 2>/dev/null; then
      # Extra flags taken from dh_apparmor:
      # > By using '-W -T' we ensure that any abstraction updates are also pulled in.
      # https://wiki.debian.org/AppArmor/Contribute/FirstTimeProfileImport
      apparmor_parser --replace --write-cache --skip-read-cache "$APPARMOR_PROFILE_TARGET"
    fi
  else
    echo "Skipping the installation of the AppArmor profile as this version of AppArmor does not seem to support the bundled profile"
  fi
fi

# BeamDesk (not electron-builder): the system service that keeps BeamDesk
# reachable at the login screen (app/linux-supervisor.js). Written on every
# install, turned on only from BeamDesk's Settings; an upgrade restarts it.
cat > /lib/systemd/system/beamdesk-system.service <<'UNIT'
[Unit]
Description=BeamDesk at the login screen
After=systemd-logind.service display-manager.service

[Service]
Environment=ELECTRON_RUN_AS_NODE=1
ExecStart=/opt/BeamDesk/beamdesk /opt/BeamDesk/resources/app.asar.unpacked/app/linux-supervisor.js
Restart=always
RestartSec=3

[Install]
WantedBy=graphical.target
UNIT
if hash systemctl 2>/dev/null; then
  systemctl daemon-reload 2>/dev/null || true
  systemctl try-restart beamdesk-system.service 2>/dev/null || true
fi

# BeamDesk (not electron-builder): an upgrade replaced the files under a
# running copy. Restart it for every signed-in user who keeps it reachable,
# so it runs the new version at once instead of waiting for the next login.
if hash systemctl 2>/dev/null && hash loginctl 2>/dev/null; then
  for u in $(loginctl list-users --no-legend 2>/dev/null | awk '{print $2}'); do
    if systemctl --user -M "$u@" is-enabled --quiet beamdesk.service 2>/dev/null; then
      systemctl --user -M "$u@" --no-block restart beamdesk.service 2>/dev/null || true
    fi
  done
fi
exit 0
