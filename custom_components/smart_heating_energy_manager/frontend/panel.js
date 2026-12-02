/* SPDX-License-Identifier: GPL-3.0-only */
const html = (value) => String(value ?? "—").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
// Select the newest backend snapshot, not the first registered sensor.
const latestAdvisory=(states,ids)=>[ids.electricity_price,ids.indoor_average,ids.recommended_source,ids.heat_demand,ids.outdoor_temperature].map(id=>states[id]).filter(s=>s?.attributes?.generator_inventory).sort((a,b)=>(Date.parse(b.attributes.snapshot_at||b.last_updated)||0)-(Date.parse(a.attributes.snapshot_at||a.last_updated)||0))[0]?.attributes||{};
const privateEntity=id=>/(?:^|_)(?:ip_address|mac_address|serial_number|ssid|password|token|api_key|secret|credential)(?:_|$)/i.test(id);
class SmartHeatingPanel extends HTMLElement {
  constructor() { super(); this.attachShadow({mode:"open"}); this._page="overview"; this._zones={}; this._editing=null; this._notice=""; this._history={}; this._historyPending=new Set(); this._calibrationPending=new Set(); this._calibrationResults={}; }
  set hass(value) { this._hass=value; if (!this._editing) this.render(); }
  set panel(value) { if (this._panel !== value) this._zones={}; this._panel=value; if (!this._editing) this.render(); }
  set narrow(value) {
    this._narrow=Boolean(value);
    this.updateNavigation();
  }
  set showMenu(value) {
    this._showMenu=Boolean(value);
    this.updateNavigation();
  }
  updateNavigation() {
    const header=this.shadowRoot?.querySelector("header");
    const button=this.shadowRoot?.querySelector("[data-ha-menu]");
    if (header) header.classList.toggle("narrow",!!this._narrow);
    if (button) button.classList.toggle("menu-visible",!!this._narrow||this._showMenu===false);
  }
  toggleHomeAssistantMenu() {
    this.dispatchEvent(new CustomEvent("hass-toggle-menu",{bubbles:true,composed:true}));
  }
  connectedCallback() { this.render(); }
  openZone(entry,area) {
    this._editing={entry,area};
    this._notice="";
    this.render();
  }
  async saveZone(form) {
    const editing=this._editing;
    if (!editing) return;
    const temperature=form.querySelector("[name=temperature]").value||null;
    const sources=Array.from(form.querySelectorAll("[name=sources]:checked"),x=>x.value);
    const thermal_group=form.querySelector("[name=thermal_group]")?.value||"";
    form.querySelectorAll("button").forEach(b=>b.disabled=true);
    try {
      this._zones[editing.entry]=await this._hass.callWS({type:"smart_heating_energy_manager/save_zone",entry_id:editing.entry,area_id:editing.area,temperature,sources,thermal_group,include_in_reference:form.querySelector("[name=include_in_reference]")?.checked??true});
      this._editing=null;
      this._notice=(this._hass.language||"en").startsWith("it")?"Configurazione salvata":"Configuration saved";
      this.render();
    } catch(err) {
      form.querySelectorAll("button").forEach(b=>b.disabled=false);
      form.querySelector(".error").textContent=[err.code,err.message].filter(Boolean).join(": ")||String(err);
    }
  }
  async calibrateNow(entry) {
    if(this._calibrationPending.has(entry)) return;
    this._calibrationPending.add(entry);
    delete this._calibrationResults[entry];
    this.render();
    try {
      const result=await this._hass.callWS({type:"smart_heating_energy_manager/calibrate",entry_id:entry});
      this._calibrationResults[entry]=result.status;
    } catch(error) {
      this._calibrationResults[entry]=error.message||String(error);
    } finally {
      this._calibrationPending.delete(entry);
      if(this.isConnected&&!this._editing) this.render();
    }
  }
  async loadHistory(entry, ids) {
    const key=entry.id;
    const entities=[...new Set([ids.indoor_average,ids.outdoor_temperature,ids.heat_demand,ids.electricity_price].filter(Boolean))];
    const signature=entities.join(",");
    if(!signature || this._historyPending.has(key)) return;
    const previous=this._history[key];
    if(previous?.signature===signature && Date.now()-previous.at<300000) return;
    this._historyPending.add(key);
    try {
      const end=new Date(), start=new Date(end.getTime()-86400000);
      const path="history/period/"+encodeURIComponent(start.toISOString())+"?end_time="+encodeURIComponent(end.toISOString())+"&filter_entity_id="+encodeURIComponent(signature)+"&minimal_response&no_attributes";
      const response=await this._hass.callApi("GET",path);
      const series={};
      for(const group of response||[]){
        const entity=group[0]?.entity_id;
        if(!entities.includes(entity)) continue;
        series[entity]=group.map(s=>({t:Date.parse(s.last_updated||s.last_changed),v:s.state==="unknown"||s.state==="unavailable"||s.state===""?null:Number(s.state)})).filter(s=>Number.isFinite(s.t)).sort((a,b)=>a.t-b.t);
      }
      this._history[key]={signature,at:Date.now(),start:+start,end:+end,series};
    } catch(error) {
      this._history[key]={signature,at:Date.now(),error:true};
    } finally {
      this._historyPending.delete(key);
      if(this.isConnected&&!this._editing) this.render();
    }
  }
  diagnosticReport(entry) {
    const states=this._hass.states, ids=entry.entities||{};
    const a=latestAdvisory(states,ids);
    const pick=(obj,keys)=>Object.fromEntries(keys.filter(k=>obj?.[k]!==undefined).map(k=>[k,obj[k]]));
    const allowed=["unit_of_measurement","device_class","state_class","hvac_action","hvac_modes","current_temperature","temperature","state_code","state_english"];
    const generators=(entry.generators||[]).map(g=>{
      const inv=a.generator_inventory?.[g.id]||{}, hp=a.heat_pump_live?.[g.id]||{}, fuel=a.fuel_live?.[g.id]||{};
      const entities=[...new Set([g.control_entity,g.state_entity,inv.energy_entity,inv.power_entity,inv.state_entity,inv.fuel_mass_entity,inv.fuel_rate_entity,inv.off_only_entity,hp.power_entity,fuel.operating_entity,fuel.rate_entity,...(inv.energy_alternatives||[]),...(inv.entities||[]).map(x=>x.entity)].filter(id=>id&&!privateEntity(id)))];
      return {id:g.id,name:g.name,kind:g.kind,mappings:pick(inv,["energy_entity","power_entity","state_entity","energy_alternatives","fuel_mass_entity","fuel_rate_entity","off_only_entity"]),heat_pump:pick(hp,["mode","operating_status","operating_evidence","hvac_action","state_entity","state_value","power_w","power_source","power_entity","interval_minutes","end_timestamp","counter_window","cop","cop_source","heat_kw","cost_per_hour"]),fuel:pick(fuel,["operating_entity","operating_status","operating_raw","state_code","burning_state","rate_entity","rate_kg_h","cost_per_hour","heat_kw"]),entities:entities.map(id=>{
        const s=states[id], row=(inv.entities||[]).find(x=>x.entity===id);
        return {entity_id:id,state:s?.state??row?.state??null,disabled:row?.disabled??false,last_updated:s?.last_updated??null,attributes:pick(s?.attributes,allowed)};
      })};
    });
    const cal=states[ids.calibration];
    const energy=states[ids.energy_forecast]?.attributes||{};
    return {schema_version:1,integration_version:"0.3.35",snapshot_at:a.snapshot_at??null,exported_at:new Date().toISOString(),generators,energy:pick(energy,["pv_kw","home_kw","grid_net_kw","battery_net_kw","battery_magnitude_kw","battery_soc","battery_capacity_kwh","energy_origins","energy_flow_origins","energy_power_entities","pv_manual_conflict"]),economic_comparison:(a.economic_comparison||[]).map(row=>pick(row,["id","cost","source","parameters","estimated_burning_cost_per_hour"])),forecast_validation:states[ids.energy_forecast]?.attributes?.forecast_validation||{},dispatch_validation:energy.dispatch_validation||{},model:pick(a,["indoor_sensor_count","indoor_sensor_total","outdoor_sensor","diagnostic","thermal_model","loss_w_k","effective_capacity_kwh_k","capacity_origin","learned_cop","model_readiness"]),calibration:{status:cal?.state??null,...pick(cal?.attributes,["quality","inputs","fit","validation","intervals","calculated_at","generators","indoor_reference","outdoor_reference","passive_cooling","zone_cooling","cooling_consistency","dynamic_cop","shared_heat_pump_sources","passive_solar"])}};
  }
  async exportDiagnostics(entryId, copy) {
    const entry=(this._panel.config?.installations||[]).find(e=>e.id===entryId);
    if(!entry)return;
    const it=(this._hass.language||"en").startsWith("it");
    try {
      const data=JSON.stringify(this.diagnosticReport(entry),null,2);
      if(copy){
        await navigator.clipboard.writeText(data);
      }else{
        const url=URL.createObjectURL(new Blob([data],{type:"application/json"}));
        const link=document.createElement("a");
        link.href=url;link.download="smart-heating-diagnostics.json";
        document.body.appendChild(link);link.click();link.remove();
        setTimeout(()=>URL.revokeObjectURL(url),1000);
      }
      this._notice=copy?(it?"Diagnostica copiata":"Diagnostics copied"):(it?"Esportazione avviata":"Export started");
    }catch(error){
      this._notice=it?"Esportazione non riuscita. Prova a scaricare il JSON.":"Export failed. Try downloading the JSON.";
    }
    this.render();
  }
  chart(record, definitions, empty) {
    if(!record?.series) return '<p class="empty">'+html(empty)+'</p>';
    const series=definitions.map(d=>({...d,points:record.series[d.id]||[]})).filter(d=>d.points.some(p=>Number.isFinite(p.v)));
    if(!series.length) return '<p class="empty">'+html(empty)+'</p>';
    const W=720,H=190,L=48,R=52,T=12,B=27;
    const axes={};
    for(const d of series){
      const values=d.points.filter(p=>Number.isFinite(p.v)).map(p=>p.v);
      const axisValues=axes[d.axis]??=[];
      for(const v of values)axisValues.push(v);
    }
    const bounds={};
    for(const [axis,values] of Object.entries(axes)){
      let lo=Infinity,hi=-Infinity;
      for(const v of values){lo=Math.min(lo,v);hi=Math.max(hi,v);}
      if(axis==="power")lo=Math.min(0,lo);
      if(hi-lo<.01){lo-=.5;hi+=.5;}
      bounds[axis]=[lo,hi];
    }
    const x=t=>L+Math.max(0,Math.min(1,(t-record.start)/(record.end-record.start)))*(W-L-R);
    const y=(v,a)=>T+(bounds[a][1]-v)/(bounds[a][1]-bounds[a][0])*(H-T-B);
    const grid=Array.from({length:5},(_,i)=>{
      const yy=T+i*(H-T-B)/4;
      const label=a=>bounds[a]?(bounds[a][1]-(bounds[a][1]-bounds[a][0])*i/4).toFixed(a==="price"?2:1):"";
      const left=series[0].axis, right=series.find(s=>s.axis!==left)?.axis;
      return '<line x1="'+L+'" x2="'+(W-R)+'" y1="'+yy+'" y2="'+yy+'" class="chart-grid"/><text x="'+(L-6)+'" y="'+(yy+4)+'" text-anchor="end">'+html(label(left))+'</text>'+(right?'<text x="'+(W-R+6)+'" y="'+(yy+4)+'">'+html(label(right))+'</text>':"");
    }).join("");
    const ticks=Array.from({length:5},(_,i)=>'<text x="'+(L+i*(W-L-R)/4)+'" y="'+(H-5)+'" text-anchor="middle">'+html(new Date(record.start+i*(record.end-record.start)/4).toLocaleTimeString(this._hass.language,{hour:"2-digit",minute:"2-digit"}))+'</text>').join("");
    const paths=series.map(d=>{
      let path="",open=false,previous=null;
      for(const p of d.points){
        if(!Number.isFinite(p.v)){open=false;previous=null;continue;}
        if(open && previous!==null)path+="L"+x(p.t).toFixed(1)+","+y(previous,d.axis).toFixed(1)+" ";
        path+=(open?"L":"M")+x(p.t).toFixed(1)+","+y(p.v,d.axis).toFixed(1)+" ";
        previous=p.v;open=true;
      }
      if(open && previous!==null)path+="L"+x(record.end).toFixed(1)+","+y(previous,d.axis).toFixed(1);
      return '<path d="'+path+'" fill="none" stroke="'+d.color+'" stroke-width="2" vector-effect="non-scaling-stroke"/>';
    }).join("");
    return '<svg class="chart" viewBox="0 0 '+W+' '+H+'" role="img" aria-label="Historical series">'+grid+ticks+paths+'</svg><div class="legend">'+series.map(d=>'<span><i style="background:'+d.color+'"></i>'+html(d.label)+'</span>').join("")+'</div>';
  }
  render() {
    if (!this._hass || !this._panel) return;
    const it=(this._hass.language||"en").startsWith("it");
    const tr=(a,b)=>it?a:b;
    const state=id=>this._hass.states[id];
    const val=id=>{const s=state(id);return !s||["unknown","unavailable"].includes(s.state)?"—":s.state+(s.attributes.unit_of_measurement?" "+s.attributes.unit_of_measurement:"");};
    const generatorState=(g,live)=>{
      if(g.kind==="fuel"&&live?.operating_entity){
        const labels={off:tr("Spenta","Off"),starting:tr("Accensione in corso","Starting"),working:tr("In funzione","Working"),wait_on:tr("Attesa accensione","Waiting to start"),temp_ok:tr("Temperatura raggiunta","Target reached"),no_program:tr("Nessun programma","No program"),wait_time:tr("Attesa orario","Waiting for schedule"),stop:tr("Spegnimento in corso","Stopping"),sunout:tr("Spenta","Off"),unknown:tr("Stato non disponibile","State unavailable")};
        return labels[live.operating_status]||labels.unknown;
      }
      if(g.kind!=="heat_pump" || !g.control_entity?.startsWith("climate.")) {
        const raw=state(g.state_entity)?.state;
        return raw==="off"?tr("Spento","Off"):raw==="on"?tr("Attivo","On"):val(g.state_entity);
      }
      const s=state(g.control_entity);
      if(!s || ["unknown","unavailable"].includes(s.state)) return tr("Stato sconosciuto","Unknown state");
      if(s.state==="off") return tr("Spento","Off");
      const action=live?.operating_status||s.attributes.hvac_action;
      const actions={heating:tr("In riscaldamento","Heating"),cooling:tr("In raffrescamento","Cooling"),idle:tr("Acceso – in attesa","On – idle"),fan:tr("Ventilazione","Fan"),drying:tr("Deumidificazione","Drying"),defrosting:tr("Sbrinamento","Defrosting")};
      if(Object.hasOwn(actions,action)) return actions[action];
      if(action==="compressor_running") return tr("Compressore in funzione · erogazione termica non confermata","Compressor running · heat output unconfirmed");
      if(action==="compressor_stopped") return tr("Compressore fermo","Compressor stopped");
      if(action==="recent_consumption") return tr("Consumo rilevato di recente · attività attuale non confermata","Recent consumption · current activity unconfirmed");
      const modes={heat:tr("Riscaldamento impostato","Heating selected"),cool:tr("Raffrescamento impostato","Cooling selected"),heat_cool:tr("Automatico","Automatic"),auto:tr("Automatico","Automatic"),fan_only:tr("Ventilazione impostata","Fan selected"),dry:tr("Deumidificazione impostata","Dry selected")};
      return Object.hasOwn(modes,s.state)?modes[s.state]+" · "+tr("Attività non confermata","Activity unconfirmed"):tr("Stato sconosciuto","Unknown state");
    };
    const pages=[["overview",tr("Panoramica","Overview")],["zones",tr("Zone termiche","Heating zones")],["generators",tr("Generatori","Generators")],["learning",tr("Apprendimento","Learning")],["energy",tr("Energia","Energy")],["forecast",tr("Previsioni","Forecast")],["tariffs",tr("Tariffe","Tariffs")],["history",tr("Storico","History")],["diagnostics",tr("Diagnostica","Diagnostics")],["settings",tr("Impostazioni","Settings")]];
    const icon=(name)=>'<ha-icon icon="mdi:'+name+'"></ha-icon>';
    const card=(title,value)=>'<article><small>'+html(title)+'</small><strong>'+html(value)+'</strong></article>';
    const installations=this._panel.config?.installations||[];
    const sections=installations.map(e=>{
      const ids=e.entities||{}, diag=state(ids.calibration)?.attributes||{}, fit=diag.fit||diag.last_valid?.fit||{};
      const advisory=latestAdvisory(this._hass.states,ids);
      const ranked=advisory.economic_comparison||advisory.candidates||[];
      const origins=new Map(ranked.map(x=>[x.id,x.source]));
      if(["overview","history","tariffs"].includes(this._page)) this.loadHistory(e,ids);
      const costs=new Map(ranked.map(x=>[x.id,x.cost]));
      const kpi=(label,value,ico,tone)=>'<div class="kpi '+tone+'">'+icon(ico)+'<div><small>'+html(label)+'</small><strong>'+html(value)+'</strong></div></div>';
      const overview='<div class="kpis">'+kpi(tr("Temperatura interna media","Average indoor temperature"),val(ids.indoor_average),"home-thermometer","blue")+kpi(tr("Temperatura esterna","Outdoor temperature"),val(ids.outdoor_temperature),"thermometer","blue")+kpi(tr("Fabbisogno termico","Heat demand"),(state(ids.heat_demand)&&Number.isFinite(Number(state(ids.heat_demand).state))?Number(state(ids.heat_demand).state).toFixed(2)+" kW":"—"),"fire","orange")+kpi(tr("Generatore consigliato","Recommended source"),(({generator_parameters_pending:tr("Potenza dei generatori da verificare","Generator capacity pending"),no_suitable_generator:tr("Nessun generatore idoneo","No suitable generator"),none:tr("Nessun fabbisogno","No demand"),unknown:tr("Dati insufficienti","Insufficient data")})[state(ids.recommended_source)?.state]||val(ids.recommended_source)),"heat-pump","green")+kpi(tr("Costo minimo del calore","Lowest unit heat cost"),ranked.length?Number(ranked[0].cost).toFixed(3)+" €/kWh":"—","cash-multiple","purple")+'</div>';
      const sorted=[...(e.generators||[])].sort((a,b)=>(costs.get(a.id)??Infinity)-(costs.get(b.id)??Infinity));
      const fuelDetails=ranked.filter(x=>x.source==="winnet_estimated").map(x=>'<p>'+html((e.generators||[]).find(g=>g.id===x.id)?.name||x.id)+' · '+html(tr("Rendimento e potere calorifico provvisori; elettricità ausiliaria esclusa.","Provisional efficiency and heating value; auxiliary electricity excluded."))+'</p>').join("");
      const liveHeatPump=g=>{
        const live=advisory.heat_pump_live?.[g.id];
        if(!live) return "";
        const fmt=(v,d,u)=>v!=null&&Number.isFinite(Number(v))?Number(v).toFixed(d)+u:"—";
        const origin=({estimated:tr("stimato","estimated"),learned:tr("appreso e validato","learned and validated"),learned_dynamic:tr("curva appresa e validata","validated learned curve"),manual:tr("configurato","configured"),configured_curve:tr("da curva configurata","configured curve")})[live.cop_source]||"—";
        return '<small>'+html((live.power_source==="counter_average"?tr("Potenza elettrica media","Mean electrical input"):tr("Potenza elettrica assorbita","Electrical input"))+": "+fmt(live.power_w,0," W")+(live.interval_minutes!=null?" ("+Math.round(live.interval_minutes)+" min)":""))+'</small><small>'+html("COP: "+fmt(live.cop,2,"")+" ("+origin+")")+'</small><small>'+html((live.power_source==="counter_average"?tr("Costo orario medio (tariffa attuale)","Mean hourly cost (current tariff)"):tr("Costo orario alla tariffa attuale","Hourly cost at current tariff"))+": "+fmt(live.cost_per_hour,3," €/h"))+'</small>';
      };
      const liveFuel=g=>{
        const row=ranked.find(x=>x.id===g.id);
        const value=row?.estimated_burning_cost_per_hour;
        return '<small>'+html(tr("Costo orario stimato in combustione","Estimated hourly burning cost")+": "+(Number.isFinite(value)?value.toFixed(3)+" €/h":"—"))+'</small>';
      };
      const aggregateCop=advisory.learned_cop?.scope==='aggregate'&&advisory.learned_cop.cop!=null?'<p>'+html(tr('COP medio complessivo appreso (non attribuibile ai singoli generatori)','Learned aggregate COP (not attributable to individual generators)')+': '+Number(advisory.learned_cop.cop).toFixed(2))+'</p>':'';
      const generators='<article class="generators"><h2>'+icon("chart-bar")+tr("Confronto dei costi di riscaldamento","Economic generator comparison")+'</h2>'+(sorted.length?sorted.map((g,i)=>'<div class="rank '+(ranked[0]?.id===g.id?"best":"")+'"><span class="rank-no">'+(costs.has(g.id)?i+1:"—")+'</span><div class="rank-name"><b>'+html(g.name)+'</b><small>'+html(generatorState(g,advisory.heat_pump_live?.[g.id]||advisory.fuel_live?.[g.id])+(origins.get(g.id)==="winnet_estimated"?" · "+tr("WiNET / stima","WiNET / estimate"):origins.get(g.id)==="estimated"?" · "+tr("Stima","Estimate"):""))+'</small>'+liveHeatPump(g)+liveFuel(g)+'</div><b>'+html(costs.has(g.id)?Number(costs.get(g.id)).toFixed(3)+" €/kWh":"—")+'</b></div>').join(""):html(tr("Nessun generatore configurato","No generators configured")))+fuelDetails+aggregateCop+'</article>';
      const detail=(label,value)=>'<div class="detail"><span>'+html(label)+'</span><b>'+html(value)+'</b></div>';
      const calibrationInputs=Object.entries(diag.inputs||{}).map(([id,v])=>'<p>'+html((e.generators||[]).find(g=>g.id===id)?.name||id)+' · '+html(v.usable?tr("Fonte dei dati individuata","Source identified"):tr("Fonte dei dati mancante","Missing source"))+(v.provisional?' · '+html(tr("Parametri provvisori","Provisional parameters")):"")+'<small>'+html(Object.values(v.entities||{}).join(", "))+(v.candidates?.length?html(" · "+tr("Entità candidate","Candidates")+": "+v.candidates.map(x=>x.entity+" ["+x.unit+", "+(x.state_class||"—")+"]").join(", ")):"")+'</small></p>').join("");
      const calibrationLabels={pending:tr("In attesa","Pending"),running:tr("Analisi in corso","Analyzing"),disabled:tr("Apprendimento disabilitato","Learning disabled"),locked:tr("Calibrazione bloccata","Calibration locked"),busy:tr("Analisi già in corso","Already running"),estimated:tr("Stima accettata","Estimate accepted"),rejected_fit:tr("Stima fuori dai limiti","Estimate rejected"),configure_temperature_sensors:tr("Associa i termometri interni e quello esterno","Map indoor and outdoor thermometers"),no_generators:tr("Aggiungi generatori","Add generators"),configure_generator_parameters:tr("Mancano sorgenti energetiche o parametri","Missing energy sources or parameters"),configure_missing_energy_source:tr("Dati energetici storici insufficienti","Insufficient generator history coverage"),insufficient_or_unidentifiable:tr("Dati insufficienti o impossibile determinare il modello","Insufficient samples or unidentifiable model"),recorder_unavailable:tr("Recorder non disponibile","Recorder unavailable"),error:tr("Errore: consulta il registro","Error: check logs")};
      const calStatus=state(ids.calibration)?.state;
      const quality=diag.quality||{};
      const readiness=advisory.model_readiness||{};
      const checkLabels={indoor:tr("Termometri interni","Indoor thermometers"),outdoor:tr("Termometro esterno","Outdoor thermometer"),loss:tr("Dispersioni","Heat loss"),capacity:tr("Inerzia termica","Thermal capacity"),tariff:tr("Tariffa","Tariff")};
      const missingHistory=(quality.missing_generator_history||[]).map(id=>(e.generators||[]).find(g=>g.id===id)?.name||id);
      const historyBlocker=missingHistory.length
        ? detail(tr("Generatori senza storico utilizzabile","Generators without usable history"),missingHistory.join(", "))
        : quality.history_blocker==="no_joint_intervals"
          ? detail(tr("Copertura storica","History coverage"),tr("Nessun intervallo con temperature e consumi di tutti i generatori","No interval with temperatures and energy for all generators"))
          : "";
      const blockers=quality.interval_blockers||{};
      const blockerName=k=>k==="indoor"?tr("Temperature interne","Indoor temperatures"):k==="outdoor"?tr("Temperatura esterna","Outdoor temperature"):(e.generators||[]).find(g=>g.id===k.replace(/^generator:/,""))?.name||k;
      const blockerDetails=blockers.examined!=null?'<h3>'+tr("Intervalli esclusi per sorgente","Excluded intervals by source")+'</h3>'+Object.entries(blockers.missing||{}).sort((a,b)=>b[1]-a[1]).map(([k,n])=>detail(blockerName(k),n+" / "+blockers.examined+" · "+tr("Solo questa sorgente","Only this source")+": "+(blockers.exclusive?.[k]||0))).join("")+'<p>'+tr("Un intervallo può avere più cause di esclusione.","An interval can have multiple blockers.")+'</p>':"";
      const qualityDetails=historyBlocker+blockerDetails+detail(tr("Dati necessari alla calibrazione","Basic prerequisites"),readiness.total?readiness.complete+"/"+readiness.total+" ("+Math.round(100*readiness.complete/readiness.total)+"%)":"—")+Object.entries(readiness.checks||{}).map(([k,v])=>detail(checkLabels[k]||k,v?tr("Disponibile","Available"):tr("Mancante","Missing"))).join("")+detail(tr("Intervalli storici completi","Complete historical intervals"),quality.complete_intervals==null?"—":quality.complete_intervals+"/"+quality.expected_intervals)+Object.entries(quality.temperature||{}).map(([id,v])=>detail(id,Math.round(100*v)+"%")).join("")+Object.entries(diag.generators||{}).map(([id,v])=>'<p>'+html((e.generators||[]).find(g=>g.id===id)?.name||id)+' · '+html(v.entity||tr("Nessuna sorgente utilizzabile","No usable source"))+'<small>'+html(Object.entries(v.coverage||{}).map(([k,p])=>k+": "+Math.round(100*p)+"%").join(" · "))+'</small></p>').join("");
      const admin=this._hass.user?.is_admin;
      const calibrationAction=admin&&ids.calibration?'<button data-calibrate="'+html(e.id)+'" '+(this._calibrationPending.has(e.id)||["running","locked","disabled"].includes(calStatus)?"disabled":"")+'>'+tr("Avvia calibrazione","Run calibration")+'</button><p>'+html(calibrationLabels[this._calibrationResults[e.id]]||this._calibrationResults[e.id]||"")+'</p>':"";
      const validation=diag.validation||{};
      const validationLabels={evaluated:tr("Verificato su dati non usati per l’apprendimento","Evaluated on held-out data"),insufficient_data:tr("Dati insufficienti","Insufficient data"),unidentifiable_training:tr("Impossibile determinare il modello","Unidentifiable model"),insufficient_holdout:tr("Campioni di verifica insufficienti","Insufficient validation samples")};
      const validationMetric=v=>typeof v==="number"&&Number.isFinite(v)?v.toFixed(2)+" °C":"—";
      const validationDetails=detail(tr("Validazione storica","Historical validation"),validationLabels[validation.status]||tr("Non ancora valutato","Not yet evaluated"))+(validation.status==="evaluated"?detail(tr("Errore medio assoluto","Mean absolute error"),validationMetric(validation.mae_c))+detail(tr("Errore quadratico medio della temperatura (RMSE)","Temperature RMSE"),validationMetric(validation.rmse_c))+detail(tr("Errore sistematico","Bias"),validationMetric(validation.bias_c))+detail(tr("Errore della previsione a temperatura invariata","Persistence baseline MAE"),validationMetric(validation.baseline_mae_c))+detail(tr("Campioni di verifica","Validation samples"),validation.samples??"—"):"");
      const cooling=diag.passive_cooling||{};
      const coolingLabels={validated:tr("Validazione storica superata","Historical validation passed"),poor_validation:tr("Validazione insufficiente","Poor validation"),unidentifiable:tr("Costante non identificabile","Time constant not identifiable"),insufficient_data:tr("Dati insufficienti","Insufficient data"),missing_off_evidence:tr("Manca la prova di spegnimento di uno o più generatori","Missing OFF evidence for one or more generators")};
      const coolingExclusions=row=>Object.entries(row.exclusions||{}).map(([k,v])=>detail(k.startsWith("off_not_confirmed:")?tr("Spegnimento non confermato","OFF not confirmed")+" · "+((e.generators||[]).find(g=>g.id===k.split(":")[1])?.name||k.split(":")[1]):({examined:tr("Intervalli esaminati","Examined intervals"),night_not_confirmed:tr("Notte non confermata","Night not confirmed"),night_confirmed:tr("Intervalli notturni","Night intervals"),all_off_confirmed:tr("Tutti spenti da almeno due ore","All OFF for at least two hours"),temperature_missing:tr("Temperature mancanti","Missing temperatures"),temperature_difference_insufficient:tr("Differenza termica insufficiente","Insufficient temperature difference"),eligible:tr("Intervalli idonei","Eligible intervals")})[k]||k,v)).join("");
      const coolingDetails='<h3>'+tr("Raffreddamento naturale","Passive cooling")+'</h3>'+detail(tr("Stato","Status"),coolingLabels[cooling.status]||tr("Non ancora valutato","Not yet evaluated"))+detail(tr("Intervalli notturni idonei","Eligible nighttime intervals"),cooling.samples??"—")+detail(tr("Costante di tempo apparente","Apparent time constant"),(Number.isFinite(cooling.tau_hours)?cooling.tau_hours.toFixed(2)+" h":"—"))+detail(tr("Campioni di apprendimento / verifica","Training / validation samples"),String(cooling.training_samples??"—")+" / "+String(cooling.validation_samples??"—"))+detail(tr("Errore medio di verifica","Validation MAE"),validationMetric(cooling.mae_c))+detail(tr("Errore a temperatura invariata","Persistence MAE"),validationMetric(cooling.baseline_mae_c))+coolingExclusions(cooling)+(cooling.curve?.length?'<table><thead><tr><th>'+tr("Ore","Hours")+'</th><th>'+tr("Differenza termica residua","Remaining temperature difference")+'</th></tr></thead><tbody>'+cooling.curve.map(v=>'<tr><td>'+html(v.hours)+'</td><td>'+html((100*v.remaining_fraction).toFixed(1)+"%")+'</td></tr>').join("")+'</tbody></table>':"")+'<p>'+tr("Stima indipendente: non modifica dispersione o capacità. Periodi notturni con generatori spenti da almeno due ore.","Independent estimate: does not change heat loss or capacity. Nighttime periods with generators off for at least two hours.")+'</p>';
      const zoneCooling=Object.values(diag.zone_cooling||{});
      const zoneCoolingDetails=zoneCooling.length?'<h3>'+tr("Raffreddamento per zona e gruppo","Zone and group cooling")+'</h3>'+zoneCooling.map(z=>'<details><summary>'+html(z.name)+' · '+html(z.kind==="group"?tr("Gruppo","Group"):tr("Zona","Zone"))+' · '+html(Number.isFinite(z.tau_hours)?z.tau_hours.toFixed(1)+" h":"—")+'</summary>'+detail(tr("Stato","Status"),coolingLabels[z.status]||"—")+detail(tr("Campioni","Samples"),z.samples??"—")+detail(tr("Errore di verifica","Validation MAE"),validationMetric(z.mae_c))+coolingExclusions(z)+(z.curve?.length?'<table><thead><tr><th>'+tr("Ore","Hours")+'</th><th>'+tr("Differenza residua","Remaining difference")+'</th></tr></thead><tbody>'+z.curve.map(v=>'<tr><td>'+html(v.hours)+'</td><td>'+html((100*v.remaining_fraction).toFixed(1)+"%")+'</td></tr>').join("")+'</tbody></table>':"")+'</details>').join(""):"";
      const dynamic=diag.dynamic_cop||{};
      const dynamicLabels={validated:tr("Validazione storica superata","Historical validation passed"),poor_validation:tr("Validazione insufficiente","Poor validation"),insufficient_data:tr("Dati insufficienti","Insufficient data"),independent_model_unavailable:tr("Modello termico indipendente non disponibile","Independent thermal model unavailable"),insufficient_temperature_range:tr("Intervallo termico insufficiente","Insufficient temperature range"),insufficient_holdout:tr("Campioni di verifica insufficienti","Insufficient validation samples"),shared_meter_unresolved:tr("Contatori condivisi da verificare","Shared meters require review")};
      const dynamicDetails='<h3>'+tr("COP dinamico aggregato","Aggregate dynamic COP")+'</h3>'+detail(tr("Stato","Status"),dynamicLabels[dynamic.status]||"—")+detail(tr("Campioni di verifica","Validation samples"),dynamic.samples??"—")+detail("MAE",validationMetric(dynamic.mae_c))+detail(tr("Errore con COP costante","Constant COP MAE"),validationMetric(dynamic.constant_baseline_mae_c))+(dynamic.points||[]).map(([t,c])=>detail(t+" °C",Number(c).toFixed(2))).join("")+Object.entries(diag.shared_heat_pump_sources||{}).map(([entity,ids])=>detail(entity,ids.map(id=>(e.generators||[]).find(g=>g.id===id)?.name||id).join(", "))).join("")+'<p>'+tr("Stima diagnostica aggregata, non applicata automaticamente ai singoli split.","Aggregate diagnostic estimate, not automatically applied to individual heads.")+'</p>';
      const solarLearning=diag.passive_solar||{};
      const solarLearningLabels={validated:tr("Validazione superata","Validation passed"),poor_validation:tr("Validazione insufficiente","Poor validation"),configure_pv_source:tr("Sorgente FV mancante","Missing PV source"),configure_missing_energy_source:tr("Storico dei generatori incompleto","Incomplete generator history"),insufficient_data:tr("Dati insufficienti","Insufficient data"),independent_model_unavailable:tr("Modello notturno non identificabile","Nighttime model unavailable"),insufficient_usable_samples:tr("Campioni validi insufficienti","Insufficient usable samples"),unidentifiable:tr("Apporto non identificabile","Gain not identifiable")};
      const solarLearningDetails='<h3>'+tr("Apporti solari passivi","Passive solar gains")+'</h3>'+detail(tr("Stato","Status"),solarLearningLabels[solarLearning.status]||"—")+detail(tr("Intervalli diurni / notturni","Day / night intervals"),String(solarLearning.day_samples??"—")+" / "+String(solarLearning.night_samples??"—"))+detail(tr("Copertura produzione FV","PV coverage"),Number.isFinite(solarLearning.coverage)?Math.round(100*solarLearning.coverage)+"%":"—")+detail(tr("Fattore termico per kWh FV","Thermal gain per PV kWh"),Number.isFinite(solarLearning.factor)?solarLearning.factor.toFixed(2):"—")+detail("MAE",validationMetric(solarLearning.mae_c))+detail(tr("Errore senza apporti solari","No-solar baseline MAE"),validationMetric(solarLearning.baseline_mae_c))+'<p>'+tr("Stima diagnostica basata sulla produzione FV, non una misura diretta del calore solare.","Diagnostic PV-based estimate, not direct measurement of solar heat.")+'</p>';
      const learning='<article class="learning"><h2>'+icon("vector-triangle")+tr("Modello termico","Thermal model")+'</h2>'+detail(tr("Coefficiente di dispersione (H)","Heat loss H"),advisory.loss_w_k!=null?Number(advisory.loss_w_k).toFixed(1)+" W/K":"—")+detail(tr("Origine del modello","Model source"),({estimated:tr("Stima iniziale","Initial estimate"),manual:tr("Configurato","Configured"),learned:tr("Appreso","Learned")})[advisory.thermal_model]||tr("Da configurare","Needs configuration"))+detail(tr("Capacità termica (C)","Thermal capacity (C)"),advisory.effective_capacity_kwh_k!=null?Number(advisory.effective_capacity_kwh_k).toFixed(2)+" kWh/K ("+(({learned:tr("appresa","learned"),manual:tr("configurata","configured"),estimated:tr("stimata","estimated")})[advisory.capacity_origin]||"—")+")":"—")+detail(tr("Errore quadratico medio (RMSE)","RMSE error"),fit.rmse_kw!=null?Number(fit.rmse_kw).toFixed(2)+" kW":"—")+detail(tr("Campioni validi","Valid samples"),fit.samples??"—")+detail(tr("Stato della calibrazione","Calibration status"),(calibrationLabels[calStatus]||val(ids.calibration)))+validationDetails+coolingDetails+zoneCoolingDetails+dynamicDetails+solarLearningDetails+qualityDetails+calibrationInputs+calibrationAction+'</article>';
      const energyData=state(ids.energy_forecast)?.attributes||{};
      const metric=(v,u)=>v==null?"—":Number(v).toFixed(2)+" "+u;
      const diagnosticRows=[
        [tr("Temperatura interna","Indoor temperature"),ids.indoor_average,advisory.diagnostic?.indoor,tr("Verifica termometri delle zone","Check zone thermometers")],
        [tr("Temperatura esterna","Outdoor temperature"),ids.outdoor_temperature,advisory.diagnostic?.outdoor,tr("Associa termometro esterno","Map outdoor thermometer")],
        [tr("Tariffa elettrica","Electricity tariff"),ids.electricity_price,advisory.diagnostic?.tariff,tr("Configura tariffa fissa o indicizzata","Configure fixed or indexed tariff")],
        [tr("Fabbisogno termico","Heat demand"),ids.heat_demand,advisory.diagnostic?.loss,tr("Configura dispersioni o abilita modello appreso","Configure heat loss or enable learned model")],
        [tr("Calibrazione","Calibration"),ids.calibration,null,tr("Verifica storico e parametri generatori","Check history and generator parameters")],
        [tr("Energia e previsioni","Energy and forecast"),ids.energy_forecast,null,tr("Verifica pannello Energia e meteo","Check Energy dashboard and weather")]
      ];
      const counterDetails=window=>{
        if (!window) return "";
        const formatTime=stamp=>Number.isFinite(stamp)
          ? new Date(stamp*1000).toLocaleString(this._hass.language,{month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"})
          : "—";
        const formatCost=value=>Number.isFinite(value)?value.toFixed(3)+" €":"—";
        const hourly=window.hourly_tariff_estimate;
        const hourlyCost=Number.isFinite(hourly?.estimated_cost_eur)
          ? formatCost(hourly.estimated_cost_eur)
          : Number.isFinite(hourly?.minimum_cost_eur)&&Number.isFinite(hourly?.maximum_cost_eur)
            ? formatCost(hourly.minimum_cost_eur)+" – "+formatCost(hourly.maximum_cost_eur)
            : "—";
        return detail(tr("Intervallo del contatore","Counter interval"),formatTime(window.start_timestamp)+" – "+formatTime(window.end_timestamp))
          +detail(tr("Consumo misurato nell’intervallo","Measured energy in interval"),metric(window.energy_kwh,"kWh"))
          +detail(tr("Costo stimato con le tariffe dell’intervallo","Estimated cost using interval rates"),hourlyCost)
          +detail(tr("Costo ricalcolato alla tariffa attuale","Cost repriced at current tariff"),formatCost(window.cost_at_current_tariff_eur));
      };
      const operatingDiagnostics='<article><h2>'+tr("Stato operativo dei generatori","Generator operating state")+'</h2>'+ (e.generators||[]).map(g=>{
        const v=advisory.heat_pump_live?.[g.id]||advisory.fuel_live?.[g.id]||{};
        const inventory=advisory.generator_inventory?.[g.id]||{};
        const rows=inventory.entities||[];
        return '<h3>'+html(g.name)+'</h3>'+detail(tr("Stato operativo","Operating state"),generatorState(g,v))+detail(tr("Entità di comando","Control entity"),g.control_entity||"—")+detail(tr("Potenza nominale utile","Rated useful output"),metric(advisory.generator_capacity?.[g.id]?.kw,"kW"))+detail(tr("Stato parametri tecnici","Technical parameter status"),advisory.generator_capacity_status?.[g.id]==="parameters_pending"?tr("Verificare potenza nominale e parametri del generatore","Check rated capacity and generator parameters"):advisory.generator_capacity_status?.[g.id]||"—")+detail(tr("Potenza termica stimata","Estimated heat output"),metric(v.heat_kw,"kW"))+detail("hvac_action",v.hvac_action||"—")+detail(tr("Entità di stato","State entity"),v.operating_entity||v.state_entity||inventory.state_entity||"—")+detail(tr("Stato combustione / attività","Burning / activity state"),v.burning_state||v.state_value||"—")+detail(tr("Sorgente della potenza","Power source"),v.power_entity||inventory.power_entity||"—")+detail(tr("Contatore energetico","Energy counter"),inventory.energy_entity||"—")+counterDetails(v.counter_window)+detail(tr("Contatori alternativi","Alternative counters"),(inventory.energy_alternatives||[]).join(", ")||"—")+detail(tr("Stato originale","Raw state"),v.operating_raw||"—")+detail("state_code",v.state_code??"—")+`<details><summary>${html(tr("Inventario delle entità","Entity inventory"))} (${rows.length})</summary>${rows.map(row=>detail(row.entity,(row.disabled?tr("Disabilitata","Disabled"):row.state??tr("Nessun valore","No state"))+(row.unit?" "+row.unit:"")+(row.device_class?" · "+row.device_class:"")+(row.state_class?" · "+row.state_class:""))).join("")}</details>`;
      }).join("")+'</article>';
      const diagnostics='<article><h2>'+tr("Esportazione diagnostica","Diagnostic export")+'</h2><p>'+tr("Il file contiene identificativi delle entità e dati di funzionamento. Controllalo prima di condividerlo.","The file includes entity identifiers and operating data. Review it before sharing.")+'</p><button data-export="'+html(e.id)+'">'+tr("Esporta diagnostica JSON","Export diagnostics JSON")+'</button> <button data-copy-diagnostics="'+html(e.id)+'">'+tr("Copia diagnostica","Copy diagnostics")+'</button></article>'+operatingDiagnostics+'<article><h2>'+tr("Diagnostica delle sorgenti","Source diagnostics")+'</h2><table><thead><tr><th>'+tr("Dato","Data")+'</th><th>'+tr("Entità / stato","Entity / state")+'</th><th>'+tr("Verifica","Check")+'</th></tr></thead><tbody>'+diagnosticRows.map(([label,id,reason,hint])=>{const s=state(id);const moduleStatus=id===ids.calibration||id===ids.energy_forecast;const ok=s&&(moduleStatus?s.state==="estimated":!["unknown","unavailable"].includes(s.state));return '<tr><td>'+html(label)+'</td><td>'+html(id||tr("Entità non registrata","Entity not registered"))+'<small style="display:block">'+html((id===ids.calibration?calibrationLabels[s?.state]:null)||s?.state||"—")+'</small></td><td>'+html(ok?tr("Dato disponibile","Data available"):reason==="ok"?tr("Controlla il registro di Home Assistant","Check Home Assistant logs"):hint)+'</td></tr>';}).join("")+'</tbody></table><p>'+tr("Se più sensori sono indisponibili contemporaneamente, verifica il registro di Home Assistant.","If multiple sensors are unavailable, check Home Assistant logs.")+'</p><a href="/config/integrations">'+tr("Apri integrazioni","Open integrations")+'</a> <a href="/config/logs">'+tr("Apri registro","Open logs")+'</a></article><article><h2>'+tr("Sorgenti energetiche","Energy sources")+'</h2>'+detail("FV",metric(energyData.pv_kw,"kW"))+detail(tr("Batteria","Battery"),metric(energyData.battery_soc,"%"))+detail(tr("Immissione","Export"),metric(energyData.export_kw,"kW"))+detail(tr("Sensore dell’indice di prezzo","Index sensor"),advisory.index_entity||"—")+detail(tr("Generatori da configurare","Generators requiring configuration"),(advisory.pending_generators||[]).map(id=>(e.generators||[]).find(g=>g.id===id)?.name||id).join(", ")||"—")+'</article>';
      const flowOrigin=k=>({measured:tr("Misurato","Measured"),balance:tr("Stimato per bilancio","Derived from balance"),unavailable:tr("Non disponibile","Unavailable")})[energyData.energy_flow_origins?.[k]]||"—";
      const energy='<article class="energy"><h2>'+icon("solar-power")+tr("Fotovoltaico e batteria","Solar PV and battery")+'</h2>'+detail(tr("Produzione fotovoltaica attuale","Current PV"),metric(energyData.pv_kw,"kW"))+detail(tr("Batteria","Battery"),metric(energyData.battery_soc,"%"))+detail(tr("Immissione in rete","Grid export"),metric(energyData.export_kw,"kW"))+detail(tr("Consumo dell’abitazione","Home consumption"),metric(energyData.home_kw,"kW"))+detail(tr("Prelievo dalla rete","Grid import"),metric(energyData.grid_net_kw==null?null:Math.max(0,energyData.grid_net_kw),"kW"))+detail(tr("Potenza batteria (+ scarica)","Battery power (+ discharge)"),metric(energyData.battery_net_kw,"kW"))+(energyData.battery_net_kw==null&&energyData.battery_magnitude_kw!=null?detail(tr("Potenza batteria (direzione sconosciuta)","Battery power (direction unknown)"),metric(energyData.battery_magnitude_kw,"kW")):"")+detail(tr("Fonte dei dati fotovoltaici","PV source"),energyData.energy_origins?.pv_kw==="energy_dashboard"?tr("Pannello Energia","Energy dashboard"):energyData.energy_origins?.pv_kw==="manual"?tr("Manuale","Manual"):energyData.energy_origins?.pv_kw==="conflicting_source"?tr("Fonti dei dati in conflitto","Conflicting source"):"—")+detail(tr("Capacità batteria","Battery capacity"),metric(energyData.battery_capacity_kwh,"kWh"))+(this._page==="energy"?detail(tr("Sensore FV rilevato","Detected PV sensor"),(energyData.energy_power_entities?.pv||[]).join(", ")||"—")+detail(tr("Sensore consumo rilevato","Detected home consumption sensor"),(energyData.energy_power_entities?.home||[]).join(", ")||"—")+detail(tr("Sensore FV manuale","Manual PV sensor"),(energyData.energy_manual_entities?.pv_power||"—")+(energyData.pv_manual_conflict?tr(" · Conflitto: sensore di consumo"," · Conflict: consumption sensor"):""))+detail(tr("Ultimo aggiornamento sorgente manuale","Manual source last update"),energyData.energy_manual_updated?.pv_power||"—")+detail(tr("Origine rete","Grid source"),flowOrigin("grid_net_kw"))+detail(tr("Origine potenza batteria","Battery power source"),flowOrigin("battery_net_kw"))+detail(tr("Sensori rete","Grid sensors"),(energyData.energy_power_entities?.grid||[]).join(", ")||"—")+detail(tr("Sensori batteria","Battery sensors"),(energyData.energy_power_entities?.battery||[]).join(", ")||"—")+detail(tr("Sensore capacità","Capacity sensor"),(energyData.energy_power_entities?.battery_capacity||[]).join(", ")||"—"):"")+'</article>';
      const priceChart=this.chart(this._history[e.id],[{id:ids.electricity_price,axis:"price",color:"#48b8ed",label:tr("Prezzo marginale (€/kWh)","Marginal price (€/kWh)")}],tr("Storico non disponibile","History unavailable"));
      const tariffs='<article class="tariffs"><h2>'+icon("lightning-bolt")+tr("Prezzo energia","Energy price")+'</h2>'+detail(tr("PUN / indice attuale","Current price index"),metric(advisory.index_price,"€/kWh"))+detail(tr("Costo marginale dell’elettricità","Marginal electricity price"),(state(ids.electricity_price)&&Number.isFinite(Number(state(ids.electricity_price).state))?Number(state(ids.electricity_price).state).toFixed(4)+" €/kWh":"—"))+detail(tr("Origine prezzo","Price source"),({index:tr("Indicizzata","Indexed"),fixed:tr("Fissa","Fixed")})[advisory.price_source]||advisory.price_source||"—")+(advisory.index_price!=null&&advisory.price_source!=="index"?'<p>'+tr("Indice rilevato: per utilizzarlo attiva la tariffa indicizzata nelle opzioni.","Index detected: enable indexed tariff in settings to use it.")+'</p>':"")+(val(ids.electricity_price)==="—"?'<p><a href="/config/integrations">'+tr("Configura tariffa elettrica","Configure electricity tariff")+'</a></p>':"")+'<h3>'+tr("Andamento delle ultime 24 ore","Last 24 hours")+'</h3>'+priceChart+'</article>';
      const history='<article class="history"><h2>'+icon("chart-line")+tr("Storico temperature e fabbisogno","Temperature and demand history")+'</h2>'+this.chart(this._history[e.id],[{id:ids.indoor_average,axis:"temp",color:"#f59e42",label:tr("Interna (°C)","Indoor (°C)")},{id:ids.outdoor_temperature,axis:"temp",color:"#48b8ed",label:tr("Esterna (°C)","Outdoor (°C)")},{id:ids.heat_demand,axis:"power",color:"#b38af3",label:tr("Fabbisogno (kW)","Demand (kW)")}],tr("Dati storici non disponibili","History unavailable"))+'</article>';
      const actions='<article class="actions"><h2>'+icon("lightning-bolt")+tr("Azioni rapide","Quick actions")+'</h2><button data-page="learning">'+tr("Modello e calibrazione","Model and calibration")+'</button><button data-page="generators">'+tr("Confronta generatori","Compare generators")+'</button><button data-page="forecast">'+tr("Previsioni e piano","Forecast and plan")+'</button><a href="/config/integrations">'+tr("Apri impostazioni","Open settings")+'</a></article>';
      const solarRows=(energyData.solar_forecast||[]).map(h=>'<tr><td>'+html(new Date(h.datetime).toLocaleString(this._hass.language,{weekday:"short",hour:"2-digit",minute:"2-digit"}))+'</td><td>'+html(metric(h.pv_kwh,"kWh"))+'</td></tr>').join("");
      const solarPanel='<article><h2>'+tr("Previsione fotovoltaica","Solar forecast")+'</h2>'+(solarRows?'<table><thead><tr><th>'+tr("Ora","Hour")+'</th><th>FV kWh</th></tr></thead><tbody>'+solarRows+'</tbody></table>':tr("Previsione non disponibile","Forecast unavailable"))+'</article>';
      const dhwData=energyData.dhw||{};
      const dhw=dhwData.entity?'<article class="dhw"><h2>'+icon("water-boiler")+tr("Acqua calda sanitaria","Domestic hot water")+'</h2>'+detail(tr("Stato","State"),dhwData.state||"—")+detail(tr("Temperatura dell’acqua","Water temperature"),metric(dhwData.temperature_c,"°C"))+detail(tr("Potenza misurata","Measured power"),metric(dhwData.power_kw,"kW"))+detail(tr("Contatore di energia","Energy meter"),metric(dhwData.energy_total_kwh,"kWh"))+detail(tr("Capacità","Capacity"),metric(dhwData.litres,"L"))+detail(tr("Energia termica teorica necessaria","Ideal heat required"),metric(dhwData.ideal_heat_kwh,"kWh"))+(dhwData.below_minimum===true?'<p>'+tr("Temperatura sotto il riferimento minimo; nessun rinvio suggerito.","Below minimum reference; no delay suggested.")+'</p>':"")+(dhwData.solar_window?detail(tr("Fascia oraria favorevole al fotovoltaico","Potential solar window"),new Date(dhwData.solar_window.start).toLocaleTimeString(this._hass.language,{hour:"2-digit",minute:"2-digit"})+" – "+new Date(dhwData.solar_window.end).toLocaleTimeString(this._hass.language,{hour:"2-digit",minute:"2-digit"}))+detail(tr("Produzione FV potenzialmente coincidente","Potential PV overlap"),metric(dhwData.solar_window.potential_pv_kwh,"kWh")):"")+'<p>'+tr("Solo suggerimenti: produzione lorda, non surplus. Nessuna modifica a termostato o cicli sanitari.","Advisory only: gross production, not surplus. No changes to thermostat or sanitation cycles.")+'</p></article>':"";
      const joint=energyData.joint_plan||{};
      const jointRows=(joint.rows||[]).map(h=>'<tr><td>'+html(new Date(h.datetime).toLocaleString(this._hass.language,{weekday:"short",hour:"2-digit",minute:"2-digit"}))+'</td><td>'+html(metric(h.pv_kwh,"kWh"))+'</td><td>'+html(metric(h.heating_kwh,"kWh"))+'</td><td>'+html(metric(h.dhw_kwh,"kWh"))+'</td><td>'+html(metric(h.grid_kwh,"kWh"))+'</td><td>'+html(metric(h.export_kwh,"kWh"))+'</td><td>'+html(metric(h.battery_soc,"%"))+'</td><td>'+html(metric(h.cost,"€"))+'</td></tr>').join("");
      const jointPanel=joint.status?'<article><h2>'+tr("Pianificazione energetica integrata","Joint energy planning")+'</h2><p>'+tr("Simulazione oraria: prezzi orari se disponibili, carico base configurato o appreso, riscaldamento già pianificato. Nessun controllo automatico.","Hourly simulation: hourly prices where available, configured or learned base load, fixed heating dispatch. No automatic control.")+'</p>'+(jointRows?detail(tr("Costo netto stimato del periodo","Estimated period net cost"),metric(joint.net_cost,"€"))+detail(tr("Orario suggerito per riscaldare l’acqua","Proposed DHW start"),joint.dhw_start?new Date(joint.dhw_start).toLocaleString(this._hass.language):"—")+'<div style="overflow:auto"><table><thead><tr><th>'+tr("Ora","Hour")+'</th><th>FV</th><th>'+tr("Risc.","Heat")+'</th><th>ACS</th><th>'+tr("Prelievo","Import")+'</th><th>'+tr("Immissione","Export")+'</th><th>SOC</th><th>€</th></tr></thead><tbody>'+jointRows+'</tbody></table></div>':html(joint.status))+'</article>':"";
      const thermal=energyData.thermal_prediction||{};
      const thermalRows=(thermal.baseline||[]).map((h,i)=>'<tr><td>'+html(new Date(h.datetime).toLocaleString(this._hass.language,{weekday:"short",hour:"2-digit",minute:"2-digit"}))+'</td><td>'+html(metric(h.outdoor_c,"°C"))+'</td><td>'+html(metric(h.unheated_end_c,"°C"))+'</td><td>'+html(metric(h.end_c,"°C"))+'</td><td>'+html(metric(thermal.preheat?.[i]?.end_c,"°C"))+'</td><td>'+html(metric(h.heat_kwh,"kWh"))+'</td><td>'+html(metric(h.solar_gain_kwh,"kWh"))+'</td><td>'+html(h.comfort_met?tr("OK","OK"):tr("Sotto la temperatura desiderata","Below target"))+'</td></tr>').join("");
      const thermalPanel=thermal.status?'<article><h2>'+tr("Previsione temperatura interna","Indoor temperature forecast")+'</h2><p>'+tr("Modello termico a zona unica, con apporti solari opzionali stimati dal FV. Il preriscaldamento è uno scenario, non un risparmio garantito.","Single-zone thermal model with optional PV-based solar gains. Preheating is a scenario, not guaranteed savings.")+'</p>'+(thermalRows?detail(tr("Capacità termica","Thermal capacity"),metric(thermal.capacity_kwh_k,"kWh/K"))+detail(tr("Costo lordo per mantenere la temperatura","Gross maintenance cost"),metric(thermal.baseline_gross_cost,"€"))+detail(tr("Costo senza apporti solari","Cost without solar gains"),metric(thermal.without_solar_gross_cost,"€"))+detail(tr("Copertura dati solari","Solar data coverage"),String(thermal.solar_gain_coverage??0)+"/"+String(thermal.solar_gain_hours??0))+detail(tr("Costo lordo del preriscaldamento","Gross preheat cost"),metric(thermal.preheat_gross_cost,"€"))+'<div style="overflow:auto"><table><thead><tr><th>'+tr("Ora","Hour")+'</th><th>'+tr("Esterno","Outdoor")+'</th><th>'+tr("Senza calore nell’ora","No heat in hour")+'</th><th>'+tr("Mantenimento","Maintain")+'</th><th>'+tr("Preriscaldamento","Preheat")+'</th><th>kWh</th><th>'+tr("Apporti solari","Solar gains")+'</th><th>Comfort</th></tr></thead><tbody>'+thermalRows+'</tbody></table></div>':html(thermal.status))+'</article>':"";
      const forecastRows=(energyData.plan||[]).map(h=>'<tr><td>'+html(new Date(h.datetime).toLocaleString(this._hass.language,{weekday:"short",hour:"2-digit",minute:"2-digit"}))+'</td><td>'+html(metric(h.outdoor_c,"°C"))+'</td><td>'+html(metric(h.heat_kw,"kW"))+'</td><td>'+html(h.generator_name||"—")+'</td><td>'+html(metric(h.cost_per_hour,"€/h"))+'</td><td>'+html(metric(h.electricity_price,"€/kWh"))+'<small>'+html(({hourly_index:tr("Orario","Hourly"),fixed:tr("Fisso","Fixed"),current_index_assumed:tr("Prezzo attuale utilizzato come stima","Current assumed")})[h.price_source]||"—")+'</small>'+'</td><td>'+html(metric(h.pv_forecast_kwh,"kWh"))+'</td><td>'+html(metric(h.potential_solar_overlap_kwh,"kWh"))+'</td></tr>').join("");
      const dispatch=energyData.dispatch_validation||{};
      const dispatchPanel=Object.keys(dispatch).length?'<article><h2>'+tr("Consumi previsti e registrati","Planned and recorded consumption")+'</h2>'+Object.entries(dispatch).map(([id,v])=>'<h3>'+html((e.generators||[]).find(g=>g.id===id)?.name||id)+'</h3>'+detail(tr("Intervalli confrontati","Compared intervals"),v.samples??0)+detail(tr("Consumo previsto","Planned input"),metric(v.predicted,v.unit))+detail(tr("Consumo registrato","Recorded input"),metric(v.observed,v.unit))+detail(tr("Scostamento consumo","Input deviation"),metric(v.deviation,v.unit))+detail(tr("Scostamento percentuale","Relative deviation"),metric(v.deviation_percent,"%"))+detail(tr("In attesa / scaduti","Pending / expired"),String(v.pending??0)+" / "+String(v.expired??0))+detail(tr("Intervalli con utilizzo non previsto","Unplanned operation intervals"),v.unplanned_intervals??0)+detail(tr("Costo previsto","Planned cost"),metric(v.planned_cost_eur,"€"))+detail(tr("Costo registrato alla tariffa prevista","Recorded input at forecast tariff"),metric(v.observed_at_issued_rate_eur,"€"))+detail(tr("Intervalli con tariffa","Priced intervals"),v.priced_samples??0)).join("")+'<p>'+tr("Confronto condizionato al piano consigliato. I contatori possono essere stimati; non rappresenta una bolletta né una misura dell’errore termico.","Comparison conditional on the advisory plan. Counters may be estimated; this is neither a bill nor a thermal model error measurement.")+'</p></article>':"";
      const verification=energyData.forecast_validation||{};
      const verificationPanel=Object.keys(verification).length?'<article><h2>'+tr("Verifica delle previsioni","Forecast verification")+'</h2>'+Object.entries(verification).map(([k,v])=>'<h3>'+html(k==="outdoor"?tr("Temperatura esterna","Outdoor temperature"):k==="pv_hour"?tr("Produzione FV oraria","Hourly PV production"):tr("Scenario temperatura interna","Indoor temperature scenario"))+'</h3>'+detail(tr("Campioni osservati","Observed samples"),v.samples??0)+detail(tr("In attesa / scaduti","Pending / expired"),String(v.pending??0)+" / "+String(v.expired??0))+detail(tr("Errore medio assoluto","MAE"),metric(v.mae??v.mae_c,v.unit||"°C"))+detail("RMSE",metric(v.rmse??v.rmse_c,v.unit||"°C"))+detail("Bias",metric(v.bias??v.bias_c,v.unit||"°C"))+Object.entries(v.lead_hours||{}).map(([h,m])=>detail(tr("Anticipo","Lead")+" "+h+" h",metric(m.mae,v.unit||"°C")+" · n="+m.samples)).join("")).join("")+'<p>'+tr("Lo scenario interno dipende dal comportamento reale dei generatori; non è una validazione isolata del modello.","Indoor scenario depends on actual generator operation; this is not isolated model validation.")+'</p></article>':"";
      const forecast='<article><h2>'+tr("Pianificazione oraria","Hourly planning")+'</h2><p>'+tr("Prezzi orari se disponibili, altrimenti prezzo corrente. La produzione FV prevista non equivale a surplus disponibile.","Hourly prices where available, otherwise current price. Forecast PV production is not available surplus.")+'</p>'+(forecastRows?'<table><thead><tr><th>'+tr("Ora","Hour")+'</th><th>°C</th><th>kW</th><th>'+tr("Generatore","Generator")+'</th><th>€/h</th><th>'+tr("Tariffa","Tariff")+'</th><th>FV kWh</th><th>'+tr("FV potenziale","Potential PV")+'</th></tr></thead><tbody>'+forecastRows+'</tbody></table>':html(val(ids.energy_forecast)))+'</article>';
      const allZones=Object.entries(this._zones[e.id]||e.zones||{});
      const names=ids=>ids.map(id=>html(state(id)?.attributes?.friendly_name||id)).join(", ");
      const zoneCards=(entries)=>entries.map(([area,z])=>{
        const model=advisory.zones?.[area]||{};
        const thermal=(model.target_c!=null?`<p>${tr("Obiettivo","Target")}: ${html(model.target_c)} °C</p>`:"")+(model.heat_demand_kw!=null?`<p>${tr("Dispersione stimata","Estimated heat loss")}: ${html(Number(model.heat_demand_kw).toFixed(2))} kW</p>`:"");
        const thermometer=z.temperature||(!z.confirmed&&z.temperature_candidates?.length===1?z.temperature_candidates[0]:null);
        if(z.outdoor) return '<article><h2>'+html(z.name)+'</h2><strong>'+html(val(thermometer))+'</strong>'+(admin?'<button data-entry="'+html(e.id)+'" data-area="'+html(area)+'">'+tr("Configura termometro","Configure thermometer")+'</button>':'')+'</article>';
        return '<article><h2>'+html(z.name)+'</h2><p>'+html(z.confirmed?tr("Configurata","Configured"):tr("Da confermare","Needs confirmation"))+'</p><strong>'+html(val(thermometer))+'</strong>'+thermal+'<p>'+tr("Termometro associato: ","Assigned thermometer: ")+(z.temperature?names([z.temperature]):"—")+'</p><p>'+tr("Termometri rilevati: ","Detected thermometers: ")+(names(z.temperature_candidates||[])||"—")+'</p><p>'+tr("Fonti di riscaldamento: ","Heating sources: ")+(names(z.confirmed?(z.sources||[]):(z.source_candidates||[]))||"—")+'</p>'+(admin?'<button data-entry="'+html(e.id)+'" data-area="'+html(area)+'">'+tr("Configura zona","Configure zone")+'</button>':'')+'</article>';
      }).join("");
      const visible=allZones.filter(([,z])=>z.temperature||(!z.confirmed&&z.temperature_candidates?.length));
      const zones='<article><h2>'+tr("Zone termiche","Heating zones")+'</h2><div class="grid">'+zoneCards(visible)+'</div>'+(visible.length?"":'<p>'+tr("Nessuna zona con termometro","No zones with thermometer")+'</p>')+'</article>';
      const grouped=Object.values(advisory.thermal_groups||{}).map(g=>'<div class="zone-row"><span>'+icon("home-group")+'</span><div><b>'+html(g.name)+'</b><small>'+html(g.areas.map(a=>(this._zones[e.id]||e.zones||{})[a]?.name||a).join(" · "))+'</small></div><b>'+html(metric(g.temperature_c,"°C"))+'</b></div>').join("");
      const compactZones='<article class="zones"><h2>'+icon("view-grid")+tr("Zone termiche","Heating zones")+'</h2>'+grouped+visible.filter(([,z])=>!z.thermal_group).map(([area,z])=>{const t=z.temperature||(!z.confirmed&&z.temperature_candidates?.length===1?z.temperature_candidates[0]:null);return '<div class="zone-row"><span>'+icon(z.outdoor?"thermometer":"home-thermometer")+'</span><div><b>'+html(z.name)+'</b>'+(!z.outdoor&&z.target_c!=null?'<small>Target: '+html(z.target_c)+' °C</small>':"")+'</div><b>'+html(val(t))+'</b></div>';}).join("")+'</article>';
      const settings='<article><h2>'+tr("Configurazione delle zone","Zone configuration")+'</h2><p>'+tr("Qui puoi configurare anche le aree senza termometro.","Configure areas without thermometers here as well.")+'</p><div class="grid">'+zoneCards(allZones)+'</div></article>';
      return '<section>'+({overview:overview+'<div class="dashboard">'+generators+compactZones+tariffs+learning+energy+history+actions+dhw+'</div>',zones,generators,learning,energy:energy+dhw,forecast:forecast+solarPanel+dhw+jointPanel+thermalPanel+verificationPanel+dispatchPanel,tariffs,history,diagnostics,settings}[this._page]||overview)+'</section>';
    }).join("");
    let modal="";
    if(this._editing){
      const {entry,area}=this._editing;
      const e=installations.find(x=>x.id===entry);
      const z=(this._zones[entry]||e?.zones||{})[area];
      if(z){
        const states=Object.values(this._hass.states);
        const name=s=>s.attributes.friendly_name||s.entity_id;
        const temps=states.filter(s=>s.entity_id.startsWith("sensor.")&&(s.attributes.device_class==="temperature"||["°C","°F"].includes(s.attributes.unit_of_measurement)||s.entity_id===z.temperature));
        const selected=z.confirmed?z.temperature:(z.temperature_candidates?.length===1?z.temperature_candidates[0]:null);
        const selectedSources=z.confirmed?(z.sources||[]):(z.source_candidates||[]);
        const configured=new Set((e.generators||[]).map(g=>g.control_entity).filter(Boolean));
        const available=states.filter(s=>(configured.has(s.entity_id)&&/^(climate|switch|script)\./.test(s.entity_id))||(s.entity_id.startsWith("climate.")&&(s.attributes.hvac_modes||[]).some(m=>["heat","heat_cool","auto"].includes(m)))||(s.entity_id.startsWith("switch.")&&s.attributes.device_class==="heater"));
        if(selected && !temps.some(s=>s.entity_id===selected)) temps.push({entity_id:selected,attributes:{friendly_name:selected}});
        const removedSources=selectedSources.filter(id=>!available.some(s=>s.entity_id===id));
        const order=(a,b)=>name(a).localeCompare(name(b));
        modal='<div class="overlay"><form class="dialog" role="dialog" aria-modal="true"><h2>'+html(z.name)+'</h2><label>'+tr("Termometro","Thermometer")+'<select name="temperature"><option value="">—</option>'+temps.sort(order).map(s=>'<option value="'+html(s.entity_id)+'" '+(selected===s.entity_id?"selected":"")+'>'+html(name(s))+'</option>').join("")+'</select></label>'+(z.outdoor?'':'<h3>'+tr("Fonti di riscaldamento","Heating sources")+'</h3><div class="choices">'+available.sort(order).map(s=>'<label><input type="checkbox" name="sources" value="'+html(s.entity_id)+'" '+(selectedSources.includes(s.entity_id)?"checked":"")+'>'+html(name(s))+'</label>').join("")+'</div>'+(removedSources.length?'<p>'+tr("Associazioni non valide escluse: ","Invalid mappings excluded: ")+html(removedSources.join(", "))+'</p>':"")+'<label>'+tr("Gruppo termico (facoltativo)","Thermal group (optional)")+'<input name="thermal_group" list="thermal-groups" maxlength="80" value="'+html(z.thermal_group||"")+'" placeholder="Open space"><datalist id="thermal-groups">'+[...new Set(Object.values(this._zones[entry]||e?.zones||{}).map(x=>x.thermal_group).filter(Boolean))].map(x=>'<option value="'+html(x)+'"></option>').join("")+'</datalist></label><label><input type="checkbox" name="include_in_reference" '+(z.include_in_reference!==false?'checked':'')+'> '+tr("Includi nella temperatura media dell’abitazione","Include in average building temperature")+'</label>')+'<p class="error" role="alert"></p><footer><button type="button" data-close>'+tr("Annulla","Cancel")+'</button><button type="submit">'+tr("Salva","Save")+'</button></footer></form></div>';
      }
    }
    this.shadowRoot.innerHTML=`<style>
      :host{display:block;color:var(--primary-text-color);background:var(--primary-background-color);font-family:var(--paper-font-body1_-_font-family,system-ui);min-height:100vh}
      main{max-width:1400px;margin:auto;padding:clamp(12px,3vw,32px)} header{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap} h1{font-size:clamp(22px,3vw,32px);margin:0} h2{font-size:17px;margin:0 0 14px} p,small{color:var(--secondary-text-color)} nav{display:flex;flex-wrap:wrap;gap:8px;margin:24px 0} button,a{font:inherit;color:var(--primary-color);background:var(--card-background-color);border:1px solid var(--divider-color);border-radius:10px;padding:10px 14px;cursor:pointer} button[aria-current=true]{background:var(--primary-color);color:var(--text-primary-color,#fff)} article{background:var(--ha-card-background,var(--card-background-color));border:1px solid var(--divider-color);border-radius:12px;padding:16px;min-width:0;margin-bottom:12px} .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,180px),1fr));gap:12px} .grid article{margin:0} strong{display:block;font-size:22px;margin-top:8px;overflow-wrap:anywhere} table{width:100%;border-collapse:collapse;text-align:left} th,td{padding:12px 4px;border-bottom:1px solid var(--divider-color);overflow-wrap:anywhere} section{margin-bottom:24px} .mode{color:var(--secondary-text-color);font-size:14px} .grid+article{margin-top:12px}  .overlay{position:fixed;inset:0;background:#0008;z-index:100;display:grid;place-items:center;padding:16px}.dialog{background:var(--card-background-color);border-radius:14px;padding:24px;width:min(480px,90vw);max-height:85vh;overflow:auto;box-sizing:border-box}.dialog select,.dialog input[name=thermal_group]{display:block;width:100%;padding:10px;margin:8px 0;background:var(--card-background-color);color:var(--primary-text-color)}.choices{max-height:40vh;overflow:auto}.choices label{display:block;padding:8px}.dialog footer{display:flex;justify-content:flex-end;gap:8px}.error{color:var(--error-color)} 
      main{max-width:1800px} header h1{display:flex;align-items:center;gap:10px} header h1 ha-icon{color:#f59e42;--mdc-icon-size:32px}
      .heading-row{display:flex;align-items:center;gap:8px;min-width:0}
      header{position:sticky;top:0;z-index:5;background:var(--primary-background-color);padding:10px 0}
      header .ha-menu{display:none;align-items:center;justify-content:center;flex:0 0 48px;width:48px;height:48px;padding:0;border:0;border-radius:50%;background:transparent;color:var(--primary-text-color);touch-action:manipulation}
      header .ha-menu.menu-visible{display:inline-flex}
      header .ha-menu:focus-visible{outline:2px solid var(--primary-color);outline-offset:2px}
      header.narrow h1{font-size:20px;line-height:1.2}
      @media(max-width:650px){header .ha-menu{display:inline-flex}header h1{font-size:20px;line-height:1.2}header .mode{font-size:12px}header{gap:4px}}
      .kpis{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:12px;margin-bottom:14px}
      .kpi{display:flex;align-items:center;gap:12px;padding:14px;border:1px solid var(--divider-color);border-radius:12px;background:var(--card-background-color);min-width:0}
      .kpi ha-icon{color:var(--tone);--mdc-icon-size:32px}.kpi strong{font-size:clamp(15px,1.6vw,24px);margin-top:4px}.kpi small{font-size:12px}.blue{--tone:#48b8ed}.orange{--tone:#f59e42}.green{--tone:#50c879}.purple{--tone:#b38af3}
      .kpi{background:color-mix(in srgb,var(--card-background-color) 91%,var(--tone))}
      .dashboard{display:grid;grid-template-columns:1.15fr 1fr 1fr;gap:14px;align-items:stretch}.dashboard article{margin:0;padding:14px}.dashboard h2{display:flex;align-items:center;gap:8px;font-size:16px}.dashboard .tariffs{grid-column:3;grid-row:1 / span 2}.dashboard .learning{grid-column:1;grid-row:2}.dashboard .energy{grid-column:2;grid-row:2}.dashboard .history{grid-column:1 / span 2}.dashboard .actions{grid-column:3}
      .rank,.zone-row,.detail{display:flex;align-items:center;gap:10px;padding:10px 0;border-bottom:1px solid var(--divider-color)}.rank:last-child,.zone-row:last-child,.detail:last-child{border-bottom:0}.rank-no{border-radius:50%;width:24px;height:24px;display:grid;place-items:center;background:var(--secondary-background-color);flex-shrink:0}.rank-name,.zone-row>div{flex:1;min-width:0;overflow-wrap:anywhere}.rank-name small,.zone-row small{display:block;margin-top:4px}.rank.best{border:1px solid #50c879;border-radius:8px;padding:8px;background:color-mix(in srgb,var(--card-background-color) 90%,#50c879)}.rank.best .rank-no{background:#50c879;color:#102018}.detail{justify-content:space-between;font-size:14px}.zone-row ha-icon{color:var(--primary-color)}.actions button,.actions a{display:block;width:100%;box-sizing:border-box;text-align:left;margin-bottom:8px;text-decoration:none}.chart{width:100%;height:auto;overflow:visible}.chart text{fill:var(--secondary-text-color);font-size:10px}.chart-grid{stroke:var(--divider-color);stroke-width:1}.legend{display:flex;gap:12px;justify-content:center;flex-wrap:wrap;font-size:12px}.legend i{display:inline-block;width:12px;height:3px;vertical-align:middle;margin-right:5px}.empty{font-size:13px;padding:16px 0} .tariffs h3{font-size:13px}
      @media(max-width:1100px){.kpis{grid-template-columns:repeat(3,minmax(0,1fr))}.dashboard{grid-template-columns:repeat(2,minmax(0,1fr))}.dashboard .tariffs,.dashboard .learning,.dashboard .energy,.dashboard .actions{grid-column:auto;grid-row:auto}.dashboard .history{grid-column:1 / -1}}
      @media(max-width:650px){main{padding:12px}.kpis{grid-template-columns:repeat(2,minmax(0,1fr))}.kpi{padding:10px;gap:7px}.kpi ha-icon{--mdc-icon-size:24px}.dashboard{grid-template-columns:1fr}.dashboard .history{grid-column:auto}nav{margin:14px 0}.rank{flex-wrap:wrap}}
      </style>
      <main><header><div class="heading-row"><button type="button" class="ha-menu" data-ha-menu aria-label="${html(tr("Apri o chiudi il menu di Home Assistant","Toggle Home Assistant menu"))}" title="${html(tr("Menu Home Assistant","Home Assistant menu"))}"><ha-icon icon="mdi:menu"></ha-icon></button><h1><ha-icon icon="mdi:fire"></ha-icon>Smart Heating Energy Manager</h1></div><span class="mode">● ${tr("Modalità consultiva · controllo disattivato","Advisory mode · control disabled")}</span></header>
      <nav>${pages.map(([k,t])=>'<button data-page="'+k+'" aria-current="'+(k===this._page)+'">'+html(t)+'</button>').join("")}</nav>
      ${this._notice?'<p role="status">'+html(this._notice)+'</p>':""}${sections||'<p>'+tr("Nessun impianto disponibile","No installation available")+'</p>'}</main>${modal}`;
    this.updateNavigation();
    this.shadowRoot.querySelector("[data-ha-menu]")?.addEventListener("click",()=>this.toggleHomeAssistantMenu());
    this.shadowRoot.querySelectorAll("button[data-page]").forEach(b=>b.addEventListener("click",()=>{this._page=b.dataset.page;this.render();}));
    this.shadowRoot.querySelectorAll("[data-export]").forEach(b=>b.addEventListener("click",()=>this.exportDiagnostics(b.dataset.export,false)));
    this.shadowRoot.querySelectorAll("[data-copy-diagnostics]").forEach(b=>b.addEventListener("click",()=>this.exportDiagnostics(b.dataset.copyDiagnostics,true)));
    this.shadowRoot.querySelectorAll("[data-calibrate]").forEach(b=>b.addEventListener("click",()=>this.calibrateNow(b.dataset.calibrate)));
    this.shadowRoot.querySelectorAll("[data-area]").forEach(b=>b.addEventListener("click",()=>this.openZone(b.dataset.entry,b.dataset.area)));
    this.shadowRoot.querySelector("[data-close]")?.addEventListener("click",()=>{this._editing=null;this.render();});
    this.shadowRoot.querySelector("form.dialog")?.addEventListener("submit",event=>{event.preventDefault();this.saveZone(event.currentTarget);});
  }
}
if (!customElements.get("smart-heating-panel")) customElements.define("smart-heating-panel",SmartHeatingPanel);
