# Smart Heating Energy Manager

Experimental Home Assistant integration for comparing heating costs and estimating building heat demand. Advisory only: never switches appliances.

License: GPL-3.0-only.

Development roadmap: consolidate historical evidence, validate energy forecasts, apply validated adaptive models, simulate dispatch, then introduce supervised control.

## Dedicated panel

After integration setup, Smart Heating appears in the Home Assistant sidebar at `/smart-heating-energy-manager`. It shows live temperatures, estimated heat demand, electricity price, recommended generator, generator comparison and calibration diagnostics, using registry-resolved entities. The interface follows Home Assistant theme and supports Italian and English. Hide it via integration Options → Display. No external cards are required. The panel is advisory only and never operates appliances. Area discovery and editable thermometer/heating-source mappings are available. Per-zone apparent cooling estimates, PV/battery telemetry, historical graphs and prospective forecast diagnostics are available. Full inter-zone thermal identification and automatic control remain unimplemented; runtime validation depends on installation data.

## Area-first setup

Initial setup requires no parameters. The panel discovers Home Assistant areas and proposes temperature sensors and heating-capable climate entities, respecting entity-level area assignments before device-level assignments. Open integration Options → Heating zones to confirm or change each area's thermometer and heating sources. Shared heating sources can be assigned to multiple areas. Switches and scripts can be selected manually. These mappings are advisory and do not automatically create calibrated generator models. Missing prices and heat loss remain unknown, not zero. Building-level calibration uses the selected indoor zone reference, outdoor temperature and resolved energy sources. Independent per-zone cooling estimates require sufficient confirmed-off nighttime history.

## Electrical calibration sources (0.3.10)

Onecta heating-only cumulative counters are discovered across device records only within the same integration entry and appliance prefix. Explicit meter mappings take precedence. Vertigo heating-enable switches are thermostat requests, not measured element runtime; use a dedicated electrical power or energy sensor for calibration. No nominal wattage is assumed. Missing inputs remain unknown. / I contatori Daikin vengono individuati automaticamente; per Vertigo usare un misuratore elettrico dedicato. Lo stato di abilitazione del riscaldamento non misura il consumo.

### Thermal holdout diagnostics

Calibration reports chronological out-of-sample one-step temperature MAE, RMSE, bias and persistence baseline MAE using historical measured inputs. At least 24 training and 12 valid holdout intervals are required. This diagnostic is not a live forecast validation or permission for automatic control. / La diagnostica confronta temperature ricostruite su dati storici esclusi dall'apprendimento; non abilita il controllo automatico.

In 0.3.11 the panel displays historical validation errors and the persistence baseline, and heat-pump status distinguishes selected HVAC mode from reported activity. These are advisory diagnostics, not measured live forecast accuracy. / La plancia mostra gli errori di validazione storica e distingue la modalità Daikin dall'attività effettivamente comunicata.

### Provisional historical quality gate

Learned parameters remain stored for diagnostics but are used through effective_loss only after opt-in and historical holdout validation: at least 24 training and 12 validation samples, MAE <= 0.50 °C, RMSE <= 0.75 °C, absolute bias <= 0.30 °C and MAE strictly below the persistence baseline. Older records without validation fall back to the manual or initial model. Thresholds are provisional, not proof of live forecast accuracy. / I parametri appresi vengono utilizzati solo dopo la verifica storica e il consenso configurato; i limiti sono provvisori.

### Partial calibration and meter discovery (0.3.12)

Vendor heating-period counters can be recognized even when their state class is measurement or absent, subject to appliance identity and explicit counter naming. Candidate units and state classes are exposed in diagnostics. Unmetered electric heating sources contribute zero only during recorded, freshness-limited explicit OFF intervals; enabled or unknown states invalidate the interval. Fuel sources are not inferred off this way. No actuator commands. / La calibrazione usa soltanto intervalli completi; i generatori elettrici senza misura possono contribuire zero solo durante intervalli di spegnimento documentato.

