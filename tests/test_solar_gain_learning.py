import importlib
import sys
import types
import unittest
from pathlib import Path
from math import exp
from unittest.mock import patch

pkg=types.ModuleType("solar_gain_learning_tests")
pkg.__path__=[str(Path(__file__).parents[1]/"custom_components/smart_heating_energy_manager")]
sys.modules[pkg.__name__]=pkg
m=importlib.import_module(pkg.__name__+".passive_solar")
cal=importlib.import_module(pkg.__name__+".calibration")

class SolarGainTests(unittest.TestCase):
    def test_missing_data(self):
        self.assertEqual(m.estimate([],[])["status"],"insufficient_data")

    def test_requires_independent_model(self):
        rows=[(i,cal.Interval(1,20,20,5,0,0,0),1) for i in range(48)]
        self.assertEqual(m.estimate([],rows)["status"],"independent_model_unavailable")

    def test_solar_factor_validation(self):
        rows=[]
        for i in range(64):
            pv=.2+(i%5)*.2
            end=5+15*exp(-.2/5)+1.5*pv*(1-exp(-.2/5))/.2
            rows.append((i,cal.Interval(1,20,end,5,0,0,0),pv))
        with patch.object(m,"fit",return_value=cal.Fit(200,5,None,0,24)):
            result=m.estimate([],rows)
        self.assertEqual(result["status"],"validated")
        self.assertAlmostEqual(result["factor"],1.5)
        self.assertLess(result["mae_c"],result["baseline_mae_c"])

    def test_future_night_excluded(self):
        s=cal.Interval(1,20,20,5,0,0,0)
        rows=[(i,s,1) for i in range(48)]
        with patch.object(m,"fit",return_value=None) as fit:
            m.estimate([(1,s),(100,s)],rows)
            self.assertEqual(fit.call_args.args[0],[s])

    def test_collect_requires_continuous_horizon_evidence(self):
        history = importlib.import_module(pkg.__name__ + ".history_input")
        darkness = history.ConfirmedOffSeries([
            history.Sample(0, 0), history.Sample(3600, None),
            history.Sample(7200, 1), history.Sample(12600, 0),
        ])
        daylight = history.ConfirmedOffSeries([
            history.Sample(0, 1), history.Sample(3600, None),
            history.Sample(7200, 0), history.Sample(12600, 1),
        ])
        interval = cal.Interval(1, 20, 20, 5, 0, 0, 0)
        pv = types.SimpleNamespace(counter_delta=lambda *_: 1)
        with patch.object(history, "build_intervals", return_value=[interval]):
            night, day = m.collect(None, None, [], pv, darkness, daylight, 0, 14400, 3600, 7200)

        self.assertEqual(night, [])
        self.assertEqual(day, [(7200, interval, 1)])

    def test_ineligible_daylight_does_not_displace_validation_samples(self):
        decay = exp(-.2 / 5)
        end = 5 + 15 * decay + 1.5 * (1 - decay) / .2
        eligible = cal.Interval(1, 20, end, 5, 0, 0, 0)
        heat_pump_on = cal.Interval(1, 20, end, 5, 0, 1, 0)
        rows = [(i, eligible if i % 2 == 0 and i < 72 else heat_pump_on, 1) for i in range(96)]

        with patch.object(m, "fit", return_value=cal.Fit(200, 5, None, 0, 24)) as fit:
            result = m.estimate([(47, eligible), (48, eligible)], rows)

        self.assertEqual(fit.call_args.args[0], [eligible])
        self.assertEqual(result["status"], "validated")
        self.assertEqual((result["training_samples"], result["samples"]), (24, 12))
        self.assertAlmostEqual(result["factor"], 1.5)
