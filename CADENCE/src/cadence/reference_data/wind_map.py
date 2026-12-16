"""Build the wind hazard map layer: one image per return period, for the React map.

Each image colors every CONUS404 cell by its 3-second gust, in 5 mph bands. Each
return period gets its own bands, so the 10-year map isn't washed out by the
500-year range. A few cells have extreme fitted gusts (near 0 or over 300 mph),
so the bands stop at the 0.5th and 99.5th percentiles and the first and last
bands hold everything beyond them. The gusts come from wind_return_periods.parquet, and each pixel takes the gust of
its nearest grid cell. When the grid has a water flag, pixels whose nearest cell is over water are
left see-through and the bands come from land cells only, since the fitted gusts over the open
ocean are implausible and assets match to the nearest land cell (wind_grid.py). So the color
under an asset is the gust its results use, except within a couple of km of the coast, where
the asset's land cell can be a little farther than the nearest cell.

The images are drawn in Web Mercator, the projection web maps use, so MapLibre
can lay them on the map as they are. They live on Cloudflare R2 next to the
precomputed files, and the browser loads them straight from there.

Run from the CADENCE folder once wind_return_periods.parquet is downloaded:

    python -m cadence.reference_data.wind_map

It writes Data/Precomputed/map/: wind_gusts_rp10.png ... wind_gusts_rp500.png,
plus wind_gusts.json with the map corners and each image's bands and colors
for the legend.
Data/Precomputed/README.md says how to upload them.

ZIP, county, and state shapes are not built here. The map only draws the few
regions a run's assets are in, so the backend sends those.
"""

import argparse
import json
import math
import struct
import time
import zlib
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Optional, Sequence

import numpy as np
import pandas as pd
from scipy.spatial import cKDTree

from cadence.reference_data.precomputed import WIND_FILE, precomputed_root
from cadence.reference_data.wind_grid import WATER_COLUMN, water_columns
from cadence.reference_data.year1_damage import GUST_COLUMNS
from cadence.ui.paths import CADENCE_ROOT
from cadence.vulnerability import MPS_TO_MPH

MAP_DIRNAME = "map"
LAYER_NAME = "wind_gusts"
BAND_WIDTH_MPH = 5
# About 2 km a pixel across the CONUS404 grid, half a grid cell.
DEFAULT_WIDTH_PIXELS = 4096
# The bands span these percentiles of each return period's cells. The first and last bands are open-ended.
BAND_PERCENTILES = (0.5, 99.5)
# Grid cells are 4 km apart, so a pixel farther than this from every cell is off the grid.
MAX_CELL_DISTANCE_KM = 4.0
EARTH_RADIUS_KM = 6371.0088
# Light to dark: light yellow, orange, red, deep plum. Bands are spaced evenly along it.
COLOR_STOPS = ("#fff3b0", "#fdb44b", "#e8590c", "#b2182b", "#5e0b4e")
DEFAULT_PRECOMPUTED_ROOT = precomputed_root(CADENCE_ROOT / "Data")


def return_period(column: str) -> int:
    """10 from "rp_10_3sec_gust"."""
    return int(column.split("_")[1])


def band_edges(gusts: np.ndarray, width: float = BAND_WIDTH_MPH) -> np.ndarray:
    """Band edges for one return period, every width mph across the middle 99% of its cells.

    The first band also holds the gusts below it, and the last the gusts above it.
    """
    low, high = np.percentile(gusts, BAND_PERCENTILES)
    first = math.floor(float(low) / width) * width
    last = math.ceil(float(high) / width) * width
    if last == first:
        last = first + width
    return np.arange(first, last + width / 2, width)


def band_colors(count: int) -> List[str]:
    """count hex colors spread evenly along COLOR_STOPS."""
    stops = np.array([[int(color[i:i + 2], 16) for i in (1, 3, 5)] for color in COLOR_STOPS], dtype=float)
    positions = np.linspace(0, 1, len(stops))
    where = np.linspace(0, 1, count) if count > 1 else np.array([0.0])
    channels = [np.interp(where, positions, stops[:, channel]) for channel in range(3)]
    return ["#" + "".join(f"{round(value):02x}" for value in rgb) for rgb in zip(*channels)]


