// Tessero web.
//
// Parla con lo stesso database dell'app Android, con la stessa struttura:
//   users/{uid}                        -> { walletId }
//   wallets/{walletId}/cards/{cardId}  -> { name, code, format, tag, note,
//                                           customColor, createdAt, updatedAt, deleted }
// Chi vince quando due dispositivi cambiano la stessa carta lo decide
// updatedAt, come nell'app: l'ultima modifica ha ragione. Le cancellazioni
// sono lapidi (deleted: true), non sparizioni, altrimenti la carta tornerebbe
// giu' al primo allineamento dell'altro telefono.
import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js';
import {
  getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect,
  getRedirectResult, onAuthStateChanged, signOut
} from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js';
import {
  initializeFirestore, persistentLocalCache, persistentSingleTabManager,
  doc, getDoc, setDoc, collection, onSnapshot
} from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js';
import { firebaseConfig } from './firebase-config.js';

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = initializeFirestore(app, {
  localCache: persistentLocalCache({ tabManager: persistentSingleTabManager({}) })
});

const $ = (id) => document.getElementById(id);
const FORMATS = [
  ['CODE_128', 'Code 128'], ['EAN_13', 'EAN-13 · 13 cifre'], ['EAN_8', 'EAN-8 · 8 cifre'],
  ['QR_CODE', 'QR code'], ['CODE_39', 'Code 39'], ['ITF', 'ITF · cifre pari'],
  ['UPC_A', 'UPC-A · 12 cifre'], ['UPC_E', 'UPC-E · 8 cifre'], ['CODABAR', 'Codabar']
];
const JSBARCODE = {
  CODE_128: 'CODE128', EAN_13: 'EAN13', EAN_8: 'EAN8', CODE_39: 'CODE39',
  ITF: 'ITF', UPC_A: 'UPC', UPC_E: 'UPCE', CODABAR: 'codabar'
};
const TAVOLOZZA = ['#3B7BFF', '#35CE8D', '#F2574B', '#FFB020', '#A463F2',
                   '#0097A7', '#EE7D00', '#E5405E', '#5B6B7F', '#1F8A4C'];

// ---------- preferenze di questo dispositivo ----------
//
// Tema, disposizione e ordine valgono sul singolo dispositivo, come
// nell'app Android: non salgono sull'account. Le carte, quelle si'.
const CHIAVE_PREF = 'tessero.prefs';
const CHIAVE_USO = 'tessero.ultimouso';

const PREF_DEFAULT = { theme: 'system', layout: 'two', sort: 'name', accent: null };
let pref = { ...PREF_DEFAULT };
let ultimoUso = {};

function leggiLocale(chiave, fallback) {
  try {
    const v = localStorage.getItem(chiave);
    return v ? { ...fallback, ...JSON.parse(v) } : { ...fallback };
  } catch (e) {
    return { ...fallback };
  }
}

function scriviLocale(chiave, valore) {
  try { localStorage.setItem(chiave, JSON.stringify(valore)); } catch (e) { /* pazienza */ }
}

pref = leggiLocale(CHIAVE_PREF, PREF_DEFAULT);
ultimoUso = leggiLocale(CHIAVE_USO, {});

function applicaTema() {
  const r = document.documentElement;
  if (pref.theme === 'system') r.removeAttribute('data-theme');
  else r.setAttribute('data-theme', pref.theme);
  if (pref.accent) {
    r.style.setProperty('--accent', pref.accent);
    r.style.setProperty('--accent-soft', pref.accent + '26');
  } else {
    r.style.removeProperty('--accent');
    r.style.removeProperty('--accent-soft');
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.content = getComputedStyle(r).getPropertyValue('--canvas').trim() || '#0C1220';
  }
}

applicaTema();

let utente = null;
let walletId = null;
let carte = [];
let negozi = [];
let perNome = new Map();
let stopAscolto = null;
let filtroTag = null;
let apertaId = null;
let coloreScelto = null;
let wakeLock = null;

