# OCI Cleaner Console - Documentazione progetto

## Scopo del progetto

OCI Cleaner Console e' una utility locale per analizzare e pulire risorse Oracle Cloud Infrastructure presenti in un compartment.

Il progetto usa OCI Resource Search per scoprire le risorse visibili e, quando richiesto, invoca le API OCI specifiche per cancellare i tipi supportati. La cancellazione e' best-effort: alcune risorse possono richiedere piu passate, tempi di attesa o interventi manuali se hanno dipendenze ancora attive.

Il progetto offre due modalita d'uso:

- console web locale, consigliata per uso interattivo;
- script CLI, utile per dry-run o automazioni controllate.

## Struttura del progetto

| File o cartella | Descrizione |
| --- | --- |
| `oci_cleaner_web.py` | Server web locale stdlib Python, API HTTP e gestione job. |
| `oci_compartment_cleaner.py` | Motore principale di discovery, inventory e delete OCI. |
| `web/index.html` | Struttura della console web. |
| `web/app.js` | Logica frontend: config, scan, filtri, delete plan, job log. |
| `web/styles.css` | Stili della console. |
| `web/favicon.svg` | Favicon dell'app. |
| `requirements.txt` | Dipendenze Python. |
| `README.md` | Riepilogo rapido del progetto. |

## Prerequisiti

- Python 3.10 o superiore.
- Accesso a una tenancy OCI.
- File OCI config valido, di solito `~/.oci/config`, oppure auth via instance principal/resource principal.
- Permessi IAM sufficienti per:
  - usare Resource Search;
  - leggere compartments e region subscriptions;
  - leggere le risorse target;
  - cancellare le risorse supportate se si usa Execute delete.

Dipendenza principale:

```bash
oci>=2.126.0
```

## Installazione

Entra nella cartella del progetto:

```bash
cd /Users/giovannituttolomondo/Documents/OCI_Cleaner
```

Crea un virtual environment:

```bash
python3 -m venv .venv
```

Attivalo:

```bash
source .venv/bin/activate
```

Installa le dipendenze:

```bash
python3 -m pip install -r requirements.txt
```

Verifica che il modulo OCI sia disponibile:

```bash
python3 -c "import oci; print(oci.__version__)"
```

## Configurazione OCI

### API key

Il caso piu comune usa il file OCI config:

```text
~/.oci/config
```

Esempio di profilo:

```ini
[DEFAULT]
user=ocid1.user.oc1...
fingerprint=...
tenancy=ocid1.tenancy.oc1...
region=eu-frankfurt-1
key_file=/Users/utente/.oci/oci_api_key.pem
```

La console web puo leggere il config di default e permette anche di selezionare un file con il pulsante Browse.

### Instance principal

Usa questa modalita da una Compute OCI autorizzata tramite dynamic group e policy IAM:

```bash
python3 oci_compartment_cleaner.py \
  --auth instance-principal \
  --compartment-id ocid1.compartment.oc1..example
```

### Resource principal

Usa questa modalita da un servizio OCI che espone resource principal:

```bash
python3 oci_compartment_cleaner.py \
  --auth resource-principal \
  --region eu-frankfurt-1 \
  --compartment-id ocid1.compartment.oc1..example
```

## Avvio della console web

Avvia il server locale:

```bash
.venv/bin/python oci_cleaner_web.py --host 127.0.0.1 --port 5001
```

Apri nel browser:

```text
http://127.0.0.1:5001/
```

Endpoint di health check:

```text
http://127.0.0.1:5001/api/health
```

Risposta attesa:

```json
{"status": "ok"}
```

## Uso della console web

### 1. Caricare il config

Nella sezione Connessione:

1. scegli il metodo Auth;
2. seleziona o verifica il file config;
3. scegli il profilo;
4. seleziona la region dal menu a tendina;
5. verifica il Root tenancy OCID.

Il menu Region viene popolato usando le region subscriptions della tenancy.

### 2. Caricare i compartments

Premi `Carica compartments`.

