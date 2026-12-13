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
//
// Le librerie stanno in vendor/, non su un CDN: la pagina deve aprirsi e
// funzionare anche senza rete, con le carte gia' viste.
import { initializeApp } from './vendor/firebase-app.js';
import {
  getAuth, GoogleAuthProvider, signInWithPopup, onAuthStateChanged, signOut
} from './vendor/firebase-auth.js';
import {
  initializeFirestore, persistentLocalCache, persistentSingleTabManager,
  doc, getDoc, setDoc, collection, onSnapshot
} from './vendor/firebase-firestore.js';
import { firebaseConfig } from './firebase-config.js';

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = initializeFirestore(app, {
  localCache: persistentLocalCache({ tabManager: persistentSingleTabManager({}) })
});

const VERSIONE = 'Tessero web 1.0';

const $ = (id) => document.getElementById(id);

// Stessi testi dell'app: lib/core/l10n/strings.dart.
const T = {
  searchHint: 'Cerca negozio, etichetta o numero',
  cardsCount: 'carte', oneCard: 'carta',
  emptyTitle: 'Il portafoglio è pronto.',
  emptyBody: 'Aggiungi la prima tessera: inquadri il codice a barre e il resto lo faccio io.',
  noResultsTitle: 'Nessuna carta trovata',
  noResultsBody: 'Prova con un altro nome, etichetta o numero.',
  layoutTitle: 'Come vedere le carte',
  layoutList: 'Elenco', layoutTwo: 'Due per riga', layoutThree: 'Tre per riga',
  sortTitle: 'Ordina le carte',
  sortRecent: 'Usate di recente', sortName: 'Nome del negozio', sortAdded: 'Aggiunte di recente',
  themeLabel: 'Tema',
  themeSystem: 'Come il telefono', themeLight: 'Chiaro', themeDark: 'Scuro',
  accentLabel: "Colore dell'app", accentAuto: 'Blu Tessero', accentCustom: 'Personalizzato',
  shareInviteBody: 'Chi accetta vede le stesse carte dal suo telefono, con il suo account. Se aggiunge o toglie una carta, la vedi anche tu.',
  newCard: 'Nuova carta', editCard: 'Modifica carta',
  errName: 'Scrivi il nome del negozio.',
  errCodeEmpty: 'Inserisci il numero della carta.',
  deleted: 'Carta eliminata'
};

// Stesso elenco di lib/domain/barcode/card_format.dart.
const FORMATS = [
  ['CODE_128', 'Code 128'], ['EAN_13', 'EAN-13 · 13 cifre'], ['EAN_8', 'EAN-8 · 8 cifre'],
  ['QR_CODE', 'QR code'], ['CODE_39', 'Code 39'], ['ITF', 'ITF · cifre pari'],
  ['UPC_A', 'UPC-A · 12 cifre'], ['UPC_E', 'UPC-E · 8 cifre'], ['CODABAR', 'Codabar']
];
const JSBARCODE = {
  CODE_128: 'CODE128', EAN_13: 'EAN13', EAN_8: 'EAN8', CODE_39: 'CODE39',
  ITF: 'ITF', UPC_A: 'UPC', UPC_E: 'UPCE', CODABAR: 'codabar'
};

// Le due tavolozze dell'app: quella delle carte (editor) e quella dell'app
// (impostazioni). Sono diverse nell'app, quindi sono diverse anche qui.
const COLORI_CARTA = ['#1565C0', '#C62828', '#2E7D32', '#EF6C00',
                      '#6A3FA0', '#00838F', '#AD1457', '#37474F'];
const COLORI_APP = ['#3B7BFF', '#35CE8D', '#EF6C00',
                    '#C62828', '#6A3FA0', '#00838F'];