// ---------- utilita' ----------

// Stessa normalizzazione dell'app: "Alì" e "ALI", "H&M" e "h m" coincidono.
function normalizza(v) {
  return (v || '')
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = crypto.getRandomValues(new Uint8Array(1))[0] % 16;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

// customColor e' un intero ARGB come lo scrive Flutter.
const intToHex = (n) => (n === null || n === undefined) ? null
  : '#' + (n & 0xFFFFFF).toString(16).padStart(6, '0');
const hexToInt = (h) => h ? (0xFF000000 | parseInt(h.slice(1), 16)) >>> 0 : null;

// Testo scuro su fondo chiaro e viceversa.
function suDiChe(hex) {
  const n = parseInt(hex.slice(1), 16);
  const l = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return l > 0.62 ? '#0E1421' : '#FFFFFF';
}

function negozioDi(nome) {
  return perNome.get(normalizza(nome)) || null;
}

function coloreDi(card) {
  const mio = intToHex(card.customColor);
  if (mio) return mio;
  const n = negozioDi(card.name);
  return (n && n.color) || '#3B7BFF';
}

let timerToast = null;
function avviso(testo) {
  const t = $('toast');
  t.textContent = testo;
  t.classList.remove('hidden');
  clearTimeout(timerToast);
  timerToast = setTimeout(() => t.classList.add('hidden'), 2600);
}

function mostra(schermata) {
  ['login', 'wallet', 'card', 'editor', 'profile', 'scanner', 'settings'].forEach((s) => {
    $(s).classList.toggle('hidden', s !== schermata);
  });
}

// ---------- accesso ----------

$('btn-login').addEventListener('click', async () => {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    await signInWithPopup(auth, provider);
  } catch (e) {
    // Su iPhone, con l'app aggiunta alla schermata Home, la finestra a comparsa
    // spesso non si apre: si riparte con il passaggio su pagina intera.
    if (['auth/popup-blocked', 'auth/popup-closed-by-user',
         'auth/cancelled-popup-request', 'auth/operation-not-supported-in-this-environment']
        .includes(e.code)) {
      await signInWithRedirect(auth, provider);
    } else {
      $('login-note').textContent = 'Accesso non riuscito: ' + (e.code || e.message);
    }
  }
});

getRedirectResult(auth).catch((e) => {
  $('login-note').textContent = 'Accesso non riuscito: ' + (e.code || e.message);
});

$('btn-logout').addEventListener('click', async () => {
  if (stopAscolto) { stopAscolto(); stopAscolto = null; }
  await signOut(auth);
});

onAuthStateChanged(auth, async (u) => {
  utente = u;
  if (!u) {
    carte = []; walletId = null;
    mostra('login');
    return;
  }
  mostra('wallet');
  disegnaProfilo();
  await apriPortafoglio();
});

// ---------- dati ----------

async function apriPortafoglio() {
  const uid = utente.uid;
  walletId = uid;
  try {
    const d = await getDoc(doc(db, 'users', uid));
    const id = d.data()?.walletId;
    if (typeof id === 'string' && id) walletId = id;
  } catch (e) {
    // Senza rete si parte dal proprio: e' il caso normale.
    console.warn('portafoglio', e.code || e);
  }

  if (stopAscolto) stopAscolto();
  stopAscolto = onSnapshot(
    collection(db, 'wallets', walletId, 'cards'),
    (snap) => {
      carte = [];
      snap.forEach((d) => {
        const v = d.data();
        if (v.deleted === true) return;
        if (typeof v.name !== 'string' || typeof v.code !== 'string') return;
        carte.push({ id: d.id, ...v });
      });
      ordina();
      disegnaTag();
      disegnaGriglia();
      $('sync-state').textContent =
        carte.length + (carte.length === 1 ? ' carta allineata' : ' carte allineate');
      if (apertaId) {
        const viva = carte.find((c) => c.id === apertaId);
        if (viva && !$('card').classList.contains('hidden')) apriCarta(apertaId);
      }
    },
    (e) => avviso('Non riesco a leggere le carte: ' + (e.code || e.message))
  );
}

