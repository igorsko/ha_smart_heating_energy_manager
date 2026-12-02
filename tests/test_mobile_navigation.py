"""Static contract checks for the custom panel's native navigation."""
from pathlib import Path
import unittest

PANEL = (Path(__file__).parents[1] / "custom_components" /
         "smart_heating_energy_manager" / "frontend" / "panel.js").read_text()

class MobileNavigationTests(unittest.TestCase):
    def test_native_sidebar_event(self):
        self.assertIn('new CustomEvent("hass-toggle-menu",{bubbles:true,composed:true})', PANEL)
        self.assertIn('addEventListener("click",()=>this.toggleHomeAssistantMenu())', PANEL)

    def test_layout_properties(self):
        self.assertIn("set narrow(value)", PANEL)
        self.assertIn("set showMenu(value)", PANEL)
        self.assertIn("!!this._narrow||this._showMenu===false", PANEL)
        self.assertIn("position:sticky;top:0", PANEL)

    def test_accessible_menu_button(self):
        self.assertIn('type="button" class="ha-menu" data-ha-menu aria-label=', PANEL)
        self.assertIn('icon="mdi:menu"', PANEL)
        self.assertIn("width:48px;height:48px", PANEL)

    def test_no_swipe_interception(self):
        for event in ("touchstart", "touchmove", "touchend"):
            self.assertNotIn('addEventListener("'+event+'"', PANEL)