### Interval-level history selection (0.3.13)

Global per-source coverage is diagnostic rather than an exclusion threshold. Each generator uses one valid source per interval, with alternate heating-only Daikin counters and confirmed-off fallback. Missing or stale values and counter resets remain invalid. Complete joint intervals and model quality gates still apply. / La copertura viene valutata per intervallo senza sommare contatori sovrapposti; i dati mancanti non diventano zero.

### Stable Recorder states

Calibration requests the initial historical state from Recorder. Explicit OFF observations may bridge an unchanged period only when bounded by recorded OFF evidence, with no intervening unknown or active state. This assumes Recorder captured transitions; it cannot prove continuity across an unrecorded outage. Live state alone is not used to extend historical coverage. Numeric energy and temperature freshness limits remain unchanged. / Gli stati OFF invariati possono essere utilizzati tra osservazioni storiche coerenti; non si estende lo storico usando il solo stato attuale.

### Generator readiness (0.3.14)

Distinguish incomplete technical parameters from insufficient confirmed capacity. Onboarding placeholder ratings are not real equipment ratings. Economic comparison can remain provisional even when capacity-based recommendations are unavailable. / La plancia distingue parametri mancanti e potenza insufficiente, senza attribuire potenze nominali arbitrarie.

### Declared thermal capacity (0.3.15)

Explicit rated useful heating output from the selected device can enable provisional advisory recommendations and forecasts. Confirmed manual ratings take precedence. Generic electrical power, other devices and conflicting ratings are excluded. Nominal output is not measured available heat at the current outdoor temperature; incomplete efficiency inputs remain estimates. / La potenza termica nominale dichiarata viene distinta dalla potenza elettrica assorbita; le raccomandazioni restano consultive e provvisorie.

### Live heat pump input (0.3.16)

Explicit electrical input power sensors are discovered independently of nominal thermal capacity. The dashboard shows instantaneous electrical input, the configured or assumed COP, and estimated useful heat only when heating action is confirmed. Missing or stale power stays unknown; COP is not measured. / La plancia mostra assorbimento elettrico, COP utilizzato e potenza termica stimata quando l’erogazione è confermata.

### Generator configuration (0.3.17)

The advanced form uses the same calibration resolver as live monitoring. Automatic entity suggestions remain dynamic unless overridden; clear manual mappings to return to discovery. Alternative counters are shown. Technical estimates require explicit confirmation before becoming configured ratings. Duplicate name and room thermometer controls are removed from advanced generator options; room thermometers belong to zones. Vertigo heating request is not confirmed runtime. / Le associazioni automatiche sono precompilate; i parametri tecnici richiedono conferma esplicita.

### Generator hourly telemetry (0.3.18)

When an instantaneous electrical input sensor is missing, recent Recorder counter observations can provide a mean electrical power over a bounded 30–120 minute interval. Reset, stale, unchanged or invalid counters are rejected. The displayed hourly cost uses the current tariff, not a historical bill. Pellet rate, hourly fuel cost and estimated heat are shown only with explicit burning-state evidence; auxiliary electricity is excluded. / La potenza media ricavata dai contatori non è una misura istantanea. Il consumo di pellet e il costo orario sono distinti dal costo per kWh termico.

### Validated learned COP (0.3.19)

The historical holdout includes a separate heat-pump-active error check. A learned COP requires explicit opt-in, sufficient heat-pump validation intervals, improvement over persistence and agreement between training and full-fit COP. Explicit configured COP curves and confirmed manual parameters take precedence. A single-generator estimate can be used in advisory calculations; multiple generators expose only an aggregate COP, never a per-head estimate. This is a model-derived estimate, not calorimetry. / Il COP appreso è utilizzabile solo dopo validazione storica e consenso; con più pompe di calore rimane un dato complessivo.

### Operating status (0.3.20)