async function salvaCarta(card) {
  const ora = Date.now();
  const dati = {
    name: card.name,
    code: card.code,
    format: card.format,
    tag: card.tag || '',
    note: card.note || '',
    customColor: card.customColor ?? null,
    createdAt: card.createdAt ?? ora,
    updatedAt: ora,
    deleted: false
  };
  await setDoc(doc(db, 'wallets', walletId, 'cards', card.id), dati);
}

async function eliminaCarta(id) {
  await setDoc(doc(db, 'wallets', walletId, 'cards', id),
    { deleted: true, updatedAt: Date.now() }, { merge: true });
}

// ---------- portafoglio ----------

function disegnaTag() {
  const tutti = [...new Set(carte.map((c) => (c.tag || '').trim()).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, 'it'));
  const box = $('tags');
  box.innerHTML = '';
  if (!tutti.length) { filtroTag = null; return; }
  if (filtroTag && !tutti.includes(filtroTag)) filtroTag = null;
  tutti.forEach((t) => {
    const b = document.createElement('button');
    b.textContent = t;
    b.className = filtroTag === t ? 'on' : '';
    b.onclick = () => { filtroTag = filtroTag === t ? null : t; disegnaTag(); disegnaGriglia(); };
    box.appendChild(b);
  });
}

// L'ordine scelto nelle impostazioni.
function ordina() {
  carte.sort((a, b) => {
    if (pref.sort === 'added') {
      return (b.createdAt || 0) - (a.createdAt || 0);
    }
    if (pref.sort === 'recent') {
      const ua = ultimoUso[a.id] || 0;
      const ub = ultimoUso[b.id] || 0;
      if (ua !== ub) return ub - ua;
    }
    return a.name.localeCompare(b.name, 'it');
  });
}

function disegnaGriglia() {
  const q = normalizza($('search').value);
  const viste = carte.filter((c) => {
    if (filtroTag && (c.tag || '').trim() !== filtroTag) return false;
    if (!q) return true;
    return normalizza(c.name).includes(q) ||
           normalizza(c.tag).includes(q) ||
           (c.code || '').toLowerCase().includes(q.replace(/ /g, ''));
  });

  const g = $('grid');
  g.className = 'grid l-' + pref.layout;
  g.innerHTML = '';
  $('empty').classList.toggle('hidden', viste.length > 0);
  viste.forEach((c) => {
    const sfondo = coloreDi(c);
    const testo = suDiChe(sfondo);
    const n = negozioDi(c.name);
    const t = document.createElement('button');
    t.className = 'tile';
    t.style.background = sfondo;
    t.style.color = testo;
    const logo = (n && n.logo)
      ? `<img class="logo" alt="" src="logos/${n.logo.split('/').pop()}">` : '';
    const pill = (c.tag || '').trim()
      ? `<span class="pill">${esc(c.tag)}</span>` : '';
    t.innerHTML = `${logo}<div class="tname">${esc(c.name)}</div>
      <div class="tcode">${esc(c.code)}</div>${pill}`;
    t.onclick = () => apriCarta(c.id);
    g.appendChild(t);
  });
}