def mercator_y(latitude: np.ndarray) -> np.ndarray:
    """Web Mercator's north-south coordinate, in radians."""
    return np.log(np.tan(np.pi / 4 + np.radians(latitude) / 2))


def latitude_from_mercator(y: np.ndarray) -> np.ndarray:
    return np.degrees(2 * np.arctan(np.exp(y)) - np.pi / 2)


def pixel_grid(
    west: float, south: float, east: float, north: float, width: int,
) -> tuple[np.ndarray, np.ndarray, float]:
    """Longitudes of each pixel column, latitudes of each pixel row (top row first), and the image's bottom edge.

    Pixels are square in Web Mercator, so rows are evenly spaced in mercator_y.
    The bottom edge lands at or just below south, since the height is whole pixels.
    """
    step = math.radians(east - west) / width
    top, bottom = float(mercator_y(np.array(north))), float(mercator_y(np.array(south)))
    height = max(1, math.ceil((top - bottom) / step))
    longitudes = west + (np.arange(width) + 0.5) * (east - west) / width
    latitudes = latitude_from_mercator(top - (np.arange(height) + 0.5) * step)
    bottom_edge = float(latitude_from_mercator(np.array(top - height * step)))
    return longitudes, latitudes, bottom_edge


def unit_sphere_xyz(latitude: np.ndarray, longitude: np.ndarray) -> np.ndarray:
    """Points on a unit sphere, so straight-line distance ranks like distance on the Earth."""
    lat, lon = np.radians(latitude), np.radians(longitude)
    return np.column_stack([np.cos(lat) * np.cos(lon), np.cos(lat) * np.sin(lon), np.sin(lat)])


def nearest_cells(wind: pd.DataFrame, longitudes: np.ndarray, latitudes: np.ndarray) -> np.ndarray:
    """For each pixel (rows x columns), the row of wind nearest it, or -1 when off the grid."""
    tree = cKDTree(unit_sphere_xyz(wind["latitude"].to_numpy(), wind["longitude"].to_numpy()))
    max_chord = 2 * math.sin(MAX_CELL_DISTANCE_KM / EARTH_RADIUS_KM / 2)
    result = np.full((len(latitudes), len(longitudes)), -1, dtype=np.int64)
    for row, latitude in enumerate(latitudes):
        points = unit_sphere_xyz(np.full(len(longitudes), latitude), longitudes)
        distance, index = tree.query(points, k=1, distance_upper_bound=max_chord, workers=-1)
        result[row] = np.where(np.isfinite(distance), index, -1)
    return result


def band_image(gusts: np.ndarray, cells: np.ndarray, edges: np.ndarray) -> np.ndarray:
    """Palette indexes for one return period: 0 off the grid, then 1 for the first band, 2 the next...

    A band holds gusts with low < gust <= high. Gusts below the first edge go in
    the first band, and gusts above the last edge go in the last band.
    """
    bands = np.searchsorted(edges, gusts, side="left").clip(1, len(edges) - 1)
    image = np.zeros(cells.shape, dtype=np.uint8)
    on_grid = cells >= 0
    image[on_grid] = bands[cells[on_grid]]
    return image


def write_palette_png(path: Path, image: np.ndarray, colors: Sequence[str]) -> None:
    """Write an 8-bit palette PNG where index 0 is see-through and 1.. are colors.

    Written by hand with zlib, so building the map needs no imaging library.
    """
    if len(colors) > 255:
        raise ValueError("a palette PNG holds at most 255 colors plus see-through")
    height, width = image.shape
    palette = bytes([0, 0, 0]) + b"".join(bytes.fromhex(color[1:]) for color in colors)
    transparency = bytes([0])
    rows = np.hstack([np.zeros((height, 1), dtype=np.uint8), image.astype(np.uint8)])

    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    header = struct.pack(">IIBBBBB", width, height, 8, 3, 0, 0, 0)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", header)
        + chunk(b"PLTE", palette)
        + chunk(b"tRNS", transparency)
        + chunk(b"IDAT", zlib.compress(rows.tobytes(), 9))
        + chunk(b"IEND", b"")
    )