WiNET display uses the dedicated state sensor and its state_code, independently of the burning binary sensor used for fuel calculations. Heat pumps distinguish mode, HVAC action, explicit operating sensors and recent consumption. A compressor signal alone does not prove heat delivery. Diagnostics list detected operating entities and readings. / Stato operativo e combustione sono distinti; i consumi recenti non dimostrano attività istantanea.

### Generator inventory (0.3.21)

Diagnostics show associated registry entities, including disabled and unavailable entities, raw readings, units, device/state classes and selected energy counters for every generator type. Disabled entries are diagnostic only. WiNET state accepts numeric codes, numeric strings and documented textual states. / Inventario delle entità per tutti i generatori, con stato originale e fonti energetiche selezionate.

### Diagnostic export (0.3.22)

Open Diagnostics and select Export diagnostics JSON or Copy diagnostics. The report includes generator mappings, deduplicated entity readings with explicitly selected attributes, live estimates and calibration summaries. It does not serialize credentials or arbitrary configuration. Review entity names and operating data before sharing. / Esporta o copia la diagnostica JSON dalla plancia; controlla i dati prima di condividerli.

### Data readiness (0.3.23)

The dashboard and export select the newest timestamped advisory snapshot. Exact scoped Onecta heating counter identities remain discoverable before cloud state publication; historical values still require valid units. Recent counter estimates carry an observation timestamp and the cache is invalidated when meter mappings change. Diagnostic exports omit network identity and credential-named entities and include historical coverage by generator. / La diagnostica distingue aggiornamento del modello, copertura storica e letture correnti.

### Startup and historical coverage (0.3.24)

Known WiNET cumulative pellet and Onecta heating counters are resolved before live state publication, with historical units still checked. Historical OFF intervals can be bounded by a subsequent recorded known activation, assuming Recorder captured state transitions; unknown observations and unbounded stale periods are not accepted. WiNET burning OFF alone is not proof of shutdown. Advisory sensors refresh after startup and source changes with a debounce. / Aggiornamento dopo l'avvio e variazioni dei sensori; recupero dei periodi di spegnimento storicamente delimitati.

### Passive cooling (0.3.25)

Independent apparent time constant from historical nighttime periods (Recorder sun.sun below_horizon), all generator OFF evidence, and two hours of settling. Fixed indoor sensor membership. Chronological holdout with a two-hour gap and persistence baseline; no model override. Internal gains, residual heat and wind can bias the estimate, and nighttime does not prove absence of other gains. / Raffreddamento naturale: stima diagnostica indipendente, senza modifica automatica di H o C.

### Multizone cooling (0.3.26)

Separate apparent cooling time constants and chronological validation for each mapped indoor thermometer and explicit thermal group. All generators must be OFF, not just local generators; group means deduplicate shared thermometers. These are diagnostic apparent constants, not identified inter-zone heat transfer coefficients. / Modello di raffreddamento separato per zona e gruppo, senza nuovi campi di configurazione.

### Calibration diagnostics (0.3.27)

Cooling exclusions report nighttime evidence, each generator OFF evidence, temperature coverage and temperature differences. Zones may be excluded from the building reference while retaining independent monitoring. Existing zones remain included by default. Passive and energy-based time constants are compared diagnostically, without automatic parameter changes. Prospective temperature forecast verification remains conditional for indoor scenarios. / Diagnostica dei periodi scartati e scelta delle zone di riferimento.

### Generator cost display (0.3.28)

Fuel cards show useful-heat unit cost and estimated hourly burning cost, distinct from current consumption. Heat pump cards identify counter-average electrical input and hourly cost; technical details remain in diagnostics. / Riquadri economici semplificati; costi orari medi e in combustione distinti.

### Aggregate dynamic COP (0.3.29)

Diagnostic COP estimates in 5 °C outdoor temperature bins use an independently fitted non-heat-pump building model and chronological holdout, compared against a constant COP. No extrapolation across gaps or outside the supported range. Shared meter entity identifiers are flagged; this does not establish physical multisplit topology or outdoor unit rated capacity. Learned curves are not automatically applied to individual heads. / Curva COP aggregata diagnostica e rilevamento di contatori condivisi, senza attribuzione automatica ai singoli split.

