"""Regression tests for redundant configuration fields."""
import ast
import json
import unittest
from pathlib import Path

ROOT=Path(__file__).parents[1]/"custom_components/smart_heating_energy_manager"
class ConfiguratorFieldsTests(unittest.TestCase):
    def test_building_only_outdoor(self):
        tree=ast.parse((ROOT/"config_flow.py").read_text())
        node=next(n for n in ast.walk(tree) if isinstance(n,ast.AsyncFunctionDef) and n.name=="async_step_building")
        strings={n.value for n in ast.walk(node) if isinstance(n,ast.Constant) and isinstance(n.value,str)}
        self.assertNotIn("indoor",strings)
        self.assertIn("outdoor",strings)
    def test_tariff_components_do_not_reconfigure_base(self):
        tree=ast.parse((ROOT/"config_flow.py").read_text())
        node=next(n for n in ast.walk(tree) if isinstance(n,ast.AsyncFunctionDef) and n.name=="async_step_advanced_tariff")
        strings={n.value for n in ast.walk(node) if isinstance(n,ast.Constant) and isinstance(n.value,str)}
        self.assertTrue({"fixed","pun","use_index"}.isdisjoint(strings))
    def test_translations(self):
        for p in ("strings.json","translations/en.json","translations/it.json"):
            steps=json.loads((ROOT/p).read_text())["options"]["step"]
            self.assertEqual(set(steps["building"]["data"]),{"outdoor","building_area","building_profile"})
            self.assertNotIn("building_area",steps["advanced_settings"]["data"])
            self.assertIn("advanced_menu",steps["init"]["menu_options"])
            self.assertTrue({"fixed","pun","use_index"}.isdisjoint(steps["advanced_tariff"]["data"]))

    def test_generator_visibility(self):
        import runpy
        fields=runpy.run_path(str(ROOT/"config_fields.py"))["generator_fields"]
        self.assertIn("cop_curve",fields("heat_pump"))
        self.assertNotIn("fuel_price",fields("heat_pump"))
        self.assertNotIn("cop_curve",fields("resistance"))
        self.assertNotIn("fuel_mass_entity",fields("resistance"))
        self.assertIn("fuel_mass_entity",fields("fuel"))
        self.assertNotIn("cop_curve",fields("fuel"))
        for kind in ("heat_pump","resistance","fuel"):
            self.assertNotIn("kind",fields(kind))
            self.assertNotIn("control_entity",fields(kind))

    def test_mapping_preferences(self):
        import runpy
        m=runpy.run_path(str(ROOT/"config_fields.py"))
        auto={"energy_entity":"sensor.auto","power_entity":"sensor.power"}
        visible=m["generator_fields"]("heat_pump")
        self.assertNotIn("name",visible)
        self.assertNotIn("temperature_entity",visible)
        self.assertIn("state_entity",visible)
        self.assertEqual(m["mapping_preferences"]({},auto,auto,visible),{})
        self.assertEqual(m["mapping_preferences"]({},{"power_entity":"sensor.manual"},auto,visible),{"power_entity":"sensor.manual"})
        self.assertEqual(m["mapping_preferences"]({"power_entity":"sensor.manual"},{},auto,visible),{})
        self.assertEqual(m["mapping_preferences"]({"power_entity":"sensor.manual"},{"power_entity":"sensor.manual"},auto,visible),{"power_entity":"sensor.manual"})
        for kind in ("fuel","resistance"):
            self.assertIn("state_entity",m["generator_fields"](kind))

    def test_basic_generator_form_executes_without_technical_discovery(self):
        import asyncio
        from types import SimpleNamespace
        from unittest.mock import patch
        import sys
        import runpy
        tree=ast.parse((ROOT/"config_flow.py").read_text())
        node=next(n for n in ast.walk(tree) if isinstance(n,ast.AsyncFunctionDef) and n.name=="_simple_generator")
        def field(key, **kwargs):
            return key
        vol=SimpleNamespace(Optional=field,Required=field,Schema=lambda x:x)
        selector=SimpleNamespace(EntitySelector=lambda x:x,EntitySelectorConfig=lambda **x:x,
            SelectSelector=lambda x:x,SelectSelectorConfig=lambda **x:x,
            SelectSelectorMode=SimpleNamespace(DROPDOWN="dropdown"))
        ns={"vol":vol,"selector":selector,"__name__":"flow_test.config_flow","__package__":"flow_test"}
        exec(compile(ast.Module(body=[node],type_ignores=[]),"<flow>","exec"),ns)
        onboarding=SimpleNamespace(merge_basic=runpy.run_path(str(ROOT/"onboarding.py"))["merge_basic"])
        flow=SimpleNamespace(devices={},hass=SimpleNamespace(states=SimpleNamespace(get=lambda e:SimpleNamespace(name="Heater"))),
            async_show_form=lambda **kw:kw,_save=lambda:True)
        with patch.dict(sys.modules,{"flow_test.onboarding":onboarding}):
            method=ns["_simple_generator"]
            for step in ("add_generator","edit_details","confirm_discovery"):
                form=asyncio.run(method(flow,step,None,"a",{}))
                self.assertEqual(form["step_id"],step)
                self.assertEqual(set(form["data_schema"]),{"control_entity","kind","name"})
            self.assertTrue(asyncio.run(method(flow,"add_generator",{"kind":"resistance","control_entity":"climate.heater"},"a",{})))
            self.assertEqual(flow.devices["a"]["control_entity"],"climate.heater")
            form=asyncio.run(method(flow,"add_generator",{"kind":"resistance","control_entity":"climate.heater"},"b",{}))
            self.assertEqual(form["errors"],{"base":"invalid_generator"})


    def test_external_meter_validation(self):
        import runpy
        from types import SimpleNamespace
        validate=runpy.run_path(str(ROOT/"config_fields.py"))["validate_meter_mappings"]
        states={"sensor.external_energy":SimpleNamespace(attributes={"unit_of_measurement":"kWh"}),
                "sensor.external_power":SimpleNamespace(attributes={"unit_of_measurement":"W"})}
        mapping={"control_entity":"climate.heater","energy_entity":"sensor.external_energy",
                 "power_entity":"sensor.external_power"}
        validate("a",mapping,{"a":mapping},states.get)
        with self.assertRaises(ValueError):
            validate("b",mapping,{"a":mapping},states.get)
        with self.assertRaises(ValueError):
            validate("a",{"energy_entity":"sensor.external_power"},{},states.get)
        with self.assertRaises(ValueError):
            validate("a",{"power_entity":"switch.relay"},{},states.get)
        validate("a",mapping,{},lambda _:None)
