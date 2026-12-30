// GitHub Pages mirror of the live footer (server/site/footer.js), kept in
// sync by hand. Links that need the connection server point at it directly.

const SERVER = 'https://beamdesk-7v2r.onrender.com';

// Social media: fill in each address and its icon appears as a link. An empty
// one is shown dimmed, not clickable.
const SOCIAL = [
  { name: 'Instagram', href: '' },
  { name: 'X', href: '' },
  { name: 'YouTube', href: '' },
  { name: 'LinkedIn', href: '' },
  { name: 'Facebook', href: '' },
  { name: 'GitHub', href: '' },
];

// Simple one-colour icons, drawn on a 24 x 24 grid in the text colour.
const ICONS = {
  Instagram: '<rect x="3" y="3" width="18" height="18" rx="5.5" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="4.2" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="17.4" cy="6.6" r="1.3"/>',
  X: '<path d="M4 3.5h4.6l11.4 17H15.4z"/><path d="M19.2 3.5 13.3 10.2M4.8 20.5l5.9-6.7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  YouTube: '<path d="M21.6 7.2a2.6 2.6 0 0 0-1.8-1.9C18.2 4.9 12 4.9 12 4.9s-6.2 0-7.8.4a2.6 2.6 0 0 0-1.8 1.9C2 8.8 2 12 2 12s0 3.2.4 4.8a2.6 2.6 0 0 0 1.8 1.9c1.6.4 7.8.4 7.8.4s6.2 0 7.8-.4a2.6 2.6 0 0 0 1.8-1.9c.4-1.6.4-4.8.4-4.8s0-3.2-.4-4.8ZM10 15.1V8.9l5.2 3.1Z"/>',
  LinkedIn: '<path d="M5.5 3A2.5 2.5 0 0 0 3 5.5v13A2.5 2.5 0 0 0 5.5 21h13a2.5 2.5 0 0 0 2.5-2.5v-13A2.5 2.5 0 0 0 18.5 3Zm1.3 7h2.4v7.5H6.8Zm1.2-3.9a1.4 1.4 0 1 1 0 2.8 1.4 1.4 0 0 1 0-2.8ZM10.9 10h2.3v1c.4-.7 1.3-1.2 2.5-1.2 2.4 0 2.8 1.5 2.8 3.5v4.2h-2.4v-3.7c0-.9 0-2-1.2-2s-1.6.9-1.6 1.9v3.8h-2.4Z"/>',
  Facebook: '<path d="M12 2a10 10 0 0 0-1.6 19.9v-7H7.9V12h2.5V9.8c0-2.5 1.5-3.9 3.8-3.9 1.1 0 2.2.2 2.2.2v2.5h-1.2c-1.2 0-1.6.8-1.6 1.6V12h2.8l-.4 2.9h-2.4v7A10 10 0 0 0 12 2Z"/>',
  GitHub: '<path transform="scale(1.5)" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z"/>',
};

const TOPICS = [['idea', 'An idea'], ['problem', 'Something is wrong'], ['question', 'A question'], ['praise', 'Something I like'], ['other', 'Something else']];
const MARK = document.querySelector('.brand svg')?.outerHTML || '';

const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const icon = (name) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); s.setAttribute('fill', 'currentColor'); s.innerHTML = ICONS[name]; return s; };

// --- footer ---
const footer = el('footer', { className: 'site-footer on-black' });
footer.innerHTML = `
  <div class="foot-top">
    <div class="foot-brand">
      <a href="." class="brand">${MARK}BeamDesk</a>
      <p>Free remote desktop. An ID and a password, no account, no sign-in.</p>
    </div>
    <nav class="foot-links" aria-label="Footer">
      <div><h2>Product</h2><a href="#download">Download</a><a href="${SERVER}/share">Share your screen</a><a href="${SERVER}/viewer.html">Connect in browser</a></div>
      <div><h2>Help</h2><a href="#download">Install guides</a><button type="button" class="link" data-feedback>Send feedback</button><a href="${SERVER}/privacy">Privacy</a></div>
    </nav>
    <div class="foot-cta">
      <h2>Tell us what you think</h2>
      <p>Found a problem or have an idea? We read every message.</p>
      <button type="button" class="primary" data-feedback>Send feedback</button>
    </div>
  </div>
  <div class="foot-bottom">
    <p>© ${new Date().getFullYear()} BeamDesk. Free for everyone.</p>
    <ul class="social" aria-label="BeamDesk on social media"></ul>
  </div>`;
