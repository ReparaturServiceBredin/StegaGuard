# StegaGuard – Wachdienst-Verwaltung mit QR- und GPS-Check-in

Wachpersonal scannt am Objekt mit dem Handy einen QR-Code (Dienstbeginn, Kontrollgang, Dienstende). Bei jedem Scan wird einmalig die GPS-Position erfasst und gegen den Radius des Objekts (Geofence) geprüft. Die Verwaltung (Filialen, Objekte, Subunternehmer, Mitarbeiter, Live-Karte, Protokolle, Stundenauswertung, Exporte) läuft im Browser. Die Mitarbeiter-Ansicht lässt sich als App auf dem Homescreen installieren (PWA).

**Technik:** Node.js 22 (Express), PostgreSQL 16, Vanilla-JS-PWA ohne Build-Schritt, Leaflet/OpenStreetMap, html5-qrcode, PDFKit, Nginx mit Let's Encrypt, Docker Compose.

---

## Schnellstart: Demo nur zum Durchklicken (ohne Domain, ohne HTTPS)

Ideal, um StegaGuard erst einmal anzuschauen. Aufruf über `http://SERVER-IP`.
**Einschränkung:** QR-Scan mit der Handykamera und die GPS-Erfassung funktionieren so nicht, weil Browser das nur über HTTPS erlauben. Die App zeigt dazu einen Hinweis an. Alles andere (Live-Übersicht, Warnungen, Protokolle, Stunden, Exporte, Verwaltung, QR-Code-PDFs) kann man mit den Beispieldaten komplett ausprobieren.

```bash
curl -fsSL https://get.docker.com | sudo sh
```

```bash
sudo git clone https://github.com/ReparaturServiceBredin/StegaGuard.git /opt/stegaguard && cd /opt/stegaguard
```

```bash
sudo cp .env.example .env && sudo nano .env
```

In der `.env` setzen (`SERVER-IP` durch die IP des Servers ersetzen):

```
APP_DOMAIN=SERVER-IP
POSTGRES_PASSWORD=ein-beliebiges-langes-passwort
JWT_SECRET=beliebiger-langer-text-1
QR_SECRET=beliebiger-langer-text-2
DEMO_MODE=true
SHOW_DEMO_LOGINS=true
```

```bash
sudo docker compose -f docker-compose.yml -f docker-compose.http.yml up -d --build db app
```

Nach ca. 1–2 Minuten im Browser `http://SERVER-IP` öffnen. Die Demo-Zugänge stehen auf der Login-Seite. Port 80 muss am Server freigegeben sein.

Stoppen:

```bash
sudo docker compose -f docker-compose.yml -f docker-compose.http.yml down
```

## Ohne eigene Domain mit vollem Funktionsumfang (sslip.io)

Kamera und GPS funktionieren im Browser nur über HTTPS, und dafür braucht es einen Hostnamen. Ohne eigene Domain nutzt man den kostenlosen Dienst **sslip.io**: Er löst jeden Namen, der eine IP enthält, auf genau diese IP auf.

Beispiel: Server-IP `203.0.113.10`, dann in der `.env`:

```
APP_DOMAIN=stega.203-0-113-10.sslip.io
```

Kein DNS-Eintrag nötig. Danach weiter mit den Schritten 2–5 unten (Schritt 1 entfällt). Später lässt sich auf eine eigene Domain umstellen: `APP_DOMAIN` ändern und `./scripts/init-letsencrypt.sh` erneut ausführen. Die QR-Codes müssen dann neu gedruckt werden, weil sie die Adresse enthalten.

**Nur die Verwaltung im Browser ansehen, ganz ohne HTTPS** (Handy-Scan und GPS gehen dann *nicht*):

```bash
docker compose -f docker-compose.yml -f docker-compose.http.yml up -d --build db app
```

Aufruf: `http://SERVER-IP` (in der `.env` `APP_DOMAIN=SERVER-IP` setzen).

## Server hat schon Caddy (oder einen anderen Webserver) auf Port 80/443

Dann nicht den mitgelieferten Nginx verwenden, sondern StegaGuard hinter den vorhandenen Webserver hängen:

```bash
docker compose -f docker-compose.yml -f docker-compose.caddy.yml up -d --build db app
```

