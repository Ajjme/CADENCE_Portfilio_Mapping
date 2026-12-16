import json
import struct
import zlib
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

import cadence.reference_data.wind_map as wind_map
from cadence.reference_data.year1_damage import GUST_COLUMNS
from cadence.vulnerability import MPS_TO_MPH


def _read_palette_png(path: Path) -> tuple[np.ndarray, bytes, bytes]:
    """Pixels, palette, and transparency of a PNG written by write_palette_png."""
    data = path.read_bytes()
    assert data[:8] == b"\x89PNG\r\n\x1a\n"
    position, chunks = 8, {}
    while position < len(data):
        (length,) = struct.unpack(">I", data[position:position + 4])
        kind = data[position + 4:position + 8]
        body = data[position + 8:position + 8 + length]
        (crc,) = struct.unpack(">I", data[position + 8 + length:position + 12 + length])
        assert zlib.crc32(kind + body) == crc
        chunks[kind] = body
        position += 12 + length
    width, height, depth, color_type = struct.unpack(">IIBB", chunks[b"IHDR"][:10])
    assert (depth, color_type) == (8, 3)
    rows = np.frombuffer(zlib.decompress(chunks[b"IDAT"]), dtype=np.uint8).reshape(height, width + 1)
    assert (rows[:, 0] == 0).all()
    return rows[:, 1:], chunks[b"PLTE"], chunks[b"tRNS"]


def _wind_grid() -> pd.DataFrame:
    """A 20 x 20 grid of cells 0.04 degrees apart near Miami, gusts rising to the east."""
    rows = []
    for lat_idx in range(20):
        for lon_idx in range(20):
            gust_mph = 100 + lon_idx * 3
            rows.append(
                {
                    "lat_idx": lat_idx,
                    "lon_idx": lon_idx,
                    "latitude": 25.0 + lat_idx * 0.04,
                    "longitude": -81.0 + lon_idx * 0.04,
                    **{
                        column: (gust_mph + position * 10) / MPS_TO_MPH
                        for position, column in enumerate(GUST_COLUMNS)
                    },
                    "converged": True,
                }
            )
    return pd.DataFrame(rows)


def test_band_edges_are_five_mph_apart_and_skip_the_extreme_cells():
    gusts = np.concatenate([np.linspace(61.0, 138.0, 998), [-3.0, 420.0]])
    edges = wind_map.band_edges(gusts)
    assert edges[0] == 60 and edges[-1] == 140
    assert np.allclose(np.diff(edges), 5)


def test_band_image_puts_gusts_on_an_edge_in_the_lower_band_and_off_grid_pixels_at_zero():
    edges = np.array([100.0, 105.0, 110.0])
    gusts = np.array([100.0, 105.0, 105.1, 110.0])
    cells = np.array([[0, 1], [2, 3], [-1, 3]])
    image = wind_map.band_image(gusts, cells, edges)
    assert image.tolist() == [[1, 1], [2, 2], [0, 2]]


def test_band_colors_run_from_the_first_stop_to_the_last():
    colors = wind_map.band_colors(7)
    assert len(colors) == 7
    assert colors[0] == wind_map.COLOR_STOPS[0] and colors[-1] == wind_map.COLOR_STOPS[-1]


def test_palette_png_round_trips(tmp_path):
    image = np.array([[0, 1, 2], [2, 1, 0]], dtype=np.uint8)
    path = tmp_path / "bands.png"
    wind_map.write_palette_png(path, image, ["#ff0000", "#00ff00"])
    pixels, palette, transparency = _read_palette_png(path)
    assert pixels.tolist() == image.tolist()
    assert palette == bytes([0, 0, 0, 255, 0, 0, 0, 255, 0])
    assert transparency == bytes([0])


def test_pixel_rows_are_square_in_web_mercator():
    longitudes, latitudes, bottom = wind_map.pixel_grid(-100.0, 20.0, -60.0, 50.0, 400)
    step = np.radians(40.0) / 400
    assert len(longitudes) == 400
    assert np.allclose(np.diff(wind_map.mercator_y(latitudes)), -step)
    assert bottom <= 20.0 < bottom + np.degrees(step) * 2


def test_build_wind_map_colors_each_pixel_by_its_nearest_cell(tmp_path):
    wind = _wind_grid()
    wind.to_parquet(tmp_path / "wind_return_periods.parquet")
    legend = wind_map.build_wind_map(tmp_path, width=200)

    folder = tmp_path / wind_map.MAP_DIRNAME
    assert json.loads((folder / "wind_gusts.json").read_text()) == legend
    assert sorted(legend["images"]) == sorted(str(wind_map.return_period(c)) for c in GUST_COLUMNS)
    assert legend["images"]["10"]["bands"][0]["low_mph"] < legend["images"]["500"]["bands"][0]["low_mph"]
    (west, north), _, (east, south), _ = legend["coordinates"]
    assert (west, east, north) == (-81.0, -81.0 + 19 * 0.04, 25.0 + 19 * 0.04)
    assert south <= 25.0

    image = legend["images"]["100"]
    pixels, palette, _ = _read_palette_png(folder / image["file"])
    assert pixels.shape == (legend["height"], 200)
    longitudes, latitudes, _ = wind_map.pixel_grid(west, 25.0, east, north, 200)
    edges = [band["low_mph"] for band in image["bands"]] + [image["bands"][-1]["high_mph"]]
    gusts = wind[GUST_COLUMNS[3]].to_numpy() * MPS_TO_MPH
    for row, column in [(0, 0), (len(latitudes) // 2, 100), (len(latitudes) - 1, 199)]:
        distance = (wind["latitude"] - latitudes[row]) ** 2 + (wind["longitude"] - longitudes[column]) ** 2
        gust = gusts[distance.idxmin()]
        band = pixels[row, column]
        below = band == 1 and gust <= edges[0]
        above = band == len(image["bands"]) and gust > edges[-1]
        assert edges[band - 1] < gust <= edges[band] or below or above
    assert len(palette) == 3 * (len(image["bands"]) + 1)


def test_build_wind_map_leaves_water_see_through_and_bands_land_only(tmp_path):
    wind = _wind_grid()
    # the eastern half is water, with gusts far above the land's
    wind["water"] = (wind["lon_idx"] >= 10).astype("int8")
    for column in GUST_COLUMNS:
        wind.loc[wind["water"] == 1, column] = 400 / MPS_TO_MPH
    wind.to_parquet(tmp_path / "wind_return_periods.parquet")
    legend = wind_map.build_wind_map(tmp_path, width=200)

    image = legend["images"]["100"]
    assert image["bands"][-1]["high_mph"] < 200
    pixels, _, _ = _read_palette_png(tmp_path / wind_map.MAP_DIRNAME / image["file"])
    (west, north), _, (east, _), _ = legend["coordinates"]
    longitudes, latitudes, _ = wind_map.pixel_grid(west, 25.0, east, north, 200)
    middle_row = len(latitudes) // 2
    water_side = longitudes > -81.0 + 10 * 0.04
    land_side = longitudes < -81.0 + 9 * 0.04
    assert (pixels[middle_row, water_side] == 0).all()
    assert (pixels[middle_row, land_side] > 0).all()


def test_build_wind_map_needs_the_wind_file(tmp_path):
    with pytest.raises(FileNotFoundError, match="wind_return_periods.parquet"):
        wind_map.build_wind_map(tmp_path)