const esc = (s) => (s || '').replace(/[&<>"]/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

$('search').addEventListener('input', disegnaGriglia);

// ---------- cassa ----------

async function apriCarta(id) {
  const c = carte.find((x) => x.id === id);
  if (!c) return;
  apertaId = id;
  ultimoUso[c.id] = Date.now();
  scriviLocale(CHIAVE_USO, ultimoUso);
  $('card-title').textContent = c.name;
  $('card-note').textContent = c.note || '';
  const svg = $('barcode');
  const qr = $('qrbox');
  svg.innerHTML = '';
  qr.innerHTML = '';
  $('code-text').textContent = c.code;

  if (c.format === 'QR_CODE') {
    svg.classList.add('hidden');
    qr.classList.remove('hidden');
    try {
      const g = qrcode(0, 'M');
      g.addData(c.code);
      g.make();
      qr.innerHTML = g.createImgTag(6, 8);
    } catch (e) {
      qr.textContent = 'Codice non disegnabile.';
    }
  } else {
    qr.classList.add('hidden');
    svg.classList.remove('hidden');
    try {
      JsBarcode(svg, c.code, {
        format: JSBARCODE[c.format] || 'CODE128',
        displayValue: false, margin: 0, height: 150, width: 2
      });
    } catch (e) {
      svg.classList.add('hidden');
      qr.classList.remove('hidden');
      qr.innerHTML = '<p style="color:#111">Il codice non corrisponde al formato scelto.</p>';
    }
  }

  mostra('card');
  tieniAcceso();
}

// Alla cassa lo schermo non deve spegnersi mentre il lettore legge.
async function tieniAcceso() {
  try {
    if ('wakeLock' in navigator && !wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    }
  } catch (e) { /* non supportato: pazienza */ }
}
function lasciaSpegnere() {
  if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
}

// ---------- editor ----------

function apriEditor(card) {
  $('editor-title').textContent = card ? 'Modifica carta' : 'Nuova carta';
  $('f-name').value = card ? card.name : '';
  $('f-code').value = card ? card.code : '';
  $('f-tag').value = card ? (card.tag || '') : '';
  $('f-note').value = card ? (card.note || '') : '';
  coloreScelto = card ? intToHex(card.customColor) : null;

  const sel = $('f-format');
  sel.innerHTML = '';
  FORMATS.forEach(([id, label]) => {
    const o = document.createElement('option');
    o.value = id; o.textContent = label;
    if (card && card.format === id) o.selected = true;
    sel.appendChild(o);
  });

  disegnaColori();
  $('form-error').classList.add('hidden');
  $('btn-delete').classList.toggle('hidden', !card);
  $('btn-delete').onclick = async () => {
    if (!confirm('Eliminare "' + card.name + '"? Sparisce anche dagli altri dispositivi.')) return;
    try {
      await eliminaCarta(card.id);
      apertaId = null;
      mostra('wallet');
      avviso('Carta eliminata.');
    } catch (e) { avviso('Non riesco a eliminarla: ' + (e.code || e.message)); }
  };

  // Elenco etichette gia' usate, per non riscriverle a mano.
  const dl = $('tags-list');
  dl.innerHTML = '';
  [...new Set(carte.map((c) => (c.tag || '').trim()).filter(Boolean))].forEach((t) => {
    const o = document.createElement('option'); o.value = t; dl.appendChild(o);
  });

  $('btn-save').onclick = () => salvaDalModulo(card);
  mostra('editor');
}

function disegnaColori() {
  const box = $('colors');
  box.innerHTML = '';
  const auto = document.createElement('button');
  auto.type = 'button';
  auto.className = 'auto' + (coloreScelto ? '' : ' on');
  auto.textContent = 'auto';
  auto.title = 'Colore del negozio';
  auto.onclick = () => { coloreScelto = null; disegnaColori(); };
  box.appendChild(auto);
  TAVOLOZZA.forEach((hex) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.style.background = hex;
    b.className = coloreScelto === hex ? 'on' : '';
    b.onclick = () => { coloreScelto = hex; disegnaColori(); };
    box.appendChild(b);
  });
}

async function salvaDalModulo(card) {
  const nome = $('f-name').value.trim();
  const codice = $('f-code').value.trim();
  const err = $('form-error');
  if (!nome || !codice) {
    err.textContent = 'Servono almeno il negozio e il numero della tessera.';
    err.classList.remove('hidden');
    return;
  }
  const nuova = {
    id: card ? card.id : uuid(),
    name: nome,
    code: codice,
    format: $('f-format').value,
    tag: $('f-tag').value.trim(),
    note: $('f-note').value.trim(),
    customColor: hexToInt(coloreScelto),
    createdAt: card ? card.createdAt : Date.now()
  };
  try {
    await salvaCarta(nuova);
    apertaId = nuova.id;
    mostra('wallet');
    avviso(card ? 'Carta aggiornata.' : 'Carta aggiunta.');
  } catch (e) {
    err.textContent = 'Non riesco a salvare: ' + (e.code || e.message);
    err.classList.remove('hidden');
  }
}

$('btn-add').onclick = () => apriEditor(null);
$('btn-edit').onclick = () => {
  const c = carte.find((x) => x.id === apertaId);
  if (c) apriEditor(c);
};

// ---------- fotocamera ----------
//
// La lettura avviene tutta nel telefono, con ZXing: nessuna immagine esce dal
// dispositivo. La libreria si scarica solo quando si apre la fotocamera, cosi'
// chi non la usa non se la porta dietro all'avvio.
let zxing = null;       // il modulo, caricato una volta sola
let lettore = null;     // i comandi del lettore in corso
let traccia = null;     // la traccia video, per la torcia

const FORMATI_NOSTRI = new Set(FORMATS.map(([id]) => id));

async function apriFotocamera() {
  const msg = $('scan-msg');
  mostra('scanner');
  msg.textContent = 'Accendo la fotocamera...';
  $('scan-torch').hidden = true;

  try {
    if (!zxing) zxing = await import('https://cdn.jsdelivr.net/npm/@zxing/browser@0.1.5/+esm');
  } catch (e) {
    msg.textContent = 'Non riesco a caricare il lettore: serve la rete la prima volta.';
    return;
  }

  const reader = new zxing.BrowserMultiFormatReader();
  try {
    lettore = await reader.decodeFromConstraints(
      { video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 } } },
      $('scan-video'),
      (risultato) => {
        if (!risultato) return;
        const nome = zxing.BarcodeFormat[risultato.getBarcodeFormat()];
        const testo = risultato.getText();
        if (!testo) return;
        chiudiFotocamera();
        $('f-code').value = testo;
        if (FORMATI_NOSTRI.has(nome)) $('f-format').value = nome;
        if (navigator.vibrate) navigator.vibrate(40);
        mostra('editor');
        avviso('Codice letto: ' + testo);
      }
    );
    msg.textContent = 'Avvicina il codice a barre della tessera.';
    preparaTorcia();
  } catch (e) {
    const c = e && (e.name || e.code);
    if (c === 'NotAllowedError' || c === 'SecurityError') {
      msg.textContent = 'Serve il permesso della fotocamera. Attivalo nelle impostazioni del browser per questo sito.';
    } else if (c === 'NotFoundError' || c === 'OverconstrainedError') {
      msg.textContent = 'Non trovo nessuna fotocamera su questo dispositivo.';
    } else {
      msg.textContent = 'Fotocamera non disponibile: ' + (c || 'errore sconosciuto');
    }
  }
}

