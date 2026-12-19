'use strict';
const PRIVACY_TEXT = `Hinweis zur Standorterfassung (Art. 13 DSGVO)

Bei jedem Scan eines QR-Codes (Dienstbeginn, Kontrollgang, Dienstende) wird einmalig der aktuelle Standort Ihres Mobilgeräts erfasst: GPS-Koordinaten, GPS-Genauigkeit und die daraus berechnete Entfernung zum Objekt. Zusätzlich werden der Zeitpunkt (Serverzeit) sowie Gerät/Browser gespeichert.

Es findet KEIN Dauer-Tracking statt. Zwischen den Scans wird Ihr Standort weder abgefragt noch gespeichert.

Zweck: Nachweis der Dienstausübung gegenüber Auftraggebern, Arbeitszeiterfassung und Abrechnung.
Rechtsgrundlage: Art. 6 Abs. 1 lit. b DSGVO (Durchführung des Beschäftigungs- bzw. Dienstverhältnisses) sowie Art. 6 Abs. 1 lit. f DSGVO (berechtigtes Interesse am Nachweis der Bewachungsleistung).

Speicherdauer: Die Protokolldaten werden nach Ablauf der Löschfrist von {LOESCHFRIST} Tagen automatisch gelöscht.

Sie haben das Recht auf Auskunft, Berichtigung, Löschung, Einschränkung der Verarbeitung und Widerspruch sowie das Recht auf Beschwerde bei einer Datenschutz-Aufsichtsbehörde. Ansprechpartner ist Ihre Einsatzleitung bzw. die/der Datenschutzbeauftragte des Unternehmens.

(Mustertext – bitte vor dem Produktivbetrieb rechtlich prüfen lassen.)`;

module.exports = { PRIVACY_TEXT };
