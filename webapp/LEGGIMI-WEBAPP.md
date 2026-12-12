# Tessero web (per iPhone e per qualsiasi browser)

Pagina che si collega allo **stesso account Google e allo stesso database**
dell'app Android. Tre dispositivi, stesso portafoglio, stesso potere di
modifica: quello che cambi qui compare sul telefono e viceversa.

Non serve l'App Store, non serve l'abbonamento Apple da 99 $ l'anno e non
viene pubblicato nessun dato personale.

## Cosa fa

- Accesso con Google (lo stesso account del telefono)
- Tutte le carte, con i colori e i loghi del catalogo
- Codice a barre grande alla cassa, nei nove formati dell'app
- Aggiungere, modificare ed eliminare carte, note, etichette, colori
- Ricerca e filtro per etichetta
- Si aggiunge alla schermata Home e funziona anche senza rete

## Cosa non puo' fare, e non e' aggirabile

- Avviso di vicinanza al negozio: serve la posizione in background, che una
  pagina web non ha
- Widget sulla schermata Home
- Lettura del codice con la fotocamera
- Luminosita' automatica (lo schermo pero' non si spegne mentre mostri il codice)

Niente di tutto questo tocca l'app Android: la webapp legge e scrive soltanto.

## Come si mette online

1. **Registra l'app web su Firebase.** Console Firebase, progetto
   `tessero-12824` > Impostazioni progetto > Le tue app > icona `</>` (Web).
   Nome: `Tessero web`. NON attivare Firebase Hosting in quella schermata.
   Alla fine mostra un blocco `firebaseConfig`: copia `apiKey` e `appId`
   dentro `firebase-config.js`, al posto di `DA_COMPILARE`.

2. **Pubblica i file.** Nel deposito GitHub `chimeraprinting/tessero`,
   Add file > Upload files, e trascina dentro **tutta la cartella `webapp`**.
   L'indirizzo diventa `https://chimeraprinting.github.io/tessero/webapp/`.

3. **Autorizza il dominio.** Console Firebase > Authentication > Settings >
   Domini autorizzati > Aggiungi dominio: `chimeraprinting.github.io`.
   Senza questo passaggio l'accesso con Google viene rifiutato.

Poi, su iPhone: apri l'indirizzo in Safari, pulsante Condividi, "Aggiungi a
schermata Home". Da li' si comporta come un'app.

## Struttura dei dati

La stessa dell'app Android, nessuna differenza:

    users/{uid}                        -> { walletId }
    wallets/{walletId}/cards/{cardId}  -> { name, code, format, tag, note,
                                            customColor, createdAt, updatedAt, deleted }

Chi vince fra due modifiche lo decide `updatedAt`, l'ultima ha ragione. Le
cancellazioni restano come lapidi (`deleted: true`), altrimenti la carta
tornerebbe giu' al primo allineamento dell'altro telefono.

Le regole di sicurezza non vanno toccate: `firestore.rules` permette gia' a
chiunque sia ammesso al portafoglio di leggere e scrivere le carte.
