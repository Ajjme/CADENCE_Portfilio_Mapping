"""Read one saved run's map: where each asset is, its result, and region shapes.

Plain Python with no Streamlit in it, like run_results.py and run_hazard.py, so
the Streamlit opportunity maps (cadence.ui.results_data and results_map) and the
FastAPI backend (cadence.api) build the same map from the same run.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import duckdb
import geopandas as gpd
import numpy as np
import pandas as pd

from cadence.economics.run_results import sql_path
from cadence.reference_data.economics_assets import FIPS_TO_STATE
from cadence.reference_data.material_price_expansion import normalize_county_geoid

# Each region the map can group assets by, and the run column that names it.
MAP_REGIONS = {"ZIP / ZCTA": "zip_code", "County": "county_fips", "State": "state_code"}
MAP_METRICS = {
    "cumulative_avoided_damage_usd": "Cumulative avoided damage",
    "net_present_value_usd": "Final NPV",
}
REPLACEMENTS = ("NEW_ASPHALT", "NEW_METAL", "NEW_TILE")
# The map's replacement choice for each asset's best option.
BEST = "BEST"
# How much each region's shapes are simplified before drawing, in degrees.
MAP_SIMPLIFY_DEGREES = {"ZIP / ZCTA": 0.002, "County": 0.005, "State": 0.005}
ZCTA_ID_COLUMN = "ZCTA5CE20"


def read_map_geography(
    run_root: Path, metadata: dict[str, Any], connection: duckdb.DuckDBPyConnection,
) -> pd.DataFrame:
    """Each asset's coordinates, ZIP, county, and state, as the run saved them."""
    root = Path(run_root).resolve()
    expected = root / "annual_scenario_damage"
    if Path(str(metadata.get("annual_damage_path", ""))).resolve() != expected:
        raise ValueError("annual damage path does not match the selected run")
    partition = expected / f"year={int(metadata['run_config']['start_year'])}"
    if not list(partition.glob("*.parquet")):
        raise ValueError("saved run geography is unavailable")
    path = sql_path(partition / "*.parquet")
    columns = ["asset_id", "latitude", "longitude", *MAP_REGIONS.values()]
    available = connection.execute(f"DESCRIBE SELECT * FROM read_parquet('{path}')").fetchdf()
    if not set(columns).issubset(available["column_name"]):
        raise ValueError("this older run does not contain saved map geography; run the portfolio again")
    rows = connection.execute(
        f"SELECT DISTINCT {', '.join(columns)} FROM read_parquet('{path}') ORDER BY asset_id"
    ).fetchdf()
    if len(rows) != int(metadata["asset_count"]) or rows["asset_id"].duplicated().any():
        raise ValueError("saved geography is missing or inconsistent for an asset")
    if (not np.isfinite(rows[["latitude", "longitude"]].to_numpy(dtype=float)).all()
            or not rows["latitude"].between(-90, 90).all()
            or not rows["longitude"].between(-180, 180).all()):
        raise ValueError("saved map coordinates are invalid")
    return rows


def map_outcomes(summary: pd.DataFrame, geography: pd.DataFrame, metric: str, scenario: str) -> pd.DataFrame:
    """Select independent best replacement outcomes with deterministic ties."""
    if metric not in MAP_METRICS or scenario not in (BEST, *REPLACEMENTS):
        raise ValueError("unsupported map selection")
    if set(summary["asset_id"]) != set(geography["asset_id"]):
        raise ValueError("map geography does not match the selected result assets")
    rows = summary.loc[summary["scenario_id"].isin(REPLACEMENTS)].copy()
    if rows.duplicated(["asset_id", "scenario_id"]).any():
        raise ValueError("duplicate map outcome rows")
    rows[list(MAP_METRICS)] = rows[list(MAP_METRICS)].replace([np.inf, -np.inf], np.nan)
    if scenario == BEST:
        complete = rows.groupby("asset_id")[metric].count().eq(len(REPLACEMENTS))
        rows = rows.sort_values(["asset_id", metric, "scenario_id"], ascending=[True, False, True], na_position="last")
        rows = rows.drop_duplicates("asset_id").copy()
        incomplete = ~rows["asset_id"].map(complete).fillna(False)
        rows.loc[incomplete, list(MAP_METRICS)] = np.nan
        rows.loc[incomplete, "scenario_id"] = "Unavailable"
    else:
        rows = rows.loc[rows["scenario_id"] == scenario]
    return geography.merge(rows, on="asset_id", how="left", validate="1:1")