La console legge i compartments accessibili partendo dal root tenancy e li mostra nel menu Compartment.

### 3. Scegliere il compartment

Puoi selezionare un compartment dal menu oppure inserire direttamente l'OCID.

Se abiliti `Child compartments`, lo scan include anche i child compartments accessibili.

### 4. Eseguire lo scan

Premi `Scan risorse`.

La console mostra:

- metriche generali: totale, attive, supportate, unsupported, terminali;
- tipi di risorsa raggruppati per servizio;
- tabella delle risorse;
- dettaglio risorsa cliccando una riga;
- query OCI usata;
- job log nella sezione centrale sotto la tabella.

### 5. Usare i counter per servizio

I counter sono raggruppati per aree come:

- Network;
- Compute;
- Storage;
- Database;
- Security;
- Identity;
- Containers;
- Apps & Dev;
- Observability;
- DNS;
- Governance;
- Altro.

Ogni gruppo parte collassato di default.

Azioni disponibili:

- click su `+` o `-`: espande o collassa il singolo gruppo;
- click su `Espandi gruppi` o `Comprimi gruppi`: agisce su tutti i gruppi;
- click sul nome del servizio: filtra la tabella per quella categoria;
- click su un tipo specifico: filtra la tabella per quel solo tipo;
- click su `Tutti i servizi`: resetta il filtro categoria/tipo.

### 6. Filtrare e ispezionare le risorse

La tabella supporta:

- ordinamento per colonne;
- ricerca generale;
- filtro per tipo, nome, OCID, stato e compartment;
- filtro supportate/unsupported;
- filtro attive/terminali;
- pannello dettaglio cliccando una riga;
- badge per supported, unsupported, terminal e selected.

### 7. Generare e verificare il Delete plan

Dopo lo scan viene generato un Delete plan.

Il piano mostra:

- quali risorse verranno cancellate;
- ordine di cancellazione;
- motivazione;
- dipendenze note;
- risorse saltate perche unsupported o terminali.

Puoi usare due modalita:

- `Tutto`: tutte le risorse supportate e attive del compartment;
- `Selezionate`: solo le risorse selezionate in tabella.

Quando selezioni una risorsa, il piano passa automaticamente in modalita `selezionate`. Quando deselezioni tutto, torna a `tutto`.

### 8. Cancellare risorse

La cancellazione reale richiede sempre:

1. uno scan valido;
2. Delete plan coerente;
3. `Enable execute delete` abilitato;
4. `Confirm OCID` uguale al Compartment OCID;
5. conferma finale del browser.

Puoi cancellare:

- tutte le risorse supportate del compartment;
- solo le risorse selezionate.

Durante il job, il piano diventa una checklist live:

- risorsa in attesa;
- risorsa in corso;
- risorsa cancellata con spunta verde;
- errore o skip quando applicabile.

## Uso da CLI

### Dry-run

Il dry-run non cancella nulla:

```bash
.venv/bin/python oci_compartment_cleaner.py \
  --compartment-id ocid1.compartment.oc1..example
```

### Execute delete

Per cancellare davvero:

```bash
.venv/bin/python oci_compartment_cleaner.py \
  --compartment-id ocid1.compartment.oc1..example \
  --execute \
  --confirm ocid1.compartment.oc1..example
```

### Specificare profilo e config

```bash
.venv/bin/python oci_compartment_cleaner.py \
  --config-file ~/.oci/config \
  --profile DEFAULT \
  --region eu-frankfurt-1 \
  --compartment-id ocid1.compartment.oc1..example
```

### Includere child compartments

```bash
.venv/bin/python oci_compartment_cleaner.py \
  --compartment-id ocid1.compartment.oc1..example \
  --include-child-compartments
```

### Opzioni utili