### Passive solar gain learning (0.3.30)

Diagnostic thermal gain per gross PV kWh from recorded production power and complete heating intervals. Fits an independent nighttime non-heat-pump thermal model before the daylight holdout; compares solar proxy against a zero-gain baseline. Missing or conflicting PV mappings are not interpreted as zero. Internal gains, shading, PV orientation and weather may confound the estimate. No automatic change to forecast or device control. / Apprendimento diagnostico degli apporti solari, con validazione cronologica e senza applicazione automatica.

### Prospective forecast verification (0.3.31)

Stores first-issued temperature scenarios and hourly gross PV predictions. Compares PV against configured production counter deltas, rejecting missing/stale endpoints and counter resets. Reports MAE, RMSE, bias and lead-time buckets; missing observations expire rather than becoming zero. Indoor scenarios remain conditional on actual generator operation. Heating energy and realized cost verification require matched actual dispatch, metering and tariffs and are not implemented. / Validazione prospettica di temperature e produzione FV, distinta dalla verifica dei consumi e costi effettivi.

The diagnostic JSON includes the recorded counter window and its electrical energy when heat-pump power is averaged from a counter. The same interval is repriced at the current tariff for comparison; historical billing requires historical prices. / Il JSON diagnostico riporta intervallo e consumo del contatore. Il costo dell’intervallo usa la tariffa attuale come riferimento; per il costo storico servono le tariffe storiche.

The export uses explicit hourly rates and current contract settings to estimate a counter window's marginal cost. Equal rates give a single estimate. Different rates give lower and upper cost bounds, since total counter energy has no hourly breakdown. Incomplete rate coverage yields neither. / L’export usa tariffe orarie esplicite e condizioni contrattuali attuali. A tariffa uniforme mostra una stima singola, mentre con tariffe diverse mostra un costo minimo e massimo. Se manca una tariffa, l’export omette il calcolo.

### Consolidated diagnostics (0.3.32)

Reports overlapping and exclusive historical interval blockers for each generator and indoor/outdoor temperature reference, including when a generator has no recorded source. Exclusive counts identify intervals recoverable by resolving just one missing source; they do not guarantee model identification. Diagnostic JSON includes generator IDs, selected calibration input evidence, energy flows and economic comparison parameters. No changes to control or calibration thresholds. / Diagnostica consolidata: cause di esclusione per sorgente, intervalli recuperabili e dati energetici ed economici nell’export. Verifica reale ancora necessaria.

### Native mobile navigation (0.3.33)

The panel provides an accessible Home Assistant sidebar toggle in narrow layouts and when the main menu is hidden. It dispatches the native `hass-toggle-menu` event and keeps the header visible while scrolling, without intercepting swipe gestures. / Il pulsante hamburger apre il menu principale di Home Assistant; non intercetta i gesti del telefono.

### Conditional energy and cost comparison (0.3.34)

Stores first-issued hourly advisory dispatch separately from observed generator counter deltas. Only matching source identities and fresh counter endpoints are accepted; missing/reset data expire, shared counters are excluded. WiNET mass and vendor electrical counters may be estimates. Costs are repriced at the frozen issued tariff, not actual bills; PV, battery, auxiliary consumption and actual tariff deviations are not allocated. Unplanned consumption and input deviations are not causal thermal-model errors. Requires enabled historical learning. / Confronto condizionale dei consumi e costi per generatore, senza controllo automatico.

### Adaptive COP (0.3.35)

With learned parameters enabled, a validated dynamic COP curve can inform economics, live thermal estimates and hourly advisory forecasts for a single configured heat pump. Manual parameters retain priority; interpolation is limited to adjacent supported bins. No extrapolation or attribution of aggregate curves to multiple heads. Old calibration records require recalibration to supply the curve. / COP dinamico validato applicato solo a una singola pompa di calore, senza comandi ai dispositivi.