// La torcia aiuta sulle tessere plastificate, ma non tutti i telefoni la danno.
function preparaTorcia() {
  const video = $('scan-video');
  const stream = video.srcObject;
  traccia = stream && stream.getVideoTracks ? stream.getVideoTracks()[0] : null;
  const cap = traccia && traccia.getCapabilities ? traccia.getCapabilities() : null;
  if (!cap || !cap.torch) return;
  const b = $('scan-torch');
  b.hidden = false;
  let accesa = false;
  b.onclick = async () => {
    accesa = !accesa;
    try {
      await traccia.applyConstraints({ advanced: [{ torch: accesa }] });
      b.style.color = accesa ? '#FFD36A' : '';
    } catch (e) { b.hidden = true; }
  };
}

function chiudiFotocamera() {
  try { if (lettore) lettore.stop(); } catch (e) { /* gia' ferma */ }
  lettore = null;
  const video = $('scan-video');
  const stream = video.srcObject;
  if (stream && stream.getTracks) stream.getTracks().forEach((t) => t.stop());
  video.srcObject = null;
  traccia = null;
}

$('btn-scan').onclick = apriFotocamera;
$('scan-close').onclick = () => { chiudiFotocamera(); mostra('editor'); };

// ---------- profilo ----------

function disegnaProfilo() {
  const iniziali = (utente.displayName || utente.email || '?')
    .split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
  [$('btn-profile'), $('profile-avatar')].forEach((el) => {
    if (utente.photoURL) {
      el.style.backgroundImage = `url(${utente.photoURL})`;
      el.textContent = '';
    } else {
      el.style.backgroundImage = '';
      el.textContent = iniziali;
    }
  });
  $('profile-name').textContent = utente.displayName || 'Account collegato';
  $('profile-mail').textContent = utente.email || '';
}