In `/etc/caddy/Caddyfile` ergänzen und danach `systemctl reload caddy` ausführen (Caddy holt das HTTPS-Zertifikat automatisch):

```
stega.DEINEDOMAIN.de {
    reverse_proxy 127.0.0.1:8080
}
```

## Installation auf einem frischen Ubuntu-Server (22.04 / 24.04)

Voraussetzungen: ein Server mit öffentlicher IP (z. B. vServer, mind. 1 GB RAM), Zugriff per SSH als root bzw. mit sudo, eine eigene Domain.

### 1. DNS-Eintrag für die Subdomain anlegen

Beim Domain-Anbieter (z. B. IONOS, Strato, All-Inkl.) einen **A-Record** anlegen:

| Typ | Name    | Wert                     |
|-----|---------|--------------------------|
| A   | `stega` | IP-Adresse des Servers   |

(Optional zusätzlich einen AAAA-Record mit der IPv6-Adresse.) Prüfen, ob er greift (kann bis zu einige Stunden dauern):

```bash
ping stega.DEINEDOMAIN.de
```

### 2. Docker installieren

```bash
sudo apt update && sudo apt install -y ca-certificates curl git
```

```bash
curl -fsSL https://get.docker.com | sudo sh
```

```bash
sudo usermod -aG docker $USER && newgrp docker
```

Firewall (falls `ufw` aktiv ist) für SSH, HTTP und HTTPS öffnen:

```bash
sudo ufw allow OpenSSH && sudo ufw allow 80/tcp && sudo ufw allow 443/tcp
```

### 3. StegaGuard herunterladen

```bash
sudo mkdir -p /opt/stegaguard && sudo chown $USER /opt/stegaguard
```

```bash
git clone https://github.com/ReparaturServiceBredin/StegaGuard.git /opt/stegaguard
```

```bash
cd /opt/stegaguard
```

### 4. Konfiguration anlegen

```bash
cp .env.example .env
```

Zufällige Geheimnisse erzeugen (je einmal ausführen und den Wert in `.env` eintragen):

```bash
openssl rand -base64 48
```

```bash
nano .env
```

Mindestens anpassen: `APP_DOMAIN`, `LETSENCRYPT_EMAIL`, `POSTGRES_PASSWORD`, `JWT_SECRET`, `QR_SECRET`.

- **Zum Vorführen (Demo):** `DEMO_MODE=true` und `SHOW_DEMO_LOGINS=true`. Dann werden Demo-Daten angelegt und die Zugänge auf der Login-Seite angezeigt.
- **Echtbetrieb:** `DEMO_MODE=false`, `SHOW_DEMO_LOGINS=false` und `ADMIN_PASSWORD` setzen (oder leer lassen, dann steht ein Einmal-Passwort im Log: `docker compose logs app`).

> ⚠️ `QR_SECRET` nach dem Ausdrucken der QR-Codes nicht mehr ändern, sonst werden alle Aushänge ungültig.

### 5. Zertifikat holen und starten

```bash
./scripts/init-letsencrypt.sh
```

Das Skript erzeugt ein vorläufiges Zertifikat, startet Datenbank, App und Nginx, holt das echte Let's-Encrypt-Zertifikat und lädt Nginx neu. Danach ist StegaGuard unter `https://stega.DEINEDOMAIN.de` erreichbar. Die Erneuerung läuft automatisch über den `certbot`-Container.

Tipp: Mit `STAGING=1 ./scripts/init-letsencrypt.sh` vorher gegen die Testumgebung von Let's Encrypt prüfen (vermeidet deren Limit bei Fehlversuchen).

### 6. Status und Logs

```bash
docker compose ps
```

```bash
docker compose logs -f app
```

---

## E-Mail-Versand der Leistungsnachweise (optional)

In der `.env` die SMTP-Daten eines Postfachs eintragen (z. B. bei IONOS `SMTP_HOST=smtp.ionos.de`, `SMTP_PORT=587`, Benutzer = E-Mail-Adresse) und neu starten. Ohne SMTP werden keine Mails verschickt; die Berichte sind trotzdem im Kundenportal und in der Verwaltung als PDF abrufbar. Die Empfängeradresse wird je Kunde unter **Kunden & Aufträge** gepflegt.