| Opzione | Descrizione |
| --- | --- |
| `--compartment-id` | OCID del compartment o root tenancy da analizzare/pulire. |
| `--execute` | Esegue cancellazioni reali. Senza questa opzione e' dry-run. |
| `--confirm` | Deve coincidere con `--compartment-id` quando si usa `--execute`. |
| `--config-file` | File OCI config. Default: `~/.oci/config`. |
| `--profile` | Profilo del config. Default: `DEFAULT`. |
| `--region` | Override della region. |
| `--auth` | `api-key`, `instance-principal`, `resource-principal`. |
| `--include-child-compartments` | Include i child compartments accessibili. |
| `--max-passes` | Numero massimo di passate discover/delete. |
| `--wait-seconds` | Attesa tra passate. |
| `--no-purge-bucket-contents` | Non svuota i bucket prima della delete. |
| `-v`, `--verbose` | Log piu dettagliato. |

## API locali principali

La console usa API locali esposte dal server Python.

| Endpoint | Metodo | Scopo |
| --- | --- | --- |
| `/api/health` | GET | Verifica stato app. |
| `/api/config-file/default` | GET | Legge metadata del config di default. |
| `/api/config-file` | POST | Carica un config selezionato da UI. |
| `/api/regions` | POST | Lista le region subscriptions della tenancy. |
| `/api/compartments` | POST | Lista root e child compartments accessibili. |
| `/api/inventory` | POST | Esegue inventory sul compartment. |
| `/api/search` | POST | Esegue query Resource Search strutturata. |
| `/api/clean-jobs` | POST | Avvia un job di delete/dry-run. |
| `/api/clean-jobs/<id>` | GET | Legge stato e log del job. |

## Risorse supportate

Il cleaner include handler per molte risorse comuni, tra cui:

- Compute: instances, attachments, console history, custom images.
- Storage: boot volumes, block volumes, volume backups, Object Storage buckets.
- Network: VCN, subnet, route table, security list, gateways, DRG, NSG, public/private IP.
- Load balancer e network load balancer.
- OKE: clusters e node pools.
- Database: Autonomous Database, DB systems, backups.
- Data Safe: discovery jobs, masking reports, masking policy health reports, masking policies, sensitive data models, library masking formats.
- Functions: applications e functions.
- API Gateway: gateways e deployments.
- DNS zones.
- Notifications topics.
- Streaming streams e stream pools.
- File Storage: exports, mount targets, file systems, snapshots.

Le risorse unsupported restano visibili in inventory e nel piano come saltate. Non vengono cancellate automaticamente finche non esiste un handler dedicato.

## Sicurezza operativa

Raccomandazioni:

- esegui sempre prima uno scan;
- verifica il Delete plan;
- usa `Delete selezionate` quando vuoi limitare il raggio d'azione;
- controlla che `Confirm OCID` sia esattamente il compartment previsto;
- usa `Child compartments` solo quando vuoi includere davvero le sottostrutture;
- non esporre il server su host pubblici senza protezioni;
- conserva con cura i file config e key OCI.

## Troubleshooting

### Modulo `oci` non trovato

Installa le dipendenze:

```bash
.venv/bin/python -m pip install -r requirements.txt
```

### Il config non viene letto

Verifica:

- percorso del file config;
- profilo selezionato;
- `key_file` esistente e leggibile;
- permessi del file key.

### Non vedo compartments o regioni

Controlla le policy IAM. L'utente o signer deve poter leggere tenancy, compartments e region subscriptions.

### Una risorsa e' unsupported

Significa che Resource Search la vede, ma il cleaner non ha ancora un handler di cancellazione per quel tipo.

Puoi:

- cancellarla manualmente da OCI;
- aggiungere un handler in `CompartmentCleaner._build_handlers()`;
- rieseguire scan e Delete plan.

### Delete bloccata

Verifica:

- `Enable execute delete` attivo;
- `Confirm OCID` uguale al Compartment OCID;
- Delete plan pronto;
- scan corrente riferito allo stesso compartment selezionato;
- risorsa supported e non terminale;
- per delete selezionate, almeno una riga selezionata.

## Note finali

OCI Cleaner Console e' pensato per ambienti demo, sandbox e test. Usalo con attenzione su ambienti condivisi o produttivi: lo strumento puo cancellare risorse reali quando `Execute delete` e' abilitato e la conferma e' corretta.
