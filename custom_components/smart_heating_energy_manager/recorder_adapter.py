"""Read-only Recorder adapter with explicit measured/manual source selection."""
from dataclasses import asdict
from datetime import timedelta
from homeassistant.components.recorder import get_instance
from homeassistant.components.recorder.history import get_significant_states
from homeassistant.util import dt as dt_util
from .calibration import fit, validate_holdout, cooling_consistency
from .history_input import Sample, Series, MeanSeries, RateSeries, ConfirmedOffSeries, AlternativeSeries, build_intervals
from .model import finite
from .fuel import parse_rates, fuel_rate_series, mass_to_units

def convert(value, unit, kind):
    n = finite(value)
    if n is None:
        return None
    if kind == "temperature":
        return n if unit == "°C" else (n-32)*5/9 if unit == "°F" else None
    factors = {"Wh": .001, "kWh": 1, "MWh": 1000} if kind == "energy" else {"W": .001,"kW":1,"MW":1000}
    return n*factors[unit] if unit in factors and n >= 0 else None

def _series(states, kind, multiplier=1):
    samples = []
    for state in states:
        value = convert(state.state, state.attributes.get("unit_of_measurement"), kind)
        samples.append(Sample(state.last_updated.timestamp(), None if value is None else value*multiplier))
    return (RateSeries if kind == "power" else Series)(samples)

def _runtime(states, g):
    rate = g.get("manual_input_rate",0)
    if g["kind"] == "fuel":
        rate *= g["fuel_energy_kwh"] * g["efficiency"]
    elif g["kind"] == "resistance":
        rate *= g["efficiency"]
    active = {s.strip() for s in g.get("active_states","").split(",") if s.strip()}
    inactive = {s.strip() for s in g.get("inactive_states","").split(",") if s.strip()}
    if not rate > 0 or not active or not inactive or active & inactive:
        return None
    return RateSeries([Sample(s.last_updated.timestamp(), rate if s.state in active else 0. if s.state in inactive else None) for s in states])

def _coverage(series,start,end,step,age):
    valid=total=0
    while start+step<=end:
        total+=1
        if series.counter_delta(start,start+step,age) is not None:
            valid+=1
        start+=step
    return valid/total if total else 0

