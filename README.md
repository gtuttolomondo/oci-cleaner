# OCI Compartment Cleaner

Script Python per individuare e cancellare, in modalita best-effort, le risorse presenti in uno specifico compartment Oracle Cloud Infrastructure (OCI).

Il progetto nasce per semplificare la pulizia di ambienti di test, sandbox o demo. OCI non espone una singola API universale per cancellare "tutto" da un compartment: per questo lo script usa Resource Search per scoprire le risorse e poi invoca le API di cancellazione dei singoli servizi supportati.

## File del progetto

- `oci_compartment_cleaner.py`: script principale.
- `oci_cleaner_web.py`: console web locale per inventory, ricerca e cleaning.
- `web/`: frontend statico della console.
- `requirements.txt`: dipendenza Python necessaria, cioe il pacchetto ufficiale `oci`.

## Funzionalita principali

- Esegue un inventario delle risorse tramite OCI Resource Search.
- Lavora in dry-run per default, senza cancellare nulla.
- Richiede una conferma esplicita per eseguire cancellazioni reali.
- Supporta piu passate di cancellazione per gestire dipendenze e delete asincrone.
- Puo includere i child compartments accessibili.
- Puo svuotare i bucket Object Storage prima di eliminarli.
- Riporta le risorse non supportate, cosi possono essere eliminate manualmente o aggiunte allo script.
- Include una console web locale con inventario, ricerca, export e log live dei job.

## Prerequisiti

- Python 3.10 o superiore.
- Accesso OCI configurato con uno dei metodi supportati:
  - API key tramite file `~/.oci/config`;
  - instance principal;
  - resource principal.
- Permessi OCI sufficienti per cercare e cancellare le risorse nel compartment target.

Installa la dipendenza:

```bash
python3 -m pip install -r requirements.txt
```

## Interfaccia web locale

Avvia la console:

```bash
python3 oci_cleaner_web.py --host 127.0.0.1 --port 5001
```

Poi apri:

```text
http://127.0.0.1:5001
```

La console espone:

- inventario delle risorse del compartment, con riepilogo supportate/unsupported e stati;
- filtri locali per nome, tipo, stato, OCID e supporto delete;
- query OCI Resource Search strutturate per ricerche avanzate;
- export JSON/CSV dell'inventario corrente;
- avvio job dry-run o execute con log in polling;
- controlli per child compartments, auth method, region, passate, wait e purge bucket.

La console gira in locale. Per default il bind e su `127.0.0.1`; evita host pubblici se non hai un motivo operativo chiaro.

## Uso consigliato

### 1. Eseguire sempre prima un dry-run

Il dry-run mostra l'inventario delle risorse attive e indica quali tipi sono supportati dallo script.

```bash
python3 oci_compartment_cleaner.py \
  --compartment-id ocid1.compartment.oc1..example
```

Nessuna risorsa viene cancellata senza `--execute`.

### 2. Eseguire la cancellazione reale

Per cancellare davvero, devi passare sia `--execute` sia `--confirm` con lo stesso OCID del compartment.

```bash
python3 oci_compartment_cleaner.py \
  --compartment-id ocid1.compartment.oc1..example \
  --execute \
  --confirm ocid1.compartment.oc1..example
```

Questa doppia conferma serve a ridurre il rischio di cancellazioni accidentali.

### 3. Includere i compartment figli

```bash
python3 oci_compartment_cleaner.py \
  --compartment-id ocid1.compartment.oc1..example \
  --include-child-compartments
```

Con `--execute`, lo script prova a pulire anche i child compartments accessibili.

## Opzioni utili

| Opzione | Descrizione |
| --- | --- |
| `--compartment-id` | OCID del compartment da pulire. Obbligatorio. |
| `--execute` | Abilita le cancellazioni reali. Senza questa opzione lo script fa solo dry-run. |
| `--confirm` | Deve essere uguale al compartment OCID quando usi `--execute`. |
| `--profile` | Profilo del file OCI config da usare. Default: `DEFAULT`. |
| `--config-file` | Percorso del file config OCI. Default: `~/.oci/config`. |
| `--region` | Override della region OCI. |
| `--auth` | Metodo di autenticazione: `api-key`, `instance-principal`, `resource-principal`. |
| `--include-child-compartments` | Include i child compartments accessibili. |
| `--max-passes` | Numero massimo di passate discover/delete. Default: `5`. |
| `--wait-seconds` | Attesa tra una passata e la successiva. Default: `20`. |
| `--no-purge-bucket-contents` | Non svuota i bucket Object Storage prima della cancellazione. |
| `-v`, `--verbose` | Log piu dettagliato. |

## Autenticazione

### API key

Usa il file OCI config locale:

```bash
python3 oci_compartment_cleaner.py \
  --compartment-id ocid1.compartment.oc1..example \
  --profile DEFAULT
```

### Instance principal

Da una compute instance OCI con dynamic group e policy corrette:

```bash
python3 oci_compartment_cleaner.py \
  --auth instance-principal \
  --compartment-id ocid1.compartment.oc1..example
```

### Resource principal

Da un servizio OCI che espone resource principal:

```bash
python3 oci_compartment_cleaner.py \
  --auth resource-principal \
  --region eu-frankfurt-1 \
  --compartment-id ocid1.compartment.oc1..example
```

## Risorse supportate

Lo script include handler per molte risorse comuni, tra cui:

- Compute instances, attachments, custom images.
- Block volumes, boot volumes, backup e volume groups.
- VCN, subnet, route tables, security lists, gateways, DRG, NSG, IP pubblici e privati.
- Load balancer e network load balancer.
- OKE clusters e node pools.
- Autonomous Database, DB systems e backup database.
- Data Safe discovery jobs, masking report, masking policy health report, masking policies, sensitive data models e library masking formats.
- Functions, applications, API Gateway e deployments.
- DNS zones.
- Notifications topics.
- Streaming streams e stream pools.
- File Storage exports, mount targets, file systems e snapshots.
- Object Storage buckets, con purge dei contenuti abilitato per default.

Le risorse non supportate vengono mostrate nei log come `unsupported`. In quel caso puoi cancellarle manualmente o estendere la registry degli handler nello script.

## Exit code

- `0`: dry-run completato o pulizia terminata senza risorse attive supportate rimanenti.
- `2`: restano risorse non supportate o risorse ancora bloccate dopo i retry.
- Altro valore: errore di validazione o eccezione non gestita.

## Avvertenze

Questo script cancella risorse OCI. Usalo prima in dry-run e controlla con attenzione l'inventario.

Alcune cancellazioni OCI sono asincrone o dipendono da altre risorse. Per questo lo script esegue piu passate, ma potrebbe comunque essere necessario rilanciarlo dopo qualche minuto o rimuovere manualmente risorse con vincoli particolari.
