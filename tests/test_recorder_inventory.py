"""Check the real sensor class policy without installing Home Assistant."""
import ast
import json
from pathlib import Path
import unittest


class RecorderInventoryTest(unittest.TestCase):
    def test_inventory_remains_live_but_does_not_crowd_out_history(self):
        path = (Path(__file__).resolve().parents[1] / "custom_components"
                / "smart_heating_energy_manager" / "sensor.py")
        tree = ast.parse(path.read_text(encoding="utf-8"))
        sensor = next(node for node in tree.body
                      if isinstance(node, ast.ClassDef) and node.name == "HeatingSensor")
        policy = next(node.value for node in sensor.body
                      if isinstance(node, ast.Assign)
                      and isinstance(node.targets[0], ast.Name)
                      and node.targets[0].id == "_unrecorded_attributes")
        self.assertEqual(ast.unparse(policy.func), "frozenset")
        excluded = frozenset(ast.literal_eval(policy.args[0]))
        self.assertTrue(any(isinstance(node, ast.Dict) and any(
            isinstance(k, ast.Constant) and k.value == "generator_inventory"
            for k in node.keys) for node in ast.walk(sensor)))
        live = {"generator_inventory": {"unit": {"entities": [
            f"sensor.example_{i}" for i in range(2000)]}},
                "indoor_sensor_count": 2, "mode": "advisory"}
        self.assertGreater(len(json.dumps(live).encode()), 16384)
        recorded = {k: v for k, v in live.items() if k not in excluded}
        self.assertEqual(recorded, {"indoor_sensor_count": 2, "mode": "advisory"})