## Update

```bash
cd /opt/stegaguard && ./scripts/backup.sh
```

```bash
git pull && docker compose up -d --build
```

Datenbank-Migrationen laufen beim Start automatisch. Läuft die Demo, danach als `admin` unter **Einstellungen → Demo-Daten zurücksetzen** klicken, damit auch Beispieldaten für neue Funktionen angelegt werden.

## Backup der Datenbank

Manuell:

```bash
./scripts/backup.sh
```

Täglich um 03:15 Uhr per Cron (`crontab -e`):

```
15 3 * * * cd /opt/stegaguard && ./scripts/backup.sh >> backups/backup.log 2>&1
```

Die Dateien landen in `backups/` (komprimierter SQL-Dump). Bitte zusätzlich regelmäßig auf einen anderen Rechner/Speicher kopieren. Wiederherstellen:

```bash
./scripts/restore.sh backups/stegaguard-JJJJMMTT-HHMMSS.sql.gz
```

---

## Demo-Modus

**Stufe 4 (Notfall-Stempeln, Filialleiter, Schlüssel, Veranstaltungen, Rechnungsautomatik, GPS-Tracker):**
- **Akku leer?** Mitarbeiter stempeln mit ihrer **Stempel-PIN** am Handy eines Kollegen („Für einen Kollegen stempeln“) oder am Filial-Tablet (Menü **Stempel-Terminal**). Alle Demo-Mitarbeiter außer `l.wagner` haben die PIN `2468`. Ohne Handy und ohne Kollegen trägt die Leitstelle den Dienst unter **Protokoll → Dienst nachtragen** mit Pflicht-Begründung nach. Im Protokoll ist er als „nachgetragen“ bzw. „Ersatzgerät“ markiert.
- **Filialleiterin** `filiale.hn` (Claudia Weber) sieht nur die Filiale Heilbronn: Objekte, eigenes Personal, Dienstplan, Wachbuch, Schlüssel.
- **Schlüssel & Ausrüstung** (Menü und in der Mitarbeiter-App): Wer hat welchen Schlüssel, Übergabe mit Unterschrift am Handy, Übergabeprotokoll als PDF. Wer mit Schlüsseln ausstempelt, wird gewarnt.
- **Veranstaltungen** (Kunden & Aufträge → Art „Veranstaltung“): Positionen wie „2× Einlass 17–23 Uhr“ mit eigenem Stundensatz. Daraus entstehen Schichten im Dienstplan, und es gibt eine **Einsatzliste** als PDF. In der Demo: „Firmenjubiläum Neckarbogen“ (in 6 Tagen, teilweise besetzt) und der vergangene „Tag der offenen Tür LogiPark“.
- **Rechnungsautomatik** (Abrechnung → Kundenrechnungen): pro Kunde „monatlich automatisch“ oder „je Veranstaltung automatisch“. Rechnungen landen als **Entwurf zur Freigabe** (oder gehen auf Wunsch sofort raus). Dazu kommen automatische **Zahlungserinnerungen** und der **DATEV-Export** (Buchungsstapel EXTF). In der Demo liegt die Rechnung für den Tag der offenen Tür als Entwurf bereit.
- **GPS-Tracker** (Menü): Kemal Yilmaz und Tobias Becker tragen in der Demo einen Tracker. Ihre aktuelle Position erscheint auf der Karte, die Wegstrecke ist beim Dienst zu sehen (rote Linie).

**Stufe 3 (Alleinarbeit, Abwesenheiten, Schichtbörse):** In der Lagerhalle Müller (alle 30 Min.) und im Logistikzentrum (alle 45 Min.) fragt die App den Mitarbeiter regelmäßig „Alles in Ordnung?“. Bleibt die Antwort aus, schlägt der Server nach der Kulanzzeit (Einstellungen, Standard 5 Min.) Alarm in der Leitstelle, mit dem letzten Scan-Standort. Unter **Personal & §34a → Abwesenheiten** warten die Anträge von Anna Fischer (Urlaub) und Julia Koch (Frei-Wunsch) auf Freigabe. Unter **Plan** sieht jeder Mitarbeiter in der App die **Schichtbörse** mit offenen Schichten, die er nach Prüfung von Ruhezeit und Nachweisen übernehmen kann.

