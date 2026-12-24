"""Overhead conductor library: resistance, reactance and rating of each conductor.

A file of its own because cable sizing, line geometry and line rating all read it.
"""

# [P4] Backend mirror of frontend/js/constants.js STANDARD_OVERHEAD_LINES —
# codeword ACSR/AAAC bare conductors. STANDARD_CABLES above has no BARE/
# overhead entries (it's all insulated cable), so the recommend-on-fail
# search (_find_minimum_size) previously could
# never suggest an overhead conductor for a failing overhead line; this
# table lets it search the right catalogue. r_per_km/x_per_km/r0_per_km/
# x0_per_km are at 20°C per the codeword-conductor convention (BS 215 /
# IEC 61089), matching conductor_temp.py's documented base — resistance_at()
# corrects to DEFAULT_OVERHEAD_TEMP_C before use, same as the main sizing
# loop's r_per_km. Keep in sync with the frontend table if it changes.
STANDARD_OVERHEAD_LINES = [
    {"id": "acsr_squirrel", "name": "ACSR Squirrel (21 mm²)", "material": "ACSR", "size_mm2": 21, "strands": "6/1", "wire_mm": 2.11, "od_mm": 6.33, "r_per_km": 1.3677, "x_per_km": 0.412, "rated_amps": 144},
    {"id": "acsr_gopher", "name": "ACSR Gopher (26 mm²)", "material": "ACSR", "size_mm2": 26, "strands": "6/1", "wire_mm": 2.36, "od_mm": 7.08, "r_per_km": 1.093, "x_per_km": 0.4, "rated_amps": 159},
    {"id": "acsr_weasel", "name": "ACSR Weasel (32 mm²)", "material": "ACSR", "size_mm2": 32, "strands": "6/1", "wire_mm": 2.59, "od_mm": 7.77, "r_per_km": 0.9077, "x_per_km": 0.391, "rated_amps": 179},
    {"id": "acsr_fox", "name": "ACSR Fox (37 mm²)", "material": "ACSR", "size_mm2": 37, "strands": "6/1", "wire_mm": 2.79, "od_mm": 8.37, "r_per_km": 0.7822, "x_per_km": 0.388, "rated_amps": 204},
    {"id": "acsr_ferret", "name": "ACSR Ferret (42 mm²)", "material": "ACSR", "size_mm2": 42, "strands": "6/1", "wire_mm": 3.0, "od_mm": 9.0, "r_per_km": 0.6766, "x_per_km": 0.383, "rated_amps": 217},
    {"id": "acsr_rabbit", "name": "ACSR Rabbit (53 mm²)", "material": "ACSR", "size_mm2": 53, "strands": "6/1", "wire_mm": 3.35, "od_mm": 10.05, "r_per_km": 0.5426, "x_per_km": 0.371, "rated_amps": 250},
    {"id": "acsr_mink", "name": "ACSR Mink (63 mm²)", "material": "ACSR", "size_mm2": 63, "strands": "6/1", "wire_mm": 3.66, "od_mm": 10.98, "r_per_km": 0.4546, "x_per_km": 0.366, "rated_amps": 282},
    {"id": "acsr_dog", "name": "ACSR Dog (105 mm²)", "material": "ACSR", "size_mm2": 105, "strands": "6/7", "wire_mm": 4.72, "od_mm": 14.15, "r_per_km": 0.2733, "x_per_km": 0.35, "rated_amps": 393},
    {"id": "acsr_hare", "name": "ACSR Hare (105 mm²)", "material": "ACSR", "size_mm2": 105, "strands": "6/1", "wire_mm": 4.72, "od_mm": 14.16, "r_per_km": 0.2733, "x_per_km": 0.348, "rated_amps": 393},
    {"id": "acsr_wolf", "name": "ACSR Wolf (158 mm²)", "material": "ACSR", "size_mm2": 158, "strands": "30/7", "wire_mm": 2.59, "od_mm": 18.13, "r_per_km": 0.1828, "x_per_km": 0.331, "rated_amps": 522},
    {"id": "acsr_lynx", "name": "ACSR Lynx (183 mm²)", "material": "ACSR", "size_mm2": 183, "strands": "30/7", "wire_mm": 2.79, "od_mm": 19.53, "r_per_km": 0.1576, "x_per_km": 0.32, "rated_amps": 571},
    {"id": "acsr_chickadee", "name": "ACSR Chickadee (201 mm²)", "material": "ACSR", "size_mm2": 201, "strands": "18/1", "wire_mm": 3.77, "od_mm": 18.87, "r_per_km": 0.1427, "x_per_km": 0.321, "rated_amps": 583},
    {"id": "acsr_panther", "name": "ACSR Panther (212 mm²)", "material": "ACSR", "size_mm2": 212, "strands": "30/7", "wire_mm": 3.0, "od_mm": 21.0, "r_per_km": 0.1363, "x_per_km": 0.319, "rated_amps": 634},
    {"id": "acsr_bear", "name": "ACSR Bear (264 mm²)", "material": "ACSR", "size_mm2": 264, "strands": "30/7", "wire_mm": 3.35, "od_mm": 23.45, "r_per_km": 0.1093, "x_per_km": 0.314, "rated_amps": 739},
    {"id": "acsr_kingbird", "name": "ACSR Kingbird (323 mm²)", "material": "ACSR", "size_mm2": 323, "strands": "18/1", "wire_mm": 4.78, "od_mm": 23.9, "r_per_km": 0.0891, "x_per_km": 0.308, "rated_amps": 804},
    {"id": "acsr_goat", "name": "ACSR Goat (324 mm²)", "material": "ACSR", "size_mm2": 324, "strands": "30/7", "wire_mm": 3.71, "od_mm": 25.97, "r_per_km": 0.0891, "x_per_km": 0.308, "rated_amps": 851},
    {"id": "acsr_tern", "name": "ACSR Tern (404 mm²)", "material": "ACSR", "size_mm2": 404, "strands": "45/7", "wire_mm": 3.38, "od_mm": 27.0, "r_per_km": 0.0718, "x_per_km": 0.299, "rated_amps": 932},
    {"id": "acsr_zebra", "name": "ACSR Zebra (429 mm²)", "material": "ACSR", "size_mm2": 429, "strands": "54/7", "wire_mm": 3.18, "od_mm": 28.62, "r_per_km": 0.0674, "x_per_km": 0.297, "rated_amps": 981},
    {"id": "aaac_acacia", "name": "AAAC Acacia (24 mm²)", "material": "AAAC", "size_mm2": 24, "strands": "7", "wire_mm": 2.08, "od_mm": 6.24, "r_per_km": 1.39, "x_per_km": 0.397, "rated_amps": 151},
    {"id": "aaac_35", "name": "AAAC 35 (42 mm²)", "material": "AAAC", "size_mm2": 42, "strands": "7", "wire_mm": 2.77, "od_mm": 8.31, "r_per_km": 0.785, "x_per_km": 0.379, "rated_amps": 219},
    {"id": "aaac_50", "name": "AAAC 50 mm²", "material": "AAAC", "size_mm2": 50, "strands": "7", "wire_mm": 3.02, "od_mm": 9.06, "r_per_km": 0.6752, "x_per_km": 0.372, "rated_amps": 220},
    {"id": "aaac_pine", "name": "AAAC Pine (72 mm²)", "material": "AAAC", "size_mm2": 72, "strands": "7", "wire_mm": 3.61, "od_mm": 10.83, "r_per_km": 0.462, "x_per_km": 0.362, "rated_amps": 306},
    {"id": "aaac_100", "name": "AAAC 100 mm²", "material": "AAAC", "size_mm2": 100, "strands": "19", "wire_mm": 2.59, "od_mm": 12.95, "r_per_km": 0.3388, "x_per_km": 0.351, "rated_amps": 346},
    {"id": "aaac_oak", "name": "AAAC Oak (119 mm²)", "material": "AAAC", "size_mm2": 119, "strands": "7", "wire_mm": 4.65, "od_mm": 13.95, "r_per_km": 0.279, "x_per_km": 0.346, "rated_amps": 411},
    {"id": "aaac_150", "name": "AAAC 150 mm²", "material": "AAAC", "size_mm2": 150, "strands": "19", "wire_mm": 3.17, "od_mm": 15.85, "r_per_km": 0.2222, "x_per_km": 0.336, "rated_amps": 454},
    {"id": "aaac_200", "name": "AAAC 200 mm²", "material": "AAAC", "size_mm2": 200, "strands": "19", "wire_mm": 3.66, "od_mm": 18.3, "r_per_km": 0.1657, "x_per_km": 0.325, "rated_amps": 550},
    # LV aerial bundled conductor (SANS 1418), insulated: see is_abc()
    {"id": "abc_16", "name": "ABC 3×16 + 54.6 mm²", "material": "ABC", "size_mm2": 16, "strands": "abc", "wire_mm": 0, "od_mm": 29.3, "r_per_km": 1.91, "x_per_km": 0.091, "rated_amps": 87},
    {"id": "abc_25", "name": "ABC 3×25 + 54.6 mm²", "material": "ABC", "size_mm2": 25, "strands": "abc", "wire_mm": 0, "od_mm": 33.0, "r_per_km": 1.2, "x_per_km": 0.09, "rated_amps": 111},
    {"id": "abc_35", "name": "ABC 3×35 + 54.6 mm²", "material": "ABC", "size_mm2": 35, "strands": "abc", "wire_mm": 0, "od_mm": 35.5, "r_per_km": 0.868, "x_per_km": 0.09, "rated_amps": 138},
    {"id": "abc_50", "name": "ABC 3×50 + 54.6 mm²", "material": "ABC", "size_mm2": 50, "strands": "abc", "wire_mm": 0, "od_mm": 38.0, "r_per_km": 0.641, "x_per_km": 0.084, "rated_amps": 168},
    {"id": "abc_70", "name": "ABC 3×70 + 54.6 mm²", "material": "ABC", "size_mm2": 70, "strands": "abc", "wire_mm": 0, "od_mm": 42.5, "r_per_km": 0.443, "x_per_km": 0.083, "rated_amps": 213},
    {"id": "abc_95", "name": "ABC 3×95 + 54.6 mm²", "material": "ABC", "size_mm2": 95, "strands": "abc", "wire_mm": 0, "od_mm": 46.5, "r_per_km": 0.32, "x_per_km": 0.08, "rated_amps": 258},
    {"id": "abc_120", "name": "ABC 3×120 + 70 mm²", "material": "ABC", "size_mm2": 120, "strands": "abc", "wire_mm": 0, "od_mm": 50.5, "r_per_km": 0.253, "x_per_km": 0.078, "rated_amps": 300},
    {"id": "abc_150", "name": "ABC 3×150 + 70 mm²", "material": "ABC", "size_mm2": 150, "strands": "abc", "wire_mm": 0, "od_mm": 52.5, "r_per_km": 0.206, "x_per_km": 0.077, "rated_amps": 339},
]
