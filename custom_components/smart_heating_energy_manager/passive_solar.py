"""Diagnostic solar gain proxy, never a direct irradiance measurement."""
from math import exp, expm1, isfinite, sqrt
from .calibration import fit

def estimate(night, daylight):
    """Fit H/C on nighttime inputs, then fit solar gain on earlier daylight.
    Daylight rows are (Interval, gross PV kWh); all sets chronological.
    """
    rows = list(daylight)
    if len(rows) < 36:
        return {"status": "insufficient_data", "samples": len(rows)}

    def eligible(row):
        _, sample, pv = row
        values = (
            sample.hours, sample.indoor_start, sample.indoor_end, sample.outdoor,
            sample.stove_kwh, sample.hp_kwh, sample.resistance_kwh, pv,
        )
        return (
            all(isfinite(value) for value in values)
            and .25 <= sample.hours <= 6
            and pv >= .05
            and sample.hp_kwh == 0
            and min(sample.stove_kwh, sample.resistance_kwh) >= 0
        )

    usable = [row for row in rows if eligible(row)]
    ntest = min(len(usable), max(12, len(usable) // 4))
    train, test = usable[:len(usable) - ntest], usable[len(usable) - ntest:]
    if len(train) < 24:
        return {"status": "insufficient_usable_samples", "training_samples": len(train), "samples": len(test)}

    # Keep the nighttime fit strictly before the first validation interval.
    model = fit([sample for stamp, sample in night if stamp < test[0][0] and sample.hp_kwh == 0])
    if model is None:
        return {"status": "independent_model_unavailable", "samples": len(usable)}

    h, c = model.loss_w_k / 1000, model.capacity_kwh_k

    def terms(row):
        _, sample, pv = row
        gain = -expm1(-h * sample.hours / c) / h
        base = (
            sample.outdoor
            + (sample.indoor_start - sample.outdoor) * exp(-h * sample.hours / c)
            + gain * (sample.stove_kwh + sample.resistance_kwh) / sample.hours
        )
        return gain * pv / sample.hours, sample.indoor_end - base

    a = [terms(row) for row in train]
    z = [terms(row) for row in test]
    den=sum(x*x for x,y in a)
    if den<=1e-8:
        return {"status":"unidentifiable"}
    factor=sum(x*y for x,y in a)/den
    if not 0<factor<=10:
        return {"status":"unidentifiable","training_samples":len(a),"samples":len(z)}
    errors=[x*factor-y for x,y in z]
    mae=sum(map(abs,errors))/len(z)
    rmse=sqrt(sum(e*e for e in errors)/len(z))
    bias=sum(errors)/len(z)
    baseline=sum(abs(y) for x,y in z)/len(z)
    return {"status":"validated" if mae<=.5 and rmse<=.75 and abs(bias)<=.3 and mae<baseline else "poor_validation","factor":factor,"training_samples":len(a),"samples":len(z),"mae_c":mae,"rmse_c":rmse,"bias_c":bias,"baseline_mae_c":baseline,"method":"nighttime_non_hp_fit_pv_proxy_holdout"}

def collect(indoor,outdoor,counters,pv,darkness,daylight,start,end,step,age):
    """Use intervals with continuous recorded evidence of night or daylight."""
    from .history_input import build_intervals
    night,day=[],[]
    while start+step<=end:
        stop=start+step
        rows=build_intervals(indoor,outdoor,counters,start,stop,step,age)
        if rows:
            if darkness.counter_delta(start,stop,age)==0:
                night.append((start,rows[0]))
            elif pv and daylight.counter_delta(start,stop,age)==0:
                energy=pv.counter_delta(start,stop,age)
                if energy is not None and energy>=.05:
                    day.append((start,rows[0],energy))
        start=stop
    return night,day
