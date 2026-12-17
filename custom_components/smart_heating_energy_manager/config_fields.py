"""Technical form visibility and non-destructive mapping preferences."""
ENTITY_FIELDS={"state_entity","energy_entity","power_entity","fuel_rate_entity","fuel_mass_entity","level_entity"}

def generator_fields(kind):
    # Name, type and control are managed by the basic form; room temperature by zones.
    common={"efficiency","capacity_kw","enabled","energy_entity","power_entity"}
    if kind=="heat_pump":
        return common|{"cop_curve","state_entity"}
    runtime={"state_entity","manual_input_rate","active_states","inactive_states"}
    if kind=="resistance":
        return common|runtime
    if kind=="fuel":
        return common|runtime|{"fuel_price","fuel_quantity","fuel_energy_kwh","energy_is_useful_heat","fuel_mass_unit","level_rates","fuel_mass_estimated","fuel_rate_entity","fuel_mass_entity","level_entity"}
    raise ValueError("Unknown generator type")

def mapping_preferences(old, submitted, automatic, visible):
    """Keep unchanged auto suggestions dynamic; blank resets to discovery."""
    data=dict(old)
    for field in ENTITY_FIELDS & visible:
        value=submitted.get(field)
        if not value or (not old.get(field) and value==automatic.get(field)):
            data.pop(field,None)
        else:
            data[field]=value
    return data


def validate_meter_mappings(key, configured, devices, read):
    """Validate explicit electrical meters without requiring vendor/device identity."""
    units = {"energy_entity": {"Wh", "kWh", "MWh"},
             "power_entity": {"W", "kW", "MW"}}
    for field, allowed in units.items():
        entity = configured.get(field)
        if not entity:
            continue
        if not entity.startswith("sensor."):
            raise ValueError("Meter must be a sensor")
        state = read(entity)
        unit = state.attributes.get("unit_of_measurement") if state else None
        if unit is not None and unit not in allowed:
            raise ValueError("Incompatible meter unit")
        if any(other != key and entity in (g.get("energy_entity"), g.get("power_entity"))
               for other, g in devices.items()):
            raise ValueError("Meter already assigned to another generator")
    if configured.get("energy_entity") and configured.get("energy_entity") == configured.get("power_entity"):
        raise ValueError("Energy and power meters must be distinct")