Neu in der Demo (nach dem Update einmal **Einstellungen → Demo-Daten zurücksetzen**): Unter **Personal & §34a** hat Anna Fischer einen bald ablaufenden Ersthelfer-Nachweis, bei Lukas Wagner ist er abgelaufen, deshalb ist seine geplante Schicht im Logistikzentrum im Dienstplan rot markiert. Unter **Abrechnung** stehen Lohnliste, Subunternehmer-Abrechnung und Kundenrechnungen für den laufenden Monat. Erstellt man dort eine Rechnung für „Müller Logistik GmbH“, sieht sie der Zugang `kunde.mueller` sofort im Kundenportal.

Die Zuschlagssätze (Standard: Nacht 22–6 Uhr +25 %, Sonntag +50 %, Feiertag +100 %) und die Rechnungsdaten (Steuernummer, IBAN, Präfix, Zahlungsziel) stehen unter **Einstellungen**. Es sind übliche Beispielwerte; maßgeblich sind Tarifvertrag und Steuerberater. Die Lohnbeträge sind eine Vorschau für das Lohnbüro und ersetzen keine Lohnabrechnung.

- Demo-Daten: 1 Hauptfirma, 2 Filialen (Heilbronn, Neckarsulm), 4 Objekte mit echten Koordinaten in der Region Heilbronn, 2 Subunternehmer, 8 Mitarbeiter, Protokolle der letzten 14 Tage inkl. Warnungen sowie 4 aktuell laufende Dienste.
- Dazu: 4 Kunden mit Aufträgen (Schichtmuster), Dienstplan der letzten 14 und nächsten 7 Tage (inkl. einer offenen Schicht, einem Nichtantritt und einer Verspätung), Wachbuch-Einträge mit Übergaben, unterschriebene Leistungsnachweise und ein quittierter Notruf.
- Zugänge (Passwort jeweils `Demo2026!`): `admin` (Superadmin), `filiale.hn` (Filialleiterin Heilbronn), `nordwacht` und `neckarsec` (Subunternehmer-Admins), `m.schneider`, `a.fischer`, `t.becker`, `s.hoffmann` (Hauptfirma), `k.yilmaz`, `j.koch`, `l.wagner`, `d.richter` (Subunternehmer), `kunde.mueller` (Kundenportal Müller Logistik).
- `m.schneider` hat einen Bürodienst von gestern, bei dem die **Kundenunterschrift** noch fehlt: auf der Startseite antippen und am Handy unterschreiben (funktioniert auch ohne HTTPS).
- **QR-Druckansicht** (Menü): Test-QR-Codes am Bildschirm zeigen und mit dem Handy (als Mitarbeiter angemeldet) scannen. Wer nicht in Heilbronn ist, sieht dabei die Markierung „Außerhalb des Radius“, also genau das Verhalten aus dem Echtbetrieb.
- **Einstellungen → Demo-Daten zurücksetzen** stellt den Auslieferungszustand wieder her.

## Funktionsüberblick

