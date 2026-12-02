# Hot folder

La hot folder importa automaticamente i file di stampa da una cartella del server nell'archivio file di
FDM Monster, esattamente come un upload dall'interfaccia: hash, analisi, metadati e miniature.

Flusso tipico: Orca Slicer esporta il gcode in una cartella del PC → Syncthing la sincronizza con la
cartella del server → FDM Monster importa il file e lo toglie dalla cartella.

## Come funziona

- Ogni `HOT_FOLDER_POLL_INTERVAL_SECONDS` secondi la cartella viene scansionata, sottocartelle comprese.
  Si usa il polling e non i watcher del filesystem perché è affidabile con i volumi Docker e Syncthing.
- Vengono considerati solo i file `.gcode`, `.3mf` (anche `.gcode.3mf`) e `.bgcode`, senza distinzione
  tra maiuscole e minuscole.
- Vengono ignorati:
  - i file nascosti, che iniziano con `.` (compresi i temporanei di Syncthing `.syncthing.*.tmp`);
  - i temporanei di Syncthing su Windows `~syncthing~*`;
  - le cartelle nascoste (`.stfolder`, `.stversions`, ...) e le cartelle `_errori/` e `_importati/`.
- Un file viene importato solo quando è **completo**: non vuoto, con dimensione e data di modifica
  invariate per almeno `HOT_FOLDER_SETTLE_SECONDS` secondi. Se cambia, l'attesa ricomincia. L'attesa è
  in memoria: dopo un riavvio del server ricomincia da capo (nessun file viene perso).
- Nel log ogni file compare con la sottocartella di provenienza (`<root>` se è al primo livello).

### Esito di ogni file

| Situazione | Cosa succede |
|---|---|
| Import riuscito | Il file viene cancellato dalla cartella (oppure spostato in `_importati/`, vedi `HOT_FOLDER_AFTER_IMPORT`). |
| In archivio esiste già un file con **stesso nome e stesso contenuto** (hash) | Non è un errore: il file viene tolto dalla cartella come dopo un import, nel log compare "Already present" con l'ID del file già in archivio. |
| In archivio esiste già un file con **stesso nome ma contenuto diverso** | Errore: il file va in `_errori/`. |
| Import fallito (file non valido, errore di analisi, ...) | Il file va in `_errori/`. |

Il nome in archivio è solo il nome del file, senza la sottocartella: due file con lo stesso nome in
sottocartelle diverse sono quindi considerati lo stesso nome.

### Cartella `_errori/`

I file falliti vengono spostati in `_errori/<sottocartella>/`, con accanto un file `<nome file>.txt` che
riporta file, sottocartella, data e motivo dell'errore. Se in `_errori/` esiste già un file con lo stesso
nome, al nuovo viene aggiunto un suffisso con data e ora (`pezzo__20261202-102155.gcode`).

Per riprovare un import basta correggere il problema (es. rinominare il file o cancellare quello in
archivio) e rimettere il file nella hot folder. Il `.txt` si può cancellare.

Un file fallito non viene mai riprovato all'infinito: se non si riesce nemmeno a spostarlo in `_errori/`
(es. problemi di permessi), viene ignorato finché non cambia, e il motivo è scritto nel log.

## Variabili d'ambiente

| Variabile | Default | Descrizione |
|---|---|---|
| `HOT_FOLDER_ENABLED` | `false` | `true` per attivare la hot folder. |
| `HOT_FOLDER_PATH` | — | Percorso della cartella **dentro il container** (es. `/app/hotfolder`). Obbligatorio se attiva: se manca, la hot folder non parte e lo segnala nel log. |
| `HOT_FOLDER_POLL_INTERVAL_SECONDS` | `10` | Secondi tra due scansioni. Deve essere maggiore di 0. |
| `HOT_FOLDER_SETTLE_SECONDS` | `15` | Secondi in cui dimensione e data di modifica devono restare invariate prima dell'import. `0` = importa appena visto. |
| `HOT_FOLDER_AFTER_IMPORT` | `delete` | `delete` cancella il file dopo l'import, `move` lo sposta in `_importati/<sottocartella>/`. |

Un valore non valido viene sostituito dal default, con un avviso nel log. All'avvio il log riporta la
configurazione in uso oppure "Hot folder disabled".

## Docker Compose

Aggiungere al servizio `fdm-monster` un volume con la cartella sincronizzata da Syncthing e le variabili:

```yaml
services:
  fdm-monster:
    # ...
    environment:
      - MEDIA_PATH=/app/media
      - DATABASE_PATH=/app/database
      - HOT_FOLDER_ENABLED=true
      - HOT_FOLDER_PATH=/app/hotfolder
      # Opzionali, questi sono i default
      - HOT_FOLDER_POLL_INTERVAL_SECONDS=10
      - HOT_FOLDER_SETTLE_SECONDS=15
      - HOT_FOLDER_AFTER_IMPORT=delete
    volumes:
      - fdmm-media:/app/media
      - fdmm-database:/app/database
      # Cartella del server sincronizzata da Syncthing
      - /srv/syncthing/fdm-hotfolder:/app/hotfolder
```

Il percorso a sinistra (`/srv/syncthing/fdm-hotfolder`) è quello sul server Linux, va adattato.

## Note su Syncthing

- Con la cartella in modalità **Send & Receive**, quando FDM Monster cancella o sposta un file la modifica
  viene propagata al PC: il gcode esportato sparisce dalla cartella del PC una volta importato, e i file
  falliti compaiono sul PC in `_errori/` con il loro `.txt`.
- Syncthing scrive i file in un temporaneo nascosto e li rinomina solo a trasferimento finito; il tempo di
  assestamento protegge comunque anche da altri programmi che scrivono il file a pezzi.
- **Permessi:** il container di FDM Monster gira come root, quindi le cartelle `_errori/` e `_importati/`
  e i `.txt` vengono creati con proprietario root. Se Syncthing sul server gira con un altro utente
  (tipicamente UID 1000), può non riuscire a cancellarli quando li cancelli dal PC e segnalerà un errore
  di sincronizzazione. Soluzioni possibili:
  - sistemare il proprietario quando serve: `chown -R 1000:1000 /srv/syncthing/fdm-hotfolder`;
  - oppure far girare il container con lo stesso utente di Syncthing (`user: "1000:1000"` nel servizio),
    verificando che quell'utente possa scrivere anche nei volumi `media` e `database`.
- Conviene verificare il primo import guardando il log del container:
  `docker logs -f fdm-monster | grep HotFolderTask`.
