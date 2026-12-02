import importlib.util
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location("coverage_diagnostics",Path(__file__).parents[1]/"custom_components/smart_heating_energy_manager/coverage_diagnostics.py")
m=importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

class Series:
    def __init__(self,missing=()):
        self.missing=set(missing)
    def value_at(self,t,age):
        return 20
    def average(self,a,b,age):
        return None if a in self.missing else 20
    def counter_delta(self,a,b,age):
        return None if a in self.missing else 0

class CoverageTests(unittest.TestCase):
    def test_overlapping_blockers(self):
        r=m.coverage_report(Series([0]),Series(),{"a":Series([0,1])},0,3,1,2,["a"])
        self.assertEqual(r["complete"],1)
        self.assertEqual(r["temperature_complete"],2)
        self.assertEqual(r["missing"],{"indoor":1,"generator:a":2})
        self.assertEqual(r["exclusive"],{"generator:a":1})
    def test_missing_generator(self):
        r=m.coverage_report(Series(),Series(),{},0,3,1,2,["a"])
        self.assertEqual(r["complete"],0)
        self.assertEqual(r["exclusive"],{"generator:a":3})