const ICO = {
  list: '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><rect x="3" y="5" width="18" height="3" rx="1.5"/><rect x="3" y="10.5" width="18" height="3" rx="1.5"/><rect x="3" y="16" width="18" height="3" rx="1.5"/></svg>',
  two: '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><rect x="3" y="3" width="8" height="8" rx="2"/><rect x="13" y="3" width="8" height="8" rx="2"/><rect x="3" y="13" width="8" height="8" rx="2"/><rect x="13" y="13" width="8" height="8" rx="2"/></svg>',
  three: '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><rect x="3" y="3" width="5" height="5" rx="1.4"/><rect x="9.5" y="3" width="5" height="5" rx="1.4"/><rect x="16" y="3" width="5" height="5" rx="1.4"/><rect x="3" y="9.5" width="5" height="5" rx="1.4"/><rect x="9.5" y="9.5" width="5" height="5" rx="1.4"/><rect x="16" y="9.5" width="5" height="5" rx="1.4"/><rect x="3" y="16" width="5" height="5" rx="1.4"/><rect x="9.5" y="16" width="5" height="5" rx="1.4"/><rect x="16" y="16" width="5" height="5" rx="1.4"/></svg>',
  sort: '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M7 3l4 4H8v9H6V7H3l4-4zm10 18l-4-4h3V8h2v9h3l-4 4z"/></svg>'
};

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
let perNome = new Map();
let stopAscolto = null;
let filtroTag = null;
let apertaId = null;
let coloreScelto = null;
let wakeLock = null;
let ultimoAllineamento = null;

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
  : '#' + (n & 0xFFFFFF).toString(16).padStart(6, '0').toUpperCase();
const hexToInt = (h) => h ? (0xFF000000 | parseInt(h.slice(1), 16)) >>> 0 : null;

// Testo scuro su fondo chiaro e viceversa.
function suDiChe(hex) {
  const n = parseInt(hex.slice(1), 16);
  const l = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return l > 0.62 ? '#0E1421' : '#FFFFFF';
}

const esc = (s) => (s || '').replace(/[&<>"]/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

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

// ---------- foglio di scelta ----------
//
// L'equivalente del bottom sheet dell'app: un titolo e un elenco di voci,
// quella in uso gia' segnata. Si sceglie e si chiude, senza "conferma".
function foglio(titolo, voci, attuale, scelto) {
  $('sheet-title').textContent = titolo;
  const body = $('sheet-body');
  body.innerHTML = '';
  voci.forEach((v) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'sheet-row' + (v.v === attuale ? ' on' : '');
    b.innerHTML = `<span class="sheet-ico">${v.icon || ''}</span>
      <span class="sheet-label">${esc(v.label)}</span>
      <span class="sheet-tick">${v.v === attuale ? '&#10003;' : ''}</span>`;
    b.onclick = () => { chiudiFoglio(); scelto(v.v); };
    body.appendChild(b);
  });
  $('sheet').classList.remove('hidden');
}

function chiudiFoglio() { $('sheet').classList.add('hidden'); }

$('sheet').addEventListener('click', (e) => {
  if (e.target.id === 'sheet') chiudiFoglio();
});

// ---------- accesso ----------

// Solo finestra a comparsa, mai il passaggio su pagina intera.
//
// Il passaggio su pagina intera (signInWithRedirect) torna indietro passando
// da tessero-12824.firebaseapp.com, che e' un dominio diverso dal nostro:
// Safari tiene separata la memoria dei due domini e l'accesso si perde per
// strada, con la pagina bianca "missing initial state". Qui non si puo'
// aggiustare, quindi non si usa.
//
// La finestra a comparsa va aperta nell'istante del tocco: ogni attesa prima
// la fa scambiare per una finestra non voluta e Safari la blocca. Per questo
// Firebase viene svegliato all'avvio, e il gestore del tocco non aspetta nulla.
auth.authStateReady().catch(() => {});

const SPIEGA_ACCESSO = {
  'auth/popup-blocked':
    'Safari ha bloccato la finestra dell\'accesso. Tocca di nuovo "Accedi con Google": se non si apre, apri questo indirizzo in Safari invece che dall\'icona sulla schermata Home.',
  'auth/popup-closed-by-user':
    'Hai chiuso la finestra prima di finire. Tocca di nuovo "Accedi con Google".',
  'auth/cancelled-popup-request':
    'Hai toccato due volte: riprova con un tocco solo.',
  'auth/network-request-failed':
    'Per il primo accesso serve la rete. Dopo, le carte si vedono anche senza.',
  'auth/unauthorized-domain':
    'Questo indirizzo non e\' ancora autorizzato per l\'accesso. Scrivimelo e lo sistemo.',
  'auth/operation-not-supported-in-this-environment':
    'Questo browser non apre la finestra dell\'accesso. Prova con Safari.'
};

$('btn-login').addEventListener('click', () => {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  $('login-note').textContent = 'Apro la finestra di Google...';
  signInWithPopup(auth, provider).catch((e) => {
    $('login-note').textContent =
      SPIEGA_ACCESSO[e.code] || ('Accesso non riuscito: ' + (e.code || e.message));
  });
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
      if (!snap.metadata.fromCache) ultimoAllineamento = Date.now();
      ordina();
      disegnaTag();
      disegnaGriglia();
      aggiornaStatoSync();
      if (apertaId && !$('card').classList.contains('hidden')) {
        if (carte.find((c) => c.id === apertaId)) apriCarta(apertaId);
      }
    },
    (e) => avviso('Non riesco a leggere le carte: ' + (e.code || e.message))
  );
}