async def async_calibrate(hass, config):
    indoor_ids=config.get("indoor_reference") or ([config["indoor"]] if config.get("indoor") else [])
    outdoor_id=config.get("outdoor_reference") or config.get("outdoor")
    if not indoor_ids or not outdoor_id:
        return {"status":"configure_temperature_sensors"}
    from homeassistant.helpers import entity_registry as er
    from .calibration_inputs import calibration_inputs
    resolved,input_report=calibration_inputs(config.get("generators",{}),er.async_get(hass).entities.values(),hass.states.get)
    devices=list(resolved.items())
    if not devices:
        return {"status":"no_generators"}
    pending=[key for key,g in devices if not input_report[key]["usable"]]
    temp_ids=set(indoor_ids+[outdoor_id])
    ids=list(dict.fromkeys(indoor_ids+[outdoor_id]+[g[k] for _,g in devices for k in ("energy_entity","power_entity","state_entity","fuel_mass_entity","level_entity","fuel_rate_entity","off_only_entity") if g.get(k)]))
    ids=list(dict.fromkeys(ids+[e for _,g in devices for e in g.get("energy_alternatives",[])]))
    ids=list(dict.fromkeys(ids+["sun.sun"]+[e for ref in config.get("cooling_references",{}).values() for e in ref["entities"]]))
    # Prefer the explicitly configured gross PV production power; otherwise use
    # the Energy dashboard's unambiguous production power mapping.
    from .energy_import import async_snapshot
    import logging
    try:
        imported=await async_snapshot(hass)
    except Exception:
        logging.getLogger(__name__).exception("Solar history source discovery failed")
        imported={}
    power_ids=imported.get("energy_power_entities",{})
    pv_ids=power_ids.get("pv",[])
    if not pv_ids:
        manual=config.get("pv_power")
        if manual and manual not in power_ids.get("home",[]) and not manual.endswith(("_consumption_ct_power","_consumption_power","_home_power")):
            pv_ids=[manual]
    pv_ids=list(dict.fromkeys(pv_ids))
    if any(e in ids or e in power_ids.get("home",[]) for e in pv_ids):
        pv_ids=[]
    ids=list(dict.fromkeys(ids+pv_ids))
    end=dt_util.utcnow()
    start=end-timedelta(days=config.get("history_days",7))
    age=config.get("history_max_age_hours",2)*3600
    step=config.get("history_interval_minutes",60)*60
    # Coverage is diagnostic; the fit requires complete joint intervals.
    def calculate():
        states=get_significant_states(hass,start-timedelta(seconds=age+7200),end,entity_ids=ids,
            include_start_time_state=True,significant_changes_only=False,minimal_response=False,no_attributes=False)
        indoor=MeanSeries([_series(states.get(e,[]),"temperature") for e in indoor_ids])
        outdoor=_series(states.get(outdoor_id,[]),"temperature")
        from .history_quality import temperature_coverage
        quality={"temperature":{e:temperature_coverage(_series(states.get(e,[]),"temperature"),start.timestamp(),end.timestamp(),step,age) for e in indoor_ids+[outdoor_id]},
                 "expected_intervals":int((end-start).total_seconds()//step)}
        counters,diagnostics,used=[],{},set()
        by_generator={}
        cooling_off={}
        for key,g in devices:
            choices=[]
            factor=g.get("efficiency",1) if g["kind"]=="resistance" else 1
            if g["kind"]!="fuel" or g.get("energy_is_useful_heat",False):
                for field,kind in (("energy_entity","energy"),("power_entity","power")):
                    entity=g.get(field)
                    if entity:
                        choices.append((field,entity,_series(states.get(entity,[]),kind,factor)))
            for entity in g.get("energy_alternatives",[]):
                choices.append(("energy_entity",entity,_series(states.get(entity,[]),"energy",factor)))
            if g["kind"]=="fuel":
                entity=g.get("fuel_mass_entity")
                if entity:
                    factor=g["fuel_energy_kwh"]*g["efficiency"]
                    samples=[]
                    for s in states.get(entity,[]):
                        value=mass_to_units(finite(s.state),s.attributes.get("unit_of_measurement"),g.get("fuel_mass_unit","kg"))
                        samples.append(Sample(s.last_updated.timestamp(),None if value is None else value*factor))
                    choices.insert(0,("fuel_mass_estimated" if g.get("fuel_mass_estimated",False) else "fuel_mass",entity,Series(samples)))
            entity=g.get("state_entity")
            if entity:
                level=g.get("level_entity")
                rates=parse_rates(g.get("level_rates",""))
                active={s.strip() for s in g.get("active_states","").split(",") if s.strip()}
                inactive={s.strip() for s in g.get("inactive_states","").split(",") if s.strip()}
                if g["kind"]=="fuel" and level and rates and active and inactive and not active & inactive and level != entity:
                    raw=lambda e:[Sample(s.last_updated.timestamp(),s.state) for s in states.get(e,[])]
                    choices.append(("level_runtime",entity,fuel_rate_series(raw(entity),raw(level),rates,active,inactive,g["fuel_energy_kwh"]*g["efficiency"],age)))
                rate_entity=g.get("fuel_rate_entity")
                if g["kind"]=="fuel" and rate_entity and rate_entity != entity and active and inactive and not active & inactive:
                    from .fuel import recorded_rate_series
                    choices.append(("recorded_fuel_rate",entity,recorded_rate_series(
                        states.get(entity,[]),states.get(rate_entity,[]),active,inactive,
                        g.get("fuel_mass_unit","kg"),g["fuel_energy_kwh"]*g["efficiency"],age)))
                manual=_runtime(states.get(entity,[]),g)
                if manual and not g.get('level_rates','').strip():
                    choices.append(("manual_runtime",entity,manual))
            priority={"fuel_mass":0,"energy_entity":1,"power_entity":2,"fuel_mass_estimated":3,"recorded_fuel_rate":4,"level_runtime":5,"manual_runtime":6}
            choices.sort(key=lambda item:priority[item[0]])
            report={}
            selected=[]
            for method,entity,series in choices:
                coverage=_coverage(series,start.timestamp(),end.timestamp(),step,age)
                report[method+":"+entity]=round(coverage,3)
                if coverage>0 and entity not in used and entity not in temp_ids:
                    selected.append((method,entity,series))
            diagnostics[key]={"coverage":report,"source":None,"entity":None}
            if g.get("off_only_entity"):
                off=g["off_only_entity"]
                # Unknown or enabled states invalidate the interval, not zero heat.
                def off_evidence(s):
                    if s.state in ("unknown","unavailable"):
                        return None
                    if g.get("_off_only_winnet"):
                        code=finite(s.attributes.get("state_code"))
                        raw=str(s.attributes.get("state_english") or s.state).strip().lower()
                        if code in (1,9) or (code is None and raw in ("spento","off","sunout")):
                            return 0.
                        if code in (2,3,4,5,6,7,8) or (code is None and raw in ("avvio","in funzione","arresto","starting","working","stop","wait_on","temp_ok","no_program","wait_time")):
                            return 1.
                        return None
                    if s.state=="off":
                        return 0.
                    return 1. if s.state in ("on","heat","cool","heat_cool","auto","dry","fan_only") else None
                observations=[Sample(s.last_updated.timestamp(),off_evidence(s)) for s in states.get(off,[])]
                # Do not bridge a Recorder outage merely because the live state is OFF.
                # Live state is not independent historical evidence.
                series=ConfirmedOffSeries(observations)
                cooling_off[key]=series
                coverage=_coverage(series,start.timestamp(),end.timestamp(),step,age)
                if coverage>0 and off not in used and off not in temp_ids:
                    selected.append(("confirmed_off_only",off,series))
                    diagnostics[key]["coverage"]["confirmed_off_only"]=round(coverage,3)
            if selected:
                used.update(item[1] for item in selected)
                combined=AlternativeSeries(item[2] for item in selected)
                diagnostics[key].update(source=selected[0][0] if len(selected)==1 else "interval_fallback",entity=", ".join(dict.fromkeys(item[1] for item in selected)))
                diagnostics[key]["coverage"]["combined"] = round(_coverage(combined,start.timestamp(),end.timestamp(),step,age),3)
                counters.append((g["kind"],combined))
                by_generator[key]=combined
        from .passive_cooling import collect, analyze
        sun=ConfirmedOffSeries([Sample(s.last_updated.timestamp(),0. if s.state=="below_horizon" else 1. if s.state=="above_horizon" else None) for s in states.get("sun.sun",[])])
        def cooling_report(temperatures):
            counts={}
            missing=[key for key,_ in devices if key not in cooling_off]
            if missing:
                return {"status":"missing_off_evidence","samples":0,"missing_generators":missing}
            rows=collect(temperatures,outdoor,cooling_off,sun,start.timestamp(),end.timestamp(),step,age,counts)
            return {**analyze(rows),"exclusions":counts,"sun_history_samples":len(sun.samples)}
        cooling=cooling_report(indoor)
        zone_cooling={}
        for key,ref in config.get("cooling_references",{}).items():
            zone_indoor=MeanSeries([_series(states.get(e,[]),"temperature") for e in ref["entities"]])
            row=cooling_report(zone_indoor)
            zone_cooling[key]={**ref,**row}
        class GrossPV:
            def __init__(self,series):
                self.series=series
            def counter_delta(self,a,b,age):
                values=[s.counter_delta(a,b,age) for s in self.series]
                return sum(values) if values and all(v is not None for v in values) else None
        pv=GrossPV([_series(states.get(e,[]),"power") for e in pv_ids]) if pv_ids else None
        solar_source = {
            "entities": pv_ids,
            "coverage": round(_coverage(pv, start.timestamp(), end.timestamp(), step, age), 3) if pv else None,
        }
        solar = {"status": "configure_pv_source", **solar_source}
        quality["generator_coverage"] = {key: row["coverage"].get("combined", 0) for key, row in diagnostics.items()}
        from .coverage_diagnostics import coverage_report
        joint=coverage_report(indoor,outdoor,by_generator,start.timestamp(),end.timestamp(),step,age,[key for key,_ in devices])
        quality["interval_blockers"]=joint
        quality["joint_temperature_intervals"]=joint["temperature_complete"]
        quality["missing_generator_history"] = [key for key, row in diagnostics.items() if row["source"] is None]
        if quality["missing_generator_history"]:
            quality.update(complete_intervals=0,complete_fraction=0)
            if pv:
                solar.update(status="configure_missing_energy_source", day_samples=0, night_samples=0)
            return {"status":"configure_missing_energy_source","generators":diagnostics,"inputs":input_report,"quality":quality,"passive_cooling":cooling,"zone_cooling":zone_cooling,"passive_solar":solar}
        intervals=build_intervals(indoor,outdoor,counters,start.timestamp(),end.timestamp(),step,age)
        quality["complete_intervals"]=len(intervals)
        quality["joint_temperature_intervals"]=sum(1 for i in range(quality["expected_intervals"]) if all(v is not None for v in (indoor.value_at(start.timestamp()+i*step,age),indoor.value_at(start.timestamp()+(i+1)*step,age),indoor.average(start.timestamp()+i*step,start.timestamp()+(i+1)*step,age),outdoor.average(start.timestamp()+i*step,start.timestamp()+(i+1)*step,age))))
        quality["complete_fraction"]=len(intervals)/quality["expected_intervals"] if quality["expected_intervals"] else 0
        if pv:
            from .passive_solar import collect as solar_collect, estimate as solar_estimate
            daylight = ConfirmedOffSeries([
                Sample(s.last_updated.timestamp(), 0. if s.state == "above_horizon" else 1. if s.state == "below_horizon" else None)
                for s in states.get("sun.sun", [])
            ])
            night,day=solar_collect(indoor,outdoor,counters,pv,sun,daylight,start.timestamp(),end.timestamp(),step,age)
            solar={**solar_estimate(night,day),"night_samples":len(night),"day_samples":len(day),**solar_source}
        if not intervals and quality["expected_intervals"]:
            quality["history_blocker"] = "no_joint_intervals"
        from .dynamic_cop import estimate, shared_sources
        shared=shared_sources(resolved)
        dynamic=estimate(intervals) if not shared else {"status":"shared_meter_unresolved","scope":"aggregate"}
        known_cop=None
        result=fit(intervals)
        if result is None:
            hp=[g for _,g in devices if g["kind"]=="heat_pump"]
            cops={g["efficiency"] for g in hp if not g.get("cop_curve")}
            if hp and len(cops)==1 and all(not g.get("cop_curve") for g in hp):
                known_cop=next(iter(cops))
                result=fit(intervals,known_cop=known_cop)
        return {"status":"estimated" if result else "insufficient_or_unidentifiable","generators":diagnostics,"inputs":input_report,"quality":quality,
                "passive_solar":solar,"dynamic_cop":dynamic,"shared_heat_pump_sources":shared,"cooling_consistency":cooling_consistency(result,cooling),"passive_cooling":cooling,"zone_cooling":zone_cooling,"indoor_reference":indoor_ids,"outdoor_reference":outdoor_id,"intervals":len(intervals),"validation":validate_holdout(intervals,known_cop=known_cop),"fit":asdict(result) if result else None,"calculated_at":end.isoformat()}
    return await get_instance(hass).async_add_executor_job(calculate)


async def recent_heat_pump_power(hass, devices, now):
    """Read a bounded history once for all missing instantaneous meters."""
    from .history_input import recent_counter_power
    meters={k:list(dict.fromkeys([e for e in [g.get("energy_entity"),*g.get("energy_alternatives",[])] if e])) for k,g in devices.items() if g.get("kind")=="heat_pump"}
    ids=list(dict.fromkeys(e for values in meters.values() for e in values))
    if not ids or "recorder" not in hass.config.components:
        return {}
    def calculate():
        states=get_significant_states(hass,now-timedelta(hours=4),now,entity_ids=ids,
            include_start_time_state=False,significant_changes_only=False,minimal_response=False,no_attributes=False)
        result={}
        for key,entities in meters.items():
            for entity in entities:
                if sum(entity in v for v in meters.values())!=1:
                    continue
                series=_series(states.get(entity,[]),"energy")
                row=recent_counter_power(series.samples,now.timestamp())
                if row:
                    result[key]={**row,"power_entity":entity}
                    break
        return result
    return await get_instance(hass).async_add_executor_job(calculate)

async def hourly_pv_actuals(hass,meters,targets):
    """Gross production counter deltas for completed hours; no net-grid proxy."""
    from .forecast_validation import timestamp
    stamps=[t for v in targets if (t:=timestamp(v)) is not None]
    if not stamps or not meters or "recorder" not in hass.config.components:
        return {}
    def calculate():
        states=get_significant_states(hass,min(stamps)-timedelta(minutes=70),max(stamps)+timedelta(minutes=10),entity_ids=meters,include_start_time_state=True,significant_changes_only=False,minimal_response=False,no_attributes=False)
        series={e:_series(states.get(e,[]),"energy") for e in meters}
        result={}
        for target in stamps:
            end=target.timestamp()
            start=end-3600
            # Require fresh endpoints and reject reset/unknown counter segments.
            values=[s.counter_delta(start,end,600) for s in series.values()]
            if values and all(v is not None for v in values):
                result[target.isoformat()]=sum(values)
        return result
    return await get_instance(hass).async_add_executor_job(calculate)


async def hourly_dispatch_actuals(hass,mapping,targets):
    """Compare counter deltas only; reject stale, missing and reset observations."""
    from .forecast_validation import timestamp
    stamps=[t for v in targets if (t:=timestamp(v)) is not None]
    if not stamps or not mapping or "recorder" not in hass.config.components:
        return {}
    ids=list({v["entity"] for v in mapping.values()})
    def calculate():
        states=get_significant_states(hass,min(stamps)-timedelta(minutes=70),max(stamps),entity_ids=ids,include_start_time_state=True,significant_changes_only=False,minimal_response=False,no_attributes=False)
        series={}
        for key,source in mapping.items():
            samples=states.get(source["entity"],[])
            if source["unit"]=="kg":
                series[key]=Series([Sample(s.last_updated.timestamp(),finite(s.state) if s.attributes.get("unit_of_measurement")=="kg" else None) for s in samples])
            else:
                series[key]=_series(samples,"energy")
        return {t.isoformat():{key:s.counter_delta(t.timestamp()-3600,t.timestamp(),600) for key,s in series.items()} for t in stamps}
    return await get_instance(hass).async_add_executor_job(calculate)