for (const { name, href } of SOCIAL) {
  const a = href
    ? el('a', { href, target: '_blank', rel: 'noopener', title: name }, icon(name))
    : el('span', { className: 'soon', title: `${name}: coming soon`, role: 'img' }, icon(name));
  a.setAttribute('aria-label', href ? `BeamDesk on ${name}` : `${name}, coming soon`);
  footer.querySelector('.social').append(el('li', {}, a));
}
document.body.append(footer);

// --- feedback form ---
const dialog = el('dialog', { className: 'feedback' });
dialog.setAttribute('aria-labelledby', 'fb-title');
dialog.innerHTML = `
  <form method="dialog" novalidate>
    <div class="fb-head"><h2 id="fb-title">Send feedback</h2><button type="button" class="quiet fb-close" aria-label="Close">✕</button></div>
    <p class="soft">Tell us what works, what does not, or what you would like next.</p>
    <fieldset class="fb-topics"><legend>What is it about?</legend>
      ${TOPICS.map(([v, t], i) => `<label><input type="radio" name="topic" value="${v}"${i ? '' : ' checked'}><span>${t}</span></label>`).join('')}
    </fieldset>
    <fieldset class="fb-rating"><legend>How do you like BeamDesk? <span class="soft">(optional)</span></legend>
      <div class="stars">${[5, 4, 3, 2, 1].map((n) => `<input type="radio" name="rating" value="${n}" id="fb-r${n}"><label for="fb-r${n}" title="${n} of 5" aria-label="${n} of 5">★</label>`).join('')}</div>
    </fieldset>
    <label class="fb-field">Your message<textarea name="message" rows="5" maxlength="4000" required placeholder="What happened, or what would you like?"></textarea><small class="fb-count">0 / 4000</small></label>
    <div class="fb-two">
      <label class="fb-field"><span>Name <span class="soft">(optional)</span></span><input name="name" maxlength="100" autocomplete="name"></label>
      <label class="fb-field"><span>E-mail <span class="soft">(optional, for a reply)</span></span><input name="email" type="email" maxlength="200" autocomplete="email" inputmode="email"></label>
    </div>
    <input name="website" tabindex="-1" autocomplete="off" class="fb-trap" aria-hidden="true">
    <p class="fb-error" role="alert"></p>
    <div class="fb-actions"><button type="button" class="fb-cancel">Cancel</button><button type="submit" class="primary fb-send">Send feedback</button></div>
  </form>
  <div class="fb-done" hidden>
    <div class="fb-tick" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></div>
    <h2>Thank you!</h2>
    <p class="soft">Your feedback has been sent. We read every message.</p>
    <button type="button" class="primary fb-close">Close</button>
  </div>`;
document.body.append(dialog);

const form = dialog.querySelector('form'); const done = dialog.querySelector('.fb-done');
const error = dialog.querySelector('.fb-error'); const send = dialog.querySelector('.fb-send');
const message = form.elements.message; const email = form.elements.email;

function open() {
  form.hidden = false; done.hidden = true; error.textContent = '';
  dialog.showModal();
  message.focus();
}
function close() { dialog.close(); }
for (const b of document.querySelectorAll('[data-feedback]')) b.addEventListener('click', open);
for (const b of dialog.querySelectorAll('.fb-close, .fb-cancel')) b.addEventListener('click', close);
dialog.addEventListener('click', (e) => { if (e.target === dialog) close(); }); // a click outside the box
message.addEventListener('input', () => { dialog.querySelector('.fb-count').textContent = `${message.value.length} / 4000`; message.classList.remove('bad'); error.textContent = ''; });
email.addEventListener('input', () => { email.classList.remove('bad'); error.textContent = ''; });
if (location.hash === '#feedback') open();

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const problem = (field, text) => { field.classList.add('bad'); field.focus(); error.textContent = text; };
  if (message.value.trim().length < 3) return problem(message, 'Write a few words first.');
  if (email.value && !email.checkValidity()) return problem(email, 'That e-mail address does not look right.');
  const data = Object.fromEntries(new FormData(form));
  const body = { ...data, rating: data.rating ? Number(data.rating) : null, page: location.pathname };
  send.disabled = true; send.textContent = 'Sending…'; error.textContent = '';
  try {
    const r = await fetch(`${SERVER}/feedback`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const answer = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(answer.error || 'Your message could not be sent. Try again.');
    form.reset(); dialog.querySelector('.fb-count').textContent = '0 / 4000';
    form.hidden = true; done.hidden = false; done.querySelector('.fb-close').focus();
  } catch (err) {
    error.textContent = err.message.includes('fetch') ? 'No connection. Check your internet and try again.' : err.message;
  } finally { send.disabled = false; send.textContent = 'Send feedback'; }
});
