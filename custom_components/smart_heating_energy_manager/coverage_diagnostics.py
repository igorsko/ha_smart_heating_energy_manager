"""Read-only interval evidence, with overlapping and exclusive blocker counts."""
from collections import Counter

def coverage_report(indoor,outdoor,sources,start,end,step,age,expected_ids):
    if step<=0:
        raise ValueError("Invalid interval")
    missing=Counter()
    exclusive=Counter()
    combinations=Counter()
    complete=total=temperature_complete=0
    while start+step<=end:
        stop=start+step
        blocked=[]
        if any(v is None for v in (indoor.value_at(start,age),indoor.value_at(stop,age),indoor.average(start,stop,age))):
            blocked.append("indoor")
        if outdoor.average(start,stop,age) is None:
            blocked.append("outdoor")
        if not blocked:
            temperature_complete+=1
        for key in expected_ids:
            source=sources.get(key)
            if source is None or source.counter_delta(start,stop,age) is None:
                blocked.append("generator:"+key)
        total+=1
        if not blocked:
            complete+=1
        else:
            missing.update(blocked)
            combinations[tuple(sorted(blocked))]+=1
            if len(blocked)==1:
                exclusive.update(blocked)
        start=stop
    return {"examined":total,"complete":complete,"temperature_complete":temperature_complete,
            "missing":dict(missing),"exclusive":dict(exclusive),
            "combinations":[{"blockers":list(keys),"intervals":n} for keys,n in combinations.most_common(10)]}