// Stesso testo di S.syncState.
function testoSync() {
  if (!ultimoAllineamento) return 'Nessun allineamento ancora.';
  const ore = Math.floor((Date.now() - ultimoAllineamento) / 3600000);
  const quando = ore < 1 ? 'poco fa' : (ore < 24 ? ore + ' ore fa' : Math.floor(ore / 24) + ' giorni fa');
  return carte.length + ' carte allineate, l\'ultima volta ' + quando + '.';
}

function aggiornaStatoSync() {
  const s = testoSync();
  $('sync-state').textContent = s;
  if ($('row-sync-sub')) $('row-sync-sub').textContent = s;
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

// "3 carte", oppure "2 di 7 carte" mentre si cerca o si filtra: come l'app.
function etichettaConteggio(viste) {
  const parola = carte.length === 1 ? T.oneCard : T.cardsCount;
  const sta = $('search').value.trim() !== '' || filtroTag !== null;
  return sta ? `${viste} di ${carte.length} ${parola}` : `${carte.length} ${parola}`;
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

  $('count').textContent = etichettaConteggio(viste.length);
  $('btn-layout').innerHTML = ICO[pref.layout] || ICO.two;
  const sb = $('btn-sort');
  sb.innerHTML = ICO.sort + '<span>' + esc(etichettaOrdine()) + '</span>';
  sb.classList.toggle('hidden', carte.length <= 1);

  const g = $('grid');
  g.className = 'grid l-' + pref.layout;
  g.innerHTML = '';

  const vuoto = $('empty');
  if (!viste.length) {
    const cerca = $('search').value.trim() !== '' || filtroTag !== null;
    vuoto.innerHTML = cerca
      ? `<strong>${T.noResultsTitle}</strong><br>${T.noResultsBody}`
      : `<strong>${T.emptyTitle}</strong><br>${T.emptyBody}`;
    vuoto.classList.remove('hidden');
  } else {
    vuoto.classList.add('hidden');
  }

  viste.forEach((c) => {
    const sfondo = coloreDi(c);
    const testo = suDiChe(sfondo);
    const n = negozioDi(c.name);
    const t = document.createElement('button');
    t.className = 'tile';
    t.style.background = sfondo;
    t.style.color = testo;
    const logo = (n && n.logo)
      ? `<img class="logo" alt="" src="logos/${esc(n.logo.split('/').pop())}">` : '';
    const pill = (c.tag || '').trim()
      ? `<span class="pill">${esc(c.tag)}</span>` : '';
    t.innerHTML = `${logo}<div class="tname">${esc(c.name)}</div>
      <div class="tcode">${esc(c.code)}</div>${pill}`;
    t.onclick = () => apriCarta(c.id);
    g.appendChild(t);
  });
}

function etichettaOrdine() {
  return { recent: T.sortRecent, name: T.sortName, added: T.sortAdded }[pref.sort] || T.sortName;
}

$('search').addEventListener('input', disegnaGriglia);

$('btn-layout').onclick = () => foglio(T.layoutTitle, [
  { v: 'list', label: T.layoutList, icon: ICO.list },
  { v: 'two', label: T.layoutTwo, icon: ICO.two },
  { v: 'three', label: T.layoutThree, icon: ICO.three }
], pref.layout, (v) => {
  pref.layout = v; scriviLocale(CHIAVE_PREF, pref); disegnaGriglia();
});

$('btn-sort').onclick = () => foglio(T.sortTitle, [
  { v: 'recent', label: T.sortRecent },
  { v: 'name', label: T.sortName },
  { v: 'added', label: T.sortAdded }
], pref.sort, (v) => {
  pref.sort = v; scriviLocale(CHIAVE_PREF, pref); ordina(); disegnaGriglia();
});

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
  $('editor-title').textContent = card ? T.editCard : T.newCard;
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
      avviso(T.deleted);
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
  COLORI_CARTA.forEach((hex) => {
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
  const fermati = (t) => { err.textContent = t; err.classList.remove('hidden'); };
  if (!nome) return fermati(T.errName);
  if (!codice) return fermati(T.errCodeEmpty);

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
    fermati('Non riesco a salvare: ' + (e.code || e.message));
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
// dispositivo. La libreria sta in vendor/ e si carica solo quando si apre la
// fotocamera, cosi' chi non la usa non se la porta dietro all'avvio - ma, una
// volta in cache, funziona anche senza rete.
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
    if (!zxing) zxing = await import('./vendor/zxing.js');
  } catch (e) {
    msg.textContent = 'Non riesco a caricare il lettore. Scrivi il numero a mano.';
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
        avviso('Codice letto. Controlla il negozio e salva.');
      }
    );
    msg.textContent = 'Tieni il codice dentro il riquadro: lo leggo da solo.';
    preparaTorcia();
  } catch (e) {
    const c = e && (e.name || e.code);
    if (c === 'NotAllowedError' || c === 'SecurityError') {
      msg.textContent = 'Per leggere i codici serve il permesso della fotocamera. Puoi darlo dalle impostazioni del telefono, oppure scrivere il numero a mano.';
    } else if (c === 'NotFoundError' || c === 'OverconstrainedError') {
      msg.textContent = 'Nessuna fotocamera disponibile su questo dispositivo. Scrivi il numero a mano.';
    } else {
      msg.textContent = 'Non riesco ad accendere la fotocamera. Chiudi le altre app che la usano e riprova.';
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
    mostra('wallet');
  };
});