$('btn-profile').onclick = () => mostra('profile');

document.querySelectorAll('[data-close]').forEach((b) => {
  b.onclick = () => {
    lasciaSpegnere();
    chiudiFotocamera();
    mostra(b.dataset.close === 'settings' ? 'profile' : 'wallet');
  };
});

// ---------- impostazioni ----------

// Tre file di pulsanti che si comportano allo stesso modo: si accende quello
// scelto e si salva subito, senza tasto "conferma".
function gruppo(id, chiave, dopo) {
  const box = $(id);
  const aggiorna = () => {
    box.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('on', b.dataset.v === pref[chiave]);
    });
  };
  box.querySelectorAll('button').forEach((b) => {
    b.onclick = () => {
      pref[chiave] = b.dataset.v;
      scriviLocale(CHIAVE_PREF, pref);
      aggiorna();
      if (dopo) dopo();
    };
  });
  aggiorna();
}

function disegnaImpostazioni() {
  gruppo('set-theme', 'theme', applicaTema);
  gruppo('set-layout', 'layout', disegnaGriglia);
  gruppo('set-sort', 'sort', () => { ordina(); disegnaGriglia(); });

  const box = $('set-accent');
  box.innerHTML = '';
  const auto = document.createElement('button');
  auto.type = 'button';
  auto.className = 'auto' + (pref.accent ? '' : ' on');
  auto.textContent = 'auto';
  auto.title = 'Colore di Tessero';
  auto.onclick = () => {
    pref.accent = null;
    scriviLocale(CHIAVE_PREF, pref);
    applicaTema();
    disegnaImpostazioni();
  };
  box.appendChild(auto);
  TAVOLOZZA.forEach((hex) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.style.background = hex;
    b.className = pref.accent === hex ? 'on' : '';
    b.onclick = () => {
      pref.accent = hex;
      scriviLocale(CHIAVE_PREF, pref);
      applicaTema();
      disegnaImpostazioni();
    };
    box.appendChild(b);
  });
}

$('btn-settings').onclick = () => { disegnaImpostazioni(); mostra('settings'); };

// ---------- avvio ----------

fetch('data/retailers.json')
  .then((r) => r.json())
  .then((d) => {
    negozi = d;
    const dl = $('retailers');
    d.forEach((n) => {
      perNome.set(normalizza(n.name), n);
      (n.aliases || []).forEach((a) => {
        if (!perNome.has(normalizza(a))) perNome.set(normalizza(a), n);
      });
      const o = document.createElement('option');
      o.value = n.name;
      dl.appendChild(o);
    });
    if (carte.length) disegnaGriglia();
  })
  .catch(() => console.warn('catalogo negozi non caricato'));

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && !$('card').classList.contains('hidden')) tieniAcceso();
});
