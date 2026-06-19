buildSnapshot implementieren (Spec 02 §2)

 Context

 Nach Brief-Schema (briefSchema.ts) und Extraktion (extractBrief.ts) ist buildSnapshot() der nächste Baustein der runBrief-Pipeline: Er liest Hevy- (Kraft) und
 Polar-Daten (Läufe, Schlaf, Nightly Recharge) per REST, verdichtet sie deterministisch in ein SnapshotV1 (Ziel ≤ ~1.500 Tokens) und ist damit die komplette
 Read-Seite des Systems — der Agent sieht später nur dieses Snapshot, nie rohe APIs (Prinzip #1, Kostenkontrolle).

 Echte API-Payloads wurden in dieser Session per MCP verifiziert (read-only). Daraus abgeleitete Mapping-Fakten:

 - Hevy GET /v1/workouts (Header api-key, paginiert, page_size max 10): Sets haben type (warmup|normal|dropset|…), weight_kg|null, reps|null, rpe|null (RPE nur bei
 Hauptlifts gepflegt). start_time ist UTC → Datums-Bucketing nach TZ (Europe/Berlin) nötig. Workout-Titel kodieren den Typ („Pull W1 – Kreuzheben", „Push W0 – Bank",
 „Schultern & Arme (OHP)").
 - Polar GET /v3/exercises (Bearer, letzte 30 Tage): Läufe via sport: "RUNNING", distance in Metern, heart_rate.average, training_load_pro mit kebab-case-Keys
 ("cardio-load", "muscle-load"); muscle-load: -1 = nicht verfügbar → null. start_time ist lokal (separates start_time_utc_offset).
 - Polar Sleep (/v3/users/sleep): keine fertige Dauer — sleep_h = (light+deep+rem+unrecognized)/3600. Datum = Aufwach-Tag.
 - Polar Nightly Recharge (/v3/users/nightly-recharge): nightly_recharge_status ist numerisch 1–6, Spec will String → Mapping 1=VERY_POOR … 3=COMPROMISED, 4=OK …
 6=VERY_GOOD. ans_charge direkt übernehmbar. Payload enthält außerdem heart_rate_variability_avg und heart_rate_avg (nachts) — werden mitgenommen, kein extra Call.
 - Polar Cardio Load (Tages-Endpoint, live verifiziert): { cardio_load, strain, tolerance, cardio_load_ratio, cardio_load_status: "PRODUCTIVE" | "DETRAINING" |
 "MAINTAINING" | "OVERREACHING" } — Polars fertige ACWR-Logik, harte Evidenz für acute_load_high. Exakten REST-Pfad (/v3/users/cardio-load/...) beim Implementieren
 gegen die AccessLink-Docs verifizieren.
 - Polar Daily Activity: steps, active_calories etc. für den Vortag (NEAT-Kontext). Achtung: prüfen, ob der REST-Pfad non-transaktional verfügbar ist; falls nur
 transaktional (activity-transactions mit POLAR_USER_ID), entsprechend implementieren oder bei unverhältnismäßigem Aufwand mit data_gaps-Notiz degradieren.
 - Nicht nutzbar (live geprüft): Physical Info ist transaktional („no new data") → Profil bleibt in athlete.json; Skin-Temp/SpO2/Körpertemperatur liefern auf dem
 Pacer Pro null (Elixir-only). SleepWise Alertness bewusst weggelassen (User-Entscheidung, redundant zum Sleep-Score).

 Mit dem User abgestimmte Entscheidungen

 1. rpe_trend: Soll-Band planned_rpe: { min, max } pro Block in der Athlete-Config. 7-Tage-Schnitt der gelogten Top-Set-RPEs: > max ⇒ above_plan, < min ⇒ below_plan,
 sonst (auch ohne RPEs) ⇒ on_plan.
 2. Umfang: Echte REST-Connectors (hevy.ts, polar.ts, native fetch + zod) gleich mit; buildSnapshot mit Dependency Injection, Tests gegen Fixtures.
 3. kubios_readiness: fliegt komplett raus — Feld wird aus SnapshotV1 entfernt (Spec 02 §2 wird angepasst, damit Spec Autorität bleibt). Das Brief-Schema (Spec 01,
 verbatim) bleibt unberührt — das Modell setzt dort weiterhin null.
 4. Snapshot-Erweiterungen (User-Auswahl): a) neuer Abschnitt load: { acute, chronic, ratio, status } aus dem Cardio-Load-Endpoint; b) recovery zusätzlich mit
 hrv_avg_ms und nightly_hr_avg aus dem Recharge-Payload; c) activity_yesterday: { steps, active_kcal } aus Daily Activity. SleepWise Alertness ausdrücklich nicht.
 5. Provider-Abstraktion: Die Datenquellen müssen austauschbar sein (statt Polar z. B. Garmin oder Apple Health, statt Hevy ein anderes Log). Snapshot-Assembly
 konsumiert nur normalisierte Domain-Typen hinter Capability-Interfaces; Hevy/Polar sind nur die ersten Implementierungen. Die Interfaces sind transport-agnostisch —
 eine spätere Implementierung darf intern auch einen MCP-Client nutzen, solange sie aus Code aufgerufen wird (Prinzip #1 „Read in code" bleibt unberührt).

 Semantik (deterministisch, in Code statt Modell)

 - Fenster: last7d = lokale Daten in [date−7, date−1] (der Brief-Tag selbst ist morgens noch leer). days_since relativ zu date über 30 Tage Lookback (beide Quellen
 liefern das ohnehin); Key entfällt, wenn im Lookback nie gesehen.
 - top_sets: nur type === "normal" und weight_kg !== null; pro Übung der schwerste Satz (Tie → mehr Reps); max. 3 Übungen pro Workout (Token-Budget).
 - Workout-type aus Titel-Keywords (pull/push|bank/lower|beine|kniebeuge/schulter|arme|ohp → pull|push|lower|shoulders_arms, Fallback "strength").
 - days_since-Matching config-getrieben: tracked_lifts: { deadlift: ["kreuzheben", "deadlift"], squat: [...] } (case-insensitive contains auf Übungstitel); long_run
 = Lauf ≥ long_run_min_km aus Config.
 - yesterday_was: aus Lauf („easy_run 8.0km, muscle_load MEDIUM") bzw. Workout-Titel, sonst "rest".
 - block.week wird aus block.start_date der Config berechnet (nicht manuell gepflegt).
 - data_gaps: string[] kommt zusätzlich in SnapshotV1 (Spec 02 §8 verlangt „nulls + data_gaps note" bei Connector-Ausfall): jeder fehlgeschlagene Fetch (inkl.
 fehlender env-Keys) ⇒ Nulls/leere Arrays + Notiz statt Crash.
 - Token-Budget (Spec 02 §9): Schätzung JSON.stringify(snapshot).length / 4; > 2.500 ⇒ top_sets auf 1 pro Workout kürzen + console.warn.

 Provider-Architektur

 Drei Capability-Interfaces in connectors/sources.ts, gegen normalisierte Domain-Typen (nichts Polar-/Hevy-Spezifisches):

 // normalisierte Typen: StrengthWorkout { date, title, exercises[{ title, sets[{ kind, kg, reps, rpe }] }] },
 // EnduranceSession { date, km, avg_hr, cardio_load, muscle_load }, SleepNight { date, sleep_h },
 // RechargeReading { date, status_text, ans_charge, hrv_avg_ms, nightly_hr_avg },
 // DailyLoad { acute, chronic, ratio, status }, DailyActivity { steps, active_kcal }

 export interface StrengthSource  { strengthWorkouts(since: string): Promise<StrengthWorkout[]> }
 export interface EnduranceSource { enduranceSessions(since: string): Promise<EnduranceSession[]> }
 export interface RecoverySource  {
   sleepNights(since: string): Promise<SleepNight[]>;
   recharges(since: string): Promise<RechargeReading[]>;
   dailyLoad(date: string): Promise<DailyLoad | null>;
   dailyActivity(date: string): Promise<DailyActivity | null>;
 }

 connectors/providers.ts hält ein Registry { hevy, polar } und resolveSources() (Auswahl über optionalen providers-Block in athlete.json, Default { strength: "hevy",
 endurance: "polar", recovery: "polar" }). Garmin/Apple später = neue Datei, die die Interfaces implementiert + ein Registry-Eintrag — snapshot.ts bleibt
 unangetastet. Die Snapshot-Felder mit Polar-Flavor (nightly_recharge, ans_charge) sind im Kontrakt bewusst nullable: andere Provider mappen Äquivalente (z. B. Body
 Battery) oder liefern null.

 Dateien

 Alle neu unter apps/server/src/connectors/ (ESM, relative Imports mit .js):

 ┌────────────────────────┬──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┐
 │         Datei          │                                                                Inhalt                                                                │
 ├────────────────────────┼──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┤
 │ sources.ts             │ Normalisierte Domain-Typen + die drei Capability-Interfaces (siehe oben)                                                             │
 ├────────────────────────┼──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┤
 │ providers.ts           │ Registry + resolveSources(config, env); Provider-Wahl via athlete.json, Credentials via env                                          │
 ├────────────────────────┼──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┤
     │ sources.ts             │ Normalisierte Domain-Typen + die drei Capability-Interfaces (siehe oben)                                                             │
     ├────────────────────────┼──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┤
     │ providers.ts           │ Registry + resolveSources(config, env); Provider-Wahl via athlete.json, Credentials via env                                          │
     ├────────────────────────┼──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┤
     │ athleteConfig.ts       │ zod-Schema + loadAthleteConfig() für data/athlete.json: profile (body_kg, hr_max, easy_run_hr), block (name, phase, start_date,      │
     │                        │ rules[], planned_rpe), events[] (date, label — für next_events, max 3 ≥ date), tracked_lifts, long_run_min_km, optional providers    │
     ├────────────────────────┼──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┤
     │ hevy.ts                │ HevyStrengthSource implements StrengthSource: paginiert api.hevyapp.com/v1/workouts (Header api-key, bricht ab sobald älter als      │
     │                        │ since), zod-Subset, mappt → StrengthWorkout inkl. UTC→TZ-Bucketing                                                                   │
     ├────────────────────────┼──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┤
     │                        │ PolarRecoverySource implements EnduranceSource, RecoverySource gegen www.polaraccesslink.com/v3:                                     │
     │ polar.ts               │ exercises/sleep/nightly-recharge/cardio-load/daily-activity; zod-Subsets inkl. kebab-case training_load_pro; Recharge-Status-Map 1–6 │
     │                        │  → Text; mappt alles → normalisierte Typen (m→km, -1→null, Stage-Summe→sleep_h)                                                      │
     ├────────────────────────┼──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┤
     │                        │ SnapshotV1-Typ (Spec 02 §2, minus kubios, plus data_gaps, load, recovery.hrv_avg_ms/nightly_hr_avg, activity_yesterday), pure        │
     │ snapshot.ts            │ assembleSnapshot(date, inputs) über normalisierten Typen + alle Helpers, buildSnapshot(date, sources?) mit Default resolveSources()  │
     │                        │ und try/catch je Quelle → data_gaps                                                                                                  │
     ├────────────────────────┼──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┤
     │ snapshot.test.ts       │ Fixture-getriebene Tests gegen assembleSnapshot mit normalisierten Fixtures (synthetisch, keine persönlichen Daten ins Repo)         │
     ├────────────────────────┼──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┤
     │ hevy.test.ts,          │ fetch gemockt (vi.stubGlobal): Header, Pagination/Abbruch, zod-Reject, Mapping Raw→normalisiert (kebab-case, Status-Map, Einheiten)  │
     │ polar.test.ts          │                                                                                                                                      │
     ├────────────────────────┼──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┤
     │ snapshot.live.test.ts  │ optionaler Live-Smoke, describe.skipIf(!process.env.HEVY_API_KEY) — baut echtes Snapshot, loggt Token-Schätzung                      │
     └────────────────────────┴──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┘

     Bestehendes wird wiederverwendet, nicht dupliziert: zod ist einzige Dependency (bereits vorhanden), native fetch (Node ≥ 20), Fehlerklassen-Stil wie
     ExtractionError/BriefInvariantError (Klasse mit Kontextfeldern).

     Test-Schwerpunkte

     Fenstergrenzen (date−7 rein, date−8 raus, date selbst raus), UTC→Berlin-Bucketing (Hevy-Abend-Workout), Top-Set-Auswahl (warmup/dropset/bodyweight raus), alle
     drei rpe_trend-Zweige + ohne-RPE-Fall, m→km & -1→null, days_since mit 30d-Lookback + Key-Auslassung, yesterday_was inkl. Rest-Tag, sleep_h-Stage-Summe & Trend
     mit Lücken, Recharge-Status-Mapping + HRV/RHR-Übernahme, Cardio-Load-Mapping (load-Abschnitt), activity_yesterday, data_gaps je ausgefallener Quelle (Snapshot
     entsteht trotzdem), Truncation bei > 2.500 Tokens.

     Begleitende Edits

     - docs/specs/02-RUNBRIEF-CORE.md §2: kubios_readiness aus SnapshotV1 entfernen; data_gaps: string[], load { acute, chronic, ratio, status },
     recovery.hrv_avg_ms/nightly_hr_avg und activity_yesterday { steps, active_kcal } ergänzen; kurzer Absatz zur Provider-Abstraktion (Capability-Interfaces,
     Hevy/Polar als erste Implementierungen). Spec bleibt Autorität.
     - docs/examples/athlete.example.json: Beispiel-Config zum Kopieren nach data/athlete.json (data/ ist gitignored).
     - CLAUDE.md „Current state": Connectors + Snapshot als implementiert nachführen.

     Verifikation

     1. pnpm --filter @open-coach/server test — alle neuen Unit-Tests grün.
     2. pnpm --filter @open-coach/server typecheck — strict + noUncheckedIndexedAccess sauber.
     3. Live (optional, mit echten Keys in env): pnpm --filter @open-coach/server exec vitest run src/connectors/snapshot.live.test.ts — echtes Snapshot,
     Token-Schätzung ≤ ~1.500 prüfen.