def regional_map_outcomes(rows: pd.DataFrame, metric: str, region: str, average: bool) -> pd.DataFrame:
    """Aggregate only complete selected outcomes within each geographic region."""
    if metric not in MAP_METRICS or region not in MAP_REGIONS:
        raise ValueError("unsupported regional map selection")
    field = MAP_REGIONS[region]
    grouped = rows.groupby(field, dropna=True)
    result = grouped.agg(asset_count=("asset_id", "size"), valid_count=(metric, "count"))
    result["missing_count"] = result["asset_count"] - result.pop("valid_count")
    result["value"] = grouped[metric].mean() if average else grouped[metric].sum(min_count=1)
    result.loc[result["missing_count"] > 0, "value"] = np.nan
    result["replacement_mix"] = grouped["scenario_id"].agg(
        lambda values: ", ".join(f"{name}: {count}" for name, count in values.fillna("Unavailable").value_counts().items())
    )
    return result.reset_index()


def read_map_boundaries(
    region: str,
    identifiers: tuple[str, ...],
    zcta_path: Path,
    precomputed_zcta_path: Path | None,
    climate_zones: Path,
) -> gpd.GeoDataFrame:
    """Only the given ZIPs, counties, or states, in WGS84, simplified for drawing.

    ZIPs come from the precomputed map file when precomputed_zcta_path is given
    (already simplified), otherwise from the raw TIGER zip. Counties and states
    come from the climate zone shapefile, which has every county.
    """
    if region not in MAP_REGIONS:
        raise ValueError("unsupported region")
    already_simplified = False
    if region == "ZIP / ZCTA":
        if precomputed_zcta_path is not None:
            shapes = gpd.read_parquet(precomputed_zcta_path, filters=[(ZCTA_ID_COLUMN, "in", zcta_codes(identifiers))])
            already_simplified = True
        else:
            source = f"zip://{Path(zcta_path).resolve()}"
            # Read only the mapped ZIPs by attribute, not every ZCTA in a bounding box.
            shapes = gpd.read_file(source, where=zcta_filter(identifiers))
        shapes = shapes[[ZCTA_ID_COLUMN, "geometry"]]
        shapes["region_id"] = shapes[ZCTA_ID_COLUMN].astype(str).str.zfill(5)
    else:
        shapes = gpd.read_file(climate_zones)[["GEOID", "geometry"]]
        shapes["county_fips"] = shapes["GEOID"].map(normalize_county_geoid)
        if region == "County":
            shapes["region_id"] = shapes["county_fips"]
        else:
            shapes["region_id"] = shapes["county_fips"].str[:2].map(FIPS_TO_STATE)
            shapes = shapes.loc[shapes["region_id"].isin(identifiers)]
            shapes = shapes.dissolve(by="region_id", as_index=False)
    shapes = shapes.loc[shapes["region_id"].isin(identifiers), ["region_id", "geometry"]]
    if shapes["region_id"].duplicated().any():
        raise ValueError("regional boundary identifiers are duplicated")
    if shapes.crs is None:
        raise ValueError("regional boundaries have no coordinate system")
    shapes = shapes.to_crs("EPSG:4326")
    if not already_simplified:
        shapes["geometry"] = shapes.geometry.simplify(MAP_SIMPLIFY_DEGREES[region], preserve_topology=True)
    return shapes


def zcta_codes(identifiers: tuple[str, ...]) -> list[str]:
    """The given ZIPs as sorted, zero-padded 5-digit codes."""
    zips = sorted({str(value).zfill(5) for value in identifiers})
    if not zips:
        raise ValueError("no ZIP codes to map")
    if not all(len(value) == 5 and value.isdigit() for value in zips):
        raise ValueError("ZIP identifiers must be 5 digits")
    return zips


def zcta_filter(identifiers: tuple[str, ...]) -> str:
    """Build an attribute filter that selects only the given 5-digit ZCTAs."""
    return "{} IN ({})".format(ZCTA_ID_COLUMN, ", ".join(f"'{value}'" for value in zcta_codes(identifiers)))
