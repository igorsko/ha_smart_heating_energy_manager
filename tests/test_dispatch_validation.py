import importlib
import sys
import types
import unittest
from pathlib import Path
from datetime import datetime,timedelta,timezone
from types import SimpleNamespace

pkg=types.ModuleType("dispatch_validation_tests")
pkg.__path__=[str(Path(__file__).parents[1]/"custom_components/smart_heating_energy_manager")]
sys.modules[pkg.__name__]=pkg
m=importlib.import_module(pkg.__name__+".dispatch_validation")

class DispatchTests(unittest.TestCase):
    def setUp(self):
        self.now=datetime(2026,1,1,tzinfo=timezone.utc)
        self.start=self.now+timedelta(hours=1)
        self.end=self.start+timedelta(hours=1)
        self.mapping={"hp":{"entity":"sensor.hp","kind":"heat_pump","unit":"kWh","estimated":True},
                      "stove":{"entity":"sensor.mass","kind":"fuel","unit":"kg","estimated":True,"fuel_rate":.5}}
        self.plan={"datetime":self.start.isoformat(),"generator":"hp","heat_kw":3,"electricity_kwh":1,"electricity_price":.3,"price_source":"fixed"}

    def test_frozen_plan_and_unplanned_fuel(self):
        rows=m.issue([],self.now,self.mapping,[self.plan])
        m.issue(rows,self.now,self.mapping,[{**self.plan,"electricity_kwh":2}])
        self.assertEqual(len(rows),2)
        m.observe(rows,self.end,self.mapping,{self.end.isoformat():{"hp":.8,"stove":.4}})
        result=m.summarize(rows,self.mapping)
        self.assertEqual(result["hp"]["predicted"],1)
        self.assertAlmostEqual(result["hp"]["observed_at_issued_rate_eur"],.24)
        self.assertEqual(result["stove"]["unplanned_intervals"],1)
        self.assertAlmostEqual(result["stove"]["observed_at_issued_rate_eur"],.2)
        self.assertTrue(result["hp"]["conditional"])

    def test_missing_is_not_zero(self):
        rows=m.issue([],self.now,self.mapping,[self.plan])
        m.observe(rows,self.end+timedelta(hours=7),self.mapping,{})
        self.assertEqual(m.summarize(rows,self.mapping)["hp"]["expired"],1)
        self.assertIsNone(m.summarize(rows,self.mapping)["hp"]["observed"])

    def test_shared_alternative_rejected(self):
        devices={"a":{"kind":"heat_pump","energy_entity":"sensor.a"},
                 "b":{"kind":"heat_pump","energy_entity":"sensor.b","energy_alternatives":["sensor.a"]}}
        result=m.sources(devices,lambda _:SimpleNamespace(attributes={"unit_of_measurement":"kWh"}))
        self.assertNotIn("a",result)
        self.assertIn("b",result)

    def test_no_feasible_plan(self):
        self.assertFalse(m.issue([],self.now,self.mapping,[{**self.plan,"generator":None}]))
