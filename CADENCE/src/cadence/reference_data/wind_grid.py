"""The wind grid's water flag, shared by the asset match and the wind map.

The adopted return-period files mark each cell water = 1 when its centre is over the ocean or
a lake (step 14 of pot_pilot in CONUS404_Processing). Over the open ocean the fitted gusts are
implausible, and assets are on land, so assets match to the nearest land cell and the wind map
leaves water see-through. Files without a water column work as before, with every cell used.
"""

from pathlib import Path
from typing import List, Union

import polars as pl

WATER_COLUMN = "water"


def water_columns(path: Union[str, Path]) -> List[str]:
    """["water"] when the CSV or Parquet file has the water flag, [] when it doesn't."""
    path = Path(path)
    if path.suffix == ".parquet":
        names = pl.read_parquet_schema(path).keys()
    else:
        names = pl.read_csv(path, n_rows=0).columns
    return [WATER_COLUMN] if WATER_COLUMN in names else []


def land_cells(wind: pl.DataFrame) -> pl.DataFrame:
    """The land cells, when the grid has a water flag. Otherwise every cell."""
    if WATER_COLUMN not in wind.columns:
        return wind
    land = wind.filter(pl.col(WATER_COLUMN) == 0)
    if land.is_empty():
        raise ValueError("the wind grid has no land cells")
    return land