| Bereich | Umsetzung |
|---|---|
| Rollen | Superadmin (alles), Subunternehmer-Admin (nur eigene Mitarbeiter und zugewiesene Objekte), Mitarbeiter (nur eigene Mobil-Ansicht) |
| Login | Benutzername + Passwort (bcrypt), httpOnly-Sitzungscookie (JWT), Passwort ändern, Konten sperren, Pflicht-Passwortwechsel |
| QR-Codes | signierte, zufällige Tokens (HMAC), pro Objekt und Kontrollpunkt, neu erzeugen/sperren, druckfertiges PDF |
| Check-in/-out | GPS ist Pflicht, gespeichert werden Serverzeit, Koordinaten, Genauigkeit, Entfernung und Gerät; Geofence wahlweise markieren oder blockieren |
| Schutz | ein offener Dienst pro Mitarbeiter (DB-Index), Hinweis bei Check-out nach X Stunden, Admin-Korrektur mit Pflicht-Begründung und Protokoll |
| Kontrollgänge | Intervall je Objekt, Countdown + Browser-Benachrichtigung, verpasste Intervalle werden automatisch als Warnung erzeugt |
| Dashboard | Live-Liste + Karte, Warnungen, Protokoll mit Filtern, Stundenauswertung, CSV-/PDF-Export |
| Datenschutz | GPS nur beim Scan, Hinweistext mit gespeicherter Bestätigung, einstellbare Löschfrist (automatisch), Audit-Log |
| Kunden & Aufträge | Kunde je Objekt, Auftrag mit Schichtzeiten, Wochentagen, Personalstärke, Stundensatz, Leistungsumfang und Dienstanweisung |
| Dienstplan | Wochenraster je Objekt, Schichten aus Aufträgen erzeugen, besetzen (Sub-Admins mit eigenem Personal), Prüfung auf Überschneidung, 11 Std. Ruhezeit und > 10 Std.; Soll/Ist-Abgleich (Verspätung, früher Feierabend, Nichtantritt, unbesetzt) mit automatischer Warnung |
| Wachbuch | Einträge mit Kategorie, Dringlichkeit und Fotos; „Kritisch“ alarmiert die Leitstelle; Übergabe-Hinweise erscheinen der nächsten Schicht |
| Leistungsnachweis | PDF je Dienst (Soll/Ist, Kontrollgänge, Wachbuch, Fotos, Unterschrift); optional Kundenunterschrift am Handy; automatischer Versand per E-Mail (SMTP) |
| Kundenportal | Kunde sieht Live-Einsatz, Plan, Berichte, Wachbuch, Monatsübersicht (PDF), Rechnungen und bestätigt den Monat digital |
| Personal & §34a | Nachweise je Mitarbeiter (Unterrichtung/Sachkunde, Zuverlässigkeitsprüfung, Ersthelfer …) mit Ablaufdatum und Bewacher-ID; Ampel und Warnung 30 Tage vor Ablauf; Pflicht-Qualifikationen je Objekt; ohne gültigen Nachweis ist keine Einplanung möglich |
| Abrechnung: Lohn | Lohnliste des eigenen Personals mit Nacht-, Sonntags- und Feiertagsstunden (Feiertage je Bundesland, minutengenau, inkl. Zeitumstellung), Bruttovorschau, CSV fürs Lohnbüro, Stundenzettel als PDF |
| Abrechnung: Subunternehmer | Stunden × vereinbarter Verrechnungssatz je Subunternehmer zum Abgleich mit deren Rechnung (CSV) |
| Abrechnung: Kundenrechnungen | Rechnung je Kunde und Monat aus Stunden × Stundensatz des Auftrags (optional Sonn-/Feiertagszuschlag), fortlaufender Nummernkreis, PDF, E-Mail-Versand, Status bezahlt/offen/überfällig, Storno mit Grund |
| Alleinarbeiterschutz | Lebenszeichen-Abfrage je Objekt (5–240 Min.), Vollbild-Abfrage mit Vibration und Ton, Alarm „Keine Rückmeldung“ wird serverseitig ausgelöst (funktioniert auch, wenn das Handy aus ist) |
| Abwesenheiten | Urlaub/Frei beantragen, Krankmeldung in der App (gilt sofort), Freigabe durch Leitstelle/Sub-Admin; betroffene Schichten werden automatisch freigegeben, Dienstplan warnt bei Einplanung |
| Schichtbörse | offene Schichten in der App mit einem Tippen übernehmen; Ruhezeit, Überschneidung, Abwesenheit und §34a-Nachweise werden geprüft, abschaltbar in den Einstellungen |
| Erscheinungsbild | Firmenlogo in App, PDFs und App-Icon (`public/brand/logo.png`, `logo-light.png` für dunkle Flächen; eigenes PDF-Logo per Umgebungsvariable `BRAND_LOGO`), Farben Schwarz/Rot/Weiß |
| Notfall-Stempeln | Stempel-PIN je Mitarbeiter (4–6 Ziffern, Sperre nach 5 Fehlversuchen); Stempeln am Kollegen-Handy oder Filial-Tablet mit Einmal-Ticket, GPS des Ersatzgeräts; Nachtrag durch Leitstelle/Filialleiter mit Begründung; alles im Protokoll und Audit-Log gekennzeichnet |
| Filialleiter | eigene Rolle: verwaltet Objekte, Personal, Dienstplan und Schlüssel seiner Filiale |
| Schlüssel & Ausrüstung | Schlüssel, Karten, Funkgeräte je Objekt; Übernahme, Übergabe an Kollegen/Externe/Tresor mit Unterschrift; Protokoll-PDF; Warnung beim Ausstempeln mit Schlüsseln |
| Veranstaltungen | Auftragsart „Veranstaltung“ mit Positionen (Anzahl, Zeiten, Stundensatz je Position), Schichten je Position und Tag, Einsatzliste als PDF, Rechnung je Veranstaltung |
| Rechnungsautomatik | monatlich oder je Veranstaltung (sobald alle Dienste ausgestempelt sind); Entwurf zur Freigabe oder sofortiger Versand; Sammelfreigabe; automatische Zahlungserinnerungen; DATEV-Buchungsstapel (EXTF) für den Steuerberater |
| GPS-Tracker | Schnittstelle für eigene Tracker: OsmAnd-Protokoll direkt (Traccar-Client-App, HTTP-Tracker) oder über einen Traccar-Server (GT06, Teltonika …); Positionen **nur während des Dienstes**, eigene Löschfrist, Live-Karte, Wegstrecke je Dienst, SOS-Taste und Akkuwarnung |
| Notruf | SOS-Knopf in der App: Anruf 112/110/Einsatzleitung, Alarm mit Standort an die Leitstelle (rotes Vollbild-Banner mit Ton, Quittierung wird dem Mitarbeiter angezeigt) |

