# FDM Monster — fork Matereum

## Cosa è
Fork personale di FDM Monster (@fdm-monster/server, base 2.1.1): backend
TypeScript per gestire una print farm 3D. Express + awilix (DI) + TypeORM
(SQLite) + vitest. Il frontend è la dipendenza npm @fdm-monster/client-next:
NON è in questo repo e non va modificato.

## Ambiente reale
- Gira in Docker su un server Linux in LAN (192.168.50.10), porta 4000.
- Stampanti: 3x Ideaformer IR3 V2 e 1x Orangestorm Giga (Klipper/Moonraker),
  3x Bambu Lab.
- Accesso da remoto via Cloudflare Tunnel: limite 100 MB per richiesta,
  quindi i gcode grandi non si possono caricare da fuori via HTTP.

## Obiettivi della fork (in ordine)
1. Hot folder: import automatico dei gcode da una cartella sul server
   (sincronizzata con il PC tramite Syncthing).
2. Commesse: Commessa → Articoli con quantità → PrintJob generati in automatico,
   con dispatcher che li assegna alle stampanti libere compatibili (via tag).
3. Fix Moonraker: needsReopen() hardcoded a false (i socket chiusi non si
   riaprono più), onError() che non cancella this.socket, Math.min che
   limita a 3s i timeout RPC in websocket-rpc-extended.adapter.ts.

## Regole di lavoro — IMPORTANTI
- Faccio merge di upstream regolarmente: le modifiche devono essere il più
  possibile ADDITIVE (file nuovi). Tocca i file esistenti di upstream solo
  quando è indispensabile, con diff minimi, e dimmelo esplicitamente.
- Un branch per funzione, commit piccoli e con messaggi chiari.
- Segui le convenzioni esistenti: registrazione in src/container.ts e
  src/container.tokens.ts, task periodici in src/tasks.ts con registerTask,
  entità in src/entities/index.ts, migration TypeORM in src/migrations.
- Prima di modificare codice, spiegami il piano e aspetta il mio ok.
- Alla fine di ogni fase: `yarn tsc` e `yarn test` devono passare.
- Codice e commenti in inglese; con me parla in italiano.