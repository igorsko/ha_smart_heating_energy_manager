"""Compare recommended dispatch to observed input; never claim causal model error."""
from datetime import timedelta
from hashlib import sha256
import json
from .forecast_validation import timestamp, number

def sources(devices, read):
    result={}
    owners={}
    for key,g in devices.items():
        if g.get("kind") not in ("fuel","heat_pump","resistance") or not g.get("enabled",True):
            continue
        for entity in set(filter(None,[g.get("energy_entity"),g.get("fuel_mass_entity"),*g.get("energy_alternatives",[])])):
            owners.setdefault(entity,set()).add(key)
    for key,g in devices.items():
        if not g.get("enabled",True) or g.get("kind") not in ("fuel","heat_pump","resistance"):
            continue
        kind=g.get("kind")
        field="fuel_mass_entity" if kind=="fuel" else "energy_entity"
        entity=g.get(field)
        if not entity:
            continue
        state=read(entity)
        unit=state.attributes.get("unit_of_measurement") if state else None
        if unit not in (("kg",) if kind=="fuel" else ("Wh","kWh","MWh")):
            continue
        row={"entity":entity,"kind":kind,"unit":"kg" if kind=="fuel" else "kWh",
             "estimated":bool(g.get("fuel_mass_estimated")) if kind=="fuel" else True,
             "fuel_rate":number(g.get("fuel_price"))/number(g.get("fuel_quantity")) if kind=="fuel" and number(g.get("fuel_price")) is not None and (number(g.get("fuel_quantity")) or 0)>0 and g.get("fuel_mass_unit","kg")=="kg" else None}
        result[key]=row

    return {k:v for k,v in result.items() if len(owners[v["entity"]])==1}

def identity(mapping):
    return sha256(json.dumps(mapping,sort_keys=True).encode()).hexdigest()

def issue(rows,now,mapping,plan):
    ref=identity(mapping)
    keys={(r["reference"],r["target"],r["generator"]) for r in rows}
    for p in plan:
        start=timestamp(p.get("datetime"))
        if start is None or start.minute or start.second or start.microsecond or not timedelta(minutes=45)<=start-now<=timedelta(hours=23):
            continue
        if p.get("generator") is None and p.get("heat_kw")!=0:
            continue
        end=start+timedelta(hours=1)
        for key,source in mapping.items():
            selected=key==p.get("generator")
            quantity=number(p.get("fuel_kg") if source["kind"]=="fuel" else p.get("electricity_kwh")) if selected else 0
            if quantity is None or quantity<0:
                continue
            rate=number((p.get("fuel_price_per_kg") if selected else source.get("fuel_rate")) if source["kind"]=="fuel" else p.get("electricity_price"))
            k=(ref,end.isoformat(),key)
            if k in keys:
                continue
            keys.add(k)
            rows.append({"reference":ref,"target":k[1],"generator":key,"issued":now.isoformat(),
                         "source":source,"prediction":quantity,"selected":selected,"rate":rate,
                         "price_source":"configured_fuel" if source["kind"]=="fuel" else p.get("price_source"),"status":"pending"})
    return rows

def observe(rows,now,mapping,actuals):
    ref=identity(mapping)
    for r in rows:
        if r["status"]!="pending":
            continue
        target=timestamp(r["target"])
        if target is None or r["reference"]!=ref:
            r["status"]="expired"
        elif target<=now:
            actual=number(actuals.get(r["target"],{}).get(r["generator"]))
            if actual is not None and actual>=0 and now-target<=timedelta(hours=6):
                r.update(status="observed",actual=actual)
            elif now-target>timedelta(hours=6):
                r["status"]="expired"
    cutoff=now-timedelta(days=30)
    return [r for r in rows if (timestamp(r["target"]) or cutoff)>=cutoff][-6000:]

def summarize(rows,mapping):
    ref=identity(mapping)
    result={}
    for key,source in mapping.items():
        relevant=[r for r in rows if r["reference"]==ref and r["generator"]==key]
        observed=[r for r in relevant if r["status"]=="observed"]
        rated=[r for r in observed if number(r.get("rate")) is not None]
        result[key]={"unit":source["unit"],"estimated":source["estimated"],"entity":source["entity"],
                     "samples":len(observed),"pending":sum(r["status"]=="pending" for r in relevant),
                     "expired":sum(r["status"]=="expired" for r in relevant),
                     "predicted":sum(r["prediction"] for r in observed) if observed else None,
                     "observed":sum(r["actual"] for r in observed) if observed else None,
                     "unplanned_intervals":sum(not r["selected"] and r["actual"]>0 for r in observed),
                     "deviation":sum(r["actual"]-r["prediction"] for r in observed) if observed else None,
                     "deviation_percent":100*sum(r["actual"]-r["prediction"] for r in observed)/sum(r["prediction"] for r in observed) if sum(r["prediction"] for r in observed)>0 else None,
                     "price_sources":sorted({r.get("price_source") or "unknown" for r in rated}),
                     "priced_samples":len(rated),
                     "planned_cost_eur":sum(r["prediction"]*r["rate"] for r in rated) if rated else None,
                     "observed_at_issued_rate_eur":sum(r["actual"]*r["rate"] for r in rated) if rated else None,
                     "conditional":True}
    return result
