# Module map

Made from the source by `testing/module-map/build.mjs`: do not edit by hand. What each file does in detail: [CODEMAP.md](CODEMAP.md). The engines: [ENGINES.md](ENGINES.md).

The browser scripts share one global scope, so a link means "this file uses a name that the other file declares". A link made only at run time (a name built from text, an event) is not seen.

## Blocks

| Block | Files | Uses (links) | Used by (links) |
|---|---|---|---|
| Help | 10 | Distribution boards (2), Plan drawing (2), Street and road lighting (1), Quantities and prices (1) | Single line diagram (1), Results, issues and reports (1) |
| Overhead lines | 17 | Single line diagram (4), Results, issues and reports (2), Plan drawing (2), WiFi and CCTV (1), Network studies (1), Cables (1) | Network studies (7), Faults and arc flash (3), Single line diagram (2), Cables (2), Plan drawing (1) |
| Solar and batteries | 19 | Plan drawing (24), Site, rooms and walls (5), Results, issues and reports (3), Network studies (3), Single line diagram (1) | Plan drawing (16), Site, rooms and walls (6), Results, issues and reports (5), Quantities and prices (4) |
| Street and road lighting | 19 | Plan drawing (20), Reticulation and auto layout (12), Cables (4), Indoor, area and sports lighting (3), Results, issues and reports (2) | Plan drawing (13), Indoor, area and sports lighting (9), Results, issues and reports (8), Reticulation and auto layout (7), Quantities and prices (2), Accounts, sharing and libraries (2), Cables (1), Help (1) |
| Indoor, area and sports lighting | 24 | Plan drawing (40), Street and road lighting (9), Site, rooms and walls (8), Results, issues and reports (3), Single line diagram (1) | Plan drawing (11), Results, issues and reports (7), Site, rooms and walls (7), WiFi and CCTV (3), Street and road lighting (3), Accounts, sharing and libraries (1), Building services design (1) |
| WiFi and CCTV | 8 | Plan drawing (10), Site, rooms and walls (6), Indoor, area and sports lighting (3), Results, issues and reports (2) | Plan drawing (10), Site, rooms and walls (7), Quantities and prices (1), Overhead lines (1) |
| Earthing and lightning | 8 | Single line diagram (1), Results, issues and reports (1), Faults and arc flash (1) | Network studies (2), Single line diagram (1), Results, issues and reports (1) |
| Protection and curves | 34 | Single line diagram (6), Network studies (2), Results, issues and reports (1), Faults and arc flash (1) | Single line diagram (5), Results, issues and reports (4), Faults and arc flash (3), Network studies (3), Distribution boards (2), Cables (1), Reticulation and auto layout (1), Accounts, sharing and libraries (1) |
| Cables | 11 | Single line diagram (5), Distribution boards (2), Faults and arc flash (2), Overhead lines (2), Network studies (2), Protection and curves (1), Reticulation and auto layout (1), Quantities and prices (1), Street and road lighting (1), Results, issues and reports (1) | Single line diagram (9), Reticulation and auto layout (9), Distribution boards (6), Quantities and prices (4), Street and road lighting (4), Results, issues and reports (3), Network studies (3), Plan drawing (2), Accounts, sharing and libraries (2), Faults and arc flash (2), Overhead lines (1) |
| Distribution boards | 17 | Single line diagram (11), Cables (6), Results, issues and reports (5), Protection and curves (2), Plan drawing (2), Network studies (2), Quantities and prices (1), Building services design (1), Faults and arc flash (1) | Results, issues and reports (10), Single line diagram (6), Network studies (6), Quantities and prices (5), Reticulation and auto layout (4), Building services design (3), Cables (2), Help (2), Faults and arc flash (2), Plan drawing (1) |
| Reticulation and auto layout | 29 | Plan drawing (58), Cables (9), Results, issues and reports (8), Street and road lighting (7), Single line diagram (4), Distribution boards (4), Quantities and prices (1), Site, rooms and walls (1), Building services design (1), Protection and curves (1), Faults and arc flash (1), Network studies (1) | Plan drawing (42), Street and road lighting (12), Results, issues and reports (8), Quantities and prices (2), Building services design (2), Cables (1), Accounts, sharing and libraries (1), Site, rooms and walls (1) |
| Building services design | 8 | Plan drawing (10), Site, rooms and walls (6), Distribution boards (3), Reticulation and auto layout (2), Indoor, area and sports lighting (1), Single line diagram (1) | Plan drawing (13), Quantities and prices (1), Distribution boards (1), Reticulation and auto layout (1), Site, rooms and walls (1) |
| Site, rooms and walls | 11 | Plan drawing (34), Indoor, area and sports lighting (7), WiFi and CCTV (7), Solar and batteries (6), Results, issues and reports (2), Reticulation and auto layout (1), Building services design (1) | Plan drawing (18), Indoor, area and sports lighting (8), WiFi and CCTV (6), Building services design (6), Solar and batteries (5), Reticulation and auto layout (1) |
| Plan drawing | 23 | Reticulation and auto layout (42), Site, rooms and walls (18), Solar and batteries (16), Street and road lighting (13), Building services design (13), Indoor, area and sports lighting (11), WiFi and CCTV (10), Accounts, sharing and libraries (3), Single line diagram (3), Cables (2), Quantities and prices (1), Results, issues and reports (1), Distribution boards (1), Overhead lines (1) | Reticulation and auto layout (58), Indoor, area and sports lighting (40), Site, rooms and walls (34), Solar and batteries (24), Street and road lighting (20), WiFi and CCTV (10), Building services design (10), Results, issues and reports (8), Accounts, sharing and libraries (5), Quantities and prices (4), Distribution boards (2), Help (2), Overhead lines (2) |
| Network studies | 42 | Faults and arc flash (16), Results, issues and reports (15), Overhead lines (7), Single line diagram (6), Distribution boards (6), Protection and curves (3), Cables (3), Earthing and lightning (2) | Results, issues and reports (17), Single line diagram (5), Faults and arc flash (4), Solar and batteries (3), Cables (2), Distribution boards (2), Protection and curves (2), Accounts, sharing and libraries (1), Overhead lines (1), Reticulation and auto layout (1) |
| Faults and arc flash | 5 | Network studies (4), Protection and curves (3), Overhead lines (3), Distribution boards (2), Cables (2) | Network studies (16), Cables (2), Distribution boards (1), Protection and curves (1), Earthing and lightning (1), Results, issues and reports (1), Reticulation and auto layout (1), Single line diagram (1) |
| Single line diagram | 20 | Cables (9), Results, issues and reports (7), Distribution boards (6), Network studies (5), Protection and curves (5), Overhead lines (2), Help (1), Earthing and lightning (1), Faults and arc flash (1) | Distribution boards (11), Results, issues and reports (8), Network studies (6), Protection and curves (6), Cables (5), Accounts, sharing and libraries (5), Reticulation and auto layout (4), Overhead lines (4), Plan drawing (3), Earthing and lightning (1), Building services design (1), Indoor, area and sports lighting (1), Solar and batteries (1) |
| Quantities and prices | 4 | Distribution boards (5), Plan drawing (4), Solar and batteries (4), Cables (4), Accounts, sharing and libraries (4), Street and road lighting (2), Reticulation and auto layout (2), Building services design (1), WiFi and CCTV (1), Results, issues and reports (1) | Results, issues and reports (5), Accounts, sharing and libraries (3), Cables (1), Distribution boards (1), Help (1), Plan drawing (1), Reticulation and auto layout (1) |
| Results, issues and reports | 15 | Network studies (17), Distribution boards (10), Single line diagram (8), Reticulation and auto layout (8), Plan drawing (8), Street and road lighting (8), Indoor, area and sports lighting (7), Quantities and prices (5), Solar and batteries (5), Protection and curves (4), Cables (3), Earthing and lightning (1), Help (1), Faults and arc flash (1), Accounts, sharing and libraries (1) | Network studies (15), Reticulation and auto layout (8), Single line diagram (7), Distribution boards (5), Solar and batteries (3), Indoor, area and sports lighting (3), WiFi and CCTV (2), Overhead lines (2), Street and road lighting (2), Site, rooms and walls (2), Quantities and prices (1), Cables (1), Earthing and lightning (1), Plan drawing (1), Protection and curves (1) |
| Accounts, sharing and libraries | 23 | Plan drawing (5), Single line diagram (5), Quantities and prices (3), Street and road lighting (2), Cables (2), Reticulation and auto layout (1), Indoor, area and sports lighting (1), Network studies (1), Protection and curves (1) | Quantities and prices (4), Plan drawing (3), Results, issues and reports (1) |
| App core | 35 |  | almost every block |
| Shared screen tools | 6 |  | almost every block |

## Help

The help articles and step-by-step guides.

| File | What it is | Used by | Uses, outside the core |
|---|---|---|---|
| `field-help.js` | Plain-language field explainers | 1 files |  |
| `help-cables.js` | Help articles: cables & circuits | 0 files | `help.js` |
| `help-design.js` | Help articles: reticulation, building & plans | 0 files | `help.js` |
| `help-dynamics.js` | Help articles: motors, stability & power quality | 0 files | `help.js` |
| `help-faults.js` | Help articles: short circuit & faults | 0 files | `help.js` |
| `help-flow.js` | Help articles: load flow & network studies | 0 files | `help.js` |
| `help-guides.js` | Illustrated how-to guides (Help ▸ Guides) | 3 files | `help.js`, `schedules.js`, `schedule-mobile.js`, `plan.js`, `plan-tools.js`, `streetlight.js`, `quote.js` |
| `help-protect.js` | Help articles: protection & safety | 0 files | `help.js` |
| `help-workflow.js` | Help articles: studies, scenarios & logic | 0 files | `help.js` |
| `help.js` | Help reference viewer | 8 files | `help-guides.js` |

## Overhead lines

Line impedance, rating, sag, line profile, pole placing, 3D line view.