// ---------- impostazioni ----------

function disegnaImpostazioni() {
  $('row-theme-sub').textContent =
    { system: T.themeSystem, light: T.themeLight, dark: T.themeDark }[pref.theme];
  $('row-accent-sub').textContent = pref.accent ? T.accentCustom : T.accentAuto;
  $('row-share-sub').textContent = T.shareInviteBody;
  $('row-version').textContent = VERSIONE;
  aggiornaStatoSync();
}

$('row-theme').onclick = () => foglio(T.themeLabel, [
  { v: 'system', label: T.themeSystem },
  { v: 'light', label: T.themeLight },
  { v: 'dark', label: T.themeDark }
], pref.theme, (v) => {
  pref.theme = v; scriviLocale(CHIAVE_PREF, pref); applicaTema(); disegnaImpostazioni();
});

$('row-accent').onclick = () => {
  $('sheet-title').textContent = T.accentLabel;
  const body = $('sheet-body');
  body.innerHTML = '';
  const box = document.createElement('div');
  box.className = 'colors';
  const auto = document.createElement('button');
  auto.type = 'button';
  auto.className = 'auto' + (pref.accent ? '' : ' on');
  auto.textContent = 'auto';
  auto.title = T.accentAuto;
  auto.onclick = () => scegliAccento(null);
  box.appendChild(auto);
  COLORI_APP.forEach((hex) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.style.background = hex;
    b.className = pref.accent === hex ? 'on' : '';
    b.onclick = () => scegliAccento(hex);
    box.appendChild(b);
  });
  body.appendChild(box);
  $('sheet').classList.remove('hidden');
};

function scegliAccento(hex) {
  pref.accent = hex;
  scriviLocale(CHIAVE_PREF, pref);
  applicaTema();
  chiudiFoglio();
  disegnaImpostazioni();
}

$('btn-settings').onclick = () => { disegnaImpostazioni(); mostra('settings'); };

// ---------- avvio ----------

$('search').placeholder = T.searchHint;

fetch('data/retailers.json')
  .then((r) => r.json())
  .then((d) => {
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