**Hinweis zu Erinnerungen:** Kontrollgang-Erinnerungen werden von der geöffneten App ausgelöst. Läuft der Browser im Hintergrund oder ist der Bildschirm aus, können Handys sie verzögern. Echte Push-Nachrichten (Web Push) wären eine mögliche Erweiterung.

**GPS-Tracker einrichten:** Unter **GPS-Tracker** ein Gerät anlegen (Geräte-ID = IMEI) und einem Mitarbeiter zuordnen. Geräte mit HTTP-Upload und die kostenlose App „Traccar Client“ bekommen die unter „Einrichten“ angezeigte Adresse. Für Tracker mit eigenem Protokoll den kostenlosen [Traccar-Server](https://www.traccar.org/) installieren und in dessen `traccar.xml` die auf der Tracker-Seite angezeigten `forward.*`-Zeilen eintragen. Vor dem Einsatz die Mitarbeiter schriftlich informieren und, falls vorhanden, den Betriebsrat beteiligen (§ 87 Abs. 1 Nr. 6 BetrVG).

**Hinweis Rechnungen/DATEV:** Ob vollautomatisch versendete Rechnungen, Nummernkreis, Erlöskonto (Standard 8400, SKR03) und der DATEV-Export so passen, sollte der Steuerberater einmal bestätigen.

**Hinweis Datenschutz:** Der mitgelieferte Hinweistext ist ein Muster und sollte vor dem Echtbetrieb rechtlich geprüft werden (ggf. Betriebsrat einbeziehen).

---

## Entwicklung

```bash
npm install
```

```bash
DATABASE_URL=postgres://stega:stega@localhost:5432/stegaguard DEMO_MODE=true npm run dev
```

Tests (benötigen eine leere PostgreSQL-Datenbank `stegaguard_test`):

```bash
npm test
```

Ordnerstruktur:

```
src/
  server.js            Start, Migrationen, Hintergrundjobs
  app.js               Express-App, Sicherheitsheader, Routing
  db/                  Verbindung, Migrationen (migrations/*.sql), Seed, Bootstrap
  routes/              auth, admin (Stammdaten/QR), scan (Mitarbeiter), dashboard, reports (Export)
  services/            QR-Tokens, Geofence, PDF, Filter, Jobs, Audit
public/                PWA (index.html, sw.js, manifest, js/views/*, css)
nginx/templates/       Nginx-Konfiguration (Domain per Umgebungsvariable)
scripts/               init-letsencrypt.sh, backup.sh, restore.sh, make-icons.js
test/                  Integrationstests (node:test + supertest)
```