| File | What it is | Used by | Uses, outside the core |
|---|---|---|---|
| `line-3d.js` | 3D view of a line profile | 1 files | `line-profile.js`, `line-terrain.js`, `line-geometry.js` |
| `line-geometry.js` | Overhead line geometry | 3 files | `canvas.js`, `properties.js`, `analysis/line_geometry.py`, `analysis/line_rating.py`, `analysis/line_sag.py` |
| `line-points.js` | Survey point lists (CSV) | 2 files |  |
| `line-profile-report.js` | Line profile report | 1 files | `cctv-report.js`, `deliverables.js`, `line-profile.js` |
| `line-profile.js` | Line profile | 5 files | `line-3d.js`, `line-terrain.js`, `line-points.js`, `deliverables.js`, `line-profile-report.js`, `line-geometry.js`, `canvas.js`, `properties.js` and 3 more |
| `line-terrain.js` | Ground from a survey (DXF, or a CSV point list by line-points.js) | 2 files | `line-points.js`, `line-profile.js`, `analysis/dxf_worker.py` |
| `analysis/line_charging.py` | Line capacitance in the studies | 5 files | `analysis/network_parts.py` |
| `analysis/line_coupling.py` | Zero-sequence mutual coupling between parallel overhead circuits | 2 files |  |
| `analysis/line_geometry.py` | Overhead line constants from pole-top geometry | 6 files | `analysis/overhead_library.py` |
| `analysis/line_loads.py` | Load cases of an overhead line on its profile | 2 files | `analysis/line_structures.py` |
| `analysis/line_profile.py` | Overhead line on a ground profile | 3 files | `analysis/line_loads.py`, `analysis/line_rating.py`, `analysis/line_sag.py` |
| `analysis/line_rating.py` | Current rating of a bare overhead conductor from its heat balance | 7 files | `analysis/conductor_temp.py`, `analysis/overhead_library.py` |
| `analysis/line_sag.py` | Single-span sag, tension and ground clearance of an overhead line | 4 files | `analysis/line_rating.py` |
| `analysis/line_spotting.py` | Automatic placing of the intermediate poles of a line profile | 2 files | `analysis/line_loads.py`, `analysis/line_profile.py`, `analysis/line_rating.py`, `analysis/line_sag.py`, `analysis/line_structures.py` |
| `analysis/line_structures.py` | Structure strength limits for the line profile (wind span, weight span, span for conductor… | 4 files |  |
| `analysis/line_terrain.py` | Levels in a survey DXF | 1 files | `analysis/plan_dxf.py` |
| `analysis/overhead_library.py` | Overhead conductor library | 3 files |  |

## Solar and batteries

Solar roofs and arrays on the plan, solar design, battery sizing.

| File | What it is | Used by | Uses, outside the core |
|---|---|---|---|
| `battsizing.js` | Battery Sizing & Discharge screen | 2 files | `resultspanel.js`, `voltage-stability.js`, `analysis/battery_sizing.py` |
| `plan-solar-array.js` | Place a solar array on the plan | 15 files | `plan-solar.js`, `plan.js`, `plan-engine.js`, `solar.js`, `roof3d.js`, `plan-solar-ground.js`, `solar-bar.js`, `roof-planes.js` and 3 more |
| `plan-solar-ground.js` | Ground-mounted solar arrays | 8 files | `plan-solar.js`, `roof3d.js`, `plan-engine.js`, `plan-solar-array.js`, `solar.js`, `plan-tools.js`, `plan-dxf-import.js`, `roof-editor.js` and 1 more |
| `plan-solar.js` | The roofs a solar array may use, drawn or detected on the plan | 16 files | `plan-engine.js`, `plan.js`, `solar.js`, `plan-solar-ground.js`, `roof-editor.js`, `roof3d.js`, `solar-bar.js`, `plan-solar-array.js` and 3 more |
| `roof-editor.js` | The Plan tab's roof editor | 9 files | `plan-solar.js`, `roof3d.js`, `plan-engine.js`, `solar-bar.js`, `plan-tools.js`, `plan-roomdetect.js`, `solar.js`, `plan-solar-array.js` and 4 more |
| `roof-planes.js` | The planes of a roof over a footprint, and the modules laid on them | 5 files | `roof3d.js`, `plan-roomdetect.js` |
| `roof3d.js` | The plan's solar roofs in 3D (View3D), with the modules laid out on them | 8 files | `plan-engine.js`, `plan-solar.js`, `solar.js`, `roof-planes.js`, `plan-solar-ground.js`, `plan.js`, `plan-roomdetect.js`, `plan-solar-array.js` and 2 more |
| `solar-bar.js` | Solar toolbar on the plan | 9 files | `plan-tools.js`, `roof3d.js`, `plan-roomdetect.js`, `roof-editor.js`, `solar-report.js`, `plan-solar.js`, `plan-solar-array.js`, `plan.js` and 5 more |
| `solar-import.js` | Reads PVsyst module (.PAN) and inverter (.OND) files and CSV tables into Solar library entries | 1 files |  |
| `solar-report.js` | The Solar PV report as a view of its own | 5 files | `solar.js`, `plan.js`, `roof-editor.js`, `solar-bar.js`, `plan-engine.js`, `plan-solar.js`, `plan-solar-array.js` |
| `solar.js` | Solar PV design | 14 files | `plan.js`, `plan-solar.js`, `plan-solar-array.js`, `solar-report.js`, `solar-bar.js`, `plan-engine.js`, `plan-solar-ground.js`, `solar-import.js` and 8 more |
| `analysis/backup_autonomy.py` | Backup supply adequacy & battery autonomy study | 3 files | `analysis/loadflow.py` |
| `analysis/battery_sizing.py` | Battery sizing & discharge analysis | 2 files | `analysis/backup_autonomy.py`, `analysis/loadflow.py` |
| `analysis/pv_data.py` | Default PV module and inverter library (generic reference parts, not named products) | 5 files |  |
| `analysis/pvgis_tmy.py` | PVGIS typical meteorological year (hourly) by latitude / longitude, cached | 1 files |  |
| `analysis/solar_hourly.py` | Hourly PV energy model on a PVGIS typical year (8760 h) | 1 files | `analysis/pv_data.py` |
| `analysis/solar_irradiance_data.py` | Sunshine data by place | 3 files |  |
| `analysis/solar_pv.py` | Solar PV design engine - phase 1 (size and yield) plus string checks and row spacing | 4 files | `analysis/pv_data.py`, `analysis/pvgis_tmy.py`, `analysis/solar_hourly.py`, `analysis/solar_irradiance_data.py` |
| `analysis/solar_report.py` | Solar PV design report (PDF) | 2 files | `analysis/pdf_reports.py`, `analysis/pv_data.py` |

## Street and road lighting

Road plan, road lighting design and street-lighting circuits.

| File | What it is | Used by | Uses, outside the core |
|---|---|---|---|
| `road3d.js` | Road plan in 3D | 1 files | `roadplan.js` |
| `roadlight-report.js` | Road lighting design report | 1 files | `roadlight.js`, `deliverables.js` |
| `roadlight.js` | Road lighting design (Street lighting › Lighting design) | 10 files | `streetlight.js`, `roadsections.js`, `roadsections-ui.js`, `roadlight-report.js`, `photoview.js`, `analysis/road_lighting.py`, `analysis/photometry.py` |
| `roadplan-circuits.js` | Road plan › Street-lighting circuits and cables | 1 files | `roadplan.js`, `roadlight.js`, `streetlight.js`, `cablelib.js`, `plan-engine.js` |
| `roadplan-kerbs.js` | Roads from kerb lines | 2 files | `roadplan.js`, `plan-kerbs.js` |
| `roadplan-optimise.js` | Road pole layout | 1 files | `roadplan.js`, `roadlight.js`, `analysis/road_plan.py` |
| `roadplan-reserve.js` | Road plan › Roads from road reserve | 1 files | `plan-reserve-ui.js`, `roadplan.js`, `plan-reserve.js`, `roadplan-kerbs.js` |
| `roadplan-siteplan.js` | Road plan › roads from the site plan (RoadSitePlan) | 1 files | `roadsections.js`, `plan-reserve.js`, `roadplan.js`, `plan.js`, `plan-defs.js`, `plan-dxf-import.js` |
| `roadplan.js` | Road plan (Street lighting › Road plan) | 19 files | `streetlight.js`, `roadlight.js`, `roadsections.js`, `plan.js`, `roadplan-siteplan.js`, `roadplan-reserve.js`, `road3d.js`, `plan-dxf-import.js` and 5 more |
| `roadsections-ui.js` | Road sections page | 5 files | `plan.js`, `roadsections.js`, `plan-layout-ui.js`, `roadlight.js`, `roadplan.js`, `plan-engine.js`, `plan-ui.js`, `plan-defs.js` and 3 more |
| `roadsections.js` | Road section library | 18 files | `plan-sections.js`, `plan-defs.js`, `plan-engine.js` |
| `sl-diagram.js` | Street lighting circuit diagram (read-only schematic) | 1 files | `streetlight.js`, `cablelib.js`, `dxfwriter.js` |
| `sl-layout-ui.js` | Street lighting layout: screen | 4 files | `plan-engine.js`, `streetlight.js`, `roadsections.js`, `plan-sides-ui.js`, `sl-layout.js`, `plan.js`, `plan-defs.js`, `cablelib.js` and 5 more |
| `sl-layout.js` | Street lighting layout: calculation | 1 files |  |
| `streetlight.js` | Street lighting workspace (Reticulation) | 20 files | `roadlight.js`, `roadplan.js`, `cablelib.js`, `retic.js`, `sl-diagram.js`, `plan.js`, `plan-sync.js`, `roadplan-circuits.js` and 2 more |
| `analysis/road_lighting.py` | Road lighting: EN 13201-3 photometric calculation on a road cross-section | 9 files | `analysis/road_rtables.py` |
| `analysis/road_plan.py` | Road lighting on a plan | 3 files | `analysis/road_lighting.py`, `analysis/room_lighting.py` |
| `analysis/road_rtables.py` | CIE standard road-surface reduced luminance coefficient tables (r-tables) | 1 files |  |
| `analysis/street_lighting.py` | Street lighting circuit calculation (Reticulation › Street lighting) | 3 files |  |

## Indoor, area and sports lighting

Rooms, outdoor areas, sports fields, emergency and obtrusive light.

| File | What it is | Used by | Uses, outside the core |
|---|---|---|---|
| `area3d.js` | Outdoor area in 3D | 1 files | `areacalc.js`, `sportslight.js`, `plan-defs.js`, `plan-engine.js`, `roomcalc.js`, `plan.js`, `plan-space.js`, `sports3d.js` |
| `areacalc.js` | Plan › Lighting for outdoor areas and perimeters | 9 files | `plan-defs.js`, `plan-engine.js`, `plan-space.js`, `photolib.js`, `sportslight.js`, `roomcalc.js`, `plan.js`, `roomlighting.js` and 1 more |
| `emergcalc.js` | Emergency lighting | 5 files | `roomlighting.js`, `plan-defs.js`, `plan-engine.js`, `photolib.js`, `roomcalc.js`, `plan.js`, `stairlight.js`, `analysis/emergency_lighting.py` |
| `light3d.js` | Room in 3D | 5 files | `plan-engine.js`, `lightws.js`, `plan.js`, `roomlighting.js`, `roomsection.js`, `stairlight.js`, `plan-defs.js`, `photolib.js` and 5 more |
| `lightreport.js` | Lighting report | 6 files | `sportslight.js`, `areacalc.js`, `roomlighting.js`, `roomcalc.js`, `obtrusive.js`, `plan-defs.js`, `emergcalc.js`, `plan-engine.js` and 7 more |
| `lightsection.js` | Room section with light curves | 3 files | `roomlighting.js`, `roomsection.js`, `plan-engine.js`, `roomcalc.js`, `photolib.js`, `photoview.js` |
| `lightws.js` | Lighting workspace | 20 files | `plan-tools.js`, `plan-ui.js`, `sportslight.js`, `plan-engine.js`, `photolib.js`, `plan.js`, `roomcalc.js`, `issues.js` and 10 more |
| `obtrusive.js` | Lighting › Obtrusive light (EN 12464-2:2024 §5.5) | 4 files | `plan-engine.js`, `areacalc.js`, `photolib.js`, `roomcalc.js`, `plan.js`, `roomlighting.js`, `analysis/obtrusive_light.py` |
| `photolib.js` | Shared photometry library | 15 files | `streetlight.js`, `photoview.js`, `plan-engine.js`, `plan.js`, `roadlight.js`, `plan-ui.js`, `lightws.js`, `roadplan.js` and 1 more |
| `photoview.js` | Pictures of one luminaire's photometry | 7 files |  |
| `roomcalc.js` | Room lighting calculation | 15 files | `areacalc.js`, `plan-defs.js`, `photolib.js`, `roomlighting.js`, `plan-engine.js`, `roomsection.js`, `light3d.js`, `stairlight.js` and 9 more |
| `roomlighting.js` | Room lighting data | 18 files | `room-uses.js`, `roomcalc.js`, `plan-engine.js`, `plan.js`, `issues.js`, `emergcalc.js`, `areacalc.js`, `sportslight.js` and 6 more |
| `sports3d.js` | Sports field in 3D | 2 files | `plan-engine.js`, `sportslight.js`, `roomcalc.js`, `photolib.js`, `plan.js` |
| `sportslight.js` | Lighting › Sports fields (floodlit pitches and courts) | 9 files | `light3d.js`, `plan-engine.js`, `photolib.js`, `areacalc.js`, `roomcalc.js`, `plan.js`, `plan-ui.js`, `lightws.js` and 5 more |
| `stairlight.js` | Lighting: a room that is a staircase | 5 files | `plan-engine.js`, `roomlighting.js`, `roomcalc.js`, `emergcalc.js`, `plan.js` |
| `analysis/area_lighting.py` | Outdoor area lighting | 5 files | `analysis/road_lighting.py`, `analysis/room_lighting.py` |
| `analysis/emergency_lighting.py` | Emergency lighting | 2 files | `analysis/road_lighting.py`, `analysis/room_lighting.py` |
| `analysis/obtrusive_light.py` | Obtrusive light from outdoor lighting: EN 12464-2:2024 §5.5 | 2 files | `analysis/area_lighting.py`, `analysis/road_lighting.py`, `analysis/room_lighting.py` |
| `analysis/photometry.py` | Luminaire photometry for road lighting: IES LM-63 and EULUMDAT (.ldt) | 3 files |  |
| `analysis/relux_reference.py` | Read a Relux "Simulation Results" PDF into per-room reference figures (comparison only) | 2 files |  |
| `analysis/room_lighting.py` | Room lighting: direct + interreflected illuminance, UGR and energy for an interior of any polygon… | 9 files | `analysis/road_lighting.py`, `analysis/stair_lighting.py` |
| `analysis/sports_aiming.py` | Sports floodlight aiming: standard patterns and the optimiser | 3 files | `analysis/area_lighting.py`, `analysis/road_lighting.py`, `analysis/room_lighting.py` |
| `analysis/sports_lighting.py` | Sports field lighting: floodlit pitches and courts (EN 12193 style) | 2 files | `analysis/area_lighting.py`, `analysis/road_lighting.py`, `analysis/room_lighting.py`, `analysis/sports_aiming.py` |
| `analysis/stair_lighting.py` | Staircase lighting | 1 files | `analysis/room_lighting.py` |

## WiFi and CCTV

Signal coverage, camera coverage and their cabling.

| File | What it is | Used by | Uses, outside the core |
|---|---|---|---|
| `cctv-engine.js` | CCTV coverage calculation | 5 files |  |
| `cctv-report.js` | CCTV report. | 2 files | `lightreport.js`, `deliverables.js`, `cctv.js`, `cctv-engine.js` |
| `cctv.js` | CCTV tab | 8 files | `cctv-engine.js`, `vendor-cameras.js`, `plan-engine.js`, `plan.js`, `plan-ui.js`, `plan-walls.js`, `cctv-report.js`, `plan-tools.js` and 5 more |
| `vendor-aps.js` | WiFi access point data | 2 files |  |
| `vendor-cameras.js` | Camera data | 2 files |  |
| `wifi-engine.js` | WiFi coverage calculation | 7 files |  |
| `wifi-report.js` | WiFi report. | 1 files | `lightreport.js`, `deliverables.js`, `wifi.js`, `wifi-engine.js` |
| `wifi.js` | WiFi tab | 7 files | `room-uses.js`, `wifi-engine.js`, `vendor-aps.js`, `plan-engine.js`, `plan.js`, `plan-ui.js`, `plan-walls.js`, `wifi-report.js` and 3 more |

## Earthing and lightning

Earth grids, touch and step voltage, lightning risk.

| File | What it is | Used by | Uses, outside the core |
|---|---|---|---|
| `earthgrid.js` | Earth grids of any shape (project level) | 4 files | `properties.js`, `analysis/earth_grid.py`, `analysis/earth_grid_study.py` |
| `lightning.js` | Lightning risk assessment dialog (IEC 62305-2) | 1 files | `deliverables.js` |
| `analysis/earth_grid.py` | Earth grid of any shape | 3 files | `analysis/grounding_formulas.py` |
| `analysis/earth_grid_study.py` | Grounding study for a bus that uses an earth-grid object | 3 files | `analysis/earth_grid.py`, `analysis/grounding_formulas.py` |
| `analysis/grounding_formulas.py` | Formulas and tables of the grounding study (IEEE 80, EN 50522), and the two-layer soil solve | 3 files |  |
| `analysis/grounding_system.py` | Grounding System Analysis | 4 files | `analysis/earth_grid_study.py`, `analysis/fault.py`, `analysis/grounding_formulas.py` |
| `analysis/lightning_risk.py` | Lightning risk, IEC 62305-2:2010 | 2 files | `analysis/lightning_risk_2024.py` |
| `analysis/lightning_risk_2024.py` | Lightning risk, IEC 62305-2:2024 | 1 files |  |

## Protection and curves

Time-current curves, breaker settings, cascading, equipment duty, interlocking.

| File | What it is | Used by | Uses, outside the core |
|---|---|---|---|
| `cascading.js` | Back-up protection (IEC 60947-2 Annex A, IEC 60364-5-53 §536.4.2) | 2 files | `vendor-cascading.js` |
| `control-sim.js` | Control circuit simulation (IEC 60617 schematic components) | 1 files | `canvas.js` |
| `interlocking.js` | Circuit-Breaker Interlocking Logic builder (boolean-gate diagram + simulator) | 2 files |  |
| `sequence.js` | Protective Device Sequence of Operation study | 3 files | `tcc.js`, `resultspanel.js` |
| `tcc.js` | Time-current curves | 7 files | `tripunit.js`, `components.js`, `properties.js` |
| `tripunit.js` | Trip-unit profiles for MCCBs and ACBs | 7 files | `components.js`, `canvas.js`, `properties.js` |
| `vendor-cascading.js` | Back-up protection tables: Schneider | 1 files |  |
| `vendor-trip-units-abb-mcb.js` | Breaker data: ABB MCB | 0 files |  |
| `vendor-trip-units-abb-xt.js` | Breaker data: ABB XT | 0 files |  |
| `vendor-trip-units-abb.js` | Breaker data: ABB | 0 files |  |
| `vendor-trip-units-cbi-de.js` | Breaker data: CBI DE | 0 files |  |
| `vendor-trip-units-cbi-f15d.js` | Breaker data: CBI F15D | 0 files |  |
| `vendor-trip-units-cbi-f25d.js` | Breaker data: CBI F25D | 0 files |  |
| `vendor-trip-units-cbi-f35d.js` | Breaker data: CBI F35D | 0 files |  |
| `vendor-trip-units-cbi-f65dv.js` | Breaker data: CBI F65DV | 0 files |  |
| `vendor-trip-units-cbi-g15d.js` | Breaker data: CBI G15D | 0 files |  |
| `vendor-trip-units-cbi-g25d.js` | Breaker data: CBI G25D | 0 files |  |
| `vendor-trip-units-cbi-g35d.js` | Breaker data: CBI G35D | 0 files |  |
| `vendor-trip-units-cbi-jframe.js` | Breaker data: CBI JFRAME | 0 files |  |
| `vendor-trip-units-cbi-k25d.js` | Breaker data: CBI K25D | 0 files |  |
| `vendor-trip-units-cbi-k35d.js` | Breaker data: CBI K35D | 0 files |  |
| `vendor-trip-units-cbi-k50d.js` | Breaker data: CBI K50D | 0 files |  |
| `vendor-trip-units-cbi-qf13.js` | Breaker data: CBI QF13 | 0 files |  |
| `vendor-trip-units-cbi-qf18.js` | Breaker data: CBI QF18 | 0 files |  |
| `vendor-trip-units-cbi-qf26hr.js` | Breaker data: CBI QF26HR | 0 files |  |
| `vendor-trip-units-cbi-qf26lr.js` | Breaker data: CBI QF26LR | 0 files |  |
| `vendor-trip-units-cbi.js` | Breaker data: CBI | 0 files |  |
| `vendor-trip-units.js` | Breaker data: Schneider | 0 files |  |
| `analysis/cascading.py` | Cascading (back-up protection, IEC 60947-2 Annex A / IEC 60364-5-53 §536.4.2) | 1 files | `analysis/cascading_data.py` |
| `analysis/cascading_data.py` | Back-up protection tables: Schneider | 1 files |  |
| `analysis/cb_settings.py` | Breaker trip-unit settings shared by the clearing-time and duty engines | 3 files |  |
| `analysis/ct_model.py` | Current-transformer saturation model | 2 files |  |
| `analysis/duty_check.py` | Equipment duty check | 6 files | `analysis/cascading.py`, `analysis/cb_settings.py`, `analysis/ct_model.py`, `analysis/fault.py`, `analysis/loadflow.py`, `analysis/network_parts.py`, `analysis/pt_model.py` |
| `analysis/pt_model.py` | Potential-transformer (PT / voltage transformer) burden-and-accuracy model: the voltage-side… | 1 files |  |

## Cables

Cable library, cable sizing, conduit and raceway fill.

| File | What it is | Used by | Uses, outside the core |
|---|---|---|---|
| `cablebulk.js` | Apply one cable (type + size + installation) or one breaker type to several SLD elements at once | 2 files | `cablelib.js`, `properties.js`, `canvas.js`, `components.js`, `tripunit.js` |
| `cablefocus.js` | Cable sizing bus focus | 6 files | `canvas.js`, `components.js` |
| `cablelib.js` | The one cable library | 20 files |  |
| `cableschedules.js` | Cable schedules | 4 files | `retic.js`, `rates.js`, `streetlight.js`, `cablelib.js`, `dbschedule.js`, `deliverables.js` |
| `conduit.js` | Conduit / trunking fill for DB schedule ways | 2 files |  |
| `iec-60364-data.js` | Cable rating tables (IEC 60364) | 5 files |  |
| `analysis/cable_sizing.py` | Cable Sizing Calculator | 7 files | `analysis/arcflash.py`, `analysis/conductor_temp.py`, `analysis/fault.py`, `analysis/iec_60364_tables.py`, `analysis/line_rating.py`, `analysis/loadflow.py`, `analysis/network_parts.py`, `analysis/overhead_library.py` and 1 more |
| `analysis/conductor_temp.py` | Conductor operating temperature → positive/zero-sequence resistance | 7 files |  |
| `analysis/iec_60364_data.py` | Cable rating tables (IEC 60364) | 2 files |  |
| `analysis/iec_60364_tables.py` | IEC 60364-5-52 installed-ampacity tables | 4 files | `analysis/iec_60364_data.py` |
| `analysis/raceway.py` | Underground Raceway / Conduit Fill Analysis | 2 files | `analysis/iec_60364_data.py` |

## Distribution boards

Circuit schedules, board drawings, metering and controls.

| File | What it is | Used by | Uses, outside the core |
|---|---|---|---|
| `dbaccessories.js` | DB board accessories | 4 files | `components.js`, `dbschedule.js` |
| `dbbreakers.js` | Set manufacturer for a whole board | 4 files | `dbcoord.js`, `dbschedule.js`, `schedules.js` |
| `dbcablesize.js` | Size cables: the smallest cable per way that passes the circuit check | 2 files | `dbcoord.js`, `dbschedule.js`, `schedules.js`, `analysis/db_circuit_check.py` |
| `dbcontrols.js` | DB controls: contactors, what switches them and their supplies | 5 files | `dbschedule.js`, `schedule-mobile.js` |
| `dbcoord.js` | Breaker coordination on a board | 5 files | `tripunit.js`, `cascading.js`, `schedules.js` |
| `dbdrawing.js` | Distribution board single-line drawing | 5 files | `dbaccessories.js`, `dbcontrols.js`, `dbmeters.js`, `dbschedule.js`, `dbsections.js`, `symbols.js`, `dbfeeders.js`, `dxfwriter.js` and 1 more |
| `dbfeeders.js` | Sub-board feeders drawn on the single line | 9 files | `components.js`, `dbcoord.js`, `cablelib.js`, `dbdrawing.js`, `dbschedule.js` |
| `dbmeters.js` | Energy metering | 9 files | `dbaccessories.js`, `dbschedule.js`, `schedule-mobile.js`, `canvas.js`, `rates.js`, `properties.js`, `deliverables.js` |
| `dbschedule.js` | Distribution Board circuit schedule editor | 23 files | `dbcontrols.js`, `dbmeters.js`, `conduit.js`, `plan-circuits.js`, `schedules.js`, `dbfeeders.js`, `canvas.js`, `properties.js` and 7 more |
| `dbsections.js` | DB sections (compartments) | 4 files | `dbschedule.js` |
| `ga.js` | Distribution board general arrangement (GA) layout | 2 files | `dbschedule.js`, `dbsections.js`, `dbaccessories.js`, `dbfeeders.js`, `dbcontrols.js`, `dbmeters.js`, `dbdrawing.js`, `dxfwriter.js` and 1 more |
| `schedule-mobile.js` | Phone layout of the circuit schedule | 4 files | `dbschedule.js`, `dbsections.js`, `dbcontrols.js`, `schedules.js`, `dbbreakers.js`, `conduit.js`, `dbmeters.js`, `dbcablesize.js` |
| `schedules.js` | Schedules workspace | 14 files | `iec-60364-data.js`, `dbfeeders.js`, `dbdrawing.js`, `ga.js`, `schedule-mobile.js`, `plan.js`, `canvas.js`, `properties.js` and 4 more |
| `analysis/db_circuit_check.py` | Per-way cable check for distribution-board circuit schedules | 5 files | `analysis/cable_sizing.py`, `analysis/fault.py`, `analysis/iec_60364_tables.py`, `analysis/loadflow.py`, `analysis/single_phase.py` |
| `analysis/housing.py` | Diversity for blocks or groups of housing units (SANS 10142-1 Annex C, C.3 b, informative) | 3 files | `analysis/load_diversity.py`, `analysis/single_phase.py` |
| `analysis/load_diversity.py` | Load Diversity & Demand Factor Calculator | 5 files | `analysis/housing.py`, `analysis/loadflow.py` |
| `analysis/single_phase.py` | Single-phase distribution boards in the three-phase studies | 7 files |  |

## Reticulation and auto layout

Demand (ADMD), kiosks and minisubs, automatic layout of LV and MV networks.

| File | What it is | Used by | Uses, outside the core |
|---|---|---|---|
| `civil-pipes.js` | Known civil pipes and clearance | 5 files | `plan-engine.js`, `plan-dxf-import.js`, `plan-defs.js`, `plan-layout.js`, `plan-sides-ui.js`, `plan-crossmove.js`, `plan-layout-ui.js`, `plan.js` and 3 more |
| `civil-sheet.js` | Civil coordination sheet | 3 files | `plan-layout.js`, `plan-crossmove.js`, `plan-dxf-import.js`, `plan-engine.js`, `plan-sides-ui.js`, `plan-layout-ui.js`, `roadsections.js`, `plan-tools.js` and 5 more |
| `fibre-diagram.js` | Fibre network diagram (the Network overview's Fibre tab) | 1 files | `plan-sync.js`, `plan-layout.js`, `retic-diagram.js` |
| `plan-blocks.js` | Boundary-first routing for the Auto layout | 1 files |  |
| `plan-kerbs.js` | Streets from kerb lines | 4 files |  |
| `plan-layout-ui.js` | Auto layout: screen | 12 files | `plan-layout.js`, `plan-engine.js`, `plan.js`, `plan-reserve-ui.js`, `plan-sides-ui.js`, `retic.js`, `cablelib.js`, `rates.js` and 16 more |
| `plan-layout.js` | Auto layout: calculation | 8 files | `plan-blocks.js` |
| `plan-loads.js` | Custom loads on the site plan | 10 files | `plan-defs.js`, `plan-sync.js`, `retic.js`, `plan-engine.js`, `plan.js`, `plan-ui.js` |
| `plan-mv-design.js` | Auto layout: MV network | 2 files | `cablelib.js`, `plan-layout-ui.js`, `plan-mvnet.js`, `plan-engine.js`, `plan-layout.js`, `plan.js`, `plan-defs.js`, `plan-tools.js` and 2 more |
| `plan-mverf.js` | Erven supplied at MV | 8 files | `retic.js`, `plan-engine.js`, `plan-mvnet.js`, `plan.js`, `plan-tools.js`, `plan-ui.js`, `plan-layers.js` |
| `plan-mvnet.js` | MV networks on the site plan | 9 files | `retic.js`, `plan.js`, `plan-layers.js`, `plan-engine.js`, `plan-ui.js`, `plan-mverf.js` |
| `plan-reroute.js` | Re-route from a kiosk or manhole (Plan, after Auto layout's Create) | 5 files | `plan-engine.js`, `plan-layout-ui.js`, `plan-layout.js`, `plan.js`, `plan-defs.js` |
| `plan-reserve-ui.js` | Auto layout › Streets › Streets from road reserve | 3 files | `plan-engine.js`, `plan-dxf-import.js`, `plan-workarea.js`, `plan-layout-ui.js`, `plan-reserve.js`, `plan.js`, `roadsections.js`, `plan-kerbs.js` |
| `plan-reserve.js` | Streets from road reserves | 4 files | `plan-kerbs.js`, `plan-roomdetect.js` |
| `plan-sections.js` | The street cross-sections of the Auto layout | 2 files |  |
| `plan-sides-ui.js` | The sides of each street in the Auto layout, set on the plan itself | 4 files | `plan-layout-ui.js`, `roadsections.js`, `plan-layout.js`, `plan-engine.js`, `plan.js`, `civil-pipes.js`, `plan-dxf-import.js`, `plan-workarea.js` |
| `plan-substation.js` | Substation on the plan | 8 files | `plan-engine.js`, `plan.js`, `plan-defs.js` |
| `plan-sync.js` | Plan to Demand transfer | 17 files | `retic.js`, `plan.js`, `plan-engine.js`, `plan-ui.js`, `plan-loads.js`, `plan-mvnet.js`, `plan-defs.js`, `cablelib.js` and 5 more |
| `retic-diagram.js` | Reticulation Topology Diagram (single-line view) | 4 files | `retic.js`, `plan-sync.js`, `cablelib.js`, `streetlight.js`, `plan-mverf.js`, `fibre-diagram.js`, `dxfwriter.js`, `deliverables.js` |
| `retic-report.js` | Reticulation Demand & Cable Schedule Report (PDF) | 3 files | `deliverables.js`, `retic.js`, `plan-mvnet.js`, `plan-mverf.js`, `retic-diagram.js` |
| `retic-tcc.js` | Mini time-current plot for the Reticulation › Demand earth-fault check | 1 files | `retic.js`, `deliverables.js` |
| `retic.js` | Demand tab (ADMD) | 23 files | `retic-diagram.js`, `canvas.js`, `plan-sync.js`, `plan-loads.js`, `plan-mverf.js`, `plan.js`, `plan-engine.js`, `plan-ui.js` and 10 more |
| `analysis/admd.py` | ADMD (After Diversity Maximum Demand) load-estimation engine | 3 files | `analysis/admd_data.py` |
| `analysis/admd_data.py` | Default load-class tables and correction factors for ADMD demand estimation | 1 files |  |
| `analysis/path_graph.py` | Shortest paths over a drawn network of polylines (metres) | 2 files |  |
| `analysis/retic_earth.py` | Reticulation earth-fault loop and earth-conductor (ECC) checks | 4 files | `analysis/arcflash.py`, `analysis/cable_sizing.py`, `analysis/conductor_temp.py`, `analysis/db_circuit_check.py`, `analysis/iec_60364_tables.py` |
| `analysis/retic_lv_design.py` | LV design for the reticulation Auto layout (POST /api/analysis/retic-lv-design) | 2 files | `analysis/iec_60364_tables.py`, `analysis/retic_earth.py` |
| `analysis/retic_motor_start.py` | Reticulation motor starting check (Demand tab) | 2 files | `analysis/motor_starting.py` |
| `analysis/retic_mv_design.py` | MV network between the mini-subs of a reticulation layout (radial or ring) | 2 files | `analysis/path_graph.py` |

## Building services design

Automatic circuits, fire detection and fire zones on floor plans.

| File | What it is | Used by | Uses, outside the core |
|---|---|---|---|
| `plan-bdauto.js` | Building auto circuits (Plan › Sync › Auto circuits…) | 1 files | `plan-circuits.js`, `room-uses.js`, `plan-sync.js`, `dbschedule.js`, `plan.js`, `plan-ui.js`, `plan-engine.js`, `plan-space.js` and 1 more |
| `plan-bdfire-ui.js` | Auto fire detection (Building plan › Draw › Auto, and Output) | 2 files | `room-uses.js`, `plan-bdrules.js`, `plan.js`, `plan-ui.js`, `roomlighting.js`, `plan-bdfire.js`, `plan-walls.js`, `plan-bdgeom.js` and 5 more |
| `plan-bdfire.js` | The fire detection engine of the Building auto design | 1 files | `plan-bdgeom.js`, `plan-bdrules.js` |
| `plan-bdgeom.js` | Room geometry and detector coverage for the Building auto design | 2 files |  |
| `plan-bdrules.js` | Design-basis rule tables for the Building auto design | 3 files |  |
| `plan-circuits.js` | Plan building auto-circuiting | 12 files | `dbschedule.js`, `dbbreakers.js`, `canvas.js` |
| `plan-firezones.js` | Fire zones on the Building plan (Draw › Auto › Fire zones) | 4 files | `plan.js`, `plan-engine.js`, `plan-tools.js` |
| `analysis/building_circuits.py` | Building circuiting | 2 files | `analysis/path_graph.py` |

## Site, rooms and walls

Site setup, rooms, walls and spaces that the building tools share.

| File | What it is | Used by | Uses, outside the core |
|---|---|---|---|
| `plan-roomdetect.js` | Plan one-click room detection | 12 files | `plan-workarea.js`, `plan-walls.js`, `plan-engine.js`, `plan-dxf-import.js`, `plan-images.js`, `plan-solar.js`, `plan.js`, `plan-tools.js` and 4 more |
| `plan-space.js` | The floor's space, shared by every tab that works on the building (Lighting, WiFi, CCTV) | 17 files | `plan-defs.js`, `plan-ui.js`, `room-uses.js`, `roomlighting.js`, `plan.js`, `plan-engine.js`, `lightws.js`, `plan-tools.js` and 1 more |
| `plan-walldetect.js` | Detect walls (the Space section's Detect walls tool, in Lighting, WiFi and CCTV) | 2 files | `plan-space.js`, `plan-walls.js`, `plan-roomdetect.js`, `plan-dxf-import.js`, `plan-workarea.js`, `plan-engine.js`, `plan.js`, `plan-tools.js` |
| `plan-walls.js` | Plan walls (Lighting tab › Walls) | 13 files | `plan-engine.js`, `wifi-engine.js`, `plan.js`, `plan-tools.js`, `plan-roomdetect.js`, `plan-walldetect.js`, `roomshape.js`, `plan-space.js` |
| `room-schedule.js` | The room schedule | 4 files | `room-uses.js`, `plan-engine.js`, `roomlighting.js`, `wifi-engine.js`, `cctv-engine.js`, `plan-bdrules.js`, `plan-space.js`, `plan.js` |
| `room-uses.js` | The room facts every building tool shares | 10 files |  |
| `roomsection.js` | A room's ceiling as a cross-section (room.section) | 6 files | `plan-engine.js`, `roomlighting.js`, `plan.js` |
| `roomshape.js` | A room from a standard shape (rectangle, L, T, U) typed in metres, for a quick lighting calculation… | 1 files | `plan-engine.js`, `plan.js`, `roomlighting.js`, `roomsection.js`, `plan-walls.js`, `plan-ui.js`, `plan-tools.js` |
| `site-wizard.js` | Site wizard: set the site up once, then every study reads it | 2 files | `plan.js`, `plan-walls.js`, `plan-solar.js`, `solar.js`, `plan-solar-ground.js`, `plan-solar-array.js`, `plan-engine.js`, `plan-ui.js` |
| `space-card.js` | Space card: "Use this space for..." | 1 files | `issues.js`, `roomlighting.js`, `room-uses.js`, `wifi-engine.js`, `cctv-engine.js`, `plan-engine.js`, `plan-space.js`, `lightws.js` and 1 more |
| `spaces.js` | Spaces tab: every room, outdoor area, fence and roof of the project, on every floor, in one table | 1 files | `issues.js`, `room-uses.js`, `wifi-engine.js`, `cctv-engine.js`, `plan.js`, `plan-space.js`, `room-schedule.js` |

## Plan drawing

The plan canvas, drawing tools, layers, images and DXF import and export.

| File | What it is | Used by | Uses, outside the core |
|---|---|---|---|
| `plan-aids.js` | Plan drawing aids (the constraint stage behind PlanTools.snap) | 3 files | `plan-roomdetect.js`, `plan-engine.js`, `plan-tools.js`, `plan.js` |
| `plan-crossmove.js` | Move a road crossing with everything in it (Plan) | 4 files | `plan-layout.js`, `plan-engine.js`, `plan-layout-ui.js`, `plan-tools.js`, `plan-reroute.js`, `plan.js`, `civil-pipes.js` |
| `plan-csv.js` | Plan CSV exports | 2 files | `plan-defs.js`, `plan-sync.js`, `roadsections.js`, `plan-space.js`, `plan-engine.js`, `boq.js`, `plan-circuits.js` |
| `plan-dd-import.js` | Distribution Designer Pro (.json) project importer | 2 files | `plan.js`, `plan-images.js`, `plan-ui.js`, `plan-engine.js` |
| `plan-defs.js` | List of everything that can be drawn on a plan | 38 files | `vendor-cameras.js`, `plan-substation.js`, `vendor-aps.js`, `roadsections.js`, `plan-mvnet.js`, `areacalc.js`, `plan-tools.js`, `lightws.js` and 1 more |
| `plan-dxf-area.js` | The area of a DXF to import (DXF import dialog › Area to import) | 1 files |  |
| `plan-dxf-import.js` | Plan DXF import | 23 files | `plan-dxf-area.js`, `plan-defs.js`, `plan-engine.js`, `plan-circuits.js`, `plan.js`, `plan-ui.js`, `plan-substation.js`, `plan-roomdetect.js` and 2 more |
| `plan-dxf-manager.js` | DXF manager (Site plan + Floor plans) | 2 files | `plan-defs.js`, `plan-circuits.js`, `plan-dxf-import.js`, `plan-ui.js`, `plan-engine.js`, `plan-tools.js`, `plan.js`, `plan-workarea.js` |
| `plan-dxf.js` | Plan DXF export | 1 files | `plan-substation.js`, `plan-defs.js`, `wifi.js`, `cctv.js`, `plan-dxf-import.js`, `auth.js`, `plan.js`, `plan-workarea.js` and 10 more |
| `plan-engine.js` | Plan drawing surface | 74 files | `plan-sync.js`, `plan-ui.js`, `retic.js`, `cablelib.js`, `contextmenu.js`, `plan.js`, `plan-images.js`, `plan-dxf-import.js` and 24 more |
| `plan-export.js` | Plan annotated-plan export (PNG + PDF sheet) | 2 files | `plan-engine.js`, `deliverables.js` |
| `plan-images.js` | Plan image manager | 9 files | `plan-engine.js`, `plan.js`, `plan-dxf-import.js` |
| `plan-layers.js` | Plan layers. | 6 files | `plan.js`, `plan-engine.js`, `plan-defs.js`, `plan-loads.js` |
| `plan-symbols.js` | Plan device symbols | 4 files | `plan-substation.js`, `plan-loads.js`, `photolib.js` |
| `plan-tools.js` | Plan drawing tools and snapping | 33 files | `plan-aids.js`, `plan.js`, `plan-engine.js`, `plan-solar.js`, `plan-walls.js`, `plan-firezones.js`, `plan-substation.js`, `plan-dxf-import.js` and 16 more |
| `plan-ui.js` | Plan palette and properties | 29 files | `plan.js`, `plan-mvnet.js`, `plan-engine.js`, `plan-mverf.js`, `plan-walls.js`, `plan-walldetect.js`, `roadsections-ui.js`, `photolib.js` and 36 more |
| `plan-workarea.js` | Plan working area (clip) | 11 files | `plan.js`, `plan-roomdetect.js`, `plan-engine.js`, `plan-ui.js`, `plan-dxf-import.js` |
| `plan.js` | Plan tab | 75 files | `solar-bar.js`, `plan-engine.js`, `plan-images.js`, `plan-ui.js`, `plan-tools.js`, `contextmenu.js`, `plan-mvnet.js`, `solar-report.js` and 28 more |
| `analysis/dxf_worker.py` | Read an uploaded DXF in a process of its own | 4 files | `analysis/line_terrain.py`, `analysis/plan_dxf.py` |
| `analysis/plan_dxf.py` | Plan DXF import and export | 4 files | `analysis/plan_dxf_sheets.py` |
| `analysis/plan_dxf_sheets.py` | Plan DXF export | 3 files |  |
| `routes/plan_dxf.py` | Plan DXF export/import endpoints | 1 files | `auth.py`, `routes/plan_images.py` |
| `routes/plan_images.py` | Plan image store: upload / fetch / claim / delete background plans | 2 files | `auth.py` |

## Network studies

Load flow, stability, motors, harmonics and planning studies.

| File | What it is | Used by | Uses, outside the core |
|---|---|---|---|
| `analysemenu.js` | Analyse menu and Study Manager list | 2 files | `resultspanel.js`, `caseruns.js` |
| `capplace.js` | Optimal Capacitor Placement screen | 2 files | `resultspanel.js`, `analysis/capacitor_placement.py` |
| `caseruns.js` | The Study Manager on cases | 2 files | `analysemenu.js`, `cases.js`, `resultspanel.js`, `analysis/study_manager.py` |
| `cases.js` | The one list of named network variants | 6 files |  |
| `casesmanager.js` | The Cases manager (Cases menu › Manage cases…) | 2 files | `cases.js`, `lfstudy.js`, `canvas.js`, `properties.js`, `reports.js` |
| `contingency.js` | Contingency Analysis (N-1 / N-2) screen | 2 files | `resultspanel.js`, `analysis/contingency.py` |
| `dynmotor.js` | Dynamic Motor Starting results (modal + SVG time-series charts) | 3 files | `resultspanel.js`, `canvas.js`, `analysis/dynamic_motor_starting.py` |
| `filtersizing.js` | Passive Filter Sizing screen | 2 files | `resultspanel.js`, `analysis/filter_sizing.py` |
| `flicker.js` | Voltage Flicker (IEC 61000-3-3 / IEC 61000-4-15) screen | 2 files | `resultspanel.js`, `analysis/flicker.py` |
| `freqscan.js` | Frequency Scan (impedance vs frequency) screen | 2 files | `voltage-stability.js`, `resultspanel.js`, `analysis/frequency_scan.py` |
| `hostingcapacity.js` | Nodal Hosting Capacity screen | 2 files | `resultspanel.js`, `analysis/hosting_capacity.py` |
| `lfstudy.js` | Load Flow Study Manager | 5 files | `cases.js`, `canvas.js`, `properties.js`, `analysis/loadflow_cases.py` |
| `opf.js` | Optimal Power Flow screen | 2 files | `resultspanel.js`, `analysis/optimal_powerflow.py` |
| `reliability.js` | Reliability Assessment screen (SAIDI / SAIFI / MAIFI) | 2 files | `resultspanel.js`, `analysis/reliability.py` |
| `stale-results.js` | Out-of-date study results on the single line | 10 files | `canvas.js`, `analysis/fault.py`, `analysis/loadflow.py`, `analysis/unbalanced_loadflow.py`, `analysis/dc_loadflow.py`, `analysis/dc_shortcircuit.py`, `analysis/arcflash.py`, `analysis/dc_arcflash.py` and 6 more |
| `studyoptions.js` | Study options | 1 files |  |
| `timeseries.js` | Time-Series / Quasi-Dynamic Load Flow screen | 2 files | `resultspanel.js`, `voltage-stability.js`, `analysis/timeseries_loadflow.py` |
| `transient.js` | Transient Stability (classical rotor-angle) screen | 3 files | `dynmotor.js`, `resultspanel.js`, `analysis/transient_stability.py` |
| `voltage-stability.js` | Voltage Stability (P-V / Q-V) screen | 5 files | `transient.js`, `resultspanel.js`, `analysis/voltage_stability.py` |
| `analysis/capacitor_placement.py` | Optimal capacitor placement | 2 files | `analysis/loadflow.py`, `analysis/optimal_powerflow.py` |
| `analysis/changeover.py` | Changeover switch: rewrite into two-terminal devices before analysis | 2 files |  |
| `analysis/contingency.py` | Contingency Analysis (N-1 / N-2): security assessment | 2 files | `analysis/loadflow.py` |
| `analysis/dc_loadflow.py` | DC Load Flow: resistive nodal power-flow solver for DC networks | 5 files |  |
| `analysis/dynamic_motor_starting.py` | Dynamic Motor Starting (time-domain acceleration) analysis | 5 files | `analysis/fault.py`, `analysis/loadflow.py`, `analysis/network_parts.py`, `analysis/network_reduction.py` |
| `analysis/filter_sizing.py` | Passive harmonic filter sizing | 2 files | `analysis/harmonics.py`, `analysis/loadflow.py` |
| `analysis/flicker.py` | Voltage flicker assessment (IEC 61000-3-3 / IEC 61000-4-15) | 2 files | `analysis/loadflow.py`, `analysis/motor_starting.py` |
| `analysis/frequency_scan.py` | Frequency scan | 2 files | `analysis/harmonics.py`, `analysis/line_charging.py`, `analysis/loadflow.py` |
| `analysis/harmonics.py` | Harmonic analysis | 4 files | `analysis/fault.py`, `analysis/line_charging.py`, `analysis/loadflow.py` |
| `analysis/hosting_capacity.py` | Feeder hosting capacity | 2 files | `analysis/duty_check.py`, `analysis/fault.py`, `analysis/loadflow.py`, `analysis/optimal_powerflow.py` |
| `analysis/loadflow.py` | Load flow | 30 files | `analysis/conductor_temp.py`, `analysis/housing.py`, `analysis/line_charging.py`, `analysis/line_geometry.py`, `analysis/network_parts.py`, `analysis/single_phase.py` |
| `analysis/loadflow_cases.py` | Load Flow Study Manager | 2 files | `analysis/loadflow.py` |
| `analysis/motor_starting.py` | Motor Starting Voltage Dip Analysis | 6 files | `analysis/dynamic_motor_starting.py`, `analysis/fault.py`, `analysis/loadflow.py`, `analysis/network_parts.py` |
| `analysis/network_parts.py` | Parts that pass current straight through (breakers, switches, fuses, CTs and the like) | 6 files |  |
| `analysis/network_reduction.py` | Positive-sequence network reduction to a multi-port Thevenin equivalent | 2 files | `analysis/fault.py`, `analysis/loadflow.py` |
| `analysis/offpage.py` | Off-page connectors: join linked pairs into one node before analysis | 2 files |  |
| `analysis/optimal_powerflow.py` | Optimal power flow: economic dispatch + Volt/VAR optimization | 4 files | `analysis/loadflow.py` |
| `analysis/reliability.py` | Distribution reliability assessment | 2 files | `analysis/loadflow.py` |
| `analysis/study_manager.py` | Study Manager: Batch Run All Analyses | 3 files | `analysis/arcflash.py`, `analysis/cable_sizing.py`, `analysis/dc_arcflash.py`, `analysis/duty_check.py`, `analysis/dynamic_motor_starting.py`, `analysis/fault.py`, `analysis/grounding_system.py`, `analysis/load_diversity.py` and 3 more |
| `analysis/timeseries_loadflow.py` | Time-series / quasi-dynamic load flow (QDS) | 2 files | `analysis/loadflow.py` |
| `analysis/transient_stability.py` | Classical multi-machine transient stability (time-domain rotor angle) | 3 files | `analysis/arcflash.py`, `analysis/dynamic_motor_starting.py`, `analysis/fault.py`, `analysis/loadflow.py`, `analysis/network_reduction.py` |
| `analysis/unbalanced_loadflow.py` | Unbalanced Load Flow Analysis: Symmetrical Component Method | 3 files | `analysis/fault.py`, `analysis/housing.py`, `analysis/line_charging.py`, `analysis/line_coupling.py`, `analysis/line_geometry.py`, `analysis/loadflow.py`, `analysis/single_phase.py` |
| `analysis/voltage_stability.py` | Voltage Stability Analysis | 2 files | `analysis/loadflow.py` |

## Faults and arc flash

Short-circuit currents and arc flash energy, AC and DC.

| File | What it is | Used by | Uses, outside the core |
|---|---|---|---|
| `analysis/arcflash.py` | Arc flash analysis per IEEE 1584-2002 and IEEE 1584-2018 | 9 files | `analysis/cb_settings.py`, `analysis/ct_model.py`, `analysis/single_phase.py` |
| `analysis/dc_arcflash.py` | DC arc flash analysis per Stokes & Oppenlander method and DGUV-I 203-077 | 4 files | `analysis/arcflash.py`, `analysis/dc_loadflow.py`, `analysis/dc_shortcircuit.py` |
| `analysis/dc_shortcircuit.py` | DC Short-Circuit: short-circuit currents in DC auxiliary systems | 4 files | `analysis/conductor_temp.py`, `analysis/dc_loadflow.py`, `analysis/fault.py` |
| `analysis/fault.py` | Short-circuit currents (IEC 60909) | 19 files | `analysis/conductor_temp.py`, `analysis/line_charging.py`, `analysis/line_coupling.py`, `analysis/line_geometry.py`, `analysis/loadflow.py`, `analysis/single_phase.py` |
| `analysis/fault_ansi.py` | Short-circuit fault duty per ANSI/IEEE C37.010-1979 | 3 files | `analysis/duty_check.py`, `analysis/fault.py`, `analysis/loadflow.py` |

## Single line diagram

Drawing the network: symbols, wires, properties, result boxes and sheets.

| File | What it is | Used by | Uses, outside the core |
|---|---|---|---|
| `annotations.js` | On-Diagram Annotations for Fault & Load Flow Results | 6 files | `canvas.js`, `resultview.js`, `components.js`, `cablefocus.js`, `compliance.js`, `stale-results.js` |
| `arrange.js` | Align & distribute, and layered auto-arrange | 3 files | `symbols.js`, `canvas.js` |
| `canvas.js` | Single line drawing surface | 42 files | `contextmenu.js`, `properties.js`, `shapes.js`, `minimap.js`, `annotations.js`, `symbols.js`, `wiring.js`, `schedules.js` and 7 more |
| `components.js` | Network checks and connections | 17 files | `cablelib.js`, `symbols.js` |
| `contextmenu.js` | Right-click context menu for the SLD canvas | 5 files | `canvas.js`, `sequence.js`, `arrange.js`, `properties.js`, `components.js`, `tcc.js`, `dbschedule.js`, `propwindow.js` and 4 more |
| `drawingset.js` | The single line diagram as an editable set of sheets | 5 files | `sheetprint.js`, `sldexport.js`, `deliverables.js`, `vectorpdf.js` |
| `minimap.js` | Mini-Map Overview Panel | 2 files | `canvas.js` |
| `properties.js` | Properties panel | 29 files | `propwindow.js`, `cablebulk.js`, `symbols.js`, `components.js`, `tripunit.js`, `field-help.js`, `cablefocus.js`, `tcc.js` and 13 more |
| `propwindow.js` | Properties window | 4 files | `properties.js`, `symbols.js`, `tripunit.js`, `components.js` |
| `resultview.js` | Results view switch on the single line | 7 files | `stale-results.js`, `resultspanel.js`, `cablefocus.js`, `canvas.js`, `annotations.js` |
| `shapes.js` | Information-only annotation shapes on the single line | 5 files | `canvas.js`, `properties.js` |
| `sheetprint.js` | The single line diagram as a set of drawing sheets | 5 files | `components.js`, `symbols.js`, `vectorpdf.js`, `deliverables.js`, `drawingset.js` |
| `sidebar.js` | Sidebar Palette (Drag & Drop) | 4 files | `symbols.js`, `canvas.js` |
| `sldexport.js` | Export part of the single line diagram | 3 files | `drawingset.js`, `sheetprint.js`, `dxfwriter.js`, `canvas.js` |
| `symbols.js` | SVG Symbol Rendering | 12 files |  |
| `templates.js` | Pre-built Network Templates | 1 files | `verification-templates.js`, `canvas.js`, `properties.js` |
| `verification-templates.js` | Verification example projects | 1 files |  |
| `verification-theme.js` | Theme for the verification page | 0 files |  |
| `voltage.js` | Voltage passed along connected parts | 2 files | `components.js`, `canvas.js`, `properties.js` |
| `wiring.js` | Wires | 2 files | `symbols.js`, `voltage.js`, `canvas.js` |

## Quantities and prices

Bill of quantities, rate library and quoted projects.

| File | What it is | Used by | Uses, outside the core |
|---|---|---|---|
| `boq.js` | Bill of quantities | 8 files | `plan-defs.js`, `streetlight.js`, `plan-solar.js`, `plan-solar-array.js`, `solar.js`, `plan-engine.js`, `plan-solar-ground.js`, `rates.js` and 14 more |
| `quantities.js` | Quantities workspace | 6 files | `boq.js`, `cableschedules.js`, `dbmeters.js`, `rates.js` |
| `quote.js` | Quoted-project freeze | 4 files | `auth.js`, `standard-data.js`, `rates.js` |
| `rates.js` | Rate library (prices for the Bill of quantities) | 10 files | `cablelib.js`, `plan-defs.js`, `roadsections.js`, `boq.js`, `quote.js`, `standard-data.js`, `submissions.js` |

## Results, issues and reports

Result panels, the issues list, proposed fixes, reports and drawing export.

| File | What it is | Used by | Uses, outside the core |
|---|---|---|---|
| `compliance.js` | Compliance Report Engine | 3 files | `components.js`, `cascading.js`, `deliverables.js` |
| `deliverables.js` | Build deliverables (Output ▸ Build deliverables…) | 25 files | `lightws.js`, `lightreport.js`, `civil-sheet.js`, `dbdrawing.js`, `ga.js`, `dbmeters.js`, `boq.js`, `resultspanel.js` and 14 more |
| `dxfwriter.js` | Turns a page's SVG drawing into DXF (via the server's ezdxf writer, R2010, millimetres, y up) | 7 files | `analysis/drawing_dxf.py` |
| `fixes.js` | A proposed fix on an issue, and Fix all with review | 2 files | `issues.js`, `dbschedule.js`, `schedules.js`, `analysis/fixes.py` |
| `issues.js` | One list of everything that fails or needs attention | 17 files | `resultspanel.js`, `overview.js`, `retic.js`, `streetlight.js`, `fixes.js`, `stale-results.js`, `components.js`, `lightws.js` and 13 more |
| `overview.js` | Is this project OK? | 6 files | `issues.js`, `retic.js`, `streetlight.js`, `dbfeeders.js`, `roadlight.js`, `roadplan.js`, `resultspanel.js`, `plan-solar.js` and 14 more |
| `reports.js` | Templates, Comparison, Settings Schedule | 2 files | `dbdrawing.js`, `deliverables.js`, `cases.js`, `casesmanager.js`, `analysis/pdf_reports.py` |
| `resultspanel.js` | Results panel on the single line | 25 files | `dynmotor.js`, `transient.js`, `sequence.js`, `contingency.js`, `voltage-stability.js`, `timeseries.js`, `opf.js`, `hostingcapacity.js` and 16 more |
| `vectorpdf.js` | SVG pages into a jsPDF document as vector graphics | 4 files | `deliverables.js` |
| `analysis/deliverables_pack.py` | Build deliverables: one PDF from the project's separately made parts | 2 files |  |
| `analysis/drawing_dxf.py` | Drawing DXF export | 2 files |  |
| `analysis/fixes.py` | Proposed fixes for failing checks, and Fix all | 2 files | `analysis/db_circuit_check.py` |
| `analysis/pdf_reports.py` | Server-side PDF report generation using fpdf2 | 5 files | `analysis/arcflash.py`, `analysis/cable_sizing.py`, `analysis/cb_settings.py` |
| `routes/drawing_dxf.py` | Drawing DXF export | 1 files |  |
| `routes/reports.py` | Report export routes: CSV and PDF generation | 1 files | `auth.py` |

## Accounts, sharing and libraries

Sign-in, sharing, working together, notifications and company libraries.

| File | What it is | Used by | Uses, outside the core |
|---|---|---|---|
| `auth.js` | Authentication (login gate, account, admin invites) | 9 files | `setup.js`, `standard-data.js`, `rates.js`, `notifications.js` |
| `collab-data.js` | What is shared live between users | 2 files | `plan.js`, `retic.js`, `plan-images.js`, `plan-dxf-import.js`, `plan-ui.js`, `plan-engine.js`, `lightws.js`, `streetlight.js` and 3 more |
| `collab.js` | Live co-editing of the open project | 2 files | `canvas.js`, `collab-data.js`, `sidebar.js`, `cases.js`, `properties.js` |
| `emailform.js` | Email (SMTP) settings form | 2 files |  |
| `libraries.js` | Libraries manager | 2 files | `auth.js`, `standard-data.js`, `submissions.js`, `rates.js`, `quantities.js`, `notifications.js`, `shared-libs.js` |
| `notifications.js` | Notifications center | 6 files | `submissions.js`, `standard-data.js`, `libraries.js` |
| `setup.js` | First-run setup wizard | 1 files | `auth.js`, `emailform.js` |
| `shared-libs.js` | Shared (team) libraries panel (Libraries manager › Team libraries) | 2 files | `standard-data.js`, `auth.js` |
| `sharing.js` | Project Sharing (owner grants view/edit by email) | 2 files |  |
| `standard-data.js` | Standard Data Library Manager & Settings | 9 files | `shared-libs.js`, `cablelib.js`, `notifications.js`, `submissions.js`, `emailform.js`, `auth.js`, `tripunit.js`, `iec-60364-data.js` |
| `submissions.js` | Company library submissions | 4 files | `auth.js`, `standard-data.js`, `libraries.js`, `notifications.js` |
| `auth.py` | Sign-in and access checks | 16 files |  |
| `mailer.py` | Outgoing email (optional) | 5 files |  |
| `notifications.py` | Notification service: the one place that writes notifications | 5 files | `mailer.py` |
| `routes/admin.py` | Administrator tools over everyone's projects | 1 files | `auth.py`, `routes/collab.py` |
| `routes/auth.py` | Authentication and invite routes | 2 files | `auth.py`, `mailer.py`, `routes/collab.py` |
| `routes/collab.py` | Live co-editing relay: WS /api/projects/{id}/live | 4 files | `auth.py`, `notifications.py` |
| `routes/email_settings.py` | Admin-only email (SMTP) settings | 1 files | `auth.py`, `mailer.py` |
| `routes/library_submissions.py` | Submissions to the company library | 1 files | `auth.py`, `notifications.py`, `routes/shared_libraries.py` |
| `routes/notifications.py` | Notifications center API: every route is scoped to the signed-in user | 1 files | `auth.py`, `mailer.py`, `notifications.py` |
| `routes/oauth.py` | OAuth 2.1 (authorization code + PKCE) for the built-in MCP endpoint | 2 files | `auth.py`, `routes/auth.py` |
| `routes/shared_libraries.py` | Shared (team) component libraries | 2 files | `auth.py`, `notifications.py` |
| `routes/user_libraries.py` | Per-user component libraries: the app-level library store | 1 files | `auth.py` |

## App core

The project in memory, saving and opening, tabs, undo and the server start-up. Almost every file uses it.

| File | What it is | Used by | Uses, outside the core |
|---|---|---|---|
| `api.js` | Calls to the server | 67 files | `auth.js` |
| `app.js` | App start-up, menus and study buttons | 58 files | `canvas.js`, `shapes.js`, `sidebar.js`, `wiring.js`, `properties.js`, `annotations.js`, `standard-data.js`, `tcc.js` and 72 more |
| `automation.js` | The app's own functions, callable headless | 0 files | `collab.js`, `deliverables.js`, `overview.js`, `issues.js`, `boq.js`, `retic-report.js`, `plan-export.js`, `retic.js` and 13 more |
| `constants.js` | Constants, field help and component defaults | 87 files | `iec-60364-data.js` |
| `design-path.js` | Design path: where is this design, and what is the next step? | 3 files | `issues.js`, `lightws.js`, `solar.js`, `plan.js`, `room-schedule.js`, `site-wizard.js` |
| `header.js` | Top bar | 4 files | `resultspanel.js`, `help-guides.js`, `plan-loads.js`, `issues.js`, `schedules.js`, `lightws.js`, `canvas.js`, `properties.js` |
| `history.js` | One project history | 9 files | `plan.js`, `retic.js`, `roadplan.js`, `canvas.js` |
| `links.js` | One table of every link between workspaces | 11 files | `roadplan.js`, `plan-sync.js`, `canvas.js`, `properties.js`, `plan.js`, `plan-engine.js`, `plan-ui.js`, `retic.js` and 2 more |
| `mobile.js` | Mobile Interface Controller | 5 files | `canvas.js`, `resultspanel.js`, `symbols.js`, `shapes.js`, `properties.js`, `dbschedule.js`, `tcc.js`, `resultview.js` and 6 more |
| `project.js` | Saving, opening and exporting projects | 25 files | `quote.js`, `sheetprint.js`, `sldexport.js`, `deliverables.js`, `reports.js`, `quantities.js`, `boq.js`, `canvas.js` and 9 more |
| `projectsettings.js` | Project › Project settings… | 2 files | `properties.js`, `canvas.js`, `sidebar.js` |
| `revisions.js` | Revision Timeline | 6 files | `canvas.js`, `properties.js`, `notifications.js` |
| `savebackup.js` | The browser copy of unsaved work, and settling a save against a newer server version | 6 files | `collab.js` |
| `savestate.js` | The save-state chip and autosave | 7 files |  |
| `startscreen.js` | The start screen (Project › New, and the first sign-in) | 5 files | `issues.js`, `stale-results.js`, `overview.js` |
| `state.js` | The project in memory | 194 files | `plan-defs.js`, `cases.js`, `stale-results.js`, `resultspanel.js`, `sidebar.js`, `plan-engine.js`, `standard-data.js`, `annotations.js` and 14 more |
| `sync.js` | Keeps the tabs in step with each other | 12 files | `plan.js`, `canvas.js`, `schedules.js`, `collab-data.js`, `plan-sync.js`, `roadplan.js`, `streetlight.js`, `plan-circuits.js` and 2 more |
| `undo.js` | Undo/Redo Manager | 32 files | `earthgrid.js`, `canvas.js`, `properties.js`, `tcc.js` |
| `undonames.js` | Names for the undo of the plan, Demand and the road plan | 3 files |  |
| `workspaces.js` | Project type & workspace visibility | 22 files | `lightws.js`, `plan-defs.js`, `wifi.js`, `cctv.js`, `plan.js`, `plan-ui.js`, `issues.js` |
| `ws-steps.js` | One step control for the WiFi and CCTV tabs, in the look of the Solar steps | 2 files |  |
| `wshead.js` | One header layout for every workspace | 1 files |  |
| `__init__.py` | Python package marker | 0 files |  |
| `analysis/__init__.py` | Python package marker | 0 files |  |
| `automation.py` | Headless app runner | 1 files |  |
| `main.py` | Server start-up | 0 files | `auth.py`, `mailer.py`, `routes/admin.py`, `routes/auth.py`, `routes/collab.py`, `routes/drawing_dxf.py`, `routes/email_settings.py`, `routes/library_submissions.py` and 7 more |
| `mcp_server.py` | Tools for AI assistants (MCP) | 1 files | `auth.py`, `routes/oauth.py` |
| `models/__init__.py` | Python package marker | 0 files |  |
| `models/database.py` | Database tables | 20 files |  |
| `models/schemas.py` | Checks on data sent to and from the server | 39 files | `analysis/conductor_temp.py`, `analysis/line_geometry.py`, `analysis/line_rating.py` |
| `routes/__init__.py` | Python package marker | 0 files |  |
| `routes/_http.py` | Small HTTP helpers shared by the download routes | 3 files |  |
| `routes/analysis.py` | Server addresses for calculations | 1 files |  |
| `routes/automation.py` | POST /api/automation/run | 1 files | `auth.py` |
| `routes/projects.py` | Project and Folder CRUD routes (auth-gated, owner-scoped + sharing) | 1 files | `auth.py`, `notifications.py`, `routes/collab.py` |

## Shared screen tools

Messages, editable tables, search boxes and the 3D viewer.

| File | What it is | Used by | Uses, outside the core |
|---|---|---|---|
| `geom3d.js` | Pure helpers shared by the 3D views (View3D, its WebGL backend, Roof3D, Light3D, Road3D) | 1 files |  |
| `grid.js` | Excel-style editing for every table you type into | 10 files |  |
| `searchselect.js` | Search box for long lists | 10 files |  |
| `ui.js` | Shared UI helpers | 142 files |  |
| `view3d-gl.js` | The WebGL2 backend of View3D | 1 files |  |
| `view3d.js` | An orbit-camera 3D view on a 2D canvas | 7 files |  |

## Server addresses

| Address | Engine | Called from |
|---|---|---|
| `GET /api/health` |  | `auth.js` |
| `POST /api/mcp` |  | MCP tools |
| `GET /api/mcp` |  | MCP tools |
| `DELETE /api/mcp` |  | MCP tools |
| `GET /api/admin/projects` |  | `auth.js` |
| `POST /api/admin/projects/{project_id}/transfer` |  | `auth.js` |
| `POST /api/analysis/fault` | `analysis/fault.py` | `app.js`, `properties.js`, `stale-results.js` |
| `POST /api/analysis/open-conductor` | `analysis/fault.py` | `app.js` |
| `POST /api/analysis/two-conductor-open` | `analysis/fault.py` | `app.js` |
| `POST /api/analysis/simultaneous-fault` | `analysis/fault.py` | `app.js` |
| `POST /api/analysis/loadflow` | `analysis/loadflow.py` | `app.js`, `stale-results.js` |
| `POST /api/analysis/loadflow-cases` | `analysis/loadflow_cases.py` | `lfstudy.js` |
| `POST /api/analysis/voltage-stability` | `analysis/voltage_stability.py` | `voltage-stability.js` |
| `POST /api/analysis/contingency` | `analysis/contingency.py` | `contingency.js` |
| `POST /api/analysis/timeseries-loadflow` | `analysis/timeseries_loadflow.py` | `timeseries.js` |
| `POST /api/analysis/harmonics` | `analysis/harmonics.py` | `app.js` |
| `POST /api/analysis/frequency-scan` | `analysis/frequency_scan.py` | `freqscan.js` |
| `POST /api/analysis/opf` | `analysis/optimal_powerflow.py` | `opf.js` |
| `POST /api/analysis/filter-sizing` | `analysis/filter_sizing.py` | `filtersizing.js` |
| `POST /api/analysis/capacitor-placement` | `analysis/capacitor_placement.py` | `capplace.js` |
| `POST /api/analysis/flicker` | `analysis/flicker.py` | `flicker.js` |
| `POST /api/analysis/hosting-capacity` | `analysis/hosting_capacity.py` | `hostingcapacity.js` |
| `POST /api/analysis/reliability` | `analysis/reliability.py` | `reliability.js` |
| `POST /api/analysis/battery-sizing` | `analysis/battery_sizing.py` | `battsizing.js` |
| `POST /api/analysis/unbalanced-loadflow` | `analysis/unbalanced_loadflow.py` | `app.js`, `stale-results.js` |
| `POST /api/analysis/dc-loadflow` | `analysis/dc_loadflow.py` | `app.js`, `stale-results.js` |
| `POST /api/analysis/dc-shortcircuit` | `analysis/dc_shortcircuit.py` | `app.js`, `stale-results.js` |
| `POST /api/analysis/arcflash` | `analysis/arcflash.py`, `analysis/fault.py` | `app.js`, `stale-results.js` |
| `POST /api/analysis/dc-arcflash` | `analysis/dc_arcflash.py` | `app.js`, `stale-results.js` |
| `POST /api/analysis/line-constants` | `analysis/line_geometry.py` | `line-geometry.js` |
| `POST /api/analysis/line-rating` | `analysis/line_rating.py` | `line-geometry.js` |
| `POST /api/analysis/line-sag` | `analysis/line_sag.py` | `line-geometry.js` |
| `POST /api/analysis/line-spotting` | `analysis/line_spotting.py` | `line-profile.js` |
| `GET /api/analysis/line-structures` | `analysis/line_structures.py` | `line-profile.js` |
| `POST /api/analysis/line-profile` | `analysis/line_profile.py` | `line-profile.js` |
| `POST /api/analysis/cable-sizing` | `analysis/cable_sizing.py` | `app.js`, `stale-results.js` |
| `POST /api/analysis/db-circuit-check` | `analysis/db_circuit_check.py` | `dbschedule.js` |
| `POST /api/analysis/db-cable-size` | `analysis/db_circuit_check.py` | `dbcablesize.js` |
| `POST /api/analysis/building-circuits` | `analysis/building_circuits.py` | `plan-bdauto.js` |
| `POST /api/analysis/fixes` | `analysis/fixes.py` | `fixes.js` |
| `POST /api/analysis/fix-all` | `analysis/fixes.py` | `fixes.js` |
| `POST /api/analysis/retic-mv-design` | `analysis/retic_mv_design.py` | `plan-mv-design.js` |
| `POST /api/analysis/motor-starting` | `analysis/motor_starting.py` | `app.js`, `stale-results.js` |
| `POST /api/analysis/dynamic-motor-starting` | `analysis/dynamic_motor_starting.py` | `dynmotor.js` |
| `POST /api/analysis/transient-stability` | `analysis/transient_stability.py` | `transient.js` |
| `POST /api/analysis/duty-check` | `analysis/duty_check.py` | `app.js`, `stale-results.js` |
| `POST /api/analysis/fault-ansi` | `analysis/fault_ansi.py` | `app.js`, `stale-results.js` |
| `POST /api/analysis/load-diversity` | `analysis/load_diversity.py` | `app.js`, `stale-results.js` |
| `POST /api/analysis/backup` | `analysis/backup_autonomy.py` | `app.js` |
| `POST /api/analysis/grounding` | `analysis/grounding_system.py` | `app.js`, `stale-results.js` |
| `POST /api/analysis/earth-grid/preview` | `analysis/earth_grid.py`, `analysis/earth_grid_study.py` | `earthgrid.js` |
| `POST /api/analysis/wenner-interpret` | `analysis/grounding_system.py` | `app.js` |
| `POST /api/analysis/admd` | `analysis/admd.py` | `plan-layout-ui.js`, `retic.js` |
| `POST /api/analysis/retic-earth-check` | `analysis/retic_earth.py` | `plan-layout-ui.js`, `retic.js` |
| `POST /api/analysis/retic-lv-design` | `analysis/retic_lv_design.py` | `plan-layout-ui.js` |
| `POST /api/analysis/retic-motor-start` | `analysis/retic_motor_start.py` | `retic.js` |
| `POST /api/analysis/street-lighting` | `analysis/street_lighting.py` | `streetlight.js` |
| `POST /api/analysis/street-lighting/split` | `analysis/street_lighting.py` | `sl-layout-ui.js` |
| `POST /api/analysis/road-lighting` | `analysis/road_lighting.py` | `roadlight.js` |
| `POST /api/analysis/road-plan` | `analysis/road_plan.py` | `roadplan-optimise.js`, `roadplan.js` |
| `POST /api/analysis/road-plan/contributions` | `analysis/road_plan.py` | `roadplan-optimise.js` |
| `POST /api/analysis/road-lighting/photometry` | `analysis/photometry.py` | `photolib.js`, `roadlight.js` |
| `POST /api/analysis/room-lighting` | `analysis/room_lighting.py` | `roomcalc.js` |
| `POST /api/analysis/relux-reference` | `analysis/relux_reference.py` | `roomcalc.js` |
| `POST /api/analysis/room-lighting/layout` | `analysis/room_lighting.py` | `roomcalc.js` |
| `POST /api/analysis/area-lighting` | `analysis/area_lighting.py` | `areacalc.js` |
| `POST /api/analysis/area-lighting/layout` | `analysis/area_lighting.py` | `areacalc.js` |
| `POST /api/analysis/sports-lighting` | `analysis/sports_lighting.py` | `sportslight.js` |
| `POST /api/analysis/sports-lighting/aim` | `analysis/sports_lighting.py` | `sportslight.js` |
| `POST /api/analysis/sports-lighting/aim/compare` | `analysis/sports_aiming.py` | `sportslight.js` |
| `POST /api/analysis/obtrusive-light` | `analysis/obtrusive_light.py` | `obtrusive.js` |
| `POST /api/analysis/emergency-lighting` | `analysis/emergency_lighting.py` | `emergcalc.js` |
| `GET /api/analysis/road-lighting/generic` | `analysis/photometry.py` | `photolib.js` |
| `POST /api/analysis/road-lighting/generic` | `analysis/photometry.py` | `photolib.js`, `roadlight.js` |
| `POST /api/analysis/lightning-risk` | `analysis/lightning_risk.py` | `app.js` |
| `POST /api/analysis/raceway` | `analysis/raceway.py` | `app.js` |
| `POST /api/analysis/study-manager` | `analysis/study_manager.py` | `app.js`, `caseruns.js` |
| `GET /api/analysis/solar-library` | `analysis/pv_data.py`, `analysis/solar_irradiance_data.py` | `solar.js` |
| `POST /api/analysis/solar-size` | `analysis/solar_pv.py` | `solar.js` |
| `POST /api/analysis/solar-row-spacing` | `analysis/solar_pv.py` | `plan-solar-array.js`, `roof3d.js`, `solar.js` |
| `POST /api/analysis/solar-sun-grid` | `analysis/solar_pv.py` | `solar.js` |
| `POST /api/analysis/solar-shading` | `analysis/solar_pv.py` | `solar.js` |
| `POST /api/analysis/solar-protection` | `analysis/solar_pv.py` | `solar.js` |
| `POST /api/analysis/solar-sun` | `analysis/solar_pv.py` | `roof3d.js` |
| `POST /api/auth/register` |  | `auth.js`, `setup.js` |
| `POST /api/auth/login` |  | `auth.js` |
| `GET /api/auth/me` |  | `auth.js` |
| `GET /api/auth/users/search` |  | `sharing.js` |
| `POST /api/auth/change-password` |  | `auth.js` |
| `POST /api/auth/logout` |  | `auth.js` |
| `GET /api/auth/invites` |  | `auth.js` |
| `POST /api/auth/invites` |  | `auth.js` |
| `POST /api/auth/invites/{invite_id}/send` |  | `auth.js` |
| `GET /api/auth/invite-check/{code}` |  | `auth.js` |
| `DELETE /api/auth/invites/{invite_id}` |  | `auth.js` |
| `GET /api/auth/users` |  | `auth.js`, `libraries.js` |
| `PATCH /api/auth/users/{user_id}/admin` |  | `auth.js` |
| `PATCH /api/auth/users/{user_id}/approver` |  | `auth.js` |
| `PATCH /api/auth/users/{user_id}/active` |  | `auth.js` |
| `DELETE /api/auth/users/{user_id}` |  | `auth.js` |
| `POST /api/auth/users/{user_id}/welcome` |  | `auth.js` |
| `POST /api/auth/forgot` |  | `auth.js` |
| `POST /api/auth/users/{user_id}/reset-link` |  | `auth.js` |
| `POST /api/auth/reset` |  | `auth.js` |
| `POST /api/auth/device/start` |  | MCP tools |
| `POST /api/auth/device/poll` |  | MCP tools |
| `GET /api/auth/device/{user_code}` |  | `auth.js` |
| `POST /api/auth/device/{user_code}/approve` |  | `auth.js` |
| `POST /api/auth/device/{user_code}/deny` |  | `auth.js` |
| `POST /api/automation/run` |  | MCP tools |
| `WEBSOCKET /api/projects/{project_id}/live` |  | MCP tools |
| `POST /api/drawing/dxf-export` | `analysis/drawing_dxf.py` | `dxfwriter.js` |
| `GET /api/settings/email` |  | `emailform.js` |
| `PUT /api/settings/email` |  | `emailform.js` |
| `POST /api/settings/email/test` |  | `emailform.js` |
| `POST /api/library-submissions` |  | `submissions.js` |
| `GET /api/library-submissions` |  | `submissions.js` |
| `GET /api/library-submissions/counts` |  | `submissions.js` |
| `GET /api/library-submissions/{sid}` |  | `submissions.js` |
| `POST /api/library-submissions/decide` |  | `submissions.js` |
| `POST /api/library-submissions/{sid}/resubmit` |  | `submissions.js` |
| `DELETE /api/library-submissions/{sid}` |  | `submissions.js` |
| `GET /api/notifications` |  | `notifications.js` |
| `GET /api/notifications/unread-count` |  | `notifications.js` |
| `POST /api/notifications/read` |  | `notifications.js` |
| `GET /api/notifications/preferences` |  | `notifications.js` |
| `PUT /api/notifications/preferences` |  | `notifications.js` |
| `DELETE /api/notifications/{notification_id}` |  | `notifications.js` |
| `GET /api/.well-known/oauth-protected-resource` |  | MCP tools |
| `GET /api/.well-known/oauth-protected-resource/mcp` |  | no screen |
| `GET /api/.well-known/oauth-authorization-server` |  | no screen |
| `GET /api/.well-known/oauth-authorization-server/mcp` |  | no screen |
| `POST /api/oauth/register` |  | no screen |
| `GET /api/oauth/authorize` |  | no screen |
| `GET /api/oauth/consent/{rid}` |  | `auth.js` |
| `POST /api/oauth/consent/{rid}/approve` |  | `auth.js` |
| `POST /api/oauth/consent/{rid}/deny` |  | `auth.js` |
| `POST /api/oauth/token` |  | no screen |
| `POST /api/oauth/revoke` |  | no screen |
| `GET /api/oauth/grants` |  | `auth.js` |
| `DELETE /api/oauth/grants/{grant_id}` |  | `auth.js` |
| `GET /api/plan/dxf-template` | `analysis/plan_dxf_sheets.py` | `plan-dxf.js` |
| `POST /api/plan/dxf-template` | `analysis/plan_dxf_sheets.py` | `plan-dxf.js` |
| `DELETE /api/plan/dxf-template` | `analysis/plan_dxf_sheets.py` | `plan-dxf.js` |
| `POST /api/plan/dxf-export` | `analysis/plan_dxf.py` | `plan-dxf.js` |
| `POST /api/plan/dxf-import` | `analysis/dxf_worker.py` | `plan-dxf-import.js`, `roadplan.js` |
| `POST /api/plan/dxf-terrain` | `analysis/dxf_worker.py` | `line-terrain.js` |
| `POST /api/plan-images` |  | `plan-dxf-import.js`, `plan-images.js` |
| `GET /api/plan-images/{image_id}` |  | `plan-dxf-import.js`, `plan-images.js`, `roadplan-siteplan.js`, `roadplan.js` |
| `PATCH /api/plan-images/{image_id}` |  | `plan-images.js` |
| `DELETE /api/plan-images/{image_id}` |  | The only way to erase one stored plan image. |
| `POST /api/plan-images/cleanup` |  | `plan-ui.js` |
| `GET /api/projects/folders` |  | `project.js` |
| `POST /api/projects/folders` |  | `project.js` |
| `PUT /api/projects/folders/{folder_id}` |  | `project.js` |
| `DELETE /api/projects/folders/{folder_id}` |  | `project.js` |
| `GET /api/projects` |  | `project.js`, `startscreen.js` |
| `POST /api/projects` |  | `automation.js`, `project.js` |
| `GET /api/projects/{project_id}` |  | `savebackup.js` |
| `GET /api/projects/{project_id}/meta` |  | `savebackup.js` |
| `PUT /api/projects/{project_id}` |  | `automation.js`, `project.js` |
| `DELETE /api/projects/{project_id}` |  | `project.js` |
| `PATCH /api/projects/{project_id}/rename` |  | `project.js` |
| `PATCH /api/projects/{project_id}/move` |  | `project.js` |
| `GET /api/projects/{project_id}/export/json` |  | `project.js` |
| `GET /api/projects/{project_id}/shares` |  | `sharing.js` |
| `POST /api/projects/{project_id}/shares` |  | `sharing.js` |
| `PATCH /api/projects/{project_id}/shares/{user_id}` |  | `sharing.js` |
| `DELETE /api/projects/{project_id}/shares/{user_id}` |  | `sharing.js` |
| `GET /api/projects/{project_id}/revisions` |  | `revisions.js` |
| `POST /api/projects/{project_id}/revisions` |  | `revisions.js`, `automation.js` |
| `GET /api/projects/{project_id}/revisions/{revision_id}` |  | `revisions.js` |
| `DELETE /api/projects/{project_id}/revisions/{revision_id}` |  | MCP tools |
| `POST /api/reports/pdf` | `analysis/pdf_reports.py` | `deliverables.js`, `project.js`, `reports.js` |
| `POST /api/reports/solar` | `analysis/solar_report.py` | `solar.js` |
| `POST /api/reports/calculations` | `analysis/pdf_reports.py` | `deliverables.js`, `reports.js` |
| `POST /api/reports/arcflash-labels` | `analysis/pdf_reports.py` | `reports.js` |
| `GET /api/projects/{project_id}/export/csv` | `analysis/changeover.py`, `analysis/fault.py`, `analysis/loadflow.py`, `analysis/offpage.py` | MCP tools |
| `POST /api/reports/deliverables` | `analysis/deliverables_pack.py` | `deliverables.js` |
| `GET /api/shared-libraries` |  | `standard-data.js` |
| `POST /api/shared-libraries` |  | `shared-libs.js` |
| `PATCH /api/shared-libraries/{library_id}` |  | `shared-libs.js` |
| `PUT /api/shared-libraries/{library_id}/company-default` |  | `shared-libs.js` |
| `PUT /api/shared-libraries/{library_id}/currency` |  | `rates.js` |
| `DELETE /api/shared-libraries/{library_id}` |  | `shared-libs.js` |
| `GET /api/shared-libraries/{library_id}/members` |  | `shared-libs.js` |
| `POST /api/shared-libraries/{library_id}/members` |  | `shared-libs.js` |
| `PATCH /api/shared-libraries/{library_id}/members/{user_id}` |  | `shared-libs.js` |
| `DELETE /api/shared-libraries/{library_id}/members/{user_id}` |  | `shared-libs.js` |
| `PUT /api/shared-libraries/{library_id}/entries/{kind}/{entry_id}` |  | `standard-data.js`, `libraries.js` |
| `DELETE /api/shared-libraries/{library_id}/entries/{kind}/{entry_id}` |  | `standard-data.js` |
| `POST /api/shared-libraries/{library_id}/entries/import` |  | `libraries.js`, `shared-libs.js`, `standard-data.js` |
| `POST /api/shared-libraries/{library_id}/entries/upsert` |  | `libraries.js`, `rates.js` |
| `PUT /api/shared-libraries/{library_id}/entries/{kind}/{entry_id}/retired` |  | `libraries.js` |
| `PUT /api/shared-libraries/{library_id}/owner` |  | `libraries.js` |
| `GET /api/shared-libraries/activity` |  | `libraries.js` |
| `GET /api/user-libraries` |  | `standard-data.js` |
| `PUT /api/user-libraries` |  | `standard-data.js` |
| `DELETE /api/user-libraries` |  | MCP tools |
| `GET /api/user-libraries/default-rates` |  | `rates.js` |
| `PUT /api/user-libraries/default-rates` |  | `rates.js` |
| `DELETE /api/user-libraries/default-rates` |  | The only way to erase a user's saved default rates. |