def build_wind_map(
    precomputed: Path = DEFAULT_PRECOMPUTED_ROOT, width: int = DEFAULT_WIDTH_PIXELS,
) -> Dict[str, object]:
    """Write one image per return period and the legend file. Returns the legend."""
    wind_path = precomputed / WIND_FILE
    if not wind_path.is_file():
        raise FileNotFoundError(f"{wind_path} is missing - start the app or backend once to download it")
    started = time.perf_counter()
    wind = pd.read_parquet(wind_path, columns=["latitude", "longitude", *GUST_COLUMNS, *water_columns(wind_path)])
    gusts = wind[list(GUST_COLUMNS)] * MPS_TO_MPH
    if not np.isfinite(gusts.to_numpy()).all() or not np.isfinite(wind[["latitude", "longitude"]].to_numpy()).all():
        raise ValueError("wind grid has missing coordinates or gusts")

    west, east = float(wind["longitude"].min()), float(wind["longitude"].max())
    south, north = float(wind["latitude"].min()), float(wind["latitude"].max())
    longitudes, latitudes, bottom_edge = pixel_grid(west, south, east, north, width)
    cells = nearest_cells(wind, longitudes, latitudes)
    land = np.ones(len(wind), dtype=bool)
    if WATER_COLUMN in wind:
        land = wind[WATER_COLUMN].to_numpy() == 0
        if not land.any():
            raise ValueError("wind grid has no land cells")
        over_water = cells >= 0
        over_water[over_water] = ~land[cells[over_water]]
        cells[over_water] = -1
    print(f"[wind map] matched {cells.size:,} pixels to grid cells ({time.perf_counter() - started:.0f} s)", flush=True)

    output = precomputed / MAP_DIRNAME
    images = {}
    for column in GUST_COLUMNS:
        period = return_period(column)
        values = gusts[column].to_numpy()
        edges = band_edges(values[land])
        colors = band_colors(len(edges) - 1)
        name = f"{LAYER_NAME}_rp{period}.png"
        write_palette_png(output / name, band_image(values, cells, edges), colors)
        images[str(period)] = {
            "file": name,
            # The first band also covers lower gusts, and the last band higher ones.
            "bands": [
                {"low_mph": int(low), "high_mph": int(high), "color": color}
                for low, high, color in zip(edges[:-1], edges[1:], colors)
            ],
        }

    legend = {
        "layer": LAYER_NAME,
        "units": "mph, 3-second gust",
        # Corners for a MapLibre image source: top left, top right, bottom right, bottom left.
        "coordinates": [[west, north], [east, north], [east, bottom_edge], [west, bottom_edge]],
        "width": width,
        "height": len(latitudes),
        "images": images,
        "source": WIND_FILE,
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }
    (output / f"{LAYER_NAME}.json").write_text(json.dumps(legend, indent=2) + "\n", encoding="utf-8")
    size = sum((output / image["file"]).stat().st_size for image in images.values())
    print(
        f"[wind map] {len(images)} images ({size / 1e6:.1f} MB), {width} x {len(latitudes)} pixels, "
        f"in {output} ({time.perf_counter() - started:.0f} s)",
        flush=True,
    )
    for period, image in images.items():
        bands = image["bands"]
        print(f"  {period}-year: {len(bands)} bands, {bands[0]['low_mph']} to {bands[-1]['high_mph']} mph", flush=True)
    return legend


def main(arguments: Optional[Sequence[str]] = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        "--precomputed", type=Path, default=DEFAULT_PRECOMPUTED_ROOT,
        help="the folder with wind_return_periods.parquet",
    )
    parser.add_argument("--width", type=int, default=DEFAULT_WIDTH_PIXELS, help="image width in pixels")
    args = parser.parse_args(arguments)
    build_wind_map(args.precomputed, args.width)


if __name__ == "__main__":
    main()
