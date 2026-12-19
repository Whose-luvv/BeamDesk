// Google AdSense. Shown only to a real browser tab: never inside the
// installed desktop app, the Android app, or an installed home-screen app.
// AdSense's own policies forbid its ads inside a software application; doing
// it anyway risks the whole AdSense account, not just this one placement.
//
// AD_SLOTS still needs real ad-unit IDs from the AdSense dashboard (Ads > By
// ad unit); until then the publisher ID alone is not enough for an ad to show.
export const ADSENSE_CLIENT = 'ca-pub-3001567158099790';
export const AD_SLOTS = { home: '0000000000', share: '0000000000', viewer: '0000000000' };

export function isAppShell() {
  return Boolean(window.native) // the desktop app's viewer/home window (preload-*.js)
    || Boolean(window.AndroidApp) // the Android app's WebView bridge (MainActivity.java)
    || navigator.standalone === true // iPhone/iPad, opened from its home-screen icon
    || (window.matchMedia && matchMedia('(display-mode: standalone)').matches); // any installed PWA
}

let scriptRequested = false;
function loadScript() {
  if (scriptRequested) return;
  scriptRequested = true;
  const s = document.createElement('script');
  s.async = true; s.crossOrigin = 'anonymous';
  s.src = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${ADSENSE_CLIENT}`;
  document.head.append(s);
}

const DISMISS_KEY = 'beamdesk-ads-closed';

// Mounts one dismissible ad inside `host`. Closing it only hides this element
// for the rest of this tab - it never touches the server connection or the
// peer connection. Calling this again (for example after a reconnect) just
// re-shows the same ad instead of requesting a new one.
export function mountAd(host, slot) {
  if (!host || isAppShell() || sessionStorage.getItem(DISMISS_KEY)) return;
  if (host.childElementCount) { host.hidden = false; return; }
  loadScript();
  host.hidden = false;
  host.innerHTML = `<button type="button" class="ad-close" aria-label="Close advertisement">\u2715</button>
<ins class="adsbygoogle" style="display:block" data-ad-client="${ADSENSE_CLIENT}" data-ad-slot="${slot}" data-ad-format="auto" data-full-width-responsive="true"></ins>`;
  host.querySelector('.ad-close').addEventListener('click', () => {
    host.hidden = true; host.innerHTML = ''; sessionStorage.setItem(DISMISS_KEY, '1');
  });
  try { (window.adsbygoogle = window.adsbygoogle || []).push({}); } catch {}
}
